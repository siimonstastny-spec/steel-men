// Steel Men – [K1d] autopilot: test drivers of the human side(s) of a mission (mission `test.autopilot`, DESIGN kap. 5).
// They play ONLY through commandBus commands (attackMove / attack / guard) of the human teams, so everything they do
// is recorded and replayed like a real player (while a save is restored, commandBus.submit drops them – the record
// injects the same commands). Decisions read only simulation state in a fixed order (eid), so a run is reproducible.
// For tests only (single-player test runs): never used by a normal mission. In multiplayer the script runs in the
// simulation of EVERY client, so each client would submit the same commands (duplicates / rejections) – never start it there.
// Registered by scripts/index.js as 'autopilot:<name>'.
//   autopilot:destroyObjectives  params { targets?: [ref…], finalAt?: ref, coopDemo?: {…} } – fighters attack the given
//                                targets (refs of the scenario: 'tag:velin'…), else the nearest hostile target; with
//                                nothing hostile left they gather at `finalAt` (zone to hold)
//   autopilot:holdBase           params { at?: ref, radius?, engageRadius? } – fighters stay around the point (default: centre
//                                of the team's structures / start); a hostile mobile unit within engageRadius of the point
//                                (default SCENARIO.autopilot.engageRadius) is attack-moved at (nearest first), else strays
//                                are called back
//   autopilot:escort             params { tag, to? } – fighters guard the live units of tag `tag` (the convoy); without
//                                a live convoy they attack-move to `to`
// Common params: { team?: n } limits the driver to one human team (default: all of `@players` – in co-op both A and B,
// each with its own fighters and order memory; [K7] checked); { place?: [{ unit, n, at? }] } [K7] test-only extra units:
// on the first think tick every driven team gets the whole list at `at` (default its own start) through Forces.spawnUnits
// (tag 'autopilot') – e.g. M01 starts with 3 hovers that cannot take the fortress alone.
// Multiplayer: never started there (see above); if it were, each client's lockstep would drop the commands for the other
// client's team, so every client would drive only its own side.
// Hero safety (all drivers here, k6w2Steps, k9 route): the hero (unit.isHero / scnHero, or a mech whose crew is the hero)
// never joins the fighters' orders. It gets its own `move` to a safe spot – the base / start (destroyObjectives, holdBase,
// escort), the held point (k6w2 hold) or HERO_SAFE_DIST behind the group (route, k6w2 move) – and walks away from any
// hostile mobile unit within HERO_THREAT_RADIUS. It goes into a zone only when the mission needs it there (a trigger
// condition with "hero" in its type and a `zone`, or destroyObjectives `finalAt`) and only once that zone is clear.
// Alone (no other unit of the team) it follows the route itself.
import { commandBus } from '../../commands/CommandBus.js';
import { isTargetable, areEnemies } from '../../Combat.js';
import { scnGiveCommand, scnReinforceCommand } from '../../commands/scenarioCommands.js';
import { SCENARIO, SIM } from '../../../config.js';
import { isLive } from '../Zones.js';

const { everyTicks: EVERY_TICKS, reissueTicks: REISSUE_TICKS, holdRadius: HOLD_RADIUS, engageRadius: ENGAGE_RADIUS } = SCENARIO.autopilot; // config.js
const STRAY_FACTOR = SCENARIO.autopilot.strayFactor ?? 3; // holdBase: a fighter further than STRAY_FACTOR × radius from the point is called back
const HERO_SAFE_DIST = SCENARIO.autopilot.heroSafeDist ?? 150;
const HERO_THREAT_RADIUS = SCENARIO.autopilot.heroThreatRadius ?? 120;
const HERO_ZONE_WAIT_TICKS = Math.round((SCENARIO.autopilot.heroZoneWaitSeconds ?? 8) * (SIM?.tickRate ?? 30));
const MOBILE_LISTS = ['mechs', 'vehicles', 'crews'];
const HEROES = []; // scratch: hero carriers of one team (single-threaded, not re-entrant)
const byEid = (a, b) => a.eid - b.eid;

// ---------- hero safety (shared with k6w2Steps.js, k9/autopilotRoute.js) ----------

/** Is this unit the hero, or a mech crewed by the hero? */
export function carriesHero(u) {
  return u.isHero === true || u.scnHero != null || u.crew?.isHero === true;
}

