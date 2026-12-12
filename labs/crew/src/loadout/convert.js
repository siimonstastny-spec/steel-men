// STEEL MEN: Crew - loadout -> simulation data (block C6). A loadout becomes a mech entry and the derived weapons in the format
// of data/balance.json (`mechs`, `weapons`), packed as a "balance patch" that the arena merges into the loaded balance before
// resolveMatch() (docs/notes/c6-workshop.md). Pure and deterministic: same catalog + loadouts = same patch on every peer
// (network lobby, block C7: send the loadouts, every side builds the same patch).
//
//   const patch = buildBalancePatch(catalog, [{ id: 'crew_player', loadout }, { id: 'crew_enemy_m1_0', loadout: enemy }]);
//   // -> { mechs: { crew_player: {...} }, weapons: { w_RocketArm: {...} } }       (JSON-safe)
//   const balance2 = mergeBalancePatch(balance, patch);
//   resolveMatch(balance2, 'duel', { playerMech: 'crew_player', enemyMechs: ['crew_enemy_m1_0'] });
import { LOADOUT_IDS } from '../config/loadout.js';
import { summarize } from './loadout.js';
import { pilotMods, validateSkills } from '../progression/skills.js';   // [C16] pilot skill multipliers

const ID_RE = /^[a-z0-9_-]+$/i;
const DECIMALS = 100;
const r2 = (v) => Math.round(v * DECIMALS) / DECIMALS;

/**
 * Mech entry (balance.mechs format) of a loadout, built on the template mech (data/loadout.json baseMech): part HP, speeds,
 * turn rates, model, the two weapon ids [left, right] (null = empty mount). Returns { mech, weapons } where weapons = the derived
 * weapon definitions the mech uses; null when the loadout is invalid (validate it first).
 */
export function loadoutToMech(catalog, loadout) {
  const s = summarize(catalog, loadout);
  const base = catalog.baseMech;
  if (!s || !base) return null;
  const weapons = {};
  const ids = s.weapons.map((w) => {
    if (!w) return null;
    weapons[w.id] = catalog.weapons[w.id];
    return w.id;
  });
  const mech = {
    ...JSON.parse(JSON.stringify(base)),
    parts: { ...s.hp },
    walkSpeed: s.walk,
    reverseSpeed: s.reverse,
    sprintSpeed: s.sprint,
    accel: s.accel,
    brake: s.brake,
    legTurnRateDeg: s.turn,
    legTurnRateAtSprintDeg: r2((base.legTurnRateAtSprintDeg ?? s.turn) * s.turnFactor),
    legAlignRateDeg: r2((base.legAlignRateDeg ?? s.turn) * s.turnFactor),
    coolingFactor: s.cooling,        // x the heat dissipation in the simulation (block C8)
    // [C97 follow-up] a torso may aim up farther (base mech pitchUpDegByTorso, e.g. the Flak torso against aircraft)
    pitchUpDeg: base.pitchUpDegByTorso?.[loadout.torso] > 0 ? base.pitchUpDegByTorso[loadout.torso] : base.pitchUpDeg,
    model: s.model,
    // [C62] the loadout's part ids: which V2 parts the views draw (src/view/assets/mechModelKey.js); the simulation never
    // reads it. Built from the same loadout on every peer, so the network data fingerprint stays equal on both sides.
    // (named modelLoadout, not modelParts: MECH_VIEW.modelParts is the sim part -> model part map of the views)
    modelLoadout: { legs: loadout.legs, torso: loadout.torso, armL: loadout.armL, armR: loadout.armR },
    weapons: ids,
  };
  // shield arms (block C8, from summarize: the arm's HP split into the part and the shield): [left, right] =
  // { hp, absorb } | null; omitted when the loadout has none
  if (s.armShields?.[0] || s.armShields?.[1]) mech.armShields = s.armShields.map((x) => (x ? { ...x } : null));
  // [C83] passive part abilities (src/sim/abilities.js prepareAbilities): the list by slot and the RTS rules that bound
  // them; omitted when no part has any (the mech entry stays as before)
  if (s.abilities.length > 0) {
    mech.abilities = {
      list: s.abilities.map((a) => JSON.parse(JSON.stringify(a))),
      guardMin: catalog.rules.guardMinFactor,
      deflectMax: catalog.rules.deflectMaxChance,
      reflectFactor: catalog.rules.reflectDamageFactor,
    };
  }
  // [C85] torso / legs slot weapons (src/sim/auxWeapons.js): [torso id | null, legs id | null] + their definitions;
  // omitted when neither part has one (the mech entry stays as before)
  const aux = s.auxWeapons ?? [];
  if (aux[0] || aux[1]) {
    mech.auxWeapons = aux.map((a) => {
      if (!a || !catalog.weapons[a.id]) return null;
      weapons[a.id] = catalog.weapons[a.id];
      return a.id;
    });
  }
  // [C83] hover legs (RTS PhotonJetLegs mobility.strafe): faster side step, reverse walk x reverseSpeedFactor when faster
  // than the base (loadout.js summarize), pivot factor (C84); no strafeSpeedFactor (null) = the base strafeSpeedShare
  if (s.hover) {
    if (s.hover.strafeSpeedFactor != null) mech.strafeSpeedShare = s.hover.strafeSpeedFactor;
    mech.pivotTurnFactor = s.hover.pivotTurnFactor;
  }
  return { mech, weapons };
}

