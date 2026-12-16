// STEEL MEN: Crew - match setup: arena mode + options from the settings resolved against balance.modes (pure, no I/O).
// The caller (Arena.js, tests, later the host) resolves the match, loads data/arenas/<match.arena>.json and passes both
// into ArenaSim. Unknown / out-of-range options fall back to the mode's defaults (options may come from a profile or
// the network).
//
//   const match = resolveMatch(balance, settings.arenaMode, settings.arenaOptions);
//   // -> { mode, arena, playerMech, playerWeapons, enemyMech, enemyMechs, enemies, difficulty, targets, roundEndDelay,
//   //      mechs: [{ team, mech, weapons, spawn, ai }], teamMatch, ffa, format }
//
// match.mechs (block C4b) = every mech of the round in simulation order (mech i = match.mechs[i]; mech 0 = the local
// player / the host's view). Single player builds it from playerMech + enemies (team 0 = the player at the arena's
// playerStart, team 1 = enemies at enemySpawns[spawn]). A team match passes options.mechs (network, C7):
// [{ team: 0 | 1, mech?: mech id, weapons?: [left, right], spawn?: index into arena.teamSpawns[team], ai?: bool }];
// teamMatch = true then: spawns from arena.teamSpawns, the round ends only when a team has no mech standing.
//
// Free for all (block C20, balance.modes.<id>.format 'ffa'): every mech is its own team (match.mechs[i].team = i), the
// last mech standing wins (no respawn). options.mechs = [{ mech?, weapons?, spawn?: index into arena.ffaSpawns, ai? }]
// (team ignored), minMechs..maxMechs entries; without it the player + `enemies` bots (spawn i). match.ffa = true and
// match.teamMatch = true (the round ends by elimination, a destroyed mech 0 watches the rest: sim/spectate.js).

//
// Co-op (block C24, format 'coop', mode 'defense'): every mech on team 0 against the monsters (sim/defense.js);
// options.mechs = [{ mech?, weapons?, spawn?: index into arena.coopSpawns, ai? }] (team ignored), minMechs..maxMechs
// entries; without it the player + `allies` bots (options.allies, else the mode's) with the mode's allyMechs in turn.
// match.coop = true, teamMatch = false (no elimination: the round ends when the building falls), no time limit.
// [C105] Monster Hunter (mode 'hunter': format 'coop' + `hunter: true` in balance.modes.<id>): the same co-op core with
// match.hunter = true - one giant monster per wave, no building (data/hunter.json as balance.defense), the round ends when
// every mech is down during a wave, respawn always only between waves (match.defenseRespawnBetweenWaves forced on).

//
// Team deathmatch (block C67, mode 'tdm', format 'teams' + `reinforcements`): `teams` teams (data, default 2) of up to
// maxTeamSize, each team has a pool of reinforcements; a destroyed mech comes back by lift in its team's bunker
// (arena `bunkers`, src/sim/reinforce.js). options.mechs[i] may carry `choices: [mech id, ...]` (the loadouts the
// player may pick for its next arrival, command loadoutChoice = index; choices[0] = the mech it starts with) and
// `autoChoice: true` (a bot: the simulation picks its next loadout by its rng). Without options.mechs (single player):
// the player + bots, `teamSize` (options, else maxTeamSize) mechs per team, team 0 = the player's. match.tdm = the
// cleaned rules (tdmRules), match.teams = the team count; teamMatch = true (a destroyed mech 0 gets the respawn screen
// while its team has reinforcements, else watches).

//
// [C123] Steelfront (mode 'steelfront': a reinforcement mode with `steelfront: true` + `unlimitedReinforcements`): the team
// deathmatch roster (4 v 4 + bots), every mech on its team's basic start kit (options.teamMechs, steelfrontRoster), no
// loadout choices, no time limit; match.steelfront = true (rules from data, never by the mode's name), match.factions.

/** Arena modes (balance.modes keys) */
export const MODE = Object.freeze({ TARGETS: 'targets', DUEL: 'duel', FFA: 'ffa', DEFENSE: 'defense', TDM: 'tdm', CAMPAIGN: 'campaign',
  HUNTER: 'hunter', STEELFRONT: 'steelfront', PRACTICE: 'practice' });   // [C105] Monster Hunter, [C123] Steelfront, [C135] Practice

/** [C67] Ways a reinforcement arrives (balance.modes.<id>.arrival; src/sim/reinforce.js ARRIVALS); only the lift for now */
export const ARRIVAL = Object.freeze({ LIFT: 'lift' });

/** [C67] Most loadouts a mech may choose from (the active one + 6 saved slots of C66) */
export const MAX_LOADOUT_CHOICES = 7;

/** [C67] Most teams of a mode (data `teams`; team ids stay far below TEAM.MONSTERS) */
export const MAX_TEAMS = 8;

