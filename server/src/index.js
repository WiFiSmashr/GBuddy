// GBuddy API (Cloudflare Worker + D1).
//
// The extension never uploads XP. It sends heartbeats: how many seconds of
// counted playback (video) or browsing (scroll) it saw since the last one.
// The server decides what that's worth with its own clock and the same XP
// math as the extension (extension/lib/core.js), and keeps the totals.
//
// Identity: POST /v1/register gives a random 10-digit ID and a secret. Every
// other call sends "Authorization: Bearer <id>.<secret>" over HTTPS; only a
// SHA-256 hash of the secret is stored, so a database leak doesn't let anyone
// act as a user. Heartbeats also carry a sequence number and a one-time nonce
// from the server, so a copied or repeated heartbeat is refused.

import GB from "../../extension/lib/core.js";
import rules from "../../extension/rules/rules.json";
import { checkDisplayName } from "./names.js";

const MAX_BODY_BYTES = 8192;
const MAX_PARTS = 20;

// ---------- helpers ----------

function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extra },
  });
}

function fail(status, error, message, extra) {
  return json(Object.assign({ error, message }, extra || {}), status);
}

function num(env, key, fallback) {
  const v = Number(env[key]);
  return Number.isFinite(v) ? v : fallback;
}

function b64url(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function randomToken(bytes = 32) {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Same-length string compare that doesn't stop at the first difference.
function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

// Random 10-digit ID that doesn't start with 0, so IDs can't be counted or guessed in order.
function randomId() {
  const n = crypto.getRandomValues(new Uint32Array(2));
  const big = (BigInt(n[0]) << 32n) | BigInt(n[1]);
  return String(1000000000n + (big % 9000000000n));
}

async function readBody(req) {
  const len = Number(req.headers.get("content-length") || 0);
  if (len > MAX_BODY_BYTES) return { error: fail(413, "too_large", "Request too large.") };
  const text = await req.text();
  if (text.length > MAX_BODY_BYTES) return { error: fail(413, "too_large", "Request too large.") };
  if (!text) return { body: {} };
  try {
    const body = JSON.parse(text);
    return { body: body && typeof body === "object" ? body : {} };
  } catch (e) {
    return { error: fail(400, "bad_json", "Body must be JSON.") };
  }
}

async function authUser(req, env) {
  const m = /^Bearer (\d{10})\.([A-Za-z0-9_-]{20,100})$/.exec(req.headers.get("authorization") || "");
  if (!m) return null;
  const user = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(m[1]).first();
  if (!user) return null;
  return safeEqual(await sha256Hex(m[2]), user.secret_hash) ? user : null;
}

// The user's own "today": days split at their own midnight (tz_offset,
// minutes east of UTC, sent by the extension; 0 = UTC until it does).
const todayFor = (user, now = Date.now()) => GB.dayKey(now, user.tz_offset || 0);

// The extension sends its time zone in an "x-gbuddy-tz" header. It's stored
// when it changes, at most once every 20 hours, so it can't be flipped back
// and forth to squeeze extra days (and extra daily caps) out of one real day.
const TZ_CHANGE_MS = 20 * 3600 * 1000;
async function applyTz(user, req, env) {
  const raw = req.headers.get("x-gbuddy-tz");
  if (raw == null || raw === "") return;
  const tz = Number(raw);
  if (!GB.validOffset(tz) || tz === (user.tz_offset || 0)) return;
  const now = Date.now();
  if (user.tz_changed_at && now - user.tz_changed_at < TZ_CHANGE_MS) return;
  await env.DB.prepare("UPDATE users SET tz_offset = ?, tz_changed_at = ? WHERE id = ?").bind(tz, now, user.id).run();
  user.tz_offset = tz;
  user.tz_changed_at = now;
}

// Last 8 days of totals as { "YYYY-MM-DD": { seconds, xp } }: enough for the
// 7-day streak, today's cap and the cap check behind `flagged`.
async function recentDays(env, userId, today) {
  let from = today;
  for (let i = 0; i < 8; i++) from = GB.prevDayKey(from);
  const { results } = await env.DB.prepare("SELECT day, seconds, xp FROM days WHERE user_id = ? AND day > ? AND day <= ?")
    .bind(userId, from, today)
    .all();
  const days = {};
  for (const r of results) days[r.day] = { seconds: r.seconds, xp: r.xp };
  return days;
}

// The stored current streak, or 0 once a whole day (the user's own day) has
// passed without a qualifying day (the last one is neither today nor yesterday).
function liveStreak(user, today) {
  const last = user.streak_day;
  return last && (last === today || last === GB.prevDayKey(today)) ? user.streak_cur || 0 : 0;
}

function profileOf(user, days, today, env) {
  const cooldownMs = num(env, "NAME_COOLDOWN_DAYS", 7) * 86400000;
  return {
    id: user.id,
    displayName: user.display_name || null,
    xp: user.xp,
    level: GB.levelForXp(user.xp),
    today: days[today] || { seconds: 0, xp: 0 },
    day: today,
    tz: user.tz_offset || 0,
    streak: liveStreak(user, today),
    bestStreak: user.streak_best || 0,
    bestSession: user.session_best || 0, // longest session ever, counted seconds
    streakDay: GB.streakDayFor(days, today),
    hidden: !!user.hidden,
    flagged: !!user.flagged, // left off the boards: daily cap hit on too many days
    league: user.league || 0,
    leagueMoved: user.league_moved || 0, // +1 / -1 at the last season end
    seconds: user.seconds || 0, // all-time counted time (the time leaderboard)
    nameChangeAllowedAt: user.name_changed_at ? user.name_changed_at + cooldownMs : 0,
    session: user.session_id || null,
  };
}

// ---------- routes ----------

async function register(req, env) {
  const today = GB.dayKey(Date.now());
  const ip = req.headers.get("cf-connecting-ip") || "local";
  const key = await sha256Hex((env.IP_SALT || "gbuddy-dev-salt") + "|" + today + "|" + ip);
  const limit = num(env, "REGISTER_LIMIT_PER_DAY", 10);
  const row = await env.DB.prepare("SELECT count FROM register_limits WHERE key = ? AND day = ?").bind(key, today).first();
  if (row && row.count >= limit) return fail(429, "register_limit", "Too many new IDs from this network today. Try again tomorrow.");

  const secret = randomToken(32);
  const hash = await sha256Hex(secret);
  for (let attempt = 0; attempt < 5; attempt++) {
    const id = randomId();
    const res = await env.DB.prepare("INSERT OR IGNORE INTO users (id, secret_hash, created_at) VALUES (?, ?, ?)")
      .bind(id, hash, Date.now())
      .run();
    if (res.meta.changes === 1) {
      await env.DB.batch([
        env.DB.prepare(
          "INSERT INTO register_limits (key, day, count) VALUES (?, ?, 1) ON CONFLICT (key, day) DO UPDATE SET count = count + 1"
        ).bind(key, today),
        env.DB.prepare("DELETE FROM register_limits WHERE day < ?").bind(today),
      ]);
      return json({ id, secret }, 201);
    }
  }
  return fail(500, "id_failed", "Couldn't pick a free ID. Try again.");
}

async function me(user, env) {
  const today = todayFor(user);
  return json(profileOf(user, await recentDays(env, user.id, today), today, env));
}

async function setName(user, body, env) {
  const now = Date.now();
  // Clearing the name (back to "Anonymous") is always allowed.
  if (body.name === null || String(body.name || "").trim() === "") {
    await env.DB.prepare("UPDATE users SET display_name = NULL WHERE id = ?").bind(user.id).run();
    user.display_name = null;
    rowsCache = null;
    return me(user, env);
  }
  const checked = checkDisplayName(body.name);
  if (checked.error) return fail(400, "bad_name", checked.error);
  if (checked.name === user.display_name) return me(user, env);
  const cooldownMs = num(env, "NAME_COOLDOWN_DAYS", 7) * 86400000;
  if (user.name_changed_at && now - user.name_changed_at < cooldownMs) {
    const at = user.name_changed_at + cooldownMs;
    return fail(429, "name_cooldown", "You can change your name again on " + new Date(at).toUTCString().slice(0, 16) + ".", {
      allowedAt: at,
    });
  }
  await env.DB.prepare("UPDATE users SET display_name = ?, name_changed_at = ? WHERE id = ?").bind(checked.name, now, user.id).run();
  user.display_name = checked.name;
  user.name_changed_at = now;
  rowsCache = null;
  return me(user, env);
}

// A new session replaces any older one: only the newest session earns.
// Files the running session's length (if it counted anything) in `sessions`,
// for the 7-day longest-session board. With `sessionId`, only if that session is the running one.
function fileSession(env, userId, now, sessionId) {
  return env.DB.prepare(
    "INSERT INTO sessions (user_id, ended_at, seconds) SELECT id, COALESCE(last_hb_at, ?), session_seconds FROM users " +
      "WHERE id = ? AND session_seconds > 0" + (sessionId === undefined ? "" : " AND session_id = ?")
  ).bind(...[now, userId].concat(sessionId === undefined ? [] : [sessionId]));
}

async function startSession(user, env) {
  const id = randomToken(12);
  const nonce = randomToken(16);
  const now = Date.now();
  // A session that was never ended (browser closed) is filed when the next one starts.
  await env.DB.batch([
    fileSession(env, user.id, now),
    env.DB.prepare(
      "UPDATE users SET session_id = ?, session_seq = 0, session_nonce = ?, last_hb_at = ?, session_seconds = 0 WHERE id = ?"
    ).bind(id, nonce, now, user.id),
  ]);
  return json({ session: id, seq: 0, nonce });
}

async function endSession(user, body, env) {
  const sid = String(body.session || "");
  await env.DB.batch([
    fileSession(env, user.id, Date.now(), sid),
    env.DB.prepare(
      "UPDATE users SET session_id = NULL, session_seq = 0, session_nonce = NULL, last_hb_at = NULL, session_seconds = 0 " +
        "WHERE id = ? AND session_id = ?"
    ).bind(user.id, sid),
  ]);
  return json({ ok: true });
}

// How many of the last 7 days (today included) reached the daily cap. A
// person almost never does that day after day; a script sending heartbeats
// around the clock does it every day. At FLAG_CAPPED_DAYS or more the user
// is left off the leaderboards (still earning privately) until it drops.
function cappedDays(days, today) {
  let n = 0;
  let k = today;
  for (let i = 0; i < 7; i++) {
    if (days[k] && days[k].seconds >= GB.DAILY_BASE_CAP_SECONDS - 60) n++;
    k = GB.prevDayKey(k);
  }
  return n;
}

// Body: { session, seq, nonce, parts: [{ kind: "video"|"scroll", eventId?, seconds }] }
// (older extension copies send `event: <domain>` instead of `eventId`).
async function heartbeat(user, body, env) {
  const now = Date.now();
  if (!user.session_id || body.session !== user.session_id) {
    return fail(409, "no_session", "That session isn't active (a newer one replaced it, or it ended).");
  }
  if (body.seq !== user.session_seq + 1 || !safeEqual(String(body.nonce || ""), user.session_nonce || "")) {
    return fail(409, "out_of_sync", "Heartbeat out of order or repeated.");
  }
  const elapsed = (now - user.last_hb_at) / 1000;
  const minGap = num(env, "MIN_HEARTBEAT_SECONDS", 15);
  if (elapsed < minGap) {
    return fail(429, "too_soon", "Heartbeats must be at least " + minGap + " s apart.", { retryIn: Math.ceil(minGap - elapsed) });
  }

  // Validate what the extension says it saw.
  const parts = Array.isArray(body.parts) ? body.parts.slice(0, MAX_PARTS) : [];
  const clean = [];
  let claimed = 0;
  for (const p of parts) {
    const seconds = Number(p && p.seconds);
    if (!Number.isFinite(seconds) || seconds <= 0) continue;
    const kind = p.kind === "scroll" ? "scroll" : p.kind === "video" ? "video" : null;
    if (!kind) continue;
    clean.push({
      kind,
      eventId: typeof p.eventId === "string" ? p.eventId.slice(0, 100) : null,
      event: typeof p.event === "string" ? p.event.slice(0, 100) : null,
      seconds,
    });
    claimed += seconds;
  }

  // Never more than 1 second per real second since the last heartbeat (one
  // active session per ID, so this holds across tabs and devices), and never
  // more than one heartbeat's maximum.
  const allowed = Math.min(claimed, elapsed, num(env, "MAX_HEARTBEAT_SECONDS", 600));
  const scale = claimed > 0 ? allowed / claimed : 0;

  const today = todayFor(user, now);
  const days = await recentDays(env, user.id, today);
  const streakDay = GB.streakDayFor(days, today);
  const scrollRate = (rules.comics && rules.comics.multiplier) || 0.5;
  let daySeconds = (days[today] && days[today].seconds) || 0;
  let gainedSeconds = 0;
  let gainedXp = 0;
  for (const p of clean) {
    const rate = p.kind === "scroll" ? scrollRate : 1;
    const eventMult = p.eventId
      ? GB.eventMultiplierById(p.eventId, rules, today)
      : GB.eventMultiplierByDomain(p.event, rules, today);
    const got = GB.creditXp(p.seconds * scale, daySeconds, GB.combinedMultiplier(streakDay, eventMult, rate));
    daySeconds += got.seconds;
    gainedSeconds += got.seconds;
    gainedXp += got.xp;
  }

  // Streaks: today qualifies once it has STREAK_MIN_SECONDS (5 min) counted.
  // It continues the streak if yesterday was the last qualifying day.
  let streakCur = user.streak_cur || 0;
  let streakBest = user.streak_best || 0;
  let streakLast = user.streak_day || null;
  if (daySeconds >= GB.STREAK_MIN_SECONDS && streakLast !== today) {
    streakCur = streakLast === GB.prevDayKey(today) ? streakCur + 1 : 1;
    streakBest = Math.max(streakBest, streakCur);
    streakLast = today;
  }

  const t = days[today] || { seconds: 0, xp: 0 };
  days[today] = { seconds: t.seconds + gainedSeconds, xp: t.xp + gainedXp };
  const flagLimit = num(env, "FLAG_CAPPED_DAYS", 3);
  const flagged = flagLimit > 0 && cappedDays(days, today) >= flagLimit ? 1 : 0;

  // One transaction: the user's totals, the day, the hour and the season all
  // change together or not at all. The update only applies if nobody else
  // used this seq/nonce in the meantime; the other writes only apply if it did
  // (the row then carries the new nonce, which nobody else can know).
  const nonce = randomToken(16);
  const applied = "EXISTS (SELECT 1 FROM users WHERE id = ? AND session_nonce = ?)";
  const writes = [
    env.DB.prepare(
      "UPDATE users SET session_seq = ?, session_nonce = ?, last_hb_at = ?, xp = xp + ?, seconds = seconds + ?, " +
        "streak_cur = ?, streak_best = ?, streak_day = ?, flagged = ?, " +
        "session_seconds = session_seconds + ?, session_best = MAX(session_best, session_seconds + ?) " +
        "WHERE id = ? AND session_id = ? AND session_seq = ? AND session_nonce = ?"
    ).bind(body.seq, nonce, now, gainedXp, gainedSeconds, streakCur, streakBest, streakLast, flagged, gainedSeconds, gainedSeconds,
      user.id, user.session_id, user.session_seq, user.session_nonce),
  ];
  if (gainedSeconds > 0 || gainedXp > 0) {
    writes.push(
      env.DB.prepare(
        "INSERT INTO days (user_id, day, seconds, xp) SELECT ?, ?, ?, ? WHERE " + applied + " " +
          "ON CONFLICT (user_id, day) DO UPDATE SET seconds = seconds + excluded.seconds, xp = xp + excluded.xp"
      ).bind(user.id, today, gainedSeconds, gainedXp, user.id, nonce),
      env.DB.prepare(
        "INSERT INTO season_xp (user_id, season, xp, seconds) SELECT ?, ?, ?, ? WHERE " + applied + " " +
          "ON CONFLICT (user_id, season) DO UPDATE SET xp = xp + excluded.xp, seconds = seconds + excluded.seconds"
      ).bind(user.id, GB.seasonKey(now), gainedXp, gainedSeconds, user.id, nonce)
    );
  }
  if (gainedSeconds > 0) {
    // For the rolling 7-day / 24-hour time boards.
    writes.push(
      env.DB.prepare(
        "INSERT INTO hours (user_id, hour, seconds) SELECT ?, ?, ? WHERE " + applied + " " +
          "ON CONFLICT (user_id, hour) DO UPDATE SET seconds = seconds + excluded.seconds"
      ).bind(user.id, hourOf(now), gainedSeconds, user.id, nonce)
    );
  }
  const res = await env.DB.batch(writes);
  if (res[0].meta.changes !== 1) return fail(409, "out_of_sync", "Heartbeat out of order or repeated.");
  if (gainedSeconds > 0) await pruneHours(env, now);

  user.xp += gainedXp;
  user.seconds = (user.seconds || 0) + gainedSeconds;
  user.session_seq = body.seq;
  user.streak_cur = streakCur;
  user.streak_best = streakBest;
  user.streak_day = streakLast;
  user.flagged = flagged;
  user.session_seconds = (user.session_seconds || 0) + gainedSeconds;
  user.session_best = Math.max(user.session_best || 0, user.session_seconds);
  return json(
    Object.assign(profileOf(user, days, today, env), {
      seq: body.seq,
      nonce,
      claimed,
      credited: gainedSeconds,
      gained: gainedXp,
    })
  );
}

// ---------- leaderboards ----------
//
// Boards: "level" (all time, ordered by XP, which decides the level), and
// time watched (counted time, independent of XP) over three windows:
// "time" (all time), "time7d" (rolling last 7 days) and "time24h" (rolling
// last 24 hours). The rolling ones use per-hour totals, so the window moves
// an hour at a time: the current hour plus the 167 (or 23) hours before it.
// Sessions: "sessionBest" (longest session ever) and "sessionWeek" (longest
// session that ended, or is still running, in the last 7 days), by counted time.
// Streaks: "streak" (current streak, only while it's alive: the last
// qualifying day is today or yesterday, in that user's time zone) and
// "streakBest" (longest ever). Seasons: "season:0" ... "season:4", this
// week's XP inside each league.
// Hidden and flagged users, and users with nothing in the window, are left
// out. Rows show rank, display name (or "Anonymous"), level, XP, time and
// streaks; never IDs.
//
// How it scales: every board's full ranking is built into one snapshot at
// most once per RANK_SNAPSHOT_SECONDS for the whole service (one builder at a
// time, claimed in snapshot_meta) and stored in board_snapshots. Everyone else
// reads that snapshot (a handful of rows) and works out ranks in memory with
// a binary search, so the cost of "your rank" no longer grows with how many
// people have the popup open. Your own score is always current; the others'
// are as of the snapshot.

const HOUR_MS = 3600 * 1000;
const hourOf = (ms) => Math.floor(ms / HOUR_MS);
const BOARDS = {
  level: {},
  time: {},
  time7d: { window: true },
  time24h: { window: true },
  streak: {},
  streakBest: {},
  sessionBest: {},
  sessionWeek: { week: true },
};
const seasonBoard = (league) => "season:" + league;
// Each user's sessions in the window: filed ones, plus the one still running.
const WEEK_SESSIONS =
  "SELECT user_id, seconds FROM sessions WHERE ended_at > ? " +
  "UNION ALL SELECT id, session_seconds FROM users WHERE session_seconds > 0 AND last_hb_at > ?";
const WEEK_MS = 7 * 86400 * 1000;
const BOARD_SIZE = 10;
const SNAP_CHUNK = 20000; // entries per stored row, well under D1's row size limit
const LISTED = "u.hidden = 0 AND u.flagged = 0";

// Per-hour rows older than the longest window are deleted (at most every 10
// minutes per server instance), so the server never keeps more than a week of them.
let lastPrune = 0;
async function pruneHours(env, now) {
  if (now - lastPrune < 10 * 60 * 1000) return;
  lastPrune = now;
  await env.DB.batch([
    env.DB.prepare("DELETE FROM hours WHERE hour <= ?").bind(hourOf(now) - 7 * 24),
    env.DB.prepare("DELETE FROM sessions WHERE ended_at <= ?").bind(now - WEEK_MS),
  ]);
}

// Entries are [id, score, created_at], best first; ties go to the older ID.
const byScore = (a, b) => b[1] - a[1] || a[2] - b[2];

async function buildSnapshot(env, now) {
  const hour = hourOf(now);
  const from = now - WEEK_MS;
  const season = GB.seasonKey(now);
  const [users, hours, weeks, seasonRows] = await env.DB.batch([
    env.DB.prepare(
      "SELECT u.id, u.xp, u.seconds, u.streak_cur, u.streak_best, u.streak_day, u.session_best, u.created_at, u.tz_offset FROM users u " +
        `WHERE ${LISTED} AND (u.xp > 0 OR u.seconds > 0 OR u.streak_best > 0 OR u.session_best > 0)`
    ),
    env.DB.prepare(
      "SELECT h.user_id AS id, SUM(h.seconds) AS s7, SUM(CASE WHEN h.hour > ? THEN h.seconds ELSE 0 END) AS s24, u.created_at " +
        `FROM hours h JOIN users u ON u.id = h.user_id WHERE h.hour > ? AND ${LISTED} GROUP BY h.user_id`
    ).bind(hour - 24, hour - 7 * 24),
    env.DB.prepare(
      `SELECT s.user_id AS id, MAX(s.seconds) AS m, u.created_at FROM (${WEEK_SESSIONS}) s JOIN users u ON u.id = s.user_id ` +
        `WHERE ${LISTED} GROUP BY s.user_id`
    ).bind(from, from),
    env.DB.prepare(
      "SELECT s.user_id AS id, s.xp, u.league, u.created_at FROM season_xp s JOIN users u ON u.id = s.user_id " +
        `WHERE s.season = ? AND s.xp > 0 AND ${LISTED}`
    ).bind(season),
  ]);
  const boards = {};
  for (const name of Object.keys(BOARDS)) boards[name] = [];
  GB.LEAGUES.forEach((_, i) => (boards[seasonBoard(i)] = []));
  const add = (name, id, score, created) => {
    if (score > 0) boards[name].push([id, score, created]);
  };
  for (const u of users.results) {
    add("level", u.id, u.xp, u.created_at);
    add("time", u.id, u.seconds, u.created_at);
    add("streak", u.id, liveStreak(u, GB.dayKey(now, u.tz_offset || 0)), u.created_at);
    add("streakBest", u.id, u.streak_best, u.created_at);
    add("sessionBest", u.id, u.session_best, u.created_at);
  }
  for (const h of hours.results) {
    add("time7d", h.id, h.s7, h.created_at);
    add("time24h", h.id, h.s24, h.created_at);
  }
  for (const w of weeks.results) add("sessionWeek", w.id, w.m, w.created_at);
  for (const r of seasonRows.results) {
    const league = GB.leagueInfo(r.league).index;
    add(seasonBoard(league), r.id, r.xp, r.created_at);
  }
  for (const list of Object.values(boards)) list.sort(byScore);
  return { at: now, season, boards };
}

async function saveSnapshot(env, s) {
  const writes = [env.DB.prepare("DELETE FROM board_snapshots")];
  for (const [name, list] of Object.entries(s.boards)) {
    let chunk = 0;
    do {
      const part = list.slice(chunk * SNAP_CHUNK, (chunk + 1) * SNAP_CHUNK);
      writes.push(env.DB.prepare("INSERT INTO board_snapshots (board, chunk, data) VALUES (?, ?, ?)").bind(name, chunk, JSON.stringify(part)));
      chunk++;
    } while (chunk * SNAP_CHUNK < list.length);
  }
  writes.push(
    env.DB.prepare("INSERT INTO board_snapshots (board, chunk, data) VALUES ('_meta', 0, ?)").bind(JSON.stringify({ at: s.at, season: s.season })),
    env.DB.prepare("UPDATE snapshot_meta SET built_at = ?, building_until = 0 WHERE id = 1").bind(s.at)
  );
  await env.DB.batch(writes);
}

async function loadSnapshot(env) {
  const { results } = await env.DB.prepare("SELECT board, chunk, data FROM board_snapshots ORDER BY board, chunk").all();
  const out = { boards: {} };
  for (const r of results) {
    const data = JSON.parse(r.data);
    if (r.board === "_meta") Object.assign(out, data);
    else out.boards[r.board] = (out.boards[r.board] || []).concat(data);
  }
  return out.at ? out : null;
}

// End of a season: apply its promotions and relegations once (whoever claims
// it in snapshot_meta), then start the next. A season nobody visited during is
// simply skipped: results always come from the last season that had activity.
async function maybeRollSeason(env, now, meta) {
  const current = GB.seasonKey(now);
  if (!meta) meta = await env.DB.prepare("SELECT season FROM snapshot_meta WHERE id = 1").first();
  if (!meta || meta.season === current) return;
  const prev = meta.season || null;
  const claim = await env.DB.prepare("UPDATE snapshot_meta SET season = ?, built_at = 0 WHERE id = 1 AND season IS ?").bind(current, prev).run();
  if (claim.meta.changes !== 1 || !prev) return; // someone else did it, or the very first season
  const { results } = await env.DB.prepare(
    "SELECT s.user_id AS id, s.xp, u.league, u.created_at FROM season_xp s JOIN users u ON u.id = s.user_id " +
      `WHERE s.season = ? AND s.xp > 0 AND ${LISTED}`
  ).bind(prev).all();
  const byLeague = GB.LEAGUES.map(() => []);
  for (const r of results) byLeague[GB.leagueInfo(r.league).index].push([r.id, r.xp, r.created_at]);
  const up = [];
  const down = [];
  byLeague.forEach((list, league) => {
    list.sort(byScore);
    const m = GB.leagueMoves(league, list.length);
    up.push(...list.slice(0, m.up).map((e) => e[0]));
    down.push(...list.slice(list.length - m.down).map((e) => e[0]));
  });
  const top = GB.LEAGUES.length - 1;
  const writes = [
    env.DB.prepare("UPDATE users SET league_moved = 0 WHERE league_moved <> 0"),
    // Earned nothing last season: down one league.
    env.DB.prepare(
      "UPDATE users SET league = league - 1, league_moved = -1 WHERE league > 0 AND " +
        "id NOT IN (SELECT user_id FROM season_xp WHERE season = ? AND xp > 0)"
    ).bind(prev),
  ];
  const inChunks = (ids, sql) => {
    for (let i = 0; i < ids.length; i += 90) {
      const part = ids.slice(i, i + 90);
      writes.push(env.DB.prepare(sql + " WHERE id IN (" + part.map(() => "?").join(",") + ")").bind(...part));
    }
  };
  inChunks(up, `UPDATE users SET league = MIN(league + 1, ${top}), league_moved = 1`);
  inChunks(down, "UPDATE users SET league = MAX(league - 1, 0), league_moved = -1");
  writes.push(env.DB.prepare("DELETE FROM season_xp WHERE season < ?").bind(prev));
  await env.DB.batch(writes);
  rowsCache = null;
}

let snap = null; // this instance's copy of the latest snapshot
async function getSnapshot(env) {
  const ttl = num(env, "RANK_SNAPSHOT_SECONDS", 300) * 1000;
  const now = Date.now();
  if (ttl <= 0) {
    // Test server: always exact.
    await maybeRollSeason(env, now);
    return (snap = await buildSnapshot(env, now));
  }
  if (snap && now - snap.at < ttl && snap.season === GB.seasonKey(now)) return snap;
  const meta = await env.DB.prepare("SELECT built_at, building_until, season FROM snapshot_meta WHERE id = 1").first();
  if (meta && meta.season !== GB.seasonKey(now)) {
    await maybeRollSeason(env, now, meta);
    meta.built_at = 0;
  }
  // A fresh one exists (or is being built by someone else): use it.
  if (meta && (now - meta.built_at < ttl || meta.building_until > now)) {
    if (snap && snap.at === meta.built_at) return snap;
    const loaded = await loadSnapshot(env);
    if (loaded) return (snap = loaded);
  }
  // Otherwise build it, if nobody else has just started to.
  const claim = await env.DB.prepare("UPDATE snapshot_meta SET building_until = ? WHERE id = 1 AND building_until <= ? AND built_at <= ?")
    .bind(now + 30000, now, now - ttl)
    .run();
  if (claim.meta.changes !== 1) {
    const loaded = await loadSnapshot(env);
    if (loaded) return (snap = loaded);
  }
  const built = await buildSnapshot(env, now);
  if (claim.meta.changes === 1) await saveSnapshot(env, built);
  return (snap = built);
}

// Your place on a board: entries strictly ahead of your current score, minus
// your own (older) entry if it is among them. Works whether or not you were
// in the snapshot yet.
const indexes = new WeakMap(); // board list -> Map(id -> position)
function rankIn(s, name, id, score, created) {
  const list = s.boards[name] || [];
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const e = list[mid];
    if (e[1] > score || (e[1] === score && e[2] < created)) lo = mid + 1;
    else hi = mid;
  }
  let idx = indexes.get(list);
  if (!idx) indexes.set(list, (idx = new Map(list.map((e, i) => [e[0], i]))));
  const own = idx.has(id) ? idx.get(id) : -1;
  return { rank: own >= 0 && own < lo ? lo : lo + 1, of: list.length + (own >= 0 ? 0 : 1) };
}

// The caller's own place on every board (rank 0 = not on that board), and
// their season: league, rank inside it, and where the move-up / move-down
// lines are. `seconds` is the time inside that board's window.
async function ranksFor(user, env, s) {
  const now = Date.now();
  const hour = hourOf(now);
  const from = now - WEEK_MS;
  const seasonKey = GB.seasonKey(now);
  const [hours, weeks, season] = await env.DB.batch([
    env.DB.prepare(
      "SELECT COALESCE(SUM(seconds), 0) AS s7, COALESCE(SUM(CASE WHEN hour > ? THEN seconds ELSE 0 END), 0) AS s24 " +
        "FROM hours WHERE user_id = ? AND hour > ?"
    ).bind(hour - 24, user.id, hour - 7 * 24),
    env.DB.prepare("SELECT COALESCE(MAX(seconds), 0) AS m FROM sessions WHERE user_id = ? AND ended_at > ?").bind(user.id, from),
    env.DB.prepare("SELECT xp FROM season_xp WHERE user_id = ? AND season = ?").bind(user.id, seasonKey),
  ]);
  const running = user.session_seconds > 0 && user.last_hb_at > from ? user.session_seconds : 0;
  const base = {
    xp: user.xp,
    level: GB.levelForXp(user.xp),
    streak: liveStreak(user, todayFor(user, now)),
    bestStreak: user.streak_best || 0,
    bestSession: user.session_best || 0,
  };
  const scores = {
    level: user.xp,
    time: user.seconds || 0,
    time7d: hours.results[0].s7,
    time24h: hours.results[0].s24,
    streak: base.streak,
    streakBest: base.bestStreak,
    sessionBest: base.bestSession,
    sessionWeek: Math.max(weeks.results[0].m, running),
  };
  const listed = !user.hidden && !user.flagged;
  const place = (name, mine) =>
    listed && mine > 0 ? rankIn(s, name, user.id, mine, user.created_at) : { rank: 0, of: (s.boards[name] || []).length };
  const out = { hidden: !!user.hidden, flagged: !!user.flagged };
  for (const [name, b] of Object.entries(BOARDS)) {
    const mine = scores[name] || 0;
    const extra = b.window ? { seconds: mine } : b.week ? { seconds: user.seconds || 0, weekSession: mine } : { seconds: user.seconds || 0 };
    out[name] = Object.assign(place(name, mine), base, extra);
  }
  const league = GB.leagueInfo(user.league).index;
  const seasonXp = season.results.length ? season.results[0].xp : 0;
  const sp = place(seasonBoard(league), seasonXp);
  const moves = GB.leagueMoves(league, Math.max(sp.of, 1));
  out.season = Object.assign(sp, {
    league,
    xp: seasonXp,
    up: moves.up, // ranks 1..up move up at the end of the season
    down: moves.down, // the last `down` ranks move down
    moved: user.league_moved || 0, // +1 / -1 at the end of last season
  });
  return out;
}

// Medals (name colors): on every board, rows ranked 1-3 get `medal` 1, 2 or 3
// (gold, silver, bronze) for their rank on that board; 4th and below get none.
// Your own `me.medal` (the color of your name on the Goon tab) is your best
// top-3 placing on Level, Time watched (all time), Current streak or Longest
// session (all time).
const MEDAL_BOARDS = ["level", "time", "streak", "sessionBest"]; // streak = current streak
// Developers (DEV_IDS) get `dev: true` instead: a purple tag that takes the
// place of any medal color.
const devIds = (env) => new Set(String(env.DEV_IDS || "").split(",").map((x) => x.trim()).filter(Boolean));

// The top 10 of every board as display rows, from the snapshot plus a fresh
// read of those users (so names, levels and hiding show up right away).
// Reused for LEADERBOARD_CACHE_SECONDS per server instance.
let rowsCache = null; // { at, snapAt, boards: { name: rows }, ids: { name: [id] } }
async function boardRows(env, s) {
  const ttl = num(env, "LEADERBOARD_CACHE_SECONDS", 60) * 1000;
  if (rowsCache && rowsCache.snapAt === s.at && Date.now() - rowsCache.at < ttl) return rowsCache;
  // A few spare entries per board, in case some of the top hid since the snapshot.
  const want = new Set();
  for (const list of Object.values(s.boards)) for (const e of list.slice(0, BOARD_SIZE + 5)) want.add(e[0]);
  const ids = [...want];
  const reads = [];
  for (let i = 0; i < ids.length; i += 90) {
    const part = ids.slice(i, i + 90);
    reads.push(
      env.DB.prepare(
        "SELECT id, display_name, xp, seconds, streak_cur, streak_best, streak_day, session_best, tz_offset, hidden, flagged " +
          "FROM users WHERE id IN (" + part.map(() => "?").join(",") + ")"
      ).bind(...part)
    );
  }
  const details = new Map();
  for (const r of reads.length ? await env.DB.batch(reads) : []) for (const u of r.results) details.set(u.id, u);
  const now = Date.now();
  const out = { at: now, snapAt: s.at, boards: {}, ids: {} };
  for (const [name, list] of Object.entries(s.boards)) {
    const rows = [];
    const rowIds = [];
    for (const [id, score] of list) {
      if (rows.length >= BOARD_SIZE) break;
      const u = details.get(id);
      if (!u || u.hidden || u.flagged) continue;
      const b = BOARDS[name] || {};
      rows.push({
        rank: rows.length + 1,
        name: u.display_name || "Anonymous",
        level: GB.levelForXp(u.xp),
        xp: u.xp,
        seconds: b.window ? score : u.seconds,
        streak: liveStreak(u, GB.dayKey(now, u.tz_offset || 0)),
        bestStreak: u.streak_best || 0,
        bestSession: u.session_best || 0,
        ...(b.week ? { weekSession: score } : {}),
        ...(BOARDS[name] ? {} : { seasonXp: score }),
      });
      rowIds.push(id);
    }
    out.boards[name] = rows;
    out.ids[name] = rowIds;
  }
  rowsCache = out;
  return out;
}

// "Others gooning right now": users with a running session that sent a
// heartbeat (or started) in the last few minutes, not counting the caller or
// anyone hidden from the leaderboards. Heartbeats come once a minute while
// time is counting, so a paused session drops out after LIVE_WINDOW_MS.
const LIVE_WINDOW_MS = 3 * 60 * 1000;
async function othersLive(user, env) {
  const r = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM users WHERE last_hb_at > ? AND session_id IS NOT NULL AND hidden = 0 AND id != ?"
  )
    .bind(Date.now() - LIVE_WINDOW_MS, user.id)
    .first();
  return r ? r.n : 0;
}

