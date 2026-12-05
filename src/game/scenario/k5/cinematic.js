// Steel Men – [K5-W3] cutscenes (CINE, docs/notes/k5-interfaces.md, DESIGN 3.2 `cinematic`).
//   action    { "type": "cinematic", "id", "steps": [ { "at": "m:t1" | { x, z }, "zoom"?, "seconds", "titleKey"?, "speaker"?,
//               "demo"?: "shade" | "sun" | "front" | { "type": "front", "bands": n } } ], "skippable"?: true, "letterbox"?: true,
//               "replace"?: false }
//   `demo` = a UI-only preview of a map mechanic during the step (MechanicsFx: shade highlight, heat wave, front sweep);
//   it is passed through to the events and never touches the simulation.
//   condition { "type": "cinematicIdle", "id"? }   no cutscene runs (with id: that one neither runs nor waits in the queue)
//   extension sc.k5cine (registerScenarioExtension 'k5cine'): queue + running cutscene, hashed, snapshot() for the UI.
// The simulation keeps running during a cutscene (lockstep); the cutscene only drives camera / UI through events:
//   cinematic     { on: true, id, steps: [{ x, z, zoom, titleKey, speaker, seconds, demo }], seconds, skippable, letterbox }
//   cinematic     { on: false, id, skipped, replaced }
//   cinematicStep { id, index, x, z, zoom, titleKey, speaker, seconds, demo }   (demo: null | { type, bands? })
//   skipVotes     { teams, needed }  (same event as the dialog; during a cutscene the votes belong to the cutscene)
// A second cutscene while one runs waits in a FIFO queue (`replace: true` ends the running one instead). A cutscene whose id
// already runs or waits is ignored (a repeating trigger never stacks it). Seconds → ticks once in compile; the step points
// are resolved (sc.points / {x,z}) when the cutscene starts. Time = world.tick only; no allocation per tick (events only).
import { registerScenarioExtension } from '../Scenario.js';
import { registerAction, registerCondition } from '../registry.js';
import * as cfg from '../../../config.js';

const DEFAULT_STEP_SECONDS = 3; // fallback of MECHANICS.cineStepSeconds (step without `seconds`)
const DEFAULT_QUEUE_MAX = 8;    // fallback of MECHANICS.cineQueueMax (waiting cutscenes; more are dropped with a warning)
const DEFAULT_ID = 'cinematic';
const DEMO_TYPES = ['shade', 'sun', 'front']; // step.demo: UI-only previews (MechanicsFx)

const stepSeconds = () => cfg.MECHANICS?.cineStepSeconds ?? DEFAULT_STEP_SECONDS;
const queueMax = () => cfg.MECHANICS?.cineQueueMax ?? DEFAULT_QUEUE_MAX;
const tickRate = () => cfg.SIM?.tickRate ?? 30;
const isPointObj = (v) => v !== null && typeof v === 'object' && Number.isFinite(v.x) && Number.isFinite(v.z);

export class K5Cine {
  /** @param {import('../Scenario.js').Scenario} sc */
  constructor(sc) {
    this.sc = sc;
    sc.k5cine = this;
    this.queue = [];      // compiled actions waiting (FIFO)
    this.current = null;  // running compiled action
    this.index = 0;       // current step
    this.stepEnd = 0;     // tick the current step ends
    this.endTick = 0;     // tick the whole cutscene ends
    this.votes = 0;       // skip votes, bit per team (reset with every cutscene)
    this.started = 0;     // cutscenes started (hash)
    this.xs = [];         // resolved step points of `current` (reused arrays; null = point not found)
    this.zs = [];
    // scnSkip → sc.skipVote(team): during a skippable cutscene the vote is the cutscene's, otherwise the dialog's
    this.dialogSkip = sc.skipVote;
    sc.skipVote = (team) => { if (!this.vote(team)) this.dialogSkip.call(sc, team); };
  }

  /** Is no cutscene running (id: that one neither running nor queued)? */
  idle(id = null) {
    if (id === null) return this.current === null;
    if (this.current?.id === id) return false;
    for (let i = 0; i < this.queue.length; i++) if (this.queue[i].id === id) return false;
    return true;
  }

