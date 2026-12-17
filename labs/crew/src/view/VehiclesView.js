// STEEL MEN: Crew - campaign vehicles in the scene (block C95, campaign K6; models C102): the approved RTS unit GLB of
// each vehicle type (data/balance.json vehicles.bodies model / race -> models/rts/units/<Id><Race>.glb, src/view/unitGlb.js)
// at the simulation's vehicles (sim.vehicles, read only, interpolated with prev* like the mechs): the turret turned to the
// simulation's turretYaw, wheels / tracks by the distance driven, clips idle / move / hover, fire on a shot, hit, deploy
// of artillery, destroy at death (wreck: dark, held vehicles.rules.wreckSeconds, then sunk and hidden), team paint by the
// GLB's team mask in the mechs' team colours, LOD by the camera distance (graphics effect density), sparks / smoke of hits
// and destruction (EffectsView), the GLB impact of the shooter's weapon (WeaponFx).
// Shared: every GLB is loaded and prepared once (UnitGlbAssets), instances share geometries and team paint; the fallback
// boxes share one geometry and three materials. No allocation per frame. dispose() removes everything it added.
//
//   const vv = new VehiclesView(scene, sim, { effects, teamColors });   // only when sim.vehicles
//   vv.update(dt, alpha, frozen, camera?);  vv.onEvent(e, fx);  vv.reset();  vv.compile(renderer, camera);  vv.dispose();
//   (camera: LOD distance; without it the camera of the last compile() call is used)
//   vehicleSide(sim, v, escortGroups) -> 'enemy' | 'ally' | 'escort' | 'neutral' (HUD markers)
//   vv.drawStats() -> { calls, triangles, glb, proxies } of what the vehicles draw now ([C142] dev / QA; GLB meshes on
//   layer 0 of visible tanks + the stand-in batches)
// [C142] Steelfront wave tanks (STEELFRONT_VEHICLES_VIEW): drawn as far as the mechs show (drawDistance / the scene fog's
// far), the GLB near (its LOD by distance), beyond proxyDistance[effect density] a stand-in: the lowest GLB LOD of the type
// merged into one geometry, one InstancedMesh per type for every far tank (team colour per instance); the model x
// waves.unitScale (data, C140); an enemy tank only while the own team sees it (steelfrontVision.js SteelfrontFog).
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { MODEL_ROOT_URL } from '../config.js';
import { VEHICLE_VIEW, UNIT_GLB } from '../config.js';   // [C95] [C102] src/config/vehicles.js
import { effectScale, effectDensity, mapShadowsOn, onGraphicsChange } from '../core/Graphics.js';
import { lerp, lerpAngle, DEG_TO_RAD } from '../sim/math.js';
import { EV, SURFACE } from '../sim/events.js';
import { OBJ } from '../sim/campaignPlan.js';
import { loadUnitManifest, unitGlbEntry, UnitGlbAssets, UnitGlbModel } from './unitGlb.js';   // [C102]
import { STEELFRONT_VEHICLES_VIEW } from '../config.js';   // [C124] re-exported from config/steelfront.js
import { steelfrontFogOf } from './steelfrontVision.js';    // [C142] fog of war

const _p = new THREE.Vector3();
const _cam = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _mat = new THREE.Matrix4();
const _one = new THREE.Vector3(1, 1, 1);
const _c = new THREE.Color();
const Y_AXIS = new THREE.Vector3(0, 1, 0);

/**
 * [C142] A plain copy of a GLB mesh geometry for the stand-in: Float32 position + normal (quantised / interleaved data
 * read out), indexed, moved by matrix m. Load time only.
 */
function plainGeometry(src, m) {
  const pos = src.getAttribute('position');
  const n = pos.count;
  const p = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { p[i * 3] = pos.getX(i); p[i * 3 + 1] = pos.getY(i); p[i * 3 + 2] = pos.getZ(i); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(p, 3));
  const nor = src.getAttribute('normal');
  if (nor) {
    const a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { a[i * 3] = nor.getX(i); a[i * 3 + 1] = nor.getY(i); a[i * 3 + 2] = nor.getZ(i); }
    g.setAttribute('normal', new THREE.BufferAttribute(a, 3));
  }
  const idx = new Uint32Array(src.index ? src.index.count : n);
  for (let i = 0; i < idx.length; i++) idx[i] = src.index ? src.index.getX(i) : i;
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.applyMatrix4(m);
  if (!nor) g.computeVertexNormals();
  return g;
}

