// Steel Men – [K10] COUNT (chargeCountdown): demolition charges with a countdown, defused by standing next to them
// (R10 "Vlastní krev", R13 "Olymp", MECHANICS-MATRIX COUNT, docs/notes/k10-w2.md).
// A charge is a scenario entity (entities.json `charge`, placed on a marker like any entity, normally owned by a neutral
// side so nobody shoots it on its own). The scenario extension `k10count` (sc.k10count) keeps the armed charges.
//   action { type: 'charges', op: 'arm', target: 'tag:charges', group?: 'charges', seconds, stagger?: 0,
//            defuseSeconds?, range?, by?: '@players', assign?: 'split' | 'none' | <side>, keepProgress?: false }
//            arms every live entity of the target (eid order; already known charges are skipped); charge i (eid order)
//            goes off `seconds + i × stagger` s later.
//          { type: 'charges', op: 'delay', group? | target?, seconds }   (± s on every armed charge of the selection)
//          { type: 'charges', op: 'defuse' | 'detonate', group? | target? } (scripted: defused / goes off now)
//   condition { type: 'charges', group?, state: 'armed' | 'defused' | 'exploded', atLeast? | atMost? | all?: true }
//            (count of the group's charges in that state; without atLeast / atMost / all = atLeast 1)
//   counters  `<group>.armed`, `<group>.defused`, `<group>.exploded` (objective progress { counter }, `counter` condition)
//   event     `charge` { eid, group, index, total, state, x, z, reach, secondsLeft, defusing, progress, need, rate, assignee,
//             markerId } on arm / state / defusing start-stop / delay (seconds; reach = defuse range + charge radius)
//   sc.k10count.snapshot() → [same payload per charge] (UI after a restore)
// Defusing (like zoneHeld): every checkEveryTicks a live mobile unit (mech, vehicle, crew outside; not an entity) of `by`
// within `range` of the charge's edge and no unit hostile to `by` in that range → progress += those ticks; nobody of `by`
// there → progress back to 0 (keepProgress: kept); contested → progress holds. progress ≥ defuseSeconds → defused: the
// entity is removed without a blast. Fuse out → entity.destroy() → its `explosion` (Entities #blast, CHAIN of K3b).
// Destroyed earlier (fire, chain) → counts as exploded. `assign` = whose charge it is for the UI (co-op: 'split' = human
// sides alternately in eid order); anybody of `by` may defuse any charge.
// The extension exists only in missions that use `charges` (other missions: state hash unchanged).
// Determinism: ticks only, charges in eid order, no world.rng, no allocation in update().
import { SCENARIO_K10, SIM } from '../../../config.js';
import { registerScenarioExtension } from '../Scenario.js';
import { registerAction, registerCondition } from '../registry.js';
import { isLive } from '../Zones.js';
import { areHostile } from '../../Alliances.js';

const C = SCENARIO_K10.count; // config.js SCENARIO_K10.count
const TICK_RATE = SIM.tickRate;

const EXT = 'k10count';
const TYPE = 'charges';
const EVENT = 'charge';
const OPS = ['arm', 'delay', 'defuse', 'detonate'];
const STATES = ['armed', 'defused', 'exploded'];
const ARMED = 0;
const DEFUSED = 1;
const EXPLODED = 2;
const ASSIGN = ['split', 'none'];
const MOBILE = ['mechs', 'vehicles', 'crews'];
const HASH_SEED = 0x6b10c0de;
const RANGE_HASH = 1000;
const MAX_DEPTH = 32;   // usesCharges: nesting limit of the mission tree walk
const ARM = [];         // arm / selection scratch (actions only)

const hide = (obj, key, value) => Object.defineProperty(obj, key, { value, writable: true, configurable: true, enumerable: false });
const ticks = (s) => Math.round((Number(s) || 0) * TICK_RATE);
const byEid = (a, b) => a.eid - b.eid;

/** Does the mission use COUNT? (walk over triggers and the co-op patch, once per Scenario) */
function usesCharges(def) {
  const walk = (v, depth) => {
    if (!v || typeof v !== 'object' || depth > MAX_DEPTH) return false;
    if (Array.isArray(v)) { for (const x of v) if (walk(x, depth + 1)) return true; return false; }
    if (v.type === TYPE) return true;
    for (const k of Object.keys(v)) if (walk(v[k], depth + 1)) return true;
    return false;
  };
  return walk(def?.triggers, 0) || walk(def?.coop, 0);
}

class Group {
  constructor(name) {
    this.name = name;
    this.total = 0;
    this.n = [0, 0, 0]; // by state
    this.keys = STATES.map((s) => `${name}.${s}`);
  }
}

