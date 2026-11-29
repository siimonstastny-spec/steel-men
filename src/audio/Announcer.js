// Steel Men – [Z1] announcements of the local player ("Base under attack", "Low power", allied ping …).
// announce(id, { position? }) – the id is a key of data/sounds.json → announcements:
//   { class: 'critical'|'warning'|'info'|'signal', cooldownMs?, earcon?: eventName, voice?: voiceLineId, duckGain? }
// The voice file is sounds/ + AUDIO.voicePath of the speaker in settings.audio.voice ('off' = earcon only).
// classes (data/sounds.json → announcementClasses) give the rank (higher jumps the queue), a default earcon and duckGain.
// Rules: one announcement at a time (earcon, then the optional voice), at most AUDIO.announcer.maxQueue waiting, the same
// id playing / waiting merges, cooldown per id, the effects bus is ducked while it plays. A position is remembered
// for the "jump to the last alert" key: lastAlertPosition(). Real time (performance.now, UI only) – never the simulation.
import { AUDIO } from '../config.js';
import { play, playVoice, soundData, duckEffects, audioTime, isAudioRunning, isSoundMuted, addDisposeHook } from './Sound.js';

const MS_PER_SEC = 1000;
const DEFAULT_CLASS = 'info';

/** One waiting announcement (pooled) */
class Entry {
  constructor() { this.id = null; this.def = null; this.rank = 0; }
}

const queue = [];
for (let i = 0; i < AUDIO.announcer.maxQueue; i++) queue.push(new Entry());
let queued = 0;
let currentId = null;        // playing announcement (null = idle)
let timer = null;            // setTimeout of the current announcement's end
const lastUse = new Map();   // id -> ms the id was last accepted (cooldown)
const lastPos = { x: 0, z: 0 };
let hasLastPos = false;
const voiceOpts = { delay: 0 }; // reused play() options of the voice
const startListeners = [];      // [Z4] addAnnounceListener
let busyUntil = 0;              // [Z4] audio time the current announcement ends (debug)

const nowMs = () => performance.now();

function definition(id) { return soundData()?.announcements?.[id] ?? null; }
function classOf(def) {
  const classes = soundData()?.announcementClasses;
  return classes?.[def.class] ?? classes?.[DEFAULT_CLASS] ?? null;
}

/** true when the id is an announcement of the data (BuildMenu uses it to pick announce vs play) */
export function isAnnouncement(id) { return Boolean(definition(id)); }

/**
 * Announces `id` (data/sounds.json → announcements). Never throws.
 * @param {string} id
 * @param {{position?: {x:number, z:number}}} [opts] place of the event (remembered for lastAlertPosition, also when
 *   the announcement itself is merged / on cooldown); the sound is heard everywhere
 * @returns {boolean} true = queued, playing or merged into the same waiting / playing one
 */
export function announce(id, opts) {
  try {
    const def = definition(id);
    if (!def) return false;
    const p = opts ? opts.position : null;
    if (p && Number.isFinite(p.x) && Number.isFinite(p.z)) { lastPos.x = p.x; lastPos.z = p.z; hasLastPos = true; }
    if (isSoundMuted()) return false;
    if (currentId === id) return true;
    for (let i = 0; i < queued; i++) if (queue[i].id === id) return true;
    const now = nowMs();
    const last = lastUse.get(id);
    if (last !== undefined && now - last < (def.cooldownMs ?? 0)) return false;
    if (!isAudioRunning()) return false; // before the first gesture: nothing is queued for later
    if (!enqueue(id, def, classOf(def)?.rank ?? 0)) return false;
    lastUse.set(id, now);
    if (currentId === null) next();
    return true;
  } catch (err) {
    console.warn('[sound] announce failed', id, err);
    return false;
  }
}

/** Sorted insert (rank desc, FIFO among equal ranks); a full queue drops its lowest entry if the new one ranks higher */
function enqueue(id, def, rank) {
  const max = queue.length;
  if (!max) return false;
  if (queued === max) {
    if (queue[max - 1].rank >= rank) return false;
    lastUse.delete(queue[max - 1].id); // the dropped announcement keeps no cooldown
    queued--;
  }
  const entry = queue[queued]; // spare object at the end
  let i = queued;
  while (i > 0 && queue[i - 1].rank < rank) { queue[i] = queue[i - 1]; i--; }
  queue[i] = entry;
  entry.id = id;
  entry.def = def;
  entry.rank = rank;
  queued++;
  return true;
}

function next() {
  if (queued === 0) { currentId = null; return; }
  const first = queue[0];
  const id = first.id, def = first.def;
  for (let i = 1; i < queued; i++) queue[i - 1] = queue[i];
  queue[queued - 1] = first;
  first.id = null; first.def = null;
  queued--;
  currentId = id;
  const A = AUDIO.announcer;
  const cls = classOf(def);
  const earcon = def.earcon ?? cls?.earcon ?? null;
  let total = 0;
  if (cls?.earconWithVoice === false && def.voice) {
    // [Z4] voice only; the earcon replaces it when the voice is off or its file is missing / not decoded yet
    voiceOpts.delay = 0;
    total = playVoice(def.voice, voiceOpts);
    if (!(total > 0) && earcon) total = play(earcon);
  } else {
    const earconSec = earcon ? play(earcon) : 0;
    total = earconSec;
    if (def.voice) {
      voiceOpts.delay = earconSec > 0 ? earconSec + A.voiceGapSec : 0;
      total = Math.max(total, playVoice(def.voice, voiceOpts)); // speaker from settings.audio.voice; returns delay + length
    }
  }
  for (let i = 0; i < startListeners.length; i++) {
    try { startListeners[i](id); } catch (err) { console.warn('[sound] announce listener failed', err); }
  }
  busyUntil = audioTime() + total;
  if (total > 0) duckEffects(def.duckGain ?? cls?.duckGain ?? A.duckGain, busyUntil);
  timer = setTimeout(onTimer, (Math.max(total, A.minDurationSec) + A.gapSec) * MS_PER_SEC);
}

/** [Z4] fn(id) is called when an announcement starts playing (CrewVoice stops its response) */
export function addAnnounceListener(fn) { if (typeof fn === 'function' && !startListeners.includes(fn)) startListeners.push(fn); }

/** [Z4] true while an announcement plays or waits (unit responses stay silent then) */
export function isAnnouncing() { return currentId !== null || queued > 0; }

function onTimer() {
  timer = null;
  currentId = null;
  try { next(); } catch (err) { console.warn('[sound] announcer failed', err); currentId = null; }
}

/** Place of the latest announcement that had one ({x, z}, shared object – copy it to keep), else null */
export function lastAlertPosition() { return hasLastPos ? lastPos : null; }

/** Drops the queue, the cooldowns and the remembered place (new match; also called by disposeAudio) */
export function clearAnnouncements() {
  if (timer !== null) { clearTimeout(timer); timer = null; }
  for (let i = 0; i < queue.length; i++) { queue[i].id = null; queue[i].def = null; }
  queued = 0;
  currentId = null;
  busyUntil = 0;
  lastUse.clear();
  hasLastPos = false;
}

/** Debug: { current, queued: [ids] } */
export function announcerState() {
  const ids = [];
  for (let i = 0; i < queued; i++) ids.push(queue[i].id);
  return { current: currentId, queued: ids, endsInSec: Math.max(0, busyUntil - audioTime()) };
}

addDisposeHook(clearAnnouncements);
