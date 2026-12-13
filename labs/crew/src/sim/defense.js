// STEEL MEN: Crew - the Defense mode of the simulation (block C24): endless waves of monsters out of the portals
// against the building, respawn of destroyed mechs. ArenaSim calls it when match.coop (world.defense set):
//   createDefense(sim) once  -> sim.monsters (monsters.js pool), sim.core (core.js), sim.defense (wave state below)
//   resetDefense(sim)        -> round start: wave 0, countdown world.defense.waves.firstBreak
//   stepWaves(sim, dt)       -> countdown / wave start / releasing monsters / wave cleared (before the monsters move)
//   stepRespawn(sim, dt)     -> destroyed mechs come back at their coopSpawn after the delay (end of the tick); C75: with
//                               the defenders' bunker of the arena by lift instead (defenseLift.js)
//   hashDefense(sim, add)    -> state hash part
// Waves (data/defense.json waves / boss): wave w brings waveMonsterCount() monsters (boss waves: escortShare of them
// plus the bosses first), one every waves.spawnInterval s from a portal picked by sim.rng, while fewer than
// waves.maxAlive live (the rest waits). The wave is cleared when all were released and none lives -> break -> next.
// The round never ends here: only the building (core.js) ends it.
//
// sim.defense = {
//   wave,            // current wave (0 = the countdown before the first one); after the end = the wave reached
//   phase,           // DEFENSE_PHASE.BREAK (countdown, timer) | ACTIVE (monsters coming)
//   timer,           // s left of the break (0 while active)
//   toSpawn,         // normal monsters of this wave still waiting in the portals
//   bossToSpawn,     // bosses of this wave still waiting
//   waveTotal, waveBosses,   // monsters (bosses included) / bosses of this wave
//   spawned, killed, // of this wave so far
//   killedTotal,     // monsters killed this round
//   alive, bossAlive,// living monsters / bosses now
//   spawnTimer,      // s until the next monster may leave a portal
//   respawnTick[i],  // tick at which destroyed mech i comes back (-1 = none pending)
//   portalOrder[],   // portal indexes in opening order (fixed per simulation, see portalOrder)
//   openPortals,     // how many of portalOrder are open (data waves.portals; monsters come only out of those)
//   openMask,        // bit p set = portal p open (portalOpen(sim, p))
//   readyMask,       // C79: bit i = human mech i pressed 'ready' during the first countdown (latched for the round)
//   readyArm,        // C79 review V1: bit i = mech i sent ready !== true in this round's first countdown (armed)
//   readyHumans,     // C79: bit i = mech i is a human defender who counts for 'everyone ready' now, refreshed every
//                    //      tick of the first countdown (stepReady); bots and AI-driven (dropped / left) players never
// }
// C79 'ready': stepReady(sim, cmdOf) reads cmd.ready of every human mech during the FIRST countdown (wave 0, break);
// once all humans (at least one) are ready the countdown drops to waves.readyBreak s (only shortens). A human whose
// command has aiDriven === true (network host: its SlotBrain - the player dropped or left, the AI drives) is left out.
// readyCounts() = HUD.

import { EV } from './events.js';
import { createMonsterPool, resetMonsterPool, spawnMonster, MONSTER_STATE } from './monsters.js';
import { hashMechFlow } from './mechFlow.js';
import { createCore, resetCore } from './core.js';
import { resetMech } from './mech.js';
import { resetEnergy } from './energy.js';
import { createCrystals, resetCrystals, awardWave, hashCrystals } from './crystals.js';   // block C74
import { createStructures, hashStructures, createMechNav } from './structures.js';                     // block C74
import { createDefenseLift, resetDefenseLift, stepLiftBays, queueLift, startLiftRides, liftRiding, hashDefenseLift }
  from './defenseLift.js';                                                                              // block C75
import { wipeOnDeath } from './upgrades.js';                                                           // block C78

const EPS = 1e-6;

/** sim.defense.phase */
export const DEFENSE_PHASE = Object.freeze({ BREAK: 'break', ACTIVE: 'active' });

/** Monsters of wave `wave` for one defender (rounded first, so perExtraMech 1 gives exact multiples - block C36) */
const soloCount = (def, wave) => Math.max(1, Math.round(def.waves.first + def.waves.perWave * (wave - 1)));