// Every board in one call, plus this week's season (the top 10 of every
// league) and your own ranks when signed in, so the popup needs one request
// a minute for all of it.
async function leaderboards(user, env) {
  const s = await getSnapshot(env);
  const all = await boardRows(env, s);
  const medal = new Map(); // user id -> 1..3
  for (const n of MEDAL_BOARDS) {
    all.ids[n].slice(0, 3).forEach((id, place) => {
      if (!medal.has(id) || medal.get(id) > place + 1) medal.set(id, place + 1);
    });
  }
  const devs = devIds(env);
  const decorate = (n) =>
    all.boards[n].map((row, j) => {
      if (devs.has(all.ids[n][j])) return Object.assign({}, row, { dev: true });
      return row.rank <= 3 ? Object.assign({}, row, { medal: row.rank }) : row;
    });
  const boards = {};
  for (const n of Object.keys(BOARDS)) boards[n] = decorate(n);
  const start = GB.seasonStart(s.at);
  const body = {
    updatedAt: s.at,
    boards,
    season: {
      id: s.season,
      startsAt: start,
      endsAt: start + GB.SEASON_MS,
      leagues: GB.LEAGUES.map((_, i) => decorate(seasonBoard(i))),
    },
  };
  if (user) {
    body.me = await ranksFor(user, env, s);
    body.me.medal = user.hidden || user.flagged ? 0 : medal.get(user.id) || 0;
    body.me.dev = devs.has(user.id);
    body.me.othersLive = await othersLive(user, env);
  }
  return json(body, 200, { "cache-control": user ? "no-store" : "public, max-age=60" });
}

