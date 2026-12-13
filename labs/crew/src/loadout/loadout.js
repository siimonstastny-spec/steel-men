// STEEL MEN: Crew - loadouts (block C6): legs + torso + left arm + right arm + faction. Validation, summary of the stats the
// simulation will get, comparison of two loadouts (workshop), repair of bad data. Pure and deterministic (see catalog.js).
//
//   loadout = { faction: 'earth', legs: 'Basic.legs', torso: 'Basic.torso', armL: 'RocketArm.arm', armR: 'KatanaSword.arm',
//               cosmetics?: { head: 'bunny_ears' } }      ([C18] looks only: validation / summary / simulation ignore it)
//   validateLoadout(catalog, loadout, { owned?: Set | string[] }) -> { ok, errors: [{ code, slot, part? }], warnings: [{ code, factor }] }
//   summarize(catalog, loadout) -> stats (walk speed, HP per part, weapons, overload, power ...) or null when a part is unknown
//   compareSummaries(a, b) -> rows for the workshop: { key, a, b, delta, pct (null = base <= 0 / ~0), better: 1 | 0 | -1 }
//   repairLoadout(catalog, data, owned) -> a valid loadout built from `data` where possible, else null
import { LOADOUT_IDS, LOADOUT_SLOTS, SLOT_SECTION, WORKSHOP_UI } from '../config/loadout.js';
import { availableTo, getPart, partsFor, weaponDps } from './catalog.js';
import { cleanCosmeticsShape } from '../cosmetics/shape.js';   // [C18] worn cosmetics travel with the loadout (looks only)

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** Error codes of validateLoadout (i18n: loadout.error.<code>) */
export const LOADOUT_ERROR = Object.freeze({
  UNKNOWN_FACTION: 'unknownFaction',
  UNKNOWN_PART: 'unknownPart',
  WRONG_SLOT: 'wrongSlot',
  WRONG_FACTION: 'wrongFaction',
  ARM_TOO_HEAVY: 'armTooHeavy',
  NOT_OWNED: 'notOwned',
});

/** Warning codes (i18n: loadout.warning.<code>) */
export const LOADOUT_WARNING = Object.freeze({ OVERLOAD: 'overload' });

/** A fresh loadout object */
export const makeLoadout = (faction, legs, torso, armL, armR) => ({ faction, legs, torso, armL, armR });

/** Copy of a loadout holding only its known string fields (garbage becomes null; use validate / repair on it); [C18] worn cosmetics
 *  { slot: id } go along when there are any (checked in form only - see src/cosmetics/loadout.js; the simulation never reads them) */
export function copyLoadout(data) {
  const s = (v) => (typeof v === 'string' ? v : null);
  const out = { faction: s(data?.faction), legs: s(data?.legs), torso: s(data?.torso), armL: s(data?.armL), armR: s(data?.armR) };
  const cosmetics = cleanCosmeticsShape(data?.cosmetics);
  if (cosmetics) out.cosmetics = cosmetics;
  return out;
}

export const sameLoadout = (a, b) => !!a && !!b && a.faction === b.faction && LOADOUT_SLOTS.every((s) => a[s] === b[s]);

/** Parts of a loadout by slot (null for an unknown id) */
export const loadoutParts = (catalog, loadout) => Object.fromEntries(LOADOUT_SLOTS.map((s) => [s, getPart(catalog, loadout?.[s])]));

/** Does the arm fit the torso (arm mass <= torso mass x compat.armMassPerTorsoMass) */
export const armFitsTorso = (catalog, arm, torso) => arm.mass <= torso.mass * catalog.config.compat.armMassPerTorsoMass;

/** Speed / turn factor of the overload (1 = none): load = torso + arms mass, capacity = legs loadCapacity */
export function overloadOf(catalog, legs, torso, armL, armR) {
  const load = torso.mass + armL.mass + armR.mass;
  const capacity = legs.capacity;
  const over = load > capacity;
  const factor = over ? Math.max(catalog.rules.overloadMinSpeedFactor, capacity / load) : 1;
  return { load, capacity, over, factor };
}

/**
 * Checks a loadout. Errors make it unusable; the overload is a warning (allowed, slowed - see data/loadout.json overload).
 * options.owned (a Set or an array of part ids): a part not owned is an error too.
 */
