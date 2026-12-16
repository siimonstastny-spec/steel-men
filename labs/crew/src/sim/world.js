// STEEL MEN: Crew - builds the simulation's static world and prepared balance from data (balance.json, the arena
// layout data/arenas/<id>.json, the resolved match) and rules (ARENA_SIM, MECH_SHAPE, TARGET_SHAPES, ARENA_AI passed
// in by the caller). Runs once per ArenaSim (allocation is fine here).
// Degrees from the data become radians; weapon / target / mech references are resolved to objects.

import { DEG_TO_RAD, clamp, yawOf } from './math.js';   // [C135] yawOf: a Practice path's first heading
import { prepareDefense } from './defenseWorld.js';
import { prepareSpawnZones } from './spawnZones.js';   // block C27
import { preparePilotMods } from './pilot.js';           // block C16
import { prepareBarriers, prepareWater } from './barriers.js';   // block C68, C106 (water)
import { prepareAbilities, damageKindOf } from './abilities.js';   // block C83
import { prepareSteelfront, capArmWeapon } from './steelfrontWorld.js';   // [C123] Steelfront
import { MODEL_COLLISION, obstacleFromData } from './mapShapes.js';   // [C138] collision from the models
import { buildObstacleGrid } from './obstacleGrid.js';                 // [C138] broadphase

/** Weapon type ids (projectile.kind, view tracer style); acid / plasma = monster projectiles (block C24) */
export const WEAPON_KIND = Object.freeze({ projectile: 0, rapid: 1, enemy: 2, missile: 3, melee: 4, laser: 5, acid: 6, plasma: 7 });

/**
 * [C54] Magazine refill (balance.magazineRefill) of one weapon, precomputed: step = rounds per step (0 = no refill),
 * interval = s of one step at fireRateFactor 1, delay = s after the arm's last shot before the first step.
 * No refill without the section (or with an invalid key), without a magazine or reload time, or with "refill": false.
 */
function prepareRefill(w, r) {
  const magazine = w.magazine ?? 0, reloadTime = w.reloadTime ?? 0;
  const ok = r && w.refill !== false && magazine > 0 && reloadTime > 0
    && Number.isFinite(r.delaySeconds) && r.delaySeconds >= 0 && Number.isFinite(r.rateFactor) && r.rateFactor > 0
    && Number.isFinite(r.largeMagazineAbove) && Number.isFinite(r.largeStepFraction) && r.largeStepFraction > 0;
  if (!ok) return { refillStep: 0, refillInterval: 0, refillDelay: 0 };
  const step = magazine > r.largeMagazineAbove ? Math.max(1, Math.round(magazine * r.largeStepFraction)) : 1;
  return { refillStep: step, refillInterval: reloadTime * (step / magazine) / r.rateFactor, refillDelay: r.delaySeconds };
}

function prepareWeapon(id, w, raise = null, refill = null, kinds = null) {
  if (!w) throw new Error(`balance: unknown weapon "${id}"`);
  const speed = w.projectileSpeed ?? 0;
  const seconds = (v) => (Number.isFinite(v) && v > 0 ? v : 0);
  return {
    ...prepareRefill(w, refill),        // [C54] refillStep, refillInterval, refillDelay (mech.js stepMagazineRefill)
    // [C83] damage kind (DAMAGE_KIND): the weapon's own damageKind (workshop weapons: the RTS weapon's larger damage
    // part, catalog.js), else balance.damage.kindByWeaponType[type], else physical
    damageKind: damageKindOf(w.damageKind ?? kinds?.[w.type]),
    // [C13] arm raise (balance.armRaise): seconds from a lowered arm to the first shot; melee wind-up per blow
    raiseSeconds: seconds(w.raiseSeconds ?? raise?.raiseSeconds?.[w.type]),
    windupSeconds: seconds(w.windupSeconds ?? raise?.windupSeconds?.[w.type]),
    id,
    type: w.type,
    kind: WEAPON_KIND[w.type] ?? WEAPON_KIND.projectile,
    damage: w.damage ?? 0,
    fireInterval: w.fireInterval ?? 0,
    projectileSpeed: speed,             // missiles: top speed
    spread: (w.spreadDeg ?? 0) * DEG_TO_RAD,
    heatPerShot: w.heatPerShot ?? 0,
    range: w.range,
    life: w.life ?? (speed > 0 ? w.range / speed : 0),
    magazine: w.magazine ?? 0,          // 0 = no magazine (fires until heat stops it)
    reloadTime: w.reloadTime ?? 0,
    optimalRange: w.optimalRange ?? w.range,   // the AI tries to fight at about this distance
    // missile (block C4): launch speed -> top speed, homing turn rate, upward launch when locked, lock-on
    launchSpeed: w.launchSpeed ?? speed,
    accel: w.accel ?? 0,
    turnRate: (w.turnRateDeg ?? 0) * DEG_TO_RAD,
    launchPitch: (w.launchPitchDeg ?? 0) * DEG_TO_RAD,
    lockTime: w.lockTime ?? 0,          // > 0 = this weapon can lock a target (lock.js)
    lockCos: Math.cos((w.lockConeDeg ?? 0) * DEG_TO_RAD),          // acquire inside this cone ...
    lockKeepCos: Math.cos((w.lockKeepConeDeg ?? w.lockConeDeg ?? 0) * DEG_TO_RAD),   // ... keep inside this one
    lockRange: w.lockRange ?? w.range,
    lockGrace: w.lockGrace ?? 0,        // s out of the keep cone / sight before the lock drops
    // melee (C4): reach in front of the body (m, plus the mech radius) and the assist cone
    reach: w.reach ?? 0,
    meleeCos: Math.cos((w.coneDeg ?? 0) * DEG_TO_RAD),
    // [C121] hit type of each melee variant (RTS rules.anim.meleeHitTypes of the arm's family, src/loadout/catalog.js;
    // weapons.js stepMelee plays variant arm.meleeVariant % length). null = every blow single (the target only)
    variantHitTypes: Array.isArray(w.variantHitTypes) && w.variantHitTypes.length > 0 ? w.variantHitTypes.slice() : null,
    // laser (C4): damage and heat per second of beam
    dps: w.dps ?? 0,
    heatPerSec: w.heatPerSec ?? 0,
  };
}

