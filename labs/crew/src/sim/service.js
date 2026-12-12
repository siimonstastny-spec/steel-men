// STEEL MEN: Crew - service at the building in the Defense mode (block C60, user decision 2026-12-10,
// docs/bank_napadu/oprava-v-boji.md). A living mech within world.defense.service.radius of the building's footprint
// starts the service with the command's `service` press (only when something needs repair) and ends it with another
// press. While servicing (mech.servicing) mech.js keeps it standing (no throttle / side step / sprint, turning on the spot
// goes through) and ignores its triggers. Every part is repaired by rate x max HP per second up to cap x max (repairParts,
// reusable by a later repair in battle); a broken arm (world rule armBreaks, damage.js) works again once it reaches
// armUsableAt x max (its weapon as after a respawn). Arm shields (C8) are repaired the same way (rate x shield max up to
// cap x max) once their arm's part is usable again. The service also ends when everything is up to the cap, when the
// mech is destroyed, when the round is decided and when the mech is pushed out of the zone (SERVICE_END.ZONE). Hits do
// not interrupt it (a part just takes damage again). User answers 2026-12-10 (shield, zone end, bots during waves).
// Deterministic, allocation-free; reads only sim.world, sim.winnerTeam, sim.events and the mech, so the client's
// prediction (ClientPredictor, light context of predict.js) runs the same functions.
//
//   serviceCommand(sim, mech, cmd)   -> the press of the tick (ArenaSim: after the brains, before the bodies move)
//   stepService(sim, dt)             -> repair / end of every servicing mech (ArenaSim: end of the tick)
//   stepServiceMech(sim, mech, dt)   -> the same for one mech (client prediction)

import { EV } from './events.js';
import { resetArm } from './mech.js';
import { sumHp, updateMobility } from './damage.js';
// [C85] torso / legs slot ammo: below a full life counts as "needs repair", the service refills it at once
import { auxNeedsAmmo, refillAux } from './auxWeapons.js';
import { distToBox } from './defenseWorld.js';

/** Why a service ended (EV.SERVICE_END.b) */
export const SERVICE_END = Object.freeze({ PLAYER: 0, DONE: 1, DESTROYED: 2, ROUND: 3, ZONE: 4 });   // ZONE: pushed out

// HP within service.hpEps of a limit counts as reaching it (world.defense.service.hpEps = ARENA_DEFENSE.serviceHpEps,
// half the snapshot's HP quantum: host and client prediction agree on quantised HP; C60 QA)

/** (x, z) lies in the service zone of a Defense world (world.defense; false without a service section) */
export function inServiceZone(def, x, z) {
  const s = def?.service;
  return !!s && distToBox(x, z, def.core) <= s.radius;
}

/**
 * Some part of the mech is below cap x its max HP, an arm is broken, or an arm shield is below cap x its max.
 * svc = world.defense.service ({ cap, hpEps }) - the same object everywhere (sim, prediction, HUD, bots, zone edge).
 */
export function needsRepair(m, svc) {
  const cap = svc.cap, eps = svc.hpEps ?? 0;
  const parts = m.def.parts;
  for (let i = 0; i < parts.length; i++) if (m.partHp[i] < cap * parts[i].hp - eps) return true;
  for (let i = 0; i < m.arms.length; i++) if (!m.arms[i].alive) return true;
  const mounts = m.def.mounts;
  for (let i = 0; i < mounts.length; i++) if (mounts[i].shieldHp > 0 && m.armShieldHp[i] < cap * mounts[i].shieldHp - eps) return true;
  return auxNeedsAmmo(m);   // [C85] slot ammo below a full life
}

/**
 * Repairs every part of a living mech by rate x its max HP x dt, up to cap x max; an arm whose part reached
 * usableAt x max works again (ARM_RESTORED, weapon state as after a respawn). Keeps mech.hp and the leg mobility up to
 * date. Returns true while some part is still below the cap. Reusable outside the service (repair in battle).
 * eps = HP within this of a limit counts as reaching it (service.hpEps).
 */
