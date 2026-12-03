-- Longest-session boards. The running session's counted seconds live on the
-- user's row (updated by each heartbeat, no extra write), and so does the
-- longest session ever. When a session ends or a new one replaces it, its
-- length is filed in `sessions` for the rolling 7-day board; the server
-- deletes those rows once they are more than 7 days old.
ALTER TABLE users ADD COLUMN session_seconds REAL NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN session_best REAL NOT NULL DEFAULT 0;
CREATE INDEX users_by_best_session ON users(session_best);

CREATE TABLE sessions (
  user_id  TEXT NOT NULL,
  ended_at INTEGER NOT NULL,          -- ms since 1970 (last heartbeat of the session)
  seconds  REAL NOT NULL
);
CREATE INDEX sessions_by_end ON sessions(ended_at);
CREATE INDEX sessions_by_user ON sessions(user_id);
