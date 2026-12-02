// GBuddy background worker (local-only version).
// Owns all state: sessions, XP, days, summaries and user corrections.
// In the server version, XP decisions move to the server; here they are local.
importScripts("lib/core.js");
const GB = globalThis.GB;

const DEFAULT_STATE = {
  profile: { xp: 0, displayName: "", ageConfirmed: false, advancedStats: false },
  days: {}, // "YYYY-MM-DD" (UTC) -> { seconds, xp }
  session: null,
  summaries: [], // last 10
  overrides: { pages: {}, sites: {} },
  lastCreditAt: 0,
};

let state = null;
let rules = null;
const tabMeta = new Map(); // tabId -> { title, tags }
const tabMatch = new Map(); // tabId -> last rule that counted, for the popup
const tabAd = new Map(); // tabId -> { at, reason } last ad that was skipped, for the popup
let saveTimer = null;

// Advanced stats (opt-in) for the running session. Stored under its own key
// ("advLive") so the big screenshot data isn't rewritten with every XP save.
// When the session ends it moves to "adv:<summary id>" and advLive is cleared.
// Only the last 10 sessions keep advanced data, matching the summaries.
let adv = null; // { startedAt, videos: { videoKey: {...} } }
let advTimer = null;
const ADV_PREFIX = "adv:";

// ---------- storage ----------

async function load() {
  if (state) return state;
  const stored = await chrome.storage.local.get([...Object.keys(DEFAULT_STATE), "advLive"]);
  state = structuredClone(DEFAULT_STATE);
  for (const k of Object.keys(DEFAULT_STATE)) if (stored[k] !== undefined) state[k] = stored[k];
  state.profile = Object.assign({}, DEFAULT_STATE.profile, state.profile);
  adv = stored.advLive || null;
  return state;
}

function saveAdv(now) {
  clearTimeout(advTimer);
  advTimer = null;
  if (now) return chrome.storage.local.set({ advLive: adv });
  advTimer = setTimeout(() => {
    advTimer = null;
    chrome.storage.local.set({ advLive: adv });
  }, 5000);
}

// Delete stored advanced data for every summary not in `keepIds`.
async function pruneAdvanced(keepIds) {
  const all = await chrome.storage.local.get(null);
  const drop = Object.keys(all).filter((k) => k.startsWith(ADV_PREFIX) && !keepIds.has(k.slice(ADV_PREFIX.length)));
  if (drop.length) await chrome.storage.local.remove(drop);
}

async function deleteAllAdvanced() {
  adv = null;
  clearTimeout(advTimer);
  await chrome.storage.local.remove("advLive");
  for (const sm of state.summaries) delete sm.advanced;
  await pruneAdvanced(new Set());
}

function save(now) {
  if (now) {
    clearTimeout(saveTimer);
    saveTimer = null;
    return chrome.storage.local.set(state);
  }
  if (!saveTimer) {
    saveTimer = setTimeout(() => {
      saveTimer = null;
      chrome.storage.local.set(state);
    }, 2000);
  }
}

async function loadRules() {
  if (rules) return rules;
  // Local version: bundled file. Later: download the public rules file and
  // fall back to the bundled copy.
  const res = await fetch(chrome.runtime.getURL("rules/rules.json"));
  rules = await res.json();
  return rules;
}

// ---------- classification ----------

// `frameUrl` is set for iframes: frames from ad networks or unrelated sites
// never count (that's how most ad videos get onto a page).
async function classifyTab(url, isTop, frameUrl) {
  await load();
  const r = await loadRules();
  if (!isTop && frameUrl) {
    const adReason = GB.frameAdReason(frameUrl, url, r);
    if (adReason) return { kind: "none", rule: "ad: " + adReason, adFrame: true, adReason };
  }
  const c = GB.classifyUrl(url, r, state.overrides);
  const out = {
    kind: c.kind,
    rule: c.rule,
    tagLabels: r.tagLabels || [],
    siteTagSelectors: r.siteTagSelectors || {},
    ads: r.ads || {},
    advanced: !!state.profile.advancedStats,
  };
  if (c.kind === "comic") {
    out.multiplier = c.multiplier;
    out.activitySeconds = c.activitySeconds;
  }
  if (c.kind === "post") {
    if (!isTop) return { kind: "none", rule: c.rule };
    out.platformName = c.platform;
    out.platform = r.platforms[c.platform];
  }
  return out;
}

