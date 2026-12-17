// STEEL MEN: Crew - passive part abilities taken over from the RTS block AB1 (block C83). The workshop puts the RTS
// abilities of the four parts into the mech entry (balance.mechs.<id>.abilities, src/loadout/convert.js); world.js turns
// them into def.abilities (prepareAbilities); this module runs them in the simulation:
//   shield      personal shield of the parts: ONE pool per mech, capacities and recharges add up; a damage kind takes at
//               most the capacity of the parts absorbing it (available = pool - (max - capacity of the kind)); a broken /
//               lost part takes its share of max and recharge with it
//   areaShield  pool of the bearer (torso), protects every allied mech (itself too) within radius; bearers are asked in
//               mech index order while damage of an absorbed kind is left
//   guard       x damage taken per kind (after the shields and the C8 arm shield, before HP); product of the living
//               parts, not below abilities.guardMin
//   evasion     chance that a hit misses (rolled first, sim.rng, only for mechs that have it)
//   deflect     chance to send a projectile back at its shooter (laser beams only with `beams`); melee never
//   regen       after `delay` s without a hit and without an own shot heals hpPerSecond into the living part with the
//               lowest HP share (never a broken / lost arm; not during the C60 service)
//   damageBonus x damage of the mech's own melee (or ranged) weapons
// Order of a hit on a mech (data/balance.json damage, docs/notes/c83-part-abilities.md): evasion -> deflect -> arm shield
// (C8, covered hits; [C147 round 2] before the reactor) -> reactor shield (C4) -> personal part shield -> area shields ->
// guard -> part HP.
// Deterministic (sim.rng only, rolls only for mechs that have the ability), allocation-free per tick.

import { EV } from './events.js';
import { sumHp, updateMobility, damageMech } from './damage.js';
import { groundAt } from './barriers.js';

/** Damage kinds of the simulation (data: balance.damage.kindByWeaponType; weapon.damageKind, projectile.dmgKind) */
export const DAMAGE_KIND = Object.freeze({ PHYSICAL: 0, ENERGY: 1 });
const KIND_COUNT = 2;
const KIND_NAMES = ['physical', 'energy'];

/** Kind id of a kind name ('energy' -> ENERGY, anything else -> PHYSICAL) */
export const damageKindOf = (name) => (name === 'energy' ? DAMAGE_KIND.ENERGY : DAMAGE_KIND.PHYSICAL);

/** avoidHit results */
export const AVOID = Object.freeze({ HIT: 0, EVADED: 1, DEFLECTED: 2 });

/** What kind of hit is being avoided: a strike (melee, monster blow: evasion only), a projectile, a laser beam tick */
export const AVOID_SRC = Object.freeze({ STRIKE: 0, PROJECTILE: 1, BEAM: 2 });

/** SHIELD_HIT ev.u: which shield took the hit (0 = the reactor shield of block C4, as before) */
export const SHIELD_LAYER = Object.freeze({ REACTOR: 0, PARTS: 1, AREA: 2 });

/** Ability types the simulation runs (others - jetpack, cloak, charge ... - stay in def.abilities.other for C86) */
export const ABILITY_TYPE = Object.freeze({
  SHIELD: 'shield', AREA_SHIELD: 'areaShield', GUARD: 'guard', EVASION: 'evasion', REGEN: 'regen', DEFLECT: 'deflect',
  DAMAGE_BONUS: 'damageBonus',
});

/** damageBonus weaponClass of the RTS -> which weapons of the mech: melee = weapon.type 'melee', ranged = the rest */
const CLASS_MELEE = 'melee';
const CLASS_RANGED = 'ranged';
const WEAPON_TYPE_MELEE = 'melee';

const EPS = 1e-9;

