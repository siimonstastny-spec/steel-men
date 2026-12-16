// STEEL MEN: Crew - part catalog (block C6): the RTS parts (data/rts/stats.json `parts`, `races`, `rules`) turned into Crew parts.
// Pure and deterministic: no I/O, no DOM, no three.js, no random / time - the same input gives the same catalog on every peer
// (the network lobby, block C7, builds loadouts from it). Every conversion number comes from data/loadout.json.
//
//   const catalog = buildCatalog({ stats, loadout, balance, models });   // see data.js for loading the four files
//   catalog.parts['Basic.legs']          -> Part (below)
//   catalog.bySection.arm                -> parts of a section, sorted (tier, price, id)
//   partsFor(catalog, 'mars', 'arm')     -> arm parts the faction mars can mount (shared + exclusive)
//   catalog.weapons['w_GunMini']     -> derived simulation weapon (balance.weapons format)
//
// Part = { id, set, section, cost{ore,energy}, price, tier (number | {race: n}), factions (null = shared | ['mars', ...]),
//          rtsHp, armor{physical,energy}, mass, hp (crew HP before race modifiers), capacity, speedModifier, turnSpeed, cooling,
//          weapon: null | { id, type, rtsId, ratio, rangeRatio, dps }, unusedWeapons[], ownModel, modelFallback,
//          [C83] abilities: [{ type, ... }] (RTS abilities, Crew units - normalizeAbilities), shieldArm: { rtsId } | null
//          (an RTS shield-bash arm: no weapon in Crew, bash + C8 arm shield), hover: null | { strafeSpeedFactor,
//          reverseSpeedFactor, pivotTurnFactor } (RTS legs mobility.strafe),
//          [C85] auxWeapon: null | { id, rtsId, type, behavior, damage, burst, range, minRange, splash, cooldown, stopsToFire,
//          homing, stun, ammo } (torso / legs weapon -> slot weapon catalog.weapons[id], data/loadout.json auxWeapons) }
import { PART_ID_SEPARATOR, PART_SECTIONS, WEAPON_TYPES, LOADOUT_IDS } from '../config/loadout.js';

const num = (v, d) => (Number.isFinite(v) ? v : d);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const roundTo = (v, step) => Math.round(v / step) * step;

export const partId = (set, section) => `${set}${PART_ID_SEPARATOR}${section}`;

// ---------------------------------------------------------------------------------------------------------------- RTS data

/** RTS weapon with the defaults of stats.defaults.weapon filled in */
function rtsWeapon(raw, defaults) {
  const d = defaults ?? {};
  return {
    id: raw.id,
    class: raw.class ?? d.class ?? 'ranged',
    physical: num(raw.damage?.physical, num(d.damage?.physical, 0)),
    energy: num(raw.damage?.energy, num(d.damage?.energy, 0)),
    burst: num(raw.burst, num(d.burst, 1)),
    range: num(raw.range, num(d.range, 10)),
    attackTime: num(raw.attackTime, num(d.attackTime, 1.5)),
    cooldown: num(raw.cooldown, num(d.cooldown, 1)),
    shape: raw.projectileShape ?? d.projectileShape ?? '',
    splash: num(raw.splashRadius, num(d.splashRadius, 0)),
    // [C85] fields of the torso / legs weapons (deriveAuxWeapon; the arm weapons do not read them)
    minRange: num(raw.minRange, num(d.minRange, 0)),
    speed: num(raw.projectileSpeed, num(d.projectileSpeed, 0)),
    accuracy: num(raw.accuracy, num(d.accuracy, 1)),
    stopsToFire: (raw.stopsToFire ?? d.stopsToFire) === true,
    homing: raw.homing === true,
    pierce: raw.pierce && typeof raw.pierce === 'object' ? raw.pierce : null,
    effects: Array.isArray(raw.effects) ? raw.effects : [],
  };
}

/**
 * [C85] Slot behaviour of a torso / legs weapon (data/loadout.json auxWeapons.behaviors: the first matching rule wins;
 * conditions class, shapes, hitscan = no projectile speed), else the fallback
 */
