// Steel Men – [A7b] marching formations (P2, docs/notes/a7b-formation.md).
// A shaped move / attack-move (unitCommands.js, mode != free, >= FORMATION.minGroupSize units) makes a group:
//   – ONE path (A*) for the leader (the leader's own order, planned by Movement.followPath as usual);
//   – every other member walks to its spot = leader position + its offset turned by the formation direction
//     (the direction of the leader's current path segment, turned smoothly; near the goal the final front);
//   – narrow place (corridor narrower than the formation, or a spot inside / behind an obstacle): the group becomes a
//     column – members (by eid) follow the leader's recorded trail – and unfolds again in the open;
//   – a member farther than FORMATION.regroupDistance from its spot (or without a clear line to it) plans its own path
//     there (regroup) and joins again;
//   – a fight (a member's attack-move engages) holds the group, afterwards it gathers around the leader and marches on;
//   – the march ends when the leader ends its order near its spot: members walk the rest to their own final spots (P1).
// State lives on the orders (order.formation = member, member.group = group): no registry, nothing to dispose; a group
// is updated lazily once per simulation tick by the first member whose path is followed (deterministic unit order).
// Built only inside command executors (beginGroup / joinGroup / endGroup), so a save (command replay) rebuilds it.
// [UPR2] Spots are wishes, not orders (docs/notes/upr2-formation-soft.md):
//   – end spots (P1) in an obstacle, cut off from the command point or taken by a standing unit move to the nearest free
//     reachable spot near the point (snapSlots, called by the executors);
//   – a live spot in / behind an obstacle is pulled towards the leader (FORMATION.foldOnBlockedSlot = false);
//   – a member that does not get on towards its spot for FORMATION.looseAfter walks LOOSE: own path to its spot, does not
//     slow the leader, nobody waits for it, stands when stuck close to the group, tries its spot again every looseRetry;
//   – the march also ends when the leader ended its order at the end of its (reachable) path.
import * as THREE from 'three';
import { FORMATION, MAPS } from '../config.js';
import { playerOrder } from '../units/OrderQueue.js';
import { terrainClassOf } from './TerrainTypes.js';

const EPSILON = 1e-6;          // numeric guard (not a tuning value)
const PHASE_GATHER = 0;        // leader holds, members take their spots (start, after a fight)
const PHASE_MARCH = 1;
const PHASE_COMBAT = 2;        // some member fights: the others hold where they are
const LOOK = new THREE.Vector3(); // scratch: lookahead point of the corridor check
const OLDEST = new THREE.Vector3(); // [UPR2] scratch: oldest trail point / straight-back point of the column overflow
const ROW_TOLERANCE = 1e-3;    // units – spots closer than this along an axis count as one rank / file (rounding, not tuning)
// [UPR2] Column spot beyond the recorded trail: straight back from the oldest trail point (A7b), towards the member
// itself (the queue goes on to where it stands), or the member waits where it stands (nothing clear behind the leader)
const OVER_BACK = 0;
const OVER_SELF = 1;
const OVER_WAIT = 2;
const SPOTS = [];              // [UPR2] scratch of snapSlots: reachable spot anchors (x, z pairs), emptied after use
const BLOCKERS = [];           // [UPR2] scratch of snapSlots: standing units outside the group near the point, emptied after use
const ANCHOR = new THREE.Vector3(); // [UPR2] scratch of snapSlots
// Column order: front to back by the projection on the formation direction (m.proj), ties by eid (no closure per sort)
const byProjection = (a, b) => b.proj - a.proj || a.eid - b.eid;

let building = null;           // members collected while one command executor runs (beginGroup … endGroup)

/** Called by an executor before it gives the orders of a shaped group march */
export function beginGroup() { building = []; }

/**
 * Called from an order's run closure right after the unit took the order: the unit marches in the group being built.
 * Outside beginGroup … endGroup (a queued order started later) it does nothing – that order keeps the P1 shape only.
 * @param {object} unit
 * @param {{ x: number, z: number, sx?: number, sz?: number }} slot  the unit's final spot (P1, [UPR2] snapped by
 *   snapSlots); sx / sz = its spot in the unsnapped shape (the live offsets), default x / z
 * @param {number} spacing  formation spacing of the unit's kind (column gaps)
 */
