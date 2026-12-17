// STEEL MEN: Crew - a mech in the simulation (block C2: the player and the AI mechs are the same entity). Legs
// (throttle, inertia, turning), torso (holds its world direction while the legs turn, max ±twistMax against the legs,
// rate-limited turning and pitch), heat, parts (damage.js) and weapon arms on mounts (weapons.js). Driven only by the
// command of the tick - from the local input (PlayerController), an AI brain (src/ai) or later the network.
//
// Command (one per mech per tick, always the same shape):
//   { throttle: -1..1 (negative = reverse, scaled to reverseSpeed), turn: -1..1 (legs only, positive = right),
//     strafe: -1..1 (side step relative to the legs, positive = right, scaled to strafeSpeed),
//     legsAlign: bool (the legs slowly turn towards the torso's world direction, legAlignRate),
//     sprint: bool, aimYaw: torso yaw target in the WORLD (rad, 0 = -Z, positive = left),
//     aimPitch: pitch target (rad, positive = up), fireLeft: bool, fireRight: bool, centerTorso: bool,
//     lockTarget: bool (lock button held; a press starts / cancels a lock, lock.js), lockIndex: mech index to lock
//     (a tapped enemy) or -1 = the one nearest to the crosshair,
//     energy: { shield, weapons, move } reactor split (any non-negative numbers, normalised; energy.js),
//     service: bool (C60, Defense: button held; a press starts / ends the service at the building, service.js),
//     buildOp: BUILD_OP (C74, Defense: 0 none, 1 build, 2 cancel, 3 demolish, 4 repair - acts when it changes to a
//     non-zero op, structures.js buildCommand), buildType (structure type index), buildX / buildZ (centre, m),
//     buildRot (quarter turns 0..3), buildTarget (structure slot to demolish / repair),
//     upgrade: C78, Defense: 0 none, 1.. = upgrade branch + 1 - buys its next level when it changes to non-zero, upgrades.js,
//     ability1 / ability2: C85, torso / legs slot held (Q / E: the part's weapon, auxWeapons.js; C86 active abilities),
//     shieldBash: C108, bash with the physical shield arm (an action with no default key; held = pressed) }
//   Trigger flags are named by MECH_SHAPE.mounts[].trigger (new mounts may add flags).
// C108 raised shield: the trigger of a mount with def.mounts[i].shieldRaise (a workshop shield arm) raises its shield
// instead of firing (stepShieldRaise: mech.shieldUp[i] 0..1 over damage.shieldRaiseTime / shieldLowerTime, mech.shieldRaise
// = the highest of them). A raised shield covers the torso front (damage.js armShieldCover), slows the legs (legSpeedShare)
// and its arm neither fires nor bashes; cmd.shieldBash bashes with a lowered physical shield (mount.shieldBash) only.
// C60 service (mech.servicing, set only by service.js): the legs stand (no throttle / side step / sprint), the triggers
// are ignored (no shot, blow or beam), legs and torso still turn on the spot. C74 building / repairing (mech.work > 0,
// set only by structures.js) does the same; a move command ends the work there before the body moves.
// C85 stun (mech.stun s > 0, set only by auxWeapons.js - an EMP): no throttle / side step / sprint / turning, the torso
// holds still, no shot; it runs down in stepMechBody (the client's prediction counts it the same way).
// C109 knock-down (mech.downed > 0, set / ended only by monsters.js in Monster Hunter): the legs stand and do not turn,
// the torso turns at most pin.twist off the legs (twistLimit), the pitch gets pin.lie on top (lieOf: the cockpit lies
// back), no shield raise / active ability; shots, melee and slot weapons go on. downed counts the s held here.
// Out-of-range or non-numeric values are clamped / zeroed (a command may come from the network).
// State keeps the torso as `twist` relative to the legs (world torso yaw = legYaw + twist).

import { angleDiff, approach, approachAngle, clamp, lerp, wrapAngle } from './math.js';
import { pushCircleOutOfCircle, pushCircleOutOfRect } from './collision.js';
import { EV } from './events.js';
import { weaponHandler } from './weapons.js';
import { checkHeat, addShotHeat } from './heat.js';
import { stepEnergy, ENERGY_SHARES } from './energy.js';
import { stepLock, resetLock, LOCK } from './lock.js';
import { aimPoint, createAim, muzzlePoint } from './aim.js';
import { collideBarriers, clampToIsland, waterSlowAt } from './barriers.js';   // [C68], [C106] island boundary / shallows
import { gatherStatic } from './obstacleGrid.js';   // [C138] broadphase of the static obstacles
import { clearMechStatus } from './monsterSig.js';   // [C113] ranged signature statuses (import-free module)
import { resetAbilities } from './abilities.js';   // [C83] passive part abilities: state of the pools
import { createAuxSlots, resetAux } from './auxWeapons.js';   // [C85] torso / legs slot weapons, stun
import { resetActive, activeCommand, stepActiveMove, stepVertical, stopActive, aboveObstacle, feetOf, ACT_MOVE }
  from './activeAbilities.js';   // [C86] active abilities: jumps, charge, cloak; height over the ground (alt)

export { torsoToWorld, eyePosition, aimDirection } from './aim.js';

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const EVEN = 1 / ENERGY_SHARES;
const STUN_SNAP = 1e-6;   // C85: stun left within this of 0 counts as over (float sums of dt)

/** A neutral command object (reuse one per source; fields are overwritten every tick) */
export const createCommand = () => ({
  throttle: 0, turn: 0, strafe: 0, legsAlign: false, sprint: false, aimYaw: 0, aimPitch: 0,
  fireLeft: false, fireRight: false, centerTorso: false, lockTarget: false, lockIndex: -1, service: false,
  buildOp: 0, buildType: 0, buildX: 0, buildZ: 0, buildRot: 0, buildTarget: -1,   // C74 (structures.js)
  upgrade: 0,   // C78: Defense upgrade purchase, 0 none, 1.. = branch + 1 (upgrades.js upgradeCommand, an edge)
  shopSlot: 0, shopItem: 0,   // C126: Steelfront purchase, slot 0 none / 1.. = slot + 1, item = team offer index (steelfrontShop.js)
  ability1: false, ability2: false,   // C85: torso / legs slot held (auxWeapons.js)
  shieldBash: false,   // C108: bash with the physical shield arm (stepMechWeapons)
  energy: { shield: EVEN, weapons: EVEN, move: EVEN },
});

