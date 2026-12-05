// Steel Men – sound engine. Game code calls play('shotCannon', { position }) – nothing else is needed.
// Events come from data/sounds.json → events: each is synthesized (Synth.js patch) or played from a file; switching an event
// to a file is a data change only. Unknown events are silent. Audio only: never touches the simulation (no world.rng, no state).
// Mix: master (→ limiter → speakers) ← effects (→ duck) / ui / alerts / music buses, volumes from Profile settings.audio.
// Limits: AUDIO.maxVoices simultaneous voices (quietest × lowest priority is stolen), per-event cap and re-trigger window.
// [Z1] Files: variants ("files"), preload (preloadSounds), trim / fade / rate / gain in the data, radio voice filter,
// fog muffling (setAudibilityTest), "global" events without distance falloff, ducking of the effects bus (Announcer.js).
import { AUDIO, SETTINGS_DEFAULTS } from '../config.js';
import { getSettings } from '../core/Profile.js';
import { prepareSynth, renderPatch, getNoiseBuffer } from './Synth.js';

const MS_PER_SEC = 1000;     // no shared constant in config.js (Graphics.js keeps its own private one)
const RADIO_DEFAULT = 'default'; // "radio": true → AUDIO.radioPresets.default
let playErrorReported = false; // play() failures are logged once

let ctx = null;              // the one AudioContext (created on the first user gesture)
let decodeCtx = null;        // [Z1] OfflineAudioContext decoding files before the first gesture (AudioBuffers are shared)
let master = null;           // GainNode → compressor → destination
let compressor = null;
let duckNode = null;         // [Z1] effects bus → duck → master (Announcer lowers it while an announcement plays)
const buses = { effects: null, ui: null, alerts: null, music: null };

let data = null;             // data/sounds.json
let dataPromise = null;
const events = new Map();    // eventName -> EventState (aliases share the target's state)
const customEvents = new Map(); // [Z1] defineSoundEvent() entries (kept when the data (re)loads)

const fileBuffers = new Map();   // file -> AudioBuffer
const fileLoading = new Map();   // file -> Promise<AudioBuffer|null>
const fileMissing = new Set();   // files that failed once – not retried
const radioCurves = new Map();   // [Z1] radio preset object -> WaveShaper curve (Float32Array)

let listener = null;         // { x, y?, z } – where the player "hears" from (camera target)
let listenerRight = null;    // optional { x, z } camera right vector for stereo pan (world x when missing)
let muted = false;           // [J1] restoring a saved game / MP catch-up: event sounds are skipped
let audibilityTest = null;   // [Z1] (x, z) => boolean: false = the local player cannot see the point (fog)

let musicTrack = null;       // requested track (also before unlock)
let musicSource = null;

const voices = [];           // Voice pool (AUDIO.maxVoices), built with the context
let weakScore = 0;          // score of the voice weakestVoice() returned last
let gestureInstalled = false;
const disposeHooks = [];     // [Z1] Announcer / Loops reset themselves with disposeAudio()

/** Per event: data + re-trigger window + active voice count */
class EventState {
  constructor(name, entry, patches) {
    this.name = name;
    this.patch = entry.synth ? patches?.[entry.synth] ?? null : null;
    this.files = Array.isArray(entry.files) && entry.files.length ? entry.files.slice() : entry.file ? [entry.file] : null;
    this.category = AUDIO.categories.includes(entry.category) ? entry.category : AUDIO.defaultCategory;
    this.gain = entry.gain ?? 1;
    this.priority = entry.priority ?? 1;
    this.minInterval = (entry.minIntervalMs ?? AUDIO.defaultMinIntervalMs) / MS_PER_SEC;
    this.maxPerEvent = entry.maxPerEvent ?? AUDIO.defaultMaxPerEvent;
    this.pitchVar = entry.pitchVar ?? this.patch?.pitchVar ?? AUDIO.defaultPitchVar;
    this.gainVar = entry.gainVar ?? this.patch?.gainVar ?? AUDIO.defaultGainVar;
    // [Z1] file processing (seconds of the file; end 0 = to its end); rate multiplies the random pitch
    this.rate = entry.rate > 0 ? entry.rate : AUDIO.defaultRate;
    this.start = Math.max(0, entry.start ?? 0);
    this.end = Math.max(0, entry.end ?? 0);
    this.fadeIn = Math.max(0, entry.fadeIn ?? 0);
    this.fadeOut = Math.max(0, entry.fadeOut ?? 0);
    this.global = Boolean(entry.global);
    this.radio = entry.radio ? AUDIO.radioPresets[entry.radio === true ? RADIO_DEFAULT : entry.radio] ?? null : null;
    this.lastVariant = -1;
    this.reset();
  }
  reset() { this.lastTime = -Infinity; this.lastVoice = null; this.active = 0; }
}