/**
 * [C121] Secondary melee hits by hit type (balance.meleeSweep, from RTS rules.combat.sweep in Crew metres): arcs in
 * degrees, narrowReach / slamRadius in m, damageFactor / slamFactor / slamEdge shares. Missing section = null (single only).
 */
function prepareMeleeSweep(s) {
  if (!s || typeof s !== 'object') return null;
  const num = (v) => (Number.isFinite(v) && v >= 0 ? v : 0);
  return {
    arc: num(s.arc), wideArc: num(s.wideArc), narrowArc: num(s.narrowArc), narrowReach: num(s.narrowReach),
    damageFactor: num(s.damageFactor), slamRadius: num(s.slamRadius), slamFactor: num(s.slamFactor),
    slamEdge: Number.isFinite(s.slamEdge) ? s.slamEdge : 1,
  };
}

/**
 * [C13] Arm raise (balance.armRaise): an idle arm lowers after holdSeconds without trigger, over lowerSeconds.
 * Without the section arms never lower (and raiseSeconds is 0: the old instant fire).
 */
function prepareArmRaise(r) {
  const seconds = (v, fallback) => (Number.isFinite(v) && v >= 0 ? v : fallback);
  return {
    holdSeconds: seconds(r?.holdSeconds, Infinity),
    lowerSeconds: seconds(r?.lowerSeconds, 0),
  };
}

/** Reactor energy (balance.energy, energy.js) */
function prepareEnergy(e) {
  return {
    changePerSec: e.changePerSec,       // share per second the split moves towards the command
    overloadShare: e.overloadShare,     // ENERGY_OVERLOAD when one share reaches this
    presets: e.presets,                 // { balanced, attack, defense, speed: { shield, weapons, move } } (keys, AI)
    moveSpeed: e.move.speed,            // curves [at share 0, at share 1] (1 at an even split)
    moveTurn: e.move.turn,
    cooling: e.weapons.cooling,
    fireRate: e.weapons.fireRate,
    shieldCapacity: e.shield.capacity,
    shieldRegen: e.shield.regen,
  };
}

/**
 * Mech definition: balance.mechs.<id> (speeds, part HP, weapons per mount) + the body (rules.mech: parts, mounts).
 * Player and AI mechs use the same definitions.
 */
