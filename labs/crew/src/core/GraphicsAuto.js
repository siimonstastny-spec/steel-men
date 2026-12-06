// Steel Men – [GFX2] automatic graphics: what the game learns about the device and how it reacts. Visual side only (real
// time is allowed here, the simulation never reads any of it). Nothing here allocates per frame.
// [GFX3] The monitor refresh rate meter, the 'auto' FPS limit and the automatic preset drop are gone: the preset is chosen by the
// graphics test (GraphicsBenchmark.js) when the player asks for it, nothing changes it during a game. What is left:
// Two parts, kept apart so the C# port can swap the first one (docs/roadmap/csharp-port.md):
//   1. DETECTION – where the numbers come from in the browser: screen, WebGL renderer name, device class. A native build
//      reads them from the OS / the GPU API.
//   2. LOGIC – portable: preset from a device class (the instant first-run guess), the dynamic resolution regulator
//      (ResolutionGovernor, an Advanced option, off by default). Pure functions / a class fed with frame times, no browser API.
// Graphics.js wires both into the render settings; constants: GRAPHICS in config.js. Description: docs/notes/gfx2-auto.md,
// docs/notes/gfx3-benchmark.md.
import { GRAPHICS } from '../config.js';

const MS = GRAPHICS.frameGate.msPerSecond;
const DYN = GRAPHICS.dynamicResolution;

// ================================================================ 1. DETECTION (browser)

// The live object returned by getDisplayInfo (updated in place)
const info = {
  screenWidth: 0, screenHeight: 0,   // real screen resolution in device pixels (screen size × devicePixelRatio)
  devicePixelRatio: 1,
  gpuName: '',                       // WebGL renderer name as the browser gives it (device class is derived from it), '' = unknown
  gpuLabel: '',                      // gpuName shortened for display ("NVIDIA GeForce GTX 1650"); an unknown shape stays as is
  deviceClass: GRAPHICS.deviceClasses.unknown,   // 'software' | 'integrated' | 'discrete' | 'unknown'
  cores: 0,                          // logical processors, 0 = unknown
  mobile: false, touch: false,
};
let probed = false;                  // the one-off device probe (GPU name, class, cores) ran
const classRegex = {};               // compiled GRAPHICS.deviceClasses.patterns (built once)

/** Renderer name through a throw-away WebGL context that is released at once; '' when the browser does not give it */
function probeGpuName() {
  let name = '';
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl', { powerPreference: GRAPHICS.powerPreference });
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    if (ext) name = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) ?? '');
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
  } catch { name = ''; }
  return name;
}

const ANGLE_NAME = /^ANGLE \((.*)\)$/;                       // "ANGLE (vendor, name, backend)"
const ANGLE_FIELD_SEPARATOR = ', ';
const GPU_ID_SUFFIX = /\s*\(0x[0-9a-f]+\)/gi;                // device id "(0x00001F82)"
const GPU_BACKEND_SUFFIX = /\s+(?:Direct3D|OpenGL|Metal|Vulkan)\S*(?:\s+vs_\S+)?(?:\s+ps_\S+)?\s*$/i;   // "Direct3D11 vs_5_0 ps_5_0"
const GPU_RENDERER_PREFIX = /^ANGLE \w+ Renderer:\s*/i;      // "ANGLE Metal Renderer: Apple M1"
const GPU_DRIVER_SUFFIX = /\s*\([^()]*,[^()]*\)\s*$/;        // Mesa details "(radeonsi, polaris10, LLVM 15.0.7, DRM 3.49)"
const ANGLE_MIN_FIELDS = 3;

/** Readable card name from a WebGL renderer string: everything between the vendor and the backend of
 *  "ANGLE (vendor, name, backend)" (the name may contain ", " itself) without the device id, driver details and the API
 *  suffix; any other shape is returned unchanged */
function gpuLabelOf(raw) {
  const m = ANGLE_NAME.exec(raw);
  if (!m) return raw;
  const fields = m[1].split(ANGLE_FIELD_SEPARATOR);
  if (fields.length < ANGLE_MIN_FIELDS) return raw;
  const label = fields.slice(1, -1).join(ANGLE_FIELD_SEPARATOR)
    .replace(GPU_ID_SUFFIX, '').replace(GPU_BACKEND_SUFFIX, '').replace(GPU_DRIVER_SUFFIX, '').replace(GPU_RENDERER_PREFIX, '').trim();
  return label || raw;
}

