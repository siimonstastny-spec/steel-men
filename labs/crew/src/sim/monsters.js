// STEEL MEN: Crew - monsters of the Defense mode (block C24): light entities of the simulation, not mechs. A pool of
// world.defense.waves.maxAlive preallocated objects (no allocation per tick); a slot is reused once its monster is gone,
// the id grows per round (view / network tell a new monster from a moved one by it).
//
// Behaviour (deterministic, fixed order = slot order):
//   target   - the building (target -1) or a mech (index): a living mech within aggroRange, or one that hit the monster,
//              while it stays within aggroLose (re-checked every rules.defense.thinkSeconds, staggered by slot). A monster
//              that gets no closer to its mech for giveUpSeconds goes back to the building and ignores mechs for
//              calmSeconds (a kiting or unreachable mech never stalls a wave)
//   walk     - along the flow field to the building (defenseWorld.js); at a mech target straight when the ground between
//              them is clear (rays at groundRayHeight: low walls block), else along that mech's flow field (mechFlow.js),
//              so it goes around the building / walls. Next to the building with its mech out of reach it strikes the
//              building instead. C36 QA: near the building a melee monster walks to its own free place on a ring round
//              it (thinkRing / ringDirection), so a crowd spreads round the walls instead of queueing at one corner;
//              C48: blocked on the way there (no progress for coreSlotStuckSeconds) it goes round the crowd on the outside
//   attack   - in reach: 'windup' (visible, attack.windup s; it turns to its target) -> the strike at the start of
//              'attack' (rules.defense.strikeSeconds) -> 'recover' (attack.recover s, helpless) -> walk. Melee hits the
//              target (area attacks: every mech and the building) inside reach and attack.arcDeg in front; acid / plasma
//              fire a projectile of team TEAM.MONSTERS (ProjectilePool) at the target
//   shield   - an arm shield covering the direction blocks the strike / projectile completely (damage.js
//              damageMechByMonster); it loses only attack.shieldDrain x damage
//   spacing  - monsters push themselves apart (spatial hash), out of obstacles and out of mechs (heavy ones push mechs
//              aside instead: mech.js collideBody). C31 QA: a striking monster is anchored (those behind give way and
//              slide round it), light melee monsters keep their strike distance - mechGapMargin from every mech
//   death    - 'dying' for rules.defense.dyingSeconds (not hittable, the view plays its death), then the slot is free
//
// sim.monsters = { list, capacity, team, nextId, active, grid, mechFlow } (see createMonsterPool); monster fields: see
// createMonster.

import { EV, EV_FLAG, SURFACE } from './events.js';
import { TEAM, WEAPON_KIND } from './world.js';
import { approachAngle, yawOf, DEG_TO_RAD } from './math.js';
import { pushCircleOutOfCircle } from './collision.js';
import { gatherSegment, pushOutOfObstacles } from './obstacleGrid.js';   // [C138 QA] broadphase of the static obstacles
import { castSegment, createHit } from './raycast.js';
import { flowDirection, distToBox, STRUCTURE_KIND } from './defenseWorld.js';
import { damageMechByMonster, MONSTER_HIT, shieldRaisedAt, raisedShieldCover } from './damage.js';   // [C108] shieldRaisedAt: hook bit RAISED, [C112] raisedShieldCover: the pull
import { damageCore } from './core.js';
import { createMechFlow, resetMechFlow, stepMechFlow, mechFlowWanted, mechFlowDirection } from './mechFlow.js';
import { dropCrystal } from './crystals.js';                                                         // block C74
import { damageStructure, structureOfObstacle, structureInWay, TARGET_STRUCTURE } from './structures.js';            // block C74
import { collideBarriers, clampToIsland, clampToRadius, insideWater, inDeepWater, deepRadiusAt, islandRayLimit }
  from './barriers.js';   // block C75, [C107], [C112], [C134] the irregular deep edge
import { SIG, SIG_BODY_LAST, SIG_END, HUNT_HOOK_HEAD2, sigActive, sigHidden, sigBody } from './monsterSig.js';   // [C112 round 3]
import { noteMonsterHit } from './steelfrontAssist.js';   // [C148] Steelfront jungle assists (leaf module)
import { RSIG, WHIFF, huntAtk, anySigEnabled, clearMechStatus } from './monsterSig.js';                   // [C113]
import { createRangedFx, resetRangedFx, rangedStrike, stepBeam, endBeam, stepRangedFx, rangedProjectileHit } from './monsterRanged.js';   // [C113] functions only: nothing runs at load
import { HUNT_ATTACK, SIG_KIND } from './defenseWorld.js';                                           // [C107], [C112]
import { knockMech, feetOf, stopActive, ACT_MOVE } from './activeAbilities.js';                      // [C107] (functions only: import cycle safe), [C109] stopActive
import { setMechFacing } from './mech.js';                                                           // [C109] (function only: import cycle safe)

// [C107] Monster Hunter attacks (types with type.hunt: data/hunter.json attacks[] bite / leap / ranged + agility; see
// "Monster Hunter attacks" at the end): stepHunter replaces stepMonster for them. At every think in WALK the monster picks
// one of its attacks whose cooldown ran out and whose window (minRange..maxRange, edge to edge) holds its mech, weighted
// (sim.rng); nothing to pick -> it closes in (sprinting with a ready leap just out of range), circles the mech at
// agility.circleRange while waiting for a cooldown, dodges sideways (when hit / by chance). bite = one target in a narrow
// arc; leap = crouch (WINDUP), flight (state LEAP: y on an arc, not stoppable, hittable) to where the mech will be, landing
// = area damage + throw (knockMech, inside the island); ranged = the Defense projectile with a long cooldown. The wave's
// monster first rises out of the sea (state EMERGE, defense.js spawnHunt). Defense types (no hunt) never get here: their
// behaviour and hashes are as before.

// Block C75: the defenders' bunker (world.js prepareBunkers in Defense, barriers.js) - its light barriers are solid for
// the monsters (collide, like a mech of another team), and a mech in its hangar (the sunken floor behind the barriers) is
// no target: a monster never takes it and lets it go at its next think (shots stop on the barriers anyway).

// Block C74 (structures.js): monster.structure = a structure it goes for (slot, -1 none). A walking melee monster whose
// way runs into a structure (edge within build.blockTouch, way within acos(build.blockCos) of it) strikes it
// (strikeTarget TARGET_STRUCTURE): a wall line that closes the way is broken through, an open one is walked round (the
// flow field makes structures expensive, not blocked). A turret hitting a monster with no mech target draws it (within
// aggroLose); a boss goes for the nearest turret within its aggroRange first. Ranged monsters never attack walls (only
// turrets that drew them / a boss). Area strikes hit structures in reach too. A killed monster drops a crystal
// (build.points.byType + weakSpot when the killing hit struck a weak spot, crystals.js).

/** Monster states (monster.state) */
// [C107] LEAP = in the air (Monster Hunter leap / lunge), EMERGE = rising out of the sea (at most 8 states: 3 bits on the wire)
// [C109] BITE_HOLD = holds a knocked-down mech (strikeTarget) and bites it - the 8th and last state that fits 3 bits
export const MONSTER_STATE = Object.freeze({ WALK: 0, WINDUP: 1, ATTACK: 2, RECOVER: 3, DYING: 4, LEAP: 5, EMERGE: 6, BITE_HOLD: 7 });

/**
 * [C107] Hook bits of a Monster Hunter hit (MONSTER_ATTACK v) for block C108's knock-down: PIN = the attack may knock
 * down (data pin), MELEE = the mech was striking in melee (a blow pending or fired within meleeHookSeconds), SHIELD = an
 * arm shield covered the hit (it was blocked), LEAP = a leap's landing (else a bite), RAISED = [C108] that shield was
 * RAISED (the mech held it up in time: damage.js shieldRaisedAt; always together with SHIELD) - C109 reads it.
 * [C109] HOLD = a bite of a monster holding a knocked-down mech (BITE_HOLD), PINNED = this hit knocked the mech down
 */
export const HUNT_HOOK = Object.freeze({ PIN: 1, MELEE: 2, SHIELD: 4, LEAP: 8, RAISED: 16, HOLD: 32, PINNED: 64 });

/** [C109] Why a monster let its knocked-down mech go (MECH_RELEASED b) */
// DEATH = the held mech died, KILLED = the monster died (C109 review: the mech stands up then)
export const PIN_RELEASE = Object.freeze({ MELEE: 0, DAMAGE: 1, DEATH: 2, TIMEOUT: 3, RESET: 4, KILLED: 5 });

/** monster.target / strikeTarget: the building; >= 0 = a mech index */
export const TARGET_CORE = -1;

const STUN_SNAP = 1e-6;   // [C85] stun left within this of 0 counts as over (float sums of dt)

const EPS = 1e-6;
const NONE = -1;          // empty spatial hash cell / list end
// WHIFF (MONSTER_ATTACK.b: the strike hit nothing) comes from monsterSig.js ([C113 round 2]: shared with monsterRanged.js)
const SLIDE_EPS = 0.05;   // slideRound: |sin| of the angle off "right behind" below this = no side (slot order picks one)
const NO_RING = -1;       // monster.ringS: no place on the ring round the building
const HALF_PI = Math.PI / 2;

const TIMER_SNAP = 1e-6;   // [C107] cooldown / dodge time within this of 0 counts as over (float sums of dt)

// scratch (module constants, reused)
const dir = { x: 0, z: 0 };
const goal = { x: 0, z: 0 };   // a point on the ring round the building
const leapPt = { x: 0, z: 0 }; // [C107] landing point of a leap being planned
const losHit = createHit();

/** [C107] Monster Hunter fields of a pool slot back to rest (no attack, no cooldowns, on the ground) */
function resetHunt(m) {
  m.y = 0; m.atk = -1; m.dmgMul = 1; m.cool.fill(0);
  m.dodgeT = 0; m.dodgeX = 0; m.dodgeZ = 0; m.dodgeCool = 0; m.dodgeWant = false; m.side = 1;
  m.leapSX = 0; m.leapSZ = 0; m.leapEX = 0; m.leapEZ = 0; m.leapT = 0;
  m.holdT = 0; m.biteT = 0; m.pinHp = 0; m.holdYaw = 0; m.holdDist = 0;   // [C109]
  m.scale = 1; m.leapScale = 1; m.atkNorm = 1;   // [C115]
  m.coolMul = 1;   // [C134]
  m.sig = 0; m.sigT = 0; m.sigCool = 0; m.sigHp = 0; m.sigTarget = -1;   // [C112]
  m.sigX = 0; m.sigZ = 0; m.sigVX = 0; m.sigVZ = 0; m.sigLen = 0; m.sigHits = 0; m.sigCrash = false;
}

function createMonster(slot, maxAttacks = 1) {
  return {
    slot,                   // index in sim.monsters.list (fixed)
    id: 0,                  // unique per round (0 = never used)
    active: false,          // the slot holds a monster (alive or dying)
    alive: false,           // living: moves, attacks, can be hit (false while dying)
    type: 0,                // index into world.defense.types
    tier: 0,                // index into world.defense.tiers
    boss: false,
    heavy: false,
    portal: -1,             // portal it came out of
    x: 0, z: 0, prevX: 0, prevZ: 0,
    yaw: 0, prevYaw: 0,     // facing (0 = -Z, positive = left)
    radius: 1, height: 1,   // from its type (hit box: an upright box radius x height)
    hp: 0, maxHp: 0,
    damage: 0,              // damage per hit (type x tier x wave growth x boss growth)
    speed: 0,               // m/s (type x tier)
    state: MONSTER_STATE.WALK,
    timer: 0,               // s left in the current state (windup / attack / recover / dying)
    target: TARGET_CORE,    // what it goes for: -1 = the building, else a mech index
    strikeTarget: TARGET_CORE,   // what the current wind-up aims at (fixed when it starts)
    direct: false,          // clear ground to its mech target at the last think (walks straight at it)
    sight: false,           // line of sight from its muzzle to the mech target (ranged monsters fire only then)
    structure: -1,          // C74: structure slot it goes for / strikes (-1 none, see the C74 note above)
    structureSight: false,  // C74: line of sight from its muzzle to that structure (ranged monsters fire only then)
    bestDist: 0,            // nearest it got to its mech target since it took it (progress check)
    stuck: 0,               // s without getting closer to the mech target (giveUpSeconds -> back to the building)
    calm: 0,                // s left of ignoring mechs after giving up on one
    anchor: false,          // striking or within strike distance of its mech: does not give way to monsters behind (C31)
    ringS: NO_RING,         // C36 QA: its place round the building (ring coordinate, ringCoord), -1 = none
    ringBest: 0,            // C48: nearest it got to its place (front-row point) since the last progress / new place
    ringStuck: 0,           // C48: s walking without getting coreSlotProgress closer to its place
    ringBlocked: 0,         // C48: times it was blocked since it took a place (1 = round the outside, more = other way round)
    ringOut: 0,             // C48: > 0 = going round the crowd on the outside, this far (centre) from the wall; 0 = front row
    thinkTimer: 0,
    hitTick: -1,            // last tick it took damage (view flash)
    lastHitBy: -1,          // mech index of the last hit
    spawnTick: -1,
    stun: 0,                // [C85] s left of an EMP stun (auxWeapons.js stunMonster): no move, no strike meanwhile
    // [C107] Monster Hunter (type.hunt; a Defense monster keeps them at rest: y 0, atk -1)
    y: 0,                   // height of its feet over the ground (LEAP > 0, EMERGE < 0: still under the sea); hit box too
    atk: -1,                // index into type.attacks of the current wind-up / strike / leap / recovery (-1 none)
    dmgMul: 1,              // damage multiplier of its attacks (tier x wave growth x difficulty): attack.damage x this
    cool: new Array(maxAttacks).fill(0),   // s left of each attack's cooldown (fixed length: no allocation per tick)
    dodgeT: 0,              // s left of a side dodge ...
    dodgeX: 0, dodgeZ: 0,   // ... its velocity (m/s)
    dodgeCool: 0,           // s until the next dodge
    dodgeWant: false,       // it was hit while walking: may dodge at its next think (agility.dodgeOnHit)
    side: 1,                // circling direction round its mech (+1 / -1)
    leapSX: 0, leapSZ: 0,   // leap: take-off point ...
    leapEX: 0, leapEZ: 0,   // ... landing point ...
    leapT: 0,               // ... flight time (s)
    // [C109] knock-down (state BITE_HOLD, the held mech = strikeTarget)
    holdT: 0,               // s it has held its mech
    biteT: 0,               // s to its next bite
    pinHp: 0,               // its HP when it knocked the mech down (release after pin.releaseShare x maxHp lost)
    holdYaw: 0,             // facing to the held mech (the head twitch turns round it; [C110] every hold tick)
    holdDist: 0,            // m centre to centre it pulls itself in to over the held mech (holdPose; QA C109)
    // [C115] Monster Hunter size / strength by the wave (scaleMonster; 1 = the type's own, always in Defense: x 1 is exact)
    scale: 1,               // its height / the type's data height: radius, height, bite reach, leap radius / arc height
    leapScale: 1,           // the leap's distance window (minRange / maxRange) x this (scale ^ waves.scale.leapTravelExp)
    atkNorm: 1,             // its attacks' damage x this on top of dmgMul (the wave's bite / the type's bite)
    coolMul: 1,             // [C134] its attacks' / dodge's / signature's cooldowns x this (defense.js huntPace; 1 = the type's)
    // [C112] signature move (type.sig; see "Signature moves"; 0 / rest whenever signatures are off)
    sig: 0,                 // SIG phase: body move (ATTACK, atk -1) or the twin heads' second head
    sigT: 0,                // s left of the phase (burrow under: s left before it warns anyway)
    sigCool: 0,             // s until the signature may start again
    sigHp: 0,               // dive: its HP at the last dive / spawn; pull: its HP when it caught the mech
    sigTarget: -1,          // mech of the move (roll / burrow target, the caught / aimed mech, the second head's)
    sigX: 0, sigZ: 0,       // roll: end of the lane; burrow / dive: warn point; pull: the tentacles' tip
    sigVX: 0, sigVZ: 0,     // roll: velocity; pull: the tip's velocity
    sigLen: 0,              // pull: m left of the tentacles' flight
    sigHits: 0,             // roll: bit mask of the mechs already hit
    sigCrash: false,        // roll: the lane ends at an obstacle
    // [C125] Steelfront jungle (camp mode, see "[C125] Camp mode" below; -1 / rest in Defense and Monster Hunter)
    camp: -1,               // index into sim.jungle.camps (its camp / den), -1 = no camp (Defense, Hunter)
    homeX: 0, homeZ: 0,     // its own spot at the camp
    homing: false,          // leashed: walks back along its crumbs, ignores mechs, full HP on arrival
    crumbs: null,           // Float32Array(2 x STEELFRONT_JUNGLE.crumbs) of x, z (a ring; allocated by steelfrontJungle.js)
    crumbN: 0,              // crumbs held (newest at crumbHead - 1)
    crumbHead: 0,           // next ring index to write
    homeBest: -1,           // walking back: nearest it got to its current crumb / spot (-1 = not measured yet)
    homeStuck: 0,           // walking back: s without returnProgress closer
  };
}

/**
 * The pool for a Defense simulation: capacity = world.defense.waves.maxAlive. grid = spatial hash of the monster
 * spacing (rules.defense.separationCell); span = how many cells around a monster may hold an overlapping one.
 */
export function createMonsterPool(world, rules) {
  const def = world.defense;
  const R = rules.defense;
  const capacity = def.waves.maxAlive;
  const list = new Array(capacity);
  let maxAttacks = 1;   // [C107] cooldown slots per monster: the most attacks of any type (Defense: 1)
  for (let i = 0; i < def.types.length; i++) maxAttacks = Math.max(maxAttacks, def.types[i].attacks?.length ?? 1);
  for (let i = 0; i < capacity; i++) list[i] = createMonster(i, maxAttacks);
  let maxRadius = 0;
  for (let i = 0; i < def.types.length; i++) maxRadius = Math.max(maxRadius, def.types[i].radius * maxScaleOf(def, def.types[i]));
  const half = world.arena.half;
  const cell = R.separationCell;
  const cols = Math.max(1, Math.ceil((2 * half) / cell));
  return {
    list,
    capacity,
    team: TEAM.MONSTERS,
    nextId: 1,
    active: 0,              // slots in use (alive + dying), <= capacity
    maxRadius,
    grid: { cell, cols, origin: -half, head: new Int16Array(cols * cols).fill(NONE), next: new Int16Array(capacity) },
    mechFlow: createMechFlow(world, rules, world.arena.mechSpawns.length),   // paths to the mechs (mechFlow.js)
    fx: createRangedFx(world, rules),   // [C113] ranged signatures' zones and flyers (monsterRanged.js); null without their data
  };
}

/**
 * [C115] The largest body scale a monster of type t gets (Monster Hunter waves.scale: its height at heightFirst or heightCap,
 * whichever is larger, / its data height; 1 without) - the spacing grid's reach (pool.maxRadius)
 */
function maxScaleOf(def, t) {
  const S = def.hunter?.scale;
  if (!S) return 1;
  return Math.max(1, (Math.max(S.heightFirst, S.heightCap) * t.sizeFactor) / t.height);
}

/**
 * [C115] Sizes the Monster Hunter monster in `slot` for its wave (defense.js spawnHunt, right after spawnMonster): body
 * scale (radius, height: hit box, collisions, weak spots, hold distance, rise depth, the view), leapScale (the leap's distance
 * window), atkNorm (its attacks' damage beyond dmgMul; m.damage too). [C134] speedMul (its walk speed: the type's x tier x this;
 * the sprint to a leap follows m.speed) and coolMul (its cooldowns, the first ones already set by spawnMonster included;
 * later ones through scaledCool) - defense.js huntPace.
 */
export function scaleMonster(sim, slot, scale, leapScale, atkNorm, speedMul = 1, coolMul = 1) {
  const m = sim.monsters.list[slot];
  const t = sim.world.defense.types[m.type];
  m.scale = scale; m.leapScale = leapScale; m.atkNorm = atkNorm;
  m.radius = t.radius * scale; m.height = t.height * scale;
  m.damage *= atkNorm;
  m.speed *= speedMul;   // [C134]
  m.coolMul = coolMul;
  for (let k = 0; k < m.cool.length; k++) m.cool[k] = scaledCool(sim, m, m.cool[k]);
  m.sigCool = scaledCool(sim, m, m.sigCool);
}

/**
 * [C134] A cooldown of m (s, the type's value) x its coolMul. Safety limit, not a game cap: a cooldown the growth shortened
 * never drops below one tick (sim.dt) - 0 would mean "ready again this very tick". A zero cooldown stays 0; coolMul 1 (every
 * Defense monster, a Hunter monster without the data) returns the value unchanged (x 1 is exact: same hashes).
 */
function scaledCool(sim, m, base) {
  if (m.coolMul === 1 || !(base > 0)) return base;
  const c = base * m.coolMul;
  return c < sim.dt ? sim.dt : c;
}

/**
 * [C115] Edge-to-edge distance window of attack a for monster m: bite / ranged reach x scale / 1, a leap's x leapScale.
 * [C113] a ranged signature with scaled (the roar's short cone) x scale as a bite
 */
const reachScale = (m, a) => (a.hunt === HUNT_ATTACK.LEAP ? m.leapScale : a.ranged && !a.scaled ? 1 : m.scale);

export function resetMonsterPool(pool) {
  for (let i = 0; i < pool.list.length; i++) {
    const m = pool.list[i];
    m.active = false; m.alive = false; m.id = 0; m.state = MONSTER_STATE.WALK; m.timer = 0;
    m.target = TARGET_CORE; m.strikeTarget = TARGET_CORE; m.direct = false; m.hitTick = -1; m.lastHitBy = -1;
    m.sight = false; m.bestDist = 0; m.stuck = 0; m.calm = 0; m.anchor = false; clearRing(m);
    m.structure = -1; m.structureSight = false;
    m.stun = 0;   // [C85]
    resetHunt(m);   // [C107]
    m.camp = -1; m.homing = false; m.crumbN = 0; m.crumbHead = 0; m.homeBest = -1; m.homeStuck = 0;   // [C125]
  }
  pool.nextId = 1;
  pool.active = 0;
  resetMechFlow(pool.mechFlow);
  resetRangedFx(pool.fx);   // [C113]
}

