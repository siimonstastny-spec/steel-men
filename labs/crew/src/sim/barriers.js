// STEEL MEN: Crew - light barriers in the doorways of the team bunkers and the bunkers' local hangar roofs (block C68).
// Pure simulation: deterministic, no three.js / DOM, no allocation per tick (preparation in buildWorld allocates once).
//
// Rules (user's wish 2026-12-11, docs/modes/tdm-proposal.md ch. 5, docs/blocks/C68.md ch. 3):
// - every shot stops on a barrier in BOTH directions, whatever the team: projectiles, missiles, laser beams and melee
//   strikes (they all cast through raycast.js castSegment, which tests the barriers for every caster);
// - aiming, lock-on and sight casts (TEAM.NONE) do not pass either: a barrier is opaque for everything that shoots;
// - a mech of ANOTHER team cannot walk through (solid wall, collideBarriers); its own team walks through freely.
// A hit on a barrier is reported as SURFACE.WALL with hit.index = BARRIER_HIT_BASE + barrier index, so the existing
// IMPACT / MISSILE_HIT / MELEE_HIT events carry it; the view finds the barrier by the point (barrierIndexAt).
// The roof of a hangar (data `roof`) is a slab over the hangar (minY = roof height): shots from inside end on it and a
// missile cannot drop into the hangar from above. Mechs never reach it (2D movement), so it is no obstacle.
//
// Data (arena `bunkers[i]`, the shape of C67 extended here, docs/notes/c68-bunker.md). Heights are world y (terrain = 0):
//   barriers: [{ x, z, w, d, y?, h }] boxes in bunker space (x right, z back) from y (default 0) up to y + h; the team = the
//                                     bunker's
//   roof: { x, z, w, d, h, t }       optional slab: centre / size in bunker space, underside at world y h, thickness t
//   boxes: [{ x, z, w, d, y?, h }]   the bunker's solid structure (hangar walls, berm, ramp rails): appended to the arena
//                                     obstacles (world.js) with minY = y (a sunken hangar's walls reach down to its floor)
//   floor: { x, z, w, d, y }         [user's wish 2026-12-11, approved with height in the simulation] the hangar floor
//                                     lies at world y (< 0) inside the rect
//   ramps: [{ x0, x1, z, w }] or [{ z0, z1, x, w }]  ramps along bunker x (or z): ground = floor y at x0 rising linearly
//                                     to 0 at x1, w wide around z (or x)
// The ground height (groundAt) and the ground hit of every cast (castGround, raycast.js) follow floor + ramps; outside
// them the terrain is the plane y = 0. Mechs move in 2D: their height offset is groundAt at their position.
// Bunker space is turned by the bunker's yawDeg exactly like its bays (world.js prepareBunkers):
//   world = (b.x + x cos + z sin, b.z - x sin + z cos). Only quarter turns keep boxes axis aligned (checked).

import { DEG_TO_RAD } from './math.js';
import { segmentAabb, pushCircleOutOfRect } from './collision.js';

/** hit.index of a barrier hit = this + barrier index (surface SURFACE.WALL; arena.walls never get this many boxes) */
export const BARRIER_HIT_BASE = 10000;
/** hit.index of a hangar roof hit = this + roof index (surface SURFACE.WALL) */
export const ROOF_HIT_BASE = 20000;

const QUARTER_EPS = 1e-6;   // rad: a bunker yaw this close to a multiple of 90 degrees counts as a quarter turn
const EPS = 1e-9;

/** Turns a bunker-space box into a world box (quarter turns only: w / d swap on an odd quarter) */
function worldBox(b, cos, sin, odd, q, minY, maxY) {
  const x = b.x + q.x * cos + q.z * sin;
  const z = b.z - q.x * sin + q.z * cos;
  const w = odd ? q.d : q.w;
  const d = odd ? q.w : q.d;
  return { minX: x - w / 2, maxX: x + w / 2, minZ: z - d / 2, maxZ: z + d / 2, minY, maxY };
}

const positive = (v) => Number.isFinite(v) && v > 0;
const finite = (v) => Number.isFinite(v);

