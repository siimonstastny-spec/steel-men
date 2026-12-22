// Steel Men – unit collisions, path following and "give up when blocked" for move orders
import * as THREE from 'three';
import { MOVEMENT, PATHFINDING, VEHICLE, MAPS, JUMP_JET, FORMATION, TERRAIN_COST, C7_CORNER, NM2 } from '../config.js';
import { harpoonSlow } from './Nm2Abilities.js'; // [NM2] a unit held by a harpoon is slowed
import { clampToArea, confineUnits } from './PreBuild.js';
import { collisionReach } from './Pathfinding.js';
import { updateGroupOnce, noteLeaderPath, memberSpeedCap, leaderHeld } from './Formation.js';
import { terrainClassOf, unitTerrainFactor } from './TerrainTypes.js';

const DEG = Math.PI / 180;
const MOVED = new Set();     // scratch of resolveCollisions (cleared at the start and the end of each call)

// [PERF1] Spatial hash of resolveCollisions (recycled; typed arrays grow by doubling, never shrink).
// Cell = MOVEMENT.collisionCellFactor × the largest unit radius of the call, so every touching pair lies in neighbouring
// cells even after the pushes earlier in the same call. Buckets: head per hash slot, next per unit (linked lists).
const COLL_HASH_SIZE = 4096;             // hash slots (power of two, masked)
const COLL_HASH_X = 73856093;            // spatial hash primes (Teschner et al.) – not tuning values
const COLL_HASH_Z = 19349663;
const COLL = {
  head: new Int32Array(COLL_HASH_SIZE),
  next: new Int32Array(64),
  cx: new Int32Array(64),
  cz: new Int32Array(64),
  cand: new Int32Array(64),
  cell: 1,
};

function collHash(cx, cz) { return (Math.imul(cx, COLL_HASH_X) ^ Math.imul(cz, COLL_HASH_Z)) & (COLL_HASH_SIZE - 1); }

function buildCollisionGrid(units) {
  const n = units.length;
  if (COLL.next.length < n) {
    let cap = COLL.next.length;
    while (cap < n) cap *= 2;
    COLL.next = new Int32Array(cap); COLL.cx = new Int32Array(cap); COLL.cz = new Int32Array(cap); COLL.cand = new Int32Array(cap);
  }
  let maxR = 0;
  for (let i = 0; i < n; i++) maxR = Math.max(maxR, units[i].radius ?? 0);
  const cell = Math.max(MOVEMENT.collisionMinCell, maxR * MOVEMENT.collisionCellFactor);
  COLL.cell = cell;
  COLL.head.fill(-1);
  // Inserted from the last unit to the first: every bucket list is then in ascending index order
  for (let i = n - 1; i >= 0; i--) {
    const p = units[i].position;
    const cx = Math.floor(p.x / cell), cz = Math.floor(p.z / cell);
    COLL.cx[i] = cx; COLL.cz[i] = cz;
    const h = collHash(cx, cz);
    COLL.next[i] = COLL.head[h];
    COLL.head[h] = i;
  }
  return COLL;
}

// Indices j > i of the units in the 3×3 cells around unit i into COLL.cand, ascending; returns their count
function collisionPartners(i, g) {
  const cand = g.cand;
  let count = 0;
  const ci = g.cx[i], cj = g.cz[i];
  for (let dz = -1; dz <= 1; dz++) {
    for (let dx = -1; dx <= 1; dx++) {
      const x = ci + dx, z = cj + dz;
      for (let j = g.head[collHash(x, z)]; j >= 0; j = g.next[j]) {
        if (j <= i || g.cx[j] !== x || g.cz[j] !== z) continue; // (another cell in the same slot)
        // insertion into the sorted list (short lists)
        let k = count++;
        while (k > 0 && cand[k - 1] > j) { cand[k] = cand[k - 1]; k--; }
        cand[k] = j;
      }
    }
  }
  return count;
}
const IGNORE = [];           // scratch of followPath: [unit, ...ignore], read by findPath / shapesFor at once
const FIND_OPTS = {          // scratch options of followPath's findPath call (findPath only destructures them)
  radius: 0, ignore: IGNORE, crossRift: false, flyRange: 0, flyPenalty: 0, hopRange: 0, hopPenalty: 0, body: null,
  terrainClass: null, // [A14-terrain] chassis class of the unit (weighted A*)
  reach: null,        // [pathfinding-v2] order.reach: stand spot by path length (Pathfinding.findPath opts.reach)
};