export function joinGroup(unit, slot, spacing) {
  const order = unit.order;
  if (!building || !order || unit.airborne || !FORMATION.marchOrders.includes(order.type)) return;
  const p = unit.position;
  const member = {
    unit, eid: unit.eid, order, group: null, fx: slot.x, fz: slot.z, sx: slot.sx ?? slot.x, sz: slot.sz ?? slot.z,
    lat: 0, back: 0, spacing, columnDist: 0,
    target: new THREE.Vector3(slot.x, 0, slot.z), mode: '', regroup: false, active: true, fighting: false,
    holding: false, proj: 0, released: false, gaveUp: false, dist: Infinity, err: 0, // dist: unknown until the first group step (no instant "in place")
    // [UPR2] soft spots: pull share of the live spot, column overflow kind, loose state, progress towards the spot
    snap: 1, overflow: OVER_BACK, reach: 0, loose: false, looseHold: false, looseTimer: 0,
    best: Infinity, stuck: 0, ax: p.x, az: p.z,
  };
  order.formation = member;
  building.push(member);
}

/**
 * Ends the group being built: with at least FORMATION.minGroupSize members it marches, otherwise the members keep P1.
 * @param {{ x: number, z: number }} centre  centre of the final shape (the command point)
 * @param {{ x: number, z: number }} dir     final front direction (unit vector)
 * @param {number|undefined} cap             group speed (slowest member)
 */
export function endGroup(centre, dir, cap) {
  const members = building;
  building = null;
  if (!members) return;
  if (members.length < FORMATION.minGroupSize) { for (const m of members) m.order.formation = undefined; return; }
  members.sort((a, b) => a.eid - b.eid);
  const rx = -dir.z, rz = dir.x;
  let maxRadius = 0;
  for (const m of members) {
    const dx = m.sx - centre.x, dz = m.sz - centre.z; // [UPR2] the shape, not the snapped end spots
    m.lat = dx * rx + dz * rz;
    m.back = -(dx * dir.x + dz * dir.z);
    if (m.unit.radius > maxRadius) maxRadius = m.unit.radius;
  }
  const group = {
    members, units: members.map((m) => m.unit), team: members[0].unit.team, leader: null,
    column: members.slice(), // follower order in the column (eid until the first narrow place, then front to back)
    cap: Number.isFinite(cap) ? cap : Infinity, leaderCap: 0, maxRadius,
    finalX: dir.x, finalZ: dir.z, dirX: dir.x, dirZ: dir.z, pathX: dir.x, pathZ: dir.z, pathValid: false,
    leaderRemaining: 0, phase: PHASE_GATHER, phaseTimer: 0, gatherLimit: FORMATION.gatherTimeout,
    narrow: false, wideFrom: -1, travelled: 0, columnLength: 0, leftExt: 0, rightExt: 0,
    trail: new Float64Array(FORMATION.trailPoints * 2), trailHead: -1, trailCount: 0,
    tick: -1, checkTimer: 0, done: false,
  };
  for (const m of members) m.group = group;
  electLeader(group, true);
}

