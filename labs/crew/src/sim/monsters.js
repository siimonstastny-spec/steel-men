// STEEL MEN: Crew - monsters of the Defense mode (block C24): light entities of the simulation, not mechs. A pool of
// world.defense.waves.maxAlive preallocated objects (no allocation per tick); a slot is reused once its monster is gone,
// the id grows per round (view / network tell a new monster from a moved one by it).
//
// Behaviour (deterministic, fixed order = slot order):
//   target   - the building (target -1) or a mech (index): a living mech within aggroRange, or one that hit the monster,
//              while it stays within aggroLose (re-checked every rules.defense.thinkSeconds, staggered by slot). A monster
//              that gets no closer to its mech for giveUpSeconds goes back to the building and ignores mechs for
//              calmSeconds (a kiting or unreachable mech never stalls a wave)
//   walk     - along the flow field to the building (defenseWorld.js); at a mech target straight when the ground between
//              them is clear (rays at groundRayHeight: low walls block), else along that mech's flow field (mechFlow.js),
//              so it goes around the building / walls. Next to the building with its mech out of reach it strikes the
//              building instead. C36 QA: near the building a melee monster walks to its own free place on a ring round
//              it (thinkRing / ringDirection), so a crowd spreads round the walls instead of queueing at one corner;
//              C48: blocked on the way there (no progress for coreSlotStuckSeconds) it goes round the crowd on the outside
//   attack   - in reach: 'windup' (visible, attack.windup s; it turns to its target) -> the strike at the start of
//              'attack' (rules.defense.strikeSeconds) -> 'recover' (attack.recover s, helpless) -> walk. Melee hits the
//              target (area attacks: every mech and the building) inside reach and attack.arcDeg in front; acid / plasma
//              fire a projectile of team TEAM.MONSTERS (ProjectilePool) at the target
//   shield   - an arm shield covering the direction blocks the strike / projectile completely (damage.js
//              damageMechByMonster); it loses only attack.shieldDrain x damage
//   spacing  - monsters push themselves apart (spatial hash), out of obstacles and out of mechs (heavy ones push mechs
//              aside instead: mech.js collideBody). C31 QA: a striking monster is anchored (those behind give way and
//              slide round it), light melee monsters keep their strike distance - mechGapMargin from every mech
//   death    - 'dying' for rules.defense.dyingSeconds (not hittable, the view plays its death), then the slot is free
//
// sim.monsters = { list, capacity, team, nextId, active, grid, mechFlow } (see createMonsterPool); monster fields: see
// createMonster.

import { EV, EV_FLAG, SURFACE } from './events.js';
import { TEAM, WEAPON_KIND } from './world.js';
import { approachAngle, yawOf } from './math.js';
import { pushCircleOutOfRect, pushCircleOutOfCircle } from './collision.js';
import { castSegment, createHit } from './raycast.js';
import { flowDirection, distToBox, STRUCTURE_KIND } from './defenseWorld.js';
import { damageMechByMonster, MONSTER_HIT } from './damage.js';
import { damageCore } from './core.js';
import { createMechFlow, resetMechFlow, stepMechFlow, mechFlowWanted, mechFlowDirection } from './mechFlow.js';
import { dropCrystal } from './crystals.js';                                                         // block C74
import { damageStructure, structureOfObstacle, structureInWay, TARGET_STRUCTURE } from './structures.js';            // block C74
import { collideBarriers } from './barriers.js';                                                    // block C75

// Block C75: the defenders' bunker (world.js prepareBunkers in Defense, barriers.js) - its light barriers are solid for
// the monsters (collide, like a mech of another team), and a mech in its hangar (the sunken floor behind the barriers) is
// no target: a monster never takes it and lets it go at its next think (shots stop on the barriers anyway).

// Block C74 (structures.js): monster.structure = a structure it goes for (slot, -1 none). A walking melee monster whose
// way runs into a structure (edge within build.blockTouch, way within acos(build.blockCos) of it) strikes it
// (strikeTarget TARGET_STRUCTURE): a wall line that closes the way is broken through, an open one is walked round (the
// flow field makes structures expensive, not blocked). A turret hitting a monster with no mech target draws it (within
// aggroLose); a boss goes for the nearest turret within its aggroRange first. Ranged monsters never attack walls (only
// turrets that drew them / a boss). Area strikes hit structures in reach too. A killed monster drops a crystal
// (build.points.byType + weakSpot when the killing hit struck a weak spot, crystals.js).

/** Monster states (monster.state) */
export const MONSTER_STATE = Object.freeze({ WALK: 0, WINDUP: 1, ATTACK: 2, RECOVER: 3, DYING: 4 });

/** monster.target / strikeTarget: the building; >= 0 = a mech index */
export const TARGET_CORE = -1;

const STUN_SNAP = 1e-6;   // [C85] stun left within this of 0 counts as over (float sums of dt)

const EPS = 1e-6;
const NONE = -1;          // empty spatial hash cell / list end
const WHIFF = -2;         // MONSTER_ATTACK.b: the strike hit nothing
const SLIDE_EPS = 0.05;   // slideRound: |sin| of the angle off "right behind" below this = no side (slot order picks one)
const NO_RING = -1;       // monster.ringS: no place on the ring round the building
const HALF_PI = Math.PI / 2;

// scratch (module constants, reused)
const dir = { x: 0, z: 0 };
const goal = { x: 0, z: 0 };   // a point on the ring round the building
const losHit = createHit();

function createMonster(slot) {
  return {
    slot,                   // index in sim.monsters.list (fixed)
    id: 0,                  // unique per round (0 = never used)
    active: false,          // the slot holds a monster (alive or dying)
    alive: false,           // living: moves, attacks, can be hit (false while dying)
    type: 0,                // index into world.defense.types
    tier: 0,                // index into world.defense.tiers
    boss: false,
    heavy: false,
    portal: -1,             // portal it came out of
    x: 0, z: 0, prevX: 0, prevZ: 0,
    yaw: 0, prevYaw: 0,     // facing (0 = -Z, positive = left)
    radius: 1, height: 1,   // from its type (hit box: an upright box radius x height)
    hp: 0, maxHp: 0,
    damage: 0,              // damage per hit (type x tier x wave growth x boss growth)
    speed: 0,               // m/s (type x tier)
    state: MONSTER_STATE.WALK,
    timer: 0,               // s left in the current state (windup / attack / recover / dying)
    target: TARGET_CORE,    // what it goes for: -1 = the building, else a mech index
    strikeTarget: TARGET_CORE,   // what the current wind-up aims at (fixed when it starts)
    direct: false,          // clear ground to its mech target at the last think (walks straight at it)
    sight: false,           // line of sight from its muzzle to the mech target (ranged monsters fire only then)
    structure: -1,          // C74: structure slot it goes for / strikes (-1 none, see the C74 note above)
    structureSight: false,  // C74: line of sight from its muzzle to that structure (ranged monsters fire only then)
    bestDist: 0,            // nearest it got to its mech target since it took it (progress check)
    stuck: 0,               // s without getting closer to the mech target (giveUpSeconds -> back to the building)
    calm: 0,                // s left of ignoring mechs after giving up on one
    anchor: false,          // striking or within strike distance of its mech: does not give way to monsters behind (C31)
    ringS: NO_RING,         // C36 QA: its place round the building (ring coordinate, ringCoord), -1 = none
    ringBest: 0,            // C48: nearest it got to its place (front-row point) since the last progress / new place
    ringStuck: 0,           // C48: s walking without getting coreSlotProgress closer to its place
    ringBlocked: 0,         // C48: times it was blocked since it took a place (1 = round the outside, more = other way round)
    ringOut: 0,             // C48: > 0 = going round the crowd on the outside, this far (centre) from the wall; 0 = front row
    thinkTimer: 0,
    hitTick: -1,            // last tick it took damage (view flash)
    lastHitBy: -1,          // mech index of the last hit
    spawnTick: -1,
    stun: 0,                // [C85] s left of an EMP stun (auxWeapons.js stunMonster): no move, no strike meanwhile
  };
}

