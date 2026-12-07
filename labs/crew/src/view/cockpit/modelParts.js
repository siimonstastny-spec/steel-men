// STEEL MEN: Crew - block C12: helpers for the cockpit part models (console.glb, frame.glb; arms use the paint).
//   findPart(scene, name)          node `name` (or the loader's unique `name_<n>`)
//   collectPart(node, skip)        its meshes with matrices relative to the node (+ bounds), sub-nodes in `skip` left out
//   paintScene(scene, color, owned) team* materials -> team-painted clones (shared per source)
//   PartBatch                      static parts merged per material: one mesh = one draw call per material, rebuilt
//                                  on resize / layout only (begin / add / end), never per frame
// Material slots by name prefix: body*, dark*, team*, glow*, screen* (docs/notes/c12-cockpit-models.md).

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { MODEL_TEAM_PAINT } from '../../config.js';

export const TEAM_PREFIX = /^team/i;
export const GLOW_PREFIX = /^glow/i;
export const SCREEN_PREFIX = /^screen/i;
const WHITE = new THREE.Color(1, 1, 1);

// scratch (load / layout time)
const _inv = new THREE.Matrix4();
const _m = new THREE.Matrix4();
const _box = new THREE.Box3();

/** Team paint like the RTS (ModelLibrary paintColor): the team colour with its luminance kept in minLum..maxLum */
export function paintColor(color, out) {
  const p = MODEL_TEAM_PAINT;
  out.copy(color);
  const lum = p.lumaR * out.r + p.lumaG * out.g + p.lumaB * out.b;
  if (lum < p.minLum) out.lerp(WHITE, (p.minLum - lum) / (1 - lum));
  else if (lum > p.maxLum) out.multiplyScalar(p.maxLum / lum);
  return out;
}

/** First node named `name` or `name_<n>` (GLTFLoader makes names unique) in root's subtree; load time only */
export function findPart(root, name) {
  if (!root) return null;
  const re = new RegExp(`^${name}(_\\d+)?$`);
  let hit = null;
  root.traverse((o) => { if (!hit && re.test(o.name)) hit = o; });
  return hit;
}

/**
 * Meshes of `node` and its descendants (except the subtrees in `skip`, e.g. a lever's pivot, and screen* quads when
 * skipScreens) with matrices relative to the node; bounds = their box in node space. Load time only.
 * @returns {{ node: object, meshes: { geometry, material, matrix }[], box: THREE.Box3 } | null}
 */
export function collectPart(node, skip = null, skipScreens = false) {
  if (!node) return null;
  node.updateWorldMatrix(true, true);
  _inv.copy(node.matrixWorld).invert();
  const meshes = [];
  const box = new THREE.Box3();
  const walk = (o) => {
    if (skip && o !== node && skip.includes(o)) return;
    if (o.isMesh && o.material && !(skipScreens && SCREEN_PREFIX.test(o.material.name ?? ''))) {
      const matrix = new THREE.Matrix4().multiplyMatrices(_inv, o.matrixWorld);
      meshes.push({ geometry: o.geometry, material: o.material, matrix });
      if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
      box.union(_box.copy(o.geometry.boundingBox).applyMatrix4(matrix));
    }
    for (const c of o.children) walk(c);
  };
  walk(node);
  return { node, meshes, box };
}

/** Meshes of a part as shared-geometry meshes under `parent` (moving parts); materials remapped by `swap` */
export function addPartMeshes(part, parent, swap = null, renderOrder = 0) {
  for (const s of part.meshes) {
    const m = new THREE.Mesh(s.geometry, swap?.get(s.material) ?? s.material);
    s.matrix.decompose(m.position, m.quaternion, m.scale);
    m.renderOrder = renderOrder;
    m.frustumCulled = false;
    parent.add(m);
  }
}

/**
 * team* materials of every mesh in the scene -> clones x the team paint (one per source material; added to `owned`
 * for dispose). color null = unpainted. Load time only.
 */
