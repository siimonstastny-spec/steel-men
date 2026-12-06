// STEEL MEN: Crew - weapon behaviours of the simulation, by weapon.type (balance.weapons.<id>.type). The common arm
// logic (trigger, cooldown, magazine, reload, heat) lives in mech.js stepMechWeapons; a type only says how a shot
// leaves the muzzle. New weapon types (block C4: lock-on missiles, melee, laser) add an entry here:
//
//   WEAPON_TYPES.laser = {
//     fire(sim, mech, arm, mx, my, mz, ax, ay, az) { ... },   // one shot from muzzle (m*) towards the aim point (a*)
//     // optional: step(sim, mech, arm, trigger, dt) -> true = the type handled this tick itself (beams, charge-up,
//     //           melee swings, lock-on); the common cooldown / fire loop is skipped for that arm
//   };
//
// Everything here must stay deterministic (sim.rng only) and allocation-free per tick.

/** Projectile weapons (cannon, autocannon): a ballistic shot with the weapon's spread */
function fireProjectile(sim, mech, arm, mx, my, mz, ax, ay, az) {
  sim.fireProjectile(mx, my, mz, ax - mx, ay - my, az - mz, arm.weapon, mech.team, mech.index);
}

export const WEAPON_TYPES = {
  projectile: { fire: fireProjectile },
  rapid: { fire: fireProjectile },
};

/** Behaviour of a weapon type (unknown types fire projectiles) */
export function weaponHandler(type) {
  return WEAPON_TYPES[type] ?? WEAPON_TYPES.projectile;
}
