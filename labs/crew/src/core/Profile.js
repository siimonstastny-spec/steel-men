// STEEL MEN: Crew - local player profile in localStorage (one key, PROFILE.storageKey = 'steelMenCrew.profile').
// Holds language, settings (key bindings, controls, audio, graphics, ui) shared by the device, and [C14] two pilot slots, each
// with its own progress (credits, parts, tier, missions, saved loadouts); [C18] cosmetics owned by the device (shared by the
// pilots). Cut down from the RTS Profile.js.
// Storage may be blocked or hold garbage: everything falls back to defaults, nothing throws.
import { PROFILE, SETTINGS_DEFAULTS, GRAPHICS, CONTROLS_DEFAULTS, CONTROLS_RANGES, GYRO_MODES, LEGS_MODES, AIM_ASSIST_LEVELS, AUDIO_RANGE, ARENA_MENU } from '../config.js';
import { LOADOUT_SLOTS, PROGRESS_DEFAULTS, PROGRESS_LIMITS } from '../config/loadout.js';   // [C6] player progress (until config.js re-exports it)
import { PILOT_DEFAULTS, PILOT_ERROR, PILOT_LIMITS } from '../config/pilots.js';               // [C14] pilots (until config.js re-exports it)
import { cleanCosmeticsShape, cleanCosmeticsState } from '../cosmetics/shape.js';             // [C18] cosmetics (shape only)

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
    allies: Number.isFinite(data?.allies) ? Math.round(clamp(data.allies, A.allies.min, A.allies.max)) : A.allies.default,   // [C26]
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

// ---------- player progress (pilot.progress: block C6, per pilot since block C14) ----------

const P = PROGRESS_LIMITS;
const validId = (v) => typeof v === 'string' && P.idPattern.test(v);
const count = (v, max) => (Number.isFinite(v) ? Math.round(clamp(v, 0, max)) : 0);

/** A saved loadout { faction, legs, torso, armL, armR, name?, cosmetics? } made valid in shape (the part ids are checked against
 *  the catalog where it is used: src/loadout/loadout.js repairLoadout; [C18] cosmetics { slot: id } against the cosmetics catalog:
 *  src/cosmetics/loadout.js repairCosmetics); null when its shape is wrong */
function cleanLoadoutRecord(d) {
  if (!isObject(d) || typeof d.faction !== 'string' || !P.factionPattern.test(d.faction)) return null;
  if (!LOADOUT_SLOTS.every((s) => validId(d[s]))) return null;
  const out = { faction: d.faction };
  for (const s of LOADOUT_SLOTS) out[s] = d[s];
  if (typeof d.name === 'string' && P.namePattern.test(d.name) && d.name.trim()) out.name = d.name.trim();
  const cosmetics = cleanCosmeticsShape(d.cosmetics);   // [C18] nothing worn = no key
  if (cosmetics) out.cosmetics = cosmetics;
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
    faction: typeof d.faction === 'string' && P.factionPattern.test(d.faction) ? d.faction : PROGRESS_DEFAULTS.faction,   // [C14] = the pilot's faction
    credits: Number.isFinite(d.credits) ? Math.round(clamp(d.credits, 0, P.maxCredits)) : PROGRESS_DEFAULTS.credits,
    tier: Number.isFinite(d.tier) ? Math.round(clamp(d.tier, 1, P.maxTier)) : PROGRESS_DEFAULTS.tier,
    owned,
    missions,
    slots,
    active: cleanLoadoutRecord(d.active),
    defense: { bestWave: count(d.defense?.bestWave, P.maxCount) },   // [C26] the pilot's highest Defense wave
  };
}

/** The loadout records of a pilot's progress always carry the pilot's faction (a fixed faction, block C14); parts that do not fit
 *  it any more are repaired where the catalog is known (ensureStarted, loadSlot of src/loadout/progress.js) */
function forceFaction(progress, faction) {
  progress.faction = faction;
  if (progress.active) progress.active.faction = faction;
  for (const s of progress.slots) if (s) s.faction = faction;
  return progress;
}

