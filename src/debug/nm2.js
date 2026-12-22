// Steel Men – [NM2] console helper for the NM1 parts and vehicles (debug only, docs/notes/nm2-sim.md). Wired in main.js as
// `window.steelMen.nm2`. Builds robots from any parts – including the hidden ones (buildable false, pendingModel) – and
// spawns vehicles for any team, so every NM2 mechanic can be tried before the models exist (a part without a model is
// simply not drawn; its simulation body falls back to the Basic body, Stats.mechBody).
//   steelMen.nm2.list()                                     table of the hidden NM1 part sets / vehicles
//   await steelMen.nm2.mech({ torso: 'Harpoon', team: 0 })  crewed robot: set ids or full part keys per slot, Basic rest
//   await steelMen.nm2.vehicle('truckShield', { team: 0 })  vehicle by stats.json id
//   await steelMen.nm2.duel({ a: { rightArm: 'BeamMelter' }, b: {}, gap: 40 })  two robots facing each other
//   steelMen.nm2.state(unitOrEid)                            the NM2 state fields of one unit (console.table friendly)
//   steelMen.nm2.hurt(unitOrEid, 0.5)                        sets every part / the hull to this HP share (repair tests)
// Spawns go through world.spawnDeferred (same tick timing as production) but NOT through the commandBus: single player
// / debug only – in a network match it would desync. Reload the page afterwards.
import { getStats, loadStats } from '../data/Stats.js';
import { partKey, parsePartKey, PART_KINDS } from '../data/PartKeys.js';
import { basicLoadout, NM2 } from '../config.js';
import { ModularMech } from '../units/ModularMech.js';
import { Crew } from '../units/Crew.js';
import { loadVehicle } from '../units/Aircraft.js';
import { t } from '../i18n/i18n.js';
import { rampNow } from '../game/Combat.js';

const SLOT_KIND = { legs: 'legs', torso: 'torso', leftArm: 'arm', rightArm: 'arm' };
let spawnCount = 0;

const S = () => window.steelMen;
const unitOf = (u) => (typeof u === 'number' ? S().world.entities.get(u) : u);

/** Race whose exclusive list names the set (first in data order), else null */
function nativeRace(set) {
  const races = getStats().races ?? {};
  for (const r in races) if (races[r].exclusive?.partSets?.includes(set)) return r;
  return null;
}

/** Part key of a slot value: a full key stays, a set id becomes '<set>/<kind>/<its native race | race>' */
function keyOf(value, slot, race) {
  if (parsePartKey(value)) return value;
  const kind = SLOT_KIND[slot];
  if (!getStats().parts?.[value]?.[kind]) throw new Error(`nm2: part set '${value}' has no ${kind}`);
  return partKey(value, kind, nativeRace(value) ?? race);
}

/**
 * Spot next to the team's first unit (or the map centre) when no `at` is given: rows of NM2.debug.spawnPerRow spots,
 * wrapping after a full grid, always inside the map ([NM2 QA] the old row ran off the map after many spawns – off the
 * map the fog of war reveals nothing, so a harpoon / weapon could not see its target there).
 */
function defaultAt(team, index) {
  const w = S().world;
  const first = w.mechs.find((m) => m.team === team && !m.destroyed) ?? w.vehicles.find((v) => v.team === team && !v.dead);
  const D = NM2.debug;
  const n = D.spawnPerRow;
  const k = index % (n * n);
  const x0 = first ? first.position.x : 0;
  const z0 = first ? first.position.z : 0;
  return inside({ x: x0 + D.spawnSpacing * ((k % n) + 1), z: z0 + D.spawnSpacing * Math.floor(k / n) });
}

/** The spot moved inside the map (NM2.debug.mapMargin from the edge) */
function inside(p) {
  const w = S().world;
  const half = (w.nav?.half ?? (w.map?.size ?? 0) / 2) - NM2.debug.mapMargin;
  if (!(half > 0)) return p;
  return { x: Math.max(-half, Math.min(half, p.x)), z: Math.max(-half, Math.min(half, p.z)) };
}

const raceOfTeam = (team) => S().game?.races?.[team] ?? null;

/** Table of the hidden NM1 part sets and vehicles (pendingModel) */
export function list() {
  const st = getStats();
  const rows = [];
  for (const set in st.parts) {
    for (const kind of PART_KINDS) {
      const p = st.parts[set][kind];
      if (p?.pendingModel) rows.push({ what: 'part', id: set, kind, race: nativeRace(set), abilities: (p.abilities ?? []).map((a) => a.type).join(' '), weapon: p.weapon?.id ?? p.weapons?.map((w) => w.id).join(' ') ?? '' });
    }
  }
  for (const id in st.vehicles) {
    const v = st.vehicles[id];
    if (!v.pendingModel) continue;
    const race = Object.keys(st.races).find((r) => st.races[r].exclusive?.vehicles?.includes(id)) ?? null;
    rows.push({ what: 'vehicle', id, kind: v.mobility?.chassis ?? '', race, abilities: (v.abilities ?? []).map((a) => a.type).join(' '), weapon: (v.weapons ?? []).map((w) => w.id).join(' ') });
  }
  console.table(rows);
  return rows;
}

