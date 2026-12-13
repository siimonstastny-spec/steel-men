// STEEL MEN: Crew - the approved RTS unit GLBs of the campaign vehicles and aircraft (block C102): loading, template
// preparation, team paint and one animated instance. Visual only (the simulation never reads it).
// Ported from the RTS [glb-deploy] (../steel-mans/src/units/glb/GlbAssets.js, GlbModel.js, GlbUnitModel.js, GlbWreck.js -
// read only) and cut down to what Crew drives: no highlight, no power state, no build / repair / drill orders, the
// wreck inside the view (no separate ghost). Contract of the files: ../steel-mans/blender/units/CONTRACT.md.
//
//   const manifest = await loadUnitManifest(rootUrl);           // data/rts/glbModels.json (cached per root; [FN1] keyed by faction id)
//   const entry = unitGlbEntry(manifest, def.model, race);       // { file, fp, centre, height, race } | null
//   const assets = new UnitGlbAssets(rootUrl);                   // one per view: templates + paint materials
//   const tpl = await assets.template(entry);                    // prepared once per file (null = failed / disposed)
//   const m = new UnitGlbModel(tpl, assets, { teamColor, air }); parent.add(m.root);
//   per frame: m.setTurretYaw(rad); m.setMotion(speed m/s, dt); m.updateLod(distance); m.tick(dt);
//   events: m.fire(weaponIndex, missile); m.dropBomb(); m.hit(); m.playDestroy(); m.playBurn(); m.playCrash(); m.setWreck(on)
//   m.reset();  m.dispose();  assets.dispose();
//
// Template (once per file): every mesh is merged into one mesh per (anchor node, LOD level, material); the anchor is the
// nearest node that moves (animated by a clip, driven by code - turret, barrel, wheels, tracks... - or a socket). Node
// names, sockets and clips stay as exported. LOD levels are switched with mesh layers (layer 0 on / off), so hiding a LOD0
// mesh never hides the nodes under it. Team paint = mix(COLOR_0 x detail atlas, team colour x atlas, the `_TEAM` mask).
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { UNIT_GLB } from '../config.js';   // [C102] src/config/vehicles.js
import { effectDensity } from '../core/Graphics.js';
import { rekeyBySuffix } from '../core/FactionIds.js';   // [FN1] manifest keys = model file suffix letters

// ------------------------------------------------------------------------------------------------------------ manifest

const manifests = new Map();   // root URL -> Promise<manifest | null> (a small JSON, kept for the session)

/** The RTS unit manifest (data/rts/glbModels.json) once per root URL; null = missing (the views keep their boxes) */
export function loadUnitManifest(rootUrl) {
  let job = manifests.get(rootUrl);
  if (!job) {
    job = fetch(new URL(UNIT_GLB.manifest, rootUrl)).then((r) => (r.ok ? r.json() : null)).catch(() => null).then((m) => {
      if (!m) console.warn(`[unitGlb] ${UNIT_GLB.manifest} missing - vehicles / aircraft stay boxes`);
      // [FN1] the RTS manifest is keyed by the model file suffix (X, Y ...): re-keyed by faction id (earth, mars ...) here,
      // so the views look it up with the race of the simulation's body (def.modelRace)
      if (m?.units) for (const model of Object.keys(m.units)) m.units[model] = rekeyBySuffix(m.units[model]);
      for (const byRace of Object.values(m?.units ?? {})) for (const [race, e] of Object.entries(byRace)) e.race = race;
      return m;
    });
    manifests.set(rootUrl, job);
  }
  return job;
}

/**
 * Manifest entry of a unit: its race's GLB, else the first race listed (most units exist for one race only). null = no
 * GLB. The views pass the race the simulation's body was measured from (def.modelRace), so view and body agree.
 */
export function unitGlbEntry(manifest, model, race) {
  const byRace = manifest?.units?.[model];
  if (!byRace) return null;
  if (byRace[race]) return byRace[race];
  for (const k in byRace) return byRace[k];
  return null;
}

// ------------------------------------------------------------------------------------------------- template preparation

