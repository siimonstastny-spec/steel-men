// Steel Men – [K5] map mechanics core (docs/notes/k5-interfaces.md, docs/notes/k5-w1.md): scenario extension `k5`
// (sc.k5), mechanic registry, action `mechanic` and condition `mechanic` (DESIGN 3.1 / 3.2).
//   registerMechanic(id, factory, spec)   factory(sc, params) → instance (normally a Mechanic subclass) with
//                                         { on, phase, set(params), update(tick), hashInto(mix), snapshot(), dispose?() };
//                                         spec = { phases[], bands?, params: { key: { type, def, min?, max?, values? } }, check? }
//   sc.def.mechanics { sun: {…}, front: {…}, storm: {…} }   instances on from the start (keys sorted); `"on": false` = only
//                                         preset parameters (an action turns it on later)
//   action    { type: 'mechanic', id, op: 'on' | 'off' | 'set', ...params }   (op default 'on'; params in seconds)
//   condition { type: 'mechanic', id, on?: bool, phase?: string }             (without `on` the mechanic must be on;
//                                         `on: false` + phase = off in that phase; 'band:<n>' = front band index ≥ n)
//   sc.k5.get(id), sc.k5.sightMul(team), sc.k5.snapshot() → [{ id, on, phase, secondsLeft, ...ui }]
//   event `mechanic` { id, on, phase, secondsLeft, ...ui } whenever on / phase / band / params change (next extension update)
// Determinism: state changes only from world.tick, instances in id order, units in eid order; no Set / Map iteration.
// Params are normalized once (seconds → ticks); update() allocates nothing (scratch arrays, cached cell masks).
import * as cfg from '../../../config.js';
import { registerScenarioExtension } from '../Scenario.js';
import { registerAction, registerCondition } from '../registry.js';
import { isLive } from '../Zones.js';

export const DEFAULT_SHADE_REF = cfg.MECHANICS?.shadeRef ?? 'm:u'; // config.js MECHANICS
export const TICK_RATE = cfg.SIM?.tickRate ?? 30;
const HASH_SEED = 0x6b350001;
const OPS = ['on', 'off', 'set'];
const RESERVED = ['type', 'id', 'op', 'on'];
const UNIT_LISTS = ['mechs', 'vehicles', 'crews', 'structures'];
const MOBILE_LISTS = 3; // first three lists = mobile units; structures only with hitStructures
const SCRATCH = []; // damage targets of one pulse (recycled; simulation is single-threaded)
const BAND_RE = /^band:(\d+)$/;

const FACTORIES = new Map(); // id -> { factory, spec } (lookup only, never iterated)

const hide = (obj, key, value) => Object.defineProperty(obj, key, { value, writable: true, configurable: true, enumerable: false });
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Registers a mechanic type (sun.js, front.js, storm.js call this on import) */
export function registerMechanic(id, factory, spec = null) {
  if (typeof factory !== 'function') throw new Error(`[k5] mechanic ${id}: factory missing`);
  FACTORIES.set(id, { factory, spec: spec ?? { phases: [], params: {} } });
}

export const mechanicSpec = (id) => FACTORIES.get(id)?.spec ?? null;

// ---------- parameters ----------

const secondsToTicks = (s, min) => Math.max(min > 0 ? 1 : 0, Math.round(s * TICK_RATE));

/**
 * Normalizes mechanic params by spec: seconds → ticks, defaults (unless `partial`), range checks.
 * @returns {object} new object (only the given keys when partial)
 */
