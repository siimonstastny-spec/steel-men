// Steel Men AI – [AID1] character metrics of a doctrine in ai.metrics (read by steelMen.tour, docs/notes/aid1-behaviour.md).
// Runs for every non-campaign AI (Balanced too, for comparison) and only READS: no commands, no ai.rng, no blackboard
// writes – it cannot change any decision. Sampled on its own interval (AID1.intervals.metrics); events come from the
// managers through ai.tracker (raid formed, wave left, main attack, attack target, deposit patrol).
// ai.metrics holds numbers / null / one small object only (null = did not happen yet):
//   firstWallAt, firstTowerAt     sim s the first own wall post / tower was finished
//   patrolMax, patrolAvg          garrison units patrolling at home (max, mean over samples)
//   harvesterLosses               own trucks destroyed
//   trucksFled, guardReactions    Defender: hit trucks sent home, harvester-guard moves to a hit truck (Garrison stats)
//   raids, raidTier               raids formed; mean (raid unit value / army unit value) – < 1 = lower tier
//   waves, homeShareAvg           waves that left; mean share of the army that stayed home when one left
//   mainAttacks, mainAttackAt, mainAttackWhy, homeShareMain   main attacks (Defender): count, first one (s, 'population' |
//                                 'fallback') and the share of the army home when it left
//   vehicleShare                  mean share of combat vehicles + aircraft in the army (samples with ≥ AID1.metricsMinArmy units)
//   depositPatrols                deposits a deposit patrol was sent to
//   targets { edge, hq, units, area }, firstTarget   attack targets: edge buildings vs the base core (wave / raid
//                                 buildings), units = enemy trucks a raid hunts, area = raid places without a known
//                                 target (mining spot near a known building / likely enemy start); firstTarget names the kind
//   unseenTargets                 targets not in the team's memory when chosen (must stay 0: fog of war)
//   defenseRebuilt                pieces of the defence plan built again after it was done (plan.rebuild)
//   mainWaveTier                  mean (main wave unit value / unit value of its pool) when a main attack leaves – > 1 =
//                                 strongest; pool = army units it was picked from (no squads, only units that can go)
import { AID1 } from '../../config.js';
import { resolve } from '../../game/commands/CommandBus.js';
import { alive, unitValue } from '../util.js';
import { structureMatches } from '../AiData.js';

const round3 = (v) => Math.round(v * 1000) / 1000;

/** Mean unit value of `group` / mean unit value of `army`, or null (empty / no value) */
function tierOf(group, army) {
  let s = 0;
  for (const u of group) s += unitValue(u);
  let a = 0;
  for (const u of army) a += unitValue(u);
  if (!group.length || !army.length || !(a > 0)) return null;
  return (s / group.length) / (a / army.length);
}

export class MetricsManager {
  /** @param {import('../AiPlayer.js').AiPlayer} ai */
  constructor(ai) {
    this.ai = ai;
    this.m = Object.assign(ai.metrics, {
      firstWallAt: null, firstTowerAt: null,
      patrolMax: 0, patrolAvg: 0,
      harvesterLosses: 0,
      trucksFled: 0, guardReactions: 0,
      raids: 0, raidTier: null,
      waves: 0, homeShareAvg: null,
      mainAttacks: 0, mainAttackAt: null, mainAttackWhy: null, homeShareMain: null,
      vehicleShare: null,
      depositPatrols: 0,
      targets: { edge: 0, hq: 0, units: 0, area: 0 }, firstTarget: null,
      unseenTargets: 0,
      defenseRebuilt: 0, mainWaveTier: null,
    });
    this.acc = { patrolSum: 0, patrolN: 0, shareSum: 0, shareN: 0, tierSum: 0, tierN: 0, homeSum: 0, homeN: 0, mainSum: 0, mainN: 0 };
    this.trucks = new Set();     // own truck eids at the last sample
    this.trucksNow = new Set();  // reused swap set
    this.lastTarget = { wave: null, raid: null }; // eid last counted per source (a target is counted once)
    this.lastArea = { x: NaN, z: NaN };           // last raid place counted (area)
    this.mainPending = false;    // the next wave that leaves is the main attack
  }