// Nodes driven by code (contract section 3): they keep their own mesh so the code can move them
const CODE_NODE = /^(turret|barrel|aa_gun|spinner|dish|mast|recoil(_\d+)?|wheel_.+|sprocket_.+|track_[LR]|door_.+|fan_.+)$/;
const LOD_LEVEL = /_LOD([12])$/;
const WHEEL_NODE = /^(wheel_|sprocket_)/;
const WRECK_CLIPS = ['destroy', 'explode', 'crash', 'burn'];
const _inv = new THREE.Matrix4();
const _m = new THREE.Matrix4();
const _size = new THREE.Vector3();

function roleOf(material, anchorName) {
  const n = material?.name ?? '';
  if (n.includes('_glow_')) return 'glow';
  if (n.includes('_emblem_')) return 'emblem';
  return anchorName.startsWith('track_') ? 'track' : 'paint';
}

// attribute names, item sizes and array types (mergeGeometries needs them equal: COLOR_0 may be vec3 or vec4)
function attrSignature(g) {
  return Object.keys(g.attributes).sort().map((n) => `${n}:${g.attributes[n].itemSize}:${g.attributes[n].array.constructor.name}`).join(',')
    + (g.index ? '|i' : '');
}

/** Template of one loaded GLB: merged meshes, nodes, sockets, clips by short name, wheel radii (RTS prepareTemplate) */
function prepareTemplate(gltf, entry) {
  const scene = gltf.scene;
  scene.updateMatrixWorld(true);
  const assoc = gltf.parser.associations;
  const animated = new Set();
  for (const clip of gltf.animations) for (const t of clip.tracks) animated.add(THREE.PropertyBinding.parseTrackName(t.name).nodeName);
  const isAnchor = (o) => o === scene || animated.has(o.name) || CODE_NODE.test(o.name) || o.userData?.socket;
  const meshes = [];
  scene.traverse((o) => { if (o.isMesh) meshes.push(o); });
  const groups = new Map();   // key -> { anchor, level, material, role, geos }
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
    if (!g) { g = { anchor, level, material, role: roleOf(material, anchor.name), geos: [] }; groups.set(key, g); }
    g.geos.push(geo);
  }
  // mesh nodes become plain nodes (same name, transform, children); the merged meshes are added below
  const replaced = new Map();
  for (const mesh of meshes) {
    const parent = mesh.parent;
    if (assoc.get(mesh)?.nodes === undefined) { parent.remove(mesh); continue; }
    if (LOD_LEVEL.test(mesh.name) && mesh.children.length === 0) { parent.remove(mesh); continue; }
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
  const wheelRadius = new Map();
  let paint = null;
  const lodCount = [0, 0, 0];
  for (const g of groups.values()) {
    const anchor = replaced.get(g.anchor) ?? g.anchor;
    const joined = g.geos.length === 1 ? g.geos[0] : mergeGeometries(g.geos, false);
    if (joined && g.geos.length > 1) for (const geo of g.geos) geo.dispose();
    for (const merged of joined ? [joined] : g.geos) {   // attributes that do not merge stay separate meshes
      const team = merged.getAttribute('_team');
      if (team) { merged.setAttribute('glbTeam', team); merged.deleteAttribute('_team'); }
      merged.computeBoundingBox();
      merged.computeBoundingSphere();
      const mesh = new THREE.Mesh(merged, g.material);
      mesh.name = `${anchor.name}__${g.role}${g.level}`;
      mesh.userData = { glbLod: g.level, glbRole: g.role };
      if (g.level > 0) mesh.layers.disableAll();   // LOD0 drawn until the instance picks its level
      anchor.add(mesh);
      lodCount[g.level]++;
      if (g.role === 'paint' || g.role === 'track') paint ??= g.material;
      if (g.level === 0 && g.role !== 'glow' && WHEEL_NODE.test(anchor.name)) {
        merged.boundingBox.getSize(_size);
        wheelRadius.set(anchor.name, Math.max(UNIT_GLB.wheelRadiusMin, Math.max(_size.y, _size.z) / 2));
      }
    }
  }
  for (const mesh of meshes) mesh.geometry.dispose();   // the sources of the merged copies (never uploaded)
  // clips by short name ('GunTankX__fire' -> 'fire'); tracks of nodes that no longer exist are dropped
  const names = new Set();
  scene.traverse((o) => names.add(o.name));
  const clips = new Map();
  const clipNodes = new Map();   // short name -> Set('node.property')
  for (const clip of gltf.animations) {
    clip.tracks = clip.tracks.filter((t) => names.has(THREE.PropertyBinding.parseTrackName(t.name).nodeName));
    const short = clip.name.includes('__') ? clip.name.slice(clip.name.lastIndexOf('__') + 2) : clip.name;
    clips.set(short, clip);
    clipNodes.set(short, new Set(clip.tracks.map((t) => { const p = THREE.PropertyBinding.parseTrackName(t.name); return `${p.nodeName}.${p.propertyName}`; })));
  }
  scene.updateMatrixWorld(true);
  return { file: entry.file, scene, clips, clipNodes, wheelRadius, paint, lodCount, users: 0 };
}

