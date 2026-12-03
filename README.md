<p align="center">
  <img src="extension/icons/icon-128.png" alt="Goon Buddy logo" width="128" height="128">
</p>

<h1 align="center">Goon Buddy</h1>

<p align="center">
  <b>Level up while you watch.</b><br>
  A browser extension that turns your watch time into XP, levels, streaks and leaderboard ranks.
</p>

<p align="center">
  <img alt="Chrome extension" src="https://img.shields.io/badge/Chrome-extension-8b5cf6">
  <img alt="Manifest V3" src="https://img.shields.io/badge/Manifest-V3-ec4899">
  <img alt="18+ only" src="https://img.shields.io/badge/18%2B-only-ef4444">
</p>

> [!IMPORTANT]
> **This is a satire project.** It's for adults (18+) only.

<p align="center">
  <b><a href="#1-download">⬇️ Skip to download</a></b>
</p>

---

## How it works

1. **Start a session.** Open the Goon Buddy popup and click **Start Goon Sesh**. Just below the
   button, the Goon tab shows how many other people are gooning right now (a pulsing 🔴 red dot when anyone
   is, gray when nobody is). It never counts you, and people hidden from the leaderboards aren't
   counted either.

   <p align="center">
     <img src="docs/screenshots/0-start-sesh.png" width="328" alt="The top of the Goon tab: name, level, XP bar, streak goal and the Start Goon Sesh button">
   </p>

2. **Watch or browse.** On a supported adult site, a playing video earns XP at the full rate.
   Actively browsing (scrolling, clicking through galleries, reading comics) earns half the rate.
   Ads, hover previews and pages that aren't adult content earn nothing.

   <p align="center">
     <img src="docs/screenshots/1-goon-tab.png" width="328" alt="The Goon tab during a session: level, XP bar, streak goal and live session stats">
   </p>