/** Mode formats (balance.modes.<id>.format; missing = TEAMS for modes with maxTeamSize) */
export const MATCH_FORMAT = Object.freeze({ TEAMS: 'teams', FFA: 'ffa', COOP: 'coop', CAMPAIGN: 'campaign',   // [C92] campaign
  PRACTICE: 'practice' });   // [C135] Practice (single player; the mode's `practice: true`)

/** Fewest mechs of a co-op round when the mode does not say (balance.modes.<id>.minMechs) */
export const COOP_MIN_MECHS = 1;

/** Round result (sim.result, EV.ROUND_END.a) */
export const RESULT = Object.freeze({ NONE: 0, WIN: 1, LOSE: 2 });

/** Teams of a team match (= simulation TEAM.PLAYER / TEAM.HOSTILE); a free-for-all has one team per mech */
export const MATCH_TEAMS = 2;

/** Fewest mechs of a free-for-all round when the mode does not say (balance.modes.<id>.minMechs) */
export const FFA_MIN_MECHS = 2;

/** [C29a] Map choice "random" (battle setup / lobby state): picked from the mode's arenas each round outside the simulation */
export const RANDOM_ARENA = 'random';

import { planCampaign, campaignRules } from './campaignPlan.js';   // [C92]

const ID_RE = /^[a-z0-9_-]+$/i;
const MAX_GOAL_KILLS = 1000;   // sanity cap of options.goal.kills (it may come from a profile / the network)

/** A valid weapon list (left, right; null = empty mount) the player may use, else null */
function cleanWeapons(list, weapons) {
  return Array.isArray(list) && list.length > 0
    && list.every((w) => w === null || (typeof w === 'string' && weapons[w] && weapons[w].playerUsable !== false))
    ? list.slice() : null;
}

/**
 * options.mechs of a team match, cleaned (it may come from the network). Returns null when unusable: not an array,
 * more than maxTeamSize per team, a team empty. Unknown mech ids fall back to the mode's default per team, bad or
 * repeated spawn indexes to the next free one.
 */
function cleanTeamMechs(list, mechs, weapons, maxTeamSize, playerMech, enemyMechs, teams = MATCH_TEAMS, tdm = false) {
  if (!Array.isArray(list) || maxTeamSize < 1 || list.length < teams || list.length > teams * maxTeamSize) return null;
  const count = new Array(teams).fill(0);
  const used = count.map(() => new Set());
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const e = list[i];
    if (!e || typeof e !== 'object') return null;
    const team = Number.isInteger(e.team) && e.team >= 0 && e.team < teams ? e.team : -1;
    if (team < 0 || ++count[team] > maxTeamSize) return null;
    const fallback = team === 0 ? playerMech : enemyMechs[(count[team] - 1) % enemyMechs.length];
    const mech = typeof e.mech === 'string' && mechs[e.mech] ? e.mech : fallback;
    let spawn = Number.isInteger(e.spawn) && e.spawn >= 0 && e.spawn < maxTeamSize && !used[team].has(e.spawn) ? e.spawn : -1;
    if (spawn < 0) { spawn = 0; while (used[team].has(spawn)) spawn++; }
    used[team].add(spawn);
    const entry = { team, mech, weapons: cleanWeapons(e.weapons, weapons), spawn, ai: e.ai === true };
    if (tdm) {   // [C67] loadout choices (choices[0] = the start mech; unknown ids dropped) and bot picking
      entry.autoChoice = e.autoChoice === true;
      // a bot without its own list picks among the mode's bot mechs (as tdmRoster)
      entry.choices = entry.autoChoice && !(Array.isArray(e.choices) && e.choices.length > 1)
        ? botChoices(mech, enemyMechs, mechs) : cleanChoices(e.choices, mechs, mech);
    }
    out.push(entry);
  }
  return count.every((n) => n > 0) ? out : null;
}

/** [C67] Loadout choices of a mech: [first, ...valid other mech ids] (at most MAX_LOADOUT_CHOICES; first = its start mech) */
function cleanChoices(list, mechs, first) {
  const out = [first];
  if (!Array.isArray(list)) return out;
  for (let i = 1; i < list.length && out.length < MAX_LOADOUT_CHOICES; i++) {
    const id = list[i];
    if (typeof id === 'string' && Object.hasOwn(mechs, id)) out.push(id);
  }
  return out;
}

/** [C67] A bot's loadout choices: its own mech first, then the mode's other bot mechs (enemyMechs order) */
const botChoices = (mech, enemyMechs, mechs) => cleanChoices([mech, ...enemyMechs.filter((id) => id !== mech)], mechs, mech);

/**
 * [C67] Rules of a reinforcement mode (balance.modes.<id> with `reinforcements`), cleaned: null = not such a mode.
 * { teams, reinforcements, respawnDelay, startDelay, arrival, liftSeconds, liftCooldown, protect, bayRadius }
 */
