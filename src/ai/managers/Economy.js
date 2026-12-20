// Steel Men AI – economy: DrillTrucks on deposits, how many trucks / builders / power plants / supply buildings
// the team wants. It writes wishes to the blackboard (bb.minVehicles, bb.wantStructures); Production and
// Construction carry them out. Harvest orders are given here.
import { AI, AI_BASE } from '../../config.js';
import { getStats, unitStats } from '../../data/Stats.js';
import { PRIORITY, dist, isIdle, posOf, nearest, affordsAbove, add } from '../util.js';
import { fullPopulation, resolveStructure, resolveVehicle, vehicleMatches, structureMatches, buildableStructures, producibleVehicles, merge, STRUCTURE_ROLES, productionLines } from '../AiData.js';
import { checkRules } from '../../game/commands/buildCommands.js';
import { SW_STATE } from '../../game/Superweapons.js';
import { plannedPower, powerGap } from '../power.js';
import { techOf } from './Tech.js';

export class EconomyManager {
  constructor(ai) {
    this.ai = ai;
    this.holdSeconds = 0;   // v4: sim seconds spent in the economy hold (status().econHold)
    this.lastThink = null;
    this.truckJobs = new Map(); // [A10-base] harvester eid -> { unit, deposit } (deposit losses: lostAt)
    this.lostAt = new Map();    // [A10-base] deposit eid -> sim time an own truck was destroyed on its way / there
    this.expansionCfg = null;   // [A10-base] AI_BASE.expansion <- buildOrders.json economy.<name>.expansion <- difficulty.expansion
    this.surplusCfg = null;     // [A10-base] same for surplus
  }