  /** Action `cinematic` */
  play(a) {
    if (!this.idle(a.id)) return;
    if (this.current && a.replace) { this.#finish(false, true, a); return; }
    if (this.current) {
      if (this.queue.length >= queueMax()) { this.sc.warn(`cinematic "${a.id}": queue full, dropped`); return; }
      this.queue.push(a);
      return;
    }
    this.#start(a);
  }

  update(tick) {
    const a = this.current;
    if (!a || tick < this.stepEnd) return;
    if (this.index + 1 < a.steps.length) { this.index++; this.stepEnd += a.steps[this.index].ticks; this.#emitStep(); return; }
    this.#finish(false, false, null);
  }

  /** Skip vote; false = not the cutscene's (no skippable cutscene runs) → the dialog takes it */
  vote(team) {
    const sc = this.sc;
    const a = this.current;
    if (!a || !a.skippable) return false;
    if (!sc.isHuman(team) || sc.outcome) return true;
    this.votes |= 1 << team;
    const humans = sc.humanTeams;
    let n = 0;
    for (let i = 0; i < humans.length; i++) if (this.votes & (1 << humans[i])) n++;
    if (sc.events.wants('skipVotes')) sc.emit('skipVotes', { teams: humans.filter((t) => this.votes & (1 << t)), needed: humans.length });
    if (n >= humans.length) this.#finish(true, false, null);
    return true;
  }

  #start(a) {
    const sc = this.sc;
    this.current = a;
    this.index = 0;
    this.votes = 0;
    this.started++;
    const tick = sc.world.tick;
    this.stepEnd = tick + a.steps[0].ticks;
    this.endTick = tick + a.totalTicks;
    this.xs.length = 0;
    this.zs.length = 0;
    for (let i = 0; i < a.steps.length; i++) {
      const at = a.steps[i].at;
      const p = isPointObj(at) ? at : sc.points(at)[0];
      if (!p) sc.warn(`cinematic "${a.id}": step ${i} point ${JSON.stringify(at)} not found`);
      this.xs.push(p ? p.x : null);
      this.zs.push(p ? p.z : null);
    }
    if (sc.events.wants('skipVotes')) sc.emit('skipVotes', { teams: [], needed: sc.humanTeams.length });
    if (sc.events.wants('cinematic')) {
      const rate = tickRate();
      sc.emit('cinematic', {
        on: true, id: a.id, seconds: a.totalTicks / rate, skippable: a.skippable, letterbox: a.letterbox,
        steps: a.steps.map((s, i) => ({
          x: this.xs[i], z: this.zs[i], zoom: s.zoom ?? null, titleKey: s.titleKey ?? null, speaker: s.speaker ?? null, seconds: s.ticks / rate,
          demo: s.demo ?? null,
        })),
      });
    }
    this.#emitStep();
  }

  #emitStep() {
    const sc = this.sc;
    if (!sc.events.wants('cinematicStep')) return;
    const a = this.current;
    const s = a.steps[this.index];
    sc.emit('cinematicStep', {
      id: a.id, index: this.index, x: this.xs[this.index], z: this.zs[this.index], zoom: s.zoom ?? null,
      titleKey: s.titleKey ?? null, speaker: s.speaker ?? null, seconds: s.ticks / tickRate(), demo: s.demo ?? null,
    });
  }

