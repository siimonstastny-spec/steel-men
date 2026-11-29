// Steel Men – [K8-W1] script `artillerySalvo` (ARTY, DESIGN kap. 5; Venus V12 eruptions, Earth Z10 batteries).
// Warning circles appear, `warn` seconds later everything inside them takes damage; repeats every `interval` seconds while
// at least one battery lives (without `batteries`: until stopped or the mission ends). Contract: docs/notes/k8-interfaces.md,
// API for missions: docs/notes/k8-arty.md. Started by { "type": "script", "name": "artillerySalvo", "params": { … } }:
//   id          salvo id (events, stop; default 'artillerySalvo'); a second start with the id of a running salvo is ignored
//   op          'start' (default) | 'stop' – stop ends the running salvo(s) with this id ('*' = all), a landing salvo is cancelled
//   targets     'm:r' (marker instances in index order, one after another) | unit reference ('@players', '@enemies', side id,
//               'tag:x', '@hero', 'wave:x', 'entity:x') = a live unit picked by world.rng | { x, z } (required)
//   batteries   optional unit reference ('tag:battery'); the salvo ends once none of them lives (checked every CHECK_TICKS)
//   batterySides optional side reference: only batteries owned by these sides count (a captured battery falls silent)
//   radius      circle radius in world units;  warn: s from the circle to the impact;  interval: s between two salvo starts
//               (at least warn + 1 tick: salvos never overlap);  first: s from the script start to the first circle (0)
//   damage      per unit in a circle;  damageType 'physical' (default) | 'energy';  salvo: circles per salvo (1..MAX_SALVO)
//   spread      ± world units of a square scatter around the target (world.rng; 0 = exact)
//   sides       side reference that takes damage ('*' default – friendly fire too);  hitStructures: true;  hitEntities: false
//   counter     optional scenario counter, +1 per landed circle;  flag: optional flag set true when the salvo ends
//   stopFlag    optional flag: the salvo ends once it is true
// Events (sc.emit, payload only when wanted): artyWarn { id, index, x, z, r, seconds, salvo }, artyHit { id, index, x, z, r,
// hits }, artyEnd { id, reason: 'stop'|'flag'|'batteries', cancelled }. UI after a restore: artySnapshot(sc).
// Determinism: time = world.tick only, randomness = world.rng only, damage in eid order; no allocation per tick
// (typed arrays, module scratch array); the whole state is hashed. Save / restore = replay (like K5).
import { isLive } from '../Zones.js';
import * as cfg from '../../../config.js';

export const ARTY_SCRIPT = 'artillerySalvo';
const TICK_RATE = cfg.SIM?.tickRate ?? 30;
// defaults = config.js MECHANICS (one source; the params of the mission override them)
const DEFAULT_RADIUS = cfg.MECHANICS.artyRadius;                    // world units
const DEFAULT_WARN_SECONDS = cfg.MECHANICS.artyWarnSeconds;
const DEFAULT_INTERVAL_SECONDS = cfg.MECHANICS.artyIntervalSeconds;
const DEFAULT_DAMAGE = cfg.MECHANICS.artyDamage;
const DEFAULT_DAMAGE_TYPE = cfg.MECHANICS.artyDamageType;
const MAX_SALVO = 16;                 // circles per salvo (typed array size)
const CHECK_TICKS = 10;               // battery check period while no salvo is landing
const UNIT_LISTS = ['mechs', 'vehicles', 'crews', 'structures'];
const MOBILE_LISTS = 3;               // the first three lists: random targets never pick buildings
const MODE_POINTS = 1;
const MODE_UNITS = 2;                 // tag / hero / wave / entity reference → sc.collectUnits
const MODE_TEAMS = 3;                 // side reference → mobile units of those teams
const OP_START = 1;
const OP_STOP = 2;
const SCRATCH = [];                   // scripts run one after another, never re-entrant

const toTicks = (s) => Math.max(0, Math.round((Number(s) || 0) * TICK_RATE));
const num = (v, def) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : def);
const mechCfg = () => cfg.MECHANICS ?? {};

function teamMask(sc, ref) {
  const m = new Uint8Array(Math.max(1, sc.teamCount | 0));
  for (const t of sc.teams(ref ?? '*')) if (t >= 0 && t < m.length) m[t] = 1;
  return m;
}

function maskBits(m) {
  if (!m) return -1;
  let bits = 0;
  for (let i = 0; i < m.length && i < 31; i++) if (m[i] === 1) bits |= 1 << i;
  return bits;
}

function hashText(mix, s) {
  const v = String(s ?? '');
  for (let i = 0; i < v.length; i++) mix(v.charCodeAt(i));
  mix(v.length);
}