/** [C109] The command a knocked-down mech's active abilities see (no jump / charge / cloak press; never written) */
const NO_ACTIVE = createCommand();

/** Sets a command to neutral (no input) */
export function clearCommand(cmd) {
  cmd.throttle = 0; cmd.turn = 0; cmd.strafe = 0; cmd.legsAlign = false; cmd.sprint = false;
  cmd.aimYaw = 0; cmd.aimPitch = 0;
  cmd.fireLeft = false; cmd.fireRight = false; cmd.centerTorso = false;
  cmd.lockTarget = false; cmd.lockIndex = -1; cmd.service = false;
  cmd.buildOp = 0; cmd.buildType = 0; cmd.buildX = 0; cmd.buildZ = 0; cmd.buildRot = 0; cmd.buildTarget = -1;   // C74
  cmd.upgrade = 0;   // C78
  cmd.shopSlot = 0; cmd.shopItem = 0;   // C126
  cmd.ability1 = false; cmd.ability2 = false;   // C85
  cmd.shieldBash = false;   // C108
  if (!cmd.energy) cmd.energy = { shield: EVEN, weapons: EVEN, move: EVEN };
  cmd.energy.shield = EVEN; cmd.energy.weapons = EVEN; cmd.energy.move = EVEN;
}

/**
 * @param {object} spawn  world.arena.mechSpawns[i]: { def, team, x, z, yaw, ai }
 * @param {number} index  index in sim.mechs
 */
