// STEEL MEN: Crew - the arena session of a campaign mission (block C92): what MainMenu hands to main.js / mountArena -
// { arenaMode: 'campaign', arenaOptions } - built from the mission (data/campaign.json), its checked script and the save.
// Pure and deterministic (no I/O, no DOM).
//
//   const session = buildMissionSession(catalog, { mission, script, save, data? });   // null when it cannot be played
//   [C99] data (default campaignNow()): a replay of a done mission gets the choices' effects of its first play again
//
// The player drives the EMPLOYER's mech (mission.mech), never the pilot's own loadout, and no pilot skill applies (the
// campaign does not touch the pilot: one "mercenary" for everyone, docs/blocks/C92.md): the balance patch carries the mech
// without pilotMods and arenaOptions.campaign tells the arena not to add them (Arena.js withActivePilot). The groups'
// loadout mechs become patch entries (mission.js missionMechId); the choices' effects that apply to this mission are summed.
import { CAMPAIGN_MISSION } from '../config/campaign.js';
import { LOADOUT_IDS } from '../config/loadout.js';
import { buildBalancePatch } from '../loadout/convert.js';
import { effectsFor, effectTotals } from './progress.js';
import { campaignNow } from './data.js';   // [C99] the campaign data for replays (effectsFor)
import { isLoadoutMech, missionMechId } from './mission.js';

/** The employer's mech as a workshop loadout (the faction of the mech; parts as the data names them) */
export const missionLoadout = (mech) => (mech ? { faction: mech.faction, legs: mech.legs, torso: mech.torso, armL: mech.armL, armR: mech.armR } : null);

/**
 * @param {object} catalog  part catalog (HangarContext / loadout/data.js)
 * @param {{ mission: object, script: object, save: object }} o  mission = cleaned C91 mission, script = cleanMissionScript's
 *   script (ok), save = profile.campaign
 * @returns {{ arenaMode: string, arenaOptions: object, missionId: string, loadout: object } | null}
 */
export function buildMissionSession(catalog, { mission, script, save, data = campaignNow() }) {
  // [C94] on foot (mission.mech null): mech 0 = the script's playerMech (the mech it boards; mission.js checked it)
  const mech = mission?.mech ?? (isLoadoutMech(script?.playerMech) ? script.playerMech : null);
  if (!mech || !script || !catalog) return null;
  const loadout = missionLoadout(mech);
  const entries = [{ id: LOADOUT_IDS.playerMech, loadout }];
  const groups = (Array.isArray(script.groups) ? script.groups : []).map((g) => {
    if (!isLoadoutMech(g?.mech)) return g;
    const id = missionMechId(script.id, g.id);
    entries.push({ id, loadout: missionLoadout(g.mech) });
    return { ...g, mech: id };
  });
  const { patch, skipped } = buildBalancePatch(catalog, entries);   // no progression: no pilot bonus on any mech
  if (skipped.includes(LOADOUT_IDS.playerMech)) return null;
  const effects = effectTotals(effectsFor(save, mission.id, data));   // [C99] data: a replay gets its first play's effects
  return {
    arenaMode: CAMPAIGN_MISSION.mode,
    missionId: mission.id,
    loadout,   // the employer's mech (cockpit, diagnostics)
    arenaOptions: {
      arena: mission.arena,
      playerMech: LOADOUT_IDS.playerMech,
      balancePatch: patch,
      campaign: {
        mission: mission.id,
        script: { ...script, groups },
        effects,
        conditions: [...(mission.conditions ?? [])],
        variant: mission.variant ?? null,
        // [C96] the player's difficulty choice + the chapter (its profile): campaignPlan.js computes the levers once
        difficulty: save?.difficulty ?? null,
        chapter: mission.chapter ?? null,
        campaignFlags: { ...(save?.flags ?? {}) },   // [C98 parley] the save's flags (parley outcomes) for the script's ifFlag
      },
      campaignLoadout: loadout,   // [C92] Arena.js: the cockpit / diagnostics show the employer's mech
    },
  };
}