/** Frees a template or a raw glTF scene: geometries, materials and their textures */
function disposeObject(root) {
  const mats = new Set();
  root.traverse((o) => {
    if (!o.isMesh) return;
    o.geometry?.dispose();
    for (const mt of Array.isArray(o.material) ? o.material : [o.material]) if (mt) mats.add(mt);
  });
  for (const mt of mats) {
    for (const k of Object.keys(mt)) if (mt[k]?.isTexture) mt[k].dispose();
    mt.dispose();
  }
}

// ------------------------------------------------------------------------------------------------------------ team paint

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

/** Team shader on a material copy (one program for every team colour: the colour is a uniform) */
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
  material.customProgramCacheKey = () => 'crewGlbTeamPaint';
  material.userData.glbTeam = uniforms;
  return material;
}

const _hex = new THREE.Color();

/**
 * The GLB assets of one view: templates (one per file), shared team paint copies (per base material and colour, counted),
 * dark wreck copies (per base material). dispose() frees all of it, also a file that finishes loading afterwards.
 */
export class UnitGlbAssets {
  constructor(rootUrl) {
    this.rootUrl = rootUrl;
    this.loader = new GLTFLoader();
    this.templates = new Map();   // file -> Promise<template | null>
    this.ready = new Set();       // prepared templates (freed by dispose)
    this.paints = new Map();      // key -> { material, users }
    this.paintKey = new Map();    // material -> key
    this.wrecks = new Map();      // base material -> dark copy
    this.disposed = false;
  }

  /** Prepared template of a manifest entry (shared promise; null = failed, logged, or disposed meanwhile) */
  template(entry) {
    let job = this.templates.get(entry.file);
    if (!job) {
      const url = new URL(`${UNIT_GLB.dir}${entry.file}`, this.rootUrl).href;
      job = this.loader.loadAsync(url).then((gltf) => {
        if (this.disposed) { disposeObject(gltf.scene); return null; }   // [C95 / C97 review] arrived after dispose()
        const tpl = prepareTemplate(gltf, entry);
        this.ready.add(tpl);
        return tpl;
      }, (err) => {
        console.warn(`[unitGlb] ${url}: ${err?.message ?? err}`);
        return null;
      });
      this.templates.set(entry.file, job);
    }
    return job;
  }

  /** Team-coloured copy of a paint material, shared by every instance with the same colour; release with releasePaint */
  acquirePaint(base, color) {
    const key = `${base.uuid}|${_hex.set(color).getHexString()}`;
    let e = this.paints.get(key);
    if (!e) {
      e = { material: attachTeamShader(base.clone(), color), users: 0 };
      this.paints.set(key, e);
      this.paintKey.set(e.material, key);
    }
    e.users++;
    return e.material;
  }

  releasePaint(material) {
    const key = this.paintKey.get(material);
    const e = key ? this.paints.get(key) : null;
    if (!e || --e.users > 0) return;
    e.material.dispose();
    this.paints.delete(key);
    this.paintKey.delete(material);
  }

