// STEEL MEN: Crew - structures of the Defense mode (block C76; simulation C74 src/sim/structures.js). Reads
// sim.structures (pool, the same on a network client's mirror) and draws, never writes:
//   - every structure type as batches (InstancedMesh per type x construction stage x turret head x material): the RTS model
//     of DEFENSE_BUILD_VIEW.models (LOD0 or coarser by the effect density, merged per material, fitted into the data box
//     w x h x d, team paint of the defenders through the model's vertex mask _TEAM) or, until the coordinator copied the
//     models (and when a load fails), placeholder blocks built from the data box
//   - under construction: the model's stages appear with the progress (a placeholder rises out of the ground) inside a
//     translucent box of the full footprint (one batch)
//   - turret heads turn to the simulation's aimYaw (smoothed between ticks), gun shots = tracer + muzzle flash (one batch
//     each, short pools), laser beams = one box per beam (one batch), sparks where they hit (EffectsView)
//   - damage: darker with lost HP, a flash on a hit (instance colour), smoke below smokeBelow, sparks on hits; destroyed =
//     explosion (EffectsView), finished = a burst of sparks
// Counts of particles follow the effect density (EffectsView scales them; the smoke rate the GRAPHICS.defense tier).
// No allocation per frame (scratch objects of the module, preallocated pools).

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { DEFENSE_BUILD_VIEW, GRAPHICS, MECH_VIEW, MODEL_ROOT_URL } from '../config.js';
import { getRenderSettings } from '../core/Graphics.js';
import { EV } from '../sim/events.js';
import { STRUCTURE_KIND } from '../sim/defenseWorld.js';
import { clamp, lerpAngle } from '../sim/math.js';

const QUARTER = Math.PI / 2;
const PAINT = 0, TEAM_PAINT = 1, GLOW = 2;   // placeholder material keys

// team mask shader (as the RTS GlbAssets attachTeamShader): attribute structTeam 0..1 mixes the paint to the team colour
const TEAM_VERT = 'attribute float structTeam;\nvarying float vStructTeam;\n';
const TEAM_FRAG = 'uniform vec3 structTeamColor;\nvarying float vStructTeam;\n';
const TEAM_MIX = `
#ifdef USE_MAP
  vec3 structDetail = sampledDiffuseColor.rgb;
#else
  vec3 structDetail = vec3( 1.0 );
#endif
  vec3 structTeamC = structTeamColor * structDetail;
#ifdef USE_COLOR
  structTeamC *= vColor.rgb;
#endif
  diffuseColor.rgb = mix( diffuseColor.rgb, structTeamC, clamp( vStructTeam, 0.0, 1.0 ) );
`;

function attachTeamShader(material, color) {
  const uniforms = { structTeamColor: { value: new THREE.Color(color) } };
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${TEAM_VERT}`)
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvStructTeam = structTeam;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${TEAM_FRAG}`)
      .replace('#include <color_fragment>', `#include <color_fragment>\n${TEAM_MIX}`);
  };
  material.customProgramCacheKey = () => 'crewStructTeam';
  return material;
}

// scratch
const _m = new THREE.Matrix4();
const _b = new THREE.Matrix4();
const _t = new THREE.Matrix4();
const _r = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _d = new THREE.Vector3();
const _c = new THREE.Color();
const _inv = new THREE.Matrix4();
const Y_AXIS = new THREE.Vector3(0, 1, 0);
const Z_AXIS = new THREE.Vector3(0, 0, 1);