/**
 * Puts a monster of type / tier at (x, z) facing yaw (portal = where it came from). hpMul / damageMul = wave and boss
 * growth on top of the type and tier. Returns the slot, or -1 when the pool is full.
 */
export function spawnMonster(sim, typeIndex, tierIndex, x, z, yaw, portal, hpMul = 1, damageMul = 1) {
  const pool = sim.monsters;
  const list = pool.list;
  let slot = -1;
  for (let i = 0; i < list.length; i++) {
    if (!list[i].active) { slot = i; break; }
  }
  if (slot < 0) return -1;
  const def = sim.world.defense;
  const R = sim.rules.defense;
  const t = def.types[typeIndex];
  const tier = def.tiers[tierIndex];
  const m = list[slot];
  m.id = pool.nextId++;
  m.active = true; m.alive = true;
  m.type = typeIndex; m.tier = tierIndex; m.boss = t.boss; m.heavy = t.heavy; m.portal = portal;
  m.x = m.prevX = x; m.z = m.prevZ = z; m.yaw = m.prevYaw = yaw;
  m.radius = t.radius; m.height = t.height;
  m.maxHp = m.hp = t.hp * tier.hp * hpMul * def.difficulty.hp;   // x the match difficulty (data difficulty.<id>)
  m.damage = t.attack.damage * tier.damage * damageMul * def.difficulty.damage;
  m.speed = t.speed * tier.speed;
  m.state = MONSTER_STATE.WALK; m.timer = 0;
  m.target = TARGET_CORE; m.strikeTarget = TARGET_CORE; m.direct = false;
  m.sight = false; m.bestDist = 0; m.stuck = 0; m.calm = 0; m.anchor = false; clearRing(m);
  m.structure = -1; m.structureSight = false;
  m.thinkTimer =(R.thinkSeconds * (slot % 4)) / 4;   // staggered re-checks
  m.hitTick = -1; m.lastHitBy = -1; m.spawnTick = sim.tick;
  m.stun = 0;   // [C85]
  // [C107] Monster Hunter: the attacks' damage multiplier, first cooldowns, circling side (no rng: Defense hashes as before)
  resetHunt(m);
  m.dmgMul = tier.damage * damageMul * def.difficulty.damage;
  const atks = t.attacks ?? [];
  for (let k = 0; k < atks.length && k < m.cool.length; k++) m.cool[k] = atks[k].firstCooldown ?? 0;
  m.side = (slot & 1) === 0 ? 1 : -1;
  sigSpawn(m, t);   // [C112] (types with a signature only: its first cooldown, the dive's HP mark)
  m.camp = -1; m.homing = false; m.crumbN = 0; m.crumbHead = 0; m.homeBest = -1; m.homeStuck = 0;   // [C125] (the jungle sets its camp)
  pool.active++;
  const d = sim.defense ?? sim.jungle.tally;   // [C125] a Steelfront jungle counts into its tally (no sim.defense)
  d.alive++;
  if (t.boss) d.bossAlive++;
  const e = sim.events.push(EV.MONSTER_SPAWN, slot, typeIndex, tierIndex, x, 0, z);
  if (e) { e.d = portal; e.u = m.id; e.v = t.boss ? 1 : 0; }
  return slot;
}

// ------------------------------------------------------------------------------------------------ per tick

/** Rebuilds the spacing hash from the living monsters' positions at the start of the tick */
function buildGrid(pool) {
  const g = pool.grid;
  g.head.fill(NONE);
  const list = pool.list;
  for (let i = 0; i < list.length; i++) {
    const m = list[i];
    if (!m.alive) continue;
    const c = cellIndex(g, m.x, m.z);
    g.next[i] = g.head[c];
    g.head[c] = i;
  }
}

function cellCoord(g, v) {
  const c = Math.floor((v - g.origin) / g.cell);
  return c < 0 ? 0 : c >= g.cols ? g.cols - 1 : c;
}

const cellIndex = (g, x, z) => cellCoord(g, z) * g.cols + cellCoord(g, x);

/** One tick of every monster (after the mechs moved, before they fire) */
export function stepMonsters(sim, dt) {
  const pool = sim.monsters;
  const list = pool.list;
  buildGrid(pool);
  stepMechFlow(sim);   // at most one mech field rebuilt per tick
  if (sim.world.defense.pin) stepPinProtect(sim, dt);   // [C109] Monster Hunter: protection after standing up
  if (sim.world.defense.sigOn) stepPulled(sim);         // [C112] a pulled mech whose monster let go is free
  if (sim.world.defense.sigOn) stepRangedFx(sim, dt);   // [C113] mech statuses, zones, flyers (before the monsters strike)
  for (let i = 0; i < list.length; i++) {
    const m = list[i];
    if (!m.active) continue;
    m.prevX = m.x; m.prevZ = m.z; m.prevYaw = m.yaw;
    if (!m.alive) {   // dying: the slot frees after the death animation
      if (m.y !== 0) fallDying(sim, m, dt);   // [C107] killed in the air / rising: to the ground (Defense: y is always 0)
      m.timer -= dt;
      if (m.timer <= 0) { m.active = false; m.timer = 0; pool.active--; }
      continue;
    }
    // [C85] EMP stun (auxWeapons.js): stands, no think / strike until it runs out. [C107] a leap is not stopped (it lands)
    // [C112] a signature move: hidden / rolling it ignores the stun, a pull ends (sigStunned)
    if (m.stun > 0 && m.state !== MONSTER_STATE.LEAP && !(m.sig !== SIG.NONE && sigStunned(sim, m))) {
      if (beaming(sim, m)) stopBeam(sim, m);   // [C113 round 2] a stun ends the beam (BEAM_OFF), it recovers after
      m.stun -= dt;
      if (m.stun <= STUN_SNAP) m.stun = 0;
      continue;
    }
    stepMonster(sim, m, dt);
  }
}

function stepMonster(sim, m, dt) {
  const def = sim.world.defense;
  const R = sim.rules.defense;
  const t = def.types[m.type];
  if (t.hunt) { stepHunter(sim, m, t, dt); return; }   // [C107] Monster Hunter attacks and agility
  if (m.target >= 0 && !sim.mechs[m.target].alive) { m.target = TARGET_CORE; m.direct = false; m.sight = false; }
  m.thinkTimer -= dt;
  if (m.thinkTimer <= 0) {
    m.thinkTimer += R.thinkSeconds;
    think(sim, m, t);
  }
  switch (m.state) {
    case MONSTER_STATE.WALK:
      walk(sim, m, t, dt);
      break;
    case MONSTER_STATE.WINDUP:
      faceStrikeTarget(sim, m, t, dt);
      m.timer -= dt;
      if (m.timer <= 0) strike(sim, m, t);
      break;
    case MONSTER_STATE.ATTACK:
      m.timer -= dt;
      if (m.timer <= 0) { m.state = MONSTER_STATE.RECOVER; m.timer = t.attack.recover; }
      break;
    case MONSTER_STATE.RECOVER:
      m.timer -= dt;
      if (m.timer <= 0) { m.state = MONSTER_STATE.WALK; m.timer = 0; }
      break;
    default: break;
  }
  m.anchor = m.alive && (m.state !== MONSTER_STATE.WALK || inStrikeDistance(sim, m, t));
  collide(sim, m, t);
}

/** A melee monster within its strike distance (its radius + mech radius + attack range) of its mech target */
function inStrikeDistance(sim, m, t) {
  if (t.attack.ranged || m.target < 0) return false;
  const o = sim.mechs[m.target];
  const dx = o.x - m.x, dz = o.z - m.z;
  const reach = m.radius + sim.rules.mech.radius + t.attack.range * m.scale;   // [C115] x its size (Defense: x 1)
  return dx * dx + dz * dz <= reach * reach;
}

/** Takes mech i as its target (progress check from here) */
function takeTarget(m, i, d) {
  m.target = i;
  m.bestDist = d;
  m.stuck = 0;
}

/**
 * Target choice (every thinkSeconds): keep a mech within aggroLose while it gets closer to it, else the nearest within
 * aggroRange (unless calm), else the building. Then: clear ground / line of sight to the mech target.
 */
function think(sim, m, t) {
  if (m.camp >= 0) { thinkCamp(sim, m, t); return; }        // [C125] Steelfront jungle (sim.defense is null there)
  if (sim.defense.hunt) { thinkHunt(sim, m, t); return; }   // [C105] Monster Hunter
  const R = sim.rules.defense;
  const mechs = sim.mechs;
  if (m.calm > 0) m.calm -= R.thinkSeconds;
  if (sim.structures) thinkStructure(sim, m, t);   // C74
  const arena = sim.world.arena;
  if (m.target >= 0) {
    const o = mechs[m.target];
    const dx = o.x - m.x, dz = o.z - m.z;
    if (!o.alive || dx * dx + dz * dz > t.aggroLose * t.aggroLose || inHangar(arena, o.x, o.z)) m.target = TARGET_CORE;
  }
  if (m.target < 0 && t.aggroRange > 0 && m.calm <= 0) {
    let best = TARGET_CORE;
    let bestD = t.aggroRange * t.aggroRange;
    for (let i = 0; i < mechs.length; i++) {
      const o = mechs[i];
      if (!o.alive || inHangar(arena, o.x, o.z)) continue;   // C75: behind the bunker's barriers
      const dx = o.x - m.x, dz = o.z - m.z;
      const d = dx * dx + dz * dz;
      if (d < bestD) { bestD = d; best = i; }
    }
    if (best >= 0) takeTarget(m, best, Math.sqrt(bestD));
  }
  m.direct = false;
  m.sight = false;
  if (m.target < 0) { thinkRing(sim, m, t); return; }
  clearRing(m);
  const o = mechs[m.target];
  const dx = o.x - m.x, dz = o.z - m.z;
  const d = Math.sqrt(dx * dx + dz * dz);
  // progress: fighting (not walking) or closer than ever by progressStep resets it; else it gives up after a while
  if (m.state !== MONSTER_STATE.WALK || d < m.bestDist - R.progressStep) {
    m.bestDist = d;
    m.stuck = 0;
  } else {
    m.stuck += R.thinkSeconds;
    if (m.stuck >= R.giveUpSeconds) {
      m.target = TARGET_CORE;
      m.stuck = 0;
      m.calm = R.calmSeconds;
      return;
    }
  }
  m.direct = groundClear(sim, m, o, d);
  if (t.attack.ranged) {
    const y = m.height * R.muzzleHeightShare;
    m.sight = !castSegment(sim, m.x, y, m.z, o.x, o.def.aimY + o.alt, o.z, TEAM.NONE, losHit);   // [C86] + alt
  }
  if (!m.direct) mechFlowWanted(sim, m.target);
}

/**
 * [C105] Monster Hunter target choice (every thinkSeconds): no building, no aggro range - the monster always knows where
 * the mechs are. It keeps its living mech unless another one is nearer than rules.defense.hunter.switchShare x the current
 * distance (no flicker), else takes the nearest; no living mech = none (walks to the arena's centre). It never gives up.
 * Then as Defense: clear ground / line of sight to the mech, its flow field when the way is not clear.
 */
function thinkHunt(sim, m, t) {
  if (m.camp >= 0) { thinkCamp(sim, m, t); return; }   // [C125] a jungle boss: the camp mode
  const R = sim.rules.defense;
  const mechs = sim.mechs;
  const arena = sim.world.arena;
  let cur = Infinity;
  if (m.target >= 0) {
    const o = mechs[m.target];
    if (!o.alive || inHangar(arena, o.x, o.z)) m.target = TARGET_CORE;
    else { const dx = o.x - m.x, dz = o.z - m.z; cur = Math.sqrt(dx * dx + dz * dz); }
  }
  let best = TARGET_CORE, bestD = Infinity;
  for (let i = 0; i < mechs.length; i++) {
    const o = mechs[i];
    if (!o.alive || i === m.target || inHangar(arena, o.x, o.z)) continue;
    const dx = o.x - m.x, dz = o.z - m.z;
    const d = Math.sqrt(dx * dx + dz * dz);
    if (d < bestD) { bestD = d; best = i; }
  }
  if (best >= 0 && (m.target < 0 || bestD < cur * R.hunter.switchShare)) { takeTarget(m, best, bestD); cur = bestD; }
  m.direct = false;
  m.sight = false;
  m.calm = 0;
  if (m.target < 0) return;
  const o = mechs[m.target];
  m.bestDist = cur;
  m.direct = groundClear(sim, m, o, cur);
  if (t.hasRanged) {   // [C107] any ranged attack (Defense data: = t.attack.ranged)
    const y = m.height * R.muzzleHeightShare;
    m.sight = !castSegment(sim, m.x, y, m.z, o.x, o.def.aimY + o.alt, o.z, TEAM.NONE, losHit);
  }
  if (!m.direct) mechFlowWanted(sim, m.target);
}

// ---------------------------------------------------------------------------------------------------------------- [C125] Camp mode
// A Steelfront jungle monster (m.camp >= 0, set by steelfrontJungle.js; -1 everywhere else, so Defense and Monster Hunter
// never enter these functions) belongs to a camp / boss den (sim.jungle.camps[m.camp]: aggro, lose, leash) and to its
// own spot (homeX, homeZ). It takes a mech only within aggroRange whose position is within leashRadius of the camp, keeps
// it within loseRange, never walks to a base or the map centre. Once it is farther than leashRadius from its spot it is
// "homing": no target, hits ignored, back along its crumbs (the way it chased, every crumbStep m) to its spot, full HP
// there. Back at its spot with no target it is reset to full HP as well (a fight that ended without the leash) - [C125
// review] only after sim.jungle.calmTicks without a hit; a mech that hit it within that time and stands within
// leashRadius of the camp is taken / kept as its target at any distance (campHitter).
// [C148] A mech that hit it (or a camp mate of it) within calmTicks is taken / kept WHEREVER that mech stands (a sniper
// far outside the camp is chased: campHitter, campHitBy), and the camp mates without a target take it too (campAlert);
// the own leash (leashRadius from its spot) still sends it home, healed.

/** [C125] Target choice of a camp monster (every thinkSeconds; Defense and Hunter types alike) */
function thinkCamp(sim, m, t) {
  const R = sim.rules.defense;
  const e = sim.jungle.camps[m.camp];
  const mechs = sim.mechs;
  const arena = sim.world.arena;
  m.calm = 0;
  m.direct = false;
  m.sight = false;
  const hx = m.x - m.homeX, hz = m.z - m.homeZ;
  if (!m.homing && hx * hx + hz * hz > e.leash * e.leash) {
    m.homing = true;
    m.homeBest = -1;
    m.homeStuck = 0;
  }
  if (m.homing) { m.target = TARGET_CORE; return; }
  if (m.target >= 0) {
    const o = mechs[m.target];
    const dx = o.x - m.x, dz = o.z - m.z;
    // [C125 review, C148] a mech that hit it (or a camp mate) within calmSeconds is kept at any range (campHitter)
    if (!o.alive || inHangar(arena, o.x, o.z) || (dx * dx + dz * dz > e.lose * e.lose && !campHitter(sim, m, e, m.target))) {
      m.target = TARGET_CORE;
    }
  }
  // [C125 review] no target: its recent hitter first (a long-range shooter is chased; the leash brings it back)
  if (m.target < 0 && m.lastHitBy >= 0 && campHitter(sim, m, e, m.lastHitBy)) {
    const o = mechs[m.lastHitBy];
    const dx = o.x - m.x, dz = o.z - m.z;
    takeTarget(m, m.lastHitBy, Math.sqrt(dx * dx + dz * dz)); m.homeBest = -1; m.homeStuck = 0;
  }
  if (m.target < 0 && e.aggro > 0) {
    let best = TARGET_CORE;
    let bestD = e.aggro * e.aggro;
    const ex = e.x, ez = e.z;
    const leash2 = e.leash * e.leash;
    for (let i = 0; i < mechs.length; i++) {
      const o = mechs[i];
      if (!o.alive || inHangar(arena, o.x, o.z)) continue;
      const cx = o.x - ex, cz = o.z - ez;
      if (cx * cx + cz * cz > leash2) continue;   // never lured out by a mech outside its camp
      const dx = o.x - m.x, dz = o.z - m.z;
      const d = dx * dx + dz * dz;
      if (d < bestD) { bestD = d; best = i; }
    }
    if (best >= 0) { takeTarget(m, best, Math.sqrt(bestD)); m.homeBest = -1; m.homeStuck = 0; }
  }
  if (m.target < 0) return;
  campCrumb(sim, m);
  const o = mechs[m.target];
  const dx = o.x - m.x, dz = o.z - m.z;
  const d = Math.sqrt(dx * dx + dz * dz);
  m.bestDist = d;
  m.direct = groundClear(sim, m, o, d);
  if (t.hasRanged) {
    const y = m.height * R.muzzleHeightShare;
    m.sight = !castSegment(sim, m.x, y, m.z, o.x, o.def.aimY + o.alt, o.z, TEAM.NONE, losHit);
  }
  if (!m.direct) mechFlowWanted(sim, m.target);
}

/**
 * [C125 review, C148] Mech i hit camp monster m (or a living camp mate of it, camp e) within sim.jungle.calmTicks, is alive
 * and outside the bunkers - wherever it stands: m takes / keeps it at any distance (thinkCamp; damageMonster only while m
 * has no living target within aggroLose)
 */
function campHitter(sim, m, e, i) {
  if (i < 0 || !(recentHitBy(sim, m, i) || campHitBy(sim, m, e, i))) return false;
  const o = sim.mechs[i];
  // [C148] user: 'když střílím na monstra v jungli z dálky, tak jen stojí a nic nedělají. měli by zaútočit na střelce' -
  // the shooter is taken WHEREVER it stands (before: only within leashRadius of the camp); the monster's own leash
  // (leashRadius from its spot -> homing, healed at home) still brings it back
  return o.alive && !inHangar(sim.world.arena, o.x, o.z);
}

/** [C148] Mech i was the last to hit monster m, within sim.jungle.calmTicks */
const recentHitBy = (sim, m, i) => m.lastHitBy === i && m.hitTick >= 0 && sim.tick - m.hitTick < sim.jungle.calmTicks;

/** [C148] Mech i hit a living camp mate of m (camp e) within calmTicks: the whole camp keeps the shooter (campAlert) */
function campHitBy(sim, m, e, i) {
  const J = sim.jungle;
  const list = sim.monsters.list;
  for (let j = 0; j < e.count; j++) {
    const g = e.first + j;
    if (J.live[g] === 0) continue;
    const q = list[J.slot[g]];
    if (q !== m && q.id === J.mid[g] && q.alive && recentHitBy(sim, q, i)) return true;
  }
  return false;
}

/**
 * [C148] A camp monster m took mech `owner` as its target after a hit: its living camp mates without a target (not walking
 * home, not calmed) take that shooter too - the whole camp answers a shot from afar, as it does a mech walking in.
 */
function campAlert(sim, m, owner) {
  const J = sim.jungle;
  const e = J.camps[m.camp];
  const list = sim.monsters.list;
  const o = sim.mechs[owner];
  for (let j = 0; j < e.count; j++) {
    const g = e.first + j;
    if (J.live[g] === 0) continue;
    const q = list[J.slot[g]];
    if (q === m || q.id !== J.mid[g] || !q.alive || q.target >= 0 || q.homing || q.calm > 0) continue;
    const dx = o.x - q.x, dz = o.z - q.z;
    takeTarget(q, owner, Math.sqrt(dx * dx + dz * dz)); q.direct = false; clearRing(q); q.thinkTimer = 0;
    q.homeBest = -1; q.homeStuck = 0;
  }
}

/** [C125] Chasing: a crumb where it stands once it is crumbStep from the newest crumb (none yet: from its spot) */
function campCrumb(sim, m) {
  const C = sim.jungle.C;
  const n = C.crumbs;
  let lx = m.homeX, lz = m.homeZ;
  if (m.crumbN > 0) {
    const q = (m.crumbHead - 1 + n) % n;
    lx = m.crumbs[2 * q]; lz = m.crumbs[2 * q + 1];
  }
  const dx = m.x - lx, dz = m.z - lz;
  if (dx * dx + dz * dz < C.crumbStep * C.crumbStep) return;
  m.crumbs[2 * m.crumbHead] = m.x;
  m.crumbs[2 * m.crumbHead + 1] = m.z;
  m.crumbHead = (m.crumbHead + 1) % n;
  if (m.crumbN < n) m.crumbN++;   // full: the oldest crumb is overwritten (its spot is the last goal anyway)
}

/** [C125] No target: back along its crumbs to its spot (full HP there), or stand at its spot */
function walkHome(sim, m, t, dt) {
  const C = sim.jungle.C;
  const n = C.crumbs;
  let gx = m.homeX, gz = m.homeZ;
  if (m.crumbN > 0) {
    const q = (m.crumbHead - 1 + n) % n;
    gx = m.crumbs[2 * q]; gz = m.crumbs[2 * q + 1];
  }
  const dx = gx - m.x, dz = gz - m.z;
  const d = Math.sqrt(dx * dx + dz * dz);
  if (d <= C.homeArrive) {
    if (m.crumbN > 0) { popCrumb(m, n); return; }
    // back at its spot: reset - from the leash at once, else only after calmSeconds without a hit ([C125 review]: before,
    // every tick - a hit from beyond loseRange healed on the next tick)
    if (m.hp < m.maxHp && (m.homing || m.hitTick < 0 || sim.tick - m.hitTick >= sim.jungle.calmTicks)) m.hp = m.maxHp;
    m.homing = false;
    m.homeBest = -1;
    m.homeStuck = 0;
    return;
  }
  if (m.homeBest < 0 || d < m.homeBest - C.returnProgress) {
    m.homeBest = d;
    m.homeStuck = 0;
  } else {
    m.homeStuck += dt;
    if (m.homeStuck >= C.returnStuckSeconds) {   // stuck (another monster, a mech in the way): next crumb / its spot
      if (m.crumbN > 0) popCrumb(m, n);
      else { m.x = m.homeX; m.z = m.homeZ; m.homeBest = -1; m.homeStuck = 0; }
      return;
    }
  }
  dir.x = dx / d; dir.z = dz / d;
  stepAlong(m, t, dt);
}