/** One playing sound: its output node and sources. Pooled – handlers are bound once. */
class Voice {
  constructor() {
    this.active = false;
    this.state = null;
    this.output = null;
    this.tail = null;        // [Z1] last node of the chain (connected to the bus)
    this.nodes = new Array(AUDIO.maxVoiceNodes).fill(null); // [Z1] extra nodes (fade, radio, fog, pan) to disconnect
    this.nodeCount = 0;
    this.sources = new Array(AUDIO.maxLayers + 1).fill(null); // + radio hiss
    this.count = 0;
    this.endSource = null;
    this.start = 0;
    this.end = 0;
    this.score = 0;
    this.baseGain = 0;
    this.boost = 1;
    this.onEnded = (e) => { if (this.active && e.target === this.endSource) releaseVoice(this, true); };
  }
  /** Called by Synth.renderPatch for every source it starts */
  addSource(src, endTime) {
    if (this.count < this.sources.length) this.sources[this.count++] = src;
    src.onended = this.onEnded;
    if (endTime >= this.end) { this.end = endTime; this.endSource = src; }
  }
  /** [Z1] Records an extra node (disconnected on release) */
  keep(node) { if (this.nodeCount < this.nodes.length) this.nodes[this.nodeCount++] = node; return node; }
  /** [Z1] Appends a node after the current tail of the chain */
  append(node) { this.tail.connect(node); this.tail = node; return this.keep(node); }
}

// ---------- context / unlock ----------

function noop() {}

function onGesture() { unlockAudio(); }

function removeGestureListeners() {
  if (!gestureInstalled) return;
  gestureInstalled = false;
  window.removeEventListener('pointerdown', onGesture, true);
  window.removeEventListener('keydown', onGesture, true);
}

function onResumed() { if (ctx && ctx.state === 'running') removeGestureListeners(); checkRunning(); }

// [UPR2] "audio unlocked" hook: dubbing that was due before the first gesture (a briefing opened right after a reload) waits for it
const runningListeners = [];
let runningNotified = false;

/** fn() is called each time the AudioContext starts running (first gesture, resume after a suspend). @returns {() => void} unsubscribe */
export function onAudioRunning(fn) {
  if (typeof fn !== 'function') return noop;
  runningListeners.push(fn);
  return () => { const i = runningListeners.indexOf(fn); if (i >= 0) runningListeners.splice(i, 1); };
}

function checkRunning() {
  if (!ctx || ctx.state !== 'running') { runningNotified = false; return; }
  if (runningNotified) return;
  runningNotified = true;
  // backwards: a listener may unsubscribe itself (CampaignVoice.dispose) during the call without the splice skipping another one
  for (let i = runningListeners.length - 1; i >= 0; i--) {
    try { runningListeners[i]?.(); } catch (err) { console.warn('[sound] audio-running listener failed', err); }
  }
}

/**
 * Creates (first call) and resumes the AudioContext. Call from a user gesture; a one-time pointerdown/keydown listener
 * does it automatically. Before this, play() is a silent no-op. @returns {AudioContext|null}
 */
export function unlockAudio() {
  if (typeof window === 'undefined') return null;
  if (!ctx) {
    const Ctor = window.AudioContext || window.webkitAudioContext;
    if (!Ctor) { removeGestureListeners(); return null; }
    ctx = new Ctor();
    ctx.addEventListener('statechange', checkRunning); // [UPR2]
    buildGraph();
    prepareSynth(ctx);
    for (let i = 0; i < AUDIO.maxVoices; i++) voices.push(new Voice());
    refreshVolumes();
    if (musicTrack) startMusic(musicTrack);
  }
  if (ctx.state === 'running') { removeGestureListeners(); checkRunning(); }
  else ctx.resume().then(onResumed, noop);
  return ctx;
}

function buildGraph() {
  const c = AUDIO.compressor;
  compressor = ctx.createDynamicsCompressor();
  compressor.threshold.value = c.threshold;
  compressor.knee.value = c.knee;
  compressor.ratio.value = c.ratio;
  compressor.attack.value = c.attack;
  compressor.release.value = c.release;
  compressor.connect(ctx.destination);
  master = ctx.createGain();
  master.connect(compressor);
  duckNode = ctx.createGain();
  duckNode.connect(master);
  for (const k of Object.keys(buses)) { buses[k] = ctx.createGain(); buses[k].connect(k === 'effects' ? duckNode : master); }
}

function installGestureUnlock() {
  if (typeof window === 'undefined' || gestureInstalled || ctx) return;
  gestureInstalled = true;
  window.addEventListener('pointerdown', onGesture, true);
  window.addEventListener('keydown', onGesture, true);
}

// ---------- data ----------

/** Loads data/sounds.json once (started automatically on import). @returns {Promise<object|null>} */
export function loadSounds(url = AUDIO.dataUrl) {
  dataPromise ??= fetch(url)
    .then((res) => {
      if (!res.ok) throw new Error(`Sounds ${url}: HTTP ${res.status}`);
      return res.json();
    })
    .then((d) => { data = d; buildEvents(d); return d; })
    .catch((err) => { console.warn('[sound]', err); markMissing(url, err?.message ?? String(err)); dataPromise = null; return null; }); // [D3] reported too
  return dataPromise;
}

function buildEvents(d) {
  events.clear();
  const table = d.events ?? {};
  for (const [name, entry] of Object.entries(table)) if (!entry.alias) events.set(name, new EventState(name, entry, d.patches));
  for (const [name, entry] of Object.entries(table)) if (entry.alias && events.has(entry.alias)) events.set(name, events.get(entry.alias));
  for (const [name, entry] of customEvents) events.set(name, new EventState(name, entry, d.patches));
}

