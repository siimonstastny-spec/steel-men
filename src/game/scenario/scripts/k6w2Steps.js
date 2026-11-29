// Steel Men – [K6-W2] test driver `autopilot:k6w2Steps` (mission `test.autopilot: "k6w2Steps"`, M07 hold → escape, M12 terminal route).
// Like scripts/autopilot.js it plays only through commandBus commands of the human teams (recorded / replayed like a player),
// reads simulation state in eid order and is for single-player test runs only (never in multiplayer).
// params: { steps: [ { mode: 'hold' | 'move', at: ref, until?: flagId, radius?, engageRadius? } ], team?: n }
//   hold  – fighters (mechs, armed vehicles) stay around `at`; a hostile mobile unit within engageRadius of it is attack-moved
//           at (nearest first), strays further than 3 × radius are called back (same rules as autopilot:holdBase)
//   move  – every mobile unit of the team (fighters, crews) attack-moves to `at`
//   The hero never joins (hero safety of autopilot.js): hold = it stays at `at`, move = HERO_SAFE_DIST behind the group;
//   it enters `at` only when the mission needs the hero there (heroZones, e.g. k6w2HeroInZone) and the group cleared it.
//   until – the step ends when the scenario flag is truthy (e.g. 'gate:g4' set by the gate action, a mission flag);
//           the last step never ends. Steps are shared by all driven teams (co-op: both teams follow the same route).
// params.place: test-only extra units, spawned once on the first think tick for every driven team (placeTestUnits of autopilot.js).
import { registerScript, getScript } from './index.js';
import { placeTestUnits, takeHeroes, heroCommand, heroMemory, heroZones, heroMayEnter, trailSpot } from './autopilot.js';
import { commandBus } from '../../commands/CommandBus.js';
import { isTargetable, areEnemies } from '../../Combat.js';
import { SCENARIO } from '../../../config.js';
import { isLive } from '../Zones.js';

const NAME = 'autopilot:k6w2Steps';
const { everyTicks: EVERY_TICKS, reissueTicks: REISSUE_TICKS, holdRadius: HOLD_RADIUS, engageRadius: ENGAGE_RADIUS } = SCENARIO.autopilot;
const STRAY_FACTOR = 3; // hold: a fighter further than STRAY_FACTOR × radius from the point is called back
const LISTS = ['mechs', 'vehicles', 'crews']; // mobile unit lists (world.allUnits would allocate a new array per call)
const MODES = ['hold', 'move'];
// numeric order key (no string per think): step, kind, target eid, unit count – exact below 2^53
const KEY_ENGAGE = 1;
const KEY_HOLD = 2;
const KEY_MOVE = 3;
const EID_SPAN = 1e7;  // eids below this
const COUNT_SPAN = 1e4; // unit counts below this
const orderKey = (step, kind, eid, count) => ((step * 4 + kind) * EID_SPAN + eid) * COUNT_SPAN + count;
const byEid = (a, b) => a.eid - b.eid;

/** Mobile units of a team (all, or only fighters), sorted by eid; crews inside a mech / bay are skipped */
function unitsOf(world, team, fightersOnly, out) {
  out.length = 0;
  for (const key of LISTS) {
    const list = world[key];
    if (!list) continue;
    for (const u of list) {
      if (u.team !== team || !isLive(u) || u.inside) continue;
      if (fightersOnly && !(u.isMech || u.canAttack)) continue;
      out.push(u);
    }
  }
  return out.sort(byEid);
}

/** Hostile, targetable mobile unit nearest to `from` within `range` (ties: lower eid) */
function nearestIntruder(world, sample, from, range) {
  let best = null;
  let bestD = range * range;
  for (const key of LISTS) {
    const list = world[key];
    if (!list) continue;
    for (const t of list) {
      if (t.inside || !isLive(t) || !isTargetable(t) || !areEnemies(sample, t)) continue;
      const d = (t.position.x - from.x) ** 2 + (t.position.z - from.z) ** 2;
      if (d < bestD || (d === bestD && best && t.eid < best.eid)) { best = t; bestD = d; }
    }
  }
  return best;
}

export class K6w2Steps {
  constructor() {
    this.params = {};
    this.steps = [];
    this.step = 0;   // index of the current step (shared by all teams)
    this.st = {};    // per team: { last, key } – order memory
    this.teams = []; // driven teams (fixed group, set on the first think; hash order)
    this.placed = false; // params.place done (first think tick; the units themselves are hashed by the world)
    this.list = [];  // scratch unit list (contents never hashed; refilled every think)
    this.heroes = []; // scratch: hero carriers of the team being driven
    this.zones = []; // zone refs the mission needs the hero in (heroZones)
    this.goal = { x: 0, z: 0 }; // scratch: hero spot
    this.mid = { x: 0, z: 0 };  // scratch: group centroid
  }

