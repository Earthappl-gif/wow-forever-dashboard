# WoW Forever dashboard

A dashboard for the officers of a World of Warcraft: Forever guild (EU): the roster and who joined or left, raid readiness, crafters, and the most profitable crafts on the Auction House right now. The guild is the one named in `guild.txt`.

## What it shows

- Three menu groups: Home, Market (Best crafts, Deals, Shopping list, Auction House, Specializations) and Guild (Overview, Members, Raid ready, Crafters, Joined and left, Officers). Press `/` to search pages, guild members, recipes and items.
- Home: alerts (profitable crafts and prices you watch), the latest WoW Forever patch notes (class and ability changes apart from the rest, read from Blizzard's forum posts at every refresh), who joined and left lately, and your guild in numbers.
- Members (Guild): one list with search, filters and sorting, also for former members. Click a name anywhere for a profile with gear, professions, raid bosses killed, Tier 0.5, history and your note.
- Raid ready (Guild): every level 60 member by gear score, with the ones above 740 on top. You can pick another limit. The score uses the formula of the GearScore add-ons (`scripts/gear-score.mjs`). Blizzard's API has no item levels at the moment, so they are read once per item from Wowhead. The Overview shows how many are ready per class. The button "Level 50 to 59" shows who is coming up: levels gained, new gear, dungeon boss kills and last login of the last 7 days, with role and gear score. Click someone to see what they wear, with the item level and score per item. From level 50, gear, role and gear score follow about 15 minutes after a logout; below that within 6 hours.
- Roles: every member is shown as tank, healer or DPS: what they play most in dungeons and raids (`scripts/roles.mjs`). Blizzard doesn't tell which talents someone used for a boss, so every logout after a dungeon or raid counts once, with the talents and gear (defense or healing) of that moment. Solo play and PvP don't count. A question mark means not sure yet: fewer than 2 of those logouts, or less than three quarters agree. The role filter "Not sure yet" lists them. Open someone's profile to correct a role. Without the officer sheet that correction stays in your browser.
- Attendance (button on Raid ready): how many guild raids each level 60 member was in, and who was in each raid. Blizzard doesn't tell who raided together, so 5 or more members who went into the same raid within 30 minutes of each other count as a guild raid (`scripts/attendance.mjs`). It starts on the day it was added, plus the last raid before that.
- Crafters (Guild): search any recipe and see who in the guild knows it, last online first, with the materials and a request to copy into the game. It also lists recipes nobody knows yet. Known recipes come from each member's profile (level 10 and up).
- Joined and left (Guild): who joined and left your guild, by the date it was first seen. Blizzard only shows the current roster, so the Start dashboard window compares it every 10 minutes and keeps the history in `%LOCALAPPDATA%\WoWForeverDashboard\guild-history.json` (never committed). The history starts on the day you install this version.
- Guild overview (Guild): members per level and class, and guild size over time. Click a number or bar to see those members. You choose after how many days someone counts as inactive. Blizzard hides logins below level 10.
- Officers (Officers tab): a weekly summary to copy into chat (joined, left, levelled up, went inactive, new gear), the roster by player with linked alts, gear history per member with dates, who joined and left, members to promote, a progress board (raid readiness with missing enchants, Tier 0.5, professions), kick candidates and recruits.
- Backup (at the bottom of the Officers tab): **Save a backup** puts everything you typed by hand (watchlist, shopping list, officer notes, recruits, linked alts, Keep list) in one file, and **Restore a backup** adds it to another browser. Anyone who has the file can read it.
- How old the data is, at the top of every page that shows it, with a warning when the refresh seems to have stopped (after 60 minutes, or 30 on your PC). The page reloads itself once you have not touched it for 5 minutes, and keeps your filters and place.
- Alerts (Home): a recipe someone in the guild knows that makes at least the profit you set, and items on your watchlist that pass your price. The watchlist and price history (24 hours to since launch) are on the Auction House tab, kept in your browser only.
- "Best craft right now": pick any profession in the dropdown and see its recipes ranked by profit (sale price minus the 5% AH cut minus materials), for the Horde, Alliance or Blackwater Auction House on the PvP ruleset. Search any craft or item to see its profit too, in every profession, also when nobody in the guild knows the recipe or it loses money. Prices: [Data by Umbral Market](https://umbralmarket.com/forever), refreshed hourly from Blizzard.
- Deals (Market): items that are at least 20% cheaper right now than on a normal day this week, and that really sell.
- Shopping list (Market): pick what you want to make and get all materials added up, what to buy where, and the cost. Kept in your browser only.

## Web version

The page is published at https://earthappl-gif.github.io/wow-forever-dashboard/. A GitHub job (`.github/workflows/pages.yml`, started by `timer.yml`) runs about every 15 minutes, also while your PC is off. It fetches the roster and members of the guild in `guild.txt`, updates the guild history (who joined, left or was renamed) and republishes the page with the Guild and leatherworking pages.

**The data is locked with a password.** Free GitHub Pages needs a public repository, so anyone can open the page and download its files. The job therefore encrypts all fetched data (guild roster, joins and leaves, last logins, gear and professions) with the shared password, on the page and on the `data` branch (AES-256-GCM, key from the password with PBKDF2). The page asks for the password and decrypts in the browser; "Remember on this device" keeps the key there until you press **Lock**.

What that means:

- Everyone with the password can read everything. There are no separate accounts, and you can't see who used it.
- Strangers can still download the locked files and guess at them, so the password must be long: at least 12 characters, for example four or five random words. A shorter one is refused.
- The code, `guild.txt` and the Actions log (guild name, member counts) stay public. Never print member names in the log.
- Your Blizzard Client ID and secret and the password stay in encrypted repository secrets and never go into the page.

To change the password (for example when an officer leaves): add the current one as the secret `DASHBOARD_PASSWORD_OLD`, change `DASHBOARD_PASSWORD` to the new one, and run **Actions > Refresh dashboard**. When it is green, delete `DASHBOARD_PASSWORD_OLD`. Everyone then needs the new password. If you skip the old one, the run stops and nothing is lost.

If Blizzard sends only part of the guild roster (a fifth of the members or more are suddenly missing), nobody is marked as left until it has lasted 3 hours. Someone who leaves keeps their gear and level history for 30 days, in case they come back. The Start dashboard window on your PC does not have this check.

The histories are kept in `guild-history.json`, `guild-logins.json`, `guild-details.json`, `guild-activity.json` and `guild-raids.json` on the `data` branch: one commit per day, so an older day can be recovered. `progress-history.json` is the history of single characters from an older version: it is kept but no longer updated. It is separate from the history the Start dashboard window keeps on your PC.

Turn it on once:

1. **Settings > Secrets and variables > Actions > New repository secret**: add `BLIZZARD_CLIENT_ID`, `BLIZZARD_CLIENT_SECRET` and `DASHBOARD_PASSWORD` (the password you share with your officers).
2. **Settings > General**, at the bottom: change the visibility to **Public**.
3. **Settings > Pages**: under **Source**, choose **GitHub Actions**.
4. **Actions > Refresh dashboard > Run workflow**. After a minute or two the page is live.

GitHub's own schedule proved unreliable, so **Refresh timer** (`timer.yml`) starts each refresh and then queues itself for the next round. If the page stops refreshing, click **Run workflow** on *Refresh dashboard* once: that also restarts the timer. To stop the refreshes, disable both workflows in the **Actions** tab.

Optional: under **Settings > Environments > refresh-timer**, set a **Wait timer** of 14 minutes. GitHub then does the waiting itself instead of keeping a machine busy.

### Shared officer notes (optional)

1. Make a Google Sheet with these words in the first row, one per column: `Name`, `Type`, `Note`, `Officer`.
2. **Share**: add your officers as editors, and set **General access** to **Anyone with the link**, **Viewer**.
3. Copy the sheet's address and save it as the repository secret `OFFICER_SHEET_URL`.

Write a member's full name (first name and surname). The type `Keep` takes someone off the kick list, `Recruit` is for someone you want to invite, `Alt` links an alt to a main character (write the main's full name in `Note`), `Role` sets someone's role (write tank, healer or dps in `Note`), and `Invited` records who invited a member: put the inviter in the `Officer` column. The Guild tab then shows "Invited by" under the name. Anyone who has the sheet's link, or the dashboard password, can read the notes. Without a sheet, notes stay in your own browser.

### Who invited whom, automatically (optional)

Blizzard's website data has no inviter, but the game keeps the last 100 guild events on its server, also from while you were offline. The small add-on in `guild-invites/` reads that log whenever you play, and Windows sends new invites to the tab `Invites` of the officer sheet after you log out.

1. In the officer sheet: **Extensions > Apps Script**. Replace what is there with the text of `guild-invites/sheet-script.gs` and save.
2. **Deploy > New deployment**, type **Web app**, execute as **Me**, access **Anyone**. Copy the web app address, and keep it to yourself: whoever has it can add rows to that tab.
3. Double-click `guild-invites/Install guild invites.bat` and paste the address.
4. Restart the game, log in and log out once.

`%LOCALAPPDATA%\WoWForeverDashboard\guild-invites.log` shows the last result. **Remove guild invites.bat** undoes it. If more than 100 guild events happen between two of your logins, the oldest are lost.

## Setup on your PC (Windows, optional)

1. Create a free client at [develop.battle.net](https://develop.battle.net/access/clients). Any name works; leave the redirect URL empty.
2. Download this repository (green **Code** button, **Download ZIP**), then right-click the zip and choose **Extract All**.
3. Double-click **Start dashboard**. The first time, paste your Client ID and Client secret into the black window.

Your ID and secret are saved only on your PC (`%APPDATA%\wow-forever-dashboard.xml`, encrypted by Windows) and are sent only to Blizzard. Never commit them to this repository.

## Daily use

Double-click **Start dashboard**. Keep the black window open (minimised): it fetches your guild's roster every 10 minutes, and the page reloads itself.

The launcher copies the page to a fixed folder, so the address in your browser is always the same and you can bookmark it:

`file:///C:/Users/<you>/AppData/Local/WoWForeverDashboard/index.html`

The black window prints your exact address. It also puts two shortcuts on your desktop: **WoW Forever dashboard** starts the black window, and **WoW Forever dashboard page** opens the newest page in your browser.

To follow another guild, change the name in `guild.txt`, next to **Start dashboard**.

## Files

| File | What it does |
| --- | --- |
| `Start dashboard.bat` | What you double-click. Runs the launcher. |
| `start-dashboard.ps1` | Gets a Blizzard token, fetches the guild roster, writes `data.js`, opens the page. |
| `wow-forever-dashboard.html` | The dashboard page. Also fetches Auction House prices from Umbral Market. |
| `lw-specializations.html` | The Leatherworking specializations page: all recipes per specialization, and the ones that need none. The recipe lists are typed in the page itself. |
| `guild.txt` | The name of your guild, as the game shows it. |
| `t05.json` | The steps of the Tier 0.5 quest chain. |
| `scripts/fetch.mjs` | The web version's fetcher, run by GitHub every 15 minutes. Also keeps the guild history. People who left are looked up once every 28 days; whoever no longer exists at Blizzard is removed, as Blizzard's API rules ask. |

`data.js` is generated on your PC and is not stored in this repository. The member details and last logins are made by the web version only; the page on your PC loads them from there, and asks for the web version's password once. The rest of the page on your PC needs no password.

To test a change without publishing it, run the workflow from another branch: it fetches and builds, but saves and publishes nothing.