/** [Z1] The loaded data/sounds.json (announcements, classes …) or null before it loads */
export function soundData() { return data; }

/**
 * [Z1] Adds or replaces one event at run time (console tests, tools): same fields as data/sounds.json → events, e.g.
 * defineSoundEvent('test', { files: ['https://example.com/a.mp3'], radio: true }). Kept when the data reloads.
 */
export function defineSoundEvent(name, entry) {
  if (!name || !entry || entry.alias) return false;
  customEvents.set(name, entry);
  const old = events.get(name);
  if (old) for (let i = 0; i < voices.length; i++) if (voices[i].active && voices[i].state === old) releaseVoice(voices[i], false, 0);
  events.set(name, new EventState(name, entry, data?.patches));
  return true;
}

/** [Z1] true when the event exists (aliases included) */
export function hasSoundEvent(name) { return events.has(name); }

// ---------- mix ----------

/** Re-applies the volumes from settings.audio to the buses (call after the audio settings changed) */
export function refreshVolumes() {
  if (!ctx) return;
  const a = getSettings().audio;
  master.gain.value = a.master;
  buses.effects.gain.value = a.effects;
  buses.ui.gain.value = a.ui ?? SETTINGS_DEFAULTS.audio.ui;
  buses.alerts.gain.value = a.alerts ?? SETTINGS_DEFAULTS.audio.alerts; // [Z1] old profiles have no alerts
  buses.music.gain.value = a.music;
}

/** [J1] Mutes / unmutes event sounds (play); music is not touched */
export function setSoundMuted(on) { muted = Boolean(on); }

/** [Z1] true while event sounds are muted (save restore) */
export function isSoundMuted() { return muted; }

/**
 * [Z1] Fog of war: fn(x, z) → false when the local player cannot see the point. Positional, non-global sounds there
 * are muffled (AUDIO.fog). null removes the test. The engine knows nothing about FogOfWar – main.js passes e.g.
 * (x, z) => world.fog.isPointVisibleTo(localTeam(), x, z).
 */
export function setAudibilityTest(fn) { audibilityTest = typeof fn === 'function' ? fn : null; }

function isFogged(ev, position) {
  if (!audibilityTest || !position || ev.global) return false;
  try { return !audibilityTest(position.x, position.z); } catch { return false; }
}

/**
 * [Z1] Lowers the effects bus to `depth` (AUDIO.announcer.duckAttackSec) and raises it back after audio time `until`
 * (duckReleaseSec). A new call replaces the previous schedule, so back-to-back announcements keep it lowered.
 */
export function duckEffects(depth, until) {
  if (!ctx || !duckNode) return;
  const A = AUDIO.announcer;
  const g = duckNode.gain;
  const now = ctx.currentTime;
  const d = Number.isFinite(depth) ? Math.min(1, Math.max(0, depth)) : 1;
  g.cancelScheduledValues(now);
  g.setValueAtTime(g.value, now);
  g.linearRampToValueAtTime(d, now + A.duckAttackSec);
  const hold = Math.max(now + A.duckAttackSec, Number.isFinite(until) ? until : now);
  g.setValueAtTime(d, hold);
  g.linearRampToValueAtTime(1, hold + A.duckReleaseSec);
}

function resetDuck() {
  if (!ctx || !duckNode) return;
  duckNode.gain.cancelScheduledValues(ctx.currentTime);
  duckNode.gain.value = 1;
}

/** [Z1] Audio clock in seconds (AudioContext.currentTime), 0 before the first gesture */
export function audioTime() { return ctx ? ctx.currentTime : 0; }

/** [Z1] true once the AudioContext runs (play() is not a no-op) */
export function isAudioRunning() { return Boolean(ctx && ctx.state === 'running'); }

/** [Z1] fn() is called by disposeAudio() (Announcer / Loops reset) */
export function addDisposeHook(fn) { if (typeof fn === 'function' && !disposeHooks.includes(fn)) disposeHooks.push(fn); }

/**
 * Sets the point positional sounds are measured from (camera target; call on camera moves). The object is kept by
 * reference. @param {{x:number,y?:number,z:number}|null} p @param {{x:number,z:number}} [right] camera right vector for panning
 */
export function setListenerPosition(p, right) { listener = p ?? null; listenerRight = right ?? null; }

/** [Z5] The listener point (live object set by setListenerPosition) or null */
export function listenerPosition() { return listener; }

function distanceGain(position, global) {
  if (global || !position || !listener) return 1;
  const dx = position.x - listener.x, dy = (position.y ?? 0) - (listener.y ?? 0), dz = position.z - listener.z;
  const d2 = dx * dx + dy * dy + dz * dz;
  const max = AUDIO.maxDistance;
  if (d2 >= max * max) return 0;
  return (1 - Math.sqrt(d2) / max) ** AUDIO.falloffExponent;
}

