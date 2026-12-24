// How many bosses of each raid a character has killed.
//
// Blizzard's boss kill statistics only have the last boss of a raid, and its raid encounters list is empty for
// WoW Forever. The Legacy challenges "Conqueror of the Wilds" and "Conqueror of the Deeps" do tick off every boss.
// Blizzard has two copies of each challenge, so the one with the most ticks counts.
// Those ticks are shared by all characters of a player. "Raids entered" is per character, and each raid has its own
// size, so a character that never entered a raid of that size gets none of them.
export const RAIDS = {
  'Barrow Deeps': { bosses: 8, challenges: [62035, 64020], entered: 933 },    // Total 10-player raids entered
  'Hyjal Summit': { bosses: 13, challenges: [62034, 64019], entered: 934 },   // Total 20-player raids entered
  "Onyxia's Lair": { bosses: 1 },   // one boss, so the number of kills is shown
};

// achievements: the list from /achievements. stats: all statistics in one list.
export function raidsOf(achievements, stats) {
  const count = x => stats.filter(x).reduce((n, s) => n + (s.quantity || 0), 0);
  return Object.fromEntries(Object.entries(RAIDS).map(([raid, r]) => {
    const kills = count(s => s.name?.includes(`(${raid})`));
    if (!r.challenges) return [raid, kills];
    // A finished challenge no longer lists every boss.
    const ticks = achievements.filter(a => r.challenges.includes(a.id)).map(a => a.completed_timestamp ? r.bosses : (a.criteria?.child_criteria || []).filter(c => c.is_completed).length);
    return [raid, Math.max(kills ? 1 : 0, count(s => s.id === r.entered) ? Math.max(0, ...ticks) : 0)];
  }));
}