/** Defender multiplier of the monster counts: 1 + waves.perExtraMech x (mechs - 1), bots included (C36) */
const mechMul = (def, mechs) => 1 + def.waves.perExtraMech * Math.max(0, mechs - 1);

/** Normal monsters of wave `wave` with `mechs` mechs in the round (before the boss-wave escort share) */
export function waveMonsterCount(def, wave, mechs) {
  return Math.max(1, Math.round(soloCount(def, wave) * mechMul(def, mechs)));
}

/** Wave `wave` is a boss wave (every boss.every-th) */
export const isBossWave = (def, wave) => def.boss.every > 0 && wave > 0 && wave % def.boss.every === 0;

/** Bosses of a wave */
export const waveBossCount = (def, wave) => (isBossWave(def, wave) ? def.boss.count : 0);

/** Non-boss monsters of a wave (a boss wave brings boss.escortShare of the normal count, x defenders like it) */
export function waveEscortCount(def, wave, mechs) {
  if (!isBossWave(def, wave)) return waveMonsterCount(def, wave, mechs);
  return Math.round(Math.round(soloCount(def, wave) * def.boss.escortShare) * mechMul(def, mechs));
}

/** HP / damage multiplier of a wave (growth after the first) */
const waveHpMul = (def, wave) => 1 + def.waves.hpPerWave * (wave - 1);
const waveDamageMul = (def, wave) => 1 + def.waves.damagePerWave * (wave - 1);

/** Sets up the Defense state on a simulation whose world has world.defense (ArenaSim constructor) */
export function createDefense(sim) {
  const def = sim.world.defense;
  sim.monsters = createMonsterPool(sim.world, sim.rules);
  sim.core = createCore(def.core);
  sim.defense = {
    wave: 0,
    phase: DEFENSE_PHASE.BREAK,
    timer: 0,
    toSpawn: 0,
    bossToSpawn: 0,
    waveTotal: 0,
    waveBosses: 0,
    spawned: 0,
    killed: 0,
    killedTotal: 0,
    alive: 0,
    bossAlive: 0,
    spawnTimer: 0,
    respawnTick: sim.mechs.map(() => -1),
    portalOrder: portalOrder(sim),   // portal indexes in opening order (fixed)
    openPortals: 0,                  // how many of portalOrder are open
    openMask: 0,                     // bit p set = portal p open
    lift: null,                      // C75: the defenders' bunker lift (defenseLift.js), null = coopSpawns
    readyMask: 0,                    // C79: humans ready in the first countdown (bit = mech index)
    readyHumans: 0,                  // C79: humans who count for 'everyone ready'
    readyArm: 0,                     // C79 review V1: mechs that sent ready !== true this round (only those may be ready)
  };
  sim.defense.lift = createDefenseLift(sim);
  for (let i = 0; i < sim.mechs.length; i++) {
    const s = sim.mechs[i].stats;
    s.monsterKillsByType = new Array(def.types.length).fill(0);   // kills per monster type (index into def.types)
    s.monsterKillsByTier = new Array(def.tiers.length).fill(0);   // kills per tier
  }
  // block C74: points, crystals (crystals.js) and structures (structures.js) when the data has a build section and the
  // match has building on (match.defenseBuild, a start option: off = no points, crystals, structures or build commands,
  // everything as before C74)
  // the mech grid (bots round the map walls and the structures, the cut-off check) in every Defense match (C75 QA)
  sim.mechNav = createMechNav(sim);
  sim.crystals = null;
  sim.structures = null;
  if (def.build && sim.match.defenseBuild !== false) {
    createCrystals(sim);
    createStructures(sim);
  }
}

/** Round start: no monsters, the building whole, the countdown to wave 1 (the mechs were reset by ArenaSim) */
export function resetDefense(sim) {
  const def = sim.world.defense;
  const d = sim.defense;
  resetMonsterPool(sim.monsters);
  resetCore(sim.core);
  d.wave = 0;
  d.phase = DEFENSE_PHASE.BREAK;
  d.timer = def.waves.firstBreak;
  d.toSpawn = 0; d.bossToSpawn = 0; d.waveTotal = 0; d.waveBosses = 0;
  d.spawned = 0; d.killed = 0; d.killedTotal = 0; d.alive = 0; d.bossAlive = 0;
  d.spawnTimer = 0;
  d.respawnTick.fill(-1);
  d.readyMask = 0;     // C79
  d.readyHumans = 0;
  d.readyArm = 0;      // C79 review V1: a new round arms again
  if (d.lift) resetDefenseLift(sim);   // C75: the round starts with every defender riding up from the bunker
  d.openPortals = 0;
  d.openMask = 0;
  openPortals(sim, 1, false);   // the portals of wave 1 are open from the start (no event)
  if (sim.crystals) resetCrystals(sim);   // C74 (the structures were reset by ArenaSim.reset before the spawn roll)
  d.readyHumans = humanMask(sim);         // C79 (after resetCrystals: its human flags)
}

