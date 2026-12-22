// Steel Men – combat visuals: instant tracers, travelling projectiles, explosions and status indicators.
// Explosion shapes (src/fx/BurstShapes.js) are static meshes – all their animation happens here.
import * as THREE from 'three';
import { BurstShapes } from '../fx/BurstShapes.js';
import { VFX, R2, SOUND_HOOKS, A16, AUDIO, WEAPON_FX, ABILITIES, SHOT_ORIGIN_V2, PART_FX } from '../config.js';
import { play } from '../audio/Sound.js';
import { effectScale, effectCount, weaponFxTier, onGraphicsChange, getRenderSettings } from '../core/Graphics.js';
import { loadExplosionData, explosionData, explosionPlan, damagePlan, ParticleField } from './ExplosionStyles.js';
import { getStats } from '../data/Stats.js';
import { FxLibrary } from '../fx/FxLibrary.js';
import { WeaponFxMap, colorInt } from '../fx/WeaponFxMap.js';
import { ProjectileRenderer } from '../fx/ProjectileRenderer.js';
import { ClipFxPool } from '../fx/ClipFxPool.js';
import { PartFx } from '../fx/PartFx.js'; // [NM3-W1]

const TRACER_LIFE = VFX.tracerLife;
const DEFAULT_IMPACT = AUDIO.impactEvents.metal; // [Z4] impact sound when the caller gives none

// [FX1] scratch of the weapon effects (recycled)
const _fxDir = new THREE.Vector3();
const _fxPos = new THREE.Vector3();
const _fxEnd = new THREE.Vector3();
const _impactOpts = { airburst: false, hold: false, maker: false };
const _flameNear = [0, 0, 0]; // maker colours of the flame particles
const _flameFar = [0, 0, 0];
const _flameColor = new THREE.Color();
const _shotFrom = new THREE.Vector3(); // [AN1-F7 muzzle] drawn start of the current shot (animated V2 muzzle)
const _waveColor = new THREE.Color(); // [NM3-W1b] colour of a ground wave
const FX_TAU = Math.PI * 2;
const FX_DEG = Math.PI / 180;
const PENDING_NONE = 0;      // [FX1] Effects.#pending kinds
const PENDING_TRACER = 1;
const PENDING_ARRIVAL = 2;
const BURST_UNKNOWN = -1;    // WeaponFxMap.pickInstant `burst`
let warnedVisual = false;

/** [FX1] A visual error is logged once and never propagates into the simulation tick */
function warnVisual(err) {
  if (warnedVisual) return;
  warnedVisual = true;
  console.warn('[Effects] weapon fx:', err);
}

// Scratch objects of the projectile batch (recycled, nothing is allocated per frame)
const _pDummy = new THREE.Object3D();
const _pColor = new THREE.Color();
const _pWhite = new THREE.Color(1, 1, 1);
const _pDir = new THREE.Vector3();

/**
 * All travelling projectiles drawn as two instanced meshes (bright core + additive halo). Visual only: arrival
 * callbacks into the simulation fire for every projectile in launch order, drawn or not (beyond maxInstances).
 */
