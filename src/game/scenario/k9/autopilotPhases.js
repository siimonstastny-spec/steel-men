// Steel Men – [K9-W4] test driver 'autopilot:phases' (mission `test.autopilot: "phases"`, docs/notes/k9-w4.md): runs other
// test drivers one after another – e.g. Z8 "destroy the picket of one route, then escort the convoy".
//   params { phases: [ { driver: 'destroyObjectives' | 'holdBase' | 'escort' | 'route' | …, params?: {…}, until?: flag } …],
//            place?: [...], team?: n }
// The current phase = the first one whose `until` flag is not set (a phase without `until` is the last one); only its
// driver thinks. Top-level `team` goes to every phase, top-level `place` (test-only extra units) to the first one (spawned
// once on its first think tick). Every driver plays only through commandBus commands and keeps its own order memory, so
// a phase change simply hands over to the next driver; all instances are made in init (fixed order) and hashed.
// For tests only (?autopilot=1 / missionTest): never in a normal game or in multiplayer.
import { registerScript, getScript } from '../scripts/index.js';

class PhasesAutopilot {
  constructor() {
    this.phases = []; // { until, inst }
  }

  init(sc, p) {
    const list = Array.isArray(p?.phases) ? p.phases : [];
    if (!list.length) sc.warn('autopilot:phases: params.phases missing');
    list.forEach((ph, i) => {
      const def = getScript(ph?.driver ?? '');
      if (!def || ph.driver === 'phases' || ph.driver === 'autopilot:phases') {
        sc.warn(`autopilot:phases: phase ${i} has no usable driver "${ph?.driver}"`);
        return;
      }
      const params = { ...(ph.params ?? {}) };
      if (p.team != null && params.team == null) params.team = p.team;
      if (i === 0 && Array.isArray(p.place) && params.place == null) params.place = p.place;
      const inst = typeof def === 'function' ? new def() : Object.create(def);
      inst.init?.(sc, params);
      this.phases.push({ until: ph.until ?? null, inst });
    });
  }

  /** Index of the phase that drives now */
  #current(sc) {
    for (let i = 0; i < this.phases.length; i++) if (!this.phases[i].until || sc.flags[this.phases[i].until] !== true) return i;
    return this.phases.length - 1;
  }

  update(sc, dt) {
    if (!this.phases.length) return;
    this.phases[this.#current(sc)].inst.update?.(sc, dt);
  }

  hash(mix) {
    mix(this.phases.length);
    for (let i = 0; i < this.phases.length; i++) this.phases[i].inst.hash?.(mix);
  }

  dispose() {
    for (let i = 0; i < this.phases.length; i++) this.phases[i].inst.dispose?.();
    this.phases.length = 0;
  }
}

registerScript('autopilot:phases', PhasesAutopilot);