// ---------- sessions ----------

function newSession(now) {
  return {
    startedAt: now,
    lastPlaybackAt: 0,
    seconds: 0,
    xp: 0,
    videoCount: 0,
    // Videos watched THIS session: videoKey -> [terms already counted].
    // A video already in here never counts again this session. This list
    // lives only inside the session and is deleted when the session ends;
    // summaries keep just the count and top tags.
    videos: {},
    comics: {}, // comic sites, same idea as videos
    comicCount: 0,
    termCounts: {},
  };
}

async function startSession() {
  await load();
  if (!state.session) state.session = newSession(Date.now());
  await save(true);
  updateBadge();
}

async function endSession(reason) {
  await load();
  const s = state.session;
  if (!s) return null;
  state.session = null;
  let summary = null;
  if (s.seconds >= 1) {
    const endedAt = Date.now();
    summary = {
      id: String(endedAt),
      endedAt,
      reason,
      seconds: s.seconds,
      xp: s.xp,
      videoCount: s.videoCount,
      comicCount: s.comicCount || 0,
      top: GB.topTerms(s.termCounts, 3),
      text: GB.buildSummary(s),
    };
    if (
      adv &&
      (Object.keys(adv.videos || {}).length || Object.keys(adv.comics || {}).length) &&
      state.profile.advancedStats
    ) {
      summary.advanced = await storeAdvanced(summary, s);
    }
    state.summaries.unshift(summary);
    state.summaries = state.summaries.slice(0, 10);
    await pruneAdvanced(new Set(state.summaries.filter((x) => x.advanced).map((x) => x.id)));
  }
  adv = null;
  await chrome.storage.local.remove("advLive");
  await save(true);
  updateBadge();
  return summary;
}

// Move the live advanced data into "adv:<id>". Returns the small part that
// goes in the summary itself: the top 3 videos with their replay windows.
async function storeAdvanced(summary, s) {
  const videos = Object.entries(adv.videos).map(([key, v]) => {
    const terms = s.videos[key] || [];
    const { _lastSec, ...rest } = v;
    return Object.assign(rest, { key, terms, replay: GB.mostReplayedWindow(v.plays) });
  });
  const comics = Object.entries(adv.comics || {}).map(([key, c]) =>
    Object.assign({}, c, { key, terms: (s.comics && s.comics[key]) || [] })
  );
  comics.sort((a, b) => b.seconds - a.seconds);
  const byKey = Object.fromEntries(videos.map((v) => [v.key, v]));
  const all = Object.fromEntries([...videos, ...comics].map((x) => [x.key, x]));
  const record = {
    id: summary.id,
    startedAt: s.startedAt,
    endedAt: summary.endedAt,
    seconds: s.seconds,
    xp: s.xp,
    videoCount: s.videoCount,
    comicCount: s.comicCount || 0,
    termCounts: s.termCounts,
    videos: videos.sort((a, b) => b.seconds - a.seconds),
    comics,
    tags: GB.tagStats(all), // tags from videos and comics together
  };
  await chrome.storage.local.set({ [ADV_PREFIX + summary.id]: record });
  const top = comics[0];
  return {
    top: GB.topVideos(byKey, 3).map((v) => ({
      title: v.title,
      url: v.url,
      host: v.host,
      seconds: v.seconds,
      replay: v.replay,
    })),
    topComic: top ? { title: top.title, url: top.url, host: top.host, seconds: top.seconds } : null,
  };
}

function ensureAdv() {
  if (!adv) adv = { startedAt: state.session.startedAt, videos: {}, comics: {} };
  if (!adv.comics) adv.comics = {};
  return adv;
}

