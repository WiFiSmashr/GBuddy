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

The session must be on ("Start Goon Sesh") and the tab displayed (the selected tab in a window
that isn't minimized or fully covered; the window doesn't need focus, so time keeps counting while
the GBuddy popup is open). Then, on any adult page (listed site, NSFW subreddit, comic or GIF site):

- **Full rate** while a real (non-ad) `<video>` is playing and its position is advancing.
- **Half rate (0.5x)** for all other time on the page, but only while you've been active on it
  within the last 30 s (`comics.multiplier` and `comics.activitySeconds` set both for every site).
  Active means the page moved by any means (wheel, keys, scrollbar, touch) or you clicked, tapped,
  pressed a key or used the wheel on it (e.g. "next" in a gallery). Mouse movement alone doesn't
  count, and input faked by the page's own scripts is ignored.

A session ends by itself only after **15 minutes with nothing counted** (no video and no browsing
activity); any counted second, of either kind, resets that timer.

Comic sites have no videos, so they only ever earn the half rate. Credit is wall-clock (max 1 s
per real second across all tabs), so 2x playback or several tabs earn nothing extra.

### Debug panel

**Settings → Debug** shows a live panel in the popup: the XP rate being earned right now (XP/s and
XP/min), what's earning it (video, scrolling, GIF-site video) and the full breakdown (base rate,
streak and event bonuses, content rate, total multiplier, daily cap left). When nothing is
earning, it says why (no session, the last refused reason for this tab, or nothing playing or
scrolling). Kept in memory only.

### Hover previews never count as videos

