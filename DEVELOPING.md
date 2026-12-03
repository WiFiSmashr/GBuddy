# Developing GBuddy

Notes for working on the extension and the server. For installing and using the extension, see the
[README](README.md).

The extension detects explicit playback and keeps sessions, tags and summaries on the device.
**XP is decided by the GBuddy server** (see [Server](#server)): the extension sends only counts of
seconds watched or browsed, never URLs, titles or sites. The XP the popup shows between heartbeats
is a local estimate that the server's number replaces.

After editing any extension file, click the reload ↻ icon on the GBuddy card on the extensions page
and refresh open tabs.

## How a second counts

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

## Debug panel

**Settings → Debug** shows a live panel in the popup: the XP rate being earned right now (XP/s and
XP/min), what's earning it (video, scrolling, GIF-site video) and the full breakdown (base rate,
streak and event bonuses, content rate, total multiplier, daily cap left). When nothing is
earning, it says why (no session, the last refused reason for this tab, or nothing playing or
scrolling). Kept in memory only.

## Hover previews never count as videos

On listed adult sites, the short clip that plays when you hover a thumbnail is not a video. It
earns no video credit (the time still counts as browsing if you're active), and the popup shows
"⏭️ Hover preview playing". A playing video is a preview if:

- it or a nearby container is **named like a thumbnail** (`preview`, `thumb`, `thumbnail`,
  `mediabook`, `teaser`, `hover`, ...); or
- it's **small, muted, without controls, and looping or 30 s or shorter**.

Being inside a link is deliberately not a sign on its own: embedded posts such as Reddit
crossposts sit inside links too. Settings are in `previews` in the rules file. This only applies to
sites on the rules list's adult-site groups, not to Reddit, X, Bluesky, Tumblr, Discord, GIF sites
(whose feeds autoplay muted videos).

## Ads never count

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

## Comic sites

Sites in the rules file's `comics.domains` count without any video:

- Time counts only while the user has **scrolled within the last 30 s** (`comics.activitySeconds`).
  Opening a page counts as activity, so the first 30 s of a new page count before any scroll.
- XP is **0.5x** (`comics.multiplier`) of what the time would normally earn, applied after the
  streak and event bonuses: a 7-day 2x streak earns 1x on a comic site.
- Comic time counts toward the session length, the 12 h daily cap and the 5-minute streak day.
- Each comic counts once per session; pages of the same comic (`/3`, `?page=3`) are one comic.
- Summaries show a 📖 comic count; with advanced stats on, the report names the comic read
  longest, and the Advanced stats page has a **Comics** tab (reading time, how far down the
  page you scrolled, pages viewed, tags). No screenshots for comics.

To add another comic site, add its domain to `comics.domains`.

## GIF sites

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

## X (Twitter)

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

## Bluesky

> **Disclaimer (shown in the popup):** progress is only tracked for posts labeled **porn**,
> **sexual** or **nudity**, by the poster or Bluesky's moderation.

- Works like X: a labeled post's video earns the full rate; browsing earns 0.5x while a labeled
  post is on screen. Which labels count is `platforms.bluesky.adultLabels`.
- `page/bsky-reader.js` reads each post's labels from the feed data Bluesky loads (its documented
  label values; violence (`graphic-media`) doesn't count, and removed (negated) labels are ignored).

## Tumblr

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

## Sites that decide for themselves

Wherever the site itself decides what's adult (X, Bluesky, Tumblr, Reddit, Discord), the popup's
"This page" card shows a disclaimer saying exactly what GBuddy looks for. The text lives in the rules
file (`platforms.<site>.disclaimer`).

## Discord

Discord counts only inside **age-restricted (NSFW) server channels** (threads take their parent
channel's setting); direct messages never count.

- **Any video** in such a channel earns the **full rate**; **browsing** earns **0.5x** while active.
- Discord sends channel data over a compressed live connection, so `page/discord-reader.js` reads
  the channel's `nsfw` flag from Discord's own in-page data, the way Discord client mods do.
  **Discord's terms don't allow client modifications**; this only reads, but it relies on Discord
  internals that may change. If it can't find the data, the rule line says why.
- The answer is cached per channel on this device for 7 days (channel id and flag only).

## Reddit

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

## Advanced stats (opt-in)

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
- **Storage:** this device only (`chrome.storage.local`, `unlimitedStorage`), recorded in incognito
  too if allowed. Turning advanced stats off deletes all of it at once.
- **How many sessions:** Settings → **Keep advanced stats for the last 5 / 10 / 25 / 50 / 100 /
  250 / 500 / 1,000 sessions, or all sessions (never delete)** (default 10,
  `profile.advancedKeep`; `0` = never delete). The limit is a count, applied when a session ends.
  Lowering it asks first, then deletes the older sessions' advanced data right away (their basic
  summaries stay); raising it can't bring deleted data back. Settings also shows how many
  sessions are stored and the space they use (`advancedUsage`).
- **Summaries list:** the extension keeps at least 10 summaries, or as many as this setting
  (all of them with never delete). Because that list can get long, `save()` only writes
  `summaries` when it changed (`summariesChanged()`), and the popup state carries only the
  newest 10 plus `summaryCount`; **Show all N sessions** fetches the rest with the
  `allSummaries` message.

## What decides whether a page counts

Only the rules file and the sites' own signals (Reddit's NSFW flag, X's adult-content flag, Bluesky
and Tumblr labels, Discord's age-restricted channels). There is no way for a user to mark a page or
site as explicit. The popup's **This page** card shows whether the page counts and which rule
matched. A site that is missing or wrongly listed is fixed in `extension/rules/rules.json`.

## Updating the rules

The extension downloads the rules from the server (`/v1/rules`) when the browser starts and about
once an hour, and saves the copy. A saved server copy stays in use, even when the server can't be
reached, until a newer download replaces it. The copy built into the extension is only used until
the server has been reached once. Settings shows which copy is in use and when it was downloaded.
A download that isn't a valid rules file is ignored, and a failed check is retried after 5 minutes.

To publish a rules update to everyone, without anyone reinstalling:

1. Edit `extension/rules/rules.json` and raise `"version"`.
2. From `server/`: `npm.cmd run deploy` (the server bundles that same file).
3. Commit and push, so the built-in copy matches.

Everyone has the new rules within about an hour.

## Server

A Cloudflare Worker with a D1 database, in `server/`. It stores only a random 10-digit ID, a hash
of the device secret, the display name, total XP and time, daily totals, current and longest streak, the running and longest session length, and
hourly time and session lengths for the last 7 days (for the rolling boards; older rows are deleted).

- **ID:** after the 18+ confirmation the extension asks the server for an ID and a secret, and the
  popup asks once for a display name (or Anonymous; changeable later in Settings → Account). The
  secret stays in the extension; the server keeps only its SHA-256 hash. Every call sends both over HTTPS.
- **Recovery code:** Settings → Account → **Copy recovery code** (`GB1-<id>-<secret>`). Pasting it
  under **Restore** in another browser or a fresh install brings the same ID and XP back.
- **Heartbeats:** about once a minute the extension sends the seconds counted since the last one,
  split into video (full rate) and browsing (half rate), plus the event `id` if one is running
  (never its domain: older copies of the extension sent the domain, which the server still accepts).
  The server credits at most the real time since the previous heartbeat (and at most 10 minutes in
  one), applies the daily 12-hour cap, the streak from its own daily totals, and the event only on
  its date, then answers with the totals. The user's totals, day, hour and season rows are written
  in one transaction (`env.DB.batch`), so they can't drift apart if a write fails partway. Each heartbeat carries a sequence number and a one-time
  nonce from the server, so repeated or copied heartbeats are refused. Starting a session on
  another device replaces the older session: only the newest one earns.
- **Display names** are set on the server: 3–20 characters (letters, numbers, spaces, `_ - .`), a
  basic word filter, no web addresses (`site.com`, `site dot com`, `www`) or phone numbers (7+
  digits), and one change a week (clearing back to Anonymous is always allowed).
- **New IDs** are limited to 10 per network per day. The network address is hashed with a secret
  salt and kept only for that day.
- **Request limits** (Cloudflare's rate limiting, checked before the database is touched):
  - **3 automatic requests per ID per minute:** the extension needs one heartbeat (or a profile
    refresh when no session is running) and one leaderboard call (every board and your ranks) a
    minute, so 3 leaves room for one more. The extension reuses the leaderboards for a minute
    however often the popup asks.
  - **10 clicked actions per ID per minute:** start/end session, name, hide, delete.
  - **120 requests per network address per minute**, everything included (people on one network
    share this). Rules downloads only count here.
  - Over a limit the server answers 429 with `retryIn: 60`, and the extension waits a minute;
    counted seconds aren't lost, they go with the next heartbeat.
  - These limits protect the database's daily allowance. Refused requests still count toward
    Cloudflare's 100,000 Worker requests a day; only a rate-limiting rule in front of the Worker
    (which needs a custom domain) would stop that.
- **Local days:** every request carries the device's time zone (`x-gbuddy-tz`, minutes east of
  UTC). The server stores it (`users.tz_offset`, changed at most once every 20 hours so it can't be
  flipped to squeeze extra days out of one) and splits days, the daily cap and streaks at the
  user's own midnight. Until an extension sends it, days are UTC.
- **Scripted accounts:** the server trusts the extension's seconds up to the real time that passed,
  so a script could send heartbeats around the clock. The 12 h daily cap limits what that earns,
  and an account that hits the cap on `FLAG_CAPPED_DAYS` (3) of the last 7 days gets
  `flagged = 1`: it keeps earning XP and levels privately but is left off every leaderboard
  (including the season) until that drops. It is worked out again on every heartbeat.
- **Message senders:** content scripts (running inside web pages) may only send the page messages
  (`tick`, `classify`, `pageMeta`, ...: `CONTENT_MESSAGES` in `background.js`). Everything else
  (recovery code, restore, reset, server address, settings) is refused unless it comes from the
  extension's own pages.
- **Reset everything** (Settings) deletes the ID's data on the server too, then makes a new ID.
- **Offline:** seconds wait in the extension and are sent when the server is reachable again, still
  limited to the real time since the last heartbeat that got through.

## Leaderboards

The popup has two tabs: **Goon** (everything above) and **🏆 Leaderboards**:

- **⭐ Level:** all time, ranked by XP (which decides the level). Rows show level and XP.
- **Medals:** in the combined `/v1/leaderboards` call, rows ranked 1 to 3 on any board get `medal`
  1, 2 or 3 for their rank on that board. `me.medal` (your name on the Goon tab) is your best
  top-3 placing on `level`, `time`, `streak` (current streak, not longest ever) or
  `sessionBest`. The popup turns that into an animated gold, silver or bronze name (`.medal-1` to `.medal-3` in
  `popup.css`; the animation stops for people who turn on reduced motion). The server finds the
  top 3 from IDs it keeps beside each board's rows; IDs are never sent.
- **Developer tag:** IDs listed in `DEV_IDS` (comma-separated) get `dev: true` on their rows
  and in `me`, and the popup shows a purple animated name (`.dev-tag`) in place of any medal
  color. IDs never leave the server: rows only carry the flag. `DEV_IDS` is a **Cloudflare
  secret**, so the IDs aren't in the repo. To change it, run
  `npx wrangler secret put DEV_IDS --env=""` in `server/` and enter the new list (it takes
  effect right away, no deploy needed). Locally, put `DEV_IDS=...` in `server/.dev.vars`
  (git-ignored); the `test` environment uses the made-up ID `1000000001`.
- **Others gooning right now:** the signed-in `GET /v1/leaderboards` reply has `me.othersLive`:
  users with a running session whose last heartbeat (or start) was in the last 3 minutes
  (`LIVE_WINDOW_MS`), not counting the caller or hidden users. Heartbeats come once a minute while
  time counts, so a paused or abandoned session drops out within 3 minutes. The popup gets it with
  the medal check (once a minute, no extra request) and shows it centered under the Start/End button: a pulsing red dot
  when it's above 0, gray at 0, hidden when unknown (not signed in, or an older server).
- **Level curve:** reaching level *L* takes `LEVEL_XP_SCALE × (L − 1)²` XP in total
  (`LEVEL_XP_SCALE = 27` in `core.js`; the server uses the same `levelForXp`). Level 50 is
  64,827 XP: 180 h of video with no streak bonus, or about 92 days at 1 h a day with a streak.
  Levels are worked out from XP, so changing the scale moves everyone's level but not their XP.
- **Level titles:** `levelTitle(level)` in `core.js` (50 titles, emoji per 5 levels; the README
  lists them all). Shown on the Goon tab and on Level board rows.
- **⏳ Session:** the longest single session, by counted time, with its title (💨 Speedrun ...
  👑 Goon God, from `tierFor` in `core.js`). Two boards: **All time** and **7 days** (sessions that
  ended, or are still running, in the last 7 days). The running session's length and the longest
  ever live on the user's row and are updated by each heartbeat, so this adds no database write per
  heartbeat. When a session ends, or a new one replaces it (the browser was closed without ending
  it), its length is filed in the `sessions` table, whose rows are deleted after 7 days. One
  session here is one server session; if the extension had to open a new server session partway
  (for example after another device took over), the two halves count separately.
- **🔥 Streak:** a day counts toward a streak once it has **5 minutes** of counted time (the user's
  local days, the same rule as the XP streak bonus). Two boards: **Current** (only streaks still alive, meaning
  the last qualifying day is today or yesterday) and **Longest ever**. The server updates both on
  the heartbeat that takes a day past 5 minutes. Migration `0004_streaks.sql` filled them in from
  the daily totals already stored.
- **⏱️ Time watched:** ranked by counted time, independent of XP (streak and event bonuses
  don't change it; browsing time counts as time, at its full length), with three windows:
  **All time**, **7 days** and **24 hours**. The 7-day and 24-hour boards are rolling: they count
  the current clock hour plus the 167 (or 23) hours before it, so they move forward an hour at a
  time. For them the server keeps counted seconds per user per hour, and deletes those hourly
  rows once they are more than 7 days old.

- **🏅 Season:** a season is one week, Monday 00:00 UTC to the next Monday, the same for everyone
  (`seasonKey` in `core.js`). Each user is in a league: 🟫 Bronze, ⬜ Silver, 🟨 Gold, 💠 Platinum,
  💎 Diamond (`users.league`, everyone starts in Bronze). The board ranks this week's XP inside your
  own league (`season_xp`, written by each heartbeat). When a season ends, the first request of the
  new week claims the rollover in `snapshot_meta` and applies it once: the top 20% of each league
  (by that week's XP) move up, the bottom 20% move down, and anyone in Silver or above who earned
  nothing that week moves down too (`leagueMoves` in `core.js`). `users.league_moved` (+1 / -1)
  lets the popup say "You moved up to Gold last week!". Season rows older than the last season are
  deleted. The popup shows promotion rows with a green edge and relegation rows with a red one, and
  your league and place on the Goon tab.

Each board shows the top 10 (display name or "Anonymous", never IDs) and your own rank, even
outside the top 10. Boards refresh about once a minute.

**How ranks scale:** working out "your rank" used to count every user on every board for every
popup, every minute (about 20 queries, most of them reading the whole `users` or `hours` table).
Now every board's full ranking is built into one **snapshot** at most once per
`RANK_SNAPSHOT_SECONDS` (300) for the whole service: whoever finds it stale claims the rebuild in
`snapshot_meta`, reads each table once, and stores the sorted `[id, score, created_at]` lists in
`board_snapshots` (in chunks of 20,000, under D1's row size limit). Everyone else reads those few
rows, keeps them in memory, and finds their rank with a binary search, using their own score as it
is right now. The top-10 rows read the listed users fresh, so hiding, names and levels show up
at once. Database reads now grow with the number of users every 5 minutes, not with the number of
open popups. The test server uses `RANK_SNAPSHOT_SECONDS = 0`: a fresh, exact snapshot on every
request. Everyone with XP is listed by default;
Settings → Account → **Show me on the leaderboards** off hides you from every board while you keep
earning XP and levels.

While **Debug** is on, Settings shows **Server address**, to point the extension at another server.
Each server address has its own ID.

### Run the server locally

Needs Node.js. In PowerShell, from `server/`:

```powershell
npm.cmd install
npm.cmd run db:local
npm.cmd run dev
```

The API is then at `http://127.0.0.1:8787`. The extension uses the live server by default; to use
the local one, turn on Debug and enter that address under Settings → Server address.
`server/scripts/dev.cmd` does the same in one step.

### Deploy

The live API is `https://gbuddy-api.gbuddy-server.workers.dev` (database `gbuddy` on Cloudflare D1).
From `server/`, after `npx.cmd wrangler login`:

```powershell
npm.cmd run db:remote
npm.cmd run deploy
node scripts/smoke.mjs
```

`db:remote` applies new files in `migrations/`; `deploy` publishes the Worker; `smoke.mjs` checks the
live server with a throwaway ID that it deletes. The `IP_SALT` secret is set once with
`npx.cmd wrangler secret put IP_SALT`.

### Server tests

Start the test server (`server/scripts/dev-test.cmd`: port 8788, a fresh database on each start,
the `test` settings from `wrangler.jsonc` with short limits and high request limits), then run
`npm.cmd test` in `server/` (`node --test test/*.test.mjs`; Node 22 no longer accepts a bare
folder there). GitHub Actions runs the same server tests and the `core.js` browser tests
(`test/tests.html`, in headless Chrome) on every push and pull request (`.github/workflows/ci.yml`).

On Windows, keep the repository in a short path (for example `C:\GBuddy`): deep inside a long
folder path, local D1 fails with `internal error; reference = ...` because the database file's
path gets too long. It covers the API and also runs the real `background.js` with fake
Chrome APIs against the server (`test/_harness.mjs`).

To test the real request limits, also start `server/scripts/dev-limits.cmd` (port 8789); the limit
tests are skipped without it. `$env:GBUDDY_LONG = "1"` adds a 2.5-minute test of normal use at the
real heartbeat pace, which must never be refused.

### API

| Call | What it does |
| --- | --- |
| `POST /v1/register` | New ID and secret |
| `GET /v1/me` | XP, level, today, current and longest streak, name |
| `POST /v1/name` | Set or clear the display name |
| `POST /v1/session/start`, `/v1/session/end` | Open or close the one active session |
| `POST /v1/heartbeat` | Seconds since the last heartbeat; answers with the new totals |
| `GET /v1/leaderboards` | Top 10 of every board (`level`, `time`, `time7d`, `time24h`, `streak`, `streakBest`, `sessionBest`, `sessionWeek`) and this week's `season` (top 10 of each league); with sign-in, also your ranks, medal and `othersLive` |
| `GET /v1/leaderboard?board=level\|time`, `/v1/leaderboard/me` | Older one-board calls, kept for older copies of the extension |
| `POST /v1/hidden` | Hide from or show on the leaderboards |
| `POST /v1/delete` | Delete this ID and its data |
| `GET /v1/rules` | The rules file |

Everything except register, rules and the leaderboards needs `Authorization: Bearer <id>.<secret>`.
There is no call that adds XP directly.

## Files

| Path | What it does |
| --- | --- |
| `extension/manifest.json` | Manifest V3 config |
| `extension/lib/core.js` | Pure shared logic: levels, streaks, multipliers, rule matching, keyword cleanup, summaries |
| `extension/content.js` | Runs in every frame; watches video playback and reads title/tags/post text |
| `extension/background.js` | Sessions, summaries, live XP estimate, and the server link (ID, heartbeats) |
| `extension/popup/` | Popup UI |
| `extension/rules/rules.json` | Detection rules (domains, subreddits, per-platform tags/keywords, events) |
| `extension/advanced/` | Advanced stats page (opt-in) |
| `extension/page/` | Small scripts that run inside the X, Bluesky, Tumblr, Discord and GIF-site pages to read data only the page can see |
| `extension/img/placeholder.svg` | Shown when a video's frame can't be captured |
| `extension/icons/` | Toolbar and extension icons (16, 32, 48, 128 px) |
| `server/src/index.js` | The API (Cloudflare Worker); uses `extension/lib/core.js` for the XP math |
| `server/src/names.js` | Display-name checks |
| `server/migrations/` | Database tables (D1) |
| `server/test/` | API tests and the end-to-end extension test |
| `test/tests.html` | Logic tests; serve with `test/serve.ps1` and open `http://localhost:8765/test/tests.html` |
| `test/popup-preview.html` | The real popup with fake data, for checking layout without loading the extension |
| `test/make-icons.html` | Redraws the icons; open it served by `test/serve.ps1` and save each PNG |
| `test/advanced-preview.html` | The Advanced stats page with fake data; open with `?id=1` (add `&comicsOnly` for a comics-only session) |
| `test/activity-test.html` | Browsing activity: idle and faked input earn nothing; real clicks and keys do (drive with real input) |
| `test/comic-scroll-test.html` | Runs the real content script on a fake comic page to check the scroll rule |
| `test/post-flag-test.html` | Bluesky / Tumblr page readers + content script with the real rules (`?site=bluesky\|tumblr&post=N`) |
| `test/x-flag-test.html` | X page reader + content script on a fake timeline with a made-up X data reply (`?case=clean` too) |
| `test/discord-test.html` | Discord page reader with a fake channel store (`?ch=nsfw\|sfw\|thread\|dm\|nostore`) |
| `test/crosspost-test.html` | A crosspost whose player is inside shadow DOM, next to a promoted post |
| `test/gif-video-test.html` | GIF vs video on a GIF site or its embedded player (`?where=site\|embed&clip=gif\|video`) |
| `test/reddit-check-test.html` | The subreddit NSFW check with Reddit's reply faked (`?case=json`, `page`, `redirect`, `fail`) |
| `test/reddit-flow-test.html` | Runs the real content script on a fake NSFW subreddit: video at full rate, then scrolling |
| `test/gif-meta-test.html` | Muted embedded GIF-site clip decided by the site's own clip data (`?clip=sound\|silent`) |
| `test/preview-test.html` | Hover preview on a listing page (`?case=preview`) vs a main player (`?case=main`) |
| `test/ad-flow-test.html` | Runs the real content script on a fake player with a pre-roll ad, then content |

## Rules file format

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
- `events`: `{ "id": "launch-week", "domain": "example.com", "date": "YYYY-MM-DD", "multiplier": 2 }`
  (`date` is the user's local date). The extension tells the server only the `id`, so give every
  event one: without it, the bonus shows locally but the server doesn't credit it.

## Releases

Pushing a tag such as `v0.3.0` runs `.github/workflows/release.yml`: it checks the tag matches
`manifest.json`'s version, zips the `extension/` folder and attaches it to a GitHub release
(`GBuddy-v0.3.0.zip`), so release zips no longer need to be committed to the repository.
