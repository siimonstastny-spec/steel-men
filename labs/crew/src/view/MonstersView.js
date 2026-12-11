// STEEL MEN: Crew - the monsters of the Defense mode (block C25), drawn from the simulation's pool (sim.monsters, read
// only, interpolated between ticks). Shapes come from src/view/assets/monsterShapes.js (family = type view.family);
// sizes always from the data (type height / radius, tier size).
//
// Batching: every piece of every family is an instance of one of a few InstancedMeshes keyed by geometry and lighting
// (box / ball / cone / cyl x lit / glow) - about 8 draw calls for all monsters, plus blob shadows (1) and the boss'
// ground warnings (2 per area-attack type). Each frame the batches are refilled compactly (mesh.count = pieces drawn).
//
// Per monster and frame: bones (pivot + rotation) from the state - walk cycle by its speed, the wind-up pose (limbs up,
// body rearing, claws / glow parts flaring to the warn colour, pulsing: the strike is readable), the strike, the
// recovery, death (falls forward, sinks, darkens, shrinks; particles via EffectsView), spawn (grows out of the portal),
// hit flash (monster.hitTick). Far monsters drop their detail pieces (graphics LOD), monsters off screen are skipped.
// No allocation per frame: scratch matrices / colours of the module, typed arrays per pool slot.

import * as THREE from 'three';
import { clamp, lerp, lerpAngle, DEG_TO_RAD } from '../sim/math.js';
import { MONSTER_STATE } from '../sim/monsters.js';
import { EV, EV_FLAG } from '../sim/events.js';
import { weakSpotCenter } from '../sim/raycast.js';   // [C61] debug balls of the weak spots (same centre as the hit test)
import { DEFENSE_VIEW, GRAPHICS } from '../config.js';
import { getRenderSettings } from '../core/Graphics.js';
import { MONSTER_SHAPES, MONSTER_SHAPE_FALLBACK, MONSTER_BONES } from './assets/monsterShapes.js';

const TAU = Math.PI * 2;
const GLOW_ROLES = new Set(['glow', 'claw']);
const ROLE = Object.freeze({ skin: 0, dark: 1, bone: 2, glow: 3, claw: 4 });
const BONE_INDEX = Object.fromEntries(MONSTER_BONES.map((b, i) => [b, i]));
const BONES = MONSTER_BONES.length;
const ROOT = -1;
const SPEED_SMOOTH_PER_SEC = 8;   // walk cycle speed follows the measured speed (no stutter between ticks)
const TREMBLE_HZ = 13;            // wind-up tremble of the limbs ...
const TREMBLE_DEG = 2.5;          // ... at the end of the wind-up
const IDLE_SWAY_HZ = 0.35;        // standing monsters sway a little (not frozen statues)
const IDLE_SWAY_DEG = 1.5;
const SLOT_PHASE = 0.618;         // walk phase offset per pool slot (neighbours do not step in sync)

// scratch
const _m = new THREE.Matrix4();
const _t = new THREE.Matrix4();
const _s = new THREE.Matrix4();
const _root = new THREE.Matrix4();
const _frames = Array.from({ length: BONES }, () => new THREE.Matrix4());
const _e = new THREE.Euler();
const _c = new THREE.Color();
const _v = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _sc = new THREE.Vector3();
const _frustum = new THREE.Frustum();
const _pm = new THREE.Matrix4();
const _sphere = new THREE.Sphere();
const _poseX = new Float32Array(BONES);
const _poseZ = new Float32Array(BONES);
const _poseY = new Float32Array(BONES);   // body bob (unit heights)
const _ws = { x: 0, y: 0, z: 0, r: 0 };   // [C61] weak spot centre / radius (weakSpotCenter)

const smooth = (k) => k * k * (3 - 2 * k);
const easeOut = (k) => 1 - (1 - k) * (1 - k);
/** Pose value of a bone in a shape anim pose: number = X deg, [x, z] = X and Z deg; missing = 0 */
const poseXOf = (v) => (Array.isArray(v) ? v[0] : (v ?? 0)) * DEG_TO_RAD;
const poseZOf = (v) => (Array.isArray(v) ? (v[1] ?? 0) : 0) * DEG_TO_RAD;

