// Steel Men – model factories and helpers of the unit / robot / part icons (B2-1, docs/notes/b2-icons-core.md).
// Used only by src/ui/IconRenderer.js. Everything is visual; nothing here touches the simulation.
//   unitProcId('gunTank')                    → registered procedural unit id or '' (no procedural model / stats not loaded yet)
//   partProcId('legs', '3DParts/LegsBasic…') → registered robot part id or ''
//   createUnitIconModel / createRobotIconModel / createPartIconModel → ProcUnit in its rest pose (caller disposes)
//   iconBounds(model, box)                   → box of the pose that is really drawn (single-part icons hide bones)
//   drawCrewIcon(ctx, size, race, color)     → crew squad emblem drawn with the 2D canvas (crew has no procedural model)
import { createProceduralUnit, hasProceduralUnit } from './units/UnitKit.js';
import './units/index.js';   // registers every procedural unit
import { ProcRobot, ProcRobotPart, robotPartIds } from './robots/RobotParts.js';
import { emblemPathData } from './ProcModules.js';
import { getStats, partStats, isDataOnlyPart, SLOT_KIND } from '../data/Stats.js';
import { ICON_RENDERER, GLB_SKINS, setFromPath } from '../config.js';
import { procPartId as mappedPartId } from './robots/RobotPartMap.js';   // [B6] set → proc id table
import * as THREE from 'three';
import { partModel, partAsset, requestLevel, mechV2Catalog } from '../units/v2/MechV2Assets.js';   // [V2R-W2c] V2 LOD0 icons
import { legsWaist, shoulderOffset } from '../units/MechHologram.js';

const TAU = Math.PI * 2;
const I = ICON_RENDERER;

// ---------------------------------------------------------------- id resolution (cached: UI asks on every redraw)

const unitIdCache = new Map();                                  // stats / model id → procedural unit id ('' = none)
const partIdCache = { legs: new Map(), torso: new Map(), leftArm: new Map(), rightArm: new Map() };
let kindIds = null;                                             // { legs: Set, torso: Set, arm: Set } of registered part ids

/** Procedural unit id behind a unit id (a registered id itself, or stats.json vehicles[id].procModel); '' = none */
export function unitProcId(id) {
  if (typeof id !== 'string' || !id) return '';
  let r = unitIdCache.get(id);
  if (r !== undefined) return r;
  if (hasProceduralUnit(id)) r = id;
  else {
    let proc;
    try { proc = getStats().vehicles?.[id]?.procModel; } catch { return ''; }   // stats not loaded yet: ask again later
    r = proc && hasProceduralUnit(proc) ? proc : '';
  }
  unitIdCache.set(id, r);
  return r;
}

/** Procedural robot part id behind a part model (registered id itself, or parts[set][kind].procModel by model path); '' = none */
export function partProcId(slot, model) {
  const cache = partIdCache[slot];
  if (!cache || typeof model !== 'string' || !model) return '';
  let r = cache.get(model);
  if (r !== undefined) return r;
  if (!kindIds) {
    const ids = robotPartIds();
    kindIds = { legs: new Set(ids.legs), torso: new Set(ids.torso), arm: new Set(ids.arm) };
  }
  const known = kindIds[SLOT_KIND[slot]];
  if (known.has(model)) r = model;
  else {
    let proc;
    try { proc = mappedPartId(setFromPath(model), SLOT_KIND[slot], partStats(model, slot)); } catch { return ''; }   // stats not loaded yet: ask again later
    r = proc && known.has(proc) ? proc : '';
  }
  cache.set(model, r);
  return r;
}

/** [B6] true when the part's own stats.json entry names its procedural model (not just the RobotPartMap fallback); registered id itself = true */
export function partHasOwnProc(slot, model) {
  if (typeof model !== 'string' || !model || !SLOT_KIND[slot]) return false;
  if (!partProcId(slot, model)) return false;
  if (!kindIds[SLOT_KIND[slot]].has(model)) {
    try { return !!partStats(model, slot).procModel; } catch { return false; }
  }
  return true;
}

const standInCache = { legs: new Map(), torso: new Map(), leftArm: new Map(), rightArm: new Map() };

