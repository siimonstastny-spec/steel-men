// STEEL MEN: Crew - campaign aircraft in the scene (block C97, campaign K7; models C102): the approved RTS unit GLB of each
// aircraft type (data/balance.json aircraft.bodies model / race -> models/rts/units/<Id><Race>.glb, src/view/unitGlb.js)
// at the simulation's aircraft (sim.vehicles.list entries with air, read only, interpolated with prev* incl. the height),
// banked by the simulation's turn (v.bank) and pitched by its climb (v.pitch), clips fly / fire / hit, the bomb bay
// (bay_open -> bomb_drop -> bay_close) of bombers, team paint by the GLB's team mask in the mechs' team colours, LOD by the
// camera distance, engine glow (additive sprites at the fx_exhaust sockets, by the graphics' effect density), smoke trails
// of damaged / falling ones, the spin and 'burn' clip of a falling wreck, the crash ('crash' clip, EffectsView sparks +
// smoke) and the wreck on the ground (dark, held vehicles.rules.wreckSeconds, then sunk and hidden).
// Shared: every GLB is loaded and prepared once (UnitGlbAssets), one fallback box geometry + material, one wreck material,
// one glow texture + material. No allocation per frame. dispose() removes everything it added. A flyby hook (onFlyby) is
// called once per pass near the camera.
//
//   const av = new AircraftView(scene, sim, { effects, teamColors, onFlyby? });   // only when sim.vehicles.airCount
//   av.update(dt, alpha, frozen, camera?);  av.onEvent(e, fx);  av.reset();  av.compile(renderer, camera);  av.dispose();
import * as THREE from 'three';
import { MODEL_ROOT_URL } from '../config.js';
import { AIRCRAFT_VIEW, UNIT_GLB } from '../config.js';   // [C97] src/config/aircraft.js, [C102] src/config/vehicles.js
import { effectScale, mapShadowsOn, onGraphicsChange } from '../core/Graphics.js';
import { lerp, lerpAngle, DEG_TO_RAD } from '../sim/math.js';
import { EV, SURFACE } from '../sim/events.js';
import { loadUnitManifest, unitGlbEntry, UnitGlbAssets, UnitGlbModel } from './unitGlb.js';   // [C102]

const _p = new THREE.Vector3();

