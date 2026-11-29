// Steel Men – [K8-W1] FLOOD: script `floodBridge` – footbridges / fords that flood in cycles (docs/notes/k8-w1.md).
//   { "type": "script", "name": "floodBridge", "params": { "zones": ["m:f1", "m:f2"], "period": 40, "warn": 5,
//     "flooded": 15, "mode": "alternate", "damage": 0 } }
// Params (seconds):
//   id          name of the instance (default 'flood'; op 'stop' finds it, '*' = every flood)
//   op          'start' (default) | 'stop' (drains the zones of the running instance `id` and ends it)
//   zones       marker instances ('m:f1', 'f1') or a marker letter ('m:f' = every instance), string or array
//   period      one cycle of a zone: dry → warning → flooded (dry = period − warn − flooded, at least one tick)
//   warn        warning before the water comes (still passable)
//   flooded     time under water: the zone rect is an obstacle for pathfinding / collisions (units standing there are
//               pushed to the nearest free cell by the NavGrid, as with a closed gate)
//   mode        'alternate' (zone k starts its first cycle k·period/n later; flooded is clamped to period/n so the
//               flooded windows never overlap = one zone always passable) | 'together' (all zones in step)
//   delay       seconds before the first cycle (all dry)
//   damage      damage per second to ground units standing in a flooded zone (0 = only pushed out); damageType
//               'physical' (default) | 'energy'; airborne units are never hit
//   hover       true = a flooded zone is a rift for the NavGrid (hover / air units cross it); default false (nobody)
//   flag        optional flag: true while at least one zone is flooded
//   stopFlag    optional flag: the flood ends (zones dry) once it is true
// Flags `flood:<markerId>` = true while that zone is flooded (conditions `flag`). Event `flood { zone, phase, secondsLeft,
// id, x0, z0, x1, z1 }` at every phase change (zone = 'm:<markerId>'; the rect is for the UI overlay).
// Deterministic: phases are a function of world.tick (no rng), units in eid order, the whole state is hashed.
// Push-out: on entering the flood and then once a second while flooded, every live ground unit in the zone that is not
// already walking (order type 'move') gets a move order just past the nearest zone edge (radius + FLOOD_PUSH_MARGIN);
// the NavGrid moves a blocked target to the nearest free spot. Units in eid order, one allocation per order (moveTo clone).
import * as THREE from 'three';
import { isLive } from '../Zones.js';
import { canCrossRift } from '../../Movement.js';
import * as cfg from '../../../config.js';

export const FLOOD_SCRIPT = 'floodBridge';
const TICK_RATE = cfg.SIM?.tickRate ?? 30;
// defaults = config.js MECHANICS (one source; the params of the mission override them)
const DEF_PERIOD = cfg.MECHANICS.floodPeriodSeconds;
const DEF_WARN = cfg.MECHANICS.floodWarnSeconds;
const DEF_FLOODED = cfg.MECHANICS.floodFloodedSeconds;
// structural minimum (not a balance value): dry and flooded last at least one tick, so a cycle has dry + warning + flooded
const MIN_PHASE_TICKS = 1;
const FLOOD_PUSH_MARGIN = cfg.MECHANICS.floodPushMargin ?? 6;
const _push = new THREE.Vector3();

export const PHASE_DRY = 'dry';
export const PHASE_WARNING = 'warning';
export const PHASE_FLOODED = 'flooded';
const PHASES = [PHASE_DRY, PHASE_WARNING, PHASE_FLOODED];
const DRY = 0, WARNING = 1, FLOODED = 2;

const MOBILE_LISTS = ['mechs', 'vehicles', 'crews'];
const SCRATCH = []; // scripts run one after another, never re-entrant
const NO_SHAPES = Object.freeze([]);

const sec = (v, d) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : d);
const ticksOf = (s) => Math.max(0, Math.round(s * TICK_RATE));

function hashText(mix, s) {
  mix(s.length);
  for (let i = 0; i < s.length; i++) mix(s.charCodeAt(i));
}

