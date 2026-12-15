// Steel Men – animace chování robota (stání, chůze, zásah, útok, smrt) – SIT
// [AN1-F1] Display only: still stepped in the sim tick (moves to the render side in F7), but nothing in the simulation
// reads its pose, clips or return values (MechPart.muzzlePoint uses the rest pose, ArmWreck lands without its clip).
import * as THREE from 'three';
import { bindPart, retargetClip } from './AnimLibrary.js';
import { MECH, HOVER_ANIM } from '../config.js';
import { attackClipSetOf } from '../data/Stats.js';

const CLIPS = {
  idle: 'stand',                 // crew on board – stands ready
  powerDown: 'standcrewless',    // crew left – plays once, then holds the last frame (mech is inactive)
  walk: 'walk',
  death: 'death_collapse',
  attackFallback: 'attackidlestill',
  hit: { front: 'GetHit_front', back: 'GetHit_back', left: 'GetHit_left', right: 'GetHit_right' },
};
const AIR_FADE = 0.2; // s – cross-fade between jet flight phases

export class MechAnimator {
  constructor(mech, lib) {
    this.mech = mech;
    this.lib = lib;
    this.mixer = new THREE.AnimationMixer(mech);
    this.bindings = new Map();
    this.cache = new Map();     // jméno klipu -> retargetovaný klip
    this.current = null;        // právě hrající akce
    this.oneShot = null;        // jednorázová akce (zásah, útok)
    this.attackAction = null;   // the oneShot when it is an attack clip (hit reactions do not interrupt it)
    this.baseName = 'idle';
    this.dead = false;
    this.attackCounters = new Map(); // `${set}/${side}` -> next clip variant
    this.walkRate = 1;
    this.walkClip = CLIPS.walk; // [R2] move loop – legs may bring their own (stats anim.move; [A15] speed legs have none yet = walk)
    this.air = { name: null, loop: false, duration: 0 }; // [R2] jet flight clip that replaces the base loop
    this.crewed = false;
    this.poweredDown = true;    // power-down already finished -> crewless pose starts at its last frame
    this.mixer.addEventListener('finished', (e) => this.#onFinished(e));
    // [AB1-W4] hover legs: the legs layer (hover_* clips on part00–10) runs beside the upper-body layer above
    this.hover = false;         // legs with mobility.movementType 'hover'
    this.legAction = null;      // current legs action
    this.legOneShot = null;     // hover_hit while it plays
    this.hoverState = null;     // wanted legs clip name (kept while hover_hit plays, applied afterwards)
    this.hoverHold = 0;         // s left before the legs clip may change again
    this.hoverReady = false;    // position / yaw below are valid
    this.hPx = 0; this.hPz = 0; this.hYaw = 0;           // last drawn position and yaw
    this.hVf = 0; this.hVr = 0; this.hYawRate = 0;       // smoothed speed forward / right (units/s), yaw rate (rad/s, + = right)
    this.hMoving = false; this.hTurning = false; this.hSpinning = false; // threshold hysteresis
    this.deathFxTimer = 0;      // [AB1-W3] s until the burning / explosion of a falling hover mech starts (0 = none pending)
  }

  /**
   * [AB1-W3] The mech's death effect (Effects.unitDeath: burning, then the explosion) waits `delay` s – until hover_death
   * has landed. Visual only: called by ModularMech.destroy() instead of starting the effect at once.
   */
  scheduleDeathFx(delay) { this.deathFxTimer = delay; }

  /** [AB1-W4] Seconds from die() until a hover mech has fallen (burning and the explosion should start then); 0 = no delay */
  get deathLandTime() { return this.hover ? HOVER_ANIM.deathLandFrame / HOVER_ANIM.fps : 0; }

  /** Přestaví vazby po změně složení robota (utržení / montáž ruky) */
  rebuild() {
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.mech);
    this.cache.clear();
    this.current = null;
    this.oneShot = null;
    this.attackAction = null;
    this.bindings = new Map();
    for (const [slot, part] of Object.entries(this.mech.parts)) {
      bindPart(part.object, slot, this.lib, part.object.scale.x < 0, this.bindings);
    }
    // [AB1-W4] hover legs (kept when the legs are gone: a hulk without legs keeps its mode) – needs the hover clips
    const legs = this.mech.parts?.legs;
    if (legs) this.hover = this.mech.stats?.mobility?.movementType === 'hover' && this.lib.hoverClips.size > 0;
    this.legAction = null;
    this.legOneShot = null;
    this.hoverState = null;
    this.hoverHold = 0;
    this.hoverReady = false;
    if (this.dead) {
      if (this.hover) {
        this.#switchTo(this.#base(), 0);
        const d = this.#once(HOVER_ANIM.clips.death);
        if (d) { d.reset().play(); d.time = d.getClip().duration; this.legAction = d; }
        return;
      }
      const a = this.#once(CLIPS.death);
      a.reset().play();
      a.time = a.getClip().duration;
      this.current = a;
    } else {
      this.#switchTo(this.#base(), 0);
      if (this.hover) this.#applyLeg(this.hoverState = HOVER_ANIM.clips.idle, 0);
    }
  }

