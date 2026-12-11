// STEEL MEN: Crew - per-tick event buffer of the simulation. The simulation writes what happened during one tick
// (shots, hits, impacts...), the view / HUD read it right after the tick (effects, trigger animation, hit marker).
// Events never feed back into the simulation. Preallocated: no allocation per tick; overflow drops the newest events.

/**
 * Event types (ev.type). Fields per type ("mech" = index into sim.mechs; sim.playerIndex is the local player).
 * d = shooter mech index (-1 = a target / turret), u / v = where the shot came from (x, z), f = EV_FLAG bits.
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
  PART_DESTROYED: 15,   // a = mech, b = part index, d, u = 1 an arm that broke and stays on the mech (C60, world
                        // rule armBreaks: Defense), 0 = gone (an arm shot off, or another part)   x, y, z = mech position
  ROUND_END: 16,        // a = result (RESULT.*, mech 0's side), b = winning team (FFA: mech), c = 1 decided by the time limit (C20); the phase turns 'over' after roundEndDelay
  // block C4 (names match data/sounds.json namedEvents)
  MISSILE_HIT: 17,      // a = surface (SURFACE.*), d = shooter                 x, y, z = point (instead of IMPACT)
  MELEE_HIT: 18,        // a = surface, b = striking mech, c = damage, d       x, y, z = point
  LASER_ON: 19,         // a = arm index, b = mech                              x, y, z = muzzle
  LASER_OFF: 20,        // a = arm index, b = mech                              x, y, z = muzzle
  LOCK_START: 21,       // a = target mech, b = mech locking
  LOCK_ACQUIRED: 22,    // a = target mech, b = mech locking
  LOCK_LOST: 23,        // a = target mech, b = mech (lost, cancelled or the target destroyed)
  LOCK_FAILED: 24,      // a = -1, b = mech (lock pressed with nothing to lock / no lock weapon)
  ENERGY_OVERLOAD: 25,  // a = share (0 shield, 1 weapons, 2 move), b = mech
  SHIELD_HIT: 26,       // a = part index, b = mech hit, c = damage absorbed, d  x, y, z = point
  SHIELD_DOWN: 27,      // b = mech (shield emptied)
  // block C8: arm shield (a shield arm from the workshop covers its side's front)
  ARM_SHIELD_HIT: 28,   // a = mount index, b = mech hit, c = damage absorbed, d  x, y, z = point
  ARM_SHIELD_BROKEN: 29, // a = mount index, b = mech (the arm shield's HP is gone)
  // block C24: Defense mode. "slot" = index into sim.monsters.list (reused after a monster is gone; u = its unique id
  // where given), "type" = index into sim.world.defense.types, "tier" = index into sim.world.defense.tiers
  MONSTER_SPAWN: 30,    // a = slot, b = type, c = tier, d = portal, u = id, v = 1 boss  x, y, z = position
  MONSTER_WINDUP: 31,   // a = slot, b = target (-1 building, else mech), c = wind-up s, u = id   x, y, z = position
  MONSTER_ATTACK: 32,   // a = slot, b = mech hit (-1 building, -2 nothing in reach), c = damage dealt (0 = blocked),
                        // d = blocking mount index (-1 = not blocked), u = id, f has BLOCKED   x, y, z = hit point
                        // (an area strike sends one per body hit)
  MONSTER_FIRE: 33,     // a = slot, b = projectile kind (WEAPON_KIND.acid / plasma), u = id     x, y, z = muzzle
  HIT_MONSTER: 34,      // a = slot, b = type, c = damage, d = shooter mech, u = id (f: BEAM, WEAK)    x, y, z = point
  MONSTER_KILLED: 35,   // a = slot, b = type, c = tier, d = killer mech (-1 none), u = id, v = 1 boss  x, y, z = position
  WAVE_START: 36,       // a = wave, b = monsters in it (bosses included), c = bosses
  WAVE_CLEARED: 37,     // a = wave, c = s of the break before the next one
  BOSS_SPAWN: 38,       // a = slot, b = type, c = wave, u = id (after its MONSTER_SPAWN)       x, y, z = position
  CORE_HIT: 39,         // a = HP left (rounded down), b = monster slot (-1 = a projectile), c = damage   x, y, z = point
  CORE_DESTROYED: 40,   // a = wave reached                                                  x, y, z = building centre
  MECH_RESPAWN: 41,     // a = mech, c = s of damage protection                              x, y, z = spawn point
  MONSTER_BLOCKED: 42,  // a = mech, b = mount index, c = shield HP drained, d = monster slot (-1 projectile),
                        // u, v = source (x, z) - an arm shield stopped a monster's strike / projectile  x, y, z = point
  PORTAL_OPEN: 43,      // a = portal index (world.defense.portals), b = portals open now, c = the wave it opens for
                        // (sent when the wave before is cleared)                           x, y, z = portal centre
  AMMO_REFILL: 44,      // a = arm index, b = mech, c = rounds now in the magazine (block C54: one refill step while
                        // the arm does not fire; not sent for the full reload, that is RELOAD_DONE)
  // block C60: service at the building (Defense, src/sim/service.js)
  SERVICE_START: 45,    // a = mech                                                          x, y, z = mech position
  SERVICE_END: 46,      // a = mech, b = reason (SERVICE_END: 0 player, 1 done, 2 destroyed, 3 round over, 4 left the zone)  x, y, z = mech
  ARM_RESTORED: 47,     // a = mech, b = part index, c = arm index (a broken arm works again, its weapon as after a respawn)  x, y, z = mech
  // block C67: team deathmatch (src/sim/reinforce.js); the ride ends with MECH_RESPAWN (c = s of spawn protection)
  LIFT_START: 48,       // a = mech, b = team, c = bay index (world.arena.bunkers[b].bays)              x, y, z = bay centre
  REINFORCEMENT_LOST: 49, // a = team, b = reinforcements left, c = mech destroyed
  TEAM_OUT: 50,         // a = team (no reinforcements and no mech left: out of the round)
});

/**
 * Event flags (ev.f, bit mask). BEAM = the hit came from a laser beam tick (HIT_MECH, SHIELD_HIT, HIT_TARGET arrive
 * every tick while a beam touches the body: views / HUD / sounds should not repeat one-shot effects for them).
 * BLOCKED (block C24) = a monster attack stopped by an arm shield (MONSTER_ATTACK).
 * WEAK (block C61) = the hit struck a monster's weak spot (HIT_MONSTER; c already includes the multiplier). The network
 * carries ev.f as u8 (src/net/protocol.js): flags must stay below 256.
 */