export function validateLoadout(catalog, loadout, { owned = null } = {}) {
  const errors = [];
  const warnings = [];
  const ownedSet = owned ? (owned instanceof Set ? owned : new Set(owned)) : null;
  const faction = loadout?.faction;
  if (!catalog.factions[faction]) errors.push({ code: LOADOUT_ERROR.UNKNOWN_FACTION, slot: null });
  const parts = loadoutParts(catalog, loadout);
  for (const slot of LOADOUT_SLOTS) {
    const part = parts[slot];
    if (!part) { errors.push({ code: LOADOUT_ERROR.UNKNOWN_PART, slot }); continue; }
    if (part.section !== SLOT_SECTION[slot]) errors.push({ code: LOADOUT_ERROR.WRONG_SLOT, slot, part: part.id });
    else if (catalog.factions[faction] && !availableTo(part, faction)) errors.push({ code: LOADOUT_ERROR.WRONG_FACTION, slot, part: part.id });
    if (ownedSet && !ownedSet.has(part.id)) errors.push({ code: LOADOUT_ERROR.NOT_OWNED, slot, part: part.id });
  }
  if (parts.torso && parts.torso.section === 'torso') {
    for (const slot of ['armL', 'armR']) {
      const arm = parts[slot];
      if (arm && arm.section === 'arm' && !armFitsTorso(catalog, arm, parts.torso)) errors.push({ code: LOADOUT_ERROR.ARM_TOO_HEAVY, slot, part: arm.id });
    }
  }
  if (errors.length === 0) {
    const o = overloadOf(catalog, parts.legs, parts.torso, parts.armL, parts.armR);
    if (o.over) warnings.push({ code: LOADOUT_WARNING.OVERLOAD, factor: o.factor });
  }
  return { ok: errors.length === 0, errors, warnings };
}

/** Can this part go to this slot of the loadout? ({ ok, code }); owned as in validateLoadout; the rest of the loadout stays as it is */
export function canMount(catalog, loadout, slot, partIdValue, { owned = null } = {}) {
  const probe = { ...loadout, [slot]: partIdValue };
  const v = validateLoadout(catalog, probe, { owned });
  const own = v.errors.find((e) => e.slot === slot) ?? (slot === 'torso' ? v.errors.find((e) => e.code === LOADOUT_ERROR.ARM_TOO_HEAVY) : null);
  return own ? { ok: false, code: own.code } : { ok: true, code: null };
}

// ---------------------------------------------------------------------------------------------------------------- summary

const SUMMARY_DECIMALS = 100;
const r2 = (v) => Math.round(v * SUMMARY_DECIMALS) / SUMMARY_DECIMALS;

/**
 * The numbers the simulation will get for a loadout (see convert.js). null when a part of it is unknown / of the wrong section
 * (check with validateLoadout first). All values are plain numbers; weapons[i] = null for an empty mount.
 */