export function paintScene(scene, color, owned) {
  if (color === null || color === undefined) return;
  const paint = paintColor(new THREE.Color(color), new THREE.Color());
  const clones = new Map();
  scene.traverse((o) => {
    if (!o.isMesh || !o.material || !TEAM_PREFIX.test(o.material.name ?? '')) return;
    let m = clones.get(o.material);
    if (!m) {
      m = o.material.clone();
      if (m.color) m.color.multiply(paint);
      clones.set(o.material, m);
      owned.push(m);
    }
    o.material = m;
  });
}

/**
 * [C37] What mergeGeometries needs to be equal: indexed or not, the attribute names, the morph attribute names
 * (layout time only: builds a string)
 */
function attributeSignature(g) {
  return `${g.index ? 'i' : 'n'}|${Object.keys(g.attributes).sort().join(',')}|${Object.keys(g.morphAttributes).sort().join(',')}`;
}

/**
 * Static model parts merged per material under one parent: one mesh (draw call) per material. Rebuild with begin(),
 * add(part, matrix) for every placed part, end() - on resize / layout only (allocates, disposes the old merge).
 * A material whose geometries cannot be merged (different attributes) falls back to one mesh per geometry.
 */
export class PartBatch {
  constructor(parent, renderOrder = 0) {
    this.parent = parent;
    this.renderOrder = renderOrder;
    this.lists = new Map();   // material -> geometries baked this build
    this.meshes = [];         // meshes of the current build (own geometries)
  }

  begin() {
    for (const list of this.lists.values()) list.length = 0;
  }

  /** One placed part: its meshes baked with `matrix` (part node space -> parent space) */
  add(part, matrix) {
    for (const s of part.meshes) {
      let list = this.lists.get(s.material);
      if (!list) { list = []; this.lists.set(s.material, list); }
      _m.multiplyMatrices(matrix, s.matrix);
      list.push(s.geometry.clone().applyMatrix4(_m));
    }
  }

  end() {
    this.clearMeshes();
    for (const [material, list] of this.lists) {
      if (!list.length) continue;
      // [C37] geometries of one material with different attribute sets (e.g. with / without uv) are merged in groups
      // of equal sets: mergeGeometries would log an error and fail for the whole material (layout time only)
      const sig0 = attributeSignature(list[0]);
      let same = true;
      for (let i = 1; i < list.length && same; i++) same = attributeSignature(list[i]) === sig0;
      if (same) this.mergeAdd(list, material);
      else {
        const groups = new Map();
        for (const g of list) {
          const sig = attributeSignature(g);
          let gl = groups.get(sig);
          if (!gl) { gl = []; groups.set(sig, gl); }
          gl.push(g);
        }
        for (const gl of groups.values()) this.mergeAdd(gl, material);
      }
      list.length = 0;
    }
  }

  /** Merges geometries with the same attribute set into one mesh of `material` (one mesh per geometry if that fails) */
  mergeAdd(list, material) {
    const merged = list.length === 1 ? list[0] : mergeGeometries(list);
    if (merged) {
      if (list.length > 1) for (const g of list) g.dispose();   // baked copies, now inside the merge
      this.addMesh(merged, material);
    } else {
      for (const g of list) this.addMesh(g, material);
    }
  }

  addMesh(geometry, material) {
    const m = new THREE.Mesh(geometry, material);
    m.renderOrder = this.renderOrder;
    m.frustumCulled = false;
    this.parent.add(m);
    this.meshes.push(m);
  }

  clearMeshes() {
    for (const m of this.meshes) { this.parent.remove(m); m.geometry.dispose(); }
    this.meshes.length = 0;
  }

  /** Draw calls of the current build */
  get count() { return this.meshes.length; }

  dispose() {
    this.clearMeshes();
    for (const list of this.lists.values()) for (const g of list) g.dispose();
    this.lists.clear();
  }
}
