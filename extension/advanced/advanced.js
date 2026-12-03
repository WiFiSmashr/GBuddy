"use strict";
// Advanced stats page for one session. Opened only from a summary's
// "Advanced stats" button; reads "adv:<id>" from local storage. Read-only.
const $ = (id) => document.getElementById(id);
const PLACEHOLDER = "../img/placeholder.svg";

function el(tag, attrs, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k === "class") e.className = v;
    else if (k === "style") e.setAttribute("style", v);
    else e[k] = v;
  }
  for (const c of children) if (c != null) e.append(c);
  return e;
}

const clock = (s) => GB.formatClock(s);
const span = (a, b) => clock(a) + "–" + clock(b);

function stat(value, label) {
  return el("div", {}, el("b", {}, String(value)), el("span", {}, label));
}

function renderStats(rec) {
  const replays = rec.videos.filter((v) => v.replay).length;
  const comics = rec.comics || [];
  const cards = [
    stat(GB.formatDuration(rec.seconds), "watch time"),
    rec.videoCount || !comics.length ? stat(rec.videoCount, rec.videoCount === 1 ? "video" : "videos") : null,
    comicsOnly(comics).length ? stat(comicsOnly(comics).length, comicsOnly(comics).length === 1 ? "comic" : "comics") : null,
    scrollTime(comics) ? stat(GB.formatDuration(scrollTime(comics)), "scrolling time") : null,
    stat("+" + Math.round(rec.xp).toLocaleString("en-US"), "XP"),
    stat(rec.tags.length, "tags & keywords"),
    rec.videos.length ? stat(replays, "videos with replays") : null,
  ];
  $("stats").replaceChildren(...cards.filter(Boolean));
}

// Scroll items: comics, GIF sites and NSFW subreddits (kind is missing on
// records saved before GIF sites and subreddits were added: those are comics).
const KIND = {
  comic: { icon: "📖", label: "Comic", verb: "read" },
  gif: { icon: "🎞️", label: "GIF site", verb: "browsed" },
  reddit: { icon: "👽", label: "Subreddit", verb: "scrolled" },
  x: { icon: "𝕏", label: "X adult posts", verb: "browsed" },
  bluesky: { icon: "🦋", label: "Bluesky labeled posts", verb: "browsed" },
  tumblr: { icon: "🔖", label: "Tumblr labeled posts", verb: "browsed" },
  discord: { icon: "💬", label: "Discord channel", verb: "browsed" },
  site: { icon: "🌐", label: "Site browsing", verb: "browsed" },
};
const kindOf = (c) => KIND[c.kind] || KIND.comic;
const comicsOnly = (list) => list.filter((c) => (c.kind || "comic") === "comic");
const scrollTime = (list) => list.reduce((n, c) => n + (c.seconds || 0), 0);

function comicCard(c, i, list) {
  const k = kindOf(c);
  const isTopComic = (c.kind || "comic") === "comic" && comicsOnly(list)[0] === c;
  const title = (c.title && c.title.trim()) || c.host || k.label;
  const link = el("a", { href: c.url, target: "_blank", rel: "noreferrer", title: c.url }, title);
  const started = c.firstAt ? new Date(c.firstAt).toLocaleTimeString() : "";
  const ended = c.lastAt ? new Date(c.lastAt).toLocaleTimeString() : "";
  const depth = Math.round((c.maxDepth || 0) * 100);
  const pages = c.pages || [];
  return el(
    "article",
    { class: "comic" + (isTopComic ? " top" : "") },
    el("div", { class: "comic-icon", title: k.label }, k.icon),
    el(
      "div",
      {},
      el(
        "h2",
        {},
        el("span", { class: "rank" }, "#" + (i + 1) + " "),
        link,
        isTopComic ? el("span", { class: "badge" }, "Read longest") : el("span", { class: "kind" }, k.label)
      ),
      el(
        "div",
        { class: "meta" },
        [c.host, k.verb + " " + GB.formatDuration(c.seconds), started && ended ? started + " → " + ended : null]
          .filter(Boolean)
          .join(" · ")
      ),
      el("div", { class: "heat", title: "How far down the page you scrolled" }, el("span", { style: `left:0;width:${depth}%` })),
      el("div", { class: "heat-scale" }, el("span", {}, "Scrolled " + depth + "% of the way down"), el("span", {}, "")),
      c.terms && c.terms.length ? el("div", { class: "chips" }, ...c.terms.map((t) => el("span", { class: "chip" }, t))) : null,
      pages.length > 1
        ? el(
            "details",
            {},
            el("summary", {}, "Pages viewed (" + pages.length + ")"),
            el("ol", { class: "list" }, ...pages.map((p) => el("li", {}, el("a", { href: p, target: "_blank", rel: "noreferrer" }, p))))
          )
        : null
    )
  );
}

