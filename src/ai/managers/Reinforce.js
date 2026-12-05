// Steel Men AI – [P2711-W4] reinforcements and supply (difficulty.json attackPlan.reinforce / .supply).
// Reinforcements: an own unit outside the base (farther than AI.baseRadius from the HQ – the base itself is the
// Strategy 'defend' state) that lost HP since the last scan is "attacked". After difficulty.reactionDelay s a group of
// home units (share × home units, at least min, at most max, nearest to the spot first) attack-moves there; the group
// is bb.reinforce = { units: Set, point, since } (Military keeps it out of waves and #rest). It goes back to the rally
// point after calmSeconds without a new hit; a new group only after cooldown s. Not while defending the base.
// Supply: with canRequestSupply(world, team).ok (no HQ, no builder, no vehicle factory, at least one building, money,
// no cooldown – src/game/Supply.js) the AI sends the same requestSupply command as the player's button.
// Reads only own units (the player sees them too) and sim time; commands go through ai.issue → commandBus.
import { AI } from '../../config.js';
import { PRIORITY, dist, posOf, alive, hpOf } from '../util.js';
import { resolve } from '../../game/commands/CommandBus.js';
import { canRequestSupply } from '../../game/Supply.js';
import { supplyCommand } from '../../game/commands/supplyCommands.js';
import { REINFORCE_MIN_HP_DROP } from '../AiData.js';

export class ReinforceManager {
  /** @param {import('../AiPlayer.js').AiPlayer} ai */
  constructor(ai) {
    this.ai = ai;
    this.cfg = ai.attackPlan.cfg;
    this.hp = new Map();     // own unit eid -> hp at the last scan
    this.seen = new Map();   // reused swap map for the next scan
    this.alert = null;       // { point: {x, z}, since, last } – latest hit outside the base
    this.nextAt = 0;         // sim time a new group may be formed
    this.supplyAt = 0;       // next supply check
    this.stats = { groups: 0, supply: 0, hits: 0 };
  }

  think(now) {
    this.#supply(now);
    const cfg = this.cfg.reinforce;
    if (!cfg?.enabled) return;
    this.#scan(now);
    const ai = this.ai;
    const bb = ai.bb;
    if (bb.state === 'defend') { this.#release('defend'); return; } // Military pulls the army home anyway
    const g = bb.reinforce;
    if (g) {
      const units = [...g.units].map((eid) => resolve(ai.world, eid)).filter((u) => alive(u) && (u.isMech ? u.active : true));
      g.units = new Set(units.map((u) => u.eid));
      if (!units.length) { this.#release('lost'); return; }
      if (!this.alert || now - this.alert.last >= cfg.calmSeconds) {
        if (bb.rally) ai.military.order(units, 'attackMove', bb.rally, now, PRIORITY.normal, true);
        this.#release('calm');
        return;
      }
      g.point = this.alert.point;
      ai.military.order(units, 'attackMove', g.point, now, PRIORITY.high);
      return;
    }
    const a = this.alert;
    if (!a || now - a.last >= cfg.calmSeconds) { this.alert = null; return; }
    if (now - a.since < (ai.diff.reactionDelay ?? 0) || now < this.nextAt) return;
    const point = a.point;
    const pool = ai.military.freeHome() // [AID1] the garrison stays on its patrol
      .sort((x, y) => dist(posOf(x), point) - dist(posOf(y), point) || x.eid - y.eid);
    const count = Math.min(cfg.max, pool.length, Math.max(cfg.min, Math.ceil(pool.length * cfg.share)));
    if (count <= 0) return;
    const units = pool.slice(0, count);
    bb.reinforce = { units: new Set(units.map((u) => u.eid)), point, since: now };
    this.stats.groups++;
    ai.note(`reinforcements: ${units.length} to (${Math.round(point.x)}, ${Math.round(point.z)})`);
    ai.military.order(units, 'attackMove', point, now, PRIORITY.high, true);
  }

  /**
   * Own units (robots, vehicles, crews outside) that lost HP since the last scan, outside the base → this.alert.
   * Units of the attack wave and the raid do not count: there the AI is the attacker (they retreat on their own).
   */
  #scan(now) {
    const own = this.ai.perception.own;
    const bb = this.ai.bb;
    this.scanWave = bb.wave && !bb.wave.ended ? bb.wave.units : null;
    this.scanRaid = this.ai.military?.harass?.units ?? null;
    this.scanProwl = bb.prowl?.units ?? null; // [AID1] deposit patrol: attacker like the raid
    this.scanHit = null;
    this.seen.clear();
    for (const m of own.crewedMechs) this.#check(m, own.anchor);
    for (const v of own.vehicles) this.#check(v, own.anchor);
    for (const c of own.crews) this.#check(c, own.anchor);
    const next = this.seen;
    this.seen = this.hp;
    this.hp = next;
    const hit = this.scanHit;
    this.scanHit = null;
    if (!hit) return;
    this.stats.hits++;
    const p = posOf(hit);
    if (this.alert) { this.alert.point = { x: p.x, z: p.z }; this.alert.last = now; }
    else this.alert = { point: { x: p.x, z: p.z }, since: now, last: now };
  }

  #check(u, anchor) {
    if (!alive(u) || u.inside) return;
    const { hp } = hpOf(u);
    this.seen.set(u.eid, hp);
    const before = this.hp.get(u.eid);
    if (this.scanHit || before === undefined || before - hp < REINFORCE_MIN_HP_DROP) return;
    if (this.scanWave?.has(u.eid) || this.scanRaid?.includes(u.eid) || this.scanProwl?.includes(u.eid)) return;
    if (anchor && dist(posOf(u), anchor) <= AI.baseRadius) return; // the base: Strategy 'defend'
    this.scanHit = u;
  }

  #release(why) {
    const bb = this.ai.bb;
    if (!bb.reinforce) return;
    bb.reinforce = null;
    this.alert = null;
    this.nextAt = this.ai.now + this.cfg.reinforce.cooldown;
    this.ai.note(`reinforcements back (${why})`);
  }

  /** Supply drop (W3): requested when the game allows it (same check as the player's button) */
  #supply(now) {
    const cfg = this.cfg.supply;
    if (!cfg?.enabled || now < this.supplyAt) return;
    this.supplyAt = now + cfg.checkSeconds;
    const ai = this.ai;
    if (ai.isQueued('supply') || !canRequestSupply(ai.world, ai.team).ok) return;
    this.stats.supply++;
    ai.note('supply requested');
    ai.issue(supplyCommand(ai.team), { priority: PRIORITY.urgent, key: 'supply' });
  }

  /** Console: "groups 2, hits 14, supply 1" */
  summary() {
    const g = this.ai.bb.reinforce;
    return `${g ? `out ${g.units.size}, ` : ''}groups ${this.stats.groups}, supply ${this.stats.supply}`;
  }

  dispose() {
    this.hp.clear();
    this.seen.clear();
    this.ai.bb.reinforce = null;
  }
}
