// STEEL MEN: Crew - the defenders' bunker of a Defense arena (block C75): start and respawn by lift. defense.js calls it
// when world.arena.bunkers holds the defenders' bunker (world.js prepareBunkers, team 0); without it nothing changes
// (coopSpawns, defense.js respawnMech). The code knows no map: the presence of the data decides.
//   createDefenseLift(sim)       once (createDefense): sim.defense.lift, or null without a bunker
//   resetDefenseLift(sim)        round start: every mech below ground in the queue (the rides start on the first tick)
//   stepLiftBays(sim)            every tick (stepRespawn, first): rides counted down / finished, bays left freed
//   queueLift(sim, i)            mech i's respawn delay is over: it waits for a bay (FIFO: ready tick, then index)
//   startLiftRides(sim)          the queue takes the free bays (stepRespawn, last)
//   hashDefenseLift(sim, add)    state hash part
// Rules as the team deathmatch lift (reinforce.js, block C67 - the same bay rules, kept in step by hand, see
// docs/notes/c75-forefield-v2.md "Místa, která se rozejdou"): a bay is free when nobody rides it, its cooldown after the
// last mech left is over and no living mech stands on it; pick = the first free bay after the one used last (round robin,
// no rng). During the ride (bunker liftSeconds) the mech stands in its bay with alive = false and mech.arriving = s left
// (no move, no fire, cannot be hit; the view raises it). At the top: alive, respawn.protect s of damage protection,
// MECH_RESPAWN. The bay stays taken while the mech stands on it and liftCooldown s after it left.
// Timing lives in the arena's bunker data (liftSeconds, liftCooldown: the lift belongs to the bunker).
// The view reads the bays like reinforce's: lift.bayMech[team][b], lift.bayFree[team][b], lift.cooldownTicks,
// lift.liftSeconds (BunkerView / MechsView - C76 / coordinator, see the note).
// Pure simulation: deterministic, no allocation per tick.

import { EV } from './events.js';
import { restoreMech } from './defense.js';

const NONE = -1;
const TEAM = 0;   // the defenders (Defense: every mech team 0)

/** Ticks of s (whole ticks, at least 0) */
const ticksOf = (sim, s) => Math.max(0, Math.round(s * sim.hz));

/** Sets up sim.defense.lift (null when the arena has no defenders' bunker) */
export function createDefenseLift(sim) {
  const bunker = sim.world.arena.bunkers?.[TEAM] ?? null;
  if (!bunker) return null;
  const raw = bunker.raw ?? {};
  const liftSeconds = raw.liftSeconds;
  const liftCooldown = raw.liftCooldown;
  if (!(Number.isFinite(liftSeconds) && liftSeconds >= 0) || !(Number.isFinite(liftCooldown) && liftCooldown >= 0)) {
    throw new Error(`arena "${sim.world.arena.id}": the defenders' bunker needs liftSeconds and liftCooldown`);
  }
  const n = sim.mechs.length;
  const bays = bunker.bays.length;
  for (let i = 0; i < n; i++) sim.mechs[i].arriving = 0;
  return {
    bunker,
    liftSeconds,
    liftTicks: ticksOf(sim, liftSeconds),
    cooldownTicks: ticksOf(sim, liftCooldown),
    bayMech: [new Int16Array(bays)],   // [team][bay] -> mech riding / standing on it (-1 none); only team 0 here
    bayFree: [new Int32Array(bays)],   // [team][bay] -> tick its cooldown ends
    lastBay: NONE,
    bayOf: new Int16Array(n),          // bay mech i rides / stands on (-1 none)
    rideTicks: new Int32Array(n),      // ticks of the ride left (0 = not riding)
    queued: new Uint8Array(n),         // 1 = waits for a bay
    readyTick: new Int32Array(n),      // queue key: the tick its delay ended
    tried: new Int32Array(n),          // queue pass stamp (no allocation per tick)
    pass: 0,
  };
}