  /** Private team copy (a track scrolls its own UV; a cloaked unit fades): own map clone, same image (no re-upload) */
  privatePaint(base, color, transparent = false) {
    const material = attachTeamShader(base.clone(), color);
    if (material.map) material.map = material.map.clone();
    if (transparent) { material.transparent = true; material.depthWrite = false; }
    return material;
  }

  /**
   * Dark wreck copy of a base paint material (vertex colours x UNIT_GLB.wreckTint, the team areas in the tint), shared.
   * The team shader keeps the program of the live paint: a death compiles nothing (no frame stall).
   */
  wreckPaint(base) {
    let m = this.wrecks.get(base);
    if (!m) {
      m = attachTeamShader(base.clone(), UNIT_GLB.wreckTint);
      m.color.multiply(_hex.set(UNIT_GLB.wreckTint));
      if (m.emissive) m.emissive.setScalar(0);
      this.wrecks.set(base, m);
    }
    return m;
  }

  dispose() {
    this.disposed = true;
    for (const tpl of this.ready) disposeObject(tpl.scene);
    this.ready.clear();
    this.templates.clear();
    for (const e of this.paints.values()) e.material.dispose();
    this.paints.clear();
    this.paintKey.clear();
    for (const m of this.wrecks.values()) m.dispose();
    this.wrecks.clear();
  }
}

// -------------------------------------------------------------------------------------------------------------- instance

const _q = new THREE.Quaternion();
const _xAxis = new THREE.Vector3(1, 0, 0);
const _yAxis = new THREE.Vector3(0, 1, 0);
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

// Fire clip candidates (first existing wins); constant arrays - no allocation per shot
const FIRE_MAIN = ['fire', 'fire_ground', 'fire_air', 'fire_missile'];
const FIRE_SECOND = ['fire_2', 'fire_aa', 'fire_air', 'fire'];
const FIRE_MISSILE = ['fire_missile', 'fire', 'fire_2', 'fire_air'];
const FIRE_LISTS = [FIRE_MAIN, FIRE_SECOND];

/**
 * One animated GLB unit (a clone of a template): root (THREE.Group, add it to the scene), AnimationMixer, team paint,
 * LOD, wheels / tracks, turret yaw, fire / bomb bay / hit / deploy clips, wreck clips. Visual only.
 */
