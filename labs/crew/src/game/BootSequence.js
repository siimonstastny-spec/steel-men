// STEEL MEN: Crew - start-up sequence of the cockpit (block C9, logic only: no DOM, no three.js, no timers of its own).
// Loading is shown as the start of the mech's systems: reactor -> diagnostics -> sensors -> targets -> (network) link -> the viewport
// shutter opens. The steps are the REAL loading steps: the game reports them, the bar never runs ahead of them and is never
// prolonged beyond the minimum time. The view (src/view/BootView.js) calls update(dt) every frame and draws `model`.
//
//   const boot = new BootSequence({ net: false, onSound: (id) => audio.playUi(id) });
//   boot.setDiagnostics({ parts: [{ slot: 'legs', name: 'Basic legs', hp: 1 }, ...], energy: { shield: 1/3, weapons: 1/3, move: 1/3 } });
//   boot.step('reactor', 0.4);  boot.done('reactor');  boot.fail('diagnostics', err);       // from the loading code
//   await boot.finish();            // true when the shutter has opened; false when disposed / shut down before; rejects when a critical step failed
//   boot.skip();                    // tap / key: skips the animation when everything is loaded (true when it did something)
//   await boot.shutdown('destroyed' | 'roundEnd' | 'exit');   // systems go dark, the shutter closes; resolves when it is closed
//   boot.update(dt);                // driven by the view; boot.model is the picture state (one live object, read only)
//   boot.holdOpening(true|false);   // [C67] READY keeps the shutter closed until released (team deathmatch lift ride)
//
// Deterministic and DOM free, so it can be tested without a browser. Time only comes from update(dt).
import { BOOT_DIAGNOSTICS, BOOT_PHASE, BOOT_SHUTDOWN, BOOT_SOUNDS, BOOT_STEPS, BOOT_TIMING } from '../config.js';

const EPS = 1e-6;
const MAX_PARTS = 8;
const clamp01 = (v) => (v > 0 ? (v < 1 ? v : 1) : 0);
const smooth = (t) => { const c = clamp01(t); return c * c * (3 - 2 * c); };

/** Step states in the model */
export const BOOT_STATE = Object.freeze({ PENDING: 'pending', ACTIVE: 'active', DONE: 'done', WARN: 'warn', FAILED: 'failed' });
/** Part states in the diagnostics */
export const BOOT_PART = Object.freeze({ OFF: 'off', CHECKING: 'checking', OK: 'ok', WARN: 'warn', BAD: 'bad' });

export class BootSequence {
  /**
   * @param {object} [options]
   * @param {boolean} [options.net]     a network game: the `link` step exists
   * @param {Array}   [options.steps]   step list (default BOOT_STEPS)
   * @param {object}  [options.timing]  timing (default BOOT_TIMING)
   * @param {(id: string) => void} [options.onSound]  called with a BOOT_SOUNDS id when a sound should play
   */
  constructor({ net = false, steps = BOOT_STEPS, timing = BOOT_TIMING, onSound = null } = {}) {
    this.timing = timing;
    this.baseTiming = timing;    // [C39] setShutterTiming overrides only the shutter times of this
    this.onSound = onSound;
    this.list = steps.filter((s) => net || !s.netOnly).map((s) => ({
      id: s.id, weight: Math.max(0, s.weight ?? 1), critical: s.critical !== false,
      progress: 0, finished: false, failed: false, error: null,
    }));
    this.totalWeight = this.list.reduce((a, s) => a + s.weight, 0);
    this.phase = BOOT_PHASE.LOADING;
    this.reason = null;
    this.error = null;           // the Error of a critical failure
    this.errorStep = null;
    this.time = 0;               // seconds since the start
    this.phaseTime = 0;
    this.display = 0;            // 0..1 bar shown
    this.stallTime = 0;
    this.skipped = false;
    this.openHold = false;       // [C67] holdOpening(true): READY waits with the shutter closed (team deathmatch lift ride)
    this.disposed = false;
    this.shutterFrom = 1;
    this.shownDone = 0;          // steps whose completion was already announced (relay sound)
    this.started = false;
    this.closeSounded = false;
    this.diagnostics = null;    // { parts: [{ slot, name, hp }], energy: {shield, weapons, move} | null }
    this.finishJob = null;       // { promise, resolve, reject }
    this.shutdownJob = null;
    this.model = {
      phase: this.phase, reason: null, time: 0, progress: 0, shutter: 0, lights: 0, alarm: false, stalled: false, stallCycles: 0,
      skippable: false, error: null, errorStep: null,
      steps: this.list.map((s) => ({ id: s.id, state: BOOT_STATE.PENDING, progress: 0, stalled: false })),
      parts: [], energy: null,
    };
  }

