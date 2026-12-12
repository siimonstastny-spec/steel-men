// STEEL MEN: Crew - [C88] weapon effects from the RTS GLB models (block RTS FX1): projectiles and beams (ProjectileFx),
// muzzle flashes and impacts (ClipFxPool) by the weapon -> effect map (WeaponFxMap, data/rts/fxModels.json). Owned by
// EffectsView (per-frame drawing of projectiles / beams), fed by ArenaView.onEvent (FIRE, AUX_FIRE, EMP_BLAST, impacts).
// Every call returns whether the GLB effect was drawn: false = the caller draws today's look (box, sparks, ring) - a
// weapon without an entry, a model not loaded yet, the 'simple' tier (effect density minimal, Graphics.weaponFxTier).
//
// Which weapon? Projectiles carry the weapon object in p.fx (ArenaSim.fireProjectile / auxWeapons.js spawnShot, visual
// only; p.fxId === p.id); a network client's mirrored pool has no p.fx - then the owner mech's arm / slot weapon of the
// projectile's kind (no protocol change). Hit events carry no weapon: the nearest tracked projectile that was flying
// towards the point (tracked every frame), else the shooter's last shot (ring of recent FIRE / AUX_FIRE).
// User decisions 2026-12-12 (Crew): EMP impact only after the wave reached its radius; flamethrower = only the GLB cone
// (the flame projectiles are not drawn); muzzle flash at once on FIRE / AUX_FIRE.
// Visual only: never writes the simulation; nothing allocated per frame (tracking records and items are pooled).
import * as THREE from 'three';
import { WEAPON_FX, WEAPON_FX_CLIPS } from '../../config.js';
import { weaponFxTier, onGraphicsChange } from '../../core/Graphics.js';
import { WEAPON_KIND } from '../../sim/world.js';
import { EV_FLAG, SURFACE } from '../../sim/events.js';
import { AUX_KIND, auxWeaponOf } from '../../sim/auxWeapons.js';
import { groundAt } from '../../sim/barriers.js';
import { getFxLibrary } from './FxLibrary.js';
import { loadWeaponFxMap } from './WeaponFxMap.js';
import { ProjectileFx } from './ProjectileFx.js';
import { ClipFxPool } from './ClipFxPool.js';

const DEG = Math.PI / 180;
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _dir = new THREE.Vector3();