export class UnitGlbModel {
  /** @param {object} tpl template  @param {UnitGlbAssets} assets  @param {{ teamColor: number, air?: boolean }} o */
  constructor(tpl, assets, { teamColor, air = false }) {
    this.tpl = tpl;
    tpl.users++;
    this.assets = assets;
    this.air = air;
    this.teamColor = teamColor;
    this.root = tpl.scene.clone(true);
    this.root.name = `glb:${tpl.file}`;
    this.nodes = new Map();       // name -> node (code nodes, sockets, glows)
    this.sockets = new Map();     // socket name -> node
    this.lodMeshes = [[], [], []];
    this.glowMeshes = [];
    this.shadowMeshes = [];       // paint / emblem of LOD0 / LOD1 (they may cast shadows)
    const paintMeshes = [];
    this.root.traverse((o) => {
      if (o.isMesh) {
        const lvl = o.userData.glbLod ?? 0;
        const role = o.userData.glbRole;
        this.lodMeshes[lvl].push(o);
        if (role === 'glow') this.glowMeshes.push(o);
        else { if (lvl < 2) this.shadowMeshes.push(o); if (role !== 'emblem') paintMeshes.push(o); }
        o.castShadow = false;
        o.receiveShadow = role !== 'glow';
        return;
      }
      if (o.name) this.nodes.set(o.name, o);
      if (o.userData?.socket) this.sockets.set(o.name, o);
    });
    // one set per template paint material: shared team copy; a track gets a private copy (own UV scroll)
    this.paintSets = [];
    for (const m of paintMeshes) {
      const track = m.userData.glbRole === 'track';
      let set = this.paintSets.find((s) => s.base === m.material && s.track === track);
      if (!set) {
        set = { base: m.material, track, material: track ? assets.privatePaint(m.material, teamColor) : assets.acquirePaint(m.material, teamColor),
          cloak: null, meshes: [] };
        this.paintSets.push(set);
      }
      set.meshes.push(m);
      m.material = set.material;
    }
    this.trackMaterials = this.paintSets.filter((s) => s.track).map((s) => s.material);
    this.wreck = false;
    this.falling = false;         // 'burn' playing (playCrash follows it without a reset)
    this.cloak = 0;
    this.lodLevel = 0;
    this.animAcc = 0;
    this.mixer = new THREE.AnimationMixer(this.root);
    this.finished = [];   // finished one-shots that do not hold: stopped after the mixer step (rest pose once)
    this.onFinished = (e) => { if (!e.action.clampWhenFinished) this.finished.push(e.action); };
    this.mixer.addEventListener('finished', this.onFinished);
    this.actions = new Map();     // clip short name -> AnimationAction | null
    this.loop = null;
    this.time = 0;
    this.exclusiveUntil = 0;      // a one-shot owns the nodes it shares with the base loop until then (bomb bay)
    this.turretNode = this.nodes.get('turret') ?? null;
    this.turretRest = this.turretNode ? this.turretNode.quaternion.clone() : null;
    this.turretYaw = 0;
    this.aimClips = this.#clipsTouching('turret');   // clips that animate the turret: the code yaw is composed after them
    this.speed = 0;
    this.standTime = 0;
    this.deployed = 0;
    this.deployAction = null;
    this.wheels = [];
    for (const [name, radius] of tpl.wheelRadius) {
      const node = this.nodes.get(name);
      if (node) this.wheels.push({ node, radius, rest: node.quaternion.clone(), angle: 0 });
    }
    const tile = tpl.paint?.userData?.detailTile;
    this.trackUvPerUnit = 1 / (tile > 0 ? tile : UNIT_GLB.defaultDetailTile);   // per GLB unit
    this.fireClips = [null, null, null];   // weapon slot (0, 1, missile) -> clip name ('' = none), on first shot
    this.sequence = Array.from({ length: UNIT_GLB.sequenceSlots }, () => ({ name: '', at: 0, hold: false }));
    this.sequenceCount = 0;
    this.sequenceTime = 0;
    this.disposed = false;
    this.playLoop(this.#baseLoop());
  }

  hasClip(name) { return this.tpl.clips.has(name); }

  #clipsTouching(node) {
    const out = [];
    const key = `${node}.quaternion`;
    for (const [name, nodes] of this.tpl.clipNodes) if (nodes.has(key) && !WRECK_CLIPS.includes(name)) out.push(name);
    return out;
  }

  /** AnimationAction of a clip (cached), or null */
  action(name) {
    let a = this.actions.get(name);
    if (a === undefined) {
      const clip = this.tpl.clips.get(name);
      a = clip ? this.mixer.clipAction(clip) : null;
      this.actions.set(name, a);
    }
    return a;
  }

  /** Cross-fades the looping base clip (no-op when playing or missing) */
  playLoop(name) {
    const a = this.action(name);
    if (!a || a === this.loop) return;
    a.reset();
    a.setLoop(THREE.LoopRepeat, Infinity);
    a.enabled = true;
    a.setEffectiveWeight(1);
    a.play();
    if (this.loop) this.loop.crossFadeTo(a, UNIT_GLB.fade, false);
    this.loop = a;
  }

  /** Plays a clip once (hold = keep its last frame); returns its duration (0 = missing) */
  playOnce(name, hold = false) {
    const a = this.action(name);
    if (!a) return 0;
    a.reset();
    a.setLoop(THREE.LoopOnce, 1);
    a.clampWhenFinished = hold;
    a.enabled = true;
    a.setEffectiveWeight(1);
    a.play();
    return a.getClip().duration;
  }

  stopClip(name) { this.actions.get(name)?.stop(); }

  /** First socket of the list the GLB has, or null */
  socketOf(names) {
    for (let i = 0; i < names.length; i++) { const s = this.sockets.get(names[i]); if (s) return s; }
    return null;
  }

  /**
   * World position of the muzzle of weapon k (UNIT_GLB.weaponSockets) into out; false = no such socket. Call after the
   * root's matrices are current (the view's update ran this frame).
   */
  muzzleWorld(k, out) {
    const list = UNIT_GLB.weaponSockets[k > 0 ? 1 : 0];
    const s = this.socketOf(list);
    if (!s) return false;
    s.updateWorldMatrix(true, false);
    out.setFromMatrixPosition(s.matrixWorld);
    return true;
  }

