// Steel Men – entry point of the GLB unit / building models (docs/notes/glb-deploy.md). Visual only.
//   await createGlbVehicle(unitId, stats, race, teamColor, { air })  → GlbUnitModel | null (null = use the procedural model)
//   await createGlbStructure(id, stats, race, teamColor)            → GlbStructureModel | null
//   await prepareGlbStructure(id, stats, race)                        → { scale, create(teamColor) } | null (placement previews)
//   await prepareGlbCrew(race, stats)                                 → { create(teamColor, phase) } | null
//   hasGlbStructure / hasGlbVehicle, glbModelNow (sync, icons)        → model when the template + scale are ready, else null
//   window.steelMen.glbScales() / glbScaleTable()                     → measured scales (JSON for data/glbScale.json / table)
//
// SIZE (user 2026-11-29): units 1:1 (GLB_MODELS.scaleMode 'native'); buildings fitted to their grid footprint by the frozen
// scales of data/glbScale.json (2·max(simBody halfX, halfZ) / GLB footprint; walls 1, see docs/notes/glb-deploy.md). The footprint match against
// the procedural model (largest ground footprint, rest pose, LOD0 paint) stays as a debug tool and as scaleMode 'footprint':
// measured once per GLB file (procedural model built once, measured, disposed); data/glbScale.json, when it lists the model, wins.
// Without a procedural model the old GLB of stats.model is the reference. The simulation never reads any of it.
import * as THREE from 'three';
import { GLB_MODELS, VEHICLE, STRUCTURE } from '../../config.js';
import { getStats, crewStats, unitStats, loadStats } from '../../data/Stats.js';
import { loadGltf } from '../../core/AssetLoader.js';
import { glbEnabled, loadGlbManifest, glbManifest, glbEntry, loadGlbTemplate, readyGlbTemplate, fixedGlbScale } from './GlbAssets.js';
import { GlbUnitModel } from './GlbUnitModel.js';
import { GlbStructureModel } from './GlbStructureModel.js';
import { GlbCrewMember } from './GlbCrewMember.js';
import { modelSuffix } from '../../data/FactionIds.js'; // [FN1] glbScale.json is keyed by the model suffix
import { createProceduralUnit, hasProceduralUnit } from '../../procedural/units/UnitKit.js';
import '../../procedural/units/index.js';   // registers the procedural units (reference sizes)
import { createProceduralStructure, hasProceduralModel, loadBuildingStyles } from '../../procedural/registry.js';
import { createProcCrewMember } from '../../procedural/crew/ProcCrew.js';

export { glbEnabled, loadGlbManifest };

const REFERENCE_COLOR = 0x808080;
const scaleJobs = new Map();    // 'kind:id:race' → Promise<number>
const scaleReady = new Map();   // 'kind:id:race' → number (sync access: icons, previews)
const matchJobs = new Map();    // 'kind:id:race' → Promise<row> (footprint match, debug / footprint mode)
const scaleRows = new Map();    // 'kind:id:race' → { kind, id, race, file, proc, glb, scale, source }
const _box = new THREE.Box3();
const _part = new THREE.Box3();
const _size = new THREE.Vector3();

/** Races to try after the unit's own one: its stand-in race (races[race].modelRace, e.g. W → X) */
const preferCache = new Map();   // race → [modelRace] | null (asked on every UI redraw: no allocation after the first)
function preferOf(race) {
  let p = preferCache.get(race);
  if (p !== undefined) return p;
  try {
    const m = getStats().races?.[race]?.modelRace;
    p = m ? [m] : null;
  } catch { return null; }   // stats not loaded yet: ask again later
  preferCache.set(race, p);
  return p;
}

/** Model scale of a building (STRUCTURE.modelScale × stats.modelScale) – copy of Structure.structureScale (no import cycle) */
const structureScaleOf = (stats) => STRUCTURE.modelScale * (stats?.modelScale ?? 1);