/** Moves the hero carriers out of `list` (in place, order kept) into `out` (cleared first); returns out */
export function takeHeroes(list, out) {
  out.length = 0;
  let n = 0;
  for (let i = 0; i < list.length; i++) {
    const u = list[i];
    if (carriesHero(u)) out.push(u); else list[n++] = u;
  }
  list.length = n;
  return out;
}

/** Zone refs the mission needs the hero in: trigger conditions with "hero" in the type and a `zone` (def order) */
export function heroZones(def) {
  const out = [];
  const walk = (node, depth) => {
    if (!node || typeof node !== 'object' || depth > 12) return;
    if (Array.isArray(node)) { for (const n of node) walk(n, depth + 1); return; }
    if (typeof node.type === 'string' && /hero/i.test(node.type) && typeof node.zone === 'string' && !out.includes(node.zone)) out.push(node.zone);
    for (const k of Object.keys(node)) if (k !== 'do') walk(node[k], depth + 1);
  };
  for (const tr of def?.triggers ?? []) walk(tr?.when, 0);
  return out;
}

/** Nearest live, targetable hostile mobile unit (of `sample`) within `range` of (x, z), ties lower eid; no allocation */
export function threatNear(world, sample, x, z, range) {
  let best = null;
  let bestD = range * range;
  for (let l = 0; l < MOBILE_LISTS.length; l++) {
    const list = world[MOBILE_LISTS[l]];
    if (!list) continue;
    for (let i = 0; i < list.length; i++) {
      const t = list[i];
      if (t.inside || !isLive(t) || !isTargetable(t) || !areEnemies(sample, t)) continue;
      const d = (t.position.x - x) ** 2 + (t.position.z - z) ** 2;
      if (d < bestD || (d === bestD && best && t.eid < best.eid)) { best = t; bestD = d; }
    }
  }
  return best;
}

/** Is the zone ref clear for the hero (no hostile mobile unit within engageRadius of its centre)? */
export function heroZoneClear(sc, hero, ref) {
  const p = sc.points(ref)[0];
  return p ? threatNear(sc.world, hero, p.x, p.z, ENGAGE_RADIUS) === null : false;
}

/**
 * May the hero walk into the hero zone `ref` now? Only while the group stands there (groupAtP), and then when the zone is
 * clear or the group has held it for HERO_ZONE_WAIT_TICKS (lingering patrols / a deadline must not block the mission).
 * st.hw = tick the group arrived (-1 = not there).
 */
export function heroMayEnter(sc, hero, ref, st, groupAtP) {
  if (!groupAtP) { st.hw = -1; return false; }
  const tick = sc.world.tick;
  if (st.hw < 0) st.hw = tick;
  return tick - st.hw >= HERO_ZONE_WAIT_TICKS || heroZoneClear(sc, hero, ref);
}

/** Live hero carriers of a team (crew not inside a mech, or the mech it drives), eid order, into `out` */
export function heroesOf(world, team, out) {
  out.length = 0;
  for (let l = 0; l < MOBILE_LISTS.length; l++) {
    const list = world[MOBILE_LISTS[l]];
    if (!list) continue;
    for (let i = 0; i < list.length; i++) {
      const u = list[i];
      if (u.team === team && isLive(u) && !u.inside && carriesHero(u)) out.push(u);
    }
  }
  return out.sort(byEid);
}

/**
 * Spot HERO_SAFE_DIST behind the group: from `p` (where the group goes) through the group centroid `c` and on; when the
 * group stands at p already, on the hero's own side of p. → out
 */
export function trailSpot(p, c, hero, groupAtP, out, near = false) { // near: hero zone ahead – half the distance
  const dist = near ? HERO_SAFE_DIST / 2 : HERO_SAFE_DIST;
  let dx = groupAtP ? hero.position.x - p.x : c.x - p.x;
  let dz = groupAtP ? hero.position.z - p.z : c.z - p.z;
  const len = Math.hypot(dx, dz);
  if (len > 0) { dx /= len; dz /= len; } else { dx = 0; dz = 0; }
  const bx = groupAtP ? p.x : c.x;
  const bz = groupAtP ? p.z : c.z;
  out.x = bx + dx * dist;
  out.z = bz + dz * dist;
  return out;
}

const heroGo = { x: 0, z: 0 };

/**
 * `move` of the hero carriers to `goal` ({x, z} or null = stay), or away from a hostile mobile unit near the first hero.
 * Not re-sent while the last hero order went to about the same spot within REISSUE_TICKS. st.hl / hx / hz = memory.
 */
