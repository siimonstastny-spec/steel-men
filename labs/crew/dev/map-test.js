// STEEL MEN: Crew - checks of a big map (block C28): the arena data (data/arenas/<id>.json) against the piece catalog
// (data/mapPieces.json) and the map rules - planet / district cultures, obstacles = the pieces' collision boxes, no
// overlapping pieces, passages between buildings (and to the boundary wall) wide enough for a mech, spawn zones free of
// obstacles, no sight between the zones of a team pair - and the catalog `bounds` against the measured GLB models.
// Open dev/map-test.html through the local server (?arena=<id>, default district7); it prints "ALL OK" or the errors.
// When the obstacles do not match the pieces, the page prints the regenerated `obstacles` array to paste into the arena.
import * as THREE from 'three';
import { MAP_PATHS, MAP_PLANETS, MAP_SETTINGS, MAP_TEST, MECH_SHAPE, MODEL_ROOT_URL } from '../src/config.js';
import { ModelLibrary } from '../src/view/assets/ModelLibrary.js';
import { piecesToLoad, edgePlacements } from '../src/view/assets/MapPieceWorld.js';
import {
  boxGap, boxOverlap, checkObstacles, flattenPiece, obstacleBox, obstaclesFromArena, placementBoxes,
  placementBounds, resolveMapEnvironment,   // [C52] bridges over the rifts, map setting
  gridRockBoxes, validateGrid,   // [C53] bunker rock
  validateMapCultures, zoneSightShare,
} from '../src/view/assets/mapLayout.js';

const DEFAULT_ARENA = 'district7';
const OVERLAP_EPS = 1e-3;   // m² of overlap that still counts as touching (rounding of the data)

const out = document.getElementById('out');
const lines = [];
let failures = 0;
const log = (s) => { lines.push(s); out.innerHTML = lines.join('\n'); };
const check = (ok, label, detail = '') => {
  if (!ok) failures++;
  log(`<span class="${ok ? 'ok' : 'bad'}">${ok ? 'OK  ' : 'FAIL'}</span> ${label}${detail ? ` - ${detail}` : ''}`);
};
const info = (s) => log(`<span class="info">    ${s}</span>`);
const list = (errors, max = 12) => errors.slice(0, max).join('; ') + (errors.length > max ? ` (+${errors.length - max})` : '');

async function fetchJson(path) {
  const res = await fetch(new URL(path, MODEL_ROOT_URL));
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return res.json();
}

/** Union of boxes { minX, maxX, minZ, maxZ, h } */
function union(boxes) {
  const r = { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity, h: 0 };
  for (const b of boxes) {
    r.minX = Math.min(r.minX, b.minX); r.maxX = Math.max(r.maxX, b.maxX);
    r.minZ = Math.min(r.minZ, b.minZ); r.maxZ = Math.max(r.maxZ, b.maxZ);
    r.h = Math.max(r.h, b.h);
  }
  return r;
}

/**
 * A gap a mech can enter but that is narrower than the minimum passage (a gap under the mech's diameter is sealed:
 * nobody gets in, which is fine for the pockets along the wall)
 */
const narrow = (gap) => gap >= MECH_SHAPE.radius * 2 && gap < MAP_TEST.passageMin;

