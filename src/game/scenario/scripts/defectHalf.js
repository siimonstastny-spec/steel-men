// Steel Men – [K3b-W3] script `defectHalf` (DESIGN kap. 5, M10 "Rozkol"): a share of a side's forces defects to another side.
// Started by the action { "type": "script", "name": "defectHalf", "params": { … } }; the defection happens once, in init()
// (the script has no update). Every `share`-th unit by eid defects – in co-op from EACH human team separately (units of
// team A and of team B are counted in their own eid order, so each player loses every 2nd of their own units).
// Params:
//   to        side the units defect to (required; a group → its first team)
//   from      side / group the units come from (default '@players'; units already owned by `to` are skipped)
//   share     0 < share ≤ 1 (default 0.5 = every 2nd unit: the 2nd, 4th … of each team by eid)
//   kind      'mobile' (default: mechs, vehicles, crews; no structures / entities) | 'mech' | 'vehicle' | 'crew' | 'structure' | 'any'
//   tag       only units carrying this scenario tag (default: every unit of `from`)
//   markTag   tag given to the defectors (so triggers / orders / autopilot can address them: 'tag:<markTag>')
//   counter   scenario counter set to the number of defectors;  flag: scenario flag set to true once done
// Heroes (@hero) never defect. A robot takes its crew along (Scenario.setOwner); robots and vehicles are repainted in the
// colour of the new side (a mech keeps its old paint after a capture, so its colour memory is reset here).
// Deterministic: units come from Scenario.collectUnits (ascending eid), no randomness, no allocation after init.
import { registerScript, getScript } from './index.js';
import { clearQueue } from '../../../units/OrderQueue.js';

const NAME = 'defectHalf';
const DEFAULT_SHARE = 0.5;
const DEFAULT_KIND = 'mobile';
const KINDS = ['mobile', 'mech', 'vehicle', 'crew', 'structure', 'any'];

/** Does the unit belong to the requested kind? Entities (scenario blocks) never defect. */
function kindOk(u, kind) {
  if (u.isEntity) return false;
  switch (kind) {
    case 'mech': return !!u.isMech;
    case 'vehicle': return !!u.isVehicle;
    case 'crew': return !u.isMech && !u.isVehicle && !u.isStructure;
    case 'structure': return !!u.isStructure;
    case 'any': return true;
    default: return !u.isStructure; // 'mobile'
  }
}

/** Repaints a unit in its owner's colour; a mech keeps the colour of its previous owner otherwise (ModularMech.colorTeam / part.paintTeam) */
function repaint(u) {
  if (u.isMech) {
    u.colorTeam = null; // wear the owner's colours again
    if (u.parts) for (const part of Object.values(u.parts)) part.paintTeam = undefined; // parts follow paintTeam
  }
  u.refreshTeamColor?.();
}

export class DefectHalf {
  constructor() {
    this.done = false;
    this.eids = []; // defectors in the order they were switched (hash + debugging: steelMen.world.scenario.scripts)
    this.params = null;
  }

  init(sc, params) {
    const p = params ?? {};
    this.params = p;
    const to = sc.teams(p.to)[0];
    const share = p.share ?? DEFAULT_SHARE;
    const kind = p.kind ?? DEFAULT_KIND;
    if (to === undefined) { sc.warn(`defectHalf: unknown side "${p.to}" (param "to")`); this.done = true; return; }
    if (!(share > 0 && share <= 1)) { sc.warn(`defectHalf: share ${share} outside 0 < share ≤ 1`); this.done = true; return; }
    if (!KINDS.includes(kind)) { sc.warn(`defectHalf: unknown kind "${kind}"`); this.done = true; return; }

    const fromTeams = sc.teams(p.from ?? '@players');
    const units = p.tag ? sc.collectUnits(`tag:${p.tag}`, []) : sc.collectUnits(p.from ?? '@players', []); // ascending eid
    const heroes = sc.collectUnits('@hero', []);
    const seen = new Array(sc.def.sides.length).fill(0); // units counted per team (co-op: A and B separately)
    for (let i = 0; i < units.length; i++) {
      const u = units[i];
      if (u.team === to || !fromTeams.includes(u.team) || !kindOk(u, kind) || heroes.includes(u)) continue;
      const j = seen[u.team]++;
      if (Math.floor((j + 1) * share) <= Math.floor(j * share)) continue; // share 0.5: j = 1, 3, 5 … (every 2nd)
      clearQueue(u); // the old owner's Shift queue must not start for the new one (setOwner only clears `order`); idempotent
      if (u.crew && typeof u.crew === 'object') clearQueue(u.crew);
      sc.setOwner(u, to); // team, crew of a robot, order cleared, colour refresh
      repaint(u);
      if (p.markTag) sc.tag(u, p.markTag);
      this.eids.push(u.eid ?? 0);
    }
    this.done = true;
    if (p.counter) sc.setCounter(p.counter, this.eids.length);
    if (p.flag) sc.setFlag(p.flag, true);
  }

  hash(mix) {
    mix(this.done ? 1 : 0);
    mix(this.eids.length);
    for (let i = 0; i < this.eids.length; i++) mix(this.eids[i] | 0);
  }
}

// Registered by importing this file (k3b/index.js); idempotent. Never import this file from scripts/index.js (cycle).
if (!getScript(NAME)) registerScript(NAME, DefectHalf);
