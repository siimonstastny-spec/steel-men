// STEEL MEN: Crew - [C149] which weapons fire a hitscan shot. No imports on purpose: the loadout roles (src/loadout/roles.js),
// the simulation (weapons.js fireShotRay) and the view (ArenaView, the shot's trace) share this one rule without pulling the
// simulation into the workshop code.

/**
 * A hitscan shot weapon: a projectile / rapid weapon without projectile speed (data/balance.json weapons.sniper, the RTS
 * sniper arms by data/loadout.json weaponMapping). It fires through the common arm loop (mech.js stepMechWeapons: raise,
 * committed shot, cooldown, heat, magazine; the net prediction alike), only the shot itself is a ray. `w` = a prepared
 * simulation weapon or a balance.weapons entry (both have type and projectileSpeed).
 */
export const isShotRay = (w) => !!w && (w.type === 'projectile' || w.type === 'rapid') && !(w.projectileSpeed > 0);
