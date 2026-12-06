// STEEL MEN: Crew - the player mech in the simulation: legs (throttle, inertia, turning), torso (holds its world
// direction while the legs turn, max ±twistMax against the legs, rate-limited turning and pitch), heat, and the two
// arms with their weapons. Driven only by the command of the tick.
//
// Command (one per tick, the same shape later for AI and the network):
//   { throttle: -1..1 (negative = reverse, scaled to reverseSpeed), turn: -1..1 (legs only, positive = right),
//     sprint: bool, aimYaw: torso yaw target in the WORLD (rad, 0 = -Z, positive = left),
//     aimPitch: pitch target (rad, positive = up), fireLeft: bool, fireRight: bool, centerTorso: bool }
// Out-of-range or non-numeric values are clamped / zeroed (a command may come from the network).
// State keeps the torso as `twist` relative to the legs (world torso yaw = legYaw + twist).

import { angleDiff, approach, clamp, lerp, wrapAngle } from './math.js';
import { pushCircleOutOfCircle, pushCircleOutOfRect } from './collision.js';
import { castSegment, OWNER } from './raycast.js';
import { EV } from './events.js';

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** A neutral command object (reuse one per source; fields are overwritten every tick) */
export const createCommand = () => ({
  throttle: 0, turn: 0, sprint: false, aimYaw: 0, aimPitch: 0, fireLeft: false, fireRight: false, centerTorso: false,
});

export function createPlayer(world) {
  const arms = world.mech.weapons.map((weapon) => ({
    weapon,
    cooldown: 0,          // seconds until the next shot may fire (may go negative within a tick of rapid fire)
    ammo: weapon.magazine,
    reloadTimer: 0,       // > 0 while reloading
    trigger: false,       // trigger held this tick
    dryLatched: false,    // DRY_FIRE already reported for this pull
    firedTick: -1,        // last tick this arm fired (HUD / view)
  }));
  return {
    x: 0, z: 0, prevX: 0, prevZ: 0,
    legYaw: 0, prevLegYaw: 0,
    twist: 0, prevTwist: 0,
    pitch: 0, prevPitch: 0,
    speed: 0, sprinting: false, throttle: 0, turn: 0,
    hp: world.mech.hp, maxHp: world.mech.hp,
    heat: 0, overheated: false,
    alive: true,
    arms,
  };
}

export function resetPlayer(p, world) {
  const s = world.arena.start;
  p.x = p.prevX = s.x;
  p.z = p.prevZ = s.z;
  p.legYaw = p.prevLegYaw = s.yaw;
  p.twist = p.prevTwist = 0;
  p.pitch = p.prevPitch = 0;
  p.speed = 0; p.sprinting = false; p.throttle = 0; p.turn = 0;
  p.hp = p.maxHp = world.mech.hp;
  p.heat = 0; p.overheated = false;
  p.alive = true;
  for (const a of p.arms) {
    a.cooldown = 0; a.ammo = a.weapon.magazine; a.reloadTimer = 0;
    a.trigger = false; a.dryLatched = false; a.firedTick = -1;
  }
}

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