export function tdmRules(m) {
  if (!m || typeof m !== 'object' || !Number.isInteger(m.reinforcements)) return null;
  const nonNeg = (v, d) => (Number.isFinite(v) && v >= 0 ? v : d);
  return {
    teams: Number.isInteger(m.teams) && m.teams >= MATCH_TEAMS && m.teams <= MAX_TEAMS ? m.teams : MATCH_TEAMS,
    reinforcements: Math.max(0, m.reinforcements),
    respawnDelay: nonNeg(m.respawnDelay, 0),
    startDelay: nonNeg(m.startDelay, 0),
    arrival: Object.values(ARRIVAL).includes(m.arrival) ? m.arrival : ARRIVAL.LIFT,
    liftSeconds: nonNeg(m.liftSeconds, 0),
    liftCooldown: nonNeg(m.liftCooldown, 0),
    protect: nonNeg(m.protect, 0),
    bayRadius: Number.isFinite(m.bayRadius) && m.bayRadius > 0 ? m.bayRadius : 1,
    // [C123] unlimitedReinforcements (Steelfront): a destroyed mech always comes back, no team drops out (reinforce.js)
    unlimited: m.unlimitedReinforcements === true,
  };
}

/**
 * [C123] Steelfront roster: every mech of team t drives teamMech[t] (the basic start kit of its team, built by the arena /
 * host as a balance mech: src/net/matchSetup.js steelfrontKitBalance; unknown = the mode's playerMech / enemyMech), no
 * own weapons, no loadout choice after a death (parts change only in the assembly, block C126). Changes the entries.
 */
function steelfrontRoster(list, teamMechs) {
  for (const e of list) {
    const mech = teamMechs[e.team] ?? teamMechs[0];
    e.mech = mech;
    e.weapons = null;
    e.choices = [mech];
    e.autoChoice = false;
  }
  return list;
}

/** [C123] Faction ids of options.factions ([team 0, team 1]; ids of data/loadout.json - the simulation only stores them) */
function cleanFactions(v) {
  if (!Array.isArray(v)) return null;
  const ok = (s) => (typeof s === 'string' && ID_RE.test(s) ? s : null);
  const out = [ok(v[0]), ok(v[1])];
  return out[0] || out[1] ? out : null;
}

/**
 * [C67] Even teams of a single-player team match: the player (team 0, spawn 0) + `size - 1` bot allies (the mode's bot
 * mechs, never the player's own loadout mech) against `size` enemies. Raw options.mechs shape (cleanTeamMechs cleans it).
 */
function balancedRoster(playerMech, enemyMechs, size) {
  const out = [{ team: 0, mech: playerMech, spawn: 0, ai: false }];
  for (let k = 1; k < size; k++) out.push({ team: 0, mech: enemyMechs[k % enemyMechs.length], spawn: k, ai: true });
  for (let k = 0; k < size; k++) out.push({ team: 1, mech: enemyMechs[k % enemyMechs.length], spawn: k, ai: true });
  return out;
}

/** [C67] Team deathmatch roster without options.mechs: `teams` x `size` mechs, mech 0 = the player (team 0), bots pick */
function tdmRoster(playerMech, playerWeapons, enemyMechs, teams, size, mechs, playerChoices = null) {
  const out = [];
  for (let t = 0; t < teams; t++) {
    for (let s = 0; s < size; s++) {
      const k = out.length;
      const player = k === 0;
      const mech = player ? playerMech : enemyMechs[(k - 1) % enemyMechs.length];
      // the player: its mech + options.playerChoices (single player: the saved workshop loadouts as balance ids); a bot the mode's
      const choices = player ? cleanChoices([mech, ...(Array.isArray(playerChoices) ? playerChoices : [])], mechs, mech)
        : botChoices(mech, enemyMechs, mechs);
      out.push({ team: t, mech, weapons: player ? playerWeapons : null, spawn: s, ai: !player, choices, autoChoice: !player });
    }
  }
  return out;
}

/**
 * options.mechs of a free-for-all (block C20), cleaned: minMechs..maxMechs entries, mech i = team i; unknown mech ids
 * fall back to the player mech (mech 0) / enemyMechs in turn, bad or repeated spawn indexes (0..maxMechs-1) to the next
 * free one. Returns null when unusable.
 */
function cleanFfaMechs(list, mechs, weapons, minMechs, maxMechs, playerMech, enemyMechs) {
  if (!Array.isArray(list) || list.length < minMechs || list.length > maxMechs) return null;
  const used = new Set();
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const e = list[i];
    if (!e || typeof e !== 'object') return null;
    const fallback = i === 0 ? playerMech : enemyMechs[(i - 1) % enemyMechs.length];
    const mech = typeof e.mech === 'string' && mechs[e.mech] ? e.mech : fallback;
    let spawn = Number.isInteger(e.spawn) && e.spawn >= 0 && e.spawn < maxMechs && !used.has(e.spawn) ? e.spawn : -1;
    if (spawn < 0) { spawn = 0; while (used.has(spawn)) spawn++; }
    used.add(spawn);
    out.push({ team: i, mech, weapons: cleanWeapons(e.weapons, weapons), spawn, ai: e.ai === true });
  }
  return out;
}

