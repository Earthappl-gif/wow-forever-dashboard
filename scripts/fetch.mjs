// Web version of the Start dashboard launcher. Runs in GitHub Actions every 15 minutes.
// Fetches every character in characters.txt from Blizzard's WoW Forever API, updates the guild
// history, and builds the site/ folder that GitHub Pages publishes.
// Needs BLIZZARD_CLIENT_ID, BLIZZARD_CLIENT_SECRET and DASHBOARD_PASSWORD (repository secrets).
// OFFICER_SHEET_URL is optional: the Google Sheet with the officers' notes.
// Everything it fetches is encrypted with that password, both on the page and on the data branch,
// because both are public. Never print guild members to the log: the Actions log is public too.
// HISTORY_FILE (default history/guild-history.json) is the guild history kept between runs;
// the workflow loads it from, and saves it to, the "data" branch. Next to it are
// progress-history.json (finished quests, boss kills and levels, with dates) and
// guild-logins.json (last login per guild member), and guild-details.json (professions, recipes, talents, gear, gear score,
// enchants, Tier 0.5 and Onyxia progress per guild member), and guild-activity.json (new gear, levels gained and
// members who went inactive, with dates), and patch-notes.json (the latest patch notes, see patch-notes.mjs).
import { readFileSync, writeFileSync, appendFileSync, mkdirSync, copyFileSync, existsSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { webcrypto as crypto } from 'node:crypto';
import { latestPatchNotes } from './patch-notes.mjs';
import { gearScore, readItemLevels } from './gear-score.mjs';
import { specsOf } from './roles.mjs';
import { RAIDS, raidsOf } from './raids.mjs';

const region = 'eu', locale = 'en_GB';
const id = process.env.BLIZZARD_CLIENT_ID, secret = process.env.BLIZZARD_CLIENT_SECRET;
const histFile = process.env.HISTORY_FILE || 'history/guild-history.json';
const progressFile = join(dirname(histFile), 'progress-history.json');
const loginsFile = join(dirname(histFile), 'guild-logins.json');
const detailsFile = join(dirname(histFile), 'guild-details.json');
const activityFile = join(dirname(histFile), 'guild-activity.json');
const patchFile = join(dirname(histFile), 'patch-notes.json');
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

// One request that never throws. Status 0 means no (complete) answer within 20 seconds.
async function request(url, options) {
  try {
    const r = await fetch(url, { ...options, signal: AbortSignal.timeout(20e3) });
    return { status: r.status, data: r.ok ? await r.json() : null };
  } catch { return { status: 0, data: null }; }
}
// Blizzard is sometimes down for a moment: no answer or a 5xx error is worth another try, a refusal is not.
const isOutage = status => status === 0 || status >= 500;
const pause = ms => new Promise(done => setTimeout(done, ms));

async function getToken() {
  let status;
  for (const wait of [0, 3e3, 10e3, 30e3]) {
    await pause(wait);
    const r = await request('https://oauth.battle.net/token', {
      method: 'POST',
      headers: { Authorization: 'Basic ' + Buffer.from(id + ':' + secret).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'grant_type=client_credentials',
    });
    if (r.data?.access_token) return r.data.access_token;
    status = r.status;
    if (!isOutage(status)) break;
  }
  console.error(isOutage(status)
    ? `Blizzard's sign-in is not working right now (${status || 'no answer'}). The client ID and secret are not the problem. The next refresh tries again.`
    : `Blizzard refused the client ID or secret: ${status}`);
  process.exit(1);
}
const access_token = await getToken();

let retriesLeft = 40;   // for the whole run, so a real outage doesn't keep it busy for long
async function call(path, ns) {
  const url = `https://${region}.api.blizzard.com${path}?namespace=${ns}-forever-${region}&locale=${locale}`;
  for (let wait = 1e3; ; wait *= 3) {
    const r = await request(url, { headers: { Authorization: 'Bearer ' + access_token } });
    if (!isOutage(r.status) || wait > 3e3 || retriesLeft <= 0) return r;
    retriesLeft--;
    await pause(wait);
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
// joined, left or was renamed. A failed or empty roster never counts as everyone leaving, and an incomplete
// one only counts when Blizzard keeps sending it (see isIncomplete).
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

// Professions and gear for everyone, and quests and dungeon kills from level 58. Blizzard only changes these
// when someone logs out, so a member is read again only after a new login, at most MAX_DETAILS per run.
const MAX_DETAILS = 150;
const DETAILS_VERSION = 6;   // raise this to read everyone again after changing what is stored
const T05 = JSON.parse(readFileSync('t05.json', 'utf8'));
function chainState(questNames, activeNames) {
  return T05.steps.map(s => {
    const is = set => set.has(s.q) || (s.alt && set.has(s.alt));
    return is(activeNames) ? 'now' : is(questNames) ? 'done' : 'todo';
  });
}
const BOSS_KILLS = 14821;
// Enchants: [slot, what is on it or null, kind of weapon or off-hand]. Only slots that can have an enchant, so an empty
// one is a missing enchant. Head, shoulders and scopes come from reputations or engineers and count as extra on the page.
// Poisons, oils, stones and shaman weapon buffs wear off, so only permanent ones count.
const ENCHANT_SLOTS = ['HEAD', 'NECK', 'SHOULDER', 'BACK', 'CHEST', 'WRIST', 'HANDS', 'LEGS', 'FEET', 'MAIN_HAND', 'OFF_HAND', 'RANGED'];
const WEAPON_KIND = { TWOHWEAPON: '2h', SHIELD: 'shield', HOLDABLE: 'held' };
function enchantsOf(items) {
  return items.filter(i => ENCHANT_SLOTS.includes(i.slot.type) && (i.slot.type !== 'RANGED' || ['Bow', 'Gun', 'Crossbow'].includes(i.item_subclass?.name))).map(i => {
    const e = (i.enchantments || []).find(x => x.enchantment_slot?.type === 'PERMANENT');
    const row = [i.slot.type, e ? e.source_item?.name || String(e.display_string || 'Enchanted').replace(/^Enchanted: /, '') : null], kind = /_HAND$/.test(i.slot.type) && WEAPON_KIND[i.inventory_type?.type];
    return kind ? [...row, kind] : row;
  });
}
const gearOf = equip => (equip.equipped_items || []).filter(i => i?.item?.id && i.slot?.type && !['SHIRT', 'TABARD'].includes(i.slot.type));
const wornOf = items => items.map(i => [i.slot.type, i.item.id, i.quality?.type, i.inventory_type?.type, ...(i.level?.value ? [i.level.value] : [])]);   // for gear-score.mjs
const statsOf = st => (st?.categories || []).flatMap(c => [c, ...(c.sub_categories || [])]).flatMap(c => (c.statistics || []).map(x => ({ ...x, group: c.id })));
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
      // Known recipes by id; the names are kept once for the whole guild. The profession itself is also in Blizzard's list.
      for (const r of (x.tiers || []).flatMap(t => t.known_recipes || [])) if (r?.id && r.name && r.name !== x.profession?.name) {
        (d.rec ??= []).push(r.id);
        details.recipes[r.id] = [r.name, x.profession.name];
      }
    }
    const talents = await get('specializations');
    if (talents) d.spec = specsOf(talents, ch.playable_class?.id);
    const equip = await get('equipment');
    if (!equip) return;
    const items = gearOf(equip);
    // Slots with rare or better gear. A two-handed weapon fills both hands.
    const GOOD = ['RARE', 'EPIC', 'LEGENDARY'];
    d.blue = items.filter(i => GOOD.includes(i.quality?.type)).reduce((n, i) =>
      n + (i.inventory_type?.type === 'TWOHWEAPON' && !items.some(o => o.slot.type === 'OFF_HAND') ? 2 : 1), 0);
    d.epics = items.filter(i => ['EPIC', 'LEGENDARY'].includes(i.quality?.type)).length;
    if (ch.level >= 60) d.worn = wornOf(items);
    if (ch.level >= 58) {
      d.ench = enchantsOf(items);
      const [quests, completed, stats] = await Promise.all(['quests', 'quests/completed', 'achievements/statistics'].map(get));
      if (!quests || !completed || !stats) return;
      const done = new Set((completed.quests || []).map(q => q?.name)), active = new Set((quests.in_progress || []).map(q => q?.name));
      const chain = chainState(done, active);
      d.t05 = chain.filter(x => x === 'done').length;
      d.t05now = chain.includes('now') ? chain.indexOf('now') : -1;
      d.ony = T05.onyxia.last.some(q => done.has(q)) ? 'done' : T05.onyxia.steps.some(q => done.has(q) || active.has(q)) ? 'now' : 'todo';
      const ach = await call(`${base}/achievements`, 'profile');
      if (ach.status === 429) stop = true;
      if (ach.status !== 200 && ach.status !== 404) return;
      d.raids = raidsOf(ach.data?.achievements || [], statsOf(stats));
    }
    if (stop) return;
    details.members[ch.id] = d; ok++;
    recordGear(ch.id, items);
  };
  const worker = async () => { for (let ch; !stop && (ch = todo.shift());) await read(ch); };
  await Promise.all(Array.from({ length: 6 }, worker));
  const known = new Set(Object.values(details.members).flatMap(d => d.rec || []).map(String));
  for (const id of Object.keys(details.recipes)) if (!known.has(id)) delete details.recipes[id];
  console.log(`Member details: ${ok} read, ${todo.length + later} left for the next run`);
  await updateGearScores(list);
  console.log(`Raid bosses: ${Object.keys(RAIDS).map(r => `${Object.values(details.members).filter(d => d.raids?.[r] > 0).length} members in ${r}`).join(', ')}`);
  const max = list.filter(x => x.character?.level >= 60).map(x => details.members[x.character.id]?.spec), n = role => max.filter(s => s?.[0]?.[2] === role).length;
  console.log(`Roles at level 60: ${n('tank')} tank, ${n('heal')} heal, ${n('dps')} dps, ${max.filter(s => s?.[0]?.[3]).length} of them a guess, ${max.filter(s => !s?.length).length} unknown, ${max.filter(s => s?.length > 1).length} with a second set of talents`);
}

// The gear score of everyone at level 60, worked out again every run because an item level can arrive later than the gear.
async function updateGearScores(list) {
  const people = list.map(x => [x.character, details.members[x.character?.id]]).filter(([, d]) => d?.worn);
  const ids = new Set(people.flatMap(([, d]) => d.worn.filter(x => !x[4]).map(x => x[1])));
  const { read, failed } = await readItemLevels(ids, details.levels, today());
  for (const id of Object.keys(details.levels)) if (!ids.has(+id)) delete details.levels[id];
  for (const [ch, d] of people) {
    const { score, unknown } = gearScore(d.worn, details.levels, ch.playable_class?.id === 3);
    d.gs = score;
    if (unknown) d.gsMiss = unknown; else delete d.gsMiss;
  }
  console.log(`Gear scores: ${people.length} members, ${people.filter(([, d]) => d.gsMiss).length} with an item level missing. Item levels: ${read} read, ${failed} failed`);
}

// Gear history: which item each member wears per slot, and the day an item was first seen on them. Swapping
// back to an item they already had is not news. The first look at a member is the starting point.
// Days follow the clock of the EU servers (Central European Time), so what happens just after
// midnight there counts for the new day, and for the right week in the weekly summary.
const dayOf = t => new Date(t).toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });   // 2026-12-23
const today = () => dayOf(now);
function recordGear(id, items) {
  const old = activity.gear[id], worn = {};
  for (const i of items) {
    worn[i.slot.type] = i.item.id;
    activity.items[i.item.id] = [i.name || 'Item ' + i.item.id, (i.quality?.type || '').toLowerCase()];
  }
  if (!old) { activity.gear[id] = { since: today(), base: [...new Set(Object.values(worn))], now: worn, log: [] }; return; }
  const seen = new Set([...old.base, ...old.log.map(x => x[2])]);
  for (const [slot, item] of Object.entries(worn)) if (!seen.has(item)) { seen.add(item); old.log.push([today(), slot, item, old.now[slot] ?? null]); }
  old.now = worn;
}

