// Steel Men – [K6-W3] test driver `autopilot:k6w3Escape` (M10 "Rozkol"): the fighters clear the way and the blockers
// (bulkheads), the escorted group (scenario tag, e.g. the engineers) walks a route of points to the goal behind them.
// Test only (mission `test.autopilot: "k6w3Escape"`), same rules as autopilot.js: it plays only through commandBus commands
// of the human teams, decisions read simulation state in eid order, so a run is reproducible and replays.
// params {
//   tag      scenario tag of the escorted units (required; they are moved, never fight)
//   route    [ref…] points in order ('m:q3', …, 'm:t1'); the group goes to route[step], step advances when every live
//            escorted unit is within `arrive` of it
//   gates    [ref|null…] optional, aligned with route: live hostile units of gates[i] are attacked before the group moves to route[i]
//   routeB / gatesB   the same for the second human team (co-op partner); default route / gates
//   arrive   radius in world units (default ARRIVE_RADIUS)
//   engage   radius around the escorted group: hostile mobile units in it are attacked first and the group stops
//            (default SCENARIO.autopilot.engageRadius)
//   place    test-only extra units for every driven team (as autopilot.js params.place; tag 'autopilot')
// }
import { registerScript, getScript } from './index.js';
import { commandBus } from '../../commands/CommandBus.js';
import { isTargetable, areEnemies } from '../../Combat.js';
import { SCENARIO } from '../../../config.js';
import { isLive } from '../Zones.js';
import { placeTestUnits } from './autopilot.js';

const NAME = 'autopilot:k6w3Escape';
const { everyTicks: EVERY_TICKS, reissueTicks: REISSUE_TICKS, engageRadius: ENGAGE_RADIUS } = SCENARIO.autopilot; // config.js
const ARRIVE_RADIUS = 40; // default params.arrive (world units): a crew squad spreads over ~20 u
// [qa-k6 D6] a threat that stops the group this long without route progress (e.g. fortress guards behind closed gates)
// is ignored until the next step is reached
const THREAT_PATIENCE_TICKS = 600;
const MOBILE_LISTS = ['mechs', 'vehicles', 'crews']; // [qa-k6 D1] world.allUnits would allocate a new array per call
const RAW = [];           // scratch for sc.collectUnits (appends; cleared before each use)
const FIGHTERS = [];      // reused per think (scripts never run re-entrant); emptied in dispose()
const ESCORTED = [];
const MID = { x: 0, z: 0 };
const byEid = (a, b) => a.eid - b.eid;

/** Live units of `team` with the scenario tag (not inside a mech), eid order, into ESCORTED */
function collectEscorted(sc, team, tagRef) {
  ESCORTED.length = 0;
  RAW.length = 0;
  sc.collectUnits(tagRef, RAW);
  for (let i = 0; i < RAW.length; i++) {
    const u = RAW[i];
    if (u.team === team && isLive(u) && !u.inside) ESCORTED.push(u);
  }
  RAW.length = 0;
  ESCORTED.sort(byEid);
}

/** Live combat units of `team` that are not escorted, eid order, into FIGHTERS */
function collectFighters(world, team) {
  FIGHTERS.length = 0;
  for (const key of MOBILE_LISTS) {
    const list = world[key];
    for (let i = 0; i < list.length; i++) {
      const u = list[i];
      if (u.team === team && isLive(u) && (u.isMech || u.canAttack) && !ESCORTED.includes(u)) FIGHTERS.push(u);
    }
  }
  FIGHTERS.sort(byEid);
}

/** Hostile targetable mobile unit nearest to `from` within `radius` (ties: lower eid), or null */
function nearestThreat(world, sample, from, radius) {
  let best = null;
  let bestD = radius * radius;
  for (const key of MOBILE_LISTS) {
    const list = world[key];
    for (let i = 0; i < list.length; i++) {
      const t = list[i];
      if (!isLive(t) || !isTargetable(t) || !areEnemies(sample, t)) continue;
      const dx = t.position.x - from.x;
      const dz = t.position.z - from.z;
      const d = dx * dx + dz * dz;
      if (d < bestD || (d === bestD && best && t.eid < best.eid)) { best = t; bestD = d; }
    }
  }
  return best;
}

/** First live hostile targetable unit of a reference (blocker), or null */
function liveBlocker(sc, ref, sample) {
  RAW.length = 0;
  sc.collectUnits(ref, RAW);
  let found = null;
  for (let i = 0; i < RAW.length && !found; i++) {
    const t = RAW[i];
    if (isLive(t) && isTargetable(t) && areEnemies(sample, t)) found = t;
  }
  RAW.length = 0;
  return found;
}

function centroid(list, out) {
  let x = 0;
  let z = 0;
  for (let i = 0; i < list.length; i++) { x += list[i].position.x; z += list[i].position.z; }
  out.x = x / list.length;
  out.z = z / list.length;
  return out;
}

export class K6w3Escape {
  constructor() {
    this.params = {};
    this.st = {};       // per team: { step, waited, fLast, fKey, eLast, eKey }
    this.teams = null;  // human teams (fixed for the mission) – hash order without Object.keys().sort()
    this.placed = false;
  }

