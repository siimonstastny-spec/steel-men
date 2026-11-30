// Steel Men – [C7-shot] direct-fire line: walls stop shots in 2D (docs/notes/c7-boj-pohyb.md).
//
// A direct shot (every weapon class but 'artillery', neither the shooter nor the target in the air) is blocked by
//   • tall map obstacles (GameMap.losBlockers, >= LOS.minHeight) – flat: their height no longer matters, a tall mech
//     cannot shoot over the top edge any more,
//   • player-built walls: wall segments, gates and posts (any height), once complete and alive; scenario entities on map
//     walls (campaign gates) while alive and not opened by the `gate` action.
// Exceptions: a turret standing on a wall post (stats.placement 'post') shoots over its own / allied walls; a target that
// is itself a wall / gate / post is aimed at on its nearest box point (walls touching it there do not count); a segment
// starting inside a box is not blocked by that box (a unit hugging / standing in it).
// Pure 2D geometry; two uniform grids (map blockers per losBlockers array, walls rebuilt once per world tick) so a query
// only tests the boxes in the cells the line crosses. No allocation per query; deterministic (no rng, fixed orders).
import { LOS, C7_SHOT } from '../config.js';
import { areAllies } from './Alliances.js';

const EPS = 1e-9;  // numeric guard (not a tuning value)

/** Wall segment / gate (stretched box along its line) – same test as Combat.footprintBox */
export const isWallSegment = (u) => !!u?.isStructure && typeof u.length === 'number' && typeof u.halfThick === 'number';
/** Any wall piece: player segment, gate or post, or a scenario entity standing on map walls (a closed campaign gate) */
export const isWallPiece = (u) => isWallSegment(u) || (!!u?.isStructure && (u.stats?.placement === 'wall' || (u.isEntity === true && u.onWall === true)));
/** Turret mounted on a wall post */
const isWallTurret = (u) => !!u?.isStructure && u.stats?.placement === 'post';

// ---------- grids ----------

class Grid {
  n = 0;
  cell = 1;
  half = 0;
  cells = [];   // per cell: item indices
  used = [];    // cells filled since the last clear

  reset(size, cell) {
    const n = Math.max(1, Math.ceil(size / cell));
    if (n !== this.n) { this.n = n; this.cells = Array.from({ length: n * n }, () => []); this.used.length = 0; }
    this.cell = cell;
    this.half = size / 2;
    this.clear();
  }

  clear() {
    for (let i = 0; i < this.used.length; i++) this.cells[this.used[i]].length = 0;
    this.used.length = 0;
  }

  col(x) { return Math.min(this.n - 1, Math.max(0, Math.floor((x + this.half) / this.cell))); }

  /** Puts item `idx` into every cell its world AABB touches */
  insert(idx, x0, z0, x1, z1) {
    const c0 = this.col(x0), c1 = this.col(x1), r0 = this.col(z0), r1 = this.col(z1);
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const list = this.cells[r * this.n + c];
        if (list.length === 0) this.used.push(r * this.n + c);
        list.push(idx);
      }
    }
  }
}

const mapGrid = new Grid();
let mapSource = null;          // losBlockers array the map grid was built from
let mapStamp = new Uint32Array(0);

const wallGrid = new Grid();
let wallWorld = null;
let wallTick = -1;
let wallLen = -1;              // world.structures.length when the wall grid was built
let wallStamp = new Uint32Array(0);
const walls = [];              // pooled { unit, x, z, dirX, dirZ, halfA, halfB }
let wallCount = 0;
let stamp = 0;

function buildMapGrid(world, blockers) {
  mapSource = blockers;
  mapGrid.reset(world.map.size, C7_SHOT.gridCell);
  if (mapStamp.length < blockers.length) mapStamp = new Uint32Array(blockers.length);
  else mapStamp.fill(0);
  for (let i = 0; i < blockers.length; i++) {
    const o = blockers[i];
    const ex = o.radius ?? o.halfX;
    const ez = o.radius ?? o.halfZ;
    mapGrid.insert(i, o.x - ex, o.z - ez, o.x + ex, o.z + ez);
  }
}

