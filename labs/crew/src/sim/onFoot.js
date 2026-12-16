// STEEL MEN: Crew - the player on foot (block C94, campaign K5): a pedestrian instead of the player's mech (prologue P1,
// the run to the escape boat in R5). Pure simulation: deterministic (no rng needed), no allocation per tick, no three.js /
// DOM / input devices. Exists only in a campaign mission (sim.campaign); every other mode has sim.onFoot === null and
// nothing here runs. Called by ArenaSim / campaign.js:
//   createOnFoot(sim)            once (createCampaign): state below, rules = plan.rules.onFoot (balance.modes.campaign.onFoot)
//   resetOnFoot(sim)             round start (resetCampaign): on foot from the start when the mission has the condition
//                                onFoot (the player's mech then waits offstage: hidden, no collision, no target)
//   stepOnFoot(sim, cmd, dt)     end of every tick while active: blasts of this tick (shake / stagger), then the walk
//   hashOnFoot(sim, add)         state hash part
//   startOnFoot / stopOnFoot     switching (onFootScript.js: the script actions exitMech / board)
//   playerX(sim) / playerZ(sim)  where the player is (the pedestrian while on foot, else mech 0): objectives, triggers, HUD
//   playerDown(sim)              the player is out (a pedestrian never is: the prologue cannot be lost)
//
// The pedestrian has no weapons and no HP: the AI never sees it (it is no mech), shots never hit it (raycasts know only
// mechs / targets / monsters / the world). A blast near it (a missile / slot weapon explosion, a mech destroyed, a script
// blast - the tick's events) only shakes it: stagger s of slowed walking (rules.staggerSpeedShare), plus a jolt for the
// view (camera shake). Decision C94: no HP and no death on foot (the prologue is "only movement", OUTLINE kap. 2).
//
// Command (the player's mech command, same object; mech.js createCommand): throttle -1..1 (forward +), strafe -1..1
// (right +), sprint (run), aimYaw = look yaw in the WORLD (rad, 0 = -Z, + = left), aimPitch = look pitch (+ = up). The
// look turns at once (a person, no torso rate); the body walks relative to the look yaw.
//
// sim.onFoot = {
//   active, x, z, prevX, prevZ, yaw, pitch, vx, vz (m/s, world), speed (m/s), running,
//   stagger (s left), jolt (0..1 strength of the last blast), joltTick (tick of it, -1 none) - the view's shake
//   idle   the parked mech's command while its pilot is out (holds its torso, never fires)
//   rules  cleaned rules (onFootRules)
// }

import { EV } from './events.js';
import { createCommand, clearCommand } from './mech.js';
import { pushCircleOutOfCircle } from './collision.js';
import { pushOutOfObstacles } from './obstacleGrid.js';   // [C138 QA] obstacles through the grid
import { clamp, wrapAngle } from './math.js';
import { clampToIsland } from './barriers.js';   // [C110]

const EPS = 1e-9;
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);   // a command may come from anywhere

/** Cleaned on-foot rules of balance.modes.campaign.onFoot (defaults when a number is missing / bad) */
export function onFootRules(m) {
  const num = (v, d, lo = 0, hi = Infinity) => (Number.isFinite(v) && v >= lo && v <= hi ? v : d);
  return {
    walkSpeed: num(m?.walkSpeed, 3.2, 0.1, 20),           // m/s forward
    runSpeed: num(m?.runSpeed, 5.6, 0.1, 30),             // m/s forward with sprint
    strafeShare: num(m?.strafeShare, 0.8, 0, 1),          // side steps x the speed
    backShare: num(m?.backShare, 0.6, 0, 1),              // walking backwards x the speed
    accel: num(m?.accel, 16, 0.1, 200),                   // m/s² towards the wanted velocity (start / stop / turn)
    radius: num(m?.radius, 0.4, 0.05, 3),                 // collision circle (m)
    maxPitchDeg: num(m?.maxPitchDeg, 80, 0, 89),          // look up / down limit
    blastRadius: num(m?.blastRadius, 18, 0, 200),         // explosions this close shake (linear falloff to 0 at the edge)
    wreckRadius: num(m?.wreckRadius, 26, 0, 200),         // a mech destroyed this close shakes (it falls, it burns)
    staggerSeconds: num(m?.staggerSeconds, 1.2, 0, 10),   // stagger of a blast at strength 1
    staggerSpeedShare: num(m?.staggerSpeedShare, 0.45, 0, 1),   // speed x this while staggered
    exitGap: num(m?.exitGap, 1.2, 0, 20),                 // exitMech: m between the mech's circle and the pedestrian's
  };
}

