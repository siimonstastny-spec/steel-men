// Steel Men – [AB1-W1] part abilities: personal shield, area shield, guard, evasion, self-repair (simulation, deterministic).
// docs/notes/ab1-w1-sim.md (rules), docs/notes/ab1-api.md (fields on ModularMech, read by ShieldFx / RobotPanel).
//
// Abilities of live parts (part.stats.abilities – research applied; a broken arm counts for nothing):
//   { type: 'shield', absorbs: [types], capacity, regenPerSecond }           personal pool of the mech (sum of its parts)
//   { type: 'areaShield', radius, absorbs: [types], capacity, regenPerSecond } one pool on the bearer for allies in radius
//   { type: 'guard', damageTaken: { physical?, energy? } }                    × damage of the whole mech after armour
//   { type: 'evasion', value }                                                + unit.evasion (Combat.hitChance)
//   { type: 'regen', hpPerSecond, outOfCombatDelay }                          heals live parts out of combat
// Damage order (Combat.damageUnit): personal shield → area shield (raw damage of the absorbed types) → part:
// armour → race damageTaken (FP1) × guardTaken → HP. Shields absorb and recharge only while the mech is powered (crew on
// board, not in an assembly bay). Derived fields are recomputed on part changes (ModularMech.#refreshStats) and when a
// part breaks / comes back to life (alive mask checked every tick) – never per hit. No allocation in the tick.
import { getStats, DAMAGE_TYPES } from '../data/Stats.js';
import { ABILITIES, SIM } from '../config.js';
import { areAllies } from './Alliances.js';

const EPS = ABILITIES.epsilon;
const SLOTS = ABILITIES.regenPartOrder; // also the order abilities are summed in (sums do not depend on it)
const ALIVE_BIT = { torso: 1, legs: 2, leftArm: 4, rightArm: 8 };
const REST = { physical: 0, energy: 0 }; // damage left after the shields – Combat reads it at once, never keeps it

/** Shields absorb / recharge, self-repair heals: crew on board, alive, not inside an assembly bay */
export function powered(m) {
  return !m.destroyed && m.crew !== null && m.crew !== undefined && !m.bay;
}

/**
 * [NM2] Is an area shield bearer's dome up? Mechs: powered. Vehicles (deploying shield truck): alive, crewed, and – for a
 * shield `whenDeployed` – fully deployed (vehicle.deployT 1).
 */
export function bearerOn(b) {
  if (!b.isVehicle) return powered(b);
  return !b.dead && !b.crewless && (!b.areaShieldWhenDeployed || b.deployT >= 1);
}

/**
 * [NM2] Area shield of a vehicle from its stats.abilities ('areaShield'; capacity / regen / radius / absorbs summed like
 * a mech's parts). Vehicle.load / applyResearch call it; the first call fills the pool, later ones keep hp (cut to max).
 * Vehicles without the ability get areaShieldMax 0 and are never bearers.
 */
export function initVehicleShield(v) {
  let cap = 0, regen = 0, radius = 0, capP = 0, capE = 0, deployed = false;
  const list = v.stats?.abilities ?? [];
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    if (a.type !== 'areaShield') continue;
    const c = a.capacity ?? 0;
    cap += c; regen += a.regenPerSecond ?? 0; radius = Math.max(radius, a.radius ?? 0);
    if (absorbsType(a, 'physical')) capP += c;
    if (absorbsType(a, 'energy')) capE += c;
    if (a.whenDeployed) deployed = true;
  }
  const first = v.areaShieldTypeCap === undefined;
  v.areaShieldTypeCap ??= { physical: 0, energy: 0 };
  v.areaShieldMax = cap; v.areaShieldRegen = regen; v.areaShieldRadius = cap > 0 ? radius : 0;
  v.areaShieldTypeCap.physical = capP; v.areaShieldTypeCap.energy = capE;
  v.areaShieldHp = first ? cap : Math.min(v.areaShieldHp ?? 0, cap);
  v.areaShieldWhenDeployed = deployed;
}

/**
 * [NM2] shieldDrain effect: takes `amount` from the personal shield of the unit hit, from its own area pool when it bears
 * one, and from the pool of every allied area shield covering it – each area pool at most once per tick, so a splash over
 * many units under one dome drains the dome once. No allocation.
 */
