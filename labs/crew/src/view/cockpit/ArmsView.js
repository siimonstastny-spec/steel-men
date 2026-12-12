// STEEL MEN: Crew - block C10: the mech's own arms seen from the cockpit (viewmodel). Two rigs with fixed node names
//   arm_L | arm_R -> shoulder -> elbow -> wrist -> weapon -> muzzle
// built from grey placeholder parts (COCKPIT_WEAPONS); a GLB with the same node names replaces them (applyModels,
// cockpitModels.js). The rigs live in their own small scene whose root follows the world camera every frame
// (syncToCamera), drawn after the world over a cleared depth buffer: walls never cut the arms, and bob / shake / recoil
// of the view carry them along. All motion is procedural and purely visual:
//   raise (C13: hanging along the body at rest, up to aim from the simulation's arm.raise, fist wind-up from its
//   swing timer - setRaise / setWindup), recoil (per weapon type), fist punch (wind-up, strike, hold, return), autocannon barrel spin, laser emitter glow,
//   muzzle flash, walk sway + torso-turn lag, hit jolt; a shot-off arm disappears (the caller adds sparks).
// [C60] Defense: a broken arm (setBroken) stays, hangs slack and never rises; brokenSpark() tells the caller when and where
//   to throw a few sparks. Kept apart in setBroken / applyBroken / brokenSpark (+ fields broken, brokenK, sparkT) so the
//   C58 animation core can take the state over as it is (docs/notes/c60-arm-break-service.md, "Pro C58").
// [C17 A2] The arms sit on the robot's real shoulders, the camera is the pilot's eye in the head: the arm roots come from
// the arms file (`eye` -> `arm_L` / `arm_R`; placeholders: COCKPIT_ARMS.shoulder), the aiming pose turns from the real
// shoulder onto the convergence point. Guards a) pauldron outside the view and b) attack visible above the console
// correct this only where the physics fails (layout(): resize / fov / loadout / model load). Drawn with an own camera
// (eyeCamera: same pose / fov as the world camera, near plane close to the eye).
// Graphics: cylinder segments and sway amount follow the effect density tier; no allocation per frame.
// [C58] In the arena this is now only the grey FALLBACK until the own mech type and the animation library have loaded
// (then AnimArms.js: the RTS clips); ArenaView no longer loads an arms file (applyModels stays for dev/cockpit.html).
// buildWeaponGeometry is shared with AnimArms.

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { clamp, lerp } from '../../sim/math.js';
import { qualityTier } from './screens.js';
import { paintColor } from './modelParts.js';

export const ARM_SIDES = ['L', 'R'];
const SIDE_SIGN = [-1, 1];   // mount 0 = left arm (sim mount muzzle x < 0), mount 1 = right
const FLASH_TYPES = new Set(['rapid', 'projectile', 'missile']);
const MAT_SLOTS = ['body', 'dark', 'glow', 'spin'];
const MODEL_JOINTS = ['shoulder', 'elbow', 'wrist', 'weapon'];   // looked up along the chain inside one arm
const HAND_TYPES = new Set(['melee', 'none']);   // with a model arm its own fist is the weapon (placeholder hidden)
const TEAM_PREFIX = /^team/i;                     // model material slots by name prefix (body*, dark*, team*)

// scratch
const _m = new THREE.Matrix4();
const _e = new THREE.Euler();
const _v = new THREE.Vector3();
const _p = new THREE.Vector3();
const _c = new THREE.Color();
const _box = new THREE.Box3();
const _box2 = new THREE.Box3();
const _sphere = new THREE.Sphere();

const smooth = (t) => t * t * (3 - 2 * t);

/**
 * First node in `root`'s subtree named `name` or `name_<n>`: GLTFLoader makes node names unique, so the second arm's
 * joints load as shoulder_1, elbow_1, ... (load time only)
 */
function findNode(root, name) {
  if (!root) return null;
  const re = new RegExp(`^${name}(_\\d+)?$`);
  let hit = null;
  root.traverse((o) => { if (!hit && re.test(o.name)) hit = o; });
  return hit;
}

/**
 * Merged placeholder geometries of one weapon shape (COCKPIT_WEAPONS entry): { body, dark, glow, spin } (null = none of
 * that slot). Shared by ArmsView and the animated cockpit arms (AnimArms, C58); the caller owns and disposes them.
 * Load / event time only (allocates).
 */
