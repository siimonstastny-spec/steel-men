// Steel Men – local player profile in localStorage (one key, PROFILE.storageKey).
// Holds nickname, language, settings (keys, mouse, audio, graphics, ui) and the last new-game choice.
// Storage may be blocked or hold garbage: everything falls back to defaults, nothing throws.
import { PROFILE, SETTINGS_DEFAULTS, ORE_MULTIPLIER, GRAPHICS, LOBBY } from '../config.js';
import { cleanAvatarImage } from './PlayerLabels.js';
import { progress } from './CampaignProgress.js'; // [UPR2b] tutorial default = mission not won yet
import { normalizeRaceIds } from '../data/FactionIds.js'; // [FN1] old faction letters of the last new-game choice

// [C1-3] favourite team colour ('#rrggbb', '' = none); default SETTINGS_DEFAULTS.favoriteColor in config.js
const FAVORITE_COLOR_RE = /^#[0-9a-f]{6}$/i;
const cleanFavoriteColor = (c) => (typeof c === 'string' && FAVORITE_COLOR_RE.test(c) ? c.toLowerCase() : '');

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
    if (k === 'keybindings') out[k] = isObject(data?.[k]) ? data[k] : {}; // free-form: validated by the Settings screen
    else out[k] = isObject(def) ? sanitize(def, data?.[k]) : (typeof data?.[k] === typeof def || (def === null && typeof data?.[k] === 'string') ? data[k] : def);
  }
  return out;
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

/** Settings graphics group made consistent: an old profile (only `quality`) takes over that preset's options;
 *  `quality` is always derived from the options, so it is 'custom' when they match no preset.
 *  [GFX1] a profile saved before an option existed (maxRenderResolution, fpsCap, antialias, effectDensity) gets that option
 *  from its saved preset (custom → Full), so a saved Medium / Reduced stays Medium / Reduced.
 *  [GFX3] a group without `version` (released GFX1, development GFX2) is migrated once: fpsCap 60 / 'auto' → 0 (Unlimited),
 *  dynamicResolution → off, the GFX2 flag `auto` dropped – so a player on a preset of the released version is on that preset
 *  again, not on "Custom". A value the player chose on purpose (30, 120) stays. */
function normalizeGraphics(g) {
  const legacy = GRAPHICS.qualities.includes(g?.quality) ? g.quality : 'full';
  const migrate = isObject(g) && g.version !== GRAPHICS.settingsVersion;
  const advanced = cleanAdvanced(g?.advanced, graphicsPresetOptions(legacy));
  if (migrate) {
    if (GRAPHICS.legacyFpsCaps.includes(g?.advanced?.fpsCap)) advanced.fpsCap = graphicsPresetOptions(legacy).fpsCap;
    advanced.dynamicResolution = graphicsPresetOptions(legacy).dynamicResolution;
  }
  return { quality: graphicsPresetOf(advanced), version: GRAPHICS.settingsVersion, advanced };
}

/** Advanced graphics options in effect (the same shape as a GRAPHICS preset); allocates – never call it per frame
 *  (Graphics.js keeps a cached copy for the frame loop) */
export const getGraphicsOptions = (graphics = getSettings().graphics) => cleanAdvanced(graphics?.advanced);

// [GFX2] the profile had no graphics settings when it was loaded (first run): Graphics.js picks the preset from the device,
// saves it and calls finishGraphicsFirstRun. Kept in memory, so a save of another setting before that does not lose it.
let graphicsFirstRun = false;
export function isGraphicsFirstRun() { getProfile(); return graphicsFirstRun; }
export function finishGraphicsFirstRun() { graphicsFirstRun = false; }

/** [GFX3] true until the main-menu offer of the graphics test was dealt with (Run or Later; the Settings button stays) */
export const isGraphicsTestOfferDue = () => getSettings().graphicsTest?.offered !== true;
/** [GFX3] The offer of the graphics test was dealt with: never offered again (saved) */
export function markGraphicsTestOffered() {
  if (isGraphicsTestOfferDue()) updateSettings({ graphicsTest: { offered: true } });
}

// [GFX3] While a graphics test runs (state in sessionStorage, GRAPHICS.benchmark.sessionKey, field `override` = { quality, advanced }
// of the preset under test) the profile shows that preset to the whole game – the renderer is created with it – but is never
// SAVED with it: persist() writes the real graphics group (kept here). When the test ends the override is gone and the next
// page load reads the saved graphics again; a tab closed in the middle of the test loses nothing.
let testActive = false;
let testSavedGraphics = null;
function readTestOverride() {
  try {
    const state = JSON.parse(sessionStorage.getItem(GRAPHICS.benchmark.sessionKey));
    return isObject(state?.override) ? state.override : null;
  } catch { return null; }
}

