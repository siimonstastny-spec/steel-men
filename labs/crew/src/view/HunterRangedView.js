// STEEL MEN: Crew - [C113] Monster Hunter ranged signatures: the TEMPORARY look (stand-ins) until block C111 delivers the
// models and clips (docs/notes/c113-hunter-ranged-signatures.md, docs/monster-hunter/GUIDE.md "Podpisy"). MonstersView
// owns one (a type with rangedSignature data) and calls: pose() from huntPose (the body's wind-up swell), onEvent(),
// update() after its own drawing, dispose(). Works the same on the host and on a network client: zones / flyers come from
// sim.monsters.fx (host: the simulation; client: the snapshot, protocol v28), the monsters' state / attack / yaw from
// their records, short shows (roar cone, flash) from the MONSTER_FX events.
//
// Anim hooks (data monsters.<id>.rangedSignature.anim -> type.rsig.anim): clipOf(m, type) names the clip of the current
// wind-up / strike (cast / charge / roar / flash); a model family with that clip plays it (C111), else the stand-ins here:
//   wind-up   - the body swells (castSwell, breath in); a lure blinks (flash ball pulsing at castGlowHz)
//   slime / lava pools - flat discs (lava pulsing), growing in and shrinking out over puddleFadeSeconds
//   lob / lava ball    - a ball on a drawn arc (ballArcShare x the throw's length; the simulation needs none: over cover)
//                        from the throw's start to its warn circle (LeapMarkers draws the circle)
//   geyser column      - a translucent cylinder of the zone's radius, columnHeight m high, rising and falling over its seconds
//   swarm flyers       - flat flapping diamonds (smoothed between snapshots on a client)
//   beam               - a thin aim line while charging (narrowing as it nears), then the beam (width x beamWidthShare)
//   roar               - a translucent shock cone for roarSeconds;   flash - a white ball for flashSeconds
// Every count / size / colour from rules.defense.hunter.view.ranged (src/config/arena.js); round meshes with fewer
// segments under lowEffectScale effect density; particles x the effect density. No allocation per frame; every mesh /
// geometry / material freed by dispose(). The cockpit's blinding / ink / sway / status icons are HudDefense + ArenaView.

import * as THREE from 'three';
import { clamp, lerp } from '../sim/math.js';
import { EV } from '../sim/events.js';
import { MONSTER_STATE } from '../sim/monsters.js';
import { RSIG, RZONE, RFX, huntAtk, zoneFlies } from '../sim/monsterSig.js';   // import-free module
import { getRenderSettings } from '../core/Graphics.js';

const TAU = Math.PI * 2;
const FLYER_FLAT = 0.3;        // a flyer's body height share of its size (a flat diamond)
const FLYER_SMOOTH = 12;       // 1/s: a client's flyer follows the snapshot this fast (exponential smoothing)
const BALL_SEGMENTS = [10, 8]; // stand-in ball (width, height segments)
const LURE_GLOW_SHARE = 0.25; // the lure's blinking ball while winding up: this share of the flash's size (at most)
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3();
const _d = new THREE.Vector3();
const _e = new THREE.Euler();
const _c = new THREE.Color();
const UP = new THREE.Vector3(0, 1, 0);

/** Clip hook of a signature kind's wind-up (type.rsig.anim key) */
const HOOK = new Array(RSIG.GEYSER + 1).fill('cast');
HOOK[RSIG.ROAR] = 'roar'; HOOK[RSIG.BEAM] = 'charge'; HOOK[RSIG.FLASH] = 'flash';

