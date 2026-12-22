// Steel Men – combat rules: who can hit whom, engagement range, firing and resolving hits.
// All numbers come from data/stats.json (weapon stats and rules.combat).
import * as THREE from 'three';
import { getStats, applyArmor, teamRule, setArmorHit, armorHitPierceNow, armorHitShredNow } from '../data/Stats.js';
import { VFX, GENERATOR_BLAST, TARGET_PRIORITY, TARGET_SCAN, MELEE_STRUCTURE, AIR, ACCURACY, LOS, A16, ABILITIES, NM2, SIM } from '../config.js';
import { absorbShields, guardedTotal } from './Shields.js'; // [AB1-W1] shields before the parts, guard after armour
import { play, weaponSoundEvent, meleeSoundEvent, impactSoundEvent } from '../audio/Sound.js';
import { applyWeaponEffects, armorShredOf } from './StatusEffects.js';
import { areHostile } from './Alliances.js';
import { attacksAllowed } from './PreBuild.js';
import { isDesignatedFor, auraRule } from './Auras.js'; // [A9-buildings] target designation
import { playerOption } from './commands/optionCommands.js'; // [P2711-W1] noAttackEmptyMechs (also registers the command)
import { directBlockT, lastShotBlocker, isWallPiece } from './ShotLine.js'; // [C7-shot] walls stop direct fire (2D)

const DEG = Math.PI / 180;
const BURST_INTERVAL = 0.08;          // s between shots of one burst (visual spacing); weapon burstInterval overrides it
const COLOR_PHYSICAL = 0xffd27a;
const COLOR_ENERGY = 0x66e0ff;
const EPSILON = 1e-9;                  // numeric guard (not a tuning value)
const NEARLY_VERTICAL = 0.9;           // |dir.y| above this: build the cone basis from another axis (geometry, not tuning)
const ARM_SLOTS = ['leftArm', 'rightArm']; // same as ModularMech.ARM_SLOTS (not imported – circular import)
const UP = new THREE.Vector3(0, 1, 0);
const RIGHT = new THREE.Vector3(1, 0, 0);
const _v = new THREE.Vector3();
const NO_WEAPONS = Object.freeze([]);  // shared empty list (threatOf: units without weapons)
const FOOTPRINT_BOX = { dirX: 1, dirZ: 0, halfA: 0, halfB: 0 }; // scratch of footprintBox (read at once, never kept)
const SWEEP_NEAR = new THREE.Vector3(); // scratch: nearest wreck point of a sweep
const TRACE_FOUND = [];                 // scratch: candidates of traceUnits
const TRACE_POOL = [];                  // pooled { unit, t, factor } entries of traceUnits

// [K3a] Scenario combat hooks (campaign missions only, docs/notes/k3a-forces.md). null = no scenario: nothing changes.
//   onDamage(attacker, unit, dealt, killed) – after every hit with a known attacker (losses, provokeOnDamage, civilians)
//   collateral(attacker, unit) → boolean     – a non-enemy that blasts / stray shots still hurt (scenario neutrals)
let scnHooks = null;
export function setScenarioCombatHooks(hooks) { scnHooks = hooks ?? null; }
export const scenarioCombatHooks = () => scnHooks;

// ---------- queries ----------

/** A unit that can be shot at: alive, in the world, not hidden inside a mech */
export function isTargetable(unit) {
  return !!unit && !!unit.world && !unit.destroyed && !unit.removed && !unit.inside;
}

// ---------- [N7-los] line of sight over tall map obstacles ----------

const _losHit = new THREE.Vector3();

/**
 * Fraction (0..1) along from→to where the segment first enters a tall map obstacle (GameMap.losBlockers) below its top
 * edge, or -1 when the way is clear. A segment that starts inside an obstacle is not blocked by it. Pure geometry.
 */
function losBlockT(world, from, to) {
  const map = world.map;
  if (!LOS.enabled || !map?.losBlockers) return -1;
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  const dy = to.y - from.y;
  let best = Infinity;
  for (const o of map.losBlockers(world, LOS.minHeight)) {
    const ox = o.x - from.x;
    const oz = o.z - from.z;
    let t0;
    if (o.radius !== undefined) {
      const a = dx * dx + dz * dz;
      if (a < EPSILON) continue;
      const proj = (ox * dx + oz * dz) / a;
      const perp2 = ox * ox + oz * oz - proj * proj * a;
      const r2 = o.radius * o.radius;
      if (perp2 >= r2 || ox * ox + oz * oz < r2) continue;
      t0 = proj - Math.sqrt((r2 - perp2) / a);
    } else {
      let lo = 0;
      let hi = 1;
      let hit = true;
      // x slab, then z slab (inline: no temporary arrays)
      if (Math.abs(dx) < EPSILON) { if (Math.abs(ox) >= o.halfX) hit = false; } else {
        const a = (ox - o.halfX) / dx; const b = (ox + o.halfX) / dx;
        lo = Math.max(lo, Math.min(a, b)); hi = Math.min(hi, Math.max(a, b));
      }
      if (Math.abs(dz) < EPSILON) { if (Math.abs(oz) >= o.halfZ) hit = false; } else {
        const a = (oz - o.halfZ) / dz; const b = (oz + o.halfZ) / dz;
        lo = Math.max(lo, Math.min(a, b)); hi = Math.min(hi, Math.max(a, b));
      }
      if (!hit || lo > hi) continue;
      // starting inside the box (lo stays 0 because the start is within both slabs): not blocked by it
      if (Math.abs(ox) < o.halfX && Math.abs(oz) < o.halfZ) continue;
      t0 = lo;
    }
    if (t0 < 0 || t0 > 1 || t0 >= best) continue;
    if (from.y + dy * t0 <= o.top - LOS.clearance) best = t0; // the ray enters below the top edge
  }
  return best === Infinity ? -1 : best;
}

/** [N7-los] True when no tall map obstacle stands between two points (world coordinates, y = height of the ray) */
export function hasLineOfSight(world, from, to) {
  return losBlockT(world, from, to) < 0;
}

/**
 * [N7-los] Where a shot from→to is stopped by a tall map obstacle: the entry point (written to `out`), or null when the
 * way is clear. Used by releaseAttack; the shot then hits the obstacle and does nothing.
 */
export function losImpact(world, from, to, out = _losHit) {
  const t = losBlockT(world, from, to);
  return t < 0 ? null : out.lerpVectors(from, to, t);
}

/**
 * [N7-los][C7-shot] Direct-fire line between two units (centre to centre, 2D): tall map obstacles and player walls stop
 * it whatever their height (src/game/ShotLine.js). Aircraft fly over and `indirect` (artillery) lobs over: always clear.
 * A wall-mounted turret shoots over its own walls; a wall target is aimed at on its nearest box point.
 */
export function clearShot(world, unit, other, indirect = false) {
  if (indirect || other.airborne || unit.airborne || !world) return true;
  return directBlockT(world, unit, other, unit.position.x, unit.position.z, other.position.x, other.position.z) < 0;
}

/** [C7-shot] Does a unit fire indirectly (any artillery weapon)? `ws` = its weapon list (read once by the caller) */
export function firesIndirect(ws) {
  if (!ws) return false;
  for (let i = 0; i < ws.length; i++) if (ws[i].stats?.class === 'artillery') return true;
  return false;
}

/** [C7-shot] Free line for one weapon (stats): artillery always, other classes need clearShot */
export function weaponLineClear(unit, weapon, target) {
  return weapon?.class === 'artillery' || clearShot(unit.world, unit, target);
}

/**
 * Different teams that are not allied (src/game/Alliances.js; without alliances = different teams). [K1] In a mission
 * the scenario relations decide (Alliances.areHostile): neutral teams are never enemies; without a scenario = !areAllies.
 */
export const areEnemies = (a, b) => areHostile(a.team, b.team);

/**
 * Distance from a unit's centre to the edge of the target. Units are circles (radius); buildings are measured to
 * their footprint box (a wall segment's box turns with its line), so an attacker standing at a long wall or a wide
 * hall is as close as it looks – the averaged circle radius was far off on the short side of a building.
 */
export function edgeDistance(from, target) {
  const box = footprintBox(target);
  if (box) return boxDistance(from.position, target, box);
  return circleEdgeDistance(from, target);
}

// Centre distance minus the target's radius (the circle every unit and the old building model used)
function circleEdgeDistance(from, target) {
  const d = Math.hypot(target.position.x - from.position.x, target.position.z - from.position.z);
  return Math.max(0, d - (target.radius ?? 0));
}

/**
 * Box of a building in its own axes: { dirX, dirZ, halfA, halfB } (A along dir, B across), or null for other units.
 * Buildings keep an axis-aligned footprint (already swapped for 90° turns); a wall segment (length, halfThick) lies
 * along its yaw – the same direction Walls.segmentShapes uses (cos yaw, −sin yaw).
 */
function footprintBox(target) {
  if (!target.isStructure || !target.footprint) return null;
  const box = FOOTPRINT_BOX; // reused: callers read it at once
  if (typeof target.length === 'number' && typeof target.halfThick === 'number') {
    const yaw = target.rotation.y;
    box.dirX = Math.cos(yaw); box.dirZ = -Math.sin(yaw); box.halfA = target.length / 2; box.halfB = target.halfThick;
    return box;
  }
  box.dirX = 1; box.dirZ = 0; box.halfA = target.footprint.halfX; box.halfB = target.footprint.halfZ;
  return box;
}

// Distance from a point to a box (0 inside)
function boxDistance(p, target, box) {
  const dx = p.x - target.position.x;
  const dz = p.z - target.position.z;
  const a = dx * box.dirX + dz * box.dirZ;
  const b = -dx * box.dirZ + dz * box.dirX;
  return Math.hypot(Math.max(0, Math.abs(a) - box.halfA), Math.max(0, Math.abs(b) - box.halfB));
}

/**
 * Can a melee swing of weapon stats `s` still reach the target? Weapon range × rules.combat.meleeReachFactor, plus
 * MELEE_STRUCTURE.reachBonus against buildings. Against a building the more lenient of box and circle distance counts:
 * an attacker that stopped because it touches the circle (ModularMech's "touching" test) still lands its blow.
 */
export function meleeReaches(attacker, s, target) {
  const reach = s.range * getStats().rules.combat.meleeReachFactor;
  if (!target.isStructure) return edgeDistance(attacker, target) <= reach;
  const d = Math.min(edgeDistance(attacker, target), circleEdgeDistance(attacker, target));
  return d <= reach + MELEE_STRUCTURE.reachBonus;
}