export function repairParts(sim, m, rate, cap, usableAt, dt, eps = 0) {
  const EPS = eps;
  const parts = m.def.parts;
  let below = false, changed = false, legs = false;
  for (let i = 0; i < parts.length; i++) {
    const max = parts[i].hp;
    const top = cap * max;
    let hp = m.partHp[i];
    if (!(hp < top - EPS)) continue;
    hp += rate * max * dt;
    if (hp >= top - EPS) hp = top;
    else below = true;
    m.partHp[i] = hp;
    changed = true;
    if (parts[i].role === 'leg') legs = true;
  }
  if (changed) {
    sumHp(m);
    if (legs) updateMobility(m, sim.world.damage);
  }
  for (let k = 0; k < m.arms.length; k++) {
    const a = m.arms[k];
    const pi = a.mount.part;
    if (a.alive || !(m.partHp[pi] > 0) || m.partHp[pi] < usableAt * parts[pi].hp - EPS) continue;
    resetArm(a);
    sim.events.push(EV.ARM_RESTORED, m.index, pi, k, m.x, 0, m.z);
  }
  // arm shields (C8; user 2026-12-10): rate x the shield's max per second up to cap x max, but only once its arm's part
  // is usable again (armUsableAt) - the shield comes back with the restored arm
  const mounts = m.def.mounts;
  for (let i = 0; i < mounts.length; i++) {
    const max = mounts[i].shieldHp;
    if (!(max > 0)) continue;
    const top = cap * max;
    let sh = m.armShieldHp[i];
    if (!(sh < top - EPS)) continue;
    const pi = mounts[i].part;
    if (m.partHp[pi] < usableAt * parts[pi].hp - EPS || !(m.partHp[pi] > 0)) { below = true; continue; }
    sh += rate * max * dt;
    if (sh >= top - EPS) sh = top;
    else below = true;
    m.armShieldHp[i] = sh;
  }
  return below;
}

function startService(sim, m) {
  m.servicing = true;
  m.speed = 0; m.strafeSpeed = 0; m.sprinting = false;   // it stands from this tick (no sliding out of the zone)
  sim.events.push(EV.SERVICE_START, m.index, 0, 0, m.x, 0, m.z);
}

/** Ends a mech's service (no-op when it is not servicing); reason = SERVICE_END */
export function endService(sim, m, reason) {
  if (!m.servicing) return;
  m.servicing = false;
  sim.events.push(EV.SERVICE_END, m.index, reason, 0, m.x, 0, m.z);
}

/**
 * The service press of the tick (cmd.service held now, not last tick): ends a running service, or starts one for a living
 * mech in the zone with something to repair (round undecided). Elsewhere a press does nothing.
 */
export function serviceCommand(sim, m, cmd) {
  const held = cmd.service === true;
  const press = held && !m.serviceHeld;
  m.serviceHeld = held;
  if (!press) return;
  if (m.servicing) { endService(sim, m, SERVICE_END.PLAYER); return; }
  const def = sim.world.defense;
  const s = def?.service;
  if (!s || !m.alive || sim.winnerTeam >= 0 || !inServiceZone(def, m.x, m.z) || !needsRepair(m, s)) return;
  startService(sim, m);
}

/** One servicing mech for one tick: ends on destruction / a decided round, else repairs and ends when all is done */
export function stepServiceMech(sim, m, dt) {
  if (!m.servicing) return;
  if (!m.alive) { endService(sim, m, SERVICE_END.DESTROYED); return; }
  if (sim.winnerTeam >= 0) { endService(sim, m, SERVICE_END.ROUND); return; }
  // pushed out of the zone (collisions with monsters / mechs; user 2026-12-10): the service ends
  if (!inServiceZone(sim.world.defense, m.x, m.z)) { endService(sim, m, SERVICE_END.ZONE); return; }
  const s = sim.world.defense.service;
  refillAux(m);   // [C85] slot ammo full at once (like a magazine)
  if (!repairParts(sim, m, s.rate, s.cap, s.armUsableAt, dt, s.hpEps) && !needsRepair(m, s)) endService(sim, m, SERVICE_END.DONE);
}

/** Every mech of the simulation (fixed order) */
export function stepService(sim, dt) {
  const mechs = sim.mechs;
  for (let i = 0; i < mechs.length; i++) stepServiceMech(sim, mechs[i], dt);
}