/** Free-for-all roster without options.mechs: the player (spawn 0) + `count` bots (spawn i), each its own team */
function ffaRoster(playerMech, playerWeapons, enemyMechs, count) {
  const out = [{ team: 0, mech: playerMech, weapons: playerWeapons, spawn: 0, ai: false }];
  for (let i = 1; i <= count; i++) out.push({ team: i, mech: enemyMechs[(i - 1) % enemyMechs.length], weapons: null, spawn: i, ai: true });
  return out;
}

/**
 * Co-op options.mechs (block C24), cleaned: minMechs..maxMechs entries, all team 0; unknown mech ids fall back to the
 * player mech (mech 0) / allyMechs in turn, bad or repeated spawn indexes (0..maxMechs-1) to the next free one.
 * Returns null when unusable.
 */
function cleanCoopMechs(list, mechs, weapons, minMechs, maxMechs, playerMech, allyMechs) {
  const out = cleanFfaMechs(list, mechs, weapons, minMechs, maxMechs, playerMech, allyMechs);
  if (out) {
    for (let i = 0; i < out.length; i++) {
      out[i].team = 0;
      // [C74] a network player's mech (it is `ai`: a SlotBrain drives it): picks up the Defense crystals (crystals.js)
      out[i].human = list[i]?.human === true;
    }
  }
  return out;
}

/** Co-op roster without options.mechs: the player (spawn 0) + `count` bot allies (spawn i), all team 0 */
function coopRoster(playerMech, playerWeapons, allyMechs, count) {
  const out = [{ team: 0, mech: playerMech, weapons: playerWeapons, spawn: 0, ai: false }];
  for (let i = 1; i <= count; i++) out.push({ team: 0, mech: allyMechs[(i - 1) % allyMechs.length], weapons: null, spawn: i, ai: true });
  return out;
}

/** Limits of a mode for the lobby / menus (block C20): { format, ffa, coop, minMechs, maxMechs, maxTeamSize } */
export function modeLimits(balance, mode) {
  const m = balance?.modes?.[mode];
  if (!m || typeof m !== 'object') return null;
  if (m.practice === true) {   // [C135] Practice: one player, its range mechs and room bot come from the mode (practiceMatch)
    return { format: MATCH_FORMAT.PRACTICE, ffa: false, coop: false, practice: true, minMechs: 1, maxMechs: 1, maxTeamSize: 1 };
  }
  if (m.format === MATCH_FORMAT.CAMPAIGN) {   // [C92] campaign: the player + the mission's units (one player only)
    const maxMechs = 1 + campaignRules(m).maxUnits;
    return { format: MATCH_FORMAT.CAMPAIGN, ffa: false, coop: false, campaign: true, minMechs: 1, maxMechs, maxTeamSize: maxMechs };
  }
  if (m.format === MATCH_FORMAT.COOP) {   // block C24: 1..maxMechs mechs on one side
    const maxMechs = Number.isInteger(m.maxMechs) && m.maxMechs > 0 ? m.maxMechs : COOP_MIN_MECHS;
    const minMechs = Math.min(maxMechs, Math.max(COOP_MIN_MECHS, Number.isInteger(m.minMechs) ? m.minMechs : COOP_MIN_MECHS));
    // [C105] hunter = Monster Hunter (the mode's `hunter: true`): its data file, rules and HUD instead of Defense's
    return { format: MATCH_FORMAT.COOP, ffa: false, coop: true, minMechs, maxMechs, maxTeamSize: maxMechs, hunter: m.hunter === true };
  }
  const ffa = m.format === MATCH_FORMAT.FFA;
  const tdm = ffa ? null : tdmRules(m);   // [C67] reinforcements (team deathmatch): `teams` teams
  const teams = tdm ? tdm.teams : MATCH_TEAMS;
  const maxTeamSize = ffa ? 1 : (m.maxTeamSize ?? 0);
  const maxMechs = Number.isInteger(m.maxMechs) && m.maxMechs > 0 ? m.maxMechs : teams * maxTeamSize;
  const minMechs = ffa ? Math.max(FFA_MIN_MECHS, Number.isInteger(m.minMechs) ? m.minMechs : FFA_MIN_MECHS) : teams;
  // [C123] steelfront = the mode's `steelfront: true` (a reinforcement mode): data/steelfront.json rules, sim/steelfront.js
  return { format: ffa ? MATCH_FORMAT.FFA : MATCH_FORMAT.TEAMS, ffa, coop: false, minMechs, maxMechs, maxTeamSize,
    tdm: !!tdm, teams, steelfront: !!tdm && m.steelfront === true };
}

// ---- [C29a] map choice: balance.modes.<id>.arenas = the maps a mode may run on (menu order); `arena` stays the default

/** Arena ids a mode may run on: balance.modes.<id>.arenas (valid ids, no repeats), else [arena]; [] = unknown mode */
export function modeArenas(balance, mode) {
  const m = balance?.modes?.[mode];
  if (!m || typeof m !== 'object') return [];
  const out = [];
  if (Array.isArray(m.arenas)) {
    for (const id of m.arenas) if (typeof id === 'string' && ID_RE.test(id) && id !== RANDOM_ARENA && !out.includes(id)) out.push(id);
  }
  if (out.length === 0 && typeof m.arena === 'string') out.push(m.arena);
  return out;
}