export function createMech(spawn, index) {
  const def = spawn.def;
  const arms = [];
  for (const mount of def.mounts) {
    if (!mount.weapon) continue;
    arms.push({
      index: arms.length,
      mount,
      weapon: mount.weapon,
      handler: weaponHandler(mount.weapon.type),
      alive: true,          // false once the part carrying it is destroyed
      cooldown: 0,          // seconds until the next shot may fire (may go negative within a tick of rapid fire)
      ammo: mount.weapon.magazine,
      reloadTimer: 0,       // > 0 while reloading
      // [C54] magazine refill (stepMagazineRefill): s left of the delay after the last shot, then s left of the step
      refillWait: mount.weapon.refillDelay,
      refillTimer: mount.weapon.refillInterval,
      trigger: false,       // trigger held this tick
      dryLatched: false,    // DRY_FIRE already reported for this pull
      firedTick: -1,        // last tick this arm fired (HUD / view)
      rayTick: -1,          // [C149] tick of its last hitscan shot (weapons.js fireShotRay; the ray in beamSX..beamZ, view trace)
      swingHeld: false,     // melee: trigger held last tick (one strike per press)
      // [C13] arm raise (stepArmRaise): 0 = hanging along the body .. 1 = up and aiming (only then it fires)
      raise: 0,
      raiseIdle: 0,         // seconds without trigger (the arm lowers after world.armRaise.holdSeconds)
      swingTimer: -1,       // melee: wind-up left of the pending blow (s), -1 = none
      meleeVariant: -1,     // [C121] melee: attack variant of the current / last blow (weapons.js, 0..MELEE_VARIANTS.wrap-1)
      raiseShot: false,     // shot weapons: a press on a lowered arm commits one shot once it is up (like a blow)
      beamOn: false,       // laser: beam on this tick; beam from (beamS*) to (beam*) for the view
      beamHit: -1,          // laser: body under the beam (accuracy counts once per body)
      beamSX: 0, beamSY: 0, beamSZ: 0, beamX: 0, beamY: 0, beamZ: 0,
    });
  }
  const m = {
    index,
    team: spawn.team,
    def,
    spawn,
    x: 0, z: 0, prevX: 0, prevZ: 0,
    legYaw: 0, prevLegYaw: 0,
    twist: 0, prevTwist: 0,
    pitch: 0, prevPitch: 0,
    legCos: 1, legSin: 0, torsoCos: 1, torsoSin: 0,   // cached for hit tests
    speed: 0, sprinting: false, throttle: 0, turn: 0,
    strafeSpeed: 0, strafe: 0,   // side-step velocity (m/s, + = right of the legs) and its command
    partHp: def.parts.map((p) => p.hp),
    armShieldHp: def.mounts.map((mt) => mt.shieldHp),   // arm shield HP per mount (block C8; 0 = none / broken)
    // [C108] raise of each mount's arm shield 0 (passive, C8) .. 1 (raised in front of the torso), stepShieldRaise;
    // shieldRaise = the highest of them (HUD, AI, C109)
    shieldUp: new Float64Array(def.mounts.length),
    shieldRaise: 0,
    shieldMove: 1,        // [C108] leg speed factor of the raised shield (legSpeedShare; exactly 1 when lowered)
    // [C145] Steelfront: x every stat of every part from the match time (steelfrontGrowth.js stepGrowth; hidden: damage.js
    // divides hits by it, abilities.js attackFactor multiplies the own weapons) - 1 in every other mode
    growth: 1,
    hp: def.maxHp, maxHp: def.maxHp,
    mobility: 1,          // leg speed share (damaged legs)
    turnShare: 1,         // leg turn rate share (damaged legs)
    heat: 0, overheated: false,
    alive: true,
    deathTick: -1,
    killer: -1,
    lastHitTick: -1,
    lastHitBy: -1,        // block C20: mech index of the last hit's shooter (-1 = none / a turret; AI threat in FFA)
    arms,
    // reactor energy (energy.js): current split and the factors it gives; shield
    energy: { shield: EVEN, weapons: EVEN, move: EVEN },
    moveSpeedFactor: 1, moveTurnFactor: 1, coolFactor: 1, fireRateFactor: 1, shieldRegenFactor: 1,
    shield: 0, shieldMax: 0, shieldDelay: 0, overload: -1,
    // [C83] passive part abilities (abilities.js): personal part shield and the area shield this mech bears (pools in
    // HP; *Max / *Regen / *Cap[kind] / areaShieldRadius derived from the living parts every tick), self-repair quiet
    // time (s since the last hit or own shot, up to the regen delay) and whether it is repairing now
    partShield: 0, partShieldMax: 0, partShieldRegen: 0, partShieldCap: new Float64Array(2),
    areaShield: 0, areaShieldMax: 0, areaShieldRegen: 0, areaShieldRadius: 0, areaShieldCap: new Float64Array(2),
    regenIdle: 0, regenOn: false, regenHitTick: -1,   // regenHitTick: tick of the last hit (stepAbilities: no idle time then)
    // target lock (lock.js)
    lockState: LOCK.NONE, lockTarget: -1, lockProgress: 0, lockLostTimer: 0, lockHeld: false,
    // round statistics of this mech (block C4b; sim.stats = mech 0's, plus ticks). Hits count every body / target hit,
    // kills / damageDealt / partsDestroyed only against the other team. Block C15: kills = enemy mechs only,
    // targetsDestroyed = test-arena targets; partsDestroyed = partsLegs + partsTorso + partsArm (flat numbers, by role).
    // Block C24 (Defense): monsterKills / bossKills = monsters / bosses this mech killed (last hit), monsterDamage = damage
    // it dealt to monsters, monsterXp / monsterCredits = the killed monsters' xp / credits x their tier's reward (block
    // C26 pays them), deaths = times it was destroyed. Per type / tier counts: stats.monsterKillsByType[type] /
    // monsterKillsByTier[tier] (arrays added by the Defense mode only, src/sim/defense.js).
    // Block C33 (achievements): partsLost = own parts destroyed (any source, the core included), monsterKillsMelee = monsters
    // this mech killed with the last hit of a melee weapon (weapon.type 'melee' of the data, src/sim/monsters.js).
    stats: {
      shots: 0, hits: 0, kills: 0, damageTaken: 0, damageDealt: 0, partsDestroyed: 0,
      targetsDestroyed: 0, partsLegs: 0, partsTorso: 0, partsArm: 0,
      monsterKills: 0, bossKills: 0, monsterDamage: 0, monsterXp: 0, monsterCredits: 0, deaths: 0,
      partsLost: 0, monsterKillsMelee: 0,   // [C33]
      pins: 0, rescues: 0,   // [C109] Monster Hunter: times knocked down / mechs freed by its hit (rewards later)
    },
    protect: 0,           // block C24: s of damage protection left after a respawn (damage.js ignores hits meanwhile)
    // block C60 (Defense): armsBreak = the world's rule armBreaks (an arm at 0 HP stays on the mech, damage.js
    // partPresent; set once by ArenaSim, constant); servicing = in the service at the building (service.js);
    // serviceHeld = the command's service button last tick (a press = held now, not last tick)
    armsBreak: false,
    servicing: false,
    serviceHeld: false,
    // block C74 (Defense, structures.js): work = WORK (0 none, 1 building, 2 repairing) - stands and does not fire like
    // the service; workSlot = the structure it works on (-1 none); buildOpHeld = the command's buildOp last tick (edge)
    work: 0,
    workSlot: -1,
    buildOpHeld: 0,
    // block C85 (auxWeapons.js): torso / legs slot states (weapon, ammo per life, cooldown, running volley) and the
    // EMP stun (s left; no movement, turning or shot)
    aux: createAuxSlots(),
    stun: 0,
    // block C109 (Monster Hunter knock-down, monsters.js): downed = s held under a monster (> 0 = knocked down: legs
    // stand, torso ±pin.twist, cockpit lying back pin.lie, no shield / jump / charge / cloak; shots and melee go on),
    // pinnedBy = the holding monster's slot (-1 none), pinProtect = s left of no new knock-down after standing up
    downed: 0,
    pinnedBy: -1,
    pinLie: 0,          // [C109 C111] rad: this hold's cockpit tilt (monsters.js holdPose; up to a tall head, down to a low one)
    pinProtect: 0,
    pulledBy: -1,       // [C112] slot of the monster whose tentacles drag it (monsters.js PULL_DRAG; -1 none)
    // [C113] Monster Hunter ranged signature statuses (monsterSig.js clearMechStatus / stepMechStatus; 0 / 1 = none, always
    // so with the signatures off): slowT s x slowMul legs, lockT s shield locked, blind / ink / sway 0..1 over *T s
    slowT: 0, slowMul: 1, lockT: 0, blind: 0, blindT: 0, ink: 0, inkT: 0, sway: 0, swayT: 0,
    // block C92 (campaign, set only by campaign.js; other modes keep these values): offstage = a unit not spawned yet
    // (no collision, no target, hidden), invulnerable = a protected unit (damage.js, sides.js), neutral = a neutral side
    // (sides.js), damageScale = x every hit on it (a boss's shield, training), minCoreShare = its core never drops below
    // this share of its HP (training), campaignGroup = index of its group in the mission plan (-1 = none / the player)
    offstage: false,
    invulnerable: false,
    neutral: false,
    damageScale: 1,
    minCoreShare: 0,
    campaignGroup: -1,
    followPlayer: false,   // [C92 QA] campaign ally: MechBrain keeps it near the player while it sees no enemy
  };
  resetAbilities(m);   // [C83] full pools of the definition
  resetAux(m);         // [C85] the definition's slot weapons, full ammo
  resetActive(m);      // [C86] height over the ground (alt), no move / cloak running
  return m;
}

/**
 * The weapon state of an arm as after a respawn: attached, full magazine, no reload, lowered (resetMech; C60: a broken
 * arm brought back by the service)
 */
export function resetArm(a) {
  a.alive = true;
  a.cooldown = 0; a.ammo = a.weapon.magazine; a.reloadTimer = 0; restartRefill(a);   // [C54]
  a.trigger = false; a.dryLatched = false; a.firedTick = -1; a.rayTick = -1;   // [C149]
  a.swingHeld = false; a.beamOn = false; a.beamHit = -1;
  a.raise = 0; a.raiseIdle = 0; a.swingTimer = -1; a.raiseShot = false;
  a.meleeVariant = -1;   // [C121]
}

/** Zeroes a mech's round statistics */
export function resetMechStats(s) {
  s.shots = 0; s.hits = 0; s.kills = 0; s.damageTaken = 0; s.damageDealt = 0; s.partsDestroyed = 0;
  s.targetsDestroyed = 0; s.partsLegs = 0; s.partsTorso = 0; s.partsArm = 0;
  s.monsterKills = 0; s.bossKills = 0; s.monsterDamage = 0; s.monsterXp = 0; s.monsterCredits = 0; s.deaths = 0;
  s.partsLost = 0; s.monsterKillsMelee = 0;   // [C33]
  s.pins = 0; s.rescues = 0;   // [C109]
  if (s.monsterKillsByType) s.monsterKillsByType.fill(0);
  if (s.monsterKillsByTier) s.monsterKillsByTier.fill(0);
}

