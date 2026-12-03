-- GBuddy database. Stores only what the plan allows: ID, hashed secret,
-- display name, XP and daily totals. No URLs, titles, sites or history.

CREATE TABLE users (
  id               TEXT PRIMARY KEY,      -- random 10-digit public ID, never shown to other users
  secret_hash      TEXT NOT NULL,         -- SHA-256 of the device secret (the secret itself is never stored)
  display_name     TEXT,                  -- NULL shows as "Anonymous"
  name_changed_at  INTEGER,               -- ms, for the rename cooldown
  xp               REAL NOT NULL DEFAULT 0,
  hidden           INTEGER NOT NULL DEFAULT 0, -- leaderboard hide-me toggle (milestone 5)
  created_at       INTEGER NOT NULL,
  -- The one active session. Only the newest session earns; starting a new
  -- one replaces it. Nothing about past sessions is kept.
  session_id       TEXT,
  session_seq      INTEGER NOT NULL DEFAULT 0,
  session_nonce    TEXT,
  last_hb_at       INTEGER
);

-- Daily totals (UTC days) for the daily cap, streaks and weekly/monthly boards.
CREATE TABLE days (
  user_id  TEXT NOT NULL,
  day      TEXT NOT NULL,                 -- YYYY-MM-DD (UTC)
  seconds  REAL NOT NULL DEFAULT 0,       -- base seconds credited (capped at 24 h)
  xp       REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day)
);
CREATE INDEX days_by_day ON days(day);

-- Sign-ups per network per day. `key` is a salted hash, never the raw IP.
-- Rows older than today are deleted on the next sign-up.
CREATE TABLE register_limits (
  key    TEXT NOT NULL,
  day    TEXT NOT NULL,
  count  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (key, day)
);