function classifyDevice(name) {
  const D = GRAPHICS.deviceClasses;
  if (!name) return D.unknown;
  for (const id of D.order) {
    classRegex[id] ??= new RegExp(D.patterns[id].join('|'), 'i');
    if (classRegex[id].test(name)) return id;
  }
  return D.unknown;
}

function readScreen() {
  const dpr = window.devicePixelRatio || 1;
  info.devicePixelRatio = dpr;
  info.screenWidth = Math.round((window.screen?.width || 0) * dpr);
  info.screenHeight = Math.round((window.screen?.height || 0) * dpr);
}

function probeDevice() {
  if (probed) return;
  probed = true;
  info.gpuName = probeGpuName();
  info.gpuLabel = gpuLabelOf(info.gpuName);
  info.deviceClass = classifyDevice(info.gpuName);
  info.cores = navigator.hardwareConcurrency || 0;
  info.touch = (navigator.maxTouchPoints || 0) > 0;
  info.mobile = navigator.userAgentData?.mobile ?? /android|iphone|ipad|mobile/i.test(navigator.userAgent || '');
}

/**
 * What the game knows about the screen and the device: { screenWidth, screenHeight, devicePixelRatio, gpuName ('' = unknown),
 * gpuLabel, deviceClass ('software' | 'integrated' | 'discrete' | 'unknown'), cores, mobile, touch }. One live object
 * (read-only for callers); the first call runs the one-off probe (a short-lived WebGL context).
 */
export function getDisplayInfo() {
  probeDevice();
  readScreen();
  return info;
}

// ================================================================ 2. LOGIC (portable)

/** Preset id for a device { deviceClass, mobile } (GRAPHICS.autoPreset): a mobile device is always the mobile one */
export function presetForDevice(device) {
  const P = GRAPHICS.autoPreset;
  if (device.mobile) return P.mobile;
  return P[device.deviceClass] ?? P.unknown;
}

/**
 * Dynamic resolution regulator. Feed it the time between two DRAWN frames of the main loop and the target interval; it
 * keeps EMAs and moves `step` (index into GRAPHICS.dynamicResolution.steps; the render scale multiplier is `scale`):
 * one step down when the game is too slow for a while, one step up (a trial) when it holds the target for longer, with a
 * growing wait after a failed trial (no flicker). Guard: a step down that does not improve the frame time by minGain is
 * undone and further steps wait (the slowness is not the resolution). Settings in GRAPHICS.dynamicResolution.
 */
export class ResolutionGovernor {
  constructor() { this.reset(true); }

  /** Render scale multiplier of the current step (1 = full) */
  get scale() { return DYN.steps[this.step]; }

  /** true = back to full resolution and a fresh history (trials, ineffective holds); the measurement and the grace period always restart */
  reset(full = true) {
    if (full) {
      this.step = 0; this.upDelay = DYN.upSeconds; this.sinceStep = 0; this.lastStepUp = false;
      this.descentStart = 0; this.probing = false;
      this.holdLeft = 0; this.holdCount = 0;
    }
    this.restart();
  }

  /** Forgets the measurement only (the step stays); the grace period starts again, a running step check is cancelled */
  restart() {
    this.resetMeasure();
    this.graceLeft = DYN.graceSeconds;
    this.measured = 0;
    this.abortCheck();
  }

  /**
   * Gives up a running judgement of a step down (an ordinary step or the probe to the lowest step): the step goes back to
   * where the descent began, without a hold (nothing was found out). The caller applies `scale` afterwards.
   */
  abortCheck() {
    if (this.checkLeft > 0) this.step = this.descentStart;
    this.checkLeft = 0;
    this.probing = false;
  }

  /** Forgets the frame time averages and the timers (after a step or any other change that makes old numbers wrong) */
  resetMeasure() {
    this.ema = 0; this.emaSlow = 0; this.slow = false; this.slowTime = 0; this.fastTime = 0; this.samples = 0;
  }

  /** The frame time has improved by at least minGain against `before` (ms) */
  #improved(before) { return before > 0 && (before - this.ema) / before >= DYN.minGain; }