export function drainShields(world, unit, amount) {
  if (!(amount > 0) || unit.isStructure) return;
  const tick = world.tick;
  if (unit.isMech && unit.shieldHp > EPS && powered(unit)) { // [NM2 QA] as absorbShields: an unpowered shield is untouched
    unit.shieldHp = Math.max(0, unit.shieldHp - amount);
    unit.shieldFxHitTick = tick;
    if (unit.shieldHp <= EPS) { unit.shieldHp = 0; unit.shieldFxBreakTick = tick; }
  }
  if ((unit.areaShieldMax ?? 0) > 0 && bearerOn(unit)) drainPool(unit, amount, tick); // [NM2 QA] only a working pool
  const bearers = world.shieldBearers;
  if (!bearers?.length || unit.airborne) return;
  for (let i = 0; i < bearers.length; i++) {
    const b = bearers[i];
    if (b === unit || b.areaShieldHp <= EPS || !bearerOn(b) || !areAllies(b.team, unit.team)) continue;
    const dx = unit.position.x - b.position.x;
    const dz = unit.position.z - b.position.z;
    if (dx * dx + dz * dz <= b.areaShieldRadius * b.areaShieldRadius) drainPool(b, amount, tick);
  }
}

function drainPool(b, amount, tick) {
  if (b.areaShieldDrainTick === tick || !(b.areaShieldHp > EPS)) return;
  b.areaShieldDrainTick = tick;
  b.areaShieldHp = Math.max(0, b.areaShieldHp - amount);
  b.areaShieldFxHitTick = tick;
  if (b.areaShieldHp <= EPS) { b.areaShieldHp = 0; b.areaShieldFxBreakTick = tick; }
}

/** Bit mask of the mech's live parts (changes when a part breaks, is torn off, revived or swapped) */
function aliveMask(m) {
  let mask = 0;
  for (let i = 0; i < SLOTS.length; i++) if (m.parts[SLOTS[i]]?.alive) mask |= ALIVE_BIT[SLOTS[i]];
  return mask;
}

/**
 * Recomputes every derived ability field of a mech from its live parts (ModularMech.#refreshStats and the alive-mask
 * check of updateShields). The first call fills both shields; later calls keep the current hp, cut to the new max.
 */
export function refreshMechAbilities(m) {
  m.abilityAliveMask = aliveMask(m);
  let cap = 0, regen = 0, capP = 0, capE = 0;
  let aCap = 0, aRegen = 0, aRadius = 0, aCapP = 0, aCapE = 0;
  let gP = 1, gE = 1, evasion = 0, rHp = 0, rDelay = 0, hasRegen = false;
  let regenFactor = 1; // [NM2] 'cooling' legs: shields recharge faster (the highest shieldRegenFactor of the live parts)
  for (let i = 0; i < SLOTS.length; i++) {
    const part = m.parts[SLOTS[i]];
    if (!part?.alive) continue;
    const list = part.stats.abilities ?? [];
    for (let k = 0; k < list.length; k++) {
      const a = list[k];
      if (a.type === 'shield') {
        const c = a.capacity ?? 0;
        cap += c; regen += a.regenPerSecond ?? 0;
        if (absorbsType(a, 'physical')) capP += c;
        if (absorbsType(a, 'energy')) capE += c;
      } else if (a.type === 'areaShield') {
        const c = a.capacity ?? 0;
        aCap += c; aRegen += a.regenPerSecond ?? 0; aRadius = Math.max(aRadius, a.radius ?? 0);
        if (absorbsType(a, 'physical')) aCapP += c;
        if (absorbsType(a, 'energy')) aCapE += c;
      } else if (a.type === 'guard') {
        gP *= a.damageTaken?.physical ?? 1;
        gE *= a.damageTaken?.energy ?? 1;
      } else if (a.type === 'evasion') {
        evasion += a.value ?? 0;
      } else if (a.type === 'regen') {
        hasRegen = true;
        rHp += a.hpPerSecond ?? 0;
        rDelay = Math.max(rDelay, a.outOfCombatDelay ?? ABILITIES.regenDefaultDelay);
      } else if (a.type === 'cooling' && a.shieldRegenFactor > regenFactor) {
        regenFactor = a.shieldRegenFactor; // [NM2]
      }
    }
  }
  if (regenFactor !== 1) { regen *= regenFactor; aRegen *= regenFactor; } // [NM2] no cooling: values unchanged
  const first = m.abilityInit !== true;
  m.shieldMax = cap; m.shieldRegen = regen; m.shieldTypeCap.physical = capP; m.shieldTypeCap.energy = capE;
  m.shieldHp = first ? cap : Math.min(m.shieldHp, cap);
  m.areaShieldMax = aCap; m.areaShieldRegen = aRegen; m.areaShieldRadius = aCap > 0 ? aRadius : 0;
  m.areaShieldTypeCap.physical = aCapP; m.areaShieldTypeCap.energy = aCapE;
  m.areaShieldHp = first ? aCap : Math.min(m.areaShieldHp, aCap);
  const floor = getStats().rules.combat.guardMinFactor ?? ABILITIES.guardMinFactorDefault;
  m.guardTaken.physical = Math.max(floor, gP);
  m.guardTaken.energy = Math.max(floor, gE);
  m.evasionBonus = evasion;
  if (hasRegen) {
    m.regenBuf.hpPerSecond = rHp;
    m.regenBuf.outOfCombatDelay = rDelay;
    m.regenAbility = m.regenBuf;
  } else {
    m.regenAbility = null;
    m.regenActive = false;
  }
  m.abilityInit = true;
}

