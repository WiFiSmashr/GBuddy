// API tests. Run against the test server (fresh database, short limits):
//   start it with server/scripts/dev-test.cmd, then `npm test` in server/.
// GBUDDY_API overrides the address (default http://127.0.0.1:8788).
import test from "node:test";
import assert from "node:assert/strict";
import { checkDisplayName } from "../src/names.js";

const BASE = process.env.GBUDDY_API || "http://127.0.0.1:8788";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Locally the test server takes the network address from this header, so each
// run gets its own sign-up allowance. (On Cloudflare the real address is used.)
const randomIp = () => "10." + [1, 2, 3].map(() => Math.floor(Math.random() * 250) + 1).join(".");
const RUN_IP = randomIp();

async function call(method, path, { auth, body, ip } = {}) {
  const headers = { "cf-connecting-ip": ip || RUN_IP };
  if (auth) headers.authorization = "Bearer " + auth.id + "." + auth.secret;
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => null);
  return { status: res.status, data };
}

let user;

test("register gives a 10-digit ID and a secret", async () => {
  const r = await call("POST", "/v1/register");
  assert.equal(r.status, 201);
  assert.match(r.data.id, /^[1-9]\d{9}$/);
  assert.ok(r.data.secret.length >= 40);
  user = r.data;
});

test("calls without the right secret are refused", async () => {
  assert.equal((await call("GET", "/v1/me")).status, 401);
  const wrong = { id: user.id, secret: user.secret.slice(0, -2) + (user.secret.endsWith("AA") ? "BB" : "AA") };
  assert.equal((await call("GET", "/v1/me", { auth: wrong })).status, 401);
});

test("a new user starts at 0 XP, level 1, Anonymous", async () => {
  const r = await call("GET", "/v1/me", { auth: user });
  assert.equal(r.status, 200);
  assert.equal(r.data.xp, 0);
  assert.equal(r.data.level, 1);
  assert.equal(r.data.displayName, null);
  assert.equal(r.data.streak, 0);
});

test("display names are checked", async () => {
  for (const bad of ["ab", "x".repeat(21), "Ünïcode", "GBuddy Admin", "n1gg3r", "big fag", "Hitler99",
    "cheapsite.xyz", "cheap site . com", "site dot com", "visit www site", "5551234567", "555 123 4567"]) {
    const r = await call("POST", "/v1/name", { auth: user, body: { name: bad } });
    assert.equal(r.status, 400, bad);
  }
  const ok = await call("POST", "/v1/name", { auth: user, body: { name: "  Test   Pilot " } });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.displayName, "Test Pilot");
  // Ordinary names with dots or a few digits are fine.
  for (const fine of ["Mr. Bean", "Gooner 2026", "Dot Matrix"]) {
    assert.equal(checkDisplayName(fine).error, undefined, fine);
  }
  // Whole words only: an ordinary word containing a short blocked word passes.
  // (Rename cooldown is ~2 s on the test server.)
  const soon = await call("POST", "/v1/name", { auth: user, body: { name: "Spicy Coconut" } });
  assert.equal(soon.status, 429);
  assert.equal(soon.data.error, "name_cooldown");
  await sleep(2200);
  const later = await call("POST", "/v1/name", { auth: user, body: { name: "Spicy Coconut" } });
  assert.equal(later.status, 200);
  assert.equal(later.data.displayName, "Spicy Coconut");
  const cleared = await call("POST", "/v1/name", { auth: user, body: { name: "" } });
  assert.equal(cleared.data.displayName, null);
});

