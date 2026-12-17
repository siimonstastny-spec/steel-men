// STEEL MEN: Crew - Steelfront structures (block C123; RTS models block C131). Reads sim.steelfront
// (host or a network client's mirror: src/sim/steelfront.js mirrorSteelfront) and draws, never writes.
// [C131] RTS building models (data/steelfront.json `models`, STEELFRONT_MODEL_VIEW): every team draws the GLB of its
// faction per role (tower / generator / core / assembly), batched - one InstancedMesh per (team x role x model part), a
// part = the meshes of one material (and the tower head apart) merged, LOD by the effect density. Fitted into the
// collision box by the role's `fit` (collision never changes), team paint through the vertex mask _TEAM (a material per
// team), instance colour = damage / hit flash / rubble tint; destroyed = the model sinks to its rubble height, glow parts
// off and a generic rubble heap (one batch) rises in its collision rubble box. Instances are written only when a
// structure changed; every batch keeps one bounding sphere over its (still) instances, so culling stays on. The LOD is
// chosen once at load (a graphics change shows from the next match). Assembly zones get the bay model (floor at the ground, no collision) under their ring. Until a model has loaded
// (or when it fails) the temporary shapes below stand in:
//   - tower = box of the data footprint + a turret head on top whose barrel turns to the simulation's aimYaw
//   - generator = box + a glowing cylinder core on top
//   - main building (core) = cylinder of the footprint; while its team's generators all stand a translucent shell
//     ("protected") surrounds it
//   - team paint per team (STEELFRONT_VIEW.teamColors); a hit flashes the body white for hitFlashSeconds (hitTick changes,
//     so the mirror flashes too), sparks at the hit point (EffectsView.burst)
//   - destroyed = sinks to its rubble height over fallSeconds in the rubble colour, sparks; head / core / shell hidden
//   - tower shots: sparks at the muzzle (EV.SF_FIRE; the projectile itself is a normal sim projectile, EffectsView tracers)
//   - EV.SHOT_SPENT goes to EffectsView.spentShot (a projectile past its reduced range falls without damage)
//   - [C126] assembly zones: a ring on the ground per zone (free / own / taken / enemy, sim.shop.owner)
//   - [C142] steps the match's fog of war (steelfrontVision.js SteelfrontFog: what MechsView / VehiclesView draw of the
//     enemy) once per frame and draws the HP bars (SteelfrontHealthBars, one draw call); enemy structures stay drawn
//   - [C151] owns the mist (SteelfrontMist: the scene fog's chunks + the sight map + the mist wall; data `fog`) - it takes
//     the scene's fog while it lives and gives it back in dispose()
// Temporary shapes: one Mesh per part (shared geometries and materials, nothing cloned per structure). Cylinder segments
// follow the effect density (STEELFRONT_VIEW.coreSegments / segmentsLow). No allocation per frame.
//
//   const v = new SteelfrontView(scene, sim, { effects, effectScale });   v.onEvent(e);   v.update(dt, alpha?, camera?);   v.reset();   v.dispose();
//   v.modelsReady   -> promise, resolves when every model load finished (loaded or failed; dev tests / QA)
//   v.drawStats()   -> { calls, triangles } of what the structures draw now (meshes / batches visible; dev / QA)
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { EV } from '../sim/events.js';
import { SF_KIND, coreExposed } from '../sim/steelfront.js';
import { SF_KIND_NAMES } from '../sim/steelfrontWorld.js';
import { groundAt } from '../sim/barriers.js';
import { getRenderSettings, effectDensity } from '../core/Graphics.js';
import { MODEL_ROOT_URL, STEELFRONT_VIEW, STEELFRONT_SHOP_VIEW, STEELFRONT_MODEL_VIEW, STEELFRONT_MINIMAP } from '../config.js';
import { steelfrontFogOf } from './steelfrontVision.js';            // [C142] fog of war of the 3D scene
import { SteelfrontHealthBars } from './SteelfrontHealthBars.js';   // [C142] HP bars
import { SteelfrontMist } from './SteelfrontMist.js';               // [C151] mist instead of hiding only
import { steelfrontViewData } from './steelfrontFogMap.js';         // [C151] data/steelfront.json read once per page

const ASSEMBLY = 'assembly';   // role name of the assembly zones in data/steelfront.json models (the kinds: SF_KIND_NAMES)
const FITS = new Set(['footprint', 'height', 'stretchY']);

// team mask shader (as StructuresView / the RTS GlbAssets): attribute structTeam 0..1 mixes the paint to the team colour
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

/** Team paint on a material clone (uniform per material; the compiled program is shared by the cache key) */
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

/** Component c of item i of an attribute (denormalised) */
function componentOf(a, i, c) {
  return c === 0 ? a.getX(i) : c === 1 ? a.getY(i) : c === 2 ? a.getZ(i) : a.getW(i);
}

/**
 * Makes the geometries of one material mergeable: the same attribute set (a missing one filled - colour 1, else 0),
 * plain Float32 attributes, all indexed. Load time only.
 */
