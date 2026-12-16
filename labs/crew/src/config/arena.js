// Arena (blocks C1, C2): simulation rules that are geometry rather than balance, AI tuning, view, cockpit, HUD and
// input constants. Balance (speeds, turn rates, weapons, heat, part HP, AI difficulty, modes) lives in
// data/balance.json, arena layouts in data/arenas/<id>.json.
// Units: metres, seconds, radians unless the name says Deg / Px. Angles: yaw 0 = facing -Z, positive yaw = turn left
// (counter-clockwise seen from above), positive pitch = up. Colours are 0xRRGGBB (grey PoC, tuned at the end).

import { NET_QUANT } from './net.js';   // [C60 QA] service HP threshold = half the snapshot's HP quantum

/** Fixed-step simulation (src/sim). Passed into ArenaSim by Arena.js - the simulation imports no config itself. */
export const ARENA_SIM = {
  hz: 30,                    // ticks per second
  maxFrameSeconds: 0.25,     // a longer frame (hidden tab, stall) is cut to this, the rest of the time is dropped
  maxTicksPerFrame: 8,       // safety cap of fixed steps per drawn frame
  maxProjectiles: 256,       // projectile pool (player + enemies)
  maxEvents: 128,            // events per tick (fire, hit, impact...) read by the view
  maxShotsPerTick: 4,        // a weapon firing faster than the tick rate fires up to this many shots in one tick
  aimRange: 600,             // the arms converge on the first thing along the aim ray up to this distance
  aimMinDistance: 12,        // convergence point never closer than this (muzzles sit beside the eye)
  spreadSigmas: 2,           // spread = sum of this many uniform rolls (a cheap bell curve), scaled to the weapon spread
  losClearance: 0.5,         // line-of-sight ray of the turret ends this far before the player (no self-hit)
  turretAimHeight: 0.6,      // the turret aims at this share of the player mech's height
  wallThickness: 2,          // boundary walls (projectile hits, view)
  startSeed: 'crew-arena',   // seed when Arena.js is not given one (a fresh random seed is used per round)
  // [C138] broadphase of the static obstacles (src/sim/obstacleGrid.js): square cells of this many m over the map;
  // arenas with fewer static obstacles than gridMinObstacles test them one by one; a walking mech gathers the boxes
  // within its radius + gridCollideMargin m (the pushes of one tick never carry it farther)
  obstacleGridCell: 16,
  obstacleGridPad: 1,        // m of grid margin round the items and the arena square
  gridMinObstacles: 32,
  gridCollideMargin: 4,      // [C138 QA] a body pushed farther than this in one tick is redone with the linear loop
};

/**
 * Mech body (block C2: the player and the AI mechs are the same entity), shared by sim and view: collision circle,
 * eye, hit zones (= parts) and weapon mounts. Part HP comes from balance.mechs.<id>.parts[part id].
 * Part box = [minX, minY, minZ, maxX, maxY, maxZ] in the mech's local frame (-Z = front, x = right, pivot on the ground).
 * frame: 'legs' (turns with the legs) | 'torso' (turns with the torso). role: 'leg' (slows the mech when damaged),
 * 'core' (destroyed = mech destroyed), 'arm' (destroyed = falls off with its weapons, gone from hit tests).
 * Mount = a weapon slot: the part that carries it, the command flag that fires it, and the muzzle relative to the eye
 * in the torso frame (x right, y up, z back = +Z). balance.mechs.<id>.weapons[i] goes into mounts[i].
 */
export const MECH_SHAPE = {
  radius: 3.2,               // collision circle on the ground
  height: 10,                // overall height (turret aim)
  headroom: 0.5,             // [C138] a map shape whose bottom is at least height + headroom is overhead: mechs walk
                             // under it (user 2026-12-16, PLAN O2); tools/buildings/gen-shapes.ps1 uses the same sum
  eyeHeight: 8,              // cockpit eye above the ground
  eyeForward: 0.8,           // eye ahead of the torso pivot (torso frame, -Z forward)
  parts: [
    { id: 'leftLeg', role: 'leg', frame: 'legs', box: [-2.0, 0, -1.1, -0.35, 4.6, 1.1] },
    { id: 'rightLeg', role: 'leg', frame: 'legs', box: [0.35, 0, -1.1, 2.0, 4.6, 1.1] },
    { id: 'torso', role: 'core', frame: 'torso', box: [-2.3, 4.6, -1.8, 2.3, 9.4, 1.6] },
    { id: 'leftArm', role: 'arm', frame: 'torso', box: [-3.8, 4.9, -2.8, -2.3, 8.4, 1.0] },
    { id: 'rightArm', role: 'arm', frame: 'torso', box: [2.3, 4.9, -2.8, 3.8, 8.4, 1.0] },
  ],
  mounts: [
    { part: 'leftArm', trigger: 'fireLeft', muzzle: { x: -3.0, y: -2.2, z: -1.5 } },
    { part: 'rightArm', trigger: 'fireRight', muzzle: { x: 3.0, y: -2.2, z: -1.5 } },
  ],
};

/**
 * AI tuning (src/ai) that is behaviour geometry rather than balance; the difficulty levels (reaction, aim error, heat
 * discipline, retreat...) live in balance.ai.difficulty. Passed in through rules.ai (the AI imports no config).
 */
export const ARENA_AI = {
  thinkSeconds: 0.2,           // perception / decision interval (staggered per mech)
  feelerSeconds: 1.0,          // obstacle look-ahead = current speed x this ...
  feelerMin: 9,                // ... but at least this many metres
  feelerStepDeg: 30,           // blocked heading: alternatives are tried in steps of this angle ...
  feelerSteps: 5,              // ... this many to each side
  feelerRadiusShare: 0.9,      // feelers test obstacles grown by this share of the mech radius (a touching mech can leave)
  turnGain: 2.5,               // leg turn command per radian of heading error
  turnInPlaceDeg: 75,          // heading error above which the mech stops to turn
  reverseBeyondDeg: 95,        // a heading further than this from the threat is walked backwards (legs face the threat,
                               // so the target stays within the torso's ±90°)
  reverseHysteresisDeg: 15,    // [C126 round 3] ± band around reverseBeyondDeg: starts walking backwards above 110°, stops
                               // below 80° (a heading near 95° flipped forward / backward every tick: the bot stood still)
  arriveDistance: 6,          // a goal point closer than this is reached
  rangeBand: 15,               // distance error (m) for a full approach / back-off heading
  closeInBeyond: 30,           // engaging a target this far (m) past the preferred distance: run straight at it (approach
                               // heading, sprint, move energy) instead of circling - a brawler must reach fist range
  orbitAngleDeg: 65,           // heading off the threat bearing at the preferred distance (target stays in torso reach)
  approachAngleDeg: 20,        // heading off the bearing when far too far
  backOffAngleDeg: 160,        // heading off the bearing when far too close (walked backwards)
  orbitFlipSeconds: [4, 9],    // orbit direction flips after a random time in this range
  engageStrafe: true,          // engaging mechs that can strafe (balance strafeSpeedShare > 0) keep their legs on the
                               // threat and combine throttle + side step towards the orbit heading
  coverMinHeight: 6.5,         // only obstacles at least this high hide a mech
  coverMargin: 2.0,            // cover point this far behind the obstacle (plus the mech radius)
  coverRecheckSeconds: 2.5,    // cover point is searched again this often while it is used
  stuckSeconds: 1.5,           // moving this long ...
  stuckDistance: 2,            // ... less than this far = stuck (orbit flips, new goal)
  memorySeconds: 6,            // a target out of sight is chased to where it was seen for this long, then hunted
  aimWanderSeconds: 0.9,       // aim error picks a new random offset this often (it drifts towards it)
  aimWanderRate: 3,            // drift speed of the aim error towards its target offset (1/s)
  sprintBeyond: 60,            // sprint towards a goal further than this ...
  sprintHeatShare: 0.45,       // ... while the heat is below this share
  coverExitHeatShare: 0.35,    // leaves cover when the heat dropped below this share
  coverArriveDistance: 1.5,    // a cover point is reached this close (well under coverMargin + radius: still hidden)
  retreatWeight: 0.6,          // retreating: cover points score better by this x their distance from the threat
  retreatMaxSeconds: 12,       // a retreat ends after this long (once the heat is below coverExitHeatShare) ...
  retreatCooldownSeconds: 20,  // ... and starts again at the earliest this long after it ended
  seedMix: 0x9e3779b1,         // golden-ratio mix of the mech index into the round seed (brain rng)
  errPitchShare: 0.6,          // vertical aim error vs. horizontal
  wanderJitter: 0.4,           // aim error re-roll interval varies by ± this share
  minThrottle: 0.3,            // throttle never drops below this while walking (except turning in place)
  turnThrottle: 0.15,          // throttle while turning in place
  sprintAlignDeg: 20,          // sprints only when the legs are within this of the heading
  aimMinDistance: 1,           // aim pitch is computed over at least this ground distance (m; no division by ~0)
  feelerHeight: 1,             // feelers run at this height through the obstacle boxes (any obstacle blocks walking)
  feelerTop: 1e4,              // obstacle boxes count as this high for walking (infinitely high)
  laserHeatLookahead: 0.5,     // a beam is started only when this many seconds of its heat stay under the heat cap
  energyAttackBelowHeat: 0.5,  // engaging: attack energy split below this heat share, balanced above
  threatMemorySeconds: 3,      // [C20] free for all: a mech that hit the bot this recently ...
  threatDistanceShare: 0.5,    // ... counts as this much nearer when the bot picks its target (most dangerous first)
  seedTickMix: 0x85ebca6b,     // [C69] team deathmatch: the tick of a lift arrival mixed into the brain rng (another exit
                               // and other choices after every respawn; tick 0 = round start = the seed as before)
  // [C69] team deathmatch (src/ai/bunkerNav.js, MechBrain): leaving the bunker after the lift, other teams' doorways
  tdm: {
    exitIn: 6,                 // inside waypoint this far in front of the doorway (m, from the barrier centre inwards)
    exitStep: 2,               // the outside point is searched outwards in steps of this (m) ...
    exitMinOut: 4,             // ... from this far past the doorway ...
    exitMaxOut: 60,            // ... up to this far: the first point on the terrain (ramp climbed) clear of obstacles
    exitClearOut: 4,           // ... plus this (m; the mech walks fully off the ramp)
    exitOpenMargin: 4,         // bunker without barriers (tdm_test): outside point this far past its outermost bay platform
    exitAlignShare: 0.4,       // inside the hall: heads for the inside waypoint until this share of the doorway half
                               // width off its axis (then straight out through the doorway)
    exitDoneSlack: 2,          // the exit is done this close (m, along the doorway axis) to the outside point
    exitMaxSeconds: 30,        // safety: gives up leaving after this long (then the usual behaviour)
    exitRandomShare: 0.3,      // share of exits picked at random (brain rng) instead of the best scored one
    exitEnemyPenalty: 40,      // m added to an exit's score per enemy near its outside point (a guarded doorway) ...
    exitEnemyRadius: 35,       // ... within this many metres
    exitStuckSeconds: 2.5,     // leaving: less than stuckDistance in this long = stuck -> another exit
    campRadius: 26,            // [QA 2026-12-11] zone of another team's doorway (m round the barrier centre; covers its ramp)
    openCampMargin: 10,        // bunker without barriers: zone = its outermost platform + this
    campMaxSeconds: 5,         // a bot may stay in another team's doorway zone this long ...
    campDecay: 1,              // ... (the time runs back at this rate outside, so stepping in and out does not reset it)
    campAvoidSeconds: 15,      // ... then leaves it and keeps out of it this long
    campAvoidMargin: 6,        // ... keeping this many metres more than the zone radius
    campLeaveExtra: 4,         // ... walking out radially to this many metres past that (review C69: shortest way out)
    groundEps: 0.05,           // ground within this of 0 counts as the terrain (m)
    // [C69, coordinator 2026-12-11] a bot without a target patrols instead of standing (bunkerNav.js patrolPoint)
    patrolCenterShare: 0.35,   // random point within this share of the arena half round its centre ...
    patrolEnemyShare: 0.5,     // ... or (this share of the picks) a point between the centre and another team's outside point
    patrolMidRange: [0.3, 0.65],   // ... at this share of the way from the centre (never in a doorway zone)
    patrolTries: 16,           // draws until a clear point (else the outside point of an own exit; QA verify-c69)
    patrolArrive: 8,           // a patrol point this close is reached -> the next one
    patrolMaxSeconds: 25,      // a new patrol point at the latest after this long (blocked way)
    counterMemoryMax: 4,       // loadout counter pick: at most this many killers remembered (data memory is clamped)
  },
  // [C108] bots raising a shield arm (src/ai/shieldTactics.js; MechBrain in PvP, DefenseBrain on a monster's wind-up)
  shield: Object.freeze({
    aimConeDeg: 10,          // PvP: the enemy's torso points at the bot within this -> it is aiming at it
    firedRecentSeconds: 1,   // PvP: ... or one of its arms fired within this
    frontShare: 0.8,         // the threat lies within this share of the raised cover cone (damage.raisedHalfCone)
    minHoldSeconds: 0.6,     // once raised, held at least this long
    maxHoldSeconds: 3,       // held at most this long ...
    restSeconds: 1.5,        // ... then lowered at least this long
  }),
};

/**
 * Defense mode (block C24): simulation rules that are geometry / technique rather than balance (balance: data/defense.json)
 * and the tuning of the allied bots (src/ai/DefenseBrain.js). Passed in through rules.defense.
 */