export class WeaponFx {
  /**
   * @param {THREE.Scene} scene
   * @param {object} sim  ArenaSim (read only)
   */
  constructor(scene, sim) {
    this.scene = scene;
    this.sim = sim;
    this.library = getFxLibrary();   // shared by every arena of the game (not disposed here)
    this.map = null;                 // WeaponFxMap once loaded
    this.proj = new ProjectileFx(scene, this.library);
    this.clips = new ClipFxPool(scene, this.library);
    this.proj.onWaveFull = (it) => this.#waveFull(it);
    this.tier = weaponFxTier();
    this.loading = false;
    this.disposed = false;
    this.time = 0;
    this.dt = 0;
    this.frame = 0;
    // tracked projectiles (impact matching): records pooled, looked up by shot id
    this.trackList = [];
    this.trackMap = new Map();
    this.trackFree = [];
    // per arm of every mech: held beam flash / beam end, flamethrower cone
    this.armSlots = WEAPON_FX.armSlots;
    const n = Math.max(1, sim.mechs.length) * this.armSlots;
    this.beamSeen = new Uint32Array(n);
    this.beamMuz = new Int32Array(n).fill(-1);
    this.beamImp = new Int32Array(n).fill(-1);
    this.flameLeft = new Float32Array(n);
    this.flameMuz = new Int32Array(n).fill(-1);
    this.flameGeo = new Float32Array(n * 7);   // from x y z, dir x y z, length
    this.flameV = new Array(n).fill(null);
    // ring of recent shots (impact of a shot the tracking never saw)
    const R = WEAPON_FX.recentShots;
    this.rMech = new Int16Array(R).fill(-1);
    this.rTime = new Float64Array(R);
    this.rPos = new Float32Array(R * 3);
    this.rRange = new Float32Array(R);
    this.rV = new Array(R).fill(null);
    this.rKind = new Int8Array(R).fill(-1);   // [C88 review V2] WEAPON_KIND of the shot (melee: no ring impact)
    this.rHead = 0;
    // [C88 review V1] GLB impacts drawn lately (one per place and moment: MISSILE_HIT + HIT_MECH, ray end + its hit ...)
    const D = WEAPON_FX.drawnImpacts;
    this.dPos = new Float32Array(D * 3);
    this.dTime = new Float64Array(D).fill(-Infinity);
    this.dHead = 0;
    // [C88 review V1] impacts known only from the ring: drawn at the next begin() (the tick's AUX_FIRE are in by then)
    const P = WEAPON_FX.pendingImpacts;
    this.pPos = new Float32Array(P * 3);
    this.pShooter = new Int16Array(P);
    this.pSurface = new Int8Array(P);
    this.pDraw = new Uint8Array(P);   // 0 = no variant when queued (kept only for a following ray's AUX_FIRE)
    this.pCount = 0;
    // [C88 review V1] the hits of an EMP blast (HIT_MECH right after EMP_BLAST, same moment) get no GLB impact
    this.empMech = -1;
    this.empT = -1;
    // [C88 review D5] models of the used weapons built (and their shaders compiled once, compile())
    this.needsCompile = false;
    this.offGfx = onGraphicsChange(() => this.#tierChanged());
    if (this.tier === 'glb') this.#startLoad();
  }

  /** GLB effects in use (tier 'glb' and the map loaded); single models may still be loading (their calls return false) */
  get on() {
    return this.tier === 'glb' && this.map !== null && !this.disposed;
  }

  #startLoad() {
    if (this.loading || this.map) return;
    this.loading = true;
    loadWeaponFxMap().then((map) => {
      if (this.disposed) return null;
      this.map = map;
      return this.library.load(map.modelList()).then(() => this.#prewarm());
    }).catch((err) => console.warn('[WeaponFx] effect map:', err))
      .finally(() => { this.loading = false; });
  }

  /** [C88 review D5] Batches and one idle flash / impact instance of every weapon Crew uses, built at loading time */
  #prewarm() {
    if (this.disposed || !this.map || this.tier !== 'glb') return;
    for (const id of this.map.usedRts) {
      const v = this.map.forRts(id);
      if (!v) continue;
      this.proj.batch(v.projectile);
      if (v.muzzle) this.clips.prewarm(v.muzzle, true);
      if (v.impact) this.clips.prewarm(v.impact, false);
    }
    this.needsCompile = true;
  }

  /**
   * [C88 review D5] Once after the models loaded (ArenaView.draw): compiles the shaders of every effect material, so the
   * first shot of the fight does not stall. Everything is made visible for the compile only.
   */
  compile(renderer, camera) {
    if (!this.needsCompile || !this.on) return;
    this.needsCompile = false;
    this.proj.showAll(true);
    this.clips.showIdle(true);
    try { renderer.compile(this.scene, camera); } catch (err) { console.warn('[WeaponFx] compile:', err); } finally {
      this.proj.showAll(false);
      this.clips.showIdle(false);
    }
  }

