// STEEL MEN: Crew - V2 mech parts (block C62). The RTS Crew export (data/models-v2.json, models/rts/mech-v2/) is a flat list
// of static meshes per GLB in the faction's robot frame; each mesh names its joint segment in glTF extras `node` (Pelvis,
// ThighL, Upper, Fore, Fist...). This module turns one loaded GLB scene into a part tree like the old M1 parts, which
// MechType / MechModel / src/anim already understand:
//   legs   V2_Pelvis (at the pelvis pivot) -> V2L_Thigh / V2R_Thigh (hips) -> *_Shin (knees) -> *_Foot (ankles),
//          + socket_TorsoMount (= the waist pivot) under the pelvis
//   torso  V2_Torso (origin = the waist pivot) + socket_V2ArmL / socket_V2ArmR (shoulder pivots)
//   arm    V2L_Upper / V2R_Upper (origin = the shoulder pivot) -> *_Fore (elbow) -> *_Fist (wrist)
// L = Crew left = model +x (the pilot's left of a model facing +Z). Leg sides come from the geometry; an arm's group names
// come from the slot it is built for (armL / armR) - a file whose geometry sits on the other side is warned about.
// Only the joint groups are marked as glTF nodes with a rest pose (userData.gltfNode / rest, src/anim/rest.js): the
// animation binds them to the RTS skeleton through data `bones`; meshes, pivots and sockets are never bound.
// Load time only (allocates), never per frame. Pure helpers (resolveV2Parts, v2PartOptions) need no scene.
import * as THREE from 'three';
import { MODEL_SOCKETS } from '../../config.js';

/** Group names of the part trees (bone map keys in data/models-v2.json `bones`) */
export const V2_NODES = {
  pelvis: 'V2_Pelvis',
  torso: 'V2_Torso',
  head: 'V2_Head',   // head meshes of the torso (data head.pattern); ends with ANIM_NODES.headSuffix / COSMETICS_VIEW.headNodeSuffix
  sided: (side, seg) => `V2${side}_${seg}`,   // side 'L' | 'R', seg 'Thigh' | 'Shin' | 'Foot' | 'Upper' | 'Fore' | 'Fist'
};
/** Arm socket nodes in the V2 torso tree (MechType def.armL / armR .socket) */
export const V2_SOCKETS = { armL: 'socket_V2ArmL', armR: 'socket_V2ArmR' };
/** Thigh group names (MechType def.legs.legNodes) */
export const V2_LEG_NODES = [V2_NODES.sided('L', 'Thigh'), V2_NODES.sided('R', 'Thigh')];

const SLOTS = ['legs', 'torso', 'armL', 'armR'];
const SECTION = { legs: 'legs', torso: 'torso', armL: 'arm', armR: 'arm' };
const LEG_SEGS = { thigh: 'Thigh', shin: 'Shin', foot: 'Foot' };
const ARM_SEGS = { upper: 'Upper', fore: 'Fore', fist: 'Fist' };
const JOINT_OF = { thigh: 'hip', shin: 'knee', foot: 'ankle', upper: 'shoulder', fore: 'elbow', fist: 'wrist' };
export const PIVOT_TOLERANCE = 0.05;   // model units: a pivot node of the file farther than this from the data `at` is warned (dev/models-v2-test.js uses it)
const BASIC_SET = 'Basic';

// ---------------------------------------------------------------------------------------------------------------- data

/**
 * Files of a faction's V2 mech for loadout parts. parts = { legs, torso, armL, armR } part ids (data/rts/stats.json
 * '<Set>.<section>'; '@<weapon type>' = the faction's weaponArms entry; missing / Basic = the base file).
 * Returns { files: { slot: file }, parts: { slot: { part, file, basic, fallback } }, warnings: [] } or null (no faction).
 * basic = drawn with the base (Basic V2) file; fallback = a non-Basic part drawn as Basic (no V2 file / not in the data).
 */