export function normalizeParams(spec, raw, { error = () => {}, path = 'mechanic', partial = false, ctx = null } = {}) {
  const out = {};
  const src = isObj(raw) ? raw : {};
  for (const key of Object.keys(src)) {
    if (RESERVED.includes(key)) continue;
    const d = spec.params[key];
    if (!d || (d.setOnly && !partial)) error(`${path}.${key}: unknown parameter`);
  }
  for (const key of Object.keys(spec.params)) {
    const d = spec.params[key];
    const given = src[key] !== undefined;
    if (!given && (partial || d.setOnly)) continue;
    const v = given ? src[key] : d.def;
    const p = `${path}.${key}`;
    switch (d.type) {
      case 'seconds':
      case 'number':
      case 'int': {
        let n = Number(v);
        if (!Number.isFinite(n)) { error(`${p}: number expected`); n = Number(d.def) || 0; }
        if (d.min != null && n < d.min) { error(`${p}: ${n} < ${d.min}`); n = d.min; }
        if (d.max != null && n > d.max) { error(`${p}: ${n} > ${d.max}`); n = d.max; }
        if (d.type === 'int') n = Math.round(n);
        out[key] = d.type === 'seconds' ? secondsToTicks(n, d.min ?? 0) : n;
        break;
      }
      case 'bool':
        if (typeof v !== 'boolean') error(`${p}: true / false expected`);
        out[key] = v === true;
        break;
      case 'enum':
        if (!d.values.includes(v)) { error(`${p}: "${v}" (${d.values.join(' | ')})`); out[key] = d.def; } else out[key] = v;
        break;
      case 'refs': { // marker zone reference(s) 'm:u' / ['m:u', 'm:h']
        const list = Array.isArray(v) ? v : [v];
        if (!list.length || list.some((r) => typeof r !== 'string' || !r.startsWith('m:'))) { error(`${p}: marker reference 'm:…' expected`); out[key] = d.def; }
        else out[key] = v;
        break;
      }
      case 'sides':
        if (ctx) ctx.checkSide(v, p);
        else if (typeof v !== 'string' && !Array.isArray(v)) error(`${p}: side reference expected`);
        out[key] = v;
        break;
      default:
        out[key] = v;
    }
  }
  if (!partial) spec.check?.(out, error, path);
  return out;
}

/** Load-time check of def.mechanics (MissionLoader may call it; the mechanic action / condition compile does it once) */
export function validateMechanics(def, error) {
  if (!def || def._k5Checked) return;
  hide(def, '_k5Checked', true);
  const m = def.mechanics;
  if (m === undefined || m === null) return;
  if (!isObj(m)) { error('mechanics: object expected'); return; }
  for (const id of Object.keys(m).sort()) {
    const spec = mechanicSpec(id);
    if (!spec) { error(`mechanics.${id}: unknown mechanic`); continue; }
    const raw = m[id];
    if (raw !== true && !isObj(raw)) { error(`mechanics.${id}: object expected`); continue; }
    if (isObj(raw) && raw.on !== undefined && typeof raw.on !== 'boolean') error(`mechanics.${id}.on: true / false expected`);
    normalizeParams(spec, isObj(raw) ? raw : {}, { error, path: `mechanics.${id}` });
  }
}

// ---------- phase cycle (sun, storm) ----------

/** Cyclic phases with tick durations; `constant` ≥ 0 = stays in that phase forever. Zero-length phases are skipped. */
export class PhaseCycle {
  constructor(count) {
    this.durations = new Int32Array(count);
    this.index = 0;
    this.start = 0;
    this.end = -1;     // tick the current phase ends, -1 = never (constant)
    this.constant = -1;
  }

  setDuration(i, ticks) { this.durations[i] = Math.max(0, ticks | 0); }

  /** Re-derives the end of the current phase after a duration / mode change (the phase start stays) */
  refresh() { this.end = this.constant >= 0 ? -1 : this.start + this.durations[this.index]; }

  #total() {
    let t = 0;
    for (let i = 0; i < this.durations.length; i++) t += this.durations[i];
    return t;
  }

  /** Starts at `index` (constant phase when set) at tick */
  reset(tick, index = 0) {
    this.start = tick;
    this.index = this.constant >= 0 ? this.constant : index;
    this.refresh();
    if (this.constant < 0 && this.#total() > 0) this.#skipEmpty();
  }

  #skipEmpty() {
    let guard = this.durations.length;
    while (this.durations[this.index] === 0 && guard-- > 0) this.index = (this.index + 1) % this.durations.length;
    this.refresh();
  }

  /** Advances to the phase of `tick`; true when the phase changed */
  advance(tick) {
    if (this.end < 0 || tick < this.end || this.#total() <= 0) return false;
    let guard = this.durations.length * 2;
    while (this.end >= 0 && tick >= this.end && guard-- > 0) {
      this.start = this.end;
      this.index = (this.index + 1) % this.durations.length;
      this.refresh();
    }
    return true;
  }

  ticksLeft(tick) { return this.end < 0 ? -1 : Math.max(0, this.end - tick); }

  hashInto(mix) {
    mix(this.index); mix(this.start); mix(this.end); mix(this.constant);
    for (let i = 0; i < this.durations.length; i++) mix(this.durations[i]);
  }
}

