// Steel Men – [D3] dubbing of the campaign: mission dialogue lines (`dialogLine`) and the briefing (narrator + briefingDialog).
// Presentation only, outside the simulation: it reads data (data/campaign/voices.json, sounds/dub/<campaign>/index.json) and the
// scenario's events, never writes to the world. Lines of a mission are decoded when the briefing / mission opens (preloadFiles);
// a missing file or index never throws – the line just stays text and Sound.js reports the file (DevNotice shows it in a corner).
// Real time (setTimeout) only paces the briefing queue; the length of a dialogue line stays the simulation's `seconds`.
//   const voice = new CampaignVoice();
//   voice.load('mercury', 'M01');            // index + voices + preload of the mission's files (idempotent)
//   voice.playLine({ line: 'i1', speaker: 'ilja' });   // stops the previous line; no-op when dubbing is off
//   voice.playBriefing('mercury', 'M01', [{ id: 'b1', speaker: 'ilja' }, …]);   // narrator, then the lines one after another
//   voice.stop(); voice.dispose();
import { AUDIO, DUB, SCENARIO, SETTINGS_DEFAULTS } from '../config.js';
import { getSettings } from '../core/Profile.js';
import { playFile, stopFile, preloadFiles, reportMissingSound, duckEffects, audioTime, currentVoice, loadSounds, isAudioRunning, onAudioRunning } from './Sound.js';
import { installDevNotice } from '../ui/DevNotice.js';

const MS_PER_SEC = 1000;
const indexCache = new Map();   // campaignId -> Promise<object|null>
let voicesPromise = null;       // Promise<object|null>
const baseCache = new Map();    // radio filter + gain -> event base object (built once)

const campaignsBase = () => SCENARIO?.campaignsUrl ?? './data/campaign/';
const missionDir = (campaignId, missionId) => `${DUB.root}${campaignId}/${missionId}/`;
const lineFile = (campaignId, missionId, id) => `${missionDir(campaignId, missionId)}${id}${DUB.ext}`;
const briefingFile = (campaignId, missionId, voice) => lineFile(campaignId, missionId, DUB.briefingName.replace('{voice}', voice));

function fetchJson(url, reportAs) {
  return fetch(url)
    .then((res) => { if (!res.ok) throw new Error(`HTTP ${res.status}`); return res.json(); })
    .catch((err) => { reportMissingSound(reportAs, err?.message ?? String(err)); return null; });
}

function fetchIndex(campaignId) {
  let p = indexCache.get(campaignId);
  if (!p) {
    const file = `${DUB.root}${campaignId}/${DUB.indexFile}`;
    p = fetchJson(AUDIO.basePath + file, file).then((j) => { if (!j) indexCache.delete(campaignId); return j; }); // [UPR2] a failed fetch is retried
    indexCache.set(campaignId, p);
  }
  return p;
}

function fetchVoices() {
  const url = `${campaignsBase()}${DUB.voicesFile}`;
  voicesPromise ??= fetchJson(url, url).then((j) => { if (!j) voicesPromise = null; return j; }); // [UPR2] a failed fetch is retried
  return voicesPromise;
}

/**
 * Event base of a voices.json speaker: filter 'clean' = no radio, 'radio' (and unknown names) = the default radio preset;
 * gain = the speaker's volume over DUB.event.gain [Z7]
 */
function eventBase(filter, gain = 1) {
  const key = filter ?? DUB.filterRadio;
  const cacheKey = `${key}|${gain}`;
  let base = baseCache.get(cacheKey);
  if (!base) {
    const named = key !== DUB.filterRadio && key !== DUB.filterClean && AUDIO.radioPresets[key] ? key : true;
    base = { ...DUB.event, radio: key === DUB.filterClean ? false : named, gain: DUB.event.gain * gain };
    baseCache.set(cacheKey, base);
  }
  return base;
}

