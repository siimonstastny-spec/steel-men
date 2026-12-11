// Steel Men – mission start (DESIGN 4.1): ordinary startGame settings from a MissionDef and the deterministic placement
// jobs that replace startingBaseJobs.
//   missionSettings(campaignSettings, def) → settings for startGame (merge over the menu settings)
//   scenarioPlacementJobs(world, def, { bases, catalog, data }) → {load, add}[] for loadThenAdd
//   sideStart(map, def, side) / resolvePoints(map, def, ref, side) / markerBox(map, ref) – shared with Scenario
// Placement order (same eid on every client): sides ascending, place[] in order, inside an entry by n; heroes last
// (slots ascending). Units placed here get unit.scnTags (array) / unit.scnHero (slot) – Scenario indexes them.
// Start numbers in mission data are 1-based (`"start": 1` = map.startPositions[0]).
import { SCENARIO, START_GROUPS } from '../../config.js';
import { getStats } from '../../data/Stats.js';
import { cachedFootprint } from '../../units/Structure.js';
import { startRole, groupAxes } from '../StartGroups.js';
import { unitJobs } from './Forces.js';
import * as forcesApi from './Forces.js'; // resetSlots (K1c) – namespace: optional until K1c exports it
import { layoutBase } from './BasePlacer.js';
import { entityJob } from './Entities.js';

/** Settings for startGame from a validated MissionDef (DESIGN 4.1); `campaignSettings` = settings.campaign */
export function missionSettings(campaignSettings, def) {
  const sides = def.sides;
  const explicit = sides.map((s) => (Number.isInteger(s.alliance) ? s.alliance : null));
  let free = Math.max(-1, ...explicit.filter((a) => a !== null)) + 1;
  const alliances = explicit.map((a) => (a !== null ? a : free++)); // a side without alliance stands alone
  const startPicks = {};
  sides.forEach((s) => { const n = startNumber(s.start); if (n !== null) startPicks[s.team] = n - 1; });
  const humans = sides.filter((s) => s.seat === 'human');
  const difficulty = campaignSettings?.difficulty ?? 'normal';
  return {
    playerCount: sides.length,
    races: sides.map((s) => s.race),
    colors: sides.map((s) => s.colorHex ?? null),
    alliances,
    seats: sides.map((s) => s.seat),           // 'human' | 'ai' | 'script' – AiPlayer only for 'ai'
    aiDifficulty: sides.map(() => difficulty),
    map: def.map,
    startPicks,
    victory: 'scenario',                        // Match({ scenario }) decides the end
    startSet: 'none',                           // no starting base: scenarioPlacementJobs places everything
    localTeam: humans[0]?.team ?? 0,            // single player; coop (K7) assigns seats itself
    campaign: campaignSettings,
  };
}

/** 1-based start number of a side's `start` (number or numeric string), else null ('1b', null) */
function startNumber(start) {
  if (Number.isInteger(start) && start >= 1) return start;
  if (typeof start === 'string' && /^\d+$/.test(start)) return Number(start);
  return null;
}

const faceCentre = (x, z) => Math.atan2(-x, -z);

/** Start point {x, z, yaw} of a side, or null (no start). Coop partner without a map start: startAt [col, row]. */
export function sideStart(map, def, side) {
  if (!map || !side) return null;
  const n = startNumber(side.start);
  if (n !== null) {
    const p = map.startPositions[n - 1];
    return p ? { x: p.x, z: p.z, yaw: p.yaw } : null;
  }
  if (Array.isArray(side.startAt) && map.ascii) { // file grid cell, padded like the markers (Map.markerRect)
    const [c, r] = side.startAt;
    const box = map.markerRect({ rect: [c, r, c, r] });
    if (box) {
      const x = (box.x0 + box.x1) / 2;
      const z = (box.z0 + box.z1) / 2;
      return { x, z, yaw: faceCentre(x, z) };
    }
  }
  if (side.coopOf) { // second start '1b' not in the map yet (K11)
    // [K7] no startAt: the mission's coop.startMarker ('m:u1', marker centre), else the partner's start (warned once)
    const marker = typeof def.coop?.startMarker === 'string' ? resolvePoints(map, def, def.coop.startMarker)[0] : null;
    if (marker) return marker;
    const partner = def.sides.find((s) => s.id === side.coopOf);
    if (!coopStartWarned.has(def)) {
      coopStartWarned.add(def);
      console.warn(`[K7] mission ${def.id}: co-op side "${side.id}" has no coop.startAt / coop.startMarker – it starts at "${side.coopOf}"'s start`);
    }
    return partner ? sideStart(map, def, partner) : null;
  }
  return null;
}
const coopStartWarned = new WeakSet(); // [K7] defs already warned about a missing second start (console only)

