// STEEL MEN: Crew - structures of the Defense mode (block C74, user decision 2026-12-11, docs/modes/defense-build-
// proposal.md chapter 5): walls and turrets the players build with their points (crystals.js). Same for every faction
// (data build.structures in data/defense.json, the code knows no structure ids, only STRUCTURE_KIND).
//
//   createStructures(sim) once      -> sim.structures (pool below), cost grid of the monster flow field, mech grid
//   resetStructures(sim)            -> round start: nothing built, the base flow field back
//   buildCommand(sim, m, cmd)       -> the mech's build ops (edge on cmd.buildOp) + work interruption (ArenaSim 1b)
//   stepStructures(sim, dt)         -> turrets, the flow field rebuild spread over ticks (after the monsters moved)
//   stepWork(sim, dt)               -> build progress / repairs (end of the tick)
//   checkPlace(sim, mi, type, x, z, rot, out, full) -> BUILD_DENY code of a placement (pure: C76 hologram uses it)
//   damageStructure(sim, slot, amount, monster, x, y, z) -> monsters' strikes / projectiles
//   structureInWay / createNavField / navDirection -> bots (DefenseBrain) find their way round structures
//   mirrorStructures(sim, b)        -> network client (NetMirror)
//
// Collision: every structure is an axis-aligned box (rotation in quarter turns) appended to world.arena.obstacles after
// the static ones (box.structure = slot); removal swaps it with the last box. So mechs (mech.js collideBody), monsters,
// every ray / projectile (raycast.js: SURFACE.OBSTACLE, obstacles[hit.index].structure) and the bots' navigation
// (navigation.js) see them through one source. The wall's height (data h, 3.5 m) lies under the mechs' muzzles (~5.8 m)
// and over the monsters' ground rays (0.5 m), so mech shots pass over it and monsters cannot walk or see along the ground.
//
// Building: the command spends the cost at once, the structure stands with its full footprint from the first tick
// with startHpShare of its HP, the rest grows linearly over buildSeconds while the builder stands (mech.work = BUILD:
// legs stand, no firing - mech.js). Moving (|throttle| or |strafe| > moveDeadzone), CANCEL, service, death or the round's
// end interrupt it: the structure goes and the full cost comes back. Destroyed while being built = no refund.
// Demolish (owner only, within placeMax of its footprint): finished = cost x refundShare back, unfinished = full cost.
// Repair (any finished structure, also others', within repair.range of its footprint): rate x maxHp per s, cost per HP
// = cost / maxHp x costShare, ends when full / out of points / moved / out of range.
//
// Monster flow field (world.defense.flow): structures make passage expensive, not impossible - every flow cell whose
// centre lies in a structure grown by flowClearance costs maxHp x flowCostPerHp extra cells. A wall line that closes the
// way therefore leads the monsters through the wall (they attack it, monsters.js), an open line leads round it. After a
// change the field is rebuilt incrementally (flowPopsPerTick Dijkstra pops, then flowDirCellsPerTick directions per
// tick, preallocated arrays, no allocation); the old field holds meanwhile. sim.monsters.mechFlow reads the same cost.
//
// Mech grid (cut-off check, bots): an own grid of navCell metres; a cell is blocked when its centre lies within the
// mech radius of a static obstacle (the building too) or of a structure. A structure may not be placed when it would
// cut a mech spawn (respawn point) or a no-build zone (C75 bunker) off the building (4-neighbour flood fill).
//
// sim.structures = { list, capacity, nextId, active, version, counts, base, cellCost, job, nav }
// structure = { slot, id, active, type, kind, owner, x, z, rot, hw, hd, h, hp, maxHp, cost, done, progress, builder,
//   aimYaw, target, thinkTimer, fireTimer, beamOn, beamX, beamY, beamZ, hitTick, box }

import { EV, EV_FLAG, SURFACE } from './events.js';
import { TEAM } from './world.js';
import { STRUCTURE_KIND, distToBox } from './defenseWorld.js';
import { castSegment, createHit } from './raycast.js';
import { approachAngle, angleDiff, yawOf, DEG_TO_RAD } from './math.js';
import { addPoints, spendPoints, POINTS_REASON } from './crystals.js';
import { damageMonster } from './monsters.js';

/** cmd.buildOp (a new non-zero value acts once: edge against mech.buildOpHeld) */
export const BUILD_OP = Object.freeze({ NONE: 0, BUILD: 1, CANCEL: 2, DEMOLISH: 3, REPAIR: 4 });
/** mech.work */
export const WORK = Object.freeze({ NONE: 0, BUILD: 1, REPAIR: 2 });
/** EV.WORK_END.b */
export const WORK_END = Object.freeze({
  PLAYER: 0, DONE: 1, MOVE: 2, LOST: 3, DEAD: 4, NO_POINTS: 5, RANGE: 6, ROUND: 7, SERVICE: 8,
});
/** EV.STRUCTURE_REMOVED.b (destroyed by monsters = EV.STRUCTURE_DESTROYED) */
export const REMOVE_REASON = Object.freeze({ INTERRUPTED: 0, DEMOLISHED: 1 });
/** EV.BUILD_DENIED.b and checkPlace results (HUD texts: i18n defense.build.deny.<lower-case key>, block C76) */
export const BUILD_DENY = Object.freeze({
  OK: 0, NO_BUILD: 1, TYPE: 2, DEAD: 3, ROUND: 4, BUSY: 5, POINTS: 6, LIMIT: 7, RANGE: 8, MAP: 9, CORE: 10, PORTAL: 11,
  SPAWN: 12, ZONE: 13, BLOCKED: 14, MECH: 15, MONSTER: 16, CUTOFF: 17, NOT_OWNER: 18, NO_TARGET: 19, FULL_HP: 20,
  FAR: 21, POOL: 22, NOT_DONE: 23,
});
/** monster.strikeTarget: the structure in monster.structure */
export const TARGET_STRUCTURE = -3;
/** Quarter turns of a structure (cmd.buildRot 0..3; odd = width and depth swap) */
export const BUILD_ROTATIONS = 4;

const EPS = 1e-6;
const SQRT2 = Math.SQRT2;
const NB_C = [1, -1, 0, 0, 1, 1, -1, -1];   // 8 grid neighbours: 4 straight, then 4 diagonal
const NB_R = [0, 0, 1, -1, 1, -1, 1, -1];
const STRAIGHT = 4;
const HEAP_PER_CELL = 8;     // lazy Dijkstra: at most one heap entry per relaxed edge
const SEED_RINGS = 2;        // a point in a blocked mech cell: the free cells this many rings round it stand for it
const JOB_IDLE = 0, JOB_DIJKSTRA = 1, JOB_DIRS = 2;
const HIDDEN_MIN_Y = -2, HIDDEN_MAX_Y = -1;   // a turret's own box during its rays (under the ground: never hit)

// scratch (module constants, reused)
const hit = createHit();
const place = createPlace();

/** A placement result object for checkPlace (allocate once; C76 hologram) */
export function createPlace() {
  return { x: 0, z: 0, rot: 0, hw: 0, hd: 0, minX: 0, maxX: 0, minZ: 0, maxZ: 0 };
}

