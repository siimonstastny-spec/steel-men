// STEEL MEN: Crew - map layout helpers (block C28): pieces of data/mapPieces.json placed by an arena (data/arenas/<id>.json
// `pieces`, `backdrop`), their collision boxes in the world, the planet / district rule and the layout checks of
// dev/map-test.html. Pure functions: no three.js, no DOM, no randomness - the view, the test page (and a later map
// editor / the simulation's data tooling) share them.
//
//   const boxes = placementBoxes(catalog, { piece: 'earth_hall', x: 0, z: -70, rot: 0 });   // world boxes { minX.. h }
//   const obstacles = obstaclesFromPieces(catalog, arena.pieces);  // what arena.obstacles must hold (the sim reads only those;
//                                                                  // whole map: obstaclesFromArena = pieces + rifts + [C53] grid rock)
//   const errors = validateMapCultures(arena, catalog, MAP_PLANETS); // [] = ok; ArenaView logs them with console.error
//
// Rotations are quarter turns in degrees about Y in the three.js sense (rot 90: local +x -> world -z, local +z -> +x).

/** Allowed piece / member rotations (degrees) */
export const MAP_ROTATIONS = Object.freeze([0, 90, 180, 270]);

const NEUTRAL = 'neutral';

/** Quarter-turn index 0..3 of a rotation in degrees, -1 when it is no quarter turn */
export function quarterTurns(deg) {
  const r = ((Math.round(deg ?? 0) % 360) + 360) % 360;
  return r % 90 === 0 ? r / 90 : -1;
}

/** (x, z) turned by quarter turns q (three.js Y rotation); writes out = { x, z } */
export function turnXZ(x, z, q, out) {
  switch (q & 3) {
    case 1: out.x = z; out.z = -x; break;
    case 2: out.x = -x; out.z = -z; break;
    case 3: out.x = -z; out.z = x; break;
    default: out.x = x; out.z = z; break;
  }
  return out;
}

const _p = { x: 0, z: 0 };

/**
 * The model pieces (catalog entries with a file) of a piece, flattened through assemblies, each with its transform in
 * the piece's own frame: [{ id, def, dx, dz, dy, q }] (q = quarter turns). Throws on an unknown piece / bad rotation.
 */
export function flattenPiece(catalog, id, out = [], dx = 0, dz = 0, dy = 0, q = 0, depth = 0) {
  const def = catalog.pieces?.[id];
  if (!def) throw new Error(`mapPieces: unknown piece "${id}"`);
  if (depth > 8) throw new Error(`mapPieces: assembly "${id}" nests too deep`);
  if (!def.members) { out.push({ id, def, dx, dz, dy, q }); return out; }
  for (const m of def.members) {
    const mq = quarterTurns(m.rot ?? 0);
    if (mq < 0) throw new Error(`mapPieces: "${id}" member "${m.piece}" rot ${m.rot} is no quarter turn`);
    turnXZ(m.dx ?? 0, m.dz ?? 0, q, _p);
    flattenPiece(catalog, m.piece, out, dx + _p.x, dz + _p.z, dy + (m.dy ?? 0), (q + mq) & 3, depth + 1);
  }
  return out;
}

/** A local box { x, z, w, d, h } turned by q quarter turns, scaled, moved by (x, z) and raised by dy (top only) */
function placeBox(b, x, z, q, scale, dy) {
  turnXZ(b.x * scale, b.z * scale, q, _p);
  const swap = (q & 1) === 1;
  const w = (swap ? b.d : b.w) * scale;
  const d = (swap ? b.w : b.d) * scale;
  const cx = x + _p.x, cz = z + _p.z;
  return { minX: cx - w / 2, maxX: cx + w / 2, minZ: cz - d / 2, maxZ: cz + d / 2, h: (b.h + dy) * scale };
}

/**
 * Collision boxes of a placement { piece, x, z, rot, scale? } in the world: [{ minX, maxX, minZ, maxZ, h }] in catalog
 * order (members in order, each member's boxes in order).
 */