function panOf(position) {
  if (!position || !listener || !AUDIO.panWidth) return 0;
  const dx = position.x - listener.x, dz = position.z - listener.z;
  const lateral = listenerRight ? dx * listenerRight.x + dz * listenerRight.z : dx;
  const p = (lateral / AUDIO.maxDistance) * AUDIO.panWidth;
  if (!Number.isFinite(p)) return 0;
  return p > 1 ? 1 : p < -1 ? -1 : p;
}

// ---------- voices ----------

function freeVoice() {
  for (let i = 0; i < voices.length; i++) if (!voices[i].active) return voices[i];
  return null;
}

/** Weakest active voice (of one event when `state` is given): score × remaining fraction, ties → oldest */
function weakestVoice(state, now) {
  let best = null, bestScore = Infinity;
  for (let i = 0; i < voices.length; i++) {
    const v = voices[i];
    if (!v.active || (state && v.state !== state)) continue;
    const span = v.end - v.start;
    const left = span > 0 ? Math.max(0, (v.end - now) / span) : 0;
    const s = v.score * v.boost * left;
    if (s < bestScore || (s === bestScore && best && v.start < best.start)) { best = v; bestScore = s; }
  }
  weakScore = bestScore;
  return best;
}

function onStolenEnded(e) {
  const out = e.target.steelMenOut;
  if (out) { out.disconnect(); e.target.steelMenOut = null; }
}

/** Frees the voice slot. fade = quick fade-out (stealing); hard = stop now */
function releaseVoice(v, ended, fadeSec = 0) {
  if (!v.active) return;
  const out = v.output;
  if (!ended) {
    const now = ctx.currentTime;
    if (fadeSec > 0) {
      out.gain.cancelScheduledValues(now);
      out.gain.setValueAtTime(out.gain.value, now);
      out.gain.linearRampToValueAtTime(0, now + fadeSec);
    }
    for (let i = 0; i < v.count; i++) {
      const src = v.sources[i];
      src.onended = onStolenEnded; // the slot is reused: the old chain disconnects itself when it stops
      src.steelMenOut = v.tail ?? out;
      try { src.stop(now + fadeSec); } catch { /* already stopped */ }
    }
    if (fadeSec <= 0) disconnectChain(v);
  } else {
    disconnectChain(v);
  }
  for (let i = 0; i < v.count; i++) v.sources[i] = null;
  for (let i = 0; i < v.nodeCount; i++) v.nodes[i] = null;
  if (v.state) {
    v.state.active = Math.max(0, v.state.active - 1);
    if (v.state.lastVoice === v) v.state.lastVoice = null;
  }
  v.active = false;
  v.state = null;
  v.output = null;
  v.tail = null;
  v.nodeCount = 0;
  v.count = 0;
  v.endSource = null;
}

function disconnectChain(v) {
  v.output?.disconnect();
  for (let i = 0; i < v.nodeCount; i++) v.nodes[i]?.disconnect();
  v.tail?.disconnect(); // the bus connection, even if a node did not fit into v.nodes
}

// ---------- files ----------

/** [Z1] File path → URL: absolute / relative-to-page paths (AUDIO.absoluteUrl) as they are, else under AUDIO.basePath */
function fileUrl(file) { return AUDIO.absoluteUrl.test(file) ? file : AUDIO.basePath + file; }

/** [Z1] Context that decodes files: the live one, else an OfflineAudioContext (before the first user gesture) */
function decoder() {
  if (ctx) return ctx;
  if (decodeCtx || typeof window === 'undefined') return decodeCtx;
  const Ctor = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (Ctor) decodeCtx = new Ctor(1, 1, AUDIO.decodeSampleRate);
  return decodeCtx;
}

const missingListeners = [];     // [D3] onSoundFileMissing(fn)
const missingReported = new Set(); // [D3] urls already reported (replayed to a listener registered later)

/** [D3] Marks a file as failed (once) and tells the listeners; a listener's error never reaches the game */
function markMissing(file, reason) {
  const url = fileUrl(file);
  if (missingReported.has(url)) return;
  fileMissing.add(file);
  missingReported.add(url);
  console.warn('[sound] file failed', file, reason ?? '');
  for (let i = 0; i < missingListeners.length; i++) {
    try { missingListeners[i](url, reason); } catch (err) { console.warn('[sound] missing-file listener failed', err); }
  }
}

/**
 * [D3] fn(url, reason) is called once for every sound file that could not be loaded / decoded (any sound: events, voices,
 * loops, music, dubbing); files that failed before the registration are replayed at once. DevNotice shows them in a corner.
 * @returns {() => void} unsubscribe
 */
export function onSoundFileMissing(fn) {
  if (typeof fn !== 'function') return noop;
  missingListeners.push(fn);
  for (const url of missingReported) {
    try { fn(url, null); } catch (err) { console.warn('[sound] missing-file listener failed', err); }
  }
  return () => { const i = missingListeners.indexOf(fn); if (i >= 0) missingListeners.splice(i, 1); };
}

/** [D3] Reports a file that is expected but is known not to exist (e.g. a dub line missing from the index). Never throws. */
export function reportMissingSound(file, reason) {
  if (file) markMissing(file, reason);
}

