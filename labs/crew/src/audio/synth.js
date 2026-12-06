// STEEL MEN: Crew - procedural sound buffers (block C5): alarm / lock beeps, servo whine, laser hum. They are generated once
// into AudioBuffers (no oscillator per event) and then played like any other sample. Looping buffers are seamless by
// construction: every beep fades to zero before the end of the period, tones / whines use whole cycles per period.
//
// Description (data/sounds.json -> sounds.<id>.synth):
//   { kind: 'beeps', period, loop, beeps: [{ freq, dur, at?, amp?, harmonic? }] }   beeps inside one period (at = start, s)
//   { kind: 'tone',  period, loop, freq, tremoloHz?, tremoloDepth?, harmonic? }      steady tone (freq * period = whole cycles)
//   { kind: 'sweep', dur, from, to, amp?, harmonic? }                                one-shot frequency sweep
//   { kind: 'whine', period, loop, freqs: [Hz...], amps: [..], noise? }              servo / hum: whole-cycle sines + a little noise
// (`loop` is read by the player of the buffer, not here)
import { ARENA_AUDIO } from '../config.js';

const TWO_PI = Math.PI * 2;

/** Smooth edge of a beep: 0 -> 1 over `attack`, 1 -> 0 over `release` (both seconds, within a beep of `dur`) */
function envelope(t, dur, attack, release) {
  if (t < 0 || t > dur) return 0;
  const a = attack > 0 ? Math.min(1, t / attack) : 1;
  const r = release > 0 ? Math.min(1, (dur - t) / release) : 1;
  return a * r;
}

function makeBuffer(ctx, seconds) {
  const length = Math.max(1, Math.round(seconds * ctx.sampleRate));
  return { buffer: ctx.createBuffer(1, length, ctx.sampleRate), length };
}

/** Sine with an optional 3rd harmonic (a harder "buzzer" colour) */
const voice = (phase, harmonic) => Math.sin(phase) + harmonic * Math.sin(3 * phase);

function beeps(ctx, d) {
  const S = ARENA_AUDIO.synth;
  const { buffer, length } = makeBuffer(ctx, d.period);
  const data = buffer.getChannelData(0);
  const rate = ctx.sampleRate;
  for (const b of d.beeps) {
    const start = Math.round((b.at ?? 0) * rate);
    const n = Math.min(Math.round(b.dur * rate), length - start);
    const harmonic = b.harmonic ?? S.defaultHarmonic;
    const amp = (b.amp ?? 1) * S.peak / (1 + harmonic);
    for (let i = 0; i < n; i++) {
      const t = i / rate;
      data[start + i] += amp * voice(TWO_PI * b.freq * t, harmonic) * envelope(t, b.dur, S.attack, S.release);
    }
  }
  return buffer;
}

function tone(ctx, d) {
  const S = ARENA_AUDIO.synth;
  const { buffer, length } = makeBuffer(ctx, d.period);
  const data = buffer.getChannelData(0);
  const rate = ctx.sampleRate;
  const harmonic = d.harmonic ?? 0;
  const amp = S.peak / (1 + harmonic);
  const tremHz = d.tremoloHz ?? 0;
  const depth = d.tremoloDepth ?? 0;
  for (let i = 0; i < length; i++) {
    const t = i / rate;
    const trem = 1 - depth * 0.5 * (1 - Math.cos(TWO_PI * tremHz * t));   // whole tremolo cycles per period too
    data[i] = amp * trem * voice(TWO_PI * d.freq * t, harmonic);
  }
  return buffer;
}

function sweep(ctx, d) {
  const S = ARENA_AUDIO.synth;
  const { buffer, length } = makeBuffer(ctx, d.dur);
  const data = buffer.getChannelData(0);
  const rate = ctx.sampleRate;
  const harmonic = d.harmonic ?? S.defaultHarmonic;
  const amp = (d.amp ?? 1) * S.peak / (1 + harmonic);
  let phase = 0;
  for (let i = 0; i < length; i++) {
    const t = i / rate;
    const k = t / d.dur;
    phase += TWO_PI * (d.from + (d.to - d.from) * k) / rate;
    data[i] = amp * voice(phase, harmonic) * envelope(t, d.dur, S.attack, S.release * 4);
  }
  return buffer;
}

function whine(ctx, d) {
  const S = ARENA_AUDIO.synth;
  const { buffer, length } = makeBuffer(ctx, d.period);
  const data = buffer.getChannelData(0);
  const rate = ctx.sampleRate;
  const total = d.amps.reduce((s, a) => s + a, 0) + (d.noise ?? 0);
  // integer frequencies x integer-second period = whole cycles: the loop point is seamless
  let seed = 0x9e3779b9;   // own tiny generator: the same buffer on every start
  for (let i = 0; i < length; i++) {
    const t = i / rate;
    let v = 0;
    for (let k = 0; k < d.freqs.length; k++) v += d.amps[k] * Math.sin(TWO_PI * d.freqs[k] * t);
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    v += (d.noise ?? 0) * ((seed / 0xffffffff) * 2 - 1);
    data[i] = S.peak * v / total;
  }
  return buffer;   // the noise part has no phase: its wrap step is far below the level of the whine
}

const KINDS = { beeps, tone, sweep, whine };

/** Builds the AudioBuffer of a synth description; null for an unknown kind */
export function buildSynth(ctx, description) {
  const make = KINDS[description?.kind];
  return make ? make(ctx, description) : null;
}
