// STEEL MEN: Crew - block C10: the mech's own arms seen from the cockpit (viewmodel). Two rigs with fixed node names
//   arm_L | arm_R -> shoulder -> elbow -> wrist -> weapon -> muzzle
// built from grey placeholder parts (COCKPIT_WEAPONS); a GLB with the same node names replaces them (applyModels,
// cockpitModels.js). The rigs live in their own small scene whose root follows the world camera every frame
// (syncToCamera), drawn after the world over a cleared depth buffer: walls never cut the arms, and bob / shake / recoil
// of the view carry them along. All motion is procedural and purely visual:
//   recoil (per weapon type), fist punch (wind-up, strike, hold, return), autocannon barrel spin, laser emitter glow,
//   muzzle flash, walk sway + torso-turn lag, hit jolt; a shot-off arm disappears (the caller adds sparks).
// Graphics: cylinder segments and sway amount follow the effect density tier; no allocation per frame.

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { clamp, lerp } from '../../sim/math.js';
import { qualityTier } from './screens.js';

export const ARM_SIDES = ['L', 'R'];
const SIDE_SIGN = [-1, 1];   // mount 0 = left arm (sim mount muzzle x < 0), mount 1 = right
const FLASH_TYPES = new Set(['rapid', 'projectile', 'missile']);
const MAT_SLOTS = ['body', 'dark', 'glow', 'spin'];

// scratch
const _m = new THREE.Matrix4();
const _e = new THREE.Euler();
const _v = new THREE.Vector3();

const smooth = (t) => t * t * (3 - 2 * t);

export class ArmsView {
  /**
   * @param {{ camera: THREE.PerspectiveCamera, cfg: object, shapes: object, effectScale: number, rng: object }} o
   *   cfg = COCKPIT_ARMS, shapes = COCKPIT_WEAPONS, rng = the view's PRNG (never the simulation's)
   */
  constructor({ camera, cfg, shapes, effectScale = 1, rng }) {
    this.camera = camera;
    this.cfg = cfg;
    this.shapes = shapes;
    this.rng = rng;
    const tier = qualityTier(effectScale);
    this.tier = tier;
    this.segments = cfg.segments[tier] ?? cfg.segments.full;
    this.swayK = cfg.swayTier[tier] ?? 1;
    this.flicker = tier !== 'minimal';

    this.scene = new THREE.Scene();
    const L = cfg.light;
    const sun = new THREE.DirectionalLight(L.sun, L.sunIntensity);
    sun.position.set(L.sunDir.x, L.sunDir.y, L.sunDir.z);
    this.scene.add(new THREE.HemisphereLight(L.sky, L.ground, L.hemi), sun);
    this.root = new THREE.Group();
    this.root.name = 'arms';
    this.root.matrixAutoUpdate = false;
    this.scene.add(this.root);

    const col = cfg.colors;
    this.mat = {
      body: new THREE.MeshLambertMaterial({ color: col.body }),
      dark: new THREE.MeshLambertMaterial({ color: col.dark }),
      flash: new THREE.MeshBasicMaterial({ color: col.flash, transparent: true, blending: THREE.AdditiveBlending,
        depthWrite: false }),
    };
    this.box = new THREE.BoxGeometry(1, 1, 1);
    this.weaponGeo = new Map();   // shape key -> { body, dark, glow, spin } merged geometries (null = none)
    this.models = null;           // loaded GLB parts (applyModels)

    this.arms = [this.makeArm(0), this.makeArm(1)];
    this.lostAt = new THREE.Vector3();
    this.hitT = 0;
    this.layout();
  }

  makeArm(i) {
    const c = this.cfg;
    const node = (name, parent) => { const g = new THREE.Group(); g.name = name; parent.add(g); return g; };
    const arm = new THREE.Group();
    arm.name = `arm_${ARM_SIDES[i]}`;
    this.root.add(arm);
    const shoulder = node('shoulder', arm);
    const upper = new THREE.Mesh(this.box, this.mat.body);
    upper.scale.set(c.upperSize, c.upperSize, c.upperLength);
    upper.position.z = -c.upperLength / 2;
    shoulder.add(upper);
    const elbow = node('elbow', shoulder);
    elbow.position.z = -c.upperLength;
    const fore = new THREE.Mesh(this.box, this.mat.body);
    fore.scale.set(c.foreSize, c.foreSize, c.foreLength);
    fore.position.z = -c.foreLength / 2;
    elbow.add(fore);
    const wrist = node('wrist', elbow);
    wrist.position.z = -c.foreLength;
    const weapon = node('weapon', wrist);
    const muzzle = new THREE.Object3D();
    muzzle.name = 'muzzle';
    weapon.add(muzzle);
    const flash = new THREE.Mesh(this.box, this.mat.flash);
    flash.visible = false;
    muzzle.add(flash);
    const glowMat = new THREE.MeshLambertMaterial({ color: c.colors.dark, emissive: c.colors.glow, emissiveIntensity: 0 });
    return {
      index: i, side: SIDE_SIGN[i], arm, shoulder, elbow, wrist, weapon, muzzle, flash, glowMat,
      placeholders: [upper, fore], parts: [], spin: null, modelBarrels: null, type: null,
      baseX: 0, baseY: 0, baseZ: c.rootZ,
      kick: 0, kickPitch: 0, punchT: -1, flashT: 0, glow: 0, beam: false, spinRate: 0, spinHold: 0,
      lagX: 0, lost: false,
    };
  }

