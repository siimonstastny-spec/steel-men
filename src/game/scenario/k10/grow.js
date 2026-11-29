// Steel Men – [K10] GROW: the refugee camp grows (R04 "Tábor", MECHANICS-MATRIX GROW, docs/notes/k10-w1.md).
// Listed areas (marker rects) become impassable one stage after another (camp buildings): GameMap.blockArea of K3b
// (navShapes cache → NavGrid.refresh bumps `version`, units re-plan; height > 0 draws a low block).
//   script    { "type": "script", "name": "growCamp", "params": { id?, areas, interval?, firstDelay?, times?, lever?,
//             retry?, forceAfter?, height?, rift?, blockers?, counter?, flag? } }        starts camp `id` (default 'camp')
//   action    { "type": "growCamp", "camp"?: "camp", "op": "pause" | "resume" | "next" }
//   condition { "type": "campStage", "camp"?: "camp", "atLeast"?: n, "atMost"?: n, "done"?: bool, "waiting"?: bool }
//   event     `camp` { id, stage, stages, paused, waiting, done, secondsLeft, forceIn, next: [rect…] } on every change
//   sc.k10grow.snapshot() → [same payload per camp] (UI after a restore)
// areas: 'm:c' (letter: every instance is one stage, index order) | 'm:c1' (one stage) | [stage, …] where a stage is a
//        marker ref ('m:c1'; a letter 'm:c' = all its instances at once) or an array of refs (closed together).
// Timing (seconds, × diff[lever] when `lever` is given): first stage firstDelay (default interval) after the start, then
//        `interval` after the previous stage closed; `times[i]` = stage i at that second after the start (overrides).
// Occupied area (rule, docs/blocks/K10-rozhodnuti.md W1): a live ground unit of `blockers` (default '*': mechs, vehicles,
//        crews outside; not airborne, not entities, not structures) inside a rect of the due stage → the camp waits and
//        tries again every `retry` s; after `forceAfter` s of waiting it closes anyway and orders every unit still inside
//        to the nearest point outside (moveTo; the NavGrid steps a unit pressed into an obstacle out first).
// pause keeps the time left (also the waiting time), resume continues; next = the next stage is due now (paused: due
//        right after resume). State only from world.tick, camps in start order, no world.rng; save = replay → hashed.
// The extension exists only in missions whose triggers mention growCamp / campStage (other missions: hash unchanged).
import * as THREE from 'three';
import { SCENARIO_K10, SIM, MAPS } from '../../../config.js';
import { registerScenarioExtension } from '../Scenario.js';
import { registerAction, registerCondition } from '../registry.js';
import { registerScript, getScript } from '../scripts/index.js';
import { isLive } from '../Zones.js';

const G = SCENARIO_K10.grow;
const TICK_RATE = SIM.tickRate;
const CELL = MAPS.ascii.cellSize; // map without its own ASCII cell size

const NAME = 'growCamp';
const EXT = 'k10grow';
const DEFAULT_CAMP = 'camp';
const OPS = ['pause', 'resume', 'next'];
const MOBILE = ['mechs', 'vehicles', 'crews'];
const HASH_SEED = 0x6b100001;
const USE_TYPES = ['growCamp', 'campStage'];
const MAX_DEPTH = 32; // usesGrow: nesting limit of the trigger tree walk
const NO_RECTS = Object.freeze([]);
const OUT = new THREE.Vector3(); // moveTo target scratch (units clone it)

const hide = (obj, key, value) => Object.defineProperty(obj, key, { value, writable: true, configurable: true, enumerable: false });
const ticks = (s) => Math.max(0, Math.round((Number(s) || 0) * TICK_RATE));

/** Does the mission use GROW? (deep walk over the triggers and the co-op patch, once per Scenario) */
function usesGrow(def) {
  const walk = (v, depth) => { // mission data is a tree (JSON); the depth guard stops anything else
    if (!v || typeof v !== 'object' || depth > MAX_DEPTH) return false;
    if (Array.isArray(v)) { for (const x of v) if (walk(x, depth + 1)) return true; return false; }
    if (USE_TYPES.includes(v.type) || (v.type === 'script' && v.name === NAME)) return true;
    for (const k of Object.keys(v)) if (walk(v[k], depth + 1)) return true;
    return false;
  };
  return walk(def?.triggers, 0) || walk(def?.coop, 0);
}

/** World rects of one ref ('m:c1' = that marker; 'm:c' = every instance), appended to out; false when unknown */
function refRects(map, ref, out) {
  if (typeof ref !== 'string' || !ref.startsWith('m:') || !map?.markerRect) return false;
  const id = ref.slice(2);
  const one = map.marker?.(id);
  const list = one ? [one] : (map.markersOfKey?.(id) ?? []);
  let n = 0;
  for (const m of list) {
    const r = map.markerRect(m);
    if (r) { out.push(Object.freeze({ x0: r.x0, z0: r.z0, x1: r.x1, z1: r.z1 })); n++; }
  }
  return n > 0;
}