/**
 * Formats whose modes offer the map choice in the menus (C29a: duel + free for all). Co-op (Defense) keeps its default map
 * for now: its `arenas` (C36) only let debug pages reach the old arena. Add MATCH_FORMAT.COOP here to offer it too.
 */
const ARENA_CHOICE_FORMATS = Object.freeze([MATCH_FORMAT.TEAMS, MATCH_FORMAT.FFA]);

/** Does the mode offer a map choice (an `arenas` list with more than one map, a format of ARENA_CHOICE_FORMATS)? */
export function hasArenaChoice(balance, mode) {
  if (!Array.isArray(balance?.modes?.[mode]?.arenas) || modeArenas(balance, mode).length < 2) return false;
  const lim = modeLimits(balance, mode);
  return !!lim && ARENA_CHOICE_FORMATS.includes(lim.format);
}

/** Maps the menus offer for a mode (order of `arenas`): modeArenas with a choice, else only the default arena */
export function choiceArenas(balance, mode) {
  const ids = modeArenas(balance, mode);
  if (hasArenaChoice(balance, mode)) return ids;
  const def = balance?.modes?.[mode]?.arena;
  return ids.includes(def) ? [def] : ids.slice(0, 1);
}

/** Arena ids a choice may end on: [choice] when the menus offer it, else (RANDOM_ARENA / unknown) every offered map */
export function arenaChoiceIds(balance, mode, choice) {
  const ids = choiceArenas(balance, mode);
  return ids.includes(choice) ? [choice] : ids;
}

/** The choice kept for `mode`: the same map when its menu offers it, else RANDOM_ARENA (a mode change in the menus) */
export const keepArenaChoice = (balance, mode, choice) => (hasArenaChoice(balance, mode) && choiceArenas(balance, mode).includes(choice)
  ? choice : RANDOM_ARENA);

/**
 * A concrete arena id for a choice: the choice when the mode has it, else one of the mode's arenas picked with
 * `random01()` (a number in [0, 1); callers outside the simulation pass Math.random, tests an Rng). null = unknown mode.
 */
export function pickArena(balance, mode, choice, random01) {
  const ids = arenaChoiceIds(balance, mode, choice);
  if (ids.length === 0) return null;
  if (ids.length === 1) return ids[0];
  const r = Number(random01?.());
  const i = Number.isFinite(r) ? Math.floor(r * ids.length) : 0;
  return ids[Math.min(ids.length - 1, Math.max(0, i))];
}

/**
 * @param {object} balance   parsed data/balance.json (modes, ai.difficulty, mechs)
 * @param {string} [mode]    a balance.modes id (settings.arenaMode: 'duel', 'tdm', 'practice', ...); default balance.defaultMode
 * @param {object} [options] { arena?, enemies?, difficulty?, playerMech?, playerWeapons?: [left, right] weapon ids,
 *                            enemyMech?, enemyMechs?: mech ids per enemy, mechs?: team match (see the header),
 *                            goal?: { kills: n } kill goal (single player: won at n kills of mech 0; set by nobody since
 *                            the old missions were removed in C90 - kept for the campaign, docs/campaign/BLOCKS.md K3),
 *                            defenseBuild?: false = Defense without building (C74; default on),
 *                            defenseDeathWipe?: true = death wipes upgrades + points, defenseRespawnBetweenWaves?: true =
 *                            respawn only in the break (C78; both default OFF here - the UI / network pass them) }
 *                            (settings.arenaOptions; mechs from the network lobby)
 */
