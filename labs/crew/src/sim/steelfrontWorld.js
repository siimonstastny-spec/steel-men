// STEEL MEN: Crew - Steelfront (block C123): preparation of the mode's static data, once per ArenaSim (world.js buildWorld;
// allocation is fine here). Pure: no randomness, no clock, no three.js / DOM; imports only src/sim/math.js so that world.js
// can import it without an import cycle (the runtime part is steelfront.js).
//
//   prepareSteelfront(data, arena, match)  -> world.steelfront (below); data = balance.steelfront (data/steelfront.json),
//                                            arena = data/arenas/<id>.json with a `steelfront` section
//   capArmWeapon(w, ranges)                -> caps a prepared arm weapon (world.js prepareWeapon result) in place
//   capAuxRange(range, behavior, ranges)   -> capped range of a torso / legs slot weapon (auxWeapons.js)
//
// world.steelfront = {
//   types: [tower, generator, core] (index = SF_KIND): { kind, hp, w, d, h, hitHeight, rubbleHeight, muzzleHeight, damage,
//          interval, projectileSpeed, firstShotDelay, retargetSeconds, rangeShare, lead, unitDamageShare }
//   structures: [{ index, id, kind, team, lane, x, z, yaw, hw, hd, box }]  box = its obstacle box (world.js appends it to
//          world.arena.obstacles; box.sf = index; steelfront.js lowers it to rubble when destroyed and back on reset;
//          [C140] box.pass = true while rubble: passable, no cover)
//   lanes: [{ id, points: [{ x, z }] }]   points[0] = team 0's end;  laneIndex: { id -> index }
//   jungle: [] (block C125), money: { ... whole numbers }, respawn: { delay, protect }, armBreaks,
//   ranges: { arms: { type: cap }, long: { type: from }, longCap, aux: { behavior: cap } } | null,
//   factions: [team 0, team 1] (strings or null; stored for later blocks, the simulation never reads them)
// }

import { DEG_TO_RAD } from './math.js';

/** Structure kinds (structure.kind, world.steelfront.types index, EV.SF_* c, protocol) */
export const SF_KIND = Object.freeze({ TOWER: 0, GENERATOR: 1, CORE: 2 });
/** Data names of the kinds (data/steelfront.json structures.<name>, arena structures[].type) */
export const SF_KIND_NAMES = Object.freeze(['tower', 'generator', 'core']);
/** Teams of the mode (team ids 0 / 1 = TEAM.PLAYER / TEAM.HOSTILE) */
export const SF_TEAMS = 2;

const QUARTER = Math.PI / 2;
const QUARTER_EPS = 1e-6;
const ID_RE = /^[a-z0-9_-]*$/i;

const num = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const pos = (v, d) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : d);
const nonNeg = (v, d) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : d);
const whole = (v, d) => Math.max(0, Math.round(nonNeg(v, d)));

/** One structure type of data/steelfront.json structures (throws on a missing / bad HP or box) */
function prepareType(name, kind, t) {
  if (!t || typeof t !== 'object') throw new Error(`steelfront: no structures.${name} in data/steelfront.json`);
  if (!(pos(t.hp, 0) > 0) || !(pos(t.w, 0) > 0) || !(pos(t.d, 0) > 0) || !(pos(t.h, 0) > 0)) {
    throw new Error(`steelfront: structures.${name} needs hp, w, d, h > 0`);
  }
  return {
    kind,
    name,
    hp: t.hp,
    w: t.w, d: t.d, h: t.h,
    hitHeight: pos(t.hitHeight, t.h / 2),
    rubbleHeight: Math.min(nonNeg(t.rubbleHeight, 0), t.h),
    muzzleHeight: nonNeg(t.muzzleHeight, 0),          // over the box top (towers)
    damage: nonNeg(t.damage, 0),
    interval: pos(t.interval, 1),
    projectileSpeed: pos(t.projectileSpeed, 0),
    firstShotDelay: nonNeg(t.firstShotDelay, 0),
    retargetSeconds: pos(t.retargetSeconds, 0.25),
    rangeShare: pos(t.rangeShare, 1),
    lead: Math.min(1, nonNeg(t.lead, 0)),
    unitDamageShare: nonNeg(t.unitDamageShare, 1),   // block C124 (AI units' hits x this)
  };
}