// Box of the visible meshes of a model, skipping `skip` (glow / emblem layers); InstancedMesh / SkinnedMesh boxes honoured
function bodyBox(model, skip) {
  model.updateMatrixWorld(true);
  _box.makeEmpty();
  const visit = (o) => {
    if (!o.visible) return;
    if (o.isMesh && !skip.has(o)) {
      if (o.boundingBox !== undefined) { if (o.boundingBox === null || o.isSkinnedMesh) o.computeBoundingBox(); _part.copy(o.boundingBox); }
      else { if (!o.geometry.boundingBox) o.geometry.computeBoundingBox(); _part.copy(o.geometry.boundingBox); }
      _box.union(_part.applyMatrix4(o.matrixWorld));
    }
    for (const c of o.children) visit(c);
  };
  visit(model);
  return _box;
}

const footprintOf = (box) => (box.isEmpty() ? 0 : Math.max(box.getSize(_size).x, _size.z));

// Footprint of the old GLB (stats.model) at a scale – the reference without a procedural model
async function oldGlbFootprint(path, scale) {
  if (!path) return 0;
  try {
    const gltf = await loadGltf(path);
    return footprintOf(_box.makeEmpty().expandByObject(gltf.scene)) * scale;
  } catch { return 0; }
}

/** World footprint (max of width / length) of the model shown today: procedural, else the old GLB */
async function referenceFootprint(kind, id, race, stats) {
  if (kind === 'units') {
    const procId = stats?.procModel;
    if (procId && hasProceduralUnit(procId)) {
      await loadBuildingStyles();
      const m = createProceduralUnit(procId, race, REFERENCE_COLOR);
      const d = m?.dims;
      m?.dispose();
      if (d) return { size: Math.max(d.length, d.width) * VEHICLE.modelScale * (stats.procScale ?? stats.modelScale ?? 1), source: `proc ${procId}` };
    }
    return { size: await oldGlbFootprint(stats?.model, VEHICLE.modelScale * (stats?.modelScale ?? 1)), source: 'old glb' };
  }
  if (kind === 'crew') {
    try {
      await loadBuildingStyles();
      const m = createProcCrewMember(race, REFERENCE_COLOR, 0);
      const d = m?.dims;
      m?.dispose();
      if (d) return { size: Math.max(d.length, d.width) * (stats?.modelScale ?? 1), source: 'proc crew' };
    } catch { /* no procedural crew for this race */ }
    return { size: await oldGlbFootprint(stats?.model, stats?.modelScale ?? 1), source: 'old glb' };
  }
  const scale = structureScaleOf(stats);
  if (hasProceduralModel(id)) {
    await loadBuildingStyles();
    const m = createProceduralStructure(id, race, REFERENCE_COLOR);
    if (m) {
      m.update?.(0, false);
      const skip = new Set([...(m.emblemMeshes ?? []), ...(m.glowLayers ?? []).map((l) => l.mesh)]);
      const size = footprintOf(bodyBox(m, skip)) * scale;
      m.dispose();
      if (size > 0) return { size, source: `proc ${id}` };
    }
  }
  return { size: await oldGlbFootprint(stats?.model, scale), source: 'old glb' };
}

/**
 * Footprint match of a GLB against the model shown before it (debug / footprint mode, cached per file): resolves to the
 * row { kind, id, race, file, proc, glb, scale, source } – scale = reference footprint / GLB footprint.
 */
function footprintMatch(kind, id, entry, stats) {
  const key = `${kind}:${id}:${entry.race}`;
  let job = matchJobs.get(key);
  if (!job) {
    job = (async () => {
      const glb = Math.max(entry.fp[0], entry.fp[1]);
      const ref = await referenceFootprint(kind, id, entry.race, stats).catch(() => ({ size: 0, source: 'failed' }));
      const scale = ref.size > 0 && glb > 0 ? ref.size / glb : 1;
      const [lo, hi] = GLB_MODELS.scaleWarn;
      if (scale < lo || scale > hi) console.debug(`[GLB] ${entry.file}: footprint match ${scale.toFixed(3)} outside ${lo}–${hi} (ref ${ref.size.toFixed(2)} ${ref.source}, glb ${glb.toFixed(2)})`);
      const row = { kind, id, race: entry.race, file: entry.file, proc: ref.size, glb, scale, source: ref.source };
      if (ref.size > 0) scaleRows.set(key, row);
      else matchJobs.delete(key);   // (#6) a failed reference (stats not loaded yet …) is measured again next time
      return row;
    })();
    matchJobs.set(key, job);
  }
  return job;
}