  // ------------------------------------------------------------------------------------------------------ reporting

  #find(id) { return this.list.find((s) => s.id === id) ?? null; }

  /** Progress of a step 0..1 (never goes back). Unknown id / already finished step: ignored */
  step(id, progress) {
    const s = this.#find(id);
    if (!s || s.finished || s.failed || !Number.isFinite(progress)) return;
    s.progress = Math.max(s.progress, clamp01(progress));
  }

  /** The step is loaded */
  done(id) {
    const s = this.#find(id);
    if (!s || s.failed) return;
    s.progress = 1;
    s.finished = true;
  }

  /** The step failed: a critical one stops the start (finish() rejects), the others only light up orange and the start goes on */
  fail(id, err) {
    const s = this.#find(id);
    if (!s || s.failed) return;
    s.failed = true;
    s.error = err instanceof Error ? err : new Error(String(err ?? id));
    this.#sound(BOOT_SOUNDS.fail);
    const running = this.phase === BOOT_PHASE.LOADING || this.phase === BOOT_PHASE.READY || this.phase === BOOT_PHASE.OPENING;
    if (s.critical && running) {
      this.error = s.error;
      this.errorStep = id;
      this.phase = BOOT_PHASE.FAILED;
      this.phaseTime = 0;
      this.#settle();
    } else {
      s.progress = 1;
      s.finished = true;
    }
  }

  /**
   * What the diagnostics show: { parts: [{ slot, name, hp }], energy: { shield, weapons, move } | null } - the real parts of the
   * loadout. hp = share of health 0..1 (1 = new, 0 = destroyed); name = a ready, translated text.
   */
  setDiagnostics(data) {
    const parts = Array.isArray(data?.parts) ? data.parts.slice(0, MAX_PARTS).map((p) => ({
      slot: String(p?.slot ?? ''), name: String(p?.name ?? ''), hp: Number.isFinite(p?.hp) ? clamp01(p.hp) : 1,
    })) : [];
    const e = data?.energy;
    this.diagnostics = { parts, energy: e && Number.isFinite(e.shield) && Number.isFinite(e.weapons) && Number.isFinite(e.move)
      ? { shield: clamp01(e.shield), weapons: clamp01(e.weapons), move: clamp01(e.move) } : null };
    this.model.parts = parts.map((p) => ({ slot: p.slot, name: p.name, hp: p.hp, state: BOOT_PART.OFF }));
    this.model.energy = this.diagnostics.energy ? { ...this.diagnostics.energy } : null;
  }

  // ------------------------------------------------------------------------------------------------------ control

  /** True while everything is loaded and the sequence still animates: a tap / key may skip it */
  get skippable() {
    // [C67] not while the opening is held (a tap picking a loadout behind the shutter must not turn into a skip)
    return !this.skipped && !this.openHold && (this.phase === BOOT_PHASE.READY || this.phase === BOOT_PHASE.OPENING
      || (this.phase === BOOT_PHASE.LOADING && this.list.every((s) => s.finished)));
  }

  /** Skips the animation (only when everything is loaded): the bar jumps full and the shutter opens quickly. Returns true when it did */
  skip() {
    if (!this.skippable) return false;
    this.skipped = true;
    if (this.phase === BOOT_PHASE.LOADING) { this.display = 1; this.phase = BOOT_PHASE.READY; this.phaseTime = 0; }
    return true;
  }