// Levels gained and members who went inactive, for the weekly summary.
const INACTIVE_DAYS = 14;
const KEEP_DAYS = 30;   // someone who left keeps their gear and level history this long, in case they come back
function recordActivity(list) {
  const present = new Set(list.map(x => String(x.character?.id)));
  const gone = activity.gone ??= {};   // member id -> when they were first missing
  for (const id of new Set([activity.gear, activity.levels, activity.inactive].flatMap(Object.keys))) if (!present.has(id)) gone[id] ??= now;
  for (const [id, since] of Object.entries(gone)) {
    if (!present.has(id) && Date.now() - new Date(since) < KEEP_DAYS * 864e5) continue;
    if (!present.has(id)) for (const part of [activity.gear, activity.levels, activity.inactive]) delete part[id];
    delete gone[id];
  }
  for (const { character: ch } of list) {
    if (ch?.id == null || ch.level == null) continue;
    const lv = activity.levels[ch.id] ??= [[today(), ch.level]], last = lv.at(-1);
    if (last[1] !== ch.level) { if (lv.length > 1 && last[0] === today()) last[1] = ch.level; else lv.push([today(), ch.level]); }
    const login = logins.members[ch.id]?.login;
    if (!login) continue;
    const from = login + INACTIVE_DAYS * 864e5;   // the moment they became inactive
    if (from > Date.now()) delete activity.inactive[ch.id];
    else if (!activity.inactive[ch.id]) {
      activity.inactive[ch.id] = 1;
      if (from >= new Date(activity.since)) activity.away.push([dayOf(from), ch.id]);
    }
  }
  activity.away = activity.away.filter(x => present.has(String(x[1]))).slice(-2000);
  const used = new Set(Object.values(activity.gear).flatMap(g => [...Object.values(g.now), ...g.log.flatMap(x => [x[2], x[3]])]).map(String));
  for (const id of Object.keys(activity.items)) if (!used.has(id)) delete activity.items[id];
}