/** Signed angle (rad) between the unit's facing and the direction to a point */
export function angleTo(unit, point) {
  const want = Math.atan2(point.x - unit.position.x, point.z - unit.position.z);
  const diff = want - unit.rotation.y;
  return Math.atan2(Math.sin(diff), Math.cos(diff));
}

/** Weapons may only fire forward: target must be inside the weapon's fire arc */
export function inFireArc(unit, weapon, target) {
  return Math.abs(angleTo(unit, target.position)) <= (weapon.fireArc * DEG) / 2;
}

/**
 * [N7] Can weapon stats `weapon` hit the target's layer? Aircraft (`airborne`) only with "air" in weapon.targets;
 * ground units / buildings with "ground" – enforced only with AIR.enforceGroundTargets (else every weapon hits ground).
 * Missing targets = ["ground"] (defaults.weapon).
 */
export function hitsLayer(weapon, target) {
  const t = weapon.targets;
  if (target.airborne) return Boolean(t?.includes('air'));
  return !AIR.enforceGroundTargets || !t || t.includes('ground');
}

/**
 * [N7] Has the unit any weapon that can hit the target's layer? Units without a weapons list (a guarded point used as
 * viewer) are not restricted. Ground targets never restrict unless AIR.enforceGroundTargets.
 * @param {Array} [weapons]  unit.weapons read once by the caller (loops – the getter builds a new array)
 */
export function canEngage(unit, target, weapons) {
  if (!target.airborne && !AIR.enforceGroundTargets) return true;
  const ws = weapons === undefined ? unit.weapons : weapons;
  if (!ws) return true;
  for (let i = 0; i < ws.length; i++) if (hitsLayer(ws[i].stats ?? ws[i], target)) return true;
  return false;
}

/**
 * [N7] Remembers who shot at a unit (idle units fight back, fog reaction) – but not an aircraft the unit cannot hit,
 * so a tank without anti-air does not chase a jet it can never shoot (UnitCombat / ModularMech fight back blindly).
 */
function noteAttacker(unit, attacker) {
  if (canEngage(unit, attacker)) unit.lastAttacker = attacker;
}

export function inWeaponRange(unit, weapon, target) {
  if (!hitsLayer(weapon, target)) return false; // [N7] ground weapons cannot hit aircraft
  // Melee at a building: as lenient as the swing itself (meleeReaches), so a unit that stopped touching it attacks
  if (weapon.class === 'melee' && target.isStructure) {
    const d = Math.min(edgeDistance(unit, target), circleEdgeDistance(unit, target));
    return d <= weapon.range + MELEE_STRUCTURE.reachBonus && d >= (weapon.minRange ?? 0);
  }
  const d = edgeDistance(unit, target);
  return d <= weapon.range && d >= weapon.minRange;
}

export function canFireAt(unit, weapon, target) {
  return unit.scnUnarmed !== true // [K3a] scenario civilians never fire
    && attacksAllowed(unit.world) && isTargetable(target) && areEnemies(unit, target)
    && !unit.world?.stealth?.hiddenFrom(unit.team, target) // [A9-buildings] an undetected cloaked unit cannot be targeted
    && inWeaponRange(unit, weapon, target) && inFireArc(unit, weapon, target)
    && weaponLineClear(unit, weapon, target); // [C7-shot] no direct fire through walls
}

// ---------- automatic target choice (TARGET_PRIORITY) ----------

/** Damage per second of one weapon (all damage types, whole burst, over attack time + cooldown) */
export function weaponDps(s) {
  if (!s) return 0;
  let dmg = 0;
  const damage = s.damage;
  if (damage) for (const k in damage) dmg += damage[k] || 0;
  const cycle = (s.attackTime ?? 0) + (s.cooldown ?? 0);
  return cycle > 0 ? (dmg * (s.burst ?? 1)) / cycle : 0;
}

/** How dangerous a unit is: summed DPS of its weapons; 0 for a mech without crew (it cannot fight) */
export function threatOf(unit) {
  if (unit.isMech && !unit.crew) return 0;
  if (unit.scnUnarmed === true) return 0; // [K3a] scenario civilians are never a threat
  let dps = 0;
  const ws = unit.weapons ?? NO_WEAPONS; // (a mech's getter builds the list once per call)
  for (let i = 0; i < ws.length; i++) dps += weaponDps(ws[i].stats);
  return dps;
}

/** Priority class of a target: 0 = can fight back, 1 = unarmed unit, 2 = building / wall without weapons */
export function targetClass(unit) {
  if (threatOf(unit) > 0) return 0;
  return unit.isStructure ? 2 : 1;
}

/** Cost of attacking `other` (lower = better): edge distance + class penalty − threat bonus */
export function targetCost(unit, other, dist = edgeDistance(unit, other)) {
  const threat = threatOf(other);
  const penalty = threat > 0 ? TARGET_PRIORITY.armedPenalty
    : other.isStructure ? TARGET_PRIORITY.structurePenalty : TARGET_PRIORITY.unarmedPenalty;
  const bonus = Math.min(threat * TARGET_PRIORITY.dpsWeight, TARGET_PRIORITY.dpsBonusMax);
  return dist + penalty - bonus;
}

/**
 * [PERF1] Is it this unit's tick to look for an automatic target? Every `every` ticks (TARGET_SCAN), spread over the
 * units by eid so they do not all scan in the same tick. Deterministic (world.tick, eid). A unit without world / eid
 * scans every tick.
 */
export function scanDue(unit, every = TARGET_SCAN.everyTicks) {
  const tick = unit.world?.tick;
  if (tick === undefined || unit.eid == null || every <= 1) return true;
  return (tick + unit.eid) % every === 0;
}

/**
 * Best enemy for an AUTOMATIC attack (never for a player's attack order): same candidates as World.nearestEnemy
 * (enemy, visible to the unit's team, edge distance <= range, filter) but ranked by targetCost – armed units before
 * unarmed ones, walls and plain buildings last, a dangerous unit preferred over a slightly nearer harmless one.
 * Deterministic: world.units order, the first of equal costs wins.
 * @param {object} unit   { position, team } (+ world, or pass `world` – e.g. a guarded point)
 */
export function pickTarget(unit, range, filter = () => true, world = unit.world) {
  let best = null;
  let bestCost = Infinity;
  const skipEmpty = playerOption(world, unit.team, 'noAttackEmptyMechs'); // [P2711-W1] the player's option (AI: off)
  const ws = unit.weapons ?? null; // [R1] read once (getter allocates); null = not restricted, as in canEngage
  const indirect = firesIndirect(ws); // [C7-shot] artillery picks targets behind walls (its other weapons check per weapon)
  // [PERF1] the cached allUnits + isTargetable instead of world.units (two new arrays per call); the cheap tests first
  // (team, distance) – the same candidates and the same order, so the same pick
  const all = world.allUnits;
  for (let i = 0; i < all.length; i++) {
    const other = all[i];
    if (!isTargetable(other) || !areEnemies(unit, other)) continue;
    if (skipEmpty && other.isMech && !other.crew) continue; // [P2711-W1] crewless mech: never an automatic target
    const d = edgeDistance(unit, other);
    if (d > range) continue;
    // [N7] canEngage: aircraft only for units with an anti-air weapon
    // (world.canSee reads only viewer.team – a plain { position, team } works as the viewer)
    if (!canEngage(unit, other, ws) || !filter(other) || !world.canSee(unit, other)) continue;
    if (!clearShot(world, unit, other, indirect)) continue; // [N7-los][C7-shot] not behind a tall map obstacle / wall
    const cost = targetCost(unit, other, d);
    if (cost < bestCost) { best = other; bestCost = cost; }
  }
  return best;
}

/**
 * [P2711-W1] `target` is a crewless mech and `team` has the player option noAttackEmptyMechs: no automatic attack on it
 * (a player's explicit attack order still goes on). No allocation.
 */
export function ignoredAutoTarget(world, team, target) {
  return Boolean(target?.isMech) && !target.crew && playerOption(world, team, 'noAttackEmptyMechs');
}

/**
 * Automatic attack on a poor target (unarmed / building) while a better class is in sight: returns the better
 * target (TARGET_PRIORITY.retargetClassGap classes better), else null. Player orders (not auto) never switch.
 */
export function betterAutoTarget(unit, order, range) {
  if (order?.type !== 'attack' || !order.auto || !isTargetable(order.target)) return null;
  // [P2711-W1] the target lost its crew and the team ignores crewless mechs: any other target is better
  if (ignoredAutoTarget(unit.world, unit.team, order.target)) return pickTarget(unit, range);
  const cls = targetClass(order.target);
  if (cls === 0 || !scanDue(unit)) return null; // [PERF1] the switch to a better class is checked every few ticks
  const best = pickTarget(unit, range);
  return best && best !== order.target && targetClass(best) <= cls - TARGET_PRIORITY.retargetClassGap ? best : null;
}

/**
 * Distance a mech tries to keep from its target.
 * stance 'melee' -> closest melee weapon range; 'ranged' -> longest ranged weapon range.
 * Falls back to the other group when the mech has no weapon of the preferred kind; null = no weapons.
 */
export function engagementRange(mech, stance) {
  const ws = mech.weapons;
  let minMelee = Infinity;
  let maxRanged = -Infinity;
  for (let i = 0; i < ws.length; i++) {
    const w = ws[i].stats;
    if (w.class === 'melee') { if (w.range < minMelee) minMelee = w.range; } else if (w.range > maxRanged) maxRanged = w.range;
  }
  const factor = getStats().rules.combat.approachRangeFactor;
  if (stance === 'melee' && minMelee !== Infinity) return minMelee * factor;
  if (maxRanged !== -Infinity) return maxRanged * factor;
  if (minMelee !== Infinity) return minMelee * factor;
  return null;
}

/** Point to aim at (centre of mass) */
export function aimPoint(unit, out = new THREE.Vector3()) {
  return out.copy(unit.position).setY(unit.position.y + (unit.aimHeight ?? 1));
}

// ---------- firing ----------

/**
 * Releases one attack of a weapon at a target – called at the weapon's hit moment (hitAt).
 * Melee lands instantly (how: the weapon's hitType, Stats.HIT_TYPES – 'sweep' / 'sweepWide' = every enemy in an arc
 * in front, 'sweepNarrow' = only a unit right beside the target, 'slam' = shock wave (splashRadius) around the ground point under the target, 'single' = the target only);
 * spread weapons fire pellets in a cone; hitscan weapons draw a tracer; others launch homing projectiles.
 * [AN1-F1] Nothing here reads animation: the hit type is weapon data, the shot origin the part's rest-pose muzzle.
 * @param {object} weapon  runtime weapon { part, stats }
 * @param {object} [attack] { hit } – melee hit type (mechs: weapon stats.hitType; vehicles / structures: 'single')
 */
