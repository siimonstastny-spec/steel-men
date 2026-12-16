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
import * as THREE from 'three';
import { MODEL_ROOT_URL } from '../config.js';
import { VEHICLE_VIEW, UNIT_GLB } from '../config.js';   // [C95] [C102] src/config/vehicles.js
import { effectScale, mapShadowsOn, onGraphicsChange } from '../core/Graphics.js';
import { lerp, lerpAngle, DEG_TO_RAD } from '../sim/math.js';
import { EV, SURFACE } from '../sim/events.js';
import { OBJ } from '../sim/campaignPlan.js';
import { loadUnitManifest, unitGlbEntry, UnitGlbAssets, UnitGlbModel } from './unitGlb.js';   // [C102]
import { STEELFRONT_VEHICLES_VIEW } from '../config.js';   // [C124] re-exported from config/steelfront.js
import { clamp } from '../sim/math.js';

const _p = new THREE.Vector3();
const _cam = new THREE.Vector3();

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
    // [C124] Steelfront wave pool (up to ~80 tanks): far tanks are not drawn (STEELFRONT_VEHICLES_VIEW x graphics); the
    // campaign draws every vehicle as before. Its team paint is the slot's team (fixed per pool slot).
    // [C124 round 3] wave tanks also: shadows only near the camera, wrecks without shadow at the lowest LOD and short.
    this.cull = sim.vehicles.waves ? STEELFRONT_VEHICLES_VIEW : null;
    // [C97] aircraft (v.air) are drawn by AircraftView
    this.items = sim.vehicles.list.filter((v) => !v.air).map((v) => this.#createItem(v));
    this.byIndex = [];   // [C102] simulation vehicle index -> item (events)
    for (const it of this.items) this.byIndex[it.v.index] = it;
    this.offGraphics = onGraphicsChange(() => this.#applyShadows());
    this.reset();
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
    wrap.scale.setScalar(def.scale);
    root.add(wrap);
    this.group.add(root);
    const item = { v, root, fallback, fbPivot, wrap, model: null, wreck: false, wreckTime: 0, color: this.#teamColor(v),
      settled: false, shadow: false };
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
    const cullD = this.cull && this.camera ? this.cull.cullDistance * clamp(effectScale(), this.cull.cullMinShare, 1) : 0;
    const shadowD = this.cull && this.camera && this.shadows ? this.cull.shadowDistance * effectScale() : 0;   // [C124 round 3]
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
      const x = lerp(v.prevX, v.x, alpha);
      const z = lerp(v.prevZ, v.z, alpha);
      // [C124] Steelfront: beyond the cull distance not drawn at all (its clips wait)
      const d2 = (x - _cam.x) * (x - _cam.x) + (z - _cam.z) * (z - _cam.z);
      if (cullD > 0 && d2 > cullD * cullD) { it.root.visible = false; continue; }
      it.root.visible = true;
      // [C124 round 3] a wave tank casts a shadow only near the camera and never as a wreck
      if (this.cull) this.#setShadow(it, !dead && d2 < shadowD * shadowD);
      const yaw = lerpAngle(v.prevYaw, v.yaw, alpha);
      let y = v.y;
      if (v.def.hover && !dead && !(m && m.hasClip('hover'))) {
        y += c.hoverHeight + Math.sin((this.time * c.hoverBobHz + i * c.hoverPhaseStep) * Math.PI * 2) * bob;
      }
      if (dead) {
        if (!m) y -= c.wreckSink;
        else if (it.wreckTime > wreckSeconds) y -= UNIT_GLB.wreckSinkDepth * Math.min(1, (it.wreckTime - wreckSeconds) / UNIT_GLB.wreckSinkSeconds);
      }
      it.root.position.set(x, y, z);
      it.root.rotation.set(dead && !m ? c.wreckTiltDeg * DEG_TO_RAD : 0, yaw, 0);
      const ty = lerpAngle(v.prevTurretYaw, v.turretYaw, alpha) - yaw;
      if (it.fbPivot) it.fbPivot.rotation.y = ty;
      if (m) {
        if (!dead) {
          m.setTurretYaw(ty);
          // ground speed of the last tick (m/s) -> GLB units / s (wheels, tracks, move loop, deploy)
          const speed = frozen || simDt <= 0 ? 0 : Math.hypot(v.x - v.prevX, v.z - v.prevZ) / simDt;
          m.setMotion(speed / v.def.scale, step);
        }
        if (this.cull && dead) m.setLod(this.cull.wreckLod);   // [C124 round 3] a wave tank's wreck: the lowest LOD
        else if (this.camera) m.updateLod(Math.hypot(x - _cam.x, y - _cam.y, z - _cam.z));
        m.tick(step);
      }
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
    // the whole scene: its lights are part of the shader key ([C95 QA] coordinator: comment moved off the try line)
    try { renderer.compile(this.scene, camera); } catch (err) { console.warn('[VehiclesView] compile:', err); } finally {
      this.items.forEach((it, i) => { it.root.visible = shown[i]; it.model?.showAllLods(false); });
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
    this.assets.dispose();   // [C102] templates (geometries, materials, textures), paint / wreck copies; late loads too
    this.items.length = 0;
  }
}