/** Runs the group's step once per simulation tick (Movement.followPath calls it for any member) */
export function updateGroupOnce(group, world, dt) {
  if (group.done || group.tick === world.tick) return;
  group.tick = world.tick;
  const members = group.members;
  let active = 0;
  let fighting = false;
  for (let i = 0; i < members.length; i++) {
    const m = members[i];
    const u = m.unit;
    const alive = !(u.dead || u.destroyed || u.removed || u.inside);
    // [A7b fix] a member that gave up (blocked: order dropped, empty queue, no Stop) takes its order back – nobody of a
    // marching group is left standing without an order; a leader that gave up never leads again
    // (an order ended at the unit's own spot is finished, not given up – see the leader check below)
    // [A7b fix 2] a new player order replaced the march: the member left the group for good (never restored later)
    const po = playerOrder(u);
    if (po && po !== m.order) m.released = true;
    if (alive && !u.order && !u.orderQueue?.length && !m.released && u.active !== false && !finished(group, m)) {
      m.order.nav = null; m.order.best = undefined; m.order.stuck = 0; m.order.detour = null;
      u.order = m.order;
      m.gaveUp = true;
      if (m === group.leader) group.leader = null; // a new leader (re-elected below) takes the group on
    }
    m.active = alive && playerOrder(u) === m.order;
    m.fighting = m.active && u.order !== m.order;
    if (m.active) active++;
    if (m.fighting) fighting = true;
  }
  const lead = group.leader;
  if (lead && !lead.active) {
    // The leader ended its order near its spot = the march is over; otherwise (killed, new order) a new leader takes over
    if (finished(group, lead)) { group.done = true; return; }
    group.leader = null;
  }
  if (active < FORMATION.minGroupSize) { group.done = true; return; }
  if (!group.leader && !electLeader(group, false)) { group.done = true; return; }

  updatePhase(group, fighting, dt);
  recordTrail(group);
  turn(group, dt);
  const check = --group.checkTimer <= 0;
  let shapes = null;
  if (check) {
    group.checkTimer = FORMATION.checkTicks;
    shapes = world.nav.shapesFor(group.maxRadius, group.units, false, null, group.team);
    measure(group);
    updateNarrow(group, world.nav, shapes);
  }
  placeMembers(group, world.nav, shapes, dt);
}

/**
 * [UPR2] Is a member done with the march: near its end spot, or – the leader whose order ended – at the end of its
 * reachable path (an end spot it cannot reach no longer keeps the group alive, restoring the leader's order forever)
 */
function finished(group, m) {
  const p = m.unit.position;
  if (Math.hypot(p.x - m.fx, p.z - m.fz) <= FORMATION.finishDistance) return true;
  return m === group.leader && !m.unit.order && group.leaderRemaining <= FORMATION.finishDistance;
}

// ---------- leader ----------

const crossesRift = (u) => MAPS.ascii.riftMovementTypes.includes(u.stats?.mobility?.movementType);
const restrictive = (u) => !crossesRift(u) && !u.flightAbility && !u.hopAbility;

/**
 * Picks the leader among the active members: walkers that cannot cross rifts nor fly first (its path must suit
 * everybody), wide enough (FORMATION.leaderRadiusShare), not fighting, never one that gave up; then the front rank
 * (smallest `back`), its middle (smallest |lat|), then the lowest eid. Resets the trail. Returns false when nobody can lead.
 */
function electLeader(group, first) {
  let best = null;
  let bestKey = Infinity;
  const minRadius = group.maxRadius * FORMATION.leaderRadiusShare;
  for (const m of group.members) { // eid order: a tie keeps the lower eid
    if (!m.active) continue;
    const u = m.unit;
    const key = (m.gaveUp ? 8 : 0) + (restrictive(u) ? 0 : 4) + (u.radius >= minRadius ? 0 : 2) + (m.fighting ? 1 : 0);
    // [A7b fix] the front rank leads (nobody has to pass the leader when the group folds into a column), its middle first
    const better = !best || key < bestKey || (key === bestKey && (m.back < best.back - ROW_TOLERANCE
      || (Math.abs(m.back - best.back) <= ROW_TOLERANCE && Math.abs(m.lat) < Math.abs(best.lat) - ROW_TOLERANCE)));
    if (better) { best = m; bestKey = key; }
  }
  if (!best) return false;
  group.leader = best;
  for (let i = 0; i < group.members.length; i++) { // spots move with the new leader
    const m = group.members[i];
    m.dist = Infinity;
    m.snap = 1; m.overflow = OVER_BACK; // [UPR2] measured again at the next check
    resetProgress(m);
  }
  const p = best.unit.position;
  group.trailHead = 0;
  group.trailCount = 1;
  group.trail[0] = p.x;
  group.trail[1] = p.z;
  group.travelled = 0;
  group.narrow = false;
  group.wideFrom = -1;
  group.pathValid = false;
  group.leaderRemaining = Math.hypot(best.fx - p.x, best.fz - p.z);
  group.checkTimer = 0;
  // First heading: towards the leader's spot (the path is not planned yet); close to it the final front
  const dx = best.fx - p.x, dz = best.fz - p.z;
  const len = Math.hypot(dx, dz);
  if (len > FORMATION.minHeadingDistance) { group.pathX = dx / len; group.pathZ = dz / len; }
  if (first) { group.dirX = group.pathX; group.dirZ = group.pathZ; }
  // [A7b fix] a new leader keeps the phase (no new gathering in front of a narrow place): members catch up while marching
  measure(group);
  return true;
}