export function releaseAttack(world, attacker, weapon, target, { hit = 'single' } = {}) {
  if (!attacksAllowed(world)) return; // [N8] no damage during the pre-build phase
  const s = weapon.stats;
  if (!isTargetable(target) || (attacker.destroyed && s.class === 'melee')) return;
  // A swing misses a target that got pushed / walked out of reach since the attack started
  if (s.class === 'melee' && !meleeReaches(attacker, s, target)) return;
  world.stealth?.noteFired(attacker); // [A9-buildings] firing reveals a cloaked unit (Stealth.js)
  if (attacker.isMech || attacker.reactorAbility) attacker.lastAttackTick = world.tick; // [AB1-W1] ([NM2] reactor of a vehicle too) an own attack delays self-repair (Shields.js)
  if (s.selfCentered) { selfBlast(world, attacker, s); return; } // [NM2] stomp: the target only triggered it
  const color =(s.damage.energy ?? 0) > (s.damage.physical ?? 0) ? COLOR_ENERGY : COLOR_PHYSICAL;
  // [NM2] damage ramp on the same target (weapon state), shots of one burst on different enemies (multiTarget)
  const rampMul = s.ramp ? stepRamp(world, weapon, target, s.ramp) : 1;
  const multi = s.multiTarget && s.class !== 'melee' ? multiTargets(world, attacker, s, target) : null;
  const leftover = s.multiTarget?.leftoverFactor ?? 1;
  const primary = target;

  for (let i = 0; i < s.burst; i++) {
    world.schedule(i * (s.burstInterval ?? BURST_INTERVAL), drawnFrom(world, () => { // [VZ1-W3] weapon burstInterval (s)
      const target = multi ? (multi[i] ?? primary) : primary; // [NM2] multiTarget: shot i at the i-th enemy, the rest at the main one
      const shotK = multi && i >= multi.length ? leftover * rampMul : rampMul;
      if (!isTargetable(target)) return;
      if (i > 0 && attacker.destroyed && s.class !== 'melee') return; // [VZ1] later shots of a burst die with the shooter (qa-vz1 3.1)
      if (s.class === 'melee') { play(meleeSoundEvent(s), { position: attacker.position }); resolveMelee(world, attacker, s, target, hit); world.effects.shotSource?.(attacker, weapon.part, i, attacker.position) /* [NM3-W1] drawing only: colour of the maker */; world.effects.weaponHit?.(s.id, aimPoint(target, _v)); return; } // [FX1] melee impact (visual only, reads position)
      const aim = aimPoint(target);
      const from = weapon.part.muzzlePoint(i); // launch socket of the weapon part ([AN1-F1] rest pose × mech transform, no animation)
      world.effects.shotSource?.(attacker, weapon.part, i, from); // [AN1-F7] drawing only: effects of this shot start at the animated muzzle
      play(weaponSoundEvent(s), { position: from }); // [A6] presentation only: never read back
      // [N7-los][C7-shot] a wall / tall map obstacle in the way (2D line from the shooter's centre, as clearShot): the shot
      // stops there. Artillery lobs over, aircraft fly over. canFireAt already demanded a free line when the attack began,
      // so this only happens when the line closed since (target moved behind a wall, a wall finished meanwhile).
      // A map obstacle takes nothing; a wall piece (player wall / gate / post, scenario entity on walls) takes the hit as a
      // normal weapon hit (its armour, no splash) when sideFactor allows it – an own wall only with friendly fire.
      const blockT = s.class === 'artillery' || attacker.airborne || target.airborne ? -1
        : directBlockT(world, attacker, target, attacker.position.x, attacker.position.z, aim.x, aim.z);
      if (blockT >= 0) {
        const wall = lastShotBlocker();
        const stop = _losHit.lerpVectors(from, aim, blockT).clone(); // allocation only on a blocked shot
        const hitWall = wall && isTargetable(wall) && sideFactor(world, attacker, wall, s) > 0
          ? () => hitBlockingWall(world, attacker, s, wall) : NO_OP;
        if (s.projectileSpeed > 0) world.effects.projectile(from, () => stop, s.projectileSpeed, color, hitWall, projectileLook(s, impactSoundEvent(s, !wall)));
        else { world.effects.tracer(from, stop, s.projectileColor || color, impactSoundEvent(s, !wall), s.id); hitWall(); } // [Z4] obstacle = ground sound
        return;
      }
      if (s.passThrough && s.projectileSpeed > 0) { launchOrb(world, attacker, s, from, aim, color, shotK); return; } // [NM2] slow orb
      if (s.cone) { fireCone(world, attacker, s, from); return; } // [A16] flamethrower: everything in the cone
      if (s.spread > 0) { firePellet(world, attacker, s, from, aim, color); return; }
      // Hit roll when the shot leaves: a miss flies into the ground beside the target (and may splash there)
      noteAttacker(target, attacker); // lets idle units fight back (even when the shot misses)
      const onTarget = rollHit(world, attacker, s, target);
      let miss = onTarget ? null : missPoint(world, attacker, s, target);
      // A missed shot hits whatever stands in its way (a unit or a wreck) before reaching the ground beside the target
      let victim = null;
      let wreck = null;
      let victimFactor = 1;
      if (miss && ACCURACY.enabled && getStats().rules.combat.accuracy.missHitsInPath) {
        const block = interceptMiss(world, attacker, s, target, from, miss);
        if (block) { miss = block.point; victim = block.unit ?? null; wreck = block.wreck ?? null; victimFactor = block.factor ?? 1; }
      }
      const land = (point) => {
        if (wreck) { resolveWreckImpact(world, attacker, s, wreck, point); return; }
        // [A16] a photon deflector on the unit that is hit may send the shot back (no damage to it)
        if ((onTarget || victim) && deflectShot(world, attacker, s, victim ?? target, point, from, color)) return;
        if (victim && areEnemies(attacker, victim)) noteAttacker(victim, attacker);
        resolveShot(world, attacker, s, victim ?? target, point, from, onTarget || !!victim, victimFactor * shotK); // [NM2] shotK 1 = as before
      };
      const impact = impactSoundEvent(s, !!miss && !victim && !wreck); // [Z4] presentation only
      if (s.projectileSpeed > 0) {
        const homing = () => (isTargetable(target) ? aimPoint(target, _v) : aim);
        world.effects.projectile(from, miss ? () => miss : homing, s.projectileSpeed, color, land, projectileLook(s, impact));
      } else {
        world.effects.tracer(from, miss ?? aim, s.projectileColor || color, impact, s.id); // data colour (e.g. laser beams) overrides the damage-type colour
        land(miss ?? aim);
      }
    }));
  }
}

/**
 * [AN1-F7] Wraps one scheduled shot: whatever path it takes, the shooter named to the effects (Effects.shotSource, drawing
 * only) is forgotten afterwards. Changes nothing the simulation computes.
 */
function drawnFrom(world, shot) {
  return () => {
    try { shot(); } finally { world.effects.shotSource?.(null); }
  };
}

// Size and shape of a weapon's projectile (weapon data; shape falls back to the dominant damage type)
function projectileLook(s, impact = impactSoundEvent(s, false)) {
  const energy = (s.damage.energy ?? 0) > (s.damage.physical ?? 0);
  return {
    size: s.projectileSize ?? 0,
    shape: s.projectileShape || VFX.projectile.defaultShape[energy ? 'energy' : 'physical'],
    color: s.projectileColor || null,
    impact, // [Z4] sound event at arrival (Sound.impactSoundEvent)
    weapon: s.id, // [FX1] weapon id → effect models (data/fxModels.json), visual only
  };
}

/**
 * One shot at a target (hit already rolled): damage and effects on a hit; splash around the impact point
 * (target surface on a hit, the ground beside it on a miss); piercing into units behind. XP for the crew.
 * @param {THREE.Vector3} from  where the shot came from (direction of the pierce)
 */
const NO_OP = () => {}; // [C7-shot] landing of a shot stopped by a map obstacle

/**
 * [C7-shot] A shot stopped by a wall piece hits it (decision 30. 11.): one normal weapon hit (armour, weapon
 * effects, XP for an enemy wall) scaled by sideFactor, no splash. Called when the shot lands (projectile) or at once.
 */
function hitBlockingWall(world, attacker, s, wall) {
  if (!isTargetable(wall)) return;
  const ff = sideFactor(world, attacker, wall, s);
  if (ff <= 0) return;
  const score = { dealt: 0, kills: 0 };
  applyHit(world, attacker, s, wall, ff, attacker.position, 1, score);
  awardXp(attacker, score.dealt, score.kills);
}

function resolveShot(world, attacker, s, target, point, from, hit, factor = 1) {
  const score = { dealt: 0, kills: 0 };
  const landed = hit && isTargetable(target);
  if (landed) applyHit(world, attacker, s, target, factor, attacker.position, 1, score);
  // The blast happens on the target's surface facing the shooter, not in its centre (a big mech would swallow it);
  // a near miss on the ground can still catch the target itself
  if (s.splashRadius > 0) {
    explode(world, attacker, s, landed ? surfacePoint(target, point, from) : point, landed ? [target] : [], score);
  }
  if (landed && s.pierce) pierce(world, attacker, s, from, point, target, score);
  awardXp(attacker, score.dealt, score.kills);
}

// All rolls use the world's seeded generator (src/core/Rng.js) – never Math.random (lockstep determinism)
const rollHit = (world, attacker, s, unit) => world.rng.next() < hitChance(s, attacker, unit);

/**
 * Chance (minHitChance … 1) that one shot / blow of weapon stats `s` hits `unit` (rules.combat.accuracy, ACCURACY.enabled):
 *  - melee: accuracy × meleeAccuracyFactor − evasion (no range or movement part);
 *  - ranged: accuracy × rangeFactor − evasion − movingPenalty, where rangeFactor falls linearly from 1 (up to
 *    optimalRangeFactor × range) to longRangeFactor (at the weapon's range) – a weapon may override both with
 *    accuracyOptimalRange / accuracyLongFactor – and the moving penalty is movingPenalty × min(1, target speed ×
 *    flight time / movingRefSize); hitscan weapons and homing missiles (s.homing) have no moving penalty.
 * Target size does not matter. Pure function of positions and data (no rng): the report below and the AI may call it.
 */
