// Steel Men – [K5] FRONT: the terminator advances across the map band by band (docs/notes/k5-interfaces.md, k5-w1.md).
//   mechanics.front / action mechanic { id: 'front', from: 'west' | 'east' | 'north' | 'south', bands, bandSeconds,
//   startBand: 0, damage, pulse, block: false, shadeProtects: true, shade: 'm:u', hitStructures: false, sides: '*' }
//   action op 'set' also takes `band` (jump to that band index).
// The map is cut into `bands` equal strips perpendicular to the advance; every `bandSeconds` s one more strip burns
// (bandIndex = burnt strips, 0 = none). Behind the line every `pulse` s `damage` energy (sc.damageUnit) to every live
// unit of `sides` (shade zones protect when shadeProtects), in eid order. block = a burnt strip becomes impassable
// (GameMap.blockArea – permanent; units inside are pushed out by the NavGrid). Phases advancing → done (all strips burnt;
// the damage goes on). Off = paused (band and the time left to the next band are kept), on = continues.
// UI: front.line { axis: 'x' | 'z', dir: ±1, pos } (world, updated in place), front.bandIndex, front.bands.
import * as cfg from '../../../config.js';
import {
  registerMechanic, Mechanic, damageExposed, inMask, hashNum, hashTeams, DEFAULT_SHADE_REF, TICK_RATE,
} from './Mechanics.js';

const M = cfg.MECHANICS ?? {}; // config.js MECHANICS.front*
const FRONT_BANDS = M.frontBands ?? 8;              // strips across the map
const FRONT_BAND_SECONDS = M.frontBandSeconds ?? 60; // s per strip
const FRONT_PULSE = M.frontPulse ?? 1;              // s between damage pulses
const FRONT_DAMAGE = M.frontDamage ?? 60;           // energy damage per pulse behind the line
const MIN_PULSE = 0.1;                              // s
const MAX_BANDS = 64;

export const FRONT_PHASES = Object.freeze(['advancing', 'done']);
const DONE = 1;
const FROM = ['west', 'east', 'north', 'south'];
// from → [axis, dir]: map rows grow southwards (+z), columns eastwards (+x)
const AXIS = { west: 'x', east: 'x', north: 'z', south: 'z' };
const DIR = { west: 1, east: -1, north: 1, south: -1 };
const AXIS_CODE = { x: 0, z: 1 };
const RECT = { x0: 0, z0: 0, x1: 0, z1: 0 }; // blockArea scratch (GameMap copies the values)

export const FRONT_SPEC = {
  phases: FRONT_PHASES,
  bands: true, // condition phase 'band:<n>'
  params: {
    from: { type: 'enum', values: FROM, def: 'west' },
    bands: { type: 'int', def: FRONT_BANDS, min: 1, max: MAX_BANDS },
    bandSeconds: { type: 'seconds', def: FRONT_BAND_SECONDS, min: 1 },
    startBand: { type: 'int', def: 0, min: 0, max: MAX_BANDS },
    band: { type: 'int', min: 0, max: MAX_BANDS, setOnly: true },
    damage: { type: 'number', def: FRONT_DAMAGE, min: 0 },
    pulse: { type: 'seconds', def: FRONT_PULSE, min: MIN_PULSE },
    block: { type: 'bool', def: false },
    shadeProtects: { type: 'bool', def: true },
    shade: { type: 'refs', def: DEFAULT_SHADE_REF },
    hitStructures: { type: 'bool', def: false },
    sides: { type: 'sides', def: '*' },
  },
  check(p, error, path) {
    if (p.startBand > p.bands) error(`${path}.startBand: > bands`);
  },
};

export class Front extends Mechanic {
  constructor(sc, params) {
    super(sc, 'front', params, FRONT_PHASES);
    this.map = sc.world.map;
    this.zones = sc.zones;
    this.size = this.map?.size ?? 0;
    this.half = this.size / 2;
    this.bandIndex = 0;
    this.bands = 1;
    this.started = false;
    this.nextBand = -1; // tick of the next strip, -1 = none (done / off)
    this.remaining = 0; // ticks to the next strip kept while off
    this.nextPulse = -1;
    this.blocked = 0;   // strips already blocked (block)
    this.line = { axis: 'x', dir: 1, pos: 0 }; // UI (in place)
    this.#apply();
  }

