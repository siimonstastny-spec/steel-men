// STEEL MEN: Crew - [C121] animation of one MechModel on the RTS MechRig (block RTS AN1). Adapted from RTS
// src/anim/v2/MechAnimatorV2.js (AN1-F7 / -HT / fixes after v52, 2026-12-15) with the Crew API of the old MechAnimator
// (C57, C58, C71, C84, C86, C108), so MechsView and cockpit/AnimArms drive it the same way. DISPLAY ONLY: the simulation
// reads nothing from here; the arm state comes from the sim through ArmTracker -> createArmInput() (armPhase.js).
//
// Clips are sampled by hand into a flat pose buffer of the rig nodes (no AnimationMixer), layers:
//   base   idle_<gait> / turn_<gait> / walk_<gait> <-> run_<gait> (run = the sim's sprint, Shift; phase from the legs'
//          speed and the stride x leg scale), hover_* legs (HOVER_ANIM rule), jetpack_* (air)
//   arm L / R  aim_<mount> hold (ranged) or the melee variant (family of rules.anim.rig.<set>.arm.melee), cut into
//          sections by armPhase (raise -> ready -> wind-up -> strike end = the blow's tick -> recover -> back to ready)
//          + the aim pitch on the shoulder (AimSolver, mounts.<m>.aimLimits, smoothed, barrel-axis feedback)
//   shield <prefix>Raise / Hold / Lower_<side> (the approved L3 pose, Mars shieldMars*) over the shield arm + torso
//   additive  hit_front, recoil_<class>
// Then the pose is written onto the MechModel: pelvis / legs / arm joint groups take the rig node's local rotation (V2
// joint groups have identity rest rotations like the rig), the pelvis offset x leg scale moves the pelvis group and
// MechModel.torsoBase, the torso's turn (pelvis x torso) goes to MechModel.torsoLean in the arena frame; legs of other
// sets than Earth Basic are re-solved by two-bone IK (LegRetarget; [C139] always - near mechs fine, far ones coarse).
// [C139] muzzleWorld = the launch sockets of the drawn arm model (estimate only without one).
// Sides: Crew armL = rig _L (ANIM_RIG.sideOfArm, src/config/anim.js). No allocation per frame; dispose() resets the model.
import * as THREE from 'three';
import { MODEL_FACING_YAW, ANIM_RIG, HOVER_ANIM } from '../../config.js';
import { armPhase, createArmPose, smooth01, ARM_PHASE } from '../armPhase.js';
import { aimShoulder } from './AimSolver.js';
import { solveLeg, ankleTarget } from './LegRetarget.js';

const R = ANIM_RIG;
const SIDES = ['armL', 'armR'];
const DEG = Math.PI / 180;
const TIME_EPS = R.timeEps;        // src/config/anim.js ANIM_RIG
const WEIGHT_EPS = R.weightEps;
const FULL = R.fullWeight;         // layer weight that counts as fully on (aim feedback)
const LEG_SIDES = ['L', 'R'];      // rig leg suffixes (#retarget, no array per frame)
const IK_FINE = R.legIk.iterations;          // [C139] knee bisection steps: near mechs
const IK_COARSE = R.legIk.coarseIterations;  // far mechs / graphics without leg IK (the cheap solve, feet still planted)
const G_LEGS = 0, G_TORSO = 1, G_ARM_L = 2, G_ARM_R = 3, G_NONE = 4;
const FACING = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), MODEL_FACING_YAW);
const FACING_INV = FACING.clone().invert();

const _gw = new Float32Array(5);
const _a = new Float32Array(4);
const _rot = new Float32Array(4);
const _id = new Float32Array([0, 0, 0, 1]);
const _q = new THREE.Quaternion();
const _qP = new THREE.Quaternion();
const _qT = new THREE.Quaternion();
const _qS = new THREE.Quaternion();
const _qF = new THREE.Quaternion();
const _qFootRig = new THREE.Quaternion();
const _off = new THREE.Vector3();
const _v = new THREE.Vector3();
const _hip = new THREE.Vector3();
const _ankle = new THREE.Vector3();
const _rigAnkle = new THREE.Vector3();

const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const ease = (cur, want, dt, tau) => (tau > 0 ? cur + (want - cur) * Math.min(1, dt / tau) : want);
const resting = (p) => p === ARM_PHASE.READY || p === ARM_PHASE.RAISE || p === ARM_PHASE.DOWN;

// [C86] air clip of an ability's phase name (jetpack_<phase>, matched by key), cached per name for the page
const AIR_KEYS = Object.keys(R.air.phases);
const _airClip = new Map();
function airClipOf(name) {
  let clip = _airClip.get(name);
  if (clip !== undefined) return clip;
  clip = null;
  const low = String(name).toLowerCase();
  for (const key of AIR_KEYS) if (low.includes(key)) { clip = R.air.prefix + R.air.phases[key]; break; }
  _airClip.set(name, clip);
  return clip;
}

/**
 * [C139] Launch sockets (ANIM_RIG.muzzleSocket) under an arm of a MechModel, sorted by name (RTS MechV2Visual
 * launchSockets). MechV2.js keeps the V2 file's sockets on the joint group their extras `node` names (Fore / Fist), so
 * they follow the animated arm. Construction only (allocates).
 */
export function muzzleSockets(arm) {
  const out = [];
  arm?.traverse((o) => { if (R.muzzleSocket.test(o.name)) out.push(o); });
  out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return out;
}

/** Group of a rig node (which body part's weight applies) */
function groupOf(name) {
  if (name === 'pelvis' || /^(thigh|shin|foot)_/.test(name)) return G_LEGS;
  if (/_L$/.test(name) && /^(shoulder|forearm|hand|socket_grip)_/.test(name)) return G_ARM_L;
  if (/_R$/.test(name) && /^(shoulder|forearm|hand|socket_grip)_/.test(name)) return G_ARM_R;
  if (/^(torso|head|back|shoulderTop_|socket_eye)/.test(name)) return G_TORSO;
  return G_NONE;
}