  setMoving(moving) {
    const name = moving ? 'walk' : 'idle';
    if (name === this.baseName) return;
    this.baseName = name;
    if (this.hover) return; // the upper body stands whatever the legs do; the legs follow the drawn motion (#updateHover)
    if (!this.oneShot && !this.dead && !this.air.name) this.#switchTo(this.#base(), 0.25);
  }

  /**
   * [R2] Clip of the move loop (null = the common walk). Unknown names fall back to the walk (warning once).
   * @param {string|null} name  e.g. 'run' (a clip of the animation library)
   */
  setWalkClip(name) {
    const clip = name && this.lib.clips.has(name) ? name : CLIPS.walk;
    if (name && clip !== name) console.warn(`[MechAnimator] Klip "${name}" neexistuje, používám chůzi`);
    if (clip === this.walkClip) return;
    this.walkClip = clip;
    if (!this.hover && this.baseName === 'walk' && !this.oneShot && !this.dead && !this.air.name) this.#switchTo(this.#base(), 0.25);
  }

  /**
   * [R2] Jet flight phase: plays `name` instead of the base loop (takeoff / flight / landing); null ends the flight.
   * A running one-shot (hit reaction) is dropped. Same name again = no-op.
   * @param {object} [opts] { loop, duration } – duration > 0 time-scales a non-looping clip to last that long
   */
  setAirClip(name, { loop = false, duration = 0 } = {}) {
    if (name === this.air.name) return;
    if (name && !this.lib.clips.has(name)) name = null;
    if (name === this.air.name) return;
    this.air.name = name;
    this.air.loop = loop;
    this.air.duration = duration;
    if (this.dead) return;
    this.oneShot = null;
    this.attackAction = null;
    this.#switchTo(this.#base(), AIR_FADE);
  }

