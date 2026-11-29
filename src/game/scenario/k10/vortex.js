// Steel Men – [K10] VORTEX: wandering dust vortices of Mars (R06 "Merkurští emisaři", MECHANICS-MATRIX VORTEX,
// docs/notes/k10-w2.md). A K5 mechanic on top of k5/Mechanics.js – action / condition `mechanic` work as for sun / storm.
//   mechanics.vortex / action mechanic { id: 'vortex', cores: 'm:v', mode: 'wander' | 'path', path: ['m:p1', …],
//     loop: false, roam, radius, speed, rest, form, damage, pulse, hitStructures: false, sightMul, speedMul, sides: '*' }
//     (seconds: rest, form, pulse; world units: roam, radius; units / s: speed)
// Every marker instance of `cores` is one vortex (eid-free bodies, index order, at most SCENARIO_K10.vortex.maxCores).
//   wander: a body drifts to a point drawn with world.rng inside a square of ±roam around its core (cut to a circle of
//           radius roam, kept inside the map), rests `rest` s, draws the next one.
//   path:   body i heads for path[i % n], then follows the path (there and back, `loop: true` = round trip back to path[0]),
//           resting `rest` s at every point.
// Phases forming (on: the vortex rises for `form` s, no effect) → active. Inside an active vortex (centre of a unit in
// the circle): every `pulse` s `damage` energy (sc.damageUnit, eid order, crews inside / entities never, buildings only
// with hitStructures); sight × sightMul and ground speed × speedMul for units of `sides` – read through
// sc.k10vortex.sightMulAt(unit) / speedMulAt(unit) (hooks in Auras.js / Movement.js, docs/notes/k10-w2.md).
// Off → effects stop, bodies stay where they are; on again → forms again at the same place and continues.
// Condition { type: 'vortex', at: 'm:p3', within?: units } (a body centre within radius + within of the marker centre) |
//           { type: 'vortex', target: 'tag:convoy', atLeast?: 1 } (live units of the target inside an active vortex).
// Determinism: positions from ticks only (sqrt, no trig), rng drawn in update() (after startSimulation reseeds it),
// typed arrays, no allocation in update(); hashed: bodies, targets, rests, path state, params.
import { SCENARIO_K10 } from '../../../config.js';
import {
  registerMechanic, Mechanic, damageExposed, hashNum, hashTeams, TICK_RATE,
} from '../k5/Mechanics.js';
import { registerCondition } from '../registry.js';
import { isLive } from '../Zones.js';

const V = SCENARIO_K10.vortex; // config.js SCENARIO_K10.vortex

export const VORTEX_PHASES = Object.freeze(['forming', 'active']);
const FORMING = 0;
const ACTIVE = 1;
const MODES = ['wander', 'path'];
const POS_HASH = 1000; // world units → integers in the state hash (same scale as hashNum)
const SCRATCH = [];    // condition `vortex` target units (recycled)
const hide = (obj, key, value) => Object.defineProperty(obj, key, { value, writable: true, configurable: true, enumerable: false });
const isRefList = (v) => Array.isArray(v) && v.length >= 2 && v.every((r) => typeof r === 'string' && r.startsWith('m:'));

export const VORTEX_SPEC = {
  phases: VORTEX_PHASES,
  params: {
    cores: { type: 'refs', def: V.coresRef },
    mode: { type: 'enum', values: MODES, def: 'wander' },
    path: { type: 'route', def: null },           // checked in check(): ≥ 2 marker refs in mode 'path'
    loop: { type: 'bool', def: false },
    roam: { type: 'number', def: V.roam, min: 0 },
    radius: { type: 'number', def: V.radius, min: 1 },
    speed: { type: 'number', def: V.speed, min: 0 },
    rest: { type: 'seconds', def: V.rest, min: 0 },
    form: { type: 'seconds', def: V.form, min: 0 },
    damage: { type: 'number', def: V.damage, min: 0 },
    pulse: { type: 'seconds', def: V.pulse, min: V.minPulse },
    hitStructures: { type: 'bool', def: false },
    sightMul: { type: 'number', def: V.sightMul, min: 0, max: 1 },
    speedMul: { type: 'number', def: V.speedMul, min: V.minSpeedMul, max: 1 },
    sides: { type: 'sides', def: '*' },
  },
  check(p, error, path) {
    if (p.mode === 'path' && !isRefList(p.path)) error(`${path}.path: list of ≥ 2 marker references 'm:…' expected in mode "path"`);
    if (p.path !== null && p.path !== undefined && !isRefList(p.path)) error(`${path}.path: list of ≥ 2 marker references 'm:…' expected`);
  },
};