export function prepareMech(id, m, weapons, shape, damage) {
  // block C16: pilot skill multipliers of this mech entry (pilot.js); static ones are applied here, the rest per tick
  const pilot = preparePilotMods(m.pilotMods);
  const parts = shape.parts.map((p) => {
    const raw = m.parts?.[p.id];
    if (!(raw > 0)) throw new Error(`balance: mech "${id}" has no HP for part "${p.id}"`);
    const hp = raw * pilot.partHp;
    const [x0, y0, z0, x1, y1, z1] = p.box;
    return {
      id: p.id, role: p.role, frame: p.frame, box: p.box, hp,
      torsoFrame: p.frame === 'torso',
      cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, cz: (z0 + z1) / 2,
      hitWeight: damage.hitWeights?.[p.id] ?? 0,
    };
  });
  const partIndex = (pid) => {
    const i = parts.findIndex((p) => p.id === pid);
    if (i < 0) throw new Error(`mech shape: unknown part "${pid}"`);
    return i;
  };
  const legParts = [];
  let corePart = -1;
  let bound = shape.radius;
  let maxHp = 0;
  parts.forEach((p, i) => {
    if (p.role === 'leg') legParts.push(i);
    if (p.role === 'core') corePart = i;
    const [x0, , z0, x1, , z1] = p.box;
    bound = Math.max(bound, Math.hypot(Math.max(Math.abs(x0), Math.abs(x1)), Math.max(Math.abs(z0), Math.abs(z1))));
    maxHp += p.hp;
  });
  if (corePart < 0) throw new Error('mech shape: no part with role "core"');
  const loadout = m.weapons ?? [];
  let hasArmShield = false;
  let hasShieldRaise = false;   // [C108]
  const mounts = shape.mounts.map((mt, i) => {
    const wid = loadout[i];
    const part = partIndex(mt.part);
    // arm shield (block C8): balance.mechs.<id>.armShields[i] = { hp, absorb } | null (workshop shield arms)
    const sh = Array.isArray(m.armShields) ? m.armShields[i] : null;
    const shieldHp = sh && sh.hp > 0 && Number.isFinite(sh.hp) ? sh.hp : 0;
    const shieldAbsorb = shieldHp > 0 && sh.absorb > 0 ? Math.min(sh.absorb, 1) : 0;
    if (shieldHp > 0 && shieldAbsorb > 0) hasArmShield = true;
    // [C108] armShields[i].raise = the trigger of this arm raises the shield (workshop shield arms, loadout.js); .bash =
    // the arm can bash with cmd.shieldBash (the physical RTS Shield). Test / mode entries without them: the old C8 shield
    const shieldRaise = shieldAbsorb > 0 && sh.raise === true;
    if (shieldRaise) hasShieldRaise = true;
    return {
      index: i,
      part,
      trigger: mt.trigger,
      muzzle: mt.muzzle,
      weapon: wid ? (weapons[wid] ?? prepareWeapon(wid, null)) : null,   // null = empty mount
      shieldHp: shieldAbsorb > 0 ? shieldHp : 0,   // 0 = no shield on this arm
      shieldAbsorb,                                 // share of a covered hit the shield takes
      shieldSide: parts[part].cx < 0 ? 1 : -1,      // +1 = left of the torso (yaw + = left), -1 = right
      shieldRaise,                                  // [C108] trigger = raise the shield (never fires / bashes)
      shieldBash: shieldRaise && sh.bash === true,  // [C108] cmd.shieldBash bashes with this arm (shield lowered)
    };
  });
  return {
    id,
    parts,
    legParts,
    corePart,
    mounts,
    // block C83: passive part abilities (abilities.js; NO_ABILITIES when the entry has none)
    abilities: prepareAbilities(m.abilities, { legParts, corePart, mountParts: mounts.map((mt) => mt.part) }),
    // block C83: x leg turn rate on the spot (RTS JetPhoton mobility.pivotTurnFactor; 1 = none). Used by block C84.
    pivotTurnFactor: m.pivotTurnFactor > 0 && Number.isFinite(m.pivotTurnFactor) ? m.pivotTurnFactor : 1,
    hasArmShield,         // any mount with an arm shield (block C8, damage.js)
    hasShieldRaise,       // [C108] any mount whose shield is raised by its trigger (mech.js stepShieldRaise)
    bound,               // ground radius around the pivot that contains every part (broad phase of hit tests)
    maxHp,                // sum of part HP (HUD integrity)
    aimY: parts[corePart].cy,   // height of the core's centre (AI aim, turret aim)
    pilot,                // block C16: pilot multipliers (pilot.js; NEUTRAL_PILOT = all 1)
    walkSpeed: m.walkSpeed * pilot.walkSpeed,
    reverseSpeed: m.reverseSpeed * pilot.walkSpeed,
    sprintSpeed: m.sprintSpeed * pilot.walkSpeed,
    strafeSpeed: m.walkSpeed * pilot.walkSpeed * (m.strafeSpeedShare ?? 0),   // side step (0 = this mech cannot strafe)
    legAlignRate: (m.legAlignRateDeg ?? 0) * DEG_TO_RAD * pilot.legsTurn,     // legs turning towards the torso (legsAlign)
    accel: m.accel,
    brake: m.brake,
    legTurnRate: m.legTurnRateDeg * DEG_TO_RAD * pilot.legsTurn,
    legTurnRateAtSprint: m.legTurnRateAtSprintDeg * DEG_TO_RAD * pilot.legsTurn,
    twistMax: m.torsoTwistMaxDeg * DEG_TO_RAD,
    twistRate: m.torsoTwistRateDeg * DEG_TO_RAD * pilot.torsoTurn,
    pitchUp: m.pitchUpDeg * DEG_TO_RAD,
    pitchDown: m.pitchDownDeg * DEG_TO_RAD,
    pitchRate: m.pitchRateDeg * DEG_TO_RAD,
    sprintHeatPerSec: m.sprintHeatPerSec ?? 0,
    // torso cooling (workshop coolingFactor, block C8): x the heat dissipation; missing / invalid = 1
    cooling: (m.coolingFactor > 0 && Number.isFinite(m.coolingFactor) ? m.coolingFactor : 1) * pilot.cooling,   // C16 x pilot
  };
}