/**
 * Scale a GLB is drawn with (cached per file). kind 'units' | 'structures' | 'crew'. data/glbScale.json wins; else
 * GLB_MODELS.scaleMode 'native' = 1 (own size, user 2026-11-29), 'footprint' = matched to the procedural model.
 * @returns {Promise<number>}
 */
export function glbScale(kind, id, entry, stats) {
  const key = `${kind}:${id}:${entry.race}`;
  let job = scaleJobs.get(key);
  if (!job) {
    job = (async () => {
      const fixed = fixedGlbScale(kind, id, entry.race);
      if (fixed !== null || GLB_MODELS.scaleMode !== 'footprint') return fixed ?? 1;
      const row = await footprintMatch(kind, id, entry, stats);
      if (row.proc > 0) scaleReady.set(key, row.scale);
      else scaleJobs.delete(key);   // (#6) never keep a scale from a failed reference
      return row.scale;
    })();
    scaleJobs.set(key, job);
  }
  return job;
}

/** Stats of a building / vehicle for a race (null when unknown) – the scale needs procModel / procScale / modelScale / model */
function statsOf(group, id, race) {
  try { return unitStats(group, id, race); } catch { return null; }   // unknown id / stats not loaded
}

// ---------------------------------------------------------------- factories

/** GLB vehicle / aircraft for a unit id (null = no GLB, models off or the load failed → procedural / old GLB) */
export async function createGlbVehicle(unitId, stats, race, teamColor, { air = false } = {}) {
  if (!glbEnabled()) return null;
  exposeDebug();
  try {
    await loadGlbManifest();
    const entry = glbEntry('units', unitId, race, preferOf(race));
    if (!entry) return null;
    const [tpl, scale] = await Promise.all([loadGlbTemplate('units', entry), glbScale('units', unitId, entry, stats)]);
    return new GlbUnitModel(tpl, { teamColor, scale, air });
  } catch (err) {
    console.warn(`[GLB] vehicle ${unitId}/${race}: GLB failed, procedural model used`, err);
    return null;
  }
}

/** GLB building (null = no GLB / off / failed) */
export async function createGlbStructure(id, stats, race, teamColor) {
  if (!glbEnabled()) return null;
  exposeDebug();
  try {
    await loadGlbManifest();
    const entry = glbEntry('structures', id, race, preferOf(race));
    if (!entry) return null;
    const [tpl, scale] = await Promise.all([loadGlbTemplate('structures', entry), glbScale('structures', id, entry, stats)]);
    return new GlbStructureModel(tpl, { teamColor, scale });
  } catch (err) {
    console.warn(`[GLB] building ${id}/${race}: GLB failed, procedural model used`, err);
    return null;
  }
}

/** Building factory for previews (several pieces): { scale, create(teamColor) } or null (no GLB / off / failed) */
export async function prepareGlbStructure(id, stats, race) {
  if (!glbEnabled()) return null;
  try {
    await loadGlbManifest();
    const entry = glbEntry('structures', id, race, preferOf(race));
    if (!entry) return null;
    const [tpl, scale] = await Promise.all([loadGlbTemplate('structures', entry), glbScale('structures', id, entry, stats)]);
    return { scale, create: (teamColor) => new GlbStructureModel(tpl, { teamColor, scale }) };
  } catch (err) {
    console.warn(`[GLB] preview ${id}/${race}: GLB failed, procedural model used`, err);
    return null;
  }
}

/** Crew figures of a race: { create(teamColor, phase) } or null (no GLB / off / failed) */
export async function prepareGlbCrew(race, stats) {
  if (!glbEnabled()) return null;
  try {
    await loadGlbManifest();
    const entry = glbEntry('units', 'crew', race, preferOf(race));
    if (!entry) return null;
    const [tpl, scale] = await Promise.all([loadGlbTemplate('units', entry), glbScale('crew', 'crew', entry, stats)]);
    return { create: (teamColor, phase) => new GlbCrewMember(tpl, { teamColor, scale, phase }) };
  } catch (err) {
    console.warn(`[GLB] crew ${race}: GLB failed, procedural figures used`, err);
    return null;
  }
}

// ---------------------------------------------------------------- synchronous access (icons)

