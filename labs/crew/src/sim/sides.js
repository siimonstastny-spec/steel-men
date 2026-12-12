// STEEL MEN: Crew - who may target whom besides the team rule (block C92, campaign). Mech flags set only by
// src/sim/campaign.js (every other mode leaves them false, so nothing changes there):
//   mech.invulnerable - a protected unit (RTS character): never hurt (damage.js), never targeted / locked
//   mech.offstage     - a campaign unit not spawned yet: not in the match at all (hidden, no collision, no target)
//   mech.neutral      - a neutral side of a mission: fights other sides, but it and the player's side (team 0: the
//                       player and its allies) ignore each other; its hits on team 0 do nothing (damage.js)
// Pure: no imports, no state.

/** Team of the player's side (= world.js TEAM.PLAYER; this file imports nothing to stay free of cycles) */
const PLAYER_TEAM = 0;

/**
 * May mech m pick mech o as a target (AI target choice, lock)? The caller checks alive and the team (o.team !== m.team).
 */
export function mayTarget(m, o) {
  if (o.invulnerable || o.offstage) return false;
  if (m.neutral && o.team === PLAYER_TEAM) return false;
  if (o.neutral && m.team === PLAYER_TEAM) return false;
  return true;
}

/** Does a hit of mech `shooter` (or null: a turret / monster) on mech `target` do nothing for side reasons? */
export const sideIgnoresHit = (shooter, target) => !!shooter && shooter.neutral === true && target.team === PLAYER_TEAM;
