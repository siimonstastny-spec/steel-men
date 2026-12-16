// STEEL MEN: Crew - Practice / Trénink (block C135; user 2026-12-15: "jen pro test zbraní a nových dílů"). Part of the
// simulation (future host module): deterministic, fixed step, no three.js / DOM / clock, state changes only here inside
// the tick. Single player only (never offered online).
//
// match.practice (src/sim/match.js practiceMatch) = respawn rules in s { range, player, room, protect }; the arena's
// `practice` section (data/arenas/practice.json) = range points (world.js puts the range mechs there), the room bot's
// point, the room's trigger rectangle and the entrance the player comes back to.
//   - range mechs (role 'range'): never attack (src/ai/PracticeBrain.js RangeBrain), a destroyed one comes back whole at
//     its start after `range` s;
//   - the room bot (role 'room'): dormant (stands, never fires) while sim.practice.room is ROOM.READY; the first tick the
//     living player stands inside the trigger the room turns ACTIVE and the bot fights (MechBrain on the mode's easy
//     level). When the bot or the player falls during the fight the room turns RESET and after `room` s it is READY
//     again: the bot back whole at its point (dormant). A player who fell while the room was ACTIVE comes back at the
//     room entrance, else at playerStart, after `player` s. A living player who stays outside the trigger of the ACTIVE
//     room for `leave` s puts it to sleep (user 2026-12-16): READY at once, the bot back whole at its point (dormant);
//     walking back in before that cancels the countdown;
//   - the round never ends by itself (ArenaSim.checkRoundEnd returns for match.practice): the player leaves through the pause.
// The short-range tower is an arena target (src/sim/targets.js, kind towerClose) with its own respawn.
//
//   createPractice(sim, arena); resetPractice(sim); stepPractice(sim, dt); hashPractice(sim, add); roomActive(sim)

import { resetMech, setMechFacing } from './mech.js';
import { resetEnergy } from './energy.js';
import { EV } from './events.js';
import { DEG_TO_RAD } from './math.js';

/** Room state (sim.practice.room) */
export const ROOM = Object.freeze({ READY: 0, ACTIVE: 1, RESET: 2 });

/** Mech role in Practice (sim.practice.role[i]); the data names are match.js PRACTICE_ROLE */
export const ROLE = Object.freeze({ NONE: 0, RANGE: 1, ROOM: 2 });

const ROLE_OF = Object.freeze({ range: ROLE.RANGE, room: ROLE.ROOM });
const NO_TICK = -1;

/** A rectangle { x, z, w, d } (centre, size) of the arena data as bounds; throws on a bad one */
function rectOf(r, what) {
  if (!r || !Number.isFinite(r.x) || !Number.isFinite(r.z) || !(r.w > 0) || !(r.d > 0)) {
    throw new Error(`arena practice: ${what} needs x, z, w > 0, d > 0`);
  }
  return { minX: r.x - r.w / 2, maxX: r.x + r.w / 2, minZ: r.z - r.d / 2, maxZ: r.z + r.d / 2 };
}

/** Makes sim.practice (ArenaSim constructor, match.practice only; before the brains, which read the roles and the room) */
export function createPractice(sim, arena) {
  const room = arena?.practice?.room ?? null;
  const n = sim.mechs.length;
  const role = new Int8Array(n);
  let roomBot = -1;
  for (let i = 0; i < n; i++) {
    role[i] = ROLE_OF[sim.mechs[i].spawn.practice] ?? ROLE.NONE;
    if (role[i] === ROLE.ROOM && roomBot < 0) roomBot = i;
  }
  if (roomBot >= 0 && !room) throw new Error(`arena "${arena?.id}": a Practice room bot without practice.room`);
  const e = room?.entrance ?? null;
  if (roomBot >= 0 && (!e || !Number.isFinite(e.x) || !Number.isFinite(e.z))) throw new Error(`arena "${arena?.id}": practice.room.entrance needs x, z`);
  const r = sim.match.practice;
  const ticks = (s) => Math.max(1, Math.round(s * sim.hz));
  sim.practice = {
    role,
    roomBot,                       // mech index of the room bot, -1 = none
    trigger: roomBot >= 0 ? rectOf(room.trigger, 'room.trigger') : null,
    entrance: e ? { x: e.x, z: e.z, yaw: (e.yawDeg ?? 0) * DEG_TO_RAD } : null,
    rangeTicks: ticks(r.range),
    playerTicks: ticks(r.player),
    roomTicks: ticks(r.room),
    leaveTicks: Math.max(0, Math.round((r.leave ?? 0) * sim.hz)),
    protect: r.protect,
    respawnTick: new Int32Array(n).fill(NO_TICK),   // tick a destroyed mech comes back (-1 = alive / not counted yet)
    atEntrance: false,             // the player fell in a room fight: comes back at the entrance
    room: ROOM.READY,
    roomTick: NO_TICK,             // tick the room is ready again (RESET only)
    leaveTick: NO_TICK,            // tick the ACTIVE room falls asleep (the living player is outside the trigger), -1 = not counting
    entered: 0,                    // times the room turned ACTIVE this round (tests, HUD later)
  };
  resetPractice(sim);
}

