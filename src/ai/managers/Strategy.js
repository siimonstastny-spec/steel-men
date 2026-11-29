// Steel Men AI – strategy: a small state machine over the blackboard.
//   build  – economy and army grow (the opening build order runs in Construction)
//   attack – Military forms a wave and attacks; ends when the wave is spent or retreats
//   defend – enemies at the base for longer than the reaction delay; ends when the threat is gone
// [P2711-W4] Attacking follows ai.attackPlan (src/ai/AttackPlan.js, AiData ATTACK_PLAN): no wave before the drawn
// firstAttackAt, then a wave of waveSize units (it grows after every lost wave) once the cooldown after the last
// wave is over; at the population limit everything goes (bb.allIn). Strength ratio / maxWait are no longer used.
// stats.wavesSent counts waves that LEFT the rally point (Military, v2 fix: it stayed 0 while a wave never ended).
// v3: in 'build', an ally's base under attack (Perception.allyThreat, longer than the reaction delay, within
// AI.allyHelp.radius, our home units strong enough for minShare of the attackers) sets bb.allyHelp = point: Military
// sends the home units there (difficulty.squads.helpAllies). It never changes the state.
import { AI } from '../../config.js';
import { dist } from '../util.js';
import { techOf } from './Tech.js';

export class StrategyManager {
  constructor(ai) {
    this.ai = ai;
    this.buildSince = 0;
  }

  /** [P2711-W4] units the next wave needs (AttackPlan: first + growth × lost waves) */
  get waveSize() { return this.ai.attackPlan.waveSize; }

  /** [A2-ai] waves assumed before a takeover (Resume.js lowers it by an adopted wave) = AttackPlan.lost */
  get wavesBefore() { return this.ai.attackPlan?.lost ?? 0; }
  set wavesBefore(v) { if (this.ai.attackPlan) this.ai.attackPlan.lost = Math.max(0, v); }

  /**
   * [A2-ai] Takeover of a game in progress (src/ai/Resume.js): the build phase starts now and the waves the team
   * would have lost by now (AttackPlan.resume) count for the wave size, so a mid-game wave is not a 1st-wave trickle.
   * @returns {number} waves assumed before the takeover
   */
  resume(now) {
    this.buildSince = now;
    return this.ai.attackPlan.resume(now);
  }

