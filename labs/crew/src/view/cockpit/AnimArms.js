// STEEL MEN: Crew - block C58: the own arms seen from the cockpit, animated by the RTS clips. The own mech type's MechModel
// (src/view/assets/MechModel.js) is driven by the SAME MechAnimatorV2 (src/anim/v2, C121) / ArmTracker as every other mech (C57), so the player
// sees from the eye in the head exactly what an opponent sees on this mech from outside. Only the two arms are drawn (legs,
// torso body and head hidden); the placeholder weapons (COCKPIT_WEAPONS) are held in the fist (*_Fist) of a Basic hand
// only - [C62 B] a V2 arm with its own weapon / shield (MechType.armHasModelWeapon) is drawn as it is, its muzzle taken from
// its meshes (#placeMuzzle). Sizes come from the model (fist centre, arm length), so V1 and V2 arms work alike.
//
// Frames (no allocation per frame):
//   - the model stands in an own scene, posed in world coordinates as the own mech (legs yaw on root, torso twist), its
//     REST eye (data/models.json mechTypes.<type>.eye, model units of the torso) put on the simulation's eye;
//   - the clips move the torso (pelvis bob, attack lean) and with it the eye; the cabin / camera follows that motion only
//     by `cabinMotion` (0 = fixed cabin, 1 = glued to the torso): pose() returns the camera offset for ArenaView;
//   - the arms are computed in the fully animated torso (motion exactly as in the RTS), so with a still cabin a punch's lean
//     swings the arm through the view;
//   - the view effects of the camera (walk bob, shake, recoil kick, death roll) carry the arms along: syncToCamera() puts
//     the model under a rig = camera x inverse(camera without effects).
// Head leads (C17 B): the camera aims at once (predicted torso yaw), the model takes the simulation's torso yaw (one tick
// behind at most) - the arms trail a turn.
// Guards a / b of docs/cockpit-arms-guide.md ch. 2 on the clips: layout() (resize / fov / loadout / creation, never per
// frame) shifts an arm group out / back (a: pauldron outside the view at rest) and, for the attack (b, by the attack
// weight), pitches / yaws it about the shoulder and shifts it, scaling the arm if needed, so that the muzzle / fist is
// seen in the lower part of the view on its own half at every `hit`, nothing covers the crosshair (a melee blow may in its
// hit window) or reaches the eye over every clip variant and no pauldron (also the other arm's) comes in (QA C58 r1 / r2;
// COCKPIT_ARMS.anim.guard). Deterministic: independent of the moment layout() runs.
// Kept procedural on top (looks only, small): muzzle flash, autocannon barrel spin, laser glow, arm jolt on a hit, optional
// extra kick (COCKPIT_ARMS.anim.extraRecoil). [C60] broken arm (Defense): its sim arm is dead -> the clip keeps it hanging;
// setBroken adds a slack swing, brokenSpark() tells the caller when / where to throw sparks.
// Same interface as ArmsView where ArenaView uses it (ArmsView = grey fallback until the models / clips have loaded).
// Network client: the own arm state is the prediction's (ClientPredictor -> sim.player), at once after a press; the shots are
// the predicted FIRE events (onFire) on an own clock, as the host's firedTick is in another clock.

import * as THREE from 'three';
import { angleDiff, wrapAngle } from '../../sim/math.js';
import { MODEL_FACING_YAW } from '../../config.js';
import { ANIM_NODES, ANIM_VIEW } from '../../config/anim.js';   // until config.js re-exports it
import { ArmTracker } from '../../anim/ArmTracker.js';
import { createArmInput } from '../../anim/armPhase.js';
import { resetToRest } from '../../anim/rest.js';
import { measureTree } from '../assets/measure.js';
import { armSetOf } from '../assets/armSet.js';   // [C71]
import { qualityTier } from './screens.js';
import { buildWeaponGeometry, WEAPON_SLOTS } from './ArmsView.js';

const SIDES = ['armL', 'armR'];
const FLASH_TYPES = new Set(['rapid', 'projectile', 'missile']);
const BARE_TYPES = new Set(['melee', 'none']);   // the fist itself, no placeholder in it
const DEG = Math.PI / 180;
const Y_AXIS = new THREE.Vector3(0, 1, 0);
const ONE = new THREE.Vector3(1, 1, 1);
const smooth = (t) => t * t * (3 - 2 * t);

// scratch
const _m1 = new THREE.Matrix4();
const _m2 = new THREE.Matrix4();
const _q1 = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _q3 = new THREE.Quaternion();
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _e = new THREE.Euler();
const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _scl = new THREE.Vector3();
const ONE_SCALE = [1];
// [C58 QA] guard search order (lexicographic weights of one cost): the attack seen at every `hit` (per hit) > nothing over
// the crosshair / eye (per sample) > pauldron outside (per sample) > larger scale (per unit of scale lost) > smaller
// correction (size <= 5 = number of grid axes). Keep W_SCALE x 0.1 > 5, W_PAULDRON > W_SCALE x (1 - smallest scale) + 5,
// W_COVER > W_PAULDRON x samples, W_ANCHOR > W_COVER x samples (samples = all attack samples of an arm, all variants).
const W_ANCHOR = 1e8;
const W_COVER = 1e4;
const W_PAULDRON = 100;
const W_SCALE = 60;
const W_MAG = 1;
const CAND = 6;        // numbers per guard candidate row (#buildCandidates)
const CABIN_RELAYOUT = 0.01;   // cabinMotion change that lays the arms out again (the guards test from the cabin eye)
const F_HIT = 1;       // guard sample flags: the attack's `hit` moment
const F_WINDOW = 2;    // inside the hit window of a guard.crossAtHit weapon (may cross the crosshair)

const _box = new THREE.Box3();
const _box2 = new THREE.Box3();
const _mL = new THREE.Matrix4();
const _mL2 = new THREE.Matrix4();
const NEG_Z = new THREE.Vector3(0, 0, -1);
const _muzzleAt = new THREE.Vector3();
const MUZZLE_NODES = ['fist', 'fore'];

// [C62 B QA] pauldron test by hull support points (extreme vertices along 26 directions, geometry frame, once per
// geometry) instead of the box: a box corner may poke into the view while no vertex does (false conflicts on Mercury)
const SUPPORT_DIRS = [];
for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) {
  if (x || y || z) SUPPORT_DIRS.push(new THREE.Vector3(x, y, z).normalize());
}
const supportCache = new WeakMap();   // BufferGeometry -> Float32Array of support points (x, y, z ...)

/** Hull support points of a geometry (its own frame; unique extreme vertices along SUPPORT_DIRS) - load / layout time */
function supportPoints(geo) {
  let p = supportCache.get(geo);
  if (p) return p;
  const pos = geo.attributes.position;
  const nd = SUPPORT_DIRS.length;
  const best = new Float64Array(nd).fill(-Infinity);
  const idx = new Int32Array(nd).fill(-1);
  for (let v = 0; v < pos.count; v++) {
    const x = pos.getX(v), y = pos.getY(v), z = pos.getZ(v);
    for (let k = 0; k < nd; k++) {
      const d = SUPPORT_DIRS[k];
      const dot = x * d.x + y * d.y + z * d.z;
      if (dot > best[k]) { best[k] = dot; idx[k] = v; }
    }
  }
  const uniq = [...new Set(idx)].filter((v) => v >= 0);
  p = new Float32Array(uniq.length * 3);
  uniq.forEach((v, i) => { p[i * 3] = pos.getX(v); p[i * 3 + 1] = pos.getY(v); p[i * 3 + 2] = pos.getZ(v); });
  supportCache.set(geo, p);
  return p;
}

/**
 * [C62 B] Box of the meshes that belong to a node (descendants, not under its child joint nodes nor under `skip`) in the
 * node's frame into out; false when it has none (load / layout time)
 */
function localMeshBox(node, out, skip = null) {
  out.makeEmpty();
  node.updateWorldMatrix(true, true);
  _mL.copy(node.matrixWorld).invert();
  const walk = (o) => {
    for (const c of o.children) {
      if (c.userData.gltfNode || c === skip) continue;
      if (c.isMesh) {
        const g = c.geometry;
        if (!g.boundingBox) g.computeBoundingBox();
        out.union(_box2.copy(g.boundingBox).applyMatrix4(_mL2.multiplyMatrices(_mL, c.matrixWorld)));
      }
      walk(c);
    }
  };
  walk(node);
  return !out.isEmpty();
}

/** [C62 B QA 2] fn(mesh) for the meshes that belong to a node (as localMeshBox: not under child joints nor `skip`) */
function forNodeMeshes(node, skip, fn) {
  const walk = (o) => {
    for (const c of o.children) {
      if (c.userData.gltfNode || c === skip) continue;
      if (c.isMesh) fn(c);
      walk(c);
    }
  };
  walk(node);
}

/** Points src (x, y, z ...) under matrix m into out from o (layout time) */
function transformPoints(src, m, out, o) {
  const e = m.elements;
  for (let k = 0; k < src.length; k += 3) {
    const x = src[k], y = src[k + 1], z = src[k + 2];
    out[o++] = e[0] * x + e[4] * y + e[8] * z + e[12];
    out[o++] = e[1] * x + e[5] * y + e[9] * z + e[13];
    out[o++] = e[2] * x + e[6] * y + e[10] * z + e[14];
  }
}

