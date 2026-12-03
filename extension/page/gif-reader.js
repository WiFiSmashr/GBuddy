// GBuddy GIF-site reader. Runs in the GIF site's pages and embedded players
// (MAIN world, including inside other sites' iframes). It reads the clip data
// the player already loads from the site's API and notes, per clip, whether it
// has sound (`hasAudio`) and how long it is (`duration`), so GBuddy can tell a
// real video from a GIF even while the clip plays muted. Only reads; reports
// to GBuddy's own content script in the same frame via window.postMessage.
// `hasAudio` isn't in public documentation; GBuddy falls back to checking
// decoded audio if it's missing.
(function () {
  "use strict";
  if (window.__gbuddyGifReader) return;
  window.__gbuddyGifReader = true;

  const SOURCE = "gbuddy-gif-reader";

  // A clip object: has a string id and either hasAudio or a urls map.
  // Returns [{ id, hasAudio, duration, names: [file names of its media] }].
  function scanJson(root) {
    const out = [];
    const stack = [root];
    let steps = 0;
    while (stack.length && steps++ < 100000) {
      const o = stack.pop();
      if (!o || typeof o !== "object") continue;
      if (typeof o.id === "string" && (typeof o.hasAudio === "boolean" || (o.urls && typeof o.urls === "object"))) {
        const names = [];
        for (const u of Object.values(o.urls || {})) {
          if (typeof u !== "string") continue;
          const m = u.match(/\/([^/?#]+)\.(mp4|webm|m3u8|jpg|webp)(?:[?#]|$)/i);
          if (m) names.push(m[1]);
        }
        out.push({
          id: o.id,
          hasAudio: typeof o.hasAudio === "boolean" ? o.hasAudio : null,
          duration: typeof o.duration === "number" ? o.duration : null,
          names,
        });
      }
      for (const k in o) if (o[k] && typeof o[k] === "object") stack.push(o[k]);
    }
    return out;
  }
  window.__gbuddyScanGifJson = scanJson; // exposed for GBuddy's tests only

  const all = new Map();
  function post(clips) {
    window.postMessage({ source: SOURCE, type: "clips", clips }, location.origin);
  }
  function report(json) {
    try {
      const clips = scanJson(json);
      if (!clips.length) return;
      clips.forEach((c) => all.set(c.id, c));
      post(clips);
    } catch (e) {}
  }

  const isApi = (url) => /\/v2\/gifs/i.test(String(url || ""));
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
    if (e.source === window && e.data && e.data.source === "gbuddy-content" && e.data.type === "hello") post(Array.from(all.values()));
  });
})();