export const ARENA_DEFENSE = {
  flowCell: 4,                 // flow field grid towards the building (m per cell)
  flowClearance: 3.6,          // obstacles grow by this for the flow field (about a common monster's radius, C31: 3.2-3.8)
  separationCell: 11,          // spatial hash of the monster spacing (m; >= 2 x the largest common monster radius, brute 5.2)
  separationShare: 0.5,        // a monster moves this share of an overlap with another monster per tick
  // [C60 QA] service (sim/service.js): HP within this of a limit (repair cap, armUsableAt) counts as reaching it. Half the
  // snapshot's HP quantum (NET_QUANT.hpScale, rounded to nearest): the client's prediction, rewound to quantised HP,
  // then takes the same start / DONE / arm-restore decisions as the host
  serviceHpEps: 0.5 / NET_QUANT.hpScale,
  // C31 QA: a monster that strikes (windup / attack / recover) or stands within its strike distance of its mech target is
  // anchored - monsters behind it give way completely instead of pushing it into the mech, and slide round it sideways
  spreadShare: 0.5,            // ... sideways slide per tick round an anchored monster, as a share of the overlap
  mechGapMargin: 1.0,          // melee monsters keep (strike distance - this) from every mech, not just body contact
                               // (seen from the cockpit they stay above the consoles; the fist reach 7 m still hits them)
  thinkSeconds: 0.25,          // monsters re-check their target this often (staggered by pool slot)
  strikeSeconds: 0.15,         // 'attack' state after the wind-up (the strike pose; damage lands at its start)
  dyingSeconds: 0.9,           // a killed monster stays this long (state 'dying', not hittable) for the death animation
  coreReachMargin: 0.4,        // melee monsters reach the building from this much further than their attack range
  rangedStopShare: 0.85,       // a ranged monster with a line of sight stops walking at this share of its range
  projectileLifeShare: 1.3,    // monster projectiles fly range / speed x this seconds
  muzzleHeightShare: 0.7,      // monster projectiles leave at this share of the monster's height ...
  muzzleForwardShare: 1,       // ... this many radii in front of it
  aimHeightShare: 0.5,         // mechs aim / lock / melee at this share of a monster's height (its centre)
  strikeReachUp: 1.0,          // ★ [C86 review] a melee strike misses a mech whose feet are higher (alt: a jump, a roof)
                               // than the monster's height + this (alt 0 = never checked, old matches hash the same)
  // chasing a mech (QA fix): straight only over clear ground, else along the mech's flow field (src/sim/mechFlow.js)
  groundRayHeight: 0.5,        // clear-ground rays run this high (under the low walls' 3.5 m)
  groundRaySideShare: 0.8,     // ... one in the middle and one on each side this share of the monster's radius out
  mechFlowRefreshSeconds: 0.5, // a mech's flow field is rebuilt at most this often (and only when it changed cell)
  progressStep: 1.5,           // a monster counts as getting closer to its mech once it is this much nearer than before
  giveUpSeconds: 8,            // ... no progress this long (kiting / unreachable mech): back to the building ...
  calmSeconds: 6,              // ... ignoring mechs (aggro and hits) for this long
  nearCoreMargin: 3,           // a ranged monster chasing a mech strikes the building when its edge is this close to it
  // C36 QA: melee monsters going for the building spread round it (a place each on a ring round its box, the nearest
  // free one) instead of queueing behind the ones that already strike it
  coreSlotBand: 8,             // ... once their edge is within strike reach + this of the building (m; nearer than any
                               // obstacle beyond the ring: they walk to their place straight, not by the flow field) ...
  coreSlotGap: 1,              // ... they head for their place this far beyond their radius from the wall (front row) ...
  coreSlotSpacing: 1.05,       // ... places of two monsters at least (sum of their radii) x this apart along the ring ...
  coreSlotStep: 2,             // ... the nearest free place is searched in steps of this many metres ...
  coreSlotLead: 10,            // ... and they head at most this far ahead along the ring at a time (round the corners)
  coreSlotRingRef: 5,          // the ring's corners count as quarter circles of this radius (m) in the place coordinate
  // C48 (verify-c36 point 4): a monster blocked on the way to its place (brutes striking from 12-13 m in front of it) goes
  // round the crowd on the outside instead of waiting behind it
  coreSlotProgress: 2,         // ... it gets closer to its place (front-row point) once it is this much nearer than before ...
  coreSlotStuckSeconds: 4,     // ... no such progress this long while walking = blocked: it heads for the place round the
                               // outside of the monsters holding places between it and the place (a 2nd block: a free place
                               // the other way round the building, and so on, alternating)
  coreSlotDetourGap: 1.5,      // ... on a ring this far beyond their outer edge (+ its own radius) from the wall ...
  coreSlotDetourMax: 26,       // ... but at most this far (centre from the wall; forefield.json keeps ~28 m round the building
                               // clear except the radar tower; a brute round striking brutes needs 24.9) ...
  coreSlotDetourArrive: 1.5,   // ... until it is this close to its place along the ring: then it turns in (front row)
  // C74: building in the Defense mode (src/sim/structures.js, crystals.js) - rules, not balance (balance: data/defense.json
  // build). Structures are dynamic obstacles (world.arena.obstacles after the static ones): mechs, monsters, shots and the
  // bots' navigation all read them there.
  build: {
    crystalCapacity: 96,       // crystal pool (the oldest crystal makes room when it is full); snapshots carry them all
    startHpShare: 0.1,         // a structure under construction starts with this share of its HP, the rest grows with it
    moveDeadzone: 0.05,        // |throttle| or |strafe| above this interrupts a build / repair (turning does not)
    mapMargin: 2,              // a structure's footprint stays this far inside the arena edge
    overlapEps: 0.01,          // footprints may touch (snapped walls end to end): an overlap below this is no overlap
    turretThinkSeconds: 0.25,  // turrets re-pick their target this often (staggered by slot)
    turretFireConeDeg: 4,      // ... and fire / burn only within this of the target's bearing
    turretAimHeightShare: 0.5, // ... aiming at this share of the monster's height (its centre, as the mechs)
    // monster flow field (defenseWorld.js grid): a cell whose centre lies in a structure grown by flowClearance costs this
    // many extra cells per HP of the structure (expensive passage, not a wall: a free way round wins, a closed line leads
    // through the wall); rebuilt over several ticks after a change (the old field holds meanwhile)
    flowCostPerHp: 0.05,
    flowPopsPerTick: 1500,     // ... Dijkstra cells settled per tick
    flowDirCellsPerTick: 4000, // ... cells whose direction is written per tick (after the Dijkstra)
    blockTouch: 1.0,           // a walking monster whose edge is within this of a structure ...
    blockCos: 0.7,             // ... and whose way points into it (cos of the angle) attacks it (it stands in its way)
    // mechs (cut-off check and the bots' detour): an own grid of navCell metres (finer than the flow field: a mech gap of
    // a few metres matters), cells blocked within the mech radius x navClearanceShare of an obstacle / structure
    navCell: 2,
    navClearanceShare: 1,
    navGoalCells: 2,           // cells within (mech radius + this many cells) of the building's footprint = the building
    navRefreshSeconds: 0.5,    // a bot's detour field is rebuilt at most this often (and only after a change)
  },
  ai: {
    guardDistance: 32,         // bots hold this far from the building centre (towards the open portals; C31: out of the
                               // strike distance of monsters hitting the building, which stand ~19 m from its centre)
    leash: 62,                 // bots never chase a monster further than this from the building
    // C36: an arena with guardPosts (data/arenas/<id>.json): bots hold the gates the open portals' monsters go through
    postLeash: 62,             // ... then they never chase further than this from their current post (not the building)
    breachMargin: 3,           // a monster this many flow cells closer to the building than every guarded gate post got
                               // through: the gate bots fall back to the arena's fallback post (the square) until it is gone
    breachHoldSeconds: 4,      // ... and none has been past the gates for this long (C36 QA: no flicker between the posts)
    arriveDistance: 4,         // a goal point closer than this is reached
    detourMargin: 2.5,         // an obstacle in the way is rounded by its corner this far beyond the mech radius
    coreThreatRadius: 45,      // monsters this close to the building count as threatening it ...
    coreThreatShare: 0.6,      // ... their distance x this when the bot picks a target
    targetingMeShare: 0.5,     // a monster after this bot counts as this much nearer
    bossShare: 0.85,           // a boss counts as this much nearer
    bossAvoidMargin: 8,        // bots keep this far beyond a boss' reach (they back off, still firing)
    preferredRange: 26,        // ranged bots walk up to monsters until this distance ...
    minRange: 15,              // ... and back off when one is closer: just beyond a common melee monster's strike distance
                               // (mech radius + its radius + attack range: runner 13.0, thrall 13.6, brute 15.8 - C31);
                               // the guns hit every common monster from here (its top stands above the 20-degree pitch
                               // limit); melee arms swing at monsters closer than this
    aimErrorShare: 0.6,        // x the difficulty's aim error (C24 0.45 for monsters half as big; C31 kept the hit rate)
    fireConeShare: 0.6,        // x the difficulty's fire cone
    meleeSlack: 1.5,           // melee: swing when the monster is within reach + this
    // C60 service at the building (DefenseBrain; moved here from data/defense.json service.bot): a bot with a broken arm or
    // below serviceHpBelow of its max HP (never above service.cap) goes to the service in the break between waves, to
    // serviceGoalDistance m out from the building's footprint edge (never beyond service.radius)
    serviceHpBelow: 0.6,
    serviceGoalDistance: 7,
    // during a wave a bot goes only with no living monster this close to it and no other bot on the way / servicing
    // (user 2026-12-10: one bot at a time during waves, any number in the break)
    serviceQuietRadius: 60,
  },
  // [C105] Monster Hunter (match.hunter, data/hunter.json): rules, not balance (balance: data/hunter.json)
  hunter: {
    goalHalf: 4,               // half size (m) of the box round arena.hunter.center the flow field leads to (no building)
    switchShare: 0.6,          // the monster leaves its mech for another one only when that one is nearer than this x
                               // the current distance (no flicker between two mechs at about the same distance)
    emergeFarShare: 0.6,       // the wave's monster rises at one of the emerge points whose nearest living mech is at least
                               // this share of the farthest such distance (far from the mechs, not always the same point)
    bagSalt: 0x5a3c9e17,       // [C115] mixed into the round seed for the wave bag (data waves.pick 'bag'): its own stream,
                               // apart from the fight's rng and the spawn zones' (defense.js huntWaveType)
    // [C132] a killed giant (type.hunt) stays this long in 'dying' (Defense keeps ARENA_DEFENSE.dyingSeconds): its death
    // animation (MonstersView, DEFENSE_VIEW.death). Wire: the u8 timer x NET_QUANT.monsterTimeScale holds up to 5.1 s
    dyingSeconds: 3.5,
    // bots (DefenseBrain without posts): these keys replace ARENA_DEFENSE.ai for the giant monsters (strike distance of the
    // biggest ~22 m: mech radius + radius 9.6 + reach 11)
    ai: {
      preferredRange: 36,      // ranged bots keep about this far from the monster ...
      minRange: 27,            // ... and back off inside this
      bossAvoidMargin: 6,      // (a type with boss: true - none today)
      leapDodgeMargin: 4,      // [C107] a bot within the landing circle of a monster in flight (radius + mech radius + this)
                               // walks out of it, to this much beyond its edge (the full dodge is C109)
      // [C110] HunterBrain (src/ai/HunterBrain.js; docs/monster-hunter/GUIDE.md "Boti"). Ring = the circle round the
      // monster's centre the bot walks on; edge = gap between the bodies (monster radius + mech radius off the centres)
      orbitLead: 14,           // m ahead along the ring the bot walks to: it never stands (the monsters are quick)
      orbitMaxStep: 0.6,       // rad: ... at most this far round per decision (a small ring)
      biteKeepMargin: 6,       // ranged bots: ring edge = the monster's bite reach (maxRange x its size + biteReachSlack) + this
      minGap: 6,               // ring edge at least this (m) unless striking in melee
      gunRangeShare: 0.8,      // ... and the ring within this share of the longest working gun's range (it must still hit)
      kiteMargin: 6,           // the bot the monster hunts keeps this far beyond its leap's reach (edge maxRange x leapScale)
      kiteCooldownSeconds: 1.5,   // ... while the leap's cooldown left is under this (the leap is about ready)
      kiteSprintHeatShare: 0.45,  // ... sprinting to its ring below this heat share
      meleeApproachShare: 0.7, // a melee bot closes in to this share of its reach (edge) when the monster is busy with
                               // another mech (wind-up / strike / hold on it) or holds an ally it rescues
      rescueMeleeRadius: 40,   // ... a melee bot this close (edge) to the monster holding an ally goes to strike it
      rescueRangeShare: 0.7,   // ranged bots close in to this share of their ring while the monster holds an ally
      spreadMargin: 4,         // bots keep the monster's landing circle's diameter + this from each other on the ring ...
      spreadMin: 16,           // ... at least this (m; a monster without a leap)
      spreadFitShare: 0.95,    // ... at most this share of the chord that the living mechs leave each other on the ring
      spreadGain: 0.6,         // share of the overlap turned away per pass ...
      spreadPasses: 2,         // ... over every other mech
      shoreMargin: 4,          // goals stay this far inside the shore (the shallows slow); a dodge may go into the shallows
      deepMargin: 2,           // every goal stays this far inside the deep water boundary (deepRadius - mech radius)
      // [C134] a bot buys the full repair (data upgrades.repair) once its armour (hp / max hp) is below this share or an
      // arm is broken, and it has the points (bots buy nothing else, so the points wait for it)
      repairBelow: 0.4,
      dodgeReactShare: 0.15,   // a wind-up is noticed after the difficulty's reactionTime x this (medium 1 s -> 0.15 s)
      leapReactShare: 0,       // ... a leap's crouch (big, slow, telegraphed) after reactionTime x this: at once. C111
                               // made the flat types' landing circles 25 m: every 0.1 s of reaction is ~1 m of the run
      leapAllyShare: 1,        // the leap's target, which cannot run out of its own landing (note c110), also weighs how
                               // far the landing ends from the others (each capped at the circle + leapDodgeMargin) x this:
                               // it drags the landing away from its team
      leapEndTieShare: 0.01,   // ... + its own end distance x this (prefers farther among equally good headings)
      dodgeStepDeg: 15,        // dodge headings are tried in steps of this off the legs ...
      dodgeSteps: 5,           // ... this many to each side (the legs turn slowly: velocity follows the legs)
      dodgeAllSteps: 24,       // ... all round when the bot is slower than turnFreeSpeed (it turns in place first)
      turnFreeSpeed: 1.5,      // m/s
      turnCostShare: 1,        // a heading's turn time (leg turn rate) is taken off its run x this
      turnPenalty: 2,          // m of score per rad of turn (ties: the straighter heading)
      dodgeGoalMin: 12,        // a dodge goal lies at least this far ahead (the legs keep running)
      dodgeSprintHeatShare: 0.85,   // dodging sprints below this heat share
      leapShieldSeconds: 0.6,  // inside a landing circle it cannot leave: shield raised (torso to the landing) this long
                               // before the landing (a raised shield blocks, halves the throw and prevents the knock-down) ...
      jumpLeadSeconds: 0.5,    // ... and a flight ability jumps this long before it (in the air the landing misses)
      meleeHookShare: 0.8,     // a bite wind-up at it: melee swings only within this share of attacks.meleeHookSeconds
                               // before the bite (the blow counts as MELEE then: no knock-down)
      coverReach: 14,          // a ranged wind-up at it: cover within this many metres (findCover), else a side step ...
      sidestepDistance: 14,    // ... of this many metres
      coverHoldSeconds: 1.2,   // ... kept this long after the wind-up (the shot flies)
      pinLeadSeconds: 0.1,     // knocked down: the head twitch is led by the shot's flight + this (x difficulty leadTarget)
      weakSpotShare: { easy: 0.15, medium: 0.45, hard: 0.75 },   // share of the aim periods (aimWanderSeconds) at a weak
                               // spot by the difficulty id (missing id = 0: the centre)
      // [C112] signature moves (only when a type's signature is on; HunterBrain.sigReact)
      rollDodgeMargin: 4,      // a bot within a rolling ball's lane (ball radius + mech radius + this, ahead of the ball)
                               // runs out of it sideways
      burrowEscapeMargin: 3,   // a bot within a burrow warning circle (+ this) runs out of it
      pullSidestep: 12,        // a tentacle wind-up at a bot without a raisable shield in front: a side step this long
      headsKeepMargin: 2,      // a melee bot closing in on a twin-headed monster whose second head is (nearly) ready waits
                               // beyond that head's reach + this (m; a rescuer included)
      headsReadySeconds: 0.8,  // ... "nearly ready" = its cooldown under this (s); its wind-up at the bot: backs off as a bite
      // [C113] ranged signatures (only when one is in use; HunterBrain.rangedReact)
      zoneEscapeMargin: 3,     // a bot within a warn circle / pool (+ this) runs out of it
      beamDodgeMargin: 3,      // a bot within a beam's (charging) line, width + mech radius + this, steps off it ...
      beamSidestep: 12,        // ... this many metres sideways
      flashTurnDeg: 100,       // a flash wind-up in its view: the torso turns this far away from the lure
      flyerShootRange: 70,     // m: a flyer homing on the bot within this is shot first (aim at it)
      flyerAimSeconds: 0.1,    // the aim leads a flyer by its velocity x this
      blindSpreadDeg: 10,      // aim error added at full blinding / ink (x the strength) ...
      blindSpreadHz: 1.3,      // ... swinging this fast (deterministic sine of the match time)
    },
    // [C107] attacks and agility of the giant monsters (data/hunter.json attacks[] / agility; src/sim/monsters.js
    // "Monster Hunter attacks"); rules, not balance
    attacks: {
      max: 4,                  // most attacks[] per monster type (cooldowns: a fixed array per pool slot)
      biteReachSlack: 0.5,     // a bite lands on its target within its maxRange + this (m, edge to edge; the target moved
                               // a little during the wind-up)
      leapStopMargin: 1.5,     // a leap whose way crosses an obstacle taller than its arcHeight ends this far before it (m)
      leapAirTolerance: 1.5,   // a mech whose feet are higher than this (m) at the landing (a C86 jump / flight) is missed
      landHitHeight: 1.5,      // the landing's hit point on a mech: this high (m; its feet / legs)
      blockedKnockShare: 0.5,  // a landing blocked by an arm shield still throws the mech this share of the knockback
      knockStep: 2,            // the knockback moves in steps of at most this many metres (out of the obstacles after each:
                               // a thin wall is not jumped)
      knockStepHeight: 1.5,    // obstacles up to this over the mech's feet do not stop the throw (balance.active.stepHeight
                               // when the match has active abilities)
      meleeHookSeconds: 0.3,   // C108 hook: a mech counts as striking in melee when a melee arm fired within this (s) or
                               // a blow is pending (arm.swingTimer)
      circleBand: 6,           // the monster circles its mech while waiting for a cooldown within circleRange + this (m)
      circleRadialGain: 1.5,   // ... steering back to circleRange: radial share per (distance off / circleRange)
      dyingFallSpeed: 30,      // m/s a monster killed in the air / rising falls (sinks) to the ground while dying
    },
    // [C112] signature moves of the giant monsters (data/hunter.json monsters.<id>.signature; src/sim/monsters.js
    // "Signatures"; off until a type's signature.enabled): rules, not balance
    signatures: {
      hideMargin: 1,           // m: a burrowed / dived monster's feet lie its height + this under the ground (the whole hit
                               // box below the ground: no shot, beam or blow reaches it)
      arriveDistance: 0.5,     // m: a burrowing monster this close under its mech's position stops and warns
      rollStopMargin: 1.5,     // m: a roll whose lane meets an obstacle (any height) ends this far before it (crash)
      rollHitSlack: 0.5,       // m: the rolling ball hits a mech within its radius + mech radius + this (centres)
      diveMinMove: 60,         // m: a dive surfaces at least this far from where it went down (else the farthest point)
    },
    // [C107] look of the attacks (src/view/MonstersView.js, LeapMarkers.js, ArenaView.js): view only, never the simulation
    view: {
      leapTiltDeg: 20,         // a leaping monster pitches nose up at the take-off, nose down at the landing
      crouchShare: 0.12,       // the leap's wind-up crouches it by this share of its height
      lungeTiltDeg: 8,         // a low lunge (arcHeight 0) leans forward this much
      biteLungeShare: 0.45,    // a bite thrusts the whole body this share of its radius forwards (models: C110)
      emergeSplash: 18,        // splash particles when it starts to rise (x the effect density scale)
      emergeDrops: 6,          // drops per second while it rises (x the effect density scale)
      landDust: 10,            // dust puffs at a landing on sand / ground (smoke; x the effect density scale) ...
      landDustSize: 2.2,       // ... size factor
      landSplash: 16,          // splash particles of a landing in the shallow water
      landSparks: 10,          // ... sparks
      landShakeRadiusShare: 3, // the cockpit shakes within the landing radius x this (full at the centre, none at the edge)
      splashColor: 0xb8d06a,   // acid sea splash (isle: MAP_WATER colours; the dust of a landing is the effects' smoke)
      // landing circle during the flight (src/view/LeapMarkers.js: fills up as the landing nears; edge ring from
      // edgeInnerShare of the radius out, its opacity pulsing at pulseHz)
      marker: { color: 0xff3a20, fillOpacity: 0.36, edgeOpacity: 0.95, edgeInnerShare: 0.92, lift: 0.08, segments: 48,
        pulseHz: 3, pulseShare: 0.35, minFill: 0.05,   // pulseShare = opacity swing; minFill = fill share at take-off
        edgeLift: 0.12,                                // m: the edge ring over the fill (no z-fight)
        // [C107 review] contrast on the pale shallow water seen from above: a dark rim round the red edge (always drawn,
        // it is gameplay); weak graphics (effect density < lowEffectScale) draw the circles with lowSegments
        rimColor: 0x2a0400, rimOpacity: 0.85, rimOuterShare: 1.1, rimLift: 0.1, lowSegments: 24, lowEffectScale: 0.5 },
      fxHeight: 0.5,              // m: height of the splash / dust / spark bursts of a rise or a landing
      biteWindupBackShare: 0.25,  // bite wind-up: the body draws back this share of the bite thrust
      // [C109] knock-down look (MonstersView, ArenaView, HudDefense; the numbers of the rules are data/hunter.json pin, the
      // lying mech seen from outside data/animation.json pin.external)
      pin: {
        // [C109 QA] the simulation pulls the monster in over the mech (data pin.holdAimDeg); the look only adds a little
        // lean / thrust, so the drawn head stays near the hit-tested weak spot
        holdTiltDeg: 5,           // the holding monster leans its body down over the mech (nose down)
        holdThrustShare: 0.05,    // ... and pushes it forward this share of its radius
        chewHz: 2,                // jaw rhythm: the attack pose of its bones swings 0..1 this often per s
        chewMin: 0.35,            // ... between this and 1 (never fully closed)
        lieBlendSeconds: 0.45,    // own cockpit: the camera lies back / gets up over this (smoothstep; pin.lie of the data)
        eyeDropM: 1.2,            // own cockpit: ... and the eye sinks this much (m, x the same blend; the body lies)
        biteShakeShare: 0.6,      // own cockpit: a bite shakes it this share of ARENA_VIEW.shakeSeconds
        stopFlashSeconds: 0.35,   // HUD: the torso stop marks light up this long when the aim runs into the ±pin.twist limit
        stopAtShare: 0.98,        // HUD: ... the torso counts as at the stop from this share of the limit on
        iconAboveM: 3,            // HUD: the 'knocked down' icon of an ally floats this high over its mech's top (m)
        allyLineSeconds: 2.5,     // HUD: "an ally is knocked down" / "freed" line under the banner this long
        progressSteps: 100,       // HUD: the release bar's fill is written in these steps (DOM only on change)
      },
      // [C112] signature moves: the TEMPORARY look until C111's clips (anim.roll / burrow / surface / dive / pull / heads in
      // the family's anim; MonstersView uses a clip pose when the family has it, else these stand-ins)
      sig: {
        ballSquash: 0.55,         // a curled / rolling ball: its height x this ...
        ballWiden: 1.12,          // ... its width x this (a round lump)
        ballSink: 0.12,           // ... and it sits this share of its height lower
        spinShare: 1,             // the ball turns (rolled metres) / (its radius x this) rad about its side axis
        trailPerSecond: 14,       // dust puffs per s behind a rolling ball (x the effect density)
        crashSparks: 14,          // sparks when it crashes into an obstacle ...
        crashSparkHeightShare: 0.4,   // ... this share of its height up
        digDust: 12,              // dust puffs per s while it digs in / surfaces (x the effect density)
        warnDust: 10,             // dust puffs per s inside a burrow warning circle (x the effect density)
        warnCracks: 8,            // crack marks (dark rays) in a burrow warning circle, growing as it nears
        crackColor: 0x1c1208,
        crackWidth: 0.6,          // m: a crack's width
        crackOpacity: 0.85,
        crackLift: 0.03,          // m over the ground (no z-fighting)
        crackStartShare: 0.25,    // a crack's length: this share of the circle's radius at the warning's start, all at its end
        dustColor: 0x9a8566,      // dust of a roll trail / digging / a burrow warning
        bubbles: 14,              // splash drops per s inside a dive warning circle (x the effect density; the circle =
                                  // the monster's radius, LeapMarkers draws it as a landing circle)
        tentacles: 2,             // tentacle stand-ins from the mouth to the caught mech (cylinders)
        tentacleRadius: 0.35,     // m
        tentacleSpread: 1.4,      // m apart at the mouth
        tentacleColor: 0x5a1f5e,
        mouthHeightShare: 0.6,    // the tentacles leave the monster this share of its height up ...
        mouthForwardShare: 0.9,   // ... and this share of its radius ahead
        headShare: 0.3,           // twin heads: the second head stand-in (a ball) x the monster's radius ...
        headSideShare: 0.55,      // ... beside the first one by this share of its radius ...
        headUpShare: 0.78,        // ... this share of its height up ...
        headFwdShare: 0.85,       // ... this share of its radius ahead, ...
        headLungeShare: 0.5,      // ... lunging this share of its radius at the bite ...
        headWindBackShare: 0.4,   // ... drawn back this share of the lunge while winding up ...
        headToTargetShare: 0.35,  // ... and at the bite this share of the way towards its mech
        tentacleAimShare: 0.8,    // aiming: the tentacles reach this share of its radius ahead of the mouth
        tentacleTipHeight: 1.5,   // m: the flying tentacles' tip comes down to this height at the aim's end
        tentacleHoldHeight: 3,    // m: their tip on a caught mech without an aim height (mech def aimY)
        headColor: 0x888888,      // the second head when the type has no view colour
        sinkTiltDeg: 10,          // digging in / diving: the body tips nose down this much
        pullShakeM: 0.06,         // own cockpit while dragged: it shakes this much (m) ...
        pullShakeHz: 13,          // ... this fast (sideways; up and down this share of it) ...
        pullShakeUpShare: 0.5,
        pullLeanDeg: 4,           // ... and rolls this much towards the drag (the side of the monster)
        hudBlinkHz: 3,            // HUD warning ('Pod tebou!', 'Chapadla!') blink rate
      },
      // [C113] ranged signatures: the TEMPORARY look until C111's clips (src/view/HunterRangedView.js, LeapMarkers.js,
      // HudDefense.js, ArenaView.js); anim hooks of rangedSignature.anim play a family clip when it has one
      ranged: {
        castSwell: 0.08,          // a wind-up without a clip: the body swells this share (breath in) ...
        castGlowHz: 4,            // ... and its flyer / lure blinks this fast (flash: the warning)
        flyerSize: 1.1,           // m: a swarm flyer stand-in (a flat diamond, two flapping wings) ...
        flyerFlapHz: 9,           // ... flapping this fast ...
        flyerFlapDeg: 40,         // ... this far
        flyerColor: 0x3d5a2c,
        puddleLift: 0.05,         // m: ground pools over the ground (no z-fight) ...
        slimeColor: 0x7fd04a, slimeOpacity: 0.55,
        lavaColor: 0xff5a14, lavaOpacity: 0.8, lavaPulseHz: 1.5, lavaPulseShare: 0.25,
        puddleFadeSeconds: 0.6,   // ... fading in / out over this
        ballSize: 1.6,            // m: a lobbed crystal / lava ball (radius) ...
        ballArcShare: 0.35,       // ... its drawn arc height = this share of the throw's length (the sim needs none: over cover)
        crystalColor: 0xb7e8ff, lavaBallColor: 0xff7a1c,
        columnColor: 0xd8f2ff, columnOpacity: 0.6, columnHeight: 24,   // geyser: the water column (m high at its top; radius = the zone)
        beamColor: 0xffe27a, beamWidthShare: 0.5,   // beam: the drawn radius = width x this ...
        chargeWidth: 0.12,        // ... the aim line while charging starts this thick (m) and narrows to chargeMinShare
        chargeMinShare: 0.15,
        chargeOpacity: 0.5,
        roarColor: 0xfff2d0, roarOpacity: 0.28, roarSeconds: 0.5,   // the roar's shock cone, shown this long
        flashColor: 0xffffff, flashSize: 6, flashSeconds: 0.35,     // the lure's flash ball (m radius x size), this long
        segments: 16,             // round meshes (pools, beams, columns); weak graphics (effect density < lowEffectScale) ...
        lowSegments: 8,           // ... this many
        lowEffectScale: 0.5,
        // own cockpit / HUD (HudDefense)
        blindMaxOpacity: 1,       // the white of a full blinding ...
        blindReducedShare: 0.6,   // ... x this with the 'reduce flashes' setting (settings.graphics.reduceFlashes)
        inkSpots: 6,              // ink blobs on the glass at full ink (fewer as it fades)
        inkMaxOpacity: 0.9,
        swayViewShare: 1,         // the camera follows the simulation's aim sway x this (1 = the crosshair is where shots go)
      },
    },
    // [C113] ranged signatures of the giant monsters (data/hunter.json monsters.<id>.rangedSignature; src/sim/monsterRanged.js;
    // off until a type's rangedSignature.enabled): rules, not balance
    ranged: {
      zones: 12,                 // ground zones in the pool (pools, warn circles, columns): a new one past it is dropped
      flyers: 16,                // swarm flyers in the pool
      hitHeight: 1.5,            // m: the hit point of a zone / impact on a mech (its legs)
      flyerClimbShare: 0.35,     // a flyer leaves the mouth climbing this share of its speed ...
      flyerAimHeight: 0,         // ... and homes on the mech's aim height + this (m)
      flyerShotSlack: 0.3,       // m: a shot passing a flyer within its flyerRadius + this hits it
      beamMuzzleShare: 0.85,     // the beam / roar / flash come from this share of the monster's height (the head / lure)
      sway: { yawDeg: 7, pitchDeg: 4, hz: 0.8, hz2: 1.6, idPhase: 2.399 },   // aim sway of a roar at full strength
      lowFlashSeconds: 0.2,      // a blinding shorter than this (s) is not applied (a glance)
      flashFullShare: 0.5,       // [C113 round 2] within this share of the flash cone (torso yaw to the lure, pitch not
                                 // counted: the cockpit sees up) the blinding is full, then it falls to 0 at the cone's edge
    },
  },
};