function buildWallGrid(world) {
  wallWorld = world;
  wallTick = world.tick;
  wallLen = world.structures.length;
  wallGrid.reset(world.map.size, C7_SHOT.gridCell);
  wallCount = 0;
  const list = world.structures;
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    if (s.removed || !s.footprint || !isWallPiece(s)) continue;
    const w = walls[wallCount] ?? (walls[wallCount] = { unit: null, x: 0, z: 0, dirX: 1, dirZ: 0, halfA: 0, halfB: 0 });
    w.unit = s;
    w.x = s.position.x;
    w.z = s.position.z;
    if (isWallSegment(s)) {
      const yaw = s.rotation.y;
      w.dirX = Math.cos(yaw); w.dirZ = -Math.sin(yaw); w.halfA = s.length / 2; w.halfB = s.halfThick;
    } else {
      w.dirX = 1; w.dirZ = 0; w.halfA = s.footprint.halfX; w.halfB = s.footprint.halfZ;
    }
    // footprint = world AABB of the box (WallSegment.setup turns it with the line)
    wallGrid.insert(wallCount, w.x - s.footprint.halfX, w.z - s.footprint.halfZ, w.x + s.footprint.halfX, w.z + s.footprint.halfZ);
    wallCount++;
  }
  for (let i = wallCount; i < walls.length; i++) walls[i].unit = null; // no stale references
  if (wallStamp.length < wallCount) wallStamp = new Uint32Array(walls.length);
  else wallStamp.fill(0);
}

// ---------- geometry ----------

/**
 * Entry fraction of segment (ax,az)→(bx,bz) into the axis box |x| < hx, |z| < hz (box-local coordinates), or -1 when it
 * misses or starts inside.
 */
function boxEnterT(ax, az, bx, bz, hx, hz) {
  if (Math.abs(ax) < hx && Math.abs(az) < hz) return -1;
  const dx = bx - ax;
  const dz = bz - az;
  let lo = 0;
  let hi = 1;
  if (Math.abs(dx) < EPS) { if (Math.abs(ax) >= hx) return -1; } else {
    const a = (-hx - ax) / dx; const b = (hx - ax) / dx;
    lo = Math.max(lo, Math.min(a, b)); hi = Math.min(hi, Math.max(a, b));
  }
  if (Math.abs(dz) < EPS) { if (Math.abs(az) >= hz) return -1; } else {
    const a = (-hz - az) / dz; const b = (hz - az) / dz;
    lo = Math.max(lo, Math.min(a, b)); hi = Math.min(hi, Math.max(a, b));
  }
  return lo > hi ? -1 : lo;
}

function circleEnterT(ax, az, bx, bz, ox, oz, r) {
  const dx = bx - ax;
  const dz = bz - az;
  const px = ox - ax;
  const pz = oz - az;
  const a = dx * dx + dz * dz;
  const r2 = r * r;
  if (a < EPS || px * px + pz * pz < r2) return -1;
  const proj = (px * dx + pz * dz) / a;
  const perp2 = px * px + pz * pz - proj * proj * a;
  if (perp2 >= r2) return -1;
  const t = proj - Math.sqrt((r2 - perp2) / a);
  return t < 0 || t > 1 ? -1 : t;
}

// ---------- query ----------

let qShooter = null;
let qTarget = null;
let qOwnWalls = false;  // shooter is a wall turret: its own / allied walls never block
let qEndSlack = 1;      // wall hits at t beyond this are ignored (target = wall: pieces joining it at the aim point)
let lastBlocker = null; // wall piece that stopped the last directBlockT query (null = clear or a map obstacle)

/** [C7-shot] Wall piece (structure) that stopped the last directBlockT, or null (clear / map obstacle). Read at once. */
export const lastShotBlocker = () => lastBlocker;

function testCellMap(c, ax, az, bx, bz, best) {
  const list = mapGrid.cells[c];
  for (let i = 0; i < list.length; i++) {
    const k = list[i];
    if (mapStamp[k] === stamp) continue;
    mapStamp[k] = stamp;
    const o = mapSource[k];
    const t = o.radius !== undefined
      ? circleEnterT(ax, az, bx, bz, o.x, o.z, o.radius)
      : boxEnterT(ax - o.x, az - o.z, bx - o.x, bz - o.z, o.halfX, o.halfZ);
    if (t >= 0 && t < best) best = t;
  }
  return best;
}