  // ---------------------------------------------------------------------------------------------- driven by the view

  /** Turret yaw relative to the hull (rad, the simulation's turretYaw - yaw) */
  setTurretYaw(yaw) {
    this.turretYaw = yaw;
    if (this.turretNode) this.turretNode.quaternion.copy(this.turretRest).premultiply(_q.setFromAxisAngle(_yAxis, yaw));
  }

  /** Ground speed (m/s along the path, GLB units via the root scale) and the frame time: wheels, tracks, deploy */
  setMotion(speedGlb, dt) {
    this.speed = speedGlb;
    if (speedGlb > UNIT_GLB.moveEpsilon) this.standTime = 0; else this.standTime += dt;
    if (!this.hasClip('deploy') || this.wreck) return;
    const want = this.standTime >= UNIT_GLB.deployDelay ? 1 : 0;
    const step = dt / UNIT_GLB.deploySeconds;
    const d = want > this.deployed ? Math.min(want, this.deployed + step) : Math.max(want, this.deployed - step);
    this.#setDeployed(d);
  }

  /** Flash / recoil clip of a weapon (k = the simulation's weapon index, missile = a missile salvo) */
  fire(k, missile = false) {
    if (this.wreck) return;
    const slot = missile ? 2 : k > 0 ? 1 : 0;
    let clip = this.fireClips[slot];
    if (clip === null) {
      const list = missile ? FIRE_MISSILE : FIRE_LISTS[slot];
      clip = list.find((n) => this.hasClip(n)) ?? '';
      this.fireClips[slot] = clip;
    }
    if (!clip) return;
    const len = this.playOnce(clip);
    if (clip === 'fire' && this.hasClip('reload')) this.#queue('reload', len, false);
  }

  /** A bomb released: bay_open -> bomb_drop -> bay_close (once per run: ignored while the bay sequence plays) */
  dropBomb() {
    if (this.wreck || this.time < this.exclusiveUntil || !this.hasClip('bomb_drop')) return;
    const open = this.playOnce('bay_open', true);
    const drop = this.tpl.clips.get('bomb_drop').duration;
    this.#queue('bomb_drop', open, true);
    this.#queue('bay_close', open + drop, false);
    this.exclusiveUntil = this.time + open + drop + (this.tpl.clips.get('bay_close')?.duration ?? 0);
  }

  /** Short shake when hit */
  hit() { if (!this.wreck) this.playOnce('hit'); }

  /** Cloak look 0..1 (prepared for K9, not called yet): paint fades to UNIT_GLB.cloakOpacity, glow hides past half */
  setCloaked(v) {
    const c = clamp01(v);
    if (c === this.cloak) return;
    const was = this.cloak;
    this.cloak = c;
    const opacity = 1 - c * (1 - UNIT_GLB.cloakOpacity);
    for (const s of this.paintSets) {
      if (c > 0 && !s.cloak) {
        s.cloak = this.assets.privatePaint(s.base, this.teamColor, true);
        for (const m of s.meshes) m.material = s.cloak;
      } else if (c === 0 && s.cloak) {
        s.cloak.map?.dispose();
        s.cloak.dispose();
        s.cloak = null;
        for (const m of s.meshes) m.material = this.wreck ? this.assets.wreckPaint(s.base) : s.material;
      }
      if (s.cloak) s.cloak.opacity = opacity;
    }
    for (const m of this.glowMeshes) m.visible = c < 0.5 && !this.wreck;
    if (was === 0 && c > 0) this.playOnce('cloak_in', true);
    else if (was > 0 && c === 0) { this.stopClip('cloak_in'); this.playOnce('cloak_out'); }
  }

  /** Shadow casting of the paint meshes (LOD2 and glow never) */
  setCastShadow(on) { for (let i = 0; i < this.shadowMeshes.length; i++) this.shadowMeshes[i].castShadow = on; }

