// Steel Men – [GFX3] graphics test ("Detect automatically"): the run, the frame recording and the evaluation. No DOM here
// (panel and dialogs: src/ui/BenchmarkUi.js, the scene: src/game/BenchmarkScene.js, wiring: src/main.js). Visual side only.
// Every preset is one page load with the same fixed battle (the MSAA setting is decided when the renderer is created, and a
// match cannot be torn down), the best preset first; the first one that holds the target is the result:
//   requestBenchmark() → reload → [calibrate the monitor → load the scene → warm up → measure] → next preset (reload) … →
//   finish() → reload to the menu, where the result dialog shows pendingBenchmarkResult().
// The saved graphics are never touched by the test: while it runs Profile.js shows the preset under test to the game (state.override)
// without saving it, so nothing has to be restored – a closed tab loses nothing.
// Two parts, kept apart so the C# port can take the first one as it is (docs/roadmap/csharp-port.md):
//   1. LOGIC (portable) – target frame time, evaluation of recorded frame times, the order of presets, BenchmarkRun (a state
//      machine fed with frame timestamps). Pure functions / a class, no browser API, no allocation per frame.
//   2. ADAPTER (browser) – the state of the whole test in sessionStorage, reload, the singleton run the main loop feeds.
import { GRAPHICS } from '../config.js';
import { getSettings, updateSettings, graphicsPresetOptions } from './Profile.js';

const B = GRAPHICS.benchmark;
const MS = GRAPHICS.frameGate.msPerSecond;

// ================================================================ 1. LOGIC (portable)

export const BENCH_PHASE = { calibrate: 'calibrate', load: 'load', warmup: 'warmup', measure: 'measure', done: 'done' };
/** What BenchmarkRun.noteFrame reports */
export const BENCH_EVENT = { none: 0, calibrated: 1, measureStarted: 2, measured: 3, hidden: 4, loadTimeout: 5 };

/** The frame time the game must hold: the longer of 1000 / targetFps and the monitor period (a 30 Hz monitor cannot do 60) */
export function targetFrameMs(periodMs) {
  return Math.max(MS / B.targetFps, periodMs);
}

/** Median of values[0 .. count) (a sorted copy – called once per calibration, never per frame) */
export function medianOf(values, count) {
  const sorted = Float64Array.from(values.subarray(0, count)).sort();
  return count ? sorted[Math.floor(count / 2)] : 0;
}

/**
 * Judges recorded frame intervals: times[0 .. count) in ms between two consecutive drawn frames.
 * @returns {{ frames, avgFps, lowFps, withinShare, passed }} passed = at least GRAPHICS.benchmark.minFrames frames and at
 *   least passShare of them ≤ targetMs × tolerance; avgFps = frames / total time; lowFps = FPS of the worst lowShare of the frames
 */
export function evaluateFrames(times, count, targetMs) {
  if (count <= 0) return { frames: 0, avgFps: 0, lowFps: 0, withinShare: 0, passed: false };
  const limit = targetMs * B.tolerance;
  let total = 0, within = 0;
  for (let i = 0; i < count; i++) {
    total += times[i];
    if (times[i] <= limit) within++;
  }
  const sorted = Float64Array.from(times.subarray(0, count)).sort();
  const worst = Math.max(1, Math.ceil(count * B.lowShare));
  let worstSum = 0;
  for (let i = count - worst; i < count; i++) worstSum += sorted[i];
  const withinShare = within / count;
  return {
    frames: count,
    avgFps: total > 0 ? count * MS / total : 0,
    lowFps: worstSum > 0 ? worst * MS / worstSum : 0,
    withinShare,
    passed: count >= B.minFrames && withinShare >= B.passShare,
  };
}

/** Index in `order` of the preset to test after `results` (one per tested preset), -1 = the test is over (one passed / all done) */
export function nextPresetIndex(order, results) {
  if (results.length && results[results.length - 1].passed) return -1;
  return results.length < order.length ? results.length : -1;
}

/** The result of a finished test: the first preset that passed; none passed = the last preset + belowMinimum */
export function recommendedPreset(order, results) {
  const hit = results.find((r) => r.passed);
  return hit ? { preset: hit.preset, belowMinimum: false } : { preset: order[order.length - 1], belowMinimum: true };
}

/**
 * One run of the test (one preset): feed it the timestamp of every frame of the main loop (ms, the rAF time – the same clock
 * as the frame gate). Phases: calibrate (periodMs unknown: calibrationFrames intervals, the median = the monitor period; the
 * main loop of the menu runs meanwhile, the world is not drawn) → load (the caller loads the scene, frames ignored; sceneReady()
 * ends it) → warmup (warmupSeconds, not measured) → measure (measureSeconds, every interval recorded) → done (`result`).
 */
export class BenchmarkRun {
  constructor(periodMs = 0) {
    this.cal = new Float64Array(B.calibrationFrames);
    this.times = new Float64Array(Math.ceil(B.measureSeconds * B.maxFps));
    this.reset(periodMs);
  }

