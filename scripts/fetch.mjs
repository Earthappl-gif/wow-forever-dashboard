// Web version of the Start dashboard launcher. Runs in GitHub Actions every 15 minutes.
// Fetches every character in characters.txt from Blizzard's WoW Forever API, updates the guild
// history, and builds the site/ folder that GitHub Pages publishes.
// Needs BLIZZARD_CLIENT_ID, BLIZZARD_CLIENT_SECRET and DASHBOARD_PASSWORD (repository secrets).
// Everything it fetches is encrypted with that password, both on the page and on the data branch,
// because both are public. Never print guild members to the log: the Actions log is public too.
// HISTORY_FILE (default history/guild-history.json) is the guild history kept between runs;
// the workflow loads it from, and saves it to, the "data" branch. Next to it are
// progress-history.json (finished quests, boss kills and levels, with dates) and
// guild-logins.json (last login per guild member).
import { readFileSync, writeFileSync, appendFileSync, mkdirSync, copyFileSync, existsSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { webcrypto as crypto } from 'node:crypto';

const region = 'eu', locale = 'en_GB';
const id = process.env.BLIZZARD_CLIENT_ID, secret = process.env.BLIZZARD_CLIENT_SECRET;
const histFile = process.env.HISTORY_FILE || 'history/guild-history.json';
const progressFile = join(dirname(histFile), 'progress-history.json');
const loginsFile = join(dirname(histFile), 'guild-logins.json');
if (!id || !secret) { console.error('Missing BLIZZARD_CLIENT_ID or BLIZZARD_CLIENT_SECRET repository secret.'); process.exit(1); }

// ---------- Encryption ----------
// AES-256-GCM with a key made from the shared password (PBKDF2). The page does the same in the browser.
// The salt stays the same until the password changes, so a browser can remember the key.
const ITERATIONS = 600000, MIN_LENGTH = 12;
const password = (process.env.DASHBOARD_PASSWORD || '').trim().normalize('NFC');
const oldPassword = (process.env.DASHBOARD_PASSWORD_OLD || '').trim().normalize('NFC');
if (!password) { console.error('Missing DASHBOARD_PASSWORD repository secret. Nothing is published without it.'); process.exit(1); }
if (password.length < MIN_LENGTH) { console.error(`DASHBOARD_PASSWORD is too short: use at least ${MIN_LENGTH} characters.`); process.exit(1); }
const b64 = buf => Buffer.from(buf).toString('base64');
const keys = new Map();
function keyFor(pass, salt, iterations) {
  const k = [pass, salt, iterations].join('\n');
  if (!keys.has(k)) keys.set(k, crypto.subtle.importKey('raw', new TextEncoder().encode(pass), 'PBKDF2', false, ['deriveKey'])
    .then(base => crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: Buffer.from(salt, 'base64'), iterations }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])));
  return keys.get(k);
}
let salt = null;          // taken from the saved histories, or new
let startFresh = false;   // true when the data branch still holds something readable without the current password
async function encrypt(obj) {
  salt ??= b64(crypto.getRandomValues(new Uint8Array(16)));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await keyFor(password, salt, ITERATIONS), new TextEncoder().encode(JSON.stringify(obj)));
  return { encrypted: 1, salt, iterations: ITERATIONS, iv: b64(iv), data: b64(data) };
}
async function decrypt(box) {
  for (const pass of [password, oldPassword].filter(Boolean)) {
    try {
      const text = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: Buffer.from(box.iv, 'base64') }, await keyFor(pass, box.salt, box.iterations), Buffer.from(box.data, 'base64'));
      if (pass === password && box.iterations === ITERATIONS) salt ??= box.salt; else startFresh = true;
      return JSON.parse(new TextDecoder().decode(text));
    } catch { }
  }
  return null;
}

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
const raw = new Map();
let problem = null;
for (const name of names) {
  const slug = encodeURIComponent(name.toLowerCase().replace(/\s+/g, '-'));
  const p = await call(`/profile/wow/character/${slug}`, 'profile');
  const c = { name, status: p.status, prof: p.data };
  if (p.status === 200) {
    const [equip, profs, pvp, media] = await Promise.all(['equipment', 'professions', 'pvp-summary', 'character-media'].map(x => call(`/profile/wow/character/${slug}/${x}`, 'profile').then(r => r.data)));
    Object.assign(c, { equip, profs, pvp, media });
    // Not part of data.js: only the summary in progress.js goes to the page.
    const [quests, completed, stats] = await Promise.all(['quests', 'quests/completed', 'achievements/statistics'].map(x => call(`/profile/wow/character/${slug}/${x}`, 'profile').then(r => r.data)));
    raw.set(name, { quests, completed, stats });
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
const loaded = new Map();   // history file -> its contents
async function readSaved(file, valid, empty) {
  if (!existsSync(file)) return empty;
  let h;
  try { h = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { h = null; }
  if (h && h.encrypted) {
    h = await decrypt(h);
    if (!h) {
      console.error(`${file} does not open with DASHBOARD_PASSWORD. If you changed the password, add the previous one as the secret DASHBOARD_PASSWORD_OLD and run this again.`);
      process.exit(1);
    }
  } else startFresh = true;   // saved before the password was added
  if (h && valid(h)) { loaded.set(file, h); return h; }
  // Never throw a history away: stop instead of starting a new one over it.
  console.error(`${file} could not be read. Fix or remove it on the data branch.`);
  process.exit(1);
}

const ev = (type, m, now, after) => ({ t: now, after, type, id: m.id, name: m.name, oldName: null, level: m.level, classId: m.classId, rank: m.rank });

// The roster has no last login, but each member's own profile does (from level 10, updated at logout).
// Ask every few hours per member, so one run never makes more than one small call per member.
async function updateLogins(list) {
  const age = m => m.checked ? Date.now() - new Date(m.checked) : Infinity;
  const todo = [];
  const present = new Set();
  for (const { character: ch } of list) {
    if (!ch || ch.id == null || !ch.slug) continue;
    present.add(String(ch.id));
    const m = logins.members[ch.id] ??= { name: '', login: null, checked: null };
    m.name = [ch.name, ch.surname].filter(Boolean).join(' ');
    if (ch.level >= 10 && age(m) > LOGIN_EVERY) todo.push({ m, slug: ch.slug });
  }
  // Forget people who left: their name stays in the guild history, their login is nobody's business any more.
  for (const id of Object.keys(logins.members)) if (!present.has(id)) logins.members[id] = { name: logins.members[id].name, login: null, checked: null };
  let ok = 0, stop = false;
  const worker = async () => {
    for (let x; !stop && (x = todo.shift());) {
      const r = await call(`/profile/wow/character/${encodeURIComponent(x.slug)}`, 'profile');
      if (r.status === 429) { stop = true; break; }   // asked too often: the rest waits for the next run
      if (r.status !== 200 && r.status !== 404) continue;
      if (r.data?.last_login_timestamp) { x.m.login = r.data.last_login_timestamp; ok++; }
      x.m.checked = new Date().toISOString();
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  console.log(`Last logins: ${ok} read, ${todo.length} left for the next run`);
}
const LOGIN_EVERY = 6 * 3600e3;

const guildPaths = new Map();
for (const c of chars) {
  const g = c.status === 200 && c.prof && c.prof.guild;
  if (!g) continue;
  let path = null;
  if (g.key && g.key.href) { try { path = new URL(g.key.href).pathname; } catch { } }
  if (!path && g.realm && g.realm.slug && g.name) path = `/data/wow/guild/${g.realm.slug}/${String(g.name).toLowerCase().trim().replace(/\s+/g, '-')}`;
  if (path) guildPaths.set(path.replace(/\/+$/, ''), String(g.name));
}

const hist = await readSaved(histFile, h => Array.isArray(h.guilds), { version: 1, guilds: [] });
const logins = await readSaved(loginsFile, h => h.members && typeof h.members === 'object', { version: 1, members: {} });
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
  await updateLogins(list);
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

async function saveHistory(path, obj) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path + '.tmp', JSON.stringify(await encrypt(obj)) + '\n');
  renameSync(path + '.tmp', path);
}
if (guildPaths.size > 0 && errors.length < guildPaths.size) await saveHistory(histFile, hist);

if (Object.keys(logins.members).length) await saveHistory(loginsFile, logins);

// ---------- Progress history: finished quests, boss kills and levels ----------
// Blizzard gives no completion dates for quests, so every run compares with the last one. A quest is
// dated to the check that first saw it. A boss kill has its own date from Blizzard.
const T05 = JSON.parse(readFileSync('t05.json', 'utf8'));
const progress = await readSaved(progressFile, h => h.chars && typeof h.chars === 'object', { version: 1, chars: {} });
const allStats = st => (st?.categories || []).flatMap(c => [c, ...(c.sub_categories || [])]).flatMap(c => (c.statistics || []).map(x => ({ ...x, group: c.id })));
const BOSS_KILLS = 14821;
const progressView = [];
for (const c of chars) {
  const r = raw.get(c.name);
  // A failed answer never counts as progress or as lost progress: keep the old state and try again next run.
  if (r && Array.isArray(r.completed?.quests) && Array.isArray(r.stats?.categories)) {
    const quests = r.completed.quests.filter(q => q && q.id != null);
    const stats = allStats(r.stats);
    const bosses = stats.filter(x => x.group === BOSS_KILLS);
    let p = progress.chars[c.name];
    const first = !p;
    if (first) {
      p = progress.chars[c.name] = { since: now, lastCheck: null, level: c.prof.level, done: [], bosses: {}, days: [], events: [] };
    } else {
      const had = new Set(p.done), names = new Set();
      // One hand-in can complete several copies of a quest (one per class or faction): count the name once.
      for (const q of quests) if (!had.has(q.id) && q.name && !q.name.startsWith('<')) names.add(q.name);
      for (const name of names) p.events.push({ t: now, after: p.lastCheck, type: 'quest', name });
      for (const b of bosses) {
        const n = b.quantity - (p.bosses[b.id]?.n || 0);
        if (n > 0) p.events.push({ t: b.last_updated_timestamp ? new Date(b.last_updated_timestamp).toISOString() : now, type: 'kill', name: b.name, n, total: b.quantity });
      }
      if (c.prof.level > p.level) p.events.push({ t: now, after: p.lastCheck, type: 'level', name: 'Level ' + c.prof.level });
    }
    p.done = [...new Set([...p.done, ...quests.map(q => q.id)])];
    for (const b of bosses) p.bosses[b.id] = { name: b.name, n: b.quantity, last: b.last_updated_timestamp || null };
    p.level = c.prof.level;
    const day = { d: now.slice(0, 10), level: p.level, quests: stats.find(x => x.id === 98)?.quantity ?? null, kills: bosses.reduce((n, b) => n + b.quantity, 0) };
    if (p.days.at(-1)?.d === day.d) p.days[p.days.length - 1] = day; else p.days.push(day);
    p.lastCheck = now;
    const done = new Set(quests.map(q => q.name)), active = new Set((r.quests?.in_progress || []).map(q => q?.name));
    p.t05 = T05.steps.map(s => {
      const is = set => set.has(s.q) || (s.alt && set.has(s.alt));
      return is(active) ? 'now' : is(done) ? 'done' : 'todo';
    });
    console.log(`${c.name}: ${day.quests} quests, ${day.kills} boss kills, T0.5 step ${p.t05.filter(x => x === 'done').length} of ${p.t05.length}`);
  } else if (c.status === 200) console.log(`${c.name}: quests or statistics not readable this time`);
  const p = progress.chars[c.name];
  if (p) { const { done, ...view } = p; progressView.push({ name: c.name, ...view }); }
}
if (progressView.length) await saveHistory(progressFile, progress);

// ---------- Site ----------
mkdirSync('site', { recursive: true });
// Every page file is encrypted: the page asks for the password and then sets window[name].
async function sitePart(file, name, obj) {
  writeFileSync('site/' + file, `(window.WOWF_LOCKED ||= {}).${name} = ${JSON.stringify(await encrypt(obj))};\n`);
}
await sitePart('data.js', 'WOWF_DATA', { updatedIso: now, source: 'web', chars, problem });
await sitePart('guild.js', 'WOWF_GUILD', { updatedIso: now, source: 'web', errors, guilds: hist.guilds });
await sitePart('progress.js', 'WOWF_PROGRESS', { updatedIso: now, t05: { parts: T05.parts, steps: T05.steps, dungeons: T05.dungeons }, chars: progressView, logins: logins.members });
copyFileSync('wow-forever-dashboard.html', 'site/index.html');
for (const f of ['lw-specializations.html', 'icon-180.png']) if (existsSync(f)) copyFileSync(f, 'site/' + f);
writeFileSync('site/.nojekyll', '');
// The data branch still has something readable without this password: save every history again, also those
// that did not change in this run, and tell the workflow to drop the branch's older commits.
if (startFresh) {
  for (const [file, h] of loaded) await saveHistory(file, h);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, 'fresh=true\n');
}