3. **Level up.** XP raises your level, and each level has its own [title](#level-titles). Watching at least 5 minutes a day, several days in a row,
   builds a streak that multiplies your XP. A session ends by itself after 15 minutes with nothing counted, and you get
   a short summary of it, titled by its length: 💨 Speedrun (under 5 min), 🏃 Solid effort (up to
   30 min), 🏋️ Endurance mode (up to 1 h), 🏅 Marathon (up to 3 h), 🐉 Dragoon (up to 6 h) and
   👑 Goon God (over 6 h). Click **📋 Copy** on a summary to paste it anywhere and show off your
   session to your friends, or **🖼️ Card** to copy a share image of it instead (if your browser
   can't put images on the clipboard, it downloads the PNG).

   <p align="center">
     <img src="docs/screenshots/2-session-summary.png" width="328" alt="Example post-session summary: Endurance mode, 48 minutes, 6 videos, 2 comics, +2,880 XP and the top tags">
   </p>

4. **Climb the leaderboards.** The **🏆 Leaderboards** tab shows the top 10 by **Level**, by
   **Time watched** (all time, the last 7 days and the last 24 hours), by **Streak** (current and
   longest ever) and by longest **Session** (all time and the last 7 days), plus your own rank. The top 3 get
   [animated medal names](#leaderboard-medals). You pick a display name when you set up Goon Buddy, or
   stay **Anonymous**; you can change it any time in Settings. You can also hide yourself from the
   boards entirely.

   <p align="center">
     <img src="docs/screenshots/3-leaderboards.png" width="328" alt="The Level leaderboard with gold, silver and bronze names and level titles">
   </p>

## Ranks

### Level titles

Every level from 1 to 50 has its own title, shown under your name on the Goon tab and on the Level
leaderboard. The emoji changes every 5 levels. Past level 50 you keep **🌌 Goon Almighty**.

<details>
<summary><b>All 50 titles</b></summary>

| | Levels | Theme | Titles |
| --- | --- | --- | --- |
| 🐣 | 1–5 | Humble beginnings | 1. Goonling<br>2. Goon Peasant<br>3. Village Goon<br>4. Goon Farmhand<br>5. Goon Stablehand |
| 🛡️ | 6–10 | Adventurer | 6. Goon Squire<br>7. Goonie Adventurer<br>8. Wandering Goon<br>9. Goon Mercenary<br>10. Knight of the Round Goon |
| 🏹 | 11–15 | Heroes | 11. Goon Ranger<br>12. Goonslinger<br>13. Goon Rogue<br>14. Bard of the Lagoon<br>15. Goon Paladin |
| 🧙 | 16–20 | Magic | 16. Goon Apprentice<br>17. Goonchanter<br>18. Goonlock<br>19. Goon Necromancer<br>20. Goondalf the Grey |
| 🏰 | 21–25 | Nobility | 21. Goon Baron<br>22. Viscount Goonington<br>23. Earl of Goonshire<br>24. Duke of the Lagoon<br>25. Goon Regent |
| 🗡️ | 26–30 | Legends | 26. Goonslayer<br>27. Goonblade<br>28. Champion of Goonhold<br>29. Goon Warlord<br>30. Legendary Goon |
| 🐉 | 31–35 | Mythic beasts | 31. Dragoon Rider<br>32. Griffin Goon<br>33. Goonicorn<br>34. Goon Hydra<br>35. Goonzilla |
| 🔮 | 36–40 | Archmages | 36. Archgoon<br>37. Goon Oracle<br>38. High Goonmancer<br>39. Goondalf the White<br>40. Keeper of the Goon Tome |
| ☄️ | 41–45 | Cosmic | 41. Moon Goon<br>42. Goon Titan<br>43. Star-forged Goon<br>44. Goon Colossus<br>45. Eternal Goon |
| 🌌 | 46–50 | Ascended | 46. Goonlord<br>47. The Goonfather<br>48. Goon Overlord<br>49. Goon Ascended<br>50. Goon Almighty |

</details>

### Seasons and leagues

Every week (Monday 00:00 UTC to the next Monday) is a **season**. You play it in your **league**:
🟫 Bronze, ⬜ Silver, 🟨 Gold, 💠 Platinum or 💎 Diamond. Everyone starts in Bronze. The
**🏅 Season** board ranks the XP earned this week by everyone in your league. When the season
ends, the **top 20%** of each league move up one league and the **bottom 20%** move down (green
and red rows on the board show who's on track for which). If you earn nothing in a week, you drop a
league too. Your league and place this week show under your streak on the Goon tab.

### Leaderboard medals

The top 3 on every leaderboard get an animated name color for their place on that board:
**🥇 gold** for 1st, **🥈 silver** for 2nd and **🥉 bronze** for 3rd. From 4th place down, names
have no color.

Your own name on the Goon tab shows your best color from **Level**, **Time watched** (all time),
**Current streak** or **Longest session** (all time). Hiding yourself from the leaderboards also
hides your color.

The Goon Buddy developers always have a **💜 purple** name, everywhere, in place of any medal
color.

**Privacy:** what you watch never leaves your browser. The Goon Buddy server only receives counts
of seconds watched, never site names, page addresses or titles. (During a site event with a
bonus, it also learns that the event's bonus applies, by the event's name.) Days, streaks and
the daily cap follow your own time zone, which the extension sends for that. Time counts up to
**12 hours a day**; an account that hits that cap on 3 of the last 7 days looks like a script and is
left off the leaderboards (it still earns XP) until that drops. You get a random ID instead of an
account: no email, no password. Settings → Account has a **recovery code** that brings your
progress back on another browser, and **Reset everything** deletes your data from the server.

---

## Install

Goon Buddy isn't in the Chrome Web Store, so it's installed from this repository as an
"unpacked" extension. It takes about two minutes. It works in **Google Chrome** and other Chromium
browsers (**Microsoft Edge**, **Brave**, **Opera**, **Vivaldi**).

### 1. Download

Pick one of the two options. Either way, you end up with a folder that contains `manifest.json`:
that's the folder you'll load in step 2, called **your GBuddy folder** below.

#### Option A: Quick download (recommended)

**[⬇️ Download Goon Buddy](https://download-directory.github.io/?url=https%3A%2F%2Fgithub.com%2FWiFiSmashr%2FGBuddy%2Ftree%2Fmain%2Fextension)**

This downloads only the extension, so it's smaller and faster than the full repository.

> [!NOTE]
> This link uses [download-directory.github.io](https://github.com/download-directory/download-directory.github.io),
> a free third-party site that zips a single folder from GitHub in your browser. It isn't run by
> Goon Buddy. If you'd rather not use it, choose Option B.

1. Click the link above. The download starts by itself after a few seconds.
2. Find `WiFiSmashr GBuddy main extension.zip` in your Downloads folder and extract it:
   - **Windows:** right-click it → **Extract All…** → **Extract**.
   - **Mac:** double-click it.
3. Rename the extracted folder to `GBuddy` (optional, but easier to find) and move it somewhere
   it can stay, such as your Documents folder. This is your GBuddy folder.

#### Option B: Full download from GitHub

1. At the top of this page, click the green **<> Code** button, then **Download ZIP**.
2. Find `GBuddy-main.zip` in your Downloads folder and extract it (as in Option A).
3. Move the extracted `GBuddy-main` folder somewhere it can stay, such as your Documents folder.
   Your GBuddy folder is the **`extension`** folder inside it.

> [!IMPORTANT]
> Your browser loads Goon Buddy from this folder every time it starts, so **don't delete or move
> it** after installing.

### 2. Load it into your browser

1. Open a new tab and go to the extensions page:

   | Browser | Address |
   | --- | --- |
   | Chrome | `chrome://extensions` |
   | Edge | `edge://extensions` |
   | Brave | `brave://extensions` |
   | Opera | `opera://extensions` |

2. Turn on **Developer mode**. In Chrome it's the switch in the top-right corner; in Edge it's in
   the left sidebar.
3. Click **Load unpacked**. A folder picker opens.
4. Select your GBuddy folder (the one that contains `manifest.json`), then click **Select Folder**.
5. **GBuddy** appears in your list of extensions. If you get an error instead, check that you
   picked the folder that directly contains `manifest.json`.

### 3. Pin it and set it up

1. Click the puzzle-piece **Extensions** icon in the toolbar, then the pin 📌 next to GBuddy,
   so its icon stays visible.
2. Click the Goon Buddy icon and confirm that you're 18 or older.
3. Pick a display name for the leaderboards, or click **Stay Anonymous**. You can change it later
   in Settings → Account.
4. *Recommended:* open Settings → Account and click **Copy recovery code**. Keep the code somewhere
   safe: it's the only way to get your progress back if you reinstall.
5. *Optional:* to also count private windows, go back to the extensions page, click **Details** on
   GBuddy and turn on **Allow in Incognito** (Edge: **Allow in InPrivate**).

That's it. Open a supported site, click **Start Goon Sesh**, and start earning XP.

---

## Advanced stats (optional)

Advanced stats is an **opt-in mode** that records much more detail about each session, all kept
on your device. It's **off by default**. To turn it on, open Settings, switch on **Advanced
stats**, read the notice about what gets stored, tick the **I understand** box and click **Enable advanced
stats**.

### What you get

- **A richer session report.** Each session summary adds your **top 3 videos** by watch time,
  with links, and each one's **most replayed 15 seconds**. **Copy full report** copies the summary
  with those titles and links. The plain **Copy** button still copies only the basic summary.
- **An Advanced stats page for every session**, opened from its summary:
  - a **screenshot** of each video, taken about 10 seconds before you closed or switched away
    from it;
  - a **heat bar** showing which parts of each video you played most;
  - the **exact parts you watched**, in order, and how many times you replayed each part;
  - a **tag table**: every tag, with its videos and how long you watched it;
  - a **📖 Scrolling** tab for time spent browsing without a video (comics, GIFs, subreddits):
    reading time, how far down each page you scrolled, pages viewed and tags.
- **Your choice of history.** Keep advanced stats for your last **5 up to 1,000 sessions** (10
  by default), or for **all of them**, with automatic deletion turned off. Settings shows how
  many sessions are stored and how much space they use.

<p align="center">
  <img src="docs/screenshots/6-advanced-stats.png" width="720" alt="The Advanced stats page for a session: totals, each video's screenshot, replay heat bar and tags">
</p>

### How your data is handled

- Everything stays **on this device**, in this browser profile. None of it is sent to the Goon
  Buddy server or anywhere else.
- Sessions in **incognito windows** are recorded too, if you allowed Goon Buddy in incognito.
- Anyone who can open this browser profile can see it, **screenshots included**.
- **Copy full report** puts video titles and links on your clipboard, so be careful where you paste it.
- Deletion goes by **number of sessions, not time**: when a session ends and you're over your
  limit, the oldest one is deleted. With a limit of 10 and two sessions a day, that's about 5
  days of history. Choose **all sessions (never delete)** to keep everything; it keeps using
  more space until you delete it. Lowering the limit deletes the extra sessions right away,
  after asking.
- **Turning advanced stats off deletes all of it immediately.**
- Some sites block screenshots of their videos. Those videos show the Goon Buddy placeholder
  image instead.

---

## Updating

The list of supported sites updates by itself about once an hour. To get a new version of the
extension itself:

1. **Copy your recovery code** (Settings → Account) as a backup.
2. Download it again, the same way as in [step 1](#1-download).
3. Replace the contents of your existing GBuddy folder with the new files. Keep the folder in the
   same place.
4. On the extensions page, click the reload ↻ icon on the GBuddy card.

Your XP, level and name stay with your ID. If they ever go missing (for example, because the
extension was loaded from a different folder), open Settings → Account → **Restore** and paste
your recovery code.

## Uninstalling

Open Settings → **Reset everything** first if you want your data deleted from the server too.
Then go to the extensions page, click **Remove** on GBuddy, and delete your GBuddy folder.

## Troubleshooting

| Problem | Fix |
| --- | --- |
| No **Load unpacked** button | Turn on **Developer mode** on the extensions page. |
| "Manifest file is missing or unreadable" | You selected the wrong folder. Pick the folder that directly contains `manifest.json` (with Option B, that's the `extension` folder inside `GBuddy-main`). |
| The quick download doesn't start | Wait a few seconds; the site gathers the files first. If it still fails (GitHub sometimes limits how often it can be used), use Option B. |
| XP isn't going up | Make sure a session is running, and that the tab is visible (not minimized or behind other windows). The popup's **This page** card says whether the page counts. |
| The extension disappeared after a restart | Your GBuddy folder was moved or deleted. Load it again, then restore your progress with your recovery code. |

## For developers

How detection, the server and the leaderboards work, plus running, testing and deploying them: see
[DEVELOPING.md](DEVELOPING.md).