/**
 * Prepares the bunker geometry of an arena. `bunkers` = the arena data's `bunkers` (raw: { team, x, z, yawDeg, ... }) or
 * world.js prepareBunkers' result ([{ team, x, z, yaw, raw }]); null = none. Returns
 *   { barriers: [{ minX, maxX, minZ, maxZ, minY, maxY, team, bunker }], roofs: [{ ...box, team }],
 *     boxes: [{ minX, maxX, minZ, maxZ, minY, maxY, bunker }] (obstacles), grounds: [{ minX, maxX, minZ, maxZ, axis,
 *     a0, a1, y0, y1 }] (axis 0 = x, 1 = z; ground y0 at world coordinate a0 to y1 at a1, a0 === a1 = flat) }
 * (empty arrays without bunkers). Throws on bad data.
 */
export function prepareBarriers(bunkers, arenaId = '?') {
  const barriers = [];
  const roofs = [];
  const boxes = [];
  const grounds = [];
  if (!bunkers) return { barriers, roofs, boxes, grounds };
  for (let bi = 0; bi < bunkers.length; bi++) {
    const b = bunkers[bi];
    if (!b) continue;
    const raw = b.raw ?? b;
    const list = Array.isArray(raw.barriers) ? raw.barriers : [];
    const solid = Array.isArray(raw.boxes) ? raw.boxes : [];
    const ramps = Array.isArray(raw.ramps) ? raw.ramps : [];
    const roof = raw.roof ?? null;
    const floor = raw.floor ?? null;
    if (list.length === 0 && !roof && solid.length === 0 && !floor && ramps.length === 0) continue;
    const yaw = finite(b.yaw) ? b.yaw : bunkerYaw(b.yawDeg);
    const style = Number.isInteger(raw.style) ? raw.style : 0;   // look of the bunker (BunkerView), not simulated
    const quarter = yaw / (Math.PI / 2);
    const turns = Math.round(quarter);
    if (Math.abs(quarter - turns) * (Math.PI / 2) > QUARTER_EPS) {
      throw new Error(`arena "${arenaId}": bunker of team ${b.team} with barriers / roof must be turned by a multiple of 90 degrees`);
    }
    const odd = ((turns % 2) + 2) % 2 === 1;
    // exact cos / sin of the quarter turn (no rounding drift in the boxes)
    const k = ((turns % 4) + 4) % 4;
    const cos = k === 0 ? 1 : k === 2 ? -1 : 0;
    const sin = k === 1 ? 1 : k === 3 ? -1 : 0;
    for (const q of list) {
      if (!q || !Number.isFinite(q.x) || !Number.isFinite(q.z) || !positive(q.w) || !positive(q.d) || !positive(q.h)) {
        throw new Error(`arena "${arenaId}": bad barrier of team ${b.team} (needs x, z, w, d, h > 0)`);
      }
      const y = finite(q.y) ? q.y : 0;
      const box = worldBox(b, cos, sin, odd, q, y, y + q.h);
      box.team = b.team;
      box.bunker = bi;
      box.style = style;
      barriers.push(box);
    }
    for (const q of solid) {
      if (!q || !finite(q.x) || !finite(q.z) || !positive(q.w) || !positive(q.d) || !positive(q.h)) {
        throw new Error(`arena "${arenaId}": bad bunker box of team ${b.team} (needs x, z, w, d, h > 0)`);
      }
      const y = finite(q.y) ? q.y : 0;
      const box = worldBox(b, cos, sin, odd, q, y, y + q.h);
      box.bunker = bi;
      box.kind = typeof q.kind === 'string' ? q.kind : 'wall';   // look only (BunkerView)
      box.style = style;
      boxes.push(box);
    }
    if (floor) {
      if (!finite(floor.x) || !finite(floor.z) || !positive(floor.w) || !positive(floor.d) || !(floor.y < 0)) {
        throw new Error(`arena "${arenaId}": bad floor of team ${b.team} (needs x, z, w, d > 0, y < 0)`);
      }
      const box = worldBox(b, cos, sin, odd, floor, floor.y, 0);
      grounds.push({ minX: box.minX, maxX: box.maxX, minZ: box.minZ, maxZ: box.maxZ, axis: 0, a0: 0, a1: 0, y0: floor.y, y1: floor.y, style, ramp: false });
    }
    for (const r of ramps) {
      const alongX = r && finite(r.x0) && finite(r.x1);
      const alongZ = r && finite(r.z0) && finite(r.z1);
      if (!floor || (alongX === alongZ) || !positive(r.w) || !(alongX ? finite(r.z) : finite(r.x))
        || (alongX ? r.x0 === r.x1 : r.z0 === r.z1)) {
        throw new Error(`arena "${arenaId}": bad ramp of team ${b.team} (needs a floor, x0 / x1 + z or z0 / z1 + x, w > 0)`);
      }
      const q = alongX
        ? { x: (r.x0 + r.x1) / 2, z: r.z, w: Math.abs(r.x1 - r.x0), d: r.w }
        : { x: r.x, z: (r.z0 + r.z1) / 2, w: r.w, d: Math.abs(r.z1 - r.z0) };
      const box = worldBox(b, cos, sin, odd, q, floor.y, 0);
      // low end (bunker x0 / z0) and high end turned into the world: which world axis the slope runs along
      const lx = alongX ? r.x0 : r.x, lz = alongX ? r.z : r.z0;
      const hx = alongX ? r.x1 : r.x, hz = alongX ? r.z : r.z1;
      const wlx = b.x + lx * cos + lz * sin, wlz = b.z - lx * sin + lz * cos;
      const whx = b.x + hx * cos + hz * sin, whz = b.z - hx * sin + hz * cos;
      const axis = Math.abs(whx - wlx) > Math.abs(whz - wlz) ? 0 : 1;
      grounds.push({ minX: box.minX, maxX: box.maxX, minZ: box.minZ, maxZ: box.maxZ, axis,
        a0: axis === 0 ? wlx : wlz, a1: axis === 0 ? whx : whz, y0: floor.y, y1: 0, style, ramp: true });
    }
    if (roof) {
      if (!Number.isFinite(roof.x) || !Number.isFinite(roof.z) || !positive(roof.w) || !positive(roof.d) || !positive(roof.h) || !positive(roof.t)) {
        throw new Error(`arena "${arenaId}": bad roof of team ${b.team} (needs x, z, w, d, h, t > 0)`);
      }
      const box = worldBox(b, cos, sin, odd, roof, roof.h, roof.h + roof.t);
      box.team = b.team;
      box.style = style;
      roofs.push(box);
    }
  }
  return { barriers, roofs, boxes, grounds };
}

