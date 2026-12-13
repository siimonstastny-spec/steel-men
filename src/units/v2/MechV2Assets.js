// Steel Men – [V2R-W1] V2 robot parts: catalog, lazy loading and conversion of a V2 GLB into a joint table + merged
// geometry (docs/notes/v2r-w1.md). DISPLAY ONLY – nothing here is read by the simulation.
//
// A V2 GLB (models/mechV2/<faction>/<file><lod>.glb, catalog data/mechV2.json by tools/sync-mech-v2.ps1) is a flat list of
// static meshes in the faction's robot frame (+Z front, Y up); each mesh names its joint segment in glTF extras `node`
// (Pelvis, ThighL, Upper…). Pistons `pst_*` and sockets `socket_*` are nodes with their own transform (extras `node` = the
// segment they hang on). Per file (and level) this module builds:
//   joints   [{ name, seg, side, bone, parent, pivot (file units), offset (pivot − parent pivot), fixed, local }] – the
//            segment joints at the faction pivots (MECH_V2.factions.<f>.joints, pivot empties of the file win), then one
//            fixed joint per piston node (W2 animates them); taken from LOD0, the other levels map onto it by name
//   sockets  [{ name, joint, matrix (in the joint frame, file units), extras }]
//   levels   [{ batches: [{ id, geometry, material, transparent, orm }], triangles }] – one merged geometry per material
//            family (the body and team materials of a LOD export share their textures → one draw call per part),
//            vertex attributes position / normal / uv / aJoint (joint index) / aTeam (1 = team paint)
// The mapping extras.node → segment → skeleton node is MECH_V2.segments / MECH_V2.bones (one place, config.js).
// Load time only (allocates); nothing per frame.
import * as THREE from 'three';
import { MECH_V2, GLB_SKINS } from '../../config.js';
import { loadGltf } from '../../core/AssetLoader.js';
import { getStats } from '../../data/Stats.js';

export const V2_SLOTS = ['legs', 'torso', 'leftArm', 'rightArm'];
const KIND = { legs: 'legs', torso: 'torso', leftArm: 'arm', rightArm: 'arm' };
/** Model side of an arm slot (stand-in sockets: socket_ArmRight at +x, socket_ArmLeft at −x) */
export const SLOT_SIDE = { leftArm: 'minusX', rightArm: 'plusX' };
const SIDES = ['plusX', 'minusX'];
const LEG_SEGS = ['thigh', 'shin', 'foot'];
const LEG_PIVOT = { thigh: 'hip', shin: 'knee', foot: 'ankle' };
const ARM_SEGS = ['upper', 'fore', 'fist'];
const ARM_PIVOT = { upper: 'shoulder', fore: 'elbow', fist: 'wrist' };
const PISTON = /^pst_/;
const PISTON_END = /^pst_(.+)_([ABSTR])$/; // [V2R-W2b] pst_<id>_<end> (blender/v2/RIG-V2.md §3)
const SOCKET = /^socket_/;
const LEVELS = 3;
let levelEpoch = 0;          // [V2R-W2b] +1 whenever a LOD1/2 level finished loading (batchers re-place their robots)

let catalog = null;          // data/mechV2.json once loaded
let catalogJob = null;
const parts = new Map();     // path -> PartAsset (joint table + levels)
const jobs = new Map();      // `${path}|${lod}` -> promise
const warned = new Set();    // keys already reported (one console.warn each)
const failed = new Set();    // model paths whose LOD0 failed to load (drawn as today, never retried)
let batchSeq = 0;

/** V2 drawing is on (config + console switch window.steelMen.mechV2) */
export const mechV2On = () => MECH_V2.enabled && globalThis.window?.steelMen?.mechV2 !== false;

/** Any mech may be drawn with V2 parts (decides whether a mech gets the display wrapper) */
export const mechV2Candidate = () => MECH_V2.enabled;

function warnOnce(key, ...args) {
  if (warned.has(key)) return;
  warned.add(key);
  console.warn('[MechV2]', ...args);
}

/** Loads data/mechV2.json once; resolves to the catalog or null (never rejects) */
export function loadMechV2Catalog() {
  catalogJob ??= fetch(MECH_V2.catalogUrl)
    .then((res) => { if (!res.ok) throw new Error(`HTTP ${res.status}`); return res.json(); })
    .then((data) => { catalog = data; return data; })
    .catch((err) => { console.warn(`[MechV2] catalog ${MECH_V2.catalogUrl}:`, err); return null; });
  return catalogJob;
}