export function summarize(catalog, loadout) {
  const faction = catalog.factions[loadout?.faction];
  const parts = loadoutParts(catalog, loadout);
  if (!faction || LOADOUT_SLOTS.some((s) => !parts[s] || parts[s].section !== SLOT_SECTION[s])) return null;
  const { legs, torso, armL, armR } = parts;
  const C = catalog.config;
  const mod = faction.modifiers;
  const hp = (p) => Math.max(1, Math.round(p.baseHp * (1 + p.armorTerm * mod.armor) * mod.hp));
  const over = overloadOf(catalog, legs, torso, armL, armR);
  const speedRaw = 1 + (legs.speedModifier * torso.speedModifier - 1) * C.mobility.speedSpread;
  const speedFactor = clamp(speedRaw * mod.moveSpeed * over.factor, C.mobility.minFactor, Infinity);
  const turnRaw = 1 + (legs.turnSpeed / C.mobility.baselineTurn - 1) * C.mobility.turnSpread;
  const turnFactor = clamp(turnRaw * over.factor, C.mobility.minFactor, Infinity);
  const base = catalog.baseMech ?? {};
  const weaponOf = (arm) => {
    if (arm.weapon) {
      const def = catalog.weapons[arm.weapon.id];
      return { id: arm.weapon.id, type: arm.weapon.type, dps: r2(weaponDps(def)), range: def?.range ?? 0, optimalRange: def?.optimalRange ?? 0 };
    }
    const bash = catalog.weapons[LOADOUT_IDS.bashWeapon];
    return bash ? { id: LOADOUT_IDS.bashWeapon, type: C.bash.type, dps: r2(weaponDps(bash)), range: bash.range ?? 0, optimalRange: bash.optimalRange ?? 0, bash: true } : null;
  };
  const weapons = [weaponOf(armL), weaponOf(armR)];
  // shield arm (block C8, data/loadout.json armShield): an arm without any weapon splits its HP into the arm part and an
  // arm shield pool { hp, absorb } - the total stays the same (not counted twice), the simulation gets both
  const SH = C.armShield;
  const shieldOf = (arm, armHp) => {
    if (!SH?.enabled || arm.weapon || (arm.unusedWeapons?.length ?? 0) > 0) return null;
    const armor = ((arm.armor?.physical ?? 0) + (arm.armor?.energy ?? 0)) / 2;
    const shieldHp = Math.min(armHp - 1, Math.round(armHp * SH.hpShare));
    if (!(shieldHp > 0)) return null;
    // [C108] every workshop shield arm (Shield, EnergyShield, LaserShield: an arm without a Crew weapon) is raised with its
    // trigger (raise); only an RTS shield-bash arm (part.shieldArm, the physical Shield) can bash (bash, cmd.shieldBash)
    return { hp: shieldHp, absorb: r2(clamp(SH.absorbBase + (armor - SH.baselineArmor) * SH.perArmor, SH.absorbMin, SH.absorbMax)),
      raise: true, bash: !!arm.shieldArm };
  };
  const armLHp = hp(armL), armRHp = hp(armR);
  const armShields = [shieldOf(armL, armLHp), shieldOf(armR, armRHp)];
  const hpParts = { leftLeg: hp(legs), rightLeg: hp(legs), torso: hp(torso),
    leftArm: armLHp - (armShields[0]?.hp ?? 0), rightArm: armRHp - (armShields[1]?.hp ?? 0) };
  const shieldHp = (armShields[0]?.hp ?? 0) + (armShields[1]?.hp ?? 0);
  const hpTotal = Object.values(hpParts).reduce((a, b) => a + b, 0) + shieldHp;   // power counts the shields too
  const dps = r2(weapons.reduce((a, w) => a + (w ? w.dps : 0), 0));
  // [C83] passive part abilities (catalog part.abilities, Crew units) by slot; personal / area shield capacity also count
  // for the power (data/loadout.json abilities.power) - not in hpTotal (the HP row of the workshop stays the parts' HP)
  const abilities = [];
  for (const slot of LOADOUT_SLOTS) for (const a of parts[slot].abilities ?? []) abilities.push({ slot, ...a });
  const capOf = (type) => abilities.reduce((s, a) => s + (a.type === type && a.capacity > 0 ? a.capacity : 0), 0);
  const partShield = capOf('shield');
  const areaShield = capOf('areaShield');
  const AW = C.abilities?.power ?? {};
  const shieldPower = partShield * (AW.shieldWeight ?? 0) + areaShield * (AW.areaShieldWeight ?? 0);
  const power = Math.round(Math.sqrt((hpTotal + shieldPower) * (dps + C.power.dpsFloor)) * Math.sqrt(speedFactor) / C.power.divisor);
  const accelFactor = mod.acceleration;
  // [C83] hover legs (RTS mobility.strafe, PhotonJetLegs): side step share = strafeSpeedFactor, reverse = walk x
  // reverseSpeedFactor when faster than the base reverse, pivotTurnFactor for the simulation (block C84 turns with it)
  const hover = legs.hover ?? null;
  const walk = r2((base.walkSpeed ?? 0) * speedFactor);
  const baseReverse = r2((base.reverseSpeed ?? 0) * speedFactor);
  const reverse = hover ? Math.max(baseReverse, r2(walk * hover.reverseSpeedFactor)) : baseReverse;
  return {
    faction: loadout.faction,
    model: faction.model,
    modelIsFallback: faction.modelIsFallback,
    hp: hpParts,
    hpTotal,
    armShields,          // [left, right] = { hp, absorb } | null (block C8)
    shieldHp,            // sum of the arm shield HP (part of hpTotal)
    load: over.load, capacity: over.capacity, overloaded: over.over, overloadFactor: r2(over.factor),
    speedFactor: r2(speedFactor),
    walk,
    reverse,
    hover,               // [C83] { strafeSpeedFactor, reverseSpeedFactor, pivotTurnFactor } of hover legs, else null
    abilities,           // [C83] [{ slot, type, ... }] passive (and other) part abilities, Crew units
    partShield,          // [C83] personal shield capacity of all parts (HP)
    areaShield,          // [C83] area shield capacity (HP)
    sprint: r2((base.sprintSpeed ?? 0) * speedFactor),
    accel: r2((base.accel ?? 0) * accelFactor),
    brake: r2((base.brake ?? 0) * accelFactor),
    turnFactor: r2(turnFactor),
    turn: r2((base.legTurnRateDeg ?? 0) * turnFactor),
    cooling: r2(torso.cooling),
    weapons,
    // [C85] torso / legs slot weapons [torso, legs] (catalog part.auxWeapon, ids in catalog.weapons) | null each
    auxWeapons: [torso.auxWeapon ?? null, legs.auxWeapon ?? null],
    dps,
    range: weapons.reduce((m, w) => Math.max(m, w ? w.optimalRange : 0), 0),
    power,
    price: legs.price + torso.price + armL.price + armR.price,
  };
}

