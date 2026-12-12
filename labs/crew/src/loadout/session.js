// STEEL MEN: Crew - the arena session of a Solo round (block C6, moved out of missions.js when block C90 removed the old
// missions): mode + options + the balance patch of the active loadout. Pure and deterministic (no I/O, no DOM).
//
//   const session = buildSession(catalog, { loadout, setup, cosmetics });   // -> { arenaMode, arenaOptions }
import { LOADOUT_IDS } from '../config/loadout.js';
import { buildBalancePatch } from './convert.js';
import { validateLoadout } from './loadout.js';
import { cleanCosmeticsShape } from '../cosmetics/shape.js';     // [C18] cosmetics of the player (looks only)
import { repairCosmetics } from '../cosmetics/loadout.js';

/**
 * What main.js passes to mountArena: { arenaMode, arenaOptions } (settings.arenaMode / settings.arenaOptions) for a Solo round:
 * the battle setup { mode, enemies, difficulty } (duel: enemies + difficulty; the AI mechs of balance.json).
 * `loadout` = the active loadout (null / invalid: the arena keeps the mode's default mech, no balance patch).
 * The balance patch (arenaOptions.balancePatch) holds the player mech + its weapons: the arena merges it into the loaded balance
 * BEFORE resolveMatch (mergeBalancePatch in convert.js).
 * [C18] arenaOptions.cosmetics = { <balance mech id>: { slot: id } } of the player when it wears any (looks only: resolveMatch and
 * the simulation ignore it; the menu hands it to the view, src/cosmetics/matchCosmetics.js). With `cosmetics` (the cosmetics
 * catalog) items that are unknown / of another slot / of another faction are dropped; ownership is checked by the workshop when
 * they are put on.
 */
export function buildSession(catalog, { loadout = null, setup = null, cosmetics = null } = {}) {
  const entries = [];
  const playerOk = loadout && validateLoadout(catalog, loadout).ok;
  if (playerOk) entries.push({ id: LOADOUT_IDS.playerMech, loadout });
  const options = {};
  const mode = setup?.mode ?? 'duel';
  if (mode === 'duel') { options.enemies = setup?.enemies; options.difficulty = setup?.difficulty; }
  if (playerOk) options.playerMech = LOADOUT_IDS.playerMech;
  const { patch } = buildBalancePatch(catalog, entries);
  if (Object.keys(patch.mechs).length > 0) options.balancePatch = patch;
  // [C18] who wears what (only mechs that are in the patch: their balance id is what the view looks up)
  const worn = {};
  for (const e of entries) {
    if (!patch.mechs[e.id] || !e.loadout?.cosmetics) continue;
    const c = cosmetics ? repairCosmetics(cosmetics, e.loadout.cosmetics, { faction: e.loadout.faction }).cosmetics : cleanCosmeticsShape(e.loadout.cosmetics);
    if (c) worn[e.id] = c;
  }
  if (Object.keys(worn).length > 0) options.cosmetics = worn;
  return { arenaMode: mode, arenaOptions: options };
}