/** A soft round glow (canvas, once per view; AIRCRAFT_VIEW glowTexturePx / glowCoreStop / glowCoreAlpha) */
function glowTexture(cfg) {
  const px = cfg.glowTexturePx;
  const c = document.createElement('canvas');
  c.width = c.height = px;
  const g = c.getContext('2d');
  const r = px / 2;
  const grad = g.createRadialGradient(r, r, 0, r, r, r);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(cfg.glowCoreStop, `rgba(255,255,255,${cfg.glowCoreAlpha})`);
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, px, px);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class AircraftView {
  /**
   * @param {THREE.Scene} scene
   * @param {object} sim  ArenaSim with sim.vehicles (aircraft = list entries with air)
   * @param {{ effects: object, library?: object|null, teamColors?: number[]|null, onFlyby?: Function|null, cfg?: object,
   *   rootUrl?: string }} opts  effects = EffectsView; library = unused since C102 (GLB team paint); teamColors =
   *   MECH_VIEW.modelTeamColors
   */
  // [C136] sidePaint = teamColors are the campaign mission sides' colours (data/campaign/sides.json): neutral bands painted too
  constructor(scene, sim, { effects, library = null, teamColors = null, sidePaint = false, onFlyby = null, cfg = AIRCRAFT_VIEW, rootUrl = MODEL_ROOT_URL }) {
    this.scene = scene;
    this.sim = sim;
    this.effects = effects;
    this.library = library;
    this.teamColors = teamColors;
    this.sidePaint = sidePaint === true;   // [C136]
    this.onFlyby = onFlyby;
    this.cfg = cfg;
    this.rootUrl = rootUrl;
    this.disposed = false;
    this.assets = new UnitGlbAssets(rootUrl);   // [C102] templates + team paint of this view
    this.camera = null;                          // LOD distance (update's camera, else the last compile's)
    this.group = new THREE.Group();
    this.group.name = 'aircraft';
    scene.add(this.group);
    this.boxGeo = new THREE.BoxGeometry(1, 1, 1);
    this.boxMat = new THREE.MeshStandardMaterial({ color: cfg.fallbackColor, roughness: cfg.fallbackRoughness, metalness: cfg.fallbackMetalness });
    this.wreckMat = new THREE.MeshStandardMaterial({ color: cfg.wreckColor, roughness: 1, metalness: 0 });
    this.glowTex = glowTexture(cfg);
    this.glowMat = new THREE.SpriteMaterial({ map: this.glowTex, color: cfg.engineColor, blending: THREE.AdditiveBlending,
      depthWrite: false, transparent: true });
    this.shadows = cfg.castShadow && mapShadowsOn();
    this.time = 0;
    this.compiled = false;
    this.items = [];
    for (const v of sim.vehicles.list) if (v.air) this.items.push(this.#createItem(v));
    this.byIndex = [];   // [C102] simulation vehicle index -> item (events)
    for (const it of this.items) this.byIndex[it.v.index] = it;
    this.offGraphics = onGraphicsChange(() => this.#applyShadows());
    this.reset();
  }

  /** One aircraft's scene objects: root (sim pose: yaw, then pitch, then roll) -> fallback box + model wrap + glows */
  #createItem(v) {
    const def = v.def;
    const root = new THREE.Group();
    root.name = `aircraft_${v.index}`;
    root.rotation.order = 'YXZ';
    const hb = def.hull;   // local (x right, y up, z back)
    const fallback = new THREE.Mesh(this.boxGeo, this.boxMat);
    fallback.scale.set(hb[3] - hb[0], hb[4] - hb[1], hb[5] - hb[2]);
    fallback.position.set((hb[0] + hb[3]) / 2, (hb[1] + hb[4]) / 2, (hb[2] + hb[5]) / 2);
    root.add(fallback);
    const wrap = new THREE.Group();   // the GLB: turned to face -Z, in GLB units x the type's scale (m)
    wrap.rotation.y = this.cfg.modelYaw;
    wrap.scale.setScalar(def.scale);
    root.add(wrap);
    const glows = def.engines.map((e) => {
      const s = new THREE.Sprite(this.glowMat);
      s.position.set(e[0], e[1], e[2]);   // model units (in the wrap)
      s.scale.setScalar(this.cfg.engineSize / def.scale);
      wrap.add(s);
      return s;
    });
    this.group.add(root);
    // fall: 0 = flying, 1 = falling ('burn' playing), 2 = crashed ('crash' held, the wreck)
    const item = { v, root, fallback, wrap, glows, model: null, wreck: false, fall: 0, wreckTime: 0, smokeTimer: 0,
      color: this.#teamColor(v), settled: false, near: false };
    this.#loadModel(item);
    return item;
  }

  #teamColor(v) {
    const c = this.teamColors?.[v.team];
    return c !== undefined && c !== null && (!v.neutral || this.sidePaint) ? c : this.cfg.neutralColor;   // [C136] side colours
  }

  /** [C102] The type's GLB (manifest id + race of its body, def.model / def.modelRace); the box stays on failure */
  async #loadModel(item) {
    try { await this.#buildModel(item); } finally { item.settled = true; }
  }

  async #buildModel(item) {
    const def = item.v.def;
    const manifest = await loadUnitManifest(this.rootUrl);
    if (this.disposed) return;
    const entry = unitGlbEntry(manifest, def.model, def.modelRace);
    if (!entry) { if (manifest) console.warn(`[AircraftView] no GLB for ${def.id} (${def.model} ${def.modelRace})`); return; }
    const tpl = await this.assets.template(entry);
    if (this.disposed || !tpl) return;
    const model = new UnitGlbModel(tpl, this.assets, { teamColor: item.color, air: true });
    model.setCastShadow(this.shadows);
    item.wrap.add(model.root);
    item.model = model;
    item.fallback.visible = false;
    if (item.fall === 1) model.playBurn();   // shot down while loading
    else if (item.fall === 2) model.playCrash();   // (from the rest pose)
    if (item.wreck) model.setWreck(true);
  }

  #applyShadows() {
    const on = this.cfg.castShadow && mapShadowsOn();
    if (on === this.shadows) return;
    this.shadows = on;
    for (const it of this.items) it.model?.setCastShadow(on);
  }

  /** Wreck look on / off: the GLB darkens; the fallback box takes the dark material */
  #setWreck(item, on) {
    item.wreck = on;
    item.model?.setWreck(on);
    item.fallback.material = on ? this.wreckMat : this.boxMat;
  }

  /** [C102] Fall state 0 flying / 1 falling ('burn') / 2 crashed ('crash' held); back to 0 = the GLB's rest pose */
  #setFall(item, fall) {
    if (item.fall === fall) return;
    item.fall = fall;
    const m = item.model;
    if (!m) return;
    if (fall === 1) m.playBurn();
    else if (fall === 2) m.playCrash();
    else m.reset();
  }

  /** New round: every aircraft whole (the simulation decides who is shown) */
  reset() {
    this.time = 0;
    for (const it of this.items) {
      if (it.wreck) this.#setWreck(it, false);
      if (it.fall !== 0) this.#setFall(it, 0); else it.model?.reset();
      it.wreckTime = 0;
      it.smokeTimer = 0;
      it.near = false;
    }
    this.update(0, 1, true);
  }

  /**
   * Per frame: poses (alpha = tick share), bank / pitch, clips, LOD, engine glow, smoke, the falling spin, wrecks;
   * camera = the flyby hook and the LOD distance (null = none; LOD then from the camera of the last compile()).
   * frozen = paused.
   */
  update(dt, alpha, frozen = false, camera = null) {
    const c = this.cfg;
    if (camera) this.camera = camera;
    if (!frozen) this.time += dt;
    const step = frozen ? 0 : dt;
    const fxScale = effectScale();
    const glowOn = fxScale >= c.engineMinScale;
    const wreckSeconds = this.sim.vehicles.rules.wreckSeconds;
    const lodCam = this.camera;
    for (let i = 0; i < this.items.length; i++) {
      const it = this.items[i];
      const v = it.v;
      const dead = !v.alive;
      if (v.offstage || (dead && v.deathTick < 0)) { it.root.visible = false; it.near = false; continue; }
      const landed = dead && !v.falling;
      this.#setFall(it, !dead ? 0 : landed ? 2 : 1);
      if (landed && !it.wreck) { this.#setWreck(it, true); it.wreckTime = 0; }
      else if (!dead && it.wreck) this.#setWreck(it, false);
      const m = it.model;
      if (landed) {
        it.wreckTime += step;
        // [C102] a GLB wreck holds wreckSeconds, then sinks (RTS wreckHold / wreckSink); the box vanishes at wreckSeconds
        if (it.wreckTime >= (m ? wreckSeconds + UNIT_GLB.wreckSinkSeconds : wreckSeconds)) { it.root.visible = false; continue; }
      }
      it.root.visible = true;
      const x = lerp(v.prevX, v.x, alpha);
      const z = lerp(v.prevZ, v.z, alpha);
      let y = lerp(v.prevY, v.y, alpha);
      if (landed && m && it.wreckTime > wreckSeconds) y -= UNIT_GLB.wreckSinkDepth * Math.min(1, (it.wreckTime - wreckSeconds) / UNIT_GLB.wreckSinkSeconds);
      const yaw = lerpAngle(v.prevYaw, v.yaw, alpha);
      it.root.position.set(x, y, z);
      if (m) {
        if (lodCam) m.updateLod(Math.hypot(x - lodCam.position.x, y - lodCam.position.y, z - lodCam.position.z));
        m.tick(step);
      }
      let roll = -v.bank * c.maxBankDeg * DEG_TO_RAD;
      if (dead && v.falling) roll += ((this.sim.tick - v.deathTick) * this.sim.dt * c.wreckSpinDeg) * DEG_TO_RAD * (v.index & 1 ? 1 : -1);
      it.root.rotation.set(v.pitch * c.maxPitchDeg * DEG_TO_RAD, yaw, landed ? 0 : roll);
      const flicker = 1 + Math.sin(this.time * c.engineFlickerRate + i * c.engineFlickerPhaseStep) * c.engineFlicker * fxScale;
      for (let k = 0; k < it.glows.length; k++) {
        const g = it.glows[k];
        g.visible = glowOn && !dead;
        if (g.visible) g.scale.setScalar((c.engineSize * flicker) / v.def.scale);
      }
      // smoke: a falling wreck trails it, a damaged aircraft puffs now and then (x the effect density)
      if (!frozen && fxScale > 0 && !landed) {
        const every = dead ? c.smokeSeconds : v.hp < v.maxHp * c.damagedShare ? c.damagedSmokeSeconds : 0;
        if (every > 0) {
          it.smokeTimer -= dt * fxScale;
          if (it.smokeTimer <= 0) { it.smokeTimer = every; this.effects.smoke(x, y + v.def.aimY, z, 1, c.smokeSize); }
        }
      }
      if (camera && this.onFlyby && !dead) {   // the flyby hook: once per close pass
        const d = Math.hypot(x - camera.position.x, y - camera.position.y, z - camera.position.z);
        if (!it.near && d <= c.flybyDistance) { it.near = true; this.onFlyby(v.index, x, y, z); }
        else if (it.near && d > c.flybyRearm) it.near = false;
      }
    }
  }

  /** [C102] The GLB model of simulation vehicle i while it flies (null = box / not this view's / shot down) */
  #modelOf(i) {
    const it = this.byIndex[i];
    return it && it.fall === 0 ? it.model : null;
  }

  /** Simulation events of the aircraft (EV.VEHICLE_* of an aircraft, EV.AIRCRAFT_*) */
  onEvent(e, fx) {
    const c = this.cfg;
    switch (e.type) {
      case EV.VEHICLE_FIRE: {
        // [C102] the GLB's fire clip; the sparks at its muzzle socket (else the simulation's nose muzzle)
        const m = this.#modelOf(e.a);
        m?.fire(e.b, e.c === 1);
        const at = m && m.muzzleWorld(e.b, _p);
        this.effects.burst(at ? _p.x : e.x, at ? _p.y : e.y, at ? _p.z : e.z, Math.round(fx.sparksPerEnemyShot * c.fireSparkShare));
        break;
      }
      case EV.VEHICLE_HIT:
        this.#modelOf(e.a)?.hit();   // [C102]
        this.effects.burstWith(e.x, e.y, e.z, Math.round(fx.sparksPerHit * c.hitSparkShare),
          this.effects.weaponFx?.impact(e.x, e.y, e.z, e.d, SURFACE.VEHICLE) === true);
        break;
      case EV.VEHICLE_DESTROYED:   // shot down in the air: a burst, then it falls (smoke trail in update)
        this.effects.burst(e.x, e.y, e.z, Math.round(fx.sparksPerWreck * c.airBurstSparks));
        this.effects.smoke(e.x, e.y, e.z, c.airBurstSmoke, c.crashSmokeSize);
        break;
      case EV.AIRCRAFT_CRASH:
        this.effects.burst(e.x, e.y + 1, e.z, Math.round(fx.sparksPerWreck * c.crashSparks));
        this.effects.smoke(e.x, e.y + 1, e.z, c.crashSmoke, c.crashSmokeSize);
        break;
      // the bomb itself is a projectile (tracers / WeaponFx), its blast the impact; [C102] the bomber's bay clips
      // (bay_open -> bomb_drop -> bay_close, once per salvo)
      case EV.AIRCRAFT_BOMB: this.#modelOf(e.a)?.dropBomb(); break;
      default: break;
    }
  }

  /** Shaders of every aircraft once all models settled (as VehiclesView.compile: no stall when a raid spawns) */
  compile(renderer, camera) {
    if (this.compiled || this.disposed) return;
    for (let i = 0; i < this.items.length; i++) if (!this.items[i].settled) return;
    this.compiled = true;
    this.camera ??= camera;   // [C102] LOD distance until update() gets a camera
    const shown = this.items.map((it) => it.root.visible);   // once
    for (const it of this.items) { it.root.visible = true; it.model?.showAllLods(true); }   // [C102] every LOD level
    try { renderer.compile(this.scene, camera); } catch (err) { console.warn('[AircraftView] compile:', err); } finally {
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
    this.boxMat.dispose();
    this.wreckMat.dispose();
    this.glowMat.dispose();
    this.glowTex.dispose();
    this.assets.dispose();   // [C102] templates, paint / wreck copies; late loads too
    this.items.length = 0;
  }
}
