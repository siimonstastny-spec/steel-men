// Steel Men – [MD1] geometry of the track cleats of the tracked vehicle GLBs (docs/notes/md1-vz2-game.md). Visual only.
// The GLB root extras `tracks` (blender/units/md1/split_cleats.py) describe the loop every cleat sits on:
//   s runs on the belt centre line: top run forwards (+Z), down the front arc, bottom run backwards, up the rear arc;
//   cleat k: s = phase + k · P / count (P = loop length), centre = loop point + offset · normal, turned about +X.
// In the node frame of cleats_<S>: Z forward, Y up, the belt centre at z = −yCenter (Blender axes in the extras).
import * as THREE from 'three';

const CLEAT_FIT = 0.02;   // model units – a cleat vertex may lie this far outside its nominal box (rounded extras)
const TRIANGLE = 3;

/** Nodes that hold the cleats of one side (LOD0 only) */
export const CLEAT_NODE = /^cleats_[LR]$/;

/**
 * Pose of a cleat at loop position s (any number, wrapped): out = { y, z } centre and { sin, cos } of the rotation about
 * +X that turns +Y into the outward normal. No allocation.
 */
export function cleatPose(belt, s, out) {
  let p = s % belt.perimeter;
  if (p < 0) p += belt.perimeter;
  let base;
  if (p < belt.length) {                           // top run, forwards
    base = belt.rear + p; out.sin = 0; out.cos = 1;
  } else if ((p -= belt.length) < belt.arc) {      // front arc, down
    const a = p / belt.radius;
    base = belt.front; out.sin = Math.sin(a); out.cos = Math.cos(a);
  } else if ((p -= belt.arc) < belt.length) {      // bottom run, backwards
    base = belt.front - p; out.sin = 0; out.cos = -1;
  } else {                                         // rear arc, up
    const a = (p - belt.length) / belt.radius;
    base = belt.rear; out.sin = -Math.sin(a); out.cos = -Math.cos(a);
  }
  const r = belt.radius + belt.offset;
  out.y = r * out.cos;
  out.z = base + r * out.sin;
  return out;
}

function beltOf(track, nodes) {
  const arc = Math.PI * track.radius;
  const perimeter = 2 * (track.length + arc);
  const mid = -track.yCenter;
  return {
    node: nodes.indexOf(track.node), count: track.count, phase: track.phase, step: perimeter / track.count,
    length: track.length, radius: track.radius, offset: track.offset, arc, perimeter,
    front: mid + track.length / 2, rear: mid - track.length / 2,
  };
}

// Component c of vertex i, denormalized (plain and interleaved attributes alike)
function component(attr, i, c) {
  return c === 0 ? attr.getX(i) : c === 1 ? attr.getY(i) : c === 2 ? attr.getZ(i) : attr.getW(i);
}

/** Geometry of the first cleat of a belt, moved to the origin (top-run pose: +Y outwards), or null when it is not found */
function firstCleat(source, belt, track) {
  const pos = source.getAttribute('position');
  const count = source.index ? source.index.count : pos.count;
  const pose = cleatPose(belt, belt.phase, { y: 0, z: 0, sin: 0, cos: 1 });
  const half = track.cleatSize.map((v) => v / 2 + CLEAT_FIT);
  const inside = (i) => {
    const y = pos.getY(i) - pose.y;
    const z = pos.getZ(i) - pose.z;
    return Math.abs(pos.getX(i)) <= half[0] && Math.abs(y * pose.cos + z * pose.sin) <= half[1]
      && Math.abs(z * pose.cos - y * pose.sin) <= half[2];
  };
  const picked = [];
  for (let k = 0; k + TRIANGLE <= count; k += TRIANGLE) {
    const tri = [k, k + 1, k + 2].map((n) => (source.index ? source.index.getX(n) : n));
    if (tri.every(inside)) picked.push(...tri);
  }
  if (picked.length !== track.cleatTris * TRIANGLE) return null;
  const out = new THREE.BufferGeometry();
  for (const [name, attr] of Object.entries(source.attributes)) {
    const array = new Float32Array(picked.length * attr.itemSize);
    picked.forEach((v, i) => {
      for (let c = 0; c < attr.itemSize; c++) array[i * attr.itemSize + c] = component(attr, v, c);
      if (name !== 'position' && name !== 'normal') return;
      const at = i * attr.itemSize;
      const y = array[at + 1] - (name === 'position' ? pose.y : 0);
      const z = array[at + 2] - (name === 'position' ? pose.z : 0);
      array[at + 1] = y * pose.cos + z * pose.sin;
      array[at + 2] = z * pose.cos - y * pose.sin;
    });
    out.setAttribute(name === '_team' ? 'glbTeam' : name, new THREE.BufferAttribute(array, attr.itemSize));
  }
  return out;
}

/**
 * Cleat data of a template (GlbAssets.prepareTemplate), or null – the cleats then stay a static part of the model.
 * @param {Array} tracks  root extras `tracks`
 * @param {Map<string, THREE.BufferGeometry>} sources  cleats_<S> node name → its mesh geometry (node frame)
 * @returns {{ geometry, belts, nodes: string[], sideX: {L, R}, total: number, material, hosts: Array }}
 *   hosts[i] (mesh.userData.glbCleatHost) = merged geometry without its cleats, null when the mesh holds nothing else
 */
export function buildCleats(tracks, sources) {
  if (!Array.isArray(tracks) || !tracks.length || !sources.size) return null;
  const nodes = [...sources.keys()];
  if (tracks.some((t) => !sources.has(t.node) || !(t.count > 0))) return null;
  const belts = tracks.map((t) => beltOf(t, nodes));
  const geometry = firstCleat(sources.get(tracks[0].node), belts[0], tracks[0]);   // every cleat of a model is the same
  if (!geometry) return null;
  const sideX = { L: 0, R: 0 };
  for (const t of tracks) sideX[t.side] = t.x;
  return { geometry, belts, nodes, sideX, total: belts.reduce((n, b) => n + b.count, 0), material: null, hosts: [] };
}

/**
 * The first `count` elements of a merged geometry as a geometry of its own: shares attributes and index (no second upload),
 * only the draw range differs. Both must be disposed together (template disposal).
 */
export function withoutCleats(merged, count) {
  const g = new THREE.BufferGeometry();
  for (const [name, attr] of Object.entries(merged.attributes)) g.setAttribute(name, attr);
  g.setIndex(merged.index);
  g.setDrawRange(0, count);
  g.boundingBox = merged.boundingBox.clone();
  g.boundingSphere = merged.boundingSphere.clone();
  return g;
}
