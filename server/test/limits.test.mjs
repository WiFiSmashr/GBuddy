// Request limits, against a server with the REAL limits from the top of
// wrangler.jsonc: start server/scripts/dev-limits.cmd (port 8789) first.
// Skipped when that server isn't running.
import test from "node:test";
import assert from "node:assert/strict";

const BASE = process.env.GBUDDY_LIMITS_API || "http://127.0.0.1:8789";
const up = await fetch(BASE + "/").then((r) => r.ok, () => false);
const ip = () => "10.77." + Math.floor(Math.random() * 250) + "." + Math.floor(Math.random() * 250);

async function call(method, path, { auth, body, from } = {}) {
  const headers = { "cf-connecting-ip": from };
  if (auth) headers.authorization = "Bearer " + auth.id + "." + auth.secret;
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, retryAfter: res.headers.get("retry-after"), data: await res.json().catch(() => null) };
}

test("per ID: 3 automatic requests a minute; clicks have their own allowance", { skip: !up && "limits server not running" }, async () => {
  const from = ip();
  const u = (await call("POST", "/v1/register", { from })).data;
  // Profile refresh + both leaderboards + one more = 3, then refused.
  assert.equal((await call("GET", "/v1/me", { auth: u, from })).status, 200);
  assert.equal((await call("GET", "/v1/leaderboards", { auth: u, from })).status, 200);
  assert.equal((await call("GET", "/v1/me", { auth: u, from })).status, 200);
  const over = await call("GET", "/v1/me", { auth: u, from });
  assert.equal(over.status, 429);
  assert.equal(over.data.error, "rate_limited");
  assert.equal(over.data.retryIn, 60);
  assert.equal(over.retryAfter, "60");
  // Heartbeats share that allowance.
  assert.equal((await call("POST", "/v1/heartbeat", { auth: u, from, body: {} })).status, 429);
  // Clicks (here: setting a name) still work.
  assert.equal((await call("POST", "/v1/name", { auth: u, from, body: { name: "Limit Tester" } })).status, 200);
  // Another ID on the same network isn't affected.
  const v = (await call("POST", "/v1/register", { from })).data;
  assert.equal((await call("GET", "/v1/me", { auth: v, from })).status, 200);
  // The public leaderboards and rules don't use the per-ID allowance.
  assert.equal((await call("GET", "/v1/leaderboards", { from })).status, 200);
  assert.equal((await call("GET", "/v1/rules", { from })).status, 200);
  // A made-up ID is limited before the database is even read.
  const fake = { id: "1234567890", secret: "x".repeat(43) };
  for (let i = 0; i < 3; i++) assert.equal((await call("GET", "/v1/me", { auth: fake, from })).status, 401);
  assert.equal((await call("GET", "/v1/me", { auth: fake, from })).status, 429);
});

test("per network: 120 requests a minute, then refused", { skip: !up && "limits server not running" }, async () => {
  const from = ip();
  let ok = 0;
  for (let i = 0; i < 120; i++) if ((await call("GET", "/v1/rules", { from })).status === 200) ok++;
  assert.equal(ok, 120);
  const r = await call("GET", "/v1/rules", { from });
  assert.equal(r.status, 429);
  assert.equal(r.data.error, "rate_limited");
  // Another network is fine.
  assert.equal((await call("GET", "/v1/rules", { from: ip() })).status, 200);
});
