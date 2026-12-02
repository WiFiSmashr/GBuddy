# GBuddy

Official GBuddy Repository

## !!! SATIRE PROJECT !!!

## Local-only version (milestones 1–2)

This is the **local MVP**: Goon Button, explicit-video detection, XP and levels,
streak bonus, live session tags and end-of-session summaries. There is **no server**:
everything is stored in the extension's local storage and nothing leaves the device.

### Install (developer mode)

1. Open `chrome://extensions` in Chrome.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and pick the `extension` folder in this repo.
4. Pin GBuddy from the puzzle-piece menu, open the popup and confirm you are 18+.
5. Optional: on the GBuddy card, click **Details → Allow in Incognito**.

After editing any file, click the reload ↻ icon on the GBuddy card and refresh open tabs.

### How a second counts

All of these must be true: the session is on ("Start Goon Sesh"), the page is classified
explicit, a `<video>` is playing and its position is advancing, and the tab is displayed
(the selected tab in a window that isn't minimized or fully covered). The window does not
need focus, so time keeps counting while the GBuddy popup is open. Credit is wall-clock (max 1 s per real second across all tabs),
so 2x playback or several tabs earn nothing extra.

### Ads never count

A playing video is skipped (and the popup shows "🚫 Ad playing, not counted") when:

- it plays in a **frame from an ad network** (`ads.hosts`) or from **another, unrelated site**.
  Frames count only if they're on the same site as the page, are a listed adult site, or are in
  `ads.embedHosts` (add a site's external player host there if its real videos stop counting);
- its **video file comes from an ad network**;
- it is **wrapped in a link to another site** (clickable video ad);
- its **player is in ad mode** (class/id words like `ad`, `ads`, `preroll`, `vast`, e.g.
  `vjs-ad-playing`, `jw-flag-ads`);
- the player **shows ad-only text**: "Skip ad", "Skip in 5", "Ad 1 of 2", "Your video will play
  after the ad", "Ad ends in".

Overlay banners shown on top of a real video don't stop it counting. Pop-under ad tabs aren't
counted unless you switch to them.

### Comic sites

Sites in the rules file's `comics.domains` count without any video:

- Time counts only while the user has **scrolled within the last 30 s** (`comics.activitySeconds`).
  Opening a page counts as activity, so the first 30 s of a new page count before any scroll.
- XP is **0.5x** (`comics.multiplier`) of what the time would normally earn, applied after the
  streak and event bonuses: a 7-day 2x streak earns 1x on a comic site.
- Comic time counts toward the session length, the 24 h daily cap and the 10-minute streak day.
- Each comic counts once per session; pages of the same comic (`/3`, `?page=3`) are one comic.
- Summaries show a 📖 comic count; with advanced stats on, the report names the comic read
  longest, and the Advanced stats page has a **Comics** tab (reading time, how far down the
  page you scrolled, pages viewed, tags). No screenshots for comics.

To add another comic site, add its domain to `comics.domains`.

### Advanced stats (opt-in)

Off by default. Turning it on in **Settings** shows a disclaimer listing the extra data; it only
turns on after the user ticks "I understand" and clicks **Enable** (every time it is turned on).

- **Report:** each session summary gains the top 3 videos by watch time (linked), each with its
  most replayed 15-second window. **Copy full report** copies the summary plus titles and links;
  the plain **Copy** button still copies only the basic summary.
- **Advanced stats page** (optional, opened from a summary): per-video screenshot (taken ~10 s
  before the video was closed or switched), a play heat bar, the exact parts watched in order,
  how many times each part was played, and a per-tag table with videos and watch time.
- **Screenshots** are read straight from the video. Sites that serve video from another domain
  block this; those videos show the GoonBuddy placeholder image.
- **Storage:** this device only (`chrome.storage.local`, `unlimitedStorage`), last 10 sessions,
  recorded in incognito too if allowed. Turning advanced stats off deletes all of it at once.

### Testing detection on any site

The popup's **This page** card shows whether the page counts and which rule matched. To correct
a mistake, open **Settings → Fix detection** and pick **Explicit / Not explicit / Auto** (for
this page or the whole site); corrections are stored locally.
This also lets you test the whole loop on any video site before the real lists exist.

### Files

| Path | What it does |
| --- | --- |
| `extension/manifest.json` | Manifest V3 config |
| `extension/lib/core.js` | Pure shared logic: levels, streaks, multipliers, rule matching, keyword cleanup, summaries |
| `extension/content.js` | Runs in every frame; watches video playback and reads title/tags/post text |
| `extension/background.js` | Session, XP, daily totals, summaries and corrections (local stand-in for the server) |
| `extension/popup/` | Popup UI |
| `extension/rules/rules.json` | Detection rules (domains, subreddits, per-platform tags/keywords, events). **Starter placeholders** |
| `test/tests.html` | Logic tests; serve with `test/serve.ps1` and open `http://localhost:8765/test/tests.html` |
| `test/popup-preview.html` | The real popup with fake data, for checking layout without loading the extension |
| `extension/advanced/` | Advanced stats page (opt-in) |
| `extension/img/placeholder.svg` | Shown when a video's frame can't be captured |
| `extension/icons/` | Toolbar and extension icons (16, 32, 48, 128 px) |
| `test/make-icons.html` | Redraws the icons; open it served by `test/serve.ps1` and save each PNG |
| `test/advanced-preview.html` | The Advanced stats page with fake data; open with `?id=1` (add `&comicsOnly` for a comics-only session) |
| `test/comic-scroll-test.html` | Runs the real content script on a fake comic page to check the scroll rule |
| `test/ad-flow-test.html` | Runs the real content script on a fake player with a pre-roll ad, then content |

### Rules file format

- `domains`: any playing video on these hosts (and their subdomains) counts.
- `platforms.reddit.subreddits`: subreddit names (without `r/`) whose pages count.
- `platforms.<x|bluesky|tumblr|telegram|discord>`: `tags` (hashtags) and `keywords`
  (whole words/phrases) matched against the post around the video; one match is enough.
  `postSelector` / `textSelector` say where the post and its text are in the page.
- `tagLabels`: words that introduce a video's tags on the page ("Tags", "Categories"). Only links
  that come after one of these labels are read as tags; labels inside a header, footer, nav menu
  or link are ignored.
- `siteTagSelectors`: optional exact CSS selector per site (`"example.com": ".video-tags a"`)
  that replaces the label search on that site, for sites where the label search picks up junk.
- `events`: `{ "domain": "example.com", "date": "YYYY-MM-DD", "multiplier": 2 }` (UTC date).
