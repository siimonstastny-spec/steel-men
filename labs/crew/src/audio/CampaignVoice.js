// STEEL MEN: Crew - campaign dubbing (block C114): the character voices of the mission radio and the cutscene subtitles.
// The player of the voice hook of src/view/campaign/speakers.js (setVoicePlayer): Radio.js calls it when a message starts and
// keeps the message on screen at least as long as the returned seconds. Pattern: the RTS src/audio/CampaignVoice.js (index with
// lengths, files per mission, radio preset by voices.json `filter`, ducking), copied and changed - Crew's own code from here on.
// View only: outside the simulation (determinism untouched); in multiplayer every client would play locally (the campaign is
// single player today).
//
//   const voice = new CampaignVoice({ audio }).install();   // audio = the arena's ArenaAudio (its AudioContext)
//   voice.preload(['r1', 'r1_intro']);   // the mission and its cutscenes: fetches their MP3s (the rest is dropped)
//   ...Radio: playVoice(key, { speaker, gender, owner }) -> seconds | null;  stopVoice(owner) on clear / dispose
//   voice.onAnnounce();                  // the announcer speaks: the line ducks under it (announcer first)
//   voice.stop(); voice.dispose();       // dispose also uninstalls the hook
//
// Files: tools/render-crew-dub.ps1 -> sounds/crew/dub/index.json { version, ext, folders: { <folder>: { <file>: seconds } } }
// and sounds/crew/dub/<folder>/<file><ext>; folder = mission / cutscene id, file = the i18n key, the mercenary's <key>.<gender>.
// The length comes from the index (synchronous); the MP3 is fetched per scope (compressed bytes kept) and decoded when it plays.
// Missing index / file = silence and one console warning, never a throw; settings.audio.dub false = nothing plays.
// Output: an own chain (radio filter as the announcer's, ANNOUNCER.radio) -> line gain (announcer duck, stop fade) -> volume
// (master x alerts x CAMPAIGN_VOICE.gain of settings.audio) -> destination of the arena's AudioContext. The ArenaAudio pause
// suspends that context, so a line freezes with the arena.
import { ARENA_AUDIO, AUDIO_DEFAULTS, AUDIO_ROOT_URL, CAMPAIGN_VOICE } from '../config.js';
import { getCampaign, getSettings, onSettingsChange } from '../core/Profile.js';
import { setVoicePlayer } from '../view/campaign/speakers.js';

const DISCONNECT_MARGIN_SEC = 0.05;   // dispose: the nodes go after the stop fade plus this
const warned = new Set();         // missing files / folders already reported (module: once per page)
let indexJob = null;               // Promise<object|null> of index.json (shared, a failure is retried by the next instance)
let castJob = null;                // Promise<object|null> of voices.json

function warnOnce(what, detail) {
  if (CAMPAIGN_VOICE.warnOnce && warned.has(what)) return;
  warned.add(what);
  console.warn('[crew] campaign voice:', what, detail ?? '');
}

function fetchJson(path) {
  return fetch(new URL(path, AUDIO_ROOT_URL))
    .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
    .catch((err) => { warnOnce(path, err?.message ?? err); return null; });
}

/** sounds/crew/dub/index.json made valid: { ext, folders: Map folder -> Map file -> seconds, where: Map file -> folder } */
export function cleanVoiceIndex(json, cfg = CAMPAIGN_VOICE) {
  const out = { ext: '.mp3', folders: new Map(), where: new Map(), problems: [] };
  if (!json || typeof json !== 'object' || json.version !== cfg.indexVersion) {
    out.problems.push(`index version ${json?.version} (want ${cfg.indexVersion})`);
    return out;
  }
  if (typeof json.ext === 'string' && /^\.[a-z0-9]{2,4}$/.test(json.ext)) out.ext = json.ext;
  for (const [folder, files] of Object.entries(json.folders ?? {})) {
    if (!/^[a-z][a-z0-9_]{0,31}$/.test(folder) || !files || typeof files !== 'object') { out.problems.push(`bad folder ${folder}`); continue; }
    const m = new Map();
    for (const [file, sec] of Object.entries(files)) {
      if (!/^[A-Za-z0-9_.]{1,120}$/.test(file) || !(Number.isFinite(sec) && sec > 0)) { out.problems.push(`bad file ${folder}/${file}`); continue; }
      m.set(file, sec);
      if (!out.where.has(file)) out.where.set(file, folder);
    }
    out.folders.set(folder, m);
  }
  return out;
}