/**
 * The pool for a Defense simulation: capacity = world.defense.waves.maxAlive. grid = spatial hash of the monster
 * spacing (rules.defense.separationCell); span = how many cells around a monster may hold an overlapping one.
 */
export function createMonsterPool(world, rules) {
  const def = world.defense;
  const R = rules.defense;
  const capacity = def.waves.maxAlive;
  const list = new Array(capacity);
  for (let i = 0; i < capacity; i++) list[i] = createMonster(i);
  let maxRadius = 0;
  for (let i = 0; i < def.types.length; i++) maxRadius = Math.max(maxRadius, def.types[i].radius);
  const half = world.arena.half;
  const cell = R.separationCell;
  const cols = Math.max(1, Math.ceil((2 * half) / cell));
  return {
    list,
    capacity,
    team: TEAM.MONSTERS,
    nextId: 1,
    active: 0,              // slots in use (alive + dying), <= capacity
    maxRadius,
    grid: { cell, cols, origin: -half, head: new Int16Array(cols * cols).fill(NONE), next: new Int16Array(capacity) },
    mechFlow: createMechFlow(world, rules, world.arena.mechSpawns.length),   // paths to the mechs (mechFlow.js)
  };
}

export function resetMonsterPool(pool) {
  for (let i = 0; i < pool.list.length; i++) {
    const m = pool.list[i];
    m.active = false; m.alive = false; m.id = 0; m.state = MONSTER_STATE.WALK; m.timer = 0;
    m.target = TARGET_CORE; m.strikeTarget = TARGET_CORE; m.direct = false; m.hitTick = -1; m.lastHitBy = -1;
    m.sight = false; m.bestDist = 0; m.stuck = 0; m.calm = 0; m.anchor = false; clearRing(m);
    m.structure = -1; m.structureSight = false;
    m.stun = 0;   // [C85]
  }
  pool.nextId = 1;
  pool.active = 0;
  resetMechFlow(pool.mechFlow);
}

/**
 * Puts a monster of type / tier at (x, z) facing yaw (portal = where it came from). hpMul / damageMul = wave and boss
 * growth on top of the type and tier. Returns the slot, or -1 when the pool is full.
 */
export function spawnMonster(sim, typeIndex, tierIndex, x, z, yaw, portal, hpMul = 1, damageMul = 1) {
  const pool = sim.monsters;
  const list = pool.list;
  let slot = -1;
  for (let i = 0; i < list.length; i++) {
    if (!list[i].active) { slot = i; break; }
  }
  if (slot < 0) return -1;
  const def = sim.world.defense;
  const R = sim.rules.defense;
  const t = def.types[typeIndex];
  const tier = def.tiers[tierIndex];
  const m = list[slot];
  m.id = pool.nextId++;
  m.active = true; m.alive = true;
  m.type = typeIndex; m.tier = tierIndex; m.boss = t.boss; m.heavy = t.heavy; m.portal = portal;
  m.x = m.prevX = x; m.z = m.prevZ = z; m.yaw = m.prevYaw = yaw;
  m.radius = t.radius; m.height = t.height;
  m.maxHp = m.hp = t.hp * tier.hp * hpMul * def.difficulty.hp;   // x the match difficulty (data difficulty.<id>)
  m.damage = t.attack.damage * tier.damage * damageMul * def.difficulty.damage;
  m.speed = t.speed * tier.speed;
  m.state = MONSTER_STATE.WALK; m.timer = 0;
  m.target = TARGET_CORE; m.strikeTarget = TARGET_CORE; m.direct = false;
  m.sight = false; m.bestDist = 0; m.stuck = 0; m.calm = 0; m.anchor = false; clearRing(m);
  m.structure = -1; m.structureSight = false;
  m.thinkTimer =(R.thinkSeconds * (slot % 4)) / 4;   // staggered re-checks
  m.hitTick = -1; m.lastHitBy = -1; m.spawnTick = sim.tick;
  m.stun = 0;   // [C85]
  pool.active++;
  const d = sim.defense;
  d.alive++;
  if (t.boss) d.bossAlive++;
  const e = sim.events.push(EV.MONSTER_SPAWN, slot, typeIndex, tierIndex, x, 0, z);
  if (e) { e.d = portal; e.u = m.id; e.v = t.boss ? 1 : 0; }
  return slot;
}

// ------------------------------------------------------------------------------------------------ per tick

/** Rebuilds the spacing hash from the living monsters' positions at the start of the tick */
function buildGrid(pool) {
  const g = pool.grid;
  g.head.fill(NONE);
  const list = pool.list;
  for (let i = 0; i < list.length; i++) {
    const m = list[i];
    if (!m.alive) continue;
    const c = cellIndex(g, m.x, m.z);
    g.next[i] = g.head[c];
    g.head[c] = i;
  }
}

function cellCoord(g, v) {
  const c = Math.floor((v - g.origin) / g.cell);
  return c < 0 ? 0 : c >= g.cols ? g.cols - 1 : c;
}

const cellIndex = (g, x, z) => cellCoord(g, z) * g.cols + cellCoord(g, x);

/** One tick of every monster (after the mechs moved, before they fire) */
export function stepMonsters(sim, dt) {
  const pool = sim.monsters;
  const list = pool.list;
  buildGrid(pool);
  stepMechFlow(sim);   // at most one mech field rebuilt per tick
  for (let i = 0; i < list.length; i++) {
    const m = list[i];
    if (!m.active) continue;
    m.prevX = m.x; m.prevZ = m.z; m.prevYaw = m.yaw;
    if (!m.alive) {   // dying: the slot frees after the death animation
      m.timer -= dt;
      if (m.timer <= 0) { m.active = false; m.timer = 0; pool.active--; }
      continue;
    }
    if (m.stun > 0) {   // [C85] EMP stun (auxWeapons.js): stands, no think / strike until it runs out
      m.stun -= dt;
      if (m.stun <= STUN_SNAP) m.stun = 0;
      continue;
    }
    stepMonster(sim, m, dt);
  }
}

