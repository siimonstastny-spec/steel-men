// Steel Men – [P2711-W3] emergency supply command (rules and numbers: src/game/Supply.js).
//   { type: 'requestSupply', team }   the team buys one builder vehicle that appears next to its base. Dropped silently
//                                     when canRequestSupply says no (has HQ / builder / vehicle factory, cooldown, ore).
// Import this module once (main.js) so the command registers on every client. The AI submits the same command.
import { registerCommand } from './CommandBus.js';
import { canRequestSupply, executeSupply } from '../Supply.js';

export const SUPPLY_COMMAND = 'requestSupply';

/** Command object for UI / AI: commandBus.submit(supplyCommand(team)) */
export const supplyCommand = (team) => ({ type: SUPPLY_COMMAND, team });

registerCommand(SUPPLY_COMMAND, {
  validate: (world, cmd) => Number.isInteger(cmd.team) && canRequestSupply(world, cmd.team).ok,
  execute: (world, cmd) => executeSupply(world, cmd.team),
});
