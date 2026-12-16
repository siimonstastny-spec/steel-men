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
                        // [C107] Monster Hunter: d = attack index (type.attacks)
  MONSTER_ATTACK: 32,   // a = slot, b = mech hit (-1 building, -2 nothing in reach), c = damage dealt (0 = blocked),
                        // d = blocking mount index (-1 = not blocked), u = id, f has BLOCKED   x, y, z = hit point
                        // (an area strike sends one per body hit); C83: c = 0, d = -1 also when the mech evaded (EVADED)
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
  // block C74: points, crystals and structures of the Defense mode (src/sim/crystals.js, structures.js). "structure" =
  // slot in sim.structures.list (reused; u = its unique id), "stype" = index into world.defense.build.types
  POINTS: 51,           // a = mech, b = reason (POINTS_REASON: 1 wave bonus, 2 refund), c = points added
  CRYSTAL_DROP: 52,     // a = crystal slot, c = points in it, u = crystal id                 x, y, z = position
  CRYSTAL_PICK: 53,     // a = crystal slot, b = mech that picked it up, c = points, u = id     x, y, z = position
  CRYSTAL_EXPIRE: 54,   // a = crystal slot, u = id (life ran out / pool full)                  x, y, z = position
  BUILD_DENIED: 55,     // a = mech, b = BUILD_DENY code (HUD text), c = stype (-1 none), d = the command's op
  BUILD_START: 56,      // a = mech, b = structure, c = stype, u = id                           x, y, z = structure centre
  STRUCTURE_DONE: 57,   // a = structure, b = owner mech, c = stype, u = id                     x, y, z = centre
  STRUCTURE_REMOVED: 58,// a = structure, b = REMOVE_REASON (0 interrupted, 1 demolished), c = points back, d = owner, u = id
  STRUCTURE_HIT: 59,    // a = structure, b = monster slot (-1 projectile), c = damage, u = id   x, y, z = hit point
  STRUCTURE_DESTROYED: 60, // a = structure, b = owner mech, c = stype, u = id (by monsters)      x, y, z = centre
  WORK_START: 61,       // a = mech, b = structure, c = WORK kind (1 build, 2 repair)            x, y, z = mech
  WORK_END: 62,         // a = mech, b = WORK_END reason, c = WORK kind, d = structure           x, y, z = mech
  TURRET_FIRE: 63,      // a = structure, b = monster slot hit (-1 none), c = damage, u = id    x, y, z = hit point (gun shot)
  TURRET_BEAM: 64,      // a = structure, b = 1 on / 0 off, u = id                              x, y, z = muzzle
  // block C78: upgrades of the own mech in the Defense mode (src/sim/upgrades.js; branch = index into the data's branches)
  UPGRADE: 65,          // a = mech, b = branch, c = its new level, v = points paid
  UPGRADE_DENIED: 66,   // a = mech, b = UPGRADE_DENY code (HUD text), c = branch
  UPGRADES_UNLOCKED: 67,// a = levels open per branch now, b = previous, c = the wave whose boss opened them
  UPGRADES_LOST: 68,    // a = mech, b = levels lost (all branches), c = points lost (death wipe match option)
  // block C83: passive part abilities (src/sim/abilities.js). A hit absorbed by the personal part shield or an area shield
  // is a SHIELD_HIT too (u = SHIELD_LAYER: 0 reactor, 1 part shield, 2 area shield; v = the area shield's bearer)
  PART_SHIELD_DOWN: 69, // b = mech (its personal part shield emptied)                            x, y, z = hit point
  AREA_SHIELD_DOWN: 70, // a = bearer mech (its area shield emptied), b = mech whose hit emptied it  x, y, z = hit point
  EVADED: 71,           // a = mech that evaded, b = AVOID_SRC (0 strike, 1 projectile, 2 beam), d = shooter (-1 turret /
                        // monster), u, v = source (x, z) - the hit missed: no damage, no shield   x, y, z = hit point
  DEFLECTED: 72,        // a = deflecting mech, b = WEAPON_KIND of the shot, c = damage sent back, d = old shooter (-1
                        // turret / monster) - a projectile flies back (now the deflector's), a beam tick hits the shooter  x, y, z = point
  SELF_REPAIR: 73,      // a = mech, b = 1 self-repair started / 0 stopped (regen ability)       x, y, z = mech
  // block C85: torso / legs slot weapons (src/sim/auxWeapons.js)
  AUX_FIRE: 74,         // a = slot (0 torso, 1 legs), b = mech, c = flight time s of a ballistic shell / end height (y)
                        // of a ray (0 = other), d = AUX_KIND (0 shot, 1 missile, 2 shell, 3 ray, 4 area), u, v = end (x, z)
                        // of a ray / aimed landing point (x, z) of a shell                                    x, y, z = muzzle
  EMP_BLAST: 75,        // a = mech, c = radius (m), d = mech                                   x, y, z = mech centre
  STUNNED: 76,          // a = mech index / monster slot, b = SURFACE (MECH / MONSTER), c = s of stun, d = source mech,
                        // u = monster id (b = MONSTER; travels as u32 like the monster events)  x, y, z = position
  // block C86: active part abilities on the torso / legs slots (src/sim/activeAbilities.js)
  ACTIVE_START: 77,     // a = mech, b = slot (0 torso, 1 legs), c = ACT_KIND (1 flight, 2 hop, 3 charge, 4 cloak),
                        // u, v = landing / end point (x, z) of a move (else the mech)      x, y, z = mech (feet)
  ACTIVE_END: 78,       // a = mech, b = ACT_MOVE that ended (1 flight, 2 hop, 3 charge, 4 a fall), c = vertical speed
                        // at the touchdown (m/s, >= 0), d = ACT_END (0 landed, 1 blocked by a wall, 2 hit a body) x, y, z = feet
  CHARGE_HIT: 79,       // a = charging mech, b = SURFACE (MECH / MONSTER), c = damage dealt (0 = evaded), d = hit mech
                        // index (-1 = a monster), u = monster id (b = MONSTER; u32 on the wire)   x, y, z = contact point
  CLOAK: 80,            // a = mech, b = 1 on / 0 off, c = CLOAK_END reason when off (0 time, 1 attack, 2 destroyed, 3
                        // round reset)                                                     x, y, z = mech
  // [C95] campaign ground vehicles (src/sim/vehicles.js; campaign = single player). [C124] also the Steelfront wave units
  // (vehicles.js pool; on the network since protocol v31 - the generic event layout, d = shooter mech i8)
  VEHICLE_FIRE: 81,     // a = vehicle, b = weapon index, c = 1 missile                       x, y, z = muzzle
  VEHICLE_HIT: 82,      // a = vehicle, b = zone (0 hull, 1 turret), c = damage taken, d = shooter mech (-1 vehicle / none)  x, y, z = point
  VEHICLE_DESTROYED: 83, // a = vehicle, d = shooter mech (-1 vehicle / none)                 x, y, z = vehicle centre
  VEHICLE_SPAWN: 84,    // a = vehicle                                                        x, y, z = position
  // [C97] campaign aircraft (src/sim/aircraft.js; vehicles with air - the VEHICLE_* events above serve them too)
  AIRCRAFT_CRASH: 85,   // a = vehicle (a shot-down aircraft hit the ground / a roof)         x, y, z = crash point
  AIRCRAFT_BOMB: 86,    // a = vehicle, b = weapon index (a bomb released)                    x, y, z = release point (belly)
  // [C107] Monster Hunter attacks (src/sim/monsters.js "Monster Hunter attacks"; u = monster id, u32 on the wire). Also:
  // MONSTER_WINDUP d = the attack index (type.attacks), MONSTER_FIRE d = the ranged attack's index, MONSTER_ATTACK v =
  // HUNT_HOOK bits (PIN 1, MELEE 2, SHIELD 4, LEAP 8: the C108 knock-down hook, RAISED 16: a raised shield (C108) took
  // the blow, HOLD 32 [C109]: a bite of a monster holding a knocked-down mech, PINNED 64 [C109]: this hit knocked the
  // mech down) - all only in Monster Hunter
  MONSTER_LEAP: 87,     // a = slot, b = attack index, c = flight s, d = target mech (-1 none), u = id, v = arc height m
                        // (0 = a low lunge) - the take-off                                  x, y, z = landing point (y 0)
  MONSTER_LAND: 88,     // a = slot, b = attack index, c = radius m, d = mechs hit, u = id, v = 1 in the shallow water
                        // (its MONSTER_ATTACK per mech hit follow)                         x, y, z = landing point
  // [C109] Monster Hunter knock-down (src/sim/monsters.js "Knock-down"; u = monster id, u32 on the wire). While a monster
  // holds a mech its bites come as MONSTER_ATTACK (b = the held mech, v = HUNT_HOOK.HOLD 32), one per pin.bitePeriod
  MECH_PINNED: 89,      // a = mech, b = monster slot, c = attack index that knocked it down, d = monster slot, u = id,
                        // v = 1 by a leap's landing                                         x, y, z = mech position
  MECH_RELEASED: 90,    // a = mech, b = PIN_RELEASE reason (0 melee, 1 damage, 2 the held mech died, 3 timeout,
                        // 4 reset, 5 the monster was killed), c = share of
                        // pin.releaseShare the monster had lost, d = rescuer mech (-1 none: the held mech itself / no one),
                        // u = id                                                           x, y, z = mech position
  // [C112] Monster Hunter signature moves (src/sim/monsters.js "Signature moves"; u = monster id, u32 on the wire): one
  // event per phase change of m.sig (also the twin heads' second head: SIG.HEADS_WIND / HEADS_BITE). Their hits come as
  // MONSTER_ATTACK (v has HUNT_HOOK bits; the second head's also HUNT_HOOK_HEAD2 128) / MONSTER_LAND (the burrow's
  // surfacing, b = -1)
  MONSTER_SIG: 91,      // a = slot, b = new phase (SIG.*: 0 = the move ended), c = phase s (0 open), d = mech
                        // (pull: the caught / aimed mech; burrow / roll / second head: the target; -1 none), u = id,
                        // v = end reason (SIG_END.*) when b = 0; the warn circle's radius m for BURROW_WARN / DIVE_WARN;
                        // else the kind (SIG_KIND)                 x, y, z = phase point (roll: lane end, burrow /
                        // dive warn: circle centre, pull shot: the aim's end, else where it is)
  // [C113] Monster Hunter ranged signatures (src/sim/monsterRanged.js; u = monster id, u32 on the wire). b = RFX.* (monsterSig.js):
  //   CAST (the signature fired: c = rsig kind, d = target mech), ZONE_ON / ZONE_OFF (c = RZONE kind, d = zone slot, v = radius
  //   m), IMPACT (a lob / lava ball / geyser came down: c = mechs hit, d = zone slot, v = radius), STATUS (d = mech, c = RSTATUS,
  //   v = seconds), FLYER_ON / FLYER_GONE (d = flyer slot), FLYER_DOWN (d = flyer slot, v = the shooter mech), FLYER_HIT (d =
  //   flyer slot, v = the mech hit), BEAM_ON / BEAM_OFF (v = length m), ROAR (c = mechs hit), FLASH (c = mechs blinded),
  //   BURN (d = mech: a lava pool's burn tick). Their damage comes as MONSTER_ATTACK / HIT_MECH / MONSTER_BLOCKED.
  MONSTER_FX: 92,       // a = monster slot, b = RFX, c / d / v as above            x, y, z = where (muzzle, zone, mech)
  // [C123] Steelfront (src/sim/steelfront.js; "structure" = index into sim.steelfront.list = world.steelfront.structures,
  // "kind" = SF_KIND 0 tower / 1 generator / 2 main building). SHOT_SPENT only while sim.projectiles.spentEvents (Steelfront).
  SHOT_SPENT: 93,       // a = projectile kind (WEAPON_KIND), b = team, c = vertical speed (m/s), d = owner (-1 structure /
                        // turret), u, v = horizontal velocity (x, z m/s) - a projectile reached its range and falls without
                        // damage (the view drops it to the ground)                          x, y, z = where it ended
  SF_HIT: 94,           // a = structure, b = kind, c = damage, d = shooter mech, u = HP left (rounded down)  x, y, z = point
  SF_DESTROYED: 95,     // a = structure, b = team, c = kind, d = mech that dealt the last hit (-1 none)  x, y, z = centre
  SF_PROTECTED: 96,     // a = structure (a main building whose generators all stand: the hit did nothing), d = shooter  x, y, z = point
  SF_CORE_EXPOSED: 97,  // a = team whose main building can be damaged now (its first generator fell), b = that main building
  SF_FIRE: 98,          // a = structure (tower), b = target mech (-1 = another body, block C124), c = range m  x, y, z = muzzle
  MONEY: 99,            // a = mech, b = MONEY_REASON (steelfront.js), c = amount added, d = victim / structure (-1 none)  x, y, z = where; u = KILL kind + 1 that paid (0 = unknown) [C127]
                        // [C124] d = -1 for a wave unit's kill (its pool index would not fit the wire's i8)
  // [C124] Steelfront tank waves (src/sim/vehicles.js stepWaves)
  SF_WAVE: 100,         // a = wave number (1 = the first of the round), c = s until the next one (waves.interval)
  // [C126] Steelfront assembly (src/sim/steelfrontShop.js; slot = SHOP_SLOTS index, item = index into the team's offer)
  SF_SHOP: 101,         // a = mech, b = slot, c = money paid (0 = an owned part again), d = item  x, y, z = mech
  SF_FITTED: 102,       // a = mech, b = slot, d = item (the part is mounted: the mech has its new definition)  x, y, z = mech
  SF_SHOP_DENIED: 103,  // a = mech, b = SHOP_DENY reason, c = slot, d = item  x, y, z = mech
  SF_ZONE: 104,         // a = zone, b = owner mech (-1 = the zone is free again), c = the zone's team  x, y, z = zone centre
  // [C125] Steelfront jungle (src/sim/steelfrontJungle.js; "place" = index into sim.jungle.camps = arena steelfront.jungle,
  // tier = boss tier 1 / 2). The monsters' own events (spawn, hits, attacks, death) stay MONSTER_* / HIT_MONSTER.
  SF_CAMP_CLEARED: 105, // a = place, b = team of the last killer (-1 none), c = s until it comes back, d = last killer  x, y, z = camp
  SF_CAMP_SPAWN: 106,   // a = place, b = JUNGLE_KIND (0 camp), c = monsters  x, y, z = camp (back after its respawn; not at round start)
  SF_BOSS_KILLED: 107,  // a = place, b = killing team (-1 none), c = s until it comes back, d = last killer  x, y, z = den
  SF_BOSS_SPAWN: 108,   // a = place, b = boss tier, c = 1, d = -1  x, y, z = den (back after its respawn; not at round start)
  SF_BOSS_FIGHT: 109,   // a = place, b = team of the mech it fights, c = boss HP left (rounded up), d = that mech  x, y, z = boss
                        // (at most every bosses.<tier>.noticeSeconds per boss: the HUD warning C127 / bots C130)
  // [C134] Monster Hunter full repair (src/sim/upgrades.js buyRepair; refused = UPGRADE_DENIED, c = UPGRADE_REPAIR_OP - 1).
  // 110 (not 105): C135 runs at the same time and may take the next numbers
  HUNT_REPAIR: 110,     // a = mech, v = points paid  x, y, z = mech
});

