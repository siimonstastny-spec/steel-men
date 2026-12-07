// STEEL MEN: Crew - local player profile in localStorage (one key, PROFILE.storageKey = 'steelMenCrew.profile').
// Holds language, settings (key bindings, controls, audio, graphics, ui). Cut down from the RTS Profile.js.
// Storage may be blocked or hold garbage: everything falls back to defaults, nothing throws.
import { PROFILE, SETTINGS_DEFAULTS, GRAPHICS, CONTROLS_DEFAULTS, CONTROLS_RANGES, GYRO_MODES, LEGS_MODES, AIM_ASSIST_LEVELS, AUDIO_RANGE, ARENA_MENU } from '../config.js';
import { LOADOUT_SLOTS, PROGRESS_DEFAULTS, PROGRESS_LIMITS } from '../config/loadout.js';   // [C6] player progress (until config.js re-exports it)

const clone = (v) => JSON.parse(JSON.stringify(v));
const isObject = (v) => v && typeof v === 'object' && !Array.isArray(v);

/** Deep merge of plain objects; arrays and primitives are replaced, unknown keys of `base` are kept */
function merge(base, patch) {
  if (!isObject(base) || !isObject(patch)) return clone(patch);
  const out = { ...base };
  for (const [k, v] of Object.entries(patch)) out[k] = isObject(v) && isObject(base[k]) ? merge(base[k], v) : clone(v);
  return out;
}

/** Keeps only keys known in `defaults`, and only values of the same type (stale or hand-edited data is dropped) */
function sanitize(defaults, data) {
  if (!isObject(defaults)) return typeof data === typeof defaults || defaults === null ? data : defaults;
  const out = {};
  for (const [k, def] of Object.entries(defaults)) {
    if (k === 'keybindings') out[k] = isObject(data?.[k]) ? data[k] : {}; // free-form: validated by the key bindings module
    else out[k] = isObject(def) ? sanitize(def, data?.[k]) : (typeof data?.[k] === typeof def || (def === null && typeof data?.[k] === 'string') ? data[k] : def);
  }
  return out;
}

const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

// ---------- controls ----------

/** settings.controls made valid: numbers clamped to CONTROLS_RANGES, an unknown gyro mode = the default */
function cleanControls(data) {
  const out = sanitize(CONTROLS_DEFAULTS, data);
  for (const [k, r] of Object.entries(CONTROLS_RANGES)) out[k] = Number.isFinite(out[k]) ? clamp(out[k], r.min, r.max) : CONTROLS_DEFAULTS[k];
  if (!GYRO_MODES.includes(out.gyroMode)) out.gyroMode = CONTROLS_DEFAULTS.gyroMode;
  if (!LEGS_MODES.includes(out.legsMode)) out.legsMode = CONTROLS_DEFAULTS.legsMode; // [C3] leg control mode
  if (!AIM_ASSIST_LEVELS.includes(out.aimAssist)) out.aimAssist = CONTROLS_DEFAULTS.aimAssist; // [C8] aim assist level
  return out;
}

/** Controls in effect (a fresh, complete, clamped object) - this is what the arena gets as settings.controls */
export const getControls = (settings = getSettings()) => cleanControls(settings?.controls);

function cleanAudio(data) {
  const out = sanitize(SETTINGS_DEFAULTS.audio, data);
  for (const k of Object.keys(out)) out[k] = Number.isFinite(out[k]) ? clamp(out[k], AUDIO_RANGE.min, AUDIO_RANGE.max) : SETTINGS_DEFAULTS.audio[k];
  return out;
}

// ---------- battle setup (settings.arena) ----------

/** settings.arena made valid: unknown mode / difficulty = the default, enemies an integer within ARENA_MENU.enemies */
function cleanArena(data) {
  const A = ARENA_MENU;
  const enemies = Number.isFinite(data?.enemies) ? Math.round(clamp(data.enemies, A.enemies.min, A.enemies.max)) : A.enemies.default;
  return {
    mode: A.modes.includes(data?.mode) ? data.mode : A.defaultMode,
    enemies,
    difficulty: A.difficulties.includes(data?.difficulty) ? data.difficulty : A.defaultDifficulty,
  };
}

/** Battle setup in effect: { mode: 'duel' | 'targets', enemies, difficulty } (a fresh, valid object) */
export const getArenaSetup = (settings = getSettings()) => cleanArena(settings?.arena);