function stepMonster(sim, m, dt) {
  const def = sim.world.defense;
  const R = sim.rules.defense;
  const t = def.types[m.type];
  if (m.target >= 0 && !sim.mechs[m.target].alive) { m.target = TARGET_CORE; m.direct = false; m.sight = false; }
  m.thinkTimer -= dt;
  if (m.thinkTimer <= 0) {
    m.thinkTimer += R.thinkSeconds;
    think(sim, m, t);
  }
  switch (m.state) {
    case MONSTER_STATE.WALK:
      walk(sim, m, t, dt);
      break;
    case MONSTER_STATE.WINDUP:
      faceStrikeTarget(sim, m, t, dt);
      m.timer -= dt;
      if (m.timer <= 0) strike(sim, m, t);
      break;
    case MONSTER_STATE.ATTACK:
      m.timer -= dt;
      if (m.timer <= 0) { m.state = MONSTER_STATE.RECOVER; m.timer = t.attack.recover; }
      break;
    case MONSTER_STATE.RECOVER:
      m.timer -= dt;
      if (m.timer <= 0) { m.state = MONSTER_STATE.WALK; m.timer = 0; }
      break;
    default: break;
  }
  m.anchor = m.alive && (m.state !== MONSTER_STATE.WALK || inStrikeDistance(sim, m, t));
  collide(sim, m, t);
}

/** A melee monster within its strike distance (its radius + mech radius + attack range) of its mech target */
function inStrikeDistance(sim, m, t) {
  if (t.attack.ranged || m.target < 0) return false;
  const o = sim.mechs[m.target];
  const dx = o.x - m.x, dz = o.z - m.z;
  const reach = m.radius + sim.rules.mech.radius + t.attack.range;
  return dx * dx + dz * dz <= reach * reach;
}

/** Takes mech i as its target (progress check from here) */
function takeTarget(m, i, d) {
  m.target = i;
  m.bestDist = d;
  m.stuck = 0;
}

/**
 * Target choice (every thinkSeconds): keep a mech within aggroLose while it gets closer to it, else the nearest within
 * aggroRange (unless calm), else the building. Then: clear ground / line of sight to the mech target.
 */
function think(sim, m, t) {
  const R = sim.rules.defense;
  const mechs = sim.mechs;
  if (m.calm > 0) m.calm -= R.thinkSeconds;
  if (sim.structures) thinkStructure(sim, m, t);   // C74
  const arena = sim.world.arena;
  if (m.target >= 0) {
    const o = mechs[m.target];
    const dx = o.x - m.x, dz = o.z - m.z;
    if (!o.alive || dx * dx + dz * dz > t.aggroLose * t.aggroLose || inHangar(arena, o.x, o.z)) m.target = TARGET_CORE;
  }
  if (m.target < 0 && t.aggroRange > 0 && m.calm <= 0) {
    let best = TARGET_CORE;
    let bestD = t.aggroRange * t.aggroRange;
    for (let i = 0; i < mechs.length; i++) {
      const o = mechs[i];
      if (!o.alive || inHangar(arena, o.x, o.z)) continue;   // C75: behind the bunker's barriers
      const dx = o.x - m.x, dz = o.z - m.z;
      const d = dx * dx + dz * dz;
      if (d < bestD) { bestD = d; best = i; }
    }
    if (best >= 0) takeTarget(m, best, Math.sqrt(bestD));
  }
  m.direct = false;
  m.sight = false;
  if (m.target < 0) { thinkRing(sim, m, t); return; }
  clearRing(m);
  const o = mechs[m.target];
  const dx = o.x - m.x, dz = o.z - m.z;
  const d = Math.sqrt(dx * dx + dz * dz);
  // progress: fighting (not walking) or closer than ever by progressStep resets it; else it gives up after a while
  if (m.state !== MONSTER_STATE.WALK || d < m.bestDist - R.progressStep) {
    m.bestDist = d;
    m.stuck = 0;
  } else {
    m.stuck += R.thinkSeconds;
    if (m.stuck >= R.giveUpSeconds) {
      m.target = TARGET_CORE;
      m.stuck = 0;
      m.calm = R.calmSeconds;
      return;
    }
  }
  m.direct = groundClear(sim, m, o, d);
  if (t.attack.ranged) {
    const y = m.height * R.muzzleHeightShare;
    m.sight = !castSegment(sim, m.x, y, m.z, o.x, o.def.aimY + o.alt, o.z, TEAM.NONE, losHit);   // [C86] + alt
  }
  if (!m.direct) mechFlowWanted(sim, m.target);
}

/** C75: (x, z) on a bunker's sunken hangar floor (barriers.js grounds, not a ramp) - behind its light barriers */
function inHangar(arena, x, z) {
  const gs = arena.grounds;
  if (!gs) return false;
  for (let i = 0; i < gs.length; i++) {
    const g = gs[i];
    if (!g.ramp && x >= g.minX && x <= g.maxX && z >= g.minZ && z <= g.maxZ) return true;
  }
  return false;
}

/**
 * C74, at its think: forget a structure that is gone or farther than aggroLose (at least strike distance), a boss takes
 * the nearest turret within its aggroRange, a ranged monster checks its line of sight to the structure.
 */
function thinkStructure(sim, m, t) {
  const R = sim.rules.defense;
  const list = sim.structures.list;
  if (m.structure >= 0) {
    const s = list[m.structure];
    const keep = Math.max(t.aggroLose, m.radius + t.attack.range + R.coreReachMargin + R.build.blockTouch);
    if (!s.active || distToBox(m.x, m.z, s.box) > keep) m.structure = -1;
  }
  if (m.boss && m.structure < 0 && t.aggroRange > 0) {
    let best = -1, bestD = t.aggroRange;
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      if (!s.active || s.kind !== STRUCTURE_KIND.TURRET) continue;
      const d = distToBox(m.x, m.z, s.box);
      if (d < bestD) { bestD = d; best = i; }
    }
    if (best >= 0) { m.structure = best; clearRing(m); }
  }
  m.structureSight = false;
  if (m.structure >= 0 && t.attack.ranged) {
    const s = list[m.structure];
    const y = m.height * R.muzzleHeightShare;
    const hitAny = castSegment(sim, m.x, y, m.z, s.x, s.h * R.aimHeightShare, s.z, TEAM.NONE, losHit);
    m.structureSight = !hitAny || (losHit.surface === SURFACE.OBSTACLE && structureOfObstacle(sim, losHit.index) === s.slot);
  }
}

/**
 * Clear ground from the monster to mech o (d = their distance): a ray at groundRayHeight from the centre and one on each
 * side (groundRaySideShare x radius) through the static world - low walls block it, unlike a line of sight.
 */
function groundClear(sim, m, o, d) {
  if (d <= EPS) return true;
  const R = sim.rules.defense;
  const y = R.groundRayHeight;
  const s = (m.radius * R.groundRaySideShare) / d;
  const px = -(o.z - m.z) * s, pz = (o.x - m.x) * s;   // side offset, perpendicular to the way
  for (let k = -1; k <= 1; k++) {
    if (castSegment(sim, m.x + px * k, y, m.z + pz * k, o.x + px * k, y, o.z + pz * k, TEAM.NONE, losHit)) return false;
  }
  return true;
}

/**
 * Ground distance from the monster at which it strikes the building (melee reach, ranged: next to it); t = its type,
 * R = rules.defense. Exported for dev/defense-sim.js (C48 check)
 */
export function coreReach(m, t, R) {
  return t.attack.ranged ? m.radius + R.nearCoreMargin : m.radius + t.attack.range + R.coreReachMargin;
}

// ------------------------------------------------------------------------------------------------ places round the building
// C36 QA: melee monsters going for the building take a place each on a ring round its box (the nearest free one, at least
// (sum of radii) x coreSlotSpacing from every other claimed place), so late ones walk round the crowd to a free wall
// instead of standing behind the strikers. Ring coordinate s: from the -Z side's -X end along -Z side, the +X corner
// (quarter circle of coreSlotRingRef), +X side, +Z side, -X side and their corners, length ringLength.