const num = (v, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const pos = (v) => Math.max(0, num(v));

/** Bit mask of the kinds an ability absorbs (`absorbs`: ['physical', 'energy']); none given = both */
function absorbMask(list) {
  if (!Array.isArray(list)) return (1 << KIND_COUNT) - 1;
  let m = 0;
  for (let k = 0; k < KIND_COUNT; k++) if (list.includes(KIND_NAMES[k])) m |= 1 << k;
  return m;
}

const EMPTY = Object.freeze([]);

/** def.abilities of a mech without abilities (shared, frozen) */
export const NO_ABILITIES = Object.freeze({
  any: false, shield: EMPTY, area: EMPTY, guard: EMPTY, evasion: EMPTY, regen: EMPTY, deflect: EMPTY, bonus: EMPTY,
  other: EMPTY, shieldFull: 0, areaFull: 0, regenDelay: 0, guardMin: 0, deflectMax: 1, reflectFactor: 1,
});

/**
 * Prepares the abilities of a mech entry (balance.mechs.<id>.abilities = { list: [{ slot, type, ... }], guardMin,
 * deflectMax, reflectFactor }, Crew units already - src/loadout/convert.js). slot = legs | torso | armL | armR -> part
 * indices (legs: both leg parts - the ability holds while one leg stands; torso: the core; armL / armR: the part of
 * mount 0 / 1). Runs once per definition (world.js prepareMech), allocation is fine here.
 * @param {object|undefined} raw
 * @param {{ legParts: number[], corePart: number, mountParts: number[] }} body
 */
export function prepareAbilities(raw, body) {
  const list = Array.isArray(raw?.list) ? raw.list : null;
  if (!list || list.length === 0) return NO_ABILITIES;
  const slotParts = {
    legs: body.legParts.slice(),
    torso: [body.corePart],
    armL: body.mountParts.length > 0 ? [body.mountParts[0]] : [],
    armR: body.mountParts.length > 1 ? [body.mountParts[1]] : [],
  };
  const out = { any: true, shield: [], area: [], guard: [], evasion: [], regen: [], deflect: [], bonus: [], other: [],
    shieldFull: 0, areaFull: 0, regenDelay: 0,
    guardMin: Math.min(1, pos(raw.guardMin)),
    deflectMax: raw.deflectMax >= 0 ? Math.min(1, num(raw.deflectMax, 1)) : 1,
    reflectFactor: num(raw.reflectFactor, 1) >= 0 ? num(raw.reflectFactor, 1) : 1 };
  for (const a of list) {
    const parts = slotParts[a?.slot];
    if (!parts || parts.length === 0) continue;
    switch (a.type) {
      case ABILITY_TYPE.SHIELD: {
        const capacity = pos(a.capacity);
        if (capacity <= 0) break;
        out.shield.push({ parts, capacity, regen: pos(a.regenPerSecond), mask: absorbMask(a.absorbs) });
        out.shieldFull += capacity;
        break;
      }
      case ABILITY_TYPE.AREA_SHIELD: {
        const capacity = pos(a.capacity);
        if (capacity <= 0 || !(a.radius > 0)) break;
        out.area.push({ parts, capacity, regen: pos(a.regenPerSecond), radius: pos(a.radius), mask: absorbMask(a.absorbs) });
        out.areaFull += capacity;
        break;
      }
      case ABILITY_TYPE.GUARD: {
        const f = new Float64Array(KIND_COUNT);
        for (let k = 0; k < KIND_COUNT; k++) f[k] = Math.max(0, num(a.damageTaken?.[KIND_NAMES[k]], 1));
        out.guard.push({ parts, factor: f });
        break;
      }
      case ABILITY_TYPE.EVASION:
        if (a.value > 0) out.evasion.push({ parts, value: pos(a.value) });
        break;
      case ABILITY_TYPE.REGEN:
        if (a.hpPerSecond > 0) {
          out.regen.push({ parts, hpPerSecond: pos(a.hpPerSecond), delay: pos(a.outOfCombatDelay) });
          out.regenDelay = Math.max(out.regenDelay, pos(a.outOfCombatDelay));
        }
        break;
      case ABILITY_TYPE.DEFLECT:
        if (a.chance > 0) out.deflect.push({ parts, chance: Math.min(1, pos(a.chance)), beams: a.beams === true });
        break;
      case ABILITY_TYPE.DAMAGE_BONUS:
        if (a.multiplier > 0) out.bonus.push({ parts, melee: a.weaponClass !== CLASS_RANGED, multiplier: pos(a.multiplier) });
        break;
      default:
        out.other.push({ ...a, parts });   // C86 (active abilities) reads these
    }
  }
  if (out.shield.length + out.area.length + out.guard.length + out.evasion.length + out.regen.length
    + out.deflect.length + out.bonus.length + out.other.length === 0) return NO_ABILITIES;
  return out;
}

/** An ability source holds while any of its parts has HP (a broken arm in Defense counts as lost until serviced) */
function alive(m, s) {
  const parts = s.parts;
  for (let i = 0; i < parts.length; i++) if (m.partHp[parts[i]] > 0) return true;
  return false;
}

/**
 * Derived pool sizes of a mech from its living parts: partShieldMax / Regen / Cap[kind], areaShieldMax / Regen /
 * Radius / Cap[kind]; the pools are clipped to the new max. Called every tick (stepAbilities) and when a part is
 * destroyed (damage.js). No allocation.
 */
export function refreshAbilities(m) {
  const ab = m.def.abilities;
  let max = 0, regen = 0, c0 = 0, c1 = 0;
  for (let i = 0; i < ab.shield.length; i++) {
    const s = ab.shield[i];
    if (!alive(m, s)) continue;
    max += s.capacity; regen += s.regen;
    if (s.mask & 1) c0 += s.capacity;
    if (s.mask & 2) c1 += s.capacity;
  }
  m.partShieldMax = max; m.partShieldRegen = regen; m.partShieldCap[0] = c0; m.partShieldCap[1] = c1;
  if (m.partShield > max) m.partShield = max;
  max = 0; regen = 0; c0 = 0; c1 = 0;
  let radius = 0;
  for (let i = 0; i < ab.area.length; i++) {
    const s = ab.area[i];
    if (!alive(m, s)) continue;
    max += s.capacity; regen += s.regen;
    if (s.radius > radius) radius = s.radius;
    if (s.mask & 1) c0 += s.capacity;
    if (s.mask & 2) c1 += s.capacity;
  }
  m.areaShieldMax = max; m.areaShieldRegen = regen; m.areaShieldRadius = radius;
  m.areaShieldCap[0] = c0; m.areaShieldCap[1] = c1;
  if (m.areaShield > max) m.areaShield = max;
}

/** Round start / respawn (mech.js resetMech, createMech): full pools of the definition, no self-repair running */
export function resetAbilities(m) {
  const ab = m.def.abilities;
  m.partShield = ab.shieldFull;
  m.areaShield = ab.areaFull;
  m.regenIdle = 0;
  m.regenOn = false;
  m.regenHitTick = -1;
  refreshAbilities(m);
}

/** Part of a pool a damage kind may take: pool - (max - capacity of the parts absorbing that kind), >= 0 */
const availableFor = (hp, max, cap) => {
  const v = hp - (max - cap);
  return v > 0 ? v : 0;
};

/**
 * Personal part shield in front of `dmg` of `kind` on part pi: takes what it can (SHIELD_HIT, u = SHIELD_LAYER.PARTS;
 * PART_SHIELD_DOWN when it empties). Returns the damage left.
 */
export function absorbPartShield(sim, mech, dmg, kind, shooter, pi, hx, hy, hz) {
  if (!(mech.partShield > 0)) return dmg;
  const avail = availableFor(mech.partShield, mech.partShieldMax, mech.partShieldCap[kind]);
  if (!(avail > 0)) return dmg;
  const taken = avail < dmg ? avail : dmg;
  mech.partShield -= taken;
  const e = sim.events.push(EV.SHIELD_HIT, pi, mech.index, taken, hx, hy, hz);
  if (e) { e.d = shooter; e.u = SHIELD_LAYER.PARTS; }
  if (mech.partShield <= EPS) {
    mech.partShield = 0;
    sim.events.push(EV.PART_SHIELD_DOWN, 0, mech.index, 0, hx, hy, hz);
  }
  return dmg - taken;
}

/**
 * Area shields of allied bearers (the mech itself too) within their radius, in mech index order, take `dmg` of `kind`
 * while some is left (SHIELD_HIT on the hit mech, u = SHIELD_LAYER.AREA, v = bearer; AREA_SHIELD_DOWN). Returns the
 * damage left. Cheap without bearers (one pass over sim.mechs).
 */
export function absorbAreaShield(sim, mech, dmg, kind, shooter, pi, hx, hy, hz) {
  const mechs = sim.mechs;
  for (let i = 0; i < mechs.length && dmg > 0; i++) {
    const o = mechs[i];
    if (!(o.areaShield > 0) || !o.alive || o.team !== mech.team) continue;
    const dx = o.x - mech.x, dz = o.z - mech.z;
    if (dx * dx + dz * dz > o.areaShieldRadius * o.areaShieldRadius) continue;
    const avail = availableFor(o.areaShield, o.areaShieldMax, o.areaShieldCap[kind]);
    if (!(avail > 0)) continue;
    const taken = avail < dmg ? avail : dmg;
    o.areaShield -= taken;
    dmg -= taken;
    const e = sim.events.push(EV.SHIELD_HIT, pi, mech.index, taken, hx, hy, hz);
    if (e) { e.d = shooter; e.u = SHIELD_LAYER.AREA; e.v = o.index; }
    if (o.areaShield <= EPS) {
      o.areaShield = 0;
      sim.events.push(EV.AREA_SHIELD_DOWN, o.index, mech.index, 0, hx, hy, hz);
    }
  }
  return dmg;
}

/** x damage taken of `kind` from the living guard parts (product, not below guardMin); 1 = none */
export function guardFactor(mech, kind) {
  const ab = mech.def.abilities;
  const list = ab.guard;
  if (list.length === 0) return 1;
  let f = 1;
  for (let i = 0; i < list.length; i++) if (alive(mech, list[i])) f *= list[i].factor[kind];
  return f < ab.guardMin ? ab.guardMin : f;
}

/** Chance (0..evasionMax) that a hit on the mech misses: the sum of the living evasion parts */
export function evasionChance(sim, mech) {
  const list = mech.def.abilities.evasion;
  let v = 0;
  for (let i = 0; i < list.length; i++) if (alive(mech, list[i])) v += list[i].value;
  const cap = sim.world.damage.evasionMax;
  return v > cap ? cap : v;
}

/** Chance (0..deflectMax) to deflect a shot: 1 - product of (1 - chance) of the living deflectors (beam: only `beams` ones) */
export function deflectChance(mech, beam) {
  const ab = mech.def.abilities;
  const list = ab.deflect;
  let pass = 1;
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    if ((!beam || s.beams) && alive(mech, s)) pass *= 1 - s.chance;
  }
  if (pass >= 1) return 0;
  const c = 1 - pass;
  return c > ab.deflectMax ? ab.deflectMax : c;
}