const absorbsType = (a, type) => Array.isArray(a.absorbs) && a.absorbs.includes(type);

/**
 * One tick (World.update, after the units moved): alive-mask check, shield recharge, self-repair, list of area shield
 * bearers (world.shieldBearers, world.mechs order – the order absorbShields asks them in). No allocation.
 */
export function updateShields(world, dt) {
  const bearers = world.shieldBearers ??= [];
  bearers.length = 0;
  const mechs = world.mechs;
  for (let i = 0; i < mechs.length; i++) {
    const m = mechs[i];
    if (m.destroyed) {
      if (m.shieldHp > 0 || m.areaShieldHp > 0) { m.shieldHp = 0; m.areaShieldHp = 0; } // a wreck has no shield
      m.regenActive = false;
      continue;
    }
    if (m.abilityInit !== true) continue; // not loaded yet
    if (aliveMask(m) !== m.abilityAliveMask) refreshMechAbilities(m);
    const on = powered(m);
    if (on && m.shieldMax > 0 && m.shieldHp < m.shieldMax) m.shieldHp = Math.min(m.shieldMax, m.shieldHp + m.shieldRegen * dt);
    if (m.areaShieldMax > 0) {
      if (on && m.areaShieldHp < m.areaShieldMax) m.areaShieldHp = Math.min(m.areaShieldMax, m.areaShieldHp + m.areaShieldRegen * dt);
      bearers.push(m);
    }
    if (m.regenAbility !== null) selfRepair(world, m, dt);
    else m.regenActive = false;
  }
  // [NM2] vehicles with an area shield (deploying shield truck), after the mechs (world.vehicles order)
  const vehicles = world.vehicles;
  for (let i = 0; i < vehicles.length; i++) {
    const v = vehicles[i];
    if (!(v.areaShieldMax > 0)) continue;
    if (v.dead) { v.areaShieldHp = 0; continue; }
    if (bearerOn(v) && v.areaShieldHp < v.areaShieldMax) v.areaShieldHp = Math.min(v.areaShieldMax, v.areaShieldHp + v.areaShieldRegen * dt);
    bearers.push(v);
  }
}

/**
 * Self-repair: after outOfCombatDelay s without a hit (absorbed hits too) and without an own attack, heals hpPerSecond
 * into the live part with the lowest HP share (ties: ABILITIES.regenPartOrder); a full part passes the rest on to the
 * next. Broken / torn-off arms are not brought back. Not during a field / bay repair (that one heals already).
 */
function selfRepair(world, m, dt) {
  const a = m.regenAbility;
  const quiet = world.tick - Math.max(m.lastHitTick, m.lastAttackTick) >= a.outOfCombatDelay * SIM.tickRate;
  if (!quiet || m.repairing || !powered(m)) { m.regenActive = false; return; }
  let amount = a.hpPerSecond * dt;
  let healed = false;
  for (let step = 0; step < ABILITIES.regenMaxSteps && amount > EPS; step++) {
    const part = mostDamaged(m);
    if (part === null) break;
    const add = Math.min(part.maxHp - part.hp, amount);
    part.heal(add);
    amount -= add;
    healed = true;
  }
  m.regenActive = healed;
}

function mostDamaged(m) {
  let best = null;
  let bestShare = 1;
  for (let i = 0; i < SLOTS.length; i++) {
    const p = m.parts[SLOTS[i]];
    if (!p?.alive || p.hp >= p.maxHp - EPS) continue;
    const share = p.hp / p.maxHp;
    if (share < bestShare) { best = p; bestShare = share; }
  }
  return best;
}

/**
 * Shields in front of a unit's damage (Combat.damageUnit; never for structures). Takes the incoming (raw)
 * damage, drains the unit's personal shield, then area shields of powered allied bearers whose radius holds the unit
 * (world.shieldBearers order, until nothing of an absorbed type is left). A pool absorbs a damage type only up to the
 * capacity of its parts that list that type (shared hp: a type may drain hp − (max − capacity of that type)).
 * Notes the hit for self-repair (mech.lastHitTick) and the hit / break ticks for the visual.
 * @returns {object|null} the same `damage` when nothing was absorbed, a scratch object with what is left (read it at once),
 *   or null when everything was absorbed
 */