  /** LOD level from the camera distance (m) and the graphics' effect density (UNIT_GLB.lod, hysteresis) */
  updateLod(distance) {
    const cfg = UNIT_GLB.lod[effectDensity()] ?? UNIT_GLB.lod.full;
    const h = UNIT_GLB.lodHysteresis;
    const near = this.lodLevel > 0 ? cfg.near * h : cfg.near;
    const far = this.lodLevel > 1 ? cfg.far * h : cfg.far;
    this.setLod(distance < near ? 0 : distance < far ? 1 : 2);
  }

  /** Shows one LOD level (the nearest existing one below it); layers hide a mesh without hiding the nodes under it */
  setLod(level) {
    let l = level;
    while (l > 0 && this.lodMeshes[l].length === 0) l--;
    if (l === this.lodLevel) return;
    for (const m of this.lodMeshes[this.lodLevel]) m.layers.disableAll();
    for (const m of this.lodMeshes[l]) m.layers.enable(0);
    this.lodLevel = l;
  }

  /** Every LOD level drawn (on) or only the current one (off): renderer.compile sees all of their programs */
  showAllLods(on) {
    for (let l = 0; l < 3; l++) {
      if (l === this.lodLevel) continue;
      for (const m of this.lodMeshes[l]) { if (on) m.layers.enable(0); else m.layers.disableAll(); }
    }
  }

  /** Per frame (only while shown): wheels / tracks by the distance driven, base loop, queued one-shots, mixer (by LOD rate) */
  tick(dt) {
    if (this.disposed) return;
    if (!this.wreck) {
      const dist = this.speed * dt;
      if (dist !== 0) {
        for (let i = 0; i < this.wheels.length; i++) {
          const w = this.wheels[i];
          w.angle += dist / w.radius;
          w.node.quaternion.copy(w.rest).multiply(_q.setFromAxisAngle(_xAxis, w.angle));
        }
        const dv = UNIT_GLB.trackUvSign * dist * this.trackUvPerUnit;
        for (let i = 0; i < this.trackMaterials.length; i++) { const map = this.trackMaterials[i].map; if (map) map.offset.y += dv; }
      }
      if (!this.deployAction) this.playLoop(this.#baseLoop());
      this.#runSequence(dt);
    }
    const hz = (UNIT_GLB.animHz[effectDensity()] ?? UNIT_GLB.animHz.full)[this.lodLevel];
    this.animAcc += dt;
    if (hz > 0 && this.animAcc < 1 / hz) return;
    const step = this.animAcc;
    this.animAcc = 0;
    this.time += step;
    if (this.loop) this.loop.weight = this.time < this.exclusiveUntil || this.deployAction ? 0 : 1;
    this.mixer.update(step);
    // a clip that animates the turret must not drop the aim: the code yaw is composed onto it
    if (this.turretNode && this.aimClips.length && this.#running(this.aimClips)) this.turretNode.quaternion.premultiply(_q.setFromAxisAngle(_yAxis, this.turretYaw));
    while (this.finished.length) this.finished.pop().stop();
  }

  // ---------------------------------------------------------------------------------------------------------- wreck

  /** Ground unit destroyed: 'destroy' held at its end (= the wreck pose); returns its duration */
  playDestroy() {
    this.#resetForWreck();
    return this.playOnce(this.hasClip('destroy') ? 'destroy' : 'crash', true);
  }

  /** Shot-down aircraft falling: the 'burn' loop until the impact */
  playBurn() {
    this.#resetForWreck();
    this.falling = true;
    this.action('burn')?.reset().setLoop(THREE.LoopRepeat, Infinity).play();
  }

  /** Impact of a falling aircraft: 'crash' once, held (straight from flight too: the flight clips stop first) */
  playCrash() {
    if (!this.falling) this.#resetForWreck();
    this.falling = false;
    this.stopClip('burn');
    return this.playOnce('crash', true);
  }

  /** Wreck look on / off: dark paint (vertex colours kept), glow off */
  setWreck(on) {
    if (this.wreck === on) return;
    this.wreck = on;
    for (const s of this.paintSets) {
      const mat = on ? this.assets.wreckPaint(s.base) : (s.cloak ?? s.material);
      for (const m of s.meshes) m.material = mat;
    }
    for (const m of this.glowMeshes) m.visible = !on && this.cloak < 0.5;
  }

  /** New round: rest pose (stopping every action restores the nodes), whole, base loop */
  reset() {
    this.mixer.stopAllAction();
    this.loop = null;
    this.falling = false;
    this.sequenceCount = 0;
    this.sequenceTime = 0;
    this.exclusiveUntil = 0;
    this.deployAction = null;
    this.deployed = 0;
    this.standTime = 0;
    this.finished.length = 0;
    this.setWreck(false);
    this.setCloaked(0);
    for (const w of this.wheels) { w.angle = 0; w.node.quaternion.copy(w.rest); }
    this.setTurretYaw(0);
    this.playLoop(this.#baseLoop());
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.mixer.stopAllAction();
    this.mixer.removeEventListener('finished', this.onFinished);
    this.mixer.uncacheRoot(this.root);
    this.tpl.users--;
    this.root.removeFromParent();
    for (const s of this.paintSets) {
      if (s.track) { s.material.map?.dispose(); s.material.dispose(); } else this.assets.releasePaint(s.material);
      if (s.cloak) { s.cloak.map?.dispose(); s.cloak.dispose(); }
    }
    this.paintSets.length = 0;
    this.trackMaterials.length = 0;
    this.actions.clear();
    this.nodes.clear();
    this.sockets.clear();
  }

  // ------------------------------------------------------------------------------------------------------- internal

  #running(list) {
    for (let i = 0; i < list.length; i++) if (this.actions.get(list[i])?.isRunning()) return true;
    return false;
  }

  #baseLoop() {
    if (this.air) return this.hasClip('fly') ? 'fly' : 'idle';
    if (this.speed > UNIT_GLB.moveEpsilon && this.hasClip('move')) return 'move';
    return this.hasClip('hover') ? 'hover' : 'idle';
  }

  // the 'deploy' clip scrubbed by d 0..1 (paused action), the 'scan' loop once fully deployed
  #setDeployed(d) {
    if (d === this.deployed) return;
    this.deployed = d;
    const a = this.action('deploy');
    if (d > 0) {
      if (!this.deployAction) {
        a.reset();
        a.setLoop(THREE.LoopOnce, 1);
        a.clampWhenFinished = true;
        a.play();
        a.paused = true;
        this.deployAction = a;
      }
      a.time = d * a.getClip().duration;
    } else if (this.deployAction) {
      a.stop();
      this.deployAction = null;
    }
    if (d >= 1 && this.hasClip('scan')) { const s = this.action('scan'); if (!s.isRunning()) s.reset().setLoop(THREE.LoopRepeat, Infinity).play(); }
    else if (d < 1) this.stopClip('scan');
  }

