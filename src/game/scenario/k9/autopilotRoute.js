// Steel Men – [K9] test driver 'autopilot:route' (mission `test.autopilot: "route"`, docs/notes/k9-w1.md): drives the human
// side(s) step by step for missions without a base (squad, stealth, escape) that autopilot:destroyObjectives cannot finish.
//   params { steps: [ { at: ref | [ref per human team], until?: flag, radius? } ], team?: n, place?: [{ unit, n, at? }…] }
// `place` (test-only extra units) as in scripts/autopilot.js: on the first think tick every driven team (ascending) gets
// the whole list in order at `at` (default its own start) through Forces.spawnUnits, tag 'autopilot' – same eids every run.
// Every SCENARIO.autopilot.everyTicks the current step = the first one whose `until` flag is not set (a step without `until`
// is the last one). All mobile units of a team (fighters and crews, not the hero) attack-move to the step point; once
// there, only strays further than radius × 3 (default SCENARIO.autopilot.holdRadius) are called back. With `at` as an array the
// i-th human team (ascending) takes entry i % length (co-op: two photo spots, two shafts…).
// The hero (hero safety of scripts/autopilot.js) keeps HERO_SAFE_DIST behind the group and walks away from threats; it goes
// to the step point only when it is alone, or when the point is a hero zone of the mission and the group cleared it.
// Plays only through commandBus commands (like scripts/autopilot.js), reads simulation state in eid order → reproducible.
// For tests only (?autopilot=1 / missionTest): never in a normal game or in multiplayer.
import { commandBus } from '../../commands/CommandBus.js';
import { SCENARIO } from '../../../config.js';
import { isLive } from '../Zones.js';
import { registerScript } from '../scripts/index.js';
import { placeTestUnits, takeHeroes, heroCommand, heroMemory, heroZones, heroMayEnter, trailSpot } from '../scripts/autopilot.js';

const { everyTicks: EVERY_TICKS, reissueTicks: REISSUE_TICKS, holdRadius: HOLD_RADIUS, strayFactor: STRAY_FACTOR } = SCENARIO.autopilot;
const MOBILE_LISTS = ['mechs', 'vehicles', 'crews'];
const MOVERS = []; // scratch: movers of one team (single-threaded, not re-entrant)
const HEROES = []; // scratch: hero carriers of one team
const GOAL = { x: 0, z: 0 }; // scratch: hero spot
const MID = { x: 0, z: 0 };  // scratch: group centroid
const byEid = (a, b) => a.eid - b.eid;

/** Live mobile units of a team that take orders, by eid (into the scratch `out`) */
function moversOf(world, team, out) {
  out.length = 0;
  for (let l = 0; l < MOBILE_LISTS.length; l++) {
    const list = world[MOBILE_LISTS[l]];
    for (let i = 0; i < list.length; i++) {
      const u = list[i];
      if (u.team === team && isLive(u) && !u.inside && !u.isEntity && typeof u.moveTo === 'function') out.push(u);
    }
  }
  return out.sort(byEid);
}

class RouteAutopilot {
  constructor() {
    this.params = {};
    this.st = {}; // per team: { step, last, key, n }
    this.placed = false; // params.place done (first think tick; the units themselves are hashed)
    this.zones = []; // zone refs the mission needs the hero in (heroZones)
  }

  init(sc, p) {
    this.params = p ?? {};
    this.zones = heroZones(sc.def);
    if (!Array.isArray(this.params.steps) || !this.params.steps.length) sc.warn('autopilot:route: params.steps missing');
  }

  update(sc) {
    const world = sc.world;
    if (world.tick % EVERY_TICKS !== 0) return;
    const teams = this.params.team != null ? [this.params.team] : sc.teams('@players');
    if (!this.placed) { this.placed = true; placeTestUnits(sc, teams, this.params.place); }
    const steps = this.params.steps;
    if (!steps?.length) return;
    let index = steps.length - 1;
    for (let s = 0; s < steps.length; s++) if (!steps[s].until || sc.flags[steps[s].until] !== true) { index = s; break; }
    const step = steps[index];
    for (let i = 0; i < teams.length; i++) {
      const team = teams[i];
      const movers = moversOf(world, team, MOVERS);
      const heroes = takeHeroes(movers, HEROES);
      if (!movers.length && !heroes.length) continue;
      const ref = Array.isArray(step.at) ? step.at[i % step.at.length] : step.at;
      const p = sc.points(ref, sc.def.sides[team]?.id ?? null)[0];
      if (!p) { sc.warn(`autopilot:route: no point "${ref}"`); continue; }
      const st = heroMemory(this.st[team] ??= { step: -1, last: -Infinity, key: -1, n: 0 });
      const limit = (step.radius ?? HOLD_RADIUS) * (st.step === index ? STRAY_FACTOR : 1);
      const lim2 = limit * limit;
      if (heroes.length) heroCommand(sc, team, heroes, st, this.#heroGoal(sc, step, ref, p, movers, heroes[0], st), movers);
      HEROES.length = 0;
      if (!movers.length) { st.step = index; continue; }
      let n = 0;
      for (let k = 0; k < movers.length; k++) if ((movers[k].position.x - p.x) ** 2 + (movers[k].position.z - p.z) ** 2 > lim2) n++;
      st.step = index;
      if (!n) continue;
      if (st.key === index && st.n === n && world.tick - st.last < REISSUE_TICKS) continue;
      st.key = index;
      st.n = n;
      st.last = world.tick;
      const units = new Array(n); // the command keeps its own array (recorded / replayed)
      for (let k = 0, j = 0; k < movers.length; k++) {
        if ((movers[k].position.x - p.x) ** 2 + (movers[k].position.z - p.z) ** 2 > lim2) units[j++] = movers[k].eid;
      }
      commandBus.submit({ type: 'attackMove', team, units, point: { x: p.x, z: p.z } });
    }
    MOVERS.length = 0;
  }

  /** Hero spot: the step point when alone or at a cleared hero zone, else HERO_SAFE_DIST behind the group */
  #heroGoal(sc, step, ref, p, movers, hero, st) {
    if (!movers.length) { st.hw = -1; GOAL.x = p.x; GOAL.z = p.z; return GOAL; }
    MID.x = 0; MID.z = 0;
    for (let k = 0; k < movers.length; k++) { MID.x += movers[k].position.x; MID.z += movers[k].position.z; }
    MID.x /= movers.length; MID.z /= movers.length;
    const limit = (step.radius ?? HOLD_RADIUS) * STRAY_FACTOR;
    const groupAtP = (MID.x - p.x) ** 2 + (MID.z - p.z) ** 2 <= limit * limit;
    const heroZone = this.zones.includes(ref);
    if (heroZone && heroMayEnter(sc, hero, ref, st, groupAtP)) { GOAL.x = p.x; GOAL.z = p.z; return GOAL; }
    return trailSpot(p, MID, hero, groupAtP, GOAL, heroZone);
  }

  hash(mix) { // only what decides future commands
    for (const k of Object.keys(this.st).sort()) { mix(Number(k)); mix(this.st[k].step); mix(this.st[k].last | 0); mix(this.st[k].key | 0); mix(this.st[k].n | 0); mix(this.st[k].hl | 0); mix(this.st[k].hw | 0); }
  }
}

registerScript('autopilot:route', RouteAutopilot);