/**
 * Target bodies (sim hit zones + view boxes). Box = [minX, minY, minZ, maxX, maxY, maxZ] in the target's local frame
 * (-Z = its front). `critical`: the target is destroyed when this zone reaches 0 HP. `turns`: the zone rotates with the
 * turret head (target.aimYaw) instead of the body (target.yaw). Zone HP comes from balance.targets.<kind>.hp[zone id].
 */
export const TARGET_SHAPES = {
  mech: {
    radius: 3.0,             // collision circle (the player cannot walk through)
    zones: [
      { id: 'legs', box: [-1.8, 0, -1.0, 1.8, 4.2, 1.0], critical: true },
      { id: 'torso', box: [-2.0, 4.2, -1.4, 2.0, 7.6, 1.4], critical: true },
      { id: 'leftArm', box: [-3.4, 4.6, -1.0, -2.0, 7.2, 1.0], critical: false },
      { id: 'rightArm', box: [2.0, 4.6, -1.0, 3.4, 7.2, 1.0], critical: false },
    ],
  },
  turret: {
    radius: 3.2,
    muzzleHeight: 5.0,       // shots leave from here (turret centre, local y)
    muzzleForward: 2.6,      // ... and this far in front of the head
    zones: [
      { id: 'base', box: [-2.6, 0, -2.6, 2.6, 3.6, 2.6], critical: true },
      { id: 'head', box: [-1.8, 3.6, -1.8, 1.8, 6.0, 1.8], critical: true, turns: true },
      { id: 'barrel', box: [-0.4, 4.4, -5.0, 0.4, 5.2, -1.8], critical: false, turns: true },
    ],
  },
};