// Blizzard can send only part of a roster. When a fifth of the guild (and more than 10 people) is suddenly
// missing, nothing is recorded until rosters have looked like that for 3 hours: then they really left.
const MISSING_SHARE = 0.2, MISSING_MIN = 10, CONFIRM_HOURS = 3;
function isIncomplete(gh, list) {
  const ids = new Set(list.map(x => String(x.character?.id)));
  const known = (gh?.members || []).filter(m => m.inGuild), missing = known.filter(m => !ids.has(String(m.id))).length;
  if (missing <= MISSING_MIN || missing < known.length * MISSING_SHARE) { if (gh) delete gh.shortSince; return false; }
  gh.shortSince ??= now;
  if (new Date(now) - new Date(gh.shortSince) < CONFIRM_HOURS * 3600e3) return true;
  delete gh.shortSince;
  return false;
}

// Blizzard's API rules: keep player data at most 30 days unless you check that the character still exists. Members
// are read all the time; people who left are looked up once a month. Whoever no longer exists, or can't be found
// (Blizzard hides characters below level 10), is forgotten: only an event without a name stays, for the guild size.
const RECHECK = 28 * 864e5, MAX_RECHECKS = 60, FORGOTTEN = 'Former member';
async function recheckLeavers(gh) {
  const due = gh.members.filter(m => !m.inGuild && Date.now() - new Date(m.checkedAt || m.leftAt || 0) > RECHECK).slice(0, MAX_RECHECKS);
  let kept = 0;
  const gone = new Set();
  for (const m of due) {
    const name = logins.members[m.id]?.name || m.name;
    const r = await call(`/profile/wow/character/${encodeURIComponent(name.toLowerCase().replace(/\s+/g, '-'))}`, 'profile');
    if (r.status === 200 && r.data?.id === m.id) { m.checkedAt = now; kept++; }
    else if (r.status === 200 || r.status === 404) gone.add(m.id);   // any other answer: try again next run
    else if (r.status === 429) break;
  }
  if (gone.size) {
    gh.members = gh.members.filter(m => !gone.has(m.id));
    gh.events = gh.events.filter(e => !(gone.has(e.id) && e.type === 'rename')).map(e => gone.has(e.id) ? { t: e.t, after: e.after, type: e.type, id: 0, name: FORGOTTEN, oldName: null, level: null, classId: null, rank: null } : e);
    for (const id of gone) delete logins.members[id];
  }
  if (due.length) console.log(`Former members checked: ${kept} still exist, ${gone.size} forgotten`);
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

const hist = await readSaved(histFile, h => Array.isArray(h.guilds), { version: 1, guilds: [] });
const logins = await readSaved(loginsFile, h => h.members && typeof h.members === 'object', { version: 1, members: {} });
const details = await readSaved(detailsFile, h => h.members && typeof h.members === 'object', { version: 1, members: {} });
details.recipes ??= {};   // recipe id -> [name, profession]
details.levels ??= {};   // item id -> [item level, day it was read], see gear-score.mjs
const now = new Date().toISOString();
const activity = await readSaved(activityFile, h => h.gear && h.levels, { version: 1, since: now, items: {}, gear: {}, levels: {}, inactive: {}, away: [] });
const errors = [];
let answered = false;   // true when Blizzard sent at least one roster
for (const [path, gname] of guildPaths) {
  const r = await call(`${path}/roster`, 'profile');
  const list = (r.status === 200 && r.data && Array.isArray(r.data.members)) ? r.data.members.filter(Boolean) : [];
  if (!list.length) {
    errors.push(`Could not read the roster of ${gname} (Blizzard answered ${r.status}).`);
    console.log(`Guild ${gname}: Blizzard answered ${r.status}, roster not checked this time`);
    continue;
  }
  let gh = hist.guilds.find(x => x.key === path);
  answered = true;
  if (isIncomplete(gh, list)) {
    errors.push(`Blizzard sent only ${list.length} of about ${gh.count} members of ${gname}, so nobody was marked as left. If this lasts ${CONFIRM_HOURS} hours, it counts as real.`);
    console.log(`Guild ${gname}: roster looks incomplete (${list.length} of about ${gh.count}), not recorded this time`);
    continue;
  }
  await updateLogins(list);
  await updateDetails(list);
  recordActivity(list);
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
      if (!m.inGuild) { m.inGuild = true; m.leftAt = null; delete m.checkedAt; events.push(ev('join', m, now, after)); joined++; }
    }
  }
  for (const [key, m] of byId) {
    if (m.inGuild && !seen.has(key)) { m.inGuild = false; m.leftAt = now; events.push(ev('leave', m, now, after)); left++; }
  }
  gh.members = [...byId.values()].sort((a, b) => String(a.name).localeCompare(String(b.name)));
  gh.events = events;
  await recheckLeavers(gh);
  gh.lastCheck = now;
  gh.count = list.length;
  console.log(first ? `Guild ${gh.name}: ${list.length} members. History starts now.` : `Guild ${gh.name}: ${list.length} members, ${joined} joined, ${left} left since last check`);
}