function createStructure(slot) {
  return {
    slot, id: 0, active: false,
    type: 0, kind: 0, owner: -1,
    x: 0, z: 0, rot: 0, hw: 0, hd: 0, h: 0,     // centre, quarter turns, half extents on the ground, height
    hp: 0, maxHp: 0, cost: 0,                    // cost = points paid (refunds)
    done: false, progress: 0, builder: -1,       // under construction: progress 0..1 by mech `builder`
    aimYaw: 0, target: -1, thinkTimer: 0, fireTimer: 0,   // turrets: facing, monster slot (-1 none)
    beamOn: false, beamX: 0, beamY: 0, beamZ: 0, // laser: on + where it ends
    hitTick: -1,                                 // last tick a monster hit it (view flash)
    box: { minX: 0, maxX: 0, minZ: 0, maxZ: 0, minY: 0, maxY: 0, structure: slot },   // its obstacle box
  };
}

// ------------------------------------------------------------------------------------------------ create / reset

/** Sets up the structures of a Defense simulation with a build section (defense.js createDefense, after the monsters) */
export function createStructures(sim) {
  const build = sim.world.defense.build;
  const mechs = sim.mechs.length;
  let perMech = 0;
  for (const g of build.groups) perMech += g.max;
  const capacity = Math.max(1, perMech * mechs);
  const list = new Array(capacity);
  for (let i = 0; i < capacity; i++) list[i] = createStructure(i);
  const flow = sim.world.defense.flow;
  const n = flow.cols * flow.cols;
  sim.structures = {
    list, capacity, nextId: 1, active: 0,
    version: 0,                                   // + 1 per structure added / removed (bots' fields, mirror)
    counts: new Int32Array(mechs * build.groups.length),   // [mech x group] structures standing (limits)
    groups: build.groups.length,
    base: sim.world.arena.obstacles.length,       // first structure box in world.arena.obstacles
    cellCost: new Float32Array(n),                // extra cost per monster flow cell
    job: createFlowJob(sim, flow),
    nav: sim.mechNav ?? (sim.mechNav = createNav(sim)),   // the Defense mech grid (defense.js), + structure counts
  };
  const mf = sim.monsters.mechFlow;
  mf.cost = sim.structures.cellCost;               // mechFlow.js: the same expensive passage
}

/** Round start: no structure, the base flow field, no rebuild running */
export function resetStructures(sim) {
  const st = sim.structures;
  const obs = sim.world.arena.obstacles;
  obs.length = st.base;                            // drops the structure boxes (never grows the array)
  for (let i = 0; i < st.list.length; i++) {
    const s = st.list[i];
    s.active = false; s.id = 0; s.builder = -1; s.target = -1; s.beamOn = false; s.done = false;
  }
  st.nextId = 1;
  st.active = 0;
  st.version = 0;
  st.counts.fill(0);
  st.cellCost.fill(0);
  st.nav.count.fill(0);
  const job = st.job;
  const flow = sim.world.defense.flow;
  flow.dist.set(job.baseDist);
  flow.dirX.set(job.baseDirX);
  flow.dirZ.set(job.baseDirZ);
  job.phase = JOB_IDLE; job.dirty = false; job.size = 0; job.cursor = 0; job.startTick = 0;
  // as a fresh simulation (C45: reset(seed) = new simulation); resetMechFlow sets every field's version to -1, so the
  // fields are rebuilt anyway
  sim.monsters.mechFlow.version = 0;
}

// ------------------------------------------------------------------------------------------------ placement

/** Count of structures of `group` owned by mech i */
const groupCount = (st, i, group) => st.counts[i * st.groups + group];

/** Footprint rect overlaps box b by more than eps on both axes */
function overlaps(p, b, eps) {
  return p.maxX > b.minX + eps && p.minX < b.maxX - eps && p.maxZ > b.minZ + eps && p.minZ < b.maxZ - eps;
}

/** Ground gap between footprint p and box b (0 = touching / overlapping) */
function rectGap(p, b) {
  const dx = b.minX > p.maxX ? b.minX - p.maxX : p.minX > b.maxX ? p.minX - b.maxX : 0;
  const dz = b.minZ > p.maxZ ? b.minZ - p.maxZ : p.minZ > b.maxZ ? p.minZ - b.maxZ : 0;
  return Math.sqrt(dx * dx + dz * dz);
}

function setRect(p, x, z, hw, hd) {
  p.x = x; p.z = z; p.hw = hw; p.hd = hd;
  p.minX = x - hw; p.maxX = x + hw; p.minZ = z - hd; p.maxZ = z + hd;
}

/**
 * Walls snap end to end: a wall of the same orientation whose end continuation lies within snapDistance of the wanted
 * centre moves the new wall there (exactly touching). Nearest candidate wins (slot order on ties). Any defender's wall
 * counts (coordinator 2026-12-11, review D3: the defence is shared).
 */
function snapWall(sim, p) {
  const snap = sim.world.defense.build.snapDistance;
  if (!(snap > 0)) return;
  const list = sim.structures.list;
  const odd = p.rot & 1;
  let best = snap * snap + EPS, bx = p.x, bz = p.z;
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    if (!s.active || s.kind !== STRUCTURE_KIND.WALL || (s.rot & 1) !== odd) continue;
    for (let k = -1; k <= 1; k += 2) {
      const cx = odd ? s.x : s.x + k * (s.hw + p.hw);
      const cz = odd ? s.z + k * (s.hd + p.hd) : s.z;
      const dx = cx - p.x, dz = cz - p.z;
      const d = dx * dx + dz * dz;
      if (d < best) { best = d; bx = cx; bz = cz; }
    }
  }
  setRect(p, bx, bz, p.hw, p.hd);
}

/**
 * Can mech `mi` place structure type `type` with its centre at (x, z), rot quarter turns? Returns a BUILD_DENY code
 * (OK = yes); `out` (createPlace) gets the final footprint (walls snap to walls). Reads the state only (the cut-off flood
 * fill marks scratch arrays and puts the grid back): the client may call it for its hologram (C76) on the mirror. full =
 * false skips the cut-off check (the expensive one: a hologram may run it only when the place changed).
 */