export function resolveMatch(balance, mode, options) {
  const modes = balance.modes;
  const id = typeof mode === 'string' && modes[mode] ? mode : balance.defaultMode;
  const m = modes[id];
  if (!m) throw new Error(`balance: unknown arena mode "${id}"`);
  const o = options && typeof options === 'object' ? options : {};
  const difficulties = balance.ai?.difficulty ?? {};
  const maxEnemies = m.maxEnemies ?? 0;
  const enemiesOpt = Number.isInteger(o.enemies) ? o.enemies : (m.enemies ?? 0);
  // loadouts (block C4, until the F2 workshop): mech ids and the player's weapons from the options, else the mode's
  const mechs = balance.mechs ?? {};
  const weapons = balance.weapons ?? {};
  const mechId = (v) => (typeof v === 'string' && mechs[v] ? v : null);
  const playerMech = mechId(o.playerMech) ?? m.playerMech;
  const enemyMech = mechId(o.enemyMech) ?? m.enemyMech ?? playerMech;
  const enemyList = Array.isArray(o.enemyMechs) ? o.enemyMechs : m.enemyMechs;
  const enemyIds = Array.isArray(enemyList) ? enemyList.map(mechId).filter(Boolean) : [];
  const enemyMechs = enemyIds.length > 0 ? enemyIds : [enemyMech];   // enemy i uses enemyMechs[i % length]
  const playerWeapons = cleanWeapons(o.playerWeapons, weapons);
  const enemies = maxEnemies > 0 ? Math.max(1, Math.min(maxEnemies, enemiesOpt)) : 0;
  // every mech of the round: a free-for-all (C20) from the options or the player + bots; a team match from the
  // options; else the player + the enemies
  const lim = modeLimits(balance, id);
  if (lim.campaign) return campaignMatch(balance, id, m, o, playerMech, playerWeapons, enemyMech, enemyMechs, difficulties);   // [C92]
  if (lim.practice) return practiceMatch(balance, id, m, playerMech, playerWeapons, enemyMech, enemyMechs, difficulties);   // [C135]
  let teamMechs = null;
  if (lim.coop) {   // block C24: co-op from the options or the player + bot allies
    const allyIds = Array.isArray(m.allyMechs) ? m.allyMechs.map(mechId).filter(Boolean) : [];
    const allyMechs = allyIds.length > 0 ? allyIds : enemyMechs;
    const alliesOpt = Number.isInteger(o.allies) ? o.allies : (Number.isInteger(m.allies) ? m.allies : 0);
    teamMechs = cleanCoopMechs(o.mechs, mechs, weapons, lim.minMechs, lim.maxMechs, playerMech, allyMechs)
      ?? coopRoster(playerMech, playerWeapons, allyMechs, Math.max(lim.minMechs - 1, Math.min(lim.maxMechs - 1, alliesOpt)));
  } else if (lim.ffa) {
    teamMechs = cleanFfaMechs(o.mechs, mechs, weapons, lim.minMechs, lim.maxMechs, playerMech, enemyMechs)
      ?? ffaRoster(playerMech, playerWeapons, enemyMechs,
        Math.max(lim.minMechs - 1, Math.min(lim.maxMechs - 1, enemiesOpt)));
  } else if (lim.tdm) {   // [C67] team deathmatch: options.mechs (network) or the player + bots, teamSize per team
    const size = Math.max(1, Math.min(lim.maxTeamSize, Number.isInteger(o.teamSize) ? o.teamSize : lim.maxTeamSize));
    teamMechs = cleanTeamMechs(o.mechs, mechs, weapons, m.maxTeamSize ?? 0, playerMech, enemyMechs, lim.teams, true)
      ?? tdmRoster(playerMech, playerWeapons, enemyMechs, lim.teams, size, mechs, o.playerChoices);
    // [C123] Steelfront: everybody on the team's start kit (options.teamMechs = [team 0 mech id, team 1 mech id])
    if (lim.steelfront) {
      const kit = Array.isArray(o.teamMechs) ? o.teamMechs : [];
      steelfrontRoster(teamMechs, [mechId(kit[0]) ?? m.playerMech, mechId(kit[1]) ?? enemyMech]);
    }
  } else {
    // [C67] options.balanceTeams (free battle, PLAN kap. 1 2026-12-11: teams always even): the player + enemies - 1 bot
    // allies against the enemies, as a team match (arena.teamSpawns); without it (a session that does not ask) the player stays alone
    const list = Array.isArray(o.mechs) ? o.mechs
      : (o.balanceTeams === true && enemies > 1 ? balancedRoster(playerMech, enemyMechs, enemies) : null);
    teamMechs = cleanTeamMechs(list, mechs, weapons, m.maxTeamSize ?? 0, playerMech, enemyMechs);
    if (teamMechs && !Array.isArray(o.mechs)) teamMechs[0].weapons = playerWeapons;
  }
  const roster = teamMechs ?? [{ team: 0, mech: playerMech, weapons: playerWeapons, spawn: 0, ai: false }];
  if (!teamMechs) {
    for (let i = 0; i < enemies; i++) {
      roster.push({ team: 1, mech: enemyMechs[i % enemyMechs.length], weapons: null, spawn: i, ai: true });
    }
  }
  return {
    mode: id,
    // [C29a] only a map of the mode (modeArenas): an id from a profile / the network must not load a foreign file
    arena: typeof o.arena === 'string' && ID_RE.test(o.arena) && modeArenas(balance, id).includes(o.arena) ? o.arena : m.arena,
    playerMech: teamMechs ? teamMechs[0].mech : playerMech,
    playerWeapons: teamMechs ? teamMechs[0].weapons : playerWeapons,   // null = the player mech's own loadout
    enemyMech,
    enemyMechs,
    enemies: teamMechs ? teamMechs.filter((e) => e.team !== teamMechs[0].team).length : enemies,
    mechs: roster,                        // simulation order (see the header)
    // round ends by elimination (a team / FFA: one mech left), mech 0 may watch; co-op: never by elimination
    teamMatch: teamMechs !== null && !lim.coop,
    ffa: lim.ffa,                         // C20: free for all, one team per mech, spawns from arena.ffaSpawns
    coop: lim.coop,                       // C24: co-op (Defense), all team 0, spawns from arena.coopSpawns, respawn
    hunter: lim.coop && lim.hunter === true,   // [C105] Monster Hunter (co-op variant: data/hunter.json, no building)
    allies: lim.coop ? roster.length - 1 : 0,   // C24: mechs beside mech 0
    format: lim.format,
    tdm: lim.tdm ? tdmRules(m) : null,    // [C67] reinforcement rules (sim/reinforce.js), null = no respawn by lift
    // [C123] Steelfront (the mode's `steelfront: true`): structures, towers, money (sim/steelfront.js, balance.steelfront);
    // factions = [team 0, team 1] faction ids of options.factions (null = the data's defaults; stored, never simulated)
    steelfront: lim.steelfront === true,
    factions: lim.steelfront ? cleanFactions(o.factions) : null,
    teams: lim.tdm ? lim.teams : (lim.ffa ? roster.length : lim.coop ? 1 : MATCH_TEAMS),   // [C67] team count (FFA: one per mech)
    // modes without their own level (targets) still get one for AI brains (autoPlayer tests, AI spawns)
    difficulty: typeof o.difficulty === 'string' && difficulties[o.difficulty] ? o.difficulty
      : (m.difficulty ?? balance.ai?.defaultDifficulty ?? null),
    // [C74] Defense building (points, crystals, structures; src/sim/structures.js): options.defenseBuild, default on
    // (user 2026-12-11: a check box at the game start, on by default - menu / lobby in C78); only a co-op mode with a
    // build section in its data builds at all (defense.js createDefense)
    defenseBuild: lim.coop ? o.defenseBuild !== false : false,
    // [C78] Defense match options (user 2026-12-11: check boxes at the game start, on by default in the menu / lobby,
    // remembered): death wipes the mech's upgrades and points (needs building on), respawn only between waves. Here the
    // default is OFF (=== true): a caller without the options (tests, replays, dev tools) keeps the old rules; every UI /
    // network path passes them explicitly (MainMenu, matchSetup defenseOptions).
    defenseDeathWipe: lim.coop ? o.defenseDeathWipe === true : false,
    // [C105] Monster Hunter: always (user 2026-12-11 'během vlny nebude respawn, až po vlně' - a rule, not an option)
    defenseRespawnBetweenWaves: lim.coop ? (lim.hunter === true || o.defenseRespawnBetweenWaves === true) : false,
    targets: m.targets === true,          // spawn the arena's targets (test arena)
    winOnNoEnemies: m.winOnNoEnemies === true,
    // kill goal (block C8, options.goal = { kills: n }; the old missions set it until C90, the campaign may again): the round
    // is won once mech 0 destroyed n targets / enemy mechs; 0 = no goal (free targets play never ends by itself)
    goalKills: Number.isInteger(o.goal?.kills) && o.goal.kills > 0 ? Math.min(o.goal.kills, MAX_GOAL_KILLS) : 0,
    roundEndDelay: m.roundEndDelay ?? 0,  // s between the deciding moment and the round-over screen
    // C20: s until a team / free-for-all round is decided on points (ArenaSim.decideByTime); 0 = none. Single player
    // (Solo vs. AI without teams) never has one.
    roundTimeLimit: teamMechs && !lim.coop && Number.isFinite(m.roundTimeLimit) && m.roundTimeLimit > 0 ? m.roundTimeLimit : 0,
  };
}