/** Height of one prepared ground piece at world (x, z) (inside its rect; the slope clamped to its ends) */
function pieceY(g, x, z) {
  if (g.a0 === g.a1) return g.y0;
  let u = ((g.axis === 0 ? x : z) - g.a0) / (g.a1 - g.a0);
  if (u < 0) u = 0; else if (u > 1) u = 1;
  return g.y0 + (g.y1 - g.y0) * u;
}

/**
 * Ground height (world y) at (x, z): the bunker floor / ramp under the point, else 0. Mechs walk in 2D; this is their
 * height offset (feet, eyes, muzzles, hit zones) in the sim and the view. No allocation.
 */
export function groundAt(arena, x, z) {
  const gs = arena.grounds;
  if (!gs) return 0;
  for (let i = 0; i < gs.length; i++) {
    const g = gs[i];
    if (x >= g.minX && x <= g.maxX && z >= g.minZ && z <= g.maxZ) return pieceY(g, x, z);
  }
  return 0;
}

/** Is (x, z) over a ground piece (sunken floor or ramp) */
function overPiece(gs, x, z) {
  for (let i = 0; i < gs.length; i++) {
    const g = gs[i];
    if (x >= g.minX && x <= g.maxX && z >= g.minZ && z <= g.maxZ) return true;
  }
  return false;
}

/**
 * Ground hit of a segment (x0, y0, z0) + (dx, dy, dz) * t on an arena with bunker floors / ramps (raycast.js
 * castSegment uses this instead of the plane y = 0 when arena.grounds is not empty): the plane y = 0 outside the pieces,
 * each piece's (sloped) plane inside its rect, hit only from above. Writes hit.t / hit.surface when nearer. No allocation.
 * Known gap: a segment already below 0 that leaves a ramp through its top end into the terrain is not stopped there
 * (the ramp is ~0 m deep at that end); every other side of the sunken area is a bunker box reaching down to the floor.
 */