function loadFile(file) {
  if (fileBuffers.has(file)) return Promise.resolve(fileBuffers.get(file));
  const dec = decoder();
  if (fileMissing.has(file) || !dec || typeof fetch !== 'function') return Promise.resolve(null);
  let p = fileLoading.get(file);
  if (!p) {
    try {
      p = fetch(fileUrl(file))
        .then((res) => { if (!res.ok) throw new Error(`HTTP ${res.status}`); return res.arrayBuffer(); })
        .then((buf) => dec.decodeAudioData(buf))
        .then((audio) => { fileBuffers.set(file, audio); fileLoading.delete(file); return audio; })
        .catch((err) => {
          fileLoading.delete(file);
          markMissing(file, err?.message ?? String(err));
          return null;
        });
    } catch (err) { // fetch() itself threw (bad URL …)
      markMissing(file, err?.message ?? String(err));
      return Promise.resolve(null);
    }
    fileLoading.set(file, p);
  }
  return p;
}

/**
 * [D3] Decodes the given files (paths under AUDIO.basePath) ahead of time – the dubbing of one mission. Works before the first
 * gesture; failures are reported (onSoundFileMissing) and never reject. @returns {Promise<number>} how many loaded
 */
export function preloadFiles(files) {
  const jobs = [];
  for (const f of files ?? []) if (f) jobs.push(loadFile(f));
  return Promise.all(jobs).then((list) => list.reduce((n, b) => n + (b ? 1 : 0), 0), () => 0);
}

/**
 * [Z1] Decodes every file of the event table (variants, radio clicks) – call while the match loads, so the synth
 * fallback is never heard instead of a file. Works before the first user gesture. Missing files are reported once
 * and keep their synth fallback. @param {(done:number, total:number) => void} [onProgress]
 * @returns {Promise<{total:number, loaded:number, failed:number}>}
 */
export async function preloadSounds(onProgress) {
  await loadSounds();
  const files = new Set();
  for (const ev of events.values()) if (ev.files) for (const f of ev.files) files.add(f);
  const voice = currentVoice(); // only the chosen speaker
  if (voice) {
    const table = data?.announcements ?? {};
    for (const id of Object.keys(table)) if (table[id].voice) files.add(voiceState(voice, table[id].voice).files[0]);
  }
  for (const src of preloadSources) {
    try { for (const f of src() ?? []) if (f) files.add(f); } catch (err) { console.warn('[sound] preload source failed', err); }
  }
  const total = files.size;
  let done = 0, failed = 0;
  const jobs = [];
  for (const f of files) {
    jobs.push(loadFile(f).then((buf) => {
      if (!buf) failed++;
      done++;
      try { onProgress?.(done, total); } catch { /* UI callback errors never break loading */ }
    }));
  }
  await Promise.all(jobs);
  return { total, loaded: done - failed, failed };
}

/** [Z1] A decoded variant of the event (never the one played last when there are more), else null (starts loading) */
function pickBuffer(ev) {
  const files = ev.files;
  if (!files) return null;
  const n = files.length;
  let i = 0;
  if (n > 1) {
    i = Math.floor(Math.random() * (n - 1));
    if (ev.lastVariant >= 0 && i >= ev.lastVariant) i++;
  }
  for (let k = 0; k < n; k++) {
    const j = (i + k) % n;
    const f = files[j];
    const b = fileBuffers.get(f);
    if (b) { ev.lastVariant = j; return b; }
    if (!fileMissing.has(f) && !fileLoading.has(f)) loadFile(f);
  }
  return null;
}

/** [Z1] Soft-clip curve of a radio preset (built once) */
function radioCurve(preset) {
  let curve = radioCurves.get(preset);
  if (curve) return curve;
  const n = AUDIO.shaperSamples;
  const k = preset.drive;
  curve = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / (n - 1) - 1;
    curve[i] = ((1 + k) * x) / (1 + k * Math.abs(x));
  }
  radioCurves.set(preset, curve);
  return curve;
}

/** [Z1] Radio band-pass (+ soft clip) after the voice output; returns the band-pass input (for the hiss) */
function appendRadio(v, preset) {
  const hp = ctx.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.value = preset.highpassHz;
  hp.Q.value = preset.q;
  v.append(hp);
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = preset.lowpassHz;
  lp.Q.value = preset.q;
  v.append(lp);
  if (preset.drive > 0) {
    const shaper = ctx.createWaveShaper();
    shaper.curve = radioCurve(preset);
    v.append(shaper);
  }
  return hp;
}

// ---------- play ----------

/**
 * Plays a sound event (data/sounds.json → events). Silent before the first user gesture, while muted, for unknown events
 * and beyond AUDIO.maxDistance (unless the event is global). Never throws.
 * @param {string} eventName
 * @param {{position?: {x:number,y?:number,z:number}, delay?: number, rate?: number}} [opts] delay = start later by this
 *   many seconds; [Z5] rate = pitch multiplier (× the random pitch and the event's rate)
 * @returns {number} [Z1] seconds the sound lasts from now (delay and radio clicks included), 0 = nothing played
 */