export function hitChance(s, attacker, unit) {
  const rules = getStats().rules.combat;
  // [A9-buildings] a target designated for the attacker's alliance (Auras.js, truckTargeting) is easier to hit
  const evasion = (unit.evasion ?? 0) - (attacker && isDesignatedFor(unit, attacker.team) ? auraRule('designationAccuracy') : 0);
  // [NM2] the shooter's own accuracy bonus: command aura (Auras → unit.auraAccuracy) + stability legs (unit.stabilityAccuracy)
  const bonus = attacker ? (attacker.auraAccuracy ?? 0) + (attacker.stabilityAccuracy ?? 0) : 0;
  const acc = bonus !== 0 ? s.accuracy + bonus : s.accuracy;
  if (!ACCURACY.enabled) return THREE.MathUtils.clamp(acc - evasion, rules.minHitChance, 1);
  const a = rules.accuracy;
  if (s.class === 'melee') return THREE.MathUtils.clamp(acc * a.meleeAccuracyFactor - evasion, rules.minHitChance, 1);
  const dist = edgeDistance(attacker, unit);
  const optimal = (s.accuracyOptimalRange ?? a.optimalRangeFactor) * s.range;
  const t = s.range > optimal ? THREE.MathUtils.clamp((dist - optimal) / (s.range - optimal), 0, 1) : 0;
  let chance = acc * THREE.MathUtils.lerp(1, s.accuracyLongFactor ?? a.longRangeFactor, t) - evasion;
  if (s.projectileSpeed > 0 && !(s.homing && a.homingIgnoresMoving)) {
    chance -= a.movingPenalty * Math.min(1, ((unit.speed ?? 0) * (dist / s.projectileSpeed)) / a.movingRefSize);
  }
  return THREE.MathUtils.clamp(chance, rules.minHitChance, 1);
}

/**
 * First unit or wreck a missed shot meets on its way from the muzzle to the miss point (the target itself is
 * excluded – it was missed). Units the shot cannot hurt (own units without friendly fire, wrong layer) are passed.
 * @returns {{ point, unit?, wreck?, factor? }|null}  factor = friendly-fire damage factor of the unit
 */
const MISS_DIR = new THREE.Vector3();  // scratch: direction of a missed shot (interceptMiss)
const MISS_EXCLUDE = [null, null];     // scratch: [attacker, target] of a missed shot
const WRECK_RAY = new THREE.Ray();     // scratch: ray of traceWreck
const WRECK_POINT = new THREE.Vector3();
function interceptMiss(world, attacker, s, target, from, miss) {
  const length = from.distanceTo(miss);
  if (length < EPSILON) return null;
  const dir = MISS_DIR.copy(miss).sub(from).divideScalar(length);
  MISS_EXCLUDE[0] = attacker; MISS_EXCLUDE[1] = target;
  const [unit] = traceUnits(world, attacker, s, from, dir, length, MISS_EXCLUDE, 1);
  MISS_EXCLUDE[0] = MISS_EXCLUDE[1] = null; // do not keep the units alive until the next miss
  const wreck = traceWreck(world, from, dir, unit ? unit.t : length);
  if (wreck) return { point: wreck.point, wreck: wreck.wreck };
  return unit ? { point: unit.point, unit: unit.unit, factor: unit.factor } : null;
}

// A shot that ended on a wreck: damage to it (× 1) and the blast around the impact point
function resolveWreckImpact(world, attacker, s, wreck, point) {
  const score = { dealt: 0, kills: 0 };
  damageWreck(world, wreck, s, 1);
  if (s.splashRadius > 0) explode(world, attacker, s, point, [], score);
  awardXp(attacker, score.dealt, score.kills);
}

/**
 * Console test: hit statistics of a weapon (stats object, e.g. one of mech.weapons[i].stats) against a target at
 * several shares of its range – uses the formula (hitChance) and 'shots' real rolls of world.rng.
 * Changes the rng state: only for tests (steelMen.world is not advanced otherwise). Target speed is read from `target`.
 * @returns {{ rangeShare, distance, chance, hitRate }[]}
 */
export function accuracyReport(world, attacker, s, target, shots = ACCURACY.testShots) {
  const out = [];
  const home = { x: attacker.position.x, z: attacker.position.z };
  const saved = { x: target.position.x, z: target.position.z };
  for (const share of ACCURACY.testRangeSteps) {
    const dist = Math.max(s.minRange ?? 0, s.range * share) + (target.radius ?? 0);
    target.position.x = home.x;
    target.position.z = home.z + dist;
    const chance = hitChance(s, attacker, target);
    let hits = 0;
    for (let i = 0; i < shots; i++) if (world.rng.next() < chance) hits++;
    out.push({ rangeShare: share, distance: dist, chance, hitRate: hits / shots });
  }
  target.position.x = saved.x;
  target.position.z = saved.z;
  return out;
}

// Where a missed shot lands: the ground just beside the target (rules.combat.missScatter beyond its edge, plus
// accuracy.missScatterRangeFactor × the distance, so far shots land farther off)
function missPoint(world, attacker, s, target) {
  const a = world.rng.angle();
  const rules = getStats().rules.combat;
  const far = ACCURACY.enabled ? rules.accuracy.missScatterRangeFactor * edgeDistance(attacker, target) : 0;
  const d = (target.radius ?? 0) + world.rng.next() * (rules.missScatter + far);
  const p = groundPoint(world, { x: target.position.x + Math.sin(a) * d, z: target.position.z + Math.cos(a) * d });
  if (target.airborne) p.y = target.position.y + (target.aimHeight ?? 0); // [N7] a miss at an aircraft bursts in the air
  return p;
}

// Melee hit by the weapon's hitType ([AN1-F1] data, not the clip): the target always takes the full blow
function resolveMelee(world, attacker, s, target, hit) {
  const score = { dealt: 0, kills: 0 };
  const landed = hitTarget(world, attacker, s, target, 1, attacker.position, score);
  // [NM2] a thrust with `pierce` (spear) goes on into the enemy behind the target, along the line of the blow
  if (landed && s.pierce) pierce(world, attacker, s, aimPoint(attacker, MELEE_FROM), aimPoint(target), target, score);
  if (hit === 'sweep' || hit === 'sweepWide' || hit === 'sweepNarrow') sweep(world, attacker, s, target, hit, score);
  // Only a blow into the ground spreads as a shock wave; other swings of a splash weapon hit the target only
  if (hit === 'slam' && s.splashRadius > 0) {
    const ground = surfacePoint(target, groundPoint(world, target.position), attacker.position); // where the hammer meets the ground
    explode(world, attacker, s, ground, [target], score);
  }
  awardXp(attacker, score.dealt, score.kills);
}

/** Hit roll (accuracy − evasion) and damage × factor on one unit; returns true when it hit */
function hitTarget(world, attacker, s, unit, factor, source, score) {
  noteAttacker(unit, attacker); // lets idle units fight back (even when the shot misses)
  if (world.rng.next() >= hitChance(s, attacker, unit)) return false;
  applyHit(world, attacker, s, unit, factor, source, 1, score);
  return true;
}

// Damage × factor, weapon effects × effectFactor, score for XP (enemies only)
function applyHit(world, attacker, s, unit, factor, source, effectFactor, score) {
  const r = damageUnit(unit, scaleDamage(s.damage, factor), source, getStats().rules.combat, false, s.armorPierce ?? 0); // [NM2] armorPierce
  if (scnHooks !== null) scnHooks.onDamage(attacker, unit, r.dealt, r.killed); // [K3a]
  if (areEnemies(attacker, unit)) { score.dealt += r.dealt; score.kills += r.killed ? 1 : 0; }
  if (isTargetable(unit)) applyWeaponEffects(world, attacker, s, unit, source, effectFactor);
}

/**
 * Splash around an impact point, measured in 3D to the nearest point of each unit's body (a cylinder),
 * so a blast on a mech's chest barely touches the small units at its feet while a blast on the ground
 * hits them fully. Damage falls from splashDamageFactor at the centre to × splashEdgeFactor at the edge.
 * A blast close to the ground (groundBurstHeight) spreads wider (groundBurstRadiusFactor).
 */
function explode(world, attacker, s, point, exclude, score) {
  const rules = getStats().rules.combat;
  const ground = world.heightAt(point.x, point.z);
  const groundBurst = point.y - ground <= rules.groundBurstHeight;
  const radius = s.splashRadius * (groundBurst ? rules.groundBurstRadiusFactor : 1);
  world.effects.burst(impactVfx(s), groundBurst ? groundPoint(world, point) : point.clone(), {
    size: Math.max(VFX.minImpactSize, radius / VFX.splashReferenceRadius),
  });
  const effectFactor = getStats().rules.effects.splashEffectFactor;
  for (const unit of world.units) {
    if (exclude.includes(unit) || !hitsLayer(s, unit)) continue; // [NQ3] big ground bursts reached flight height
    const ff = sideFactor(world, attacker, unit, s);
    if (ff <= 0) continue;
    const d = distanceToBody(unit, point);
    if (d > radius) continue;
    const falloff = THREE.MathUtils.lerp(1, rules.splashEdgeFactor, d / radius);
    applyHit(world, attacker, s, unit, rules.splashDamageFactor * falloff * ff, point, effectFactor, score);
  }
  // Wrecks lying around (no team, no friendly fire rules): same 3D distance to their real shape
  for (const wreck of world.damageableWrecks) {
    const d = wreck.bounds().distanceToPoint(point);
    if (d > radius) continue;
    damageWreck(world, wreck, s, rules.splashDamageFactor * THREE.MathUtils.lerp(1, rules.splashEdgeFactor, d / radius));
  }
}

/**
 * Death blast of a building (stats.structures[id].explosion, e.g. generatorPower): hurts everything within
 * `radius` of `origin` – own and other buildings (different damage), units of every team (friendly fire setting
 * is ignored on purpose). Damage falls linearly from full at the centre to × `falloff` at the edge, measured to the
 * nearest point of each body. Generators in range are blown up too when `chainsToGenerators` (their own blast
 * is scheduled by Structure.destroy, so chains never recurse). Deterministic: world.units order, no attacker (no XP).
 */
