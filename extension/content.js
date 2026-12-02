// GBuddy content script. Runs in every frame of every http(s) page.
// It only observes: which videos are really playing, and (in the top frame)
// the page's title, tags and post text. Ticks go to the background worker,
// which decides whether anything is credited. Nothing here leaves the device.
(function () {
  "use strict";
  if (window.__gbuddyLoaded) return;
  window.__gbuddyLoaded = true;

  const GB = globalThis.GB;
  const isTop = window === window.top;
  const lastTimes = new WeakMap(); // video -> last currentTime seen
  let config = null; // classification from background for this page
  let configUrl = null;
  let configAt = 0;
  let metaSentFor = null;

  function send(msg) {
    try {
      return chrome.runtime.sendMessage(msg).catch(() => null);
    } catch (e) {
      // Extension was reloaded; this old script is orphaned.
      clearInterval(timer);
      return Promise.resolve(null);
    }
  }

  async function refreshConfig() {
    configUrl = location.href;
    configAt = Date.now();
    config = await send({ type: "classify", isTop });
  }

  // A video is "really playing" if it is not paused/ended/buffering and its
  // position moved since the last check. Returns { from, to } (video seconds)
  // or null.
  function advancing(v) {
    const prev = lastTimes.get(v);
    const now = v.currentTime;
    lastTimes.set(v, now);
    if (v.paused || v.ended || v.readyState < 3) return null;
    if (prev === undefined || now === prev) return null;
    return { from: prev, to: now };
  }

  // Tell the popup an ad was skipped (at most every 2 s).
  let lastAdReport = 0;
  function reportAd(reason) {
    if (Date.now() - lastAdReport < 2000) return;
    lastAdReport = Date.now();
    send({ type: "adSeen", reason });
  }

  // ---------- Comic sites: scroll activity ----------
  // Time on a comic site counts only while the user has scrolled within the
  // last `activitySeconds` (30 s). Opening a page counts as activity, so the
  // first 30 s of a new page count before the first scroll.
  let lastScrollAt = Date.now();
  let scrollDepth = 0; // 0..1, how far down the page (or its main scroller)
  window.addEventListener(
    "scroll",
    (e) => {
      lastScrollAt = Date.now();
      const el = e.target === document || e.target === window ? document.scrollingElement : e.target;
      if (el && el.scrollHeight > el.clientHeight) {
        scrollDepth = Math.min(1, (el.scrollTop + el.clientHeight) / el.scrollHeight);
      }
    },
    { capture: true, passive: true }
  );

  function comicTick() {
    if (!isTop) return; // the page itself is the comic; ignore frames
    if (Date.now() - lastScrollAt > (config.activitySeconds || 30) * 1000) return;
    send({
      type: "tick",
      videoKey: GB.comicKeyFor(location.href),
      title: pageTitle(),
      tags: pageTags(),
      url: location.href,
      scrollDepth,
      match: config.rule,
    });
  }

  // ---------- Screenshots (advanced stats only) ----------
  // Every 5 s we grab a small frame from the counted video and keep the last
  // few. We then send the frame closest to 10 s old, so whatever is stored
  // when the video is closed or switched is from about 10 s before that.
  // Sites that serve video from another domain block frame reading; then we
  // report "blocked" once and the report shows the GoonBuddy placeholder.
  const SHOT_EVERY_MS = 5000;
  const SHOT_TARGET_AGE_MS = 10000;
  const shotBuffers = new Map(); // videoKey -> [{ at, data }]
  const shotBlocked = new Set(); // videoKeys whose frames can't be read
  let lastShotAt = 0;
  let shotCanvas = null;

  function grabFrame(v) {
    const w = 320;
    const h = Math.round((w * (v.videoHeight || 180)) / (v.videoWidth || 320));
    if (!v.videoWidth || !h) return null;
    shotCanvas = shotCanvas || document.createElement("canvas");
    shotCanvas.width = w;
    shotCanvas.height = h;
    const ctx = shotCanvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(v, 0, 0, w, h);
    // Throws SecurityError on cross-origin video.
    const px = ctx.getImageData(0, 0, w, h).data;
    // Skip near-black frames (fades, DRM-protected video).
    let bright = 0;
    for (let i = 0; i < px.length; i += 4 * 97) bright += px[i] + px[i + 1] + px[i + 2];
    if (bright / (px.length / (4 * 97)) < 24) return null;
    return shotCanvas.toDataURL("image/jpeg", 0.72);
  }

  function maybeShot(v, videoKey) {
    if (!config || !config.advanced || shotBlocked.has(videoKey)) return;
    const now = Date.now();
    if (now - lastShotAt < SHOT_EVERY_MS) return;
    lastShotAt = now;
    let data = null;
    try {
      data = grabFrame(v);
    } catch (e) {
      shotBlocked.add(videoKey);
      send({ type: "shot", videoKey, blocked: true });
      return;
    }
    if (!data) return;
    const buf = shotBuffers.get(videoKey) || [];
    buf.push({ at: now, data });
    while (buf.length > 4) buf.shift();
    shotBuffers.set(videoKey, buf);
    // Pick the frame whose age is closest to 10 s.
    let best = buf[0];
    for (const f of buf) {
      if (Math.abs(now - f.at - SHOT_TARGET_AGE_MS) < Math.abs(now - best.at - SHOT_TARGET_AGE_MS)) best = f;
    }
    if (best.sent) return;
    for (const f of buf) f.sent = false;
    best.sent = true;
    send({ type: "shot", videoKey, data: best.data });
  }

  function textOf(el) {
    return el ? (el.innerText || el.textContent || "").trim() : "";
  }

  function metaContent(sel) {
    const el = document.querySelector(sel);
    return el ? el.getAttribute("content") || "" : "";
  }

  function pageTitle() {
    return metaContent("meta[property='og:title']") || document.title || "";
  }

  // Tags for the current video. Sources, in order:
  //  1. video:tag meta tags (set by the site for this exact video)
  //  2. a per-site selector from the rules file, if one exists for this host
  //  3. links after a "Tags" / "Categories" label in the page body
  // The page-wide <meta name="keywords"> is NOT used: on most sites it is the
  // same generic site keyword list on every page.
  // Cached for 5 s per URL, since tags often load a little after the video.
  let tagCache = { url: null, at: 0, tags: [] };
  function pageTags() {
    if (tagCache.url === location.href && Date.now() - tagCache.at < 5000) return tagCache.tags;
    const tags = new Set();
    for (const el of document.querySelectorAll("meta[property='video:tag'], meta[property='og:video:tag']")) {
      const c = el.getAttribute("content");
      if (c) tags.add(c.trim());
    }
    const siteSel = siteTagSelector();
    if (siteSel) {
      for (const el of document.querySelectorAll(siteSel)) {
        const t = textOf(el);
        if (t && t.length <= 40) tags.add(t);
      }
    } else {
      for (const t of GB.extractLabeledTags(document, config && config.tagLabels)) tags.add(t);
    }
    tagCache = { url: location.href, at: Date.now(), tags: Array.from(tags).slice(0, 40) };
    return tagCache.tags;
  }

  function siteTagSelector() {
    const map = (config && config.siteTagSelectors) || {};
    for (const host of Object.keys(map)) {
      if (!host.startsWith("_") && GB.hostMatches(location.hostname, host)) return map[host];
    }
    return null;
  }

  // Post-based platforms (X, Bluesky, ...): find the post around the video.
  function postFor(video, p) {
    const post = p.postSelector ? video.closest(p.postSelector) : null;
    if (!post) return null;
    const textEl = p.textSelector ? post.querySelector(p.textSelector) : null;
    const text = textOf(textEl || post);
    const link = post.querySelector("a[href*='/status/'], a[href*='/post/']");
    const key = location.hostname + ":" + (link ? link.getAttribute("href") : text.slice(0, 120));
    const hashtags = (text.match(/#[\p{L}\p{N}_]+/gu) || []).map((t) => t.slice(1));
    return { text, key, hashtags, url: link ? link.href : location.href };
  }

  function tick() {
    if (document.visibilityState !== "visible") return;
    // Re-check on navigation, and every 5 s so popup corrections apply quickly.
    if (location.href !== configUrl) {
      lastScrollAt = Date.now(); // a new page counts as activity
      scrollDepth = 0;
      refreshConfig();
      return;
    }
    if (Date.now() - configAt > 5000) refreshConfig(); // applies from next tick
    if (!config) return;

    // Check every video each second so each one's last position stays fresh.
    const playing = [];
    for (const v of document.querySelectorAll("video")) {
      const pos = advancing(v);
      if (pos) playing.push({ v, pos });
    }

    // This whole frame is an ad (ad network or unrelated site): never counts.
    if (config.adFrame) {
      if (playing.length) reportAd(config.adReason);
      return;
    }
    if (config.kind === "none") return;
    if (config.kind === "comic") return comicTick();

    for (const { v, pos } of playing) {
      // Ads never count: skip this video, keep looking for real content.
      const adReason = GB.videoAdReason(v, location.href, { ads: config.ads });
      if (adReason) {
        reportAd(adReason);
        continue;
      }
      // Playback position, used only when advanced stats are on.
      const position = config.advanced
        ? { from: pos.from, to: pos.to, duration: Number.isFinite(v.duration) ? v.duration : null }
        : null;

      if (config.kind === "explicit") {
        if (isTop && metaSentFor !== location.href) {
          // Re-send once a few seconds in, since tags often load late.
          metaSentFor = location.href;
          setTimeout(() => send({ type: "pageMeta", title: pageTitle(), tags: pageTags() }), 3000);
        }
        const videoKey = GB.videoKeyFor(location.href, v.currentSrc || v.src, v.duration);
        send({
          type: "tick",
          videoKey,
          title: isTop ? pageTitle() : null,
          tags: isTop ? pageTags() : null,
          url: isTop ? location.href : null, // iframes: background uses the tab's URL
          position,
          match: config.rule,
        });
        maybeShot(v, videoKey);
        return; // at most one tick per frame per second
      }

      if (config.kind === "post" && config.platform) {
        const post = postFor(v, config.platform);
        if (!post) continue;
        const hit = GB.matchPostText(post.text, config.platform);
        if (!hit) continue;
        send({
          type: "tick",
          videoKey: post.key,
          title: post.text.replace(/#[\p{L}\p{N}_]+/gu, " "),
          tags: post.hashtags,
          url: post.url,
          position,
          match: config.platformName + ": matched " + hit,
        });
        maybeShot(v, post.key);
        return;
      }
    }
  }

  refreshConfig();
  const timer = setInterval(tick, 1000);
})();