/** [C125] Drops the newest crumb (reached or skipped) */
function popCrumb(m, n) {
  m.crumbHead = (m.crumbHead - 1 + n) % n;
  m.crumbN--;
  m.homeBest = -1;
  m.homeStuck = 0;
}

/** C75: (x, z) on a bunker's sunken hangar floor (barriers.js grounds, not a ramp) - behind its light barriers */
function inHangar(arena, x, z) {
  const gs = arena.grounds;
  if (!gs) return false;
  for (let i = 0; i < gs.length; i++) {
    const g = gs[i];
    if (!g.ramp && x >= g.minX && x <= g.maxX && z >= g.minZ && z <= g.maxZ) return true;
  }
  return false;
}

/**
 * C74, at its think: forget a structure that is gone or farther than aggroLose (at least strike distance), a boss takes
 * the nearest turret within its aggroRange, a ranged monster checks its line of sight to the structure.
 */
function thinkStructure(sim, m, t) {
  const R = sim.rules.defense;
  const list = sim.structures.list;
  if (m.structure >= 0) {
    const s = list[m.structure];
    const keep = Math.max(t.aggroLose, m.radius + t.attack.range + R.coreReachMargin + R.build.blockTouch);
    if (!s.active || distToBox(m.x, m.z, s.box) > keep) m.structure = -1;
  }
  if (m.boss && m.structure < 0 && t.aggroRange > 0) {
    let best = -1, bestD = t.aggroRange;
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      if (!s.active || s.kind !== STRUCTURE_KIND.TURRET) continue;
      const d = distToBox(m.x, m.z, s.box);
      if (d < bestD) { bestD = d; best = i; }
    }
    if (best >= 0) { m.structure = best; clearRing(m); }
  }
  m.structureSight = false;
  if (m.structure >= 0 && t.attack.ranged) {
    const s = list[m.structure];
    const y = m.height * R.muzzleHeightShare;
    const hitAny = castSegment(sim, m.x, y, m.z, s.x, s.h * R.aimHeightShare, s.z, TEAM.NONE, losHit);
    m.structureSight = !hitAny || (losHit.surface === SURFACE.OBSTACLE && structureOfObstacle(sim, losHit.index) === s.slot);
  }
}

/**
 * Clear ground from the monster to mech o (d = their distance): a ray at groundRayHeight from the centre and one on each
 * side (groundRaySideShare x radius) through the static world - low walls block it, unlike a line of sight.
 */
function groundClear(sim, m, o, d) {
  if (d <= EPS) return true;
  const R = sim.rules.defense;
  const y = R.groundRayHeight;
  const s = (m.radius * R.groundRaySideShare) / d;
  const px = -(o.z - m.z) * s, pz = (o.x - m.x) * s;   // side offset, perpendicular to the way
  for (let k = -1; k <= 1; k++) {
    if (castSegment(sim, m.x + px * k, y, m.z + pz * k, o.x + px * k, y, o.z + pz * k, TEAM.NONE, losHit)) return false;
  }
  return true;
}

/**
 * Ground distance from the monster at which it strikes the building (melee reach, ranged: next to it); t = its type,
 * R = rules.defense. Exported for dev/defense-sim.js (C48 check)
 */
export function coreReach(m, t, R) {
  return t.attack.ranged ? m.radius + R.nearCoreMargin : m.radius + t.attack.range + R.coreReachMargin;
}

// ------------------------------------------------------------------------------------------------ places round the building
// C36 QA: melee monsters going for the building take a place each on a ring round its box (the nearest free one, at least
// (sum of radii) x coreSlotSpacing from every other claimed place), so late ones walk round the crowd to a free wall
// instead of standing behind the strikers. Ring coordinate s: from the -Z side's -X end along -Z side, the +X corner
// (quarter circle of coreSlotRingRef), +X side, +Z side, -X side and their corners, length ringLength.

/** Length of the ring round building box c (its sides + 4 quarter circles of radius ref) */
function ringLength(c, ref) {
  return 2 * (c.maxX - c.minX) + 2 * (c.maxZ - c.minZ) + 4 * HALF_PI * ref;
}

/** Ring coordinate of the point (x, z) round building box c (by its nearest box point; corners by the angle) */
function ringCoord(c, ref, x, z) {
  const w = c.maxX - c.minX, d = c.maxZ - c.minZ, q = HALF_PI * ref;
  if (z <= c.minZ) {
    if (x > c.maxX) return w + Math.atan2(x - c.maxX, c.minZ - z) * ref;
    if (x < c.minX) return 2 * w + 2 * d + 3 * q + Math.atan2(c.minZ - z, c.minX - x) * ref;
    return x - c.minX;
  }
  if (z >= c.maxZ) {
    if (x > c.maxX) return w + q + d + Math.atan2(z - c.maxZ, x - c.maxX) * ref;
    if (x < c.minX) return 2 * w + 2 * q + d + Math.atan2(c.minX - x, z - c.maxZ) * ref;
    return w + 2 * q + d + (c.maxX - x);
  }
  if (x >= c.maxX) return w + q + (z - c.minZ);
  if (x <= c.minX) return 2 * w + 3 * q + d + (c.maxZ - z);
  // inside the box (the obstacle push moves it out): by the nearest side
  const dn = z - c.minZ, ds = c.maxZ - z, de = c.maxX - x, dw = x - c.minX;
  if (dn <= ds && dn <= de && dn <= dw) return x - c.minX;
  if (de <= ds && de <= dw) return w + q + (z - c.minZ);
  if (ds <= dw) return w + 2 * q + d + (c.maxX - x);
  return 2 * w + 3 * q + d + (c.maxZ - z);
}

/** The point at ring coordinate s, `off` metres out from building box c, into out (x, z) */
function ringPoint(c, ref, s, off, out) {
  const w = c.maxX - c.minX, d = c.maxZ - c.minZ, q = HALF_PI * ref;
  const len = 2 * w + 2 * d + 4 * q;
  s -= Math.floor(s / len) * len;
  if (s < w) { out.x = c.minX + s; out.z = c.minZ - off; return; }
  s -= w;
  if (s < q) { const a = s / ref; out.x = c.maxX + Math.sin(a) * off; out.z = c.minZ - Math.cos(a) * off; return; }
  s -= q;
  if (s < d) { out.x = c.maxX + off; out.z = c.minZ + s; return; }
  s -= d;
  if (s < q) { const a = s / ref; out.x = c.maxX + Math.cos(a) * off; out.z = c.maxZ + Math.sin(a) * off; return; }
  s -= q;
  if (s < w) { out.x = c.maxX - s; out.z = c.maxZ + off; return; }
  s -= w;
  if (s < q) { const a = s / ref; out.x = c.minX - Math.sin(a) * off; out.z = c.maxZ + Math.cos(a) * off; return; }
  s -= q;
  if (s < d) { out.x = c.minX - off; out.z = c.maxZ - s; return; }
  s -= d;
  const a = (s < q ? s : q) / ref;
  out.x = c.minX - Math.cos(a) * off; out.z = c.minZ - Math.sin(a) * off;
}

/** Shortest signed way from ring coordinate a to b on a ring of length len */
function ringDelta(a, b, len) {
  const d = b - a;
  return d - Math.round(d / len) * len;
}

/** No other monster's place within (sum of radii) x coreSlotSpacing of ring coordinate s */
function ringFree(sim, m, s, len) {
  const list = sim.monsters.list;
  const k = sim.rules.defense.coreSlotSpacing;
  for (let i = 0; i < list.length; i++) {
    const o = list[i];
    if (o === m || !o.alive || o.ringS < 0) continue;
    const gap = (m.radius + o.radius) * k;
    const ds = ringDelta(s, o.ringS, len);
    if (ds < gap && ds > -gap) return false;
  }
  return true;
}

/** C48: forgets its place round the building and the progress / detour state that goes with it */
function clearRing(m) {
  m.ringS = NO_RING; m.ringBest = 0; m.ringStuck = 0; m.ringBlocked = 0; m.ringOut = 0;
}

/**
 * The nearest free place from ring coordinate sm (in coreSlotStep steps, at most half the ring) into m.ringS: side 0 = both
 * ways (sm itself first), +1 / -1 = only that way round (C48: the other way round a crowd). False = none (ringS unchanged).
 */
function pickPlace(sim, m, sm, len, side) {
  const step = sim.rules.defense.coreSlotStep;
  const n = Math.ceil(len / (2 * step));
  for (let k = side === 0 ? 0 : 1; k <= n; k++) {
    let s;
    if (side >= 0) {
      s = sm + k * step;
      s -= Math.floor(s / len) * len;
      if (ringFree(sim, m, s, len)) { m.ringS = s; return true; }
    }
    if (side <= 0 && k > 0) {
      s = sm - k * step;
      s -= Math.floor(s / len) * len;
      if (ringFree(sim, m, s, len)) { m.ringS = s; return true; }
    }
  }
  return false;
}

/**
 * C48: how far out (centre from the wall) m goes round the crowd: its radius + coreSlotDetourGap beyond the outer edge of
 * every monster holding a place between it and its own (ring window widened by the two radii; monsters going round
 * themselves do not count), at least the front row, at most coreSlotDetourMax
 */
function detourOffset(sim, m, sm, len) {
  const R = sim.rules.defense;
  const c = sim.core;
  const list = sim.monsters.list;
  const ds = ringDelta(sm, m.ringS, len);
  const lo = ds < 0 ? ds : 0, hi = ds > 0 ? ds : 0;
  let out = m.radius + R.coreSlotGap;
  for (let i = 0; i < list.length; i++) {
    const o = list[i];
    if (o === m || !o.alive || o.ringS < 0 || o.ringOut > 0) continue;
    const w = m.radius + o.radius;
    const dd = ringDelta(sm, o.ringS, len);
    if (dd < lo - w || dd > hi + w) continue;
    const e = distToBox(o.x, o.z, c) + o.radius + m.radius + R.coreSlotDetourGap;
    if (e > out) out = e;
  }
  return out < R.coreSlotDetourMax ? out : R.coreSlotDetourMax;
}

/**
 * At its think (target = the building): a walking melee monster near the building keeps its place while it is free, else
 * takes the nearest free one from where it stands (searched both ways in coreSlotStep steps; a full ring = straight in).
 * Farther away it holds none; a striking one keeps the place it strikes from.
 * C48 (verify-c36 point 4): one that gets no coreSlotProgress closer to its place for coreSlotStuckSeconds is blocked (e.g.
 * brutes striking from 12-13 m stand between it and the wall): it goes to its place round the outside of the crowd
 * (ringOut, detourOffset); blocked again: a free place the other way round the building (alternating), still outside.
 */
function thinkRing(sim, m, t) {
  if (t.attack.ranged) return;
  if (m.state !== MONSTER_STATE.WALK) { m.ringStuck = 0; m.ringOut = 0; return; }
  const R = sim.rules.defense;
  const c = sim.core;
  const reach = coreReach(m, t, R);
  // C48: once blocked it walks round the crowd farther out (up to coreSlotDetourMax) and keeps its place on the way back in
  const band = (m.ringBlocked > 0 && R.coreSlotDetourMax > reach ? R.coreSlotDetourMax : reach) + R.coreSlotBand;
  const dBox = c.alive ? distToBox(m.x, m.z, c) : 0;
  if (!c.alive || dBox > band) { clearRing(m); return; }
  const ref = R.coreSlotRingRef;
  const len = ringLength(c, ref);
  const sm = ringCoord(c, ref, m.x, m.z);
  let fresh = false;   // a new place: progress is measured to it from here on (the time without progress goes on)
  if (m.ringS < 0) {
    clearRing(m);
    if (!pickPlace(sim, m, sm, len, 0)) m.ringS = sm;
    fresh = true;
  } else if (!ringFree(sim, m, m.ringS, len)) {
    if (!pickPlace(sim, m, sm, len, 0)) m.ringS = sm;
    fresh = true;
  }
  // C48: progress to the place (its front-row point)
  ringPoint(c, ref, m.ringS, m.radius + R.coreSlotGap, goal);
  let gx = goal.x - m.x, gz = goal.z - m.z;
  const d = Math.sqrt(gx * gx + gz * gz);
  if (dBox <= reach || d < m.ringBest - R.coreSlotProgress) { m.ringBest = d; m.ringStuck = 0; }
  else {
    if (fresh) m.ringBest = d;
    m.ringStuck += R.thinkSeconds;
    if (m.ringStuck >= R.coreSlotStuckSeconds) {   // blocked
      m.ringStuck = 0;
      m.ringBlocked++;
      if (m.ringBlocked > 1) {   // round the outside did not help either: a free place the other way round
        const ds = ringDelta(sm, m.ringS, len);
        const arrive = R.coreSlotDetourArrive;
        const side = ds > arrive ? -1 : ds < -arrive ? 1 : ((m.ringBlocked & 1) === 0 ? 1 : -1);
        pickPlace(sim, m, sm, len, side);
        ringPoint(c, ref, m.ringS, m.radius + R.coreSlotGap, goal);
        gx = goal.x - m.x; gz = goal.z - m.z;
        m.ringBest = Math.sqrt(gx * gx + gz * gz);
      } else m.ringBest = d;
      m.ringOut = R.coreSlotDetourMax;   // > 0 = round the outside (detourOffset below sets the distance)
    }
  }
  if (m.ringOut > 0) m.ringOut = detourOffset(sim, m, sm, len);
}

/**
 * Heading to its place: a point at most coreSlotLead ahead along the ring, in the front row (radius + coreSlotGap out).
 * C48: going round the crowd (ringOut > 0) the point lies ringOut out until it is within coreSlotDetourArrive of its place
 * along the ring, then it turns in (front row again).
 */
function ringDirection(sim, m, out) {
  const R = sim.rules.defense;
  const c = sim.core;
  const ref = R.coreSlotRingRef;
  const sm = ringCoord(c, ref, m.x, m.z);
  const ds = ringDelta(sm, m.ringS, ringLength(c, ref));
  if (m.ringOut > 0 && ds <= R.coreSlotDetourArrive && ds >= -R.coreSlotDetourArrive) m.ringOut = 0;
  const lead = R.coreSlotLead;
  ringPoint(c, ref, sm + (ds > lead ? lead : ds < -lead ? -lead : ds), m.ringOut > 0 ? m.ringOut : m.radius + R.coreSlotGap,
    goal);
  const dx = goal.x - m.x, dz = goal.z - m.z;
  const l = Math.sqrt(dx * dx + dz * dz);
  if (l > EPS) { out.x = dx / l; out.z = dz / l; } else flowDirection(sim.world.defense.flow, m.x, m.z, out);
}

/** Walks towards its target; starts the wind-up once in reach */
function walk(sim, m, t, dt) {
  const at = t.attack;
  const R = sim.rules.defense;
  const flow = sim.world.defense.flow;
  const core = sim.core;
  if (m.structure >= 0 && walkStructure(sim, m, t, dt)) return;   // C74: a structure it goes for
  if (m.camp >= 0 && m.target < 0) { walkHome(sim, m, t, dt); return; }   // [C125] jungle: back to / at its spot
  if (m.target >= 0) {
    const o = sim.mechs[m.target];
    const ox = o.x - m.x, oz = o.z - m.z;
    const d = Math.sqrt(ox * ox + oz * oz);
    const reach = at.ranged ? at.range * R.rangedStopShare : m.radius + sim.rules.mech.radius + at.range;
    // C74 review V2: a melee monster with a structure between it and its mech goes for the structure (a wall covers)
    if (d <= reach && !at.ranged && sim.structures) {
      const sw = structureInWay(sim, m.x, m.z, o.x, o.z, 0);
      if (sw >= 0) { m.structure = sw; if (walkStructure(sim, m, t, dt)) return; }
    }
    if (d <= reach && (m.sight || !at.ranged)) { startWindup(sim, m, t, m.target); return; }
    // next to the building with the mech out of reach: the building gets the strike ([C105] none in Monster Hunter)
    if (core && core.alive && distToBox(m.x, m.z, core) <= coreReach(m, t, R)) { startWindup(sim, m, t, TARGET_CORE); return; }
    if (m.direct || !mechFlowDirection(sim.monsters.mechFlow, m.target, m.x, m.z, dir)) {
      if (d > EPS) { dir.x = ox / d; dir.z = oz / d; } else flowDirection(flow, m.x, m.z, dir);
    }
  } else if (!core) {
    // [C105] Monster Hunter with no living mech: to the arena's centre (the flow field's goal), there it waits
    if (distToBox(m.x, m.z, sim.world.defense.goal) <= m.radius) return;
    flowDirection(flow, m.x, m.z, dir);
  } else {
    const reach = at.ranged ? at.range * R.rangedStopShare : coreReach(m, t, R);
    if (core.alive && distToBox(m.x, m.z, core) <= reach) {
      if (!at.ranged) {   // it strikes from here: its place now (C48: arrived, no detour / block count any more)
        m.ringS = ringCoord(core, R.coreSlotRingRef, m.x, m.z);
        m.ringOut = 0; m.ringStuck = 0; m.ringBlocked = 0;
      }
      startWindup(sim, m, t, TARGET_CORE);
      return;
    }
    if (m.ringS >= 0 && core.alive) ringDirection(sim, m, dir);   // C36 QA: to its free place round the building
    else flowDirection(flow, m.x, m.z, dir);
  }
  if (blockedByStructure(sim, m, t)) return;   // C74: a structure in its way gets the strike
  stepAlong(m, t, dt);
}

/** Turns towards dir and walks one step along it ([C107] speed: a sprint of the Monster Hunter agility) */
function stepAlong(m, t, dt, speed = m.speed) {
  m.yaw = approachAngle(m.yaw, yawOf(dir.x, dir.z), t.turnRate * dt);
  const step = speed * dt;
  m.x += dir.x * step;
  m.z += dir.z * step;
}

/**
 * C74: a walking melee monster whose way (dir) runs into a structure - its edge within build.blockTouch of the box, the
 * way within acos(build.blockCos) of the box's nearest point - takes it and starts the wind-up. Ranged ones never.
 */
function blockedByStructure(sim, m, t) {
  const st = sim.structures;
  if (!st || st.active === 0 || t.attack.ranged) return false;
  const B = sim.rules.defense.build;
  const touch = m.radius + B.blockTouch;
  const list = st.list;
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    if (!s.active) continue;
    const b = s.box;
    const px = m.x < b.minX ? b.minX : m.x > b.maxX ? b.maxX : m.x;
    const pz = m.z < b.minZ ? b.minZ : m.z > b.maxZ ? b.maxZ : m.z;
    const dx = px - m.x, dz = pz - m.z;
    const d = Math.sqrt(dx * dx + dz * dz);
    if (d > touch) continue;
    if (d > EPS && (dx * dir.x + dz * dir.z) / d < B.blockCos) continue;
    m.structure = i;
    startWindup(sim, m, t, TARGET_STRUCTURE);
    return true;
  }
  return false;
}

/**
 * C74: going for structure m.structure: in reach (melee: its edge within attack range; ranged: within range x
 * rangedStopShare with a line of sight) the wind-up starts, else it walks straight at the box's nearest point (a
 * structure in the way gets the strike first). False = the structure is gone (walk on as usual).
 */
function walkStructure(sim, m, t, dt) {
  const s = sim.structures.list[m.structure];
  if (!s.active) { m.structure = -1; return false; }
  const at = t.attack;
  // C74 review D10: a ranged one without a line of sight lets the structure go (walking straight at it would push it
  // into another wall); a turret that hits it again gives it back (damageMonster)
  if (at.ranged && !m.structureSight) { m.structure = -1; return false; }
  const R = sim.rules.defense;
  const b = s.box;
  const px = m.x < b.minX ? b.minX : m.x > b.maxX ? b.maxX : m.x;
  const pz = m.z < b.minZ ? b.minZ : m.z > b.maxZ ? b.maxZ : m.z;
  const dx = px - m.x, dz = pz - m.z;
  const d = Math.sqrt(dx * dx + dz * dz);
  if (at.ranged ? d <= at.range * R.rangedStopShare && m.structureSight : d <= m.radius + at.range + R.coreReachMargin) {
    startWindup(sim, m, t, TARGET_STRUCTURE);
    return true;
  }
  if (d > EPS) { dir.x = dx / d; dir.z = dz / d; } else flowDirection(sim.world.defense.flow, m.x, m.z, dir);
  if (blockedByStructure(sim, m, t)) return true;
  stepAlong(m, t, dt);
  return true;
}

function startWindup(sim, m, t, target) {
  m.state = MONSTER_STATE.WINDUP;
  m.timer = t.attack.windup;
  m.strikeTarget = target;
  const e = sim.events.push(EV.MONSTER_WINDUP, m.slot, target, t.attack.windup, m.x, 0, m.z);
  if (e) e.u = m.id;
}

/** Point the strike aims at: the mech target's position or the nearest point of the building, into dir (x, z) */
function strikePoint(sim, m) {
  if (m.strikeTarget >= 0) {
    const o = sim.mechs[m.strikeTarget];
    dir.x = o.x; dir.z = o.z;
    return;
  }
  if (m.strikeTarget === TARGET_STRUCTURE) {   // C74: the structure's nearest point (gone: where it stands itself)
    const s = m.structure >= 0 ? sim.structures.list[m.structure] : null;
    if (!s || !s.active) { dir.x = m.x; dir.z = m.z; return; }
    const b = s.box;
    dir.x = m.x < b.minX ? b.minX : m.x > b.maxX ? b.maxX : m.x;
    dir.z = m.z < b.minZ ? b.minZ : m.z > b.maxZ ? b.maxZ : m.z;
    return;
  }
  const c = sim.core;
  dir.x = m.x < c.minX ? c.minX : m.x > c.maxX ? c.maxX : m.x;
  dir.z = m.z < c.minZ ? c.minZ : m.z > c.maxZ ? c.maxZ : m.z;
}

function faceStrikeTarget(sim, m, t, dt) {
  strikePoint(sim, m);
  const dx = dir.x - m.x, dz = dir.z - m.z;
  if (dx * dx + dz * dz > EPS) m.yaw = approachAngle(m.yaw, yawOf(dx, dz), t.turnRate * dt);
}