// Advanced stats for one counted second on a comic page: time, how far down
// the page the user got, first/last seen.
function recordComic(msg, tab, key, title, seconds) {
  ensureAdv();
  let c = adv.comics[key];
  if (!c) {
    const url = msg.url || tab.url;
    let host = "";
    try {
      host = new URL(url).hostname.replace(/^www\./, "");
    } catch (e) {}
    c = adv.comics[key] = { url, host, title: "", seconds: 0, maxDepth: 0, pages: [], firstAt: Date.now() };
  }
  if (title) c.title = String(title).replace(/\s+/g, " ").trim().slice(0, 200);
  c.seconds += seconds;
  c.lastAt = Date.now();
  if (typeof msg.scrollDepth === "number") c.maxDepth = Math.max(c.maxDepth, Math.min(1, msg.scrollDepth));
  const page = msg.url || tab.url;
  if (page && !c.pages.includes(page) && c.pages.length < 200) c.pages.push(page);
  saveAdv();
}

// Advanced stats for one counted second of a video.
function recordAdvanced(msg, tab, key, title, seconds) {
  ensureAdv();
  let v = adv.videos[key];
  if (!v) {
    const url = msg.url || tab.url;
    let host = "";
    try {
      host = new URL(url).hostname.replace(/^www\./, "");
    } catch (e) {}
    v = adv.videos[key] = { url, host, title: "", seconds: 0, duration: null, firstAt: Date.now(), plays: {}, runs: [] };
  }
  if (title) v.title = String(title).replace(/\s+/g, " ").trim().slice(0, 200);
  v.seconds += seconds;
  v.lastAt = Date.now();
  const p = msg.position;
  if (p) {
    if (p.duration) v.duration = p.duration;
    GB.recordPlay(v, p.from, p.to);
  }
  saveAdv();
}

function recordShot(msg) {
  if (!adv || !state.profile.advancedStats) return;
  const v = adv.videos[msg.videoKey];
  if (!v) return;
  if (msg.blocked) v.shotBlocked = true;
  else if (typeof msg.data === "string" && msg.data.startsWith("data:image/") && msg.data.length < 400000) {
    v.shot = msg.data;
    v.shotAt = Date.now();
  }
  saveAdv();
}

// A video joins the count (and its tags the tally) on its first counted second.
function addVideo(s, videoKey, title, tags) {
  if (!Array.isArray(s.videos[videoKey])) {
    s.videos[videoKey] = [];
    s.videoCount++;
  }
  addTerms(s, s.videos, videoKey, title, tags);
}

// Same for comics, counted separately from videos. Like s.videos, s.comics
// lives only inside the session and is deleted when it ends.
function addComic(s, comicKey, title, tags) {
  if (!s.comics) s.comics = {};
  if (!Array.isArray(s.comics[comicKey])) {
    s.comics[comicKey] = [];
    s.comicCount = (s.comicCount || 0) + 1;
  }
  addTerms(s, s.comics, comicKey, title, tags);
}

// `bucket` is s.videos or s.comics: key -> [terms already counted].
function addTerms(s, bucket, key, title, tags) {
  if (title == null && tags == null) return;
  const counted = new Set(bucket[key]);
  for (const t of GB.termsForVideo(tags, title)) {
    if (counted.has(t)) continue; // each term once per video/comic
    counted.add(t);
    s.termCounts[t] = (s.termCounts[t] || 0) + 1;
  }
  bucket[key] = Array.from(counted);
}

// "Displayed" = the selected tab of a window that is not minimized. Window
// focus is NOT required, so time keeps counting while the GBuddy popup (or
// another app) has focus. The content script also requires the page to be
// visible, which Chrome turns off when the window is fully covered.
async function isDisplayed(tab) {
  if (!tab || !tab.active) return false;
  try {
    const win = await chrome.windows.get(tab.windowId);
    return win.state !== "minimized";
  } catch (e) {
    return false;
  }
}