/** The loaded catalog or null */
export const mechV2Catalog = () => catalog;

const lodSuffix = (lod) => (catalog?.lods ?? MECH_V2.lodSuffixes)[lod] ?? '';
const entryFile = (entry, slot) => (typeof entry === 'string' ? entry : entry?.[SLOT_SIDE[slot]] ?? entry?.file ?? null);

/** Native model path (without level suffix) of a set made by `race` for a slot, or null */
export function nativeModel(race, set, slot) {
  return entryFile(catalog?.factions?.[race]?.[KIND[slot]]?.[set], slot);
}

/**
 * Fusion model path of the part `set` (stats.json part set / fusion name) of original race `race` built by `maker` for a
 * slot, or null. An exact (set, race) model wins; else any model of that set by the maker; else any model of a set of
 * the same merge group (stats.json fusion.merges – groups without `source`: SniperLaser, ForceField, SprintLegs, EnergyShield).
 */
export function fusionModel(set, slot, race, maker) {
  const byKind = catalog?.fusions?.[maker]?.[KIND[slot]];
  if (!byKind) return null;
  const exact = byKind[set];
  if (exact) return entryFile(exact, slot);
  let merges = null;
  try { merges = getStats().fusion?.merges ?? null; } catch { merges = null; }
  const group = merges?.find((g) => g.slot === KIND[slot] && (g.name === set || g.sets?.includes(set)));
  for (const s of group?.sets ?? []) if (byKind[s]) return entryFile(byKind[s], slot);
  return null;
}

/**
 * Model path of a mounted part on a slot (null = no V2 model; drawn today's way). A fusion (part.fusionMaker) uses the
 * maker's fusion model; a captured part (no maker) the native model of the race that made it.
 */
export function partModel(part, slot, mechRace, quiet = false) {
  if (!catalog || !part) return null;
  const st = part.stats ?? {};
  const set = st.set ?? part.set;
  const race = st.race ?? mechRace;
  const maker = part.fusionMaker ?? st.fusionMaker ?? null;
  let path = maker ? fusionModel(set, slot, race, maker) : nativeModel(race, set, slot);
  // [V2R-W5] a captured / stand-in part whose set the race itself does not make: the native model of the race that does
  if (!path && !maker) path = anyNativeModel(set, slot);
  // [V2R-W6] a fusion without a model file (release build ships no fusion GLBs; data/mechV2.json has no `fusions`):
  // drawn with the native V2 model of the original race (then of any race), silently
  if (!path && maker) path = nativeModel(race, set, slot) ?? anyNativeModel(set, slot) ?? mergedNative(set, slot);
  // reported once per key, and only when a part really draws a mech (`quiet` = icon / hologram / catalog queries)
  if (!path && !quiet) warnOnce(`${race}|${maker}|${set}|${slot}`, `no V2 model for ${set} (${KIND[slot]}, race ${race}${maker ? `, fusion by ${maker}` : ''}) – drawn as today`);
  return path;
}

/** [V2R-W6] Native model of any set of the fusion merge group of `set` (stats.json fusion.merges), or null */
function mergedNative(set, slot) {
  let merges = null;
  try { merges = getStats().fusion?.merges ?? null; } catch { merges = null; }
  const group = merges?.find((g) => g.slot === KIND[slot] && (g.name === set || g.sets?.includes(set)));
  for (const s of group?.sets ?? []) {
    const p = anyNativeModel(s, slot);
    if (p) return p;
  }
  return null;
}

/** Native model of a set by any race (catalog order = deterministic), or null */
function anyNativeModel(set, slot) {
  const factions = catalog?.factions;
  if (!factions) return null;
  for (const race of Object.keys(factions)) {
    const p = nativeModel(race, set, slot);
    if (p) return p;
  }
  return null;
}

/** The asset of a model path (joint table + loaded levels) or null while its LOD0 is not loaded */
export const partAsset = (path) => {
  const a = parts.get(path);
  return a?.levels[0] ? a : null;
};

/** [V2R-W2b] Changes whenever a farther level finished loading (MechV2Batcher compares it once per frame) */
export const mechV2LevelEpoch = () => levelEpoch;