/** File id of a line: the mercenary speaks `<key>.<gender>` (CAMPAIGN_VOICE.genders), everyone else `<key>` */
export function voiceFileId(key, speaker, gender, cfg = CAMPAIGN_VOICE) {
  if (speaker !== cfg.merc) return key;
  return `${key}.${cfg.genders.includes(gender) ? gender : cfg.defaultGender}`;
}

function loadIndex() {
  indexJob ??= fetchJson(CAMPAIGN_VOICE.root + CAMPAIGN_VOICE.indexFile).then((j) => {
    if (!j) { indexJob = null; return null; }
    const idx = cleanVoiceIndex(j);
    if (idx.problems.length) warnOnce('index problems', idx.problems.slice(0, 5).join('; '));
    return idx;
  });
  return indexJob;
}

function loadCast() {
  castJob ??= fetchJson(CAMPAIGN_VOICE.castFile).then((j) => { if (!j) castJob = null; return j?.characters ?? null; });
  return castJob;
}

/** Soft-clip curve of the radio (WaveShaper), as ArenaAudio's announcer radio */
function radioCurve(drive, samples) {
  const curve = new Float32Array(samples);
  const norm = Math.tanh(drive) || 1;
  for (let i = 0; i < samples; i++) {
    const x = (i / (samples - 1)) * 2 - 1;
    curve[i] = drive > 0 ? Math.tanh(drive * x) / norm : x;
  }
  return curve;
}

function noiseBuffer(ctx, seconds, decay, rand) {
  const length = Math.max(1, Math.round(seconds * ctx.sampleRate));
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) data[i] = (rand() * 2 - 1) * (decay ? (1 - i / length) ** 2 : 1);
  return buffer;
}

