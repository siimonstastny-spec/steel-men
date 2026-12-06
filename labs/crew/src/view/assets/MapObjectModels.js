// Map objects as cover (block C2M): for an obstacle box (centre x / z, width w along X, depth d along Z, height h) picks the
// model of the RTS map objects whose proportions fit best and places it so that it fills the box. The collision stays the
// box of the simulation, the model is only the look. Picking is deterministic (index + seed hash, no Math.random).
//
//   const mapModels = new MapObjectModels(library, { seed: 'duel' });
//   await library.loadMapObjects();
//   const built = mapModels.build(arena.obstacles, { parent: scene });   // null while the library has no map models
//   ... built.placements[i] = { modelId, x, y, z, rotationY, scale: { x, y, z }, cost }
//   built.dispose();                                                       // removes the meshes (geometry stays in the library)
//
// Same model several times = one InstancedMesh per mesh of the model (draw calls = number of distinct models x their parts).
import * as THREE from 'three';
import { MAP_MODEL } from '../../config.js';

const Y_AXIS = new THREE.Vector3(0, 1, 0);
const _q = new THREE.Quaternion();
const _pos = new THREE.Vector3();
const _scale = new THREE.Vector3();
const _place = new THREE.Matrix4();
const _origin = new THREE.Matrix4();
const _matrix = new THREE.Matrix4();

/** 32-bit hash of an integer pair (deterministic, platform independent) */
export function hashPair(a, b) {
  let h = Math.imul((a | 0) + 1, 0x9e3779b1) ^ Math.imul((b | 0) + 7, 0x85ebca6b);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  return h >>> 0;
}

/** 32-bit hash of a string (FNV-1a) */
export function hashString(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

/** Obstacle rectangle { x, z, w, d, h } of a simulation box { minX, maxX, minY, maxY, minZ, maxZ } (ArenaView / world.arena.obstacles) */
export function rectFromBox(b) {
  return { x: (b.minX + b.maxX) / 2, y: b.minY, z: (b.minZ + b.maxZ) / 2, w: b.maxX - b.minX, d: b.maxZ - b.minZ, h: b.maxY - b.minY };
}

export class MapObjectModels {
  /**
   * @param {import('./ModelLibrary.js').ModelLibrary} library
   * @param {{ seed?: number | string }} [options]  seed changes which of the equally good models is picked
   */
  constructor(library, { seed = 0 } = {}) {
    this.library = library;
    this.seed = typeof seed === 'string' ? hashString(seed) : (seed | 0);
  }

  /**
   * Which model and how to place it for one obstacle. Pure data: { modelId, x, y, z, rotationY, scale: {x,y,z}, cost }.
   * The scale is per model axis (applied before the rotation), the model's bounding box ends up exactly in the obstacle box
   * (times MAP_MODEL.fitShare). Returns null while no map model is loaded.
   * @param {{x: number, z: number, w: number, d: number, h: number, y?: number}} rect  y = base height (default 0)
   * @param {number} index  the obstacle's index (picks between equally good models)
   */
  fit(rect, index) {
    const models = this.library.mapModelList;
    if (!models.length) return null;
    const W = rect.w * MAP_MODEL.fitShare;
    const D = rect.d * MAP_MODEL.fitShare;
    const H = rect.h * MAP_MODEL.fitShare;
    const minDim = MAP_MODEL.minDimension;
    const candidates = [];
    for (const model of models) {
      for (const turns of MAP_MODEL.quarterTurns) {
        // a quarter turn maps the model's x axis onto the world z axis (and z onto x)
        const sx = (turns % 2 === 0 ? W : D) / Math.max(model.size.x, minDim);
        const sz = (turns % 2 === 0 ? D : W) / Math.max(model.size.z, minDim);
        const sy = H / Math.max(model.size.y, minDim);
        const lx = Math.log(sx);
        const ly = Math.log(sy);
        const lz = Math.log(sz);
        const spread = Math.max(lx, ly, lz) - Math.min(lx, ly, lz);
        const drift = Math.abs((lx + ly + lz) / 3);
        candidates.push({ model, turns, sx, sy, sz, cost: spread + drift * MAP_MODEL.scaleDriftWeight, order: candidates.length });
      }
    }
    candidates.sort((a, b) => a.cost - b.cost || a.order - b.order);
    let pool = 1;
    while (pool < candidates.length && pool < MAP_MODEL.poolMax && candidates[pool].cost <= candidates[0].cost + MAP_MODEL.poolSlack) pool++;
    const hash = hashPair(index, this.seed);
    const pick = candidates[hash % pool];
    const flip = (hash >>> 16) & 1;   // turned half a turn: same box, other side forward
    return {
      modelId: pick.model.id,
      x: rect.x,
      y: rect.y ?? 0,
      z: rect.z,
      rotationY: pick.turns * (Math.PI / 2) + flip * Math.PI,
      scale: { x: pick.sx, y: pick.sy, z: pick.sz },
      cost: pick.cost,
    };
  }

  /**
   * Builds the meshes of all obstacles (InstancedMesh per distinct model part).
   * @param {Array<{x: number, z: number, w: number, d: number, h: number}>} obstacles
   * @param {{ parent?: THREE.Object3D }} [options]  added to this object when given
   * @returns {{ group: THREE.Group, placements: object[], meshes: THREE.InstancedMesh[], dispose: () => void } | null}
   *   null while the library has no map models (try again after `await library.loadMapObjects()`)
   */
  build(obstacles, { parent = null } = {}) {
    const library = this.library;
    if (!library.mapReady) return null;
    const placements = obstacles.map((rect, i) => this.fit(rect, i));
    const byModel = new Map();   // model id -> obstacle indices (first use order = deterministic)
    placements.forEach((p, i) => {
      let list = byModel.get(p.modelId);
      if (!list) byModel.set(p.modelId, list = []);
      list.push(i);
    });

    const group = new THREE.Group();
    group.name = 'mapObjects';
    const meshes = [];
    for (const [id, indices] of byModel) {
      const model = library.mapModels.get(id);
      for (const part of model.parts) {
        if (library.noGlow && part.glow) continue;   // small lamps / glow parts: switched off on low graphics quality
        const mesh = new THREE.InstancedMesh(part.geometry, part.material, indices.length);
        mesh.name = id;
        mesh.matrixAutoUpdate = false;
        for (let k = 0; k < indices.length; k++) {
          placeMatrix(placements[indices[k]], model, part.matrix, _matrix);
          mesh.setMatrixAt(k, _matrix);
        }
        mesh.instanceMatrix.needsUpdate = true;
        mesh.computeBoundingSphere();
        group.add(mesh);
        meshes.push(mesh);
      }
    }
    if (parent) parent.add(group);
    return {
      group,
      placements,
      meshes,
      dispose() {
        for (const mesh of meshes) mesh.dispose();   // releases the instance matrices only; geometry / materials are the library's
        meshes.length = 0;
        group.removeFromParent();
      },
    };
  }
}

/** Matrix of one model part for a placement: place * (model bottom centre to origin) * part matrix inside the model */
function placeMatrix(p, model, partMatrix, out) {
  _q.setFromAxisAngle(Y_AXIS, p.rotationY);
  _pos.set(p.x, p.y, p.z);
  _scale.set(p.scale.x, p.scale.y, p.scale.z);
  _place.compose(_pos, _q, _scale);
  _origin.makeTranslation(-model.centre.x, -model.minY, -model.centre.z);
  return out.multiplyMatrices(_place, _origin).multiply(partMatrix);
}
