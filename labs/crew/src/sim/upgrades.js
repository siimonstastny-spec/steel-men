// STEEL MEN: Crew - upgrades of the own mech in the Defense mode (block C78, user 2026-12-11, docs/blocks/C78.md).
// A mech buys levels in the branches of data/defense.json `upgrades` (damage, fire rate + reload, cooling) with its
// personal points (crystals.js). A level multiplies a pilot factor (src/sim/pilot.js applyUpgradeMods: the same keys
// and code paths as the pilot's skills, on top of the pilot's bonus). Levels open with beaten bosses: none before the boss
// of firstUnlockWave is beaten, then unlockEveryBoss more per beaten boss wave (up to maxLevel). Only with points
// (match.defenseBuild on and a build section) and an upgrades section; bots never buy (their brains never set the
// command). Deterministic, allocation-free per tick (the combined pilot object is built only when levels change).
//
//   createUpgrades(sim, raw) once        -> sim.upgrades (null without points or data); raw = balance.defense.upgrades
//   resetUpgrades(sim)                   -> round start: every level 0, nothing unlocked, presses must be released first
//   upgradeCommand(sim, mech, cmd)       -> the command's `upgrade` (0 none, 1.. = branch + 1; acts when it changes to a
//                                           non-zero branch - an edge like buildOp): buy the next level of that branch
//   stepUpgrades(sim)                    -> unlocks levels when a boss wave's bosses are beaten (EV.UPGRADES_UNLOCKED)
//   wipeOnDeath(sim, i)                  -> match option defenseDeathWipe: levels and points of a destroyed mech to 0
//   hashUpgrades(sim, add), mirrorUpgrades(sim, b, extraMech) (network client)
// [C134] Monster Hunter full repair (data upgrades.repair { cost }): the command's upgrade = UPGRADE_REPAIR_OP buys it (the
// same edge rule), fixed price, everything to its max (buyRepair, EV.HUNT_REPAIR); fullRepairNeeded / fullRepairCost for
// the HUD, the purchase control and the Hunter bots (HunterBrain sets the command - the only bots that buy anything).
//
// sim.upgrades = { def (prepared data), branches (count), level: Uint8Array(mechs x branches) (mech i branch b at
//   i x branches + b), held: Uint8Array(mechs) (the command's upgrade last tick; HELD_RELEASE = wait for a 0), unlocked
//   (levels open per branch), factors (scratch) }

import { EV } from './events.js';
import { applyUpgradeMods, UPGRADE_MOD_KEYS } from './pilot.js';
import { spendPoints } from './crystals.js';
import { endWorkOf, WORK_END } from './structures.js';   // review V2: the work ends before the points are wiped
import { DEFENSE_PHASE } from './defense.js';
import { needsRepair, repairParts } from './service.js';   // [C134] the full repair (Monster Hunter)
import { refillAux } from './auxWeapons.js';               // [C134] slot ammo full with it (as the C60 service)

/** Highest level a branch may reach in the data (the network packs a level into 4 bits) */
export const UPGRADE_LEVEL_MAX = 15;
/** Most branches the data may have (key of applyUpgradeMods: 4 bits per branch; the command carries branch + 1 in a u8) */
export const UPGRADE_BRANCHES_MAX = 4;
/**
 * EV.UPGRADE_DENIED.b: why a purchase was refused (HUD text: defense.upgrade.deny.<key>). [C134] NOTHING = the full repair:
 * nothing to repair (whole mech) or the mech is destroyed (it comes back whole anyway); the event's c = UPGRADE_REPAIR_OP - 1.
 */
export const UPGRADE_DENY = Object.freeze({ LOCKED: 1, MAX: 2, POINTS: 3, ROUND: 4, NOTHING: 5 });
/**
 * [C134] The command's `upgrade` value of the Monster Hunter full repair (data upgrades.repair; user 2026-12-15: "full repair
 * za 100. nebude se navyšovat a bude mu jedno, kolik toho opraví. prostě full"): one above the branches (the command byte
 * carries 0..127, protocol.js cleanUpgrade lets it through since protocol 34).
 */
export const UPGRADE_REPAIR_OP = UPGRADE_BRANCHES_MAX + 1;
/** [C105] data upgrades.unlock: 'open' = every level open from the start (missing = unlocked by beaten bosses, C78) */
export const UPGRADE_UNLOCK = Object.freeze({ OPEN: 'open' });

const LEVEL_BITS = 4;
const HELD_RELEASE = 255;   // held after a reset: a purchase needs the command's upgrade at 0 first (a stale press)

const num = (v, what) => {
  if (!Number.isFinite(v) || v < 0) throw new Error(`defense: upgrades.${what} must be a number >= 0`);
  return v;
};