/** Inside the arc in front of the monster (cos of the bearing off its front >= arcCos) */
function inArc(m, dx, dz, d, arcCos) {
  if (d <= EPS) return true;
  return (-Math.sin(m.yaw) * dx - Math.cos(m.yaw) * dz) / d >= arcCos;
}

/** The end of the wind-up: melee strike or projectile, then the 'attack' pose */
function strike(sim, m, t) {
  const at = t.attack;
  const R = sim.rules.defense;
  m.state = MONSTER_STATE.ATTACK;
  m.timer = R.strikeSeconds;
  if (at.ranged) { fire(sim, m, t); return; }
  const mechR = sim.rules.mech.radius;
  const hy = m.height * R.muzzleHeightShare;
  const reach = m.radius + mechR + at.range;
  const mechs = sim.mechs;
  let hits = 0;
  for (let i = 0; i < mechs.length; i++) {
    if (!at.area && i !== m.strikeTarget) continue;
    const o = mechs[i];
    if (!o.alive) continue;
    const dx = o.x - m.x, dz = o.z - m.z;
    const d = Math.sqrt(dx * dx + dz * dz);
    if (d > reach || !inArc(m, dx, dz, d, at.arcCos)) continue;
    if (o.alt > m.height + R.strikeReachUp) continue;   // [C86 review] too high (a jump, a roof): alt 0 never skips
    if (sim.structures && structureInWay(sim, m.x, m.z, o.x, o.z, 0) >= 0) continue;   // C74 review V2: a wall covers it
    const k = d > EPS ? mechR / d : 0;   // the hit lands on the mech's near side
    const hx = o.x - dx * k, hz = o.z - dz * k;
    const res = damageMechByMonster(sim, o, m.damage, at.shieldDrain, m.slot, m.x, m.z, hx, hy, hz);
    if (res === MONSTER_HIT.NONE) continue;
    hits++;
    const e = sim.events.push(EV.MONSTER_ATTACK, m.slot, i, res === MONSTER_HIT.HIT ? m.damage : 0, hx, hy, hz);
    if (e) { e.d = res >= 0 ? res : -1; e.u = m.id; if (res >= 0) e.f |= EV_FLAG.BLOCKED; }
  }
  const core = sim.core;
  if ((at.area || m.strikeTarget === TARGET_CORE) && core && core.alive) {   // [C105] no building in Monster Hunter
    const px = m.x < core.minX ? core.minX : m.x > core.maxX ? core.maxX : m.x;
    const pz = m.z < core.minZ ? core.minZ : m.z > core.maxZ ? core.maxZ : m.z;
    const dx = px - m.x, dz = pz - m.z;
    const d = Math.sqrt(dx * dx + dz * dz);
    if (d <= m.radius + at.range + R.coreReachMargin && inArc(m, dx, dz, d, at.arcCos)) {
      hits++;
      damageCore(sim, m.damage, m.slot, px, hy, pz);
      const e = sim.events.push(EV.MONSTER_ATTACK, m.slot, TARGET_CORE, m.damage, px, hy, pz);
      if (e) e.u = m.id;
    }
  }
  const st = sim.structures;   // C74: its structure (area strikes: every structure in reach)
  if (st && st.active > 0 && (at.area || m.strikeTarget === TARGET_STRUCTURE)) {
    const list = st.list;
    const sreach = m.radius + at.range + R.coreReachMargin;
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      if (!s.active || (!at.area && i !== m.structure)) continue;
      const b = s.box;
      const px = m.x < b.minX ? b.minX : m.x > b.maxX ? b.maxX : m.x;
      const pz = m.z < b.minZ ? b.minZ : m.z > b.maxZ ? b.maxZ : m.z;
      const dx = px - m.x, dz = pz - m.z;
      const d = Math.sqrt(dx * dx + dz * dz);
      if (d > sreach || !inArc(m, dx, dz, d, at.arcCos)) continue;
      const sy = hy < s.h ? hy : s.h;
      hits++;
      const e = sim.events.push(EV.MONSTER_ATTACK, m.slot, TARGET_STRUCTURE, m.damage, px, sy, pz);
      if (e) { e.d = i; e.u = m.id; }
      damageStructure(sim, i, m.damage, m.slot, px, sy, pz);
    }
  }
  if (hits === 0) {   // the target stepped away: a whiff in front of it
    const e = sim.events.push(EV.MONSTER_ATTACK, m.slot, WHIFF, 0,
      m.x - Math.sin(m.yaw) * m.radius, hy, m.z - Math.cos(m.yaw) * m.radius);
    if (e) e.u = m.id;
  }
}

/**
 * Acid / plasma: a projectile from the muzzle at the target's centre (mech core / the building's nearest face). [C107] at /
 * damage = a Monster Hunter ranged attack and its damage (Defense: the type's one attack, m.damage); returns the
 * MONSTER_FIRE event (or null)
 */
function fire(sim, m, t, at = t.attack, damage = m.damage) {
  const R = sim.rules.defense;
  const fwd = m.radius * R.muzzleForwardShare;
  const mx = m.x - Math.sin(m.yaw) * fwd, my = m.height * R.muzzleHeightShare, mz = m.z - Math.cos(m.yaw) * fwd;
  let tx, ty, tz;
  if (m.strikeTarget >= 0) {
    const o = sim.mechs[m.strikeTarget];
    if (!o.alive) {
      const e = sim.events.push(EV.MONSTER_ATTACK, m.slot, WHIFF, 0, mx, my, mz);
      if (e) e.u = m.id;
      return;
    }
    tx = o.x; ty = o.def.aimY + o.alt; tz = o.z;   // [C86] a jumping mech / one on a roof
  } else if (m.strikeTarget === TARGET_STRUCTURE) {   // C74: the structure's centre (gone: a whiff)
    const s = m.structure >= 0 ? sim.structures.list[m.structure] : null;
    if (!s || !s.active) {
      const e = sim.events.push(EV.MONSTER_ATTACK, m.slot, WHIFF, 0, mx, my, mz);
      if (e) e.u = m.id;
      return;
    }
    tx = s.x; ty = s.h * R.aimHeightShare; tz = s.z;
  } else {
    strikePoint(sim, m);
    tx = dir.x; ty = (sim.core ? sim.core.h : m.height) * R.aimHeightShare; tz = dir.z;   // [C105] no building in Monster Hunter
  }
  let dx = tx - mx, dy = ty - my, dz = tz - mz;
  const l = Math.sqrt(dx * dx + dy * dy + dz * dz);
  if (l < EPS) return;
  const v = at.projectileSpeed / l;
  dx *= v; dy *= v; dz *= v;
  const kind = WEAPON_KIND[at.kind];
  const p = sim.projectiles.spawn(mx, my, mz, dx, dy, dz, at.life, TEAM.MONSTERS, -1, damage, kind);
  if (p) {
    p.drain = at.shieldDrain;
    p.dmgKind = sim.world.damage.projectileKind[kind];   // C83: balance.damage.kindByWeaponType (acid / plasma)
  }
  const e = sim.events.push(EV.MONSTER_FIRE, m.slot, kind, 0, mx, my, mz);
  if (e) e.u = m.id;
  return e;
}

/**
 * Obstacles (the building too), other monsters (spacing), mechs (light monsters give way: melee ones keep their strike
 * distance - mechGapMargin, C31 QA, so monsters pushed from behind never end up under the cockpit consoles), the edge
 */
function collide(sim, m, t) {
  const r = m.radius;
  const R = sim.rules.defense;
  pushOutOfObstacles(sim.world.arena, m, r, sim.rules.sim.gridCollideMargin);   // [C138 QA] grid; = the loop over obstacles
  collideBarriers(sim.world.arena, m, TEAM.MONSTERS, r);   // C75: the bunker's light barriers are solid for monsters
  separate(sim, m);
  if (!m.heavy) {
    const mechR = sim.rules.mech.radius;
    const gap = t.attack.ranged ? r : Math.max(r, r + t.attack.range * m.scale - R.mechGapMargin);   // [C115] x 1 in Defense
    const mechs = sim.mechs;
    // [C109 QA] a holding monster stands over its knocked-down mech: holdDist centre to centre (never closer)
    const held = m.state === MONSTER_STATE.BITE_HOLD ? m.strikeTarget : -1;
    for (let i = 0; i < mechs.length; i++) {
      const o = mechs[i];
      if (!o.alive) continue;
      if (i === held) pushCircleOutOfCircle(m, Math.max(0, m.holdDist - mechR), o.x, o.z, mechR);
      else pushCircleOutOfCircle(m, gap, o.x, o.z, mechR);
    }
  }
  const lim = sim.world.arena.half - r;
  m.x = m.x < -lim ? -lim : m.x > lim ? lim : m.x;
  m.z = m.z < -lim ? -lim : m.z > lim ? lim : m.z;
}

/**
 * Spacing: moves m out of overlapping living monsters (share per tick; heavy ones do not give way to light ones). C31 QA:
 * an anchored monster (striking / within strike distance of its mech) does not give way to a free one, the free one gives
 * way completely and slides sideways round it (spreadShare, towards the side of its goal), so a crowd surrounds the mech
 * instead of pushing the front monster into it.
 */
function separate(sim, m) {
  const pool = sim.monsters;
  const g = pool.grid;
  const list = pool.list;
  const share = sim.rules.defense.separationShare;
  const spread = sim.rules.defense.spreadShare;
  const span = Math.ceil((m.radius + pool.maxRadius) / g.cell);
  const c0 = cellCoord(g, m.x), r0 = cellCoord(g, m.z);
  const cMin = c0 - span < 0 ? 0 : c0 - span, cMax = c0 + span >= g.cols ? g.cols - 1 : c0 + span;
  const rMin = r0 - span < 0 ? 0 : r0 - span, rMax = r0 + span >= g.cols ? g.cols - 1 : r0 + span;
  for (let r = rMin; r <= rMax; r++) {
    for (let c = cMin; c <= cMax; c++) {
      for (let j = g.head[r * g.cols + c]; j !== NONE; j = g.next[j]) {
        if (j === m.slot) continue;
        const o = list[j];
        if (!o.alive) continue;
        let s = share;
        let slide = false;
        if (m.anchor !== o.anchor) {
          if (m.anchor) continue;   // anchored: holds its place
          s = 1; slide = true;      // free behind an anchored one: gives way and goes round it
        } else if (o.heavy && !m.heavy) s = 1;
        else if (m.heavy && !o.heavy) continue;
        const dx = m.x - o.x, dz = m.z - o.z;
        const min = m.radius + o.radius;
        const d2 = dx * dx + dz * dz;
        if (d2 >= min * min) continue;
        if (d2 > EPS) {
          const d = Math.sqrt(d2);
          const nx = dx / d, nz = dz / d;
          const push = (min - d) * s;
          m.x += nx * push;
          m.z += nz * push;
          if (slide) slideRound(sim, m, o, nx, nz, (min - d) * spread);
        } else {
          m.x += (m.slot < j ? -min : min) * s;   // exactly on top: a fixed direction by slot order
        }
      }
    }
  }
}

/**
 * Free monster m pressed against anchored monster o (n = unit o -> m): slides `amount` sideways round o, towards the side
 * of m's goal (its mech target / its place round the building / the building); right behind o (no side) by slot order,
 * so a queue fans out both ways
 */
function slideRound(sim, m, o, nx, nz, amount) {
  if (!(amount > 0)) return;
  let px, pz;
  if (m.target >= 0) { const g = sim.mechs[m.target]; px = g.x; pz = g.z; } else if (m.ringS >= 0) {   // C36 QA: its place
    const R = sim.rules.defense;   // C48: going round the crowd: its place on the outer ring (passes the crowd outside)
    ringPoint(sim.core, R.coreSlotRingRef, m.ringS, m.ringOut > 0 ? m.ringOut : m.radius + R.coreSlotGap, goal);
    px = goal.x; pz = goal.z;
  } else { const c = sim.core ?? sim.world.defense.goal; px = c.x; pz = c.z; }   // [C105] Monster Hunter: the centre
  const gx = px - o.x, gz = pz - o.z;
  const cross = nx * gz - nz * gx;   // > 0: the goal lies counter-clockwise from the direction o -> m
  const gl = Math.sqrt(gx * gx + gz * gz);
  const side = Math.abs(cross) > SLIDE_EPS * gl ? (cross > 0 ? 1 : -1) : ((m.slot & 1) === 0 ? 1 : -1);
  m.x += -nz * side * amount;
  m.z += nx * side * amount;
}

// ------------------------------------------------------------------------------------------------ [C107] Monster Hunter attacks

/**
 * [C107] One tick of a Monster Hunter monster (type.hunt; see the C107 note at the top). Cooldowns run in every state;
 * the think (target, line of sight, attack choice, dodge) at rules.defense.thinkSeconds as for every monster.
 */
function stepHunter(sim, m, t, dt) {
  const R = sim.rules.defense;
  const cool = m.cool;
  for (let k = 0; k < t.attacks.length; k++) {
    if (cool[k] > 0) { cool[k] -= dt; if (cool[k] <= TIMER_SNAP) cool[k] = 0; }
  }
  if (m.dodgeCool > 0) { m.dodgeCool -= dt; if (m.dodgeCool <= TIMER_SNAP) m.dodgeCool = 0; }
  // [C112] signature in use (data enabled / the dev switch); off = false: everything below as before C112
  const sigOn = sim.world.defense.sigOn && sigActive(sim.world.defense, t);
  if (sigOn) sigCooldown(m, dt);
  if (m.target >= 0 && !sim.mechs[m.target].alive) { m.target = TARGET_CORE; m.direct = false; m.sight = false; }
  m.thinkTimer -= dt;
  if (m.thinkTimer <= 0) {
    m.thinkTimer += R.thinkSeconds;
    thinkHunt(sim, m, t);
    if (m.state === MONSTER_STATE.WALK && m.dodgeT <= 0 && !(sigOn && sigThink(sim, m, t))) {
      // hit: maybe a dodge first; else an attack; else maybe a dodge by chance (near its mech)
      if (!(m.dodgeWant && rollDodge(sim, m, t, true)) && !chooseAttack(sim, m, t)) rollDodge(sim, m, t, false);
    }
    m.dodgeWant = false;
  }
  if (sigBody(m)) {   // [C112] the body's signature move instead of its state's step
    stepSignature(sim, m, t, dt);
    m.anchor = m.alive && m.state !== MONSTER_STATE.WALK;
    if (m.alive && !sigHidden(m) && m.sig !== SIG.ROLL && m.sig !== SIG.DIVE_SINK) collide(sim, m, t);
    return;
  }
  if (sigOn && t.sig.kind === SIG_KIND.TWIN_HEADS) stepHeads(sim, m, t, dt);   // [C112] the second head (any state)
  switch (m.state) {
    case MONSTER_STATE.EMERGE:
      stepEmerge(sim, m, t, dt);
      break;
    case MONSTER_STATE.WALK:
      walkHunter(sim, m, t, dt);
      break;
    case MONSTER_STATE.WINDUP:
      faceStrikeTarget(sim, m, t, dt);
      m.timer -= dt;
      if (m.timer <= 0) huntStrike(sim, m, t);
      break;
    case MONSTER_STATE.ATTACK: {
      const at = huntAtk(sim.world.defense, t.attacks[m.atk]);   // [C113] off: the attack itself
      if (at.rsig && at.rsig.kind === RSIG.BEAM && at !== t.attacks[m.atk]) stepBeam(sim, m, at, dt);   // [C113] the beam fires
      m.timer -= dt;
      if (m.timer <= 0) {
        if (at.rsig && at.rsig.kind === RSIG.BEAM && at !== t.attacks[m.atk]) endBeam(sim, m);
        m.state = MONSTER_STATE.RECOVER; m.timer = at.recover;
      }
      break;
    }
    case MONSTER_STATE.LEAP:
      stepLeap(sim, m, t, dt);
      break;
    case MONSTER_STATE.RECOVER:
      m.timer -= dt;
      if (m.timer <= 0) { m.state = MONSTER_STATE.WALK; m.timer = 0; m.atk = -1; }
      break;
    case MONSTER_STATE.BITE_HOLD:   // [C109] holds its knocked-down mech and bites it
      stepHold(sim, m, t, dt);
      break;
    default: break;
  }
  m.anchor = m.alive && (m.state !== MONSTER_STATE.WALK || inStrikeDistance(sim, m, t));
  if (m.state !== MONSTER_STATE.LEAP) collide(sim, m, t);   // in the air: over everything (lands out of obstacles)
}

/** Ground gap between monster m and mech o (edge to edge; negative = overlapping) */
function edgeTo(sim, m, o) {
  const dx = o.x - m.x, dz = o.z - m.z;
  return Math.sqrt(dx * dx + dz * dz) - m.radius - sim.rules.mech.radius;
}

/** Attack k of type t may start now at the gap `edge`: cooldown over, inside its window, ranged only with a line of sight */
function attackReady(m, t, k, edge, def) {
  const a = def ? huntAtk(def, t.attacks[k]) : t.attacks[k];   // [C113] a ranged signature's window / weight; over = no sight
  const s = reachScale(m, a);   // [C115] its window by its size
  return m.cool[k] <= 0 && a.weight > 0 && edge >= a.minRange * s && edge <= a.maxRange * s && (!a.ranged || m.sight || a.over === true);
}

/** Any attack ready at the gap `edge` (the monster waits for a cooldown otherwise: it circles) */
function anyReady(m, t, edge, def) {
  for (let k = 0; k < t.attacks.length; k++) if (attackReady(m, t, k, edge, def)) return true;
  return false;
}

/** At its think in WALK: a weighted pick (sim.rng) among the ready attacks -> its wind-up. False = none ready */
function chooseAttack(sim, m, t) {
  if (m.target < 0) return false;
  const o = sim.mechs[m.target];
  if (!o.alive) return false;
  const edge = edgeTo(sim, m, o);
  const list = t.attacks;
  let total = 0;
  const def = sim.world.defense;   // [C113] a ranged signature in use: its window, sight rule and weight
  for (let k = 0; k < list.length; k++) if (attackReady(m, t, k, edge, def)) total += huntAtk(def, list[k]).weight;
  const sw = t.sig ? sigWeight(sim, m, t, o, edge) : 0;   // [C112] the signature as one more pick (0 = off / not ready)
  total += sw;
  if (!(total > 0)) return false;
  let roll = sim.rng.next() * total;
  let pick = -1;
  for (let k = 0; k < list.length; k++) {
    if (!attackReady(m, t, k, edge, def)) continue;
    pick = k;
    roll -= huntAtk(def, list[k]).weight;
    if (roll < 0) break;
  }
  if (sw > 0 && (roll >= 0 || pick < 0)) { startSignature(sim, m, t, o); return true; }   // [C112] the last share of the roll
  startHuntWindup(sim, m, t, pick);
  return true;
}

function startHuntWindup(sim, m, t, k) {
  const at = huntAtk(sim.world.defense, t.attacks[k]);   // [C113] a ranged signature's own wind-up (the beam's charge)
  m.state = MONSTER_STATE.WINDUP;
  m.timer = at.windup;
  m.atk = k;
  m.strikeTarget = m.target;
  m.dodgeWant = false;
  const e = sim.events.push(EV.MONSTER_WINDUP, m.slot, m.target, at.windup, m.x, 0, m.z);
  if (e) { e.u = m.id; e.d = k; }   // d = which attack: the view shows its wind-up (crouch of a leap ...)
}

/** The end of the wind-up: the attack's cooldown starts; bite / projectile ('attack' pose), or the leap's take-off */
function huntStrike(sim, m, t) {
  const at = huntAtk(sim.world.defense, t.attacks[m.atk]);   // [C113] off: the attack itself
  m.cool[m.atk] = scaledCool(sim, m, at.cooldown);   // [C134] x its coolMul (the pace of its order)
  if (at.hunt === HUNT_ATTACK.LEAP) { takeOff(sim, m, t, at); return; }
  m.state = MONSTER_STATE.ATTACK;
  m.timer = sim.rules.defense.strikeSeconds;
  const damage = at.damage * m.dmgMul * m.atkNorm;   // [C115] atkNorm: the wave's strength (1 without waves.scale)
  if (at !== t.attacks[m.atk]) { m.timer = rangedStrike(sim, m, t, at, damage); return; }   // [C113] the ranged signature
  if (at.ranged) {
    const e = fire(sim, m, t, at, damage);
    if (e) e.d = m.atk;   // C112 hook: which ranged attack (its data effect)
    return;
  }
  bite(sim, m, at, damage);
}

/** Bite: its strike target only, within maxRange + biteReachSlack (edge to edge) and the attack's arc in front */
function bite(sim, m, at, damage) {
  const R = sim.rules.defense;
  const mechR = sim.rules.mech.radius;
  const i = m.strikeTarget;
  const o = i >= 0 ? sim.mechs[i] : null;
  if (o && o.alive) {
    const dx = o.x - m.x, dz = o.z - m.z;
    const d = Math.sqrt(dx * dx + dz * dz);
    const reach = m.radius + mechR + at.maxRange * m.scale + R.hunter.attacks.biteReachSlack;   // [C115] x its size
    if (d <= reach && inArc(m, dx, dz, d, at.arcCos) && !(o.alt > m.height + R.strikeReachUp)) {
      const k = d > EPS ? mechR / d : 0;   // on the mech's near side, at its aim height
      const hx = o.x - dx * k, hz = o.z - dz * k, hy = feetOf(sim.world.arena, o) + o.def.aimY;
      const res = damageMechByMonster(sim, o, damage, at.shieldDrain, m.slot, m.x, m.z, hx, hy, hz);
      if (res !== MONSTER_HIT.NONE) { huntHit(sim, m, at, o, res, damage, hx, hy, hz); return; }
    }
  }
  const e = sim.events.push(EV.MONSTER_ATTACK, m.slot, WHIFF, 0,   // the mech stepped away: a bite into the air
    m.x - Math.sin(m.yaw) * m.radius, m.height * R.muzzleHeightShare, m.z - Math.cos(m.yaw) * m.radius);
  if (e) e.u = m.id;
}

/**
 * A bite / landing reached mech o (res = damageMechByMonster's result, not NONE): MONSTER_ATTACK with the C108 hook bits
 * in v (HUNT_HOOK). Block C108 adds the knock-down roll here (pin, not MELEE, not SHIELD). Returns the bits.
 */
