// Steel Men – [K1d] campaign scenario commands (DESIGN 4.5). Import this module once (main.js) so the commands
// register on every client. All state lives in world.scenario (cmdState: plain numbers, hashed by Scenario), so the
// commands are deterministic and replay-safe. Without world.scenario every command is dropped silently.
//   { type: 'scnSkip', team }                       vote to skip the running dialog / cutscene (Scenario.skipVote)
//   { type: 'scnGive', team, to, ore, energy }      coop only: send resources to the human ally (whole numbers,
//                                                   ≤ own stock, at most SCENARIO.coop.giveMax per team and tick)
//   { type: 'scnReinforce', team, to }              coop only: drop a builder + units at the start of ally `to`, who has
//                                                   no building and no builder; costs SCENARIO.coop.reinforce.cost, cooldown
// Reinforcement units per race: scenario.data.profiles.reinforce[race] = { builder, units[] } (data/campaign/profiles.json).
import { registerCommand } from './CommandBus.js';
import { SCENARIO, SIM } from '../../config.js';
import { isLive } from '../scenario/Zones.js'; // [K7] isBaseless inlines Victory.teamHasBuilder (same rule)

export const SCN_SKIP = 'scnSkip';
export const SCN_GIVE = 'scnGive';
export const SCN_REINFORCE = 'scnReinforce';

/** Command objects for UI / autopilot: commandBus.submit(scnSkipCommand(team)) */
export const scnSkipCommand = (team) => ({ type: SCN_SKIP, team });
export const scnGiveCommand = (team, to, ore = 0, energy = 0) => ({ type: SCN_GIVE, team, to, ore, energy });
export const scnReinforceCommand = (team, to) => ({ type: SCN_REINFORCE, team, to });

const RESOURCES = ['ore', 'energy'];
const TAG_REINFORCE = 'reinforce';

const isTeam = (world, t) => Number.isInteger(t) && t >= 0 && t < (world.scenario?.def?.sides?.length ?? 0);
/** Side controlled by a human (solo player, coop partner) */
const isHuman = (sc, t) => !!sc.isHuman?.(t);
/** [K7] Two different human sides of the coop mission (the pair scnGive / scnReinforce work between) – also for coopStatus */
export function isCoopPairTeams(world, team, to) {
  const sc = world.scenario;
  return !!sc && isTeam(world, team) && isTeam(world, to) && team !== to
    && isHuman(sc, team) && isHuman(sc, to) && !!sc.isCoopHuman?.(team) && !!sc.isCoopHuman?.(to);
}
const isCoopPair = (world, cmd) => isCoopPairTeams(world, cmd.team, cmd.to);

/** cmdState: only numbers (hashed after sorting keys) */
const state = (sc) => (sc.cmdState ??= {});

// [K7] cmdState keys per team, built once (no string per validation / status read)
const KEYS = { giveTick: [], giveSum: [], reinfTick: [] };
const keyOf = (prefix, team) => (KEYS[prefix][team] ??= `${prefix}${team}`);

/** [K7] ore + energy `team` has already sent in the current tick (scnGive per-tick cap) */
export function giveSentThisTick(world, team) {
  const st = world.scenario?.cmdState;
  return st?.[keyOf('giveTick', team)] === world.tick ? (st[keyOf('giveSum', team)] ?? 0) : 0;
}

// ---------- scnSkip ----------
registerCommand(SCN_SKIP, {
  validate: (world, cmd) => !!world.scenario && isTeam(world, cmd.team) && isHuman(world.scenario, cmd.team)
    && typeof world.scenario.skipVote === 'function',
  execute: (world, cmd) => { world.scenario.skipVote(cmd.team); },
});

// ---------- scnGive ----------
const amountOf = (v) => (Number.isInteger(v) && v >= 0 && v <= SCENARIO.coop.giveMax ? v : -1); // garbage / over the per-tick cap = -1

registerCommand(SCN_GIVE, {
  validate: (world, cmd) => {
    if (!world.economy || !isCoopPair(world, cmd)) return false;
    const ore = amountOf(cmd.ore ?? 0);
    const energy = amountOf(cmd.energy ?? 0);
    if (ore < 0 || energy < 0 || ore + energy === 0) return false;
    if (ore > world.economy.amount(cmd.team, 'ore') || energy > world.economy.amount(cmd.team, 'energy')) return false;
    return giveSentThisTick(world, cmd.team) + ore + energy <= SCENARIO.coop.giveMax;
  },
  execute: (world, cmd) => {
    const eco = world.economy;
    const st = state(world.scenario);
    const given = { ore: 0, energy: 0 };
    for (const r of RESOURCES) {
      const want = cmd[r] ?? 0;
      if (!want) continue;
      // the receiver's storage may be full (energy cap): only what fits leaves the sender
      const room = Math.max(0, eco.capOf(r, cmd.to) - eco.amount(cmd.to, r));
      const n = Math.min(want, Math.floor(room));
      if (n <= 0) continue;
      eco.add(cmd.team, r, -n, 'spend');
      world.scenario.giveResource(cmd.to, r, n);
      given[r] = n;
    }
    const total = given.ore + given.energy;
    const tickKey = keyOf('giveTick', cmd.team);
    const sumKey = keyOf('giveSum', cmd.team);
    if (st[tickKey] !== world.tick) { st[tickKey] = world.tick; st[sumKey] = 0; }
    st[sumKey] += total;
    return given;
  },
});