function updateFrames(m) {
  m.legCos = Math.cos(m.legYaw); m.legSin = Math.sin(m.legYaw);
  const t = m.legYaw + m.twist;
  m.torsoCos = Math.cos(t); m.torsoSin = Math.sin(t);
}

/**
 * [C109] Turns a mech at once to legs (and torso) yaw `legYaw` (a knock-down: it lies facing the monster, monsters.js
 * pinMech). prev* too: the view does not sweep the turn over a tick.
 */
export function setMechFacing(m, legYaw) {
  m.legYaw = m.prevLegYaw = wrapAngle(legYaw);
  m.twist = m.prevTwist = 0;
  updateFrames(m);
}

/** [C109] Torso twist limit (rad) of a mech now: pin.twist while knocked down, else its twistMax (pure, prediction too) */
export function twistLimit(sim, p) {
  const pin = p.downed > 0 ? sim.world.defense?.pin : null;
  return pin ? Math.min(p.def.twistMax, pin.twist) : p.def.twistMax;
}

/** [C109] Pitch (rad) the cockpit of a knocked-down mech tilts by (p.pinLie of its hold, C111; added to its aim pitch), else 0 */
export function lieOf(sim, p) {
  const pin = p.downed > 0 ? sim.world.defense?.pin : null;
  return pin ? (Number.isFinite(p.pinLie) ? p.pinLie : pin.lie) : 0;   // [C109 C111] the hold's tilt by the type's head
}

/**
 * Puts a mech back to its spawn, whole (round start). keepStats = keep its round statistics (block C24: a respawn in the
 * Defense mode); energy / shield: energy.js resetEnergy.
 */
export function resetMech(m, keepStats = false) {
  const s = m.spawn;
  const def = m.def;
  m.x = m.prevX = s.x;
  m.z = m.prevZ = s.z;
  m.legYaw = m.prevLegYaw = s.yaw;
  m.twist = m.prevTwist = 0;
  m.pitch = m.prevPitch = 0;
  m.speed = 0; m.sprinting = false; m.throttle = 0; m.turn = 0;
  m.strafeSpeed = 0; m.strafe = 0;
  for (let i = 0; i < def.parts.length; i++) m.partHp[i] = def.parts[i].hp;
  for (let i = 0; i < def.mounts.length; i++) m.armShieldHp[i] = def.mounts[i].shieldHp;
  lowerShields(m);   // [C108]
  m.hp = m.maxHp = def.maxHp;
  m.mobility = 1; m.turnShare = 1;
  m.heat = 0; m.overheated = false;
  m.alive = true;
  m.deathTick = -1;
  m.killer = -1;
  m.lastHitTick = -1;
  m.lastHitBy = -1;
  m.protect = 0;
  m.servicing = false; m.serviceHeld = false;   // C60: a respawn / new round ends any service
  m.work = 0; m.workSlot = -1; m.buildOpHeld = 0;   // C74: structures.js ends the work first (its own bookkeeping)
  m.downed = 0; m.pinnedBy = -1; m.pinLie = 0; m.pinProtect = 0;   // C109: a holding monster lets go at its next step (stepHold)
  m.pulledBy = -1;   // [C112] a dragging monster ends its pull at its next step (stepDrag: RESET)
  clearMechStatus(m);   // [C113] no slow / locked shield / blinding / ink / sway
  for (let i = 0; i < m.arms.length; i++) resetArm(m.arms[i]);
  resetLock(m);
  if (!keepStats) resetMechStats(m.stats);
  resetAbilities(m);   // [C83] part / area shields full, no self-repair running (after the part HP: pools of living parts)
  resetAux(m);         // [C85] slot weapons of the (current) definition, full ammo, no stun
  resetActive(m);      // [C86] on the ground, no move / cloak (resetAux zeroed the slot cooldowns)
  updateFrames(m);   // energy / shield: energy.js resetEnergy (needs the world, called by ArenaSim.reset)
}

/**
 * Leg speed after one step towards the throttle target (accelerate / brake). Pure: the simulation and the client's
 * prediction (PlayerController) must use exactly this. throttle -1..1 (already clamped), sprinting = sprint && throttle > 0,
 * mobility = the mech's leg speed share (damaged legs, 0 = cannot walk).
 */
export function nextLegSpeed(speed, throttle, sprinting, m, dt, mobility = 1) {
  const target = (throttle >= 0 ? throttle * (sprinting ? m.sprintSpeed : m.walkSpeed) : throttle * m.reverseSpeed)
    * mobility;
  const speedingUp = (target > 0 && target > speed && speed >= 0) || (target < 0 && target < speed && speed <= 0);
  return approach(speed, target, (speedingUp ? m.accel : m.brake) * dt);
}

/**
 * [C84] Pivot factor of the legs at a speed: def.pivotTurnFactor (hover legs 2; missing / invalid = 1) when standing,
 * easing to 1 at walkSpeed (no jump: a hover mech turns fast on the spot, like any other mech once it walks). Factor 1 =
 * exactly 1 (lerp(1, 1, k) = 1, the hash unchanged). Pure; multiplies both the command turn (legTurnRate) and the legs
 * aligning to the torso (nextLegYaw, coordinator decision after review C83 / C84: the default strafeAlign control).
 */
export function pivotFactor(speed, m) {
  const pivot = m.pivotTurnFactor > 0 ? m.pivotTurnFactor : 1;
  if (pivot === 1) return 1;
  return lerp(pivot, 1, m.walkSpeed > 0 ? clamp(Math.abs(speed) / m.walkSpeed, 0, 1) : 1);
}

/**
 * Leg turn rate (rad/s) at a speed: slower when fast, x turnShare (damaged legs), x pivotFactor [C84]. Pure, shared
 * with the prediction.
 */
export function legTurnRate(speed, m, turnShare = 1) {
  const a = Math.abs(speed);
  return lerp(m.legTurnRate, m.legTurnRateAtSprint, clamp(a / m.sprintSpeed, 0, 1)) * turnShare * pivotFactor(speed, m);
}

