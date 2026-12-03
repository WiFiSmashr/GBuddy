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
    if (config && typeof config.checkSubreddit === "string" && isTop) checkSubreddit(config.checkSubreddit);
  }

  // ---------- Reddit: is this subreddit NSFW? ----------
  // Tried in order, stopping at the first clear answer:
  //  1. the page itself: Reddit's NSFW warning, or every post marked NSFW
  //  2. Reddit's own over-18 flag (the subreddit's about.json, same site, your session)
  //  3. the same lookup made by the background worker
  //  4. the page again a few seconds later (posts load late)
  // A clear answer is cached by the background for a week. If nothing gives
  // one, the reason is shown in the popup and it's retried after 2 minutes.
  const subChecks = new Map(); // sub -> time of last attempt
  const SUB_RETRY_MS = 2 * 60 * 1000;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function checkSubreddit(sub) {
    const last = subChecks.get(sub);
    if (last && Date.now() - last < SUB_RETRY_MS) return;
    subChecks.set(sub, Date.now());
    const platform = config && config.redditPlatform;
    const report = async (over18, how) => {
      await send({ type: "subredditNsfw", sub, over18, how });
      refreshConfig();
    };

    // Reddit's over-18 confirmation page itself.
    if (/^\/over18/.test(location.pathname)) return report(true, "Reddit's over-18 page");

    let page = GB.pageNsfwSignal(document, platform);
    if (page.nsfw) return report(true, page.how);

    let lookup;
    try {
      const res = await fetch("/r/" + encodeURIComponent(sub) + "/about.json", { credentials: "include" });
      lookup = await GB.readAboutResponse(res);
    } catch (e) {
      lookup = { over18: null, detail: "request failed" };
    }
    if (lookup.over18 !== null) return report(lookup.over18, lookup.detail);

    const bg = await send({ type: "subredditLookup", sub });
    if (bg && bg.over18 !== null && bg.over18 !== undefined) return report(bg.over18, bg.detail);

    await sleep(4000);
    page = GB.pageNsfwSignal(document, platform);
    if (page.nsfw) return report(true, page.how);

    const detail = "lookup: " + lookup.detail + (bg ? "; background lookup: " + bg.detail : "") + "; page: " + page.how;
    await send({ type: "subredditCheckFailed", sub, detail });
    refreshConfig();
  }

  // The Reddit post around a video (new and old Reddit layouts), so each post's
  // video counts as its own video with the post's title and link.
  // The player usually sits inside shadow DOM, and crosspost cards nest the
  // original post's player, so this searches through shadow roots and takes the
  // nearest post (for a crosspost that is the original post, when Reddit nests it).
  function redditPost(video) {
    const p = GB.closestComposed(video, "shreddit-post[permalink]");
    if (p) {
      return { url: new URL(p.getAttribute("permalink"), location.origin).href, title: p.getAttribute("post-title") || "" };
    }
    const t = GB.closestComposed(video, ".thing[data-permalink]");
    if (t) {
      const a = t.querySelector("a.title");
      return { url: new URL(t.getAttribute("data-permalink"), location.origin).href, title: a ? a.textContent.trim() : "" };
    }
    return null;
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

  // Tell the popup an ad or hover preview was skipped (at most every 2 s).
  let lastAdReport = 0;
  function reportAd(reason, kind) {
    if (Date.now() - lastAdReport < 2000) return;
    lastAdReport = Date.now();
    send({ type: "adSeen", reason, kind: kind || "ad" });
  }

  // ---------- Browsing credit: all adult pages without a video playing ----------
  // Time counts only while the user has been active on the page within the
  // last `activitySeconds` (30 s). Active means either:
  //  - the page (or a scrolling part of it) moved, by any means: mouse wheel,
  //    arrow/Page/Space keys, dragging the scrollbar, touch swipes; or
  //  - the user directly interacted: a click or tap, a key press, or the wheel
  //    (e.g. clicking "next" in a gallery, or arrow keys in an image viewer).
  // Mouse movement alone doesn't count (a mouse jiggler could fake it), and
  // input events faked by the page's own scripts are ignored (isTrusted).
  // Opening a page counts as activity, so the first 30 s of a new page count.
  let lastScrollAt = Date.now(); // last activity of any of the kinds above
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
  for (const type of ["pointerdown", "keydown", "wheel", "touchstart"]) {
    window.addEventListener(
      type,
      (e) => {
        if (e.isTrusted) lastScrollAt = Date.now();
      },
      { capture: true, passive: true }
    );
  }

  function scrollTick() {
    if (!isTop) return; // the page itself is what's being scrolled; ignore frames
    const s = config.scroll || config; // comic/GIF sites carry the settings at the top level
    if (Date.now() - lastScrollAt > (s.activitySeconds || 30) * 1000) return;
    // What's being browsed, as one item per session: a subreddit, a Discord
    // channel, an X timeline/profile, or a comic/site page.
    const sub = config.subreddit;
    const ch = config.channelId;
    let item;
    if (sub) item = { key: "reddit:r/" + sub, title: "r/" + sub, url: location.origin + "/r/" + sub + "/", tags: [] };
    else if (ch) item = { key: "discord:" + ch, title: "#" + (discordNames.get(ch) || "channel"), url: location.href, tags: [] };
    else if (config.kind === "post")
      item = { key: config.platformName + ":" + location.pathname, title: "Adult posts on " + location.hostname, url: location.href, tags: [] };
    else item = { key: GB.comicKeyFor(location.href), title: pageTitle(), url: location.href, tags: pageTags() };
    send({
      type: "tick",
      scroll: true,
      scrollKind: config.scrollKind || "comic",
      videoKey: item.key,
      title: item.title,
      tags: item.tags,
      url: item.url,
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
    const post = p.postSelector ? GB.closestComposed(video, p.postSelector) : null;
    return post ? postInfo(post, p) : null;
  }

  function postInfo(post, p) {
    const textEl = p.textSelector ? post.querySelector(p.textSelector) : null;
    const text = textOf(textEl || post);
    const link = post.querySelector("a[href*='/status/'], a[href*='/post/']");
    const key = location.hostname + ":" + (link ? link.getAttribute("href") : text.slice(0, 120));
    const hashtags = (text.match(/#[\p{L}\p{N}_]+/gu) || []).map((t) => t.slice(1));
    // Every tweet id in the post (the tweet itself and any quoted tweet).
    // Every post id in the post (the post itself and any quoted/reblogged
    // one), using the platform's idPattern on the post's links, plus any
    // data-id attribute.
    const ids = [];
    let re = null;
    try {
      re = new RegExp(p.idPattern || "/status/(\\d+)");
    } catch (e) {}
    if (re) {
      for (const a of post.querySelectorAll("a[href]")) {
        const m = (a.getAttribute("href") || "").match(re);
        if (m && !ids.includes(m[1])) ids.push(m[1]);
      }
    }
    for (const el of [post, ...post.querySelectorAll("[data-id]")]) {
      const id = el.getAttribute && el.getAttribute("data-id");
      if (id && /^\d{6,}$/.test(id) && !ids.includes(id)) ids.push(id);
    }
    return { el: post, text, key, hashtags, ids, url: link ? link.href : location.href };
  }

  // Why a post counts as adult, or null. In order: the site's own flag/label
  // from its data (page reader), the site's visible warning on the post, then
  // the rules file's tags/keywords. A post seen with the visible warning is
  // remembered, so it keeps counting after the warning is clicked away.
  function postAdultReason(post, p) {
    const name = config.platformName;
    const flags = postFlags.get(name);
    if (p.adultContentFlag && flags) {
      for (const id of post.ids) {
        const f = flags.get(id);
        if (f === true) return p.flagName || name + " adult flag";
        if (Array.isArray(f) && f.length) {
          const hit = labelHit(f, p);
          if (hit) return (p.flagName || name + " label") + " (" + hit + ")";
        }
      }
    }
    if (p.warningLabel) {
      try {
        if (new RegExp(p.warningLabel, "i").test(post.el.innerText || "")) {
          rememberFlag(name, post.ids, true);
          return name + " content warning";
        }
      } catch (e) {}
    }
    const hit = GB.matchPostText(post.text, p);
    return hit ? "matched " + hit : null;
  }

  // Which of a post's label words count as adult, per the rules file:
  // `adultLabels` (exact values, e.g. Bluesky's porn/sexual/nudity) or
  // `adultLabelPattern` (a pattern, e.g. Tumblr's guessed label words).
  function labelHit(words, p) {
    for (const w of words) {
      if ((p.adultLabels || []).includes(w)) return w;
      if (p.adultLabelPattern) {
        try {
          if (new RegExp(p.adultLabelPattern, "i").test(w)) return w;
        } catch (e) {}
      }
    }
    return null;
  }

  function rememberFlag(platform, ids, value) {
    if (!postFlags.has(platform)) postFlags.set(platform, new Map());
    const m = postFlags.get(platform);
    for (const id of ids) if (m.get(id) !== true) m.set(id, value);
  }

  // Is a counted (adult) post on screen right now? Browsing credit on X needs one.
  function visibleAdultPost() {
    const p = config.platform;
    if (!p || !p.postSelector) return false;
    for (const el of document.querySelectorAll(p.postSelector)) {
      const r = el.getBoundingClientRect();
      if (r.bottom <= 0 || r.top >= innerHeight || r.height === 0) continue;
      if (postAdultReason(postInfo(el, p), p)) return true;
    }
    return false;
  }

  // ---------- Page readers (X, Discord) ----------
  // Small scripts in the X and Discord pages (page/*-reader.js) read data only
  // the page can see and post it here.
  // GIF-site clip data from page/gif-reader.js: clip name/id -> { hasAudio, duration }
  const gifMeta = new Map();
  function gifMetaFor(video) {
    const byFile = GB.gifClipName(video.currentSrc || video.src);
    if (byFile && gifMeta.has(byFile)) return gifMeta.get(byFile);
    const byPage = GB.gifClipIdFromUrl(location.href);
    if (byPage && gifMeta.has(byPage)) return gifMeta.get(byPage);
    return null;
  }

  // platform -> Map(post id -> true (flagged) | [label words from the site's data])
  const postFlags = new Map();
  const discordNames = new Map(); // channel id -> name
  window.addEventListener("message", (e) => {
    if (e.source !== window || !e.data || typeof e.data !== "object") return;
    const d = e.data;
    if (d.source === "gbuddy-x-reader" && d.type === "tweets" && Array.isArray(d.adult)) {
      rememberFlag("x", d.adult.map(String).filter((id) => /^\d+$/.test(id)), true);
    }
    // GIF-site reader: { clips: [{ id, hasAudio, duration, names }] }
    if (d.source === "gbuddy-gif-reader" && d.type === "clips" && Array.isArray(d.clips)) {
      for (const c of d.clips.slice(0, 500)) {
        if (!c || typeof c.id !== "string") continue;
        const meta = {
          hasAudio: typeof c.hasAudio === "boolean" ? c.hasAudio : null,
          duration: typeof c.duration === "number" ? c.duration : null,
        };
        gifMeta.set(c.id.toLowerCase(), meta);
        for (const n of Array.isArray(c.names) ? c.names : []) {
          const key = GB.gifClipName("/" + n + ".mp4");
          if (key) gifMeta.set(key, meta);
        }
      }
    }
    // Bluesky / Tumblr readers: { platform, flags: { postId: [label words] } }
    if (d.source === "gbuddy-post-reader" && d.type === "flags" && /^(bluesky|tumblr)$/.test(d.platform) && d.flags) {
      if (!postFlags.has(d.platform)) postFlags.set(d.platform, new Map());
      const m = postFlags.get(d.platform);
      for (const [id, words] of Object.entries(d.flags)) {
        if (!/^[a-z0-9]{6,}$/i.test(id) || !Array.isArray(words) || m.get(id) === true) continue;
        m.set(id, words.map((w) => String(w).toLowerCase().slice(0, 60)).slice(0, 20));
      }
    }
    if (d.source === "gbuddy-discord-reader" && d.type === "channel" && /^\d+$/.test(String(d.channelId))) {
      if (d.name) discordNames.set(String(d.channelId), String(d.name).slice(0, 100));
      const msg =
        d.nsfw === true || d.nsfw === false
          ? { type: "discordChannelNsfw", channelId: String(d.channelId), nsfw: d.nsfw }
          : { type: "discordCheckFailed", channelId: String(d.channelId), detail: String(d.detail || "unknown") };
      send(msg).then(() => refreshConfig());
    }
  });
  if (isTop) window.postMessage({ source: "gbuddy-content", type: "hello" }, location.origin);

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
    // findVideos also looks inside shadow DOM (new Reddit's players).
    const playing = [];
    for (const v of GB.findVideos(document)) {
      const pos = advancing(v);
      if (pos) playing.push({ v, pos });
    }

    // This whole frame is an ad (ad network or unrelated site): never counts.
    if (config.adFrame) {
      if (playing.length) reportAd(config.adReason);
      return;
    }
    if (config.kind === "none") return;
    // A GIF site's player embedded in another page: only its real videos count
    // (full rate); its GIFs are covered by the page's own scroll credit.
    // A GIF site's player embedded in another page (e.g. a Reddit crosspost):
    // its real videos count fully; a playing GIF counts at the GIF rate (0.5x)
    // with no other input needed.
    if (config.kind === "gifEmbed") {
      if (!gifVideoTick(playing)) gifPlayingTick(playing);
      return;
    }
    if (config.kind === "comic") {
      // On a GIF site: a real video counts at the full rate; a playing GIF at
      // the GIF rate without input; otherwise browsing while active.
      if (config.scrollKind === "gif" && (gifVideoTick(playing) || gifPlayingTick(playing))) return;
      return scrollTick();
    }
    if (videoTick(playing)) return; // a real video counts at the full rate
    // Otherwise browsing counts at the scroll rate (on X only while an adult post is on screen).
    if (config.scroll && (config.kind !== "post" || visibleAdultPost())) scrollTick();
  }

  // GIF sites: one full-rate tick for the first playing clip that is a real
  // video (has sound, or is long enough). Returns true if sent.
  function gifVideoTick(playing) {
    for (const { v, pos } of playing) {
      const adReason = GB.videoAdReason(v, location.href, { ads: config.ads });
      if (adReason) {
        reportAd(adReason);
        continue;
      }
      const why = GB.gifClipIsVideo(v, config.videoRule, gifMetaFor(v));
      if (!why) continue; // a GIF: scroll rate only
      const videoKey = GB.videoKeyFor(location.href, v.currentSrc || v.src, v.duration);
      send({
        type: "tick",
        gifVideo: true,
        videoKey,
        title: pageTitle(),
        tags: pageTags(),
        url: location.href,
        position: config.advanced
          ? { from: pos.from, to: pos.to, duration: Number.isFinite(v.duration) ? v.duration : null }
          : null,
        match: config.rule + " · video (" + why + ")",
      });
      maybeShot(v, videoKey);
      return true;
    }
    return false;
  }

  // GIF sites: a playing GIF (silent short loop, not an ad) counts at the GIF
  // rate every second it plays, like watching, so no scroll/input is needed.
  // Returns true if sent.
  function gifPlayingTick(playing) {
    for (const { v } of playing) {
      if (GB.videoAdReason(v, location.href, { ads: config.ads })) continue;
      if (GB.gifClipIsVideo(v, config.videoRule, gifMetaFor(v))) continue; // real videos are handled by gifVideoTick
      const r = v.getBoundingClientRect();
      if (!r.width || !r.height) continue; // not actually shown
      const videoKey = GB.videoKeyFor(location.href, v.currentSrc || v.src, v.duration);
      send({
        type: "tick",
        gifPlaying: true,
        scrollKind: "gif",
        videoKey: "gif:" + videoKey,
        title: pageTitle(),
        tags: pageTags(),
        url: location.href,
        match: config.rule + " · GIF playing",
      });
      return true;
    }
    return false;
  }

  // One tick for the first real (non-ad) playing video. Returns true if sent.
  function videoTick(playing) {
    for (const { v, pos } of playing) {
      // Ads never count: skip this video, keep looking for real content.
      const adReason = GB.videoAdReason(v, location.href, { ads: config.ads });
      if (adReason) {
        reportAd(adReason);
        continue;
      }
      // Hover previews on adult sites' listing pages aren't watching a video:
      // skip them (the time still counts as browsing if you're active).
      // Only on sites from the rules list's adult-site groups: not on social
      // sites (feeds autoplay muted videos) or sites marked by hand.
      if (config.listedSite) {
        const previewReason = GB.videoPreviewReason(v, location.href, { previews: config.previews });
        if (previewReason) {
          reportAd(previewReason, "preview");
          continue;
        }
      }
      // Playback position, used only when advanced stats are on.
      const position = config.advanced
        ? { from: pos.from, to: pos.to, duration: Number.isFinite(v.duration) ? v.duration : null }
        : null;

      if (config.kind === "explicit" && config.subreddit) {
        // NSFW subreddit: each post's video is its own video.
        const post = isTop ? redditPost(v) : null;
        const pageUrl = post ? post.url : location.href;
        const videoKey = GB.videoKeyFor(pageUrl, v.currentSrc || v.src, v.duration);
        send({
          type: "tick",
          videoKey,
          title: post ? post.title : null,
          tags: isTop ? ["r/" + config.subreddit] : null,
          url: isTop ? pageUrl : null,
          position,
          match: config.rule,
        });
        maybeShot(v, videoKey);
        return true;
      }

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
        return true; // at most one tick per frame per second
      }

      if (config.kind === "post" && config.platform) {
        const post = postFor(v, config.platform);
        if (!post) continue;
        const hit = postAdultReason(post, config.platform);
        if (!hit) continue;
        send({
          type: "tick",
          videoKey: post.key,
          title: post.text.replace(/#[\p{L}\p{N}_]+/gu, " "),
          tags: post.hashtags,
          url: post.url,
          position,
          match: config.platformName + ": " + hit,
        });
        maybeShot(v, post.key);
        return true;
      }
    }
    return false;
  }

  refreshConfig();
  const timer = setInterval(tick, 1000);
})();
