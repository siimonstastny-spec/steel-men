// Steel Men AI – data of the computer player (data/ai/*.json) and "roles": generic names (@power, @crew…) that are
// resolved from stats.json for a race, so neither the code nor the data name factions or race-specific buildings.
import { getStats, loadStats, canProduce } from '../data/Stats.js';
import { AI, AIR } from '../config.js';

const FILES = ['difficulty', 'buildOrders', 'armies', 'defense', 'research'];
let dataPromise = null;

/** Loads data/ai/*.json once: { difficulty, buildOrders, armies, defense } */
export function loadAiData() {
  dataPromise ??= Promise.all([
    loadStats(),
    ...FILES.map((name) => fetch(`${AI.dataPath}${name}.json`).then((res) => {
      if (!res.ok) throw new Error(`AI data ${name}.json: HTTP ${res.status}`);
      return res.json();
    })),
  ]).then(([, ...files]) => Object.fromEntries(FILES.map((name, i) => [name, files[i]])));
  return dataPromise;
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
/** Recursive merge of plain objects (arrays and values are replaced) */
export function merge(base, extra) {
  const out = { ...base };
  for (const [k, v] of Object.entries(extra ?? {})) out[k] = isObject(v) && isObject(out[k]) ? merge(out[k], v) : v;
  return out;
}

/** Difficulty settings (unknown id → 'normal') */
export function difficultyOf(data, id) {
  const all = data.difficulty;
  return { id: all[id] ? id : 'normal', ...(all[id] ?? all.normal) };
}

/** Build order list for a race and a build order name */
export function buildOrderOf(data, race, name) {
  const b = data.buildOrders;
  return b.races?.[race]?.[name] ?? b.default?.[name] ?? b.default?.normal ?? [];
}

/** Army settings with the race override merged in */
export function armiesOf(data, race) {
  return merge(data.armies.default, data.armies.races?.[race]);
}

/** Defence plan by name */
export function defensePlanOf(data, name) {
  return data.defense[name] ?? data.defense.none ?? { items: [] };
}

/** Research plan by name (research.json); { enabled: false } when missing */
export function researchPlanOf(data, name) {
  return data.research?.[name] ?? data.research?.none ?? { enabled: false };
}

// ---------- research roles ----------

const asList = (v) => (v === undefined || v === null ? [] : [].concat(v));

/**
 * Roles of a research from its stats.json effects (research.json _doc): a Set of
 * 'unlock' | 'weapons' | 'armor' | 'vehicles' | 'mobility' | 'repair' | 'economy' | 'crew' | 'salvage'.
 * `unlocks` = world.research.unlocksOf(id) (items it unlocks). Pending effects do not count.
 */
export function researchRolesOf(def, unlocks = []) {
  const roles = new Set();
  if (unlocks.length) roles.add('unlock');
  for (const e of def?.effects ?? []) {
    if (e.pending) continue;
    if (e.type === 'unlock') { roles.add('unlock'); continue; }
    if (e.type === 'rule') {
      const path = String(e.path ?? '');
      if (path.startsWith('repair.')) roles.add('repair');
      else if (path.startsWith('crew.')) roles.add('crew');
      else if (path.startsWith('salvage')) roles.add('salvage');
      else if (path.startsWith('combat.')) roles.add('armor');
      continue;
    }
    if (e.type !== 'modify') continue;
    const cat = e.target?.category;
    const stat = String(e.stat ?? '');
    if (cat === 'weapon') roles.add('weapons');
    else if (cat === 'ability' && asList(e.target.abilityType).includes('harvest')) roles.add('economy');
    else if (cat === 'crew') roles.add('crew');
    else if (cat === 'vehicle') roles.add('vehicles');
    else if (stat.startsWith('mobility.')) roles.add('mobility');
    else if (cat === 'part' && (stat === 'hp' || stat.startsWith('armor.'))) roles.add('armor');
  }
  return roles;
}

/**
 * Weapon effects of a research only help when the team uses that weapon: does any effect target one of these
 * classes / weapon ids? (effects without a class / id filter help every weapon)
 */
export function researchFitsWeapons(def, classes, ids) {
  const weaponEffects = (def?.effects ?? []).filter((e) => !e.pending && e.type === 'modify' && e.target?.category === 'weapon');
  if (!weaponEffects.length) return true;
  return weaponEffects.some((e) => {
    const cls = asList(e.target.weaponClass);
    const wid = asList(e.target.weaponId);
    if (!cls.length && !wid.length) return true;
    return cls.some((c) => classes.has(c)) || wid.some((w) => ids.has(w));
  });
}

// ---------- roles ----------

const crewProducedAt = () => [].concat(getStats().crew?.producedAt ?? []);
const weaponsOf = (s) => s.weapons ?? [];
const abilityOf = (s, type) => (s.abilities ?? []).some((a) => a.type === type);
/** [R3] Flying unit (stats mobility.movementType) */
export const isAirStats = (v) => v?.mobility?.movementType === AIR.movementType;
/** [R3] Does a weapon definition hit aircraft (targets "air")? */
export const hitsAir = (w) => (w?.targets ?? []).includes('air');
/** [R3] Does a structure id produce flying vehicles (some vehicle with producedAt = id flies)? */
function makesAircraft(id) {
  return Object.values(getStats().vehicles ?? {}).some((v) => isAirStats(v) && [].concat(v.producedAt ?? []).includes(id));
}

/** Predicates of structure roles (raw stats.json entries) */
export const STRUCTURE_ROLES = {
  power: (s) => (s.income?.energy ?? 0) > 0 && !s.hq,
  supply: (s) => (s.supplyProvided ?? 0) > 0 && !s.hq,
  crew: (s, id) => (s.produces ?? []).includes('crew') && crewProducedAt().includes(id),
  parts: (s) => (s.produces ?? []).includes('part'),
  assembly: (s) => (s.produces ?? []).includes('mech'),
  // [R3 / N7-7] ground vehicle factory only – a hangar also produces "vehicle" but makes aircraft
  vehicles: (s, id) => (s.produces ?? []).includes('vehicle') && !makesAircraft(id),
  aircraft: (s, id) => (s.produces ?? []).includes('vehicle') && makesAircraft(id),
  research: (s) => (s.produces ?? []).includes('research'),
  storage: (s) => (s.storage?.energy ?? 0) > 0,
  tower: (s) => weaponsOf(s).length > 0 && !s.placement,
  antiAir: (s) => !s.placement && weaponsOf(s).some(hitsAir), // [R3] tower that shoots aircraft
  wallPost: (s) => s.placement === 'wall',
  turret: (s) => s.placement === 'post',
  hq: (s) => Boolean(s.hq),
  // [H5] building that produces ore endlessly (oreDeepExtractor, stats.deepExtraction); placed like other buildings
  deepMining: (s) => Boolean(s.deepExtraction),
  // [A9-F4b] advanced buildings (src/ai/managers/Tech.js), by their stats blocks
  airDefense: (s) => !s.placement && weaponsOf(s).length > 0 && weaponsOf(s).every(airOnly), // AA tower (not the dual flak)
  attackAura: (s) => s.aura?.type === AURA.attack,
  defenseAura: (s) => s.aura?.type === AURA.defense,
  reconAura: (s) => s.aura?.type === AURA.recon,
  buildAura: (s) => s.aura?.type === AURA.build,
  detector: (s) => abilityOf(s, 'detection') && !s.aura, // detection tower (the recon enhancer is reconAura)
  watchPost: (s, id) => isWatchPost(s, id),
  archeology: (s) => Boolean(s.archeology),
  superweapon: (s) => Boolean(s.superweapon),
};

/** [A9-F4b] aura types of the enhancers (stats.json structures[*].aura.type, src/game/Auras.js) */
const AURA = { attack: 'damageDealt', defense: 'damageTaken', recon: 'sightRange', build: 'construction' };
/** [A9-F4b] a weapon that shoots aircraft only */
const airOnly = (w) => hitsAir(w) && !(w.targets ?? []).includes('ground');

/** [A9-F4b] Buildings the research tiers need (rules.research.tiers[*].requiresStructures): advanced research facility… */
export function tierStructures() {
  const tiers = getStats().rules?.research?.tiers ?? null;
  if (tierCache.tiers === tiers && tierCache.ids) return tierCache.ids; // stats do not change within a match
  const out = new Set();
  for (const rule of Object.values(tiers ?? {})) for (const id of rule.requiresStructures ?? []) out.add(id);
  tierCache.tiers = tiers;
  tierCache.ids = out;
  return out;
}
const tierCache = { tiers: null, ids: null };

/**
 * [A9-F4b] Unarmed watch post (imaging pole): it only sees (sightRange) – no weapons, production, income, energy use,
 * aura, abilities, storage, supply, placement… and it is no research tier building.
 */
function isWatchPost(s, id) {
  if (!((s.sightRange ?? 0) > 0) || weaponsOf(s).length || (s.produces ?? []).length || s.income || s.energyUse) return false;
  if (s.aura || (s.abilities ?? []).length || s.storage || s.supplyProvided || s.hq || s.deepExtraction) return false;
  if (s.superweapon || s.archeology || s.placement || s.wallSegment || s.mountOn) return false;
  return !tierStructures().has(id);
}

/** Predicates of vehicle roles */
export const VEHICLE_ROLES = {
  harvester: (v) => abilityOf(v, 'harvest'),
  builder: (v) => abilityOf(v, 'construct'),
  combatVehicle: (v) => weaponsOf(v).length > 0 && !isAirStats(v),
  aircraft: (v) => weaponsOf(v).length > 0 && isAirStats(v), // [R3]
};

const costOf = (s) => (s.cost?.ore ?? 0) + (s.cost?.energy ?? 0);

/** Structure ids this race may build (buildable, faction / research allowed), data order */
export function buildableStructures(race, unlocks) {
  return Object.entries(getStats().structures ?? {})
    .filter(([id, s]) => s.buildable !== false && canProduce(race, 'structures', id, unlocks))
    .map(([id]) => id);
}

/** Vehicle ids this race may produce */
export function producibleVehicles(race, unlocks) {
  return Object.entries(getStats().vehicles ?? {})
    .filter(([id, v]) => v.buildable !== false && canProduce(race, 'vehicles', id, unlocks))
    .map(([id]) => id);
}

const isRole = (value) => typeof value === 'string' && value.startsWith('@');
const roleName = (value) => value.slice(1);

/** Does a structure id answer a role / id? ('@power' or 'solarPanel') */
export function structureMatches(value, id) {
  if (!isRole(value)) return value === id;
  const s = getStats().structures?.[id];
  const pred = STRUCTURE_ROLES[roleName(value)];
  return Boolean(s && pred && pred(s, id));
}

/** Does a vehicle id answer a role / id? */
export function vehicleMatches(value, id) {
  if (!isRole(value)) return value === id;
  const v = getStats().vehicles?.[id];
  const pred = VEHICLE_ROLES[roleName(value)];
  return Boolean(v && pred && pred(v, id));
}

/**
 * Structure id to build for a role (cheapest buildable candidate, data order on ties) or a literal id when the race
 * may build it. null = nothing fits this race.
 */
export function resolveStructure(value, race, unlocks) {
  const ids = buildableStructures(race, unlocks);
  if (!isRole(value)) return ids.includes(value) ? value : null;
  const all = getStats().structures;
  const fits = ids.filter((id) => structureMatches(value, id));
  fits.sort((a, b) => costOf(all[a]) - costOf(all[b]));
  return fits[0] ?? null;
}

/** All vehicle ids answering a role / id for this race */
export function resolveVehicles(value, race, unlocks) {
  return producibleVehicles(race, unlocks).filter((id) => vehicleMatches(value, id));
}

/** Cheapest vehicle answering a role / id, or null */
export function resolveVehicle(value, race, unlocks) {
  const all = getStats().vehicles;
  const fits = resolveVehicles(value, race, unlocks);
  fits.sort((a, b) => costOf(all[a]) - costOf(all[b]));
  return fits[0] ?? null;
}

/** Does the race get its whole population at the start (no supply buildings needed)? */
export function fullPopulation(race) {
  return Boolean(getStats().races?.[race]?.population?.fullFromStart);
}

// ---------- [P2711-W4] attack plan, phase 1 (docs/roadmap/ai-rework.md, docs/notes/p2711-w4.md) ----------

/**
 * Attack timing, raids, waves and reinforcements by difficulty (src/ai/AttackPlan.js, managers/Reinforce.js).
 * Times in sim seconds. Replaces difficulty.attack firstWaveAt / minWave / waveGrowth / maxWave / strengthRatio /
 * maxWait and difficulty.squads.harass; the rest of difficulty.attack (gatherFraction, retreatRatio, scoutFirst,
 * intelFresh, reconWait, guessBase) still applies.
 *   firstAttack [min, max]  – first wave not before a time drawn once from ai.rng in this range
 *   raid    – harass with the cheapest combat vehicles before the army: `vehicles` are wanted from
 *             firstAttack − lead − prepare, the raid leaves at firstAttack − lead once `vehicles` (at least minVehicles)
 *             stand at home; it hunts enemy trucks (else known buildings' deposits, else the likely enemy start),
 *             retreats below retreatRatio of its start strength, a new raid after cooldown s
 *   wave    – first = units of the first wave; after a lost wave (destroyed / retreated) the next one is `growth`
 *             bigger, up to max; a wave leaves only cooldown s after the last one ended; assumedInterval = s per wave
 *             assumed when the AI takes over a game in progress (Resume)
 *   allIn   – population used ≥ popShare × the team's population limit (rules / menu max; buildings cap when there
 *             is no max) and at least minUnits army units: the wave takes every army unit (no home guard, no size cap)
 *   reinforce – an own unit outside the base (farther than AI.baseRadius from the HQ) loses HP: after
 *             difficulty.reactionDelay s, share × home units (at least min, at most max, nearest first) attack-move
 *             there; they come back after calmSeconds without a hit, a new group only after cooldown s
 *   supply  – request the supply drop (W3 requestSupply) when canRequestSupply says ok, checked every checkSeconds
 */
export const ATTACK_PLAN = {
  easy: {
    firstAttack: [1800, 2100],
    raid: { enabled: true, vehicles: 2, minVehicles: 2, lead: 300, prepare: 120, cooldown: 240, retreatRatio: 0.5 },
    wave: { first: 2, growth: 1, max: 8, cooldown: 90, assumedInterval: 420 },
    allIn: { popShare: 0.95, minUnits: 4 },
    reinforce: { enabled: true, share: 0.3, min: 1, max: 3, cooldown: 60, calmSeconds: 10 },
    supply: { enabled: true, checkSeconds: 10 },
  },
  normal: {
    firstAttack: [1200, 1500],
    raid: { enabled: true, vehicles: 3, minVehicles: 2, lead: 300, prepare: 120, cooldown: 180, retreatRatio: 0.5 },
    wave: { first: 3, growth: 1, max: 12, cooldown: 60, assumedInterval: 300 },
    allIn: { popShare: 0.95, minUnits: 6 },
    reinforce: { enabled: true, share: 0.5, min: 2, max: 6, cooldown: 40, calmSeconds: 10 },
    supply: { enabled: true, checkSeconds: 5 },
  },
  hard: {
    firstAttack: [600, 900],
    raid: { enabled: true, vehicles: 4, minVehicles: 3, lead: 240, prepare: 120, cooldown: 90, retreatRatio: 0.5 },
    wave: { first: 5, growth: 2, max: 16, cooldown: 30, assumedInterval: 240 },
    allIn: { popShare: 0.95, minUnits: 8 },
    reinforce: { enabled: true, share: 0.7, min: 2, max: 10, cooldown: 20, calmSeconds: 8 },
    supply: { enabled: true, checkSeconds: 3 },
  },
};

/** Attack plan of a difficulty id (unknown → normal) */
export function attackPlanOf(id) {
  return ATTACK_PLAN[id] ?? ATTACK_PLAN.normal;
}

/** Interval (s, × difficulty.thinkScale) of the Reinforce manager (posts reinforcements, requests supply) */
export const REINFORCE_INTERVAL = 1;
/** Own HP lost between two Reinforce scans below this counts as no hit (regeneration / rounding) */
export const REINFORCE_MIN_HP_DROP = 0.5;
