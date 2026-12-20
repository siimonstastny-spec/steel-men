// Steel Men – shared assets of the approved unit / building GLBs (docs/notes/glb-deploy.md, contracts
// blender/units/CONTRACT.md, blender/buildings/CONTRACT.md). Visual only: nothing here is read by the simulation.
//   loadGlbManifest()                 data/glbModels.json (+ optional data/glbScale.json), once
//   glbEntry('units', 'tankCannon', 'earth') manifest entry { file, fp, centre, height, race } or null
//   loadGlbTemplate(group, entry)     prepared template (one per file, kept for the session like AssetLoader's cache)
//   acquirePaint / releasePaint       team-coloured copies of a paint material (COLOR_0 × detail atlas, `_TEAM` mask)
// Template preparation (once per file): every mesh is merged into one mesh per (anchor node, LOD level, material), where
// the anchor is the nearest node that moves (animated by a clip or driven by code: turret, barrel, wheels, tracks …) –
// a GunTank is ~15 draw calls instead of ~70. Node names, sockets and clips stay as exported. LOD levels are switched
// with mesh layers (layer 0 on / off), so hiding a LOD0 mesh never hides the nodes hanging under it.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { GLB_MODELS, HIGHLIGHT, VEHICLE_GLB } from '../../config.js';
import { CLEAT_NODE, buildCleats, withoutCleats } from './TrackLoop.js'; // [MD1] moving track cleats

const ROOT = new URL('../../../', import.meta.url);   // project root (works from index.html and from docs/*.html)
const loader = new GLTFLoader();
const templates = new Map();   // url → Promise<template>
const failedFiles = new Set();   // GLB files that failed to load (skipped by glbEntry: procedural model / letters instead)
let manifestJob = null;
let manifest = null;
let fixedScales = null;

/** GLB models switched on: GLB_MODELS.enabled, and `window.steelMen.glb = false` turns them off (comparison / fallback) */
export const glbEnabled = () => GLB_MODELS.enabled && globalThis.window?.steelMen?.glb !== false;

/** [VZ1-W2] debug switch ?vehModels=full: entries with a `full` file load the uncut model (performance comparison) */
export function vehicleModelsFull() {
  try {
    return new URLSearchParams(globalThis.location?.search ?? '').get(VEHICLE_GLB.fullParam) === VEHICLE_GLB.fullValue;
  } catch { return false; }
}

/** Loads the manifest (and the optional fixed scales) once; resolves to the manifest */
export function loadGlbManifest() {
  if (!manifestJob) {
    const get = (path) => fetch(new URL(path, ROOT)).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    manifestJob = Promise.all([get(GLB_MODELS.manifest), get(GLB_MODELS.scales)]).then(([m, s]) => {
      manifest = m ?? { units: {}, structures: {} };   // [FN3b] keyed by faction id ({ group: { id: { earth: … } } })
      const full = vehicleModelsFull();
      if (full) console.info(`[GlbAssets] ?${VEHICLE_GLB.fullParam}=${VEHICLE_GLB.fullValue}: uncut vehicle models (debug)`);
      for (const group of Object.values(manifest)) {
        for (const byRace of Object.values(group)) {
          for (const [race, e] of Object.entries(byRace)) {
            e.race = race;
            e.model = e.file.replace(/\.glb$/i, '');   // [VZ1-W2] model name (config tables), same for the cut / full file
            if (full && e.full) { e.cut = e.file; e.file = e.full; }
          }
        }
      }
      fixedScales = s ?? {};
      return manifest;
    });
  }
  return manifestJob;
}

/** Manifest after loadGlbManifest() resolved, else null */
export const glbManifest = () => manifest;

/** Fixed scale from data/glbScale.json (kind 'units' | 'structures' | 'crew'), else null */
export const fixedGlbScale = (kind, id, race) => fixedScales?.[kind]?.[id]?.[race] ?? null;

/**
 * Manifest entry of a model (group 'units' | 'structures'): the race's own GLB, else the first preferred race that has
 * one, else any listed race (a GLB exists for one race only for most units). null = no GLB / manifest not loaded.
 * No allocation (the UI asks on every redraw).
 */
const usable = (e) => !!e && !failedFiles.has(e.file);