export function buildWeaponGeometry(shape, segments) {
  const lists = { body: [], dark: [], glow: [], spin: [] };
  const axis = shape.spinAxis ?? [0, 0];
  for (const p of shape.parts) {
    const geo = p.box ? new THREE.BoxGeometry(p.box[0], p.box[1], p.box[2])
      : new THREE.CylinderGeometry(p.cyl[0], p.cyl[0], p.cyl[1], segments).rotateX(Math.PI / 2);
    if (p.rot) geo.applyMatrix4(_m.makeRotationFromEuler(_e.set(p.rot[0], p.rot[1], p.rot[2])));
    if (p.spin) geo.translate(p.at[0] - axis[0], p.at[1] - axis[1], p.at[2]);
    else geo.translate(p.at[0], p.at[1], p.at[2]);
    lists[p.spin ? 'spin' : p.mat].push(geo);
  }
  const g = {};
  for (const k of MAT_SLOTS) {
    const list = lists[k];
    g[k] = list.length ? (list.length === 1 ? list[0] : mergeGeometries(list)) : null;
    if (list.length > 1) for (const geo of list) geo.dispose();
  }
  return g;
}

/** Weapon geometry slots of buildWeaponGeometry (dispose loops) */
export const WEAPON_SLOTS = MAT_SLOTS;

export class ArmsView {
  /**
   * @param {{ camera: THREE.PerspectiveCamera, cfg: object, shapes: object, effectScale: number, rng: object }} o
   *   cfg = COCKPIT_ARMS, shapes = COCKPIT_WEAPONS, rng = the view's PRNG (never the simulation's),
   *   teamColor = own team paint (0xRRGGBB; model materials team* are multiplied by it; null = unpainted)
   */
  constructor({ camera, cfg, shapes, effectScale = 1, rng, teamColor = null }) {
    this.camera = camera;
    this.cfg = cfg;
    this.shapes = shapes;
    this.rng = rng;
    this.teamColor = teamColor === null || teamColor === undefined ? null : paintColor(new THREE.Color(teamColor), new THREE.Color());
    this.teamMats = new Map();   // model material -> its team-painted clone (owned here)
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

    // [C17] own camera of the arms pass: pose copied from the world camera (syncToCamera), fov / aspect in layout()
    this.eyeCamera = new THREE.PerspectiveCamera(camera.fov, camera.aspect, cfg.camera.near, cfg.camera.far);
    this.eyeCamera.matrixAutoUpdate = false;
    this.eyeCamera.matrixWorldAutoUpdate = false;
    this.guardsOn = true;                    // dev page: off = pure physics (the report still says what fails)
    this.consoleTop = cfg.guard.consoleTop;  // console's top edge (NDC y) for guard b (setConsoleTop)
    this.tanV = 1;                           // tan of the half view, vertical / horizontal (layout)
    this.tanW = 1;
    this.ownGeos = [];                // merged model geometries (applyModels), disposed here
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
    const side = SIDE_SIGN[i];
    const pb = c.placeholderBound;
    return {
      index: i, side, arm, shoulder, elbow, wrist, weapon, muzzle, flash, glowMat,
      placeholders: [upper, fore], parts: [], spin: null, modelBarrels: null, type: null,
      model: false, modelParts: [],   // C12: model arm loaded (its fist holds the weapon), its mesh copies
      weaponHome: new THREE.Vector3(), weaponBase: new THREE.Vector3(),   // weapon node: file position / with grip
      gripLocal: new THREE.Vector3(), held: false,   // fist grip in the wrist; a model fist holding a gun
      // [C17] aiming pose (raise 1): shoulder pitch, yaw onto the convergence point, elbow bend (+ guard b), wrist level
      aimPitch: c.aim.pitch, aimInward: 0, aimBend: c.aim.bend, aimWrist: 0,
      // [C17] eye -> shoulder joint (file or config), pauldron sphere in shoulder space, guard shifts (m):
      // root = shoulderAt + shiftA (always) + shiftB x raise (raised pose only, the rest pose stays physical)
      shoulderAt: new THREE.Vector3(c.shoulder[0] * side, c.shoulder[1], c.shoulder[2]),
      bound: new THREE.Sphere(new THREE.Vector3(pb.at[0] * side, pb.at[1], pb.at[2]), pb.radius),
      base: new THREE.Vector3(), shiftA: new THREE.Vector3(), shiftB: new THREE.Vector3(), bendB: 0,
      // [C17] guard report (dev page): correction amounts (share of the caps 0..1 and m / rad), what holds, anchor NDC
      guard: { a: 0, aOk: true, b: 0, bOk: true, bCap: false, conflict: false, restHidden: true, x: 0, y: 0,
        mx: 0, my: 0, fromFile: false, shiftA: 0, shiftB: 0, bend: 0 },
      kick: 0, kickPitch: 0, punchT: -1, flashT: 0, glow: 0, beam: false, spinRate: 0, spinHold: 0,
      lagX: 0, lost: false,
      raise: 0, raiseTarget: 0,   // [C13] drawn raise (0 = hanging .. 1 = aiming) following the sim's arm.raise
      windup: 0, wound: false,    // [C13] sim melee wind-up progress 0..1; wound = this blow was wound up by the sim
      broken: false, brokenK: 0, sparkT: 0,   // [C60] broken arm (Defense): state, drawn slack 0..1, spark timer
    };
  }