function targetMode(ref) {
  if (ref && typeof ref === 'object') return Number.isFinite(Number(ref.x)) && Number.isFinite(Number(ref.z)) ? MODE_POINTS : 0;
  if (typeof ref !== 'string' || !ref) return 0;
  if (ref.startsWith('m:') || ref.startsWith('start')) return MODE_POINTS;
  if (ref.startsWith('tag:') || ref.startsWith('@hero') || ref.startsWith('wave:') || ref.startsWith('entity:')) return MODE_UNITS;
  return MODE_TEAMS;
}

export class ArtillerySalvo {
  constructor() {
    this.id = ARTY_SCRIPT;
    this.op = OP_START;
    this.done = true;
    this.mode = 0;
    this.targetRef = null;
    this.ptX = null;           // Float64Array target points (MODE_POINTS)
    this.ptZ = null;
    this.ptN = 0;
    this.cursor = 0;           // next point index (MODE_POINTS)
    this.targetTeams = null;   // Uint8Array (MODE_TEAMS)
    this.batteries = null;
    this.batteryTeams = null;  // Uint8Array or null (= any owner)
    this.radius = 0;
    this.r2 = 0;
    this.warn = 1;             // ticks
    this.interval = 2;         // ticks
    this.damage = 0;
    this.damageType = DEFAULT_DAMAGE_TYPE;
    this.salvo = 1;
    this.spread = 0;
    this.hitTeams = null;      // Uint8Array
    this.hitStructures = true;
    this.hitEntities = false;
    this.counter = null;
    this.flag = null;
    this.stopFlag = null;
    this.nextWarn = 0;         // tick of the next circle(s)
    this.hitTick = -1;         // tick of the landing salvo (-1 = none)
    this.pending = 0;          // circles waiting for the impact
    this.cx = new Float64Array(MAX_SALVO);
    this.cz = new Float64Array(MAX_SALVO);
    this.salvos = 0;           // salvos started
  }

  init(sc, params) {
    const p = params ?? {};
    const m = mechCfg();
    this.id = String(p.id ?? ARTY_SCRIPT);
    if (p.op === 'stop') {
      this.op = OP_STOP;
      let n = 0;
      for (const s of sc.scripts) {
        const o = s.inst;
        if (o === this || !(o instanceof ArtillerySalvo) || o.done || o.op !== OP_START) continue;
        if (this.id === '*' || o.id === this.id) { o.stop(sc, 'stop'); n++; }
      }
      if (!n) sc.warn(`artillerySalvo: stop "${this.id}" – no running salvo`);
      return;
    }
    for (const s of sc.scripts) {
      const o = s.inst;
      if (o !== this && o instanceof ArtillerySalvo && !o.done && o.op === OP_START && o.id === this.id) {
        sc.warn(`artillerySalvo: "${this.id}" already running – start ignored`);
        return;
      }
    }
    this.mode = targetMode(p.targets);
    if (!this.mode) { sc.warn(`artillerySalvo "${this.id}": bad or missing "targets"`); return; }
    this.targetRef = p.targets;
    if (this.mode === MODE_POINTS) {
      const pts = sc.points(p.targets);
      if (!pts.length) { sc.warn(`artillerySalvo "${this.id}": no points for targets ${JSON.stringify(p.targets)}`); return; }
      this.ptN = pts.length;
      this.ptX = new Float64Array(this.ptN);
      this.ptZ = new Float64Array(this.ptN);
      for (let i = 0; i < this.ptN; i++) { this.ptX[i] = pts[i].x; this.ptZ[i] = pts[i].z; }
    } else if (this.mode === MODE_TEAMS) this.targetTeams = teamMask(sc, p.targets);
    this.batteries = typeof p.batteries === 'string' && p.batteries ? p.batteries : null;
    this.batteryTeams = this.batteries && p.batterySides != null ? teamMask(sc, p.batterySides) : null;
    this.radius = Math.max(0, num(p.radius, num(m.artyRadius, DEFAULT_RADIUS)));
    this.r2 = this.radius * this.radius;
    this.warn = Math.max(1, toTicks(num(p.warn, num(m.artyWarnSeconds, DEFAULT_WARN_SECONDS))));
    this.interval = Math.max(this.warn + 1, toTicks(num(p.interval, num(m.artyIntervalSeconds, DEFAULT_INTERVAL_SECONDS))));
    this.damage = Math.max(0, num(p.damage, num(m.artyDamage, DEFAULT_DAMAGE)));
    this.damageType = p.damageType === 'energy' || p.damageType === 'physical' ? p.damageType : (m.artyDamageType ?? DEFAULT_DAMAGE_TYPE);
    this.salvo = Math.max(1, Math.min(MAX_SALVO, Math.round(num(p.salvo, 1))));
    this.spread = Math.max(0, num(p.spread, 0));
    this.hitTeams = teamMask(sc, p.sides ?? '*');
    this.hitStructures = p.hitStructures !== false;
    this.hitEntities = p.hitEntities === true;
    this.counter = typeof p.counter === 'string' && p.counter ? p.counter : null;
    this.flag = typeof p.flag === 'string' && p.flag ? p.flag : null;
    this.stopFlag = typeof p.stopFlag === 'string' && p.stopFlag ? p.stopFlag : null;
    this.nextWarn = sc.world.tick + toTicks(num(p.first, 0));
    this.done = false;
    if (this.nextWarn <= sc.world.tick) this.update(sc); // first: 0 → circles right away
  }