export class StructuresView {
  /**
   * @param {THREE.Scene} scene
   * @param {object} sim   ArenaSim with sim.structures (C74; null = nothing is drawn, the view is inert)
   * @param {{ cfg?: object, effects?: object, rng?: object }} [opts]  cfg = DEFENSE_BUILD_VIEW, effects = EffectsView
   */
  constructor(scene, sim, { cfg = DEFENSE_BUILD_VIEW, effects = null, rng = null } = {}) {
    this.scene = scene;
    this.sim = sim;
    this.cfg = cfg;
    this.effects = effects;
    this.rng = rng;
    this.disposed = false;
    const build = sim.world.defense?.build ?? null;
    this.types = build ? build.types : [];
    const st = sim.structures;
    const cap = st ? st.list.length : 0;
    this.teamColor = new THREE.Color(MECH_VIEW.modelTeamColors?.[sim.player?.team ?? 0] ?? cfg.teamPaint);
    this.scorchColor = new THREE.Color(cfg.scorchColor);
    this.flashColor = new THREE.Color(cfg.flashColor);
    this.root = new THREE.Group();
    this.root.name = 'structures';
    scene.add(this.root);
    // per type: the batches of its template (placeholder now, the model once loaded)
    this.batches = this.types.map(() => null);
    this.typeCap = this.types.map((T) => Math.max(1, (build.groups[T.group]?.max ?? 1) * sim.mechs.length));
    this.ownGeos = [];        // geometries this view made (placeholders, merged model parts)
    this.ownMats = [];        // materials this view made
    this.textures = new Set();   // textures of the loaded models
    this.placeholderMats = this.makePlaceholderMats();
    for (let i = 0; i < this.types.length; i++) this.setTemplate(i, this.placeholderTemplate(this.types[i]));
    // per slot (view state)
    this.yaw = new Float32Array(cap);         // shown head yaw
    this.seenId = new Int32Array(cap);        // structure id the slot state belongs to (0 = none)
    this.flash = new Float32Array(cap);       // s of the hit flash left
    this.smokeAcc = new Float32Array(cap);
    this.buildGhost(cap);
    this.buildShots(cap);
    if (st && this.types.length) this.loadModels();
  }

  // ------------------------------------------------------------------------------------------------ templates

  makePlaceholderMats() {
    const pc = this.cfg.placeholder;
    const paint = new THREE.MeshLambertMaterial({ color: pc.color });
    const team = new THREE.MeshLambertMaterial({ color: this.teamColor });
    const glow = new THREE.MeshBasicMaterial({ color: pc.glowColor });
    const laser = new THREE.MeshBasicMaterial({ color: pc.laserGlowColor });
    this.ownMats.push(paint, team, glow, laser);
    return { [PAINT]: paint, [TEAM_PAINT]: team, [GLOW]: glow, laser };
  }

  /** Placeholder blocks from the data box (structure frame: centre on the ground, -Z = front) */
  placeholderTemplate(T) {
    const pc = this.cfg.placeholder;
    const mats = this.placeholderMats;
    const box = (w, h, d, x, y, z) => {
      const g = new THREE.BoxGeometry(w, h, d).translate(x, y, z);
      this.ownGeos.push(g);
      return g;
    };
    const parts = [];
    if (T.kind === STRUCTURE_KIND.WALL) {
      parts.push({ geo: box(T.w, T.h, T.d, 0, T.h / 2, 0), mat: mats[PAINT], stage: 0, turret: false });
      const sh = T.h * pc.wallStripH;
      parts.push({ geo: box(T.w * 1.002, sh, T.d * 1.04, 0, T.h - sh * 1.5, 0), mat: mats[TEAM_PAINT], stage: 0, turret: false });
    } else {
      const bh = T.h * pc.turretBaseH, hh = T.h * pc.headH;
      const hw = Math.min(T.w, T.d) * pc.headW;
      const bw = Math.min(T.w, T.d) * pc.barrelW;
      const bl = T.d * (T.beam ? pc.laserBarrelL : pc.barrelL);
      const hy = bh + hh / 2;
      parts.push({ geo: box(T.w, bh, T.d, 0, bh / 2, 0), mat: mats[PAINT], stage: 0, turret: false });
      parts.push({ geo: box(hw, hh, hw, 0, hy, 0), mat: mats[TEAM_PAINT], stage: 0, turret: true });
      parts.push({ geo: box(bw, bw, bl, 0, hy, -hw / 2 - bl / 2), mat: T.beam ? mats.laser : mats[GLOW], stage: 0, turret: true });
    }
    return { parts, stages: 1, pivotX: 0, pivotZ: 0, model: false };
  }

