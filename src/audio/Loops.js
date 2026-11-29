// Steel Men – [Z1] looping sounds (engines, mining, construction, repair …). Game code (phase Z5 hooks):
//   const h = startLoop('loopEngine', { position: unit.position });  … setLoopPosition(h, p) … stopLoop(h);
// Any sound event can loop: a file loops between its start / end (data), without a file the synth patch holds its
// sustain (Synth.renderLoop). Only the AUDIO.maxLoops loudest (nearest) loops are audible, the rest wait silently and
// take over when they become louder; changes fade in / out. updateLoops(dt) from the render loop re-ranks them and
// follows the camera. Audio only – never touches the simulation. disposeAudio() stops all loops (dispose hook).
import { AUDIO } from '../config.js';
import { soundInternals as S, addDisposeHook } from './Sound.js';
import { renderLoop } from './Synth.js';

/** One loop handle (pooled; handles given out are numeric ids, so a stale id never stops a reused slot) */
class LoopSlot {
  constructor() {
    this.sources = new Array(AUDIO.maxLayers).fill(null);
    this.clear();
  }
  clear() {
    this.id = 0;
    this.ev = null;
    this.position = null;   // kept by reference (a live unit position works); null = non-positional
    this.score = 0;         // gain at the last ranking
    this.wanted = false;
    this.playing = false;
    this.out = null;
    this.panner = null;
    this.count = 0;
    this.fadeEnd = 0;       // audio time the fade-in ends (no gain updates before)
    for (let i = 0; i < this.sources.length; i++) this.sources[i] = null;
  }
  /** Synth.renderLoop calls this for every source it starts */
  addSource(src) { if (this.count < this.sources.length) this.sources[this.count++] = src; }
}

const slots = [];
for (let i = 0; i < AUDIO.maxLoopHandles; i++) slots.push(new LoopSlot());
const byId = new Map();      // handle id -> LoopSlot
let nextId = 0;
let timer = 0;

/** A stopped loop's chain disconnects itself when its source ends (the slot may already be reused) */
function onLoopSourceEnded(e) {
  const tail = e.target.steelMenOut;
  if (tail) { tail.disconnect(); e.target.steelMenOut = null; }
}

function startNodes(slot, ctx) {
  const ev = slot.ev;
  const buffer = S.buffer(ev);
  if (!buffer && !ev.patch) return; // file still loading and no synth fallback: tried again on the next ranking
  const now = ctx.currentTime;
  const out = ctx.createGain();
  out.gain.setValueAtTime(AUDIO.envFloor, now);
  out.gain.linearRampToValueAtTime(slot.score, now + AUDIO.loopFadeInSec);
  const panner = ctx.createStereoPanner();
  panner.pan.value = S.pan(slot.position);
  out.connect(panner);
  panner.connect(S.bus(ev.category));
  const pitch = 1 + (Math.random() * 2 - 1) * ev.pitchVar;
  slot.count = 0;
  if (buffer) {
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    const start = Math.min(ev.start, buffer.duration);
    src.loopStart = start;
    src.loopEnd = ev.end > start ? Math.min(ev.end, buffer.duration) : buffer.duration;
    src.playbackRate.value = pitch * ev.rate;
    src.connect(out);
    src.start(now, start);
    slot.addSource(src);
  } else {
    renderLoop(ctx, ev.patch, out, now, pitch, slot);
  }
  slot.out = out;
  slot.panner = panner;
  slot.playing = true;
  slot.fadeEnd = now + AUDIO.loopFadeInSec;
}

function stopNodes(slot, ctx, fadeSec) {
  if (!slot.playing) return;
  slot.playing = false;
  const now = ctx ? ctx.currentTime : 0;
  if (ctx && fadeSec > 0) {
    const g = slot.out.gain;
    g.cancelScheduledValues(now);
    g.setValueAtTime(g.value, now);
    g.linearRampToValueAtTime(0, now + fadeSec);
  }
  for (let i = 0; i < slot.count; i++) {
    const src = slot.sources[i];
    src.onended = onLoopSourceEnded;
    src.steelMenOut = slot.panner;
    try { src.stop(now + (ctx ? fadeSec : 0)); } catch { /* not started / already stopped */ }
    slot.sources[i] = null;
  }
  if (!ctx || fadeSec <= 0) { slot.out.disconnect(); slot.panner.disconnect(); }
  slot.count = 0;
  slot.out = null;
  slot.panner = null;
}

