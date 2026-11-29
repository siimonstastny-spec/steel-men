// Steel Men – per-player simulation options [P2711-W1] (docs/notes/p2711-w1.md).
//   { type: PLAYER_OPTIONS.commandType ('setPlayerOption'), team, key, value: boolean }
// A player's own setting that changes how the simulation treats THEIR units (e.g. noAttackEmptyMechs). A command, not a
// lobby field: it lives in each player's profile and may change mid-match, so it travels with the command stream and
// every client switches it on the same tick. State: world.playerOptions[team][key]; a team that never sent the command
// (AI) reads PLAYER_OPTIONS.defaults. Simulation code reads it through playerOption().
import { registerCommand } from './CommandBus.js';
import { PLAYER_OPTIONS } from '../../config.js';

/** Value of a player option for a team (the default while the team never set it). No allocation. */
export function playerOption(world, team, key) {
  const v = world?.playerOptions?.[team]?.[key];
  return v === undefined ? PLAYER_OPTIONS.defaults[key] : v;
}

registerCommand(PLAYER_OPTIONS.commandType, {
  validate: (world, cmd) => PLAYER_OPTIONS.keys.includes(cmd.key) && typeof cmd.value === 'boolean'
    && Number.isInteger(cmd.team) && cmd.team >= 0 && cmd.team < (world.economy?.races?.length ?? 0),
  execute(world, cmd) {
    world.playerOptions ??= {};
    (world.playerOptions[cmd.team] ??= {})[cmd.key] = cmd.value;
  },
});