  update(sc) {
    if (this.done) return;
    const tick = sc.world.tick;
    if (this.stopFlag !== null && sc.flags[this.stopFlag] === true) { this.stop(sc, 'flag'); return; }
    if (this.pending > 0) {
      if (tick >= this.hitTick) this.#impact(sc);
      else return;
    }
    if (tick >= this.nextWarn) this.#startSalvo(sc, tick);
    else if (this.batteries !== null && tick % CHECK_TICKS === 0 && !this.#batteriesAlive(sc)) this.stop(sc, 'batteries');
  }

  /** Ends the salvo (a landing one is cancelled) */
  stop(sc, reason) {
    if (this.done) return;
    const cancelled = this.pending > 0;
    this.pending = 0;
    this.hitTick = -1;
    this.done = true;
    if (this.flag !== null) sc.setFlag(this.flag, true);
    if (sc.events.wants('artyEnd')) sc.emit('artyEnd', { id: this.id, reason, cancelled });
  }

  #startSalvo(sc, tick) {
    if (this.batteries !== null && !this.#batteriesAlive(sc)) { this.stop(sc, 'batteries'); return; }
    this.nextWarn = tick + this.interval;
    let n = 0;
    for (let k = 0; k < this.salvo; k++) if (this.#pickTarget(sc, n)) n++;
    if (n === 0) return; // nobody to aim at: try again next interval
    this.pending = n;
    this.hitTick = tick + this.warn;
    this.salvos++;
    if (sc.events.wants('artyWarn')) {
      const seconds = this.warn / TICK_RATE;
      for (let k = 0; k < n; k++) {
        sc.emit('artyWarn', { id: this.id, index: k, x: this.cx[k], z: this.cz[k], r: this.radius, seconds, salvo: this.salvos });
      }
    }
  }

  /** Writes the next target into circle slot k; false = no target */
  #pickTarget(sc, k) {
    let x = 0;
    let z = 0;
    if (this.mode === MODE_POINTS) {
      const i = this.cursor % this.ptN;
      this.cursor = (this.cursor + 1) % this.ptN;
      x = this.ptX[i];
      z = this.ptZ[i];
    } else {
      SCRATCH.length = 0;
      if (this.mode === MODE_UNITS) sc.collectUnits(this.targetRef, SCRATCH);
      else this.#collectTeamUnits(sc);
      if (!SCRATCH.length) return false;
      const u = SCRATCH[sc.world.rng.int(SCRATCH.length)];
      SCRATCH.length = 0;
      x = u.position.x;
      z = u.position.z;
    }
    if (this.spread > 0) { // square scatter: no trigonometry (Math.sin/cos may differ between browsers)
      x += (sc.world.rng.next() * 2 - 1) * this.spread;
      z += (sc.world.rng.next() * 2 - 1) * this.spread;
    }
    this.cx[k] = x;
    this.cz[k] = z;
    return true;
  }

  /** Mobile live units of the target teams into SCRATCH (world list order = the same on every client) */
  #collectTeamUnits(sc) {
    const teams = this.targetTeams;
    for (let l = 0; l < MOBILE_LISTS; l++) {
      const list = sc.world[UNIT_LISTS[l]];
      if (!list) continue;
      for (let i = 0; i < list.length; i++) {
        const u = list[i];
        if (!isLive(u) || u.inside || u.isEntity) continue;
        const t = u.team;
        if (t >= 0 && t < teams.length && teams[t] === 1) SCRATCH.push(u);
      }
    }
  }

