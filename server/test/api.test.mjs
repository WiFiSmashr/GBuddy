// API tests. Run against the test server (fresh database, short limits):
//   start it with server/scripts/dev-test.cmd, then `npm test` in server/.
// GBUDDY_API overrides the address (default http://127.0.0.1:8788).
import test from "node:test";
import assert from "node:assert/strict";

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
  for (const bad of ["ab", "x".repeat(21), "Ünïcode", "GBuddy Admin", "n1gg3r", "big fag", "Hitler99"]) {
    const r = await call("POST", "/v1/name", { auth: user, body: { name: bad } });
    assert.equal(r.status, 400, bad);
  }
  const ok = await call("POST", "/v1/name", { auth: user, body: { name: "  Test   Pilot " } });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.displayName, "Test Pilot");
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
  assert.deepEqual(Object.keys(row).sort(), ["level", "name", "rank", "seconds", "xp"], "no IDs in rows");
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

  // A new user with no XP isn't on the board, and the board name is checked.
  const fresh = (await call("POST", "/v1/register", { ip: randomIp() })).data;
  assert.equal((await call("GET", "/v1/leaderboard/me", { auth: fresh })).data.level.rank, 0);
  assert.equal((await call("GET", "/v1/leaderboard?board=nope")).status, 400);
});
