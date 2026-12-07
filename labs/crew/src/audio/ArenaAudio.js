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
import { ARENA_AUDIO, AUDIO_DEFAULTS, AUDIO_ROOT_URL, DEFENSE_AUDIO, DEFENSE_VIEW } from '../config.js';
import { EV, EV_FLAG, SURFACE } from '../sim/events.js';
import { RESULT } from '../sim/match.js';
import { WEAPON_KIND } from '../sim/world.js';
import { buildSynth } from './synth.js';
import { openPortalMask, newlyOpened } from '../view/portalState.js';

const bufferCache = new Map();   // url -> Promise<AudioBuffer | null> (decoded once, shared by every ArenaAudio)
const NEVER = -1e9;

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
      if (this.sound) this.sound.active--;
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
  #buses = null;                 // { effects, ui, music } gain nodes
  #pools = { effects: [], ui: [] };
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
    this.#buses = { effects: ctx.createGain(), ui: ctx.createGain(), music: ctx.createGain() };
    for (const bus of Object.values(this.#buses)) bus.connect(this.#master);
    Object.assign(this.#volumes, settings?.audio);
    this.setVolumes(this.#volumes, true);
    this.#pools.effects = this.#makePool(ARENA_AUDIO.maxVoices, this.#buses.effects);
    this.#pools.ui = this.#makePool(ARENA_AUDIO.uiVoices, this.#buses.ui);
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
    for (let i = 0; i < ev.count; i++) this.#onEvent(ev.list[i], sim);
    this.#updatePlayer(sim);
    this.#updateSteps(sim);
    if (sim.monsters) this.#updateMonsterSteps(sim);   // [C25]
    const portals = sim.world?.defense?.portals;
    if (portals) {   // [C25] a portal opened (change of the open portals): one call heard everywhere
      const mask = openPortalMask(sim, portals.length);
      if (this.#portalMask >= 0 && newlyOpened(this.#portalMask, mask) >= 0) this.#playId('portal.open', 0, 0, 0, 1, 0, true);
      this.#portalMask = mask;
    }
    const now = this.#ctx.currentTime;
    for (const name in this.#loops) this.#loops[name].idle(now);
  }

  /** A menu / interface sound by id ('click', 'hover', 'open', 'error', 'select', 'confirm') */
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
    if (!this.#isReady) return;
    for (const name in this.#loops) this.#loops[name].set(0);
    this.#lock = 0;
    this.#kickArmed = true;
    this.#stepTimer.fill(0);
    this.#monsterStepId.fill(0);    // [C25]
    this.#monsterTick = -1;
    this.#portalMask = -1;
    this.#slamSlot = -1;
    this.#lastOwnHitWarn = NEVER;   // the first hit warning of a new round is never muted by the previous one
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
      this.#master.gain.cancelScheduledValues(this.#ctx.currentTime);
      this.#master.gain.setTargetAtTime(this.#volumes.master, this.#ctx.currentTime, ARENA_AUDIO.pauseFadeSeconds / 4);
    };
    if (this.#ctx.state === 'suspended') this.#ctx.resume().then(apply, apply);
    else apply();
  }

  dispose() {
    if (this.#disposed) return;
    this.#disposed = true;
    clearTimeout(this.#suspendTimer);
    for (const name in this.#loops) this.#loops[name].dispose();
    this.#loops = {};
    for (const pool of [this.#pools.effects, this.#pools.ui]) {
      for (const v of pool) {
        if (v.source) { v.source.onended = null; try { v.source.stop(); } catch { /* not started */ } v.source.disconnect(); }
        v.gain.disconnect(); v.filter.disconnect(); v.panner.disconnect();
      }
      pool.length = 0;
    }
    if (this.#buses) for (const bus of Object.values(this.#buses)) bus.disconnect();
    this.#master?.disconnect();
    this.#sounds.clear();
    this.#ctx?.close().catch(() => {});
    this.#isReady = false;
  }

  /** Frees the decoded sounds shared by all instances (the next ArenaAudio decodes them again) */
  static releaseCache() { bufferCache.clear(); }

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
      lowpass: d.lowpass ?? 0,
      own: !!d.own,
      bus: d.bus === 'ui' ? 'ui' : 'effects',
      loop: !!d.synth?.loop,
      active: 0,
      next: 0,
      lastPlay: new Float64Array(ARENA_AUDIO.slots).fill(NEVER),
    };
    if (d.synth) {
      const buffer = buildSynth(this.#ctx, d.synth);
      if (buffer) sound.buffers.push(buffer);
    } else {
      const list = await Promise.all((d.files ?? []).map((f) => loadBuffer(this.#ctx, new URL(f, root).href)));
      for (const b of list) if (b) sound.buffers.push(b);
    }
    if (this.#disposed) return;
    if (!sound.buffers.length) { console.warn(`[audio] sound "${id}" has no buffer`); return; }
    this.#sounds.set(id, sound);
  }

  #resolveTables(def) {
    const bus = this.#buses.effects;
    for (const [name, key] of Object.entries({
      servo: 'loop.servo', alarmOverheat: 'loop.alarm.overheat', alarmHeat: 'loop.alarm.heat',
      lockSearch: 'loop.lock.search', lockOn: 'loop.lock.on', laser: 'loop.laser',
    })) {
      const s = this.#sounds.get(key);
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
  }

  // ---- one-shots ---------------------------------------------------------------------------------------------------

  /**
   * Plays a sound at a point (or at the listener when `own`). Drops it when it is rate-limited, too far, or less important
   * than everything that is playing while the pool is full.
   */
  #play(sound, x, y, z, gainMul, rateMul, slot, own) {
    const ctx = this.#ctx;
    if (ctx.state !== 'running') return;   // locked / suspended: a sound scheduled now would burst out later
    const now = ctx.currentTime;
    if (now - sound.lastPlay[slot] < sound.minInterval) return;
    let dist = 0;
    if (own) { x = this.#lx; y = this.#ly; z = this.#lz; } else {
      const dx = x - this.#lx; const dy = y - this.#ly; const dz = z - this.#lz;
      dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (dist > sound.range) return;
    }
    const score = sound.priority * 1000 + (own ? 500 : -dist);
    const pool = this.#pools[sound.bus];
    let voice = null;
    let stolen = false;
    if (sound.active >= sound.maxVoices) {
      voice = this.#weakest(pool, sound);          // the same sound at its limit: replace its weakest voice
      if (!voice || voice.score >= score) return;
      stolen = true;
    } else {
      for (let i = 0; i < pool.length; i++) if (!pool[i].busy) { voice = pool[i]; break; }
      if (!voice) {
        voice = this.#weakest(pool, null);
        if (!voice || voice.score >= score) return;
        stolen = true;
      }
    }
    if (stolen) this.#fadeOut(voice, now);
    const startAt = stolen ? now + ARENA_AUDIO.stealFadeSeconds : now;

    const buffer = sound.buffers[sound.next];
    sound.next = (sound.next + 1) % sound.buffers.length;
    const rate = sound.rate * rateMul * (1 + sound.pitchVar * (Math.random() * 2 - 1));
    voice.gain.gain.setValueAtTime(sound.gain * gainMul, startAt);
    const air = ARENA_AUDIO.airAbsorption;
    voice.filter.frequency.value = sound.lowpass > 0 ? sound.lowpass : air.nearHz + (air.farHz - air.nearHz) * Math.min(1, dist / sound.range);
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
    sound.lastPlay[slot] = now;
  }

  /** The least important busy voice (of one sound, or of the pool when `sound` is null) */
  #weakest(pool, sound) {
    let best = null;
    for (let i = 0; i < pool.length; i++) {
      const v = pool[i];
      if (!v.busy || (sound && v.sound !== sound)) continue;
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
      if (done) done.active--;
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
      case EV.ENEMY_FIRE:
        this.#playId('shot.turret', e.x, e.y, e.z, 1, turretSlot, false);
        break;
      case EV.IMPACT: {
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
      case EV.MONSTER_SPAWN:
        this.#playId('monster.portal', e.x, DEFENSE_AUDIO.sourceHeight, e.z, 1, worldSlot, false);
        break;
      case EV.BOSS_SPAWN:
        this.#playId('boss.roar', e.x, DEFENSE_AUDIO.sourceHeight, e.z, 1, worldSlot, false);
        break;
      case EV.MONSTER_WINDUP: {
        const m = sim.monsters?.list[e.a];
        if (!m) break;
        if (m.boss) { this.#playId('boss.windup', e.x, DEFENSE_AUDIO.sourceHeight, e.z, 1, worldSlot, false); break; }
        const dx = e.x - this.#lx, dz = e.z - this.#lz;
        const near = DEFENSE_AUDIO.windupNearM;
        if (dx * dx + dz * dz <= near * near) this.#playId('monster.windup', e.x, DEFENSE_AUDIO.sourceHeight, e.z, 1, e.a % turretSlot, false);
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
        } else if (e.b >= -1) this.#playId('monster.strike', e.x, e.y, e.z, 1, e.a % turretSlot, e.b === me);
        break;
      }
      case EV.MONSTER_BLOCKED: {
        const own = e.a === me;
        this.#playId('monster.blocked', e.x, e.y, e.z, 1, own ? 0 : e.a % turretSlot, own);
        break;
      }
      case EV.MONSTER_FIRE:
        this.#playId(e.b === WEAPON_KIND.acid ? 'monster.spit' : 'monster.plasma', e.x, e.y, e.z, 1, e.a % turretSlot, false);
        break;
      case EV.HIT_MONSTER:
        if (!(e.f & EV_FLAG.BEAM)) this.#playId('monster.hit', e.x, e.y, e.z, 1, worldSlot, false);
        break;
      case EV.MONSTER_KILLED:
        this.#playId('monster.death', e.x, DEFENSE_AUDIO.sourceHeight, e.z, 1, e.a % turretSlot, false);
        if (e.v === 1) this.#playId('explosion.large', e.x, DEFENSE_AUDIO.sourceHeight, e.z, 1, worldSlot, false);
        break;
      case EV.WAVE_START: this.#playId('wave.start', 0, 0, 0, 1, 0, true); break;
      case EV.WAVE_CLEARED: this.#playId('wave.cleared', 0, 0, 0, 1, 0, true); break;
      case EV.CORE_HIT:
        this.#playId('core.hit', e.x, e.y, e.z, 1, worldSlot, false);
        this.#playId('core.alarm', 0, 0, 0, 1, 0, true);   // its minIntervalMs keeps it rare
        break;
      case EV.CORE_DESTROYED: this.#playId('core.destroyed', e.x, e.y, e.z, 1, worldSlot, false); break;
      case EV.MECH_RESPAWN: if (e.a === me) this.#playId('mech.respawn', 0, 0, 0, 1, 0, true); break;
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

    // laser beam hum while a laser arm's trigger is held
    let beam = false;
    for (let i = 0; i < p.arms.length; i++) {
      const a = p.arms[i];
      if (a.alive && a.trigger && (this.#laserTypes.has(a.weapon.type) || this.#laserTypes.has(a.weapon.id))) { beam = true; break; }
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
    if (!light && !heavy) return;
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
    let started = 0;
    for (let i = 0; i < list.length; i++) {
      const m = list[i];
      if (!m.alive) continue;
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
      timers[i] -= dt;
      if (timers[i] > 0) continue;
      const interval = Math.min(st.maxInterval, Math.max(st.minInterval, (m.height * st.strideShare) / speed));
      timers[i] += interval;
      if (timers[i] < 0) timers[i] = interval;
      if (started >= st.maxPerTick) continue;
      const sound = m.heavy || m.boss ? heavy ?? light : light;
      if (!sound) continue;
      started++;
      this.#play(sound, m.x, 0.5, m.z, m.heavy || m.boss ? st.heavyGain : st.gain, 1, i % slotMax, false);
    }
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
    const timers = this.#stepTimer;
    const slotMax = ARENA_AUDIO.slots - 2;
    for (let i = 0; i < mechs.length; i++) {
      const m = mechs[i];
      const speed = Math.abs(m.speed);
      if (!m.alive || speed < st.minSpeed) { timers[i] = 0.08; continue; }   // the first step comes soon after the start
      timers[i] -= sim.dt;
      if (timers[i] > 0) continue;
      const interval = Math.min(st.maxInterval, Math.max(st.minInterval, st.strideLength / speed));
      timers[i] += interval;
      if (timers[i] < 0) timers[i] = interval;   // a long frame: no burst of steps
      const share = speed / (m.def.walkSpeed || 1);
      const gain = Math.min(st.gainMax, st.gainAtWalk * share);
      sides[i] ^= 1;   // left / right foot: the sim state is only read, the side is kept here
      const rate = st.rateBase + (sides[i] ? st.rateSwing : -st.rateSwing);
      if (i === sim.playerIndex) this.#play(sound, 0, 0, 0, gain * st.ownGain, rate, i % slotMax, true);
      else this.#play(sound, m.x, 0.5, m.z, gain, rate, i % slotMax, false);
    }
  }
}
