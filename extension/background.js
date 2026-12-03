// GBuddy background worker.
// Owns local state: sessions, summaries and tags. XP is
// decided by the server: this worker counts seconds of playback/browsing,
// shows a live estimate, and sends the seconds to the server in heartbeats
// about once a minute. The server's totals then replace the estimate.
importScripts("lib/core.js");
const GB = globalThis.GB;

// The deployed API. Can be changed in Settings while Debug is on (e.g. http://127.0.0.1:8787 for a local server).
const DEFAULT_SERVER_URL = "https://gbuddy-api.gbuddy-server.workers.dev";
const HEARTBEAT_MS = 60 * 1000;

// Days split at this device's local midnight (the server uses the same time
// zone, sent with every request), so streaks and the daily cap follow the
// user's own day instead of UTC.
const localDay = (ms) => GB.dayKey(ms, GB.localOffset(ms));

const DEFAULT_STATE = {
  // namePrompt: show the "pick a display name" step once, right after the 18+ check.
  profile: { xp: 0, displayName: "", ageConfirmed: false, advancedStats: false, debug: false, namePrompt: false },
  days: {}, // "YYYY-MM-DD" (UTC) -> { seconds, xp }
  session: null,
  summaries: [], // last 10, or more if advanced stats keep more (advancedKeep; 0 = never delete)
  lastCreditAt: 0,
  // Server link. identities: server URL -> { id, secret } (one per server, so
  // switching to a test server doesn't lose the real ID).
  identities: {},
  server: {
    url: null, // null = DEFAULT_SERVER_URL
    session: null, // { id, seq, nonce } of the server-side session
    // Seconds not yet sent, keyed "video|<event domain>" / "scroll|", plus the
    // local XP estimate for them (shown until the server confirms).
    pending: { parts: {}, seconds: 0, xp: 0 },
    last: null, // the server's last answer: { xp, today, day, streak, streakDay, ... }
    lastSyncAt: 0,
    lastAttemptAt: 0,
    error: null,
  },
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
// Only the last `advancedKeep` sessions (user setting, default 10) keep advanced data.
let adv = null; // { startedAt, videos: { videoKey: {...} } }
let advTimer = null;
const ADV_PREFIX = "adv:";
// How many recent sessions keep advanced data: a choice in Settings.
// 0 = never delete automatically.
const ADV_KEEP_OPTIONS = [5, 10, 25, 50, 100, 250, 500, 1000, 0];
const ADV_KEEP_DEFAULT = 10;
function advKeep() {
  const n = state && state.profile.advancedKeep;
  if (n === 0) return Infinity;
  return ADV_KEEP_OPTIONS.includes(n) ? n : ADV_KEEP_DEFAULT;
}

// The summaries list can be long (up to every session ever, with advanced
// stats set to never delete), so it's only written when it changes, not with
// every 2-second save, and the popup gets just the newest 10 (all on request).
let summariesDirty = false;
const summariesChanged = () => (summariesDirty = true);
const POPUP_SUMMARIES = 10;

// Keep advanced data only for the newest advKeep() sessions; older summaries
// lose theirs (the summary itself stays). Deletes the stored data too.
async function applyAdvKeep() {
  const keep = advKeep();
  state.summaries.forEach((sm, i) => {
    if (i >= keep && sm.advanced) {
      delete sm.advanced;
      summariesChanged();
    }
  });
  await pruneAdvanced(new Set(state.summaries.filter((x) => x.advanced).map((x) => x.id)));
}

// ---------- storage ----------

async function load() {
  if (state) return state;
  const stored = await chrome.storage.local.get([...Object.keys(DEFAULT_STATE), "advLive"]);
  state = structuredClone(DEFAULT_STATE);
  for (const k of Object.keys(DEFAULT_STATE)) if (stored[k] !== undefined) state[k] = stored[k];
  state.profile = Object.assign({}, DEFAULT_STATE.profile, state.profile);
  state.server = Object.assign(structuredClone(DEFAULT_STATE.server), state.server);
  adv = stored.advLive || null;
  chrome.storage.local.remove("overrides"); // old hand-made corrections, no longer used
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

// Every key in storage, without reading the values: advanced stats can hold
// hundreds of MB of screenshots, which get(null) would load into memory.
// getKeys() is Chrome 130+; older browsers fall back to get(null).
async function storageKeys() {
  if (typeof chrome.storage.local.getKeys === "function") return chrome.storage.local.getKeys();
  return Object.keys(await chrome.storage.local.get(null));
}

// Delete stored advanced data for every summary not in `keepIds`.
async function pruneAdvanced(keepIds) {
  const drop = (await storageKeys()).filter((k) => k.startsWith(ADV_PREFIX) && !keepIds.has(k.slice(ADV_PREFIX.length)));
  if (drop.length) await chrome.storage.local.remove(drop);
}

async function deleteAllAdvanced() {
  adv = null;
  clearTimeout(advTimer);
  await chrome.storage.local.remove("advLive");
  for (const sm of state.summaries) delete sm.advanced;
  summariesChanged();
  await pruneAdvanced(new Set());
}

// Everything except the summaries list, which is included only when it changed.
function stateToSave() {
  const out = Object.assign({}, state);
  if (!summariesDirty) delete out.summaries;
  summariesDirty = false;
  return out;
}

function save(now) {
  if (now) {
    clearTimeout(saveTimer);
    saveTimer = null;
    return chrome.storage.local.set(stateToSave());
  }
  if (!saveTimer) {
    saveTimer = setTimeout(() => {
      saveTimer = null;
      chrome.storage.local.set(stateToSave());
    }, 2000);
  }
}

// Rules come from the server: downloaded about once an hour and saved
// ("serverRules"). A saved copy is used until a newer download replaces it,
// even when the server can't be reached. The copy built into the extension is
// only used until the server has been reached once.
const RULES_REFRESH_MS = 60 * 60 * 1000;
let rulesSource = null; // "server" | "built-in"
let rulesFetchedAt = 0;
let rulesRefreshing = null;
let rulesRetryAt = 0; // after a failed download, wait 5 minutes before trying again
let rulesError = null;

// A downloaded rules file must look like one before it replaces the current rules.
function validRules(r) {
  return !!(r && typeof r === "object" && !Array.isArray(r) && r.version != null && r.domains && typeof r.domains === "object");
}

async function loadRules() {
  if (!rules) {
    const { serverRules } = await chrome.storage.local.get("serverRules");
    if (serverRules && validRules(serverRules.rules)) {
      rules = serverRules.rules;
      rulesSource = "server";
      rulesFetchedAt = serverRules.fetchedAt || 0;
    } else {
      const res = await fetch(chrome.runtime.getURL("rules/rules.json"));
      rules = await res.json();
      rulesSource = "built-in";
      rulesFetchedAt = 0;
    }
  }
  if (Date.now() - rulesFetchedAt >= RULES_REFRESH_MS && Date.now() >= rulesRetryAt) refreshRules();
  return rules;
}

// Download the rules now. On any failure the current rules stay in use.
function refreshRules() {
  if (!rulesRefreshing) {
    rulesRefreshing = (async () => {
      await load();
      let r = null;
      let why = "the server sent something that isn't a rules file";
      try {
        const res = await fetch(serverUrl() + "/v1/rules", { cache: "no-store" });
        if (res.ok) r = await res.json();
        else why = "server error " + res.status;
      } catch (e) {
        why = "can't reach the server";
      }
      if (!validRules(r)) {
        rulesError = why;
        rulesRetryAt = Date.now() + 5 * 60 * 1000;
        return false;
      }
      rulesError = null;
      const now = Date.now();
      await chrome.storage.local.set({ serverRules: { rules: r, fetchedAt: now } });
      rules = r;
      rulesSource = "server";
      rulesFetchedAt = now;
      return true;
    })().finally(() => {
      rulesRefreshing = null;
    });
  }
  return rulesRefreshing;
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
    // A GIF/comic site player embedded in another page: never video credit,
    // the page's scroll credit covers it.
    const embed = GB.scrollEmbedKind(frameUrl, url, r);
    if (embed === "gif") {
      // GIF site player embedded in a page: its real videos count fully (if the
      // page itself counts); its GIFs are covered by the page's scroll credit.
      return {
        kind: "gifEmbed",
        rule: "GIF site embed: videos count fully, GIFs as scrolling",
        videoRule: (r.gifs && r.gifs.videoRule) || {},
        ads: r.ads || {},
        advanced: !!state.profile.advancedStats,
        tagLabels: r.tagLabels || [],
        siteTagSelectors: r.siteTagSelectors || {},
      };
    }
    if (embed) return { kind: "none", rule: embed + " embed (counts as scrolling, not video)" };
  }
  const c = GB.classifyUrl(url, r, {
    nsfwSubs: await nsfwSubMap(),
    subCheckFail: Object.fromEntries(subCheckFail),
    nsfwChannels: await nsfwChannelMap(),
    channelCheckFail: Object.fromEntries(channelCheckFail),
  });
  const out = {
    kind: c.kind,
    rule: c.rule,
    tagLabels: r.tagLabels || [],
    siteTagSelectors: r.siteTagSelectors || {},
    ads: r.ads || {},
    previews: r.previews || {},
    advanced: !!state.profile.advancedStats,
  };
  if (c.kind === "comic") {
    out.multiplier = c.multiplier;
    out.activitySeconds = c.activitySeconds;
    out.scrollKind = c.scrollKind;
    if (c.scrollKind === "gif") out.videoRule = (r.gifs && r.gifs.videoRule) || {};
  }
  if (c.scroll) {
    out.scroll = c.scroll;
    out.scrollKind = c.scrollKind;
  }
  if (c.subreddit) out.subreddit = c.subreddit;
  if (c.channelId) out.channelId = c.channelId;
  if (c.listedSite) out.listedSite = true; // a site on the rules list (hover-preview checks apply)
  if (c.checkSubreddit) {
    out.checkSubreddit = c.checkSubreddit;
    out.redditPlatform = (r.platforms && r.platforms.reddit) || {};
  }
  if (c.kind === "post") {
    if (!isTop) return { kind: "none", rule: c.rule };
    out.platformName = c.platform;
    out.platform = r.platforms[c.platform];
  }
  return out;
}

// ---------- NSFW subreddit cache ----------
// subreddit -> { over18, at }. Filled from Reddit's own over-18 flag (the
// content script reads it). Re-checked after a week. Holds only subreddit
// names and the flag; stored on this device only.
const NSFW_TTL_MS = 7 * 24 * 3600 * 1000;
let nsfwSubs = null;
const subCheckFail = new Map(); // sub -> why the last check couldn't decide (shown in the popup)

async function nsfwSubMap() {
  if (!nsfwSubs) nsfwSubs = (await chrome.storage.local.get("nsfwSubs")).nsfwSubs || {};
  const out = {};
  const now = Date.now();
  // Answers come only from the extension's own checks and last a week.
  for (const [sub, v] of Object.entries(nsfwSubs)) if (now - v.at < NSFW_TTL_MS) out[sub] = v.over18;
  return out;
}

const validSub = (sub) => /^[a-z0-9_]{2,32}$/.test(sub);

async function setSubredditNsfw(sub, over18, how) {
  await nsfwSubMap();
  sub = String(sub || "").toLowerCase();
  if (!validSub(sub) || typeof over18 !== "boolean") return;
  nsfwSubs[sub] = { over18, at: Date.now(), how: String(how || "").slice(0, 120) };
  subCheckFail.delete(sub);
  await chrome.storage.local.set({ nsfwSubs });
}

// ---------- Discord age-restricted channel cache ----------
// channel id -> { nsfw, at }, from Discord's own channel data (read in the page
// by page/discord-reader.js). Re-checked after a week, like subreddits.
let nsfwChannels = null;
const channelCheckFail = new Map(); // channel id -> why the last check couldn't decide

async function nsfwChannelMap() {
  if (!nsfwChannels) nsfwChannels = (await chrome.storage.local.get("nsfwChannels")).nsfwChannels || {};
  const out = {};
  const now = Date.now();
  for (const [id, v] of Object.entries(nsfwChannels)) if (now - v.at < NSFW_TTL_MS) out[id] = v.nsfw;
  return out;
}

async function setChannelNsfw(id, nsfw) {
  await nsfwChannelMap();
  id = String(id || "");
  if (!/^\d{5,25}$/.test(id) || typeof nsfw !== "boolean") return;
  nsfwChannels[id] = { nsfw, at: Date.now() };
  channelCheckFail.delete(id);
  await chrome.storage.local.set({ nsfwChannels });
}

// Fallback lookup from the background worker (the extension's own request to
// Reddit). Returns { over18: true|false|null, detail }.
async function lookupSubreddit(sub) {
  sub = String(sub || "").toLowerCase();
  if (!validSub(sub)) return { over18: null, detail: "bad name" };
  try {
    const res = await fetch("https://www.reddit.com/r/" + sub + "/about.json", { credentials: "include" });
    return await GB.readAboutResponse(res);
  } catch (e) {
    return { over18: null, detail: "request failed" };
  }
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
  syncServer(); // opens the server-side session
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
    state.summaries = state.summaries.slice(0, Math.max(10, advKeep()));
    summariesChanged();
    await applyAdvKeep();
  }
  adv = null;
  await chrome.storage.local.remove("advLive");
  await save(true);
  updateBadge();
  syncServer(); // sends what's left, then closes the server-side session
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
  // "Top comic" is the comic read longest (GIF sites and subreddits excluded).
  const top = comics.find((c) => (c.kind || "comic") === "comic");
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
function recordComic(msg, tab, key, title, seconds, kind) {
  ensureAdv();
  let c = adv.comics[key];
  if (!c) {
    const url = msg.url || tab.url;
    let host = "";
    try {
      host = new URL(url).hostname.replace(/^www\./, "");
    } catch (e) {}
    c = adv.comics[key] = { url, host, kind: kind || "comic", title: "", seconds: 0, maxDepth: 0, pages: [], firstAt: Date.now() };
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

// Debug panel data: the last credited second, and per tab the last reason a
// tick from that tab was refused. Memory only, never stored.
let lastEarn = null;
const tabSkip = new Map(); // tabId -> { at, why }

async function handleTick(msg, sender) {
  const res = await creditTick(msg, sender);
  if (sender.tab && res && !res.counted) tabSkip.set(sender.tab.id, { at: Date.now(), why: res.why });
  return res;
}

async function creditTick(msg, sender) {
  await load();
  const s = state.session;
  if (!s) return { counted: false, why: "no session" };
  const tab = sender.tab;
  if (!(await isDisplayed(tab))) return { counted: false, why: "tab not displayed" };

  // Re-check the page in the background for URL-based rules, and never count
  // a video from an ad frame, whatever the content script says.
  let gifEmbed = false;
  if (sender.frameId !== 0 && sender.url) {
    const adReason = GB.frameAdReason(sender.url, tab.url, await loadRules());
    if (adReason) {
      tabAd.set(tab.id, { at: Date.now(), reason: adReason });
      return { counted: false, why: "ad: " + adReason };
    }
    const embed = GB.scrollEmbedKind(sender.url, tab.url, rules);
    // A GIF site embed only sends its real videos (full rate) or a playing GIF
    // (GIF rate); anything else from an embed is refused.
    if (embed && !(embed === "gif" && (msg.gifVideo === true || msg.gifPlaying === true))) {
      return { counted: false, why: "embed counts as scrolling" };
    }
    if (embed) gifEmbed = true;
  }
  const c = await classifyTab(tab.url, true);
  if (c.kind === "none") return { counted: false, why: c.rule };
  const onGifSite = c.kind === "comic" && c.scrollKind === "gif";
  // A real video on a GIF site (or in its embedded player) earns the full video rate.
  const gifVideo = msg.gifVideo === true && (gifEmbed || onGifSite);
  // A GIF playing on a GIF site (or in its embedded player, on a page that
  // counts) earns the GIF rate with no scroll/input needed.
  const gifPlaying = !gifVideo && msg.gifPlaying === true && (gifEmbed || onGifSite);
  // Scroll credit only where the page allows it (comic/GIF sites, NSFW subreddits).
  const isScroll = !gifVideo && (gifPlaying || c.kind === "comic" || (msg.scroll === true && !!c.scroll));
  if (msg.scroll === true && !isScroll) return { counted: false, why: "scrolling doesn't count here" };
  const scrollKind = gifPlaying ? "gif" : isScroll ? c.scrollKind || "comic" : null;
  const scrollRate = isScroll
    ? (c.scroll ? c.scroll.multiplier : c.multiplier) || (rules.comics && rules.comics.multiplier) || 0.5
    : 1;

  // Wall-clock credit: never more than 1 s per real second, across all tabs.
  const now = Date.now();
  const credit = Math.min(1, Math.max(0, (now - (state.lastCreditAt || 0)) / 1000));
  if (credit <= 0) return { counted: false, why: "already credited" };
  state.lastCreditAt = now;

  const today = localDay(now);
  const day = state.days[today] || (state.days[today] = { seconds: 0, xp: 0 });
  // The server's streak once it has answered today; the local one before that.
  const srvLast = state.server.last;
  const streakDay = srvLast && srvLast.day === today ? srvLast.streakDay : GB.streakDayFor(state.days, today);
  // Scroll credit (comic/GIF sites, scrolling a NSFW subreddit) earns its rate
  // (0.5) times whatever the streak/event bonus gives. Videos earn the full rate.
  const event = GB.eventFor(tab.url, rules, today);
  const eventMult = event ? Math.max(1, event.multiplier || 1) : 1;
  const mult = GB.combinedMultiplier(streakDay, eventMult, scrollRate);
  const capped = day.seconds >= GB.DAILY_BASE_CAP_SECONDS;
  const got = GB.creditXp(credit, day.seconds, mult);

  // For the Debug panel: exactly how this second was valued.
  lastEarn = {
    at: now,
    tabId: tab.id,
    mode: gifVideo
      ? "GIF-site video"
      : gifPlaying
      ? "GIF playing" + (gifEmbed ? " (embedded)" : "")
      : isScroll
      ? ({ reddit: "subreddit", site: "site", gif: "GIF site", comic: "comic", x: "X adult post", bluesky: "Bluesky labeled post", tumblr: "Tumblr labeled post", discord: "Discord channel" }[scrollKind] ||
          scrollKind) + " browsing"
      : "video",
    streakDay,
    streakMult: GB.STREAK_MULTIPLIERS[Math.min(7, Math.max(1, streakDay))],
    eventMult,
    siteRate: scrollRate,
    mult,
    xpPerSec: capped ? 0 : mult / GB.SECONDS_PER_XP,
    capped,
    match: msg.match || c.rule,
  };

  day.seconds += got.seconds;
  day.xp += got.xp;
  state.profile.xp += got.xp;
  s.seconds += got.seconds;
  s.xp += got.xp;
  s.lastPlaybackAt = now; // any counted second (video or browsing) keeps the session alive

  // Queue the raw second for the server, which applies its own caps and rates.
  const pend = state.server.pending;
  // Events are named by their id from the rules file, never by site: the
  // server only learns that an event bonus applies, not where you watched.
  const pkey = (isScroll ? "scroll" : "video") + "|" + (event && event.id ? event.id : "");
  pend.parts[pkey] = (pend.parts[pkey] || 0) + credit;
  pend.seconds += got.seconds;
  pend.xp += got.xp;
  if (now - state.server.lastAttemptAt >= HEARTBEAT_MS) syncServer();

  const meta = tabMeta.get(tab.id) || {};
  const isTopFrame = sender.frameId === 0;
  const videoKey = msg.videoKey || "tab" + tab.id;
  // Embedded GIF-site players know their own clip's title and tags; other
  // frames use the page's.
  const ownMeta = isTopFrame || gifEmbed;
  const title = ownMeta ? msg.title : meta.title;
  if (isScroll) {
    // Only comics count toward the 📖 comic count; GIF sites and subreddits
    // earn time and XP (and show in advanced stats) without an item count.
    if (scrollKind === "comic") addComic(s, videoKey, title, msg.tags);
    else addTerms(s, s.comics || (s.comics = {}), videoKey, scrollKind === "reddit" ? null : title, msg.tags);
    if (state.profile.advancedStats) recordComic(msg, tab, videoKey, title, got.seconds || credit, scrollKind);
  } else {
    addVideo(s, videoKey, title, ownMeta ? msg.tags : meta.tags);
    if (state.profile.advancedStats) recordAdvanced(msg, tab, videoKey, title, got.seconds || credit);
  }
  tabMatch.set(tab.id, msg.match || c.rule);

  save();
  updateBadge(true);
  return { counted: true, credit: got.seconds };
}

// ---------- server ----------

function serverUrl() {
  return (state.server.url || DEFAULT_SERVER_URL).replace(/\/+$/, "");
}

function identity() {
  return state.identities[serverUrl()] || null;
}

function recoveryCode(ident) {
  return "GB1-" + ident.id + "-" + ident.secret;
}

function parseRecoveryCode(code) {
  const m = /^GB1-(\d{10})-([A-Za-z0-9_-]{20,100})$/.exec(String(code || "").trim());
  return m ? { id: m[1], secret: m[2] } : null;
}

// One API call. Never throws: { status, data, error } (status 0 = unreachable).
async function api(method, path, body, ident) {
  if (ident === undefined) ident = identity();
  const headers = {};
  if (ident) headers.authorization = "Bearer " + ident.id + "." + ident.secret;
  headers["x-gbuddy-tz"] = String(GB.localOffset());
  if (body !== undefined) headers["content-type"] = "application/json";
  let res;
  try {
    res = await fetch(serverUrl() + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
    });
  } catch (e) {
    return { status: 0, data: null, error: "Can't reach the server" };
  }
  let data = null;
  try {
    data = await res.json();
  } catch (e) {}
  return { status: res.status, data, error: res.ok ? null : (data && data.message) || "Server error " + res.status };
}

// Take the server's numbers as the truth, plus whatever is still waiting to be sent.
function applyServer(d) {
  if (!d || typeof d.xp !== "number" || !d.today) return;
  const pend = state.server.pending;
  state.server.last = {
    xp: d.xp,
    level: d.level,
    today: d.today,
    day: d.day,
    streak: d.streak,
    streakDay: d.streakDay,
    displayName: d.displayName || "",
    nameChangeAllowedAt: d.nameChangeAllowedAt || 0,
    hidden: !!d.hidden,
    flagged: !!d.flagged,
    league: d.league || 0,
    leagueMoved: d.leagueMoved || 0,
    at: Date.now(),
  };
  state.profile.xp = d.xp + pend.xp;
  state.profile.displayName = d.displayName || "";
  state.days[d.day] = { seconds: d.today.seconds + pend.seconds, xp: d.today.xp + pend.xp };
}

// The server doesn't know this ID (deleted, or a test server was wiped):
// forget it; a new one is made on the next sync.
function lostIdentity() {
  delete state.identities[serverUrl()];
  state.server.session = null;
  state.server.last = null;
  state.server.error = "The server didn't recognise this ID, so a new one will be made.";
}

// One registration at a time: a name saved right after the 18+ check would
// otherwise race the sync that is already getting an ID, and make two.
let registering = null;
function ensureIdentity() {
  if (identity()) return Promise.resolve(identity());
  if (!state.profile.ageConfirmed) return Promise.resolve(null);
  if (!registering) registering = registerIdentity().finally(() => (registering = null));
  return registering;
}

async function registerIdentity() {
  const url = serverUrl();
  const r = await api("POST", "/v1/register", undefined, null);
  if (r.status !== 201 || !r.data || !r.data.id) {
    state.server.error = r.error || "Couldn't get an ID";
    return null;
  }
  state.identities[url] = { id: r.data.id, secret: r.data.secret, createdAt: Date.now() };
  state.server.error = null;
  await save(true);
  return state.identities[url];
}

function pendingEmpty() {
  return !Object.values(state.server.pending.parts).some((v) => v > 0);
}

function pendingSeconds() {
  return Object.values(state.server.pending.parts).reduce((a, b) => a + b, 0);
}

// One sync at a time. Sends pending seconds (opening a server session first
// if needed), or closes the server session once the local one has ended.
let syncing = null;
let retryTimer = null;
function syncServer() {
  if (!syncing) {
    syncing = doSync()
      .catch((e) => {
        state.server.error = String(e);
      })
      .finally(() => {
        syncing = null;
        save();
      });
  }
  return syncing;
}

async function closeServerSession() {
  const srv = state.server;
  if (srv.session) await api("POST", "/v1/session/end", { session: srv.session.id });
  srv.session = null;
}

async function doSync() {
  await load();
  const srv = state.server;
  srv.lastAttemptAt = Date.now();
  const ident = await ensureIdentity();
  if (!ident) return;
  const hasWork = !pendingEmpty();
  if (!state.session && !hasWork) return closeServerSession();

  if (!srv.session) {
    const r = await api("POST", "/v1/session/start", {});
    if (r.status === 401) return lostIdentity();
    if (r.status !== 200) {
      srv.error = r.error;
      return;
    }
    srv.session = { id: r.data.session, seq: r.data.seq, nonce: r.data.nonce };
    srv.error = null;
  }
  if (!hasWork) return;

  // Snapshot what's sent; anything counted while the request is out stays pending.
  const sent = Object.assign({}, srv.pending.parts);
  const sentXp = srv.pending.xp;
  const sentSeconds = srv.pending.seconds;
  const parts = Object.entries(sent)
    .filter(([, s]) => s > 0)
    .map(([k, s]) => {
      const [kind, event] = k.split("|");
      return { kind, eventId: event || undefined, seconds: Math.round(s * 1000) / 1000 };
    });
  const r = await api("POST", "/v1/heartbeat", {
    session: srv.session.id,
    seq: srv.session.seq + 1,
    nonce: srv.session.nonce,
    parts,
  });
  if (r.status === 200) {
    // Sent seconds are done with, even if the server credited fewer (its caps win).
    for (const [k, v] of Object.entries(sent)) {
      const left = (srv.pending.parts[k] || 0) - v;
      if (left > 1e-6) srv.pending.parts[k] = left;
      else delete srv.pending.parts[k];
    }
    srv.pending.xp = Math.max(0, srv.pending.xp - sentXp);
    srv.pending.seconds = Math.max(0, srv.pending.seconds - sentSeconds);
    srv.session.seq = r.data.seq;
    srv.session.nonce = r.data.nonce;
    srv.lastSyncAt = Date.now();
    srv.error = null;
    applyServer(r.data);
    if (!state.session && pendingEmpty()) await closeServerSession();
    return;
  }
  if (r.status === 429 && r.data && r.data.retryIn) {
    // Too soon after the last heartbeat (e.g. the session just ended): retry shortly.
    clearTimeout(retryTimer);
    retryTimer = setTimeout(syncServer, (r.data.retryIn + 1) * 1000);
    return;
  }
  if (r.status === 409) {
    // Replaced by a newer session, or out of step: open a new one next time.
    // The pending seconds are kept and sent with it.
    srv.session = null;
    return;
  }
  if (r.status === 401) return lostIdentity();
  srv.error = r.error;
}

// Both leaderboards and your ranks: one request, reused for a minute however
// often the popup asks (the server allows 3 automatic requests per ID a minute).
let lbCache = null; // { at, key, data }
let lbLoading = null;
async function leaderboardData(fresh) {
  const ident = identity();
  const key = serverUrl() + "|" + (ident ? ident.id : "");
  if (lbCache && lbCache.key !== key) lbCache = null; // another ID or server
  if (lbCache && Date.now() - lbCache.at < 60000 && !fresh) return lbCache;
  if (!lbLoading) {
    lbLoading = api("GET", "/v1/leaderboards")
      .then((r) => {
        if (r.status === 200) lbCache = { at: Date.now(), key, data: r.data };
        // Over the limit or offline: keep showing the last boards if there are any.
        else if (!lbCache) return { error: r.status === 429 ? "The server is busy. Trying again in a minute." : r.error };
        else lbCache.at = Date.now(); // wait a minute before asking again
        return lbCache;
      })
      .finally(() => {
        lbLoading = null;
      });
  }
  return lbLoading;
}

// Refresh the server totals when the popup is open and nothing was heard for
// a minute. Not while a server session is open: its heartbeats bring them.
let refreshing = false;
let lastRefreshTry = 0;
async function refreshFromServer() {
  if (refreshing || syncing) return;
  const last = state.server.last;
  if (state.server.session && last) return;
  if ((last && Date.now() - last.at < 60000) || Date.now() - lastRefreshTry < 15000) return;
  lastRefreshTry = Date.now();
  if (!identity()) {
    syncServer(); // registers
    return;
  }
  refreshing = true;
  try {
    const r = await api("GET", "/v1/me");
    if (r.status === 200) {
      applyServer(r.data);
      state.server.error = null;
      save();
    } else if (r.status === 401) lostIdentity();
    else if (r.status === 429) lastRefreshTry = Date.now() + 45000; // over the limit: wait a minute, quietly
    else state.server.error = r.error;
  } finally {
    refreshing = false;
  }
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
  refreshFromServer();
  const now = Date.now();
  const today = localDay(now);
  // Streak from the server once it has answered today; the local one before that.
  const srvLast = state.server.last;
  const srvToday = srvLast && srvLast.day === today;
  const ident = identity();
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
      multiplier: c.scroll ? c.scroll.multiplier : c.multiplier,
      activitySeconds: c.scroll ? c.scroll.activitySeconds : c.activitySeconds,
      scrollKind: c.scrollKind || null,
      subreddit: c.subreddit || null,
      // Sites where the site itself decides what's adult (X, Bluesky, Tumblr,
      // Reddit, Discord): the rules file's disclaimer explaining what GBuddy looks for.
      disclaimer: (() => {
        for (const p of Object.values((rules && rules.platforms) || {})) {
          if (p && p.disclaimer && (p.hosts || []).some((h) => GB.hostMatches(host, h))) return p.disclaimer;
        }
        return null;
      })(),
      lastMatch: tabMatch.get(tab.id) || null,
      // An ad or hover preview skipped in the last 6 s on this tab.
      adSkip: (() => {
        const a = tabAd.get(tab.id);
        return a && Date.now() - a.at < 6000 ? a.reason : null;
      })(),
      skipKind: (() => {
        const a = tabAd.get(tab.id);
        return a && Date.now() - a.at < 6000 ? a.kind : null;
      })(),
    };
  }
  const s = state.session;
  // Debug panel: what this second is worth right now. "Earning" means a second
  // was credited in the last 2.5 s (ticks come about once a second).
  let debug = null;
  if (state.profile.debug) {
    const now = Date.now();
    const skip = tab && tabSkip.get(tab.id);
    const dayNow = state.days[today] || { seconds: 0 };
    debug = {
      session: !!s,
      earning: lastEarn && now - lastEarn.at < 2500 ? lastEarn : null,
      earningHere: !!(lastEarn && tab && lastEarn.tabId === tab.id),
      lastEarn,
      skip: skip && now - skip.at < 3000 ? skip.why : null,
      capLeft: Math.max(0, GB.DAILY_BASE_CAP_SECONDS - dayNow.seconds),
      secondsPerXp: GB.SECONDS_PER_XP,
    };
  }
  return {
    debug,
    profile: state.profile,
    progress: GB.levelProgress(state.profile.xp),
    today: state.days[today] || { seconds: 0, xp: 0 },
    streak: srvToday ? srvLast.streak : GB.currentStreak(state.days, today),
    multiplier: GB.combinedMultiplier(srvToday ? srvLast.streakDay : GB.streakDayFor(state.days, today), 1),
    account: {
      url: serverUrl(),
      customUrl: !!state.server.url,
      id: ident ? ident.id : null,
      connected: !!(ident && srvLast && !state.server.error),
      error: state.server.error,
      lastSyncAt: state.server.lastSyncAt,
      lastHeardAt: srvLast ? srvLast.at : 0,
      pendingSeconds: pendingSeconds(),
      nameChangeAllowedAt: srvLast ? srvLast.nameChangeAllowedAt : 0,
      hidden: !!(srvLast && srvLast.hidden),
      flagged: !!(srvLast && srvLast.flagged),
      league: srvLast ? srvLast.league || 0 : 0,
    },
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
    summaries: state.summaries.slice(0, POPUP_SUMMARIES), // the rest: "allSummaries"
    summaryCount: state.summaries.length,
    advancedCount: state.summaries.filter((x) => x.advanced).length,
    rulesVersion: rules.version,
    rules: { version: rules.version, source: rulesSource, fetchedAt: rulesFetchedAt, error: rulesError },
  };
}