/** Called by Movement.followPath after the leader's own path step: remembers its path direction and length left */
export function noteLeaderPath(group, unit, point, remaining) {
  group.leaderRemaining = remaining;
  const dx = point.x - unit.position.x, dz = point.z - unit.position.z;
  const len = Math.hypot(dx, dz);
  if (len > EPSILON) { group.pathX = dx / len; group.pathZ = dz / len; group.pathValid = true; }
}

// ---------- group step ----------

function updatePhase(group, fighting, dt) {
  if (fighting) { group.phase = PHASE_COMBAT; group.phaseTimer = 0; return; }
  if (group.phase === PHASE_COMBAT) {
    group.phaseTimer += dt;
    if (group.phaseTimer >= FORMATION.reformDelay) { group.phase = PHASE_GATHER; group.phaseTimer = 0; group.gatherLimit = FORMATION.reformTimeout; }
    return;
  }
  if (group.phase === PHASE_GATHER) {
    group.phaseTimer += dt;
    let inPlace = true;
    for (let i = 0; i < group.members.length; i++) {
      const m = group.members[i];
      // [UPR2] nobody waits for a loose member
      if (m.active && !m.fighting && !m.loose && m !== group.leader && m.dist > FORMATION.slotTolerance) { inPlace = false; break; }
    }
    if (inPlace || group.phaseTimer >= group.gatherLimit) group.phase = PHASE_MARCH;
  }
}

/** The leader's positions every FORMATION.trailStep units (ring buffer, newest at trailHead) */
function recordTrail(group) {
  const p = group.leader.unit.position;
  const t = group.trail;
  const h = group.trailHead * 2;
  const step = Math.hypot(p.x - t[h], p.z - t[h + 1]);
  if (step < FORMATION.trailStep) return;
  group.trailHead = (group.trailHead + 1) % FORMATION.trailPoints;
  t[group.trailHead * 2] = p.x;
  t[group.trailHead * 2 + 1] = p.z;
  if (group.trailCount < FORMATION.trailPoints) group.trailCount++;
  group.travelled += step;
}

/** Turns the formation direction towards the leader's path segment (the final front near the goal) */
function turn(group, dt) {
  const final = group.leaderRemaining <= FORMATION.finalAlignDistance;
  const wantX = final ? group.finalX : group.pathX;
  const wantZ = final ? group.finalZ : group.pathZ;
  const cur = Math.atan2(group.dirZ, group.dirX);
  let diff = Math.atan2(wantZ, wantX) - cur;
  diff = Math.atan2(Math.sin(diff), Math.cos(diff));
  const max = FORMATION.turnRate * dt;
  const a = cur + Math.max(-max, Math.min(max, diff));
  group.dirX = Math.cos(a);
  group.dirZ = Math.sin(a);
}

/** Width of the shape on both sides of the leader, column gaps (group.column order) and length (active members only) */
function measure(group) {
  const lead = group.leader;
  let left = 0, right = 0, d = 0, prev = lead.spacing;
  for (let i = 0; i < group.column.length; i++) {
    const m = group.column[i];
    if (!m.active || m === lead) continue;
    const lat = m.lat - lead.lat;
    if (lat > right) right = lat;
    if (-lat > left) left = -lat;
    d += ((prev + m.spacing) / 2) * FORMATION.columnSpacingFactor;
    m.columnDist = d;
    prev = m.spacing;
  }
  group.leftExt = left;
  group.rightExt = right;
  group.columnLength = d;
}