On listed adult sites, the short clip that plays when you hover a thumbnail is not a video. It
earns no video credit (the time still counts as browsing if you're active), and the popup shows
"⏭️ Hover preview playing". A playing video is a preview if:

- it or a nearby container is **named like a thumbnail** (`preview`, `thumb`, `thumbnail`,
  `mediabook`, `teaser`, `hover`, ...); or
- it's **small, muted, without controls, and looping or 30 s or shorter**.

Being inside a link is deliberately not a sign on its own: embedded posts such as Reddit
crossposts sit inside links too. Settings are in `previews` in the rules file. This only applies to
sites on the rules list's adult-site groups, not to Reddit, X, Bluesky, Tumblr, Discord, GIF sites
(whose feeds autoplay muted videos) or sites marked by hand in Fix detection.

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

### GIF sites

Sites in `gifs.domains` host both GIFs and real videos:

- **A playing GIF** counts at **0.5x every second it plays and is shown**, with no scrolling or
  other input needed (watching counts). Browsing the site with no clip playing counts at 0.5x
  while you're active.
- **Videos** count at the **full video rate** while they play. A clip is a video if it **has a sound
  track** or is **at least 60 s long** (`gifs.videoRule`: `audioMeansVideo`, `minSeconds`).
- The same applies when a GIF site's player is **embedded** in a counted page, such as a crosspost
  on an NSFW subreddit: a playing GIF earns 0.5x, a video the full rate. Embeds on pages that don't
  count (e.g. a subreddit that isn't NSFW) earn nothing.
- **How "has sound" is decided:** first from the **GIF site's own clip data** (`hasAudio` and
  `duration`, read by `page/gif-reader.js` from the data the player already loads, including in
  embedded players), so a muted clip with sound counts as a video from its first second. That field
  isn't publicly documented; if it's missing, GBuddy falls back to whether Chrome has decoded any
  sound, which only happens once the clip is unmuted. The Debug panel / rule line shows
  "(site data)" when the site's data decided.
- GIF-site GIFs add to session time, XP and tags but not the 📖 count; GIF-site videos count as videos.

### X (Twitter)

> **Disclaimer (also shown in the popup on X):** progress is only tracked on X when viewing posts
> that **X has marked as adult content**. Explicit posts that X hasn't marked don't count.

A tweet counts as adult when X itself flags its media **`adult_content`** (X's sensitive-media
warning; graphic violence and other warnings don't count), or the page shows X's "Content warning:
Nudity" label, or it matches the rules file's tags/keywords.

- A **video in a counted tweet** (or in a tweet it quotes) earns the **full rate**.
- **Browsing** earns the **0.5x** rate while a counted tweet is **on screen** and you're active.
- The flag is read by `page/x-reader.js`, a small script in the X page that reads the tweet data
  X already loads (its GraphQL replies). X doesn't document this data format; GBuddy looks for
  `sensitive_media_warning.adult_content` on each tweet's media. If X changes it, flagged tweets
  will stop counting (the Debug panel / rule line shows "X adult_content flag" when it works).

### Bluesky

> **Disclaimer (shown in the popup):** progress is only tracked for posts labeled **porn**,
> **sexual** or **nudity**, by the poster or Bluesky's moderation.

- Works like X: a labeled post's video earns the full rate; browsing earns 0.5x while a labeled
  post is on screen. Which labels count is `platforms.bluesky.adultLabels`.
- `page/bsky-reader.js` reads each post's labels from the feed data Bluesky loads (its documented
  label values; violence (`graphic-media`) doesn't count, and removed (negated) labels are ignored).

### Tumblr

> **Disclaimer (shown in the popup):** progress is only tracked for posts with Tumblr's
> **Mature / Sexual themes** community label.

- Works like X: a labeled post's video earns the full rate; browsing earns 0.5x while one is on
  screen.
- Tumblr's community labels are **not in its public API docs**, so detection is partly a guess:
  - Tumblr's **mature-content cover** on the post (`warningLabel`). It only appears if your Tumblr
    settings blur labeled posts; a post seen with it keeps counting after you click it away.
  - **Label-like fields** in the post data Tumblr loads (`page/tumblr-reader.js`, words matched by
    `adultLabelPattern`). To confirm the real field, open DevTools on Tumblr and run
    `__gbuddyTumblrFieldsSeen` in the console: it lists the label-like field names it has seen.

### Sites that decide for themselves

Wherever the site itself decides what's adult (X, Bluesky, Tumblr, Reddit, Discord), the popup's
"This page" card shows a disclaimer saying exactly what GBuddy looks for. The text lives in the rules
file (`platforms.<site>.disclaimer`).

### Discord

Discord counts only inside **age-restricted (NSFW) server channels** (threads take their parent
channel's setting); direct messages never count.

- **Any video** in such a channel earns the **full rate**; **browsing** earns **0.5x** while active.
- Discord sends channel data over a compressed live connection, so `page/discord-reader.js` reads
  the channel's `nsfw` flag from Discord's own in-page data, the way Discord client mods do.
  **Discord's terms don't allow client modifications**; this only reads, but it relies on Discord
  internals that may change. If it can't find the data, the rule line says why.
- The answer is cached per channel on this device for 7 days (channel id and flag only).

### Reddit

Reddit counts **only inside NSFW subreddits**:

- **Videos** in a post count at the **full rate**, one video per post (titled with the post title).
  This includes videos in **crossposts**, which are counted as the original post. New Reddit draws
  its players inside shadow DOM; GBuddy searches inside it for videos, posts and promoted posts.
- **Scrolling** the subreddit (when no video is playing) counts like a comic site: **0.5x**, only
  while you've scrolled within the last 30 s.
- Whether a subreddit is NSFW is decided only by the extension, in this order: Reddit's NSFW
  warning on the page or every post on the page marked NSFW; **Reddit's own over-18 flag**
  (`about.json`, with your own session, also from the background worker if the page's request
  fails; a redirect to Reddit's over-18 page counts as NSFW); the page again a few seconds later.
  The page checks can only say "yes", never "no", and their selectors live in
  `platforms.reddit.nsfwSignals`. The answer is cached on this device for 7 days (subreddit name
  and flag only). If nothing decides, the popup's rule line says why
  ("couldn't confirm r/… is NSFW (…)") and it retries after 2 minutes.
- Subreddits in `platforms.reddit.subreddits` always count; set `autoDetectNsfw` to `false` to
  count only those.
- The Reddit home feed, `r/all` style feeds of non-NSFW subreddits, and promoted posts never count.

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
| `test/activity-test.html` | Browsing activity: idle and faked input earn nothing; real clicks and keys do (drive with real input) |
| `test/comic-scroll-test.html` | Runs the real content script on a fake comic page to check the scroll rule |
| `extension/page/` | Small scripts that run inside the X and Discord pages to read data only the page can see |
| `test/post-flag-test.html` | Bluesky / Tumblr page readers + content script with the real rules (`?site=bluesky|tumblr&post=N`) |
| `test/x-flag-test.html` | X page reader + content script on a fake timeline with a made-up X data reply (`?case=clean` too) |
| `test/discord-test.html` | Discord page reader with a fake channel store (`?ch=nsfw|sfw|thread|dm|nostore`) |
| `test/crosspost-test.html` | A crosspost whose player is inside shadow DOM, next to a promoted post |
| `test/gif-video-test.html` | GIF vs video on a GIF site or its embedded player (`?where=site|embed&clip=gif|video`) |
| `test/reddit-check-test.html` | The subreddit NSFW check with Reddit's reply faked (`?case=json`, `page`, `redirect`, `fail`) |
| `test/reddit-flow-test.html` | Runs the real content script on a fake NSFW subreddit: video at full rate, then scrolling |
| `test/gif-meta-test.html` | Muted embedded GIF-site clip decided by the site's own clip data (`?clip=sound|silent`) |
| `test/preview-test.html` | Hover preview on a listing page (`?case=preview`) vs a main player (`?case=main`) |
| `test/ad-flow-test.html` | Runs the real content script on a fake player with a pre-roll ad, then content |

### Rules file format

- `domains`: any playing video on these hosts (and their subdomains) counts.
- `platforms.reddit.subreddits`: extra subreddit names (without `r/`) that always count, on top
  of subreddits Reddit flags as NSFW (`autoDetectNsfw`).
- `gifs.domains`: GIF-only sites, counted like comic sites.
- `ads.containerSelectors`: page elements (like promoted posts) whose videos are always ads.
- `platforms.<x|bluesky|tumblr|telegram|discord>`: `tags` (hashtags) and `keywords`
  (whole words/phrases) matched against the post around the video; one match is enough.
  `postSelector` / `textSelector` say where the post and its text are in the page.
- `tagLabels`: words that introduce a video's tags on the page ("Tags", "Categories"). Only links
  that come after one of these labels are read as tags; labels inside a header, footer, nav menu
  or link are ignored.
- `siteTagSelectors`: optional exact CSS selector per site (`"example.com": ".video-tags a"`)
  that replaces the label search on that site, for sites where the label search picks up junk.
- `events`: `{ "domain": "example.com", "date": "YYYY-MM-DD", "multiplier": 2 }` (UTC date).
