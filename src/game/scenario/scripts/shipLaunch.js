// Steel Men – [K5-W3] script `shipLaunch` (LAUNCH, DESIGN kap. 5, M6 "Exodus", Z1): ships on the ramps lift off one by one.
// Started by the action { "type": "script", "name": "shipLaunch", "params": { … } }. Params:
//   at        marker reference whose instances are the ramps ('m:r' → r1, r2, r3 … in index order; required)
//   first     seconds from the script start to the first launch (default 0)
//   interval  seconds between launches (default MECHANICS.launchIntervalSeconds)
//   tag       optional: the live unit / entity with this scenario tag nearest to the ramp point (within `radius`) is removed
//   radius    search radius for `tag` in world units (default MECHANICS.launchTagRadius)
//   explode   true = the tagged unit is destroyed with its explosion (default false: an entity leaves quietly)
//   counter   scenario counter, +1 per launch (default 'launched');  flag: optional flag set true after the last launch
//   fxSeconds duration of the lift-off effect reported to the UI (default MECHANICS.launchFxSeconds)
// Every launch emits `shipLaunch { index, x, z, seconds, total, nextSeconds }` (seconds = effect duration, nextSeconds = until
// the next launch, -1 after the last). Seconds → ticks once in init; time = world.tick only; no allocation per tick.
import { registerScript, getScript } from './index.js';
import * as cfg from '../../../config.js';

const NAME = 'shipLaunch';
const DEFAULT_INTERVAL_SECONDS = 20; // fallback of MECHANICS.launchIntervalSeconds
const DEFAULT_TAG_RADIUS = 40;       // fallback of MECHANICS.launchTagRadius (world units)
const DEFAULT_FX_SECONDS = 8;        // fallback of MECHANICS.launchFxSeconds
const DEFAULT_COUNTER = 'launched';
const SCRATCH = []; // tagged units (scripts run one after another, never re-entrant)

const toTicks = (s) => Math.max(0, Math.round((Number(s) || 0) * (cfg.SIM?.tickRate ?? 30)));

export class ShipLaunch {
  constructor() {
    this.xs = null;      // Float64Array ramp points (index order of the marker instances)
    this.zs = null;
    this.total = 0;
    this.next = 0;       // index of the next launch
    this.nextTick = 0;
    this.interval = 1;
    this.done = true;
    this.p = null;
    this.tagRef = null;
    this.radius2 = 0;
    this.fxSeconds = 0;
    this.counter = DEFAULT_COUNTER;
  }

  init(sc, params) {
    const p = params ?? {};
    this.p = p;
    const points = typeof p.at === 'string' ? sc.points(p.at) : [];
    if (!points.length) { sc.warn(`shipLaunch: no ramp points for "${p.at}" (param "at")`); return; }
    this.total = points.length;
    this.xs = new Float64Array(this.total);
    this.zs = new Float64Array(this.total);
    for (let i = 0; i < this.total; i++) { this.xs[i] = points[i].x; this.zs[i] = points[i].z; }
    this.interval = Math.max(1, toTicks(p.interval ?? cfg.MECHANICS?.launchIntervalSeconds ?? DEFAULT_INTERVAL_SECONDS));
    this.nextTick = sc.world.tick + toTicks(p.first ?? 0);
    this.tagRef = p.tag ? `tag:${p.tag}` : null;
    const r = Number(p.radius ?? cfg.MECHANICS?.launchTagRadius ?? DEFAULT_TAG_RADIUS) || 0;
    this.radius2 = r * r;
    this.fxSeconds = Number(p.fxSeconds ?? cfg.MECHANICS?.launchFxSeconds ?? DEFAULT_FX_SECONDS) || 0;
    this.counter = p.counter ?? DEFAULT_COUNTER;
    this.done = false;
    if (this.nextTick <= sc.world.tick) this.update(sc); // first: 0 → the first ship lifts off right away
  }

  update(sc) {
    if (this.done || sc.world.tick < this.nextTick) return;
    const i = this.next++;
    const x = this.xs[i];
    const z = this.zs[i];
    if (this.tagRef) this.#removeTagged(sc, x, z);
    sc.setCounter(this.counter, (sc.counters[this.counter] ?? 0) + 1);
    const last = this.next >= this.total;
    if (sc.events.wants('shipLaunch')) {
      const rate = cfg.SIM?.tickRate ?? 30;
      sc.emit('shipLaunch', { index: i, x, z, seconds: this.fxSeconds, total: this.total, nextSeconds: last ? -1 : this.interval / rate });
    }
    if (last) {
      this.done = true;
      if (this.p.flag) sc.setFlag(this.p.flag, true);
    } else this.nextTick += this.interval;
  }

  /** Removes the live tagged unit nearest to (x, z) within the radius (ties: lower eid – the list is in eid order) */
  #removeTagged(sc, x, z) {
    SCRATCH.length = 0;
    sc.collectUnits(this.tagRef, SCRATCH);
    let best = null;
    let bestD = this.radius2;
    for (let k = 0; k < SCRATCH.length; k++) {
      const u = SCRATCH[k];
      const dx = u.position.x - x;
      const dz = u.position.z - z;
      const d = dx * dx + dz * dz;
      if (d <= bestD && (best === null || d < bestD)) { best = u; bestD = d; }
    }
    SCRATCH.length = 0;
    if (!best) { sc.warn(`shipLaunch: no ${this.tagRef} near ramp (${x.toFixed(0)}, ${z.toFixed(0)})`); return; }
    if (best.isEntity && typeof best.destroy === 'function') best.destroy({ explode: this.p.explode === true });
    else sc.destroyUnit(best);
  }

  hash(mix) {
    mix(this.done ? 1 : 0);
    mix(this.total);
    mix(this.next);
    mix(this.nextTick);
    mix(this.interval);
    const tag = this.tagRef ?? '';
    for (let i = 0; i < tag.length; i++) mix(tag.charCodeAt(i));
    mix(tag.length);
    mix(Math.round(this.radius2));
    mix(this.p?.explode === true ? 1 : 0);
  }
}

// Registered by importing this file (k5/index.js); idempotent. Never import this file from scripts/index.js (cycle).
if (!getScript(NAME)) registerScript(NAME, ShipLaunch);