export function heroCommand(sc, team, heroes, st, goal, group = null) {
  if (!heroes.length) return;
  const h = heroes[0];
  const threat = threatNear(sc.world, h, h.position.x, h.position.z, HERO_THREAT_RADIUS);
  if (threat) heroRetreat(h, threat, group);
  else if (goal) { heroGo.x = goal.x; heroGo.z = goal.z; } else return;
  const r2 = HOLD_RADIUS * HOLD_RADIUS;
  let away = 0;
  for (let i = 0; i < heroes.length; i++) if ((heroes[i].position.x - heroGo.x) ** 2 + (heroes[i].position.z - heroGo.z) ** 2 > r2) away++;
  if (!away) return;
  const tick = sc.world.tick;
  if ((st.hx - heroGo.x) ** 2 + (st.hz - heroGo.z) ** 2 <= r2 && tick - st.hl < REISSUE_TICKS) return;
  st.hx = heroGo.x;
  st.hz = heroGo.z;
  st.hl = tick;
  const units = new Array(heroes.length); // the command keeps its own array (recorded / replayed)
  for (let i = 0; i < heroes.length; i++) units[i] = heroes[i].eid;
  commandBus.submit({ type: 'move', team, units, point: { x: heroGo.x, z: heroGo.z } });
}

/**
 * Retreat spot → heroGo: to the own group (its centroid, HOLD_RADIUS further on the side away from the threat), so the
 * fighters stand between the hero and the threat. Without a group, or when the threat stands between the hero and the
 * group (nearer than the group, in its direction), straight away from the threat by HERO_SAFE_DIST.
 */
function heroRetreat(h, threat, group) {
  const hx = h.position.x, hz = h.position.z;
  const tx = threat.position.x, tz = threat.position.z;
  if (group?.length) {
    let gx = 0, gz = 0;
    for (let i = 0; i < group.length; i++) { gx += group[i].position.x; gz += group[i].position.z; }
    gx /= group.length; gz /= group.length;
    const toGx = gx - hx, toGz = gz - hz;
    const toTx = tx - hx, toTz = tz - hz;
    const blocked = toGx * toTx + toGz * toTz > 0 && toTx * toTx + toTz * toTz < toGx * toGx + toGz * toGz;
    if (!blocked) {
      let dx = gx - tx, dz = gz - tz;
      const len = Math.hypot(dx, dz) || 1;
      heroGo.x = gx + (dx / len) * HOLD_RADIUS;
      heroGo.z = gz + (dz / len) * HOLD_RADIUS;
      return;
    }
  }
  let dx = hx - tx, dz = hz - tz;
  const len = Math.hypot(dx, dz) || 1;
  heroGo.x = hx + (dx / len) * HERO_SAFE_DIST;
  heroGo.z = hz + (dz / len) * HERO_SAFE_DIST;
}

/** Fresh hero order memory (merged into a driver's per-team state) */
export const heroMemory = (st) => { st.hl ??= -Infinity; st.hx ??= 0; st.hz ??= 0; st.hw ??= -1; return st; };

/** Live combat units (mechs, armed vehicles) of a team, sorted by eid */
function fightersOf(world, team) {
  const out = [];
  for (const u of world.allUnits) {
    if (u.team === team && isLive(u) && !u.isStructure && (u.isMech || u.canAttack)) out.push(u);
  }
  return out.sort(byEid);
}

const centroid = (list, out) => {
  let x = 0;
  let z = 0;
  for (const u of list) { x += u.position.x; z += u.position.z; }
  out.x = x / list.length;
  out.z = z / list.length;
  return out;
};

/** Hostile, targetable thing nearest to `from` (ties: lower eid); optional restriction to a list of candidates */
function nearestHostile(world, sample, from, candidates, mobileWithin = Infinity) {
  let best = null;
  let bestD = mobileWithin * mobileWithin; // finite: only mobile (non-structure) units closer than `mobileWithin`
  const mobileOnly = mobileWithin !== Infinity;
  const consider = (t) => {
    if (!isLive(t) || !isTargetable(t) || !areEnemies(sample, t)) return;
    if (mobileOnly && t.isStructure) return;
    const d = (t.position.x - from.x) ** 2 + (t.position.z - from.z) ** 2;
    if (d < bestD || (d === bestD && best && t.eid < best.eid)) { best = t; bestD = d; }
  };
  if (candidates) for (const t of candidates) consider(t);
  else for (const t of world.allUnits) consider(t);
  return best;
}