/** AI difficulty level (balance.ai.difficulty.<id>): degrees -> radians */
function prepareDifficulty(id, d) {
  if (!d) throw new Error(`balance: unknown AI difficulty "${id}"`);
  return {
    id,
    reactionTime: d.reactionTime,          // s of line of sight before the first shot
    aimError: d.aimErrorDeg * DEG_TO_RAD,  // max random aim offset (drifts)
    leadTarget: d.leadTarget,              // 0..1 share of the target's motion led
    fireCone: d.fireConeDeg * DEG_TO_RAD,  // fires when the torso is within this of the aim point
    aimRateShare: d.aimRateShare,          // share of the torso turn rate the AI uses
    heatStopShare: d.heatStopShare,        // never fires a shot that would take the heat past this share
    coverHeatShare: d.coverHeatShare,      // seeks cover above this heat share (>= 1 = never)
    retreatBelow: d.retreatBelow,          // retreats below this share of core HP (0 = never)
    sightRange: d.sightRange,
    preferredRangeShare: d.preferredRangeShare,   // x the weapons' optimal range
    burstSeconds: d.burstSeconds ?? 0,     // rapid fire in bursts of this length (0 = hold) ...
    burstPause: d.burstPause ?? 0,         // ... with this pause
    // block C8 (softer easy / medium): lock presses and reactor use
    lockDelay: d.lockDelay ?? 0,           // s of sight after reactionTime before the first lock press
    lockRetrySeconds: d.lockRetrySeconds ?? 0,   // s between two lock presses
    energyUse: clamp(d.energyUse ?? 1, 0, 1),    // share of the reactor preset applied (0 = even split)
    missilePause: Math.max(0, d.missilePause ?? 0),   // s without missile fire after each missile (0 = none)
  };
}

// [C108] lowest raise from which a raised shield covers (a 0 threshold would make any lowered shield "raised")
const MIN_RAISED_COVER_FROM = 1e-3;

/** Damage rules (balance.damage) */
function prepareDamage(d) {
  return {
    legDamagedMinSpeed: d.legDamagedMinSpeed,   // speed share of a leg at 1 HP (linear up to 1 at full HP)
    oneLegSpeed: d.oneLegSpeed,                 // speed share with one leg destroyed (x the other leg's share)
    leglessTurnShare: d.leglessTurnShare,       // leg turn rate share with both legs destroyed (it can still pivot)
    destroyedLegTransfer: d.destroyedLegTransfer,   // damage to a destroyed leg goes to the core at this share
    hitWeights: d.hitWeights,                   // damage split over parts (splash / unknown zone)
    // arm shield cover (block C8): hits from within halfCone of the torso front turned side towards the shield's arm
    armShieldHalfCone: (d.armShieldHalfConeDeg ?? 0) * DEG_TO_RAD,
    armShieldSide: (d.armShieldSideDeg ?? 0) * DEG_TO_RAD,
    // [C108] raised arm shield (damage.js armShieldCover, mech.js stepShieldRaise): raise / lower time (s, 0 = instant),
    // share of the raise from which it covers, its cone around the torso front, absorb floor, walk factor at full raise.
    // Missing keys: instant, covers like the passive cone, absorb of the arm, no slowdown.
    shieldRaiseTime: Number.isFinite(d.armShieldRaiseSeconds) && d.armShieldRaiseSeconds > 0 ? d.armShieldRaiseSeconds : 0,
    shieldLowerTime: Number.isFinite(d.armShieldLowerSeconds) && d.armShieldLowerSeconds > 0 ? d.armShieldLowerSeconds : 0,
    raisedCoverFrom: Number.isFinite(d.armShieldRaisedCoverFrom) ? clamp(d.armShieldRaisedCoverFrom, MIN_RAISED_COVER_FROM, 1) : 1,
    raisedHalfCone: (Number.isFinite(d.armShieldRaisedHalfConeDeg) ? d.armShieldRaisedHalfConeDeg : (d.armShieldHalfConeDeg ?? 0)) * DEG_TO_RAD,
    raisedAbsorb: Number.isFinite(d.armShieldRaisedAbsorb) ? clamp(d.armShieldRaisedAbsorb, 0, 1) : 0,
    raisedMoveFactor: Number.isFinite(d.armShieldRaisedMoveFactor) ? clamp(d.armShieldRaisedMoveFactor, 0, 1) : 1,
    // block C83 (abilities.js): damage kind name per weapon type (prepareWeapon), the kind of a monster projectile per
    // WEAPON_KIND (monsters.js) and of a monster strike; evasion cap; extra life of a deflected projectile
    kindByType: d.kindByWeaponType ?? null,
    projectileKind: projectileKinds(d.kindByWeaponType),
    monsterStrikeKind: damageKindOf(d.kindByWeaponType?.monsterStrike),
    evasionMax: Number.isFinite(d.evasionMax) ? clamp(d.evasionMax, 0, 1) : 1,
    reflectLifeMargin: Number.isFinite(d.reflectLifeMarginSec) && d.reflectLifeMarginSec > 0 ? d.reflectLifeMarginSec : 0,
  };
}