/**
 * Crewed robot of any parts.
 * @param {object} o  { team = 0, race (default: the team's race / the torso's native race), legs, torso, leftArm,
 *   rightArm (set id or part key; missing = Basic of the race), at {x,z}, yaw, crew = true, behaviour }
 * @returns {Promise<ModularMech>}
 */
export async function mech(o = {}) {
  await loadStats();
  const world = S().world;
  const team = o.team ?? 0;
  const race = o.race ?? raceOfTeam(team) ?? nativeRace(o.torso) ?? 'earth';
  const loadout = basicLoadout(race);
  for (const slot in SLOT_KIND) if (o[slot]) loadout[slot] = keyOf(o[slot], slot, race);
  const at = inside(o.at ?? defaultAt(team, spawnCount));
  const n = ++spawnCount;
  return world.spawnDeferred(
    async () => {
      const m = await new ModularMech(loadout, { name: t('unit.mechName', { n, race }), team, race }).load();
      const c = o.crew === false ? null : await new Crew(race, { name: t('unit.crewName', { n, race }), nameIndex: n, team }).load();
      return [m, c];
    },
    ([m, c]) => {
      world.addMech(m, at.x, at.z, o.yaw ?? 0);
      if (c) { world.addCrew(c, at.x, at.z, o.yaw ?? 0); m.boardCrew(c); }
      if (o.behaviour) m.setBehaviour?.(o.behaviour);
      return m;
    },
  );
}

/**
 * Vehicle by stats.json id (buildable or not) for a team.
 * @param {string} id
 * @param {object} [o]  { team = 0, race (default: the team's race), at {x,z}, yaw }
 * @returns {Promise<object>}
 */
export async function vehicle(id, o = {}) {
  await loadStats();
  if (!getStats().vehicles?.[id]) throw new Error(`nm2: no vehicle '${id}'`);
  const world = S().world;
  const team = o.team ?? 0;
  const race = o.race ?? raceOfTeam(team) ?? 'earth';
  const at = inside(o.at ?? defaultAt(team, spawnCount++));
  return world.spawnDeferred(
    () => loadVehicle(id, race, { team, name: t(`vehicle.${id}`) }),
    (v) => world.addVehicle(v, at.x, at.z, o.yaw ?? 0),
  );
}

/**
 * Two crewed robots `gap` units apart facing each other (a: team 0 at `at`, b: team 1 in +x), both passive unless
 * a behaviour is given – order the attack yourself (or pass behaviour 'aggressive').
 * @returns {Promise<[ModularMech, ModularMech]>}
 */
export async function duel({ a = {}, b = {}, gap = 40, at = null } = {}) {
  const q = inside(at ?? defaultAt(a.team ?? 0, spawnCount)); // both robots inside the map, `gap` kept
  const end = inside({ x: q.x + gap, z: q.z });
  const p = { x: end.x - gap, z: end.z };
  const ma = mech({ behaviour: 'passive', ...a, team: a.team ?? 0, at: p, yaw: Math.PI / 2 });
  const mb = mech({ behaviour: 'passive', ...b, team: b.team ?? 1, at: { x: p.x + gap, z: p.z }, yaw: -Math.PI / 2 });
  return Promise.all([ma, mb]);
}

/** The NM2 state of one unit (plain object; undefined fields left out) */
export function state(u) {
  const x = unitOf(u);
  if (!x) return null;
  const out = {
    eid: x.eid, team: x.team, auraAccuracy: x.auraAccuracy, auraAttackSpeed: x.auraAttackSpeed,
    stabilityAccuracy: x.stabilityAccuracy, reactorHeat: x.reactorHeat, reactorStage: x.reactorStage,
    harpoonTarget: x.harpoon?.target?.eid, harpoonT: x.harpoon?.t, harpoonCooldown: x.harpoon?.cooldown,
    harpoonedBy: x.harpoonedBy?.eid, moveSlow: x.moveSlow, blinkT: x.blinkT, inFlight: x.inFlight,
    deployT: x.deployT, repairAuraTargets: x.repairAuraTargets, areaShieldHp: x.areaShieldHp, areaShieldMax: x.areaShieldMax,
    shieldHp: x.shieldHp, shred: x.status?.activeShred, stunned: x.status?.disabled, blastTick: x.blastTick,
    hp: x.isMech ? Object.values(x.parts).reduce((s, p) => s + p.hp, 0) : x.hp,
  };
  (x.weapons ?? []).forEach((w, i) => { if (w.rampMul !== undefined) out[`rampMul${i}`] = rampNow(S().world, w); });
  for (const k in out) if (out[k] === undefined) delete out[k];
  return out;
}

/** Sets the HP of every part (mech) / the hull (vehicle) to `share` of max (repair aura tests) */
export function hurt(u, share = 0.5) {
  const x = unitOf(u);
  if (!x) return null;
  if (x.isMech) { for (const k in x.parts) { const p = x.parts[k]; p.hp = p.maxHp * share; } } else x.hp = x.maxHp * share;
  return state(x);
}

export const nm2 = { list, mech, vehicle, duel, state, hurt };