/**
 * Balance patch of several loadouts: entries [{ id, loadout, pilot? }] (id = mech id: letters, digits, _ -). Invalid loadouts are
 * skipped and listed in `skipped` (not part of the patch itself, which stays JSON-safe).
 * [C16] pilot = { level, skills } (the pilot driving that mech) + `progression` (cleaned data/progression.json): the skills are
 * validated for the level (progression/skills.js) and their multipliers go into the mech entry as `pilotMods` (src/sim/pilot.js).
 * No pilot, no progression data or no spent point = no pilotMods (the mech entry stays exactly as before C16). Weapons are
 * shared by id, so the pilot bonus never touches them.
 */
export function buildBalancePatch(catalog, entries, progression = null) {
  const patch = { mechs: {}, weapons: {} };
  const skipped = [];
  for (const e of entries) {
    const built = typeof e?.id === 'string' && ID_RE.test(e.id) ? loadoutToMech(catalog, e.loadout) : null;
    if (!built) { skipped.push(e?.id ?? null); continue; }
    const mods = progression && e.pilot ? pilotEntryMods(progression, e.pilot) : null;
    if (mods) built.mech.pilotMods = mods;
    patch.mechs[e.id] = built.mech;
    Object.assign(patch.weapons, built.weapons);
  }
  return { patch, skipped };
}

/** [C16] pilotMods of a patch entry's pilot { level, skills } (validated), null = none */
export function pilotEntryMods(progression, pilot) {
  const { skills } = validateSkills(progression, pilot.level, pilot.skills);
  const mods = pilotMods(progression, skills);
  return Object.keys(mods).length > 0 ? mods : null;
}

/**
 * [C16] A patch with pilotMods on one mech entry (a new object; the patch itself is not changed). Used where the patch is built
 * without the pilot (single player: session.js buildSession builds it, the arena adds the active pilot's mods to the player
 * mech). mods = pilotMods(...) result; empty / null or a mech id missing in the patch = the patch unchanged.
 */
export function withPilotMods(patch, mechId, mods) {
  if (!patch?.mechs?.[mechId] || !mods || Object.keys(mods).length === 0) return patch;
  return { ...patch, mechs: { ...patch.mechs, [mechId]: { ...patch.mechs[mechId], pilotMods: { ...mods } } } };
}

/**
 * [C16] A pilot without its own loadout plays the data's default mech (balance.mechs[fromId], shared with bots): a copy of that
 * entry under `id` carries the pilot's multipliers, so nobody else gets them. Returns a new balance; the same one when there are
 * no mods, fromId is unknown or `id` already exists (a loadout mech - it got its mods through the patch).
 */
export function withPilotCopy(balance, id, fromId, mods) {
  const from = balance?.mechs?.[fromId];
  if (!from || balance.mechs[id] || !mods || Object.keys(mods).length === 0) return balance;
  return { ...balance, mechs: { ...balance.mechs, [id]: { ...from, pilotMods: { ...mods } } } };
}

/**
 * [C16] Single player: the player mech (match.mechs[0]) is the data's default mech -> it is replaced by a copy under `mechId`
 * (LOADOUT_IDS.playerMech) with the pilot's multipliers (withPilotCopy). Returns { balance, match } (new objects; the same ones
 * when there are no mods, the player already plays `mechId` or `mechId` is taken).
 */
export function withDefaultMechPilot(balance, match, mechId, mods) {
  const own = match?.mechs?.[0]?.mech;
  if (!own || own === mechId) return { balance, match };
  const next = withPilotCopy(balance, mechId, own, mods);
  if (next === balance) return { balance, match };
  return {
    balance: next,
    match: { ...match, playerMech: mechId, mechs: match.mechs.map((e, i) => (i === 0 ? { ...e, mech: mechId } : e)) },
  };
}

/** Clean copy of a patch received from outside (network, settings): only well-formed mech / weapon entries survive */
export function cleanBalancePatch(patch) {
  const out = { mechs: {}, weapons: {} };
  if (!patch || typeof patch !== 'object') return out;
  const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
  for (const [id, m] of Object.entries(patch.mechs ?? {})) {
    if (ID_RE.test(id) && isObj(m) && isObj(m.parts) && Array.isArray(m.weapons)) out.mechs[id] = m;
  }
  for (const [id, w] of Object.entries(patch.weapons ?? {})) {
    if (ID_RE.test(id) && isObj(w) && typeof w.type === 'string') out.weapons[id] = w;
  }
  return out;
}

/** balance + patch as a new object (balance itself is not changed); a patch entry replaces an entry with the same id */
export function mergeBalancePatch(balance, patch) {
  if (!patch) return balance;
  const clean = cleanBalancePatch(patch);
  return { ...balance, mechs: { ...balance.mechs, ...clean.mechs }, weapons: { ...balance.weapons, ...clean.weapons } };
}

/** Mech id of the enemy `index` of a session `key` built from catalog loadouts (the old missions until C90; kept for the
 *  campaign's enemy loadouts, block C91+) */
export const enemyMechId = (key, index) => `${LOADOUT_IDS.enemyMechPrefix}${String(key).replace(/[^a-z0-9_-]/gi, '_')}_${index}`;