function normalizeForMerge(geos) {
  const sizes = new Map();
  for (const g of geos) for (const name of Object.keys(g.attributes)) if (!sizes.has(name)) sizes.set(name, g.attributes[name].itemSize);
  for (const g of geos) {
    const count = g.getAttribute('position').count;
    for (const [name, size] of sizes) {
      const a = g.getAttribute(name);
      if (!a) {
        g.setAttribute(name, new THREE.BufferAttribute(new Float32Array(count * size).fill(name === 'color' ? 1 : 0), size));
      } else if (a.isInterleavedBufferAttribute || a.normalized || !(a.array instanceof Float32Array)) {
        const arr = new Float32Array(a.count * a.itemSize);
        for (let i = 0; i < a.count; i++) for (let c = 0; c < a.itemSize; c++) arr[i * a.itemSize + c] = componentOf(a, i, c);
        g.setAttribute(name, new THREE.BufferAttribute(arr, a.itemSize));
      }
    }
    if (!g.index) {
      const idx = new Uint32Array(count);
      for (let i = 0; i < count; i++) idx[i] = i;
      g.setIndex(new THREE.BufferAttribute(idx, 1));
    }
  }
}

/**
 * [C131] Scale of a building model into a structure's box (also read by dev/steelfront-map-test.js - one formula).
 * bounds = model box { min: {x, y, z}, max } (y = 0 = the model's ground), box = { w, d, h }, fit = data `models.fit`:
 * footprint (uniform, the footprint fits w x d), height (uniform, the height fits h), stretchY (footprint uniform, the
 * height stretched to h). Returns { sxz, sy, width, depth, height } (fitted sizes, m). Throws on an unknown fit / bad box.
 */
export function fitModelScale(bounds, box, fit) {
  if (!FITS.has(fit)) throw new Error(`unknown fit "${fit}"`);
  const sx0 = Math.max(1e-3, bounds.max.x - bounds.min.x), sz0 = Math.max(1e-3, bounds.max.z - bounds.min.z);
  const h0 = Math.max(1e-3, bounds.max.y);
  const sFoot = Math.min(box.w / sx0, box.d / sz0);
  const sxz = fit === 'height' ? box.h / h0 : sFoot;
  const sy = fit === 'stretchY' ? box.h / h0 : sxz;
  if (!(sxz > 0) || !(sy > 0)) throw new Error(`bad box ${box.w} x ${box.d} x ${box.h} for fit ${fit}`);
  return { sxz, sy, width: sx0 * sxz, depth: sz0 * sxz, height: h0 * sy };
}

// scratch (module constants, reused per frame)
const _b = new THREE.Matrix4();
const _m = new THREE.Matrix4();
const _t = new THREE.Matrix4();
const _r = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _c = new THREE.Color();
const Y_AXIS = new THREE.Vector3(0, 1, 0);

export class SteelfrontView {
  /**
   * @param {THREE.Scene} scene
   * @param {object} sim  ArenaSim (or a network mirror) with sim.steelfront
   * @param {{ cfg?: object, effects?: object, effectScale?: number, models?: object|null }} [opts]  effects = EffectsView;
   *   models = data/steelfront.json `models`; missing = read from the local data file (STEELFRONT_MODEL_VIEW.dataPath:
   *   the same in solo and on a network client - the simulation keeps no balance, sim.rules = ARENA_RULES; [C131 round C]);
   *   null = temporary shapes only
   */
  constructor(scene, sim, { cfg = STEELFRONT_VIEW, effects = null, effectScale = 1, models = undefined } = {}) {
    this.scene = scene;
    this.sim = sim;
    this.cfg = cfg;
    this.effects = effects;
    this.disposed = false;
    this.mcfg = STEELFRONT_MODEL_VIEW;
    this.batches = [];            // [C131] { team, role, tpl, meshes: InstancedMesh[], items: [] } (structures or zones)
    this.modelGeos = [];          // geometries / materials / textures the models made (disposed by dispose())
    this.modelMats = [];
    this.modelTextures = new Set();
    this.scorchColor = new THREE.Color(this.mcfg.scorchColor);
    this.flashColor = new THREE.Color(this.mcfg.flashColor);
    this.rubbleTint = new THREE.Color(cfg.rubbleColor);
    const seg = effectScale < cfg.lowEffectScale ? cfg.segmentsLow : cfg.coreSegments;
    const M = cfg.material;
    // shared geometries (unit sizes, scaled per structure)
    this.boxGeo = new THREE.BoxGeometry(1, 1, 1);
    this.boxGeo.translate(0, 0.5, 0);   // origin at the bottom: scale.y = height
    this.cylGeo = new THREE.CylinderGeometry(0.5, 0.5, 1, seg);
    this.cylGeo.translate(0, 0.5, 0);
    const B = cfg.towerBarrel;
    this.barrelGeo = new THREE.CylinderGeometry(B.radius, B.radius, B.length, seg);
    this.barrelGeo.rotateX(Math.PI / 2);
    this.barrelGeo.translate(0, 0, -B.length / 2);   // points along -Z (yaw 0 = sim forward)
    this.shellGeo = new THREE.SphereGeometry(0.5, seg * cfg.shellSegmentsShare, seg);
    // shared materials
    this.teamMats = cfg.teamColors.map((c) => new THREE.MeshStandardMaterial({ color: c, roughness: M.paintRoughness,
      metalness: M.paintMetalness }));
    this.rubbleMat = new THREE.MeshStandardMaterial({ color: cfg.rubbleColor, roughness: M.rubbleRoughness });
    this.flashMat = new THREE.MeshBasicMaterial({ color: cfg.hitFlashColor });
    this.glowMat = new THREE.MeshBasicMaterial({ color: cfg.generatorCoreColor });
    this.darkMat = new THREE.MeshStandardMaterial({ color: cfg.rubbleColor, roughness: M.darkRoughness, metalness: M.darkMetalness });
    this.shellMat = new THREE.MeshBasicMaterial({ color: cfg.protectedColor, transparent: true, opacity: cfg.protectedOpacity,
      depthWrite: false });
    this.group = new THREE.Group();
    scene.add(this.group);
    const arena = sim.world.arena;
    this.items = sim.steelfront.list.map((s) => this.#build(s, arena));
    this.#buildZones(arena, seg);
    this.#buildRubble(arena);   // [C131 round C]
    // [C142] the fog of war of the match (shared with MechsView / VehiclesView; stepped here once per frame) + HP bars
    this.fog = steelfrontFogOf(sim);
    this.bars = new SteelfrontHealthBars(scene, sim, this.fog);
    this.mist = new SteelfrontMist(scene, sim);   // [C151]
    this.bars.setMist(this.mist.map);              // [C151 r3] no HP bar in the full mist
    this.reset();
    this.modelsReady = models === null ? Promise.resolve() : this.#loadModels(models);
  }

  /** The `models` section of the local data file (null when it cannot be read: temporary shapes stay) */
  async #fetchModels() {
    try {
      const data = await steelfrontViewData();   // [C151] one read shared with the mist / minimap (null = failed)
      if (!data) throw new Error('not read');
      return data.models ?? null;
    } catch (err) {
      console.warn(`[steelfront] ${this.mcfg.dataPath} not read, temporary shapes stay`, err?.message ?? err);
      return null;
    }
  }