export function checkPlace(sim, mi, type, x, z, rot, out = place, full = true) {
  const st = sim.structures;
  const build = sim.world.defense?.build;
  if (!st || !build) return BUILD_DENY.NO_BUILD;
  const T = Number.isInteger(type) ? build.types[type] : undefined;
  if (!T) return BUILD_DENY.TYPE;
  if (sim.winnerTeam >= 0) return BUILD_DENY.ROUND;
  const m = sim.mechs[mi];
  if (!m || !m.alive) return BUILD_DENY.DEAD;
  if (sim.defense.points[mi] < T.cost - EPS) return BUILD_DENY.POINTS;
  if (groupCount(st, mi, T.group) >= build.groups[T.group].max) return BUILD_DENY.LIMIT;
  if (!Number.isFinite(x) || !Number.isFinite(z)) return BUILD_DENY.RANGE;
  const dmx = x - m.x, dmz = z - m.z;
  const dm = Math.sqrt(dmx * dmx + dmz * dmz);
  if (dm < build.placeMin - EPS || dm > build.placeMax + EPS) return BUILD_DENY.RANGE;
  const r = ((rot | 0) % BUILD_ROTATIONS + BUILD_ROTATIONS) % BUILD_ROTATIONS;
  out.rot = r;
  setRect(out, x, z, ((r & 1) ? T.d : T.w) / 2, ((r & 1) ? T.w : T.d) / 2);
  if (T.kind === STRUCTURE_KIND.WALL) snapWall(sim, out);
  if (out.x !== x || out.z !== z) {   // review D4: the snapped centre must be within reach too
    const sx = out.x - m.x, sz = out.z - m.z;
    const ds = Math.sqrt(sx * sx + sz * sz);
    if (ds < build.placeMin - EPS || ds > build.placeMax + EPS) return BUILD_DENY.RANGE;
  }
  const B = sim.rules.defense.build;
  const lim = sim.world.arena.half - B.mapMargin;
  if (out.minX < -lim || out.maxX > lim || out.minZ < -lim || out.maxZ > lim) return BUILD_DENY.MAP;
  const def = sim.world.defense;
  if (rectGap(out, def.core) < build.coreGap) return BUILD_DENY.CORE;
  const portals = def.portals;
  for (let i = 0; i < portals.length; i++) {
    const p = portals[i];
    if (distToBox(p.x, p.z, out) < p.radius + build.portalGap) return BUILD_DENY.PORTAL;
  }
  const mechR = sim.rules.mech.radius;
  const mechs = sim.mechs;
  for (let i = 0; i < mechs.length; i++) {
    const s = mechs[i].spawn;
    if (distToBox(s.x, s.z, out) < mechR + build.spawnGap) return BUILD_DENY.SPAWN;
  }
  const zones = build.noBuild;
  for (let i = 0; i < zones.length; i++) if (overlaps(out, zones[i], 0)) return BUILD_DENY.ZONE;
  const obs = sim.world.arena.obstacles;
  for (let i = 0; i < obs.length; i++) if (overlaps(out, obs[i], B.overlapEps)) return BUILD_DENY.BLOCKED;
  for (let i = 0; i < mechs.length; i++) {
    const o = mechs[i];
    if (o.alive && distToBox(o.x, o.z, out) < mechR - B.overlapEps) return BUILD_DENY.MECH;
  }
  const mons = sim.monsters.list;
  for (let i = 0; i < mons.length; i++) {
    const o = mons[i];
    if (o.alive && distToBox(o.x, o.z, out) < o.radius - B.overlapEps) return BUILD_DENY.MONSTER;
  }
  if (freeSlot(st) < 0) return BUILD_DENY.POOL;
  if (full && cutsOff(sim, out)) return BUILD_DENY.CUTOFF;
  return BUILD_DENY.OK;
}

function freeSlot(st) {
  const list = st.list;
  for (let i = 0; i < list.length; i++) if (!list[i].active) return i;
  return -1;
}

// ------------------------------------------------------------------------------------------------ commands

/** The command moves the legs (a build / repair stops): |throttle| or |strafe| above moveDeadzone. Shared with predict. */
export function workMoveInput(sim, cmd) {
  const dz = sim.rules.defense.build.moveDeadzone;
  return cmd.throttle > dz || cmd.throttle < -dz || cmd.strafe > dz || cmd.strafe < -dz;
}

/**
 * Network client (ClientPredictor): what the host will do to the own mech's work this tick without the structure
 * itself - moving / CANCEL ends it (the host's snapshot corrects anything else). Sets buildOpHeld like the host.
 */
export function predictWork(sim, m, cmd) {
  const op = cmd.buildOp | 0;
  const edge = op !== BUILD_OP.NONE && op !== m.buildOpHeld;
  m.buildOpHeld = op;
  if (m.work === WORK.NONE) return;
  if (!m.alive || m.servicing || workMoveInput(sim, cmd) || (edge && op === BUILD_OP.CANCEL)) {
    m.work = WORK.NONE;
    m.workSlot = -1;
  }
}

function deny(sim, m, code, stype, op) {
  const e = sim.events.push(EV.BUILD_DENIED, m.index, code, stype);
  if (e) e.d = op;
}

/**
 * The mech's build ops this tick (ArenaSim step 1b, after the service presses, before the bodies move): a running work
 * ends on movement / service / death, then a new op (edge) builds, cancels, demolishes or starts a repair.
 */
export function buildCommand(sim, m, cmd) {
  if (!sim.structures) return;
  if (m.work !== WORK.NONE) {
    if (!m.alive) endWork(sim, m, WORK_END.DEAD);
    else if (sim.winnerTeam >= 0) endWork(sim, m, WORK_END.ROUND);
    else if (m.servicing) endWork(sim, m, WORK_END.SERVICE);
    else if (workMoveInput(sim, cmd)) endWork(sim, m, WORK_END.MOVE);
  }
  const op = cmd.buildOp | 0;
  const edge = op !== BUILD_OP.NONE && op !== m.buildOpHeld;
  m.buildOpHeld = op;
  if (!edge) return;
  switch (op) {
    case BUILD_OP.BUILD: startBuild(sim, m, cmd); break;
    case BUILD_OP.CANCEL: if (m.work !== WORK.NONE) endWork(sim, m, WORK_END.PLAYER); break;
    case BUILD_OP.DEMOLISH: demolish(sim, m, cmd.buildTarget); break;
    case BUILD_OP.REPAIR: startRepair(sim, m, cmd.buildTarget); break;
    default: deny(sim, m, BUILD_DENY.TYPE, -1, op); break;
  }
}

function startBuild(sim, m, cmd) {
  const st = sim.structures;
  const i = m.index;
  const type = cmd.buildType | 0;
  let code = checkPlace(sim, i, type, cmd.buildX, cmd.buildZ, cmd.buildRot | 0, place, false);
  if (code === BUILD_DENY.OK && (m.work !== WORK.NONE || m.servicing)) code = BUILD_DENY.BUSY;
  if (code === BUILD_DENY.OK && cutsOff(sim, place)) code = BUILD_DENY.CUTOFF;
  const build = sim.world.defense.build;
  if (code !== BUILD_DENY.OK) { deny(sim, m, code, build.types[type] ? type : -1, BUILD_OP.BUILD); return; }
  const T = build.types[type];
  const s = st.list[freeSlot(st)];
  s.active = true;
  s.id = st.nextId++;
  s.type = type; s.kind = T.kind; s.owner = i;
  s.rot = place.rot; s.x = place.x; s.z = place.z; s.hw = place.hw; s.hd = place.hd; s.h = T.h;
  s.maxHp = T.hp;
  s.hp = T.hp * sim.rules.defense.build.startHpShare;
  s.cost = T.cost;
  s.done = false; s.progress = 0; s.builder = i;
  s.aimYaw = m.legYaw; s.target = -1; s.fireTimer = 0; s.beamOn = false; s.hitTick = -1;
  s.thinkTimer = (sim.rules.defense.build.turretThinkSeconds * (s.slot % 4)) / 4;   // staggered
  st.active++;
  st.counts[i * st.groups + T.group]++;
  spendPoints(sim, i, T.cost);
  addBox(sim, s);
  m.work = WORK.BUILD;
  m.workSlot = s.slot;
  let e = sim.events.push(EV.BUILD_START, i, s.slot, type, s.x, 0, s.z);
  if (e) e.u = s.id;
  e = sim.events.push(EV.WORK_START, i, s.slot, WORK.BUILD, m.x, 0, m.z);
}

function demolish(sim, m, slot) {
  const st = sim.structures;
  const s = Number.isInteger(slot) && slot >= 0 && slot < st.list.length ? st.list[slot] : null;
  const build = sim.world.defense.build;
  let code = BUILD_DENY.OK;
  if (sim.winnerTeam >= 0) code = BUILD_DENY.ROUND;   // review D2: a decided round keeps its score
  else if (!m.alive) code = BUILD_DENY.DEAD;
  else if (!s || !s.active) code = BUILD_DENY.NO_TARGET;
  else if (s.owner !== m.index) code = BUILD_DENY.NOT_OWNER;
  else if (distToBox(m.x, m.z, s.box) > build.placeMax) code = BUILD_DENY.FAR;
  if (code !== BUILD_DENY.OK) { deny(sim, m, code, s ? s.type : -1, BUILD_OP.DEMOLISH); return; }
  const back = s.done ? s.cost * build.refundShare : s.cost;
  if (s.builder >= 0) stopBuilder(sim, s, WORK_END.PLAYER);
  removeStructure(sim, s, REMOVE_REASON.DEMOLISHED, back);
  addPoints(sim, m.index, back, POINTS_REASON.REFUND);
}