// ---------------------------------------------------------------------------------------------------------------- compare

/** Rows compared in the workshop: key (i18n loadout.stat.<key>), value of a summary, higher is better (+1) / lower (-1), unit */
export const COMPARE_ROWS = Object.freeze([
  { key: 'hp', get: (s) => s.hpTotal, good: 1, unit: '' },
  { key: 'walk', get: (s) => s.walk, good: 1, unit: 'm/s' },
  { key: 'turn', get: (s) => s.turn, good: 1, unit: '°/s' },
  { key: 'dps', get: (s) => s.dps, good: 1, unit: '' },
  { key: 'range', get: (s) => s.range, good: 1, unit: 'm' },
  { key: 'margin', get: (s) => s.capacity - s.load, good: 1, unit: '' },
  { key: 'power', get: (s) => s.power, good: 1, unit: '' },
]);

/**
 * [C15 fix] A percentage of the change means something only from a positive base: below this base (<= 0, e.g. a negative load
 * margin, or nearly 0) pct is null and the workshop shows the plain difference. Move to WORKSHOP_UI (config/loadout.js) when touched.
 */
const PERCENT_MIN_BASE = 1;
/** A change smaller than half the last shown decimal is "no change" (rows without a percentage) */
const NO_CHANGE = 0.5 * 10 ** -WORKSHOP_UI.statPrecision;

/**
 * Rows of the change from summary `a` (now) to `b` (with the candidate part): better = +1 green, -1 red, 0 unchanged.
 * pct = % change, or null when the base is not positive enough (PERCENT_MIN_BASE) - then only delta is meaningful.
 */
export function compareSummaries(a, b) {
  return COMPARE_ROWS.map((r) => {
    const va = r.get(a);
    const vb = r.get(b);
    const delta = vb - va;
    const pct = va >= PERCENT_MIN_BASE ? (delta / va) * WORKSHOP_UI.percentScale : null;
    const unchanged = pct !== null ? Math.abs(pct) < WORKSHOP_UI.compareEpsilon : Math.abs(delta) < NO_CHANGE;
    const better = unchanged ? 0 : Math.sign(delta) * r.good;
    return { key: r.key, a: va, b: vb, delta, pct, better, unit: r.unit };
  });
}

// ---------------------------------------------------------------------------------------------------------------- repair

/** Cheapest part of a section the faction can mount and the player owns (arms: prefer one with a weapon, lighter than maxMass) */
function fallbackPart(catalog, faction, section, ownedSet, maxMass = Infinity) {
  const candidates = partsFor(catalog, faction, section).filter((p) => (!ownedSet || ownedSet.has(p.id)) && p.mass <= maxMass);
  const armed = candidates.filter((p) => p.weapon);
  const pool = section === 'arm' && armed.length > 0 ? armed : candidates;
  return pool.length > 0 ? pool.slice().sort((a, b) => a.price - b.price || (a.id < b.id ? -1 : 1))[0] : null;
}

/**
 * A valid loadout built from (possibly broken or stale) data: unknown faction -> `fallbackFaction`; a slot whose part is
 * unknown, of the wrong section, not for the faction, not owned or too heavy for the torso is replaced by the cheapest owned
 * part that fits. null when the faction has no usable part for some slot.
 */
export function repairLoadout(catalog, data, owned = null, fallbackFaction = catalog.config.start.faction) {
  const ownedSet = owned ? (owned instanceof Set ? owned : new Set(owned)) : null;
  const faction = catalog.factions[data?.faction] ? data.faction : fallbackFaction;
  const ok = (id, slot) => {
    const p = getPart(catalog, id);
    return p && p.section === SLOT_SECTION[slot] && availableTo(p, faction) && (!ownedSet || ownedSet.has(p.id)) ? p : null;
  };
  const out = { faction };
  for (const slot of ['legs', 'torso']) {
    const p = ok(data?.[slot], slot) ?? fallbackPart(catalog, faction, SLOT_SECTION[slot], ownedSet);
    if (!p) return null;
    out[slot] = p.id;
  }
  const torso = getPart(catalog, out.torso);
  for (const slot of ['armL', 'armR']) {
    let p = ok(data?.[slot], slot);
    if (p && !armFitsTorso(catalog, p, torso)) p = null;
    p ??= fallbackPart(catalog, faction, 'arm', ownedSet, torso.mass * catalog.config.compat.armMassPerTorsoMass);
    if (!p) return null;
    out[slot] = p.id;
  }
  const cosmetics = cleanCosmeticsShape(data?.cosmetics);   // [C18] kept in form; the cosmetics catalog repairs them (src/cosmetics/loadout.js)
  if (cosmetics) out.cosmetics = cosmetics;
  return out;
}