function huntHit(sim, m, at, o, res, damage, hx, hy, hz, extra = 0) {
  let bits = hookBits(sim, o, at, res) | extra;   // [C112] extra: HUNT_HOOK_HEAD2 (the second head)
  const e = sim.events.push(EV.MONSTER_ATTACK, m.slot, o.index, res === MONSTER_HIT.HIT ? damage : 0, hx, hy, hz);
  if (e) {
    e.d = res >= 0 ? res : -1; e.u = m.id; e.v = bits;
    if (res >= 0) e.f |= EV_FLAG.BLOCKED;
  }
  // [C109] the knock-down roll: a pin attack on a mech that neither struck in melee nor held its shield raised (a passive
  // C8 shield does not protect), not evaded, while the monster holds nobody (rng only then: Defense never rolls)
  if ((bits & HUNT_HOOK.PIN) !== 0 && (bits & (HUNT_HOOK.MELEE | HUNT_HOOK.RAISED)) === 0 && res !== MONSTER_HIT.EVADED
    && canPin(sim, m, o) && sim.rng.next() < sim.world.defense.pin.chance) {
    pinMech(sim, m, o, at);
    bits |= HUNT_HOOK.PINNED;
    if (e) e.v = bits;
  }
  return bits;
}

/** [C107] C108 hook bits of a hit on mech o (HUNT_HOOK) */
function hookBits(sim, o, at, res) {
  let bits = 0;
  if (at.pin) bits |= HUNT_HOOK.PIN;
  if (at.hunt === HUNT_ATTACK.LEAP) bits |= HUNT_HOOK.LEAP;
  if (res >= 0) bits |= HUNT_HOOK.SHIELD;   // an arm shield covered it (damage.js armShieldCover)
  if (res >= 0 && shieldRaisedAt(sim, o, res)) bits |= HUNT_HOOK.RAISED;   // [C108] ... raised in front of the mech
  if (meleeBusy(sim, o)) bits |= HUNT_HOOK.MELEE;
  return bits;
}

/** Mech o is striking in melee: a melee arm with a blow pending (swingTimer) or fired within meleeHookSeconds */
function meleeBusy(sim, o) {
  const ticks = sim.rules.defense.hunter.attacks.meleeHookSeconds / sim.dt;
  const arms = o.arms;
  for (let i = 0; i < arms.length; i++) {
    const a = arms[i];
    if (a.weapon.kind !== WEAPON_KIND.melee) continue;
    if (a.swingTimer >= 0 || (a.firedTick >= 0 && sim.tick - a.firedTick <= ticks)) return true;
  }
  return false;
}

/**
 * Take-off of a leap: aims where its mech will be (its velocity of the last tick x flight x lead), at most maxRange
 * (edge to edge) away, kept on the island (never into the deep water) and in the arena, and short of the first obstacle
 * taller than the arc (shortenLeap). A landing that would still lie in the deep water (only when it starts there behind
 * a building) is no leap: it walks on (the cooldown is spent).
 */
function takeOff(sim, m, t, at) {
  const arena = sim.world.arena;
  const mechR = sim.rules.mech.radius;
  const o = m.strikeTarget >= 0 ? sim.mechs[m.strikeTarget] : null;
  let tx, tz;
  if (o && o.alive) {
    const ahead = sim.dt > 0 ? (at.flight * at.lead) / sim.dt : 0;
    tx = o.x + (o.x - o.prevX) * ahead; tz = o.z + (o.z - o.prevZ) * ahead;
  } else {   // its mech is gone: straight ahead by the shortest leap
    const f = m.radius + mechR + at.minRange * m.leapScale;   // [C115]
    tx = m.x - Math.sin(m.yaw) * f; tz = m.z - Math.cos(m.yaw) * f;
  }
  let dx = tx - m.x, dz = tz - m.z;
  const d = Math.sqrt(dx * dx + dz * dz);
  const maxD = m.radius + mechR + at.maxRange * m.leapScale;   // [C115] the leap's reach by its size
  if (d > maxD) { dx *= maxD / d; dz *= maxD / d; }
  leapPt.x = m.x + dx; leapPt.z = m.z + dz;
  if (arena.water) clampToIsland(arena, leapPt, m.radius);
  const lim = arena.half - m.radius;
  leapPt.x = leapPt.x < -lim ? -lim : leapPt.x > lim ? lim : leapPt.x;
  leapPt.z = leapPt.z < -lim ? -lim : leapPt.z > lim ? lim : leapPt.z;
  shortenLeap(sim, m, at, leapPt);
  const w = arena.water;
  if (w) {
    const lim2 = deepRadiusAt(w, leapPt.x, leapPt.z) - m.radius;   // [C134] the irregular edge in that direction
    if (leapPt.x * leapPt.x + leapPt.z * leapPt.z > lim2 * lim2 + EPS) {
      m.state = MONSTER_STATE.WALK; m.timer = 0; m.atk = -1;
      return;
    }
  }
  m.leapSX = m.x; m.leapSZ = m.z; m.leapEX = leapPt.x; m.leapEZ = leapPt.z;
  m.leapT = at.flight > EPS ? at.flight : EPS;
  m.state = MONSTER_STATE.LEAP;
  m.timer = m.leapT;
  const fx = leapPt.x - m.x, fz = leapPt.z - m.z;
  if (fx * fx + fz * fz > EPS) m.yaw = yawOf(fx, fz);
  const e = sim.events.push(EV.MONSTER_LEAP, m.slot, m.atk, m.leapT, leapPt.x, 0, leapPt.z);
  if (e) { e.u = m.id; e.d = o && o.alive ? m.strikeTarget : -1; e.v = at.arcHeight * m.scale; }   // [C115] x its size
}

/**
 * Ends planned landing point p short of the first obstacle on the way that the leap cannot clear: every obstacle taller
 * than arcHeight (arcHeight 0 = a lunge: every obstacle), tested as its box grown by the monster's radius, the landing
 * leapStopMargin before it. Boxes the monster already touches are ignored (it leaps away / along them).
 */
function shortenLeap(sim, m, at, p) {
  const obs = sim.world.arena.obstacles;
  const r = m.radius;
  const sx = m.x, sz = m.z;
  const dx = p.x - sx, dz = p.z - sz;
  const len = Math.sqrt(dx * dx + dz * dz);
  if (len < EPS) return;
  let tMin = 2;
  const arc = at.arcHeight * m.scale;   // [C115] a bigger monster leaps higher
  // [C138 QA] only the static boxes near the leap (grid) + the appended ones; min t = the full loop's
  const g = sim.world.arena.obstacleGrid;
  const n = g ? gatherSegment(g, sx, sz, sx + dx, sz + dz, r) : 0;
  const from = g ? g.staticCount : 0;
  const total = n + obs.length - from;
  for (let j = 0; j < total; j++) {
    const o = obs[j < n ? g.found[j] : from + j - n];
    if (arc > 0 && o.maxY <= arc) continue;   // jumps over it
    const minX = o.minX - r, maxX = o.maxX + r, minZ = o.minZ - r, maxZ = o.maxZ + r;
    if (sx >= minX && sx <= maxX && sz >= minZ && sz <= maxZ) continue;
    const te = segmentBoxEntry(sx, sz, dx, dz, minX, minZ, maxX, maxZ);
    if (te >= 0 && te < tMin) tMin = te;
  }
  if (tMin > 1) return;
  const keep = tMin * len - sim.rules.defense.hunter.attacks.leapStopMargin;
  const s = keep > 0 ? keep / len : 0;
  p.x = sx + dx * s; p.z = sz + dz * s;
}

/** Entry t in [0, 1] of the ground segment (x0, z0) + t (dx, dz) into the box, -1 = misses */
function segmentBoxEntry(x0, z0, dx, dz, minX, minZ, maxX, maxZ) {
  let t0 = 0, t1 = 1;
  if (Math.abs(dx) < EPS) { if (x0 < minX || x0 > maxX) return -1; } else {
    let a = (minX - x0) / dx, b = (maxX - x0) / dx;
    if (a > b) { const s = a; a = b; b = s; }
    if (a > t0) t0 = a;
    if (b < t1) t1 = b;
    if (t0 > t1) return -1;
  }
  if (Math.abs(dz) < EPS) { if (z0 < minZ || z0 > maxZ) return -1; } else {
    let a = (minZ - z0) / dz, b = (maxZ - z0) / dz;
    if (a > b) { const s = a; a = b; b = s; }
    if (a > t0) t0 = a;
    if (b < t1) t1 = b;
    if (t0 > t1) return -1;
  }
  return t0;
}

/**
 * In the air: on a straight ground line from the take-off to the landing, y on a parabola arcHeight high (0 = a lunge on
 * the ground). It cannot be stopped (nor stunned), it can be hit (raycast.js: the hit box at y). High up it pushes no mech
 * (heavy only while its feet are below a mech's height: mech.js collideBody reads m.heavy). The landing: land().
 */
function stepLeap(sim, m, t, dt) {
  const at = t.attacks[m.atk];
  m.timer -= dt;
  let p = m.timer <= TIMER_SNAP ? 1 : 1 - m.timer / m.leapT;
  p = p < 0 ? 0 : p > 1 ? 1 : p;
  m.x = m.leapSX + (m.leapEX - m.leapSX) * p;
  m.z = m.leapSZ + (m.leapEZ - m.leapSZ) * p;
  m.y = 4 * at.arcHeight * m.scale * p * (1 - p);   // [C115] x its size (MonstersView.huntPose the same)
  m.heavy = t.heavy && m.y <= sim.rules.mech.height;
  if (p < 1) return;
  m.y = 0; m.timer = 0; m.heavy = t.heavy;
  land(sim, m, at);
  if (m.state !== MONSTER_STATE.LEAP) return;   // [C109] the landing knocked a mech down: it holds it (BITE_HOLD)
  m.state = MONSTER_STATE.RECOVER;
  m.timer = at.recover;
}

/**
 * The landing: every living mech on the ground within radius (+ mech radius) takes damage x (1 - falloff x distance
 * share) through the usual path (evasion, arm shield block, energy shield: damageMechByMonster) and is thrown knockback x
 * the same share away from the centre (x blockedKnockShare when a shield blocked it; not when it evaded) - out of the
 * obstacles, inside the island (knockMech in knockStep steps). A mech whose feet are higher than leapAirTolerance (a C86
 * jump / flight, a roof) is missed. MONSTER_LAND, then one MONSTER_ATTACK per mech reached (C108 hook bits in v).
 */
function land(sim, m, at) {
  const H = sim.rules.defense.hunter.attacks;
  const arena = sim.world.arena;
  const mechR = sim.rules.mech.radius;
  const damage = at.damage * m.dmgMul * m.atkNorm;   // [C115] atkNorm: the wave's strength
  const radius = at.radius * m.scale;                // [C115] the landing circle by its size
  const reach = radius + mechR;
  const step = sim.world.act ? sim.world.act.stepHeight : H.knockStepHeight;
  const e = sim.events.push(EV.MONSTER_LAND, m.slot, m.atk, radius, m.x, 0, m.z);
  if (e) { e.u = m.id; e.v = insideWater(arena, m.x, m.z) ? 1 : 0; e.d = 0; }
  const mechs = sim.mechs;
  let hits = 0;
  for (let i = 0; i < mechs.length; i++) {
    const o = mechs[i];
    if (!o.alive) continue;
    const dx = o.x - m.x, dz = o.z - m.z;
    const d = Math.sqrt(dx * dx + dz * dz);
    if (d > reach) continue;
    if (feetOf(arena, o) > H.leapAirTolerance) continue;   // in the air / on a roof: the landing misses it
    const k = 1 - at.falloff * (reach > EPS ? d / reach : 0);
    const ux = d > EPS ? dx / d : -Math.sin(m.yaw), uz = d > EPS ? dz / d : -Math.cos(m.yaw);
    const hx = o.x - ux * mechR, hz = o.z - uz * mechR, hy = H.landHitHeight;
    const res = damageMechByMonster(sim, o, damage * k, at.shieldDrain, m.slot, m.x, m.z, hx, hy, hz);
    if (res === MONSTER_HIT.NONE) continue;
    hits++;
    huntHit(sim, m, at, o, res, damage * k, hx, hy, hz);
    // [C109] a mech it knocked down stays under it (no throw)
    if (res === MONSTER_HIT.EVADED || !o.alive || o.protect > 0 || !(at.knockback > 0) || o.pinnedBy === m.slot) continue;
    throwMech(sim, o, ux, uz, at.knockback * k * (res >= 0 ? H.blockedKnockShare : 1), step, H.knockStep);
  }
  if (e) e.d = hits;
}

/** Throws mech o `dist` m along (ux, uz) in steps of at most stepLen (knockMech: out of obstacles, on the island) */
function throwMech(sim, o, ux, uz, dist, stepHeight, stepLen) {
  const n = stepLen > 0 ? Math.max(1, Math.ceil(dist / stepLen)) : 1;
  for (let i = 0; i < n; i++) knockMech(sim, o, ux, uz, dist / n, stepHeight, true);
}

/**
 * Walking (Monster Hunter): a running dodge first; no mech = to the centre (Defense walk); else closing in (straight on
 * clear ground, else its mech's flow field) - sprinting at burstSpeed with a ready leap just out of its reach - or, with
 * agility and its mech within circleRange + circleBand while no attack is ready, round its mech at circleRange.
 */
function walkHunter(sim, m, t, dt) {
  if (m.dodgeT > 0) {
    const s = m.dodgeT < dt ? m.dodgeT : dt;
    m.x += m.dodgeX * s; m.z += m.dodgeZ * s;
    m.dodgeT -= dt;
    if (m.dodgeT <= TIMER_SNAP) m.dodgeT = 0;
    faceTarget(sim, m, t, dt);
    return;
  }
  if (m.target < 0) { walk(sim, m, t, dt); return; }
  const H = sim.rules.defense.hunter.attacks;
  const g = t.agility;
  const o = sim.mechs[m.target];
  const ox = o.x - m.x, oz = o.z - m.z;
  const d = Math.sqrt(ox * ox + oz * oz);
  const edge = d - m.radius - sim.rules.mech.radius;
  let speed = m.speed;
  const circle = g ? g.circleRange * m.scale : 0;   // [C115 review] x its size: a big one circles outside its bite window
  if (g && d > EPS && edge <= circle + H.circleBand && !anyReady(m, t, edge, sim.world.defense)) {
    const rx = -ox / d, rz = -oz / d;                     // from the mech out to the monster
    const tx = -rz * m.side, tz = rx * m.side;            // round it
    const err = circle > EPS ? (edge - circle) / circle : 0;
    let vx = tx - rx * err * H.circleRadialGain, vz = tz - rz * err * H.circleRadialGain;
    const vl = Math.sqrt(vx * vx + vz * vz);
    if (vl > EPS) { vx /= vl; vz /= vl; } else { vx = tx; vz = tz; }
    dir.x = vx; dir.z = vz;
  } else {
    if (m.direct || !mechFlowDirection(sim.monsters.mechFlow, m.target, m.x, m.z, dir)) {
      if (d > EPS) { dir.x = ox / d; dir.z = oz / d; } else flowDirection(sim.world.defense.flow, m.x, m.z, dir);
    }
    if (g && t.leap >= 0 && m.cool[t.leap] <= 0) {   // a burst at the leap's reach
      const lp = t.attacks[t.leap];
      const burst = g.burstSpeed * (t.speed > 0 ? m.speed / t.speed : 1);
      const lr = lp.maxRange * m.leapScale;   // [C115] the leap's reach by its size
      if (edge > lr && edge <= lr + g.burstRange * m.scale && burst > speed) speed = burst;   // [C115 review] x its size
    }
  }
  stepAlong(m, t, dt, speed);
}

/** Turns towards its mech target (dodging / rising), no step */
function faceTarget(sim, m, t, dt) {
  if (m.target < 0) return;
  const o = sim.mechs[m.target];
  const dx = o.x - m.x, dz = o.z - m.z;
  if (dx * dx + dz * dz > EPS) m.yaw = approachAngle(m.yaw, yawOf(dx, dz), t.turnRate * dt);
}

/**
 * A side dodge at its think (agility): hit = after a hit (chance dodgeOnHit), else by chance dodgeChance with its mech
 * within circleRange + circleBand. dodgeDistance m sideways (side by sim.rng) in dodgeSeconds; it then circles that way.
 */
function rollDodge(sim, m, t, hit) {
  const g = t.agility;
  if (!g || !(g.dodgeDistance > 0) || m.dodgeCool > 0 || m.target < 0) return false;
  const o = sim.mechs[m.target];
  const dx = o.x - m.x, dz = o.z - m.z;
  const d = Math.sqrt(dx * dx + dz * dz);
  if (d <= EPS) return false;
  // [C115 review] circleRange x its size, as walkHunter
  if (!hit && d - m.radius - sim.rules.mech.radius > g.circleRange * m.scale + sim.rules.defense.hunter.attacks.circleBand) return false;
  if (sim.rng.next() >= (hit ? g.dodgeOnHit : g.dodgeChance)) return false;
  const side = sim.rng.next() < 0.5 ? 1 : -1;
  const secs = g.dodgeSeconds > sim.dt ? g.dodgeSeconds : sim.dt;
  const v = g.dodgeDistance / secs;
  m.dodgeX = (-dz / d) * side * v; m.dodgeZ = (dx / d) * side * v;
  m.dodgeT = secs;
  m.dodgeCool = scaledCool(sim, m, g.dodgeCooldown);   // [C134]
  m.side = side;
  return true;
}

/** Rising out of the sea (spawnHunt): from emergeDepth x its height under the ground to the ground; turns to its mech */
function stepEmerge(sim, m, t, dt) {
  const H = sim.world.defense.hunter;
  m.timer -= dt;
  faceTarget(sim, m, t, dt);
  if (m.timer <= TIMER_SNAP || !(H.emergeSeconds > 0)) { m.timer = 0; m.y = 0; m.state = MONSTER_STATE.WALK; return; }
  m.y = -H.emergeDepth * m.height * (m.timer / H.emergeSeconds);
}

/** Dying off the ground: drops (in the air) or comes up (killed while rising) at dyingFallSpeed to the ground */
function fallDying(sim, m, dt) {
  const v = sim.rules.defense.hunter.attacks.dyingFallSpeed * dt;
  if (m.y > 0) m.y = m.y > v ? m.y - v : 0;
  else m.y = m.y < -v ? m.y + v : 0;
}

/** [C107] Puts the wave's monster (slot) into its rise out of the sea for `seconds` (defense.js spawnHunt) */
export function startEmerge(sim, slot, seconds, depth) {
  const m = sim.monsters.list[slot];
  if (!(seconds > 0)) return;
  m.state = MONSTER_STATE.EMERGE;
  m.timer = seconds;
  m.y = -depth * m.height;
}

// ------------------------------------------------------------------------------------------------ [C109] Knock-down

/**
 * [C109] Monster Hunter knock-down (data/hunter.json pin, docs/monster-hunter/GUIDE.md "Povalení"). huntHit rolls
 * pin.chance (sim.rng) for a pin attack on a mech that neither struck in melee nor held its shield raised; pinMech knocks
 * it down: the mech gets downed > 0 (s held) / pinnedBy = the monster's slot (its legs stand, torso ±pin.twist round the
 * monster, cockpit lying back pin.lie: mech.js stepMechBody), faces the monster; the monster goes to BITE_HOLD
 * (strikeTarget = the held mech; at most one per monster) and bites every pin.bitePeriod (holdBite: no evasion, no shield
 * block). Released (releasePin) by a melee blow of the held mech, by pin.releaseShare x maxHp lost since the knock-down
 * (holdHit, any source), by a death (monster: killMonster, mech: stepHold), by pin.maxSeconds, or when the mech was reset
 * meanwhile. The monster then springs back (a dodge of pin.knockback m) and the mech is protected pin.protectAfter s.
 */

const DOWNED_START = 1e-3;   // s: mech.downed at the knock-down (> 0 = held; stepMechBody counts it on)
const jit = { yaw: 0, pitch: 0 };   // scratch: pinJitter result

/**
 * [C109] The prepared knock-down rules of data/hunter.json pin (defense.js createDefense), or null without the section.
 * Units: degrees -> radians, everything else as in the data.
 */
export function preparePin(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const n = (v, d) => (Number.isFinite(v) && v >= 0 ? v : d);
  const j = raw.headJitter ?? {};
  return {
    chance: Math.min(1, n(raw.chance, 0)),
    releaseShare: n(raw.releaseShare, 0),
    biteDps: n(raw.biteDps, 0),
    bitePeriod: Math.max(1e-3, n(raw.bitePeriod, 0.5)),
    twist: n(raw.twistDeg, 10) * DEG_TO_RAD,
    lie: n(raw.lieDeg, 0) * DEG_TO_RAD,
    maxSeconds: n(raw.maxSeconds, 0),
    knockback: n(raw.releaseKnockback, 0),
    knockSeconds: Math.max(1e-3, n(raw.releaseSeconds, 0.3)),
    protectAfter: n(raw.protectAfter, 0),
    holdAim: Math.min(HOLD_AIM_MAX, Math.max(HOLD_AIM_MIN, n(raw.holdAimDeg, n(raw.lieDeg, 0)) * DEG_TO_RAD)),
    holdMinGap: n(raw.holdMinGap, 0),
    holdBodyShare: n(raw.holdBodyShare, 1),   // [C109 QA] drawn body half-extent / collision radius (eye outside it)
    holdEyeGap: n(raw.holdEyeGap, 0),         // m: the eye at least this far outside it
    lieDown: n(raw.lieDownDeg, 0) * DEG_TO_RAD,   // [C109 C111] at most this far the cockpit tilts DOWN to a low head
    holdPull: n(raw.holdPullSpeed, 0),
    jitter: { yaw: n(j.yawDeg, 0) * DEG_TO_RAD, pitch: n(j.pitchDeg, 0) * DEG_TO_RAD, hz: n(j.hz, 0), hz2: n(j.hz2, 0),
      ramp: n(j.rampSeconds, 0), idPhase: n(j.idPhase, 0), idPhase2: n(j.idPhase2, 0), main: n(j.mainWeight, 1),
      second: n(j.secondWeight, 0), pitchRate: n(j.pitchRate, 1) },
  };
}
const HOLD_AIM_MIN = 0.05;   // rad: holdAimDeg kept off 0 / 90 deg (tan in holdPose)
const HOLD_AIM_MAX = 1.5;