/** Stages of the `areas` param: [{ refs, rects }] (frozen); warns about unknown refs */
function resolveStages(sc, areas) {
  const map = sc.world.map;
  const stages = [];
  const add = (refs) => {
    const rects = [];
    for (const ref of refs) if (!refRects(map, ref, rects)) sc.warn(`growCamp: map has no marker ${ref}`);
    if (rects.length) stages.push(Object.freeze({ refs: Object.freeze(refs.slice()), rects: Object.freeze(rects) }));
  };
  if (typeof areas === 'string') {
    const id = areas.startsWith('m:') ? areas.slice(2) : '';
    if (id && !map?.marker?.(id)) { // a letter: one stage per instance
      for (const m of map?.markersOfKey?.(id) ?? []) add([`m:${m.id}`]);
      if (!stages.length) sc.warn(`growCamp: map has no marker ${areas}`);
    } else add([areas]);
  } else if (Array.isArray(areas)) {
    for (const s of areas) add(Array.isArray(s) ? s : [s]);
  }
  return stages;
}

class Camp {
  constructor(sc, id, p, stages) {
    this.sc = sc;
    this.id = id;
    this.stages = stages;
    const mul = typeof p.lever === 'string' ? (Number(sc.diff?.[p.lever]) || 1) : 1;
    const minTicks = ticks(G.minInterval);
    this.interval = Math.max(minTicks, ticks((p.interval ?? G.interval) * mul));
    this.firstDelay = Math.max(minTicks, ticks((p.firstDelay ?? p.interval ?? G.interval) * mul));
    this.times = Array.isArray(p.times) ? Int32Array.from(p.times, (s) => ticks(s * mul)) : null;
    this.retry = Math.max(1, ticks(p.retry ?? G.retry));
    this.forceAfter = ticks(p.forceAfter ?? G.forceAfter);
    this.height = Number(p.height ?? G.height) || 0;
    this.rift = p.rift === true;
    this.blockers = sc.teams(p.blockers ?? '*');
    this.counter = typeof p.counter === 'string' ? p.counter : null;
    this.flag = typeof p.flag === 'string' ? p.flag : null;
    this.startTick = sc.world.tick;
    this.stage = 0;          // stages closed
    this.paused = false;
    this.pauseTick = -1;
    this.nextTick = stages.length ? this.startTick + this.#delayOf(0, this.startTick) : -1; // -1 = none (done / paused)
    this.remaining = 0;      // ticks to the due stage kept while paused
    this.waitSince = -1;     // tick the due stage started waiting for a free area
    this.forced = 0;         // stages closed by force
    this.rev = 0;            // UI revision → event `camp`
    this.evRev = -1;
    let code = stages.length;
    for (const s of stages) for (const r of s.rects) code = (code * 31 + Math.round(r.x0 + r.z0 * 7 + r.x1 * 13 + r.z1 * 17)) | 0;
    this.code = code;
    if (this.counter) sc.setCounter(this.counter, 0);
  }

  get done() { return this.stage >= this.stages.length; }
  get waiting() { return this.waitSince >= 0; }

