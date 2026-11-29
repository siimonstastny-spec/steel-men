// Steel Men – scenario triggers (DESIGN 3): { id, when, do[], repeat?: { times, every }, enabled? }.
// One evaluation (Scenario, every SCENARIO.evalEveryTicks) = two phases: (1) every enabled trigger's condition in array
// order, (2) actions of the triggered ones in array order. So actions never influence conditions of the same pass
// (no recursion; DESIGN 4.2).
//   once (default)   fires one time
//   repeat.times n   fires up to n times; after firing it re-arms only once its condition was false again (edge),
//                    e.g. a timer restarted by its own actions
//   repeat.every s   fires again while the condition holds, at most once per s (level); with times = also capped
// State lives in typed arrays (no allocation per evaluation) and is hashed.

export class Triggers {
  /** @param {import('./Scenario.js').Scenario} sc  @param {object[]} list  compiled def.triggers */
  constructor(sc, list) {
    this.sc = sc;
    this.list = list;
    const n = list.length;
    this.enabled = new Uint8Array(n);
    this.done = new Uint8Array(n);
    this.armed = new Uint8Array(n).fill(1);
    this.fired = new Int32Array(n);
    this.lastTick = new Int32Array(n).fill(-1);
    this.hit = new Uint8Array(n); // scratch of one evaluation
    this.byId = new Map();
    list.forEach((t, i) => {
      this.enabled[i] = t.enabled === false ? 0 : 1;
      if (t.id != null) this.byId.set(t.id, i);
    });
  }

  setEnabled(id, on) {
    const i = this.byId.get(id);
    if (i === undefined) { this.sc.warn(`trigger "${id}" not found`); return; }
    this.enabled[i] = on ? 1 : 0;
  }

  isEnabled(id) { const i = this.byId.get(id); return i !== undefined && this.enabled[i] === 1 && this.done[i] === 0; }

  firedCount(id) { const i = this.byId.get(id); return i === undefined ? 0 : this.fired[i]; }

  evaluate() {
    const sc = this.sc;
    const tick = sc.world.tick;
    const n = this.list.length;
    for (let i = 0; i < n; i++) {
      this.hit[i] = 0;
      if (!this.enabled[i] || this.done[i]) continue;
      const t = this.list[i];
      if (!sc.evalCondition(t.when)) { this.armed[i] = 1; continue; }
      const every = t.repeat?.everyTicks ?? 0;
      if (every > 0) {
        if (this.lastTick[i] >= 0 && tick - this.lastTick[i] < every) continue;
      } else if (!this.armed[i]) continue;
      this.hit[i] = 1;
    }
    for (let i = 0; i < n; i++) {
      if (!this.hit[i]) continue;
      if (sc.outcome) break; // a previous trigger ended the mission
      const t = this.list[i];
      this.fired[i]++;
      this.lastTick[i] = tick;
      this.armed[i] = 0;
      const rep = t.repeat;
      if (!rep || (rep.times == null && !rep.everyTicks) || (rep.times != null && this.fired[i] >= rep.times)) this.done[i] = 1;
      if (t.do?.length) sc.runActions(t.do);
    }
  }

  hashInto(mix) {
    const n = this.list.length;
    mix(n);
    for (let i = 0; i < n; i++) {
      mix(this.enabled[i] | (this.done[i] << 1) | (this.armed[i] << 2));
      mix(this.fired[i]);
      mix(this.lastTick[i]);
    }
  }
}