/**
 * Loads one level of a model (idempotent); resolves to the asset or null (failure logged once). [V2R-W2b] A failed
 * LOD1/2 marks asset.lodFailed[lod] (never asked for again; the nearest loaded level is drawn).
 */
export function requestLevel(path, lod) {
  const key = `${path}|${lod}`;
  let job = jobs.get(key);
  if (job) return job;
  const base = lod > 0 ? requestLevel(path, 0) : Promise.resolve(null);
  let owner = null; // [V2R-W5] the asset this request started for (a level must not land on a re-created one)
  job = base
    .then((a) => {
      if (lod > 0 && !a) throw new Error('LOD0 missing');
      owner = a;
      return loadGltf(`${path}${lodSuffix(lod)}.glb`);
    })
    .then((gltf) => {
      let asset = parts.get(path);
      if (lod > 0 && owner && asset !== owner) return null; // released (and maybe re-created) while loading
      if (!asset) {
        if (lod > 0) return null; // [V2R-W2b] released while loading (releaseUnusedMechV2Assets)
        asset = createAsset(path);
        parts.set(path, asset);
      }
      if (lod === 0) buildJoints(asset, gltf);
      if (!asset.joints.length) { failed.add(path); return null; } // LOD0 failed
      asset.levels[lod] = buildLevel(asset, gltf, lod);
      if (lod > 0) levelEpoch++;
      return asset;
    })
    .catch((err) => {
      if (lod === 0) failed.add(path);
      else { const a = parts.get(path); if (a) a.lodFailed[lod] = true; }
      warnOnce(key, `${path}${lodSuffix(lod)}.glb:`, err);
      return null;
    });
  jobs.set(key, job);
  return job;
}

/** Every mounted part of the mech has a V2 model whose LOD0 is loaded (and the catalog is there) */
export function mechV2Ready(mech) {
  if (!catalog) return false;
  for (let i = 0; i < V2_SLOTS.length; i++) {
    const part = mech.parts[V2_SLOTS[i]];
    if (!part) continue;
    const path = partModel(part, V2_SLOTS[i], mech.race);
    if (!path || !partAsset(path)) return false;
  }
  return !!mech.parts.legs;
}

/** Every mounted part has a V2 model path (loaded or not) */
export function mechV2Covered(mech) {
  if (!catalog || !mech.parts.legs) return false;
  for (let i = 0; i < V2_SLOTS.length; i++) {
    const part = mech.parts[V2_SLOTS[i]];
    const path = part ? partModel(part, V2_SLOTS[i], mech.race) : null;
    if (part && (!path || failed.has(path))) return false;
  }
  return true;
}

/**
 * Loads the catalog and the LOD0 of every mounted part that has a V2 model (the other levels load when first needed).
 * Resolves when done (never rejects); null when nothing is missing.
 */
export function prepareMechV2(mech) {
  if (!mechV2Candidate()) return null;
  if (!catalog) return loadMechV2Catalog().then(() => (catalog ? prepareMechV2(mech) : null));
  let list = null;
  for (let i = 0; i < V2_SLOTS.length; i++) {
    const part = mech.parts[V2_SLOTS[i]];
    const path = part ? partModel(part, V2_SLOTS[i], mech.race) : null;
    if (path && !partAsset(path) && !failed.has(path)) (list ??= []).push(requestLevel(path, 0));
  }
  return list ? Promise.all(list) : null;
}

/** Faction (folder) of a model path 'mechV2/<faction>/<file>' */
const factionOf = (path) => path.split('/')[1];

/** Scale of a faction's V2 files to game units (MECH_V2.scaleBy) */
export function factionScale(faction) {
  const f = MECH_V2.factions[faction];
  if (!f) return 1;
  return MECH_V2.scaleBy === 'height' && f.modelHeight > 0 ? f.height / f.modelHeight : 1;
}

function createAsset(path) {
  const faction = factionOf(path);
  const file = path.slice(path.lastIndexOf('/') + 1);
  const kind = file.startsWith('Legs') ? 'legs' : file.startsWith('Torso') ? 'torso' : 'arm';
  return {
    path, faction, kind,
    side: null,              // arms: 'plusX' | 'minusX' (geometry centre)
    scale: factionScale(faction),
    joints: [],              // joint table (LOD0)
    jointByName: new Map(),
    sockets: [],
    minY: 0,                 // legs: lowest geometry point (file units) – the feet stand on the ground
    pivots: null,            // { pelvis, waist, shoulderPlusX, shoulderMinusX } attach points in file units
    levels: [null, null, null],
    lodFailed: [false, false, false], // [V2R-W2b] a level that failed to load (never requested again)
    lodAsked: [true, false, false],   // [V2R-W2b] a level already requested by a batcher
    pistons: [],             // [V2R-W2b] [{ a, b, kind: 'piston' | 'stretch' | 'rod', fileLength }] (joint indices)
    users: 0,                // [V2R-W2b] V2Slots drawing this model (releaseUnusedMechV2Assets frees unused ones)
  };
}