// ---------- base class ----------

/** Common part of the K5 mechanics: on / off, params, change revision for the `mechanic` event, snapshot */
export class Mechanic {
  /**
   * @param {import('../Scenario.js').Scenario} sc
   * @param {string} id
   * @param {object} params normalized (ticks)
   * @param {string[]} phases
   */
  constructor(sc, id, params, phases) {
    this.sc = sc;
    this.k5 = sc.k5;
    this.id = id;
    this.p = params;
    this.phases = phases;
    this.on = false;
    this.phase = phases[0];
    this.rev = 0; // bumped on every UI-relevant change (on / phase / band / params) → `mechanic` event
  }

  /** Mechanics calls this (action op on / off, start of the mission) */
  setOn(on, tick) {
    const v = Boolean(on);
    if (v === this.on) return;
    this.on = v;
    if (v) this.activate(tick); else this.deactivate(tick);
    this.rev++;
  }

  /** Action op 'set' (or 'on' with params): normalized partial params */
  set(params) {
    if (!params) return;
    const prev = this.p;
    this.p = { ...prev, ...params }; // change time only
    this.applyParams(this.sc.world.tick, params, prev);
    this.rev++;
  }

  activate(tick) {}
  deactivate(tick) {}
  applyParams(tick, changed, prev) {}
  update(tick) {}

  phaseCode() { return this.phases.indexOf(this.phase); }

  /** Seconds to the next phase / band change, null when none */
  secondsLeft() { return null; }

  /** Extra UI fields (snapshot / event payload) */
  ui(out) { return out; }

  snapshot() {
    return this.ui({ id: this.id, on: this.on, phase: this.phase, secondsLeft: this.on ? this.secondsLeft() : null });
  }

  hashInto(mix) { mix(this.on ? 1 : 0); mix(this.phaseCode()); }
}

// ---------- shared simulation helpers ----------

/** Int hash of a number (params) */
export const hashNum = (mix, v) => mix(Math.round((Number(v) || 0) * 1000));

/** Hash of a team mask (teamMask) as one bit field */
export function hashTeams(mix, teams) {
  let bits = 0;
  for (let i = 0; i < teams.length && i < 31; i++) if (teams[i] === 1) bits |= 1 << i;
  mix(bits);
}

/** Is the world point in a cell of the mask? */
export function inMask(mask, zones, x, z) {
  const c = zones.cellOf(x, z);
  return c >= 0 && mask.cells[c] === 1;
}

/**
 * Deals `amount` energy damage (sc.damageUnit) to every live unit of the masked teams that `inst.exposed(x, z)` says
 * is exposed, in eid order. Crews inside mechs / bays and scenario entities are skipped; buildings only with
 * hitStructures. No allocation (module scratch array, own insertion sort).
 */
export function damageExposed(sc, inst, teams, hitStructures, amount) {
  if (!(amount > 0)) return;
  const world = sc.world;
  const lists = hitStructures ? UNIT_LISTS.length : MOBILE_LISTS;
  for (let l = 0; l < lists; l++) {
    const list = world[UNIT_LISTS[l]];
    if (!list) continue;
    for (let i = 0; i < list.length; i++) {
      const u = list[i];
      if (!isLive(u) || u.inside || u.isEntity) continue;
      const t = u.team;
      if (!(t >= 0 && t < teams.length) || teams[t] !== 1) continue;
      if (!inst.exposed(u.position.x, u.position.z)) continue;
      SCRATCH.push(u);
    }
  }
  for (let i = 1; i < SCRATCH.length; i++) { // insertion sort by eid (lists are sorted runs → nearly linear)
    const u = SCRATCH[i];
    const e = u.eid ?? 0;
    let j = i - 1;
    while (j >= 0 && (SCRATCH[j].eid ?? 0) > e) { SCRATCH[j + 1] = SCRATCH[j]; j--; }
    SCRATCH[j + 1] = u;
  }
  for (let i = 0; i < SCRATCH.length; i++) sc.damageUnit(SCRATCH[i], amount, 'energy');
  SCRATCH.length = 0;
}