export class Vortex extends Mechanic {
  constructor(sc, params) {
    super(sc, 'vortex', params, VORTEX_PHASES);
    const n = Math.max(1, V.maxCores | 0);
    this.max = n;
    this.count = 0;                       // bodies in use (cores found on the map)
    this.bx = new Float64Array(n);        // body centre (world)
    this.bz = new Float64Array(n);
    this.tx = new Float64Array(n);        // current target
    this.tz = new Float64Array(n);
    this.hx = new Float64Array(n);        // home = core marker centre (wander)
    this.hz = new Float64Array(n);
    this.hasTarget = new Uint8Array(n);
    this.restUntil = new Int32Array(n);   // tick the rest ends (0 = not resting)
    this.seg = new Int32Array(n);         // path: index of the current target point
    this.dir = new Int8Array(n);          // path: +1 / −1 (there and back)
    this.pathX = null;                    // path points (Float64Array) – mode 'path'
    this.pathZ = null;
    this.formStart = 0;
    this.formEnd = 0;
    this.nextPulse = -1;
    this.strength = 0;                    // UI 0..1 (forming ramp; not hashed)
    this.teams = null;
    this.half = (sc.world.map?.size ?? 0) / 2;
    this.r2 = 0;
    this.step = 0;
    this.#apply();
    this.#resetBodies();
    sc.k10vortex = this; // hooks: Auras.scenarioSightMul / Movement.terrainSpeed (docs/notes/k10-w2.md)
  }

  get radius() { return this.p.radius; }

