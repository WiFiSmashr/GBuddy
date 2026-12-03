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
  $("gate").hidden = v.profile.ageConfirmed;
  $("advDisclaimer").hidden = !disclaimerOpen;
  $("app").hidden = !v.profile.ageConfirmed || disclaimerOpen;
  if (!v.profile.ageConfirmed) return;

  $("debugToggle").checked = !!v.profile.debug;
  renderDebug(v.debug);
  $("advToggle").checked = !!v.profile.advancedStats;
  $("advState").textContent = v.profile.advancedStats ? "on" : "off";

  const p = v.progress;
  $("displayName").textContent = v.profile.displayName || "Anonymous";
  $("level").textContent = p.level;
  $("barFill").style.width = Math.min(100, p.fraction * 100).toFixed(1) + "%";
  $("xpText").textContent = fmtXp(v.profile.xp) + " XP";
  $("nextText").textContent = fmtXp(p.next - v.profile.xp) + " to level " + (p.level + 1);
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
    $("ovHost").textContent = pg.host || "this page";
    const scope = $("ovScope").value;
    const cur = scope === "site" ? pg.siteOverride : pg.pageOverride;
    for (const b of document.querySelectorAll("[data-ov]")) {
      const val = b.dataset.ov === "null" ? undefined : b.dataset.ov === "true";
      b.classList.toggle("active", cur === val);
    }
  }

  $("copyLast").hidden = !v.summaries.length;
  $("sumCount").textContent = v.summaries.length;
  // Only rebuild the list when it changes, so copy-button feedback survives the 1 s refresh.
  const sumKey = v.summaries.map((s) => s.endedAt + (s.advanced ? "a" : "")).join(",");
  if ($("summaries").dataset.key !== sumKey) {
    $("summaries").dataset.key = sumKey;
    $("summaries").replaceChildren(...v.summaries.map(summaryItem));
  }

  $("today").textContent = GB.formatDuration(v.today.seconds) + ", " + fmtXp(v.today.xp) + " XP";
  $("rulesVersion").textContent = v.rulesVersion;
  if (document.activeElement !== $("nameInput")) $("nameInput").value = v.profile.displayName;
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
  when.append(label, btn);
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

$("confirmAge").onclick = () => act({ type: "confirmAge" });
$("goon").onclick = () => act({ type: view && view.session ? "end" : "start" });
$("copyLast").onclick = () => {
  if (view && view.summaries.length) copyText(GB.buildSummary(view.summaries[0]), $("copyLast"));
};
$("clearSummaries").onclick = () => act({ type: "clearSummaries" });
$("saveName").onclick = () => {
  const name = $("nameInput").value.trim();
  if (name && (name.length < 3 || name.length > 20)) {
    alert("Display name must be 3 to 20 characters (or empty for Anonymous).");
    return;
  }
  act({ type: "setName", name });
};
$("resetAll").onclick = () => {
  if (confirm("Delete all local GBuddy data (XP, streak, summaries, corrections)? This cannot be undone.")) {
    act({ type: "resetAll" });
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
$("ovScope").onchange = () => render(view);
for (const b of document.querySelectorAll("[data-ov]")) {
  b.onclick = () => {
    if (!view || !view.page) return;
    const scope = $("ovScope").value;
    const value = b.dataset.ov === "null" ? null : b.dataset.ov === "true";
    act({ type: "setOverride", scope, key: scope === "site" ? view.page.host : view.page.pageKey, value });
  };
}

act({ type: "getState" });
setInterval(() => act({ type: "getState" }), 1000);