export function play(eventName, opts) {
  if (muted || !ctx || ctx.state !== 'running') return 0;
  const ev = events.get(eventName);
  if (!ev) return 0;
  return playState(ev, opts);
}

// ---------- [Z1] announcement voices ----------

const voiceEvents = new Map(); // 'female/lowPower' -> EventState (built on first use)

/** Speaker chosen in settings.audio.voice ('female' | 'male' …), null = off or voices disabled in the data */
export function currentVoice() {
  if (!data || data.voices?.enabled === false) return null;
  const v = getSettings().audio?.voice ?? SETTINGS_DEFAULTS.audio.voice;
  return AUDIO.voices.includes(v) ? v : null; // 'off' and unknown values = no voice
}

/** File of a voice line: AUDIO.voicePath with {voice} / {id} replaced (relative to AUDIO.basePath) */
function voiceFile(voice, id) { return AUDIO.voicePath.replace('{voice}', voice).replace('{id}', id); }

function voiceState(voice, id) {
  const key = `${voice}/${id}`;
  return voiceEvents.get(key) ?? fileState(key, voiceFile(voice, id), data?.voices?.event, AUDIO.voiceEvent);
}

/** [Z4] One-file event built on first use (voice lines, crew responses): base fields over defaults, cached by key */
function fileState(key, file, base, defaults) {
  let ev = voiceEvents.get(key);
  if (!ev) {
    ev = new EventState(key, { ...defaults, ...base, files: [file] }, null);
    voiceEvents.set(key, ev);
  }
  return ev;
}

/**
 * [Z4] Plays one file as an event (CrewVoice): key caches the event, base = event fields (category, radio, gain …;
 * read on the first call only). @returns {number} like play()
 */
export function playFile(key, file, base, opts) {
  if (muted || !ctx || ctx.state !== 'running' || !key || !file) return 0;
  return playState(fileState(key, file, base, AUDIO.voiceEvent), opts);
}

/** [Z4] Stops the playing voices of a playFile key at once */
export function stopFile(key) {
  const ev = voiceEvents.get(key);
  if (!ev || !ctx) return;
  for (let i = 0; i < voices.length; i++) if (voices[i].active && voices[i].state === ev) releaseVoice(voices[i], false, AUDIO.stealFadeSec);
}

const preloadSources = []; // [Z4] fn() → iterable of extra files for preloadSounds (CrewVoice)

/** [Z4] fn() returns the extra files preloadSounds() should decode (called at preload time) */
export function addPreloadSource(fn) { if (typeof fn === 'function' && !preloadSources.includes(fn)) preloadSources.push(fn); }

/**
 * Plays the voice line `id` (announcement data "voice") in the speaker chosen in the settings; a change of the setting
 * applies to the next line. Silent when the voice is 'off', voices are disabled in the data (sounds.json → voices.enabled)
 * or the file is missing. @param {string} id @param {{position?, delay?}} [opts] @returns {number} like play()
 */
export function playVoice(id, opts) {
  if (muted || !ctx || ctx.state !== 'running' || !id) return 0;
  const voice = currentVoice();
  return voice ? playState(voiceState(voice, id), opts) : 0;
}

function playState(ev, opts) {
  const position = opts ? opts.position : null;
  const delay = opts && opts.delay > 0 ? opts.delay : 0;
  const rate = opts && opts.rate > 0 ? opts.rate : 1; // [Z5] pitch multiplier (heavier mech = lower step)
  if (!ev.radio) return playEvent(ev, position, delay, false, rate);
  // [Z1] radio voice: click – voice – click
  const R = ev.radio;
  const click = R.clickEvent ? events.get(R.clickEvent) : null;
  const useClick = click && !click.radio;
  const lead = useClick ? R.leadSec : 0;
  const dur = playEvent(ev, position, delay + lead);
  if (!dur) return 0;
  if (!useClick) return dur;
  playEvent(click, position, delay);
  const tailStart = dur + R.tailSec; // dur already contains delay + lead
  return Math.max(dur, tailStart + playEvent(click, position, tailStart, true));
}

/**
 * One voice of an event, starting `delay` s from now. force = ignore the re-trigger window (closing radio click).
 * @returns {number} seconds from now until it ends (0 = nothing played; for a delayed sound: delay + length)
 */