  #tierChanged() {
    const t = weaponFxTier();
    if (t === this.tier) return;
    if (t !== 'glb') this.clear();
    this.tier = t;
    if (t === 'glb') {
      if (this.map && !this.loading) this.#prewarm();   // limits may have been 0 before
      this.#startLoad();   // minimal -> full: the files are loaded only now
    }
  }

  // ------------------------------------------------------------------ frame (EffectsView.update)

  begin(dt) {
    this.dt = dt;
    this.time += dt;
    this.frame = (this.frame + 1) >>> 0;
    if (this.on) {
      this.proj.begin(dt);
      this.#flushPending();
    } else this.pCount = 0;
  }

  /** [C88 review V3] Tracks a projectile drawn elsewhere (monster blobs): its hits then get no mech weapon's impact */
  track(p) {
    if (this.on) this.#track(p);
  }

  end() {
    if (!this.on) return;
    this.#sweepTracks();
    this.#endBeams();
    this.#updateFlames(this.dt);
    this.proj.end();
    this.clips.update(this.dt);
  }

  /**
   * A flying mech / turret projectile drawn at (x, y, z) (interpolated, own shots from the barrel), unit direction d.
   * @returns true = drawn (or hidden on purpose: a flame projectile), false = draw today's box
   */
  projectile(p, x, y, z, dx, dy, dz, speed) {
    if (!this.on) return false;
    const v = this.#track(p).v;
    if (!v || !v.projectile) return false;
    if (this.proj.mode(v.projectile) === 'length') return true;   // flame: only the cone of the arm (user 2026-12-12)
    const fx = x - p.sx, fz = z - p.sz;
    return this.proj.shot(v, x, y, z, dx, dy, dz, speed, p.id, Math.sqrt(fx * fx + fz * fz));
  }

  /**
   * A held laser beam of arm `ai` of mech `mi` this frame (sim arm.beam*, own from the barrel); hit = it touches a body.
   * Draws the beam (Proj_Laser / Proj_Arc; a flame cone for scale_mode length), the held flash and the held impact.
   */
  armBeam(mi, ai, own, sx, sy, sz, ex, ey, ez, hit) {
    if (!this.on || ai >= this.armSlots) return false;
    const w = this.sim.mechs[mi]?.arms[ai]?.weapon;
    const v = this.map.forWeapon(w);
    if (!v || !v.projectile) return false;
    const half = WEAPON_FX.flameHalfDeg * DEG;
    if (!this.proj.beamNow(v.projectile, v, sx, sy, sz, ex, ey, ez, half)) return false;
    const k = mi * this.armSlots + ai;
    this.beamSeen[k] = this.frame;
    _a.set(sx, sy, sz);
    _b.set(ex, ey, ez);
    _dir.subVectors(_b, _a);
    if (_dir.lengthSq() > WEAPON_FX.minDirSq) _dir.normalize(); else _dir.set(0, 0, -1);
    if (v.muzzle) {
      if (!this.clips.move(this.beamMuz[k], _a, _dir)) {
        this.beamMuz[k] = this.clips.muzzle(v.muzzle, _a, _dir, own ? WEAPON_FX.ownMuzzleScale : this.#muzzleScale(v), v.color, true);
      }
    }
    if (hit && v.impact) {
      if (!this.clips.move(this.beamImp[k], _b)) {
        this.beamImp[k] = this.clips.impact(v.impact, _b, this.#impactScale(v), v.color, this.#air(ex, ey, ez), true);
      }
    } else if (this.beamImp[k] >= 0) {
      this.clips.endHold(this.beamImp[k]);
      this.beamImp[k] = -1;
    }
    return true;
  }

  // ------------------------------------------------------------------ events (ArenaView.onEvent)

  /**
   * FIRE of arm `ai` of mech `mi` at the sim muzzle (x, y, z): records the shot (impact matching) and draws another
   * mech's flash (or flame cone) at once. own = the own mech: only recorded - ArenaView calls ownShot() after the
   * arms' pose of the frame (the flash at the raised barrel). @returns true = a GLB flash (or flame cone) was drawn
   */
  fire(mi, ai, x, y, z, own = false) {
    if (!this.on) return false;
    const m = this.sim.mechs[mi];
    const w = m?.arms[ai]?.weapon;
    if (!w) return false;
    const v = this.map.forWeapon(w);
    _a.set(x, y, z);
    this.#recordShot(mi, v, _a, w.range ?? 0, w.kind);   // also without a variant (a fist: its hit gets no gun impact)
    if (!v || own || w.kind === WEAPON_KIND.melee || w.kind === WEAPON_KIND.laser) return false;   // blows: impact only; beams: armBeam
    mechForward(m, _dir);
    if (v.projectile && this.proj.mode(v.projectile) === 'length') return this.#flame(mi, ai, v, w, _a, _dir, false);
    if (!v.muzzle) return false;
    return this.clips.muzzle(v.muzzle, _a, _dir, this.#muzzleScale(v), v.color) >= 0;
  }

  /**
   * [C88 QA] The own arm `ai`'s shot, after the arms' pose of the frame: pos = the cockpit barrel when it is in view
   * (else null: no flash - the arm is still coming up), dir = the aim (camera forward); (sx, sy, sz) = the sim muzzle
   * (a flame cone starts there when the barrel is not in view, review D2). @returns true = a GLB flash / cone drawn
   */
  ownShot(ai, sx, sy, sz, pos, dir) {
    if (!this.on) return false;
    const mi = this.sim.playerIndex;
    const w = this.sim.mechs[mi]?.arms[ai]?.weapon;
    const v = this.map.forWeapon(w);
    if (!v || w.kind === WEAPON_KIND.melee || w.kind === WEAPON_KIND.laser) return false;
    if (v.projectile && this.proj.mode(v.projectile) === 'length') {
      if (pos) _a.copy(pos); else _a.set(sx, sy, sz);
      _dir.copy(dir);
      return this.#flame(mi, ai, v, w, _a, _dir, true);
    }
    if (!pos || !v.muzzle) return false;
    const s = WEAPON_FX.ownMuzzleScale * (WEAPON_FX.ownMuzzleFamilyScale?.[v.family] ?? 1);
    return this.clips.muzzle(v.muzzle, pos, dir, s, v.color) >= 0;
  }

  /**
   * AUX_FIRE (C85 torso / legs slot). Network client: a PREDICTED own shot has no ray end, the host's SHOWN copy no
   * flash again. @returns bit 1 = GLB flash drawn, bit 2 = GLB ray beam + end drawn
   */
  auxFire(e, own) {
    if (!this.on) return 0;
    const m = this.sim.mechs[e.b];
    const w = m ? auxWeaponOf(m, e.a) : null;
    const v = this.map.forWeapon(w);
    if (!v) return 0;
    _a.set(e.x, e.y, e.z);
    if (!(e.f & EV_FLAG.SHOWN)) this.#recordShot(e.b, v, _a, w.range ?? 0, w.kind);
    const ray = e.d === AUX_KIND.RAY && !(e.f & EV_FLAG.PREDICTED);
    if (ray) {
      _b.set(e.u, e.c, e.v);
      _dir.subVectors(_b, _a);
      if (_dir.lengthSq() > WEAPON_FX.minDirSq) _dir.normalize(); else mechForward(m, _dir);
    } else mechForward(m, _dir);
    let out = 0;
    if (!(e.f & EV_FLAG.SHOWN) && v.muzzle) {
      const s = own ? WEAPON_FX.ownAuxMuzzleScale : this.#muzzleScale(v);
      if (this.clips.muzzle(v.muzzle, _a, _dir, s, v.color) >= 0) out |= 1;
    }
    if (ray && v.projectile && this.proj.mode(v.projectile) === 'beam') {
      if (this.proj.beam(v.projectile, v, _a, _b, WEAPON_FX.raySeconds)) {
        out |= 2;
        // the ray's one impact (review V1, re-verify 1): its HIT / IMPACT events came before this AUX_FIRE and wait in
        // the pending queue - taken out here; the impact at the first hit along the ray (else the ray's end)
        const hit = this.#takeRayHits(e.b, _a, _b);
        const p = hit ? _c : _b;
        if (v.impact && this.clips.impact(v.impact, p, this.#impactScale(v), v.color, this.#air(p.x, p.y, p.z)) >= 0) {
          this.#markDrawn(p.x, p.y, p.z);
        }
      }
    }
    return out;
  }

  /** EMP_BLAST: Proj_EmpWave grows to the radius, Impact_Emp_* only when it got there (user 2026-12-12). own = own mech. */
  emp(e, own) {
    if (!this.on) return false;
    this.empMech = e.a;   // [C88 review V1] its HIT_MECH events of this moment: sparks only
    this.empT = this.time;
    const m = this.sim.mechs[e.a];
    if (!m) return false;
    let w = null;
    if (m.def.aux) for (let k = 0; k < m.def.aux.length; k++) if (m.def.aux[k]?.behavior === AUX_KIND.AREA) w = m.def.aux[k];
    const v = this.map.forWeapon(w);
    if (!v || !v.projectile) return false;
    _a.set(e.x, e.y - (m.def.aimY ?? 0), e.z);   // the wave on the ground (roof / air) under the mech centre
    const it = this.proj.wave(v.projectile, _a, v.color, e.c, v);
    if (!it) return false;
    it.own = own;
    if (!own && v.muzzle) {   // the own mech's centre is the camera: no flash inside the cockpit
      _b.set(e.x, e.y, e.z);
      this.clips.muzzle(v.muzzle, _b, null, this.#muzzleScale(v), v.color);
    }
    return true;
  }

  #waveFull(it) {
    const v = it.payload;
    if (!v?.impact || (it.own && !WEAPON_FX.ownEmpImpact)) return;
    const ref = this.clips.radiusRef(v.impact) || WEAPON_FX.defaultImpactRadius;
    if (this.clips.impact(v.impact, it.from, (it.radius * WEAPON_FX.impactScale) / ref, v.color, false) >= 0) {
      this.#markDrawn(it.from.x, it.from.y, it.from.z);
    }
  }

  /**
   * A projectile / ray hit (IMPACT, MISSILE_HIT, HIT_MECH, HIT_TARGET) at (x, y, z); shooter = mech index (-1 unknown),
   * surface = SURFACE.* (GROUND: impact on the ground with its scorch; anything else: in the air at the point).
   * A tracked projectile at the point decides at once (a monster / turret shot: no GLB impact); else the shooter's
   * recent shot, drawn at the next frame's begin() (review V1). @returns true = a GLB impact drawn or queued
   */
  impact(x, y, z, shooter, surface) {
    if (!this.on) return false;
    if (shooter >= 0 && shooter === this.empMech && this.time === this.empT) return false;   // EMP hits (review V1)
    if (this.#drawnNear(x, y, z)) {
      // [C88 re-verify 2] still queued (never drawn by itself) when the shooter is known: the next ray of a burst hits
      // within dedupeSeconds - its AUX_FIRE must find this point to draw its impact on the surface
      if (shooter >= 0) this.#queue(x, y, z, shooter, surface, false);
      return true;
    }
    const r = this.#trackedAt(x, y, z, shooter);
    if (r) {
      r.used = true;
      return r.v ? this.#drawImpact(r.v, x, y, z, surface) : false;
    }
    // Defense: an unknown shooter is a monster or the building's turret (review V3)
    if (shooter < 0 && this.sim.monsters) return false;
    const v = this.#ringVariant(x, y, z, shooter);
    const has = !!v?.impact;
    // queued also without a variant when the shooter is known: it may be the hit of a C85 ray whose AUX_FIRE follows
    // (auxFire takes it out and draws the ray's impact there, re-verify 1)
    if (!has && shooter < 0) return false;
    if (!this.#queue(x, y, z, shooter, surface, has)) return has && this.#drawImpact(v, x, y, z, surface);   // full: at once
    return has;
  }

  /** Adds a hit to the pending queue (draw = drawn at the next begin() unless taken / covered). @returns false = full */
  #queue(x, y, z, shooter, surface, draw) {
    const k = this.pCount;
    if (k >= this.pShooter.length) return false;
    this.pCount = k + 1;
    this.pPos[k * 3] = x; this.pPos[k * 3 + 1] = y; this.pPos[k * 3 + 2] = z;
    this.pShooter[k] = shooter;
    this.pSurface[k] = surface ?? -1;
    this.pDraw[k] = draw ? 1 : 0;
    return true;
  }

  /** Queued ring impacts of the last frame: drawn unless another GLB impact got there meanwhile */
  #flushPending() {
    const n = this.pCount;
    this.pCount = 0;
    for (let k = 0; k < n; k++) {
      const x = this.pPos[k * 3], y = this.pPos[k * 3 + 1], z = this.pPos[k * 3 + 2];
      if (this.pDraw[k] === 0 || this.#drawnNear(x, y, z)) continue;
      const v = this.#ringVariant(x, y, z, this.pShooter[k]);
      const s = this.pSurface[k];
      if (v?.impact) this.#drawImpact(v, x, y, z, s < 0 ? undefined : s);
    }
  }

  /**
   * [C88 re-verify 1] Removes the queued hits of `shooter` lying along the ray from..to (within matchSlack; they are the
   * ray's own HIT / IMPACT events of this tick). @returns true = one was taken: the first along the ray is in _c
   */
  #takeRayHits(shooter, from, to) {
    const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z;
    const slack2 = WEAPON_FX.matchSlack * WEAPON_FX.matchSlack;
    let n = 0, bestD = Infinity;
    for (let k = 0; k < this.pCount; k++) {
      const o = k * 3, x = this.pPos[o], y = this.pPos[o + 1], z = this.pPos[o + 2];
      if (this.pShooter[k] === shooter && segDist2(x, y, z, from.x, from.y, from.z, dx, dy, dz) <= slack2) {
        const d = dist2(x - from.x, y - from.y, z - from.z);
        if (d < bestD) { bestD = d; _c.set(x, y, z); }
        continue;   // dropped
      }
      if (n !== k) {
        this.pPos[n * 3] = x; this.pPos[n * 3 + 1] = y; this.pPos[n * 3 + 2] = z;
        this.pShooter[n] = this.pShooter[k];
        this.pSurface[n] = this.pSurface[k];
        this.pDraw[n] = this.pDraw[k];
      }
      n++;
    }
    const taken = n !== this.pCount;
    this.pCount = n;
    return taken;
  }

  #drawImpact(v, x, y, z, surface) {
    if (!v.impact) return false;
    _a.set(x, y, z);
    const air = surface !== SURFACE.GROUND && (surface !== undefined || this.#air(x, y, z));
    if (this.clips.impact(v.impact, _a, this.#impactScale(v), v.color, air) < 0) return false;
    this.#markDrawn(x, y, z);
    return true;
  }

  #markDrawn(x, y, z) {
    const i = this.dHead;
    this.dHead = (i + 1) % this.dTime.length;
    this.dPos[i * 3] = x; this.dPos[i * 3 + 1] = y; this.dPos[i * 3 + 2] = z;
    this.dTime[i] = this.time;
  }

  #drawnNear(x, y, z) {
    const r2 = WEAPON_FX.dedupeRadius * WEAPON_FX.dedupeRadius;
    for (let i = 0; i < this.dTime.length; i++) {
      if (this.time - this.dTime[i] > WEAPON_FX.dedupeSeconds) continue;
      if (dist2(x - this.dPos[i * 3], y - this.dPos[i * 3 + 1], z - this.dPos[i * 3 + 2]) < r2) return true;
    }
    return false;
  }

  /** MELEE_HIT (b = striking mech, a = surface): the striker's melee weapon's impact; own = the own blow */
  melee(e, own) {
    if (!this.on) return false;
    const m = this.sim.mechs[e.b];
    if (!m) return false;
    let w = null, tick = -Infinity;
    for (let i = 0; i < m.arms.length; i++) {
      const a = m.arms[i];
      if (a.weapon?.kind === WEAPON_KIND.melee && (a.firedTick ?? -1) > tick) { w = a.weapon; tick = a.firedTick ?? -1; }
    }
    const v = this.map.forWeapon(w);
    if (!v || !v.impact) return false;
    if (this.#drawnNear(e.x, e.y, e.z)) return true;
    _a.set(e.x, e.y, e.z);
    const s = this.#impactScale(v) * (own ? WEAPON_FX.ownMeleeImpactScale : 1);
    if (this.clips.impact(v.impact, _a, s, v.color, e.a !== SURFACE.GROUND) < 0) return false;
    this.#markDrawn(e.x, e.y, e.z);
    return true;
  }

  // ------------------------------------------------------------------ state

  /** Round restart / tier switch: every effect gone (the loaded models stay) */
  clear() {
    this.proj.clear();
    this.clips.clear();
    for (let i = 0; i < this.trackList.length; i++) this.trackFree.push(this.trackList[i]);
    this.trackList.length = 0;
    this.trackMap.clear();
    this.beamMuz.fill(-1); this.beamImp.fill(-1); this.flameMuz.fill(-1);
    this.flameLeft.fill(0);
    this.flameV.fill(null);
    this.rMech.fill(-1);
    this.rV.fill(null);
    this.rKind.fill(-1);
    this.dTime.fill(-Infinity);
    this.pCount = 0;
    this.empMech = -1;
    this.empT = -1;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.offGfx?.();
    this.offGfx = null;
    this.proj.dispose();
    this.clips.dispose();
    this.trackList.length = 0;
    this.trackFree.length = 0;
    this.trackMap.clear();
    this.rV.fill(null);
    this.flameV.fill(null);
  }

  // ------------------------------------------------------------------ helpers

  /** Tracking record of a live projectile (created on its first frame with its weapon variant) */
  #track(p) {
    let r = this.trackMap.get(p.id);
    if (!r) {
      r = this.trackFree.pop() ?? { id: 0, v: null, owner: -1, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, seen: 0, used: false };
      r.id = p.id;
      r.v = this.#variantOf(p);
      r.owner = p.owner;
      r.used = false;
      this.trackMap.set(p.id, r);
      this.trackList.push(r);
    }
    r.x = p.x; r.y = p.y; r.z = p.z;
    r.vx = p.vx; r.vy = p.vy; r.vz = p.vz;
    r.seen = this.frame;
    return r;
  }

  #sweepTracks() {
    const list = this.trackList;
    let n = 0;
    for (let i = 0; i < list.length; i++) {
      const r = list[i];
      if (r.seen !== this.frame) { this.trackMap.delete(r.id); r.v = null; this.trackFree.push(r); continue; }
      list[n++] = r;
    }
    list.length = n;
  }

  /**
   * Weapon variant of a projectile: its p.fx (host / solo), else the owner's newest recorded shot of its kind (review
   * D4: two arms of one kind), else the owner's arm / slot weapon of its kind (client)
   */
  #variantOf(p) {
    if (p.fx && p.fxId === p.id) return this.map.forWeapon(p.fx);
    const m = p.owner >= 0 ? this.sim.mechs[p.owner] : null;
    if (!m) return null;
    const R = this.rMech.length;
    for (let j = 0; j < R; j++) {
      const i = (this.rHead - 1 - j + R) % R;
      if (!this.rV[i] || this.time - this.rTime[i] > WEAPON_FX.recentSeconds) continue;
      if (this.rMech[i] === p.owner && this.rKind[i] === p.kind) return this.rV[i];
    }
    let w = null, tick = -Infinity;
    for (let i = 0; i < m.arms.length; i++) {
      const a = m.arms[i];
      if (a.weapon?.kind === p.kind && (a.firedTick ?? -1) > tick) { w = a.weapon; tick = a.firedTick ?? -1; }
    }
    if (!w && m.def.aux) for (let k = 0; k < m.def.aux.length && !w; k++) if (m.def.aux[k]?.kind === p.kind) w = m.def.aux[k];
    return this.map.forWeapon(w);
  }

  /**
   * The tracked projectile (not yet used) that was flying towards the point, of the shooter when known; also records
   * without a variant (monster blobs, turret shots: the hit gets no GLB impact, review V3). null = none.
   */
  #trackedAt(x, y, z, shooter) {
    // the hit came within the ticks since the last frame
    const ahead = WEAPON_FX.matchTicks * (this.sim.dt || 1 / WEAPON_FX.fallbackHz) + this.dt;
    let best = null, bestD = WEAPON_FX.matchSlack * WEAPON_FX.matchSlack;
    const list = this.trackList;
    for (let i = 0; i < list.length; i++) {
      const r = list[i];
      if (r.used || (shooter >= 0 && r.owner !== shooter)) continue;
      const d = segDist2(x, y, z, r.x, r.y, r.z, r.vx * ahead, r.vy * ahead, r.vz * ahead);
      if (d <= bestD) { bestD = d; best = r; }
    }
    return best;
  }

  /**
   * The shooter's newest recent shot - none when it was a blow (MELEE_HIT draws those, review V2) or a weapon without an
   * effect -, else (shooter unknown) a recent gun shot in reach
   */
  #ringVariant(x, y, z, shooter) {
    const R = this.rMech.length;
    for (let j = 0; j < R; j++) {
      const i = (this.rHead - 1 - j + R) % R;
      const v = this.rV[i];
      if (this.rMech[i] < 0 || this.time - this.rTime[i] > WEAPON_FX.recentSeconds) continue;
      const melee = this.rKind[i] === WEAPON_KIND.melee;
      if (shooter >= 0) { if (this.rMech[i] === shooter) return melee ? null : v; continue; }
      if (!v || melee) continue;
      const d2 = dist2(x - this.rPos[i * 3], y - this.rPos[i * 3 + 1], z - this.rPos[i * 3 + 2]);
      const reach = this.rRange[i] + WEAPON_FX.matchSlack;
      if (d2 <= reach * reach) return v;
    }
    return null;
  }

  #recordShot(mi, v, pos, range, kind) {
    const i = this.rHead;
    this.rHead = (i + 1) % this.rMech.length;
    this.rMech[i] = mi;
    this.rTime[i] = this.time;
    this.rPos[i * 3] = pos.x; this.rPos[i * 3 + 1] = pos.y; this.rPos[i * 3 + 2] = pos.z;
    this.rRange[i] = range;
    this.rV[i] = v;
    this.rKind[i] = kind ?? -1;
  }

  /** Flamethrower shot: the arm's cone (re)starts / follows, the held Muzzle_Flame with it */
  #flame(mi, ai, v, w, pos, dir, own) {
    if (ai >= this.armSlots) return false;
    const k = mi * this.armSlots + ai;
    const g = this.flameGeo;
    g[k * 7] = pos.x; g[k * 7 + 1] = pos.y; g[k * 7 + 2] = pos.z;
    g[k * 7 + 3] = dir.x; g[k * 7 + 4] = dir.y; g[k * 7 + 5] = dir.z;
    g[k * 7 + 6] = Math.min(w.range > 0 ? w.range : WEAPON_FX.flameMaxLength, WEAPON_FX.flameMaxLength);
    this.flameLeft[k] = WEAPON_FX.flameHoldGap;
    this.flameV[k] = v;
    if (v.muzzle && !this.clips.move(this.flameMuz[k], pos, dir)) {
      this.flameMuz[k] = this.clips.muzzle(v.muzzle, pos, dir, own ? WEAPON_FX.ownMuzzleScale : this.#muzzleScale(v), v.color, true);
    }
    return true;
  }

  #updateFlames(dt) {
    const left = this.flameLeft, g = this.flameGeo;
    const half = WEAPON_FX.flameHalfDeg * DEG;
    for (let k = 0; k < left.length; k++) {
      if (left[k] <= 0) continue;
      left[k] -= dt;
      const v = this.flameV[k];
      if (left[k] <= 0 || !v) {
        left[k] = 0;
        this.clips.endHold(this.flameMuz[k]);
        this.flameMuz[k] = -1;
        this.flameV[k] = null;
        continue;
      }
      const o = k * 7, len = g[o + 6];
      this.proj.beamNow(v.projectile, v, g[o], g[o + 1], g[o + 2],
        g[o] + g[o + 3] * len, g[o + 1] + g[o + 4] * len, g[o + 2] + g[o + 5] * len, half);
    }
  }

  /** Beams not drawn this frame: their held flash / end play out */
  #endBeams() {
    const seen = this.beamSeen;
    for (let k = 0; k < seen.length; k++) {
      if (seen[k] === this.frame) continue;
      if (this.beamMuz[k] >= 0) { this.clips.endHold(this.beamMuz[k]); this.beamMuz[k] = -1; }
      if (this.beamImp[k] >= 0) { this.clips.endHold(this.beamImp[k]); this.beamImp[k] = -1; }
    }
  }

  #muzzleScale(v) {
    return v.muzzleFixed > 0 ? v.muzzleFixed * WEAPON_FX.muzzleFixedScale : v.size * WEAPON_FX.muzzleScale;
  }

  #impactScale(v) {
    const ref = this.clips.radiusRef(v.impact) || WEAPON_FX.defaultImpactRadius;
    return (v.impactRadius * WEAPON_FX.impactScale) / ref;
  }

  /** A point higher above the ground than WEAPON_FX_CLIPS.airburstHeight: airburst (no ground parts, no scorch) */
  #air(x, y, z) {
    return y - groundAt(this.sim.world.arena, x, z) > WEAPON_FX_CLIPS.airburstHeight;
  }
}

/** Unit aim direction of a mech (torso yaw = legYaw + twist, pitch; the sim's aim.js convention) into out */
function mechForward(m, out) {
  const yaw = m.legYaw + m.twist, pitch = m.pitch ?? 0;
  const cp = Math.cos(pitch);
  return out.set(-cp * Math.sin(yaw), Math.sin(pitch), -cp * Math.cos(yaw));
}

function dist2(x, y, z) {
  return x * x + y * y + z * z;
}

/** Squared distance of a point to the segment a .. a + d */
function segDist2(px, py, pz, ax, ay, az, dx, dy, dz) {
  const l2 = dx * dx + dy * dy + dz * dz;
  let t = l2 > 0 ? ((px - ax) * dx + (py - ay) * dy + (pz - az) * dz) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return dist2(px - ax - dx * t, py - ay - dy * t, pz - az - dz * t);
}