/** Arm section marks of a clip: melee windup / strike / recover, aim raise / hold (armPhase: raiseFrom, ready, hit, end) */
export function marksOf(prep) {
  const s = prep.sections ?? {};
  const d = prep.duration;
  if (s.strike) {
    const ready = s.windup?.from ?? 0;
    return { clip: prep.name, raiseFrom: ready, ready, hit: s.strike.to, end: s.recover?.to ?? d };
  }
  const ready = s.hold?.from ?? s.raise?.to ?? d;
  return { clip: prep.name, raiseFrom: s.raise?.from ?? 0, ready, hit: ready, end: ready };
}

export class MechAnimatorV2 {
  /**
   * @param {import('./RigLibrary.js').RigLibrary} lib
   * @param {import('../../view/assets/MechModel.js').MechModel} model
   */
  constructor(lib, model) {
    this.lib = lib;
    this.model = model;
    this.data = lib.data;
    const n = lib.nodeNames.length;
    if (!lib.restQ) {   // rig rest rotations (identity by RTS rig.md, read anyway), once per page
      lib.restQ = new Float32Array(n * 4);
      for (let i = 0; i < n; i++) lib.root.getObjectByName(lib.nodeNames[i]).quaternion.toArray(lib.restQ, i * 4);
      lib.groups = Uint8Array.from(lib.nodeNames, groupOf);
    }
    this.q = new Float32Array(n * 4);
    this.p = new Float32Array(3);
    this.iPelvis = lib.idx('pelvis');
    this.iTorso = lib.idx('torso');
    this.rigPelvisRest = lib.restPos[this.iPelvis]?.clone() ?? new THREE.Vector3();
    // model groups per rig node (construction only: lookups by name)
    const type = model.mechType;
    this.info = lib.typeInfo(type);
    this.targets = new Array(n).fill(null);
    const find = (name) => {
      if (name === 'legL') return model.legL;
      if (name === 'legR') return model.legR;
      let hit = null;
      model.root.traverse((o) => { if (!hit && o.name === name) hit = o; });
      return hit;
    };
    for (const [rig, grp] of Object.entries(R.nodeOfRig)) {
      const i = lib.idx(rig);
      const o = find(grp);
      if (i >= 0 && o) this.targets[i] = o; else if (i >= 0) console.warn(`[anim] ${type?.id}: no model group ${grp} for rig ${rig}`);
    }
    this.pelvisNode = this.iPelvis >= 0 ? this.targets[this.iPelvis] : null;
    this.pelvisRest = this.pelvisNode ? this.pelvisNode.position.clone() : new THREE.Vector3();
    this.baseRest = model.torsoBase.position.clone();
    this.scale = type?.scale > 0 ? type.scale : 1;   // metres per V2 file unit of the faction
    // leg scale s = hip height of the leg set (file units) / rig hip height (RTS rig.md "Retarget nohou")
    const hipH = this.pelvisNode && model.legL
      ? (type.torsoPivotY / this.scale) + this.pelvisRest.y - (type.mount?.y ?? 0) + model.legL.position.y : 0;
    this.legScale = hipH > 0 ? hipH / R.rigHipHeight : 1;
    this.#initLegs(lib);
    this.idxArm = {};
    for (const side of SIDES) {
      const k = R.sideOfArm[side];
      this.idxArm[side] = { shoulder: lib.idx('shoulder_' + k), forearm: lib.idx('forearm_' + k), hand: lib.idx('hand_' + k) };
    }
    // locomotion state
    this.gait = this.info.gait;
    this.prep = {
      idle: lib.prepare(this.gait?.idleClip), walk: lib.prepare(this.gait?.walkClip),
      run: lib.prepare(this.gait?.runClip), turn: lib.prepare(this.gait?.turnClip),
    };
    this.idleT = 0; this.turnT = 0; this.phase = 0;
    this.wMove = 0; this.wRun = 0; this.wTurn = 0; this.turning = false;
    this.sprint = false;
    this.yawRate = 0; this.prevYaw = 0; this.yawReady = false;
    this.mx = 0; this.mz = 0; this.myaw = 0; this.motionSet = false;
    // arms
    this.arms = {};
    for (const side of SIDES) {
      this.arms[side] = { type: null, set: null, mount: null, mountName: null, family: null, recoil: null, iMuzzle: -1,
        muzzleTick: -1, muzzleShot: 0,   // [C139] muzzleWorld: last shot tick seen, socket index
        variants: [], variant: 0, pose: createArmPose(), fadeFrom: -1, fade: 0, fadePose: createArmPose(),
        prevVariantIn: -1, prevPhase: 0, switchPending: false, sPitch: 0, bPitch: 0, cmdPitch: 0, laser: false, interval: 0, attack: null };
    }
    // [C139] launch sockets of the drawn arm models (muzzleWorld), found once here; the model's arms never change (a new
    // loadout = a new model and animator)
    this.muzzles = { armL: muzzleSockets(model.armL), armR: muzzleSockets(model.armR) };
    this.scrub = { armL: -1, armR: -1 };   // dev / cockpit guards: >= 0 = the side's clip at this time (weight 1)
    this.standOnly = false;                // cockpit guards (AnimArms.layout): stand pose at t 0 + the arm clips only
    this.attackEnabled = true;
    this.leanEnabled = true;               // graphics: false = no torso keys of the arm clips (far mechs)
    this.ikEnabled = true;                 // graphics / distance: leg retarget IK (setView)
    // shield per side (setShieldClips / setShield)
    this.shield = {};
    for (const side of SIDES) this.shield[side] = { on: false, raise: null, hold: null, lower: null, u: 0, prevU: 0, dir: 1, holdT: 0, w: 0 };
    // air (setAir)
    this.air = { srcName: null, name: null, t: 0, loop: false, w: 0, cur: null };
    // additive hit
    this.hitPrep = lib.prepare(R.hitClip);
    this.hitT = -1;
    this.#initHover();
    this.disposed = false;
    model.armL.rotation.set(0, 0, 0);
    model.armR.rotation.set(0, 0, 0);
  }

