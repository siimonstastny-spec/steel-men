// STEEL MEN: Crew - heat of a mech: overheat at the maximum, recovery below balance.heat.recoverBelow (events
// OVERHEAT / HEAT_RECOVERED, b = mech). Shared by the body step (mech.js) and the weapon types (weapons.js).

import { EV } from './events.js';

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