/** Marker list of the zones param on the current map: [{ id, rect }] in param order (instances of a letter by map order) */
function resolveZones(sc, zones) {
  const map = sc.world?.map;
  const out = [];
  const list = Array.isArray(zones) ? zones : (zones == null ? [] : [zones]);
  for (const raw of list) {
    if (typeof raw !== 'string' || !raw) continue;
    const id = raw.startsWith('m:') ? raw.slice(2) : raw;
    const one = id ? map?.marker?.(id) : null;
    const ms = one ? [one] : (id ? map?.markersOfKey?.(id) ?? [] : []);
    if (!ms.length) { sc.warn(`floodBridge: zone "${raw}" – no such marker on the map`); continue; }
    for (const m of ms) {
      if (out.some((z) => z.id === m.id)) continue;
      const r = map.markerRect(m);
      if (r && Number.isFinite(r.x0)) out.push({ id: m.id, rect: { x0: r.x0, z0: r.z0, x1: r.x1, z1: r.z1 } });
    }
  }
  return out;
}

export class FloodBridge {
  constructor() {
    this.id = 'flood';
    this.done = false;
    this.zones = [];          // [{ id, ref, rect, shape }]
    this.phase = null;        // Int8Array: current phase per zone (-1 = not reported yet)
    this.shapes = [];         // flooded zone shapes – the NavGrid source (same array, changed at phase changes only)
    this.removeSource = null;
    this.startTick = 0;
    this.delayT = 0;
    this.periodT = 1;
    this.warnT = 0;
    this.floodT = 0;
    this.dryT = 1;
    this.shift = null;        // Int32Array: start offset per zone (alternate)
    this.damage = 0;
    this.damageType = 'physical';
    this.hover = false;
    this.flag = null;
    this.stopFlag = null;
    this.anyFlooded = false;
  }

  init(sc, p = {}) {
    this.id = typeof p.id === 'string' && p.id ? p.id : 'flood';
    if (p.op === 'stop') { this.done = true; this.#stopOthers(sc); return; }
    for (const s of sc.scripts) { // a second start of the same id is ignored (data error, not a crash)
      if (s.inst !== this && s.inst instanceof FloodBridge && !s.inst.done && s.inst.id === this.id) {
        sc.warn(`floodBridge "${this.id}" already running`);
        this.done = true;
        return;
      }
    }
    this.zones = resolveZones(sc, p.zones);
    const n = this.zones.length;
    if (!n) { sc.warn('floodBridge: no zones'); this.done = true; return; }
    this.periodT = Math.max(3 * MIN_PHASE_TICKS, ticksOf(sec(p.period, DEF_PERIOD)));
    this.warnT = Math.min(ticksOf(sec(p.warn, DEF_WARN)), this.periodT - 2 * MIN_PHASE_TICKS);
    const alternate = p.mode !== 'together';
    const slot = alternate ? Math.floor(this.periodT / n) : this.periodT;
    this.floodT = Math.max(MIN_PHASE_TICKS,
      Math.min(ticksOf(sec(p.flooded, DEF_FLOODED)), slot, this.periodT - this.warnT - MIN_PHASE_TICKS));
    this.dryT = this.periodT - this.warnT - this.floodT;
    this.delayT = ticksOf(sec(p.delay, 0));
    this.shift = new Int32Array(n);
    if (alternate) for (let k = 0; k < n; k++) this.shift[k] = Math.round((k * this.periodT) / n);
    this.damage = Math.max(0, Number(p.damage) || 0);
    this.damageType = p.damageType === 'energy' ? 'energy' : 'physical';
    this.hover = p.hover === true;
    this.flag = typeof p.flag === 'string' && p.flag ? p.flag : null;
    this.stopFlag = typeof p.stopFlag === 'string' && p.stopFlag ? p.stopFlag : null;
    for (const z of this.zones) {
      const r = z.rect;
      z.ref = `m:${z.id}`;
      z.shape = { x: (r.x0 + r.x1) / 2, z: (r.z0 + r.z1) / 2, halfX: (r.x1 - r.x0) / 2, halfZ: (r.z1 - r.z0) / 2, owner: this };
      if (this.hover) z.shape.rift = true;
    }
    this.phase = new Int8Array(n).fill(-1);
    this.startTick = sc.world.tick;
    const nav = sc.world?.nav;
    if (nav?.addObstacleSource) this.removeSource = nav.addObstacleSource(() => (this.done ? NO_SHAPES : this.shapes));
    else sc.warn('floodBridge: world.nav missing – zones never block');
  }

  #stopOthers(sc) {
    for (const s of sc.scripts) {
      const o = s.inst;
      if (o !== this && o instanceof FloodBridge && !o.done && (this.id === '*' || o.id === this.id)) o.stop(sc);
    }
  }