  /** Replaces type i's batches with template tpl */
  setTemplate(i, tpl) {
    const old = this.batches[i];
    if (old) for (const b of old.meshes) { this.root.remove(b); b.dispose(); }
    const cap = this.typeCap[i];
    const meshes = [];
    for (const part of tpl.parts) {
      const mesh = new THREE.InstancedMesh(part.geo, part.mat, cap);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.setColorAt(0, _c.setRGB(1, 1, 1));
      mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
      mesh.count = 0;
      mesh.frustumCulled = false;   // instances spread over the map (bounding sphere of instance 0 only)
      mesh.userData.part = part;
      this.root.add(mesh);
      meshes.push(mesh);
    }
    this.batches[i] = { tpl, meshes };
  }

  /** Loads the RTS models (one file per kind); each one that loads replaces its placeholder */
  async loadModels() {
    const files = this.cfg.models;
    const loader = new GLTFLoader();
    for (let i = 0; i < this.types.length; i++) {
      const T = this.types[i];
      const file = T.kind === STRUCTURE_KIND.WALL ? files.wall : T.beam ? files.turretLaser : files.turretGun;
      if (!file) continue;
      let gltf;
      try {
        gltf = await loader.loadAsync(new URL(files.dir + file, MODEL_ROOT_URL).href);
      } catch (err) {
        console.info(`[structures] ${file} not loaded, placeholder blocks stay`, err?.message ?? err);
        continue;
      }
      if (this.disposed) { this.freeGltf(gltf); return; }
      try {
        this.setTemplate(i, this.modelTemplate(gltf, T));
      } catch (err) {
        console.warn(`[structures] ${file}: model not usable, placeholder blocks stay`, err);
      }
      this.freeGltf(gltf);
    }
  }

  /** Frees the source geometries of a loaded glTF (the merged copies stay; materials / textures are reused) */
  freeGltf(gltf) {
    gltf.scene.traverse((o) => { if (o.isMesh) o.geometry.dispose(); });
  }