export function resolveV2Parts(v2, faction, parts) {
  const fac = v2?.factions?.[faction];
  if (!fac?.base) return null;
  const files = {};
  const out = {};
  const warnings = [];
  for (const slot of SLOTS) {
    const section = SECTION[slot];
    const base = fac.base[slot];
    let id = parts?.[slot] ?? null;
    if (typeof id === 'string' && id.startsWith('@')) id = fac.weaponArms?.[id.slice(1)] ?? null;   // bot: arm by weapon type
    let file = base;
    let fallback = false;
    if (typeof id === 'string' && id !== '' && !id.startsWith(`${BASIC_SET}.`)) {
      const entry = Object.hasOwn(fac.parts ?? {}, id) ? fac.parts[id] : undefined;
      const pick = typeof entry === 'string' ? entry : (entry && typeof entry === 'object' ? entry[slot] : null);
      if (!id.endsWith(`.${section}`)) { warnings.push(`${faction} ${slot}: part "${id}" is not a ${section} part (Basic drawn)`); fallback = true; }
      else if (typeof pick === 'string' && pick !== '') file = pick;
      else {
        fallback = true;
        if (entry !== null) warnings.push(`${faction} ${slot}: no V2 file for "${id}" (Basic drawn)`);   // null = a known, wanted Basic
      }
    }
    files[slot] = file;
    out[slot] = { part: typeof id === 'string' && id !== '' ? id : `${BASIC_SET}.${section}`, file, basic: file === base, fallback };
  }
  return { files, parts: out, warnings };
}

/** Part ids of a faction with their own V2 file, per section (dev pages): { legs: [], torso: [], arm: [] } incl. 'Basic.<s>' */
export function v2PartOptions(v2, faction) {
  const fac = v2?.factions?.[faction];
  const out = { legs: [`${BASIC_SET}.legs`], torso: [`${BASIC_SET}.torso`], arm: [`${BASIC_SET}.arm`] };
  for (const [id, entry] of Object.entries(fac?.parts ?? {})) {
    const section = id.slice(id.lastIndexOf('.') + 1);
    if (out[section] && entry) out[section].push(id);
  }
  return out;
}

/** Eye of a V2 faction (data, file units) in the units of the V2 torso tree (origin = the waist pivot), or null */
export function v2EyeInTorso(fac, torsoFile) {
  const at = fac?.eyeByTorso?.[torsoFile] ?? fac?.eye?.at;
  const w = fac?.joints?.waist?.at ?? [0, 0, 0];
  if (!Array.isArray(at) || at.length !== 3) return null;
  return [at[0] - w[0], at[1] - w[1], at[2] - w[2]];
}

// ---------------------------------------------------------------------------------------------------------------- build

const vec = (a) => new THREE.Vector3(a?.[0] ?? 0, a?.[1] ?? 0, a?.[2] ?? 0);

/**
 * Pivot of a joint (+x side, file units): the file's pivot node when the data names one and the file has it (its |x|),
 * else the data `at`. The node wins (it is the RTS export's own pivot); a node farther than PIVOT_TOLERANCE from `at`
 * is reported in warnings so the data (fallback + documentation) can be brought in line.
 */
function jointPivot(scene, fac, name, warnings, what) {
  const j = fac.joints?.[name];
  const at = vec(j?.at);
  for (const n of j?.nodes ?? []) {
    const node = scene.getObjectByName(n);
    if (!node) continue;
    const p = new THREE.Vector3().setFromMatrixPosition(node.matrixWorld);
    p.x = Math.abs(p.x);
    if (p.distanceTo(at) > PIVOT_TOLERANCE) warnings.push(`${what}: pivot node ${n} (${p.toArray().map((v) => v.toFixed(2))}) differs from data ${name}.at`);
    return p;
  }
  return at;
}

const mirror = (v, sign) => new THREE.Vector3(v.x * sign, v.y, v.z);