/**
 * [C109 QA, C109 C111 "kamera dolu podle typu"] Where a holding monster stands and where the held mech looks: pure (the host
 * at the knock-down, ClientPredictor from the snapshot's type / tier / wave), into out = { dist, aim, lie, spot }.
 * Head = its weak spot farthest forward (spot = its index, -1 none), placed as weakSpotCenter does (x radius / height of
 * the type x scale, x tier size). dist = centre distance: the head pin.holdAim above the mech's eye (eyeHeight,
 * eyeForward towards the monster) - or, for a head BELOW the eye (flat skimmer, hive at their first waves), as far below -
 * but the body at least pin.holdMinGap off the mech. aim = the head's real elevation from the eye at dist (rad, < 0 =
 * below): holdAim, less when the minimum distance pushed it out. lie = the cockpit's tilt (mech.pinLie, added to the aim
 * pitch): aim minus pin.holdAim - pin.lie (the head stays as far above the crosshair as at the standard hold), within
 * -pin.lieDown .. pin.lie. Computed, not a per-type angle: the size changes by the wave (C115), the angle with it.
 */
export function holdPose(def, mechRules, type, tier, scale, out) {
  const P = def.pin;
  const t = def.types[type];
  const R = mechRules;
  const radius = t.radius * scale, height = t.height * scale;
  // [C109 QA] the eye (eyeForward ahead of the mech's centre) never inside the DRAWN body: the models are up to ~1.4 x
  // the collision radius wide (C111: radius = ~0.8 x the drawn half-width) -> at least radius x holdBodyShare + holdEyeGap
  const body = radius * P.holdBodyShare + P.holdEyeGap + (R.eyeForward ?? 0);
  const touch = radius + R.radius + P.holdMinGap;
  const minD = body > touch ? body : touch;
  out.dist = minD; out.aim = P.holdAim; out.lie = P.lie; out.spot = -1;
  const spots = t.weakSpots;
  if (!spots || spots.length === 0) return out;   // no head known: the standard lie at the minimum distance
  const tr = def.tiers[tier];
  const size = tr ? tr.size : 1;
  let fwd = -Infinity, y = 0;
  for (let k = 0; k < spots.length; k++) {   // local forward = -z (weakSpotCenter's frame)
    const f = -spots[k].z * radius * size;
    if (f > fwd) { fwd = f; y = spots[k].y * height * size; out.spot = k; }
  }
  const ef = R.eyeForward ?? 0;
  const rise = y - R.eyeHeight;
  const d = fwd + ef + Math.abs(rise) / Math.tan(P.holdAim);
  out.dist = d > minD ? d : minD;
  const h = out.dist - fwd - ef;   // head ahead of the eye
  out.aim = Math.atan2(rise, h > HOLD_HEAD_MIN ? h : HOLD_HEAD_MIN);
  const lie = out.aim - (P.holdAim - P.lie);
  out.lie = lie > P.lie ? P.lie : lie < -P.lieDown ? -P.lieDown : lie;
  return out;
}
const HOLD_HEAD_MIN = 0.1;   // m: a head over the eye counts this far ahead of it (atan2 stays defined)
const pose = { dist: 0, aim: 0, lie: 0, spot: -1 };   // scratch: holdPose result

/**
 * [C109] Head twitch of a holding monster (pin.jitter J; pure, shared by the simulation and the view): yaw / pitch
 * (rad) at the match time `time` (s = tick x dt) for monster `id`, rising from 0 over J.ramp s of holding (`held` s).
 * Two sines per axis (J.hz, J.hz2), phase by the id. The simulation turns the body by yaw (weak spot moves); the view
 * adds pitch to the drawn head only.
 */
export function pinJitter(J, id, time, held, out) {
  const amp = J.ramp > 0 ? Math.min(1, held / J.ramp) : 1;
  const ph = id * J.idPhase;
  const a = 2 * Math.PI * J.hz * time + ph, b = 2 * Math.PI * J.hz2 * time + ph * J.idPhase2;
  out.yaw = amp * J.yaw * (J.main * Math.sin(a) + J.second * Math.sin(b));
  out.pitch = amp * J.pitch * (J.main * Math.cos(a * J.pitchRate) + J.second * Math.sin(b + ph));
  return out;
}

/** [C109] Share 0..1 of pin.releaseShare x maxHp monster m has lost since its knock-down (HUD, network) */
export function pinProgress(sim, m) {
  const P = sim.world.defense.pin;
  if (!P || m.state !== MONSTER_STATE.BITE_HOLD) return 0;
  const need = P.releaseShare * m.maxHp;
  if (!(need > 0)) return 1;
  const k = (m.pinHp - m.hp) / need;
  return k < 0 ? 0 : k > 1 ? 1 : k;
}

/** May monster m knock mech o down now (data present, nobody held, o standing on the ground and not protected)? */
function canPin(sim, m, o) {
  const P = sim.world.defense.pin;
  return !!P && P.chance > 0 && !!sim.defense.hunt && sim.winnerTeam < 0 && m.alive
    && m.state !== MONSTER_STATE.BITE_HOLD && o.alive && !(o.downed > 0) && !(o.pinProtect > 0) && !(o.protect > 0)
    && !(o.alt > sim.rules.defense.hunter.attacks.leapAirTolerance);
}

/** Knocks mech o down under monster m (attack `at`): see the section comment */
function pinMech(sim, m, o, at) {
  const P = sim.world.defense.pin;
  if (sigBody(m)) endSig(sim, m, SIG_END.PINNED);   // [C112] a roll / burst / pull bite that knocked it down ends there
  if (o.pulledBy >= 0) o.pulledBy = -1;             // [C112] (never: the pull lets go before its bite)
  if (o.actMove !== ACT_MOVE.NONE) stopActive(o);   // a charge / hop on the ground ends
  o.speed = 0; o.strafeSpeed = 0; o.sprinting = false;
  o.downed = DOWNED_START;
  o.pinnedBy = m.slot;
  o.stats.pins++;
  const dx = m.x - o.x, dz = m.z - o.z;
  setMechFacing(o, dx * dx + dz * dz > EPS ? yawOf(dx, dz) : o.legYaw + o.twist);   // it lies facing the monster
  m.state = MONSTER_STATE.BITE_HOLD;
  m.timer = 0;
  m.strikeTarget = o.index;
  m.target = o.index;
  m.holdT = 0;
  m.biteT = P.bitePeriod;
  m.pinHp = m.hp;
  m.holdYaw = dx * dx + dz * dz > EPS ? yawOf(-dx, -dz) : m.yaw;
  holdPose(sim.world.defense, sim.rules.mech, m.type, m.tier, m.scale, pose);
  m.holdDist = pose.dist;   // [C109 QA] it pulls itself in over the mech (stepHold, collide)
  o.pinLie = pose.lie;      // [C109 C111] the cockpit tilts to its head: up to a tall one, down to a low one (mech.js lieOf)
  m.dodgeT = 0; m.dodgeWant = false;
  const e = sim.events.push(EV.MECH_PINNED, o.index, m.slot, m.atk, o.x, 0, o.z);
  if (e) { e.d = m.slot; e.u = m.id; e.v = at.hunt === HUNT_ATTACK.LEAP ? 1 : 0; }
}

/** One tick of a monster holding its mech: release checks, the head twitch (its yaw), the bites */
function stepHold(sim, m, t, dt) {
  const P = sim.world.defense.pin;
  const i = m.strikeTarget;
  const o = i >= 0 ? sim.mechs[i] : null;
  if (!P || !o || o.pinnedBy !== m.slot || !(o.downed > 0)) { releasePin(sim, m, PIN_RELEASE.RESET, -1); return; }
  if (!o.alive) { releasePin(sim, m, PIN_RELEASE.DEATH, -1); return; }
  m.holdT += dt;
  if (P.maxSeconds > 0 && m.holdT >= P.maxSeconds - TIMER_SNAP) { releasePin(sim, m, PIN_RELEASE.TIMEOUT, -1); return; }
  pinJitter(P.jitter, m.id, sim.tick * sim.dt, m.holdT, jit);
  // [C110] (QA C115) the facing follows the held mech: one pushed off after the knock-down was held side-on
  const fx = o.x - m.x, fz = o.z - m.z;
  if (fx * fx + fz * fz > EPS) m.holdYaw = yawOf(fx, fz);
  m.yaw = approachAngle(m.yaw, m.holdYaw + jit.yaw, t.turnRate * dt);
  // [C109 QA] in over the mech at pin.holdPull m/s along the line to it; [C115 QA] and back out the same way when it is
  // closer than holdDist - a heavy monster is never pushed off the mechs by collide (a big one held from 15 m instead of
  // 31 m, its head 64 deg up instead of holdAimDeg)
  let hx = m.x - o.x, hz = m.z - o.z;
  const hd = Math.sqrt(hx * hx + hz * hz);
  if (hd > EPS) { hx /= hd; hz /= hd; } else { hx = Math.sin(m.yaw); hz = Math.cos(m.yaw); }   // on top: back off behind itself
  const miss = hd - m.holdDist;   // > 0 too far, < 0 too close
  if (miss > EPS || miss < -EPS) {
    const step = Math.min(miss < 0 ? -miss : miss, P.holdPull * dt);
    const s = miss > 0 ? -step : step;
    m.x += hx * s; m.z += hz * s;
  }
  m.biteT -= dt;
  if (m.biteT > TIMER_SNAP) return;
  m.biteT += P.bitePeriod;
  holdBite(sim, m, o, P);
  if (!o.alive) releasePin(sim, m, PIN_RELEASE.DEATH, -1);
}

/** A bite on the held mech: biteDps x bitePeriod x the monster's damage multiplier, no evasion, no shield block */
function holdBite(sim, m, o, P) {
  const damage = P.biteDps * P.bitePeriod * m.dmgMul;
  const dx = o.x - m.x, dz = o.z - m.z;
  const d = Math.sqrt(dx * dx + dz * dz);
  const k = d > EPS ? sim.rules.mech.radius / d : 0;
  const hx = o.x - dx * k, hz = o.z - dz * k, hy = feetOf(sim.world.arena, o) + o.def.aimY;
  const res = damageMechByMonster(sim, o, damage, 0, m.slot, m.x, m.z, hx, hy, hz, -1, -1, false, false);
  if (res === MONSTER_HIT.NONE) return;
  const e = sim.events.push(EV.MONSTER_ATTACK, m.slot, o.index, res === MONSTER_HIT.HIT ? damage : 0, hx, hy, hz);
  if (e) { e.d = -1; e.u = m.id; e.v = HUNT_HOOK.HOLD; }
}

/**
 * Monster m (holding) took damage from mech `owner`: a melee blow of the held mech itself throws it off at once, else
 * pin.releaseShare x maxHp lost since the knock-down (every source) frees the mech (owner = the rescuer when another mech)
 */
function holdHit(sim, m, owner, shooter) {
  const P = sim.world.defense.pin;
  if (!P) return;
  if (owner >= 0 && owner === m.strikeTarget && shooter && meleeKill(sim, shooter, m)) {
    releasePin(sim, m, PIN_RELEASE.MELEE, -1);
    return;
  }
  if (m.pinHp - m.hp >= P.releaseShare * m.maxHp - EPS) releasePin(sim, m, PIN_RELEASE.DAMAGE, owner);
}

/**
 * Monster m lets its held mech go (reason PIN_RELEASE; rescuer = the mech whose hit freed it, -1 none): the mech stands
 * (protected pin.protectAfter s), the monster walks on - after a melee / damage / timeout release it springs back
 * pin.knockback m away from the mech in pin.knockSeconds (a dodge: no attack meanwhile). rescues++ for another mech.
 */
function releasePin(sim, m, reason, rescuer) {
  const P = sim.world.defense.pin;
  const i = m.strikeTarget;
  const o = i >= 0 ? sim.mechs[i] : null;
  const share = pinProgress(sim, m);
  const held = !!o && o.pinnedBy === m.slot;
  if (held) {
    o.downed = 0;
    o.pinnedBy = -1;
    if (o.alive && P) o.pinProtect = P.protectAfter;
  }
  m.holdT = 0; m.biteT = 0; m.pinHp = 0; m.holdDist = 0;
  m.state = MONSTER_STATE.WALK; m.timer = 0; m.atk = -1;
  if (o && P && P.knockback > 0 && reason !== PIN_RELEASE.DEATH && reason !== PIN_RELEASE.KILLED
    && reason !== PIN_RELEASE.RESET) {
    let ux = m.x - o.x, uz = m.z - o.z;
    const d = Math.sqrt(ux * ux + uz * uz);
    if (d > EPS) { ux /= d; uz /= d; } else { ux = Math.sin(m.yaw); uz = Math.cos(m.yaw); }
    const v = P.knockback / P.knockSeconds;
    m.dodgeX = ux * v; m.dodgeZ = uz * v; m.dodgeT = P.knockSeconds;
  }
  if (!held) return;
  const r = rescuer >= 0 && rescuer !== i ? rescuer : -1;
  if (r >= 0) sim.mechs[r].stats.rescues++;
  const e = sim.events.push(EV.MECH_RELEASED, i, reason, share, o.x, 0, o.z);
  if (e) { e.d = r; e.u = m.id; }
}

/** Protection after standing up runs down (every mech; host only - the client never rolls) */
function stepPinProtect(sim, dt) {
  const mechs = sim.mechs;
  const list = sim.monsters.list;
  for (let i = 0; i < mechs.length; i++) {
    const p = mechs[i];
    if (p.pinProtect > 0) { p.pinProtect -= dt; if (p.pinProtect <= TIMER_SNAP) p.pinProtect = 0; }
    // [C109 QA] the mech's side of the hold: a downed mech whose monster no longer holds it (dead, another state, another
    // mech) stands up at once (RESET) - normally releasePin did it already; this catches any other way out of BITE_HOLD
    if (!(p.downed > 0)) continue;
    const m = p.pinnedBy >= 0 && p.pinnedBy < list.length ? list[p.pinnedBy] : null;
    if (m && m.alive && m.state === MONSTER_STATE.BITE_HOLD && m.strikeTarget === i) continue;
    p.downed = 0;
    p.pinnedBy = -1;
    if (p.alive) p.pinProtect = sim.world.defense.pin.protectAfter;
    const e = sim.events.push(EV.MECH_RELEASED, i, PIN_RELEASE.RESET, 0, p.x, 0, p.z);
    if (e) { e.d = -1; e.u = m ? m.id : 0; }
  }
}

// ------------------------------------------------------------------------------------------------ [C112] Signature moves

/**
 * [C112] Monster Hunter signature moves (data monsters.<id>.signature, defenseWorld.js prepareSignature; docs/monster-hunter/
 * GUIDE.md "Podpisy", docs/notes/c112-hunter-signatures.md). Used only when sigActive (signature.enabled, or the dev switch
 * forceHuntSignatures): otherwise m.sig stays 0 and nothing here runs - no rng, no state, the hashes as before C112.
 *   roll      (cragback) - curls (ROLL_CURL, aims where its mech will be), rolls a precomputed straight lane (ROLL: never
 *               through an obstacle - a crash there, ROLL_CRASH helpless; kept on the island and in the arena), bowls over
 *               mechs beside the lane (atkSide: damage + a side throw) and ends on its target (atk: may knock down);
 *               while a ball only its weak spots (crystals) take full damage (bodyShare otherwise); ROLL_UNCURL -> walk
 *   burrow    (burrower) - only from land: digs in (BURROW_DIG), follows its mech underground (BURROW_UNDER, hidden:
 *               no hits, no collisions, kept on the island), stops and warns (BURROW_WARN: the circle of its burst at a
 *               fixed point - step out of it), bursts out there (an area strike as a leap's landing, MONSTER_LAND b -1;
 *               BURROW_SURFACE) -> recover
 *   dive      (abyssal) - after losing hpShare x maxHp since its last dive / spawn (no rng): runs out into the water
 *               (DIVE_RUN), sinks (DIVE_SINK), swims under (DIVE_UNDER) to a point in the shallows behind the mechs' backs
 *               (at least diveMinMove x its size away), warns there (DIVE_WARN) and rises as a wave's monster (EMERGE)
 *   pull      (beakmaw) - aims (PULL_AIM, needs a line of sight), shoots its tentacles along the aim fixed at the aim's end
 *               (PULL_SHOT: step aside / a raised shield stops them), drags the caught mech (PULL_DRAG: mech.pulledBy -
 *               no walking, it may shoot) to its beak and bites it (PULL_BITE: atk, may knock down). Broken by breakShare
 *               x maxHp lost meanwhile, maxDragSeconds, its death
 *   twinHeads (twinmaw) - a second head with its own cooldown bites another mech in reach and arc while the body walks /
 *               bites / holds (HEADS_WIND -> HEADS_BITE; MONSTER_ATTACK v has HUNT_HOOK.HEAD2)
 * During the body moves (m.sig 1..PULL_BITE) the monster is in state ATTACK with atk -1 (no attack of attacks[]); the
 * twin heads' phases leave the state alone. Ranges x m.scale (its size), speeds and times as in the data.
 */
// [C112 round 3] SIG, SIG_END, HUNT_HOOK_HEAD2, sigActive, sigHidden, sigBody live in the import-free monsterSig.js
// (lock.js / AimAssist / bots import them from there: no cycle); re-exported here for the older importers
export { SIG, SIG_BODY_LAST, SIG_END, HUNT_HOOK_HEAD2, sigActive, sigHidden, sigBody, hiddenForTargets } from './monsterSig.js';

const sigPt = { x: 0, z: 0 };   // scratch: a point being planned / clamped
const SIG_HIT_BITS = 31;        // roll: mechs the int32 hit mask m.sigHits can mark (indices 0..30; a later one is not hit)

/**
 * [C112] The dev switch (dev/arena.html?signatures=1, window.steelMenCrew): every type's signature on (on = true) or only
 * the data's enabled ones (false). Host only - the clients follow the snapshot. The monsters alive get their first cooldowns.
 */
export function forceHuntSignatures(sim, on) {
  const def = sim.world.defense;
  if (!def || !def.hunter) return false;
  if (on !== true && sim.monsters) {   // [C113 round 2] a beam firing now ends before its signature turns off (BEAM_OFF)
    const ml = sim.monsters.list;
    for (let i = 0; i < ml.length; i++) if (beaming(sim, ml[i])) stopBeam(sim, ml[i]);
  }
  def.sigForce = on === true;
  def.sigOn = def.sigForce || anySigEnabled(def.types);   // [C113] + the ranged signatures
  if (!def.sigOn && sim.monsters) {   // [C113] all off: their zones / flyers go, the mechs' statuses end (nothing steps them now)
    resetRangedFx(sim.monsters.fx);
    for (let i = 0; i < sim.mechs.length; i++) clearMechStatus(sim.mechs[i]);
  }
  const list = sim.monsters ? sim.monsters.list : [];
  for (let i = 0; i < list.length; i++) {
    const m = list[i];
    const t = def.types[m.type];
    if (!m.alive || !t.sig) continue;
    if (!sigActive(def, t)) { if (m.sig !== SIG.NONE) endSig(sim, m, SIG_END.RESET); continue; }
    if (m.sig === SIG.NONE) { m.sigCool = scaledCool(sim, m, t.sig.firstCooldown); m.sigHp = m.hp; }   // [C134] x coolMul
  }
  return def.sigOn;
}

/** [C113 round 2] Is monster m firing its beam signature now (ATTACK of a beam rsig while the signatures are on)? */
function beaming(sim, m) {
  const def = sim.world.defense;
  if (!def.sigOn || !m.alive || m.state !== MONSTER_STATE.ATTACK || m.atk < 0) return false;
  const at = def.types[m.type].attacks[m.atk];
  const g = at ? at.rsig : null;
  return !!g && g.kind === RSIG.BEAM && huntAtk(def, at) !== at;
}

/** [C113 round 2] The beam of m stops early (stun, the switch off): BEAM_OFF, then its recovery */
function stopBeam(sim, m) {
  const def = sim.world.defense;
  endBeam(sim, m);
  m.state = MONSTER_STATE.RECOVER;
  m.timer = huntAtk(def, def.types[m.type].attacks[m.atk]).recover;
}

/** [C112] Spawn: the signature's first cooldown, the dive's HP mark (spawnMonster) */
function sigSpawn(m, t) {
  if (!t.sig) return;
  m.sigCool = t.sig.firstCooldown;
  m.sigHp = m.maxHp;
}

function sigEvent(sim, m, phase, seconds, mech, x, y, z, v) {
  const e = sim.events.push(EV.MONSTER_SIG, m.slot, phase, seconds, x, y, z);
  if (e) { e.d = mech; e.u = m.id; e.v = v; }
}

/** [C112] Enters body / head phase `phase` for `seconds` (MONSTER_SIG; v = the kind, or `v` when given) */
function sigPhase(sim, m, t, phase, seconds, x, z, v = -1) {
  m.sig = phase;
  m.sigT = seconds;
  sigEvent(sim, m, phase, seconds, m.sigTarget, x, 0, z, v >= 0 ? v : t.sig.kind);
}

/**
 * [C112] Ends the signature move of m (reason SIG_END): a dragged mech is let go, the monster comes up (hidden) and walks
 * on - or, after a burrow / pull / roll, recovers `recover` s first (0 = straight to walk). Its state is left alone when it
 * already left ATTACK (pinMech: BITE_HOLD).
 */