/**
 * x damage of the mech's own weapon (damageBonus of living parts: melee = weapon.type melee, ranged = the rest); 1 = none.
 * [C145] x mech.growth (Steelfront: the parts grow with the match time, steelfrontGrowth.js; 1 / undefined elsewhere).
 */
export function attackFactor(mech, weapon) {
  const g = mech.growth > 1 ? mech.growth : 1;
  const list = mech.def.abilities.bonus;
  if (list.length === 0) return g;
  const melee = weapon.type === WEAPON_TYPE_MELEE;
  let f = g;
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    if (s.melee === melee && alive(mech, s)) f *= s.multiplier;
  }
  return f;
}

/**
 * Evasion, then deflection of a hit about to land on `mech` (before any shield). src = AVOID_SRC; proj = the projectile
 * (a deflected one is never deflected again). Rolls sim.rng only when the mech has a chance (other matches draw
 * nothing). EVADED pushes EV.EVADED; DEFLECTED leaves the reaction to the caller (reflectProjectile / reflectBeam).
 * A wreck, a protected mech or a decided round: HIT (damageMech ignores it as before).
 */
export function avoidHit(sim, mech, shooter, src, proj, hx, hy, hz, sx, sz) {
  const ab = mech.def.abilities;
  if (!ab.any || !mech.alive || mech.protect > 0 || sim.winnerTeam >= 0) return AVOID.HIT;
  if (ab.evasion.length > 0) {
    const chance = evasionChance(sim, mech);
    if (chance > 0 && sim.rng.next() < chance) {
      const e = sim.events.push(EV.EVADED, mech.index, src, 0, hx, hy, hz);
      if (e) { e.d = shooter; e.u = sx; e.v = sz; }
      return AVOID.EVADED;
    }
  }
  if (src === AVOID_SRC.STRIKE || ab.deflect.length === 0 || (proj && proj.reflected)) return AVOID.HIT;
  const chance = deflectChance(mech, src === AVOID_SRC.BEAM);
  return chance > 0 && sim.rng.next() < chance ? AVOID.DEFLECTED : AVOID.HIT;
}