/** Groups an escort / defend objective protects (plan group indices) - their units get the escort marker */
export function escortGroups(plan) {
  const out = new Set();
  for (const o of plan?.objectives ?? []) {
    if (o.type === OBJ.ESCORT || o.type === OBJ.DEFEND) for (const g of o.groups) out.add(g);
  }
  return out;
}

/** HUD side of vehicle v for the player: escort (a protected group's unit), ally, neutral or enemy */
export function vehicleSide(sim, v, escort) {
  if (escort.has(v.group)) return 'escort';
  if (v.neutral) return 'neutral';
  return v.team === sim.player.team ? 'ally' : 'enemy';
}

export class VehiclesView {
  /**
   * @param {THREE.Scene} scene
   * @param {object} sim  ArenaSim with sim.vehicles
   * @param {{ effects: object, library?: object|null, teamColors?: number[]|null, cfg?: object, rootUrl?: string }} opts
   *   effects = EffectsView (sparks, smoke, weaponFx); library = unused since C102 (the GLB paints its own team colour);
   *   teamColors = MECH_VIEW.modelTeamColors
   */
  // [C136] sidePaint = teamColors are the campaign mission sides' colours (data/campaign/sides.json): neutral bands painted too
  constructor(scene, sim, { effects, library = null, teamColors = null, sidePaint = false, cfg = VEHICLE_VIEW, rootUrl = MODEL_ROOT_URL }) {
    this.scene = scene;
    this.sim = sim;
    this.effects = effects;
    this.library = library;
    this.teamColors = teamColors;
    this.sidePaint = sidePaint === true;   // [C136]
    this.cfg = cfg;
    this.rootUrl = rootUrl;
    this.disposed = false;
    this.assets = new UnitGlbAssets(rootUrl);   // [C102] templates + team paint of this view
    this.camera = null;                          // LOD distance (update's camera, else the last compile's)
    this.group = new THREE.Group();
    this.group.name = 'vehicles';
    scene.add(this.group);
    this.boxGeo = new THREE.BoxGeometry(1, 1, 1);
    this.boxGeo.translate(0, 0.5, 0);   // unit box standing on y = 0
    this.hullMat = new THREE.MeshStandardMaterial({ color: cfg.fallbackColor, roughness: cfg.fallbackRoughness, metalness: cfg.fallbackMetalness });
    this.turretMat = new THREE.MeshStandardMaterial({ color: cfg.fallbackTurretColor, roughness: cfg.fallbackRoughness, metalness: cfg.fallbackMetalness });
    this.wreckMat = new THREE.MeshStandardMaterial({ color: cfg.wreckColor, roughness: cfg.wreckRoughness, metalness: cfg.wreckMetalness });
    this.shadows = cfg.castShadow && mapShadowsOn();
    this.time = 0;
    this.compiled = false;   // [C95 QA] compile() done
    // [C124] Steelfront wave pool (up to ~80 tanks): [C142] far tanks as instanced stand-ins, enemies under the fog of war
    // (STEELFRONT_VEHICLES_VIEW); the campaign draws every vehicle as before. Its team paint is the slot's team (fixed per
    // pool slot).
    // [C124 round 3] wave tanks also: shadows only near the camera, wrecks without shadow at the lowest LOD and short.
    this.cull = sim.vehicles.waves ? STEELFRONT_VEHICLES_VIEW : null;
    // [C142] wave tanks: the fog of war, the model scale (waves.unitScale), the far stand-ins (one batch per template)
    this.fog = this.cull ? steelfrontFogOf(sim) : null;
    this.unitScale = 1;
    this.proxies = new Map();   // template -> { mesh: InstancedMesh, geo, count } (null = no usable geometry)
    this.proxyList = [];        // the same batches (no iterator per frame)
    this.proxyMat = this.cull ? new THREE.MeshLambertMaterial({ color: 0xffffff }) : null;
    this.proxyWreck = new THREE.Color(this.cull?.proxyWreckColor ?? 0);
    // [C97] aircraft (v.air) are drawn by AircraftView
    this.items = sim.vehicles.list.filter((v) => !v.air).map((v) => this.#createItem(v));
    this.byIndex = [];   // [C102] simulation vehicle index -> item (events)
    for (const it of this.items) this.byIndex[it.v.index] = it;
    if (this.cull) this.#initUnitScale();
    this.offGraphics = onGraphicsChange(() => this.#applyShadows());
    this.reset();
  }

  /**
   * [C142] waves.unitScale (data/steelfront.json, C140): only sim.vehicles.waves.unitScale - the same number the simulation
   * shrank the collision by (round 2: no data-file fallback, model and collision must never differ); missing / bad = 1
   */
  #initUnitScale() {
    const s = this.sim.vehicles.waves.unitScale;
    this.#applyUnitScale(Number.isFinite(s) && s > 0 ? s : 1);
  }

  #applyUnitScale(k) {
    this.unitScale = k;
    for (const it of this.items) { it.wrap.scale.setScalar(it.v.def.scale * k); it.wrap.updateMatrix(); }
  }