function playEvent(ev, position, delay, force = false, rateMul = 1) {
  const fogged = isFogged(ev, position);
  const gain = ev.gain * distanceGain(position, ev.global) * (fogged ? AUDIO.fog.gain : 1);
  if (!(gain >= AUDIO.minAudibleGain)) return 0; // also catches NaN from a non-finite position
  const bus = buses[ev.category] ?? buses[AUDIO.defaultCategory];
  if (master.gain.value * bus.gain.value < AUDIO.minAudibleGain) return 0;
  const now = ctx.currentTime;

  // Re-trigger window: merge into the running voice (slightly louder) instead of a new one
  if (!force && now - ev.lastTime < ev.minInterval) {
    const v = ev.lastVoice;
    if (v && v.active && v.boost < AUDIO.mergeMaxBoost) {
      v.boost = Math.min(AUDIO.mergeMaxBoost, v.boost * AUDIO.mergeGainBoost);
      v.output.gain.value = v.baseGain * v.boost;
    }
    return 0;
  }

  // Source: decoded file (variant), else the synth patch (also while the file loads or when it is missing)
  const buffer = pickBuffer(ev);
  if (!buffer && !ev.patch) return 0;

  // Voice: per-event cap, then the global cap (steal the weakest when the new sound matters more)
  const score = gain * ev.priority;
  let v;
  if (ev.active >= ev.maxPerEvent) {
    v = weakestVoice(ev, now);
    if (!v || weakScore > score) return 0;
    releaseVoice(v, false, AUDIO.stealFadeSec);
  } else {
    v = freeVoice();
    if (!v) {
      v = weakestVoice(null, now);
      if (!v || weakScore > score) return 0;
      releaseVoice(v, false, AUDIO.stealFadeSec);
    }
  }

  // Claim the slot first (ev.active counted together with it), so a failure below can release it consistently
  const t0 = now + delay;
  v.active = true;
  v.state = ev;
  v.output = null;
  v.tail = null;
  v.nodeCount = 0;
  v.count = 0;
  v.endSource = null;
  v.start = now;
  v.end = t0;
  v.score = score;
  v.boost = 1;
  ev.active++;
  try {
    const pitch = (1 + (Math.random() * 2 - 1) * ev.pitchVar) * rateMul;
    const g = gain * (1 + (Math.random() * 2 - 1) * ev.gainVar);
    v.baseGain = g;
    const out = ctx.createGain();
    out.gain.value = g;
    v.output = out;
    v.tail = out;
    const radioIn = ev.radio ? appendRadio(v, ev.radio) : null;
    if (fogged) {
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = AUDIO.fog.lowpassHz;
      v.append(lp);
    }
    const pan = panOf(position);
    if (Math.abs(pan) >= AUDIO.panMin) {
      const panner = ctx.createStereoPanner();
      panner.pan.value = pan;
      v.append(panner);
    }
    v.tail.connect(bus);
    if (buffer) {
      const rate = pitch * ev.rate;
      const offset = Math.min(ev.start, buffer.duration);
      const stop = ev.end > offset ? Math.min(ev.end, buffer.duration) : buffer.duration;
      const length = Math.max(0, stop - offset);
      const playLen = length / rate;
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.playbackRate.value = rate;
      if (ev.fadeIn > 0 || ev.fadeOut > 0) {
        const fade = v.keep(ctx.createGain()); // own node: merges change out.gain.value, which automation would ignore
        const floor = AUDIO.envFloor;
        const fin = Math.min(ev.fadeIn, playLen);
        const fout = Math.min(ev.fadeOut, playLen - fin);
        fade.gain.setValueAtTime(fin > 0 ? floor : 1, t0);
        if (fin > 0) fade.gain.linearRampToValueAtTime(1, t0 + fin);
        if (fout > 0) {
          fade.gain.setValueAtTime(1, t0 + playLen - fout);
          fade.gain.linearRampToValueAtTime(0, t0 + playLen);
        }
        src.connect(fade);
        fade.connect(out);
      } else {
        src.connect(out);
      }
      src.start(t0, offset, length);
      v.addSource(src, t0 + playLen);
    } else {
      renderPatch(ctx, ev.patch, out, t0, pitch, v);
    }
    if (radioIn && ev.radio.noiseGain > 0) addRadioHiss(v, radioIn, ev.radio.noiseGain, t0, v.end);
    ev.lastTime = now;
    ev.lastVoice = v;
    return v.end - now;
  } catch (err) {
    // play() runs inside simulation callbacks: it must never throw
    releaseVoice(v, true);
    if (!playErrorReported) { playErrorReported = true; console.warn('[sound] play failed', ev.name, err); }
    return 0;
  }
}

/** [Z1] Radio hiss under a voice: looping white noise into the band-pass, from t0 to t1 */
function addRadioHiss(v, input, level, t0, t1) {
  const noise = getNoiseBuffer('white');
  if (!noise || t1 <= t0) return;
  const src = ctx.createBufferSource();
  src.buffer = noise;
  src.loop = true;
  const g = v.keep(ctx.createGain());
  g.gain.value = level;
  src.connect(g);
  g.connect(input);
  src.start(t0, Math.random() * noise.duration);
  src.stop(t1);
  v.addSource(src, t1);
}

/** Stops every event sound at once (music keeps playing) */
export function stopAllSounds() {
  for (let i = 0; i < voices.length; i++) if (voices[i].active) releaseVoice(voices[i], false, 0);
  resetDuck();
}

// ---------- weapons ----------

const weaponEvents = new WeakMap(); // weapon stats object -> event name

function isFlame(s) {
  if (s.id && String(s.id).toLowerCase().includes(AUDIO.flameIdPart)) return true;
  if ((s.damage?.fire ?? 0) > 0) return true;
  const fx = s.effects;
  if (fx) for (let i = 0; i < fx.length; i++) if (AUDIO.flameEffects.includes(fx[i]?.type)) return true;
  return false;
}

