-- Leaderboards: level (by XP) and total time watched.
-- Total counted seconds per user, kept alongside XP so the time board is one indexed read.
ALTER TABLE users ADD COLUMN seconds REAL NOT NULL DEFAULT 0;
UPDATE users SET seconds = COALESCE((SELECT SUM(d.seconds) FROM days d WHERE d.user_id = users.id), 0);

CREATE INDEX users_by_xp ON users(hidden, xp DESC, created_at);
CREATE INDEX users_by_seconds ON users(hidden, seconds DESC, created_at);