/** World box (+ cells) of a marker reference 'm:t1' / 'm:w' (bounding box of all instances), or null */
export function markerBox(map, ref) {
  if (typeof ref !== 'string' || !ref.startsWith('m:') || !map) return null;
  const id = ref.slice(2);
  const one = map.marker(id);
  const list = one ? [one] : map.markersOfKey(id);
  let box = null;
  for (const m of list) {
    const r = map.markerRect(m);
    if (!r) continue;
    if (!box) { box = { ...r }; continue; }
    box.c0 = Math.min(box.c0, r.c0); box.r0 = Math.min(box.r0, r.r0);
    box.c1 = Math.max(box.c1, r.c1); box.r1 = Math.max(box.r1, r.r1);
    box.x0 = Math.min(box.x0, r.x0); box.z0 = Math.min(box.z0, r.z0);
    box.x1 = Math.max(box.x1, r.x1); box.z1 = Math.max(box.z1, r.z1);
  }
  return box;
}

/**
 * Points of a reference: 'start' (the side's start), 'start:<n>' (map start n, 1-based), 'start:<sideId>',
 * 'm:a1' (marker centre), 'm:w' (centres of every instance, index order). [] when unknown.
 * @returns {{x:number, z:number, yaw:number}[]}
 */
export function resolvePoints(map, def, ref, side = null) {
  if (!map || typeof ref !== 'string') return [];
  if (ref === 'start') { const p = sideStart(map, def, side); return p ? [p] : []; }
  if (ref.startsWith('start:')) {
    const key = ref.slice(6);
    if (/^\d+$/.test(key)) {
      const p = map.startPositions[Number(key) - 1];
      return p ? [{ x: p.x, z: p.z, yaw: p.yaw }] : [];
    }
    const s = def.sides.find((x) => x.id === key);
    const p = sideStart(map, def, s);
    return p ? [p] : [];
  }
  if (ref.startsWith('m:')) {
    const id = ref.slice(2);
    const one = map.marker(id);
    const out = [];
    for (const m of one ? [one] : map.markersOfKey(id)) {
      const r = map.markerRect(m);
      if (!r) continue;
      const x = (r.x0 + r.x1) / 2;
      const z = (r.z0 + r.z1) / 2;
      out.push({ x, z, yaw: faceCentre(x, z) });
    }
    return out;
  }
  return [];
}

/** Square base area around a start (place { base: 'start' }); groups (startGroups) = free middle + group pockets */
function startBox(p, groups = null) {
  const h = SCENARIO.startBaseHalf;
  const pockets = groups ? [groups.builder, groups.miner].filter(Boolean).map((g) => ({ x: g.x, z: g.z, half: g.half })) : [];
  return { x0: p.x - h, z0: p.z - h, x1: p.x + h, z1: p.z + h, yaw: p.yaw, clearHalf: groups?.army?.half ?? 0, pockets };
}

/** Role of a place entry's unit ('vehicle:<id>' builder / miner by abilities, everything else army) */
function entryRole(unit) {
  const i = typeof unit === 'string' ? unit.indexOf(':') : -1;
  return i < 0 ? 'army' : startRole(getStats(), unit.slice(0, i), unit.slice(i + 1));
}

/** Half side of the free square the spawn spiral (Forces.slotOffset) of `slots` units needs + the unit margin */
function spiralHalf(slots, spacing) {
  if (!slots) return 0;
  return Math.ceil((Math.sqrt(slots) - 1) / 2) * spacing + SCENARIO.baseClearUnitMargin;
}