class ProjectileBatch {
  constructor(scene) {
    const cfg = VFX.projectile;
    this.scene = scene;
    this.cap = cfg.maxInstances;
    this.geo = new THREE.SphereGeometry(1, ...cfg.segments);
    this.coreMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    this.glowMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 1, depthWrite: false, blending: THREE.AdditiveBlending });
    this.core = this.#mesh(this.coreMat, 0);
    this.glow = this.#mesh(this.glowMat, VFX.renderOrder);
    this.live = [];      // records in launch order
    this.arrived = [];   // recycled: records that arrived this frame
    this.pool = [];      // recycled records
    this.headless = false; // [J1] restore: flight and arrivals run, no instance is written or drawn
    this.renderer = null;  // [FX1] ProjectileRenderer while the GLB tier is on (Effects sets it every update)
    this.hooks = null;     // [FX1] { muzzle(rec), arrivalStart(vis, color, point), arrivalEnd() } – visual only
  }

  #mesh(mat, order) {
    const m = new THREE.InstancedMesh(this.geo, mat, this.cap);
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    m.count = 0;
    m.frustumCulled = false; // instances move; the initial bounding sphere would cull them
    m.castShadow = false;
    m.receiveShadow = false;
    m.renderOrder = order;
    m.raycast = () => {};
    this.scene.add(m);
    return m;
  }

  launch(from, aim, speed, color, onArrive, r, shape, impact = DEFAULT_IMPACT) {
    const rec = this.pool.pop() ?? {
      pos: new THREE.Vector3(), hit: new THREE.Vector3(), core: new THREE.Color(), halo: new THREE.Color(),
      vPos: new THREE.Vector3(), vOff: new THREE.Vector3(), // [AN1-F7 muzzle] drawn position / launch offset (visual only)
    };
    rec.impact = impact; // [Z4] sound event at arrival
    rec.pos.copy(from);
    rec.vPos.copy(from);
    rec.vOff.set(0, 0, 0);
    rec.vDist0 = -1;         // [AN1-F7 muzzle] distance to the aim point at the first step (fade of vOff)
    rec.aim = aim;
    rec.speed = speed;
    rec.onArrive = onArrive;
    rec.r = r;
    rec.stretch = shape.stretch;
    rec.glowR = r * shape.glow;
    rec.glowOpacity = shape.glowOpacity;
    rec.life = VFX.projectile.maxLife;
    rec.halo.set(color);
    rec.core.copy(rec.halo).lerp(_pWhite, VFX.projectile.coreWhite);
    rec.done = false;
    rec.vOrb = null;         // [NM3-W1] world.orbs entry this record draws (Effects.projectile)
    rec.vis = null;          // [FX1] visual fields (Effects.projectile fills them): variant, size, colour, age, …
    rec.vMuzzle = false;
    this.live.push(rec);
    return rec;
  }

  /**
   * [FX1] Draws the n live records: the GLB tier (this.renderer set by Effects) draws each record from its Proj_* model,
   * records without a loaded model (and the simple tier) use the spheres. The muzzle flash of a record starts on its first
   * drawn frame (its flight direction is known then without an extra aim() call). Never writes simulation fields.
   */
  #draw(n) {
    const live = this.live;
    const r = this.headless ? null : this.renderer;
    let drawn = 0;
    if (!this.headless) {
      for (let i = 0; i < n; i++) {
        const rec = live[i];
        if (r) {
          if (rec.vMuzzle) { rec.vMuzzle = false; this.hooks?.muzzle(rec); }
          if (r.addProjectile(rec)) continue;
        } else rec.vMuzzle = false;
        if (drawn >= this.cap) continue;
        const k = drawn++;
        _pDummy.position.copy(rec.vPos); // [AN1-F7 muzzle] drawn position (rec.pos + fading launch offset)
        if (rec.stretch !== 1) { _pDir.set(rec.dirX, rec.dirY, rec.dirZ).add(rec.vPos); _pDummy.lookAt(_pDir); } else _pDummy.quaternion.identity();
        _pDummy.scale.set(rec.r, rec.r, rec.r * rec.stretch); // long axis = local +Z, which lookAt points along the flight
        _pDummy.updateMatrix();
        this.core.setMatrixAt(k, _pDummy.matrix);
        this.core.setColorAt(k, rec.core);
        _pDummy.scale.set(rec.glowR, rec.glowR, rec.glowR * rec.stretch);
        _pDummy.updateMatrix();
        this.glow.setMatrixAt(k, _pDummy.matrix);
        _pColor.copy(rec.halo).multiplyScalar(rec.glowOpacity); // additive blending: colour x strength = halo brightness
        this.glow.setColorAt(k, _pColor);
      }
    }
    this.core.count = this.glow.count = drawn; // [J1] headless: nothing drawn, simulation part unchanged
    this.core.visible = this.glow.visible = drawn > 0; // [FX1] no empty draw call
    this.core.instanceMatrix.needsUpdate = this.glow.instanceMatrix.needsUpdate = true;
    if (this.core.instanceColor) this.core.instanceColor.needsUpdate = this.glow.instanceColor.needsUpdate = true;
  }

  /**
   * [NM3-W1] A pass-through orb is drawn where the simulation has it (world.orbs, read only) and ends with it – at its last
   * unit, a wall or the end of its way. Its record has no arrival callback (Combat.launchOrb), so nothing in the simulation
   * depends on when it ends. The entry is recycled: another attacker or more way left than before = it is gone.
   */
  #followOrb(rec) {
    const o = rec.vOrb;
    if (o.attacker !== rec.vOrbBy || o.left > rec.vOrbLeft || rec.life <= 0) {
      rec.hit.copy(rec.vPos);
      rec.vOrb = rec.vOrbBy = null;
      rec.done = true;
      rec.timeout = false;
      return;
    }
    rec.vOrbLeft = o.left;
    rec.pos.set(o.x, (rec.vOrbBy.world?.heightAt(o.x, o.z) ?? 0) + o.height, o.z);
    const ahead = Math.max(1, o.left);
    rec.dirX = o.dx * ahead; rec.dirY = 0; rec.dirZ = o.dz * ahead;
    rec.vPos.copy(rec.pos).addScaledVector(rec.vOff, Math.max(0, 1 - (rec.vOrbTotal - o.left) / PART_FX.orb.offsetFade));
  }

  update(dt) {
    const live = this.live;
    if (!live.length) return;
    let error = null; // first exception of an aim() / onArrive callback, rethrown after the batch is consistent
    // 1) move; mark the ones that arrive (or time out)
    for (let i = 0; i < live.length; i++) {
      const rec = live[i];
      rec.life -= dt;
      if (rec.vOrb !== null) { this.#followOrb(rec); continue; } // [NM3-W1]
      let target;
      try { target = rec.aim(); } catch (e) { rec.done = true; rec.timeout = true; error ??= e; continue; } // one bad aim must not drop the batch
      _pDir.subVectors(target, rec.pos);
      const dist = _pDir.length();
      const step = rec.speed * dt;
      if (dist <= step) { rec.pos.copy(target); rec.hit.copy(target); rec.done = true; rec.timeout = false; } else {
        rec.pos.addScaledVector(_pDir, step / dist);
        rec.dirX = _pDir.x; rec.dirY = _pDir.y; rec.dirZ = _pDir.z;
        if (rec.life <= 0) { rec.done = true; rec.timeout = true; }
        // [AN1-F7 muzzle] visual fields only: the launch offset (animated − simulated muzzle) shrinks with the remaining
        // distance, so the drawn shot leaves the animated muzzle and lands exactly on the simulated impact
        if (rec.vDist0 < 0) rec.vDist0 = dist;
        const k = rec.vDist0 > 0 ? Math.min(1, (dist - step) / rec.vDist0) : 0;
        rec.vPos.copy(rec.pos).addScaledVector(rec.vOff, k);
      }
    }
    // 2) compact in launch order and write the instances of the survivors
    let n = 0;
    for (let i = 0; i < live.length; i++) {
      const rec = live[i];
      if (rec.done) { this.arrived.push(rec); continue; }
      live[n++] = rec;
    }
    live.length = n;
    // [FX1] visual only: reads rec.pos / rec.dir*, writes only the rec.v* fields; a drawing error must never skip arrivals
    try { this.#draw(n); } catch (e) { warnVisual(e); }
    // 3) arrivals last: the callbacks may launch new projectiles (appended to `live`)
    const arrived = this.arrived;
    const hooks = this.headless ? null : this.hooks; // [FX1] visual hooks of Effects (impact model, pierce / deflect detection)
    try {
      for (let i = 0; i < arrived.length; i++) {
        const rec = arrived[i];
        const cb = rec.onArrive;
        const point = rec.timeout ? null : rec.hit.clone();
        if (point && !this.headless) play(rec.impact || DEFAULT_IMPACT, { position: point }); // [A6] read only, before the callback may keep the point
        const vis = rec.vis;     // [FX1] read before the record is pooled (the callback may reuse it)
        const vColor = rec.vColor;
        rec.aim = null; rec.onArrive = null; rec.vis = null;
        this.pool.push(rec);
        if (point) {
          if (hooks) { try { hooks.arrivalStart(vis, vColor, point); } catch (e) { warnVisual(e); } }
          try { cb(point); } catch (e) { error ??= e; }
          if (hooks) { try { hooks.arrivalEnd(); } catch (e) { warnVisual(e); } }
        }
      }
    } finally {
      arrived.length = 0; // a record must never be processed (and pooled) twice
    }
    if (error) throw error;
  }

  dispose() {
    this.scene.remove(this.core, this.glow);
    this.core.dispose();
    this.glow.dispose();
    this.geo.dispose();
    this.coreMat.dispose();
    this.glowMat.dispose();
    this.live.length = 0;
    this.arrived.length = 0;
    this.pool.length = 0;
  }
}

export class Effects {
  constructor(scene) {
    this.scene = scene;
    this.items = [];
    this.projectiles = new ProjectileBatch(scene); // every travelling projectile, drawn as two instanced meshes
    this.shapes = new BurstShapes(); // [OL2] explosion shapes: shared geometry, pooled meshes
    this.time = 0;
    this.field = null;      // batched explosion particles (ExplosionStyles.ParticleField), created on first use
    this.headless = false;  // [J1] setHeadless
    // [FX1] weapon effects from models/fx/ (visual only; docs/notes/fx1-w1.md)
    this.fxLibrary = new FxLibrary();
    this.fxMap = null;      // WeaponFxMap, once data/fxModels.json is loaded (and indexed against stats.json)
    this.fxRenderer = new ProjectileRenderer(scene, this.fxLibrary, () => (explosionData() ? this.#field() : null));
    this.fxRenderer.onItemEnd = (item, cancelled) => this.#itemEnd(item, cancelled);
    this.clipFx = new ClipFxPool(scene, this.fxLibrary);
    this.partFx = new PartFx(scene, () => (explosionData() ? this.#field() : null)); // [NM3-W1] effects of the moving mech parts
    this.terrain = null;    // (x, z) => ground height (setTerrain), for ground / airburst impacts
    this.fxTier = 'simple';
    this.fxDensity = WEAPON_FX.byDensity.full;
    this.projectiles.hooks = {
      muzzle: (rec) => this.#projectileMuzzle(rec),
      arrivalStart: (vis, color, point) => this.#arrivalStart(vis, color, point),
      arrivalEnd: () => this.#arrivalEnd(),
    };
    this.#applyGraphics();
    this.offGraphics = onGraphicsChange(() => this.#applyGraphics());
  }

  // ---------------------------------------------------------------- [FX1] weapon effects

  /** [FX1] Ground height for impacts: fn(x, z) → y. Impacts lower than WEAPON_FX.airburstHeight above it sit on the ground. */
  setTerrain(fn) {
    this.terrain = typeof fn === 'function' ? fn : null;
  }

  /**
   * [FX1] Impact of a weapon without a shot (melee hook): the fxModels impact of `weaponId` at `point` (melee models with
   * extras origin hit_point stay at the point, others go to the ground). @param {object} [opts] { color } hex override,
   * { maker } race letter of a fusion weapon (maker colour, WeaponFxMap.made)
   */
  weaponHit(weaponId, point, { color = null, maker = null } = {}) {
    this.#flush();
    if (!this.#glbOn()) return;
    const v = this.fxMap.byWeapon(weaponId, maker ?? this.#sourceMaker());
    if (v) this.#spawnImpact(v, point, color !== null ? colorInt(color) : v.color, false);
  }

  #applyGraphics() {
    const tier = weaponFxTier();
    this.fxDensity = WEAPON_FX.byDensity[getRenderSettings().effectDensity] ?? WEAPON_FX.byDensity.full;
    this.fxRenderer.setDensity(this.fxDensity);
    if (tier === this.fxTier) return;
    this.fxTier = tier;
    if (tier !== 'glb') { this.#pending.kind = PENDING_NONE; this.fxRenderer.clear(); this.#endFlames(); }
  }

  /** Loads data/fxModels.json and starts loading every effect model (never blocks: missing models are drawn simple) */
  async #loadWeaponFx() {
    try {
      const res = await fetch(WEAPON_FX.dataUrl);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (this.#disposed) return;
      this.fxMap = new WeaponFxMap(data);
      this.partFx.setMakerColors(data.makerColors); // [NM3-W1]
      this.#fxReady();
      const list = [];
      for (const [kind, names] of Object.entries(data.files ?? {})) {
        const dir = data.paths?.[kind];
        if (!dir) continue;
        for (const name of names) list.push({ name, path: `${dir}${name}.glb` });
      }
      this.fxLibrary.load(list); // not awaited: every model appears when it is there
    } catch (err) {
      console.warn(`[Effects] ${WEAPON_FX.dataUrl}:`, err);
    }
  }

  // the weapon index is built once stats.json is there (Effects may preload before it)
  #fxReady() {
    const map = this.fxMap;
    if (!map) return false;
    if (!map.built) {
      let stats = null;
      try { stats = getStats(); } catch { return false; }
      try { map.build(stats); } catch (e) { warnVisual(e); this.fxMap = null; return false; }
    }
    return true;
  }

  #glbOn() {
    return this.fxTier === 'glb' && !this.headless && this.#fxReady();
  }

  // maker variant of a weapon id, null when the colours stay native
  #made(weapon, maker) {
    if (!weapon || !maker || !this.#fxReady()) return null;
    const v = this.fxMap.byWeapon(weapon, maker);
    return v?.maker ? v : null;
  }

  #near(a, b, eps) {
    return Math.abs(a.x - b.x) <= eps && Math.abs(a.y - b.y) <= eps && Math.abs(a.z - b.z) <= eps;
  }

  /** A shot that starts where the previous one hit (pierce) or bounced (deflect) has no muzzle flash */
  #continuation(from) {
    const eps = WEAPON_FX.matchEpsilon;
    return (this.#hasLastEnd && this.#near(from, this.#lastEnd, eps)) || (this.#hasDeflect && this.#near(from, this.#deflectAt, eps));
  }

  #muzzleScale(v, size) {
    return v.muzzleScale > 0 ? v.muzzleScale * WEAPON_FX.sizeScale : size;
  }

  #colorArg(color) {
    return color >= 0 ? color : null;
  }

  // first drawn frame of a projectile: its flight direction is rec.dir* (set by the flight step)
  #projectileMuzzle(rec) {
    const v = rec.vis;
    if (!v?.muzzle || !this.fxDensity.muzzles) return;
    _fxDir.set(rec.dirX, rec.dirY, rec.dirZ);
    if (_fxDir.lengthSq() < 1e-12) return;
    _fxDir.normalize();
    this.clipFx.muzzle(v.muzzle, rec.vFrom, _fxDir, this.#muzzleScale(v, rec.vSize), this.#colorArg(v.kinetic ? v.fxColor : rec.vColor), false, !!v.maker);
  }

  #arrivalStart(vis, color, point) {
    this.#inArrival++;
    this.#flush();
    this.#lastEnd.copy(point);
    this.#hasLastEnd = true;
    if (!vis || !this.#glbOn()) return;
    const p = this.#pending;
    p.kind = PENDING_ARRIVAL;
    p.variant = vis;
    p.maker = null; // vis is already the maker variant
    p.color = color;
    p.to.copy(point);
    p.cancelImpact = false;
    p.burst = BURST_UNKNOWN;
  }

  #arrivalEnd() {
    this.#inArrival = Math.max(0, this.#inArrival - 1);
    this.#flush();
  }

  /**
   * Draws the pending shot (one slot): an arrival's impact, or an instant shot (beam / bullet / wave / flame + muzzle +
   * impact). Pending until the next Effects call so that the splash burst Combat sends right after it (same call stack)
   * can decide an ambiguous weapon and be replaced by the impact model.
   */
  #flush() {
    const p = this.#pending;
    if (p.kind === PENDING_NONE) return;
    const kind = p.kind;
    p.kind = PENDING_NONE;
    try {
      if (!this.#glbOn()) return;
      if (kind === PENDING_ARRIVAL) { if (!p.cancelImpact) this.#spawnImpact(p.variant, p.to, p.color, false); return; }
      const v = p.variant ?? this.fxMap.pickInstant(p.list, p.energy, p.length, p.airborne, p.burst, p.weapon);
      this.#drawInstant(this.fxMap.made(v, p.maker), p);
    } catch (e) { warnVisual(e); } finally { p.variant = null; p.list = null; p.weapon = null; p.maker = null; }
  }

  #spawnImpact(v, point, color, hold) {
    if (!v?.impact || !this.fxDensity.impacts) return -1;
    const entry = this.fxLibrary.get(v.impact);
    if (!entry) return -1;
    const ex = entry.extras;
    const scale = v.impactScale > 0 ? v.impactScale : v.splash > 0 ? v.splash : (Number(ex.radius_ref) || WEAPON_FX.defaultImpactRadius);
    _fxPos.copy(point);
    _impactOpts.airburst = false;
    _impactOpts.hold = hold;
    _impactOpts.maker = !!v.maker;
    if (this.terrain && ex.origin !== 'hit_point') {
      const g = this.terrain(point.x, point.z);
      if (point.y - g > WEAPON_FX.airburstHeight) _impactOpts.airburst = true; else _fxPos.y = g;
    }
    return this.clipFx.impact(v.impact, _fxPos, scale, this.#colorArg(v.kinetic ? v.fxColor : color), _impactOpts);
  }

  // an instant shot of variant v (pending record p: from, to, color, continuation)
  #drawInstant(v, p) {
    const r = this.fxRenderer;
    const b = v.projectile ? r.batch(v.projectile) : null;
    const color = v.color >= 0 ? v.color : (v.dataColor >= 0 || !v.id ? p.color : -1);
    if (!b) { if (!v.groundWave) this.#simpleTracer(p.from, p.to, v.maker && !v.kinetic ? v.color : p.color >= 0 ? p.color : WEAPON_FX.fallbackTracerColor);if (!p.cancelImpact) this.#spawnImpact(v, p.to, color, false); return; }
    _fxDir.subVectors(p.to, p.from);
    const len = _fxDir.length();
    if (len > 1e-6) _fxDir.multiplyScalar(1 / len); else _fxDir.set(0, 0, 1);
    const held = b.mode === 'beam' || b.mode === 'length';
    const side = p.side ? v.sideBeam : null; // [NM3-W1b] thinner, weaker, no muzzle flash of its own
    let muzzle = -1;
    if (v.muzzle && !side && !p.continuation && this.fxDensity.muzzles) {
      muzzle = this.clipFx.muzzle(v.muzzle, p.from, _fxDir, this.#muzzleScale(v, v.size), this.#colorArg(v.kinetic ? v.fxColor : color), held, !!v.maker);
    }
    let item = null;
    if (b.mode === 'beam') {
      const ex = b.extras;
      const width = (Number(ex.beam_width) || Number(ex.arc_width) || 1) * v.beamWidth * WEAPON_FX.beamWidthScale * (side?.width ?? 1);
      item = r.beam(v.projectile, p.from, p.to, color, width, WEAPON_FX.beamSeconds);
      if (item && side) item.strength = side.strength;
      if (item) { item.muzzle = muzzle; item.impact = p.cancelImpact ? -1 : this.#spawnImpact(v, p.to, color, true); return; }
    } else if (b.mode === 'size') {
      item = r.bullet(v.projectile, p.from, p.to, color, v.size, WEAPON_FX.bulletSpeed);
      this.#railTrail(v, b, p);
      if (item) { item.payload = p.cancelImpact ? null : v; return; } // impact when the bullet arrives (#itemEnd)
    } else if (b.mode === 'radius') {
      _fxEnd.copy(p.to);
      if (this.terrain) _fxEnd.y = this.terrain(p.to.x, p.to.z);
      r.wave(v.projectile, _fxEnd, color, v.splash > 0 ? v.splash : WEAPON_FX.defaultImpactRadius);
    } else if (b.mode === 'length') {
      const half = ((v.stats?.cone?.angle ?? WEAPON_FX.flameConeDeg) * FX_DEG) / 2;
      item = r.flame(v.projectile, p.from, _fxDir, color, len, half);
      if (item) { item.muzzle = muzzle; item.impact = p.cancelImpact ? -1 : this.#spawnImpact(v, p.to, color, true); return; }
    }
    // no item (pool full) or a wave: impact now, held effects end at once
    if (muzzle >= 0 && held) this.clipFx.endHold(muzzle);
    if (!p.cancelImpact) this.#spawnImpact(v, p.to, color, false);
  }

  // rail gun: extras trail beam + trail_mesh → a fading beam of that model from the muzzle to the hit
  #railTrail(v, b, p) {
    const ex = b.extras;
    if (ex.trail !== 'beam' || !ex.trail_mesh) return;
    const tb = this.fxRenderer.batch(ex.trail_mesh);
    if (!tb || tb.mode !== 'beam') return;
    const width = (Number(ex.trail_width) || Number(tb.extras.beam_width) || 1) * WEAPON_FX.beamWidthScale;
    const life = Number(ex.trail_seconds) || WEAPON_FX.beamSeconds;
    this.fxRenderer.beam(ex.trail_mesh, p.from, p.to, v.trailColor, width, life, 1);
  }

  // a visual item ended: a bullet hits, held muzzle / impact clips play out
  #itemEnd(item, cancelled) {
    if (item.muzzle >= 0) this.clipFx.endHold(item.muzzle);
    if (item.impact >= 0) this.clipFx.endHold(item.impact);
    item.muzzle = item.impact = -1;
    if (!cancelled && item.payload && !this.headless) this.#spawnImpact(item.payload, item.to, item.color, false);
  }

  /**
   * Combat.explode sends its splash burst right after the shot (same call stack): when a GLB impact is drawn for that shot,
   * the old burst is skipped (its sound still plays). The deflect flash (AB1) is kept, it cancels the impact of the shot
   * that bounced and marks the point the bounced shot starts from (no muzzle flash there).
   * @returns {boolean} true = skip the layers
   */
  #absorbBurst(layers, position, size, sound) {
    const p = this.#pending;
    const near = p.kind !== PENDING_NONE && Math.hypot(p.to.x - position.x, p.to.z - position.z) <= WEAPON_FX.suppressRadius;
    if (layers === VFX.energyImpact && sound === 'impact' && size === ABILITIES.deflectFlashSize) {
      this.#deflectAt.copy(position);
      this.#hasDeflect = true;
      if (near) p.cancelImpact = true;
      return false;
    }
    if (!near || p.cancelImpact) return false;
    if (p.kind === PENDING_TRACER && !p.variant) {
      p.burst = 1;
      p.variant = this.fxMap.pickInstant(p.list, p.energy, p.length, p.airborne, p.burst, p.weapon);
    }
    const v = p.variant;
    return !!(v?.impact && this.fxDensity.impacts && this.fxLibrary.get(v.impact));
  }

  /** [FX1] Flame holds (muzzle + impact held while flameCone ticks keep coming from about the same nozzle) */
  #flameHold(v, from, color, range) {
    const holds = this.#flames;
    const r = WEAPON_FX.flameMatchRadius;
    for (let i = 0; i < holds.length; i++) {
      const h = holds[i];
      if (h.active && Math.abs(h.pos.x - from.x) <= r && Math.abs(h.pos.z - from.z) <= r && Math.abs(h.pos.y - from.y) <= r) {
        h.last = this.time;
        h.pos.copy(from);
        return;
      }
    }
    let h = null;
    for (let i = 0; i < holds.length; i++) if (!holds[i].active) { h = holds[i]; break; }
    if (!h) { h = { pos: new THREE.Vector3(), active: false, last: 0, muzzle: -1, impact: -1 }; holds.push(h); } // grows to the number of flamers firing at once
    h.active = true;
    h.last = this.time;
    h.pos.copy(from);
    h.muzzle = v.muzzle && this.fxDensity.muzzles ? this.clipFx.muzzle(v.muzzle, from, _fxDir, this.#muzzleScale(v, v.size), this.#colorArg(color), true, !!v.maker) : -1;
    _fxEnd.copy(from).addScaledVector(_fxDir, range);
    h.impact = this.#spawnImpact(v, _fxEnd, color, true);
  }

  #updateFlames() {
    const holds = this.#flames;
    for (let i = 0; i < holds.length; i++) {
      const h = holds[i];
      if (h.active && this.time - h.last > WEAPON_FX.flameHoldGap) this.#endFlame(h);
    }
  }

  #endFlame(h) {
    if (h.muzzle >= 0) this.clipFx.endHold(h.muzzle);
    if (h.impact >= 0) this.clipFx.endHold(h.impact);
    h.muzzle = h.impact = -1;
    h.active = false;
  }

  #endFlames() {
    for (const h of this.#flames) if (h.active) this.#endFlame(h);
  }

  // the old instant shot line (simple tier, or a shot whose model is not loaded yet)
  #simpleTracer(from, to, color, strength = 1) {
    const geo = new THREE.BufferGeometry().setFromPoints([from.clone(), to.clone()]);
    const mat = new THREE.LineBasicMaterial({ color, transparent: true, opacity: strength });
    const line = new THREE.Line(geo, mat);
    this.scene.add(line);
    this.items.push({
      life: TRACER_LIFE,
      update: (dt, item) => { mat.opacity = strength * Math.max(0, item.life / TRACER_LIFE); },
      dispose: () => { this.scene.remove(line); geo.dispose(); mat.dispose(); },
    });
  }

  #pending = {
    kind: PENDING_NONE, variant: null, list: null, weapon: null, maker: null, color: -1, energy: false, length: 0, airborne: false,
    burst: BURST_UNKNOWN, continuation: false, cancelImpact: false, side: false, from: new THREE.Vector3(), to: new THREE.Vector3(),
  };
  #lastEnd = new THREE.Vector3();
  #hasLastEnd = false;
  #deflectAt = new THREE.Vector3();
  #hasDeflect = false;
  #inArrival = 0;
  #flames = [];
  #src = { unit: null, part: null, index: 0, from: new THREE.Vector3() }; // [AN1-F7 muzzle] shotSource

  /**
   * [AN1-F7 muzzle] Combat names the shooter of the shot it is about to draw (null = forget it, after the shot). Effect
   * calls of that shot starting at its simulated muzzle `from` are drawn from the animated V2 muzzle instead
   * (MechV2Visual.muzzleWorld); other units, proc / GLB robots and continuations (pierce, deflect) are unchanged.
   * Drawing only: never read back by the simulation.
   */
  shotSource(unit, part = null, index = 0, from = null) {
    const src = this.#src;
    if (!unit || !from || this.headless || !SHOT_ORIGIN_V2.enabled) { src.unit = null; src.part = null; return; }
    src.unit = unit;
    src.part = part;
    src.index = index;
    src.from.copy(from);
  }

  /** [AN1-F7 muzzle] out = drawn start of an effect starting at `from`; false = draw from `from` (read only) */
  #drawnStart(from, out) {
    const src = this.#src;
    const vis = src.unit?.procModel;
    if (!vis?.isMechV2 || !src.part || !this.#near(from, src.from, SHOT_ORIGIN_V2.matchEpsilon)) return false;
    return vis.muzzleWorld(src.part, src.index, out); // false = pose stale / missing (MechV2Visual.poseFresh): simulated
  }

  /** [NM3-W1] Faction that built the fusion part named by shotSource, only for parts with moving nodes (null = native colours) */
  #sourceMaker() {
    const src = this.#src;
    return src.part ? src.unit?.procModel?.motion?.makerOf?.(src.part) ?? null : null;
  }

  /** [NM3-W1] Tells the moving nodes of the shooter about its shot (start `at`); true = they draw it themselves (held beam) */
  #partShot(from, at, to) {
    const src = this.#src;
    const motion = src.part ? src.unit?.procModel?.motion : null;
    if (!motion?.shot || !this.#near(from, src.from, SHOT_ORIGIN_V2.matchEpsilon)) return false;
    try { return motion.shot(src.part, src.index, at, to); } catch (e) { warnVisual(e); return false; }
  }

  /** [NM3-W1] The pass-through orb Combat.launchOrb put into world.orbs right before it asked for this projectile, or null */
  #launchedOrb(from, weapon) {
    const orbs = this.#src.unit?.world?.orbs;
    const o = orbs?.length ? orbs[orbs.length - 1] : null;
    return o && o.attacker === this.#src.unit && o.s?.id === weapon && o.x === from.x && o.z === from.z ? o : null;
  }

  /**
   * [J1] Headless mode for restoring a saved game: no tracers, bursts, particles, indicators, beams or sounds are
   * created and projectiles are not drawn. Everything the simulation depends on still runs: projectile flight and
   * arrival callbacks (Combat.resolveShot), `burn` timers with their onEnd, `custom` items. Visual randomness here
   * (Math.random / ParticleField) never touches world.rng, so skipping it cannot change the simulation.
   * Indicators requested while headless stay missing until the effect is requested again.
   */
  setHeadless(on) {
    this.headless = Boolean(on);
    this.projectiles.headless = this.headless;
    if (this.headless) { this.#pending.kind = PENDING_NONE; this.fxRenderer.clear(); this.#endFlames(); this.partFx.clear(); } // [FX1] visual items end
  }

  /** Loads the explosion data once */
  async preload() {
    this.#loadWeaponFx(); // [FX1] not awaited: data/fxModels.json + effect models load in the background
    try { await loadExplosionData(); } catch (err) { console.warn('[Effects] explosions.json:', err); } // without it units use VFX.mechExplosion
    return this;
  }

  /**
   * Unit death (mech): fire and smoke first, the explosion after the data's `delay` (mech has fallen); kinds without a
   * delay explode at once. Style by unit kind x race from data/explosions.json. Visual only.
   * @param {object} unit  mech / vehicle (uses race, unitId, position, aimHeight)
   * @param {object} [opts]  { fallbackSize } VFX.mechExplosion scale when the data is not loaded
   */
  unitDeath(unit, { fallbackSize = 1 } = {}) {
    if (this.headless) return; // [J1] visual only (the delayed explosion is a visual too)
    const plan = explosionData() ? explosionPlan(unit) : null;
    if (!plan || plan.delay <= 0) { this.explodeUnit(unit, { fallbackSize }); return; }
    this.burn(unit, unit, plan.delay, () => this.explodeUnit(unit, { fallbackSize }));
  }

  /**
   * Immediate explosion in the style of the unit.
   * @param {object} [opts]  { position (default unit.position), size = 1 (multiplier), fallbackSize }
   */
  explodeUnit(unit, { position = unit.position, size = 1, fallbackSize = 1 } = {}) {
    if (this.headless) return; // [J1]
    const plan = explosionData() ? explosionPlan(unit) : null;
    const aim = unit.aimHeight ?? 1;
    if (!plan) { this.burst(VFX.mechExplosion, position.clone(), { size: fallbackSize, heightUnit: aim, sound: 'explosionLarge' }); return; }
    this.burst(plan.layers, position.clone(), { size: plan.size * size, heightUnit: plan.heightByAim ? aim : 1, sound: 'explosionLarge' });
    const field = this.#field();
    const gy = position.y;
    const y = position.y + (plan.heightByAim ? aim * 0.8 : 1);
    for (const name of ['glow', 'smoke', 'debris']) field.spray(name, plan.pools[name], position.x, y, position.z, gy);
  }

  /**
   * Flames and smoke on a dying unit for `duration` s (Infinity-safe; stop() ends it early), at `follow.position`
   * (the unit itself, or the falling ghost of an aircraft). `onEnd` runs when it ends (not on Effects.dispose).
   * @returns {{ stop(): void }}
   */
  burn(unit, follow = unit, duration = 1, onEnd = null) {
    // [J1] headless: the timer and onEnd stay (callers may rely on them), no flames or smoke
    const plan = !this.headless && explosionData() ? explosionPlan(unit) : null;
    const b = plan?.burn ?? null;
    const field = b ? this.#field() : null;
    const aim = unit.aimHeight ?? 1;
    const spread = (unit.radius ?? 1) * (b?.spread ?? 0);
    let flames = 0;
    let puffs = 0;
    const item = {
      life: duration,
      update: (dt) => {
        if (!b) return;
        const density = effectScale();   // [GFX1] visual particle density (own field rng, never world.rng)
        flames += b.flameRate * dt * density;
        puffs += b.smokeRate * dt * density;
        const p = follow.position;
        const y = p.y + aim * b.height;
        while (flames >= 1) { flames -= 1; field.puff(false, b, p.x + (field.rand() - 0.5) * 2 * spread, y, p.z + (field.rand() - 0.5) * 2 * spread); }
        while (puffs >= 1) { puffs -= 1; field.puff(true, b, p.x + (field.rand() - 0.5) * 2 * spread, y, p.z + (field.rand() - 0.5) * 2 * spread); }
      },
      dispose: () => { if (onEnd && !this.#disposed) onEnd(); },
    };
    this.items.push(item);
    return { stop: () => { item.life = 0; } };
  }

  /**
   * Persistent damage smoke on a unit / building while its hp fraction is below the data threshold (light smoke when
   * slightly hurt, thick dark smoke when nearly dead). Ends itself when the target is destroyed / dead / removed, or on
   * dispose(). Purely visual: reads state, never writes it, own seeded generator (no world.rng).
   * @param {object} target  unit or building (uses position, aimHeight | bodyHeight, radius, destroyed / dead / removed)
   * @param {() => number} hpFraction  current hp / maxHp (0..1), evaluated every frame
   * @param {object} [opts]  { kind = 'unit' ('unit' | 'building'), isShown = () => true (fog of war), sizeScale = 1 }
   * @returns {{ dispose(): void }}
   */
  damageSmoke(target, hpFraction, { kind = 'unit', isShown = () => true, sizeScale = 1 } = {}) {
    const spec = damagePlan(kind);
    if (this.headless || !spec || !explosionData()) return { dispose() {} }; // [J1] headless: none
    const field = this.#field();
    let puffs = 0;
    const item = {
      life: Infinity,
      update: (dt) => {
        if (target.destroyed || target.dead || target.removed) { item.life = 0; return; }
        const hp = hpFraction();
        if (hp >= spec.threshold || hp <= 0 || !isShown()) { puffs = 0; return; }
        const sev = Math.min(1, (spec.threshold - hp) / spec.threshold);
        puffs += (spec.rateMin + (spec.rateMax - spec.rateMin) * sev) * dt * effectScale();   // [GFX1]
        if (puffs < 1) return;
        const spread = (target.radius ?? 1) * spec.spread;
        const p = target.position;
        const y = p.y + (kind === 'building' ? (target.bodyHeight ?? 1) : (target.aimHeight ?? 1)) * spec.height;
        while (puffs >= 1) {
          puffs -= 1;
          field.damagePuff(spec, sev, sizeScale, p.x + (field.rand() - 0.5) * 2 * spread, y, p.z + (field.rand() - 0.5) * 2 * spread);
        }
      },
      dispose: () => {},
    };
    this.items.push(item);
    return { dispose: () => { item.life = 0; } };
  }

  #field() {
    return (this.field ??= new ParticleField(this.scene));
  }

  /**
   * Generic timed visual (aircraft crash): `update(dt, item)` runs every frame while it lives (set item.life = 0 to
   * end it early), `dispose()` once at the end. Purely visual – never touches the simulation.
   */
  custom(life, update, dispose) {
    this.items.push({ life, update, dispose });
  }

  /**
   * [A16] One tick of a flamethrower cone: A16.fx.flamePerShot glow puffs from the nozzle spreading inside the cone
   * (half angle `half`, rad) around the yaw `yaw`, each travelling about `range` during its life. Batched in the shared
   * particle field (one instanced mesh for all flames); own visual rng, never world.rng. No allocation.
   * maker (race letter, together with `weapon`): fusion flamethrower in the maker's colour.
   */
  flameCone(from, yaw, range, half, weapon = null, maker = null) {
    if (this.headless) return; // [J1] visual only
    this.#flush();
    if (this.#drawnStart(from, _shotFrom)) from = _shotFrom; // [AN1-F7 muzzle] nozzle of the animated V2 arm
    if (this.#glbOn()) { // [FX1] Proj_Flame cone + held Muzzle_Flame / Impact_Flame_S (weapon = optional id, else the Flame family)
      try {
        const v = (weapon && this.fxMap.byWeapon(weapon, maker)) || this.fxMap.family('Flame');
        if (v?.projectile) {
          _fxDir.set(Math.sin(yaw), 0, Math.cos(yaw));
          const color = v.color >= 0 ? v.color : v.dataColor;
          this.fxRenderer.flame(v.projectile, from, _fxDir, color, range, half);
          this.#flameHold(v, from, color, range);
        }
      } catch (e) { warnVisual(e); }
    }
    if (!explosionData()) return; // the field needs the explosion engine data
    const fx = A16.fx;
    const field = this.#field();
    const pool = field.pools.glow;
    let near = fx.flameColorNear;
    let far = fx.flameColorFar;
    const made = this.#made(weapon, maker);
    if (made) {
      _flameColor.setHex(made.color).toArray(_flameFar);
      _flameColor.lerp(_pWhite, WEAPON_FX.makerFlameWhiten).toArray(_flameNear);
      near = _flameNear;
      far = _flameFar;
    }
    const puffsNow = effectCount(fx.flamePerShot, 1);   // [GFX1] density of the setting, at least one puff so the cone stays visible
    for (let n = 0; n < puffsNow; n++) {
      const a = yaw + (field.rand() * 2 - 1) * half;
      const life = fx.flameLife[0] + field.rand() * (fx.flameLife[1] - fx.flameLife[0]);
      // start speed that covers `range` within the life despite the pool's drag (distance = v0 · (1 − e^(−drag·life)) / drag)
      const speed = fx.flameDrag > 0 ? (range * fx.flameDrag) / (1 - Math.exp(-fx.flameDrag * life)) : range / life;
      const m = field.rand();
      pool.add(from.x, from.y, from.z, Math.sin(a) * speed, fx.flameRise, Math.cos(a) * speed, life,
        fx.flameSize[0], fx.flameSize[1],
        near[0] + (far[0] - near[0]) * m, near[1] + (far[1] - near[1]) * m, near[2] + (far[2] - near[2]) * m,
        0, fx.flameDrag, from.y);
    }
  }

  /**
   * Instant shot (lasers, guns without projectile speed). [FX1] GLB tier: the weapon is recognised by the signature
   * (colour + energy impact sound, WeaponFxMap) or by `weapon` (id, optional, wins) and drawn as a beam / bullet / wave /
   * flame of its model with muzzle flash and impact; simple tier: the old fading line.
   * maker (race letter, pass `weapon` with it): fusion weapon in the maker's colour.
   */
  tracer(from, to, color, impact = DEFAULT_IMPACT, weapon = null, maker = null) {
    if (this.headless) return; // [J1]
    play(impact, { position: to }); // [A6] the shot line ends where it hits; [Z4] event by weapon / hit (Combat)
    this.#flush();
    const start = this.#drawnStart(from, _shotFrom) ? _shotFrom : from; // [AN1-F7 muzzle] drawn from the animated muzzle
    maker ??= this.#sourceMaker(); // [NM3-W1]
    if (this.#partShot(from, start, to)) { // [NM3-W1] held beam: only the hit is drawn here
      const v = this.#glbOn() ? this.fxMap.byWeapon(weapon, maker) : null;
      if (v) { try { this.#spawnImpact(v, to, v.color >= 0 ? v.color : v.dataColor, false); } catch (e) { warnVisual(e); } }
      this.#lastEnd.copy(to); // a deflected beam goes on from here
      this.#hasLastEnd = true;
      return;
    }
    // [NM3-W1b] by weapon id: discharge = wave without a shot line, later shots of a burst = weaker side beams
    const own = weapon && this.#fxReady() ? this.fxMap.byWeapon(weapon, maker) : null;
    if (own?.groundWave && this.#groundWave(own, from, to, color)) return;
    const side = !!own?.sideBeam && this.#src.index > 0 && this.#near(from, this.#src.from, SHOT_ORIGIN_V2.matchEpsilon);
    if (!this.#glbOn()) { const m = this.#made(weapon, maker); this.#simpleTracer(start, to, m && !m.kinetic ? m.color : color, side ? own.sideBeam.strength : 1); return; }
    try {
      const p = this.#pending;
      const c = colorInt(color);
      p.kind = PENDING_TRACER;
      p.variant = null;
      p.list = this.fxMap.instantCandidates(c);
      p.weapon = weapon;
      p.maker = maker;
      p.color = c;
      p.energy = impact === AUDIO.impactEvents.energy;
      p.from.copy(start);
      p.to.copy(to);
      p.length = start.distanceTo(to);
      p.airborne = this.terrain ? to.y - this.terrain(to.x, to.z) > WEAPON_FX.airburstHeight : false;
      p.burst = !weapon && this.fxMap.splashAmbiguous(p.list) ? 0 : BURST_UNKNOWN; // 0 = no burst seen yet
      p.continuation = this.#continuation(from); // simulated start (pierce / deflect points are simulated too)
      p.cancelImpact = false;
      p.side = side; // [NM3-W1b]
      this.#lastEnd.copy(to);
      this.#hasLastEnd = true;
    } catch (e) { this.#pending.kind = PENDING_NONE; warnVisual(e); }
  }

  /**
   * [NM3-W1b] Discharge of variant v at the hit point: the drained shields flash; the simple tier draws the wave here
   * (true = nothing else to draw), the GLB tier goes on to its wave model (#drawInstant).
   */
  #groundWave(v, from, to, color) {
    const src = this.#src;
    const radius = v.splash > 0 ? v.splash : WEAPON_FX.defaultImpactRadius;
    const world = this.#near(from, src.from, SHOT_ORIGIN_V2.matchEpsilon) ? src.unit?.world : null;
    try {
      if (world) this.partFx.shieldPulse(world, to, radius);
      if (this.#glbOn()) return false;
      _fxEnd.copy(to);
      if (this.terrain) _fxEnd.y = this.terrain(to.x, to.z);
      this.partFx.groundWave(_fxEnd, radius, _waveColor.set(v.color >= 0 ? v.color : color));
    } catch (e) { warnVisual(e); }
    return true;
  }

  /**
   * Projectile flying towards a (possibly moving) target; onArrive(point) is called on impact.
   * @param {() => THREE.Vector3} aim  current aim point (homing), evaluated every frame
   * @param {object} [look]  { size (radius, units), shape ('orb' | 'shell' | 'missile' | 'bolt'), color (optional
   *   hex / CSS colour overriding the shape colour and `color`), weapon ([FX1] optional weapon id: its fxModels entry wins
   *   over the signature), maker (race letter of a fusion weapon: maker colour) } – see VFX.projectile (simple tier) and
   *   WEAPON_FX (GLB tier)
   */
  projectile(from, aim, speed, color, onArrive, { size = 0, shape = '', color: lookColor = null, impact = DEFAULT_IMPACT, weapon = null, maker = null } = {}) {
    const cfg = VFX.projectile;
    const r = (size > 0 ? size : cfg.defaultSize) * cfg.sizeScale;
    const spec = cfg.shapes[shape] ?? cfg.shapes.orb;
    if (!this.headless) maker ??= this.#sourceMaker(); // [NM3-W1]
    // fusion weapon: the variant in the maker's colour (null = native colours); visual only
    let made = null;
    if (maker && !this.headless && this.#fxReady()) {
      try {
        const m = this.fxMap.made(this.fxMap.pickProjectile(speed, size, shape, colorInt(lookColor), weapon), maker);
        if (m?.maker) made = m;
      } catch (e) { warnVisual(e); }
    }
    const rec = this.projectiles.launch(from, aim, speed, made && !made.kinetic ? made.color : lookColor ?? spec.color ?? color, onArrive, r, spec, impact);
    // [FX1] visual fields only (the record's flight was set up above, exactly as before)
    if (this.headless) return;
    // [AN1-F7 muzzle] drawn from the animated muzzle: offset that fades over the flight (ProjectileBatch.update)
    const drawn = this.#drawnStart(from, _shotFrom);
    if (drawn) { rec.vOff.subVectors(_shotFrom, from); rec.vPos.copy(_shotFrom); }
    this.#partShot(from, drawn ? _shotFrom : from, null); // [NM3-W1]
    const orb = this.#launchedOrb(from, weapon); // [NM3-W1] drawn along the simulated orb from now on
    if (orb) {
      rec.vOrb = orb; rec.vOrbBy = orb.attacker;
      rec.vOrbLeft = rec.vOrbTotal = orb.left;
      rec.vOff.copy(rec.vPos); // drawn start − place of the orb over the terrain
      rec.vOff.x -= orb.x; rec.vOff.z -= orb.z;
      rec.vOff.y -= (orb.attacker.world?.heightAt(orb.x, orb.z) ?? 0) + orb.height;
    }
    this.#flush();
    if (!this.#glbOn()) return;
    try {
      const v = made ?? this.fxMap.pickProjectile(speed, size, shape, colorInt(lookColor), weapon);
      if (!v?.projectile) return;
      rec.vis = v;
      rec.vSize = (size > 0 ? size : v.fallbackSize) * WEAPON_FX.sizeScale;
      rec.vColor = v.color >= 0 ? v.color : colorInt(lookColor);
      rec.vAge = 0;
      rec.vTotal = -1;
      rec.vTrail = 0;
      rec.vPhase = this.fxRenderer.rand() * FX_TAU;
      rec.vFrom ??= new THREE.Vector3(); // once per pooled record
      rec.vFrom.copy(drawn ? _shotFrom : from); // muzzle flash at the drawn start
      rec.vMuzzle = !!v.muzzle && this.#inArrival === 0 && !this.#continuation(from); // bounced shot: no muzzle flash
    } catch (e) { rec.vis = null; rec.vMuzzle = false; warnVisual(e); }
  }

  /**
   * One-shot layered effect (see VFX in config.js), e.g. VFX.mechExplosion.
   * @param {object[]} layers
   * @param {THREE.Vector3} position  ground point of the effect
   * @param {object} [opts]  { size = 1 (scale multiplier), heightUnit = 1 (layer.height × this), sound ([A6] Sound.js
   *   event; default explosionLarge / explosionSmall by size, SOUND_HOOKS.burstLargeSize), wave ([NM3-W1] { radius, part }:
   *   shock wave with dust in the colour of the part's maker instead of the layers – stomp) }
   */
  burst(layers, position, { size = 1, heightUnit = 1, sound = null, wave = null } = {}) {
    if (this.headless) return; // [J1] no shapes, no sound
    play(sound ?? (size >= SOUND_HOOKS.burstLargeSize ? 'explosionLarge' : 'explosionSmall'), { position });
    if (wave) { // [NM3-W1]
      try { this.partFx.stompWave(position, wave.radius, wave.part); } catch (e) { warnVisual(e); }
      return;
    }
    // [FX1] a weapon splash replaced by the GLB impact of its shot (the sound above stays)
    if ((layers === VFX.splashImpact || layers === VFX.energyImpact) && this.#glbOn()) {
      let skip = false;
      try { skip = this.#absorbBurst(layers, position, size, sound); } catch (e) { warnVisual(e); }
      if (skip) return;
    }
    for (const layer of layers) {
      const obj = this.shapes.acquire(layer.model, layer.color, layer.textured ?? true);
      if (!obj) continue;
      const base = position.clone();
      base.y += (layer.height ?? 0) * heightUnit;
      const duration = layer.duration;
      let t = -(layer.delay ?? 0);
      obj.visible = false;
      obj.position.copy(base);
      obj.rotation.y = Math.random() * Math.PI * 2;
      this.scene.add(obj);
      this.items.push({
        life: duration + (layer.delay ?? 0),
        update: (dt) => {
          t += dt;
          if (t < 0) return;
          const k = Math.min(1, t / duration);
          const s = THREE.MathUtils.lerp(layer.scaleFrom, layer.scaleTo, easeOut(k)) * size;
          obj.visible = true;
          obj.scale.set(s, s * (layer.flatten ?? 1), s);
          obj.rotation.y += (layer.spin ?? 0) * dt;
          obj.material.opacity = THREE.MathUtils.lerp(layer.opacityFrom, layer.opacityTo, k);
          this.shapes.animate(obj, dt, (layer.scroll ?? 0) * dt);
        },
        dispose: () => this.#release(obj),
      });
    }
  }

  /**
   * Indicator that follows a unit until dispose() is called (stun sparks, flames).
   * @param {object} cfg   VFX.stunIndicator / VFX.burnIndicator
   * @param {THREE.Object3D} unit  followed unit (uses position and aimHeight)
   * @param {number} [scale]  extra size multiplier (crews are small)
   * @returns {{ dispose(): void }}
   */
  attach(cfg, unit, scale = 1) {
    const obj = this.headless ? null : this.shapes.acquire(cfg.model, cfg.color, cfg.textured ?? true); // [J1] headless: none
    if (!obj) return { dispose() {} };
    const offset = new THREE.Vector3();
    if (cfg.spread) { // flames at a random spot on the body
      const r = (unit.radius ?? 1) * cfg.spread;
      const a = Math.random() * Math.PI * 2;
      offset.set(Math.cos(a) * r, 0, Math.sin(a) * r);
    }
    const phase = Math.random() * Math.PI * 2;
    this.scene.add(obj);
    const item = {
      life: Infinity,
      update: (dt) => {
        obj.position.copy(unit.position).add(offset);
        obj.position.y += (unit.aimHeight ?? 1) * cfg.height;
        obj.rotation.y += (cfg.spin ?? 0) * dt;
        const wave = Math.sin(this.time * (cfg.pulseSpeed ?? cfg.flickerSpeed ?? 0) + phase);
        const s = cfg.scale * scale * (1 + wave * (cfg.pulse ?? cfg.flicker ?? 0));
        obj.scale.set(s, s * (cfg.flatten ?? 1), s);
        obj.material.opacity = cfg.opacity ?? 1;
        this.shapes.animate(obj, dt, (cfg.scroll ?? 0) * dt);
      },
      dispose: () => this.#release(obj),
    };
    item.update(0);
    this.items.push(item);
    return { dispose: () => { item.life = 0; } };
  }

  /**
   * Straight narrow beam rising from the middle of a building into the sky (R2.hqBeam), in `color`. Follows the
   * building, disappears when `isShown()` is false and is released when the building is destroyed / removed.
   * Purely visual (no simulation state). @param {() => boolean} [isShown]  e.g. fog of war visibility
   * @returns {{ dispose(): void }}
   */
  beam(unit, color, isShown = () => true) {
    if (this.headless) return { dispose() {} }; // [J1]
    const cfg = R2.hqBeam;
    const geo = new THREE.CylinderGeometry(cfg.radius, cfg.radius, cfg.height, cfg.segments, 1, true);
    geo.translate(0, cfg.height / 2, 0); // base at the local origin, rising along +Y
    const coreGeo = new THREE.CylinderGeometry(cfg.radius * cfg.coreRadiusFactor, cfg.radius * cfg.coreRadiusFactor, cfg.height, cfg.segments, 1, true);
    coreGeo.translate(0, cfg.height / 2, 0);
    const makeMat = (opacity) => new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false,
      side: THREE.DoubleSide, blending: THREE.AdditiveBlending, fog: false });
    const mat = makeMat(cfg.opacity);
    const coreMat = makeMat(Math.min(1, cfg.opacity * 1.6));
    const group = new THREE.Group();
    group.add(new THREE.Mesh(geo, mat), new THREE.Mesh(coreGeo, coreMat));
    group.traverse((o) => { if (o.isMesh) { o.renderOrder = VFX.renderOrder; o.castShadow = false; o.receiveShadow = false; o.raycast = () => {}; } });
    this.scene.add(group);
    const phase = (unit.eid ?? 0) * 1.7;
    const item = {
      life: Infinity,
      update: () => {
        if (unit.destroyed || unit.dead || unit.removed) { item.life = 0; return; }
        group.visible = !!isShown();
        group.position.set(unit.position.x, unit.position.y + (unit.bodyHeight ?? 0) * cfg.startFactor, unit.position.z);
        const wave = 1 + cfg.pulse * Math.sin(this.time * cfg.pulseSpeed + phase);
        mat.opacity = cfg.opacity * wave;
        coreMat.opacity = Math.min(1, cfg.opacity * 1.6 * wave);
      },
      dispose: () => { this.scene.remove(group); geo.dispose(); coreGeo.dispose(); mat.dispose(); coreMat.dispose(); },
    };
    item.update();
    this.items.push(item);
    return { dispose: () => { item.life = 0; } };
  }

  update(dt) {
    this.#flush(); // [FX1] the last instant shot of the tick
    this.#hasLastEnd = this.#hasDeflect = false;
    this.time += dt;
    for (const item of this.items) {
      item.life -= dt;
      if (item.life > 0) item.update(dt, item);
    }
    // Compact in place (no per-frame arrays); dispose() may push new items (a crash explosion) after the compaction
    const items = this.items;
    let n = 0;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.life > 0) items[n++] = item;
      else this.#expired.push(item);
    }
    items.length = n;
    this.#drainExpired();
    // [FX1] GLB tier: visual items first, then the projectiles write their instances into the same batches
    const glb = this.#glbOn();
    this.projectiles.renderer = glb ? this.fxRenderer : null;
    if (glb) {
      try { this.fxRenderer.begin(dt); this.fxRenderer.updateItems(dt); } catch (e) { warnVisual(e); }
    }
    try {
      this.projectiles.update(dt);
    } finally {
      if (glb) { try { this.fxRenderer.end(); } catch (e) { warnVisual(e); } }
    }
    this.#flush(); // a shot sent from an arrival callback (pierce) is drawn in its tick
    if (!this.headless) {
      this.field?.update(dt); // [J1] particles are visual only
      this.partFx.update(dt); // [NM3-W1]
      this.#updateFlames();
    }
    try { this.clipFx.update(dt); } catch (e) { warnVisual(e); } // [FX1] W2: visual time (also headless)
  }

  // Each item leaves the list before its dispose() runs, so a throwing dispose is never repeated and the rest still run
  #drainExpired() {
    const expired = this.#expired;
    let error = null;
    while (expired.length) {
      const item = expired.pop();
      try { item.dispose(); } catch (err) { error ??= err; }
    }
    if (error) throw error;
  }

  /** Ends every live item (projectiles, bursts, indicators, a falling aircraft's ghost) and frees the shared geometry */
  dispose() {
    this.#disposed = true;
    const items = this.items;
    this.items = [];
    for (const item of items) this.#expired.push(item);
    try { this.#drainExpired(); } finally {
      this.projectiles.dispose(); this.field?.dispose(); this.field = null;
      this.shapes.dispose(); // [OL2]
      // [FX1] weapon effects: graphics listener, batches, clip pool, models
      this.offGraphics?.(); this.offGraphics = null;
      this.#pending.kind = PENDING_NONE;
      this.#src.unit = null; this.#src.part = null; // [AN1-F7 muzzle]
      this.#endFlames();
      this.fxRenderer.dispose();
      this.clipFx.dispose();
      this.partFx.dispose(); // [NM3-W1]
      this.fxLibrary.dispose();
      this.fxMap = null;
    }
  }

  #expired = []; // recycled list of items finished this frame
  #disposed = false;

  #release(obj) {
    this.scene.remove(obj);
    this.shapes.release(obj);
  }
}

const easeOut = (k) => 1 - (1 - k) * (1 - k);