/**
 * Round start: every mech below ground, queued in index order. The rides start on the first tick (stepRespawn ->
 * startLiftRides), not here: events of the reset are cleared by the first step, and LIFT_START must reach the game.
 */
export function resetDefenseLift(sim) {
  const L = sim.defense.lift;
  L.bayMech[0].fill(NONE);
  L.bayFree[0].fill(0);
  L.lastBay = NONE;
  L.bayOf.fill(NONE);
  L.rideTicks.fill(0);
  L.tried.fill(0);
  L.pass = 0;
  for (let i = 0; i < sim.mechs.length; i++) {
    const m = sim.mechs[i];
    m.alive = false;   // in the bunker below ground until its first ride
    m.arriving = 0;
    L.queued[i] = 1;
    L.readyTick[i] = sim.tick;
  }
}

/**
 * Mech i is riding up or waits in the queue for a bay (defense.js stepRespawn: no respawn countdown then;
 * respawnWaitsForBreak counts the queue as waiting too)
 */
export const liftRiding = (L, i) => L.rideTicks[i] > 0 || L.queued[i] === 1;

/** Mech i's respawn delay is over: it waits for a bay (the ready tick orders the queue) */
export function queueLift(sim, i) {
  const L = sim.defense.lift;
  if (L.queued[i] === 1 || L.rideTicks[i] > 0) return;
  L.queued[i] = 1;
  L.readyTick[i] = sim.tick;
}

/** The first free bay after the one used last, or -1 */
function freeBay(sim) {
  const L = sim.defense.lift;
  const bunker = L.bunker;
  const bays = bunker.bays;
  const n = bays.length;
  const rr = bunker.radius * bunker.radius;
  for (let k = 1; k <= n; k++) {
    const b = (L.lastBay + k + n) % n;
    if (L.bayMech[0][b] !== NONE || sim.tick < L.bayFree[0][b]) continue;
    const bay = bays[b];
    let blocked = false;
    for (let j = 0; j < sim.mechs.length && !blocked; j++) {
      const o = sim.mechs[j];
      if (!o.alive) continue;
      const dx = o.x - bay.x, dz = o.z - bay.z;
      if (dx * dx + dz * dz < rr) blocked = true;
    }
    if (!blocked) return b;
  }
  return NONE;
}

/** Mech i starts its ride in bay b: whole, standing in the bay, not yet in play (LIFT_START) */
function startRide(sim, i, b) {
  const L = sim.defense.lift;
  const m = sim.mechs[i];
  const bay = L.bunker.bays[b];
  // whole at the bay, same round statistics: restoreMech puts the mech at its spawn, so the bay stands in for the ride's
  // restore only - the spawn (world.arena.mechSpawns, the map's data) is put back at once (C75 review D3: a reset must
  // start like a new simulation, tick 0 included)
  const s = m.spawn;
  const sx = s.x, sz = s.z, syaw = s.yaw;
  s.x = bay.x; s.z = bay.z; s.yaw = bay.yaw;
  restoreMech(sim, i);
  s.x = sx; s.z = sz; s.yaw = syaw;
  m.alive = false;
  L.queued[i] = 0;
  L.bayOf[i] = b;
  L.bayMech[0][b] = i;
  L.lastBay = b;
  L.rideTicks[i] = L.liftTicks;
  m.arriving = L.rideTicks[i] * sim.dt;
  sim.defense.respawnTick[i] = -1;
  sim.brains[i]?.reset(sim);
  sim.events.push(EV.LIFT_START, i, TEAM, b, bay.x, 0, bay.z);
  if (L.rideTicks[i] === 0) finishRide(sim, i);
}

/** Mech i reached the top: in play, respawn.protect s of damage protection (MECH_RESPAWN) */
function finishRide(sim, i) {
  const L = sim.defense.lift;
  const m = sim.mechs[i];
  L.rideTicks[i] = 0;
  m.arriving = 0;
  m.alive = true;
  // + one tick: stepRespawn counts the protection down after the rides (respawnMech sets it after that countdown)
  m.protect = sim.world.defense.respawn.protect + sim.dt;
  sim.events.push(EV.MECH_RESPAWN, i, 0, m.protect, m.x, 0, m.z);
}