/** Corridor narrower than the shape at the leader / ahead of it, or a spot in or behind an obstacle -> column */
function updateNarrow(group, nav, shapes) {
  const p = group.leader.unit.position;
  let narrow = tooNarrow(group, nav, shapes, p);
  // [A7b fix] several points ahead (FORMATION.lookaheadSamples up to FORMATION.lookahead): fold early, before the gap
  for (let k = 1; !narrow && k <= FORMATION.lookaheadSamples; k++) {
    const ahead = (FORMATION.lookahead * k) / FORMATION.lookaheadSamples;
    LOOK.set(p.x + group.pathX * ahead, 0, p.z + group.pathZ * ahead);
    if (!nav.pointClear(LOOK, shapes) || !nav.segmentClear(p, LOOK, shapes)) break; // the path turns before this point
    narrow = tooNarrow(group, nav, shapes, LOOK);
  }
  if (!narrow) {
    // [UPR2] a spot in / behind an obstacle: pulled towards the leader to the free part of the line (or, with
    // FORMATION.foldOnBlockedSlot, the whole group folds into a column as in A7b). A leader pressed into an inflated
    // shape cannot measure the line: no pull then (a stuck member walks loose instead).
    const fold = FORMATION.foldOnBlockedSlot;
    const leadFree = fold || nav.pointClear(p, shapes);
    for (let i = 0; i < group.members.length; i++) {
      const m = group.members[i];
      if (!m.active || m.fighting || m === group.leader) continue;
      slotOf(group, m, LOOK);
      const open = nav.pointClear(LOOK, shapes) && nav.segmentClear(p, LOOK, shapes);
      if (fold) { if (!open) { narrow = true; break; } continue; }
      m.snap = open || !leadFree ? 1 : pullShare(nav, shapes, p, LOOK);
    }
  }
  if (narrow) {
    if (!group.narrow) orderColumn(group); // [A7b fix] folding: front to back as they stand, nobody passes the leader
    group.narrow = true;
    group.wideFrom = -1;
    return;
  }
  if (!group.narrow) return;
  if (group.wideFrom < 0) group.wideFrom = group.travelled;
  if (group.travelled - group.wideFrom >= group.columnLength + FORMATION.unfoldMargin) group.narrow = false;
}

/** Column order when the group folds: by how far ahead each member stands along the formation direction (ties eid) */
function orderColumn(group) {
  const p = group.leader.unit.position;
  for (let i = 0; i < group.column.length; i++) {
    const m = group.column[i];
    m.proj = (m.unit.position.x - p.x) * group.dirX + (m.unit.position.z - p.z) * group.dirZ;
  }
  group.column.sort(byProjection);
  measure(group);
}

/** [UPR2] Share (0…1) of the line leader -> spot that is free, minus FORMATION.snapMargin before the obstacle */
function pullShare(nav, shapes, p, spot) {
  const dx = spot.x - p.x, dz = spot.z - p.z;
  const d = Math.hypot(dx, dz);
  if (d < EPSILON) return 1;
  const free = nav.rayClearance(p, dx / d, dz / d, d, shapes);
  return Math.max(0, free - FORMATION.snapMargin) / d;
}

function tooNarrow(group, nav, shapes, p) {
  const sx = -group.dirZ, sz = group.dirX;
  if (group.rightExt > 0 && nav.rayClearance(p, sx, sz, group.rightExt, shapes) < group.rightExt) return true;
  return group.leftExt > 0 && nav.rayClearance(p, -sx, -sz, group.leftExt, shapes) < group.leftExt;
}

/** World spot of a member in the shape around the live leader (into out) */
function slotOf(group, m, out) {
  const lead = group.leader;
  const p = lead.unit.position;
  const lat = m.lat - lead.lat;
  const back = m.back - lead.back;
  out.set(p.x - group.dirZ * lat - group.dirX * back, 0, p.z + group.dirX * lat - group.dirZ * back);
}

/**
 * Column spot of a member: the point of the leader's trail m.columnDist units behind it (into out). Beyond the oldest
 * point: straight back (A7b) while that point is free and in a clear line from the oldest point; otherwise [UPR2] the
 * queue goes on towards the member itself (it waits where it stands until the trail reaches it), or – without a clear
 * line from the member to the oldest point – the member waits where it stands. The kind is chosen on check ticks
 * (shapes given) and kept in between.
 */