// The gear score of your own characters goes to the log, to compare with the number in the game. Their names are public in characters.txt.
for (const c of chars) {
  if (c.status !== 200 || c.prof.level < 60 || !c.equip) continue;
  const worn = wornOf(gearOf(c.equip)), levels = { ...details.levels };
  await readItemLevels(worn.filter(x => !x[4]).map(x => x[1]), levels, today());
  const { score, unknown } = gearScore(worn, levels, c.prof.character_class?.id === 3);
  console.log(`${c.name}: gear score ${score}${unknown ? `, ${unknown} items without a level` : ''}, last login ${new Date(c.prof.last_login_timestamp).toISOString()}`);
}

async function saveHistory(path, obj) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path + '.tmp', JSON.stringify(await encrypt(obj)) + '\n');
  renameSync(path + '.tmp', path);
}
if (answered) await saveHistory(histFile, hist);

if (Object.keys(logins.members).length) await saveHistory(loginsFile, logins);
if (Object.keys(details.members).length) await saveHistory(detailsFile, details);
if (Object.keys(activity.levels).length) await saveHistory(activityFile, activity);

// ---------- Progress history: finished quests, boss kills and levels ----------
// Blizzard gives no completion dates for quests, so every run compares with the last one. A quest is
// dated to the check that first saw it. A boss kill has its own date from Blizzard.
const progress = await readSaved(progressFile, h => h.chars && typeof h.chars === 'object', { version: 1, chars: {} });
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
    const day = { d: today(), level: p.level, quests: stats.find(x => x.id === 98)?.quantity ?? null, kills: bosses.reduce((n, b) => n + b.quantity, 0) };
    if (p.days.at(-1)?.d === day.d) p.days[p.days.length - 1] = day; else p.days.push(day);
    p.lastCheck = now;
    const done = new Set(quests.map(q => q.name)), active = new Set((r.quests?.in_progress || []).map(q => q?.name));
    p.t05 = chainState(done, active);
    console.log(`${c.name}: ${day.quests} quests, ${day.kills} boss kills, T0.5 step ${p.t05.filter(x => x === 'done').length} of ${p.t05.length}`);
  } else if (c.status === 200) console.log(`${c.name}: quests or statistics not readable this time`);
  const p = progress.chars[c.name];
  if (p) { const { done, ...view } = p; progressView.push({ name: c.name, ...view }); }
}
if (progressView.length) await saveHistory(progressFile, progress);

