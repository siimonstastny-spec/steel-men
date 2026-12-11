// STEEL MEN: Crew - weapon behaviours of the simulation, by weapon.type (balance.weapons.<id>.type). The common arm
// logic (trigger, cooldown, magazine, reload, heat) lives in mech.js stepMechWeapons; a type only says how a shot
// leaves the muzzle. A type is { fire(sim, mech, arm, mx, my, mz, ax, ay, az) } (one shot from the muzzle m* towards
// the aim point a*) and optionally step(sim, mech, arm, trigger, dt) -> true = the type handled this tick itself
// (the common cooldown / fire loop is skipped for that arm).
//   projectile / rapid - ballistic shots with spread (cannon, autocannon)
//   missile            - lock-on missile (block C4): homes on the mech's locked target (lock.js), else flies straight
//   melee              - fist / blade (C4): one strike per press within reach in front of the torso
//   laser              - beam (C4): instant ray every tick while held, damage per second, heat per second
// Energy (energy.js): fireRateFactor scales cooldowns, reloads and laser damage.
// Block C16: the pilot's damage skill (pilot.js pilotOf(mech).damage) multiplies the damage of every shot / blow / beam tick of
// that mech; the shared weapon record is never changed. The pilot's fireRate skill (inside fireRateFactor) speeds up cooldowns
// and reloads only: melee / laser damage take the energy part of fireRateFactor (energyDamageFactor).
// Everything here must stay deterministic (sim.rng only) and allocation-free per tick.

import { EV } from './events.js';
import { castSegment } from './raycast.js';
import { addHeat } from './heat.js';
import { LOCK } from './lock.js';
import { aimPoint, createAim, muzzlePoint } from './aim.js';
import { monsterAimY } from './monsterRef.js';
import { groundAt } from './barriers.js';   // [C68] sunken bunker floor / ramps
import { pilotOf } from './pilot.js';   // block C16: pilot damage multiplier (never written into the shared weapon)

/**
 * Damage factor of melee / laser from the weapons energy only. fireRateFactor = energy x the pilot's fireRate (energy.js), and
 * the pilot's fireRate skill speeds up cadence / reloads only (coordinator, C16), so it is divided out here (x 1 = exact).
 */
export const energyDamageFactor = (mech, pilot) => (pilot.fireRate === 1 ? mech.fireRateFactor : mech.fireRateFactor / pilot.fireRate);

/** Projectile weapons (cannon, autocannon): a ballistic shot with the weapon's spread */
function fireProjectile(sim, mech, arm, mx, my, mz, ax, ay, az) {
  const p = sim.fireProjectile(mx, my, mz, ax - mx, ay - my, az - mz, arm.weapon, mech.team, mech.index);
  if (p) p.damage *= pilotOf(mech).damage;   // C16: the projectile's own damage, the weapon record stays shared
}

/** Lock-on missile: towards the aim point, launched upwards and homing when the mech holds a lock */
function fireMissile(sim, mech, arm, mx, my, mz, ax, ay, az) {
  const w = arm.weapon;
  const locked = mech.lockState === LOCK.LOCKED;
  const target = locked ? mech.lockTarget : -1;
  let dx = ax - mx, dy = ay - my, dz = az - mz;
  const len = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
  dx /= len; dy /= len; dz /= len;
  if (locked && w.launchPitch > 0) {
    // tilt the launch upwards (the homing turns it back down: a curved flight)
    const h = Math.sqrt(dx * dx + dz * dz);
    const pitch = Math.atan2(dy, h) + w.launchPitch;
    const cp = Math.cos(pitch);
    const k = h > 1e-6 ? cp / h : 0;
    dx *= k; dz *= k; dy = Math.sin(pitch);
  }
  const v = w.launchSpeed;
  const p = sim.projectiles.spawn(mx, my, mz, dx * v, dy * v, dz * v, w.life, mech.team, mech.index, w.damage * pilotOf(mech).damage, w.kind);   // C16 pilot
  if (p) {
    p.target = target;
    p.turnRate = w.turnRate;
    p.accel = w.accel;
    p.maxSpeed = w.projectileSpeed;
  }
}

const BODY_ID_STRIDE = 1024;   // laser: id of the body under the beam = surface x this + index (more bodies than this: never)

