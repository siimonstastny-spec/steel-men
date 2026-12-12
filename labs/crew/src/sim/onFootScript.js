// STEEL MEN: Crew - mission script actions around the pedestrian (block C94, campaign K5), run by campaign.js fireTrigger:
//   board     { group, unit? }                       the player climbs into the group's unit: the unit leaves the match
//                                                   (offstage), mech 0 takes its place and pose, the pedestrian is gone
//                                                   (P1: the employer's mech on the assembly frame; the outro cutscene and
//                                                   the systems start follow the win)
//   exitMech  { group?, unit?, mech: stay|explode, toward? }  the player climbs out (R5): on foot behind the mech (toward =
//                                                   a zone id: on the side facing that zone, [C99 QA]); with a group its
//                                                   unit stands in for the mech (mech 0 itself is never drawn - the
//                                                   cockpit view): it appears in mech 0's place and pose, mech 0 leaves the
//                                                   match; explode = that mech is destroyed (wreck, blast)
//   blast     { x, z }                               an explosion for the look / sound and the pedestrian's shake (no damage)
//   destroy   { group, unit? }                       the unit is destroyed (a falling mech in the battle around)
// Pure simulation: deterministic, no allocation (events from the buffer), no three.js / DOM.

import { EV, SURFACE } from './events.js';
import { resetMech, clearCommand } from './mech.js';
import { resetEnergy } from './energy.js';
import { damageMech } from './damage.js';
import { startOnFoot, stopOnFoot } from './onFoot.js';
import { damageVehicle } from './vehicles.js';   // [C95] destroy on a vehicle group
import { FAIL } from './campaignPlan.js';   // [C94 review] outroBoard: only a won mission

const KILL_FACTOR = 100;   // x the core's full HP: a scripted kill passes any shield / damage scale

/**
 * The mech k of group gi (null = no such unit: the group has fewer, a broken index, or [C95] a vehicle group - board
 * then does nothing, exitMech goes on as without a group (no stand-in), destroy wrecks the vehicle (scriptDestroy))
 */
function unitOf(sim, gi, k) {
  const g = sim.campaign.plan.groups[gi];
  if (!g || g.vehicle || !(k >= 0) || k >= g.count) return null;
  return sim.mechs[g.first + k] ?? null;
}

/** [C95] The vehicle k of vehicle group gi (null = not a vehicle group / no such unit) */
function vehicleOf(sim, gi, k) {
  const g = sim.campaign.plan.groups[gi];
  if (!g || !g.vehicle || !sim.vehicles || !(k >= 0) || k >= g.count) return null;
  return sim.vehicles.list[g.first + k] ?? null;
}

/** Puts mech m at (x, z) facing yaw (legs and torso), standing */
function place(m, x, z, yaw) {
  m.x = x; m.z = z; m.prevX = x; m.prevZ = z;
  m.legYaw = yaw; m.prevLegYaw = yaw;
  m.twist = 0; m.prevTwist = 0; m.pitch = 0; m.prevPitch = 0;
  m.speed = 0; m.strafeSpeed = 0; m.sprinting = false;
}

/** A command that holds mech m's torso where it looks (an unmanned mech must not swing round to yaw 0) */
function holdCommand(cmd, m) {
  clearCommand(cmd);
  cmd.aimYaw = m.legYaw + m.twist;
  cmd.aimPitch = 0;
}

/** Destroys mech m by the script (no shooter: nobody gets the kill) */
function kill(sim, m) {
  if (!m.alive) return;
  const parts = m.def.parts;
  let core = 0;
  for (let i = 0; i < parts.length; i++) if (parts[i].role === 'core') { core = i; break; }
  // the script decides: a protected stand-in, [C94 review 4.1] a core floor (retreat / parley / training minCoreShare)
  // and a full shield (boss damageScale 0) all let this hit through; the values come back after it (a round reset
  // reads them from the plan anyway)
  const saveInv = m.invulnerable, saveFloor = m.minCoreShare, saveScale = m.damageScale;
  m.invulnerable = false;
  m.minCoreShare = 0;
  m.damageScale = 1;
  damageMech(sim, m, core, (parts[core]?.hp ?? 1) * KILL_FACTOR + m.hp, -1, m.x, m.z, m.x, 0, m.z);
  m.invulnerable = saveInv;
  m.minCoreShare = saveFloor;
  m.damageScale = saveScale;
}