  /**
   * Template of an RTS building GLB: the meshes of the wanted LOD (not skipped nodes), grouped by stage x turret head x
   * material and merged, fitted into the data box (walls: each axis; turrets: x / z uniform by the base, y by the height).
   */
  modelTemplate(gltf, T) {
    const cfg = this.cfg;
    const scene = gltf.scene.children.length ? gltf.scene : (gltf.scenes.find((s) => s.children.length) ?? gltf.scene);
    scene.updateMatrixWorld(true);
    const assoc = gltf.parser.associations;
    const nodeOf = (o) => (assoc.get(o)?.nodes !== undefined ? o : o.parent);
    const skipped = (o) => {
      for (let n = o; n && n !== scene; n = n.parent) if (cfg.modelSkip.test(n.name)) return true;
      return false;
    };
    const want = cfg.lodByDensity[getRenderSettings().effectDensity] ?? 0;
    // LOD level of every mesh and the levels each base node has
    const meshes = [];
    const levels = new Map();   // base node -> Set(level)
    scene.traverse((o) => {
      if (!o.isMesh || skipped(o)) return;
      const node = nodeOf(o);
      const lod = cfg.lodPattern.exec(node.name);
      const level = lod ? Number(lod[1]) : 0;
      const base = level ? node.parent : node;
      if (!levels.has(base)) levels.set(base, new Set());
      levels.get(base).add(level);
      meshes.push({ o, base, level });
    });
    const chosen = new Map();
    for (const [base, set] of levels) {
      let best = 0;
      for (const l of set) if (l <= want && l > best) best = l;
      chosen.set(base, best);
    }
    _inv.copy(scene.matrixWorld).invert();
    let turretNode = null;
    scene.traverse((o) => { if (!turretNode && o.name === cfg.turretNode) turretNode = o; });
    const groups = new Map();
    let stages = 1;
    const all = new THREE.Box3(), base = new THREE.Box3();
    for (const { o, base: b, level } of meshes) {
      if (chosen.get(b) !== level) continue;
      let stage = 1, turret = false;
      for (let n = o; n && n !== scene; n = n.parent) {
        const sm = cfg.stagePattern.exec(n.name);
        if (sm) stage = Math.max(1, Number(sm[1]));
        if (n === turretNode) turret = true;
      }
      stages = Math.max(stages, stage);
      const geo = o.geometry.clone().applyMatrix4(_m.multiplyMatrices(_inv, o.matrixWorld));
      const team = geo.getAttribute('_team');
      if (team) { geo.setAttribute('structTeam', team); geo.deleteAttribute('_team'); }
      geo.computeBoundingBox();
      all.union(geo.boundingBox);
      if (!turret) base.union(geo.boundingBox);
      const key = `${stage}|${turret ? 1 : 0}|${o.material.uuid}`;
      let g = groups.get(key);
      if (!g) { g = { stage: stage - 1, turret, source: o.material, geos: [] }; groups.set(key, g); }
      g.geos.push(geo);
    }
    if (groups.size === 0 || all.isEmpty()) throw new Error('no meshes');
    // fit into the data box (model y = 0 = the ground)
    const fitBox = T.kind === STRUCTURE_KIND.WALL || base.isEmpty() ? all : base;
    const sx0 = fitBox.max.x - fitBox.min.x, sz0 = fitBox.max.z - fitBox.min.z;
    const cx = (fitBox.min.x + fitBox.max.x) / 2, cz = (fitBox.min.z + fitBox.max.z) / 2;
    let sx = T.w / Math.max(1e-3, sx0), sz = T.d / Math.max(1e-3, sz0);
    if (T.kind !== STRUCTURE_KIND.WALL) sx = sz = Math.min(sx, sz);
    const sy = T.h / Math.max(1e-3, all.max.y);
    const fit = new THREE.Matrix4().makeScale(sx, sy, sz).multiply(_t.makeTranslation(-cx, 0, -cz));
    let pivotX = 0, pivotZ = 0;
    if (turretNode) {
      _p.setFromMatrixPosition(turretNode.matrixWorld).applyMatrix4(_inv).applyMatrix4(fit);
      pivotX = _p.x; pivotZ = _p.z;
    }
    const mats = new Map();   // source material -> own copy (team paint shader on masked ones)
    const parts = [];
    for (const g of groups.values()) {
      let mat = mats.get(g.source);
      if (!mat) {
        mat = g.source.clone();
        if (g.source.userData?.runtimeColor === 'team-mask') attachTeamShader(mat, this.teamColor);
        for (const v of Object.values(g.source)) if (v && v.isTexture) this.textures.add(v);
        mats.set(g.source, mat);
        this.ownMats.push(mat);
      }
      const merged = g.geos.length === 1 ? g.geos[0] : mergeGeometries(g.geos, false);
      const list = merged ? [merged] : g.geos;   // attributes that do not merge: separate batches
      if (merged && g.geos.length > 1) for (const geo of g.geos) geo.dispose();
      for (const geo of list) {
        geo.applyMatrix4(fit);
        geo.computeBoundingSphere();
        this.ownGeos.push(geo);
        parts.push({ geo, mat, stage: g.stage, turret: g.turret });
      }
    }
    return { parts, stages, pivotX, pivotZ, model: true };
  }

  // ------------------------------------------------------------------------------------------------ batches

  buildGhost(cap) {
    const c = this.cfg;
    this.ghostGeo = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
    this.ghostMat = new THREE.MeshBasicMaterial({ color: c.ghostColor, transparent: true, opacity: c.ghostOpacity,
      depthWrite: false });
    this.ghost = new THREE.InstancedMesh(this.ghostGeo, this.ghostMat, Math.max(1, cap));
    this.ghost.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.ghost.count = 0;
    this.ghost.frustumCulled = false;
    this.ghost.renderOrder = 1;
    this.root.add(this.ghost);
  }

