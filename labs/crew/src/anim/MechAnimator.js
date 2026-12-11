// STEEL MEN: Crew - animation of one MechModel from the RTS clips (block C57). One AnimationMixer per mech; every action
// is paused and its time / weight are SET each frame from the state (no cross-fades owned by three.js), then
// mixer.update(0) applies them. Layers (weights add up to 1 per node):
//   legs   stand / walk / run (pelvis bob, legs, the torso base that follows the pelvis)
//   torso  stand / walk / run x locomotion.torsoWeight, minus what the attack clips lean the torso (weapon torsoLean)
//   armL / armR  stand / walk / run x (1 - raise) + the arm's attack clip x raise (armPhase: raise / wind-up / shot / beam)
// After the mixer the code adds the aim pitch to the raised arm groups (model.armL / armR rotation.x); the torso twist and
// the leg yaw stay with the caller (MechModel.setYaw). Created by AnimLibrary.createAnimator(model).
//
//   animator.setWeapons('rapid', 'melee', setL, setR);  // Crew weapon type per side (armL, armR), null = no weapon;
//                                                       // [C71] + the arm set the model draws (armSet.js armSetOf)
//   each frame: animator.update(dt, speed, aimPitch, inputL, inputR);   // inputs = createArmInput() (ArmTracker.fill)
//   animator.dispose();
// No allocation per frame (scratch objects of the module / fields of the instance).
import * as THREE from 'three';
import { armPhase, createArmPose, createLocomotion, locomotion, smooth01, ARM_PHASE } from './armPhase.js';

const LOCO = ['stand', 'walk', 'run'];
const SIDES = ['armL', 'armR'];
const TIME_EPS = 1e-4;          // action times stay below the clip end (a LoopRepeat action wraps exactly at the end)
const DEG = Math.PI / 180;
const _target = createLocomotion();

/** Arm phases in which the attack layer rests (ready pose, rising / lowering, hanging): a variant may switch then */
const resting = (p) => p === ARM_PHASE.READY || p === ARM_PHASE.RAISE || p === ARM_PHASE.DOWN;
const copyPose = (from, to) => {
  to.phase = from.phase; to.weight = from.weight; to.timeA = from.timeA; to.timeB = from.timeB; to.mixB = from.mixB;
};

/** Clip time into the clip's range */
const clipTime = (action, t) => {
  const d = action.getClip().duration;
  return t < 0 ? 0 : t > d - TIME_EPS ? Math.max(0, d - TIME_EPS) : t;
};

export class MechAnimator {
  /**
   * @param {import('./AnimLibrary.js').AnimLibrary} lib
   * @param {import('../view/assets/MechModel.js').MechModel} model
   */
  constructor(lib, model) {
    this.lib = lib;
    this.model = model;
    this.data = lib.data;
    if (!this.data.locomotion || !this.data.attack) throw new Error('data/animation.json: locomotion / attack missing');
    this.binding = lib.bindingFor(model);
    this.mixer = new THREE.AnimationMixer(model.root);
    this.roots = { legs: model.root, torso: model.root, armL: model.armL, armR: model.armR };
    // locomotion actions: loco[segment][i] (i = stand, walk, run)
    this.loco = {};
    for (const seg of ['legs', 'torso', 'armL', 'armR']) {
      this.loco[seg] = LOCO.map((k) => this.#action(this.data.locomotion[k], seg, 0));
    }
    this.locoW = new Float32Array([1, 0, 0]);   // eased stand / walk / run weights
    this.phase = 0;                              // normalised walk / run cycle 0..1 (both clips in step)
    // cycle length per clip (a missing or empty clip counts as 1 s: no division by zero -> NaN times)
    this.durations = LOCO.map((k, i) => { const d = this.loco.legs[i]?.getClip().duration; return d > 0 ? d : 1; });
    // attack per side: weapon entry, variant actions, pose
    this.arms = {};
    for (const side of SIDES) {
      // [C71] set = arm set the model draws; attack = AnimLibrary.attackFor result (clip source, sections; dev pages)
      // fadeFrom / fade / fadePose: [C71] the previous variant fading out after a switch (set variants have far apart ready
      // poses: a hammer behind the back / overhead) - its own pose for the same input, weight 1 -> 0 over attack.variantBlend
      this.arms[side] = { type: null, set: null, attack: null, variants: [], variant: 0, pose: createArmPose(),
        prevPhase: ARM_PHASE.DOWN, switchPending: false, lean: 0, fadeFrom: -1, fade: 0, fadePose: createArmPose() };
    }
    this.probe = createArmPose();   // scratch pose: would the next variant rest? (variant switch)
    this.attackEnabled = true;   // false = graphics: no attack layers (arms only follow walk / stand)
    this.leanEnabled = true;      // false = graphics: no torso lean from the attack clips
    this.scrub = { armL: -1, armR: -1 };   // dev page: >= 0 = show the side's clip at this time (weight 1), state ignored
    this.aimMax = (this.data.attack?.aimMaxDeg ?? 0) * DEG;
    this.disposed = false;
  }

  /** Paused action of a re-targeted clip on its segment root (null when the clip is missing) */
  #action(name, seg, copy) {
    const clip = this.binding.clip(name, seg, copy);
    if (!clip) return null;
    const a = this.mixer.clipAction(clip, this.roots[seg]);
    a.setLoop(THREE.LoopRepeat, Infinity);
    a.play();
    a.paused = true;
    a.setEffectiveWeight(0);
    return a;
  }

