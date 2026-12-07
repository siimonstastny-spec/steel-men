// STEEL MEN: Crew - match setup: arena mode + options from the settings resolved against balance.modes (pure, no I/O).
// The caller (Arena.js, tests, later the host) resolves the match, loads data/arenas/<match.arena>.json and passes both
// into ArenaSim. Unknown / out-of-range options fall back to the mode's defaults (options may come from a profile or
// the network).
//
//   const match = resolveMatch(balance, settings.arenaMode, settings.arenaOptions);
//   // -> { mode, arena, playerMech, playerWeapons, enemyMech, enemyMechs, enemies, difficulty, targets, roundEndDelay,
//   //      mechs: [{ team, mech, weapons, spawn, ai }], teamMatch }
//
// match.mechs (block C4b) = every mech of the round in simulation order (mech i = match.mechs[i]; mech 0 = the local
// player / the host's view). Single player builds it from playerMech + enemies (team 0 = the player at the arena's
// playerStart, team 1 = enemies at enemySpawns[spawn]). A team match passes options.mechs (network, C7):
// [{ team: 0 | 1, mech?: mech id, weapons?: [left, right], spawn?: index into arena.teamSpawns[team], ai?: bool }];
// teamMatch = true then: spawns from arena.teamSpawns, the round ends only when a team has no mech standing.

/** Arena modes (balance.modes keys) */
export const MODE = Object.freeze({ TARGETS: 'targets', DUEL: 'duel' });

/** Round result (sim.result, EV.ROUND_END.a) */
export const RESULT = Object.freeze({ NONE: 0, WIN: 1, LOSE: 2 });

/** Teams of match.mechs (= simulation TEAM.PLAYER / TEAM.HOSTILE) */
export const MATCH_TEAMS = 2;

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
  // every mech of the round: a team match from the options, else the player + the enemies
  const teamMechs = cleanTeamMechs(o.mechs, mechs, weapons, m.maxTeamSize ?? 0, playerMech, enemyMechs);
  const roster = teamMechs ?? [{ team: 0, mech: playerMech, weapons: playerWeapons, spawn: 0, ai: false }];
  if (!teamMechs) {
    for (let i = 0; i < enemies; i++) {
      roster.push({ team: 1, mech: enemyMechs[i % enemyMechs.length], weapons: null, spawn: i, ai: true });
    }
  }
  return {
    mode: id,
    arena: typeof o.arena === 'string' && ID_RE.test(o.arena) ? o.arena : m.arena,
    playerMech: teamMechs ? teamMechs[0].mech : playerMech,
    playerWeapons: teamMechs ? teamMechs[0].weapons : playerWeapons,   // null = the player mech's own loadout
    enemyMech,
    enemyMechs,
    enemies: teamMechs ? teamMechs.filter((e) => e.team !== teamMechs[0].team).length : enemies,
    mechs: roster,                        // simulation order (see the header)
    teamMatch: teamMechs !== null,        // spawns from arena.teamSpawns, round ends by team elimination
    // modes without their own level (targets) still get one for AI brains (autoPlayer tests, AI spawns)
    difficulty: typeof o.difficulty === 'string' && difficulties[o.difficulty] ? o.difficulty
      : (m.difficulty ?? balance.ai?.defaultDifficulty ?? null),
    targets: m.targets === true,          // spawn the arena's targets (test arena)
    winOnNoEnemies: m.winOnNoEnemies === true,
    // mission goal (block C8, options.goal = { kills: n } from missions.js buildSession): the round is won once mech 0
    // destroyed n targets / enemy mechs; 0 = no goal (free targets play never ends by itself)
    goalKills: Number.isInteger(o.goal?.kills) && o.goal.kills > 0 ? Math.min(o.goal.kills, MAX_GOAL_KILLS) : 0,
    roundEndDelay: m.roundEndDelay ?? 0,  // s between the deciding moment and the round-over screen
  };
}