/** board: mech 0 takes the place of unit k of group gi (or, without a unit, appears where the pedestrian stands) */
export function boardMech(sim, gi, k) {
  const f = sim.onFoot;
  const p = sim.player;
  if (vehicleOf(sim, gi, 0)) return;   // [C95] a vehicle cannot be boarded: the action does nothing
  const u = unitOf(sim, gi, k);
  let x = f?.active ? f.x : p.x, z = f?.active ? f.z : p.z, yaw = f?.active ? f.yaw : p.legYaw + p.twist;
  if (u) {
    // a unit still waiting offstage was never placed: its spawn point is where it would stand
    if (u.offstage) { x = u.spawn.x; z = u.spawn.z; yaw = u.spawn.yaw; } else { x = u.x; z = u.z; yaw = u.legYaw + u.twist; }
    u.offstage = true;
    u.alive = false;
    u.deathTick = -1;
    u.speed = 0;
  }
  // [C94 review 4.5] mech 0 left as a wreck (exitMech explode without a stand-in): the boarded mech is a whole one, not
  // a revived wreck with 0 core HP (round stats kept: kills / damage of the mission so far)
  if (!(p.partHp[p.def.corePart] > 0)) { resetMech(p, true); resetEnergy(sim, p); }
  p.offstage = false;
  p.alive = true;
  p.deathTick = -1;
  place(p, x, z, yaw);
  clearCommand(sim.commands[sim.playerIndex]);
  sim.commands[sim.playerIndex].aimYaw = yaw;
  if (f) stopOnFoot(sim);
}

/**
 * [C94 review 3.1] Script outroBoot (P1): the won mission's player takes plan.outroBoot's unit place after the outro
 * cutscene. Run by ArenaSim.step for the player's command `board: true` - the only command a decided round that is over
 * (PHASE.OVER) still takes, so the state still changes only through a command (the Arena sends it once, boardingBoot).
 * Nothing on a lost mission, without outroBoot or when there is nothing to board (outroBoot true and already in a mech).
 * Returns true when the player boarded.
 */
export function outroBoard(sim) {
  const cs = sim.campaign;
  const ob = cs?.plan.outroBoot;
  if (!ob || sim.result !== 1 || cs.reason !== FAIL.NONE) return false;   // RESULT.WIN (match.js; not imported: no cycle through ArenaSim)
  if (ob.index < 0 && !sim.onFoot?.active) return false;
  boardMech(sim, ob.index, ob.unit);
  return true;
}

/**
 * exitMech: the player leaves mech 0 (in the match and standing) and goes on foot behind it. gi / k = the stand-in unit
 * (-1 = none: mech 0 stays in the match, invisible in the cockpit view's MechsView). explode = the mech left behind is
 * destroyed at once. [C99 QA] toward = plan zone index (-1 = none): the pedestrian steps out on the mech's side facing
 * that zone and looks at it (R5: towards the boat's hatch, the mech's legs never stand in the way).
 */
export function exitMech(sim, gi, k, explode, toward = -1) {
  const f = sim.onFoot;
  const p = sim.player;
  if (!f || f.active || !p.alive || p.offstage) return;
  const yaw = p.legYaw + p.twist;
  let left = p;
  const u = unitOf(sim, gi, k);
  if (u) {
    const idx = u.index;
    u.offstage = false;
    resetMech(u);
    resetEnergy(sim, u);
    place(u, p.x, p.z, yaw);
    u.alt = p.alt; u.prevAlt = p.alt;
    holdCommand(sim.commands[idx], u);
    sim.brains[idx]?.reset(sim);
    sim.campaign.spawned[gi] = 1;
    p.offstage = true;
    p.alive = false;
    p.deathTick = -1;
    p.speed = 0;
    left = u;
  } else holdCommand(f.idle, p);
  // behind the mech: its circle + the pedestrian's + a gap (the collision moves it out of a wall behind)
  const off = sim.rules.mech.radius + f.rules.radius + f.rules.exitGap;
  const zone = toward >= 0 ? sim.campaign?.plan.zones[toward] : null;
  const dx = zone ? zone.x - left.x : 0, dz = zone ? zone.z - left.z : 0;
  const d = Math.hypot(dx, dz);
  if (d > 1e-6) startOnFoot(sim, left.x + (dx / d) * off, left.z + (dz / d) * off, Math.atan2(-dx, -dz));   // math.js yawOf
  else startOnFoot(sim, left.x + Math.sin(yaw) * off, left.z + Math.cos(yaw) * off, yaw);
  if (explode) {
    kill(sim, left);
    scriptBlast(sim, left.x, left.z);
  }
}

/** blast: an explosion at (x, z) on the ground (MISSILE_HIT without a shooter: effects, sound, the pedestrian's shake) */
export function scriptBlast(sim, x, z) {
  const e = sim.events.push(EV.MISSILE_HIT, SURFACE.GROUND, 0, 0, x, 0, z);
  if (e) e.d = -1;
}

/** destroy: unit k of group gi falls (spawned and standing; else nothing) */
export function scriptDestroy(sim, gi, k) {
  const v = vehicleOf(sim, gi, k);
  if (v) {   // [C95] a vehicle: wrecked even when protected (the script decides), the usual DESTROYED event
    if (!v.alive || v.offstage) return;
    const inv = v.invulnerable;
    v.invulnerable = false;
    damageVehicle(sim, v, 0, v.maxHp * KILL_FACTOR, -1, 0, v.x, v.y + v.def.aimY, v.z);
    v.invulnerable = inv;
    return;
  }
  const u = unitOf(sim, gi, k);
  if (u && !u.offstage) kill(sim, u);
}