function startRepair(sim, m, slot) {
  const st = sim.structures;
  const s = Number.isInteger(slot) && slot >= 0 && slot < st.list.length ? st.list[slot] : null;
  const build = sim.world.defense.build;
  let code = BUILD_DENY.OK;
  if (sim.winnerTeam >= 0) code = BUILD_DENY.ROUND;   // review D2
  else if (!m.alive) code = BUILD_DENY.DEAD;
  else if (!s || !s.active) code = BUILD_DENY.NO_TARGET;
  else if (!s.done) code = BUILD_DENY.NOT_DONE;
  else if (s.hp >= s.maxHp - EPS) code = BUILD_DENY.FULL_HP;
  else if (distToBox(m.x, m.z, s.box) > build.repair.range) code = BUILD_DENY.FAR;
  else if (build.repair.costShare > 0 && !(sim.defense.points[m.index] > EPS)) code = BUILD_DENY.POINTS;   // review D9
  else if (m.work !== WORK.NONE || m.servicing) code = BUILD_DENY.BUSY;
  if (code !== BUILD_DENY.OK) { deny(sim, m, code, s ? s.type : -1, BUILD_OP.REPAIR); return; }
  m.work = WORK.REPAIR;
  m.workSlot = s.slot;
  sim.events.push(EV.WORK_START, m.index, s.slot, WORK.REPAIR, m.x, 0, m.z);
}

/** Ends the mech's work; an unfinished own build goes with a full refund (interrupted) */
function endWork(sim, m, reason) {
  const kind = m.work;
  const slot = m.workSlot;
  m.work = WORK.NONE;
  m.workSlot = -1;
  const e = sim.events.push(EV.WORK_END, m.index, reason, kind, m.x, 0, m.z);
  if (e) e.d = slot;
  if (kind !== WORK.BUILD || slot < 0) return;
  const s = sim.structures.list[slot];
  if (!s.active || s.builder !== m.index || s.done) return;
  s.builder = -1;
  removeStructure(sim, s, REMOVE_REASON.INTERRUPTED, s.cost);
  addPoints(sim, m.index, s.cost, POINTS_REASON.REFUND);
}

/**
 * [C78] Ends mech i's work now with `reason` if it has one (an unfinished own build: removed + full refund, as endWork).
 * upgrades.js wipeOnDeath calls it before it zeroes the points, so the refund of the death tick is wiped too.
 */
export function endWorkOf(sim, i, reason) {
  const m = sim.mechs[i];
  if (sim.structures && m && m.work !== WORK.NONE) endWork(sim, m, reason);
}

/** The builder of s stops (structure finished / removed): its work ends with `reason`, no refund here */
function stopBuilder(sim, s, reason) {
  const b = s.builder;
  s.builder = -1;
  if (b < 0) return;
  const m = sim.mechs[b];
  if (m.work !== WORK.BUILD || m.workSlot !== s.slot) return;
  m.work = WORK.NONE;
  m.workSlot = -1;
  const e = sim.events.push(EV.WORK_END, b, reason, WORK.BUILD, m.x, 0, m.z);
  if (e) e.d = s.slot;
}

// ------------------------------------------------------------------------------------------------ per tick

/** Build progress and repairs (end of the tick: the bodies, monsters and shots of this tick are done) */
export function stepWork(sim, dt) {
  const st = sim.structures;
  if (!st) return;
  const build = sim.world.defense.build;
  const startShare = sim.rules.defense.build.startHpShare;
  const mechs = sim.mechs;
  const pts = sim.defense.points;
  for (let i = 0; i < mechs.length; i++) {
    const m = mechs[i];
    if (m.work === WORK.NONE) continue;
    if (!m.alive) { endWork(sim, m, WORK_END.DEAD); continue; }
    if (sim.winnerTeam >= 0) { endWork(sim, m, WORK_END.ROUND); continue; }
    const s = st.list[m.workSlot];
    if (m.work === WORK.BUILD) {
      if (!s.active || s.builder !== i) { endWork(sim, m, WORK_END.LOST); continue; }
      const T = build.types[s.type];
      const share = dt / T.buildSeconds;
      s.progress += share;
      s.hp += s.maxHp * (1 - startShare) * share;
      if (s.hp > s.maxHp) s.hp = s.maxHp;
      if (s.progress >= 1 - EPS) {
        if (s.progress < 1) s.hp += s.maxHp * (1 - startShare) * (1 - s.progress);   // the rounding rest: undamaged = exactly maxHp
        if (s.hp > s.maxHp) s.hp = s.maxHp;
        s.progress = 1;
        s.done = true;
        stopBuilder(sim, s, WORK_END.DONE);
        const e = sim.events.push(EV.STRUCTURE_DONE, s.slot, s.owner, s.type, s.x, 0, s.z);
        if (e) e.u = s.id;
      }
      continue;
    }
    // repair
    if (!s.active || !s.done) { endWork(sim, m, WORK_END.LOST); continue; }
    if (distToBox(m.x, m.z, s.box) > build.repair.range) { endWork(sim, m, WORK_END.RANGE); continue; }
    if (s.hp >= s.maxHp - EPS) { endWork(sim, m, WORK_END.DONE); continue; }
    const T = build.types[s.type];
    const perHp = (T.cost / s.maxHp) * build.repair.costShare;
    let gain = build.repair.rate * s.maxHp * dt;
    if (gain > s.maxHp - s.hp) gain = s.maxHp - s.hp;
    let cost = gain * perHp;
    if (cost > pts[i]) { gain = pts[i] / perHp; cost = pts[i]; }
    if (cost > 0) spendPoints(sim, i, cost);
    s.hp += gain;
    if (s.hp >= s.maxHp - EPS) { s.hp = s.maxHp; endWork(sim, m, WORK_END.DONE); continue; }
    if (perHp > 0 && !(pts[i] > EPS)) endWork(sim, m, WORK_END.NO_POINTS);
  }
}

/** Turrets and the flow field rebuild (ArenaSim, after the monsters moved, before the mechs fire) */
export function stepStructures(sim, dt) {
  const st = sim.structures;
  if (!st) return;
  stepFlowJob(sim);
  if (st.active === 0) return;
  const types = sim.world.defense.build.types;
  const list = st.list;
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    if (s.active && s.kind === STRUCTURE_KIND.TURRET) stepTurret(sim, s, types[s.type], dt);
  }
}

// ------------------------------------------------------------------------------------------------ turrets

function beamOff(sim, s) {
  if (!s.beamOn) return;
  s.beamOn = false;
  const e = sim.events.push(EV.TURRET_BEAM, s.slot, 0, 0, s.x, s.h, s.z);
  if (e) e.u = s.id;
}

/**
 * Ray from the turret's muzzle to (tx, ty, tz) into `hit`, past its own box (lowered under the ground for the cast, so
 * a monster right at its foot is still seen; restored at once - nothing else runs meanwhile)
 */
function turretRay(sim, s, T, tx, ty, tz, team) {
  const b = s.box;
  b.minY = HIDDEN_MIN_Y; b.maxY = HIDDEN_MAX_Y;
  castSegment(sim, s.x, T.muzzleY, s.z, tx, ty, tz, team, hit);
  b.minY = 0; b.maxY = s.h;
}