function heatBar(v) {
  const segs = GB.playSegments(v.plays);
  const lastSec = segs.length ? segs[segs.length - 1].to : 0;
  const dur = Math.max(v.duration || 0, lastSec, 1);
  const max = Math.max(1, ...segs.map((s) => s.count));
  const bar = el("div", { class: "heat", title: "Brighter = played more times" });
  for (const s of segs) {
    bar.append(
      el("span", {
        title: span(s.from, s.to) + " · played ×" + s.count,
        style:
          `left:${(s.from / dur) * 100}%;width:${Math.max(0.3, ((s.to - s.from) / dur) * 100)}%;` +
          `opacity:${(0.3 + 0.7 * (s.count / max)).toFixed(2)}`,
      })
    );
  }
  if (v.replay) {
    bar.append(
      el("div", {
        class: "replay",
        title: "Most replayed: " + span(v.replay.from, v.replay.to),
        style: `left:${(v.replay.from / dur) * 100}%;width:${((v.replay.to - v.replay.from) / dur) * 100}%`,
      })
    );
  }
  const scale = el("div", { class: "heat-scale" }, el("span", {}, "0:00"), el("span", {}, v.duration ? clock(v.duration) : "?"));
  return [bar, scale];
}

function videoCard(v, i) {
  const img = el("img", { src: v.shot || PLACEHOLDER, alt: v.shot ? "Frame from the video" : "GoonBuddy placeholder" });
  let note = "";
  if (v.shot) note = "Frame from ~10 s before you left this video";
  else if (v.shotBlocked) note = "This site blocks reading video frames";
  else note = "No frame captured (watched too briefly)";

  const title = (v.title && v.title.trim()) || v.host || "Video";
  const link = el("a", { href: v.url, target: "_blank", rel: "noreferrer", title: v.url }, title);
  const started = v.firstAt ? new Date(v.firstAt).toLocaleTimeString() : "";
  const ended = v.lastAt ? new Date(v.lastAt).toLocaleTimeString() : "";
  const segs = GB.playSegments(v.plays);
  const coverage = segs.reduce((n, s) => n + (s.to - s.from), 0);

  const info = el(
    "div",
    {},
    el("h2", {}, el("span", { class: "rank" }, "#" + (i + 1) + " "), link),
    el(
      "div",
      { class: "meta" },
      [
        v.host,
        "watched " + GB.formatDuration(v.seconds),
        v.duration ? "video length " + clock(v.duration) : null,
        v.duration ? Math.round((coverage / v.duration) * 100) + "% of the video seen" : null,
        started && ended ? started + " → " + ended : null,
      ]
        .filter(Boolean)
        .join(" · ")
    ),
    ...heatBar(v),
    v.replay
      ? el(
          "div",
          { class: "replay-line" },
          "🔁 Most replayed 15 s: ",
          el("b", {}, span(v.replay.from, v.replay.to)),
          " (played up to ×" + v.replay.count + ")"
        )
      : el("div", { class: "replay-line muted" }, "🔁 No part of this video was replayed"),
    v.terms && v.terms.length ? el("div", { class: "chips" }, ...v.terms.map((t) => el("span", { class: "chip" }, t))) : null,
    v.runs && v.runs.length
      ? el(
          "details",
          {},
          el("summary", {}, "Parts watched, in order (" + v.runs.length + ")"),
          el("ol", { class: "list" }, ...v.runs.map((r) => el("li", {}, span(r.from, r.to) + "  (" + GB.formatShortDuration(r.to - r.from) + ")")))
        )
      : null,
    segs.length
      ? el(
          "details",
          {},
          el("summary", {}, "Times each part was played"),
          el(
            "ul",
            { class: "list" },
            ...segs
              .slice()
              .sort((a, b) => b.count - a.count || a.from - b.from)
              .map((s) => el("li", {}, "×" + s.count + "  " + span(s.from, s.to)))
          )
        )
      : null
  );

  return el("article", { class: "video" }, el("div", {}, img, el("div", { class: "shotnote" }, note)), info);
}

function renderTags(rec) {
  const max = Math.max(1, ...rec.tags.map((t) => t.seconds));
  $("tagTable").tBodies[0].replaceChildren(
    ...rec.tags.map((t) =>
      el(
        "tr",
        {},
        el("td", {}, t.term),
        el("td", {}, String(t.videos)),
        el("td", {}, GB.formatDuration(t.seconds)),
        el("td", { class: "bar" }, el("div", { style: `width:${(t.seconds / max) * 100}%` }))
      )
    )
  );
}

function setTab(name) {
  for (const b of document.querySelectorAll("[data-tab]")) b.classList.toggle("active", b.dataset.tab === name);
  for (const t of ["videos", "comics", "tags"]) $("tab-" + t).hidden = name !== t;
}

async function main() {
  const id = new URLSearchParams(location.search).get("id");
  const key = "adv:" + id;
  const rec = id ? (await chrome.storage.local.get(key))[key] : null;
  if (!rec) {
    $("missing").hidden = false;
    return;
  }
  $("title").textContent = GB.tierFor(rec.seconds) + "!";
  $("when").textContent =
    new Date(rec.startedAt).toLocaleString() + " → " + new Date(rec.endedAt).toLocaleTimeString();
  renderStats(rec);
  const comics = rec.comics || [];
  $("videos").replaceChildren(...rec.videos.map(videoCard));
  $("comics").replaceChildren(...comics.map((c, i) => comicCard(c, i, comics)));
  renderTags(rec);
  // Only show tabs that have something in them.
  document.querySelector("[data-tab=videos]").hidden = !rec.videos.length;
  document.querySelector("[data-tab=comics]").hidden = !comics.length;
  for (const b of document.querySelectorAll("[data-tab]")) b.onclick = () => setTab(b.dataset.tab);
  setTab(rec.videos.length ? "videos" : comics.length ? "comics" : "tags");
  $("content").hidden = false;
}

main();