/** Length of the ring round building box c (its sides + 4 quarter circles of radius ref) */
function ringLength(c, ref) {
  return 2 * (c.maxX - c.minX) + 2 * (c.maxZ - c.minZ) + 4 * HALF_PI * ref;
}

/** Ring coordinate of the point (x, z) round building box c (by its nearest box point; corners by the angle) */
function ringCoord(c, ref, x, z) {
  const w = c.maxX - c.minX, d = c.maxZ - c.minZ, q = HALF_PI * ref;
  if (z <= c.minZ) {
    if (x > c.maxX) return w + Math.atan2(x - c.maxX, c.minZ - z) * ref;
    if (x < c.minX) return 2 * w + 2 * d + 3 * q + Math.atan2(c.minZ - z, c.minX - x) * ref;
    return x - c.minX;
  }
  if (z >= c.maxZ) {
    if (x > c.maxX) return w + q + d + Math.atan2(z - c.maxZ, x - c.maxX) * ref;
    if (x < c.minX) return 2 * w + 2 * q + d + Math.atan2(c.minX - x, z - c.maxZ) * ref;
    return w + 2 * q + d + (c.maxX - x);
  }
  if (x >= c.maxX) return w + q + (z - c.minZ);
  if (x <= c.minX) return 2 * w + 3 * q + d + (c.maxZ - z);
  // inside the box (the obstacle push moves it out): by the nearest side
  const dn = z - c.minZ, ds = c.maxZ - z, de = c.maxX - x, dw = x - c.minX;
  if (dn <= ds && dn <= de && dn <= dw) return x - c.minX;
  if (de <= ds && de <= dw) return w + q + (z - c.minZ);
  if (ds <= dw) return w + 2 * q + d + (c.maxX - x);
  return 2 * w + 3 * q + d + (c.maxZ - z);
}

/** The point at ring coordinate s, `off` metres out from building box c, into out (x, z) */
function ringPoint(c, ref, s, off, out) {
  const w = c.maxX - c.minX, d = c.maxZ - c.minZ, q = HALF_PI * ref;
  const len = 2 * w + 2 * d + 4 * q;
  s -= Math.floor(s / len) * len;
  if (s < w) { out.x = c.minX + s; out.z = c.minZ - off; return; }
  s -= w;
  if (s < q) { const a = s / ref; out.x = c.maxX + Math.sin(a) * off; out.z = c.minZ - Math.cos(a) * off; return; }
  s -= q;
  if (s < d) { out.x = c.maxX + off; out.z = c.minZ + s; return; }
  s -= d;
  if (s < q) { const a = s / ref; out.x = c.maxX + Math.cos(a) * off; out.z = c.maxZ + Math.sin(a) * off; return; }
  s -= q;
  if (s < w) { out.x = c.maxX - s; out.z = c.maxZ + off; return; }
  s -= w;
  if (s < q) { const a = s / ref; out.x = c.minX - Math.sin(a) * off; out.z = c.maxZ + Math.cos(a) * off; return; }
  s -= q;
  if (s < d) { out.x = c.minX - off; out.z = c.maxZ - s; return; }
  s -= d;
  const a = (s < q ? s : q) / ref;
  out.x = c.minX - Math.cos(a) * off; out.z = c.minZ - Math.sin(a) * off;
}

/** Shortest signed way from ring coordinate a to b on a ring of length len */
function ringDelta(a, b, len) {
  const d = b - a;
  return d - Math.round(d / len) * len;
}

/** No other monster's place within (sum of radii) x coreSlotSpacing of ring coordinate s */
function ringFree(sim, m, s, len) {
  const list = sim.monsters.list;
  const k = sim.rules.defense.coreSlotSpacing;
  for (let i = 0; i < list.length; i++) {
    const o = list[i];
    if (o === m || !o.alive || o.ringS < 0) continue;
    const gap = (m.radius + o.radius) * k;
    const ds = ringDelta(s, o.ringS, len);
    if (ds < gap && ds > -gap) return false;
  }
  return true;
}

/** C48: forgets its place round the building and the progress / detour state that goes with it */
function clearRing(m) {
  m.ringS = NO_RING; m.ringBest = 0; m.ringStuck = 0; m.ringBlocked = 0; m.ringOut = 0;
}

/**
 * The nearest free place from ring coordinate sm (in coreSlotStep steps, at most half the ring) into m.ringS: side 0 = both
 * ways (sm itself first), +1 / -1 = only that way round (C48: the other way round a crowd). False = none (ringS unchanged).
 */
function pickPlace(sim, m, sm, len, side) {
  const step = sim.rules.defense.coreSlotStep;
  const n = Math.ceil(len / (2 * step));
  for (let k = side === 0 ? 0 : 1; k <= n; k++) {
    let s;
    if (side >= 0) {
      s = sm + k * step;
      s -= Math.floor(s / len) * len;
      if (ringFree(sim, m, s, len)) { m.ringS = s; return true; }
    }
    if (side <= 0 && k > 0) {
      s = sm - k * step;
      s -= Math.floor(s / len) * len;
      if (ringFree(sim, m, s, len)) { m.ringS = s; return true; }
    }
  }
  return false;
}

/**
 * C48: how far out (centre from the wall) m goes round the crowd: its radius + coreSlotDetourGap beyond the outer edge of
 * every monster holding a place between it and its own (ring window widened by the two radii; monsters going round
 * themselves do not count), at least the front row, at most coreSlotDetourMax
 */
function detourOffset(sim, m, sm, len) {
  const R = sim.rules.defense;
  const c = sim.core;
  const list = sim.monsters.list;
  const ds = ringDelta(sm, m.ringS, len);
  const lo = ds < 0 ? ds : 0, hi = ds > 0 ? ds : 0;
  let out = m.radius + R.coreSlotGap;
  for (let i = 0; i < list.length; i++) {
    const o = list[i];
    if (o === m || !o.alive || o.ringS < 0 || o.ringOut > 0) continue;
    const w = m.radius + o.radius;
    const dd = ringDelta(sm, o.ringS, len);
    if (dd < lo - w || dd > hi + w) continue;
    const e = distToBox(o.x, o.z, c) + o.radius + m.radius + R.coreSlotDetourGap;
    if (e > out) out = e;
  }
  return out < R.coreSlotDetourMax ? out : R.coreSlotDetourMax;
}

/**
 * At its think (target = the building): a walking melee monster near the building keeps its place while it is free, else
 * takes the nearest free one from where it stands (searched both ways in coreSlotStep steps; a full ring = straight in).
 * Farther away it holds none; a striking one keeps the place it strikes from.
 * C48 (verify-c36 point 4): one that gets no coreSlotProgress closer to its place for coreSlotStuckSeconds is blocked (e.g.
 * brutes striking from 12-13 m stand between it and the wall): it goes to its place round the outside of the crowd
 * (ringOut, detourOffset); blocked again: a free place the other way round the building (alternating), still outside.
 */
