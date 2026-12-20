// Steel Men AI – [AID1] Defender doctrine at home (docs/roadmap/ai-doctrines.md, docs/notes/aid1-behaviour.md).
//   garrison (difficulty.garrison): a share of the army stays home for good and patrols in groups between points on
//     a ring around the HQ (point 0 = the approach in front of the base, Perception.frontDir); every legSeconds a
//     group patrols on to the next point. While the base is defended (state 'defend' / bb.homeDefense) Military leads
//     them like every other unit; afterwards they go back on patrol.
//   harvester guard (difficulty.harvesterGuard): a small squad stands at the remote deposit most own trucks mine
//     (farther than remoteDistance from the HQ), retreats below retreatRatio of its strength (and waits `cooldown` s,
//     also when it fell whole); with `react` it goes to an own truck hit within reactSeconds; with `flee` a hit truck
//     drives home for fleeSeconds (bb.fleeing); guard towers are wished next to remote mined deposits (Economy calls
//     wishes()). Attacked units outside the base also get reinforcements from Reinforce.js.
// Squads on the blackboard (Military keeps them out of waves, raids and the rest at the rally point):
//   bb.garrison = { units: [eid] } – home units;  bb.guard = { units: [eid] } – away from the base.
// Reads own units, sim time and the team's memory only; commands through ai.issue → commandBus; no rng.
import { AI, AID1 } from '../../config.js';
import { resolve } from '../../game/commands/CommandBus.js';
import { PRIORITY, dist, posOf, add, dirTo, rotate, alive, strengthOf, hpOf, Reason, unitValue } from '../util.js';
import { structureMatches } from '../AiData.js';
import { techOf } from './Tech.js';

/** Order of candidates for the garrison: robots before vehicles, nearest the HQ first, then eid */
const byHome = (anchor) => (a, b) => (a.isMech ? 0 : 1) - (b.isMech ? 0 : 1)
  || dist(posOf(a), anchor) - dist(posOf(b), anchor) || a.eid - b.eid;
/** [AID1 r7] garrison.weakest: cheapest (unitValue) first, then eid */
const byValue = (a, b) => unitValue(a) - unitValue(b) || a.eid - b.eid;
const speedOf = (u) => u.stats?.mobility?.moveSpeed ?? 0;
/** Why the garrison / the guard does nothing now (util Reason: text built only on change) */
const GARRISON_WHY = {
  start: (a) => `start ${a}s`,
  army: (a) => `army ${a}`,
  defended: () => 'base defended',
  short: (a, b, c) => `short ${a}/${b}: no free home unit (army ${c})`,
};
const GUARD_WHY = {
  defended: () => 'base defended',
  start: (a) => `start ${a}s`,
  noDeposit: (a) => `no deposit mined beyond ${a}`,
  cooldown: (a) => `cooldown until ${a}s`,
  small: (a, b) => `army ${a} < ${b} per guard unit`,
  noUnit: (a, b) => `no free home unit (army ${a}, garrison ${b})`,
  repair: () => 'in repair',
  reacting: () => 'reacting',
  main: () => 'main attack on',
};
const QUIET = ['defended']; // reasons not noted in ai.log (frequent)

export class GarrisonManager {
  /** @param {import('../AiPlayer.js').AiPlayer} ai */
  constructor(ai) {
    this.ai = ai;
    this.cfg = ai.diff.garrison?.enabled ? ai.diff.garrison : null;
    this.guardCfg = ai.diff.harvesterGuard?.enabled ? ai.diff.harvesterGuard : null;
    if (this.cfg) ai.bb.garrison = { units: [] };
    if (this.guardCfg) ai.bb.guard = { units: [] };
    this.groups = [];        // patrol group i: { leg, nextAt }
    this.members = [];       // reused: live garrison units
    this.guardUnits = [];    // reused: live guard units
    this.send = [];          // reused: eids of one command
    this.ring = [];          // reused patrol points { x, z }
    this.mined = new Map();  // reused: remote deposit -> own trucks mining it
    this.remote = [];        // reused: remote mined deposits
    this.guard = { deposit: null, initial: 0, nextAt: 0, had: false, reacting: false };
    this.truckHp = new Map();   // own truck eid -> hp at the last scan (#trucksHit)
    this.truckSeen = new Map(); // reused swap map
    this.alert = null;          // { x, z, time } – the latest own truck hit
    if (this.guardCfg?.flee) ai.bb.fleeing = new Map(); // truck eid -> sim time its flight home ends (Economy reads it)
    this.stats = { legs: 0, guardSent: 0, towerWishes: 0, fled: 0, reactions: 0 };
    this.away = [];             // reused: squad units not at their point yet (#away)
    this.whys = { garrison: new Reason(ai, 'garrison', GARRISON_WHY, QUIET), guard: new Reason(ai, 'guard', GUARD_WHY, QUIET) }; // summary, ai.log
  }