  /** Reakce na zásah: 'front' | 'back' | 'left' | 'right' */
  hit(direction) {
    if (this.air.name) return; // [R2] no stagger in a jet flight
    // A running attack clip is never cut by a hit reaction: the shot is released on its own timer, so the mech would
    // fire from the idle pose once the short hit clip ended (Gatling "fires in the idle animation")
    if (this.oneShot && this.oneShot === this.attackAction) return;
    if (this.hover && !this.dead && !this.legOneShot) { // [AB1-W4] legs stagger with their own clip, the upper body with the usual one
      const a = this.#once(HOVER_ANIM.clips.hit);
      if (a) { this.legOneShot = a; this.#fadeLeg(a, HOVER_ANIM.hitFade); }
    }
    this.playOnce(CLIPS.hit[direction] ?? CLIPS.hit.front);
  }

  /**
   * Útok sadou dílu; vrací jméno přehraného klipu. [AN1-F1] Display only: the simulation never reads the returned
   * name (melee hit type = weapon data `hitType`), so the variant counter below is pure look.
   * @param {string} set               part set of the weapon, e.g. 'SniperLaser'
   * @param {'left'|'right'|null} side  arm holding the weapon – only clips swinging that arm (null = torso/legs)
   * @param {number} [duration]        seconds the attack should take – the clip is time-scaled to fit
   */
  attack(set, side = null, duration = null) {
    // Some sets borrow the clips of another set (their own ones do not fit the weapon model)
    let names = this.lib.clipsForSet(attackClipSetOf(set) ?? set, side);
    if (names.length === 0) names = [CLIPS.attackFallback];
    // Cycle through the variants of this weapon only, not through other weapons' clips
    const key = `${set}/${side}`;
    const n = this.attackCounters.get(key) ?? 0;
    this.attackCounters.set(key, n + 1);
    const name = names[n % names.length];
    if (!this.playOnce(name, 0.15, duration)) return null;
    this.attackAction = this.oneShot; // see hit()
    return name;
  }

  /**
   * Crewed = stand ready; crewless = play the power-down clip once and hold its last frame.
   * New mechs start already powered down.
   */
  setCrewed(crewed) {
    if (crewed === this.crewed) return;
    this.crewed = crewed;
    if (crewed) this.poweredDown = false; // next time the crew leaves, the power-down plays again
    if (this.baseName === 'idle' && !this.oneShot && !this.dead && !this.air.name) this.#switchTo(this.#base(), 0.4);
  }

  /** Walk animation speed relative to normal (1 = MECH.walkAnimScale) */
  setWalkRate(rate) {
    this.walkRate = rate;
    if (!this.hover && this.baseName === 'walk' && this.current && !this.oneShot && !this.dead && !this.air.name) {
      this.current.timeScale = MECH.walkAnimScale * rate;
    }
  }

  die() {
    this.dead = true;
    this.oneShot = null;
    this.attackAction = null;
    if (this.hover) { // [AB1-W4] legs fall with hover_death, the upper body just hangs on the pelvis in its standing pose
      this.legOneShot = null;
      this.#switchTo(this.#base(), 0.2);
      const d = this.#once(HOVER_ANIM.clips.death);
      if (d) this.#fadeLeg(d, HOVER_ANIM.deathFade);
      return;
    }
    this.#switchTo(this.#once(CLIPS.death), 0.2);
  }

  /** @param {number} [duration]  play the clip in this many seconds (null = natural length) */
  playOnce(name, fade = 0.15, duration = null) {
    if (this.dead) return false;
    const a = this.#once(name);
    if (!a) return false;
    this.oneShot = a;
    this.#switchTo(a, fade);
    if (duration > 0) a.timeScale = a.getClip().duration / duration; // #switchTo -> reset() keeps timeScale
    return true;
  }

  update(dt) {
    if (this.hover && !this.dead) this.#updateHover(dt);
    this.mixer.update(dt);
    if (this.deathFxTimer > 0 && (this.deathFxTimer -= dt) <= 0) { // [AB1-W3] the hover mech has landed
      this.deathFxTimer = 0;
      if (!this.mech.removed) this.mech.world?.effects.unitDeath(this.mech);
    }
  }

  // ---------- [AB1-W4] hover legs ----------

  /** Measures the drawn motion (speed along / across the facing, yaw rate) and picks the legs clip */
  #updateHover(dt) {
    const m = this.mech;
    const x = m.position.x;
    const z = m.position.z;
    const yaw = m.rotation.y;
    if (!this.hoverReady) { this.hPx = x; this.hPz = z; this.hYaw = yaw; this.hoverReady = true; return; }
    if (!(dt > 1e-5)) return; // paused: keep everything
    const H = HOVER_ANIM;
    const k = 1 - Math.exp(-dt / H.velocitySmooth);
    // facing = +Z rotated by yaw (forward), right = skeleton +X rotated by yaw; yaw increasing turns forward towards right
    const s = Math.sin(yaw);
    const c = Math.cos(yaw);
    const vx = (x - this.hPx) / dt;
    const vz = (z - this.hPz) / dt;
    if (vx * vx + vz * vz > H.maxDrawnSpeed * H.maxDrawnSpeed) { this.hPx = x; this.hPz = z; this.hYaw = yaw; return; } // position jump (jet, rift hop, leaving a bay): not motion
    let dyaw = yaw - this.hYaw;
    dyaw -= Math.round(dyaw / (2 * Math.PI)) * 2 * Math.PI; // shortest angle
    this.hVf += (vx * s + vz * c - this.hVf) * k;
    this.hVr += (vx * c - vz * s - this.hVr) * k;
    this.hYawRate += (dyaw / dt - this.hYawRate) * k;
    this.hPx = x; this.hPz = z; this.hYaw = yaw;

    const speed = Math.hypot(this.hVf, this.hVr);
    const w = this.hYawRate;
    const aw = Math.abs(w);
    this.hMoving = speed > (this.hMoving ? H.moveOff : H.moveOn);
    this.hTurning = aw > (this.hTurning ? H.turnOff : H.turnOn);
    this.hSpinning = aw > (this.hSpinning ? H.spinOff : H.spinOn);
    const C = H.clips;
    let want;
    if (this.hMoving) {
      if (Math.abs(this.hVr) > Math.abs(this.hVf) * H.strafeRatio) want = this.hVr > 0 ? C.strafe : C.strafeLeft;
      else if (this.hVf < 0) want = C.back;
      else if (this.hTurning) want = w > 0 ? C.turn : C.turnLeft;
      else want = C.move;
    } else if (this.hSpinning) {
      want = w > 0 ? C.spin : C.spinLeft;
    } else {
      want = C.idle;
    }

    this.hoverHold -= dt;
    if (want === this.hoverState || this.hoverHold > 0) return;
    this.hoverState = want;
    this.hoverHold = H.minHold;
    if (!this.legOneShot) this.#applyLeg(want, H.fade); // while hover_hit plays the choice waits (#onFinished)
  }