function jointGroup(name, absolute, parentAbsolute) {
  const g = new THREE.Group();
  g.name = name;
  g.position.copy(absolute).sub(parentAbsolute);
  g.userData.gltfNode = true;                       // joint groups (rest pose); [C121] the animator finds them by name (ANIM_RIG.nodeOfRig)
  g.userData.rest = { p: g.position.toArray(), q: [0, 0, 0, 1] };
  g.userData.v2Abs = absolute.toArray();            // pivot in file units (dev pages)
  return g;
}

function socketNode(name, absolute, parentAbsolute) {
  const s = new THREE.Object3D();
  s.name = name;
  s.position.copy(absolute).sub(parentAbsolute);
  return s;
}

/** Strips the glTF node marks of a moved object tree (meshes / sockets are never bound to the skeleton) */
function unmark(o) {
  o.traverse((c) => { delete c.userData.gltfNode; delete c.userData.rest; });
}

/** Moves a top-level object of the file frame into a joint group whose pivot is `abs` (groups only translate) */
function attach(o, group, abs) {
  o.position.sub(abs);
  group.add(o);
}

/** Centre x of an object tree in the file frame */
const centreX = (o, box) => { box.setFromObject(o); return box.isEmpty() ? 0 : (box.min.x + box.max.x) / 2; };

/**
 * Builds the part tree of one V2 file. scene = the loaded glTF scene (cloned here, the source stays as loaded);
 * slot = 'legs' | 'torso' | 'armL' | 'armR'; fac = data/models-v2.json factions.<f>; segments = data `segments`.
 * Returns { root, warnings: [], side (arms: 'L' | 'R' of the geometry) }.
 */