export function castGround(arena, x0, y0, z0, dx, dy, dz, hit, surface) {
  const gs = arena.grounds;
  // terrain plane y = 0, except where the crossing point lies over a sunken piece
  if (dy < 0 && y0 >= 0 && y0 + dy < 0) {
    const t = y0 / -dy;
    if (t < hit.t && !overPiece(gs, x0 + dx * t, z0 + dz * t)) { hit.t = t; hit.surface = surface; }
  }
  for (let i = 0; i < gs.length; i++) {
    const g = gs[i];
    // plane y = yb + s * (c - a0) with c = x or z; the segment's height above it: f(t) = f0 + df * t
    const s = g.a0 === g.a1 ? 0 : (g.y1 - g.y0) / (g.a1 - g.a0);
    const c0 = g.axis === 0 ? x0 : z0, dc = g.axis === 0 ? dx : dz;
    const f0 = y0 - (g.y0 + s * (c0 - g.a0));
    const df = dy - s * dc;
    if (f0 < 0 || df >= 0) continue;   // starts under the plane or does not descend towards it
    const t = f0 / -df;
    if (t > 1 || t >= hit.t) continue;
    const px = x0 + dx * t, pz = z0 + dz * t;
    if (px < g.minX || px > g.maxX || pz < g.minZ || pz > g.maxZ) continue;
    hit.t = t; hit.surface = surface;
  }
}

/** Converts degrees of a data yaw into radians (prepareBarriers reads yawDeg of raw bunkers through it) */
export const bunkerYaw = (yawDeg) => (yawDeg ?? 0) * DEG_TO_RAD;

/**
 * Segment (x0, y0, z0) + (dx, dy, dz) * t against the barriers and roofs of `arena` (raycast.js castSegment): every
 * caster, every team. Writes into hit when nearer than hit.t (surface = the caller's wall surface). No allocation.
 */
export function castBarriers(arena, x0, y0, z0, dx, dy, dz, hit, surface) {
  const bs = arena.barriers;
  if (bs) {
    for (let i = 0; i < bs.length; i++) {
      const b = bs[i];
      const t = segmentAabb(x0, y0, z0, dx, dy, dz, b.minX, b.minY, b.minZ, b.maxX, b.maxY, b.maxZ);
      if (t >= 0 && t < hit.t) { hit.t = t; hit.surface = surface; hit.index = BARRIER_HIT_BASE + i; hit.zone = -1; }
    }
  }
  const rs = arena.roofs;
  if (rs) {
    for (let i = 0; i < rs.length; i++) {
      const b = rs[i];
      const t = segmentAabb(x0, y0, z0, dx, dy, dz, b.minX, b.minY, b.minZ, b.maxX, b.maxY, b.maxZ);
      if (t >= 0 && t < hit.t) { hit.t = t; hit.surface = surface; hit.index = ROOF_HIT_BASE + i; hit.zone = -1; }
    }
  }
}

const _muzzleHit = { t: 1, surface: 0, index: -1, zone: -1 };

/**
 * [C68 review S3] A mech of the own team may stand astride its barrier (it walks through) with the muzzle already
 * outside: every shot would then start beyond the curtain. aim.js muzzlePoint calls this: when the segment eye -> muzzle
 * crosses a barrier (or a roof), the muzzle is pulled back onto that face (out mutated), so the projectile / beam / strike
 * starts on the barrier and its first cast ends there (IMPACT on SURFACE.WALL). Returns true when it moved. No allocation.
 */
export function clampMuzzle(arena, ex, ey, ez, out) {
  if (!arena.barriers || arena.barriers.length === 0) return false;
  const dx = out.x - ex, dy = out.y - ey, dz = out.z - ez;
  _muzzleHit.t = 1;
  castBarriers(arena, ex, ey, ez, dx, dy, dz, _muzzleHit, 0);
  if (_muzzleHit.t >= 1) return false;
  out.x = ex + dx * _muzzleHit.t; out.y = ey + dy * _muzzleHit.t; out.z = ez + dz * _muzzleHit.t;
  return true;
}

/** Index of the barrier a hit landed on (hit.index from castSegment), -1 = not a barrier */
export const barrierOfHit = (index) => (index >= BARRIER_HIT_BASE && index < ROOF_HIT_BASE ? index - BARRIER_HIT_BASE : -1);

/**
 * Pushes a mech body (body.x / z, radius r) of `team` out of every barrier of another team (mech.js collideBody calls
 * this after the obstacles). Own barriers are passable. Mutates body; returns true when it was pushed.
 */
export function collideBarriers(arena, body, team, r) {
  const bs = arena.barriers;
  if (!bs || bs.length === 0) return false;
  let pushed = false;
  for (let i = 0; i < bs.length; i++) {
    const b = bs[i];
    if (b.team === team) continue;
    if (pushCircleOutOfRect(body, r, b.minX, b.minZ, b.maxX, b.maxZ)) pushed = true;
  }
  return pushed;
}