function auxBehavior(w, C) {
  for (const r of C.behaviors ?? []) {
    if (r.class !== undefined && w.class !== r.class) continue;
    if (r.shapes !== undefined && !r.shapes.includes(w.shape)) continue;
    if (r.hitscan === true && w.speed > 0) continue;
    return r.behavior;
  }
  return C.fallbackBehavior;
}

/**
 * [C85] Simulation weapon of a torso / legs part (balance.weapons format + an `aux` record, src/sim/auxWeapons.js) from
 * its RTS weapon, by data/loadout.json auxWeapons: damage per hit = (physical + energy) x damageScale, range / minRange x
 * rangeScale, speed x speedScale, cooldown = (cooldown + attackTime) x cooldownScale, spread = (1 - accuracy) x
 * spreadPerMissDeg, splash x splashScale, stun = the RTS `stun` effect. type = the Crew weapon type of the arms' mapping
 * (sounds, damage bonus). Ammo is balance data (balance.auxWeapons.weapons.<rtsId>.ammo), only shown here.
 */
function deriveAuxWeapon(w, section, L, balance) {
  const C = L.auxWeapons;
  const baseId = mapWeaponType(w, L.weaponMapping);
  const type = balance.weapons[baseId]?.type ?? C.fallbackType;
  const behavior = auxBehavior(w, C);
  const range = round2(w.range * C.rangeScale);
  const speed = w.speed > 0 ? round2(w.speed * C.speedScale) : 0;
  const cooldown = round2((w.cooldown + w.attackTime) * C.cooldownScale);
  const stun = w.effects.find((e) => e?.type === C.stunEffect);
  const pierce = w.pierce ? { count: num(w.pierce.count, 0), damageFactor: num(w.pierce.damageFactor, 1),
    length: round2(num(w.pierce.length, 0) * C.rangeScale) } : null;
  const def = {
    type,
    playerUsable: false,          // not an arm weapon (arena weapon lists)
    damage: round2((w.physical + w.energy) * C.damageScale),
    damageKind: w.energy > w.physical ? 'energy' : 'physical',   // [C83] the larger damage part of the RTS weapon
    fireInterval: cooldown,
    projectileSpeed: speed,
    spreadDeg: round2((1 - clamp(w.accuracy, 0, 1)) * C.spreadPerMissDeg),
    heatPerShot: 0,
    range,
    optimalRange: range,
    magazine: 0,
    reloadTime: 0,
    aux: {
      slot: section,
      rtsId: w.id,
      behavior,
      burst: Math.max(1, Math.round(w.burst)),
      cooldown,
      minRange: round2(w.minRange * C.rangeScale),
      splash: round2(w.splash * C.splashScale),
      stopsToFire: w.stopsToFire,
      homing: w.homing,
      pierce,
      stun: stun ? num(stun.duration, 0) : 0,
    },
  };
  const ammo = balance.auxWeapons?.weapons?.[w.id]?.ammo ?? balance.auxWeapons?.ammoDefault ?? 0;
  return { def, type, behavior, ammo };
}

/** RTS damage per second of a weapon (physical + energy x energyWeight, burst, cycle = cooldown + attackTime x attackWeight) */
export function rtsDps(w, scale) {
  const cycle = Math.max(w.cooldown + w.attackTime * scale.attackWeight, Number.EPSILON);
  return ((w.physical + w.energy * scale.energyWeight) * Math.max(1, w.burst)) / cycle;
}

/** Crew weapon type of an RTS weapon: the first matching rule of loadout.weaponMapping, else its fallback */
export function mapWeaponType(w, mapping) {
  for (const r of mapping.rules) {
    if (r.class !== undefined && w.class !== r.class) continue;
    if (r.shapes !== undefined && !r.shapes.includes(w.shape)) continue;
    if (r.minBurst !== undefined && w.burst < r.minBurst) continue;
    if (r.energyDominant === true && !(w.energy > w.physical)) continue;
    if (r.noShape === true && w.shape) continue;
    if (WEAPON_TYPES.includes(r.type)) return r.type;
  }
  return mapping.fallback;
}