  // ------------------------------------------------------------------------------------------------ weapons

  /** Merged placeholder geometries of one shape key (built once, shared by both arms) */
  weaponGeometry(key) {
    let g = this.weaponGeo.get(key);
    if (g) return g;
    g = buildWeaponGeometry(this.shapes[key] ?? this.shapes.none, this.segments);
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
    const hand = a.model && !model && HAND_TYPES.has(key);   // C12: the model arm's own fist, no placeholder
    if (model) this.attachModel(a, model);
    else if (hand) a.muzzle.position.fromArray(this.cfg.model.fistMuzzle);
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
    // held = a model arm with a gun in its fist (C12 QA): own gun size (cfg.model.weaponScale)
    const M = this.cfg.model;
    a.held = a.model && !hand && key !== 'shield';
    const sizes = a.held ? M.weaponScale : this.cfg.weaponScale;
    const scale = hand || model ? 1 : (sizes[key] ?? 1);
    a.weapon.scale.setScalar(scale);
    this.gripWeapon(a, key, scale, !model && !hand);
    const size = this.cfg.flash.size[key] ?? 0;
    a.flash.scale.set(size, size, size * 1.6);
    a.flash.position.z = -size * 0.6;
    a.flash.visible = false;
    a.flashT = 0;
    a.punchT = -1;
    a.windup = 0;
    a.wound = false;
    a.spinRate = 0;
  }

  /**
   * C12: weapon node position. Placeholder arms: the wrist mount (weaponHome). A model arm holds a placeholder weapon
   * in its fist: the weapon's handle point (cfg.model.weaponGrip, scaled) lands on the fist's grip (cfg.model.grip, x
   * mirrored for the right arm); its own fist (melee / none) puts the muzzle on the fist; a shield stays on the mount.
   */
  gripWeapon(a, key, scale, placeholder) {
    const M = this.cfg.model;
    const b = a.weaponBase.copy(a.weaponHome);
    a.gripLocal.set(M.grip[0] * -a.side, M.grip[1], M.grip[2]);   // grip x is the left arm's (side -1)
    if (!a.model || key === 'shield') return;
    b.copy(a.gripLocal);
    const h = placeholder ? M.weaponGrip[key] : null;
    if (h) b.set(b.x - h[0] * scale, b.y - h[1] * scale, b.z - h[2] * scale);
  }

