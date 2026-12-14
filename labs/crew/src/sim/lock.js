// STEEL MEN: Crew - target lock of a mech (block C4, lock-on missiles). The command's lockTarget flag is the lock
// button held; a press (rising edge) starts locking the enemy mech nearest to the crosshair inside the weapon's lock
// cone (or cmd.lockIndex, a tapped enemy, when it is inside the keep cone), in range and in line of sight. Locking takes
// lockTime while the target stays in the keep cone, in range and visible; a locked target is kept under the same
// conditions, losing them for longer than lockGrace drops the lock. A press while locking / locked cancels (a press with
// lockIndex = another enemy switches to it).
// Lock parameters come from the first working arm whose weapon can lock (balance weapon lockTime > 0).
// Block C24: a press also picks monsters of the Defense mode (their centre); then lockTarget = MONSTER_LOCK + monster id
// (monsterRef.js; never equal to a mech index), and a fired missile homes on that monster.
// Block C95: likewise campaign vehicles (lockTarget = VEHICLE_LOCK + vehicle index, their aimY over their ground).
// Events (b = mech, a = target mech index): LOCK_START, LOCK_ACQUIRED, LOCK_LOST, LOCK_FAILED (a = -1, nothing to lock).

import { EV } from './events.js';
import { castSegment } from './raycast.js';
import { TEAM } from './world.js';
import { aimDirection, eyePosition } from './aim.js';
import { groundAt } from './barriers.js';   // [C68]
import { MONSTER_LOCK, isMonsterRef, monsterIdOf, monsterSlot, monsterAimY, VEHICLE_LOCK, isVehicleRef, vehicleOfRef } from './monsterRef.js';
import { pilotOf } from './pilot.js';   // block C16
// [C112] a monster under the ground / sea cannot be locked (only with signatures in use: off = as before C112). From the
// import-free monsterSig.js, NEVER monsters.js: raycast -> damage -> lock -> monsters -> structures was a cycle (round 3)
import { hiddenForTargets as hiddenMonster } from './monsterSig.js';
import { mayTarget } from './sides.js';   // [C92] campaign sides

export const LOCK = Object.freeze({ NONE: 0, SEARCH: 1, LOCKED: 2 });

const _eye = { x: 0, y: 0, z: 0 };
const _dir = { x: 0, y: 0, z: 0 };

/** The first working arm's weapon that can lock, or null */
export function lockWeapon(p) {
  for (let i = 0; i < p.arms.length; i++) {
    const a = p.arms[i];
    if (a.alive && a.weapon.lockTime > 0) return a.weapon;
  }
  return null;
}

/**
 * Cosine of the angle between the mech's aim and the direction to target t (its core height), or -2 when t is out of
 * range or hidden behind the static world. Uses the eye / aim direction scratch filled by the caller.
 */
function lockCos(sim, t, range, hit) {
  if (t.cloaked === true && t.revealed !== true) return -2;   // [C86] a cloaked mech (activeAbilities.js hiddenFrom) cannot be locked
  // [C68] core on the bunker floor / ramp; [C86] + its height over it (a jump, a roof)
  return lockCosAt(sim, t.x, t.def.aimY + groundAt(sim.world.arena, t.x, t.z) + t.alt, t.z, range, hit);
}

/** lockCos for a point (block C24: a monster's centre) */
function lockCosAt(sim, tx, ty, tz, range, hit) {
  const dx = tx - _eye.x, dy = ty - _eye.y, dz = tz - _eye.z;
  const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
  if (d > range || d < 1e-6) return -2;
  if (castSegment(sim, _eye.x, _eye.y, _eye.z, tx, ty, tz, TEAM.NONE, hit)) return -2;   // walls / obstacles hide it
  return (dx * _dir.x + dy * _dir.y + dz * _dir.z) / d;
}

function prepareAim(sim, p) {
  const torsoYaw = p.legYaw + p.twist;
  eyePosition(p.x, p.z, torsoYaw, sim.rules.mech, _eye, sim.world.arena);   // [C68] eye on the bunker floor / ramp
  _eye.y += p.alt;   // [C86] height over the ground (a jump, a roof)
  aimDirection(torsoYaw, p.pitch, _dir);
}

function drop(sim, p) {
  sim.events.push(EV.LOCK_LOST, p.lockTarget, p.index);
  p.lockState = LOCK.NONE;
  p.lockTarget = -1;
  p.lockProgress = 0;
  p.lockLostTimer = 0;
}

