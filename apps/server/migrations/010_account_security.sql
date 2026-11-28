-- Account safety: email verification, password reset, two-factor sign-in (TOTP),
-- a withdrawal address book with a hold on new addresses, security freezes,
-- session details for the session list, and public status incidents.

ALTER TABLE accounts
  ADD COLUMN email_verified_at        TIMESTAMPTZ,
  -- AES-256-GCM sealed TOTP secrets (never stored in the clear).
  ADD COLUMN totp_secret_enc          TEXT,
  -- Set while 2FA is being set up, until the first code is confirmed.
  ADD COLUMN totp_pending_enc         TEXT,
  ADD COLUMN totp_enabled_at          TIMESTAMPTZ,
  -- The last accepted 30-second step, so a code can never be used twice.
  ADD COLUMN totp_last_step           BIGINT,
  -- Set for 24 h after a password change or reset, or turning 2FA off.
  ADD COLUMN withdrawals_frozen_until TIMESTAMPTZ;

-- Google has already verified the email of accounts that signed up with it.
UPDATE accounts SET email_verified_at = now() WHERE google_sub IS NOT NULL;

ALTER TABLE sessions ADD COLUMN user_agent TEXT;

-- Single-use links sent by email. Only the sha256 of the token is stored.
CREATE TABLE email_tokens (
  token_hash  TEXT PRIMARY KEY,
  account_id  BIGINT NOT NULL REFERENCES accounts (id),
  purpose     TEXT NOT NULL CHECK (purpose IN ('verify', 'reset', 'address')),
  -- What the link is about, e.g. the withdrawal address being confirmed.
  subject     TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at  TIMESTAMPTZ NOT NULL,
  used_at     TIMESTAMPTZ
);
CREATE INDEX email_tokens_account ON email_tokens (account_id, purpose, created_at DESC);

-- One-time 2FA recovery codes (sha256 only).
CREATE TABLE recovery_codes (
  account_id  BIGINT NOT NULL REFERENCES accounts (id),
  code_hash   TEXT NOT NULL,
  used_at     TIMESTAMPTZ,
  PRIMARY KEY (account_id, code_hash)
);

-- Password accepted, waiting for the 2FA code (5 minutes, 5 attempts).
CREATE TABLE login_challenges (
  token_hash  TEXT PRIMARY KEY,
  account_id  BIGINT NOT NULL REFERENCES accounts (id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at  TIMESTAMPTZ NOT NULL,
  attempts    INT NOT NULL DEFAULT 0,
  used_at     TIMESTAMPTZ
);

-- Withdrawals only go to saved addresses that were confirmed by email and have
-- passed the hold (usable_after).
CREATE TABLE withdrawal_addresses (
  id            BIGSERIAL PRIMARY KEY,
  account_id    BIGINT NOT NULL REFERENCES accounts (id),
  address       TEXT NOT NULL,
  label         TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  confirmed_at  TIMESTAMPTZ,
  usable_after  TIMESTAMPTZ NOT NULL,
  removed_at    TIMESTAMPTZ
);
CREATE UNIQUE INDEX withdrawal_addresses_active
  ON withdrawal_addresses (account_id, address) WHERE removed_at IS NULL;

-- Shown on the public status page. Opened and resolved with `pnpm incident`.
CREATE TABLE status_incidents (
  id           BIGSERIAL PRIMARY KEY,
  title        TEXT NOT NULL,
  body         TEXT NOT NULL DEFAULT '',
  severity     TEXT NOT NULL DEFAULT 'minor' CHECK (severity IN ('minor', 'major', 'maintenance')),
  started_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at  TIMESTAMPTZ,
  resolution   TEXT
);
