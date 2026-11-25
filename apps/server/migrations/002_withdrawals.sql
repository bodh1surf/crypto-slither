-- Phase 5: withdrawals. Value movement is in the ledger and chain_transfers;
-- this table links a player's request to them.
CREATE TABLE withdrawals (
  id                BIGSERIAL PRIMARY KEY,
  account_id        BIGINT NOT NULL REFERENCES accounts (id),
  client_key        TEXT NOT NULL,                     -- idempotency key chosen by the client per request
  amount_cents      NUMERIC(30, 0) NOT NULL CHECK (amount_cents > 0),
  price_micro_usd   NUMERIC(30, 0) NOT NULL CHECK (price_micro_usd > 0),
  price_publish_time TIMESTAMPTZ NOT NULL,
  lamports_total    NUMERIC(30, 0) NOT NULL CHECK (lamports_total > 0),
  lamports_sent     NUMERIC(30, 0) NOT NULL CHECK (lamports_sent > 0),
  to_address        TEXT NOT NULL,
  transfer_id       BIGINT NOT NULL REFERENCES chain_transfers (id),
  journal_entry_id  BIGINT NOT NULL REFERENCES journal_entries (id),
  refund_entry_id   BIGINT REFERENCES journal_entries (id),
  correlation_id    UUID NOT NULL,
  ip                INET NOT NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (account_id, client_key)
);
CREATE INDEX withdrawals_account_time ON withdrawals (account_id, created_at DESC);