function trailPoint(group, m, out, nav, shapes) {
  const p = group.leader.unit.position;
  const t = group.trail;
  const n = FORMATION.trailPoints;
  let px = p.x, pz = p.z, left = m.columnDist;
  for (let k = 0; k < group.trailCount; k++) {
    const i = ((group.trailHead - k + n) % n) * 2;
    const qx = t[i], qz = t[i + 1];
    const seg = Math.hypot(qx - px, qz - pz);
    if (seg >= left && seg > EPSILON) {
      const f = left / seg;
      out.set(px + (qx - px) * f, 0, pz + (qz - pz) * f);
      return;
    }
    left -= seg;
    px = qx; pz = qz;
  }
  const pos = m.unit.position;
  if (shapes) {
    OLDEST.set(px, 0, pz);
    out.set(px - group.dirX * left, 0, pz - group.dirZ * left);
    if (nav.pointClear(out, shapes) && nav.segmentClear(OLDEST, out, shapes)) m.overflow = OVER_BACK;
    else m.overflow = nav.segmentClear(pos, OLDEST, shapes) ? OVER_SELF : OVER_WAIT;
  }
  if (m.overflow === OVER_BACK) { out.set(px - group.dirX * left, 0, pz - group.dirZ * left); return; }
  const ox = pos.x - px, oz = pos.z - pz;
  const len = Math.hypot(ox, oz);
  if (m.overflow === OVER_WAIT || len <= left) out.set(pos.x, 0, pos.z);
  else out.set(px + (ox / len) * left, 0, pz + (oz / len) * left);
}

/** Targets of the members, their regroup / loose state and the leader's speed */
function placeMembers(group, nav, shapes, dt) {
  const lead = group.leader;
  const lp = lead.unit.position;
  const combat = group.phase === PHASE_COMBAT;
  let maxLag = 0;
  for (let i = 0; i < group.members.length; i++) {
    const m = group.members[i];
    if (!m.active || m === lead) { m.holding = false; m.looseHold = false; continue; }
    const pos = m.unit.position;
    if (combat && !m.fighting) {
      if (!m.holding) m.target.set(pos.x, 0, pos.z); // stand where the fight found it
      m.holding = true;
      m.regroup = false;
      m.looseHold = false;
      m.dist = 0; m.err = 0;
      resetProgress(m);
      continue;
    }
    m.holding = false;
    if (group.narrow) {
      trailPoint(group, m, m.target, nav, shapes);
      m.reach = m.columnDist;
    } else {
      slotOf(group, m, m.target);
      const ox = m.target.x - lp.x, oz = m.target.z - lp.z;
      m.reach = Math.hypot(ox, oz);
      if (m.snap < 1) m.target.set(lp.x + ox * m.snap, 0, lp.z + oz * m.snap); // [UPR2] pulled out of an obstacle
    }
    const dx = m.target.x - pos.x, dz = m.target.z - pos.z;
    m.dist = Math.hypot(dx, dz);
    const ahead = dx * group.dirX + dz * group.dirZ; // > 0: the spot is ahead = the member lags
    m.err = ahead >= 0 ? m.dist : ahead;
    if (shapes && !m.fighting) {
      const clear = nav.segmentClear(pos, m.target, shapes);
      if (!m.regroup) m.regroup = m.dist > FORMATION.regroupDistance || (m.dist > FORMATION.slotTolerance && !clear);
      else if (clear && m.dist < FORMATION.regroupDistance * FORMATION.regroupExitShare) m.regroup = false;
    }
    if (!m.fighting) {
      updateLoose(group, m, lp, nav, shapes, dt);
      // [UPR2] a loose member never slows the leader
      const lag = m.loose ? 0 : m.regroup ? m.dist : Math.max(0, ahead);
      if (lag > maxLag) maxLag = lag;
    } else m.looseHold = false;
  }
  if (group.phase !== PHASE_MARCH) { group.leaderCap = 0; return; }
  // [A7b fix] in a column the leader keeps the group speed: slowing it at the gap would only stall the whole line
  if (group.narrow && !FORMATION.narrowLagSlowdown) { group.leaderCap = group.cap; return; }
  const span = FORMATION.lagStop - FORMATION.lagTolerance;
  const over = Math.max(0, Math.min(1, (maxLag - FORMATION.lagTolerance) / span));
  group.leaderCap = group.cap * (1 - over * (1 - FORMATION.minLeaderFactor));
}