  /** Ends the flood: every zone dry (passable), flags cleared, events sent */
  stop(sc) {
    if (this.done) return;
    for (let k = 0; k < this.zones.length; k++) if (this.phase[k] !== DRY) this.#enter(sc, k, DRY, 0);
    this.shapes.length = 0;
    this.#setAny(sc, false);
    this.done = true;
    this.removeSource?.(); // the NavGrid stops calling this source at once (bumps nav.version: units re-plan)
    this.removeSource = null;
  }

  /** Phase (DRY / WARNING / FLOODED) and ticks left of zone k at `tick`; into = ticks already flooded */
  #state(k, tick) {
    const local = tick - this.startTick - this.delayT - this.shift[k];
    if (local < 0) return { ph: DRY, left: -local + this.dryT, into: 0 };
    const pos = local % this.periodT;
    if (pos < this.dryT) return { ph: DRY, left: this.dryT - pos, into: 0 };
    if (pos < this.dryT + this.warnT) return { ph: WARNING, left: this.dryT + this.warnT - pos, into: 0 };
    return { ph: FLOODED, left: this.periodT - pos, into: pos - this.dryT - this.warnT };
  }

  update(sc) {
    if (this.done) return;
    if (this.stopFlag !== null && sc.flags[this.stopFlag] === true) { this.stop(sc); return; }
    const tick = sc.world.tick;
    let changed = false;
    for (let k = 0; k < this.zones.length; k++) {
      // inline #state without the object (hot path: every tick)
      const local = tick - this.startTick - this.delayT - this.shift[k];
      let ph = DRY, left, into = 0;
      if (local < 0) left = -local + this.dryT;
      else {
        const pos = local % this.periodT;
        if (pos < this.dryT) left = this.dryT - pos;
        else if (pos < this.dryT + this.warnT) { ph = WARNING; left = this.dryT + this.warnT - pos; }
        else { ph = FLOODED; left = this.periodT - pos; into = pos - this.dryT - this.warnT; }
      }
      if (ph !== this.phase[k]) {
        if ((ph === FLOODED) !== (this.phase[k] === FLOODED)) changed = true;
        this.#enter(sc, k, ph, left);
      }
      if (ph === FLOODED && this.damage > 0 && into > 0 && into % TICK_RATE === 0) this.#damageZone(sc, this.zones[k].rect);
    }
    if (changed) this.#rebuildShapes(sc);
    // push-out after the shapes are current: at the first flooded tick (into 0) and once a second after it
    for (let k = 0; k < this.zones.length; k++) {
      if (this.phase[k] !== FLOODED) continue;
      const local = tick - this.startTick - this.delayT - this.shift[k];
      const into = (local % this.periodT) - this.dryT - this.warnT;
      if (into % TICK_RATE === 0) this.#pushZone(sc, this.zones[k].rect);
    }
  }

  /** Live ground units standing in the rect (eid order) into SCRATCH; skipHover: units that may cross rifts stay out */
  #collect(world, r, skipHover) {
    SCRATCH.length = 0;
    for (let l = 0; l < MOBILE_LISTS.length; l++) {
      const list = world[MOBILE_LISTS[l]];
      for (let i = 0; i < list.length; i++) {
        const u = list[i];
        if (!isLive(u) || u.inside || u.airborne) continue;
        const x = u.position.x, z = u.position.z;
        if (x < r.x0 || x > r.x1 || z < r.z0 || z > r.z1) continue;
        if (skipHover && canCrossRift(u)) continue;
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
  }

  /** Move order out of the flooded rect (nearest edge) for every unit standing in it that is not already walking */
  #pushZone(sc, r) {
    const world = sc.world;
    this.#collect(world, r, this.hover);
    for (let i = 0; i < SCRATCH.length; i++) {
      const u = SCRATCH[i];
      if (u.order?.type === 'move' || typeof u.moveTo !== 'function') continue;
      const x = u.position.x, z = u.position.z;
      const off = (u.radius ?? 0) + FLOOD_PUSH_MARGIN;
      // nearest edge; fixed tie order (west, east, north, south) keeps every client on the same side
      let tx = r.x0 - off, tz = z, best = x - r.x0;
      if (r.x1 - x < best) { best = r.x1 - x; tx = r.x1 + off; tz = z; }
      if (z - r.z0 < best) { best = z - r.z0; tx = x; tz = r.z0 - off; }
      if (r.z1 - z < best) { tx = x; tz = r.z1 + off; }
      u.moveTo(_push.set(tx, world.heightAt?.(tx, tz) ?? 0, tz));
    }
    SCRATCH.length = 0;
  }

  #enter(sc, k, ph, left) {
    const z = this.zones[k];
    const was = this.phase[k];
    this.phase[k] = ph;
    if ((was === FLOODED) !== (ph === FLOODED) || was === -1) sc.setFlag(`flood:${z.id}`, ph === FLOODED);
    if (sc.events?.wants?.('flood') ?? true) {
      const r = z.rect;
      sc.emit('flood', {
        zone: z.ref, phase: PHASES[ph], secondsLeft: left / TICK_RATE, id: this.id, x0: r.x0, z0: r.z0, x1: r.x1, z1: r.z1,
      });
    }
  }

  #rebuildShapes(sc) {
    this.shapes.length = 0;
    for (let k = 0; k < this.zones.length; k++) if (this.phase[k] === FLOODED) this.shapes.push(this.zones[k].shape);
    this.#setAny(sc, this.shapes.length > 0);
  }

  #setAny(sc, any) {
    if (any === this.anyFlooded) return;
    this.anyFlooded = any;
    if (this.flag !== null) sc.setFlag(this.flag, any);
  }

  /** Damage to the live ground units standing in the rect, eid order */
  #damageZone(sc, r) {
    this.#collect(sc.world, r, false);
    for (let i = 0; i < SCRATCH.length; i++) sc.damageUnit(SCRATCH[i], this.damage, this.damageType);
    SCRATCH.length = 0;
  }

  hash(mix) {
    hashText(mix, this.id);
    mix(this.done ? 1 : 0);
    mix(this.startTick); mix(this.delayT); mix(this.periodT); mix(this.warnT); mix(this.floodT);
    mix(Math.round(this.damage * 1000));
    mix(this.zones.length);
    for (let k = 0; k < this.zones.length; k++) { hashText(mix, this.zones[k].id); mix(this.phase[k]); mix(this.shift[k]); }
    mix(this.shapes.length);
  }

  /** UI state (allocates – UI only) */
  snapshot(tick) {
    return {
      id: this.id,
      zones: this.zones.map((z, k) => {
        const s = this.done ? { ph: DRY, left: 0 } : this.#state(k, tick);
        return { zone: z.ref, phase: PHASES[s.ph], secondsLeft: s.left / TICK_RATE, ...z.rect };
      }),
    };
  }

  dispose() {
    this.removeSource?.();
    this.removeSource = null;
    this.shapes.length = 0;
    this.done = true;
  }
}

/** UI: zones of every running flood (allocates) – [{ zone, phase, secondsLeft, id, x0, z0, x1, z1 }] */
export function floodSnapshot(sc) {
  const out = [];
  if (!sc?.scripts) return out;
  const tick = sc.world?.tick ?? 0;
  for (const s of sc.scripts) {
    if (!(s.inst instanceof FloodBridge) || s.inst.done) continue;
    const snap = s.inst.snapshot(tick);
    for (const z of snap.zones) out.push({ ...z, id: snap.id });
  }
  return out;
}
