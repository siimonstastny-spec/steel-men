// Steel Men – [AN1-F7] mech animator on the MechRig (behind ANIM_V2.enabled; [OL1-W3] the only mech animator, the old
// MechAnimator is gone). DISPLAY ONLY: the simulation reads nothing from here (F1); ModularMech creates it when the rig has
// loaded ([OL1-W6] after the mech may already be in the world). API: hit / attack / setMoving / setCrewed / die … (called
// by ModularMech) + setAim / setShield / setLegSet / setRigScale / setView for the V2 visual.
// The animator owns one clone of MechRig (no meshes) under the mech; MechV2Visual reads its nodes by rig name
// (ANIM_V2.bones). Clips are sampled by hand into flat pose buffers (no AnimationMixer: layers per node), layers anim-v2 §4:
//   base (idle / gait walk↔run / power / death / jet / hover legs) → action (melee, full; legs masked while moving)
//   → torso (torso_* weapons) → arm L / R (aim hold, shield) + aim turn (AimSolver) → additive (hits, recoils)
//   → pelvis offset × leg scale s → leg retarget IK (LegRetarget, near + on screen only).
// No allocations in update(); dispose() removes the rig clone.
import * as THREE from 'three';
import { ANIM_V2, HOVER_ANIM, ARMS, PART_MOTION } from '../../config.js';
import { getStats, SLOT_KIND } from '../../data/Stats.js';
import { getBuildingQuality } from '../../core/Graphics.js';
import { collectNodes, sideClipName, clipMeta, hitTimeOf } from './RigLibrary.js';
import { solveLeg, ankleTarget } from './LegRetarget.js';
import { aimShoulder, twistTorso, pitchTorso } from './AimSolver.js';

const DEG = Math.PI / 180;
const MS_PER_S = 1000;
const C = ANIM_V2.clips;
const LEG_NODES = ['pelvis', 'thigh_L', 'shin_L', 'foot_L', 'thigh_R', 'shin_R', 'foot_R'];
const SIDES = ['L', 'R'];
const SLOT_OF_SIDE = { L: 'leftArm', R: 'rightArm' }; // [OL1-W3] rig side → game slot (inverse of ARMS.sides[slot].rig)
const SIDE_OF_ARM = { left: 'leftArm', right: 'rightArm' }; // attack(side) → game slot

/**
 * Animation data of a mounted part: part stats `rig` wins, else stats.json rules.anim.rig.<set>.<kind>
 * ({ mount, melee, recoil, gait, shieldClips }), [NM3-W1] else config PART_MOTION.rig (sets that stats.json does not list:
 * visual only there, a `melee` family in stats.json would also change the simulated hit types); null = none.
 */
export function rigDataOf(part, slot) {
  if (!part) return null;
  const kind = SLOT_KIND[slot];
  return part.stats?.rig ?? getStats()?.rules?.anim?.rig?.[part.set]?.[kind] ?? PART_MOTION.rig[part.set]?.[kind] ?? null;
}

/** Share of attackTime at which the simulation releases the blow of the part's weapon (weapon stats hitAt) */
function weaponHitAt(part) {
  const ws = part?.weapons;
  if (ws) for (let i = 0; i < ws.length; i++) if (ws[i].stats?.hitAt > 0) return ws[i].stats.hitAt;
  return 1;
}

// ---------------------------------------------------------------- shared clip preparation (one per clip for all mechs)
let NODE_NAMES = null;           // rig node names in a fixed order (index = pose slot)
let NODE_INDEX = null;           // name → index
const PREPARED = new Map();      // clip name → { name, duration, loop, tracks: [{ idx, pos, interp }] } | null

function initNodes(lib) {
  if (NODE_NAMES) return;
  NODE_NAMES = [];
  NODE_INDEX = new Map();
  for (const name of lib.nodes.keys()) { NODE_INDEX.set(name, NODE_NAMES.length); NODE_NAMES.push(name); }
}

function prepare(lib, name) {
  if (!name) return null;
  if (PREPARED.has(name)) return PREPARED.get(name);
  const clip = lib.clips.get(name);
  let prep = null;
  if (clip) {
    const meta = clipMeta(name);
    const tracks = [];
    for (const track of clip.tracks) {
      const dot = track.name.lastIndexOf('.');
      const idx = NODE_INDEX.get(track.name.slice(0, dot));
      const prop = track.name.slice(dot + 1);
      if (idx === undefined || (prop !== 'quaternion' && prop !== 'position')) continue;
      if (prop === 'position' && NODE_NAMES[idx] !== 'pelvis') continue;
      tracks.push({ idx, pos: prop === 'position', interp: track.createInterpolant() });
    }
    prep = { name, duration: meta?.duration ?? clip.duration, loop: meta?.loop ?? false, tracks };
  } else console.warn(`[MechAnimatorV2] clip "${name}" missing`);
  PREPARED.set(name, prep);
  return prep;
}