/**
 * Start groups of a side: the army (and hero) stands on the start, builders and miners in their own pockets on the
 * start-base roads (StartGroups.groupAxes: miners towards the nearest ore). Each group { x, z, yaw, half } (half = free
 * square its spawn spiral needs, BasePlacer keeps it clear); builder / miner null when the side places none at the
 * start. null without a start point. Upper bound: crew n counts members, not squads.
 */
function startGroups(map, def, side) {
  const start = sideStart(map, def, side);
  if (!start) return null;
  const slots = { army: 0, builder: 0, miner: 0 };
  let armySpacing = SCENARIO.spawnSpacing;
  for (const e of side.place) {
    if (e.unit === undefined || (e.at ?? 'start') !== 'start') continue;
    slots[entryRole(e.unit)] += Math.max(1, Math.round(e.n ?? 1));
    if (/^(structure|entity):/.test(e.unit)) armySpacing = SCENARIO.spawnSpacing * SCENARIO.structureSpacingMul;
  }
  for (const h of Object.values(def.heroes ?? {})) if (h?.side === side.id && (h.at ?? 'start') === 'start') slots.army += 1;
  const armyHalf = spiralHalf(slots.army, armySpacing);
  const axes = groupAxes(start, map.oreDeposits);
  const reach = Math.max(armyHalf, SCENARIO.baseClearHalf) + START_GROUPS.groupGap;
  const pocket = (role) => {
    if (!slots[role]) return null;
    const half = spiralHalf(slots[role], SCENARIO.spawnSpacing);
    const lim = Math.max(0, (map.half ?? Infinity) - half); // keep the pocket on the map
    const x = Math.max(-lim, Math.min(lim, start.x + axes[role].x * (reach + half)));
    const z = Math.max(-lim, Math.min(lim, start.z + axes[role].z * (reach + half)));
    return { x, z, yaw: start.yaw, half };
  };
  return { army: { x: start.x, z: start.z, yaw: start.yaw, half: armyHalf }, builder: pocket('builder'), miner: pocket('miner') };
}

const markTag = (unit, tag) => {
  if (!unit || !tag) return;
  unit.scnTags ??= [];
  if (!unit.scnTags.includes(tag)) unit.scnTags.push(tag);
};

/** Wraps jobs so the added unit carries the tag (unitJobs / entityJob may tag already – harmless) */
const tagged = (jobs, tag) => (tag ? jobs.map((j) => ({ load: j.load, add: (obj) => { const u = j.add(obj); markTag(u, tag); return u; } })) : jobs);

/** Anchor point of a place entry (coop split by distance) */
function anchorOf(map, def, entry, side) {
  const ref = entry.base ?? entry.marker ?? entry.at ?? 'start';
  return resolvePoints(map, def, ref, side)[0] ?? null;
}

const dist2 = (a, b) => (a.x - b.x) ** 2 + (a.z - b.z) ** 2;

/**
 * Jobs that place every side's `place[]` and the heroes (DESIGN 4.1). ctx.bases is accepted for symmetry with
 * startingBaseJobs; start points come from the mission (sideStart), so sides without a map start work too.
 * @param {import('../World.js').World} world
 * @param {object} def  validated MissionDef
 * @param {{bases?: object[], catalog?: object, data?: object}} ctx
 * @returns {{load: Function, add: Function}[]}
 */