  /** GLB weapon: a clone of its 'weapon' node under our weapon node; muzzle / barrels / glow found by name */
  attachModel(a, model) {
    const copy = model.clone(true);
    a.weapon.add(copy);
    a.parts.push(copy);
    const muzzle = findNode(copy, 'muzzle');
    if (muzzle) a.muzzle.position.copy(muzzle.position);
    a.modelBarrels = findNode(copy, 'barrels');   // spins like the placeholder barrels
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
      // [C17] the file's eye: arm roots relative to it (no eye = the config shoulder, like the placeholders)
      models.arms.updateMatrixWorld(true);
      const eye = findNode(models.arms, 'eye');
      if (!eye) console.warn('[crew] arms model has no `eye` node, using COCKPIT_ARMS.shoulder');
      for (const a of this.arms) {
        const src = findNode(models.arms, a.arm.name);
        // the joint chain inside this arm only (names may carry the loader's _<n> suffix, see findNode)
        const from = {};
        let parent = src;
        for (const name of MODEL_JOINTS) { from[name] = findNode(parent, name); parent = from[name] ?? parent; }
        if (!from.shoulder || !from.elbow || !from.wrist) continue;   // incomplete arm: keep the placeholders
        for (const name of MODEL_JOINTS) {
          const f = from[name];
          if (!f) continue;
          if (name === 'weapon') { a.weaponHome.copy(f.position); continue; }
          if (name !== 'shoulder') a[name].position.copy(f.position);   // joint lengths come from the file
          this.addModelMeshes(a, a[name], f);
        }
        a.model = true;
        for (const p of a.placeholders) p.visible = false;
        if (eye) {
          src.getWorldPosition(a.shoulderAt).sub(eye.getWorldPosition(_v));
          a.guard.fromFile = true;
        }
        this.modelBound(a, from.shoulder);
      }
    }
    const types = this.arms.map((a) => a.type);
    for (const a of this.arms) a.type = null;
    this.setLoadout(types);
  }

  /**
   * The mesh children of model joint `from` onto our joint `to`, merged per material (C12 QA, fewer draw calls): one
   * geometry per material and joint, baked with each mesh's local transform, so the joint pivot stays. A group that
   * cannot be merged (different vertex attributes) is added as shared-geometry clones. Load time only.
   */
  addModelMeshes(a, to, from) {
    const groups = new Map();   // final material -> source meshes
    for (const child of from.children) {
      if (!child.isMesh || !child.material) continue;
      const mat = TEAM_PREFIX.test(child.material.name ?? '') ? this.teamMaterial(child.material) : child.material;
      let list = groups.get(mat);
      if (!list) { list = []; groups.set(mat, list); }
      list.push(child);
    }
    for (const [mat, list] of groups) {
      let merged = null;
      if (list.length > 1) {
        const geos = list.map((m) => { m.updateMatrix(); return m.geometry.clone().applyMatrix4(m.matrix); });
        merged = mergeGeometries(geos);
        for (const g of geos) g.dispose();
      }
      if (merged) {
        const m = new THREE.Mesh(merged, mat);
        m.name = list[0].name;
        this.ownGeos.push(merged);
        to.add(m);
        a.modelParts.push(m);
        continue;
      }
      for (const src of list) {
        const m = src.clone();
        m.material = mat;
        to.add(m);
        a.modelParts.push(m);
      }
    }
  }

  /**
   * [C17] Pauldron sphere of a model arm (shoulder space) for guard a: its `pauldron_bound` Empty (scale = radius; the
   * second arm's copy loads as pauldron_bound_1), else the bounds of the meshes directly under the file's `shoulder`
   * (sleeve included, larger = on the safe side). Load time only.
   */
  modelBound(a, shoulder) {
    const b = findNode(shoulder, 'pauldron_bound');
    if (b && b.parent === shoulder) {
      a.bound.center.copy(b.position);
      a.bound.radius = Math.abs(b.scale.x);
      return;
    }
    _box.makeEmpty();
    for (const child of shoulder.children) {
      if (!child.isMesh) continue;
      const g = child.geometry;
      if (!g.boundingBox) g.computeBoundingBox();
      child.updateMatrix();
      _box.union(_box2.copy(g.boundingBox).applyMatrix4(child.matrix));
    }
    if (_box.isEmpty()) return;   // keep the placeholder sphere
    _box.getBoundingSphere(_sphere);
    a.bound.copy(_sphere);
  }

  /** Team-painted clone of a model material team* (its colour x the team paint; one per source, owned here) */
  teamMaterial(source) {
    if (!this.teamColor || !source.color) return source;
    let m = this.teamMats.get(source);
    if (!m) {
      m = source.clone();
      m.color.multiply(_c.copy(this.teamColor));
      this.teamMats.set(source, m);
    }
    return m;
  }

  // ------------------------------------------------------------------------------------------------ layout

  /**
   * [C17] Assembles both arms from the eye (call on resize / fov change; loadout and model changes call it too): own
   * camera fov / aspect, arm roots on the real shoulders, the aiming pose onto the convergence point, then the guards
   * a) pauldron outside the view and b) attack visible above the console, each with its minimal correction (a wins).
   * The result per arm is in arm.guard (dev page). Never per frame.
   */
  layout() {
    const cam = this.camera;
    const ec = this.eyeCamera;
    ec.fov = cam.fov;
    ec.aspect = cam.aspect;
    ec.updateProjectionMatrix();
    this.tanV = Math.tan((cam.fov * Math.PI) / 360);
    this.tanW = this.tanV * cam.aspect;
    for (const a of this.arms) {
      this.layoutArm(a);
      this.place(a, 0, 0, 0, a.raise);
      this.pose(a, 0, a.kick, a.kickPitch, a.raise);
    }
  }

  /** [C17] Guard b's console top edge (NDC y, e.g. -1 + 2 x sideHeight x u / h; null = config); re-lays the arms */
  setConsoleTop(ndcY) {
    this.consoleTop = ndcY ?? this.cfg.guard.consoleTop;
    this.layout();
  }

  /** [C17] Guards on / off (dev page: off = the pure physics, arm.guard still reports what fails) */
  setGuards(on) {
    this.guardsOn = !!on;
    this.layout();
  }

  /**
   * [C17] Guards of one arm: the smallest share of a)'s caps that hides the pauldron (rest and aiming pose), then the
   * smallest share of b)'s caps that shows the raised anchor, stopping where b) would break a)
   */
  layoutArm(a) {
    const G = this.cfg.guard;
    const g = a.guard;
    const n = Math.max(1, G.steps);
    const on = this.guardsOn;
    this.setGuardB(a, 0);
    let ta = 0;
    g.aOk = false;
    for (let k = 0; k <= n; k++) {
      ta = k / n;
      this.setGuardA(a, ta);
      if (this.boundHidden(a, 0) && this.boundHidden(a, 1)) { g.aOk = true; break; }
      if (!on) break;
    }
    if (!g.aOk) ta = on ? 1 : 0;
    this.setGuardA(a, ta);
    let tb = 0;
    g.bOk = false;
    g.conflict = false;
    for (let k = 0; k <= n; k++) {
      const t = k / n;
      this.setGuardB(a, t);
      if (k > 0 && !(g.aOk && this.boundHidden(a, 1))) { g.conflict = true; break; }
      tb = t;
      if (this.attackVisible(a)) { g.bOk = true; break; }
      if (!on) break;
    }
    this.setGuardB(a, tb);
    this.attackVisible(a);   // anchor NDC of the chosen pose for the report
    // muzzle NDC of the raised pose (report; joint matrices are current from attackVisible)
    _p.copy(a.muzzle.position).applyMatrix4(a.weapon.matrix).applyMatrix4(a.wrist.matrix).applyMatrix4(a.elbow.matrix)
      .applyMatrix4(a.shoulder.matrix).add(a.arm.position);
    const md = -_p.z;
    g.mx = md > this.eyeCamera.near ? _p.x / (md * this.tanW) : NaN;
    g.my = md > this.eyeCamera.near ? _p.y / (md * this.tanV) : NaN;
    g.bCap = !g.bOk && !g.conflict && tb >= 1;   // b stopped at its caps (accepted: fist at the console edge)
    g.restHidden = this.restHidden(a);
    g.a = ta;
    g.b = tb;
    g.shiftA = a.shiftA.length();
    g.shiftB = a.shiftB.length();
    g.bend = a.bendB;
  }

  /** [C17] Guard a) at share t of its caps: the shoulder out / back (rest and raised pose) */
  setGuardA(a, t) {
    const G = this.cfg.guard;
    a.shiftA.set(a.side * G.outMax * t, 0, G.backMax * t);
    a.base.copy(a.shoulderAt).add(a.shiftA);
    this.aimPose(a);
  }

  /** [C17] Guard b) at share t of its caps: elbow up, the shoulder forward / inward (raised pose only) */
  setGuardB(a, t) {
    const G = this.cfg.guard;
    a.shiftB.set(-a.side * G.inwardMax * t, 0, -G.forwardMax * t);
    a.bendB = G.bendMax * t;
    this.aimPose(a);
  }

  /**
   * [C17] Aiming pose of arm a from its raised root: pitch / bend from the config (+ guard b's bend), yaw from the
   * shoulder onto the convergence point (tracerConvergeM ahead of the eye), the wrist levels the fist / gun
   */
  aimPose(a) {
    const c = this.cfg;
    a.aimPitch = c.aim.pitch;
    a.aimBend = c.aim.bend + a.bendB;
    const x = a.base.x + a.shiftB.x;
    const z = a.base.z + a.shiftB.z;   // > 0 = behind the eye
    a.aimInward = Math.atan2(Math.abs(x), c.tracerConvergeM + z);
    a.aimWrist = -(a.aimPitch + a.aimBend) * c.aim.wristLevel;
  }

  /** [C17] Pose arm a at `raise` without motion offsets (layout tests) */
  testPose(a, raise) {
    this.place(a, 0, 0, 0, raise);
    this.pose(a, 0, 0, 0, raise);
  }

  /** [C17] Is arm a's pauldron sphere wholly outside the view at `raise`? */
  boundHidden(a, raise) {
    this.testPose(a, raise);
    a.shoulder.updateMatrix();
    _p.copy(a.bound.center).applyMatrix4(a.shoulder.matrix).add(a.arm.position);
    return this.sphereOutside(_p, a.bound.radius);
  }

  /**
   * [C17] Guard b) test: the raised anchor inside the view (edge margin) and aboveConsole over the console top; writes
   * its NDC into arm.guard.x / y (NaN = behind the near plane)
   */
  attackVisible(a) {
    const G = this.cfg.guard;
    const g = a.guard;
    this.testPose(a, 1);
    this.anchorPoint(a, _p);
    const d = -_p.z;
    if (d <= this.eyeCamera.near) { g.x = g.y = NaN; return false; }
    g.x = _p.x / (d * this.tanW);
    g.y = _p.y / (d * this.tanV);
    return Math.abs(g.x) <= 1 - G.edge && g.y <= 1 - G.edge && g.y >= this.consoleTop + G.aboveConsole;
  }

  /** [C17] Rest pose: elbow, wrist and anchor (spheres of guard.restRadius) all outside the view? (report only) */
  restHidden(a) {
    const r = this.cfg.guard.restRadius;
    this.testPose(a, 0);
    if (!this.sphereOutside(this.anchorPoint(a, _p), r)) return false;   // also updates the joint matrices
    _p.setFromMatrixPosition(a.elbow.matrix).applyMatrix4(a.shoulder.matrix).add(a.arm.position);
    if (!this.sphereOutside(_p, r)) return false;
    _p.setFromMatrixPosition(a.wrist.matrix).applyMatrix4(a.elbow.matrix).applyMatrix4(a.shoulder.matrix).add(a.arm.position);
    return this.sphereOutside(_p, r);
  }

  /**
   * [C17] Guard b's anchor of arm a in camera space (root local) into out: a model fist's grip (it holds the gun or is
   * the weapon), else the muzzle. Updates the joint matrices of the current pose.
   */
  anchorPoint(a, out) {
    a.shoulder.updateMatrix();
    a.elbow.updateMatrix();
    a.wrist.updateMatrix();
    a.weapon.updateMatrix();
    if (a.model && a.type !== 'shield') out.copy(a.gripLocal);
    else out.copy(a.muzzle.position).applyMatrix4(a.weapon.matrix);
    return out.applyMatrix4(a.wrist.matrix).applyMatrix4(a.elbow.matrix).applyMatrix4(a.shoulder.matrix).add(a.arm.position);
  }

  /**
   * [C17] Sphere (camera space, radius r) wholly outside the view pyramid: beyond one of its side planes or behind the
   * eye. Conservative (a sphere near a pyramid edge may count as visible).
   */
  sphereOutside(p, r) {
    const cv = 1 / Math.sqrt(1 + this.tanV * this.tanV), sv = this.tanV * cv;
    const ch = 1 / Math.sqrt(1 + this.tanW * this.tanW), sh = this.tanW * ch;
    return p.z > r                          // behind the eye
      || cv * p.y - sv * p.z < -r           // below the bottom edge
      || -cv * p.y - sv * p.z < -r          // above the top edge
      || ch * p.x - sh * p.z < -r           // left of the left edge
      || -ch * p.x - sh * p.z < -r;         // right of the right edge
  }

  /**
   * Joint angles of arm a: extra elbow bend, weapon kick (m back) and kick pitch; raise 0 = lowered pose (cfg.lowered),
   * 1 = aiming pose (aimPitch / aimInward / aimBend / aimWrist from aimPose), smoothstep in between (C13)
   */
  pose(a, bend, kick, kickPitch, raise) {
    const c = this.cfg;
    const L = c.lowered;
    const e = smooth(raise);
    a.shoulder.rotation.set(lerp(L.pitch, a.aimPitch, e), a.side * lerp(L.inward, a.aimInward, e), a.side * L.roll * (1 - e));
    a.elbow.rotation.x = lerp(L.bend, a.aimBend, e) + bend;
    a.wrist.rotation.x = a.aimWrist * e;
    const b = a.weaponBase;
    a.weapon.position.set(b.x, b.y, b.z + kick);
    a.weapon.rotation.x = kickPitch;
  }

  /**
   * Arm root of a: the shoulder (base = file / config + guard a) + offset (x, y, z), plus guard b's shift by raise
   * (the hanging arm stays on the physical shoulder)
   */
  place(a, x, y, z, raise) {
    const e = smooth(raise);
    const s = a.shiftB;
    a.arm.position.set(a.base.x + s.x * e + x, a.base.y + s.y * e + y, a.base.z + s.z * e + z);
  }

  /**
   * [C13] Raise of mount i from the simulation (arm.raise 0..1; shield / empty mounts 0): the drawn arm follows at
   * cfg.raiseFollowPerSec
   */
  setRaise(i, raise) { if (this.arms[i]) this.arms[i].raiseTarget = clamp(raise, 0, 1); }

  /**
   * [C13] Melee wind-up of mount i from the simulation: 0..1 while a blow is pending (1 - swingTimer / windupSeconds),
   * < 0 = none. The fist pulls back with it; the following FIRE then starts the punch at the strike.
   */
  setWindup(i, k) {
    const a = this.arms[i];
    if (!a) return;
    if (k < 0) { a.windup = 0; return; }
    a.windup = clamp(k, 0, 1);
    a.wound = true;
  }

  /** [C13] Snap mount i's drawn raise to the simulation's (round start, dev page) */
  snapRaise(i) { const a = this.arms[i]; if (a) a.raise = a.raiseTarget; }

  // ------------------------------------------------------------------------------------------------ events

  /** A shot of mount i (FIRE) */
  onFire(i) {
    const a = this.arms[i];
    if (!a || a.lost || a.broken) return;   // [C60] a broken arm does not fire (the sim neither)
    const c = this.cfg;
    const r = c.recoil[a.type];
    if (r) {
      a.kick = Math.min(c.recoilMax, a.kick + r.kick);
      a.kickPitch = Math.min(c.recoilMax, a.kickPitch + r.pitch);
    }
    if (a.type === 'melee') {
      // the sim wound the blow up (setWindup): straight into the strike from the pulled-back pose
      a.punchT = a.wound ? c.punch.windup : 0;
      a.wound = false;
      a.windup = 0;
    }
    if (a.type === 'rapid') a.spinHold = c.barrelSpinHoldSeconds;
    if (FLASH_TYPES.has(a.type)) {
      a.flashT = c.flash.seconds;
      a.flash.visible = true;
      a.flash.rotation.z = this.rng.next() * Math.PI;
    }
  }

  /** [C88 review D6] The muzzle flash of mount i off (ArenaView drew a GLB flash at its barrel instead) */
  hideFlash(i) {
    const a = this.arms[i];
    if (!a?.flash) return;
    a.flashT = 0;
    a.flash.visible = false;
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

  // ------------------------------------------------------------------------------------------------ [C60] broken arm

  /**
   * [C60] Arm i broken (Defense: 0 HP, kept on; or repaired but not usable yet) or working again (EV.ARM_RESTORED, new
   * round). A broken arm hangs slack (applyBroken), never rises to fire and shows no flash. The caller decides from the
   * sim (ArenaView.updateArms); a lost (shot-off) arm is setLost, never this.
   */
  setBroken(i, broken) {
    const a = this.arms[i];
    if (!a || a.broken === broken) return;
    a.broken = broken;
    a.sparkT = 0;
    if (broken) { a.flashT = 0; a.flash.visible = false; a.beam = false; }
  }

  /** [C60] Slack of a broken arm on top of the pose of this frame (after pose(); brokenK follows the state) */
  applyBroken(a, dt) {
    const B = this.cfg.broken;
    if (!B) return;
    const target = a.broken ? 1 : 0;
    if (a.brokenK !== target) {
      const step = B.followPerSec * dt;
      a.brokenK = Math.abs(target - a.brokenK) <= step ? target : a.brokenK + Math.sign(target - a.brokenK) * step;
    }
    if (a.brokenK <= 0) return;
    const e = smooth(a.brokenK);
    a.shoulder.rotation.x += B.droopPitch * e;
    a.elbow.rotation.x += B.droopBend * e;
  }

  /**
   * [C60] Call once per frame per arm: true when broken arm i should throw a few sparks now (every cfg.broken.sparkEvery
   * s); out = its elbow's world position (current frame), count = cfg.broken.sparks
   */
  brokenSpark(i, dt, out) {
    const a = this.arms[i];
    const B = this.cfg.broken;
    if (!a || !a.broken || a.lost || !B) return false;
    a.sparkT += dt;
    if (a.sparkT < B.sparkEvery) return false;
    a.sparkT = 0;
    a.elbow.getWorldPosition(out);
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

  /**
   * The arms follow the world camera (call after the camera's matrixWorld is final for the frame); the own camera of
   * the arms pass (eyeCamera, [C17]) takes the same pose
   */
  syncToCamera() {
    this.root.matrix.copy(this.camera.matrixWorld);
    this.root.matrixWorldNeedsUpdate = true;
    this.eyeCamera.matrixWorld.copy(this.camera.matrixWorld);
    this.eyeCamera.matrixWorldInverse.copy(this.camera.matrixWorldInverse);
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
    const raiseStep = c.raiseFollowPerSec * dt;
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
      } else if (a.windup > 0) {
        // [C13] sim wind-up of a pending blow: the fist pulls back and the elbow cocks
        const e = smooth(a.windup);
        pz = c.punch.pullZ * e; bend = c.punch.pullBend * e;
      }

      // [C13] raise: towards the simulation's (hanging along the body .. aiming); [C60] a broken arm stays down
      const goal = a.broken ? 0 : a.raiseTarget;
      const dr = goal - a.raise;
      a.raise = Math.abs(dr) <= raiseStep ? goal : a.raise + Math.sign(dr) * raiseStep;

      // sway: torso-turn lag (both arms) + walk (arms in opposite phase)
      a.lagX += (lagTarget - a.lagX) * follow;
      const ph = motion.bobPhase + a.index * Math.PI;
      const wx = Math.sin(ph) * c.sway.x * motion.bobAmp * k;
      const wy = Math.abs(Math.cos(ph)) * c.sway.y * motion.bobAmp * k;
      const sx = shake > 0 ? rng.range(-shake, shake) : 0;
      const sy = shake > 0 ? rng.range(-shake, shake) : 0;
      this.place(a, a.lagX + wx + sx, wy + sy, pz, a.raise);
      this.pose(a, bend, a.kick, a.kickPitch, a.raise);
      this.applyBroken(a, dt);   // [C60]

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
      a.raise = a.raiseTarget = 0;   // [C13] a new round starts with the arms hanging
      a.windup = 0;
      a.wound = false;
      a.broken = false; a.brokenK = 0; a.sparkT = 0;   // [C60]
      a.arm.visible = true;
      this.place(a, 0, 0, 0, 0);
      this.pose(a, 0, 0, 0, 0);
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
    for (const m of this.teamMats.values()) m.dispose();   // the clones only (textures stay the model's)
    this.teamMats.clear();
    for (const g of this.ownGeos) g.dispose();             // merged model geometries
    this.ownGeos.length = 0;
    this.models = null;   // GLB resources belong to cockpitModels (disposeCockpitModels)
  }
}