  think(now) {
    const ai = this.ai;
    const bb = ai.bb;
    const p = ai.perception;
    const diff = ai.diff;
    const threat = p.threat;
    const threatened = threat.active && threat.strength >= (diff.defend?.minThreatStrength ?? 0)
      && now - threat.since >= diff.reactionDelay;

    this.#allyHelp(now, threatened);
    techOf(ai).superweapon(now); // [A9-F4b] a ready superweapon fires at the best known enemy cluster
    if (bb.state === 'defend') {
      if (!threat.active) this.#set('build', now, 'threat over');
      return;
    }
    // v2: while a wave is on its way, the home squad handles a threat it can beat (bb.homeDefense); the wave is
    // recalled (state defend) only when the units at home are too weak
    bb.homeDefense = false;
    if (threatened && bb.state === 'attack' && bb.wave?.phase === 'go' && !bb.wave.ended && diff.squads?.concurrentDefense) {
      const home = ai.military?.homeStrength() ?? 0;
      if (home >= threat.strength) {
        bb.homeDefense = true;
        if (!this.homeNoted) { ai.note(`home squad defends (${Math.round(home)} vs ${Math.round(threat.strength)}), wave goes on`); this.homeNoted = true; }
        return;
      }
    }
    this.homeNoted = false;
    if (threatened && bb.state !== 'defend') {
      if (bb.wave && !bb.wave.ended) {
        ai.stats.wavesRecalled++;
        ai.attackPlan.waveEnded(now, 'recalled'); // [P2711-W4] not lost: the next wave keeps its size
      }
      bb.allIn = false;
      this.#set('defend', now, `threat ${Math.round(threat.strength)} at base`);
      return;
    }
    if (bb.state === 'attack') {
      if (bb.wave?.ended) {
        ai.attackPlan.waveEnded(now, bb.wave.ended); // [P2711-W4] a lost wave makes the next one bigger
        this.#set('build', now, `wave over (${bb.wave.ended}), next ${this.waveSize}`);
        bb.wave = null;
        bb.allIn = false;
      } else if (!bb.allIn && bb.wave && ai.attackPlan.allIn(p.own.army.length)) {
        // [P2711-W4] population limit reached while a wave is out: everything joins it (Military #attack)
        bb.allIn = true;
        ai.attackPlan.allInSent++;
        ai.note(`ALL-IN: population limit, army ${p.own.army.length} joins the wave`);
      }
      return;
    }
    // build → attack? [P2711-W4] AttackPlan: not before firstAttackAt, a wave of waveSize units after the cooldown,
    // everything at the population limit (bb.allIn). The enemy estimate no longer holds a wave back (status only).
    const plan = ai.attackPlan;
    const army = p.own.army;
    const enemy = p.enemyEstimate(now); // v5: grows while the enemy army is unseen (difficulty.estimate)
    this.lastEstimate = enemy;
    if (ai.campaign && !ai.campaign.mayAttack(now)) return; // [K3a] fortress / ally without a scenario target: no waves
    if (!plan.canAttack(now)) return;
    if (bb.allyHelp) return; // v3: helping an ally first
    const squads = (ai.military?.nodeCount ?? 0) + (ai.military?.squadCount ?? 0); // super node / raid / reinforcements
    const pool = army.length - squads;
    const allIn = plan.allIn(pool);
    const enough = allIn || pool * (1 - (diff.squads?.homeGuard ?? 0)) >= this.waveSize;
    if (!enough) return;
    if (!this.#recon(now)) return; // v5: look at the enemy first when what we know is old
    bb.allIn = allIn;
    if (allIn) plan.allInSent++;
    this.#set('attack', now, `${allIn ? 'ALL-IN ' : ''}army ${pool}, wave ${allIn ? pool : this.waveSize} vs est. ${Math.round(enemy)} (known ${Math.round(p.knownEnemyStrength())})`);
  }

  /**
   * v5: reconnaissance before a wave (difficulty.attack.scoutFirst). When no armed enemy was seen for intelFresh s,
   * bb.recon asks Scout to look at the enemy base; the attack waits until the scout got there (or died) or reconWait
   * s passed, and is decided again with what it saw. @returns {boolean} the attack may start now
   */
  #recon(now) {
    const ai = this.ai;
    const a = ai.diff.attack;
    const bb = ai.bb;
    if (!a.scoutFirst || ai.perception.intelAge(now) <= (a.intelFresh ?? 60)) return true;
    const r = bb.recon;
    if (r?.done && now - r.doneAt <= (a.intelFresh ?? 60)) return true; // just looked (saw no army): go
    if (!r || r.done) {
      bb.recon = { since: now, done: false, doneAt: null };
      ai.note('recon before the attack');
      return false;
    }
    if (now - r.since < (a.reconWait ?? 45)) return false;
    r.done = true; r.doneAt = now; // timed out (no scout / too far): decide with what we have
    return true;
  }

  /** v3: should the home units help an attacked ally? Sets / clears bb.allyHelp (a point) */
  #allyHelp(now, threatened) {
    const ai = this.ai;
    const bb = ai.bb;
    const a = ai.perception.allyThreat;
    const anchor = ai.perception.own.anchor;
    const home = ai.military?.homeStrength() ?? 0;
    const help = Boolean(ai.diff.squads?.helpAllies) && bb.state === 'build' && !threatened && a.active && a.point
      && now - a.since >= ai.diff.reactionDelay && anchor && dist(anchor, a.point) <= AI.allyHelp.radius
      && home > 0 && home >= a.strength * AI.allyHelp.minShare;
    if (help) {
      if (!bb.allyHelp) {
        ai.military.stats.allyHelps++;
        ai.note(`helping ally ${a.team} (${Math.round(home)} vs ${Math.round(a.strength)})`);
      }
      // the point moves only by repoint or more: every move is a new order for every helper (APM)
      if (!bb.allyHelp || dist(bb.allyHelp, a.point) >= AI.allyHelp.repoint) bb.allyHelp = { x: a.point.x, z: a.point.z };
    } else if (bb.allyHelp) {
      bb.allyHelp = null;
      ai.note('ally help over');
    }
  }

  #set(state, now, why) {
    const bb = this.ai.bb;
    if (bb.state === state) return;
    bb.state = state;
    if (state === 'build') this.buildSince = now;
    if (state === 'attack' && this.ai.stats.firstAttackAt === null) this.ai.stats.firstAttackAt = now;
    this.ai.note(`state → ${state}: ${why}`);
  }
}
