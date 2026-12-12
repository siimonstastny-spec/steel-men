// STEEL MEN: Crew - first person on foot (block C94, campaign K5): the camera at the pedestrian's eyes (sim.onFoot, read
// only), walk bob and the shake of near blasts, and the arena root's on-foot class that hides the cockpit HUD (the DOM HUD
// keeps only the mission objective, its arrow / distance, notices and subtitles; the glass HUD, arm readouts, crosshair
// and the touch weapon buttons go). ArenaView draws the world only meanwhile (no cockpit frame, arms, console, rear view).
// Comfort / graphics: bob and shake x settings.controls.walkBob (the camera motion setting, 0 = none); reduced effects
// (effect density below ON_FOOT_VIEW.fullShakeScale) shake along a smooth sine instead of random jitter. No allocation per
// frame. dispose() removes the style and the class.
//
//   const fv = new OnFootView({ sim, controls, root });   // root = the arena root (.smc-arena)
//   fv.setActive(true);                                    // on foot: the class on the root
//   fv.pose(camera, dt, alpha, look, frozen);              // per frame (look = OnFootControl: { yaw, pitch })
//   fv.reset();  fv.dispose();
import { ON_FOOT_VIEW } from '../config/onFoot.js';
import { effectScale } from '../core/Graphics.js';
import { groundAt } from '../sim/barriers.js';
import { clamp, DEG_TO_RAD } from '../sim/math.js';
import { Rng } from '../sim/Rng.js';

const css = (c) => `
.smc-arena.${c} .smc-hud > :not(.smc-mission):not(.smc-mission-sub):not(.smc-hint):not(.smc-safe-probe):not(style) { visibility: hidden !important; }
.smc-arena.${c} .smc-hud > .smc-spectate { visibility: hidden !important; }
`;

export class OnFootView {
  /**
   * @param {{ sim: object, controls: object, root?: HTMLElement|null, cfg?: object }} opts  controls = settings.controls (shared,
   *   changed in place by the arena); root = the arena root (null: no class / style - dev pages)
   */
  constructor({ sim, controls, root = null, cfg = ON_FOOT_VIEW }) {
    this.sim = sim;
    this.controls = controls;
    this.cfg = cfg;
    this.root = root;
    this.active = false;
    this.rng = new Rng(cfg.viewSeed);
    this.style = null;
    if (root) {
      this.style = document.createElement('style');
      this.style.textContent = css(cfg.rootClass);
      root.appendChild(this.style);
    }
    this.reset();
  }

  /** New round / the pedestrian appeared: no bob phase, no shake */
  reset() {
    this.bobPhase = 0;
    this.shakeTimer = 0;
    this.shakePower = 0;
    this.shakeTime = 0;
    this.lastJolt = -1;
    this.rng.seed(this.cfg.viewSeed);
  }

  /** On foot or not: the root's class (the HUD shows only the mission part while on) */
  setActive(on) {
    if (on === this.active) return;
    this.active = on;
    this.root?.classList.toggle(this.cfg.rootClass, on);
    if (on) this.reset();
  }

  /**
   * Poses `camera` at the pedestrian's eyes. alpha = the tick share (the pedestrian is drawn at the present: last tick's step
   * carried on, as the own mech); frozen = the simulation stopped (round over: drawn as it is).
   */
  pose(camera, dt, alpha, look, frozen) {
    const c = this.cfg;
    const f = this.sim.onFoot;
    const x = frozen ? f.x : f.x + (f.x - f.prevX) * alpha;
    const z = frozen ? f.z : f.z + (f.z - f.prevZ) * alpha;
    const y = groundAt(this.sim.world.arena, x, z) + c.eyeHeight;
    const comfort = clamp(this.controls?.walkBob ?? 1, 0, 1);
    // walk bob: a dip per step, a slight roll
    const speed = frozen ? 0 : f.speed;
    this.bobPhase += (speed * dt * Math.PI) / c.bobStepLength;
    if (this.bobPhase > Math.PI * 2) this.bobPhase -= Math.PI * 2;
    const amp = comfort * clamp(speed / c.bobSpeedRef, 0, 1);
    const bobY = -Math.abs(Math.sin(this.bobPhase)) * c.bobHeight * amp;
    const roll = Math.sin(this.bobPhase) * c.bobRollDeg * DEG_TO_RAD * amp;
    // a new blast (the simulation's jolt of that tick) starts the shake
    if (f.joltTick >= 0 && f.joltTick !== this.lastJolt) {
      this.lastJolt = f.joltTick;
      if (f.jolt >= this.shakePower * (this.shakeTimer / c.shakeSeconds)) { this.shakePower = f.jolt; this.shakeTimer = c.shakeSeconds; }
    }
    let sx = 0, sy = 0, sz = 0, kick = 0;
    if (this.shakeTimer > 0 && comfort > 0) {
      this.shakeTimer = Math.max(0, this.shakeTimer - dt);
      this.shakeTime += dt;
      const k = this.shakePower * comfort * (this.shakeTimer / c.shakeSeconds);
      const s = c.shakeMeters * k;
      if (effectScale() >= c.fullShakeScale) {
        sx = this.rng.range(-s, s); sy = this.rng.range(-s, s); sz = this.rng.range(-s, s);
        kick = this.rng.range(-1, 1) * c.shakePitchDeg * DEG_TO_RAD * k;
      } else {
        const w = Math.sin(this.shakeTime * c.shakeHz * Math.PI * 2);
        sy = w * s;
        kick = w * c.shakePitchDeg * DEG_TO_RAD * k;
      }
    }
    camera.position.set(x + sx, y + bobY + sy, z + sz);
    camera.rotation.set(look.pitch + kick, look.yaw, roll);
  }

  dispose() {
    this.root?.classList.remove(this.cfg.rootClass);
    this.style?.remove();
    this.style = null;
    this.root = null;
  }
}