function thinkRing(sim, m, t) {
  if (t.attack.ranged) return;
  if (m.state !== MONSTER_STATE.WALK) { m.ringStuck = 0; m.ringOut = 0; return; }
  const R = sim.rules.defense;
  const c = sim.core;
  const reach = coreReach(m, t, R);
  // C48: once blocked it walks round the crowd farther out (up to coreSlotDetourMax) and keeps its place on the way back in
  const band = (m.ringBlocked > 0 && R.coreSlotDetourMax > reach ? R.coreSlotDetourMax : reach) + R.coreSlotBand;
  const dBox = c.alive ? distToBox(m.x, m.z, c) : 0;
  if (!c.alive || dBox > band) { clearRing(m); return; }
  const ref = R.coreSlotRingRef;
  const len = ringLength(c, ref);
  const sm = ringCoord(c, ref, m.x, m.z);
  let fresh = false;   // a new place: progress is measured to it from here on (the time without progress goes on)
  if (m.ringS < 0) {
    clearRing(m);
    if (!pickPlace(sim, m, sm, len, 0)) m.ringS = sm;
    fresh = true;
  } else if (!ringFree(sim, m, m.ringS, len)) {
    if (!pickPlace(sim, m, sm, len, 0)) m.ringS = sm;
    fresh = true;
  }
  // C48: progress to the place (its front-row point)
  ringPoint(c, ref, m.ringS, m.radius + R.coreSlotGap, goal);
  let gx = goal.x - m.x, gz = goal.z - m.z;
  const d = Math.sqrt(gx * gx + gz * gz);
  if (dBox <= reach || d < m.ringBest - R.coreSlotProgress) { m.ringBest = d; m.ringStuck = 0; }
  else {
    if (fresh) m.ringBest = d;
    m.ringStuck += R.thinkSeconds;
    if (m.ringStuck >= R.coreSlotStuckSeconds) {   // blocked
      m.ringStuck = 0;
      m.ringBlocked++;
      if (m.ringBlocked > 1) {   // round the outside did not help either: a free place the other way round
        const ds = ringDelta(sm, m.ringS, len);
        const arrive = R.coreSlotDetourArrive;
        const side = ds > arrive ? -1 : ds < -arrive ? 1 : ((m.ringBlocked & 1) === 0 ? 1 : -1);
        pickPlace(sim, m, sm, len, side);
        ringPoint(c, ref, m.ringS, m.radius + R.coreSlotGap, goal);
        gx = goal.x - m.x; gz = goal.z - m.z;
        m.ringBest = Math.sqrt(gx * gx + gz * gz);
      } else m.ringBest = d;
      m.ringOut = R.coreSlotDetourMax;   // > 0 = round the outside (detourOffset below sets the distance)
    }
  }
  if (m.ringOut > 0) m.ringOut = detourOffset(sim, m, sm, len);
}

/**
 * Heading to its place: a point at most coreSlotLead ahead along the ring, in the front row (radius + coreSlotGap out).
 * C48: going round the crowd (ringOut > 0) the point lies ringOut out until it is within coreSlotDetourArrive of its place
 * along the ring, then it turns in (front row again).
 */
function ringDirection(sim, m, out) {
  const R = sim.rules.defense;
  const c = sim.core;
  const ref = R.coreSlotRingRef;
  const sm = ringCoord(c, ref, m.x, m.z);
  const ds = ringDelta(sm, m.ringS, ringLength(c, ref));
  if (m.ringOut > 0 && ds <= R.coreSlotDetourArrive && ds >= -R.coreSlotDetourArrive) m.ringOut = 0;
  const lead = R.coreSlotLead;
  ringPoint(c, ref, sm + (ds > lead ? lead : ds < -lead ? -lead : ds), m.ringOut > 0 ? m.ringOut : m.radius + R.coreSlotGap,
    goal);
  const dx = goal.x - m.x, dz = goal.z - m.z;
  const l = Math.sqrt(dx * dx + dz * dz);
  if (l > EPS) { out.x = dx / l; out.z = dz / l; } else flowDirection(sim.world.defense.flow, m.x, m.z, out);
}

/** Walks towards its target; starts the wind-up once in reach */
function walk(sim, m, t, dt) {
  const at = t.attack;
  const R = sim.rules.defense;
  const flow = sim.world.defense.flow;
  const core = sim.core;
  if (m.structure >= 0 && walkStructure(sim, m, t, dt)) return;   // C74: a structure it goes for
  if (m.target >= 0) {
    const o = sim.mechs[m.target];
    const ox = o.x - m.x, oz = o.z - m.z;
    const d = Math.sqrt(ox * ox + oz * oz);
    const reach = at.ranged ? at.range * R.rangedStopShare : m.radius + sim.rules.mech.radius + at.range;
    // C74 review V2: a melee monster with a structure between it and its mech goes for the structure (a wall covers)
    if (d <= reach && !at.ranged && sim.structures) {
      const sw = structureInWay(sim, m.x, m.z, o.x, o.z, 0);
      if (sw >= 0) { m.structure = sw; if (walkStructure(sim, m, t, dt)) return; }
    }
    if (d <= reach && (m.sight || !at.ranged)) { startWindup(sim, m, t, m.target); return; }
    // next to the building with the mech out of reach: the building gets the strike
    if (core.alive && distToBox(m.x, m.z, core) <= coreReach(m, t, R)) { startWindup(sim, m, t, TARGET_CORE); return; }
    if (m.direct || !mechFlowDirection(sim.monsters.mechFlow, m.target, m.x, m.z, dir)) {
      if (d > EPS) { dir.x = ox / d; dir.z = oz / d; } else flowDirection(flow, m.x, m.z, dir);
    }
  } else {
    const reach = at.ranged ? at.range * R.rangedStopShare : coreReach(m, t, R);
    if (core.alive && distToBox(m.x, m.z, core) <= reach) {
      if (!at.ranged) {   // it strikes from here: its place now (C48: arrived, no detour / block count any more)
        m.ringS = ringCoord(core, R.coreSlotRingRef, m.x, m.z);
        m.ringOut = 0; m.ringStuck = 0; m.ringBlocked = 0;
      }
      startWindup(sim, m, t, TARGET_CORE);
      return;
    }
    if (m.ringS >= 0 && core.alive) ringDirection(sim, m, dir);   // C36 QA: to its free place round the building
    else flowDirection(flow, m.x, m.z, dir);
  }
  if (blockedByStructure(sim, m, t)) return;   // C74: a structure in its way gets the strike
  stepAlong(m, t, dt);
}

/** Turns towards dir and walks one step along it */
function stepAlong(m, t, dt) {
  m.yaw = approachAngle(m.yaw, yawOf(dir.x, dir.z), t.turnRate * dt);
  const step = m.speed * dt;
  m.x += dir.x * step;
  m.z += dir.z * step;
}

/**
 * C74: a walking melee monster whose way (dir) runs into a structure - its edge within build.blockTouch of the box, the
 * way within acos(build.blockCos) of the box's nearest point - takes it and starts the wind-up. Ranged ones never.
 */
function blockedByStructure(sim, m, t) {
  const st = sim.structures;
  if (!st || st.active === 0 || t.attack.ranged) return false;
  const B = sim.rules.defense.build;
  const touch = m.radius + B.blockTouch;
  const list = st.list;
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    if (!s.active) continue;
    const b = s.box;
    const px = m.x < b.minX ? b.minX : m.x > b.maxX ? b.maxX : m.x;
    const pz = m.z < b.minZ ? b.minZ : m.z > b.maxZ ? b.maxZ : m.z;
    const dx = px - m.x, dz = pz - m.z;
    const d = Math.sqrt(dx * dx + dz * dz);
    if (d > touch) continue;
    if (d > EPS && (dx * dir.x + dz * dir.z) / d < B.blockCos) continue;
    m.structure = i;
    startWindup(sim, m, t, TARGET_STRUCTURE);
    return true;
  }
  return false;
}

