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
//
// [C84] Hover legs (AnimLibrary.isHover(mechType): the legs part's movementType 'hover' + HoverClips.glb loaded): the legs
// segment plays hover_* clips instead of stand / walk / run, the torso and the arms stay in stand (no step sway) + the
// attack clips as before. The legs clip is picked from the DRAWN motion the caller passes each frame (hoverMotion(x, z,
// legYaw) before update) by the RTS rule (HOVER_ANIM, docs/notes/c84-hover-legs.md), cross-faded by hand like the rest
// (paused actions, own times / weights). hit() -> hover_hit on the legs (once), setDead(true) -> hover_death (once, holds
// the last frame), setDead(false) -> back to hover_idle. Other legs: hit / setDead change nothing, deathLandTime 0.
//   animator.hoverMotion(x, z, legYaw); animator.update(...);   animator.hit();   animator.setDead(!alive);
// [C86] Air layer: setAir(clipName | null, t, loop) before update - a jetpack flight plays the ability data's takeOff / fly
// / land clips on the torso segment (names from data, never in code), eased in / out like the locomotion.
// [C108 clips] Raised shield: setShieldClips(side, {raise, hold, lower}) once (data shield.clips.<side>), then each frame
// setShield(side, mech.shieldUp) before update - Raise / Hold (looped) / Lower on the side's arm segment (replacing its
// walk / attack share) and on the torso (x shield.clipTorsoShare); the free arm keeps walking / firing.
//   animator.setShieldClips('armL', names); animator.setShield('armL', up); animator.update(...);
import * as THREE from 'three';
import { MODEL_FACING_YAW, HOVER_ANIM } from '../config.js';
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
    // [C86] air layer (jetpack flight): clip name of the ability data (takeOff / fly / land), its time (s when looped, else
    // share 0..1 of the clip), eased weight; actions by clip name created on first use (null = missing in the skeleton)
    this.air = { name: null, t: 0, loop: false, w: 0, cur: null, acts: new Map() };
    // [C108 clips] raised shield per Crew side: Raise / Hold / Lower actions on the arm segment and on the torso (null = no
    // clips: MechsView poses the arm procedurally), drawn raise u (0..1, mech.shieldUp), its direction, hold loop time
    this.shield = {};
    for (const side of SIDES) {
      this.shield[side] = { on: false, arm: null, torso: null, u: 0, prevU: 0, dir: 1, holdT: 0, w: 0 };
    }
    this.#initHover();
  }

  // ---- [C108 clips] raised shield (RTS ShieldRaise / ShieldHold / ShieldLower, upper body only) --------------------

  /**
   * Shield clips of a Crew side ({ raise, hold, lower } clip names of data shield.clips.<side>, null = none). Event time
   * (creates the actions on the side's arm segment and the torso); returns true when all three play on the arm.
   */
  setShieldClips(side, names) {
    const sh = this.shield[side];
    for (const list of [sh.arm, sh.torso]) if (list) for (const a of list) a?.setEffectiveWeight(0);
    sh.on = false; sh.arm = null; sh.torso = null; sh.w = 0;
    if (!names) return false;
    const keys = ['raise', 'hold', 'lower'];
    const arm = keys.map((k) => (typeof names[k] === 'string' ? this.#action(names[k], side, 0) : null));
    if (arm.some((a) => !a)) { for (const a of arm) a?.setEffectiveWeight(0); return false; }
    sh.arm = arm;
    sh.torso = keys.map((k) => this.#action(names[k], 'torso', 0));
    sh.on = true;
    return true;
  }

  /** The side plays shield clips (setShieldClips succeeded) */
  hasShieldClips(side) {
    return this.shield[side].on;
  }

  /** Drawn raise of the side's shield this frame (mech.shieldUp of its mount, 0 = down); call before update() */
  setShield(side, up) {
    this.shield[side].u = up > 0 ? (up < 1 ? up : 1) : 0;
  }

  /**
   * Shield layer of a side for this update: which clip, its time and the layer weight (sh.w). The sim's raise ramp picks
   * the clip: rising -> Raise at u x its length, full -> Hold looped (own time), falling -> Lower at (1 - u) x its length.
   */
  #stepShield(side, dt) {
    const sh = this.shield[side];
    if (!sh.on) return;
    const D = this.data.shield;
    const fade = D?.clipFadeShare > 0 ? D.clipFadeShare : 0;
    const u = sh.u;
    if (u > sh.prevU) sh.dir = 1; else if (u < sh.prevU) sh.dir = -1;
    sh.prevU = u;
    sh.w = u <= 0 ? 0 : fade > 0 && u < fade ? smooth01(u / fade) : 1;
    let idx = -1;
    let t = 0;
    if (u >= 1) {
      const d = sh.arm[1].getClip().duration;
      sh.holdT += dt;
      if (d > 0) sh.holdT %= d;
      idx = 1; t = sh.holdT;
    } else if (u > 0) {
      sh.holdT = 0;
      idx = sh.dir > 0 ? 0 : 2;
      t = (sh.dir > 0 ? u : 1 - u) * sh.arm[idx].getClip().duration;
    } else {
      sh.holdT = 0;
    }
    const tw = sh.w * (Number.isFinite(D?.clipTorsoShare) ? D.clipTorsoShare : 1);
    for (let i = 0; i < 3; i++) {
      this.#set(sh.arm[i], i === idx ? sh.w : 0, t);
      this.#set(sh.torso[i], i === idx ? tw : 0, t);
    }
  }

  /**
   * [C86] Air clip of a running jetpack flight (MechsView, every frame; name = a clip of the ability data's `clips`, null =
   * none - the layer eases out over locomotion.blendSeconds). loop = t in seconds (the fly clip repeats), else t = share
   * 0..1 of the clip (take-off / landing over their part of the flight). Torso segment; the legs keep their layer.
   */
  setAir(name, t, loop) {
    const a = this.air;
    a.name = name || null; a.t = t; a.loop = loop === true;
  }

  /** [C86] Paused torso action of an air clip (created on its first use; null = not in the skeleton) */
  #airAction(name) {
    const acts = this.air.acts;
    if (!acts.has(name)) acts.set(name, this.#action(name, 'torso', 0));
    return acts.get(name);
  }

  /** [C86] Air layer weight / time for this frame (k = locomotion blend step); returns its weight */
  #stepAir(k) {
    const a = this.air;
    a.w += ((a.name ? 1 : 0) - a.w) * k;
    if (a.name) {
      const act = this.#airAction(a.name);
      if (act !== a.cur) { if (a.cur) a.cur.setEffectiveWeight(0); a.cur = act; }
    }
    if (!a.cur) return 0;
    if (!a.name && a.w < TIME_EPS) { a.cur.setEffectiveWeight(0); a.cur = null; a.w = 0; return 0; }
    const d = a.cur.getClip().duration;
    this.#set(a.cur, a.w, a.loop ? (d > 0 ? a.t % d : 0) : a.t * d);
    return a.w;
  }

  // ---- [C84] hover legs ------------------------------------------------------------------------------------------------

  /** Hover mode and its legs actions (construction only: allocates) */
  #initHover() {
    this.hover = false;
    this.dead = false;
    this.hoverActs = new Map();   // clip name -> paused action on the legs segment
    this.hoverState = null;       // legs clip the motion asks for (kept while hover_hit plays)
    this.hoverHold = 0;           // s before the legs clip may change again
    this.legHit = false;          // hover_hit is playing
    // legs layer: current clip (fading in) and the previous one (fading out), their own times
    this.legCur = null; this.legCurT = 0; this.legCurLoop = true;
    this.legPrev = null; this.legPrevT = 0; this.legPrevLoop = true;
    this.legFadeT = 0; this.legFadeDur = 0;
    // drawn motion (hoverMotion) and its smoothed measurement
    this.motionSet = false; this.mx = 0; this.mz = 0; this.myaw = 0;
    this.hReady = false; this.hPx = 0; this.hPz = 0; this.hYaw = 0;
    this.hVf = 0; this.hVr = 0; this.hW = 0;
    this.hMoving = false; this.hTurning = false; this.hSpinning = false;
    if (!this.lib.isHover?.(this.model.mechType)) return;
    for (const name of Object.values(HOVER_ANIM.clips)) {
      const a = this.#action(name, 'legs', 0);
      if (a) this.hoverActs.set(name, a);
    }
    if (!this.hoverActs.has(HOVER_ANIM.clips.idle)) {
      console.warn(`[anim] ${this.model.mechType?.id}: hover legs without ${HOVER_ANIM.clips.idle}: legs walk`);
      return;
    }
    this.hover = true;
    this.hoverState = HOVER_ANIM.clips.idle;
    this.#startLeg(this.hoverActs.get(HOVER_ANIM.clips.idle), true, 0);
  }

  /** [C84] Seconds from setDead(true) until a hover mech has fallen (the wreck burst waits that long); 0 = no delay */
  get deathLandTime() {
    return this.hover ? HOVER_ANIM.deathLandFrame / HOVER_ANIM.fps : 0;
  }

  /** [C84] Drawn position (m) and legs yaw (rad, Crew: 0 = -Z, + = left) of this frame; call before update() */
  hoverMotion(x, z, legYaw) {
    this.mx = x; this.mz = z; this.myaw = legYaw;
    this.motionSet = true;
  }

  /** [C84] A hit on the mech: hover legs stagger with hover_hit (not while it plays / dead); other legs: nothing */
  hit() {
    if (!this.hover || this.dead || this.legHit) return;
    const a = this.hoverActs.get(HOVER_ANIM.clips.hit);
    if (!a) return;
    this.legHit = true;
    this.#startLeg(a, false, HOVER_ANIM.hitFade);
  }

  /** [C84] Dead / alive (each frame is fine: only a change acts). Hover: hover_death once / back to hover_idle */
  setDead(dead) {
    if (dead === this.dead) return;
    this.dead = dead;
    if (!this.hover) return;
    this.legHit = false;
    const C = HOVER_ANIM.clips;
    if (dead) { this.#startLeg(this.hoverActs.get(C.death) ?? null, false, HOVER_ANIM.deathFade); return; }
    this.hoverState = C.idle;
    this.hoverHold = 0;
    this.hReady = false;   // a respawn moves the mech: no speed from the old place
    this.hVf = 0; this.hVr = 0; this.hW = 0;
    this.hMoving = false; this.hTurning = false; this.hSpinning = false;
    this.#startLeg(this.hoverActs.get(C.idle), true, 0);
  }

  /** Legs clip `action` from its start, cross-faded in over `fade` s (0 = at once); the clip before it fades out */
  #startLeg(action, loop, fade) {
    if (!action) return;
    if (action === this.legCur) { this.legCurLoop = loop; if (!loop) this.legCurT = 0; return; }
    const oldPrev = this.legPrev;
    if (fade > 0 && this.legCur) {
      this.legPrev = this.legCur; this.legPrevT = this.legCurT; this.legPrevLoop = this.legCurLoop;
    } else {
      this.legCur?.setEffectiveWeight(0);
      this.legPrev = null;
    }
    if (oldPrev && oldPrev !== this.legPrev && oldPrev !== action) oldPrev.setEffectiveWeight(0);
    if (this.legPrev === action) this.legPrev = null;
    this.legCur = action; this.legCurT = 0; this.legCurLoop = loop;
    this.legFadeT = 0; this.legFadeDur = fade;
  }

  /** Measures the drawn motion in the SKELETON frame and picks the legs clip (RTS MechAnimator #updateHover) */
  #pickHover(dt) {
    if (!this.motionSet || !(dt > 0)) return;
    const H = HOVER_ANIM;
    // skeleton frame: the model is turned by MODEL_FACING_YAW inside the root (yaw = legYaw); forward = skeleton +Z,
    // side = skeleton +X (= the Crew pilot's left), yaw rate + = forward towards +X (Crew yaw + = left)
    const yaw = this.myaw + MODEL_FACING_YAW;
    const x = this.mx;
    const z = this.mz;
    if (!this.hReady) { this.hPx = x; this.hPz = z; this.hYaw = yaw; this.hReady = true; return; }
    const vx = (x - this.hPx) / dt;
    const vz = (z - this.hPz) / dt;
    let dyaw = yaw - this.hYaw;
    this.hPx = x; this.hPz = z; this.hYaw = yaw;
    if (vx * vx + vz * vz > H.maxDrawnSpeed * H.maxDrawnSpeed) return;   // a position jump (respawn, lift), not motion
    dyaw -= Math.round(dyaw / (2 * Math.PI)) * 2 * Math.PI;   // shortest angle
    const k = 1 - Math.exp(-dt / H.velocitySmooth);
    const s = Math.sin(yaw);
    const c = Math.cos(yaw);
    this.hVf += (vx * s + vz * c - this.hVf) * k;
    this.hVr += (vx * c - vz * s - this.hVr) * k;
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
    } else if (this.hSpinning) {
      want = this.hW > 0 ? C.spin : C.spinLeft;
    } else {
      want = C.idle;
    }
    this.hoverHold -= dt;
    if (want === this.hoverState || this.hoverHold > 0) return;
    this.hoverState = want;
    this.hoverHold = H.minHold;
    if (!this.legHit) this.#startLeg(this.hoverActs.get(want) ?? this.hoverActs.get(C.idle), true, H.fade);
  }

  /** Advances the legs clips by dt, ends hover_hit, sets their weights / times */
  #stepLegs(dt) {
    const cur = this.legCur;
    if (!cur) return;
    const d = cur.getClip().duration;
    this.legCurT += dt;
    if (this.legCurLoop) { if (d > 0) this.legCurT %= d; } else if (this.legCurT > d) this.legCurT = d;
    if (this.legPrev) {
      const dp = this.legPrev.getClip().duration;
      this.legPrevT += dt;
      if (this.legPrevLoop) { if (dp > 0) this.legPrevT %= dp; } else if (this.legPrevT > dp) this.legPrevT = dp;
    }
    this.legFadeT += dt;
    // hover_hit over: back to the clip the motion asks for
    if (this.legHit && !this.dead && this.legCurT >= d) {
      this.legHit = false;
      const C = HOVER_ANIM.clips;
      this.#startLeg(this.hoverActs.get(this.hoverState) ?? this.hoverActs.get(C.idle), true, HOVER_ANIM.hitFade);
    }
    const k = this.legFadeDur > 0 ? smooth01(this.legFadeT / this.legFadeDur) : 1;
    this.#set(this.legCur, k, this.legCurT);
    if (this.legPrev) {
      if (k >= 1) { this.legPrev.setEffectiveWeight(0); this.legPrev = null; }
      else this.#set(this.legPrev, 1 - k, this.legPrevT);
    }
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
    // locomotion weights (eased) and the shared cycle; [C84] hover legs: the body stands (no step sway), the legs below
    locomotion(this.hover ? 0 : speed, this.binding.scale, loco, _target);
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
    // weights and times; [C86] the air layer (jetpack) takes its share of the torso
    const airW = this.#stepAir(k);
    // [C108 clips] shield layers: the shield arm's clip replaces its walk / attack share, its torso share the torso's
    this.#stepShield('armL', dt);
    this.#stepShield('armR', dt);
    const shL = this.shield.armL.w;
    const shR = this.shield.armR.w;
    const shTorso = Math.min(1, (shL + shR) * (Number.isFinite(this.data.shield?.clipTorsoShare) ? this.data.shield.clipTorsoShare : 1));
    const torsoBase = loco.torsoWeight * Math.max(0, 1 - leanSum) * (1 - airW) * (1 - shTorso);
    for (let i = 0; i < 3; i++) {
      const t = i === 0 ? 0 : this.phase * this.durations[i];
      this.#set(this.loco.legs[i], this.hover ? 0 : w[i], t);   // [C84] hover legs: the hover_* layer instead
      this.#set(this.loco.torso[i], w[i] * torsoBase, t);
      this.#set(this.loco.armL[i], w[i] * (1 - this.arms.armL.pose.weight) * (1 - shL), t);
      this.#set(this.loco.armR[i], w[i] * (1 - this.arms.armR.pose.weight) * (1 - shR), t);
    }
    for (let s = 0; s < 2; s++) {
      const arm = this.arms[SIDES[s]];
      const pose = arm.pose;
      const lean = this.leanEnabled ? arm.lean * pose.weight : 0;
      const keep = 1 - this.shield[SIDES[s]].w;   // [C108 clips] (the sim fires no raised shield arm: pose.weight ~0)
      // [C71] after a variant switch: the new variant k (0 -> 1), the old one (1 - k) in its own pose; the sum stays pose.weight
      const k = arm.fadeFrom >= 0 ? smooth01(arm.fade / blend) : 1;
      for (let j = 0; j < arm.variants.length; j++) {
        const v = arm.variants[j];
        if (j === arm.fadeFrom && pose.weight > 0) {
          const f = arm.fadePose;
          this.#set(v.armA, pose.weight * (1 - k) * (1 - f.mixB) * keep, f.timeA);
          this.#set(v.armB, pose.weight * (1 - k) * f.mixB * keep, f.timeB);
          this.#set(v.torsoA, lean * (1 - k) * (1 - f.mixB), f.timeA);
          this.#set(v.torsoB, lean * (1 - k) * f.mixB, f.timeB);
          continue;
        }
        const on = j === arm.variant && pose.weight > 0;
        const wA = on ? pose.weight * (1 - pose.mixB) * k * keep : 0;
        const wB = on ? pose.weight * pose.mixB * k * keep : 0;
        this.#set(v.armA, wA, pose.timeA);
        this.#set(v.armB, wB, pose.timeB);
        this.#set(v.torsoA, on ? lean * (1 - pose.mixB) * k : 0, pose.timeA);
        this.#set(v.torsoB, on ? lean * pose.mixB * k : 0, pose.timeB);
      }
    }
    if (this.hover) {   // [C84]
      if (!this.dead) this.#pickHover(dt);
      this.#stepLegs(dt);
    }
    this.mixer.update(0);
    // aim: the clips aim level, the code tilts the raised arm group by the aim pitch
    const p = aimPitch > this.aimMax ? this.aimMax : aimPitch < -this.aimMax ? -this.aimMax : aimPitch;
    this.model.armL.rotation.x = p * this.arms.armL.pose.weight * (1 - shL);
    this.model.armR.rotation.x = p * this.arms.armR.pose.weight * (1 - shR);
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
    this.hoverActs.clear();   // [C84] (the actions went with the roots)
    this.air.acts.clear(); this.air.cur = null;   // [C86]
    this.legCur = null; this.legPrev = null;
    for (const side of SIDES) { const sh = this.shield[side]; sh.on = false; sh.arm = null; sh.torso = null; }   // [C108 clips]
    this.model.armL.rotation.x = 0;
    this.model.armR.rotation.x = 0;
  }
}