/** Cockpit eye in the world for a body position and torso yaw (shared by the simulation and the view camera) */
export function eyePosition(x, z, torsoYaw, mechShape, out) {
  out.x = x - Math.sin(torsoYaw) * mechShape.eyeForward;
  out.y = mechShape.eyeHeight;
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

/**
 * Leg speed after one step towards the throttle target (accelerate / brake). Pure: the simulation and the client's
 * prediction (PlayerController) must use exactly this. throttle -1..1 (already clamped), sprinting = sprint && throttle > 0.
 */
export function nextLegSpeed(speed, throttle, sprinting, m, dt) {
  const target = throttle >= 0 ? throttle * (sprinting ? m.sprintSpeed : m.walkSpeed) : throttle * m.reverseSpeed;
  const speedingUp = (target > 0 && target > speed && speed >= 0) || (target < 0 && target < speed && speed <= 0);
  return approach(speed, target, (speedingUp ? m.accel : m.brake) * dt);
}

/** Leg turn rate (rad/s) at a speed: slower when fast. Pure, shared with the client prediction. */
export function legTurnRate(speed, m) {
  return lerp(m.legTurnRate, m.legTurnRateAtSprint, clamp(Math.abs(speed) / m.sprintSpeed, 0, 1));
}

/** Legs, torso and heat for one tick */
export function stepPlayerBody(sim, cmd, dt) {
  const p = sim.player;
  const m = sim.world.mech;
  p.prevX = p.x; p.prevZ = p.z; p.prevLegYaw = p.legYaw; p.prevTwist = p.twist; p.prevPitch = p.pitch;

  const throttle = clamp(num(cmd.throttle), -1, 1);
  const turn = clamp(num(cmd.turn), -1, 1);
  p.throttle = throttle;
  p.turn = turn;
  p.sprinting = cmd.sprint === true && throttle > 0;

  // legs: speed towards the throttle target (accelerate / brake), turning slower at speed
  p.speed = nextLegSpeed(p.speed, throttle, p.sprinting, m, dt);
  p.legYaw = wrapAngle(p.legYaw - turn * legTurnRate(p.speed, m) * dt);
  p.x -= Math.sin(p.legYaw) * p.speed * dt;
  p.z -= Math.cos(p.legYaw) * p.speed * dt;
  collideBody(sim, p);

  // torso: keeps its world direction while the legs turn under it (free counter-rotation), dragged along at the
  // ±twistMax limit; then turns towards the command's world aim at a limited rate
  const held = clamp(p.twist - angleDiff(p.prevLegYaw, p.legYaw), -m.twistMax, m.twistMax);
  const twistTarget = cmd.centerTorso === true ? 0
    : clamp(angleDiff(p.legYaw, num(cmd.aimYaw)), -m.twistMax, m.twistMax);
  p.twist = approach(held, twistTarget, m.twistRate * dt);
  p.pitch = approach(p.pitch, clamp(num(cmd.aimPitch), -m.pitchDown, m.pitchUp), m.pitchRate * dt);

  // heat: dissipation, sprint load, overheat / recovery
  const h = sim.world.heat;
  p.heat -= h.dissipationPerSec * dt;
  if (p.sprinting && p.speed > m.walkSpeed) p.heat += m.sprintHeatPerSec * dt;
  if (p.heat < 0) p.heat = 0;
  checkHeat(sim, p);
}

function checkHeat(sim, p) {
  const h = sim.world.heat;
  if (p.heat >= h.max) {
    p.heat = h.max;
    if (!p.overheated) { p.overheated = true; sim.events.push(EV.OVERHEAT); }
  } else if (p.overheated && p.heat < h.recoverBelow) {
    p.overheated = false;
    sim.events.push(EV.HEAT_RECOVERED);
  }
}

function collideBody(sim, p) {
  const r = sim.rules.mech.radius;
  const arena = sim.world.arena;
  const obs = arena.obstacles;
  for (let i = 0; i < obs.length; i++) {
    const o = obs[i];
    pushCircleOutOfRect(p, r, o.minX, o.minZ, o.maxX, o.maxZ);
  }
  const targets = sim.targets;
  for (let i = 0; i < targets.length; i++) {
    const t = targets[i];
    if (t.alive) pushCircleOutOfCircle(p, r, t.x, t.z, t.kind.shape.radius);
  }
  const lim = arena.half - r;
  p.x = clamp(p.x, -lim, lim);
  p.z = clamp(p.z, -lim, lim);
}

// scratch (module constants, reused)
const eye = { x: 0, y: 0, z: 0 };
const dir = { x: 0, y: 0, z: 0 };
const muzzle = { x: 0, y: 0, z: 0 };

/** Arms: triggers, cooldowns, magazines, firing (after the body moved this tick) */
export function stepPlayerWeapons(sim, cmd, dt) {
  const p = sim.player;
  const rules = sim.rules;
  let aimReady = false;
  let aimX = 0, aimY = 0, aimZ = 0;
  const torsoYaw = p.legYaw + p.twist;

  for (let ai = 0; ai < p.arms.length; ai++) {
    const arm = p.arms[ai];
    const w = arm.weapon;
    arm.trigger = (ai === 0 ? cmd.fireLeft : cmd.fireRight) === true;
    if (!arm.trigger) arm.dryLatched = false;

    if (arm.reloadTimer > 0) {
      arm.reloadTimer -= dt;
      if (arm.reloadTimer <= 0) {
        arm.reloadTimer = 0;
        arm.ammo = w.magazine;
        sim.events.push(EV.RELOAD_DONE, ai);
      }
    }
    arm.cooldown -= dt;

    const blocked = p.overheated || arm.reloadTimer > 0;
    if (!arm.trigger || blocked) {
      if (arm.cooldown < 0) arm.cooldown = 0;
      if (arm.trigger && p.overheated && !arm.dryLatched) { arm.dryLatched = true; sim.events.push(EV.DRY_FIRE, ai); }
      continue;
    }

    let shots = 0;
    while (arm.cooldown <= 0 && shots < rules.sim.maxShotsPerTick && !p.overheated && arm.reloadTimer <= 0) {
      if (!aimReady) {
        // convergence point: first thing along the aim ray (both arms hit the crosshair)
        eyePosition(p.x, p.z, torsoYaw, rules.mech, eye);
        aimDirection(torsoYaw, p.pitch, dir);
        const range = rules.sim.aimRange;
        castSegment(sim, eye.x, eye.y, eye.z, eye.x + dir.x * range, eye.y + dir.y * range, eye.z + dir.z * range,
          OWNER.PLAYER, sim.scratchHit);
        const dist = Math.max(sim.scratchHit.t * range, rules.sim.aimMinDistance);
        aimX = eye.x + dir.x * dist; aimY = eye.y + dir.y * dist; aimZ = eye.z + dir.z * dist;
        aimReady = true;
      }
      const off = rules.mech.muzzles[ai];
      torsoToWorld(off.x, off.y, off.z, torsoYaw, p.pitch, muzzle);
      const mx = eye.x + muzzle.x, my = eye.y + muzzle.y, mz = eye.z + muzzle.z;
      sim.fireProjectile(mx, my, mz, aimX - mx, aimY - my, aimZ - mz, w, OWNER.PLAYER);
      sim.stats.shots++;
      sim.events.push(EV.FIRE, ai, 0, 0, mx, my, mz);
      arm.firedTick = sim.tick;
      arm.cooldown += w.fireInterval;
      shots++;
      p.heat += w.heatPerShot;
      checkHeat(sim, p);
      if (w.magazine > 0 && --arm.ammo <= 0) {
        if (w.reloadTime > 0) {
          arm.ammo = 0;
          arm.reloadTimer = w.reloadTime;
          sim.events.push(EV.RELOAD_START, ai);
        } else {
          arm.ammo = w.magazine;
        }
      }
    }
    if (arm.cooldown < -w.fireInterval) arm.cooldown = 0;   // capped by maxShotsPerTick: never bank more shots
  }
}