// ---------- pilots (profile.pilots, block C14) ----------
//
// profile.pilots = { active: 0 | 1, slots: [pilot | null, pilot | null] }
// pilot = { name, faction, xp, skills: { id: level }, progress }      (xp / skills: blocks C15 / C16)
// faction null = not known yet (only a pilot migrated from an old profile without any faction): setPilotFactions gives it the
// default faction of the data.

const PL = PILOT_LIMITS;
let factionRules = null;   // { ids: Set, fallback } from the catalog (setPilotFactions); null = only the shape of the id is checked

const knownFaction = (f) => typeof f === 'string' && P.factionPattern.test(f) && (!factionRules || factionRules.ids.has(f));

/** The trimmed name when it is a valid pilot name (2-16 letters incl. diacritics, digits, space, '-', '_'), else null */
export function cleanPilotName(v) {
  if (typeof v !== 'string') return null;
  const s = v.trim().replace(/\s+/g, ' ');
  return PL.namePattern.test(s) ? s : null;
}

function cleanSkills(d) {
  const out = {};
  if (!isObject(d)) return out;
  for (const [id, v] of Object.entries(d)) {
    if (Object.keys(out).length >= PL.maxSkills) break;
    if (PL.skillIdPattern.test(id) && Number.isFinite(v)) out[id] = count(v, PL.maxSkillLevel);
  }
  return out;
}

/** A pilot made valid, or null (no valid name, an unknown faction, not an object) */
function cleanPilot(d) {
  if (!isObject(d)) return null;
  const name = cleanPilotName(d.name);
  if (!name) return null;
  const faction = d.faction === null ? null : (knownFaction(d.faction) ? d.faction : undefined);
  if (faction === undefined) return null;
  const progress = cleanProgress(d.progress);
  if (faction) forceFaction(progress, faction);
  return { name, faction, xp: count(d.xp, PL.maxXp), skills: cleanSkills(d.skills), progress };
}

/** { active, slots } made valid; `active` pointing at an empty slot moves to the other slot, or 0 */
function cleanPilots(d) {
  const src = isObject(d) && Array.isArray(d.slots) ? d.slots : [];
  const slots = Array.from({ length: PL.slots }, (_, i) => cleanPilot(src[i]));
  let active = Number.isInteger(d?.active) && d.active >= 0 && d.active < PL.slots ? d.active : 0;
  if (!slots[active]) {
    const other = slots.findIndex(Boolean);
    active = other >= 0 ? other : 0;
  }
  return { active, slots };
}

/** An old profile (block C6: profile.progress, no pilots) -> pilot 'Pilot 1' in slot 0 with that progress; nothing when the
 *  progress was never started (a new player chooses a pilot) */
function migrateProgress(raw) {
  if (!isObject(raw) || raw.initialized !== true) return cleanPilots(null);
  const records = [raw.active, ...(Array.isArray(raw.slots) ? raw.slots : [])];
  const faction = records.map((r) => r?.faction).find(knownFaction) ?? factionRules?.fallback ?? null;
  return cleanPilots({ active: 0, slots: [{ name: PL.migratedName, faction, ...clone(PILOT_DEFAULTS), progress: raw }] });
}

const pilotListeners = new Set();
const progressListeners = new Set();
let detached = null;       // progress used while there is no pilot (first run before a pilot is made): never saved

const activePilotOf = (p = getProfile()) => p.pilots.slots[p.pilots.active] ?? null;

function notifyPilots() { const pilots = getProfile().pilots; for (const fn of pilotListeners) fn(pilots); }
function notifyProgress() { const progress = getProgress(); for (const fn of progressListeners) fn(progress); }

/** Pilots (live object, read only): { active, slots: [pilot | null, pilot | null] } */
export const getPilots = () => getProfile().pilots;

/** The active pilot (live object, read only) or null when there is none */
export const getActivePilot = () => activePilotOf();

