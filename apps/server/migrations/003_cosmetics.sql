-- Phase 7: cosmetic skins. Purchases are ledger entries (player -> revenue:cosmetics);
-- this table records ownership. One row per (account, skin): a skin is bought once.
CREATE TABLE cosmetics_owned (
  account_id        BIGINT NOT NULL REFERENCES accounts (id),
  skin_id           TEXT NOT NULL,
  price_cents       NUMERIC(30, 0) NOT NULL CHECK (price_cents >= 0),
  journal_entry_id  BIGINT REFERENCES journal_entries (id),
  purchased_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, skin_id)
);

ALTER TABLE accounts ADD COLUMN equipped_skin TEXT NOT NULL DEFAULT 'classic';