function weaponFallbackEvent(s) {
  const F = AUDIO.weaponFallback;
  if (s.class === 'melee') return F.melee;
  if (s.class === 'area') return F.area;
  if (isFlame(s)) return F.flame;
  const speed = s.projectileSpeed ?? 0;
  if (speed > 0 && AUDIO.rocketShapes.includes(s.projectileShape)) return F.rocket;
  if (s.class === 'artillery') return F.artillery;
  if ((s.damage?.energy ?? 0) > (s.damage?.physical ?? 0)) return speed > 0 ? F.energyProjectile : F.energy;
  if (speed > 0) return F.projectile;
  if ((s.burst ?? 1) >= AUDIO.gatlingMinBurst || (s.spread ?? 0) > 0) return F.gatling;
  return F.hitscan;
}

/**
 * Sound event of a weapon's shot: data/sounds.json → weapons[id], else derived from the weapon data.
 * Cached per stats object (no allocation after the first call). @param {object} weaponStats stats.json weapon
 */
export function weaponSoundEvent(weaponStats) {
  if (!weaponStats) return AUDIO.weaponFallback.hitscan;
  let ev = weaponEvents.get(weaponStats);
  if (ev) return ev;
  ev = data?.weapons?.[weaponStats.id] ?? weaponFallbackEvent(weaponStats);
  if (data) weaponEvents.set(weaponStats, ev); // before the data loads the result is not cached (the map may differ)
  return ev;
}

const meleeEvents = new WeakMap(); // [Z4] melee weapon stats -> event

/** [Z4] Melee hit sound by weapon data: blades / claws (AUDIO.meleeSlash) → meleeSlash, the rest → meleeCrush */
export function meleeSoundEvent(weaponStats) {
  const E = AUDIO.meleeEvents;
  if (!weaponStats) return E.crush;
  let ev = meleeEvents.get(weaponStats);
  if (ev) return ev;
  const id = String(weaponStats.id ?? '').toLowerCase();
  const slash = AUDIO.meleeSlash.ids.includes(weaponStats.id) || AUDIO.meleeSlash.idParts.some((p) => id.includes(p));
  ev = slash ? E.slash : E.crush;
  meleeEvents.set(weaponStats, ev);
  return ev;
}

/**
 * [Z4] Impact sound of a shot by weapon data: energy weapons → impactEnergy, a miss into the ground / an obstacle →
 * impactGround, a hit on a unit / building → impactMetal (AUDIO.impactEvents). No allocation.
 */
export function impactSoundEvent(weaponStats, missed) {
  const E = AUDIO.impactEvents;
  const d = weaponStats?.damage;
  if (d && (d.energy ?? 0) > (d.physical ?? 0)) return E.energy;
  return missed ? E.ground : E.metal;
}

// ---------- music (files only, through the music bus) ----------

function startMusic(track) {
  const file = AUDIO.musicTracks[track];
  if (!file || !ctx) return;
  loadFile(file).then((buffer) => {
    if (!buffer || musicTrack !== track || musicSource) return;
    musicSource = ctx.createBufferSource();
    musicSource.buffer = buffer;
    musicSource.loop = true;
    musicSource.connect(buses.music);
    musicSource.start();
  });
}

/** Starts (or switches) background music by track name from AUDIO.musicTracks; stopMusic() ends it */
export function playMusic(track) {
  stopMusic();
  if (!AUDIO.musicTracks[track]) return;
  musicTrack = track;
  startMusic(track); // without a context yet: started by unlockAudio()
}

export function stopMusic() {
  musicTrack = null;
  if (!musicSource) return;
  try { musicSource.stop(); } catch { /* not started */ }
  musicSource.disconnect();
  musicSource = null;
}

// ---------- lifetime ----------

/**
 * Ends the match's audio: stops all voices, loops, announcements and music, clears the listener, the fog test and the
 * per-event windows. Keeps the AudioContext, noise buffers and decoded files (app-wide). Safe to call more than once.
 */
export function disposeAudio() {
  for (let i = 0; i < disposeHooks.length; i++) {
    try { disposeHooks[i](); } catch (err) { console.warn('[sound] dispose hook failed', err); }
  }
  if (ctx) stopAllSounds();
  stopMusic();
  listener = null;
  listenerRight = null;
  audibilityTest = null;
  for (const ev of events.values()) { ev.reset(); ev.lastVariant = -1; }
  for (const ev of voiceEvents.values()) ev.reset();
}

// ---------- [Z1] internals for Loops.js (not for game code) ----------

/** Live context (running) or null */
function runningContext() { return ctx && ctx.state === 'running' ? ctx : null; }

/** Gain of an event at a position: event gain × distance falloff × fog (0 = inaudible) */
function positionalGain(ev, position) {
  const g = ev.gain * distanceGain(position, ev.global) * (isFogged(ev, position) ? AUDIO.fog.gain : 1);
  return g >= AUDIO.minAudibleGain ? g : 0;
}

export const soundInternals = Object.freeze({
  context: runningContext,
  bus: (category) => buses[category] ?? buses[AUDIO.defaultCategory],
  event: (name) => events.get(name) ?? null,
  buffer: pickBuffer,
  gain: positionalGain,
  pan: panOf,
  muted: () => muted,
});

installGestureUnlock();
if (typeof fetch === 'function') loadSounds();
