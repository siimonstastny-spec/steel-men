// Steel Men AI – [P2711-W4] attack plan, phase 1 (docs/roadmap/ai-rework.md; data: difficulty.json attackPlan, [A10-attack]).
// State of when and how big the team attacks; Strategy decides with it, Military / Production read it:
//   firstAttackAt        – drawn once from ai.rng in difficulty.attackPlan.firstAttack (deterministic per seed)
//   raidAt / raidPrepareAt – harass with cheap combat vehicles before the army (Military #harass, Production wants)
//   waveSize             – first + growth × lost waves (up to max); grows only after a wave was lost
//   allIn(now)           – the team sits at its population limit: the next wave takes everything
// No real time and no world.rng: only sim time (ai.now) and the AI's own generator.

import { attackPlanOf, merge } from './AiData.js';

export class AttackPlan {
  /** @param {import('./AiPlayer.js').AiPlayer} ai  AI whose data (ai.data, ai.diff) is loaded */
  constructor(ai) {
    this.ai = ai;
    // [A10-attack] campaign sides keep their pre-A10 values: difficulty.campaignAttackPlan is merged over attackPlan
    const plan = attackPlanOf(ai.data, ai.diff.id);
    this.cfg = ai.campaign && ai.diff.campaignAttackPlan ? merge(plan, ai.diff.campaignAttackPlan) : plan;
    const [lo, hi] = this.cfg.firstAttack;
    this.firstAttackAt = Math.round(ai.rng.range(lo, hi));
    const raid = this.cfg.raid;
    this.raidAt = raid?.enabled ? Math.max(0, this.firstAttackAt - raid.lead) : Infinity;
    this.raidPrepareAt = raid?.enabled ? Math.max(0, this.raidAt - raid.prepare) : Infinity;
    this.lost = 0;              // waves lost (destroyed / retreated); Resume may preset it
    this.lastWaveEnd = -Infinity;
    this.allInSent = 0;         // all-in waves sent (status)
  }

  /** Units the next normal wave needs (and takes at most) */
  get waveSize() {
    const w = this.cfg.wave;
    return Math.min(w.max, w.first + w.growth * this.lost);
  }

  /** May a wave leave now? (first attack time reached, cooldown after the last wave over) */
  canAttack(now) {
    return now >= this.firstAttackAt && now - this.lastWaveEnd >= this.cfg.wave.cooldown;
  }

  /** Population used ≥ popShare × limit (rules / menu max, or the buildings' cap without a max) and army big enough */
  allIn(armyCount) {
    const eco = this.ai.world.economy;
    const team = this.ai.team;
    if (!eco || armyCount < this.cfg.allIn.minUnits) return false;
    const max = eco.populationMaxOf?.(team) ?? Infinity;
    const limit = Number.isFinite(max) ? max : eco.populationCap(team);
    return limit > 0 && eco.populationUsed(team) + (this.ai.world.production?.queuedSupply?.(team) ?? 0) >= limit /* [UPR1] queued, not yet reserved */ * this.cfg.allIn.popShare;
  }

  /** Combat vehicles the raid wants owned now (Production) */
  raidVehiclesWanted(now) {
    const raid = this.cfg.raid;
    return raid?.enabled && now >= this.raidPrepareAt ? raid.vehicles : 0;
  }

  /**
   * Harass settings for Military #harass (same shape as difficulty.squads.harass + vehiclesOnly / minSize / explore),
   * or null when the plan has no raid
   */
  harassConfig() {
    const raid = this.cfg.raid;
    if (!raid?.enabled) return null;
    this.harassCfg ??= {
      enabled: true, startAt: this.raidAt, size: raid.vehicles, minSize: raid.minVehicles, minArmy: 0,
      cooldown: raid.cooldown, retreatRatio: raid.retreatRatio, vehiclesOnly: true, explore: true,
    };
    return this.harassCfg;
  }

  /** A wave ended (Strategy): a lost one makes the next bigger */
  waveEnded(now, why) {
    this.lastWaveEnd = now;
    if (why === 'destroyed' || why === 'retreat') this.lost++;
  }

  /**
   * [A2-ai] Takeover at `now`: the waves this difficulty would have lost by now (one per assumedInterval after the
   * first attack) count for the wave size. @returns {number} waves assumed
   */
  resume(now) {
    const w = this.cfg.wave;
    const maxExtra = w.growth > 0 ? Math.ceil((w.max - w.first) / w.growth) : 0;
    const elapsed = Math.max(0, now - this.firstAttackAt);
    this.lost = w.assumedInterval > 0 ? Math.min(maxExtra, Math.floor(elapsed / w.assumedInterval)) : 0;
    this.lastWaveEnd = now;
    return this.lost;
  }

  /** Console: "first 1324 s, wave 4, lost 1, raid 1024 s" */
  summary() {
    const raid = Number.isFinite(this.raidAt) ? `, raid ${this.raidAt} s` : '';
    return `first ${this.firstAttackAt} s, wave ${this.waveSize}, lost ${this.lost}${raid}${this.allInSent ? `, all-in ${this.allInSent}` : ''}`;
  }
}