/**
 * C74: going for structure m.structure: in reach (melee: its edge within attack range; ranged: within range x
 * rangedStopShare with a line of sight) the wind-up starts, else it walks straight at the box's nearest point (a
 * structure in the way gets the strike first). False = the structure is gone (walk on as usual).
 */
function walkStructure(sim, m, t, dt) {
  const s = sim.structures.list[m.structure];
  if (!s.active) { m.structure = -1; return false; }
  const at = t.attack;
  // C74 review D10: a ranged one without a line of sight lets the structure go (walking straight at it would push it
  // into another wall); a turret that hits it again gives it back (damageMonster)
  if (at.ranged && !m.structureSight) { m.structure = -1; return false; }
  const R = sim.rules.defense;
  const b = s.box;
  const px = m.x < b.minX ? b.minX : m.x > b.maxX ? b.maxX : m.x;
  const pz = m.z < b.minZ ? b.minZ : m.z > b.maxZ ? b.maxZ : m.z;
  const dx = px - m.x, dz = pz - m.z;
  const d = Math.sqrt(dx * dx + dz * dz);
  if (at.ranged ? d <= at.range * R.rangedStopShare && m.structureSight : d <= m.radius + at.range + R.coreReachMargin) {
    startWindup(sim, m, t, TARGET_STRUCTURE);
    return true;
  }
  if (d > EPS) { dir.x = dx / d; dir.z = dz / d; } else flowDirection(sim.world.defense.flow, m.x, m.z, dir);
  if (blockedByStructure(sim, m, t)) return true;
  stepAlong(m, t, dt);
  return true;
}

function startWindup(sim, m, t, target) {
  m.state = MONSTER_STATE.WINDUP;
  m.timer = t.attack.windup;
  m.strikeTarget = target;
  const e = sim.events.push(EV.MONSTER_WINDUP, m.slot, target, t.attack.windup, m.x, 0, m.z);
  if (e) e.u = m.id;
}

/** Point the strike aims at: the mech target's position or the nearest point of the building, into dir (x, z) */
function strikePoint(sim, m) {
  if (m.strikeTarget >= 0) {
    const o = sim.mechs[m.strikeTarget];
    dir.x = o.x; dir.z = o.z;
    return;
  }
  if (m.strikeTarget === TARGET_STRUCTURE) {   // C74: the structure's nearest point (gone: where it stands itself)
    const s = m.structure >= 0 ? sim.structures.list[m.structure] : null;
    if (!s || !s.active) { dir.x = m.x; dir.z = m.z; return; }
    const b = s.box;
    dir.x = m.x < b.minX ? b.minX : m.x > b.maxX ? b.maxX : m.x;
    dir.z = m.z < b.minZ ? b.minZ : m.z > b.maxZ ? b.maxZ : m.z;
    return;
  }
  const c = sim.core;
  dir.x = m.x < c.minX ? c.minX : m.x > c.maxX ? c.maxX : m.x;
  dir.z = m.z < c.minZ ? c.minZ : m.z > c.maxZ ? c.maxZ : m.z;
}

function faceStrikeTarget(sim, m, t, dt) {
  strikePoint(sim, m);
  const dx = dir.x - m.x, dz = dir.z - m.z;
  if (dx * dx + dz * dz > EPS) m.yaw = approachAngle(m.yaw, yawOf(dx, dz), t.turnRate * dt);
}

/** Inside the arc in front of the monster (cos of the bearing off its front >= arcCos) */
function inArc(m, dx, dz, d, arcCos) {
  if (d <= EPS) return true;
  return (-Math.sin(m.yaw) * dx - Math.cos(m.yaw) * dz) / d >= arcCos;
}

/** The end of the wind-up: melee strike or projectile, then the 'attack' pose */
function strike(sim, m, t) {
  const at = t.attack;
  const R = sim.rules.defense;
  m.state = MONSTER_STATE.ATTACK;
  m.timer = R.strikeSeconds;
  if (at.ranged) { fire(sim, m, t); return; }
  const mechR = sim.rules.mech.radius;
  const hy = m.height * R.muzzleHeightShare;
  const reach = m.radius + mechR + at.range;
  const mechs = sim.mechs;
  let hits = 0;
  for (let i = 0; i < mechs.length; i++) {
    if (!at.area && i !== m.strikeTarget) continue;
    const o = mechs[i];
    if (!o.alive) continue;
    const dx = o.x - m.x, dz = o.z - m.z;
    const d = Math.sqrt(dx * dx + dz * dz);
    if (d > reach || !inArc(m, dx, dz, d, at.arcCos)) continue;
    if (o.alt > m.height + R.strikeReachUp) continue;   // [C86 review] too high (a jump, a roof): alt 0 never skips
    if (sim.structures && structureInWay(sim, m.x, m.z, o.x, o.z, 0) >= 0) continue;   // C74 review V2: a wall covers it
    const k = d > EPS ? mechR / d : 0;   // the hit lands on the mech's near side
    const hx = o.x - dx * k, hz = o.z - dz * k;
    const res = damageMechByMonster(sim, o, m.damage, at.shieldDrain, m.slot, m.x, m.z, hx, hy, hz);
    if (res === MONSTER_HIT.NONE) continue;
    hits++;
    const e = sim.events.push(EV.MONSTER_ATTACK, m.slot, i, res === MONSTER_HIT.HIT ? m.damage : 0, hx, hy, hz);
    if (e) { e.d = res >= 0 ? res : -1; e.u = m.id; if (res >= 0) e.f |= EV_FLAG.BLOCKED; }
  }
  const core = sim.core;
  if ((at.area || m.strikeTarget === TARGET_CORE) && core.alive) {
    const px = m.x < core.minX ? core.minX : m.x > core.maxX ? core.maxX : m.x;
    const pz = m.z < core.minZ ? core.minZ : m.z > core.maxZ ? core.maxZ : m.z;
    const dx = px - m.x, dz = pz - m.z;
    const d = Math.sqrt(dx * dx + dz * dz);
    if (d <= m.radius + at.range + R.coreReachMargin && inArc(m, dx, dz, d, at.arcCos)) {
      hits++;
      damageCore(sim, m.damage, m.slot, px, hy, pz);
      const e = sim.events.push(EV.MONSTER_ATTACK, m.slot, TARGET_CORE, m.damage, px, hy, pz);
      if (e) e.u = m.id;
    }
  }
  const st = sim.structures;   // C74: its structure (area strikes: every structure in reach)
  if (st && st.active > 0 && (at.area || m.strikeTarget === TARGET_STRUCTURE)) {
    const list = st.list;
    const sreach = m.radius + at.range + R.coreReachMargin;
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      if (!s.active || (!at.area && i !== m.structure)) continue;
      const b = s.box;
      const px = m.x < b.minX ? b.minX : m.x > b.maxX ? b.maxX : m.x;
      const pz = m.z < b.minZ ? b.minZ : m.z > b.maxZ ? b.maxZ : m.z;
      const dx = px - m.x, dz = pz - m.z;
      const d = Math.sqrt(dx * dx + dz * dz);
      if (d > sreach || !inArc(m, dx, dz, d, at.arcCos)) continue;
      const sy = hy < s.h ? hy : s.h;
      hits++;
      const e = sim.events.push(EV.MONSTER_ATTACK, m.slot, TARGET_STRUCTURE, m.damage, px, sy, pz);
      if (e) { e.d = i; e.u = m.id; }
      damageStructure(sim, i, m.damage, m.slot, px, sy, pz);
    }
  }
  if (hits === 0) {   // the target stepped away: a whiff in front of it
    const e = sim.events.push(EV.MONSTER_ATTACK, m.slot, WHIFF, 0,
      m.x - Math.sin(m.yaw) * m.radius, hy, m.z - Math.cos(m.yaw) * m.radius);
    if (e) e.u = m.id;
  }
}