/** Nearest living monster in range with a free line of sight (bossFirst: a boss before any other) */
function pickTarget(sim, s, T) {
  const list = sim.monsters.list;
  const share = sim.rules.defense.build.turretAimHeightShare;
  const r2 = T.range * T.range;
  let best = -1, bestD = Infinity, bestBoss = false;
  for (let i = 0; i < list.length; i++) {
    const m = list[i];
    if (!m.alive) continue;
    const boss = T.bossFirst && m.boss;
    if (bestBoss && !boss) continue;
    const dx = m.x - s.x, dz = m.z - s.z;
    const d = dx * dx + dz * dz;
    if (d > r2 || (d >= bestD && boss === bestBoss)) continue;
    turretRay(sim, s, T, m.x, m.height * share, m.z, TEAM.NONE);
    if (hit.surface !== SURFACE.NONE) continue;
    best = i; bestD = d; bestBoss = boss;
  }
  return best;
}

function stepTurret(sim, s, T, dt) {
  if (!s.done || sim.winnerTeam >= 0) { s.target = -1; beamOff(sim, s); return; }
  const B = sim.rules.defense.build;
  s.thinkTimer -= dt;
  if (s.thinkTimer <= 0) {
    s.thinkTimer += B.turretThinkSeconds;
    s.target = pickTarget(sim, s, T);
  }
  const list = sim.monsters.list;
  let m = s.target >= 0 ? list[s.target] : null;
  if (m && !m.alive) { s.target = -1; m = null; }
  if (m) {
    const dx = m.x - s.x, dz = m.z - s.z;
    if (dx * dx + dz * dz > T.range * T.range) { s.target = -1; m = null; }
  }
  if (s.fireTimer > 0) s.fireTimer = s.fireTimer > dt ? s.fireTimer - dt : 0;
  if (!m) { beamOff(sim, s); return; }
  const want = yawOf(m.x - s.x, m.z - s.z);
  s.aimYaw = approachAngle(s.aimYaw, want, T.turnRate * dt);
  const off = angleDiff(s.aimYaw, want);
  if (off > B.turretFireConeDeg * DEG_TO_RAD || off < -B.turretFireConeDeg * DEG_TO_RAD) { beamOff(sim, s); return; }
  const ty = m.height * B.turretAimHeightShare;
  const team = sim.mechs[s.owner].team;
  if (T.beam) {
    turretRay(sim, s, T, m.x, ty, m.z, team);
    if (hit.surface !== SURFACE.MONSTER) { beamOff(sim, s); return; }
    if (!s.beamOn) {
      s.beamOn = true;
      const e = sim.events.push(EV.TURRET_BEAM, s.slot, 1, 0, s.x, T.muzzleY, s.z);
      if (e) e.u = s.id;
    }
    s.beamX = hit.x; s.beamY = hit.y; s.beamZ = hit.z;
    sim.events.flags = EV_FLAG.BEAM;
    damageMonster(sim, hit.index, T.dps * dt, -1, hit.x, hit.y, hit.z, 0, s.slot);
    sim.events.flags = 0;
    return;
  }
  if (s.fireTimer > 0) return;
  s.fireTimer = T.fireInterval;
  turretRay(sim, s, T, m.x, ty, m.z, team);
  const victim = hit.surface === SURFACE.MONSTER ? hit.index : -1;
  const hx = hit.x, hy = hit.y, hz = hit.z;
  const e = sim.events.push(EV.TURRET_FIRE, s.slot, victim, victim >= 0 ? T.damage : 0, hx, hy, hz);
  if (e) e.u = s.id;
  if (victim >= 0) damageMonster(sim, victim, T.damage, -1, hx, hy, hz, 0, s.slot);
}

// ------------------------------------------------------------------------------------------------ damage / removal

/**
 * Damage to structure `slot` from monster `monster` (slot, -1 = a projectile) at (x, y, z). At 0 HP it is destroyed
 * (no refund, also under construction). A decided round keeps everything.
 */
export function damageStructure(sim, slot, amount, monster, x, y, z) {
  const s = sim.structures?.list[slot];
  if (!s || !s.active || !(amount > 0) || sim.winnerTeam >= 0) return false;
  s.hp -= amount;
  s.hitTick = sim.tick;
  let e = sim.events.push(EV.STRUCTURE_HIT, slot, monster, amount, x, y, z);
  if (e) e.u = s.id;
  if (s.hp > 0) return false;
  s.hp = 0;
  e = sim.events.push(EV.STRUCTURE_DESTROYED, slot, s.owner, s.type, s.x, 0, s.z);
  if (e) e.u = s.id;
  if (s.builder >= 0) stopBuilder(sim, s, WORK_END.LOST);
  removeStructure(sim, s, -1, 0);
  return true;
}

/** Structure of an obstacle box hit (raycast hit.index into world.arena.obstacles), -1 = a static obstacle */
export function structureOfObstacle(sim, index) {
  const o = sim.world.arena.obstacles[index];
  return o && o.structure !== undefined ? o.structure : -1;
}

/** Takes s away (reason REMOVE_REASON: event STRUCTURE_REMOVED with `back` points; -1 = destroyed, event sent before) */
function removeStructure(sim, s, reason, back) {
  const st = sim.structures;
  beamOff(sim, s);
  s.active = false;   // before removeBox: the flow cell costs are summed over the active structures
  removeBox(sim, s);
  st.counts[s.owner * st.groups + sim.world.defense.build.types[s.type].group]--;
  s.builder = -1;
  s.target = -1;
  st.active--;
  const mons = sim.monsters.list;   // monsters going for it forget it (monsters.js)
  for (let i = 0; i < mons.length; i++) if (mons[i].structure === s.slot) mons[i].structure = -1;
  if (reason >= 0) {
    const e = sim.events.push(EV.STRUCTURE_REMOVED, s.slot, reason, back, s.x, 0, s.z);
    if (e) { e.d = s.owner; e.u = s.id; }
  }
}

// ------------------------------------------------------------------------------------------------ boxes, costs

function addBox(sim, s) {
  const b = s.box;
  b.minX = s.x - s.hw; b.maxX = s.x + s.hw; b.minZ = s.z - s.hd; b.maxZ = s.z + s.hd;
  b.minY = 0; b.maxY = s.h;
  sim.world.arena.obstacles.push(b);
  navMark(sim.structures.nav, b, 1);
  changed(sim);
}

function removeBox(sim, s) {
  const obs = sim.world.arena.obstacles;
  const st = sim.structures;
  for (let i = st.base; i < obs.length; i++) {
    if (obs[i] !== s.box) continue;
    obs[i] = obs[obs.length - 1];
    obs.length--;
    navMark(st.nav, s.box, -1);
    changed(sim);
    return;
  }
}

/** The structures changed: costs of the flow cells again, rebuild wanted, versions up */
function changed(sim) {
  const st = sim.structures;
  st.version++;
  sim.monsters.mechFlow.version++;
  st.job.dirty = true;
  const flow = sim.world.defense.flow;
  const cost = st.cellCost;
  cost.fill(0);
  const clr = sim.rules.defense.flowClearance;
  const perHp = sim.rules.defense.build.flowCostPerHp;
  const cols = flow.cols, cell = flow.cell, origin = flow.origin;
  const list = st.list;
  for (let k = 0; k < list.length; k++) {
    const s = list[k];
    if (!s.active) continue;
    const b = s.box;
    const v = s.maxHp * perHp;
    const c0 = clampCell(Math.floor((b.minX - clr - origin) / cell), cols);
    const c1 = clampCell(Math.floor((b.maxX + clr - origin) / cell), cols);
    const r0 = clampCell(Math.floor((b.minZ - clr - origin) / cell), cols);
    const r1 = clampCell(Math.floor((b.maxZ + clr - origin) / cell), cols);
    for (let r = r0; r <= r1; r++) {
      const z = origin + (r + 0.5) * cell;
      if (z <= b.minZ - clr || z >= b.maxZ + clr) continue;
      for (let c = c0; c <= c1; c++) {
        const x = origin + (c + 0.5) * cell;
        if (x <= b.minX - clr || x >= b.maxX + clr) continue;
        cost[r * cols + c] += v;
      }
    }
  }
}