/** Sets / sections an RTS race owns exclusively: entries 'Set' (all sections) or 'Set:section' */
function exclusiveOwners(races) {
  const owners = new Map();    // 'Set' | 'Set:section' -> [race ids]
  for (const [id, race] of Object.entries(races ?? {})) {
    for (const entry of race.exclusive?.partSets ?? []) {
      if (!owners.has(entry)) owners.set(entry, []);
      owners.get(entry).push(id);
    }
  }
  return owners;
}

/** Derived simulation weapon: the balance.json weapon of `type` scaled by the part's RTS strength (see data/loadout.json weaponScale) */
function deriveWeapon(w, type, scale, base, reference) {
  const def = { ...base };
  const dps = rtsDps(w, scale);
  const refDps = reference ? rtsDps(reference, scale) : dps;
  const ratio = clamp(refDps > 0 ? dps / refDps : 1, scale.damageRatioMin, scale.damageRatioMax);
  const rangeRatio = clamp(reference && reference.range > 0 ? (w.range / reference.range) ** scale.rangeExponent : 1,
    scale.rangeRatioMin, scale.rangeRatioMax);
  const dmgKey = scale.damageField[type];
  const heatKey = scale.heatField[type];
  if (dmgKey && Number.isFinite(def[dmgKey])) def[dmgKey] = round2(def[dmgKey] * ratio);
  if (heatKey && Number.isFinite(def[heatKey])) def[heatKey] = round2(def[heatKey] * ratio ** scale.heatExponent);
  for (const k of scale.rangeFields) if (Number.isFinite(def[k])) def[k] = round2(def[k] * rangeRatio);
  def.type = base.type;
  return { def, ratio, rangeRatio, dps };
}

const round2 = (v) => Math.round(v * 100) / 100;

/**
 * [C121] Hit types of the melee variants of an arm set (RTS stats rules.anim: rig.<set>.arm.melee = family,
 * meleeHitTypes.<family> = ['single' | 'sweep' | ...]); a copy, or null (not melee / no family / no list)
 */
function meleeHitTypesOf(stats, set, type) {
  if (type !== 'melee') return null;
  const A = stats?.rules?.anim;
  const fam = A?.rig?.[set]?.arm?.melee;   // as MechAnimatorV2 (no family: it plays fist = the balance list)
  const list = fam ? A?.meleeHitTypes?.[fam] : null;
  return Array.isArray(list) && list.length > 0 ? list.slice() : null;
}

// ---------------------------------------------------------------------------------------------------------------- [C83] abilities

/**
 * [C83] RTS abilities of a part (`abilities`: an object or a list) as a list of plain objects in Crew units
 * (data/loadout.json abilities): capacity / regenPerSecond / hpPerSecond x slotScale of the section x the scale, radius
 * x radiusScale, evasion value / deflect chance / damageBonus x their scales. Unknown types are kept as they are (block
 * C86 reads them), never a warning. Every entry is a copy (the RTS data stays untouched).
 */
export function normalizeAbilities(raw, section, L) {
  const list = Array.isArray(raw) ? raw : (raw && typeof raw === 'object' ? [raw] : []);
  const A = L.abilities ?? {};
  const slot = num(L.hp?.slotScale?.[section], 1);
  const hpScale = (k) => slot * num(A[k], 1);
  const out = [];
  for (const a of list) {
    if (!a || typeof a !== 'object' || typeof a.type !== 'string') continue;
    const c = JSON.parse(JSON.stringify(a));
    if (Number.isFinite(c.capacity) && (c.type === 'shield' || c.type === 'areaShield')) c.capacity = round2(c.capacity * hpScale('capacityScale'));
    if (Number.isFinite(c.regenPerSecond)) c.regenPerSecond = round2(c.regenPerSecond * hpScale('regenScale'));
    if (Number.isFinite(c.hpPerSecond)) c.hpPerSecond = round2(c.hpPerSecond * hpScale('repairScale'));
    if (Number.isFinite(c.radius) && c.type === 'areaShield') c.radius = round2(c.radius * num(A.radiusScale, 1));
    if (c.type === 'evasion' && Number.isFinite(c.value)) c.value = round2(c.value * num(A.evasionScale, 1));
    if (c.type === 'deflect' && Number.isFinite(c.chance)) c.chance = round2(c.chance * num(A.deflectScale, 1));
    if (c.type === 'damageBonus' && Number.isFinite(c.multiplier)) c.multiplier = round2(1 + (c.multiplier - 1) * num(A.bonusScale, 1));
    activeUnits(c, A.active);   // [C86] flight / hopRun / charge / detection: RTS units -> m, m/s, Crew damage
    out.push(c);
  }
  return out;
}