  // ---- [C131] RTS models ---------------------------------------------------------------------------------------------

  /** Faction whose models team t draws (world.steelfront.factions; missing / unknown = models.fallback) */
  #factionOf(models, t) {
    const f = this.sim.world.steelfront?.factions?.[t] ?? null;
    if (f && models.byFaction?.[f]) return f;
    if (f) console.warn(`[steelfront] no models of faction "${f}", using "${models.fallback}"`);
    return models.fallback;
  }

  /**
   * Loads the models every (team, role) of this map needs (one load per file) and replaces the temporary shapes batch
   * by batch. Never rejects: a missing file / role leaves the temporary shapes (console.warn).
   */
  async #loadModels(given) {
    const models = given ?? await this.#fetchModels();
    if (!models || this.disposed) return;
    if (!models.byFaction?.[models.fallback]) console.warn(`[steelfront] models: fallback "${models.fallback}" has no models`);
    const loader = new GLTFLoader();
    const files = new Map();       // file -> promise of the glTF (null on failure)
    const templates = new Map();   // `${file}|${role}` -> promise of the template (null on failure)
    const load = (file) => {
      let job = files.get(file);
      if (!job) {
        job = loader.loadAsync(new URL(models.dir + file, MODEL_ROOT_URL).href).catch((err) => {
          console.warn(`[steelfront] ${file} not loaded, temporary shapes stay`, err?.message ?? err);
          return null;
        });
        files.set(file, job);
      }
      return job;
    };
    const jobs = [];
    for (let team = 0; team < 2; team++) {
      const faction = this.#factionOf(models, team);
      const byRole = models.byFaction?.[faction] ?? {};
      const roles = new Set();
      for (const it of this.items) if (it.s.team === team) roles.add(SF_KIND_NAMES[it.s.kind]);
      if (this.zones.some((z) => z && z.team === team)) roles.add(ASSEMBLY);
      for (const role of roles) {
        const file = byRole[role];
        if (typeof file !== 'string') { console.warn(`[steelfront] faction "${faction}" has no model for "${role}"`); continue; }
        const key = `${file}|${role}`;
        let tpl = templates.get(key);
        if (!tpl) {
          tpl = load(file).then((gltf) => {
            if (!gltf || this.disposed) return null;
            try { return this.#template(gltf, role, models); } catch (err) {
              console.warn(`[steelfront] ${file}: model not usable for ${role}, temporary shapes stay`, err);
              return null;
            }
          });
          templates.set(key, tpl);
        }
        jobs.push(tpl.then((t) => { if (t && !this.disposed) this.#addBatch(team, role, t); }));
      }
    }
    await Promise.all(jobs);
    // the glTF sources: geometries (merged copies stay), materials (the batches draw clones), textures no template kept
    // (a failed template's, or every one after dispose - the kept ones are in modelTextures, freed by dispose())
    for (const job of files.values()) {
      const gltf = await job;
      if (!gltf) continue;
      const seen = new Set();
      for (const root of gltf.scenes ?? [gltf.scene]) {
        root.traverse((o) => {
          if (!o.isMesh) return;
          o.geometry.dispose();
          for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
            if (!m || seen.has(m)) continue;
            seen.add(m);
            for (const v of Object.values(m)) if (v && v.isTexture && (this.disposed || !this.modelTextures.has(v))) v.dispose();
            m.dispose();
          }
        });
      }
    }
  }

  /** Box the role's model fills: { w, d, h } (assembly: square of the zone diameter x share, its height = free) */
  #roleBox(role, models) {
    if (role === ASSEMBLY) {
      const r = this.zones.find((z) => z)?.r ?? 0;
      const side = 2 * r * (models.assemblyFootprintShare ?? 1);
      return { w: side, d: side, h: 0 };
    }
    const kind = SF_KIND_NAMES.indexOf(role);
    return this.sim.world.steelfront.types[kind];
  }

  /**
   * Template of an RTS building GLB for a role: meshes of the wanted LOD (skipped nodes out), grouped by material x tower
   * head and merged, scaled into the role's box by its fit, y = 0 = the ground (assembly: the floor socket at the ground).
   * Returns { parts: [{ geo, source, turret, glow }], pivotX, pivotZ, height }.
   */
  #template(gltf, role, models) {
    const M = this.mcfg;
    const scene = gltf.scene.children.length ? gltf.scene : (gltf.scenes.find((s) => s.children.length) ?? gltf.scene);
    scene.updateMatrixWorld(true);
    const assoc = gltf.parser.associations;
    const nodeOf = (o) => (assoc.get(o)?.nodes !== undefined ? o : o.parent);
    const skipped = (o) => {
      for (let n = o; n && n !== scene; n = n.parent) if (M.modelSkip.test(n.name)) return true;
      return false;
    };
    const want = M.lodByDensity[getRenderSettings().effectDensity] ?? 0;
    const meshes = [];
    const levels = new Map();   // base node -> Set(level)
    scene.traverse((o) => {
      if (!o.isMesh || skipped(o)) return;
      const node = nodeOf(o);
      const lod = M.lodPattern.exec(node.name);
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
    const inv = new THREE.Matrix4().copy(scene.matrixWorld).invert();
    let turretNode = null, standNode = null;
    scene.traverse((o) => {
      if (!turretNode && o.name === M.turretNode) turretNode = o;
      if (!standNode && o.name === M.standNode) standNode = o;
    });
    const groups = new Map();
    const all = new THREE.Box3();
    const mat = new THREE.Matrix4();
    for (const { o, base, level } of meshes) {
      if (chosen.get(base) !== level || Array.isArray(o.material)) continue;
      let turret = false;
      for (let n = o; n && n !== scene; n = n.parent) if (n === turretNode) { turret = true; break; }
      const geo = o.geometry.clone().applyMatrix4(mat.multiplyMatrices(inv, o.matrixWorld));
      const team = geo.getAttribute('_team');
      if (team) { geo.setAttribute('structTeam', team); geo.deleteAttribute('_team'); }
      geo.computeBoundingBox();
      all.union(geo.boundingBox);
      const key = `${turret ? 1 : 0}|${o.material.uuid}`;
      let g = groups.get(key);
      if (!g) { g = { turret, source: o.material, geos: [] }; groups.set(key, g); }
      g.geos.push(geo);
    }
    if (groups.size === 0 || all.isEmpty()) throw new Error('no meshes');
    // fit into the role's box (collision never changes: the model follows the box)
    const box = this.#roleBox(role, models);
    const fit = models.fit?.[role] ?? 'footprint';
    const { sxz, sy } = fitModelScale(all, box, fit);
    const sx0 = all.max.x - all.min.x, sz0 = all.max.z - all.min.z;
    const cx = (all.min.x + all.max.x) / 2, cz = (all.min.z + all.max.z) / 2;
    let lift = 0;   // assembly: the floor socket to the ground
    if (role === ASSEMBLY && standNode) lift = -new THREE.Vector3().setFromMatrixPosition(standNode.matrixWorld).applyMatrix4(inv).y * sy;
    const fitM = new THREE.Matrix4().makeTranslation(0, lift, 0)
      .multiply(new THREE.Matrix4().makeScale(sxz, sy, sxz))
      .multiply(new THREE.Matrix4().makeTranslation(-cx, 0, -cz));
    let pivotX = 0, pivotZ = 0;
    if (turretNode) {
      const p = new THREE.Vector3().setFromMatrixPosition(turretNode.matrixWorld).applyMatrix4(inv).applyMatrix4(fitM);
      pivotX = p.x; pivotZ = p.z;
    }
    const parts = [];
    for (const g of groups.values()) {
      if (g.geos.length > 1) normalizeForMerge(g.geos);
      const merged = g.geos.length === 1 ? g.geos[0] : mergeGeometries(g.geos, false);
      const list = merged ? [merged] : g.geos;   // attributes that still do not merge: separate parts
      if (merged && g.geos.length > 1) for (const geo of g.geos) geo.dispose();
      const glow = M.glowMaterial.test(g.source.name ?? '');
      for (const geo of list) {
        geo.applyMatrix4(fitM);
        geo.computeBoundingBox();
        geo.computeBoundingSphere();
        this.modelGeos.push(geo);
        parts.push({ geo, source: g.source, turret: g.turret, glow });
      }
    }
    for (const g of groups.values()) for (const v of Object.values(g.source)) if (v && v.isTexture) this.modelTextures.add(v);
    return { parts, pivotX, pivotZ, height: all.max.y * sy + lift, width: sx0 * sxz, depth: sz0 * sxz, fit,
      scale: { xz: sxz, y: sy } };
  }

  /** The team's material of a model material (team paint on the masked one; one per team x source) */
  #teamMaterial(source, team) {
    this.teamMatCache ??= new Map();
    const key = `${source.uuid}|${team}`;
    let mat = this.teamMatCache.get(key);
    if (!mat) {
      mat = source.clone();
      if (source.userData?.runtimeColor === this.mcfg.teamMaskTag) {
        attachTeamShader(mat, this.cfg.teamColors[team % this.cfg.teamColors.length]);
      }
      this.teamMatCache.set(key, mat);
      this.modelMats.push(mat);
    }
    return mat;
  }

  /** Batches of (team, role): structures of that team and kind (filled per frame) or the team's zones (static) */
  #addBatch(team, role, tpl) {
    const zone = role === ASSEMBLY;
    const kind = zone ? -1 : SF_KIND_NAMES.indexOf(role);
    const items = zone ? this.zones.filter((z) => z && z.team === team)
      : this.items.filter((it) => it.s.team === team && it.s.kind === kind);
    if (!items.length) return;
    const meshes = tpl.parts.map((part) => {
      const mesh = new THREE.InstancedMesh(part.geo, this.#teamMaterial(part.source, team), items.length);
      mesh.instanceMatrix.setUsage(zone ? THREE.StaticDrawUsage : THREE.DynamicDrawUsage);
      mesh.setColorAt(0, _c.setRGB(1, 1, 1));   // instance colours on (compiled with them)
      if (!zone) mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
      mesh.count = 0;
      mesh.userData.part = part;
      this.group.add(mesh);
      return mesh;
    });
    // culling: the instances stand still, so one sphere over all of them (+ the model's reach: the head turns about its
    // pivot, a destroyed one sinks by its height) is computed once and kept (frustumCulled stays on)
    const reach = Math.hypot(tpl.width, tpl.depth) / 2 + Math.hypot(tpl.pivotX, tpl.pivotZ);
    const bounds = new THREE.Box3();
    for (const it of items) {
      const x = zone ? it.x : it.s.x, z = zone ? it.z : it.s.z;
      const gy = zone ? groundAt(this.sim.world.arena, x, z) : it.gy;
      bounds.expandByPoint(_p.set(x - reach, gy - tpl.height, z - reach));
      bounds.expandByPoint(_p.set(x + reach, gy + tpl.height, z + reach));
    }
    const sphere = bounds.getBoundingSphere(new THREE.Sphere());
    for (const mesh of meshes) mesh.boundingSphere = sphere.clone();
    const batch = { team, role, tpl, meshes, items, zone, dirty: true };
    this.batches.push(batch);
    if (zone) { this.#placeZones(batch); return; }
    const k = this.cfg.protectedScale;
    for (const it of items) {
      it.batch = batch;
      it.root.visible = false;
      if (it.shell) {   // the protective shell around the model (the main building's rim is wider than its box)
        const t = it.s.type;
        const h = Math.max(t.h, tpl.height);
        it.shell.scale.set(Math.max(t.w, tpl.width) * k, h * k, Math.max(t.d, tpl.depth) * k);
        it.shell.position.y = it.gy + h / 2;
      }
    }
  }

  /** Assembly bay per zone: static instances (on the zone, the front to STEELFRONT_MODEL_VIEW.assemblyFace) */
  #placeZones(batch) {
    const face = this.mcfg.assemblyFace;
    const arena = this.sim.world.arena;
    _c.setRGB(1, 1, 1);
    for (let k = 0; k < batch.items.length; k++) {
      const z = batch.items[k];
      const yaw = Math.atan2(z.x - face.x, z.z - face.z) + this.mcfg.modelForwardYaw;   // front (-Z) towards the point
      _q.setFromAxisAngle(Y_AXIS, yaw);
      _b.compose(_p.set(z.x, groundAt(arena, z.x, z.z), z.z), _q, _s.set(1, 1, 1));
      for (const mesh of batch.meshes) { mesh.setMatrixAt(k, _b); mesh.setColorAt(k, _c); }
    }
    for (const mesh of batch.meshes) {
      mesh.count = batch.items.length;
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor.needsUpdate = true;
    }
  }

  /** Has a structure's look changed since its instances were written (aim, HP, alive, falling, flash)? Remembers the state. */
  #changed(it) {
    const s = it.s;
    const flashing = it.flash > 0;
    if (s.aimYaw === it.mAim && s.hp === it.mHp && s.alive === it.mAlive && flashing === it.mFlash && it.fall === it.mFall) return false;
    it.mAim = s.aimYaw; it.mHp = s.hp; it.mAlive = s.alive; it.mFlash = flashing; it.mFall = it.fall;
    return true;
  }

  /**
   * Per frame: the structure instances (position, sink, head yaw, colour) - only of a batch where something changed
   * (written to the GPU only then); the rubble heaps under the sunk models with them.
   */
  #updateBatches() {
    const cfg = this.cfg;
    const M = this.mcfg;
    let rubble = false;
    for (let b = 0; b < this.batches.length; b++) {
      const batch = this.batches[b];
      if (batch.zone) continue;
      let dirty = batch.dirty;
      for (let i = 0; i < batch.items.length; i++) if (this.#changed(batch.items[i])) dirty = true;   // no short cut: every state is remembered
      if (!dirty) continue;
      batch.dirty = false;
      rubble = true;
      const tpl = batch.tpl;
      const meshes = batch.meshes;
      for (let j = 0; j < meshes.length; j++) meshes[j].count = 0;
      for (let i = 0; i < batch.items.length; i++) {
        const it = batch.items[i];
        const s = it.s;
        const t = s.type;
        // destroyed: sinks over fallSeconds until only its rubble height stands out
        let sink = 0;
        if (!s.alive) {
          const k = cfg.fallSeconds > 0 ? it.fall / cfg.fallSeconds : 0;
          sink = Math.max(0, tpl.height - t.rubbleHeight) * (1 - k);
        }
        // colour: darker with lost HP, the hit flash, rubble tint
        _c.setRGB(1, 1, 1);
        if (s.alive) {
          const share = s.maxHp > 0 ? Math.min(1, Math.max(0, s.hp / s.maxHp)) : 1;
          _c.lerp(this.scorchColor, (1 - share) * M.scorchShare);
          if (it.flash > 0) _c.lerp(this.flashColor, M.flashShare);
        } else _c.lerp(this.rubbleTint, M.rubbleShare);
        _q.setFromAxisAngle(Y_AXIS, s.yaw + M.modelForwardYaw);
        _b.compose(_p.set(s.x, it.gy - sink, s.z), _q, _s.set(1, 1, 1));
        const head = s.kind === SF_KIND.TOWER;
        if (head) {   // the head about its pivot, to the simulation's aim (world yaw)
          _t.makeTranslation(tpl.pivotX, 0, tpl.pivotZ);
          _r.makeRotationY(s.aimYaw - s.yaw);
          _m.multiplyMatrices(_b, _t).multiply(_r);
          _t.makeTranslation(-tpl.pivotX, 0, -tpl.pivotZ);
          _m.multiply(_t);
        }
        for (let j = 0; j < meshes.length; j++) {
          const mesh = meshes[j];
          const part = mesh.userData.part;
          if (part.glow && !s.alive) continue;   // the glow goes out on a destroyed structure
          const n = mesh.count++;
          mesh.setMatrixAt(n, head && part.turret ? _m : _b);
          mesh.setColorAt(n, _c);
        }
      }
      for (let j = 0; j < meshes.length; j++) {
        const mesh = meshes[j];
        mesh.visible = mesh.count > 0;
        if (!mesh.visible) continue;
        mesh.instanceMatrix.needsUpdate = true;
        mesh.instanceColor.needsUpdate = true;
      }
    }
    if (rubble) this.#updateRubble();
  }

  /**
   * Rubble heap under every destroyed structure a model draws (one batch for all; the temporary shapes have their own
   * rubble box): the collision rubble box w x rubbleHeight x d, rising while the model sinks. Called only on a change.
   */
  #updateRubble() {
    const mesh = this.rubble;
    if (!mesh) return;
    const fall = this.cfg.fallSeconds;
    let n = 0;
    for (let i = 0; i < this.items.length; i++) {
      const it = this.items[i];
      const s = it.s;
      if (!it.batch || s.alive) continue;
      const k = fall > 0 ? it.fall / fall : 0;   // 1 = just destroyed, 0 = sunk
      const h = s.type.rubbleHeight * (1 - k);
      if (!(h > 0)) continue;
      _q.setFromAxisAngle(Y_AXIS, s.yaw);
      _b.compose(_p.set(s.x, it.gy, s.z), _q, _s.set(s.type.w, h, s.type.d));
      mesh.setMatrixAt(n++, _b);
    }
    mesh.count = n;
    mesh.visible = n > 0;
    if (n) mesh.instanceMatrix.needsUpdate = true;
  }

  /** The rubble heap batch (generic pieces of STEELFRONT_MODEL_VIEW.rubble in a unit footprint, merged once) */
  #buildRubble(arena) {
    const R = this.mcfg.rubble;
    const geos = R.pieces.map(([x, z, w, d, h, yawDeg]) => new THREE.BoxGeometry(w, h, d)
      .translate(0, h / 2, 0).rotateY(yawDeg * Math.PI / 180).translate(x, 0, z));
    this.rubbleGeo = mergeGeometries(geos, false);
    for (const g of geos) g.dispose();
    this.rubbleHeapMat = new THREE.MeshStandardMaterial({ color: R.color, roughness: R.roughness, flatShading: true });
    this.rubble = new THREE.InstancedMesh(this.rubbleGeo, this.rubbleHeapMat, Math.max(1, this.items.length));
    this.rubble.count = 0;
    this.rubble.visible = false;
    // culling: one sphere over every structure (they never move)
    const bounds = new THREE.Box3();
    for (const it of this.items) {
      const t = it.s.type;
      const r = Math.hypot(t.w, t.d) / 2;
      bounds.expandByPoint(_p.set(it.s.x - r, it.gy, it.s.z - r));
      bounds.expandByPoint(_p.set(it.s.x + r, it.gy + t.rubbleHeight, it.s.z + r));
    }
    this.rubble.boundingSphere = bounds.isEmpty() ? new THREE.Sphere() : bounds.getBoundingSphere(new THREE.Sphere());
    this.group.add(this.rubble);
  }

  /** [dev / QA] Draw calls and triangles of what the structures draw now (visible meshes; instanced = calls x 1, tris x count) */
  drawStats() {
    let calls = 0, triangles = 0;
    this.group.traverseVisible((o) => {
      if (!o.isMesh) return;
      const g = o.geometry;
      const tris = (g.index ? g.index.count : g.getAttribute('position').count) / 3;
      const n = o.isInstancedMesh ? o.count : 1;
      if (n <= 0) return;
      calls++;
      triangles += tris * n;
    });
    return { calls, triangles: Math.round(triangles) };
  }

  /**
   * [C126] Assembly zones (sim.shop.zones): a flat ring on the ground per zone, coloured by its state for the viewer -
   * free zone of the own team, the viewer's own zone (pulsing), taken by another own mech (grey), the other team's (faint).
   * Shared materials per state, one ring geometry per distinct radius (a map has 8 zones of one radius).
   */
  #buildZones(arena, seg) {
    this.zones = [];
    const S = this.sim.shop;
    if (!S) return;
    const Z = STEELFRONT_SHOP_VIEW;
    const segments = seg === this.cfg.segmentsLow ? Math.max(this.cfg.segmentsLow, Math.round(Z.ringSegments / 4)) : Z.ringSegments;
    const own = this.sim.player.team;
    const colors = this.cfg.teamColors;
    const mat = (color, opacity) => new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false,
      side: THREE.DoubleSide });
    this.zoneMats = {
      free: mat(colors[own % colors.length], Z.opacity),
      mine: mat(colors[own % colors.length], Z.ownedOpacity),
      taken: mat(Z.takenColor, Z.opacity),
      enemy: mat(colors[(own + 1) % colors.length], Z.enemyOpacity),
    };
    this.zoneGeos = new Map();
    for (let z = 0; z < S.zones.length; z++) {
      const Q = S.zones[z];
      if (!(Q.r > 0)) { this.zones.push(null); continue; }
      let geo = this.zoneGeos.get(Q.r);
      if (!geo) {
        geo = new THREE.RingGeometry(Math.max(0, Q.r - Z.ringWidth), Q.r, segments);
        geo.rotateX(-Math.PI / 2);
        this.zoneGeos.set(Q.r, geo);
      }
      const mesh = new THREE.Mesh(geo, Q.team === own ? this.zoneMats.free : this.zoneMats.enemy);
      mesh.position.set(Q.x, groundAt(arena, Q.x, Q.z) + Z.lift, Q.z);
      mesh.renderOrder = 1;
      this.group.add(mesh);
      this.zones.push({ mesh, team: Q.team, state: -2, x: Q.x, z: Q.z, r: Q.r });   // [C131] x / z / r: the bay model
    }
    this.zonePulse = 0;
  }

  /** [C126] Per frame: each zone's material by its owner (changed only on a change), the own zone pulses */
  #updateZones(dt) {
    const S = this.sim.shop;
    if (!S || this.zones.length === 0) return;
    const Z = STEELFRONT_SHOP_VIEW;
    const me = this.sim.playerIndex;
    const own = this.sim.player.team;
    let mine = false;
    for (let z = 0; z < this.zones.length; z++) {
      const it = this.zones[z];
      if (!it) continue;
      const o = S.owner[z];
      const state = it.team !== own ? -1 : o < 0 ? 0 : o === me ? 1 : 2;   // -1 enemy, 0 free, 1 mine, 2 taken
      if (state === 1) mine = true;
      if (state === it.state) continue;
      it.state = state;
      const M = this.zoneMats;
      it.mesh.material = state === -1 ? M.enemy : state === 0 ? M.free : state === 1 ? M.mine : M.taken;
    }
    if (mine && Z.pulseSeconds > 0) {
      this.zonePulse = (this.zonePulse + dt / Z.pulseSeconds) % 1;
      this.zoneMats.mine.opacity = Z.ownedOpacity * (1 - Z.pulseShare * 0.5 * (1 + Math.cos(this.zonePulse * Math.PI * 2)));
    }
  }

  /** The meshes of one structure (sizes from its data type; positions from the map) */
  #build(s, arena) {
    const cfg = this.cfg;
    const t = s.type;
    const root = new THREE.Group();
    const gy = groundAt(arena, s.x, s.z);
    root.position.set(s.x, gy, s.z);
    root.rotation.y = s.yaw;
    this.group.add(root);
    const paint = this.teamMats[s.team % this.teamMats.length];
    const core = s.kind === SF_KIND.CORE;
    const body = new THREE.Mesh(core ? this.cylGeo : this.boxGeo, paint);
    body.scale.set(t.w, t.h, t.d);
    root.add(body);
    let head = null, barrel = null, glow = null, shell = null;
    if (s.kind === SF_KIND.TOWER) {
      const k = cfg.towerHeadScale;
      head = new THREE.Group();
      head.position.y = t.h;
      root.add(head);
      const block = new THREE.Mesh(this.boxGeo, this.darkMat);
      block.scale.set(t.w * k, cfg.towerBarrel.height * cfg.towerHeadHeightShare, t.d * k);
      head.add(block);
      barrel = new THREE.Mesh(this.barrelGeo, this.darkMat);
      barrel.position.y = cfg.towerBarrel.height;
      head.add(barrel);
    } else if (s.kind === SF_KIND.GENERATOR) {
      glow = new THREE.Mesh(this.cylGeo, this.glowMat);
      const G = cfg.generatorCore;
      glow.scale.set(t.w * G.widthShare, t.h * G.heightShare, t.d * G.widthShare);
      glow.position.y = t.h;
      root.add(glow);
    } else if (core) {   // [C131] the shell is no child of root: it stays when the model replaces the temporary shape
      shell = new THREE.Mesh(this.shellGeo, this.shellMat);
      const k = cfg.protectedScale;
      shell.scale.set(t.w * k, t.h * k, t.d * k);
      shell.position.set(s.x, gy + t.h / 2, s.z);
      shell.rotation.y = s.yaw;
      this.group.add(shell);
    }
    return { s, root, body, paint, head, glow, shell, barrel, alive: true, fall: 0, flash: 0, hitTick: -1, yaw: s.aimYaw,
      gy, batch: null };   // [C131] gy = ground height, batch = the model batch once loaded
  }

  /** A simulation event of this tick (only the Steelfront ones and SHOT_SPENT are read) */
  onEvent(e) {
    const fx = this.effects;
    const n = this.cfg.sparks;
    if (e.type === EV.SHOT_SPENT) fx?.spentShot(e.x, e.y, e.z, e.u, e.c, e.v);
    else if (e.type === EV.SF_HIT) fx?.burst(e.x, e.y, e.z, n.hit);
    else if (e.type === EV.SF_DESTROYED) fx?.burst(e.x, e.y, e.z, n.destroy);
    else if (e.type === EV.SF_FIRE) fx?.burst(e.x, e.y, e.z, n.fire);
  }

  /** Per frame: falls, flashes, barrels, shells (the state is read from the structures: host and mirror alike) */
  update(dt, alpha = null, camera = null) {
    const cfg = this.cfg;
    const sim = this.sim;
    for (let i = 0; i < this.items.length; i++) {
      const it = this.items[i];
      const s = it.s;
      const temp = !it.batch;   // [C131] a model draws it: the hidden temporary shape is left alone
      if (s.alive !== it.alive) {
        it.alive = s.alive;
        it.fall = s.alive ? 0 : cfg.fallSeconds;
        if (temp) {
          it.body.material = s.alive ? it.paint : this.rubbleMat;
          it.body.scale.y = s.type.h;
          if (it.head) it.head.visible = s.alive;
          if (it.glow) it.glow.visible = s.alive;
        }
        if (!s.alive && it.shell) it.shell.visible = false;
      }
      if (it.fall > 0) {   // sinks from its height to the rubble height
        it.fall = Math.max(0, it.fall - dt);
        const k = cfg.fallSeconds > 0 ? it.fall / cfg.fallSeconds : 0;
        if (temp) it.body.scale.y = s.type.rubbleHeight + (s.type.h - s.type.rubbleHeight) * k;
      }
      if (!s.alive) continue;
      if (s.hitTick !== it.hitTick) {
        if (it.hitTick >= 0 || s.hitTick >= 0) it.flash = cfg.hitFlashSeconds;
        it.hitTick = s.hitTick;
      }
      if (it.flash > 0) {
        it.flash -= dt;
        if (temp) it.body.material = it.flash > 0 ? this.flashMat : it.paint;
      }
      if (temp && it.head) {   // the barrel faces the aim (world yaw; the root carries the structure's own yaw)
        it.head.rotation.y = s.aimYaw - s.yaw;
      }
      if (it.shell) it.shell.visible = !coreExposed(sim, s.team);
    }
    this.#updateZones(dt);   // [C126]
    this.#updateBatches();   // [C131]
    // [C142] fog of war (the minimap's vision; its rays here only when the minimap did not cast them this frame), HP bars
    // [C142 round 2] the frame (tick share, camera) from the caller when it passes it - a match without waves has no
    // VehiclesView to set it (ArenaView: steelfront.update(dt, alpha, camera))
    if (camera) this.fog.setFrame(alpha ?? 1, camera);
    const d = STEELFRONT_MINIMAP.byDensity[effectDensity()] ?? STEELFRONT_MINIMAP.byDensity.full;
    this.fog.update(dt, d.rays);
    this.bars.update();
    this.mist?.update(dt, camera);   // [C151] sight map every few frames, the wall round the camera
  }

  /** New round: whole structures (read again from the simulation) */
  reset() {
    this.fog.reset();   // [C142] every enemy hidden until seen
    this.mist?.reset();   // [C151]
    for (const it of this.items) {
      it.alive = !it.s.alive;   // forces the first update to apply the state
      it.fall = 0;
      it.flash = 0;
      it.hitTick = it.s.hitTick;
      it.body.material = it.paint;
      it.body.scale.y = it.s.type.h;
    }
    for (const b of this.batches) b.dirty = true;   // [C131] the instances are written again
    this.update(0);
    for (const it of this.items) { it.fall = 0; it.body.scale.y = it.s.alive ? it.s.type.h : it.s.type.rubbleHeight; }
    for (const b of this.batches) b.dirty = true;   // [C131] already destroyed ones stand sunk at once (no fall)
    this.#updateBatches();
  }

  dispose() {
    this.disposed = true;   // [C131] a model load finishing later builds nothing
    this.bars?.dispose();   // [C142]
    this.bars = null;
    this.mist?.dispose();   // [C151] the scene fog back, wall + texture freed
    this.mist = null;
    this.scene.remove(this.group);
    for (const b of this.batches) for (const mesh of b.meshes) mesh.dispose();   // [C131] instance buffers
    for (const g of this.modelGeos) g.dispose();
    for (const m of this.modelMats) m.dispose();
    for (const t of this.modelTextures) t.dispose();
    this.batches = [];
    this.modelGeos = [];
    this.modelMats = [];
    this.modelTextures.clear();
    this.teamMatCache?.clear();
    this.rubble?.dispose();   // [C131 round C] rubble heaps
    this.rubbleGeo?.dispose();
    this.rubbleHeapMat?.dispose();
    this.rubble = null;
    for (const g of [this.boxGeo, this.cylGeo, this.barrelGeo, this.shellGeo]) g.dispose();
    for (const m of [...this.teamMats, this.rubbleMat, this.flashMat, this.glowMat, this.darkMat, this.shellMat]) m.dispose();
    if (this.zoneMats) for (const m of Object.values(this.zoneMats)) m.dispose();   // [C126]
    if (this.zoneGeos) for (const g of this.zoneGeos.values()) g.dispose();
    this.zones = [];
    this.items = [];
  }
}