/**
 * Spawn zones (block C27, src/sim/spawnZones.js): on arenas with `spawnZones` the mechs of a duel, free for all or team
 * match are drawn into zones at every round start (rules.spawn). Metres / degrees.
 */
export const ARENA_SPAWN = {
  margin: 5,                 // a point stays this far inside its zone and from every obstacle (grown by the mech radius)
  mateGap: 12,               // two mechs of one zone at least this far apart
  ffaMinDistance: 80,        // free for all / solo duel: every pair at least this far apart (else the best roll)
  jitterDeg: 15,             // start yaw = towards the arena centre (or the zone's faceDeg) +- this
  tries: 40,                 // rolls until nobody sees an enemy (team match: only the points again)
  pointTries: 200,           // random points tried per mech before the best one is taken
  targetHeight: 6,           // sight test: from the eye height to this height on the other mech (torso)
  salt: 0x5a3c9e17,          // the roll's own Rng = round seed ^ salt (the main sim.rng sequence stays untouched)
  maxPerZone: 8,             // most mechs in one zone (lobby limits: team size, free-for-all players = zones x this)
};

/**
 * The simulation's rules (ArenaSim / buildWorld / createStepContext `rules`), block C4b: plain data, no three.js, so the
 * host, the client's prediction and the tests take the same object (src/game/Arena.js re-exports it).
 */
export const ARENA_RULES = Object.freeze({
  sim: ARENA_SIM, mech: MECH_SHAPE, targets: TARGET_SHAPES, ai: ARENA_AI, defense: ARENA_DEFENSE, spawn: ARENA_SPAWN,
});

/** World view (src/view) */
export const ARENA_VIEW = {
  fovDeg: 70,
  near: 0.3,
  far: 900,
  background: 0x8a9096,
  fogNear: 140,
  fogFar: 520,
  groundColor: 0x6b7075,
  gridColor: 0x4d5257,
  gridStep: 10,              // metres between grid lines
  gridLift: 0.02,            // grid lines above the ground (no z-fighting)
  boxBaseColor: 0xffffff,    // obstacle material colour (tinted per instance)
  groundMargin: 300,         // ground plane extends this far past the walls (horizon)
  wallColor: 0x585d62,
  obstacleColor: 0x7d8288,
  hemiSky: 0xd8dde2,
  hemiGround: 0x3c4044,
  hemiIntensity: 1.6,
  sunColor: 0xffffff,
  sunIntensity: 1.4,
  sunDir: { x: 0.45, y: 1.0, z: 0.3 },
  targetColor: 0x9aa0a6,
  targetZoneColors: { legs: 0x80868c, torso: 0xa4aab0, leftArm: 0x8e949a, rightArm: 0x8e949a,
    base: 0x7a8086, head: 0x9ca2a8, barrel: 0x60666c },
  zoneDestroyedColor: 0x3a3d40,
  hitFlashColor: 0xf2f2f2,
  hitFlashSeconds: 0.08,
  hitFlashEmissive: 0.6,     // emissive intensity of the hit flash material
  wreckSink: 1.5,            // a destroyed target sinks this far into the ground (cheap "wreck" look)
  // walk bob (amplitude x settings.controls.walkBob); the phase advances with distance walked
  bobStepLength: 6,          // metres per step (one bob cycle = two steps)
  bobHeight: 0.35,           // vertical bob at walkBob = 1
  bobRollDeg: 1.2,           // roll at walkBob = 1
  bobSpeedRef: 12,           // speed at which the bob reaches full amplitude
  bobFrameFactor: 0.4,       // the upper cockpit frame lags the head by this share of the bob (moves "with the head")
  gyroBobDamp: 0.35,         // block C4: bob x this while the gyroscope aims (controls.gyroMode !== 'off')
  // camera shake when the player is hit
  shakeMeters: 0.25,
  shakeSeconds: 0.25,
  // recoil kick of the view per shot (pitch, decays); by weapon type (balance weapon "type"), missing = none
  recoilDeg: { projectile: 0.6, rapid: 0.12, missile: 0.3, melee: 0.8, laser: 0 },
  recoilReturnPerSec: 8,
  viewSeed: 'crew-view',     // seed of the view's own PRNG (shake, sparks): repeatable, never the simulation's
  // own mech destroyed: the camera sinks and rolls over this time
  deathSeconds: 1.4,
  deathDrop: 3.5,
  deathRollDeg: 28,
  deathPitchDeg: -12,
  markerLosSeconds: 0.15,    // enemy markers re-check the line of sight this often
  // [C82] co-op (match.coop): the pilot's name over every other human's mech (ArenaView.updateNameplates, HudCombat);
  // its anchor this far above the mech's top (sim.rules.mech.height), m; line of sight re-checked every markerLosSeconds
  nameplateAboveM: 1.2,
  // [C20] spectator: a destroyed player watches a living mech until the round is over (team match: teammates, free for
  // all: anyone) through a chase camera (ArenaView.setSpectate, PlayerController.updateSpectate). Rates are 1/s.
  spectate: Object.freeze({
    delaySeconds: 2.5,       // the own wreck (cockpit sinking, deathSeconds) before the view moves on
    switchSeconds: 2,        // a watched mech destroyed: its wreck this long, then its killer / the next mech
    chaseDistance: 18,       // camera behind the watched mech's torso ...
    chaseHeight: 12,         // ... this high above the ground ...
    lookHeight: 7,           // ... looking at this height over the mech (its torso)
    minDistance: 4,          // a wall / obstacle behind the mech pulls the camera in, never closer than this
    wallMargin: 1.2,         // the camera stays this far in front of the wall / obstacle it was pulled in by
    ceilingMargin: 2.5,      // [C53] under an arena ceiling (bunker) the camera stays at least this far below it
    followRate: 6,           // position follow (a switch snaps)
    yawFollowRate: 5,        // turn follow of the camera behind the torso
  }),
};

/**
 * Mech bodies of the other mechs (MechsView): grey boxes, one InstancedMesh for all. The hit zones of MECH_SHAPE.parts
 * are drawn as they are; `details` add boxes per part (feet, cockpit, barrels). Frames: legL / legR (swing at the hip),
 * torso (twist), arms (torso + aim pitch at the shoulder).
 */
export const MECH_VIEW = {
  teamColors: [0x9aa6b2, 0xb09488],   // per team (0 = player side, 1 = hostile), grey PoC tint
  damagedColor: 0x45484b,    // parts darken towards this as they lose HP ...
  damagedTint: 0.65,         // ... up to this share at 0 HP
  destroyedColor: 0x2c2e30,  // destroyed leg stumps, wrecks
  detailColor: 0x50555a,     // feet / barrels / cockpit glass (not tinted by team)
  flashColor: 0xf4f4f4,
  flashSeconds: 0.08,
  hipHeight: 4.6,            // legs swing around this height
  shoulderHeight: 7.4,       // arms pitch around this height
  stepLength: 5,             // metres per step (one swing cycle = two steps)
  legSwingDeg: 24,           // leg swing at full walk speed
  swingSpeedRef: 11,         // speed of the full swing
  fallSeconds: 1.3,          // a destroyed mech tips over in this time ...
  fallTiltDeg: 78,           // ... by this angle (backwards) ...
  fallSink: 0.8,             // ... and sinks this far
  debrisMax: 12,             // falling arm pieces (pool, oldest reused)
  debrisSpeed: 6,            // outward speed of a shot-off arm
  debrisUp: 5,
  debrisSpinDeg: 220,        // tumble speed while falling (deg/s)
  debrisGravity: 22,
  // RTS models (ModelLibrary / MechModel, block C2M) replace the boxes of a mech once its type is loaded
  modelTeamColors: [0x3a78c8, 0xc8302c],   // team paint per team (0 = player side, 1 = hostile)
  modelTypes: ['earth', 'mars', 'mercury', 'venus'], // enemy N without a type in the data (arena spawn / balance mech) cycles these ([C62] + Venus V2)
  modelArmRaiseDeg: 80,      // arm raise at aim pitch 0 (0 = hanging down, 90 = pointing forward); + the aim pitch.
                             // [C57] only the fallback pose: before the animation library loads / when it fails (src/anim)
  modelParts: { leftLeg: 'legL', rightLeg: 'legR', torso: 'torso', leftArm: 'armL', rightArm: 'armR' },   // sim part -> model
  modelDebrisRest: 0.7,      // a shot-off model arm stops falling when its pivot (shoulder) is this high
  // [C60] Defense: a broken arm (world rule armBreaks, PART_DESTROYED.u = 1) stays on and hangs instead of falling off.
  // Boxes: it droops by this angle around the shoulder instead of following the aim; models: the animated arm is at rest
  // anyway (ArmTracker: the sim arm is dead), the fixed pose sets its raise to 0 (hanging).
  brokenArmDroopDeg: 55,
  brokenSparkEvery: 0.7,     // s between spark bursts of a broken arm (EffectsView.burst, scaled by the effect density)
  brokenSparks: 3,
  serviceSparkEvery: 0.3,    // a mech servicing at the building: welding sparks this often ...
  serviceSparks: 4,          // ... this many per burst ...
  serviceSparkHeight: 6.2,   // ... at this height (m) in front of the torso ...
  serviceSparkAhead: 1.6,    // ... and this far ahead of the mech's centre
  details: [
    { part: 'leftLeg', frame: 'legL', box: [-2.2, 0, -2.0, -0.15, 0.7, 1.4] },     // foot
    { part: 'rightLeg', frame: 'legR', box: [0.15, 0, -2.0, 2.2, 0.7, 1.4] },
    { part: 'torso', frame: 'torso', box: [-1.4, 7.6, -2.0, 1.4, 8.6, -1.7], color: 0x2a3138 },   // cockpit glass
    { part: 'leftArm', frame: 'arms', box: [-3.35, 5.6, -5.4, -2.75, 6.2, -2.8] },  // barrel
    { part: 'rightArm', frame: 'arms', box: [2.75, 5.6, -5.4, 3.35, 6.2, -2.8] },
  ],
};

/** Projectiles and impacts (InstancedMesh pools) */
export const ARENA_FX = {
  tracerWidth: 0.25,
  tracerLength: { projectile: 6, rapid: 3.5, enemy: 5 },
  tracerColor: { player: 0xfff2c0, enemy: 0xff9a7a },
  sparksMax: 192,            // impact particle pool at effect density 1 (scaled by the graphics effect density)
  sparksPerImpact: 6,
  sparksPerHit: 10,
  sparkSize: 0.35,
  sparkSpeed: 14,
  sparkUp: 6,
  sparkGravity: 22,
  sparkSeconds: 0.45,
  sparkColor: 0xffe2a0,
  sparksPerEnemyShot: 4,     // small burst at a turret / enemy mech muzzle (the player's own muzzles are hidden by the console)
  sparksPerWreck: 24,        // burst when another mech is destroyed
  sparksMin: 16,             // spark pool never smaller than this, whatever the effect density
  sparkSpread: 2,            // horizontal spark velocity = (random - 0.5) x this x sparkSpeed
  sparkUpMinShare: 0.5,      // vertical velocity = sparkUp x (this + random)
  sparkLifeMinShare: 0.5,    // life = sparkSeconds x (this + random x (1 - this))
  sparkFadeShare: 0.5,       // sparks shrink during the last share of sparkSeconds
  // block C4
  missileLength: 1.8,        // missile body (drawn like a thick tracer, own colour)
  missileWidth: 0.45,
  missileColor: { player: 0xe8f4ff, enemy: 0xffc8a0 },
  laserWidth: 0.16,          // beam thickness (m)
  laserColor: { player: 0x8fe8ff, enemy: 0xff6a5a },
  laserSparksPerSec: 28,     // sparks where a beam touches something (x the effect density)
  sparksPerMelee: 18,        // burst of a melee strike that hit
  sparksPerMissile: 16,      // burst of a missile hit
  sparksPerShield: 3,        // small burst when another mech's shield takes a hit
};

/** Upper cockpit frame (window struts) - a child of the world camera, positions in camera space */
export const COCKPIT_FRAME = {
  color: 0x3f4347,
  depth: 1.2,                // distance of the frame from the eye
  strutWidth: 0.12,
  topBarHeight: 0.14,
  // the frame's opening relative to the view at `depth`: share of half-width / half-height kept free
  sideStrutX: 0.86,
  topBarY: 0.78,
  slant: 0.18,               // side struts lean inwards at the top by this share of the half-width
  // [C72] the opaque helmet / frame parts cover the own arms (a stencil mask of the frame before the arms pass);
  // false = the arms over the whole cockpit frame as before (A/B check: window.steelMenCrew.arena.view.armsUnderHelmet)
  armsUnderHelmet: true,
  // [C72] stencil bit of that mask (screen buffer, written / read only around the arms pass); BunkerView (C68) uses
  // bits 1 and 2 in the world pass - keep them apart
  armsMaskStencilBit: 4,
};

/**
 * Lower console (a separate layer fixed to the screen, orthographic camera in CSS px). Sizes are shares of
 * u = min(width, height) x settings.controls.touchScale, so the levers stay under the touch zones on every aspect ratio.
 */
