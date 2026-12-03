// End-to-end: runs the real extension/background.js in Node with fake Chrome
// APIs, against the test server (server/scripts/dev-test.cmd, port 8788).
// Heartbeats are sped up to every 2 s for the test.
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const BASE = process.env.GBUDDY_API || "http://127.0.0.1:8788";
const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../extension");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeExtension({ base = BASE, storage: initial = {} } = {}) {
  const ip = "10.200." + Math.floor(Math.random() * 250) + "." + Math.floor(Math.random() * 250);
  let storage = structuredClone(initial);
  const on = {};
  const listen = (name) => ({ addListener: (f) => (on[name] = on[name] || []).push(f) });
  const tab = { id: 7, active: true, windowId: 1, url: "about:blank" };
  const chrome = {
    storage: {
      local: {
        get: async (keys) => {
          if (keys === null) return structuredClone(storage);
          const out = {};
          for (const k of [].concat(keys)) if (k in storage) out[k] = structuredClone(storage[k]);
          return out;
        },
        set: async (o) => void Object.assign(storage, structuredClone(o)),
        remove: async (k) => [].concat(k).forEach((x) => delete storage[x]),
        clear: async () => void (storage = {}),
      },
    },
    runtime: {
      getURL: (p) => "file://" + path.join(EXT, p),
      onMessage: listen("message"),
      onStartup: listen("startup"),
      onInstalled: listen("installed"),
    },
    tabs: { query: async () => [tab], onRemoved: listen("tabRemoved"), onUpdated: listen("tabUpdated"), create: async () => {} },
    windows: { get: async () => ({ state: "normal" }) },
    alarms: { create() {}, onAlarm: listen("alarm") },
    action: { setBadgeText() {}, setBadgeBackgroundColor() {} },
  };
  const ctxFetch = async (url, opts) => {
    if (String(url).startsWith("file://")) {
      const text = fs.readFileSync(String(url).slice(7), "utf8");
      return { ok: true, status: 200, json: async () => JSON.parse(text), text: async () => text };
    }
    // Own network address per fake browser, for the test server's sign-up limit.
    opts = Object.assign({}, opts, { headers: Object.assign({ "cf-connecting-ip": ip }, (opts && opts.headers) || {}) });
    return fetch(url, opts);
  };
  const ctx = vm.createContext({
    chrome, fetch: ctxFetch, console, URL, structuredClone, TextEncoder, crypto,
    setTimeout, clearTimeout, setInterval, clearInterval,
  });
  ctx.globalThis = ctx;
  ctx.importScripts = (p) => vm.runInContext(fs.readFileSync(path.join(EXT, p), "utf8"), ctx);
  const src = fs
    .readFileSync(path.join(EXT, "background.js"), "utf8")
    .replace(/const DEFAULT_SERVER_URL = "[^"]*";/, `const DEFAULT_SERVER_URL = ${JSON.stringify(base)};`)
    .replace(/const HEARTBEAT_MS = [^;]*;/, "const HEARTBEAT_MS = 2000;");
  vm.runInContext(src, ctx, { filename: "background.js" });
  const send = (msg, sender = {}) => new Promise((resolve) => on.message[0](msg, sender, resolve));
  return { send, tab, storage: () => storage, ctx };
}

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