test("heartbeats: server clock, sequence, nonce, rates", async () => {
  // No session yet.
  let r = await call("POST", "/v1/heartbeat", { auth: user, body: { session: "x", seq: 1, nonce: "x", parts: [] } });
  assert.equal(r.status, 409);

  const s = (await call("POST", "/v1/session/start", { auth: user })).data;
  assert.equal(s.seq, 0);

  // Too soon after the session started (test server minimum: 1 s).
  r = await call("POST", "/v1/heartbeat", {
    auth: user,
    body: { session: s.session, seq: 1, nonce: s.nonce, parts: [{ kind: "video", seconds: 1 }] },
  });
  assert.equal(r.status, 429);
  assert.equal(r.data.error, "too_soon");

  // Claiming 500 s after ~1.5 s only credits ~1.5 s: never more than real time.
  await sleep(1500);
  const t0 = Date.now();
  r = await call("POST", "/v1/heartbeat", {
    auth: user,
    body: { session: s.session, seq: 1, nonce: s.nonce, parts: [{ kind: "video", seconds: 500 }] },
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.ok(r.data.credited >= 1.4 && r.data.credited <= 3, "credited " + r.data.credited);
  assert.ok(Math.abs(r.data.gained - r.data.credited / 10) < 1e-9, "video: 1 XP per 10 s on day 1");
  assert.equal(r.data.seq, 1);
  const first = r.data;

  // Sending the same heartbeat again is refused.
  r = await call("POST", "/v1/heartbeat", {
    auth: user,
    body: { session: s.session, seq: 1, nonce: s.nonce, parts: [{ kind: "video", seconds: 1 }] },
  });
  assert.equal(r.status, 409);
  assert.equal(r.data.error, "out_of_sync");

  // Browsing (scroll) earns half; honest claims under real time are taken as-is.
  await sleep(2100);
  r = await call("POST", "/v1/heartbeat", {
    auth: user,
    body: { session: s.session, seq: 2, nonce: first.nonce, parts: [{ kind: "scroll", seconds: 2 }] },
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.credited, 2);
  assert.ok(Math.abs(r.data.gained - 0.1) < 1e-9, "2 s browsing at 0.5x = 0.1 XP");
  // An event the rules file doesn't have today is ignored (no bonus).
  await sleep(1100);
  const r3 = await call("POST", "/v1/heartbeat", {
    auth: user,
    body: { session: s.session, seq: 3, nonce: r.data.nonce, parts: [{ kind: "video", event: "made-up.example", seconds: 1 }] },
  });
  assert.equal(r3.status, 200);
  assert.ok(Math.abs(r3.data.gained - 0.1) < 1e-9, "no event bonus");

  // Totals add up and today's numbers match.
  const me = (await call("GET", "/v1/me", { auth: user })).data;
  const total = first.gained + 0.1 + 0.1;
  assert.ok(Math.abs(me.xp - total) < 1e-9);
  assert.ok(Math.abs(me.today.seconds - (first.credited + 3)) < 1e-9);
  assert.ok(Math.abs(me.today.xp - total) < 1e-9);
  assert.equal(me.session, s.session);

  // A newer session replaces the old one: only the newest earns.
  const s2 = (await call("POST", "/v1/session/start", { auth: user })).data;
  await sleep(1100);
  r = await call("POST", "/v1/heartbeat", {
    auth: user,
    body: { session: s.session, seq: 4, nonce: r3.data.nonce, parts: [{ kind: "video", seconds: 1 }] },
  });
  assert.equal(r.status, 409);
  assert.equal(r.data.error, "no_session");

  // Junk parts are ignored, not credited.
  r = await call("POST", "/v1/heartbeat", {
    auth: user,
    body: { session: s2.session, seq: 1, nonce: s2.nonce, parts: [{ kind: "xp", seconds: 99 }, { kind: "video", seconds: -5 }, { kind: "video", seconds: "lots" }] },
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.credited, 0);
  assert.equal(r.data.gained, 0);

  // Ending the session stops heartbeats.
  await call("POST", "/v1/session/end", { auth: user, body: { session: s2.session } });
  await sleep(1100);
  r = await call("POST", "/v1/heartbeat", {
    auth: user,
    body: { session: s2.session, seq: 2, nonce: r.data.nonce, parts: [{ kind: "video", seconds: 1 }] },
  });
  assert.equal(r.status, 409);
});

test("there is no way to add XP directly", async () => {
  for (const path of ["/v1/xp", "/v1/add", "/v1/me"]) {
    const r = await call("POST", path, { auth: user, body: { xp: 1000000 } });
    assert.equal(r.status, 404, path);
  }
});

test("the rules file is served", async () => {
  const r = await call("GET", "/v1/rules");
  assert.equal(r.status, 200);
  assert.ok(r.data.version);
});

test("delete removes the account", async () => {
  const other = (await call("POST", "/v1/register")).data;
  assert.equal((await call("POST", "/v1/delete", { auth: other })).status, 200);
  assert.equal((await call("GET", "/v1/me", { auth: other })).status, 401);
});

test("new IDs per network are limited (test server: 3 a day)", async () => {
  const ip = randomIp();
  for (let i = 0; i < 3; i++) assert.equal((await call("POST", "/v1/register", { ip })).status, 201);
  const r = await call("POST", "/v1/register", { ip });
  assert.equal(r.status, 429);
  assert.equal(r.data.error, "register_limit");
  // Another network is unaffected.
  assert.equal((await call("POST", "/v1/register", { ip: randomIp() })).status, 201);
});

// Earn exactly `seconds` of one kind: open a session, wait a bit longer than
// that, and claim it (honest claims under real time are credited as-is).
async function earn(auth, kind, seconds) {
  const s = (await call("POST", "/v1/session/start", { auth })).data;
  await sleep(seconds * 1000 + 200);
  const r = await call("POST", "/v1/heartbeat", {
    auth,
    body: { session: s.session, seq: 1, nonce: s.nonce, parts: [{ kind, seconds }] },
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.credited, seconds);
  await call("POST", "/v1/session/end", { auth, body: { session: s.session } });
}

test("leaderboards: level (by XP) and time watched, hidden users left out", async () => {
  const tag = Math.random().toString(36).slice(2, 7);
  const mk = async (name) => {
    const u = (await call("POST", "/v1/register", { ip: randomIp() })).data;
    assert.equal((await call("POST", "/v1/name", { auth: u, body: { name } })).status, 200);
    return u;
  };
  const vid = await mk("Vid " + tag); // 2 s video  = 0.2 XP, 2 s
  const scr = await mk("Scr " + tag); // 3 s browse = 0.15 XP, 3 s
  const hid = await mk("Hid " + tag); // 4 s video, then hidden
  await Promise.all([earn(vid, "video", 2), earn(scr, "scroll", 3), earn(hid, "video", 4)]);

  const board = async (b) => (await call("GET", "/v1/leaderboard?board=" + b)).data.rows;
  let level = await board("level");
  const at = (rows, name) => rows.findIndex((r) => r.name === name);
  assert.ok(at(level, "Hid " + tag) < at(level, "Vid " + tag), "most XP first");
  assert.ok(at(level, "Vid " + tag) < at(level, "Scr " + tag), "XP decides the level board");
  const time = await board("time");
  assert.ok(at(time, "Scr " + tag) < at(time, "Vid " + tag), "time board ignores XP");
  const row = level[at(level, "Vid " + tag)];
  assert.deepEqual(Object.keys(row).sort(), ["bestSession", "bestStreak", "level", "name", "rank", "seconds", "streak", "xp"], "no IDs in rows");
  assert.equal(row.rank, at(level, "Vid " + tag) + 1);
  assert.ok(level.every((r) => r.xp > 0), "nobody with 0 XP");

  // Own ranks match the board.
  let mine = (await call("GET", "/v1/leaderboard/me", { auth: scr })).data;
  assert.equal(mine.time.rank, at(time, "Scr " + tag) + 1);
  assert.equal(mine.level.rank, at(level, "Scr " + tag) + 1);
  assert.equal(mine.time.seconds, 3);

  // Hiding takes you off both boards; you keep your XP.
  const h = await call("POST", "/v1/hidden", { auth: hid, body: { hidden: true } });
  assert.equal(h.data.hidden, true);
  assert.ok(Math.abs(h.data.xp - 0.4) < 1e-9);
  level = await board("level");
  assert.equal(at(level, "Hid " + tag), -1, "hidden user not listed");
  mine = (await call("GET", "/v1/leaderboard/me", { auth: hid })).data;
  assert.equal(mine.hidden, true);
  assert.equal(mine.level.rank, 0);
  await call("POST", "/v1/hidden", { auth: hid, body: { hidden: false } });
  assert.ok(at(await board("level"), "Hid " + tag) >= 0, "back after un-hiding");

  // The combined call the extension uses: both boards, plus your ranks when signed in.
  const both = (await call("GET", "/v1/leaderboards", { auth: scr })).data;
  const noMedal = (rows) => rows.map(({ medal, ...r }) => r); // medals are only on the combined call
  assert.deepEqual(noMedal(both.boards.level), await board("level"));
  assert.deepEqual(noMedal(both.boards.time), await board("time"));
  assert.equal(both.me.time.rank, at(both.boards.time, "Scr " + tag) + 1);
  const anon = (await call("GET", "/v1/leaderboards")).data;
  assert.equal(anon.me, undefined, "no ranks without signing in");
  assert.ok(Array.isArray(anon.boards.level));

  // A new user with no XP isn't on the board, and the board name is checked.
  const fresh = (await call("POST", "/v1/register", { ip: randomIp() })).data;
  assert.equal((await call("GET", "/v1/leaderboard/me", { auth: fresh })).data.level.rank, 0);
  assert.equal((await call("GET", "/v1/leaderboard?board=nope")).status, 400);
});

// Rolling windows need time from the past, so this puts rows straight into
// the local test database (server/.wrangler/test-state) with wrangler.
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import pathMod from "node:path";
function sql(command) {
  execSync(`npx wrangler d1 execute gbuddy --local --env test --persist-to .wrangler/test-state --command "${command}"`, {
    cwd: pathMod.resolve(pathMod.dirname(fileURLToPath(import.meta.url)), ".."),
    stdio: "pipe",
    shell: true,
  });
}

test("time boards: all time, rolling 7 days and rolling 24 hours", async () => {
  const tag = Math.random().toString(36).slice(2, 7);
  const u = (await call("POST", "/v1/register", { ip: randomIp() })).data;
  assert.equal((await call("POST", "/v1/name", { auth: u, body: { name: "Roll " + tag } })).status, 200);
  await earn(u, "video", 2); // now: counts in every window
  const hour = Math.floor(Date.now() / 3600e3);
  sql(`INSERT INTO hours (user_id, hour, seconds) VALUES ('${u.id}', ${hour - 30}, 100), ('${u.id}', ${hour - 200}, 1000)`);

  const lb = (await call("GET", "/v1/leaderboards", { auth: u })).data;
  const row = (b) => lb.boards[b].find((r) => r.name === "Roll " + tag);
  assert.equal(row("time").seconds, 2, "all time comes from the running total");
  assert.equal(row("time7d").seconds, 102, "7 days: now + 30 hours ago, not 200 hours ago");
  assert.equal(row("time24h").seconds, 2, "24 hours: only now");
  assert.equal(lb.me.time7d.seconds, 102);
  assert.equal(lb.me.time24h.seconds, 2);
  assert.equal(lb.me.time7d.rank, lb.boards.time7d.findIndex((r) => r.name === "Roll " + tag) + 1);
  assert.ok(lb.me.time24h.of >= 1);

  // Hidden: off every board, rank 0 everywhere.
  await call("POST", "/v1/hidden", { auth: u, body: { hidden: true } });
  const hid = (await call("GET", "/v1/leaderboards", { auth: u })).data;
  for (const b of ["level", "time", "time7d", "time24h"]) {
    assert.equal(hid.boards[b].find((r) => r.name === "Roll " + tag), undefined, b);
    assert.equal(hid.me[b].rank, 0, b);
  }
  // Delete removes the hourly rows too (checked via a fresh ID's empty windows is
  // indirect; here: the account and its boards rows are gone).
  await call("POST", "/v1/delete", { auth: u });
  const after = (await call("GET", "/v1/leaderboards")).data;
  assert.equal(after.boards.time7d.find((r) => r.name === "Roll " + tag), undefined);
});

test("streaks: 5 minutes makes a day count; current and longest streak boards", async () => {
  const tag = Math.random().toString(36).slice(2, 7);
  const mk = async (name) => {
    const u = (await call("POST", "/v1/register", { ip: randomIp() })).data;
    assert.equal((await call("POST", "/v1/name", { auth: u, body: { name } })).status, 200);
    return u;
  };
  const day = (n) => new Date(Date.now() - n * 86400e3).toISOString().slice(0, 10);
  const a = await mk("Strk " + tag);
  const b = await mk("Old " + tag);
  // a: a 3-day streak up to yesterday (best 5), and 4:59 already counted today.
  sql(`UPDATE users SET streak_cur = 3, streak_best = 5, streak_day = '${day(1)}' WHERE id = '${a.id}'`);
  sql(`INSERT INTO days (user_id, day, seconds, xp) VALUES ('${a.id}', '${day(0)}', 299, 0)`);
  // b: a 9-day streak that ended 3 days ago: longest board only.
  sql(`UPDATE users SET streak_cur = 9, streak_best = 9, streak_day = '${day(3)}' WHERE id = '${b.id}'`);

  let me = (await call("GET", "/v1/me", { auth: a })).data;
  assert.equal(me.streak, 3, "today doesn't count yet at 4:59");
  await earn(a, "video", 2); // 5:01 today: the streak goes on
  me = (await call("GET", "/v1/me", { auth: a })).data;
  assert.equal(me.streak, 4);
  assert.equal(me.bestStreak, 5);
  await earn(a, "video", 1); // a second heartbeat the same day doesn't add another day
  assert.equal((await call("GET", "/v1/me", { auth: a })).data.streak, 4);

  const lb = (await call("GET", "/v1/leaderboards", { auth: b })).data;
  const row = (board, name) => lb.boards[board].find((r) => r.name === name);
  assert.equal(row("streak", "Strk " + tag).streak, 4);
  assert.equal(row("streakBest", "Strk " + tag).bestStreak, 5);
  assert.equal(row("streak", "Old " + tag), undefined, "a broken streak isn't current");
  assert.equal(row("streakBest", "Old " + tag).bestStreak, 9);
  assert.equal(lb.me.streak.rank, 0);
  assert.equal(lb.me.streakBest.rank, lb.boards.streakBest.findIndex((r) => r.name === "Old " + tag) + 1);
  assert.equal((await call("GET", "/v1/me", { auth: b })).data.streak, 0);

  // Hidden: off both streak boards.
  await call("POST", "/v1/hidden", { auth: a, body: { hidden: true } });
  const hid = (await call("GET", "/v1/leaderboards", { auth: a })).data;
  for (const name of ["streak", "streakBest"]) {
    assert.equal(hid.boards[name].find((r) => r.name === "Strk " + tag), undefined, name);
    assert.equal(hid.me[name].rank, 0, name);
  }
  await call("POST", "/v1/delete", { auth: a });
  await call("POST", "/v1/delete", { auth: b });
});

test("sessions: longest ever and longest in the last 7 days", async () => {
  const tag = Math.random().toString(36).slice(2, 7);
  const u = (await call("POST", "/v1/register", { ip: randomIp() })).data;
  assert.equal((await call("POST", "/v1/name", { auth: u, body: { name: "Sess " + tag } })).status, 200);
  const name = "Sess " + tag;
  await earn(u, "video", 2); // a finished 2 s session

  // A running session of 3 s (two heartbeats), not ended yet.
  const s = (await call("POST", "/v1/session/start", { auth: u })).data;
  let seq = 0, nonce = s.nonce;
  for (const secs of [1, 2]) {
    await sleep(secs * 1000 + 200);
    const r = await call("POST", "/v1/heartbeat", { auth: u, body: { session: s.session, seq: ++seq, nonce, parts: [{ kind: "video", seconds: secs }] } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    nonce = r.data.nonce;
  }
  let lb = (await call("GET", "/v1/leaderboards", { auth: u })).data;
  const row = (b) => lb.boards[b].find((r) => r.name === name);
  assert.equal(row("sessionBest").bestSession, 3, "running session already counts as longest");
  assert.equal(row("sessionWeek").weekSession, 3);
  assert.equal(lb.me.sessionWeek.weekSession, 3);
  assert.equal(lb.me.sessionWeek.rank, lb.boards.sessionWeek.findIndex((r) => r.name === name) + 1);
  assert.equal((await call("GET", "/v1/me", { auth: u })).data.bestSession, 3);

  // An older, longer session (10 days ago): longest ever, but not in the last 7 days.
  sql(`INSERT INTO sessions (user_id, ended_at, seconds) VALUES ('${u.id}', ${Date.now() - 10 * 86400e3}, 500)`);
  sql(`UPDATE users SET session_best = 500 WHERE id = '${u.id}'`);
  // Starting a new session files the running one (3 s) without a session/end.
  await earn(u, "video", 1);
  lb = (await call("GET", "/v1/leaderboards", { auth: u })).data;
  assert.equal(row("sessionBest").bestSession, 500);
  assert.equal(row("sessionWeek").weekSession, 3, "the filed 3 s session, not the 10-day-old one");

  await call("POST", "/v1/hidden", { auth: u, body: { hidden: true } });
  const hid = (await call("GET", "/v1/leaderboards", { auth: u })).data;
  for (const b of ["sessionBest", "sessionWeek"]) {
    assert.equal(hid.boards[b].find((r) => r.name === name), undefined, b);
    assert.equal(hid.me[b].rank, 0, b);
  }
  await call("POST", "/v1/delete", { auth: u });
});

test("medals: rows colored by rank on each board; your own medal is your best placing", async () => {
  const tag = Math.random().toString(36).slice(2, 7);
  const mk = async (name) => {
    const u = (await call("POST", "/v1/register", { ip: randomIp() })).data;
    assert.equal((await call("POST", "/v1/name", { auth: u, body: { name } })).status, 200);
    return u;
  };
  const a = await mk("Gold " + tag);
  const b = await mk("Two " + tag);
  const c = await mk("Old " + tag);
  const today = new Date().toISOString().slice(0, 10);
  // a: 1st on Level. b: 2nd on Level, but 1st on Current streak, so b's medal is gold too.
  // c: 1st on Longest streak ever only, which gives no medal.
  sql(`UPDATE users SET xp = 900000000 WHERE id = '${a.id}'`);
  sql(`UPDATE users SET xp = 800000000, streak_best = 99998, streak_cur = 99998, streak_day = '${today}' WHERE id = '${b.id}'`);
  sql(`UPDATE users SET streak_best = 99999, streak_cur = 99999, streak_day = '2000-01-01' WHERE id = '${c.id}'`);

  const lb = (await call("GET", "/v1/leaderboards", { auth: b })).data;
  const row = (board, name) => lb.boards[board].find((r) => r.name === name);
  assert.equal(row("level", "Gold " + tag).medal, 1);
  assert.equal(row("level", "Two " + tag).rank, 2);
  assert.equal(row("level", "Two " + tag).medal, 2, "a row's color is its rank on that board");
  assert.equal(row("streak", "Two " + tag).medal, 1);
  assert.equal(row("streakBest", "Old " + tag).rank, 1);
  assert.equal(row("streakBest", "Old " + tag).medal, 1, "every board colors its top 3");
  for (const rows of Object.values(lb.boards)) for (const r of rows) assert.equal(r.medal, r.rank <= 3 && !r.dev ? r.rank : undefined);
  assert.equal(lb.me.medal, 1, "your own medal: best placing (1st on Current streak)");
  const oldMe = (await call("GET", "/v1/leaderboards", { auth: c })).data.me;
  assert.equal(oldMe.medal, 0, "1st on Longest streak ever only: no color on your own name");
  for (const rows of Object.values(lb.boards)) for (const r of rows) assert.equal(r.id, undefined, "no IDs in rows");
  const third = lb.boards.level[2];
  assert.ok(third.medal >= 1 && third.medal <= 3);

  // Hidden: off the boards, so no medal, and a's medal stays.
  await call("POST", "/v1/hidden", { auth: b, body: { hidden: true } });
  const hid = (await call("GET", "/v1/leaderboards", { auth: b })).data;
  assert.equal(hid.me.medal, 0);
  assert.equal(hid.boards.level.find((r) => r.name === "Gold " + tag).medal, 1);
  await call("POST", "/v1/delete", { auth: a });
  await call("POST", "/v1/delete", { auth: b });
  await call("POST", "/v1/delete", { auth: c });
});

test("developers (DEV_IDS) get a purple tag that takes the place of a medal", async () => {
  // The test server lists 1000000001 as a developer. Make that account directly.
  const { createHash } = await import("node:crypto");
  const dev = { id: "1000000001", secret: "dev-test-secret-" + Math.random().toString(36).slice(2) };
  const hash = createHash("sha256").update(dev.secret).digest("hex");
  sql(`DELETE FROM users WHERE id = '${dev.id}'`);
  sql(`INSERT INTO users (id, secret_hash, created_at, xp, display_name) VALUES ('${dev.id}', '${hash}', 0, 990000000, 'Dev Tester')`);
  const lb = (await call("GET", "/v1/leaderboards", { auth: dev })).data;
  const row = lb.boards.level.find((r) => r.name === "Dev Tester");
  assert.equal(row.rank, 1);
  assert.equal(row.dev, true);
  assert.equal(row.medal, undefined, "the dev tag replaces the gold medal");
  assert.equal(lb.me.dev, true);
  const other = (await call("POST", "/v1/register", { ip: randomIp() })).data;
  assert.equal((await call("GET", "/v1/leaderboards", { auth: other })).data.me.dev, false);
  await call("POST", "/v1/delete", { auth: dev });
  await call("POST", "/v1/delete", { auth: other });
});

test("others gooning right now: counts live sessions, never your own, never hidden users", async () => {
  // Each user from its own address: the test server allows 3 sign-ups per address.
  const a = (await call("POST", "/v1/register", { ip: randomIp() })).data;
  const b = (await call("POST", "/v1/register", { ip: randomIp() })).data;
  // Read both counts at the same moment, so other test files starting sessions don't matter.
  const both = async () => {
    const [ra, rb] = await Promise.all([call("GET", "/v1/leaderboards", { auth: a }), call("GET", "/v1/leaderboards", { auth: b })]);
    return [ra.data.me.othersLive, rb.data.me.othersLive];
  };
  const anon = await call("GET", "/v1/leaderboards");
  assert.equal(anon.data.me, undefined, "nothing without signing in");

  const s = (await call("POST", "/v1/session/start", { auth: a })).data;
  let [ca, cb] = await both();
  assert.equal(typeof ca, "number");
  assert.equal(cb - ca, 1, "b counts a's live session; a doesn't count itself (b isn't live)");

  await call("POST", "/v1/hidden", { auth: a, body: { hidden: true } });
  [ca, cb] = await both();
  assert.equal(cb, ca, "hidden users aren't counted");
  await call("POST", "/v1/hidden", { auth: a, body: { hidden: false } });

  await call("POST", "/v1/session/end", { auth: a, body: { session: s.session } });
  [ca, cb] = await both();
  assert.equal(cb, ca, "an ended session isn't counted");
});

test("seasons: this week's XP ranks you inside your league", async () => {
  const tag = Math.random().toString(36).slice(2, 7);
  const u = (await call("POST", "/v1/register", { ip: randomIp() })).data;
  assert.equal((await call("POST", "/v1/name", { auth: u, body: { name: "Szn " + tag } })).status, 200);
  await earn(u, "video", 2);
  const lb = (await call("GET", "/v1/leaderboards", { auth: u })).data;
  assert.equal(typeof lb.season.id, "string");
  assert.equal(lb.season.endsAt - lb.season.startsAt, 7 * 86400e3);
  assert.equal(lb.season.leagues.length, 5);
  const rows = lb.season.leagues[0];
  const row = rows.find((r) => r.name === "Szn " + tag);
  assert.ok(row, "listed in Bronze");
  assert.ok(Math.abs(row.seasonXp - 0.2) < 1e-9);
  assert.equal(lb.me.season.league, 0);
  assert.equal(lb.me.season.rank, row.rank);
  assert.ok(lb.me.season.up >= 1, "someone in Bronze always moves up");
  assert.equal(lb.me.season.down, 0, "nobody drops out of Bronze");
  await call("POST", "/v1/hidden", { auth: u, body: { hidden: true } });
  const hid = (await call("GET", "/v1/leaderboards", { auth: u })).data;
  assert.equal(hid.season.leagues[0].find((r) => r.name === "Szn " + tag), undefined);
  assert.equal(hid.me.season.rank, 0);
  await call("POST", "/v1/delete", { auth: u });
});

test("season end: top 20% move up, bottom 20% and inactive players move down", async () => {
  const mk = async () => (await call("POST", "/v1/register", { ip: randomIp() })).data;
  const users = [];
  for (let i = 0; i < 6; i++) users.push(await mk());
  const last = new Date(Date.now() - 7 * 86400e3);
  const monday = new Date(Date.UTC(last.getUTCFullYear(), last.getUTCMonth(), last.getUTCDate()) - ((last.getUTCDay() + 6) % 7) * 86400e3);
  const prev = monday.toISOString().slice(0, 10);
  // Five Silver players last season with 500..100 XP, and one Gold player who earned nothing.
  const silver = users.slice(0, 5);
  sql(
    `UPDATE users SET league = 1 WHERE id IN (${silver.map((u) => `'${u.id}'`).join(",")}); ` +
      `INSERT INTO season_xp (user_id, season, xp, seconds) VALUES ${silver.map((u, i) => `('${u.id}', '${prev}', ${500 - i * 100}, 60)`).join(", ")}; ` +
      `UPDATE users SET league = 2 WHERE id = '${users[5].id}'; ` +
      `UPDATE snapshot_meta SET season = '${prev}' WHERE id = 1`
  );
  await call("GET", "/v1/leaderboards"); // the first request of the new season applies the results
  const me = async (u) => (await call("GET", "/v1/me", { auth: u })).data;
  assert.deepEqual([await me(users[0])].map((m) => [m.league, m.leagueMoved])[0], [2, 1], "best Silver moves up");
  assert.deepEqual([await me(users[2])].map((m) => [m.league, m.leagueMoved])[0], [1, 0], "middle stays");
  assert.deepEqual([await me(users[4])].map((m) => [m.league, m.leagueMoved])[0], [0, -1], "worst Silver moves down");
  assert.deepEqual([await me(users[5])].map((m) => [m.league, m.leagueMoved])[0], [1, -1], "inactive Gold moves down");
  for (const u of users) await call("POST", "/v1/delete", { auth: u });
});

test("time zone: days split at the user's own midnight; changes are rate-limited", async () => {
  const u = (await call("POST", "/v1/register", { ip: randomIp() })).data;
  const withTz = (tz) => fetch(BASE + "/v1/me", { headers: { authorization: "Bearer " + u.id + "." + u.secret, "x-gbuddy-tz": String(tz), "cf-connecting-ip": RUN_IP } }).then((r) => r.json());
  const dayAt = (tz) => new Date(Date.now() + tz * 60000).toISOString().slice(0, 10);
  let m = await withTz(-600);
  assert.equal(m.tz, -600);
  assert.equal(m.day, dayAt(-600));
  m = await withTz(840); // a second change within 20 hours is ignored
  assert.equal(m.tz, -600);
  m = await withTz(99999); // nonsense is ignored
  assert.equal(m.tz, -600);
  await call("POST", "/v1/delete", { auth: u });
});

test("hitting the daily cap on 3 of the last 7 days takes you off the boards", async () => {
  const tag = Math.random().toString(36).slice(2, 7);
  const u = (await call("POST", "/v1/register", { ip: randomIp() })).data;
  assert.equal((await call("POST", "/v1/name", { auth: u, body: { name: "Bot " + tag } })).status, 200);
  const day = (n) => new Date(Date.now() - n * 86400e3).toISOString().slice(0, 10);
  sql(`INSERT INTO days (user_id, day, seconds, xp) VALUES ('${u.id}', '${day(1)}', 43200, 4320), ('${u.id}', '${day(2)}', 43200, 4320)`);
  await earn(u, "video", 1);
  let lb = (await call("GET", "/v1/leaderboards", { auth: u })).data;
  assert.equal(lb.me.flagged, false, "2 capped days is fine");
  assert.ok(lb.boards.time.find((r) => r.name === "Bot " + tag) || lb.me.time.rank > 0);
  sql(`INSERT INTO days (user_id, day, seconds, xp) VALUES ('${u.id}', '${day(3)}', 43200, 4320)`);
  await earn(u, "video", 1);
  lb = (await call("GET", "/v1/leaderboards", { auth: u })).data;
  assert.equal(lb.me.flagged, true);
  assert.equal(lb.me.time.rank, 0);
  assert.equal(lb.boards.time.find((r) => r.name === "Bot " + tag), undefined);
  assert.equal((await call("GET", "/v1/me", { auth: u })).data.flagged, true, "still earns, privately");
  await call("POST", "/v1/delete", { auth: u });
});