/** One layer: current clip + the one it fades from */
class Channel {
  constructor() { this.reset(); }
  reset() {
    this.prep = null; this.time = 0; this.rate = 1; this.loop = false;
    this.prev = null; this.prevTime = 0; this.prevRate = 1; this.prevLoop = false;
    this.fade = 1; this.fadeDur = 0;
    this.weight = 0; this.target = 0; this.weightDur = 0;
    this.hitAt = 0; this.hitRate = 1; // melee: rate before the hit, natural rate after it
    this.hold = false;                // non-looping clip clamps at its end (aim / shield hold, death, power down)
  }
  play(prep, fadeDur, rate = 1, loop = prep?.loop ?? false) {
    if (this.prep && fadeDur > 0) {
      this.prev = this.prep; this.prevTime = this.time; this.prevRate = this.rate; this.prevLoop = this.loop;
      this.fade = 0; this.fadeDur = fadeDur;
    } else { this.prev = null; this.fade = 1; }
    this.prep = prep; this.time = 0; this.rate = rate; this.loop = loop; this.hitAt = 0;
  }
  setWeight(target, dur) { this.target = target; this.weightDur = dur; if (!(dur > 0)) this.weight = target; }
  /** @returns {boolean} true when a non-looping clip just reached its end */
  advance(dt) {
    let ended = false;
    if (this.prep) {
      const rate = this.hitAt > 0 && this.time < this.hitAt ? this.hitRate : this.rate;
      this.time += dt * rate;
      const d = this.prep.duration;
      if (this.loop) { if (d > 0) this.time %= d; }
      else if (this.time >= d) { ended = this.time - dt * rate < d; this.time = d; }
    }
    if (this.prev) {
      this.prevTime += dt * this.prevRate;
      const d = this.prev.duration;
      if (this.prevLoop) { if (d > 0) this.prevTime %= d; } else if (this.prevTime > d) this.prevTime = d;
    }
    if (this.fade < 1) { this.fade = this.fadeDur > 0 ? Math.min(1, this.fade + dt / this.fadeDur) : 1; if (this.fade >= 1) this.prev = null; }
    if (this.weight !== this.target) {
      const step = this.weightDur > 0 ? dt / this.weightDur : 1;
      this.weight = this.weight < this.target ? Math.min(this.target, this.weight + step) : Math.max(this.target, this.weight - step);
    }
    return ended;
  }
}

const _rot = new Float32Array(4);
const _id = new Float32Array([0, 0, 0, 1]);
const _qP = new THREE.Quaternion();
const _qT = new THREE.Quaternion();
const _qS = new THREE.Quaternion();
const _qF = new THREE.Quaternion();
const _qFootRig = new THREE.Quaternion();
const _hip = new THREE.Vector3();
const _ankle = new THREE.Vector3();
const _rigAnkle = new THREE.Vector3();
const _off = new THREE.Vector3();
// [AN1-F7 aim] scratch of #aimAngles (shoulder, target aim point, barrel offset, result)
const _sh = new THREE.Vector3();
const _tgt = new THREE.Vector3();
const _mz = new THREE.Vector3();
const _dir = new THREE.Vector3();
const FULL_WEIGHT = 0.999; // arm aim layer faded in (feedback reads the barrel only then)
const clampAbs = (x, max) => (x > max ? max : x < -max ? -max : x);
const AXIS_X = new THREE.Vector3(1, 0, 0);
const AXIS_Y = new THREE.Vector3(0, 1, 0);
const _ang = { yaw: 0, pitch: 0 };
const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const clampUnit = (x) => (x > 1 ? 1 : x < -1 ? -1 : x);

