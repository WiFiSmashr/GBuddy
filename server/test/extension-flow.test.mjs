// End-to-end: runs the real extension/background.js in Node with fake Chrome
// APIs, against the test server (server/scripts/dev-test.cmd, port 8788).
// Heartbeats are sped up to every 2 s for the test.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { makeExtension } from "./_harness.mjs";

const BASE = process.env.GBUDDY_API || "http://127.0.0.1:8788";
const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../extension");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));


async function me(ident) {
  const res = await fetch(BASE + "/v1/me", { headers: { authorization: "Bearer " + ident.id + "." + ident.secret } });
  return { status: res.status, data: await res.json() };
}

async function waitFor(fn, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await sleep(200);
  }
  return fn();
}


test("extension registers, earns XP on the server, and ends cleanly", async () => {
  const ext = makeExtension();
  const rules = JSON.parse(fs.readFileSync(path.join(EXT, "rules/rules.json"), "utf8"));
  const domain = ext.ctx.GB.flattenDomains(rules.domains)[0]; // any listed adult site
  ext.tab.url = "https://" + domain + "/video/12345";

  // No ID before the 18+ confirmation.
  let v = await ext.send({ type: "getState" });
  assert.equal(v.account.id, null);
  await ext.send({ type: "confirmAge" });
  v = await waitFor(async () => {
    const s = await ext.send({ type: "getState" });
    return s.account.id ? s : null;
  });
  assert.match(v.account.id, /^\d{10}$/);
  const ident = () => ext.storage().identities[BASE];

  // Names go through the server's checks.
  v = await ext.send({ type: "setName", name: "n1gg3r" });
  assert.ok(v.nameError, "blocked name refused");
  v = await ext.send({ type: "setName", name: "Harness Tester" });
  assert.equal(v.nameOk, true, v.nameError);
  assert.equal(v.profile.displayName, "Harness Tester");

  // A session with a video playing for ~6 s.
  await ext.send({ type: "start" });
  await sleep(1200); // server minimum gap on the test server is 1 s
  const sender = { tab: ext.tab, frameId: 0, url: ext.tab.url };
  let counted = 0;
  for (let i = 0; i < 6; i++) {
    const r = await ext.send({ type: "tick", videoKey: "v1", title: "test video", tags: [] }, sender);
    if (r && r.counted) counted++;
    await sleep(1000);
  }
  assert.ok(counted >= 5, "ticks counted: " + counted);
  v = await ext.send({ type: "getState" });
  assert.ok(v.account.lastSyncAt > 0, "a heartbeat went through: " + JSON.stringify(v.account));
  assert.equal(v.account.error, null);

  // End: the rest is sent, then the server session is closed.
  await ext.send({ type: "end" });
  const done = await waitFor(async () => {
    const m = await me(ident());
    return m.data.session === null && ext.storage().server.session === null ? m : null;
  }, 10000);
  assert.ok(done, "server session closed");
  const srv = ext.storage().server;
  assert.equal(Object.keys(srv.pending.parts).length, 0, "nothing left waiting");
  // ~6 s of video on day 1 = ~0.6 XP, and the popup shows the server's number.
  assert.ok(done.data.xp > 0.4 && done.data.xp <= 0.7 + 1e-9, "server XP " + done.data.xp);
  assert.ok(done.data.today.seconds >= 4 && done.data.today.seconds <= 7, "server seconds " + done.data.today.seconds);
  v = await ext.send({ type: "getState" });
  assert.ok(Math.abs(v.profile.xp - done.data.xp) < 1e-6, "popup XP = server XP");
  assert.equal(v.summaries.length, 1);
  assert.equal(ext.storage().summaries.length, 1, "the new summary is saved, not just in memory");

  // Recovery code round trip, and reset deletes the server data.
  const code = (await ext.send({ type: "getRecoveryCode" })).code;
  assert.match(code, /^GB1-\d{10}-/);
  const oldId = v.account.id;
  v = await ext.send({ type: "resetAll" });
  assert.equal(v.resetError, undefined);
  v = await waitFor(async () => {
    const s = await ext.send({ type: "getState" });
    return s.account.id && s.account.id !== oldId ? s : null;
  });
  assert.ok(v, "new ID after reset");
  assert.equal(v.profile.xp, 0);
  v = await ext.send({ type: "restore", code });
  assert.ok(v.restoreError, "deleted ID can't be restored");
  const newCode = (await ext.send({ type: "getRecoveryCode" })).code;
  const fresh = makeExtension(); // another browser
  await fresh.send({ type: "confirmAge" });
  v = await fresh.send({ type: "restore", code: newCode });
  assert.equal(v.restoreOk, true, v.restoreError);
  assert.equal(v.account.id, newCode.split("-")[1]);
});