  think(now) {
    const ai = this.ai;
    const m = this.m;
    const own = ai.perception.own;
    if (m.firstWallAt === null || m.firstTowerAt === null) {
      for (const s of own.complete) {
        if (m.firstWallAt === null && structureMatches('@wallPost', s.unitId)) m.firstWallAt = Math.round(now);
        if (m.firstTowerAt === null && structureMatches('@tower', s.unitId)) m.firstTowerAt = Math.round(now);
      }
    }
    if (ai.garrison?.cfg) {
      const n = ai.garrison.patrolling();
      const a = this.acc;
      a.patrolSum += n;
      a.patrolN++;
      m.patrolMax = Math.max(m.patrolMax, n);
      m.patrolAvg = round3(a.patrolSum / a.patrolN);
    }
    this.#trucks(own);
    if (ai.garrison) { m.trucksFled = ai.garrison.stats.fled; m.guardReactions = ai.garrison.stats.reactions; }
    m.defenseRebuilt = ai.construction?.defenseRebuilt ?? 0; // [AID1 r7] defence plan pieces built again
    if (own.army.length >= AID1.metricsMinArmy) {
      const a = this.acc;
      a.shareSum += own.combatVehicles.length / own.army.length;
      a.shareN++;
      m.vehicleShare = round3(a.shareSum / a.shareN);
    }
  }

  /** Own trucks gone since the last sample and not alive any more = losses */
  #trucks(own) {
    const now = this.trucksNow;
    now.clear();
    for (const v of own.harvesters) now.add(v.eid);
    for (const eid of this.trucks) {
      if (now.has(eid)) continue;
      const u = resolve(this.ai.world, eid);
      if (!alive(u)) this.m.harvesterLosses++;
    }
    this.trucksNow = this.trucks;
    this.trucks = now;
  }

  // ---------- events (ai.tracker) ----------

  /** A raid was formed: its mean unit value against the army's */
  raid(squad, army) {
    const m = this.m;
    m.raids++;
    const t = tierOf(squad, army);
    if (t === null) return;
    const acc = this.acc;
    acc.tierSum += t;
    acc.tierN++;
    m.raidTier = round3(acc.tierSum / acc.tierN);
  }

  /** [AID1 r7] A main attack wave left: its mean unit value against its pool's (> 1 = the strongest went) */
  mainWave(units, army) {
    const t = tierOf(units, army);
    if (t === null) return;
    const acc = this.acc;
    acc.mainSum += t;
    acc.mainN++;
    this.m.mainWaveTier = round3(acc.mainSum / acc.mainN);
  }

  /** A wave left the rally point with `count` of `army` units */
  waveGo(count, army) {
    const m = this.m;
    m.waves++;
    if (!(army > 0)) return;
    const home = Math.max(0, 1 - count / army);
    const acc = this.acc;
    acc.homeSum += home;
    acc.homeN++;
    m.homeShareAvg = round3(acc.homeSum / acc.homeN);
    if (this.mainPending) { this.mainPending = false; if (m.homeShareMain === null) m.homeShareMain = round3(home); }
  }

  /** Strategy decided a main attack (Defender) */
  mainAttack(now, why) {
    const m = this.m;
    m.mainAttacks++;
    if (m.mainAttackAt === null) { m.mainAttackAt = Math.round(now); m.mainAttackWhy = why; }
    this.mainPending = true;
  }

  /** An attack target was chosen (wave target or raid memory entry); counted once per new eid and source */
  target(t, source) {
    if (!t || t.eid === undefined || t.eid === null || this.lastTarget[source] === t.eid) return;
    this.lastTarget[source] = t.eid;
    const m = this.m;
    const entry = this.ai.perception.memory.get(t.eid);
    if (!entry) { m.unseenTargets++; return; }
    if (!entry.isStructure) { m.targets.units++; m.firstTarget ??= 'unit'; return; } // raid: enemy trucks
    const edge = this.ai.perception.isEdgeStructure(entry, this.ai.diff.attack?.edgeFirst?.distance ?? AID1.edgeDistance);
    if (edge) m.targets.edge++;
    else m.targets.hq++;
    m.firstTarget ??= edge ? 'edge' : 'hq';
  }

  /**
   * A raid with no known truck / edge building drives to a place (mining spot near a known enemy building, or the
   * likely enemy start): counted once per new place
   */
  area(point) {
    const last = this.lastArea;
    if (last.x === point.x && last.z === point.z) return;
    last.x = point.x;
    last.z = point.z;
    this.m.targets.area++;
    this.m.firstTarget ??= 'area';
  }

  /** A deposit patrol drives to a deposit */
  depositPatrol() { this.m.depositPatrols++; }

  dispose() {
    this.trucks.clear();
    this.trucksNow.clear();
  }
}
