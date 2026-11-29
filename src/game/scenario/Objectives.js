// Steel Men – mission objectives (DESIGN 2.2, 3.2, 4.4): { id, kind: main/side/bonus/hidden, textKey, marker?, count?,
// start: active/hidden }. Only actions change them (objective: state / progress). UI event `objective` on every change.
const STATE_CODE = { hidden: 0, active: 1, done: 2, failed: 3 };

export class Objectives {
  /** @param {import('./Scenario.js').Scenario} sc  @param {object[]} defs  def.objectives */
  constructor(sc, defs) {
    this.sc = sc;
    this.list = defs.map((d) => ({
      def: d,
      state: STATE_CODE[d.start] !== undefined ? d.start : 'active',
      n: 0,
      total: Number.isFinite(d.count) ? d.count : null,
      marker: d.marker ? sc.markerCentre(d.marker) : null, // { x, z } for the UI
    }));
    this.byId = new Map(this.list.map((o) => [o.def.id, o]));
  }

  stateOf(id) { return this.byId.get(id)?.state ?? null; }

  /** state: active / done / failed / hidden / doneIfActive (done only when active now) */
  set(id, state) {
    const o = this.byId.get(id);
    if (!o) { this.sc.warn(`objective "${id}" not found`); return; }
    let next = state;
    if (state === 'doneIfActive') {
      if (o.state !== 'active') return;
      next = 'done';
    }
    if (STATE_CODE[next] === undefined || o.state === next) return;
    o.state = next;
    if (next === 'done' && o.total != null) o.n = Math.max(o.n, o.total);
    this.#emit(o);
  }

  /** progress: number (= n) | { counter } (n = that counter) | { set } | { add } */
  progress(id, p) {
    const o = this.byId.get(id);
    if (!o) { this.sc.warn(`objective "${id}" not found`); return; }
    let n = o.n;
    if (typeof p === 'number') n = p;
    else if (p?.counter != null) n = this.sc.counters[p.counter] ?? 0;
    else if (p?.set != null) n = p.set;
    else if (p?.add != null) n += p.add;
    n = Math.max(0, Math.round(n));
    if (o.total != null) n = Math.min(n, o.total);
    if (n === o.n) return;
    o.n = n;
    this.#emit(o);
  }

  #progressOf(o) { return o.total != null ? { n: o.n, total: o.total } : null; }

  #emit(o) {
    if (!this.sc.events.wants('objective')) return;
    this.sc.emit('objective', { id: o.def.id, state: o.state, kind: o.def.kind, textKey: o.def.textKey, progress: this.#progressOf(o) });
  }

  snapshot() {
    return this.list.map((o) => ({
      id: o.def.id, kind: o.def.kind, state: o.state, textKey: o.def.textKey,
      progress: this.#progressOf(o), marker: o.marker ? { x: o.marker.x, z: o.marker.z } : null,
    }));
  }

  hashInto(mix) {
    mix(this.list.length);
    for (const o of this.list) { mix(STATE_CODE[o.state]); mix(o.n); }
  }
}
