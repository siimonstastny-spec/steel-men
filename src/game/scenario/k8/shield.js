// Steel Men – [K8-W1] SHIELD: generator-held shields over entities / structures (docs/notes/k8-w1.md, k8-interfaces.md).
//   mission key  "shields": [ { "id": "s1", "target": "tag:core", "by": "tag:gen", "on"?: true } ]
//   action       { "type": "shield", "id": "s1", "on": false | true }   manual switch (default on)
//   condition    { "type": "shieldUp", "id": "s1" }                   shield currently up
//   event        shield { id, on }                                    every change of the "up" state (UI bubble)
// up = switched on AND (no `by` given OR at least one unit of `by` alive). While up, every live unit of `target` takes no
// damage: its takeDamage is shadowed by an own property returning 0 (all weapon / splash / script damage of non-mechs goes
// through unit.takeDamage – Combat.damageUnit). Taking the property away restores the class method. The `destroy` action
// and destroyUnit still kill (scripted). References: tag:x, m:x, entity:x (alias e:x), wave:x, side refs; string or array.
// Deterministic: references resolved every CHECK ticks (tick-based) and at every switch, eid order, no rng.
import * as cfg from '../../../config.js';
import { registerScenarioExtension } from '../Scenario.js';
import { registerAction, registerCondition } from '../registry.js';

export const K8_EXT = 'k8';
const TICK_RATE = cfg.SIM?.tickRate ?? 30;
const CHECK = Math.max(1, Math.round(cfg.MECHANICS.shieldCheckSeconds * TICK_RATE)); // config.js MECHANICS (one source)
const SCRATCH = [];
const NO_REFS = Object.freeze([]);

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** 'e:x' → 'entity:x'; string | array → array of non-empty strings */
export function normRefs(ref) {
  const list = Array.isArray(ref) ? ref : (ref == null ? NO_REFS : [ref]);
  const out = [];
  for (const r of list) {
    if (typeof r !== 'string' || !r) continue;
    out.push(r.startsWith('e:') ? `entity:${r.slice(2)}` : r);
  }
  return out;
}

/** Shadow of takeDamage on a shielded unit: nothing taken; counts blocked hits for the UI flash (not simulation state) */
function shieldedTakeDamage() {
  this.scnShieldHits = (this.scnShieldHits | 0) + 1;
  return 0;
}

function guard(u, id) {
  Object.defineProperty(u, 'takeDamage', { value: shieldedTakeDamage, writable: true, configurable: true, enumerable: false });
  u.scnShield = id;
}

/**
 * Takes the guard away when shield `id` owns it (id null = any owner); a unit under two shields keeps the other one's.
 * @returns {boolean} true when a guard was removed
 */
function unguard(u, id = null) {
  if (id !== null && u.scnShield !== id) return false;
  let removed = false;
  if (Object.prototype.hasOwnProperty.call(u, 'takeDamage') && u.takeDamage === shieldedTakeDamage) { delete u.takeDamage; removed = true; }
  if (u.scnShield !== undefined) u.scnShield = null;
  return removed;
}

class Shield {
  constructor(def) {
    this.id = String(def.id);
    this.targets = normRefs(def.target);
    this.by = normRefs(def.by);
    this.on = def.on !== false;   // manual switch (action `shield`)
    this.up = false;              // on && generators alive – the state UI / conditions see
    this.guarded = [];            // units with the shadowed takeDamage (eid order)
    this.generators = 0;          // live generators at the last check (UI / hash)
  }
}

export class K8Mechanics {
  /** @param {import('../Scenario.js').Scenario} sc */
  constructor(sc) {
    this.sc = sc;
    sc.k8 = this;
    this.list = [];             // Shield in data order
    this.byId = new Map();      // id → Shield (lookup only)
    this.dropped = false;       // #refreshAll: a guard was removed in this pass
    this.disposed = false;
    const defs = sc.def?.shields;
    if (defs === undefined) return;
    if (!Array.isArray(defs)) { sc.warn('shields: must be an array'); return; }
    defs.forEach((d, i) => {
      if (!isObj(d) || typeof d.id !== 'string' || !d.id) { sc.warn(`shields[${i}]: id missing`); return; }
      if (this.byId.has(d.id)) { sc.warn(`shields[${i}]: duplicate id "${d.id}"`); return; }
      const s = new Shield(d);
      if (!s.targets.length) { sc.warn(`shields[${i}] "${d.id}": target missing`); return; }
      this.list.push(s);
      this.byId.set(s.id, s);
    });
  }

  /** Shield by id or null */
  get(id) { return this.byId.get(id) ?? null; }