/** Sets up sim.onFoot (createCampaign; the plan carries the rules) */
export function createOnFoot(sim) {
  const rules = sim.campaign?.plan?.rules?.onFoot ?? onFootRules(null);
  sim.onFoot = {
    active: false, x: 0, z: 0, prevX: 0, prevZ: 0, yaw: 0, pitch: 0, vx: 0, vz: 0, speed: 0, running: false,
    stagger: 0, jolt: 0, joltTick: -1,
    idle: createCommand(),
    rules,
    maxPitch: rules.maxPitchDeg * Math.PI / 180,
  };
}

/** Round start: on foot from the start (condition onFoot) at the script's player point, else in the mech */
export function resetOnFoot(sim) {
  const f = sim.onFoot;
  f.active = false;
  f.vx = 0; f.vz = 0; f.speed = 0; f.running = false;
  f.stagger = 0; f.jolt = 0; f.joltTick = -1;
  clearCommand(f.idle);
  const plan = sim.campaign.plan;
  if (!plan.conditions.onFoot) return;
  const p = sim.player;
  const pt = plan.player;
  const x = pt ? pt.x : p.x, z = pt ? pt.z : p.z;
  const yaw = pt ? pt.yawDeg * Math.PI / 180 : p.legYaw;
  // the mech is not in the mission yet (a board action may bring it in): hidden, no collision, no target
  p.offstage = true;
  p.alive = false;
  p.deathTick = -1;
  p.speed = 0;
  startOnFoot(sim, x, z, yaw);
}

/** The player is on foot from now on at (x, z), looking along yaw (level) */
export function startOnFoot(sim, x, z, yaw) {
  const f = sim.onFoot;
  f.active = true;
  f.x = x; f.z = z; f.prevX = x; f.prevZ = z;
  f.yaw = wrapAngle(yaw); f.pitch = 0;
  f.vx = 0; f.vz = 0; f.speed = 0; f.running = false;
  collideFoot(sim, f);
  f.prevX = f.x; f.prevZ = f.z;
}

/** The player is back in a mech (board): the pedestrian is gone */
export function stopOnFoot(sim) {
  const f = sim.onFoot;
  f.active = false;
  f.vx = 0; f.vz = 0; f.speed = 0; f.running = false; f.stagger = 0;
}

/** Is the player on foot now (false outside the campaign) */
export const onFootActive = (sim) => sim.onFoot?.active === true;

/** Where the player is: the pedestrian while on foot, else mech 0 */
export const playerX = (sim) => (sim.onFoot?.active ? sim.onFoot.x : sim.player.x);
export const playerZ = (sim) => (sim.onFoot?.active ? sim.onFoot.z : sim.player.z);

/** The player is out of the mission: never on foot (no HP), else mech 0 destroyed */
export const playerDown = (sim) => !sim.onFoot?.active && !sim.player.alive;

/** Pushes the pedestrian out of the obstacles, standing targets, mechs and ground vehicles in the match; keeps it inside the arena */
function collideFoot(sim, f) {
  const r = f.rules.radius;
  const arena = sim.world.arena;
  pushOutOfObstacles(arena, f, r, sim.rules.sim.gridCollideMargin);   // [C138 QA] grid; = the loop over obstacles
  const targets = sim.targets;
  for (let i = 0; i < targets.length; i++) {
    const t = targets[i];
    if (t.alive) pushCircleOutOfCircle(f, r, t.x, t.z, t.kind.shape.radius);
  }
  // mechs and wrecks (a mech never yields to a pedestrian: only the pedestrian moves; fixed order)
  const mr = sim.rules.mech.radius;
  const mechs = sim.mechs;
  for (let i = 0; i < mechs.length; i++) {
    const o = mechs[i];
    if (o.offstage || o.arriving > 0) continue;
    pushCircleOutOfCircle(f, r, o.x, o.z, mr);
  }
  // [C94 review 4.2] living ground vehicles (C95; R5 has one): the pedestrian never walks through a tank / truck
  const vl = sim.vehicles?.list;
  if (vl) {
    for (let i = 0; i < vl.length; i++) {
      const v = vl[i];
      if (v.alive && !v.air && !v.offstage) pushCircleOutOfCircle(f, r, v.x, v.z, v.def.radius);
    }
  }
  const lim = arena.half - r;
  f.x = clamp(f.x, -lim, lim);
  f.z = clamp(f.z, -lim, lim);
  clampToIsland(arena, f, r);   // [C110] a round island (C106): never into the deep water; no-op without water
}

