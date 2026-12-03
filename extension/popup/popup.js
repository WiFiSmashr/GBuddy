"use strict";
const $ = (id) => document.getElementById(id);
let view = null;
let disclaimerOpen = false;

function send(msg) {
  return chrome.runtime.sendMessage(msg);
}

function fmtXp(n) {
  return Math.floor(n).toLocaleString("en-US");
}

function render(v) {
  view = v;
  if (!v || v.error) {
    document.body.textContent = "GBuddy error: " + (v && v.error);
    return;
  }
  const naming = v.profile.ageConfirmed && !!v.profile.namePrompt;
  $("gate").hidden = v.profile.ageConfirmed;
  $("namePrompt").hidden = !naming;
  $("advDisclaimer").hidden = !disclaimerOpen || naming;
  $("app").hidden = !v.profile.ageConfirmed || disclaimerOpen || naming;
  if (!v.profile.ageConfirmed || naming) return;

  $("debugToggle").checked = !!v.profile.debug;
  renderDebug(v.debug);
  $("advToggle").checked = !!v.profile.advancedStats;
  $("advState").textContent = v.profile.advancedStats ? "on" : "off";
  $("advKeepRow").hidden = !v.profile.advancedStats;
  if (document.activeElement !== $("advKeep")) $("advKeep").value = String(v.profile.advancedKeep ?? 10);
  const advCount = v.advancedCount;
  if (v.profile.advancedStats && advCount !== lastAdvCount) {
    lastAdvCount = advCount;
    showAdvUsage();
  }

  const p = v.progress;
  $("displayName").textContent = v.profile.displayName || "Anonymous";
  $("displayName").className = "name" + nameClass(myMedal, myDev);
  const lt = GB.levelTitle(p.level);
  $("levelTitle").textContent = lt.emoji + " " + lt.title;
  $("level").textContent = p.level;
  $("barFill").style.width = Math.min(100, p.fraction * 100).toFixed(1) + "%";
  $("xpText").textContent = fmtXp(v.profile.xp) + " XP";
  $("nextText").textContent = fmtXp(p.next - v.profile.xp) + " to level " + (p.level + 1);
  renderGoal(v.today ? v.today.seconds : 0);
  $("streak").textContent =
    "🔥 " + v.streak + "-day streak · " + v.multiplier.toFixed(1).replace(/\.0$/, "") + "x today";

  const s = v.session;
  const goon = $("goon");
  goon.textContent = s ? "End Goon Sesh" : "Start Goon Sesh";
  goon.classList.toggle("on", !!s);
  $("sessionBox").hidden = !s;
  if (s) {
    $("sTime").textContent = GB.formatDuration(s.seconds);
    $("sVideos").textContent = s.videoCount;
    $("sComicsBox").hidden = !s.comicCount;
    $("sComics").textContent = s.comicCount || 0;
    $("sXp").textContent = fmtXp(s.xp);
    const last = s.lastPlaybackAt || s.startedAt;
    const leftMin = Math.max(0, Math.ceil((GB.SESSION_IDLE_MS - (Date.now() - last)) / 60000));
    $("sIdle").textContent =
      "Auto-ends after " + leftMin + " more min with nothing counting (no video, no scrolling or browsing).";
    const ol = $("topTerms");
    ol.replaceChildren(
      ...(s.top.length
        ? s.top.map((t) => li(t.term, " ×" + t.count))
        : [li("Nothing yet", "")])
    );
  }

  const pg = v.page;
  const status = $("pageStatus");
  if (!pg) {
    status.textContent = "No page";
    status.className = "status-none";
    $("pageRule").textContent = "";
  } else {
    const rate = (pg.multiplier || 0.5) + "x while you keep scrolling (every " + (pg.activitySeconds || 30) + " s)";
    const labels = {
      explicit: "✅ Explicit: videos count fully; browsing counts at " + rate,
      post: pg.multiplier
        ? "🔎 Adult-flagged posts only: their videos count fully; browsing while one is on screen at " + rate
        : "🔎 Mixed platform: counts per post",
      comic:
        (pg.scrollKind === "gif" ? "🎞️ GIF site: videos count fully; GIFs and browsing at " : "📖 Comic site: counts at ") + rate,
      none: "⛔ Not explicit: never counts",
    };
    status.textContent =
      pg.kind === "explicit" && pg.subreddit
        ? "✅ NSFW subreddit: videos count fully; browsing counts at " + rate
        : pg.kind === "explicit" && pg.scrollKind === "discord"
        ? "✅ Age-restricted Discord channel: videos count fully; browsing counts at " + rate
        : labels[pg.kind];
    status.className = "status-" + pg.kind;
    $("pageRule").textContent =
      "Rule: " + pg.rule + (pg.lastMatch ? " · last counted: " + pg.lastMatch : "");
    // Sites where the site itself decides what's adult: show what GBuddy looks for.
    $("platformNote").hidden = !pg.disclaimer;
    $("platformNote").textContent = pg.disclaimer ? "ℹ️ " + pg.disclaimer : "";
    $("adNote").hidden = !pg.adSkip;
    $("adNote").textContent = !pg.adSkip
      ? ""
      : pg.skipKind === "preview"
      ? "⏭️ Hover preview playing, not counted as a video (" + pg.adSkip + ")"
      : "🚫 Ad playing, not counted (" + pg.adSkip + ")";
  }

  $("lastRow").hidden = !v.summaries.length;
  $("sumCount").textContent = v.summaryCount;
  // The popup gets the newest 10; "Show all" loads the rest. Only rebuild the
  // list when it changes, so copy-button feedback survives the 1 s refresh.
  const shown = allSummaries && allSummaries.length === v.summaryCount ? allSummaries : v.summaries;
  if (allSummaries && shown !== allSummaries) loadAllSummaries(); // a session ended or was deleted
  const sumKey = shown.map((s) => s.endedAt + (s.advanced ? "a" : "")).join(",");
  if ($("summaries").dataset.key !== sumKey) {
    $("summaries").dataset.key = sumKey;
    $("summaries").replaceChildren(...shown.map(summaryItem));
  }
  $("showAllSummaries").hidden = shown.length >= v.summaryCount;
  $("showAllSummaries").textContent = "Show all " + v.summaryCount.toLocaleString("en-US") + " sessions";

  $("today").textContent = GB.formatDuration(v.today.seconds) + ", " + fmtXp(v.today.xp) + " XP";
  renderRules(v.rules, v.rulesVersion);
  if (document.activeElement !== $("nameInput")) $("nameInput").value = v.profile.displayName;
  renderAccount(v);
}