/** [B3] true when the part model (path) belongs to a data-only set (stats.json parts[set][kind].standInSet / [A15] standInModel); registered ids = false */
export function partHasStandIn(slot, model) {
  const cache = standInCache[slot];
  if (!cache || typeof model !== 'string' || !model) return false;
  let r = cache.get(model);
  if (r !== undefined) return r;
  if (!kindIds) partProcId(slot, model);   // fills kindIds
  if (kindIds?.[SLOT_KIND[slot]].has(model)) r = false;
  else {
    try { r = isDataOnlyPart(partStats(model, slot)); } catch { return false; }   // stats not loaded yet: ask again later
  }
  cache.set(model, r);
  return r;
}

// ---------------------------------------------------------------- models

/** Procedural vehicle / aircraft in its rest pose (null = unknown id) */
export function createUnitIconModel(procId, race, teamColor) {
  const m = createProceduralUnit(procId, race, teamColor);
  m?.tick(0);
  return m;
}

/** Whole robot from part ids { legs, torso, leftArm, rightArm } ('' = no arm) */
export function createRobotIconModel(combo, race, teamColor) {
  const m = new ProcRobot({ race, teamColor, ...combo });
  m.tick(0);
  return m;
}

/**
 * One part: arm = ProcRobotPart; legs = robot without torso (its bone hides torso + arms); torso = robot whose pelvis
 * children other than the torso (the leg chains) are collapsed, arms are not built.
 */
export function createPartIconModel(slot, partId, race, teamColor) {
  if (slot === 'leftArm' || slot === 'rightArm') {
    const a = new ProcRobotPart({ race, teamColor, slot, partId });
    return a;
  }
  const m = new ProcRobot({ race, teamColor, [slot]: partId, leftArm: '', rightArm: '' });
  m.tick(0);
  const s = I.hiddenBoneScale;
  if (slot === 'legs') {
    m.setPartVisible('torso', false);
  } else {
    const torso = m.getSlotBone('torso');
    const pelvis = m.getBone('pelvis');
    if (pelvis) for (const c of pelvis.children) if (c !== torso && c.isBone) c.scale.setScalar(s);
    // bones hanging on the 'legs' wrapper next to the pelvis (none today: every leg mesh is on pelvis / thigh / shin / foot)
    const legsBone = m.getSlotBone('legs');
    if (legsBone) for (const c of legsBone.children) if (c !== pelvis && c.isBone) c.scale.setScalar(s);
  }
  m.updateMatrixWorld(true);
  return m;
}

// ---------------------------------------------------------------- [V2R-W2c] robots and parts from V2 LOD0 (static rest pose)

const v2ModelCache = new Map();   // `${slot}|${path}` → V2 model path ('' = none)
const _w = new THREE.Vector3();
const _a = new THREE.Vector3();
const _o = new THREE.Vector3();
const _tint = new THREE.Color();
const _white = new THREE.Color(1, 1, 1);

/** V2 model path (no level suffix) of a part model path of a slot, or '' (no V2 model / stats or catalog not loaded yet) */
export function v2PartModelOf(slot, path, race) {
  if (!mechV2Catalog() || typeof path !== 'string' || !path.includes('/') || !SLOT_KIND[slot]) return '';   // procedural part ids have no V2 model
  const key = `${slot}|${path}|${race ?? ''}`;
  let r = v2ModelCache.get(key);
  if (r !== undefined) return r;
  let stats;
  try { stats = partStats(path, slot, race ?? null); } catch { return ''; }   // stats not loaded yet: ask again later; [V2R-W5] the owner's race (stand-in models)
  r = partModel({ stats }, slot, stats.race ?? race, true) ?? '';   // quiet: an icon query is no reason to warn
  v2ModelCache.set(key, r);
  return r;
}

/**
 * Loads the LOD0 of V2 models. true = still loading (`done(ok)` is called once, ok = every asset is there); false = all loaded.
 * @param {string[]} paths
 */
export function v2IconPending(paths, done) {
  if (paths.every((p) => partAsset(p))) return false;
  Promise.all(paths.map((p) => requestLevel(p, 0))).then(() => done(paths.every((p) => partAsset(p))));
  return true;
}