// scratch
const aim = createAim();
const muzzle = { x: 0, y: 0, z: 0 };
const strike = { owner: -1, damage: 0, sx: 0, sz: 0 };

/** Trigger pulled on an overheated mech: DRY_FIRE once per pull (own-step weapons) */
function overheatDry(sim, mech, arm, trigger) {
  if (trigger && mech.overheated && !arm.dryLatched) {
    arm.dryLatched = true;
    sim.events.push(EV.DRY_FIRE, arm.index, mech.index);
  }
}

/**
 * Melee: a press with the swing ready starts a blow; after its wind-up (weapon.windupSeconds, like the RTS hitAt) and
 * with the arm up (arm.raise = 1, C13) it strikes the nearest enemy (mech / target) in reach and cone, else straight
 */
function stepMelee(sim, mech, arm, trigger, dt) {
  const w = arm.weapon;
  if (arm.cooldown > 0) arm.cooldown -= dt;
  const press = trigger && !arm.swingHeld;
  arm.swingHeld = trigger;
  if (mech.overheated) { arm.swingTimer = -1; overheatDry(sim, mech, arm, trigger); return true; }
  if (arm.swingTimer < 0) {
    if (!press || arm.cooldown > 0) return true;
    arm.swingTimer = w.windupSeconds;   // [C13] the blow is wound up; it lands when the timer runs out
  } else {
    arm.swingTimer = Math.max(0, arm.swingTimer - dt);
  }
  if (arm.swingTimer > 0 || arm.raise < 1) return true;
  arm.swingTimer = -1;

  aimPoint(sim, mech, aim);
  muzzlePoint(sim, mech, arm, aim.eye, muzzle);
  const torsoYaw = mech.legYaw + mech.twist;
  const fx = -Math.sin(torsoYaw), fz = -Math.cos(torsoYaw);
  const reachR = w.reach + sim.rules.mech.radius;
  // assisted aim: the nearest hostile body in reach and inside the cone in front of the torso
  let tx = 0, ty = 0, tz = 0, best = Infinity;
  const mechs = sim.mechs;
  for (let i = 0; i < mechs.length; i++) {
    const o = mechs[i];
    if (!o.alive || o.team === mech.team) continue;
    const dx = o.x - mech.x, dz = o.z - mech.z;
    const d = Math.sqrt(dx * dx + dz * dz);
    if (d > reachR || d >= best || (d > 1e-6 && (dx * fx + dz * fz) / d < w.meleeCos)) continue;
    best = d; tx = o.x; ty = o.def.aimY + groundAt(sim.world.arena, o.x, o.z); tz = o.z;   // [C68]
  }
  const targets = sim.targets;
  for (let i = 0; i < targets.length; i++) {
    const t = targets[i];
    if (!t.alive || t.team === mech.team) continue;
    const dx = t.x - mech.x, dz = t.z - mech.z;
    const d = Math.sqrt(dx * dx + dz * dz);
    if (d > reachR + t.kind.shape.radius || d >= best || (d > 1e-6 && (dx * fx + dz * fz) / d < w.meleeCos)) continue;
    best = d; tx = t.x; ty = muzzle.y; tz = t.z;
  }
  // block C24: monsters of the Defense mode (their centre)
  const pool = sim.monsters;
  if (pool && pool.team !== mech.team) {
    const list = pool.list;
    for (let i = 0; i < list.length; i++) {
      const o = list[i];
      if (!o.alive) continue;
      const dx = o.x - mech.x, dz = o.z - mech.z;
      const d = Math.sqrt(dx * dx + dz * dz);
      if (d > reachR + o.radius || d >= best || (d > 1e-6 && (dx * fx + dz * fz) / d < w.meleeCos)) continue;
      best = d; tx = o.x; ty = monsterAimY(sim, o); tz = o.z;
    }
  }
  let ex, ey, ez;
  const len = reachR + mech.def.bound;
  if (best < Infinity) {
    let dx = tx - muzzle.x, dy = ty - muzzle.y, dz = tz - muzzle.z;
    const l = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
    dx /= l; dy /= l; dz /= l;
    ex = muzzle.x + dx * len; ey = muzzle.y + dy * len; ez = muzzle.z + dz * len;
  } else {
    ex = muzzle.x + aim.dx * w.reach; ey = muzzle.y + aim.dy * w.reach; ez = muzzle.z + aim.dz * w.reach;
  }
  sim.events.push(EV.FIRE, arm.index, mech.index, 0, muzzle.x, muzzle.y, muzzle.z);
  mech.stats.shots++;
  arm.firedTick = sim.tick;
  arm.cooldown = w.fireInterval / mech.fireRateFactor;
  const hit = sim.scratchHit;
  if (castSegment(sim, muzzle.x, muzzle.y, muzzle.z, ex, ey, ez, mech.team, hit)) {
    const pilot = pilotOf(mech);   // C16: damage skill yes, fireRate skill no
    const damage = w.damage * energyDamageFactor(mech, pilot) * pilot.damage;
    strike.owner = mech.index; strike.damage = damage; strike.sx = mech.x; strike.sz = mech.z;
    sim.applyHit(strike.owner, strike.damage, strike.sx, strike.sz, hit, true, true);
    const e = sim.events.push(EV.MELEE_HIT, hit.surface, mech.index, damage, hit.x, hit.y, hit.z);
    if (e) e.d = mech.index;
  }
  addHeat(sim, mech, w.heatPerShot);
  return true;
}