/**
 * Event flags (ev.f, bit mask). BEAM = the hit came from a laser beam tick (HIT_MECH, SHIELD_HIT, HIT_TARGET arrive
 * every tick while a beam touches the body: views / HUD / sounds should not repeat one-shot effects for them).
 * BLOCKED (block C24) = a monster attack stopped by an arm shield (MONSTER_ATTACK).
 * WEAK (block C61) = the hit struck a monster's weak spot (HIT_MONSTER; c already includes the multiplier). The network
 * carries ev.f as u8 (src/net/protocol.js): flags must stay below 256.
 */
// C85 fix, client only (NetMirror; never set by the simulation, never on the wire): PREDICTED = an own AUX_FIRE the
// prediction made (muzzle + sound only: no ray end / flight time in it); SHOWN = the host's AUX_FIRE of the own mech
// whose predicted copy already showed the muzzle and played the sound (views / audio only add the ray end, the shell
// flight time / landing point)
export const EV_FLAG = Object.freeze({ BEAM: 1, BLOCKED: 2, WEAK: 4, SHOWN: 8, PREDICTED: 16 });

/**
 * What a projectile hit (IMPACT.a, raycast results); MONSTER = block C24 (hit.index = pool slot); VEHICLE = block C95
 * (a campaign vehicle: hit.index = sim.vehicles.list index, hit.zone 0 hull / 1 turret)
 */
export const SURFACE = Object.freeze({ NONE: 0, GROUND: 1, WALL: 2, OBSTACLE: 3, TARGET: 4, MECH: 5, MONSTER: 6, VEHICLE: 7 });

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