// ------------------------------------------------------------------------------------------------ C79 'ready'

/**
 * C79: mech i has a player in this match (from the match, fixed for the round). With points (C74) the crystals' human
 * flags (crystals.js isHuman at the round start - HostSession does not call setHuman today, so they equal the match
 * rule); else the same rule as crystals.js isHuman (kept in step by hand, docs/notes/c79-intro-flyover.md "Místa, která
 * se rozejdou"). Whether that player is still there is the command's aiDriven (stepReady).
 */
function readyHuman(sim, i) {
  const h = sim.defense.human;
  if (h) return h[i] === 1;
  const e = sim.match?.mechs?.[i];
  if (e && e.human === true) return true;
  if (sim.autoPlayer && i === sim.playerIndex) return false;
  return !sim.mechs[i].spawn.ai;
}

/** C79: bit i = mech i counts for 'everyone ready' */
function humanMask(sim) {
  let m = 0;
  for (let i = 0; i < sim.mechs.length && i < READY_BITS; i++) if (readyHuman(sim, i)) m |= 1 << i;
  return m;
}

const READY_BITS = 31;   // C79: mech bits of readyMask / readyHumans (int32, the sign bit unused)

/** C79: the first countdown is running (wave 0, break, round not decided): 'ready' counts */
export const firstCountdown = (sim) => {
  const d = sim.defense;
  return !!d && d.wave === 0 && d.phase === DEFENSE_PHASE.BREAK && sim.winnerTeam < 0;
};

/**
 * C79, every tick before stepWaves (ArenaSim.step 1e): in the first countdown every human mech whose command has
 * ready === true is marked ready (latched while it stays human); once all humans (at least one) are ready the countdown
 * drops to waves.readyBreak s (only shortens). [C79 QA] a human mech whose command has aiDriven === true (the network
 * host's SlotBrain: the player dropped / left, the AI drives) does not count this tick and loses its latch (back: it
 * counts again, its client keeps sending ready). playerCmd as in ArenaSim.step (sim.commandFor).
 * [C79 review V1] 'ready' counts only once the mech has sent ready !== true in this round (d.readyArm, like the upgrade
 * key's HELD_RELEASE): a last-round command the host repeats after a restart (HostSession clears c.last without ready) or
 * a client frame before its own resetRound cannot make it ready. The arm stays through a drop (a returning client keeps
 * sending its level).
 */
export function stepReady(sim, playerCmd) {
  if (!firstCountdown(sim)) return;
  const d = sim.defense;
  let humans = humanMask(sim);
  let ready = d.readyMask;
  for (let i = 0; i < sim.mechs.length && i < READY_BITS; i++) {
    const bit = 1 << i;
    if ((humans & bit) === 0) continue;
    const c = sim.commandFor(i, playerCmd);
    if (c.aiDriven === true) humans &= ~bit;
    else if (c.ready !== true) d.readyArm |= bit;
    else if ((d.readyArm & bit) !== 0) ready |= bit;
  }
  d.readyHumans = humans;
  d.readyMask = ready & humans;
  const rb = sim.world.defense.waves.readyBreak;
  if (humans !== 0 && d.readyMask === humans && d.timer > rb) d.timer = rb;
}

const bitCount = (v) => { let n = 0; for (let x = v >>> 0; x !== 0; x &= x - 1) n++; return n; };

/**
 * C79 (HUD): out.on = the first countdown runs, out.ready / out.need = humans ready / counting, out.own = the own mech
 * (sim.playerIndex) is ready, out.shortened = everyone ready (the countdown is at readyBreak or below). Fills out.
 */
