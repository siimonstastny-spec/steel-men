// STEEL MEN: Crew - mech paint per mech index (block C136): which palette colour (data/paints.json, index) each mech wears
// in a match without opposing mech teams. Part of the simulation folder (future host module) because it is a deterministic
// deal from the seed: pure, own Rng (never sim.rng: the fight stays as without colours), no three.js / DOM / clock. Looks
// only - nothing of the fight reads it, so it is not in the state hash.
//
//   paintsApply(match)                          -> true where the palette paints (co-op, Practice, free for all)
//   dealPaints(seed, humans, paletteSize, out?) -> Int16Array palette index per mech
//
// humans[i] = palette index the human of mech i chose (>= 0), or -1 = a bot. Bots get distinct colours from a seeded
// shuffle of the palette, the humans' colours left out while there are enough; past that the shuffle repeats (still
// skipping the humans' colours while any other is left). Two humans may wear the same colour (decided in C136: it is
// their own choice, and the name tags tell them apart). Same seed + same humans = the same colours on every peer
// (seedFrom first: a host's string seed and a mirror's uint32 seed agree, like src/net/botNames.js).
import { Rng, seedFrom } from './Rng.js';

/** Mixed into the seed so the deal does not follow the simulation's own first rolls */
const PAINT_SALT = 0x2c1b3c6d;

/**
 * Match flags (src/sim/match.js) where the palette paints: co-op (Defense, Monster Hunter), Practice (C135) and free for
 * all (C20: no teams, so no team colour to read - decided in C136). Every other mode (duel / Elimination, team deathmatch,
 * Steelfront, campaign, targets) keeps the team colours (MECH_VIEW.modelTeamColors): there the colour says friend or foe.
 */
export const PAINT_MATCH_FLAGS = Object.freeze(['coop', 'practice', 'ffa']);

/** Does the palette paint the mechs of this match (resolveMatch result)? Team modes keep the team colours. */
export function paintsApply(match, flags = PAINT_MATCH_FLAGS) {
  if (!match) return false;
  // truthy, not === true: resolveMatch gives Practice `match.practice` = its respawn rules (an object) [C136 QA]
  for (const f of flags) if (match[f]) return true;
  return false;
}

/**
 * Palette index per mech: humans keep theirs (clamped into the palette, else 0), bots get a seeded deal.
 * @param {number|string} seed     the match seed (sim.matchSeed)
 * @param {ArrayLike<number>} humans  per mech: chosen palette index, -1 = bot
 * @param {number} paletteSize     colours in the palette (>= 1)
 * @param {Int16Array} [out]       reused when long enough
 */
export function dealPaints(seed, humans, paletteSize, out = null) {
  const n = humans.length;
  const res = out && out.length >= n ? out : new Int16Array(n);
  const size = Math.max(1, paletteSize | 0);
  const taken = new Uint8Array(size);
  for (let i = 0; i < n; i++) {
    const h = humans[i];
    if (h >= 0) { res[i] = h < size ? h : 0; taken[res[i]] = 1; }
  }
  // seeded shuffle of the palette (Fisher-Yates), free colours first, the humans' ones last
  const rng = new Rng((seedFrom(seed) ^ PAINT_SALT) >>> 0);
  const order = new Int16Array(size);
  for (let k = 0; k < size; k++) order[k] = k;
  for (let k = size - 1; k > 0; k--) {
    const j = rng.int(k + 1);
    const t = order[k]; order[k] = order[j]; order[j] = t;
  }
  const free = [];
  const busy = [];
  for (let k = 0; k < size; k++) (taken[order[k]] ? busy : free).push(order[k]);
  const deck = free.length > 0 ? free : busy;   // every colour taken by humans: bots share them
  let next = 0;
  for (let i = 0; i < n; i++) {
    if (humans[i] >= 0) continue;
    res[i] = deck[next % deck.length];
    next++;
  }
  return res;
}