/** Saves a change of the battle setup ({ mode?, enemies?, difficulty? }); invalid values are replaced by valid ones */
export function saveArenaSetup(patch) {
  updateSettings({ arena: cleanArena({ ...getArenaSetup(), ...patch }) });
}

// ---------- graphics (quality preset + advanced options) ----------

const ADV_KEYS = Object.keys(GRAPHICS.advanced);

/** The advanced options of a preset (a fresh object), unknown id = Full */
export function graphicsPresetOptions(id) {
  const p = GRAPHICS.presets[id] ?? GRAPHICS.presets.full;
  return Object.fromEntries(ADV_KEYS.map((k) => [k, p[k]]));
}

/** Preset id whose options equal `advanced`, or GRAPHICS.customQuality when none does */
export function graphicsPresetOf(advanced) {
  return GRAPHICS.qualities.find((q) => ADV_KEYS.every((k) => advanced[k] === GRAPHICS.presets[q][k])) ?? GRAPHICS.customQuality;
}

/** Valid advanced options: every key present, a value outside the allowed choices falls back to `fallback` (Full by default) */
function cleanAdvanced(data, fallback = graphicsPresetOptions('full')) {
  return Object.fromEntries(ADV_KEYS.map((k) => {
    const spec = GRAPHICS.advanced[k];
    const v = data?.[k];
    const ok = spec.type === 'boolean' ? typeof v === 'boolean' : spec.values.includes(v);
    return [k, ok ? v : fallback[k]];
  }));
}

/** Settings graphics group made consistent; `quality` is always derived from the options ('custom' when they match no preset) */
function normalizeGraphics(g) {
  const legacy = GRAPHICS.qualities.includes(g?.quality) ? g.quality : 'full';
  const advanced = cleanAdvanced(g?.advanced, graphicsPresetOptions(legacy));
  return { quality: graphicsPresetOf(advanced), version: GRAPHICS.settingsVersion, advanced };
}

/** Advanced graphics options in effect (the same shape as a GRAPHICS preset); allocates - never call it per frame
 *  (Graphics.js keeps a cached copy for the frame loop) */
export const getGraphicsOptions = (graphics = getSettings().graphics) => cleanAdvanced(graphics?.advanced);

// The profile had no graphics settings when it was loaded (first run): Graphics.js picks the preset from the device,
// saves it and calls finishGraphicsFirstRun. Kept in memory, so a save of another setting before that does not lose it.
let graphicsFirstRun = false;
export function isGraphicsFirstRun() { getProfile(); return graphicsFirstRun; }
export function finishGraphicsFirstRun() { graphicsFirstRun = false; }

// ---------- player progress (profile.progress, block C6) ----------

const P = PROGRESS_LIMITS;
const validId = (v) => typeof v === 'string' && P.idPattern.test(v);
const count = (v, max) => (Number.isFinite(v) ? Math.round(clamp(v, 0, max)) : 0);

/** A saved loadout { faction, legs, torso, armL, armR, name? } made valid in shape (the part ids are checked against the catalog
 *  where it is used: src/loadout/loadout.js repairLoadout); null when its shape is wrong */
function cleanLoadoutRecord(d) {
  if (!isObject(d) || typeof d.faction !== 'string' || !P.factionPattern.test(d.faction)) return null;
  if (!LOADOUT_SLOTS.every((s) => validId(d[s]))) return null;
  const out = { faction: d.faction };
  for (const s of LOADOUT_SLOTS) out[s] = d[s];
  if (typeof d.name === 'string' && P.namePattern.test(d.name) && d.name.trim()) out.name = d.name.trim();
  return out;
}

function cleanMissionRecord(d) {
  if (!isObject(d)) return null;
  return {
    done: d.done === true,
    plays: count(d.plays, P.maxCount),
    wins: count(d.wins, P.maxCount),
    bestSeconds: Number.isFinite(d.bestSeconds) && d.bestSeconds > 0 ? Math.round(Math.min(d.bestSeconds, P.maxCount) * 10) / 10 : 0,
  };
}