export function readyCounts(sim, out) {
  const d = sim.defense;
  out.on = firstCountdown(sim);
  const humans = d ? d.readyHumans | 0 : 0;
  const ready = d ? d.readyMask & humans : 0;
  out.need = bitCount(humans);
  out.ready = bitCount(ready);
  out.own = sim.playerIndex < READY_BITS && (ready & (1 << sim.playerIndex)) !== 0;
  out.shortened = humans !== 0 && ready === humans;
  return out;
}

/**
 * Opening order of the portals: first the one the first defender's guard post faces (direction building -> its
 * spawn), then by the angle from that direction (ties: lower index). Deterministic, once per simulation.
 * C36: an arena with portalOrder 'data' opens them in array order.
 */
function portalOrder(sim) {
  const def = sim.world.defense;
  if (def.portalOrderData) return def.portals.map((p, i) => i);
  const core = def.core;
  const s = sim.mechs[0].spawn;
  let ux = s.x - core.x, uz = s.z - core.z;
  const ul = Math.sqrt(ux * ux + uz * uz);
  if (ul > EPS) { ux /= ul; uz /= ul; } else { ux = 0; uz = 1; }
  const angleOf = (p) => {
    const px = p.x - core.x, pz = p.z - core.z;
    const pl = Math.sqrt(px * px + pz * pz);
    return pl > EPS ? Math.acos(Math.max(-1, Math.min(1, (px * ux + pz * uz) / pl))) : 0;
  };
  return def.portals.map((p, i) => ({ i, a: angleOf(p) })).sort((a, b) => a.a - b.a || a.i - b.i).map((e) => e.i);
}

/** Portals open for wave `wave` with the round's mechs (data waves.portals; missing = all) */
export function portalCount(def, wave, mechs) {
  const n = def.portals.length;
  const p = def.waves.portals;
  if (!p) return n;
  const byWaves = p.perWaves > 0 ? Math.floor(Math.max(0, wave - 1) / p.perWaves) : 0;
  return Math.min(n, Math.max(1, Math.floor(p.base + p.perExtraMech * Math.max(0, mechs - 1) + byWaves)));
}

/** Opens the portals wave `wave` needs (never closes one); PORTAL_OPEN per newly opened portal when emit */
function openPortals(sim, wave, emit) {
  const def = sim.world.defense;
  const d = sim.defense;
  const want = portalCount(def, wave, sim.mechs.length);
  while (d.openPortals < want) {
    const pi = d.portalOrder[d.openPortals];
    d.openPortals++;
    d.openMask |= 1 << pi;
    if (emit) {
      const p = def.portals[pi];
      sim.events.push(EV.PORTAL_OPEN, pi, d.openPortals, wave, p.x, 0, p.z);
    }
  }
}

/** Portal p is open (view / HUD / bots) */
export const portalOpen = (sim, p) => (sim.defense.openMask & (1 << p)) !== 0;

/**
 * Starts wave `wave` now (normally after the break; tests / debug may jump): its monsters wait in the portals.
 * WAVE_START (a = wave, b = monsters, c = bosses).
 */
export function startWave(sim, wave) {
  const def = sim.world.defense;
  const d = sim.defense;
  d.wave = wave;
  d.phase = DEFENSE_PHASE.ACTIVE;
  d.timer = 0;
  d.bossToSpawn = waveBossCount(def, wave);
  d.toSpawn = waveEscortCount(def, wave, sim.mechs.length);
  d.waveTotal = d.toSpawn + d.bossToSpawn;
  d.waveBosses = d.bossToSpawn;
  d.spawned = 0;
  d.killed = 0;
  d.spawnTimer = 0;
  openPortals(sim, wave, true);   // normally opened at the end of the wave before already
  sim.events.push(EV.WAVE_START, wave, d.waveTotal, d.waveBosses);
}

/** Monster type of a normal monster of wave `wave`: waves.weights by the simulation's rng */
function pickType(def, wave, rng) {
  const ws = def.waves.weights;
  let sum = 0;
  for (let i = 0; i < ws.length; i++) {
    const e = ws[i];
    if (wave >= e.fromWave) sum += e.weight + e.perWave * (wave - e.fromWave);
  }
  let roll = rng.next() * sum;
  let last = ws[0].type;
  for (let i = 0; i < ws.length; i++) {
    const e = ws[i];
    if (wave < e.fromWave) continue;
    last = e.type;
    roll -= e.weight + e.perWave * (wave - e.fromWave);
    if (roll < 0) return e.type;
  }
  return last;
}