// ---------- [UPR2] loose members ----------

/** Progress restarts from here (a new leader, a fight, leaving the loose state) */
function resetProgress(m) {
  m.best = Infinity;
  m.stuck = 0;
  m.ax = m.unit.position.x;
  m.az = m.unit.position.z;
}

/**
 * Progress of a lagging member towards its spot and its loose state. Progress = getting FORMATION.stuckProgress closer,
 * or moving FORMATION.stuckMove from where the last progress was (sliding along a wall, catching up a moving spot).
 * FORMATION.looseAfter without progress -> loose (Movement: own path, no lag, nobody waits). A loose member that is
 * stuck again close to the group (within its offset from the leader + FORMATION.looseCohesion) stands still instead of
 * pushing; it follows again once the leader walks away. Every FORMATION.looseRetry it tries its spot again when the line
 * there is clear; reaching its spot ends the loose state at once.
 */
function updateLoose(group, m, lp, nav, shapes, dt) {
  const pos = m.unit.position;
  // A member ahead of its spot waits for the leader by design (march): that is no lack of progress
  const lagging = m.dist > FORMATION.slotTolerance
    && (group.phase === PHASE_GATHER || m.regroup || m.loose || m.err > 0);
  if (!lagging || m.dist < m.best - FORMATION.stuckProgress
    || Math.hypot(pos.x - m.ax, pos.z - m.az) >= FORMATION.stuckMove) {
    m.best = m.dist;
    m.stuck = 0;
    m.ax = pos.x;
    m.az = pos.z;
  } else m.stuck += dt;
  if (!m.loose) {
    if (m.stuck >= FORMATION.looseAfter) { m.loose = true; m.looseTimer = 0; resetProgress(m); }
  } else {
    m.looseTimer += dt;
    if (m.dist <= FORMATION.slotTolerance) leaveLoose(m);
    else if (shapes && m.looseTimer >= FORMATION.looseRetry) {
      if (m.dist < FORMATION.regroupDistance && nav.segmentClear(pos, m.target, shapes)) leaveLoose(m);
      else m.looseTimer = 0;
    }
  }
  m.looseHold = m.loose && m.stuck >= FORMATION.looseAfter
    && Math.hypot(pos.x - lp.x, pos.z - lp.z) <= m.reach + FORMATION.looseCohesion;
}

function leaveLoose(m) {
  m.loose = false;
  m.looseHold = false;
  m.looseTimer = 0;
  resetProgress(m);
}

/**
 * Speed limit of a member walking to its spot: the leader's speed plus catch-up, 0 when ahead or holding.
 * [UPR2] While the leader holds for gathering, a member ahead of its spot walks back to it too (nobody waits for it).
 */
export function memberSpeedCap(member) {
  if (member.holding) return 0;
  const own = member.unit.stats?.mobility?.moveSpeed ?? Infinity;
  if (member.group.phase === PHASE_GATHER) return Math.max(0, Math.min(own, member.dist * FORMATION.catchupGain));
  const lead = member.group.leader;
  return Math.max(0, Math.min(own, (lead?.unit.speed ?? 0) + member.err * FORMATION.catchupGain));
}

// ---------- [UPR2] end spots ----------

/**
 * End spots of a shaped group are wishes: a spot inside an obstacle, cut off from the command point (reachable only
 * the long way round, beyond the search) or taken by a standing unit outside the group moves to the nearest free spot
 * reachable on foot from the point (NavGrid.reachableSpots, searched up to the farthest spot + FORMATION.snapSearchMargin),
 * keeping FORMATION.snapGapShare × its spacing from the other spots when it can (else simply the nearest). Spots that
 * are fine stay exactly as they were. Aircraft keep theirs.
 * Called by the executors at command time; deterministic (spots in the given order, breadth-first candidates, strictly
 * nearest wins, world unit lists in their simulation order).
 * @param {object} world
 * @param {Array<{ unit: object, x: number, z: number, spacing: number }>} spots  x / z changed in place
 * @param {{ x: number, z: number }} centre  the command point
 * @param {number} team
 */
