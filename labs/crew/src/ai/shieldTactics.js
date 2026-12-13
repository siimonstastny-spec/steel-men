// STEEL MEN: Crew - [C108] raising the arm shield for the AI brains (MechBrain = PvP / campaign, DefenseBrain = Defense /
// Hunter). A shield arm (def.mounts[i].shieldRaise) is raised by holding its trigger (src/sim/mech.js stepShieldRaise), so
// a bot raises it by setting that trigger in its command; the brains' fire() never presses a shield arm's trigger.
// The brain decides WHY (want): PvP - the enemy in front aims at it or fired lately, not running away / closing in;
// Defense - a monster's wind-up aimed at it. This module adds the timing: at least minHoldSeconds once up (no flicker),
// at most maxHoldSeconds, then restSeconds down (never a "forever raised" shield). Deterministic (no rng, no clock),
// allocation-free per tick. A bot without a shield arm: nothing happens (no state hashed, no command written).
//
// The tuning is ARENA_AI.shield (src/config/arena.js), read as sim.rules.ai.shield like the brains' other tuning (the
// caller passes the rules; src/ai imports no config).

import { angleDiff, yawOf, DEG_TO_RAD } from '../sim/math.js';

const SAME_POINT_SQ = 1e-6;   // squared distance (m^2) under which two points coincide (no direction)
const SAME_POINT = 1e-6;      // distance (m) under which two mechs coincide (no aim direction)

/** The shield tuning of a simulation (rules.ai.shield = ARENA_AI.shield) */
export const shieldAiOf = (sim) => sim.rules.ai.shield;

/** Per-brain shield timing state */
export const createShieldState = () => ({ hold: 0, rest: 0 });

export function resetShieldState(s) { s.hold = 0; s.rest = 0; }

/** Hash of the state (only for a mech that has a raisable shield: other bots' hashes stay as they were) */
export function hashShieldState(s, mech, add) {
  if (!mech.def.hasShieldRaise) return;
  add(s.hold); add(s.rest);
}

/** The point (x, z) lies within frontShare of the raised cover cone around m's torso front */
export function inShieldFront(sim, m, x, z) {
  const dx = x - m.x, dz = z - m.z;
  if (dx * dx + dz * dz < SAME_POINT_SQ) return false;
  const rel = angleDiff(m.legYaw + m.twist, yawOf(dx, dz));
  return Math.abs(rel) <= sim.world.damage.raisedHalfCone * shieldAiOf(sim).frontShare;
}

/** PvP: mech o (alive) aims its torso at m (within aimConeDeg) or one of its arms fired within firedRecentSeconds */
export function threatens(sim, o, m) {
  const dx = m.x - o.x, dz = m.z - o.z;
  const A = shieldAiOf(sim);
  const d = Math.sqrt(dx * dx + dz * dz);
  if (d > SAME_POINT) {
    const yaw = o.legYaw + o.twist;
    if ((-Math.sin(yaw) * dx - Math.cos(yaw) * dz) / d >= Math.cos(A.aimConeDeg * DEG_TO_RAD)) return true;
  }
  const ticks = A.firedRecentSeconds / sim.dt;
  const arms = o.arms;
  for (let i = 0; i < arms.length; i++) {
    const f = arms[i].firedTick;
    if (f >= 0 && sim.tick - f <= ticks) return true;
  }
  return false;
}

/** Clears the shield arm triggers of cmd (start of think: a shield mount without a bash weapon has no arm to clear it) */
export function clearShieldTriggers(m, cmd) {
  if (!m.def.hasShieldRaise) return;
  const mounts = m.def.mounts;
  for (let i = 0; i < mounts.length; i++) if (mounts[i].shieldRaise) cmd[mounts[i].trigger] = false;
}

/**
 * Applies the brain's wish (want) with the hold / rest timing and, when the shield is to be up, sets the trigger of every
 * usable shield arm in cmd (call after the brain's fire(): it never touches shield arms). dt = the tick's seconds.
 */
export function shieldBotCommand(sim, m, cmd, s, want, dt) {
  if (!m.def.hasShieldRaise) return;
  const A = shieldAiOf(sim);
  let raise = false;
  if (s.rest > 0) {
    s.rest -= dt;
    if (s.rest < 0) s.rest = 0;
  } else {
    raise = want || (s.hold > 0 && s.hold < A.minHoldSeconds);
  }
  if (!raise) s.hold = 0;
  else {
    s.hold += dt;
    if (s.hold >= A.maxHoldSeconds) { s.hold = 0; s.rest = A.restSeconds; raise = false; }
  }
  // every shield arm's trigger is written (also false: a shield mount without a bash weapon has no arm, so the brain's
  // per-arm trigger reset never clears it)
  const mounts = m.def.mounts;
  for (let i = 0; i < mounts.length; i++) {
    const mt = mounts[i];
    if (mt.shieldRaise) cmd[mt.trigger] = raise && m.armShieldHp[i] > 0 && m.partHp[mt.part] > 0;
  }
}
