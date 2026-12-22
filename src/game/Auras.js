// Steel Men – target designation, building self-repair and the scenario sight multiplier (simulation, deterministic).
// [SW0] The enhancer building auras (damage dealt / taken, sight, construction / production) were removed.
//
// Target designation: a unit with stats.designationRange marks enemies within that range for its alliance
// (unit.designatedBy bit mask, Combat.hitChance adds rules.auras.designationAccuracy).
// Self-repair: finished buildings regain rules.repair.structureSelfRepair (team rule, research) × max HP per second.
// Everything is recomputed every AURAS.recomputeTicks ticks (tick modulo – same ticks on every client), no allocation.
import { getStats, teamRule } from '../data/Stats.js';
import { AURAS, SIM, STEALTH } from '../config.js';
import { areAllies, allianceLeader } from './Alliances.js';
import { recomputeCommandAuras } from './Nm2Abilities.js'; // [NM2] command aura (M9)

/**
 * [K5] Scenario sight multiplier of the unit's team (STORM; 1 = none) – FogOfWar, k9 DETECT, auto-target ranges.
 * Without a scenario × 1 → bit for bit unchanged.
 */
export const scenarioSightMul = (unit) => (unit?.world?.scenario?.k5?.sightMul(unit.team) ?? 1)
  * (unit?.world?.scenario?.k10vortex?.sightMulAt(unit) ?? 1); // [K10] VORTEX
/** Is `unit` designated for the alliance of `team`? */
export const isDesignatedFor = (unit, team) => ((unit?.designatedBy ?? 0) & teamBit(team)) !== 0;
export const teamBit = (team) => (Number.isInteger(team) && team >= 0 ? 1 << (allianceLeader(team) % AURAS.maxTeams) : 0);

export class Auras {
  /** @param {import('./World.js').World} world */
  constructor(world) {
    this.world = world;
    this.designators = [];      // units with designationRange (reused, cleared after it)
    this.selfRepair = [];       // team -> rules.repair.structureSelfRepair (refreshed every AURAS.ruleRefreshTicks)
    this.ruleTick = -Infinity;
  }

  /** Called every tick from World.update (after Economy: structure.powered is fresh) */
  update() {
    const tick = this.world.tick;
    if (tick % AURAS.recomputeTicks !== 0) return;
    if (tick - this.ruleTick >= AURAS.ruleRefreshTicks || tick < this.ruleTick) this.#refreshRules(tick);
    this.recompute();
    this.#selfRepair(AURAS.recomputeTicks / SIM.tickRate);
  }

  /** Recomputes every unit's designation marks now (tests may call it directly) */
  recompute() {
    const w = this.world;
    const designators = this.designators;
    designators.length = 0;
    for (const v of w.vehicles) if (!v.dead && !v.removed && (v.stats?.[STEALTH.designationStat] ?? 0) > 0) designators.push(v);
    this.#apply(w.mechs);
    this.#apply(w.crews);
    this.#apply(w.vehicles);
    this.#apply(w.structures);
    designators.length = 0; // no references to removed units kept between recomputes
    recomputeCommandAuras(w); // [NM2] accuracy / attack speed of allies near a command torso
  }

  dispose() {
    this.designators.length = 0;
  }

  // ---------- internal ----------

  #refreshRules(tick) {
    this.ruleTick = tick;
    const n = this.world.economy?.races?.length ?? this.world.research?.races?.length ?? 0;
    this.selfRepair.length = n;
    for (let team = 0; team < n; team++) this.selfRepair[team] = teamRule(team, 'repair.structureSelfRepair') ?? 0;
  }

  // Designation marks of one unit list
  #apply(list) {
    const designators = this.designators;
    for (let i = 0; i < list.length; i++) {
      const u = list[i];
      u.designatedBy = 0;
      if (u.destroyed || u.removed || u.inside || !Number.isInteger(u.team)) continue;
      for (let k = 0; k < designators.length; k++) {
        const d = designators[k];
        if (areAllies(d.team, u.team)) continue;
        const range = d.stats[STEALTH.designationStat];
        const dx = u.position.x - d.position.x;
        const dz = u.position.z - d.position.z;
        if (dx * dx + dz * dz <= range * range) u.designatedBy |= teamBit(d.team);
      }
    }
  }

  // Finished buildings regain structureSelfRepair × max HP per second (team rule, e.g. nanoRepair research)
  #selfRepair(seconds) {
    const rates = this.selfRepair;
    for (const s of this.world.structures) {
      const rate = rates[s.team] ?? 0;
      if (rate <= 0 || !s.complete || s.dead || s.removed || !(s.hp < s.maxHp)) continue;
      s.hp = Math.min(s.maxHp, s.hp + s.maxHp * rate * seconds);
    }
  }
}

/** rules.auras value (stats.json) */
export const auraRule = (key) => getStats().rules.auras?.[key] ?? 0;