const clampCell = (c, cols) => (c < 0 ? 0 : c >= cols ? cols - 1 : c);

// ------------------------------------------------------------------------------------------------ flow field rebuild

function createFlowJob(sim, flow) {
  const n = flow.cols * flow.cols;
  const goal = [];
  for (let i = 0; i < n; i++) if (flow.dist[i] === 0) goal.push(i);
  const core = sim.world.defense.core;
  const cap = n * HEAP_PER_CELL + flow.cols;
  return {
    phase: JOB_IDLE, dirty: false, size: 0, cursor: 0, startTick: 0,
    lastTicks: 0,                                   // ticks the last rebuild took (debug / note)
    dist: new Float32Array(n), dirX: new Float32Array(n), dirZ: new Float32Array(n),   // back buffers
    heapK: new Float32Array(cap), heapV: new Int32Array(cap),
    baseDist: Float32Array.from(flow.dist), baseDirX: Float32Array.from(flow.dirX), baseDirZ: Float32Array.from(flow.dirZ),
    goal: Int32Array.from(goal),
    coreX: core.x, coreZ: core.z,
  };
}

function heapPush(job, size, key, val) {
  const k = job.heapK, v = job.heapV;
  if (size >= k.length) return size;   // cannot happen with HEAP_PER_CELL entries per cell
  let i = size;
  while (i > 0) {
    const p = (i - 1) >> 1;
    if (k[p] <= key) break;
    k[i] = k[p]; v[i] = v[p];
    i = p;
  }
  k[i] = key; v[i] = val;
  return size + 1;
}

function heapPop(job, size) {
  const k = job.heapK, v = job.heapV;
  const n = size - 1;
  const lastK = k[n], lastV = v[n];
  if (n > 0) {
    let i = 0;
    for (;;) {
      const l = i * 2 + 1;
      if (l >= n) break;
      const r = l + 1;
      const c = r < n && k[r] < k[l] ? r : l;
      if (k[c] >= lastK) break;
      k[i] = k[c]; v[i] = v[c];
      i = c;
    }
    k[i] = lastK; v[i] = lastV;
  }
  return n;
}

function cellFree(blocked, cols, c, r) {
  return c >= 0 && r >= 0 && c < cols && r < cols && blocked[r * cols + c] === 0;
}

function canStep(blocked, cols, c, r, k) {
  const nc = c + NB_C[k], nr = r + NB_R[k];
  if (!cellFree(blocked, cols, nc, nr)) return false;
  return k < STRAIGHT || (cellFree(blocked, cols, nc, r) && cellFree(blocked, cols, c, nr));
}

/** One tick of the rebuild: start (after a change), Dijkstra pops, directions, swap into world.defense.flow */
function stepFlowJob(sim) {
  const job = sim.structures.job;
  if (job.dirty) {   // (re)start from scratch: the goal cells of the base field
    job.dirty = false;
    job.dist.fill(Infinity);
    job.size = 0;
    for (let i = 0; i < job.goal.length; i++) {
      job.dist[job.goal[i]] = 0;
      job.size = heapPush(job, job.size, 0, job.goal[i]);
    }
    job.phase = JOB_DIJKSTRA;
    job.cursor = 0;
    job.startTick = sim.tick;
  }
  if (job.phase === JOB_IDLE) return;
  const flow = sim.world.defense.flow;
  const B = sim.rules.defense.build;
  const cols = flow.cols, blocked = flow.blocked, cost = sim.structures.cellCost;
  const dist = job.dist;
  if (job.phase === JOB_DIJKSTRA) {
    let budget = B.flowPopsPerTick;
    while (job.size > 0 && budget > 0) {
      budget--;
      const i = job.heapV[0];
      const d0 = job.heapK[0];
      job.size = heapPop(job, job.size);
      const d = dist[i];
      if (d0 > d + EPS) continue;   // stale entry
      const c = i % cols, r = (i - c) / cols;
      for (let k = 0; k < 8; k++) {
        if (!canStep(blocked, cols, c, r, k)) continue;
        const j = (r + NB_R[k]) * cols + (c + NB_C[k]);
        const nd = d + (k < STRAIGHT ? 1 : SQRT2) + cost[j];
        if (nd < dist[j] - EPS) { dist[j] = nd; job.size = heapPush(job, job.size, nd, j); }
      }
    }
    if (job.size > 0) return;
    job.phase = JOB_DIRS;
    job.cursor = 0;
    return;
  }
  // directions (as defenseWorld.js buildFlow; blocked cells keep the base field's way out)
  const n = cols * cols;
  const end = Math.min(n, job.cursor + B.flowDirCellsPerTick);
  const dirX = job.dirX, dirZ = job.dirZ;
  const cell = flow.cell, origin = flow.origin;
  for (let i = job.cursor; i < end; i++) {
    if (blocked[i]) { dirX[i] = job.baseDirX[i]; dirZ[i] = job.baseDirZ[i]; continue; }
    const c = i % cols, r = (i - c) / cols;
    const di = dist[i];
    let best = -1;
    if (di !== 0 && di !== Infinity) {
      let bestD = di;
      for (let k = 0; k < 8; k++) {
        if (!canStep(blocked, cols, c, r, k)) continue;
        const dj = dist[(r + NB_R[k]) * cols + (c + NB_C[k])];
        if (dj < bestD - EPS) { bestD = dj; best = k; }
      }
    }
    if (best < 0) {   // the goal ring / unreachable: straight at the building
      const dx = job.coreX - (origin + (c + 0.5) * cell), dz = job.coreZ - (origin + (r + 0.5) * cell);
      const l = Math.sqrt(dx * dx + dz * dz);
      dirX[i] = l > EPS ? dx / l : 0;
      dirZ[i] = l > EPS ? dz / l : 0;
      continue;
    }
    const l = best < STRAIGHT ? 1 : SQRT2;
    dirX[i] = NB_C[best] / l;
    dirZ[i] = NB_R[best] / l;
  }
  job.cursor = end;
  if (end < n) return;
  // done: swap the buffers into the live field
  let t = flow.dist; flow.dist = job.dist; job.dist = t;
  t = flow.dirX; flow.dirX = job.dirX; job.dirX = t;
  t = flow.dirZ; flow.dirZ = job.dirZ; job.dirZ = t;
  job.phase = JOB_IDLE;
  job.lastTicks = sim.tick - job.startTick + 1;
}

/** Rebuild of the monster flow field still running (tests / debug) */
export const flowRebuilding = (sim) => !!sim.structures && (sim.structures.job.phase !== JOB_IDLE || sim.structures.job.dirty);

// ------------------------------------------------------------------------------------------------ mech grid

/**
 * The mech grid of a Defense world (defense.js createDefense, every Defense match - also with building off: the bots
 * walk round the map's walls along it, C75 QA). sim.mechNav; createStructures shares it (structure counts).
 */
export function createMechNav(sim) {
  return createNav(sim);
}