test("rules: built-in copy until the server is reached, then the saved server copy", async () => {
  const OFFLINE = "http://127.0.0.1:9"; // nothing listens here
  const bundled = JSON.parse(fs.readFileSync(path.join(EXT, "rules/rules.json"), "utf8"));

  // Never reached the server: the built-in copy.
  const off = makeExtension({ base: OFFLINE });
  let v = await off.send({ type: "refreshRules" });
  assert.equal(v.rules.source, "built-in");
  assert.ok(v.rules.error, "the failed check is shown");

  // Reached once: the server's copy is used and saved.
  const on = makeExtension();
  v = await on.send({ type: "refreshRules" });
  assert.equal(v.rules.source, "server");
  assert.equal(v.rules.error, null);
  assert.ok(v.rules.fetchedAt > 0);
  const saved = on.storage().serverRules;
  assert.equal(saved.rules.version, bundled.version);

  // A saved server copy stays in use while the server can't be reached,
  // even if it differs from the built-in one.
  const custom = structuredClone(saved);
  custom.rules.version = "saved-999";
  custom.fetchedAt = Date.now() - 2 * 3600e3; // over an hour old, so a check runs
  const later = makeExtension({ base: OFFLINE, storage: { serverRules: custom } });
  v = await later.send({ type: "refreshRules" });
  assert.equal(v.rules.source, "server");
  assert.equal(v.rules.version, "saved-999", "still the saved copy, not the built-in one");
  assert.ok(v.rules.error);

  // ...until a new copy comes from the server.
  const back = makeExtension({ storage: { serverRules: custom } });
  v = await back.send({ type: "getState" });
  assert.equal(v.rules.version, "saved-999");
  v = await back.send({ type: "refreshRules" });
  assert.equal(v.rules.version, bundled.version);
  assert.equal(back.storage().serverRules.rules.version, bundled.version);

  // Reset keeps the downloaded rules (they aren't personal data).
  await back.send({ type: "confirmAge" });
  await back.send({ type: "resetAll", force: true });
  assert.equal(back.storage().serverRules.rules.version, bundled.version);
});

test("advanced stats: the number of sessions kept is a setting; lowering it deletes the older ones", async () => {
  const summaries = Array.from({ length: 12 }, (_, i) => ({
    id: "s" + i, endedAt: Date.now() - i * 3600e3, seconds: 600, xp: 60, videoCount: 1, top: [],
    ...(i < 10 ? { advanced: { top: [] } } : {}),
  }));
  const storage = { profile: { ageConfirmed: true, advancedStats: true }, summaries };
  for (let i = 0; i < 10; i++) storage["adv:s" + i] = { id: "s" + i, shot: "x".repeat(1000) };
  const ext = makeExtension({ base: "http://127.0.0.1:9", storage }) // offline: no server needed;

  let st = await ext.send({ type: "getState" });
  assert.equal(st.advancedCount, 10);
  assert.equal(st.summaries.length, 10, "the popup gets the newest 10");
  assert.equal(st.summaryCount, 12);
  assert.equal((await ext.send({ type: "allSummaries" })).summaries.length, 12);
  assert.equal((await ext.send({ type: "advancedUsage" })).sessions, 10);

  assert.equal((await ext.send({ type: "setAdvancedKeep", n: 7 })).error, "Not an option");
  st = await ext.send({ type: "setAdvancedKeep", n: 5 });
  assert.equal(st.profile.advancedKeep, 5);
  const all = (await ext.send({ type: "allSummaries" })).summaries;
  assert.deepEqual(all.filter((s) => s.advanced).map((s) => s.id), ["s0", "s1", "s2", "s3", "s4"]);
  assert.equal(all.length, 12, "the summaries themselves stay");
  assert.equal(ext.storage().summaries.filter((s) => s.advanced).length, 5, "the changed list was saved");
  const keys = Object.keys(ext.storage()).filter((k) => k.startsWith("adv:")).sort();
  assert.deepEqual(keys, ["adv:s0", "adv:s1", "adv:s2", "adv:s3", "adv:s4"]);
  const usage = await ext.send({ type: "advancedUsage" });
  assert.equal(usage.sessions, 5);
  assert.ok(usage.bytes > 5000);

  st = await ext.send({ type: "setAdvancedKeep", n: 1000 });
  assert.equal(st.profile.advancedKeep, 1000);
  assert.equal(st.advancedCount, 5, "raising it can't bring deleted data back");
  st = await ext.send({ type: "setAdvancedKeep", n: 0 }); // never delete
  assert.equal(st.profile.advancedKeep, 0);
  assert.equal(st.advancedCount, 5);
});

test("web pages can't ask for the recovery code, a reset or a new server", async () => {
  const ext = makeExtension();
  await ext.send({ type: "confirmAge" });
  const page = { tab: Object.assign({}, ext.tab, { url: "https://example.com/" }), frameId: 0, url: "https://example.com/" };
  for (const type of ["getRecoveryCode", "resetAll", "restore", "setServerUrl", "setAdvanced", "getState"]) {
    const r = await ext.send({ type, code: "GB1-1234567890-" + "x".repeat(40), url: "https://evil.example" }, page);
    assert.equal(r.error, "Not allowed from a web page.", type);
  }
  // The popup (no tab) still can.
  const code = await waitFor(async () => (await ext.send({ type: "getRecoveryCode" })).code);
  assert.match(code, /^GB1-\d{10}-/);
  // Content-script messages still work from a page.
  assert.ok((await ext.send({ type: "classify", isTop: true }, page)).kind);
});