// Which rules are in use: downloaded from the server (checked about once an hour) or
// the copy built into the extension (only until the server is reached once).
function renderRules(r, version) {
  const el = $("rulesInfo");
  if (!r) {
    el.textContent = "Rules v" + version;
    return;
  }
  let text =
    r.source === "server"
      ? "Rules v" + r.version + " from the server, downloaded " + ago(r.fetchedAt)
      : "Rules v" + r.version + " built into the extension (the server hasn't been reached yet)";
  if (r.error) text += " · last check failed: " + r.error;
  el.textContent = text;
}

function ago(ms) {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return s + " s ago";
  if (s < 3600) return Math.round(s / 60) + " min ago";
  return Math.round(s / 3600) + " h ago";
}

// Server link: ID, whether it's reachable, and what's still waiting to be sent.
function renderAccount(v) {
  const a = v.account;
  if (!a) return;
  $("accId").textContent = a.id || "none yet";
  $("copyRecovery").disabled = !a.id;
  const waiting = a.pendingSeconds >= 1 ? " · " + GB.formatDuration(a.pendingSeconds) + " waiting to send" : "";
  const st = $("accStatus");
  if (a.error) {
    st.textContent = "⚠️ " + a.error + waiting;
    st.className = "error-text";
  } else if (!a.id) {
    st.textContent = "connecting…";
    st.className = "muted";
  } else {
    st.textContent = "✅ connected" + (a.lastSyncAt ? " · last sent " + ago(a.lastSyncAt) : "") + waiting;
    st.className = "muted";
  }
  if (document.activeElement !== $("showOnBoards")) $("showOnBoards").checked = !a.hidden;
  $("showOnBoards").disabled = !a.id;
  $("serverRow").hidden = !v.profile.debug;
  if (document.activeElement !== $("serverUrl")) $("serverUrl").value = a.customUrl ? a.url : "";
  $("serverUrl").placeholder = a.customUrl ? "" : a.url;
}

// Daily streak goal bar: STREAK_MIN_SECONDS (5 min) of counted time today
// (your local day). Full once reached, and stays full until the day turns, when
// today's seconds start again from 0 and the bar empties.
function renderGoal(seconds) {
  const goal = GB.STREAK_MIN_SECONDS;
  const done = seconds >= goal;
  $("goalFill").style.width = Math.min(100, (seconds / goal) * 100).toFixed(1) + "%";
  $("goalBar").classList.toggle("done", done);
  const mins = (s) => Math.floor(s / 60) + ":" + String(Math.floor(s % 60)).padStart(2, "0");
  $("goalText").textContent = done
    ? "✅ Today's streak goal done"
    : "🔥 Streak goal: " + mins(seconds) + " / " + mins(goal);
  const next = new Date();
  next.setHours(24, 0, 0, 0); // your next local midnight: days follow your time zone
  $("goalNext").textContent = done
    ? "next goal " + next.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : mins(goal - seconds) + " to go";
}

// Top 3 on Level, Time watched (all time), Current streak or Longest session (all time): your name gets an animated gold, silver or
// bronze color everywhere (your best placing only). Comes with the leaderboards.
// GBuddy developers get a purple name tag instead, which takes the place of any medal color.
let myMedal = 0;
let myDev = false;
let othersLive = null; // other people gooning right now; null = unknown
let mySeason = null; // { league, rank, moved } this week, from the leaderboards
let medalCheckedAt = 0;
const nameClass = (m, dev) => (dev ? " dev-tag" : m >= 1 && m <= 3 ? " medal-" + m : "");
async function refreshMedal() {
  medalCheckedAt = Date.now();
  const res = await send({ type: "leaderboard", board: "level" }); // cached by the background for a minute
  if (res && !res.error) {
    myMedal = res.medal || 0;
    myDev = !!res.dev;
    othersLive = typeof res.othersLive === "number" ? res.othersLive : null;
    mySeason = res.season || null;
  }
  renderLive();
  renderLeagueLine();
  if (view && !view.error && view.profile.ageConfirmed) $("displayName").className = "name" + nameClass(myMedal, myDev);
}

// Your league and place this week, under the streak on the Goon tab.
function renderLeagueLine() {
  const el = $("leagueLine");
  if (!mySeason) {
    el.hidden = true;
    return;
  }
  const lg = GB.leagueInfo(mySeason.league);
  el.hidden = false;
  el.textContent =
    lg.emoji + " " + lg.name + " league" + (mySeason.rank ? " · #" + mySeason.rank + " this week" : " · earn XP to place this week");
}