  #apply() {
    const p = this.p;
    this.teams = this.k5.teamMask(p.sides);
    this.mask = this.k5.cellMask(p.shade);
    this.bands = p.bands;
    this.bandIndex = Math.min(this.bandIndex, this.bands);
    this.line.axis = AXIS[p.from];
    this.line.dir = DIR[p.from];
    this.#updateLine();
  }

  get bandWidth() { return this.size / this.bands; }

  #updateLine() {
    const l = this.line;
    l.pos = -l.dir * this.half + l.dir * this.bandIndex * this.bandWidth;
  }

  activate(tick) {
    if (!this.started) {
      this.started = true;
      this.bandIndex = Math.min(this.p.band ?? this.p.startBand, this.bands); // `band` = created by op 'set'
      this.remaining = this.p.bandSeconds;
    }
    this.nextBand = this.bandIndex < this.bands ? tick + Math.max(1, this.remaining) : -1;
    this.nextPulse = tick + this.p.pulse;
    this.#changed();
  }

  deactivate(tick) {
    this.remaining = this.nextBand >= 0 ? Math.max(1, this.nextBand - tick) : this.p.bandSeconds;
    this.nextBand = -1;
    this.nextPulse = -1;
  }

  applyParams(tick, changed) {
    this.#apply();
    if (changed.band !== undefined) {
      this.bandIndex = Math.min(changed.band, this.bands);
      if (!this.started) { this.started = true; this.remaining = this.p.bandSeconds; }
    }
    if (changed.bandSeconds !== undefined) {
      if (this.on && this.nextBand >= 0) this.nextBand = tick + this.p.bandSeconds;
      else this.remaining = this.p.bandSeconds;
    }
    if (this.on) {
      if (this.bandIndex >= this.bands) this.nextBand = -1;
      else if (this.nextBand < 0) this.nextBand = tick + this.p.bandSeconds;
      if (changed.pulse !== undefined) this.nextPulse = tick + this.p.pulse;
    }
    this.#changed();
  }

  /** Band index / params changed: phase, line, blocks */
  #changed() {
    this.phase = FRONT_PHASES[this.bandIndex >= this.bands ? DONE : 0];
    this.#updateLine();
    this.#applyBlocks();
  }

  #applyBlocks() {
    if (!this.p.block || !this.map?.blockArea) return;
    const w = this.bandWidth;
    const h = this.half;
    const l = this.line;
    while (this.blocked < this.bandIndex) {
      const i = this.blocked++;
      const a = l.dir > 0 ? -h + i * w : h - (i + 1) * w; // strip i from the starting edge
      if (l.axis === 'x') { RECT.x0 = a; RECT.x1 = a + w; RECT.z0 = -h; RECT.z1 = h; }
      else { RECT.z0 = a; RECT.z1 = a + w; RECT.x0 = -h; RECT.x1 = h; }
      this.map.blockArea(RECT, { rift: false, height: 0 });
    }
  }

  update(tick) {
    if (this.nextBand >= 0 && tick >= this.nextBand) {
      this.bandIndex++;
      this.nextBand = this.bandIndex < this.bands ? tick + this.p.bandSeconds : -1;
      this.#changed();
      this.rev++;
    }
    if (this.nextPulse >= 0 && tick >= this.nextPulse) {
      this.nextPulse = tick + this.p.pulse;
      if (this.bandIndex > 0) damageExposed(this.sc, this, this.teams, this.p.hitStructures, this.p.damage);
    }
  }

  /** Behind the line and (with shadeProtects) not in the shade */
  exposed(x, z) {
    const l = this.line;
    const d = l.axis === 'x' ? x : z;
    if (l.dir > 0 ? d >= l.pos : d <= l.pos) return false;
    return !(this.p.shadeProtects && inMask(this.mask, this.zones, x, z));
  }

  /** Is a world point already behind the line? (UI / AI helpers) */
  burnt(x, z) {
    const l = this.line;
    const d = l.axis === 'x' ? x : z;
    return l.dir > 0 ? d < l.pos : d > l.pos;
  }

  secondsLeft() {
    return this.nextBand < 0 ? null : Math.max(0, this.nextBand - this.sc.world.tick) / TICK_RATE;
  }

  ui(out) {
    out.band = this.bandIndex;
    out.bands = this.bands;
    out.line = { axis: this.line.axis, dir: this.line.dir, pos: this.line.pos };
    return out;
  }

  hashInto(mix) {
    super.hashInto(mix);
    mix(this.bandIndex); mix(this.bands); mix(this.started ? 1 : 0);
    mix(this.nextBand); mix(this.remaining); mix(this.nextPulse); mix(this.blocked);
    mix(AXIS_CODE[this.line.axis]); mix(this.line.dir);
    const p = this.p;
    mix(p.bandSeconds); mix(p.pulse); hashNum(mix, p.damage);
    mix((p.block ? 1 : 0) | (p.shadeProtects ? 2 : 0) | (p.hitStructures ? 4 : 0));
    hashTeams(mix, this.teams); mix(this.mask.code);
  }
}

registerMechanic('front', (sc, params) => new Front(sc, params), FRONT_SPEC);