export const COCKPIT_CONSOLE = {
  color: 0x4a4e52,
  topColor: 0x565a5e,
  leverColor: 0x2e3134,
  knobColor: 0x6a6e72,
  triggerColor: 0x5c6064,
  triggerFireColor: 0xd8c27a,
  buttonColor: 0x50545a,
  sideWidth: 0.62,           // left / right console width
  sideHeight: 0.40,          // left / right console height (screen)
  centerHeight: 0.13,        // centre strip height (stretches between the side consoles)
  stripHeight: 0.025,        // lighter edge strip along the top of each console
  depthPx: 0.25,             // console thickness (z) in u
  leverRestLeanDeg: 25,      // sticks lean towards the viewer at rest (reads as seen from above)
  leverLength: 0.20,
  leverWidth: 0.035,
  knobSize: 0.07,
  leverTiltDeg: 24,          // full stick deflection
  triggerDepth: 0.05,        // trigger thickness in u
  triggerPressDepth: 0.025,  // how far a trigger sinks when pressed (u)
  triggerHoldShare: 0.4,     // a held (not firing) trigger sinks this share of the press depth
  triggerFireSeconds: 0.09,  // a shot keeps the trigger fully down this long
  leverFollowPerSec: 18,     // lever smoothing towards the input
  hemiSky: 0xffffff,
  hemiGround: 0x303336,
  hemiIntensity: 1.8,
  sunColor: 0xffffff,
  sunIntensity: 1.2,
  sunDir: { x: 0.3, y: 0.8, z: 1 },
  fireEmissive: 0.35,        // emissive intensity of a firing trigger / pressed button
  centerDepthShare: 0.8,     // centre strip thickness vs. the side consoles
  gripScale: { x: 0.8, y: 1.6, z: 0.8 },   // weapon stick grip = knobSize x this (the move lever has a cube knob)
  buttonFaceShare: 0.85,     // drawn trigger / button radius vs. its touch zone radius
  pressedScale: 0.92,        // radius of a fully pressed button
  buttonSegments: 24,
  leverSegments: 10,
  cameraZ: 500,              // orthographic camera distance (px units)
  cameraFar: 1000,
};

/**
 * Touch / screen control layout (landscape), shared by the touch source (hit zones) and the console (levers sit under
 * the zones). Positions = shares of u from the screen's bottom-left (move side) / bottom-right (weapon side);
 * settings.controls.leftHanded mirrors x.
 */
export const CONTROL_LAYOUT = {
  moveLever: { x: 0.24, y: 0.21 },          // left lever pivot / joystick hint (from bottom-left)
  weaponLever: { x: 0.33, y: 0.05 },        // right stick pivot (from bottom-right), between the trigger buttons
  fireLeft: { x: 0.46, y: 0.24, r: 0.115 }, // left-arm trigger button (from bottom-right)
  fireRight: { x: 0.20, y: 0.33, r: 0.125 },// right-arm trigger button
  centerTorso: { x: 0.07, y: 0.50, r: 0.055 },
  pause: { x: 0.07, yTop: 0.07, r: 0.05 },  // from top-right
  // [C60] service context button (from bottom-right, above the centre-torso button): active and drawn only while the HUD
  // offers the service (TouchSource.setServiceButton)
  service: { x: 0.07, y: 0.68, r: 0.065 },
  // [C76] building (Defense with structures, TouchSource.setBuildUi): build toggle (open the bar / close it), and while
  // the bar is open rotate + place; out of the bar the context buttons repair / demolish (hold) at the structure aimed at.
  // From bottom-right like the service button. Type icons: a row under the top edge, centred (yTop from the top, gap =
  // centre distance), shown only while the bar is open (at most typesMax).
  build: {
    toggle: { x: 0.2, y: 0.62, r: 0.06 },
    rotate: { x: 0.2, y: 0.8, r: 0.055 },
    place: { x: 0.36, y: 0.62, r: 0.08 },
    repair: { x: 0.36, y: 0.62, r: 0.07 },
    demolish: { x: 0.36, y: 0.8, r: 0.06 },
    types: { yTop: 0.24, gap: 0.17, r: 0.07 },
    typesMax: 4,
    typeFontPx: 11,        // label size of a type icon (TouchControlsView)
  },
  joystickRadius: 0.12,
  joystickKnobShare: 0.8,                   // drawn knob diameter vs. joystick radius
  buttonHitScale: 1.15,                     // touch buttons accept a slightly larger circle than drawn
  sprintOverreach: 1.25,                    // forward drag beyond radius x this = sprint
  topDeadBand: 0.14,                        // strip at the top (HUD, pause) where a touch starts no joystick / aim
};

/**
 * Default keys of the block C4 actions, used by the arena only while KEYBINDINGS (config/keys.js) has no entry for
 * them (the coordinator moves them there, then these are ignored). Not WASD / R / C / Q E F; Tab cannot be bound
 * (FORBIDDEN_KEYS), so the cursor is freed with X (below the move keys, "eXit cursor").
 */
export const ARENA_KEY_DEFAULTS = Object.freeze({
  energyBalanced: Object.freeze(['Digit1']),
  energyAttack: Object.freeze(['Digit2']),
  energyDefense: Object.freeze(['Digit3']),
  energySpeed: Object.freeze(['Digit4']),
  freeCursor: Object.freeze(['KeyX']),
  // [C76] building keys live in KEYBINDINGS (src/config/keys.js) - no duplicate here
});

/** Input tuning (src/input) */
export const ARENA_INPUT = {
  mouseRadPerPx: 0.0022,       // x settings.controls.mouseSensX / Y
  touchAimRadPerPx: 0.0045,    // x settings.controls.touchSens
  gamepadAimRadPerSec: 2.2,    // full right-stick deflection
  gamepadDeadZone: 0.15,
  gamepadTriggerThreshold: 0.35,
  // standard gamepad mapping (https://w3c.github.io/gamepad/#remapping)
  gamepad: {
    moveAxisX: 0, moveAxisY: 1, aimAxisX: 2, aimAxisY: 3,
    fireLeft: 6, fireRight: 7, sprint: 10, centerTorso: 3, pause: 9,
    // block C4: RB = lock target; D-pad = energy presets (up balanced, left attack, down defense, right speed)
    lockTarget: 5,
    energyPresets: { 12: 'balanced', 14: 'attack', 13: 'defense', 15: 'speed' },
    // [C60] X (west face button) = service at the building; was free (A 0, B 1, LB 4, Back 8, R3 11 still are)
    service: 2,
    // [C76] building (Defense): LB (was free) opens / closes the build bar. The buttons below are read always; what they do
    // depends on the bar (BuildControl): A = rotate in the bar / repair the aimed structure out of it; B = close the bar /
    // cancel the work, held out of the bar = demolish the aimed own structure; in the bar the D-pad (energy presets
    // up / left / down) picks type 1 / 2 / 3, RB (lock) the next type, LT / RT (fire) place.
    buildMenu: 4, buildA: 0, buildB: 1,
    // [C79] Back / Select (was free; R3 11 still is) = 'ready' in the first Defense countdown
    ready: 8,
  },
  maxAimLeadDeg: 35,           // the aim target never runs further than this ahead of the torso (no wind-up)
  pauseDebounceMs: 350,        // an Esc key event right after the pointer-lock loss (same key press) does not unpause
};

/** HUD (DOM over the world, top / centre only - nothing important under the thumbs) */
export const ARENA_HUD = {
  hitMarkerSeconds: 0.15,
  killMarkerFactor: 2,        // the kill marker stays this many times longer than a hit marker
  // [C61] hit on a monster's weak spot (HIT_MONSTER with EV_FLAG.WEAK): longer, bigger, own colour (arenaStyles .smc-weak)
  weakMarkerFactor: 1.6,
  weakMarkerScale: 1.35,
  weakMarkerColor: '#ff5a3c',
  // [C46] (narrowWidthPx / the smc-narrow class are gone: the DOM HUD scales with the view, ARENA_HUD.view below)
  damageFlashSeconds: 0.3,
  aimMarkerMinPx: 3,          // the aim-target marker shows only when it is this far from the crosshair
  twistIndicatorPx: 140,      // width of the torso-vs-legs bar
  percent: 100,               // shares shown as percent
  secondsPerMinute: 60,       // round time mm:ss
  // own parts schematic: HP share thresholds of the colour steps (ok / damaged / critical; 0 = destroyed)
  partDamagedBelow: 0.66,
  partCriticalBelow: 0.33,
  schematicPxPerM: 6,         // own mech schematic scale (front view of the part boxes)
  zoneLabelSeconds: 0.7,      // hit zone label under the crosshair
  // [C16] "pilot · lv. N" of the locked mech (network): its bottom edge this far ABOVE the crosshair centre (CSS px, scaled
  // with the HUD), clear of the lock ring (24 px radius) - below the crosshair sit the arm status rows and the zone label,
  // and the target marker's distance ("55 m") hangs under the marker box
  lockLabelAbovePx: 34,
  partDestroyedSeconds: 1.6,  // "destroyed: left arm" message
  hitDirSeconds: 1.1,         // damage direction arc around the crosshair fades over this time
  hitDirSlots: 4,             // at most this many arcs at once (oldest reused)
  markerMaxDistance: 400,     // enemy markers only up to this distance
  markerMinPx: 22,            // marker box size limits (scaled by distance)
  markerMaxPx: 120,
  markerHeightShare: 1.15,    // marker box height vs. the projected mech height
  // [C82] co-op name tags over the other humans (HudCombat.setNameplates; anchor height = ARENA_VIEW.nameplateAboveM)
  nameplateMaxDistance: 400,  // shown only up to this distance (m)
  nameplateMaxChars: 16,      // longer pilot names are cut with an ellipsis
  nameplateEllipsis: '…',
  nameplateStepPx: 2,         // tag position quantised to this (fewer style writes)
  // block C4: cockpit instruments (DOM console, bottom centre between the thumb zones)
  // weapon name in the HUD by the weapon's simulation type (i18n arena.weapon.<key>): workshop weapons (C6, w_<Set>)
  // keep only the type of the balance weapon they were derived from; unknown types use weaponLabelFallback
  weaponLabelByType: Object.freeze({ rapid: 'autocannon', projectile: 'cannon', missile: 'missiles', melee: 'fist', laser: 'laser' }),
  weaponLabelFallback: 'cannon',
  // [C70] the label is the arm part's name (HangarFormat weaponPartName); longer names are cut with an ellipsis per place
  // (characters; ammo count comes after it). frame = DOM boxes (CSS ellipsis cuts too), glass = canvas glass HUD, console = instruments
  weaponNameMaxChars: Object.freeze({ frame: 18, glass: 14, console: 14 }),
  // [C70] generic arm parts whose set name is no weapon name (Basic.arm): the label is the weapon type's name instead
  weaponNameFromTypeSets: Object.freeze(['Basic']),
  beamRepeatSeconds: 0.4,     // laser beam hits (every tick): hit marker / damage flash / arc / zone label at most this often
  lockTapMarginPx: 18,        // a tap this close around an enemy marker locks it (touch)
  lockRingSteps: 20,          // lock progress ring quantised to this many steps (fewer style writes)
  heatRedZoneShare: 0.8,      // heat gauge: red zone from this share of max heat
  trianglePx: 104,            // energy triangle drawing size (CSS px)
  triangleViewBox: 100,       // SVG units of the triangle drawing (side = viewBox - 2 x pad)
  trianglePad: 9,             // room around the triangle for the knob
  triangleKnobR: 6,           // target knob radius (SVG units); the actual split is a dot of half this
  triangleSnap: 0.06,         // a drag this close (barycentric) to the even split snaps to it
  triangleStep: 0.5,          // knob / dot positions quantised to this (SVG units)
  radarPx: 96,                // radar diameter (CSS px)
  radarRangeM: 220,           // radar range (metres to the edge); heading-up (torso direction = up)
  radarMissileDots: 12,       // at most this many missiles drawn on the radar
  radarStepPx: 1,             // dot positions quantised to this
  // [C46] instrumentsNarrowScale removed (nothing used it; the DOM console is only the invisible hit area now)
  // [C46] DOM HUD size by the view (src/view/cockpit/hudFit.js, user 2026-12-08 "HUD on small displays should stretch
  // with the display"): view = min(height / refHeightPx, width / refWidthPx) clamped to min..max, like the glass HUD
  // (proportional to the view height; the width only decides views narrower than 4:3). DOM shapes = view x hudScale
  // (never below HUD_SCALE.minShapeScale), DOM text = view x hudScale (never below HUD_SCALE.minTextScale), real CSS px.
  view: { refHeightPx: 720, refWidthPx: 960, min: 0.5, max: 2 },
  // [C46] DOM panel sizes the fit computes with (design CSS px at scale 1; arenaStyles.js builds its CSS from the same
  // numbers, so the model and the page agree). tl = stats panel (top left; mirrored: top right), compact = its two-column
  // form for short views; centre = torso / legs panel (level full); def = the Defense panel (under the torso panel, at
  // light / clear in its place, or beside it at the top edge, away from the stats panel, when the crosshair group is too
  // close: short views); cross = reach of the crosshair group around the centre. [C46 QA] Inside the group shapes go by
  // s and the text boxes (.smc-arm, .smc-lock-label: scale --smc-hud-tc) by t, so the reach is inset x s + size x t:
  // sideways at full the arm status boxes (crossArmInsetPx x s + crossArmWidthPx x t), at light / clear the hit direction
  // arcs (crossReachGlassPx x s; the lock label's max-width is that width too); up / down the largest of the arcs
  // (crossReachYPx x s), the arm boxes below (crossArmTopPx x s + crossArmHeightPx x t) and the lock label above
  // (lockLabelAbovePx x s + lockLabelHeightPx x t).
  fit: {
    edgePx: 10,                 // panels this far from the view edges (CSS keeps the safe-area insets: Hud measures
                                // them and the fit uses max(edgePx, inset))
    gapPx: 6,                   // real px kept between a DOM panel and anything it must not touch
    tl: { widthPx: 156, padX: 10, padY: 6, border: 1, rowPx: 18, barPx: 15,
      compactWidthPx: 272, compactPadY: 4, compactBarPx: 10, compactColGap: 12, compactCellGap: 6 },
    tcWidthPx: 220, tcHeightPx: 46,
    defTopPx: 56, defWidthPx: 220, defHeightPx: 124,   // Defense panel: under the torso panel, height with the boss bar
    crossArmInsetPx: 22, crossArmWidthPx: 92, crossArmTopPx: 26, crossArmHeightPx: 36,   // .smc-arm (3 rows)
    crossReachGlassPx: 72, crossReachYPx: 72,   // .smc-hitdir radius
    lockLabelHeightPx: 16,      // .smc-lock-label line (12 px text); its offset above the crosshair = lockLabelAbovePx
    scaleStep: 0.05,            // the stats / Defense panels shrink in these steps (down to the text floor) when nothing else fits
    hintMaxShare: 0.36,         // the "click to take control" hint wraps at this share of the view width
  },
};

// ------------------------------------------------------------------------------------------------ Defense (block C25)
// Look, HUD and sounds of the Defense mode. Sizes of monsters / building / portals always come from the data
// (data/defense.json, data/arenas/defense.json); these are only the drawing rules. Shapes of the monster families:
// src/view/assets/monsterShapes.js (the one place a model replaces later). Graphics tiers: DEFENSE_GRAPHICS (graphics.js).

