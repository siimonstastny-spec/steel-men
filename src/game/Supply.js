// Steel Men – [P2711-W3] emergency supply: a team that lost its main building, every builder and every vehicle
// factory (but still owns a building) may buy ONE builder vehicle that appears next to its base.
// Pure rules + one action, used by the command (commands/supplyCommands.js), the HUD button (MatchUi) and the AI:
//   supplyNeeded(world, team)      does the team qualify (no finished main building, no builder, no vehicle factory,
//                                  at least one building)? Decides whether the button is shown at all
//   canRequestSupply(world, team)  → { ok, reason }  reason: '' | 'noMatch' | 'out' | 'hasHq' | 'hasBuilder' |
//                                  'hasFactory' | 'noBuildings' | 'noUnit' | 'cooldown' | 'cost'
//   supplyCost(world, team)        { ore: n } – costFactor × the builder's cost in costResource (race modifiers apply)
//   supplyCooldownLeft(world, team) seconds of sim time until the next request (0 = ready)
//   executeSupply(world, team)     pays, spawns the builder, starts the cooldown; false = nothing happened
// Numbers: stats.json rules.supply { builderUnit, costFactor, cooldown (s), costResource }. Cooldown is counted in
// sim ticks from the last request (world.supplyLast[team] = tick), so it needs no per-tick update.
// The builder "appears" at the free spot next to the building nearest to the centre of the finished buildings.
import { SIM } from '../config.js';
import { getStats, unitStats } from '../data/Stats.js';
import { teamHasBuilder } from './Victory.js';

const isLive = (u) => !u.destroyed && !u.dead && !u.removed;
const rules = () => getStats().rules?.supply ?? {};

/** Buildings that can anchor the base: not a wall piece or a turret on a wall, and able to give a spawn spot (a Structure –
 *  scenario / map objects in world.structures without findSpawnPoint / nextSpawnPoint never anchor) */
const isBaseStructure = (s) => !s.stats?.placement
  && typeof s.findSpawnPoint === 'function' && typeof s.nextSpawnPoint === 'function';

/** Is the team without finished main building, builder and vehicle factory, yet owning a building? */
export function supplyNeeded(world, team) {
  return supplyBlock(world, team) === '';
}

function supplyBlock(world, team) {
  if (!world.economy || !world.production) return 'noMatch';
  if (world.match?.eliminated?.has(team)) return 'out';
  let any = false;
  for (const s of world.structures) {
    if (s.team !== team || !isLive(s)) continue;
    any = true;
    if (s.complete && s.stats?.hq) return 'hasHq';
    if (s.produces?.includes('vehicle')) return 'hasFactory';
  }
  if (!any) return 'noBuildings';
  // production.hasBuilder also sees a builder queued or still entering the world (a requested supply counts at once)
  if (world.production.hasBuilder?.(team, null) ?? teamHasBuilder(world, team)) return 'hasBuilder';
  return '';
}

const builderId = () => rules().builderUnit ?? null;

/** Full price of one supply: { [costResource]: costFactor × builder cost } or null without a configured builder */
export function supplyCost(world, team) {
  const id = builderId();
  const race = world.production?.raceOf(team);
  if (!id || !getStats().vehicles?.[id]) return null;
  const resource = rules().costResource ?? 'ore';
  const base = unitStats('vehicles', id, race, team).cost?.[resource] ?? 0;
  return { [resource]: Math.ceil(base * (rules().costFactor ?? 1)) };
}

/** Sim seconds until `team` may request supply again (0 = now) */
export function supplyCooldownLeft(world, team) {
  const last = world.supplyLast?.[team];
  if (last === undefined || last > world.tick) return 0; // never used (or left over from an earlier match: tick restarted)
  const left = Math.round((rules().cooldown ?? 0) * SIM.tickRate) - (world.tick - last);
  return left > 0 ? left / SIM.tickRate : 0;
}

/** Can the team request supply now? */
export function canRequestSupply(world, team) {
  const block = supplyBlock(world, team);
  if (block) return { ok: false, reason: block };
  const cost = supplyCost(world, team);
  if (!cost) return { ok: false, reason: 'noUnit' };
  if (supplyCooldownLeft(world, team) > 0) return { ok: false, reason: 'cooldown' };
  if (!world.economy.canAfford(team, cost)) return { ok: false, reason: 'cost' };
  return { ok: true, reason: '' };
}

/** The building the supply appears at: the base structure nearest to the centre of the finished ones */
function anchorOf(world, team) {
  const mine = world.structures.filter((s) => s.team === team && isLive(s) && isBaseStructure(s));
  const done = mine.filter((s) => s.complete);
  const list = done.length ? done : mine;
  if (!list.length) return null;
  let cx = 0;
  let cz = 0;
  for (const s of list) { cx += s.position.x; cz += s.position.z; }
  cx /= list.length;
  cz /= list.length;
  let best = null;
  let bestD = Infinity;
  for (const s of list) { // world.structures order = creation order: ties resolve the same everywhere
    const d = (s.position.x - cx) ** 2 + (s.position.z - cz) ** 2;
    if (d < bestD) { bestD = d; best = s; }
  }
  return best;
}

/** Runs inside the simulation (command executor): pays, spawns the builder, starts the cooldown. */
export function executeSupply(world, team) {
  if (!canRequestSupply(world, team).ok) return false;
  const id = builderId();
  const race = world.production.raceOf(team);
  const stats = unitStats('vehicles', id, race, team);
  const anchor = anchorOf(world, team);
  if (!anchor) return false;
  const spot = { radius: stats.simBody?.radius };
  if (!anchor.findSpawnPoint(spot)) return false; // boxed in: nothing is charged
  if (!world.economy.pay(team, supplyCost(world, team))) return false;
  (world.supplyLast ??= {})[team] = world.tick;
  const at = anchor.nextSpawnPoint(spot); // the same free spot, now reserved for the arriving builder
  const result = world.production.spawn.vehicle(team, race, id, at, anchor);
  if (result?.eid != null) {
    world.holdSupply?.(result.eid, team, stats.supply ?? 0);
    world.production.pendingBuilders.push({ team, eid: result.eid });
    Promise.resolve(result).catch((err) => console.error(err));
  }
  return true;
}