/** 2D: does the ground segment (x0, z0) -> (x1, z1) cross a box (slab method, no allocation) */
function segmentCrossesRect(x0, z0, x1, z1, minX, minZ, maxX, maxZ) {
  const dx = x1 - x0, dz = z1 - z0;
  let t0 = 0, t1 = 1;
  if (Math.abs(dx) < EPS) { if (x0 < minX || x0 > maxX) return false; } else {
    let a = (minX - x0) / dx, c = (maxX - x0) / dx;
    if (a > c) { const s = a; a = c; c = s; }
    if (a > t0) t0 = a;
    if (c < t1) t1 = c;
    if (t0 > t1) return false;
  }
  if (Math.abs(dz) < EPS) { if (z0 < minZ || z0 > maxZ) return false; } else {
    let a = (minZ - z0) / dz, c = (maxZ - z0) / dz;
    if (a > c) { const s = a; a = c; c = s; }
    if (a > t0) t0 = a;
    if (c < t1) t1 = c;
    if (t0 > t1) return false;
  }
  return true;
}

/**
 * Navigation API for the AI (block C69): true when a mech of `team` walking the ground segment (x0, z0) -> (x1, z1)
 * would run into a barrier of another team (boxes grown by `grow`, e.g. the mech radius). Own barriers never block.
 * Shooting / sight need no call: castSegment already stops at every barrier.
 */
export function barrierBlocks(arena, team, x0, z0, x1, z1, grow = 0) {
  const bs = arena.barriers;
  if (!bs) return false;
  for (let i = 0; i < bs.length; i++) {
    const b = bs[i];
    if (b.team === team) continue;
    if (segmentCrossesRect(x0, z0, x1, z1, b.minX - grow, b.minZ - grow, b.maxX + grow, b.maxZ + grow)) return true;
  }
  return false;
}

/**
 * For the view (BunkerView: flash where a shot hit the barrier): index of the barrier whose box (grown by eps) holds
 * the point, -1 = none. Use with IMPACT / MISSILE_HIT / MELEE_HIT events of surface SURFACE.WALL and with laser beam ends.
 */
export function barrierIndexAt(arena, x, y, z, eps = 0.05) {
  const bs = arena.barriers;
  if (!bs) return -1;
  for (let i = 0; i < bs.length; i++) {
    const b = bs[i];
    if (x >= b.minX - eps && x <= b.maxX + eps && z >= b.minZ - eps && z <= b.maxZ + eps
      && y >= b.minY - eps && y <= b.maxY + eps) return i;
  }
  return -1;
}

// ---------------------------------------------------------------------------------------------------------------------
// [C106] Round island in water (Monster Hunter map Isle, data/arenas/isle.json, docs/notes/c106-isle.md).
// Arena data: `shape: "circle"` + `water: { shoreRadius, deepRadius, warnWidth, slow }` (m from the arena centre):
//   land up to shoreRadius; shallows shoreRadius..deepRadius (walkable, leg speed x slow, 1 = no slowdown);
//   deep water from deepRadius = the mechs' boundary (a mech's centre stays within deepRadius - its radius).
//   warnWidth = the view's warning band before the boundary (the simulation does not read it).
// arena.half stays the square envelope (grids, flow fields, walls far out in the sea); arena.water = null on every
// other map, so their behaviour is bit for bit unchanged. Pure: sqrt only (no Math.hypot - engine-dependent rounding).

/**
 * Prepares arena.water from the raw arena data (world.js buildWorld): null unless shape is "circle" with a valid
 * water block. Throws on a broken block (a typo would otherwise silently turn the island into a square map).
 */
export function prepareWater(a) {
  if (!a || a.shape !== 'circle') return null;
  const w = a.water;
  const shore = w?.shoreRadius, deep = w?.deepRadius;
  if (!(Number.isFinite(shore) && Number.isFinite(deep) && shore > 0 && deep >= shore && deep <= a.size / 2)) {
    throw new Error(`arena "${a.id}": shape circle needs water { shoreRadius > 0, deepRadius >= shoreRadius, <= size / 2 }`);
  }
  const slow = Number.isFinite(w.slow) ? Math.min(1, Math.max(0, w.slow)) : 1;
  const warn = Number.isFinite(w.warnWidth) && w.warnWidth > 0 ? w.warnWidth : 0;
  const out = { shoreRadius: shore, deepRadius: deep, warnWidth: warn, slow,
    deepMax: deep, deepExtra: 0, shapeK: null, shapeC: null, shapeS: null, shapeKMax: 0, shapeNorm: 0, rayStep: 0, rayRefine: 0 };
  prepareDeepShape(a, w.deepShape, out);
  return out;
}

