# WoW Forever dashboard

One page that shows your World of Warcraft: Forever characters (EU) and the most profitable leatherworking crafts on the Auction House right now.

## What it shows

- Each character: picture, level, race and class, guild, professions with skill, gear in quality colours, honorable kills and PvP rank.
- Guild history (Guild tab): who joined and left your guild, newest members by the date they were first seen, and a name search that also finds former members. Blizzard only shows the current roster, so the Start dashboard window compares it every 10 minutes and keeps the history in `%LOCALAPPDATA%\WoWForeverDashboard\guild-history.json` (never committed). The history starts on the day you install this version.
- "Best leatherworking craft right now": every leatherworking recipe ranked by profit (sale price minus the 5% AH cut minus materials), for the Horde, Alliance or Blackwater Auction House on the PvP ruleset. Prices: [Data by Umbral Market](https://umbralmarket.com/forever), refreshed hourly from Blizzard.

## Web version

**Paused for now** (the repository is private). When turned on, the page is published at https://earthappl-gif.github.io/wow-forever-dashboard/. A GitHub job (`.github/workflows/pages.yml`) fetches the characters every 15 minutes and republishes it.

It needs two repository secrets, set once under **Settings > Secrets and variables > Actions**:

- `BLIZZARD_CLIENT_ID`
- `BLIZZARD_CLIENT_SECRET`

GitHub keeps them encrypted and hides them from logs; they are never written into the page.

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
| `scripts/fetch.mjs` | The web version's fetcher, run by GitHub every 15 minutes. |

`data.js` is generated on your PC and is not stored in this repository.