/** weaponRanges of data/steelfront.json, cleaned (null = no section: ranges stay as they are) */
function prepareRanges(r) {
  if (!r || typeof r !== 'object') return null;
  const table = (o) => {
    const out = {};
    if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) if (pos(v, 0) > 0) out[k] = v;
    return out;
  };
  return { arms: table(r.arms), long: table(r.long), longCap: pos(r.longCap, 0), aux: table(r.aux) };
}

/** A point { x, z } of the arena data, or throws */
function point(p, what) {
  if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.z)) throw new Error(`steelfront: bad point in ${what}`);
  return { x: p.x, z: p.z };
}

/**
 * Prepares the mode's data and the arena's structures / lanes (see the header). Throws on unusable data (the arena shows
 * the error, like a broken Defense arena).
 */
export function prepareSteelfront(data, a, match) {
  if (!data || typeof data !== 'object') throw new Error('balance: Steelfront mode without balance.steelfront (data/steelfront.json)');
  const S = a?.steelfront;
  if (!S || typeof S !== 'object') throw new Error(`arena "${a?.id}": no steelfront section`);
  const types = SF_KIND_NAMES.map((name, kind) => prepareType(name, kind, data.structures?.[name]));
  // lanes
  const lanes = (Array.isArray(S.lanes) ? S.lanes : []).map((l, i) => {
    const id = typeof l?.id === 'string' && ID_RE.test(l.id) ? l.id : String(i);
    const pts = Array.isArray(l?.points) ? l.points.map((p) => point(p, `lane ${id}`)) : [];
    if (pts.length < 2) throw new Error(`arena "${a.id}": lane ${id} needs at least 2 points`);
    return { id, points: pts };
  });
  if (lanes.length === 0) throw new Error(`arena "${a.id}": steelfront needs lanes`);
  const laneIndex = {};
  lanes.forEach((l, i) => { laneIndex[l.id] = i; });
  // structures
  const structures = (Array.isArray(S.structures) ? S.structures : []).map((s, index) => {
    const kind = SF_KIND_NAMES.indexOf(s?.type);
    if (kind < 0) throw new Error(`arena "${a.id}": structure ${index} of unknown type "${s?.type}"`);
    if (!Number.isInteger(s.team) || s.team < 0 || s.team >= SF_TEAMS) throw new Error(`arena "${a.id}": structure ${index} without a valid team`);
    const p = point(s, `structure ${index}`);
    const yaw = num(s.yawDeg, 0) * DEG_TO_RAD;
    const q = yaw / QUARTER;
    const turns = Math.round(q);
    if (Math.abs(q - turns) * QUARTER > QUARTER_EPS) throw new Error(`arena "${a.id}": structure ${index} must be turned by quarter turns`);
    const odd = ((turns % 2) + 2) % 2 === 1;
    const t = types[kind];
    const hw = (odd ? t.d : t.w) / 2, hd = (odd ? t.w : t.d) / 2;
    return {
      index,
      id: typeof s.id === 'string' && ID_RE.test(s.id) ? s.id : `s${index}`,
      kind,
      team: s.team,
      lane: typeof s.lane === 'string' && Object.hasOwn(laneIndex, s.lane) ? laneIndex[s.lane] : -1,   // -1 = none (core)
      x: p.x, z: p.z, yaw, hw, hd,
      // [C140] pass = rubble (destroyed: steelfront.js setStructureBox) - no body collides with it
      box: { minX: p.x - hw, maxX: p.x + hw, minZ: p.z - hd, maxZ: p.z + hd, minY: 0, maxY: t.h, sf: index, pass: false },
    };
  });
  for (let t = 0; t < SF_TEAMS; t++) {
    if (!structures.some((s) => s.team === t && s.kind === SF_KIND.CORE)) throw new Error(`arena "${a.id}": no main building (core) of team ${t}`);
  }
  const m = data.money ?? {};
  const money = {
    start: whole(m.start, 0),
    mechKill: whole(m.mechKill, 0), mechNearby: whole(m.mechNearby, 0),
    towerTeam: whole(m.towerTeam, 0), towerLastHit: whole(m.towerLastHit, 0),
    generatorTeam: whole(m.generatorTeam, 0), generatorLastHit: whole(m.generatorLastHit, 0),
    unitKill: whole(m.unitKill, 0), unitNearby: whole(m.unitNearby, 0),         // block C124
    monsterKill: whole(m.monsterKill, 0), monsterNearby: whole(m.monsterNearby, 0),   // block C125
    nearbyRadius: nonNeg(m.nearbyRadius, 0),
    // [C148] assist money: share of the kill money (at least the nearby money, below the kill) and the windows in s
    assistShare: Math.min(1, nonNeg(m.assistShare, 0)),
    assistMechSeconds: nonNeg(m.assistSeconds?.mech, 0),
    assistUnitSeconds: nonNeg(m.assistSeconds?.unit, 0),
    assistMonsterSeconds: nonNeg(m.assistSeconds?.monster, 0),
  };
  const facs = Array.isArray(match?.factions) ? match.factions : (Array.isArray(data.factions?.default) ? data.factions.default : []);
  return {
    types,
    structures,
    lanes,
    laneIndex,
    jungle: Array.isArray(S.jungle) ? S.jungle : [],   // block C125 reads it
    money,
    respawn: { delay: nonNeg(data.respawn?.delay, 0), protect: nonNeg(data.respawn?.protect, 0) },
    armBreaks: data.damage?.armBreaks === true,
    protectedNoticeSeconds: nonNeg(data.damage?.protectedNoticeSeconds, 0),   // round 2: SF_PROTECTED throttle
    ranges: prepareRanges(data.weaponRanges),
    factions: [typeof facs[0] === 'string' ? facs[0] : null, typeof facs[1] === 'string' ? facs[1] : null],
  };
}

