// STEEL MEN: Crew - arena sounds (block C5). Reads what the simulation did (sim.events of the last tick, the player's speed /
// heat / torso motion) and plays it with Web Audio. It never writes to the simulation and has no say in it.
//
//   const audio = new ArenaAudio({ settings });     // settings.audio = { master, effects, music, ui } (0..1)
//   audio.unlock();                                 // inside a user gesture (the Play click): the browser lets the sound start
//   ...each simulation tick, after sim.step():      audio.onTick(sim);
//   ...each frame, camera = the ears:               audio.setListener(x, y, z, yaw);   // yaw as the torso: 0 = -Z, + = left
//   audio.pause(); audio.resume();                  // arena pause (fades out, then suspends the context)
//   audio.playUi('click');                          // menu sounds (ids in data/sounds.json "ui")
//   audio.playBoot('boot.reactor');                 // cockpit start-up / power-down sounds (BOOT_SOUNDS, data/sounds.json "boot")
//   audio.setVolumes(settings.audio);               // live volume change
//   audio.dispose();
//
// What is played for which event is data/sounds.json (sounds, weapon -> sound, surface -> sound, C4 events by name).
// Sounds are decoded once and shared (module cache); one-shots go through a pool of pre-made node chains
// (gain -> low-pass -> panner -> bus), so a shot costs one BufferSource node and nothing else. Loops (servo, alarms, lock
// beeps, laser hum) are procedural seamless buffers with volume ramps. Without Web Audio the object is inert.
// Block C25 (Defense): portal, monster steps / growls / strikes / deaths, the wind-up warning, a strike blocked by the
// own shield (its own bright clang), spit / plasma shots, wave start / cleared, the boss, hits on the building and its
// fall, the own respawn. Sound definitions: DEFENSE_AUDIO.sounds (src/config/arena.js; data/sounds.json wins for an id it
// defines too); the voice pool, maxVoices per sound and DEFENSE_AUDIO.steps.maxPerTick cap how many play at once.
// Block C59 (announcer, src/audio/Announcer.js decides what / when): an alerts bus with its own volume (settings.audio.alerts)
// for earcons (sounds with "bus": "alerts") and voices; voices go through a radio chain (band-pass, soft clip, hiss, squelch
// clicks: ANNOUNCER.radio) and duck the effects bus while they play. Voice files are loaded lazily (loadVoice) and shared.
//   audio.voice                         // settings.audio.voice ('female' | 'male' | 'off')
//   audio.loadVoice(url) -> Promise     // decode once (module cache); audio.hasVoice(url) = decoded
//   audio.playAlert(soundId) -> s       // earcon on the alerts bus (0 = not played)
//   audio.playVoice(url, delay) -> s    // radio voice, returns delay + its length (0 = not decoded yet / audio locked)
//   audio.duckEffects(gain, untilTime)  // effects bus x gain until the context time
//   audio.alertsRunning / audio.alertTime
//   ArenaAudio.active                   // the newest live instance (the Settings screen plays the voice preview on it)
// Block C116 (Stable Audio monster / water / laser sounds in sounds/crew/sfx, tools/sfx/build-monster-sfx.ps1): monster
// voices by size class (data/sounds.json "monsterVoices": emerge, roar, growl, attack, hurt, death, land, splash, boss
// steps; rate = size, never a type name), variants picked at random ("random"), a shared voice cap per group ("groups":
// every monster voice, lower on weak graphics via effectCount, a boss wins, nearer wins), per-monster gaps (hurt, wind-up,
// idle growl). Water: a mech's step in the shallows = water.step, a jump / knock-down into them and a monster landing /
// dying there = water.splash. The beam loop is a file now (data/sounds.json "loops" picks the loop sound of a channel).
import { ARENA_AUDIO, AUDIO_DEFAULTS, AUDIO_ROOT_URL, DEFENSE_AUDIO, DEFENSE_VIEW, ANNOUNCER } from '../config.js';
import { EV, EV_FLAG, SURFACE } from '../sim/events.js';
import { RESULT } from '../sim/match.js';
import { WEAPON_KIND } from '../sim/world.js';
import { buildSynth } from './synth.js';
import { openPortalMask, newlyOpened } from '../view/portalState.js';
import { barrierIndexAt, insideWater } from '../sim/barriers.js';   // [C68] a shot ending on a light barrier; [C116] shallows (read only)
import { effectCount } from '../core/Graphics.js';   // [C116] weak graphics / phone: fewer monster voices at once
import { ACT_KIND, ACT_MOVE } from '../sim/activeAbilities.js';   // [C86]
import { PIN_RELEASE, HUNT_HOOK } from '../sim/monsters.js';   // [C109] no getting-up sound when the held mech died; [C116] hold bites
import { ACTIVE_SOUND } from '../config.js';   // [C86] active abilities: existing sounds

const BARRIER_SOUND = 'impact.energy';   // [C68] data/sounds.json id of a hit on a light barrier (the shield hit sound)
// [C108] raised shield: existing data/sounds.json ids (no own sound yet), gains, height of the sound at other mechs (m)
const SHIELD_SOUNDS = Object.freeze({ raise: 'servo.kick', lower: 'servo.kick', raiseGain: 0.8, lowerGain: 0.5, heightM: 3 });
// [C109] Monster Hunter knock-down: existing data/sounds.json ids (no own sound yet) - the crash of the mech going down
// (+ metal), the servos of it getting up; the bites are MONSTER_ATTACK (monster.strike), a melee throw-off MELEE_HIT
const PIN_SOUNDS = Object.freeze({ down: 'monster.land', downGain: 0.9, crunch: 'impact.metal', crunchGain: 1,
  up: 'servo.kick', upGain: 1, heightM: 1.5 });
// [C116] water (data/sounds.json ids): a mech's step in the shallows instead of "step", a jump / knock-down into them
const WATER_SOUNDS = Object.freeze({ step: 'water.step', splash: 'water.splash', heightM: 0 });   // heightM = the water surface

const bufferCache = new Map();   // url -> Promise<AudioBuffer | null> (decoded once, shared by every ArenaAudio)
const voiceBuffers = new Map();  // [C59] url -> decoded voice AudioBuffer (filled when its loadBuffer job resolves)
const voiceFailed = new Set();   // [C59] voice urls that failed to load / decode (never requested again until releaseCache)
const NEVER = -1e9;
const MS_PER_SECOND = 1000;
let activeAudio = null;          // [C59] ArenaAudio.active

/** [C59] Soft-clip curve of the radio voice (WaveShaper), made once per instance */
function radioCurve(drive, samples) {
  const curve = new Float32Array(samples);
  const norm = Math.tanh(drive) || 1;
  for (let i = 0; i < samples; i++) {
    const x = (i / (samples - 1)) * 2 - 1;
    curve[i] = drive > 0 ? Math.tanh(drive * x) / norm : x;
  }
  return curve;
}

/** [C59] White noise (hiss loop) or a decaying burst (squelch click); `rand` = 0..1 generator (view layer, not the simulation) */
function noiseBuffer(ctx, seconds, decay, rand) {
  const length = Math.max(1, Math.round(seconds * ctx.sampleRate));
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) data[i] = (rand() * 2 - 1) * (decay ? (1 - i / length) ** 2 : 1);
  return buffer;
}

function setPosition(panner, x, y, z) {
  if (panner.positionX) { panner.positionX.value = x; panner.positionY.value = y; panner.positionZ.value = z; }
  else panner.setPosition(x, y, z);
}

function loadBuffer(ctx, url) {
  let job = bufferCache.get(url);
  if (!job) {
    job = fetch(url)
      .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.arrayBuffer(); })
      .then((data) => ctx.decodeAudioData(data))
      .catch((err) => { console.warn(`[audio] ${url}:`, err); bufferCache.delete(url); return null; });
    bufferCache.set(url, job);
  }
  return job;
}

/** One pre-made node chain of the one-shot pool */
class Voice {
  constructor(ctx, bus) {
    this.gain = ctx.createGain();
    this.filter = ctx.createBiquadFilter();
    this.filter.type = 'lowpass';
    this.filter.Q.value = ARENA_AUDIO.filterQ;
    this.panner = ctx.createPanner();
    this.panner.panningModel = ARENA_AUDIO.panner.model;
    this.panner.distanceModel = ARENA_AUDIO.panner.distanceModel;
    this.panner.refDistance = ARENA_AUDIO.panner.refDistance;
    this.panner.rolloffFactor = ARENA_AUDIO.panner.rolloff;
    this.panner.maxDistance = ARENA_AUDIO.panner.maxDistance;
    this.gain.connect(this.filter);
    this.filter.connect(this.panner);
    this.panner.connect(bus);
    this.source = null;
    this.sound = null;
    this.busy = false;
    this.end = 0;          // context time the sound ends
    this.score = 0;        // importance: priority and nearness (a lower score is taken over first)
    this.onEnded = () => {   // made once, shared by every source this voice ever plays
      this.busy = false;
      if (this.sound) { this.sound.active--; if (this.sound.group) this.sound.group.active--; }   // [C116] group
      this.sound = null;
      if (this.source) { this.source.disconnect(); this.source = null; }
    };
  }
}

/** A looping procedural sound with a volume ramp; the source runs only while it is (or just was) audible */
class LoopChannel {
  constructor(ctx, bus, buffer, baseGain) {
    this.ctx = ctx;
    this.buffer = buffer;
    this.baseGain = baseGain;
    this.gain = ctx.createGain();
    this.gain.gain.value = 0;
    this.gain.connect(bus);
    this.source = null;
    this.level = 0;        // requested level (0 = silent)
    this.rate = 1;
    this.stopAt = 0;       // the silent source is stopped after this context time
  }