function testCellWalls(c, ax, az, bx, bz, best) {
  const list = wallGrid.cells[c];
  for (let i = 0; i < list.length; i++) {
    const k = list[i];
    if (wallStamp[k] === stamp) continue;
    wallStamp[k] = stamp;
    const w = walls[k];
    const s = w.unit;
    if (s === qTarget || s === qShooter || s.destroyed || s.removed || s.dead || !s.complete || s.gateOpen === true) continue;
    if (qOwnWalls && areAllies(qShooter.team, s.team)) continue;
    const rax = ax - w.x, raz = az - w.z, rbx = bx - w.x, rbz = bz - w.z;
    const t = boxEnterT(rax * w.dirX + raz * w.dirZ, -rax * w.dirZ + raz * w.dirX,
      rbx * w.dirX + rbz * w.dirZ, -rbx * w.dirZ + rbz * w.dirX, w.halfA, w.halfB);
    if (t >= 0 && t < best && t <= qEndSlack) { best = t; lastBlocker = s; }
  }
  return best;
}

/** Walks the cells of a grid along the segment in order (Amanatides–Woo); stops once a cell starts beyond `best` */
function walk(grid, ax, az, bx, bz, best, testCell) {
  const n = grid.n;
  const cs = grid.cell;
  let c = grid.col(ax);
  let r = grid.col(az);
  const ec = grid.col(bx);
  const er = grid.col(bz);
  const dx = bx - ax;
  const dz = bz - az;
  const stepC = dx > 0 ? 1 : -1;
  const stepR = dz > 0 ? 1 : -1;
  const tdC = Math.abs(dx) < EPS ? Infinity : cs / Math.abs(dx);
  const tdR = Math.abs(dz) < EPS ? Infinity : cs / Math.abs(dz);
  const edgeC = (c + (dx > 0 ? 1 : 0)) * cs - grid.half;
  const edgeR = (r + (dz > 0 ? 1 : 0)) * cs - grid.half;
  let tC = Math.abs(dx) < EPS ? Infinity : (edgeC - ax) / dx;
  let tR = Math.abs(dz) < EPS ? Infinity : (edgeR - az) / dz;
  let tCell = 0;
  for (let guard = 0; guard <= 2 * n + 2; guard++) {
    if (tCell > best) break;
    best = testCell(r * n + c, ax, az, bx, bz, best);
    if (c === ec && r === er) break;
    if (tC < tR) { tCell = tC; tC += tdC; c += stepC; } else { tCell = tR; tR += tdR; r += stepR; }
    if (c < 0 || r < 0 || c >= n || r >= n || tCell > 1) break;
  }
  return best;
}

/** Wall grid valid for this world now? Key: world, tick and structure count (a save / rollback may repeat a tick) */
function ensureWalls(world) {
  if (wallWorld !== world || wallTick !== world.tick || wallLen !== world.structures.length) buildWallGrid(world);
}

// Map blockers part of a query (stamp already advanced): best t so far → best t
function mapBlockT(world, ax, az, bx, bz, best) {
  if (!LOS.enabled || !world.map.losBlockers) return best;
  const blockers = world.map.losBlockers(world, LOS.minHeight);
  if (blockers !== mapSource) buildMapGrid(world, blockers);
  return blockers.length ? walk(mapGrid, ax, az, bx, bz, best, testCellMap) : best;
}

function nextStamp() {
  stamp = (stamp + 1) >>> 0;
  if (stamp === 0) { stamp = 1; mapStamp.fill(0); wallStamp.fill(0); }
}

/**
 * Fraction (0..1) along (ax,az)→(target) where a direct shot from `shooter` is first stopped by a wall (map or player),
 * or -1 when the line is clear. `bx, bz` = the aim point; for a wall target it is replaced by the target box point
 * nearest to the start. Artillery / aircraft are the caller's business (they never ask).
 */