/**
 * Pushes overlapping units apart (circles of unit.radius on the ground plane).
 * Heavier units move less: each unit takes the share of the overlap given by the other unit's mass.
 * @param {Array} units  mechs and crews currently in the world
 */
export function resolveCollisions(units, world) {
  const moved = MOVED;
  moved.clear();
  const grid = buildCollisionGrid(units); // [PERF1] only pairs in neighbouring cells (was every pair: O(n²))
  const cand = COLL.cand;
  for (let i = 0; i < units.length; i++) {
    const a = units[i];
    if (a.inFlight) continue; // [R2] jet flight – nobody collides with it until it lands
    // [PERF1] partners j > i from the 3×3 cells around a, ascending = the same pair order as the old full loop
    const count = collisionPartners(i, grid);
    for (let k = 0; k < count; k++) {
      const b = units[cand[k]];
      if (b.inFlight) continue;
      if (Boolean(a.airborne) !== Boolean(b.airborne)) continue; // [N7] aircraft collide only with aircraft
      let dx = b.position.x - a.position.x;
      let dz = b.position.z - a.position.z;
      const minDist = contactDistance(a, b); // [W7] mech shoulders vs mechs / tall units, legs vs the rest
      const d2 = dx * dx + dz * dz;
      if (d2 >= minDist * minDist) continue; // [PERF1] squared test first (no square root for distant pairs)
      let dist = Math.sqrt(d2);
      if (dist < MOVEMENT.overlapEpsilon) { // exactly on top of each other – pick a random direction
        const angle = world.rng.angle(); // seeded (lockstep determinism)
        dx = Math.cos(angle); dz = Math.sin(angle); dist = 1;
      }
      const overlap = (minDist - dist) * MOVEMENT.collisionStiffness;
      const fixedA = isStatic(a);
      const fixedB = isStatic(b);
      if (fixedA && fixedB) continue;
      // Static obstacles do not move at all; otherwise the lighter unit gives way more
      const shareA = fixedA ? 0 : fixedB ? 1 : collisionMass(b) / (collisionMass(a) + collisionMass(b));
      const nx = dx / dist;
      const nz = dz / dist;
      a.position.x -= nx * overlap * shareA;
      a.position.z -= nz * overlap * shareA;
      b.position.x += nx * overlap * (1 - shareA);
      b.position.z += nz * overlap * (1 - shareA);
      moved.add(a).add(b);
    }
  }
  for (const u of confineUnits(world, units)) moved.add(u); // [N8] pre-build phase: nobody leaves the start square
  for (const u of moved) {
    if (u.airborne) u.snapToGround(); // [N7] keeps its altitude over the new spot
    else if (!u.hopping) u.position.y = world.heightAt(u.position.x, u.position.z); // [R2] a hop keeps its arc height
  }
  moved.clear();
}

// [N7] Straight-line "path" of an aircraft (no pathfinding, flies over everything); one object reused – callers read
// it at once and never keep it
const AIR_PATH = { point: new THREE.Vector3(), remaining: 0, final: true, fly: false, hop: false };
// Result of followPath for ground units: one object reused, read at once by the caller and never kept
const GROUND_PATH = { point: null, remaining: 0, final: true, fly: false, hop: false };

function airPath(unit, goal) {
  AIR_PATH.point.set(goal.x, unit.position.y, goal.z);
  AIR_PATH.remaining = Math.hypot(goal.x - unit.position.x, goal.z - unit.position.z);
  return AIR_PATH;
}

