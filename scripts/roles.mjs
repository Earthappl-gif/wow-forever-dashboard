// Tank, healer or damage dealer, from the talents Blizzard shares per character. The talent tree with the most points decides.
// A second set of talents (dual specialization) gives a second role.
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