/** [C83] DAMAGE_KIND per WEAPON_KIND id (projectile.kind -> projectile.dmgKind of a monster shot) from the kind table */
function projectileKinds(table) {
  const out = new Uint8Array(Math.max(...Object.values(WEAPON_KIND)) + 1);
  for (const [name, id] of Object.entries(WEAPON_KIND)) out[id] = damageKindOf(table?.[name]);
  return out;
}

function prepareTargetKind(id, k, weapons, shapes) {
  const shape = shapes[k.shape];
  if (!shape) throw new Error(`balance: target "${id}" has unknown shape "${k.shape}"`);
  // bounding radius around the target centre on the ground (broad phase of hit tests)
  let bound = shape.radius;
  for (const z of shape.zones) {
    const [x0, , z0, x1, , z1] = z.box;
    bound = Math.max(bound, Math.hypot(Math.max(Math.abs(x0), Math.abs(x1)), Math.max(Math.abs(z0), Math.abs(z1))));
  }
  return {
    id,
    shapeId: k.shape,
    shape,
    bound,
    respawn: k.respawn,
    speed: k.speed ?? 0,
    weapon: k.weapon ? (weapons[k.weapon] ?? prepareWeapon(k.weapon, null)) : null,
    turnRate: (k.turnRateDeg ?? 0) * DEG_TO_RAD,
    range: k.range ?? 0,
    aimTolerance: (k.aimToleranceDeg ?? 0) * DEG_TO_RAD,
    firstShotDelay: k.firstShotDelay ?? 0,
    zoneHp: shape.zones.map((z) => {
      const hp = k.hp?.[z.id];
      if (!(hp > 0)) throw new Error(`balance: target "${id}" has no HP for zone "${z.id}"`);
      return hp;
    }),
  };
}

/**
 * Team ids (projectiles never hit their own team; TEAM.NONE casts hit the static world only). MONSTERS (block C24) =
 * the monsters of the Defense mode and their projectiles - above any mech index (a free-for-all mech's team = its index).
 */
export const TEAM = Object.freeze({ NONE: -1, PLAYER: 0, HOSTILE: 1, MONSTERS: 64 });

/**
 * [C67] Team bunkers of a team-deathmatch arena (data `bunkers`, shape in docs/notes/c67-tdm.md): one per team of the
 * match, bays turned from bunker space into the world (three.js rotation.y of the bunker), more bays than the mode's
 * maxTeamSize, bays of one bunker not overlapping. Returns [{ team, x, z, yaw, radius, bays: [{ x, z, yaw }], raw }]
 * indexed by team; raw = the data object (C68: barriers, model). Throws on an unusable arena.
 * [C75] Also the defenders' bunker of a Defense arena (team 0 only, need = the round's mechs + 1, bayRadius from the
 * data - Defense has no match.tdm): teams / need / defaultRadius are passed in.
 */
function prepareBunkers(a, teams, need, defaultRadius) {
  const list = Array.isArray(a.bunkers) ? a.bunkers : [];
  const out = new Array(teams).fill(null);
  for (const b of list) {
    if (!b || !Number.isInteger(b.team) || b.team < 0) throw new Error(`arena "${a.id}": bunker without a valid team`);
    if (b.team >= teams) continue;   // a bunker for more teams than this match has (4-team map in a 2-team round)
    if (out[b.team]) throw new Error(`arena "${a.id}": two bunkers of team ${b.team}`);
    const yaw = (b.yawDeg ?? 0) * DEG_TO_RAD;
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const radius = Number.isFinite(b.bayRadius) && b.bayRadius > 0 ? b.bayRadius : defaultRadius;
    if (!(radius > 0)) throw new Error(`arena "${a.id}": bunker of team ${b.team} needs bayRadius`);
    const bays = (Array.isArray(b.bays) ? b.bays : []).map((p) => ({
      x: b.x + p.x * c + p.z * s,
      z: b.z - p.x * s + p.z * c,
      yaw: yaw + (p.yawDeg ?? 0) * DEG_TO_RAD,
    }));
    if (bays.length < need) throw new Error(`arena "${a.id}": bunker of team ${b.team} has ${bays.length} bays, needs ${need}`);
    for (let i = 0; i < bays.length; i++) {
      for (let j = i + 1; j < bays.length; j++) {
        if (Math.hypot(bays[i].x - bays[j].x, bays[i].z - bays[j].z) < 2 * radius - 1e-6) {
          throw new Error(`arena "${a.id}": bays ${i} and ${j} of team ${b.team} overlap`);
        }
      }
    }
    out[b.team] = { team: b.team, x: b.x, z: b.z, yaw, radius, bays, raw: b };
  }
  for (let t = 0; t < teams; t++) if (!out[t]) throw new Error(`arena "${a.id}": no bunker for team ${t}`);
  return out;
}