/** Geometry of a shape piece (unit size 1; the cone points up +Y) */
function makeGeometry(kind, cfg, ballDetail) {
  switch (kind) {
    case 'box': return new THREE.BoxGeometry(1, 1, 1);
    case 'ball': return new THREE.IcosahedronGeometry(0.5, ballDetail);
    case 'cone': return new THREE.ConeGeometry(0.5, 1, cfg.geometry.coneSegments);
    case 'cyl': return new THREE.CylinderGeometry(0.5, 0.5, 1, cfg.geometry.cylSegments);
    default: return null;
  }
}

/** Defense graphics tier in effect (GRAPHICS.defense by the effect density setting) */
export function defenseGraphics() {
  const d = GRAPHICS.defense;
  return d[getRenderSettings().effectDensity] ?? d.full;
}

export class MonstersView {
  /**
   * @param {THREE.Scene} scene
   * @param {object} sim   ArenaSim with sim.monsters / sim.world.defense (or a stand-in with the same fields: dev page)
   * @param {{ cfg?: object, effects?: object, rng?: object }} [opts]  cfg = DEFENSE_VIEW, effects = EffectsView (death /
   *   hit particles; null = none), rng = the view's PRNG (sim/Rng.js; never the simulation's)
   */
  constructor(scene, sim, { cfg = DEFENSE_VIEW, effects = null, rng = null } = {}) {
    this.scene = scene;
    this.sim = sim;
    this.cfg = cfg;
    this.effects = effects;
    this.rng = rng;
    const def = sim.world.defense;
    this.def = def;
    const capacity = sim.monsters.list.length;
    this.capacity = capacity;
    const ballDetail = defenseGraphics().ballDetail;

    // batches: geometry x lit / glow, created on first use by a family
    this.geometries = {};
    this.litMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
    this.glowMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    this.batches = [];            // { key, geo, glow, mesh, cap, n }
    this.batchByKey = new Map();
    this.families = new Map();    // family name -> compiled family
    const famCount = new Map();   // compiled family -> per batch piece count (capacity planning)
    this.typeFam = def.types.map((t) => {
      const name = MONSTER_SHAPES[t.view?.family] ? t.view.family : MONSTER_SHAPE_FALLBACK;
      let fam = this.families.get(name);
      if (!fam) { fam = this.compileFamily(MONSTER_SHAPES[name], ballDetail); this.families.set(name, fam); famCount.set(fam, fam.batchCount); }
      return fam;
    });
    // per batch: the most pieces any used family puts into it x the pool
    const maxPer = new Int32Array(this.batches.length);
    for (const counts of famCount.values()) for (let b = 0; b < counts.length; b++) maxPer[b] = Math.max(maxPer[b], counts[b]);
    for (let b = 0; b < this.batches.length; b++) {
      const bt = this.batches[b];
      bt.cap = Math.max(1, maxPer[b] * capacity);
      bt.mesh = new THREE.InstancedMesh(bt.geo, bt.glow ? this.glowMat : this.litMat, bt.cap);
      bt.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      for (let i = 0; i < bt.cap; i++) bt.mesh.setColorAt(i, _c.setRGB(1, 1, 1));   // creates instanceColor before the first draw
      bt.mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
      bt.mesh.frustumCulled = false;
      bt.mesh.count = 0;
      scene.add(bt.mesh);
    }

    // colours per type x tier and role; width stretch and effect scale per type
    this.flashColor = new THREE.Color(cfg.flashColor);
    this.warnColor = new THREE.Color(cfg.warnColor);
    this.dieColor = new THREE.Color(cfg.dieDarkColor);
    this.tierCfg = def.tiers.map((tr) => cfg.tiers[tr.view] ?? cfg.tiers[cfg.tierFallback]);
    this.palette = def.types.map((t) => this.tierCfg.map((tc) => {
      const skin = new THREE.Color(t.view?.color ?? 0x888888).lerp(_c.setHex(tc.tint), tc.tintShare);
      const dark = skin.clone().multiplyScalar(cfg.darkShare);
      const bone = new THREE.Color(tc.bone);
      const glow = new THREE.Color(tc.glow).multiplyScalar(cfg.glowIdle);
      const claw = bone.clone().multiplyScalar(cfg.clawIdle);
      return [skin, dark, bone, glow, claw];   // index = ROLE
    }));
    this.ichorColor = def.types.map((t) => new THREE.Color(t.view?.color ?? 0x888888).multiplyScalar(cfg.ichorDarkShare));
    this.width = def.types.map((t, i) => {
      const h = Math.max(1e-3, t.height);
      return clamp(t.radius / h / this.typeFam[i].footprint, cfg.widthMin, cfg.widthMax);
    });
    this.fxScale = def.types.map((t) => Math.max(0.5, t.view?.scale ?? 1));   // death particle count
    // death particle size / throw from the real height (C31: view.scale is relative to the thrall, whose size changed)
    this.fxSize = def.types.map((t) => Math.max(0.5, t.height / cfg.fxRefHeight));

    // blob shadows
    const bc = cfg.blob;
    this.blobGeo = new THREE.CircleGeometry(1, bc.segments).rotateX(-Math.PI / 2);
    this.blobMat = new THREE.MeshBasicMaterial({ color: bc.color, transparent: true, opacity: bc.opacity, depthWrite: false });
    this.blobs = new THREE.InstancedMesh(this.blobGeo, this.blobMat, capacity);
    this.blobs.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.blobs.frustumCulled = false;
    this.blobs.count = 0;
    this.blobs.renderOrder = -1;
    scene.add(this.blobs);

    // ground warnings of area strikes (boss): per area type a sector (fills during the wind-up) and its edge
    const wc = cfg.warn;
    this.warnFillMat = new THREE.MeshBasicMaterial({ color: wc.color, transparent: true, opacity: wc.fillOpacity, depthWrite: false });
    this.warnEdgeMat = new THREE.MeshBasicMaterial({ color: wc.color, transparent: true, opacity: wc.edgeOpacity, depthWrite: false });
    this.warnByType = def.types.map((t) => {
      const a = t.attack;
      if (!a || !a.area || !(a.range > 0)) return null;
      const reach = t.radius + a.range;
      const half = Math.min(Math.PI, a.halfArc ?? Math.PI);
      const start = Math.PI / 2 - half;   // CircleGeometry angle 90 deg = -Z after rotateX(-90 deg) = the front
      const fillGeo = new THREE.CircleGeometry(1, wc.segments, start, half * 2).rotateX(-Math.PI / 2);
      const inner = clamp(1 - wc.edgeWidth / reach, 0, 0.99);
      const edgeGeo = new THREE.RingGeometry(inner, 1, wc.segments, 1, start, half * 2).rotateX(-Math.PI / 2);
      const fill = new THREE.InstancedMesh(fillGeo, this.warnFillMat, wc.max);
      const edge = new THREE.InstancedMesh(edgeGeo, this.warnEdgeMat, wc.max);
      for (const mesh of [fill, edge]) {
        mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        mesh.frustumCulled = false;
        mesh.count = 0;
        mesh.renderOrder = -1;
        scene.add(mesh);
      }
      return { fill, edge, fillGeo, edgeGeo, n: 0 };
    });

    // per pool slot animation state
    this.animId = new Int32Array(capacity);
    this.phase = new Float32Array(capacity);
    this.speedSm = new Float32Array(capacity);
    this.lastX = new Float32Array(capacity);   // drawn position of the last frame: the walk speed is measured from it
    this.lastZ = new Float32Array(capacity);   // (works the same on a network client, whose mirror keeps prevX = x)
    this.time = 0;
    this.drawn = 0;   // monsters drawn last frame (debug / dev page)
  }