  /** Ticks from `fromTick` to stage i */
  #delayOf(i, fromTick) {
    if (this.times && i < this.times.length) return Math.max(1, this.startTick + this.times[i] - fromTick);
    return i === 0 ? this.firstDelay : this.interval;
  }

  op(op, tick) {
    if (this.done) return;
    if (op === 'pause' && !this.paused) {
      this.paused = true;
      this.pauseTick = tick;
      this.remaining = this.nextTick >= 0 ? Math.max(1, this.nextTick - tick) : 1;
      this.nextTick = -1;
    } else if (op === 'resume' && this.paused) {
      this.paused = false;
      if (this.waitSince >= 0) this.waitSince += tick - this.pauseTick; // the waiting time does not run while paused
      this.pauseTick = -1;
      this.nextTick = tick + this.remaining;
    } else if (op === 'next') {
      if (this.paused) this.remaining = 1;
      else this.nextTick = tick; // due at the next update
    } else return;
    this.rev++;
  }

  update(tick) {
    if (this.nextTick < 0 || tick < this.nextTick) return;
    const stage = this.stages[this.stage];
    const force = this.waitSince >= 0 && tick - this.waitSince >= this.forceAfter;
    if (!force && this.#occupied(stage, false)) {
      if (this.waitSince < 0) { this.waitSince = tick; this.rev++; }
      this.nextTick = tick + Math.max(1, Math.min(this.retry, this.waitSince + this.forceAfter - tick));
      return;
    }
    this.#close(stage, force, tick);
  }

  #close(stage, force, tick) {
    const map = this.sc.world.map;
    for (const r of stage.rects) map?.blockArea?.(r, { rift: this.rift, height: this.height });
    if (force) { this.forced++; this.#occupied(stage, true); }
    this.stage++;
    this.waitSince = -1;
    this.nextTick = this.done ? -1 : tick + this.#delayOf(this.stage, tick);
    if (this.counter) this.sc.setCounter(this.counter, this.stage);
    if (this.done && this.flag) this.sc.setFlag(this.flag, true);
    this.rev++;
  }

  /** Is a ground unit of `blockers` in a rect of the stage? push: order every such unit out (no early exit) */
  #occupied(stage, push) {
    const world = this.sc.world;
    let found = false;
    for (let l = 0; l < MOBILE.length; l++) {
      const list = world[MOBILE[l]];
      if (!list) continue;
      for (let i = 0; i < list.length; i++) {
        const u = list[i];
        if (!isLive(u) || u.inside || u.airborne || u.isEntity || u.isStructure || !this.blockers.includes(u.team)) continue;
        const rad = u.radius ?? 0;
        const x = u.position.x;
        const z = u.position.z;
        for (let k = 0; k < stage.rects.length; k++) {
          const r = stage.rects[k];
          if (x < r.x0 - rad || x > r.x1 + rad || z < r.z0 - rad || z > r.z1 + rad) continue;
          if (!push) return true;
          found = true;
          this.#moveOut(u, r);
          break;
        }
      }
    }
    return found;
  }

  /** Orders a unit to the nearest point outside the rect (edge + G.pushCells cells), clamped to the map */
  #moveOut(u, r) {
    const world = this.sc.world;
    const x = u.position.x;
    const z = u.position.z;
    const d = G.pushCells * (world.map?.ascii?.cellSize ?? CELL) + (u.radius ?? 0);
    let best = x - r.x0; // ties: west, east, north, south (fixed order)
    let tx = r.x0 - d;
    let tz = z;
    if (r.x1 - x < best) { best = r.x1 - x; tx = r.x1 + d; tz = z; }
    if (z - r.z0 < best) { best = z - r.z0; tx = x; tz = r.z0 - d; }
    if (r.z1 - z < best) { tx = x; tz = r.z1 + d; }
    const h = world.map?.half;
    if (h > 0) { tx = Math.max(-h, Math.min(h, tx)); tz = Math.max(-h, Math.min(h, tz)); }
    OUT.set(tx, world.heightAt?.(tx, tz) ?? 0, tz);
    u.moveTo?.(OUT);
  }

  secondsLeft(tick) {
    if (this.done) return null;
    if (this.paused) return this.remaining / TICK_RATE;
    if (this.waitSince >= 0) return null;
    return this.nextTick < 0 ? null : Math.max(0, this.nextTick - tick) / TICK_RATE;
  }

  /** UI payload (allocates – events with listeners / snapshot only) */
  snapshot(tick) {
    const forceAt = this.waitSince >= 0 ? this.waitSince + this.forceAfter : -1;
    const pausedAt = this.paused ? this.pauseTick : tick;
    return {
      id: this.id, stage: this.stage, stages: this.stages.length, paused: this.paused, waiting: this.waiting, done: this.done,
      secondsLeft: this.secondsLeft(tick),
      forceIn: forceAt >= 0 ? Math.max(0, forceAt - pausedAt) / TICK_RATE : null,
      next: this.done ? NO_RECTS : this.stages[this.stage].rects,
    };
  }

  hashInto(mix) {
    for (let i = 0; i < this.id.length; i++) mix(this.id.charCodeAt(i));
    mix(this.code); mix(this.stage); mix(this.paused ? 1 : 0); mix(this.pauseTick); mix(this.nextTick); mix(this.remaining);
    mix(this.waitSince); mix(this.forced); mix(this.startTick); mix(this.interval); mix(this.firstDelay); mix(this.retry);
    mix(this.forceAfter); mix(this.times ? this.times.length : -1);
    if (this.times) for (let i = 0; i < this.times.length; i++) mix(this.times[i]);
  }
}

/** Scenario extension `k10grow` (sc.k10grow): the camps of the mission */
export class CampGrowth {
  /** @param {import('../Scenario.js').Scenario} sc */
  constructor(sc) {
    this.sc = sc;
    this.camps = [];       // start order
    this.byId = new Map(); // lookup only, never iterated
    this.disposed = false;
    sc.k10grow = this;
  }