export function glbEntry(group, id, race, prefer = null) {
  const byRace = manifest?.[group]?.[id];
  if (!byRace) return null;
  if (usable(byRace[race])) return byRace[race];
  if (prefer) for (let i = 0; i < prefer.length; i++) if (usable(byRace[prefer[i]])) return byRace[prefer[i]];
  for (const k in byRace) if (usable(byRace[k])) return byRace[k];
  return null;
}

const dirOf = (group) => (group === 'structures' ? GLB_MODELS.buildingsDir : GLB_MODELS.unitsDir);

/** URL of a manifest entry's file */
export const glbUrl = (group, entry) => new URL(dirOf(group) + entry.file, ROOT).href;

/** Template already prepared (synchronous; icons / previews), else null. Templates are keyed by file name (unique). */
export function readyGlbTemplate(group, entry) {
  return templates.get(entry.file)?.ready ?? null;
}

/** Prepared template of a manifest entry (loaded and prepared once per file); a failed file is skipped from then on */
export function loadGlbTemplate(group, entry) {
  let job = templates.get(entry.file);
  if (!job) {
    job = loader.loadAsync(glbUrl(group, entry)).then((gltf) => {
      const tpl = prepareTemplate(gltf, entry);
      job.ready = tpl;
      return tpl;
    });
    job.catch((err) => {
      templates.delete(entry.file);
      failedFiles.add(entry.file);
      console.warn(`[GlbAssets] ${entry.file} failed – procedural model / letters from now on`, err);
    });
    templates.set(entry.file, job);
  }
  return job;
}

/**
 * Frees the templates no instance uses any more (geometries, materials, textures, dim glow copies) and the paint cache
 * entries left. Safe at any time (templates with live instances stay); World.loadMap calls it before a new match.
 */
export function disposeGlbAssets() {
  for (const [file, job] of templates) {
    const tpl = job.ready;
    if (!tpl || tpl.users > 0) continue;
    const mats = new Set();
    tpl.scene.traverse((o) => {
      if (!o.isMesh) return;
      o.geometry.dispose();
      mats.add(o.material);
    });
    for (const m of mats) { m.map?.dispose(); m.dispose(); }
    for (const m of tpl.glowOff.values()) m.dispose();
    tpl.glowOff.clear();
    if (tpl.cleats) { // [MD1]
      tpl.cleats.geometry.dispose();
      for (const bare of tpl.cleats.hosts) bare?.dispose();
    }
    templates.delete(file);
  }
}

// ---------------------------------------------------------------- template preparation

// Nodes driven by code (contract §3): they keep their own mesh so the code can move them
const CODE_NODE = /^(turret|barrel|aa_gun|spinner|dish|mast|recoil(_\d+)?|wheel_.+|sprocket_.+|track_[LR]|door_.+|fan_.+)$/;
const LOD_LEVEL = /_LOD([12])$/;
const _inv = new THREE.Matrix4();
const _m = new THREE.Matrix4();

function roleOf(material, anchorName) {
  const n = material?.name ?? '';
  if (n.includes('_glow_') || material?.userData?.runtimeGlow) return 'glow';
  if (n.includes('_emblem_')) return 'emblem';
  return anchorName.startsWith('track_') ? 'track' : 'paint';
}

const elementsOf = (g) => (g.index ? g.index.count : g.attributes.position.count);

// [MD1] Cleat data of a tracked vehicle (root extras `tracks` + LOD0 nodes cleats_L / cleats_R), null = none
function cleatsOf(scene, meshes) {
  let tracks = null;
  scene.traverse((o) => { if (o.userData?.tracks) tracks = o.userData.tracks; });
  if (!tracks) return null;
  const sources = new Map();
  for (const m of meshes) if (CLEAT_NODE.test(m.name)) sources.set(m.name, m.geometry);
  const cleats = buildCleats(tracks, sources);
  if (!cleats) console.warn('[GlbAssets] track cleats do not match the extras – they stay static', tracks);
  return cleats;
}

// attribute names, item sizes and array types (mergeGeometries needs them equal: COLOR_0 may be vec3 or vec4)
function attrSignature(g) {
  return Object.keys(g.attributes).sort().map((n) => `${n}:${g.attributes[n].itemSize}:${g.attributes[n].array.constructor.name}`).join(',')
    + (g.index ? '|i' : '');
}