/**
 * [C92] Campaign mission (balance.modes.<id>.format 'campaign', single player only): options.campaign = { mission, script,
 * effects?, conditions?, variant? } (src/campaign/missionSession.js; script = data/campaign/missions/<id>.json cleaned by
 * src/campaign/mission.js) -> match.campaign = the plan (campaignPlan.js). match.mechs = the player (options.playerMech:
 * the employer's mech of the balance patch, no pilot bonus) + every unit of every group in plan order (team 0 allies,
 * 1 enemies, 2.. neutral bands; spawn `at` = the script's point, read by world.js). The script's difficulty, else the
 * options', else the mode's. Throws when the script gives no plan (the arena shows the error).
 */
function campaignMatch(balance, id, m, o, playerMech, playerWeapons, enemyMech, enemyMechs, difficulties) {
  const mechs = balance.mechs ?? {};
  const vehicleTypes = balance.vehicles?.types ?? {};   // [C95] vehicle groups: a known balance.vehicles type
  const aircraftTypes = balance.aircraft?.types ?? {};   // [C97] aircraft groups: a known balance.aircraft type
  const { plan, problems } = planCampaign(m, o.campaign, (mid) => typeof mid === 'string' && Object.hasOwn(mechs, mid),
    (vid) => typeof vid === 'string' && Object.hasOwn(vehicleTypes, vid),
    (aid) => typeof aid === 'string' && Object.hasOwn(aircraftTypes, aid));
  if (!plan) throw new Error(`campaign: unusable mission script (${problems.join('; ')})`);
  const roster = [{ team: 0, mech: playerMech, weapons: playerWeapons, spawn: 0, ai: false, at: plan.player }];
  for (const u of plan.units) {
    roster.push({ team: u.team, mech: u.mech, weapons: null, spawn: 0, ai: u.ai, at: { x: u.x, z: u.z, yawDeg: u.yawDeg } });
  }
  const level = (v) => (typeof v === 'string' && difficulties[v] ? v : null);
  return {
    mode: id,
    arena: typeof o.arena === 'string' && ID_RE.test(o.arena) ? o.arena : m.arena,   // the mission's arena (campaign data)
    playerMech,
    playerWeapons,
    enemyMech,
    enemyMechs,
    enemies: roster.filter((e) => e.team !== 0).length,
    mechs: roster,
    teamMatch: false,
    ffa: false,
    coop: false,
    allies: 0,
    format: MATCH_FORMAT.CAMPAIGN,
    tdm: null,
    steelfront: false,   // [C123]
    factions: null,
    teams: 2 + plan.bands.length,
    difficulty: level(plan.difficulty) ?? level(o.difficulty) ?? level(m.difficulty) ?? balance.ai?.defaultDifficulty ?? null,
    defenseBuild: false,
    defenseDeathWipe: false,
    defenseRespawnBetweenWaves: false,
    targets: false,
    winOnNoEnemies: false,
    goalKills: 0,
    roundEndDelay: m.roundEndDelay ?? 0,
    roundTimeLimit: 0,       // the mission's own time limit is the plan's (campaign.js)
    campaign: plan,          // [C92] read by ArenaSim (sim/campaign.js), the arena and the HUD
  };
}

