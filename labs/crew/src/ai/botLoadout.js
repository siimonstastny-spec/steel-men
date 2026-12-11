// STEEL MEN: Crew - the loadout a team deathmatch bot picks for its next lift ride (block C69): Easy = the simulation's
// random pick (reinforce.js pickBotChoice, sim.rng), Medium / Hard = a counter pick against the roles (block C66) of the
// enemy mechs that destroyed it. The roles come from src/loadout/roles.js (mechMetrics + rolesFromMetrics, the role list
// and thresholds of data/loadout.json roles - no role ids in this code), measured on the simulation's mech definitions;
// the counter rules are data (data/balance.json ai.counterPick, keyed by those role ids).
//
// The role thresholds live in the loadout catalog, which the simulation does not load, so the game hands them in once:
//   setBotLoadoutData({ catalog, balance })   after loadLoadoutData() (catalog.config.roles, catalog.baseMech) and with
//                                             the balance of the match (balance.ai.counterPick). Static data only.
// Without it (not wired, or a balance without counterPick) every bot keeps the random pick. Only the host runs brains,
// so the module-level data never splits the network peers.
//
//   counterMemory(difficultyId)              -> killers remembered (0 = random pick)
//   defRoleIds(def)                          -> role ids of a simulation mech definition (cached per definition)
//   counterChoice(sim, i, memory, count, span, rng) -> loadout index for mech i (sim.reinforce.defs[i]) or -1 (random)
// Deterministic: no Math.random, no clock; allocation only when a definition is measured the first time (a death).

import { mechMetrics, rolesFromMetrics } from '../loadout/roles.js';

let data = null;
const roleCache = new WeakMap();   // simulation mech definition -> [role ids]

/**
 * Hands in the static data (game wiring, tests). catalog = loadLoadoutData().catalog (roles = catalog.config.roles,
 * reference mech = catalog.baseMech, weapons); balance = the match's balance (ai.counterPick). Missing parts = no counter
 * pick. Role ids in counterPick.counters that data/loadout.json roles.list does not know are dropped (counterPickUnknown()).
 */
export function setBotLoadoutData({ catalog = null, balance = null, counterPick = balance?.ai?.counterPick } = {}) {
  const roles = catalog?.config?.roles;
  if (!roles || !counterPick || !catalog.baseMech) { data = null; return false; }
  const known = new Set((roles.list ?? []).map((r) => r.id));
  const unknown = [];
  const counters = {};
  for (const [id, list] of Object.entries(counterPick.counters ?? {})) {
    if (id.startsWith('_')) continue;
    if (!known.has(id)) { unknown.push(id); continue; }
    if (!Array.isArray(list)) continue;
    counters[id] = list.filter((r) => {
      const ok = typeof r === 'string' && known.has(r);
      if (!ok) unknown.push(String(r));
      return ok;
    });
  }
  data = {
    catalog,
    roles,
    unknown,
    missing: [...known].filter((id) => !Object.hasOwn(counters, id)),   // roles nobody wrote a counter rule for
    memory: counterPick.memory ?? {},
    secondaryShare: Number.isFinite(counterPick.secondaryShare) ? counterPick.secondaryShare : 0,
    olderShare: Number.isFinite(counterPick.olderShare) ? counterPick.olderShare : 1,
    counters,
  };
  return true;
}

/** Forgets the data (tests): every bot back to the random pick */
export function clearBotLoadoutData() { data = null; }

/** Is the counter pick wired (data handed in)? */
export const botLoadoutReady = () => data !== null;

/** Killers a bot of this difficulty remembers (0 = random pick: easy, or no data) */
export function counterMemory(difficultyId) {
  if (!data) return 0;
  const n = data.memory[difficultyId];
  return Number.isInteger(n) && n > 0 ? n : 0;
}

/** Role ids of counterPick.counters the role data does not know (dropped; tests / data checks) */
export const counterPickUnknown = () => (data ? data.unknown.slice() : []);

/** Role ids of the role data without a counter rule (their killers never steer the pick; tests / data checks) */
export const counterPickMissing = () => (data ? data.missing.slice() : []);

/**
 * A simulation mech definition (world.js prepareMech) as the balance mech roles.js mechMetrics measures: part HP and walk
 * speed without the pilot multipliers, weapon ids per mount, arm shields. So the metrics (and any new one C66 adds) stay
 * roles.js's own - nothing is measured twice.
 */
function asBalanceMech(def) {
  const pilotHp = def.pilot?.partHp > 0 ? def.pilot.partHp : 1;
  const pilotWalk = def.pilot?.walkSpeed > 0 ? def.pilot.walkSpeed : 1;
  const parts = {};
  for (const p of def.parts) parts[p.id] = p.hp / pilotHp;
  return {
    parts,
    walkSpeed: def.walkSpeed / pilotWalk,
    weapons: def.mounts.map((mt) => mt.weapon?.id ?? null),
    armShields: def.mounts.map((mt) => (mt.shieldHp > 0 ? { hp: mt.shieldHp } : null)),
  };
}

/** Role ids (strongest first, at most roles.maxBadges) of a simulation mech definition; [] without data */
export function defRoleIds(def) {
  if (!data || !def) return [];
  let ids = roleCache.get(def);
  if (!ids) {
    ids = rolesFromMetrics(data.roles, mechMetrics(data.catalog, asBalanceMech(def))).map((r) => r.id);
    roleCache.set(def, ids);
  }
  return ids;
}

/**
 * Counter pick of mech i among its loadout choices (sim.reinforce.defs[i]). memory = ring of killer role lists (newest at
 * index (count - 1) % memory.length; each entry an array of role ids, strongest first), count = killers seen, span = how
 * many of the newest count (counterMemory of the difficulty). Every choice scores by the counters of the remembered roles
 * (data counters); the best wins, ties drawn with rng (the bot's Rng).
 * Returns the loadout index or -1 (nothing scores: the simulation's random pick stays).
 */
export function counterChoice(sim, i, memory, count, span, rng) {
  if (!data || !sim.reinforce || count <= 0 || span <= 0) return -1;
  const defs = sim.reinforce.defs[i];
  if (!defs || defs.length < 2) return -1;
  const size = memory.length;
  if (size === 0) return -1;
  const seen = Math.min(count, size, span);
  let best = -1, bestScore = 0, ties = 0;
  for (let k = 0; k < defs.length; k++) {
    const mine = defRoleIds(defs[k]);
    let score = 0;
    let age = 1;
    for (let e = 0; e < seen; e++) {
      const killer = memory[(count - 1 - e + size * 2) % size];
      if (killer) {
        for (let r = 0; r < killer.length; r++) {
          const list = data.counters[killer[r]];
          if (!list) continue;
          const w = age * (r === 0 ? 1 : data.secondaryShare);
          for (let q = 0; q < mine.length; q++) if (list.includes(mine[q])) score += w;
        }
      }
      age *= data.olderShare;
    }
    if (score <= 0) continue;
    if (score > bestScore + 1e-9) { best = k; bestScore = score; ties = 1; }
    else if (Math.abs(score - bestScore) <= 1e-9 && rng.int(++ties) === 0) best = k;
  }
  return best;
}