/**
 * Builds the template of one GLB: merged meshes per (anchor, LOD, material), node / socket names, clips by short name
 * ('TankCannonEarth__fire' → 'fire'), wheel radii, root extras and the footprint of the manifest.
 */
function prepareTemplate(gltf, entry) {
  const scene = gltf.scene;
  scene.updateMatrixWorld(true);
  const assoc = gltf.parser.associations;
  // nodes animated by a clip (track 'node.property')
  const animated = new Set();
  for (const clip of gltf.animations) {
    for (const t of clip.tracks) animated.add(THREE.PropertyBinding.parseTrackName(t.name).nodeName);
  }
  const isAnchor = (o) => o === scene || animated.has(o.name) || CODE_NODE.test(o.name) || o.userData?.socket
    || GLB_MODELS.structuralGlow.includes(o.name);
  const meshes = [];
  scene.traverse((o) => { if (o.isMesh) meshes.push(o); });
  const cleats = cleatsOf(scene, meshes);   // [MD1]
  const groups = new Map();   // key → { anchor, level, material, role, geos: [], cleatGeos: [] }
  for (const mesh of meshes) {
    const node = assoc.get(mesh)?.nodes !== undefined ? mesh : mesh.parent;
    const lod = LOD_LEVEL.exec(node.name);
    const level = lod ? Number(lod[1]) : 0;
    let anchor = level ? node.parent : node;   // LOD children sit on their LOD0 node with a zero transform
    while (anchor !== scene && !isAnchor(anchor)) anchor = anchor.parent;
    const material = mesh.material;
    _inv.copy(anchor.matrixWorld).invert();
    const geo = mesh.geometry.clone().applyMatrix4(_m.multiplyMatrices(_inv, mesh.matrixWorld));
    const key = `${anchor.uuid}|${level}|${material.uuid}|${attrSignature(geo)}`;
    let g = groups.get(key);
    if (!g) {
      g = { anchor, level, material, role: roleOf(material, anchor.name), geos: [], cleatGeos: [] };
      groups.set(key, g);
    }
    (cleats && CLEAT_NODE.test(node.name) ? g.cleatGeos : g.geos).push(geo);
  }
  // mesh nodes become plain nodes (same name, transform, children) – the meshes are re-added merged below
  const replaced = new Map();
  for (const mesh of meshes) {
    const isNode = assoc.get(mesh)?.nodes !== undefined;
    const parent = mesh.parent;
    if (!isNode) { parent.remove(mesh); continue; }
    const lod = LOD_LEVEL.test(mesh.name);
    if (lod && mesh.children.length === 0) { parent.remove(mesh); continue; }
    const node = new THREE.Object3D();
    node.name = mesh.name;
    node.position.copy(mesh.position);
    node.quaternion.copy(mesh.quaternion);
    node.scale.copy(mesh.scale);
    node.userData = mesh.userData;
    while (mesh.children.length) node.add(mesh.children[0]);
    parent.add(node);
    parent.remove(mesh);
    replaced.set(mesh, node);
  }
  const lodCount = [0, 0, 0];
  const wheelRadius = new Map();
  const materials = { paint: null, glow: null, emblem: null };
  for (const g of groups.values()) {
    const anchor = replaced.get(g.anchor) ?? g.anchor;
    // [MD1] track cleats are merged last: the same mesh can be drawn without them (TrackLoop.withoutCleats)
    const bodyParts = g.geos.length;
    const bodyElements = g.cleatGeos.length ? g.geos.reduce((n, geo) => n + elementsOf(geo), 0) : 0;
    g.geos.push(...g.cleatGeos);
    const joined = g.geos.length === 1 ? g.geos[0] : mergeGeometries(g.geos, false);
    if (joined && g.geos.length > 1) for (const geo of g.geos) geo.dispose();
    // attributes that do not merge (different array types): the parts stay separate meshes of the same anchor
    const parts = joined ? [joined] : g.geos;
    for (const merged of parts) {
      const team = merged.getAttribute('_team');
      if (team) { merged.setAttribute('glbTeam', team); merged.deleteAttribute('_team'); }
      merged.computeBoundingBox();
      merged.computeBoundingSphere();
      const mesh = new THREE.Mesh(merged, g.material);
      mesh.name = `${anchor.name}__${g.role}${g.level}`;
      mesh.userData = { glbLod: g.level, glbRole: g.role, glbBody: GLB_MODELS.structuralGlow.includes(anchor.name) };
      if (g.cleatGeos.length && (joined || parts.indexOf(merged) >= bodyParts)) { // [MD1] this mesh holds cleats
        mesh.userData.glbCleatHost = cleats.hosts.length;
        cleats.hosts.push(joined && bodyElements > 0 ? withoutCleats(merged, bodyElements) : null);
        cleats.material = g.material;
      }
      mesh.castShadow = g.role !== 'glow' && g.level < 2;
      mesh.receiveShadow = g.role !== 'glow';
      if (g.level > 0) mesh.layers.disableAll();   // LOD0 drawn until the instance picks its level
      anchor.add(mesh);
      lodCount[g.level]++;
      if (g.role === 'paint' || g.role === 'track') materials.paint ??= g.material;
      else materials[g.role] ??= g.material;
      if (g.level === 0 && g.role !== 'glow' && /^(wheel_|sprocket_)/.test(anchor.name)) {
        const s = merged.boundingBox.getSize(new THREE.Vector3());
        wheelRadius.set(anchor.name, Math.max(GLB_MODELS.wheelRadiusMin, Math.max(s.y, s.z) / 2));
      }
    }
  }
  for (const mesh of meshes) mesh.geometry.dispose();   // sources of the merged copies (never uploaded)
  // clips by short name; tracks of nodes that no longer exist are dropped (no binding warnings)
  const names = new Set();
  scene.traverse((o) => names.add(o.name));
  const clips = new Map();
  const clipNodes = new Map();   // clip short name → Set('node.property') it animates (code nodes re-aimed after it)
  for (const clip of gltf.animations) {
    clip.tracks = clip.tracks.filter((t) => names.has(THREE.PropertyBinding.parseTrackName(t.name).nodeName));
    const short = clip.name.includes('__') ? clip.name.slice(clip.name.lastIndexOf('__') + 2) : clip.name;
    clips.set(short, clip);
    clipNodes.set(short, new Set(clip.tracks.map((t) => { const p = THREE.PropertyBinding.parseTrackName(t.name); return `${p.nodeName}.${p.propertyName}`; })));
  }
  splitClips(entry.model ?? entry.file.replace(/\.glb$/i, ''), clips, clipNodes);   // [MD1]
  let extras = {};
  scene.traverse((o) => { if (o.userData?.clips || o.userData?.stages) extras = o.userData; });
  scene.updateMatrixWorld(true);
  return {
    file: entry.file,
    model: entry.model ?? entry.file.replace(/\.glb$/i, ''),   // [VZ1-W2] model name (VEHICLE_GLB tables), cut / full alike
    scene,
    clips,
    clipNodes,
    users: 0,             // live instances (GlbModel); disposeGlbAssets frees only unused templates
    extras,
    wheelRadius,
    cleats,               // [MD1] moving track cleats (TrackLoop.buildCleats) or null
    materials,
    lodCount,
    fp: entry.fp,
    footprint: Math.max(entry.fp[0], entry.fp[1]),
    dims: { length: entry.fp[1], width: entry.fp[0], height: entry.height, minY: 0 },
    glowOff: new Map(),   // glow material → unpowered copy (made on first use)
  };
}