  /**
   * [A10-base] Settings of a mechanism: AI_BASE[key] (defaults) <- data/ai/buildOrders.json economy[build order name][key]
   * <- difficulty[key]. Read once (the data does not change during a match).
   */
  #settings(key) {
    const ai = this.ai;
    // [AID1] difficulty.economyOrder: a doctrine with its own build order keeps the economy settings of this one
    const byOrder = ai.data?.buildOrders?.economy?.[ai.diff.economyOrder ?? ai.diff.buildOrder]?.[key];
    return merge(merge(AI_BASE[key], byOrder), ai.diff[key]);
  }

  think(now) {
    const dt = this.lastThink === null ? 0 : now - this.lastThink;
    this.lastThink = now;
    this.expansionCfg ??= this.#settings('expansion');
    this.surplusCfg ??= this.#settings('surplus');
    this.#trackTrucks(now);
    this.#assignHarvesters(now);
    this.#wishes(now, dt);
    if (this.ai.bb.econ?.hold) this.holdSeconds += dt;
  }

  /**
   * D3: power plants by the energy plan (src/ai/power.js, difficulty.power):
   *   - target = owned plants + enough for (demand of owned consumers + bb.powerRequest) × coverage
   *     (Construction posts a request before a consumer / tower it could not cover);
   *   - one more while the measured demand (energyFlow drain ÷ workRate, averaged) stays above reactShare × the
   *     measured income with the store below stockShare, or low energy lasted lowReactSeconds (none while one builds);
   *   - priority high while short, urgent after a long low-energy streak;
   *   - energy banks (@storage, `banks`) once `bankAfterPlants` plants stand and the store is near the cap.
   * Counters for status(): lowSeconds (total s in low energy), lowStreak, avgIncome / avgDemand.
   */
  #power(wants, now, dt) {
    const ai = this.ai;
    const cfg = ai.diff.power ?? {};
    const eco = ai.world.economy;
    const team = ai.team;
    const flow = eco.energyFlow(team);
    const rate = eco.workRate(team);
    this.plan ??= {};
    const plan = plannedPower(ai, this.plan);
    // [SW1] charging superweapon: stats energyUse does not list it (plannedPower), so its draw is planned here
    const charger = ai.world.superweapons?.buildingOf?.(team) ?? null;
    const chargeUse = charger?.stats.superweapon.chargeEnergyPerSecond ?? 0;
    const chargeNow = chargeUse > 0 && charger.superweapon?.state === SW_STATE.charging && charger.complete ? chargeUse : 0;
    // production drain is scaled by the work rate while low, towers (and the charge) always draw their full use
    const tower = Math.min(plan.towerUse + chargeNow, flow.drain);
    const demandNow = tower + (rate > 0 ? (flow.drain - tower) / rate : flow.drain - tower);
    const k = Math.min(1, dt / (cfg.averageSeconds ?? 1));
    this.avgCharge = (this.avgCharge ?? 0) + (chargeNow - (this.avgCharge ?? 0)) * k;
    this.avgDemand = this.avgDemand === undefined ? demandNow : this.avgDemand + (demandNow - this.avgDemand) * k;
    this.avgIncome = this.avgIncome === undefined ? flow.income : this.avgIncome + (flow.income - this.avgIncome) * k;
    const low = eco.isLowEnergy(team);
    // the streak grows only while something draws (low energy with idle consumers costs nothing)
    this.lowStreak = low ? (this.lowStreak ?? 0) + (flow.drain > 0 ? dt : 0) : 0;
    if (low) this.lowSeconds = (this.lowSeconds ?? 0) + dt;

    if (!plan.plantId || plan.plantIncome <= 0 || eco.infiniteResources) return;
    const request = (ai.bb.powerRequest?.until ?? -Infinity) > now ? ai.bb.powerRequest.use : 0;
    // [SW1] the charge counts fully all the time (a stalled one draws nothing and would never get its plants); its
    // measured part is taken out of the demand, so it is not counted twice
    const gap = powerGap(plan, request + chargeUse, cfg.coverage ?? 1, Math.max(0, this.avgDemand - this.avgCharge));
    let count = plan.plants + Math.max(0, Math.ceil(gap / plan.plantIncome));
    const cap = eco.energyShareBase(team); // [W5b] finite also with an unlimited energy cap
    const unlimited = !Number.isFinite(eco.energyCapOf(team));
    const stock = eco.amount(team, 'energy');
    const measuredShort = this.avgDemand > this.avgIncome * (cfg.reactShare ?? 1) && stock < cap * (cfg.stockShare ?? 0);
    const longLow = this.lowStreak >= (cfg.lowReactSeconds ?? Infinity);
    if ((measuredShort || longLow) && plan.plantsBuilding === 0) count = Math.max(count, plan.plants + 1);
    const wanted = count; // [A9-F4b] before the maxPlants cut
    count = Math.min(count, cfg.maxPlants ?? Infinity);
    const priority = longLow ? PRIORITY.urgent : (gap > 0 || low) ? PRIORITY.high : PRIORITY.normal;
    this.powerShort = gap > 0 || measuredShort || longLow;
    if (!this.#bigPlant(wants, plan, wanted, priority)) wants.push({ value: '@power', count: Math.max(count, plan.plants), priority });

    // Energy banks: buffer for production bursts once the plants keep the store full ([W5b] useless without a cap)
    const banks = unlimited ? 0 : cfg.banks ?? 0;
    if (banks > 0 && plan.plants >= (cfg.bankAfterPlants ?? Infinity) && stock >= cap * (cfg.bankWhenFull ?? 1)
      && resolveStructure('@storage', ai.race, ai.teamUnlocks)) {
      const have = ai.construction?.ownedCount('@storage') ?? 0;
      if (have < banks) wants.push({ value: '@storage', count: have + 1, priority: PRIORITY.normal });
    }
  }

  /**
   * [A9-F4b] Big power plant (the buildable @power with the highest income, e.g. a fusion reactor) instead of small
   * ones: when `wanted` (plants the plan asks for, before the maxPlants cut) is at least tech.generator.replacePlants
   * more than owned, or more are wanted while the small plant found no room (Construction gave up) or maxPlants is
   * reached. One at a time (none while a plant is being built). @returns {boolean} the big plant was wished instead
   */
  #bigPlant(wants, plan, wanted, priority) {
    const ai = this.ai;
    const cfg = ai.diff.tech?.generator;
    if (!cfg || !ai.diff.tech?.enabled || plan.plantsBuilding > 0) return false;
    const extra = wanted - plan.plants;
    if (extra <= 0) return false;
    const blocked = Boolean(ai.construction?.noSpot.get(plan.plantId)?.gaveUp);
    const capped = plan.plants >= (ai.diff.power?.maxPlants ?? Infinity);
    if (extra < (cfg.replacePlants ?? Infinity) && !blocked && !capped) return false;
    let big = null;
    let bigCost = null;
    let bigIncome = plan.plantIncome;
    for (const id of buildableStructures(ai.race, ai.teamUnlocks)) {
      if (!structureMatches('@power', id)) continue;
      const stats = unitStats('structures', id, ai.race, ai.team);
      const income = stats?.income?.energy ?? 0;
      if (income > bigIncome && checkRules(ai.world, ai.team, ai.race, id, stats) === '') { big = id; bigIncome = income; bigCost = stats.cost; }
    }
    if (!big) return false;
    // small plants still fit: they are built while the big one's price is not there (energy must not wait for ore)
    if (!blocked && !capped && !ai.world.economy.canAfford(ai.team, bigCost ?? {})) return false;
    wants.push({ value: big, count: (ai.construction?.ownedCount(big) ?? 0) + 1, priority });
    return true;
  }

  /** status(): "income/demand" per second (measured, averaged) */
  powerText() {
    if (this.avgIncome === undefined) return '-';
    return `${this.avgIncome.toFixed(1)}/${this.avgDemand.toFixed(1)}`;
  }

  /**
   * Deposits the team may mine now, nearest first: { deposit, free, assigned, superNode, d, safe, closed }
   * (closed = its trucks leave it too; a deposit only beside a strike circle / radiation zone keeps them).
   * [A10-base] expansion (AI_BASE.expansion / buildOrders.json economy.<name>.expansion): a deposit farther than
   * safeRadius from the HQ is `safe` only while no known armed enemy unit or building is within threatRadius of it and no
   * own truck was lost there within lossAvoidSeconds; farther than maxDistance it is never mined. New trucks go to safe
   * deposits only; trucks on an unsafe one move to a free safe one (#assignHarvesters). Off in a campaign unless
   * expansion.inCampaign (the campaign's own mayMine rule stays).
   */
  #deposits(now) {
    const ai = this.ai;
    const p = ai.perception;
    const anchor = p.own.anchor;
    const enemyBuildings = p.knownStructures();
    const enemyArmy = p.known().filter((m) => !m.isStructure && m.armed);
    const mine = p.own.harvesters;
    const out = [];
    const allies = p.own.allyStructures;
    const exp = this.expansionCfg ?? AI_BASE.expansion;
    const expand = !ai.campaign || exp.inCampaign;
    const tech = techOf(ai);
    // [A10-base r2] trucks per deposit in one pass (recycled map) instead of a filter per deposit
    const perDeposit = this.perDeposit ??= new Map();
    perDeposit.clear();
    for (const v of mine) {
      const t = this.#target(v);
      if (t) perDeposit.set(t, (perDeposit.get(t) ?? 0) + 1);
    }
    for (const d of ai.world.economy.deposits ?? []) {
      if (d.depleted || d.eid == null) continue;
      if (ai.campaign && !ai.campaign.mayMine(d)) continue; // [K3a] no expansion (fortress area / profile homeRadius)
      if (enemyBuildings.some((m) => dist(m, d) < AI.baseRadius)) continue; // someone else's base deposit
      if (!d.superNode && allies.length) { // v3: an ally's base deposit (closer to an allied building than to our base)
        const ally = nearest(allies, d);
        const da = dist(posOf(ally), d);
        if (da < AI.baseRadius && da < dist(anchor, d)) continue;
      }
      if (d.superNode) {
        if (!ai.diff.useSuperNode) continue;
        if (enemyArmy.some((m) => dist(m, d) < AI.superNodeSafeRadius)) continue;
      }
      const away = anchor ? dist(anchor, d) : 0;
      let safe = true;
      if (expand && !d.superNode && away > exp.safeRadius) {
        if (away > exp.maxDistance) continue;
        const r = exp.threatRadius;
        safe = now - (this.lostAt.get(d.eid) ?? -Infinity) >= exp.lossAvoidSeconds
          && !enemyArmy.some((m) => dist(m, d) < r)
          && !enemyBuildings.some((m) => m.armed && dist(m, d) < r);
      }
      // [SW1] in / beside a strike circle or radiation zone: no new trucks; `closed` = the deposit itself lies inside
      let closed = !safe;
      if (tech.siteInDanger(d.x, d.z, d.radius)) {
        closed ||= tech.dangerAt(d.x, d.z, d.radius);
        safe = false;
      }
      const assigned = perDeposit.get(d) ?? 0;
      let free = Math.max(0, (Number.isFinite(d.maxHarvesters) ? d.maxHarvesters : Infinity) - assigned);
      if (d.superNode) free = Math.min(free, Math.max(0, ai.diff.superNodeHarvesters - assigned));
      out.push({ deposit: d, free, assigned, superNode: d.superNode, d: away, safe, closed });
    }
    return out.sort((a, b) => a.d - b.d);
  }

  /**
   * [A10-base] Remembers which deposit every own truck works on; a truck destroyed meanwhile marks its deposit as lost
   * (lostAt – avoided for expansion.lossAvoidSeconds when it lies outside the safe radius).
   */
  #trackTrucks(now) {
    const own = this.ai.perception.own.harvesters;
    // [A10-base r2] forget losses older than lossAvoidSeconds (the map stays small)
    const avoid = (this.expansionCfg ?? AI_BASE.expansion).lossAvoidSeconds;
    for (const [dep, time] of this.lostAt) if (now - time >= avoid) this.lostAt.delete(dep);
    for (const [eid, job] of this.truckJobs) {
      if (!job.unit.destroyed && !job.unit.removed && own.includes(job.unit)) continue;
      if (job.unit.destroyed && job.deposit != null) this.lostAt.set(job.deposit, now);
      this.truckJobs.delete(eid);
    }
    for (const v of own) {
      const dep = this.#target(v)?.eid ?? null;
      const job = this.truckJobs.get(v.eid);
      if (job) job.deposit = dep ?? job.deposit;
      else this.truckJobs.set(v.eid, { unit: v, deposit: dep });
    }
  }

  /** Deposit a truck mines or drives to (current or queued harvest order) */
  #target(v) {
    if (v.order?.type === 'harvest') return v.order.deposit;
    return v.orderQueue?.find((e) => e.type === 'harvest')?.ref?.deposit ?? null;
  }

  #assignHarvesters(now) {
    const ai = this.ai;
    const deposits = this.#deposits(now);
    this.depositList = deposits; // [A10-base] reused by #wishes this think (slots)
    for (const v of ai.perception.own.harvesters) {
      if (ai.bb.evacuating?.has(v.eid)) continue; // [A9-F4b] running from a superweapon strike
      if (ai.bb.fleeing?.has(v.eid)) continue; // [AID1] attacked truck driving home (Garrison harvesterGuard.flee)
      const current = this.#target(v);
      // [A10-base] a truck on a deposit that became unsafe (threat / truck lost there) moves to a free safe one
      const unsafe = current && !current.depleted && deposits.some((e) => e.deposit === current && e.closed);
      if (current && !current.depleted && !unsafe) continue;
      if (!isIdle(v) && !current) continue; // driving somewhere on another order
      const slot = deposits.find((e) => e.free > 0 && e.safe);
      if (!slot) { if (unsafe) continue; return; }
      if (unsafe) {
        const old = deposits.find((e) => e.deposit === current);
        if (old) { old.free++; old.assigned--; }
      }
      slot.free--;
      slot.assigned++;
      ai.issue({ type: 'harvest', units: [v.eid], deposit: slot.deposit.eid, queued: false },
        { priority: PRIORITY.high, key: `harvest:${v.eid}` });
    }
  }

  #wishes(now, dt) {
    const ai = this.ai;
    const bb = ai.bb;
    const diff = ai.diff;
    const p = ai.perception;
    const eco = ai.world.economy;
    const team = ai.team;
    const unlocks = ai.teamUnlocks;
    const wants = [];

    // Trucks: as many as the reachable deposit slots allow, up to the difficulty's numbers
    // v2: the base number of trucks is wanted from the start (not only after the build order) – a lost truck is
    // replaced as soon as a vehicle factory stands; super node trucks come once the opening is done
    // [A10-base] slots of safe deposits (+ trucks still on unsafe ones); expansion.extraHarvesters once the opening is done
    const slots = (this.depositList ?? this.#deposits(now)).reduce((s, e) => s + (e.safe ? e.free : 0) + e.assigned, 0);
    const exp = this.expansionCfg ?? AI_BASE.expansion;
    const extra = bb.openingDone && (!ai.campaign || exp.inCampaign) ? exp.extraHarvesters ?? 0 : 0;
    const base = diff.harvesters + extra + (diff.useSuperNode && bb.openingDone ? diff.superNodeHarvesters : 0);
    const wantHarvesters = Math.min(slots, base);
    if (resolveVehicle('@harvester', ai.race, unlocks)) {
      bb.minVehicles['@harvester'] = Math.max(bb.minVehicles['@harvester'] ?? 0, wantHarvesters);
    }
    // Builders + HoverTrucks for repairs / salvage (difficulty.repair.trucks)
    if (bb.openingDone) bb.minVehicles['@builder'] = Math.max(bb.minVehicles['@builder'] ?? 0, diff.builders + (diff.repair?.trucks ?? 0));
    bb.harvestersWanted = bb.minVehicles['@harvester'] ?? 0;
    this.#econ(wants, wantHarvesters);

    this.#power(wants, now, dt);

    // Population: one supply building at a time while the headroom is small
    // [E1] the population Production keeps for aircraft (bb.airPopReserve) is not headroom
    if (!fullPopulation(ai.race) && resolveStructure('@supply', ai.race, unlocks)) {
      const max = eco.populationMaxOf(team); // [W5b] rules populationMax and the menu's population limit
      const cap = eco.populationCap(team);
      const supply = p.own.structures.filter((s) => (s.stats.supplyProvided ?? 0) > 0 && !s.stats.hq);
      const pending = supply.some((s) => !s.complete);
      // [UPR1] queued items waiting to reserve their population count as used (as before UPR1)
      const queuedPop = ai.world.production?.queuedSupply?.(team) ?? 0;
      const headroom = cap - eco.populationUsed(team) - queuedPop - (bb.airPopReserve ?? 0);
      if (cap < max && headroom < this.#supplyHeadroom() && !pending) {
        wants.push({ value: '@supply', count: supply.length + 1, priority: PRIORITY.high });
      }
    }

    // Research facility (research.json plan): after the build order, from buildAt, with spare ore
    // v4: with `beforeOpening` already from buildAt once the economy hold is over (the long hard opening kept it back)
    const rp = ai.researchPlan;
    const opened = bb.openingDone || (rp?.beforeOpening && !bb.econ?.lack);
    if (rp?.enabled && opened && now >= (rp.buildAt ?? 0) && resolveStructure(rp.facility ?? '@research', ai.race, unlocks)) {
      const facilities = p.own.structures.filter((s) => (s.stats.produces ?? []).includes('research'));
      const have = facilities.length;
      this.researchMinOre ??= { ore: rp.minOre ?? 0 };
      const spare = affordsAbove(eco, team, this.researchMinOre);
      // Another facility only while every one is finished and researching (before: the 2nd was built while the
      // 1st stood idle, ore it took was missing for the research itself)
      const busy = facilities.every((s) => s.complete && (ai.world.production?.itemsOf(s.eid).length ?? 0) > 0);
      // [A1-5 r2] research.json firstAfter: the first facility waits until the team owns these (the robot chain: an
      // urgent facility at buildAt 210 s took the builder, energy and slot of the assembly bay – Earth hard: bay at 359 s)
      const after = have > 0 || bb.openingDone || (rp.firstAfter ?? []).every((v) => (ai.construction?.ownedCount(v) ?? 1) > 0
        || !resolveStructure(v, ai.race, unlocks));
      if (after && have < (rp.facilities ?? 1) && (have === 0 || (spare && busy))) {
        // v4: the first facility may outrank the build order's power / parts steps (research.json firstPriority)
        const priority = have === 0 ? (PRIORITY[rp.firstPriority] ?? PRIORITY.normal) : PRIORITY.normal;
        wants.push({ value: rp.facility ?? '@research', count: have + 1, priority });
      }
    }
    this.#air(wants, now);
    this.#deepMining(wants, now);
    techOf(ai).wishes(wants, now); // [A9-F4b] DataRelay, imaging poles, detectors, railguns, superweapon…
    ai.garrison?.wishes(wants, now); // [AID1] Defender: guard towers at remote mined deposits (managers/Garrison.js)
    this.#surplus(wants);
    bb.wantStructures = wants;
  }

  /**
   * [A10-base] Supply headroom wanted: max(difficulty.supplyHeadroom, AI_BASE.supplyVehicleFactor × the biggest supply
   * of a combat vehicle the team may produce now) – with a headroom of 8 a supply-5 tank waited behind every crew.
   */
  #supplyHeadroom() {
    const ai = this.ai;
    // [A10-base r2] campaign: the difficulty's headroom only (pre-A10 behaviour) unless AI_BASE.supplyInCampaign
    if (ai.campaign && !AI_BASE.supplyInCampaign) return (this.supplyWanted = ai.diff.supplyHeadroom ?? 0);
    let biggest = 0;
    const all = getStats().vehicles ?? {};
    for (const id of producibleVehicles(ai.race, ai.teamUnlocks)) {
      if (vehicleMatches('@combatVehicle', id)) biggest = Math.max(biggest, all[id]?.supply ?? 0);
    }
    this.supplyWanted = Math.max(ai.diff.supplyHeadroom ?? 0, biggest * AI_BASE.supplyVehicleFactor);
    return this.supplyWanted;
  }

  /**
   * [A10-base] Spending the ore surplus on buildings (AI_BASE.surplus <- buildOrders.json economy.<name>.surplus):
   * with at least `ore` after the opening (not in the economy hold, not in a campaign unless inCampaign), the next
   * `builds` entries ({ build: role / id, max, maxKey?: difficulty key capping max, near?: 'front' }) below their max
   * are wished one each, while fewer than `parallel` (default 1) surplus builds are under construction. Entries whose
   * rules are not met yet (tier, requirement) are passed; supply buildings only while the population cap can grow.
   * Research and production spending is a10-tech's (Production / Research); this only adds buildings.
   */
  #surplus(wants) {
    const ai = this.ai;
    const cfg = this.surplusCfg ?? AI_BASE.surplus;
    this.surplusOn = false;
    if (!cfg.builds?.length || !ai.bb.openingDone || ai.bb.econ?.hold) return;
    if (ai.campaign && !cfg.inCampaign) return;
    const eco = ai.world.economy;
    if (eco.infiniteResources || eco.amount(ai.team, 'ore') < cfg.ore) return;
    this.surplusOn = true;
    const own = ai.perception.own;
    const parallel = cfg.parallel ?? 1;
    let active = 0;
    for (const b of cfg.builds) if (own.building.some((s) => structureMatches(b.build, s.unitId))) active++;
    for (const b of cfg.builds) {
      if (active >= parallel) return;
      if (own.building.some((s) => structureMatches(b.build, s.unitId))) continue;
      // [FP1] production lines × the race's build time factor (slower production → more lines from the unused ore)
      const max = productionLines(Math.min(b.max ?? 0, b.maxKey ? (ai.diff[b.maxKey] ?? Infinity) : Infinity), b.build, ai.race);
      const owned = ai.construction?.ownedCount(b.build) ?? 0;
      if (owned >= max || wants.some((w) => w.value === b.build && w.count > owned)) continue;
      const id = resolveStructure(b.build, ai.race, ai.teamUnlocks);
      if (!id) continue;
      const stats = unitStats('structures', id, ai.race, ai.team);
      if (checkRules(ai.world, ai.team, ai.race, id, stats) !== '') continue;
      if (STRUCTURE_ROLES.supply(stats, id) && (fullPopulation(ai.race) || eco.populationCap(ai.team) >= eco.populationMaxOf(ai.team))) continue;
      const anchor = own.anchor;
      const near = b.near === 'front' && anchor ? add(anchor, ai.perception.frontDir(), cfg.towerDistance) : null;
      wants.push({ value: b.build, count: owned + 1, priority: PRIORITY[cfg.priority] ?? PRIORITY.normal, near });
      active++;
    }
  }

  /**
   * [H5] Deep extractors (@deepMining, difficulty.deepExtractor): one at a time up to `max`, after the opening and
   * from startAt, not in the economy hold nor while defending, with `minArmy` crewed robots owned and ore left above
   * minOre after paying for it. Only once the game's rules allow it (tier + research facility – no requirement is
   * built for it). The energy gate (Construction.powerCovers → a power plant first) and the spot (ring search behind
   * the HQ, like power plants) are Construction's. Also measures their ore income (deepOreIncome, status().deepOre).
   */
  #deepMining(wants, now) {
    const ai = this.ai;
    const own = ai.perception.own;
    let complete = 0;
    let rate = 0;
    for (const s of own.complete) {
      const deep = s.stats?.deepExtraction;
      if (!deep) continue;
      complete++;
      rate += deep.ratePerSecond ?? 0;
    }
    /** ore per second the own finished extractors give now (scaled by the energy work rate like the game) */
    this.deepOreIncome = rate * ai.world.economy.workRate(ai.team);
    this.deepCount = complete;
    const cfg = ai.diff.deepExtractor;
    if (!cfg || !((cfg.max ?? 0) > 0) || !ai.bb.openingDone || ai.bb.econ?.hold || ai.bb.state === 'defend') return;
    if (now < (cfg.startAt ?? 0) || own.crewedMechs.length < (cfg.minArmy ?? 0)) return;
    const id = resolveStructure('@deepMining', ai.race, ai.teamUnlocks);
    if (!id) return;
    const stats = unitStats('structures', id, ai.race, ai.team);
    if (checkRules(ai.world, ai.team, ai.race, id, stats) !== '') return;
    const have = ai.construction?.ownedCount('@deepMining') ?? complete;
    if (have >= cfg.max || have > complete) return; // the limit / one is still being built
    if (this.deepNeedId !== id) { this.deepNeedId = id; this.deepNeed = { ore: (stats.cost?.ore ?? 0) + (cfg.minOre ?? 0) }; }
    if (!affordsAbove(ai.world.economy, ai.team, this.deepNeed)) return;
    wants.push({ value: '@deepMining', count: have + 1, priority: PRIORITY[cfg.priority] ?? PRIORITY.normal });
  }

  /**
   * R3 (difficulty.air): the aircraft hangar (@aircraft) once the opening is done, from hangarAt, when the game's
   * rules allow it (research tier – the requirement buildings Construction adds itself); anti-air towers
   * (@antiAir) while enemy aircraft are known (Perception.enemyAir). Not in the economy hold. Towers / the hangar
   * are energy consumers: Construction's power gate builds plants first.
   */
  #air(wants, now) {
    const ai = this.ai;
    const cfg = ai.diff.air;
    if (!cfg || !ai.bb.openingDone || ai.bb.econ?.hold) return;
    const unlocks = ai.teamUnlocks;
    const owned = (value) => ai.construction?.ownedCount(value) ?? 0;
    if (cfg.hangarAt !== null && cfg.hangarAt !== undefined && now >= cfg.hangarAt && (cfg.aircraft ?? 0) > 0) {
      const id = resolveStructure('@aircraft', ai.race, unlocks);
      if (id && owned('@aircraft') === 0) {
        const rule = checkRules(ai.world, ai.team, ai.race, id, unitStats('structures', id, ai.race, ai.team));
        // [E1] air.hangarPriority (default normal): high outranks the normal wishes, so Construction reserves its ore
        // (bb.reserved – parts wait, Research only spends above it) instead of losing it to research and parts
        const priority = PRIORITY[cfg.hangarPriority] ?? PRIORITY.normal;
        if (rule === '' || rule === 'requires') wants.push({ value: '@aircraft', count: 1, priority });
      }
    }
    const enemyAir = ai.perception.enemyAir(now);
    const towers = Math.min(cfg.antiAir?.towers ?? 0, enemyAir);
    if (towers > 0 && resolveStructure('@antiAir', ai.race, unlocks)) {
      const have = owned('@antiAir');
      // [A9-F4b] the dedicated AA tower (air-only weapon, turretAntiAir after its research) once the team may build it;
      // `have` counts every anti-air tower, so the cheap dual-purpose one built before still counts
      const aa = resolveStructure('@airDefense', ai.race, unlocks);
      const value = aa && checkRules(ai.world, ai.team, ai.race, aa, unitStats('structures', aa, ai.race, ai.team)) === '' ? aa : '@antiAir';
      if (have < towers) wants.push({ value, count: value === '@antiAir' ? have + 1 : owned(value) + 1, priority: PRIORITY.high });
    }
  }

  /**
   * v4: guard against the economy trap (docs/notes/ai-v4.md). With fewer trucks (+ queued) than
   * difficulty.econ.minHarvesters:
   *   - bb.econ.hold: Production assembles no robots, orders no parts / crews / extra vehicles, Maintenance starts no
   *     bay repairs (not while defending) – before, they ate the income of one truck and the factory never fitted;
   *   - the missing link is wanted urgently and marked as an economy build (bb.econ.structures): no vehicle factory →
   *     the factory; population full → a supply building. Construction then reserves its cost also against
   *     high-priority spending (bb.econReserve).
   * A full population is an economy build at any time (nothing else can be produced) – urgent, reserved.
   * bb.econ.block = what keeps the economy back (status().econBlock), null when nothing.
   */
  #econ(wants, wantHarvesters) {
    const ai = this.ai;
    const bb = ai.bb;
    const cfg = ai.diff.econ ?? {};
    const p = ai.perception;
    const eco = ai.world.economy;
    const team = ai.team;
    const unlocks = ai.teamUnlocks;
    const truckId = resolveVehicle('@harvester', ai.race, unlocks);
    const min = truckId ? Math.min(cfg.minHarvesters ?? 0, wantHarvesters) : 0;
    const queued = (ai.world.production?.itemsOfTeam(team) ?? [])
      .filter((i) => i.kind === 'vehicle' && vehicleMatches('@harvester', i.unitId)).length;
    const trucks = p.own.harvesters.length + queued;
    const lack = trucks < min;
    const structures = [];
    let block = null;

    // D2: no main building (start set 1 / lost HQ) – it comes before everything else. Without it the population cap and
    // the income are gone, so a supply building / vehicle factory wish would only take the builder's first slots.
    const hqLost = this.#hqLost(wants, structures);

    // Population: full (no room for a truck) – a supply building first
    const cap = eco.populationCap(team);
    const used = eco.populationUsed(team) + (ai.world.production?.queuedSupply?.(team) ?? 0); // [UPR1] + waiting items
    const max = eco.populationMaxOf(team); // [W5b] rules populationMax and the menu's population limit
    const truckSupply = truckId ? (unitStats('vehicles', truckId, ai.race, team)?.supply ?? 1) : 1;
    const popFull = !fullPopulation(ai.race) && cap < max && used + truckSupply > cap;
    if (popFull && !hqLost && resolveStructure('@supply', ai.race, unlocks)) {
      const supply = p.own.structures.filter((s) => (s.stats.supplyProvided ?? 0) > 0 && !s.stats.hq);
      if (!supply.some((s) => !s.complete)) wants.push({ value: '@supply', count: supply.length + 1, priority: PRIORITY.urgent });
      structures.push('@supply');
      block = `population ${used}/${cap}`;
    }
    if (lack) {
      const factories = p.own.structures.filter((s) => structureMatches('@vehicles', s.unitId)); // R3: not the hangar
      if (!factories.length && !hqLost && resolveStructure('@vehicles', ai.race, unlocks)) {
        wants.push({ value: '@vehicles', count: 1, priority: PRIORITY.urgent });
        structures.push('@vehicles');
        block ??= 'no vehicle factory';
      } else if (!factories.some((s) => s.complete)) block ??= 'vehicle factory building';
      block ??= `trucks ${trucks}/${min}`;
    }
    // D3: the HQ (matter converter) is lost – without it every income is cut to noHqIncomeFactor. Once the ore for it
    // is there it is wanted urgently, reserved as an economy build, and the hold stops new consumers so the energy
    // for it can gather (a lost HQ under attack: no hold while defending, as for the trucks). See #hqLost above.
    // the HQ comes first in the indicator (also while it is rebuilt, or while its ore is missing)
    if (!eco.hasHq(team)) {
      const hqText = p.own.hq ? 'no HQ (rebuilding)' : hqLost ? 'no HQ' : 'no HQ (ore missing)';
      block = block ? `${hqText}, ${block}` : hqText;
    }
    const wait = ai.construction?.waiting;
    if (block && wait?.econ) block += ` (${wait.id}: ${wait.why})`;
    const hold = (lack || hqLost) && cfg.hold !== false && bb.state !== 'defend';
    bb.econ = { hold, lack, structures, block, trucks, min, hqLost };
  }

  /** D3: wants the HQ back when none is owned (not even under construction) and its ore is there. @returns {boolean} */
  #hqLost(wants, structures) {
    const ai = this.ai;
    if (ai.perception.own.hq || (ai.construction?.ownedCount('@hq') ?? 0) > 0) return false;
    const id = resolveStructure('@hq', ai.race, ai.teamUnlocks);
    if (!id) return false;
    const cost = unitStats('structures', id, ai.race, ai.team)?.cost ?? {};
    // "has the ore for it": ore only – the energy (200) gathers during the hold
    this.hqOre ??= { ore: cost.ore ?? 0 };
    if (!affordsAbove(ai.world.economy, ai.team, this.hqOre)) return false;
    wants.push({ value: '@hq', count: 1, priority: PRIORITY.urgent });
    structures.push('@hq');
    this.#hqEnergy(wants, structures, cost);
    return true;
  }

  /**
   * D2: the HQ costs energy too (start set 1 starts with a share of the cap only), and with no HQ the plants give just
   * noHqIncomeFactor of their income. Power plants are wanted (urgent, economy builds – the hold lets them through) so
   * the missing energy arrives within AI.hqRecovery.energySeconds, as many as the ore above the HQ's price pays for.
   */
  #hqEnergy(wants, structures, hqCost) {
    const ai = this.ai;
    const eco = ai.world.economy;
    if (eco.infiniteResources) return;
    const missing = (hqCost.energy ?? 0) - eco.amount(ai.team, 'energy');
    if (missing <= 0) return;
    const plantId = resolveStructure('@power', ai.race, ai.teamUnlocks);
    const plant = plantId ? unitStats('structures', plantId, ai.race, ai.team) : null;
    const perSecond = (plant?.income?.energy ?? 0) * (getStats().rules.economy?.noHqIncomeFactor ?? 1);
    if (!(perSecond > 0)) return;
    const cfg = AI.hqRecovery;
    const owned = ai.construction?.ownedCount('@power') ?? 0;
    const target = Math.min(cfg.maxPlants, Math.ceil(missing / (perSecond * cfg.energySeconds)));
    const plantOre = plant.cost?.ore ?? 0;
    const spare = eco.amount(ai.team, 'ore') - (hqCost.ore ?? 0);
    const affordable = plantOre > 0 ? Math.floor(Math.max(0, spare) / plantOre) : target;
    const count = Math.max(owned, Math.min(target, owned + affordable));
    if (count <= owned) return;
    wants.push({ value: '@power', count, priority: PRIORITY.urgent });
    structures.push('@power');
  }
}