function checkLayout(arena, catalog) {
  const placements = arena.pieces ?? [];
  const boxesOf = placements.map((p) => placementBoxes(catalog, p));
  // overlaps between different pieces (collision boxes)
  const overlaps = [];
  for (let i = 0; i < placements.length; i++) {
    for (let j = i + 1; j < placements.length; j++) {
      for (const a of boxesOf[i]) {
        if (boxesOf[j].some((b) => boxOverlap(a, b) > OVERLAP_EPS)) { overlaps.push(`${placements[i].piece} / ${placements[j].piece}`); break; }
      }
    }
  }
  check(!overlaps.length, 'pieces do not overlap', list(overlaps));

  // passages between buildings and from a building to the boundary wall
  const building = placements.map((p) => {
    for (const part of flattenPiece(catalog, p.piece)) if (part.def.kind === 'building') return true;
    return false;
  });
  const half = arena.size / 2;
  const tight = [];
  let minGap = Infinity;
  for (let i = 0; i < placements.length; i++) {
    if (!building[i]) continue;
    const u = union(boxesOf[i]);
    for (const g of [half + u.minX, half - u.maxX, half + u.minZ, half - u.maxZ]) {
      if (narrow(g)) tight.push(`${placements[i].piece} - wall ${g.toFixed(2)} m`);
    }
    for (let j = i + 1; j < placements.length; j++) {
      if (!building[j]) continue;
      let g = Infinity;
      for (const a of boxesOf[i]) for (const b of boxesOf[j]) g = Math.min(g, boxGap(a, b));
      minGap = Math.min(minGap, g);
      if (narrow(g)) tight.push(`${placements[i].piece} / ${placements[j].piece} ${g.toFixed(2)} m`);
    }
  }
  check(!tight.length, `passages between buildings >= ${MAP_TEST.passageMin} m`, tight.length ? list(tight)
    : `narrowest ${minGap.toFixed(2)} m`);

  // [C53] bunker rock (arena grid): no piece stands in the rock (open door frames touch it), and the gaps between rock
  // blocks and from a building / cover piece to the rock are passages (>= passageMin) or sealed (< the mech's diameter)
  const rock = gridRockBoxes(arena).map(obstacleBox);
  if (rock.length) {
    const inRock = [], rockTight = [];
    placements.forEach((p, i) => {
      if (boxesOf[i].some((a) => rock.some((r) => boxOverlap(a, r) > OVERLAP_EPS))) inRock.push(p.piece);
      const low = flattenPiece(catalog, p.piece).every((part) => part.def.kind === 'low');
      if (low) return;
      // [C53 V1] like building pairs: the smallest gap of the WHOLE piece to each rock block (a pair sealed against the
      // rock by its nearer box is no narrow passage, though its farther box stands 7 m off the same block)
      for (const r of rock) {
        let g = Infinity;
        for (const a of boxesOf[i]) g = Math.min(g, boxGap(a, r));
        if (narrow(g)) rockTight.push(`${p.piece} (${p.x}, ${p.z}) - rock ${g.toFixed(2)} m`);
      }
    });
    for (let i = 0; i < rock.length; i++) {
      for (let j = i + 1; j < rock.length; j++) { const g = boxGap(rock[i], rock[j]); if (narrow(g)) rockTight.push(`rock ${i} / ${j} ${g.toFixed(2)} m`); }
    }
    check(!inRock.length, `no piece stands in the grid rock (${rock.length} blocks)`, list(inRock));
    check(!rockTight.length, `passages along the rock >= ${MAP_TEST.passageMin} m (buildings and cover)`, list([...new Set(rockTight)]));
  }

  // [C52] rifts (arena `rifts`: low collision boxes a mech cannot cross, in `obstacles` after the pieces): no piece stands
  // in a rift (bridges excepted: kind 'bridge' spans it without collision), the gaps from a building / cover piece and from
  // the boundary wall to a rift are passages or sealed, and every gap between two rift boxes of one line (a crossing) is
  // >= passageMin and has a bridge over it. The spawn zones are checked below (rifts are obstacles).
  const rifts = (arena.rifts ?? []).map(obstacleBox);
  if (rifts.length) {
    const kinds = placements.map((p) => flattenPiece(catalog, p.piece).map((part) => part.def.kind));
    const bridges = placements.filter((p, i) => kinds[i].every((k) => k === 'bridge')).map((p) => placementBounds(catalog, p));
    const inRift = [], riftTight = [];
    placements.forEach((p, i) => {
      if (kinds[i].every((k) => k === 'bridge')) return;
      if (boxesOf[i].some((a) => rifts.some((r) => boxOverlap(a, r) > OVERLAP_EPS))) inRift.push(p.piece);
      if (kinds[i].every((k) => k === 'low')) return;
      for (const a of boxesOf[i]) {
        for (const r of rifts) { const g = boxGap(a, r); if (narrow(g)) riftTight.push(`${p.piece} (${p.x}, ${p.z}) - rift ${g.toFixed(2)} m`); }
      }
    });
    rifts.forEach((r, i) => {
      for (const g of [half + r.minX, half - r.maxX, half + r.minZ, half - r.maxZ]) if (narrow(g)) riftTight.push(`rift ${i} - wall ${g.toFixed(2)} m`);
    });
    const crossings = [], unbridged = [];
    for (let i = 0; i < rifts.length; i++) {
      for (let j = i + 1; j < rifts.length; j++) {
        const a = rifts[i], b = rifts[j];
        // one line along x (same z band) or along z (same x band); the gap between them is a crossing
        const alongX = Math.abs(a.minZ - b.minZ) < OVERLAP_EPS && Math.abs(a.maxZ - b.maxZ) < OVERLAP_EPS;
        const alongZ = Math.abs(a.minX - b.minX) < OVERLAP_EPS && Math.abs(a.maxX - b.maxX) < OVERLAP_EPS;
        if (!alongX && !alongZ) continue;
        const g = boxGap(a, b);
        if (!(g > 0)) continue;
        if (rifts.some((c, k) => k !== i && k !== j && (alongX
          ? Math.abs(c.minZ - a.minZ) < OVERLAP_EPS && c.minX >= Math.min(a.maxX, b.maxX) - OVERLAP_EPS && c.maxX <= Math.max(a.minX, b.minX) + OVERLAP_EPS
          : Math.abs(c.minX - a.minX) < OVERLAP_EPS && c.minZ >= Math.min(a.maxZ, b.maxZ) - OVERLAP_EPS && c.maxZ <= Math.max(a.minZ, b.minZ) + OVERLAP_EPS))) continue;   // not neighbours
        const gap = alongX
          ? { minX: Math.min(a.maxX, b.maxX), maxX: Math.max(a.minX, b.minX), minZ: a.minZ, maxZ: a.maxZ }
          : { minX: a.minX, maxX: a.maxX, minZ: Math.min(a.maxZ, b.maxZ), maxZ: Math.max(a.minZ, b.minZ) };
        crossings.push(`rifts ${i} / ${j} ${g.toFixed(2)} m`);
        if (g < MAP_TEST.passageMin) riftTight.push(`crossing rifts ${i} / ${j} ${g.toFixed(2)} m`);
        // a bridge spans the rift's width over the gap (its deck lies across the gap's middle)
        const cx = (gap.minX + gap.maxX) / 2, cz = (gap.minZ + gap.maxZ) / 2;
        const spans = bridges.some((br) => (alongX
          ? br.minZ <= gap.minZ + MAP_TEST.obstacleTolerance && br.maxZ >= gap.maxZ - MAP_TEST.obstacleTolerance && cx > br.minX && cx < br.maxX
          : br.minX <= gap.minX + MAP_TEST.obstacleTolerance && br.maxX >= gap.maxX - MAP_TEST.obstacleTolerance && cz > br.minZ && cz < br.maxZ));
        if (!spans) unbridged.push(`rifts ${i} / ${j} (${cx.toFixed(1)}, ${cz.toFixed(1)})`);
      }
    }
    check(!inRift.length, `no piece stands in a rift (${rifts.length} rift boxes; bridges excepted)`, list(inRift));
    check(!riftTight.length, `passages along the rifts >= ${MAP_TEST.passageMin} m (buildings, cover, wall, crossings)`, list([...new Set(riftTight)]));
    check(crossings.length > 0 && !unbridged.length, 'every crossing of a rift has a bridge over it',
      unbridged.length ? list(unbridged) : crossings.join(', ') || 'no crossing');
  }

  // spawn zones (block C27)
  const zones = arena.spawnZones?.zones ?? [];
  if (!zones.length) { info('no spawnZones: zone checks skipped'); return; }
  const obstacles = (arena.obstacles ?? []).map(obstacleBox);
  const blocked = [];
  for (const z of zones) {
    const zb = { minX: z.x - z.w / 2, maxX: z.x + z.w / 2, minZ: z.z - z.d / 2, maxZ: z.z + z.d / 2 };
    obstacles.forEach((o, i) => { if (boxOverlap(zb, o) > 0) blocked.push(`zone ${z.id} / obstacles[${i}]`); });
    if (zb.minX < -half || zb.maxX > half || zb.minZ < -half || zb.maxZ > half) blocked.push(`zone ${z.id} leaves the arena`);
  }
  check(!blocked.length, 'spawn zones are free of obstacles', list(blocked));

  const byId = new Map(zones.map((z) => [z.id, z]));
  const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);
  const teamPairs = new Set((arena.spawnZones.teamPairs ?? []).map(([a, b]) => pairKey(a, b)));
  const seen = [];
  const others = [];
  for (let i = 0; i < zones.length; i++) {
    for (let j = i + 1; j < zones.length; j++) {
      const share = zoneSightShare(zones[i], zones[j], obstacles, MAP_TEST.sight);
      const label = `${zones[i].id}-${zones[j].id} ${(share * 100).toFixed(1)} %`;
      if (teamPairs.has(pairKey(zones[i].id, zones[j].id))) { if (share > 0) seen.push(label); } else if (share > 0) others.push(label);
    }
  }
  for (const k of teamPairs) {
    const [a, b] = k.split('|');
    if (!byId.has(a) || !byId.has(b)) seen.push(`team pair ${a}-${b}: unknown zone`);
  }
  check(!seen.length, 'team-pair zones never see each other', list(seen));
  info(others.length ? `sight between other zones (FFA): ${others.join(', ')}` : 'no sight between any two zones');
}

