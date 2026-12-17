// STEEL MEN: Crew - weapon behaviours of the simulation, by weapon.type (balance.weapons.<id>.type). The common arm
// logic (trigger, cooldown, magazine, reload, heat) lives in mech.js stepMechWeapons; a type only says how a shot
// leaves the muzzle. A type is { fire(sim, mech, arm, mx, my, mz, ax, ay, az) } (one shot from the muzzle m* towards
// the aim point a*) and optionally step(sim, mech, arm, trigger, dt) -> true = the type handled this tick itself
// (the common cooldown / fire loop is skipped for that arm).
//   projectile / rapid - ballistic shots with spread (cannon, autocannon); [C149] without projectileSpeed a hitscan
//                        shot (sniper: one instant ray per shot, isShotRay / fireShotRay)
//   missile            - lock-on missile (block C4): homes on the mech's locked target (lock.js), else flies straight
//   melee              - fist / blade (C4): one strike per press within reach in front of the torso
//   laser              - beam (C4): instant ray every tick while held, damage per second, heat per second
// Energy (energy.js): fireRateFactor scales cooldowns, reloads and laser damage.
// Block C16: the pilot's damage skill (pilot.js pilotOf(mech).damage) multiplies the damage of every shot / blow / beam tick of
// that mech; the shared weapon record is never changed. The pilot's fireRate skill (inside fireRateFactor) speeds up cooldowns
// and reloads only: melee / laser damage take the energy part of fireRateFactor (energyDamageFactor).
// Everything here must stay deterministic (sim.rng only) and allocation-free per tick.

import { EV } from './events.js';
import { castSegment, laserFlyers } from './raycast.js';   // [C113 round 2] laserFlyers: lasers on swarm flyers
import { addShotHeat } from './heat.js';   // block C78: x the Defense cooling upgrade
import { LOCK } from './lock.js';
import { aimPoint, createAim, muzzlePoint } from './aim.js';
import { monsterAimY } from './monsterRef.js';
import { groundAt } from './barriers.js';   // [C68] sunken bunker floor / ramps
import { pilotOf } from './pilot.js';   // block C16: pilot damage multiplier (never written into the shared weapon)
// block C83: every shot / blow / beam tick carries the weapon's damage kind (weapon.damageKind -> projectile.dmgKind /
// applyHit); damageBonus parts of the mech (e.g. melee x1.25) multiply its damage like the pilot (x 1 = untouched)
import { attackFactor, avoidHit, reflectBeam, AVOID, AVOID_SRC } from './abilities.js';   // [C149] + the shot ray's avoid
import { WEAPON_KIND } from './world.js';   // [C149] a deflected shot ray goes back as a beam (as auxWeapons.js fireRay)
import { isShotRay } from './shotRay.js';   // [C149] projectile / rapid without projectile speed = hitscan shot
export { isShotRay };
import { hiddenFrom } from './activeAbilities.js';   // [C86] melee assist ignores a cloaked enemy
// [C121] melee hit type per attack variant (RTS AN1-HT): secondary hits of a sweep / slam
import { SURFACE } from './events.js';
import { damageMechSplit } from './damage.js';
import { damageMonster } from './monsters.js';
import { MELEE_VARIANTS } from '../config/anim.js';   // wrap of the variant counter (plain constants, no three.js)
import { DEG_TO_RAD } from './math.js';
// [C150] melee assist on VEHICLES by their envelope (low tanks under the mech, Steelfront wave units 0.7x; round 4: only them)
import { MELEE_ASSIST } from '../config/melee.js';   // plain constants (no three.js), as MELEE_VARIANTS above
import { mayTarget } from './sides.js';   // campaign sides: no assist onto a protected / neutral / offstage vehicle

/**
 * [C150] Is a body of plan radius r whose centre lies (dx, dz) off the striker inside a melee blow's reach and cone?
 * reachR = weapon reach + the striker's radius (m), (fx, fz) = unit facing of the torso, cosHalf = cos of the cone's half
 * angle (weapon.meleeCos). The body's ENVELOPE (circle of radius r) counts, not its centre: in reach when d - r <= reachR,
 * in the cone when the circle overlaps the wedge (its centre inside, or its distance to the nearer cone edge <= r - also
 * a body under the striker's feet, d <= r). Returns the envelope gap d - r (m; ranks the nearest, < 0 = overlapping the
 * striker's centre) or Infinity = out. No trigonometry beyond sqrt (deterministic), no allocation. [C150 round 4] Used for
 * vehicles only (stepMelee); with r = 0 it is the centre rule of every other body (centre in reach and cone). Shared with the bots
 * (MechBrain.fire swings by the same rule).
 */
