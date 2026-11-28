-- Direct messages between friends, plus blocking and reports for moderation.
CREATE TABLE direct_messages (
  id            BIGSERIAL PRIMARY KEY,
  sender_id     BIGINT NOT NULL REFERENCES accounts (id),
  recipient_id  BIGINT NOT NULL REFERENCES accounts (id),
  body          TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 500),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  read_at       TIMESTAMPTZ,
  CHECK (sender_id <> recipient_id)
);
CREATE INDEX direct_messages_pair
  ON direct_messages (LEAST(sender_id, recipient_id), GREATEST(sender_id, recipient_id), id DESC);
CREATE INDEX direct_messages_unread ON direct_messages (recipient_id) WHERE read_at IS NULL;

CREATE TABLE player_blocks (
  blocker_id  BIGINT NOT NULL REFERENCES accounts (id),
  blocked_id  BIGINT NOT NULL REFERENCES accounts (id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (blocker_id, blocked_id),
  CHECK (blocker_id <> blocked_id)
);

-- Reports go to a human review queue; nothing is done automatically.
CREATE TABLE player_reports (
  id           BIGSERIAL PRIMARY KEY,
  reporter_id  BIGINT NOT NULL REFERENCES accounts (id),
  reported_id  BIGINT NOT NULL REFERENCES accounts (id),
  message_id   BIGINT REFERENCES direct_messages (id),
  reason       TEXT NOT NULL CHECK (length(reason) BETWEEN 1 AND 300),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  reviewed_at  TIMESTAMPTZ
);
CREATE INDEX player_reports_open ON player_reports (created_at) WHERE reviewed_at IS NULL;
