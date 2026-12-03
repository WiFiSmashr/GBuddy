// GBuddy Discord reader. Runs in the Discord page itself (MAIN world). Discord
// loads channel data over a compressed live connection, so the only practical
// way to see whether the open channel is age-restricted (`nsfw`) is to ask
// Discord's own in-page stores, the way Discord client mods do. Note:
// Discord's terms don't allow client modifications; this only reads.
// It reports the open channel's id, name and age-restricted flag to GBuddy's
// own content script on this page, via window.postMessage. Nothing is changed.
(function () {
  "use strict";
  if (window.__gbuddyDiscordReader) return;
  window.__gbuddyDiscordReader = true;

  const SOURCE = "gbuddy-discord-reader";
  let stores = null;
  let lastSent = "";

  // Find Discord's ChannelStore through its webpack module cache.
  function findStores() {
    const chunk = window.webpackChunkdiscord_app;
    if (!chunk || typeof chunk.push !== "function") return null;
    let req = null;
    try {
      chunk.push([[Symbol("gbuddy")], {}, (r) => (req = r)]);
      chunk.pop();
    } catch (e) {
      return null;
    }
    if (!req || !req.c) return null;
    let channelStore = null;
    for (const id in req.c) {
      const ex = req.c[id] && req.c[id].exports;
      if (!ex || (typeof ex !== "object" && typeof ex !== "function")) continue;
      let candidates;
      try {
        candidates = [ex, ex.default, ex.Z, ex.ZP].concat(Object.values(ex));
      } catch (e) {
        continue;
      }
      for (const v of candidates) {
        try {
          if (v && typeof v.getName === "function" && typeof v.getChannel === "function" && v.getName() === "ChannelStore") {
            channelStore = v;
            break;
          }
        } catch (e) {}
      }
      if (channelStore) break;
    }
    return channelStore ? { channelStore } : null;
  }

  // Age-restricted: Discord's own isNSFW() if present, else the nsfw flag;
  // threads take their parent channel's setting.
  function isNsfw(ch, store) {
    if (!ch) return null;
    try {
      if (typeof ch.isNSFW === "function") return !!ch.isNSFW();
    } catch (e) {}
    const own = ch.nsfw !== undefined ? ch.nsfw : ch.nsfw_;
    if (own) return true;
    const parentId = ch.parent_id || ch.parentId;
    if (parentId) {
      const parent = store.getChannel(parentId);
      if (parent) return isNsfw(parent, store);
    }
    return !!own;
  }

  function check() {
    const m = location.pathname.match(/^\/channels\/(@me|\d+)\/(\d+)/);
    if (!m || m[1] === "@me") return; // DMs and group DMs are never age-restricted
    const channelId = m[2];
    if (!stores) stores = findStores();
    let msg;
    if (!stores) {
      msg = { source: SOURCE, type: "channel", channelId, nsfw: null, detail: "couldn't find Discord's channel data in the page" };
    } else {
      const ch = stores.channelStore.getChannel(channelId);
      const nsfw = isNsfw(ch, stores.channelStore);
      msg = ch
        ? { source: SOURCE, type: "channel", channelId, nsfw, name: ch.name || "" }
        : { source: SOURCE, type: "channel", channelId, nsfw: null, detail: "channel not loaded yet" };
    }
    const key = channelId + ":" + msg.nsfw;
    if (key === lastSent && msg.nsfw !== null) return;
    lastSent = key;
    window.postMessage(msg, location.origin);
  }

  // GBuddy's content script says hello when it starts: send the current channel again.
  window.addEventListener("message", (e) => {
    if (e.source === window && e.data && e.data.source === "gbuddy-content" && e.data.type === "hello") {
      lastSent = "";
      check();
    }
  });

  window.__gbuddyDiscordIsNsfw = isNsfw; // exposed for GBuddy's tests only
  setInterval(check, 1500);
  check();
})();
