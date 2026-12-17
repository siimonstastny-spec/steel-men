// Melee blow targeting (block C150; user 2026-12-17: 'pro zbraně na blízko, aby to dokázalo sekat i tyhle nízký, když
// jsou pod botem'). Plain constants without imports: read by the simulation (src/sim/weapons.js stepMelee, the blow's
// assisted aim) and the bots (src/ai/MechBrain.js fire: no swing at a vehicle above maxAbove). Re-exported by src/config.js.
// The weapon's own numbers (reach, coneDeg, damage) stay in data/balance.json weapons.fist / the derived catalog arms.

/**
 * Assisted aim of a melee blow on a VEHICLE (weapons.js stepMelee). A vehicle is in the blow's reach when its ENVELOPE (a
 * circle of its def.radius round its centre, in plan) comes within the weapon's reach + the striker's radius and overlaps
 * the cone in front of the torso - whatever its height (a low tank under the mech). The blow then aims at its aim point
 * (any pitch: the arm's swing is not bound by the torso's pitch limit of 20 deg).
 * Mechs, monsters and practice targets keep the rule before C150 (their centre in reach and cone; coordinator C150 rounds
 * 2 and 4, 2026-12-17: the user wanted the LOW units fixed - the envelope on mechs would change the PvP melee balance, on
 * monsters it weakened the Monster Hunter bots, QA verify-c150-round3).
 */
export const MELEE_ASSIST = {
  // m: a vehicle whose ground / flight height is more than this above the striker's feet (an aircraft at cruise height) is
  // out of the blow's reach; the mech is 10 m tall (rules.mech.height), the arm swings at ~5-8 m
  maxAbove: 10,
};