/**
 * Data upgrades (data/defense.json) -> prepared rules, null = no section. Throws on broken data (like defenseWorld.js).
 * Order of branches = the command's branch index.
 */
export function prepareUpgrades(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const branches = [];
  for (const [id, b] of Object.entries(raw.branches ?? {})) {
    if (id.startsWith('_')) continue;
    // one key ({ mod, perLevel }) or several ({ mods: { key: perLevel } }, e.g. cooling: dissipation + heat per shot)
    const src = b?.mods && typeof b.mods === 'object' ? Object.entries(b.mods) : [[b?.mod, b?.perLevel]];
    const mods = [];
    for (const [mod, per] of src) {
      if (typeof mod === 'string' && mod.startsWith('_')) continue;
      if (!UPGRADE_MOD_KEYS.includes(mod)) {
        throw new Error(`defense: upgrades.branches.${id} key ${mod} must be one of ${UPGRADE_MOD_KEYS.join(', ')}`);
      }
      // a level may lower a factor (heat per shot): any finite number, the factor at maxLevel is checked below
      if (!Number.isFinite(per)) throw new Error(`defense: upgrades.branches.${id}.${mod} must be a number`);
      mods.push({ mod, perLevel: per });
    }
    if (mods.length === 0) throw new Error(`defense: upgrades.branches.${id} changes nothing`);
    branches.push({ id, index: branches.length, mods, mod: mods[0].mod, perLevel: mods[0].perLevel });
  }
  if (branches.length === 0) return null;
  if (branches.length > UPGRADE_BRANCHES_MAX) throw new Error(`defense: upgrades has more than ${UPGRADE_BRANCHES_MAX} branches`);
  const maxLevel = Math.floor(num(raw.maxLevel, 'maxLevel'));
  if (maxLevel > UPGRADE_LEVEL_MAX) throw new Error(`defense: upgrades.maxLevel above ${UPGRADE_LEVEL_MAX}`);
  for (const br of branches) {   // a falling factor (heat per shot -8 % a level) must stay above 0 at the top level
    for (const m of br.mods) {
      if (!(1 + m.perLevel * maxLevel > 0)) throw new Error(`defense: upgrades.branches.${br.id}.${m.mod} reaches 0 at maxLevel`);
    }
  }
  // [C105] unlock 'open' (Monster Hunter: no bosses) = every level open from the round start; the boss keys are not read
  const open = raw.unlock === UPGRADE_UNLOCK.OPEN;
  return {
    branches,   // [{ id, index, mods: [{ mod, perLevel }], mod / perLevel = the first of mods }]
    open,
    firstUnlockWave: open ? 1 : Math.max(1, Math.floor(num(raw.firstUnlockWave, 'firstUnlockWave'))),
    unlockEveryBoss: open ? 0 : Math.floor(num(raw.unlockEveryBoss, 'unlockEveryBoss')),
    maxLevel,
    costBase: num(raw.cost?.base, 'cost.base'),
    costStep: num(raw.cost?.step, 'cost.step'),
    // [C134] the full repair (Monster Hunter data upgrades.repair { cost }): a fixed price, null = none (Defense)
    repair: raw.repair && typeof raw.repair === 'object' ? { cost: num(raw.repair.cost, 'repair.cost') } : null,
  };
}

/** Sets up sim.upgrades on a Defense simulation with points (ArenaSim constructor, after createDefense) */
export function createUpgrades(sim, raw) {
  sim.upgrades = null;
  if (!sim.crystals) return;   // no points (building off / no build section): no upgrades
  const def = prepareUpgrades(raw);
  if (!def) return;
  const n = sim.mechs.length;
  const factors = {};
  for (const k of UPGRADE_MOD_KEYS) factors[k] = 1;
  sim.upgrades = {
    def,
    branches: def.branches.length,
    level: new Uint8Array(n * def.branches.length),
    held: new Uint8Array(n).fill(HELD_RELEASE),
    unlocked: 0,
    factors,
  };
}

/** Round start: no levels (every mech back to its pilot bonus), nothing unlocked */
export function resetUpgrades(sim) {
  const u = sim.upgrades;
  u.level.fill(0);
  u.held.fill(HELD_RELEASE);
  u.unlocked = u.def.open ? u.def.maxLevel : 0;   // [C105] unlock 'open': all of them from the start (no event)
  for (let i = 0; i < sim.mechs.length; i++) applyLevels(u, i, sim.mechs[i]);
}

/** Price of level `level` (1 = the first) of any branch */
export const upgradeCost = (def, level) => def.costBase + def.costStep * level;

/** Level of branch b of mech i (0 without upgrades) */
export const upgradeLevel = (sim, i, b) => {
  const u = sim.upgrades;
  return u && b >= 0 && b < u.branches && i >= 0 && i < sim.mechs.length ? u.level[i * u.branches + b] : 0;
};