  think(now) {
    const ai = this.ai;
    if (!ai.perception.own.anchor || !ai.military) return;
    // Military leads everybody now; [AID1 r6] not for a threat far from the HQ (bb.farThreat, attackPlan.main.homeRadius):
    // the garrison patrols on and the guard forms (Military #defend leaves them alone then)
    const busy = (ai.bb.state === 'defend' && !ai.bb.farThreat) || Boolean(ai.bb.homeDefense);
    if (this.cfg) this.#garrison(now, busy);
    if (this.guardCfg) this.#guard(now, busy);
  }

  /**
   * Squad eids → live units that take orders now (`out`); writes the survivors back into `list`. keep = members that
   * live but cannot take orders for a while (in repair / a bay, evacuating) stay in `list` (harvester guard: a guard
   * in repair has not fallen); otherwise they leave the squad. Dead units and robots without a crew always leave it.
   */
  #live(list, out, keep = false) {
    const ai = this.ai;
    const bb = ai.bb;
    out.length = 0;
    let n = 0;
    for (const eid of list) {
      const u = resolve(ai.world, eid);
      if (!alive(u) || (u.isMech && !u.active) || eid === bb.scoutEid) continue;
      if (u.inside || bb.maintaining?.has(eid) || bb.evacuating?.has(eid)) {
        if (keep) list[n++] = eid;
        continue;
      }
      list[n++] = eid;
      out.push(u);
    }
    list.length = n;
    return out;
  }

  // ---------- garrison patrol ----------

  #garrison(now, busy) {
    const ai = this.ai;
    const cfg = this.cfg;
    const g = ai.bb.garrison;
    const units = this.#live(g.units, this.members);
    const why = this.whys.garrison;
    if (now < (cfg.startAt ?? 0)) { why.set('start', cfg.startAt); return; }
    const mil = ai.military;
    const army = mil.army.length;
    const want = Math.min(cfg.max ?? Infinity, Math.max(Math.min(cfg.min ?? 0, army), Math.round(army * (cfg.share ?? 0))));
    const anchor = ai.perception.own.anchor;
    if (!want) why.set('army', army);
    else if (busy) why.set('defended');
    if (units.length > want) {
      // the newest members leave the patrol and go to the rally point (Military #rest takes over)
      const extra = units.splice(want);
      g.units.length = want;
      if (ai.bb.rally && !busy) mil.order(extra, 'attackMove', ai.bb.rally, now, PRIORITY.low, true);
    } else if (units.length < want) {
      // [AID1 r7] garrison.weakest: refilled from the weakest home units (unitValue) – the strongest go with the main attack
      const home = mil.homeUnits().filter((u) => !u.airborne && !g.units.includes(u.eid)).sort(cfg.weakest ? byValue : byHome(anchor));
      for (const u of home) {
        if (units.length >= want) break;
        units.push(u);
        g.units.push(u.eid);
      }
      if (units.length < want) why.set('short', units.length, want, army);
    }
    if (busy || !units.length) { for (const gr of this.groups) gr.nextAt = 0; return; } // new legs after the fight
    if (units.length >= want) why.set(null);
    this.#ringPoints(anchor);
    const size = Math.max(1, cfg.groupSize ?? units.length);
    const count = Math.ceil(units.length / size);
    const points = this.ring.length;
    for (let i = 0; i < count; i++) {
      const gr = this.groups[i] ??= { leg: Math.round((i * points) / count), nextAt: 0 };
      const due = now >= gr.nextAt;
      if (due) {
        if (gr.nextAt > 0) gr.leg++;
        gr.nextAt = now + (cfg.legSeconds ?? AID1.defaults.legSeconds);
        this.stats.legs++;
      }
      if (techOf(ai).danger) { // [SW1] strike circle / radiation zone somewhere: legs around it
        this.#patrolAround(gr, units, i * size, Math.min(units.length, (i + 1) * size), due, now, `garrison:${i}`);
        continue;
      }
      const point = this.ring[gr.leg % points];
      this.send.length = 0;
      for (let k = i * size; k < Math.min(units.length, (i + 1) * size); k++) {
        const u = units[k];
        if (due || u.order?.type !== 'patrol') this.send.push(u.eid);
      }
      if (!this.send.length) continue;
      for (const eid of this.send) mil.lastOrder.set(eid, { type: 'patrol', x: point.x, z: point.z, time: now });
      ai.issue({ type: 'patrol', units: [...this.send], point: { x: point.x, z: point.z }, queued: false },
        { priority: PRIORITY.low, key: `garrison:${i}` });
    }
  }

  /**
   * [SW1] Patrol of one group (units[from … to − 1]) while a strike circle / radiation zone exists: the next point of
   * the ring that every member reaches without crossing one. Members inside are led out by TechManager.evacuate. No
   * such point: members whose patrol crosses the danger stop and the group waits; it walks on once the danger is over.
   */
  #patrolAround(gr, units, from, to, due, now, key) {
    const ai = this.ai;
    const tech = techOf(ai);
    const free = [];
    for (let k = from; k < to; k++) if (!tech.dangerAt(units[k].position.x, units[k].position.z)) free.push(units[k]);
    // (not again within resendSeconds: the formation spot of a member may lie a bit nearer to the danger than the point)
    const resend = ai.diff.tech?.evacuate?.resendSeconds ?? 0;
    const crosses = (u) => u.order?.type === 'patrol' && tech.crossesDanger(u.order.points[0], u.order.points[1])
      && now - (ai.military.lastOrder.get(u.eid)?.time ?? -Infinity) >= resend;
    const n = this.ring.length;
    let point = null;
    for (let k = 0; k < n && !point; k++) {
      const p = this.ring[(gr.leg + k) % n];
      if (free.some((u) => tech.crossesDanger(u.position, p))) continue;
      point = p;
      gr.leg += k;
    }
    const send = free.filter((u) => (point ? due || u.order?.type !== 'patrol' || crosses(u) : crosses(u))).map((u) => u.eid);
    if (!send.length) return;
    if (!point) { ai.issue({ type: 'stop', units: send }, { priority: PRIORITY.normal, key }); return; }
    for (const eid of send) ai.military.lastOrder.set(eid, { type: 'patrol', x: point.x, z: point.z, time: now });
    ai.issue({ type: 'patrol', units: send, point: { x: point.x, z: point.z }, queued: false }, { priority: PRIORITY.low, key });
  }

  /** Patrol points: cfg.points on a ring of cfg.radius around the HQ, the first one towards the approach (reused) */
  #ringPoints(anchor) {
    const cfg = this.cfg;
    const n = Math.max(2, cfg.points ?? AID1.defaults.points);
    const front = this.ai.perception.frontDir();
    for (let i = 0; i < n; i++) {
      const p = add(anchor, rotate(front, (i * 2 * Math.PI) / n), cfg.radius ?? AI.rallyDistance);
      const slot = this.ring[i] ??= { x: 0, z: 0 };
      slot.x = p.x;
      slot.z = p.z;
    }
    this.ring.length = n;
  }

  /**
   * Garrison units at home now (metrics): within AID1.garrisonHomeRadius × AI.baseRadius of the HQ and on patrol – or
   * fighting there while the base is defended (Military leads them then, their order is not a patrol)
   */
  patrolling() {
    const ai = this.ai;
    const g = ai.bb.garrison;
    const anchor = ai.perception.own.anchor;
    if (!g?.units.length || !anchor) return 0;
    const busy = (ai.bb.state === 'defend' && !ai.bb.farThreat) || Boolean(ai.bb.homeDefense); // as in think()
    let n = 0;
    for (const eid of g.units) {
      const u = resolve(ai.world, eid);
      if (alive(u) && (busy || u.order?.type === 'patrol') && dist(posOf(u), anchor) <= AI.baseRadius * AID1.garrisonHomeRadius) n++;
    }
    return n;
  }

  // ---------- harvester guard ----------

  /** Remote deposits own trucks mine now (this.remote, nearest the HQ first, ties by position) and their truck counts (this.mined) */
  #remoteDeposits() {
    const ai = this.ai;
    const anchor = ai.perception.own.anchor;
    const far = this.guardCfg.remoteDistance ?? AI.baseRadius;
    this.mined.clear();
    this.remote.length = 0;
    for (const v of ai.perception.own.harvesters) {
      const d = v.order?.type === 'harvest' ? v.order.deposit : null;
      // [AID1] harvesterGuard.node: the super node counts too (the guard stands where most own trucks mine)
      if (!d || (d.superNode && !this.guardCfg.node) || d.depleted || dist(d, anchor) < far) continue;
      if (!this.mined.has(d)) this.remote.push(d);
      this.mined.set(d, (this.mined.get(d) ?? 0) + 1);
    }
    this.remote.sort((a, b) => dist(a, anchor) - dist(b, anchor) || a.x - b.x || a.z - b.z); // deposits have no eid
    return this.remote;
  }

  #guard(now, busy) {
    const ai = this.ai;
    const cfg = this.guardCfg;
    const g = ai.bb.guard;
    const s = this.guard;
    const units = this.#live(g.units, this.guardUnits, true); // members in repair stay members
    if (s.had && !g.units.length) { // the whole guard fell: wait like after a retreat
      s.nextAt = now + (cfg.cooldown ?? 0);
      s.deposit = null;
      ai.note('harvester guard lost');
    }
    s.had = g.units.length > 0;
    if (cfg.flee || cfg.react) this.#trucksHit(now); // trucks run home also while the base is defended
    const anchor = ai.perception.own.anchor;
    // react: a truck hit within reactSeconds – the guard goes there (also before startAt / without a remote deposit)
    const alert = cfg.react && this.alert && now - this.alert.time <= (cfg.reactSeconds ?? 0) ? this.alert : null;
    if (busy) {
      // the base is defended (Military leads the home units; the guard is not one of them): a standing guard still
      // answers a hit truck outside the base, no new guard is formed from the defenders
      if (alert && units.length && dist(alert, anchor) > AI.baseRadius) this.#react(units, now);
      else { s.reacting = false; this.whys.guard.set('defended'); }
      return;
    }
    // [AID1 r5] a main attack (attackPlan.main, all-in) is on: the guard joins it (back to the rally point, where the
    // gathering wave takes it) and none is formed until it is over – the guard must not eat the main attack's units
    if (ai.attackPlan?.main && ai.bb.state === 'attack' && ai.bb.allIn) {
      s.reacting = false;
      this.#endGuard(units, now, 'main attack', 0);
      this.whys.guard.set('main');
      return;
    }
    // armyPerUnit (Defender): one guard unit per armyPerUnit army units, at most `size` – a small army stays home
    const army = ai.military.army.length;
    const size = cfg.armyPerUnit > 0 ? Math.min(cfg.size ?? 0, Math.floor(army / cfg.armyPerUnit)) : (cfg.size ?? 0);
    const remote = now >= (cfg.startAt ?? 0) ? this.#remoteDeposits() : null;
    let deposit = null;
    for (const d of remote ?? []) if (!deposit || this.mined.get(d) > this.mined.get(deposit)) deposit = d; // most trucks, then nearest
    if (!deposit && !alert) {
      s.reacting = false;
      this.#endGuard(units, now, 'no remote deposit', 0);
      if (remote) this.whys.guard.set('noDeposit', cfg.remoteDistance);
      else this.whys.guard.set('start', cfg.startAt);
      return;
    }
    // strength of every member (one in repair still counts: it comes back)
    let strength = 0;
    for (const eid of g.units) { const u = resolve(ai.world, eid); if (u) strength += strengthOf(u); }
    if (units.length && strength < s.initial * (cfg.retreatRatio ?? 0)) { s.reacting = false; this.#endGuard(units, now, 'retreat', cfg.cooldown ?? 0); return; }
    if (!size && !g.units.length) this.whys.guard.set('small', army, cfg.armyPerUnit);
    else if (g.units.length < size) {
      if (now < s.nextAt) this.whys.guard.set('cooldown', Math.round(s.nextAt));
      else {
        const pool = ai.military.freeHome().filter((u) => !u.airborne).sort((a, b) => speedOf(b) - speedOf(a) || a.eid - b.eid);
        const before = g.units.length;
        for (const u of pool) {
          if (g.units.length >= size) break;
          units.push(u);
          g.units.push(u.eid);
          strength += strengthOf(u);
        }
        if (g.units.length > before) { s.initial = strength; s.had = true; }
        else if (!units.length) this.whys.guard.set('noUnit', army, ai.bb.garrison?.units.length ?? 0);
      }
    }
    if (!units.length) { s.reacting = false; if (g.units.length) this.whys.guard.set('repair'); return; }
    if (alert) { this.#react(units, now); return; }
    s.reacting = false;
    const point = add(deposit, dirTo(deposit, anchor), AID1.guardTowerOffset);
    if (s.deposit !== deposit) {
      s.deposit = deposit;
      this.stats.guardSent++;
      ai.note(`harvester guard of ${units.length} to deposit (${Math.round(deposit.x)}, ${Math.round(deposit.z)})`);
    }
    this.whys.guard.set(null);
    // only units away from the spot (an attack-move that arrived ends; re-sending it every think would cost APM)
    this.#away(units, point);
    if (this.away.length) ai.military.order(this.away, 'attackMove', point, now, PRIORITY.low);
  }

  /** The guard goes to the latest hit truck (the attackers are there); a reaction counts once until its alert ends */
  #react(units, now) {
    const s = this.guard;
    if (!s.reacting) {
      s.reacting = true;
      this.stats.reactions++;
      this.ai.note(`harvester guard of ${units.length} reacts to a hit truck (${Math.round(this.alert.x)}, ${Math.round(this.alert.z)})`);
    }
    this.whys.guard.set('reacting');
    this.#away(units, this.alert); // only units not there yet (APM)
    if (this.away.length) this.ai.military.order(this.away, 'attackMove', this.alert, now, PRIORITY.high);
  }

  /** this.away = units farther than AI.gatherRadius from a point (reused) */
  #away(units, point) {
    this.away.length = 0;
    for (const u of units) if (dist(posOf(u), point) > AI.gatherRadius) this.away.push(u);
  }

  #endGuard(units, now, why, cooldown) {
    const s = this.guard;
    const g = this.ai.bb.guard;
    if (!g.units.length) return;
    if (this.ai.bb.rally) this.ai.military.order(units, 'move', this.ai.bb.rally, now, PRIORITY.normal, true);
    g.units.length = 0;
    s.deposit = null;
    s.had = false;
    s.nextAt = now + cooldown;
    this.ai.note(`harvester guard back (${why})`);
  }

  /**
   * Own trucks that lost HP since the last scan (AID1.truckHitHp): the latest one is this.alert (react); with
   * harvesterGuard.flee a hit truck farther than fleeDistance from the HQ drives home (bb.fleeing: Economy gives it no
   * harvest order for fleeSeconds; same rate-limiter key as Economy's harvest order, so a queued one is replaced).
   */
  #trucksHit(now) {
    const ai = this.ai;
    const cfg = this.guardCfg;
    const fleeing = ai.bb.fleeing;
    const anchor = ai.perception.own.anchor;
    if (fleeing) for (const [eid, until] of fleeing) if (until <= now) fleeing.delete(eid);
    const seen = this.truckSeen;
    seen.clear();
    for (const v of ai.perception.own.harvesters) {
      if (!alive(v) || v.inside) continue;
      const { hp } = hpOf(v);
      seen.set(v.eid, hp);
      const before = this.truckHp.get(v.eid);
      if (before === undefined || before - hp < AID1.truckHitHp) continue;
      const p = v.position;
      if (this.alert) { this.alert.x = p.x; this.alert.z = p.z; this.alert.time = now; } else this.alert = { x: p.x, z: p.z, time: now };
      if (!fleeing || fleeing.has(v.eid) || dist(p, anchor) <= (cfg.fleeDistance ?? 0)) continue;
      fleeing.set(v.eid, now + (cfg.fleeSeconds ?? 0));
      this.stats.fled++;
      const home = add(anchor, dirTo(anchor, p), AID1.fleeHomeDistance);
      ai.issue({ type: 'move', units: [v.eid], point: { x: home.x, z: home.z }, queued: false },
        { priority: PRIORITY.high, key: `harvest:${v.eid}` });
    }
    this.truckSeen = this.truckHp;
    this.truckHp = seen;
  }

  /**
   * Economy wishes: one guard tower (@tower) at a time next to a remote mined deposit without an own tower within
   * AID1.guardTowerRadius, at most harvesterGuard.towers such deposits guarded, only with towerMinOre ore in store.
   * [AID1 r5] nodeTowers: up to that many towers at the super node while own trucks mine it (its edge towards the HQ,
   * within node radius + AID1.guardTowerRadius) – the node is the late-game ore when the normal deposits run dry.
   */
  wishes(list, now) {
    const cfg = this.guardCfg;
    const ai = this.ai;
    if (!cfg || !(cfg.towers > 0 || cfg.nodeTowers > 0) || now < (cfg.startAt ?? 0) || !ai.construction) return;
    const eco = ai.world.economy;
    if (!eco || eco.amount(ai.team, 'ore') < (cfg.towerMinOre ?? 0)) return;
    const own = ai.perception.own;
    const anchor = own.anchor;
    if (!anchor) return;
    let guarded = 0;
    let open = null;
    let node = null;
    for (const d of this.#remoteDeposits()) {
      if (d.superNode) { node = d; continue; } // only with harvesterGuard.node (#remoteDeposits)
      if (this.#towersAt(d, AID1.guardTowerRadius, 1)) guarded++;
      else open ??= d;
    }
    const priority = PRIORITY[cfg.towerPriority] ?? PRIORITY.normal;
    if (node && cfg.nodeTowers > 0 && this.#towersAt(node, (node.radius ?? 0) + AID1.guardTowerRadius, cfg.nodeTowers) < cfg.nodeTowers) {
      this.stats.towerWishes++;
      list.push({ value: '@tower', count: ai.construction.ownedCount('@tower') + 1, priority,
        near: add(node, dirTo(node, anchor), (node.radius ?? 0) + AID1.guardTowerOffset) });
      return; // one tower wish at a time
    }
    if (!open || !(cfg.towers > 0) || guarded >= cfg.towers) return;
    this.stats.towerWishes++;
    list.push({ value: '@tower', count: ai.construction.ownedCount('@tower') + 1, priority,
      near: add(open, dirTo(open, anchor), AID1.guardTowerOffset) });
  }

  /** Own towers (built or being built) within `radius` of a point, counted up to `max` */
  #towersAt(p, radius, max) {
    let n = 0;
    for (const st of this.ai.perception.own.structures) {
      if (dist(posOf(st), p) <= radius && structureMatches('@tower', st.unitId) && ++n >= max) break;
    }
    return n;
  }

  /**
   * Console: "garrison 4, guard 2@120,-340, legs 12, reactions 1, fled 3" + why a part does nothing now, e.g.
   * "garrison 0 (army 0), guard 0 (no free home unit (army 1, garrison 1)), …"
   */
  summary() {
    const g = this.ai.bb.garrison?.units.length ?? 0;
    const d = this.ai.bb.guard?.units.length ?? 0;
    const at = this.guard.deposit ? `@${Math.round(this.guard.deposit.x)},${Math.round(this.guard.deposit.z)}` : '';
    const gw = this.whys.garrison.text;
    const dw = this.whys.guard.text;
    const gs = this.cfg ? `garrison ${g}${gw ? ` (${gw})` : ''}, ` : '';
    const ds = this.guardCfg ? `guard ${d}${at}${dw ? ` (${dw})` : ''}, ` : '';
    return `${gs}${ds}legs ${this.stats.legs}, reactions ${this.stats.reactions}, fled ${this.stats.fled}`;
  }

  dispose() {
    if (this.ai.bb.garrison) this.ai.bb.garrison.units.length = 0;
    if (this.ai.bb.guard) this.ai.bb.guard.units.length = 0;
    this.ai.bb.fleeing?.clear();
    this.mined.clear();
    this.truckHp.clear();
    this.truckSeen.clear();
  }
}