  /** periodMs = the monitor period when already calibrated (0 = calibrate first) */
  reset(periodMs = 0) {
    this.periodMs = periodMs;
    this.targetMs = periodMs > 0 ? targetFrameMs(periodMs) : 0;
    this.phase = periodMs > 0 ? BENCH_PHASE.load : BENCH_PHASE.calibrate;
    this.calCount = 0;
    this.last = 0;          // timestamp of the previous frame, 0 = none yet in this phase
    this.phaseStart = 0;
    this.count = 0;         // recorded intervals
    this.leftMs = 0;        // ms left of the warm-up / the measurement (for the panel)
    this.result = null;
  }

  /** The scene is loaded and simulating: the warm-up starts with the next frame */
  sceneReady() {
    if (this.phase !== BENCH_PHASE.load) return;
    this.phase = BENCH_PHASE.warmup;
    this.last = 0;
    this.phaseStart = 0;
    this.leftMs = B.warmupSeconds * MS;
  }

  /** One frame of the main loop at `now` (ms). Returns a BENCH_EVENT. No allocation (the evaluation at the end allocates once) */
  noteFrame(now) {
    const gap = this.last > 0 ? now - this.last : 0;
    this.last = now;
    switch (this.phase) {
      case BENCH_PHASE.calibrate: return this.#calibrate(gap);
      case BENCH_PHASE.load: return this.#load(now);
      case BENCH_PHASE.warmup: return this.#warmup(now, gap);
      case BENCH_PHASE.measure: return this.#measure(now, gap);
      default: return BENCH_EVENT.none;
    }
  }

  #calibrate(gap) {
    if (gap <= 0 || gap > B.hiddenGapMs) { this.calCount = 0; return BENCH_EVENT.none; }   // a stall: start the series again
    this.cal[this.calCount++] = gap;
    if (this.calCount < this.cal.length) return BENCH_EVENT.none;
    this.periodMs = medianOf(this.cal, this.calCount);
    this.targetMs = targetFrameMs(this.periodMs);
    this.phase = BENCH_PHASE.load;
    this.phaseStart = 0;   // the load timeout counts from the next frame
    return BENCH_EVENT.calibrated;
  }

  /** Frames are not measured while the scene loads, but the load must not hang for ever (loadTimeoutSeconds) */
  #load(now) {
    if (!this.phaseStart) this.phaseStart = now;
    return now - this.phaseStart > B.loadTimeoutSeconds * MS ? BENCH_EVENT.loadTimeout : BENCH_EVENT.none;
  }

  #warmup(now, gap) {
    if (!this.phaseStart || gap > B.hiddenGapMs) this.phaseStart = now;   // first frame / a stall of the page load: the warm-up starts over
    this.leftMs = B.warmupSeconds * MS - (now - this.phaseStart);
    if (this.leftMs > 0) return BENCH_EVENT.none;
    this.phase = BENCH_PHASE.measure;
    this.phaseStart = now;
    this.count = 0;
    this.leftMs = B.measureSeconds * MS;
    return BENCH_EVENT.measureStarted;
  }

  #measure(now, gap) {
    if (gap > B.hiddenGapMs) return BENCH_EVENT.hidden;   // the tab was hidden / the page stopped: the numbers are worthless
    if (gap > 0 && this.count < this.times.length) this.times[this.count++] = gap;
    this.leftMs = B.measureSeconds * MS - (now - this.phaseStart);
    if (this.leftMs > 0) return BENCH_EVENT.none;
    this.leftMs = 0;
    this.phase = BENCH_PHASE.done;
    this.result = evaluateFrames(this.times, this.count, this.targetMs);
    return BENCH_EVENT.measured;
  }
}

// ================================================================ 2. ADAPTER (browser)

let reloadPage = () => window.location.reload();
/** Replaces the page reload (main.js can free the audio first); default window.location.reload() */
export function setBenchmarkReload(fn) { reloadPage = typeof fn === 'function' ? fn : () => window.location.reload(); }

function readState() {
  try {
    const state = JSON.parse(sessionStorage.getItem(B.sessionKey));
    return state && typeof state === 'object' ? state : null;
  } catch { return null; }
}

function writeState(state) {
  try {
    if (state) sessionStorage.setItem(B.sessionKey, JSON.stringify(state));
    else sessionStorage.removeItem(B.sessionKey);
    return true;
  } catch { return false; }
}

const overrideOf = (preset) => ({ quality: preset, advanced: graphicsPresetOptions(preset) });

/**
 * Starts the test: saves its state (presets in GRAPHICS.qualities order, the preset in use, where it was started from) and
 * reloads the page into the first run. Returns false (nothing happens) when the browser refuses to keep the state.
 * @param {string} [origin] 'menu' | 'settings' – only informative for the result dialog
 */
export function requestBenchmark(origin = 'menu') {
  const order = [...GRAPHICS.qualities];
  const state = {
    phase: 'running', origin, order, index: 0, results: [], periodMs: 0,
    original: getSettings().graphics.quality, override: overrideOf(order[0]), outcome: null,
  };
  if (!writeState(state)) return false;
  reloadPage();
  return true;
}

