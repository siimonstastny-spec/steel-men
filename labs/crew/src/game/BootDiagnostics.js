// STEEL MEN: Crew - data for the diagnostics of the cockpit start-up (block C9): the REAL parts of the player's mech.
// Health comes from the simulation (sim.player: def.parts + partHp), names from the active loadout of the workshop (C6) when this
// match uses one (settings.arenaOptions.balancePatch holds the player mech), energy split from the PlayerController. No DOM.
//
//   boot.setDiagnostics(buildDiagnostics(sim, { energy: controller.energy, loadout, catalog, partName }));
import { BOOT_PART_SLOTS, LOADOUT_IDS, LOADOUT_SLOTS } from '../config.js';
import { getPart } from '../loadout/catalog.js';

const FULL = 1;

/**
 * The loadout the player mech of this match was built from: the active loadout of the progress when the arena options carry a
 * workshop patch for the player mech, else null (the mode's default mech).
 * @param {object} settings  settings handed to mountArena
 * @param {object|null} progress  getProgress()
 */
export function playerLoadout(settings, progress) {
  const patched = !!settings?.arenaOptions?.balancePatch?.mechs?.[LOADOUT_IDS.playerMech];
  return patched && progress?.active ? progress.active : null;
}

/**
 * @param {object} sim  ArenaSim (or the client mirror): sim.player.def.parts, sim.player.partHp
 * @param {{ energy?: {shield:number,weapons:number,move:number}|null, loadout?: object|null, catalog?: object|null,
 *           partName?: (part: object) => string }} [o]
 * @returns {{ parts: Array<{slot: string, name: string, hp: number}>, energy: object|null }}
 */
export function buildDiagnostics(sim, { energy = null, loadout = null, catalog = null, partName = null } = {}) {
  const mech = sim.player;
  const defParts = mech.def.parts;
  const parts = [];
  for (const slot of LOADOUT_SLOTS) {
    const ids = BOOT_PART_SLOTS[slot];
    let share = 0;
    let n = 0;
    for (let i = 0; i < defParts.length; i++) {
      if (!ids.includes(defParts[i].id)) continue;
      share += defParts[i].hp > 0 ? mech.partHp[i] / defParts[i].hp : 0;
      n++;
    }
    if (n === 0) continue;
    const part = catalog && loadout ? getPart(catalog, loadout[slot]) : null;
    parts.push({ slot, name: part && partName ? partName(part) : '', hp: share / n });
  }
  return { parts, energy: energy ? { shield: energy.shield ?? FULL, weapons: energy.weapons ?? FULL, move: energy.move ?? FULL } : null };
}
