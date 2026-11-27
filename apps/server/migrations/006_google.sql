-- Google sign-in. Google accounts have no password (password_hash = '').
ALTER TABLE accounts ADD COLUMN google_sub TEXT UNIQUE;