/** 8 corners of box under matrix m into out[o..o+24) (load / layout time) */
function boxCorners(box, m, out, o) {
  const e = m.elements;
  for (let k = 0; k < 8; k++) {
    const x = k & 1 ? box.max.x : box.min.x;
    const y = k & 2 ? box.max.y : box.min.y;
    const z = k & 4 ? box.max.z : box.min.z;
    out[o++] = e[0] * x + e[4] * y + e[8] * z + e[12];
    out[o++] = e[1] * x + e[5] * y + e[9] * z + e[13];
    out[o++] = e[2] * x + e[6] * y + e[10] * z + e[14];
  }
}

// ------------------------------------------------------------------------------------------------ eye of a mech type

const eyeCache = new WeakMap();   // MechType -> eye in model units of the torso (Vector3)

/**
 * Eye of a mech type in model units of its torso file (RTS units, +Z = front): data/models.json mechTypes.<id>.eye.at,
 * else a fallback from the head node's box (*_Head) or the torso's top-front (COCKPIT_ARMS.anim.eyeFallback; a warning).
 * Measured once per type (load time).
 * @param {import('../assets/MechModel.js').MechType} type
 * @param {object} fallback COCKPIT_ARMS.anim.eyeFallback
 */
export function eyeModelUnits(type, fallback) {
  let eye = eyeCache.get(type);
  if (eye) return eye;
  const at = type.def?.eye?.at;
  if (Array.isArray(at) && at.length === 3 && at.every((n) => typeof n === 'number' && Number.isFinite(n))) {
    eye = new THREE.Vector3(at[0], at[1], at[2]);
  } else {
    let head = null;
    type.roots.torso.traverse((o) => { if (!head && o.userData.gltfNode && o.name.endsWith(ANIM_NODES.headSuffix)) head = o; });
    const box = head ? measureTree(head).box : null;
    eye = new THREE.Vector3();
    if (box && !box.isEmpty()) {
      box.getCenter(eye);
      eye.z += (box.max.z - eye.z) * fallback.headDepthShare * 2;   // towards the front (+Z) of the head
    } else {
      const t = measureTree(type.roots.torso).box;
      eye.set((t.min.x + t.max.x) / 2, t.max.y - (t.max.y - t.min.y) * fallback.torsoTopShare, t.max.z + fallback.frontMargin);
    }
    console.warn(`[crew] mech type ${type.id}: no eye in data/models.json, using a fallback`, eye.toArray());
  }
  eyeCache.set(type, eye);
  return eye;
}

/** Eye of a mech type in the frame of MechModel.torsoLean (m, -Z = front) into out */
export function eyeLocal(type, fallback, out) {
  return out.copy(eyeModelUnits(type, fallback)).multiplyScalar(type.scale).applyAxisAngle(Y_AXIS, MODEL_FACING_YAW);
}

/** First node under root (root included) whose name ends with suffix (load time) */
function findSuffix(root, suffix) {
  let hit = null;
  root.traverse((o) => { if (!hit && o.userData.gltfNode && o.name.endsWith(suffix)) hit = o; });
  return hit;
}

/** Meshes of a node itself, not of its child nodes (GLTFLoader puts the primitives of a node's mesh under it) */
function ownMeshes(node, out) {
  if (node.isMesh) out.push(node);
  for (const c of node.children) {
    if (c.userData.gltfNode) continue;
    if (c.isMesh) out.push(c);
  }
  return out;
}

export class AnimArms {
  /**
   * @param {object} o
   *   camera = world camera; cfg = COCKPIT_ARMS; shapes = COCKPIT_WEAPONS; effectScale = graphics; rng = the view's PRNG;
   *   sim = the simulation the view reads (sim.player = own mech); library = ModelLibrary (type loaded); typeId = own mech
   *   type; teamColor = model team paint (MECH_VIEW.modelTeamColors); animLib = loaded RigLibrary ([C121] src/anim/v2); modelParts =
   *   MECH_VIEW.modelParts (sim part id -> model side); types = placeholder key per mount (ArenaView mountTypes)
   * Throws when the type is not loaded (the caller keeps ArmsView).
   */
  constructor({ camera, cfg, shapes, effectScale = 1, rng, sim, library, typeId, teamColor, animLib, modelParts, types }) {
    this.animated = true;
    this.camera = camera;
    this.cfg = cfg;
    this.A = cfg.anim;
    this.shapes = shapes;
    this.rng = rng;
    this.sim = sim;
    const tier = qualityTier(effectScale);
    this.segments = cfg.segments[tier] ?? cfg.segments.full;
    this.flicker = tier !== 'minimal';

    this.disposed = false;
    const model = library.createMech(typeId, teamColor);
    if (!model) throw new Error(`mech type ${typeId} not loaded`);
    this.model = model;
    try {
      this.#build(cfg, animLib, modelParts, types);
    } catch (err) {
      this.dispose();   // [C58 QA] no half-built model / mixer / materials left behind
      throw err;
    }
  }

  /** Rest of the constructor (after the model exists; a throw here is disposed by the constructor) */
  #build(cfg, animLib, modelParts, types) {
    const model = this.model;
    this.scene = new THREE.Scene();
    const L = cfg.light;
    const sun = new THREE.DirectionalLight(L.sun, L.sunIntensity);
    sun.position.set(L.sunDir.x, L.sunDir.y, L.sunDir.z);
    this.scene.add(new THREE.HemisphereLight(L.sky, L.ground, L.hemi), sun);
    this.rig = new THREE.Group();
    this.rig.name = 'ownArmsRig';
    this.rig.matrixAutoUpdate = false;
    this.scene.add(this.rig);
    this.rig.add(model.root);
    // only the arms are drawn: legs, torso body (head included) and anything else on the lean group hidden
    model.legs.visible = false;
    for (const c of model.torsoLean.children) if (c !== model.armL && c !== model.armR) c.visible = false;
    // [C62 B QA] the own model never shows cosmetics (also pieces added later by setCosmetics: kept hidden by the model)
    if (typeof model.setCosmeticsVisible === 'function') model.setCosmeticsVisible(false);
    resetToRest(model.root);   // [C121] MechAnimatorV2 reads the model's rest positions at construction
    model.setArmRaise('armL', 0);
    model.setArmRaise('armR', 0);
    this.animator = animLib.createAnimator(model);
    this.lib = animLib;
    // [C108] procedural raised-shield pose of the own arms (data/animation.json shield.procedural.cockpit, degrees)
    const PR = animLib.data?.shield?.procedural;
    const SP = PR?.cockpit;
    const deg = (v, d) => (Number.isFinite(v) ? v : d) * DEG;
    this.shieldLift = deg(SP?.liftDeg, 0);
    this.shieldInward = deg(SP?.inwardDeg, 0);
    // [C108 QA 2] per side (armR may override: its edge sat close to the crosshair), the raise curve, the energy field
    this.shieldSide = {
      armL: { lift: deg(SP?.armL?.liftDeg, SP?.liftDeg ?? 0), inward: deg(SP?.armL?.inwardDeg, SP?.inwardDeg ?? 0) },
      armR: { lift: deg(SP?.armR?.liftDeg, SP?.liftDeg ?? 0), inward: deg(SP?.armR?.inwardDeg, SP?.inwardDeg ?? 0) },
    };
    this.shieldEase = Number.isFinite(PR?.easeOutPower) && PR.easeOutPower > 0 ? PR.easeOutPower : 0;   // 0 = smoothstep
    const F = PR?.field;
    this.field = {
      color: typeof F?.color === 'string' ? F.color : '#5cc8ff',
      opacity: Number.isFinite(F?.opacity) ? F.opacity : 0.3,
      pulse: Number.isFinite(F?.pulse) ? F.pulse : 0,
      pulseHz: Number.isFinite(F?.pulseHz) ? F.pulseHz : 0,
      t: 0,
    };
    this.eye = eyeLocal(model.mechType, this.A.eyeFallback, new THREE.Vector3());
    this.pivot = model.torsoBase.position.clone();   // rest position of the torso base (the clips move it)

    this.eyeCamera = new THREE.PerspectiveCamera(this.camera.fov, this.camera.aspect, this.A.camera.near, this.A.camera.far);
    this.eyeCamera.matrixAutoUpdate = false;
    this.eyeCamera.matrixWorldAutoUpdate = false;
    this.camNoFx = new THREE.Matrix4();   // camera pose without view effects of the last pose() (rig = camera x its inverse)
    this.posed = false;
    this.guardsOn = true;
    this.consoleTop = cfg.guard.consoleTop;
    this.tanV = 1;
    this.tanW = 1;
    this.clock = 0;                       // network client: own frame clock in ticks (onFire records)
    this.hitT = 0;
    this.lostAt = new THREE.Vector3();
    this.lastSpeed = 0;                   // last pose() input of the animator (layout() puts the frame's pose back)
    this.lastPitch = 0;
    this.layoutMs = 0;                    // dev: duration of the last layout() (guard search), ms
    this.cabinK = this.A.cabinMotion;     // cabin share of the last pose() (the guards test from that cabin eye)
    this.layoutCabin = this.cabinK;
    this.restEye = new THREE.Vector3();   // layout scratch
    this.savedPos = new THREE.Vector3();
    this.savedQuat = new THREE.Quaternion();
    this.rect = { x0: 0, x1: 0, y0: 0, y1: 0 };
    this.#buildCandidates();

