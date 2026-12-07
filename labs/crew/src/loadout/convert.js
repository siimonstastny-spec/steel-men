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
    model: s.model,
    weapons: ids,
  };
  // shield arms (block C8, from summarize: the arm's HP split into the part and the shield): [left, right] =
  // { hp, absorb } | null; omitted when the loadout has none
  if (s.armShields?.[0] || s.armShields?.[1]) mech.armShields = s.armShields.map((x) => (x ? { ...x } : null));
  return { mech, weapons };
}

/**
 * Balance patch of several loadouts: entries [{ id, loadout }] (id = mech id: letters, digits, _ -). Invalid loadouts are skipped
 * and listed in `skipped` (not part of the patch itself, which stays JSON-safe).
 */
export function buildBalancePatch(catalog, entries) {
  const patch = { mechs: {}, weapons: {} };
  const skipped = [];
  for (const e of entries) {
    const built = typeof e?.id === 'string' && ID_RE.test(e.id) ? loadoutToMech(catalog, e.loadout) : null;
    if (!built) { skipped.push(e?.id ?? null); continue; }
    patch.mechs[e.id] = built.mech;
    Object.assign(patch.weapons, built.weapons);
  }
  return { patch, skipped };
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

/** Mech id of the enemy `index` of a mission */
export const enemyMechId = (missionId, index) => `${LOADOUT_IDS.enemyMechPrefix}${String(missionId).replace(/[^a-z0-9_-]/gi, '_')}_${index}`;