export class CampaignVoice {
  /**
   * @param {object} o
   * @param {object} o.audio              ArenaAudio (its AudioContext through musicBus.context; duckEffects / alertTime)
   * @param {() => object} [o.getAudio]   settings.audio source (tests); default the profile
   * @param {AudioContext} [o.ctx]        an AudioContext of its own (dev pages without an arena)
   * @param {() => string|null} [o.getGender]  the mercenary's gender ('m' / 'f'): preload fetches only that voice
   */
  constructor({ audio = null, getAudio = null, ctx = null, getGender = null, cfg = CAMPAIGN_VOICE } = {}) {
    this.cfg = cfg;
    this.audio = audio;
    this.getAudio = getAudio ?? (() => getSettings()?.audio ?? null);
    this.getGender = getGender ?? (() => getCampaign()?.gender ?? null);
    this.ctx = ctx ?? audio?.musicBus?.context ?? null;
    this.index = null;
    this.cast = null;
    this.scope = new Set();        // folders whose files are kept
    this.bytes = new Map();        // url -> Promise<ArrayBuffer|null> (compressed; decoded on play)
    this.sources = [null, null, null, null];   // click, voice, hiss, click of the line playing
    this.token = 0;                // bumped by every stop / new line: older async work gives up
    this.owner = null;             // who started the line (Radio): stopVoice(owner) stops only its own
    this.lineEnd = 0;              // context time the line ends
    this.installed = false;
    this.disposed = false;
    this.paused = false;           // [C114 QA] arena pause (setPaused): the volume is 0
    this.targetVolume = 0;         // settings volume (master x alerts x gain)
    this.wasEnabled = false;       // the dub was on at the last settings change (on again = fetch the scope)
    this.ducking = false;          // the line playing ducked the effects
    this.announceUntil = 0;        // context time the last announcement's duck ends
    this.ready = Promise.all([loadIndex(), loadCast()]).then(([idx, cast]) => {
      if (this.disposed) return;
      this.index = idx;
      this.cast = cast;
      this.#fetchScope();
    });
    this.play = (key, info) => this.#playLine(key, info);   // bound once: the hook
    this.stopHook = (owner) => this.stop(owner);
    this.#build();
    this.offSettings = onSettingsChange?.(() => this.#applySettings()) ?? null;
  }

  /** Installs itself as the voice hook (speakers.js). Returns this. */
  install() {
    if (this.disposed || this.installed) return this;
    setVoicePlayer(this.play, this.stopHook);
    this.installed = true;
    return this;
  }

  /** settings.audio.dub (default on) and an audio context */
  get enabled() {
    const a = this.getAudio() ?? {};
    return !this.disposed && !!this.ctx && (a.dub ?? AUDIO_DEFAULTS.dub) !== false;
  }

  /** A line is playing now */
  get playing() { return !!this.sources[1] && !!this.ctx && this.ctx.currentTime < this.lineEnd; }

  /** Keeps the files of these folders (mission + its cutscenes) and fetches them; the others are dropped */
  preload(folders) {
    this.scope = new Set((Array.isArray(folders) ? folders : [folders]).filter((f) => typeof f === 'string' && f));
    for (const url of this.bytes.keys()) if (!this.scope.has(url.split('/').at(-2))) this.bytes.delete(url);
    if (this.index) this.#fetchScope();
    return this.ready;
  }

  /** The announcer speaks (Announcer onShow): a running line ducks under it for announcerDuckSec (announcer first) */
  onAnnounce() {
    if (!this.ctx || this.disposed) return;
    this.announceUntil = this.ctx.currentTime + this.cfg.announcerDuckSec;   // [C114 QA] a cut line leaves its duck alone
    if (!this.playing || !this.lineGain) return;
    const c = this.cfg, now = this.ctx.currentTime, g = this.lineGain.gain;
    g.cancelScheduledValues(now);
    g.setTargetAtTime(c.announcerDuck, now, c.duckRampSec);
    const back = now + c.announcerDuckSec;
    if (back < this.lineEnd) g.setTargetAtTime(1, back, c.duckRampSec);
  }

  /**
   * [C114 QA] Arena pause: the dub has its own output (not under ArenaAudio's master), so it fades to 0 with the arena's
   * pause fade and back to the settings volume on resume. While paused a voice preview that wakes the context stays silent.
   */
  setPaused(on) {
    const p = on === true;
    if (p === this.paused) return;
    this.paused = p;
    if (!this.volume || !this.ctx) return;
    const now = this.ctx.currentTime, g = this.volume.gain;
    try {
      g.cancelScheduledValues(now);
      g.setTargetAtTime(p ? 0 : this.targetVolume, now, ARENA_AUDIO.pauseFadeSeconds / 4);
    } catch { /* context closed */ }
  }

  /**
   * [C114 QA] Resolves when the index is loaded and the files of `folder` are fetched (dub off / no folder: at once), or
   * after `timeoutSec` at the latest (CAMPAIGN_VOICE.readyTimeoutSec). Never rejects. The intro cutscene waits for it.
   */
  whenReady(folder, timeoutSec = this.cfg.readyTimeoutSec) {
    const job = this.ready.then(() => {
      if (this.disposed || !this.enabled || !this.index) return null;
      const files = this.index.folders.get(folder);
      if (!files) return null;
      const jobs = [];
      for (const url of this.bytes.keys()) if (url.split('/').at(-2) === folder) jobs.push(this.bytes.get(url));
      return Promise.all(jobs);
    }).catch(() => null);
    let timer = 0;
    const limit = new Promise((r) => { timer = setTimeout(r, Math.max(0, timeoutSec) * 1000); });
    return Promise.race([job, limit]).then(() => { clearTimeout(timer); });
  }

  /** Stops the line playing (owner given = only a line that owner started; null = any) */
  stop(owner = null) {
    if (owner !== null && owner !== this.owner) return;
    this.token++;
    this.owner = null;
    this.#cut();
  }

  dispose() {
    if (this.disposed) return;
    this.stop();
    this.disposed = true;
    if (this.installed) {
      // the hook is emptied, unless another player took it meanwhile (a newer arena)
      const cur = setVoicePlayer(null);
      if (cur.play !== this.play) setVoicePlayer(cur.play, cur.stop);
      this.installed = false;
    }
    this.offSettings?.();
    this.offSettings = null;
    // [C114 QA] the nodes are disconnected after the stop fade (else the fade of stop() is cut off with a click)
    const nodes = this.nodes ?? [];
    setTimeout(() => { for (const n of nodes) n.disconnect(); }, (this.cfg.stopFadeSec + DISCONNECT_MARGIN_SEC) * 1000);
    this.nodes = null;
    this.radio = null;
    this.lineGain = this.volume = null;
    this.bytes.clear();
    this.scope.clear();
    this.ctx = null;
    this.audio = null;
  }

  // ---------------------------------------------------------------------------------------------------------- internals

  /** The hook: (key, { speaker, gender, owner }) -> seconds of the line (from the index) or null */
  #playLine(key, info) {
    this.stop();                                      // a new message cuts the previous line
    if (!this.enabled || typeof key !== 'string' || !this.index) return null;
    if (this.ctx.state !== 'running') return null;    // locked / paused: the subtitle alone
    const file = voiceFileId(key, info?.speaker, info?.gender, this.cfg);
    const folder = this.index.where.get(file);
    const clip = folder ? this.index.folders.get(folder).get(file) : 0;
    if (!folder || !(clip > 0)) { warnOnce(`no file for ${file}`, 'not in sounds/crew/dub/index.json'); return null; }
    const filter = this.#filterOf(info?.speaker, info?.gender);
    const R = filter ? this.cfg.filters[filter] : null;
    const total = R ? R.leadSec + clip + R.tailSec + R.click.seconds : clip;
    const url = this.#url(folder, file);
    const tk = this.token;
    this.owner = info?.owner ?? null;
    this.lineEnd = this.ctx.currentTime + total;      // provisional (decoding takes a moment)
    this.#bytes(url).then((data) => {
      if (tk !== this.token || this.disposed || !data) return null;
      return this.ctx.decodeAudioData(data.slice(0));   // decode detaches its buffer: a copy, the bytes stay
    }).then((buffer) => {
      if (!buffer || tk !== this.token || this.disposed) return;
      this.#start(buffer, R);
    }).catch((err) => warnOnce(`decode ${url}`, err?.message ?? err));
    return total;
  }

  /** voices.json filter of the speaker ('radio' | 'clean' | null = clean) */
  #filterOf(speaker, gender) {
    const c = this.cfg;
    const id = speaker === c.merc ? `${c.merc}_${c.genders.includes(gender) ? gender : c.defaultGender}` : speaker;
    const name = this.cast?.[id]?.filter ?? c.defaultFilter;
    return Object.prototype.hasOwnProperty.call(c.filters, name) ? (c.filters[name] ? name : null) : c.defaultFilter;
  }

  #url(folder, file) { return new URL(`${this.cfg.root}${folder}/${file}${this.index.ext}`, AUDIO_ROOT_URL).href; }

  /** Compressed bytes of a file (fetched once while its folder is in scope; outside the scope fetched and not kept) */
  #bytes(url) {
    let job = this.bytes.get(url);
    if (job) return job;
    job = fetch(url)
      .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.arrayBuffer(); })
      .catch((err) => { warnOnce(url, err?.message ?? err); this.bytes.delete(url); return null; });
    if (this.scope.has(url.split('/').at(-2))) this.bytes.set(url, job);
    return job;
  }

  /** Fetches every file of the scope's folders (only the voices the save needs: the mercenary's gender) */
  #fetchScope() {
    if (!this.index || !this.enabled) return;
    const c = this.cfg;
    let g = null;
    try { g = this.getGender() ?? null; } catch { /* no save: both voices */ }
    for (const folder of this.scope) {
      const files = this.index.folders.get(folder);
      if (!files) { warnOnce(`no folder ${folder}`, 'not in sounds/crew/dub/index.json'); continue; }
      for (const file of files.keys()) {
        const sfx = file.slice(-2);
        if (g && c.genders.some((x) => x !== g && sfx === `.${x}`)) continue;
        this.#bytes(this.#url(folder, file));
      }
    }
  }

  /** Starts a decoded line now: through the radio (clicks, hiss) or clean */
  #start(buffer, R) {
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const g = this.lineGain.gain;
    g.cancelScheduledValues(now);
    g.setValueAtTime(1, now);
    const src = this.sources;
    if (R) {
      const r = this.radio;
      const tVoice = now + R.leadSec;
      const tEnd = tVoice + buffer.duration;
      src[0] = this.#source(r.clickBuffer, r.clickIn, now, false);
      src[1] = this.#source(buffer, r.input, tVoice, false);
      src[2] = this.#source(r.noiseBuffer, r.noiseIn, now, true);
      src[2].stop(tEnd + R.tailSec);
      src[3] = this.#source(r.clickBuffer, r.clickIn, tEnd + R.tailSec, false);
      this.lineEnd = tEnd + R.tailSec + R.click.seconds;
    } else {
      src[1] = this.#source(buffer, this.lineGain, now, false);
      this.lineEnd = now + buffer.duration;
    }
    if (this.audio?.duckEffects) {
      this.audio.duckEffects(this.cfg.duckGain, (this.audio.alertTime ?? now) + (this.lineEnd - now));
      this.ducking = true;
    }
  }

  #source(buffer, target, at, loop) {
    const s = this.ctx.createBufferSource();
    s.buffer = buffer;
    s.loop = loop;
    s.connect(target);
    s.onended = () => s.disconnect();
    s.start(at);
    return s;
  }

  /** Stops the sources of the line (a short fade first) */
  #cut() {
    const src = this.sources;
    if (!this.ctx || !src.some(Boolean)) return;
    const now = this.ctx.currentTime;
    const fade = this.cfg.stopFadeSec;
    try {
      const g = this.lineGain.gain;
      g.cancelScheduledValues(now);
      g.setTargetAtTime(0, now, fade / 3);
    } catch { /* context closed */ }
    for (let i = 0; i < src.length; i++) {
      const s = src[i];
      if (!s) continue;
      try { s.stop(now + fade); } catch { /* already stopped / context closed */ }
      src[i] = null;
    }
    // [C114 QA] the effects come back at once (the duck was scheduled to the line's end) - unless the announcer speaks:
    // its own duck stays
    if (this.ducking && now < this.lineEnd && now >= this.announceUntil) {
      try { this.audio?.duckEffects?.(1, this.audio.alertTime ?? now); } catch { /* context closed */ }
    }
    this.ducking = false;
    this.lineEnd = 0;
  }

  /**
   * Volume = master x alerts x gain (settings.audio); while paused only the target is kept (the volume stays at 0).
   * Dubbing switched off = the line stops; switched on = the scope's files are fetched now.
   */
  #applySettings() {
    if (!this.volume) return;
    const a = this.getAudio() ?? {};
    const master = Number.isFinite(a.master) ? a.master : AUDIO_DEFAULTS.master;
    const alerts = Number.isFinite(a.alerts) ? a.alerts : AUDIO_DEFAULTS.alerts;
    this.targetVolume = master * alerts * this.cfg.gain;
    if (!this.paused) this.volume.gain.setTargetAtTime(this.targetVolume, this.ctx.currentTime, this.cfg.duckRampSec);
    const on = this.enabled;
    if (!on) this.stop();
    else if (!this.wasEnabled && this.index) this.#fetchScope();   // [C114 QA] no download while the dub is off
    this.wasEnabled = on;
  }

  /** The chain (made once): radio (hp -> lp -> soft clip, hiss, clicks) / clean -> line gain -> volume -> destination */
  #build() {
    const ctx = this.ctx;
    if (!ctx) return;
    const R = this.cfg.filters.radio;
    let seed = 0x5ee1c4e5;   // a tiny LCG for the noise buffers (made once)
    const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    const volume = ctx.createGain();
    const lineGain = ctx.createGain();
    lineGain.connect(volume);
    volume.connect(ctx.destination);
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = R.highpassHz; hp.Q.value = R.q;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = R.lowpassHz; lp.Q.value = R.q;
    const shaper = ctx.createWaveShaper(); shaper.curve = radioCurve(R.drive, R.shaperSamples);
    const noiseIn = ctx.createGain(); noiseIn.gain.value = R.noiseGain;
    const clickIn = ctx.createBiquadFilter(); clickIn.type = 'bandpass'; clickIn.frequency.value = R.click.freq; clickIn.Q.value = R.click.q;
    const clickOut = ctx.createGain(); clickOut.gain.value = R.click.gain;
    hp.connect(lp); lp.connect(shaper); shaper.connect(lineGain);
    noiseIn.connect(hp);
    clickIn.connect(clickOut); clickOut.connect(lineGain);
    this.radio = {
      input: hp, noiseIn, clickIn,
      noiseBuffer: noiseBuffer(ctx, R.noiseSeconds, false, rand),
      clickBuffer: noiseBuffer(ctx, R.click.seconds, true, rand),
    };
    this.lineGain = lineGain;
    this.volume = volume;
    this.nodes = [hp, lp, shaper, noiseIn, clickIn, clickOut, lineGain, volume];
    this.#applySettings();
  }
}
