// Normal use stays under the real request limits: ~2.5 minutes with a session
// running, a video playing, heartbeats at the real 1-minute pace and the popup
// open on the leaderboards the whole time (switching boards every second).
// Slow, so it only runs with GBUDDY_LONG=1, against server/scripts/dev-limits.cmd.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { makeExtension } from "./_harness.mjs";

const BASE = "http://127.0.0.1:8789";
const long = process.env.GBUDDY_LONG === "1";
const up = long && (await fetch(BASE + "/").then((r) => r.ok, () => false));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("normal use never hits the limits", { skip: !up && "set GBUDDY_LONG=1 and start dev-limits.cmd", timeout: 300000 }, async () => {
  const log = [];
  const ext = makeExtension({ base: BASE, realHeartbeats: true, log });
  const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../extension");
  const rules = JSON.parse(fs.readFileSync(path.join(EXT, "rules/rules.json"), "utf8"));
  ext.tab.url = "https://" + ext.ctx.GB.flattenDomains(rules.domains)[0] + "/video/1";
  const sender = { tab: ext.tab, frameId: 0, url: ext.tab.url };

  await ext.send({ type: "confirmAge" });
  await sleep(1500);
  await ext.send({ type: "start" });
  const end = Date.now() + 150000;
  let i = 0;
  while (Date.now() < end) {
    await ext.send({ type: "tick", videoKey: "v1", title: "t", tags: [] }, sender);
    await ext.send({ type: "getState" });
    await ext.send({ type: "leaderboard", board: i++ % 2 ? "time" : "level" });
    await sleep(1000);
  }
  const limited = log.filter((l) => l.status === 429);
  const beats = log.filter((l) => l.path === "/v1/heartbeat" && l.status === 200);
  const perMinute = {};
  for (const l of log) {
    if (["/v1/heartbeat", "/v1/me", "/v1/leaderboards"].includes(l.path)) {
      const m = Math.floor(l.at / 60000);
      perMinute[m] = (perMinute[m] || 0) + 1;
    }
  }
  console.log("requests:", log.map((l) => l.path + " " + l.status).join(", "));
  console.log("automatic requests per clock minute:", Object.values(perMinute));
  assert.equal(limited.length, 0, "rate limited: " + JSON.stringify(limited));
  assert.ok(beats.length >= 2, "heartbeats sent: " + beats.length);
  const v = await ext.send({ type: "getState" });
  assert.equal(v.account.error, null);
});