/**
 * [C86] An active ability record (a copy) in Crew units by data/loadout.json abilities.active: flight range x rangeScale,
 * speed x speedScale, height x heightScale; hopRun range x hopRangeScale, height x heightScale; charge range x rangeScale,
 * hitDamage x damageScale; detection radius x rangeScale. Other types (cloak: seconds only) stay as they are. No section =
 * RTS numbers unchanged.
 */
function activeUnits(c, S) {
  if (!S || typeof S !== 'object') return;
  const sc = (k, f) => { if (Number.isFinite(c[k])) c[k] = round2(c[k] * num(S[f], 1)); };
  if (c.type === 'flight') { sc('range', 'rangeScale'); sc('speed', 'speedScale'); sc('height', 'heightScale'); }
  else if (c.type === 'hopRun') { sc('range', 'hopRangeScale'); sc('height', 'heightScale'); }
  else if (c.type === 'charge') {
    sc('range', 'rangeScale');
    const h = c.hitDamage;
    if (h && typeof h === 'object') for (const k of Object.keys(h)) if (Number.isFinite(h[k])) h[k] = round2(h[k] * num(S.damageScale, 1));
  } else if (c.type === 'detection') sc('radius', 'rangeScale');
}

/**
 * [C83] Hover legs of the RTS (legs mobility.strafe: true): the factors Crew uses, else null. A missing
 * strafeSpeedFactor = null (convert.js keeps the base strafeSpeedShare; 1 would mean a side step at full walk speed);
 * the reverse / pivot factors default to the neutral 1.
 */
function hoverOf(mobility) {
  if (mobility?.strafe !== true) return null;
  return {
    strafeSpeedFactor: Number.isFinite(mobility.strafeSpeedFactor) ? mobility.strafeSpeedFactor : null,
    reverseSpeedFactor: num(mobility.reverseSpeedFactor, 1),
    pivotTurnFactor: num(mobility.pivotTurnFactor, 1),
  };
}

/**
 * [C83] Is this arm an RTS shield-bash arm (data/loadout.json bash.shieldArm)? Its only weapon has the rule's class and
 * the part carries an ability of the rule's types. Crew drops that weapon: the arm bashes and keeps its C8 arm shield.
 */
function isShieldArm(list, abilities, rule) {
  if (!rule || list.length !== 1 || list[0].class !== rule.weaponClass) return false;
  const types = Array.isArray(rule.abilityTypes) ? rule.abilityTypes : [];
  return abilities.some((a) => types.includes(a.type));
}

// ---------------------------------------------------------------------------------------------------------------- catalog

/**
 * @param {object} input
 * @param {object} input.stats    data/rts/stats.json (parts, races, rules, defaults)
 * @param {object} input.loadout  data/loadout.json
 * @param {object} input.balance  data/balance.json (template weapons: balance.weapons)
 * @param {object} [input.models] data/models.json (mechTypes: which model types exist; without it every faction model is trusted)
 * @returns the catalog (see the header)
 */