// Older extension copies: one board per call, and ranks separately.
async function leaderboardOne(url, env) {
  const name = url.searchParams.get("board") || "level";
  if (!BOARDS[name]) return fail(400, "bad_board", "Unknown board.");
  const s = await getSnapshot(env);
  const all = await boardRows(env, s);
  return json({ board: name, updatedAt: s.at, rows: all.boards[name] }, 200, { "cache-control": "public, max-age=60" });
}

async function setHidden(user, body, env) {
  const hidden = body.hidden ? 1 : 0;
  await env.DB.prepare("UPDATE users SET hidden = ? WHERE id = ?").bind(hidden, user.id).run();
  user.hidden = hidden;
  rowsCache = null; // show the change right away on this instance
  return me(user, env);
}

async function deleteMe(user, env) {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM days WHERE user_id = ?").bind(user.id),
    env.DB.prepare("DELETE FROM hours WHERE user_id = ?").bind(user.id),
    env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(user.id),
    env.DB.prepare("DELETE FROM season_xp WHERE user_id = ?").bind(user.id),
    env.DB.prepare("DELETE FROM users WHERE id = ?").bind(user.id),
  ]);
  rowsCache = null;
  return json({ deleted: true });
}

// ---------- rate limits ----------
//
// Cloudflare rate-limit counters (see wrangler.jsonc), checked before any
// database read so a flood can't use up the database's daily allowance:
//   RL_NETWORK: every request, per network address (people sharing a
//               network share this one).
//   RL_POLL:    per ID, for what the extension does on its own each minute:
//               a heartbeat or a profile refresh, the leaderboards, and
//               nothing else (rules downloads only count per network).
//   RL_ACTION:  per ID, for things you click: start/end, name, hide, delete.
// Requests over a limit get 429 "rate_limited"; the extension waits a minute.
// Note: blocked requests still count toward Cloudflare's daily Worker request
// allowance; only a rule in front of the Worker (custom domain) avoids that.

