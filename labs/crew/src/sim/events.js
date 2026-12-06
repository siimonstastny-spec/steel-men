// STEEL MEN: Crew - per-tick event buffer of the simulation. The simulation writes what happened during one tick
// (shots, hits, impacts...), the view / HUD read it right after the tick (effects, trigger animation, hit marker).
// Events never feed back into the simulation. Preallocated: no allocation per tick; overflow drops the newest events.

/**
 * Event types (ev.type). Fields per type ("mech" = index into sim.mechs; sim.playerIndex is the local player).
 * d = shooter mech index (-1 = a target / turret), u / v = where the shot came from (x, z).
 */
export const EV = Object.freeze({
  FIRE: 1,              // a = arm index, b = mech                              x, y, z = muzzle
  ENEMY_FIRE: 2,        // a = target index (turret)                           x, y, z = muzzle
  IMPACT: 3,            // a = surface (SURFACE.*)                             x, y, z = point
  HIT_TARGET: 4,        // a = target index, b = zone index, c = damage, d     x, y, z = point
  TARGET_DESTROYED: 5,  // a = target index, d
  TARGET_RESPAWN: 6,    // a = target index
  ZONE_DESTROYED: 7,    // a = target index, b = zone index
  HIT_MECH: 8,          // a = mech hit, b = part index, c = damage, d          x, y, z = point, u, v = source
  MECH_DESTROYED: 9,    // a = mech, d = killer                                x, y, z = mech position
  OVERHEAT: 10,         // b = mech
  HEAT_RECOVERED: 11,   // b = mech
  RELOAD_START: 12,     // a = arm index, b = mech
  RELOAD_DONE: 13,      // a = arm index, b = mech
  DRY_FIRE: 14,         // a = arm index, b = mech (trigger pulled, weapon blocked by heat) - once per pull
  PART_DESTROYED: 15,   // a = mech, b = part index, d                         x, y, z = mech position
  ROUND_END: 16,        // a = result (RESULT.*); the phase turns 'over' after the mode's roundEndDelay
});

/** What a projectile hit (IMPACT.a, raycast results) */
export const SURFACE = Object.freeze({ NONE: 0, GROUND: 1, WALL: 2, OBSTACLE: 3, TARGET: 4, MECH: 5 });

export class EventBuffer {
  constructor(capacity) {
    this.list = new Array(capacity);
    for (let i = 0; i < capacity; i++) {
      this.list[i] = { type: 0, a: 0, b: 0, c: 0, d: -1, x: 0, y: 0, z: 0, u: 0, v: 0 };
    }
    this.count = 0;
    this.dropped = 0;   // events lost to overflow since the start (debug)
  }

  clear() { this.count = 0; }

  /** Appends an event; returns it (or null when full). d, u, v are reset (set them on the returned event). */
  push(type, a = 0, b = 0, c = 0, x = 0, y = 0, z = 0) {
    if (this.count >= this.list.length) { this.dropped++; return null; }
    const e = this.list[this.count++];
    e.type = type; e.a = a; e.b = b; e.c = c; e.x = x; e.y = y; e.z = z;
    e.d = -1; e.u = 0; e.v = 0;
    return e;
  }
}
