// Steel Men – [K5] STORM: dust / plasma storm that cuts the sight (docs/notes/k5-interfaces.md, k5-w1.md).
//   mechanics.storm / action mechanic { id: 'storm', period, warn, duration, sightMul: 0.4, sides: '*' }   (seconds)
// Phases clear → warning → storm → clear … (clear = period − warn − duration). In `storm` the sight of units of `sides`
// is × sightMul: fog of war (Auras.scenarioSightMul) and automatic target acquisition (UnitCombat / ModularMech, via
// sc.k5.sightMul(team)). Off → clear; on again → the cycle restarts with clear.
// UI: storm.intensity 0..1 (derived from the phase timing every tick; visual only, not hashed).
import * as cfg from '../../../config.js';
import { registerMechanic, Mechanic, PhaseCycle, hashNum, hashTeams, TICK_RATE } from './Mechanics.js';

const M = cfg.MECHANICS ?? {}; // config.js MECHANICS.storm*
const STORM_PERIOD = M.stormPeriod ?? 120;          // s, whole cycle
const STORM_WARN = M.stormWarn ?? 10;               // s, warning before the storm
const STORM_DURATION = M.stormDuration ?? 30;       // s, storm phase
const STORM_SIGHT_MUL = M.stormSightMul ?? 0.4;     // sight × during the storm
const STORM_WARN_INTENSITY = M.stormWarnIntensity ?? 0.35; // UI intensity reached at the end of the warning
const STORM_RAMP_SECONDS = M.stormRampSeconds ?? 3; // UI ramp in / out of the storm
const RAMP_TICKS = Math.max(1, Math.round(STORM_RAMP_SECONDS * TICK_RATE));

export const STORM_PHASES = Object.freeze(['clear', 'warning', 'storm']);
const WARNING = 1;
const STORM = 2;

export const STORM_SPEC = {
  phases: STORM_PHASES,
  params: {
    period: { type: 'seconds', def: STORM_PERIOD, min: 1 },
    warn: { type: 'seconds', def: STORM_WARN, min: 0 },
    duration: { type: 'seconds', def: STORM_DURATION, min: 1 },
    sightMul: { type: 'number', def: STORM_SIGHT_MUL, min: 0, max: 1 },
    sides: { type: 'sides', def: '*' },
  },
  check(p, error, path) {
    if (p.warn + p.duration > p.period) error(`${path}: warn + duration > period`);
  },
};

export class Storm extends Mechanic {
  constructor(sc, params) {
    super(sc, 'storm', params, STORM_PHASES);
    this.cycle = new PhaseCycle(STORM_PHASES.length);
    this.intensity = 0; // UI 0..1
    this.teams = null;
    this.#apply();
  }

  #apply() {
    const p = this.p;
    this.teams = this.k5.teamMask(p.sides);
    const c = this.cycle;
    c.setDuration(0, Math.max(0, p.period - p.warn - p.duration));
    c.setDuration(1, p.warn);
    c.setDuration(2, p.duration);
  }

  activate(tick) {
    this.cycle.reset(tick, 0);
    this.#enter();
    this.#intensity(tick);
  }

  deactivate() {
    this.phase = STORM_PHASES[0];
    this.intensity = 0;
  }

  applyParams(tick) {
    this.#apply();
    if (this.on) this.cycle.refresh();
  }

  #enter() {
    this.phase = STORM_PHASES[this.cycle.index];
    this.rev++;
  }

  update(tick) {
    if (this.cycle.advance(tick)) this.#enter();
    this.#intensity(tick);
  }

  #intensity(tick) {
    const c = this.cycle;
    const len = c.durations[c.index];
    const e = tick - c.start;
    if (c.index === WARNING) this.intensity = len > 0 ? STORM_WARN_INTENSITY * Math.min(1, e / len) : STORM_WARN_INTENSITY;
    else if (c.index === STORM) {
      const up = STORM_WARN_INTENSITY + (1 - STORM_WARN_INTENSITY) * Math.min(1, e / RAMP_TICKS);
      this.intensity = up * Math.min(1, Math.max(0, c.end - tick) / RAMP_TICKS);
    } else this.intensity = 0;
  }

  /** Sight multiplier of a team (Mechanics.sightMul combines every mechanic) */
  sightMulOf(team) { return this.cycle.index === STORM && this.teams[team] === 1 ? this.p.sightMul : 1; }

  secondsLeft() {
    const left = this.cycle.ticksLeft(this.sc.world.tick);
    return left < 0 ? null : left / TICK_RATE;
  }

  ui(out) { out.intensity = this.intensity; out.sightMul = this.p.sightMul; return out; }

  hashInto(mix) {
    super.hashInto(mix);
    this.cycle.hashInto(mix);
    hashNum(mix, this.p.sightMul);
    hashTeams(mix, this.teams);
  }
}

registerMechanic('storm', (sc, params) => new Storm(sc, params), STORM_SPEC);