/** New round (ArenaSim.reset, after the mechs went back to their spawns) */
export function resetPractice(sim) {
  const p = sim.practice;
  p.respawnTick.fill(NO_TICK);
  p.atEntrance = false;
  p.room = ROOM.READY;
  p.roomTick = NO_TICK;
  p.leaveTick = NO_TICK;
  p.entered = 0;
}

/** Is the room fighting (the room bot may attack)? */
export const roomActive = (sim) => sim.practice?.room === ROOM.ACTIVE;

/** Is (x, z) inside the room's trigger? */
function inTrigger(t, x, z) {
  return x >= t.minX && x <= t.maxX && z >= t.minZ && z <= t.maxZ;
}

/** Brings mech i back whole (its spawn; the player at the entrance when asked), protected, its brain fresh */
function comeBack(sim, i, atEntrance) {
  const p = sim.practice;
  const m = sim.mechs[i];
  const wasDead = !m.alive;
  resetMech(m, true);   // keeps the round statistics
  resetEnergy(sim, m);
  if (atEntrance && p.entrance) {
    m.x = m.prevX = p.entrance.x;
    m.z = m.prevZ = p.entrance.z;
    setMechFacing(m, p.entrance.yaw);
  }
  m.protect = p.protect;
  p.respawnTick[i] = NO_TICK;
  sim.brains[i]?.reset(sim);
  if (wasDead) sim.events.push(EV.MECH_RESPAWN, i, 0, m.protect, m.x, 0, m.z);
}

/** One tick (ArenaSim.step, after this tick's shots and hits) */
export function stepPractice(sim, dt) {
  const p = sim.practice;
  const mechs = sim.mechs;
  const tick = sim.tick;
  const player = sim.playerIndex;
  for (let i = 0; i < mechs.length; i++) {
    const m = mechs[i];
    if (m.protect > 0) m.protect = m.protect > dt ? m.protect - dt : 0;
    if (m.alive) continue;
    if (p.respawnTick[i] === NO_TICK) {   // fell this tick
      m.stats.deaths++;
      const role = p.role[i];
      if (role === ROLE.ROOM || (i === player && p.room === ROOM.ACTIVE)) {
        if (i === player) p.atEntrance = true;
        p.room = ROOM.RESET;
        p.roomTick = tick + p.roomTicks;
        p.leaveTick = NO_TICK;
      }
      // the room bot comes back with its room (below); keep a number here so it is counted once
      p.respawnTick[i] = tick + (role === ROLE.RANGE ? p.rangeTicks : role === ROLE.ROOM ? p.roomTicks : p.playerTicks);
      continue;
    }
    if (p.role[i] === ROLE.ROOM || tick < p.respawnTick[i]) continue;
    const entrance = i === player && p.atEntrance;
    if (i === player) p.atEntrance = false;
    comeBack(sim, i, entrance);
  }
  // the room: falls asleep when the living player stays out of it, ready again after a fight, or the player walks in
  if (p.room === ROOM.ACTIVE && p.roomBot >= 0) {
    const me = mechs[player];
    if (!me.alive || inTrigger(p.trigger, me.x, me.z)) p.leaveTick = NO_TICK;
    else if (p.leaveTick === NO_TICK) p.leaveTick = tick + p.leaveTicks;
    if (p.leaveTick !== NO_TICK && tick >= p.leaveTick) {
      p.room = ROOM.READY;
      p.leaveTick = NO_TICK;
      comeBack(sim, p.roomBot, false);   // alive: back whole at its point (no respawn event); its brain dormant again
    }
  }
  if (p.room === ROOM.RESET && tick >= p.roomTick) {
    p.room = ROOM.READY;
    p.roomTick = NO_TICK;
    if (p.roomBot >= 0) comeBack(sim, p.roomBot, false);
  }
  if (p.room === ROOM.READY && p.roomBot >= 0) {
    const me = mechs[player];
    if (me.alive && inTrigger(p.trigger, me.x, me.z)) {
      p.room = ROOM.ACTIVE;
      p.entered++;
    }
  }
}

/** Adds the Practice state to a state hash (ArenaSim.stateHash's add) */
export function hashPractice(sim, add) {
  const p = sim.practice;
  add(p.room); add(p.roomTick); add(p.leaveTick); add(p.atEntrance ? 1 : 0); add(p.entered);
  for (let i = 0; i < p.respawnTick.length; i++) add(p.respawnTick[i]);
}