  // ---------------------------------------------------------------- setup

  /** Leg set geometry (file units, pelvis frame) and the rig's leg rest offsets for the IK (construction only) */
  #initLegs(lib) {
    const m = this.model;
    this.legSet = null;
    this.rigLeg = {};
    const sides = { L: [m.legL, 'V2L'], R: [m.legR, 'V2R'] };
    const set = {};
    for (const k of ['L', 'R']) {
      const iT = lib.idx('thigh_' + k), iS = lib.idx('shin_' + k), iF = lib.idx('foot_' + k);
      const r = { iT, iS, iF, t: lib.restPos[iT]?.clone(), s: lib.restPos[iS]?.clone(), f: lib.restPos[iF]?.clone(),
        rest: new THREE.Vector3() };
      if (iT < 0 || iS < 0 || iF < 0) return;
      r.rest.copy(r.t).add(r.s).add(r.f);
      this.rigLeg[k] = r;
      const thigh = sides[k][0];
      const shin = thigh ? this.targets[iS] : null;
      const foot = thigh ? this.targets[iF] : null;
      if (!thigh || !shin || !foot) return;
      const hip = thigh.position.clone();
      set[k] = { hip, t0: shin.position.clone(), s0: foot.position.clone(),
        ankle: hip.clone().add(shin.position).add(foot.position) };
    }
    // Earth Basic legs are the rig itself (s = 1, same pivots): no IK needed there, but it costs little and stays exact
    this.legSet = set;
  }

  /**
   * Weapon type of each Crew side ('rapid' | 'projectile' | 'missile' | 'melee' | 'laser' | null) and the arm SET the
   * model draws there (src/view/assets/armSet.js armSetOf). Mount / melee family from rules.anim.rig.<set>.arm, else by
   * the type (ANIM_RIG.mountOfType / defaultMelee). Event time; the same types and sets again do nothing.
   */
  setWeapons(typeL, typeR, setL = null, setR = null) {
    this.#setWeapon('armL', typeL ?? null, setL ?? null);
    this.#setWeapon('armR', typeR ?? null, setR ?? null);
  }

  #setWeapon(side, type, set) {
    const arm = this.arms[side];
    if (arm.type === type && arm.set === set && arm.attack) return;
    const lib = this.lib;
    const k = R.sideOfArm[side];
    arm.type = type; arm.set = set;
    arm.variants = []; arm.variant = 0; arm.fadeFrom = -1; arm.prevVariantIn = -1;
    arm.mount = null; arm.mountName = null; arm.family = null; arm.recoil = null; arm.iMuzzle = -1;
    arm.laser = type === 'laser';
    const rig = lib.rigData(set, 'arm');
    if (type === 'melee') {
      arm.family = rig?.melee ?? R.defaultMelee;
      if (arm.family === 'shield' && this.#shieldPrefix() !== R.shieldPrefix && R.melee[this.#shieldPrefix()]) arm.family = this.#shieldPrefix();
      for (const base of R.melee[arm.family] ?? []) {
        const prep = lib.prepare(`${base}_${k}`);
        if (prep) arm.variants.push({ prep, mark: marksOf(prep) });
      }
    } else if (type) {
      arm.mountName = rig?.mount ?? R.mountOfType[type] ?? null;
      arm.mount = lib.mount(arm.mountName);
      const hold = arm.mount?.holdClip ? lib.prepare(arm.mount.holdClip.replace(/_L$/, '_' + k)) : null;
      if (hold) arm.variants.push({ prep: hold, mark: marksOf(hold) });
      const cls = rig?.recoil ?? R.recoilOfMount[arm.mountName];
      arm.recoil = cls ? lib.prepare(`recoil_${cls}_${k}`) : null;
      arm.bPitch = (arm.mount?.holdPitch ?? 0) * DEG;
      arm.iMuzzle = arm.mount?.joint ? lib.idx(arm.mount.joint.replace(/_L$/, '_' + k)) : -1;   // muzzleWorld (no string per call)
    }
    arm.attack = { source: type === 'melee' ? `melee:${arm.family}` : `mount:${arm.mountName}`, set,
      clips: arm.variants.map((v) => v.mark.clip) };
  }

  /** Clip family of the shield arm of this mech's faction (Mars plate -> shieldMars) */
  #shieldPrefix() {
    return R.shieldOfFaction[this.info.faction] ?? R.shieldPrefix;
  }

  // ---------------------------------------------------------------- API of the old MechAnimator (views, dev pages)

  attackInfo(side) { return this.arms[side].attack; }
  mark(side) { const a = this.arms[side]; return a.variants[a.variant]?.mark ?? null; }
  variantCount(side) { return this.arms[side].variants.length; }
  setVariant(side, i) {
    const a = this.arms[side];
    if (a.variants.length) a.variant = ((i % a.variants.length) + a.variants.length) % a.variants.length;
  }
  variantIndex(side) { return this.arms[side].variant; }
  clipDuration(side) { const a = this.arms[side]; return a.variants[a.variant]?.prep.duration ?? 0; }
  pose(side) { return this.arms[side].pose; }

  /** Run (Shift: sim mech.sprinting) - the gait blends walk -> run_<gait> */
  setSprint(on) { this.sprint = on === true; }

  /** Drawn position (m) and legs yaw (rad) of this frame: turn on the spot + hover clip choice; call before update() */
  hoverMotion(x, z, legYaw) {
    this.mx = x; this.mz = z; this.myaw = legYaw;
    this.motionSet = true;
  }

  /** Shield clips of a Crew side (approved pose L3: <prefix>Raise/Hold/Lower_<rig side>); true when all three exist */
  setShieldClips(side) {
    const sh = this.shield[side];
    const pre = this.#shieldPrefix();
    const k = R.sideOfArm[side];
    sh.raise = this.lib.prepare(`${pre}Raise_${k}`);
    sh.hold = this.lib.prepare(`${pre}Hold_${k}`);
    sh.lower = this.lib.prepare(`${pre}Lower_${k}`);
    sh.on = !!(sh.raise && sh.hold && sh.lower);
    return sh.on;
  }

  hasShieldClips(side) { return this.shield[side].on; }

  /** Drawn raise of the side's shield (mech.shieldUp of its mount, 0 = down); before update() */
  setShield(side, up) { this.shield[side].u = up > 0 ? (up < 1 ? up : 1) : 0; }

  /**
   * [C86] Air clip of a running jetpack flight (name of the ability data, matched by phase key: takeoff / fly / land ->
   * jetpack_<phase>; null = none, eases out). loop = t in s, else t = share 0..1 of the clip.
   */
  setAir(name, t, loop) {
    const a = this.air;
    if (name !== a.srcName) {   // per frame while flying: the clip name is worked out only when the ability name changes
      a.srcName = name;
      a.name = name ? airClipOf(name) : null;
    }
    a.t = t; a.loop = loop === true;
  }

  /** A hit on the mech: additive hit_front (hover legs also stagger with hover_hit) */
  hit() {
    if (this.dead) return;
    if (this.hitPrep) this.hitT = 0;
    this.#hoverHit();
  }

  // ---------------------------------------------------------------- frame

  /**
   * One frame.
   * @param {number} dt        frame seconds
   * @param {number} speed     signed m/s of the legs (+ forward, - backward)
   * @param {number} aimPitch  rad, + = up (shoulder of a ranged arm, inside mounts.<m>.aimLimits)
   * @param {object} inL       createArmInput() of armL (null = hanging)
   * @param {object} inR       createArmInput() of armR
   */
  update(dt, speed, aimPitch, inL, inR) {
    if (this.disposed) return;
    const lib = this.lib;
    this.q.set(lib.restQ);
    this.p[0] = this.rigPelvisRest.x; this.p[1] = this.rigPelvisRest.y; this.p[2] = this.rigPelvisRest.z;
    this.#measureYaw(dt);
    this.#base(dt, speed);
    if (this.standOnly) {   // cockpit guards (AnimArms.layout): clip pose + the hold's aim offset at aim 0 (as drawn)
      this.#armLayers(0, inL, inR);
      this.#holdAim();
      this.#write();
      return;
    }
    this.#airLayer(dt);
    this.#armLayers(dt, inL, inR);
    this.#shieldLayers(dt);
    this.#aim(dt, aimPitch);
    // additive: hit, recoils
    if (this.hitT >= 0 && this.hitPrep) {
      this.#additive(this.hitPrep, this.hitT, 1);
      this.hitT += dt;
      if (this.hitT >= this.hitPrep.duration) this.hitT = -1;
    }
    for (let s = 0; s < 2; s++) this.#recoil(this.arms[SIDES[s]], s === 0 ? inL : inR);
    this.#write();
  }

  /**
   * Graphics / distance: fine leg IK (MechsView near mechs) or [C139] the cheap one (far / GRAPHICS.anim.legIk false) -
   * never none: plain rig rotations slide the feet of V2 legs with other proportions. AnimArms never needs legs.
   */
  setView(ik) { this.ikEnabled = ik !== false; }

  /**
   * Drawn muzzle of a Crew side (view only, e.g. the start of a drawn shot), world space from the last drawn frame's
   * matrices (the caller keeps the model's matrixWorld current). [C139] = a launch socket of the drawn arm model
   * (ANIM_RIG.muzzleSocket, name order); shotTick = the sim arm's firedTick: each new value takes the next socket (a
   * minigun pair / laser repeater alternates, the flash and the tracer of one shot use the same one). Without sockets the
   * estimate: mount joint + mounts.<m>.axisGltf x ANIM_RIG.muzzleReach. false = no ranged mount.
   */
  muzzleWorld(side, out, shotTick = -1) {
    const a = this.arms[side];
    const m = a.mount;
    if (!m) return false;
    const socks = this.muzzles[side];
    if (socks.length) {
      if (shotTick !== a.muzzleTick) { a.muzzleTick = shotTick; a.muzzleShot = (a.muzzleShot + 1) % socks.length; }
      out.setFromMatrixPosition(socks[a.muzzleShot % socks.length].matrixWorld);
      return true;
    }
    const i = a.iMuzzle;
    const node = i >= 0 ? this.targets[i] : null;
    const ax = m.axisGltf;
    if (!node || !ax) return false;
    const reach = R.muzzleReach[a.mountName] ?? 0;
    out.set(ax[0] * reach, ax[1] * reach, ax[2] * reach);
    node.localToWorld(out);
    return true;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.model.armL.rotation.x = 0;
    this.model.armR.rotation.x = 0;
    this.model.torsoLean.quaternion.identity();
    this.model.torsoBase.position.copy(this.baseRest);
    this.targets.length = 0;
    this.muzzles.armL.length = 0;   // [C139] the model's socket nodes are the model's (disposed with it)
    this.muzzles.armR.length = 0;
  }

  // ---------------------------------------------------------------- layers

  #measureYaw(dt) {
    if (!this.motionSet || !(dt > 0)) return;
    const yaw = this.myaw;
    if (this.yawReady) {
      let d = yaw - this.prevYaw;
      d -= Math.round(d / (2 * Math.PI)) * 2 * Math.PI;
      this.yawRate += (d / dt - this.yawRate) * Math.min(1, dt / R.yawSmooth);
    }
    this.prevYaw = yaw; this.yawReady = true;
  }

  /** Base layer: idle / turn / walk <-> run (gait), hover legs */
  #base(dt, speed) {
    _gw.fill(1); _gw[G_NONE] = 0;
    const P = this.prep;
    if (this.standOnly) { this.#sample(P.idle, 0, 1); return; }   // cockpit guards (AnimArms.layout): plain stand
    if (P.idle) { this.idleT = (this.idleT + dt) % P.idle.duration; this.#sample(P.idle, this.idleT, 1); }
    if (this.hover) { this.#hoverLegs(dt); return; }
    const v = Math.abs(speed);
    const moving = v > R.moveOn;
    this.wMove = ease(this.wMove, moving ? 1 : 0, dt, R.moveFade);
    this.wRun = ease(this.wRun, moving && this.sprint && P.run ? 1 : 0, dt, R.sprintFade);
    const g = this.gait;
    if (g && P.walk && this.wMove > 0) {
      const k = this.legScale * this.scale;   // rig units -> metres
      const stride = (g.strideWalk * (1 - this.wRun) + g.strideRun * this.wRun) * k;
      if (stride > 0 && moving) { this.phase += (speed * dt) / stride; this.phase -= Math.floor(this.phase); }
      this.#sample(P.walk, this.phase * P.walk.duration, this.wMove);
      if (P.run && this.wRun > 0) this.#sample(P.run, this.phase * P.run.duration, this.wMove * this.wRun);
    }
    // turn on the spot (standing, the legs yaw changing)
    const ar = Math.abs(this.yawRate);
    this.turning = !moving && ar > (this.turning ? R.turnOff : R.turnOn);
    this.wTurn = ease(this.wTurn, this.turning && P.turn ? 1 : 0, dt, R.moveFade);
    if (P.turn && this.wTurn > 0) {
      this.turnT = (this.turnT + dt) % P.turn.duration;
      this.#sample(P.turn, this.turnT, this.wTurn * (1 - this.wMove));
    }
  }

  /** [C86] jetpack takeOff / fly / land, whole body, eased in / out */
  #airLayer(dt) {
    const a = this.air;
    a.w = ease(a.w, a.name ? 1 : 0, dt, R.moveFade);
    if (a.name) a.cur = this.lib.prepare(a.name);
    if (!a.cur || a.w <= WEIGHT_EPS) { if (!a.name) a.cur = null; return; }
    const d = a.cur.duration;
    _gw.fill(a.w); _gw[G_NONE] = 0;
    this.#sample(a.cur, a.loop ? (d > 0 ? a.t % d : 0) : clamp(a.t, 0, 1) * d, 1);
  }

  /** Attack / aim layer of each arm (armPhase), melee variant = the sim's arm.meleeVariant (input.variant) */
  #armLayers(dt, inL, inR) {
    const attack = this.data.attack;
    const blend = attack.variantBlend > 0 ? attack.variantBlend : 0;
    for (let s = 0; s < 2; s++) {
      const side = SIDES[s];
      const arm = this.arms[side];
      const input = s === 0 ? inL : inR;
      const pose = arm.pose;
      if (arm.fadeFrom >= 0) { arm.fade += dt; if (!(arm.fade < blend)) arm.fadeFrom = -1; }
      // the simulation's variant: a new one starts with the wind-up (the arm rests in its ready pose) -> fade over
      const vin = input && input.variant >= 0 && arm.variants.length > 1 ? input.variant % arm.variants.length : -1;
      // (the sim switches at the start of a wind-up; resting phases need no fade: same guard pose at t = 0)
      if (vin >= 0 && vin !== arm.variant) {
        if (blend > 0 && !resting(pose.phase)) { arm.fadeFrom = arm.variant; arm.fade = 0; }
        arm.variant = vin;
      }
      const v = arm.variants[arm.variant];
      if (!v || !input || !this.attackEnabled) {
        pose.phase = ARM_PHASE.DOWN; pose.weight = 0; pose.mixB = 0; arm.fadeFrom = -1;
      } else {
        armPhase(input, v.mark, attack, pose, arm.laser);
        if (arm.fadeFrom >= 0) armPhase(input, arm.variants[arm.fadeFrom].mark, attack, arm.fadePose, arm.laser);
      }
      arm.interval = input?.interval ?? 0;
      if (v && this.scrub[side] >= 0) {
        pose.phase = ARM_PHASE.READY; pose.weight = 1; pose.timeA = this.scrub[side]; pose.mixB = 0; arm.fadeFrom = -1;
      }
    }
    // apply: own arm x weight, torso x armTorsoShare, the other arm only as far as it is free
    for (let s = 0; s < 2; s++) {
      const arm = this.arms[SIDES[s]];
      const w = arm.pose.weight * (1 - this.shield[SIDES[s]].w);
      if (!(w > 0)) continue;
      const other = this.arms[SIDES[1 - s]].pose.weight;
      _gw.fill(0);
      _gw[s === 0 ? G_ARM_L : G_ARM_R] = w;
      _gw[s === 0 ? G_ARM_R : G_ARM_L] = arm.family ? w * (1 - other) : 0;   // melee swings the other arm along
      _gw[G_TORSO] = this.leanEnabled ? w * R.armTorsoShare : 0;
      if (arm.fadeFrom >= 0) {
        const f = arm.fadePose;
        this.#sampleMix(arm.variants[arm.fadeFrom].prep, f.timeA, f.timeB, f.mixB, 1);
        this.#sampleMix(arm.variants[arm.variant].prep, arm.pose.timeA, arm.pose.timeB, arm.pose.mixB, smooth01(arm.fade / (this.data.attack.variantBlend || 1)));
      } else {
        this.#sampleMix(arm.variants[arm.variant].prep, arm.pose.timeA, arm.pose.timeB, arm.pose.mixB, 1);
      }
    }
  }

  /** [C108] Raise (u x length) / Hold (looped) / Lower ((1 - u) x length) of the shield arm and the torso */
  #shieldLayers(dt) {
    const fade = R.shieldFadeShare;
    for (let s = 0; s < 2; s++) {
      const sh = this.shield[SIDES[s]];
      if (!sh.on) { sh.w = 0; continue; }
      const u = sh.u;
      if (u > sh.prevU) sh.dir = 1; else if (u < sh.prevU) sh.dir = -1;
      sh.prevU = u;
      sh.w = u <= 0 ? 0 : fade > 0 && u < fade ? smooth01(u / fade) : 1;
      if (!(sh.w > 0)) { sh.holdT = 0; continue; }
      let prep, t;
      if (u >= 1) { prep = sh.hold; sh.holdT = (sh.holdT + dt) % prep.duration; t = sh.holdT; }
      else { sh.holdT = 0; prep = sh.dir > 0 ? sh.raise : sh.lower; t = (sh.dir > 0 ? u : 1 - u) * prep.duration; }
      const other = this.arms[SIDES[1 - s]].pose.weight;
      _gw.fill(0);
      _gw[s === 0 ? G_ARM_L : G_ARM_R] = sh.w;
      _gw[s === 0 ? G_ARM_R : G_ARM_L] = sh.w * (1 - other);
      _gw[G_TORSO] = sh.w;
      this.#sample(prep, t, 1);
    }
  }

  /** Aim pitch of the ranged arms (smoothed) on the shoulder, inside the mount's limits; barrel-axis feedback */
  #aim(dt, aimPitch) {
    const k = dt > 0 ? 1 - Math.exp(-dt / R.aimSmooth) : 0;
    for (let s = 0; s < 2; s++) {
      const side = SIDES[s];
      const arm = this.arms[side];
      const w = arm.pose.weight * (1 - this.shield[side].w);
      if (!arm.mount || this.scrub[side] >= 0) continue;
      arm.sPitch += ((Number.isFinite(aimPitch) ? aimPitch : 0) - arm.sPitch) * k;
      if (!(w > 0)) continue;
      const iS = this.idxArm[side].shoulder;
      arm.cmdPitch = arm.sPitch - arm.bPitch;
      aimShoulder(this.q, iS * 4, 0, arm.cmdPitch, arm.mount.aimLimits, R.sideOfArm[side], w);
      if (w >= FULL) this.#feedback(arm, side);
    }
  }

  /**
   * [C121 r3] standOnly (cockpit guards): the shoulder offset #aim gives a ranged hold at aim pitch 0 once its bias has
   * settled (cmdPitch = -mounts.<m>.holdPitch; e.g. aim_top is keyed 15 deg up and drawn level), so the guard samples
   * match the drawn arm. Deterministic: data only, no smoothed state; also on scrubbed samples.
   */
  #holdAim() {
    for (let s = 0; s < 2; s++) {
      const side = SIDES[s];
      const arm = this.arms[side];
      const w = arm.pose.weight * (1 - this.shield[side].w);
      if (!arm.mount || !(w > 0)) continue;
      const hp = (arm.mount.holdPitch ?? 0) * DEG;
      if (hp !== 0) aimShoulder(this.q, this.idxArm[side].shoulder * 4, 0, -hp, arm.mount.aimLimits, R.sideOfArm[side], w);
    }
  }

  /** Barrel axis of this pose (rig FK: pelvis x torso x shoulder x forearm [x hand]) vs the wanted pitch -> bias */
  #feedback(arm, side) {
    const m = arm.mount;
    const ax = m.axisGltf;
    if (!ax) return;
    const ia = this.idxArm[side];
    _q.fromArray(this.q, this.iPelvis * 4);
    _qT.fromArray(this.q, this.iTorso * 4); _q.multiply(_qT);
    _qT.fromArray(this.q, ia.shoulder * 4); _q.multiply(_qT);
    _qT.fromArray(this.q, ia.forearm * 4); _q.multiply(_qT);
    if (m.joint?.startsWith('hand')) { _qT.fromArray(this.q, ia.hand * 4); _q.multiply(_qT); }
    _v.set(ax[0], ax[1], ax[2]).applyQuaternion(_q);
    const axPitch = Math.asin(clamp(_v.y / (_v.length() || 1), -1, 1));
    const F = R.aimFeedback;
    const lim = m.aimLimits?.pitch;
    if (lim && (arm.cmdPitch < lim[0] * DEG || arm.cmdPitch > lim[1] * DEG)) return;   // clamped: would wind up
    const max = F.maxDeg * DEG;
    // the pose was made with cmdPitch: its own barrel bias = axPitch - cmdPitch; b follows it by gain (RTS #aimFeedback)
    arm.bPitch = clamp(arm.bPitch + (axPitch - arm.cmdPitch - arm.bPitch) * F.gain, -max, max);
  }

  /** Recoil of a ranged arm after a shot (rapid: looped while firing) */
  #recoil(arm, input) {
    const prep = arm.recoil;
    if (!prep || !input || arm.laser || !(arm.pose.weight > 0)) return;
    const since = input.sinceFire;
    if (!(since >= 0) || !Number.isFinite(since)) return;
    let t;
    if (prep.loop) {
      if (since > Math.max(arm.interval, prep.duration) * R.recoilRapidHold) return;
      t = since % prep.duration;
    } else {
      if (since >= prep.duration) return;
      t = since;
    }
    this.#additive(prep, t, arm.pose.weight);
  }

  // ---------------------------------------------------------------- sampling (no allocation)

  /** Blends a clip at `time` into the pose: per node slerp by weight x the node group's weight (_gw) */
  #sample(prep, time, weight) {
    if (!prep || !(weight > 0)) return;
    const q = this.q, tr = prep.tracks, groups = this.lib.groups;
    const t = clamp(time, 0, Math.max(0, prep.duration - TIME_EPS));
    for (let i = 0; i < tr.length; i++) {
      const k = tr[i];
      const w = weight * _gw[groups[k.idx]];
      if (!(w > 0)) continue;
      const v = k.interp.evaluate(t);
      if (k.pos) {
        const p = this.p;
        p[0] += (v[0] - p[0]) * w; p[1] += (v[1] - p[1]) * w; p[2] += (v[2] - p[2]) * w;
      } else THREE.Quaternion.slerpFlat(q, k.idx * 4, q, k.idx * 4, v, 0, w > 1 ? 1 : w);
    }
  }

  /** Two times of one clip mixed by mixB (armPhase timeA / timeB), then blended in by weight x _gw */
  #sampleMix(prep, tA, tB, mixB, weight) {
    if (!(mixB > 0)) { this.#sample(prep, tA, weight); return; }
    if (!prep || !(weight > 0)) return;
    const q = this.q, tr = prep.tracks, groups = this.lib.groups;
    const end = Math.max(0, prep.duration - TIME_EPS);
    const a = clamp(tA, 0, end), b = clamp(tB, 0, end);
    for (let i = 0; i < tr.length; i++) {
      const k = tr[i];
      const w = weight * _gw[groups[k.idx]];
      if (!(w > 0) || k.pos) continue;
      const va = k.interp.evaluate(a);
      _a[0] = va[0]; _a[1] = va[1]; _a[2] = va[2]; _a[3] = va[3];
      const vb = k.interp.evaluate(b);
      THREE.Quaternion.slerpFlat(_a, 0, _a, 0, vb, 0, mixB);
      THREE.Quaternion.slerpFlat(q, k.idx * 4, q, k.idx * 4, _a, 0, w > 1 ? 1 : w);
    }
  }

  /** Additive clip (rotation offsets from identity) x weight, legs untouched */
  #additive(prep, time, weight) {
    if (!prep || !(weight > 0)) return;
    const q = this.q, tr = prep.tracks, groups = this.lib.groups;
    const t = clamp(time, 0, Math.max(0, prep.duration - TIME_EPS));
    for (let i = 0; i < tr.length; i++) {
      const k = tr[i];
      if (k.pos || groups[k.idx] === G_LEGS || groups[k.idx] === G_NONE) continue;
      THREE.Quaternion.slerpFlat(_rot, 0, _id, 0, k.interp.evaluate(t), 0, weight);
      THREE.Quaternion.multiplyQuaternionsFlat(q, k.idx * 4, q, k.idx * 4, _rot, 0);
    }
  }

  // ---------------------------------------------------------------- write onto the MechModel

  #write() {
    const q = this.q, tg = this.targets, n = tg.length;
    for (let i = 0; i < n; i++) if (tg[i] && i !== this.iTorso) tg[i].quaternion.fromArray(q, i * 4);
    // pelvis offset x leg scale (rig units -> leg set file units; metres for torsoBase in the arena frame)
    const s = this.legScale;
    _off.set(this.p[0] - this.rigPelvisRest.x, this.p[1] - this.rigPelvisRest.y, this.p[2] - this.rigPelvisRest.z);
    if (this.pelvisNode) this.pelvisNode.position.copy(this.pelvisRest).addScaledVector(_off, s);
    _v.copy(_off).multiplyScalar(s * this.scale).applyQuaternion(FACING);
    this.model.torsoBase.position.copy(this.baseRest).add(_v);
    // torso turn = pelvis x torso (rig), said in the arena frame of torsoLean
    _q.fromArray(q, this.iPelvis * 4);
    _qT.fromArray(q, this.iTorso * 4);
    _q.multiply(_qT);
    if (R.torsoShare !== 1) _q.slerp(_qT.identity(), 1 - R.torsoShare);
    this.model.torsoLean.quaternion.copy(FACING).multiply(_q).multiply(FACING_INV);
    this.model.armL.rotation.x = 0;
    this.model.armR.rotation.x = 0;
    // [C139] the legs are always retargeted (rig rotations alone slide the feet of other leg proportions); setView(false)
    // = the cheap solve (fewer knee bisection steps, ANIM_RIG.legIk.coarseIterations)
    if (this.legSet?.L && !this.hover && this.air.w < FULL) this.#retarget(_off, this.ikEnabled ? IK_FINE : IK_COARSE);
  }

  /** Two-bone IK of both legs onto the rig's ankle path x leg scale (pelvis frame, leg set file units) */
  #retarget(off, iterations) {
    const q = this.q, set = this.legSet, s = this.legScale;
    _qP.fromArray(q, this.iPelvis * 4);
    for (let j = 0; j < LEG_SIDES.length; j++) {
      const side = LEG_SIDES[j];
      const r = this.rigLeg[side], L = set[side];
      if (!r || !L) continue;
      _qT.fromArray(q, r.iT * 4); _qS.fromArray(q, r.iS * 4); _qF.fromArray(q, r.iF * 4);
      _qFootRig.copy(_qP).multiply(_qT);
      _rigAnkle.copy(r.f).applyQuaternion(_qS).add(r.s);
      _rigAnkle.applyQuaternion(_qT).add(r.t).applyQuaternion(_qP).add(off);
      _qFootRig.multiply(_qS).multiply(_qF);
      ankleTarget(_ankle, L.ankle, _rigAnkle, r.rest, s, _qFootRig, null, null);
      _hip.copy(L.hip).applyQuaternion(_qP).addScaledVector(off, s);
      solveLeg(_qP, _hip, _ankle, L.t0, L.s0, _qFootRig, _qT, _qS, _qF, iterations);
      this.targets[r.iT]?.quaternion.copy(_qT);
      this.targets[r.iS]?.quaternion.copy(_qS);
      this.targets[r.iF]?.quaternion.copy(_qF);
    }
  }

  // ---------------------------------------------------------------- [C84] hover legs (hover_* of MechClips.glb)

  #initHover() {
    this.hover = this.info.hover && !!this.lib.prepare(HOVER_ANIM.clips.idle);
    this.dead = false;
    this.hoverState = HOVER_ANIM.clips.idle;
    this.hoverHold = 0;
    this.legHit = false;
    this.legCur = null; this.legCurT = 0; this.legCurLoop = true;
    this.legPrev = null; this.legPrevT = 0; this.legPrevLoop = true;
    this.legFadeT = 0; this.legFadeDur = 0;
    this.hReady = false; this.hPx = 0; this.hPz = 0; this.hYaw = 0;
    this.hVf = 0; this.hVr = 0; this.hW = 0;
    this.hMoving = false; this.hTurning = false; this.hSpinning = false;
    if (this.hover) this.#startLeg(this.lib.prepare(HOVER_ANIM.clips.idle), true, 0);
  }

  /** Seconds from setDead(true) until a hover mech has fallen (the wreck burst waits that long); 0 = no delay */
  get deathLandTime() {
    return this.hover ? HOVER_ANIM.deathLandFrame / HOVER_ANIM.fps : 0;
  }

  /** Dead / alive (each frame is fine: only a change acts). Hover: hover_death once / back to hover_idle */
  setDead(dead) {
    if (dead === this.dead) return;
    this.dead = dead;
    if (!this.hover) return;
    this.legHit = false;
    const C = HOVER_ANIM.clips;
    if (dead) { this.#startLeg(this.lib.prepare(C.death), false, HOVER_ANIM.deathFade); return; }
    this.hoverState = C.idle;
    this.hoverHold = 0;
    this.hReady = false;
    this.hVf = 0; this.hVr = 0; this.hW = 0;
    this.hMoving = false; this.hTurning = false; this.hSpinning = false;
    this.#startLeg(this.lib.prepare(C.idle), true, 0);
  }

  #hoverHit() {
    if (!this.hover || this.dead || this.legHit) return;
    const p = this.lib.prepare(HOVER_ANIM.clips.hit);
    if (!p) return;
    this.legHit = true;
    this.#startLeg(p, false, HOVER_ANIM.hitFade);
  }

  #startLeg(prep, loop, fade) {
    if (!prep) return;
    if (prep === this.legCur) { this.legCurLoop = loop; if (!loop) this.legCurT = 0; return; }
    if (fade > 0 && this.legCur) { this.legPrev = this.legCur; this.legPrevT = this.legCurT; this.legPrevLoop = this.legCurLoop; }
    else this.legPrev = null;
    if (this.legPrev === prep) this.legPrev = null;
    this.legCur = prep; this.legCurT = 0; this.legCurLoop = loop;
    this.legFadeT = 0; this.legFadeDur = fade;
  }

  /** Measures the drawn motion in the rig frame and picks the legs clip (RTS MechAnimator #updateHover, C84) */
  #pickHover(dt) {
    if (!this.motionSet || !(dt > 0)) return;
    const H = HOVER_ANIM;
    const yaw = this.myaw + MODEL_FACING_YAW;
    const x = this.mx, z = this.mz;
    if (!this.hReady) { this.hPx = x; this.hPz = z; this.hYaw = yaw; this.hReady = true; return; }
    const vx = (x - this.hPx) / dt, vz = (z - this.hPz) / dt;
    let dyaw = yaw - this.hYaw;
    this.hPx = x; this.hPz = z; this.hYaw = yaw;
    if (vx * vx + vz * vz > H.maxDrawnSpeed * H.maxDrawnSpeed) return;
    dyaw -= Math.round(dyaw / (2 * Math.PI)) * 2 * Math.PI;
    const k = 1 - Math.exp(-dt / H.velocitySmooth);
    const sn = Math.sin(yaw), c = Math.cos(yaw);
    this.hVf += (vx * sn + vz * c - this.hVf) * k;
    this.hVr += (vx * c - vz * sn - this.hVr) * k;
    this.hW += (dyaw / dt - this.hW) * k;
    const aw = Math.abs(this.hW);
    this.hMoving = Math.hypot(this.hVf, this.hVr) > (this.hMoving ? H.moveOff : H.moveOn);
    this.hTurning = aw > (this.hTurning ? H.turnOff : H.turnOn);
    this.hSpinning = aw > (this.hSpinning ? H.spinOff : H.spinOn);
    const C = H.clips;
    let want;
    if (this.hMoving) {
      if (Math.abs(this.hVr) > Math.abs(this.hVf) * H.strafeRatio) want = this.hVr > 0 ? C.strafe : C.strafeLeft;
      else if (this.hVf < 0) want = C.back;
      else if (this.hTurning) want = this.hW > 0 ? C.turn : C.turnLeft;
      else want = C.move;
    } else if (this.hSpinning) want = this.hW > 0 ? C.spin : C.spinLeft;
    else want = C.idle;
    this.hoverHold -= dt;
    if (want === this.hoverState || this.hoverHold > 0) return;
    this.hoverState = want;
    this.hoverHold = H.minHold;
    if (!this.legHit) this.#startLeg(this.lib.prepare(want) ?? this.lib.prepare(C.idle), true, H.fade);
  }

  /** Hover legs layer (legs group only): advances, ends hover_hit, cross-fades */
  #hoverLegs(dt) {
    if (!this.dead) this.#pickHover(dt);
    const cur = this.legCur;
    if (!cur) return;
    const d = cur.duration;
    this.legCurT += dt;
    if (this.legCurLoop) { if (d > 0) this.legCurT %= d; } else if (this.legCurT > d) this.legCurT = d;
    if (this.legPrev) {
      const dp = this.legPrev.duration;
      this.legPrevT += dt;
      if (this.legPrevLoop) { if (dp > 0) this.legPrevT %= dp; } else if (this.legPrevT > dp) this.legPrevT = dp;
    }
    this.legFadeT += dt;
    if (this.legHit && !this.dead && this.legCurT >= d) {
      this.legHit = false;
      const C = HOVER_ANIM.clips;
      this.#startLeg(this.lib.prepare(this.hoverState) ?? this.lib.prepare(C.idle), true, HOVER_ANIM.hitFade);
    }
    const k = this.legFadeDur > 0 ? smooth01(this.legFadeT / this.legFadeDur) : 1;
    _gw.fill(0); _gw[G_LEGS] = 1;
    if (this.legPrev && k < 1) this.#sample(this.legPrev, this.legPrevT, 1);
    else this.legPrev = null;
    this.#sample(this.legCur, this.legCurT, k);
  }
}