/** Ranks the loops by gain, keeps the AUDIO.maxLoops loudest audible, updates gains / pans of the playing ones */
function refresh() {
  const ctx = S.context();
  if (!ctx || S.muted()) {
    for (let i = 0; i < slots.length; i++) if (slots[i].playing) stopNodes(slots[i], ctx, AUDIO.loopFadeOutSec);
    return;
  }
  for (let i = 0; i < slots.length; i++) {
    const s = slots[i];
    s.wanted = false;
    if (s.id) s.score = S.gain(s.ev, s.position);
  }
  for (let k = 0; k < AUDIO.maxLoops; k++) {
    let best = null;
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      if (!s.id || s.wanted || s.score <= 0) continue;
      if (!best || s.score > best.score || (s.score === best.score && s.playing && !best.playing)) best = s;
    }
    if (!best) break;
    best.wanted = true;
  }
  const now = ctx.currentTime;
  for (let i = 0; i < slots.length; i++) {
    const s = slots[i];
    if (!s.id) continue;
    if (s.wanted && !s.playing) startNodes(s, ctx);
    else if (!s.wanted && s.playing) stopNodes(s, ctx, AUDIO.loopFadeOutSec);
    else if (s.playing && now >= s.fadeEnd) {
      s.out.gain.setTargetAtTime(s.score, now, AUDIO.loopGainSmoothSec);
      s.panner.pan.setTargetAtTime(S.pan(s.position), now, AUDIO.loopGainSmoothSec);
    }
  }
}

/**
 * Starts a looping sound event. @param {string} name event of data/sounds.json
 * @param {{position?: {x:number,y?:number,z:number}}} [opts] position kept by reference (null = everywhere at full gain)
 * @returns {number|null} handle for setLoopPosition / stopLoop; null = unknown event, no source, or AUDIO.maxLoopHandles reached
 */
export function startLoop(name, opts) {
  const ev = S.event(name);
  if (!ev || (!ev.files && !ev.patch)) return null;
  let slot = null;
  for (let i = 0; i < slots.length; i++) if (!slots[i].id) { slot = slots[i]; break; }
  if (!slot) return null;
  slot.id = ++nextId;
  slot.ev = ev;
  slot.position = opts?.position ?? null;
  byId.set(slot.id, slot);
  try { refresh(); } catch (err) { console.warn('[sound] loop failed', name, err); }
  return slot.id;
}

/** Moves a loop (the object is kept by reference); takes effect on the next updateLoops ranking */
export function setLoopPosition(handle, p) {
  const slot = byId.get(handle);
  if (slot) slot.position = p ?? null;
}

/** Stops a loop with a fade-out (unknown / already stopped handles are ignored) */
export function stopLoop(handle) {
  const slot = byId.get(handle);
  if (!slot) return;
  byId.delete(handle);
  try { stopNodes(slot, S.context(), AUDIO.loopFadeOutSec); } catch { /* never throws */ }
  slot.clear();
}

/** Call every rendered frame with the real frame time (s): re-ranks every AUDIO.loopUpdateSec */
export function updateLoops(dt) {
  if (!byId.size) return;
  timer -= dt;
  if (timer > 0) return;
  timer = AUDIO.loopUpdateSec;
  try { refresh(); } catch (err) { console.warn('[sound] loops update failed', err); }
}

/** Stops every loop at once and frees all handles (also from disposeAudio) */
export function stopAllLoops() {
  const ctx = S.context();
  for (let i = 0; i < slots.length; i++) {
    const s = slots[i];
    if (!s.id) continue;
    try { stopNodes(s, ctx, 0); } catch { /* never throws */ }
    s.clear();
  }
  byId.clear();
  timer = 0;
}

/** Debug: { handles, audible } */
export function loopStats() {
  let audible = 0;
  for (let i = 0; i < slots.length; i++) if (slots[i].playing) audible++;
  return { handles: byId.size, audible };
}

addDisposeHook(stopAllLoops);