export function snapSlots(world, spots, centre, team) {
  const nav = world.nav;
  if (!nav?.reachableSpots || !spots.length) return;
  let radius = 0, extent = 0, ground = 0, crossRift = true, cls, oneClass = true;
  for (const s of spots) {
    const u = s.unit;
    s.fixed = Boolean(u.airborne);
    if (u.airborne) continue;
    ground++;
    if (u.radius > radius) radius = u.radius;
    if (!crossesRift(u)) crossRift = false;
    const c = terrainClassOf(u.stats) ?? null;
    if (cls === undefined) cls = c; else if (c !== cls) oneClass = false;
    const e = Math.hypot(s.x - centre.x, s.z - centre.z);
    if (e > extent) extent = e;
  }
  if (!ground) return;
  const units = spots.map((s) => s.unit); // (command time: allocation is fine)
  const maxDist = extent + FORMATION.snapSearchMargin;
  const count = nav.reachableSpots(centre, maxDist,
    { radius, ignore: units, crossRift, team, terrainClass: oneClass ? cls : null }, SPOTS);
  if (!count) { SPOTS.length = 0; return; }
  const shapes = nav.shapesFor(radius, units, crossRift, null, team); // (does not touch the flood state)
  collectBlockers(world, units, centre, maxDist + radius);
  for (const s of spots) {
    if (s.fixed) continue;
    s.fixed = nav.pointClear(s, shapes) && nav.reachedAnchor(s, ANCHOR) && nav.segmentClear(ANCHOR, s, shapes)
      && !taken(s.x, s.z, s.unit.radius);
  }
  for (const s of spots) {
    if (s.fixed) continue;
    let k = nearestSpot(spots, s, count, s.spacing * FORMATION.snapGapShare);
    if (k < 0) k = nearestSpot(spots, s, count, 0);
    if (k >= 0) { s.x = SPOTS[k * 2]; s.z = SPOTS[k * 2 + 1]; }
    s.fixed = true;
  }
  SPOTS.length = 0;
  BLOCKERS.length = 0;
}

/** Index of the reachable spot nearest to s that no standing unit takes and that keeps `gap` from the fixed spots; -1 none */
function nearestSpot(spots, s, count, gap) {
  let best = -1;
  let bestD = Infinity;
  for (let k = 0; k < count; k++) {
    const x = SPOTS[k * 2], z = SPOTS[k * 2 + 1];
    const d = (x - s.x) * (x - s.x) + (z - s.z) * (z - s.z);
    if (d >= bestD || taken(x, z, s.unit.radius)) continue;
    let near = false;
    for (let j = 0; gap > 0 && j < spots.length && !near; j++) {
      const o = spots[j];
      near = o !== s && o.fixed && Math.hypot(o.x - x, o.z - z) < gap;
    }
    if (near) continue;
    best = k;
    bestD = d;
  }
  return best;
}

/** Standing (orderless) ground units outside the group within `range` of the point, into BLOCKERS */
function collectBlockers(world, units, centre, range) {
  BLOCKERS.length = 0;
  const lists = [world.mechs, world.crews, world.vehicles];
  for (let l = 0; l < lists.length; l++) {
    const list = lists[l];
    if (!list) continue;
    for (let i = 0; i < list.length; i++) {
      const u = list[i];
      if (u.dead || u.destroyed || u.removed || u.inside || u.airborne || u.order || units.includes(u)) continue;
      if (Math.hypot(u.position.x - centre.x, u.position.z - centre.z) <= range + (u.radius ?? 0)) BLOCKERS.push(u);
    }
  }
}

/** Does a standing unit (BLOCKERS) cover the spot for a unit of radius r? */
function taken(x, z, r) {
  for (let i = 0; i < BLOCKERS.length; i++) {
    const b = BLOCKERS[i];
    if (Math.hypot(b.position.x - x, b.position.z - z) < (b.radius ?? 0) + r) return true;
  }
  return false;
}

/** Is the group holding its leader (gathering, fighting)? (Movement keeps the leader's give-up check from running) */
export const leaderHeld = (group) => group.phase !== PHASE_MARCH;