export function absorbShields(unit, damage, source) {
  const world = unit.world;
  if (unit.isMech) unit.lastHitTick = world.tick;
  const bearers = world.shieldBearers;
  const personal = unit.isMech && unit.shieldHp > EPS && powered(unit);
  if (!personal && !(bearers?.length > 0)) return damage;
  if (typeof damage === 'number') { REST.physical = damage; REST.energy = 0; } else {
    REST.physical = damage.physical ?? 0; REST.energy = damage.energy ?? 0;
  }
  let absorbed = false;
  if (personal) {
    const took = drain(unit.shieldHp, unit.shieldMax, unit.shieldTypeCap);
    if (took > 0) {
      absorbed = true;
      unit.shieldHp -= took;
      unit.shieldFxHitTick = world.tick;
      fxPointOnBody(unit, source);
      unit.shieldFxHitX = FX_POINT.x; unit.shieldFxHitY = FX_POINT.y; unit.shieldFxHitZ = FX_POINT.z;
      if (unit.shieldHp <= EPS) { unit.shieldHp = 0; unit.shieldFxBreakTick = world.tick; }
    }
  }
  if (bearers?.length > 0 && !unit.airborne && REST.physical + REST.energy > EPS) {
    const ux = unit.position.x;
    const uz = unit.position.z;
    for (let i = 0; i < bearers.length; i++) {
      const b = bearers[i];
      if (b.areaShieldHp <= EPS || !bearerOn(b) || !areAllies(b.team, unit.team)) continue; // [NM2] bearerOn: mechs = powered
      const dx = ux - b.position.x;
      const dz = uz - b.position.z;
      if (dx * dx + dz * dz > b.areaShieldRadius * b.areaShieldRadius) continue;
      const took = drain(b.areaShieldHp, b.areaShieldMax, b.areaShieldTypeCap);
      if (took <= 0) continue;
      absorbed = true;
      b.areaShieldHp -= took;
      b.areaShieldFxHitTick = world.tick;
      fxPointOnSphere(b, unit, source);
      b.areaShieldFxHitX = FX_POINT.x; b.areaShieldFxHitY = FX_POINT.y; b.areaShieldFxHitZ = FX_POINT.z;
      if (b.areaShieldHp <= EPS) { b.areaShieldHp = 0; b.areaShieldFxBreakTick = world.tick; }
      if (REST.physical + REST.energy <= EPS) break;
    }
  }
  if (!absorbed) return damage;
  return REST.physical + REST.energy > EPS ? REST : null;
}

/** Takes what one pool may absorb from REST (physical first, then energy); returns the hp it took */
function drain(hp, max, typeCap) {
  let took = 0;
  for (let i = 0; i < DAMAGE_TYPES.length; i++) {
    const t = DAMAGE_TYPES[i];
    const want = REST[t];
    if (!(want > 0)) continue;
    const room = hp - took - (max - (typeCap[t] ?? 0));
    if (room <= EPS) continue;
    const take = Math.min(want, room);
    REST[t] = want - take;
    took += take;
  }
  return took;
}

// ---------- visual hit points (written only for ShieldFx, never read by the simulation) ----------

const FX_POINT = { x: 0, y: 0, z: 0 };

/** Personal shield: point on the mech's body circle (radius, at aim height) towards the source of the hit */
function fxPointOnBody(m, source) {
  const cx = m.position.x;
  const cy = m.position.y + (m.aimHeight ?? 0);
  const cz = m.position.z;
  pointTowards(cx, cy, cz, m.radius ?? 0, source, false);
}

/** Area shield: point on the sphere of areaShieldRadius around the bearer's feet towards the source (else the unit hit) */
function fxPointOnSphere(b, unit, source) {
  const s = source ?? unit.position;
  pointTowards(b.position.x, b.position.y, b.position.z, b.areaShieldRadius, s, true);
}

function pointTowards(cx, cy, cz, r, s, sphere) {
  let dx = s ? s.x - cx : 0;
  let dy = sphere && s && typeof s.y === 'number' ? s.y - cy : 0;
  let dz = s ? s.z - cz : 0;
  const len = Math.hypot(dx, dy, dz);
  if (len < EPS) { dx = 0; dy = sphere ? 1 : 0; dz = sphere ? 0 : 1; } else { dx /= len; dy /= len; dz /= len; }
  FX_POINT.x = cx + dx * r; FX_POINT.y = cy + dy * r; FX_POINT.z = cz + dz * r;
}

/** Total damage after armour × the mech's guard factors (Combat.hitMechPart); `armored` = Stats.applyArmor result */
export function guardedTotal(armored, guard) {
  if (!guard) return armored.total;
  let total = 0;
  for (let i = 0; i < DAMAGE_TYPES.length; i++) {
    const t = DAMAGE_TYPES[i];
    total += (armored[t] ?? 0) * (guard[t] ?? 1);
  }
  return total;
}