/**
 * A deflected projectile turns back at its shooter as the deflecting mech's shot: velocity reversed, team / owner of
 * the deflector, damage x reflectFactor, homing on the old owner when it was a homing missile, life for the way back
 * (+ balance.damage.reflectLifeMarginSec). Never deflected again. Returns true (the pool keeps the projectile).
 */
export function reflectProjectile(sim, mech, p, hx, hy, hz) {
  const oldOwner = p.owner;
  const homing = p.target >= 0 || p.accel > 0;
  p.vx = -p.vx; p.vy = -p.vy; p.vz = -p.vz;
  const speed = Math.sqrt(p.vx * p.vx + p.vy * p.vy + p.vz * p.vz);
  const dx = hx - p.sx, dz = hz - p.sz;
  p.life = (speed > EPS ? Math.sqrt(dx * dx + dz * dz) / speed : 0) + sim.world.damage.reflectLifeMargin;
  p.team = mech.team;
  p.owner = mech.index;
  p.sx = mech.x; p.sz = mech.z;
  p.damage *= mech.def.abilities.reflectFactor;
  p.target = homing && oldOwner >= 0 ? oldOwner : -1;
  p.reflected = true;
  const e = sim.events.push(EV.DEFLECTED, mech.index, p.kind, p.damage, hx, hy, hz);
  if (e) e.d = oldOwner;
  return true;
}