/** A blast at (x, z) within `radius` shakes the pedestrian: strength 1 at the centre .. 0 at the edge */
function feelBlast(sim, f, x, z, radius) {
  if (!(radius > 0)) return;
  const dx = x - f.x, dz = z - f.z;
  const d2 = dx * dx + dz * dz;
  if (d2 >= radius * radius) return;
  const k = 1 - Math.sqrt(d2) / radius;
  const st = f.rules.staggerSeconds * k;
  if (st > f.stagger) f.stagger = st;
  if (f.joltTick !== sim.tick || k > f.jolt) { f.jolt = k; f.joltTick = sim.tick; }
}

/** One tick on foot (ArenaSim.step after the campaign's step): this tick's blasts, then the walk and the collisions */
export function stepOnFoot(sim, cmd, dt) {
  const f = sim.onFoot;
  if (!f?.active) return;
  const R = f.rules;
  // blasts of this tick (events are cleared at the start of every tick; only reads)
  const ev = sim.events;
  for (let i = 0; i < ev.count; i++) {
    const e = ev.list[i];
    if (e.type === EV.MISSILE_HIT) feelBlast(sim, f, e.x, e.z, R.blastRadius);
    else if (e.type === EV.MECH_DESTROYED) feelBlast(sim, f, e.x, e.z, R.wreckRadius);
  }
  if (f.stagger > 0) { f.stagger -= dt; if (f.stagger < EPS) f.stagger = 0; }

  f.prevX = f.x; f.prevZ = f.z;
  const decided = sim.result !== 0;   // RESULT.NONE (match.js; not imported: no cycle through ArenaSim)
  // look (a decided mission keeps the last look: the outro takes over)
  if (!decided) {
    f.yaw = wrapAngle(num(cmd?.aimYaw));
    f.pitch = clamp(num(cmd?.aimPitch), -f.maxPitch, f.maxPitch);
  }
  let fwd = decided ? 0 : clamp(num(cmd?.throttle), -1, 1);
  let side = decided ? 0 : clamp(num(cmd?.strafe), -1, 1);
  const len = Math.sqrt(fwd * fwd + side * side);
  if (len > 1) { fwd /= len; side /= len; }   // diagonals are not faster
  f.running = !decided && cmd?.sprint === true && fwd > 0;
  let top = f.running ? R.runSpeed : R.walkSpeed;
  if (f.stagger > 0) top *= R.staggerSpeedShare;
  if (fwd < 0) fwd *= R.backShare;
  side *= R.strafeShare;
  // wanted velocity in the world: forward = (-sin yaw, -cos yaw), right = (cos yaw, -sin yaw)
  const s = Math.sin(f.yaw), c = Math.cos(f.yaw);
  const wx = (-s * fwd + c * side) * top;
  const wz = (-c * fwd - s * side) * top;
  // accelerate towards it (one step length for the whole vector: no faster turning on one axis)
  const dvx = wx - f.vx, dvz = wz - f.vz;
  const dv = Math.sqrt(dvx * dvx + dvz * dvz);
  const step = R.accel * dt;
  if (dv <= step || dv < EPS) { f.vx = wx; f.vz = wz; } else { f.vx += (dvx / dv) * step; f.vz += (dvz / dv) * step; }
  f.x += f.vx * dt;
  f.z += f.vz * dt;
  collideFoot(sim, f);
  // the real velocity after the collisions (walking into a wall: no speed kept)
  if (dt > 0) { f.vx = (f.x - f.prevX) / dt; f.vz = (f.z - f.prevZ) / dt; }
  f.speed = Math.sqrt(f.vx * f.vx + f.vz * f.vz);
}

/** Adds the state to a state hash (ArenaSim.stateHash's add); nothing outside the campaign */
export function hashOnFoot(sim, add) {
  const f = sim.onFoot;
  if (!f?.active) return;
  add(1);
  add(f.x); add(f.z); add(f.yaw); add(f.pitch); add(f.vx); add(f.vz); add(f.stagger); add(f.jolt); add(f.joltTick);
}
