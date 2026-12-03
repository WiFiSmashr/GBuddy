-- Local days, anti-cheat flag, weekly seasons and leagues, and the shared
-- leaderboard snapshot.

-- The user's time zone (minutes east of UTC), so days and streaks split at
-- their own midnight. Changes at most once every 20 hours (tz_changed_at, ms).
ALTER TABLE users ADD COLUMN tz_offset INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN tz_changed_at INTEGER NOT NULL DEFAULT 0;

-- 1 = left off the leaderboards because the daily cap was hit on too many of
-- the last 7 days (looks like a script). Still earns XP and levels privately.
-- Worked out again on every heartbeat, so it clears by itself.
ALTER TABLE users ADD COLUMN flagged INTEGER NOT NULL DEFAULT 0;

-- League: 0 Bronze, 1 Silver, 2 Gold, 3 Platinum, 4 Diamond.
-- league_moved: +1 promoted / -1 relegated / 0 stayed, at the last season end.
ALTER TABLE users ADD COLUMN league INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN league_moved INTEGER NOT NULL DEFAULT 0;

-- XP and counted seconds per user per season (week starting Monday 00:00 UTC,
-- keyed by that Monday's date). Seasons older than the last one are deleted.
CREATE TABLE season_xp (
  user_id  TEXT NOT NULL,
  season   TEXT NOT NULL,
  xp       REAL NOT NULL DEFAULT 0,
  seconds  REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, season)
);
CREATE INDEX season_xp_by_season ON season_xp(season);

-- Every board's full ranking, built at most once per RANK_SNAPSHOT_SECONDS
-- for the whole service and read by everyone, so working out "your rank"
-- costs the same however many people have the popup open. Split into chunks
-- to stay under D1's row size limit.
CREATE TABLE board_snapshots (
  board  TEXT NOT NULL,
  chunk  INTEGER NOT NULL,
  data   TEXT NOT NULL,
  PRIMARY KEY (board, chunk)
);

-- One row: when the snapshot was built, who is building the next one, and
-- the last season whose promotions have been applied.
CREATE TABLE snapshot_meta (
  id              INTEGER PRIMARY KEY CHECK (id = 1),
  built_at        INTEGER NOT NULL DEFAULT 0,
  building_until  INTEGER NOT NULL DEFAULT 0,
  season          TEXT
);
INSERT INTO snapshot_meta (id) VALUES (1);