/** Measured bounds [minX, minZ, maxX, maxZ, maxY] of a loaded model piece (root frame) */
const _box = new THREE.Box3();
function measuredBounds(model) {
  const r = new THREE.Box3();
  for (const part of model.parts) {
    if (!part.geometry.boundingBox) part.geometry.computeBoundingBox();
    r.union(_box.copy(part.geometry.boundingBox).applyMatrix4(part.matrix));
  }
  return [r.min.x, r.min.z, r.max.x, r.max.z, r.max.y];
}

async function checkModels(arena, catalog) {
  const placements = [...(arena.pieces ?? []), ...edgePlacements(catalog, arena, 0), ...(arena.backdrop ?? [])];
  const needed = piecesToLoad(catalog, placements);
  const library = new ModelLibrary();
  try {
    const models = await library.loadMapPieces(catalog.dir, needed);
    const missing = needed.filter((e) => !models.has(`${e.file}|${e.root}`)).map((e) => `${e.file}:${e.root}`);
    check(!missing.length, `every model piece the map uses loads (${needed.length})`, list(missing));
    const off = [];
    let triangles = 0;
    for (const [id, def] of Object.entries(catalog.pieces)) {
      if (!def.file) continue;
      const model = models.get(`${def.file}|${def.root}`);
      if (!model) continue;
      for (const part of model.parts) triangles += (part.geometry.index ? part.geometry.index.count : part.geometry.attributes.position.count) / 3;
      const m = measuredBounds(model);
      if (def.bounds.some((v, k) => Math.abs(v - m[k]) > MAP_TEST.boundsTolerance)) {
        off.push(`${id}: catalog [${def.bounds.join(', ')}], model [${m.map((v) => v.toFixed(2)).join(', ')}]`);
      }
    }
    check(!off.length, `catalog bounds match the models (±${MAP_TEST.boundsTolerance} m)`, list(off, 6));
    info(`model pieces loaded: ${models.size}, triangles of one copy each: ${Math.round(triangles)}`);
  } finally {
    library.dispose();
  }
}