/**
 * Tier of a monster of wave `wave`: the highest reached, one lower at waves.lowerTierChance. C104: boss-only tiers
 * (tiers.list[].bossOnly) are skipped - bosses get them by boss.repeatTiers (spawnNext)
 */
function pickTier(def, wave, rng) {
  const tiers = def.tiers;
  let t = 0, below = 0;
  for (let i = 1; i < tiers.length; i++) {
    if (tiers[i].bossOnly || tiers[i].fromWave > wave) continue;
    below = t; t = i;
  }
  if (t > 0 && rng.chance(def.waves.lowerTierChance)) t = below;
  return t;
}

/** Releases the next monster of the wave (a boss first) from a random open portal; false when the pool is full */
function spawnNext(sim) {
  const def = sim.world.defense;
  const d = sim.defense;
  const rng = sim.rng;
  const wave = d.wave;
  const pi = d.portalOrder[rng.int(d.openPortals)];
  const portal = def.portals[pi];
  const ang = rng.angle();
  const rad = rng.next() * portal.radius;
  const x = portal.x + Math.cos(ang) * rad;
  const z = portal.z + Math.sin(ang) * rad;
  let hpMul = waveHpMul(def, wave);
  let damageMul = waveDamageMul(def, wave);
  const boss = d.bossToSpawn > 0;
  let type;
  let repeatTier = -1;   // C104: tier of a boss of a repeat cycle (-1 = the wave's tier)
  if (boss) {
    const k = Math.max(0, Math.floor(wave / def.boss.every) - 1);   // 0 = the first boss wave
    const nt = def.boss.types.length;
    type = def.boss.types[k % nt];
    const cycle = Math.floor(k / nt);   // 0 = the first pass through boss.types, 1 = the first repeat ...
    const rt = def.boss.repeatTiers;
    if (cycle > 0 && rt.length > 0) repeatTier = rt[(cycle - 1 < rt.length ? cycle : rt.length) - 1];
    hpMul *= (1 + def.boss.hpPerBoss * k) * (1 + def.boss.hpPerExtraMech * Math.max(0, sim.mechs.length - 1));
    damageMul *= 1 + def.boss.damagePerBoss * k;
  } else {
    type = pickType(def, wave, rng);
    // C48 balance after C54: common monsters' HP x waves.hpByMechs[defenders - 1] (beyond the list its last value) -
    // maxAlive caps how many fight at once, so more defenders face fewer monsters per head (boss: boss.hpPerExtraMech)
    const byMechs = def.waves.hpByMechs;
    const n = byMechs.length;
    const mechs = sim.mechs.length < 1 ? 1 : sim.mechs.length;
    if (n > 0) hpMul *= byMechs[(mechs < n ? mechs : n) - 1];
  }
  const picked = pickTier(def, wave, rng);   // always (the rng stream stays the same for a repeat boss)
  const tier = repeatTier >= 0 ? repeatTier : picked;
  const slot = spawnMonster(sim, type, tier, x, z, portal.yaw, pi, hpMul, damageMul);
  if (slot < 0) return false;
  d.spawned++;
  if (boss) {
    d.bossToSpawn--;
    const e = sim.events.push(EV.BOSS_SPAWN, slot, type, wave, x, 0, z);
    if (e) e.u = sim.monsters.list[slot].id;
  } else {
    d.toSpawn--;
  }
  return true;
}

/** Countdown, wave start, releasing monsters, wave cleared. Nothing after the round was decided. */
export function stepWaves(sim, dt) {
  if (sim.winnerTeam >= 0) return;
  const def = sim.world.defense;
  const d = sim.defense;
  const w = def.waves;
  if (d.phase === DEFENSE_PHASE.BREAK) {
    d.timer -= dt;
    if (d.timer <= 0) startWave(sim, d.wave + 1);
    return;
  }
  const pool = sim.monsters;
  d.spawnTimer -= dt;
  while (d.spawnTimer <= 0 && (d.bossToSpawn > 0 || d.toSpawn > 0) && d.alive < w.maxAlive && pool.active < pool.capacity) {
    if (!spawnNext(sim)) break;
    d.spawnTimer += w.spawnInterval;
  }
  if (d.spawnTimer < 0) d.spawnTimer = 0;   // waiting for room does not bank releases
  if (d.toSpawn === 0 && d.bossToSpawn === 0 && d.alive === 0) {
    d.phase = DEFENSE_PHASE.BREAK;
    d.timer = w.breakSeconds;
    sim.events.push(EV.WAVE_CLEARED, d.wave, 0, w.breakSeconds);
    if (sim.crystals) awardWave(sim);   // C74: build.wavePoints for every defender
    openPortals(sim, d.wave + 1, true);   // a new portal shows during the break before its wave
  }
}