export function structureBlast(world, source, origin, ex) {
  world.effects.burst(GENERATOR_BLAST.layers, groundPoint(world, origin), {
    size: ex.radius * GENERATOR_BLAST.visualSizePerRadius, heightUnit: GENERATOR_BLAST.heightUnit, sound: 'explosionBuilding',
  });
  const type = ex.damageType ?? 'energy';
  const chained = ex.chainsToGenerators ? [] : null;
  for (const unit of world.units) {
    if (unit === source) continue;
    const d = distanceToBody(unit, origin);
    if (d > ex.radius) continue;
    const base = !unit.isStructure ? ex.damageUnits : unit.team === source.team ? ex.damageOwnBuildings : ex.damageOtherBuildings;
    const amount = base * THREE.MathUtils.lerp(1, ex.falloff, d / ex.radius);
    if (amount > 0) dealDamage(null, unit, { [type]: amount }, origin);
    if (chained && unit.isStructure && unit.complete && unit.stats?.explosion?.chainsToGenerators) chained.push(unit);
  }
  if (chained) for (const unit of chained) if (!unit.dead) unit.destroy();
}

/**
 * Damage to a wreck on the ground (arm / legs / torso): weapon damage × factor × rules.wrecks.damageFactor,
 * reduced by the part's armour. At 0 HP the wreck explodes and disappears (World.destroyWreck).
 */
function damageWreck(world, wreck, s, factor) {
  if (!wreck.part.alive) return;
  wreck.part.takeDamage(scaleDamage(s.damage, factor * getStats().rules.wrecks.damageFactor));
  if (!wreck.part.alive) world.destroyWreck(wreck);
}

/**
 * Side swing: every other unit in the arc in front of the attacker within the sweep radius (own hit roll).
 * hit 'sweepNarrow' ([AN1-ML] fist hook, weak arc): narrowArc, and instead of the sweep radius the unit's centre must
 * lie within narrowReach of the target's centre – a small vehicle beside a small vehicle is hit, a second mech never;
 * wrecks are not hit.
 */
function sweep(world, attacker, s, target, hit, score) {
  const sw = getStats().rules.combat.sweep;
  const narrow = hit === 'sweepNarrow';
  const arc = (hit === 'sweepWide' ? s.sweepWideArc ?? sw.wideArc : narrow ? sw.narrowArc : s.sweepArc ?? sw.arc) * DEG;
  const radius = s.sweepRadius ?? s.range * sw.radiusFactor;
  const factor = s.sweepDamageFactor ?? sw.damageFactor;
  const effectFactor = getStats().rules.effects.splashEffectFactor;
  for (const unit of world.units) {
    if (unit === target || !hitsLayer(s, unit)) continue; // [NQ3] a swing does not reach an aircraft above
    if (narrow && Math.hypot(unit.position.x - target.position.x, unit.position.z - target.position.z) > sw.narrowReach) continue;
    const ff = sideFactor(world, attacker, unit, s);
    // sweepNarrow: the reach is narrowReach from the target (in range already), not the attacker's range – a car beside
    // a car in front may lie just past the fist range
    if (ff <= 0 || (!narrow && edgeDistance(attacker, unit) > radius) || Math.abs(angleTo(attacker, unit.position)) > arc / 2) continue;
    if (areEnemies(attacker, unit)) noteAttacker(unit, attacker);
    if (world.rng.next() < hitChance(s, attacker, unit)) applyHit(world, attacker, s, unit, factor * ff, attacker.position, effectFactor, score);
  }
  if (narrow) return;
  // Wrecks in the arc get hit for sure (pure geometry: nearest point of the wreck within radius and arc)
  const near = SWEEP_NEAR;
  for (const wreck of world.damageableWrecks) {
    wreck.bounds().clampPoint(attacker.position, near);
    // from the attacker's edge, like units (edgeDistance): a big mech's reach starts at its body, not its centre
    const d = Math.hypot(near.x - attacker.position.x, near.z - attacker.position.z) - (attacker.radius ?? 0);
    if (d > radius || Math.abs(angleTo(attacker, near)) > arc / 2) continue;
    damageWreck(world, wreck, s, factor);
  }
}

/**
 * Spread weapon (weapon.spread = full cone angle in degrees): one pellet flies from the muzzle in a random
 * direction inside the cone and hits the first unit in its way that it can hurt – a miss may hit another
 * unit behind or beside the target. No hit roll: the cone decides.
 */
function firePellet(world, attacker, s, from, aim, color) {
  const rules = getStats().rules.combat;
  const dir = deviate(world.rng, aim.clone().sub(from).normalize(), (s.spread * DEG) / 2);
  const length = s.range * rules.pelletRangeFactor;
  let [hit] = traceUnits(world, attacker, s, from, dir, length, [attacker], 1);
  // A wreck lying in the way catches the pellet if it is nearer than the first unit
  const wreckHit = traceWreck(world, from, dir, hit ? hit.t : length);
  if (wreckHit) hit = null;
  let end;
  if (hit) end = hit.point;
  else if (wreckHit) end = wreckHit.point;
  else {
    end = from.clone().addScaledVector(dir, length);
    const t = groundHit(world, from, dir, length);
    if (t !== null) end = from.clone().addScaledVector(dir, t);
  }
  world.effects.tracer(from, end, color, impactSoundEvent(s, !hit && !wreckHit), s.id); // [Z4] [FX1]
  if (wreckHit) { damageWreck(world, wreckHit.wreck, s, 1); return; }
  if (!hit) return;
  // [AB1-W1] a pellet (bullet) that hits a photon deflector may bounce back at the shooter like a projectile
  if (deflectShot(world, attacker, s, hit.unit, hit.point, from, color)) return;
  const score = { dealt: 0, kills: 0 };
  if (areEnemies(attacker, hit.unit)) noteAttacker(hit.unit, attacker);
  applyHit(world, attacker, s, hit.unit, hit.factor, from, 1, score);
  awardXp(attacker, score.dealt, score.kills);
}

/**
 * [A16] Flame cone (weapon `cone: { angle }`, full angle in degrees): one tick of the burst hits every unit the weapon
 * can hurt (sideFactor: enemies; own units only with friendly fire) whose body is within the weapon's range of the
 * attacker's edge and whose centre lies inside the cone around the attacker's facing, with a clear line (tall map
 * obstacles shield). No hit roll – the cone decides (like pellets). Weapon effects (burn) on every unit hit; wrecks in
 * the cone are hit too. Deterministic: world.units order, no rng.
 */
function fireCone(world, attacker, s, from) {
  const half = ((s.cone.angle ?? A16.cone.defaultAngle) * DEG) / 2;
  const range = s.range;
  const score = { dealt: 0, kills: 0 };
  for (const unit of world.units) {
    if (!isTargetable(unit) || !hitsLayer(s, unit)) continue;
    const ff = sideFactor(world, attacker, unit, s);
    if (ff <= 0 || edgeDistance(attacker, unit) > range || Math.abs(angleTo(attacker, unit.position)) > half) continue;
    if (!clearShot(world, attacker, unit)) continue;
    if (areEnemies(attacker, unit)) noteAttacker(unit, attacker);
    applyHit(world, attacker, s, unit, ff, from, 1, score);
  }
  const near = SWEEP_NEAR;
  for (const wreck of world.damageableWrecks) {
    wreck.bounds().clampPoint(attacker.position, near);
    const d = Math.hypot(near.x - attacker.position.x, near.z - attacker.position.z) - (attacker.radius ?? 0);
    if (d > range || Math.abs(angleTo(attacker, near)) > half) continue;
    damageWreck(world, wreck, s, 1);
  }
  world.effects.flameCone?.(from, attacker.rotation.y, range + (attacker.radius ?? 0), half, s.id); // visual only
  awardXp(attacker, score.dealt, score.kills);
}

/**
 * [A16] Can this shot be sent back by a photon deflector? Direct-fire shots only: not melee, not artillery (lobbed
 * shells / area bombardment), not cone weapons. [AB1-W1] Beams (isBeam) need a deflector with `beams` – ModularMech
 * .deflectChance(beam) counts only those; bullets (physical instant hits, pellets) deflect like projectiles.
 */
function deflectable(s) {
  return s.class !== 'melee' && s.class !== 'artillery' && !s.cone;
}

/**
 * [AB1-W1] A beam = an instant hit (projectileSpeed 0) of a mostly-energy weapon (lasers, lightning). A16 counted every
 * instant hit as a beam, so the bullets of physical guns (gattling pellets, rail gun) were never deflected – the main
 * reason the deflector seemed to do nothing in play.
 */
function isBeam(s) {
  return !(s.projectileSpeed > 0) && (s.damage?.energy ?? 0) > (s.damage?.physical ?? 0);
}

/**
 * Combined deflect chance of a unit against weapon stats `s`: the unit's own deflectChance(beam) (ModularMech – live
 * parts with a 'deflect' ability), 0 for units without it or shots that cannot be deflected.
 */
export function deflectChanceAgainst(unit, s) {
  if (typeof unit?.deflectChance !== 'function' || !deflectable(s)) return 0;
  const chance = unit.deflectChance(isBeam(s));
  return chance > 0 ? chance : 0;
}

/**
 * [A16] Rolls the deflector of the unit that is hit (world.rng – only when it has a chance, so other shots never use the
 * generator). On success the shot does no damage and goes back to the shooter as the deflecting unit's shot: a
 * projectile flies back (homing on the shooter), an instant beam returns at once; it always hits the shooter if it is
 * still there (× rules.combat.deflect.reflectDamageFactor, splash / effects / pierce of the weapon apply, XP to the
 * deflecting crew) and is never deflected again (no ping-pong). A short flash where it bounced (visual).
 * @returns {boolean} true when the shot was deflected
 */
function deflectShot(world, attacker, s, unit, point, from, color) {
  const chance = deflectChanceAgainst(unit, s);
  if (chance <= 0 || world.rng.next() >= chance) return false;
  const factor = getStats().rules.combat.deflect?.reflectDamageFactor ?? 1;
  const at = surfacePoint(unit, point, from);
  world.effects.burst(VFX.energyImpact, at, { size: ABILITIES.deflectFlashSize, sound: 'impact' }); // visual only
  // friendly fire settings apply to the way back too (the deflecting unit is the shooter now)
  const back = (p) => {
    const k = sideFactor(world, unit, attacker, s);
    if (k > 0) resolveShot(world, unit, s, attacker, p, at, isTargetable(attacker), factor * k);
  };
  if (s.projectileSpeed > 0) {
    const last = aimPoint(attacker, new THREE.Vector3()); // allocation only on a deflected shot
    const homing = () => (isTargetable(attacker) ? aimPoint(attacker, last) : last);
    world.effects.projectile(at, homing, s.projectileSpeed, color, back, projectileLook(s));
  } else {
    const end = aimPoint(attacker, new THREE.Vector3());
    world.effects.tracer(at, end, s.projectileColor || color, impactSoundEvent(s, false), s.id); // [Z4] [FX1]
    back(end);
  }
  return true;
}

