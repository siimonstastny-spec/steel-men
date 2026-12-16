// STEEL MEN: Crew - local player profile in localStorage (one key, PROFILE.storageKey = 'steelMenCrew.profile').
// Holds language, settings (key bindings, controls, audio, graphics, ui) shared by the device, and [C14] two pilot slots, each
// with its own progress (credits, parts, saved loadouts, Defense record); [C18] cosmetics owned by the device (shared by the
// pilots); [C33] achievements owned by the device; [C87] each pilot's portrait (pilot.portrait; cosmetic portraits owned in
// profile.cosmetics.owned like the mech cosmetics). Cut down from the RTS Profile.js.
// [C136] pilot.paint = the pilot's mech paint (data/paints.json id; co-op / Practice / free for all / own mech in the
// campaign), see the paint section; the first C136 version kept it per device (profile.paint: migrated to every pilot).
// Storage may be blocked or hold garbage: everything falls back to defaults, nothing throws.
// [C90] Profile version 2 (PROFILE.version): the old missions and the player tier are gone. A version 1 profile / transfer code
// still loads: progress.missions / progress.tier are dropped by cleanProgress (owned parts stay), unlocks of the removed mission
// achievements by cleanAchievementsState; the transfer check ignores exactly these (legacyAligned).
// [C91] profile.campaign = the mercenary's save (device-owned like the cosmetics, outside the pilot slots: a pilot reset keeps it;
// travels in the transfer code); its earned portraits (campaign.rewards) count as owned portraits.
// [FN1] Profile version 3: faction ids are planet ids (earth, mars, venus, mercury). [C133] (RTS FN3b, user: old profiles are not
// converted) the old one-letter faction keys are no longer converted: such a value is an unknown faction like any other.
// User 2026-12-16: an old profile with an unknown or old faction gets NO faction (no default faction): its pilot is dropped,
// an old progress (C6) without a known faction makes no pilot, so the player picks name and faction on New pilot as with a new
// profile; a saved loadout slot of such a faction is cleared, a transfer code with it is refused as changed.
import { PROFILE, PROFILE_TRANSFER, SETTINGS_DEFAULTS, GRAPHICS, CONTROLS_DEFAULTS, CONTROLS_RANGES, GYRO_MODES, GYRO_TARGETS, LEGS_MODES, AIM_ASSIST_LEVELS, HUD_LEVELS, AUDIO_RANGE, ARENA_MENU,
  CONTROLS_SETTINGS_VERSION, CONTROLS_MIGRATIONS, CROSSHAIRS, CROSSHAIR_COLORS, ANNOUNCER_VOICES } from '../config.js';   // [C38] [C59] voices
import { LOADOUT_SLOTS, PROGRESS_DEFAULTS, PROGRESS_LIMITS } from '../config/loadout.js';   // [C6] player progress (until config.js re-exports it)
import { PILOT_DEFAULTS, PILOT_ERROR, PILOT_LIMITS } from '../config/pilots.js';               // [C14] pilots (until config.js re-exports it)
import { cleanCosmeticsShape, cleanCosmeticsState } from '../cosmetics/shape.js';             // [C18] cosmetics (shape only)
import { RANDOM_ARENA } from '../sim/match.js';                                             // [C29a] map choice "random"
import { cleanAchievementsState, mergeAchievementsState, withoutRemovedAchievements } from '../achievements/state.js';   // [C33] achievements (shape, transfer merge); [C90] migration
import { PORTRAIT_ERROR } from '../config/portraits.js';                                    // [C87] pilot portrait (until config.js re-exports it)
import { validPortraitId } from '../portraits/shape.js';                                   // [C87] portrait id shape
import { CAMPAIGN_SAVE } from '../config.js';                                              // [C91] mercenary campaign
import { cleanCampaignState } from '../campaign/save.js';                                  // [C91] shape of profile.campaign
import { PAINT_DEFAULT } from '../config.js';                                              // [C136] mech paint
import { cleanPaintId } from '../cosmetics/paints.js';                                     // [C136] paint id shape

const ARENA_CHOICE_RE = /^[a-z0-9_-]{1,40}$/i;   // [C29a] a saved map choice (arena id shape; the menu checks it against the data)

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

/**
 * settings.controls made valid: numbers clamped to CONTROLS_RANGES, an unknown gyro mode = the default.
 * [C38] A saved group older than CONTROLS_SETTINGS_VERSION gets the CONTROLS_MIGRATIONS it missed (once: the result
 * carries the current version, so later the player's choices hold); no saved group = the defaults.
 */