/**
 * [W7] Centre distance at which two units touch: each one with the circle that reaches the other
 * (Pathfinding.collisionReach – a mech's shoulder circle against mechs and units as tall as its shoulders, its foot
 * circle against lower ones; other units have one circle).
 */
export function contactDistance(a, b) {
  return collisionReach(a, Boolean(b.isMech), b.bodyHeight ?? 0) + collisionReach(b, Boolean(a.isMech), a.bodyHeight ?? 0);
}

/** Powered-down mechs (no crew) behave like obstacles – nobody can shove them away (buildings later too) */
export function isStatic(unit) {
  return unit.isMech && !unit.crew && !unit.destroyed && !unit.inside; // a mech in an assembly bay is not on the map
}

// A unit standing still (fighting, holding a spot) counts as heavier, so walking units give way to it
// instead of shoving it – otherwise attackers crowding a target push it (and each other) around
function collisionMass(unit) {
  const mass = unit.isMech ? (unit.stats?.mass ?? MOVEMENT.defaultMechMass)
    : unit.isVehicle ? VEHICLE.collisionMass : MOVEMENT.crewMass;
  return unit.speed > 0 ? mass : mass * MOVEMENT.standingMassFactor;
}

/** [MAPS] Hover / air units may cross terrain rifts (stats mobility.movementType in MAPS.ascii.riftMovementTypes) */
export function canCrossRift(unit) {
  return MAPS.ascii.riftMovementTypes.includes(unit.stats?.mobility?.movementType);
}

// [unit, ...ignore] in the recycled IGNORE array (valid until the next call; callers use it at once)
function ignoreList(unit, ignore) {
  IGNORE.length = 0;
  IGNORE.push(unit);
  for (let i = 0; i < ignore.length; i++) IGNORE.push(ignore[i]);
  return IGNORE;
}

/**
 * Steers a unit along a planned path to a goal (world.nav, see Pathfinding.js).
 * The plan is stored on the order (order.nav) and refreshed when obstacles change, or – for a moving
 * goal (a unit's position) – at most every PATHFINDING.repathInterval when it moved far enough.
 * @param {object} unit    mech or crew (position, radius, world)
 * @param {object} order   the unit's current order (plan is cached on it)
 * @param {THREE.Vector3} goal  target point; pass a live position (e.g. target.position) for moving goals
 * @param {Array} ignore   owners not counted as obstacles (the attack / board target)
 * @param {number} dt
 * @returns {{ point: THREE.Vector3, remaining: number, final: boolean, fly: boolean, hop: boolean }}
 *   point = where to head now; remaining = path length left to the (reachable) goal;
 *   final = point is the goal itself (brake / arrive there);
 *   fly = [R2] the leg to `point` crosses an obstacle in a jet flight (unit.flightAbility, see Pathfinding.js);
 *   hop = [R2] the leg to `point` hops over a rift (unit.hopAbility)
 *   The returned object is reused – read it at once, never keep it.
 */