const POLL_ROUTES = new Set(["GET /v1/me", "POST /v1/heartbeat", "GET /v1/leaderboards", "GET /v1/leaderboard", "GET /v1/leaderboard/me"]);

async function overLimit(binding, key) {
  if (!binding || !key) return false;
  try {
    const { success } = await binding.limit({ key });
    return !success;
  } catch (e) {
    return false; // never lock everyone out because the counter had a problem
  }
}

function rateLimited() {
  const r = fail(429, "rate_limited", "Too many requests. Try again in a minute.", { retryIn: 60 });
  r.headers.set("retry-after", "60");
  return r;
}

// The ID a request claims to be, before checking its secret (so limits apply
// before the database is read).
function claimedId(req) {
  const m = /^Bearer (\d{10})\./.exec(req.headers.get("authorization") || "");
  return m ? m[1] : null;
}

// ---------- router ----------

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const key = req.method + " " + path;
    try {
      if (key === "GET /") return new Response("GBuddy API\n", { headers: { "content-type": "text/plain" } });
      if (await overLimit(env.RL_NETWORK, req.headers.get("cf-connecting-ip") || "local")) return rateLimited();

      if (key === "GET /v1/rules") return json(rules, 200, { "cache-control": "public, max-age=300" });
      if (key === "POST /v1/register") return register(req, env);

      const id = claimedId(req);
      if (id && (await overLimit(POLL_ROUTES.has(key) ? env.RL_POLL : env.RL_ACTION, id))) return rateLimited();

      // Signing in is optional for these: without it you get the public part.
      if (key === "GET /v1/leaderboards") {
        const u = id ? await authUser(req, env) : null;
        if (u) await applyTz(u, req, env);
        return leaderboards(u, env);
      }
      if (key === "GET /v1/leaderboard") return leaderboardOne(url, env);

      const routes = {
        "GET /v1/me": (u) => me(u, env),
        "POST /v1/name": (u, b) => setName(u, b, env),
        "POST /v1/session/start": (u) => startSession(u, env),
        "POST /v1/session/end": (u, b) => endSession(u, b, env),
        "POST /v1/heartbeat": (u, b) => heartbeat(u, b, env),
        "POST /v1/delete": (u) => deleteMe(u, env),
        "GET /v1/leaderboard/me": async (u) => json(await ranksFor(u, env, await getSnapshot(env))),
        "POST /v1/hidden": (u, b) => setHidden(u, b, env),
      };
      const route = routes[key];
      if (!route) return fail(404, "not_found", "No such endpoint.");
      let body = {};
      if (req.method === "POST") {
        const r = await readBody(req);
        if (r.error) return r.error;
        body = r.body;
      }
      const user = await authUser(req, env);
      if (!user) return fail(401, "unauthorized", "Unknown ID or wrong secret.");
      await applyTz(user, req, env);
      return await route(user, body);
    } catch (e) {
      console.error(e && e.stack ? e.stack : e);
      return fail(500, "server_error", "Something went wrong on the server.");
    }
  },
};
