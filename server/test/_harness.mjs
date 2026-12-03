// Runs the real extension/background.js in Node with fake Chrome APIs, for
// the end-to-end tests. Each makeExtension() call is a separate fake browser.
import vm from "node:vm";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../extension");
const BASE = process.env.GBUDDY_API || "http://127.0.0.1:8788";

// base: server address. storage: starting extension storage.
// realHeartbeats: keep the real 1-minute pace (otherwise every 2 s).
// log: array that gets { path, status, at } for every server request.
export function makeExtension({ base = BASE, storage: initial = {}, realHeartbeats = false, log = null } = {}) {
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
        getBytesInUse: async (keys) => [].concat(keys).reduce((n, k) => n + (k in storage ? JSON.stringify(storage[k]).length : 0), 0),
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
    const res = await fetch(url, opts);
    if (log) log.push({ path: new URL(url).pathname, status: res.status, at: Date.now() });
    return res;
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
    .replace(/const HEARTBEAT_MS = [^;]*;/, realHeartbeats ? "$&" : "const HEARTBEAT_MS = 2000;");
  vm.runInContext(src, ctx, { filename: "background.js" });
  const send = (msg, sender = {}) => new Promise((resolve) => on.message[0](msg, sender, resolve));
  return { send, tab, storage: () => storage, ctx };
}