// ---------- Officer notes: a Google Sheet that anyone with the link can view ----------
// The first row names the columns: Name, Type, Note, Officer. OFFICER_SHEET_URL is a secret, because whoever
// has the link can read the notes. Never print the link or the notes.
function parseCsv(text) {
  const rows = [[]];
  let cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ',' || c === '\n') { rows.at(-1).push(cell); cell = ''; if (c === '\n') rows.push([]); }
    else if (c !== '\r') cell += c;
  }
  rows.at(-1).push(cell);
  return rows;
}
// The tab "Invites" is filled by the Guild Invite Log add-on (guild-invites/). Google answers with the first
// tab when it doesn't exist, so check the column names.
async function readInvites(key) {
  try {
    const r = await fetch(`https://docs.google.com/spreadsheets/d/${key}/gviz/tq?tqx=out:csv&headers=1&sheet=Invites`);
    if (!r.ok || !(r.headers.get('content-type') || '').includes('text/csv')) return [];
    const [head, ...body] = parseCsv(await r.text());
    if (head[0] !== 'Member' || head[1] !== 'Invited by') return [];
    return body.filter(row => row[0] && row[1]).slice(-5000).map(row => ({ name: row[0].slice(0, 60), type: 'invited', note: '', officer: row[1].slice(0, 60) }));
  } catch { return []; }
}
async function readSheet(link) {
  const key = link.match(/\/spreadsheets\/d\/([\w-]{20,})/)?.[1], tab = link.match(/[#&?]gid=(\d+)/)?.[1] || '0';
  if (!key) return { rows: [], error: 'The secret OFFICER_SHEET_URL is not a Google Sheets link.' };
  const url = `https://docs.google.com/spreadsheets/d/${key}/edit#gid=${tab}`;
  try {
    const r = await fetch(`https://docs.google.com/spreadsheets/d/${key}/export?format=csv&gid=${tab}`);
    if (!r.ok || !(r.headers.get('content-type') || '').includes('text/csv')) return { url, rows: [], error: 'Google did not let the dashboard read the sheet. Set its sharing to "Anyone with the link" as viewer.' };
    const [head, ...body] = parseCsv(await r.text());
    const col = Object.fromEntries(['name', 'type', 'note', 'officer'].map(k => [k, head.findIndex(h => h.trim().toLowerCase() === k)]));
    if (col.name < 0 || col.note < 0) return { url, rows: [], error: 'The first row of the sheet must have the column names Name, Type, Note and Officer.' };
    const text = (row, k, max) => (row[col[k]] || '').trim().slice(0, max);
    const rows = body.map(row => ({ name: text(row, 'name', 60), type: text(row, 'type', 20).toLowerCase(), note: text(row, 'note', 500), officer: text(row, 'officer', 40) })).filter(x => x.name).slice(0, 3000);
    return { url, rows: [...rows, ...await readInvites(key)] };
  } catch { return { url, rows: [], error: 'Google could not be reached during the last refresh.' }; }
}
const sheetLink = (process.env.OFFICER_SHEET_URL || '').trim();
const sheet = sheetLink ? await readSheet(sheetLink) : null;
if (sheet) console.log(sheet.error ? `Officer sheet: ${sheet.error}` : `Officer sheet: ${sheet.rows.length} rows, of which ${sheet.rows.filter(x => x.type === 'invited').length} invites`);

// ---------- Latest patch notes ----------
// Extra, so a problem here never stops the rest of the refresh: the page then keeps the notes it had.
let patch = await readSaved(patchFile, h => Array.isArray(h.classes) && Array.isArray(h.general), null);
try {
  const { ok, ...fresh } = await latestPatchNotes(request, patch);
  if (fresh.classes.length || fresh.general.length) { patch = fresh; await saveHistory(patchFile, patch); }
  console.log(`Patch notes: ${ok ? 'read' : 'the forum did not answer, kept the last ones'}, classes ${fresh.classes[0]?.date || 'none'}, general ${fresh.general[0]?.date || 'none'}`);
} catch (e) { console.log(`Patch notes: could not be read (${e.message}), kept the last ones`); }

// ---------- Site ----------
mkdirSync('site', { recursive: true });
// Every page file is encrypted: the page asks for the password and then sets window[name].
async function sitePart(file, name, obj) {
  writeFileSync('site/' + file, `(window.WOWF_LOCKED ||= {}).${name} = ${JSON.stringify(await encrypt(obj))};\n`);
}
await sitePart('data.js', 'WOWF_DATA', { updatedIso: now, source: 'web', chars, problem });
await sitePart('guild.js', 'WOWF_GUILD', { updatedIso: now, source: 'web', errors, guilds: hist.guilds });
await sitePart('progress.js', 'WOWF_PROGRESS', { updatedIso: now, t05: { parts: T05.parts, steps: T05.steps, dungeons: T05.dungeons }, chars: progressView, logins: logins.members, patch });
await sitePart('officers.js', 'WOWF_OFFICERS', { updatedIso: now, steps: T05.steps.length, raids: Object.keys(RAIDS), bosses: Object.fromEntries(Object.entries(RAIDS).map(([r, x]) => [r, x.bosses])), members: Object.fromEntries(Object.entries(details.members).map(([id, { worn, ...d }]) => [id, d])), recipes: details.recipes, sheet, activity: { since: activity.since, items: activity.items, gear: Object.fromEntries(Object.entries(activity.gear).filter(([id]) => !activity.gone?.[id]).map(([id, { base, ...g }]) => [id, g])), levels: activity.levels, away: activity.away } });
copyFileSync('wow-forever-dashboard.html', 'site/index.html');
for (const f of ['lw-specializations.html', 'icon-180.png']) if (existsSync(f)) copyFileSync(f, 'site/' + f);
writeFileSync('site/.nojekyll', '');
// The data branch still has something readable without this password: save every history again, also those
// that did not change in this run, and tell the workflow to drop the branch's older commits.
if (startFresh) {
  for (const [file, h] of loaded) await saveHistory(file, h);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, 'fresh=true\n');
}