  /** Promise: true after the shutter has opened; false when the sequence was disposed / shut down first; rejects (Error of the step) after a critical failure */
  finish() {
    if (!this.finishJob) {
      const job = {};
      job.promise = new Promise((resolve, reject) => { job.resolve = resolve; job.reject = reject; });
      this.finishJob = job;
      this.#settle();
    }
    return this.finishJob.promise;
  }

  /** Resolves / rejects the finish promise when its outcome is known */
  #settle() {
    const job = this.finishJob;
    if (!job || job.done) return;
    if (this.phase === BOOT_PHASE.OPEN) { job.done = true; job.resolve(true); }
    else if (this.phase === BOOT_PHASE.FAILED) { job.done = true; job.reject(this.error); }
    else if (this.disposed || this.phase === BOOT_PHASE.SHUTDOWN || this.phase === BOOT_PHASE.OFF) { job.done = true; job.resolve(false); }
  }

  /** Powers the systems down (reason: 'destroyed' | 'roundEnd' | 'exit'): lights go out one by one, the shutter closes. Resolves when it is closed */
  shutdown(reason = 'exit') {
    if (this.shutdownJob) return this.shutdownJob.promise;
    const job = {};
    job.promise = new Promise((resolve) => { job.resolve = resolve; });
    this.shutdownJob = job;
    this.reason = BOOT_SHUTDOWN[reason] ? reason : 'exit';
    if (this.disposed || this.phase === BOOT_PHASE.OFF) { job.resolve(); return job.promise; }
    this.phase = BOOT_PHASE.SHUTDOWN;
    this.phaseTime = 0;
    this.shutterFrom = this.model.shutter;
    this.lightsFrom = this.model.lights;
    this.#sound(BOOT_SOUNDS.shutdown);
    if (BOOT_SHUTDOWN[this.reason].alarm) this.#sound(BOOT_SOUNDS.alarm);
    this.#settle();
    return job.promise;
  }

  /**
   * [C39] Shutter times of the cockpit layout (COCKPIT_LAYOUTS.<layout>.shutter: { openSeconds, skipSeconds, closeSeconds },
   * each optional; a missing / non-positive value keeps the base timing). Ignored while the shutter moves (opening /
   * shutdown), so an animation never jumps. Not per frame: builds one timing object when a value changes.
   */
  setShutterTiming(spec) {
    if (this.disposed || this.phase === BOOT_PHASE.OPENING || this.phase === BOOT_PHASE.SHUTDOWN) return;
    const B = this.baseTiming;
    const pick = (v, base) => (Number.isFinite(v) && v > 0 ? v : base);
    const open = pick(spec?.openSeconds, B.shutterSeconds);
    const skip = pick(spec?.skipSeconds, B.skipShutterSeconds);
    const close = pick(spec?.closeSeconds, B.shutterCloseSeconds);
    const T = this.timing;
    if (open === T.shutterSeconds && skip === T.skipShutterSeconds && close === T.shutterCloseSeconds) return;
    this.timing = Object.freeze({ ...B, shutterSeconds: open, skipShutterSeconds: skip, shutterCloseSeconds: close });
  }

  /**
   * [C67] Holds the opening: while on, a READY sequence (everything up, lights on) keeps its shutter closed; off = it opens
   * as usual (at once when READY lasted readyHoldSeconds already). The team deathmatch start: the own lift ride runs
   * behind the closed shutter, the arena releases it so the opening ends shortly before the arrival (liftShutter.js).
   */
  holdOpening(on) { this.openHold = !!on; }

  /** [C67] Everything is up and the shutter waits for holdOpening(false) */
  get holding() { return this.openHold && this.phase === BOOT_PHASE.READY; }

  /** [C67] Seconds the shutter takes to open from now on (skipped = the short opening) */
  get openSeconds() { return this.skipped ? this.timing.skipShutterSeconds : this.timing.shutterSeconds; }

  /**
   * [C39] May the HUD (DOM HUD, glass HUD, touch controls, control targets) be seen: from the moment the shutter starts to
   * open, and during a shutdown until the shutter starts to close. Never while loading / ready / failed / off.
   */
  get hudVisible() {
    const p = this.phase;
    return p === BOOT_PHASE.OPEN || p === BOOT_PHASE.OPENING || (p === BOOT_PHASE.SHUTDOWN && this.model.shutter >= 1);
  }

  /** Ends the sequence: pending promises are settled (finish -> false, shutdown resolved); update() does nothing afterwards */
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.#settle();
    this.shutdownJob?.resolve();
  }

  #sound(id) { if (this.onSound) this.onSound(id); }

  // ------------------------------------------------------------------------------------------------------ time

  /** Advances the sequence by dt seconds (frames longer than timing.maxDt count as maxDt) and refreshes `model` */
  update(dtRaw) {
    if (this.disposed) return;
    const T = this.timing;
    const dt = Math.min(Math.max(0, Number.isFinite(dtRaw) ? dtRaw : 0), T.maxDt);
    if (!this.started) { this.started = true; this.#sound(BOOT_SOUNDS.ignite); }
    this.time += dt;
    switch (this.phase) {
      case BOOT_PHASE.LOADING: this.#loading(dt); break;
      case BOOT_PHASE.READY:
        this.phaseTime += dt;
        if (!this.openHold && this.phaseTime >= (this.skipped ? 0 : T.readyHoldSeconds)) { this.phase = BOOT_PHASE.OPENING; this.phaseTime = 0; this.#sound(BOOT_SOUNDS.shutter); }
        break;
      case BOOT_PHASE.OPENING: {
        this.phaseTime += dt;
        const dur = this.skipped ? T.skipShutterSeconds : T.shutterSeconds;
        this.model.shutter = smooth(this.phaseTime / dur);
        if (this.phaseTime >= dur) { this.phase = BOOT_PHASE.OPEN; this.model.shutter = 1; this.#settle(); }
        break;
      }
      case BOOT_PHASE.SHUTDOWN: this.#shuttingDown(dt); break;
      default: break;   // OPEN, FAILED, OFF: nothing moves
    }
    if (this.phase === BOOT_PHASE.OPENING || this.phase === BOOT_PHASE.READY || this.phase === BOOT_PHASE.OPEN) this.display = 1;
    this.#refresh();
  }

  #loading(dt) {
    const T = this.timing;
    // the bar follows the real loading IN ORDER: finished steps from the front, then the progress of the first unfinished one
    let target = 0;
    if (this.totalWeight > 0) {
      let acc = 0;
      for (const s of this.list) {
        if (s.finished) { acc += s.weight; continue; }
        acc += s.weight * s.progress;
        break;
      }
      target = acc / this.totalWeight;
    } else {
      target = 1;
    }
    // ... and never faster than 1 / minSeconds per second: the minimum duration, nothing else is added
    this.display = Math.min(this.display + dt / Math.max(T.minSeconds, EPS), target);
    const waiting = this.display >= target - EPS && this.display < 1 - EPS;
    this.stallTime = waiting ? this.stallTime + dt : 0;
    if (this.display >= 1 - EPS && this.list.every((s) => s.finished)) {
      this.display = 1;
      this.phase = BOOT_PHASE.READY;
      this.phaseTime = 0;
    }
  }

  #shuttingDown(dt) {
    const T = this.timing;
    this.phaseTime += dt;
    const lightT = clamp01(this.phaseTime / T.shutdownSeconds);
    this.model.lights = (this.lightsFrom ?? 1) * (1 - lightT);
    if (this.phaseTime > T.shutdownSeconds) {
      const c = clamp01((this.phaseTime - T.shutdownSeconds) / T.shutterCloseSeconds);
      if (!this.closeSounded) { this.closeSounded = true; this.#sound(BOOT_SOUNDS.shutterClose); }
      this.model.shutter = this.shutterFrom * (1 - smooth(c));
      if (c >= 1) { this.phase = BOOT_PHASE.OFF; this.model.shutter = 0; this.shutdownJob?.resolve(); }
    }
  }

  // ------------------------------------------------------------------------------------------------------ model

  /** Writes the picture state (in place, no allocation) */
  #refresh() {
    const T = this.timing;
    const m = this.model;
    m.phase = this.phase;
    m.reason = this.reason;
    m.time = this.time;
    m.progress = this.display;
    m.error = this.error ? this.error.message : null;
    m.errorStep = this.errorStep;
    m.skippable = this.skippable;
    m.alarm = this.phase === BOOT_PHASE.SHUTDOWN && !!BOOT_SHUTDOWN[this.reason]?.alarm;
    m.stalled = this.phase === BOOT_PHASE.LOADING && this.stallTime >= T.stallSeconds;
    m.stallCycles = m.stalled ? 1 + Math.floor((this.stallTime - T.stallSeconds) / Math.max(T.stallRepeatSeconds, EPS)) : 0;
    if (this.phase === BOOT_PHASE.LOADING || this.phase === BOOT_PHASE.READY || this.phase === BOOT_PHASE.OPENING || this.phase === BOOT_PHASE.OPEN
      || this.phase === BOOT_PHASE.FAILED) {
      m.lights = this.phase === BOOT_PHASE.OPEN ? 1 : this.display;
      if (this.phase === BOOT_PHASE.LOADING || this.phase === BOOT_PHASE.FAILED || this.phase === BOOT_PHASE.READY) m.shutter = 0;
    }
    // steps: boundaries of the weighted bar
    let start = 0;
    let announced = 0;
    let activeSet = false;
    for (let i = 0; i < this.list.length; i++) {
      const s = this.list[i];
      const ms = m.steps[i];
      const span = this.totalWeight > 0 ? s.weight / this.totalWeight : 0;
      const end = start + span;
      const shown = span > 0 ? clamp01((this.display - start) / span) : 1;
      ms.progress = shown;
      ms.stalled = false;
      if (s.failed && s.critical) ms.state = BOOT_STATE.FAILED;
      else if (this.display >= end - EPS && s.finished) { ms.state = s.failed ? BOOT_STATE.WARN : BOOT_STATE.DONE; announced++; }
      else if (!activeSet) { ms.state = BOOT_STATE.ACTIVE; activeSet = true; ms.stalled = m.stalled; }
      else ms.state = BOOT_STATE.PENDING;
      start = end;
    }
    if (announced > this.shownDone) { this.shownDone = announced; this.#sound(BOOT_SOUNDS.relay); }
    this.#refreshParts();
  }

  /** Parts of the diagnostics light up one by one while the diagnostics step is shown, all of them once it is done */
  #refreshParts() {
    const m = this.model;
    const n = m.parts.length;
    if (n === 0) return;
    const di = this.list.findIndex((s) => s.id === 'diagnostics');
    const stepShown = di >= 0 ? m.steps[di] : null;
    const all = this.phase === BOOT_PHASE.OPEN || this.phase === BOOT_PHASE.OPENING || this.phase === BOOT_PHASE.READY
      || (stepShown && (stepShown.state === BOOT_STATE.DONE || stepShown.state === BOOT_STATE.WARN)) || (!stepShown && this.display >= 1);
    const shutT = this.phase === BOOT_PHASE.SHUTDOWN ? clamp01(this.phaseTime / this.timing.shutdownSeconds) : 0;
    for (let i = 0; i < n; i++) {
      const p = m.parts[i];
      const lit = all || (stepShown && stepShown.progress >= (i + 1) / n);
      let state = BOOT_PART.OFF;
      if (lit) {
        const B = BOOT_DIAGNOSTICS;
        state = p.hp >= B.okShare ? BOOT_PART.OK : (p.hp >= B.warnShare ? BOOT_PART.WARN : BOOT_PART.BAD);
      } else if (stepShown && stepShown.state === BOOT_STATE.ACTIVE && stepShown.progress >= i / n) {
        state = BOOT_PART.CHECKING;
      }
      // shutdown: the parts go out one by one
      if (this.phase === BOOT_PHASE.SHUTDOWN && shutT >= (i + 1) / n) state = BOOT_PART.OFF;
      p.state = state;
    }
  }
}