export function buildCatalog({ stats, loadout, balance, models = null }) {
  if (!stats?.parts || !loadout || !balance?.weapons) throw new Error('catalog: stats.parts, loadout and balance.weapons are required');
  const L = loadout;
  const rules = stats.rules ?? {};
  const armorScale = num(rules.armorScale, 100);
  const costMod = num(rules.mechModifiers?.cost, 1);
  const defPart = stats.defaults?.part ?? {};
  const defWeapon = stats.defaults?.weapon ?? {};
  const owners = exclusiveOwners(stats.races);
  const modelTypes = models?.mechTypes ? new Set(Object.keys(models.mechTypes)) : null;
  const warnings = [];

  // factions
  const factions = {};
  for (const [id, race] of Object.entries(stats.races ?? {})) {   // [FN1] id = planet id (earth, mars ...)
    const mapped = L.factions?.[id]?.model;
    const model = mapped && (!modelTypes || modelTypes.has(mapped)) ? mapped : L.fallbackModel;
    // faction multipliers come from loadout.json only (Crew keeps its own copy, never race.modifiers of the RTS data)
    const own = L.factions?.[id]?.modifiers;
    if (!own) warnings.push(`faction ${id}: no modifiers in loadout.json (neutral 1 used)`);
    factions[id] = {
      id,
      name: race.name ?? id,
      model,
      modelIsFallback: L.factions?.[id]?.fallback === true || model !== mapped,   // drawn with another race's model
      modifiers: { hp: 1, armor: 1, moveSpeed: 1, acceleration: 1, ...(own ?? {}) },
      neon: race.uiColor?.neon ?? '#ffffff',
      startArm: race.startArm ?? null,
    };
  }

  // reference weapons of the types (RTS strength 1.0 of a type)
  const refs = {};
  for (const [type, refId] of Object.entries(L.weaponScale.references)) {
    const [set, section] = refId.split(PART_ID_SEPARATOR);
    const raw = stats.parts[set]?.[section]?.weapons?.[0];
    refs[type] = raw ? rtsWeapon(raw, defWeapon) : null;
    if (!raw) warnings.push(`reference weapon ${refId} of "${type}" not found`);
  }

  const parts = {};
  const weapons = {};
  for (const [set, sections] of Object.entries(stats.parts)) {
    for (const section of PART_SECTIONS) {
      const raw = sections?.[section];
      if (!raw || raw.buildable === false) continue;
      const id = partId(set, section);
      const cost = { ore: num(raw.cost?.ore, num(defPart.cost?.ore, 0)), energy: num(raw.cost?.energy, num(defPart.cost?.energy, 0)) };
      const armor = {
        physical: num(raw.armor?.physical, num(defPart.armor?.physical, 0)),
        energy: num(raw.armor?.energy, num(defPart.armor?.energy, 0)),
      };
      const rtsHp = num(raw.hp, num(defPart.hp, 100));
      const slotScale = num(L.hp.slotScale[section], 1);
      const armorTerm = ((armor.physical + armor.energy) / 2 / armorScale) * L.hp.armorWeight;
      const price = Math.max(L.economy.minPrice, roundTo(
        (cost.ore * L.economy.creditsPerOre + cost.energy * L.economy.creditsPerEnergy) * costMod, L.economy.priceRound));
      const entryAll = owners.get(set);
      const entrySection = owners.get(`${set}:${section}`);
      const exclusive = [...(entryAll ?? []), ...(entrySection ?? [])];
      const part = {
        id, set, section, cost, price,
        tier: raw.requiresTier ?? 1,
        factions: exclusive.length > 0 ? exclusive.slice().sort() : null,
        rtsHp, armor,
        mass: num(raw.mass, num(defPart.mass, 20)),
        hp: rtsHp * (1 + armorTerm) * slotScale,        // before race modifiers
        baseHp: rtsHp * slotScale,                       // without the armour term (the race armour modifier scales that term)
        armorTerm,
        capacity: section === 'legs' ? num(raw.loadCapacity, 0) : 0,
        speedModifier: num(raw.mobility?.speedModifier, 1),
        turnSpeed: num(raw.mobility?.turnSpeed, L.mobility.baselineTurn),
        cooling: section === 'torso'
          ? clamp(1 + (armor.energy - L.cooling.baselineEnergyArmor) * L.cooling.perEnergyArmor, L.cooling.min, L.cooling.max)
          : 1,
        weapon: null,
        auxWeapon: null,   // [C85] torso / legs slot weapon (deriveAuxWeapon summary; the def is catalog.weapons[id])
        unusedWeapons: [],
        ownModel: typeof raw.model === 'string' && raw.model !== '',
        modelFallback: !(typeof raw.model === 'string' && raw.model !== ''),
        abilities: normalizeAbilities(raw.abilities, section, L),   // [C83]
        shieldArm: null,                                             // [C83]
        hover: section === 'legs' ? hoverOf(raw.mobility) : null,    // [C83]
      };
      const list = (raw.weapons ?? []).map((w) => rtsWeapon(w, defWeapon));
      if (section === 'arm' && isShieldArm(list, part.abilities, L.bash?.shieldArm)) {
        part.shieldArm = { rtsId: list[0].id };   // [C83] shield bash -> the Crew bash, the arm shield stays
      } else if (section === 'arm' && list.length > 0) {
        const w = list[0];
        const type = mapWeaponType(w, L.weaponMapping);
        const base = balance.weapons[type];
        if (base) {
          const d = deriveWeapon(w, type, L.weaponScale, base, refs[type]);
          const wid = `${LOADOUT_IDS.weaponPrefix}${set}`;
          d.def.damageKind = w.energy > w.physical ? 'energy' : 'physical';   // [C83] the larger damage part of the RTS weapon
          // [C121] melee: hit type per attack variant of the arm's family (RTS rules.anim.rig.<set>.arm.melee ->
          // rules.anim.meleeHitTypes, same order as the animator's clips); no family = the balance weapon's list
          const hitTypes = meleeHitTypesOf(stats, set, type);
          if (hitTypes) d.def.variantHitTypes = hitTypes;
          weapons[wid] = d.def;
          part.weapon = { id: wid, type, rtsId: w.id, ratio: round2(d.ratio), rangeRatio: round2(d.rangeRatio), dps: round2(weaponDps(d.def)) };
        } else {
          warnings.push(`${id}: no balance weapon "${type}"`);
        }
      } else if (list.length > 0 && section !== 'arm' && L.auxWeapons) {
        // [C85] the torso / legs weapon (the first one) becomes the part's slot weapon; further ones stay unused
        const a = deriveAuxWeapon(list[0], section, L, balance);
        const wid = `${L.auxWeapons.idPrefix}${set}_${section}`;
        weapons[wid] = a.def;
        part.auxWeapon = { id: wid, rtsId: list[0].id, type: a.type, behavior: a.behavior, damage: a.def.damage,
          burst: a.def.aux.burst, range: a.def.range, minRange: a.def.aux.minRange, splash: a.def.aux.splash,
          cooldown: a.def.aux.cooldown, stopsToFire: a.def.aux.stopsToFire, homing: a.def.aux.homing,
          stun: a.def.aux.stun, ammo: a.ammo };
        part.unusedWeapons = list.slice(1).map((w) => ({ rtsId: w.id, type: mapWeaponType(w, L.weaponMapping) }));
      } else if (list.length > 0) {
        part.unusedWeapons = list.map((w) => ({ rtsId: w.id, type: mapWeaponType(w, L.weaponMapping) }));
      }
      parts[id] = part;
    }
  }

  // bash weapon of arms without a weapon (shields)
  if (L.bash?.enabled && balance.weapons[L.bash.type]) {
    const b = { ...balance.weapons[L.bash.type] };
    const dmgKey = L.weaponScale.damageField[L.bash.type];
    if (dmgKey && Number.isFinite(b[dmgKey])) b[dmgKey] = round2(b[dmgKey] * L.bash.damageShare);
    weapons[LOADOUT_IDS.bashWeapon] = b;
  }

  const bySection = { legs: [], torso: [], arm: [] };
  for (const p of Object.values(parts)) bySection[p.section].push(p);
  const byTier = (p) => minTier(p, L.tiers.start);
  for (const list of Object.values(bySection)) {
    list.sort((a, b) => byTier(a) - byTier(b) || a.price - b.price || (a.id < b.id ? -1 : 1));
  }

  return {
    version: L.version,
    parts, bySection, factions,
    factionIds: Object.keys(factions),
    weapons,                                  // derived simulation weapons: id -> balance.weapons entry
    rules: {
      armorScale,
      mechModifiers: rules.mechModifiers ?? {},
      overloadMinSpeedFactor: num(rules.overload?.minSpeedFactor, 0.4),
      // [C83] ability rules of the RTS (rules.combat), fallbacks in data/loadout.json abilities.rules
      guardMinFactor: num(rules.combat?.guardMinFactor, num(L.abilities?.rules?.guardMinFactor, 0)),
      deflectMaxChance: num(rules.combat?.deflect?.maxChance, num(L.abilities?.rules?.deflectMaxChance, 1)),
      reflectDamageFactor: num(rules.combat?.deflect?.reflectDamageFactor, num(L.abilities?.rules?.reflectDamageFactor, 1)),
    },
    config: L,
    baseMech: balance.mechs?.[L.baseMech] ?? null,
    baseMechId: L.baseMech,
    balanceWeapons: balance.weapons,
    modelTypes: modelTypes ? [...modelTypes] : null,
    warnings,
  };
}