  /** Bones in parent-first order, pieces with their batch and local matrix (unit space relative to their bone) */
  compileFamily(shape, ballDetail) {
    const cfg = this.cfg;
    const bones = [];
    const boneIdx = new Int8Array(BONES).fill(-1);
    for (const name of Object.keys(shape.bones)) {
      const b = shape.bones[name];
      const bi = BONE_INDEX[name];
      if (bi === undefined) continue;
      const parent = b.parent === 'root' || !b.parent ? ROOT : BONE_INDEX[b.parent];
      const pAt = parent === ROOT ? [0, 0, 0] : shape.bones[b.parent].at;
      bones.push({ index: bi, parent, rel: [b.at[0] - pAt[0], b.at[1] - pAt[1], b.at[2] - pAt[2]], at: b.at });
      boneIdx[bi] = bones.length - 1;
    }
    const a = shape.anim;
    const windX = new Float32Array(BONES), windZ = new Float32Array(BONES);
    const attX = new Float32Array(BONES), attZ = new Float32Array(BONES);
    for (const name of MONSTER_BONES) {
      const i = BONE_INDEX[name];
      windX[i] = poseXOf(a.windup?.[name]); windZ[i] = poseZOf(a.windup?.[name]);
      attX[i] = poseXOf(a.attack?.[name]); attZ[i] = poseZOf(a.attack?.[name]);
    }
    const parts = [];
    const batchCount = [];
    for (const p of shape.parts) {
      const bi = BONE_INDEX[p.b];
      if (bi === undefined || boneIdx[bi] < 0) continue;
      const glow = GLOW_ROLES.has(p.m);
      const key = `${p.g}:${glow ? 'glow' : 'lit'}`;
      let batch = this.batchByKey.get(key);
      if (batch === undefined) {
        let geo = this.geometries[p.g];
        if (!geo) { geo = makeGeometry(p.g, cfg, ballDetail); if (!geo) continue; this.geometries[p.g] = geo; }
        batch = this.batches.length;
        this.batches.push({ key, geo, glow, mesh: null, cap: 0, n: 0 });
        this.batchByKey.set(key, batch);
      }
      while (batchCount.length <= batch) batchCount.push(0);
      batchCount[batch]++;
      const at = shape.bones[p.b].at;
      const r = p.r ?? [0, 0, 0];
      _e.set(r[0] * DEG_TO_RAD, r[1] * DEG_TO_RAD, r[2] * DEG_TO_RAD);
      const local = new THREE.Matrix4().compose(
        _v.set(p.p[0] - at[0], p.p[1] - at[1], p.p[2] - at[2]), _q.setFromEuler(_e), _sc.set(p.s[0], p.s[1], p.s[2]));
      const flags = p.f ?? '';
      parts.push({
        bone: bi, batch, local, role: ROLE[p.m] ?? ROLE.skin, glow, tier: p.t ?? 0,
        detail: flags.includes('d') || (p.t ?? 0) > 0, grow: flags.includes('g'),
        color: p.c != null ? new THREE.Color(p.c).multiplyScalar(cfg.glowIdle) : null,
      });
    }
    return {
      footprint: shape.footprint, quad: shape.gait === 'quad', bones, parts, batchCount,
      anim: a, windX, windZ, attX, attZ,
      legSwing: a.legSwing * DEG_TO_RAD, armSwing: a.armSwing * DEG_TO_RAD, sway: a.sway * DEG_TO_RAD,
      lean: a.lean * DEG_TO_RAD, tailSway: (a.tailSway ?? 0) * DEG_TO_RAD,
    };
  }

