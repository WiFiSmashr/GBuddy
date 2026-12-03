-- Rolling time boards (last 7 days, last 24 hours): counted seconds per user
-- per clock hour. Rows older than 7 days are deleted by the server, so this
-- never holds more than the last week.
CREATE TABLE hours (
  user_id  TEXT NOT NULL,
  hour     INTEGER NOT NULL,          -- hours since 1970-01-01 UTC
  seconds  REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, hour)
);
CREATE INDEX hours_by_hour ON hours(hour);