/** Team paint of the V2 team material (colour kept readable: GlbSkin 'native' luminance rule) */
function iconPaint(color, out) {
  out.set(color);
  const lum = 0.2126 * out.r + 0.7152 * out.g + 0.0722 * out.b;
  const N = GLB_SKINS.nativePaint;
  if (lum < N.minLum) out.lerp(_white, (N.minLum - lum) / (1 - lum));
  else if (lum > N.maxLum) out.multiplyScalar(N.maxLum / lum);
  return out;
}

/** Adds one V2 part (LOD0, rest pose, file frame → mech frame) to `model`: reference point `ref` of the file at `anchor` */
function addV2Part(model, asset, ref, anchor, paint, owned) {
  const rest = asset.joints.map((j) => (j.frame ? j.frame.clone().invert() : new THREE.Matrix4().makeTranslation(j.pivot.x, j.pivot.y, j.pivot.z)));
  const group = new THREE.Group();
  group.scale.setScalar(asset.scale);
  group.position.set(anchor.x - ref.x * asset.scale, anchor.y - ref.y * asset.scale, anchor.z - ref.z * asset.scale);
  const m = new THREE.Matrix4();
  const n = new THREE.Matrix3();
  const v = new THREE.Vector3();
  for (const b of asset.levels[0].batches) {
    const g = b.geometry;
    const p = g.attributes.position;
    const nor = g.attributes.normal;
    const jt = g.attributes.aJoint;
    const team = g.attributes.aTeam;
    const pos = new Float32Array(p.count * 3);
    const nrm = new Float32Array(p.count * 3);
    for (let k = 0; k < p.count; k++) {
      m.copy(rest[jt.getX(k)] ?? rest[0]);
      n.getNormalMatrix(m);
      v.fromBufferAttribute(p, k).applyMatrix4(m).toArray(pos, k * 3);
      v.fromBufferAttribute(nor, k).applyMatrix3(n).normalize().toArray(nrm, k * 3);
    }
    const posAttr = new THREE.BufferAttribute(pos, 3);
    const nrmAttr = new THREE.BufferAttribute(nrm, 3);
    // body triangles / team-paint triangles (a triangle takes the team flag of its first vertex)
    // [V2R-W5] two passes into typed arrays (no per-triangle push)
    const count = g.index ? g.index.count : p.count;
    let nTeam = 0;
    for (let k = 0; k < count; k += 3) if (team.getX(g.index ? g.index.getX(k) : k) > 0.5) nTeam += 3;
    const body = new Uint32Array(count - nTeam);
    const paintIdx = new Uint32Array(nTeam);
    let ib = 0;
    let ip = 0;
    for (let k = 0; k < count; k += 3) {
      const isP = team.getX(g.index ? g.index.getX(k) : k) > 0.5;
      for (let c = 0; c < 3; c++) {
        const v = g.index ? g.index.getX(k + c) : k + c;
        if (isP) paintIdx[ip++] = v; else body[ib++] = v;
      }
    }
    for (const [list, isTeam] of [[body, false], [paintIdx, true]]) {
      if (!list.length) continue;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', posAttr);
      geo.setAttribute('normal', nrmAttr);
      if (g.attributes.uv) geo.setAttribute('uv', g.attributes.uv);
      geo.setIndex(new THREE.BufferAttribute(list, 1)); // [V2R-W5 fix] r160 setIndex takes an array or a BufferAttribute, not a typed array
      owned.push(geo);
      let mat = b.material;
      if (isTeam || b.team) {   // team material: the colour factor is the tag colour → the team paint (or white on the body triangles)
        mat = b.material.clone();
        mat.color.copy(isTeam ? paint : _white);
        owned.push(mat);
      }
      group.add(new THREE.Mesh(geo, mat));
    }
  }
  model.add(group);
}

function v2Model(owned) {
  const model = new THREE.Group();
  model.dispose = () => { for (const o of owned) o.dispose(); owned.length = 0; };
  return model;
}

