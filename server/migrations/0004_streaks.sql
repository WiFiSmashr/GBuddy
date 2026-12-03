-- Streak boards: each user's current and longest streak of qualifying days
-- (5+ counted minutes in a UTC day). streak_day is the last qualifying day;
-- the current streak is only alive while that is today or yesterday.
ALTER TABLE users ADD COLUMN streak_cur INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN streak_best INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN streak_day TEXT;
CREATE INDEX users_by_streak ON users(streak_cur);
CREATE INDEX users_by_best_streak ON users(streak_best);

-- Fill both from the daily totals already stored. Consecutive qualifying
-- days share the same (date - row number), which groups each run.
WITH q AS (
  SELECT user_id, day, julianday(day) - ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY day) AS grp
  FROM days WHERE seconds >= 300
),
runs AS (SELECT user_id, grp, COUNT(*) AS len, MAX(day) AS last FROM q GROUP BY user_id, grp),
best AS (SELECT user_id, MAX(len) AS best, MAX(last) AS last FROM runs GROUP BY user_id),
latest AS (SELECT r.user_id, r.len, r.last FROM runs r JOIN best b ON b.user_id = r.user_id AND b.last = r.last)
UPDATE users
SET streak_best = (SELECT best FROM best WHERE best.user_id = users.id),
    streak_cur = (SELECT len FROM latest WHERE latest.user_id = users.id),
    streak_day = (SELECT last FROM latest WHERE latest.user_id = users.id)
WHERE id IN (SELECT user_id FROM best);