// ---------------------------------------------------------------------------------------------------------------- queries

/** Damage per second of a simulation weapon definition (laser: dps; the others: damage per fire interval) */
export function weaponDps(def) {
  if (!def) return 0;
  if (Number.isFinite(def.dps)) return def.dps;
  return Number.isFinite(def.damage) && def.fireInterval > 0 ? def.damage / def.fireInterval : 0;
}

/** Lowest tier at which any faction can buy the part (tier may be a number or a map per race id) */
export function minTier(part, fallback = 1) {
  const t = part.tier;
  if (typeof t === 'number') return t;
  const values = t && typeof t === 'object' ? Object.values(t).filter(Number.isFinite) : [];
  return values.length > 0 ? Math.min(...values) : fallback;
}

/** Tier the part needs for a faction (a map without that race: the highest of the map) */
export function tierFor(part, faction) {
  const t = part.tier;
  if (typeof t === 'number') return t;
  if (t && typeof t === 'object') {
    if (Number.isFinite(t[faction])) return t[faction];
    const values = Object.values(t).filter(Number.isFinite);
    if (values.length > 0) return Math.max(...values);
  }
  return 1;
}

/** Can the faction mount the part (shared parts: every faction; exclusive: the owners) */
export const availableTo = (part, faction) => part.factions === null || part.factions.includes(faction);