// ---------- extension ----------

export class Mechanics {
  /** @param {import('../Scenario.js').Scenario} sc */
  constructor(sc) {
    this.sc = sc;
    sc.k5 = this;
    this.list = [];          // { id, inst, evRev } sorted by id
    this.byId = new Map();   // id -> entry (lookup only)
    this.defaults = {};      // id -> normalized params from def.mechanics
    this.masks = new Map();  // ref key -> { cells: Uint8Array, rects[] } (lookup only)
    this.teamMasks = new Map(); // sides key -> Uint8Array (lookup only)
    this.teamCount = Math.max(1, sc.teamCount | 0);
    this.sight = new Float64Array(this.teamCount).fill(1);
    this.disposed = false;
    const defs = sc.def?.mechanics;
    if (!isObj(defs)) return;
    const warn = (m) => sc.warn(m);
    for (const id of Object.keys(defs).sort()) {
      const spec = mechanicSpec(id);
      if (!spec) { warn(`mechanics.${id}: unknown mechanic`); continue; }
      const raw = defs[id];
      if (raw !== true && !isObj(raw)) continue;
      this.defaults[id] = normalizeParams(spec, isObj(raw) ? raw : {}, { error: warn, path: `mechanics.${id}` });
      if (!(isObj(raw) && raw.on === false)) this.#create(id, null, sc.startTick, true);
    }
  }

  /** Instance of a mechanic, or null */
  get(id) { return this.byId.get(id)?.inst ?? null; }

  /** Sight multiplier of a team (STORM); 1 = unchanged */
  sightMul(team) { return team >= 0 && team < this.sight.length ? this.sight[team] : 1; }

  /** UI state of every mechanic (allocates – UI only) */
  snapshot() { return this.list.map((e) => e.inst.snapshot()); }

  /** Action `mechanic` */
  op(id, op, params) {
    const tick = this.sc.world.tick;
    const e = this.byId.get(id);
    if (op === 'off') { e?.inst.setOn(false, tick); return; }
    if (!e) { this.#create(id, params, tick, op === 'on'); return; }
    if (params) e.inst.set(params);
    if (op === 'on') e.inst.setOn(true, tick);
  }

  #create(id, params, tick, on) {
    const reg = FACTORIES.get(id);
    if (!reg) { this.sc.warn(`mechanic "${id}" not registered`); return null; }
    const base = this.defaults[id] ?? normalizeParams(reg.spec, {}, { error: (m) => this.sc.warn(m), path: `mechanic.${id}` });
    const inst = reg.factory(this.sc, params ? { ...base, ...params } : { ...base });
    if (!inst) return null;
    const entry = { id, inst, evRev: -1 };
    let i = this.list.length;
    while (i > 0 && this.list[i - 1].id > id) i--;
    this.list.splice(i, 0, entry);
    this.byId.set(id, entry);
    if (on) inst.setOn(true, tick);
    return entry;
  }

  /** Team mask (Uint8Array teamCount, 1 = affected) of a sides reference; cached */
  teamMask(sides) {
    const key = Array.isArray(sides) ? sides.join('|') : String(sides ?? '*');
    let m = this.teamMasks.get(key);
    if (m) return m;
    m = new Uint8Array(this.teamCount);
    for (const t of this.sc.teams(sides ?? '*')) if (t >= 0 && t < m.length) m[t] = 1;
    this.teamMasks.set(key, m);
    return m;
  }

  /** Cell mask of marker zones ('m:u' or a list) from the scenario zone grid: { cells: Uint8Array cols², rects[] }; cached */
  cellMask(refs) {
    const list = Array.isArray(refs) ? refs : [refs];
    const key = list.join('|');
    let m = this.masks.get(key);
    if (m) return m;
    const zones = this.sc.zones;
    const n = zones.cols | 0;
    let code = key.length; // hash code of the reference key (Mechanic.hashInto)
    for (let i = 0; i < key.length; i++) code = (code * 31 + key.charCodeAt(i)) | 0;
    m = { cells: new Uint8Array(Math.max(1, n * n)), rects: [], code };
    for (const ref of list) {
      const zi = zones.zoneOf(ref);
      if (zi < 0) { this.sc.warn(`mechanic: map has no zone ${ref}`); continue; }
      for (const r of zones.zoneRects[zi]) {
        m.rects.push(r);
        for (let row = r.r0; row <= r.r1; row++) for (let c = r.c0; c <= r.c1; c++) m.cells[row * n + c] = 1;
      }
    }
    Object.freeze(m.rects);
    this.masks.set(key, m);
    return m;
  }

