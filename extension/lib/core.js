// GBuddy shared logic. Classic script: loaded by the background worker
// (importScripts), the content script and the popup, and by test/tests.html.
// Everything here is pure (no chrome.* calls) so it can be tested directly.
(function (root) {
  "use strict";

  // ---------- XP and levels (placeholder numbers from the plan) ----------

  const SECONDS_PER_XP = 10;           // 1 XP per 10 s of verified watch time
  const DAILY_BASE_CAP_SECONDS = 86400; // 24 h of base XP per UTC day
  const STREAK_MIN_SECONDS = 600;       // 10 min makes a day count for the streak
  // Index = streak day (1..7). Day 7 and beyond pay 2x.
  const STREAK_MULTIPLIERS = [1, 1, 1.1, 1.2, 1.4, 1.6, 1.8, 2];
  const SESSION_IDLE_MS = 15 * 60 * 1000;

  function levelForXp(xp) {
    return Math.floor(Math.sqrt(Math.max(0, xp) / 50)) + 1;
  }

  function xpForLevel(level) {
    return 50 * Math.pow(Math.max(1, level) - 1, 2);
  }

  function levelProgress(xp) {
    const level = levelForXp(xp);
    const floor = xpForLevel(level);
    const next = xpForLevel(level + 1);
    return { level, floor, next, fraction: (xp - floor) / (next - floor) };
  }

  // UTC date key, days split at UTC midnight.
  function dayKey(ms) {
    return new Date(ms).toISOString().slice(0, 10);
  }

  function prevDayKey(key) {
    const d = new Date(key + "T00:00:00Z");
    d.setUTCDate(d.getUTCDate() - 1);
    return d.toISOString().slice(0, 10);
  }

  // Streak day for `today`: consecutive qualifying days ending yesterday, + 1.
  // `days` maps dayKey -> { seconds }.
  function streakDayFor(days, today) {
    let n = 1;
    let k = prevDayKey(today);
    while (n < 7 && days[k] && days[k].seconds >= STREAK_MIN_SECONDS) {
      n++;
      k = prevDayKey(k);
    }
    return n;
  }

  // Streak length to display: counts today too if it already qualifies.
  function currentStreak(days, today) {
    let n = 0;
    let k = today;
    if (!(days[k] && days[k].seconds >= STREAK_MIN_SECONDS)) k = prevDayKey(k);
    while (days[k] && days[k].seconds >= STREAK_MIN_SECONDS) {
      n++;
      k = prevDayKey(k);
    }
    return n;
  }

  // Bonuses add: 2x streak + 2x event = 3x.
  // A content-type rate (comic sites: 0.5) then multiplies the result:
  // 2x streak on a comic site = 1x.
  function combinedMultiplier(streakDay, eventMultiplier, siteRate) {
    const s = STREAK_MULTIPLIERS[Math.min(7, Math.max(1, streakDay))];
    const e = eventMultiplier || 1;
    return (1 + (s - 1) + (e - 1)) * (siteRate || 1);
  }

  // XP earned for `credit` seconds, given how many base seconds the day
  // already has. Returns { seconds, xp } actually credited (capped).
  function creditXp(credit, daySecondsBefore, multiplier) {
    const room = Math.max(0, DAILY_BASE_CAP_SECONDS - daySecondsBefore);
    const seconds = Math.min(credit, room);
    return { seconds, xp: (seconds / SECONDS_PER_XP) * multiplier };
  }

  // ---------- Detection rules ----------

  function hostMatches(host, domain) {
    host = host.toLowerCase();
    domain = domain.toLowerCase();
    return host === domain || host.endsWith("." + domain);
  }

  function normalizePageKey(url) {
    try {
      const u = new URL(url);
      return u.hostname.toLowerCase() + u.pathname.replace(/\/+$/, "");
    } catch (e) {
      return url;
    }
  }

  // `domains` may be a flat array or groups like { tube: [...], cams: [...] }.
  // Keys starting with "_" are notes and are skipped.
  function flattenDomains(domains) {
    if (!domains) return [];
    if (Array.isArray(domains)) return domains;
    const out = [];
    for (const [k, v] of Object.entries(domains)) {
      if (!k.startsWith("_") && Array.isArray(v)) out.push(...v);
    }
    return out;
  }

  // Identity of one video, so the session can count distinct videos.
  // Keeps the query string (YouTube ?v=, Pornhub ?viewkey= ...), drops the #hash,
  // and adds the media source and duration so a player that swaps to a new
  // video on the same page gets a new key. blob: sources change on every load,
  // so for those only the duration is used.
  // Query parameters that never change which video a page shows.
  const NOISE_PARAMS = /^(utm_.*|t|start|time_continue|ref|ref_src|source|si|feature|pkey|from|src|fbclid|gclid|list|index|pp|ab_channel|autoplay|ts)$/i;

  // Same video, same string: lowercase host without www./m., no #hash,
  // tracking/timestamp params removed, remaining params sorted.
  function canonicalPageUrl(href) {
    let u;
    try {
      u = new URL(href);
    } catch (e) {
      return String(href).split("#")[0];
    }
    const host = u.hostname.toLowerCase().replace(/^(www|m)\./, "");
    const params = Array.from(u.searchParams.entries())
      .filter(([k]) => !NOISE_PARAMS.test(k))
      .sort((a, b) => (a[0] + "=" + a[1]).localeCompare(b[0] + "=" + b[1]));
    const qs = params.map(([k, v]) => encodeURIComponent(k) + "=" + encodeURIComponent(v)).join("&");
    return host + u.pathname.replace(/\/+$/, "") + (qs ? "?" + qs : "");
  }

  // The video's position on the page is deliberately not part of the key, so
  // the same video still matches if the layout shifts between visits.
  function videoKeyFor(href, src, duration) {
    const page = canonicalPageUrl(href);
    src = src && !src.startsWith("blob:") ? src.split(/[?#]/)[0] : "";
    const dur = Number.isFinite(duration) ? String(Math.round(duration)) : duration ? "live" : "?";
    return page + "|" + src + "|" + dur;
  }

  // Identity of one comic. Like a video page, but page-number parts are
  // dropped so every page of the same comic is one comic:
  // ".../comics/title/3", "?page=3", "?p=3" -> ".../comics/title".
  function comicKeyFor(href) {
    let u;
    try {
      u = new URL(href);
    } catch (e) {
      return String(href);
    }
    for (const p of ["page", "p", "pg"]) u.searchParams.delete(p);
    u.pathname = u.pathname.replace(/\/+$/, "").replace(/\/(page\/)?\d{1,4}$/i, "");
    return "comic:" + canonicalPageUrl(u.href);
  }

  // Classify a page from its URL alone.
  // Returns { kind: "explicit" | "post" | "comic" | "none", rule, platform? }
  //  - explicit: every playing video on the page counts
  //  - post: a platform whose videos count per post (content script decides)
  //  - comic: comic site; time counts (at a reduced rate) while the user scrolls
  //  - none: never counts
  // `overrides` = { pages: {pageKey: bool}, sites: {host: bool} }
  function classifyUrl(url, rules, overrides) {
    let u;
    try {
      u = new URL(url);
    } catch (e) {
      return { kind: "none", rule: "invalid URL" };
    }
    if (!/^https?:$/.test(u.protocol)) return { kind: "none", rule: "not a web page" };
    const host = u.hostname.toLowerCase();
    overrides = overrides || {};

    const pageKey = normalizePageKey(url);
    const pageOv = overrides.pages && overrides.pages[pageKey];
    if (pageOv === true) return { kind: "explicit", rule: "you marked this page explicit" };
    if (pageOv === false) return { kind: "none", rule: "you marked this page not explicit" };
    const siteOv = overrides.sites && overrides.sites[host];
    if (siteOv === true) return { kind: "explicit", rule: "you marked this site explicit" };
    if (siteOv === false) return { kind: "none", rule: "you marked this site not explicit" };

    const comics = rules.comics || {};
    for (const d of comics.domains || []) {
      if (hostMatches(host, d)) {
        return {
          kind: "comic",
          rule: "comic site " + d,
          multiplier: comics.multiplier || 0.5,
          activitySeconds: comics.activitySeconds || 30,
        };
      }
    }

    for (const d of flattenDomains(rules.domains)) {
      if (hostMatches(host, d)) return { kind: "explicit", rule: "listed domain " + d };
    }

    const platforms = rules.platforms || {};
    for (const name of Object.keys(platforms)) {
      if (name.startsWith("_")) continue;
      const p = platforms[name];
      if (!(p.hosts || []).some((h) => hostMatches(host, h))) continue;
      if (p.match === "subreddit") {
        const m = u.pathname.match(/^\/r\/([^/]+)/i);
        if (!m) return { kind: "none", rule: name + ": not inside a subreddit" };
        const sub = m[1].toLowerCase();
        const listed = (p.subreddits || []).map((s) => s.toLowerCase().replace(/^r\//, ""));
        if (listed.includes(sub)) return { kind: "explicit", rule: name + ": listed r/" + sub };
        return { kind: "none", rule: name + ": r/" + sub + " not listed" };
      }
      if (p.match === "post") {
        return { kind: "post", rule: name + ": post tags", platform: name };
      }
    }
    return { kind: "none", rule: "not on the list" };
  }

  // Match a post's text against a platform's tags and keywords.
  // One listed match is enough. Returns the matched term or null.
  function matchPostText(text, platform) {
    if (!text) return null;
    const lower = text.toLowerCase();
    const hashtags = new Set((lower.match(/#[\p{L}\p{N}_]+/gu) || []).map((t) => t.slice(1)));
    for (const tag of platform.tags || []) {
      const t = tag.toLowerCase().replace(/^#/, "");
      if (hashtags.has(t)) return "#" + t;
    }
    for (const kw of platform.keywords || []) {
      const k = kw.toLowerCase();
      const re = new RegExp("(^|[^\\p{L}\\p{N}_])" + escapeRe(k) + "($|[^\\p{L}\\p{N}_])", "u");
      if (re.test(lower)) return k;
    }
    return null;
  }

  function escapeRe(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function eventMultiplierFor(url, rules, today) {
    let host;
    try {
      host = new URL(url).hostname;
    } catch (e) {
      return 1;
    }
    let best = 1;
    for (const ev of rules.events || []) {
      if (!ev.domain) continue;
      if (ev.date === today && hostMatches(host, ev.domain)) best = Math.max(best, ev.multiplier || 1);
    }
    return best;
  }

  // ---------- Tags and keywords ----------

  const STOPWORDS = new Set(
    ("the and for with you your are was were this that from have has had not but all any can her his him she " +
      "they them their our out who what when where why how its into onto over under more most very just get got " +
      "gets one two new big video videos clip clips full free watch hd 4k 1080p 720p min mins minute minutes " +
      "part porn xxx sex com www http https amp")
      .split(" ")
  );

  // Lowercase, strip punctuation, drop filler and very short words.
  function cleanKeywords(title) {
    if (!title) return [];
    const words = title
      .toLowerCase()
      .replace(/https?:\/\/\S+/g, " ")
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length >= 3 && !STOPWORDS.has(w) && !/^\d+$/.test(w));
    return Array.from(new Set(words));
  }

  function cleanTag(tag) {
    const t = String(tag).toLowerCase().replace(/^#/, "").replace(/\s+/g, " ").trim();
    return t.length >= 2 && t.length <= 40 ? t : null;
  }

  // Combine tags + title keywords into one deduped list of terms for a video.
  function termsForVideo(tags, title) {
    const set = new Set();
    for (const t of tags || []) {
      const c = cleanTag(t);
      if (c) set.add(c);
    }
    for (const k of cleanKeywords(title)) set.add(k);
    return Array.from(set);
  }

  // ---------- Ads: never count them ----------

  // "example.co.uk" style approximation of a host's site (registrable domain).
  function siteOf(host) {
    const parts = String(host || "").toLowerCase().replace(/\.$/, "").split(".");
    if (parts.length <= 2) return parts.join(".");
    const sld = parts[parts.length - 2];
    const tld = parts[parts.length - 1];
    const n = tld.length === 2 && /^(co|com|net|org|ac|gov|ne|or)$/.test(sld) ? 3 : 2;
    return parts.slice(-n).join(".");
  }

  function hostOf(url) {
    try {
      return new URL(url).hostname.toLowerCase();
    } catch (e) {
      return "";
    }
  }

  function isAdHost(host, adRules) {
    return !!host && ((adRules && adRules.hosts) || []).some((d) => hostMatches(host, d));
  }

  // Should a video inside a frame (iframe) count? Frames are the usual way ad
  // videos get onto a page, so a frame only counts when it is on the same site
  // as the page, is a listed adult site itself, or is an allowed player host.
  // Returns null if OK, or the reason it is treated as an ad.
  function frameAdReason(frameUrl, pageUrl, rules) {
    const fh = hostOf(frameUrl);
    const ph = hostOf(pageUrl);
    if (!fh || !/^https?:/.test(frameUrl)) return null; // about:blank etc. inherit the page
    const ads = rules.ads || {};
    if (isAdHost(fh, ads)) return "ad network frame (" + fh + ")";
    if (siteOf(fh) === siteOf(ph)) return null;
    if ((ads.embedHosts || []).some((d) => hostMatches(fh, d))) return null;
    if (flattenDomains(rules.domains).some((d) => hostMatches(fh, d))) return null;
    return "video in a frame from another site (" + fh + ")";
  }

  // Splits class names / ids into words: "vjs-ad-playing" -> vjs, ad, playing;
  // "mgp_adRollPlaying" -> mgp, ad, roll, playing.
  function nameWords(s) {
    return String(s || "")
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(Boolean);
  }
  const AD_WORDS = new Set(["ad", "ads", "advert", "adverts", "advertisement", "advertising", "preroll", "midroll", "postroll", "vast", "sponsor", "sponsored"]);
  function hasAdName(el) {
    if (!el || el.nodeType !== 1) return false;
    const cls = typeof el.className === "string" ? el.className : el.getAttribute && el.getAttribute("class");
    const words = nameWords(cls).concat(nameWords(el.id));
    for (let i = 0; i < words.length; i++) {
      if (AD_WORDS.has(words[i])) return true;
      if (words[i] === "pre" && words[i + 1] === "roll") return true;
    }
    return false;
  }

  // Text that only shows while a video ad is playing in a player.
  const AD_TEXT_RE =
    /\bskip\s+ad(s)?\b|\bskip\s+in\s+\d|\bskip\s*(›|»|>>)|\bad\s+\d+\s*(of|\/)\s*\d+\b|\byour video will (play|start|begin|resume)\b|\bvideo will (play|start|begin) after\b|\bad ends in\b|\bad\s*[·•|:]\s*\d+:\d\d|\bafter (this|the) ad\b/i;

  // The player box around a video: climb while the parent isn't much bigger
  // than the video itself (max 6 levels).
  function playerBox(video) {
    let el = video;
    const vr = video.getBoundingClientRect ? video.getBoundingClientRect() : { width: 0, height: 0 };
    const va = vr.width * vr.height;
    for (let i = 0; i < 6; i++) {
      const p = el.parentElement;
      if (!p || p === p.ownerDocument.body) break;
      const pr = p.getBoundingClientRect();
      if (va > 0 && pr.width * pr.height > va * 2.25) break;
      el = p;
    }
    return el;
  }

  // Is this playing <video> an ad? Returns the reason, or null if it's content.
  function videoAdReason(video, pageUrl, rules) {
    const ads = (rules && rules.ads) || {};
    const src = video.currentSrc || video.src || "";
    if (src && !src.startsWith("blob:") && isAdHost(hostOf(src), ads)) return "video file from an ad network";

    // Wrapped in a link to another site: a clickable ad.
    const link = video.closest("a[href]");
    if (link) {
      const lh = hostOf(link.href);
      if (lh && siteOf(lh) !== siteOf(hostOf(pageUrl))) return "video is a link to another site";
    }

    // The video or its player is marked as an ad ("vjs-ad-playing", "jw-flag-ads" ...).
    const box = playerBox(video);
    for (let el = video; el; el = el.parentElement) {
      if (hasAdName(el)) return "player is in ad mode";
      if (el === box) break;
    }

    // Ad-only text visible in the player ("Skip ad", "Ad 1 of 2", "Your video will play after the ad").
    const text = (box.innerText || box.textContent || "").slice(0, 3000);
    if (AD_TEXT_RE.test(text)) return "player shows an ad label";
    return null;
  }

  // ---------- Reading tags from a page (DOM) ----------

  const DEFAULT_TAG_LABELS = ["tags", "tag", "categories", "category"];
  // Link texts that are controls, not tags.
  const JUNK_TAG_RE =
    /^[+\s]*(\d+|more|\d+ more|show more|show less|show all|see all|view all|less|suggest|suggest tags?|add|add tags?|edit|edit tags?|\.\.\.|…)?\s*$/i;
  // Labels inside these are site menus/footers, not the video's tags.
  const SKIP_AREAS = "footer, nav, header, aside, [role='navigation'], [role='contentinfo'], [role='banner']";

  // Collect tag links that follow a "Tags" / "Categories" label.
  // A label is a plain-text element whose whole text is one of `labels`
  // (optionally with a colon). From the label we climb up to 3 parents until
  // we find links after it, and take those. Labels that are links themselves
  // (menu items like "Categories") or sit in a header/footer/nav are skipped.
  function extractLabeledTags(doc, labels, max) {
    labels = labels && labels.length ? labels : DEFAULT_TAG_LABELS;
    max = max || 40;
    const re = new RegExp("^(" + labels.map(escapeRe).join("|") + ")\\s*:?$", "i");
    const body = doc.body;
    if (!body) return [];
    const tags = [];
    const seenLabels = new Set();
    const walker = doc.createTreeWalker(body, 4 /* NodeFilter.SHOW_TEXT */);
    let node;
    while ((node = walker.nextNode())) {
      const text = node.nodeValue.trim();
      if (!text || text.length > 15 || !re.test(text)) continue;
      const label = node.parentElement;
      if (!label || seenLabels.has(label)) continue;
      seenLabels.add(label);
      if (label.closest("a, button, script, style, select, option")) continue;
      if (label.closest(SKIP_AREAS)) continue;

      let box = label.parentElement;
      let links = [];
      for (let up = 0; box && up < 3; up++, box = box.parentElement) {
        links = Array.from(box.querySelectorAll("a")).filter(
          (a) => !label.contains(a) && label.compareDocumentPosition(a) & 4 /* FOLLOWING */
        );
        if (links.length) break;
      }
      if (!links.length || links.length > 60) continue; // nothing, or too broad to trust
      for (const a of links) {
        const t = (a.textContent || "").replace(/\s+/g, " ").trim();
        if (t.length < 2 || t.length > 40 || JUNK_TAG_RE.test(t)) continue;
        tags.push(t);
        if (tags.length >= max) return Array.from(new Set(tags));
      }
    }
    return Array.from(new Set(tags));
  }

  function topTerms(counts, n) {
    return Object.entries(counts || {})
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, n)
      .map(([term, count]) => ({ term, count }));
  }

  // ---------- Session summary ----------

  const TIERS = [
    { maxMin: 15, label: "💨 Speedrun" },
    { maxMin: 60, label: "🏃 Solid effort" },
    { maxMin: 120, label: "🏋️ Endurance mode" },
    { maxMin: Infinity, label: "🧗 Marathon" },
  ];

  function tierFor(seconds) {
    const min = seconds / 60;
    return TIERS.find((t) => min < t.maxMin).label;
  }

  function formatDuration(seconds) {
    seconds = Math.round(seconds);
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    if (h > 0) return h + " h " + m + " min";
    if (m > 0) return m + " min";
    return seconds + " s";
  }

  // ---------- Advanced stats (opt-in) ----------
  // Per video we keep `plays`: { second-of-video: times played }, and `runs`:
  // the stretches played, in the order they were watched.

  // Mark the stretch [from, to) of the video as played once more.
  // Big jumps (seeks) or backwards moves only mark where playback is now.
  function recordPlay(v, from, to) {
    if (!v.plays) v.plays = {};
    if (!v.runs) v.runs = [];
    const span = to - from;
    if (!(span > 0 && span <= 5)) from = to;
    const a = Math.floor(from);
    const b = Math.max(a + 1, Math.floor(to));
    // Seconds already credited by the previous tick (shared boundary) are skipped.
    const start = v._lastSec === a ? a + 1 : a;
    for (let s = start; s < b; s++) v.plays[s] = (v.plays[s] || 0) + 1;
    if (b > start) v._lastSec = b - 1;
    const last = v.runs[v.runs.length - 1];
    if (last && Math.abs(last.to - from) <= 1.5) last.to = Math.max(last.to, to);
    else if (v.runs.length < 500) v.runs.push({ from, to: Math.max(to, from) });
  }

  // The 15 s window played the most extra times. Score = sum of (plays - 1).
  // Returns { from, to, count } or null when nothing was replayed.
  function mostReplayedWindow(plays, windowSec) {
    windowSec = windowSec || 15;
    const secs = Object.keys(plays || {}).map(Number);
    if (!secs.length) return null;
    const lo = Math.min(...secs);
    const hi = Math.max(...secs);
    const extra = (s) => Math.max(0, (plays[s] || 0) - 1);
    let best = null;
    let score = 0;
    for (let s = lo; s < lo + windowSec; s++) score += extra(s);
    for (let start = lo; start <= Math.max(lo, hi - windowSec + 1); start++) {
      if (start > lo) score += extra(start + windowSec - 1) - extra(start - 1);
      if (score > 0 && (!best || score > best.score)) best = { start, score };
    }
    if (!best) return null;
    // Start the window where the replaying starts, not up to 14 s earlier.
    // Dropping a not-replayed second from the front never lowers the score.
    while (extra(best.start) === 0 && best.start < hi) best.start++;
    let count = 0;
    for (let s = best.start; s < best.start + windowSec; s++) count = Math.max(count, plays[s] || 0);
    return { from: best.start, to: best.start + windowSec, count };
  }

  // Contiguous stretches with the same play count: [{ from, to, count }].
  function playSegments(plays) {
    const secs = Object.keys(plays || {}).map(Number).sort((a, b) => a - b);
    const out = [];
    for (const s of secs) {
      const c = plays[s];
      const last = out[out.length - 1];
      if (last && last.to === s && last.count === c) last.to = s + 1;
      else out.push({ from: s, to: s + 1, count: c });
    }
    return out;
  }

  // "4:05", "1:02:09".
  function formatClock(sec) {
    sec = Math.max(0, Math.floor(sec));
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = String(sec % 60).padStart(2, "0");
    return h ? h + ":" + String(m).padStart(2, "0") + ":" + s : m + ":" + s;
  }

  function topVideos(videos, n) {
    return Object.values(videos || {})
      .sort((a, b) => b.seconds - a.seconds)
      .slice(0, n);
  }

  // Per tag: how many videos had it and how long those videos were watched.
  function tagStats(videos) {
    const out = {};
    for (const v of Object.values(videos || {})) {
      for (const t of v.terms || []) {
        const e = out[t] || (out[t] = { term: t, videos: 0, seconds: 0 });
        e.videos++;
        e.seconds += v.seconds || 0;
      }
    }
    return Object.values(out).sort((a, b) => b.seconds - a.seconds || b.videos - a.videos || a.term.localeCompare(b.term));
  }

  // The short report's extra lines: top 3 videos, then the longest-read comic.
  function buildAdvancedReport(top, withLinks, topComic) {
    const lines = [];
    const name = (x, fallback) => {
      const t = x.title && x.title.trim() ? x.title.trim() : x.host || fallback;
      return t.length > 40 ? t.slice(0, 39) + "…" : t;
    };
    if (top && top.length) {
      lines.push("🎥 Top videos");
      top.forEach((v, i) => {
        lines.push(i + 1 + ". " + name(v, "Video") + " · " + formatShortDuration(v.seconds));
        if (v.replay) lines.push("   🔁 " + formatClock(v.replay.from) + "–" + formatClock(v.replay.to) + " ×" + v.replay.count);
        if (withLinks && v.url) lines.push("   " + v.url);
      });
    }
    if (topComic) {
      lines.push("📖 Top comic: " + name(topComic, "Comic") + " · " + formatShortDuration(topComic.seconds));
      if (withLinks && topComic.url) lines.push("   " + topComic.url);
    }
    return lines.join("\n");
  }

  // Short duration for the scoreboard line: "30s", "48m", "2h 5m".
  function formatShortDuration(seconds) {
    seconds = Math.round(seconds);
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    if (h > 0) return h + "h " + m + "m";
    if (m > 0) return m + "m";
    return seconds + "s";
  }

  // "Scoreboard" summary: a short, roughly square block of text, no border,
  // narrow enough for phones and chat apps.
  //   GoonBuddy · 🏃 Solid effort!
  //   ⏱️ 48m  🎬 6  ⭐ +2,880
  //   🏷️ tag one
  //   🏷️ tag two
  //   🏷️ tag three
  // Accepts a live session ({termCounts}) or a stored summary ({top}).
  const TAG_MAX = 24;
  function buildSummary(s) {
    const top = (s.top || topTerms(s.termCounts, 3)).slice(0, 3).map((t) => t.term || t);
    const clip = (t) => (t.length > TAG_MAX ? t.slice(0, TAG_MAX - 1) + "…" : t);
    const comics = s.comicCount || 0;
    const lines = [
      "GoonBuddy · " + tierFor(s.seconds) + "!",
      "⏱️ " + formatShortDuration(s.seconds) +
        (s.videoCount || !comics ? "  🎬 " + (s.videoCount || 0) : "") +
        (comics ? "  📖 " + comics : "") +
        "  ⭐ +" + Math.round(s.xp).toLocaleString("en-US"),
    ];
    for (const t of top) lines.push("🏷️ " + clip(t));
    return lines.join("\n");
  }

  const api = {
    SECONDS_PER_XP,
    DAILY_BASE_CAP_SECONDS,
    STREAK_MIN_SECONDS,
    STREAK_MULTIPLIERS,
    SESSION_IDLE_MS,
    levelForXp,
    xpForLevel,
    levelProgress,
    dayKey,
    prevDayKey,
    streakDayFor,
    currentStreak,
    combinedMultiplier,
    creditXp,
    hostMatches,
    flattenDomains,
    videoKeyFor,
    comicKeyFor,
    normalizePageKey,
    classifyUrl,
    matchPostText,
    eventMultiplierFor,
    cleanKeywords,
    cleanTag,
    termsForVideo,
    siteOf,
    isAdHost,
    frameAdReason,
    hasAdName,
    videoAdReason,
    extractLabeledTags,
    canonicalPageUrl,
    topTerms,
    tierFor,
    formatDuration,
    formatShortDuration,
    buildSummary,
    recordPlay,
    mostReplayedWindow,
    playSegments,
    formatClock,
    topVideos,
    tagStats,
    buildAdvancedReport,
  };

  root.GB = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