  // ------------------------------------------------------------------------------------------------ weapons

  /** Merged placeholder geometries of one shape key (built once, shared by both arms) */
  weaponGeometry(key) {
    let g = this.weaponGeo.get(key);
    if (g) return g;
    const shape = this.shapes[key] ?? this.shapes.none;
    const lists = { body: [], dark: [], glow: [], spin: [] };
    const axis = shape.spinAxis ?? [0, 0];
    for (const p of shape.parts) {
      const geo = p.box ? new THREE.BoxGeometry(p.box[0], p.box[1], p.box[2])
        : new THREE.CylinderGeometry(p.cyl[0], p.cyl[0], p.cyl[1], this.segments).rotateX(Math.PI / 2);
      if (p.rot) geo.applyMatrix4(_m.makeRotationFromEuler(_e.set(p.rot[0], p.rot[1], p.rot[2])));
      if (p.spin) geo.translate(p.at[0] - axis[0], p.at[1] - axis[1], p.at[2]);
      else geo.translate(p.at[0], p.at[1], p.at[2]);
      lists[p.spin ? 'spin' : p.mat].push(geo);
    }
    g = {};
    for (const k of MAT_SLOTS) {
      const list = lists[k];
      g[k] = list.length ? (list.length === 1 ? list[0] : mergeGeometries(list)) : null;
      if (list.length > 1) for (const geo of list) geo.dispose();
    }
    this.weaponGeo.set(key, g);
    return g;
  }

  /**
   * Weapon per mount (index 0 = left arm, 1 = right): a sim weapon type ('rapid' | 'projectile' | 'missile' | 'melee' |
   * 'laser'), 'shield' (shield arm) or 'none' / null (empty mount)
   */
  setLoadout(types) {
    for (let i = 0; i < this.arms.length; i++) this.setWeapon(i, types[i] ?? 'none');
    this.layout();
  }

  setWeapon(i, type) {
    const a = this.arms[i];
    const key = this.shapes[type] ? type : 'none';
    if (a.type === key) return;
    for (const m of a.parts) m.parent.remove(m);
    a.parts.length = 0;
    if (a.spin) { a.weapon.remove(a.spin); a.spin = null; }
    a.modelBarrels = null;
    a.type = key;
    const shape = this.shapes[key];
    const model = this.models?.weapons?.[key] ?? null;
    if (model) this.attachModel(a, model);
    else {
      const g = this.weaponGeometry(key);
      const add = (geo, mat, parent) => {
        if (!geo) return;
        const m = new THREE.Mesh(geo, mat);
        parent.add(m);
        a.parts.push(m);
      };
      add(g.body, this.mat.body, a.weapon);
      add(g.dark, this.mat.dark, a.weapon);
      add(g.glow, a.glowMat, a.weapon);
      if (g.spin) {
        a.spin = new THREE.Group();
        a.spin.name = 'barrels';
        const axis = shape.spinAxis ?? [0, 0];
        a.spin.position.set(axis[0], axis[1], 0);
        a.weapon.add(a.spin);
        add(g.spin, this.mat.dark, a.spin);
      }
      a.muzzle.position.set(shape.muzzle[0], shape.muzzle[1], shape.muzzle[2]);
    }
    a.weapon.scale.setScalar(this.cfg.weaponScale[key] ?? 1);
    const size = this.cfg.flash.size[key] ?? 0;
    a.flash.scale.set(size, size, size * 1.6);
    a.flash.position.z = -size * 0.6;
    a.flash.visible = false;
    a.flashT = 0;
    a.punchT = -1;
    a.spinRate = 0;
  }

  /** GLB weapon: a clone of its 'weapon' node under our weapon node; muzzle / barrels / glow found by name */
  attachModel(a, model) {
    const copy = model.clone(true);
    a.weapon.add(copy);
    a.parts.push(copy);
    const muzzle = copy.getObjectByName('muzzle');
    if (muzzle) a.muzzle.position.copy(muzzle.position);
    a.modelBarrels = copy.getObjectByName('barrels') ?? null;   // spins like the placeholder barrels
    copy.traverse((o) => {
      if (o.isMesh && o.material && /glow|emission/i.test(o.material.name)) o.material = a.glowMat;
    });
  }