export function placementBoxes(catalog, placement) {
  const q0 = quarterTurns(placement.rot ?? 0);
  if (q0 < 0) throw new Error(`arena: piece "${placement.piece}" rot ${placement.rot} is no quarter turn`);
  const s = placement.scale ?? 1;
  const out = [];
  for (const part of flattenPiece(catalog, placement.piece)) {
    turnXZ(part.dx * s, part.dz * s, q0, _p);
    const px = placement.x + _p.x, pz = placement.z + _p.z;
    const q = (q0 + part.q) & 3;
    for (const b of part.def.boxes ?? []) out.push(placeBox(b, px, pz, q, s, part.dy));
  }
  return out;
}

/** Visual bounds of a placement in the world { minX, maxX, minZ, maxZ, h } (union of its model pieces' bounds) */
export function placementBounds(catalog, placement) {
  const q0 = quarterTurns(placement.rot ?? 0);
  const s = placement.scale ?? 1;
  const r = { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity, h: 0 };
  for (const part of flattenPiece(catalog, placement.piece)) {
    const [x0, z0, x1, z1, top] = part.def.bounds;
    turnXZ(part.dx * s, part.dz * s, q0, _p);
    const b = placeBox({ x: (x0 + x1) / 2, z: (z0 + z1) / 2, w: x1 - x0, d: z1 - z0, h: top },
      placement.x + _p.x, placement.z + _p.z, (q0 + part.q) & 3, s, part.dy);
    r.minX = Math.min(r.minX, b.minX); r.maxX = Math.max(r.maxX, b.maxX);
    r.minZ = Math.min(r.minZ, b.minZ); r.maxZ = Math.max(r.maxZ, b.maxZ);
    r.h = Math.max(r.h, b.h);
  }
  return r;
}

const round = (v, digits) => { const k = 10 ** digits; return Math.round(v * k) / k; };

/** Arena obstacles { x, z, w, d, h } (the simulation's format) of all placements, rounded to `digits` decimals */
export function obstaclesFromPieces(catalog, placements, digits = 2) {
  const out = [];
  for (const p of placements) {
    for (const b of placementBoxes(catalog, p)) {
      out.push({ x: round((b.minX + b.maxX) / 2, digits), z: round((b.minZ + b.maxZ) / 2, digits),
        w: round(b.maxX - b.minX, digits), d: round(b.maxZ - b.minZ, digits), h: round(b.h, digits) });
    }
  }
  return out;
}

/** [C53] Characters of a bunker grid row */
export const GRID_ROCK = '#';
const GRID_FREE = '.';

/**
 * [C53] Rock of a bunker arena: arena.grid = { cell (m), height (m), rows: ['....###...', ...] } covering the whole square,
 * the north row first (z = -size / 2), the west column first; '#' = rock from the ground up to `height` (the ceiling).
 * A run of '#' in one row is one box (as the proposal's script does). Obstacles { x, z, w, d, h } (the simulation's
 * format) in row order, rounded to `digits`; [] for an arena without a grid.
 */
export function gridRockBoxes(arena, digits = 2) {
  const g = arena.grid;
  if (!g) return [];
  const o = -arena.size / 2, cs = g.cell;
  const out = [];
  g.rows.forEach((row, ri) => {
    let c0 = -1;
    for (let c = 0; c <= row.length; c++) {
      const solid = c < row.length && row[c] === GRID_ROCK;
      if (solid && c0 < 0) c0 = c;
      if (!solid && c0 >= 0) {
        out.push({ x: round(o + (c0 + c) * cs / 2, digits), z: round(o + ri * cs + cs / 2, digits),
          w: round((c - c0) * cs, digits), d: round(cs, digits), h: round(g.height, digits) });
        c0 = -1;
      }
    }
  });
  return out;
}