export class CampaignVoice {
  constructor() {
    installDevNotice(); // fallback: the page-wide missing-sound notice also exists when main.js did not install it
    this.mission = null;     // { campaignId, missionId, entry: index[missionId] | null, voices } once loaded
    this.loadedKey = null;
    this.ready = Promise.resolve();
    this.token = 0;          // bumped by every stop / new line: older async work gives up
    this.key = null;         // playFile key of the line playing
    this.timer = 0;          // briefing queue timer
    this.queue = null;       // briefing items still to play
    this.queueAt = 0;
    this.disposed = false;
    // [UPR2] before the first user gesture the AudioContext does not exist (a briefing opened right after a co-op reload): the line /
    // briefing queue is kept here and starts when the audio unlocks – as long as it was not stopped meanwhile (stop = window over)
    this.parkedLine = null;  // { payload, tk } dialogue line waiting for the unlock
    this.parkedQueue = 0;    // token of the briefing queue waiting for the unlock
    this.offRunning = onAudioRunning(() => this.#onUnlocked());
  }

  /** settings.audio.dub (default on) */
  enabled() { return !this.disposed && (getSettings().audio?.dub ?? SETTINGS_DEFAULTS.audio.dub) !== false; }

  /** Loads the index + cast of a mission and decodes its files (no-op while dubbing is off). Safe to call again. @returns {Promise<void>} */
  load(campaignId, missionId) {
    if (this.disposed || !campaignId || !missionId) return Promise.resolve();
    const key = `${campaignId}/${missionId}`;
    if (this.loadedKey === key) return this.ready;
    this.loadedKey = key;
    this.mission = null;
    this.ready = Promise.all([fetchIndex(campaignId), fetchVoices(), loadSounds()]).then(async ([index, voices]) => { // sounds.json first: currentVoice() needs it
      if (this.disposed || this.loadedKey !== key) return;
      if (!index) this.loadedKey = null; // [UPR2] the index failed to load (network): the next load() tries again, no silent campaign
      const entry = index?.[missionId] ?? null;
      this.mission = { campaignId, missionId, entry, voices: voices ?? {} };
      if (entry && this.enabled()) await preloadFiles(this.#files(this.mission)); // ready = decoded
    }).catch((err) => { console.warn('[dub] load failed', err); });
    return this.ready;
  }

  #files(m) {
    const files = [];
    const voice = currentVoice();
    for (const id of Object.keys(m.entry)) {
      if (id === DUB.briefingKey) { if (voice && m.entry[id]?.[voice] > 0) files.push(briefingFile(m.campaignId, m.missionId, voice)); }
      else files.push(lineFile(m.campaignId, m.missionId, id));
    }
    return files;
  }

  /** `dialogLine` payload ({ line, speaker, … }): stops what plays and speaks the line (async until the mission is loaded) */
  playLine(payload) {
    this.#halt();
    if (!payload?.line || !this.enabled()) return;
    const tk = this.token;
    this.ready.then(() => {
      if (tk !== this.token || this.disposed) return;
      if (!isAudioRunning()) { this.parkedLine = { payload, tk }; return; } // [UPR2] played by #onUnlocked while the line is still on screen
      this.#speak(payload.line, payload.speaker, tk);
    });
  }

  /**
   * Briefing: the narrator (settings.audio.voice; 'off' = no narration) reads the briefing text, then `lines` follow one after
   * another. @param {string} campaignId @param {string} missionId @param {{id: string, speaker?: string}[]} lines
   */
  playBriefing(campaignId, missionId, lines) {
    this.#halt();
    if (!this.enabled()) return;
    const tk = this.token;
    this.load(campaignId, missionId).then(() => {
      if (tk !== this.token || this.disposed || !this.mission) return;
      const items = [];
      if (currentVoice()) items.push({ narrator: true });
      for (const l of lines ?? []) if (l?.id) items.push({ id: l.id, speaker: l.speaker });
      this.queue = items;
      this.queueAt = 0;
      this.#next(tk);
    });
  }

  /** Stops the playing line / briefing at once (dialogEnd, skip, mission end, pause, leaving the screen) */
  stop() { this.#halt(); }

  dispose() {
    this.#halt();
    this.disposed = true;
    this.mission = null;
    this.offRunning?.();
    this.offRunning = null;
  }

  // ---------- internals ----------

  /** [UPR2] The AudioContext started running: speaks the parked dialogue line / continues the parked briefing queue */
  #onUnlocked() {
    if (this.disposed) return;
    const tk = this.token;
    const line = this.parkedLine;
    if (line) {
      this.parkedLine = null;
      if (line.tk === tk) this.#speak(line.payload.line, line.payload.speaker, tk);
    } else if (this.parkedQueue === tk && this.queue) {
      this.parkedQueue = 0;
      this.#next(tk);
    }
  }

  #halt() {
    this.token++;
    clearTimeout(this.timer);
    this.timer = 0;
    this.queue = null;
    this.parkedLine = null;
    this.parkedQueue = 0;
    if (this.key) { stopFile(this.key); this.key = null; }
  }

  async #next(tk) {
    while (this.queue && tk === this.token && this.queueAt < this.queue.length) {
      if (!isAudioRunning()) { this.parkedQueue = tk; return; } // [UPR2] locked: keep the queue position, #onUnlocked continues
      const item = this.queue[this.queueAt++];
      const sec = item.narrator ? await this.#speakNarrator(tk) : await this.#speak(item.id, item.speaker, tk);
      if (tk !== this.token) return; // stopped while the file decoded
      if (sec > 0) {
        this.timer = setTimeout(() => { this.timer = 0; this.#next(tk); }, (sec + DUB.queueGapSec) * MS_PER_SEC);
        return;
      }
    }
    if (tk === this.token) this.queue = null;
  }

  async #speakNarrator(tk) {
    const m = this.mission;
    const voice = currentVoice();
    if (!m?.entry || !voice) return 0;
    const file = briefingFile(m.campaignId, m.missionId, voice);
    if (!(m.entry[DUB.briefingKey]?.[voice] > 0)) { reportMissingSound(file, 'not in the dub index'); return 0; }
    return this.#play(file, eventBase(m.voices.narrator?.filter ?? DUB.filterClean, m.voices.narrator?.gain), tk);
  }

  /** @returns {Promise<number>} seconds the line plays, 0 = nothing (not dubbed, missing, audio locked, stopped meanwhile) */
  async #speak(id, speaker, tk) {
    const m = this.mission;
    if (!m?.entry) return 0; // mission without dubbing: silent, no notice
    const file = lineFile(m.campaignId, m.missionId, id);
    if (!(m.entry[id] > 0)) { reportMissingSound(file, 'not in the dub index'); return 0; }
    const cast = m.voices.characters?.[speaker];
    return this.#play(file, eventBase(cast?.filter, cast?.gain), tk);
  }

  /** Waits until this file is decoded (already cached = immediately), then plays it unless stopped meanwhile */
  async #play(file, base, tk) {
    await preloadFiles([file]);
    if (tk !== this.token || this.disposed) return 0;
    let sec = 0;
    try { sec = playFile(file, file, base); } catch (err) { console.warn('[dub] play failed', file, err); }
    if (!(sec > 0)) return 0;
    this.key = file;
    duckEffects(DUB.duckGain, audioTime() + sec);
    return sec;
  }
}