function renderLive() {
  const box = $("liveNow");
  if (othersLive === null) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  box.classList.toggle("on", othersLive > 0);
  $("liveText").textContent =
    othersLive === 0
      ? "No other people gooning right now"
      : othersLive.toLocaleString() + (othersLive === 1 ? " other person" : " other people") + " gooning right now";
}

// Past sessions beyond the newest 10, loaded only when asked for.
let allSummaries = null;
let loadingAll = false;
async function loadAllSummaries() {
  if (loadingAll) return;
  loadingAll = true;
  try {
    const res = await send({ type: "allSummaries" });
    if (res && Array.isArray(res.summaries)) allSummaries = res.summaries;
  } finally {
    loadingAll = false;
  }
  // Draw now if it matches what the popup knows; otherwise the next 1 s refresh does.
  if (view && allSummaries && allSummaries.length === view.summaryCount) render(view);
}
$("showAllSummaries").onclick = loadAllSummaries;

// Advanced stats: how many sessions keep their data, and the space it uses.
let lastAdvCount = -1;
async function showAdvUsage() {
  const u = await send({ type: "advancedUsage" });
  if (!u || u.error) return;
  const mb = u.bytes / (1024 * 1024);
  $("advUsage").textContent =
    "Stored now: " + u.sessions + (u.sessions === 1 ? " session" : " sessions") + ", " +
    (mb >= 0.1 ? mb.toFixed(1) + " MB" : Math.max(1, Math.round(u.bytes / 1024)) + " KB") + " on this device." +
    (view && view.profile.advancedKeep === 0 ? " Nothing is deleted automatically, so this keeps growing." : "");
}
$("advKeep").onchange = async (e) => {
  const n = Number(e.target.value);
  const have = view ? view.advancedCount : 0;
  if (n > 0 && have > n && !confirm("Keep only the last " + n + " sessions? Advanced stats for the " + (have - n) + " older ones will be deleted now.")) {
    e.target.value = String(view ? view.profile.advancedKeep ?? 10 : 10);
    return;
  }
  render(await send({ type: "setAdvancedKeep", n }));
  showAdvUsage();
};

function setMsg(id, text, ok) {
  const el = $(id);
  el.textContent = text || "";
  el.className = "small " + (ok ? "ok-text" : "error-text");
}

// Debug panel: what the current second is worth and why.
function renderDebug(d) {
  $("debugBox").hidden = !d;
  if (!d) return;
  const x = (n) => "×" + (Math.round(n * 100) / 100);
  const rate = $("dbgRate");
  const rows = [];
  const e = d.earning;
  if (e) {
    const perMin = e.xpPerSec * 60;
    rate.className = "debug-rate";
    rate.textContent = e.capped
      ? "0 XP/s (daily cap reached)"
      : (Math.round(e.xpPerSec * 1000) / 1000) + " XP/s · " + (Math.round(perMin * 10) / 10) + " XP/min";
    $("dbgWhat").textContent =
      "Earning from: " + e.mode + (d.earningHere ? "" : " (in another tab)") + " · " + e.match;
    rows.push(["Base rate", "1 XP / " + d.secondsPerXp + " s = " + 1 / d.secondsPerXp + " XP/s"]);
    rows.push(["Streak (day " + e.streakDay + ")", x(e.streakMult)]);
    rows.push(["Event", x(e.eventMult)]);
    rows.push(["Bonuses add up to", x(e.streakMult + e.eventMult - 1)]);
    rows.push(["Content rate (" + (e.siteRate < 1 ? "scrolling / GIF" : "video") + ")", x(e.siteRate)]);
    rows.push(["Total multiplier", x(e.mult), "total"]);
  } else {
    rate.className = "debug-rate off";
    rate.textContent = "0 XP/s: not earning";
    $("dbgWhat").textContent = !d.session
      ? "No session running: press Start Goon Sesh."
      : d.skip
      ? "Last attempt on this tab was refused: " + d.skip
      : "Nothing is counting on this tab: no real video playing, or no scroll in the last 30 s, or the page doesn't count.";
  }
  rows.push(["Daily cap left", GB.formatDuration(d.capLeft)]);
  $("dbgTable").replaceChildren(
    ...rows.map(([k, val, cls]) => {
      const tr = document.createElement("tr");
      if (cls) tr.className = cls;
      const a = document.createElement("td");
      a.textContent = k;
      const b = document.createElement("td");
      b.textContent = val;
      tr.append(a, b);
      return tr;
    })
  );
  $("dbgNote").textContent = "Updates every second. Rate = base × (1 + streak bonus + event bonus) × content rate.";
}

function summaryItem(sm) {
  const el = document.createElement("li");
  const when = document.createElement("span");
  when.className = "when";
  const label = document.createElement("span");
  label.textContent =
    new Date(sm.endedAt).toLocaleString() + (sm.reason === "idle" ? " · auto-ended" : "");
  const btn = document.createElement("button");
  btn.textContent = "📋 Copy";
  btn.onclick = () => copyText(GB.buildSummary(sm), btn);
  const card = document.createElement("button");
  card.textContent = "🖼️ Card";
  card.title = "Copy a share image of this session";
  card.onclick = () => shareCard(sm, card);
  const btns = document.createElement("span");
  btns.append(btn, " ", card);
  when.append(label, btns);
  const box = document.createElement("pre");
  box.className = "box";
  box.textContent = GB.buildSummary(sm);
  el.append(when, box);
  if (sm.advanced && ((sm.advanced.top && sm.advanced.top.length) || sm.advanced.topComic)) {
    el.append(advancedPart(sm));
  }
  return el;
}