/**
 * params.coopDemo = { giveAt, reinforceAt, ore? } (ticks, multiples of EVERY_TICKS): the first human team sends `ore` to the
 * second one (scnGive) and later reinforces it (scnReinforce) – an automatic check of both commands in a 2-human mission.
 */
function coopDemo(tick, teams, demo) {
  if (!demo || teams.length < 2) return;
  if (tick === demo.giveAt) commandBus.submit(scnGiveCommand(teams[0], teams[1], demo.ore ?? 100, 0));
  if (tick === demo.reinforceAt) commandBus.submit(scnReinforceCommand(teams[0], teams[1]));
}

/** [K7] params.place: test-only extra units for every driven team (teams ascending, entries in order → same eids every run) */
export function placeTestUnits(sc, teams, place) {
  if (!Array.isArray(place) || !place.length) return;
  if (typeof sc.forces?.spawnUnits !== 'function') { sc.warn('autopilot: params.place needs Forces'); return; }
  for (const team of teams) {
    for (const entry of place) {
      if (!entry?.unit) { sc.warn('autopilot: params.place entry without unit'); continue; }
      const { at, ...spec } = entry;
      sc.forces.spawnUnits(team, [spec], at ?? 'start', { tag: 'autopilot' });
    }
  }
}

/**
 * Common driver: every EVERY_TICKS ticks `think(sc, team, fighters, st, params)` for each human team with fighters (the
 * hero carriers taken out), then the heroes get `heroGoal(sc, team, fighters, st, params, zones)` → { x, z } | null.
 */
function driver(think, heroGoal) {
  // A class: Scenario.startScript does `new def()` for functions; every mission gets its own state
  return class Autopilot {
    constructor() {
      this.params = {};
      this.st = {}; // per team: { last, key, clear, hl, hx, hz } (plain numbers/strings: the command stream is the only effect)
      this.placed = false; // [K7] params.place done (deterministic: first think tick; the units themselves are hashed)
      this.zones = []; // zone refs the mission needs the hero in (heroZones)
    }

    init(sc, p) { this.params = p ?? {}; this.zones = heroZones(sc.def); }

    update(sc) {
      const world = sc.world;
      if (world.tick % EVERY_TICKS !== 0) return;
      const params = this.params;
      const teams = params.team != null ? [params.team] : sc.teams('@players');
      if (!this.placed) { this.placed = true; placeTestUnits(sc, teams, params.place); } // [K7]
      coopDemo(world.tick, teams, params.coopDemo);
      for (const team of teams) {
        const fighters = fightersOf(world, team);
        takeHeroes(fighters, HEROES); // a mech driven by the hero leaves the fighters
        // every hero carrier, also a crew that is no "fighter" (canAttack false) – fightersOf alone never saw the hero crew
        heroesOf(world, team, HEROES);
        if (!fighters.length && !HEROES.length) continue;
        const st = heroMemory(this.st[team] ??= { last: -Infinity, key: '', clear: false });
        st.clear = false;
        if (fighters.length) think(sc, team, fighters, st, params);
        if (HEROES.length) heroCommand(sc, team, HEROES, st, heroGoal(sc, team, fighters, st, params, this.zones, HEROES[0]), fighters);
        HEROES.length = 0;
      }
    }

    hash(mix) { // only what decides future commands
      for (const k of Object.keys(this.st).sort()) { mix(Number(k)); mix(this.st[k].last | 0); mix(this.st[k].hl | 0); mix(this.st[k].hw | 0); }
    }
  };
}

/** Sends `type` to all fighters unless the same order (key) was given recently */
function order(sc, team, fighters, st, key, cmd) {
  const tick = sc.world.tick;
  if (st.key === key && tick - st.last < REISSUE_TICKS) return;
  st.key = key;
  st.last = tick;
  commandBus.submit({ ...cmd, team, units: fighters.map((u) => u.eid) });
}

const mid = { x: 0, z: 0 };
const heroSpot = { x: 0, z: 0 }; // scratch: holdBase hero spot