/** Side-step velocity after one step towards strafe x strafeSpeed (same accelerate / brake as the legs). Pure. */
export function nextStrafeSpeed(speed, strafe, m, dt, mobility = 1) {
  const target = strafe * m.strafeSpeed * mobility;
  const speedingUp = (target > 0 && target > speed && speed >= 0) || (target < 0 && target < speed && speed <= 0);
  return approach(speed, target, (speedingUp ? m.accel : m.brake) * dt);
}

/**
 * Legs yaw after one step: turned by the command, then (legsAlign) towards the torso's world yaw at legAlignRate
 * x pivotFactor [C84]. Pure, shared with the client prediction (PlayerController.predictLegs).
 */
export function nextLegYaw(legYaw, turn, legsAlign, torsoYaw, speed, m, turnShare, dt) {
  let yaw = wrapAngle(legYaw - turn * legTurnRate(speed, m, turnShare) * dt);
  if (legsAlign) yaw = approachAngle(yaw, torsoYaw, m.legAlignRate * turnShare * pivotFactor(speed, m) * dt);
  return yaw;
}

/**
 * Leg speed share of a mech: damaged legs x the move energy x the raised shield [C108] (pure, shared with the client
 * prediction; shieldMove is exactly 1 with the shield lowered, so the product is the old one). [C113] x slowMul of a slime
 * hit / pool (exactly 1 without one: the product as before)
 */
export const legSpeedShare = (p) => p.mobility * p.moveSpeedFactor * p.shieldMove * (p.slowT > 0 ? p.slowMul : 1);

const SHIELD_SNAP = 1e-6;   // [C108] shield raise within this of 1 / 0 counts as fully up / down (float sums of dt)

/** [C108] Mount index of the raisable shield arm driven by this trigger flag ('fireLeft' ...), or -1 (touch icon, HUD, AI) */
export function shieldMountOf(def, trigger) {
  if (!def.hasShieldRaise) return -1;
  const mounts = def.mounts;
  for (let i = 0; i < mounts.length; i++) if (mounts[i].shieldRaise && mounts[i].trigger === trigger) return i;
  return -1;
}

/** [C108] All arm shields lowered at once (respawn, round start, wreck) */
export function lowerShields(p) {
  p.shieldUp.fill(0);
  p.shieldRaise = 0;
  p.shieldMove = 1;
}

/**
 * [C108] May this mech raise (keep raising) a shield now? Not a wreck, not in the service / building / repairing, not
 * stunned (EMP); C109 adds a knocked-down mech here (p.downed > 0); [C113] not while a discharge locks it (p.lockT > 0)
 */
export const canRaiseShield = (p) => p.alive && !p.servicing && !(p.work > 0) && !(p.stun > 0) && !(p.downed > 0)
  && !(p.lockT > 0);

/**
 * [C108] Raise / lower the arm shields of one mech for one tick from its command: a mount with def.mounts[i].shieldRaise
 * whose trigger is held (canRaiseShield, its arm attached, its shield not broken) goes up over damage.shieldRaiseTime,
 * otherwise down over shieldLowerTime. Sets shieldRaise (the highest) and shieldMove (lerp(1, raisedMoveFactor, it)).
 * Called by stepMechBody (host and client prediction alike). No-op for mechs without such a mount.
 */
export function stepShieldRaise(sim, p, cmd, dt) {
  const def = p.def;
  if (!def.hasShieldRaise) return;
  const D = sim.world.damage;
  const free = canRaiseShield(p);
  const mounts = def.mounts;
  let top = 0;
  for (let i = 0; i < mounts.length; i++) {
    const mt = mounts[i];
    if (!mt.shieldRaise) continue;
    let r = p.shieldUp[i];
    const hold = free && cmd[mt.trigger] === true && p.armShieldHp[i] > 0 && p.partHp[mt.part] > 0;
    if (hold) {
      r = D.shieldRaiseTime > 0 ? r + dt / D.shieldRaiseTime : 1;
      if (r >= 1 - SHIELD_SNAP) r = 1;
    } else if (r > 0) {
      // a lost arm: down at once; [C113] a locked shield (discharge) too
      r = D.shieldLowerTime > 0 && p.partHp[mt.part] > 0 && !(p.lockT > 0) ? r - dt / D.shieldLowerTime : 0;
      if (r <= SHIELD_SNAP) r = 0;
    }
    p.shieldUp[i] = r;
    if (r > top) top = r;
  }
  p.shieldRaise = top;
  p.shieldMove = top > 0 ? lerp(1, D.raisedMoveFactor, top) : 1;
}

/** Leg turn share of a mech: damaged legs x the move energy (pure, shared with the client prediction) */
export const legTurnShare = (p) => p.turnShare * p.moveTurnFactor;

/** Turns a laser beam off (LASER_OFF at its last muzzle point); no-op when it is off */
export function beamOff(sim, p, arm) {
  if (!arm.beamOn) return;
  arm.beamOn = false;
  arm.beamHit = -1;
  sim.events.push(EV.LASER_OFF, arm.index, p.index, 0, arm.beamSX, arm.beamSY, arm.beamSZ);
}

/** All beams of a mech off (wreck, round over) */
export function stopBeams(sim, p) {
  for (let i = 0; i < p.arms.length; i++) beamOff(sim, p, p.arms[i]);
}

/**
 * Legs, torso, energy and heat of one mech for one tick. Reads only sim.world, sim.rules, sim.targets, sim.mechs and
 * writes sim.events, so a light context works too (client prediction, block C4b: predict.js createStepContext).
 */