export const EV_FLAG = Object.freeze({ BEAM: 1, BLOCKED: 2, WEAK: 4 });

/** What a projectile hit (IMPACT.a, raycast results); MONSTER = block C24 (hit.index = pool slot) */
export const SURFACE = Object.freeze({ NONE: 0, GROUND: 1, WALL: 2, OBSTACLE: 3, TARGET: 4, MECH: 5, MONSTER: 6 });

export class EventBuffer {
  constructor(capacity) {
    this.list = new Array(capacity);
    for (let i = 0; i < capacity; i++) {
      this.list[i] = { type: 0, a: 0, b: 0, c: 0, d: -1, x: 0, y: 0, z: 0, u: 0, v: 0, f: 0 };
    }
    this.count = 0;
    this.dropped = 0;   // events lost to overflow since the start (debug)
    this.flags = 0;     // EV_FLAG bits stamped on every pushed event (ev.f)
  }

  clear() { this.count = 0; this.flags = 0; }

  /**
   * Appends an event; returns it (or null when full). d, u, v are reset (set them on the returned event); f = the
   * buffer's current `flags` (set around a beam hit by ArenaSim.applyHit, EV_FLAG).
   */
  push(type, a = 0, b = 0, c = 0, x = 0, y = 0, z = 0) {
    if (this.count >= this.list.length) { this.dropped++; return null; }
    const e = this.list[this.count++];
    e.type = type; e.a = a; e.b = b; e.c = c; e.x = x; e.y = y; e.z = z;
    e.d = -1; e.u = 0; e.v = 0; e.f = this.flags;
    return e;
  }
}