  /** New round: forget animation state */
  reset() {
    this.animId.fill(0);
    this.phase.fill(0);
    this.speedSm.fill(0);
    for (const b of this.batches) b.mesh.count = 0;
    this.blobs.count = 0;
    for (const w of this.warnByType) if (w) { w.fill.count = 0; w.edge.count = 0; }
  }

  /** One simulation event (ArenaView forwards every event of the tick): particles of hits and deaths */
  onEvent(e) {
    const fx = this.effects;
    if (!fx) return;
    const cfg = this.cfg;
    switch (e.type) {
      case EV.HIT_MONSTER: {
        if ((e.f & EV_FLAG.BEAM) && this.rng && this.rng.next() > cfg.beamIchorShare) break;   // beams hit every tick
        const col = this.ichorColor[e.b];
        if (col) fx.splat(e.x, e.y, e.z, cfg.hitIchor, col);
        break;
      }
      case EV.MONSTER_KILLED: {
        const t = this.def.types[e.b];
        if (!t) break;
        const y = t.height * 0.5;
        const k = this.fxScale[e.b];
        const boss = e.v === 1;
        fx.splat(e.x, y, e.z, (boss ? cfg.bossDeathIchor : cfg.deathIchor) * k, this.ichorColor[e.b], this.fxSize[e.b]);
        fx.burst(e.x, y, e.z, (boss ? cfg.bossDeathSparks : cfg.deathSparks) * k);
        break;
      }
      case EV.MONSTER_FIRE: {
        const m = this.sim.monsters.list[e.a];
        const t = m ? this.def.types[m.type] : null;
        if (t) fx.splat(e.x, e.y, e.z, cfg.fireIchor, this.palette[m.type][m.tier][ROLE.glow]);
        break;
      }
      default: break;
    }
  }

