// Steel Men – [K10] script `clanJoins` (DESIGN kap. 5, R05 "Rudé sjednocení"): a defended clan settlement joins a player.
// The mission's trigger decides when the settlement is saved (wave beaten, zone held …) and starts
//   { "type": "script", "name": "clanJoins", "params": { "clan": "clanNW", … } }
// once per settlement. In init() (no update) the units of the clan side (optionally only those of `units`) change owner
// to ONE human team; optional reinforcements spawn for that team; the rest of the clan side becomes allied.
// Params:
//   clan       side id of the clan (required)
//   units      unit reference narrowing the transfer ('m:o1' = units standing in the settlement zone, 'tag:clanNW' …;
//              default: every unit of `clan`); only units owned by `clan` change
//   to         who gets the settlement: 'A' | 'B' (human slot = order of the human sides; solo → the only one),
//              'defender' (the human team with the most mobile units in `area`, ties → lower team, nobody → A),
//              or a side id (default config SCENARIO_K10.clanJoins.to)
//   area       zone for 'defender' and the reinforcement entry (default: `units` when it is a marker ref)
//   structures true (default config): buildings join too (their production queue is cancelled first – refund to the
//              clan); false = mobile units only. Entities and heroes never.
//   ally       true (default config): relation clan ↔ @players 'allied' (units outside `units` / spawned later fight along)
//   reinforce  [spawn specs] (as action spawn `units`) for the receiving team at `reinforceAt` (default `area`, else 'start')
//   markTag    tag for the joined units and the reinforcements;  counter: +1 per joined settlement;  flag: true when done
// Event `clanJoined` { clan, team, units, structures } (UI: portrait / hint). Deterministic: units of collectUnits
// (ascending eid), no randomness besides Forces' own spawn rules; state (receiver, eids) hashed.
import { SCENARIO_K10 } from '../../../config.js';
import { registerScript, getScript } from './index.js';
import { clearQueue } from '../../../units/OrderQueue.js';
import { isLive } from '../Zones.js';

const C = SCENARIO_K10.clanJoins;

const NAME = 'clanJoins';
const SLOTS = ['A', 'B'];
const DEFENDER = 'defender';

/** The human team that gets the settlement */
function receiver(sc, to, area) {
  const humans = sc.humanTeams;
  if (!humans.length) return -1;
  const slot = SLOTS.indexOf(to);
  if (slot >= 0) return humans[Math.min(slot, humans.length - 1)];
  if (to === DEFENDER) {
    if (!area) return humans[0];
    const units = sc.collectUnits(area, []); // ascending eid
    let best = humans[0];
    let bestN = 0;
    for (const team of humans) { // ascending team: ties keep the lower one
      let n = 0;
      for (const u of units) if (u.team === team && !u.isStructure && !u.isEntity) n++;
      if (n > bestN) { best = team; bestN = n; }
    }
    return best;
  }
  const t = sc.teams(to)[0];
  return t === undefined ? -1 : t;
}

export class ClanJoins {
  constructor() {
    this.done = false;
    this.team = -1;
    this.eids = []; // units that changed owner, in eid order
    this.spawned = 0;
  }

  init(sc, params) {
    const p = params ?? {};
    this.done = true;
    const clanTeams = sc.teams(p.clan);
    if (typeof p.clan !== 'string' || !clanTeams.length) { sc.warn(`clanJoins: unknown clan side "${p.clan}"`); return; }
    const area = p.area ?? (typeof p.units === 'string' && p.units.startsWith('m:') ? p.units : null);
    const team = receiver(sc, p.to ?? C.to, area);
    if (team < 0 || clanTeams.includes(team)) { sc.warn(`clanJoins: no receiving side for "${p.to ?? C.to}"`); return; }
    this.team = team;
    const structures = p.structures ?? C.structures;
    const heroes = sc.collectUnits('@hero', []);
    const units = sc.collectUnits(p.units ?? p.clan, []); // ascending eid
    let nStruct = 0;
    for (let i = 0; i < units.length; i++) {
      const u = units[i];
      if (!isLive(u) || u.isEntity || !clanTeams.includes(u.team) || heroes.includes(u)) continue;
      if (u.isStructure && !structures) continue;
      clearQueue(u); // the clan's queued orders must not run for the new owner (setOwner clears `order` and the queue)
      if (u.crew && typeof u.crew === 'object') clearQueue(u.crew);
      // queue items keep their team (Production item.team): the clan's queue is cancelled (refund to the clan, usual rules)
      if (u.isStructure) sc.world.production?.cancelProducer?.(u.eid);
      sc.setOwner(u, team); // team, crew of a robot, scnDriven off, colour refresh
      if (p.markTag) sc.tag(u, p.markTag);
      this.eids.push(u.eid ?? 0);
      if (u.isStructure) nStruct++;
    }
    if (p.ally ?? C.ally) sc.setRelation(p.clan, '@players', 'allied', 'clanJoins');
    if (Array.isArray(p.reinforce) && p.reinforce.length) {
      if (sc.forces?.spawnUnits) {
        this.spawned = sc.forces.spawnUnits(team, p.reinforce, p.reinforceAt ?? area ?? 'start', { tag: p.markTag ?? null });
      } else sc.warn('clanJoins: reinforce needs Forces');
    }
    if (p.counter) sc.setCounter(p.counter, (sc.counters[p.counter] ?? 0) + 1);
    if (p.flag) sc.setFlag(p.flag, true);
    if (sc.events?.wants('clanJoined')) {
      sc.emit('clanJoined', { clan: p.clan, team, units: this.eids.length - nStruct, structures: nStruct });
    }
  }

  hash(mix) {
    mix(this.done ? 1 : 0);
    mix(this.team);
    mix(this.spawned);
    mix(this.eids.length);
    for (let i = 0; i < this.eids.length; i++) mix(this.eids[i] | 0);
  }
}

// Registered by importing this file (k10/index.js); idempotent. Never import this file from scripts/index.js (cycle).
if (!getScript(NAME)) registerScript(NAME, ClanJoins);
