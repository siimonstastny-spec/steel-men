// Steel Men AI – [AID1] Vehicles doctrine: deposit patrols (docs/roadmap/ai-doctrines.md, docs/notes/aid1-behaviour.md).
// difficulty.depositPatrol: from startAt, with at least minArmy army units, a squad of the fastest home combat
// vehicles (size, at least minSize; aircraft only with `air`) drives to an ore deposit the team KNOWS (explored by its
// fog of war, at least minDistance from the own HQ, no known armed enemy building within AID1.prowlEnemyRadius, not
// visited for `revisit` s). Deposits with known enemy trucks / buildings near them come first, then the nearest one.
// With `explore` and no such known deposit it scouts the nearest unexplored one (sites are map knowledge; it attacks
// only what it sees there) and turns away when an armed enemy building near its target becomes known on the way.
// Why no squad is out (army, pool, no deposit…) shows in summary() (status column squadsD) and ai.log.
// At the deposit it stays while enemies are seen there (attack-move fights them) and `stay` s after the last one;
// with nothing there it moves on to the next known deposit. Below retreatRatio of its start strength, or with no
// deposit left, it goes home and waits `cooldown` s. Squad: bb.prowl = { units: [eid] } (Military: away, never in a wave).
// Reads own units, the team's memory / fog and sim time only; commands through ai.issue → commandBus; no rng.
import { AID1 } from '../../config.js';
import { resolve } from '../../game/commands/CommandBus.js';
import { PRIORITY, dist, posOf, centroid, alive, strengthOf, Reason } from '../util.js';

const speedOf = (u) => u.stats?.mobility?.moveSpeed ?? 0;
const ACTIVE = 1;   // #knownAt: known enemies near a deposit
const DEFENDED = 2; // #knownAt: a known armed enemy building near it (never a target)
/** Why no deposit patrol is out (util Reason: text built only on change) */
const PROWL_WHY = {
  defended: () => 'base defended',
  start: (a) => `start ${a}s`,
  cooldown: (a) => `cooldown until ${a}s`,
  gather: () => 'wave gathering',
  army: (a, b) => `army ${a}<${b}`,
  noDeposit: (a, b) => `no deposit ≥${a} u known${b ? ' or unexplored' : ''}`,
  pool: (a, b, c, d) => `pool ${a}<${b} home vehicles (army ${c}, raid ${d})`,
};
const QUIET = ['defended']; // reasons not noted in ai.log (frequent)

export class ProwlManager {
  /** @param {import('../AiPlayer.js').AiPlayer} ai */
  constructor(ai) {
    this.ai = ai;
    this.cfg = ai.diff.depositPatrol;
    ai.bb.prowl = { units: [] };
    this.target = null;      // deposit the squad drives to / stands at
    this.arrivedAt = null;   // sim time it reached the deposit (renewed while enemies are there)
    this.initial = 0;        // squad strength when it left
    this.nextAt = 0;         // a new squad not before
    this.visited = new Map(); // deposit -> sim time it was left
    this.units = [];         // reused: live squad units
    this.stats = { squads: 0, visits: 0 };
    this.why = new Reason(ai, 'prowl', PROWL_WHY, QUIET); // why no squad is out now (summary, ai.log)
  }