/** The glTF scene that holds the nodes (largest scene) */
function sceneOf(gltf) {
  let best = gltf.scene;
  for (const s of gltf.scenes ?? []) if (s.children.length > best.children.length) best = s;
  return best;
}

/** Object carrying the glTF extras of a mesh (a multi-material node is a group of primitive meshes) */
function nodeOf(o, root) {
  for (let n = o; n && n !== root; n = n.parent) if (typeof n.userData?.node === 'string' || PISTON.test(n.name)) return n;
  return null;
}

/** Segment of a glTF extras node value ('ThighL' → 'thigh'), or null */
const segOf = (value) => MECH_V2.segments[value] ?? null;

/** Skeleton node a joint follows ('RobotSkeleton_partNN') or null */
function boneOf(seg, side) {
  const b = MECH_V2.bones[seg];
  return typeof b === 'string' ? b : b?.[side] ?? null;
}

/** Pivot of a faction joint (file units, +x side), the file's pivot empty when it has one */
function pivotAt(root, asset, name) {
  const j = MECH_V2.factions[asset.faction]?.joints?.[name];
  const at = new THREE.Vector3().fromArray(j?.at ?? [0, 0, 0]);
  for (const n of j?.nodes ?? []) {
    const node = root.getObjectByName(n);
    if (!node) continue;
    const p = new THREE.Vector3().setFromMatrixPosition(node.matrixWorld);
    p.x = Math.abs(p.x);
    if (p.distanceTo(at) > MECH_V2.pivotTolerance) warnOnce(`${asset.path}|${n}`, `${asset.path}: pivot ${n} differs from MECH_V2 ${name}.at`);
    return p;
  }
  return at;
}

const mirrored = (v, side) => new THREE.Vector3(side === 'minusX' ? -v.x : v.x, v.y, v.z);

/** Mesh-geometry bounding box of objects in the file frame (root.matrixWorld = identity) */
function boxOf(list) {
  const box = new THREE.Box3();
  const b = new THREE.Box3();
  for (const o of list) {
    o.traverse((m) => {
      if (!m.isMesh) return;
      if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
      box.union(b.copy(m.geometry.boundingBox).applyMatrix4(m.matrixWorld));
    });
  }
  return box;
}

function addJoint(asset, j) {
  j.index = asset.joints.length;
  j.offset = j.parent >= 0 ? j.pivot.clone().sub(asset.joints[j.parent].pivot) : j.pivot.clone();
  asset.joints.push(j);
  asset.jointByName.set(j.name, j.index);
  return j.index;
}

/** Side of each sided extras.node value by the centre x of its meshes (legs: the files name sides differently) */
function nodeSides(root) {
  const groups = new Map(); // node value -> objects
  root.traverse((o) => {
    if (o === root || typeof o.userData?.node !== 'string' || PISTON.test(o.name) || SOCKET.test(o.name)) return;
    if (!groups.has(o.userData.node)) groups.set(o.userData.node, []);
    groups.get(o.userData.node).push(o);
  });
  const sides = new Map();
  for (const [value, list] of groups) {
    const box = boxOf(list);
    sides.set(value, box.isEmpty() || (box.min.x + box.max.x) / 2 >= 0 ? 'plusX' : 'minusX');
  }
  return sides;
}

