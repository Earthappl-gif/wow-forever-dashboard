// Web version of the Start dashboard launcher. Runs in GitHub Actions every 15 minutes.
// Fetches every character in characters.txt from Blizzard's WoW Forever API, updates the guild
// history, and builds the site/ folder that GitHub Pages publishes.
// Needs BLIZZARD_CLIENT_ID and BLIZZARD_CLIENT_SECRET (repository secrets).
// HISTORY_FILE (default history/guild-history.json) is the guild history kept between runs;
// the workflow loads it from, and saves it to, the "data" branch. Next to it are
// progress-history.json (finished quests, boss kills and levels, with dates) and
// guild-logins.json (last login per guild member), and guild-details.json (professions, gear,
// Tier 0.5 and Onyxia progress per guild member).
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, existsSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';

const region = 'eu', locale = 'en_GB';
const id = process.env.BLIZZARD_CLIENT_ID, secret = process.env.BLIZZARD_CLIENT_SECRET;
const histFile = process.env.HISTORY_FILE || 'history/guild-history.json';
const progressFile = join(dirname(histFile), 'progress-history.json');
const loginsFile = join(dirname(histFile), 'guild-logins.json');
const detailsFile = join(dirname(histFile), 'guild-details.json');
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
function readSaved(file, valid, empty) {
  if (!existsSync(file)) return empty;
  let h;
  try { h = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { h = null; }
  if (h && valid(h)) return h;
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

// Professions for everyone, and gear, quests and dungeon kills from level 58. Blizzard only changes these
// when someone logs out, so a member is read again only after a new login, at most MAX_DETAILS per run.
const MAX_DETAILS = 150;
const DETAILS_VERSION = 1;   // raise this to read everyone again after changing what is stored
const T05 = JSON.parse(readFileSync('t05.json', 'utf8'));
const GEAR_SLOTS = 17;       // head to ranged, without shirt and tabard
function chainState(questNames, activeNames) {
  return T05.steps.map(s => {
    const is = set => set.has(s.q) || (s.alt && set.has(s.alt));
    return is(activeNames) ? 'now' : is(questNames) ? 'done' : 'todo';
  });
}
const BOSS_KILLS = 14821;
const statsOf = st => (st?.categories || []).flatMap(c => [c, ...(c.sub_categories || [])]).flatMap(c => (c.statistics || []).map(x => ({ ...x, group: c.id })));
async function itemLevel(id) {
  if (details.items[id] === undefined) {
    const r = await call(`/data/wow/item/${id}`, 'static');
    if (r.status !== 200 && r.status !== 404) return null;
    details.items[id] = r.data?.level ?? null;
  }
  return details.items[id];
}
async function updateDetails(list) {
  const present = new Set(list.map(x => String(x.character?.id)));
  for (const id of Object.keys(details.members)) if (!present.has(id)) delete details.members[id];
  const todo = list.map(x => x.character).filter(ch => ch?.slug && logins.members[ch.id]?.login
    && (details.members[ch.id]?.login !== logins.members[ch.id].login || details.members[ch.id]?.v !== DETAILS_VERSION));
  todo.sort((a, b) => b.level - a.level);
  const later = todo.splice(MAX_DETAILS).length;
  let ok = 0, stop = false;
  const read = async ch => {
    const base = `/profile/wow/character/${encodeURIComponent(ch.slug)}`;
    const get = async x => { const r = await call(`${base}/${x}`, 'profile'); if (r.status === 429) stop = true; return r.data; };
    const profs = await get('professions');
    if (!profs) return;   // keep what we had and try again next run
    const d = { v: DETAILS_VERSION, login: logins.members[ch.id].login, profs: [] };
    for (const [kind, group] of [[1, profs.primaries], [2, profs.secondaries]]) for (const x of group || []) {
      const t = (x.tiers || []).at(-1) || x;
      if (x.profession?.name && t.max_skill_points) d.profs.push([x.profession.name, t.skill_points, kind]);
    }
    if (ch.level >= 58) {
      const [equip, quests, completed, stats] = await Promise.all(['equipment', 'quests', 'quests/completed', 'achievements/statistics'].map(get));
      if (!equip || !quests || !completed || !stats) return;
      const done = new Set((completed.quests || []).map(q => q?.name)), active = new Set((quests.in_progress || []).map(q => q?.name));
      const chain = chainState(done, active);
      d.t05 = chain.filter(x => x === 'done').length;
      d.t05now = chain.includes('now') ? chain.indexOf('now') : -1;
      d.ony = T05.onyxia.last.some(q => done.has(q)) ? 'done' : T05.onyxia.steps.some(q => done.has(q) || active.has(q)) ? 'now' : 'todo';
      const items = (equip.equipped_items || []).filter(i => i?.item?.id && !['SHIRT', 'TABARD'].includes(i.slot?.type));
      let sum = 0, known = true;
      for (const i of items) {
        const lvl = await itemLevel(i.item.id);
        if (lvl == null) { known = false; continue; }
        const twoHands = i.inventory_type?.type === 'TWOHWEAPON' && !items.some(o => o.slot?.type === 'OFF_HAND');
        sum += lvl * (twoHands ? 2 : 1);
      }
      d.ilvl = known && items.length ? Math.round(sum / GEAR_SLOTS) : null;
      d.epics = items.filter(i => ['EPIC', 'LEGENDARY'].includes(i.quality?.type)).length;
      const bosses = statsOf(stats).filter(x => x.group === BOSS_KILLS);
      d.raids = Object.fromEntries(T05.raids.map(r => [r, bosses.filter(b => b.name.includes(`(${r})`)).reduce((n, b) => n + b.quantity, 0)]));
    }
    if (stop) return;
    details.members[ch.id] = d; ok++;
  };
  const worker = async () => { for (let ch; !stop && (ch = todo.shift());) await read(ch); };
  await Promise.all(Array.from({ length: 6 }, worker));
  console.log(`Member details: ${ok} read, ${todo.length + later} left for the next run`);
}

const guildPaths = new Map();
for (const c of chars) {
  const g = c.status === 200 && c.prof && c.prof.guild;
  if (!g) continue;
  let path = null;
  if (g.key && g.key.href) { try { path = new URL(g.key.href).pathname; } catch { } }
  if (!path && g.realm && g.realm.slug && g.name) path = `/data/wow/guild/${g.realm.slug}/${String(g.name).toLowerCase().trim().replace(/\s+/g, '-')}`;
  if (path) guildPaths.set(path.replace(/\/+$/, ''), String(g.name));
}

const hist = readSaved(histFile, h => Array.isArray(h.guilds), { version: 1, guilds: [] });
const logins = readSaved(loginsFile, h => h.members && typeof h.members === 'object', { version: 1, members: {} });
const details = readSaved(detailsFile, h => h.members && h.items, { version: 1, members: {}, items: {} });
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
  await updateDetails(list);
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

if (Object.keys(logins.members).length) writeSafely(loginsFile, JSON.stringify(logins) + '\n');
if (Object.keys(details.members).length) writeSafely(detailsFile, JSON.stringify(details) + '\n');

// ---------- Progress history: finished quests, boss kills and levels ----------
// Blizzard gives no completion dates for quests, so every run compares with the last one. A quest is
// dated to the check that first saw it. A boss kill has its own date from Blizzard.
const progress = readSaved(progressFile, h => h.chars && typeof h.chars === 'object', { version: 1, chars: {} });
const progressView = [];
for (const c of chars) {
  const r = raw.get(c.name);
  // A failed answer never counts as progress or as lost progress: keep the old state and try again next run.
  if (r && Array.isArray(r.completed?.quests) && Array.isArray(r.stats?.categories)) {
    const quests = r.completed.quests.filter(q => q && q.id != null);
    const stats = statsOf(r.stats);
    const bosses = stats.filter(x => x.group === BOSS_KILLS);
    let p = progress.chars[c.name];
    const first = !p;
    if (first) {
      p = progress.chars[c.name] = { since: now, lastCheck: null, level: c.prof.level, done: [], bosses: {}, days: [], events: [] };
      for (const k of T05.known.filter(k => k.character === c.name)) for (const name of k.quests)
        if (quests.some(q => q.name === name)) p.events.push({ t: k.t, after: k.after, type: 'quest', name });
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
    p.t05 = chainState(done, active);
    console.log(`${c.name}: ${day.quests} quests, ${day.kills} boss kills, T0.5 step ${p.t05.filter(x => x === 'done').length} of ${p.t05.length}`);
  } else if (c.status === 200) console.log(`${c.name}: quests or statistics not readable this time`);
  const p = progress.chars[c.name];
  if (p) { const { done, ...view } = p; progressView.push({ name: c.name, ...view }); }
}
if (progressView.length) writeSafely(progressFile, JSON.stringify(progress) + '\n');

// PROBE
for (const id of [8170, 16667, 12344, 252605, 16866]) { try { const r = await fetch(`https://umbralmarket.com/api/forever/v1/item/${id}?region=eu`); const t = await r.text(); console.log('PROBEU', id, r.status, t.slice(0, 300)); } catch (e) { console.log('PROBEU', id, String(e.cause || e)); } }
{ let e = null; const ms = Object.keys(details.members).filter(i => details.members[i].epics != null).slice(0, 1); const ch = (globalThis.PL || []).find(c => String(c.id) === ms[0]);
  for (const c of chars) { const r = await call(`/profile/wow/character/${c.slug || encodeURIComponent(c.name.toLowerCase().replace(/ /g, '-'))}/equipment`, 'profile'); for (const i of r.data?.equipped_items || []) console.log('PROBEQ', i.item.id, i.slot?.type, i.quality?.type, i.level?.value, i.requirements?.level?.value, details.items[i.item.id], Object.keys(i).join()); } }

// ---------- Site ----------
mkdirSync('site', { recursive: true });
writeFileSync('site/data.js', 'window.WOWF_DATA = ' + JSON.stringify({ updatedIso: now, source: 'web', chars, problem }) + ';\n');
writeFileSync('site/guild.js', 'window.WOWF_GUILD = ' + JSON.stringify({ updatedIso: now, source: 'web', errors, guilds: hist.guilds }) + ';\n');
writeFileSync('site/progress.js', 'window.WOWF_PROGRESS = ' + JSON.stringify({ updatedIso: now, t05: { parts: T05.parts, steps: T05.steps, dungeons: T05.dungeons }, chars: progressView, logins: logins.members }) + ';\n');
writeFileSync('site/officers.js', 'window.WOWF_OFFICERS = ' + JSON.stringify({ updatedIso: now, steps: T05.steps.length, raids: T05.raids, members: details.members }) + ';\n');
copyFileSync('wow-forever-dashboard.html', 'site/index.html');
for (const f of ['lw-specializations.html', 'icon-180.png']) if (existsSync(f)) copyFileSync(f, 'site/' + f);
writeFileSync('site/.nojekyll', '');