// [MD1] VEHICLE_GLB.splitClips: the tracks of some nodes move from one clip to a clip of their own (JetBomberHeavyMars: one
// fire clip flashes both defence guns, each gun needs its own)
function splitClips(model, clips, clipNodes) {
  for (const { clip, to, nodes } of VEHICLE_GLB.splitClips[model] ?? []) {
    const source = clips.get(clip);
    if (!source) continue;
    const moved = (t) => nodes.includes(THREE.PropertyBinding.parseTrackName(t.name).nodeName);
    const tracks = source.tracks.filter(moved);
    if (!tracks.length) continue;
    source.tracks = source.tracks.filter((t) => !moved(t));
    clips.set(to, new THREE.AnimationClip(to, source.duration, tracks));
    const keys = [...clipNodes.get(clip)];
    const inNew = (k) => nodes.includes(k.slice(0, k.lastIndexOf('.')));
    clipNodes.set(to, new Set(keys.filter(inNew)));
    clipNodes.set(clip, new Set(keys.filter((k) => !inNew(k))));
  }
}

/** Unpowered (dim) copy of a template glow material, shared by every instance of the template */
export function unpoweredGlow(tpl, base) {
  let m = tpl.glowOff.get(base);
  if (!m) {
    m = base.clone();
    if (m.emissive) m.emissiveIntensity *= GLB_MODELS.unpoweredGlow;
    m.color.multiplyScalar(GLB_MODELS.unpoweredGlow);
    tpl.glowOff.set(base, m);
  }
  return m;
}