  /** level 0..1 (x the sound's gain), rate = playback rate (loops with a pitch, e.g. servo) */
  set(level, rate = 1) {
    const now = this.ctx.currentTime;
    if (level > 0 && !this.source) {
      this.source = this.ctx.createBufferSource();
      this.source.buffer = this.buffer;
      this.source.loop = true;
      this.source.connect(this.gain);
      this.source.start(now);
      this.rate = 1;
    }
    if (this.source && rate !== this.rate) {
      this.source.playbackRate.setTargetAtTime(rate, now, ARENA_AUDIO.rampTau);
      this.rate = rate;
    }
    if (level !== this.level) {
      this.gain.gain.setTargetAtTime(level * this.baseGain, now, ARENA_AUDIO.rampTau);
      if (level === 0) this.stopAt = now + ARENA_AUDIO.rampTau * 8;
      this.level = level;
    }
  }

  /** Stops a source that has been silent for a while (called every tick) */
  idle(now) {
    if (this.level === 0 && this.source && now >= this.stopAt) {
      this.source.stop();
      this.source.disconnect();
      this.source = null;
    }
  }

  dispose() {
    if (this.source) { try { this.source.stop(); } catch { /* not started */ } this.source.disconnect(); this.source = null; }
    this.gain.disconnect();
  }
}

export class ArenaAudio {
  #ctx = null;
  #master = null;
  #buses = null;                 // { effects, ui, music, alerts } gain nodes
  #duck = null;                  // [C59] gain between the effects bus and the master (announcer ducking)
  #radio = null;                 // [C59] radio chain of the voices { input, noiseBuffer, clickBuffer, clickIn, nodes[] }
  #radioSources = [null, null, null, null];   // [C59] sources of the last voice (click, voice, hiss, click) - reset() stops them
  #pools = { effects: [], ui: [], alerts: [] };
  #sounds = new Map();           // id -> sound
  #loops = {};                   // name -> LoopChannel (after load)
  #def = null;
  #surface = [];                 // SURFACE value -> sound
  #named = [];                   // event type -> { sound, lock, owner, ownOnly } for the C4 events that exist
  #weaponCache = new Map();      // weapon id / type -> sound
  #laserTypes = new Set();
  #ready = null;
  #isReady = false;
  #paused = false;
  #suspendTimer = 0;
  #disposed = false;
  #lx = 0; #ly = 0; #lz = 0; #yaw = NaN;
  #stepTimer = new Float32Array(0);
  #stepSide = new Uint8Array(0);
  #stepless = null;   // [C84] (mechIndex) => true: no step sounds (hover legs); setSteplessCheck
  #shieldWas = new Float32Array(0);   // [C108] mech.shieldRaise last tick (edge 0 -> up / down -> 0 plays the servo)
  #kickArmed = true;
  #lastOwnHitWarn = NEVER;
  #lock = 0;
  #volumes = { ...AUDIO_DEFAULTS };
  #monsterStep = new Float32Array(0);   // [C25] s to the next step per monster pool slot
  #monsterStepId = new Int32Array(0);   // monster id the slot's timer belongs to
  #monsterLastX = new Float32Array(0);  // position at the last call: the walk is measured from it (a network client's
  #monsterLastZ = new Float32Array(0);  // mirror keeps prevX = x, so prevX cannot be used)
  #monsterTick = -1;                    // sim.tick of the last call
  #portalMask = -1;                     // [C25] open portals last seen (-1 = not read yet: no sound for the first ones)
  #slamSlot = -1;                       // [C25] last area strike (one slam sound per strike, not per body hit)
  #slamTick = -1;
  // [C116] monster voices (data/sounds.json "monsterVoices"): size classes, groups with a voice cap, per-monster timers
  #groups = new Map();                  // group name -> { max, min, active } (data/sounds.json "groups")
  #mv = null;                           // resolved monsterVoices { sizes: [{ maxHeight, kinds: { kind: { sound, rate } } }], ... }
  #mvId = new Int32Array(0);            // monster id the slot's voice timers belong to (-1 = none)
  #mvHurtAt = new Float64Array(0);      // context time of the slot's last hurt sound
  #mvWindupAt = new Float64Array(0);    // ... of its last wind-up roar / growl
  #mvGrowlAt = new Float64Array(0);     // context time of its next idle growl (near the listener)
  #mvHoldAt = new Float64Array(0);      // ... of its last chewing growl over a knocked-down mech (C109 hold)