// Top 3 videos (linked) with their most replayed 15 s, plus the buttons for
// the full report copy and the optional Advanced stats page.
function advancedPart(sm) {
  const wrap = document.createElement("div");
  wrap.className = "adv-report";
  const top = sm.advanced.top || [];
  const h = document.createElement("div");
  h.className = "adv-head";
  h.textContent = "🎥 Top videos";
  if (top.length) wrap.append(h);
  const ol = document.createElement("ol");
  for (const v of top) {
    const item = document.createElement("li");
    const a = document.createElement("a");
    a.href = v.url;
    a.target = "_blank";
    a.rel = "noreferrer";
    a.textContent = (v.title && v.title.trim()) || v.host || "Video";
    a.title = v.url;
    const time = document.createElement("span");
    time.className = "count";
    time.textContent = " · " + GB.formatShortDuration(v.seconds);
    item.append(a, time);
    if (v.replay) {
      const r = document.createElement("div");
      r.className = "muted small";
      r.textContent =
        "🔁 Most replayed: " + GB.formatClock(v.replay.from) + "–" + GB.formatClock(v.replay.to) + " (×" + v.replay.count + ")";
      item.append(r);
    }
    ol.append(item);
  }
  if (top.length) wrap.append(ol);
  const tc = sm.advanced.topComic;
  if (tc) {
    const line = document.createElement("div");
    line.className = "adv-comic";
    const a = document.createElement("a");
    a.href = tc.url;
    a.target = "_blank";
    a.rel = "noreferrer";
    a.title = tc.url;
    a.textContent = (tc.title && tc.title.trim()) || tc.host || "Comic";
    const time = document.createElement("span");
    time.className = "count";
    time.textContent = " · " + GB.formatShortDuration(tc.seconds);
    line.append("📖 Top comic: ", a, time);
    wrap.append(line);
  }
  const row = document.createElement("div");
  row.className = "adv-buttons";
  const copyFull = document.createElement("button");
  copyFull.textContent = "📋 Copy full report";
  copyFull.onclick = () =>
    copyText(GB.buildSummary(sm) + "\n" + GB.buildAdvancedReport(top, true, tc), copyFull);
  const open = document.createElement("button");
  open.textContent = "📊 Advanced stats";
  open.onclick = () => send({ type: "openAdvanced", id: sm.id });
  row.append(copyFull, open);
  wrap.append(row);
  return wrap;
}

async function copyText(text, btn) {
  const original = btn.textContent;
  let ok = false;
  try {
    await navigator.clipboard.writeText(text);
    ok = true;
  } catch (e) {
    // Fallback for when the async clipboard API is unavailable.
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.append(ta);
    ta.select();
    try {
      ok = document.execCommand("copy");
    } catch (e2) {}
    ta.remove();
  }
  btn.textContent = ok ? "✅ Copied!" : "❌ Copy failed";
  btn.classList.add("copied");
  setTimeout(() => {
    btn.textContent = original;
    btn.classList.remove("copied");
  }, 1500);
}

function li(text, extra) {
  const el = document.createElement("li");
  el.textContent = text;
  if (extra) {
    const c = document.createElement("span");
    c.className = "count";
    c.textContent = extra;
    el.append(c);
  }
  return el;
}

async function act(msg) {
  render(await send(msg));
}