  /** Every tick (start of Scenario.update): instances, `mechanic` events, sight multipliers */
  update(tick) {
    if (this.disposed) return;
    const list = this.list;
    for (let i = 0; i < list.length; i++) { const inst = list[i].inst; if (inst.on) inst.update(tick); }
    const sc = this.sc;
    const sight = this.sight;
    sight.fill(1);
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      const inst = e.inst;
      if (inst.on && typeof inst.sightMulOf === 'function') for (let t = 0; t < sight.length; t++) sight[t] *= inst.sightMulOf(t);
      if (e.evRev !== inst.rev) {
        e.evRev = inst.rev;
        if (sc.events?.wants('mechanic')) sc.emit('mechanic', inst.snapshot());
      }
    }
  }

  hashInto(mix) {
    mix(HASH_SEED);
    mix(this.list.length);
    for (let i = 0; i < this.list.length; i++) {
      const e = this.list[i];
      for (let c = 0; c < e.id.length; c++) mix(e.id.charCodeAt(c));
      e.inst.hashInto(mix);
    }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    for (const e of this.list) e.inst.dispose?.();
    this.list.length = 0;
    this.byId.clear();
    this.masks.clear();
    this.teamMasks.clear();
    this.sight.fill(1);
  }
}

registerScenarioExtension('k5', (sc) => new Mechanics(sc));

// ---------- action / condition ----------

registerAction('mechanic', {
  compile(a, ctx, path) {
    validateMechanics(ctx.def, ctx.error);
    const spec = mechanicSpec(a.id);
    if (!spec) { ctx.error(`${path}.id: unknown mechanic "${a.id}"`); return; }
    if (a.op === undefined) a.op = 'on';
    if (!OPS.includes(a.op)) ctx.error(`${path}.op: "${a.op}" (${OPS.join(' | ')})`);
    let has = false;
    for (const k of Object.keys(a)) if (!RESERVED.includes(k)) { has = true; break; }
    if (has && a.op === 'off') ctx.error(`${path}: op "off" takes no parameters`);
    hide(a, '_p', has && a.op !== 'off' ? normalizeParams(spec, a, { error: ctx.error, path, partial: true, ctx }) : null);
  },
  run(sc, a) {
    if (!sc.k5) { sc.warn('mechanic: k5 extension not installed (import k5/index.js)'); return; }
    sc.k5.op(a.id, a.op ?? 'on', a._p ?? null);
  },
});

registerCondition('mechanic', {
  compile(c, ctx, path) {
    validateMechanics(ctx.def, ctx.error);
    hide(c, '_band', -1);
    const spec = mechanicSpec(c.id);
    if (!spec) { ctx.error(`${path}.id: unknown mechanic "${c.id}"`); return; }
    if (c.on !== undefined && typeof c.on !== 'boolean') ctx.error(`${path}.on: true / false expected`);
    if (c.phase === undefined) return;
    if (typeof c.phase !== 'string') { ctx.error(`${path}.phase: string expected`); return; }
    if (spec.phases.includes(c.phase)) return;
    const m = BAND_RE.exec(c.phase);
    if (m && spec.bands) c._band = Number(m[1]);
    else ctx.error(`${path}.phase: "${c.phase}" (${spec.phases.join(' | ')}${spec.bands ? ' | band:<n>' : ''})`);
  },
  evaluate(sc, c) {
    const inst = sc.k5?.get(c.id) ?? null;
    const on = inst !== null && inst.on;
    if (c.on !== undefined) { if (on !== c.on) return false; }
    else if (!on) return false; // without `on`: only a switched-on mechanic matches (also with `phase`)
    if (c.phase === undefined) return true;
    if (inst === null) return false;
    if (c._band >= 0) return (inst.bandIndex ?? -1) >= c._band;
    return inst.phase === c.phase;
  },
});