/**
 * The run in progress, read at page load: { preset, index, total, order, results, origin } or null when no test is running
 * (a finished one waits in pendingBenchmarkResult). It can be called at any time: Profile.js reads the same state by itself
 * for the preset under test, before the first renderer exists.
 */
export function pendingBenchmark() {
  const s = readState();
  if (!s || s.phase !== 'running' || !Array.isArray(s.order) || !(s.index >= 0 && s.index < s.order.length)) return null;
  return { preset: s.order[s.index], index: s.index, total: s.order.length, order: s.order, results: s.results ?? [], origin: s.origin ?? 'menu' };
}

/**
 * The outcome of a finished / aborted test, waiting for the menu to show it:
 * { aborted: '' | 'cancel' | 'hidden' | 'error', recommended, belowMinimum, results: [{ preset, passed, avgFps, lowFps, withinShare,
 * frames }], original, targetMs } or null. Read it; call clearBenchmarkResult() when the player has answered.
 */
export function pendingBenchmarkResult() {
  const s = readState();
  return s?.phase === 'result' && s.outcome ? s.outcome : null;
}

/** Forgets the outcome (the dialog was answered) */
export function clearBenchmarkResult() {
  if (readState()?.phase === 'result') writeState(null);
}

/**
 * "Use": saves the preset (all its advanced options, FPS limit Unlimited) as the player's graphics. Everything applies at once
 * except MSAA, which takes effect when a renderer is created – the caller reloads the page afterwards (main menu: cheap).
 */
export function applyBenchmarkPreset(preset) {
  if (!GRAPHICS.qualities.includes(preset)) return;
  updateSettings({ graphics: { quality: preset, advanced: graphicsPresetOptions(preset) } });
}

// the singleton run the main loop feeds (a page load is one run)
const run = new BenchmarkRun();
let active = false;      // startBenchmarkRun was called, the run is going
let ending = false;      // finish / abort already started the reload
let calibratedResolve = null;

/** The run object (phase, leftMs, targetMs … for the panel) */
export const benchmarkRun = run;
export const isBenchmarkActive = () => active && !ending;

/**
 * Begins this page's run: reads the state and, when the monitor is not calibrated yet, waits for the calibration (the main
 * loop must feed noteBenchmarkFrame meanwhile). Resolves with pendingBenchmark() once the scene may be loaded, null when no test
 * is running.
 */
export function startBenchmarkRun() {
  const pending = pendingBenchmark();
  if (!pending) return Promise.resolve(null);
  const s = readState();
  run.reset(s.periodMs > 0 ? s.periodMs : 0);
  active = true; ending = false;
  if (run.phase !== BENCH_PHASE.calibrate) return Promise.resolve(pending);
  return new Promise((resolve) => { calibratedResolve = () => resolve(pending); });
}

/** The scene is loaded and simulates: the warm-up starts */
export function benchmarkSceneReady() { run.sceneReady(); }

/** Feed it the rAF timestamp of every frame of the main loop (cheap; does nothing when no test runs) */
export function noteBenchmarkFrame(now) {
  if (!active || ending) return;
  const event = run.noteFrame(now);
  if (event === BENCH_EVENT.none) return;
  if (event === BENCH_EVENT.calibrated) {
    const s = readState();
    if (s) { s.periodMs = run.periodMs; writeState(s); }
    calibratedResolve?.();
    calibratedResolve = null;
  } else if (event === BENCH_EVENT.measured) completeRun();
  else if (event === BENCH_EVENT.hidden) abortBenchmark('hidden');
  else if (event === BENCH_EVENT.loadTimeout) abortBenchmark('error');
}

/** Stores the result of this run, then the next preset (reload) or the end of the test */
function completeRun() {
  const s = readState();
  if (!s) { ending = true; reloadPage(); return; }
  const r = run.result;
  s.results.push({ preset: s.order[s.index], passed: r.passed, avgFps: r.avgFps, lowFps: r.lowFps, withinShare: r.withinShare, frames: r.frames });
  const next = nextPresetIndex(s.order, s.results);
  if (next >= 0) {
    s.index = next;
    s.override = overrideOf(s.order[next]);
    ending = true;
    writeState(s);
    reloadPage();
  } else finishBenchmark(s);
}

/** All needed presets are measured: the outcome is stored and the page reloads to the menu */
function finishBenchmark(s) {
  const rec = recommendedPreset(s.order, s.results);
  ending = true;
  s.phase = 'result';
  s.override = null;
  s.outcome = { aborted: '', recommended: rec.preset, belowMinimum: rec.belowMinimum, results: s.results, original: s.original, targetMs: run.targetMs };
  writeState(s);
  reloadPage();
}

/** Ends the test without a result (Esc, a hidden tab, an error): the saved graphics stay as they were; the page reloads to the menu */
export function abortBenchmark(reason = 'cancel') {
  if (ending) return;
  ending = true;
  const s = readState() ?? { order: [...GRAPHICS.qualities], results: [], original: '' };
  s.phase = 'result';
  s.override = null;
  s.outcome = { aborted: reason, recommended: '', belowMinimum: false, results: s.results ?? [], original: s.original ?? '', targetMs: run.targetMs };
  writeState(s);
  reloadPage();
}
