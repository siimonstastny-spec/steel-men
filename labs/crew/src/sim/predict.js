// STEEL MEN: Crew - a light context for stepping one mech's body outside ArenaSim (block C4b, client prediction of C7).
// stepMechBody (mech.js) reads only { world, rules, mechs, targets } and pushes into { events }; this builds that object
// once (no full simulation, no brains, no projectiles). The client keeps its own copy of its mech, steps it with its
// own commands and corrects it from the host's snapshots.
//
//   const ctx = createStepContext({ world: buildWorld(balance, arena, match, ARENA_RULES), rules: ARENA_RULES,
//     mechs: [createMech(world.arena.mechSpawns[i], i), ...] });
//   ctx.events.clear(); stepMechBody(ctx, ctx.mechs[i], cmd, 1 / ARENA_RULES.sim.hz);
//
// Pure (no three.js, DOM, clock or randomness): stepMechBody draws no random numbers.

import { EventBuffer } from './events.js';

/**
 * @param {{ world: object, rules: object, mechs: object[], targets?: object[], eventCapacity?: number }} o
 *   world = buildWorld(...) result (heat, energy, shield, arena), rules = ARENA_RULES, mechs = mech states
 *   (createMech; the others only block movement), targets = test-arena targets (usually none), eventCapacity =
 *   event buffer size (default rules.sim.maxEvents)
 * @returns {{ world, rules, mechs, targets, events: EventBuffer }} usable as `sim` for stepMechBody
 */
export function createStepContext({ world, rules, mechs, targets = [], eventCapacity = rules.sim.maxEvents }) {
  return { world, rules, mechs, targets, events: new EventBuffer(eventCapacity) };
}