/** Monsters (MonstersView): colours by role, tiers, animation timing, warnings, blob shadows */
export const DEFENSE_VIEW = {
  darkShare: 0.5,            // 'dark' parts = the type colour x this
  flashColor: 0xffffff,      // hit flash (lit parts lerp to it)
  flashSeconds: 0.09,
  flashShare: 0.75,
  warnColor: 0xfff07a,       // wind-up: claws / glow parts lerp to this (pulsing) - "a strike is coming"
  warnPulseHz: 7,
  warnPulseMin: 0.55,        // pulse floor of the wind-up glow (share of the full warn colour)
  glowIdle: 0.8,             // glow parts at rest: the tier glow colour x this
  clawIdle: 0.85,            // claws at rest: the bone colour x this (unlit parts look flat, keep them a bit darker)
  growShare: 0.6,            // parts flagged 'g' (mouth / orb) grow by this share at the end of a wind-up
  dieDarkColor: 0x1a1412,    // a dying monster darkens towards this ...
  dieDarkShare: 0.75,        // ... up to this share
  collapseDeg: 75,           // it falls forward by this angle ...
  sinkShare: 0.3,            // ... sinks this share of its height into the ground ...
  shrinkFrom: 0.65,          // ... and shrinks away over the last part of 'dying' (from this share of it)
  spawnSeconds: 0.7,         // a new monster grows out of the portal in this time ...
  spawnScaleFrom: 0.2,       // ... from this share of its size
  widthMin: 0.8,             // horizontal stretch of a shape to the type's radius is clamped to this range (no shear)
  widthMax: 1.25,
  speedRefShare: 1,          // limbs swing fully at the type's own speed x this
  // [C111] Monster Hunter leap pose (family anim.leap): reached over this first share of the flight, held, and left
  // over this last share (the legs open again for the landing)
  leapInShare: 0.25,
  leapOutShare: 0.2,
  jumpMeters: 5,             // the drawn position moving more than this between two frames = a jump (network snap,
                             // reused slot), not walking: the walk speed ignores that frame
  frustumMargin: 1.2,        // per monster frustum test: bounding sphere radius = height x this
  // tiers (data/defense.json tiers.list[].view): size, tint over the type colour, glow / bone colours, growth level
  // (shape parts with `t` <= growth are drawn: spikes, horns, pustules). [C61] size is repeated in data/defense.json
  // tiers.list[].size (the simulation scales the weak spots by it) - change both (dev/weakspot-test.html checks it)
  tiers: {
    t1: { size: 1, tint: 0xffffff, tintShare: 0, glow: 0xff8a3a, bone: 0xd8ccb0, growth: 0 },
    t2: { size: 1.04, tint: 0x8a3020, tintShare: 0.25, glow: 0xff4a22, bone: 0xc4b08c, growth: 1 },
    t3: { size: 1.08, tint: 0x40285a, tintShare: 0.3, glow: 0xd04cff, bone: 0x8c7a68, growth: 2 },
    t4: { size: 1.12, tint: 0x181818, tintShare: 0.45, glow: 0x3ee6ff, bone: 0x463a30, growth: 3 },
    t5: { size: 1.18, tint: 0x5a0808, tintShare: 0.5, glow: 0xfff060, bone: 0x241414, growth: 4 },
    // [C104] boss-only tiers (data tiers.list[].bossOnly, boss.repeatTiers): the bosses of the repeats from wave 40 on
    // (user wish 2026-12-11: other eyes / skin so it is clear it is a stronger version); size = t5 (gates, C31 view)
    // t6 tintShare 0.78 (user 2026-12-13 "i jiná kůže": at 0.5 the red Warden kept its red-brown skin, only eyes changed)
    t6: { size: 1.18, tint: 0x12503e, tintShare: 0.78, glow: 0x4dff7a, bone: 0x1c2a24, growth: 4 },
    t7: { size: 1.18, tint: 0xc8c8d8, tintShare: 0.45, glow: 0xff2a70, bone: 0x101018, growth: 4 },
  },
  tierFallback: 't1',
  // [C119] models with fixed part colours (build_monster.py 'paint'): the tier colour (tiers.*.tint) only on the tint
  // mask of the model (max 1/2 of its surface: skin of the back, cape, sac, red armour), mixed in by this share; t1 = the
  // colours of the reference image. Higher than tintShare (which still colours the whole skin of the models without
  // paint - Monster Hunter - and of the procedural shapes), so the tiers stay apart although half the model is fixed.
  maskShare: { t1: 0, t2: 0.6, t3: 0.65, t4: 0.7, t5: 0.75, t6: 0.85, t7: 0.75 },
  // [C119] gait 'animal' (monsterShapes.js anim.animal): footfall order as the share of the cycle when each paw lands,
  // per gait [walk (4-beat lateral sequence LH LF RH RF), trot (diagonal pairs), gallop (rotary: hind pair, fore pair)]
  animalGait: {
    offsets: { legBL: [0, 0, 0], legL: [0.25, 0.5, 0.55], legBR: [0.5, 0.5, 0.1], legR: [0.75, 1, 0.65] },
    gaitBlend: 0.1,          // walk share over which walk -> trot -> gallop blend (+- around anim.animal.gaitAt)
    fadeWalk: 0.15,          // below this walk share the steps shrink to the rest pose (a standing animal)
    strideMin: 0.6,          // stride at a crawl = anim.animal.stride x this (rises to 1 at full speed)
    reach: 0.995,            // IK: the leg reaches at most this share of its length (no snapping straight)
    heelLiftDeg: -75,        // a paw behind the hip lifts its heel up to this to keep the leg within reach
    heelSteps: 8,            // ... found by this many bisection steps
  },
  // [C119] bipeds with anim.human.matchStride: the step never shorter than this share of the full-speed step
  humanStepMin: 0.25,
  // [C61] debug balls of the weak spots (MonstersView.showWeakSpots): drawn through the bodies, on top
  weakSpotDebug: { color: 0xff3060, opacity: 0.35, segments: 16, renderOrder: 10 },
  // ground warning of area strikes (boss): a sector of the reach that fills during the wind-up + its outline
  warn: { color: 0xff3a20, fillOpacity: 0.32, edgeOpacity: 0.85, edgeWidth: 0.6, lift: 0.06, segments: 40,
    pulseHz: 5, max: 6 },
  // blob shadow under every monster (graphics option DEFENSE_GRAPHICS.*.blobShadows)
  blob: { color: 0x000000, opacity: 0.32, share: 1.25, lift: 0.04, segments: 14 },
  // particles (EffectsView.splat / burst) of hits and deaths; the death burst: count x the type's view.scale (size
  // relative to the thrall), particle size / throw x the type's height / fxRefHeight
  fxRefHeight: 4.5,          // C31: monster height the EffectsView ichor sizes were tuned on (the C24 thrall)
  hitIchor: 3,
  beamIchorShare: 0.25,      // laser beam hits (every tick) splash only this share of the time
  fireIchor: 4,              // glow splash at the mouth / hands of a spitter / caster when it fires
  deathIchor: 18,
  deathSparks: 8,
  bossDeathIchor: 90,
  bossDeathSparks: 48,
  ichorDarkShare: 0.6,       // ichor colour = the type colour x this
  slamShakeReachShare: 2,    // an area strike (boss) shakes the cockpit within its reach x this
  slamDust: 6,               // smoke puffs of an area strike hitting the ground ...
  slamDustSize: 1.4,         // ... and their size multiplier
  blockedShakeShare: 0.5,    // a strike blocked by the own shield jolts the cockpit less (x ARENA_VIEW.shakeSeconds)
  geometry: { coneSegments: 6, cylSegments: 7 },   // ball detail: DEFENSE_GRAPHICS (graphics tier, read once)
  // [C80] GLB models of the families with `model` (monsterShapes.js, src/view/assets/MonsterModels.js): folder from
  // the project root; LOD0 within GRAPHICS.defense.*.lodDistance, the last LOD beyond it
  // [C119] smoothJoints: models with two-bone weights (_MONB) blend them per effect density (graphics setting
  // effectDensity, GRAPHICS.defense tiers); false = rigid pieces as before C119 (one bone per vertex, cheaper)
  models: {
    dir: 'models/monsters/', smoothJoints: { full: true, reduced: true, minimal: false },
    // [C132] textured models (models/monsters/<id>.json "textures", MonsterModels.js; docs/notes/c132-code.md): per effect
    // density the texture size (px; the largest the model has up to it) and the normal map (read when a view loads the
    // model: a graphics change applies to the next round / view). aoDirect = share of the baked AO (glow.g) that also
    // darkens the sun light (the sky light takes all of it); normalScale = strength of the normal map (x, y); glow
    // (glow.r) at rest x glowIdle (as the painted glow parts), + glowPulse x the wind-up warn (pulsing) on top
    textures: {
      full: { size: 2048, normal: true }, reduced: { size: 1024, normal: true }, minimal: { size: 512, normal: false },
      anisotropy: 4, aoDirect: 0.5, normalScale: 1, glowPulse: 0.8,
    },
  },
  // [C132] the hit flash of a monster starts at most this often (s): laser beams hit every tick and rapid fire / four
  // mechs every few ticks - a flash each time kept the monster lerped to flashColor (white) for good ("it loses its
  // colour as you shoot it", PLAN 2026-12-15). Each flash also fades out over flashSeconds instead of a hard flashShare.
  flashGapSeconds: 0.3,
  // [C132] death of the Monster Hunter giants whose family has anim.death (+ anim.deathFall { roll, pitch, sink };
  // monsterShapes.js, contract of docs/blocks/C132.md) over ARENA_DEFENSE.hunter.dyingSeconds. Times are shares of it.
  // Families without anim.death (Defense, the other giants) die as before (collapseDeg / sinkShare / shrinkFrom).
  death: {
    poseIn: 0.3,             // the death pose blends in over the first share (the legs give way) ...
    fall: [0.06, 0.4],       // ... the body rolls / pitches by deathFall from .. to (accelerating: it falls) ...
    bounceShare: 0.08,       // ... and bounces back after hitting the ground over this share ...
    bounce: 0.1,             // ... by this share of the fall angle
    pivotShare: 0.4,         // it tips over the edge of its body: pivot this share of its radius out to the falling side
    twitch: [0.38, 0.78],    // last twitches of legs / arms / jaw / tail between these shares ...
    twitchDeg: 10,           // ... up to this angle (jerky, fading out) ...
    twitchHz: 4.5,           // ... this fast
    sink: [0.5, 0.86],       // it sinks by deathFall.sink of its height between these shares ...
    goneFrom: 0.86,          // ... then goes under (the ground / the water) out of sight by the end ...
    goneShare: 1.1,          // ... to this share of its height
    darkShare: 0.45,         // darkens towards dieDarkColor by this share (smooth over the whole death)
    landDust: 14,            // smoke puffs when it hits the ground (land; x the effect density) ...
    landDustSize: 2.4,       // ... their size x the monster's fx size
    landSplash: 26,          // splash particles when it hits the water (shallows / sea; x the effect density)
    bubblesPerSec: 12,       // bubbles while it sinks in the water (x the effect density)
    pool: 1.15,              // a pool of its fluid under it: radius = its radius x this ...
    poolGrowShare: 0.6,      // ... growing over this share of dying ...
    poolHoldSeconds: 6,      // ... staying this long after it is gone, then fading out (EffectsView fluid pools)
    lift: 0.05,              // m: the pool over the ground (over the water: MAP_WATER.level + this)
  },
  // [C132] fluid of a hit (data/hunter.json monsters.<id>.view.fluid { color, kind blood | lava | glowInk | ichor, glow };
  // EffectsView.fluidHit). Without view.fluid the type splashes its ichorColor as before. Drops x the effect density.
  fluid: {
    hitDrops: 6,             // drops per hit ...
    weakDrops: 16,           // ... per hit of a weak spot ...
    weakSize: 1.5,           // ... bigger by this
    deathDrops: 60,          // a burst when it dies
    sizeShare: 0.35,         // drop size x the monster's fx size (DEFENSE_FX.fluid sizes are for a 4.5 m monster)
    lavaSparks: 2,           // lava: sparks per hit (the arena's yellow spark boxes: few, QA C132 V1) ...
    lavaSmoke: 1,            // ... and smoke puffs
    glowFrom: 0.3,           // glow >= this: an additive halo round the coloured drop (DEFENSE_FX.fluid haloShare)
  },
};

/** Portals and the building (DefenseSceneView) */
export const DEFENSE_SCENE = {
  portal: {
    heightShare: 1.05,       // ring centre = portal radius x this above the ground
    tube: 0.12,              // ring thickness (share of the portal radius)
    ringSegments: 40, tubeSegments: 8, discSegments: 40,
    colorA: 0x7a2cff,        // swirl colours (emissive shader)
    colorB: 0xff3a8a,
    swirlSpeed: 0.9,         // turns per second of the swirl at rest ...
    activeSpeed: 2.6,        // ... added at full activity (a monster just came out)
    activityDecayPerSec: 1.6,
    discOpacity: 0.75,
    groundShare: 1.5,        // dark scorch disc under the portal (x radius)
    groundColor: 0x241c2a,
    spawnParticles: 10,      // coloured burst at the portal when a monster comes out
    // portals open one by one (C24 state, src/view/portalState.js): closed = dark ring, no swirl
    closedColor: 0x2a2530,   // ring of a closed portal
    openSeconds: 1.4,        // the swirl grows out of the centre this long after the portal opened
    openParticles: 46,       // coloured burst when a portal opens ...
    openParticleSize: 1.8,   // ... (particle size x this)
    openSparks: 30,
  },
  core: {
    // building parts in shares of the data footprint (w, d) and height (h): [cx, cy, cz, sx, sy, sz] (centre, size)
    parts: [
      [0, 0.03, 0, 1, 0.06, 1],               // plinth
      [0, 0.33, 0, 0.84, 0.55, 0.84],         // main block
      [0, 0.68, 0, 0.6, 0.16, 0.6],           // upper block
      [0, 0.83, 0, 0.18, 0.18, 0.18],         // tower
      [-0.42, 0.35, -0.42, 0.14, 0.7, 0.14],  // corner pillars
      [0.42, 0.35, -0.42, 0.14, 0.7, 0.14],
      [-0.42, 0.35, 0.42, 0.14, 0.7, 0.14],
      [0.42, 0.35, 0.42, 0.14, 0.7, 0.14],
    ],
    glow: [
      [0, 0.42, -0.425, 0.6, 0.05, 0.02],     // window bands on the four faces
      [0, 0.42, 0.425, 0.6, 0.05, 0.02],
      [-0.425, 0.42, 0, 0.02, 0.05, 0.6],
      [0.425, 0.42, 0, 0.02, 0.05, 0.6],
      [0, 0.97, 0, 0.06, 0.06, 0.06],         // beacon
    ],
    color: 0x8e979e, darkColor: 0x5c6369,
    partColors: [1, 0, 0, 1, 1, 1, 1, 1],     // per part: 0 = color, 1 = darkColor
    glowColor: 0x6ee6ff, glowWarnColor: 0xffa040, glowDangerColor: 0xff3a2a,
    warnBelow: 0.6, dangerBelow: 0.3,         // HP share thresholds of the glow colour, smoke, sparks
    scorchColor: 0x2a2624, scorchShare: 0.6,  // the building darkens towards this with lost HP
    flashColor: 0xffd0a0, flashSeconds: 0.08, flashShare: 0.35,
    smokeFromShare: 0.7,     // smoke from this HP share down (rate DEFENSE_GRAPHICS.smokePerSec x damage)
    sparkEverySeconds: 0.6,  // below dangerBelow: a spark burst this often
    sparks: 6,
    flickerHz: 9,            // glow flicker below dangerBelow
    // destroyed: explosion, then the parts sink and tilt
    explosionSparks: 120, explosionFire: 70, explosionSmoke: 24, fireColor: 0xff7a2a,
    collapseSeconds: 2.4, collapseSinkShare: 0.55, collapseTiltDeg: 9,
    ruinColor: 0x24221f,
  },
  // solo, waiting for the respawn: a slow orbit around the building instead of the own wreck
  overview: { distance: 46, height: 30, lookShare: 0.4, orbitDegPerSec: 9, afterDeathSeconds: 1.6 },
  // [C60] edge of the service zone (world.defense.service.radius around the building's footprint, data/defense.json):
  // one flat band on the ground (rounded rectangle, one draw call, unlit, no depth write). cornerSegments x the effect
  // density (at least cornerSegmentsMin) per rounded corner. Colour / opacity: idle, own mech inside, own mech servicing
  // (pulses at pulseHz between opacity and pulseOpacity); shown only while the own mech needs repair (needsRepair) or
  // services (user 2026-12-10), hidden once the building has fallen.
  service: {
    band: 1.2, y: 0.06, cornerSegments: 10, cornerSegmentsMin: 3,
    color: 0x5ec8ff, opacity: 0.22,
    insideColor: 0x8ef0ff, insideOpacity: 0.5,
    servicingColor: 0xffd27a, servicingOpacity: 0.55, pulseOpacity: 0.85, pulseHz: 1.4,
    followPerSec: 6,         // colour / opacity change speed (share per second)
  },
};