/** Levels open per branch now (0 without upgrades / before the first boss) */
export const upgradesUnlocked = (sim) => sim.upgrades?.unlocked ?? 0;

/** Price of the next level of branch b of mech i (Infinity at the data's maximum / without upgrades) */
export function nextUpgradeCost(sim, i, b) {
  const u = sim.upgrades;
  if (!u || b < 0 || b >= u.branches) return Infinity;
  const lv = u.level[i * u.branches + b];
  return lv >= u.def.maxLevel ? Infinity : upgradeCost(u.def, lv + 1);
}

/**
 * The factors of mech index i's levels onto `mech` (the simulation's mech or a client's predicted copy): x (1 + perLevel x
 * level) per branch on its pilot key; pilot.js applyUpgradeMods builds the combined object only when the levels changed
 */
function applyLevels(u, i, mech) {
  const f = u.factors;
  for (let k = 0; k < UPGRADE_MOD_KEYS.length; k++) f[UPGRADE_MOD_KEYS[k]] = 1;
  const nb = u.branches;
  let key = 0;
  for (let b = 0; b < nb; b++) {
    const lv = u.level[i * nb + b];
    if (lv === 0) continue;
    const mods = u.def.branches[b].mods;
    for (let k = 0; k < mods.length; k++) f[mods[k].mod] *= 1 + mods[k].perLevel * lv;
    key += lv * 2 ** (b * LEVEL_BITS);
  }
  applyUpgradeMods(mech, f, key);
}

/** The command's purchase (an edge: a new non-zero branch); before the bodies move, like the build ops */
export function upgradeCommand(sim, mech, cmd) {
  const u = sim.upgrades;
  const i = mech.index;
  const raw = cmd.upgrade;
  // [C134] UPGRADE_REPAIR_OP = the full repair (only with data upgrades.repair; otherwise ignored like any bad value)
  const op = Number.isInteger(raw) && ((raw > 0 && raw <= u.branches) || (raw === UPGRADE_REPAIR_OP && u.def.repair)) ? raw : 0;
  const held = u.held[i];
  u.held[i] = op;
  if (op === 0 || op === held || held === HELD_RELEASE) return;
  if (op === UPGRADE_REPAIR_OP) buyRepair(sim, i);
  else buy(sim, i, op - 1);
}

// [C134] needsRepair's limits for "everything at its max" (cap 1; hpEps = the service's tolerance of quantised HP, so the
// network client's local check agrees with the host) - one object, hpEps set before each use (no allocation)
const FULL = { cap: 1, hpEps: 0 };

/**
 * [C134] Mech i has something the full repair would fix: a part below its max HP, a broken / lost arm, an arm shield below
 * its max, slot ammo below full (service.js needsRepair with cap 1). False for a destroyed mech (it comes back whole).
 * Shared by the simulation (buyRepair), the HUD / UpgradeControl (local refusal) and the bots (HunterBrain).
 */
export function fullRepairNeeded(sim, i) {
  const m = sim.mechs[i];
  if (!m || !m.alive) return false;
  FULL.hpEps = sim.rules.defense?.serviceHpEps ?? 0;
  return needsRepair(m, FULL);
}

/** [C134] Price of the full repair (Infinity without it: Defense, or no upgrades) */
export const fullRepairCost = (sim) => sim.upgrades?.def.repair?.cost ?? Infinity;

/**
 * [C134] Mech i buys the full repair: refused when the round is decided (ROUND), with nothing to repair / destroyed
 * (NOTHING) or without the points (POINTS); else the fixed price (never raised) and everything back to its max at once:
 * every part's HP, broken / lost arms working again (ARM_RESTORED, as the C60 service), arm shields, slot ammo
 * (service.js repairParts with rate 1 x max in one step, cap 1). EV.HUNT_REPAIR a = mech, v = points paid.
 */
function buyRepair(sim, i) {
  const u = sim.upgrades;
  const cost = u.def.repair.cost;
  let deny = 0;
  if (sim.winnerTeam >= 0) deny = UPGRADE_DENY.ROUND;
  else if (!fullRepairNeeded(sim, i)) deny = UPGRADE_DENY.NOTHING;
  else if (!(sim.defense.points[i] >= cost)) deny = UPGRADE_DENY.POINTS;
  if (deny !== 0) { sim.events.push(EV.UPGRADE_DENIED, i, deny, UPGRADE_REPAIR_OP - 1); return; }
  spendPoints(sim, i, cost);
  const m = sim.mechs[i];
  refillAux(m);
  repairParts(sim, m, 1, 1, 0, 1, FULL.hpEps);   // + max per part in one step: everything to its max (cap 1)
  const e = sim.events.push(EV.HUNT_REPAIR, i, 0, 0, m.x, 0, m.z);
  if (e) e.v = cost;
}