function endSig(sim, m, reason, recover = 0) {
  const was = m.sig;
  if (was === SIG.NONE) return;
  if (was === SIG.PULL_DRAG) letGo(sim, m);
  const t = sim.world.defense.types[m.type];
  m.sig = SIG.NONE; m.sigT = 0;
  if (was > SIG_BODY_LAST) {   // the second head: the body goes on
    sigEvent(sim, m, SIG.NONE, 0, m.sigTarget, m.x, m.y, m.z, reason);
    m.sigTarget = -1;
    return;
  }
  if (m.y < 0 && reason !== SIG_END.KILLED) m.y = 0;   // killed while sinking: fallDying brings it up
  m.heavy = t.heavy;
  if (m.state === MONSTER_STATE.ATTACK) {
    m.atk = -1;
    if (recover > 0 && m.alive) { m.state = MONSTER_STATE.RECOVER; m.timer = recover; } else { m.state = MONSTER_STATE.WALK; m.timer = 0; }
  }
  sigEvent(sim, m, SIG.NONE, 0, m.sigTarget, m.x, m.y, m.z, reason);
  m.sigTarget = -1;
}

/** [C112] A dragged mech is free again (its pulledBy back to -1) */
function letGo(sim, m) {
  const i = m.sigTarget;
  if (i < 0 || i >= sim.mechs.length) return;
  const o = sim.mechs[i];
  if (o.pulledBy === m.slot) o.pulledBy = -1;
}

/** [C112] The body starts move `phase` on mech o (state ATTACK, atk -1, the cooldown runs from now) */
function startSigBody(sim, m, t, o, phase, seconds) {
  m.state = MONSTER_STATE.ATTACK;
  m.timer = 0;
  m.atk = -1;
  m.strikeTarget = o ? o.index : -1;
  m.sigTarget = o ? o.index : -1;
  m.sigCool = scaledCool(sim, m, t.sig.cooldown);   // [C134] x coolMul
  m.sigHits = 0;
  m.sigCrash = false;
  m.dodgeT = 0; m.dodgeWant = false;
  sigPhase(sim, m, t, phase, seconds, m.x, m.z);
}

/**
 * [C112] Weight of the signature among the ready attacks at the gap `edge` to mech o (chooseAttack): 0 = not now (off,
 * cooldown, outside its window, the burrow in the water, the pull without a line of sight, the dive / twin heads: never
 * picked here)
 */
function sigWeight(sim, m, t, o, edge) {
  const g = t.sig;
  if (!g || !sim.world.defense.sigOn || !sigActive(sim.world.defense, t) || m.sigCool > 0 || !(g.weight > 0)) return 0;
  const k = g.kind;
  if (k !== SIG_KIND.ROLL && k !== SIG_KIND.BURROW && k !== SIG_KIND.PULL) return 0;
  if (edge < g.minRange * m.scale || edge > g.maxRange * m.scale) return 0;
  const arena = sim.world.arena;
  if (k === SIG_KIND.BURROW && insideWater(arena, m.x, m.z)) return 0;
  if (k === SIG_KIND.PULL) {   // a line of sight from its beak to the mech (the tentacles fly straight)
    const R = sim.rules.defense;
    if (castSegment(sim, m.x, m.height * R.muzzleHeightShare, m.z, o.x, o.def.aimY + o.alt, o.z, TEAM.NONE, losHit)) return 0;
  }
  return g.weight;
}

/** [C112] The picked signature starts (chooseAttack) */
function startSignature(sim, m, t, o) {
  const g = t.sig;
  if (g.kind === SIG_KIND.ROLL) startSigBody(sim, m, t, o, SIG.ROLL_CURL, g.curlSeconds);
  else if (g.kind === SIG_KIND.BURROW) startSigBody(sim, m, t, o, SIG.BURROW_DIG, g.digSeconds);
  else if (g.kind === SIG_KIND.PULL) startSigBody(sim, m, t, o, SIG.PULL_AIM, g.windup);
}

/**
 * [C112] At its think in WALK (before the attack pick): the dive once it lost hpShare x maxHp since the last one (no rng).
 * True = it started.
 */
function sigThink(sim, m, t) {
  const g = t.sig;
  if (g.kind !== SIG_KIND.DIVE || m.sigCool > 0 || !sim.world.arena.water || !(m.hp > 0)) return false;
  if (m.sigHp - m.hp < g.hpShare * m.maxHp - EPS) return false;
  startSigBody(sim, m, t, m.target >= 0 ? sim.mechs[m.target] : null, SIG.DIVE_RUN, g.maxRunSeconds);
  return true;
}

/** [C112] Cooldown of the signature (every tick of a type with one, in use or not: it only counts down) */
function sigCooldown(m, dt) {
  if (m.sigCool > 0) { m.sigCool -= dt; if (m.sigCool <= TIMER_SNAP) m.sigCool = 0; }
}

/** [C112] One tick of the body's signature move (stepHunter, instead of its state's step) */
function stepSignature(sim, m, t, dt) {
  const g = t.sig;
  m.sigT -= dt;
  const over = m.sigT <= TIMER_SNAP;
  switch (m.sig) {
    case SIG.ROLL_CURL: faceSigTarget(sim, m, t, dt); if (over) planRoll(sim, m, t, g); break;
    case SIG.ROLL: stepRoll(sim, m, t, g, dt); break;
    case SIG.ROLL_CRASH: if (over) endSig(sim, m, SIG_END.CRASH); break;
    case SIG.ROLL_UNCURL: if (over) endSig(sim, m, m.sigCrash ? SIG_END.CRASH : SIG_END.DONE); break;
    case SIG.BURROW_DIG:
      m.y = -(m.height + sim.rules.defense.hunter.signatures.hideMargin) * (g.digSeconds > 0 ? clamp01(1 - m.sigT / g.digSeconds) : 1);
      if (over) { m.heavy = false; m.y = hiddenY(sim, m); sigPhase(sim, m, t, SIG.BURROW_UNDER, g.maxUnderSeconds, m.x, m.z); }
      break;
    case SIG.BURROW_UNDER: stepUnder(sim, m, t, g, dt, over); break;
    case SIG.BURROW_WARN: if (over) surface(sim, m, t, g); break;
    case SIG.BURROW_SURFACE: if (over) endSig(sim, m, SIG_END.DONE, g.recover); break;
    case SIG.DIVE_RUN: stepDiveRun(sim, m, t, g, dt, over); break;
    case SIG.DIVE_SINK:
      m.y = -(m.height + sim.rules.defense.hunter.signatures.hideMargin) * (g.sinkSeconds > 0 ? clamp01(1 - m.sigT / g.sinkSeconds) : 1);
      if (over) diveUnder(sim, m, t, g);
      break;
    case SIG.DIVE_UNDER:
      if (over) sigPhase(sim, m, t, SIG.DIVE_WARN, g.warnSeconds, m.x, m.z, m.radius);
      break;
    case SIG.DIVE_WARN: if (over) diveSurface(sim, m, t); break;
    case SIG.PULL_AIM: faceSigTarget(sim, m, t, dt); if (over) shootTentacles(sim, m, t, g); break;
    case SIG.PULL_SHOT: stepTentacles(sim, m, t, g, dt); break;
    case SIG.PULL_DRAG: stepDrag(sim, m, t, g, dt, over); break;
    case SIG.PULL_BITE: if (over) endSig(sim, m, SIG_END.DONE, g.recover); break;
    default: endSig(sim, m, SIG_END.RESET); break;
  }
}

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const hiddenY = (sim, m) => -(m.height + sim.rules.defense.hunter.signatures.hideMargin);

/** Turns towards the mech of its move (sigTarget) */
function faceSigTarget(sim, m, t, dt) {
  const i = m.sigTarget;
  if (i < 0) return;
  const o = sim.mechs[i];
  const dx = o.x - m.x, dz = o.z - m.z;
  if (dx * dx + dz * dz > EPS) m.yaw = approachAngle(m.yaw, yawOf(dx, dz), t.turnRate * dt);
}

/** Where mech o will be in `ahead` s (its velocity of the last tick) -> sigPt */
function leadPoint(sim, o, ahead) {
  const k = sim.dt > 0 ? ahead / sim.dt : 0;
  sigPt.x = o.x + (o.x - o.prevX) * k; sigPt.z = o.z + (o.z - o.prevZ) * k;
}

/** Keeps sigPt inside the arena square (less the monster's radius) */
function clampArena(sim, m) {
  const lim = sim.world.arena.half - m.radius;
  sigPt.x = sigPt.x < -lim ? -lim : sigPt.x > lim ? lim : sigPt.x;
  sigPt.z = sigPt.z < -lim ? -lim : sigPt.z > lim ? lim : sigPt.z;
}

// ---- roll

/**
 * The lane of the roll (end of ROLL_CURL): from here through where its mech will be (lead s ahead) + overshoot x its size,
 * at most maxDistance x its size; cut at the deep water edge and the arena square; cut rollStopMargin short of the first
 * obstacle on the way (every obstacle, grown by its radius; those it already touches ignored) - it crashes there.
 */
function planRoll(sim, m, t, g) {
  const S = sim.rules.defense.hunter.signatures;
  const o = m.sigTarget >= 0 ? sim.mechs[m.sigTarget] : null;
  if (o && o.alive) leadPoint(sim, o, g.lead);
  else { sigPt.x = m.x - Math.sin(m.yaw); sigPt.z = m.z - Math.cos(m.yaw); }
  let dx = sigPt.x - m.x, dz = sigPt.z - m.z;
  let d = Math.sqrt(dx * dx + dz * dz);
  if (d < EPS) { dx = -Math.sin(m.yaw); dz = -Math.cos(m.yaw); d = 1; }
  const ux = dx / d, uz = dz / d;
  let len = Math.min((d > 1 ? d : 0) + g.overshoot * m.scale, g.maxDistance * m.scale);
  // the deep water edge: the farthest t along the lane still inside it - r ([C134] the irregular edge, islandRayLimit;
  // a ball already on / beyond it may only roll inwards)
  const w = sim.world.arena.water;
  if (w) len = islandRayLimit(w, m.x, m.z, ux, uz, m.radius, len);
  const lim = sim.world.arena.half - m.radius;   // the arena square
  if (ux > EPS) len = Math.min(len, (lim - m.x) / ux); else if (ux < -EPS) len = Math.min(len, (-lim - m.x) / ux);
  if (uz > EPS) len = Math.min(len, (lim - m.z) / uz); else if (uz < -EPS) len = Math.min(len, (-lim - m.z) / uz);
  if (len < 0) len = 0;
  // obstacles: the first box on the lane (grown by its radius)
  const obs = sim.world.arena.obstacles;
  const r = m.radius;
  let tMin = 2;
  // [C138 QA] only the static boxes near the lane (grid) + the appended ones; min t = the full loop's
  const grid = sim.world.arena.obstacleGrid;
  const ex = m.x + ux * len, ez = m.z + uz * len;
  const n = grid ? gatherSegment(grid, m.x, m.z, ex, ez, r) : 0;
  const from = grid ? grid.staticCount : 0;
  const total = n + obs.length - from;
  for (let j = 0; j < total; j++) {
    const b = obs[j < n ? grid.found[j] : from + j - n];
    const minX = b.minX - r, maxX = b.maxX + r, minZ = b.minZ - r, maxZ = b.maxZ + r;
    if (m.x >= minX && m.x <= maxX && m.z >= minZ && m.z <= maxZ) continue;
    const te = segmentBoxEntry(m.x, m.z, ux * len, uz * len, minX, minZ, maxX, maxZ);
    if (te >= 0 && te < tMin) tMin = te;
  }
  m.sigCrash = tMin <= 1;
  if (m.sigCrash) { len = tMin * len - S.rollStopMargin; if (len < 0) len = 0; }
  m.sigX = m.x + ux * len; m.sigZ = m.z + uz * len;
  m.sigVX = ux * g.speed; m.sigVZ = uz * g.speed;
  m.yaw = yawOf(ux, uz);
  sigPhase(sim, m, t, SIG.ROLL, g.speed > 0 ? len / g.speed : 0, m.sigX, m.sigZ);
}

/** Rolling: along the lane; mechs it touches are hit once (beside: atkSide + a side throw; its target: atk, the end) */
function stepRoll(sim, m, t, g, dt) {
  const S = sim.rules.defense.hunter.signatures;
  const H = sim.rules.defense.hunter.attacks;
  const rx = m.sigX - m.x, rz = m.sigZ - m.z;
  const left = Math.sqrt(rx * rx + rz * rz);
  const step = g.speed * dt;
  if (left <= step || m.sigT <= TIMER_SNAP) { m.x = m.sigX; m.z = m.sigZ; } else { m.x += (rx / left) * step; m.z += (rz / left) * step; }
  const arena = sim.world.arena;
  const mechR = sim.rules.mech.radius;
  const reach = m.radius + mechR + S.rollHitSlack;
  const v = Math.sqrt(m.sigVX * m.sigVX + m.sigVZ * m.sigVZ);
  const ux = v > EPS ? m.sigVX / v : -Math.sin(m.yaw), uz = v > EPS ? m.sigVZ / v : -Math.cos(m.yaw);
  const mechs = sim.mechs;
  const damage = g.atk.damage * m.dmgMul * m.atkNorm;
  const kStep = sim.world.act ? sim.world.act.stepHeight : H.knockStepHeight;
  for (let i = 0; i < mechs.length; i++) {
    const o = mechs[i];
    if (!o.alive || i >= SIG_HIT_BITS || (m.sigHits & (1 << i)) !== 0) continue;
    const dx = o.x - m.x, dz = o.z - m.z;
    const d = Math.sqrt(dx * dx + dz * dz);
    if (d > reach || feetOf(arena, o) > H.leapAirTolerance) continue;
    m.sigHits |= 1 << i;
    const target = i === m.sigTarget;
    const at = target ? g.atk : g.atkSide;
    const nx = d > EPS ? dx / d : ux, nz = d > EPS ? dz / d : uz;
    const hx = o.x - nx * mechR, hz = o.z - nz * mechR, hy = H.landHitHeight;
    const res = damageMechByMonster(sim, o, damage, at.shieldDrain, m.slot, m.x, m.z, hx, hy, hz);
    if (res === MONSTER_HIT.NONE) continue;
    huntHit(sim, m, at, o, res, damage, hx, hy, hz);
    if (m.sig !== SIG.ROLL) return;   // it knocked its target down (pinMech: BITE_HOLD, the roll is over)
    if (res !== MONSTER_HIT.EVADED && o.alive && !(o.protect > 0) && at.knockback > 0) {
      // the target along the lane, a mech beside it off to its side
      let kx = ux, kz = uz;
      if (!target) { const side = (ux * dz - uz * dx) > 0 ? 1 : -1; kx = uz * side; kz = -ux * side; }
      throwMech(sim, o, kx, kz, at.knockback * m.scale * (res >= 0 ? H.blockedKnockShare : 1), kStep, H.knockStep);
    }
    if (target) { sigPhase(sim, m, t, SIG.ROLL_UNCURL, g.uncurlSeconds, m.x, m.z); return; }
  }
  if (m.x !== m.sigX || m.z !== m.sigZ) return;
  if (m.sigCrash) sigPhase(sim, m, t, SIG.ROLL_CRASH, g.crashSeconds, m.x, m.z);
  else sigPhase(sim, m, t, SIG.ROLL_UNCURL, g.uncurlSeconds, m.x, m.z);
}

// ---- burrow

/** Underground: after its mech (kept on the island) at underSpeed; at it (arriveDistance) or after maxUnderSeconds it warns */
function stepUnder(sim, m, t, g, dt, over) {
  const S = sim.rules.defense.hunter.signatures;
  const o = m.sigTarget >= 0 ? sim.mechs[m.sigTarget] : null;
  if (o && o.alive) {
    sigPt.x = o.x; sigPt.z = o.z;
    const arena = sim.world.arena;
    if (arena.water) clampToRadius(sigPt, arena.water.shoreRadius - m.radius);
    clampArena(sim, m);
    const dx = sigPt.x - m.x, dz = sigPt.z - m.z;
    const d = Math.sqrt(dx * dx + dz * dz);
    const step = g.underSpeed * dt;
    if (d > step) { m.x += (dx / d) * step; m.z += (dz / d) * step; m.yaw = yawOf(dx, dz); } else { m.x = sigPt.x; m.z = sigPt.z; }
    if (d > S.arriveDistance + step && !over) return;
  } else if (!over) return;
  m.sigX = m.x; m.sigZ = m.z;
  sigPhase(sim, m, t, SIG.BURROW_WARN, g.warnSeconds, m.x, m.z, g.atk.radius * m.scale);
}

/**
 * The burst out of the ground at its warn circle: every living mech on the ground within radius x its size (+ mech radius)
 * takes damage x (1 - falloff x distance share) and is thrown knockback x the same share away (as a leap's landing; may
 * knock down). MONSTER_LAND (b = -1), one MONSTER_ATTACK per mech reached.
 */
function surface(sim, m, t, g) {
  const H = sim.rules.defense.hunter.attacks;
  const arena = sim.world.arena;
  const at = g.atk;
  const mechR = sim.rules.mech.radius;
  m.y = 0;
  m.heavy = t.heavy;
  sigPhase(sim, m, t, SIG.BURROW_SURFACE, g.surfaceSeconds, m.x, m.z);
  const damage = at.damage * m.dmgMul * m.atkNorm;
  const radius = at.radius * m.scale;
  const reach = radius + mechR;
  const step = sim.world.act ? sim.world.act.stepHeight : H.knockStepHeight;
  const e = sim.events.push(EV.MONSTER_LAND, m.slot, -1, radius, m.x, 0, m.z);
  if (e) { e.u = m.id; e.v = insideWater(arena, m.x, m.z) ? 1 : 0; e.d = 0; }
  const mechs = sim.mechs;
  let hits = 0;
  for (let i = 0; i < mechs.length; i++) {
    const o = mechs[i];
    if (!o.alive) continue;
    const dx = o.x - m.x, dz = o.z - m.z;
    const d = Math.sqrt(dx * dx + dz * dz);
    if (d > reach || feetOf(arena, o) > H.leapAirTolerance) continue;
    const k = 1 - at.falloff * (reach > EPS ? d / reach : 0);
    const ux = d > EPS ? dx / d : -Math.sin(m.yaw), uz = d > EPS ? dz / d : -Math.cos(m.yaw);
    const hx = o.x - ux * mechR, hz = o.z - uz * mechR, hy = H.landHitHeight;
    const res = damageMechByMonster(sim, o, damage * k, at.shieldDrain, m.slot, m.x, m.z, hx, hy, hz);
    if (res === MONSTER_HIT.NONE) continue;
    hits++;
    huntHit(sim, m, at, o, res, damage * k, hx, hy, hz);
    if (res === MONSTER_HIT.EVADED || !o.alive || o.protect > 0 || !(at.knockback > 0) || o.pinnedBy === m.slot) continue;
    throwMech(sim, o, ux, uz, at.knockback * k * (res >= 0 ? H.blockedKnockShare : 1), step, H.knockStep);
  }
  if (e) e.d = hits;
}

// ---- dive

/** Runs straight out from the centre into the deep water (C112 review: not the shallows); there (or after maxRunSeconds) it sinks */
function stepDiveRun(sim, m, t, g, dt, over) {
  const arena = sim.world.arena;
  if (inDeepWater(arena, m.x, m.z) || over) {
    m.sigX = m.x; m.sigZ = m.z;
    sigPhase(sim, m, t, SIG.DIVE_SINK, g.sinkSeconds, m.x, m.z);
    return;
  }
  const d = Math.sqrt(m.x * m.x + m.z * m.z);
  const ux = d > EPS ? m.x / d : -Math.sin(m.yaw), uz = d > EPS ? m.z / d : -Math.cos(m.yaw);
  const step = g.runSpeed * dt;
  m.x += ux * step; m.z += uz * step;
  m.yaw = approachAngle(m.yaw, yawOf(ux, uz), t.turnRate * dt);
  sigPt.x = m.x; sigPt.z = m.z;
  clampArena(sim, m);
  if (sigPt.x !== m.x || sigPt.z !== m.z) { m.x = sigPt.x; m.z = sigPt.z; m.sigT = 0; }   // the arena edge: sinks next tick
}

const DIVE_POINTS = 16;   // candidate surfacing points round the island (every 22.5 deg)

/**
 * Under the sea: picks where it comes up - one of DIVE_POINTS points on the circle shoreRadius + (deepRadius - shoreRadius)
 * x shoreShare, at least diveMinMove x its size from where it dived, the one most behind the living mechs' backs (sum of
 * dot(mech facing, direction mech -> point), the lowest; first one on a tie) - and goes there hidden.
 */
function diveUnder(sim, m, t, g) {
  const S = sim.rules.defense.hunter.signatures;
  const w = sim.world.arena.water;
  m.heavy = false;
  m.y = hiddenY(sim, m);
  const rad = w ? w.shoreRadius + (w.deepRadius - w.shoreRadius) * g.shoreShare : Math.sqrt(m.x * m.x + m.z * m.z);
  const minMove = S.diveMinMove * m.scale;
  const mechs = sim.mechs;
  let best = -1, bestScore = Infinity, far = -1, farD = -1;
  for (let k = 0; k < DIVE_POINTS; k++) {
    const a = (k * 2 * Math.PI) / DIVE_POINTS;
    sigPt.x = Math.sin(a) * rad; sigPt.z = Math.cos(a) * rad;
    clampArena(sim, m);
    const mx = sigPt.x - m.sigX, mz = sigPt.z - m.sigZ;
    const md = Math.sqrt(mx * mx + mz * mz);
    if (md > farD) { farD = md; far = k; }
    if (md < minMove) continue;
    let score = 0;
    for (let i = 0; i < mechs.length; i++) {
      const o = mechs[i];
      if (!o.alive) continue;
      const fy = o.legYaw + o.twist;
      const dx = sigPt.x - o.x, dz = sigPt.z - o.z;
      const d = Math.sqrt(dx * dx + dz * dz);
      if (d > EPS) score += (-Math.sin(fy) * dx - Math.cos(fy) * dz) / d;
    }
    if (score < bestScore - EPS) { bestScore = score; best = k; }
  }
  const k = best >= 0 ? best : far;
  const a = (k * 2 * Math.PI) / DIVE_POINTS;
  sigPt.x = Math.sin(a) * rad; sigPt.z = Math.cos(a) * rad;
  clampArena(sim, m);
  m.x = m.prevX = sigPt.x; m.z = m.prevZ = sigPt.z;
  if (m.x * m.x + m.z * m.z > EPS) m.yaw = m.prevYaw = yawOf(-m.x, -m.z);   // facing the island
  sigPhase(sim, m, t, SIG.DIVE_UNDER, g.underSeconds, m.x, m.z);
}

