// Gear score of a character, the number the GearScore add-ons for WoW Forever show. The formula and its numbers come from
// GearScoreLite by Mirrikat45, as used by the add-ons GearScore Forever and TacoTip: only the item level, quality and slot
// of each item count, not enchants. Blizzard's API leaves out the item level since the end of November 2026, so it is read once per item from
// Wowhead's WoW Forever tooltips and kept in guild-details.json.

const SLOT = {
  HEAD: 1, CHEST: 1, ROBE: 1, LEGS: 1, SHOULDER: .75, WAIST: .75, FEET: .75, HAND: .75,
  NECK: .5625, CLOAK: .5625, WRIST: .5625, FINGER: .5625, TRINKET: .5625,
  TWOHWEAPON: 2, WEAPON: 1, WEAPONMAINHAND: 1, WEAPONOFFHAND: 1, SHIELD: 1, HOLDABLE: 1,
  RANGED: .3164, RANGEDRIGHT: .3164, THROWN: .3164, RELIC: .3164,
};
// [a, b] per quality: (item level - a) / b. The second table is for item levels far above what level 60 offers.
const LOW = { 2: [8, 2], 3: [.75, 1.8], 4: [26, 1.2] }, HIGH = { 2: [73, 1], 3: [81.375, .8125], 4: [91.45, .65] };
const HIGH_FROM = { 2: 138, 3: 148, 4: 168 };
const QUALITY = { POOR: 0, COMMON: 1, UNCOMMON: 2, RARE: 3, EPIC: 4, LEGENDARY: 5, ARTIFACT: 6, HEIRLOOM: 7 };

export function itemScore(level, quality, type) {
  let q = QUALITY[quality], scale = 1;
  if (q == null || !SLOT[type]) return 0;
  if (q === 5 || q === 6) { q = 4; scale = 1.3; } else if (q === 7) q = 3; else if (q <= 1) { q = 2; scale = .005; }
  const [a, b] = q === 4 && level < 100 ? [.25, 1.6275] : level < HIGH_FROM[q] ? LOW[q] : HIGH[q];
  return Math.max(0, Math.floor((level - a) / b * 1.8618 * SLOT[type] * scale));
}

// worn: [slot, item id, quality, inventory type, item level when Blizzard sends one]. Returns the score, and how many items
// have no known level: those count as 0, so the real score is higher. items: slot -> [item level or 0, its part of the score].
export function gearScore(worn, levels, hunter) {
  const hands = worn.filter(x => /_HAND$/.test(x[0])), half = hands.length === 2 && hands.some(x => x[3] === 'TWOHWEAPON') ? .5 : 1;
  const items = {};
  let score = 0, unknown = 0;
  for (const [slot, id, quality, type, sent] of worn) {
    const level = sent || levels[id]?.[0];
    items[slot] = [level || 0, 0];
    if (!level) { if (SLOT[type]) unknown++; continue; }
    const hand = /_HAND$/.test(slot);
    const part = itemScore(level, quality, type) * (hunter && hand ? .3164 : hunter && slot === 'RANGED' ? 5.3224 : 1) * (hand ? half : 1);
    items[slot][1] = Math.round(part);
    score += part;
  }
  return { score: Math.floor(score), unknown, items };
}

// levels: item id -> [item level or 0 when Wowhead does not know the item, day it was read]. Adds the missing ones.
const TRY_AGAIN = 7 * 864e5, MAX_LOOKUPS = 600, MAX_FAILURES = 5;
export async function readItemLevels(ids, levels, day) {
  const todo = [...new Set(ids)].filter(id => !levels[id] || (!levels[id][0] && Date.now() - new Date(levels[id][1]) > TRY_AGAIN)).slice(0, MAX_LOOKUPS);
  let read = 0, failed = 0;
  const worker = async () => {
    for (let id; failed < MAX_FAILURES && (id = todo.shift());) {
      try {
        const r = await fetch(`https://nether.wowhead.com/forever/tooltip/item/${id}`, { signal: AbortSignal.timeout(10e3) });
        if (r.status === 404) { levels[id] = [0, day]; continue; }
        if (!r.ok) { failed++; continue; }
        const level = +(/<!--ilvl-->(\d+)/.exec((await r.json()).tooltip)?.[1] || 0);
        levels[id] = [level, day];
        if (level) read++;
      } catch { failed++; }
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  return { read, failed };
}