function defaults() {
  return { version: PROFILE.version, settings: clone(SETTINGS_DEFAULTS), newGame: null, tutorials: {}, tutorialsOff: false };
}

// [UPR2b] the player's own tutorial choice per mission (briefing switch): { '<campaignId>/<missionId>': { on, doneAt } }.
// doneAt = CampaignProgress done[mission].at when the choice was made (-1 = not won then); a later win changes `at`, so the
// choice expires and the tutorial is off again ("tutorial only the first time").
const TUTORIAL_KEY_RE = /^[\w-]{1,32}\/[\w-]{1,32}$/;
const NOT_WON = -1;
function cleanTutorials(raw) {
  const out = {};
  if (!isObject(raw)) return out;
  for (const [k, v] of Object.entries(raw)) {
    if (TUTORIAL_KEY_RE.test(k) && isObject(v) && typeof v.on === 'boolean' && Number.isFinite(v.doneAt)) out[k] = { on: v.on, doneAt: v.doneAt };
  }
  return out;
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
  let stored = readStorage(PROFILE.storageKey);
  if (!stored) {
    // Game renamed: take over the whole profile saved under the old key (the old key is kept)
    stored = readStorage(PROFILE.legacyProfileKey);
    if (stored) {
      try { localStorage.setItem(PROFILE.storageKey, JSON.stringify(stored)); } catch { /* storage unavailable */ }
    }
  }
  const profile = defaults();
  graphicsFirstRun = !(stored && isObject(stored.settings) && isObject(stored.settings.graphics)); // [GFX2]
  if (stored) {
    profile.settings = sanitize(SETTINGS_DEFAULTS, stored.settings);
    profile.settings.avatar = cleanAvatarImage(profile.settings.avatar); // [UISMALL] hand-edited garbage becomes the silhouette
    profile.settings.favoriteColor = cleanFavoriteColor(profile.settings.favoriteColor); // [C1-3]
    profile.settings.graphics = normalizeGraphics(isObject(stored.settings) ? stored.settings.graphics : null); // old profiles: only `quality`
    // [GFX3] a profile from before the graphics test existed that already has graphics: the player chose, no offer of the test
    if (!isObject(stored.settings?.graphicsTest)) profile.settings.graphicsTest = { offered: !graphicsFirstRun };
    profile.newGame = isObject(stored.newGame) ? stored.newGame : null;
    profile.tutorials = cleanTutorials(stored.tutorials); // [UPR2b]
    profile.tutorialsOff = stored.tutorialsOff === true; // [UPR2b] "Cancel tutorial" in a mission: off everywhere until switched on in a briefing
  } else {
    // First run with the profile: take over the last new-game choice from the older key
    for (const key of PROFILE.legacyKeys) {
      const legacy = readStorage(key);
      if (legacy) { profile.newGame = legacy; break; }
    }
  }
  // [B1] the old "infinite deposits" checkbox became the ore multiplier combobox
  const ng = profile.newGame;
  if (ng && 'infiniteDeposits' in ng) {
    if (ng.infiniteDeposits === true && ng.oreMultiplier === undefined) ng.oreMultiplier = ORE_MULTIPLIER.infinite;
    delete ng.infiniteDeposits;
  }
  // [FN1] faction keys of an older profile ('X' …) become planet ids; the next persist() stores the new form
  if (ng && Array.isArray(ng.races)) ng.races = normalizeRaceIds(ng.races);
  // [GFX3] a graphics test is running: the game sees the preset under test, the saved graphics are kept for persist()
  const override = readTestOverride();
  if (override) {
    testActive = true;
    testSavedGraphics = graphicsFirstRun ? null : clone(profile.settings.graphics);   // null = nothing was saved yet: persist() saves no graphics
    profile.settings.graphics = normalizeGraphics({ ...override, version: GRAPHICS.settingsVersion });
    graphicsFirstRun = false;
  }
  return profile;
}

function persist() {
  try {
    let out = cache;
    if (testActive) { // [GFX3] the preset under test is never saved: the real group, or none (the device estimate runs on the next load)
      out = { ...cache, settings: { ...cache.settings } };
      if (testSavedGraphics) out.settings.graphics = testSavedGraphics; else delete out.settings.graphics;
    }
    localStorage.setItem(PROFILE.storageKey, JSON.stringify(out));
  } catch { /* storage unavailable – settings just won't survive a reload */ }
}