export function directBlockT(world, shooter, target, ax, az, bx, bz) {
  if (!world?.map) return -1;
  if (wallTarget(target)) {
    nearestBoxPoint(target, ax, az);
    bx = _end.x; bz = _end.z;
  }
  const dx = bx - ax, dz = bz - az;
  const len = Math.sqrt(dx * dx + dz * dz); // (sqrt is exactly rounded, Math.hypot is not: lockstep)
  if (len < EPS) return -1;
  nextStamp();
  lastBlocker = null;
  let best = mapBlockT(world, ax, az, bx, bz, Infinity);
  if (C7_SHOT.wallsBlock && world.structures) {
    ensureWalls(world);
    if (wallCount) {
      qShooter = shooter;
      qTarget = target;
      qOwnWalls = isWallTurret(shooter);
      qEndSlack = wallTarget(target) ? 1 - C7_SHOT.wallTargetSlack / len : 1;
      best = walk(wallGrid, ax, az, bx, bz, best, testCellWalls);
      qShooter = null;
      qTarget = null;
    }
  }
  return best === Infinity ? -1 : best;
}

const wallTarget = (u) => isWallPiece(u);
const _end = { x: 0, z: 0 };

// Point of the target's footprint box nearest to (px, pz) → _end
function nearestBoxPoint(target, px, pz) {
  let dirX = 1, dirZ = 0, ha = target.footprint?.halfX ?? 0, hb = target.footprint?.halfZ ?? 0;
  if (isWallSegment(target)) {
    const yaw = target.rotation.y;
    dirX = Math.cos(yaw); dirZ = -Math.sin(yaw); ha = target.length / 2; hb = target.halfThick;
  }
  const dx = px - target.position.x;
  const dz = pz - target.position.z;
  const a = Math.max(-ha, Math.min(ha, dx * dirX + dz * dirZ));
  const b = Math.max(-hb, Math.min(hb, -dx * dirZ + dz * dirX));
  _end.x = target.position.x + a * dirX - b * dirZ;
  _end.z = target.position.z + a * dirZ + b * dirX;
}

/**
 * First wall piece (structure) on the direct line from `shooter` to `target`, or null – for breaching. Only when it stands
 * before any map blocker (no breaching a wall behind a rock); a wall target's joined pieces (wallTargetSlack) do not count.
 */
export function blockingWall(world, shooter, target) {
  if (!world?.map || !C7_SHOT.wallsBlock || !world.structures) return null;
  ensureWalls(world);
  let bx = target.position.x, bz = target.position.z;
  const ax = shooter.position.x, az = shooter.position.z;
  const isWall = wallTarget(target);
  if (isWall) { nearestBoxPoint(target, ax, az); bx = _end.x; bz = _end.z; }
  const dx = bx - ax, dz = bz - az;
  const len = Math.sqrt(dx * dx + dz * dz);
  if (len < EPS || !wallCount) return null;
  nextStamp();
  const mapT = mapBlockT(world, ax, az, bx, bz, Infinity);
  const limit = Math.min(mapT, isWall ? 1 - C7_SHOT.wallTargetSlack / len : 1);
  let found = null;
  let bestT = Infinity;
  for (let k = 0; k < wallCount; k++) { // breaching is rare (approach stuck): plain loop, fixed order
    const w = walls[k];
    const s = w.unit;
    if (s === target || s === shooter || s.destroyed || s.removed || s.dead || !s.complete || s.gateOpen === true) continue;
    const rax = ax - w.x, raz = az - w.z, rbx = bx - w.x, rbz = bz - w.z;
    const t = boxEnterT(rax * w.dirX + raz * w.dirZ, -rax * w.dirZ + raz * w.dirX,
      rbx * w.dirX + rbz * w.dirZ, -rbx * w.dirZ + rbz * w.dirX, w.halfA, w.halfB);
    if (t >= 0 && t < bestT && t <= limit) { bestT = t; found = s; }
  }
  return found;
}

/** Drops every reference the caches keep (World.dispose): the world, the map blockers, the pooled wall entries */
export function resetShotLine() {
  wallWorld = null;
  wallTick = -1;
  wallLen = -1;
  wallCount = 0;
  for (let i = 0; i < walls.length; i++) walls[i].unit = null;
  mapSource = null;
  lastBlocker = null;
  wallGrid.clear();
  mapGrid.clear();
}
