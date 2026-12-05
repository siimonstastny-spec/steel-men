// Steel Men AI – [P2711-W4] attack plan, phase 1 (docs/roadmap/ai-rework.md; data: difficulty.json attackPlan, [A10-attack]).
// State of when and how big the team attacks; Strategy decides with it, Military / Production read it:
//   firstAttackAt        – drawn once from ai.rng in difficulty.attackPlan.firstAttack (deterministic per seed)
//   raidAt / raidPrepareAt – harass with cheap combat vehicles before the army (Military #harass, Production wants)
//   waveSize             – first + growth × lost waves (up to max); grows only after a wave was lost
//   allIn(now)           – the team sits at its population limit: the next wave takes everything
// No real time and no world.rng: only sim time (ai.now) and the AI's own generator.

import { attackPlanOf, merge } from './AiData.js';
import { Reason } from './util.js';

/** [AID1] Why the main attack (attackPlan.main) waits (util Reason: text built only on change) */
const MAIN_WHY = {
  early: (a) => `not before ${a}s`,
  regroup: (a) => `regroup until ${a}s`,
  wait: (a, b, c, d) => `pop ${a}% / ${b}%, units ${c}, fallback ${d}s`,
  few: (a, b, c) => `fallback: units ${a}<${b} (min ${c} for population)`,
  defend: () => 'base defended',
  ally: () => 'helping an ally',
  recon: () => 'recon first',
  attacking: () => 'main attack on',
};
const MAIN_QUIET = ['defend']; // reasons not noted in ai.log (frequent)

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
    this.mainSent = 0;          // [AID1] main attacks sent (attackPlan.main)
    this.mainWhy = this.cfg.main?.enabled ? new Reason(ai, 'main', MAIN_WHY, MAIN_QUIET) : null; // [AID1] why it waits (status)
  }

  /**
   * [AID1] Main-attack mode (attackPlan.main, Defender) or null. With it the team sends no normal waves – only main
   * attacks (everything but the garrison and allIn.keepHome) and the raids.
   */
  get main() {
    const m = this.cfg.main;
    return m?.enabled ? m : null;
  }

  /**
   * [AID1] May a main attack leave now? 'population' = population used ≥ main.popShare × limit with at least minUnits
   * army units; 'fallback' = the time guard (main.fallback s for the first one, then main.repeat s after the last
   * wave ended) with at least fallbackMinUnits; null = not yet. Never before main.notBefore or within
   * max(wave.cooldown, main.regroup) s after the last wave (the team digs in and gathers again).
   */
  mainReady(now, armyCount) {
    const m = this.main;
    if (!m) return null;
    const why = this.mainWhy;
    if (now < (m.notBefore ?? 0)) { why.set('early', m.notBefore); return null; }
    const regroup = Math.max(this.cfg.wave.cooldown, m.regroup ?? 0);
    if (now - this.lastWaveEnd < regroup) { why.set('regroup', Math.round(this.lastWaveEnd + regroup)); return null; }
    const pop = this.#popShare();
    if (armyCount >= (m.minUnits ?? 0) && pop >= m.popShare) return 'population';
    const guard = this.mainSent > 0 ? this.lastWaveEnd + (m.repeat ?? m.fallback) : m.fallback;
    if (now >= guard && armyCount >= (m.fallbackMinUnits ?? 1)) return 'fallback';
    if (now >= guard) why.set('few', armyCount, m.fallbackMinUnits ?? 1, m.minUnits ?? 0);
    else why.set('wait', Math.round(pop * 100), Math.round(m.popShare * 100), armyCount, Math.round(guard));
    return null;
  }

  /** [AID1] Population used (with queued items) / the limit (rules / menu max, else the buildings' cap); 0 without one */
  #popShare() {
    const eco = this.ai.world.economy;
    const team = this.ai.team;
    if (!eco) return 0;
    const max = eco.populationMaxOf?.(team) ?? Infinity;
    const limit = Number.isFinite(max) ? max : eco.populationCap(team);
    if (!(limit > 0)) return 0;
    return (eco.populationUsed(team) + (this.ai.world.production?.queuedSupply?.(team) ?? 0)) / limit;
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
    if (raid?.lowTier) return 0; // [AID1] the raid takes cheap units of the army – no extra vehicles for it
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
      // [AID1] raid.lowTier (Defender: cheapest ground units incl. robots, none above maxTier × the army's mean value),
      // raid.air (Vehicles: aircraft join), raid.edgeTargets (Vehicles: known edge buildings after enemy trucks)
      lowTier: raid.lowTier ?? false, maxTier: raid.maxTier ?? 1, air: raid.air ?? false, edgeTargets: raid.edgeTargets ?? false,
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
    const main = this.main ? `, main ${this.mainSent}` : ''; // [AID1]
    return `first ${this.firstAttackAt} s, wave ${this.waveSize}, lost ${this.lost}${raid}${this.allInSent ? `, all-in ${this.allInSent}` : ''}${main}`;
  }
}