/**
 * A deflected laser beam tick (a deflector with `beams`): the damage goes straight back into the shooting mech's core
 * (x reflectFactor, no second evasion / deflection). A turret / monster shooter: the tick is simply lost.
 */
export function reflectBeam(sim, mech, shooter, damage, kind, beamKind, hx, hy, hz) {
  const back = damage * mech.def.abilities.reflectFactor;
  const e = sim.events.push(EV.DEFLECTED, mech.index, beamKind, back, hx, hy, hz);
  if (e) e.d = shooter;
  const s = shooter >= 0 ? sim.mechs[shooter] : null;
  if (!s || !s.alive || s.team === mech.team) return;
  const gy = groundAt(sim.world.arena, s.x, s.z) + s.alt;   // [C86 review] the shooter in the air / on a roof
  damageMech(sim, s, s.def.corePart, back, mech.index, mech.x, mech.z, s.x, s.def.aimY + gy, s.z, kind);
}

/** Self-repair state change (SELF_REPAIR event on the edge) */
function setRegenOn(sim, m, on) {
  if (m.regenOn === on) return;
  m.regenOn = on;
  sim.events.push(EV.SELF_REPAIR, m.index, on ? 1 : 0, 0, m.x, 0, m.z);
}

/** Heals hpPerSecond x dt into the living, damaged part with the lowest HP share (the rest into the next one) */
function selfRepair(sim, m, ab, dt) {
  let hp = 0;
  for (let i = 0; i < ab.regen.length; i++) if (alive(m, ab.regen[i])) hp += ab.regen[i].hpPerSecond;
  if (!(hp > 0) || m.servicing || m.regenIdle < ab.regenDelay - EPS) { setRegenOn(sim, m, false); return; }
  const parts = m.def.parts;
  let amount = hp * dt;
  let healed = false, legs = false;
  for (let step = 0; step < parts.length && amount > EPS; step++) {
    let best = -1, bestShare = 1;
    for (let i = 0; i < parts.length; i++) {
      const cur = m.partHp[i];
      const max = parts[i].hp;
      if (cur <= 0 || cur >= max) continue;   // destroyed / broken / lost parts never come back here
      const share = cur / max;
      if (share < bestShare) { bestShare = share; best = i; }
    }
    if (best < 0) break;
    const add = Math.min(parts[best].hp - m.partHp[best], amount);
    m.partHp[best] += add;
    amount -= add;
    healed = true;
    if (parts[best].role === 'leg') legs = true;
  }
  if (healed) {
    sumHp(m);
    if (legs) updateMobility(m, sim.world.damage);
  }
  setRegenOn(sim, m, healed);
}