  /** Tracer / muzzle flash pools of the gun turrets, one beam box per structure slot */
  buildShots(cap) {
    const c = this.cfg;
    const n = Math.max(1, c.tracerMax);
    this.tracerGeo = new THREE.BoxGeometry(1, 1, 1);
    this.tracerMat = new THREE.MeshBasicMaterial({ color: c.tracerColor, transparent: true, opacity: 0.9,
      blending: THREE.AdditiveBlending, depthWrite: false });
    this.tracers = new THREE.InstancedMesh(this.tracerGeo, this.tracerMat, n);
    this.flashGeo = new THREE.OctahedronGeometry(0.5, 0);
    this.flashMat = new THREE.MeshBasicMaterial({ color: c.tracerColor, transparent: true, opacity: 0.95,
      blending: THREE.AdditiveBlending, depthWrite: false });
    this.flashes = new THREE.InstancedMesh(this.flashGeo, this.flashMat, n);
    this.beamMat = new THREE.MeshBasicMaterial({ color: c.beamColor, transparent: true, opacity: 0.9,
      blending: THREE.AdditiveBlending, depthWrite: false });
    this.beams = new THREE.InstancedMesh(this.tracerGeo, this.beamMat, Math.max(1, cap));
    for (const mesh of [this.tracers, this.flashes, this.beams]) {
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.count = 0;
      mesh.frustumCulled = false;
      this.root.add(mesh);
    }
    // shot pool: start (muzzle) xyz, end xyz, life left (s); flashes live at the start
    this.shot = new Float32Array(n * 6);
    this.shotLife = new Float32Array(n);
    this.shotCount = 0;
    this.beamSparkAcc = 0;
  }

  // ------------------------------------------------------------------------------------------------ events

  reset() {
    this.seenId.fill(0);
    this.flash.fill(0);
    this.smokeAcc.fill(0);
    this.shotCount = 0;
  }

  /** Muzzle of turret s (data muzzle height; a short way forward along the head) into _p */
  muzzleOf(s, T) {
    const yaw = s.slot < this.yaw.length && this.seenId[s.slot] === s.id ? this.yaw[s.slot] : s.aimYaw;
    const ahead = Math.min(s.hw, s.hd);
    _p.set(s.x - Math.sin(yaw) * ahead, T.muzzleY, s.z - Math.cos(yaw) * ahead);
    return _p;
  }

  onEvent(e) {
    const st = this.sim.structures;
    if (!st) return;
    const fx = this.effects;
    const c = this.cfg;
    switch (e.type) {
      case EV.TURRET_FIRE: {
        const s = st.list[e.a];
        if (!s || !s.active) break;
        this.addShot(this.muzzleOf(s, this.types[s.type]), e.x, e.y, e.z);
        if (e.b >= 0) fx?.burst(e.x, e.y, e.z, c.hitSparks2);
        break;
      }
      case EV.STRUCTURE_HIT:
        if (e.a >= 0 && e.a < this.flash.length) this.flash[e.a] = c.flashSeconds;
        fx?.burst(e.x, e.y, e.z, c.hitSparks);
        break;
      case EV.STRUCTURE_DESTROYED: {
        if (!fx) break;
        const T = this.types[e.c];
        const h = T ? T.h : c.fallbackHeight;
        fx.burst(e.x, h * c.destroySparkShare, e.z, c.destroySparks);
        _c.setHex(c.fireColor);
        fx.splat(e.x, h * c.destroySparkShare, e.z, c.destroyFire, _c, c.destroyFireSize);
        fx.smoke(e.x, h * c.destroySmokeShare, e.z, c.destroySmoke, c.destroySmokeSize);
        break;
      }
      case EV.STRUCTURE_REMOVED:   // demolished (REMOVE_REASON 1): a little dust (interrupted: it simply goes)
        if (e.b === 1) fx?.smoke(e.x, c.dustY, e.z, c.dustCount, c.dustSize);
        break;
      case EV.STRUCTURE_DONE: {
        const T = this.types[e.c];
        fx?.burst(e.x, T ? T.h : c.fallbackHeight, e.z, c.doneSparks);
        break;
      }
      default: break;
    }
  }

  addShot(from, x, y, z) {
    const k = this.shotCount < this.shotLife.length ? this.shotCount++ : 0;   // full: the oldest slot 0 is reused
    const o = k * 6;
    const a = this.shot;
    a[o] = from.x; a[o + 1] = from.y; a[o + 2] = from.z; a[o + 3] = x; a[o + 4] = y; a[o + 5] = z;
    this.shotLife[k] = this.cfg.tracerSeconds;
  }

  // ------------------------------------------------------------------------------------------------ per frame