/**
 * Respawn: a destroyed mech gets its time (respawn.base + perDeath x earlier deaths, at most max; whole ticks) the tick
 * it is found down, then comes back at its coopSpawn whole, same loadout, with respawn.protect s of damage protection
 * (MECH_RESPAWN). Its brain (bot) starts over. Protection runs out here too. No respawn after the round was decided.
 * C75: with the defenders' bunker (sim.defense.lift) the mech whose time is over waits for a free bay and rides up
 * (defenseLift.js) instead of appearing at its coopSpawn; a riding / queued mech starts no new countdown.
 * C78: match options defenseRespawnBetweenWaves (respawnReady: only in the break, all waiting at once) and
 * defenseDeathWipe (upgrades.js wipeOnDeath when the death is counted).
 */
export function stepRespawn(sim, dt) {
  const r = sim.world.defense.respawn;
  const d = sim.defense;
  const lift = d.lift;
  const mechs = sim.mechs;
  if (lift && sim.winnerTeam < 0) stepLiftBays(sim);   // C75: rides first (a mech at the top is alive below)
  for (let i = 0; i < mechs.length; i++) {
    const m = mechs[i];
    if (m.protect > 0) m.protect = m.protect > dt ? m.protect - dt : 0;
    if (m.alive) continue;
    if (lift && liftRiding(lift, i)) continue;   // C75: waits for a bay / rides up
    if (d.respawnTick[i] < 0) {
      if (sim.winnerTeam >= 0) continue;
      const delay = Math.min(r.base + r.perDeath * m.stats.deaths, r.max);
      m.stats.deaths++;
      d.respawnTick[i] = sim.tick + Math.max(1, Math.round(delay * sim.hz));
      // C78: match option "death wipes upgrades and points" (only with points: building on)
      if (sim.match.defenseDeathWipe === true && sim.crystals) wipeOnDeath(sim, i);
      continue;
    }
    if (respawnReady(sim, i)) {
      if (lift) queueLift(sim, i);   // C75: the bay queue (FIFO by this tick, then index)
      else respawnMech(sim, i);
    }
  }
  if (lift && respawnAllowed(sim)) startLiftRides(sim);
}

/** C78: match option "respawn only between waves" (match.defenseRespawnBetweenWaves) */
const betweenWaves = (sim) => sim.match.defenseRespawnBetweenWaves === true;

/** C78 QA: is any defender (mech; all mechs of a Defense round are defenders) alive? */
function defenderAlive(sim) {
  const mechs = sim.mechs;
  for (let i = 0; i < mechs.length; i++) if (mechs[i].alive) return true;
  return false;
}

/**
 * C78: the one condition of "respawn only between waves": the destroyed wait for the break while a wave runs - but only
 * while some defender is alive (coordinator's decision after QA: with no defender alive - a solo player without bots -
 * the last monster could keep the wave going for ever; then the normal respawn delay applies as with the option off,
 * and once someone lives again the rule holds again for the rest).
 */
function holdForBreak(sim) {
  return betweenWaves(sim) && sim.defense.phase !== DEFENSE_PHASE.BREAK && defenderAlive(sim);
}

/**
 * C75: the one place that decides whether mechs whose respawn is due may come back now (coopSpawn or lift): never after the
 * round was decided; C78 not while holdForBreak.
 */
function respawnAllowed(sim) {
  return sim.winnerTeam < 0 && !holdForBreak(sim);
}

/**
 * C78: destroyed mech i (its death counted: respawnTick set) may come back now. Normally once its delay is over; with
 * "respawn only between waves" in the break the delay does not count: every waiting mech comes back at the start of the
 * break (all at once; with the bunker through the bay queue), a mech destroyed during a break at once.
 */