/** Acid / plasma: a projectile from the muzzle at the target's centre (mech core / the building's nearest face) */
function fire(sim, m, t) {
  const at = t.attack;
  const R = sim.rules.defense;
  const fwd = m.radius * R.muzzleForwardShare;
  const mx = m.x - Math.sin(m.yaw) * fwd, my = m.height * R.muzzleHeightShare, mz = m.z - Math.cos(m.yaw) * fwd;
  let tx, ty, tz;
  if (m.strikeTarget >= 0) {
    const o = sim.mechs[m.strikeTarget];
    if (!o.alive) {
      const e = sim.events.push(EV.MONSTER_ATTACK, m.slot, WHIFF, 0, mx, my, mz);
      if (e) e.u = m.id;
      return;
    }
    tx = o.x; ty = o.def.aimY + o.alt; tz = o.z;   // [C86] a jumping mech / one on a roof
  } else if (m.strikeTarget === TARGET_STRUCTURE) {   // C74: the structure's centre (gone: a whiff)
    const s = m.structure >= 0 ? sim.structures.list[m.structure] : null;
    if (!s || !s.active) {
      const e = sim.events.push(EV.MONSTER_ATTACK, m.slot, WHIFF, 0, mx, my, mz);
      if (e) e.u = m.id;
      return;
    }
    tx = s.x; ty = s.h * R.aimHeightShare; tz = s.z;
  } else {
    strikePoint(sim, m);
    tx = dir.x; ty = sim.core.h * R.aimHeightShare; tz = dir.z;
  }
  let dx = tx - mx, dy = ty - my, dz = tz - mz;
  const l = Math.sqrt(dx * dx + dy * dy + dz * dz);
  if (l < EPS) return;
  const v = at.projectileSpeed / l;
  dx *= v; dy *= v; dz *= v;
  const kind = WEAPON_KIND[at.kind];
  const p = sim.projectiles.spawn(mx, my, mz, dx, dy, dz, at.life, TEAM.MONSTERS, -1, m.damage, kind);
  if (p) {
    p.drain = at.shieldDrain;
    p.dmgKind = sim.world.damage.projectileKind[kind];   // C83: balance.damage.kindByWeaponType (acid / plasma)
  }
  const e = sim.events.push(EV.MONSTER_FIRE, m.slot, kind, 0, mx, my, mz);
  if (e) e.u = m.id;
}

/**
 * Obstacles (the building too), other monsters (spacing), mechs (light monsters give way: melee ones keep their strike
 * distance - mechGapMargin, C31 QA, so monsters pushed from behind never end up under the cockpit consoles), the edge
 */
function collide(sim, m, t) {
  const r = m.radius;
  const R = sim.rules.defense;
  const obs = sim.world.arena.obstacles;
  for (let i = 0; i < obs.length; i++) {
    const o = obs[i];
    pushCircleOutOfRect(m, r, o.minX, o.minZ, o.maxX, o.maxZ);
  }
  collideBarriers(sim.world.arena, m, TEAM.MONSTERS, r);   // C75: the bunker's light barriers are solid for monsters
  separate(sim, m);
  if (!m.heavy) {
    const mechR = sim.rules.mech.radius;
    const gap = t.attack.ranged ? r : Math.max(r, r + t.attack.range - R.mechGapMargin);
    const mechs = sim.mechs;
    for (let i = 0; i < mechs.length; i++) {
      const o = mechs[i];
      if (o.alive) pushCircleOutOfCircle(m, gap, o.x, o.z, mechR);
    }
  }
  const lim = sim.world.arena.half - r;
  m.x = m.x < -lim ? -lim : m.x > lim ? lim : m.x;
  m.z = m.z < -lim ? -lim : m.z > lim ? lim : m.z;
}

/**
 * Spacing: moves m out of overlapping living monsters (share per tick; heavy ones do not give way to light ones). C31 QA:
 * an anchored monster (striking / within strike distance of its mech) does not give way to a free one, the free one gives
 * way completely and slides sideways round it (spreadShare, towards the side of its goal), so a crowd surrounds the mech
 * instead of pushing the front monster into it.
 */
function separate(sim, m) {
  const pool = sim.monsters;
  const g = pool.grid;
  const list = pool.list;
  const share = sim.rules.defense.separationShare;
  const spread = sim.rules.defense.spreadShare;
  const span = Math.ceil((m.radius + pool.maxRadius) / g.cell);
  const c0 = cellCoord(g, m.x), r0 = cellCoord(g, m.z);
  const cMin = c0 - span < 0 ? 0 : c0 - span, cMax = c0 + span >= g.cols ? g.cols - 1 : c0 + span;
  const rMin = r0 - span < 0 ? 0 : r0 - span, rMax = r0 + span >= g.cols ? g.cols - 1 : r0 + span;
  for (let r = rMin; r <= rMax; r++) {
    for (let c = cMin; c <= cMax; c++) {
      for (let j = g.head[r * g.cols + c]; j !== NONE; j = g.next[j]) {
        if (j === m.slot) continue;
        const o = list[j];
        if (!o.alive) continue;
        let s = share;
        let slide = false;
        if (m.anchor !== o.anchor) {
          if (m.anchor) continue;   // anchored: holds its place
          s = 1; slide = true;      // free behind an anchored one: gives way and goes round it
        } else if (o.heavy && !m.heavy) s = 1;
        else if (m.heavy && !o.heavy) continue;
        const dx = m.x - o.x, dz = m.z - o.z;
        const min = m.radius + o.radius;
        const d2 = dx * dx + dz * dz;
        if (d2 >= min * min) continue;
        if (d2 > EPS) {
          const d = Math.sqrt(d2);
          const nx = dx / d, nz = dz / d;
          const push = (min - d) * s;
          m.x += nx * push;
          m.z += nz * push;
          if (slide) slideRound(sim, m, o, nx, nz, (min - d) * spread);
        } else {
          m.x += (m.slot < j ? -min : min) * s;   // exactly on top: a fixed direction by slot order
        }
      }
    }
  }
}

/**
 * Free monster m pressed against anchored monster o (n = unit o -> m): slides `amount` sideways round o, towards the side
 * of m's goal (its mech target / its place round the building / the building); right behind o (no side) by slot order,
 * so a queue fans out both ways
 */
