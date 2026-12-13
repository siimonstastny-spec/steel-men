// STEEL MEN: Crew - points and crystals of the Defense mode (block C74, user decision 2026-12-11,
// docs/modes/defense-build-proposal.md chapter 5). Points are personal (never sent to another player), live only in the
// round and buy structures (structures.js). Every mech starts the round with build.startPoints; a cleared wave gives every
// defender build.wavePoints directly (bots too: they never spend them). A killed monster drops a crystal with its type's
// points (+ build.weakPoints when the killing hit struck a weak spot) where it died; a HUMAN mech (sim.defense.human[i],
// not a bot) that comes within crystal.pickRadius picks it up and gets the points; after crystal.life s it vanishes.
// Deterministic (no randomness), allocation-free per tick; runs only on a world with world.defense.build.
//
//   createCrystals(sim) once        -> sim.crystals (pool below); sim.defense.points / pointsEarned / pointsSpent / human
//   resetCrystals(sim)              -> round start: no crystals, every mech at build.startPoints, nothing earned / spent
//   stepCrystals(sim, dt)           -> life, pick-up (after the bodies and projectiles moved)
//   dropCrystal(sim, x, z, points)  -> a crystal (monsters.js killMonster); the oldest makes room when the pool is full
//   addPoints / spendPoints         -> the points of a mech (earned / spent statistics of the round)
//   awardWave(sim)                  -> the wave bonus (defense.js, WAVE_CLEARED)
//   setHuman(sim, i, human)         -> marks who is a human (for a host that wants it; NOT called today: the humans come
//                                      from the match at the round start - isHuman; a dropped player keeps picking up)
//
// sim.crystals = { list, capacity, nextId, active }; crystal = { slot, id, active, x, z, points, life }
// sim.defense.points[i] (current, may be fractional: repairs cost per HP), pointsEarned[i] / pointsSpent[i] (round totals,
// refunds count back into earned - see addPoints), human[i] (1 = picks up crystals).

import { EV } from './events.js';

/** EV.POINTS.b: why points were added */
// [C105] Monster Hunter: HUNT_DAMAGE = the wave's share of the monster's HP (perPercent), HUNT_KILL = the killing blow's bonus
export const POINTS_REASON = Object.freeze({ CRYSTAL: 0, WAVE: 1, REFUND: 2, HUNT_DAMAGE: 3, HUNT_KILL: 4 });

function createCrystal(slot) {
  return { slot, id: 0, active: false, x: 0, z: 0, points: 0, life: 0 };
}

/** Pool + point arrays on a Defense simulation with a build section (defense.js createDefense) */
export function createCrystals(sim) {
  const capacity = Math.max(1, Math.floor(sim.rules.defense.build.crystalCapacity));
  const list = new Array(capacity);
  for (let i = 0; i < capacity; i++) list[i] = createCrystal(i);
  sim.crystals = { list, capacity, nextId: 1, active: 0 };
  const n = sim.mechs.length;
  const d = sim.defense;
  d.points = new Float64Array(n);
  d.pointsEarned = new Float64Array(n);
  d.pointsSpent = new Float64Array(n);
  d.human = new Uint8Array(n);
}

/** Round start: no crystal; every mech has the start points; humans = the match's non-AI mechs (host may change it) */
export function resetCrystals(sim) {
  const pool = sim.crystals;
  for (let i = 0; i < pool.list.length; i++) {
    const c = pool.list[i];
    c.active = false; c.id = 0; c.life = 0; c.points = 0;
  }
  pool.nextId = 1;
  pool.active = 0;
  const d = sim.defense;
  const def = sim.world.defense;
  const start = def.build ? def.build.startPoints : (def.points?.start ?? 0);   // [C105] Monster Hunter: points.start
  for (let i = 0; i < sim.mechs.length; i++) {
    d.points[i] = start;
    d.pointsEarned[i] = 0;
    d.pointsSpent[i] = 0;
    d.human[i] = isHuman(sim, i) ? 1 : 0;
  }
}

/**
 * Who picks up crystals, from the match (review D6: never set from outside, so no round can forget it): a network
 * match marks its players' mechs human (matchSetup matchOptions -> match.mechs[i].human; every network mech is `ai`,
 * a SlotBrain drives it); else a mech without AI, except mech 0 driven by the AI (autoPlayer: tests, dev/defense-sim).
 */
function isHuman(sim, i) {
  const e = sim.match?.mechs?.[i];
  if (e && e.human === true) return true;
  if (sim.autoPlayer && i === sim.playerIndex) return false;
  return !sim.mechs[i].spawn.ai;
}

/**
 * Marks mech i as driven by a human (1) or by the AI (0). Only humans pick up crystals. Part of the state (hash); call
 * before the tick's step. [C79 review D2] Nothing calls it today: HostSession does not, the flags stay as isHuman set
 * them at the round start (from the match). A dropped player's 'ready' is handled apart (cmd.aiDriven, defense.js).
 */
export function setHuman(sim, i, human) {
  const d = sim.defense;
  if (d?.human && i >= 0 && i < d.human.length) d.human[i] = human ? 1 : 0;
}

/** Points of mech i (0 without a build section) */
export const pointsOf = (sim, i) => (sim.defense?.points ? sim.defense.points[i] : 0);

