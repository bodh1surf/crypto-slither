-- Player progression and leaderboard visibility.
ALTER TABLE accounts ADD COLUMN xp BIGINT NOT NULL DEFAULT 0 CHECK (xp >= 0);
ALTER TABLE accounts ADD COLUMN games_played BIGINT NOT NULL DEFAULT 0;
ALTER TABLE accounts ADD COLUMN kills BIGINT NOT NULL DEFAULT 0;
ALTER TABLE accounts ADD COLUMN cashouts BIGINT NOT NULL DEFAULT 0;
-- Display name and winnings appear on the public leaderboard unless the player hides them.
ALTER TABLE accounts ADD COLUMN show_on_leaderboard BOOLEAN NOT NULL DEFAULT true;

-- Leaderboard aggregates read stake/cashout/refund entries by account.
CREATE INDEX journal_entries_kind_account ON journal_entries (kind, ((memo->>'accountId')), created_at);