  /**
   * Swaps in loaded GLB parts (cockpitModels.js): { arms: Object3D | null, weapons: { key: Object3D } }; the
   * placeholders stay where a model is missing. Call before / after setLoadout.
   */
  applyModels(models) {
    this.models = models;
    if (models?.arms) {
      for (const a of this.arms) {
        const src = models.arms.getObjectByName(a.arm.name);
        if (!src) continue;
        for (const name of ['shoulder', 'elbow', 'wrist']) {
          const from = src.getObjectByName(name);
          const to = a[name];
          if (!from) continue;
          if (name !== 'shoulder') to.position.copy(from.position);
          for (const child of from.children) {
            if (!child.isMesh) continue;
            const m = child.clone();
            to.add(m);
          }
        }
        for (const p of a.placeholders) p.visible = false;
      }
    }
    const types = this.arms.map((a) => a.type);
    for (const a of this.arms) a.type = null;
    this.setLoadout(types);
  }

  // ------------------------------------------------------------------------------------------------ layout

  /** Places both arm roots so the rest-pose muzzle lands at cfg.muzzleAt of the view (call on resize / fov change) */
  layout() {
    const c = this.cfg;
    const cam = this.camera;
    const tanH = Math.tan((cam.fov * Math.PI) / 360);
    for (const a of this.arms) {
      // rest pose, root at the origin: where does the muzzle end up?
      a.arm.position.set(0, 0, 0);
      this.pose(a, 0, 0, 0);
      a.arm.updateMatrixWorld(true);
      _v.setFromMatrixPosition(a.muzzle.matrixWorld);
      this.root.worldToLocal(_v);
      const z = c.rootZ + _v.z;
      const hh = -z * tanH;
      const at = c.muzzleAtType[a.type] ?? c.muzzleAt;
      const ax = cam.aspect < c.narrowAspect ? c.narrowMuzzleX : at.x;
      a.baseX = a.side * ax * hh * cam.aspect - _v.x;
      a.baseY = at.y * hh - _v.y;
      a.baseZ = c.rootZ;
      a.arm.position.set(a.baseX, a.baseY, a.baseZ);
    }
  }

  /** Joint angles of arm a: extra elbow bend, weapon kick (m back) and kick pitch */
  pose(a, bend, kick, kickPitch) {
    const c = this.cfg;
    a.shoulder.rotation.set(c.restPitch, a.side * c.inward, 0);
    a.elbow.rotation.x = c.elbowBend + bend;
    a.weapon.position.z = kick;
    a.weapon.rotation.x = kickPitch;
  }

  // ------------------------------------------------------------------------------------------------ events

  /** A shot of mount i (FIRE) */
  onFire(i) {
    const a = this.arms[i];
    if (!a || a.lost) return;
    const c = this.cfg;
    const r = c.recoil[a.type];
    if (r) {
      a.kick = Math.min(c.recoilMax, a.kick + r.kick);
      a.kickPitch = Math.min(c.recoilMax, a.kickPitch + r.pitch);
    }
    if (a.type === 'melee') a.punchT = 0;
    if (a.type === 'rapid') a.spinHold = c.barrelSpinHoldSeconds;
    if (FLASH_TYPES.has(a.type)) {
      a.flashT = c.flash.seconds;
      a.flash.visible = true;
      a.flash.rotation.z = this.rng.next() * Math.PI;
    }
  }

  /** Laser beam of mount i on / off (sim arm.beamOn) */
  setBeam(i, on) { if (this.arms[i]) this.arms[i].beam = on; }

  /** The own mech was hit: both arms jolt */
  onHit() { this.hitT = this.cfg.hitShake.seconds; }

  /**
   * Arm i shot off (its part destroyed) or back (new round). Returns true when it was just lost; this.lostAt then
   * holds the elbow's world position (sparks).
   */
  setLost(i, lost) {
    const a = this.arms[i];
    if (!a || a.lost === lost) return false;
    a.lost = lost;
    a.arm.visible = !lost;
    if (!lost) return false;
    a.elbow.getWorldPosition(this.lostAt);
    return true;
  }

  /** World position of mount i's muzzle into out (current frame; false when the arm is gone) */
  muzzleWorld(i, out) {
    const a = this.arms[i];
    if (!a || a.lost) return false;
    a.muzzle.getWorldPosition(out);
    return true;
  }

  // ------------------------------------------------------------------------------------------------ frame

  /** The arms follow the world camera (call after the camera's matrixWorld is final for the frame) */
  syncToCamera() {
    this.root.matrix.copy(this.camera.matrixWorld);
    this.root.matrixWorldNeedsUpdate = true;
  }