  /**
   * [C142] The far stand-in of a template: its lowest LOD (the level setLod(2) draws), glow parts out, merged into one
   * geometry in the GLB root's space (rest pose), drawn by one InstancedMesh for every tank of that template. Load time.
   */
  #proxyFor(tpl) {
    if (this.proxies.has(tpl)) return this.proxies.get(tpl);
    let level = 2;
    while (level > 0 && !(tpl.lodCount?.[level] > 0)) level--;
    tpl.scene.updateMatrixWorld(true);
    const geos = [];
    tpl.scene.traverse((o) => {
      if (!o.isMesh || (o.userData.glbLod ?? 0) !== level || o.userData.glbRole === 'glow') return;
      geos.push(plainGeometry(o.geometry, o.matrixWorld));
    });
    let geo = geos.length === 1 ? geos[0] : geos.length ? mergeGeometries(geos, false) : null;
    if (geos.length > 1) for (const g of geos) g.dispose();
    let proxy = null;
    if (geo) {
      geo.computeBoundingSphere();
      const mesh = new THREE.InstancedMesh(geo, this.proxyMat, Math.max(1, this.sim.vehicles.list.length));
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.setColorAt(0, _c.setRGB(1, 1, 1));   // instance colours on (compiled with them)
      mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
      mesh.count = 0;
      mesh.visible = false;
      mesh.frustumCulled = false;   // the instances span the map
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.name = `vehicleProxy:${tpl.file}`;
      this.group.add(mesh);
      proxy = { mesh, geo, count: 0 };
      this.proxyList.push(proxy);
    } else console.warn(`[VehiclesView] ${tpl.file}: no stand-in geometry, the GLB is drawn at every distance`);
    this.proxies.set(tpl, proxy);
    return proxy;
  }

  /** [C142] One far tank into its stand-in batch: the root pose x the GLB wrap (turn, scale); team colour or wreck */
  #drawProxy(it, x, y, z, yaw, dead) {
    const p = it.proxy;
    _q.setFromAxisAngle(Y_AXIS, yaw);
    _mat.compose(_p.set(x, y, z), _q, _one).multiply(it.wrap.matrix);
    p.mesh.setMatrixAt(p.count, _mat);
    p.mesh.setColorAt(p.count, dead ? this.proxyWreck : it.proxyColor);
    p.count++;
  }

  /**
   * [dev / QA, C142] Draw calls and triangles of the vehicles now: GLB meshes of visible tanks [round 2: only those in the
   * camera's view frustum, as the renderer culls them] + stand-in batches (a batch = 1 call; proxies = its instances in
   * view). Shadow passes are not counted. Without a camera everything visible counts.
   */
  drawStats() {
    let calls = 0, triangles = 0, glb = 0, proxies = 0;
    const cam = this.camera;
    const frustum = cam ? new THREE.Frustum().setFromProjectionMatrix(
      new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse)) : null;   // dev only: allocates
    const at = new THREE.Vector3();
    const m = new THREE.Matrix4();
    this.group.updateMatrixWorld(true);
    this.group.traverseVisible((o) => {
      if (!o.isMesh || !o.layers.isEnabled(0)) return;
      const g = o.geometry;
      const tris = (g.index ? g.index.count : g.getAttribute('position').count) / 3;
      if (o.isInstancedMesh) {
        let n = 0;
        for (let i = 0; i < o.count; i++) {
          o.getMatrixAt(i, m);
          if (!frustum || frustum.containsPoint(at.setFromMatrixPosition(m))) n++;
        }
        if (n <= 0) return;
        calls++;
        triangles += tris * n;
        proxies += n;
        return;
      }
      if (frustum && !frustum.intersectsObject(o)) return;
      calls++;
      triangles += tris;
      glb++;
    });
    return { calls, triangles: Math.round(triangles), glb, proxies };
  }

  /** One vehicle's scene objects: root (sim pose) -> fallback boxes + model wrap (filled once its GLBs loaded) */
  #createItem(v) {
    const def = v.def;
    const root = new THREE.Group();
    root.name = `vehicle_${v.index}`;
    const fallback = new THREE.Group();
    const hull = new THREE.Mesh(this.boxGeo, this.hullMat);
    const hb = def.hull;   // local (x right, z back): the root's rotation.y = yaw turns it like the simulation
    hull.scale.set(hb[3] - hb[0], hb[4] - hb[1], hb[5] - hb[2]);
    hull.position.set((hb[0] + hb[3]) / 2, hb[1], (hb[2] + hb[5]) / 2);
    fallback.add(hull);
    let fbPivot = null;
    if (def.turret) {
      fbPivot = new THREE.Group();
      fbPivot.position.z = def.turret.pivot;
      const tb = def.turret.box;
      const tm = new THREE.Mesh(this.boxGeo, this.turretMat);
      tm.scale.set(tb[3] - tb[0], tb[4] - tb[1], tb[5] - tb[2]);
      tm.position.set((tb[0] + tb[3]) / 2, tb[1], (tb[2] + tb[5]) / 2);
      fbPivot.add(tm);
      fallback.add(fbPivot);
    }
    root.add(fallback);
    const wrap = new THREE.Group();   // the GLB: turned to face -Z, in GLB units x the type's scale (m)
    wrap.rotation.y = this.cfg.modelYaw;
    wrap.scale.setScalar(def.scale * this.unitScale);   // [C142] wave tanks x waves.unitScale (set again once read)
    wrap.updateMatrix();   // [C142] the stand-in reads wrap.matrix
    root.add(wrap);
    this.group.add(root);
    const color = this.#teamColor(v);
    const item = { v, root, fallback, fbPivot, wrap, model: null, wreck: false, wreckTime: 0, color,
      settled: false, shadow: false,
      proxy: null,   // [C142] the stand-in batch of its template (wave tanks with a loaded GLB)
      proxyColor: this.cull ? new THREE.Color(color).multiplyScalar(this.cull.proxyShade) : null };
    this.#loadModel(item);
    return item;
  }

  #teamColor(v) {
    const c = this.teamColors?.[v.team];
    return c !== undefined && c !== null && (!v.neutral || this.sidePaint) ? c : this.cfg.neutralColor;   // [C136] side colours
  }

  /** [C102] The type's GLB (manifest id + race of its body, def.model / def.modelRace); the boxes stay on failure */
  async #loadModel(item) {
    try { await this.#buildModel(item); } finally { item.settled = true; }   // [C95 QA] compile() waits for every item
  }

  async #buildModel(item) {
    const def = item.v.def;
    const manifest = await loadUnitManifest(this.rootUrl);
    if (this.disposed) return;
    const entry = unitGlbEntry(manifest, def.model, def.modelRace);
    if (!entry) { if (manifest) console.warn(`[VehiclesView] no GLB for ${def.id} (${def.model} ${def.modelRace})`); return; }
    const tpl = await this.assets.template(entry);
    if (this.disposed || !tpl) return;
    const model = new UnitGlbModel(tpl, this.assets, { teamColor: item.color });
    // [C124 round 3] wave tanks: shadows per distance in update() (item.shadow), start without
    item.shadow = this.cull ? false : this.shadows;
    model.setCastShadow(item.shadow);
    item.wrap.add(model.root);
    item.model = model;
    if (this.cull) item.proxy = this.#proxyFor(tpl);   // [C142] far stand-in
    item.fallback.visible = false;
    if (item.wreck) { model.playDestroy(); model.setWreck(true); }   // died while loading: straight to the wreck
  }

  #applyShadows() {
    const on = this.cfg.castShadow && mapShadowsOn();
    if (on === this.shadows) return;
    this.shadows = on;
    if (this.cull) return;   // [C124 round 3] wave tanks: update() sets each one's shadow by distance
    for (const it of this.items) { it.shadow = on; it.model?.setCastShadow(on); }
  }

  /** [C124 round 3] A wave tank's shadow on / off (only on a change: setCastShadow walks its meshes) */
  #setShadow(item, on) {
    if (item.shadow === on || !item.model) return;
    item.shadow = on;
    item.model.setCastShadow(on);
  }

  /** Wreck look on / off: the GLB plays 'destroy' and darkens; the fallback boxes take the dark material */
  #setWreck(item, on) {
    item.wreck = on;
    if (item.model) {
      if (on) { item.model.playDestroy(); item.model.setWreck(true); } else item.model.reset();
    }
    const fb = item.fallback;
    fb.children[0].material = on ? this.wreckMat : this.hullMat;
    if (item.fbPivot) item.fbPivot.children[0].material = on ? this.wreckMat : this.turretMat;
  }

  /** New round: every vehicle whole (the simulation decides who is shown) */
  reset() {
    this.time = 0;
    for (const it of this.items) {
      if (it.wreck) this.#setWreck(it, false);
      else it.model?.reset();
      it.wreckTime = 0;
    }
    this.update(0, 1, true);
  }

  /**
   * Per frame: poses from the simulation (alpha = tick share), turret, wheels, clips, LOD, hover bob, wrecks.
   * frozen = paused (no bob / clip time). camera (optional) = LOD distance; else the camera of the last compile().
   */
  update(dt, alpha, frozen = false, camera = null) {
    const c = this.cfg;
    if (camera) this.camera = camera;
    if (!frozen) this.time += dt;
    const step = frozen ? 0 : dt;
    // [C124 round 3] wave tanks: a short wreck (STEELFRONT_VEHICLES_VIEW.wreckSeconds); the campaign keeps its rules
    const wreckSeconds = this.cull ? this.cull.wreckSeconds : this.sim.vehicles.rules.wreckSeconds;
    const sinkEnd = wreckSeconds + UNIT_GLB.wreckSinkSeconds;
    const bob = c.hoverBob * effectScale();
    const simDt = this.sim.dt;
    if (this.camera) _cam.setFromMatrixPosition(this.camera.matrixWorld);
    // [C142] wave tanks: drawn up to drawDistance / the scene fog's far (as the mechs show), the GLB within proxyD, beyond
    // it the instanced stand-in; an enemy only while the own team sees it (fog of war)
    const S = this.cull;
    const fog = this.fog;
    if (fog) fog.setFrame(alpha, this.camera);
    const fogFar = this.scene.fog?.far;
    const drawD = S && this.camera ? Math.min(S.drawDistance, fogFar > 0 ? fogFar : S.drawDistance) : 0;
    const proxyD = S && this.camera ? (S.proxyDistance[effectDensity()] ?? S.proxyDistance.full) : 0;
    const shadowD = S && this.camera && this.shadows ? S.shadowDistance * effectScale() : 0;   // [C124 round 3]
    for (let k = 0; k < this.proxyList.length; k++) this.proxyList[k].count = 0;
    for (let i = 0; i < this.items.length; i++) {
      const it = this.items[i];
      const v = it.v;
      const dead = !v.alive;
      if (v.offstage || (dead && v.deathTick < 0)) { it.root.visible = false; continue; }
      if (dead && !it.wreck) { this.#setWreck(it, true); it.wreckTime = 0; }
      else if (!dead && it.wreck) this.#setWreck(it, false);
      const m = it.model;
      if (dead) {
        it.wreckTime += step;
        // [C102] a GLB wreck holds wreckSeconds, then sinks (RTS wreckHold / wreckSink); the boxes vanish at wreckSeconds
        if (it.wreckTime >= (m ? sinkEnd : wreckSeconds)) { it.root.visible = false; continue; }
      }
      if (fog && !fog.unitShown(v.index)) { it.root.visible = false; continue; }   // [C142] fog of war
      const x = lerp(v.prevX, v.x, alpha);
      const z = lerp(v.prevZ, v.z, alpha);
      // [C124] Steelfront: beyond the draw distance not drawn at all (its clips wait)
      const d2 = (x - _cam.x) * (x - _cam.x) + (z - _cam.z) * (z - _cam.z);
      if (drawD > 0 && d2 > drawD * drawD) { it.root.visible = false; continue; }
      const yaw = lerpAngle(v.prevYaw, v.yaw, alpha);
      let y = v.y;
      if (v.def.hover && !dead && !(m && m.hasClip('hover'))) {
        y += c.hoverHeight + Math.sin((this.time * c.hoverBobHz + i * c.hoverPhaseStep) * Math.PI * 2) * bob;
      }
      if (dead) {
        if (!m) y -= c.wreckSink;
        else if (it.wreckTime > wreckSeconds) y -= UNIT_GLB.wreckSinkDepth * Math.min(1, (it.wreckTime - wreckSeconds) / UNIT_GLB.wreckSinkSeconds);
      }
      // [C142] far: the stand-in batch instead of the GLB (its clips wait, as beyond the old cull)
      if (it.proxy && proxyD > 0 && d2 > proxyD * proxyD) {
        it.root.visible = false;
        this.#drawProxy(it, x, y, z, yaw, dead);
        continue;
      }
      it.root.visible = true;
      // [C124 round 3] a wave tank casts a shadow only near the camera and never as a wreck
      if (S) this.#setShadow(it, !dead && d2 < shadowD * shadowD);
      it.root.position.set(x, y, z);
      it.root.rotation.set(dead && !m ? c.wreckTiltDeg * DEG_TO_RAD : 0, yaw, 0);
      const ty = lerpAngle(v.prevTurretYaw, v.turretYaw, alpha) - yaw;
      if (it.fbPivot) it.fbPivot.rotation.y = ty;
      if (m) {
        if (!dead) {
          m.setTurretYaw(ty);
          // ground speed of the last tick (m/s) -> GLB units / s (wheels, tracks, move loop, deploy)
          const speed = frozen || simDt <= 0 ? 0 : Math.hypot(v.x - v.prevX, v.z - v.prevZ) / simDt;
          m.setMotion(speed / (v.def.scale * (S ? this.unitScale : 1)), step);   // [C142] the model's own scale
        }
        if (this.cull && dead) m.setLod(this.cull.wreckLod);   // [C124 round 3] a wave tank's wreck: the lowest LOD
        // [C142 round 2] a wave tank: its LOD at distance x lodDistanceShare (the model is unitScale small)
        else if (this.camera) m.updateLod(Math.hypot(x - _cam.x, y - _cam.y, z - _cam.z) * (S ? S.lodDistanceShare : 1));
        m.tick(step);
      }
    }
    // [C142] the stand-in batches: written this frame (count 0 = hidden)
    for (let k = 0; k < this.proxyList.length; k++) {
      const p = this.proxyList[k];
      if (!p) continue;
      p.mesh.count = p.count;
      p.mesh.visible = p.count > 0;
      if (p.count > 0) { p.mesh.instanceMatrix.needsUpdate = true; p.mesh.instanceColor.needsUpdate = true; }
    }
  }

  /** [C102] The GLB model of simulation vehicle i while it lives (null = boxes / not this view's / wreck) */
  #modelOf(i) {
    const it = this.byIndex[i];
    return it && !it.wreck ? it.model : null;
  }

  /** Simulation events of the vehicles (EV.VEHICLE_*) */
  onEvent(e, fx) {
    switch (e.type) {
      case EV.VEHICLE_FIRE: {
        // [C102] the GLB's fire clip (flash / recoil); the sparks at its muzzle socket (else the simulation's muzzle)
        const m = this.#modelOf(e.a);
        m?.fire(e.b, e.c === 1);
        const at = m && m.muzzleWorld(e.b, _p);
        this.effects.burst(at ? _p.x : e.x, at ? _p.y : e.y, at ? _p.z : e.z, Math.round(fx.sparksPerEnemyShot * this.cfg.fireSparkShare));
        break;
      }
      case EV.VEHICLE_HIT:
        this.#modelOf(e.a)?.hit();   // [C102] the 'hit' shake
        this.effects.burstWith(e.x, e.y, e.z, Math.round(fx.sparksPerHit * this.cfg.hitSparkShare),
          this.effects.weaponFx?.impact(e.x, e.y, e.z, e.d, SURFACE.VEHICLE) === true);
        break;
      case EV.VEHICLE_DESTROYED: {
        const c = this.cfg;
        this.effects.burst(e.x, e.y, e.z, Math.round(fx.sparksPerWreck * c.wreckSparkShare));
        this.effects.smoke(e.x, e.y, e.z, c.wreckSmoke, c.wreckSmokeSize);
        break;
      }
      default: break;
    }
  }

  /**
   * [C95 QA] Once every vehicle's model has loaded (or failed): compiles the shaders of all of them, the hidden ones
   * (offstage until a trigger spawns them, Z1 ambushes) shown for the compile only - their first appearance does not
   * stall the frame (QA: 3 FPS at Z1's first ambush). ArenaView.draw calls it every frame until done (cheap check).
   */
  compile(renderer, camera) {
    if (this.compiled || this.disposed) return;
    for (let i = 0; i < this.items.length; i++) if (!this.items[i].settled) return;
    this.compiled = true;
    this.camera ??= camera;   // [C102] LOD distance until update() gets a camera
    const shown = this.items.map((it) => it.root.visible);   // once
    for (const it of this.items) { it.root.visible = true; it.model?.showAllLods(true); }   // [C102] every LOD level
    const proxyShown = this.proxyList.map((p) => p.mesh.visible);   // [C142] the stand-ins too
    for (const p of this.proxyList) p.mesh.visible = true;
    // the whole scene: its lights are part of the shader key ([C95 QA] coordinator: comment moved off the try line)
    try { renderer.compile(this.scene, camera); } catch (err) { console.warn('[VehiclesView] compile:', err); } finally {
      this.items.forEach((it, i) => { it.root.visible = shown[i]; it.model?.showAllLods(false); });
      this.proxyList.forEach((p, i) => { p.mesh.visible = proxyShown[i]; });
    }
  }

  dispose() {
    this.disposed = true;
    this.offGraphics?.();
    this.offGraphics = null;
    for (const it of this.items) it.model?.dispose();   // [C102] team paint users, mixers
    this.scene.remove(this.group);
    this.group.clear();
    this.boxGeo.dispose();
    this.hullMat.dispose();
    this.turretMat.dispose();
    this.wreckMat.dispose();
    for (const p of this.proxyList) { p.mesh.dispose(); p.geo.dispose(); }   // [C142] stand-ins
    this.proxyList.length = 0;
    this.proxies.clear();
    this.proxyMat?.dispose();
    this.assets.dispose();   // [C102] templates (geometries, materials, textures), paint / wreck copies; late loads too
    this.items.length = 0;
  }
}