/**
 * @param {object} balance  parsed data/balance.json
 * @param {object} a        parsed data/arenas/<id>.json (layout)
 * @param {object} match    resolved match (match.js resolveMatch): mode, mechs, enemies, difficulty, targets...
 * @param {object} rules    { sim: ARENA_SIM, mech: MECH_SHAPE, targets: TARGET_SHAPES, ai: ARENA_AI, spawn: ARENA_SPAWN (C27) }
 * @returns prepared world: { mechs (definitions), damage, heat, weapons, targetKinds, difficulty,
 *   arena: { half, wallHeight, ceiling (C53, null = none), obstacles, walls, start, spawns (targets), mechSpawns,
 *   spawnZones (C27, null = points) } }
 */
export function buildWorld(balance, a, match, rules) {
  const damage = prepareDamage(balance.damage);   // [C83] first: the weapons take their damage kind from it
  const weapons = {};
  for (const [id, w] of Object.entries(balance.weapons)) {
    weapons[id] = prepareWeapon(id, w, balance.armRaise, balance.magazineRefill, damage.kindByType);
  }
  // [C123] Steelfront (match.steelfront): the mode's data + the arena's structures / lanes; every arm weapon of this world
  // gets the mode's reduced range (before the mechs take their weapon records). Other modes: null, weapons untouched.
  const steelfront = match.steelfront ? prepareSteelfront(balance.steelfront, a, match) : null;
  if (steelfront?.ranges) for (const w of Object.values(weapons)) capArmWeapon(w, steelfront.ranges);
  const targetKinds = {};
  for (const [id, k] of Object.entries(balance.targets)) targetKinds[id] = prepareTargetKind(id, k, weapons, rules.targets);
  const mechs = {};
  for (const [id, m] of Object.entries(balance.mechs)) mechs[id] = prepareMech(id, m, weapons, rules.mech, damage);
  const mechDef = (id) => {
    if (!mechs[id]) throw new Error(`balance: unknown mech "${id}"`);
    return mechs[id];
  };
  // an own loadout (settings.arenaOptions.playerWeapons, block C4; match.mechs[i].weapons, C4b): a separate definition
  const loadoutDef = (id, list) => {
    const def = mechDef(id);
    return list ? prepareMech(id, { ...balance.mechs[id], weapons: list }, weapons, rules.mech, damage) : def;
  };
  const difficulty = match.difficulty
    ? prepareDifficulty(match.difficulty, balance.ai?.difficulty?.[match.difficulty]) : null;   // null = no AI brains (balance without ai levels)

  const half = a.size / 2;
  // [C138] static obstacles. An arena with collision "model" takes the shapes composed from the models (mapShapes.js,
  // attached by the loader as a.modelObstacles), split by the walk limit (mech height + headroom): walk obstacles (a
  // mech bumps into them; every 2D user reads `obstacles`) and overheads (bottom at the limit or higher: mechs walk
  // under them, casts still hit them - raycast.js). Other arenas: their `obstacles` from the ground, as before.
  const walkLimit = rules.mech.height + (rules.mech.headroom ?? 0);
  // A "model" arena loaded raw (without attachMapCollision: dev tests that fetch the JSON themselves) keeps its JSON
  // boxes - arena.modelCollision tells which one runs. The game's loaders always attach (src/game/mapCollision.js), and
  // the network fingerprint covers the attached list, so host and client never mix the two.
  const modelCollision = a.collision === MODEL_COLLISION && Array.isArray(a.modelObstacles);
  if (modelCollision && a.modelWalkLimit !== walkLimit) {
    throw new Error(`arena "${a.id}": shapes made for walk limit ${a.modelWalkLimit}, the rules have ${walkLimit} (rerun tools/buildings/gen-shapes.ps1)`);
  }
  const obstacles = [];
  const overheads = [];
  for (const o of modelCollision ? a.modelObstacles : a.obstacles) {
    const b = obstacleFromData(o);
    if (modelCollision && b.minY >= walkLimit) overheads.push(b); else obstacles.push(b);
  }
  const staticCount = obstacles.length;   // [C138] the grid covers these + overheads; later pushes are tested one by one
  const obstacleGrid = buildObstacleGrid(obstacles, staticCount, overheads, half, rules.sim.obstacleGridCell,
    rules.sim.gridMinObstacles, rules.sim.obstacleGridPad);
  // boundary walls as four boxes just outside the playable square (projectile hits; the mech is clamped instead)
  const t = rules.sim.wallThickness;
  const h = a.wallHeight;
  const walls = [
    { minX: -half - t, maxX: half + t, minZ: -half - t, maxZ: -half, minY: 0, maxY: h },
    { minX: -half - t, maxX: half + t, minZ: half, maxZ: half + t, minY: 0, maxY: h },
    { minX: -half - t, maxX: -half, minZ: -half, maxZ: half, minY: 0, maxY: h },
    { minX: half, maxX: half + t, minZ: -half, maxZ: half, minY: 0, maxY: h },
  ];
  // [C53] an arena with a ceiling (bunker, height in m): one slab over the whole square and the walls' thickness
  // (projectiles, missiles, aim rays and sight casts end on it; castSegment needs no change). Mechs neither jump nor
  // reach it. No `ceiling` (every open map) = no slab, the world is unchanged.
  const ceiling = Number.isFinite(a.ceiling) && a.ceiling > 0 ? a.ceiling : null;
  if (ceiling !== null) {
    walls.push({ minX: -half - t, maxX: half + t, minZ: -half - t, maxZ: half + t, minY: ceiling, maxY: ceiling + t });
  }
  const spawns = (match.targets && a.targets ? a.targets : []).map((s) => {
    const kind = targetKinds[s.kind];
    if (!kind) throw new Error(`balance: arena target of unknown kind "${s.kind}"`);
    const path = s.path ? s.path.flat() : null;
    return {
      kind,
      team: TEAM.HOSTILE,
      x: path ? path[0] : s.x,
      z: path ? path[1] : s.z,
      yaw: (s.yawDeg ?? 0) * DEG_TO_RAD,
      path,                          // flat [x0, z0, x1, z1, ...] or null
    };
  });
  // block C27: spawn zones take precedence over the points in a duel (solo vs. bots), free for all and team match; the
  // targets mode and co-op (Defense: coopSpawns) keep their points. ArenaSim.reset draws the mechs into the zones
  // (spawnZones.js) and writes mechSpawns[i].x / z / yaw; until then they stand at the first zone's centre.
  const spawnZones = !match.coop && !match.targets && !match.tdm && !match.campaign && !match.practice   // [C135] Practice: points
    ? prepareSpawnZones(a.spawnZones, half, rules) : null;
  // [C67] team deathmatch: the team bunkers with their lift bays (reinforce.js); every mech starts in a bay
  // [C75] Defense: an arena with a bunker of team 0 = the defenders' bunker (defense.js: start and respawn by lift)
  const bunkers = match.tdm
    ? prepareBunkers(a, match.teams, (balance.modes?.[match.mode]?.maxTeamSize ?? 0) + 1, match.tdm.bayRadius)
    : match.coop && Array.isArray(a.bunkers) && a.bunkers.some((b) => b?.team === 0)
      ? prepareBunkers(a, 1, match.mechs.length + 1, NaN)
      : null;
  // [C68] the bunkers' geometry (barriers.js): light barriers in the doorways, hangar roofs, the solid structure (walls,
  // berm, rails) joining the obstacles, and the ground of sunken floors and ramps. Deathmatch: the bunkers of the teams in
  // play (prepareBunkers); any other mode: every bunker of the arena data (the map looks the same)
  const barrierWorld = prepareBarriers(bunkers ?? a.bunkers ?? null, a.id);
  for (const o of barrierWorld.boxes) obstacles.push(o);
  // [C123] Steelfront structures join the obstacles (box.sf = structure index; raycast hits report SURFACE.OBSTACLE and
  // ArenaSim.resolveHit passes them to steelfront.js); a destroyed one stays as a low rubble box
  if (steelfront) for (const s of steelfront.structures) obstacles.push(s.box);
  const firstZone = spawnZones ? spawnZones.zones[0] : null;
  const startPoint = a.playerStart ?? { x: firstZone?.x ?? 0, z: firstZone?.z ?? 0 };
  const start = { x: startPoint.x, z: startPoint.z, yaw: (startPoint.yawDeg ?? 0) * DEG_TO_RAD };
  // mechs in match.mechs order (mech 0 = the local player / host view). Team match: arena.teamSpawns[team][spawn];
  // single player: team 0 at playerStart, team 1 at enemySpawns[spawn] (mechs past the arena's enemy spawns are left out)
  const mechSpawns = [];
  const enemySpawns = a.enemySpawns ?? [];
  for (const e of match.mechs) {
    let s;
    let path = null;   // [C135] a Practice range mech's walk: flat [x0, z0, x1, z1, ...] (src/ai/PracticeBrain.js)
    if (match.campaign) {   // [C92] campaign: the script's point of every unit (the player: its own, else playerStart)
      s = e.at ?? (e.team === TEAM.PLAYER ? a.playerStart : null);
      if (!s) throw new Error(`arena "${a.id}": campaign mech without a start point`);
    } else if (match.practice) {   // [C135] Practice: the player at playerStart, range mechs / the room bot at arena.practice
      // ('range' / 'room' = match.js PRACTICE_ROLE, spelled out here: world.js imports nothing of match.js)
      const pr = e.practice === 'range' ? a.practice?.range?.[e.spawn] : e.practice === 'room' ? a.practice?.room?.bot : null;
      if (e.practice && !pr) continue;   // no point for it: left out (like a single player's extra enemy)
      if (!pr) s = a.playerStart;
      else if (Array.isArray(pr.path) && pr.path.length >= 2) {
        path = pr.path.flat();
        s = { x: path[0], z: path[1], yawDeg: (yawOf(path[2] - path[0], path[3] - path[1])) / DEG_TO_RAD };
      } else s = pr;
    } else if (bunkers) {   // [C67] placeholder in its team's bunker (bay = spawn index); reinforce.js assigns the real bay
      const bay = bunkers[e.team].bays[e.spawn % bunkers[e.team].bays.length];
      s = { x: bay.x, z: bay.z, yawDeg: bay.yaw / DEG_TO_RAD };
    } else if (firstZone) {   // block C27: placeholder, the zone roll of ArenaSim.reset decides
      s = firstZone;
    } else if (match.coop) {   // block C24: co-op (Defense), every mech team 0 at arena.coopSpawns[spawn]
      s = a.coopSpawns?.[e.spawn];
      if (!s) throw new Error(`arena "${a.id}": no coopSpawns[${e.spawn}]`);
    } else if (match.ffa) {   // block C20: free for all, mech i = team i at arena.ffaSpawns[spawn]
      s = a.ffaSpawns?.[e.spawn];
      if (!s) throw new Error(`arena "${a.id}": no ffaSpawns[${e.spawn}]`);
    } else if (match.teamMatch) {
      s = a.teamSpawns?.[e.team]?.[e.spawn];
      if (!s) throw new Error(`arena "${a.id}": no teamSpawns[${e.team}][${e.spawn}]`);
    } else if (e.team === TEAM.PLAYER) {
      s = a.playerStart;
    } else {
      s = enemySpawns[e.spawn];
      if (!s) continue;
    }
    // team 0 / 1 = TEAM.PLAYER / TEAM.HOSTILE; a free-for-all mech keeps its own team (its index)
    // [C67] team deathmatch: team ids 0..teams-1 as they are (0 / 1 = TEAM.PLAYER / TEAM.HOSTILE)
    mechSpawns.push({ def: loadoutDef(e.mech, e.weapons),
      team: match.ffa || match.tdm || match.campaign ? e.team : (e.team === 0 ? TEAM.PLAYER : TEAM.HOSTILE),   // [C92] campaign: neutral bands 2..
      x: s.x, z: s.z, yaw: (s.yawDeg ?? 0) * DEG_TO_RAD, ai: e.ai === true,
      ...(match.practice ? { practice: e.practice ?? null, path } : null) });   // [C135] Practice role + walk (other modes: as before)
  }
  // block C24, Defense: monster types, waves, portals, the flow field; the building joins the obstacles (last one)
  let defense = null;
  if (match.coop) {
    if (!balance.defense) throw new Error('balance: Defense mode without balance.defense (data/defense.json)');
    // [C105] match.hunter: data/hunter.json (no building / portals; defense.hunter = the wave order, emerge points, points)
    defense = prepareDefense(balance.defense, a, obstacles, half, rules, match.difficulty, match.hunter === true);
  }
  return {
    defense,              // block C24: prepared data/defense.json + arena portals / flow field (null outside Defense)
    steelfront,           // [C123] prepared data/steelfront.json + the arena's structures / lanes (steelfrontWorld.js), null outside
    mechs,
    damage,
    heat: { ...balance.heat },
    energy: prepareEnergy(balance.energy),
    shield: { ...balance.shield },      // { max, regenPerSec, regenDelay, absorb } (damage.js, energy.js)
    weapons,
    armRaise: prepareArmRaise(balance.armRaise),   // [C13] { holdSeconds, lowerSeconds } (mech.js stepArmRaise)
    meleeSweep: prepareMeleeSweep(balance.meleeSweep),   // [C121] secondary melee hits (weapons.js meleeSpread); null = none
    targetKinds,
    difficulty,
    arena: {
      id: a.id,
      half,
      wallHeight: h,
      ceiling,            // [C53] ceiling height (m) or null = open sky; its slab is the last box of `walls`
      obstacles,
      overheads,          // [C138] [{ minX..maxY (+ cx, cz, r) }] overhead model shapes (casts only; [] off model collision)
      staticCount,        // [C138] obstacles[0..staticCount) = the map's static obstacles (in obstacleGrid)
      obstacleGrid,       // [C138] broadphase of the static obstacles + overheads (obstacleGrid.js), null = few obstacles
      walkLimit,          // [C138] mech height + headroom (overheads start here); walkObstaclesFor() for other heights
      modelCollision,     // [C138] true = the static obstacles are the model shapes (data collision "model", attached)
      walls,
      start,
      spawns,
      mechSpawns,
      spawnZones,         // block C27: prepared zones (spawnZones.js prepareSpawnZones), null = fixed spawn points
      bunkers,            // [C67] prepared team bunkers (prepareBunkers), null outside the team deathmatch; [C75] Defense: the defenders' bunker (team 0) when the arena has one
      barriers: barrierWorld.barriers,   // [C68] [{ minX..maxY, team, bunker }] light barriers (raycast.js, mech collision)
      roofs: barrierWorld.roofs,         // [C68] [{ minX..maxY, team }] hangar roof slabs (raycast.js only)
      grounds: barrierWorld.grounds,     // [C68] sunken floors + ramps (barriers.js groundAt / castGround), [] = flat
      water: prepareWater(a),            // [C106] { shoreRadius, deepRadius, warnWidth, slow } on a "circle" arena, null = square map
    },
  };
}