export class HunterRangedView {
  /**
   * @param {THREE.Scene} scene
   * @param {object} sim  ArenaSim / the network mirror's sim
   * @param {object|null} effects  EffectsView (splat / burst), null = no particles
   */
  constructor(scene, sim, effects = null) {
    this.scene = scene;
    this.sim = sim;
    this.effects = effects;
    this.def = sim.world.defense;
    const c = sim.rules.defense.hunter.view.ranged;
    this.cfg = c;
    this.muzzleShare = sim.rules.defense.hunter.ranged.beamMuzzleShare;
    const fx = sim.monsters.fx;
    const nz = fx ? fx.zones.length : 1, nf = fx ? fx.flyers.length : 1;
    const cap = sim.monsters.list.length;
    this.capacity = cap;
    this.time = 0;
    // per pool slot: the monster the shows belong to, its roar (start, range) and flash (start, place)
    this.id = new Float64Array(cap);
    this.roarT = new Float32Array(cap).fill(-1);
    this.roarR = new Float32Array(cap);
    this.flashT = new Float32Array(cap).fill(-1);
    this.flashX = new Float32Array(cap); this.flashY = new Float32Array(cap); this.flashZ = new Float32Array(cap);
    // per flyer slot: drawn position (smoothed) and its id
    this.flyerId = new Float64Array(nf);
    this.fx = new Float32Array(nf); this.fy = new Float32Array(nf); this.fz = new Float32Array(nf);
    const seg = (getRenderSettings().effectScale ?? 1) < c.lowEffectScale ? c.lowSegments : c.segments;
    this.meshes = [];
    this.geos = [];
    this.mats = [];
    const basic = (color, opacity) => this.mat(new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false }));
    // pools: flat discs
    this.discGeo = this.geo(new THREE.CircleGeometry(1, seg).rotateX(-Math.PI / 2));
    this.slime = this.instanced(this.discGeo, basic(c.slimeColor, c.slimeOpacity), nz);
    this.lava = this.instanced(this.discGeo, basic(0xffffff, c.lavaOpacity), nz);
    this.lavaColor = new THREE.Color(c.lavaColor);
    // lobbed balls (per-instance colour: crystal / lava)
    this.ballGeo = this.geo(new THREE.SphereGeometry(1, BALL_SEGMENTS[0], BALL_SEGMENTS[1]));
    this.balls = this.instanced(this.ballGeo, this.mat(new THREE.MeshBasicMaterial({ color: 0xffffff })), nz);
    this.crystalColor = new THREE.Color(c.crystalColor);
    this.lavaBallColor = new THREE.Color(c.lavaBallColor);
    // geyser columns: an open cylinder 0..1 up
    this.tubeGeo = this.geo(new THREE.CylinderGeometry(1, 1, 1, seg, 1, true).translate(0, 0.5, 0));
    this.columns = this.instanced(this.tubeGeo, basic(c.columnColor, c.columnOpacity), nz);
    // flyers: a flat diamond
    this.flyerGeo = this.geo(new THREE.OctahedronGeometry(1, 0));
    this.flyers = this.instanced(this.flyerGeo, this.mat(new THREE.MeshLambertMaterial({ color: c.flyerColor })), nf);
    // beams / charge lines: the same tube laid along the direction (per monster)
    this.beams = this.instanced(this.tubeGeo, basic(c.beamColor, 1), cap);
    this.charges = this.instanced(this.tubeGeo, basic(c.beamColor, c.chargeOpacity), cap);
    // roar cones: an open cone 0..1 along +Y (tip at 0)
    this.coneGeo = this.geo(new THREE.ConeGeometry(1, 1, seg, 1, true).rotateX(Math.PI).translate(0, 0.5, 0));
    this.roarMat = basic(c.roarColor, c.roarOpacity);
    this.roarMat.side = THREE.DoubleSide;
    this.roars = this.instanced(this.coneGeo, this.roarMat, cap);
    // flash balls (and the lure's blinking while it winds up)
    this.flashMat = basic(c.flashColor, 1);
    this.flashes = this.instanced(this.ballGeo, this.flashMat, cap);
  }

  geo(g) { this.geos.push(g); return g; }
  mat(m) { this.mats.push(m); return m; }

  instanced(geo, mat, n) {
    const mesh = new THREE.InstancedMesh(geo, mat, Math.max(1, n));
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    mesh.count = 0;
    this.scene.add(mesh);
    this.meshes.push(mesh);
    return mesh;
  }

  reset() {
    this.id.fill(0);
    this.roarT.fill(-1);
    this.flashT.fill(-1);
    this.flyerId.fill(0);
    for (const mesh of this.meshes) mesh.count = 0;
  }

  /** The ranged signature attack monster m runs now (its wind-up / strike), null = none (off / another attack) */
  attackOf(m, type) {
    if (m.atk < 0 || !type.attacks) return null;
    const at0 = type.attacks[m.atk];
    if (!at0 || !at0.rsig) return null;
    const at = huntAtk(this.def, at0);
    return at === at0 ? null : at;
  }

  /** The clip hook of monster m's current ranged signature wind-up (type.rsig.anim[hook]: C111's clip name), '' = none */
  clipOf(m, type) {
    if (m.state !== MONSTER_STATE.WINDUP && m.state !== MONSTER_STATE.ATTACK) return '';
    const at = this.attackOf(m, type);
    if (!at) return '';
    const hook = HOOK[at.rsig.kind] ?? 'cast';
    return at.rsig.anim?.[hook] ?? '';
  }

  /** The body of monster m winding up a ranged signature (MonstersView.huntPose): swells; k = the wind-up's progress */
  pose(m, type, st, k, out) {
    if (st !== MONSTER_STATE.WINDUP) return out;
    const at = this.attackOf(m, type);
    if (!at || this.clipOf(m, type)) return out;   // a clip plays the wind-up
    const sw = 1 + this.cfg.castSwell * clamp(k, 0, 1);
    out.sw *= sw; out.sy *= sw;
    return out;
  }

  own(m) {
    const s = m.slot;
    if (this.id[s] === m.id) return;
    this.id[s] = m.id; this.roarT[s] = -1; this.flashT[s] = -1;
  }

  /** A simulation event (MonstersView forwards them): roar / flash shows, particles of impacts and downed flyers */
  onEvent(e) {
    if (e.type !== EV.MONSTER_FX) return;
    const k = getRenderSettings().effectScale ?? 1;
    const fx = this.effects;
    switch (e.b) {
      case RFX.ROAR: case RFX.FLASH: {
        const s = e.a;
        if (s < 0 || s >= this.capacity) return;
        const m = this.sim.monsters.list[s];
        if (!m || m.id !== e.u) return;
        this.own(m);
        if (e.b === RFX.ROAR) { this.roarT[s] = this.time; this.roarR[s] = e.v > 0 ? e.v : m.radius; }
        else { this.flashT[s] = this.time; this.flashX[s] = e.x; this.flashY[s] = e.y; this.flashZ[s] = e.z; }
        break;
      }
      case RFX.IMPACT:
        if (fx) fx.burst(e.x, 0, e.z, Math.round(this.cfg.segments * k));
        break;
      case RFX.FLYER_DOWN: case RFX.FLYER_HIT:
        if (fx) fx.burst(e.x, e.y, e.z, Math.round(this.cfg.lowSegments * k));
        break;
      default: break;
    }
  }

  /**
   * Per frame after MonstersView drew the bodies
   * @param {number} dt frame seconds; frozen = round over (nothing moves)
   */
  update(dt, alpha, frozen = false) {
    const c = this.cfg;
    if (!frozen) this.time += dt;
    const t = this.time;
    const sim = this.sim;
    const fx = sim.monsters.fx;
    let ns = 0, nl = 0, nb = 0, nc = 0, nf = 0;
    if (fx && fx.zoneCount > 0) {
      const zs = fx.zones;
      for (let i = 0; i < zs.length; i++) {
        const z = zs[i];
        if (!z.active) continue;
        if (z.kind === RZONE.SLIME || z.kind === RZONE.LAVA) {   // pools: grow in, shrink out
          const age = z.dur - z.t;
          const f = c.puddleFadeSeconds > 0 ? clamp(Math.min(age, z.t) / c.puddleFadeSeconds, 0, 1) : 1;
          const r = z.r * f;
          _m.makeScale(r, 1, r);
          _m.setPosition(z.x, c.puddleLift * (z.kind === RZONE.LAVA ? 2 : 1), z.z);
          if (z.kind === RZONE.SLIME) this.slime.setMatrixAt(ns++, _m);
          else {
            this.lava.setMatrixAt(nl, _m);
            _c.copy(this.lavaColor).multiplyScalar(1 - c.lavaPulseShare * (0.5 + 0.5 * Math.sin(t * TAU * c.lavaPulseHz + i)));
            this.lava.setColorAt(nl++, _c);
          }
        } else if (zoneFlies(z.kind)) {   // a ball on its arc from the throw's start to the circle
          const k = z.dur > 0 ? clamp(1 - z.t / z.dur, 0, 1) : 1;
          const dx = z.x - z.sx, dz = z.z - z.sz;
          const len = Math.sqrt(dx * dx + dz * dz);
          const h = 4 * c.ballArcShare * len * k * (1 - k);
          _v.set(lerp(z.sx, z.x, k), h + c.ballSize, lerp(z.sz, z.z, k));
          _q.identity();
          _s.setScalar(c.ballSize);
          _m.compose(_v, _q, _s);
          this.balls.setMatrixAt(nb, _m);
          this.balls.setColorAt(nb++, z.kind === RZONE.LOB ? this.crystalColor : this.lavaBallColor);
        } else if (z.kind === RZONE.COLUMN) {   // the geyser's column rises and falls over its seconds
          const k = z.dur > 0 ? clamp(z.t / z.dur, 0, 1) : 0;
          _m.makeScale(z.r, Math.max(1e-3, c.columnHeight * Math.sin(Math.PI * k)), z.r);
          _m.setPosition(z.x, 0, z.z);
          this.columns.setMatrixAt(nc++, _m);
        }
      }
    }
    if (fx && fx.flyerCount > 0) {
      const fs = fx.flyers;
      const follow = frozen ? 0 : 1 - Math.exp(-FLYER_SMOOTH * dt);
      for (let i = 0; i < fs.length; i++) {
        const f = fs[i];
        if (!f.active) { this.flyerId[i] = 0; continue; }
        if (this.flyerId[i] !== f.id) { this.flyerId[i] = f.id; this.fx[i] = f.x; this.fy[i] = f.y; this.fz[i] = f.z; }
        else { this.fx[i] += (f.x - this.fx[i]) * follow; this.fy[i] += (f.y - this.fy[i]) * follow; this.fz[i] += (f.z - this.fz[i]) * follow; }
        const dx = f.x - f.px, dz = f.z - f.pz;
        const yaw = dx * dx + dz * dz > 1e-8 ? Math.atan2(-dx, -dz) : 0;
        _e.set(0, yaw, c.flyerFlapDeg * (Math.PI / 180) * Math.sin(t * TAU * c.flyerFlapHz + i));
        _q.setFromEuler(_e);
        _v.set(this.fx[i], this.fy[i], this.fz[i]);
        _s.set(c.flyerSize, c.flyerSize * FLYER_FLAT, c.flyerSize);
        _m.compose(_v, _q, _s);
        this.flyers.setMatrixAt(nf++, _m);
      }
    }
    // per monster: beams / charge lines, roar cones, flashes and the lure's blink
    let nbm = 0, nch = 0, nr = 0, nfl = 0;
    const list = sim.monsters.list;
    const types = this.def.types;
    for (let i = 0; i < list.length; i++) {
      const m = list[i];
      if (!m.active || !m.alive) continue;
      const type = types[m.type];
      if (!type?.rsig) continue;
      if (this.id[i] !== m.id) this.own(m);
      const at = this.attackOf(m, type);
      const kind = at ? at.rsig.kind : 0;
      const hy = m.height * this.muzzleShare;
      if (kind === RSIG.BEAM && (m.state === MONSTER_STATE.WINDUP || m.state === MONSTER_STATE.ATTACK)) {
        const fire = m.state === MONSTER_STATE.ATTACK;
        let yaw = m.yaw;
        if (!fire && m.strikeTarget >= 0 && m.strikeTarget < sim.mechs.length) {
          const o = sim.mechs[m.strikeTarget];
          yaw = Math.atan2(-(o.x - m.x), -(o.z - m.z));
        }
        const k = !fire && at.windup > 0 ? clamp(1 - m.timer / at.windup, 0, 1) : 1;
        const w = fire ? at.rsig.width * (m.scale ?? 1) * c.beamWidthShare : c.chargeWidth * lerp(1, c.chargeMinShare, k);
        if (fire) nbm = this.line(this.beams, nbm, m, yaw, hy, at.rsig.reach, w);
        else nch = this.line(this.charges, nch, m, yaw, hy, at.rsig.reach, w);
      }
      if (kind === RSIG.FLASH && m.state === MONSTER_STATE.WINDUP) {   // the lure blinks faster as the flash nears
        const k = at.windup > 0 ? clamp(1 - m.timer / at.windup, 0, 1) : 1;
        const b = 0.5 + 0.5 * Math.sin(t * TAU * c.castGlowHz * (1 + k));
        nfl = this.ball(nfl, m.x - Math.sin(m.yaw) * m.radius, hy, m.z - Math.cos(m.yaw) * m.radius,
          c.flashSize * (m.scale ?? 1) * LURE_GLOW_SHARE * (0.5 + 0.5 * b * k));
      }
      if (this.roarT[i] >= 0) {
        const age = t - this.roarT[i];
        if (age > c.roarSeconds) this.roarT[i] = -1;
        else {
          const k = c.roarSeconds > 0 ? age / c.roarSeconds : 1;
          const len = m.radius + this.roarR[i] * k;
          const rad = len * Math.tan(at?.rsig ? at.rsig.halfArc : type.rsig.halfArc);
          _d.set(-Math.sin(m.yaw), 0, -Math.cos(m.yaw));
          _q.setFromUnitVectors(UP, _d);
          _v.set(m.x, hy, m.z);
          _s.set(rad, len, rad);
          _m.compose(_v, _q, _s);
          this.roars.setMatrixAt(nr++, _m);
        }
      }
      if (this.flashT[i] >= 0) {
        const age = t - this.flashT[i];
        if (age > c.flashSeconds) this.flashT[i] = -1;
        else nfl = this.ball(nfl, this.flashX[i], this.flashY[i], this.flashZ[i],
          c.flashSize * (m.scale ?? 1) * (1 - (c.flashSeconds > 0 ? age / c.flashSeconds : 1)));
      }
    }
    this.flush(this.slime, ns); this.flush(this.lava, nl); this.flush(this.balls, nb); this.flush(this.columns, nc);
    this.flush(this.flyers, nf); this.flush(this.beams, nbm); this.flush(this.charges, nch);
    this.flush(this.roars, nr); this.flush(this.flashes, nfl);
    this.roarMat.opacity = c.roarOpacity;
  }

  /** A beam / charge line (instance n of mesh) from monster m's head along yaw, length L, radius w; returns n + 1 */
  line(mesh, n, m, yaw, hy, L, w) {
    const r = Math.max(1e-3, w);
    _d.set(-Math.sin(yaw), 0, -Math.cos(yaw));
    _q.setFromUnitVectors(UP, _d);
    _v.set(m.x, hy, m.z);
    _s.set(r, L, r);
    _m.compose(_v, _q, _s);
    mesh.setMatrixAt(n, _m);
    return n + 1;
  }

  ball(n, x, y, z, r) {
    _v.set(x, y, z);
    _q.identity();
    _s.setScalar(Math.max(1e-3, r));
    _m.compose(_v, _q, _s);
    this.flashes.setMatrixAt(n, _m);
    return n + 1;
  }

  flush(mesh, n) {
    mesh.count = n;
    if (n) {
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
  }

  dispose() {
    for (const mesh of this.meshes) { this.scene.remove(mesh); mesh.dispose(); }
    this.meshes.length = 0;
    for (const g of this.geos) g.dispose();
    for (const m of this.mats) m.dispose();
    this.geos.length = 0; this.mats.length = 0;
  }
}