function respawnReady(sim, i) {
  if (!respawnAllowed(sim)) return false;
  return (betweenWaves(sim) && sim.defense.phase === DEFENSE_PHASE.BREAK) || sim.tick >= sim.defense.respawnTick[i];
}

/**
 * C78: destroyed mech i waits for the end of the wave ("respawn only between waves", a wave running) - HUD text instead of
 * the countdown of respawnLeft; false while no defender is alive (holdForBreak: then the countdown runs)
 */
export function respawnWaitsForBreak(sim, i) {
  const d = sim.defense;
  if (!d || d.phase !== DEFENSE_PHASE.ACTIVE || !holdForBreak(sim)) return false;
  const m = sim.mechs[i];
  return !!m && !m.alive && d.respawnTick[i] >= 0 && !(d.lift && d.lift.rideTicks[i] > 0);
}

/**
 * The respawn shared by the modes (Defense here, team deathmatch in reinforce.js, block C67): mech i whole at its
 * mech.spawn (x, z, yaw), same round statistics, reactor reset. Sets no protection, sends no event and leaves the
 * brain (bot) reset to the mode, after its own state is set (the brain may read it).
 */
export function restoreMech(sim, i) {
  const m = sim.mechs[i];
  resetMech(m, true);   // keeps the round statistics
  resetEnergy(sim, m);
  return m;
}

function respawnMech(sim, i) {
  const m = restoreMech(sim, i);
  m.protect = sim.world.defense.respawn.protect;
  sim.defense.respawnTick[i] = -1;
  sim.brains[i]?.reset(sim);
  sim.events.push(EV.MECH_RESPAWN, i, 0, m.protect, m.x, 0, m.z);
}

/** Seconds until destroyed mech i comes back (HUD; -1 = alive / none pending) */
export function respawnLeft(sim, i) {
  const lift = sim.defense?.lift;
  if (lift && lift.rideTicks[i] > 0) return lift.rideTicks[i] * sim.dt;   // C75: riding up - the ride's time left
  const t = sim.defense?.respawnTick[i] ?? -1;
  return t < 0 ? -1 : Math.max(0, (t - sim.tick) * sim.dt);
}

/** Adds the Defense state to a state hash (ArenaSim.stateHash's add) */
export function hashDefense(sim, add) {
  const d = sim.defense;
  add(d.wave); add(d.phase === DEFENSE_PHASE.ACTIVE ? 1 : 0); add(d.timer); add(d.toSpawn); add(d.bossToSpawn);
  add(d.waveTotal); add(d.spawned); add(d.killed); add(d.killedTotal); add(d.alive); add(d.bossAlive); add(d.spawnTimer);
  add(d.openPortals); add(d.openMask);
  add(d.readyMask); add(d.readyHumans); add(d.readyArm);   // C79 (readyArm: host only, not on the wire)
  for (let i = 0; i < d.respawnTick.length; i++) add(d.respawnTick[i]);
  if (d.lift) hashDefenseLift(sim, add);   // C75 (no bunker: the hash as before)
  const c = sim.core;
  add(c.hp); add(c.alive ? 1 : 0);
  const pool = sim.monsters;
  add(pool.nextId); add(pool.active);
  for (let i = 0; i < pool.list.length; i++) {
    const m = pool.list[i];
    if (!m.active) continue;
    add(m.id); add(m.type); add(m.tier); add(m.x); add(m.z); add(m.yaw); add(m.hp); add(m.state); add(m.timer);
    add(m.target); add(m.strikeTarget); add(m.thinkTimer); add(m.direct ? 1 : 0); add(m.alive ? 1 : 0); add(m.lastHitBy);
    add(m.sight ? 1 : 0); add(m.bestDist); add(m.stuck); add(m.calm); add(m.anchor ? 1 : 0); add(m.ringS);
    add(m.ringBest); add(m.ringStuck); add(m.ringBlocked); add(m.ringOut);   // C48
    if (sim.structures) { add(m.structure); add(m.structureSight ? 1 : 0); }   // C74 (off: the hash as before C74)
  }
  hashMechFlow(pool.mechFlow, add);
  if (sim.crystals) hashCrystals(sim, add);       // C74: points, crystals
  if (sim.structures) hashStructures(sim, add);   // C74: structures, flow rebuild
}

export { MONSTER_STATE };
