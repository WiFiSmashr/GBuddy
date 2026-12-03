-- "Others gooning right now" counts users whose session sent a heartbeat in
-- the last few minutes; this keeps that count from reading every user.
CREATE INDEX users_by_last_hb ON users(last_hb_at);