async function run() {
  const id = new URLSearchParams(location.search).get('arena') ?? DEFAULT_ARENA;
  log(`map test: arena "${id}"`);
  const [arena, catalog] = await Promise.all([fetchJson(`${MAP_PATHS.arenaDir}${id}.json`), fetchJson(MAP_PATHS.pieces)]);
  check(!!MAP_PLANETS[arena.planet], `planet "${arena.planet}" is known`);
  if (arena.setting) {   // [C52] look independent of the planet (MAP_SETTINGS)
    const envErrors = resolveMapEnvironment(MAP_PLANETS, MAP_SETTINGS, arena).errors;
    check(!envErrors.length, `setting "${arena.setting}" is known (MAP_SETTINGS)`, list(envErrors));
  }

  const cultures = validateMapCultures(arena, catalog, MAP_PLANETS);
  check(!cultures.length, 'one planet, cultures only by districts', list(cultures));

  // [C53] bunker: the grid covers the square and is point-symmetric; rock, edge walls and ceiling share one height
  if (arena.grid || arena.ceiling) {
    const gridErrors = validateGrid(arena);
    const h = arena.grid?.height;
    check(!gridErrors.length && h > 0 && arena.ceiling === h && arena.wallHeight === h,
      'bunker: grid rock = ceiling = wall height, grid covers the square, point-symmetric',
      gridErrors.length ? list(gridErrors) : `grid ${arena.grid?.rows?.length ?? 0} x ${arena.grid?.cell} m, rock ${h} m, ceiling ${arena.ceiling} m, walls ${arena.wallHeight} m`);
  }

  const obstacleErrors = checkObstacles(arena, catalog, MAP_TEST.obstacleTolerance);
  check(!obstacleErrors.length, `obstacles = the pieces' collision boxes (+ rifts, grid rock) (±${MAP_TEST.obstacleTolerance} m, ${arena.obstacles?.length ?? 0})`,
    list(obstacleErrors, 6));
  if (obstacleErrors.length) {
    let regenerated = '';
    try { regenerated = obstaclesFromArena(catalog, arena).map((o) => `    ${JSON.stringify(o)}`).join(',\n'); } catch (err) { regenerated = err.message; }
    log(`regenerated "obstacles":\n<textarea readonly>[\n${regenerated}\n]</textarea>`);
  }

  checkLayout(arena, catalog);
  await checkModels(arena, catalog);
}

run()
  .catch((err) => check(false, 'test run', err.stack ?? String(err)))
  .finally(() => log(failures ? `\n<span class="bad">${failures} FAILED</span>` : '\n<span class="ok">ALL OK</span>'));
