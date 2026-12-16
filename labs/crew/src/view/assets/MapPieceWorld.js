// STEEL MEN: Crew - the static buildings of a big map (block C28): arena pieces, the edge (wall tiles along the border,
// corner blocks) and the backdrop beyond the wall, built from the RTS GLB pieces of data/mapPieces.json. Everything is
// static, so the geometry is merged once per shared material (MapAtlasMaterials: one material per glTF material name
// and culture): the whole map draws in about one call per material instead of one per model part. Visual only - the
// collision is the arena's `obstacles` / the simulation's boundary walls.
//
//   const world = new MapPieceWorld({ catalog, arena, models, materials, graphics });   // models: ModelLibrary.loadMapPieces
//   scene.add(world.group);  world.stats -> { meshes, triangles, placements, missing }
//   world.dispose();         // merged geometries (the library's source geometries / the materials are not touched)
import * as THREE from 'three';
import { flattenPiece, quarterTurns, placementBounds, turnXZ } from './mapLayout.js';
import { MAP_EDGE } from '../../config.js';   // [C36] edge sides / corners

const Y_AXIS = new THREE.Vector3(0, 1, 0);
const _q = new THREE.Quaternion();
const _pos = new THREE.Vector3();
const _scale = new THREE.Vector3();
const _place = new THREE.Matrix4();
const _member = new THREE.Matrix4();
const _matrix = new THREE.Matrix4();
const _normal = new THREE.Matrix3();
const _v = new THREE.Vector3();
const _t = { x: 0, z: 0 };

/**
 * [C53] Metres a model part is raised in its root frame: catalog `lift` = { "<GLB node name>": metres } (the open
 * blast door's leaf 'anim_open' goes up into the lintel). The part's node names come from ModelLibrary.loadMapPieces
 * (`path` = names from the mesh up to the root); without them (older library) nothing is raised.
 */
function nodeLift(lift, part) {
  const path = part.path;
  if (!path) return 0;
  for (const name of path) if (Object.hasOwn(lift, name)) return lift[name];   // own keys only (a node 'constructor')
  return 0;
}

/** Model pieces (catalog entries with a file) that a list of placements needs: [{ file, root }] */
export function piecesToLoad(catalog, placements) {
  const seen = new Map();
  for (const p of placements) {
    for (const part of flattenPiece(catalog, p.piece)) {
      const key = `${part.def.file}|${part.def.root}`;
      if (!seen.has(key)) seen.set(key, { file: part.def.file, root: part.def.root });
    }
  }
  return [...seen.values()];
}

/**
 * Edge placements: `tiles` wall tiles per side (scaled along their own x to fill the side exactly; local +z faces the
 * arena, the face nearest the arena on the border + flush) and a corner block outside each corner.
 * [C36] Per side (MAP_EDGE.sides): edge.sides.<north|south|east|west> = { wall?, tiles?, flush? } replaces the default
 * edge.wall / edge.tiles on that side (wall null = nothing there; flush = extra metres outwards); edge.corners = the
 * corners that get edge.corner (['nw', 'ne', 'se', 'sw'] ids, default all). Without them every side is the same.
 * Pure data [{ piece, x, z, rot, scale, sx }] (sx = extra scale along the piece's local x).
 */
export function edgePlacements(catalog, arena, flush) {
  const e = arena.edge;
  if (!e) return [];
  const half = arena.size / 2;
  const out = [];
  for (const side of MAP_EDGE.sides) {
    const own = e.sides?.[side.id];
    const wall = own && 'wall' in own ? own.wall : e.wall;
    if (!wall) continue;
    const b = placementBounds(catalog, { piece: wall, x: 0, z: 0, rot: 0 });
    const len = b.maxX - b.minX;
    const tiles = Math.max(1, (own && 'wall' in own ? own.tiles : e.tiles) ?? Math.round(arena.size / len));
    const sx = arena.size / (tiles * len);
    const cx = (b.minX + b.maxX) / 2 * sx, cz = (b.minZ + b.maxZ) / 2;   // bounds centre (scaled) in the tile frame
    const depth = b.maxZ - b.minZ;
    const step = arena.size / tiles;
    turnXZ(cx, cz, side.rot / 90, _t);
    const fixed = half + flush + (own?.flush ?? 0) + depth / 2;   // bounds centre this far out from the arena centre
    for (let i = 0; i < tiles; i++) {
      const c = -half + (i + 0.5) * step;      // along the side
      const wx = side.nx !== 0 ? side.nx * fixed : c, wz = side.nz !== 0 ? side.nz * fixed : c;
      out.push({ piece: wall, x: wx - _t.x, z: wz - _t.z, rot: side.rot, scale: 1, sx });
    }
  }
  // [C129] edge.cornerPieces = { nw, ne, se, sw: piece } per corner (faction sides, mapSides.js) over edge.corner
  if (e.corner || e.cornerPieces) {
    for (const k of MAP_EDGE.corners) {
      if (Array.isArray(e.corners) && !e.corners.includes(k.id)) continue;
      const piece = e.cornerPieces?.[k.id] ?? e.corner;
      if (!piece) continue;
      const b = placementBounds(catalog, { piece, x: 0, z: 0, rot: 0 });
      const cx = (b.minX + b.maxX) / 2, cz = (b.minZ + b.maxZ) / 2;
      const ox = half + flush + (b.maxX - b.minX) / 2, oz = half + flush + (b.maxZ - b.minZ) / 2;
      out.push({ piece, x: k.sx * ox - cx, z: k.sz * oz - cz, rot: 0, scale: 1 });
    }
  }
  return out;
}