  /**
   * @param {number} dt       frame seconds
   * @param {number} alpha    interpolation between the previous and the current tick (1 when frozen)
   * @param {THREE.Camera} [camera]  for the frustum test and the detail LOD (null = draw everything in full detail)
   * @param {boolean} [frozen]  round over: the state is drawn as it is, no walk cycle / sway / tremble
   */
  update(dt, alpha, camera = null, frozen = false) {
    const sim = this.sim;
    const cfg = this.cfg;
    const pool = sim.monsters;
    const list = pool.list;
    const types = this.def.types;
    const tickDt = sim.dt;
    const rules = sim.rules.defense;
    const g = defenseGraphics();
    const lod2 = g.lodDistance * g.lodDistance;
    const blobsOn = g.blobShadows;
    if (!frozen) this.time += dt;
    const time = this.time;
    const pulse = cfg.warnPulseMin + (1 - cfg.warnPulseMin) * (0.5 + 0.5 * Math.sin(time * TAU * cfg.warnPulseHz));
    let camX = 0, camZ = 0, camY = 0;
    if (camera) {
      _pm.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      _frustum.setFromProjectionMatrix(_pm);
      camX = camera.position.x; camY = camera.position.y; camZ = camera.position.z;
    }
    for (let b = 0; b < this.batches.length; b++) this.batches[b].n = 0;
    for (let w = 0; w < this.warnByType.length; w++) if (this.warnByType[w]) this.warnByType[w].n = 0;
    let nb = 0;
    let drawn = 0;
    const bc = cfg.blob;

    for (let slot = 0; slot < list.length; slot++) {
      const m = list[slot];
      if (!m.active) { this.animId[slot] = 0; continue; }
      const x = lerp(m.prevX, m.x, alpha);
      const z = lerp(m.prevZ, m.z, alpha);
      if (this.animId[slot] !== m.id) {
        this.animId[slot] = m.id;
        this.phase[slot] = slot * SLOT_PHASE * TAU;
        this.speedSm[slot] = 0;
        this.lastX[slot] = x; this.lastZ[slot] = z;
      }
      const type = types[m.type];
      if (!type) continue;
      const fam = this.typeFam[m.type];
      const tier = this.tierCfg[m.tier] ?? this.tierCfg[0];
      const yaw = lerpAngle(m.prevYaw, m.yaw, alpha);

      // walk cycle by the speed of the drawn position since the last frame, smoothed (0 once the round is frozen)
      const moved = Math.hypot(x - this.lastX[slot], z - this.lastZ[slot]);
      this.lastX[slot] = x; this.lastZ[slot] = z;
      if (!frozen) {
        if (dt > 0 && moved <= cfg.jumpMeters) {
          this.speedSm[slot] += (moved / dt - this.speedSm[slot]) * Math.min(1, dt * SPEED_SMOOTH_PER_SEC);
        }
        const step = Math.max(1e-3, fam.anim.stepShare * m.height);
        this.phase[slot] += (this.speedSm[slot] * dt * Math.PI) / step;
      } else this.speedSm[slot] = 0;
      const walk = clamp(this.speedSm[slot] / Math.max(1e-3, (m.speed || type.speed) * cfg.speedRefShare), 0, 1);

      // size: data height x tier size; spawn growth; death shrink
      let size = m.height * tier.size;
      const now = frozen ? 0 : alpha * tickDt;
      if (Number.isFinite(m.spawnTick) && m.spawnTick >= 0) {
        const age = (sim.tick - m.spawnTick) * tickDt + now;
        if (age < cfg.spawnSeconds) size *= lerp(cfg.spawnScaleFrom, 1, smooth(clamp(age / cfg.spawnSeconds, 0, 1)));
      }
      // state progress (0..1) at this frame
      const st = m.state;
      const left = Math.max(0, m.timer - now);
      let k = 0;
      if (st === MONSTER_STATE.WINDUP) k = 1 - left / Math.max(1e-3, type.attack.windup);
      else if (st === MONSTER_STATE.ATTACK) k = 1 - left / Math.max(1e-3, rules.strikeSeconds);
      else if (st === MONSTER_STATE.RECOVER) k = 1 - left / Math.max(1e-3, type.attack.recover);
      else if (st === MONSTER_STATE.DYING) k = 1 - left / Math.max(1e-3, rules.dyingSeconds);
      k = clamp(k, 0, 1);
      const dying = st === MONSTER_STATE.DYING;
      if (dying && k > cfg.shrinkFrom) size *= 1 - smooth((k - cfg.shrinkFrom) / (1 - cfg.shrinkFrom));
      if (size <= 1e-3) continue;

      // off screen: skip (bounding sphere around the body)
      if (camera) {
        _sphere.center.set(x, size * 0.5, z);
        _sphere.radius = size * cfg.frustumMargin;
        if (!_frustum.intersectsSphere(_sphere)) continue;
      }
      drawn++;
      const dx = x - camX, dy = size * 0.5 - camY, dz = z - camZ;
      const detail = !camera || dx * dx + dy * dy + dz * dz <= lod2;

      // pose per bone
      this.pose(fam, st, k, walk, this.phase[slot], slot, frozen);

      // root: position, facing, death fall (forward) and sink, size (stretched sideways to the type radius)
      _root.makeRotationY(yaw);
      if (dying) {
        const f = smooth(k);
        _root.multiply(_t.makeRotationX(-cfg.collapseDeg * DEG_TO_RAD * f));
        _root.setPosition(x, -cfg.sinkShare * m.height * f * f, z);
      } else _root.setPosition(x, 0, z);
      const w = size * this.width[m.type];
      _root.multiply(_s.makeScale(w, size, w));
      for (let i = 0; i < fam.bones.length; i++) {
        const bn = fam.bones[i];
        const bi = bn.index;
        _e.set(_poseX[bi], 0, _poseZ[bi]);
        _t.makeRotationFromEuler(_e);
        _t.setPosition(bn.rel[0], bn.rel[1] + _poseY[bi], bn.rel[2]);
        _frames[bi].multiplyMatrices(bn.parent === ROOT ? _root : _frames[bn.parent], _t);
      }

      // colours of this monster
      const pal = this.palette[m.type][m.tier] ?? this.palette[m.type][0];
      const flash = m.hitTick >= 0 && !dying && (sim.tick - m.hitTick) * tickDt + now < cfg.flashSeconds;
      const warnK = st === MONSTER_STATE.WINDUP ? smooth(k) * pulse
        : st === MONSTER_STATE.ATTACK ? 1 : st === MONSTER_STATE.RECOVER ? 1 - smooth(k) : 0;
      const grow = 1 + cfg.growShare * (st === MONSTER_STATE.WINDUP ? smooth(k) : st === MONSTER_STATE.ATTACK ? 1 - k : 0);
      const dieK = dying ? smooth(k) * cfg.dieDarkShare : 0;
      const growth = tier.growth;

      for (let i = 0; i < fam.parts.length; i++) {
        const p = fam.parts[i];
        if (p.tier > growth || (p.detail && !detail)) continue;
        const bt = this.batches[p.batch];
        if (bt.n >= bt.cap) continue;
        _m.multiplyMatrices(_frames[p.bone], p.local);
        if (p.grow && grow !== 1) _m.multiply(_s.makeScale(grow, grow, grow));
        bt.mesh.setMatrixAt(bt.n, _m);
        _c.copy(p.color ?? pal[p.role]);
        if (p.glow) { if (warnK > 0) _c.lerp(this.warnColor, warnK); }
        else if (flash) _c.lerp(this.flashColor, cfg.flashShare);
        if (dieK > 0) _c.lerp(this.dieColor, dieK);
        bt.mesh.setColorAt(bt.n, _c);
        bt.n++;
      }

      if (blobsOn && nb < this.capacity) {
        const r = m.radius * bc.share * (size / Math.max(1e-3, m.height));
        _m.makeScale(r, 1, r);
        _m.setPosition(x, bc.lift, z);
        this.blobs.setMatrixAt(nb++, _m);
      }

      // area strike warning (boss): sector of the reach, filling during the wind-up
      const warn = this.warnByType[m.type];
      if (warn && !dying && (st === MONSTER_STATE.WINDUP || st === MONSTER_STATE.ATTACK) && warn.n < cfg.warn.max) {
        const reach = m.radius + type.attack.range;
        const fill = st === MONSTER_STATE.WINDUP ? Math.max(0.02, k) : 1;
        _t.makeRotationY(yaw);
        _m.makeScale(reach * fill, 1, reach * fill).premultiply(_t);
        _m.setPosition(x, cfg.warn.lift, z);
        warn.fill.setMatrixAt(warn.n, _m);
        _m.makeScale(reach, 1, reach).premultiply(_t);
        _m.setPosition(x, cfg.warn.lift * 1.5, z);
        warn.edge.setMatrixAt(warn.n, _m);
        warn.n++;
      }
    }

    for (let b = 0; b < this.batches.length; b++) {
      const bt = this.batches[b];
      bt.mesh.count = bt.n;
      if (bt.n) { bt.mesh.instanceMatrix.needsUpdate = true; bt.mesh.instanceColor.needsUpdate = true; }
    }
    this.blobs.count = nb;
    if (nb) this.blobs.instanceMatrix.needsUpdate = true;
    const wp = 0.6 + 0.4 * Math.sin(time * TAU * cfg.warn.pulseHz);
    this.warnFillMat.opacity = cfg.warn.fillOpacity * wp;
    for (let w = 0; w < this.warnByType.length; w++) {
      const warn = this.warnByType[w];
      if (!warn) continue;
      warn.fill.count = warn.n;
      warn.edge.count = warn.n;
      if (warn.n) { warn.fill.instanceMatrix.needsUpdate = true; warn.edge.instanceMatrix.needsUpdate = true; }
    }
    this.drawn = drawn;
    if (this.weakMesh?.visible) this.updateWeakSpots();
  }