function createNav(sim) {
  const B = sim.rules.defense.build;
  const half = sim.world.arena.half;
  const cell = B.navCell;
  const cols = Math.max(1, Math.ceil((2 * half) / cell));
  const n = cols * cols;
  const origin = -half;
  const mechR = sim.rules.mech.radius;
  const clear = mechR * B.navClearanceShare;
  const blocked = new Uint8Array(n);
  const obs = sim.world.arena.obstacles;   // static only here (no structure yet), the building's box included
  const lim = half - mechR;
  for (let r = 0; r < cols; r++) {
    const z = origin + (r + 0.5) * cell;
    for (let c = 0; c < cols; c++) {
      const x = origin + (c + 0.5) * cell;
      const i = r * cols + c;
      if (x < -lim || x > lim || z < -lim || z > lim) { blocked[i] = 1; continue; }
      for (let k = 0; k < obs.length; k++) {
        const o = obs[k];
        if (x > o.minX - clear && x < o.maxX + clear && z > o.minZ - clear && z < o.maxZ + clear) { blocked[i] = 1; break; }
      }
    }
  }
  const nav = {
    cell, cols, origin, clear, blocked,
    count: new Uint16Array(n),          // structures covering the cell (grown by clear)
    mark: new Int32Array(n), gen: 0,    // flood fill marks (generation)
    queue: new Int32Array(n),
    goal: null, need: null,
  };
  // the building: free cells within clear + navGoalCells cells of its footprint ([C105] world.defense.goal = the building in
  // Defense, the box round the arena's centre in Monster Hunter)
  const core = sim.world.defense.goal;
  const g = clear + B.navGoalCells * cell;
  const goal = [];
  for (let i = 0; i < n; i++) {
    if (blocked[i]) continue;
    const c = i % cols, r = (i - c) / cols;
    if (distToBox(origin + (c + 0.5) * cell, origin + (r + 0.5) * cell, core) <= g) goal.push(i);
  }
  nav.goal = Int32Array.from(goal);
  // must stay connected: every mech spawn and no-build zone centre that reaches the building without structures
  const need = [];
  const gen = navFlood(nav);
  const addNeed = (x, z) => {
    const i = navNearFree(nav, x, z);
    if (i >= 0 && nav.mark[i] === gen && !need.includes(i)) need.push(i);
  };
  for (let i = 0; i < sim.mechs.length; i++) addNeed(sim.mechs[i].spawn.x, sim.mechs[i].spawn.z);
  const zones = sim.world.defense.build?.noBuild ?? [];
  for (let i = 0; i < zones.length; i++) addNeed((zones[i].minX + zones[i].maxX) / 2, (zones[i].minZ + zones[i].maxZ) / 2);
  nav.need = Int32Array.from(need);
  return nav;
}

function navCellOf(nav, x, z) {
  const c = clampCell(Math.floor((x - nav.origin) / nav.cell), nav.cols);
  const r = clampCell(Math.floor((z - nav.origin) / nav.cell), nav.cols);
  return r * nav.cols + c;
}

const navFree = (nav, i) => nav.blocked[i] === 0 && nav.count[i] === 0;

/** The free cell at (x, z), or the nearest free one within SEED_RINGS rings (row order), -1 = none */
function navNearFree(nav, x, z) {
  const i0 = navCellOf(nav, x, z);
  if (navFree(nav, i0)) return i0;
  const cols = nav.cols;
  const c0 = i0 % cols, r0 = (i0 - c0) / cols;
  for (let ring = 1; ring <= SEED_RINGS; ring++) {
    for (let r = r0 - ring; r <= r0 + ring; r++) {
      for (let c = c0 - ring; c <= c0 + ring; c++) {
        if (r < 0 || c < 0 || r >= cols || c >= cols) continue;
        if (Math.max(Math.abs(r - r0), Math.abs(c - c0)) !== ring) continue;
        const i = r * cols + c;
        if (navFree(nav, i)) return i;
      }
    }
  }
  return -1;
}

/** Adds (+1) / removes (-1) box b grown by the mech clearance to the cell counts */
function navMark(nav, b, delta) {
  const cols = nav.cols, cell = nav.cell, origin = nav.origin, clr = nav.clear;
  const c0 = clampCell(Math.floor((b.minX - clr - origin) / cell), cols);
  const c1 = clampCell(Math.floor((b.maxX + clr - origin) / cell), cols);
  const r0 = clampCell(Math.floor((b.minZ - clr - origin) / cell), cols);
  const r1 = clampCell(Math.floor((b.maxZ + clr - origin) / cell), cols);
  for (let r = r0; r <= r1; r++) {
    const z = origin + (r + 0.5) * cell;
    if (z <= b.minZ - clr || z >= b.maxZ + clr) continue;
    for (let c = c0; c <= c1; c++) {
      const x = origin + (c + 0.5) * cell;
      if (x <= b.minX - clr || x >= b.maxX + clr) continue;
      nav.count[r * cols + c] += delta;
    }
  }
}

/** Flood fill (4 neighbours) from the building's cells over free cells; returns its generation (mark === gen = reached) */
function navFlood(nav) {
  const gen = ++nav.gen;
  const mark = nav.mark, queue = nav.queue, cols = nav.cols;
  let head = 0, tail = 0;
  for (let k = 0; k < nav.goal.length; k++) {
    const i = nav.goal[k];
    if (!navFree(nav, i) || mark[i] === gen) continue;
    mark[i] = gen;
    queue[tail++] = i;
  }
  while (head < tail) {
    const i = queue[head++];
    const c = i % cols, r = (i - c) / cols;
    for (let k = 0; k < STRAIGHT; k++) {
      const nc = c + NB_C[k], nr = r + NB_R[k];
      if (nc < 0 || nr < 0 || nc >= cols || nr >= cols) continue;
      const j = nr * cols + nc;
      if (mark[j] === gen || !navFree(nav, j)) continue;
      mark[j] = gen;
      queue[tail++] = j;
    }
  }
  return gen;
}

/** Would footprint p (createPlace) cut a spawn / no-build zone off the building? The grid is put back after. */
function cutsOff(sim, p) {
  const nav = sim.structures.nav;
  if (nav.need.length === 0) return false;
  navMark(nav, p, 1);
  const gen = navFlood(nav);
  navMark(nav, p, -1);
  for (let k = 0; k < nav.need.length; k++) if (nav.mark[nav.need[k]] !== gen) return true;
  return false;
}

// ------------------------------------------------------------------------------------------------ bots

/**
 * First structure whose box grown by r lies on the ground segment (x0, z0) -> (x1, z1), -1 = none (slab test).
 * Bots: a structure in the way -> follow the nav field (navDirection) instead of walking straight.
 */
export function structureInWay(sim, x0, z0, x1, z1, r) {
  const st = sim.structures;
  if (!st || st.active === 0) return -1;
  const list = st.list;
  for (let k = 0; k < list.length; k++) {
    const s = list[k];
    if (s.active && segmentHitsBox(s.box, x0, z0, x1, z1, r)) return k;
  }
  return -1;
}

/**
 * Is any obstacle (a map box, the building, a structure) grown by r on the ground segment (x0, z0) -> (x1, z1)? Bots
 * (DefenseBrain): then they follow the mech grid (navDirection) - C75 QA: one corner detour (navigation.js detourPoint)
 * does not get them out of the walled squares of the Forefield map.
 */
export function wayBlocked(sim, x0, z0, x1, z1, r) {
  const obs = sim.world.arena.obstacles;
  for (let k = 0; k < obs.length; k++) if (segmentHitsBox(obs[k], x0, z0, x1, z1, r)) return true;
  return false;
}