// ---------- scnReinforce ----------
export const reinforceCooldownTicks = () => Math.round(SCENARIO.coop.reinforce.cooldownSeconds * SIM.tickRate);

/** Ticks until `team` may reinforce again (0 = ready); cmdState `reinfTick<team>` = tick of the last drop (absent = never) */
export function cooldownLeft(world, team) {
  const last = world.scenario?.cmdState?.[keyOf('reinfTick', team)];
  if (last === undefined || last > world.tick) return 0;
  return Math.max(0, reinforceCooldownTicks() - (world.tick - last));
}

/**
 * Does `team` own no finished building (scenario entities do not count) and no builder? (a reinforcement is allowed)
 * [K7] loops instead of some(): same result as before (Victory.teamHasBuilder), no closure per call (coopStatus reads it per frame)
 */
export function isBaseless(world, team) {
  const structures = world.structures;
  for (let i = 0; i < structures.length; i++) {
    const s = structures[i];
    if (s.team === team && s.complete && isLive(s) && !s.isEntity) return false;
  }
  const vehicles = world.vehicles;
  for (let i = 0; i < vehicles.length; i++) {
    const v = vehicles[i];
    if (v.team === team && isLive(v) && v.canConstruct) return false;
  }
  return true;
}

/** Reference of the drop place (Forces resolves it): start of the side (also a coop partner's '1b'); null = side has no start */
function dropRef(world, to) {
  const sc = world.scenario;
  const id = sc.def.sides[to]?.id;
  return id && sc.points(`start:${id}`).length ? `start:${id}` : null;
}

/** Profile entry of the drop (profiles.json → reinforce[race]: builder + units), or null when the race has none */
const dropEntry = (world, to) => {
  const entry = world.scenario.data?.profiles?.reinforce?.[world.scenario.def.sides[to]?.race];
  return entry?.builder ? entry : null;
};

/** Units of the drop from data (profiles.json → reinforce[race]: builder + units), or null when the race has no entry */
function dropSpecs(world, to) {
  const entry = dropEntry(world, to);
  return entry ? [{ unit: entry.builder, n: 1 }, ...(entry.units ?? [])] : null;
}

/**
 * [K7] Why `team` cannot reinforce `to` right now (null = it can) – the rules of scnReinforce.validate, in the same order.
 * Reasons: 'notCoop' | 'partnerHasBase' | 'selfBaseless' | 'cooldown' | 'noForces' | 'noDrop' | 'noDropPoint' | 'cost'.
 * `dropOk` (optional) = known result of dropRef(world, to) !== null (coopStatus caches it: the start never moves).
 */
export function reinforceBlock(world, team, to, dropOk = null) {
  if (!world.economy || !isCoopPairTeams(world, team, to)) return 'notCoop';
  if (!isBaseless(world, to)) return 'partnerHasBase';
  if (isBaseless(world, team)) return 'selfBaseless';
  if (cooldownLeft(world, team) > 0) return 'cooldown';
  if (typeof world.scenario.forces?.spawnUnits !== 'function') return 'noForces';
  if (!dropEntry(world, to)) return 'noDrop';
  if (!(dropOk ?? !!dropRef(world, to))) return 'noDropPoint';
  if (!world.economy.canAfford(team, SCENARIO.coop.reinforce.cost)) return 'cost';
  return null;
}

/** [K7] Does side `to` have a drop point (its start)? */
export const hasDropPoint = (world, to) => !!dropRef(world, to);

registerCommand(SCN_REINFORCE, {
  validate: (world, cmd) => reinforceBlock(world, cmd.team, cmd.to) === null,
  execute: (world, cmd) => {
    const sc = world.scenario;
    const at = dropRef(world, cmd.to);
    const specs = dropSpecs(world, cmd.to);
    if (!at || !specs || !world.economy.pay(cmd.team, SCENARIO.coop.reinforce.cost)) return false;
    state(sc)[keyOf('reinfTick', cmd.team)] = world.tick;
    sc.forces.spawnUnits(cmd.to, specs, at, { tag: TAG_REINFORCE, label: TAG_REINFORCE });
    return true;
  },
});