  /** Action `shield` */
  setOn(id, on) {
    const s = this.byId.get(id);
    if (!s) { this.sc.warn(`shield "${id}": no such shield (mission key shields)`); return; }
    if (s.on === on) return;
    s.on = on;
    this.#refreshAll();
  }

  update(tick) {
    if (this.disposed || !this.list.length) return;
    if (tick % CHECK !== 0) return;
    this.#refreshAll();
  }

  /**
   * All shields in data order. A unit under two shields is owned by the first that guarded it; when the owner drops it
   * after the other one was refreshed, a second pass guards it again in the same tick (no unprotected gap).
   */
  #refreshAll() {
    this.dropped = false;
    for (let i = 0; i < this.list.length; i++) this.#refresh(this.list[i]);
    if (this.dropped && this.list.length > 1) for (let i = 0; i < this.list.length; i++) this.#refresh(this.list[i]);
  }

  #countGenerators(s) {
    if (!s.by.length) return -1; // no generators: manual only
    let n = 0;
    for (let i = 0; i < s.by.length; i++) {
      SCRATCH.length = 0;
      this.sc.collectUnits(s.by[i], SCRATCH);
      n += SCRATCH.length;
    }
    SCRATCH.length = 0;
    return n;
  }

  #refresh(s) {
    const gens = this.#countGenerators(s);
    s.generators = Math.max(0, gens);
    const up = s.on && gens !== 0;
    const g = s.guarded;
    if (up) {
      // re-collect the targets: new units of the reference get the guard, dead / left ones lose it
      SCRATCH.length = 0;
      for (let i = 0; i < s.targets.length; i++) this.sc.collectUnits(s.targets[i], SCRATCH);
      for (let i = 0; i < g.length; i++) if (!SCRATCH.includes(g[i]) && unguard(g[i], s.id)) this.dropped = true;
      g.length = 0;
      for (let i = 0; i < SCRATCH.length; i++) {
        const u = SCRATCH[i];
        if (g.includes(u)) continue; // two references naming the same unit
        if (u.takeDamage !== shieldedTakeDamage || !u.scnShield) guard(u, s.id);
        g.push(u);
      }
      SCRATCH.length = 0;
      g.sort(byEid);
    } else if (g.length) {
      for (let i = 0; i < g.length; i++) if (unguard(g[i], s.id)) this.dropped = true;
      g.length = 0;
    }
    if (up !== s.up) {
      s.up = up;
      if (this.sc.events?.wants?.('shield') ?? true) this.sc.emit('shield', { id: s.id, on: up });
    }
  }

  hashInto(mix) {
    mix(this.list.length);
    for (const s of this.list) {
      mix((s.on ? 1 : 0) | (s.up ? 2 : 0));
      mix(s.generators);
      mix(s.guarded.length);
      for (let i = 0; i < s.guarded.length; i++) mix(s.guarded[i].eid ?? -1);
    }
  }

  /** UI state (allocates – UI only): [{ id, on, units }] – units = the guarded unit objects (read-only for the UI) */
  snapshot() { return this.list.map((s) => ({ id: s.id, on: s.up, units: s.guarded.slice() })); }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    for (const s of this.list) { for (const u of s.guarded) unguard(u); s.guarded.length = 0; }
    if (this.sc.k8 === this) this.sc.k8 = null;
  }
}

function byEid(a, b) { return (a.eid ?? 0) - (b.eid ?? 0); }

registerScenarioExtension(K8_EXT, (sc) => new K8Mechanics(sc));

function compileId(node, ctx, path) {
  if (typeof node.id !== 'string' || !node.id) { ctx.error(`${path}.id: shield id missing`); return; }
  const defs = ctx.def?.shields;
  if (!Array.isArray(defs) || !defs.some((d) => isObj(d) && d.id === node.id)) ctx.error(`${path}.id: unknown shield "${node.id}" (mission key shields)`);
}

registerAction('shield', {
  compile(a, ctx, path) {
    compileId(a, ctx, path);
    if (a.on === undefined) a.on = true;
    if (typeof a.on !== 'boolean') ctx.error(`${path}.on: true | false`);
  },
  run(sc, a) {
    if (!sc.k8) { sc.warn('shield: k8 extension not installed (import k8/index.js)'); return; }
    sc.k8.setOn(a.id, a.on !== false);
  },
});

registerCondition('shieldUp', {
  compile(c, ctx, path) { compileId(c, ctx, path); },
  evaluate(sc, c) { return sc.k8?.get(c.id)?.up === true; },
});

/** UI: current shields (allocates) – [] without the extension */
export const shieldSnapshot = (sc) => sc?.k8?.snapshot?.() ?? [];