export function followPath(unit, order, goal, ignore, dt) {
  terrainSpeed(unit, dt);
  // [A7b] marching formation (Formation.js): the leader plans the one path, members walk to their live spots
  const fm = order.formation;
  let group = null;
  if (fm) {
    group = fm.group;
    if (group && !group.done) updateGroupOnce(group, unit.world, dt);
    if (!group || group.done) group = null;
    // [UPR2] loose = a member that did not get on towards its spot (Formation.updateLoose)
    const mode = !group ? 'off' : fm === group.leader ? 'leader' : fm.loose ? 'loose' : fm.regroup ? 'regroup' : 'slot';
    if (fm.mode !== mode) { fm.mode = mode; order.nav = null; order.best = undefined; } // the old plan led elsewhere
    if (mode === 'slot') return slotPath(unit, order, fm, dt);
    if (mode === 'loose' && fm.looseHold) return looseHoldPath(unit, order, fm);
    if (mode === 'regroup' || mode === 'loose') goal = fm.target; // own path to the live spot (planned below like any moving goal)
  }
  // Formation speed limit (order.maxSpeed, set by unitCommands for shaped formations; [A7b] the leader's limit while
  // marching, none for a regrouping / loose member): the unit's own code accelerates by acceleration × dt right after this
  // call, so clamp one step below the limit to end exactly on it
  const cap = !group ? order.maxSpeed : fm.mode === 'leader' ? group.leaderCap : undefined;
  if (cap !== undefined && cap !== Infinity) clampSpeed(unit, cap, dt);
  // no give-up while waiting / regrouping / walking loose
  if (group && (fm.mode === 'regroup' || fm.mode === 'loose' || leaderHeld(group))) order.best = undefined;
  const path = groundPath(unit, order, goal, ignore, dt);
  if (group) {
    if (fm.mode === 'leader') {
      noteLeaderPath(group, unit, path.point, path.remaining);
      if (group.leaderCap <= 0) holdStill(unit, path); // gathering / fight: stand exactly (no creeping by acceleration)
    } else { // regroup / loose: the march is not over before the leader's path is
      path.remaining = Math.max(FORMATION.minRemaining, path.remaining + group.leaderRemaining);
      path.final = false;
    }
  }
  return path;
}

// [A14-terrain] Speed limit of a ground unit on its terrain cell: moveSpeed × factor of the type under it for its chassis
// class (TerrainTypes). Applied to every unit on its own, before (and together with) the formation limits, which stay
// based on moveSpeed – the marching group's lag handling (Formation.js) keeps a slowed member in. A cell impassable
// for the class (factor 0, e.g. after the data changed) is left at TERRAIN_COST.escapeFactor. Aircraft and hops: none.
function terrainSpeed(unit, dt) {
  if (unit.airborne || unit.hopping) return;
  const own = unit.stats?.mobility?.moveSpeed;
  if (!(own > 0)) return;
  let f = unitTerrainFactor(unit) * (unit.world?.scenario?.k10vortex?.speedMulAt(unit) ?? 1); // [K10] VORTEX
  if (f <= 0) f = TERRAIN_COST.escapeFactor;
  if (unit.harpoonHeldTick !== undefined) f *= harpoonSlow(unit); // [NM2] free unit: factor 1
  if (f < 1) clampSpeed(unit, own * f, dt);
}

function clampSpeed(unit, cap, dt) {
  const limit = Math.max(0, cap - (unit.stats?.mobility?.acceleration ?? 0) * dt);
  if (unit.speed > limit) unit.speed = limit;
}

// [A7b] A member in formation walks straight at its live spot (Formation.js checks the line and switches to regroup
// when it is blocked); it never reports less than FORMATION.minRemaining left (no early arrival, no give-up)
function slotPath(unit, order, fm, dt) {
  const cap = memberSpeedCap(fm);
  clampSpeed(unit, cap, dt);
  order.best = undefined;
  const t = fm.target;
  const dist = Math.hypot(t.x - unit.position.x, t.z - unit.position.z);
  GROUND_PATH.point = t;
  GROUND_PATH.remaining = Math.max(FORMATION.minRemaining, dist + fm.group.leaderRemaining);
  GROUND_PATH.final = true; // step at most to the spot (no overshoot)
  GROUND_PATH.fly = false;
  GROUND_PATH.hop = false;
  if (cap <= 0) holdStill(unit, GROUND_PATH); // ahead of its spot / holding in a fight
  return GROUND_PATH;
}

// [UPR2] A loose member stuck close to the group stands (no pushing) until the leader walks away (Formation.updateLoose);
// never an early arrival or a give-up. Its plan is kept for when it walks on.
function looseHoldPath(unit, order, fm) {
  order.best = undefined;
  GROUND_PATH.point = unit.position;
  GROUND_PATH.remaining = Math.max(FORMATION.minRemaining, fm.dist + fm.group.leaderRemaining);
  GROUND_PATH.fly = false;
  GROUND_PATH.hop = false;
  holdStill(unit, GROUND_PATH);
  return GROUND_PATH;
}