export function meleeGap(reachR, dx, dz, r, fx, fz, cosHalf) {
  const d = Math.sqrt(dx * dx + dz * dz);
  const gap = d - r;
  if (gap > reachR) return Infinity;
  if (d <= r || d < 1e-6) return gap;   // the striker stands inside the body's envelope: always in the cone
  const c = (dx * fx + dz * fz) / d;    // cos of the bearing off the torso
  if (c >= cosHalf) return gap;
  const s = Math.abs(dx * fz - dz * fx) / d;   // sin of the bearing (>= 0)
  const sinHalf = Math.sqrt(Math.max(0, 1 - cosHalf * cosHalf));
  if (c * cosHalf + s * sinHalf < 0) return Infinity;   // more than 90 deg past the cone edge
  return (s * cosHalf - c * sinHalf) * d <= r ? gap : Infinity;   // distance of the centre to the cone edge <= r
}

/**
 * [C121] Hit types of a melee variant (RTS rules.anim.meleeHitTypes / an1-hittypes.md): single = the target only,
 * sweep / sweepWide = every other enemy in the arc (sim.world.meleeSweep = balance.meleeSweep arc / wideArc) within reach takes damage x
 * damageFactor, sweepNarrow = only an enemy whose centre lies within narrowReach of the target's (narrowArc), slam = a
 * shock wave around the hit point (slamRadius, damage x slamFactor falling to x slamEdge). Without the weapon's
 * variantHitTypes or the rules block everything is single (the behaviour before C121).
 */
export const HIT_TYPE = Object.freeze({ single: 0, sweep: 1, sweepWide: 2, sweepNarrow: 3, slam: 4 });

/**
 * Damage factor of melee / laser from the weapons energy only. fireRateFactor = energy x the pilot's fireRate (energy.js), and
 * the pilot's fireRate skill speeds up cadence / reloads only (coordinator, C16), so it is divided out here (x 1 = exact).
 */
export const energyDamageFactor = (mech, pilot) => (pilot.fireRate === 1 ? mech.fireRateFactor : mech.fireRateFactor / pilot.fireRate);

