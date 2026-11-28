-- Display names become unique (ignoring case), so a profile or a friend request names exactly
-- one player. Existing duplicates keep the oldest account's name; later ones get "-<id>".
UPDATE accounts a
   SET display_name = left(a.display_name, 15 - length(a.id::text)) || '-' || a.id::text
 WHERE EXISTS (
   SELECT 1 FROM accounts b
    WHERE lower(b.display_name) = lower(a.display_name) AND b.id < a.id
 );
CREATE UNIQUE INDEX accounts_display_name_lower ON accounts (lower(display_name));

-- Friends. One row per pair, in either direction: pending until the addressee accepts.
CREATE TABLE friendships (
  requester_id  BIGINT NOT NULL REFERENCES accounts (id),
  addressee_id  BIGINT NOT NULL REFERENCES accounts (id),
  status        TEXT NOT NULL CHECK (status IN ('pending', 'accepted')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  accepted_at   TIMESTAMPTZ,
  PRIMARY KEY (requester_id, addressee_id),
  CHECK (requester_id <> addressee_id)
);
CREATE UNIQUE INDEX friendships_pair
  ON friendships (LEAST(requester_id, addressee_id), GREATEST(requester_id, addressee_id));
CREATE INDEX friendships_addressee ON friendships (addressee_id);