/** Joint table of a part from its LOD0 scene (segments at the faction pivots, then pistons) */
function buildJoints(asset, gltf) {
  const root = sceneOf(gltf);
  root.updateMatrixWorld(true);
  const sides = nodeSides(root);
  asset.nodeSides = sides;
  const P = pivotAt(root, asset, 'pelvis');
  const W = pivotAt(root, asset, 'waist');
  const S = pivotAt(root, asset, 'shoulder');
  asset.pivots = { pelvis: P, waist: W, shoulderPlusX: mirrored(S, 'plusX'), shoulderMinusX: mirrored(S, 'minusX') };
  if (asset.kind === 'legs') {
    const pelvis = addJoint(asset, { name: 'pelvis', seg: 'pelvis', side: null, bone: boneOf('pelvis'), parent: -1, pivot: P.clone(), fixed: false, local: null });
    for (const side of SIDES) {
      let parent = pelvis;
      for (const seg of LEG_SEGS) {
        const pivot = mirrored(pivotAt(root, asset, LEG_PIVOT[seg]), side);
        parent = addJoint(asset, { name: `${seg}:${side}`, seg, side, bone: boneOf(seg, side), parent, pivot, fixed: false, local: null });
      }
    }
    const box = boxOf([root]);
    asset.minY = box.isEmpty() ? 0 : box.min.y;
  } else if (asset.kind === 'torso') {
    addJoint(asset, { name: 'torso', seg: 'torso', side: null, bone: boneOf('torso'), parent: -1, pivot: W.clone(), fixed: false, local: null });
  } else {
    const box = boxOf([root]);
    asset.side = box.isEmpty() || (box.min.x + box.max.x) / 2 >= 0 ? 'plusX' : 'minusX';
    let parent = -1;
    for (const seg of ARM_SEGS) {
      const pivot = mirrored(pivotAt(root, asset, ARM_PIVOT[seg]), asset.side);
      parent = addJoint(asset, { name: seg, seg, side: asset.side, bone: boneOf(seg, asset.side), parent, pivot, fixed: false, local: null });
    }
  }
  // pistons (pst_*): a fixed joint each, hanging on its segment's joint at the node's own transform (W2 turns them)
  root.traverse((o) => {
    if (!PISTON.test(o.name) || o.parent === null || jointNameOf(asset, o) === o.name) return;
    const parent = segmentJoint(asset, o.userData.node);
    const nodeM = o.matrixWorld.clone();
    const pivot = new THREE.Vector3().setFromMatrixPosition(nodeM);
    const parentPivot = asset.joints[parent].pivot;
    const local = nodeM.clone().premultiply(new THREE.Matrix4().makeTranslation(-parentPivot.x, -parentPivot.y, -parentPivot.z));
    addJoint(asset, { name: o.name, seg: 'piston', side: null, bone: null, parent, pivot, fixed: true, local, frame: nodeM.clone().invert() });
  });
  pairPistons(asset);
  // sockets: in the frame of their joint (file units)
  root.traverse((o) => {
    if (!SOCKET.test(o.name)) return;
    const j = asset.joints[segmentJoint(asset, o.userData.node)];
    asset.sockets.push({ name: o.name, joint: j.index, matrix: o.matrixWorld.clone().premultiply(jointFrameInverse(j)), extras: { ...o.userData } });
  });
}

/**
 * [V2R-W2b] Piston pairs of the joint table (RIG-V2.md §3): _A + _B = piston (both ends aim at each other, the rod slides
 * in the cylinder), _S + _T = hose / bellows (S aims at the empty T and stretches along its +Y), _R + _T = rod (aims only).
 * fileLength = rest distance of the two ends in file units (stretch factor 1 there).
 */
function pairPistons(asset) {
  const ends = new Map(); // id -> { A, B, S, R, T } joint indices
  for (const j of asset.joints) {
    const m = j.seg === 'piston' ? PISTON_END.exec(j.name) : null;
    if (!m) continue;
    if (!ends.has(m[1])) ends.set(m[1], {});
    ends.get(m[1])[m[2]] = j.index;
  }
  for (const [id, e] of ends) {
    let pair = null;
    if (e.A !== undefined && e.B !== undefined) pair = { a: e.A, b: e.B, kind: 'piston' };
    else if (e.S !== undefined && e.T !== undefined) pair = { a: e.S, b: e.T, kind: 'stretch' };
    else if (e.R !== undefined && e.T !== undefined) pair = { a: e.R, b: e.T, kind: 'rod' };
    if (!pair) { warnOnce(`${asset.path}|pst|${id}`, `${asset.path}: piston pst_${id} has no pair (stays static)`); continue; }
    pair.fileLength = asset.joints[pair.a].pivot.distanceTo(asset.joints[pair.b].pivot);
    asset.pistons.push(pair);
  }
}

/** Name of the piston joint of a node, or null */
const jointNameOf = (asset, o) => (asset.jointByName.has(o.name) ? o.name : null);