/** Piercing shot: continues behind the target along the line of fire into up to pierce.count more units */
function pierce(world, attacker, s, from, point, target, score) {
  const p = s.pierce;
  const dir = point.clone().sub(from).normalize();
  const hits = traceUnits(world, attacker, s, point, dir, p.length, [attacker, target], p.count);
  for (const h of hits) applyHit(world, attacker, s, h.unit, p.damageFactor * h.factor, point, 1, score);
  const color = (s.damage.energy ?? 0) > (s.damage.physical ?? 0) ? COLOR_ENERGY : COLOR_PHYSICAL;
  world.effects.tracer(point, hits.at(-1)?.point ?? point.clone().addScaledVector(dir, p.length), s.projectileColor || color, impactSoundEvent(s, !hits.length), s.id); // [Z4] [FX1]
}

/**
 * Units a ray passes through (bodies = vertical cylinders), nearest first, up to `max`.
 * Units the shot cannot hurt (own units without friendly fire) are passed through.
 * @returns {{ unit, point: THREE.Vector3, factor: number }[]}  factor = friendly-fire damage factor
 */
function traceUnits(world, attacker, s, from, dir, length, exclude, max) {
  const found = TRACE_FOUND; // scratch, entries pooled; only the (small) result escapes
  found.length = 0;
  for (const unit of world.units) {
    if (exclude.includes(unit) || !hitsLayer(s, unit)) continue; // [NQ3] pellets / pierce only hit their layers
    const factor = sideFactor(world, attacker, unit, s);
    if (factor <= 0) continue;
    const t = rayHitsBody(unit, from, dir, length);
    if (t === null) continue;
    const e = TRACE_POOL[found.length] ??= { unit: null, t: 0, factor: 0 };
    e.unit = unit; e.t = t; e.factor = factor;
    found.push(e);
  }
  found.sort(byT);
  const n = Math.min(max, found.length);
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = found[i];
    out[i] = { unit: f.unit, t: f.t, factor: f.factor, point: from.clone().addScaledVector(dir, f.t) };
    f.unit = null; // do not keep units alive in the pool
  }
  for (let i = n; i < found.length; i++) found[i].unit = null;
  return out;
}
const byT = (a, b) => a.t - b.t;

/** Nearest wreck a ray enters within `length` (wreck shape = its bounding box), or null */
function traceWreck(world, from, dir, length) {
  const ray = WRECK_RAY.set(from, dir);
  const p = WRECK_POINT;
  let best = null;
  for (const wreck of world.damageableWrecks) {
    if (!ray.intersectBox(wreck.bounds(), p)) continue;
    const t = p.distanceTo(from);
    if (t <= length && (!best || t < best.t)) best = { wreck, t, point: p.clone() };
  }
  return best;
}

/**
 * Damage factor of a shot against a unit: 1 for enemies; own units (never the attacker itself) only with
 * friendly fire on (world.settings.friendlyFire): artilleryOnly limits it to class 'artillery' weapons,
 * reduced scales it by rules.friendlyFire.reducedFactor.
 */
export function sideFactor(world, attacker, unit, s) {
  if (unit === attacker) return 0;
  if (areEnemies(attacker, unit)) return 1;
  if (scnHooks !== null && scnHooks.collateral(attacker, unit)) return 1; // [K3a] neutrals take blasts / stray shots
  const ff = world.settings?.friendlyFire;
  if (!ff?.enabled) return 0;
  if (ff.artilleryOnly && s.class !== 'artillery') return 0;
  return ff.reduced ? getStats().rules.friendlyFire.reducedFactor : 1;
}

// Impact point moved from the target's centre (aim point) to the edge of its body on the shooter's side
function surfacePoint(target, point, from) {
  const dx = from.x - point.x;
  const dz = from.z - point.z;
  const len = Math.hypot(dx, dz);
  if (len < EPSILON) return point.clone();
  const r = Math.min(target.radius ?? 0, len);
  return new THREE.Vector3(point.x + (dx / len) * r, point.y, point.z + (dz / len) * r);
}

// Height of a unit's body for 3D hit tests (set by ModularMech / Crew on load)
const bodyHeight = (unit) => unit.bodyHeight ?? (unit.aimHeight ?? 1) * 2;

/** 3D distance from a point to a unit's body (vertical cylinder of radius × bodyHeight); 0 inside */
function distanceToBody(unit, p) {
  const base = unit.position.y;
  const top = base + bodyHeight(unit);
  const dxz = Math.max(0, Math.hypot(p.x - unit.position.x, p.z - unit.position.z) - (unit.radius ?? 0));
  const dy = p.y < base ? base - p.y : p.y > top ? p.y - top : 0;
  return Math.hypot(dxz, dy);
}

/** Distance along a ray (unit direction) at which it enters a unit's body, or null */
function rayHitsBody(unit, o, d, length) {
  const r = unit.radius ?? 0;
  const fx = o.x - unit.position.x;
  const fz = o.z - unit.position.z;
  const a = d.x * d.x + d.z * d.z;
  const c = fx * fx + fz * fz - r * r;
  let t0;
  let t1;
  if (a < EPSILON) { // vertical ray
    if (c > 0) return null;
    t0 = 0; t1 = length;
  } else {
    const b = 2 * (fx * d.x + fz * d.z);
    const disc = b * b - 4 * a * c;
    if (disc < 0) return null;
    const sq = Math.sqrt(disc);
    t0 = Math.max(0, (-b - sq) / (2 * a));
    t1 = Math.min(length, (-b + sq) / (2 * a));
    if (t0 > t1) return null;
  }
  // Inside the circle for t0..t1 – does the height overlap the body there?
  const base = unit.position.y;
  const top = base + bodyHeight(unit);
  const y0 = o.y + d.y * t0;
  if (y0 >= base && y0 <= top) return t0;
  if (Math.abs(d.y) < EPSILON) return null;
  const t = t0 + ((y0 > top ? top : base) - y0) / d.y;
  return t >= t0 && t <= t1 ? t : null;
}

// Distance along a ray at which it reaches the terrain (checked in steps), or null within `length`
function groundHit(world, o, d, length) {
  if (d.y >= 0) return null;
  const step = getStats().rules.combat.pelletGroundStep;
  for (let t = step; t <= length; t += step) {
    const x = o.x + d.x * t;
    const z = o.z + d.z * t;
    if (o.y + d.y * t <= world.heightAt(x, z)) return t;
  }
  return null;
}

/** Random direction inside a cone of half-angle `half` (rad) around `dir` (uniform over the cone's disc) */
function deviate(rng, dir, half) {
  const side = Math.abs(dir.y) < NEARLY_VERTICAL ? UP : RIGHT; // any axis not parallel to dir
  const u = new THREE.Vector3().crossVectors(dir, side).normalize();
  const v = new THREE.Vector3().crossVectors(dir, u);
  const r = Math.tan(half) * Math.sqrt(rng.next());
  const a = rng.angle();
  return dir.clone().addScaledVector(u, Math.cos(a) * r).addScaledVector(v, Math.sin(a) * r).normalize();
}

function scaleDamage(damage, k) {
  const out = {};
  for (const t in damage) out[t] = damage[t] * k;
  return out;
}

/**
 * Damage outside a weapon shot (burning, later abilities): hits a random part / the squad, gives XP.
 * @param {boolean} [wholeBody]  [SW1] the blast hits the whole mech: no random part (no rng draw), the torso takes it and
 *   spills the rest over all parts (damageMechPart), so an arm cannot swallow it. No effect on units without parts.
 * `damage` is read at once and never kept (callers may recycle the object).
 * @returns {{ dealt: number, killed: boolean }}
 */
export function dealDamage(attacker, unit, damage, source, wholeBody = false) {
  if (!isTargetable(unit)) return { dealt: 0, killed: false };
  const r = damageUnit(unit, damage, source, getStats().rules.combat, wholeBody);
  if (scnHooks !== null && attacker) scnHooks.onDamage(attacker, unit, r.dealt, r.killed); // [K3a]
  if (attacker && areEnemies(attacker, unit)) awardXp(attacker, r.dealt, r.killed ? 1 : 0);
  return r;
}

function awardXp(attacker, dealt, kills) {
  const xp = getStats().experience;
  // A mech's crew gets the XP; units without a crew slot (armed vehicles) keep it themselves
  const learner = attacker?.crew !== undefined ? attacker.crew : attacker;
  learner?.addXp?.(dealt * xp.xpPerDamage + kills * xp.xpPerKill);
  if (dealt > 0) learner?.markCombat?.(); // [P2711-W1] a crew that deals damage is in combat (no healing)
}

// Energy / stun weapons get the blue EMP blast, the rest a fireball
function impactVfx(s) {
  const stuns = s.effects?.some((e) => e.type === 'stun');
  return stuns || (s.damage.energy ?? 0) > (s.damage.physical ?? 0) ? VFX.energyImpact : VFX.splashImpact;
}

const groundPoint = (world, p) => new THREE.Vector3(p.x, world.heightAt(p.x, p.z), p.z);

/**
 * Applies damage to a mech (random hit location; [SW1] wholeBody = the torso) or a crew squad.
 * [NM2] pierce = the weapon's armorPierce (0..1), and the target's armorShred debt (StatusEffects) lower the armour of
 * this hit (Stats.setArmorHit around the unit's own takeDamage / part hit, restored afterwards); both 0 = as before.
 */
function damageUnit(unit, damage, source, rules, wholeBody = false, pierce = 0) {
  const shred = armorShredOf(unit);
  const prevPierce = armorHitPierceNow();
  const prevShred = armorHitShredNow();
  // fast path only when no outer hit set modifiers either (a nested hit never inherits the outer pierce / shred)
  if (!(pierce > 0) && !(shred > 0) && prevPierce === 0 && prevShred === 0) return damageUnitInner(unit, damage, source, rules, wholeBody);
  setArmorHit(pierce, shred);
  try {
    return damageUnitInner(unit, damage, source, rules, wholeBody);
  } finally {
    setArmorHit(prevPierce, prevShred);
  }
}

