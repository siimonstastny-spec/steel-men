// STEEL MEN: Crew - a mech in the simulation (block C2: the player and the AI mechs are the same entity). Legs
// (throttle, inertia, turning), torso (holds its world direction while the legs turn, max ±twistMax against the legs,
// rate-limited turning and pitch), heat, parts (damage.js) and weapon arms on mounts (weapons.js). Driven only by the
// command of the tick - from the local input (PlayerController), an AI brain (src/ai) or later the network.
//
// Command (one per mech per tick, always the same shape):
//   { throttle: -1..1 (negative = reverse, scaled to reverseSpeed), turn: -1..1 (legs only, positive = right),
//     strafe: -1..1 (side step relative to the legs, positive = right, scaled to strafeSpeed),
//     legsAlign: bool (the legs slowly turn towards the torso's world direction, legAlignRate),
//     sprint: bool, aimYaw: torso yaw target in the WORLD (rad, 0 = -Z, positive = left),
//     aimPitch: pitch target (rad, positive = up), fireLeft: bool, fireRight: bool, centerTorso: bool }
//   Trigger flags are named by MECH_SHAPE.mounts[].trigger (new mounts may add flags, e.g. for C4 weapons).
// Out-of-range or non-numeric values are clamped / zeroed (a command may come from the network).
// State keeps the torso as `twist` relative to the legs (world torso yaw = legYaw + twist).

import { angleDiff, approach, approachAngle, clamp, lerp, wrapAngle } from './math.js';
import { pushCircleOutOfCircle, pushCircleOutOfRect } from './collision.js';
import { castSegment } from './raycast.js';
import { EV } from './events.js';
import { weaponHandler } from './weapons.js';

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** A neutral command object (reuse one per source; fields are overwritten every tick) */
export const createCommand = () => ({
  throttle: 0, turn: 0, strafe: 0, legsAlign: false, sprint: false, aimYaw: 0, aimPitch: 0,
  fireLeft: false, fireRight: false, centerTorso: false,
});

/** Sets a command to neutral (no input) */
export function clearCommand(cmd) {
  cmd.throttle = 0; cmd.turn = 0; cmd.strafe = 0; cmd.legsAlign = false; cmd.sprint = false;
  cmd.aimYaw = 0; cmd.aimPitch = 0;
  cmd.fireLeft = false; cmd.fireRight = false; cmd.centerTorso = false;
}

/**
 * @param {object} spawn  world.arena.mechSpawns[i]: { def, team, x, z, yaw, ai }
 * @param {number} index  index in sim.mechs
 */
export function createMech(spawn, index) {
  const def = spawn.def;
  const arms = [];
  for (const mount of def.mounts) {
    if (!mount.weapon) continue;
    arms.push({
      index: arms.length,
      mount,
      weapon: mount.weapon,
      handler: weaponHandler(mount.weapon.type),
      alive: true,          // false once the part carrying it is destroyed
      cooldown: 0,          // seconds until the next shot may fire (may go negative within a tick of rapid fire)
      ammo: mount.weapon.magazine,
      reloadTimer: 0,       // > 0 while reloading
      trigger: false,       // trigger held this tick
      dryLatched: false,    // DRY_FIRE already reported for this pull
      firedTick: -1,        // last tick this arm fired (HUD / view)
    });
  }
  const m = {
    index,
    team: spawn.team,
    def,
    spawn,
    x: 0, z: 0, prevX: 0, prevZ: 0,
    legYaw: 0, prevLegYaw: 0,
    twist: 0, prevTwist: 0,
    pitch: 0, prevPitch: 0,
    legCos: 1, legSin: 0, torsoCos: 1, torsoSin: 0,   // cached for hit tests
    speed: 0, sprinting: false, throttle: 0, turn: 0,
    strafeSpeed: 0, strafe: 0,   // side-step velocity (m/s, + = right of the legs) and its command
    partHp: def.parts.map((p) => p.hp),
    hp: def.maxHp, maxHp: def.maxHp,
    mobility: 1,          // leg speed share (damaged legs)
    turnShare: 1,         // leg turn rate share (damaged legs)
    heat: 0, overheated: false,
    alive: true,
    deathTick: -1,
    killer: -1,
    lastHitTick: -1,
    arms,
  };
  return m;
}

function updateFrames(m) {
  m.legCos = Math.cos(m.legYaw); m.legSin = Math.sin(m.legYaw);
  const t = m.legYaw + m.twist;
  m.torsoCos = Math.cos(t); m.torsoSin = Math.sin(t);
}