// ---------- destroyObjectives ----------
const destroyObjectives = driver((sc, team, fighters, st, params) => {
  const world = sc.world;
  centroid(fighters, mid);
  let candidates = null;
  if (params.targets?.length) { // explicit refs: the first ref that still has a live hostile target
    for (const ref of params.targets) {
      const list = sc.units(ref);
      if (list.some((t) => isLive(t) && isTargetable(t) && areEnemies(fighters[0], t))) { candidates = list; break; }
    }
  }
  const target = nearestHostile(world, fighters[0], mid, candidates);
  if (!target) { // nothing hostile left: gather at params.finalAt (e.g. a zone to hold)
    st.clear = true;
    const to = params.finalAt ? sc.points(params.finalAt) : null;
    if (to?.length) order(sc, team, fighters, st, `f${fighters.length}`, { type: 'attackMove', point: { x: to[0].x, z: to[0].z } });
    return;
  }
  if (candidates) { // objective entity / tagged building: a direct attack order
    order(sc, team, fighters, st, `a${target.eid}:${fighters.length}`, { type: 'attack', target: target.eid });
  } else { // anything hostile: attack-move there (the group fights what it meets)
    order(sc, team, fighters, st, `m${target.eid}:${fighters.length}`, { type: 'attackMove', point: { x: target.position.x, z: target.position.z } });
  }
}, (sc, team, fighters, st, params, zones, hero) => {
  // all clear (or the hero alone with nothing hostile left): the hero zone of the mission / finalAt, else stay at base
  const clear = fighters.length ? st.clear : nearestHostile(sc.world, hero, hero.position, null) === null;
  if (clear) {
    let ref = null;
    for (const z of zones) if (heroZoneClear(sc, hero, z)) { ref = z; break; }
    const to = sc.points(ref ?? params.finalAt ?? '')[0];
    if (to) return to;
  }
  return holdPoint(sc, team, {});
});

// ---------- holdBase ----------
const holdPoint = (sc, team, params) => {
  const pts = params.at ? sc.points(params.at) : null;
  if (pts?.length) return pts[0];
  let n = 0;
  const c = { x: 0, z: 0 };
  for (const s of sc.world.structures) {
    if (s.team === team && isLive(s)) { c.x += s.position.x; c.z += s.position.z; n++; }
  }
  if (n) { c.x /= n; c.z /= n; return c; }
  const sp = sc.points('start', sc.def.sides[team]?.id); // start of the side (also a coop partner's '1b')
  return sp?.length ? sp[0] : null;
};

const holdBase = driver((sc, team, fighters, st, params) => {
  const at = holdPoint(sc, team, params);
  if (!at) return;
  // hostile mobile unit near the held point (e.g. shelling an objective from range): everyone attack-moves at the nearest
  const intruder = nearestHostile(sc.world, fighters[0], at, null, params.engageRadius ?? ENGAGE_RADIUS);
  if (intruder) {
    order(sc, team, fighters, st, `e${intruder.eid}:${fighters.length}`, { type: 'attackMove', point: { x: intruder.position.x, z: intruder.position.z } });
    return;
  }
  const limit = (params.radius ?? HOLD_RADIUS) * STRAY_FACTOR;
  const strays = fighters.filter((u) => (u.position.x - at.x) ** 2 + (u.position.z - at.z) ** 2 > limit * limit);
  if (!strays.length) return;
  order(sc, team, strays, st, `h${strays.length}`, { type: 'attackMove', point: { x: at.x, z: at.z } });
}, (sc, team, fighters, st, params) => { // hero: behind the held point on the base side (the fighters stand in front)
  const at = holdPoint(sc, team, params);
  if (!at) return null;
  const base = params.at ? holdPoint(sc, team, {}) : null; // the base / start (the held point itself without `at`)
  const g = heroSpot;
  g.x = at.x; g.z = at.z;
  if (base) {
    const dx = base.x - at.x, dz = base.z - at.z;
    const len = Math.hypot(dx, dz);
    if (len > 0) { const k = Math.min(HERO_SAFE_DIST / 2, len) / len; g.x += dx * k; g.z += dz * k; }
  }
  return g;
});

// ---------- escort ----------
const escort = driver((sc, team, fighters, st, params) => {
  const convoy = params.tag ? sc.units(`tag:${params.tag}`).filter(isLive) : [];
  if (convoy.length) {
    order(sc, team, fighters, st, `g${convoy[0].eid}:${fighters.length}`, { type: 'guard', target: convoy[0].eid });
    return;
  }
  const to = params.to ? sc.points(params.to) : null;
  if (to?.length) order(sc, team, fighters, st, `t${fighters.length}`, { type: 'attackMove', point: { x: to[0].x, z: to[0].z } });
}, (sc, team) => holdPoint(sc, team, {})); // hero: stays at the base / start

/** name → script class; registered by scripts/index.js */
export const AUTOPILOT_SCRIPTS = {
  'autopilot:destroyObjectives': destroyObjectives,
  'autopilot:holdBase': holdBase,
  'autopilot:escort': escort,
};