export function scenarioPlacementJobs(world, def, ctx = {}) {
  forcesApi.resetSlots?.(world); // spawn slots of a previous match must not shift this placement (qa-k1)
  const map = world.map;
  const data = ctx.data ?? {};
  const footprintOf = (id, race) => cachedFootprint(id, race);
  const jobs = [];
  for (const side of def.sides) {
    const partner = side.coopPartner ? def.sides.find((s) => s.id === side.coopPartner) : null;
    const startA = partner ? sideStart(map, def, side) : null;
    const startB = partner ? sideStart(map, def, partner) : null;
    const groups = startGroups(map, def, side); // entries at 'start' always stay with `side` (no coop split)
    side.place.forEach((entry, i) => {
      let owner = side;
      // coop byDistance: a marker-anchored entry of the player goes to the nearer start (equal → A)
      if (partner && startA && startB && entry.at !== 'start' && entry.base !== 'start') {
        const p = anchorOf(map, def, entry, side);
        if (p && dist2(p, startB) < dist2(p, startA)) owner = partner;
      }
      try {
        jobs.push(...placeEntryJobs(world, def, owner, entry, { map, data, footprintOf, catalog: ctx.catalog, groups: owner === side ? groups : null }));
      } catch (err) {
        console.error(`[scenario] ${side.id}.place[${i}] not placed`, err);
      }
    });
  }
  // heroes: A (solo), B only in coop; slots ascending
  for (const slot of Object.keys(def.heroes).sort()) {
    if (slot !== 'A' && !def.coopActive) continue;
    const h = def.heroes[slot];
    const side = def.sides.find((s) => s.id === h?.side);
    if (!side) continue;
    const point = resolvePoints(map, def, h.at ?? 'start', side)[0];
    if (!point) { console.error(`[scenario] hero ${slot}: no point "${h.at ?? 'start'}"`); continue; }
    // [HM4] the hero's character (same rule as Hero.js: mission heroes.<slot>.character, else the campaign's heroes.<slot>) and its
    // model from characters.json (none = the ordinary crew figure); the figure is visual only, nothing in the simulation reads it
    const charId = h.character ?? data.campaign?.heroes?.[slot] ?? slot;
    const heroChar = { charId, model: data.characters?.[charId]?.model ?? null, slot };
    const heroJobs = unitJobs(world, side.team, side.race, { unit: 'crew', n: 1, hero: slot }, point, { hero: slot, data, heroChar });
    const job = heroJobs[0];
    if (!job) continue;
    jobs.push({
      load: job.load,
      add: (obj) => { const u = job.add(obj); if (u) u.scnHero = slot; return u; },
    });
  }
  return jobs;
}

/** Jobs of one place entry (base / unit / entity) for a side */
function placeEntryJobs(world, def, side, entry, { map, data, footprintOf, catalog, groups }) {
  const team = side.team;
  const race = side.race;
  if (entry.base !== undefined) {
    let rect = entry.base === 'start' ? null : markerBox(map, entry.base);
    if (!rect) {
      const p = resolvePoints(map, def, entry.base === 'start' ? 'start' : entry.base, side)[0];
      if (!p) throw new Error(`base area "${entry.base}" not found`);
      rect = startBox(p, entry.base === 'start' ? groups : null);
    }
    const layout = layoutBase(rect, entry.structures ?? [], race, footprintOf);
    const out = [];
    for (const s of layout) {
      out.push(...tagged(unitJobs(world, team, race, { unit: `structure:${s.id}`, n: 1 }, { x: s.x, z: s.z, yaw: s.yaw },
        { tag: entry.tag ?? null, data, catalog, complete: true }), entry.tag));
    }
    return out;
  }
  if (entry.entity !== undefined) {
    const rect = markerBox(map, entry.marker);
    if (!rect) throw new Error(`entity ${entry.entity}: marker "${entry.marker}" not found`);
    const job = entityJob(world, entry.entity, rect, team, entry.tag ?? null, data);
    return tagged(Array.isArray(job) ? job : [job], entry.tag);
  }
  if (entry.unit !== undefined) {
    const atStart = (entry.at ?? 'start') === 'start';
    const group = atStart && groups ? groups[entryRole(entry.unit)] : null; // builders / miners: their own pocket
    const points = group ? [group] : resolvePoints(map, def, entry.at ?? 'start', side);
    if (!points.length) throw new Error(`unit ${entry.unit}: point "${entry.at ?? 'start'}" not found`);
    const n = Math.max(1, Math.round(entry.n ?? 1));
    const out = [];
    // several points (letter marker): the units are dealt round the points, first points get the remainder
    const per = points.length > 1 ? points.map((_, k) => Math.floor(n / points.length) + (k < n % points.length ? 1 : 0)) : [n];
    points.forEach((p, k) => {
      if (!(per[k] > 0)) return;
      const spec = { ...entry, n: per[k] };
      out.push(...tagged(unitJobs(world, team, race, spec, p, { tag: entry.tag ?? null, data, catalog }), entry.tag));
    });
    return out;
  }
  throw new Error('place entry without base / unit / entity');
}
