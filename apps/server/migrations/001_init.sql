-- Phase 4: accounts, terms, sessions, double-entry ledger, deposits, chain outbox.
-- Money columns are NUMERIC(30,0): integers only (USD cents, SOL lamports).

-- ---------------------------------------------------------------- accounts
CREATE TABLE accounts (
  id                BIGSERIAL PRIMARY KEY,
  email             TEXT NOT NULL,
  password_hash     TEXT NOT NULL,
  display_name      TEXT NOT NULL,
  status            TEXT NOT NULL DEFAULT 'active'
                    CHECK (status IN ('active', 'suspended', 'self_excluded')),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_ip        INET NOT NULL,
  -- 18+ confirmation at signup
  age_confirmed_at  TIMESTAMPTZ NOT NULL,
  age_confirmed_ip  INET NOT NULL
);
CREATE UNIQUE INDEX accounts_email_lower ON accounts (lower(email));

CREATE TABLE terms_versions (
  version       INT PRIMARY KEY,
  content_hash  TEXT NOT NULL,
  published_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Proof of which Terms version each account accepted, when, and from where.
CREATE TABLE terms_acceptances (
  id            BIGSERIAL PRIMARY KEY,
  account_id    BIGINT NOT NULL REFERENCES accounts (id),
  version       INT NOT NULL REFERENCES terms_versions (version),
  content_hash  TEXT NOT NULL,
  accepted_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  ip            INET NOT NULL,
  user_agent    TEXT
);
CREATE INDEX terms_acceptances_account ON terms_acceptances (account_id, accepted_at DESC);

CREATE TABLE sessions (
  token_hash   TEXT PRIMARY KEY,            -- sha256 of the cookie token; raw token never stored
  account_id   BIGINT NOT NULL REFERENCES accounts (id),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at   TIMESTAMPTZ NOT NULL,
  ip           INET NOT NULL,
  revoked_at   TIMESTAMPTZ
);
CREATE INDEX sessions_account ON sessions (account_id);

-- ------------------------------------------------------------------ ledger
-- Sign convention: amount > 0 is a debit, amount < 0 is a credit.
-- Assets and expenses are debit-normal; liabilities, equity and revenue are
-- credit-normal. Balances are always derived from postings, never stored.
CREATE TABLE ledger_accounts (
  id          BIGSERIAL PRIMARY KEY,
  code        TEXT NOT NULL UNIQUE,
  kind        TEXT NOT NULL CHECK (kind IN ('asset', 'liability', 'equity', 'revenue', 'expense')),
  currency    TEXT NOT NULL CHECK (currency IN ('USD', 'SOL')),
  account_id  BIGINT REFERENCES accounts (id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE journal_entries (
  id               BIGSERIAL PRIMARY KEY,
  kind             TEXT NOT NULL,
  correlation_id   UUID NOT NULL,
  idempotency_key  TEXT UNIQUE,
  memo             JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX journal_entries_correlation ON journal_entries (correlation_id);

CREATE TABLE postings (
  id                 BIGSERIAL PRIMARY KEY,
  entry_id           BIGINT NOT NULL REFERENCES journal_entries (id),
  ledger_account_id  BIGINT NOT NULL REFERENCES ledger_accounts (id),
  currency           TEXT NOT NULL CHECK (currency IN ('USD', 'SOL')),
  amount             NUMERIC(30, 0) NOT NULL CHECK (amount <> 0)
);
CREATE INDEX postings_account ON postings (ledger_account_id);
CREATE INDEX postings_entry ON postings (entry_id);

-- Posting currency must match its ledger account.
CREATE FUNCTION postings_currency_check() RETURNS trigger AS $$
BEGIN
  IF (SELECT currency FROM ledger_accounts WHERE id = NEW.ledger_account_id) <> NEW.currency THEN
    RAISE EXCEPTION 'posting currency % does not match ledger account %', NEW.currency, NEW.ledger_account_id;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER postings_currency BEFORE INSERT ON postings
  FOR EACH ROW EXECUTE FUNCTION postings_currency_check();

-- Every entry balances to zero per currency, checked at commit.
CREATE FUNCTION postings_balanced_check() RETURNS trigger AS $$
DECLARE bad RECORD;
BEGIN
  SELECT currency, sum(amount) AS s INTO bad
    FROM postings WHERE entry_id = NEW.entry_id
    GROUP BY currency HAVING sum(amount) <> 0 LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'journal entry % unbalanced in %: %', NEW.entry_id, bad.currency, bad.s;
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;
CREATE CONSTRAINT TRIGGER postings_balanced AFTER INSERT ON postings
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION postings_balanced_check();

-- Immutability: the ledger is append-only.
CREATE FUNCTION ledger_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'ledger is append-only: % on % is not allowed', TG_OP, TG_TABLE_NAME;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER postings_no_update BEFORE UPDATE OR DELETE ON postings
  FOR EACH ROW EXECUTE FUNCTION ledger_immutable();
CREATE TRIGGER postings_no_truncate BEFORE TRUNCATE ON postings
  FOR EACH STATEMENT EXECUTE FUNCTION ledger_immutable();
CREATE TRIGGER journal_no_update BEFORE UPDATE OR DELETE ON journal_entries
  FOR EACH ROW EXECUTE FUNCTION ledger_immutable();
CREATE TRIGGER journal_no_truncate BEFORE TRUNCATE ON journal_entries
  FOR EACH STATEMENT EXECUTE FUNCTION ledger_immutable();

-- Derived balances. Debit-normal sign: liabilities show as negative here.
CREATE VIEW ledger_balances AS
  SELECT la.id, la.code, la.kind, la.currency, la.account_id,
         COALESCE(sum(p.amount), 0)::NUMERIC(30, 0) AS balance
    FROM ledger_accounts la
    LEFT JOIN postings p ON p.ledger_account_id = la.id
   GROUP BY la.id;

-- ---------------------------------------------------------------- deposits
CREATE TABLE deposit_addresses (
  account_id        BIGINT PRIMARY KEY REFERENCES accounts (id),
  address           TEXT NOT NULL UNIQUE,
  derivation_index  INT NOT NULL UNIQUE,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE SEQUENCE deposit_derivation_seq START 1;

CREATE TABLE deposits (
  id                   BIGSERIAL PRIMARY KEY,
  signature            TEXT NOT NULL,
  address              TEXT NOT NULL REFERENCES deposit_addresses (address),
  account_id           BIGINT NOT NULL REFERENCES accounts (id),
  method               TEXT NOT NULL DEFAULT 'solana_transfer',
  asset                TEXT NOT NULL DEFAULT 'SOL',
  amount_lamports      NUMERIC(30, 0) NOT NULL CHECK (amount_lamports > 0),
  slot                 BIGINT,
  status               TEXT NOT NULL CHECK (status IN ('credited', 'pending_price', 'below_minimum')),
  price_micro_usd      NUMERIC(30, 0),
  price_publish_time   TIMESTAMPTZ,
  usd_cents            NUMERIC(30, 0),
  journal_entry_id     BIGINT REFERENCES journal_entries (id),
  correlation_id       UUID NOT NULL,
  detected_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  credited_at          TIMESTAMPTZ,
  UNIQUE (signature, address)          -- idempotent on signature
);
CREATE INDEX deposits_account ON deposits (account_id, detected_at DESC);
CREATE INDEX deposits_pending ON deposits (status) WHERE status = 'pending_price';

-- Signatures reported by the webhook that are not yet finalized.
CREATE TABLE pending_signatures (
  signature    TEXT PRIMARY KEY,
  first_seen   TIMESTAMPTZ NOT NULL DEFAULT now(),
  attempts     INT NOT NULL DEFAULT 0,
  last_error   TEXT
);

-- --------------------------------------------------------- chain outbox
-- Every outgoing on-chain transfer (sweeps now, withdrawals in phase 5).
-- The signature and last valid block height are stored BEFORE broadcast so a
-- crash can always find out whether the transfer landed. Never retry blind.
CREATE TABLE chain_transfers (
  id                       BIGSERIAL PRIMARY KEY,
  kind                     TEXT NOT NULL CHECK (kind IN ('sweep_to_hot', 'hot_to_cold', 'withdrawal')),
  idempotency_key          TEXT NOT NULL UNIQUE,
  correlation_id           UUID NOT NULL,
  from_address             TEXT NOT NULL,
  to_address               TEXT NOT NULL,
  amount_lamports          NUMERIC(30, 0) NOT NULL CHECK (amount_lamports > 0),
  status                   TEXT NOT NULL
                           CHECK (status IN ('pending', 'signed', 'broadcast', 'confirmed', 'settled', 'expired', 'failed')),
  signature                TEXT,
  raw_tx                   TEXT,             -- signed bytes (base64), so a crash can rebroadcast the SAME tx
  last_valid_block_height  BIGINT,
  prior_signatures         TEXT[] NOT NULL DEFAULT '{}',
  fee_lamports             NUMERIC(30, 0),
  attempts                 INT NOT NULL DEFAULT 0,
  last_error               TEXT,
  journal_entry_id         BIGINT REFERENCES journal_entries (id),
  created_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX chain_transfers_open ON chain_transfers (status)
  WHERE status IN ('pending', 'signed', 'broadcast', 'confirmed');