// ---------- messages ----------

// What content scripts (running inside web pages) may ask for. Everything
// else (recovery code, restore, reset, server address, settings) only comes
// from the extension's own pages: the popup and the Advanced stats page.
const CONTENT_MESSAGES = new Set([
  "classify", "subredditNsfw", "discordChannelNsfw", "discordCheckFailed", "subredditLookup",
  "subredditCheckFailed", "adSeen", "pageMeta", "tick", "shot",
]);
function fromExtensionPage(sender) {
  if (sender.tab && !String(sender.tab.url || "").startsWith(chrome.runtime.getURL(""))) return false;
  return !sender.url || sender.url.startsWith(chrome.runtime.getURL(""));
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== "object" || (!CONTENT_MESSAGES.has(msg.type) && !fromExtensionPage(sender))) {
    sendResponse({ error: "Not allowed from a web page." });
    return false;
  }
  const run = async () => {
    switch (msg.type) {
      case "classify":
        return classifyTab(sender.tab ? sender.tab.url : sender.url, msg.isTop, msg.isTop ? null : sender.url);
      case "subredditNsfw":
        await setSubredditNsfw(msg.sub, msg.over18, msg.how);
        return true;
      case "discordChannelNsfw":
        await setChannelNsfw(msg.channelId, msg.nsfw);
        return true;
      case "discordCheckFailed": {
        const id = String(msg.channelId || "");
        if (/^\d{5,25}$/.test(id)) channelCheckFail.set(id, String(msg.detail || "unknown").slice(0, 200));
        return true;
      }
      case "subredditLookup":
        return lookupSubreddit(msg.sub);
      case "subredditCheckFailed": {
        const sub = String(msg.sub || "").toLowerCase();
        if (validSub(sub)) subCheckFail.set(sub, String(msg.detail || "unknown").slice(0, 200));
        return true;
      }
      case "adSeen":
        if (sender.tab) {
          tabAd.set(sender.tab.id, { at: Date.now(), reason: String(msg.reason || "ad"), kind: msg.kind === "preview" ? "preview" : "ad" });
        }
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
      case "setAdvancedKeep": {
        // How many recent sessions keep advanced data. Lowering it deletes the extra ones now.
        await load();
        if (!ADV_KEEP_OPTIONS.includes(msg.n)) return { error: "Not an option" };
        state.profile.advancedKeep = msg.n;
        await applyAdvKeep();
        await save(true);
        return popupState();
      }
      case "allSummaries":
        await load();
        return { summaries: state.summaries };
      case "advancedUsage": {
        // Space used on this device by advanced stats (screenshots and details).
        await load();
        const keys = (await storageKeys()).filter((k) => k.startsWith(ADV_PREFIX) || k === "advLive");
        const bytes = keys.length ? await chrome.storage.local.getBytesInUse(keys) : 0;
        return { bytes, sessions: keys.filter((k) => k !== "advLive").length };
      }
      case "setDebug":
        await load();
        state.profile.debug = !!msg.on;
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
        state.profile.namePrompt = true; // next: pick a name or stay Anonymous
        await save(true);
        syncServer(); // gets an ID
        return popupState();
      case "dismissNamePrompt":
        await load();
        state.profile.namePrompt = false;
        await save(true);
        return popupState();
      case "setName": {
        // Names live on the server, which checks them and the rename cooldown.
        await load();
        if (!(await ensureIdentity())) {
          return Object.assign(await popupState(), { nameError: state.server.error || "Not connected to the server." });
        }
        const r = await api("POST", "/v1/name", { name: String(msg.name || "") });
        if (r.status === 401) lostIdentity();
        if (r.status !== 200) return Object.assign(await popupState(), { nameError: r.error });
        applyServer(r.data);
        state.profile.namePrompt = false;
        await save(true);
        return Object.assign(await popupState(), { nameOk: true });
      }
      case "leaderboard": {
        // One board (top 10) plus your own place on it.
        await load();
        const board = ["level", "time", "time7d", "time24h", "streak", "streakBest", "sessionBest", "sessionWeek", "season"].includes(msg.board) ? msg.board : "level";
        const lb = await leaderboardData(msg.fresh);
        if (lb.error) return { error: lb.error };
        const me = lb.data.me;
        if (board === "season") {
          // This week's season: your league's top 10 and your place in it.
          const season = lb.data.season;
          if (!season) return { error: "The server doesn't have seasons yet." };
          const mine = me && me.season;
          const league = mine ? mine.league : 0;
          return {
            board,
            season: { id: season.id, startsAt: season.startsAt, endsAt: season.endsAt },
            league,
            rows: season.leagues[league] || [],
            updatedAt: lb.data.updatedAt,
            me: mine ? Object.assign({ hidden: me.hidden, flagged: me.flagged }, mine) : null,
            medal: (me && me.medal) || 0,
            dev: !!(me && me.dev),
            othersLive: me && typeof me.othersLive === "number" ? me.othersLive : null,
          };
        }
        return {
          board,
          rows: lb.data.boards[board] || [],
          updatedAt: lb.data.updatedAt,
          me: me && me[board] ? Object.assign({ hidden: me.hidden, flagged: me.flagged }, me[board]) : me ? { hidden: me.hidden, flagged: me.flagged, rank: 0, of: 0 } : null,
          season: me && me.season ? { league: me.season.league, rank: me.season.rank, moved: me.season.moved } : null,
          medal: (me && me.medal) || 0, // your best top-3 placing on a medal board (0 = none)
          dev: !!(me && me.dev), // a GBuddy developer: purple name tag
          // Other people in a live session right now (not you). null = unknown (not signed in, older server).
          othersLive: me && typeof me.othersLive === "number" ? me.othersLive : null,
        };
      }
      case "setHidden": {
        await load();
        if (!(await ensureIdentity())) return Object.assign(await popupState(), { hiddenError: state.server.error || "Not connected to the server." });
        const r = await api("POST", "/v1/hidden", { hidden: !!msg.hidden });
        if (r.status !== 200) return Object.assign(await popupState(), { hiddenError: r.error });
        applyServer(r.data);
        lbCache = null; // your row moves
        await save(true);
        return popupState();
      }
      case "refreshRules":
        await loadRules();
        await refreshRules();
        return popupState();
      case "getRecoveryCode": {
        await load();
        const ident = await ensureIdentity();
        return ident ? { code: recoveryCode(ident) } : { error: state.server.error || "Not connected to the server." };
      }
      case "restore": {
        // Switch this install to an existing ID from its recovery code.
        await load();
        const ident = parseRecoveryCode(msg.code);
        if (!ident) return Object.assign(await popupState(), { restoreError: "That doesn't look like a GBuddy recovery code." });
        const r = await api("GET", "/v1/me", undefined, ident);
        if (r.status !== 200) {
          return Object.assign(await popupState(), {
            restoreError: r.status === 401 ? "The server doesn't know that code." : r.error,
          });
        }
        await closeServerSession();
        state.identities[serverUrl()] = Object.assign(ident, { createdAt: Date.now(), restored: true });
        state.server.pending = { parts: {}, seconds: 0, xp: 0 };
        state.server.error = null;
        applyServer(r.data);
        await save(true);
        if (state.session) syncServer();
        return Object.assign(await popupState(), { restoreOk: true });
      }
      case "setServerUrl": {
        // Debug only: point the extension at another server (e.g. a local test one).
        await load();
        const raw = String(msg.url || "").trim();
        if (raw && !/^https?:\/\/[^\s/]+(\/[^\s]*)?$/i.test(raw)) {
          return Object.assign(await popupState(), { serverError: "Enter a full http:// or https:// address." });
        }
        await closeServerSession();
        state.server.url = raw && raw.replace(/\/+$/, "") !== DEFAULT_SERVER_URL ? raw.replace(/\/+$/, "") : null;
        state.server.last = null;
        state.server.error = null;
        state.server.pending = { parts: {}, seconds: 0, xp: 0 };
        await save(true);
        lastRefreshTry = 0;
        syncServer();
        return popupState();
      }
      case "clearSummaries":
        await load();
        state.summaries = [];
        summariesChanged();
        await pruneAdvanced(new Set());
        await save(true);
        return popupState();
      case "resetAll":
        // Also deletes this ID's data on the server; a new ID is made afterwards.
        await load();
        if (identity()) {
          const r = await api("POST", "/v1/delete", {});
          if (r.status !== 200 && r.status !== 401 && !msg.force) {
            return Object.assign(await popupState(), {
              resetError: "Couldn't delete your server data (" + r.error + "). Nothing was reset.",
            });
          }
        }
        const keepUrl = state.server.url;
        adv = null;
        clearTimeout(advTimer);
        state = structuredClone(DEFAULT_STATE);
        summariesChanged();
        state.profile.ageConfirmed = true;
        state.server.url = keepUrl;
        await chrome.storage.local.clear();
        // The rules aren't personal data: keep the downloaded copy.
        if (rulesSource === "server") await chrome.storage.local.set({ serverRules: { rules, fetchedAt: rulesFetchedAt } });
        await save(true);
        updateBadge();
        lastRefreshTry = 0;
        syncServer(); // new ID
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

// Auto-end after 15 minutes with nothing counted: no video and no browsing
// activity. lastPlaybackAt is updated by every counted second of either kind.
chrome.alarms.create("idle-check", { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener(async (a) => {
  if (a.name !== "idle-check") return;
  await load();
  // Also a fallback for heartbeats: sends anything still waiting, and closes
  // a server session left open after the local one ended.
  if (!pendingEmpty() || (state.server.session && !state.session)) syncServer();
  const s = state.session;
  if (!s) return;
  const last = s.lastPlaybackAt || s.startedAt;
  if (Date.now() - last >= GB.SESSION_IDLE_MS) await endSession("idle");
});

// Rules: fresh download about once an hour, and when the browser starts.
chrome.alarms.create("rules-refresh", { periodInMinutes: 60 });
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === "rules-refresh") loadRules().then(() => refreshRules());
});

chrome.runtime.onStartup.addListener(() => load().then(() => updateBadge()).then(() => loadRules()));
chrome.runtime.onInstalled.addListener(() => load().then(() => updateBadge()).then(() => loadRules()));
