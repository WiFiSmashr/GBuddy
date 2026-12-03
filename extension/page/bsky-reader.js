// GBuddy Bluesky reader. Runs in the bsky.app page itself (MAIN world): it
// reads the feed/thread data Bluesky already loads (XRPC replies) and notes
// each post's content labels (e.g. "porn", "sexual", "nudity"), set by the
// poster or by Bluesky's moderation. Only reads; reports to GBuddy's own
// content script on this page via window.postMessage. GBuddy's rules file
// decides which label values count as adult.
(function () {
  "use strict";
  if (window.__gbuddyBskyReader) return;
  window.__gbuddyBskyReader = true;

  const SOURCE = "gbuddy-post-reader";
  const PLATFORM = "bluesky";
  const POST_URI = /^at:\/\/[^/]+\/app\.bsky\.feed\.post\/([a-z0-9]+)$/i;

  // Label values on a post: the post view's `labels` (from moderation services
  // and self-labels) plus self-labels inside the post record. Negated labels
  // (neg: true) cancel a value.
  function labelsOf(o) {
    const on = new Set();
    const off = new Set();
    for (const l of Array.isArray(o.labels) ? o.labels : []) {
      if (l && typeof l.val === "string") (l.neg ? off : on).add(l.val);
    }
    const rec = o.record || o.value;
    const self = rec && rec.labels && Array.isArray(rec.labels.values) ? rec.labels.values : [];
    for (const v of self) if (v && typeof v.val === "string") on.add(v.val);
    return Array.from(on).filter((v) => !off.has(v));
  }

  // Walk a reply; every post view (feed items, threads, quoted posts) has an
  // at:// uri. Returns { rkey: [label values] }.
  function scanJson(root) {
    const out = {};
    const stack = [root];
    let steps = 0;
    while (stack.length && steps++ < 200000) {
      const o = stack.pop();
      if (!o || typeof o !== "object") continue;
      const m = typeof o.uri === "string" && o.uri.match(POST_URI);
      if (m && (o.labels || o.record || o.value)) {
        const labels = labelsOf(o);
        out[m[1]] = Array.from(new Set((out[m[1]] || []).concat(labels)));
      }
      for (const k in o) if (o[k] && typeof o[k] === "object") stack.push(o[k]);
    }
    return out;
  }
  window.__gbuddyScanBskyJson = scanJson; // exposed for GBuddy's tests only

  const all = {};
  function post(flags) {
    window.postMessage({ source: SOURCE, platform: PLATFORM, type: "flags", flags }, location.origin);
  }
  function report(json) {
    try {
      const flags = scanJson(json);
      if (!Object.keys(flags).length) return;
      Object.assign(all, flags);
      post(flags);
    } catch (e) {}
  }

  const isApi = (url) => /\/xrpc\/app\.bsky\./.test(String(url || ""));
  const origFetch = window.fetch;
  if (typeof origFetch === "function") {
    window.fetch = function (input) {
      const p = origFetch.apply(this, arguments);
      try {
        const url = typeof input === "string" ? input : input && input.url;
        if (isApi(url)) {
          p.then((res) => {
            if (/json/.test(res.headers.get("content-type") || "")) res.clone().json().then(report, () => {});
          }, () => {});
        }
      } catch (e) {}
      return p;
    };
  }

  window.addEventListener("message", (e) => {
    if (e.source === window && e.data && e.data.source === "gbuddy-content" && e.data.type === "hello") post(all);
  });
})();