export function stepMechBody(sim, p, cmd, dt) {
  const m = p.def;
  p.prevX = p.x; p.prevZ = p.z; p.prevLegYaw = p.legYaw; p.prevTwist = p.twist; p.prevPitch = p.pitch;
  p.prevAlt = p.alt;   // C86

  const h = sim.world.heat;
  if (!p.alive) {
    // wreck: no motion; heat still bleeds off (nothing reads it, but the state stays tidy)
    p.speed = 0; p.sprinting = false; p.throttle = 0; p.turn = 0; p.strafeSpeed = 0; p.strafe = 0;
    p.stun = 0;   // C85
    if (p.shieldRaise > 0) lowerShields(p);   // C108: a wreck holds no shield up
    if (p.actMove !== ACT_MOVE.NONE) stopActive(p);   // C86: a wreck in the air falls
    if (p.alt > 0 || p.vy !== 0) stepVertical(sim, p, dt);
    stopBeams(sim, p);
    p.heat = Math.max(0, p.heat - h.dissipationPerSec * m.cooling * dt);
    return;
  }

  // C60: in the service the mech stands - throttle, side step and sprint are ignored, turning on the spot goes through
  // (C74: building / repairing the same)
  // C85: a stunned mech (EMP) stands and does not turn either; the stun runs down here (host and client prediction)
  const stunned = p.stun > 0;
  if (stunned) { p.stun -= dt; if (p.stun <= STUN_SNAP) p.stun = 0; }
  // C109: knocked down (Monster Hunter): the legs stand and do not turn; the time held counts here (prediction too)
  const downed = p.downed > 0;
  if (downed) p.downed += dt;
  // C86: a running jump / charge (activeAbilities.js) moves the mech instead of its legs: no throttle, steering or sprint
  const moving = p.actMove !== ACT_MOVE.NONE;
  // [C112] dragged by a monster's tentacles (monsters.js PULL_DRAG): the legs stand and do not turn, no ability (it may
  // shoot, strike, raise its shield); the drag itself moves it (monsters.js dragMech, ClientPredictor replays it)
  const pulled = p.pulledBy >= 0;
  const standing = p.servicing === true || p.work > 0 || stunned || moving || downed || pulled;
  const throttle = standing ? 0 : clamp(num(cmd.throttle), -1, 1);
  const turn = stunned || moving || downed || pulled ? 0 : clamp(num(cmd.turn), -1, 1);
  const strafe = standing ? 0 : clamp(num(cmd.strafe), -1, 1);
  p.throttle = throttle;
  p.turn = turn;
  p.strafe = strafe;
  p.sprinting = !standing && cmd.sprint === true && throttle > 0 && p.mobility > 0;
  stepEnergy(sim, p, cmd, dt);   // reactor split -> move / weapons / shield factors
  stepShieldRaise(sim, p, cmd, dt);   // C108: shield arm triggers raise / lower the shields (-> shieldMove, legSpeedShare)
  activeCommand(sim, p, downed || pulled ? NO_ACTIVE : cmd, dt);   // C86: ability presses (Q / E), cooldowns, cloak time; C109 / C112 none

  if (p.actMove !== ACT_MOVE.NONE) {
    stepActiveMove(sim, p, dt);   // C86: along the jump / charge path (the legs keep their yaw)
    // [C106] a jump / flight / charge ends at the deep water too (activeAbilities.js clamps only to the square)
    if (sim.world.arena.water) clampToIsland(sim.world.arena, p, sim.rules.mech.radius);
  } else {
    // legs: speed towards the throttle target (accelerate / brake), turning slower at speed and with damaged legs;
    // optional alignment towards the torso (held in the world, so aligning the legs does not move the view).
    // The move energy scales speed and turning (legTurnShare / legSpeedShare: the client prediction uses the same).
    // [C106] in the shallows of an island map the legs are slower (water.slow; 1 = none, every other map)
    const mobility = legSpeedShare(p) * waterSlowAt(sim.world.arena, p.x, p.z);
    p.speed = nextLegSpeed(p.speed, throttle, p.sprinting, m, dt, mobility);
    p.strafeSpeed = nextStrafeSpeed(p.strafeSpeed, strafe, m, dt, mobility);
    p.legYaw = nextLegYaw(p.legYaw, turn, cmd.legsAlign === true && !stunned && !moving && !downed, p.legYaw + p.twist, p.speed, m, legTurnShare(p), dt);
    const s = Math.sin(p.legYaw), c = Math.cos(p.legYaw);
    p.x += (-s * p.speed + c * p.strafeSpeed) * dt;   // forward = (-sin, -cos), right = (cos, -sin)
    p.z += (-c * p.speed - s * p.strafeSpeed) * dt;
    collideBody(sim, p);
  }
  if (p.actMove === ACT_MOVE.NONE && (p.alt > 0 || p.vy !== 0)) stepVertical(sim, p, dt);   // C86: on a roof / falling

  // torso: keeps its world direction while the legs turn under it (free counter-rotation), dragged along at the
  // ±twistMax limit; then turns towards the command's world aim at a limited rate
  // C109: knocked down, the torso turns at most pin.twist off the legs (which face the monster) and the cockpit lies back
  // by pin.lie on top of the aim pitch (it looks up into the jaws; the commands keep their usual range)
  const tmax = downed ? twistLimit(sim, p) : m.twistMax;
  const held = clamp(p.twist - angleDiff(p.prevLegYaw, p.legYaw), -tmax, tmax);
  const twistTarget = stunned ? held : cmd.centerTorso === true ? 0   // C85: a stunned torso holds still
    : clamp(angleDiff(p.legYaw, num(cmd.aimYaw)), -tmax, tmax);
  p.twist = approach(held, twistTarget, m.twistRate * dt);
  const lie = downed ? lieOf(sim, p) : 0;
  if (!stunned) p.pitch = approach(p.pitch, clamp(num(cmd.aimPitch), -m.pitchDown, m.pitchUp) + lie, m.pitchRate * dt);
  updateFrames(p);

  // heat: dissipation (x the weapons energy's cooling x the torso's coolingFactor, C8), sprint load, overheat / recovery
  p.heat -= h.dissipationPerSec * p.coolFactor * m.cooling * dt;
  if (p.sprinting && p.speed > m.walkSpeed * p.mobility) p.heat += m.sprintHeatPerSec * dt;
  if (p.heat < 0) p.heat = 0;
  checkHeat(sim, p);
}

/** [C138] Pushes body p (radius r) out of one obstacle: a box's rectangle or a cylinder's circle (C86: skipped when up on / above its top) */
function collideObstacle(o, p, r, up, feet, step) {
  if (o.pass) return;   // [C140] rubble of a destroyed Steelfront structure: passable (steelfront.js destroyStructure)
  if (up && aboveObstacle(o, feet, step)) return;   // C86: it stands on / above this top
  if (o.r !== undefined) pushCircleOutOfCircle(p, r, o.cx, o.cz, o.r);
  else pushCircleOutOfRect(p, r, o.minX, o.minZ, o.maxX, o.maxZ);
}

