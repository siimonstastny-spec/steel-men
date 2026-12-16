// STEEL MEN: Crew - simulation arm -> animation input (block C57). View side, plain JS (no three.js, no DOM, no clock):
// it only READS the arm of the simulation (arm.raise, arm.swingTimer, arm.firedTick, arm.beamOn, arm.weapon) - the same
// fields the network snapshot carries (src/net/protocol.js), so it works for bots, other players and the own mech (C58).
//
//   const tracker = new ArmTracker();
//   local sim / host:  tracker.observe(simArm, sim.tick);  tracker.fill(input, alpha, sim.dt);   // input = createArmInput()
//   network client, other mechs (state = interpolated snapshot sample, NetMirror.view):
//                      tracker.observe(arm, view.sampleTick);  tracker.fillAt(input, view.drawnTick, sim.dt);
//
// Time base: samples are observed at their tick; the drawn moment is a (fractional) tick between the previous sample and
// the current one. Values interpolate over the REAL gap between samples (1 tick locally, 2 on a 15 Hz snapshot, more after
// a lost packet; beyond ANIM_VIEW.maxInterpTicks it jumps). A shot / blow at tick f becomes visible when the drawn time
// reaches f: sinceFire = (drawnTick - f) x dt (negative = not yet). Locally drawnTick = tick - 1 + alpha, so a melee blow
// reaches the clip's `hit` exactly when the drawn state reaches the tick in which the simulation lands it.
import { ANIM_VIEW } from '../config/anim.js';

const lerp = (a, b, t) => a + (b - a) * t;
const clamp01 = (x) => (x > 0 ? (x < 1 ? x : 1) : 0);

export class ArmTracker {
  constructor() {
    this.reset();
  }

  /** Forget the history (new round, new mech) */
  reset() {
    this.tick = -1; this.tickPrev = -1;        // ticks of the current and the previous sample
    this.raisePrev = 0; this.raiseCur = 0;
    this.swingPrev = -1; this.swingCur = -1;   // wind-up progress 0..1 per sample, -1 = none
    this.fired = -1; this.prevFired = -1;      // last two firedTick values
    this.beamOn = false; this.beamOffTick = -1;
    this.alive = true;
    this.laser = false;
    this.melee = false;
    this.interval = 0;
    this.variant = -1;                          // [C121] arm.meleeVariant of the current sample
  }

  /**
   * Reads the arm once per sample (a second call with the same tick does nothing).
   * @param {object|null} arm  sim mech arm (null = no weapon on this side)
   * @param {number} tick      tick of the state the arm comes from (sim.tick; network client: the sample's snapshot tick)
   */
  observe(arm, tick) {
    if (tick === this.tick) return;
    if (tick < this.tick) this.reset();        // round restarted
    const w = arm?.weapon ?? null;
    this.alive = !!arm && arm.alive !== false && !!w;
    this.laser = w?.type === 'laser';
    this.melee = w?.type === 'melee';
    this.interval = w?.fireInterval ?? 0;
    // [C121] melee variant the simulation chose for the current / last blow (sim and snapshot field; -1 = none)
    this.variant = this.melee && arm && Number.isInteger(arm.meleeVariant) ? arm.meleeVariant : -1;
    // first sample or too long a gap: no interpolation (the previous sample counts as one tick ago)
    const jumped = this.tick < 0 || tick - this.tick > ANIM_VIEW.maxInterpTicks;
    this.tickPrev = jumped ? tick - 1 : this.tick;
    const raise = arm ? arm.raise ?? 0 : 0;
    this.raisePrev = jumped ? raise : this.raiseCur;
    this.raiseCur = raise;
    const windup = w?.windupSeconds ?? 0;
    const k = arm && arm.swingTimer >= 0 ? (windup > 0 ? 1 - arm.swingTimer / windup : 1) : -1;
    this.swingPrev = jumped ? k : this.swingCur;
    this.swingCur = k;
    const f = arm ? arm.firedTick ?? -1 : -1;
    if (f !== this.fired) {
      if (f > this.fired) { this.prevFired = this.fired; this.fired = f; }
      else { this.fired = f; this.prevFired = -1; }
    }
    const beam = !!arm && arm.beamOn === true;
    if (beam !== this.beamOn) {
      this.beamOn = beam;
      if (!beam) this.beamOffTick = tick;
    }
    this.tick = tick;
  }

  /**
   * Animation input for the drawn moment, local simulation (alpha between the previous and the current tick).
   * @param {object} input  createArmInput() (written)
   * @param {number} alpha  0..1 between the previous and the current tick
   * @param {number} dt     seconds per tick (sim.dt)
   */
  fill(input, alpha, dt) {
    return this.fillAt(input, this.tick - 1 + alpha, dt);
  }

  /**
   * Animation input for a drawn (fractional) tick, normally between the previous and the current sample; past the
   * current sample (extrapolation) values hold and the shot times run on.
   * @param {object} input      createArmInput() (written)
   * @param {number} drawnTick  tick of the drawn moment
   * @param {number} dt         seconds per tick
   */
  fillAt(input, drawnTick, dt) {
    const t = drawnTick;
    const span = this.tick - this.tickPrev;
    const u = span > 0 ? clamp01((t - this.tickPrev) / span) : 1;
    input.alive = this.alive;
    input.interval = this.interval;
    input.variant = this.variant;   // [C121] the animation plays family[variant % length] - the variant the sim hits with
    input.raise = u >= 1 ? this.raiseCur : lerp(this.raisePrev, this.raiseCur, u);   // exact at the sample (raise 1 = up)
    let since = this.fired >= 0 ? (t - this.fired) * dt : Infinity;
    let gap = this.prevFired >= 0 && this.fired >= 0 ? (this.fired - this.prevFired) * dt : Infinity;
    const pending = since < 0;           // fired after the drawn moment, not visible yet
    if (pending) {                       // until then the previous shot goes on
      since = this.prevFired >= 0 ? (t - this.prevFired) * dt : Infinity;
      gap = Infinity;
    }
    input.sinceFire = this.laser ? Infinity : since;
    // melee: every blow follows a wind-up that ended at `hit` - no cross-fade from the previous blow (it made the fist
    // jump back to `ready` in the tick of the second blow, QA C57)
    input.prevGap = this.melee ? Infinity : gap;
    input.swing = -1;
    if (this.melee) {
      if (this.swingCur >= 0) input.swing = u >= 1 ? this.swingCur : lerp(this.swingPrev < 0 ? 0 : this.swingPrev, this.swingCur, u);
      else if (pending && this.swingPrev >= 0) {
        // the blow lands at tick `fired` (between the samples): the wind-up reaches 1 exactly then
        const reach = this.fired - this.tickPrev;
        input.swing = lerp(this.swingPrev, 1, reach > 0 ? clamp01((t - this.tickPrev) / reach) : 1);
      }
    }
    // laser: the beam shows once the drawn raise is full (the sim turns it on in the tick the raise reaches 1; between the
    // samples the drawn raise is still 0.9x - keeping BEAM for those frames held a not-quite-raised arm, QA C57)
    input.beamOn = this.laser && this.beamOn && input.raise >= 1;
    input.sinceBeamOff = this.laser && !this.beamOn && this.beamOffTick >= 0
      ? Math.max(0, (t - this.beamOffTick) * dt) : Infinity;
    return input;
  }
}