/**
 * One tick for every mech with abilities (ArenaSim.step, after the projectiles): pools from the living parts, shield
 * recharge (always, no delay - as the RTS now), quiet time for the self-repair (a hit or an own shot this tick resets it),
 * self-repair. A wreck loses its shields; a mech riding its lift (not alive, not destroyed) keeps them.
 */
export function stepAbilities(sim, dt) {
  const mechs = sim.mechs;
  for (let i = 0; i < mechs.length; i++) {
    const m = mechs[i];
    const ab = m.def.abilities;
    if (!ab.any) continue;
    if (!m.alive) {
      if (m.deathTick >= 0) { m.partShield = 0; m.areaShield = 0; }
      setRegenOn(sim, m, false);
      continue;
    }
    refreshAbilities(m);
    if (m.partShield < m.partShieldMax) {
      m.partShield += m.partShieldRegen * dt;
      if (m.partShield > m.partShieldMax) m.partShield = m.partShieldMax;
    }
    if (m.areaShield < m.areaShieldMax) {
      m.areaShield += m.areaShieldRegen * dt;
      if (m.areaShield > m.areaShieldMax) m.areaShield = m.areaShieldMax;
    }
    if (ab.regen.length === 0) continue;
    let fired = false;
    for (let k = 0; k < m.arms.length; k++) if (m.arms[k].firedTick === sim.tick) fired = true;
    // a hit this tick (damageMech ran before: regenIdle 0) gets no idle time yet - the full delay (review C83 / C84)
    if (fired) m.regenIdle = 0;
    else if (m.regenIdle < ab.regenDelay && m.regenHitTick !== sim.tick) m.regenIdle = Math.min(ab.regenDelay, m.regenIdle + dt);
    selfRepair(sim, m, ab, dt);
  }
}

/** Hash of the ability state (ArenaSim.stateHash; only mechs that have abilities - other matches hash as before) */
export function hashAbilities(m, add) {
  if (!m.def.abilities.any) return;
  add(m.partShield); add(m.areaShield); add(m.regenIdle); add(m.regenOn ? 1 : 0);
}