async function handleTick(msg, sender) {
  await load();
  const s = state.session;
  if (!s) return { counted: false, why: "no session" };
  const tab = sender.tab;
  if (!(await isDisplayed(tab))) return { counted: false, why: "tab not displayed" };

  // Re-check the page in the background for URL-based rules, and never count
  // a video from an ad frame, whatever the content script says.
  if (sender.frameId !== 0 && sender.url) {
    const adReason = GB.frameAdReason(sender.url, tab.url, await loadRules());
    if (adReason) {
      tabAd.set(tab.id, { at: Date.now(), reason: adReason });
      return { counted: false, why: "ad: " + adReason };
    }
  }
  const c = await classifyTab(tab.url, true);
  if (c.kind === "none") return { counted: false, why: c.rule };

  // Wall-clock credit: never more than 1 s per real second, across all tabs.
  const now = Date.now();
  const credit = Math.min(1, Math.max(0, (now - (state.lastCreditAt || 0)) / 1000));
  if (credit <= 0) return { counted: false, why: "already credited" };
  state.lastCreditAt = now;

  const today = GB.dayKey(now);
  const day = state.days[today] || (state.days[today] = { seconds: 0, xp: 0 });
  const streakDay = GB.streakDayFor(state.days, today);
  const isComic = c.kind === "comic";
  // Comic sites earn their rate (0.5) times whatever the streak/event bonus gives.
  const mult = GB.combinedMultiplier(streakDay, GB.eventMultiplierFor(tab.url, rules, today), isComic ? c.multiplier : 1);
  const got = GB.creditXp(credit, day.seconds, mult);

  day.seconds += got.seconds;
  day.xp += got.xp;
  state.profile.xp += got.xp;
  s.seconds += got.seconds;
  s.xp += got.xp;
  s.lastPlaybackAt = now;

  const meta = tabMeta.get(tab.id) || {};
  const isTopFrame = sender.frameId === 0;
  const videoKey = msg.videoKey || "tab" + tab.id;
  const title = isTopFrame ? msg.title : meta.title;
  if (isComic) {
    addComic(s, videoKey, title, msg.tags);
    if (state.profile.advancedStats) recordComic(msg, tab, videoKey, title, got.seconds || credit);
  } else {
    addVideo(s, videoKey, title, isTopFrame ? msg.tags : meta.tags);
    if (state.profile.advancedStats) recordAdvanced(msg, tab, videoKey, title, got.seconds || credit);
  }
  tabMatch.set(tab.id, msg.match || c.rule);

  save();
  updateBadge(true);
  return { counted: true, credit: got.seconds };
}

// ---------- badge ----------

let badgeTimer = null;
function updateBadge(counting) {
  const on = !!(state && state.session);
  chrome.action.setBadgeText({ text: on ? "ON" : "" });
  chrome.action.setBadgeBackgroundColor({ color: counting ? "#16a34a" : "#7c3aed" });
  clearTimeout(badgeTimer);
  if (counting) badgeTimer = setTimeout(() => updateBadge(false), 2500);
}

// ---------- popup view ----------

async function popupState() {
  await load();
  await loadRules();
  const now = Date.now();
  const today = GB.dayKey(now);
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  let page = null;
  if (tab && tab.url) {
    const c = await classifyTab(tab.url, true);
    let host = "";
    try {
      host = new URL(tab.url).hostname;
    } catch (e) {}
    page = {
      host,
      pageKey: GB.normalizePageKey(tab.url),
      kind: c.kind,
      rule: c.rule,
      multiplier: c.multiplier,
      activitySeconds: c.activitySeconds,
      lastMatch: tabMatch.get(tab.id) || null,
      // An ad skipped in the last 6 s on this tab.
      adSkip: (() => {
        const a = tabAd.get(tab.id);
        return a && Date.now() - a.at < 6000 ? a.reason : null;
      })(),
      pageOverride: state.overrides.pages[GB.normalizePageKey(tab.url)],
      siteOverride: state.overrides.sites[host],
    };
  }
  const s = state.session;
  return {
    profile: state.profile,
    progress: GB.levelProgress(state.profile.xp),
    today: state.days[today] || { seconds: 0, xp: 0 },
    streak: GB.currentStreak(state.days, today),
    multiplier: GB.combinedMultiplier(GB.streakDayFor(state.days, today), 1),
    session: s && {
      startedAt: s.startedAt,
      lastPlaybackAt: s.lastPlaybackAt,
      seconds: s.seconds,
      xp: s.xp,
      videoCount: s.videoCount,
      comicCount: s.comicCount || 0,
      top: GB.topTerms(s.termCounts, 5),
    },
    page,
    summaries: state.summaries,
    rulesVersion: rules.version,
  };
}