  /**
   * @param {number} dt
   * @param {{ bobPhase: number, bobAmp: number, yawRate: number }} motion  view walk bob and torso turn rate (rad/s)
   */
  update(dt, motion) {
    const c = this.cfg;
    const rng = this.rng;
    const k = this.swayK;
    const recoilDecay = Math.exp(-c.recoilReturnPerSec * dt);
    const lagTarget = clamp(motion.yawRate * c.sway.lagPerRadPerSec, -c.sway.lagMax, c.sway.lagMax) * k;
    const follow = Math.min(1, c.sway.followPerSec * dt);
    let shake = 0;
    if (this.hitT > 0) {
      this.hitT -= dt;
      shake = c.hitShake.meters * Math.max(0, this.hitT / c.hitShake.seconds);
    }
    for (const a of this.arms) {
      if (a.lost) continue;
      a.kick *= recoilDecay;
      a.kickPitch *= recoilDecay;

      // fist: wind-up -> strike -> hold -> back
      let pz = 0, bend = 0;
      if (a.punchT >= 0) {
        const P = c.punch;
        a.punchT += dt;
        const t = a.punchT;
        const t1 = P.windup, t2 = t1 + P.strike, t3 = t2 + P.hold, t4 = t3 + P.back;
        if (t < t1) { const e = smooth(t / t1); pz = P.pullZ * e; bend = P.pullBend * e; }
        else if (t < t2) { const e = smooth((t - t1) / P.strike); pz = lerp(P.pullZ, -P.reachZ, e); bend = lerp(P.pullBend, P.reachBend, e); }
        else if (t < t3) { pz = -P.reachZ; bend = P.reachBend; }
        else if (t < t4) { const e = smooth((t - t3) / P.back); pz = lerp(-P.reachZ, 0, e); bend = lerp(P.reachBend, 0, e); }
        else a.punchT = -1;
      }

      // sway: torso-turn lag (both arms) + walk (arms in opposite phase)
      a.lagX += (lagTarget - a.lagX) * follow;
      const ph = motion.bobPhase + a.index * Math.PI;
      const wx = Math.sin(ph) * c.sway.x * motion.bobAmp * k;
      const wy = Math.abs(Math.cos(ph)) * c.sway.y * motion.bobAmp * k;
      const sx = shake > 0 ? rng.range(-shake, shake) : 0;
      const sy = shake > 0 ? rng.range(-shake, shake) : 0;
      a.arm.position.set(a.baseX + a.lagX + wx + sx, a.baseY + wy + sy, a.baseZ + pz);
      this.pose(a, bend, a.kick, a.kickPitch);

      // laser emitter glow
      const G = c.laserGlow;
      a.glow += ((a.beam ? G.on : G.idle) - a.glow) * Math.min(1, G.followPerSec * dt);
      a.glowMat.emissiveIntensity = a.beam && this.flicker ? a.glow * (1 + rng.range(-G.flicker, G.flicker)) : a.glow;

      // autocannon barrels
      const spinNode = a.spin ?? a.modelBarrels;
      if (spinNode) {
        if (a.spinHold > 0) { a.spinHold -= dt; a.spinRate = c.barrelSpinPerSec; }
        else a.spinRate *= Math.exp(-c.barrelSpinDecayPerSec * dt);
        spinNode.rotation.z += a.spinRate * dt;
      }

      // muzzle flash
      if (a.flashT > 0) {
        a.flashT -= dt;
        if (a.flashT <= 0) a.flash.visible = false;
      }
    }
    this.root.updateMatrixWorld(true);
  }

  /** New round: every arm back, no motion left */
  reset() {
    this.hitT = 0;
    for (const a of this.arms) {
      a.kick = a.kickPitch = 0;
      a.punchT = -1;
      a.flashT = 0;
      a.flash.visible = false;
      a.glow = 0;
      a.beam = false;
      a.spinRate = a.spinHold = 0;
      a.lagX = 0;
      a.lost = false;
      a.arm.visible = true;
      a.arm.position.set(a.baseX, a.baseY, a.baseZ);
    }
  }

  /** Triangles and meshes of the arms as drawn now (performance note / dev page) */
  stats(out) {
    out.meshes = 0; out.triangles = 0;
    this.root.traverseVisible((o) => {
      if (!o.isMesh) return;
      out.meshes++;
      const g = o.geometry;
      out.triangles += (g.index ? g.index.count : g.attributes.position.count) / 3;
    });
    return out;
  }

  dispose() {
    this.scene.clear();
    this.box.dispose();
    for (const g of this.weaponGeo.values()) for (const k of MAT_SLOTS) g[k]?.dispose();
    this.weaponGeo.clear();
    for (const m of Object.values(this.mat)) m.dispose();
    for (const a of this.arms) a.glowMat.dispose();
    this.models = null;   // GLB resources belong to cockpitModels (disposeCockpitModels)
  }
}