  /**
   * One drawn frame: ms since the previous drawn frame, targetMs = the interval the game should hold. canStep = false only
   * measures (dynamic resolution switched off). Returns +1 (one step lower resolution), -1 (one step higher: a trial, or
   * a step down that did not help was undone) or 0.
   */
  note(ms, targetMs, canStep = true) {
    if (!(ms > 0) || ms > DYN.maxFrameMs) {
      if (ms > DYN.loadGapMs) this.restart();   // loading / hidden tab: warm-up frames follow
      return 0;                                  // otherwise a hitch, not a measurement
    }
    const dt = ms / MS;
    this.ema = this.ema ? this.ema + (ms - this.ema) * DYN.smoothing : ms;
    this.emaSlow = this.emaSlow ? this.emaSlow + (ms - this.emaSlow) * DYN.fastSmoothing : ms;
    this.measured += dt;
    if (this.graceLeft > 0) { this.graceLeft -= dt; return 0; }
    this.samples++;
    this.sinceStep += dt;
    if (this.sinceStep >= DYN.upResetSeconds) this.upDelay = DYN.upSeconds;   // held for long: the next trial may come sooner
    if (this.holdLeft > 0) this.holdLeft -= dt;
    // slow: the quick EMA; "holds the target": the slow EMA, so a hitch or a cap that is not a divisor of the monitor rate
    // (frames of 13 / 27 ms around a 17 ms mean) does not keep resetting the timer. Under a cap / vsync the frame time cannot
    // be shorter than the target, so "holds" means the average is at the target, within fastFactor.
    this.slow = this.ema > targetMs * DYN.slowFactor;
    this.slowTime = this.slow ? this.slowTime + dt : 0;
    this.fastTime = this.emaSlow < targetMs * DYN.fastFactor ? this.fastTime + dt : 0;
    if (!canStep) return 0;
    if (this.checkLeft > 0) {                    // a step down is being judged: no other step meanwhile
      this.checkLeft -= dt;
      if (this.checkLeft > 0) return 0;
      if (this.samples < DYN.verdictSamples) { this.checkLeft = dt; return 0; }   // too few samples since the last reset: wait
      if (this.#improved(this.checkBefore)) { this.holdCount = 0; this.probing = false; }   // it helped: stay
      else if (!this.probing && this.slow && this.step < DYN.steps.length - 1) {
        // No visible gain yet but still too slow: a frame locked to the vsync grid (33 ms → 22 ms is still 33 ms) hides the
        // gain of a small step. Probe the lowest step once (one reallocation); it is judged against the frame time from
        // before the whole descent (checkBefore stays).
        this.probing = true;
        this.step = DYN.steps.length - 1;
        this.checkLeft = DYN.stepCheckSeconds;
        this.lastStepUp = false; this.sinceStep = 0;
        this.resetMeasure();
        return 1;
      } else {   // not even the lowest step helps (CPU) or the game holds the target anyway: back to where the descent began
        this.step = this.descentStart;
        this.probing = false;
        this.holdCount++;
        this.holdLeft = Math.min(DYN.ineffectiveBackoffSeconds * DYN.ineffectiveBackoffGrow ** (this.holdCount - 1), DYN.ineffectiveMaxSeconds);
        this.lastStepUp = false; this.sinceStep = 0;
        this.resetMeasure();
        return -1;
      }
    }
    if (this.slowTime >= DYN.slowSeconds && this.step < DYN.steps.length - 1 && this.holdLeft <= 0) {
      if (this.lastStepUp && this.sinceStep < DYN.trialFailSeconds) {   // the trial (or the time right after it) failed: wait longer
        this.upDelay = Math.min(this.upDelay * DYN.upBackoff, DYN.upMaxSeconds);
      }
      this.checkBefore = this.ema; this.checkLeft = DYN.stepCheckSeconds;
      this.descentStart = this.step;
      this.step++; this.lastStepUp = false; this.sinceStep = 0;
      this.resetMeasure();
      return 1;
    }
    if (this.fastTime >= this.upDelay && this.step > 0) {
      this.step--; this.lastStepUp = true; this.sinceStep = 0;
      this.resetMeasure();
      return -1;
    }
    return 0;
  }
}
