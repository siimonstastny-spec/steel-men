// STEEL MEN: Crew - the Defense mode of the simulation (block C24): endless waves of monsters out of the portals
// against the building, respawn of destroyed mechs. ArenaSim calls it when match.coop (world.defense set):
//   createDefense(sim) once  -> sim.monsters (monsters.js pool), sim.core (core.js), sim.defense (wave state below)
//   resetDefense(sim)        -> round start: wave 0, countdown world.defense.waves.firstBreak
//   stepWaves(sim, dt)       -> countdown / wave start / releasing monsters / wave cleared (before the monsters move)
//   stepRespawn(sim, dt)     -> destroyed mechs come back at their coopSpawn after the delay (end of the tick)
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
// }

import { EV } from './events.js';
import { createMonsterPool, resetMonsterPool, spawnMonster, MONSTER_STATE } from './monsters.js';
import { hashMechFlow } from './mechFlow.js';
import { createCore, resetCore } from './core.js';
import { resetMech } from './mech.js';
import { resetEnergy } from './energy.js';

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
  };
  for (let i = 0; i < sim.mechs.length; i++) {
    const s = sim.mechs[i].stats;
    s.monsterKillsByType = new Array(def.types.length).fill(0);   // kills per monster type (index into def.types)
    s.monsterKillsByTier = new Array(def.tiers.length).fill(0);   // kills per tier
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
  d.openPortals = 0;
  d.openMask = 0;
  openPortals(sim, 1, false);   // the portals of wave 1 are open from the start (no event)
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

/** Tier of a monster of wave `wave`: the highest reached, one lower at waves.lowerTierChance */
function pickTier(def, wave, rng) {
  const tiers = def.tiers;
  let t = 0;
  for (let i = 0; i < tiers.length; i++) if (tiers[i].fromWave <= wave) t = i;
  if (t > 0 && rng.chance(def.waves.lowerTierChance)) t--;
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
  if (boss) {
    const k = Math.max(0, Math.floor(wave / def.boss.every) - 1);   // 0 = the first boss wave
    type = def.boss.types[k % def.boss.types.length];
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
  const tier = pickTier(def, wave, rng);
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
    openPortals(sim, d.wave + 1, true);   // a new portal shows during the break before its wave
  }
}

/**
 * Respawn: a destroyed mech gets its time (respawn.base + perDeath x earlier deaths, at most max; whole ticks) the tick
 * it is found down, then comes back at its coopSpawn whole, same loadout, with respawn.protect s of damage protection
 * (MECH_RESPAWN). Its brain (bot) starts over. Protection runs out here too. No respawn after the round was decided.
 */
export function stepRespawn(sim, dt) {
  const r = sim.world.defense.respawn;
  const d = sim.defense;
  const mechs = sim.mechs;
  for (let i = 0; i < mechs.length; i++) {
    const m = mechs[i];
    if (m.protect > 0) m.protect = m.protect > dt ? m.protect - dt : 0;
    if (m.alive) continue;
    if (d.respawnTick[i] < 0) {
      if (sim.winnerTeam >= 0) continue;
      const delay = Math.min(r.base + r.perDeath * m.stats.deaths, r.max);
      m.stats.deaths++;
      d.respawnTick[i] = sim.tick + Math.max(1, Math.round(delay * sim.hz));
      continue;
    }
    if (sim.tick >= d.respawnTick[i] && sim.winnerTeam < 0) respawnMech(sim, i);
  }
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
  const t = sim.defense?.respawnTick[i] ?? -1;
  return t < 0 ? -1 : Math.max(0, (t - sim.tick) * sim.dt);
}

/** Adds the Defense state to a state hash (ArenaSim.stateHash's add) */
export function hashDefense(sim, add) {
  const d = sim.defense;
  add(d.wave); add(d.phase === DEFENSE_PHASE.ACTIVE ? 1 : 0); add(d.timer); add(d.toSpawn); add(d.bossToSpawn);
  add(d.waveTotal); add(d.spawned); add(d.killed); add(d.killedTotal); add(d.alive); add(d.bossAlive); add(d.spawnTimer);
  add(d.openPortals); add(d.openMask);
  for (let i = 0; i < d.respawnTick.length; i++) add(d.respawnTick[i]);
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
  }
  hashMechFlow(pool.mechFlow, add);
}

export { MONSTER_STATE };