// [C134] Irregular deep-water edge (user 2026-12-15: "nebude to kruh, ale někde to bude dál a někde je o kus dál. blíž oproti
// současnému kruhu to už nebude"). Data water.deepShape = { extra, harmonics: [{ k, c, s }], rayStep, rayRefine }: the edge at
// the direction angle a (x = cos a, z = sin a, as the water ring of the view) lies at
//   deepRadius + extra x (1/2 + 1/2 x g(a) / norm),  g(a) = sum of c cos(k a) + s sin(k a),  norm = sum of sqrt(c^2 + s^2)
// so it is NEVER nearer than deepRadius (|g| <= norm) and at most deepRadius + extra (deepMax). A fixed shape in the data
// (not from the round seed): the same edge every round, so players can learn it, and host, network client and view need
// nothing on the wire. cos(k a) / sin(k a) come from the unit direction by complex multiplication: + - x / sqrt only, no trig
// (engine-independent like the rest of this file). Without deepShape the edge is the circle deepRadius (C106, unchanged).

/** [C134] water.deepShape -> the prepared fields of `out` (harmonics sorted by k); throws on broken data */
function prepareDeepShape(a, raw, out) {
  if (!raw) return;
  const bad = (what) => new Error(`arena "${a.id}": water.deepShape.${what}`);
  const extra = raw.extra;
  if (!(Number.isFinite(extra) && extra >= 0)) throw bad('extra must be a number >= 0');
  if (!(out.deepRadius + extra <= a.size / 2)) throw bad('extra: deepRadius + extra must stay within size / 2');
  const list = (Array.isArray(raw.harmonics) ? raw.harmonics : []).filter((h) => h && typeof h === 'object');
  const ks = [], cs = [], ss = [];
  let norm = 0;
  for (const h of list.slice().sort((p, q) => p.k - q.k)) {
    if (!(Number.isInteger(h.k) && h.k >= 1 && Number.isFinite(h.c) && Number.isFinite(h.s))) throw bad('harmonics: { k >= 1 integer, c, s numbers }');
    ks.push(h.k); cs.push(h.c); ss.push(h.s);
    norm += Math.sqrt(h.c * h.c + h.s * h.s);
  }
  if (!(norm > 0) || !(extra > 0)) return;   // no shape (a circle as before)
  if (!(Number.isFinite(raw.rayStep) && raw.rayStep > 0)) throw bad('rayStep must be a number > 0');
  if (!(Number.isInteger(raw.rayRefine) && raw.rayRefine >= 0)) throw bad('rayRefine must be an integer >= 0');
  out.deepExtra = extra;
  out.deepMax = out.deepRadius + extra;
  out.shapeK = Int32Array.from(ks);
  out.shapeC = Float64Array.from(cs);
  out.shapeS = Float64Array.from(ss);
  out.shapeKMax = ks[ks.length - 1];
  out.shapeNorm = norm;
  out.rayStep = raw.rayStep;
  out.rayRefine = raw.rayRefine;
}

/**
 * [C134] Distance of the deep-water edge from the centre in the direction of (x, z) (prepared arena.water; the circle
 * deepRadius without deepShape). (0, 0) counts as the direction +x. Pure, allocation-free, no trig.
 */
export function deepRadiusAt(w, x, z) {
  if (w.shapeK === null) return w.deepRadius;
  const r = Math.sqrt(x * x + z * z);
  const ux = r > 0 ? x / r : 1, uz = r > 0 ? z / r : 0;
  const K = w.shapeK, C = w.shapeC, S = w.shapeS;
  let ck = 1, sk = 0, n = 0, h = 0, g = 0;   // cos / sin of n x the angle
  while (n < w.shapeKMax) {
    const c2 = ck * ux - sk * uz;
    sk = sk * ux + ck * uz;
    ck = c2;
    n++;
    while (h < K.length && K[h] === n) { g += C[h] * ck + S[h] * sk; h++; }
  }
  return w.deepRadius + w.deepExtra * (0.5 + (0.5 * g) / w.shapeNorm);
}