/** Parts of a section (legs | torso | arm) a faction can mount, sorted (tier, price, id) */
export const partsFor = (catalog, faction, section) => catalog.bySection[section].filter((p) => availableTo(p, faction));

/** Part by id or null */
export const getPart = (catalog, id) => (typeof id === 'string' ? (catalog.parts[id] ?? null) : null);

/**
 * [C14] Start kit of a new pilot of the faction (data/loadout.json `start`): { faction, owned: [part ids], loadout, arms: { melee,
 * ranged } }. owned = the parts of every faction + the two weapon arms of the faction; loadout = start legs / torso with the
 * faction's arms in start.armSlots. Unknown faction = the default faction; unknown part ids are left out of `owned`.
 */
export function startKit(catalog, faction) {
  const s = catalog.config.start;
  const f = catalog.factions[faction] ? faction : s.faction;
  const arms = s.byFaction?.[f] ?? {};
  const loadout = { faction: f, legs: s.loadout.legs, torso: s.loadout.torso, armL: s.loadout.armL, armR: s.loadout.armR };
  for (const [role, slot] of Object.entries(s.armSlots ?? {})) if (typeof arms[role] === 'string') loadout[slot] = arms[role];
  const owned = [...new Set([...s.owned, ...Object.values(arms)])].filter((id) => getPart(catalog, id));
  return { faction: f, owned, loadout, arms };
}

/** RTS model type drawn for a faction (data/models.json mechTypes id) */
export const modelTypeOf = (catalog, faction) => catalog.factions[faction]?.model ?? catalog.config.fallbackModel;