/** The whole profile (live object – change it through the functions below) */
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

/** [C1-3] Favourite (default) team colour '#rrggbb', '' = none */
export const getFavoriteColor = () => cleanFavoriteColor(getSettings().favoriteColor);

/** [UISMALL] Data URL of the uploaded avatar picture of the local player, '' = none (the UI shows a head silhouette) */
export const getAvatarImage = () => cleanAvatarImage(getSettings().avatar);

/** [UISMALL] Saves a picture (data URL from Avatar.js fileToAvatarData) or removes it with '' / null; false = refused */
export function setAvatarImage(dataUrl) {
  const clean = cleanAvatarImage(dataUrl);
  if (dataUrl && !clean) return false;
  updateSettings({ avatar: clean });
  return true;
}

/**
 * [LOBBY_LIST] Last multiplayer game setup { name: string|null, visibility: 'public'|'code' }. name null = the default
 * name (follows the nickname). The password is never part of the profile.
 */
export function getLobbyPrefs() {
  const l = getSettings().lobby ?? {};
  const name = typeof l.name === 'string' && l.name.trim() ? l.name.slice(0, LOBBY.nameMaxLength) : null;
  const visibility = LOBBY.visibilities.includes(l.visibility) ? l.visibility : LOBBY.defaultVisibility;
  return { name, visibility };
}

/** [LOBBY_LIST] Saves name (null / '' = default) and / or visibility; unknown values are ignored */
export function saveLobbyPrefs({ name, visibility } = {}) {
  const next = getLobbyPrefs();
  if (name !== undefined) next.name = typeof name === 'string' && name.trim() ? name.trim().slice(0, LOBBY.nameMaxLength) : null;
  if (LOBBY.visibilities.includes(visibility)) next.visibility = visibility;
  replaceSetting('lobby', next);
}

/** Last new-game choice { races, colors, friendlyFire, fogOfWar } or null */
export const getNewGame = () => getProfile().newGame;

/** Merges a change into the saved new-game choice */
export function saveNewGame(patch) {
  const p = getProfile();
  p.newGame = { ...p.newGame, ...clone(patch) };
  persist();
}

// ---------- [UPR2b] tutorial start choice ----------

const tutorialKey = (campaignId, missionId) => `${campaignId || '-'}/${missionId}`;
/** CampaignProgress stamp of the mission's last win, NOT_WON when never won */
function wonAt(campaignId, missionId) {
  if (!campaignId) return NOT_WON;
  const d = progress(campaignId).done[missionId];
  return d ? d.at : NOT_WON;
}

/**
 * Should the briefing start this mission with its tutorial on? On until the mission is won; a choice made in the briefing
 * (setTutorialOn) holds until the next win of the mission, then the tutorial is off again. Only meaningful for a mission
 * with a `tutorial` field; UI code (real storage), never the simulation – the result travels as settings.campaign.tutorial.
 */
export function isTutorialOn(campaignId, missionId) {
  if (!missionId) return false;
  if (getProfile().tutorialsOff) return false; // [UPR2b] cancelled in a mission (cancelTutorials)
  const at = wonAt(campaignId, missionId);
  const own = getProfile().tutorials?.[tutorialKey(campaignId, missionId)];
  if (own && own.doneAt === at) return own.on;
  return at === NOT_WON;
}

/** The player switched the tutorial in the briefing: remembered until the next win of the mission */
export function setTutorialOn(campaignId, missionId, on) {
  const key = tutorialKey(campaignId, missionId);
  if (!TUTORIAL_KEY_RE.test(key)) return;
  const p = getProfile();
  p.tutorials = { ...p.tutorials, [key]: { on: Boolean(on), doneAt: wonAt(campaignId, missionId) } };
  if (on) p.tutorialsOff = false; // switching it on by hand allows tutorials again
  persist();
}

/**
 * [UPR2b] "Cancel tutorial" in a running mission (TutorialCoach): tutorials are off by default in this and every later mission
 * (isTutorialOn = false) until the player switches one on in a briefing (setTutorialOn(…, true)). The running mission keeps its
 * start choice (wave timing is a start setting of the simulation), only the guide goes away.
 */
export function cancelTutorials() {
  const p = getProfile();
  if (p.tutorialsOff) return;
  p.tutorialsOff = true;
  persist();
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