  /**
   * Weapon type of each Crew side ('rapid' | 'projectile' | 'missile' | 'melee' | 'laser' | null) and [C71] the set of the
   * arm the model draws on that side (src/view/assets/armSet.js armSetOf; 'Basic' / null / omitted = clips by the weapon
   * type as before C71). The clips come from AnimLibrary.attackFor (set clips like RTS, else the type table). Event time
   * (creates the actions on first use); the same types and sets again do nothing.
   */
  setWeapons(typeL, typeR, setL = null, setR = null) {
    this.#setWeapon('armL', typeL ?? null, setL ?? null);
    this.#setWeapon('armR', typeR ?? null, setR ?? null);
  }

  #setWeapon(side, type, set) {
    const arm = this.arms[side];
    if (arm.type === type && arm.set === set) return;
    for (const v of arm.variants) for (const a of [v.armA, v.armB, v.torsoA, v.torsoB]) a?.setEffectiveWeight(0);
    arm.type = type;
    arm.set = set;
    arm.attack = this.lib.attackFor(type, set, side);
    arm.variants = [];
    arm.variant = 0;
    arm.prevPhase = ARM_PHASE.DOWN;
    arm.switchPending = false;
    arm.fadeFrom = -1;
    const list = arm.attack.entries;
    for (const mark of list) {
      const armA = this.#action(mark.clip, side, 0);
      if (!armA) continue;
      arm.variants.push({ mark, armA, armB: this.#action(mark.clip, side, 1),
        torsoA: this.#action(mark.clip, 'torso', 0), torsoB: this.#action(mark.clip, 'torso', 1) });
    }
    arm.lean = arm.attack.torsoLean ?? 0;
  }

  /** [C71] Where the side's clips come from (dev pages): AnimLibrary.attackFor result { source, clipSet, sections, ... } */
  attackInfo(side) {
    return this.arms[side].attack;
  }

  /** Mark set of the side's current variant (dev pages) or null */
  mark(side) {
    const arm = this.arms[side];
    return arm.variants[arm.variant]?.mark ?? null;
  }

  /** Dev pages: number of clip variants of a side, pick one (the next attack moves on as usual), clip length */
  variantCount(side) { return this.arms[side].variants.length; }
  setVariant(side, i) {
    const arm = this.arms[side];
    if (arm.variants.length) arm.variant = ((i % arm.variants.length) + arm.variants.length) % arm.variants.length;
  }
  variantIndex(side) { return this.arms[side].variant; }
  clipDuration(side) {
    const arm = this.arms[side];
    return arm.variants[arm.variant]?.armA.getClip().duration ?? 0;
  }

  /** Pose of the side's attack layer after the last update (ARM_PHASE, weight, times) */
  pose(side) {
    return this.arms[side].pose;
  }

  /**
   * One frame.
   * @param {number} dt        frame seconds (advances the walk cycle)
   * @param {number} speed     signed m/s of the legs (+ forward, - backward)
   * @param {number} aimPitch  rad, + = up (added to the raised arms, clamped to attack.aimMaxDeg)
   * @param {object} inL       createArmInput() of armL (null = hanging)
   * @param {object} inR       createArmInput() of armR
   */
  update(dt, speed, aimPitch, inL, inR) {
    if (this.disposed) return;
    const loco = this.data.locomotion;
    // locomotion weights (eased) and the shared cycle
    locomotion(speed, this.binding.scale, loco, _target);
    const k = loco.blendSeconds > 0 ? Math.min(1, dt / loco.blendSeconds) : 1;
    const w = this.locoW;
    w[0] += (_target.stand - w[0]) * k;
    w[1] += (_target.walk - w[1]) * k;
    w[2] += (_target.run - w[2]) * k;
    const moveW = w[1] + w[2];
    if (moveW > 0) {
      const cycles = (w[1] * _target.walkRate / this.durations[1] + w[2] * _target.runRate / this.durations[2]) / moveW;
      this.phase += cycles * dt;
      this.phase -= Math.floor(this.phase);
    }
    // attack layers
    const attack = this.data.attack;
    const blend = attack.variantBlend > 0 ? attack.variantBlend : 0;
    let leanSum = 0;
    for (let s = 0; s < 2; s++) {
      const side = SIDES[s];
      const arm = this.arms[side];
      const input = s === 0 ? inL : inR;
      const pose = arm.pose;
      const v0 = arm.variants[arm.variant];
      if (arm.fadeFrom >= 0) { arm.fade += dt; if (!(arm.fade < blend)) arm.fadeFrom = -1; }   // [C71]
      if (!v0 || !input || !this.attackEnabled) {
        pose.phase = ARM_PHASE.DOWN; pose.weight = 0; pose.mixB = 0;
        arm.fadeFrom = -1;
      } else {
        const laser = arm.type === 'laser';
        armPhase(input, v0.mark, attack, pose, laser);
        // the next attack takes the next clip variant (RTS attackCounters). Switched only while the arm rests (ready /
        // raise / down) in BOTH variants: never at the start of a wind-up (different ready poses, review C57) and not at
        // the end of the old follow-through while the new variant (longer clip, same time since the blow) would still be
        // in its SHOT / RETURN (the fist jumped back mid-clip, QA C57 re-check). Requested when a follow-through ends,
        // kept pending until the new variant rests too; a new wind-up first drops the request (the next blow keeps the
        // variant, the following follow-through asks again).
        const was = arm.prevPhase;
        if (arm.variants.length > 1) {
          if ((was === ARM_PHASE.SHOT || was === ARM_PHASE.RETURN) && resting(pose.phase)) arm.switchPending = true;
          if (pose.phase === ARM_PHASE.WINDUP) arm.switchPending = false;
          if (arm.switchPending && resting(pose.phase)) {
            const next = (arm.variant + 1) % arm.variants.length;
            armPhase(input, arm.variants[next].mark, attack, this.probe, laser);
            if (resting(this.probe.phase)) {
              if (blend > 0) { arm.fadeFrom = arm.variant; arm.fade = 0; }   // [C71] the old ready pose fades out
              arm.variant = next;
              arm.switchPending = false;
              copyPose(this.probe, pose);
            }
          }
        }
        // [C71] pose of the fading variant for the same input (its own ready / raise times)
        if (arm.fadeFrom >= 0) armPhase(input, arm.variants[arm.fadeFrom].mark, attack, arm.fadePose, laser);
      }
      arm.prevPhase = pose.phase;
      if (v0 && this.scrub[side] >= 0) {
        pose.phase = ARM_PHASE.READY; pose.weight = 1; pose.timeA = this.scrub[side]; pose.mixB = 0;
        arm.fadeFrom = -1;
      }
      if (this.leanEnabled) leanSum += arm.lean * pose.weight;
    }
    // weights and times
    const torsoBase = loco.torsoWeight * Math.max(0, 1 - leanSum);
    for (let i = 0; i < 3; i++) {
      const t = i === 0 ? 0 : this.phase * this.durations[i];
      this.#set(this.loco.legs[i], w[i], t);
      this.#set(this.loco.torso[i], w[i] * torsoBase, t);
      this.#set(this.loco.armL[i], w[i] * (1 - this.arms.armL.pose.weight), t);
      this.#set(this.loco.armR[i], w[i] * (1 - this.arms.armR.pose.weight), t);
    }
    for (let s = 0; s < 2; s++) {
      const arm = this.arms[SIDES[s]];
      const pose = arm.pose;
      const lean = this.leanEnabled ? arm.lean * pose.weight : 0;
      // [C71] after a variant switch: the new variant k (0 -> 1), the old one (1 - k) in its own pose; the sum stays pose.weight
      const k = arm.fadeFrom >= 0 ? smooth01(arm.fade / blend) : 1;
      for (let j = 0; j < arm.variants.length; j++) {
        const v = arm.variants[j];
        if (j === arm.fadeFrom && pose.weight > 0) {
          const f = arm.fadePose;
          this.#set(v.armA, pose.weight * (1 - k) * (1 - f.mixB), f.timeA);
          this.#set(v.armB, pose.weight * (1 - k) * f.mixB, f.timeB);
          this.#set(v.torsoA, lean * (1 - k) * (1 - f.mixB), f.timeA);
          this.#set(v.torsoB, lean * (1 - k) * f.mixB, f.timeB);
          continue;
        }
        const on = j === arm.variant && pose.weight > 0;
        const wA = on ? pose.weight * (1 - pose.mixB) * k : 0;
        const wB = on ? pose.weight * pose.mixB * k : 0;
        this.#set(v.armA, wA, pose.timeA);
        this.#set(v.armB, wB, pose.timeB);
        this.#set(v.torsoA, on ? lean * (1 - pose.mixB) * k : 0, pose.timeA);
        this.#set(v.torsoB, on ? lean * pose.mixB * k : 0, pose.timeB);
      }
    }
    this.mixer.update(0);
    // aim: the clips aim level, the code tilts the raised arm group by the aim pitch
    const p = aimPitch > this.aimMax ? this.aimMax : aimPitch < -this.aimMax ? -this.aimMax : aimPitch;
    this.model.armL.rotation.x = p * this.arms.armL.pose.weight;
    this.model.armR.rotation.x = p * this.arms.armR.pose.weight;
  }

  #set(action, weight, time) {
    if (!action) return;
    action.setEffectiveWeight(weight);
    if (weight > 0) action.time = clipTime(action, time);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.mixer.stopAllAction();
    for (const root of new Set(Object.values(this.roots))) this.mixer.uncacheRoot(root);
    this.model.armL.rotation.x = 0;
    this.model.armR.rotation.x = 0;
  }
}