/** progress made valid: credits / tier clamped, owned = unique valid ids, mission records and saved slots cleaned, missing = defaults */
function cleanProgress(data) {
  const d = isObject(data) ? data : {};
  const owned = [...new Set(Array.isArray(d.owned) ? d.owned.filter(validId) : [])].slice(0, P.maxOwned);
  const missions = {};
  if (isObject(d.missions)) {
    for (const [id, rec] of Object.entries(d.missions).slice(0, P.maxMissions)) {
      const r = validId(id) ? cleanMissionRecord(rec) : null;
      if (r) missions[id] = r;
    }
  }
  const slots = Array.from({ length: P.saveSlots }, (_, i) => cleanLoadoutRecord(Array.isArray(d.slots) ? d.slots[i] : null));
  return {
    initialized: d.initialized === true,
    credits: Number.isFinite(d.credits) ? Math.round(clamp(d.credits, 0, P.maxCredits)) : PROGRESS_DEFAULTS.credits,
    tier: Number.isFinite(d.tier) ? Math.round(clamp(d.tier, 1, P.maxTier)) : PROGRESS_DEFAULTS.tier,
    owned,
    missions,
    slots,
    active: cleanLoadoutRecord(d.active),
  };
}

const progressListeners = new Set();

/** Player progress (live object - change it with updateProgress): { initialized, credits, tier, owned[], missions{}, slots[3], active } */
export const getProgress = () => getProfile().progress;

/**
 * Changes the progress: `change(draft)` gets a copy to modify (or return a replacement), the result is cleaned, saved and the
 * progress listeners are called. Returns whatever `change` returned (e.g. the result of buyPart from src/loadout/progress.js).
 */
export function updateProgress(change) {
  const p = getProfile();
  const draft = clone(p.progress);
  const result = change(draft);
  p.progress = cleanProgress(isObject(result) && 'credits' in result && 'owned' in result ? result : draft);
  persist();
  for (const fn of progressListeners) fn(p.progress);
  return result;
}

/** Calls fn(progress) after every progress change; returns an unsubscribe function */
export function onProgressChange(fn) {
  progressListeners.add(fn);
  return () => progressListeners.delete(fn);
}

/** Back to a new player (credits, parts, missions, saved loadouts); the start state is applied again by the hangar */
export function resetProgress() {
  const p = getProfile();
  p.progress = cleanProgress(null);
  persist();
  for (const fn of progressListeners) fn(p.progress);
}

/** Forgets the in-memory profile and reads the storage again (a reload without reloading the page: tests) */
export function reloadProfile() {
  cache = null;
  return getProfile();
}

// ---------- load / save ----------

function defaults() {
  return { version: PROFILE.version, settings: clone(SETTINGS_DEFAULTS), progress: cleanProgress(null) };
}

function readStorage(key) {
  try {
    const data = JSON.parse(localStorage.getItem(key));
    return isObject(data) ? data : null;
  } catch {
    return null;
  }
}

let cache = null;
const listeners = new Set();

function load() {
  const stored = readStorage(PROFILE.storageKey);
  const profile = defaults();
  graphicsFirstRun = !(stored && isObject(stored.settings) && isObject(stored.settings.graphics));
  if (stored) {
    const s = isObject(stored.settings) ? stored.settings : null;
    profile.settings = sanitize(SETTINGS_DEFAULTS, s);
    profile.settings.graphics = normalizeGraphics(s?.graphics);
    profile.settings.controls = cleanControls(s?.controls);
    profile.settings.audio = cleanAudio(s?.audio);
    profile.settings.arena = cleanArena(s?.arena);
    profile.progress = cleanProgress(stored.progress);
  }
  return profile;
}

function persist() {
  try {
    localStorage.setItem(PROFILE.storageKey, JSON.stringify(cache));
  } catch { /* storage unavailable - settings just won't survive a reload */ }
}

/** The whole profile (live object - change it through the functions below) */
export function getProfile() {
  cache ??= load();
  return cache;
}

/** Player settings (live object) */
export const getSettings = () => getProfile().settings;

/** Merges a patch into the settings (e.g. { audio: { master: 0.5 } }), saves, notifies listeners */
export function updateSettings(patch) {
  const p = getProfile();
  p.settings = merge(p.settings, patch);
  persist();
  for (const fn of listeners) fn(p.settings, patch);
  return p.settings;
}

/** Replaces a whole settings key (used for keybindings, where merging would keep removed actions) */
export function replaceSetting(key, value) {
  const p = getProfile();
  p.settings = { ...p.settings, [key]: clone(value) };
  persist();
  for (const fn of listeners) fn(p.settings, { [key]: value });
}

/** Calls fn(settings, patch) after every settings change; returns an unsubscribe function */
export function onSettingsChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Resets one settings group (or all with no argument) to defaults */
export function resetSettings(key) {
  updateSettings(key ? { [key]: clone(SETTINGS_DEFAULTS[key]) } : clone(SETTINGS_DEFAULTS));
  if (!key || key === 'keybindings') replaceSetting('keybindings', {});
}
