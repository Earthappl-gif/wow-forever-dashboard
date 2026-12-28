// How many guild raids each member was in.
//
// Blizzard doesn't say who raided together. It does give, per character, the last time they went into a raid of each size,
// with every logout. That is read after each logout and kept, so a history builds up. When MIN members or more went into the
// same raid within minutes of each other, it was a guild raid. Everyone who went in during that evening was there.
export const MIN = 5;                          // this many members together make it a guild raid
const GAP = 30 * 60e3, EVENING = 4 * 3600e3;   // at most this long between two people going in, and for latecomers and people coming back

// Statistics "Total 10-, 20- and 40-player raids entered". Upper Blackrock Spire counts as a 10-player raid too, see below.
const ENTERED = { 'Barrow Deeps': 933, 'Hyjal Summit': 934, "Onyxia's Lair": 64184 };
const DEEPS = 'Barrow Deeps', DEEPS_CHALLENGES = [62035, 64020], DEEPS_LAST_BOSS = 63581;

// Boss kills in Barrow Deeps, to tell it apart from Upper Blackrock Spire. A finished challenge no longer counts bosses.
function deepsKills(achievements, stats) {
  const found = achievements.filter(a => DEEPS_CHALLENGES.includes(a.id));
  const kills = a => (a.criteria?.child_criteria || []).reduce((n, c) => n + (c.is_completed ? c.amount || 1 : 0), 0);
  return { kills: Math.max(0, ...found.map(kills)), done: found.some(a => a.completed_timestamp) ? 1 : 0, last: stats.find(s => s.id === DEEPS_LAST_BOSS)?.quantity || 0 };
}
const spireKill = stats => Math.max(0, ...stats.filter(s => /\([^()]*Blackrock Spire\)/.test(s.name || '') && !/Lower|Wyrmthalak/.test(s.name)).map(s => s.last_updated_timestamp || 0));

// Adds what is new since the logout before. log: { deeps, visits: [[raid, time, 1 when it may have been Blackrock Spire]] }.
export function addVisits(log, achievements, stats) {
  const now = deepsKills(achievements, stats), old = log?.deeps, visits = [...(log?.visits || [])];
  for (const [raid, id] of Object.entries(ENTERED)) {
    const s = stats.find(x => x.id === id), t = s?.quantity > 0 && s.last_updated_timestamp;
    if (!t || visits.some(v => v[0] === raid && v[1] >= t)) continue;
    const sure = raid !== DEEPS || (old && (now.kills > old.kills || now.last > old.last || now.done > old.done));
    const spire = !sure && spireKill(stats);
    if (spire > t && spire < t + EVENING) continue;
    visits.push(sure ? [raid, t] : [raid, t, 1]);
  }
  return { deeps: now, visits };
}

// members: id -> log. Returns the guild raids, oldest first: { raid, t, who: [ids] }.
// since: when this started. Of the time before it only everyone's last visit is known, so only the last raid is complete.
export function guildRaids(members, since) {
  const nights = [];
  for (const raid of Object.keys(ENTERED)) {
    const all = Object.entries(members).flatMap(([id, m]) => m.visits.filter(v => v[0] === raid).map(v => ({ id, t: v[1], sure: !v[2] }))).sort((a, b) => a.t - b.t);
    const sure = all.filter(v => v.sure), found = [];
    for (let i = 0; i < sure.length;) {
      let j = i + 1;
      while (j < sure.length && sure[j].t - sure[j - 1].t <= GAP) j++;
      const start = sure[i].t;
      if (new Set(sure.slice(i, j).map(v => v.id)).size < MIN) { i = j; continue; }
      const end = Math.max(start + EVENING, sure[j - 1].t);
      found.push({ raid, t: start, who: [...new Set(all.filter(v => v.t >= start - GAP && v.t <= end).map(v => v.id))] });
      while (j < sure.length && sure[j].t <= end) j++;
      i = j;
    }
    nights.push(...found.filter((n, i) => n.t >= since || !(found[i + 1]?.t < since)));
  }
  return nights.sort((a, b) => a.t - b.t);
}

// Someone who left long ago: the raid keeps its number of people, without who it was.
export function forget(members, id) {
  if (!members[id]) return;
  const free = Object.keys(members).filter(k => k.startsWith('x')).map(k => +k.slice(1));
  if (members[id].visits.length) members['x' + (Math.max(0, ...free) + 1)] = { visits: members[id].visits };
  delete members[id];
}