function slideRound(sim, m, o, nx, nz, amount) {
  if (!(amount > 0)) return;
  let px, pz;
  if (m.target >= 0) { const g = sim.mechs[m.target]; px = g.x; pz = g.z; } else if (m.ringS >= 0) {   // C36 QA: its place
    const R = sim.rules.defense;   // C48: going round the crowd: its place on the outer ring (passes the crowd outside)
    ringPoint(sim.core, R.coreSlotRingRef, m.ringS, m.ringOut > 0 ? m.ringOut : m.radius + R.coreSlotGap, goal);
    px = goal.x; pz = goal.z;
  } else { px = sim.core.x; pz = sim.core.z; }
  const gx = px - o.x, gz = pz - o.z;
  const cross = nx * gz - nz * gx;   // > 0: the goal lies counter-clockwise from the direction o -> m
  const gl = Math.sqrt(gx * gx + gz * gz);
  const side = Math.abs(cross) > SLIDE_EPS * gl ? (cross > 0 ? 1 : -1) : ((m.slot & 1) === 0 ? 1 : -1);
  m.x += -nz * side * amount;
  m.z += nx * side * amount;
}

// ------------------------------------------------------------------------------------------------ damage

/**
 * Damage to the monster in `slot` from a mech (owner = mech index, -1 = unknown) at the hit point (shots, beams, melee).
 * The shooter becomes its target (within aggroLose). Returns true when it died. A decided round keeps its score.
 * flags = EV_FLAG bits added to its HIT_MONSTER (C61: WEAK; `amount` already includes the weak spot multiplier).
 * C74: structure = the turret that fired (owner -1): it draws a monster without a mech target (within aggroLose).
 */
export function damageMonster(sim, slot, amount, owner, hx, hy, hz, flags = 0, structure = -1) {
  const m = sim.monsters.list[slot];
  if (!m.alive || !(amount > 0) || sim.winnerTeam >= 0) return false;
  const applied = amount < m.hp ? amount : m.hp;
  m.hp -= amount;
  m.hitTick = sim.tick;
  m.lastHitBy = owner;
  const shooter = owner >= 0 ? sim.mechs[owner] : null;
  if (shooter) shooter.stats.monsterDamage += applied;
  const e = sim.events.push(EV.HIT_MONSTER, slot, m.type, applied, hx, hy, hz);
  if (e) { e.d = owner; e.u = m.id; e.f |= flags; }
  if (m.hp > 0) {
    if (shooter && shooter.alive && m.target !== owner && m.calm <= 0) {
      const t = sim.world.defense.types[m.type];
      const dx = shooter.x - m.x, dz = shooter.z - m.z;
      const d2 = dx * dx + dz * dz;
      if (d2 <= t.aggroLose * t.aggroLose) {
        takeTarget(m, owner, Math.sqrt(d2)); m.direct = false; clearRing(m); m.thinkTimer = 0;
        m.structure = -1;   // C74: the mech now (a wall in the way is taken again when it walks into it)
      }
    } else if (structure >= 0 && m.structure < 0 && m.target < 0 && m.calm <= 0 && sim.structures) {   // C74: turret aggro
      const s = sim.structures.list[structure];
      const t = sim.world.defense.types[m.type];
      if (s.active && distToBox(m.x, m.z, s.box) <= t.aggroLose) { m.structure = structure; m.structureSight = true; clearRing(m); m.thinkTimer = 0; }
    }
    return false;
  }
  killMonster(sim, m, owner, flags);
  return true;
}

/**
 * [C33] Was the killing hit of mech k on monster m a melee strike? A melee weapon (weapon.kind from the data's weapon type) of k
 * struck this very tick (weapons.js stepMelee sets arm.firedTick before it applies the hit) and m is within that weapon's reach
 * (+ the mech radius, the monster's radius and the mech's bound, as stepMelee aims and casts). A shell / beam of the same mech in
 * the same tick that kills a monster farther away is not counted. Reads the state only (deterministic, no allocation).
 */
function meleeKill(sim, k, m) {
  const arms = k.arms;
  for (let i = 0; i < arms.length; i++) {
    const a = arms[i];
    const w = a.weapon;
    if (w.kind !== WEAPON_KIND.melee || a.firedTick !== sim.tick) continue;
    const dx = m.x - k.x, dz = m.z - k.z;
    const r = w.reach + sim.rules.mech.radius + m.radius + k.def.bound;
    if (dx * dx + dz * dz <= r * r) return true;
  }
  return false;
}

function killMonster(sim, m, killer, flags = 0) {
  const def = sim.world.defense;
  const t = def.types[m.type];
  const tier = def.tiers[m.tier];
  m.alive = false;
  m.hp = 0;
  clearRing(m);
  m.structure = -1;
  if (sim.crystals) {   // C74: a crystal where it died (its type's points, + weakSpot points for a weak-spot kill)
    const b = def.build;
    dropCrystal(sim, m.x, m.z, b.typePoints[m.type] + ((flags & EV_FLAG.WEAK) !== 0 ? b.weakPoints : 0));
  }
  m.state = MONSTER_STATE.DYING;
  m.timer = sim.rules.defense.dyingSeconds;
  const d = sim.defense;
  d.alive--;
  d.killed++;
  d.killedTotal++;
  if (m.boss) d.bossAlive--;
  const k = killer >= 0 ? sim.mechs[killer] : null;
  if (k) {
    const s = k.stats;
    s.monsterKills++;
    if (m.boss) s.bossKills++;
    s.monsterXp += t.xp * tier.reward;
    s.monsterCredits += t.credits * tier.reward;
    if (s.monsterKillsByType) s.monsterKillsByType[m.type]++;
    if (s.monsterKillsByTier) s.monsterKillsByTier[m.tier]++;
    if (meleeKill(sim, k, m)) s.monsterKillsMelee++;   // [C33] achievements: kills with a melee weapon
  }
  const e = sim.events.push(EV.MONSTER_KILLED, m.slot, m.type, m.tier, m.x, 0, m.z);
  if (e) { e.d = killer; e.u = m.id; e.v = m.boss ? 1 : 0; }
}

/**
 * A monster projectile (team TEAM.MONSTERS) hit something (ArenaSim.onProjectileHit): a mech (arm shield may block it),
 * the building, or the world (IMPACT).
 */
export function monsterProjectileHit(sim, p, hit) {
  if (hit.surface === SURFACE.MECH) {
    // C83: its damage kind; evasion / deflection were rolled by ArenaSim.onProjectileHit (avoid = false)
    damageMechByMonster(sim, sim.mechs[hit.index], p.damage, p.drain, -1, p.sx, p.sz, hit.x, hit.y, hit.z, hit.zone, p.dmgKind, false);
    return;
  }
  if (hit.surface === SURFACE.OBSTACLE && sim.core && hit.index === sim.core.obstacle) {
    damageCore(sim, p.damage, -1, hit.x, hit.y, hit.z);
    return;
  }
  if (hit.surface === SURFACE.OBSTACLE && sim.structures) {   // C74: a structure (a low shot at a mech behind a wall)
    const s = structureOfObstacle(sim, hit.index);
    if (s >= 0) { damageStructure(sim, s, p.damage, -1, hit.x, hit.y, hit.z); return; }
  }
  sim.events.push(EV.IMPACT, hit.surface, 0, 0, hit.x, hit.y, hit.z);
}

/** Living monsters right now (debug / tests; the waves keep sim.defense.alive) */
export function countAlive(pool) {
  let n = 0;
  for (let i = 0; i < pool.list.length; i++) if (pool.list[i].alive) n++;
  return n;
}