/** [C135] Practice mech roles (match.mechs[i].practice, mechSpawns[i].practice; src/sim/practice.js, src/ai/PracticeBrain.js) */
export const PRACTICE_ROLE = Object.freeze({ RANGE: 'range', ROOM: 'room' });

/**
 * [C135] Practice (the mode's `practice: true`, single player only, no options but the player's mech / weapons): the player
 * + one range mech per m.rangeMechs id (team 1, never attacks: PracticeBrain; spawn k = arena practice.range[k]) + the room
 * bot m.roomMech (team 1, attacks once the player is in the room: arena practice.room). Difficulty = the mode's (easy, no
 * choice), the arena's targets (the short-range tower), no round end (ArenaSim.checkRoundEnd), match.practice = the
 * respawn rules in s (sim/practice.js).
 */
function practiceMatch(balance, id, m, playerMech, playerWeapons, enemyMech, enemyMechs, difficulties) {
  const mechs = balance.mechs ?? {};
  const known = (v) => typeof v === 'string' && Object.hasOwn(mechs, v);
  // at most the mode's maxRangeMechs (data: the simulation imports no config; missing / bad = no cap)
  const cap = Number.isInteger(m.maxRangeMechs) && m.maxRangeMechs >= 0 ? m.maxRangeMechs : Infinity;
  const range = (Array.isArray(m.rangeMechs) ? m.rangeMechs.filter(known) : []).slice(0, cap);
  const roomMech = known(m.roomMech) ? m.roomMech : enemyMech;
  const roster = [{ team: 0, mech: playerMech, weapons: playerWeapons, spawn: 0, ai: false }];
  for (let k = 0; k < range.length; k++) roster.push({ team: 1, mech: range[k], weapons: null, spawn: k, ai: true, practice: PRACTICE_ROLE.RANGE });
  roster.push({ team: 1, mech: roomMech, weapons: null, spawn: 0, ai: true, practice: PRACTICE_ROLE.ROOM });
  const r = m.respawn && typeof m.respawn === 'object' ? m.respawn : {};
  const sec = (v, d) => (Number.isFinite(v) && v >= 0 ? v : d);
  return {
    mode: id,
    arena: m.arena,          // one map, no choice
    playerMech,
    playerWeapons,
    enemyMech,
    enemyMechs,
    enemies: roster.length - 1,
    mechs: roster,
    teamMatch: false,
    ffa: false,
    coop: false,
    allies: 0,
    format: MATCH_FORMAT.PRACTICE,
    tdm: null,
    steelfront: false,
    factions: null,
    teams: MATCH_TEAMS,
    difficulty: typeof m.difficulty === 'string' && difficulties[m.difficulty] ? m.difficulty : (balance.ai?.defaultDifficulty ?? null),
    defenseBuild: false,
    defenseDeathWipe: false,
    defenseRespawnBetweenWaves: false,
    targets: m.targets === true,
    winOnNoEnemies: false,
    goalKills: 0,
    roundEndDelay: m.roundEndDelay ?? 0,
    roundTimeLimit: 0,
    // [C135] respawn rules (s): range mech, player, room reset, damage protection after a comeback, leave = how long the
    // living player may stay out of the active room before it falls asleep (bot back whole at its point; user 2026-12-16)
    practice: { range: sec(r.range, 0), player: sec(r.player, 0), room: sec(r.room, 0), protect: sec(r.protect, 0), leave: sec(r.leave, 0) },
  };
}
