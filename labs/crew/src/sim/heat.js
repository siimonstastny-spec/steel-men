// STEEL MEN: Crew - heat of a mech: overheat at the maximum, recovery below balance.heat.recoverBelow (events
// OVERHEAT / HEAT_RECOVERED, b = mech). Shared by the body step (mech.js) and the weapon types (weapons.js).

import { EV } from './events.js';
import { upgradeShotHeat } from './pilot.js';   // block C78: Defense cooling upgrade

/** Clamps the heat to the maximum and switches the overheat state (call after every heat change) */
export function checkHeat(sim, p) {
  const h = sim.world.heat;
  if (p.heat >= h.max) {
    p.heat = h.max;
    if (!p.overheated) { p.overheated = true; sim.events.push(EV.OVERHEAT, 0, p.index); }
  } else if (p.overheated && p.heat < h.recoverBelow) {
    p.overheated = false;
    sim.events.push(EV.HEAT_RECOVERED, 0, p.index);
  }
}

/** Adds heat (a shot, a beam tick) and checks the overheat state */
export function addHeat(sim, p, amount) {
  p.heat += amount;
  checkHeat(sim, p);
}

/**
 * Block C78: the heat of a weapon (a shot's heatPerShot, a beam's heatPerSec x dt) x the mech's Defense cooling upgrade
 * (pilot.js upgradeShotHeat, set on a purchase) - the one place every weapon heat goes through
 */
export function addShotHeat(sim, p, amount) {
  addHeat(sim, p, amount * upgradeShotHeat(p));
}
