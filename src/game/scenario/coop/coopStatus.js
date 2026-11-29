// Steel Men – [K7] read-only co-op state for the UI (scenario.coopStatus(team, out), docs/notes/k7-sim.md).
// Rules come from scenarioCommands.js (same functions validate scnGive / scnReinforce), so the UI never offers what the
// simulation would reject. Never called by the simulation; reuses `out` (no allocation per read).
import { SCENARIO } from '../../../config.js';
import {
  isCoopPairTeams, giveSentThisTick, cooldownLeft, isBaseless, reinforceBlock, hasDropPoint, reinforceCooldownTicks,
} from '../../commands/scenarioCommands.js';

const dropCache = new WeakMap(); // scenario -> boolean[] per team (start points never move during a mission)

function dropOk(sc, to) {
  let list = dropCache.get(sc);
  if (!list) dropCache.set(sc, list = []);
  if (list[to] === undefined) list[to] = hasDropPoint(sc.world, to);
  return list[to];
}

/** Human partner of `team` in a co-op mission (the other human team), -1 when none */
export function partnerOf(sc, team) {
  if (!sc?.coop) return -1;
  const humans = sc.humanTeams;
  for (let i = 0; i < humans.length; i++) if (humans[i] !== team && sc.isCoopHuman(humans[i])) return humans[i];
  return -1;
}

/**
 * Co-op state of `team` (DESIGN 4.5 rules) written into `out`:
 *   coop                     co-op mission and `team` is one of its human sides (false → the rest are defaults)
 *   team, partner            teams (partner -1 = none)
 *   canGive                  scnGive to the partner can pass now (economy, pair, something in stock, per-tick cap left)
 *   giveLeft, giveMax        ore + energy still allowed this tick / per tick
 *   reinforceCost            SCENARIO.coop.reinforce.cost (shared config object – read only)
 *   reinforceCooldownTicks   full cooldown; reinforceReadyInTicks = ticks left (0 = ready)
 *   partnerNeedsReinforce    partner has no finished building and no builder (the button makes sense)
 *   selfBaseless             `team` itself is in that state (it cannot pay a drop; the partner may reinforce it)
 *   canReinforce             scnReinforce(team → partner) would pass validation now
 *   reinforceBlocked         null or why not: 'notCoop' | 'partnerHasBase' | 'selfBaseless' | 'cooldown' | 'noForces' |
 *                            'noDrop' | 'noDropPoint' | 'cost'
 * @param {import('../Scenario.js').Scenario} sc
 * @param {number} team
 * @param {object} [out]
 */
export function coopStatus(sc, team, out = {}) {
  const world = sc?.world;
  const partner = partnerOf(sc, team);
  const coop = !!world && partner >= 0 && isCoopPairTeams(world, team, partner);
  const cfg = SCENARIO.coop;
  out.coop = coop;
  out.team = team;
  out.partner = partner;
  out.giveMax = cfg.giveMax;
  out.reinforceCost = cfg.reinforce.cost;
  out.reinforceCooldownTicks = reinforceCooldownTicks();
  if (!coop) {
    out.canGive = false; out.giveLeft = 0; out.reinforceReadyInTicks = 0;
    out.partnerNeedsReinforce = false; out.selfBaseless = false; out.canReinforce = false; out.reinforceBlocked = 'notCoop';
    return out;
  }
  const eco = world.economy;
  const giveLeft = Math.max(0, cfg.giveMax - giveSentThisTick(world, team));
  out.giveLeft = giveLeft;
  out.canGive = !!eco && giveLeft > 0 && (eco.amount(team, 'ore') >= 1 || eco.amount(team, 'energy') >= 1);
  out.reinforceReadyInTicks = cooldownLeft(world, team);
  out.partnerNeedsReinforce = isBaseless(world, partner);
  out.selfBaseless = isBaseless(world, team);
  out.reinforceBlocked = reinforceBlock(world, team, partner, dropOk(sc, partner));
  out.canReinforce = out.reinforceBlocked === null;
  return out;
}
