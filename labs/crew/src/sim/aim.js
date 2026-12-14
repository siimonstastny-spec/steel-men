// STEEL MEN: Crew - aim geometry of a mech (shared by mech.js, weapons.js, lock.js and the view): cockpit eye, aim
// direction, torso-frame offsets, the convergence point of the arms and an arm's muzzle. Pure functions, results go
// into caller-owned objects (no allocation). Angles: yaw 0 = -Z, positive = left; pitch positive = up.

import { castSegment } from './raycast.js';
import { clampMuzzle, groundAt } from './barriers.js';   // [C68] sunken bunker floor / ramps, barrier in the doorway
import { swayAngles } from './monsterSig.js';   // [C113] aim sway of a roar (import-free module)

/**
 * Torso-frame offset (ox right, oy up, oz back) to a world offset for torso yaw / pitch; written into out {x, y, z}.
 * Same rotation order as the view camera ('YXZ': yaw, then pitch).
 */
export function torsoToWorld(ox, oy, oz, yaw, pitch, out) {
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  const y1 = oy * cp - oz * sp;
  const z1 = oy * sp + oz * cp;
  const cy = Math.cos(yaw), sy = Math.sin(yaw);
  out.x = ox * cy + z1 * sy;
  out.y = y1;
  out.z = -ox * sy + z1 * cy;
  return out;
}

/**
 * Cockpit eye in the world for a body position and torso yaw (shared by the simulation and the view camera).
 * [C68] arena: the eye stands on the ground under the body (barriers.js groundAt: sunken bunker floor / ramp, else 0);
 * null = flat ground (callers without an arena).
 */
export function eyePosition(x, z, torsoYaw, mechShape, out, arena = null) {
  out.x = x - Math.sin(torsoYaw) * mechShape.eyeForward;
  out.y = mechShape.eyeHeight + (arena ? groundAt(arena, x, z) : 0);
  out.z = z - Math.cos(torsoYaw) * mechShape.eyeForward;
  return out;
}

/** Unit aim direction for torso yaw / pitch into out */
export function aimDirection(yaw, pitch, out) {
  const cp = Math.cos(pitch);
  out.x = -Math.sin(yaw) * cp;
  out.y = Math.sin(pitch);
  out.z = -Math.cos(yaw) * cp;
  return out;
}

const _dir = { x: 0, y: 0, z: 0 };
const _sway = { yaw: 0, pitch: 0 };

/**
 * [C113] The aim sway of mech p now (a Monster Hunter roar: monsterSig.js swayAngles at the match time) into out
 * { yaw, pitch } (rad); 0 / 0 without one. The simulation's aim (aimPoint) and the own cockpit's camera (ArenaView) read it.
 */
export function aimSway(sim, p, out, tick = sim.tick) {   // [C113 round 2] tick: a network client's own mech = the predictor's
  const S = p.sway > 0 ? sim.rules.defense?.hunter?.ranged?.sway : null;
  if (!S) { out.yaw = 0; out.pitch = 0; return out; }
  return swayAngles(S, p, (tick ?? 0) * (sim.dt ?? 0), out);
}

/**
 * Where the mech aims this tick: eye (out.eye*), unit direction (out.dir*) and the convergence point (out.x/y/z) = the
 * first thing along the aim ray within rules.sim.aimRange (at least aimMinDistance away), so both arms hit the
 * crosshair. out = { x, y, z, ex, ey, ez, dx, dy, dz, dist }. [C113] + the aim sway of a roar (p.sway > 0 only).
 */
export function aimPoint(sim, p, out) {
  const rules = sim.rules;
  const torsoYaw = p.legYaw + p.twist;
  eyePosition(p.x, p.z, torsoYaw, rules.mech, out.eye, sim.world.arena);   // [C68] eye on the bunker floor / ramp
  out.eye.y += p.alt;   // [C86] height over the ground (a jump, a roof)
  if (p.sway > 0) {   // [C113] off: p.sway 0 - the aim exactly as before
    aimSway(sim, p, _sway);
    aimDirection(torsoYaw + _sway.yaw, p.pitch + _sway.pitch, _dir);
  } else aimDirection(torsoYaw, p.pitch, _dir);
  const e = out.eye;
  const range = rules.sim.aimRange;
  castSegment(sim, e.x, e.y, e.z, e.x + _dir.x * range, e.y + _dir.y * range, e.z + _dir.z * range, p.team, sim.scratchHit);
  const dist = Math.max(sim.scratchHit.t * range, rules.sim.aimMinDistance);
  out.dx = _dir.x; out.dy = _dir.y; out.dz = _dir.z;
  out.dist = dist;
  out.x = e.x + _dir.x * dist; out.y = e.y + _dir.y * dist; out.z = e.z + _dir.z * dist;
  return out;
}

/** A fresh aim result object (one per user, reused) */
export const createAim = () => ({ x: 0, y: 0, z: 0, dx: 0, dy: 0, dz: -1, dist: 0, eye: { x: 0, y: 0, z: 0 } });

/** World muzzle of an arm (mount.muzzle in the torso frame, from the eye) for the current torso pose into out */
export function muzzlePoint(sim, p, arm, eye, out) {
  const off = arm.mount.muzzle;
  torsoToWorld(off.x, off.y, off.z, p.legYaw + p.twist, p.pitch, out);
  out.x += eye.x; out.y += eye.y; out.z += eye.z;
  clampMuzzle(sim.world.arena, eye.x, eye.y, eye.z, out);   // [C68] no shot through a barrier the mech stands in
  return out;
}