/** Makes slot i the active pilot (only an occupied slot); true when it is active now */
export function setActivePilot(i) {
  const p = getProfile();
  if (!Number.isInteger(i) || !p.pilots.slots[i]) return false;
  if (p.pilots.active !== i) {
    p.pilots.active = i;
    persist();
    notifyPilots();
    notifyProgress();
  }
  return true;
}

/**
 * New pilot in an empty slot i: { name, faction } (faction = a known faction id). It becomes the active pilot; its progress is
 * new (apply the start kit with ensureStarted(progress, catalog, faction) of src/loadout/progress.js). -> { ok, code }
 * (code: PILOT_ERROR slot | name | faction)
 */
export function createPilot(i, { name, faction } = {}) {
  const p = getProfile();
  if (!Number.isInteger(i) || i < 0 || i >= PL.slots || p.pilots.slots[i]) return { ok: false, code: PILOT_ERROR.SLOT };
  const clean = cleanPilotName(name);
  if (!clean) return { ok: false, code: PILOT_ERROR.NAME };
  if (!knownFaction(faction)) return { ok: false, code: PILOT_ERROR.FACTION };
  p.pilots.slots[i] = { name: clean, faction, ...clone(PILOT_DEFAULTS), progress: forceFaction(cleanProgress(null), faction) };
  p.pilots.active = i;
  persist();
  notifyPilots();
  notifyProgress();
  return { ok: true, code: null };
}

/** Clears slot i completely (credits, parts, XP, skills, missions); the active pilot moves to the other slot when it was this one */
export function resetPilot(i) {
  const p = getProfile();
  if (!Number.isInteger(i) || i < 0 || i >= PL.slots) return false;
  p.pilots = cleanPilots({ active: p.pilots.active, slots: p.pilots.slots.map((s, k) => (k === i ? null : s)) });
  detached = null;
  persist();
  notifyPilots();
  notifyProgress();
  return true;
}

/**
 * Changes the active pilot (name, xp, skills, progress): `change(draft)` gets a copy to modify (or return a replacement pilot);
 * the faction stays, an invalid name keeps the old one, the rest is cleaned. Returns whatever `change` returned
 * (undefined without an active pilot: nothing changes).
 */
export function updatePilot(change) {
  const p = getProfile();
  const pilot = activePilotOf(p);
  if (!pilot) return undefined;
  const draft = clone(pilot);
  const result = change(draft);
  const next = isObject(result) && 'name' in result && 'progress' in result ? result : draft;
  const faction = pilot.faction ?? (knownFaction(next.faction) ? next.faction : null);
  p.pilots.slots[p.pilots.active] = cleanPilot({ ...next, name: cleanPilotName(next.name) ? next.name : pilot.name, faction });
  persist();
  notifyPilots();
  notifyProgress();
  return result;
}

/** Calls fn(pilots) after every pilot change (create, reset, switch, updatePilot); returns an unsubscribe function */
export function onPilotChange(fn) {
  pilotListeners.add(fn);
  return () => pilotListeners.delete(fn);
}

/**
 * The faction ids of the data (catalog.factionIds) and the default faction (data/loadout.json start.faction): from now on a pilot
 * of an unknown faction is dropped, a migrated pilot without a faction gets the default. Call once the catalog is loaded.
 */
export function setPilotFactions(ids, fallback) {
  const list = Array.isArray(ids) ? ids.filter((f) => typeof f === 'string' && P.factionPattern.test(f)) : [];
  if (list.length === 0) return;
  factionRules = { ids: new Set(list), fallback: list.includes(fallback) ? fallback : list[0] };
  const p = getProfile();
  const before = JSON.stringify(p.pilots);
  const assign = (s) => ({ ...s, faction: knownFaction(s.progress?.faction) ? s.progress.faction : factionRules.fallback });
  p.pilots = cleanPilots({ ...p.pilots, slots: p.pilots.slots.map((s) => (s && s.faction === null ? assign(s) : s)) });
  if (JSON.stringify(p.pilots) === before) return;
  persist();
  notifyPilots();
  notifyProgress();
}