  /** @param {{ settings?: { audio?: object } }} [options] */
  constructor({ settings } = {}) {
    const AudioContextClass = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AudioContextClass) return;
    try {
      this.#ctx = new AudioContextClass({ latencyHint: 'interactive' });
    } catch (err) {
      console.warn('[audio] no audio context:', err);
      return;
    }
    const ctx = this.#ctx;
    this.#master = ctx.createGain();
    this.#master.connect(ctx.destination);
    this.#buses = { effects: ctx.createGain(), ui: ctx.createGain(), music: ctx.createGain(), alerts: ctx.createGain() };
    this.#duck = ctx.createGain();   // [C59] effects -> duck -> master; the other buses go straight to the master
    this.#duck.connect(this.#master);
    for (const [name, bus] of Object.entries(this.#buses)) bus.connect(name === 'effects' ? this.#duck : this.#master);
    Object.assign(this.#volumes, settings?.audio);
    this.setVolumes(this.#volumes, true);
    this.#pools.effects = this.#makePool(ARENA_AUDIO.maxVoices, this.#buses.effects);
    this.#pools.ui = this.#makePool(ARENA_AUDIO.uiVoices, this.#buses.ui);
    this.#pools.alerts = this.#makePool(ANNOUNCER.alertVoices, this.#buses.alerts);   // [C59] earcons
    this.#radio = this.#makeRadio();   // [C59]
    activeAudio = this;
    this.#ready = this.#load();
  }

  // ---- public ------------------------------------------------------------------------------------------------------

  /** Resolves when data/sounds.json and every sound are loaded (the game need not wait for it: sounds play once they are) */
  get ready() { return this.#ready ?? Promise.resolve(); }
  get isReady() { return this.#isReady; }
  /** The music bus (nothing plays on it yet): connect music sources here, the volume is settings.audio.music */
  get musicBus() { return this.#buses?.music ?? null; }

  /** Call inside a user gesture (a click): browsers start audio only then */
  unlock() {
    if (!this.#ctx || this.#disposed || this.#paused) return;
    if (this.#ctx.state === 'suspended') this.#ctx.resume().catch(() => {});
  }

  /** Volumes 0..1: { master, effects, music, ui } (settings.audio) */
  setVolumes(audio, instant = false) {
    if (!this.#ctx) return;
    Object.assign(this.#volumes, audio);
    const now = this.#ctx.currentTime;
    const tau = instant ? 0.001 : ARENA_AUDIO.masterRampSeconds;
    this.#master.gain.setTargetAtTime(this.#volumes.master, now, tau);
    this.#buses.effects.gain.setTargetAtTime(this.#volumes.effects, now, tau);
    this.#buses.ui.gain.setTargetAtTime(this.#volumes.ui, now, tau);
    this.#buses.music.gain.setTargetAtTime(this.#volumes.music, now, tau);
    this.#buses.alerts.gain.setTargetAtTime(this.#volumes.alerts ?? AUDIO_DEFAULTS.alerts, now, tau);   // [C59]
  }

  // ---- [C59] announcer ---------------------------------------------------------------------------------------------

  /** The newest live instance (null after it was disposed): the Settings screen plays the voice preview on it */
  static get active() { return activeAudio; }

  /** settings.audio.voice: 'female' | 'male' | 'off' */
  get voice() { return this.#volumes.voice ?? AUDIO_DEFAULTS.voice; }
  /** Context time (s) of the announcer's schedule */
  get alertTime() { return this.#ctx ? this.#ctx.currentTime : 0; }
  /** Sounds can start now (unlocked, not paused / disposed) */
  get alertsRunning() { return !!this.#ctx && !this.#paused && !this.#disposed && this.#ctx.state === 'running'; }

  /** Decodes a voice file once (shared by every instance); resolves to the buffer or null. Never rejects. */
  loadVoice(url) {
    if (!this.#ctx || this.#disposed) return Promise.resolve(null);
    if (voiceBuffers.has(url)) return Promise.resolve(voiceBuffers.get(url));
    if (voiceFailed.has(url)) return Promise.resolve(null);   // missing / broken file: not fetched again every announcement
    return loadBuffer(this.#ctx, url).then((b) => {
      if (b) voiceBuffers.set(url, b); else voiceFailed.add(url);
      return b;
    });
  }

  /** The voice file is decoded (playVoice will play it) */
  hasVoice(url) { return voiceBuffers.has(url); }

  /** An earcon (data/sounds.json sound id, normally "bus": "alerts") at the listener; returns its length in s (0 = not played) */
  playAlert(id) {
    if (!this.#isReady || !this.alertsRunning) return 0;
    const sound = this.#sounds.get(id);
    if (!sound) return 0;
    const buffer = sound.buffers[sound.next];   // the buffer #play takes
    const before = sound.lastPlay[0];
    this.#play(sound, 0, 0, 0, 1, 1, 0, true);
    return sound.lastPlay[0] !== before ? buffer.duration / sound.rate : 0;   // lastPlay moves only when it started
  }

  /**
   * A radio voice after `delay` s: opening click, the voice through the band-pass / soft clip with hiss under it, closing
   * click. Returns delay + the whole length in s; 0 when the file is not decoded yet (its loading starts) or audio is locked.
   */
  playVoice(url, delay = 0) {
    if (!this.alertsRunning) return 0;
    const buffer = voiceBuffers.get(url);
    if (!buffer) { this.loadVoice(url); return 0; }
    return this.#voiceOut(buffer, delay);
  }

  /**
   * Settings screen: a voice sample (url) or, with url '', the info earcon - also over the paused arena: the context wakes
   * for the sample (effects ducked to silence so paused loops stay mute) and sleeps again unless the game resumed meanwhile.
   * Call inside a user gesture. Loads the file first when needed.
   */
  previewVoice(url) {
    if (!this.#ctx || this.#disposed) return;
    const job = url ? this.loadVoice(url) : Promise.resolve(null);
    if (this.#ctx.state === 'suspended') this.#ctx.resume().catch(() => {});   // inside the gesture
    job.then((buffer) => {
      if (this.#disposed || (url && !buffer)) return;
      const ctx = this.#ctx;
      const go = () => {
        if (this.#disposed) return;
        const paused = this.#paused;
        if (paused) {
          clearTimeout(this.#suspendTimer);
          // effects to silence at once FIRST (paused loops / alarms must not leak while the master rises); they come back
          // in resume() - the duck stays at 0 while the arena sleeps
          this.#duck.gain.cancelScheduledValues(ctx.currentTime);
          this.#duck.gain.setValueAtTime(0, ctx.currentTime);
          this.#master.gain.cancelScheduledValues(ctx.currentTime);
          this.#master.gain.setTargetAtTime(this.#volumes.master, ctx.currentTime, ARENA_AUDIO.pauseFadeSeconds / 4);
        }
        let total = 0;
        if (buffer) total = this.#voiceOut(buffer, 0);
        else if (this.#isReady) {
          const sound = this.#sounds.get(ANNOUNCER.previewEarcon);
          if (sound) { total = sound.buffers[0].duration; this.#play(sound, 0, 0, 0, 1, 1, 0, true); }
        }
        if (!paused) return;
        this.#suspendTimer = setTimeout(() => {         // back to sleep, unless the game resumed meanwhile
          if (!this.#paused || this.#disposed) return;
          this.#master.gain.setTargetAtTime(0, ctx.currentTime, ARENA_AUDIO.pauseFadeSeconds / 4);
          this.#suspendTimer = setTimeout(() => { if (this.#paused && !this.#disposed) ctx.suspend().catch(() => {}); }, ARENA_AUDIO.pauseFadeSeconds * MS_PER_SECOND);
        }, (total + ANNOUNCER.previewTailSec) * MS_PER_SECOND);
      };
      if (ctx.state === 'running') go(); else ctx.resume().then(go, () => {});
    });
  }

  /** The radio voice itself (no checks): clicks, band-passed voice, hiss; returns delay + its length in s */
  #voiceOut(buffer, delay) {
    const R = ANNOUNCER.radio;
    const ctx = this.#ctx;
    const r = this.#radio;
    const t0 = ctx.currentTime + Math.max(0, delay);
    const tVoice = t0 + R.leadSec;
    const tEnd = tVoice + buffer.duration;
    const src = this.#radioSources;   // kept so reset() can cut a scheduled voice (one voice at a time: the announcer queues)
    src[0] = this.#startSource(r.clickBuffer, r.clickIn, t0, false);
    src[1] = this.#startSource(buffer, r.input, tVoice, false);
    src[2] = this.#startSource(r.noiseBuffer, r.noiseIn, t0, true);   // hiss under the voice
    src[2].stop(tEnd + R.tailSec);
    src[3] = this.#startSource(r.clickBuffer, r.clickIn, tEnd + R.tailSec, false);
    return Math.max(0, delay) + R.leadSec + buffer.duration + R.tailSec + R.click.seconds;
  }

  /** Effects bus x gain now, back to full at the context time `until` (announcer ducking) */
  duckEffects(gain, until) {
    if (!this.#ctx || this.#disposed) return;
    const A = ANNOUNCER;
    const now = this.#ctx.currentTime;
    const g = this.#duck.gain;
    g.cancelScheduledValues(now);
    g.setTargetAtTime(gain, now, A.duckAttackSec / 3);
    g.setTargetAtTime(1, Math.max(now, until), A.duckReleaseSec / 3);
  }

  /** One-shot source of the radio chain (the only allocation of a voice; announcements are rare) */
  #startSource(buffer, target, at, loop) {
    const s = this.#ctx.createBufferSource();
    s.buffer = buffer;
    s.loop = loop;
    s.connect(target);
    s.onended = () => s.disconnect();
    s.start(at);
    return s;
  }

  /** Radio chain: (voice + hiss) -> high-pass -> low-pass -> soft clip -> gain -> alerts bus; clicks -> band-pass -> gain -> alerts bus */
  #makeRadio() {
    const ctx = this.#ctx;
    const R = ANNOUNCER.radio;
    let seed = 0x2545f491;   // a tiny LCG for the noise buffers (made once; Math.random would do too, this keeps them equal)
    const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = R.highpassHz; hp.Q.value = R.q;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = R.lowpassHz; lp.Q.value = R.q;
    const shaper = ctx.createWaveShaper(); shaper.curve = radioCurve(R.drive, R.shaperSamples);
    const out = ctx.createGain(); out.gain.value = ANNOUNCER.voiceGain;
    const noiseIn = ctx.createGain(); noiseIn.gain.value = R.noiseGain;
    const clickIn = ctx.createBiquadFilter(); clickIn.type = 'bandpass'; clickIn.frequency.value = R.click.freq; clickIn.Q.value = R.click.q;
    const clickOut = ctx.createGain(); clickOut.gain.value = R.click.gain;
    hp.connect(lp); lp.connect(shaper); shaper.connect(out); out.connect(this.#buses.alerts);
    noiseIn.connect(hp);
    clickIn.connect(clickOut); clickOut.connect(this.#buses.alerts);
    return {
      input: hp, noiseIn, clickIn,
      noiseBuffer: noiseBuffer(ctx, R.noiseSeconds, false, rand),
      clickBuffer: noiseBuffer(ctx, R.click.seconds, true, rand),
      nodes: [hp, lp, shaper, out, noiseIn, clickIn, clickOut],
    };
  }

  /** The ears: position of the cockpit camera and its yaw (as the torso: 0 = -Z, positive = left). Every frame is fine. */
  setListener(x, y, z, yaw) {
    if (!this.#ctx) return;
    const l = this.#ctx.listener;
    this.#lx = x; this.#ly = y; this.#lz = z;
    if (l.positionX) { l.positionX.value = x; l.positionY.value = y; l.positionZ.value = z; }
    else l.setPosition(x, y, z);
    if (yaw !== this.#yaw) {
      this.#yaw = yaw;
      const fx = -Math.sin(yaw);
      const fz = -Math.cos(yaw);
      if (l.forwardX) {
        l.forwardX.value = fx; l.forwardY.value = 0; l.forwardZ.value = fz;
        l.upX.value = 0; l.upY.value = 1; l.upZ.value = 0;
      } else l.setOrientation(fx, 0, fz, 0, 1, 0);
    }
  }

  /** Sounds of one simulation tick: call right after sim.step() (the event buffer holds that tick only) */
  onTick(sim) {
    if (!this.#isReady || this.#paused || this.#disposed) return;
    const ev = sim.events;
    if (sim.monsters && this.#mvId.length < sim.monsters.list.length) this.#growMonsterVoices(sim.monsters.list.length);   // [C116]
    for (let i = 0; i < ev.count; i++) this.#onEvent(ev.list[i], sim);
    this.#updatePlayer(sim);
    this.#updateSteps(sim);
    this.#updateShields(sim);   // [C108]
    if (sim.monsters) this.#updateMonsterSteps(sim);   // [C25]
    const portals = sim.world?.defense?.portals;
    if (portals) {   // [C25] a portal opened (change of the open portals): one call heard everywhere
      const mask = openPortalMask(sim, portals.length);
      if (this.#portalMask >= 0 && newlyOpened(this.#portalMask, mask) >= 0) this.#playId('portal.open', 0, 0, 0, 1, 0, true);
      this.#portalMask = mask;
    }
    // [C76] own building / repair work: the sound's minIntervalMs makes the beat (WORK.NONE = 0)
    const p = sim.player;
    if (p && p.alive && p.work > 0) this.#playId(DEFENSE_AUDIO.build.work, 0, 0, 0, 1, 0, true);
    const now = this.#ctx.currentTime;
    for (const name in this.#loops) this.#loops[name].idle(now);
  }

  /** A menu / interface sound by id ('click', 'hover', 'open', 'error', 'select', 'confirm') */
  /** [C76] A sound by its id in data/sounds.json "sounds", played at the listener (build bar / refusal) */
  playOwn(id) {
    if (!this.#isReady || this.#disposed || !id) return;
    this.#playId(id, 0, 0, 0, 1, 0, true);
  }

  playUi(id) {
    if (!this.#isReady || this.#disposed) return;
    const sound = this.#sounds.get(this.#def.ui?.[id]);
    if (sound) this.#play(sound, 0, 0, 0, 1, 1, 0, true);
  }

  /** [C9/C11] A sound of the cockpit systems start-up / power-down by its BOOT_SOUNDS id ('boot.reactor', ... see data/sounds.json "boot");
   *  played at the listener on the effects bus, so master and effects volume rule it. Unknown id / sound not loaded = silent. */
  playBoot(id) {
    if (!this.#isReady || this.#disposed) return;
    const sound = this.#sounds.get(this.#def.boot?.[id]);
    if (sound) this.#play(sound, 0, 0, 0, 1, 1, 0, true);
  }

  /** Silences the loops and forgets the match state (between rounds / arenas when the object is reused) */
  reset() {
    if (this.#ctx && !this.#disposed) this.#stopVoice();   // [C59] a scheduled / playing voice (e.g. Victory) must not play on in the menu
    if (!this.#isReady) return;
    for (const name in this.#loops) this.#loops[name].set(0);
    this.#lock = 0;
    this.#kickArmed = true;
    this.#stepTimer.fill(0);
    this.#monsterStepId.fill(0);    // [C25]
    this.#mvId.fill(-1);            // [C116] voice timers start over with the next monsters
    this.#monsterTick = -1;
    this.#portalMask = -1;
    this.#shieldWas.fill(0);   // [C108]
    this.#slamSlot = -1;
    this.#lastOwnHitWarn = NEVER;   // the first hit warning of a new round is never muted by the previous one
    const now = this.#ctx.currentTime;   // [C59] no ducking left over from the last round's announcement
    this.#duck.gain.cancelScheduledValues(now);
    this.#duck.gain.setTargetAtTime(1, now, ARENA_AUDIO.rampTau);
  }

  /** [C59] Stops the radio voice that is playing or scheduled */
  #stopVoice() {
    const src = this.#radioSources;
    for (let i = 0; i < src.length; i++) {
      const s = src[i];
      if (!s) continue;
      s.onended = null;
      try { s.stop(); } catch { /* already stopped */ }
      s.disconnect();
      src[i] = null;
    }
  }

  /** Arena pause: fades out, then suspends the context (everything freezes without a click) */
  pause() {
    if (!this.#ctx || this.#paused || this.#disposed) return;
    this.#paused = true;
    const fade = ARENA_AUDIO.pauseFadeSeconds;
    this.#master.gain.cancelScheduledValues(this.#ctx.currentTime);
    this.#master.gain.setTargetAtTime(0, this.#ctx.currentTime, fade / 4);
    clearTimeout(this.#suspendTimer);
    this.#suspendTimer = setTimeout(() => { if (this.#paused && !this.#disposed) this.#ctx.suspend().catch(() => {}); }, fade * 1000);
  }

  resume() {
    if (!this.#ctx || !this.#paused || this.#disposed) return;
    this.#paused = false;
    clearTimeout(this.#suspendTimer);
    const apply = () => {
      const now = this.#ctx.currentTime;
      this.#master.gain.cancelScheduledValues(now);
      this.#master.gain.setTargetAtTime(this.#volumes.master, now, ARENA_AUDIO.pauseFadeSeconds / 4);
      this.#duck.gain.cancelScheduledValues(now);   // [C59] a voice preview in the pause left the effects at 0
      this.#duck.gain.setValueAtTime(1, now);
    };
    if (this.#ctx.state === 'suspended') this.#ctx.resume().then(apply, apply);
    else apply();
  }

  dispose() {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#stepless = null;   // [C84] the closure holds the view
    clearTimeout(this.#suspendTimer);
    for (const name in this.#loops) this.#loops[name].dispose();
    this.#loops = {};
    if (activeAudio === this) activeAudio = null;   // [C59]
    this.#stopVoice();
    if (this.#radio) for (const n of this.#radio.nodes) n.disconnect();
    this.#radio = null;
    this.#duck?.disconnect();
    for (const pool of [this.#pools.effects, this.#pools.ui, this.#pools.alerts]) {
      for (const v of pool) {
        if (v.source) { v.source.onended = null; try { v.source.stop(); } catch { /* not started */ } v.source.disconnect(); }
        v.gain.disconnect(); v.filter.disconnect(); v.panner.disconnect();
      }
      pool.length = 0;
    }
    if (this.#buses) for (const bus of Object.values(this.#buses)) bus.disconnect();
    this.#master?.disconnect();
    this.#sounds.clear();
    this.#groups.clear();   // [C116]
    this.#mv = null;
    this.#ctx?.close().catch(() => {});
    this.#isReady = false;
  }

  /** Frees the decoded sounds shared by all instances (the next ArenaAudio decodes them again) */
  static releaseCache() { bufferCache.clear(); voiceBuffers.clear(); voiceFailed.clear(); }

  // ---- loading -----------------------------------------------------------------------------------------------------

  #makePool(count, bus) {
    const pool = [];
    for (let i = 0; i < count; i++) pool.push(new Voice(this.#ctx, bus));
    return pool;
  }

  async #load() {
    try {
      const response = await fetch(new URL(ARENA_AUDIO.soundsPath, AUDIO_ROOT_URL));
      if (!response.ok) throw new Error(`${ARENA_AUDIO.soundsPath}: HTTP ${response.status}`);
      const def = await response.json();
      if (this.#disposed) return;
      this.#def = def;
      const root = new URL(def.root, AUDIO_ROOT_URL);
      // [C116] voice groups (a cap shared by many sounds, e.g. every monster voice), before the sounds refer to them
      for (const [name, g] of Object.entries(def.groups ?? {})) {
        if (name === 'comment') continue;
        this.#groups.set(name, { max: g.maxVoices ?? ARENA_AUDIO.maxVoices, min: g.minVoices ?? 1, active: 0 });
      }
      const jobs = [];
      for (const [id, d] of Object.entries(def.sounds)) jobs.push(this.#makeSound(id, d, root));
      // [C25] Defense sounds the file does not define (same format, same root)
      for (const [id, d] of Object.entries(DEFENSE_AUDIO.sounds)) if (!(id in def.sounds)) jobs.push(this.#makeSound(id, d, root));
      await Promise.all(jobs);
      if (this.#disposed) return;
      this.#resolveTables(def);
      this.#isReady = true;
    } catch (err) {
      console.warn('[audio] arena sounds not available:', err);
    }
  }

  async #makeSound(id, d, root) {
    const sound = {
      id,
      buffers: [],
      gain: d.gain ?? 1,
      rate: d.rate ?? 1,
      pitchVar: Math.min(ARENA_AUDIO.pitchVarMax, d.pitchVar ?? 0),
      minInterval: (d.minIntervalMs ?? 0) / 1000,
      maxVoices: d.maxVoices ?? 4,
      priority: d.priority ?? 1,
      range: d.range ?? ARENA_AUDIO.defaultRange,
      // 2026-12-14: own distance of full volume (m) of the inverse distance model; a huge monster carries farther
      refDistance: d.refDistance ?? ARENA_AUDIO.panner.refDistance,
      lowpass: d.lowpass ?? 0,
      own: !!d.own,
      bus: d.bus === 'ui' || d.bus === 'alerts' ? d.bus : 'effects',   // [C59] alerts = announcer earcons
      loop: !!(d.synth?.loop || d.loop),   // [C116] loop = a file loop (laser beam) as well as a synth one
      random: !!d.random,                  // [C116] variants picked at random (never the same twice in a row), else in turn
      group: d.group ? this.#groups.get(d.group) ?? null : null,   // [C116] shared voice cap (data/sounds.json "groups")
      active: 0,
      next: 0,
      lastPlay: new Float64Array(ARENA_AUDIO.slots).fill(NEVER),
    };
    if (d.synth) {
      const buffer = buildSynth(this.#ctx, d.synth);
      if (buffer) sound.buffers.push(buffer);
    } else {
      const base = d.root ? new URL(d.root, AUDIO_ROOT_URL) : root;   // [C116] own folder (sounds/crew/sfx/...) instead of "root"
      const list = await Promise.all((d.files ?? []).map((f) => loadBuffer(this.#ctx, new URL(f, base).href)));
      for (const b of list) if (b) sound.buffers.push(b);
    }
    if (this.#disposed) return;
    if (!sound.buffers.length) { console.warn(`[audio] sound "${id}" has no buffer`); return; }
    if (sound.random) sound.next = Math.floor(Math.random() * sound.buffers.length);
    this.#sounds.set(id, sound);
  }

  #resolveTables(def) {
    const bus = this.#buses.effects;
    for (const [name, key] of Object.entries({
      servo: 'loop.servo', alarmOverheat: 'loop.alarm.overheat', alarmHeat: 'loop.alarm.heat',
      lockSearch: 'loop.lock.search', lockOn: 'loop.lock.on', laser: 'loop.laser',
    })) {
      const s = this.#sounds.get(def.loops?.[name] ?? key);   // [C116] data/sounds.json "loops" may point a loop elsewhere
      if (s) this.#loops[name] = new LoopChannel(this.#ctx, bus, s.buffers[0], s.gain);
    }
    for (const [name, id] of Object.entries(def.surfaces ?? {})) {
      if (name in SURFACE && this.#sounds.has(id)) this.#surface[SURFACE[name]] = this.#sounds.get(id);
    }
    for (const [name, n] of Object.entries(def.namedEvents ?? {})) {
      const type = EV[name];
      if (typeof type !== 'number') continue;   // the event does not exist (yet)
      this.#named[type] = { sound: n.play ? this.#sounds.get(n.play) ?? null : null, lock: n.lock, owner: n.owner ?? '', ownOnly: !!n.ownOnly };
    }
    for (const t of def.weaponSounds?.laserTypes ?? []) this.#laserTypes.add(t);
    this.#mv = this.#resolveMonsterVoices(def.monsterVoices);   // [C116]
  }

  /**
   * [C116] data/sounds.json "monsterVoices" -> { sizes: [{ id, maxHeight, kinds: { <kind>: { sound, rate } } }], heavyMin,
   * bossMin, roarFrom, splashFrom, tierRateExp, hurtMs, windupMs, growl, bossBonus }. A kind of a size = its "sets" entry
   * (sound id or { sound, rate }), else the shared "sets" id at the size's rate. A missing sound = that kind is silent.
   */
  #resolveMonsterVoices(d) {
    if (!d || !Array.isArray(d.sizes) || !d.sizes.length) return null;
    const indexOf = (id, fallback) => { const i = d.sizes.findIndex((s) => s.id === id); return i >= 0 ? i : fallback; };
    const last = d.sizes.length - 1;
    const sizes = d.sizes.map((s) => {
      const kinds = {};
      const rate = s.rate ?? 1;
      for (const [kind, id] of Object.entries(d.sets ?? {})) kinds[kind] = { sound: this.#sounds.get(id) ?? null, rate };
      for (const [kind, o] of Object.entries(s.sets ?? {})) {
        const own = typeof o === 'string' ? { sound: o } : o;
        kinds[kind] = own?.sound ? { sound: this.#sounds.get(own.sound) ?? null, rate: own.rate ?? rate } : { sound: null, rate };
      }
      return { id: s.id, maxHeight: Number.isFinite(s.maxHeight) ? s.maxHeight : Infinity, kinds,
        gain: s.gain ?? 1, refScale: s.refScale ?? 1 };   // 2026-12-14: a bigger class is louder and carries farther
    });
    return {
      sizes,
      heavyMin: indexOf(d.heavyMinSize, 0), bossMin: indexOf(d.bossMinSize, last),
      roarFrom: indexOf(d.roarFromSize, last), splashFrom: indexOf(d.splashFromSize, 0),
      tierRateExp: d.tierSizeRateExp ?? 0,
      hurtMs: d.perMonsterMs?.hurt ?? 0, windupMs: d.perMonsterMs?.windup ?? 0, holdMs: d.perMonsterMs?.hold ?? 0,
      growl: { nearM: d.growl?.nearM ?? 0, minS: d.growl?.minS ?? 1, maxS: d.growl?.maxS ?? 1 },
      bossBonus: d.bossBonus ?? 0,
      feetY: d.feetHeightM ?? 0, splashY: d.splashHeightM ?? 0,   // QA C116: heights of steps / landings and splashes
    };
  }

  // ---- one-shots ---------------------------------------------------------------------------------------------------

  /**
   * Plays a sound at a point (or at the listener when `own`). Drops it when it is rate-limited, too far, or less important
   * than everything that is playing while the pool is full.
   */
  #play(sound, x, y, z, gainMul, rateMul, slot, own, bonus = 0, refMul = 1) {
    const ctx = this.#ctx;
    if (ctx.state !== 'running') return false;   // locked / suspended: a sound scheduled now would burst out later
    const now = ctx.currentTime;
    if (now - sound.lastPlay[slot] < sound.minInterval) return false;
    let dist = 0;
    if (own) { x = this.#lx; y = this.#ly; z = this.#lz; } else {
      const dx = x - this.#lx; const dy = y - this.#ly; const dz = z - this.#lz;
      dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (dist > sound.range) return false;
    }
    // bonus [C116]: a boss's voice wins over the other monsters'; nearer wins over farther
    const score = sound.priority * 1000 + bonus + (own ? 500 : -dist);
    const pool = this.#pools[sound.bus];
    const group = sound.group;
    let voice = null;
    let stolen = false;
    if (sound.active >= sound.maxVoices) {
      voice = this.#weakest(pool, sound, null);    // the same sound at its limit: replace its weakest voice
      if (!voice || voice.score >= score) return false;
      stolen = true;
    } else if (group && group.active >= effectCount(group.max, group.min)) {   // [C116] the group's cap (lower on weak graphics)
      voice = this.#weakest(pool, null, group);
      if (!voice || voice.score >= score) return false;
      stolen = true;
    } else {
      for (let i = 0; i < pool.length; i++) if (!pool[i].busy) { voice = pool[i]; break; }
      if (!voice) {
        voice = this.#weakest(pool, null, null);
        if (!voice || voice.score >= score) return false;
        stolen = true;
      }
    }
    if (stolen) this.#fadeOut(voice, now);
    const startAt = stolen ? now + ARENA_AUDIO.stealFadeSeconds : now;

    const buffer = sound.buffers[sound.next];
    const n = sound.buffers.length;
    if (sound.random && n > 1) {   // [C116] a random other variant (playAlert reads buffers[next] ahead, so it is drawn now)
      const r = Math.floor(Math.random() * (n - 1));
      sound.next = r >= sound.next ? r + 1 : r;
    } else sound.next = (sound.next + 1) % n;
    const rate = sound.rate * rateMul * (1 + sound.pitchVar * (Math.random() * 2 - 1));
    voice.gain.gain.setValueAtTime(sound.gain * gainMul, startAt);
    const air = ARENA_AUDIO.airAbsorption;
    voice.filter.frequency.value = sound.lowpass > 0 ? sound.lowpass : air.nearHz + (air.farHz - air.nearHz) * Math.min(1, dist / sound.range);
    voice.panner.refDistance = sound.refDistance * refMul;   // pooled voice: set on every play (refMul = monster size class)
    setPosition(voice.panner, x, y, z);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = rate;
    source.connect(voice.gain);
    source.onended = voice.onEnded;
    source.start(startAt);
    voice.source = source;
    voice.sound = sound;
    voice.busy = true;
    voice.score = score;
    voice.end = startAt + buffer.duration / rate;
    sound.active++;
    if (group) group.active++;   // [C116]
    sound.lastPlay[slot] = now;
    return true;
  }

  /** The least important busy voice (of one sound, of one group [C116], or of the pool when both are null) */
  #weakest(pool, sound, group) {
    let best = null;
    for (let i = 0; i < pool.length; i++) {
      const v = pool[i];
      if (!v.busy || (sound && v.sound !== sound) || (group && v.sound?.group !== group)) continue;
      if (!best || v.score < best.score || (v.score === best.score && v.end < best.end)) best = v;
    }
    return best;
  }

  /** Takes a playing voice over without a click: short fade, the old source ends silently */
  #fadeOut(voice, now) {
    const fade = ARENA_AUDIO.stealFadeSeconds;
    voice.gain.gain.cancelScheduledValues(now);
    voice.gain.gain.setTargetAtTime(0, now, fade / 4);
    const old = voice.source;
    if (old) {
      old.onended = null;
      old.stop(now + fade);
      const done = voice.sound;
      if (done) { done.active--; if (done.group) done.group.active--; }   // [C116] group
      voice.sound = null;
      voice.source = null;
      // the node is released by the browser after it ended; nothing else holds it
    }
    voice.busy = false;
  }

  // ---- events ------------------------------------------------------------------------------------------------------

  #weaponSound(w) {
    if (!w) return null;
    const key = w.id ?? w.type;
    let sound = this.#weaponCache.get(key);
    if (sound === undefined) {
      const t = this.#def.weaponSounds;
      const id = t.byId?.[w.id] ?? t.byType?.[w.type] ?? t.fallback;
      sound = this.#sounds.get(id) ?? null;
      this.#weaponCache.set(key, sound);
    }
    return sound;
  }

  #onEvent(e, sim) {
    const me = sim.playerIndex;
    const slots = ARENA_AUDIO.slots;
    const worldSlot = slots - 1;
    const turretSlot = slots - 2;
    switch (e.type) {
      case EV.FIRE: {
        const mech = sim.mechs[e.b];
        const sound = this.#weaponSound(mech?.arms[e.a]?.weapon);
        if (!sound) break;
        const own = e.b === me;
        this.#play(sound, e.x, e.y, e.z, own ? 1 : this.#def.weaponSounds.ownerGainOthers ?? 1, 1, e.b % turretSlot, own);
        break;
      }
      case EV.AUX_FIRE: {   // [C85] torso / legs slot weapon: its sound by id / type like an arm's (data/sounds.json weaponSounds)
        if (e.f & EV_FLAG.SHOWN) break;   // [C85 fix] network client: the predicted copy already played it
        const mech = sim.mechs[e.b];
        const sound = this.#weaponSound(mech?.def.aux?.[e.a]);
        if (!sound) break;
        const own = e.b === me;
        this.#play(sound, e.x, e.y, e.z, own ? 1 : this.#def.weaponSounds.ownerGainOthers ?? 1, 1, e.b % turretSlot, own);
        break;
      }
      case EV.EMP_BLAST:   // [C85] data/sounds.json weaponSounds.empBlast (placeholder sound until the FX block)
        if (this.#def.weaponSounds?.empBlast) this.#playId(this.#def.weaponSounds.empBlast, e.x, e.y, e.z, 1, worldSlot, e.a === me);
        break;
      // [C86] active abilities (src/config/activeAbilities.js ACTIVE_SOUND: existing sounds, no new files)
      case EV.ACTIVE_START: {
        const S = ACTIVE_SOUND;
        if (e.c !== ACT_KIND.CLOAK) this.#playId(S.thrust, e.x, e.y, e.z, S.thrustVolume, e.a % turretSlot, e.a === me);
        break;
      }
      case EV.ACTIVE_END:
        if (e.c > 0 || e.b === ACT_MOVE.HOP) {
          this.#playId(ACTIVE_SOUND.land, e.x, e.y, e.z, ACTIVE_SOUND.landVolume, worldSlot, e.a === me);
          // [C116] a jump / flight / fall ending in the shallow water splashes (a charge does not leave the ground)
          if (e.b !== ACT_MOVE.CHARGE && this.#wet(sim, e.x, e.z)) this.#playId(WATER_SOUNDS.splash, e.x, WATER_SOUNDS.heightM, e.z, 1, worldSlot, e.a === me);
        }
        break;
      case EV.CHARGE_HIT:
        this.#playId(ACTIVE_SOUND.chargeHit, e.x, e.y, e.z, ACTIVE_SOUND.chargeHitVolume, worldSlot, e.a === me);
        break;
      case EV.CLOAK:
        // an enemy's cloak is silent (that is the point); own / allies hear it
        if (sim.mechs[e.a] && sim.mechs[e.a].team === sim.mechs[me]?.team) {
          this.#playId(ACTIVE_SOUND.cloak, e.x, e.y, e.z, ACTIVE_SOUND.cloakVolume, worldSlot, e.a === me);
        }
        break;
      case EV.ENEMY_FIRE:
        this.#playId('shot.turret', e.x, e.y, e.z, 1, turretSlot, false);
        break;
      case EV.IMPACT: {
        // [C68] a light barrier (reported as SURFACE.WALL) hums like a shield instead of clanging like metal
        if (e.a === SURFACE.WALL && barrierIndexAt(sim.world.arena, e.x, e.y, e.z) >= 0) {
          this.#playId(BARRIER_SOUND, e.x, e.y, e.z, 1, worldSlot, false);
          break;
        }
        const sound = this.#surface[e.a];
        if (sound) this.#play(sound, e.x, e.y, e.z, 1, 1, worldSlot, false);
        break;
      }
      case EV.HIT_TARGET:
        this.#playId('impact.metal', e.x, e.y, e.z, 0.9, worldSlot, false);
        break;
      case EV.TARGET_DESTROYED: {
        const t = sim.targets?.[e.a];
        if (t) this.#playId('explosion.small', t.x, 1.5, t.z, 1, worldSlot, false);
        break;
      }
      case EV.ZONE_DESTROYED: {
        const t = sim.targets?.[e.a];
        if (t) this.#playId('part.destroyed', t.x, 1.5, t.z, 0.7, worldSlot, false);
        break;
      }
      case EV.HIT_MECH:
        if (e.a === me) this.#ownHit(e);
        else this.#playId('impact.metal', e.x, e.y, e.z, 1, e.a % turretSlot, false);
        break;
      case EV.MECH_DESTROYED: {
        const own = e.a === me;
        const y = e.y > 0 ? e.y : 2;
        this.#playId('explosion.mech', e.x, y, e.z, 1, e.a % turretSlot, own);
        this.#playId('explosion.large', e.x, y, e.z, 0.7, worldSlot, own);
        break;
      }
      case EV.PART_DESTROYED: {
        const own = e.a === me;
        this.#playId('part.destroyed', e.x, e.y > 0 ? e.y : 2, e.z, 1, e.a % turretSlot, own);
        if (own) this.#ownWarn();
        break;
      }
      case EV.OVERHEAT:
        if (e.b === me) this.#playId('warn.overheat', 0, 0, 0, 1, 0, true);
        break;
      case EV.RELOAD_START:
        if (e.b === me) this.#playId('reload.start', 0, 0, 0, 1, 0, true);
        break;
      case EV.RELOAD_DONE:
        if (e.b === me) this.#playId('reload.done', 0, 0, 0, 1, 0, true);
        break;
      case EV.DRY_FIRE:
        if (e.b === me) this.#playId('dry', 0, 0, 0, 1, e.a % turretSlot, true);
        break;
      case EV.ROUND_END:
        this.#playId(e.a === RESULT.WIN ? 'round.win' : 'round.lose', 0, 0, 0, 1, 0, true);
        break;
      // ---- [C25] Defense ----
      // ---- [C116] monster voices (data/sounds.json "monsterVoices": size class -> sound set + playback rate) ----
      case EV.MONSTER_SPAWN: {   // out of a portal (Defense) / out of the sea (Hunter): emerge (+ a splash in the water)
        this.#monsterVoice('emerge', sim, e.a, e.x, DEFENSE_AUDIO.sourceHeight, e.z);
        if (this.#mv && this.#wet(sim, e.x, e.z)) this.#monsterVoice('splash', sim, e.a, e.x, this.#mv.splashY, e.z);
        break;
      }
      case EV.BOSS_SPAWN:
        this.#monsterVoice('roar', sim, e.a, e.x, DEFENSE_AUDIO.sourceHeight, e.z);
        break;
      case EV.MONSTER_WINDUP: {   // large / boss: a roar; smaller: a growl, only near (a warning, not noise); per monster rare
        const m = sim.monsters?.list[e.a];
        const mv = this.#mv;
        if (!m || !mv || !this.#monsterSlot(sim, e.a)) break;
        const now = this.#ctx.currentTime;
        if ((now - this.#mvWindupAt[e.a]) * MS_PER_SECOND < mv.windupMs) break;
        const big = this.#monsterSize(sim, m) >= mv.roarFrom;
        if (!big) {
          const dx = e.x - this.#lx, dz = e.z - this.#lz;
          const near = DEFENSE_AUDIO.windupNearM;
          if (dx * dx + dz * dz > near * near) break;
        }
        if (this.#monsterVoice(big ? 'roar' : 'growl', sim, e.a, e.x, DEFENSE_AUDIO.sourceHeight, e.z)) this.#mvWindupAt[e.a] = now;
        break;
      }
      case EV.MONSTER_ATTACK: {
        if (e.f & EV_FLAG.BLOCKED) break;   // MONSTER_BLOCKED plays the shield
        const m = sim.monsters?.list[e.a];
        const area = !!m && sim.world?.defense?.types[m.type]?.attack.area;
        if (area) {
          if (e.a === this.#slamSlot && sim.tick === this.#slamTick) break;
          this.#slamSlot = e.a; this.#slamTick = sim.tick;
          this.#playId('boss.slam', m.x, 1, m.z, 1, worldSlot, false);
          this.#monsterVoice('attack', sim, e.a, m.x, DEFENSE_AUDIO.sourceHeight, m.z);
        } else if (e.v & HUNT_HOOK.HOLD) {   // [C116] chewing a knocked-down mech (one bite per pin.bitePeriod): a growl
          this.#monsterGated('hold', sim, e.a, e.x, e.y, e.z);   // at most once per perMonsterMs.hold, not every bite
        } else if (e.b >= -1) this.#monsterVoice('attack', sim, e.a, e.x, e.y, e.z);
        break;
      }
      case EV.MONSTER_LEAP: {   // take-off: a cry from where it jumps (x, z of the event = the landing point)
        const m = sim.monsters?.list[e.a];
        if (m) this.#monsterVoice('attack', sim, e.a, m.x, DEFENSE_AUDIO.sourceHeight, m.z);
        break;
      }
      case EV.MONSTER_LAND:     // v = 1: into the shallow water
        if (this.#mv) this.#monsterVoice(e.v === 1 ? 'splash' : 'land', sim, e.a, e.x, e.v === 1 ? this.#mv.splashY : this.#mv.feetY, e.z);
        break;
      case EV.MECH_PINNED: {   // [C109] a: the mech knocked down (at its x / z)
        const own = e.a === me;
        this.#playId(PIN_SOUNDS.down, e.x, PIN_SOUNDS.heightM, e.z, PIN_SOUNDS.downGain, worldSlot, own);
        this.#playId(PIN_SOUNDS.crunch, e.x, PIN_SOUNDS.heightM, e.z, PIN_SOUNDS.crunchGain, own ? 0 : e.a % turretSlot, own);
        if (this.#wet(sim, e.x, e.z)) this.#playId(WATER_SOUNDS.splash, e.x, WATER_SOUNDS.heightM, e.z, 1, worldSlot, own);   // [C116]
        const m = sim.monsters?.list[e.b];   // [C116] the monster's cry over its prey (b = monster slot)
        if (m) this.#monsterVoice('pin', sim, e.b, m.x, DEFENSE_AUDIO.sourceHeight, m.z);
        break;
      }
      case EV.MECH_RELEASED:   // [C109] getting up (the own mech's servos; others are too quiet to matter)
        if (e.a === me && e.b !== PIN_RELEASE.DEATH) this.#playId(PIN_SOUNDS.up, 0, 0, 0, PIN_SOUNDS.upGain, 0, true);
        break;
      case EV.MONSTER_BLOCKED: {
        const own = e.a === me;
        this.#playId('monster.blocked', e.x, e.y, e.z, 1, own ? 0 : e.a % turretSlot, own);
        break;
      }
      case EV.MONSTER_FIRE:
        this.#playId(e.b === WEAPON_KIND.acid ? 'monster.spit' : 'monster.plasma', e.x, e.y, e.z, 1, e.a % turretSlot, false);
        break;
      case EV.HIT_MONSTER: {
        // [C61] a weak spot hit has its own sharper sound (data/sounds.json monster.weakHit); beams stay silent per tick
        if (!(e.f & EV_FLAG.BEAM)) this.#playId(e.f & EV_FLAG.WEAK ? 'monster.weakHit' : 'monster.hit', e.x, e.y, e.z, 1, worldSlot, false);
        // [C116] its pain cry (beams too): at most once per perMonsterMs.hurt per monster, the sound's own caps on top
        const mv = this.#mv;
        if (!mv || !this.#monsterSlot(sim, e.a)) break;
        const now = this.#ctx.currentTime;
        if ((now - this.#mvHurtAt[e.a]) * MS_PER_SECOND < mv.hurtMs) break;
        if (this.#monsterVoice('hurt', sim, e.a, e.x, e.y, e.z)) this.#mvHurtAt[e.a] = now;
        break;
      }
      case EV.MONSTER_KILLED: {   // [C116] its death cry; a body falling into the water splashes (not the small ones)
        this.#monsterVoice('death', sim, e.a, e.x, DEFENSE_AUDIO.sourceHeight, e.z);
        const m = sim.monsters?.list[e.a];
        if (m && this.#mv && this.#wet(sim, e.x, e.z) && this.#monsterSize(sim, m) >= this.#mv.splashFrom) {
          this.#monsterVoice('splash', sim, e.a, e.x, this.#mv.splashY, e.z);
        }
        if (e.v === 1) this.#playId('explosion.large', e.x, DEFENSE_AUDIO.sourceHeight, e.z, 1, worldSlot, false);
        break;
      }
      case EV.WAVE_START: this.#playId('wave.start', 0, 0, 0, 1, 0, true); break;
      case EV.WAVE_CLEARED: this.#playId('wave.cleared', 0, 0, 0, 1, 0, true); break;
      case EV.CORE_HIT:
        this.#playId('core.hit', e.x, e.y, e.z, 1, worldSlot, false);
        this.#playId('core.alarm', 0, 0, 0, 1, 0, true);   // its minIntervalMs keeps it rare
        break;
      case EV.CORE_DESTROYED: this.#playId('core.destroyed', e.x, e.y, e.z, 1, worldSlot, false); break;
      case EV.MECH_RESPAWN: if (e.a === me) this.#playId('mech.respawn', 0, 0, 0, 1, 0, true); break;
      // [C60] service at the building / a broken arm restored (own mech; DEFENSE_AUDIO.service = existing sound ids)
      case EV.SERVICE_START: if (e.a === me) this.#playIds(DEFENSE_AUDIO.service?.start); break;
      case EV.SERVICE_END: if (e.a === me) this.#playIds(DEFENSE_AUDIO.service?.end); break;
      case EV.ARM_RESTORED: if (e.a === me) this.#playIds(DEFENSE_AUDIO.service?.restored); break;
      // [C76] building (DEFENSE_AUDIO.build = sound ids of data/sounds.json)
      case EV.BUILD_START: { // carries no position: the structure slot still holds it
        const s = sim.structures?.list[e.b];
        if (s) this.#playId(DEFENSE_AUDIO.build.place, s.x, DEFENSE_AUDIO.sourceHeight, s.z, 1, e.a % turretSlot, e.a === me);
        break;
      }
      case EV.STRUCTURE_DONE: this.#playId(DEFENSE_AUDIO.build.done, e.x, DEFENSE_AUDIO.sourceHeight, e.z, 1, worldSlot, e.b === me); break;
      case EV.BUILD_DENIED: if (e.a === me) this.#playId(DEFENSE_AUDIO.build.deny, 0, 0, 0, 1, 0, true); break;
      case EV.STRUCTURE_DESTROYED: this.#playId(DEFENSE_AUDIO.build.destroyed, e.x, DEFENSE_AUDIO.sourceHeight, e.z, 1, worldSlot, false); break;
      case EV.STRUCTURE_REMOVED: { // REMOVE_REASON.DEMOLISHED = 1; the freed slot keeps its last position
        const s = e.b === 1 ? sim.structures?.list[e.a] : null;
        if (s) this.#playId(DEFENSE_AUDIO.build.demolished, s.x, DEFENSE_AUDIO.sourceHeight, s.z, 0.8, worldSlot, e.d === me);
        break;
      }
      case EV.STRUCTURE_HIT: this.#playId(DEFENSE_AUDIO.build.hit, e.x, e.y, e.z, 0.8, worldSlot, false); break;
      case EV.TURRET_FIRE: {
        const s = sim.structures?.list[e.a];
        if (s) this.#playId(DEFENSE_AUDIO.build.gun, s.x, DEFENSE_AUDIO.sourceHeight, s.z, 1, e.a % turretSlot, false);
        break;
      }
      case EV.TURRET_BEAM:
        this.#playId(e.b === 1 ? DEFENSE_AUDIO.build.laserOn : DEFENSE_AUDIO.build.laserOff, e.x, e.y, e.z, 1, e.a % turretSlot, false);
        break;
      case EV.CRYSTAL_PICK: if (e.b === me) this.#playId(DEFENSE_AUDIO.build.pick, 0, 0, 0, 1, 0, true); break;
      default: {
        const n = this.#named[e.type];
        if (n) this.#onNamed(n, e, me, worldSlot);
      }
    }
  }

  #playId(id, x, y, z, gainMul, slot, own) {
    const sound = this.#sounds.get(id);
    if (sound) this.#play(sound, x, y, z, gainMul, 1, slot, own);
  }

  // ---- [C116] monster voices ---------------------------------------------------------------------------------------

  /** (x, z) is in the shallow water of an island map (src/sim/barriers.js, read only); false on every other map */
  #wet(sim, x, z) {
    const arena = sim.world?.arena;
    return !!arena?.water && insideWater(arena, x, z);
  }

  /** Per-slot voice timers for a monster pool of n (once per match: the pool size does not change) */
  #growMonsterVoices(n) {
    this.#mvId = new Int32Array(n).fill(-1);
    this.#mvHurtAt = new Float64Array(n).fill(NEVER);
    this.#mvWindupAt = new Float64Array(n).fill(NEVER);
    this.#mvGrowlAt = new Float64Array(n);
    this.#mvHoldAt = new Float64Array(n).fill(NEVER);
  }

  /** A monster voice at most once per perMonsterMs.hold for that monster (the chewing of a held mech) */
  #monsterGated(kind, sim, slot, x, y, z) {
    const mv = this.#mv;
    if (!mv || !this.#monsterSlot(sim, slot)) return;
    const now = this.#ctx.currentTime;
    if ((now - this.#mvHoldAt[slot]) * MS_PER_SECOND < mv.holdMs) return;
    if (this.#monsterVoice(kind, sim, slot, x, y, z)) this.#mvHoldAt[slot] = now;
  }

  /** The slot's timers belong to the monster in it now (a reused slot starts over); false = no such slot */
  #monsterSlot(sim, slot) {
    const m = sim.monsters?.list[slot];
    if (!m || !m.alive || slot >= this.#mvId.length) return false;   // QA C116: a dead monster gets no hurt / wind-up voice
    if (this.#mvId[slot] !== m.id) {
      this.#mvId[slot] = m.id;
      this.#mvHurtAt[slot] = NEVER;
      this.#mvWindupAt[slot] = NEVER;
      this.#mvHoldAt[slot] = NEVER;
      const g = this.#mv?.growl;   // the first idle growl comes at a random time (not every monster at once)
      this.#mvGrowlAt[slot] = this.#ctx.currentTime + (g ? g.minS + Math.random() * (g.maxS - g.minS) : 0);
    }
    return true;
  }

  /** Size class index of a monster: its height (Hunter: x its wave scale) against sizes[].maxHeight; heavy / boss lift it */
  #monsterSize(sim, m) {
    const mv = this.#mv;
    const sizes = mv.sizes;
    let k = sizes.length - 1;
    for (let i = 0; i < sizes.length; i++) if (m.height <= sizes[i].maxHeight) { k = i; break; }
    if (m.heavy && k < mv.heavyMin) k = mv.heavyMin;
    if (m.boss && k < mv.bossMin) k = mv.bossMin;
    return k;
  }

  /**
   * One monster voice of a kind (emerge, roar, growl, attack, hurt, death, land, splash, step) at (x, y, z): the sound and
   * the playback rate of its size class, slower for a bigger tier (tier size ^ tierSizeRateExp); a boss gets bossBonus
   * in the voice competition. Returns true when it started.
   */
  #monsterVoice(kind, sim, slot, x, y, z, gainMul = 1) {
    const mv = this.#mv;
    const m = sim.monsters?.list[slot];
    if (!mv || !m) return false;
    const size = mv.sizes[this.#monsterSize(sim, m)];
    const k = size.kinds[kind];
    if (!k || !k.sound) return false;
    const tierSize = sim.world?.defense?.tiers?.[m.tier]?.size ?? 1;
    const rate = mv.tierRateExp > 0 && tierSize > 0 && tierSize !== 1 ? k.rate / tierSize ** mv.tierRateExp : k.rate;
    // a sound of a group (every monster voice) has ONE rate-limit slot for all monsters (QA C116: per-monster slots let
    // a big wave restart maxVoices-1 sounds over and over); the gaps per monster are the #mv*At timers
    const src = k.sound.group ? ARENA_AUDIO.slots - 1 : slot % (ARENA_AUDIO.slots - 2);
    return this.#play(k.sound, x, y, z, gainMul * size.gain, rate, src, false, m.boss ? mv.bossBonus : 0, size.refScale);
  }

  /** [C60] Every sound id of a list at the listener (own mech; a missing list / id is silent) */
  #playIds(ids) {
    if (!ids) return;
    for (let i = 0; i < ids.length; i++) this.#playId(ids[i], 0, 0, 0, 1, 0, true);
  }

  /** Hit on the own mech: dull impact by the damage + a warning beep (not more often than the cooldown) */
  #ownHit(e) {
    const h = ARENA_AUDIO.ownHit;
    const gain = Math.min(h.maxGain, h.minGain + (h.maxGain - h.minGain) * (e.c / h.damageRef));
    this.#playId('hit.own', 0, 0, 0, gain, 0, true);
    this.#ownWarn();
  }

  #ownWarn() {
    const now = this.#ctx.currentTime;
    if (now - this.#lastOwnHitWarn < ARENA_AUDIO.ownHitWarnCooldown) return;
    this.#lastOwnHitWarn = now;
    this.#playId('warn.hit', 0, 0, 0, 1, 0, true);
  }

  /** Events of block C4 that data/sounds.json "namedEvents" lists and EV has */
  #onNamed(n, e, me, worldSlot) {
    const owner = n.owner ? e[n.owner] : -1;
    const own = owner === me;
    if (n.ownOnly && !own) return;
    if (n.lock !== undefined) this.#setLock(n.lock);
    if (n.sound) this.#play(n.sound, e.x, e.y, e.z, 1, 1, own ? 0 : worldSlot, own);
  }

  #setLock(state) {
    if (state === this.#lock) return;
    this.#lock = state;
    this.#loops.lockSearch?.set(state === 1 ? 1 : 0);
    this.#loops.lockOn?.set(state === 2 ? 1 : 0);
  }

  // ---- loops and steps ---------------------------------------------------------------------------------------------

  #updatePlayer(sim) {
    const p = sim.player;
    const loops = this.#loops;
    if (!p || !p.alive) {
      for (const name in loops) loops[name].set(0);
      this.#lock = 0;
      return;
    }
    const A = ARENA_AUDIO;
    const dt = sim.dt;
    const def = p.def;

    // servo: whine and pitch follow how fast the torso turns / pitches (share of the max rates)
    const motion = Math.abs(p.twist - p.prevTwist) / (dt * def.twistRate) + Math.abs(p.pitch - p.prevPitch) / (dt * def.pitchRate);
    const s = A.servo;
    if (loops.servo) {
      if (motion > s.startThreshold) {
        const k = Math.min(1, motion);
        loops.servo.set(k, s.rateMin + (s.rateMax - s.rateMin) * k);
      } else if (motion < s.startThreshold * 0.5) loops.servo.set(0);
    }
    if (motion > s.kickThreshold && this.#kickArmed) { this.#kickArmed = false; this.#playId('servo.kick', 0, 0, 0, 1, 0, true); }
    else if (motion < s.kickReset) this.#kickArmed = true;

    // heat alarms: slow beeps on the way up, the fast alarm while overheated
    const heatMax = sim.world?.heat?.max ?? A.heatMaxFallback;
    const hot = p.heat >= heatMax * A.alarm.heatWarnShare;
    loops.alarmOverheat?.set(p.overheated ? 1 : 0);
    loops.alarmHeat?.set(hot && !p.overheated ? 1 : 0);

    // laser beam hum while a laser arm's beam is on (QA C116: arm.beamOn, not the trigger - the beam starts only once the
    // arm is raised, ~1 s after the press, together with LASER_ON = laser.on; so the hum and the ignition start together)
    let beam = false;
    for (let i = 0; i < p.arms.length; i++) {
      const a = p.arms[i];
      if (a.alive && a.beamOn && (this.#laserTypes.has(a.weapon.type) || this.#laserTypes.has(a.weapon.id))) { beam = true; break; }
    }
    loops.laser?.set(beam && !p.overheated ? 1 : 0, A.laserHum.rate);
  }

  /**
   * [C25] Monster steps: one per stride (stride = height x DEFENSE_AUDIO.steps.strideShare), heavy ones / bosses thud;
   * at most steps.maxPerTick start in one tick (the voice pool keeps the important / near ones anyway)
   */
  #updateMonsterSteps(sim) {
    const list = sim.monsters.list;
    if (this.#monsterStep.length < list.length) {   // once per match (the pool size does not change)
      this.#monsterStep = new Float32Array(list.length);
      this.#monsterStepId = new Int32Array(list.length);
      this.#monsterLastX = new Float32Array(list.length);
      this.#monsterLastZ = new Float32Array(list.length);
    }
    const st = DEFENSE_AUDIO.steps;
    const light = this.#sounds.get('monster.step');
    const heavy = this.#sounds.get('monster.stepHeavy');
    const timers = this.#monsterStep;
    const ids = this.#monsterStepId;
    const lastX = this.#monsterLastX;
    const lastZ = this.#monsterLastZ;
    // time since the last call: one tick locally, the snapshot gap on a network client (0 = nothing new)
    const ticks = this.#monsterTick < 0 ? 0 : sim.tick - this.#monsterTick;
    this.#monsterTick = sim.tick;
    if (ticks <= 0) return;
    const dt = ticks * sim.dt;
    const slotMax = ARENA_AUDIO.slots - 2;
    const mv = this.#mv;   // [C116] boss steps, idle growls near the listener
    const now = this.#ctx.currentTime;
    const growlNear2 = mv ? mv.growl.nearM * mv.growl.nearM : 0;
    let started = 0;
    for (let i = 0; i < list.length; i++) {
      const m = list[i];
      if (!m.alive) continue;
      if (growlNear2 > 0 && this.#monsterSlot(sim, i) && now >= this.#mvGrowlAt[i]) {   // [C116] an idle growl, now and then
        const dx = m.x - this.#lx, dz = m.z - this.#lz;
        if (dx * dx + dz * dz <= growlNear2) this.#monsterVoice('growl', sim, i, m.x, DEFENSE_AUDIO.sourceHeight, m.z);
        const g = mv.growl;   // next try (also when it was too far or the group was full: no burst once it comes near)
        this.#mvGrowlAt[i] = now + g.minS + Math.random() * (g.maxS - g.minS);
      }
      if (ids[i] !== m.id) {   // new monster: staggered first step, no movement yet
        ids[i] = m.id; timers[i] = (i % 4) * st.minInterval;
        lastX[i] = m.x; lastZ[i] = m.z;
        continue;
      }
      const moved = Math.hypot(m.x - lastX[i], m.z - lastZ[i]);
      lastX[i] = m.x; lastZ[i] = m.z;
      if (moved > DEFENSE_VIEW.jumpMeters) continue;   // a jump (network snap), not a step
      const speed = moved / dt;
      if (speed < ARENA_AUDIO.steps.minSpeed) continue;
      if (m.y) continue;   // [C116] feet off the ground (Hunter LEAP > 0, EMERGE < 0): no steps in the air / under the sea
      timers[i] -= dt;
      if (timers[i] > 0) continue;
      const interval = Math.min(st.maxInterval, Math.max(st.minInterval, (m.height * st.strideShare) / speed));
      timers[i] += interval;
      if (timers[i] < 0) timers[i] = interval;
      if (started >= st.maxPerTick) continue;
      // [C116] a size class with a "step" voice (bosses / the largest: data/sounds.json monsterVoices) stomps with it
      if (mv && mv.sizes[this.#monsterSize(sim, m)].kinds.step?.sound) {
        if (this.#monsterVoice('step', sim, i, m.x, mv.feetY, m.z)) started++;
        continue;
      }
      const sound = m.heavy || m.boss ? heavy ?? light : light;
      if (!sound) continue;
      started++;
      this.#play(sound, m.x, 0.5, m.z, m.heavy || m.boss ? st.heavyGain : st.gain, 1, i % slotMax, false);
    }
  }

  /**
   * [C84] Mechs without step sounds (hover legs): check(mechIndex) -> true = silent. Set once per arena (the view knows
   * which mechs hover: own = ArenaView.arms.hover, others = MechsView.isHover); null = every mech steps (as before).
   */
  setSteplessCheck(check) {
    this.#stepless = typeof check === 'function' ? check : null;
  }

  /** Heavy mech steps: one per stride, quicker and louder with speed (the player's own are quieter, inside the cockpit) */
  #updateSteps(sim) {
    const mechs = sim.mechs;
    if (this.#stepTimer.length < mechs.length) {   // once per match (the mech count does not change)
      const grown = new Float32Array(mechs.length);
      grown.set(this.#stepTimer);
      this.#stepTimer = grown;
      const sidesGrown = new Uint8Array(mechs.length);
      sidesGrown.set(this.#stepSide);
      this.#stepSide = sidesGrown;
    }
    const sides = this.#stepSide;
    const st = ARENA_AUDIO.steps;
    const sound = this.#sounds.get('step');
    if (!sound) return;
    const wetSound = this.#sounds.get(WATER_SOUNDS.step) ?? sound;   // [C116] a step in the shallow water
    const timers = this.#stepTimer;
    const slotMax = ARENA_AUDIO.slots - 2;
    for (let i = 0; i < mechs.length; i++) {
      const m = mechs[i];
      const speed = Math.abs(m.speed);
      if (!m.alive || speed < st.minSpeed) { timers[i] = 0.08; continue; }   // the first step comes soon after the start
      if (this.#stepless !== null && this.#stepless(i)) { timers[i] = 0.08; continue; }   // [C84] hover legs: no steps
      timers[i] -= sim.dt;
      if (timers[i] > 0) continue;
      const interval = Math.min(st.maxInterval, Math.max(st.minInterval, st.strideLength / speed));
      timers[i] += interval;
      if (timers[i] < 0) timers[i] = interval;   // a long frame: no burst of steps
      const share = speed / (m.def.walkSpeed || 1);
      const gain = Math.min(st.gainMax, st.gainAtWalk * share);
      sides[i] ^= 1;   // left / right foot: the sim state is only read, the side is kept here
      const rate = st.rateBase + (sides[i] ? st.rateSwing : -st.rateSwing);
      const s = this.#wet(sim, m.x, m.z) ? wetSound : sound;   // [C116]
      if (i === sim.playerIndex) this.#play(s, 0, 0, 0, gain * st.ownGain, rate, i % slotMax, true);
      else this.#play(s, m.x, 0.5, m.z, gain, rate, i % slotMax, false);
    }
  }

  /**
   * [C108] Shield raised / lowered: the edge of mech.shieldRaise (0 -> above 0 = raise, above 0 -> 0 = lowered) plays an
   * existing servo sound (SHIELD_SOUNDS); the own mech at the listener, others at their position. The simulation sends
   * no event for it (the raise rides the trigger), so the view-side edge is the source (host, single player and the
   * network mirror alike)
   */
  #updateShields(sim) {
    const mechs = sim.mechs;
    if (this.#shieldWas.length < mechs.length) {   // once per match (the mech count does not change)
      const grown = new Float32Array(mechs.length);
      grown.set(this.#shieldWas);
      this.#shieldWas = grown;
    }
    const was = this.#shieldWas;
    const S = SHIELD_SOUNDS;
    for (let i = 0; i < mechs.length; i++) {
      const m = mechs[i];
      const r = m.alive && m.def.hasShieldRaise ? m.shieldRaise : 0;
      const before = was[i];
      was[i] = r;
      const up = before <= 0 && r > 0, down = before > 0 && r <= 0 && m.alive;
      if (!up && !down) continue;
      const id = up ? S.raise : S.lower, gain = up ? S.raiseGain : S.lowerGain;
      if (i === sim.playerIndex) this.#playId(id, 0, 0, 0, gain, 0, true);
      else this.#playId(id, m.x, S.heightM, m.z, gain, 0, false);
    }
  }
}