function damageUnitInner(unit, damage, source, rules, wholeBody) {
  const wasAlive = !unit.destroyed;
  // [AB1-W1] personal / area shields take the absorbed types first (never for buildings); fully absorbed = no part
  // picked (no rng draw), nothing dealt
  if (!unit.isStructure && unit.world) {
    damage = absorbShields(unit, damage, source);
    if (damage === null) return { dealt: 0, killed: false };
  }
  if (!unit.isMech) {
    const dealt = unit.takeDamage(damage, source);
    return { dealt, killed: wasAlive && unit.destroyed };
  }
  const part = wholeBody ? unit.parts.torso : pickHitPart(unit, rules.hitLocationWeights);
  if (!part) return { dealt: 0, killed: false };
  const dealt = damageMechPart(unit, part, damage, source, rules);
  return { dealt, killed: wasAlive && unit.destroyed };
}

// ---------- [NM2] new weapon mechanics (docs/roadmap/new-parts-stats.md M4–M8) ----------

const MELEE_FROM = new THREE.Vector3(); // scratch: start of a piercing melee thrust (pierce only takes its direction)
const MULTI_POOL = [];                  // pooled { unit, d } candidates of multiTargets
const MULTI_FOUND = [];
const byDistanceThenEid = (a, b) => a.d - b.d || (a.unit.eid ?? 0) - (b.unit.eid ?? 0);

/**
 * [NM2] M4 Self-centred blast (weapon selfCentered, class 'area' – stomp legs): every enemy whose edge is within
 * splashRadius of the attacker's edge takes damage × lerp(1, splashEdgeFactor, distance / radius) and the weapon's
 * effects (knockback away from the attacker). Allies are never hurt (friendly fire or not). Deterministic:
 * world.allUnits order, no rng. unit.blastTick = tick of the last blast (visual event).
 */
function selfBlast(world, attacker, s) {
  const rules = getStats().rules.combat;
  const radius = s.splashRadius ?? 0;
  attacker.blastTick = world.tick;
  world.effects.burst(impactVfx(s), groundPoint(world, attacker.position), {
    size: Math.max(VFX.minImpactSize, (radius + (attacker.radius ?? 0)) / VFX.splashReferenceRadius),
    wave: { radius: radius + (attacker.radius ?? 0), part: attacker.parts?.legs ?? null }, // [NM3-W1] drawing only: shock wave instead of an explosion
  });
  if (!(radius > 0)) return;
  const score = { dealt: 0, kills: 0 };
  const all = world.allUnits;
  for (let i = 0; i < all.length; i++) {
    const unit = all[i];
    if (unit === attacker || !isTargetable(unit) || !areEnemies(attacker, unit) || !hitsLayer(s, unit)) continue;
    const d = edgeDistance(attacker, unit);
    if (d > radius) continue;
    noteAttacker(unit, attacker);
    applyHit(world, attacker, s, unit, THREE.MathUtils.lerp(1, rules.splashEdgeFactor, d / radius), attacker.position, 1, score);
  }
  awardXp(attacker, score.dealt, score.kills);
}

/**
 * [NM2] M6 Targets of one multiTarget attack: the main target first, then the nearest other enemies the weapon may fire
 * at (range and layer, seen, not hidden, clear line), edge distance then eid; at most multiTarget.count. One small array
 * per attack (not per tick).
 */
function multiTargets(world, attacker, s, primary) {
  const count = Math.max(1, s.multiTarget.count ?? 1);
  const out = [primary];
  if (count <= 1) return out;
  const found = MULTI_FOUND;
  found.length = 0;
  const all = world.allUnits;
  for (let i = 0; i < all.length; i++) {
    const u = all[i];
    if (u === primary || !isTargetable(u) || !areEnemies(attacker, u) || !inWeaponRange(attacker, s, u)) continue;
    if (world.stealth?.hiddenFrom(attacker.team, u) || !world.canSee(attacker, u) || !weaponLineClear(attacker, s, u)) continue;
    const e = MULTI_POOL[found.length] ??= { unit: null, d: 0 };
    e.unit = u; e.d = edgeDistance(attacker, u);
    found.push(e);
  }
  found.sort(byDistanceThenEid);
  for (let i = 0; i < found.length; i++) {
    if (out.length < count) out.push(found[i].unit);
    found[i].unit = null; // do not keep units alive in the pool
  }
  found.length = 0;
  return out;
}

/**
 * [NM2] M7 Damage ramp (weapon ramp { perHit, max, resetAfter }): another attack on the same target within resetAfter s
 * of the last one raises the weapon's multiplier by perHit (up to max); a new target or a longer pause starts at 1.
 * State on the runtime weapon: rampMul (read by the visual), rampTarget, rampTick.
 */
function stepRamp(world, weapon, target, r) {
  // [NM2 QA] the target is kept as its eid (no reference to a dead unit)
  const same = weapon.rampTarget === (target.eid ?? -1) && world.tick - (weapon.rampTick ?? -Infinity) <= (r.resetAfter ?? 0) * SIM.tickRate;
  weapon.rampMul = same ? Math.min(r.max ?? 1, (weapon.rampMul ?? 1) + (r.perHit ?? 0)) : 1;
  weapon.rampTarget = target.eid ?? -1;
  weapon.rampTick = world.tick;
  return weapon.rampMul;
}

/**
 * [NM2] Damage ramp multiplier of a runtime weapon NOW (visual / panels / console): 1 once the pause since its last
 * attack exceeds ramp.resetAfter – the next attack would start from 1 again. Read only.
 */
export function rampNow(world, weapon) {
  const r = weapon?.stats?.ramp;
  if (!r || weapon.rampMul === undefined) return 1;
  return world.tick - (weapon.rampTick ?? -Infinity) <= (r.resetAfter ?? 0) * SIM.tickRate ? weapon.rampMul : 1;
}

// ---------- [NM2] M5 pass-through orb (weapon passThrough + pierce, slow projectileSpeed) ----------

const ORB_POOL = [];
const ORB_FOUND = [];
const ORB_ENTRIES = [];
const ORB_AT = new THREE.Vector3(); // scratch: where the orb meets a unit (hit source, read at once)
const byOrbT = (a, b) => a.t - b.t || (a.unit.eid ?? 0) - (b.unit.eid ?? 0);

/**
 * [NM2] Distance along an orb's path (x0,z0) + (dx,dz)·t, 0 ≤ t ≤ maxLen, where it enters a building's footprint box
 * widened by r; -1 = misses it or starts inside it (like ShotLine: a segment starting in a box is not stopped by it).
 * Structures without a footprint: their circle. No allocation.
 */
function orbBuildingT(u, x0, z0, dx, dz, maxLen, r) {
  const px = x0 - u.position.x;
  const pz = z0 - u.position.z;
  const box = footprintBox(u);
  if (!box) {
    const rr = (u.radius ?? 0) + r;
    const c = px * px + pz * pz - rr * rr;
    if (c <= 0) return -1;
    const b = px * dx + pz * dz;
    const disc = b * b - c;
    if (disc < 0) return -1;
    const t = -b - Math.sqrt(disc);
    return t >= 0 && t <= maxLen ? t : -1;
  }
  const pa = px * box.dirX + pz * box.dirZ, pb = -px * box.dirZ + pz * box.dirX;
  const da = dx * box.dirX + dz * box.dirZ, db = -dx * box.dirZ + dz * box.dirX;
  const ha = box.halfA + r, hb = box.halfB + r;
  if (Math.abs(pa) <= ha && Math.abs(pb) <= hb) return -1;
  let tMin = 0, tMax = maxLen;
  if (Math.abs(da) < EPSILON) { if (Math.abs(pa) > ha) return -1; } else {
    let t1 = (-ha - pa) / da, t2 = (ha - pa) / da;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
    tMin = Math.max(tMin, t1); tMax = Math.min(tMax, t2);
  }
  if (Math.abs(db) < EPSILON) { if (Math.abs(pb) > hb) return -1; } else {
    let t1 = (-hb - pb) / db, t2 = (hb - pb) / db;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
    tMin = Math.max(tMin, t1); tMax = Math.min(tMax, t2);
  }
  return tMin <= tMax ? tMin : -1;
}

/** Can the orb meet this structure as a building (walls / gates / posts are ShotLine's business)? */
const orbBuilding = (u) => u.isStructure && !isWallPiece(u) && !u.destroyed && !u.removed;

/**
 * Launches an orb that flies in a straight line (no homing) from the muzzle over the aim point and pierce.length beyond
 * it, at the aim point's height above the terrain. Every unit it may hurt (sideFactor) whose body it passes is hit once:
 * the first full, the next ones × pierce.damageFactor (at most 1 + pierce.count units). Whoever steps aside takes nothing.
 * [NM2 C7] Like all direct fire it stops at a wall piece / tall map obstacle (ShotLine, checked every step) and at the
 * first building it meets; a wall piece or building it may hurt takes the hit (with the same factor as the next unit).
 * Simulation: world.orbs, stepped by updateOrbs every tick; the drawn projectile flies the same line (visual only) and
 * ends where the line is blocked at launch.
 */
function launchOrb(world, attacker, s, from, aim, color, k) {
  const dx = aim.x - from.x;
  const dz = aim.z - from.z;
  const len = Math.hypot(dx, dz);
  if (len < EPSILON) return;
  const total = len + (s.pierce?.length ?? NM2.orb.defaultLength);
  // drawn length: up to the first wall / map obstacle / building on the line now (the simulation re-checks each step)
  const ux = dx / len, uz = dz / len;
  const r0 = (s.projectileSize ?? 0) * NM2.orb.hitRadiusFactor;
  let drawn = total;
  if (!attacker.airborne) {
    const bt = directBlockT(world, attacker, null, from.x, from.z, from.x + ux * total, from.z + uz * total);
    if (bt >= 0) drawn = total * bt;
  }
  const structures = world.structures ?? NO_WEAPONS;
  for (let i = 0; i < structures.length; i++) {
    const u = structures[i];
    if (!orbBuilding(u)) continue;
    const t = orbBuildingT(u, from.x, from.z, ux, uz, drawn, r0);
    if (t >= 0) drawn = t;
  }
  const o = ORB_POOL.pop() ?? { hits: [] };
  o.attacker = attacker; o.s = s; o.k = k;
  o.x = from.x; o.z = from.z;
  o.dx = ux; o.dz = uz;
  o.left = total;
  o.height = aim.y - world.heightAt(aim.x, aim.z); // height above the terrain the orb keeps
  o.radius = r0;
  o.hits.length = 0;
  (world.orbs ??= []).push(o);
  const endX = from.x + ux * drawn;
  const endZ = from.z + uz * drawn;
  const end = new THREE.Vector3(endX, world.heightAt(endX, endZ) + o.height, endZ); // one per orb (drawing)
  world.effects.projectile(from, () => end, s.projectileSpeed, color, NO_OP, projectileLook(s, impactSoundEvent(s, true)));
}