/** Up out of the sea at its point: the wave monster's rise (EMERGE, def.hunter.emergeSeconds / emergeDepth); HP mark anew */
function diveSurface(sim, m, t) {
  const H = sim.world.defense.hunter;
  m.sigHp = m.hp;
  endSig(sim, m, SIG_END.DONE);
  m.heavy = t.heavy;
  if (H.emergeSeconds > 0) { m.state = MONSTER_STATE.EMERGE; m.timer = H.emergeSeconds; m.y = -H.emergeDepth * m.height; }
}

// ---- pull

/** Its beak (the tentacles' root): mouthShare of its height up, its radius ahead -> sigPt */
function beakPoint(m) {
  sigPt.x = m.x - Math.sin(m.yaw) * m.radius; sigPt.z = m.z - Math.cos(m.yaw) * m.radius;
}

/**
 * The end of the aim: the tentacles fly at the mech's place NOW (aim fixed: stepping aside dodges them) at tentacleSpeed,
 * up to maxRange x its size + catchRadius past its beak. sigX / sigZ = the tip, sigVX / sigVZ = its velocity, sigLen = the
 * distance left.
 */
function shootTentacles(sim, m, t, g) {
  const o = m.sigTarget >= 0 ? sim.mechs[m.sigTarget] : null;
  beakPoint(m);
  let dx = o && o.alive ? o.x - sigPt.x : -Math.sin(m.yaw), dz = o && o.alive ? o.z - sigPt.z : -Math.cos(m.yaw);
  const d = Math.sqrt(dx * dx + dz * dz);
  if (d > EPS) { dx /= d; dz /= d; } else { dx = -Math.sin(m.yaw); dz = -Math.cos(m.yaw); }
  m.sigX = sigPt.x; m.sigZ = sigPt.z;
  m.sigVX = dx * g.tentacleSpeed; m.sigVZ = dz * g.tentacleSpeed;
  m.sigLen = Math.max(d, 0) + g.catchRadius;
  const maxLen = g.maxRange * m.scale + m.radius + sim.rules.mech.radius + g.catchRadius;
  if (m.sigLen > maxLen) m.sigLen = maxLen;
  m.yaw = yawOf(dx, dz);
  sigPhase(sim, m, t, SIG.PULL_SHOT, g.tentacleSpeed > 0 ? m.sigLen / g.tentacleSpeed : 0,
    m.sigX + dx * m.sigLen, m.sigZ + dz * m.sigLen);
}

/**
 * The tentacles fly: the first living mech on the ground within catchRadius (+ mech radius) of the tip is caught - unless
 * a raised arm shield covers it from the monster (they bounce off: SIG_END.SHIELD) - and dragged (PULL_DRAG). Nobody
 * caught by the end of their flight: MISSED (recover).
 */
function stepTentacles(sim, m, t, g, dt) {
  const H = sim.rules.defense.hunter.attacks;
  const step = g.tentacleSpeed * dt;
  const s = step < m.sigLen ? step : m.sigLen;
  const v = g.tentacleSpeed > EPS ? 1 / g.tentacleSpeed : 0;
  m.sigX += m.sigVX * v * s; m.sigZ += m.sigVZ * v * s;
  m.sigLen -= s;
  const mechs = sim.mechs;
  const arena = sim.world.arena;
  const reach = g.catchRadius + sim.rules.mech.radius;
  let best = -1, bestD = reach * reach;
  for (let i = 0; i < mechs.length; i++) {
    const o = mechs[i];
    if (!o.alive || o.protect > 0 || o.downed > 0 || o.pulledBy >= 0 || feetOf(arena, o) > H.leapAirTolerance) continue;
    const dx = o.x - m.sigX, dz = o.z - m.sigZ;
    const d2 = dx * dx + dz * dz;
    if (d2 <= bestD) { bestD = d2; best = i; }
  }
  if (best >= 0) {
    const o = mechs[best];
    m.sigTarget = best;
    m.strikeTarget = best;   // [C112 review] caught another mech than aimed at: the client draws PULL_BITE on this one
    if (raisedShieldCover(sim, o, m.x, m.z) >= 0) { endSig(sim, m, SIG_END.SHIELD, g.recover); return; }
    if (o.actMove !== ACT_MOVE.NONE) stopActive(o);
    o.speed = 0; o.strafeSpeed = 0; o.sprinting = false;
    o.pulledBy = m.slot;
    m.sigHp = m.hp;
    sigPhase(sim, m, t, SIG.PULL_DRAG, g.maxDragSeconds, o.x, o.z);
    return;
  }
  if (m.sigLen <= EPS) endSig(sim, m, SIG_END.MISSED, g.recover);
}

/**
 * [C112] Drags mech o `dist` m towards (mx, mz) but no closer than `gap` centre to centre (knockMech: out of obstacles,
 * on the island). Shared with ClientPredictor (it replays the drag of its own mech). Returns the distance left to the gap.
 */
export function dragMech(sim, o, mx, mz, gap, dist, step) {
  const dx = mx - o.x, dz = mz - o.z;
  const d = Math.sqrt(dx * dx + dz * dz);
  const left = d - gap;
  if (!(left > 0) || d < EPS) return 0;
  const s = dist < left ? dist : left;
  knockMech(sim, o, dx / d, dz / d, s, step, true);
  return left - s;
}

/** Centre-to-centre distance a pulled mech is dragged to (its beak + holdGap x its size) */
export function pullGap(sim, m, g) {
  return m.radius + sim.rules.mech.radius + g.holdGap * m.scale;
}

/** Dragging: broken by breakShare x maxHp lost, its mech's death / reset, maxDragSeconds; at its beak: the bite */
function stepDrag(sim, m, t, g, dt, over) {
  const o = m.sigTarget >= 0 ? sim.mechs[m.sigTarget] : null;
  if (!o || !o.alive || o.pulledBy !== m.slot) { endSig(sim, m, SIG_END.RESET, g.recover); return; }
  if (m.sigHp - m.hp >= g.breakShare * m.maxHp - EPS && g.breakShare > 0) { endSig(sim, m, SIG_END.BROKEN, g.recover); return; }
  if (over) { endSig(sim, m, SIG_END.TIMEOUT, g.recover); return; }
  faceSigTarget(sim, m, t, dt);
  const H = sim.rules.defense.hunter.attacks;
  const step = sim.world.act ? sim.world.act.stepHeight : H.knockStepHeight;
  const left = dragMech(sim, o, m.x, m.z, pullGap(sim, m, g), g.dragSpeed * dt, step);
  if (left > sim.rules.defense.hunter.signatures.arriveDistance) return;
  // at its beak: let go and bite (may knock down)
  letGo(sim, m);
  sigPhase(sim, m, t, SIG.PULL_BITE, sim.rules.defense.strikeSeconds, o.x, o.z);
  const at = g.atk;
  const damage = at.damage * m.dmgMul * m.atkNorm;
  const mechR = sim.rules.mech.radius;
  const dx = o.x - m.x, dz = o.z - m.z;
  const d = Math.sqrt(dx * dx + dz * dz);
  const k = d > EPS ? mechR / d : 0;
  const hx = o.x - dx * k, hz = o.z - dz * k, hy = feetOf(sim.world.arena, o) + o.def.aimY;
  const res = damageMechByMonster(sim, o, damage, at.shieldDrain, m.slot, m.x, m.z, hx, hy, hz);
  if (res !== MONSTER_HIT.NONE) huntHit(sim, m, at, o, res, damage, hx, hy, hz);
}

// ---- twin heads

/**
 * The second head (every tick of a twin head type in use, in WALK / WINDUP / ATTACK / RECOVER / BITE_HOLD): ready, it
 * winds up at the nearest living mech in reach (maxRange x its size + biteReachSlack, edge to edge) and arcDeg in front -
 * not the one the first head is busy with - and bites it after windup s (HEADS_BITE for strikeSeconds). Its own cooldown.
 */
function stepHeads(sim, m, t, dt) {
  const g = t.sig;
  if (m.sig === SIG.HEADS_WIND) {
    m.sigT -= dt;
    if (m.sigT <= TIMER_SNAP) headBite(sim, m, t, g);
    return;
  }
  if (m.sig === SIG.HEADS_BITE) {
    m.sigT -= dt;
    if (m.sigT <= TIMER_SNAP) endSig(sim, m, SIG_END.DONE);
    return;
  }
  const st = m.state;
  if (m.sigCool > 0 || st === MONSTER_STATE.EMERGE || st === MONSTER_STATE.LEAP || st === MONSTER_STATE.DYING) return;
  const busy = st === MONSTER_STATE.WALK ? -1 : m.strikeTarget;
  const pick = headTarget(sim, m, g, busy);
  if (pick < 0) return;
  m.sigTarget = pick;
  m.sigCool = scaledCool(sim, m, g.cooldown);   // [C134] x coolMul
  const o = sim.mechs[pick];
  sigPhase(sim, m, t, SIG.HEADS_WIND, g.windup, o.x, o.z);
}

/** The nearest living mech for the second head (in reach and arc, not `busy`), -1 none */
function headTarget(sim, m, g, busy) {
  const R = sim.rules.defense;
  const mechR = sim.rules.mech.radius;
  const reach = m.radius + mechR + g.atk.maxRange * m.scale + R.hunter.attacks.biteReachSlack;
  const mechs = sim.mechs;
  let best = -1, bestD = reach;
  for (let i = 0; i < mechs.length; i++) {
    const o = mechs[i];
    if (!o.alive || i === busy || o.protect > 0 || o.alt > m.height + R.strikeReachUp) continue;
    const dx = o.x - m.x, dz = o.z - m.z;
    const d = Math.sqrt(dx * dx + dz * dz);
    if (d <= bestD && inArc(m, dx, dz, d, g.atk.arcCos)) { bestD = d; best = i; }
  }
  return best;
}

/** The second head bites its mech if it is still in reach and arc (a bite into the air otherwise) */
function headBite(sim, m, t, g) {
  const R = sim.rules.defense;
  const mechR = sim.rules.mech.radius;
  const at = g.atk;
  const i = m.sigTarget;
  const o = i >= 0 ? sim.mechs[i] : null;
  sigPhase(sim, m, t, SIG.HEADS_BITE, g.strikeSeconds, m.x, m.z);
  const damage = at.damage * m.dmgMul * m.atkNorm;
  if (o && o.alive) {
    const dx = o.x - m.x, dz = o.z - m.z;
    const d = Math.sqrt(dx * dx + dz * dz);
    const reach = m.radius + mechR + at.maxRange * m.scale + R.hunter.attacks.biteReachSlack;
    if (d <= reach && inArc(m, dx, dz, d, at.arcCos) && !(o.alt > m.height + R.strikeReachUp)) {
      const k = d > EPS ? mechR / d : 0;
      const hx = o.x - dx * k, hz = o.z - dz * k, hy = feetOf(sim.world.arena, o) + o.def.aimY;
      const res = damageMechByMonster(sim, o, damage, at.shieldDrain, m.slot, m.x, m.z, hx, hy, hz);
      if (res !== MONSTER_HIT.NONE) { huntHit(sim, m, at, o, res, damage, hx, hy, hz, HUNT_HOOK_HEAD2); return; }
    }
  }
  const e = sim.events.push(EV.MONSTER_ATTACK, m.slot, WHIFF, 0,
    m.x - Math.sin(m.yaw) * m.radius, m.height * R.muzzleHeightShare, m.z - Math.cos(m.yaw) * m.radius);
  if (e) { e.u = m.id; e.v = HUNT_HOOK_HEAD2; }
}

// ---- guards

/**
 * [C112] An EMP stun on a monster in a signature move (stepMonsters): hidden / rolling it is ignored (true = step on);
 * aiming / shooting / dragging tentacles it ends the pull; the other phases simply wait out the stun (false).
 */
function sigStunned(sim, m) {
  if (sigHidden(m) || m.sig === SIG.ROLL || m.sig === SIG.DIVE_SINK) return true;
  if (m.sig >= SIG.PULL_AIM && m.sig <= SIG.PULL_DRAG) endSig(sim, m, SIG_END.STUNNED);
  return false;
}

/**
 * [C112] The mechs' side of a pull (every tick while signatures are in use; host only): a pulled mech whose monster no
 * longer drags it (dead, another phase, another mech) is free at once
 */
function stepPulled(sim) {
  const mechs = sim.mechs;
  const list = sim.monsters.list;
  for (let i = 0; i < mechs.length; i++) {
    const p = mechs[i];
    if (!(p.pulledBy >= 0)) continue;
    const m = p.pulledBy < list.length ? list[p.pulledBy] : null;
    if (m && m.alive && m.sig === SIG.PULL_DRAG && m.sigTarget === i && p.alive) continue;
    p.pulledBy = -1;
  }
}

// ------------------------------------------------------------------------------------------------ damage

/**
 * Damage to the monster in `slot` from a mech (owner = mech index, -1 = unknown) at the hit point (shots, beams, melee).
 * The shooter becomes its target (within aggroLose; [C148] a jungle camp monster without a living target within
 * aggroLose takes it at any range, its camp mates too). Returns true when it died. A decided round keeps its score.
 * flags = EV_FLAG bits added to its HIT_MONSTER (C61: WEAK; `amount` already includes the weak spot multiplier).
 * C74: structure = the turret that fired (owner -1): it draws a monster without a mech target (within aggroLose).
 */
export function damageMonster(sim, slot, amount, owner, hx, hy, hz, flags = 0, structure = -1) {
  const m = sim.monsters.list[slot];
  if (!m.alive || !(amount > 0) || sim.winnerTeam >= 0) return false;
  if (m.sig !== SIG.NONE) {   // [C112] under the ground / sea: untouchable; a rolling ball: only its weak spots take it all
    if (sigHidden(m)) return false;
    if ((m.sig === SIG.ROLL_CURL || m.sig === SIG.ROLL) && (flags & EV_FLAG.WEAK) === 0) {
      amount *= sim.world.defense.types[m.type].sig.bodyShare;
      if (!(amount > 0)) return false;
    }
  }
  const applied = amount < m.hp ? amount : m.hp;
  m.hp -= amount;
  m.hitTick = sim.tick;
  m.lastHitBy = owner;
  if (m.camp >= 0 && owner >= 0) noteMonsterHit(sim, slot, owner);   // [C148] Steelfront jungle: assist money
  const shooter = owner >= 0 ? sim.mechs[owner] : null;
  if (shooter) shooter.stats.monsterDamage += applied;
  const hunt = sim.defense?.hunt;   // [C105] Monster Hunter: the wave's share of every mech (points after the wave); [C125] none in the jungle
  if (hunt && shooter && owner < hunt.dealt.length) hunt.dealt[owner] += applied;
  const e = sim.events.push(EV.HIT_MONSTER, slot, m.type, applied, hx, hy, hz);
  if (e) { e.d = owner; e.u = m.id; e.f |= flags; }
  if (m.hp > 0) {
    if (m.state === MONSTER_STATE.BITE_HOLD) holdHit(sim, m, owner, shooter);   // [C109] released by melee / lost HP?
    if (m.state === MONSTER_STATE.WALK) m.dodgeWant = true;   // [C107] agility: may dodge at its next think (Defense: unread)
    // [C125] a leashed jungle monster walking home ignores its hitters (always false outside the jungle)
    if (shooter && shooter.alive && m.target !== owner && m.calm <= 0 && !m.homing) {
      const t = sim.world.defense.types[m.type];
      const dx = shooter.x - m.x, dz = shooter.z - m.z;
      const d2 = dx * dx + dz * dz;
      // [C148] a camp monster takes a hitter from beyond aggroLose (any range, campHitter) only while it has no living target
      // within aggroLose: a far sniper never pulls a boss off the mech it is fighting (nor out past its leash to heal it)
      const lose2 = t.aggroLose * t.aggroLose;
      const cur = m.target >= 0 ? sim.mechs[m.target] : null;
      const cx = cur ? cur.x - m.x : 0, cz = cur ? cur.z - m.z : 0;
      const busy = cur !== null && cur.alive && cx * cx + cz * cz <= lose2;
      if (d2 <= lose2 || (m.camp >= 0 && !busy && campHitter(sim, m, sim.jungle.camps[m.camp], owner))) {
        takeTarget(m, owner, Math.sqrt(d2)); m.direct = false; clearRing(m); m.thinkTimer = 0;
        m.structure = -1;   // C74: the mech now (a wall in the way is taken again when it walks into it)
        if (m.camp >= 0) campAlert(sim, m, owner);   // [C148] the whole camp answers the shot
      }
    } else if (structure >= 0 && m.structure < 0 && m.target < 0 && m.calm <= 0 && sim.structures) {   // C74: turret aggro
      const s = sim.structures.list[structure];
      const t = sim.world.defense.types[m.type];
      if (s.active && distToBox(m.x, m.z, s.box) <= t.aggroLose) { m.structure = structure; m.structureSight = true; clearRing(m); m.thinkTimer = 0; }
    }
    return false;
  }
  killMonster(sim, m, owner, flags);
  return true;
}

/**
 * [C33] Was the killing hit of mech k on monster m a melee strike? A melee weapon (weapon.kind from the data's weapon type) of k
 * struck this very tick (weapons.js stepMelee sets arm.firedTick before it applies the hit) and m is within that weapon's reach
 * (+ the mech radius, the monster's radius and the mech's bound, as stepMelee aims and casts). A shell / beam of the same mech in
 * the same tick that kills a monster farther away is not counted. Reads the state only (deterministic, no allocation).
 */
function meleeKill(sim, k, m) {
  const arms = k.arms;
  for (let i = 0; i < arms.length; i++) {
    const a = arms[i];
    const w = a.weapon;
    if (w.kind !== WEAPON_KIND.melee || a.firedTick !== sim.tick) continue;
    const dx = m.x - k.x, dz = m.z - k.z;
    const r = w.reach + sim.rules.mech.radius + m.radius + k.def.bound;
    if (dx * dx + dz * dz <= r * r) return true;
  }
  return false;
}

function killMonster(sim, m, killer, flags = 0) {
  const def = sim.world.defense;
  const t = def.types[m.type];
  const tier = def.tiers[m.tier];
  if (m.state === MONSTER_STATE.BITE_HOLD) releasePin(sim, m, PIN_RELEASE.KILLED, killer);   // [C109] the held mech stands up
  if (m.sig !== SIG.NONE) endSig(sim, m, SIG_END.KILLED);   // [C112] a dragged mech is free
  if (beaming(sim, m)) endBeam(sim, m);   // [C113 round 2] the beam goes out with it
  m.alive = false;
  m.hp = 0;
  m.heavy = t.heavy;   // [C107] a leap clears it high in the air (stepLeap): back to its type's
  clearRing(m);
  m.structure = -1;
  if (sim.defense?.hunt && sim.winnerTeam < 0) sim.defense.hunt.killer = killer;   // [C105] the kill bonus (payHunt); [C125] jungle: none
  if (sim.crystals && def.build) {   // C74: a crystal where it died (its type's points, + weakSpot points for a weak-spot kill)
    const b = def.build;
    dropCrystal(sim, m.x, m.z, b.typePoints[m.type] + ((flags & EV_FLAG.WEAK) !== 0 ? b.weakPoints : 0));
  }
  m.state = MONSTER_STATE.DYING;
  // [C132] the Monster Hunter giants die longer (their death animation); Defense as before
  m.timer = t.hunt ? (sim.rules.defense.hunter?.dyingSeconds ?? sim.rules.defense.dyingSeconds) : sim.rules.defense.dyingSeconds;
  m.homing = false;   // [C125]
  const d = sim.defense ?? sim.jungle.tally;   // [C125] a Steelfront jungle counts into its tally (its money: steelfrontJungle.js)
  d.alive--;
  d.killed++;
  d.killedTotal++;
  if (m.boss) d.bossAlive--;
  const k = killer >= 0 ? sim.mechs[killer] : null;
  if (k) {
    const s = k.stats;
    s.monsterKills++;
    if (m.boss) s.bossKills++;
    s.monsterXp += t.xp * tier.reward;
    s.monsterCredits += t.credits * tier.reward;
    if (s.monsterKillsByType) s.monsterKillsByType[m.type]++;
    if (s.monsterKillsByTier) s.monsterKillsByTier[m.tier]++;
    if (meleeKill(sim, k, m)) s.monsterKillsMelee++;   // [C33] achievements: kills with a melee weapon
  }
  const e = sim.events.push(EV.MONSTER_KILLED, m.slot, m.type, m.tier, m.x, 0, m.z);
  if (e) { e.d = killer; e.u = m.id; e.v = m.boss ? 1 : 0; }
}

/**
 * A monster projectile (team TEAM.MONSTERS) hit something (ArenaSim.onProjectileHit): a mech (arm shield may block it),
 * the building, or the world (IMPACT).
 */
export function monsterProjectileHit(sim, p, hit) {
  if (p.rfx > 0 && rangedProjectileHit(sim, p, hit)) return;   // [C113] a ranged signature's effect (off: p.rfx is 0)
  if (hit.surface === SURFACE.MECH) {
    // C83: its damage kind; evasion / deflection were rolled by ArenaSim.onProjectileHit (avoid = false)
    damageMechByMonster(sim, sim.mechs[hit.index], p.damage, p.drain, -1, p.sx, p.sz, hit.x, hit.y, hit.z, hit.zone, p.dmgKind, false);
    return;
  }
  if (hit.surface === SURFACE.OBSTACLE && sim.core && hit.index === sim.core.obstacle) {
    damageCore(sim, p.damage, -1, hit.x, hit.y, hit.z);
    return;
  }
  if (hit.surface === SURFACE.OBSTACLE && sim.structures) {   // C74: a structure (a low shot at a mech behind a wall)
    const s = structureOfObstacle(sim, hit.index);
    if (s >= 0) { damageStructure(sim, s, p.damage, -1, hit.x, hit.y, hit.z); return; }
  }
  sim.events.push(EV.IMPACT, hit.surface, 0, 0, hit.x, hit.y, hit.z);
}

/** Living monsters right now (debug / tests; the waves keep sim.defense.alive) */
export function countAlive(pool) {
  let n = 0;
  for (let i = 0; i < pool.list.length; i++) if (pool.list[i].alive) n++;
  return n;
}