/** Projectile weapons (cannon, autocannon): a ballistic shot with the weapon's spread; [C149] no speed = a hitscan shot */
function fireProjectile(sim, mech, arm, mx, my, mz, ax, ay, az) {
  if (isShotRay(arm.weapon)) { fireShotRay(sim, mech, arm, mx, my, mz, ax, ay, az); return; }
  const p = sim.fireProjectile(mx, my, mz, ax - mx, ay - my, az - mz, arm.weapon, mech.team, mech.index);
  if (p) {
    p.damage *= pilotOf(mech).damage;   // C16: the projectile's own damage, the weapon record stays shared
    const bonus = attackFactor(mech, arm.weapon);   // C83
    if (bonus !== 1) p.damage *= bonus;   // damage kind: set by sim.fireProjectile (C83)
  }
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
    const bonus = attackFactor(mech, w);   // C83
    if (bonus !== 1) p.damage *= bonus;
    p.dmgKind = w.damageKind;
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

/**
 * [C149] Hitscan shot (isShotRay: the sniper): one instant ray from the muzzle towards the aim point (+ the weapon's spread,
 * sim.rng as a projectile) up to w.range; the first body takes the whole shot (damage x pilot x damageBonus, as a
 * projectile: weapons energy acts through the cadence). Like a slot ray (auxWeapons.js fireRay) a mech under it rolls
 * evasion and a deflector with `beams` (AVOID_SRC.BEAM: a deflected shot goes back into the shooter); Monster Hunter swarm
 * flyers on it take it like a laser tick (laserFlyers: nothing behind them). The ray's start / end go to the arm's
 * beamSX..beamZ (beamOn stays false: no beam on the wire, no laser hum) and arm.rayTick = this tick, for the view's trace
 * (ArenaView, EV.FIRE). Deterministic, no allocation.
 */
function fireShotRay(sim, mech, arm, mx, my, mz, ax, ay, az) {
  const w = arm.weapon;
  let dx = ax - mx, dy = ay - my, dz = az - mz;
  if (w.spread > 0) {   // as sim.fireProjectile: yaw / pitch rolls
    const yaw = Math.atan2(-dx, -dz) + sim.spreadRoll() * w.spread;
    const pitch = Math.atan2(dy, Math.sqrt(dx * dx + dz * dz)) + sim.spreadRoll() * w.spread;
    const cp = Math.cos(pitch);
    dx = -Math.sin(yaw) * cp; dy = Math.sin(pitch); dz = -Math.cos(yaw) * cp;
  } else {
    const l = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
    dx /= l; dy /= l; dz /= l;
  }
  let ex = mx + dx * w.range, ey = my + dy * w.range, ez = mz + dz * w.range;
  let damage = w.damage * pilotOf(mech).damage;   // C16
  const bonus = attackFactor(mech, w);   // C83
  if (bonus !== 1) damage *= bonus;
  const hit = sim.scratchHit;
  const struck = castSegment(sim, mx, my, mz, ex, ey, ez, mech.team, hit);
  if (struck) { ex = hit.x; ey = hit.y; ez = hit.z; }
  const fx = sim.monsters ? sim.monsters.fx : null;   // [C113 round 2] as stepLaser: Defense / off path never enter
  const flyer = fx && fx.flyerCount > 0 && sim.world.defense && sim.world.defense.sigOn
    && laserFlyers(sim, mx, my, mz, ex, ey, ez, mech.team, mech.index, damage);
  if (struck && !flyer) {
    let land = true;
    if (hit.surface === SURFACE.MECH) {
      const target = sim.mechs[hit.index];
      const av = avoidHit(sim, target, mech.index, AVOID_SRC.BEAM, null, hit.x, hit.y, hit.z, mech.x, mech.z);
      if (av === AVOID.DEFLECTED) reflectBeam(sim, target, mech.index, damage, w.damageKind, WEAPON_KIND.laser, hit.x, hit.y, hit.z);
      land = av === AVOID.HIT;
    }
    if (land) sim.applyHit(mech.index, damage, mech.x, mech.z, hit, true, true, false, w.damageKind, true);
  }
  arm.beamSX = mx; arm.beamSY = my; arm.beamSZ = mz;
  arm.beamX = ex; arm.beamY = ey; arm.beamZ = ez;
  arm.rayTick = sim.tick;
}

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
    // [C121] the next attack variant (deterministic counter per arm; the view plays the same one, snapshot field)
    arm.meleeVariant = (arm.meleeVariant + 1) % MELEE_VARIANTS.wrap;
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
  // assisted aim: the nearest hostile body in reach and inside the cone in front of the torso (ranked by its centre
  // distance). Mechs, practice targets and monsters exactly as before C150 (their centre in the cone; [C150 round 4]
  // the envelope rule on monsters weakened the Monster Hunter bots - QA verify-c150-round3). [C150] Vehicles by their
  // ENVELOPE (meleeGap) and whatever their height - a low tank under the mech (the torso pitches down 20 deg at most, so
  // the blow along the aim never reached it); vb = the chosen vehicle's bound (-1 = not a vehicle: the old cast length)
  let tx = 0, ty = 0, tz = 0, vb = -1, best = Infinity;
  const mechs = sim.mechs;
  for (let i = 0; i < mechs.length; i++) {
    const o = mechs[i];
    if (!o.alive || o.team === mech.team || hiddenFrom(o, mech.team)) continue;   // [C86] no assist onto a cloaked one
    const dx = o.x - mech.x, dz = o.z - mech.z;
    const d = Math.sqrt(dx * dx + dz * dz);
    if (d > reachR || d >= best || (d > 1e-6 && (dx * fx + dz * fz) / d < w.meleeCos)) continue;
    best = d; tx = o.x; ty = o.def.aimY + groundAt(sim.world.arena, o.x, o.z) + o.alt; tz = o.z;   // [C68] [C86] + alt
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
  // [C150] vehicles (campaign C95, Steelfront wave units C124 at waves.unitScale): ground ones, and an aircraft only
  // within maxAbove of the striker's feet; aim point v.y + def.aimY (the hull / turret boxes raycast.js tests)
  const veh = sim.vehicles;
  if (veh) {
    const maxUp = groundAt(sim.world.arena, mech.x, mech.z) + mech.alt + MELEE_ASSIST.maxAbove;
    const list = veh.list;
    for (let i = 0; i < list.length; i++) {
      const v = list[i];
      if (!v.alive || v.team === mech.team || !mayTarget(mech, v) || hiddenFrom(v, mech.team) || v.y > maxUp) continue;
      const dx = v.x - mech.x, dz = v.z - mech.z;
      if (meleeGap(reachR, dx, dz, v.def.radius, fx, fz, w.meleeCos) === Infinity) continue;
      const d = Math.sqrt(dx * dx + dz * dz);
      if (d >= best) continue;
      best = d; tx = v.x; ty = v.y + v.def.aimY; tz = v.z; vb = v.def.bound;
    }
  }
  let ex, ey, ez;
  if (best < Infinity) {
    let dx = tx - muzzle.x, dy = ty - muzzle.y, dz = tz - muzzle.z;
    const l = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
    dx /= l; dy /= l; dz /= l;
    // [C150] a vehicle: the cast reaches at least through its body (at the edge of reach, envelope-wise, its centre lies
    // farther than the old fixed length); every other body: the old length
    const len = vb >= 0 ? Math.max(reachR + mech.def.bound, l + vb) : reachR + mech.def.bound;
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
    let damage = w.damage * energyDamageFactor(mech, pilot) * pilot.damage;
    const bonus = attackFactor(mech, w);   // C83: damageBonus (EnhancerMelee legs, Ergonomics torso: melee)
    if (bonus !== 1) damage *= bonus;
    strike.owner = mech.index; strike.damage = damage; strike.sx = mech.x; strike.sz = mech.z;
    // MELEE_HIT only when the blow landed (not evaded / on a protected mech: review C83 / C84)
    // [C121] the hit type of this variant (read before applyHit: the target may die and leave)
    const types = w.variantHitTypes;
    const ht = types && types.length > 0 && arm.meleeVariant >= 0 ? HIT_TYPE[types[arm.meleeVariant % types.length]] ?? 0 : 0;
    const tx0 = hit.x, ty0 = hit.y, tz0 = hit.z, surf = hit.surface, idx = hit.index;
    if (sim.applyHit(strike.owner, strike.damage, strike.sx, strike.sz, hit, true, true, false, w.damageKind)) {
      const e = sim.events.push(EV.MELEE_HIT, hit.surface, mech.index, damage, hit.x, hit.y, hit.z);
      if (e) e.d = mech.index;
    }
    if (ht !== HIT_TYPE.single) meleeSpread(sim, mech, w, ht, damage, surf, idx, tx0, ty0, tz0, reachR);
  }
  addShotHeat(sim, mech, w.heatPerShot);
  return true;
}

/**
 * [C121] Secondary hits of a melee blow by its hit type (HIT_TYPE). surf / idx = the body hit directly (left out: it took
 * the full blow), (hx, hy, hz) = the hit point. Mechs take the damage split over their parts (damageMechSplit), monsters
 * at their centre. Deterministic (fixed order over sim.mechs / the monster pool), no allocation.
 */
function meleeSpread(sim, mech, w, ht, damage, surf, idx, hx, hy, hz, reachR) {
  const S = sim.world.meleeSweep;
  if (!S) return;
  const DEG = DEG_TO_RAD;
  const slam = ht === HIT_TYPE.slam;
  const narrow = ht === HIT_TYPE.sweepNarrow;
  if (narrow && surf !== SURFACE.MECH && surf !== SURFACE.MONSTER) return;   // a hook beside a wall / target: nothing
  const arc = (ht === HIT_TYPE.sweepWide ? S.wideArc : narrow ? S.narrowArc : S.arc) * DEG;
  const cosHalf = Math.cos(arc / 2);
  const factor = slam ? S.slamFactor : S.damageFactor;
  const radius = slam ? S.slamRadius : 0;
  if (!(factor > 0) || (slam && !(radius > 0))) return;
  const torsoYaw = mech.legYaw + mech.twist;
  const fx = -Math.sin(torsoYaw), fz = -Math.cos(torsoYaw);
  const base = damage * factor;
  const mechs = sim.mechs;
  for (let i = 0; i < mechs.length; i++) {
    const o = mechs[i];
    if (o === mech || (surf === SURFACE.MECH && i === idx) || !o.alive || o.team === mech.team || o.arriving > 0) continue;
    const k = spreadShare(o.x, o.z, mech, hx, hz, fx, fz, cosHalf, slam, narrow, radius, reachR + o.def.bound, S, S.slamEdge);
    if (k > 0) damageMechSplit(sim, o, base * k, mech.index, mech.x, mech.z, w.damageKind);
  }
  const pool = sim.monsters;
  if (pool && pool.team !== mech.team) {
    const list = pool.list;
    for (let i = 0; i < list.length; i++) {
      const o = list[i];
      if ((surf === SURFACE.MONSTER && i === idx) || !o.alive) continue;
      const k = spreadShare(o.x, o.z, mech, hx, hz, fx, fz, cosHalf, slam, narrow, radius, reachR + o.radius, S, S.slamEdge);
      if (k > 0) damageMonster(sim, i, base * k, mech.index, o.x, monsterAimY(sim, o), o.z);
    }
  }
}

/** [C121] Damage share 0..1 of a body at (x, z) for a sweep / slam (0 = not hit) */
function spreadShare(x, z, mech, hx, hz, fx, fz, cosHalf, slam, narrow, radius, reach, S, edge) {
  if (slam) {
    const d = Math.sqrt((x - hx) * (x - hx) + (z - hz) * (z - hz));
    return d > radius ? 0 : 1 + ((edge ?? 1) - 1) * (d / radius);
  }
  const dx = x - mech.x, dz = z - mech.z;
  const d = Math.sqrt(dx * dx + dz * dz);
  if (d > 1e-6 && (dx * fx + dz * fz) / d < cosHalf) return 0;
  if (narrow) return Math.sqrt((x - hx) * (x - hx) + (z - hz) * (z - hz)) <= S.narrowReach ? 1 : 0;
  return d <= reach ? 1 : 0;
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
  const struck = castSegment(sim, muzzle.x, muzzle.y, muzzle.z, ex, ey, ez, mech.team, hit);
  // [C113 round 2] Monster Hunter swarm flyers (raycast.js laserFlyers; only while the signatures are on and flyers fly:
  // Defense and the off path never enter): a flyer on the beam before its end takes this tick, nothing behind it does
  const fx = sim.monsters ? sim.monsters.fx : null;
  if (fx && fx.flyerCount > 0 && sim.world.defense && sim.world.defense.sigOn) {
    const fp = pilotOf(mech);
    const fd = w.dps * dt * energyDamageFactor(mech, fp) * fp.damage * attackFactor(mech, w);
    if (struck) { ex = hit.x; ey = hit.y; ez = hit.z; }
    if (laserFlyers(sim, muzzle.x, muzzle.y, muzzle.z, ex, ey, ez, mech.team, mech.index, fd)) {
      arm.beamHit = -1;
      arm.beamSX = muzzle.x; arm.beamSY = muzzle.y; arm.beamSZ = muzzle.z;
      arm.beamX = ex; arm.beamY = ey; arm.beamZ = ez;
      arm.firedTick = sim.tick;
      addShotHeat(sim, mech, w.heatPerSec * dt);
      return true;
    }
  }
  if (struck) {
    ex = hit.x; ey = hit.y; ez = hit.z;
    // a hit counts once per beam per body (accuracy), damage every tick
    const body = hit.surface * BODY_ID_STRIDE + hit.index;
    const fresh = body !== arm.beamHit;
    arm.beamHit = body;
    const pilot = pilotOf(mech);   // C16: damage skill yes, fireRate skill no
    let damage = w.dps * dt * energyDamageFactor(mech, pilot) * pilot.damage;
    const bonus = attackFactor(mech, w);   // C83
    if (bonus !== 1) damage *= bonus;
    sim.applyHit(mech.index, damage, mech.x, mech.z, hit, fresh, fresh, true, w.damageKind);
  } else {
    arm.beamHit = -1;
  }
  arm.beamSX = muzzle.x; arm.beamSY = muzzle.y; arm.beamSZ = muzzle.z;
  arm.beamX = ex; arm.beamY = ey; arm.beamZ = ez;
  arm.firedTick = sim.tick;
  addShotHeat(sim, mech, w.heatPerSec * dt);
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