/**
 * [C76] Look of the Defense building mode (block C76): structures (StructuresView), crystals (CrystalsView), the
 * placement hologram (BuildPreview) and the build control's timing (BuildControl). Sizes of the structures always come
 * from the data (data/defense.json build.structures: w, d, h, muzzleHeight); here only how they are drawn.
 */
export const DEFENSE_BUILD_VIEW = {
  // RTS models (copied by tools/sync-from-rts.ps1 into models/rts/defense/, coordinator) per structure KIND + beam:
  // wall / gun turret / laser turret. Same model for every faction; team paint of the defenders (vertex mask _TEAM).
  // A missing file (before the sync) or a failed load = the placeholder blocks below (built from the data box).
  models: {
    dir: 'models/rts/defense/',
    wall: 'WallSegmentEarth.glb',
    turretGun: 'TurretAntiLandMars.glb',
    turretLaser: 'TurretWallLaserMercury.glb',
  },
  // which nodes of an RTS building GLB are drawn: LOD0 (or the level below, see lodByDensity), not the scaffold, the
  // muzzle flashes, the effect / icon empties (no meshes anyway). The turret head = the descendants of turretNode.
  modelSkip: /^(scaffold|glow_flash|icon_view|fx_)/,
  lodPattern: /_LOD(\d)$/,
  turretNode: 'turret',
  stagePattern: /^stage_(\d+)$/,
  lodByDensity: { full: 0, reduced: 1, low: 2 },   // effect density -> wanted LOD (the nearest coarser one that exists)
  teamPaint: 0x3a78c8,     // fallback team paint of the defenders (MECH_VIEW.modelTeamColors[team] wins)
  turretForwardYaw: 0,     // model yaw of the turret head's barrel (0 = -Z as the simulation's yaw 0)
  // placeholder blocks (no model): shares of the data box (w, h, d); turrets = base + head + barrel (the head turns)
  placeholder: {
    color: 0x8c949b, glowColor: 0x6ee6ff, laserGlowColor: 0xff5a8c,
    turretBaseH: 0.55,       // base height share
    headW: 0.62, headH: 0.32, // head box (w share, h share) on the base
    barrelW: 0.12, barrelL: 0.62, laserBarrelL: 0.8,   // barrel (w share of the footprint; length share of d, forward)
    wallStripH: 0.06,        // glow strip along the wall top (h share)
  },
  // under construction: the stages of the model appear with the progress (stage k of N from (k-1)/N; a placeholder
  // rises out of the ground) + a translucent box of the full footprint in the hologram colour
  ghostColor: 0x5ec8ff, ghostOpacity: 0.18,
  riseMinShare: 0.15,      // placeholder: visible height share at progress 0
  // damage: darker with lost HP, a short flash on a hit, smoke below smokeBelow (GRAPHICS.defense tier smokePerSec x this)
  scorchColor: 0x2a2624, scorchShare: 0.55, flashColor: 0xffd0a0, flashSeconds: 0.08, flashShare: 0.4,
  smokeBelow: 0.5, smokeRate: 0.6, hitSparks: 3,
  destroySparks: 40, destroyFire: 24, destroySmoke: 6, fireColor: 0xff7a2a,
  destroySparkShare: 0.5,  // sparks / fire at this share of the structure's height, smoke at destroySmokeShare
  destroySmokeShare: 0.6, destroyFireSize: 1.6, destroySmokeSize: 1.2,
  fallbackHeight: 2,       // m: height of an effect whose structure type is unknown (event of a removed type)
  dustY: 1, dustCount: 2, dustSize: 0.8,   // demolished: a little dust (height m, puffs, puff size)
  doneSparks: 10,          // finished: a burst of sparks
  turretFollowPerSec: 14,  // shown head yaw follows the simulation's (smoothing between ticks)
  // gun turret: tracer from the muzzle to the hit (one batch), muzzle flash (one batch), sparks at the hit
  tracerColor: 0xffe08a, tracerWidth: 0.12, tracerSeconds: 0.06, tracerMax: 32,
  flashSize: 0.9, flashSeconds: 0.05, hitSparks2: 2,
  // laser turret: one box per beam (one batch), sparks where it touches
  beamColor: 0xff4a7a, beamWidth: 0.22, beamSparksPerSec: 10,
  // crystals: a glowing octahedron (one batch) hovering and turning, a faint light pillar (one batch, effect density
  // >= pillarMinScale) so they show from far; blink in the last blinkSeconds of life; a pop on drop / pick-up
  crystal: {
    color: 0x6cf0ff, size: 0.9, hoverY: 1.6, bob: 0.25, bobHz: 0.7, spinDegPerSec: 90, pulseHz: 1.6, pulse: 0.15,
    popSeconds: 0.35, blinkSeconds: 4, blinkHz: 5,
    phaseStep: 0.618,      // phase share per crystal id (golden ratio: neighbours never bob in step)
    glowBase: 0.85, glowPulse: 0.3,   // brightness = glowBase + glowPulse x sin(pulse)
    pillarColor: 0x6cf0ff, pillarOpacity: 0.22, pillarHeight: 22, pillarWidth: 0.35, pillarMinScale: 0.5,
    pickParticles: 14, expireParticles: 6,
  },
  // hologram (BuildPreview): green = can place, red = cannot; a ring on the ground at placeMax round the own mech
  hologram: {
    okColor: 0x46ff8c, badColor: 0xff4a3a, opacity: 0.35, edgeOpacity: 0.9, lift: 0.04,
    rangeColor: 0x5ec8ff, rangeOpacity: 0.28, rangeBand: 0.35, rangeSegments: 64, rangeY: 0.05,
    step: 0.5,             // m: the wanted centre is rounded to this (the cut-off check runs only when it changes)
    rangeMargin: 0.25,     // m inside placeMin..placeMax (rounding never leaves the range)
    arrowLength: 1.2,      // turret: a short arrow showing the front (rotation)
    arrowLift: 0.3,        // m: the arrow above the hologram's floor
    targetGrow: 0.2,       // m: the aimed structure's outline is this much bigger than its box (no z-fighting)
  },
  // context target: the structure the cockpit looks at within this ray length (m, from the eye)
  aimRayLength: 40,
  // BuildControl: a build op stays in the command until the simulation answered (WORK_START / BUILD_DENIED /
  // STRUCTURE_REMOVED / WORK_END of the own mech) but at least NET_SESSION.cmdRedundancy ticks and at most holdMaxSeconds;
  // then one tick 0 before the next op (C74: the op acts on its edge). demolishHoldSeconds = hold the demolish button.
  control: { holdMaxSeconds: 1.5, demolishHoldSeconds: 0.5, denySeconds: 1.8 },
};

/** Particles of the Defense mode (EffectsView: monster projectiles, ichor, smoke) */
export const DEFENSE_FX = {
  acidColor: 0x9cff3a, plasmaColor: 0x8a6cff,
  acidLength: 1.6, acidWidth: 0.7,
  plasmaLength: 2.4, plasmaWidth: 0.6,
  ichorMax: 240,             // coloured particle pool at effect density 1
  ichorMin: 24,
  ichorSize: 0.5, ichorSpeed: 9, ichorUp: 7, ichorGravity: 20, ichorSeconds: 0.9,
  smokeMax: 64, smokeMin: 8,
  smokeColor: 0x4a4a4a,
  smokeSize: 2.2, smokeGrow: 2.5, smokeRise: 3.5, smokeDrift: 1.2, smokeSeconds: 3.2,
  // smoke puffs are soft camera-facing discs (one batch, alpha blended, no depth write)
  smokeOpacity: 0.55,        // peak opacity of a puff
  smokeFadeIn: 0.12,         // share of the puff's life it fades in over ...
  smokeFadeOut: 0.45,        // ... and fades out over at the end
  smokeSoftEdge: 0.15,       // radius share (0..1) where the soft edge starts (1 = hard disc)
  smokeLumps: 0.25,          // 0..1: lumpy, uneven density inside a puff (each puff its own pattern)
  smokeQuadScale: 1.8,       // quad side = puff size x this (the soft edge leaves the visible puff smaller than the quad)
  // [C132] fluid of the Monster Hunter giants (EffectsView.fluidHit / fluidBubbles / fluidPool; DEFENSE_VIEW.fluid):
  // drops = one pool drawn in two batches (plain / additive glow), stretched along their speed, falling with gravity;
  // pools = flat soft discs on the ground / water (one batch). Counts x the effect density (at least the minimum).
  fluid: {
    dropMax: 320, dropMin: 32,
    dropSize: 0.55, dropSpeed: 10, dropUp: 8, dropGravity: 22, dropSeconds: 1.1,
    dropStretch: 0.06,         // a drop is this much longer per m/s of speed
    spreadShare: 0.6,          // sideways spread of a spray x dropSpeed (the rest goes out from the hit point)
    // [C132 QA V1] glowing fluid = a coloured core (normal blend) + an additive halo; no colour clips to white over the
    // bright Venus scene (was colour x 2.4 additive: scythe drops 0.87 / 0.14 / 1.96, lava yellow-white)
    dropDetail: 1,             // icosahedron detail of a drop (round, not a block)
    coreGain: 0.3,             // core colour x (1 + glow x this) ...
    coreMax: 0.95,             // ... its brightest channel at most this (the hue stays)
    haloScale: 1.9,            // the halo is this much bigger than the core ...
    haloShare: 0.35,           // ... its colour = core x glow x this (added to the scene)
    bubbleSize: 0.35, bubbleUp: 2.5, bubbleGravity: 2, bubbleSeconds: 0.7, bubbleColor: 0xdfe8c0,
    poolMax: 6,                // pools at once (the oldest gives way)
    poolMin: 2,
    poolSegments: 32,
    poolOpacity: 0.85,
    poolFadeSeconds: 2.5,      // a pool fades out over this at its end
    poolLumps: 0.18,           // 0..1: uneven edge
    poolGlowGain: 0.8,         // glowing fluid: the pool colour x (1 + glow x this)
  },
};

/** Defense HUD (HudDefense) and radar */
export const DEFENSE_HUD = {
  bannerSeconds: 2.6,        // "Wave 5" / "BOSS" banner
  portalHoldSeconds: 1.2,    // "a new portal has opened" joins a banner that comes this soon after it as its second line
  coreWarnSeconds: 2.5,      // "the building is under attack" stays this long after the last hit ...
  coreWarnRepeatSeconds: 6,  // ... and comes back at most this often
  blockedSeconds: 0.7,       // "Blocked" under the crosshair (and the blue arc); the building bar flashes as long
  coreLowPercent: 30,        // the building bar turns red below this share
  lockMarkerShare: 1.1,      // lock bracket over a monster = its projected height x this
  radarMonster: '#ffb04a', radarBoss: '#ff3a3a', radarCore: '#9fe8ff', radarPortal: '#b07aff',
  radarMonsterDot: 0.6,      // monster dot = the mech dot radius x this (boss x radarBossDot)
  radarBossDot: 1.6,
  radarCoreSize: 1.6,        // building square half-size = the dot radius x this
  radarPortalSize: 1.4,
  // [C60] service at the building (HudDefense): prompt in the zone, the SERVICE box with its progress, "arm broken" line.
  // Tops = share of the HUD root height (below the crosshair, above the thumbs' area on a phone).
  service: {
    promptTop: 0.62, boxTop: 0.58, armBrokenTop: 0.7,
    fontPx: 16, hintFontPx: 13, radiusPx: 8, padding: '4px 14px', boxWidthPx: 180,
    background: 'rgba(0, 0, 0, 0.4)', textColor: 'rgba(230, 236, 240, 0.92)', textShadow: '0 1px 2px #000',
    titleColor: '#ffd27a', titleSpacing: '0.15em', barColor: '#ffd27a', hintOpacity: 0.75,
    armBrokenColor: '#ff9a5a',
  },
  // [C76] building (HudDefense): points (panel row + "+N" popups), the build bar (types, cost, limit, greyed with the
  // reason), the work box (build / repair progress), deny line, context prompt. Tops = share of the HUD root height.
  // QA C76: tops are only the start values - HudDefense.fitBuild places the bar / work box / prompt under the crosshair
  // group (scaled to the band above the arm readouts, never below minScale) and the deny line above it, by the HUD fit
  build: {
    barTop: 0.58, workTop: 0.58, denyTop: 0.4, promptTop: 0.58,
    minScale: 0.6,         // the slot boxes never shrink below this (readability before a perfect fit on tiny views)
    compactItemWidthPx: 84,   // a type's width in the compact bar (itemWidthPx otherwise)
    tapeClearUnits: 24,    // glass units kept clear under the tape's fit box for the refusal line (its legs marker)
    popTop: 0.3, popRisePx: 36, popSeconds: 1.1, popsMax: 4,
    popFadeRate: 2,        // "+N" opacity = min(1, popFadeRate x time left share): full for the first half, then fades
    popOpacitySteps: 20,   // opacity written in these steps (no string every frame)
    lineSeconds: 1.8,      // s a refusal / end-of-work line stays (= DEFENSE_BUILD_VIEW.control.denySeconds)
    fontPx: 14, smallFontPx: 12, radiusPx: 6, padding: '3px 10px', itemWidthPx: 118, gapPx: 6, workWidthPx: 180,
    background: 'rgba(0, 0, 0, 0.42)', textColor: 'rgba(230, 236, 240, 0.92)', textShadow: '0 1px 2px #000',
    selectedBorder: '2px solid #46ff8c', idleBorder: '2px solid rgba(255, 255, 255, 0.15)', disabledOpacity: 0.45,
    pointsColor: '#6cf0ff', popColor: '#9ff6ff', denyColor: '#ff7a5a', barColor: '#46ff8c', repairColor: '#ffd27a',
    holdColor: '#ff9a5a',
  },
  // [C79] first countdown (wave 0): big "First wave in 0:38", the 'ready' prompt (a button: touch taps it), how many are
  // ready, the build hint. Tops = share of the HUD root height; the block hides once wave 1 starts.
  first: {
    top: 0.2,              // share of the HUD height until the first HUD fit (then HudDefense.placeTop: under the tape)
    fullMinScale: 0.7,     // [C79 QA re-check 1/2] the full block (big time) wherever it fits at this scale or more ...
    minScale: 0.6,         // ... else compact (only the 'ready' row) at this or more; fits nowhere = hidden
    fontPx: 30, subFontPx: 15, gapPx: 4, radiusPx: 8, padding: '4px 16px',
    background: 'rgba(0, 0, 0, 0.38)', textColor: 'rgba(236, 242, 246, 0.95)', textShadow: '0 1px 3px #000',
    readyColor: '#46ff8c', readyBorder: '2px solid rgba(70, 255, 140, 0.7)', waitColor: '#ffd27a', buildColor: '#6cf0ff',
    secondsPerMinute: 60,
  },
};