/**
 * [C134] How far (m, 0..len) a body of radius r may go from (x, z) along the unit direction (ux, uz) and stay within the
 * island boundary (deep edge - r). The circle: exact (C110's quadratic). The irregular edge: the exit from the outer circle
 * (deepMax - r) caps the walk, then samples every rayStep m (only where it is past the inner circle deepRadius - r) and
 * rayRefine halvings of the first step that leaves. On / beyond the boundary: 0 outwards, len inwards (only inwards is free).
 * Deterministic (a fixed number of steps for the same input), no allocation. Without water: len.
 */
export function islandRayLimit(w, x, z, ux, uz, r, len) {
  if (!w) return len;
  const b = x * ux + z * uz;
  const outer = (w.shapeK === null ? w.deepRadius : w.deepMax) - r;
  const c = x * x + z * z - outer * outer;
  if (w.shapeK === null) {
    if (c >= 0) return b >= 0 ? 0 : len;
    const t = -b + Math.sqrt(b * b - c);
    return t < len ? (t > 0 ? t : 0) : len;
  }
  const r0 = Math.sqrt(x * x + z * z);
  if (r0 >= deepRadiusAt(w, x, z) - r) return b >= 0 ? 0 : len;
  let tMax = c >= 0 ? 0 : -b + Math.sqrt(b * b - c);
  if (tMax > len) tMax = len;
  const inner = w.deepRadius - r, inner2 = inner > 0 ? inner * inner : 0;
  const step = w.rayStep;
  let prev = 0;
  for (let t = step; ; t += step) {
    const tt = t < tMax ? t : tMax;
    const px = x + ux * tt, pz = z + uz * tt;
    const d2 = px * px + pz * pz;
    if (d2 > inner2 && Math.sqrt(d2) > deepRadiusAt(w, px, pz) - r) {
      let lo = prev, hi = tt;   // lo inside, hi outside
      for (let k = 0; k < w.rayRefine; k++) {
        const mid = (lo + hi) * 0.5;
        const mx = x + ux * mid, mz = z + uz * mid;
        if (Math.sqrt(mx * mx + mz * mz) > deepRadiusAt(w, mx, mz) - r) hi = mid; else lo = mid;
      }
      return lo;
    }
    prev = tt;
    if (tt >= tMax) return tMax;
  }
}

/** Distance of (x, z) from the arena centre */
const radiusOf = (x, z) => Math.sqrt(x * x + z * z);

/** Is (x, z) in the water (shallows or deep) - false on land and on every map without water */
export function insideWater(arena, x, z) {
  const w = arena.water;
  return !!w && radiusOf(x, z) > w.shoreRadius;
}

/** Is (x, z) in the deep water (beyond the mechs' boundary) - false on every map without water */
export function inDeepWater(arena, x, z) {
  const w = arena.water;
  return !!w && radiusOf(x, z) > deepRadiusAt(w, x, z);   // [C134] the irregular edge (a circle without deepShape)
}

/** Leg speed share of the water at (x, z): water.slow in the shallows (and beyond), 1 on land / without water */
export function waterSlowAt(arena, x, z) {
  const w = arena.water;
  if (!w || w.slow >= 1) return 1;
  return radiusOf(x, z) > w.shoreRadius ? w.slow : 1;
}

/**
 * Keeps a body (any object with x, z) of radius r within the island boundary (deepRadius - r): pushed straight back
 * towards the centre. Returns true when it was moved; no-op (false) without water. Monsters may call it with their own
 * radius and a larger limit through clampToRadius.
 */
export function clampToIsland(arena, body, r) {
  const w = arena.water;
  // [C134] the edge in the body's direction: the edge depends on the direction only, so the push along the radius lands
  // exactly on it (a star-shaped island)
  return !!w && clampToRadius(body, deepRadiusAt(w, body.x, body.z) - r);
}

/** Keeps body.x / z within `limit` m of the arena centre (pushed back along the radius). True when moved. */
export function clampToRadius(body, limit) {
  const lim = limit > 0 ? limit : 0;
  const d2 = body.x * body.x + body.z * body.z;
  if (d2 <= lim * lim) return false;
  const k = lim / Math.sqrt(d2);
  body.x *= k;
  body.z *= k;
  return true;
}
