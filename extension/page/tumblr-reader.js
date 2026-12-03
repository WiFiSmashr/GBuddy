// GBuddy Tumblr reader. Runs in the Tumblr page itself (MAIN world).
// Tumblr's "Community Labels" (Mature, with categories such as Sexual themes)
// are NOT in Tumblr's public API documentation, so this is a best guess: it
// reads the post data the Tumblr site already loads and looks for fields that
// look like content labels (community labels, classification, nsfw/mature
// flags). It reports, per post id, the label words it found, plus the names of
// the label-like fields it saw (window.__gbuddyTumblrFieldsSeen) so the real
// field can be confirmed in DevTools. Only reads; reports to GBuddy's own
// content script on this page via window.postMessage.
(function () {
  "use strict";
  if (window.__gbuddyTumblrReader) return;
  window.__gbuddyTumblrReader = true;

  const SOURCE = "gbuddy-post-reader";
  const PLATFORM = "tumblr";
  // Field names that look like content labels (camelCase and snake_case).
  const LABEL_KEY = /^(community_?labels?|communityLabel(s)?|content_?labels?|classification|is_?nsfw|isNsfw|is_?mature|isMature|is_?adult|isAdult|nsfw|mature)$/i;
  const fieldsSeen = (window.__gbuddyTumblrFieldsSeen = new Set());

  // All words/flags under a label field: strings, plus "<key>" for true booleans.
  function labelWords(key, v, out) {
    if (v === true) out.push(key);
    else if (typeof v === "string") out.push(v);
    else if (Array.isArray(v)) v.forEach((x) => labelWords(key, x, out));
    else if (v && typeof v === "object") for (const k in v) labelWords(k, v[k], out);
    return out;
  }

  // A post object: has an id and a blog. Returns { postId: [label words] }.
  function scanJson(root) {
    const out = {};
    const stack = [root];
    let steps = 0;
    while (stack.length && steps++ < 200000) {
      const o = stack.pop();
      if (!o || typeof o !== "object") continue;
      const id = o.idString || o.id_string || (typeof o.id === "string" || typeof o.id === "number" ? String(o.id) : "");
      const isPost = /^\d{8,}$/.test(id) && (o.objectType === "post" || o.object_type === "post" || o.blogName || o.blog_name || o.blog);
      if (isPost) {
        const words = [];
        for (const k in o) {
          if (LABEL_KEY.test(k)) {
            fieldsSeen.add(k);
            labelWords(k, o[k], words);
          }
        }
        if (words.length) out[id] = words.map((w) => String(w).toLowerCase());
        else if (!out[id]) out[id] = [];
      }
      for (const k in o) if (o[k] && typeof o[k] === "object") stack.push(o[k]);
    }
    return out;
  }
  window.__gbuddyScanTumblrJson = scanJson; // exposed for GBuddy's tests only

  const all = {};
  function post(flags) {
    window.postMessage({ source: SOURCE, platform: PLATFORM, type: "flags", flags, fieldsSeen: Array.from(fieldsSeen) }, location.origin);
  }
  function report(json) {
    try {
      const flags = scanJson(json);
      if (!Object.keys(flags).length) return;
      Object.assign(all, flags);
      post(flags);
    } catch (e) {}
  }

  const isApi = (url) => /\/(api\/)?v2\//.test(String(url || ""));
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
  const XHR = window.XMLHttpRequest;
  if (XHR) {
    const open = XHR.prototype.open;
    const send = XHR.prototype.send;
    XHR.prototype.open = function (m, url) {
      this.__gbuddyUrl = url;
      return open.apply(this, arguments);
    };
    XHR.prototype.send = function () {
      if (isApi(this.__gbuddyUrl)) {
        this.addEventListener("load", () => {
          try {
            if (this.responseType === "json") report(this.response);
            else if (this.responseType === "" || this.responseType === "text") report(JSON.parse(this.responseText));
          } catch (e) {}
        });
      }
      return send.apply(this, arguments);
    };
  }

  window.addEventListener("message", (e) => {
    if (e.source === window && e.data && e.data.source === "gbuddy-content" && e.data.type === "hello") post(all);
  });
})();