  /** Looping legs clip `name`, cross-faded in over `fade` s */
  #applyLeg(name, fade) {
    const a = this.#action(name);
    if (!a) return;
    a.setLoop(THREE.LoopRepeat, Infinity);
    a.clampWhenFinished = false;
    a.timeScale = 1;
    this.#fadeLeg(a, fade);
  }

  #fadeLeg(action, fade) {
    if (this.legAction === action) return;
    action.reset();
    action.setEffectiveWeight(1);
    action.play();
    if (this.legAction) {
      if (fade > 0) this.legAction.crossFadeTo(action, fade, false);
      else this.legAction.stop();
    }
    this.legAction = action;
  }

  // ---------- interní ----------

  #action(name) {
    // [AB1-W4] hover legs: hover_* clips drive the legs; every other clip loses its leg tracks so it cannot override them
    const legClip = this.lib.hoverClips.has(name);
    const upperOnly = this.hover && !legClip;
    const key = upperOnly ? `${name}|upper` : name;
    let clip = this.cache.get(key);
    if (!clip) {
      const src = legClip ? this.lib.hoverClips.get(name) : this.lib.clips.get(name);
      if (!src) { console.warn(`[MechAnimator] Klip "${name}" neexistuje`); return null; }
      clip = retargetClip(src, this.bindings, this.lib, upperOnly ? this.lib.legNodes : null);
      this.cache.set(key, clip);
    }
    return this.mixer.clipAction(clip);
  }

  #once(name) {
    const a = this.#action(name);
    if (!a) return null;
    a.setLoop(THREE.LoopOnce, 1);
    a.clampWhenFinished = true;
    a.timeScale = 1;
    return a;
  }

  #base() {
    if (this.air.name) return this.#airAction();
    if (this.baseName === 'idle' && !this.crewed) return this.#powerDownAction();
    const walking = this.baseName === 'walk' && !this.hover; // hover legs: the upper body keeps standing (legs layer moves)
    const a = this.#action(walking ? this.walkClip : CLIPS.idle);
    a.setLoop(THREE.LoopRepeat, Infinity);
    a.clampWhenFinished = false;
    a.timeScale = walking ? MECH.walkAnimScale * this.walkRate : 1;
    return a;
  }

  // [R2] current jet flight phase clip (see setAirClip)
  #airAction() {
    const air = this.air;
    const a = this.#action(air.name);
    if (!a) return null;
    a.setLoop(air.loop ? THREE.LoopRepeat : THREE.LoopOnce, air.loop ? Infinity : 1);
    a.clampWhenFinished = !air.loop;
    a.timeScale = !air.loop && air.duration > 0 ? a.getClip().duration / air.duration : 1;
    return a;
  }

  #powerDownAction() {
    const a = this.#action(CLIPS.powerDown);
    if (!a) return null;
    a.setLoop(THREE.LoopOnce, 1);
    a.clampWhenFinished = true;
    a.timeScale = 1;
    return a;
  }

  #switchTo(action, fade) {
    if (!action) return;
    action.reset();
    action.setEffectiveWeight(1);
    action.play();
    // Already powered down (spawned crewless, or after a hit reaction): jump to the final pose
    if (this.poweredDown && action.getClip().name === CLIPS.powerDown) action.time = action.getClip().duration;
    if (this.current && this.current !== action) {
      if (fade > 0) this.current.crossFadeTo(action, fade, false);
      else this.current.stop();
    }
    this.current = action;
  }

  #onFinished(e) {
    if (e.action === this.legOneShot) { // [AB1-W4] hover_hit ended: back to the legs clip the motion asks for
      this.legOneShot = null;
      if (!this.dead) this.#applyLeg(this.hoverState ?? HOVER_ANIM.clips.idle, HOVER_ANIM.hitFade);
      return;
    }
    if (e.action.getClip().name === CLIPS.powerDown) { this.poweredDown = true; return; }
    if (e.action !== this.oneShot) return;
    this.oneShot = null;
    this.attackAction = null;
    if (!this.dead) this.#switchTo(this.#base(), 0.25);
  }
}
