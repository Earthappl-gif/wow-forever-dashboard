# WoW Forever dashboard

One page that shows your World of Warcraft: Forever characters (EU) and the most profitable leatherworking crafts on the Auction House right now.

## What it shows

- Each character: picture, level, race and class, guild, professions with skill, gear in quality colours, honorable kills and PvP rank.
- Guild history (Guild tab): who joined and left your guild, newest members by the date they were first seen, and a name search that also finds former members. Blizzard only shows the current roster, so the Start dashboard window compares it every 10 minutes and keeps the history in `%LOCALAPPDATA%\WoWForeverDashboard\guild-history.json` (never committed). The history starts on the day you install this version.
- "Best leatherworking craft right now": every leatherworking recipe ranked by profit (sale price minus the 5% AH cut minus materials), for the Horde, Alliance or Blackwater Auction House on the PvP ruleset. Prices: [Data by Umbral Market](https://umbralmarket.com/forever), refreshed hourly from Blizzard.

## Web version

The page is published at https://earthappl-gif.github.io/wow-forever-dashboard/. A GitHub job (`.github/workflows/pages.yml`) runs about every 15 minutes, also while your PC is off. It fetches the characters in `characters.txt` and their guild roster, updates the guild history (who joined, left or was renamed) and republishes the page with the Guild, BiS and leatherworking pages.

**The web page is public.** Anyone with the address can see your characters, gear and the guild history. Free GitHub Pages needs a public repository, so the code and the guild history on the `data` branch are public too. Your Blizzard Client ID and secret are not: they stay in encrypted repository secrets and never go into the page.

The guild history is kept in `guild-history.json` on the `data` branch: one commit per day, so an older day can be recovered. It is separate from the history the Start dashboard window keeps on your PC.

Turn it on once:

1. **Settings > Secrets and variables > Actions > New repository secret**: add `BLIZZARD_CLIENT_ID` and `BLIZZARD_CLIENT_SECRET`.
2. **Settings > General**, at the bottom: change the visibility to **Public**.
3. **Settings > Pages**: under **Source**, choose **GitHub Actions**.
4. **Actions > Refresh dashboard > Run workflow**. After a minute or two the page is live.

GitHub can start a scheduled run a few minutes late, and pauses the schedule if the repository has had no activity for 60 days (it emails you; one click on **Enable workflow** restarts it).

## Setup on your PC (Windows, optional)

1. Create a free client at [develop.battle.net](https://develop.battle.net/access/clients). Any name works; leave the redirect URL empty.
2. Download this repository (green **Code** button, **Download ZIP**), then right-click the zip and choose **Extract All**.
3. Double-click **Start dashboard**. The first time, paste your Client ID and Client secret into the black window.

Your ID and secret are saved only on your PC (`%APPDATA%\wow-forever-dashboard.xml`, encrypted by Windows) and are sent only to Blizzard. Never commit them to this repository.

## Daily use

Double-click **Start dashboard**. Keep the black window open (minimised): it fetches your characters every 10 minutes, and the page reloads itself.

The launcher copies the page to a fixed folder, so the address in your browser is always the same and you can bookmark it:

`file:///C:/Users/<you>/AppData/Local/WoWForeverDashboard/index.html`

The black window prints your exact address. It also puts two shortcuts on your desktop: **WoW Forever dashboard** starts the black window, and **WoW Forever dashboard page** opens the newest page in your browser.

To add or remove characters, edit `characters.txt` in that same folder (`%LOCALAPPDATA%\WoWForeverDashboard`): one full name (first name and surname) per line.

## Files

| File | What it does |
| --- | --- |
| `Start dashboard.bat` | What you double-click. Runs the launcher. |
| `start-dashboard.ps1` | Gets a Blizzard token, fetches your characters, writes `data.js`, opens the page. |
| `wow-forever-dashboard.html` | The dashboard page. Also fetches Auction House prices from Umbral Market. |
| `bis-tracker.html` | Your Enhancement Shaman BiS Tracker as a page of the dashboard. It ticks off the gear your Shaman is wearing. |
| `lw-specializations.html` | Your Leatherworking specializations page. |
| `characters.txt` | Your character names. |
| `scripts/fetch.mjs` | The web version's fetcher, run by GitHub every 15 minutes. Also keeps the guild history. |

`data.js` is generated on your PC and is not stored in this repository.