/**
 * [C53] Shape of arena.grid: rows x cell cover the square exactly, only '.' / '#', point-mirror symmetric (the map is
 * fair like the piece slots: row r reversed = row n-1-r). Errors (empty = ok; no grid = ok).
 */
export function validateGrid(arena) {
  const g = arena.grid;
  if (!g) return [];
  const errors = [];
  const n = g.rows?.length ?? 0;
  if (!(g.cell > 0) || !(g.height > 0)) errors.push(`arena "${arena.id}": grid needs cell > 0 and height > 0`);
  if (Math.abs(n * g.cell - arena.size) > 1e-6) errors.push(`arena "${arena.id}": grid ${n} rows x ${g.cell} m != size ${arena.size}`);
  (g.rows ?? []).forEach((row, r) => {
    if (Math.abs(row.length * g.cell - arena.size) > 1e-6) errors.push(`grid row ${r}: ${row.length} cells x ${g.cell} m != size ${arena.size}`);
    if (/[^.#]/.test(row)) errors.push(`grid row ${r}: only "${GRID_FREE}" and "${GRID_ROCK}"`);
    const mirror = g.rows[n - 1 - r];
    if (mirror && row !== [...mirror].reverse().join('')) errors.push(`grid row ${r} is not the point mirror of row ${n - 1 - r}`);
  });
  return errors;
}

/**
 * [C52] Arena obstacles of the whole map: the pieces' boxes, then the rifts (arena `rifts` = low collision boxes
 * { x, z, w, d, h } a mech cannot walk through but shots and the 8 m sight pass over; the ground paints them dark),
 * then [C53] the bunker grid rock (gridRockBoxes)
 */
export function obstaclesFromArena(catalog, arena, digits = 2) {
  const out = obstaclesFromPieces(catalog, arena.pieces ?? [], digits);
  for (const r of arena.rifts ?? []) {
    out.push({ x: round(r.x, digits), z: round(r.z, digits), w: round(r.w, digits), d: round(r.d, digits), h: round(r.h, digits) });
  }
  for (const r of gridRockBoxes(arena, digits)) out.push(r);   // [C53]
  return out;
}

/**
 * The arena's `obstacles` against its pieces' boxes, rifts and [C53] grid rock (same order, each value within tol
 * metres); errors (empty = ok). An arena edited by hand must regenerate its obstacles (dev/map-test.html prints them).
 */
export function checkObstacles(arena, catalog, tol) {
  const errors = [];
  let expect;
  try { expect = obstaclesFromArena(catalog, arena); } catch (err) { return [err.message]; }
  const got = arena.obstacles ?? [];
  if (expect.length !== got.length) {
    errors.push(`arena "${arena.id}": ${got.length} obstacles, the pieces, rifts and grid rock have ${expect.length} boxes`);
    return errors;
  }
  for (let i = 0; i < expect.length; i++) {
    const e = expect[i], g = got[i];
    for (const k of ['x', 'z', 'w', 'd', 'h']) {
      if (!(Math.abs(e[k] - g[k]) <= tol)) { errors.push(`arena "${arena.id}": obstacles[${i}].${k} = ${g[k]}, piece box ${e[k]}`); break; }
    }
  }
  return errors;
}

/** Cultures of a piece (its model pieces' cultures, unique) */
export function pieceCultures(catalog, id) {
  const set = new Set();
  for (const part of flattenPiece(catalog, id)) set.add(part.def.culture ?? NEUTRAL);
  return [...set];
}

const inRect = (x, z, r) => Math.abs(x - r.x) <= r.w / 2 && Math.abs(z - r.z) <= r.d / 2;

/**
 * Planet and district rule (docs/PLAN.md, maps): every piece of `pieces`, `backdrop` and `edge` has the culture of the
 * arena's planet or 'neutral' (another culture only when the arena lists it in `allowCultures`), and its centre lies in a
 * district of its own culture (neutral pieces anywhere). Districts themselves must use allowed cultures.
 * @param {object} arena    arena data (planet, districts, allowCultures, pieces, backdrop, edge)
 * @param {object} catalog  data/mapPieces.json
 * @param {object} planets  MAP_PLANETS (src/config/maps.js)
 * @returns {string[]} errors (empty = ok)
 */
export function validateMapCultures(arena, catalog, planets) {
  const errors = [];
  const planet = planets[arena.planet];
  if (!planet) return [`arena "${arena.id}": unknown planet "${arena.planet}"`];
  const allowed = new Set([...planet.cultures, NEUTRAL, ...(arena.allowCultures ?? [])]);
  const districts = arena.districts ?? [];
  for (const d of districts) {
    if (!allowed.has(d.culture)) errors.push(`arena "${arena.id}": district culture "${d.culture}" is not of planet "${arena.planet}"`);
  }
  const check = (p, where) => {
    let cultures;
    try { cultures = pieceCultures(catalog, p.piece); } catch (err) { errors.push(`${where}: ${err.message}`); return; }
    for (const c of cultures) {
      if (!allowed.has(c)) { errors.push(`${where} "${p.piece}": culture "${c}" is not allowed on planet "${arena.planet}"`); continue; }
      if (c === NEUTRAL) continue;
      if (!districts.some((d) => d.culture === c && inRect(p.x, p.z, d))) {
        errors.push(`${where} "${p.piece}" at (${p.x}, ${p.z}): no "${c}" district there`);
      }
    }
  };
  (arena.pieces ?? []).forEach((p, i) => check(p, `pieces[${i}]`));
  // [C99] a campaign script prop (ArenaView marks it `scripted`) is a deliberate set piece of a mission (R5: an Earth
  // boat on Mars): it may be of any culture and stand outside the districts
  (arena.backdrop ?? []).forEach((p, i) => { if (p.scripted !== true) check(p, `backdrop[${i}]`); });
  const e = arena.edge;
  if (e) {
    // the edge stands on the arena border: checked at the middle of the north wall / the north-west corner
    const half = arena.size / 2;
    if (e.wall) check({ piece: e.wall, x: 0, z: -half }, 'edge.wall');
    if (e.corner) check({ piece: e.corner, x: -half, z: -half }, 'edge.corner');
  }
  return errors;
}

// ---- [C52] map environment (planet + setting) and the curved ground ------------------------------------------------

/**
 * Look of a map: the planet (MAP_PLANETS[arena.planet], decides the cultures) overridden by the arena's optional
 * `setting` (MAP_SETTINGS[arena.setting], e.g. 'asteroid' = a body without atmosphere that belongs to the planet).
 * The setting's `look` and `ground.surfaces` / `ground.markings` are merged over the planet's (keys it lacks are
 * inherited); its `sky` replaces the planet's whole sky when present (sky: null = no sky dome); its `ground.curve` and
 * `rocks` are its own. Returns { cultures, look, sky, ground: { surfaces, markings, curve }, rocks, setting, errors }.
 * An arena without `setting` gets exactly the planet's look (Okrsek 7, Predpoli, Rudy dul).
 */
export function resolveMapEnvironment(planets, settings, arena) {
  const errors = [];
  const planet = planets[arena.planet] ?? planets.earth;
  let set = null;
  if (arena.setting) {
    set = settings?.[arena.setting] ?? null;
    if (!set) errors.push(`arena "${arena.id}": unknown setting "${arena.setting}"`);
  }
  const look = set?.look ? { ...planet.look, ...set.look } : planet.look;
  const sky = set && 'sky' in set ? set.sky : planet.sky;
  const pg = planet.ground, sg = set?.ground;
  const ground = {
    surfaces: sg?.surfaces ? { ...pg.surfaces, ...sg.surfaces } : pg.surfaces,
    markings: sg?.markings ? { ...pg.markings, ...sg.markings } : pg.markings,
    curve: sg?.curve ?? pg.curve ?? null,
  };
  return { cultures: planet.cultures, look, sky, ground, rocks: set?.rocks ?? planet.rocks ?? null,
    setting: set ? arena.setting : null, errors };
}

/**
 * Drop of the curved ground (m, >= 0) at (x, z): flat inside the square |x|, |z| <= curve.start, beyond it the ground
 * falls like a sphere of curve.radius, by the distance from that square (rounded corners): d^2 / (2 radius).
 * MapGround bends its plane with it and MapRocks sets its rocks on it (one formula, no shader copy).
 */
export function groundDrop(x, z, curve) {
  if (!curve) return 0;
  const dx = Math.max(0, Math.abs(x) - curve.start), dz = Math.max(0, Math.abs(z) - curve.start);
  return (dx * dx + dz * dz) / (2 * curve.radius);
}

// ---- layout checks (dev/map-test.html) -----------------------------------------------------------------------------

/** Gap between two boxes on the ground (0 when they touch or overlap) */
export function boxGap(a, b) {
  const dx = Math.max(0, a.minX - b.maxX, b.minX - a.maxX);
  const dz = Math.max(0, a.minZ - b.maxZ, b.minZ - a.maxZ);
  return Math.hypot(dx, dz);
}

/** Overlap area of two boxes on the ground (0 = apart or only touching) */
export function boxOverlap(a, b) {
  const w = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
  const d = Math.min(a.maxZ, b.maxZ) - Math.max(a.minZ, b.minZ);
  return w > 0 && d > 0 ? w * d : 0;
}

/** Simulation box { minX, maxX, minZ, maxZ, h } of an arena obstacle { x, z, w, d, h } */
export const obstacleBox = (o) => ({ minX: o.x - o.w / 2, maxX: o.x + o.w / 2, minZ: o.z - o.d / 2, maxZ: o.z + o.d / 2, h: o.h });

/** Does the segment a -> b (ground plane) cross the box? (slab test) */
export function segmentHitsBox(ax, az, bx, bz, r) {
  let t0 = 0, t1 = 1;
  const dx = bx - ax, dz = bz - az;
  if (Math.abs(dx) < 1e-9) { if (ax < r.minX || ax > r.maxX) return false; } else {
    let u = (r.minX - ax) / dx, v = (r.maxX - ax) / dx;
    if (u > v) { const s = u; u = v; v = s; }
    t0 = Math.max(t0, u); t1 = Math.min(t1, v);
    if (t0 > t1) return false;
  }
  if (Math.abs(dz) < 1e-9) { if (az < r.minZ || az > r.maxZ) return false; } else {
    let u = (r.minZ - az) / dz, v = (r.maxZ - az) / dz;
    if (u > v) { const s = u; u = v; v = s; }
    t0 = Math.max(t0, u); t1 = Math.min(t1, v);
    if (t0 > t1) return false;
  }
  return true;
}

/** Grid of n x n points inside a zone { x, z, w, d } shrunk by margin */
export function zoneGrid(zone, n, margin) {
  const pts = [];
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      pts.push({ x: zone.x - zone.w / 2 + margin + (zone.w - 2 * margin) * (n > 1 ? i / (n - 1) : 0.5),
        z: zone.z - zone.d / 2 + margin + (zone.d - 2 * margin) * (n > 1 ? j / (n - 1) : 0.5) });
    }
  }
  return pts;
}

/**
 * Share of point pairs (n x n grid per zone, shrunk by margin) between two zones with a free line past every box of at
 * least minHeight (the proposal's sight check: such boxes hide a whole mech). 0 = the zones never see each other.
 */
export function zoneSightShare(za, zb, boxes, { samples, margin, minHeight }) {
  const blockers = boxes.filter((b) => b.h >= minHeight);
  const pa = zoneGrid(za, samples, margin), pb = zoneGrid(zb, samples, margin);
  let seen = 0;
  for (const p of pa) for (const q of pb) if (!blockers.some((b) => segmentHitsBox(p.x, p.z, q.x, q.z, b))) seen++;
  return seen / (pa.length * pb.length);
}