/**
 * Pushes a walking mech out of the world (obstacles, barriers, targets, mechs, heavy monsters, arena edge). C86: a mech
 * off the ground (alt > 0: on a roof) skips the obstacles under its feet (+ activeAbilities stepHeight) and bodies at a
 * very different height; on the ground (alt 0, every mech of a match without jumps) it is exactly the old collision.
 */
export function collideBody(sim, p) {
  const r = sim.rules.mech.radius;
  const arena = sim.world.arena;
  const obs = arena.obstacles;
  const up = p.alt > 0;
  const feet = up ? feetOf(arena, p) : 0;
  const step = up && sim.world.act ? sim.world.act.stepHeight : 0;
  const tall = sim.rules.mech.height;
  // [C138] the static obstacles near the mech through the grid (ids ascending = the old index order), then the ones
  // appended after them one by one; an overhead model shape only stops a mech in the air at its height
  const g = arena.obstacleGrid;
  let from = 0;
  if (g) {
    // [C138 QA] the gather holds every box the body can touch while it stays within `margin` of where it started; a
    // body pushed farther (deep inside a large box) is put back and runs the whole list, as before C138
    const margin = sim.rules.sim.gridCollideMargin ?? 0;
    const reach = r + margin;
    const x0 = p.x, z0 = p.z;
    const n = gatherStatic(g, x0 - reach, z0 - reach, x0 + reach, z0 + reach);
    const found = g.found;
    let k = 0;
    for (; k < n; k++) {
      collideObstacle(obs[found[k]], p, r, up, feet, step);
      if (Math.abs(p.x - x0) > margin || Math.abs(p.z - z0) > margin) break;
    }
    if (k < n) {
      p.x = x0; p.z = z0;
      for (let i = 0; i < g.staticCount; i++) collideObstacle(obs[i], p, r, up, feet, step);
    }
    from = g.staticCount;
  }
  for (let i = from; i < obs.length; i++) collideObstacle(obs[i], p, r, up, feet, step);
  const over = arena.overheads;
  if (up && over) {
    for (let i = 0; i < over.length; i++) {
      const o = over[i];
      if (feet + step >= o.maxY || feet + tall <= o.minY) continue;   // on top of it / under it
      collideObstacle(o, p, r, false, feet, step);
    }
  }
  if (arena.barriers) collideBarriers(arena, p, p.team, r);   // [C68] light barriers: the other team's mech cannot pass
  const targets = sim.targets;
  for (let i = 0; i < targets.length; i++) {
    const t = targets[i];
    if (t.alive) pushCircleOutOfCircle(p, r, t.x, t.z, t.kind.shape.radius);
  }
  // other living mechs (only this mech moves; the order is fixed, so it stays deterministic). [C140] a wreck is passable
  // in every mode (user 2026-12-17 'vraky mrtvých robotů by měly jít projít'; round 2: TDM, campaign, Defense ... too)
  const mechs = sim.mechs;
  for (let i = 0; i < mechs.length; i++) {
    const o = mechs[i];
    // [C67] a mech riding its lift (arriving > 0) is still in the shaft: it pushes nobody
    if (o === p || o.arriving > 0 || o.offstage) continue;   // [C92] a campaign unit not spawned yet is not there
    if (!o.alive) continue;   // [C140] a wreck
    if ((up || o.alt > 0) && Math.abs(feetOf(arena, o) - (up ? feet : feetOf(arena, p))) > tall) continue;   // C86
    pushCircleOutOfCircle(p, r, o.x, o.z, r);
  }
  // block C24: heavy monsters (brutes, bosses) push mechs aside; the others give way themselves (monsters.js)
  const pool = sim.monsters;
  if (pool) {
    const list = pool.list;
    for (let i = 0; i < list.length; i++) {
      const mo = list[i];
      if (mo.alive && mo.heavy && !(up && feet > mo.height)) pushCircleOutOfCircle(p, r, mo.x, mo.z, mo.radius);   // C86
    }
  }
  // [C106] a round island (arena.water): the deep water is the boundary (circle); every other map: the square edge
  if (arena.water) { clampToIsland(arena, p, r); return; }
  const lim = arena.half - r;
  p.x = clamp(p.x, -lim, lim);
  p.z = clamp(p.z, -lim, lim);
}

const RAISE_SNAP = 1e-6;   // [C13] arm raise within this of 1 / 0 counts as fully up / down (float sums of dt)
const REFILL_SNAP = 1e-6;  // [C54] refill delay / step timer within this of 0 counts as run out (float sums of dt)

/** [C54] A shot (or a reset) restarts the refill: the full delay again, a started step is lost */
export function restartRefill(arm) {
  arm.refillWait = arm.weapon.refillDelay;
  arm.refillTimer = arm.weapon.refillInterval;
}

/**
 * [C54] Magazine refill of one living arm for one tick, after its full reload step and before its shots (shared by
 * stepMechWeapons and the client's ClientPredictor, so both count the same). While the magazine is neither full nor
 * fully reloading: first refillWait (real s since the last shot) runs out, then refillTimer runs down at fireRateFactor
 * and every time it runs out the magazine gains weapon.refillStep rounds (only up to full). Returns true on a step.
 */
export function stepMagazineRefill(arm, dt, fireRateFactor) {
  const w = arm.weapon;
  if (w.refillStep <= 0 || arm.reloadTimer > 0 || arm.ammo >= w.magazine) return false;
  if (arm.refillWait > REFILL_SNAP) {
    arm.refillWait -= dt;
    if (arm.refillWait > REFILL_SNAP) return false;
    arm.refillWait = 0;
    return false;   // the delay ends with this tick; the first step runs from the next one
  }
  arm.refillTimer -= dt * fireRateFactor;
  if (arm.refillTimer > REFILL_SNAP) return false;
  arm.refillTimer += w.refillInterval;   // the rest carries into the next step
  if (arm.refillTimer <= REFILL_SNAP) arm.refillTimer = w.refillInterval;   // never two steps from one tick
  arm.ammo = Math.min(w.magazine, arm.ammo + w.refillStep);
  return true;
}

// scratch (module constants, reused)
const aim = createAim();
const muzzle = { x: 0, y: 0, z: 0 };