  think(now) {
    const ai = this.ai;
    const cfg = this.cfg;
    const bb = ai.bb;
    const units = this.#live();
    // Military pulls the army home anyway; [AID1 r6] not for a far threat (bb.farThreat – only with attackPlan.main.homeRadius)
    if (bb.state === 'defend' && !bb.farThreat) { this.#end(units, now, 'defend', 0); this.why.set('defended'); return; }
    if (units.length) {
      let strength = 0;
      for (const u of units) strength += strengthOf(u);
      if (strength < this.initial * (cfg.retreatRatio ?? 0)) { this.#end(units, now, 'retreat', cfg.cooldown ?? 0); return; }
      const centre = centroid(units);
      // an armed enemy building seen near the target on the way (explore: it was unknown): the next deposit instead
      if (this.target && this.#knownAt(this.target) === DEFENDED) { this.visited.set(this.target, now); this.#aim(this.#pick(centre, now), now); }
      if (this.target && this.arrivedAt === null && dist(centre, this.target) < AID1.prowlArrival) this.arrivedAt = now;
      if (this.target && this.arrivedAt !== null) {
        if (this.#enemiesAt(this.target)) this.arrivedAt = now; // stay and fight
        else if (now - this.arrivedAt >= (cfg.stay ?? 0)) { // nothing there: the next known deposit
          this.visited.set(this.target, now);
          this.#aim(this.#pick(centre, now), now);
        }
      }
      if (!this.target) { this.#end(units, now, 'no known deposit', cfg.cooldown ?? 0); return; }
      const away = units.filter((u) => dist(posOf(u), this.target) > AID1.prowlArrival / 2);
      if (away.length) ai.military.order(away, 'attackMove', this.target, now, PRIORITY.normal);
      return;
    }
    // a new squad (this.why: what it waits for – status column squadsD, ai.log)
    if (now < (cfg.startAt ?? 0)) { this.why.set('start', cfg.startAt); return; }
    if (now < this.nextAt) { this.why.set('cooldown', Math.round(this.nextAt)); return; }
    if (bb.wave?.phase === 'gather') { this.why.set('gather'); return; }
    const army = ai.military.army.length;
    if (army < (cfg.minArmy ?? 0)) { this.why.set('army', army, cfg.minArmy); return; }
    const anchor = ai.perception.own.anchor;
    const deposit = anchor ? this.#pick(anchor, now) : null;
    if (!deposit) { this.why.set('noDeposit', cfg.minDistance ?? 0, Boolean(cfg.explore)); return; }
    const pool = ai.military.freeHome().filter((u) => !u.isMech && (cfg.air || !u.airborne))
      .sort((a, b) => speedOf(b) - speedOf(a) || a.eid - b.eid);
    const min = cfg.minSize ?? cfg.size;
    if (pool.length < min) { this.why.set('pool', pool.length, min, army, ai.military.harass?.units.length ?? 0); return; }
    const squad = pool.slice(0, cfg.size);
    bb.prowl.units = squad.map((u) => u.eid);
    this.initial = squad.reduce((s, u) => s + strengthOf(u), 0);
    this.stats.squads++;
    this.why.set(null);
    ai.note(`deposit patrol of ${squad.length} sent${ai.perception.isExplored(deposit) ? '' : ' (exploring)'}`);
    this.#aim(deposit, now);
    ai.military.order(squad, 'attackMove', deposit, now, PRIORITY.normal, true);
  }


  #aim(deposit, now) {
    this.target = deposit;
    this.arrivedAt = null;
    if (!deposit) return;
    this.stats.visits++;
    this.ai.tracker?.depositPatrol(now);
  }

  /** Squad eids → live units (writes the survivors back) */
  #live() {
    const ai = this.ai;
    const list = ai.bb.prowl.units;
    const out = this.units;
    out.length = 0;
    let n = 0;
    for (const eid of list) {
      const u = resolve(ai.world, eid);
      if (!alive(u) || u.inside || u.crewless || ai.bb.maintaining?.has(eid) || ai.bb.evacuating?.has(eid)) continue;
      list[n++] = eid;
      out.push(u);
    }
    list.length = n;
    return out;
  }

  /** Enemies the team sees now near a point (any unit or building) */
  #enemiesAt(point) {
    for (const e of this.ai.perception.visibleEnemies) if (dist(posOf(e), point) <= AID1.prowlEnemyRadius) return true;
    return false;
  }

  /**
   * Next known deposit from `from`: explored, not depleted, not the super node, ≥ minDistance from the HQ, not left
   * within `revisit` s, no known armed enemy building near it. Known enemy activity near it first, then the nearest.
   */
  #pick(from, now) {
    const ai = this.ai;
    const cfg = this.cfg;
    const p = ai.perception;
    const anchor = p.own.anchor;
    if (!anchor) return null;
    let best = null;
    let bestActive = false;
    let bestD = Infinity;
    // pass 0: deposits the team explored; pass 1 ([AID1] depositPatrol.explore, none known): unexplored ones – the
    // patrol scouts the nearest deposit (deposit sites are map knowledge, Economy uses them too; enemies there are not)
    for (let pass = 0; pass < (cfg.explore ? 2 : 1) && !best; pass++) for (const d of ai.world.economy?.deposits ?? []) {
      if (d.depleted || d.superNode || d === this.target || p.isExplored(d) !== (pass === 0)) continue;
      if (dist(d, anchor) < (cfg.minDistance ?? 0)) continue;
      if (now - (this.visited.get(d) ?? -Infinity) < (cfg.revisit ?? 0)) continue;
      const known = this.#knownAt(d);
      if (known === DEFENDED) continue;
      const active = known === ACTIVE;
      const dd = dist(from, d);
      if (best && (bestActive && !active)) continue;
      if (!best || (active && !bestActive) || dd < bestD || (dd === bestD && (d.x < best.x || (d.x === best.x && d.z < best.z)))) {
        best = d;
        bestActive = active;
        bestD = dd;
      }
    }
    return best;
  }

  /** What the team's memory knows near a deposit: DEFENDED (an armed building), ACTIVE (other enemies) or 0 */
  #knownAt(d) {
    let known = 0;
    for (const m of this.ai.perception.memory.values()) {
      if (dist(m, d) > AID1.prowlEnemyRadius) continue;
      if (m.isStructure && m.armed) return DEFENDED;
      known = ACTIVE;
    }
    return known;
  }

  #end(units, now, why, cooldown) {
    const bb = this.ai.bb;
    if (!bb.prowl.units.length) return;
    if (bb.rally && units.length && why !== 'defend') this.ai.military.order(units, 'move', bb.rally, now, PRIORITY.normal, true);
    bb.prowl.units = [];
    if (this.target) this.visited.set(this.target, now);
    this.target = null;
    this.arrivedAt = null;
    this.nextAt = now + cooldown;
    this.ai.note(`deposit patrol back (${why})`);
  }

  /** Console: "out 3, squads 2, deposits 5" / "prowl (army 2<4), squads 0, deposits 0" – why no squad is out */
  summary() {
    const n = this.ai.bb.prowl?.units.length ?? 0;
    const head = n ? `out ${n}` : `prowl (${this.why.text ?? '-'})`;
    return `${head}, squads ${this.stats.squads}, deposits ${this.stats.visits}`;
  }

  dispose() {
    if (this.ai.bb.prowl) this.ai.bb.prowl.units = [];
    this.visited.clear();
  }
}
