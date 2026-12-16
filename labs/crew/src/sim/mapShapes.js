// STEEL MEN: Crew - [C138 B1] map collision from the models: the arena's piece placements composed into obstacles from
// the piece catalog (data/mapPieces.json) and the generated model shapes (data/mapPieceShapes.json,
// tools/buildings/gen-shapes.ps1). Pure (no fetch, no three.js, no DOM): the loaders fetch both files and call
// attachMapCollision; the simulation (world.js buildWorld) reads the attached list. Proposal and rules:
// docs/maps/buildings-fps-proposal.md, docs/notes/c138-buildings.md.
//
// Data:
//   arena.collision = "model"   the arena's static collision comes from the shapes (other arenas: their `obstacles`)
//   shapes.pieces.<id> = { boxes: [{ x, z, w, d, y, h }], cylinders: [{ x, z, r, y, h }] } in the piece's own frame
//     (y = bottom, h = top above the ground); a model piece without an entry keeps its catalog `boxes` (from the
//     ground to h); shapes.walkLimit = mech height + headroom the generator classified the runs with
//   attached: arena.modelObstacles = [{ x, z, w, d, y, h } | { x, z, r, y, h }] (world frame, the pieces' shapes in
//     placement order, then the arena's own obstacles past the pieces' catalog boxes = rifts, slots, grid rock), and
//     arena.modelWalkLimit. Both are part of the arena data, so the network data fingerprint (dataFingerprint) covers
//     them: host and client must compose the same collision.
//
// Placement rules = the view's (src/view/assets/mapLayout.js re-exports the helpers below): quarter turns about Y in the
// three.js sense (rot 90: local +x -> world -z), `scale` scales everything, an assembly member's `dy` raises its shapes
// (a shape starting on the ground stays on the ground, like the catalog boxes: they never float).

import { MAP_COLLISION } from '../config/maps.js';   // plain constants (rounding of the composed shapes)

/** Allowed piece / member rotations (degrees) */
export const MAP_ROTATIONS = Object.freeze([0, 90, 180, 270]);

/** Value of arena.collision that switches an arena to the model shapes */
export const MODEL_COLLISION = 'model';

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

const round = (v, digits) => { const k = 10 ** digits; return Math.round(v * k) / k; };

/** Bottom of a placed shape: a shape on the ground stays there, a raised one rises with the member (x scale) */
const placedBottom = (y, dy, s) => (y > 0 ? (y + dy) * s : 0);

/**
 * World collision of the arena's pieces from the model shapes + the arena's own obstacles past the pieces' catalog
 * boxes (rifts, slots, grid rock - they keep their order). Returns [{ x, z, w, d, y, h } | { x, z, r, y, h }] rounded
 * to `digits`. Throws on an unknown piece, a bad rotation or an arena whose `obstacles` are shorter than its pieces'
 * catalog boxes (they must have been regenerated: dev/map-test.html).
 */
export function composeModelObstacles(arena, catalog, shapes, digits = MAP_COLLISION.digits) {
  const out = [];
  let catalogBoxes = 0;
  const table = shapes?.pieces ?? {};
  for (const pl of arena.pieces ?? []) {
    const q0 = quarterTurns(pl.rot ?? 0);
    if (q0 < 0) throw new Error(`arena "${arena.id}": piece "${pl.piece}" rot ${pl.rot} is no quarter turn`);
    const s = pl.scale ?? 1;
    for (const part of flattenPiece(catalog, pl.piece)) {
      turnXZ(part.dx * s, part.dz * s, q0, _p);
      const px = pl.x + _p.x, pz = pl.z + _p.z;
      const q = (q0 + part.q) & 3;
      const swap = (q & 1) === 1;
      catalogBoxes += (part.def.boxes ?? []).length;
      const shape = table[part.id];
      const boxes = shape ? shape.boxes ?? [] : (part.def.boxes ?? []);
      for (const b of boxes) {
        turnXZ(b.x * s, b.z * s, q, _p);
        out.push({ x: round(px + _p.x, digits), z: round(pz + _p.z, digits),
          w: round((swap ? b.d : b.w) * s, digits), d: round((swap ? b.w : b.d) * s, digits),
          y: round(placedBottom(b.y ?? 0, part.dy, s), digits), h: round((b.h + part.dy) * s, digits) });
      }
      for (const c of shape?.cylinders ?? []) {
        turnXZ(c.x * s, c.z * s, q, _p);
        out.push({ x: round(px + _p.x, digits), z: round(pz + _p.z, digits), r: round(c.r * s, digits),
          y: round(placedBottom(c.y ?? 0, part.dy, s), digits), h: round((c.h + part.dy) * s, digits) });
      }
    }
  }
  const own = arena.obstacles ?? [];
  if (own.length < catalogBoxes) {
    throw new Error(`arena "${arena.id}": ${own.length} obstacles, its pieces alone have ${catalogBoxes} catalog boxes`);
  }
  for (let i = catalogBoxes; i < own.length; i++) out.push(own[i]);
  return out;
}

/**
 * Attaches the composed collision to an arena with `collision: "model"` (arena.modelObstacles, arena.modelWalkLimit);
 * other arenas are returned untouched. Idempotent (a cached arena object is composed once). Returns the arena.
 */
export function attachMapCollision(arena, catalog, shapes) {
  if (!arena || arena.collision !== MODEL_COLLISION || arena.modelObstacles) return arena;
  if (!catalog || !shapes) throw new Error(`arena "${arena.id}": model collision needs the piece catalog and the shapes`);
  arena.modelObstacles = composeModelObstacles(arena, catalog, shapes);
  arena.modelWalkLimit = shapes.walkLimit;
  return arena;
}

/**
 * Simulation box of an arena obstacle entry: { minX, maxX, minZ, maxZ, minY, maxY } (+ cx, cz, r for a cylinder:
 * the box is its bounding square, the 2D users that know no cylinder treat it as that square).
 */
export function obstacleFromData(o) {
  const minY = o.y ?? 0;
  if (o.r !== undefined) {
    return { minX: o.x - o.r, maxX: o.x + o.r, minZ: o.z - o.r, maxZ: o.z + o.r, minY, maxY: o.h, cx: o.x, cz: o.z, r: o.r };
  }
  return { minX: o.x - o.w / 2, maxX: o.x + o.w / 2, minZ: o.z - o.d / 2, maxZ: o.z + o.d / 2, minY, maxY: o.h };
}

/**
 * [C138, O7 - API for B2] The static obstacles a body of `height` (m) walks into on world arena `arena` (world.js):
 * every obstacle and overhead whose bottom is lower than height + headroom (a monster taller than a mech does not fit
 * under a low bridge; a small one walks under a raised deck that stops a mech). New array: call at setup (flow fields,
 * navigation grids), never per tick.
 */
export function walkObstaclesFor(arena, height, headroom = 0) {
  const limit = height + headroom;
  const out = [];
  const obs = arena.obstacles;
  for (let i = 0; i < obs.length; i++) if (obs[i].minY < limit) out.push(obs[i]);
  const over = arena.overheads ?? [];
  for (let i = 0; i < over.length; i++) if (over[i].minY < limit) out.push(over[i]);
  return out;
}