    const col = cfg.colors;
    this.mat = {
      body: new THREE.MeshLambertMaterial({ color: col.body }),
      dark: new THREE.MeshLambertMaterial({ color: col.dark }),
      flash: new THREE.MeshBasicMaterial({ color: col.flash, transparent: true, blending: THREE.AdditiveBlending,
        depthWrite: false }),
      // [C108 QA 2] energy / laser shield plate (no shield in the arm model): a see-through field, shared by both arms
      field: new THREE.MeshBasicMaterial({ color: this.field.color, transparent: true, opacity: this.field.opacity,
        blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }),
    };
    this.box = new THREE.BoxGeometry(1, 1, 1);
    this.weaponGeo = new Map();
    const arms = [];
    this.arms = arms;   // filled one by one: dispose() frees what exists
    arms.push(this.makeArm(0, modelParts));
    arms.push(this.makeArm(1, modelParts));
    this.inputs = { armL: null, armR: null };
    for (const a of this.arms) this.inputs[a.side] = a.input;
    this.setLoadout(types ?? ['none', 'none']);
  }

  /** Arm of mount i: the model side from the mount's part (MECH_VIEW.modelParts), its fist with a weapon mount */
  makeArm(i, modelParts) {
    const A = this.A;
    const def = this.sim.player.def;
    const mt = def.mounts[i];
    const pid = mt ? def.parts[mt.part]?.id : null;
    const mapped = pid ? modelParts?.[pid] : null;
    const side = SIDES.includes(mapped) ? mapped : SIDES[i];
    const model = this.model;
    const group = model[side];
    group.rotation.order = 'YXZ';   // [C58 QA] guard yaw swings the pitched arm about the torso's vertical (#groupMatrix)
    const upper = model.animRoots[side];
    const fist = findSuffix(group, A.fistSuffix) ?? upper;
    const fore = findSuffix(group, A.foreSuffix) ?? upper;
    // [C62 B] centre of the fist's own meshes (fist frame, file units): the placeholder's grip (data free, any arm model)
    const fistCentre = new THREE.Vector3();
    if (localMeshBox(fist, _box)) _box.getCenter(fistCentre);
    // arm length at rest (shoulder -> fist centre, m): the guard shifts are shares of it (any model size)
    const armLen = Math.max(A.guard.minArmLen, fist.localToWorld(_v1.copy(fistCentre)).distanceTo(group.getWorldPosition(_v2)));
    // weapon mount (setWeapon): the placeholder in the fist, or the muzzle of a bare fist / own V2 weapon (#placeMuzzle)
    const mount = new THREE.Group();
    mount.name = 'weaponMount';
    fist.add(mount);
    const body = new THREE.Group();
    body.name = 'weapon';
    mount.add(body);
    const muzzle = new THREE.Object3D();
    muzzle.name = 'muzzle';
    body.add(muzzle);
    const flash = new THREE.Mesh(this.box, this.mat.flash);
    flash.visible = false;
    muzzle.add(flash);
    const glowMat = new THREE.MeshLambertMaterial({ color: this.cfg.colors.dark, emissive: this.cfg.colors.glow, emissiveIntensity: 0 });
    return {
      index: i, side, sign: side === 'armL' ? -1 : 1, group, base: group.position.clone(), upper, fore, fist, fistCentre,
      ownWeapon: false, armLen, flashSize: 0,
      pauldron: this.#pauldronMeshes(upper, fore), mount, body, bodyZ: 0, muzzle, flash, glowMat, parts: [], spin: null, type: null,
      lost: false, broken: false, brokenK: 0, sparkT: 0, beam: false, glow: 0, spinRate: 0, spinHold: 0, flashT: 0, kick: 0,
      shield: 0,   // [C108] raise of this mount's arm shield (sim mech.shieldUp; 0 = not a raisable shield / lowered)
      tracker: new ArmTracker(), input: createArmInput(),
      // network client: the sim arm with the own shot clock (firedTick = local tick of the last predicted FIRE)
      proxy: { raise: 0, swingTimer: -1, firedTick: -1, beamOn: false, alive: true, weapon: null, meleeVariant: -1 }, localFired: -1,
      // guards (layout): shoulder shift a, attack shift b + extra pitch / yaw (by the attack weight), scale of the arm
      shiftA: new THREE.Vector3(), shiftB: new THREE.Vector3(), pitchB: 0, yawB: 0, scale: 1,
      // guard samples (#probe): meshes, box corners per sample (own arm; other arm's pauldron = fpts), parent matrices,
      // flags (F_HIT, F_WINDOW), muzzle at the `hit` samples (group frame); grown at layout when needed
      probes: [], nPauldron: 0, pts: null, fpts: null, nSamples: 0, hasAttack: false, cross: false, spinZ: 0,
      sampleM: [], sampleFlag: new Uint8Array(0), anchors: new Float32Array(0),
      guard: { a: 0, aOk: true, b: 0, bOk: true, conflict: false, x: 0, y: 0, pitch: 0, yaw: 0, scale: 1, cover: 0,
        pauldron: 0 },
    };
  }

  /** [C84] The own mech has hover legs (ArenaView: slow hover instead of the step bob; no step sounds) */
  get hover() {
    return !this.disposed && this.animator?.hover === true;
  }

  // ------------------------------------------------------------------------------------------------ weapons

  /**
   * Weapon per mount (index 0 = left, 1 = right): a sim weapon type, 'shield' or 'none'. The animator gets the attack
   * type per model side (shield / none = no attack clip: the arm only walks / stands).
   */
  setLoadout(types) {
    for (let i = 0; i < this.arms.length; i++) this.setWeapon(i, types[i] ?? 'none');
    let l = null, r = null;
    for (const a of this.arms) {
      const t = this.lib.weapon(a.type) ? a.type : null;
      if (a.side === 'armL') l = t; else r = t;
    }
    // [C71] + the arm set the own model draws (the same clips as the opponents see on this mech)
    this.animator.setWeapons(l, r, armSetOf(this.model.mechType, 'armL'), armSetOf(this.model.mechType, 'armR'));
    this.layout();
  }

  setWeapon(i, type) {
    const a = this.arms[i];
    const A = this.A;
    const key = this.shapes[type] ? type : 'none';
    if (a.type === key) return;
    for (const m of a.parts) m.removeFromParent();
    a.parts.length = 0;
    if (a.spin) { a.spin.removeFromParent(); a.spin = null; }
    a.type = key;
    // [C62 B] a V2 arm with its own weapon / shield in the GLB draws no placeholder (MechType.armHasModelWeapon); only the
    // Basic hand holds the workshop weapon's placeholder in the fist
    const mt = this.model.mechType;
    a.ownWeapon = typeof mt.armHasModelWeapon === 'function' && mt.armHasModelWeapon(a.side) === true;
    const toFile = A.placeholderMeters / mt.scale;   // placeholder metres -> file units of the arm nodes
    a.muzzle.quaternion.identity();
    if (a.ownWeapon || BARE_TYPES.has(key)) {
      // muzzle = the most forward face of the weapon / fist meshes at the attack's hit (#placeMuzzle, layout)
      a.mount.position.set(0, 0, 0);
      a.mount.rotation.set(0, 0, 0);
      // [C62 B QA] x weaponScale like the placeholder: flash / kick in the same size as a placeholder weapon (the flash
      // was 1.8-2.5x too large); the muzzle position itself is divided by this scale (#placeMuzzle)
      a.mount.scale.setScalar((a.ownWeapon ? (this.cfg.model.weaponScale[key] ?? 1) : 1) * toFile);
      a.body.position.set(0, 0, 0);
      a.muzzle.position.set(0, 0, 0);
    } else {
      const shape = this.shapes[key];
      const scale = key === 'shield' ? A.shieldScale : (this.cfg.model.weaponScale[key] ?? 1);
      a.fist.add(a.mount);
      a.mount.position.copy(a.fistCentre);
      a.mount.rotation.set(A.fistMountDeg[0] * DEG, A.fistMountDeg[1] * DEG, A.fistMountDeg[2] * DEG, 'YXZ');
      a.mount.scale.setScalar(scale * toFile);
      const h = this.cfg.model.weaponGrip[key];
      a.body.position.set(h ? -h[0] : 0, h ? -h[1] : 0, h ? -h[2] : 0);
      let g = this.weaponGeo.get(key);
      if (!g) { g = buildWeaponGeometry(shape, this.segments); this.weaponGeo.set(key, g); }
      const add = (geo, mat, parent) => {
        if (!geo) return;
        const m = new THREE.Mesh(geo, mat);
        parent.add(m);
        a.parts.push(m);
      };
      // [C108 QA 2] the shield placeholder (energy / laser shield arm: no shield in its model) is an energy field
      const field = key === 'shield' ? this.mat.field : null;
      add(g.body, field ?? this.mat.body, a.body);
      add(g.dark, field ?? this.mat.dark, a.body);
      add(g.glow, field ?? a.glowMat, a.body);
      if (g.spin) {
        a.spin = new THREE.Group();
        a.spin.name = 'barrels';
        const axis = shape.spinAxis ?? [0, 0];
        a.spin.position.set(axis[0], axis[1], 0);
        a.body.add(a.spin);
        add(g.spin, this.mat.dark, a.spin);
      }
      a.muzzle.position.fromArray(shape.muzzle);
    }
    a.bodyZ = a.body.position.z;
    const size = this.cfg.flash.size[key] ?? 0;
    a.flashSize = size;   // [C62 B QA 2] capped on screen at each shot (onFire, guard.flashMaxShare)
    a.flash.scale.set(size, size, size * 1.6);
    a.flash.position.z = -size * 0.6;
    a.flash.visible = false;
    a.flashT = 0;
    a.spinRate = 0;
    a.kick = 0;
  }

  // ------------------------------------------------------------------------------------------------ guards (layout)

  /**
   * [C58 QA] Candidate grid of guard b (COCKPIT_ARMS.anim.guard.b): extra pitch x outward yaw about the shoulder x outward
   * x up x forward shift. Rows of CAND numbers [pitch rad, yaw rad (outward), lateral, up, forward, size] sorted by size
   * (sum of |value| / largest |value| of its list): the first candidate that passes is the smallest correction. Built once.
   */
  #buildCandidates() {
    const B = this.A.guard.b;
    const lists = [B.pitchDeg, B.yawDeg, B.lateral, B.vertical, B.forward].map((l) => (l.includes(0) ? l : [0, ...l]));
    const big = lists.map((l) => Math.max(1e-6, ...l.map(Math.abs)));
    const rows = [];
    for (const p of lists[0]) for (const q of lists[1]) for (const x of lists[2]) for (const y of lists[3]) for (const z of lists[4]) {
      const size = Math.abs(p) / big[0] + Math.abs(q) / big[1] + Math.abs(x) / big[2] + Math.abs(y) / big[3] + Math.abs(z) / big[4];
      rows.push([p * DEG, q * DEG, x, y, z, size]);
    }
    rows.sort((u, v) => u[5] - v[5]);
    this.cands = new Float32Array(rows.length * CAND);
    rows.forEach((r, i) => this.cands.set(r, i * CAND));
    this.candCount = rows.length;
  }

  /**
   * Own camera fov / aspect, then the guards per arm on the clips (rest pose and samples over every attack clip variant,
   * head straight). Resize / fov / loadout / creation only - never per frame (it poses the model many times). The result
   * depends only on the clips, the loadout, fov / aspect and the console top - never on the moment of the call (QA C58 r2:
   * the frame's attack variant, recoil and barrel spin are left out). The frame's pose is put back afterwards.
   */
  layout() {
    const cam = this.camera;
    const ec = this.eyeCamera;
    ec.fov = cam.fov;
    ec.aspect = cam.aspect;
    ec.updateProjectionMatrix();
    this.tanV = Math.tan((cam.fov * Math.PI) / 360);
    this.tanW = this.tanV * cam.aspect;
    if (this.disposed || !this.arms) return;
    const t0 = performance.now();   // dev: view.arms.layoutMs (QA: cost of the guard search on a phone)
    const an = this.animator;
    const model = this.model;
    const root = model.root;
    // keep the frame's pose
    this.savedPos.copy(root.position);
    this.savedQuat.copy(root.quaternion);
    const savedTwist = model.torso.rotation.y;
    const stL = an.arms.armL, stR = an.arms.armR;
    const prevL = stL.prevPhase, prevR = stR.prevPhase, swL = stL.switchPending, swR = stR.switchPending;
    // pose in the frame of the root (detached from the rig): root at the origin, legs and torso straight, standing
    this.rig.remove(root);
    root.position.set(0, 0, 0);
    root.rotation.set(0, 0, 0);
    model.setYaw(0, 0);
    const standWas = an.standOnly;   // [C121] stand pose at t 0 + the arm clips only (was: locomotion weights 1 / 0 / 0)
    an.standOnly = true;
    // [C62 B QA 2] the guards test in the space of each sample's CABIN camera (sampleM includes it, #probe), as drawn:
    // the eye follows the clip's torso motion by cabinMotion like pose() - so the eye is the origin there
    this.layoutCabin = this.cabinK;
    const eye = this.restEye.set(0, 0, 0);
    const [a0, a1] = this.arms;
    this.#placeMuzzle(a0);
    this.#placeMuzzle(a1);
    this.#probe(a0, a1);
    this.#probe(a1, a0);
    this.#guardArm(a0, a1, eye);
    this.#guardArm(a1, a0, eye);
    // back to the frame
    an.scrub.armL = -1;
    an.scrub.armR = -1;
    an.standOnly = standWas;
    stL.prevPhase = prevL; stR.prevPhase = prevR; stL.switchPending = swL; stR.switchPending = swR;
    model.torso.rotation.y = savedTwist;
    root.position.copy(this.savedPos);
    root.quaternion.copy(this.savedQuat);
    if (this.posed) an.update(0, this.lastSpeed, this.lastPitch, this.inputs.armL, this.inputs.armR);
    else an.update(0, 0, 0, null, null);
    this.#applyArms();
    for (const a of this.arms) if (a.spin) a.spin.rotation.z = a.spinZ;
    this.rig.add(root);
    this.rig.updateMatrixWorld(true);
    this.layoutMs = performance.now() - t0;
  }

  /**
   * [C62 B, QA 2] Muzzle of a bare fist or of the arm model's own weapon (V2 arm with a weapon / shield), data free: in the
   * first clip variant's `hit` pose (rest pose without an attack clip) the vertex of the fist / forearm meshes that lies
   * furthest forward (-Z of the root frame) - the barrel's end, or the knuckles - and the mean of all vertices of that
   * node within guard.muzzleTipShare of its box size behind it (the centre of the barrel's tip, not its rim). The flash
   * points forward from there (root -Z in the node frame). The upper arm only when neither has meshes. The placeholder
   * weapon keeps its own muzzle (COCKPIT_WEAPONS). Layout time; deterministic (variant 0, standing, torso straight).
   */
  #placeMuzzle(a) {
    if (!a.ownWeapon && !BARE_TYPES.has(a.type)) return;
    const an = this.animator;
    const attack = !!an.mark(a.side);
    const v0 = attack ? an.variantIndex(a.side) : 0;
    an.scrub.armL = -1;
    an.scrub.armR = -1;
    if (attack) { an.setVariant(a.side, 0); an.scrub[a.side] = an.mark(a.side).hit; }
    an.update(0, 0, 0, null, null);
    a.group.position.copy(a.base);
    a.group.rotation.y = 0;
    a.group.rotation.z = 0;
    a.group.scale.setScalar(1);
    this.model.root.updateMatrixWorld(true);
    if (attack) an.setVariant(a.side, v0);
    // pass 1: the furthest forward vertex (world z of the root frame) over the fist and the forearm
    let node = null, minZ = Infinity;
    for (const cand of MUZZLE_NODES) {
      const n = a[cand];
      forNodeMeshes(n, a.mount, (m) => {
        const pos = m.geometry.attributes.position;
        const e = m.matrixWorld.elements;
        for (let v = 0; v < pos.count; v++) {
          const z = e[2] * pos.getX(v) + e[6] * pos.getY(v) + e[10] * pos.getZ(v) + e[14];
          if (z < minZ) { minZ = z; node = n; }
        }
      });
    }
    if (!node) {
      if (!localMeshBox(a.upper, _box, a.mount)) return;
      node = a.upper;
      _box.getCenter(_muzzleAt);
    } else {
      // pass 2: mean of that node's vertices near the tip (world), then into the node frame
      localMeshBox(node, _box, a.mount);
      const tol = _box.getSize(_v2).length() * this.A.guard.muzzleTipShare;
      _v1.set(0, 0, 0);
      let cnt = 0;
      forNodeMeshes(node, a.mount, (m) => {
        const pos = m.geometry.attributes.position;
        for (let v = 0; v < pos.count; v++) {
          _v3.fromBufferAttribute(pos, v).applyMatrix4(m.matrixWorld);
          if (_v3.z <= minZ + tol) { _v1.add(_v3); cnt++; }
        }
      });
      _v1.divideScalar(Math.max(1, cnt));
      _muzzleAt.copy(_v1).applyMatrix4(_mL.copy(node.matrixWorld).invert());
    }
    node.add(a.mount);   // mount: node origin, no rotation, scale placeholder m -> file units (setWeapon)
    a.muzzle.position.copy(_muzzleAt).divideScalar(a.mount.scale.x);
    // flash direction: root forward (-Z) seen in the node frame
    node.getWorldQuaternion(_q1).invert();
    a.muzzle.quaternion.setFromUnitVectors(NEG_Z, _v2.copy(NEG_Z).applyQuaternion(_q1).normalize());
  }

  /**
   * [C62 B QA 2] Pauldron = the upper arm's own meshes whose box centre lies above the elbow by at least
   * guard.pauldronAboveElbow of the shoulder -> elbow length (rest pose, upper arm frame): an elbow joint or a blade that
   * the model puts on the upper arm node is not a pauldron (it is checked as the rest of the arm: crosshair / eye).
   */
  #pauldronMeshes(upper, fore) {
    const all = ownMeshes(upper, []).filter((m) => m !== upper);
    if (fore === upper) return all;
    upper.updateWorldMatrix(true, true);
    const inv = new THREE.Matrix4().copy(upper.matrixWorld).invert();   // creation / loadout time
    const elbowY = fore.getWorldPosition(new THREE.Vector3()).applyMatrix4(inv).y;
    if (!(elbowY < 0)) return all;   // the elbow is expected below the shoulder at rest; else keep all (conservative)
    const minY = elbowY * (1 - this.A.guard.pauldronAboveElbow);
    return all.filter((m) => {
      const g = m.geometry;
      if (!g.boundingBox) g.computeBoundingBox();
      _box2.copy(g.boundingBox).applyMatrix4(_mL2.multiplyMatrices(inv, m.matrixWorld));
      return (_box2.min.y + _box2.max.y) / 2 >= minY;
    });
  }

  /**
   * Samples of arm a for the guards (group frame, so a candidate is only a matrix): sample 0 = rest (no clip); then per
   * attack clip variant `samples` poses: its `hit`, then evenly over the clip (weight 1, torso lean of the clip included).
   * Per sample: the matrix of the arm groups' parent (torsoLean), the 8 box corners of every mesh of arm a (pauldron first,
   * then forearm / fist / weapon), the muzzle at a `hit` sample, and the pauldron boxes of the OTHER arm o at rest (the
   * torso lean of a's clip may swing o's pauldron into view: guard a of o, QA C58 r2).
   */
  #probe(a, o) {
    const an = this.animator;
    const G = this.A.guard;
    const list = a.probes;
    list.length = 0;
    for (const m of a.pauldron) list.push(m);
    a.nPauldron = list.length;
    a.group.traverse((m) => { if (m.isMesh && m !== a.flash && !a.pauldron.includes(m)) list.push(m); });
    const n = list.length;
    const nPo = o ? o.pauldron.length : 0;
    // point layout per sample (floats): pauldron meshes = hull support points, the rest = 8 box corners
    a.off = new Int32Array(n + 1);
    for (let i = 0; i < n; i++) a.off[i + 1] = a.off[i] + (i < a.nPauldron ? supportPoints(list[i].geometry).length : 24);
    a.foff = new Int32Array(nPo + 1);
    for (let i = 0; i < nPo; i++) a.foff[i + 1] = a.foff[i] + supportPoints(o.pauldron[i].geometry).length;
    const B = a.off[n], FB = a.foff[nPo];
    const variants = an.mark(a.side) ? an.variantCount(a.side) : 0;
    a.hasAttack = variants > 0;
    const per = Math.max(3, G.samples);
    const S = variants * per;
    a.nSamples = S;
    while (a.sampleM.length < S + 1) a.sampleM.push(new THREE.Matrix4());
    if (a.sampleFlag.length < S + 1) { a.sampleFlag = new Uint8Array(S + 1); a.anchors = new Float32Array((S + 1) * 3); }
    if (!a.pts || a.pts.length < (S + 1) * B) a.pts = new Float32Array((S + 1) * B);
    if (!a.fpts || a.fpts.length < (S + 1) * FB) a.fpts = new Float32Array(Math.max(1, (S + 1) * FB));
    // looks of the frame left out of the boxes: recoil kick, barrel spin (restored by layout)
    a.body.position.z = a.bodyZ;
    a.spinZ = a.spin ? a.spin.rotation.z : 0;
    if (a.spin) a.spin.rotation.z = 0;
    const variant0 = variants ? an.variantIndex(a.side) : 0;
    const win = G.hitWindow / 2;
    const cross = G.crossAtHit.includes(a.type);
    a.cross = cross;   // [C121 r4] #anchorIn: a blow's `hit` lies in its hit window (may cross the centre / rise)
    for (let s = 0; s <= S; s++) {
      let t = -1, flag = 0;
      if (s > 0) {
        const k = (s - 1) % per;
        an.setVariant(a.side, Math.floor((s - 1) / per));
        const hit = an.mark(a.side).hit;
        t = k === 0 ? hit : (an.clipDuration(a.side) * (k - 1)) / (per - 2);
        flag = (k === 0 ? F_HIT : 0) | (cross && Math.abs(t - hit) <= win ? F_WINDOW : 0);
      }
      a.sampleFlag[s] = flag;
      an.scrub.armL = -1;
      an.scrub.armR = -1;
      if (t >= 0) an.scrub[a.side] = t;
      an.update(0, 0, 0, null, null);
      // both arm groups in their plain frame (rotation.x = 0 from the animator: aim 0; the other side has no input)
      for (const g of o ? [a.group, o.group] : [a.group]) {
        g.position.copy(g === a.group ? a.base : o.base);
        g.rotation.y = 0;
        g.rotation.z = 0;
        g.scale.setScalar(1);
      }
      this.model.root.updateMatrixWorld(true);
      // parent matrix in the space of this sample's cabin camera (as pose(): rest eye + cabinMotion x the torso motion,
      // lean slerped by cabinMotion; torso straight so the rest yaw is 0): eye = origin, -Z ahead
      const lean = a.group.parent.matrixWorld;
      const k = this.layoutCabin;
      _v2.copy(this.eye).add(this.pivot);
      _v1.copy(this.eye).applyMatrix4(lean).sub(_v2).multiplyScalar(k).add(_v2);
      _q2.identity().slerp(_q1.setFromRotationMatrix(lean), k);
      a.sampleM[s].compose(_v1, _q2, ONE).invert().multiply(lean);
      _m2.copy(a.group.matrixWorld).invert();
      for (let i = 0; i < n; i++) {
        const g = list[i].geometry;
        _m1.multiplyMatrices(_m2, list[i].matrixWorld);
        if (i < a.nPauldron) transformPoints(supportPoints(g), _m1, a.pts, s * B + a.off[i]);
        else {
          if (!g.boundingBox) g.computeBoundingBox();
          boxCorners(g.boundingBox, _m1, a.pts, s * B + a.off[i]);
        }
      }
      if (flag & F_HIT) a.muzzle.getWorldPosition(_v1).applyMatrix4(_m2).toArray(a.anchors, s * 3);
      if (o) {
        _m2.copy(o.group.matrixWorld).invert();
        for (let i = 0; i < nPo; i++) {
          const m = o.pauldron[i];
          transformPoints(supportPoints(m.geometry), _m1.multiplyMatrices(_m2, m.matrixWorld), a.fpts, s * FB + a.foff[i]);
        }
      }
    }
    if (variants) an.setVariant(a.side, variant0);
  }

  /**
   * [C17 -> C58, QA C58 r1 / r2] Guards of arm a (o = the other arm) on the samples of #probe, the same rule for every
   * mech type:
   *  a) pauldron (each own mesh of the upper arm as a box) outside the view at rest, also while the other arm's attack
   *     clip leans the torso: shoulder out / back (shiftA);
   *  b) attack (every clip variant, applied by the attack weight at run time): extra pitch + outward yaw about the shoulder
   *     + shift (grid #buildCandidates) so that, in this order: at every `hit` the muzzle (bare fist: the fist) is seen in
   *     the lower part of the view on the arm's own half; no forearm / fist / weapon box covers the keep-out square around
   *     the crosshair (a weapon of guard.crossAtHit may inside the hit window) nor reaches the eye; the pauldron stays
   *     outside; then the largest scale (guard.scales) and the smallest correction. Not all met: the best candidate in that
   *     order is kept (arm.guard.conflict).
   */
  #guardArm(a, o, eye) {
    const G = this.A.guard;
    const g = a.guard;
    const on = this.guardsOn;
    const n = Math.max(1, G.steps);
    const scales = on ? G.scales : ONE_SCALE;
    let best = Infinity, bestC = 0, bestSc = 1, bestTa = 0;
    outer:
    for (let si = 0; si < scales.length; si++) {
      const sc = scales[si];
      // a) at rest (and during the other arm's attack clip)
      let ta = 0, aOk = false;
      for (let k = 0; k <= n; k++) {
        ta = on ? k / n : 0;
        a.shiftA.set(a.sign * G.outMax * ta, 0, G.backMax * ta).multiplyScalar(a.armLen);
        if (this.#pauldronVisible(a, 0, 0, 0, sc) === 0 && this.#pauldronDuring(a, o, sc) === 0) { aOk = true; break; }
        if (!on) break;
      }
      if (!aOk) { ta = on ? 1 : 0; a.shiftA.set(a.sign * G.outMax * ta, 0, G.backMax * ta).multiplyScalar(a.armLen); }
      const base = (aOk ? 0 : W_PAULDRON) + (1 - sc) * W_SCALE;
      // b) over the attack clips (candidates sorted by size: the first without a violation is the smallest)
      const count = !a.hasAttack || !on ? 1 : this.candCount;
      for (let c = 0; c < count; c++) {
        const cost = a.hasAttack ? base + this.#attackCost(a, c, sc, eye, best - base) : base;
        if (cost < best) { best = cost; bestC = c; bestSc = sc; bestTa = ta; }
        if (cost - (1 - sc) * W_SCALE < W_PAULDRON) break outer;   // no violation (only the size left): done
      }
    }
    // apply the best and report
    const C = this.cands;
    const j = bestC * CAND;
    a.shiftA.set(a.sign * G.outMax * bestTa, 0, G.backMax * bestTa).multiplyScalar(a.armLen);
    a.scale = bestSc;
    if (!a.hasAttack) { a.shiftB.set(0, 0, 0); a.pitchB = 0; a.yawB = 0; }
    else { a.shiftB.set(a.sign * C[j + 2], C[j + 3], -C[j + 4]).multiplyScalar(a.armLen); a.pitchB = C[j]; a.yawB = -a.sign * C[j + 1]; }
    g.a = bestTa;
    g.aOk = this.#pauldronVisible(a, 0, 0, 0, bestSc) === 0 && this.#pauldronDuring(a, o, bestSc) === 0;
    g.b = a.hasAttack ? C[j + 5] : 0;
    g.pitch = a.pitchB / DEG;
    g.yaw = a.yawB / DEG;
    g.scale = bestSc;
    g.cover = 0;
    g.pauldron = 0;
    g.bOk = true;
    for (let s = a.nSamples; s >= 1; s--) {   // down to 1: x / y report the first variant's hit
      if (this.#covers(a, s, a.pitchB, a.yawB, bestSc, eye)) g.cover++;
      if (this.#pauldronVisible(a, s, a.pitchB, a.yawB, bestSc) > 0) g.pauldron++;
      if ((a.sampleFlag[s] & F_HIT) && !this.#anchorIn(a, s, a.pitchB, a.yawB, bestSc, eye)) g.bOk = false;
    }
    if (g.pauldron > 0) g.aOk = false;
    g.conflict = !g.bOk || g.cover > 0 || !g.aOk;
  }

  /** Violation cost of candidate c (scale sc) over the attack samples of arm a; stops once it reaches `bound` */
  #attackCost(a, c, sc, eye, bound) {
    const C = this.cands;
    const j = c * CAND;
    a.shiftB.set(a.sign * C[j + 2], C[j + 3], -C[j + 4]).multiplyScalar(a.armLen);
    const pitch = C[j];
    const yaw = -a.sign * C[j + 1];
    let cost = C[j + 5] * W_MAG;
    for (let s = 1; s <= a.nSamples; s++) {
      if ((a.sampleFlag[s] & F_HIT) && !this.#anchorIn(a, s, pitch, yaw, sc, eye)) cost += W_ANCHOR;
    }
    if (cost >= bound) return cost;
    for (let s = 1; s <= a.nSamples; s++) {
      if (this.#covers(a, s, pitch, yaw, sc, eye)) cost += W_COVER;
      else if (this.#pauldronVisible(a, s, pitch, yaw, sc) > 0) cost += W_PAULDRON;
      if (cost >= bound) return cost;
    }
    return cost;
  }

  /**
   * Matrix (root frame) of arm a's group under the parent matrix: shiftA (+ shiftB, pitch and yaw when `attack`), scale
   * sc. Euler order YXZ as the arm group (makeArm): the yaw swings the pitched arm about the torso's vertical.
   */
  #groupMatrix(a, parent, attack, pitch, yaw, sc, out) {
    _pos.copy(a.base).add(a.shiftA);
    if (attack) _pos.add(a.shiftB);
    _quat.setFromEuler(_e.set(attack ? pitch : 0, attack ? yaw : 0, 0, 'YXZ'));
    _scl.setScalar(sc);
    return out.compose(_pos, _quat, _scl).premultiply(parent);
  }

  /**
   * Box with corners pts[o..o+24) (group frame) under the group matrix M, seen from the rest eye: 0 = wholly outside the
   * view (all corners beyond one plane), 1 = in view (its NDC rectangle in this.rect), 2 = it reaches the near plane
   */
  #boxView(pts, o, M, eye) {
    const e = M.elements;
    const tw = this.tanW, tv = this.tanV, nz = this.eyeCamera.near;
    let oL = 0, oR = 0, oB = 0, oT = 0, oN = 0;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (let k = 0; k < 8; k++, o += 3) {
      const lx = pts[o], ly = pts[o + 1], lz = pts[o + 2];
      const x = e[0] * lx + e[4] * ly + e[8] * lz + e[12] - eye.x;
      const y = e[1] * lx + e[5] * ly + e[9] * lz + e[13] - eye.y;
      const d = eye.z - (e[2] * lx + e[6] * ly + e[10] * lz + e[14]);   // depth ahead (-z)
      if (x < -d * tw) oL++;
      if (x > d * tw) oR++;
      if (y < -d * tv) oB++;
      if (y > d * tv) oT++;
      if (d < nz) { oN++; continue; }
      const nx = x / (d * tw), ny = y / (d * tv);
      if (nx < x0) x0 = nx;
      if (nx > x1) x1 = nx;
      if (ny < y0) y0 = ny;
      if (ny > y1) y1 = ny;
    }
    if (oL === 8 || oR === 8 || oB === 8 || oT === 8 || oN === 8) return 0;
    if (oN > 0) return 2;
    const r = this.rect;
    r.x0 = x0; r.x1 = x1; r.y0 = y0; r.y1 = y1;
    return 1;
  }

  /** Number of pauldron boxes of arm a in view in its sample s */
  #pauldronVisible(a, s, pitch, yaw, sc) {
    const M = this.#groupMatrix(a, a.sampleM[s], s > 0, pitch, yaw, sc, _m1);
    const B = a.off[a.probes.length];
    let v = 0;
    for (let i = 0; i < a.nPauldron; i++) if (this.#pointsInView(a.pts, s * B + a.off[i], s * B + a.off[i + 1], M)) v++;
    return v;
  }

  /** Number of samples of the other arm o's attack clips in which arm a's pauldron (a at rest) is in view */
  #pauldronDuring(a, o, sc) {
    if (!o || !o.hasAttack) return 0;
    const nP = a.pauldron.length;
    const FB = o.foff[nP];
    let v = 0;
    for (let s = 1; s <= o.nSamples; s++) {
      const M = this.#groupMatrix(a, o.sampleM[s], false, 0, 0, sc, _m1);
      for (let i = 0; i < nP; i++) {
        if (this.#pointsInView(o.fpts, s * FB + o.foff[i], s * FB + o.foff[i + 1], M)) { v++; break; }
      }
    }
    return v;
  }

  /**
   * [C62 B QA] Some of the points pts[from..to) (group frame) under the group matrix M is inside the view from the rest
   * eye (beyond the near plane, the view widened by guard.pauldronMargin NDC)
   */
  #pointsInView(pts, from, to, M) {
    const e = M.elements;
    const eye = this.restEye;
    const k = 1 + this.A.guard.pauldronMargin;
    const tw = this.tanW * k, tv = this.tanV * k, nz = this.eyeCamera.near;
    for (let o = from; o < to; o += 3) {
      const lx = pts[o], ly = pts[o + 1], lz = pts[o + 2];
      const d = eye.z - (e[2] * lx + e[6] * ly + e[10] * lz + e[14]);
      if (d < nz) continue;
      const x = e[0] * lx + e[4] * ly + e[8] * lz + e[12] - eye.x;
      if (x < -d * tw || x > d * tw) continue;
      const y = e[1] * lx + e[5] * ly + e[9] * lz + e[13] - eye.y;
      if (y >= -d * tv && y <= d * tv) return true;
    }
    return false;
  }

  /**
   * Some forearm / fist / weapon box of arm a covers the keep-out square around the crosshair in sample s (not inside
   * the hit window of a guard.crossAtHit weapon), reaches the eye (always) or [C62 B QA 2] fills more than
   * guard.coverMaxShare of the view (its screen rectangle clipped to the view; always - also a blow in its hit window
   * must not hide half of the screen)
   */
  #covers(a, s, pitch, yaw, sc, eye) {
    const M = this.#groupMatrix(a, a.sampleM[s], true, pitch, yaw, sc, _m1);
    const AG = this.A.guard;
    const ky = AG.keepOut;
    const kx = ky / this.camera.aspect;   // a square on the screen
    const free = (a.sampleFlag[s] & F_WINDOW) !== 0;
    const n = a.probes.length;
    const r = this.rect;
    for (let i = a.nPauldron; i < n; i++) {
      const v = this.#boxView(a.pts, s * a.off[n] + a.off[i], M, eye);
      if (v === 2) return true;
      if (v !== 1) continue;
      if (!free && r.x0 < kx && r.x1 > -kx && r.y0 < ky && r.y1 > -ky) return true;
      const w = Math.min(1, r.x1) - Math.max(-1, r.x0), h = Math.min(1, r.y1) - Math.max(-1, r.y0);
      if (w > 0 && h > 0 && (w * h) / 4 > AG.coverMaxShare) return true;
    }
    return false;
  }

  /**
   * The muzzle (bare fist: the fist) of a `hit` sample s inside the view, `edge` from its sides, on the arm's own half
   * (left arm left of the centre by at least guard.ownHalfMargin, right arm right) and in the lower part: between the
   * console's top edge (+ aboveConsole) and guard.anchorTop (at least guard.anchorBand above the console). NDC into
   * arm.guard x / y.
   */
  #anchorIn(a, s, pitch, yaw, sc, eye) {
    const G = this.cfg.guard;
    const AG = this.A.guard;
    const g = a.guard;
    const M = this.#groupMatrix(a, a.sampleM[s], true, pitch, yaw, sc, _m1);
    const v = _v1.fromArray(a.anchors, s * 3).applyMatrix4(M).sub(eye);
    const d = -v.z;
    if (d <= this.eyeCamera.near) { g.x = g.y = NaN; return false; }
    g.x = v.x / (d * this.tanW);
    g.y = v.y / (d * this.tanV);
    const low = this.consoleTop + G.aboveConsole;
    // [C121 r4] a guard.crossAtHit weapon (melee): its `hit` is inside the hit window, where rule 2 lets the blow cross
    // the crosshair - so the fist only has to be SEEN there (above the console, inside the edges / anchorMaxX), not on
    // its own half below anchorTop: the RTS hook ends across the centre, the uppercut high (QA C121: brawler left fist)
    const top = a.cross ? 1 - G.edge : Math.min(1 - G.edge, Math.max(AG.anchorTop, low + AG.anchorBand));
    // [C62 B QA] well inside the view, not at its edge (anchorMaxX): the weapon itself is seen, not only its flash
    return Math.abs(g.x) <= Math.min(1 - G.edge, AG.anchorMaxX) && (a.cross || a.sign * g.x >= AG.ownHalfMargin)
      && g.y <= top && g.y >= low;
  }

  /** The guard results and the broken slack on the arm groups after the animator's update (pose / layout) */
  #applyArms() {
    const B = this.cfg.broken?.anim;
    for (const a of this.arms) {
      const w = this.animator.pose(a.side).weight;
      a.group.position.copy(a.base).add(a.shiftA).addScaledVector(a.shiftB, w);
      const e = B && a.brokenK > 0 ? smooth(a.brokenK) : 0;
      // rotation.x was just set by the animator (aim pitch x weight): + guard pitch, [C60] broken slack; guard yaw
      a.group.rotation.x += a.pitchB * w + (B ? B.pitch * e : 0);
      a.group.rotation.y = a.yawB * w;
      a.group.rotation.z = B ? a.sign * B.roll * e : 0;
      if (a.shield > 0) {   // [C108] raised shield: the arm up / forward and towards the middle (procedural until clips)
        // [C108 QA 2] ease-out (data easeOutPower): the arm reaches the view earlier in the raise than with smoothstep
        const r = this.shieldEase > 0 ? 1 - (1 - a.shield) ** this.shieldEase : smooth(a.shield);
        const S = this.shieldSide[a.side];
        a.group.rotation.x += S.lift * r;
        a.group.rotation.z -= a.sign * S.inward * r;   // QA C108: + sign moved the arm out (left x -1.92 -> -2.37)
      }
      a.group.scale.setScalar(a.scale);
      a.body.position.z = a.bodyZ + a.kick;
    }
  }

  /** Guard b's console top edge (NDC y; null = config); lays the arms out again */
  setConsoleTop(ndcY) {
    this.consoleTop = ndcY ?? this.cfg.guard.consoleTop;
    this.layout();
  }

  /** Guards on / off (dev: off = the pure clip, arm.guard still reports what fails) */
  setGuards(on) {
    this.guardsOn = !!on;
    this.layout();
  }

  // ------------------------------------------------------------------------------------------------ frame

  /**
   * Poses the own mech for this frame BEFORE the camera is set: arm state -> clips, the model's rest eye on `eye`, and the
   * cabin motion the camera should add (out = { x, y, z, q: THREE.Quaternion }: offset in m and rotation, world).
   * @param {number} dt       frame seconds
   * @param {number} alpha    0..1 between the previous and the current tick (local simulation)
   * @param {object} p        own sim mech (sim.player)
   * @param {boolean} frozen  round over: the state is drawn as it is
   * @param {{x,y,z}} eye     the simulation's eye now (ArenaView eyePosition, no view effects)
   * @param {number} camYaw   camera yaw (predicted torso, rad)
   * @param {number} pitch    camera pitch without effects (rad)
   * @param {number} cabin    0..1 share of the torso motion the camera follows (settings.controls.cabinMotion)
   * @param {object} out      { x, y, z, q } written
   */
  pose(dt, alpha, p, frozen, eye, camYaw, pitch, cabin, out) {
    const sim = this.sim;
    const model = this.model;
    // [C62 B QA 2] the guards test from the cabin eye: a changed cabinMotion setting lays the arms out again (rare)
    const kc = cabin > 0 ? (cabin < 1 ? cabin : 1) : 0;
    if (Math.abs(kc - this.layoutCabin) > CABIN_RELAYOUT) { this.cabinK = kc; this.layout(); }
    const dtA = frozen ? 0 : Math.min(dt, ANIM_VIEW.maxFrameDt);
    const nv = sim.netView;
    const net = !!nv && nv.valid;
    if (net && !frozen && sim.dt > 0) this.clock += dt / sim.dt;
    // arm state -> animation input (own mech: the simulation's / the prediction's arms)
    for (const a of this.arms) {
      let arm = null;
      for (let k = 0; k < p.arms.length; k++) if (p.arms[k].mount.index === a.index) { arm = p.arms[k]; break; }
      if (!net) {
        a.tracker.observe(arm, sim.tick);
        a.tracker.fill(a.input, alpha, sim.dt);
      } else {
        const px = a.proxy;
        if (arm) {
          px.raise = arm.raise ?? 0; px.swingTimer = arm.swingTimer; px.beamOn = arm.beamOn === true;
          px.alive = arm.alive; px.weapon = arm.weapon; px.firedTick = a.localFired;
          px.meleeVariant = arm.meleeVariant ?? -1;   // [C121] predicted variant (ClientPredictor counts like the sim)
        }
        a.tracker.observe(arm ? px : null, Math.floor(this.clock) + 1);
        a.tracker.fillAt(a.input, this.clock, sim.dt);
      }
    }
    // legs yaw on the root, torso twist (animated mech: setYaw(0, twist), MechModel.setYaw); at the present like the eye
    const ex = frozen ? 0 : alpha;
    const legYaw = wrapAngle(p.legYaw + angleDiff(p.prevLegYaw, p.legYaw) * ex);
    const twist = p.twist + (p.twist - p.prevTwist) * ex;
    const root = model.root;
    root.position.set(0, 0, 0);
    root.rotation.set(0, legYaw, 0);
    model.setYaw(0, twist);
    // [C86] a jump / charge / fall moves the mech, not its legs: no walk clip (no step sway of the cabin)
    const sp = frozen || p.actMove > 0 || p.vy > 0 || p.vy < 0 ? 0 : Math.hypot(p.speed, p.strafeSpeed);
    this.lastSpeed = p.speed < 0 ? -sp : sp;
    // [C84] hover legs: no walk clip (no step sway of the cabin); the drawn motion picks the hover_* legs clip
    // [C121] every legs: turn on the spot from the drawn yaw; run_<gait> while sprinting (Shift)
    this.animator.hoverMotion(p.x + (p.x - p.prevX) * ex, p.z + (p.z - p.prevZ) * ex, legYaw);
    this.animator.setSprint(!frozen && p.sprinting === true);
    this.lastPitch = pitch;
    this.animator.update(dtA, this.lastSpeed, pitch, this.inputs.armL, this.inputs.armR);
    // [C108] raised shields of the own mech (simulation / snapshot state, per mount)
    const mounts = p.def.mounts;
    for (const a of this.arms) a.shield = p.shieldUp && mounts[a.index]?.shieldRaise ? p.shieldUp[a.index] : 0;
    // guard shift / pitch (b by the attack weight) and scale, [C60] slack of a broken arm, extra kick
    this.#applyArms();
    // eye: animated (torso chain of the root frame) and at rest (no clip): the cabin offset between them
    root.updateMatrix(); model.torsoBase.updateMatrix(); model.torso.updateMatrix(); model.torsoLean.updateMatrix();
    _m1.copy(root.matrix).multiply(model.torsoBase.matrix).multiply(model.torso.matrix).multiply(model.torsoLean.matrix);
    const eyeAnim = _v1.copy(this.eye).applyMatrix4(_m1);
    const yaw = legYaw + twist;
    const eyeRest = _v2.copy(this.eye).applyAxisAngle(Y_AXIS, yaw).add(this.pivot);
    _q1.setFromRotationMatrix(_m1).multiply(_q2.setFromAxisAngle(Y_AXIS, yaw).invert());   // lean (world) = anim x rest^-1
    root.position.set(eye.x - eyeRest.x, eye.y - eyeRest.y, eye.z - eyeRest.z);
    const k = cabin > 0 ? (cabin < 1 ? cabin : 1) : 0;
    out.x = (eyeAnim.x - eyeRest.x) * k;
    out.y = (eyeAnim.y - eyeRest.y) * k;
    out.z = (eyeAnim.z - eyeRest.z) * k;
    out.q.identity().slerp(_q1, k);
    // camera without the view effects (rig = camera x inverse of this, syncToCamera)
    _q3.copy(out.q).multiply(_q2.setFromEuler(_e.set(pitch, camYaw, 0, 'YXZ')));
    this.camNoFx.compose(_v3.set(eye.x + out.x, eye.y + out.y, eye.z + out.z), _q3, ONE);
    this.posed = true;
  }

  /**
   * After the camera's matrixWorld is final: the rig carries the arms along with the camera's view effects (bob, shake,
   * recoil, death roll); the arms pass camera takes the camera's pose
   */
  syncToCamera() {
    const rig = this.rig;
    if (this.posed) rig.matrix.multiplyMatrices(this.camera.matrixWorld, _m2.copy(this.camNoFx).invert());
    else rig.matrix.identity();
    if (this.hitT > 0) {
      const s = this.A.hitShakeMeters * Math.max(0, this.hitT / this.cfg.hitShake.seconds);
      const el = rig.matrix.elements;
      el[12] += this.rng.range(-s, s); el[13] += this.rng.range(-s, s); el[14] += this.rng.range(-s, s);
    }
    rig.matrixWorldNeedsUpdate = true;
    this.eyeCamera.matrixWorld.copy(this.camera.matrixWorld);
    this.eyeCamera.matrixWorldInverse.copy(this.camera.matrixWorldInverse);
  }

  /** Procedural extras of the frame (flash, barrels, glow, broken slack, kick decay), then the world matrices */
  update(dt) {
    const c = this.cfg;
    const rng = this.rng;
    if (this.hitT > 0) this.hitT -= dt;
    const F = this.field;   // [C108 QA 2] energy shield field: a slow opacity pulse (not on the minimal graphics tier)
    if (this.flicker && F.pulse > 0 && F.pulseHz > 0) {
      F.t = (F.t + dt * F.pulseHz) % 1;
      this.mat.field.opacity = F.opacity * (1 + F.pulse * Math.sin(F.t * 2 * Math.PI));
    }
    const recoilDecay = Math.exp(-c.recoilReturnPerSec * dt);
    const B = c.broken;
    for (const a of this.arms) {
      a.kick *= recoilDecay;
      if (B) {
        const target = a.broken ? 1 : 0;
        const step = B.followPerSec * dt;
        if (a.brokenK !== target) {
          a.brokenK = Math.abs(target - a.brokenK) <= step ? target : a.brokenK + Math.sign(target - a.brokenK) * step;
        }
      }
      if (a.lost) continue;
      const G = c.laserGlow;
      a.glow += ((a.beam ? G.on : G.idle) - a.glow) * Math.min(1, G.followPerSec * dt);
      a.glowMat.emissiveIntensity = a.beam && this.flicker ? a.glow * (1 + rng.range(-G.flicker, G.flicker)) : a.glow;
      if (a.spin) {
        if (a.spinHold > 0) { a.spinHold -= dt; a.spinRate = c.barrelSpinPerSec; }
        else a.spinRate *= Math.exp(-c.barrelSpinDecayPerSec * dt);
        a.spin.rotation.z += a.spinRate * dt;
      }
      if (a.flashT > 0) {
        a.flashT -= dt;
        if (a.flashT <= 0) a.flash.visible = false;
      }
    }
    this.rig.updateMatrixWorld(true);
  }

  // ------------------------------------------------------------------------------------------------ events

  /** A shot / blow of mount i (FIRE; on a network client the predicted one at once) */
  onFire(i) {
    const a = this.arms[i];
    if (!a || a.lost || a.broken) return;   // [C60] a broken arm does not fire (the sim neither)
    const c = this.cfg;
    a.localFired = Math.floor(this.clock);
    a.kick = Math.min(c.recoilMax, a.kick + (this.A.extraRecoil[a.type] ?? 0));
    if (a.type === 'rapid') a.spinHold = c.barrelSpinHoldSeconds;
    if (FLASH_TYPES.has(a.type)) {
      a.flashT = c.flash.seconds;
      a.flash.visible = true;
      a.flash.rotation.z = this.rng.next() * Math.PI;
      // [C62 B QA 2] at most guard.flashMaxShare of the view width at the muzzle's distance (an own V2 weapon close to
      // the eye drew a quarter of the screen): largest flash side (1.6 x size, world) <= share x view width there
      const size = a.flashSize;
      const ws = a.muzzle.getWorldScale(_v2).x;
      const d = a.muzzle.getWorldPosition(_v1).distanceTo(_v3.setFromMatrixPosition(this.camera.matrixWorld));
      const max = this.A.guard.flashMaxShare * 2 * d * this.tanW;
      const k = size > 0 && ws > 0 ? Math.min(1, max / (size * 1.6 * ws)) : 1;
      a.flash.scale.set(size * k, size * k, size * 1.6 * k);
      a.flash.position.z = -size * 0.6 * k;
    }
  }

  /** [C88 review D6] The muzzle flash of mount i off (ArenaView drew a GLB flash at its barrel instead) */
  hideFlash(i) {
    const a = this.arms[i];
    if (!a?.flash) return;
    a.flashT = 0;
    a.flash.visible = false;
  }

  /** Laser beam of mount i on / off (sim arm.beamOn): emitter glow */
  setBeam(i, on) { if (this.arms[i]) this.arms[i].beam = on; }

  /** The own mech was hit: the arms jolt */
  onHit() { this.hitT = this.cfg.hitShake.seconds; }

  /** The clips take the raise / wind-up from the sim arms themselves (ArmsView interface) */
  setRaise() {}
  setWindup() {}
  snapRaise() {}

  /** Arm i shot off or back (new round); true when just lost, this.lostAt = its elbow (sparks) */
  setLost(i, lost) {
    const a = this.arms[i];
    if (!a || a.lost === lost) return false;
    a.lost = lost;
    a.group.visible = !lost;
    if (!lost) return false;
    a.fore.getWorldPosition(this.lostAt);
    return true;
  }

  /**
   * [C60] Arm i broken (Defense) or working again (EV.ARM_RESTORED, new round). Its sim arm is dead meanwhile, so the clip
   * keeps it hanging (attack layer off); here only the slack swing, no flash, no beam.
   */
  setBroken(i, broken) {
    const a = this.arms[i];
    if (!a || a.broken === broken) return;
    a.broken = broken;
    a.sparkT = 0;
    if (broken) { a.flashT = 0; a.flash.visible = false; a.beam = false; }
  }

  /** [C60] Once per frame per arm: true when broken arm i should throw sparks now; out = its elbow (world) */
  brokenSpark(i, dt, out) {
    const a = this.arms[i];
    const B = this.cfg.broken;
    if (!a || !a.broken || a.lost || !B) return false;
    a.sparkT += dt;
    if (a.sparkT < B.sparkEvery) return false;
    a.sparkT = 0;
    a.fore.getWorldPosition(out);
    return true;
  }

  /** World position of mount i's muzzle (bare fist: the fist) into out; false when the arm is gone */
  muzzleWorld(i, out) {
    const a = this.arms[i];
    if (!a || a.lost) return false;
    a.muzzle.getWorldPosition(out);
    return true;
  }

  /** New round: no motion left, both arms back */
  reset() {
    this.hitT = 0;
    this.clock = 0;
    for (const a of this.arms) {
      a.tracker.reset();
      a.localFired = -1;
      a.kick = 0;
      a.flashT = 0;
      a.flash.visible = false;
      a.glow = 0;
      a.beam = false;
      a.spinRate = a.spinHold = 0;
      a.lost = false;
      a.group.visible = true;
      a.broken = false; a.brokenK = 0; a.sparkT = 0;   // [C60]
    }
  }

  /** Triangles and meshes of the arms as drawn now (performance note / dev page) */
  stats(out) {
    out.meshes = 0; out.triangles = 0;
    this.rig.traverseVisible((o) => {
      if (!o.isMesh) return;
      out.meshes++;
      const g = o.geometry;
      out.triangles += (g.index ? g.index.count : g.attributes.position.count) / 3;
    });
    return out;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    // [C58 QA] also a half-built object (constructor threw): every part may be missing
    this.animator?.dispose();
    for (const a of this.arms ?? []) { a.mount.removeFromParent(); a.glowMat.dispose(); }
    this.model?.dispose();   // shared geometry / materials stay in the ModelLibrary
    this.scene?.clear();
    this.box?.dispose();
    if (this.weaponGeo) {
      for (const g of this.weaponGeo.values()) for (const k of WEAPON_SLOTS) g[k]?.dispose();
      this.weaponGeo.clear();
    }
    for (const m of Object.values(this.mat ?? {})) m.dispose();
  }
}