  /**
   * [C61] Debug / QA (console: steelMenCrew.arena.view.monsters.showWeakSpots(true)): draws every living monster's weak
   * spots as see-through balls straight from the simulation state (sim position / yaw, rest pose - exactly what
   * raycast.js tests, not the animated body). One InstancedMesh, made on first use, freed by dispose().
   */
  showWeakSpots(on = true) {
    if (on && !this.weakMesh) {
      const c = this.cfg.weakSpotDebug;
      let most = 0;
      for (const t of this.def.types) most = Math.max(most, t.weakSpots?.length ?? 0);
      this.weakGeo = new THREE.SphereGeometry(1, c.segments, Math.max(2, c.segments >> 1));
      this.weakMat = new THREE.MeshBasicMaterial({ color: c.color, transparent: true, opacity: c.opacity, depthWrite: false, depthTest: false });
      this.weakCap = Math.max(1, most * this.capacity);
      this.weakMesh = new THREE.InstancedMesh(this.weakGeo, this.weakMat, this.weakCap);
      this.weakMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.weakMesh.frustumCulled = false;
      this.weakMesh.count = 0;
      this.weakMesh.renderOrder = c.renderOrder;
      this.scene.add(this.weakMesh);
    }
    if (this.weakMesh) this.weakMesh.visible = !!on;
    return !!on;
  }