/** Adds points to mech i (earned this round); reason = POINTS_REASON (EV.POINTS for WAVE / REFUND) */
export function addPoints(sim, i, amount, reason) {
  const d = sim.defense;
  if (!d?.points || !(amount > 0) || i < 0 || i >= d.points.length) return;
  d.points[i] += amount;
  if (reason === POINTS_REASON.REFUND) d.pointsSpent[i] -= amount;   // a refund undoes spending (net spent)
  else d.pointsEarned[i] += amount;
  if (reason !== POINTS_REASON.CRYSTAL) sim.events.push(EV.POINTS, i, reason, amount);
}

/** Takes points from mech i (spent this round); the caller checked there are enough */
export function spendPoints(sim, i, amount) {
  const d = sim.defense;
  if (!d?.points || !(amount > 0)) return;
  d.points[i] -= amount;
  if (d.points[i] < 0) d.points[i] = 0;
  d.pointsSpent[i] += amount;
}

/** The wave bonus: every defender (living or not, bots too) gets build.wavePoints */
export function awardWave(sim) {
  const b = sim.world.defense.build;
  if (!b) return;   // [C105] Monster Hunter pays by damage instead (defense.js payHunt)
  const v = b.wavePoints;
  if (!(v > 0)) return;
  for (let i = 0; i < sim.mechs.length; i++) addPoints(sim, i, v, POINTS_REASON.WAVE);
}

/** A crystal with `points` at (x, z); a full pool drops its oldest crystal (least life left, lowest slot) first */
export function dropCrystal(sim, x, z, points) {
  const pool = sim.crystals;
  if (!pool || !(points > 0) || !sim.world.defense.build) return -1;   // [C105] Monster Hunter: no crystals
  const list = pool.list;
  let slot = -1;
  for (let i = 0; i < list.length; i++) if (!list[i].active) { slot = i; break; }
  if (slot < 0) {
    let least = Infinity;
    for (let i = 0; i < list.length; i++) if (list[i].life < least) { least = list[i].life; slot = i; }
    expire(sim, list[slot]);
  }
  const c = list[slot];
  c.active = true;
  c.id = pool.nextId++;
  c.x = x; c.z = z;
  c.points = points;
  c.life = sim.world.defense.build.crystal.life;
  pool.active++;
  const e = sim.events.push(EV.CRYSTAL_DROP, slot, 0, points, x, 0, z);
  if (e) e.u = c.id;
  return slot;
}

function expire(sim, c) {
  c.active = false;
  sim.crystals.active--;
  const e = sim.events.push(EV.CRYSTAL_EXPIRE, c.slot, 0, 0, c.x, 0, c.z);
  if (e) e.u = c.id;
}

/** Life runs down; a living human mech within pickRadius picks a crystal up (mech order decides a tie) */
export function stepCrystals(sim, dt) {
  const pool = sim.crystals;
  if (!pool || pool.active === 0 || !sim.world.defense.build) return;   // [C105] Monster Hunter: never a crystal
  const r = sim.world.defense.build.crystal.pickRadius;
  const r2 = r * r;
  const mechs = sim.mechs;
  const human = sim.defense.human;
  const list = pool.list;
  for (let k = 0; k < list.length; k++) {
    const c = list[k];
    if (!c.active) continue;
    c.life -= dt;
    if (c.life <= 0) { c.life = 0; expire(sim, c); continue; }
    if (sim.winnerTeam >= 0) continue;   // a decided round keeps its score
    for (let i = 0; i < mechs.length; i++) {
      const m = mechs[i];
      if (!m.alive || human[i] !== 1) continue;
      const dx = m.x - c.x, dz = m.z - c.z;
      if (dx * dx + dz * dz > r2) continue;
      c.active = false;
      pool.active--;
      addPoints(sim, i, c.points, POINTS_REASON.CRYSTAL);
      const e = sim.events.push(EV.CRYSTAL_PICK, k, i, c.points, c.x, 0, c.z);
      if (e) e.u = c.id;
      break;
    }
  }
}

/** State hash part (ArenaSim.stateHash's add) */
export function hashCrystals(sim, add) {
  const d = sim.defense;
  for (let i = 0; i < d.points.length; i++) { add(d.points[i]); add(d.pointsEarned[i]); add(d.pointsSpent[i]); add(d.human[i]); }
  const pool = sim.crystals;
  add(pool.nextId); add(pool.active);
  for (let i = 0; i < pool.list.length; i++) {
    const c = pool.list[i];
    if (!c.active) continue;
    add(c.id); add(c.x); add(c.z); add(c.points); add(c.life);
  }
}

/**
 * Network client (NetMirror): the snapshot's points and crystals into the mirror's state (no events). b = decoded
 * build section (protocol.js readBuild): { ownIndex, points, earned, spent, crystalsPresent, crystalCap, crystalNextId,
 * crystals[] }. Points are personal: only the own mech's travel (the others stay 0 on a client); the crystals and the
 * round stats (earned / spent) come every CRYSTAL_SNAP_SECONDS only - a snapshot without them keeps the last ones.
 */
export function mirrorCrystals(sim, b) {
  const d = sim.defense;
  const oi = b.ownIndex;
  const own = oi >= 0 && oi < d.points.length;
  if (own) d.points[oi] = b.points;
  if (!b.crystalsPresent) return;
  if (own) { d.pointsEarned[oi] = b.earned; d.pointsSpent[oi] = b.spent; }
  const pool = sim.crystals;
  const list = pool.list;
  let active = 0;
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    const q = i < b.crystalCap ? b.crystals[i] : null;
    if (!q || !q.active) { c.active = false; continue; }
    c.active = true; c.id = q.id; c.x = q.x; c.z = q.z; c.points = q.points; c.life = q.life;
    active++;
  }
  pool.active = active;
  pool.nextId = b.crystalNextId;
}
