// Quick check of a deployed server with a throwaway ID that is deleted at the end.
//   node scripts/smoke.mjs [https://...]
const BASE = process.argv[2] || "https://gbuddy-api.gbuddy-server.workers.dev";

async function call(method, path, auth, body) {
  const headers = {};
  if (auth) headers.authorization = "Bearer " + auth.id + "." + auth.secret;
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data = text;
  try {
    data = JSON.parse(text);
  } catch (e) {}
  return { status: res.status, data };
}

const check = (ok, what) => {
  console.log((ok ? "PASS " : "FAIL ") + what);
  if (!ok) process.exitCode = 1;
};

const root = await call("GET", "/");
check(root.status === 200 && String(root.data).startsWith("GBuddy API"), "server answers");
const rules = await call("GET", "/v1/rules");
check(rules.status === 200 && !!rules.data.version, "rules file served (v" + rules.data.version + ")");
const reg = await call("POST", "/v1/register");
check(reg.status === 201 && /^\d{10}$/.test(reg.data.id), "register");
const auth = reg.data;
const me = await call("GET", "/v1/me", auth);
check(me.status === 200 && me.data.xp === 0, "new ID starts at 0 XP");
check((await call("GET", "/v1/me", { id: auth.id, secret: "x".repeat(43) })).status === 401, "wrong secret refused");
const s = (await call("POST", "/v1/session/start", auth, {})).data;
const hb = await call("POST", "/v1/heartbeat", auth, { session: s.session, seq: 1, nonce: s.nonce, parts: [{ kind: "video", seconds: 5 }] });
check(hb.status === 429 && hb.data.error === "too_soon", "heartbeat right after start refused (15 s minimum)");
for (const b of ["level", "time"]) {
  const lb = await call("GET", "/v1/leaderboard?board=" + b);
  check(lb.status === 200 && Array.isArray(lb.data.rows), b + " leaderboard (" + (lb.data.rows || []).length + " rows)");
}
const ranks = await call("GET", "/v1/leaderboard/me", auth);
check(ranks.status === 200 && ranks.data.level.rank === 0, "own rank (0 XP = not on the board)");
const hid = await call("POST", "/v1/hidden", auth, { hidden: true });
check(hid.status === 200 && hid.data.hidden === true, "hide from leaderboards");
check((await call("POST", "/v1/delete", auth, {})).status === 200, "delete");
// (Checked with a clicked action: the 3 automatic calls a minute for this ID are used up above.)
check((await call("POST", "/v1/hidden", auth, { hidden: false })).status === 401, "deleted ID gone");
const lbs = await call("GET", "/v1/leaderboards");
check(lbs.status === 200 && Array.isArray(lbs.data.boards.level), "combined leaderboards");
check(Array.isArray(lbs.data.boards.time7d) && Array.isArray(lbs.data.boards.time24h), "7-day and 24-hour boards");
check(Array.isArray(lbs.data.boards.streak) && Array.isArray(lbs.data.boards.streakBest), "streak boards");
check(Array.isArray(lbs.data.boards.sessionBest) && Array.isArray(lbs.data.boards.sessionWeek), "session boards");
const over = await call("GET", "/v1/me", auth);
check(over.status === 429 && over.data.error === "rate_limited", "4th automatic call in a minute is refused (rate limit on)");