/** [NM2] Moves every pass-through orb one tick and resolves what it passes (World.update). No allocation. */
export function updateOrbs(world, dt) {
  const list = world.orbs;
  if (!list?.length) return;
  const len = list.length;
  let n = 0;
  for (let i = 0; i < len; i++) {
    const o = list[i];
    if (stepOrb(world, o, dt)) { list[n++] = o; continue; }
    o.attacker = null; o.s = null; o.hits.length = 0;
    ORB_POOL.push(o);
  }
  for (let i = len; i < list.length; i++) list[n++] = list[i]; // launched during the step (a death blast…)
  list.length = n;
}

/** One tick of an orb; false when it is gone (flew its length or reached its last unit) */
function stepOrb(world, o, dt) {
  const s = o.s;
  let step = Math.min(s.projectileSpeed * dt, o.left);
  const x0 = o.x;
  const z0 = o.z;
  // [NM2 C7] a wall piece / tall map obstacle on this step ends the flight there (gates opened / walls built count now)
  let blocked = false;
  let wall = null;
  if (!o.attacker.airborne && step > EPSILON) {
    const bt = directBlockT(world, o.attacker, null, x0, z0, x0 + o.dx * step, z0 + o.dz * step);
    if (bt >= 0) { step *= bt; blocked = true; wall = lastShotBlocker(); }
  }
  const found = ORB_FOUND;
  found.length = 0;
  const all = world.allUnits;
  for (let i = 0; i < all.length; i++) {
    const u = all[i];
    if (u.isStructure) { // [NM2 C7] the first building met stops the orb (hit only when it may hurt it)
      if (!orbBuilding(u) || !isTargetable(u) || !hitsLayer(s, u)) continue;
      const t = orbBuildingT(u, x0, z0, o.dx, o.dz, step, o.radius);
      if (t < 0) continue;
      const y = world.heightAt(x0 + o.dx * t, z0 + o.dz * t) + o.height;
      if (y > u.position.y + bodyHeight(u) + o.radius) continue; // flies over a low building
      const e = ORB_ENTRIES[found.length] ??= { unit: null, t: 0, ff: 0, stop: false };
      e.unit = u; e.t = t; e.ff = sideFactor(world, o.attacker, u, s); e.stop = true;
      found.push(e);
      continue;
    }
    if (!isTargetable(u) || !hitsLayer(s, u) || o.hits.includes(u)) continue;
    const ff = sideFactor(world, o.attacker, u, s);
    if (ff <= 0) continue;
    // 2D: closest point of the step's segment to the unit's centre
    const px = u.position.x - x0;
    const pz = u.position.z - z0;
    const t = THREE.MathUtils.clamp(px * o.dx + pz * o.dz, 0, step);
    const ex = px - o.dx * t;
    const ez = pz - o.dz * t;
    const r = (u.radius ?? 0) + o.radius;
    if (ex * ex + ez * ez > r * r) continue;
    const y = world.heightAt(x0 + o.dx * t, z0 + o.dz * t) + o.height; // the orb's height there vs the body
    if (y < u.position.y - o.radius || y > u.position.y + bodyHeight(u) + o.radius) continue;
    const e = ORB_ENTRIES[found.length] ??= { unit: null, t: 0, ff: 0, stop: false };
    e.unit = u; e.t = t; e.ff = ff; e.stop = false;
    found.push(e);
  }
  if (found.length > 1) found.sort(byOrbT);
  const maxHits = 1 + (s.pierce?.count ?? 0);
  const factor = s.pierce?.damageFactor ?? 1;
  let score = null;
  let atBuilding = false;
  for (let i = 0; i < found.length; i++) {
    const e = found[i];
    if (!atBuilding && o.hits.length < maxHits && isTargetable(e.unit)) {
      if (e.stop) { atBuilding = true; blocked = true; wall = null; step = e.t; } // a building: hit it (when allowed), the flight ends
      if (e.ff > 0) {
        score ??= { dealt: 0, kills: 0 };
        const at = ORB_AT.set(x0 + o.dx * e.t, 0, z0 + o.dz * e.t);
        if (areEnemies(o.attacker, e.unit)) noteAttacker(e.unit, o.attacker);
        applyHit(world, o.attacker, s, e.unit, (o.hits.length === 0 ? 1 : factor) * o.k * e.ff, at, 1, score);
        o.hits.push(e.unit);
      }
    }
    e.unit = null;
  }
  found.length = 0;
  // the wall piece that stopped it takes the hit like a blocked direct shot (its armour, sideFactor; ShotLine C7)
  if (wall && o.hits.length < maxHits && isTargetable(wall)) {
    const ff = sideFactor(world, o.attacker, wall, s);
    if (ff > 0) {
      score ??= { dealt: 0, kills: 0 };
      const at = ORB_AT.set(x0 + o.dx * step, 0, z0 + o.dz * step);
      applyHit(world, o.attacker, s, wall, (o.hits.length === 0 ? 1 : factor) * o.k * ff, at, 1, score);
      o.hits.push(wall);
    }
  }
  if (score) awardXp(o.attacker, score.dealt, score.kills);
  o.x += o.dx * step;
  o.z += o.dz * step;
  o.left -= step;
  return !blocked && o.left > EPSILON && o.hits.length < maxHits;
}

/**
 * Damage to one part of a mech by the part-damage rules (data/README.md, "Part damage"):
 *  - an arm hit damages only that arm; at 0 HP the arm stays mounted but broken (no weapons). [R1] Every further
 *    hit on a broken arm tears it off with chance rules.combat.brokenArmDetachChance (team rule – research may
 *    lower it) and its damage is redirected into the torso (as a torso hit);
 *  - [R1] a hit that removes HP interrupts the crew's field repair (ModularMech.stopRepair);
 *  - a torso / legs hit never takes that part below damageSyncThreshold × max HP while some arm is above
 *    it: the rest spills into those arms (also down to the threshold at most);
 *  - whatever is left after that is spread over all mounted parts (torso, legs, remaining arms) so that
 *    they all lose the same share of their max HP – they go down together.
 * Armour of the hit part reduces the damage once; spilled damage is plain HP.
 * @returns {number} HP removed in total (for XP)
 */
export function damageMechPart(mech, part, damage, source, rules = getStats().rules.combat) {
  const dealt = hitMechPart(mech, part, damage, source, rules);
  // [R1] a hit that lands interrupts the crew's field repair (a vehicle repair goes on – the vehicle owns it)
  if (dealt > 0 && mech.repairing && !mech.repairExternal && !mech.destroyed) mech.stopRepair();
  return dealt;
}

function hitMechPart(mech, part, damage, source, rules) {
  if (!part.alive) {
    if (!part.isArm || part.mech !== mech || mech.destroyed) return 0;
    // [R1] Broken arm still hanging on the mech: the hit may tear it off (seeded – simulation state) and its damage
    // goes on into the torso (torso armour) – a broken arm is no shield
    if (mech.world && mech.world.rng.next() < teamRule(mech.team, 'combat.brokenArmDetachChance')) mech.detachArm(part.slot);
    const torso = mech.parts.torso;
    return torso?.alive ? hitMechPart(mech, torso, damage, source, rules) : 0;
  }
  // armour → race damageTaken (inside applyArmor, FP1) × [AB1-W1] the mech's guard factors (Shield / ShieldEnergy arms)
  const amount = guardedTotal(applyArmor(damage, part.stats.armor), mech.guardTaken);
  const loss = new Map(); // part -> HP to remove
  if (part.isArm) {
    loss.set(part, Math.min(amount, part.hp));
  } else {
    const t = rules.damageSyncThreshold;
    let rest = drainEvenly([part], amount, t, loss);
    const healthyArms = ARM_SLOTS.map((s) => mech.parts[s]).filter((a) => a?.alive && a.hp > a.maxHp * t);
    rest = drainEvenly(healthyArms, rest, t, loss);
    // The other body part (legs for a torso hit…) comes down to the threshold too, so all parts meet there
    const otherBody = ['torso', 'legs'].map((k) => mech.parts[k]).filter((p) => p?.alive && p !== part);
    rest = drainEvenly(otherBody, rest, t, loss);
    drainEvenly(Object.values(mech.parts).filter((p) => p.alive), rest, 0, loss);
  }
  // Arms first: a torso / legs breaking destroys the mech, which drops the arms as wrecks with their HP
  const order = [...loss.keys()].sort((a, b) => (b.isArm ? 1 : 0) - (a.isArm ? 1 : 0));
  let dealt = 0;
  for (const p of order) if (p.mech === mech) dealt += p.loseHp(loss.get(p), source);
  return dealt;
}

/**
 * Takes `amount` HP from the parts so that each loses the same share of its max HP, none going below
 * floor × max HP (counting HP already booked in `loss`). Books the result in `loss`; returns what is left.
 */
function drainEvenly(parts, amount, floor, loss) {
  let rest = amount;
  let open = parts.filter((p) => p.hp - (loss.get(p) ?? 0) > p.maxHp * floor + EPSILON);
  while (rest > EPSILON && open.length) {
    const totalMax = open.reduce((s, p) => s + p.maxHp, 0);
    // Share of max HP every open part loses this round – limited by the part closest to its floor
    const room = (p) => p.hp - (loss.get(p) ?? 0) - p.maxHp * floor;
    const share = Math.min(rest / totalMax, ...open.map((p) => room(p) / p.maxHp));
    for (const p of open) {
      const take = share * p.maxHp;
      loss.set(p, (loss.get(p) ?? 0) + take);
      rest -= take;
    }
    open = open.filter((p) => room(p) > EPSILON);
  }
  return Math.max(0, rest);
}

function pickHitPart(mech, weights) {
  const options = Object.entries(mech.parts).filter(([slot]) => weights[slot] > 0);
  const total = options.reduce((acc, [slot]) => acc + weights[slot], 0);
  let roll = mech.world.rng.next() * total;
  for (const [slot, part] of options) {
    roll -= weights[slot];
    if (roll <= 0) return part;
  }
  return options.at(-1)?.[1] ?? null;
}
