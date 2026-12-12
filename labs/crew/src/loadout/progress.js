// STEEL MEN: Crew - player progress operations (block C6): the pure rules that change the `progress` section of the profile
// (core/Profile.js stores and cleans it). Every function takes the progress object to change (a draft: use it inside
// Profile.updateProgress(draft => ...)) and returns a small result; none of them touches storage, DOM or the clock, so they run
// the same in tests and, later, on a server.
//
//   updateProgress((p) => ensureStarted(p, catalog));                      // first run: credits, owned parts, active loadout
//   updateProgress((p) => buyPart(p, catalog, 'TankCannon.arm', 'X'));     // -> { ok, code, price }
//   updateProgress((p) => mountPart(p, catalog, 'armL', 'TankCannon.arm'));
//   updateProgress((p) => addRoundCredits(p, credits.net));                // [C22] credits of a Solo / Multiplayer round
// [C90] The old missions (beginMission / applyMissionResult) and the player tier are gone: parts are bought by pilot level only.
import { LOADOUT_SLOTS, PROGRESS_LIMITS, SLOT_SECTION } from '../config/loadout.js';
import { getPart, availableTo, startKit } from './catalog.js';
import { canMount, copyLoadout, repairLoadout, validateLoadout } from './loadout.js';
import { levelGate } from '../progression/progression.js';   // [C15] parts bought by pilot level
import { NO_GATE_LEVEL } from '../config/progression.js';   // [C90]
import { repairLoadoutCosmetics } from '../cosmetics/loadout.js';   // [C18] worn cosmetics of a loaded slot

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const addCredits = (p, delta) => { p.credits = clamp(Math.round(p.credits + delta), 0, PROGRESS_LIMITS.maxCredits); };

/** Error codes of buyPart / mountPart (i18n: workshop.error.<code>); [C90] tier / locked (missions) are gone */
export const PROGRESS_ERROR = Object.freeze({
  UNKNOWN_PART: 'unknownPart', OWNED: 'owned', NOT_OWNED: 'notOwned', CREDITS: 'credits', FACTION: 'faction',
  INVALID: 'invalid', SLOT: 'slot', LEVEL: 'level',   // [C15] level = the pilot level is too low
});

/** [C14] Faction of a pilot's progress: the given one, else progress.faction (= the pilot's, kept by Profile.js), else the faction
 *  of the active loadout, else the default faction of data/loadout.json `start` (always a faction of the catalog) */
export function progressFaction(progress, catalog, faction) {
  for (const f of [faction, progress.faction, progress.active?.faction]) if (catalog.factions[f]) return f;
  return catalog.config.start.faction;
}

/**
 * First run (and repair of a damaged profile): applies the start kit of the pilot's faction (data/loadout.json `start`, startKit of
 * catalog.js) when the progress was never initialised, then makes sure the active loadout is valid and of that faction (owned parts
 * only; a broken one is repaired or replaced by the start loadout). `faction` = the pilot's faction (block C14; default: see
 * progressFaction). Returns true when anything changed.
 */
export function ensureStarted(progress, catalog, faction) {
  const start = catalog.config.start;
  const f = progressFaction(progress, catalog, faction);
  const kit = startKit(catalog, f);
  let changed = progress.faction !== f;
  progress.faction = f;
  if (!progress.initialized) {
    progress.initialized = true;
    progress.credits = clamp(start.credits, 0, PROGRESS_LIMITS.maxCredits);
    progress.owned = kit.owned.slice(0, PROGRESS_LIMITS.maxOwned);
    progress.active = null;
    changed = true;
  }
  // the basic parts every faction can mount stay owned even when the saved list lost them (a loadout must always be possible)
  for (const id of start.owned) if (getPart(catalog, id) && !progress.owned.includes(id)) { progress.owned.push(id); changed = true; }
  const owned = new Set(progress.owned);
  const fixed = progress.active ? repairLoadout(catalog, { ...progress.active, faction: f }, owned, f) : null;
  const next = fixed ?? repairLoadout(catalog, kit.loadout, owned, f) ?? copyLoadout(kit.loadout);
  if (!progress.active || LOADOUT_SLOTS.some((s) => progress.active[s] !== next[s]) || progress.active.faction !== next.faction) {
    progress.active = next;
    changed = true;
  }
  return changed;
}

