// Tank, healer or damage dealer. Blizzard shares the talents and gear someone had at their last logout, but not which talents
// they used for a boss kill, and no healing or damage totals. So the role someone plays most is worked out per logout: when
// a dungeon or raid was played in the hours before it, the role at that logout counts once. Solo play and PvP don't count.

// ---------- The role that fits the talents ----------
// The talent tree with the most points decides. A second set of talents (dual specialization) gives a second role.
const DAMAGE_ONLY = [3, 4, 8, 9];   // hunter, rogue, mage, warlock
const TREES = { Protection: 'tank', Holy: 'heal', Discipline: 'heal', Restoration: 'heal' };   // every other tree deals damage
// Bears and cats share the tree Feral Combat, but each takes a few talents the other has no use for.
const BEAR = ['Natural Reaction', 'Lacerate', 'Feral Instinct'], CAT = ['Predatory Discipline', 'Shifting Power'];

// Returns [tree, points in it, role, 1 when it is a guess], the active talents first. Empty when no talents are chosen.
export function specsOf(data, classId) {
  const groups = [...(data?.specialization_groups || [])].sort((a, b) => !!b.is_active - !!a.is_active);
  return groups.flatMap(g => {
    const top = [...(g.specializations || [])].sort((a, b) => (b.spent_points || 0) - (a.spent_points || 0))[0];
    if (!top?.spent_points) return [];
    const tree = top.specialization_name || top.specialization?.name || '';
    if (DAMAGE_ONLY.includes(classId)) return [[tree, top.spent_points, 'dps']];
    if (/^Feral/.test(tree)) {
      const names = (top.talents || []).map(t => t.talent?.name || t.spell_tooltip?.spell?.name), count = list => list.filter(n => names.includes(n)).length;
      const bear = count(BEAR), cat = count(CAT);
      return [[tree, top.spent_points, bear > cat ? 'tank' : 'dps', ...(bear === cat || (bear && cat && Math.abs(bear - cat) < 2) ? [1] : [])]];
    }
    return [[tree, top.spent_points, TREES[tree] || 'dps']];
  });
}

// ---------- The role that fits the gear ----------
// Tanks wear defense and healers wear healing. Several pieces say more than the talents: a bear and a cat share a tree.
const PIECES = 5, CAN = { tank: [1, 2, 11], heal: [2, 5, 7, 11] };
const kindOf = item => { const has = t => (item.stats || []).some(s => s.type?.type === t); return has('DEFENSE_SKILL_RATING') ? 'tank' : has('SPELL_HEALING_DONE') ? 'heal' : null; };
// Remembers what kind each item is, so gear of an earlier day (item numbers only) can be judged too.
export function learnKinds(items, kinds) { for (const i of items) if (i.item?.id) kinds.set(i.item.id, kindOf(i)); }
export function gearRole(ids, kinds, classId) {
  return ['tank', 'heal'].find(r => CAN[r].includes(classId) && ids.filter(id => kinds.get(id) === r).length >= PIECES) || null;
}
// Returns [role, 1 when it is a guess], or null when nothing is known.
export function roleAt(spec, gear, classId) {
  if (DAMAGE_ONLY.includes(classId)) return ['dps'];
  if (gear) return [gear];
  return spec?.[0] ? [spec[0][2], ...(spec[0][3] ? [1] : [])] : null;
}

// ---------- The role someone plays most in dungeons and raids ----------
const HOURS = 12, KEEP = 30, SURE = 2, SHARE = 0.75;
// times: when each dungeon or raid statistic last changed. Only what happened since the logout before counts.
export const playedBefore = (times, logout, previous = 0) => times.some(t => t <= logout + 60e3 && t > Math.max(previous, logout - HOURS * 3600e3));
// play: [logout, role, 1 when it is a guess], the last 30 with a dungeon or raid.
export function addPlay(play, logout, role) {
  if (!role || play.some(x => x[0] === logout)) return play;
  return [...play, [logout, ...role]].sort((a, b) => a[0] - b[0]).slice(-KEEP);
}
// Returns [role, 1 when it is a guess]. now: the role at the last logout, used until there is a dungeon or raid to count.
// It is no guess when only one role is possible, or when 2 or more logouts agree for at least three quarters.
export function mainRole(play, spec, now) {
  if (!now && !play.length) return null;
  const count = r => play.filter(x => x[1] === r).length, last = r => play.findLast(x => x[1] === r)?.[0] || 0;
  const role = play.length ? ['tank', 'heal', 'dps'].sort((a, b) => count(b) - count(a) || last(b) - last(a))[0] : now[0];
  const possible = new Set([...(spec || []).map(s => s[2]), ...play.map(x => x[1]), ...(now ? [now[0]] : [])]);
  const certain = play.filter(x => x[1] === role && !x[2]).length;
  const sure = possible.size === 1 && !now?.[1] || certain >= SURE && certain >= SHARE * play.length;
  return sure ? [role] : [role, 1];
}