/** Joint index of a segment node value ('ShinL' → 'shin:minusX' by the file's side of that value); root when unknown */
function segmentJoint(asset, value) {
  const seg = segOf(value);
  if (!seg) {
    if (value != null) warnOnce(`${asset.path}|seg|${value}`, `${asset.path}: unknown extras.node "${value}" (drawn on the part root)`);
    return 0;
  }
  if (asset.kind === 'legs' && LEG_SEGS.includes(seg)) {
    const side = asset.nodeSides?.get(value) ?? 'plusX';
    return asset.jointByName.get(`${seg}:${side}`) ?? 0;
  }
  return asset.jointByName.get(seg) ?? 0;
}

/** File frame → joint frame (segment joints: translation by the pivot; pistons: the node's inverse matrix) */
function jointFrameInverse(j) {
  return j.frame ?? new THREE.Matrix4().makeTranslation(-j.pivot.x, -j.pivot.y, -j.pivot.z);
}

const isTeamMaterial = (m) => m?.userData?.runtimeColor === GLB_SKINS.teamColorTag || m?.userData?.role === GLB_SKINS.teamColorTag;
// Team mask of a team material (extras.teamMaskChannel, V2 export: ORM red = where the paint goes); null = paint it whole
function teamMask(m) {
  if (m?.userData?.teamMaskChannel !== MECH_V2.teamMaskChannel) return null;
  return m.roughnessMap ?? m.metalnessMap ?? null;
}
const imageKey = (m) => m?.map?.source?.uuid ?? m?.map?.uuid ?? 'none';

/** Merged geometries of one level (one per material family), vertices in their joint's frame */
function buildLevel(asset, gltf, lod) {
  const root = sceneOf(gltf);
  root.updateMatrixWorld(true);
  const sides = lod === 0 ? asset.nodeSides : nodeSides(root);
  const families = new Map(); // key -> { material, transparent, items: [{ mesh, joint, team }] }
  root.traverse((o) => {
    if (!o.isMesh) return;
    const node = nodeOf(o, root);
    let joint = 0;
    if (node && asset.jointByName.has(node.name)) joint = asset.jointByName.get(node.name);
    else if (node) {
      const saved = asset.nodeSides;
      asset.nodeSides = sides;
      joint = segmentJoint(asset, node.userData.node);
      asset.nodeSides = saved;
    } else warnOnce(`${asset.path}|${lod}|${o.name}`, `${asset.path}: mesh ${o.name} has no extras.node (drawn on the part root)`);
    const material = Array.isArray(o.material) ? o.material[0] : o.material;
    const transparent = !!material.transparent;
    const key = `${imageKey(material)}|${transparent}`;
    let fam = families.get(key);
    if (!fam) { fam = { material: null, teamMaterial: null, transparent, items: [] }; families.set(key, fam); }
    if (!fam.material || (isTeamMaterial(fam.material) && !isTeamMaterial(material))) fam.material = material;
    if (isTeamMaterial(material)) fam.teamMaterial ??= material;
    fam.items.push({ mesh: o, joint, team: isTeamMaterial(material) });
  });
  const batches = [];
  let triangles = 0;
  for (const fam of families.values()) {
    const geometry = mergeFamily(asset, fam.items);
    triangles += (geometry.index ? geometry.index.count : geometry.attributes.position.count) / 3;
    const m = fam.material;
    batches.push({
      id: ++batchSeq, path: asset.path, lod, geometry, material: m, transparent: fam.transparent,
      team: isTeamMaterial(m), // only team-material vertices (its colour factor is the tag colour, replaced by the paint)
      orm: teamMask(fam.teamMaterial),
      materials: { std: null, cheap: null, cloak: null, depth: null }, // patched copies (MechV2Batcher), made on first use
      groups: { std: null, cheap: null, cloak: null }, // [V2R-W2b] instanced group per material variant (MechV2Batcher)
    });
  }
  return { batches, triangles };
}

const _m = new THREE.Matrix4();
const _n = new THREE.Matrix3();
const _v = new THREE.Vector3();