/**
 * [C15] What a part needs before it can be bought: { kind: 'level', value } = the pilot level of data/progression.json
 * levelUnlocks ([C90] the only rule: a part not listed / no progression data = NO_GATE_LEVEL). gate = { progression, level }
 * of the active pilot. kind stays in the result for the callers (always 'level' since C90).
 */
export function buyRequirement(catalog, part, faction, gate = null) {
  const level = gate?.progression ? levelGate(gate.progression, part.id, faction) : null;
  return { kind: 'level', value: level ?? NO_GATE_LEVEL };   // NO_GATE_LEVEL: src/config/progression.js
}

/**
 * Can the player buy the part for this faction now? { ok, code, price, need } (price of the part also when it is refused).
 * [C15] gate = { progression, level }: the part needs the pilot level (code 'level'); [C90] without gate (no progression data)
 * the level is not checked (only credits). need = buyRequirement (what the text "from level N" shows).
 */
export function canBuy(progress, catalog, id, faction, gate = null) {
  const part = getPart(catalog, id);
  if (!part) return { ok: false, code: PROGRESS_ERROR.UNKNOWN_PART, price: 0, need: null };
  const need = buyRequirement(catalog, part, faction, gate);
  const result = (code) => ({ ok: code === null, code, price: part.price, need });
  if (progress.owned.includes(id)) return result(PROGRESS_ERROR.OWNED);
  if (faction && !availableTo(part, faction)) return result(PROGRESS_ERROR.FACTION);
  if (gate && !(Number.isInteger(gate.level) && gate.level >= need.value)) return result(PROGRESS_ERROR.LEVEL);
  if (progress.credits < part.price) return result(PROGRESS_ERROR.CREDITS);
  return result(null);
}

/** Buys a part: pays the price, adds it to `owned` ([C15] gate as in canBuy) */
export function buyPart(progress, catalog, id, faction, gate = null) {
  const r = canBuy(progress, catalog, id, faction, gate);
  if (!r.ok) return r;
  if (progress.owned.length >= PROGRESS_LIMITS.maxOwned) return { ok: false, code: PROGRESS_ERROR.INVALID, price: r.price };
  addCredits(progress, -r.price);
  progress.owned.push(id);
  return r;
}

/** Mounts an owned part into a slot of the active loadout (checked: slot, faction, torso fit) */
export function mountPart(progress, catalog, slot, id) {
  if (!LOADOUT_SLOTS.includes(slot)) return { ok: false, code: PROGRESS_ERROR.SLOT };
  const part = getPart(catalog, id);
  if (!part || part.section !== SLOT_SECTION[slot]) return { ok: false, code: PROGRESS_ERROR.UNKNOWN_PART };
  if (!progress.owned.includes(id)) return { ok: false, code: PROGRESS_ERROR.NOT_OWNED };
  const c = canMount(catalog, progress.active, slot, id, { owned: progress.owned });
  if (!c.ok) return { ok: false, code: c.code };
  progress.active = { ...copyLoadout(progress.active), [slot]: id };
  return { ok: true, code: null };
}

/**
 * Changes the faction of the progress and its active loadout: slots the new faction cannot mount are replaced by the cheapest owned
 * part that fits. { ok: false } when the faction is unknown or has no usable part. [C14] A pilot's faction is fixed: this is only a
 * repair of data (the workshop has no faction switch any more; Profile.js keeps the pilot's faction on every save).
 */
export function setFaction(progress, catalog, faction) {
  if (!catalog.factions[faction]) return { ok: false, code: PROGRESS_ERROR.FACTION };
  const fixed = repairLoadout(catalog, { ...progress.active, faction }, new Set(progress.owned), faction);
  if (!fixed) return { ok: false, code: PROGRESS_ERROR.INVALID };
  progress.active = fixed;
  progress.faction = faction;
  return { ok: true, code: null };
}

/** [C66] A slot name made valid: trimmed string matching PROGRESS_LIMITS.namePattern (max 24 characters, no < >), '' = no name;
 *  null = refused (not a string, too long, forbidden character) */
export function cleanSlotName(name) {
  if (typeof name !== 'string' || !PROGRESS_LIMITS.namePattern.test(name)) return null;
  return name.trim();
}