/** Laser: a beam every tick while held, the arm up (C13) and not overheated: instant ray, damage and heat per second */
function stepLaser(sim, mech, arm, trigger, dt) {
  const w = arm.weapon;
  const on = trigger && !mech.overheated && arm.raise >= 1;
  if (!on) overheatDry(sim, mech, arm, trigger);
  if (on || arm.beamOn) {
    aimPoint(sim, mech, aim);
    muzzlePoint(sim, mech, arm, aim.eye, muzzle);
  }
  if (on !== arm.beamOn) {
    arm.beamOn = on;
    arm.beamHit = -1;
    sim.events.push(on ? EV.LASER_ON : EV.LASER_OFF, arm.index, mech.index, 0, muzzle.x, muzzle.y, muzzle.z);
    if (on) {
      sim.events.push(EV.FIRE, arm.index, mech.index, 0, muzzle.x, muzzle.y, muzzle.z);
      mech.stats.shots++;
    }
  }
  if (!on) return true;

  let dx = aim.x - muzzle.x, dy = aim.y - muzzle.y, dz = aim.z - muzzle.z;
  const l = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
  dx /= l; dy /= l; dz /= l;
  let ex = muzzle.x + dx * w.range, ey = muzzle.y + dy * w.range, ez = muzzle.z + dz * w.range;
  const hit = sim.scratchHit;
  if (castSegment(sim, muzzle.x, muzzle.y, muzzle.z, ex, ey, ez, mech.team, hit)) {
    ex = hit.x; ey = hit.y; ez = hit.z;
    // a hit counts once per beam per body (accuracy), damage every tick
    const body = hit.surface * BODY_ID_STRIDE + hit.index;
    const fresh = body !== arm.beamHit;
    arm.beamHit = body;
    const pilot = pilotOf(mech);   // C16: damage skill yes, fireRate skill no
    sim.applyHit(mech.index, w.dps * dt * energyDamageFactor(mech, pilot) * pilot.damage, mech.x, mech.z, hit, fresh, fresh, true);
  } else {
    arm.beamHit = -1;
  }
  arm.beamSX = muzzle.x; arm.beamSY = muzzle.y; arm.beamSZ = muzzle.z;
  arm.beamX = ex; arm.beamY = ey; arm.beamZ = ez;
  arm.firedTick = sim.tick;
  addHeat(sim, mech, w.heatPerSec * dt);
  return true;
}

export const WEAPON_TYPES = {
  projectile: { fire: fireProjectile },
  rapid: { fire: fireProjectile },
  missile: { fire: fireMissile },
  melee: { fire: fireProjectile, step: stepMelee },
  laser: { fire: fireProjectile, step: stepLaser },
};

/** Behaviour of a weapon type (unknown types fire projectiles) */
export function weaponHandler(type) {
  return WEAPON_TYPES[type] ?? WEAPON_TYPES.projectile;
}
