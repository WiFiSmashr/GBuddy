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

// Last 8 days of totals as { "YYYY-MM-DD": { seconds, xp } }: enough for the
// 7-day streak and today's cap.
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

// The stored current streak, or 0 once a whole UTC day has passed without
// a qualifying day (the last one is neither today nor yesterday).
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
    streak: liveStreak(user, today),
    bestStreak: user.streak_best || 0,
    bestSession: user.session_best || 0, // longest session ever, counted seconds
    streakDay: GB.streakDayFor(days, today),
    hidden: !!user.hidden,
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
  const today = GB.dayKey(Date.now());
  return json(profileOf(user, await recentDays(env, user.id, today), today, env));
}

async function setName(user, body, env) {
  const now = Date.now();
  // Clearing the name (back to "Anonymous") is always allowed.
  if (body.name === null || String(body.name || "").trim() === "") {
    await env.DB.prepare("UPDATE users SET display_name = NULL WHERE id = ?").bind(user.id).run();
    user.display_name = null;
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

// Body: { session, seq, nonce, parts: [{ kind: "video"|"scroll", event?: domain, seconds }] }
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
    clean.push({ kind, event: typeof p.event === "string" ? p.event.slice(0, 100) : null, seconds });
    claimed += seconds;
  }

  // Never more than 1 second per real second since the last heartbeat (one
  // active session per ID, so this holds across tabs and devices), and never
  // more than one heartbeat's maximum.
  const allowed = Math.min(claimed, elapsed, num(env, "MAX_HEARTBEAT_SECONDS", 600));
  const scale = claimed > 0 ? allowed / claimed : 0;

  const today = GB.dayKey(now);
  const days = await recentDays(env, user.id, today);
  const streakDay = GB.streakDayFor(days, today);
  const scrollRate = (rules.comics && rules.comics.multiplier) || 0.5;
  let daySeconds = (days[today] && days[today].seconds) || 0;
  let gainedSeconds = 0;
  let gainedXp = 0;
  for (const p of clean) {
    const rate = p.kind === "scroll" ? scrollRate : 1;
    const eventMult = GB.eventMultiplierByDomain(p.event, rules, today);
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

  const nonce = randomToken(16);
  // Only applies if nobody else used this seq/nonce in the meantime.
  const upd = await env.DB.prepare(
    "UPDATE users SET session_seq = ?, session_nonce = ?, last_hb_at = ?, xp = xp + ?, seconds = seconds + ?, " +
      "streak_cur = ?, streak_best = ?, streak_day = ?, " +
      "session_seconds = session_seconds + ?, session_best = MAX(session_best, session_seconds + ?) " +
      "WHERE id = ? AND session_id = ? AND session_seq = ? AND session_nonce = ?"
  )
    .bind(body.seq, nonce, now, gainedXp, gainedSeconds, streakCur, streakBest, streakLast, gainedSeconds, gainedSeconds, user.id, user.session_id, user.session_seq, user.session_nonce)
    .run();
  if (upd.meta.changes !== 1) return fail(409, "out_of_sync", "Heartbeat out of order or repeated.");
  if (gainedSeconds > 0 || gainedXp > 0) {
    await env.DB.prepare(
      "INSERT INTO days (user_id, day, seconds, xp) VALUES (?, ?, ?, ?) " +
        "ON CONFLICT (user_id, day) DO UPDATE SET seconds = seconds + excluded.seconds, xp = xp + excluded.xp"
    )
      .bind(user.id, today, gainedSeconds, gainedXp)
      .run();
  }
  if (gainedSeconds > 0) {
    // For the rolling 7-day / 24-hour time boards.
    await env.DB.prepare(
      "INSERT INTO hours (user_id, hour, seconds) VALUES (?, ?, ?) " +
        "ON CONFLICT (user_id, hour) DO UPDATE SET seconds = seconds + excluded.seconds"
    )
      .bind(user.id, hourOf(now), gainedSeconds)
      .run();
    await pruneHours(env, now);
  }
  const t = days[today] || { seconds: 0, xp: 0 };
  days[today] = { seconds: t.seconds + gainedSeconds, xp: t.xp + gainedXp };
  user.xp += gainedXp;
  user.session_seq = body.seq;
  user.streak_cur = streakCur;
  user.streak_best = streakBest;
  user.streak_day = streakLast;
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
// qualifying day is today or yesterday) and "streakBest" (longest ever).
// Hidden users and users with nothing in the window are left out. Rows show
// rank, display name (or "Anonymous"), level, XP, time and streaks; never IDs.

const HOUR_MS = 3600 * 1000;
const hourOf = (ms) => Math.floor(ms / HOUR_MS);
const BOARDS = {
  level: { col: "xp" },
  time: { col: "seconds" },
  time7d: { hours: 7 * 24 },
  time24h: { hours: 24 },
  streak: { col: "streak_cur", live: true },
  streakBest: { col: "streak_best" },
  sessionBest: { col: "session_best" },
  sessionWeek: { sessionMs: 7 * 86400 * 1000 },
};
// Each user's sessions in the window: filed ones, plus the one still running.
const WEEK_SESSIONS =
  "SELECT user_id, seconds FROM sessions WHERE ended_at > ? " +
  "UNION ALL SELECT id, session_seconds FROM users WHERE session_seconds > 0 AND last_hb_at > ?";
const yesterdayKey = () => GB.prevDayKey(GB.dayKey(Date.now()));
// Extra condition (and its value) for boards that only list live streaks.
const liveCond = (b) => (b.live ? { sql: " AND streak_day >= ?", args: [yesterdayKey()] } : { sql: "", args: [] });
const BOARD_SIZE = 10;
const boardCache = new Map(); // board -> { at, rows }: per server instance, saves database reads

// Per-hour rows older than the longest window are deleted (at most every 10
// minutes per server instance), so the server never keeps more than a week of them.
let lastPrune = 0;
async function pruneHours(env, now) {
  if (now - lastPrune < 10 * 60 * 1000) return;
  lastPrune = now;
  await env.DB.batch([
    env.DB.prepare("DELETE FROM hours WHERE hour <= ?").bind(hourOf(now) - 7 * 24),
    env.DB.prepare("DELETE FROM sessions WHERE ended_at <= ?").bind(now - 7 * 86400 * 1000),
  ]);
}

const toRows = (results) => {
  const today = GB.dayKey(Date.now());
  return results.map((r, i) => ({
    rank: i + 1,
    name: r.display_name || "Anonymous",
    level: GB.levelForXp(r.xp),
    xp: r.xp,
    seconds: r.seconds,
    streak: liveStreak(r, today),
    bestStreak: r.streak_best || 0,
    bestSession: r.session_best || 0,
    ...(r.week_session != null ? { weekSession: r.week_session } : {}),
  }));
};

async function boardRows(name, env) {
  const board = BOARDS[name];
  const ttl = num(env, "LEADERBOARD_CACHE_SECONDS", 60) * 1000;
  const cached = boardCache.get(name);
  if (cached && Date.now() - cached.at < ttl) return cached;
  let results;
  if (board.col) {
    ({ results } = await env.DB.prepare(
      `SELECT id, display_name, xp, seconds, streak_cur, streak_best, streak_day, session_best FROM users ` +
        `WHERE hidden = 0 AND ${board.col} > 0${liveCond(board).sql} ORDER BY ${board.col} DESC, created_at ASC LIMIT ?`
    )
      .bind(...liveCond(board).args, BOARD_SIZE)
      .all());
  } else if (board.sessionMs) {
    const from = Date.now() - board.sessionMs;
    ({ results } = await env.DB.prepare(
      "SELECT u.id, u.display_name, u.xp, u.seconds, u.streak_cur, u.streak_best, u.streak_day, u.session_best, " +
        `MAX(s.seconds) AS week_session FROM (${WEEK_SESSIONS}) s JOIN users u ON u.id = s.user_id ` +
        "WHERE u.hidden = 0 GROUP BY s.user_id ORDER BY week_session DESC, u.created_at ASC LIMIT ?"
    )
      .bind(from, from, BOARD_SIZE)
      .all());
  } else {
    ({ results } = await env.DB.prepare(
      "SELECT u.id, u.display_name, u.xp, u.streak_cur, u.streak_best, u.streak_day, u.session_best, SUM(h.seconds) AS seconds FROM hours h JOIN users u ON u.id = h.user_id " +
        "WHERE h.hour > ? AND u.hidden = 0 GROUP BY h.user_id HAVING SUM(h.seconds) > 0 " +
        "ORDER BY seconds DESC, u.created_at ASC LIMIT ?"
    )
      .bind(hourOf(Date.now()) - board.hours, BOARD_SIZE)
      .all());
  }
  // IDs stay on the server: kept beside the rows only to work out medals.
  const entry = { at: Date.now(), rows: toRows(results), ids: results.map((x) => x.id) };
  boardCache.set(name, entry);
  return entry;
}

// The caller's own place on every board (rank 0 = not on that board).
// `seconds` is the time inside that board's window.
async function ranksFor(user, env) {
  const out = { hidden: !!user.hidden };
  const today = GB.dayKey(Date.now());
  const base = {
    xp: user.xp,
    level: GB.levelForXp(user.xp),
    streak: liveStreak(user, today),
    bestStreak: user.streak_best || 0,
    bestSession: user.session_best || 0,
  };
  for (const [name, b] of Object.entries(BOARDS)) {
    let mine, of, rank = 0;
    if (b.col) {
      const live = liveCond(b);
      mine = b.live ? base.streak : user[b.col] || 0;
      of = (await env.DB.prepare(`SELECT COUNT(*) AS n FROM users WHERE hidden = 0 AND ${b.col} > 0${live.sql}`)
        .bind(...live.args)
        .first()).n;
      if (!user.hidden && mine > 0) {
        const ahead = await env.DB.prepare(
          `SELECT COUNT(*) AS n FROM users WHERE hidden = 0${live.sql} AND (${b.col} > ? OR (${b.col} = ? AND created_at < ?))`
        )
          .bind(...live.args, mine, mine, user.created_at)
          .first();
        rank = ahead.n + 1;
      }
      out[name] = Object.assign({ rank, of }, base, { seconds: user.seconds || 0 });
    } else if (b.sessionMs) {
      const from = Date.now() - b.sessionMs;
      const best =
        `SELECT s.user_id, MAX(s.seconds) AS m, u.created_at AS c FROM (${WEEK_SESSIONS}) s JOIN users u ON u.id = s.user_id ` +
        "WHERE u.hidden = 0 GROUP BY s.user_id";
      mine = (await env.DB.prepare(`SELECT COALESCE(MAX(seconds), 0) AS m FROM (${WEEK_SESSIONS}) WHERE user_id = ?`)
        .bind(from, from, user.id)
        .first()).m;
      of = (await env.DB.prepare(`SELECT COUNT(*) AS n FROM (${best})`).bind(from, from).first()).n;
      if (!user.hidden && mine > 0) {
        const ahead = await env.DB.prepare(`SELECT COUNT(*) AS n FROM (${best}) WHERE m > ? OR (m = ? AND c < ?)`)
          .bind(from, from, mine, mine, user.created_at)
          .first();
        rank = ahead.n + 1;
      }
      out[name] = Object.assign({ rank, of }, base, { seconds: user.seconds || 0, weekSession: mine });
    } else {
      const from = hourOf(Date.now()) - b.hours;
      mine = (await env.DB.prepare("SELECT COALESCE(SUM(seconds), 0) AS s FROM hours WHERE user_id = ? AND hour > ?")
        .bind(user.id, from)
        .first()).s;
      const sums =
        "SELECT h.user_id, SUM(h.seconds) AS s, u.created_at AS c FROM hours h JOIN users u ON u.id = h.user_id " +
        "WHERE h.hour > ? AND u.hidden = 0 GROUP BY h.user_id HAVING SUM(h.seconds) > 0";
      of = (await env.DB.prepare(`SELECT COUNT(*) AS n FROM (${sums})`).bind(from).first()).n;
      if (!user.hidden && mine > 0) {
        const ahead = await env.DB.prepare(`SELECT COUNT(*) AS n FROM (${sums}) WHERE s > ? OR (s = ? AND c < ?)`)
          .bind(from, mine, mine, user.created_at)
          .first();
        rank = ahead.n + 1;
      }
      out[name] = Object.assign({ rank, of }, base, { seconds: mine });
    }
  }
  return out;
}

// Every board in one call, plus your own ranks when signed in, so the popup
// needs one request a minute for all of it.
// Medals (name colors): on every board, rows ranked 1-3 get `medal` 1, 2 or 3
// (gold, silver, bronze) for their rank on that board; 4th and below get none.
// Your own `me.medal` (the color of your name on the Goon tab) is your best
// top-3 placing on Level, Time watched (all time), Current streak or Longest
// session (all time).
const MEDAL_BOARDS = ["level", "time", "streak", "sessionBest"]; // streak = current streak
// Developers (DEV_IDS) get `dev: true` instead: a purple tag that takes the
// place of any medal color.
const devIds = (env) => new Set(String(env.DEV_IDS || "").split(",").map((x) => x.trim()).filter(Boolean));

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

async function leaderboards(user, env) {
  const names = Object.keys(BOARDS);
  const entries = await Promise.all(names.map((n) => boardRows(n, env)));
  const medal = new Map(); // user id -> 1..3
  names.forEach((n, i) => {
    if (!MEDAL_BOARDS.includes(n)) return;
    entries[i].ids.slice(0, 3).forEach((id, place) => {
      if (!medal.has(id) || medal.get(id) > place + 1) medal.set(id, place + 1);
    });
  });
  const devs = devIds(env);
  const boards = {};
  names.forEach((n, i) => {
    boards[n] = entries[i].rows.map((row, j) => {
      const id = entries[i].ids[j];
      if (devs.has(id)) return Object.assign({}, row, { dev: true });
      return row.rank <= 3 ? Object.assign({}, row, { medal: row.rank }) : row;
    });
  });
  const body = { updatedAt: Math.min(...entries.map((e) => e.at)), boards };
  if (user) {
    body.me = await ranksFor(user, env);
    body.me.medal = user.hidden ? 0 : medal.get(user.id) || 0;
    body.me.dev = devs.has(user.id);
    body.me.othersLive = await othersLive(user, env);
  }
  return json(body, 200, { "cache-control": user ? "no-store" : "public, max-age=60" });
}

// Older extension copies: one board per call, and ranks separately.
async function leaderboardOne(url, env) {
  const name = url.searchParams.get("board") || "level";
  if (!BOARDS[name]) return fail(400, "bad_board", "Unknown board.");
  const b = await boardRows(name, env);
  return json({ board: name, updatedAt: b.at, rows: b.rows }, 200, { "cache-control": "public, max-age=60" });
}

async function setHidden(user, body, env) {
  const hidden = body.hidden ? 1 : 0;
  await env.DB.prepare("UPDATE users SET hidden = ? WHERE id = ?").bind(hidden, user.id).run();
  user.hidden = hidden;
  boardCache.clear(); // show the change right away on this instance
  return me(user, env);
}

async function deleteMe(user, env) {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM days WHERE user_id = ?").bind(user.id),
    env.DB.prepare("DELETE FROM hours WHERE user_id = ?").bind(user.id),
    env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(user.id),
    env.DB.prepare("DELETE FROM users WHERE id = ?").bind(user.id),
  ]);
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
      if (key === "GET /v1/leaderboards") return leaderboards(id ? await authUser(req, env) : null, env);
      if (key === "GET /v1/leaderboard") return leaderboardOne(url, env);

      const routes = {
        "GET /v1/me": (u) => me(u, env),
        "POST /v1/name": (u, b) => setName(u, b, env),
        "POST /v1/session/start": (u) => startSession(u, env),
        "POST /v1/session/end": (u, b) => endSession(u, b, env),
        "POST /v1/heartbeat": (u, b) => heartbeat(u, b, env),
        "POST /v1/delete": (u) => deleteMe(u, env),
        "GET /v1/leaderboard/me": async (u) => json(await ranksFor(u, env)),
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
      return await route(user, body);
    } catch (e) {
      console.error(e && e.stack ? e.stack : e);
      return fail(500, "server_error", "Something went wrong on the server.");
    }
  },
};