/** Defense sounds (ArenaAudio): sound definitions in the format of data/sounds.json "sounds" (used when the file has no
 *  sound of that id - the coordinator may move them there) and the event -> sound table */
export const DEFENSE_AUDIO = {
  sounds: {
    'monster.portal':  { synth: { kind: 'noise', dur: 0.9, from: 300, to: 1800, amp: 0.8 }, gain: 0.5, minIntervalMs: 250, maxVoices: 2, priority: 4, range: 220 },
    'monster.step':    { files: ['impactGround_0.ogg', 'impactGround_1.ogg', 'impactGround_2.ogg', 'impactGround_3.ogg'], gain: 0.35, rate: 0.7, pitchVar: 0.1, minIntervalMs: 60, maxVoices: 3, priority: 1, range: 90 },
    'monster.stepHeavy': { files: ['mechStep.mp3'], gain: 0.7, rate: 0.6, pitchVar: 0.06, minIntervalMs: 120, maxVoices: 2, priority: 3, range: 200 },
    'monster.windup':  { synth: { kind: 'growl', dur: 0.7, from: 150, to: 95, amp: 0.9, rough: 0.6 }, gain: 0.55, pitchVar: 0.12, minIntervalMs: 120, maxVoices: 3, priority: 7, range: 70 },
    'monster.strike':  { files: ['meleeCrush_0.ogg', 'meleeCrush_1.ogg', 'meleeCrush_2.ogg'], gain: 0.8, rate: 0.8, pitchVar: 0.08, minIntervalMs: 80, maxVoices: 3, priority: 7, range: 150 },
    'monster.blocked': { files: ['impactEnergy_0.ogg', 'impactEnergy_1.ogg'], gain: 0.95, rate: 1.25, pitchVar: 0.04, minIntervalMs: 60, maxVoices: 2, priority: 9, range: 120 },
    'monster.hit':     { files: ['impactGround_0.ogg', 'impactGround_2.ogg'], gain: 0.5, rate: 1.3, pitchVar: 0.12, minIntervalMs: 50, maxVoices: 3, priority: 3, range: 160 },
    'monster.death':   { synth: { kind: 'growl', dur: 0.8, from: 210, to: 60, amp: 0.9, rough: 0.8 }, gain: 0.6, pitchVar: 0.15, minIntervalMs: 60, maxVoices: 3, priority: 5, range: 180 },
    'monster.spit':    { synth: { kind: 'noise', dur: 0.35, from: 2400, to: 500, amp: 0.9 }, gain: 0.6, pitchVar: 0.1, minIntervalMs: 120, maxVoices: 2, priority: 5, range: 200 },
    'monster.plasma':  { files: ['shotLaser_1.ogg', 'shotLaser_3.ogg'], gain: 0.6, rate: 0.6, pitchVar: 0.05, minIntervalMs: 150, maxVoices: 2, priority: 5, range: 260 },
    'boss.roar':       { synth: { kind: 'growl', dur: 2.2, from: 90, to: 48, amp: 1, rough: 0.9 }, gain: 0.95, minIntervalMs: 1500, maxVoices: 1, priority: 10, range: 600 },
    'boss.windup':     { synth: { kind: 'growl', dur: 1.4, from: 70, to: 110, amp: 1, rough: 0.7 }, gain: 0.9, minIntervalMs: 400, maxVoices: 1, priority: 9, range: 260 },
    'boss.slam':       { files: ['explosionLarge.mp3'], gain: 0.9, rate: 0.75, minIntervalMs: 300, maxVoices: 1, priority: 9, range: 400 },
    'wave.start':      { synth: { kind: 'horn', dur: 1.4, freqs: [110, 165], amp: 0.9 }, gain: 0.6, minIntervalMs: 1000, maxVoices: 1, priority: 9, own: true },
    'wave.cleared':    { files: ['earconSignal_0.ogg'], gain: 0.6, rate: 0.85, minIntervalMs: 1000, maxVoices: 1, priority: 8, own: true },
    'core.hit':        { files: ['impactMetal_1.ogg', 'impactMetal_3.ogg'], gain: 0.75, rate: 0.6, pitchVar: 0.06, minIntervalMs: 200, maxVoices: 2, priority: 6, range: 300 },
    'core.alarm':      { synth: { kind: 'beeps', period: 0.9, beeps: [{ freq: 620, dur: 0.18 }, { freq: 470, dur: 0.18, at: 0.3 }] }, gain: 0.45, minIntervalMs: 4000, maxVoices: 1, priority: 9, own: true },
    'core.destroyed':  { files: ['explosionLarge.mp3'], gain: 1, rate: 0.7, minIntervalMs: 1000, maxVoices: 1, priority: 10, range: 900 },
    'portal.open':     { synth: { kind: 'growl', dur: 2.2, from: 48, to: 150, amp: 1, rough: 0.5 }, gain: 0.8, minIntervalMs: 1500, maxVoices: 1, priority: 9, own: true },
    'mech.respawn':    { synth: { kind: 'sweep', dur: 0.9, from: 180, to: 520, amp: 0.9, harmonic: 0.3 }, gain: 0.5, minIntervalMs: 500, maxVoices: 1, priority: 8, own: true },
  },
  steps: {
    strideShare: 1.1,        // m per step = monster height x this (interval = stride / speed)
    minInterval: 0.18, maxInterval: 1.2,
    maxPerTick: 3,           // at most this many monster steps start in one tick (the nearest are not preferred:
                             // the voice pool keeps the nearest anyway)
    heavyGain: 1, gain: 1,
  },
  windupNearM: 60,           // wind-up growls only of monsters this close to the listener (warning, not noise)
  // [C60] service at the building, own mech only (existing sound ids of data/sounds.json: boot relay + crew mechanics);
  // a list plays all of its ids at once. restored = an own broken arm works again (EV.ARM_RESTORED)
  service: { start: ['boot.relay', 'reload.start'], end: ['reload.done'], restored: ['boot.reactor'] },
  // [C76] building (sound ids of data/sounds.json, existing files): work = repeated while the own mech builds / repairs
  // (its minIntervalMs = the loop's beat), place = a build starts (at the structure), done = finished, deny = refused (own),
  // gun / laser = turret shots / beam on, destroyed = a structure fell, pick = own crystal pick-up, open = build bar
  build: {
    work: 'build.work', place: 'build.place', done: 'build.done', deny: 'ui.error', open: 'ui.select',
    gun: 'turret.gun', laserOn: 'laser.on', laserOff: 'laser.off', hit: 'impact.metal',
    destroyed: 'structure.destroyed', demolished: 'build.place', pick: 'crystal.pick',
  },
  sourceHeight: 2,          // m: height of monster / portal sounds whose event carries no height
  // procedural kinds of src/audio/synth.js added for the monsters (seed = own noise generator, the same buffer always)
  synth: {
    growl: { harmonics: 6, amHz: 28, amJitterHz: 18, amDepth: 0.9, defaultRough: 0.6, breath: 0.6, breathSmooth: 0.08,
      attack: 0.05, releaseShare: 0.45, seed: 0x5eed1 },
    noise: { attack: 0.01, releaseShare: 0.7, seed: 0x5eed2 },
    horn: { harmonics: 5, vibratoHz: 5, vibratoDepth: 0.006, attack: 0.25, releaseShare: 0.4 },
  },
};

/**
 * [C79] Intro flyover of the map (src/view/IntroFlyover.js route + runtime, src/view/MapMarkers.js highlights / labels).
 * Everything is built at run time from the map's data (portals, flow field paths, guard posts, building, bunkers, own
 * start): no map is named here. Lengths in m are shares of the map size (arena.half x 2) where they scale with the map.
 */
export const ARENA_INTRO = {
  // setting (device storage, not the profile; Settings > Game): always / first time on a map / never
  storageKey: 'steelMenCrew.introFlyover',
  seenKey: 'steelMenCrew.introSeen',   // JSON list of the arena ids already flown over ("first" mode)
  modes: Object.freeze(['always', 'first', 'never']),
  defaultMode: 'always',               // the user wants everyone to see the map
  seconds: 12,                         // flight length (full / reduced effect density)
  lowSeconds: 8,                       // weak graphics (effectScale() below lowEffectScale): shorter, no light columns /
  lowEffectScale: 0.3,                 // arrows / ring - only the labels
  titleSeconds: 2.4,                   // map title at the start
  fadeSeconds: 0.5,                    // fade to black at the end (and after a skip) before the cockpit
  blackSeconds: 0.15,                  // black kept after the fade, then the cockpit (closed shutter) is drawn
  skipFadeSeconds: 0.25,
  bakeHz: 30,                          // route samples per second (the runtime only interpolates them)
  zIndexOffset: 1,                     // layer above the boot overlay (BOOT_VIEW.zIndex + this), below the pause card
  route: {
    // focus shot: camera height / distance back from the focus, as shares of the map size (clamped)
    heightShare: 0.11, minHeight: 26, maxHeight: 80,
    backShare: 0.13, minBack: 30, maxBack: 95,
    // overview at the start (title): above the map centre, back along the direction away from the first portal
    overviewHeightShare: 0.42, overviewBackShare: 0.32,
    holdOrbitDeg: 14,                  // the camera drifts sideways this much around a focus while it holds
    lookHeight: 4,                     // m above the ground the camera looks at (a focus point)
    clearMargin: 5,                    // m kept above / around every obstacle, roof and wall (raised, then smoothed)
    climbSlope: 0.7,                   // m of height per m of ground the raise may ramp in (no jumps)
    edgeMargin: 8,                     // m inside the map edge
    finalBack: 34, finalHeight: 18,    // the last approach to the own mech (open sky): behind / above it
    finalAbove: 14,                    // m above a roof over the own start (bunker): the flight ends there (fade)
    finalLookAhead: 60,                // m ahead of the own eye the last frame looks
    // [C79 review D1] shares of the route geometry (were literals in IntroFlyover.js buildIntroRoute)
    coreLookShare: 0.5,                // the camera looks at this share of core.h above the building's ground
    nearStopShare: 0.25,               // a stop closer than this x back distance to the last one: approach from the centre
    roofEndShare: 0.25,                // the end above the own bunker: this share of the way from its centre to the last key
    coverEndBackShare: 0.3,            // the end above a cover over the own mech: this x back distance behind it
    eyeLookShare: 0.5,                 // the approach to the own eye looks this share of finalLookAhead ahead
    finalHoldShare: 0.6,               // the last key's time weight = this x weights.own
    // time weights (normalised to the flight length): hold per kind, travel per map size of distance
    weights: { overview: 1.7, portal: 0.75, gate: 0.85, lastLine: 0.7, core: 1.3, bunker: 0.9, enemyBunker: 0.8,
      own: 1.0, travel: 1.1 },
  },
  // monster paths (flow field) and the gates found on them
  paths: {
    step: 4,                           // m per trace step along the flow field
    maxSteps: 900,
    coreReach: 14,                     // m from the building's box: the path ends
    probeShare: 0.09, minProbe: 24, maxProbe: 60,   // m a side probe looks for a wall (flow field blocked cells)
    probeStep: 1.5,
    gateMaxWidthShare: 0.075, minGateWidth: 18, maxGateWidth: 44,   // a passage is at most this wide (m)
    narrowRatio: 0.62,                 // ... and this much narrower than the widest point within contextM along the path
    contextM: 48,
    endSkipM: 22,                      // no gate this close to the portal / the building
    clusterM: 34,                      // passages of several paths this close = one gate
    mergeLastLineM: 30,                // a gate this close to a last-line post keeps both labels but one camera stop
    maxGates: 6,
    maxWaveSearch: 200,                // portal label "opens in wave N": searched up to this wave
  },
  minInViewSeconds: 0.6,               // test: every portal and the building in the picture at least this long
  inViewShare: 0.8,                    // test: inside this share of the half field of view
  // highlights shown through the whole first countdown (wave 0), not on weak graphics
  markers: {
    columnHeightShare: 0.22, minColumnHeight: 60,   // light column over each portal
    columnRadiusShare: 0.7,            // x portal radius
    minColumnRadius: 0.5,              // [C79 review D1] m, a column is never thinner
    arrowShaftShare: 0.45,             // [C79 review D1] the arrow's shaft width, share of its head width
    columnOpacity: 0.34, closedShare: 0.45,         // a portal not open yet: dimmer
    pulseHz: 0.8, pulseDepth: 0.25,
    arrowSpacing: 16, arrowLength: 5, arrowWidth: 3.4, arrowLift: 0.35, arrowOpacity: 0.7, arrowMax: 240,
    arrowDedupeShare: 0.55,            // an arrow within spacing x this of another one is left out (merged paths)
    ringGap: 7, ringWidth: 1.6, ringLift: 0.3, ringOpacity: 0.75,
  },
  labels: {
    maxDistShare: 0.7,                 // a label further than this share of the map size from the camera hides
    focusDistShare: 1.2,               // ... the focused one (the camera's current stop) up to this
    fontPx: 15, titleFontPx: 34, subFontPx: 16, hintFontPx: 13, padding: '3px 10px', radiusPx: 6,
    background: 'rgba(0, 0, 0, 0.5)', textShadow: '0 1px 3px #000', textColor: '#eef3f6',
    liftM: 6,                          // m above the point (ground / bunker roof)
    portalRadiusLift: 2,               // [C79 review D1] a portal's label: this x its radius above the ground (+ liftM)
    serviceReachShare: 0.5,            // [C79 review D1] the service label: this share of the zone radius out of the building
    coreHeightShare: 0.6,              // [C79 QA] the control room's label: this share of core.h (the area box's height) ...
    coreLiftM: 2,                      // ... + this (m) above the ground
    stackGapPx: 2,                     // [C79 QA] labels that would overlap on the screen stack upwards with this gap
    pxStep: 1,                         // positions written in whole px (no string per frame for a still label)
    colors: { portal: '#c18bff', gate: '#ffd27a', lastLine: '#ff8a5a', core: '#7fe3ff', service: '#ffe27a',
      bunker: '#6dff9e', enemyBunker: '#ff6a6a' },
  },
};