  /** [C61] Refills the debug balls (only while shown) */
  updateWeakSpots() {
    const mesh = this.weakMesh;
    const def = this.def;
    const list = this.sim.monsters.list;
    let n = 0;
    for (let slot = 0; slot < list.length; slot++) {
      const m = list[slot];
      if (!m.alive) continue;
      const type = def.types[m.type];
      const spots = type?.weakSpots;
      if (!spots) continue;
      const tier = def.tiers[m.tier];
      for (let k = 0; k < spots.length && n < this.weakCap; k++) {
        weakSpotCenter(m, type, tier, k, _ws);
        _m.makeScale(_ws.r, _ws.r, _ws.r);
        _m.setPosition(_ws.x, _ws.y, _ws.z);
        mesh.setMatrixAt(n++, _m);
      }
    }
    mesh.count = n;
    if (n) mesh.instanceMatrix.needsUpdate = true;
  }

  /** Bone rotations (_poseX / _poseZ, rad) and the body bob (_poseY, unit heights) for one monster */
  pose(fam, st, k, walk, phase, slot, frozen) {
    _poseX.fill(0); _poseZ.fill(0); _poseY.fill(0);
    const sw = Math.sin(phase);
    const a = fam.anim;
    const B = BONE_INDEX;
    // walk cycle
    if (walk > 0) {
      const leg = sw * fam.legSwing * walk;
      _poseX[B.legL] = leg; _poseX[B.legR] = -leg;
      _poseX[B.legBL] = -leg; _poseX[B.legBR] = leg;      // quad: diagonal pairs (legL + legBR, legR + legBL)
      if (!fam.quad) { _poseX[B.legBL] = 0; _poseX[B.legBR] = 0; }
      const arm = sw * fam.armSwing * walk;
      _poseX[B.armL] = -arm; _poseX[B.armR] = arm;
      _poseY[B.body] = Math.abs(Math.cos(phase)) * a.bob * walk;
      _poseZ[B.body] = sw * fam.sway * walk;
      _poseX[B.body] = -fam.lean * walk;
      _poseX[B.head] = Math.sin(phase * 2) * fam.lean * 0.3 * walk;
      _poseZ[B.tail] = sw * fam.tailSway * walk;
    }
    if (!frozen) {   // a standing monster sways a little; the tail never stops
      _poseZ[B.body] += Math.sin(this.time * TAU * IDLE_SWAY_HZ + slot) * IDLE_SWAY_DEG * DEG_TO_RAD * (1 - walk);
      _poseZ[B.tail] += Math.sin(this.time * TAU * IDLE_SWAY_HZ * 2 + slot) * fam.tailSway * 0.5;
    }
    // attack poses on top
    let wX = 0, aX = 0;   // weights of the windup / attack pose
    if (st === MONSTER_STATE.WINDUP) wX = smooth(k);
    else if (st === MONSTER_STATE.ATTACK) { const e = easeOut(k); wX = 1 - e; aX = e; }
    else if (st === MONSTER_STATE.RECOVER) aX = 1 - smooth(k);
    if (wX === 0 && aX === 0) return;
    const trem = st === MONSTER_STATE.WINDUP && !frozen
      ? Math.sin(this.time * TAU * TREMBLE_HZ + slot) * TREMBLE_DEG * DEG_TO_RAD * wX : 0;
    for (let i = 0; i < BONES; i++) {
      const px = fam.windX[i] * wX + fam.attX[i] * aX;
      const pz = fam.windZ[i] * wX + fam.attZ[i] * aX;
      if (px === 0 && pz === 0) continue;
      _poseX[i] += px + trem;
      _poseZ[i] += pz;
    }
  }

  dispose() {
    for (const b of this.batches) { this.scene.remove(b.mesh); b.mesh.dispose(); }
    this.batches.length = 0;
    for (const key of Object.keys(this.geometries)) this.geometries[key].dispose();
    this.geometries = {};
    this.litMat.dispose();
    this.glowMat.dispose();
    this.scene.remove(this.blobs);
    this.blobs.dispose();
    this.blobGeo.dispose();
    this.blobMat.dispose();
    for (const w of this.warnByType) {
      if (!w) continue;
      this.scene.remove(w.fill, w.edge);
      w.fill.dispose(); w.edge.dispose();
      w.fillGeo.dispose(); w.edgeGeo.dispose();
    }
    this.warnFillMat.dispose();
    this.warnEdgeMat.dispose();
    if (this.weakMesh) {   // [C61] debug balls
      this.scene.remove(this.weakMesh);
      this.weakMesh.dispose(); this.weakGeo.dispose(); this.weakMat.dispose();
      this.weakMesh = null;
    }
  }
}