// [A7b] Speed limit 0: the unit stands. Its own code accelerates by acceleration × dt after followPath, so the point is
// its own position (leg < MOVEMENT.overlapEpsilon → the unit returns before accelerating); remaining stays as it was
function holdStill(unit, path) {
  unit.speed = 0;
  path.point = unit.position;
  path.final = true;
}

function groundPath(unit, order, goal, ignore, dt) {
  if (unit.airborne) return airPath(unit, goal); // [N7] aircraft fly straight
  const nav = unit.world.nav;
  const cls = terrainClassOf(unit.stats); // [A14-terrain] chassis class (cost grid of the weighted A*)
  // [N8] pre-build phase: a goal outside the unit's start square becomes the nearest point inside it (the copy lives
  // on the order, so a live goal is never changed); outside the phase nothing happens
  const inside = clampToArea(unit.world, unit, goal, order.prebuildGoal ??= new THREE.Vector3());
  if (inside && (inside.x !== goal.x || inside.z !== goal.z)) goal = inside;
  let plan = order.nav;
  const goalMoved = plan ? Math.hypot(goal.x - plan.planned.x, goal.z - plan.planned.z) : Infinity;
  if (plan) plan.timer -= dt;
  let replan = !plan || (plan.timer <= 0 && goalMoved >= PATHFINDING.repathMoveThreshold);
  // [PERF1] only outdated by an obstacle change: within the tick's re-plan budget (NavGrid.takeReplan), else the old path
  if (!replan && plan.version !== nav.version) {
    replan = nav.takeReplan(plan.staleTicks ?? 0);
    if (!replan) plan.staleTicks = (plan.staleTicks ?? 0) + 1;
  }
  if (replan) {
    const opts = FIND_OPTS;
    opts.radius = unit.radius; opts.ignore = ignoreList(unit, ignore); opts.crossRift = canCrossRift(unit);
    // [R2] null / undefined ability = cannot fly / hop
    opts.flyRange = unit.flightAbility?.range ?? 0;
    opts.flyPenalty = unit.flightAbility?.type === 'blink' ? NM2.blink.pathPenalty : JUMP_JET.flight.pathPenalty; // [NM2] blink legs
    opts.hopRange = unit.hopAbility?.range ?? 0; opts.hopPenalty = JUMP_JET.hop.pathPenalty;
    opts.body = unit; // [W7] obstacles inflated by the unit's circle that touches them (mech: shoulders / legs)
    opts.terrainClass = cls; // [A14-terrain]
    opts.reach = order.reach ?? null; // [pathfinding-v2] set by builders / repairers (Vehicle.js)
    const res = nav.findPath(unit.position, goal, opts);
    opts.body = null; // (do not keep the unit alive)
    opts.reach = null;
    IGNORE.length = 0; // (nor the unit and its targets in the recycled ignore list)
    plan = order.nav = {
      waypoints: res.waypoints,
      goalFly: res.goalFly, // [R2] the last leg (to the goal) is a flight / a hop
      goalHop: res.goalHop,
      // Goal reachable as asked -> follow the live goal (moving targets); otherwise the free spot found
      goal: Math.hypot(res.goal.x - goal.x, res.goal.z - goal.z) < PATHFINDING.goalTolerance ? null : res.goal,
      planned: { x: goal.x, z: goal.z },
      version: nav.version,
      staleTicks: 0, // [PERF1] ticks this plan waited for the re-plan budget after a version bump
      timer: PATHFINDING.repathInterval,
    };
    order.best = undefined; // path length may jump after re-planning – restart the progress check
  }

  const end = plan.goal ?? goal;
  const wp = plan.waypoints;
  // Drop reached waypoints, and skip ahead when the next one is already in plain sight
  // ([A14-terrain] and the straight leg is not dearer over the terrain than the planned one: no cutting through mud)
  // ([C7-corner] the inflated shapes are built once per call – the list does not depend on the unit's position)
  let shapes = null;
  while (wp.length) {
    const near = Math.hypot(wp[0].x - unit.position.x, wp[0].z - unit.position.z) <= PATHFINDING.waypointReach;
    const next = wp[1] ?? end;
    if (!near) shapes ??= nav.shapesFor(unit.radius, ignoreList(unit, ignore), canCrossRift(unit), unit);
    if (near || (nav.segmentClear(unit.position, next, shapes) && nav.shortcutOk(unit.position, wp[0], next, cls))) wp.shift();
    else break;
  }
  IGNORE.length = 0;

  const point = wp[0] ?? end;
  const fly = wp.length ? wp[0].fly === true : plan.goalFly === true;
  const hop = wp.length ? wp[0].hop === true : plan.goalHop === true;
  // [C7-corner] Pushed off its planned leg (crowding at a wall corner), a unit heading straight for its next point could cut
  // through the corner (nothing else keeps units out of walls). When that line crosses an obstacle: re-plan from here (at
  // most every C7_CORNER.replanTicks; in between the unit holds). A fresh plan is trusted as it is (never a freeze loop).
  // Checked every C7_CORNER.checkTicks ticks (shifted per eid), on a fresh plan and while waiting; the shapes built above are
  // reused (built here only when the waypoint loop did not need them).
  // A unit waiting for its re-plan keeps holding between the checks (order.legHold).
  const tick = unit.world.tick;
  const checkLeg = C7_CORNER.legCheck && !fly && !hop && !unit.hopping && !plan.noLegCheck;
  if (!checkLeg) order.legHold = false;
  else if (replan || order.legHold || (tick + (unit.eid ?? 0)) % C7_CORNER.checkTicks === 0) {
    shapes ??= nav.shapesFor(unit.radius, ignoreList(unit, ignore), canCrossRift(unit), unit);
    IGNORE.length = 0;
    if (nav.segmentClear(unit.position, point, shapes)) order.legHold = false;
    else if (replan) { plan.noLegCheck = true; order.legHold = false; } // fresh plan: trusted as it is
    else if (tick - (order.legReplanTick ?? -Infinity) >= C7_CORNER.replanTicks) {
      order.legReplanTick = tick;
      order.legHold = false;
      order.nav = null;
      return groundPath(unit, order, goal, ignore, 0);
    } else order.legHold = true;
  }
  const hold = order.legHold === true;
  let remaining = Math.hypot(point.x - unit.position.x, point.z - unit.position.z);
  let prev = point;
  for (let i = 1; i <= wp.length; i++) {
    const p = wp[i] ?? end;
    if (p === prev) break;
    remaining += Math.hypot(p.x - prev.x, p.z - prev.z);
    prev = p;
  }
  GROUND_PATH.point = point;
  GROUND_PATH.remaining = remaining;
  GROUND_PATH.final = wp.length === 0;
  GROUND_PATH.fly = fly;
  GROUND_PATH.hop = hop;
  if (hold) holdStill(unit, GROUND_PATH); // [C7-corner] waits for its re-plan (remaining stays the path length)
  return GROUND_PATH;
}

/**
 * True when a unit with a move order has stopped getting closer to its target for too long –
 * e.g. the spot is taken by another unit (or later a building). Short patience near the target,
 * longer on the way. Time spent turning on the spot does not count.
 * @param {number} dist  remaining PATH length to the goal (not the straight-line distance –
 *                       a detour around an obstacle must not look like being stuck)
 * Stores its progress on the order object.
 */
export function blockedOnTheWay(order, dist, facingDiff, dt) {
  if (Math.abs(facingDiff) > MOVEMENT.progressFacing * DEG) return false;
  if (order.best === undefined || dist < order.best - MOVEMENT.progressStep) {
    order.best = dist;
    order.stuck = 0;
    return false;
  }
  order.stuck += dt;
  const patience = dist < MOVEMENT.nearTargetDistance ? MOVEMENT.nearGiveUpTime : MOVEMENT.giveUpTime;
  return order.stuck > patience;
}