export class MapPieceWorld {
  /**
   * @param {object} opts
   * @param {object} opts.catalog     data/mapPieces.json
   * @param {Array}  opts.placements  [{ piece, x, z, rot, scale?, sx?, sy?, sz? }] (arena pieces + edge + backdrop)
   * @param {Map}    opts.models      ModelLibrary.loadMapPieces result
   * @param {import('./MapAtlasMaterials.js').MapAtlasMaterials} opts.materials
   * @param {boolean} opts.glow       draw the small glowing parts (GRAPHICS.map.glow)
   */
  constructor({ catalog, placements, models, materials, glow }) {
    this.group = new THREE.Group();
    this.group.name = 'mapPieces';
    this.group.matrixAutoUpdate = false;
    this.meshes = [];
    this.stats = { meshes: 0, triangles: 0, placements: placements.length, missing: [] };
    const batches = new Map();   // material -> [{ geometry, matrix }]
    const missing = new Set();
    for (const p of placements) {
      const q0 = quarterTurns(p.rot ?? 0);
      const s = p.scale ?? 1;
      _q.setFromAxisAngle(Y_AXIS, q0 * Math.PI / 2);
      // sx / [C129] sy, sz = extra scale along the piece's local axes (edge tiles, pieces fitted into slots)
      _place.compose(_pos.set(p.x, 0, p.z), _q, _scale.set(s * (p.sx ?? 1), s * (p.sy ?? 1), s * (p.sz ?? 1)));
      for (const part of flattenPiece(catalog, p.piece)) {
        const model = models.get(`${part.def.file}|${part.def.root}`);
        if (!model) { missing.add(part.def.root); continue; }
        _q.setFromAxisAngle(Y_AXIS, part.q * Math.PI / 2);
        _member.compose(_pos.set(part.dx, part.dy, part.dz), _q, _scale.set(1, 1, 1));
        for (const mp of model.parts) {
          if (mp.glow && !glow) continue;
          const material = materials.get(mp.material);
          let list = batches.get(material);
          if (!list) batches.set(material, list = []);
          const matrix = new THREE.Matrix4().multiplyMatrices(_place, _member);
          const lift = part.def.lift ? nodeLift(part.def.lift, mp) : 0;   // [C53] e.g. an open door leaf raised
          if (lift) matrix.multiply(_matrix.makeTranslation(0, lift, 0));
          list.push({ geometry: mp.geometry, matrix: matrix.multiply(mp.matrix) });
        }
      }
    }
    this.stats.missing = [...missing];
    for (const [material, list] of batches) {
      const geometry = mergeTransformed(list);
      if (!geometry) continue;
      const mesh = new THREE.Mesh(geometry, material);
      mesh.name = `mapPieces:${material.name || 'material'}`;
      mesh.matrixAutoUpdate = false;
      this.meshes.push(mesh);
      this.group.add(mesh);
      this.stats.triangles += geometry.index.count / 3;
    }
    this.stats.meshes = this.meshes.length;
  }

  /** Cast and receive the sun's shadows */
  setShadows(on) {
    for (const m of this.meshes) { m.castShadow = on; m.receiveShadow = on; }
  }

  dispose() {
    this.group.removeFromParent();
    for (const m of this.meshes) m.geometry.dispose();
    this.meshes.length = 0;
  }
}

/** One indexed geometry (position, normal, uv) of transformed source geometries; null for an empty list */
function mergeTransformed(list) {
  let vertices = 0, indices = 0;
  for (const { geometry } of list) {
    const n = geometry.attributes.position.count;
    vertices += n;
    indices += geometry.index ? geometry.index.count : n;
  }
  if (!vertices) return null;
  const pos = new Float32Array(vertices * 3);
  const nor = new Float32Array(vertices * 3);
  const uv = new Float32Array(vertices * 2);
  const idx = vertices > 65535 ? new Uint32Array(indices) : new Uint16Array(indices);
  let vo = 0, io = 0;
  for (const { geometry, matrix } of list) {
    const p = geometry.attributes.position, n = geometry.attributes.normal, t = geometry.attributes.uv;
    _normal.getNormalMatrix(matrix);
    for (let i = 0; i < p.count; i++) {
      _v.fromBufferAttribute(p, i).applyMatrix4(matrix);
      pos[(vo + i) * 3] = _v.x; pos[(vo + i) * 3 + 1] = _v.y; pos[(vo + i) * 3 + 2] = _v.z;
      if (n) {
        _v.fromBufferAttribute(n, i).applyMatrix3(_normal).normalize();
        nor[(vo + i) * 3] = _v.x; nor[(vo + i) * 3 + 1] = _v.y; nor[(vo + i) * 3 + 2] = _v.z;
      }
      if (t) { uv[(vo + i) * 2] = t.getX(i); uv[(vo + i) * 2 + 1] = t.getY(i); }
    }
    if (geometry.index) {
      const gi = geometry.index;
      for (let i = 0; i < gi.count; i++) idx[io + i] = gi.getX(i) + vo;
      io += gi.count;
    } else {
      for (let i = 0; i < p.count; i++) idx[io + i] = vo + i;
      io += p.count;
    }
    vo += p.count;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  out.computeBoundingSphere();
  return out;
}
