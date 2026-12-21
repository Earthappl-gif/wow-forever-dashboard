// Web version of the Start dashboard launcher. Runs in GitHub Actions every 15 minutes.
// Fetches every character in characters.txt from Blizzard's WoW Forever API, updates the guild
// history, and builds the site/ folder that GitHub Pages publishes.
// Needs BLIZZARD_CLIENT_ID and BLIZZARD_CLIENT_SECRET (repository secrets).
// HISTORY_FILE (default history/guild-history.json) is the guild history kept between runs;
// the workflow loads it from, and saves it to, the "data" branch.
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, existsSync, renameSync } from 'node:fs';
import { dirname } from 'node:path';

const region = 'eu', locale = 'en_GB';
const id = process.env.BLIZZARD_CLIENT_ID, secret = process.env.BLIZZARD_CLIENT_SECRET;
const histFile = process.env.HISTORY_FILE || 'history/guild-history.json';
if (!id || !secret) { console.error('Missing BLIZZARD_CLIENT_ID or BLIZZARD_CLIENT_SECRET repository secret.'); process.exit(1); }

const tr = await fetch('https://oauth.battle.net/token', {
  method: 'POST',
  headers: { Authorization: 'Basic ' + Buffer.from(id + ':' + secret).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' },
  body: 'grant_type=client_credentials',
});
if (!tr.ok) { console.error('Blizzard refused the client ID or secret: ' + tr.status); process.exit(1); }
const { access_token } = await tr.json();

async function call(path, ns) {
  try {
    const r = await fetch(`https://${region}.api.blizzard.com${path}?namespace=${ns}-forever-${region}&locale=${locale}`, { headers: { Authorization: 'Bearer ' + access_token } });
    return { status: r.status, data: r.ok ? await r.json() : null };
  } catch (e) {
    return { status: 0, data: null };
  }
}

// ---------- Characters ----------
const names = readFileSync('characters.txt', 'utf8').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
const chars = [];
let problem = null;
for (const name of names) {
  const slug = encodeURIComponent(name.toLowerCase().replace(/\s+/g, '-'));
  const p = await call(`/profile/wow/character/${slug}`, 'profile');
  const c = { name, status: p.status, prof: p.data };
  if (p.status === 200) {
    const [equip, profs, pvp, media] = await Promise.all(['equipment', 'professions', 'pvp-summary', 'character-media'].map(x => call(`/profile/wow/character/${slug}/${x}`, 'profile').then(r => r.data)));
    Object.assign(c, { equip, profs, pvp, media });
    console.log(`${name}: OK, level ${p.data.level}`);
  } else {
    console.log(`${name}: Blizzard answered ${p.status}`);
    if (p.status !== 404) problem = `Blizzard answered ${p.status} for ${name}.`;
  }
  chars.push(c);
}

// ---------- Guild roster history ----------
// Same format and rules as the Start dashboard window (start-dashboard.ps1): Blizzard only shows who
// is in the guild right now, so every run compares the roster with the last one and writes down who
// joined, left or was renamed. A failed or empty roster never counts as everyone leaving.
function readHistory() {
  if (existsSync(histFile)) {
    const text = readFileSync(histFile, 'utf8').replace(/^\uFEFF/, '');
    let h;
    try { h = JSON.parse(text); } catch { h = null; }
    if (h && Array.isArray(h.guilds)) return h;
    // Never throw a history away: stop instead of starting a new one over it.
    console.error(`${histFile} could not be read. Fix or remove it on the data branch.`);
    process.exit(1);
  }
  return { version: 1, guilds: [] };
}

const ev = (type, m, now, after) => ({ t: now, after, type, id: m.id, name: m.name, oldName: null, level: m.level, classId: m.classId, rank: m.rank });

const guildPaths = new Map();
for (const c of chars) {
  const g = c.status === 200 && c.prof && c.prof.guild;
  if (!g) continue;
  let path = null;
  if (g.key && g.key.href) { try { path = new URL(g.key.href).pathname; } catch { } }
  if (!path && g.realm && g.realm.slug && g.name) path = `/data/wow/guild/${g.realm.slug}/${String(g.name).toLowerCase().trim().replace(/\s+/g, '-')}`;
  if (path) guildPaths.set(path.replace(/\/+$/, ''), String(g.name));
}

const hist = readHistory();
const now = new Date().toISOString();
const errors = [];
for (const [path, gname] of guildPaths) {
  const r = await call(`${path}/roster`, 'profile');
  const list = (r.status === 200 && r.data && Array.isArray(r.data.members)) ? r.data.members.filter(Boolean) : [];
  if (!list.length) {
    errors.push(`Could not read the roster of ${gname} (Blizzard answered ${r.status}).`);
    console.log(`Guild ${gname}: Blizzard answered ${r.status}, roster not checked this time`);
    continue;
  }
  let gh = hist.guilds.find(x => x.key === path);
  const first = !gh;
  if (first) {
    gh = { key: path, name: gname, since: now, lastCheck: null, count: 0, members: [], events: [] };
    hist.guilds.push(gh);
  }
  if (r.data.guild && r.data.guild.name) gh.name = String(r.data.guild.name);
  const after = gh.lastCheck;
  const byId = new Map((gh.members || []).map(m => [String(m.id), m]));
  const events = [...(gh.events || [])];
  const seen = new Set();
  let joined = 0, left = 0;
  for (const row of list) {
    const ch = row.character;
    if (!ch || ch.id === undefined || ch.id === null) continue;
    const key = String(ch.id);
    seen.add(key);
    const classId = ch.playable_class ? ch.playable_class.id : null;
    const raceId = ch.playable_race ? ch.playable_race.id : null;
    let m = byId.get(key);
    if (!m) {
      m = { id: ch.id, name: String(ch.name), level: ch.level, classId, raceId, rank: row.rank, firstSeen: now, lastSeen: now, leftAt: null, inGuild: true, before: first };
      byId.set(key, m);
      if (!first) { events.push(ev('join', m, now, after)); joined++; }
    } else {
      if (ch.name && m.name !== String(ch.name)) {
        const e = ev('rename', m, now, after);
        e.oldName = m.name; e.name = String(ch.name);
        events.push(e);
        m.name = String(ch.name);
      }
      if (ch.level !== undefined && ch.level !== null) m.level = ch.level;
      if (classId !== null) m.classId = classId;
      if (raceId !== null) m.raceId = raceId;
      m.rank = row.rank;
      m.lastSeen = now;
      if (!m.inGuild) { m.inGuild = true; m.leftAt = null; events.push(ev('join', m, now, after)); joined++; }
    }
  }
  for (const [key, m] of byId) {
    if (m.inGuild && !seen.has(key)) { m.inGuild = false; m.leftAt = now; events.push(ev('leave', m, now, after)); left++; }
  }
  gh.members = [...byId.values()].sort((a, b) => String(a.name).localeCompare(String(b.name)));
  gh.events = events;
  gh.lastCheck = now;
  gh.count = list.length;
  console.log(first ? `Guild ${gh.name}: ${list.length} members. History starts now.` : `Guild ${gh.name}: ${list.length} members, ${joined} joined, ${left} left since last check`);
}

function writeSafely(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path + '.tmp', text);
  renameSync(path + '.tmp', path);
}
if (guildPaths.size > 0 && errors.length < guildPaths.size) writeSafely(histFile, JSON.stringify(hist, null, 1) + '\n');

// ---------- Site ----------
mkdirSync('site', { recursive: true });
writeFileSync('site/data.js', 'window.WOWF_DATA = ' + JSON.stringify({ updatedIso: now, source: 'web', chars, problem }) + ';\n');
writeFileSync('site/guild.js', 'window.WOWF_GUILD = ' + JSON.stringify({ updatedIso: now, source: 'web', errors, guilds: hist.guilds }) + ';\n');
copyFileSync('wow-forever-dashboard.html', 'site/index.html');
for (const f of ['bis-tracker.html', 'lw-specializations.html']) if (existsSync(f)) copyFileSync(f, 'site/' + f);
writeFileSync('site/.nojekyll', '');