  get(id) { return this.byId.get(id ?? DEFAULT_CAMP) ?? null; }

  /** Script growCamp: a new camp; null when the params are unusable */
  start(params) {
    const p = params ?? {};
    const id = typeof p.id === 'string' && p.id ? p.id : DEFAULT_CAMP;
    if (this.byId.has(id)) { this.sc.warn(`growCamp: camp "${id}" already started`); return null; }
    const stages = resolveStages(this.sc, p.areas);
    if (!stages.length) { this.sc.warn(`growCamp: camp "${id}" has no areas`); return null; }
    const camp = new Camp(this.sc, id, p, stages);
    this.camps.push(camp);
    this.byId.set(id, camp);
    return camp;
  }

  op(id, op) {
    const camp = this.get(id);
    if (!camp) { this.sc.warn(`growCamp: camp "${id ?? DEFAULT_CAMP}" not started`); return; }
    camp.op(op, this.sc.world.tick);
  }

  /** Every tick (start of Scenario.update): due stages, `camp` events */
  update(tick) {
    if (this.disposed) return;
    const sc = this.sc;
    for (let i = 0; i < this.camps.length; i++) {
      const c = this.camps[i];
      c.update(tick);
      if (c.evRev !== c.rev) {
        c.evRev = c.rev;
        if (sc.events?.wants('camp')) sc.emit('camp', c.snapshot(tick));
      }
    }
  }

  snapshot() { return this.camps.map((c) => c.snapshot(this.sc.world.tick)); }

  hashInto(mix) {
    mix(HASH_SEED);
    mix(this.camps.length);
    for (let i = 0; i < this.camps.length; i++) this.camps[i].hashInto(mix);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.camps.length = 0;
    this.byId.clear();
    if (this.sc.k10grow === this) this.sc.k10grow = null;
  }
}

registerScenarioExtension(EXT, (sc) => (usesGrow(sc.def) ? new CampGrowth(sc) : null));

// ---------- script / action / condition ----------

/** Script `growCamp`: starts the camp in the extension (the state lives there; the script keeps only whether it started) */
class GrowCampScript {
  constructor() { this.started = false; }

  init(sc, params) {
    if (!sc.k10grow) { sc.warn('growCamp: k10grow extension missing (import k10/index.js before new Scenario)'); return; }
    this.started = sc.k10grow.start(params) !== null;
  }

  hash(mix) { mix(this.started ? 1 : 0); }
}

if (!getScript(NAME)) registerScript(NAME, GrowCampScript);

const checkCamp = (n, ctx, path) => {
  if (n.camp !== undefined && (typeof n.camp !== 'string' || !n.camp)) ctx.error(`${path}.camp: camp id expected`);
};
const isCount = (v) => Number.isInteger(v) && v >= 0;

registerAction('growCamp', {
  compile(a, ctx, path) {
    checkCamp(a, ctx, path);
    if (!OPS.includes(a.op)) ctx.error(`${path}.op: "${a.op}" (${OPS.join(' | ')})`);
  },
  run(sc, a) {
    if (!sc.k10grow) { sc.warn('growCamp: k10grow extension missing'); return; }
    sc.k10grow.op(a.camp ?? DEFAULT_CAMP, a.op);
  },
});

registerCondition('campStage', {
  compile(c, ctx, path) {
    checkCamp(c, ctx, path);
    if (c.atLeast !== undefined && !isCount(c.atLeast)) ctx.error(`${path}.atLeast: integer ≥ 0 expected`);
    if (c.atMost !== undefined && !isCount(c.atMost)) ctx.error(`${path}.atMost: integer ≥ 0 expected`);
    if (c.done !== undefined && typeof c.done !== 'boolean') ctx.error(`${path}.done: true / false expected`);
    if (c.waiting !== undefined && typeof c.waiting !== 'boolean') ctx.error(`${path}.waiting: true / false expected`);
    if (c.atLeast === undefined && c.atMost === undefined && c.done === undefined && c.waiting === undefined) {
      ctx.error(`${path}: atLeast, atMost, done or waiting expected`);
    }
    hide(c, '_camp', c.camp ?? DEFAULT_CAMP);
  },
  evaluate(sc, c) {
    const camp = sc.k10grow?.byId.get(c._camp ?? c.camp ?? DEFAULT_CAMP);
    if (!camp) return false; // not started yet
    if (c.atLeast !== undefined && camp.stage < c.atLeast) return false;
    if (c.atMost !== undefined && camp.stage > c.atMost) return false;
    if (c.done !== undefined && camp.done !== c.done) return false;
    if (c.waiting !== undefined && camp.waiting !== c.waiting) return false;
    return true;
  },
});