/** Mech i buys the next level of branch b (checks: round, maximum, unlocked, points) */
function buy(sim, i, b) {
  const u = sim.upgrades;
  const k = i * u.branches + b;
  const lv = u.level[k];
  let deny = 0;
  if (sim.winnerTeam >= 0) deny = UPGRADE_DENY.ROUND;
  else if (lv >= u.def.maxLevel) deny = UPGRADE_DENY.MAX;
  else if (lv >= u.unlocked) deny = UPGRADE_DENY.LOCKED;
  const cost = upgradeCost(u.def, lv + 1);
  if (deny === 0 && !(sim.defense.points[i] >= cost)) deny = UPGRADE_DENY.POINTS;
  if (deny !== 0) { sim.events.push(EV.UPGRADE_DENIED, i, deny, b); return; }
  spendPoints(sim, i, cost);
  u.level[k] = lv + 1;
  applyLevels(u, i, sim.mechs[i]);
  const m = sim.mechs[i];
  const e = sim.events.push(EV.UPGRADE, i, b, lv + 1, m.x, 0, m.z);
  if (e) e.v = cost;
}

/**
 * Boss waves from firstUnlockWave on whose bosses are beaten: every wave before the current one was cleared; the current
 * one counts once its bosses are all out and dead (or it was cleared - the break after it)
 */
function beatenBossWaves(sim, first) {
  const every = sim.world.defense.boss.every;
  if (!(every > 0)) return 0;
  const d = sim.defense;
  const done = d.phase === DEFENSE_PHASE.BREAK || (d.waveBosses > 0 && d.bossToSpawn === 0 && d.bossAlive === 0);
  const last = done ? d.wave : d.wave - 1;
  if (last < first) return 0;
  return Math.floor(last / every) - Math.floor((first - 1) / every);
}

/** Unlocks levels after a beaten boss (end of the tick's kills); EV.UPGRADES_UNLOCKED when more are open */
export function stepUpgrades(sim) {
  const u = sim.upgrades;
  const def = u.def;
  if (def.open) return;   // [C105] everything open since the reset
  const open = Math.min(def.maxLevel, def.unlockEveryBoss * beatenBossWaves(sim, def.firstUnlockWave));
  if (open <= u.unlocked) return;
  const before = u.unlocked;
  u.unlocked = open;
  sim.events.push(EV.UPGRADES_UNLOCKED, open, before, sim.defense.wave);
}

/**
 * Match option defenseDeathWipe (defense.js stepRespawn, once per death): the destroyed mech loses its levels (back to its
 * pilot bonus) and its points; its structures stay (they belong to the defence). EV.UPGRADES_LOST when it lost anything.
 */
export function wipeOnDeath(sim, i) {
  const d = sim.defense;
  const u = sim.upgrades;
  // C78 review V2: an unfinished own build ends first (its full refund would come later this tick from stepWork and
  // survive the wipe) - the refund lands in the points wiped below
  endWorkOf(sim, i, WORK_END.DEAD);
  let levels = 0;
  if (u) {
    const nb = u.branches;
    for (let b = 0; b < nb; b++) { levels += u.level[i * nb + b]; u.level[i * nb + b] = 0; }
    if (levels > 0) applyLevels(u, i, sim.mechs[i]);
  }
  const points = d.points ? d.points[i] : 0;
  if (d.points) d.points[i] = 0;
  if (levels > 0 || points > 0) sim.events.push(EV.UPGRADES_LOST, i, levels, points);
}

/** State hash part (ArenaSim.stateHash's add) */
export function hashUpgrades(sim, add) {
  const u = sim.upgrades;
  add(u.unlocked);
  for (let i = 0; i < u.held.length; i++) add(u.held[i]);
  for (let k = 0; k < u.level.length; k++) add(u.level[k]);
}

/**
 * Network client (NetMirror, before the prediction's replay): the snapshot's levels of the own mech and the open levels
 * into the mirror; the own mech's factors onto the mirror's mech and `extraMech` (the predicted copy: heat, fire rate).
 * b = decoded build section (protocol.js readBuild): { ownIndex, upgradesPresent, unlocked, levels[] }.
 */
export function mirrorUpgrades(sim, b, extraMech = null) {
  const u = sim.upgrades;
  if (!b.upgradesPresent) return;
  u.unlocked = b.unlocked;
  const oi = b.ownIndex;
  if (!(oi >= 0 && oi < sim.mechs.length)) return;
  const nb = u.branches;
  for (let k = 0; k < nb; k++) u.level[oi * nb + k] = b.levels[k];
  applyLevels(u, oi, sim.mechs[oi]);
  if (extraMech) applyLevels(u, oi, extraMech);
}
