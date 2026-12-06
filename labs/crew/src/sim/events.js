// STEEL MEN: Crew - per-tick event buffer of the simulation. The simulation writes what happened during one tick
// (shots, hits, impacts...), the view / HUD read it right after the tick (effects, trigger animation, hit marker).
// Events never feed back into the simulation. Preallocated: no allocation per tick; overflow drops the newest events.

/** Event types (ev.type). Fields per type: */
export const EV = Object.freeze({
  FIRE: 1,              // a = arm index (player)                              x, y, z = muzzle
  ENEMY_FIRE: 2,        // a = target index                                    x, y, z = muzzle
  IMPACT: 3,            // a = surface (SURFACE.*)                             x, y, z = point
  HIT_TARGET: 4,        // a = target index, b = zone index, c = damage        x, y, z = point
  TARGET_DESTROYED: 5,  // a = target index
  TARGET_RESPAWN: 6,    // a = target index
  ZONE_DESTROYED: 7,    // a = target index, b = zone index
  PLAYER_HIT: 8,        // c = damage                                          x, y, z = point
  PLAYER_DESTROYED: 9,
  OVERHEAT: 10,
  HEAT_RECOVERED: 11,
  RELOAD_START: 12,     // a = arm index
  RELOAD_DONE: 13,      // a = arm index
  DRY_FIRE: 14,         // a = arm index (trigger pulled, weapon blocked by heat) - once per pull
});

/** What a projectile hit (IMPACT.a, raycast results) */
export const SURFACE = Object.freeze({ NONE: 0, GROUND: 1, WALL: 2, OBSTACLE: 3, TARGET: 4, PLAYER: 5 });

export class EventBuffer {
  constructor(capacity) {
    this.list = new Array(capacity);
    for (let i = 0; i < capacity; i++) this.list[i] = { type: 0, a: 0, b: 0, c: 0, x: 0, y: 0, z: 0 };
    this.count = 0;
    this.dropped = 0;   // events lost to overflow since the start (debug)
  }

  clear() { this.count = 0; }

  /** Appends an event; returns it (or null when full) */
  push(type, a = 0, b = 0, c = 0, x = 0, y = 0, z = 0) {
    if (this.count >= this.list.length) { this.dropped++; return null; }
    const e = this.list[this.count++];
    e.type = type; e.a = a; e.b = b; e.c = c; e.x = x; e.y = y; e.z = z;
    return e;
  }
}