/** Cap of an arm weapon of `type` with data range `range` (Infinity = none) */
export function armCap(ranges, type, range) {
  if (!ranges) return Infinity;
  const cap = ranges.arms[type];
  if (!(cap > 0)) return Infinity;
  const from = ranges.long[type];
  return from > 0 && range >= from && ranges.longCap > 0 ? ranges.longCap : cap;
}

/**
 * s a missile needs to fly `dist` m: launch speed v0 accelerating at a up to vMax (straight line; a homing curve is longer,
 * so a homing missile ends a little short of the cap - never beyond it)
 */
export function flightTime(v0, vMax, a, dist) {
  const top = Math.max(v0, vMax);
  if (!(top > 0)) return 0;
  if (!(a > 0) || v0 >= top) return dist / (v0 > 0 ? v0 : top);
  const t1 = (top - v0) / a;
  const d1 = v0 * t1 + 0.5 * a * t1 * t1;
  if (dist <= d1) return (-v0 + Math.sqrt(v0 * v0 + 2 * a * dist)) / a;
  return t1 + (dist - d1) / top;
}

/**
 * Caps a prepared arm weapon in place (world.js, Steelfront only; the world's weapon records are its own): range, the
 * projectile's life (it ends at the cap: projectiles.js removes it without damage, the view drops it to the ground),
 * optimalRange (AI distance) and lockRange. Melee (no cap in the data) stays as it is. w.sfCap = the cap (Infinity = none).
 */
export function capArmWeapon(w, ranges) {
  const cap = armCap(ranges, w.type, w.range);
  w.sfCap = cap;
  if (!(cap < Infinity) || !(w.range > cap)) return;
  w.range = cap;
  if (w.projectileSpeed > 0) {
    const life = w.accel > 0 ? flightTime(w.launchSpeed, w.projectileSpeed, w.accel, cap) : cap / w.projectileSpeed;
    if (!(w.life > 0) || life < w.life) w.life = life;
  }
  if (w.optimalRange > cap) w.optimalRange = cap;
  if (w.lockRange > cap) w.lockRange = cap;
}

/** Capped range of a torso / legs slot weapon of behaviour name `behavior` (auxWeapons.js prepareAuxWeapon) */
export function capAuxRange(range, behavior, ranges) {
  const cap = ranges ? ranges.aux[behavior] : undefined;
  return cap > 0 && range > cap ? cap : range;
}
