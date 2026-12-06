// STEEL MEN: Crew - match setup: arena mode + options from the settings resolved against balance.modes (pure, no I/O).
// The caller (Arena.js, tests, later the host) resolves the match, loads data/arenas/<match.arena>.json and passes both
// into ArenaSim. Unknown / out-of-range options fall back to the mode's defaults (options may come from a profile or
// the network).
//
//   const match = resolveMatch(balance, settings.arenaMode, settings.arenaOptions);
//   // -> { mode, arena, playerMech, enemyMech, enemies, difficulty, targets, roundEndDelay }

/** Arena modes (balance.modes keys) */
export const MODE = Object.freeze({ TARGETS: 'targets', DUEL: 'duel' });

/** Round result (sim.result, EV.ROUND_END.a) */
export const RESULT = Object.freeze({ NONE: 0, WIN: 1, LOSE: 2 });

const ID_RE = /^[a-z0-9_-]+$/i;

/**
 * @param {object} balance   parsed data/balance.json (modes, ai.difficulty, mechs)
 * @param {string} [mode]    'targets' | 'duel' (settings.arenaMode); default balance.defaultMode
 * @param {object} [options] { arena?, enemies?, difficulty? } (settings.arenaOptions)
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
  return {
    mode: id,
    arena: typeof o.arena === 'string' && ID_RE.test(o.arena) ? o.arena : m.arena,
    playerMech: m.playerMech,
    enemyMech: m.enemyMech ?? m.playerMech,
    enemies: maxEnemies > 0 ? Math.max(1, Math.min(maxEnemies, enemiesOpt)) : 0,
    // modes without their own level (targets) still get one for AI brains (autoPlayer tests, AI spawns)
    difficulty: typeof o.difficulty === 'string' && difficulties[o.difficulty] ? o.difficulty
      : (m.difficulty ?? balance.ai?.defaultDifficulty ?? null),
    targets: m.targets === true,          // spawn the arena's targets (test arena)
    winOnNoEnemies: m.winOnNoEnemies === true,
    roundEndDelay: m.roundEndDelay ?? 0,  // s between the deciding moment and the round-over screen
  };
}