$("confirmAge").onclick = async () => {
  await act({ type: "confirmAge" });
  $("promptName").focus();
};
// The name step after the 18+ gate: save a name, or stay Anonymous.
async function savePromptName() {
  const name = $("promptName").value.trim();
  if (!name) return act({ type: "dismissNamePrompt" });
  if (name.length < 3 || name.length > 20) {
    setMsg("promptMsg", "Names must be 3 to 20 characters.");
    return;
  }
  setMsg("promptMsg", "Saving…", true);
  $("promptSave").disabled = true;
  try {
    const res = await send({ type: "setName", name });
    setMsg("promptMsg", res.nameError || "", false);
    render(res);
    if (res.nameError) $("promptName").focus();
  } finally {
    $("promptSave").disabled = false;
  }
}
$("promptSave").onclick = savePromptName;
$("promptName").onkeydown = (e) => {
  if (e.key === "Enter") savePromptName();
};
$("promptSkip").onclick = () => act({ type: "dismissNamePrompt" });
$("goon").onclick = () => act({ type: view && view.session ? "end" : "start" });
$("copyLast").onclick = () => {
  if (view && view.summaries.length) copyText(GB.buildSummary(view.summaries[0]), $("copyLast"));
};
$("cardLast").onclick = () => {
  if (view && view.summaries.length) shareCard(view.summaries[0], $("cardLast"));
};
$("clearSummaries").onclick = () => act({ type: "clearSummaries" });
$("saveName").onclick = async () => {
  const name = $("nameInput").value.trim();
  if (name && (name.length < 3 || name.length > 20)) {
    setMsg("nameMsg", "Names must be 3 to 20 characters (or empty for Anonymous).");
    return;
  }
  setMsg("nameMsg", "Saving…", true);
  const res = await send({ type: "setName", name });
  render(res);
  setMsg("nameMsg", res.nameError || "✅ Saved", !res.nameError);
  if (res.nameError) $("nameInput").focus();
};
$("copyRecovery").onclick = async () => {
  const res = await send({ type: "getRecoveryCode" });
  if (res && res.code) copyText(res.code, $("copyRecovery"));
  else setMsg("accMsg", (res && res.error) || "No ID yet.");
};
$("restoreBtn").onclick = async () => {
  const code = $("restoreInput").value.trim();
  if (!code) return;
  if (!confirm("Switch this browser to the ID in that recovery code? Copy your current recovery code first if you want to keep it.")) return;
  const res = await send({ type: "restore", code });
  render(res);
  setMsg("accMsg", res.restoreError || "✅ Restored", !res.restoreError);
  if (!res.restoreError) $("restoreInput").value = "";
};
$("saveServer").onclick = async () => {
  const res = await send({ type: "setServerUrl", url: $("serverUrl").value });
  $("serverUrl").blur();
  render(res);
  setMsg("serverMsg", res.serverError || "");
};
$("resetAll").onclick = async () => {
  if (
    confirm(
      "Delete everything: your XP and name on the server, plus all local data (streak, summaries)? " +
        "You'll get a new ID. This cannot be undone."
    )
  ) {
    const res = await send({ type: "resetAll" });
    render(res);
    setMsg("resetMsg", res.resetError || "");
  }
};
// Advanced stats: turning on always goes through the disclaimer.
$("advToggle").onchange = (e) => {
  if (e.target.checked) {
    e.target.checked = false; // stays off until accepted
    disclaimerOpen = true;
    $("advAcceptBox").checked = false;
    $("advAccept").disabled = true;
    render(view);
    window.scrollTo(0, 0);
  } else if (
    confirm("Turn off advanced stats? This immediately deletes all stored video links, timestamps and screenshots.")
  ) {
    act({ type: "setAdvanced", on: false });
  } else {
    e.target.checked = true;
  }
};
$("debugToggle").onchange = (e) => act({ type: "setDebug", on: e.target.checked });
$("advAcceptBox").onchange = (e) => ($("advAccept").disabled = !e.target.checked);
$("advCancel").onclick = () => {
  disclaimerOpen = false;
  render(view);
};
$("advAccept").onclick = async () => {
  if (!$("advAcceptBox").checked) return;
  disclaimerOpen = false;
  const res = await send({ type: "setAdvanced", on: true, accepted: true });
  if (res && res.error) {
    alert(res.error);
    render(view);
  } else {
    render(res);
  }
};

$("showOnBoards").onchange = async (e) => {
  const res = await send({ type: "setHidden", hidden: !e.target.checked });
  render(res);
  setMsg("accMsg", res.hiddenError || "");
  for (const k of Object.keys(boardData)) delete boardData[k]; // your row changes
};

// ---------- Goon / Leaderboards tabs ----------

let tab = localStorage.getItem("gbTab") === "board" ? "board" : "goon";
// Board shown: "level"; a time-watched window ("time" = all time,
// "time7d" = last 7 days, "time24h" = last 24 hours); or a streak board
// ("streak" = current streak, "streakBest" = longest streak ever).
const RANGES = { time: "all time", time7d: "last 7 days", time24h: "last 24 hours" };
const STREAKS = { streak: "current streaks", streakBest: "longest streaks ever" };
// Longest single session, by counted time: ever, or in the last 7 days.
const SESSIONS = { sessionBest: "longest sessions ever", sessionWeek: "longest sessions, last 7 days" };
let kind = ["time", "streak", "session", "season"].includes(localStorage.getItem("gbBoard")) ? localStorage.getItem("gbBoard") : "level";
let range = RANGES[localStorage.getItem("gbRange")] ? localStorage.getItem("gbRange") : "time";
let streakRange = STREAKS[localStorage.getItem("gbStreak")] ? localStorage.getItem("gbStreak") : "streak";
let sessionRange = SESSIONS[localStorage.getItem("gbSession")] ? localStorage.getItem("gbSession") : "sessionBest";
const boardFor = () =>
  kind === "time" ? range : kind === "streak" ? streakRange : kind === "session" ? sessionRange : kind === "season" ? "season" : "level";
let board = boardFor();
const boardData = {}; // board -> { at, res }
const boardLoading = {}; // board -> a request is out
const MEDALS = ["🥇", "🥈", "🥉"];

function showTab(name) {
  tab = name;
  localStorage.setItem("gbTab", name);
  for (const b of document.querySelectorAll(".tabs .tab")) b.classList.toggle("on", b.dataset.tab === name);
  $("goonTab").hidden = name !== "goon";
  $("boardTab").hidden = name !== "board";
  if (name === "board") loadBoard();
}

// `quiet`: the once-a-second timer; only fetches (and redraws) when the data is a minute old.
async function loadBoard(quiet) {
  board = boardFor();
  for (const b of document.querySelectorAll("#boardSeg button")) b.classList.toggle("on", b.dataset.board === kind);
  for (const b of document.querySelectorAll("#rangeSeg button")) b.classList.toggle("on", b.dataset.range === range);
  for (const b of document.querySelectorAll("#streakSeg button")) b.classList.toggle("on", b.dataset.streak === streakRange);
  $("rangeSeg").hidden = kind !== "time";
  $("streakSeg").hidden = kind !== "streak";
  for (const b of document.querySelectorAll("#sessionSeg button")) b.classList.toggle("on", b.dataset.session === sessionRange);
  $("sessionSeg").hidden = kind !== "session";
  $("seasonHead").hidden = kind !== "season";
  const have = boardData[board];
  if (quiet && have && Date.now() - have.at < 60000) return;
  if (have) renderBoard(have.res);
  else {
    $("boardMe").textContent = "Loading…";
    $("boardList").replaceChildren();
  }
  if ((have && Date.now() - have.at < 60000) || boardLoading[board]) return;
  const which = board;
  boardLoading[which] = true;
  let res;
  try {
    res = await send({ type: "leaderboard", board: which });
  } finally {
    boardLoading[which] = false;
  }
  boardData[which] = { at: Date.now(), res };
  if (which === board && tab === "board") renderBoard(res);
}