export class Charges {
  /** @param {import('../Scenario.js').Scenario} sc */
  constructor(sc) {
    this.sc = sc;
    sc.k10count = this;
    this.list = [];             // charge records sorted by eid
    this.groups = [];           // Group sorted by name
    this.byName = new Map();    // name -> Group (lookup only)
    this.totals = [0, 0, 0];
    this.every = Math.max(1, C.checkEveryTicks | 0);
    this.disposed = false;
  }

  #group(name) {
    let g = this.byName.get(name);
    if (g) return g;
    g = new Group(name);
    let i = this.groups.length;
    while (i > 0 && this.groups[i - 1].name > name) i--;
    this.groups.splice(i, 0, g);
    this.byName.set(name, g);
    return g;
  }

  group(name) { return this.byName.get(name) ?? null; }

  /** Number of charges in a state (group null = all), total with state -1 */
  count(groupName, state) {
    if (groupName == null) return state < 0 ? this.list.length : this.totals[state];
    const g = this.byName.get(groupName);
    if (!g) return 0;
    return state < 0 ? g.total : g.n[state];
  }

  // ---------- actions ----------

  arm(a) {
    const sc = this.sc;
    const tick = sc.world.tick;
    const g = this.#group(a._group);
    sc.collectUnits(a.target, ARM);
    const humans = sc.humanTeams;
    let fixed = -1;
    if (a._assign !== 'split' && a._assign !== 'none') fixed = sc.teams(a._assign)[0] ?? -1;
    const by = sc.teams(a.by ?? '@players');
    let k = 0;
    const first = g.total;
    for (let i = 0; i < ARM.length; i++) {
      const u = ARM[i];
      if (!u.isEntity) { sc.warn(`charges: ${a.target} – only scenario entities can be charges`); continue; }
      if (this.#find(u.eid) >= 0) continue;
      const assignee = a._assign === 'split' ? (humans.length ? humans[k % humans.length] : -1) : fixed;
      const ch = {
        eid: u.eid, unit: u, group: g, index: g.total + 1, state: ARMED,
        endTick: tick + a._ticks + k * a._stagger, need: a._need, range: a._range, by, assignee,
        keep: a.keepProgress === true, progress: 0, defusing: false,
        x: u.position.x, z: u.position.z, r: u.radius ?? 0,
      };
      k++;
      this.#insert(ch);
      g.total++;
      this.#count(g, ARMED, 1);
    }
    ARM.length = 0;
    if (g.total > first) { // events once the group total is final
      for (let i = 0; i < this.list.length; i++) { const ch = this.list[i]; if (ch.group === g && ch.index > first) this.#emit(ch); }
    }
  }

  /** Charges selected by `target` (units) or `group` (name) or all, in eid order – calls fn(ch) for the armed ones */
  #select(a, fn) {
    if (a.target !== undefined) {
      this.sc.collectUnits(a.target, ARM);
      for (let i = 0; i < ARM.length; i++) {
        const j = this.#find(ARM[i].eid);
        if (j >= 0 && this.list[j].state === ARMED) fn(this.list[j]);
      }
      ARM.length = 0;
      return;
    }
    for (let i = 0; i < this.list.length; i++) {
      const ch = this.list[i];
      if (ch.state === ARMED && (a.group === undefined || ch.group.name === a.group)) fn(ch);
    }
  }

  op(a) {
    switch (a.op) {
      case 'arm': this.arm(a); break;
      case 'delay': this.#select(a, (ch) => { ch.endTick = Math.max(this.sc.world.tick + 1, ch.endTick + a._ticks); this.#emit(ch); }); break;
      case 'defuse': this.#select(a, (ch) => this.#defused(ch)); break;
      case 'detonate': this.#select(a, (ch) => this.#explode(ch, true)); break;
      default: break;
    }
  }

  // ---------- simulation ----------

  update(tick) {
    if (this.disposed || this.totals[ARMED] === 0) return;
    const check = tick % this.every === 0;
    const list = this.list;
    for (let i = 0; i < list.length; i++) {
      const ch = list[i];
      if (ch.state !== ARMED) continue;
      const u = ch.unit;
      if (!isLive(u)) { this.#explode(ch, false); continue; } // shot / chained / removed: its blast (if any) happened
      if (tick >= ch.endTick) { this.#explode(ch, true); continue; }
      if (check) this.#defuseStep(ch);
    }
  }

  #defuseStep(ch) {
    if (ch.unit?.chainPrimed) { // primed by a neighbour's blast (k3b/chain.js): goes off, cannot be stopped
      if (ch.defusing) { ch.defusing = false; this.#emit(ch); }
      return;
    }
    let present = false;
    let contested = false;
    const reach = ch.range + ch.r;
    const reach2 = reach * reach;
    const by = ch.by;
    const world = this.sc.world;
    for (let l = 0; l < MOBILE.length && !contested; l++) {
      const list = world[MOBILE[l]];
      if (!list) continue;
      for (let i = 0; i < list.length; i++) {
        const u = list[i];
        if (!isLive(u) || u.inside || u.isEntity) continue;
        const dx = u.position.x - ch.x;
        const dz = u.position.z - ch.z;
        if (dx * dx + dz * dz > reach2) continue;
        if (by.includes(u.team)) { present = true; continue; }
        if (this.#hostileTo(u.team, by)) { contested = true; break; }
      }
    }
    const was = ch.defusing;
    if (contested) ch.defusing = false;
    else if (present) {
      ch.defusing = true;
      ch.progress += this.every;
      if (ch.progress >= ch.need) { this.#defused(ch); return; }
    } else {
      ch.defusing = false;
      if (!ch.keep) ch.progress = 0;
    }
    if (was !== ch.defusing) this.#emit(ch);
  }

  #hostileTo(team, by) {
    for (let i = 0; i < by.length; i++) if (areHostile(team, by[i])) return true;
    return false;
  }

  #defused(ch) {
    if (ch.state !== ARMED) return;
    const u = ch.unit;
    if (!isLive(u)) { this.#explode(ch, false); return; } // destroyed this tick before the extension update: it blew up
    if (u.chainPrimed) return;                            // scripted defuse of a primed charge: too late, the chain wins
    this.#setState(ch, DEFUSED);
    u.destroy?.({ explode: false }); // carried away: no blast, never primed by a later one
    ch.unit = null;
  }

  #explode(ch, blast) {
    if (ch.state !== ARMED) return;
    this.#setState(ch, EXPLODED);
    const u = ch.unit;
    ch.unit = null;
    if (blast && isLive(u)) this.sc.destroyUnit(u); // entities.json explosion → damage + chain (K3b)
  }

  #setState(ch, state) {
    this.#count(ch.group, ch.state, -1);
    ch.state = state;
    ch.defusing = false;
    this.#count(ch.group, state, 1);
    this.#emit(ch);
  }

  #count(g, state, d) {
    g.n[state] += d;
    this.totals[state] += d;
    this.sc.setCounter(g.keys[state], g.n[state]);
  }

  #find(eid) {
    let lo = 0;
    let hi = this.list.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const e = this.list[mid].eid;
      if (e === eid) return mid;
      if (e < eid) lo = mid + 1; else hi = mid - 1;
    }
    return -1;
  }

  #insert(ch) {
    let i = this.list.length;
    while (i > 0 && this.list[i - 1].eid > ch.eid) i--;
    this.list.splice(i, 0, ch);
  }

  // ---------- UI ----------

  #payload(ch) {
    const tick = this.sc.world.tick;
    return {
      eid: ch.eid, group: ch.group.name, index: ch.index, total: ch.group.total, state: STATES[ch.state],
      x: ch.x, z: ch.z, reach: ch.range + ch.r, secondsLeft: ch.state === ARMED ? Math.max(0, ch.endTick - tick) / TICK_RATE : null,
      defusing: ch.defusing, progress: ch.progress / TICK_RATE, need: ch.need / TICK_RATE, rate: this.every / TICK_RATE,
      assignee: ch.assignee, markerId: ch.unit?.markerId ?? null,
    };
  }

  #emit(ch) {
    if (this.sc.events?.wants(EVENT)) this.sc.emit(EVENT, this.#payload(ch));
  }

  /** UI state of every charge (allocates – UI only) */
  snapshot() { return this.list.map((ch) => this.#payload(ch)); }

  // ---------- hash / dispose ----------

  hashInto(mix) {
    mix(HASH_SEED);
    mix(this.list.length);
    for (let i = 0; i < this.list.length; i++) {
      const ch = this.list[i];
      mix(ch.eid); mix(ch.state); mix(ch.endTick); mix(ch.progress); mix(ch.need);
      mix(Math.round(ch.range * RANGE_HASH)); mix(ch.assignee); mix(ch.defusing ? 1 : 0); mix(ch.keep ? 1 : 0);
      mix(this.groups.indexOf(ch.group));
    }
    mix(this.groups.length);
    for (const g of this.groups) { for (let c = 0; c < g.name.length; c++) mix(g.name.charCodeAt(c)); mix(g.total); }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    for (const ch of this.list) ch.unit = null;
    this.list.length = 0;
    this.groups.length = 0;
    this.byName.clear();
    if (this.sc.k10count === this) this.sc.k10count = null;
  }
}

registerScenarioExtension(EXT, (sc) => (usesCharges(sc.def) ? new Charges(sc) : null));

// ---------- action / condition ----------

const num = (v, def) => (v === undefined ? def : Number(v));

/** Load-time warning (once per mission): more placed `charge` entities than the UI draws (SCENARIO_K10.count.fx.maxCharges) */
function warnTooMany(def) {
  if (!def || def._k10ChargesChecked) return;
  hide(def, '_k10ChargesChecked', true);
  let n = 0;
  for (const s of def.sides ?? []) {
    for (const p of s.place ?? []) {
      if (p?.entity === 'charge' || p?.unit === 'entity:charge') n += Number.isInteger(p.n) && p.n > 0 ? p.n : 1;
    }
  }
  if (n > C.fx.maxCharges) console.warn(`[k10 charges] ${def.id}: ${n} charges placed, the UI shows only ${C.fx.maxCharges} (SCENARIO_K10.count.fx.maxCharges)`);
}

registerAction(TYPE, {
  compile(a, ctx, path) {
    if (a.op === undefined) a.op = 'arm';
    if (!OPS.includes(a.op)) { ctx.error(`${path}.op: "${a.op}" (${OPS.join(' | ')})`); return; }
    if (a.group !== undefined && (typeof a.group !== 'string' || !a.group)) ctx.error(`${path}.group: name expected`);
    if (a.target !== undefined) ctx.checkTarget(a.target, `${path}.target`);
    if (a.op === 'arm') {
      if (a.target === undefined) ctx.error(`${path}.target: charges to arm expected ('tag:…' / 'entity:charge' / 'm:…')`);
      const seconds = num(a.seconds, C.seconds);
      const stagger = num(a.stagger, 0);
      const need = num(a.defuseSeconds, C.defuseSeconds);
      const range = num(a.range, C.defuseRange);
      if (!(seconds > 0)) ctx.error(`${path}.seconds: number > 0 expected`);
      if (!(stagger >= 0)) ctx.error(`${path}.stagger: number ≥ 0 expected`);
      if (!(need > 0)) ctx.error(`${path}.defuseSeconds: number > 0 expected`);
      if (!(range >= 0)) ctx.error(`${path}.range: number ≥ 0 expected`);
      ctx.checkSide(a.by, `${path}.by`);
      const assign = a.assign ?? 'split';
      if (!ASSIGN.includes(assign)) ctx.checkSide(assign, `${path}.assign`);
      if (a.keepProgress !== undefined && typeof a.keepProgress !== 'boolean') ctx.error(`${path}.keepProgress: true / false expected`);
      hide(a, '_group', a.group ?? C.group);
      hide(a, '_ticks', Math.max(1, ticks(seconds > 0 ? seconds : C.seconds)));
      hide(a, '_stagger', Math.max(0, ticks(stagger >= 0 ? stagger : 0)));
      hide(a, '_need', Math.max(1, ticks(need > 0 ? need : C.defuseSeconds)));
      hide(a, '_range', range >= 0 ? range : C.defuseRange);
      hide(a, '_assign', assign);
      warnTooMany(ctx.def);
      return;
    }
    if (a.op === 'delay') {
      const s = Number(a.seconds);
      if (!Number.isFinite(s)) ctx.error(`${path}.seconds: number expected (± s)`);
      hide(a, '_ticks', Number.isFinite(s) ? ticks(s) : 0);
    }
  },
  run(sc, a) {
    if (!sc.k10count) { sc.warn('charges: k10count extension missing (import k10/count.js before validateMission)'); return; }
    sc.k10count.op(a);
  },
});

registerCondition(TYPE, {
  compile(c, ctx, path) {
    hide(c, '_state', STATES.indexOf(c.state));
    if (c._state < 0) ctx.error(`${path}.state: "${c.state}" (${STATES.join(' | ')})`);
    if (c.group !== undefined && (typeof c.group !== 'string' || !c.group)) ctx.error(`${path}.group: name expected`);
    for (const k of ['atLeast', 'atMost']) {
      if (c[k] !== undefined && !(Number.isInteger(c[k]) && c[k] >= 0)) ctx.error(`${path}.${k}: integer ≥ 0 expected`);
    }
    if (c.all !== undefined && typeof c.all !== 'boolean') ctx.error(`${path}.all: true / false expected`);
    hide(c, '_min', c.atLeast ?? (c.atMost === undefined && c.all !== true ? 1 : -1));
  },
  evaluate(sc, c) {
    const x = sc.k10count;
    if (!x || c._state < 0) return false;
    const n = x.count(c.group, c._state);
    if (c.all === true) { const total = x.count(c.group, -1); if (total === 0 || n !== total) return false; }
    if (c._min >= 0 && n < c._min) return false;
    if (c.atMost !== undefined && n > c.atMost) return false;
    return true;
  },
});