/** Has this building a GLB for the race (manifest loaded; starts loading it otherwise and answers false) */
export function hasGlbStructure(id, race) {
  if (!glbEnabled()) return false;
  if (!glbManifest()) { loadGlbManifest(); return false; }
  return !!glbEntry('structures', id, race, preferOf(race));
}

/** Has this vehicle id a GLB (any race; manifest loaded) */
export function hasGlbVehicle(id, race) {
  if (!glbEnabled()) return false;
  if (!glbManifest()) { loadGlbManifest(); return false; }
  return !!glbEntry('units', id, race, preferOf(race));
}

/**
 * Model for an icon / preview, synchronously: the GLB instance when its template and scale are ready, else null and the
 * loading starts (`onReady` runs once both are there). group 'structures' | 'units'.
 */
export function glbModelNow(group, id, race, teamColor, onReady = null) {
  if (!glbEnabled()) return null;
  const manifest = glbManifest();
  if (!manifest) { loadGlbManifest().then(() => onReady?.()); return null; }
  const entry = glbEntry(group, id, race, preferOf(race));
  if (!entry) return null;
  const kind = group;
  const key = `${kind}:${id}:${entry.race}`;
  const tpl = readyGlbTemplate(group, entry);
  const fixed = fixedGlbScale(kind, id, entry.race);
  const scale = fixed ?? (GLB_MODELS.scaleMode === 'footprint' ? scaleReady.get(key) : 1);   // (#6) 1:1 needs no measurement
  if (tpl && scale !== undefined) {
    return group === 'structures'
      ? new GlbStructureModel(tpl, { teamColor, scale })
      : new GlbUnitModel(tpl, { teamColor, scale, air: false });
  }
  const stats = statsOf(group === 'structures' ? 'structures' : 'vehicles', id, entry.race);
  if (GLB_MODELS.scaleMode === 'footprint' && !stats && fixed === null) { loadStats().then(() => onReady?.()); return null; }   // (#6) stats first
  Promise.all([loadGlbTemplate(group, entry), glbScale(kind, id, entry, stats)])
    .then(() => onReady?.())
    .catch((err) => { console.warn(`[GLB] ${entry.file}: preview load failed`, err); onReady?.(); });   // (#7) the caller retries: the file is skipped now
  return null;
}

// ---------------------------------------------------------------- debug: scale table

/** Measures every GLB of the manifest (loads the procedural references once); resolves to the rows */
export async function measureAllGlbScales() {
  await loadGlbManifest();
  const m = glbManifest();
  const jobs = [];
  for (const [id, byRace] of Object.entries(m.units ?? {})) {
    for (const entry of Object.values(byRace)) {
      if (id === 'crew') {
        let stats = null;
        try { stats = crewStats(entry.race); } catch { stats = null; }
        jobs.push(footprintMatch('crew', 'crew', entry, stats));
      } else jobs.push(footprintMatch('units', id, entry, statsOf('vehicles', id, entry.race)));
    }
  }
  for (const [id, byRace] of Object.entries(m.structures ?? {})) {
    for (const entry of Object.values(byRace)) jobs.push(footprintMatch('structures', id, entry, statsOf('structures', id, entry.race)));
  }
  await Promise.all(jobs);
  return glbScaleTable();
}

/** Rows measured so far: { kind, id, race, file, proc, glb, scale, source } */
export const glbScaleTable = () => [...scaleRows.values()];

/** Scales measured so far in the data/glbScale.json shape (copy into the file to freeze them) */
export function glbScales() {
  const out = { units: {}, structures: {}, crew: {} };
  for (const r of scaleRows.values()) (out[r.kind][r.id] ??= {})[modelSuffix(r.race)] = Math.round(r.scale * 1000) / 1000;
  return out;
}

// Debug hooks on window.steelMen (main.js replaces that object at start-up, so they are attached on the first model request)
function exposeDebug() {
  const sm = globalThis.window?.steelMen;
  if (!sm || sm.glbScales) return;
  sm.glbScales = glbScales;
  sm.glbScaleTable = glbScaleTable;
  sm.measureGlbScales = async () => { const rows = await measureAllGlbScales(); console.table(rows); return glbScales(); };
}