/** Whole robot from V2 model paths { legs, torso, leftArm, rightArm } ('' = no arm); every asset must be loaded */
export function createV2RobotIconModel(models, teamColor) {
  const owned = [];
  const model = v2Model(owned);
  const paint = iconPaint(teamColor, new THREE.Color());
  try { // [V2R-W5] a failure after a partial build must not leak the geometries made so far
    const legs = partAsset(models.legs);
    const torso = partAsset(models.torso);
    addV2Part(model, legs, _o.set(0, legs.minY, 0), _w.set(0, 0, 0), paint, owned);
    legsWaist(legs, _a);
    addV2Part(model, torso, torso.pivots.waist, _a, paint, owned);
    for (const slot of ['leftArm', 'rightArm']) {
      const arm = models[slot] ? partAsset(models[slot]) : null;
      if (!arm) continue;
      shoulderOffset(torso, slot, _w).add(_a);
      addV2Part(model, arm, arm.joints[0].pivot, _w, paint, owned);
    }
    return model;
  } catch (err) {
    model.dispose();
    throw err;
  }
}

/** One V2 part alone at the origin (legs standing on y = 0) */
export function createV2PartIconModel(slot, modelPath, teamColor) {
  const owned = [];
  const model = v2Model(owned);
  const paint = iconPaint(teamColor, new THREE.Color());
  try { // [V2R-W5] no leak on a partial build
    const asset = partAsset(modelPath);
    const ref = slot === 'legs' ? _o.set(0, asset.minY, 0) : slot === 'torso' ? asset.pivots.waist : asset.joints[0].pivot;
    addV2Part(model, asset, ref, _w.set(0, 0, 0), paint, owned);
    return model;
  } catch (err) {
    model.dispose();
    throw err;
  }
}

/** Bounds of the drawn pose in world space (skinned: bones moved / hidden after the build are honoured) */
export function iconBounds(model, box) {
  const mesh = model.paintMesh;
  if (mesh?.isSkinnedMesh && typeof mesh.computeBoundingBox === 'function') {
    model.updateWorldMatrix(true, true);
    model.skeleton.update();
    mesh.computeBoundingBox();
    return box.copy(mesh.boundingBox).applyMatrix4(mesh.matrixWorld);
  }
  return box.makeEmpty().expandByObject(model);
}

// ---------------------------------------------------------------- crew emblem (2D canvas)

/** Crew squad icon: team-coloured ring, helmeted bust, race emblem on the chest (emblem skipped while styles are loading) */
export function drawCrewIcon(ctx, size, race, teamColor) {
  const C = I.crew;
  ctx.clearRect(0, 0, size, size);
  ctx.save();
  ctx.scale(size / 100, size / 100);
  ctx.beginPath();
  ctx.arc(50, 50, C.discRadius, 0, TAU);
  ctx.fillStyle = C.background;
  ctx.fill();
  ctx.save();
  ctx.clip();
  ctx.fillStyle = C.silhouette;
  const sh = C.shoulders;
  ctx.beginPath();
  ctx.moveTo(sh.left, sh.bottom);
  ctx.quadraticCurveTo(sh.left, sh.top, 50, sh.neckY);
  ctx.quadraticCurveTo(sh.right, sh.top, sh.right, sh.bottom);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath();
  ctx.arc(C.head.x, C.head.y, C.head.r, 0, TAU);
  ctx.fill();
  ctx.fillStyle = C.visor;
  ctx.fillRect(C.visorBox.x, C.visorBox.y, C.visorBox.w, C.visorBox.h);
  let path = null;
  try { path = emblemPathData(race); } catch { path = null; }
  if (path) {
    const e = C.emblem;
    ctx.translate(e.x, e.y);
    ctx.scale(e.size / 100, e.size / 100);
    ctx.fillStyle = teamColor;
    ctx.fill(new Path2D(path), 'evenodd');
  }
  ctx.restore();
  ctx.beginPath();
  ctx.arc(50, 50, C.discRadius, 0, TAU);
  ctx.lineWidth = C.ringWidth;
  ctx.strokeStyle = teamColor;
  ctx.stroke();
  ctx.restore();
}
