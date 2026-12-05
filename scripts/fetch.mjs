// Fetches every character in characters.txt from Blizzard's WoW Forever API
// and writes site/data.js for the dashboard page. Runs in GitHub Actions.
// Needs BLIZZARD_CLIENT_ID and BLIZZARD_CLIENT_SECRET (repository secrets).
import { readFileSync, writeFileSync, mkdirSync, copyFileSync } from 'node:fs';

const region = 'eu', locale = 'en_GB';
const id = process.env.BLIZZARD_CLIENT_ID, secret = process.env.BLIZZARD_CLIENT_SECRET;
if (!id || !secret) { console.error('Missing BLIZZARD_CLIENT_ID or BLIZZARD_CLIENT_SECRET repository secret.'); process.exit(1); }

const tr = await fetch('https://oauth.battle.net/token', {
  method: 'POST',
  headers: { Authorization: 'Basic ' + Buffer.from(id + ':' + secret).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' },
  body: 'grant_type=client_credentials',
});
if (!tr.ok) { console.error('Blizzard refused the client ID or secret: ' + tr.status); process.exit(1); }
const { access_token } = await tr.json();

async function call(path, ns) {
  const r = await fetch(`https://${region}.api.blizzard.com${path}?namespace=${ns}-forever-${region}&locale=${locale}`, { headers: { Authorization: 'Bearer ' + access_token } });
  return { status: r.status, data: r.ok ? await r.json() : null };
}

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

mkdirSync('site', { recursive: true });
writeFileSync('site/data.js', 'window.WOWF_DATA = ' + JSON.stringify({ updatedIso: new Date().toISOString(), source: 'web', chars, problem }) + ';\n');
copyFileSync('wow-forever-dashboard.html', 'site/index.html');
writeFileSync('site/.nojekyll', '');