function mergeFamily(asset, items) {
  let vertices = 0;
  let indices = 0;
  for (const it of items) {
    const g = it.mesh.geometry;
    vertices += g.attributes.position.count;
    indices += g.index ? g.index.count : g.attributes.position.count;
  }
  const pos = new Float32Array(vertices * 3);
  const nor = new Float32Array(vertices * 3);
  const uv = new Float32Array(vertices * 2);
  const joint = new Float32Array(vertices);
  const team = new Float32Array(vertices);
  const index = vertices > 65535 ? new Uint32Array(indices) : new Uint16Array(indices);
  let v0 = 0;
  let i0 = 0;
  for (const it of items) {
    const g = it.mesh.geometry;
    const j = asset.joints[it.joint];
    _m.copy(it.mesh.matrixWorld).premultiply(jointFrameInverse(j));
    _n.getNormalMatrix(_m);
    const p = g.attributes.position;
    if (!g.attributes.normal) g.computeVertexNormals();
    const n = g.attributes.normal;
    const t = g.attributes.uv;
    for (let k = 0; k < p.count; k++) {
      _v.fromBufferAttribute(p, k).applyMatrix4(_m).toArray(pos, (v0 + k) * 3);
      _v.fromBufferAttribute(n, k).applyMatrix3(_n).normalize().toArray(nor, (v0 + k) * 3);
      if (t) { uv[(v0 + k) * 2] = t.getX(k); uv[(v0 + k) * 2 + 1] = t.getY(k); }
      joint[v0 + k] = it.joint;
      team[v0 + k] = it.team ? 1 : 0;
    }
    if (g.index) for (let k = 0; k < g.index.count; k++) index[i0 + k] = g.index.getX(k) + v0;
    else for (let k = 0; k < p.count; k++) index[i0 + k] = v0 + k;
    v0 += p.count;
    i0 += g.index ? g.index.count : p.count;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  out.setAttribute('aJoint', new THREE.BufferAttribute(joint, 1));
  out.setAttribute('aTeam', new THREE.BufferAttribute(team, 1));
  out.setIndex(new THREE.BufferAttribute(index, 1));
  return out;
}

/** { parts, levels, triangles per level } of the loaded assets (console) */
export function mechV2AssetStats() {
  const out = { parts: parts.size, levels: [0, 0, 0] };
  for (const a of parts.values()) for (let l = 0; l < LEVELS; l++) if (a.levels[l]) out.levels[l]++;
  return out;
}

function disposeAsset(a) {
  for (const level of a.levels) {
    if (!level) continue;
    for (const b of level.batches) {
      b.geometry.dispose();
      for (const m of Object.values(b.materials)) m?.dispose(); // MechV2Batcher forgets a material on its 'dispose'
    }
  }
}

/** Releases every merged geometry and patched material (page teardown; robots using them must be gone) */
export function disposeMechV2Assets() {
  for (const a of parts.values()) disposeAsset(a);
  parts.clear();
  jobs.clear();
}

/**
 * [V2R-W2b] Releases the models no robot / wreck draws now (map change without a page reload: call it beside
 * disposeGlbAssets in World.loadMap). A model needed again later loads again (prepareMechV2). Returns how many were freed.
 */
export function releaseUnusedMechV2Assets() {
  let freed = 0;
  const gone = [];
  for (const [path, a] of parts) {
    if (a.users > 0) continue;
    disposeAsset(a);
    gone.push(a);
    parts.delete(path);
    for (let l = 0; l < LEVELS; l++) jobs.delete(`${path}|${l}`);
    freed++;
  }
  if (freed) {
    disposeUnsharedTextures(gone);
    for (const fn of releaseListeners) fn(gone);
  }
  return freed;
}

const releaseListeners = new Set();
/** [V2R-W5] fn(assets[]) runs after assets were released (holograms drop the static geometry cached per path); returns an unsubscribe */
export function onMechV2Release(fn) {
  releaseListeners.add(fn);
  return () => releaseListeners.delete(fn);
}

const TEXTURE_SLOTS = ['map', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'normalMap', 'aoMap'];

/** [V2R-W5] GPU textures of the released assets that no live asset still uses (a texture re-uploads itself if needed again) */
function disposeUnsharedTextures(gone) {
  const live = new Set();
  const collect = (a, into) => {
    for (const level of a.levels) {
      if (!level) continue;
      for (const b of level.batches) for (const k of TEXTURE_SLOTS) if (b.material?.[k]) into.add(b.material[k]);
    }
  };
  for (const a of parts.values()) collect(a, live);
  const dead = new Set();
  for (const a of gone) collect(a, dead);
  for (const tex of dead) if (!live.has(tex)) tex.dispose();
}
