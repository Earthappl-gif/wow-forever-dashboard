// The latest WoW Forever patch notes, read from Blizzard's own posts on the public US forums (the EU forums
// get the same text). Two kinds of posts count:
// - the hotfix topic: one long first post that Blizzard keeps adding to, with a date above each day's notes;
// - separate announcements, such as "Mage Tuning Incoming", found through the list of Blizzard's own posts.
// Each day's notes are split in two: changes to classes and abilities, and everything else.
const FORUM = 'https://us.forums.blizzard.com/en/wow';
const HOTFIX_TOPIC = 2403040;               // used until the list of Blizzard's posts shows a newer hotfix topic
const FOREVER = [346, 347, 352];            // the forum's WoW Forever categories, without the test realm (355)
const ANNOUNCEMENT = /hotfix|tuning|adjustment|patch notes|update notes|(class|talent) (change|update)/i;
const CLASS_SECTION = /^(class|talent|spell|abilit|rac(e|ial)|pet)/i;
const CLASS_TITLE = /\b(class|talent|druid|hunter|mage|paladin|priest|rogue|shaman|warlock|warrior)/i;

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', ndash: '–', mdash: '—', hellip: '…' };
const plain = html => html.replace(/<[^>]*>/g, '').replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (all, e) =>
  e[0] !== '#' ? NAMED[e.toLowerCase()] ?? all : String.fromCodePoint(/^#x/i.test(e) ? parseInt(e.slice(2), 16) : +e.slice(1))).replace(/\s+/g, ' ').trim();

// Turns a post into [{ head }, { text }, { list }] in reading order. A list item is { t, b, note, kids }:
// b for a bold name with its changes below it, note for a developers' note.
export function readPost(html) {
  const blocks = [], open = [];   // open: the list items around the current place
  let text = '', root = null;
  const flush = () => {
    const li = open.at(-1), t = plain(text), whole = tag => new RegExp(`^\\s*<${tag}\\b[^>]*>(?:(?!</${tag}>)[^])*</${tag}>\\s*$`, 'i').test(text);
    if (t && li) { li.t = li.t ? li.t + ' ' + t : t; if (whole('strong')) li.b = 1; if (whole('em')) li.note = 1; }
    else if (t) blocks.push(whole('strong') && t.length < 60 ? { head: t } : { text: t });
    text = '';
  };
  for (const part of html.split(/(<\/?(?:ul|ol|li|p|h[1-6]|hr|blockquote|div)\b[^>]*>)/i)) {
    const [, end, name] = part.match(/^<(\/?)(ul|ol|li|p|h[1-6]|hr|blockquote|div)\b/i) || [];
    if (!name) { text += part; continue; }
    const tag = name.toLowerCase();
    if (end && /^h\d/.test(tag)) { const t = plain(text); if (t) blocks.push({ head: t }); text = ''; continue; }
    flush();
    if (tag === 'li' && !end) {
      const li = { t: '' };
      if (open.length) (open.at(-1).kids ??= []).push(li);
      else { if (!root) blocks.push({ list: root = [] }); root.push(li); }
      open.push(li);
    } else if (tag === 'li') open.pop();
    else if (!open.length) root = null;
  }
  flush();
  return blocks;
}

const dayOf = (text) => {
  const m = text.match(/^([A-Z][a-z]+) (\d{1,2}), (20\d\d)$/), t = m && Date.parse(`${m[1]} ${m[2]}, ${m[3]} UTC`);
  return t ? new Date(t).toISOString().slice(0, 10) : null;
};
const hasText = list => list.some(x => x.t || x.kids);

// The hotfix topic's first post: one entry per day.
export function readHotfixes(html, url) {
  const days = [];
  let section = null;
  for (const b of readPost(html)) {
    const date = dayOf(b.head || b.text || '');
    if (date) { days.push({ date, url, sections: [] }); section = null; }
    else if (b.head) section = b.head;
    else if (b.list && days.length && hasText(b.list)) days.at(-1).sections.push({ name: section || 'Changes', items: b.list });
  }
  return days;
}
// A separate announcement: one entry, or null when it has no list of changes (a letter, for example).
export function readAnnouncement(html, { title, date, url }) {
  const entry = { date, url, title, sections: [] };
  let section = null;
  for (const b of readPost(html)) {
    if (b.head) section = b.head;
    else if (b.list && hasText(b.list)) entry.sections.push({ name: section || (CLASS_TITLE.test(title) ? 'Classes' : 'Changes'), items: b.list });
    else if (b.text && !entry.sections.length && !entry.intro) entry.intro = b.text.slice(0, 400);
  }
  return entry.sections.length ? entry : null;
}

// The newest day that has notes of this kind, with every post of that day.
function newest(entries, wanted) {
  const some = entries.map(e => ({ ...e, sections: e.sections.filter(s => CLASS_SECTION.test(s.name) === wanted) })).filter(e => e.sections.length);
  const date = some.map(e => e.date).sort().at(-1);
  return some.filter((e, i) => e.date === date && some.findIndex(o => o.date === date && o.url === e.url) === i);
}
export const split = entries => ({ classes: newest(entries, true), general: newest(entries, false) });

// saved: the result of an earlier run. It keeps an announcement that has dropped off Blizzard's list, and is
// what the page shows while the forum does not answer.
export async function latestPatchNotes(request, saved) {
  const get = async path => (await request(FORUM + path, { headers: { Accept: 'application/json' } })).data;
  const list = await get('/groups/blizzard-tracker/posts.json');
  const posts = (Array.isArray(list) ? list : list?.posts || []).filter(p => FOREVER.includes(p.category_id));
  const titleOf = p => p.topic?.title || p.topic_title || '';
  const isHotfix = p => /^WoW:? Forever Hotfixes/i.test(titleOf(p));
  const topic = Math.max(HOTFIX_TOPIC, saved?.topic || 0, ...posts.filter(isHotfix).map(p => p.topic_id));
  const first = async id => (await get(`/t/${id}.json`))?.post_stream?.posts?.find(p => p.post_number === 1);
  const entries = [];
  const hotfixes = await first(topic);
  if (hotfixes) entries.push(...readHotfixes(hotfixes.cooked, `${FORUM}/t/${topic}`));
  const read = entries.length;
  for (const p of posts.filter(p => p.post_number === 1 && !isHotfix(p) && ANNOUNCEMENT.test(titleOf(p))).slice(0, 4)) {
    const post = await first(p.topic_id);
    // The hotfix topic is dated by Blizzard's own clock (California), so these are too.
    const date = new Date(p.created_at).toLocaleDateString('sv-SE', { timeZone: 'America/Los_Angeles' });
    const entry = post && readAnnouncement(post.cooked, { title: titleOf(p), date, url: `${FORUM}/t/${p.topic_id}` });
    if (entry) entries.push(entry);
  }
  const result = split([...entries, ...(saved?.classes || []), ...(saved?.general || [])]);
  return { topic, ...result, ok: read > 0 };
}