function renderBoard(res) {
  const list = $("boardList");
  if (res && !res.error && res.board === "season") return renderSeason(res);
  if (!res || res.error) {
    $("boardMe").textContent = "⚠️ " + ((res && res.error) || "Couldn't load the leaderboard.");
    list.replaceChildren();
    $("boardNote").textContent = "";
    return;
  }
  const me = res.me;
  if (typeof res.medal === "number") myMedal = res.medal;
  if (typeof res.dev === "boolean") myDev = res.dev;
  const isTime = !!RANGES[res.board];
  const isStreak = !!STREAKS[res.board];
  const isSession = !!SESSIONS[res.board];
  const when = RANGES[res.board] || STREAKS[res.board] || SESSIONS[res.board] || "all time";
  const sessionOf = (r) => (res.board === "sessionWeek" ? r.weekSession : r.bestSession) || 0;
  const days = (n) => n + (n === 1 ? " day" : " days");
  const value = (r) =>
    isTime ? GB.formatShortDuration(r.seconds)
    : res.board === "streak" ? "🔥 " + days(r.streak || 0)
    : res.board === "streakBest" ? "🔥 " + days(r.bestStreak || 0)
    : isSession ? GB.formatShortDuration(sessionOf(r))
    : "Lv " + r.level;
  // Session rows show the session's title (💨 Speedrun ... 👑 Goon God) under the time.
  const detail = (r) =>
    isSession ? GB.tierFor(sessionOf(r)) : isTime || isStreak ? "Lv " + r.level : fmtXp(r.xp) + " XP";

  const meBox = $("boardMe");
  if (!me) meBox.textContent = "Connecting to the server…";
  else if (me.hidden) meBox.textContent = "🙈 You're hidden from the leaderboards (Settings → Account).";
  else if (me.flagged) meBox.textContent = FLAGGED_TEXT;
  else if (!me.rank) {
    meBox.textContent = isSession
      ? res.board === "sessionWeek"
        ? "No sessions in the last 7 days yet."
        : "Finish a session to get on this board."
      : isStreak
      ? res.board === "streak"
        ? "Watch 5 minutes today to start a streak."
        : "Watch 5 minutes in a day to get on this board."
      : !isTime
      ? "Earn some XP to get on this board."
      : res.board === "time"
      ? "Watch something to get on this board."
      : "Nothing watched in the " + when + " yet.";
  }
  else {
    meBox.replaceChildren();
    const b = document.createElement("b");
    b.textContent = "#" + me.rank.toLocaleString("en-US");
    meBox.append("Your rank: ", b, " of " + me.of.toLocaleString("en-US") + " · " + value(me) + (isSession ? " " + GB.tierFor(sessionOf(me)) : ""));
  }

  if (!res.rows.length) {
    const li = document.createElement("li");
    li.className = "empty";
    li.textContent =
      res.board === "time7d" || res.board === "time24h"
        ? "Nobody has watched anything in the " + when + "."
        : res.board === "streak"
        ? "Nobody has a streak going right now."
        : res.board === "sessionWeek"
        ? "No sessions in the last 7 days."
        : "Nobody on this board yet.";
    list.replaceChildren(li);
  } else {
    list.replaceChildren(
      ...res.rows.map((r) => {
        const li = document.createElement("li");
        if (me && !me.hidden && me.rank === r.rank) li.className = "me";
        const rank = document.createElement("span");
        rank.className = "rank";
        rank.textContent = MEDALS[r.rank - 1] || r.rank;
        const who = document.createElement("span");
        who.className = "who";
        const nm = document.createElement("span");
        nm.className = "nm" + nameClass(r.medal, r.dev);
        nm.textContent = r.name;
        who.title = r.dev ? r.name + " · GBuddy developer" : r.name;
        who.append(nm);
        if (res.board === "level") {
          // Level board: the level's title under the name.
          const lt = GB.levelTitle(r.level);
          const t = document.createElement("small");
          t.textContent = lt.emoji + " " + lt.title;
          who.append(t);
        }
        const val = document.createElement("span");
        val.className = "val";
        const small = document.createElement("small");
        small.textContent = detail(r);
        val.append(value(r), small);
        li.append(rank, who, val);
        return li;
      })
    );
  }
  $("boardNote").textContent =
    "Top " + res.rows.length + " · " + when + " · updated " +
    new Date(res.updatedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

const FLAGGED_TEXT =
  "⏸️ You're off the leaderboards for now: you hit the daily cap on 3 of the last 7 days, which is what " +
  "scripts do. You still earn XP and levels; you're back on as soon as that drops.";

// Time left, short: "3d 4h", "5h 12m", "9m".
function timeLeft(ms) {
  const m = Math.max(0, Math.floor(ms / 60000));
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  return d ? d + "d " + h + "h" : h ? h + "h " + (m % 60) + "m" : (m % 60) + "m";
}

// Season board: this week's XP inside your league. The top rows move up a
// league when the season ends (Monday 00:00 UTC), the bottom rows move down.
function renderSeason(res) {
  const list = $("boardList");
  const me = res.me;
  if (typeof res.medal === "number") myMedal = res.medal;
  if (typeof res.dev === "boolean") myDev = res.dev;
  const lg = GB.leagueInfo(res.league);
  const head = $("seasonHead");
  head.replaceChildren();
  const title = document.createElement("b");
  title.textContent = lg.emoji + " " + lg.name + " league";
  const ends = document.createElement("span");
  ends.className = "muted small";
  ends.textContent = "Season ends in " + timeLeft(res.season.endsAt - Date.now());
  head.append(title, ends);

  const of = me && me.of ? me.of : res.rows.length;
  const moves = me ? { up: me.up, down: me.down } : GB.leagueMoves(res.league, of);
  const zone = (rank) => (rank <= moves.up ? "up" : moves.down && rank > of - moves.down ? "down" : "");
  const nextUp = GB.LEAGUES[lg.index + 1];
  const nextDown = GB.LEAGUES[lg.index - 1];

  const meBox = $("boardMe");
  meBox.replaceChildren();
  if (!me) meBox.textContent = "Connecting to the server…";
  else if (me.hidden) meBox.textContent = "🙈 You're hidden from the leaderboards (Settings → Account).";
  else if (me.flagged) meBox.textContent = FLAGGED_TEXT;
  else if (!me.rank) meBox.textContent = "Earn some XP this week to place in your league.";
  else {
    const b = document.createElement("b");
    b.textContent = "#" + me.rank.toLocaleString("en-US");
    const z = zone(me.rank);
    const note = document.createElement("span");
    note.className = z ? "zone-" + z : "muted";
    note.textContent =
      z === "up" ? " · ⬆️ moving up to " + nextUp.name
      : z === "down" ? " · ⬇️ dropping to " + nextDown.name
      : nextUp ? " · top " + moves.up + " move up" : " · top league";
    meBox.append("Your rank: ", b, " of " + of.toLocaleString("en-US") + " · " + fmtXp(me.xp) + " XP this week", note);
  }
  if (me && me.moved) {
    const moved = document.createElement("div");
    moved.className = "season-moved small";
    moved.textContent =
      me.moved > 0 ? "🎉 You moved up to " + lg.name + " last week!" : "⬇️ You dropped to " + lg.name + " last week. Climb back up!";
    meBox.append(moved);
  }

  if (!res.rows.length) {
    const li = document.createElement("li");
    li.className = "empty";
    li.textContent = "Nobody in " + lg.name + " has earned XP this week yet.";
    list.replaceChildren(li);
  } else {
    list.replaceChildren(
      ...res.rows.map((r) => {
        const li = document.createElement("li");
        const classes = [zone(r.rank)];
        if (me && !me.hidden && me.rank === r.rank) classes.push("me");
        li.className = classes.filter(Boolean).join(" ");
        const rank = document.createElement("span");
        rank.className = "rank";
        rank.textContent = MEDALS[r.rank - 1] || r.rank;
        const who = document.createElement("span");
        who.className = "who";
        const nm = document.createElement("span");
        nm.className = "nm" + nameClass(r.medal, r.dev);
        nm.textContent = r.name;
        who.title = r.name;
        const t = document.createElement("small");
        const lt = GB.levelTitle(r.level);
        t.textContent = "Lv " + r.level + " · " + lt.emoji + " " + lt.title;
        who.append(nm, t);
        const val = document.createElement("span");
        val.className = "val";
        const small = document.createElement("small");
        small.textContent = "this week";
        val.append(fmtXp(r.seasonXp || 0) + " XP", small);
        li.append(rank, who, val);
        return li;
      })
    );
  }
  $("boardNote").textContent =
    "Top " + res.rows.length + " of " + lg.name + " · seasons run Monday to Monday (UTC) · updated " +
    new Date(res.updatedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

// ---------- Share card ----------
// A 1080×1080 image of a session summary: its title, length, XP and counts,
// plus your level (and league, when known). Same content as the text "Copy"
// (top tags included), never titles, links or sites. Copied to the clipboard
// as a PNG; if the browser refuses, it's downloaded instead.

function loadImage(src) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// Shrinks the font until `text` fits in `maxWidth`.
function fitText(ctx, text, weight, size, maxWidth) {
  let s = size;
  do {
    ctx.font = weight + " " + s + "px system-ui, 'Segoe UI', sans-serif";
    if (ctx.measureText(text).width <= maxWidth) break;
    s -= 4;
  } while (s > 16);
  return s;
}

async function renderCard(sm) {
  const W = 1080;
  const c = document.createElement("canvas");
  c.width = W;
  c.height = W;
  const ctx = c.getContext("2d");
  const font = (w, s) => (ctx.font = w + " " + s + "px system-ui, 'Segoe UI', sans-serif");

  // Background: the popup's purple → pink, darkened, with a soft glow.
  const bg = ctx.createLinearGradient(0, 0, W, W);
  bg.addColorStop(0, "#1b1030");
  bg.addColorStop(1, "#3a0f2e");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, W);
  const glow = ctx.createRadialGradient(W * 0.8, W * 0.15, 0, W * 0.8, W * 0.15, W * 0.7);
  glow.addColorStop(0, "rgba(139, 92, 246, 0.45)");
  glow.addColorStop(1, "rgba(139, 92, 246, 0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, W);

  // Header: icon + name, date on the right.
  const icon = await loadImage("../icons/icon-128.png");
  if (icon) ctx.drawImage(icon, 72, 64, 96, 96);
  ctx.fillStyle = "#f1eefa";
  font("800", 56);
  ctx.textBaseline = "middle";
  ctx.fillText("GBuddy", icon ? 188 : 72, 112);
  ctx.fillStyle = "#a49cb8";
  font("500", 32);
  ctx.textAlign = "right";
  ctx.fillText(new Date(sm.endedAt).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" }), W - 72, 112);
  ctx.textAlign = "left";

  // Session title, e.g. "🏅 Marathon", and its length, big.
  const tier = GB.tierFor(sm.seconds);
  ctx.fillStyle = "#f9a8d4";
  fitText(ctx, tier, "700", 72, W - 144);
  ctx.fillText(tier, 72, 270);
  const grad = ctx.createLinearGradient(72, 0, W - 72, 0);
  grad.addColorStop(0, "#c4b5fd");
  grad.addColorStop(1, "#f472b6");
  ctx.fillStyle = grad;
  const dur = GB.formatShortDuration(sm.seconds);
  fitText(ctx, dur, "900", 230, W - 144);
  ctx.fillText(dur, 64, 430);

  // Stat tiles.
  const stats = [["⭐", "+" + fmtXp(sm.xp), "XP"]];
  if (sm.videoCount || !sm.comicCount) stats.push(["🎬", String(sm.videoCount || 0), sm.videoCount === 1 ? "video" : "videos"]);
  if (sm.comicCount) stats.push(["📖", String(sm.comicCount), sm.comicCount === 1 ? "comic" : "comics"]);
  const gap = 24;
  const tileW = (W - 144 - gap * (stats.length - 1)) / stats.length;
  stats.forEach(([emoji, value, label], i) => {
    const x = 72 + i * (tileW + gap);
    ctx.fillStyle = "rgba(255, 255, 255, 0.07)";
    roundRect(ctx, x, 560, tileW, 170, 28);
    ctx.fill();
    ctx.fillStyle = "#f1eefa";
    const text = emoji + " " + value;
    fitText(ctx, text, "800", 64, tileW - 48);
    ctx.fillText(text, x + 28, 625);
    ctx.fillStyle = "#a49cb8";
    font("500", 32);
    ctx.fillText(label, x + 28, 690);
  });

  // Top tags as chips (the same ones the text summary shows).
  const tags = (sm.top || []).slice(0, 3).map((t) => String(t.term || t)).filter(Boolean);
  let x = 72;
  font("600", 34);
  for (const raw of tags) {
    const t = "🏷️ " + (raw.length > 22 ? raw.slice(0, 21) + "…" : raw);
    const w = ctx.measureText(t).width + 48;
    if (x + w > W - 72) break;
    ctx.fillStyle = "rgba(236, 72, 153, 0.22)";
    roundRect(ctx, x, 770, w, 68, 34);
    ctx.fill();
    ctx.fillStyle = "#fbcfe8";
    ctx.fillText(t, x + 24, 805);
    x += w + 16;
  }

  // Footer: level and title, league, tagline.
  const level = view && view.progress ? view.progress.level : 1;
  const lt = GB.levelTitle(level);
  let footer = "Lv " + level + " · " + lt.emoji + " " + lt.title;
  if (mySeason) {
    const lg = GB.leagueInfo(mySeason.league);
    footer += "  ·  " + lg.emoji + " " + lg.name + " league";
  }
  ctx.fillStyle = "#f1eefa";
  fitText(ctx, footer, "700", 40, W - 144);
  ctx.fillText(footer, 72, 920);
  ctx.fillStyle = "#a49cb8";
  font("500", 30);
  ctx.fillText("Level up while you watch · 18+ · satire", 72, 985);
  return c;
}

async function shareCard(sm, btn) {
  const original = btn.textContent;
  let label = "❌ Couldn't make it";
  try {
    const canvas = await renderCard(sm);
    const blob = await new Promise((r) => canvas.toBlob(r, "image/png"));
    try {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      label = "✅ Image copied!";
    } catch (e) {
      // No image clipboard here: save the file instead.
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "gbuddy-session-" + new Date(sm.endedAt).toISOString().slice(0, 10) + ".png";
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      label = "💾 Saved";
    }
  } catch (e) {
    console.error(e);
  }
  btn.textContent = label;
  btn.classList.add("copied");
  setTimeout(() => {
    btn.textContent = original;
    btn.classList.remove("copied");
  }, 1500);
}

for (const b of document.querySelectorAll(".tabs .tab")) b.onclick = () => showTab(b.dataset.tab);
for (const b of document.querySelectorAll("#boardSeg button")) {
  b.onclick = () => {
    kind = b.dataset.board;
    localStorage.setItem("gbBoard", kind);
    loadBoard();
  };
}
for (const b of document.querySelectorAll("#sessionSeg button")) {
  b.onclick = () => {
    sessionRange = b.dataset.session;
    localStorage.setItem("gbSession", sessionRange);
    loadBoard();
  };
}
for (const b of document.querySelectorAll("#streakSeg button")) {
  b.onclick = () => {
    streakRange = b.dataset.streak;
    localStorage.setItem("gbStreak", streakRange);
    loadBoard();
  };
}
for (const b of document.querySelectorAll("#rangeSeg button")) {
  b.onclick = () => {
    range = b.dataset.range;
    localStorage.setItem("gbRange", range);
    loadBoard();
  };
}

showTab(tab);
act({ type: "getState" });
refreshMedal();
setInterval(() => {
  act({ type: "getState" });
  if (Date.now() - medalCheckedAt > 60000) refreshMedal();
  if (tab === "board") loadBoard(true); // re-fetches once a minute
}, 1000);
