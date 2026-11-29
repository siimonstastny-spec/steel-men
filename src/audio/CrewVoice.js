// Steel Men – [Z4] crew responses of the local player's units: respond('select' | 'move' | 'attack', unit).
// Lines, speakers and cooldowns are data (data/sounds.json → crew); files sounds/ + AUDIO.crewPath
// ('voice/crew/{speaker}/{line}_{n}.wav'). The speaker is fixed per unit (from its entity id – the crew's id inside a
// mech, so the same person keeps talking), the line variant never repeats twice in a row. One response at a time,
// cooldown per kind, silent while the Announcer speaks or waits, and an announcement that starts cuts the response.
// Setting settings.audio.unitVoices (false = silent, nothing preloaded). Audio only – never reads world.rng.
import { AUDIO, SETTINGS_DEFAULTS } from '../config.js';
import { getSettings } from '../core/Profile.js';
import { localTeam } from '../core/LocalPlayer.js';
import { playFile, stopFile, soundData, addPreloadSource, addDisposeHook, audioTime, isAudioRunning, isSoundMuted } from './Sound.js';
import { isAnnouncing, addAnnounceListener } from './Announcer.js';

let currentKey = null;          // playFile key of the response playing
let busyUntil = 0;              // audio time it ends
const lastUse = new Map();      // kind -> ms (performance.now, UI only) of its last response
const lastVariant = new Map();  // kind -> index of the last line variant
let eventBase = null;           // AUDIO.crewEvent + data crew.event (built once per data object)
let eventBaseFor = null;

function crewData() { return soundData()?.crew ?? null; }

/** Responses on: data crew.enabled and settings.audio.unitVoices */
export function unitVoicesEnabled() {
  const c = crewData();
  if (!c || c.enabled === false || !c.speakers?.length) return false;
  return (getSettings().audio?.unitVoices ?? SETTINGS_DEFAULTS.audio.unitVoices) !== false;
}

/** A unit with people inside: a crewed mech, a vehicle or a crew on foot */
function crewOf(unit) {
  if (!unit || unit.destroyed || unit.removed) return null;
  if (unit.isMech) return unit.crew ?? null;
  if (unit.isStructure) return null;
  return unit; // vehicles and crews speak themselves
}

function speakerOf(person, speakers) {
  const id = Math.abs(Math.trunc(person.eid ?? 0));
  return speakers[id % speakers.length];
}

function crewFile(speaker, line, n) {
  return AUDIO.crewPath.replace('{speaker}', speaker).replace('{line}', line).replace('{n}', String(n));
}

function base(c) {
  if (eventBaseFor !== c) { eventBase = { ...AUDIO.crewEvent, ...c.event }; eventBaseFor = c; }
  return eventBase;
}

/**
 * The crew of `unit` answers. @param {'select'|'move'|'attack'} kind @param {object} unit own unit
 * @returns {boolean} true = a response started. Never throws.
 */
export function respond(kind, unit) {
  try {
    if (!unitVoicesEnabled() || isSoundMuted() || !isAudioRunning() || isAnnouncing()) return false;
    if (!unit || unit.team !== localTeam()) return false;
    const person = crewOf(unit);
    if (!person) return false;
    const c = crewData();
    const L = c.lines?.[kind];
    if (!L || !(L.count > 0)) return false;
    const now = audioTime();
    if (now < busyUntil) return false;
    const nowMs = performance.now();
    const last = lastUse.get(kind);
    if (last !== undefined && nowMs - last < (L.cooldownMs ?? 0)) return false;
    let n = 0;
    if (L.count > 1) {
      n = Math.floor(Math.random() * (L.count - 1));
      const prev = lastVariant.get(kind);
      if (prev !== undefined && n >= prev) n++;
    }
    const speaker = speakerOf(person, c.speakers);
    const file = crewFile(speaker, L.line, n);
    const dur = playFile(file, file, base(c));
    if (!(dur > 0)) return false; // file still loading / missing: nothing said, no cooldown
    currentKey = file;
    busyUntil = now + dur;
    lastUse.set(kind, nowMs);
    lastVariant.set(kind, n);
    return true;
  } catch (err) {
    console.warn('[sound] crew response failed', kind, err);
    return false;
  }
}

/** First own unit of a list that has a crew (the one that answers for a group), else null */
export function speakerUnit(units) {
  const team = localTeam();
  for (let i = 0; i < units.length; i++) if (units[i]?.team === team && crewOf(units[i])) return units[i];
  return null;
}

/** Cuts the current response (an announcement has priority) */
function interrupt() {
  if (currentKey) stopFile(currentKey);
  currentKey = null;
  busyUntil = 0;
}

function reset() {
  interrupt();
  lastUse.clear();
  lastVariant.clear();
}

/** Every crew file (preloadSounds), only when responses are on */
function preloadFiles() {
  if (!unitVoicesEnabled()) return null;
  const c = crewData();
  const files = [];
  for (const speaker of c.speakers) {
    for (const kind of Object.keys(c.lines ?? {})) {
      const L = c.lines[kind];
      for (let n = 0; n < (L.count ?? 0); n++) files.push(crewFile(speaker, L.line, n));
    }
  }
  return files;
}

addAnnounceListener(interrupt);
addPreloadSource(preloadFiles);
addDisposeHook(reset);
