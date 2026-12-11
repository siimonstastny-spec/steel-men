// STEEL MEN: Crew - model key of a mech (block C62): which V2 parts a mech is drawn with. Pure (no three.js, no DOM), so the
// loadout code, the arena and the views can all build the same key.
//
//   mechModelKey('mars', { legs: 'Armor.legs', torso: 'Basic.torso', armL: 'GattlingGun.arm', armR: 'Shield.arm' })
//     -> 'mars|Armor.legs||GattlingGun.arm|Shield.arm'     (Basic parts / missing slots are left empty)
//   mechModelKey('mars', null) -> 'mars'                   (the faction's Basic V2 mech)
//   parseMechModelKey(key) -> { type, parts: { legs, torso, armL, armR } | null }
//   modelPartsOfEntry(entry) -> loadout parts of a match balance mech entry (entry.modelLoadout) or null
//   modelPartsFor(parts, typeL, typeR) -> parts, else the arms per weapon type ('@rapid'...) - the one rule of every view
//   weaponArmPart('rapid') -> '@rapid' (a bot without a loadout: the faction's arm for that weapon type, data weaponArms)
//
// type = data/models.json mechTypes id (the faction's model type); part ids = data/rts/stats.json `<Set>.<section>`
// (src/loadout/catalog.js partId). Which file a part id draws is data (data/models-v2.json), resolved by ModelLibrary.

/** Slots of a key, in key order */
export const MODEL_KEY_SLOTS = ['legs', 'torso', 'armL', 'armR'];
const SEP = '|';
const BASIC_SET = 'Basic';

const isBasic = (id) => typeof id !== 'string' || id === '' || id.startsWith(`${BASIC_SET}.`);

/**
 * Arm "part" of a mech without a loadout (bots of data/balance.json): '@<weapon type>' = the faction's arm for that Crew
 * weapon type (data/models-v2.json factions.<f>.weaponArms), Basic when the data has none. null type = Basic.
 */
export const weaponArmPart = (weaponType) => (typeof weaponType === 'string' && weaponType !== '' ? `@${weaponType}` : null);

/** Key of a model type + loadout parts ({ legs, torso, armL, armR } part ids, any may be missing) */
export function mechModelKey(type, parts) {
  if (typeof type !== 'string' || type === '') return null;
  if (!parts || typeof parts !== 'object') return type;
  const ids = MODEL_KEY_SLOTS.map((s) => (isBasic(parts[s]) ? '' : String(parts[s]).replaceAll(SEP, '')));
  return ids.every((id) => id === '') ? type : [type, ...ids].join(SEP);
}

/** { type, parts } of a key (parts null = all Basic) */
export function parseMechModelKey(key) {
  if (typeof key !== 'string' || key === '') return { type: null, parts: null };
  const bits = key.split(SEP);
  if (bits.length === 1) return { type: key, parts: null };
  const parts = {};
  MODEL_KEY_SLOTS.forEach((s, i) => { parts[s] = bits[i + 1] || null; });
  return { type: bits[0], parts };
}

/**
 * Loadout parts of a mech entry of the MATCH BALANCE (balance.mechs[id], network: net.balance - the compiled sim def does
 * not carry them): entry.modelLoadout { legs, torso, armL, armR } written by src/loadout/convert.js loadoutToMech, else
 * null (a mech without a loadout: see modelPartsFor).
 */
export function modelPartsOfEntry(entry) {
  const own = entry && typeof entry === 'object' ? entry.modelLoadout : null;
  return own && typeof own === 'object' ? own : null;
}

/**
 * Parts a mech is drawn with: its loadout parts, else (no loadout: bots of data/balance.json, default mechs) the faction's
 * arm per Crew weapon type of each side (weaponArmPart), Basic legs / torso. Every view uses this one rule, so the cockpit,
 * the opponents and the spectator see the same arms.
 */
export function modelPartsFor(loadoutParts, weaponTypeL, weaponTypeR) {
  if (loadoutParts && typeof loadoutParts === 'object') return loadoutParts;
  return { legs: null, torso: null, armL: weaponArmPart(weaponTypeL), armR: weaponArmPart(weaponTypeR) };
}