// ---------------------------------------------------------------- team paint

const TEAM_VERT = 'attribute float glbTeam;\nvarying float vGlbTeam;\n';
const TEAM_FRAG = 'uniform vec3 glbTeamColor;\nvarying float vGlbTeam;\n';
const TEAM_MIX = `
#ifdef USE_MAP
  vec3 glbDetail = sampledDiffuseColor.rgb;
#else
  vec3 glbDetail = vec3( 1.0 );
#endif
diffuseColor.rgb = mix( diffuseColor.rgb, glbTeamColor * glbDetail, clamp( vGlbTeam, 0.0, 1.0 ) );
`;

function attachTeamShader(material, color) {
  const uniforms = { glbTeamColor: { value: new THREE.Color(color) } };
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${TEAM_VERT}`)
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGlbTeam = glbTeam;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${TEAM_FRAG}`)
      .replace('#include <color_fragment>', `#include <color_fragment>\n${TEAM_MIX}`);
  };
  material.customProgramCacheKey = () => 'glbTeamPaint';
  material.userData.glbTeam = uniforms;
  return material;
}

const paintCache = new Map();   // key → { material, users }
const keyOfMaterial = new Map(); // material → key
const _hex = new THREE.Color();

/**
 * Team-coloured copy of a template paint material (shared by every instance with the same colour; `highlight` = the
 * hover variant with HIGHLIGHT.color emissive). Release with releasePaint. [MD1] `instanced` = a copy of its own for
 * InstancedMeshes: one material on plain and instanced meshes alike would switch its shader program twice per frame.
 */
export function acquirePaint(base, color, highlight = false, instanced = false) {
  const key = `${base.uuid}|${_hex.set(color).getHexString()}|${highlight ? 1 : 0}${instanced ? '|i' : ''}`;
  let e = paintCache.get(key);
  if (!e) {
    const material = attachTeamShader(base.clone(), color);
    if (highlight && material.emissive) {
      material.emissive.set(HIGHLIGHT.color);
      material.emissiveIntensity = GLB_MODELS.highlightEmissive;
    }
    e = { material, users: 0 };
    paintCache.set(key, e);
    keyOfMaterial.set(material, key);
  }
  e.users++;
  return e.material;
}

/** Releases a material from acquirePaint (disposed when no instance uses it) */
export function releasePaint(material) {
  const key = keyOfMaterial.get(material);
  const e = key ? paintCache.get(key) : null;
  if (!e || --e.users > 0) return;
  e.material.dispose();
  paintCache.delete(key);
  keyOfMaterial.delete(material);
}

/**
 * Private copy of a paint material for one instance (tracks scroll their own UV, cloaked units fade): own detail map
 * clone (shares the image source – no second upload). Dispose with disposePrivatePaint.
 */
export function createPrivatePaint(base, color, { transparent = false } = {}) {
  const material = attachTeamShader(base.clone(), color);
  if (material.map) material.map = material.map.clone();
  if (transparent) { material.transparent = true; material.depthWrite = false; }
  return material;
}

export function disposePrivatePaint(material) {
  if (!material) return;
  material.map?.dispose();
  material.dispose();
}

/** Recolours a team material made by createPrivatePaint (no allocation) */
export function setPaintTeam(material, color) {
  material.userData.glbTeam?.glbTeamColor.value.set(color);
}

/** Hover highlight of a private paint copy (tracks, cloak): HIGHLIGHT.color emissive on, the material's own emissive off */
export function setPrivateHighlight(material, on) {
  if (!material?.emissive) return;
  const u = material.userData;
  if (u.glbEmissive === undefined) { u.glbEmissive = material.emissive.getHex(); u.glbEmissiveIntensity = material.emissiveIntensity; }
  if (on) { material.emissive.set(HIGHLIGHT.color); material.emissiveIntensity = GLB_MODELS.highlightEmissive; }
  else { material.emissive.setHex(u.glbEmissive); material.emissiveIntensity = u.glbEmissiveIntensity; }
}