async function setOverride({ scope, key, value }) {
  await load();
  const bucket = scope === "site" ? state.overrides.sites : state.overrides.pages;
  if (value === null) delete bucket[key];
  else bucket[key] = !!value;
  await save(true);
}

// ---------- messages ----------

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const run = async () => {
    switch (msg.type) {
      case "classify":
        return classifyTab(sender.tab ? sender.tab.url : sender.url, msg.isTop, msg.isTop ? null : sender.url);
      case "adSeen":
        if (sender.tab) tabAd.set(sender.tab.id, { at: Date.now(), reason: String(msg.reason || "ad") });
        return true;
      case "pageMeta":
        if (sender.tab) tabMeta.set(sender.tab.id, { title: msg.title, tags: msg.tags });
        return true;
      case "tick":
        return handleTick(msg, sender);
      case "shot":
        await load();
        recordShot(msg);
        return true;
      case "setAdvanced":
        await load();
        // Turning on requires the disclaimer to have been accepted in the popup.
        if (msg.on && msg.accepted !== true) return { error: "Advanced stats disclaimer not accepted" };
        state.profile.advancedStats = !!msg.on;
        if (msg.on) state.profile.advancedAcceptedAt = Date.now();
        // Turning it off deletes every bit of advanced data right away.
        else await deleteAllAdvanced();
        await save(true);
        return popupState();
      case "openAdvanced":
        await chrome.tabs.create({ url: chrome.runtime.getURL("advanced/advanced.html?id=" + encodeURIComponent(msg.id)) });
        return true;
      case "getState":
        return popupState();
      case "start":
        await startSession();
        return popupState();
      case "end":
        await endSession("button");
        return popupState();
      case "confirmAge":
        await load();
        state.profile.ageConfirmed = true;
        await save(true);
        return popupState();
      case "setName":
        await load();
        state.profile.displayName = String(msg.name || "").trim().slice(0, 20);
        await save(true);
        return popupState();
      case "setOverride":
        await setOverride(msg);
        return popupState();
      case "clearSummaries":
        await load();
        state.summaries = [];
        await pruneAdvanced(new Set());
        await save(true);
        return popupState();
      case "resetAll":
        adv = null;
        clearTimeout(advTimer);
        state = structuredClone(DEFAULT_STATE);
        state.profile.ageConfirmed = true;
        await chrome.storage.local.clear();
        await save(true);
        updateBadge();
        return popupState();
    }
  };
  run().then(sendResponse, (e) => sendResponse({ error: String(e) }));
  return true; // async response
});

chrome.tabs.onRemoved.addListener((tabId) => {
  tabMeta.delete(tabId);
  tabMatch.delete(tabId);
  tabAd.delete(tabId);
});
chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.url) {
    tabMeta.delete(tabId);
    tabMatch.delete(tabId);
  }
});

// Auto-end after 15 minutes with no explicit playback.
chrome.alarms.create("idle-check", { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener(async (a) => {
  if (a.name !== "idle-check") return;
  await load();
  const s = state.session;
  if (!s) return;
  const last = s.lastPlaybackAt || s.startedAt;
  if (Date.now() - last >= GB.SESSION_IDLE_MS) await endSession("idle");
});

chrome.runtime.onStartup.addListener(() => load().then(() => updateBadge()));
chrome.runtime.onInstalled.addListener(() => load().then(() => updateBadge()));