  /** Ends the running cutscene; `next` (replace) starts right away, otherwise the queue head does */
  #finish(skipped, replaced, next) {
    const sc = this.sc;
    const a = this.current;
    this.current = null;
    this.votes = 0;
    if (a && sc.events.wants('cinematic')) sc.emit('cinematic', { on: false, id: a.id, skipped, replaced });
    if (skipped && sc.events.wants('skipVotes')) { // back to the dialog's votes
      const humans = sc.humanTeams;
      const dv = sc.dialogIdle() ? 0 : sc.skipVotes;
      sc.emit('skipVotes', { teams: humans.filter((t) => dv & (1 << t)), needed: humans.length });
    }
    if (next) this.#start(next);
    else if (this.queue.length) this.#start(this.queue.shift());
  }

  hashInto(mix) {
    mix(0x5c1e0005);
    mix(this.started);
    mix(this.current ? (this.current._aid ?? -1) : -2);
    mix(this.index); mix(this.stepEnd); mix(this.endTick); mix(this.votes);
    mix(this.queue.length);
    for (let i = 0; i < this.queue.length; i++) mix(this.queue[i]._aid ?? -1);
  }

  /** UI state after a restore / silent replay (allocates – UI only): null or the running cutscene */
  snapshot() {
    const a = this.current;
    if (!a) return null;
    const rate = tickRate();
    const tick = this.sc.world.tick;
    const s = a.steps[this.index];
    const humans = this.sc.humanTeams;
    return {
      id: a.id, index: this.index, skippable: a.skippable, letterbox: a.letterbox,
      x: this.xs[this.index], z: this.zs[this.index], zoom: s.zoom ?? null, titleKey: s.titleKey ?? null, speaker: s.speaker ?? null,
      demo: s.demo ?? null, stepSeconds: s.ticks / rate,
      stepSecondsLeft: Math.max(0, this.stepEnd - tick) / rate, secondsLeft: Math.max(0, this.endTick - tick) / rate,
      votes: humans.filter((t) => this.votes & (1 << t)), needed: humans.length, queued: this.queue.length,
    };
  }

  dispose() {
    if (this.sc.skipVote !== this.dialogSkip) delete this.sc.skipVote; // own property → the prototype method again
    this.queue.length = 0;
    this.current = null;
    if (this.sc.k5cine === this) this.sc.k5cine = null;
  }
}

registerScenarioExtension('k5cine', (sc) => new K5Cine(sc));

registerAction('cinematic', {
  compile(a, ctx, path) {
    if (a.id == null) a.id = DEFAULT_ID;
    if (typeof a.id !== 'string' || !a.id) ctx.error(`${path}.id: string expected`);
    a.skippable = a.skippable !== false;
    a.letterbox = a.letterbox !== false;
    a.replace = a.replace === true;
    if (!Array.isArray(a.steps) || !a.steps.length) { ctx.error(`${path}.steps: non-empty array expected`); a.steps = []; a.totalTicks = 0; return; }
    let total = 0;
    a.steps.forEach((s, i) => {
      const p = `${path}.steps[${i}]`;
      if (s === null || typeof s !== 'object') { ctx.error(`${p}: object expected`); a.steps[i] = s = { at: null }; }
      if (!isPointObj(s.at) && !(typeof s.at === 'string' && (s.at.startsWith('m:') || s.at.startsWith('start')))) {
        ctx.error(`${p}.at: 'm:…', 'start…' or { x, z } expected`);
      }
      if (s.seconds != null && !(Number(s.seconds) > 0)) ctx.error(`${p}.seconds: > 0 expected`);
      if (s.zoom != null && !Number.isFinite(s.zoom)) ctx.error(`${p}.zoom: number expected`);
      if (s.titleKey != null && typeof s.titleKey !== 'string') ctx.error(`${p}.titleKey: string expected`);
      if (s.demo != null) { // UI-only mechanic preview → normalised { type, bands? }
        const d = typeof s.demo === 'string' ? { type: s.demo } : s.demo;
        if (!d || !DEMO_TYPES.includes(d.type)) ctx.error(`${p}.demo: one of ${DEMO_TYPES.join(', ')} expected`);
        else if (d.bands != null && !(Number.isInteger(d.bands) && d.bands > 0)) ctx.error(`${p}.demo.bands: positive integer expected`);
        s.demo = d && DEMO_TYPES.includes(d.type) ? Object.freeze({ type: d.type, bands: d.bands ?? null }) : null;
      }
      s.ticks = Math.max(1, ctx.ticks(s.seconds ?? stepSeconds()));
      total += s.ticks;
    });
    a.totalTicks = total;
  },
  run(sc, a) {
    if (!a.steps?.length) return;
    if (!sc.k5cine) { sc.warn('cinematic: extension k5cine missing'); return; }
    sc.k5cine.play(a);
  },
});

registerCondition('cinematicIdle', {
  compile(c, ctx, path) { if (c.id != null && typeof c.id !== 'string') ctx.error(`${path}.id: string expected`); },
  evaluate: (sc, c) => sc.k5cine?.idle(c.id ?? null) ?? true,
});
