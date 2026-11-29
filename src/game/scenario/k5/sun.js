// Steel Men – [K5] SUN: the furnace of the day side (docs/notes/k5-interfaces.md, k5-w1.md).
//   mechanics.sun / action mechanic { id: 'sun', shade: 'm:u', mode: 'cycle' | 'constant', period, warn, burn, pulse,
//   damage, hitStructures: false, sides: '*' }   (seconds)
// Phases calm → warning → burn → calm … (cycle: calm = period − warn − burn; constant: always burn). In `burn`, every
// `pulse` s, `damage` energy (sc.damageUnit) to every live unit of `sides` outside the shade zones, in eid order.
// Off → phase calm; on again → the cycle restarts with calm. UI: sun.shadeZones (frozen zone rects of the shade).
import * as cfg from '../../../config.js';
import {
  registerMechanic, Mechanic, PhaseCycle, damageExposed, inMask, hashNum, hashTeams, DEFAULT_SHADE_REF, TICK_RATE,
} from './Mechanics.js';

const M = cfg.MECHANICS ?? {}; // config.js MECHANICS.sun*
const SUN_PERIOD = M.sunPeriod ?? 90;    // s, whole cycle
const SUN_WARN = M.sunWarn ?? 10;        // s, warning before the burn
const SUN_BURN = M.sunBurn ?? 20;        // s, burn phase
const SUN_PULSE = M.sunPulse ?? 1;       // s between damage pulses
const SUN_DAMAGE = M.sunDamage ?? 40;    // energy damage per pulse
const MIN_PULSE = 0.1;                   // s

export const SUN_PHASES = Object.freeze(['calm', 'warning', 'burn']);
const BURN = 2;
const MODES = ['cycle', 'constant'];

export const SUN_SPEC = {
  phases: SUN_PHASES,
  params: {
    shade: { type: 'refs', def: DEFAULT_SHADE_REF },
    mode: { type: 'enum', values: MODES, def: 'cycle' },
    period: { type: 'seconds', def: SUN_PERIOD, min: 1 },
    warn: { type: 'seconds', def: SUN_WARN, min: 0 },
    burn: { type: 'seconds', def: SUN_BURN, min: 0 },
    pulse: { type: 'seconds', def: SUN_PULSE, min: MIN_PULSE },
    damage: { type: 'number', def: SUN_DAMAGE, min: 0 },
    hitStructures: { type: 'bool', def: false },
    sides: { type: 'sides', def: '*' },
  },
  check(p, error, path) {
    if (p.mode === 'cycle' && p.warn + p.burn > p.period) error(`${path}: warn + burn > period`);
    if (p.mode === 'cycle' && p.burn <= 0) error(`${path}.burn: must be > 0 in cycle mode`);
  },
};

export class Sun extends Mechanic {
  constructor(sc, params) {
    super(sc, 'sun', params, SUN_PHASES);
    this.cycle = new PhaseCycle(SUN_PHASES.length);
    this.nextPulse = -1;
    this.zones = sc.zones;
    this.teams = null;
    this.mask = null;
    this.shadeZones = null; // UI: frozen array of zone rects { x0, z0, x1, z1, c0, r0, c1, r1 }
    this.#apply();
  }

  #apply() {
    const p = this.p;
    this.teams = this.k5.teamMask(p.sides);
    this.mask = this.k5.cellMask(p.shade);
    this.shadeZones = this.mask.rects;
    const c = this.cycle;
    c.setDuration(0, Math.max(0, p.period - p.warn - p.burn));
    c.setDuration(1, p.warn);
    c.setDuration(2, p.burn);
    c.constant = p.mode === 'constant' ? BURN : -1;
  }

  activate(tick) {
    this.cycle.reset(tick, 0);
    this.#enter(tick);
  }

  deactivate() {
    this.phase = SUN_PHASES[0];
    this.nextPulse = -1;
  }

  applyParams(tick, changed, prev) {
    this.#apply();
    if (!this.on) return;
    if (changed.mode !== undefined && changed.mode !== prev.mode) { this.activate(tick); return; }
    this.cycle.refresh();
    if (changed.pulse !== undefined && this.nextPulse >= 0) this.nextPulse = tick + this.p.pulse;
  }

  #enter(tick) {
    this.phase = SUN_PHASES[this.cycle.index];
    this.nextPulse = this.cycle.index === BURN ? tick + this.p.pulse : -1;
    this.rev++;
  }

  update(tick) {
    if (this.cycle.advance(tick)) this.#enter(tick);
    if (this.nextPulse >= 0 && tick >= this.nextPulse) {
      this.nextPulse = tick + this.p.pulse;
      damageExposed(this.sc, this, this.teams, this.p.hitStructures, this.p.damage);
    }
  }

  /** Outside every shade zone (damageExposed) */
  exposed(x, z) { return !inMask(this.mask, this.zones, x, z); }

  /** Is a world point in the shade? (UI / AI helpers) */
  inShade(x, z) { return inMask(this.mask, this.zones, x, z); }

  secondsLeft() {
    const left = this.cycle.ticksLeft(this.sc.world.tick);
    return left < 0 ? null : left / TICK_RATE;
  }

  ui(out) { out.mode = this.p.mode; return out; }

  hashInto(mix) {
    super.hashInto(mix);
    this.cycle.hashInto(mix);
    mix(this.nextPulse);
    const p = this.p;
    mix(p.pulse); hashNum(mix, p.damage); mix(p.hitStructures ? 1 : 0);
    hashTeams(mix, this.teams); mix(this.mask.code);
  }
}

registerMechanic('sun', (sc, params) => new Sun(sc, params), SUN_SPEC);