  /**
   * @param {number} dt       frame seconds
   * @param {boolean} frozen  round over (no new smoke)
   */
  update(dt, frozen = false) {
    const st = this.sim.structures;
    if (!st) return;
    const c = this.cfg;
    const list = st.list;
    const types = this.types;
    for (let i = 0; i < this.batches.length; i++) {   // indexed loops: no iterator per frame (review C76 #11)
      const meshes = this.batches[i].meshes;
      for (let j = 0; j < meshes.length; j++) meshes[j].count = 0;
    }
    let ghosts = 0, beams = 0;
    const follow = 1 - Math.exp(-c.turretFollowPerSec * dt);
    const fx = this.effects;
    const tier = GRAPHICS.defense[getRenderSettings().effectDensity] ?? GRAPHICS.defense.full;
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      if (!s.active) { this.seenId[i] = 0; continue; }
      const T = types[s.type];
      const batch = this.batches[s.type];
      if (!T || !batch) continue;
      if (this.seenId[i] !== s.id) {   // a new structure in this slot: its own state
        this.seenId[i] = s.id;
        this.yaw[i] = s.aimYaw;
        this.flash[i] = 0;
        this.smokeAcc[i] = 0;
      } else if (T.turret) this.yaw[i] = lerpAngle(this.yaw[i], s.aimYaw, follow);
      if (this.flash[i] > 0) this.flash[i] = Math.max(0, this.flash[i] - dt);
      const tpl = batch.tpl;
      const progress = s.done ? 1 : clamp(s.progress, 0, 1);
      const shownStages = s.done ? tpl.stages : Math.max(1, Math.ceil(progress * tpl.stages));
      const rise = tpl.model || s.done ? 0 : -(1 - Math.max(c.riseMinShare, progress)) * T.h;
      const yawRot = s.rot * QUARTER;
      // instance colour: darker with lost HP, the hit flash
      const share = s.maxHp > 0 ? clamp(s.hp / s.maxHp, 0, 1) : 1;
      _c.setRGB(1, 1, 1).lerp(this.scorchColor, (1 - share) * c.scorchShare);
      if (this.flash[i] > 0) _c.lerp(this.flashColor, c.flashShare);
      _q.setFromAxisAngle(Y_AXIS, yawRot);
      _b.compose(_p.set(s.x, rise, s.z), _q, _s.set(1, 1, 1));
      if (T.turret) {   // head: about its pivot, to the shown world yaw
        _t.makeTranslation(tpl.pivotX, 0, tpl.pivotZ);
        _r.makeRotationY(this.yaw[i] - yawRot + c.turretForwardYaw);
        _m.multiplyMatrices(_b, _t).multiply(_r);
        _t.makeTranslation(-tpl.pivotX, 0, -tpl.pivotZ);
        _m.multiply(_t);
      }
      const meshes = batch.meshes;
      for (let k = 0; k < meshes.length; k++) {
        const mesh = meshes[k];
        const part = mesh.userData.part;
        if (part.stage >= shownStages) continue;
        const n = mesh.count++;
        mesh.setMatrixAt(n, part.turret ? _m : _b);
        mesh.setColorAt(n, _c);
      }
      if (!s.done) {   // full footprint while it is being built
        _p.set(s.x, 0, s.z);
        _s.set(s.hw * 2 + 0.1, T.h + 0.05, s.hd * 2 + 0.1);
        _t.compose(_p, _q.identity(), _s);
        this.ghost.setMatrixAt(ghosts++, _t);
      }
      if (s.beamOn && T.beam && s.done) {   // laser beam from the muzzle to its end
        const from = this.muzzleOf(s, T);
        const fx0 = from.x, fy0 = from.y, fz0 = from.z;
        _d.set(s.beamX - fx0, s.beamY - fy0, s.beamZ - fz0);
        const len = _d.length();
        if (len > 1e-3) {
          _d.multiplyScalar(1 / len);
          _q.setFromUnitVectors(Z_AXIS, _d);
          _p.set((fx0 + s.beamX) / 2, (fy0 + s.beamY) / 2, (fz0 + s.beamZ) / 2);
          _t.compose(_p, _q, _s.set(c.beamWidth, c.beamWidth, len));
          this.beams.setMatrixAt(beams++, _t);
          if (fx && !frozen) {
            this.beamSparkAcc += c.beamSparksPerSec * dt;
            if (this.beamSparkAcc >= 1) { this.beamSparkAcc -= 1; fx.burst(s.beamX, s.beamY, s.beamZ, 1); }
          }
        }
      }
      // smoke from a badly damaged structure
      if (fx && !frozen && s.done && share < c.smokeBelow) {
        this.smokeAcc[i] += tier.smokePerSec * c.smokeRate * (1 - share / c.smokeBelow) * dt;
        if (this.smokeAcc[i] >= 1) {
          this.smokeAcc[i] -= 1;
          fx.smoke(s.x, T.h * 0.9, s.z, 1, 0.6);
        }
      }
    }
    for (let i = 0; i < this.batches.length; i++) {
      const meshes = this.batches[i].meshes;
      for (let j = 0; j < meshes.length; j++) {
        const mesh = meshes[j];
        if (mesh.count === 0) { mesh.visible = false; continue; }
        mesh.visible = true;
        mesh.instanceMatrix.needsUpdate = true;
        mesh.instanceColor.needsUpdate = true;
      }
    }
    this.ghost.count = ghosts;
    this.ghost.visible = ghosts > 0;
    if (ghosts) this.ghost.instanceMatrix.needsUpdate = true;
    this.beams.count = beams;
    this.beams.visible = beams > 0;
    if (beams) this.beams.instanceMatrix.needsUpdate = true;
    this.updateShots(dt);
  }

  /** Tracers (muzzle -> hit) and muzzle flashes of the gun turrets; dead ones swap-removed */
  updateShots(dt) {
    const c = this.cfg;
    const a = this.shot;
    let n = this.shotCount;
    for (let k = 0; k < n;) {
      this.shotLife[k] -= dt;
      if (this.shotLife[k] > 0) { k++; continue; }
      n--;
      if (k !== n) {
        this.shotLife[k] = this.shotLife[n];
        for (let j = 0; j < 6; j++) a[k * 6 + j] = a[n * 6 + j];
      }
    }
    this.shotCount = n;
    let f = 0;
    for (let k = 0; k < n; k++) {
      const o = k * 6;
      _d.set(a[o + 3] - a[o], a[o + 4] - a[o + 1], a[o + 5] - a[o + 2]);
      const len = _d.length();
      if (len > 1e-3) {
        _d.multiplyScalar(1 / len);
        _q.setFromUnitVectors(Z_AXIS, _d);
        _p.set((a[o] + a[o + 3]) / 2, (a[o + 1] + a[o + 4]) / 2, (a[o + 2] + a[o + 5]) / 2);
        _m.compose(_p, _q, _s.set(c.tracerWidth, c.tracerWidth, len));
        this.tracers.setMatrixAt(k, _m);
      }
      if (this.shotLife[k] > c.tracerSeconds - c.flashSeconds) {
        _m.compose(_p.set(a[o], a[o + 1], a[o + 2]), _q.identity(), _s.setScalar(c.flashSize));
        this.flashes.setMatrixAt(f++, _m);
      }
    }
    this.tracers.count = n;
    this.tracers.visible = n > 0;
    if (n) this.tracers.instanceMatrix.needsUpdate = true;
    this.flashes.count = f;
    this.flashes.visible = f > 0;
    if (f) this.flashes.instanceMatrix.needsUpdate = true;
  }

  dispose() {
    this.disposed = true;
    for (const batch of this.batches) if (batch) for (const mesh of batch.meshes) mesh.dispose();
    for (const mesh of [this.ghost, this.tracers, this.flashes, this.beams]) mesh.dispose();
    this.scene.remove(this.root);
    for (const g of this.ownGeos) g.dispose();
    for (const g of [this.ghostGeo, this.tracerGeo, this.flashGeo]) g.dispose();
    for (const m of this.ownMats) m.dispose();
    for (const m of [this.ghostMat, this.tracerMat, this.flashMat, this.beamMat]) m.dispose();
    for (const t of this.textures) t.dispose();
    this.ownGeos.length = 0;
    this.ownMats.length = 0;
    this.textures.clear();
  }
}