  #resetForWreck() {
    this.mixer.stopAllAction();
    this.loop = null;
    this.sequenceCount = 0;
    this.deployAction = null;
    this.deployed = 0;
    this.exclusiveUntil = 0;
    this.finished.length = 0;
    this.animAcc = 0;
  }

  // queued one-shots in fixed slots sorted by time (no object per shot); a full buffer drops the request
  #queue(name, at, hold) {
    const q = this.sequence;
    if (this.sequenceCount >= q.length) return;
    const time = this.sequenceTime + at;
    let i = this.sequenceCount++;
    const slot = q[i];
    while (i > 0 && q[i - 1].at > time) { q[i] = q[i - 1]; i--; }
    q[i] = slot;
    slot.name = name; slot.at = time; slot.hold = hold;
  }

  #runSequence(dt) {
    if (!this.sequenceCount) { this.sequenceTime = 0; return; }
    this.sequenceTime += dt;
    const q = this.sequence;
    while (this.sequenceCount && q[0].at <= this.sequenceTime) {
      const s = q[0];
      for (let i = 1; i < this.sequenceCount; i++) q[i - 1] = q[i];
      q[--this.sequenceCount] = s;
      if (s.name === 'bay_close') { this.stopClip('bay_open'); this.stopClip('bomb_drop'); }
      this.playOnce(s.name, s.hold);
    }
  }
}
