// GBuddy X (Twitter) reader. Runs in the X page itself (MAIN world), because
// only the page can see the tweet data X loads. It reads X's own API replies
// (the GraphQL responses the site already fetches) and notes which tweets
// have media flagged `sensitive_media_warning.adult_content === true`.
// It only reads: nothing is changed and nothing is sent anywhere except to
// GBuddy's own content script on this page, via window.postMessage.
(function () {
  "use strict";
  if (window.__gbuddyXReader) return;
  window.__gbuddyXReader = true;

  const SOURCE = "gbuddy-x-reader";
  let scanned = 0;

  // A tweet object in X's data: has rest_id and legacy. Media can be in
  // legacy.extended_entities.media or legacy.entities.media.
  function mediaOf(t) {
    const l = t.legacy || {};
    return [].concat((l.extended_entities && l.extended_entities.media) || [], (l.entities && l.entities.media) || []);
  }

  function isAdultMedia(m) {
    const w = m && (m.sensitive_media_warning || m.ext_sensitive_media_warning);
    return !!(w && w.adult_content === true);
  }

  // Walk any JSON reply and collect tweet ids: { adult: [ids], clean: [ids] }.
  // Quoted tweets and retweets are nested tweet objects, so they're found too.
  function scanJson(root) {
    const adult = new Set();
    const clean = new Set();
    const stack = [root];
    let steps = 0;
    while (stack.length && steps++ < 200000) {
      const o = stack.pop();
      if (!o || typeof o !== "object") continue;
      if (typeof o.rest_id === "string" && o.legacy && typeof o.legacy === "object") {
        const media = mediaOf(o);
        if (media.length) (media.some(isAdultMedia) ? adult : clean).add(o.rest_id);
      }
      for (const k in o) {
        const v = o[k];
        if (v && typeof v === "object") stack.push(v);
      }
    }
    return { adult: Array.from(adult), clean: Array.from(clean) };
  }
  window.__gbuddyScanXJson = scanJson; // exposed for GBuddy's tests only

  // Everything found so far, so GBuddy's content script (which starts after
  // X's first data has loaded) can ask for it when it starts.
  const allAdult = new Set();
  const allClean = new Set();

  function post(adult, clean) {
    window.postMessage({ source: SOURCE, type: "tweets", adult, clean, scanned }, location.origin);
  }

  function report(json) {
    try {
      const r = scanJson(json);
      if (!r.adult.length && !r.clean.length) return;
      scanned += r.adult.length + r.clean.length;
      r.adult.forEach((id) => allAdult.add(id));
      r.clean.forEach((id) => allClean.add(id));
      post(r.adult, r.clean);
    } catch (e) {
      /* never break the page */
    }
  }

  window.addEventListener("message", (e) => {
    if (e.source === window && e.data && e.data.source === "gbuddy-content" && e.data.type === "hello") {
      post(Array.from(allAdult), Array.from(allClean));
    }
  });

  const isApi = (url) => /\/(graphql|i\/api)\//.test(String(url || ""));

  // fetch()
  const origFetch = window.fetch;
  if (typeof origFetch === "function") {
    window.fetch = function (input, init) {
      const p = origFetch.apply(this, arguments);
      try {
        const url = typeof input === "string" ? input : input && input.url;
        if (isApi(url)) {
          p.then((res) => {
            const type = res.headers.get("content-type") || "";
            if (/json/.test(type)) res.clone().json().then(report, () => {});
          }, () => {});
        }
      } catch (e) {}
      return p;
    };
  }

  // XMLHttpRequest
  const XHR = window.XMLHttpRequest;
  if (XHR) {
    const open = XHR.prototype.open;
    const send = XHR.prototype.send;
    XHR.prototype.open = function (method, url) {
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

  window.postMessage({ source: SOURCE, type: "ready" }, location.origin);
})();