/** Bay of mech i is free again (it left the platform or was destroyed on it): taken for liftCooldown more */
function releaseBay(sim, i) {
  const L = sim.defense.lift;
  const b = L.bayOf[i];
  if (b < 0) return;
  if (L.bayMech[0][b] === i) {
    L.bayMech[0][b] = NONE;
    L.bayFree[0][b] = sim.tick + L.cooldownTicks;
  }
  L.bayOf[i] = NONE;
}

/** Rides counted down (the top: in play), bays left by their mechs (walked off or destroyed) freed */
export function stepLiftBays(sim) {
  const L = sim.defense.lift;
  const mechs = sim.mechs;
  const rr = L.bunker.radius * L.bunker.radius;
  for (let i = 0; i < mechs.length; i++) {
    if (L.rideTicks[i] > 0) {
      if (--L.rideTicks[i] <= 0) finishRide(sim, i);
      else mechs[i].arriving = L.rideTicks[i] * sim.dt;
      continue;
    }
    const b = L.bayOf[i];
    if (b < 0) continue;
    const m = mechs[i];
    const bay = L.bunker.bays[b];
    const dx = m.x - bay.x, dz = m.z - bay.z;
    if (!m.alive || dx * dx + dz * dz >= rr) releaseBay(sim, i);
  }
}

/** Queued mechs (FIFO: ready tick, then index) take the free bays */
export function startLiftRides(sim) {
  const L = sim.defense.lift;
  const n = sim.mechs.length;
  const stamp = ++L.pass;
  for (;;) {
    let best = NONE;
    for (let i = 0; i < n; i++) {
      if (L.queued[i] !== 1 || L.tried[i] === stamp) continue;
      if (best < 0 || L.readyTick[i] < L.readyTick[best]) best = i;
    }
    if (best < 0) return;
    L.tried[best] = stamp;
    const b = freeBay(sim);
    if (b < 0) return;   // no bay free: the rest waits too (FIFO)
    startRide(sim, best, b);
  }
}

/**
 * Network mirror (NetMirror, protocol v17): writes the host's rides / bays of a decoded Defense section into the mirror
 * (never stepped) - mech.arriving for the view, bayOf / bayMech for the platforms; a bay its mech left cools down from
 * now (the host started its cooldown at most a snapshot earlier - close enough for the look, as reinforce.js mirror).
 * d = snapshot defense { lift, mechCount, mech[i].ride / bay }.
 */
export function mirrorDefenseLift(sim, d) {
  const L = sim.defense?.lift;
  if (!L || !d.lift) return;
  const n = Math.min(sim.mechs.length, d.mechCount);
  const bm = L.bayMech[0];
  for (let i = 0; i < n; i++) {
    const b = d.mech[i].bay;
    L.rideTicks[i] = d.mech[i].ride;
    L.bayOf[i] = b >= 0 && b < bm.length ? b : NONE;
    sim.mechs[i].arriving = L.rideTicks[i] * sim.dt;
  }
  for (let b = 0; b < bm.length; b++) {
    const mi = bm[b];
    if (mi >= 0 && L.bayOf[mi] !== b) { bm[b] = NONE; L.bayFree[0][b] = sim.tick + L.cooldownTicks; }
  }
  for (let i = 0; i < n; i++) if (L.bayOf[i] >= 0) bm[L.bayOf[i]] = i;
}

/** Adds the lift state to a state hash (hashDefense's add) */
export function hashDefenseLift(sim, add) {
  const L = sim.defense.lift;
  add(L.lastBay);
  const bm = L.bayMech[0], bf = L.bayFree[0];
  for (let b = 0; b < bm.length; b++) { add(bm[b]); add(bf[b]); }
  for (let i = 0; i < L.bayOf.length; i++) { add(L.bayOf[i]); add(L.rideTicks[i]); add(L.queued[i]); add(L.readyTick[i]); }
}