/**
 * [C13] Arm raise, like the RTS attack (attackTime x hitAt): the trigger (or a pending melee blow / committed shot)
 * brings a hanging arm up over weapon.raiseSeconds; it fires only once fully up (arm.raise = 1). Without trigger for
 * armRaise.holdSeconds it lowers over armRaise.lowerSeconds. Deterministic, part of the state hash.
 */
export function stepArmRaise(sim, arm, dt) {
  const w = arm.weapon;
  if (arm.trigger || arm.swingTimer >= 0 || arm.raiseShot) {
    arm.raiseIdle = 0;
    const r = w.raiseSeconds > 0 ? arm.raise + dt / w.raiseSeconds : 1;
    arm.raise = r >= 1 - RAISE_SNAP ? 1 : r;   // snap: a raise of exactly n ticks must not miss 1 by a rounding error
    return;
  }
  const R = sim.world.armRaise;
  if (arm.raiseIdle < R.holdSeconds) arm.raiseIdle += dt;   // bounded: stops counting once the hold is over
  if (arm.raise > 0 && arm.raiseIdle >= R.holdSeconds - RAISE_SNAP) {
    const r = R.lowerSeconds > 0 ? arm.raise - dt / R.lowerSeconds : 0;
    arm.raise = r <= RAISE_SNAP ? 0 : r;
  }
}

/** Lock, then the arms of one mech: triggers, cooldowns, magazines, firing (after all bodies moved this tick) */
export function stepMechWeapons(sim, p, cmd, dt) {
  if (!p.alive) return;
  const rules = sim.rules;
  let aimReady = false;
  stepLock(sim, p, cmd, dt);
  // C60 service / C74 building or repairing: hands busy, no attack; C85 stunned (EMP): the same
  // [C98 parley] holdFire: a campaign rival begs (campaign.js stepParley) - the player's weapons are blocked, like busy
  const busy = p.servicing || p.work > 0 || p.stun > 0 || p.holdFire === true;

  for (let ai = 0; ai < p.arms.length; ai++) {
    const arm = p.arms[ai];
    const w = arm.weapon;
    if (arm.alive && p.partHp[arm.mount.part] <= 0) arm.alive = false;   // the part carrying it was shot off / broke
    const mt = arm.mount;
    if (mt.shieldRaise) {
      // C108: this trigger raises the shield (stepShieldRaise), it never fires; the bash comes from cmd.shieldBash with
      // a lowered physical shield only; a raised shield drops a pending blow
      const up = p.shieldUp[mt.index] > 0;
      arm.trigger = arm.alive && !busy && !up && mt.shieldBash && cmd.shieldBash === true;
      if (up) { arm.raiseShot = false; arm.swingTimer = -1; }
    } else {
      arm.trigger = arm.alive && !busy && cmd[mt.trigger] === true;   // C60: no attack in the service
    }
    if (busy) { arm.raiseShot = false; arm.swingTimer = -1; }   // C60: a committed shot / blow is dropped
    if (!arm.alive) {   // a shot-off laser arm stops its beam, a pending blow is lost
      arm.reloadTimer = 0; arm.swingTimer = -1; arm.raise = 0; arm.raiseShot = false; restartRefill(arm);   // [C54]
      beamOff(sim, p, arm);
      continue;
    }
    if (!arm.trigger) arm.dryLatched = false;
    // [C13] a press while the arm is still coming up commits one shot (released early, it still fires once up);
    // own-step types (melee wind-up, laser beam) keep their own rule
    if (p.overheated || arm.reloadTimer > 0 || arm.handler.step) arm.raiseShot = false;
    else if (arm.trigger && arm.raise < 1) arm.raiseShot = true;
    stepArmRaise(sim, arm, dt);

    if (arm.reloadTimer > 0) {
      arm.reloadTimer -= dt * p.fireRateFactor;
      if (arm.reloadTimer <= 0) {
        arm.reloadTimer = 0;
        arm.ammo = w.magazine;
        sim.events.push(EV.RELOAD_DONE, ai, p.index);
      }
    }
    if (stepMagazineRefill(arm, dt, p.fireRateFactor)) sim.events.push(EV.AMMO_REFILL, ai, p.index, arm.ammo);   // [C54]
    if (arm.handler.step && arm.handler.step(sim, p, arm, arm.trigger, dt)) continue;
    arm.cooldown -= dt;

    const blocked = p.overheated || arm.reloadTimer > 0 || arm.raise < 1;   // [C13] a lowered arm comes up first
    if (!(arm.trigger || arm.raiseShot) || blocked) {
      if (arm.cooldown < 0) arm.cooldown = 0;
      if (arm.trigger && p.overheated && !arm.dryLatched) {
        arm.dryLatched = true;
        sim.events.push(EV.DRY_FIRE, ai, p.index);
      }
      continue;
    }

    let shots = 0;
    while (arm.cooldown <= 0 && shots < rules.sim.maxShotsPerTick && !p.overheated && arm.reloadTimer <= 0) {
      if (!aimReady) {
        aimPoint(sim, p, aim);   // convergence point: first thing along the aim ray (both arms hit the crosshair)
        aimReady = true;
      }
      muzzlePoint(sim, p, arm, aim.eye, muzzle);
      const mx = muzzle.x, my = muzzle.y, mz = muzzle.z;
      arm.handler.fire(sim, p, arm, mx, my, mz, aim.x, aim.y, aim.z);
      p.stats.shots++;
      sim.events.push(EV.FIRE, ai, p.index, 0, mx, my, mz);
      arm.firedTick = sim.tick;
      restartRefill(arm);   // [C54] a shot restarts the refill delay
      arm.cooldown += w.fireInterval / p.fireRateFactor;   // weapons energy: faster cycling
      shots++;
      arm.raiseShot = false;
      addShotHeat(sim, p, w.heatPerShot);   // [C78] x the Defense cooling upgrade (heat.js, the one place)
      if (w.magazine > 0 && --arm.ammo <= 0) {
        if (w.reloadTime > 0) {
          arm.ammo = 0;
          arm.reloadTimer = w.reloadTime;
          sim.events.push(EV.RELOAD_START, ai, p.index);
        } else {
          arm.ammo = w.magazine;
        }
      }
      if (!arm.trigger) break;   // [C13] a committed shot (trigger already released): just the one
    }
    if (arm.cooldown < -w.fireInterval) arm.cooldown = 0;   // capped by maxShotsPerTick: never bank more shots
  }
}

