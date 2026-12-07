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

/** Arena modes (balance.modes keys) */
export const MODE = Object.freeze({ TARGETS: 'targets', DUEL: 'duel', FFA: 'ffa', DEFENSE: 'defense' });

/** Mode formats (balance.modes.<id>.format; missing = TEAMS for modes with maxTeamSize) */
export const MATCH_FORMAT = Object.freeze({ TEAMS: 'teams', FFA: 'ffa', COOP: 'coop' });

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
function cleanTeamMechs(list, mechs, weapons, maxTeamSize, playerMech, enemyMechs) {
  if (!Array.isArray(list) || maxTeamSize < 1 || list.length < MATCH_TEAMS || list.length > MATCH_TEAMS * maxTeamSize) return null;
  const count = [0, 0];
  const used = [new Set(), new Set()];
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const e = list[i];
    if (!e || typeof e !== 'object') return null;
    const team = e.team === 0 || e.team === 1 ? e.team : -1;
    if (team < 0 || ++count[team] > maxTeamSize) return null;
    const fallback = team === 0 ? playerMech : enemyMechs[(count[team] - 1) % enemyMechs.length];
    const mech = typeof e.mech === 'string' && mechs[e.mech] ? e.mech : fallback;
    let spawn = Number.isInteger(e.spawn) && e.spawn >= 0 && e.spawn < maxTeamSize && !used[team].has(e.spawn) ? e.spawn : -1;
    if (spawn < 0) { spawn = 0; while (used[team].has(spawn)) spawn++; }
    used[team].add(spawn);
    out.push({ team, mech, weapons: cleanWeapons(e.weapons, weapons), spawn, ai: e.ai === true });
  }
  return count[0] > 0 && count[1] > 0 ? out : null;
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
  if (out) for (let i = 0; i < out.length; i++) out[i].team = 0;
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
  if (m.format === MATCH_FORMAT.COOP) {   // block C24: 1..maxMechs mechs on one side
    const maxMechs = Number.isInteger(m.maxMechs) && m.maxMechs > 0 ? m.maxMechs : COOP_MIN_MECHS;
    const minMechs = Math.min(maxMechs, Math.max(COOP_MIN_MECHS, Number.isInteger(m.minMechs) ? m.minMechs : COOP_MIN_MECHS));
    return { format: MATCH_FORMAT.COOP, ffa: false, coop: true, minMechs, maxMechs, maxTeamSize: maxMechs };
  }
  const ffa = m.format === MATCH_FORMAT.FFA;
  const maxTeamSize = ffa ? 1 : (m.maxTeamSize ?? 0);
  const maxMechs = Number.isInteger(m.maxMechs) && m.maxMechs > 0 ? m.maxMechs : MATCH_TEAMS * maxTeamSize;
  const minMechs = ffa ? Math.max(FFA_MIN_MECHS, Number.isInteger(m.minMechs) ? m.minMechs : FFA_MIN_MECHS) : MATCH_TEAMS;
  return { format: ffa ? MATCH_FORMAT.FFA : MATCH_FORMAT.TEAMS, ffa, coop: false, minMechs, maxMechs, maxTeamSize };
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
 * @param {string} [mode]    'targets' | 'duel' (settings.arenaMode); default balance.defaultMode
 * @param {object} [options] { arena?, enemies?, difficulty?, playerMech?, playerWeapons?: [left, right] weapon ids,
 *                            enemyMech?, enemyMechs?: mech ids per enemy, mechs?: team match (see the header),
 *                            goal?: { kills: n } mission goal (single player: won at n kills of mech 0) }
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
  } else {
    teamMechs = cleanTeamMechs(o.mechs, mechs, weapons, m.maxTeamSize ?? 0, playerMech, enemyMechs);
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
    allies: lim.coop ? roster.length - 1 : 0,   // C24: mechs beside mech 0
    format: lim.format,
    // modes without their own level (targets) still get one for AI brains (autoPlayer tests, AI spawns)
    difficulty: typeof o.difficulty === 'string' && difficulties[o.difficulty] ? o.difficulty
      : (m.difficulty ?? balance.ai?.defaultDifficulty ?? null),
    targets: m.targets === true,          // spawn the arena's targets (test arena)
    winOnNoEnemies: m.winOnNoEnemies === true,
    // mission goal (block C8, options.goal = { kills: n } from missions.js buildSession): the round is won once mech 0
    // destroyed n targets / enemy mechs; 0 = no goal (free targets play never ends by itself)
    goalKills: Number.isInteger(o.goal?.kills) && o.goal.kills > 0 ? Math.min(o.goal.kills, MAX_GOAL_KILLS) : 0,
    roundEndDelay: m.roundEndDelay ?? 0,  // s between the deciding moment and the round-over screen
    // C20: s until a team / free-for-all round is decided on points (ArenaSim.decideByTime); 0 = none. Single player
    // (missions vs. AI) never has one.
    roundTimeLimit: teamMechs && !lim.coop && Number.isFinite(m.roundTimeLimit) && m.roundTimeLimit > 0 ? m.roundTimeLimit : 0,
  };
}