/** Progress of the active pilot (live object - change it with updateProgress):
 *  { initialized, faction, credits, tier, owned[], missions{}, slots[3], active }. Without a pilot: an unsaved new progress. */
export const getProgress = () => activePilotOf()?.progress ?? (detached ??= cleanProgress(null));

/**
 * Changes the progress of the active pilot: `change(draft)` gets a copy to modify (or return a replacement), the result is cleaned
 * (its loadouts keep the pilot's faction), saved and the progress listeners are called. Returns whatever `change` returned (e.g. the
 * result of buyPart from src/loadout/progress.js). Without a pilot the change goes to the unsaved progress.
 */
export function updateProgress(change) {
  const pilot = activePilotOf();
  const draft = clone(getProgress());
  const result = change(draft);
  const next = cleanProgress(isObject(result) && 'credits' in result && 'owned' in result ? result : draft);
  if (pilot) {
    pilot.progress = pilot.faction ? forceFaction(next, pilot.faction) : next;
    persist();
  } else {
    detached = next;
  }
  notifyProgress();
  return result;
}

/** Calls fn(progress) after every change of the active progress (also when the active pilot changes); returns an unsubscribe function */
export function onProgressChange(fn) {
  progressListeners.add(fn);
  return () => progressListeners.delete(fn);
}

/** The active pilot back to a new player (credits, parts, missions, saved loadouts; name, faction, XP stay); the start kit is
 *  applied again by the hangar (ensureStarted) */
export function resetProgress() {
  const pilot = activePilotOf();
  const fresh = cleanProgress(null);
  if (pilot) {
    pilot.progress = pilot.faction ? forceFaction(fresh, pilot.faction) : fresh;
    persist();
  } else {
    detached = fresh;
  }
  notifyProgress();
}

// ---------- cosmetics (profile.cosmetics, block C18) ----------
//
// profile.cosmetics = { owned: [id] } - owned by the device, shared by both pilots; resetting a pilot does not touch it.
// What a loadout wears is loadout.cosmetics (pilot progress). Ids are checked against data/cosmetics.json where it is used.

const cosmeticsListeners = new Set();

/** Cosmetics of the device (live object, read only - change it with updateCosmetics): { owned: [id] } */
export const getCosmetics = () => getProfile().cosmetics;

/**
 * Changes profile.cosmetics: `change(draft)` gets a copy to modify (e.g. acquireCosmetic of src/cosmetics/shop.js), the result
 * is cleaned, saved and the listeners are called. Returns whatever `change` returned.
 */
export function updateCosmetics(change) {
  const p = getProfile();
  const draft = clone(p.cosmetics);
  const result = change(draft);
  p.cosmetics = cleanCosmeticsState(draft);
  persist();
  for (const fn of cosmeticsListeners) fn(p.cosmetics);
  return result;
}

/** Calls fn(cosmetics) after every change of profile.cosmetics; returns an unsubscribe function */
export function onCosmeticsChange(fn) {
  cosmeticsListeners.add(fn);
  return () => cosmeticsListeners.delete(fn);
}

/** Forgets the in-memory profile and reads the storage again (a reload without reloading the page: tests) */
export function reloadProfile() {
  cache = null;
  detached = null;
  return getProfile();
}

// ---------- load / save ----------

function defaults() {
  return { version: PROFILE.version, settings: clone(SETTINGS_DEFAULTS), pilots: cleanPilots(null), cosmetics: cleanCosmeticsState(null) };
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
    // [C14] pilots; an old profile (block C6) has only `progress`: it becomes pilot 1 (the old key is gone with the next save)
    profile.pilots = isObject(stored.pilots) ? cleanPilots(stored.pilots) : migrateProgress(stored.progress);
    profile.cosmetics = cleanCosmeticsState(stored.cosmetics);   // [C18] owned by the device, outside the pilots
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