  init(sc, p) {
    this.params = p ?? {};
    const raw = Array.isArray(this.params.steps) ? this.params.steps : [];
    this.steps = raw.filter((s) => {
      if (!s || typeof s.at !== 'string') return false;
      if (!MODES.includes(s.mode)) { sc.warn(`${NAME}: step mode "${s?.mode}" unknown (hold | move) – step skipped`); return false; }
      return true;
    });
    if (!this.steps.length) sc.warn(`${NAME}: params.steps without a valid step`);
    this.zones = heroZones(sc.def);
  }

  update(sc) {
    const world = sc.world;
    if (world.tick % EVERY_TICKS !== 0 || !this.steps.length) return;
    if (!this.placed) {
      this.placed = true;
      this.teams = this.params.team != null ? [this.params.team] : [...sc.teams('@players')];
      placeTestUnits(sc, this.teams, this.params.place);
    }
    const teams = this.teams;
    while (this.step < this.steps.length - 1 && this.steps[this.step].until && sc.flags[this.steps[this.step].until]) this.step++;
    const s = this.steps[this.step];
    const pts = sc.points(s.at);
    if (!pts?.length) return;
    const at = pts[0];
    for (const team of teams) {
      const st = heroMemory(this.st[team] ??= { last: -Infinity, key: -1 });
      const all = unitsOf(world, team, false, this.list);
      const heroes = takeHeroes(all, this.heroes);
      const goal = heroes.length ? this.#heroGoal(sc, s, at, all, heroes[0], st) : null;
      if (s.mode === 'hold') this.#hold(sc, team, st, s, at, all);
      else this.#move(sc, team, st, at, all);
      if (heroes.length) { // #hold may have cut the list: refill it as the group to retreat to (the same heroes come out)
        takeHeroes(unitsOf(world, team, false, this.list), heroes);
        heroCommand(sc, team, heroes, st, goal, this.list);
      }
      heroes.length = 0;
    }
  }

  /** Hero spot: hold = the point; move = behind the group, or `at` itself when alone / a cleared hero zone */
  #heroGoal(sc, s, at, all, hero, st) {
    const g = this.goal;
    if (s.mode === 'hold' || !all.length) { st.hw = -1; g.x = at.x; g.z = at.z; return g; }
    const c = this.mid;
    c.x = 0; c.z = 0;
    for (const u of all) { c.x += u.position.x; c.z += u.position.z; }
    c.x /= all.length; c.z /= all.length;
    const limit = (s.radius ?? HOLD_RADIUS) * STRAY_FACTOR;
    const groupAtP = (c.x - at.x) ** 2 + (c.z - at.z) ** 2 <= limit * limit;
    const heroZone = this.zones.includes(s.at);
    if (heroZone && heroMayEnter(sc, hero, s.at, st, groupAtP)) { g.x = at.x; g.z = at.z; return g; }
    return trailSpot(at, c, hero, groupAtP, g, heroZone);
  }

  #hold(sc, team, st, s, at, list) {
    let f = 0;
    for (const u of list) if (u.isMech || u.canAttack) list[f++] = u;
    list.length = f;
    const fighters = list;
    if (!fighters.length) return;
    const intruder = nearestIntruder(sc.world, fighters[0], at, s.engageRadius ?? ENGAGE_RADIUS);
    if (intruder) {
      this.#order(sc, team, fighters, st, orderKey(this.step, KEY_ENGAGE, intruder.eid, fighters.length), intruder.position);
      return;
    }
    const limit = (s.radius ?? HOLD_RADIUS) * STRAY_FACTOR;
    let n = 0;
    for (const u of fighters) if ((u.position.x - at.x) ** 2 + (u.position.z - at.z) ** 2 > limit * limit) fighters[n++] = u;
    fighters.length = n;
    if (n) this.#order(sc, team, fighters, st, orderKey(this.step, KEY_HOLD, 0, n), at);
  }

  #move(sc, team, st, at, all) {
    if (all.length) this.#order(sc, team, all, st, orderKey(this.step, KEY_MOVE, 0, all.length), at);
  }

  /** attackMove of `units` to `p` unless the same order (key) was given recently */
  #order(sc, team, units, st, key, p) {
    const tick = sc.world.tick;
    if (st.key === key && tick - st.last < REISSUE_TICKS) return;
    st.key = key;
    st.last = tick;
    commandBus.submit({ type: 'attackMove', team, units: units.map((u) => u.eid), point: { x: p.x, z: p.z } });
  }

  hash(mix) { // only what decides future commands
    mix(this.step);
    mix(this.placed ? 1 : 0);
    for (const team of this.teams) { mix(team); mix((this.st[team]?.last ?? 0) | 0); mix((this.st[team]?.hl ?? 0) | 0); mix((this.st[team]?.hw ?? 0) | 0); }
  }
}

// Registered by importing this file (k6/w2/index.js); idempotent. Never import this file from scripts/index.js (cycle).
if (!getScript(NAME)) registerScript(NAME, K6w2Steps);