  #apply() {
    const p = this.p;
    this.teams = this.k5.teamMask(p.sides);
    this.r2 = p.radius * p.radius;
    this.step = p.speed / TICK_RATE;
    this.pathX = null;
    this.pathZ = null;
    if (p.mode === 'path' && isRefList(p.path)) {
      const n = p.path.length;
      const px = new Float64Array(n);
      const pz = new Float64Array(n);
      let k = 0;
      for (let i = 0; i < n; i++) {
        const pt = this.sc.points(p.path[i])[0];
        if (!pt) { this.sc.warn(`vortex: map has no marker ${p.path[i]}`); continue; }
        px[k] = pt.x; pz[k] = pt.z; k++;
      }
      if (k >= 2) { this.pathX = px.subarray(0, k); this.pathZ = pz.subarray(0, k); }
      else this.sc.warn('vortex: path needs ≥ 2 markers on the map – wandering instead');
    }
  }

  /** Bodies back on their core markers (creation, change of cores / mode / path) */
  #resetBodies() {
    const refs = Array.isArray(this.p.cores) ? this.p.cores : [this.p.cores];
    let n = 0;
    for (const ref of refs) {
      for (const pt of this.sc.points(ref)) {
        if (n >= this.max) { this.sc.warn(`vortex: more than ${this.max} cores – the rest ignored`); break; }
        this.hx[n] = pt.x; this.hz[n] = pt.z;
        this.bx[n] = pt.x; this.bz[n] = pt.z;
        n++;
      }
    }
    if (!n) this.sc.warn(`vortex: map has no core marker ${refs.join(', ')}`);
    this.count = n;
    const len = this.pathX ? this.pathX.length : 0;
    for (let i = 0; i < n; i++) {
      this.hasTarget[i] = 0;
      this.restUntil[i] = 0;
      this.seg[i] = len ? i % len : 0;
      this.dir[i] = 1;
    }
  }

  activate(tick) {
    this.formStart = tick;
    this.formEnd = tick + this.p.form;
    this.nextPulse = -1;
    this.strength = 0;
    this.#setPhase(this.p.form > 0 ? FORMING : ACTIVE, tick);
  }

  deactivate() {
    this.phase = VORTEX_PHASES[FORMING];
    this.nextPulse = -1;
    this.strength = 0;
  }

  applyParams(tick, changed, prev) {
    this.#apply();
    if (changed.cores !== undefined || changed.mode !== undefined || changed.path !== undefined) this.#resetBodies();
    if (!this.on) return;
    if (changed.form !== undefined && this.phase === VORTEX_PHASES[FORMING]) {
      this.formEnd = this.formStart + this.p.form;
      if (tick >= this.formEnd) this.#setPhase(ACTIVE, tick);
    }
    if (changed.pulse !== undefined && this.nextPulse >= 0) this.nextPulse = tick + this.p.pulse;
  }

  #setPhase(idx, tick) {
    this.phase = VORTEX_PHASES[idx];
    this.nextPulse = idx === ACTIVE ? tick + this.p.pulse : -1;
    if (idx === ACTIVE) this.strength = 1;
    this.rev++;
  }

  update(tick) {
    if (this.phase === VORTEX_PHASES[FORMING]) {
      if (tick >= this.formEnd) this.#setPhase(ACTIVE, tick);
      else this.strength = this.p.form > 0 ? (tick - this.formStart) / this.p.form : 1;
    }
    for (let i = 0; i < this.count; i++) this.#move(i, tick);
    if (this.nextPulse >= 0 && tick >= this.nextPulse) {
      this.nextPulse = tick + this.p.pulse;
      damageExposed(this.sc, this, this.teams, this.p.hitStructures, this.p.damage);
    }
  }

  #move(i, tick) {
    if (this.restUntil[i] > tick) return;
    if (this.hasTarget[i] === 0) this.#nextTarget(i);
    const step = this.step;
    if (!(step > 0)) return;
    const dx = this.tx[i] - this.bx[i];
    const dz = this.tz[i] - this.bz[i];
    const d2 = dx * dx + dz * dz;
    if (d2 <= step * step) {
      this.bx[i] = this.tx[i];
      this.bz[i] = this.tz[i];
      this.hasTarget[i] = 0;
      this.restUntil[i] = tick + this.p.rest;
      if (this.pathX) this.#advanceSeg(i);
      return;
    }
    const k = step / Math.sqrt(d2);
    this.bx[i] += dx * k;
    this.bz[i] += dz * k;
  }

  #advanceSeg(i) {
    const n = this.pathX.length;
    if (this.p.loop) { this.seg[i] = (this.seg[i] + 1) % n; return; }
    let s = this.seg[i] + this.dir[i];
    if (s < 0 || s >= n) { this.dir[i] = -this.dir[i]; s = this.seg[i] + this.dir[i]; }
    this.seg[i] = s;
  }

  #nextTarget(i) {
    let x;
    let z;
    if (this.pathX) {
      x = this.pathX[this.seg[i]];
      z = this.pathZ[this.seg[i]];
    } else {
      const roam = this.p.roam;
      const rng = this.sc.world.rng;
      let dx = (rng.next() * 2 - 1) * roam;
      let dz = (rng.next() * 2 - 1) * roam;
      const d2 = dx * dx + dz * dz;
      if (d2 > roam * roam) { const k = roam / Math.sqrt(d2); dx *= k; dz *= k; }
      x = this.hx[i] + dx;
      z = this.hz[i] + dz;
    }
    const lim = this.half - this.p.radius;
    if (lim > 0) {
      if (x < -lim) x = -lim; else if (x > lim) x = lim;
      if (z < -lim) z = -lim; else if (z > lim) z = lim;
    }
    this.tx[i] = x;
    this.tz[i] = z;
    this.hasTarget[i] = 1;
  }

  /** Is the world point inside a vortex body (any phase)? */
  inside(x, z) {
    for (let i = 0; i < this.count; i++) {
      const dx = x - this.bx[i];
      const dz = z - this.bz[i];
      if (dx * dx + dz * dz <= this.r2) return true;
    }
    return false;
  }

  /** damageExposed: inside an active vortex */
  exposed(x, z) { return this.inside(x, z); }

  /** Active and the unit's team affected, unit centre inside a body */
  #affects(unit) {
    if (!this.on || this.phase !== VORTEX_PHASES[ACTIVE] || !unit?.position) return false;
    const t = unit.team;
    if (!(t >= 0 && t < this.teams.length) || this.teams[t] !== 1) return false;
    return this.inside(unit.position.x, unit.position.z);
  }

  /** Sight multiplier of a unit (Auras.scenarioSightMul hook); 1 = none */
  sightMulAt(unit) { return this.p.sightMul !== 1 && this.#affects(unit) ? this.p.sightMul : 1; }

  /** Ground speed multiplier of a unit (Movement.terrainSpeed hook); 1 = none */
  speedMulAt(unit) { return this.p.speedMul !== 1 && this.#affects(unit) ? this.p.speedMul : 1; }

  /** Body centre within radius + within of (x, z)? */
  near(x, z, within) {
    const r = this.p.radius + within;
    const r2 = r * r;
    for (let i = 0; i < this.count; i++) {
      const dx = x - this.bx[i];
      const dz = z - this.bz[i];
      if (dx * dx + dz * dz <= r2) return true;
    }
    return false;
  }

  secondsLeft() {
    if (this.phase !== VORTEX_PHASES[FORMING]) return null;
    return Math.max(0, this.formEnd - this.sc.world.tick) / TICK_RATE;
  }

  ui(out) { out.cores = this.count; out.radius = this.p.radius; return out; }

  hashInto(mix) {
    super.hashInto(mix);
    mix(this.formStart); mix(this.formEnd); mix(this.nextPulse); mix(this.count);
    for (let i = 0; i < this.count; i++) {
      mix(Math.round(this.bx[i] * POS_HASH)); mix(Math.round(this.bz[i] * POS_HASH));
      mix(Math.round(this.tx[i] * POS_HASH)); mix(Math.round(this.tz[i] * POS_HASH));
      mix(this.hasTarget[i]); mix(this.restUntil[i]); mix(this.seg[i]); mix(this.dir[i]);
    }
    const p = this.p;
    mix(MODES.indexOf(p.mode)); mix(this.pathX ? this.pathX.length : 0); mix(p.loop ? 1 : 0);
    hashNum(mix, p.roam); hashNum(mix, p.radius); hashNum(mix, p.speed); mix(p.rest); mix(p.form);
    hashNum(mix, p.damage); mix(p.pulse); mix(p.hitStructures ? 1 : 0);
    hashNum(mix, p.sightMul); hashNum(mix, p.speedMul);
    hashTeams(mix, this.teams);
  }

  dispose() {
    if (this.sc.k10vortex === this) this.sc.k10vortex = null;
  }
}

registerMechanic('vortex', (sc, params) => new Vortex(sc, params), VORTEX_SPEC);

// ---------- condition `vortex` ----------

registerCondition('vortex', {
  compile(c, ctx, path) {
    const hasAt = c.at !== undefined;
    const hasTarget = c.target !== undefined;
    if (hasAt === hasTarget) { ctx.error(`${path}: exactly one of "at" (marker) / "target" (units) expected`); return; }
    if (hasAt && (typeof c.at !== 'string' || !c.at.startsWith('m:'))) ctx.error(`${path}.at: marker reference 'm:…' expected`);
    if (hasTarget) ctx.checkTarget(c.target, `${path}.target`);
    const within = c.within === undefined ? 0 : Number(c.within);
    if (!Number.isFinite(within) || within < 0) ctx.error(`${path}.within: number ≥ 0 expected`);
    const atLeast = c.atLeast === undefined ? 1 : Number(c.atLeast);
    if (!Number.isInteger(atLeast) || atLeast < 1) ctx.error(`${path}.atLeast: integer ≥ 1 expected`);
    hide(c, '_within', Number.isFinite(within) ? within : 0);
    hide(c, '_atLeast', Number.isInteger(atLeast) && atLeast > 0 ? atLeast : 1);
    hide(c, '_pt', null); // marker centre, resolved on the first evaluation (map known then)
  },
  evaluate(sc, c) {
    const v = sc.k10vortex;
    if (!v || !v.on) return false;
    if (c.at !== undefined) {
      if (c._pt === null) c._pt = sc.markerCentre(c.at) ?? false;
      return c._pt ? v.near(c._pt.x, c._pt.z, c._within) : false;
    }
    if (v.phase !== VORTEX_PHASES[ACTIVE]) return false;
    sc.collectUnits(c.target, SCRATCH);
    let n = 0;
    for (let i = 0; i < SCRATCH.length; i++) {
      const u = SCRATCH[i];
      if (isLive(u) && v.inside(u.position.x, u.position.z) && ++n >= c._atLeast) break;
    }
    SCRATCH.length = 0;
    return n >= c._atLeast;
  },
});