export function cleanControls(data) {
  const out = sanitize(CONTROLS_DEFAULTS, data);
  if (isObject(data)) {
    const saved = Number.isFinite(data.version) ? data.version : 0;
    for (const m of CONTROLS_MIGRATIONS) if (saved < m.version) Object.assign(out, m.set);
  }
  out.version = CONTROLS_SETTINGS_VERSION;
  for (const [k, r] of Object.entries(CONTROLS_RANGES)) out[k] = Number.isFinite(out[k]) ? clamp(out[k], r.min, r.max) : CONTROLS_DEFAULTS[k];
  if (!GYRO_MODES.includes(out.gyroMode)) out.gyroMode = CONTROLS_DEFAULTS.gyroMode;
  if (!GYRO_TARGETS.includes(out.gyroTarget)) out.gyroTarget = CONTROLS_DEFAULTS.gyroTarget; // [C47] what the gyroscope controls
  if (!LEGS_MODES.includes(out.legsMode)) out.legsMode = CONTROLS_DEFAULTS.legsMode; // [C3] leg control mode
  if (!AIM_ASSIST_LEVELS.includes(out.aimAssist)) out.aimAssist = CONTROLS_DEFAULTS.aimAssist; // [C8] aim assist level
  if (!HUD_LEVELS.includes(out.hudLevel)) out.hudLevel = CONTROLS_DEFAULTS.hudLevel;           // [C32] HUD / cockpit level
  if (!CROSSHAIRS.includes(out.crosshair)) out.crosshair = CONTROLS_DEFAULTS.crosshair;         // [C38] crosshair shape
  if (!CROSSHAIR_COLORS.includes(out.crosshairColor)) out.crosshairColor = CONTROLS_DEFAULTS.crosshairColor;   // [C38]
  return out;
}

/** Controls in effect (a fresh, complete, clamped object) - this is what the arena gets as settings.controls */
export const getControls = (settings = getSettings()) => cleanControls(settings?.controls);

function cleanAudio(data) {
  const out = sanitize(SETTINGS_DEFAULTS.audio, data);
  // volumes clamped; [C59] the voice must be a known option, switches stay booleans (sanitize already checked the type:
  // radio, alertStrips, alertVignette, [C114] dub - a missing / non-boolean dub = AUDIO_DEFAULTS.dub, on)
  for (const k of Object.keys(out)) {
    const def = SETTINGS_DEFAULTS.audio[k];
    if (typeof def === 'number') out[k] = Number.isFinite(out[k]) ? clamp(out[k], AUDIO_RANGE.min, AUDIO_RANGE.max) : def;
    else if (k === 'voice') out[k] = ANNOUNCER_VOICES.includes(out[k]) ? out[k] : def;
  }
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
    // [C29a] map choice: RANDOM_ARENA or an arena id (checked against the mode's maps by the menu / resolveMatch)
    arena: typeof data?.arena === 'string' && ARENA_CHOICE_RE.test(data.arena) ? data.arena : RANDOM_ARENA,
    // [C78] Defense match options (check boxes, remembered; ARENA_MENU.defenseOptions = the default before any choice)
    ...Object.fromEntries(Object.entries(A.defenseOptions).map(([k, def]) => [k, typeof data?.[k] === 'boolean' ? data[k] : def])),
  };
}

/** Battle setup in effect: { mode: a balance.modes id ('duel', 'tdm', 'practice', ...), enemies, difficulty, arena } (a fresh, valid object) */
export const getArenaSetup = (settings = getSettings()) => cleanArena(settings?.arena);

/** Saves a change of the battle setup ({ mode?, enemies?, difficulty?, arena? }); invalid values are replaced by valid ones */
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
/** [FN1] A stored faction as a faction id of the right shape, else null ([C133] no conversion of old values) */
const factionShape = (v) => (typeof v === 'string' && P.factionPattern.test(v) ? v : null);
const count = (v, max) => (Number.isFinite(v) ? Math.round(clamp(v, 0, max)) : 0);

/** A saved loadout { faction, legs, torso, armL, armR, name?, cosmetics? } made valid in shape (the part ids are checked against
 *  the catalog where it is used: src/loadout/loadout.js repairLoadout; [C18] cosmetics { slot: id } against the cosmetics catalog:
 *  src/cosmetics/loadout.js repairCosmetics); null when its shape is wrong */
function cleanLoadoutRecord(d) {
  const faction = isObject(d) ? factionShape(d.faction) : null;
  if (!faction) return null;
  if (!LOADOUT_SLOTS.every((s) => validId(d[s]))) return null;
  const out = { faction };
  for (const s of LOADOUT_SLOTS) out[s] = d[s];
  if (typeof d.name === 'string' && P.namePattern.test(d.name) && d.name.trim()) out.name = d.name.trim();
  const cosmetics = cleanCosmeticsShape(d.cosmetics);   // [C18] nothing worn = no key
  if (cosmetics) out.cosmetics = cosmetics;
  return out;
}

/** [C90] Keys of a version 1 progress that are gone (the old missions, the player tier): dropped by cleanProgress */
const LEGACY_PROGRESS_KEYS = Object.freeze(['missions', 'tier']);

/** progress made valid: credits clamped, owned = unique valid ids, saved slots cleaned, missing = defaults.
 *  [C90] the old `missions` records and `tier` are not kept (LEGACY_PROGRESS_KEYS) */