export function resetMech(m) {
  const s = m.spawn;
  const def = m.def;
  m.x = m.prevX = s.x;
  m.z = m.prevZ = s.z;
  m.legYaw = m.prevLegYaw = s.yaw;
  m.twist = m.prevTwist = 0;
  m.pitch = m.prevPitch = 0;
  m.speed = 0; m.sprinting = false; m.throttle = 0; m.turn = 0;
  m.strafeSpeed = 0; m.strafe = 0;
  for (let i = 0; i < def.parts.length; i++) m.partHp[i] = def.parts[i].hp;
  m.hp = m.maxHp = def.maxHp;
  m.mobility = 1; m.turnShare = 1;
  m.heat = 0; m.overheated = false;
  m.alive = true;
  m.deathTick = -1;
  m.killer = -1;
  m.lastHitTick = -1;
  for (const a of m.arms) {
    a.alive = true;
    a.cooldown = 0; a.ammo = a.weapon.magazine; a.reloadTimer = 0;
    a.trigger = false; a.dryLatched = false; a.firedTick = -1;
  }
  updateFrames(m);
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
 * prediction (PlayerController) must use exactly this. throttle -1..1 (already clamped), sprinting = sprint && throttle > 0,
 * mobility = the mech's leg speed share (damaged legs, 0 = cannot walk).
 */
export function nextLegSpeed(speed, throttle, sprinting, m, dt, mobility = 1) {
  const target = (throttle >= 0 ? throttle * (sprinting ? m.sprintSpeed : m.walkSpeed) : throttle * m.reverseSpeed)
    * mobility;
  const speedingUp = (target > 0 && target > speed && speed >= 0) || (target < 0 && target < speed && speed <= 0);
  return approach(speed, target, (speedingUp ? m.accel : m.brake) * dt);
}

/** Leg turn rate (rad/s) at a speed: slower when fast, x turnShare (damaged legs). Pure, shared with the prediction. */
export function legTurnRate(speed, m, turnShare = 1) {
  return lerp(m.legTurnRate, m.legTurnRateAtSprint, clamp(Math.abs(speed) / m.sprintSpeed, 0, 1)) * turnShare;
}

/** Side-step velocity after one step towards strafe x strafeSpeed (same accelerate / brake as the legs). Pure. */
export function nextStrafeSpeed(speed, strafe, m, dt, mobility = 1) {
  const target = strafe * m.strafeSpeed * mobility;
  const speedingUp = (target > 0 && target > speed && speed >= 0) || (target < 0 && target < speed && speed <= 0);
  return approach(speed, target, (speedingUp ? m.accel : m.brake) * dt);
}

/**
 * Legs yaw after one step: turned by the command, then (legsAlign) towards the torso's world yaw at legAlignRate.
 * Pure, shared with the client prediction (PlayerController.predictLegs).
 */
export function nextLegYaw(legYaw, turn, legsAlign, torsoYaw, speed, m, turnShare, dt) {
  let yaw = wrapAngle(legYaw - turn * legTurnRate(speed, m, turnShare) * dt);
  if (legsAlign) yaw = approachAngle(yaw, torsoYaw, m.legAlignRate * turnShare * dt);
  return yaw;
}

/** Legs, torso and heat of one mech for one tick */
export function stepMechBody(sim, p, cmd, dt) {
  const m = p.def;
  p.prevX = p.x; p.prevZ = p.z; p.prevLegYaw = p.legYaw; p.prevTwist = p.twist; p.prevPitch = p.pitch;

  const h = sim.world.heat;
  if (!p.alive) {
    // wreck: no motion; heat still bleeds off (nothing reads it, but the state stays tidy)
    p.speed = 0; p.sprinting = false; p.throttle = 0; p.turn = 0; p.strafeSpeed = 0; p.strafe = 0;
    p.heat = Math.max(0, p.heat - h.dissipationPerSec * dt);
    return;
  }

  const throttle = clamp(num(cmd.throttle), -1, 1);
  const turn = clamp(num(cmd.turn), -1, 1);
  const strafe = clamp(num(cmd.strafe), -1, 1);
  p.throttle = throttle;
  p.turn = turn;
  p.strafe = strafe;
  p.sprinting = cmd.sprint === true && throttle > 0 && p.mobility > 0;

  // legs: speed towards the throttle target (accelerate / brake), turning slower at speed and with damaged legs;
  // optional alignment towards the torso (held in the world, so aligning the legs does not move the view)
  p.speed = nextLegSpeed(p.speed, throttle, p.sprinting, m, dt, p.mobility);
  p.strafeSpeed = nextStrafeSpeed(p.strafeSpeed, strafe, m, dt, p.mobility);
  p.legYaw = nextLegYaw(p.legYaw, turn, cmd.legsAlign === true, p.legYaw + p.twist, p.speed, m, p.turnShare, dt);
  const s = Math.sin(p.legYaw), c = Math.cos(p.legYaw);
  p.x += (-s * p.speed + c * p.strafeSpeed) * dt;   // forward = (-sin, -cos), right = (cos, -sin)
  p.z += (-c * p.speed - s * p.strafeSpeed) * dt;
  collideBody(sim, p);

  // torso: keeps its world direction while the legs turn under it (free counter-rotation), dragged along at the
  // ±twistMax limit; then turns towards the command's world aim at a limited rate
  const held = clamp(p.twist - angleDiff(p.prevLegYaw, p.legYaw), -m.twistMax, m.twistMax);
  const twistTarget = cmd.centerTorso === true ? 0
    : clamp(angleDiff(p.legYaw, num(cmd.aimYaw)), -m.twistMax, m.twistMax);
  p.twist = approach(held, twistTarget, m.twistRate * dt);
  p.pitch = approach(p.pitch, clamp(num(cmd.aimPitch), -m.pitchDown, m.pitchUp), m.pitchRate * dt);
  updateFrames(p);

  // heat: dissipation, sprint load, overheat / recovery
  p.heat -= h.dissipationPerSec * dt;
  if (p.sprinting && p.speed > m.walkSpeed * p.mobility) p.heat += m.sprintHeatPerSec * dt;
  if (p.heat < 0) p.heat = 0;
  checkHeat(sim, p);
}

function checkHeat(sim, p) {
  const h = sim.world.heat;
  if (p.heat >= h.max) {
    p.heat = h.max;
    if (!p.overheated) { p.overheated = true; sim.events.push(EV.OVERHEAT, 0, p.index); }
  } else if (p.overheated && p.heat < h.recoverBelow) {
    p.overheated = false;
    sim.events.push(EV.HEAT_RECOVERED, 0, p.index);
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
  // other mechs and wrecks (only this mech moves; the order is fixed, so it stays deterministic)
  const mechs = sim.mechs;
  for (let i = 0; i < mechs.length; i++) {
    const o = mechs[i];
    if (o !== p) pushCircleOutOfCircle(p, r, o.x, o.z, r);
  }
  const lim = arena.half - r;
  p.x = clamp(p.x, -lim, lim);
  p.z = clamp(p.z, -lim, lim);
}

// scratch (module constants, reused)
const eye = { x: 0, y: 0, z: 0 };
const dir = { x: 0, y: 0, z: 0 };
const muzzle = { x: 0, y: 0, z: 0 };

/** Arms of one mech: triggers, cooldowns, magazines, firing (after all bodies moved this tick) */
export function stepMechWeapons(sim, p, cmd, dt) {
  if (!p.alive) return;
  const rules = sim.rules;
  let aimReady = false;
  let aimX = 0, aimY = 0, aimZ = 0;
  const torsoYaw = p.legYaw + p.twist;
  const isPlayer = p === sim.player;

  for (let ai = 0; ai < p.arms.length; ai++) {
    const arm = p.arms[ai];
    const w = arm.weapon;
    if (arm.alive && p.partHp[arm.mount.part] <= 0) arm.alive = false;   // the part carrying it was shot off
    arm.trigger = arm.alive && cmd[arm.mount.trigger] === true;
    if (!arm.alive) { arm.reloadTimer = 0; continue; }
    if (!arm.trigger) arm.dryLatched = false;

    if (arm.reloadTimer > 0) {
      arm.reloadTimer -= dt;
      if (arm.reloadTimer <= 0) {
        arm.reloadTimer = 0;
        arm.ammo = w.magazine;
        sim.events.push(EV.RELOAD_DONE, ai, p.index);
      }
    }
    if (arm.handler.step && arm.handler.step(sim, p, arm, arm.trigger, dt)) continue;
    arm.cooldown -= dt;

    const blocked = p.overheated || arm.reloadTimer > 0;
    if (!arm.trigger || blocked) {
      if (arm.cooldown < 0) arm.cooldown = 0;
      if (arm.trigger && p.overheated && !arm.dryLatched) {
        arm.dryLatched = true;
        sim.events.push(EV.DRY_FIRE, ai, p.index);
      }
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
          p.team, sim.scratchHit);
        const dist = Math.max(sim.scratchHit.t * range, rules.sim.aimMinDistance);
        aimX = eye.x + dir.x * dist; aimY = eye.y + dir.y * dist; aimZ = eye.z + dir.z * dist;
        aimReady = true;
      }
      const off = arm.mount.muzzle;
      torsoToWorld(off.x, off.y, off.z, torsoYaw, p.pitch, muzzle);
      const mx = eye.x + muzzle.x, my = eye.y + muzzle.y, mz = eye.z + muzzle.z;
      arm.handler.fire(sim, p, arm, mx, my, mz, aimX, aimY, aimZ);
      if (isPlayer) sim.stats.shots++;
      sim.events.push(EV.FIRE, ai, p.index, 0, mx, my, mz);
      arm.firedTick = sim.tick;
      arm.cooldown += w.fireInterval;
      shots++;
      p.heat += w.heatPerShot;
      checkHeat(sim, p);
      if (w.magazine > 0 && --arm.ammo <= 0) {
        if (w.reloadTime > 0) {
          arm.ammo = 0;
          arm.reloadTimer = w.reloadTime;
          sim.events.push(EV.RELOAD_START, ai, p.index);
        } else {
          arm.ammo = w.magazine;
        }
      }
    }
    if (arm.cooldown < -w.fireInterval) arm.cooldown = 0;   // capped by maxShotsPerTick: never bank more shots
  }
}

