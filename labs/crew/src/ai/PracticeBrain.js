// STEEL MEN: Crew - bots of Practice / Trénink (block C135): sources of commands inside the simulation, made by
// createBrain (MechBrain.js) when sim.practice exists. Deterministic, no DOM / three.js, allocation-free per tick.
//   - RangeBrain (role 'range'): NEVER attacks - no trigger, no lock, no slot weapon, no ability; stands with its torso
//     straight, or walks its arena path (world.js mechSpawns[i].path, flat [x0, z0, ...]) point after point in a loop
//     (two points = back and forth) at PRACTICE_AI.walkThrottle.
//   - RoomBrain (role 'room'): dormant (stands, never fires) until the room fights (practice.js ROOM.ACTIVE: the player
//     walked into the room); then the normal MechBrain (`fighter`, the match's easy level) drives it, freshly reset at
//     every wake-up. Back to dormant as soon as the room is not ACTIVE (practice.js resets it).
// Any other mech (none in Practice) gets the fighter itself.
//
//   createPracticeBrain(sim, mech, makeFighter) -> { reset(sim), think(sim, cmd, dt), hash(add) }

import { angleDiff, clamp, yawOf, DEG_TO_RAD } from '../sim/math.js';
import { clearCommand } from '../sim/mech.js';
import { ROLE, roomActive } from '../sim/practice.js';
import { clearShieldTriggers } from './shieldTactics.js';
import { PRACTICE_AI } from '../config.js';

/** A command that does nothing: stands, fires nothing, torso straight over the legs */
function idle(m, cmd) {
  clearCommand(cmd);
  for (let i = 0; i < m.arms.length; i++) cmd[m.arms[i].mount.trigger] = false;
  clearShieldTriggers(m, cmd);
  cmd.loadoutChoice = -1;
  cmd.aimYaw = m.legYaw;
  cmd.aimPitch = 0;
}

/** A range mech: never attacks; walks its path (if any) */
export class RangeBrain {
  constructor(sim, mech) {
    this.mech = mech;
    this.path = mech.spawn.path ?? null;
    this.points = this.path ? this.path.length / 2 : 0;
    this.turnGain = sim.rules.ai.turnGain;
    this.turnInPlace = sim.rules.ai.turnInPlaceDeg * DEG_TO_RAD;
    this.wp = 1;
  }

  reset() { this.wp = 1; }   // from its start (point 0) towards point 1 again

  hash(add) { add(this.wp); }

  think(sim, cmd) {
    const m = this.mech;
    idle(m, cmd);
    if (!m.alive || this.points < 2) return;
    const arrive = PRACTICE_AI.arriveDistance;
    let tx = this.path[this.wp * 2], tz = this.path[this.wp * 2 + 1];
    if ((tx - m.x) * (tx - m.x) + (tz - m.z) * (tz - m.z) < arrive * arrive) {
      this.wp = (this.wp + 1) % this.points;
      tx = this.path[this.wp * 2]; tz = this.path[this.wp * 2 + 1];
    }
    const diff = angleDiff(m.legYaw, yawOf(tx - m.x, tz - m.z));
    cmd.turn = clamp(-diff * this.turnGain, -1, 1);
    cmd.throttle = Math.abs(diff) > this.turnInPlace ? 0 : PRACTICE_AI.walkThrottle;
    cmd.aimYaw = m.legYaw;
  }
}

/** The room bot: stands until the room fights, then the fighter (MechBrain) */
export class RoomBrain {
  constructor(sim, mech, fighter) {
    this.mech = mech;
    this.fighter = fighter;
    this.awake = false;
  }

  reset(sim) {
    this.awake = false;
    this.fighter.reset(sim);
  }

  hash(add) {
    add(this.awake ? 1 : 0);
    this.fighter.hash(add);
  }

  think(sim, cmd, dt) {
    if (!roomActive(sim)) {
      this.awake = false;
      idle(this.mech, cmd);
      return;
    }
    if (!this.awake) {   // woken: fresh perception, aim and timers (deterministic: MechBrain.reset seeds from the round)
      this.awake = true;
      this.fighter.reset(sim);
    }
    this.fighter.think(sim, cmd, dt);
  }
}

/** Brain of a Practice mech by its role (sim.practice.role); makeFighter() = a normal MechBrain for it */
export function createPracticeBrain(sim, mech, makeFighter) {
  const role = sim.practice?.role[mech.index] ?? ROLE.NONE;
  if (role === ROLE.RANGE) return new RangeBrain(sim, mech);
  if (role === ROLE.ROOM) return new RoomBrain(sim, mech, makeFighter());
  return makeFighter();
}