export class MechAnimatorV2 {
  /**
   * @param {object} mech  ModularMech (Object3D): parts, stats, speed, position, rotation
   * @param {import('./RigLibrary.js').RigLibrary} lib  loaded rig library (loadRigLibrary)
   */
  constructor(mech, lib) {
    initNodes(lib);
    this.mech = mech;
    this.lib = lib;
    this.rig = lib.root.clone(true);
    this.rig.name = 'MechRigV2';
    mech.add(this.rig);
    const nodes = collectNodes(this.rig);
    const n = NODE_NAMES.length;
    this.nodes = new Array(n);
    for (let i = 0; i < n; i++) this.nodes[i] = nodes.get(NODE_NAMES[i]) ?? null;
    this.idx = (name) => NODE_INDEX.get(name) ?? -1;
    this.restQ = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) (this.nodes[i]?.quaternion ?? _qP.identity()).toArray(this.restQ, i * 4);
    this.q = new Float32Array(n * 4);
    this.p = new Float32Array(3);
    const pel = nodes.get('pelvis');
    this.pelvisRest = pel ? pel.position.clone() : new THREE.Vector3();
    this.iPelvis = this.idx('pelvis');
    this.iTorso = this.idx('torso');
    this.iShoulder = { L: this.idx('shoulder_L'), R: this.idx('shoulder_R') };
    this.legMask = new Uint8Array(n);
    for (const name of LEG_NODES) { const i = this.idx(name); if (i >= 0) this.legMask[i] = 1; }
    // rig leg rest offsets (rig units) for the rig ankle FK of the retarget
    this.rigLeg = {};
    for (const s of SIDES) {
      this.rigLeg[s] = {
        iT: this.idx('thigh_' + s), iS: this.idx('shin_' + s), iF: this.idx('foot_' + s),
        t: nodes.get('thigh_' + s)?.position.clone() ?? new THREE.Vector3(),
        s: nodes.get('shin_' + s)?.position.clone() ?? new THREE.Vector3(),
        f: nodes.get('foot_' + s)?.position.clone() ?? new THREE.Vector3(),
        rest: new THREE.Vector3(),
      };
      const r = this.rigLeg[s];
      r.rest.copy(r.t).add(r.s).add(r.f);
    }
    this.base = new Channel();
    this.run = new Channel();     // run clip blended over the walk of the base channel (same phase)
    this.action = new Channel();
    this.torso = new Channel();
    this.arm = { L: new Channel(), R: new Channel() };
    this.addHit = new Channel();
    this.recoil = { L: new Channel(), R: new Channel() };
    // sYaw / sPitch: smoothed wanted barrel angles of the side (#autoAim); bYaw / bPitch: measured barrel bias (axis −
    // command, #aimFeedback); setAim gets s − b
    this.aim = {
      L: { yaw: 0, pitch: 0, on: false, sYaw: 0, sPitch: 0, bYaw: 0, bPitch: 0 },
      R: { yaw: 0, pitch: 0, on: false, sYaw: 0, sPitch: 0, bYaw: 0, bPitch: 0 },
    };
    this.shield = { L: 0, R: 0 }; // 0 none, 1 raising / holding, -1 lowering
    this.shieldPrefix = C.shieldPrefix;
    this.mount = { L: null, R: null }; // anim.json mounts.<mount> of the arm (rebuild)
    this.legScale = 1;
    this.legSet = null;           // setLegSet()
    this.moving = false;
    this.baseMode = null;         // 'idle' | 'gait' | 'power' | 'death' | 'air' | 'hover'
    this.phase = 0;               // gait cycle 0..1
    this.runW = 0;
    this.dead = false;
    this.crewed = false;
    this.poweredDown = true;
    this.hover = false;
    this.air = null;
    this.walkRate = 1;
    this.attackCounters = new Map();
    // [AN1-ML] melee lean: current torso lean (rad, + = forward / down), melee clip running, torso x limits (rad)
    this.lean = 0;
    this.meleeActive = false;
    const torsoX = lib.data?.rig?.limits?.joints?.torso?.x;
    const ML = ANIM_V2.meleeLean;
    this.torsoXMin = (torsoX?.[0] ?? -ML.maxBackDeg) * DEG;
    this.torsoXMax = (torsoX?.[1] ?? ML.maxDownDeg) * DEG;
    this.deathFxTimer = 0;
    this.interval = 0; this.acc = 0; this.ik = true; // setView
    this.gameTime = 0; this.consumed = 0; this.lastClock = 0; this.posed = false; // renderStep
    this.disposed = false;
    this.rigPosed = false; // [AN1-F7 aim] rig matrixWorld valid (after the first renderStep): shoulders are read from it
    this.gait = null;
    this.rebuild();
  }

  // ---------------------------------------------------------------- old MechAnimator API

  scheduleDeathFx(delay) { this.deathFxTimer = delay; }
  get deathLandTime() { return this.hover ? HOVER_ANIM.deathLandFrame / HOVER_ANIM.fps : 0; }

  rebuild() {
    const legs = this.mech.parts?.legs;
    if (legs) this.hover = this.mech.stats?.mobility?.movementType === 'hover';
    // gait: legs stats anim.gait (or rules.anim.rig) → rules.anim.gaits (balance) over anim.json gaits (clip names)
    let gaitName = legs?.stats?.anim?.gait ?? rigDataOf(legs, 'legs')?.gait ?? ANIM_V2.defaultGait;
    const balance = getStats()?.rules?.anim?.gaits ?? {};
    const clips = this.lib.data.gaits ?? {};
    if (!clips[gaitName]) gaitName = ANIM_V2.defaultGait;
    this.gait = clips[gaitName] ? { ...clips[gaitName], ...(balance[gaitName] ?? {}) } : null;
    for (const s of SIDES) {
      const slot = SLOT_OF_SIDE[s];
      if (!this.mech.parts?.[slot]) { this.arm[s].reset(); this.recoil[s].reset(); this.aim[s].on = false; this.shield[s] = 0; }
      const mount = rigDataOf(this.mech.parts?.[slot], slot)?.mount;
      this.mount[s] = (mount && this.lib.data.mounts?.[mount]) || null;
      // [AN1-F7 aim] barrel bias start: the hold clip's own barrel pitch (anim.json mounts.holdPitch, deg up); measured later
      this.aim[s].bYaw = 0;
      this.aim[s].bPitch = (this.mount[s]?.holdPitch ?? 0) * DEG;
    }
    this.action.reset(); this.torso.reset(); this.addHit.reset();
    this.baseMode = null;
    if (this.dead) { this.#playDeath(0); this.base.time = this.base.prep?.duration ?? 0; return; }
    this.#pickBase(0);
  }

  setMoving(moving) {
    if (moving === this.moving) return;
    this.moving = moving;
    if (!this.dead && !this.air) this.#pickBase(ANIM_V2.fade);
  }

  /** Legs' own move loop – V2 takes the gait from stats anim.gait instead (kept for the API) */
  setWalkClip() {}

  setAirClip(name) {
    let clip = null;
    if (name) {
      const low = String(name).toLowerCase();
      for (const key of Object.keys(C.air.phases)) if (low.includes(key)) { clip = C.air.prefix + C.air.phases[key]; break; }
    }
    if (clip === this.air) return;
    this.air = clip;
    if (this.dead) return;
    this.action.reset();
    this.#pickBase(ANIM_V2.fade);
  }

  hit(direction) {
    if (this.dead || this.air) return;
    const prep = prepare(this.lib, C.hit[direction] ?? C.hit.front);
    if (!prep) return;
    this.addHit.play(prep, 0); this.addHit.setWeight(1, 0);
    if (this.hover) { const h = prepare(this.lib, HOVER_ANIM.clips.hit); if (h) { this.action.play(h, ANIM_V2.actionFade); this.action.setWeight(1, ANIM_V2.actionFade); } }
  }

  /**
   * Attack of a weapon part: melee (part stats rig.melee = clip bases) plays a full clip whose hit (end of strike) lands
   * at `duration`; a ranged arm weapon kicks a recoil (rig.recoil class); a torso weapon its torso_* clip (rig.torso).
   * [AN1-HT] `variant` = melee variant chosen by the simulation (ModularMech.#fireWeapon): plays family[variant % len]
   * (whose hit type the sim used); null = own counter. The torso fist still alternates arms by its own counter.
   * @returns {string|null} played clip name (display only)
   */
  attack(set, side = null, duration = null, variant = null) {
    if (this.dead) return null;
    let slot = side ? SIDE_OF_ARM[side] : null;
    if (!slot) { // torso / legs weapon: the part of that set
      const p = this.mech.parts;
      slot = p?.torso?.set === set ? 'torso' : p?.legs?.set === set ? 'legs' : 'torso';
    }
    const part = this.mech.parts?.[slot];
    const rigData = rigDataOf(part, slot);
    if (!rigData) return null;
    const key = `${set}/${side}`;
    const n = this.attackCounters.get(key) ?? 0;
    this.attackCounters.set(key, n + 1);
    // shield bash follows the shield clip family of this mech (Mars plate → shieldMars_bash), set by MechV2Shield
    const meleeKey = rigData.melee === 'shield' && ANIM_V2.melee[this.shieldPrefix] ? this.shieldPrefix : rigData.melee;
    const family = meleeKey ? ANIM_V2.melee[meleeKey] ?? PART_MOTION.melee[meleeKey] : null; // [NM3-W1]
    if (family?.length) {
      // melee from the torso (Basic fist): the arms take turns
      let armSlot = side ? slot : (n % 2 ? 'leftArm' : 'rightArm');
      if (!side && !this.mech.parts?.[armSlot]) armSlot = armSlot === 'leftArm' ? 'rightArm' : 'leftArm';
      const name = sideClipName(family[(variant ?? Math.floor(n / (side ? 1 : 2))) % family.length], armSlot);
      const prep = prepare(this.lib, name);
      if (!prep) return null;
      this.action.play(prep, ANIM_V2.actionFade, 1, false);
      this.action.setWeight(1, ANIM_V2.actionFade);
      this.meleeActive = true; // [AN1-ML] lean towards the target's height while it plays
      // the blow lands when the simulation releases it: attackTime × weapon hitAt (ModularMech.#fireWeapon)
      const hitClip = hitTimeOf(name);
      const hitSim = duration > 0 ? duration * weaponHitAt(part) : 0;
      if (hitClip > 0 && hitSim > 0) { this.action.hitAt = hitClip; this.action.hitRate = hitClip / hitSim; }
      return name;
    }
    const mount = rigData.mount;
    if (!mount) return null;
    if (side) {
      const cls = rigData.recoil ?? ANIM_V2.recoilOfMount[mount];
      if (!cls || cls === PART_MOTION.noRecoil) return null; // [NM3-W1] held beam: the arm stays still
      const s = ARMS.sides[slot]?.rig;
      const name = sideClipName(`recoil_${cls}`, slot);
      const prep = prepare(this.lib, name);
      if (!prep) return null;
      this.recoil[s].play(prep, 0); this.recoil[s].setWeight(1, 0);
      return name;
    }
    const name = ANIM_V2.bodyClipOfMount[mount];
    const prep = prepare(this.lib, name);
    if (!prep) return null;
    this.torso.play(prep, ANIM_V2.actionFade, duration > 0 && prep.duration > 0 ? prep.duration / duration : 1, false);
    this.torso.setWeight(1, ANIM_V2.actionFade);
    return name;
  }

  setCrewed(crewed) {
    if (crewed === this.crewed) return;
    this.crewed = crewed;
    if (crewed && this.baseMode !== 'power') this.poweredDown = false; // next time the crew leaves, the power-down plays
    if (!this.dead && !this.air) this.#pickBase(ANIM_V2.fade);
  }

  setWalkRate(rate) { this.walkRate = rate; }

  die() {
    if (this.dead) return;
    this.dead = true;
    this.meleeActive = false;
    this.action.reset(); this.torso.reset(); this.addHit.reset();
    for (const s of SIDES) { this.arm[s].setWeight(0, ANIM_V2.fade); this.recoil[s].reset(); this.aim[s].on = false; }
    this.#playDeath(ANIM_V2.fade);
  }

  playOnce(name, fade = ANIM_V2.actionFade, duration = null) {
    if (this.dead) return false;
    const prep = prepare(this.lib, name);
    if (!prep) return false;
    this.meleeActive = false; // a one-off clip replaced the melee clip
    this.action.play(prep, fade, duration > 0 && prep.duration > 0 ? prep.duration / duration : 1, false);
    this.action.setWeight(1, fade);
    return true;
  }

  // ---------------------------------------------------------------- V2 API (MechV2Visual / MechV2Shield / targeting)

  /** Aim of an arm slot: yaw / pitch (rad) relative to the unit's facing; on=false lowers the arm to the base pose */
  setAim(slot, on, yaw = 0, pitch = 0) {
    const s = ARMS.sides[slot]?.rig;
    const a = s && this.aim[s];
    if (!a || this.dead) return;
    a.yaw = yaw; a.pitch = pitch;
    if (on === a.on) return;
    a.on = on;
    if (this.shield[s]) return;
    const holdClip = this.mount[s]?.holdClip;
    const prep = on && holdClip ? prepare(this.lib, holdClip.replace(/_L$/, '_' + s)) : null;
    if (prep) { this.arm[s].play(prep, ANIM_V2.aimFade, 1, false); this.arm[s].setWeight(1, ANIM_V2.aimFade); }
    else this.arm[s].setWeight(0, ANIM_V2.aimFade);
  }

  /**
   * Shield of an arm slot up / down. prefix = clip family of the shield arm (part stats rig.shieldClips: 'shield' |
   * 'shieldMars' plate) → <prefix>Raise/Hold/Lower_<side>. Called each frame by MechV2Shield (V2 mode); cheap when unchanged.
   */
  setShield(slot, up, prefix = C.shieldPrefix) {
    const s = ARMS.sides[slot]?.rig;
    if (!s || this.dead) return;
    const want = up ? 1 : -1;
    if (this.shield[s] === want || (!up && !this.shield[s])) return;
    this.shield[s] = want;
    this.shieldPrefix = prefix;
    const prep = prepare(this.lib, `${prefix}${up ? 'Raise' : 'Lower'}_${s}`);
    if (!prep) return;
    this.arm[s].play(prep, ANIM_V2.aimFade, 1, false);
    this.arm[s].setWeight(1, ANIM_V2.aimFade);
  }

  /**
   * Leg set of the V2 visual (allocates: rebuild only). Positions in the legs' V2 file units, pelvis-local, side L (+X);
   * side R is mirrored. hipHeight → leg scale s (RigLibrary.legScaleOf). contacts / rigContacts = LegRetarget.footContacts.
   * @param {{s:number, hip:THREE.Vector3, knee:THREE.Vector3, ankle:THREE.Vector3, contacts?:object, rigContacts?:object}|null} set
   */
  setLegSet(set) {
    this.legScale = set?.s ?? 1;
    if (!set) { this.legSet = null; return; }
    const side = (sign) => {
      const m = (v) => new THREE.Vector3(v.x * sign, v.y, v.z);
      const hip = m(set.hip), knee = m(set.knee), ankle = m(set.ankle);
      return { hip, ankle, t0: knee.clone().sub(hip), s0: ankle.clone().sub(knee) };
    };
    this.legSet = { L: side(1), R: side(-1), contacts: set.contacts ?? null, rigContacts: set.rigContacts ?? null };
  }

  /** Scale of the rig clone = faction scale of the legs (data/mechV2Rig.json <f>.height / modelHeight) */
  setRigScale(k) { this.rig.scale.setScalar(k); }

  /**
   * [GRAPHICS] thinning: distance to the camera (game units) and whether the mech is on screen. Full rate + leg IK
   * within the LOD0 range of the graphics quality (Graphics.getBuildingQuality().full), thinner beyond / off screen.
   */
  setView(distance, onScreen) {
    const T = ANIM_V2.thin;
    const q = getBuildingQuality();
    const near = q?.full || T.nearDistance; // full 0 = quality not measured yet
    const far = T.farDistance[q?.level] ?? T.farDistance.medium;
    // off screen: MechV2Batcher does not pose the visual at all (no renderStep) – stronger than any interval
    this.interval = !onScreen || distance > far ? T.farInterval : 0;
    this.ik = onScreen && distance <= near;
  }

  /**
   * Simulation tick (ModularMech.update): only counts game time (pause / game speed follow it) and the death FX delay.
   * The pose itself is made on the render side (renderStep).
   */
  update(dt) {
    if (this.deathFxTimer > 0 && (this.deathFxTimer -= dt) <= 0) {
      this.deathFxTimer = 0;
      if (!this.mech.removed) this.mech.world?.effects.unitDeath(this.mech);
    }
    if (dt > 0) this.gameTime += dt;
  }

  /**
   * Render side, once per drawn frame before the V2 visual reads the rig (MechV2Visual.pose, scene.onBeforeRender):
   * advances by the real frame time, but never more than the game time the simulation has run (+ one tick of lead), so a
   * paused game stands still and the 30 Hz steps do not show; then refreshes the rig's matrixWorld.
   * @param {number} distance  to the camera (game units)  @param {boolean} onScreen
   */
  renderStep(distance, onScreen) {
    if (this.disposed) return;
    const now = performance.now() / MS_PER_S; // render side only (Graphics.getRenderClock depends on the building batcher)
    let real = this.lastClock > 0 ? now - this.lastClock : 0;
    this.lastClock = now;
    if (!(real > 0)) real = 0; else if (real > ANIM_V2.maxFrameDt) real = ANIM_V2.maxFrameDt;
    // not drawn for a while (off screen): skip the missed game time instead of replaying it, so a pause still stops it
    if (this.gameTime - this.consumed > ANIM_V2.maxFrameDt) this.consumed = this.gameTime - ANIM_V2.maxFrameDt;
    // real frame time, kept within ±renderLead of the simulated time: a pause stops it, a faster game speed (> 1×)
    // pulls it along, so gait phase (mech.speed) and melee hit timing stay in game time
    const avail = this.gameTime - this.consumed;
    let step = real;
    if (avail - step > ANIM_V2.renderLead) step = avail - ANIM_V2.renderLead;
    if (step > avail + ANIM_V2.renderLead) step = avail + ANIM_V2.renderLead;
    if (step < 0) step = 0;
    this.consumed += step;
    this.setView(distance, onScreen);
    this.acc += step;
    if (this.posed && this.acc < this.interval) return;
    const dt = this.acc;
    this.acc = 0;
    this.posed = true;
    this.#autoAim(dt);
    this.#advance(dt);
    this.#compose();
    this.#write();
    this.rig.updateMatrixWorld(true);
    this.rigPosed = true;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true; // renderStep does nothing from now on (a visual may still be drawn this frame)
    this.rig.removeFromParent();
    this.nodes.length = 0;
  }

  // ---------------------------------------------------------------- internals

  /**
   * Arms with a mount aim at the mech's current target (read only: faceTarget of the fire-at-will scan, else the target
   * of an attack order) – yaw relative to the facing (+ = towards the robot's left, +X), pitch from the height difference.
   */
  #autoAim(dt) {
    const t = this.#target();
    const on = !!t && this.crewed && !this.dead && !this.air;
    // smooth follow (sim positions / facing move in 30 Hz steps): exponential towards the wanted angles, per arm
    const k = dt > 0 ? 1 - Math.exp(-dt / ANIM_V2.aimSmooth) : 0;
    for (let i = 0; i < SIDES.length; i++) {
      const s = SIDES[i];
      if (!this.mount[s]) continue;
      const a = this.aim[s];
      if (on && a.on && !this.shield[s] && this.arm[s].weight >= FULL_WEIGHT) this.#aimFeedback(s, a);
      let yaw = 0, pitch = 0;
      if (on) { this.#aimAngles(s, t, a); yaw = _ang.yaw; pitch = _ang.pitch; }
      a.sYaw += wrapAngle(yaw - a.sYaw) * k;
      a.sPitch += (pitch - a.sPitch) * k;
      // command = wanted barrel angles − the barrel's own bias in the hold pose (clip not level, socket axis)
      this.setAim(SLOT_OF_SIDE[s], on, wrapAngle(a.sYaw - a.bYaw), a.sPitch - a.bPitch);
    }
  }

  /**
   * [AN1-F7 aim] One feedback step: barrel axis of the last drawn pose (V2 launch socket +Y, MechV2Visual.muzzleWorld) vs
   * the command that pose was made with (a.yaw / a.pitch) → bias b follows the difference by ANIM_V2.aimFeedback.gain,
   * within ±maxDeg. Pitch learns only while the command lies inside the mount's pitch limits (a clamped arm would wind
   * it up). Read only towards the mech / visual, no allocation.
   */
  #aimFeedback(s, a) {
    const m = this.mech;
    const part = m.parts?.[SLOT_OF_SIDE[s]];
    const vis = m.procModel;
    if (!part || !vis?.isMechV2 || !this.rigPosed || !vis.muzzleWorld?.(part, 0, _mz, _dir)) return;
    const F = ANIM_V2.aimFeedback;
    const max = F.maxDeg * DEG;
    const axYaw = wrapAngle(Math.atan2(_dir.x, _dir.z) - m.rotation.y);
    const axPitch = Math.asin(clampUnit(_dir.y));
    a.bYaw = clampAbs(a.bYaw + (wrapAngle(axYaw - a.yaw) - a.bYaw) * F.gain, max);
    const lim = this.mount[s]?.aimLimits?.pitch;
    if (!lim || (a.pitch >= lim[0] * DEG && a.pitch <= lim[1] * DEG)) {
      a.bPitch = clampAbs(a.bPitch + (axPitch - a.pitch - a.bPitch) * F.gain, max);
    }
  }

  /**
   * [AN1-F7 aim] Wanted yaw / pitch of arm side `s` (into _ang; yaw relative to the mech's facing, + = +X / up): from the
   * shoulder pivot (rig node of the last pose; before it the mech's aim height) to the target's aim point (position +
   * aimHeight). The barrel does not run through the pivot: its offset from the shoulder (V2 launch socket of the last drawn
   * pose, MechV2Visual.muzzleWorld, taken back into the frame of the last applied aim) is corrected so that the barrel
   * LINE passes through the target – φ = θ − asin(offset / distance). Read only, no allocation.
   */
  #aimAngles(s, t, a) {
    const m = this.mech;
    const iS = this.iShoulder[s];
    const sh = iS >= 0 ? this.nodes[iS] : null;
    if (sh && this.rigPosed) _sh.setFromMatrixPosition(sh.matrixWorld);
    else _sh.copy(m.position).setY(m.position.y + (m.aimHeight ?? 0));
    _tgt.copy(t.position).setY(t.position.y + (t.aimHeight ?? 0));
    const dx = _tgt.x - _sh.x, dy = _tgt.y - _sh.y, dz = _tgt.z - _sh.z;
    const dh = Math.hypot(dx, dz);
    const d = Math.hypot(dh, dy);
    let yaw = Math.atan2(dx, dz) - m.rotation.y;
    let pitch = Math.atan2(dy, dh);
    const part = m.parts?.[SLOT_OF_SIDE[s]];
    const vis = m.procModel;
    if (part && vis?.isMechV2 && this.rigPosed && vis.muzzleWorld?.(part, 0, _mz)) {
      // barrel offset in the aim frame of the last pose (+Z = barrel heading, +X lateral, +Y up across the barrel)
      _mz.sub(_sh).applyAxisAngle(AXIS_Y, -(m.rotation.y + a.sYaw)).applyAxisAngle(AXIS_X, a.sPitch);
      if (dh > 0) yaw -= Math.asin(clampUnit(_mz.x / dh));
      if (d > 0) pitch -= Math.asin(clampUnit(_mz.y / d));
    }
    _ang.yaw = wrapAngle(yaw);
    _ang.pitch = pitch;
  }

  /** The mech's current target (read only): faceTarget of the fire-at-will scan, else the target of an attack order */
  #target() {
    const m = this.mech;
    const t = m.faceTarget ?? (m.order?.type === 'attack' ? m.order.target : null);
    return t && !(t.destroyed || t.dead || t.removed || !t.position) ? t : null;
  }

  /**
   * [AN1-ML] Melee lean (visual only): while a melee clip plays, the wanted lean = angle from the own aimHeight to the
   * target's aimHeight over the edge distance × gain (low target → forward / down, aircraft above → back), clamped to
   * ANIM_V2.meleeLean; this.lean follows it with the blend time constant (back to 0 after the clip).
   */
  #updateLean(dt) {
    const ML = ANIM_V2.meleeLean;
    let want = 0;
    const t = this.meleeActive && !this.dead && !this.air ? this.#target() : null;
    if (t) {
      const m = this.mech;
      const dy = (t.position.y + (t.aimHeight ?? 0)) - (m.position.y + (m.aimHeight ?? 0));
      const dist = Math.max(ML.minDistance, Math.hypot(t.position.x - m.position.x, t.position.z - m.position.z) - (m.radius ?? 0));
      want = THREE.MathUtils.clamp(-Math.atan2(dy, dist) * ML.gain, -ML.maxBackDeg * DEG, ML.maxDownDeg * DEG);
    }
    const k = ML.blendTime > 0 ? Math.min(1, dt / ML.blendTime) : 1;
    this.lean += (want - this.lean) * k;
  }

  #pickBase(fade) {
    let mode, name = null, loop = true;
    if (this.dead) return;
    if (this.air) { mode = 'air'; name = this.air; loop = this.air.endsWith(C.air.phases.fly); }
    else if (this.hover) { mode = 'hover'; name = this.moving ? HOVER_ANIM.clips.move : HOVER_ANIM.clips.idle; }
    else if (!this.crewed) { mode = 'power'; name = C.powerDown; loop = false; }
    else if (this.moving) { mode = 'gait'; name = this.gait?.walkClip; }
    else if (this.baseMode === 'power') { mode = 'powerUp'; name = C.powerUp; loop = false; }
    else { mode = 'idle'; name = this.gait?.idleClip; }
    if (mode === this.baseMode && this.base.prep?.name === name) return;
    const prep = prepare(this.lib, name);
    const startAtEnd = mode === 'power' && this.poweredDown;
    this.baseMode = mode;
    this.base.play(prep, startAtEnd ? 0 : fade, 1, loop);
    if (startAtEnd && prep) this.base.time = prep.duration;
    if (mode === 'gait') {
      const run = prepare(this.lib, this.gait?.runClip);
      this.run.play(run, 0, 1, true);
    } else this.runW = 0;
  }

  #playDeath(fade) {
    const name = this.hover ? HOVER_ANIM.clips.death : C.deaths[(Number(this.mech.id) || 0) % C.deaths.length];
    this.baseMode = 'death';
    this.base.play(prepare(this.lib, name), fade, 1, false);
  }

  #advance(dt) {
    // gait: phase from the drawn speed, stride × leg scale × rig scale (game units per clip cycle)
    if (this.baseMode === 'gait' && this.gait && this.base.prep) {
      const k = this.rig.scale.x * this.legScale;
      const v = Math.abs(this.mech.speed ?? 0);
      const runFrom = this.gait.runFrom * k;
      const band = runFrom * ANIM_V2.runBlend;
      this.runW = this.run.prep ? THREE.MathUtils.clamp((v - runFrom + band) / (2 * band), 0, 1) : 0;
      const stride = (this.gait.strideWalk * (1 - this.runW) + this.gait.strideRun * this.runW) * k;
      if (stride > 0 && v > ANIM_V2.moveOn) this.phase = (this.phase + (v * dt) / stride) % 1;
      this.base.time = this.phase * this.base.prep.duration;
      if (this.run.prep) this.run.time = this.phase * this.run.prep.duration;
      this.base.advance(0); // fades only
      if (this.base.fade < 1) {
        this.base.fade = Math.min(1, this.base.fade + dt / (this.base.fadeDur || 1));
        if (this.base.fade >= 1) this.base.prev = null;
      }
    } else if (this.base.advance(dt)) {
      if (this.baseMode === 'power') this.poweredDown = true;
      else if (this.baseMode === 'powerUp') { this.poweredDown = false; this.baseMode = null; this.#pickBase(ANIM_V2.fade); }
    }
    if (this.action.advance(dt)) { this.action.setWeight(0, ANIM_V2.actionFade); this.meleeActive = false; }
    this.#updateLean(dt);
    if (this.torso.advance(dt)) this.torso.setWeight(0, ANIM_V2.actionFade);
    if (this.addHit.advance(dt)) this.addHit.setWeight(0, 0);
    for (let i = 0; i < SIDES.length; i++) {
      const s = SIDES[i];
      const arm = this.arm[s];
      if (arm.advance(dt) && this.shield[s]) {
        if (this.shield[s] > 0) { const h = prepare(this.lib, `${this.shieldPrefix}Hold_${s}`); if (h) arm.play(h, 0, 1, true); }
        else { this.shield[s] = 0; arm.setWeight(0, ANIM_V2.aimFade); }
      }
      if (this.recoil[s].advance(dt)) this.recoil[s].setWeight(0, 0);
    }
  }

  #sample(prep, time, weight, mask) {
    if (!prep || !(weight > 0)) return;
    const q = this.q, tr = prep.tracks;
    for (let i = 0; i < tr.length; i++) {
      const t = tr[i];
      if (mask && mask[t.idx]) continue;
      const v = t.interp.evaluate(time);
      if (t.pos) {
        const p = this.p;
        p[0] += (v[0] - p[0]) * weight; p[1] += (v[1] - p[1]) * weight; p[2] += (v[2] - p[2]) * weight;
      } else THREE.Quaternion.slerpFlat(q, t.idx * 4, q, t.idx * 4, v, 0, weight);
    }
  }

  #additive(prep, time, weight) {
    if (!prep || !(weight > 0)) return;
    const q = this.q, tr = prep.tracks;
    for (let i = 0; i < tr.length; i++) {
      const t = tr[i];
      if (t.pos) continue;
      THREE.Quaternion.slerpFlat(_rot, 0, _id, 0, t.interp.evaluate(time), 0, weight);
      THREE.Quaternion.multiplyQuaternionsFlat(q, t.idx * 4, q, t.idx * 4, _rot, 0);
    }
  }

  #channel(ch, weight, mask) {
    if (ch.prev) this.#sample(ch.prev, ch.prevTime, weight, mask);
    this.#sample(ch.prep, ch.time, weight * (ch.prev ? ch.fade : 1), mask);
  }

  #compose() {
    this.q.set(this.restQ);
    this.p[0] = this.pelvisRest.x; this.p[1] = this.pelvisRest.y; this.p[2] = this.pelvisRest.z;
    // base (+ run blended at the same phase)
    this.#channel(this.base, 1, null);
    if (this.baseMode === 'gait' && this.runW > 0) this.#sample(this.run.prep, this.run.time, this.runW, null);
    // full-body action (melee …): legs keep walking while moving
    this.#channel(this.action, this.action.weight, this.moving || this.hover ? this.legMask : null);
    // [AN1-ML] melee lean: torso pitch inside its joint limits; leaning down also lowers the pelvis (only with leg IK,
    // which bends the knees – without it the feet would sink)
    if (this.lean !== 0 && this.iTorso >= 0) {
      const l = pitchTorso(this.q, this.iTorso * 4, this.lean, this.torsoXMin, this.torsoXMax);
      const ML = ANIM_V2.meleeLean;
      if (l > 0 && this.ik && this.legSet && !this.hover && ML.maxDownDeg > 0) {
        this.p[1] -= this.pelvisRest.y * ML.crouchShare * (l / (ML.maxDownDeg * DEG));
      }
    }
    this.#channel(this.torso, this.torso.weight, this.moving || this.hover ? this.legMask : null); // legs_brace only standing
    let torsoYaw = 0;
    for (let i = 0; i < SIDES.length; i++) {
      const s = SIDES[i];
      const arm = this.arm[s];
      this.#channel(arm, arm.weight, null);
      const a = this.aim[s];
      const iS = this.iShoulder[s];
      if (a.on && !this.shield[s] && arm.weight > 0 && iS >= 0) {
        const limits = this.mount[s]?.aimLimits ?? null;
        torsoYaw += aimShoulder(this.q, iS * 4, a.yaw, a.pitch, limits, s, arm.weight);
      }
    }
    if (torsoYaw !== 0 && this.iTorso >= 0) twistTorso(this.q, this.iTorso * 4, torsoYaw, ANIM_V2.torsoTwistMaxDeg * DEG, 1);
    this.#additive(this.addHit.prep, this.addHit.time, this.addHit.weight);
    for (let i = 0; i < SIDES.length; i++) { const r = this.recoil[SIDES[i]]; this.#additive(r.prep, r.time, r.weight); }
  }

  #write() {
    const nodes = this.nodes, q = this.q, n = nodes.length;
    for (let i = 0; i < n; i++) if (nodes[i]) nodes[i].quaternion.fromArray(q, i * 4);
    // pelvis offset × leg scale (rig.md "Jak hra má klip číst")
    const s = this.legScale;
    _off.set(this.p[0] - this.pelvisRest.x, this.p[1] - this.pelvisRest.y, this.p[2] - this.pelvisRest.z);
    if (this.iPelvis >= 0) nodes[this.iPelvis].position.copy(this.pelvisRest).addScaledVector(_off, s);
    const feet = clipMeta(this.base.prep?.name)?.feet;
    if (this.legSet && this.ik && feet && feet !== 'none' && !this.hover && this.baseMode !== 'air') this.#retarget(_off);
  }

  /** Two-bone IK of both legs onto the rig's ankle path × s (pelvis-local frame of the leg set) */
  #retarget(off) {
    const q = this.q, set = this.legSet, s = this.legScale;
    _qP.fromArray(q, this.iPelvis * 4);
    for (let i = 0; i < SIDES.length; i++) {
      const side = SIDES[i];
      const r = this.rigLeg[side], L = set[side];
      if (r.iT < 0 || r.iS < 0 || r.iF < 0) continue;
      // rig ankle FK (rig units, raw pelvis offset) and rig foot rotation
      _qT.fromArray(q, r.iT * 4); _qS.fromArray(q, r.iS * 4); _qF.fromArray(q, r.iF * 4);
      _qFootRig.copy(_qP).multiply(_qT);
      _rigAnkle.copy(r.f).applyQuaternion(_qS).add(r.s);
      _rigAnkle.applyQuaternion(_qT).add(r.t).applyQuaternion(_qP).add(off);
      _qFootRig.multiply(_qS).multiply(_qF);
      ankleTarget(_ankle, L.ankle, _rigAnkle, r.rest, s, _qFootRig, set.rigContacts?.[side], set.contacts?.[side]);
      _hip.copy(L.hip).applyQuaternion(_qP).addScaledVector(off, s);
      solveLeg(_qP, _hip, _ankle, L.t0, L.s0, _qFootRig, _qT, _qS, _qF);
      this.nodes[r.iT].quaternion.copy(_qT);
      this.nodes[r.iS].quaternion.copy(_qS);
      this.nodes[r.iF].quaternion.copy(_qF);
    }
  }
}