/** Slab test: does box b grown by r cross the ground segment (x0, z0) -> (x1, z1)? */
function segmentHitsBox(b, x0, z0, x1, z1, r) {
  const dx = x1 - x0, dz = z1 - z0;
  let t0 = 0, t1 = 1;
  if (Math.abs(dx) < EPS) {
    if (x0 <= b.minX - r || x0 >= b.maxX + r) return false;
  } else {
    let a = (b.minX - r - x0) / dx, c = (b.maxX + r - x0) / dx;
    if (a > c) { const t = a; a = c; c = t; }
    if (a > t0) t0 = a;
    if (c < t1) t1 = c;
    if (t0 > t1) return false;
  }
  if (Math.abs(dz) < EPS) {
    if (z0 <= b.minZ - r || z0 >= b.maxZ + r) return false;
  } else {
    let a = (b.minZ - r - z0) / dz, c = (b.maxZ + r - z0) / dz;
    if (a > c) { const t = a; a = c; c = t; }
    if (a > t0) t0 = a;
    if (c < t1) t1 = c;
    if (t0 > t1) return false;
  }
  return true;
}

/** A bot's own detour field over the Defense mech grid (allocate once per brain; null = not a Defense world) */
export function createNavField(sim) {
  const nav = sim.mechNav;
  if (!nav) return null;
  return { dist: new Int32Array(nav.cols * nav.cols), goal: -1, version: -1, builtTick: -1 };
}

/** Round start (DefenseBrain.reset): no field (built again on first use) - the tick starts from 0 again */
export function resetNavField(f) {
  if (!f) return;
  f.goal = -1; f.version = -1; f.builtTick = -1;
}

function buildNavField(nav, f, goal) {
  const dist = f.dist, queue = nav.queue, cols = nav.cols;
  dist.fill(-1);
  let head = 0, tail = 0;
  dist[goal] = 0;
  queue[tail++] = goal;
  while (head < tail) {
    const i = queue[head++];
    const c = i % cols, r = (i - c) / cols;
    for (let k = 0; k < STRAIGHT; k++) {
      const nc = c + NB_C[k], nr = r + NB_R[k];
      if (nc < 0 || nr < 0 || nc >= cols || nr >= cols) continue;
      const j = nr * cols + nc;
      if (dist[j] >= 0 || !navFree(nav, j)) continue;
      dist[j] = dist[i] + 1;
      queue[tail++] = j;
    }
  }
}

/**
 * Direction (unit, into out { x, z }) from (x, z) towards the goal (gx, gz) round the structures, along the bot's field
 * f (createNavField; rebuilt when the goal cell or the structures changed, at most every navRefreshSeconds). Returns
 * false when the field gives no way (no structures, goal unreachable, already there): the caller walks as before.
 */
export function navDirection(sim, f, x, z, gx, gz, out) {
  const nav = sim.mechNav;
  if (!nav || !f) return false;
  const version = sim.structures ? sim.structures.version : 0;
  const goal = navNearFree(nav, gx, gz);
  if (goal < 0) return false;
  const refresh = Math.max(1, Math.round(sim.rules.defense.build.navRefreshSeconds * sim.hz));
  if ((goal !== f.goal || f.version !== version) && (f.builtTick < 0 || sim.tick - f.builtTick >= refresh)) {
    buildNavField(nav, f, goal);
    f.goal = goal;
    f.version = version;
    f.builtTick = sim.tick;
  }
  if (f.goal < 0) return false;
  const cols = nav.cols;
  const i = navCellOf(nav, x, z);
  const c = i % cols, r = (i - c) / cols;
  const di = f.dist[i];
  let best = -1, bestD = di >= 0 ? di : 0x7fffffff;
  for (let k = 0; k < 8; k++) {
    const nc = c + NB_C[k], nr = r + NB_R[k];
    if (nc < 0 || nr < 0 || nc >= cols || nr >= cols) continue;
    const dj = f.dist[nr * cols + nc];
    if (dj < 0) continue;
    if (k >= STRAIGHT && (f.dist[r * cols + nc] < 0 || f.dist[nr * cols + c] < 0)) continue;   // no corner cutting
    if (dj < bestD) { bestD = dj; best = k; }
  }
  if (best < 0) return false;
  const tx = nav.origin + (c + NB_C[best] + 0.5) * nav.cell - x;
  const tz = nav.origin + (r + NB_R[best] + 0.5) * nav.cell - z;
  const l = Math.sqrt(tx * tx + tz * tz);
  if (l < EPS) return false;
  out.x = tx / l; out.z = tz / l;
  return true;
}

/** Bot field state for the brain's hash */
export function hashNavField(f, add) {
  if (!f) return;
  add(f.goal); add(f.version); add(f.builtTick);
}

// ------------------------------------------------------------------------------------------------ hash / network

/** State hash part (ArenaSim.stateHash's add) */
export function hashStructures(sim, add) {
  const st = sim.structures;
  add(st.nextId); add(st.active); add(st.version);
  for (let i = 0; i < st.counts.length; i++) add(st.counts[i]);
  const job = st.job;
  add(job.phase); add(job.dirty ? 1 : 0); add(job.size); add(job.cursor);
  for (let i = 0; i < st.list.length; i++) {
    const s = st.list[i];
    if (!s.active) continue;
    add(s.id); add(s.type); add(s.owner); add(s.x); add(s.z); add(s.rot); add(s.hp); add(s.done ? 1 : 0);
    add(s.progress); add(s.builder); add(s.aimYaw); add(s.target); add(s.thinkTimer); add(s.fireTimer);
    add(s.beamOn ? 1 : 0);
  }
}

/**
 * Network client (NetMirror): the snapshot's structures into the mirror (boxes in / out of the obstacles, the mech grid
 * and the limit counts follow; no events, no flow rebuild - the client has no monster logic). b.structures[slot] =
 * { active, id, type, owner, x, z, rot, hp, done, progress, builder, aimYaw, target, beamOn, beamX, beamY, beamZ }.
 */
export function mirrorStructures(sim, b) {
  const st = sim.structures;
  if (!st) return;
  const types = sim.world.defense.build.types;
  const list = st.list;
  let active = 0;
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    const q = i < b.structureCap ? b.structures[i] : null;
    const want = !!(q && q.active && types[q.type]);
    if (s.active && (!want || s.id !== q.id || s.type !== q.type || s.x !== q.x || s.z !== q.z || s.rot !== q.rot)) {
      s.active = false;
      removeBox(sim, s);
    }
    if (!want) { s.active = false; s.beamOn = false; continue; }
    const T = types[q.type];
    if (!s.active) {
      s.active = true;
      s.id = q.id; s.type = q.type; s.kind = T.kind; s.owner = q.owner;
      s.x = q.x; s.z = q.z; s.rot = q.rot & 3;
      s.hw = ((s.rot & 1) ? T.d : T.w) / 2; s.hd = ((s.rot & 1) ? T.w : T.d) / 2; s.h = T.h;
      s.maxHp = T.hp; s.cost = T.cost;
      addBox(sim, s);
    }
    s.hp = q.hp; s.done = q.done; s.progress = q.progress; s.builder = q.builder;
    s.aimYaw = q.aimYaw; s.target = q.target;
    s.beamOn = q.beamOn; s.beamX = q.beamX; s.beamY = q.beamY; s.beamZ = q.beamZ;
    active++;
  }
  st.active = active;
  st.nextId = b.structureNextId;
  st.counts.fill(0);
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    if (s.active && s.owner >= 0 && s.owner < sim.mechs.length) st.counts[s.owner * st.groups + types[s.type].group]++;
  }
}