export function buildV2Part(source, slot, fac, segments, what = slot) {
  const scene = source.clone(true);
  scene.updateMatrixWorld(true);
  const warnings = [];
  const alias = fac.segmentAlias ?? {};
  const box = new THREE.Box3();
  const items = [];   // { o, seg, nodeName }
  for (const o of [...scene.children]) {
    const nodeName = typeof o.userData.node === 'string' ? (alias[o.userData.node] ?? o.userData.node) : null;
    if (!nodeName) {   // pivot empties (X2_PIV_*, Z2_PIV_*) and unmarked helpers are left out
      let mesh = false;
      o.traverse((c) => { if (c.isMesh) mesh = true; });
      if (mesh) warnings.push(`${what}: mesh ${o.name} has no extras "node" (not drawn)`);
      continue;
    }
    const seg = segments[nodeName];
    if (!seg) { warnings.push(`${what}: unknown node "${o.userData.node}" on ${o.name} (kept on the part root)`); }
    items.push({ o, seg: seg ?? null, nodeName });
  }
  for (const it of items) unmark(it.o);
  const zero = new THREE.Vector3();
  let root;
  let side = null;
  if (slot === 'legs') {
    const P = vec(fac.joints?.pelvis?.at);
    const W = vec(fac.joints?.waist?.at);
    root = jointGroup(V2_NODES.pelvis, P, zero);
    root.add(socketNode(MODEL_SOCKETS.torso, W, P));
    // side of each sided node value from the centre x of its meshes (+x = L)
    const sumX = new Map();
    for (const it of items) {
      if (!LEG_SEGS[it.seg]) continue;
      const s = sumX.get(it.nodeName) ?? { x: 0, n: 0 };
      s.x += centreX(it.o, box); s.n++;
      sumX.set(it.nodeName, s);
    }
    const chains = {};
    for (const [letter, sign] of [['L', 1], ['R', -1]]) {
      const hip = mirror(jointPivot(scene, fac, 'hip', warnings, what), sign);
      const knee = mirror(jointPivot(scene, fac, 'knee', warnings, what), sign);
      const ankle = mirror(jointPivot(scene, fac, 'ankle', warnings, what), sign);
      const thigh = jointGroup(V2_NODES.sided(letter, 'Thigh'), hip, P);
      const shin = jointGroup(V2_NODES.sided(letter, 'Shin'), knee, hip);
      const foot = jointGroup(V2_NODES.sided(letter, 'Foot'), ankle, knee);
      root.add(thigh); thigh.add(shin); shin.add(foot);
      chains[letter] = { thigh: [thigh, hip], shin: [shin, knee], foot: [foot, ankle] };
    }
    for (const it of items) {
      if (LEG_SEGS[it.seg]) {
        const s = sumX.get(it.nodeName);
        const letter = s && s.x / s.n < 0 ? 'R' : 'L';
        const [g, abs] = chains[letter][it.seg];
        attach(it.o, g, abs);
      } else {
        if (it.seg && it.seg !== 'pelvis') warnings.push(`${what}: ${it.o.name} is "${it.nodeName}" in a legs file (kept on the pelvis)`);
        attach(it.o, root, P);
      }
    }
  } else if (slot === 'torso') {
    const W = vec(fac.joints?.waist?.at);
    root = jointGroup(V2_NODES.torso, zero, zero);   // origin = the torso mount (MechType puts it there)
    const sh = vec(fac.joints?.shoulder?.at);
    root.add(socketNode(V2_SOCKETS.armL, mirror(sh, 1), W));
    root.add(socketNode(V2_SOCKETS.armR, mirror(sh, -1), W));
    // the head's meshes (data head.pattern, by name) in their own group: MechModel.head (hidden in the own cockpit view,
    // skipped by the eye check, the cosmetic head slot sits on it); not a joint - it never animates on its own
    const headRe = typeof fac.head?.pattern === 'string' ? new RegExp(fac.head.pattern) : null;
    const head = new THREE.Group();
    head.name = V2_NODES.head;
    head.userData.v2Head = true;
    head.userData.fileOrigin = W.toArray();   // [C63] the group's origin in file units: skin shells (file frame) sit at -fileOrigin
    for (const it of items) {
      if (it.seg && it.seg !== 'torso') warnings.push(`${what}: ${it.o.name} is "${it.nodeName}" in a torso file (kept on the torso)`);
      attach(it.o, headRe?.test(it.o.name) ? head : root, W);
    }
    if (head.children.length > 0) root.add(head);
    else if (headRe) warnings.push(`${what}: no mesh matches head.pattern (no head group)`);
  } else {
    const letter = slot === 'armL' ? 'L' : 'R';
    let sum = 0;
    for (const it of items) sum += centreX(it.o, box);
    side = sum < 0 ? 'R' : 'L';
    if (items.length && side !== letter) warnings.push(`${what}: the file's arm sits at model ${side === 'L' ? '+x' : '-x'} but is mounted as ${slot}`);
    const sign = letter === 'L' ? 1 : -1;
    const S = mirror(jointPivot(scene, fac, 'shoulder', warnings, what), sign);
    const E = mirror(jointPivot(scene, fac, 'elbow', warnings, what), sign);
    const Wr = mirror(jointPivot(scene, fac, 'wrist', warnings, what), sign);
    root = jointGroup(V2_NODES.sided(letter, 'Upper'), zero, zero);   // origin = the shoulder (MechModel mounts it there)
    const fore = jointGroup(V2_NODES.sided(letter, 'Fore'), E, S);
    const fist = jointGroup(V2_NODES.sided(letter, 'Fist'), Wr, E);
    root.add(fore); fore.add(fist);
    const groups = { upper: [root, S], fore: [fore, E], fist: [fist, Wr] };
    for (const it of items) {
      const [g, abs] = groups[ARM_SEGS[it.seg] ? it.seg : 'upper'];
      if (!ARM_SEGS[it.seg]) warnings.push(`${what}: ${it.o.name} is "${it.nodeName}" in an arm file (kept on the upper arm)`);
      attach(it.o, g, abs);
    }
  }
  root.userData.v2Slot = slot;
  return { root, warnings, side };
}

/** Joint of a segment name (dev pages: which pivot a group sits on) */
export const v2JointOf = (seg) => JOINT_OF[seg] ?? null;