  #batteriesAlive(sc) {
    SCRATCH.length = 0;
    sc.collectUnits(this.batteries, SCRATCH);
    let alive = false;
    for (let i = 0; i < SCRATCH.length && !alive; i++) {
      const t = SCRATCH[i].team;
      alive = this.batteryTeams === null || (t >= 0 && t < this.batteryTeams.length && this.batteryTeams[t] === 1);
    }
    SCRATCH.length = 0;
    return alive;
  }

  #impact(sc) {
    const n = this.pending;
    this.pending = 0;
    this.hitTick = -1;
    const wants = sc.events.wants('artyHit');
    for (let k = 0; k < n && !sc.outcome; k++) {
      const hits = this.#damageCircle(sc, this.cx[k], this.cz[k]);
      if (this.counter !== null) sc.setCounter(this.counter, (sc.counters[this.counter] ?? 0) + 1);
      if (wants) sc.emit('artyHit', { id: this.id, index: k, x: this.cx[k], z: this.cz[k], r: this.radius, hits });
    }
  }

  /** Damages every live unit (centre inside the circle) of the hit teams, in eid order; returns the number hit */
  #damageCircle(sc, x, z) {
    const world = sc.world;
    const teams = this.hitTeams;
    const lists = this.hitStructures ? UNIT_LISTS.length : MOBILE_LISTS;
    SCRATCH.length = 0;
    for (let l = 0; l < lists; l++) {
      const list = world[UNIT_LISTS[l]];
      if (!list) continue;
      for (let i = 0; i < list.length; i++) {
        const u = list[i];
        if (!isLive(u) || u.inside || (u.isEntity && !this.hitEntities)) continue;
        const t = u.team;
        if (!(t >= 0 && t < teams.length) || teams[t] !== 1) continue;
        const dx = u.position.x - x;
        const dz = u.position.z - z;
        if (dx * dx + dz * dz <= this.r2) SCRATCH.push(u);
      }
    }
    for (let i = 1; i < SCRATCH.length; i++) { // insertion sort by eid (lists are sorted runs → nearly linear)
      const u = SCRATCH[i];
      const e = u.eid ?? 0;
      let j = i - 1;
      while (j >= 0 && (SCRATCH[j].eid ?? 0) > e) { SCRATCH[j + 1] = SCRATCH[j]; j--; }
      SCRATCH[j + 1] = u;
    }
    const n = SCRATCH.length;
    if (this.damage > 0) for (let i = 0; i < n; i++) sc.damageUnit(SCRATCH[i], this.damage, this.damageType);
    SCRATCH.length = 0;
    return n;
  }

  hash(mix) {
    mix(this.done ? 1 : 0);
    mix(this.op);
    hashText(mix, this.id);
    mix(this.mode);
    mix(this.ptN);
    mix(this.cursor);
    mix(this.nextWarn);
    mix(this.hitTick);
    mix(this.pending);
    for (let k = 0; k < this.pending; k++) { mix(Math.round(this.cx[k] * 1000)); mix(Math.round(this.cz[k] * 1000)); }
    mix(this.salvos);
    mix(this.warn);
    mix(this.interval);
    mix(Math.round(this.radius * 1000));
    mix(Math.round(this.damage * 1000));
    mix(this.damageType === 'energy' ? 1 : 0);
    mix(this.salvo);
    mix(Math.round(this.spread * 1000));
    mix(maskBits(this.hitTeams));
    mix(maskBits(this.targetTeams));
    mix(maskBits(this.batteryTeams));
    mix((this.hitStructures ? 1 : 0) | (this.hitEntities ? 2 : 0) | (this.batteries !== null ? 4 : 0));
  }

  /** UI state (allocates – UI only): { id, pending: [{ x, z, r, secondsLeft }], nextSeconds } or null when not running */
  snapshot(tick) {
    if (this.done || this.op !== OP_START) return null;
    const pending = [];
    const left = this.pending > 0 ? Math.max(0, this.hitTick - tick) / TICK_RATE : 0;
    for (let k = 0; k < this.pending; k++) pending.push({ x: this.cx[k], z: this.cz[k], r: this.radius, secondsLeft: left });
    return { id: this.id, pending, warnSeconds: this.warn / TICK_RATE, nextSeconds: Math.max(0, this.nextWarn - tick) / TICK_RATE };
  }

  dispose() {
    this.ptX = this.ptZ = null;
    this.targetTeams = this.batteryTeams = this.hitTeams = null;
    this.done = true;
  }
}

/** UI after a restore: snapshots of the running salvos (allocates – UI only) */
export function artySnapshot(sc) {
  const out = [];
  const tick = sc?.world?.tick ?? 0;
  for (const s of sc?.scripts ?? []) {
    if (!(s.inst instanceof ArtillerySalvo)) continue;
    const snap = s.inst.snapshot(tick);
    if (snap) out.push(snap);
  }
  return out;
}