/**
 * Saves the active loadout into a saved slot (0 .. saveSlots-1). name: a string = that name (invalid = no name), undefined =
 * [C66] keep the name the slot already has (saving over a named slot keeps its name).
 */
export function saveSlot(progress, index, name = undefined) {
  if (!Number.isInteger(index) || index < 0 || index >= PROGRESS_LIMITS.saveSlots || !progress.active) return { ok: false, code: PROGRESS_ERROR.SLOT };
  const clean = name === undefined ? (progress.slots[index]?.name ?? '') : (cleanSlotName(name) ?? '');
  progress.slots[index] = { ...copyLoadout(progress.active), ...(clean ? { name: clean } : {}) };
  return { ok: true, code: null };
}

/**
 * [C66] Renames a saved slot without saving the loadout again. '' (or only spaces) removes the name (the UI then shows the
 * default name of the main role). { ok: false, code: 'slot' } = empty / bad slot, 'invalid' = refused name (the slot keeps its name).
 */
export function renameSlot(progress, index, name) {
  const saved = Number.isInteger(index) && index >= 0 && index < PROGRESS_LIMITS.saveSlots ? progress.slots[index] : null;
  if (!saved) return { ok: false, code: PROGRESS_ERROR.SLOT };
  const clean = cleanSlotName(name);
  if (clean === null) return { ok: false, code: PROGRESS_ERROR.INVALID };
  if (clean) saved.name = clean;
  else delete saved.name;
  return { ok: true, code: null };
}

/** Loads a saved slot as the active loadout (parts no longer owned / valid are repaired; [C14] a loadout of another faction is
 *  repaired to the pilot's faction). [C18] The saved cosmetics come along; with cosmetics = { catalog, owned } (the cosmetics
 *  catalog and profile.cosmetics.owned) an item that is unknown, of another faction or not owned is dropped (counts as repaired). */
export function loadSlot(progress, catalog, index, cosmetics = null) {
  const saved = Number.isInteger(index) ? progress.slots[index] : null;
  if (!saved) return { ok: false, code: PROGRESS_ERROR.SLOT };
  const f = progressFaction(progress, catalog);
  const fixed = repairLoadout(catalog, { ...saved, faction: f }, new Set(progress.owned), f);
  if (!fixed) return { ok: false, code: PROGRESS_ERROR.INVALID };
  const cosmeticsRepaired = cosmetics?.catalog ? repairLoadoutCosmetics(fixed, cosmetics.catalog, cosmetics.owned ?? []) : false;
  progress.active = fixed;
  return { ok: true, code: null, repaired: cosmeticsRepaired || LOADOUT_SLOTS.some((s) => fixed[s] !== saved[s]) || fixed.faction !== saved.faction };
}

/** Is the active loadout usable in the arena (valid and owned)? */
export const activeUsable = (progress, catalog) => !!progress.active && validateLoadout(catalog, progress.active, { owned: progress.owned }).ok;

// ---------------------------------------------------------------------------------------------------------------- rounds

/**
 * [C22] Adds the credits of a Solo / Multiplayer round (src/progression/credits.js roundCredits().net). Never takes credits away,
 * capped at PROGRESS_LIMITS.maxCredits. Returns { added, credits } (added = what really came in after the cap).
 */
export function addRoundCredits(progress, amount) {
  const before = progress.credits;
  if (Number.isFinite(amount) && amount > 0) addCredits(progress, amount);
  return { added: progress.credits - before, credits: progress.credits };
}

/**
 * [C26] The pilot's Defense record: keeps the highest wave reached (progress.defense.bestWave, cleaned by Profile.js).
 * Returns { best, previous, isRecord } (isRecord = this wave beat the old record; wave 0 never does).
 */
export function recordDefenseWave(progress, wave) {
  const previous = Number.isFinite(progress.defense?.bestWave) && progress.defense.bestWave > 0 ? Math.floor(progress.defense.bestWave) : 0;
  const w = Number.isFinite(wave) && wave > 0 ? Math.min(Math.floor(wave), PROGRESS_LIMITS.maxCount) : 0;
  const isRecord = w > previous;
  if (!progress.defense || typeof progress.defense !== 'object') progress.defense = { bestWave: previous };
  if (isRecord) progress.defense.bestWave = w;
  return { best: isRecord ? w : previous, previous, isRecord };
}