  init(sc, p) {
    this.params = p ?? {};
    if (!this.params.tag || !Array.isArray(this.params.route) || !this.params.route.length) sc.warn(`${NAME}: params.tag / params.route missing`);
    this.tagRef = `tag:${this.params.tag}`;
    this.world = sc.world;
  }

  update(sc) {
    const world = sc.world;
    if (world.tick % EVERY_TICKS !== 0) return;
    const p = this.params;
    if (!p.tag || !Array.isArray(p.route) || !p.route.length) return;
    const teams = (this.teams ??= sc.teams('@players'));
    if (!this.placed) { this.placed = true; placeTestUnits(sc, teams, p.place); }
    for (let i = 0; i < teams.length; i++) {
      const team = teams[i];
      const route = i === 1 && Array.isArray(p.routeB) ? p.routeB : p.route;
      const gates = i === 1 && Array.isArray(p.routeB) ? (p.gatesB ?? null) : (p.gates ?? null);
      this.#think(sc, team, route, gates, (this.st[team] ??= { step: 0, waited: 0, fLast: -Infinity, fKey: '', eLast: -Infinity, eKey: '' }));
    }
  }

  #think(sc, team, route, gates, st) {
    const world = sc.world;
    const p = this.params;
    collectEscorted(sc, team, this.tagRef);
    collectFighters(world, team);
    const last = route.length - 1;
    if (!ESCORTED.length) { // nothing to escort (dead, or all aboard mechs): fighters go to the goal
      const goal = sc.points(route[last])[0];
      if (goal && FIGHTERS.length) this.#cmd(st, 'f', `g`, team, FIGHTERS, { type: 'attackMove', point: { x: goal.x, z: goal.z } });
      return;
    }
    centroid(ESCORTED, MID);
    const patient = st.waited < THREAT_PATIENCE_TICKS; // [qa-k6 D6] unreachable threat: stop waiting for it
    const threat = patient ? nearestThreat(world, ESCORTED[0], MID, p.engage ?? ENGAGE_RADIUS) : null;
    if (threat) { // fight first, the group waits
      st.waited += EVERY_TICKS;
      if (FIGHTERS.length) this.#cmd(st, 'f', `t${threat.eid}`, team, FIGHTERS, { type: 'attackMove', point: { x: threat.position.x, z: threat.position.z } });
      this.#cmd(st, 'e', 's', team, ESCORTED, { type: 'stop' });
      return;
    }
    const step = Math.min(st.step, last);
    const gateRef = gates?.[step];
    const blocker = gateRef ? liveBlocker(sc, gateRef, ESCORTED[0]) : null;
    if (blocker) { // a bulkhead in the way: fighters break it, the group waits
      if (FIGHTERS.length) this.#cmd(st, 'f', `b${blocker.eid}`, team, FIGHTERS, { type: 'attack', target: blocker.eid });
      return;
    }
    const to = sc.points(route[step])[0];
    if (!to) { if (step < last) { st.step = step + 1; st.waited = 0; } return; } // unknown point: skip it (sc.points warned)
    if (FIGHTERS.length) this.#cmd(st, 'f', `m${step}`, team, FIGHTERS, { type: 'attackMove', point: { x: to.x, z: to.z } });
    this.#cmd(st, 'e', `m${step}`, team, ESCORTED, { type: 'move', point: { x: to.x, z: to.z } });
    if (step >= last) return;
    const r = p.arrive ?? ARRIVE_RADIUS;
    for (let i = 0; i < ESCORTED.length; i++) {
      const dx = ESCORTED[i].position.x - to.x;
      const dz = ESCORTED[i].position.z - to.z;
      if (dx * dx + dz * dz > r * r) return;
    }
    st.step = step + 1;
    st.waited = 0; // progress: threats count again
  }

  /** Submits a command for `units` unless the same one (key) was sent recently; slot 'f' fighters / 'e' escorted */
  #cmd(st, slot, key, team, units, cmd) {
    const tick = this.world.tick;
    const k = `${key}:${units.length}`;
    if (st[`${slot}Key`] === k && tick - st[`${slot}Last`] < REISSUE_TICKS) return;
    st[`${slot}Key`] = k;
    st[`${slot}Last`] = tick;
    commandBus.submit({ ...cmd, team, units: units.map((u) => u.eid) });
  }

  hash(mix) { // only what decides future commands; teams ascending (sc.teams order, fixed for the mission)
    const teams = this.teams;
    if (!teams) return;
    for (let i = 0; i < teams.length; i++) {
      const s = this.st[teams[i]];
      if (!s) continue;
      mix(teams[i]); mix(s.step | 0); mix(s.waited | 0); mix(s.fLast | 0); mix(s.eLast | 0);
    }
  }

  dispose() { // [qa-k6 D2] module scratch must not keep units alive after the mission
    FIGHTERS.length = 0;
    ESCORTED.length = 0;
    RAW.length = 0;
    this.world = null;
  }
}

if (!getScript(NAME)) registerScript(NAME, K6w3Escape);