function cleanProgress(data) {
  const d = isObject(data) ? data : {};
  const owned = [...new Set(Array.isArray(d.owned) ? d.owned.filter(validId) : [])].slice(0, P.maxOwned);
  const slots = Array.from({ length: P.saveSlots }, (_, i) => cleanLoadoutRecord(Array.isArray(d.slots) ? d.slots[i] : null));
  return {
    initialized: d.initialized === true,
    faction: factionShape(d.faction) ?? PROGRESS_DEFAULTS.faction,   // [C14] = the pilot's faction
    credits: Number.isFinite(d.credits) ? Math.round(clamp(d.credits, 0, P.maxCredits)) : PROGRESS_DEFAULTS.credits,
    owned,
    slots,
    active: cleanLoadoutRecord(d.active),
    defense: { bestWave: count(d.defense?.bestWave, P.maxCount) },   // [C26] the pilot's highest Defense wave
    hunter: { bestWave: count(d.hunter?.bestWave, P.maxCount) },   // [C105] the pilot's highest Monster Hunter wave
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
// pilot = { name, faction, xp, skills: { id: level }, progress, portrait }   (xp / skills: blocks C15 / C16; [C87] portrait id)
// [C133] a pilot always has a known faction: one without (null) or with an unknown / old one is dropped (no default
// faction, user 2026-12-16): the player makes a new pilot.

const PL = PILOT_LIMITS;
let factionRules = null;   // { ids: Set } from the catalog (setPilotFactions); null = only the shape of the id is checked

const knownFaction = (f) => typeof f === 'string' && P.factionPattern.test(f) && (!factionRules || factionRules.ids.has(f));

// [C87] portrait rules from data/portraits.json (setPortraitRules): { ids: Set, locked: Set (cosmetic portraits: owned through
// profile.cosmetics.owned), defaults: [id per slot] }; null = not loaded yet: only the shape of a stored id is checked and a pilot
// without one keeps portrait null (the UI shows the silhouette) until the rules come.
let portraitRules = null;

/** pilot.portrait made valid: a known id (any while the rules are not known), else the slot's default (null before the rules).
 *  Ownership is not checked here (an import brings the pilots before the cosmetics): getPilotPortrait shows the default then. */
function cleanPortrait(v, slot) {
  if (validPortraitId(v) && (!portraitRules || portraitRules.ids.has(v))) return v;
  return portraitRules?.defaults[slot] ?? null;
}

/** May the device use the portrait? Known, and a cosmetic one owned (profile.cosmetics.owned) or [C91] earned in the campaign
 *  (profile.campaign.rewards) */
function portraitUsable(id, p = getProfile()) {
  if (!validPortraitId(id) || (portraitRules && !portraitRules.ids.has(id))) return false;
  return !portraitRules?.locked.has(id) || p.cosmetics.owned.includes(id) || p.campaign.rewards.includes(id);
}

/**
 * [C91] The portrait ids the device owns besides the base ones: cosmetic portraits (profile.cosmetics.owned, also holds the mech
 * cosmetics) + the portraits earned in the campaign (profile.campaign.rewards). Pass it as `owned` to the portrait helpers
 * (portraitsFor, portraitOwned, PortraitPicker). A fresh array.
 */
export function getOwnedPortraitIds() {
  const p = getProfile();
  return [...new Set([...p.cosmetics.owned, ...p.campaign.rewards])];
}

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

/** A pilot made valid, or null (no valid name, an unknown faction, not an object); slot = its pilot slot ([C87] default portrait) */
function cleanPilot(d, slot = 0) {
  if (!isObject(d)) return null;
  const name = cleanPilotName(d.name);
  if (!name) return null;
  const f = d.faction;
  const faction = knownFaction(f) ? f : undefined;   // [C133] no faction (null) or an unknown one: dropped, no default faction
  if (faction === undefined) return null;
  const progress = cleanProgress(d.progress);
  forceFaction(progress, faction);
  return { name, faction, xp: count(d.xp, PL.maxXp), skills: cleanSkills(d.skills), progress, portrait: cleanPortrait(d.portrait, slot),   // [C87]
    paint: cleanPaintId(d.paint) ?? PAINT_DEFAULT.id };   // [C136] mech paint (shape only; none / bad = the default)
}

/**
 * [C136] Raw pilots with `legacy` (the device paint of the first C136 version, profile.paint / a transfer code's data.paint)
 * as the paint of every pilot that has none: the migration "today's device colour to every pilot". A copy; no legacy = as is.
 */
function withLegacyPaint(pilots, legacy) {
  const id = cleanPaintId(legacy);
  if (!id || !isObject(pilots) || !Array.isArray(pilots.slots)) return pilots;
  return { ...pilots, slots: pilots.slots.map((s) => (isObject(s) && !cleanPaintId(s.paint) ? { ...s, paint: id } : s)) };
}

/** { active, slots } made valid; `active` pointing at an empty slot moves to the other slot, or 0 */
function cleanPilots(d) {
  const src = isObject(d) && Array.isArray(d.slots) ? d.slots : [];
  const slots = Array.from({ length: PL.slots }, (_, i) => cleanPilot(src[i], i));
  let active = Number.isInteger(d?.active) && d.active >= 0 && d.active < PL.slots ? d.active : 0;
  if (!slots[active]) {
    const other = slots.findIndex(Boolean);
    active = other >= 0 ? other : 0;
  }
  return { active, slots };
}

/** An old profile (block C6: profile.progress, no pilots) -> pilot 'Pilot 1' in slot 0 with that progress; nothing when the
 *  progress was never started or [C133] has no known faction (a new player chooses a pilot and its faction; no default faction) */
function migrateProgress(raw) {
  if (!isObject(raw) || raw.initialized !== true) return cleanPilots(null);
  const records = [raw.active, ...(Array.isArray(raw.slots) ? raw.slots : [])];
  const faction = records.map((r) => r?.faction).find(knownFaction) ?? null;
  if (!faction) return cleanPilots(null);
  return cleanPilots({ active: 0, slots: [{ name: PL.migratedName, faction, ...clone(PILOT_DEFAULTS), progress: raw }] });
}

const pilotListeners = new Set();
const progressListeners = new Set();
let detached = null;       // progress used while there is no pilot (first run before a pilot is made): never saved

const activePilotOf = (p = getProfile()) => p.pilots.slots[p.pilots.active] ?? null;

function notifyPilots() {
  const pilots = getProfile().pilots;
  for (const fn of pilotListeners) fn(pilots);
  notifyPaint();   // [C136] the active pilot's paint may have changed with any pilot change
}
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
 * (code: PILOT_ERROR slot | name | faction). [C87] portrait = an id the device may use (else the slot's default portrait).
 */
export function createPilot(i, { name, faction: rawFaction, portrait = null } = {}) {
  const p = getProfile();
  const faction = rawFaction;
  if (!Number.isInteger(i) || i < 0 || i >= PL.slots || p.pilots.slots[i]) return { ok: false, code: PILOT_ERROR.SLOT };
  const clean = cleanPilotName(name);
  if (!clean) return { ok: false, code: PILOT_ERROR.NAME };
  if (!knownFaction(faction)) return { ok: false, code: PILOT_ERROR.FACTION };
  p.pilots.slots[i] = { name: clean, faction, ...clone(PILOT_DEFAULTS), progress: forceFaction(cleanProgress(null), faction),
    portrait: portraitUsable(portrait, p) ? portrait : cleanPortrait(null, i), paint: PAINT_DEFAULT.id };   // [C87] [C136]
  p.pilots.active = i;
  persist();
  notifyPilots();
  notifyProgress();
  return { ok: true, code: null };
}

/** Clears slot i completely (credits, parts, XP, skills); the active pilot moves to the other slot when it was this one */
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
  const nextFaction = next.faction;
  const faction = pilot.faction ?? (knownFaction(nextFaction) ? nextFaction : null);
  p.pilots.slots[p.pilots.active] = cleanPilot({ ...next, name: cleanPilotName(next.name) ? next.name : pilot.name, faction }, p.pilots.active);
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
 * The faction ids of the data (catalog.factionIds): from now on a pilot of an unknown faction, or [C133] of none (faction null),
 * is dropped - no default faction (user 2026-12-16); the player makes a new pilot. `fallback` (data/loadout.json start.faction)
 * is kept in the signature for the callers but no longer used here. Call once the catalog is loaded.
 */
export function setPilotFactions(ids, fallback) {
  const list = Array.isArray(ids) ? ids.filter((f) => typeof f === 'string' && P.factionPattern.test(f)) : [];
  if (list.length === 0) return;
  factionRules = { ids: new Set(list) };
  const p = getProfile();
  const before = JSON.stringify(p.pilots);
  p.pilots = cleanPilots(p.pilots);   // [C133] a pilot of an unknown faction (or none) is dropped
  if (JSON.stringify(p.pilots) === before) return;
  persist();
  notifyPilots();
  notifyProgress();
}

// ---------- pilot portrait (pilot.portrait, block C87) ----------

/**
 * [C87] The portraits of the data (src/portraits/data.js calls it once the catalog is loaded; portraitRulesOf of catalog.js):
 * { ids: [id], locked: [cosmetic ids], defaults: [id per pilot slot] }. From now on a pilot without a portrait / with an unknown
 * one gets its slot's default (old profiles: migrated and saved here). The pilot listeners are called (the faces can be drawn now).
 */
export function setPortraitRules({ ids, locked = [], defaults = [] } = {}) {
  const list = Array.isArray(ids) ? ids.filter(validPortraitId) : [];
  if (list.length === 0) return;
  const known = new Set(list);
  portraitRules = {
    ids: known,
    locked: new Set((Array.isArray(locked) ? locked : []).filter((id) => known.has(id))),
    defaults: Array.from({ length: PL.slots }, (_, i) => (known.has(defaults?.[i]) ? defaults[i] : null)),
  };
  const p = getProfile();
  const before = JSON.stringify(p.pilots);
  p.pilots = cleanPilots(p.pilots);
  if (JSON.stringify(p.pilots) !== before) persist();
  notifyPilots();
}

/**
 * [C87] Sets the portrait of the pilot in slot i (at any time): -> { ok, code } (code: PORTRAIT_ERROR slot | unknown | locked =
 * a cosmetic portrait the device does not own). Saved, the pilot listeners are called.
 */
export function setPilotPortrait(i, id) {
  const p = getProfile();
  const pilot = Number.isInteger(i) ? p.pilots.slots[i] : null;
  if (!pilot) return { ok: false, code: PORTRAIT_ERROR.SLOT };
  if (!validPortraitId(id) || (portraitRules && !portraitRules.ids.has(id))) return { ok: false, code: PORTRAIT_ERROR.UNKNOWN };
  if (!portraitUsable(id, p)) return { ok: false, code: PORTRAIT_ERROR.LOCKED };
  if (pilot.portrait !== id) {
    pilot.portrait = id;
    persist();
    notifyPilots();
  }
  return { ok: true, code: null };
}

/**
 * [C87] The portrait shown for the pilot in slot i: its own when the device may use it, else the slot's default (a cosmetic
 * portrait no longer owned, e.g. after an import). null = no pilot, or the portraits are not loaded yet (silhouette).
 */
export function getPilotPortrait(i) {
  const p = getProfile();
  const pilot = Number.isInteger(i) ? p.pilots.slots[i] : null;
  if (!pilot) return null;
  if (portraitUsable(pilot.portrait, p)) return pilot.portrait;
  return portraitRules?.defaults[i] ?? null;
}

/** [C87] Slot index of a pilot object of this profile (live object of getPilots / getActivePilot), -1 = not one of them */
export const pilotSlotOf = (pilot) => (pilot ? getProfile().pilots.slots.indexOf(pilot) : -1);

/** Progress of the active pilot (live object - change it with updateProgress):
 *  { initialized, faction, credits, owned[], slots[PROGRESS_LIMITS.saveSlots], active, defense }. Without a pilot: an unsaved
 *  new progress. [C66] 6 slots; an older profile with fewer slots is filled with null by cleanProgress (nothing is lost). */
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

/** The active pilot back to a new player (credits, parts, saved loadouts; name, faction, XP stay); the start kit is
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

// ---------- mech paint (pilot.paint, block C136) ----------
//
// pilot.paint = paint id of data/paints.json (string) - the colour of the pilot's own mech where the palette paints (co-op,
// Practice, free for all: src/sim/paint.js paintsApply) and of the own mech in the campaign. Per pilot like the portrait
// (user 2026-12-16: "ano" to "barva za pilota"), chosen in the Cosmetics screen for the active pilot; a pilot reset clears
// it with the pilot; travels in the transfer code with the pilots. Only the shape is checked here: an id the palette does not
// know draws as the palette's default (src/cosmetics/paints.js paintIndex). Migration: a pilot without one = the device
// paint of the first C136 version (profile.paint, dropped) or PAINT_DEFAULT.id (today's team blue).

const paintListeners = new Set();

function notifyPaint() { const id = getPaint(); for (const fn of paintListeners) fn(id); }

/** Paint id of the active pilot's mech (always a string in shape; no pilot = the default) */
export const getPaint = () => activePilotOf()?.paint ?? PAINT_DEFAULT.id;

/** Paint id of the pilot in slot i (null = no pilot) */
export const getPilotPaint = (i) => getProfile().pilots.slots[i]?.paint ?? null;

/** Saves the mech paint of the pilot in slot i (shape-checked; false = refused / no pilot); listeners are called on a change */
export function setPilotPaint(i, id) {
  const clean = cleanPaintId(id);
  const pilot = getProfile().pilots.slots[i];
  if (!clean || !pilot) return false;
  if (pilot.paint === clean) return true;
  pilot.paint = clean;
  persist();
  notifyPilots();   // also calls the paint listeners
  return true;
}

/** Saves the active pilot's mech paint (false = refused / no pilot) */
export const setPaint = (id) => setPilotPaint(getProfile().pilots.active, id);

/** Calls fn(paintId of the active pilot) after every pilot change (a paint chosen, another pilot active, an import / restore);
 *  returns an unsubscribe function */
export function onPaintChange(fn) {
  paintListeners.add(fn);
  return () => paintListeners.delete(fn);
}

// ---------- achievements (profile.achievements, block C33) ----------
//
// profile.achievements = { unlocked: { id: isoTime }, counters: { name: n } } - owned by the device (like a Steam / Google account),
// resetting a pilot does not touch it. What unlocks what: src/achievements/achievements.js with data/achievements.json.

const achievementListeners = new Set();

function notifyAchievements() { const a = getProfile().achievements; for (const fn of achievementListeners) fn(a); }

/** Achievements of the device (live object, read only - change it with updateAchievements): { unlocked, counters } */
export const getAchievements = () => getProfile().achievements;

/**
 * Changes profile.achievements: `change(draft)` gets a copy to modify or returns a replacement state ({ unlocked, counters }, e.g.
 * applyRound(...).state); the result is cleaned, saved and the listeners are called. Returns whatever `change` returned.
 */
export function updateAchievements(change) {
  const p = getProfile();
  const draft = clone(p.achievements);
  const result = change(draft);
  p.achievements = cleanAchievementsState(isObject(result) && 'unlocked' in result && 'counters' in result ? result : draft);
  persist();
  notifyAchievements();
  return result;
}

/** Calls fn(achievements) after every change of profile.achievements (also after an import / restore); returns an unsubscribe function */
export function onAchievementsChange(fn) {
  achievementListeners.add(fn);
  return () => achievementListeners.delete(fn);
}

// ---------- mercenary campaign (profile.campaign, block C91) ----------
//
// profile.campaign = the mercenary's save (shape: src/campaign/save.js; rules: src/campaign/progress.js) - owned by the device like
// the cosmetics: resetting a pilot never touches it; it travels in the transfer code. The portraits it earned (campaign.rewards)
// are owned like cosmetic portraits (portraitUsable, getOwnedPortraitIds).

const campaignListeners = new Set();

function notifyCampaign() {
  const c = getProfile().campaign;
  for (const fn of campaignListeners) fn(c);
  notifyPilots();   // an earned / lost reward portrait can change the faces shown
}

/** The mercenary's save (live object, read only - change it with updateCampaign) */
export const getCampaign = () => getProfile().campaign;

/**
 * Changes profile.campaign: `change(draft)` gets a copy to modify or returns a replacement save (e.g. applyMissionResult(...).save
 * of src/campaign/progress.js); the result is cleaned, saved and the listeners are called. Returns whatever `change` returned.
 */
export function updateCampaign(change) {
  const p = getProfile();
  const draft = clone(p.campaign);
  const result = change(draft);
  p.campaign = cleanCampaignState(isObject(result) && 'done' in result && 'rewards' in result ? result : draft);
  persist();
  notifyCampaign();
  return result;
}

/** Calls fn(campaign) after every change of profile.campaign (also after an import / restore); returns an unsubscribe function */
export function onCampaignChange(fn) {
  campaignListeners.add(fn);
  return () => campaignListeners.delete(fn);
}

// ---------- transfer to another device (block C34) ----------
//
// The keys of PROFILE_TRANSFER.keys travel in the transfer code (src/core/ProfileTransfer.js); settings never do. Every key has a
// cleaner (the same one load() uses) and the listeners to call when it is replaced. A new key = add it to PROFILE_TRANSFER.keys +
// a line in TRANSFER_CLEANERS and TRANSFER_NOTIFY. A key with a TRANSFER_MERGE function is merged into this device's value
// instead of replacing it (import and backup restore alike); the others are replaced.

const TRANSFER_CLEANERS = { pilots: cleanPilots, cosmetics: cleanCosmeticsState, achievements: cleanAchievementsState,   // [C33]
  [CAMPAIGN_SAVE.profileKey]: cleanCampaignState };   // [C91]; [C136] the paint travels with the pilots (pilot.paint)
const TRANSFER_NOTIFY = {
  pilots: () => { notifyPilots(); notifyProgress(); },
  cosmetics: () => { const c = getProfile().cosmetics; for (const fn of cosmeticsListeners) fn(c); },
  achievements: () => notifyAchievements(),   // [C33]
  [CAMPAIGN_SAVE.profileKey]: () => notifyCampaign(),   // [C91]
};
// [C33] merge(current, incoming) -> the value to keep. Achievements never lock again: unlocked = union (earlier time), counters = max
const TRANSFER_MERGE = { achievements: mergeAchievementsState };

/** The value key k gets from incoming clean data: merged with this device's (TRANSFER_MERGE) or the incoming one */
const transferValue = (k, current, incoming) => (TRANSFER_MERGE[k] ? TRANSFER_MERGE[k](current, incoming) : incoming);
const TRANSFER_ERROR_INVALID = 'invalid';

// [C91] PROFILE_TRANSFER.keys lists 'campaign' too (a code without a key keeps this device's value)
const transferKeys = () => PROFILE_TRANSFER.keys.filter((k) => typeof TRANSFER_CLEANERS[k] === 'function');

/** Same data: plain objects compared key by key whatever the order, arrays item by item */
function sameData(a, b) {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((v, i) => sameData(v, b[i]));
  if (!isObject(a) || !isObject(b)) return false;
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => Object.hasOwn(b, k) && sameData(a[k], b[k]));
}

/**
 * [C66] Copy of transferred pilots whose saved-loadout lists shorter than PROGRESS_LIMITS.saveSlots are filled with null (a code
 * made before the slots went 3 -> 6). Only for the "did cleaning change anything" check of prepareTransfer: padding loses nothing,
 * a longer list (more slots than this version has) still counts as a change and the import is refused.
 */
function padSavedSlots(pilots) {
  if (!isObject(pilots) || !Array.isArray(pilots.slots)) return pilots;
  const pad = (pilot) => {
    const slots = pilot?.progress?.slots;
    if (!Array.isArray(slots) || slots.length >= P.saveSlots) return pilot;
    return { ...pilot, progress: { ...pilot.progress, slots: [...slots, ...Array(P.saveSlots - slots.length).fill(null)] } };
  };
  return { ...pilots, slots: pilots.slots.map((s) => (isObject(s) ? pad(s) : s)) };
}

/**
 * [C87] Copy of transferred pilots whose portrait is the cleaned one: only for the "did cleaning change anything" check of
 * prepareTransfer. A code made before portraits (no key) or with an id this data does not know gets the slot's default portrait -
 * a face never makes an import fail (no progress is lost by it).
 */
function alignPortraits(pilots, clean) {
  if (!isObject(pilots) || !Array.isArray(pilots.slots) || !Array.isArray(clean?.slots)) return pilots;
  // [C136] the paint too: a code without one (older) / with a bad one gets the default - a colour never fails an import
  return { ...pilots, slots: pilots.slots.map((s, i) => (isObject(s) && clean.slots[i]
    ? { ...s, portrait: clean.slots[i].portrait, paint: clean.slots[i].paint } : s)) };
}

/**
 * [C105] Copy of transferred pilots whose progress lacks the Monster Hunter record (a code made before C105: no
 * progress.hunter) with the cleaned one ({ bestWave: 0 }): only for the "did cleaning change anything" check of
 * prepareTransfer. A present but broken record still counts as a change.
 */
function alignHunterRecord(pilots, clean) {
  if (!isObject(pilots) || !Array.isArray(pilots.slots) || !Array.isArray(clean?.slots)) return pilots;
  const align = (s, i) => {
    const c = clean.slots[i];
    if (!isObject(s) || !isObject(s.progress) || Object.hasOwn(s.progress, 'hunter') || !isObject(c?.progress)) return s;
    return { ...s, progress: { ...s.progress, hunter: c.progress.hunter } };
  };
  return { ...pilots, slots: pilots.slots.map(align) };
}

/**
 * [C90] Copy of transferred data without what profile version 2 dropped on purpose: progress.missions / progress.tier of every
 * pilot (LEGACY_PROGRESS_KEYS) and the unlocks of the removed mission achievements. Only for the "did cleaning change anything"
 * check of prepareTransfer: a version 1 code (made before C90) still imports - the parts, credits, XP and the rest must match.
 */
function legacyAligned(k, value) {
  if (k === 'achievements') return withoutRemovedAchievements(value);
  if (k !== 'pilots' || !isObject(value) || !Array.isArray(value.slots)) return value;
  const strip = (pilot) => {
    if (!isObject(pilot) || !isObject(pilot.progress)) return pilot;
    const progress = { ...pilot.progress };
    for (const key of LEGACY_PROGRESS_KEYS) delete progress[key];
    return { ...pilot, progress };
  };
  return { ...value, slots: value.slots.map(strip) };
}

/**
 * [C96] Copy of a transferred campaign with the keys a code made before the campaign difficulty lacks (difficulty, best,
 * allHard; [C98 parley] flags - CAMPAIGN_SAVE.addedKeys) taken from the cleaned one: only for the "did cleaning change
 * anything" check of prepareTransfer. Such a code
 * imports (missing = normal / no records / false); a present but broken value still counts as a change.
 */
function alignCampaignDifficulty(campaign, clean) {
  if (!isObject(campaign) || !isObject(clean)) return campaign;
  const out = { ...campaign };
  for (const key of CAMPAIGN_SAVE.addedKeys) if (!Object.hasOwn(out, key)) out[key] = clean[key];
  return out;
}

/** Clean copy of the transferred keys (what the transfer code carries): { pilots, cosmetics, ... } */
export function getTransferData() {
  const p = getProfile();
  return Object.fromEntries(transferKeys().map((k) => [k, TRANSFER_CLEANERS[k](clone(p[k]))]));
}

/** Incoming data cleaned key by key -> { ok, clean } | { ok: false, error: 'invalid' }. Refused when cleaning changes anything
 *  (e.g. a pilot of an unknown faction would vanish): progress must never get lost quietly. A missing key stays as on this device. */
function prepareTransfer(data) {
  if (!isObject(data)) return { ok: false, error: TRANSFER_ERROR_INVALID };
  const clean = {};
  for (const k of transferKeys()) {
    if (!Object.hasOwn(data, k) || data[k] === undefined) continue;
    // [C136] a code of the first C136 version: its device paint (data.paint) goes to every pilot without one
    const src = k === 'pilots' ? withLegacyPaint(data[k], data.paint) : data[k];
    const c = TRANSFER_CLEANERS[k](clone(src));
    // [C66] a code from before 6 slots is not "changed"; [C87] nor one without / with an unknown portrait; [C90] nor one with
    // the old missions / tier / mission achievements (legacyAligned)
    // [C133] the FN1 conversion of old faction keys is gone: a code with them counts as changed (refused)
    const raw = legacyAligned(k, src);
    // [C105] nor one without the Monster Hunter record (alignHunterRecord)
    const incoming = k === 'pilots' ? alignHunterRecord(alignPortraits(padSavedSlots(raw), c), c)
      : (k === CAMPAIGN_SAVE.profileKey ? alignCampaignDifficulty(raw, c) : raw);   // [C96] a code from before difficulties
    if (!sameData(c, incoming)) return { ok: false, error: TRANSFER_ERROR_INVALID };
    clean[k] = c;
  }
  if (Object.keys(clean).length === 0) return { ok: false, error: TRANSFER_ERROR_INVALID };
  return { ok: true, clean };
}

/**
 * What importing `data` would bring, nothing is saved: { ok, summary } | { ok: false, error: 'invalid' }.
 * summary = { savedAt, pilots: [{ slot, name, faction, xp, credits, active }], cosmetics (owned count), same (= this device's data) }.
 * The level of a pilot comes from its xp (pilotLevel of src/ui/PilotFormat.js with the progression data).
 * @param {object} data  the decoded data (decodeTransfer(...).data)
 * @param {{ savedAt?: string }} [meta]  savedAt of the code, copied into the summary
 */
export function previewTransferData(data, { savedAt = null } = {}) {
  const r = prepareTransfer(data);
  if (!r.ok) return r;
  const p = getProfile();
  const pilots = r.clean.pilots ?? p.pilots;
  const current = getTransferData();
  return {
    ok: true,
    summary: {
      savedAt,
      pilots: pilots.slots.map((s, slot) => (s ? { slot, name: s.name, faction: s.faction, xp: s.xp, credits: s.progress.credits, active: slot === pilots.active } : null)).filter(Boolean),
      cosmetics: (r.clean.cosmetics ?? p.cosmetics).owned.length,
      campaignDone: (r.clean[CAMPAIGN_SAVE.profileKey] ?? p.campaign).done.length,   // [C91] missions the mercenary finished
      same: Object.keys(r.clean).every((k) => sameData(transferValue(k, current[k], r.clean[k]), current[k])),   // [C33] merged keys: nothing new
    },
  };
}

/** Saves the current profile as the backup (PROFILE_TRANSFER.backupKey); false when the storage refused */
function writeTransferBackup() {
  try {
    localStorage.setItem(PROFILE_TRANSFER.backupKey, JSON.stringify({ backedUpAt: new Date().toISOString(), profile: getProfile() }));
    return true;
  } catch {
    return false;
  }
}

/**
 * Puts cleaned transfer keys into the profile and saves it (its own write: persist() swallows errors). A refused write (e.g. a full
 * quota - the backup doubles the size) puts the old keys back and returns false; the listeners of every replaced key are called
 * only after a successful save.
 */
function replaceTransferKeys(clean) {
  const p = getProfile();
  const keys = Object.keys(clean);
  const old = Object.fromEntries(keys.map((k) => [k, clone(p[k])]));
  for (const k of keys) p[k] = transferValue(k, old[k], clean[k]);   // [C33] achievements merged, the rest replaced
  try {
    localStorage.setItem(PROFILE.storageKey, JSON.stringify(p));
  } catch {
    for (const k of keys) p[k] = old[k];
    return false;
  }
  detached = null;
  for (const k of keys) TRANSFER_NOTIFY[k]?.();
  return true;
}

/** Raw text of the backup in the storage (null = none / unreadable), to put it back when an import or a restore fails */
function rawTransferBackup() {
  try {
    return localStorage.getItem(PROFILE_TRANSFER.backupKey);
  } catch {
    return null;
  }
}

function putBackTransferBackup(raw) {
  try {
    if (raw === null) localStorage.removeItem(PROFILE_TRANSFER.backupKey); else localStorage.setItem(PROFILE_TRANSFER.backupKey, raw);
  } catch { /* storage unavailable: nothing more to do */ }
}

/** Backup of the current profile + replace the keys; any refused write leaves the profile and the old backup as they were */
function swapInTransferKeys(clean) {
  const raw = rawTransferBackup();
  if (!writeTransferBackup()) return false;
  if (replaceTransferKeys(clean)) return true;
  putBackTransferBackup(raw);
  return false;
}

/**
 * Imports transferred data: the current profile goes to the backup first, then the transferred keys (pilots, cosmetics) are replaced,
 * saved and all their listeners called (pilots, progress, cosmetics). Settings stay. false = refused (invalid data, or the storage
 * refused the backup or the profile: then nothing changes, the old backup included).
 */
export function applyTransferData(data) {
  const r = prepareTransfer(data);
  return r.ok && swapInTransferKeys(r.clean);
}

/** The saved backup ({ backedUpAt, profile }) or null */
function readTransferBackup() {
  const b = readStorage(PROFILE_TRANSFER.backupKey);
  return b && isObject(b.profile) ? b : null;
}

/** { backedUpAt } of the backup made by the last import, or null when there is none */
export function getProfileBackupInfo() {
  const b = readTransferBackup();
  return b ? { backedUpAt: typeof b.backedUpAt === 'string' ? b.backedUpAt : null } : null;
}

/**
 * Brings back the transferred keys of the backup (the progress before the last import); the current progress becomes the backup,
 * so a second call undoes the first. Settings stay. false = no backup, or the storage refused (the profile and the backup stay).
 */
export function restoreProfileBackup() {
  const b = readTransferBackup();
  if (!b) return false;
  const clean = {};
  for (const k of transferKeys()) if (Object.hasOwn(b.profile, k) && b.profile[k] !== undefined) clean[k] = TRANSFER_CLEANERS[k](clone(b.profile[k]));
  return Object.keys(clean).length > 0 && swapInTransferKeys(clean);
}

/** Forgets the in-memory profile and reads the storage again (a reload without reloading the page: tests) */
export function reloadProfile() {
  cache = null;
  detached = null;
  return getProfile();
}

// ---------- load / save ----------

function defaults() {
  return { version: PROFILE.version, settings: clone(SETTINGS_DEFAULTS), pilots: cleanPilots(null), cosmetics: cleanCosmeticsState(null),
    achievements: cleanAchievementsState(null), campaign: cleanCampaignState(null) };   // [C33] [C91]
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
    // [C136] + the first C136 version's device paint (profile.paint) to every pilot without one (the key is dropped)
    profile.pilots = isObject(stored.pilots) ? cleanPilots(withLegacyPaint(stored.pilots, stored.paint)) : migrateProgress(stored.progress);
    profile.cosmetics = cleanCosmeticsState(stored.cosmetics);   // [C18] owned by the device, outside the pilots
    profile.achievements = cleanAchievementsState(stored.achievements);   // [C33] owned by the device too
    profile.campaign = cleanCampaignState(stored[CAMPAIGN_SAVE.profileKey]);   // [C91] the mercenary: outside the pilot slots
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