/** One tick of the lock (after the bodies moved, before the weapons fire) */
export function stepLock(sim, p, cmd, dt) {
  const held = cmd.lockTarget === true;
  const press = held && !p.lockHeld;
  p.lockHeld = held;
  const w = lockWeapon(p);
  if (!w) {
    if (p.lockState !== LOCK.NONE) drop(sim, p);
    else if (press) sim.events.push(EV.LOCK_FAILED, -1, p.index);
    return;
  }
  const hit = sim.scratchHit;
  if (press) {
    const want = Number.isInteger(cmd.lockIndex) ? cmd.lockIndex : -1;
    // a press cancels the lock; a tap on another enemy (lockIndex) switches to it instead
    if (p.lockState !== LOCK.NONE) {
      const sw = want >= 0 && want !== p.lockTarget;
      drop(sim, p);
      if (!sw) return;
    }
    prepareAim(sim, p);
    let pick = -1;
    const mechs = sim.mechs;
    if (want >= 0 && want < mechs.length && mechs[want].alive && mechs[want].team !== p.team && mayTarget(p, mechs[want])   // [C92]
      && lockCos(sim, mechs[want], w.lockRange, hit) >= w.lockKeepCos) {
      pick = want;
    } else {
      let best = w.lockCos;
      for (let i = 0; i < mechs.length; i++) {
        const o = mechs[i];
        if (!o.alive || o.team === p.team || !mayTarget(p, o)) continue;   // [C92] protected / neutral / offstage units
        const c = lockCos(sim, o, w.lockRange, hit);
        if (c >= best) { best = c; pick = i; }
      }
      // block C24: monsters of the Defense mode lock like mechs (target = MONSTER_LOCK + id, monsterRef.js)
      const pool = sim.monsters;
      if (pool && pool.team !== p.team) {
        const list = pool.list;
        for (let i = 0; i < list.length; i++) {
          const o = list[i];
          if (!o.alive || hiddenMonster(sim, o)) continue;
          const c = lockCosAt(sim, o.x, monsterAimY(sim, o), o.z, w.lockRange, hit);
          if (c >= best) { best = c; pick = MONSTER_LOCK + o.id; }
        }
      }
      // [C95] campaign vehicles lock like mechs (target = VEHICLE_LOCK + index, monsterRef.js), aimed at their aimY
      const veh = sim.vehicles;
      if (veh) {
        const list = veh.list;
        for (let i = 0; i < list.length; i++) {
          const o = list[i];
          if (!o.alive || o.team === p.team || !mayTarget(p, o)) continue;   // offstage / protected / neutral
          const c = lockCosAt(sim, o.x, o.y + o.def.aimY, o.z, w.lockRange, hit);
          if (c >= best) { best = c; pick = VEHICLE_LOCK + i; }
        }
      }
    }
    if (pick < 0) { sim.events.push(EV.LOCK_FAILED, -1, p.index); return; }
    p.lockState = LOCK.SEARCH;
    p.lockTarget = pick;
    p.lockProgress = 0;
    p.lockLostTimer = 0;
    sim.events.push(EV.LOCK_START, pick, p.index);
  }
  if (p.lockState === LOCK.NONE) return;

  prepareAim(sim, p);
  let alive, c;
  if (isMonsterRef(p.lockTarget)) {   // block C24: a monster (gone = slot -1)
    const slot = monsterSlot(sim, monsterIdOf(p.lockTarget));
    alive = slot >= 0 && !hiddenMonster(sim, sim.monsters.list[slot]);   // [C112] gone under: lost
    const o = alive ? sim.monsters.list[slot] : null;
    c = alive ? lockCosAt(sim, o.x, monsterAimY(sim, o), o.z, w.lockRange, hit) : -2;
  } else if (isVehicleRef(p.lockTarget)) {   // [C95] a campaign vehicle (wrecked = lost)
    const o = vehicleOfRef(sim, p.lockTarget);
    alive = !!o && o.alive && !o.offstage;
    c = alive ? lockCosAt(sim, o.x, o.y + o.def.aimY, o.z, w.lockRange, hit) : -2;
  } else {
    const t = sim.mechs[p.lockTarget];
    alive = t.alive;
    c = alive ? lockCos(sim, t, w.lockRange, hit) : -2;
  }
  const ok = alive && c >= w.lockKeepCos;
  if (!ok) {
    p.lockLostTimer += dt;
    if (!alive || p.lockLostTimer >= w.lockGrace) drop(sim, p);
    return;
  }
  p.lockLostTimer = 0;
  if (p.lockState === LOCK.SEARCH) {
    p.lockProgress += dt * pilotOf(p).lockTime;   // block C16: the pilot's lock skill = faster progress (HUD: progress / lockTime)
    if (p.lockProgress >= w.lockTime) {
      p.lockProgress = w.lockTime;
      p.lockState = LOCK.LOCKED;
      sim.events.push(EV.LOCK_ACQUIRED, p.lockTarget, p.index);
    }
  }
}

/** Clears the lock (round start) */
export function resetLock(p) {
  p.lockState = LOCK.NONE;
  p.lockTarget = -1;
  p.lockProgress = 0;
  p.lockLostTimer = 0;
  p.lockHeld = false;
}
