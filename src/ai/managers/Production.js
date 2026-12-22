// Steel Men AI – production: vehicles (trucks, builders, combat vehicles), crews for every robot, robot parts and
// their assembly. Robots are planned as loadouts ("plans") scored from the part stats of what the team may make
// now (data/ai/armies.json: role weights, cost limits, score weights) – no part or faction names in the code.
// Everything is queued through the production commands after world.production.check() says they can run; the
// resources Construction keeps for its next building (bb.reserved) are not spent on normal-priority items.
import { AI, AID1, ARMS, AI_TECH } from '../../config.js';
import { partStats, weaponDps, unitStats, applyArmor, crewStats, raceFactor, PRODUCTION_CATEGORY } from '../../data/Stats.js';
import { MECH_SLOTS, PART_SLOTS, ARM_SLOTS, catalogSlot } from '../../game/PartStock.js';
import { PRODUCES, REASON } from '../../game/Production.js';
import { terrainClassOf } from '../../game/TerrainTypes.js';
import { PRIORITY, weightedPick, affordsAbove, weaponDefsOf } from '../util.js';
import { vehicleMatches, resolveVehicles, hitsAir, merge, productionLines } from '../AiData.js';
import { a10Active } from './Tech.js';

/** Items a producer may hold before the AI queues more there (keeps queues short and flexible) */
const MAX_AI_QUEUE = 2;
/** Commands just issued count as queued for this long (s) – they run at the next tick */
const INFLIGHT_SECONDS = 2;
/** Candidates kept per slot when scoring loadouts */
const TOP_ARMS = 6;
const TOP_TORSOS = 6;
const groundWeapons = (st) => (st.weapons ?? []).filter((w) => (w.targets ?? ['ground']).includes('ground'));
const airDps = (st) => (st.weapons ?? []).filter(hitsAir).reduce((s, w) => s + weaponDps(w), 0);
/** R3: vehicle roles whose finished units count as in flight (besides bb.minVehicles) */
const EXTRA_VEHICLE_ROLES = ['@combatVehicle', '@aircraft', '@support']; // [NM3-W2] + support (shield / repair truck)
/** R3: robot role of anti-air plans (not in armies.json – Military sets its stance / behaviour from its weapons) */
const ANTI_AIR_ROLE = 'antiAir';

export class ProductionManager {
  constructor(ai) {
    this.ai = ai;
    this.plans = [];        // robot loadouts being produced: { role, loadout, slots: { path: slot } }
    this.inflight = [];     // { what, until } – commands issued, not executed yet
    this.spawning = [];     // [E1] { supply, until } – finished units with population not in the world yet
    this.statCache = new Map();
    this.cacheTime = -Infinity;
  }

  get prod() { return this.ai.world.production; }
  get team() { return this.ai.team; }

  think(now) {
    this.inflight = this.inflight.filter((f) => f.until > now);
    if (this.spawning.length) this.spawning = this.spawning.filter((s) => s.until > now);
    if (now - this.cacheTime > AI.partStatsCacheSeconds) { this.statCache.clear(); this.cacheTime = now; }
    // v2: Production.addCompleteListener tells exactly when an item finished; older game builds: queue diffing
    if (!this.unlisten && this.prod.addCompleteListener) {
      this.unlisten = this.prod.addCompleteListener((item) => this.#onComplete(item));
      this.listenProd = this.prod;
    }
    if (!this.unlisten) this.#trackFinished(now);
    this.#updateSurplus();
    this.#airPlan(now);
    this.#vehicleHold(now);
    this.#vehicles(now);
    this.#releasePopulation(now);
    // v4: economy hold (Economy #econ: too few trucks) – no crews, parts or robots until the trucks are ordered
    if (this.ai.bb.econ?.hold) { this.econHeld = (this.econHeld ?? 0) + 1; this.mechWhy = 'econ hold'; return; }
    this.#crews(now);
    this.#mechs(now);
  }

  // ---------- helpers ----------

  #items(kind) { return this.prod.itemsOfTeam(this.team).filter((i) => i.kind === kind); }

  #inflightCount(what) { return this.inflight.filter((f) => f.what === what).length; }

  /**
   * A finished vehicle / crew leaves the queue a moment before it appears in the world (deferred spawn) and in
   * Perception: it counts as in flight meanwhile, so it is not ordered twice.
   */
  #trackFinished(now) {
    const current = new Map();
    for (const i of this.prod.itemsOfTeam(this.team)) {
      if (i.kind === 'crew') current.set(i.id, ['crew']);
      else if (i.kind === 'vehicle') current.set(i.id, Object.keys(this.ai.bb.minVehicles).concat(EXTRA_VEHICLE_ROLES).filter((v) => vehicleMatches(v, i.unitId)));
    }
    for (const [id, whats] of this.seen ?? []) {
      if (current.has(id)) continue;
      for (const what of whats) this.inflight.push({ what, until: now + AI.perceptionInterval * 2 + INFLIGHT_SECONDS });
    }
    this.seen = current;
  }

  /** Completion listener: a finished crew / vehicle counts as in flight until Perception lists it */
  #onComplete(item) {
    if (item.team !== this.team || !this.ai.enabled) return;
    const until = this.ai.now + AI.perceptionInterval * 2 + INFLIGHT_SECONDS;
    // [E1] the unit's id was reserved just now (World.spawnDeferred, synchronously before the listeners): its
    // population counts until that id enters the world (#freePopulation), at most AI.spawnPopulationSeconds
    if ((item.supply ?? 0) > 0 && (item.kind === 'crew' || item.kind === 'vehicle')) {
      this.spawning.push({ supply: item.supply, eid: this.ai.world.nextEid - 1, until: this.ai.now + AI.spawnPopulationSeconds });
    }
    if (item.kind === 'crew') this.inflight.push({ what: 'crew', until });
    else if (item.kind === 'vehicle') {
      for (const what of Object.keys(this.ai.bb.minVehicles).concat(EXTRA_VEHICLE_ROLES)) {
        if (vehicleMatches(what, item.unitId)) this.inflight.push({ what, until });
      }
    }
  }

  /**
   * R3: energy gate of aircraft / anti-air robots – the store runs low (isLowEnergy), or the plan is short (Economy
   * powerShort) AND the store is below difficulty.power.stockShare of its cap. [E1] Before, a short plan alone held
   * them: hard (seed 11) had a hangar and no aircraft for 7 min – planned use 69 × coverage > income while the plants
   * waited for ore, the store itself was fine.
   */
  energyShort() {
    const eco = this.ai.world.economy;
    if (!eco) return false;
    if (eco.isLowEnergy?.(this.team)) return true;
    if (!this.ai.economy?.powerShort) return false;
    const share = this.ai.diff.power?.stockShare ?? 0;
    return eco.amount(this.team, 'energy') < eco.energyShareBase(this.team) * share; // [W5b] finite with an ∞ cap
  }

  /** Removes the completion listener (AiPlayer.stop) */
  dispose() { this.unlisten?.(); this.unlisten = null; }

  // ---------- [A10-tech] surplus, combat vehicle hold, score ----------

  /**
   * Surplus mode (armies.json surplus): after the opening, outside the economy hold, ore ≥ surplus.ore and energy ≥
   * surplus.energy (off again below AI_TECH.surplusOffShare of both). Meanwhile: dearer loadouts (mechCostFactor ×
   * the phase limits), every part factory, extraPlans more robot plans, vehicleShareFactor × combat vehicles, the
   * strongest vehicles (surplusCostExponent); Tech.js reads bb.surplus and wants more production lines.
   */
  #updateSurplus() {
    const ai = this.ai;
    const cfg = ai.armies.surplus;
    const eco = ai.world.economy;
    let on = false;
    if (eco && a10Active(ai, cfg) && ai.bb.openingDone && !ai.bb.econ?.hold) {
      const share = this.surplus ? AI_TECH.surplusOffShare : 1;
      on = eco.amount(this.team, 'ore') >= (cfg.ore ?? Infinity) * share && eco.amount(this.team, 'energy') >= (cfg.energy ?? 0) * share;
    }
    if (on !== Boolean(this.surplus)) ai.note(on ? 'surplus on – more lines, dearer parts' : 'surplus off');
    this.surplus = on;
    ai.bb.surplus = on;
  }

  /**
   * Combat vehicle hold (armies.json vehicles.hold): a combat vehicle refused for population / money since
   * afterSeconds (last refusal at most staleSeconds ago) gets its supply and cost kept free for maxSeconds – crews
   * (and so robot assembly) and normal-priority parts leave them, Economy counts the supply in its headroom
   * (bb.airPopReserve) and builds supply first – then cooldown s without a hold. A15: Mars' only combat vehicles cost
   * 460+ and 5 population; the free headroom (supplyHeadroom 8 − the aircraft reserve) always went to crews first.
   */
  #vehicleHold(now) {
    const ai = this.ai;
    const vcfg = ai.armies.vehicles;
    const cfg = vcfg?.hold;
    this.vehPop = 0;
    this.vehCost = null;
    if (this.vehWaitSince === null || this.vehWaitSince === undefined || !cfg || !a10Active(ai, vcfg)) return;
    const waited = now - this.vehWaitSince;
    if (now - (this.vehFailAt ?? -Infinity) > (cfg.staleSeconds ?? Infinity)) {
      this.vehWaitSince = null; // not tried any more (want met, trucks first …)
    } else if (waited >= (cfg.afterSeconds ?? Infinity) + (cfg.maxSeconds ?? 0)) {
      this.vehWaitSince = null;
      this.vehHoldUntil = now + (cfg.cooldown ?? 0);
      ai.note('combat vehicle hold ended');
    } else if (waited >= (cfg.afterSeconds ?? Infinity) && ai.bb.state !== 'defend') {
      if (!this.vehHolding) ai.note('combat vehicle hold – population and ore kept for it');
      this.vehPop = this.vehWait?.supply ?? 0;
      this.vehCost = this.vehWait?.cost ?? null;
      this.vehHolds = (this.vehHolds ?? 0) + 1;
    }
    this.vehHolding = this.vehPop > 0 || this.vehCost !== null;
    ai.bb.airPopReserve = (this.airPop ?? 0) + this.vehPop;
  }

  /** A combat vehicle was tried (#vehicles): issued ends the wait; refused for population / money starts it */
  #vehicleTried(issued, now) {
    if (issued) { this.vehWaitSince = null; return; }
    if (this.lastFail !== REASON.population && this.lastFail !== REASON.resources) return;
    // [A10-tech r2] hold.maxHave: only a team with (almost) no combat vehicle holds crews / parts for one – Venus hard
    // poured robots' population and ore into replacing lost light tanks (A10 tournament: 0/4 wins)
    const max = this.ai.armies.vehicles?.hold?.maxHave;
    if (max !== undefined && this.#haveVehicles('@combatVehicle') >= max) { this.vehWaitSince = null; return; }
    this.vehFailAt = now;
    if ((this.vehWaitSince === null || this.vehWaitSince === undefined) && now >= (this.vehHoldUntil ?? -Infinity)) this.vehWaitSince = now;
    this.vehWait ??= { supply: 0, cost: null };
    this.vehWait.supply = this.lastSupply ?? 0;
    this.vehWait.cost = this.lastCost;
  }

  /** Money normal-priority items leave: the waiting aircraft (E1) and the held combat vehicle (one reused object) */
  #partKeep(what) {
    const air = what !== '@aircraft' ? this.airCost : null;
    const veh = what !== '@aircraft' && what !== '@combatVehicle' ? this.vehCost : null;
    if (!veh) return air;
    if (!air) return veh;
    const buf = this.keepBuf ??= {};
    for (const r in buf) buf[r] = 0;
    for (const r in air) buf[r] = (buf[r] ?? 0) + (air[r] ?? 0);
    for (const r in veh) buf[r] = (buf[r] ?? 0) + (veh[r] ?? 0);
    return buf;
  }

  /** Loadout score weights: armies.json score, for campaign AIs with armies.json campaignScore merged in (A16 values) */
  #scoreCfg() {
    const armies = this.ai.armies;
    if (this.scoreSrc !== armies) {
      this.scoreSrc = armies;
      this.scoreCfg = this.ai.campaign && armies.campaignScore ? merge(armies.score, armies.campaignScore) : armies.score;
    }
    return this.scoreCfg;
  }

  /**
   * score.abilityShare { ability type / movement type: wanted army share }: factor 0..1 of that feature's score bonus
   * = 1 − (own robots + robots in assembly + plans having it) / (all of them × share) – the deflector / photon jets show
   * up in part of the army instead of all or none. null without the table. Reused object.
   */
  #abilityScale(w) {
    const target = w.abilityShare;
    if (!target) return null;
    const count = this.abilityCount ??= {};
    const scale = this.abilityScaleBuf ??= {};
    for (const k in target) count[k] = 0;
    let total = 0;
    for (const m of this.ai.perception.own.mechs) total += this.#countFeatures(m.loadout, target, count);
    for (const i of this.#items('mech')) total += this.#countFeatures(i.loadout, target, count);
    for (const plan of this.plans) total += this.#countFeatures(plan.loadout, target, count);
    for (const k in target) scale[k] = total > 0 ? (target[k] > 0 ? Math.max(0, 1 - count[k] / (total * target[k])) : 0) : 1;
    return scale;
  }

  /** Adds a loadout's features (deflect…, legs movement type) to `count`; 1 = counted, 0 = no loadout */
  #countFeatures(loadout, target, count) {
    if (!loadout) return 0;
    for (const k in target) {
      let has = false;
      for (const slot of MECH_SLOTS) {
        const path = loadout[slot];
        if (!path) continue;
        const st = this.#stat(path, slot);
        if (slot === 'legs' && st?.mobility?.movementType === k) { has = true; break; }
        if ((st?.abilities ?? []).some((a) => a.type === k)) { has = true; break; }
      }
      if (has) count[k]++;
    }
    return 1;
  }

  /**
   * [A10-tech r2] Cost exponent of the loadout value: score.rich { ore, energy, costExponent, difficulties } – a team
   * of one of `difficulties` (difficulty id) with at least that much ore and energy in store weighs cost less, so the
   * researched torsos / legs beat the cheap Basic ones (tournament: 80–90 % Basic/Basic robots on hard). Else
   * score.costExponent.
   */
  #costExponent(w) {
    const rich = w.rich;
    const ai = this.ai;
    if (!a10Active(ai, rich) || (rich.difficulties && !rich.difficulties.includes(ai.diff.id))) return w.costExponent;
    const eco = ai.world.economy;
    if (!eco || eco.amount(this.team, 'ore') < (rich.ore ?? Infinity) || eco.amount(this.team, 'energy') < (rich.energy ?? 0)) return w.costExponent;
    this.richPlans = (this.richPlans ?? 0) + 1;
    return rich.costExponent ?? w.costExponent;
  }

  /** armies.json terrain on: map speed factor of a chassis class ^ terrain.weight (1 when off / unknown class) */
  #terrainFactor(cls) {
    const cfg = this.ai.armies.terrain;
    if (!a10Active(this.ai, cfg)) return 1;
    return (this.ai.perception.terrainFactors()[cls] ?? 1) ** (cfg.weight ?? 0);
  }

  /** Finished own producers of `what`, least busy first (only those with room in the AI's short queue) */
  #producers(what, limit = Infinity) {
    return this.prod.producersOf(this.team, what).slice(0, limit)
      .filter((s) => s.complete && this.prod.itemsOf(s.eid).length < MAX_AI_QUEUE)
      .sort((a, b) => this.prod.itemsOf(a.eid).length - this.prod.itemsOf(b.eid).length);
  }

  /**
   * Enough resources once the reservation of Construction is respected. High priority ignores bb.reserved, but v4:
   * not the economy reserve (bb.econReserve – vehicle factory / supply in an economy trap), except trucks themselves
   * and anything while defending.
   */
  #canSpend(cost = {}, priority, what = null) {
    const eco = this.ai.world.economy;
    const bb = this.ai.bb;
    const econExempt = what === '@harvester' || bb.state === 'defend';
    const reserved = priority >= PRIORITY.high ? (econExempt ? {} : (bb.econReserve ?? {})) : (bb.reserved ?? {});
    // [E1] parts (normal priority, not the aircraft itself) leave the ore of an aircraft that waits for money
    // [A10-tech] … and of a held combat vehicle (#vehicleHold)
    const air = priority < PRIORITY.high && bb.state !== 'defend' ? this.#partKeep(what) : null;
    const ok = affordsAbove(eco, this.team, cost, reserved, air);
    if (!ok && priority >= PRIORITY.high && !econExempt && Object.keys(bb.econReserve ?? {}).length) this.econReserved = (this.econReserved ?? 0) + 1;
    return ok;
  }

  #starve(cost) {
    const eco = this.ai.world.economy;
    const missing = Object.keys(eco.missing(this.team, cost ?? {}));
    for (const r of missing) this.ai.bb.starved[r] = this.ai.now;
    if (missing.length) this.ai.budget?.wait('army', missing); // v3: the army bucket waits for money
  }

  /**
   * Checks and issues a production command; `what` marks it as in flight. `popReserve` [E1]: the unit must leave the
   * population kept for aircraft (#airPlan) free. this.lastFail = why it was not issued ('' when it was).
   * @returns {boolean} issued
   */
  #try(cmd, priority, what, { popReserve = false } = {}) {
    const res = this.prod.check({ ...cmd, team: this.team });
    this.lastFail = '';
    this.lastCost = res.cost ?? null; // [A1-5] #parts: was it a part with an energy cost?
    this.lastSupply = res.supply ?? 0; // [A10-tech] combat vehicle hold
    if (!res.ok) {
      this.lastFail = res.reason;
      if (res.reason === REASON.resources) this.#starve(res.cost);
      return false;
    }
    // [E1] every unit with population also waits for the units still spawning (#freePopulation)
    if (!this.#fitsPopulation(res.supply ?? 0, popReserve)) {
      this.popHeld = (this.popHeld ?? 0) + 1;
      this.lastFail = REASON.population;
      return false;
    }
    if (!this.#canSpend(res.cost, priority, what)) { this.#starve(res.cost); this.lastFail = REASON.resources; return false; }
    // v3: budget buckets (Budget.js) – normal priority gives way while research waits below its phase share
    if (priority < PRIORITY.high && this.ai.budget && !this.ai.budget.allows('army', res.cost)) {
      this.budgetHeld = (this.budgetHeld ?? 0) + 1;
      this.lastFail = 'budget';
      return false;
    }
    this.ai.issue(cmd, { priority });
    this.inflight.push({ what, until: this.ai.now + INFLIGHT_SECONDS });
    // [E1] the command waits in the rate limiter: its population counts until the game reserves it
    if ((res.supply ?? 0) > 0) this.spawning.push({ supply: res.supply, until: this.ai.now + INFLIGHT_SECONDS });
    if (what !== '@harvester' && what !== '@builder') this.ai.budget?.record('army', res.cost);
    return true;
  }

  // ---------- vehicles ----------

  #vehicles(now) {
    const ai = this.ai;
    const own = ai.perception.own;
    const wants = { ...ai.bb.minVehicles };
    if (ai.bb.openingDone && ai.diff.combatVehicleShare > 0) {
      const k = this.surplus ? (ai.armies.surplus?.vehicleShareFactor ?? 1) : 1; // [A10-tech] surplus: more vehicles
      wants['@combatVehicle'] = Math.floor(own.crewedMechs.length * ai.diff.combatVehicleShare * k);
      // [A10-tech r2] armies.json vehicles.maxPerMech: the army stays mostly robots whatever the share / surplus
      const vcfg = ai.armies.vehicles;
      if (a10Active(ai, vcfg) && vcfg.maxPerMech !== undefined) {
        wants['@combatVehicle'] = Math.min(wants['@combatVehicle'], Math.floor(own.crewedMechs.length * vcfg.maxPerMech));
      }
      // [AID1] a build order's @combatVehicle step stays a floor (Vehicles doctrine build orders; none in the others)
      const floor = ai.bb.minVehicles['@combatVehicle'];
      if (floor > wants['@combatVehicle']) wants['@combatVehicle'] = floor;
    }
    // [P2711-W4] the attack plan's raid wants its cheap combat vehicles (#vehicleFor picks the cheapest) before the army
    const raid = ai.attackPlan?.raidVehiclesWanted(now) ?? 0;
    let raidPick = false; // [A10-tech] raid vehicles: cheap by armies.json vehicles.raidCostExponent
    if (raid > (wants['@combatVehicle'] ?? 0)) { wants['@combatVehicle'] = raid; raidPick = true; }
    // [NM3-W2] M17 support truck (shield / repair, role '@support'): at most armies.json vehicles.support.maxPerGroup of them per
    // group of mechsPerGroup crewed robots (and maxTotal in all); never one the data hides (buildable false → no candidate)
    const sup = ai.armies.vehicles?.support;
    if (ai.bb.openingDone && sup && a10Active(ai, ai.armies.vehicles)) {
      const groups = Math.floor(own.crewedMechs.length / (sup.mechsPerGroup > 0 ? sup.mechsPerGroup : Infinity));
      const n = Math.min(sup.maxTotal ?? Infinity, groups * (sup.maxPerGroup ?? 1));
      if (n > 0) wants['@support'] = n;
    }
    // R3 (difficulty.air): aircraft – the number #airPlan wants
    const waited = this.airWaitsForPopulation;
    this.airWaitsForPopulation = false;
    this.airCost = null;
    if (this.airWant > 0) wants['@aircraft'] = this.airWant;
    const queued = this.#items('vehicle');
    // v4: trucks first (one vehicle per think); in the economy hold only trucks (a builder only when none is left)
    const hold = ai.bb.econ?.hold;
    // [v20] aircraft before combat vehicles: a free population slot goes to the aircraft first
    const rank = (v) => (v === '@harvester' ? 0 : v === '@combatVehicle' ? 3 : v === '@aircraft' ? 2 : 1);
    const entries = Object.entries(wants).sort(([a], [b]) => rank(a) - rank(b));
    const factories = this.#producers(PRODUCES.vehicle);
    // [R5] main building with a builder fallback (stats.builderFallback): offered by check() only while the team has no builder
    const hqs = this.prod.world.structures
      .filter((s) => s.team === this.team && s.complete && !s.destroyed && !s.removed && s.stats?.builderFallback
        && this.prod.itemsOf(s.eid).length < MAX_AI_QUEUE)
      .sort((a, b) => a.eid - b.eid);
    if (!factories.length && !hqs.length) return;
    for (const [value, want] of entries) {
      if (!want) continue;
      const candidates = value === '@builder' ? [...factories, ...hqs] : factories;
      if (!candidates.length) continue;
      if (hold && value !== '@harvester' && !(value === '@builder' && !own.builders.length)) continue;
      if (value === '@aircraft' && this.energyShort()) continue; // R3: energy gate
      if (value === '@combatVehicle' && this.airWaitsForPopulation) continue; // [v20] the aircraft gets the population
      const have = this.#haveVehicles(value, queued);
      if (have >= want) continue;
      // R3: the first producer that can make this role (a hangar makes no trucks, a vehicle factory no aircraft)
      let factory = null;
      let id = null;
      for (const f of candidates) {
        id = this.#vehicleFor(value, f, raidPick);
        if (id) { factory = f; break; }
      }
      if (!id) continue;
      const priority = value === '@combatVehicle' || value === '@aircraft' || value === '@support' ? PRIORITY.normal : PRIORITY.high;
      const cmd = { type: 'queueUnit', producer: factory.eid, kind: 'vehicle', unitId: id };
      // [E1] combat vehicles leave the aircraft reserve free; trucks / builders (economy) do not wait for it
      // [A10-tech] 'air': only the aircraft reserve, not the population held for this very vehicle
      const issued = this.#try(cmd, priority, value, { popReserve: value === '@combatVehicle' ? 'air' : value === '@support' });
      if (value === '@combatVehicle') this.#vehicleTried(issued, now);
      if (value === '@support' && !issued) continue; // [NM3] a support truck that does not fit must not hold aircraft / combat vehicles
      if (issued || value !== '@aircraft') return; // one per think: the factory list changed
      if (this.lastFail === REASON.population) {
        // the population is full (the reserve came too late or the army took no losses): crews and combat vehicles
        // wait (#airPlan reserve), #releasePopulation cancels queued ones after air.releaseAfter s
        this.airWaitsForPopulation = true;
        this.airPopHeld = (this.airPopHeld ?? 0) + 1;
        if (!waited) this.airPopSince = now;
      } else if (this.lastFail === REASON.resources) {
        this.airCost = this.prod.check({ ...cmd, team: this.team }).cost ?? null; // #canSpend: parts leave it
      }
      return;
    }
  }

  /** Own vehicles answering a role + queued ones + those in flight */
  #haveVehicles(value, queued = this.#items('vehicle')) {
    let n = this.#inflightCount(value);
    for (const v of this.ai.perception.own.vehicles) if (vehicleMatches(value, v.unitId)) n++;
    for (const i of queued) if (vehicleMatches(value, i.unitId)) n++;
    return n;
  }

  // ---------- population plan for aircraft (E1) ----------

  /**
   * [E1] Aircraft wanted (difficulty.air: one per aircraftPerMechs own robots, at least one, at most `aircraft`) and
   * the population kept free for them: from air.reserveFrom s (or once a hangar is owned) the next
   * min(missing, reserveAircraft) aircraft get their supply reserved – crews, combat vehicles and robot assembly
   * (#assemble: a robot needs a crew) do not use it. The reserve rolls: a finished aircraft frees its slot for the
   * next one. Economy counts bb.airPopReserve in the supply headroom, so supply buildings come ahead of it.
   * Before (v20) only the moment an aircraft did not fit held robots – they take no population, so nothing ever
   * freed a place (hard 104/100, airPopHeld growing forever).
   */
  #airPlan(now) {
    const ai = this.ai;
    const air = ai.diff.air;
    this.airWant = 0;
    this.airPop = 0;
    ai.bb.airPopReserve = 0;
    if (!ai.bb.openingDone || !((air?.aircraft ?? 0) > 0) || !((air.aircraftPerMechs ?? 0) > 0)) return;
    this.airWant = Math.min(air.aircraft, Math.max(1, Math.floor(ai.perception.own.mechs.length / air.aircraftPerMechs)));
    const from = air.reserveFrom ?? air.hangarAt;
    const hangar = (ai.construction?.ownedCount('@aircraft') ?? 0) > 0;
    if (!hangar && (from === null || from === undefined || now < from)) return;
    const supply = this.#airSupply();
    if (!(supply > 0)) return;
    const missing = Math.max(0, this.airWant - this.#haveVehicles('@aircraft'));
    this.airPop = Math.min(missing, air.reserveAircraft ?? 1) * supply;
    ai.bb.airPopReserve = this.airPop;
  }

  /** Supply of the biggest aircraft the team may make (the reserve fits whichever #vehicleFor picks); 0 = none */
  #airSupply() {
    const key = 'air|supply';
    if (!this.statCache.has(key)) {
      const ai = this.ai;
      let max = 0;
      for (const id of resolveVehicles('@aircraft', ai.race, ai.teamUnlocks)) {
        max = Math.max(max, unitStats('vehicles', id, ai.race, this.team)?.supply ?? 0);
      }
      this.statCache.set(key, max);
    }
    return this.statCache.get(key);
  }

  /** Population of one crew squad (crewStats clones – cached with the part stats) */
  #crewSupply() {
    const key = 'crew|supply';
    if (!this.statCache.has(key)) this.statCache.set(key, crewStats(this.ai.race, this.team)?.supply ?? 0);
    return this.statCache.get(key);
  }

  /** Empty robots outside bays (and crewless vehicles) a crew can reach (Military bb.unreachableMechs are left out) */
  #mechsWaitingForCrew() {
    const bad = this.ai.bb.unreachableMechs;
    let n = 0;
    for (const m of this.ai.perception.own.uncrewedMechs) if (!m.inside && !bad?.has(m.eid)) n++;
    for (const v of this.ai.perception.own.crewlessVehicles) if (v.canBoard && !bad?.has(v.eid)) n++; // [A9-F4b] after a neutron bomb
    return n;
  }

  /**
   * Does a unit of `supply` fit next to the population kept for aircraft? (reserve false: only the real free room;
   * true: also the held combat vehicle's, [A10-tech] 'air': only the aircraft reserve)
   */
  #fitsPopulation(supply, reserve = true) {
    if (!(supply > 0)) return true;
    return this.#freePopulation(reserve) >= supply;
  }

  /**
   * Free population above the aircraft reserve (Infinity for a team without a population limit). [E1] Units just
   * finished count too: the game releases an item's population when it completes, but the unit enters the world
   * ticks later (World.spawnDeferred) – a check in between passed and the team went over its cap (105/100).
   */
  #freePopulation(reserve = true) {
    const eco = this.ai.world.economy;
    if (!eco?.populationCap) return Infinity;
    let spawning = 0;
    const world = this.ai.world;
    for (const s of this.spawning) {
      if (s.until > this.ai.now && !(s.eid != null && world.entityById(s.eid))) spawning += s.supply;
    }
    const keep = reserve === 'air' ? (this.airPop ?? 0) : reserve ? (this.airPop ?? 0) + (this.vehPop ?? 0) : 0;
    // [UPR1] queued items reserve their population only when they start: count the waiting ones as used, so the AI
    // never queues more than it can support (same totals as before UPR1)
    const queued = this.prod.queuedSupply?.(this.team) ?? 0;
    return eco.populationCap(this.team) - eco.populationUsed(this.team) - queued - spawning - keep;
  }

  /**
   * [E1] An aircraft has not fitted the population for air.releaseAfter s: queued items that hold population and
   * are no economy (combat vehicles, then crews no robot waits for) are cancelled, one per AI.air.releaseCooldown s,
   * so the place goes to the aircraft (the game refunds rules.production.cancelRefund). Nothing else frees
   * population without losses – the game has no disband command.
   */
  #releasePopulation(now) {
    const after = this.ai.diff.air?.releaseAfter;
    if (!this.airWaitsForPopulation || after === null || after === undefined || this.ai.bb.state === 'defend') return;
    if (now - (this.airPopSince ?? now) < after || now - (this.releasedAt ?? -Infinity) < AI.air.releaseCooldown) return;
    const items = this.prod.itemsOfTeam(this.team).filter((i) => (i.supply ?? 0) > 0);
    const own = this.ai.perception.own;
    const crewNeed = this.#mechsWaitingForCrew() + this.#items('mech').length
      - own.freeCrews.length - own.bayCrews.length;
    const crews = items.filter((i) => i.kind === 'crew');
    const pick = (list) => list.sort((a, b) => (a.elapsed ?? 0) - (b.elapsed ?? 0))[0] ?? null;
    const item = pick(items.filter((i) => i.kind === 'vehicle' && vehicleMatches('@combatVehicle', i.unitId)
      && !vehicleMatches('@aircraft', i.unitId)))
      ?? (crews.length > Math.max(0, crewNeed) ? pick(crews) : null);
    if (!item) return;
    this.releasedAt = now;
    this.released = (this.released ?? 0) + 1;
    this.ai.issue({ type: 'cancelProduction', itemId: item.id }, { priority: PRIORITY.high, key: `cancel:${item.id}` });
    this.ai.note(`cancel ${item.kind} ${item.unitId ?? ''} – population for an aircraft`);
  }

  /**
   * Vehicle id for a role: cheapest truck / builder, the best value combat vehicle the factory can make.
   * [A10-tech] armies.json vehicles: value = √(hp × dps × (1 + rangeBonus × range)) / cost^costExponent (raids:
   * raidCostExponent, surplus: surplusCostExponent) – with exponent 1 (before) the cheapest T1 tank always won, so no
   * T2 / T3 vehicle was ever made; armies.json terrain: × map speed factor of its chassis class ^ weight (hover on mud).
   */
  #vehicleFor(value, factory, raid = false) {
    const ai = this.ai;
    const usable = resolveVehicles(value, ai.race, ai.teamUnlocks).filter((id) => {
      const r = this.prod.check({ type: 'queueUnit', team: this.team, producer: factory.eid, kind: 'vehicle', unitId: id }).reason;
      return r !== REASON.locked && r !== REASON.producer && r !== REASON.requires;
    });
    const vcfg = a10Active(ai, ai.armies.vehicles) ? ai.armies.vehicles : null;
    const exp = !vcfg ? 1 : raid ? (vcfg.raidCostExponent ?? 1)
      : this.surplus ? (vcfg.surplusCostExponent ?? vcfg.costExponent ?? 1) : (vcfg.costExponent ?? 1);
    const scored = usable.map((id) => {
      const s = unitStats('vehicles', id, ai.race, this.team);
      const cost = (s.cost?.ore ?? 0) + (s.cost?.energy ?? 0);
      const weapons = groundWeapons(s);
      const dps = weapons.reduce((sum, w) => sum + weaponDps(w), 0);
      const combat = value === '@combatVehicle' || value === '@aircraft';
      let score = -cost;
      if (combat && !vcfg) score = Math.sqrt(s.hp * dps) / Math.max(1, cost);
      else if (combat) {
        const range = weapons.reduce((m, w) => Math.max(m, w.range ?? 0), 0);
        score = Math.sqrt(s.hp * dps * (1 + (vcfg.rangeBonus ?? 0) * range)) / Math.max(1, cost) ** exp
          * this.#terrainFactor(terrainClassOf(s));
      }
      return { id, score };
    });
    scored.sort((a, b) => b.score - a.score);
    return scored[0]?.id ?? null;
  }

  // ---------- crews ----------

  #crews() {
    const ai = this.ai;
    const own = ai.perception.own;
    const needed = this.#mechsWaitingForCrew() + this.#items('mech').length
      + Math.min(1, this.plans.length) + (ai.diff.crewReserve ?? 0);
    // v3: crews waiting in a bay queue are inside (not free) but will crew the next robots there
    const have = own.freeCrews.length + own.bayCrews.length + this.#items('crew').length + this.#inflightCount('crew');
    if (have >= needed) return;
    const producer = this.#producers(PRODUCES.crew)[0];
    if (!producer) return;
    // [E1] crews leave the aircraft reserve free (not while defending: robots at home need their crews first)
    this.#try({ type: 'queueUnit', producer: producer.eid, kind: 'crew' }, PRIORITY.high, 'crew',
      { popReserve: ai.bb.state !== 'defend' });
  }

  /**
   * [E1] Robots that may be assembled now and still get a crew: spare crews (free, in bay queues, queued, in flight,
   * minus the robots already waiting for one) + crews that fit the population above the aircraft reserve.
   * Robots take no population themselves, so assembling more than that only adds empty robots.
   */
  #crewSlots() {
    if (this.ai.bb.state === 'defend') return Infinity;
    const own = this.ai.perception.own;
    const spare = own.freeCrews.length + own.bayCrews.length + this.#items('crew').length + this.#inflightCount('crew')
      - this.#mechsWaitingForCrew() - this.#items('mech').length;
    const supply = this.#crewSupply();
    const fit = supply > 0 ? Math.floor(Math.max(0, this.#freePopulation()) / supply) : Infinity;
    return Math.max(0, spare) + fit;
  }

  // ---------- robots ----------

  #mechs(now) {
    const bays = this.prod.producersOf(this.team, PRODUCES.mech);
    // [A1-5 r2] no bay yet but a finished part factory: the parts of the first robot are made meanwhile (one plan) –
    // before, parts started only once the bay was placed and the first robot came long after the bay
    const early = !bays.length && this.prod.producersOf(this.team, PRODUCES.part).some((s) => s.complete);
    if (!bays.length && !early) { this.mechWhy = 'no bay'; return; }
    if (this.#mechShareReached()) { this.mechWhy = 'robot share'; return; } // [AID1] Vehicles: robots ~mechShare of the army
    this.#dropStalePlans(now);
    const extra = this.surplus ? (this.ai.armies.surplus?.extraPlans ?? 0) : 0; // [A10-tech] surplus: more plans in work
    while (this.plans.length < bays.length + 1 + extra) {
      const plan = this.#planFromStock() ?? (this.#antiAirWanted() ? this.#makeAntiAirPlan() : null) ?? this.#makePlan(now);
      if (!plan) break;
      plan.since = now;
      this.plans.push(plan);
    }
    // [A1-5] status().mechWhy: what keeps the next robot back (assembly / parts)
    this.assembleWhy = early ? 'no bay' : this.plans.length ? 'bays busy' : 'no plan';
    this.partsWhy = '';
    this.#assemble(bays);
    this.#parts();
    this.mechWhy = this.partsWhy ? `${this.assembleWhy} / parts ${this.partsWhy}` : this.assembleWhy;
  }

  /**
   * [AID1] armies.mechShare (Vehicles doctrine): no new robot plans / assemblies while robots (own + assembling) ≥
   * mechShare × (robots + combat vehicles incl. aircraft) + mechShareSlack. The slack (default 1) lets the next robot
   * come once the vehicles grew past their share – combatVehicleShare wants vehicles per robot, so neither waits for
   * the other. Not while defending (robots at home first). Without mechShare: never (today's AI).
   */
  #mechShareReached() {
    const share = this.ai.armies.mechShare;
    if (share === undefined || share === null || this.ai.bb.state === 'defend') return false;
    const own = this.ai.perception.own;
    const robots = own.mechs.length + this.#items('mech').length;
    return robots >= share * (robots + own.combatVehicles.length) + (this.ai.armies.mechShareSlack ?? AID1.defaults.mechShareSlack);
  }

  /** [A1-5] Was a part with an energy cost held back (resources / budget) within AI.mechEnergy.energyTightSeconds? */
  #energyTight(now) { return now - (this.energyHeldAt ?? -Infinity) < AI.mechEnergy.energyTightSeconds; }

  /**
   * [A1-5] Energy cost of a plan's parts (stock keys; both arms count). [A10-tech r2] missingOnly: only parts not in
   * `stock` yet (a plan whose energy parts are made does not wait for energy any more)
   */
  #planEnergy(plan, stock = null) {
    let energy = 0;
    for (const slot of MECH_SLOTS) {
      const key = plan.loadout[slot]; // [OL1-W2] part key = stock key
      if (!key) continue;
      if (stock) {
        const n = stock.get(key) ?? 0;
        if (n > 0) { stock.set(key, n - 1); continue; } // counted as made (the copy is used up per plan)
      }
      energy += this.#stat(key, slot)?.cost?.energy ?? 0;
    }
    return energy;
  }

  /** [A10-tech r2] Is energy (not ore) what a part of `cost` lacks above the reserves it must leave? */
  #energyMissing(cost, what) {
    const eco = this.ai.world.economy;
    if (!eco || eco.infiniteResources) return false;
    const keep = (this.ai.bb.reserved?.energy ?? 0) + (this.#partKeep(what)?.energy ?? 0);
    return eco.amount(this.team, 'energy') - keep < (cost.energy ?? 0);
  }

  /**
   * [A10-tech r2] Parts wait for energy: bb.powerRequest asks Economy for armies.json energy.requestUse energy/s more
   * (the larger of this and a running Construction request, for difficulty.power.requestSeconds). Part production is no
   * building consumer, so the power plan never counted it – robots waited for energy that no plant was planned for.
   */
  #requestPower(now, cfg) {
    const use = cfg.requestUse ?? 0;
    if (!(use > 0)) return;
    const bb = this.ai.bb;
    bb.powerRequest ??= { use: 0, until: -Infinity };
    if (bb.powerRequest.until <= now) bb.powerRequest.use = 0;
    bb.powerRequest.use = Math.max(bb.powerRequest.use, use);
    bb.powerRequest.until = Math.max(bb.powerRequest.until, now + (this.ai.diff.power?.requestSeconds ?? cfg.requestSeconds ?? 0));
  }

  /**
   * [A1-5] Plans that need energy and waited longer than AI.mechEnergy.planStaleSeconds while energy is tight are
   * dropped (parts already made stay in stock – #planFromStock uses them); the next plan is picked ore-only.
   */
  #dropStalePlans(now) {
    if (!this.plans.length || !this.#energyTight(now)) return;
    const before = this.plans.length;
    // [A10-tech r2] armies.json energy: a later drop (dropAfter s) and only the energy of parts still to make counts
    const ecfg = this.ai.armies.energy;
    const a10 = a10Active(this.ai, ecfg);
    const stale = a10 ? (ecfg.dropAfter ?? AI.mechEnergy.planStaleSeconds) : AI.mechEnergy.planStaleSeconds;
    const stock = a10 ? this.#stockCopy() : null;
    this.plans = this.plans.filter((plan) => plan.role === 'stock' || now - (plan.since ?? now) < stale
      || this.#planEnergy(plan, stock) <= 0);
    if (this.plans.length < before) {
      this.droppedPlans = (this.droppedPlans ?? 0) + before - this.plans.length;
      this.ai.note('robot plan dropped – energy tight');
    }
  }

  /** Stock counts as a Map part key -> count (copy) */
  #stockCopy() {
    const stock = this.prod.stock;
    const m = new Map();
    for (const p of stock?.keys(this.team) ?? []) m.set(p, stock.count(this.team, p));
    return m;
  }

  /** Part keys a plan needs (both arms of one type = the same key twice) */
  static #pathsOf(plan) { return MECH_SLOTS.map((s) => plan.loadout[s]).filter(Boolean); }

  #assemble(bays) {
    const stock = this.#stockCopy();
    const serviceBays = this.ai.bb.serviceBays ?? new Set(); // Maintenance sends a robot there (v2)
    // v5: difficulty.production.mechInterval = s at least between two robots (easy: a slower army, not a stuck one)
    const gap = this.ai.diff.production?.mechInterval ?? 0;
    if (gap > 0 && this.ai.now - (this.lastAssembleAt ?? -Infinity) < gap) { this.assembleWhy = 'interval'; return; }
    let crews = this.#crewSlots(); // [E1] no robot without a crew for it (replaces the v20 hold on aircraft)
    for (const bay of bays) {
      if (this.prod.itemsOf(bay.eid).length || bay.service || bay.assemblyDraft || serviceBays.has(bay.eid)) {
        if (bay.service || serviceBays.has(bay.eid)) this.assembleWhy = 'bay in service';
        continue;
      }
      if (this.#inflightCount(`mech:${bay.eid}`)) continue;
      const index = this.plans.findIndex((plan) => {
        const need = ProductionManager.#pathsOf(plan);
        return need.every((p) => (stock.get(p) ?? 0) >= need.filter((o) => o === p).length);
      });
      if (index < 0) { this.assembleWhy = 'waits for parts'; return; }
      if (crews < 1) { this.crewHeld = (this.crewHeld ?? 0) + 1; this.assembleWhy = 'no crew slot'; return; }
      const plan = this.plans[index];
      this.assembleWhy = 'assembling';
      if (!this.#try({ type: 'queueMech', producer: bay.eid, loadout: { ...plan.loadout } }, PRIORITY.high, `mech:${bay.eid}`)) {
        this.assembleWhy = `assembly ${this.lastFail}`;
      } else {
        for (const p of ProductionManager.#pathsOf(plan)) stock.set(p, (stock.get(p) ?? 0) - 1);
        this.plans.splice(index, 1);
        crews--;
        this.ai.note(`assemble ${plan.role} robot`);
        this.#spawnStance(bay, plan);
        this.lastAssembleAt = this.ai.now;
        if (gap > 0) return; // v5: one robot per interval
      }
    }
  }

  /**
   * v3: the bay's spawn stance (setSpawnStance, R4) = the behaviour armies.json wants for the robot's role, so the
   * robot starts with it and Military needs no 'behaviour' command (it only sends one when the robot differs).
   * The stance is copied when the robot is finished, so sending it right after queueMech is in time.
   */
  #spawnStance(bay, plan) {
    if (this.ai.diff.bays?.stance === false) return;
    const mode = this.ai.armies.behaviour?.[plan.role] ?? null; // 'stock' robots: role unknown → Military sets it
    if (!mode || bay.spawnBehaviour === mode) return;
    this.ai.issue({ type: 'setSpawnStance', structure: bay.eid, mode }, { priority: PRIORITY.high, key: `stance:${bay.eid}` });
  }

  #parts() {
    const ai = this.ai;
    const need = new Map(); // stock key -> { count, slot } (slot = part slot of the factory: arms are 'arm')
    for (const plan of this.plans) {
      for (const slot of MECH_SLOTS) {
        const path = plan.loadout[slot]; // [OL1-W2] part key
        if (!path) continue;
        const e = need.get(path) ?? { count: 0, slot: ARM_SLOTS.includes(slot) ? ARMS.slot : slot };
        e.count++;
        need.set(path, e);
      }
    }
    const queued = this.#items('part');
    const stock = this.prod.stock;
    for (const [path, { count, slot }] of need) {
      const have = (stock?.count(this.team, path) ?? 0) + queued.filter((i) => i.key === path).length + this.#inflightCount(path);
      if (have >= count) continue;
      // [A10-tech] surplus: every part factory (difficulty.partFactoriesUsed limits it otherwise)
      // [FP1] the limit × the race's part build time factor (AiData.productionLines: more lines for slower production)
      const all = this.surplus && ai.armies.surplus?.allPartFactories;
      this.partLines ??= productionLines(ai.diff.partFactoriesUsed ?? Infinity, '@parts', ai.race);
      const factory = this.#producers(PRODUCES.part, all ? Infinity : this.partLines)[0];
      if (!factory) { this.partsWhy = 'factories full'; return; }
      if (!this.#try({ type: 'queuePart', producer: factory.eid, slot, key: path }, PRIORITY.normal, path)) {
        this.partsWhy = this.lastFail;
        // [A10-tech r2] energy tight only when energy itself is missing (before: also missing ore and the research
        // budget – plans were dropped 40–97× a game and loadouts fell back to ore-only Basic parts); then Economy
        // gets a power request (bb.powerRequest) so plants come
        const ecfg = ai.armies.energy;
        if ((this.lastCost?.energy ?? 0) > 0) {
          if (!a10Active(ai, ecfg)) {
            if (this.lastFail === REASON.resources || this.lastFail === 'budget') this.energyHeldAt = ai.now;
          } else if (this.lastFail === REASON.resources && this.#energyMissing(this.lastCost, path)) {
            this.energyHeldAt = ai.now;
            this.energyHolds = (this.energyHolds ?? 0) + 1;
            this.#requestPower(ai.now, ecfg);
          }
        }
        // [A1-5] the next part may still fit: before, one part that could not be paid (energy) stopped the parts of
        // every other plan – Earth hard kept 3000 ore and never got a robot
        continue;
      }
    }
  }

  // ---------- loadouts ----------

  #stat(path, slot) {
    const key = `${slot}|${path}`;
    if (!this.statCache.has(key)) this.statCache.set(key, partStats(path, slot, this.ai.race, this.team));
    return this.statCache.get(key);
  }

  /** Parts in stock that no plan needs: an extra robot from them (legs + torso, arms if any) */
  #planFromStock() {
    const spare = this.#stockCopy();
    for (const plan of this.plans) for (const p of ProductionManager.#pathsOf(plan)) spare.set(p, (spare.get(p) ?? 0) - 1);
    // Best spare part of a slot (arms: from the shared stock, each pick uses one piece); returns the stock key
    const pick = (slot, score) => {
      const best = (this.prod.catalog?.[catalogSlot(slot)] ?? [])
        .filter((e) => (spare.get(e.key) ?? 0) > 0)
        .map((e) => ({ key: e.key, s: score(this.#stat(e.key, catalogSlot(slot))) }))
        .sort((a, b) => b.s - a.s)[0]?.key ?? null;
      if (best) spare.set(best, spare.get(best) - 1);
      return best;
    };
    const legs = pick('legs', (st) => st.hp);
    const torso = pick('torso', (st) => st.hp);
    if (!legs || !torso) return null;
    const armScore = (st) => groundWeapons(st).reduce((s, w) => s + weaponDps(w), 0);
    const first = pick(ARMS.slot, armScore);
    const second = pick(ARMS.slot, armScore);
    if (!first && !second) return null; // an unarmed robot is not worth a crew
    // [OL1-W3] the best arm on the robot's right hand (slots = robot sides; the same physical hand as before)
    return { role: 'stock', loadout: { legs, torso, leftArm: second, rightArm: first } }; // [OL1-W2] arm keys have no side
  }

  /**
   * Reaction to the seen enemy army (armies.json counters, difficulty.counter 0..1):
   *   roles(weights) – phase role weights × boost^counter of every rule whose enemy role share is above its limit
   *   armor(weapon)  – factor 0..1 of a weapon's damage left after the seen enemy armour, ^(armorWeight × counter)
   */
  #counter() {
    const ai = this.ai;
    const k = ai.diff.counter ?? 0;
    const cfg = ai.armies.counters;
    const seen = ai.perception.enemyComposition();
    const none = { roles: (w) => w, armor: () => 1, active: false };
    if (!(k > 0) || !cfg || !seen || seen.count < (cfg.minSeen ?? 1)) return none;
    const roles = (weights) => {
      const out = { ...weights };
      for (const rule of cfg.rules ?? []) {
        if ((seen.shares[rule.enemyRole] ?? 0) <= (rule.above ?? 0)) continue;
        for (const [role, boost] of Object.entries(rule.boost ?? {})) {
          if (out[role] === undefined) continue; // the phase does not want that role at all
          out[role] *= boost ** k;
        }
      }
      return out;
    };
    const exp = (cfg.armorWeight ?? 1) * k;
    const armor = (w) => {
      const raw = Object.values(w.damage ?? {}).reduce((s, v) => s + (v ?? 0), 0);
      if (raw <= 0 || exp <= 0) return 1;
      return (applyArmor(w.damage, seen.armor).total / raw) ** exp;
    };
    if (!this.counterNoted || ai.now - this.counterNoted > AI.compositionSeconds) {
      this.counterNoted = ai.now;
      const shares = Object.entries(seen.shares).map(([r, s]) => `${r} ${Math.round(s * 100)}%`).join(', ');
      ai.note(`counters on: enemy ${shares}`);
    }
    this.lastCounter = seen;
    return { roles, armor, active: true };
  }

  // ---------- anti-air robots (R3) ----------

  /** Does a loadout carry a weapon that hits aircraft? */
  #loadoutHitsAir(loadout) {
    return MECH_SLOTS.some((slot) => loadout?.[slot] && airDps(this.#stat(loadout[slot], slot)) > 0);
  }

  /**
   * More robots with an anti-air weapon wanted? difficulty.air.antiAir: mechsPerAircraft × enemy aircraft seen
   * (Perception.enemyAir), at most maxMechs; counted: own robots (also uncrewed), robots in assembly, plans.
   * Not while the energy is short.
   */
  #antiAirWanted() {
    const ai = this.ai;
    const cfg = ai.diff.air?.antiAir;
    const enemy = ai.perception.enemyAir();
    if (!cfg || !(cfg.mechsPerAircraft > 0) || enemy <= 0 || this.energyShort()) return false;
    const want = Math.min(cfg.maxMechs ?? Infinity, Math.ceil(enemy * cfg.mechsPerAircraft));
    let have = 0;
    for (const m of ai.perception.own.mechs) if (weaponDefsOf(m).some(hitsAir)) have++;
    for (const i of this.#items('mech')) if (this.#loadoutHitsAir(i.loadout)) have++;
    for (const plan of this.plans) if (this.#loadoutHitsAir(plan.loadout)) have++;
    return have < want;
  }

  /** Loadout with the best anti-air damage the team may make now (arms / torso with "air" targets), or null */
  #makeAntiAirPlan() {
    const w = this.ai.armies.score;
    const cost = (st) => Math.max(1, (st.cost?.ore ?? 0) + w.energyWeight * (st.cost?.energy ?? 0));
    const opts = Object.fromEntries(PART_SLOTS.map((slot) => [slot, this.prod.partOptions(this.team, slot)]));
    let arm = null;
    for (const a of opts[ARMS.slot]) {
      const st = this.#stat(a.key, ARMS.canonicalSlot);
      const value = (2 * airDps(st) + dpsOf(st)) / cost(st);
      if (airDps(st) > 0 && (!arm || value > arm.value)) arm = { key: a.key, value, air: airDps(st) };
    }
    let torso = null;
    for (const t of opts.torso) {
      const st = this.#stat(t.key, 'torso');
      const value = (st.hp + 10 * (2 * airDps(st) + dpsOf(st))) / cost(st);
      if (!torso || value > torso.value) torso = { key: t.key, value, air: airDps(st), ground: dpsOf(st) };
    }
    let legs = null;
    for (const l of opts.legs) {
      const st = this.#stat(l.key, 'legs');
      const value = st.hp / cost(st);
      if (!legs || value > legs.value) legs = { key: l.key, value };
    }
    if (!torso || !legs || ((arm?.air ?? 0) + torso.air) <= 0) return null;
    // no anti-air arm: the best ground arm keeps the robot useful against ground units (an armless one is no robot)
    if (!arm) {
      for (const a of opts[ARMS.slot]) {
        const st = this.#stat(a.key, ARMS.canonicalSlot);
        const value = dpsOf(st) / cost(st);
        if (value > 0 && (!arm || value > arm.value)) arm = { key: a.key, value, air: 0 };
      }
    }
    this.ai.note('anti-air robot planned');
    return { role: ANTI_AIR_ROLE, loadout: {
      legs: legs.key, torso: torso.key,
      leftArm: arm?.key ?? null, rightArm: arm?.key ?? null, // [OL1-W2] arm keys have no side
    } };
  }

  /** Scores loadouts the team may make now and picks one for a role of the current phase */
  #makePlan(now) {
    const ai = this.ai;
    const armies = ai.armies;
    const phase = armies.phases.find((p) => p.until === null || p.until === undefined || now < p.until) ?? armies.phases.at(-1);
    const w = this.#scoreCfg();
    const scale = this.#abilityScale(w); // [A10-tech] deflect / hover bonus fades as the army gets its share
    // [A10-tech] surplus: dearer loadouts allowed
    const costK = this.surplus ? (armies.surplus?.mechCostFactor ?? 1) : 1;
    // [AID1] armies.costFactor (Defender: fewer, better robots) – dearer loadouts allowed in every phase
    const docK = armies.costFactor ?? 1;
    // [FP1] the phase limits are for unmodified prices: × the race's part cost factor, so every faction may pick
    // the same loadouts in a phase (a dearer faction is not pushed down to cheaper parts)
    const raceK = raceFactor(ai.race, 'cost', PRODUCTION_CATEGORY.part);
    const maxOre = phase.maxMechOre * costK * docK * raceK;
    const maxEnergy = phase.maxMechEnergy * costK * docK * raceK;
    const costExp = this.#costExponent(w);
    const counter = this.#counter();
    let role = weightedPick(counter.roles(phase.roles), ai.rng) ?? armies.fallbackRole;
    const opts = Object.fromEntries(PART_SLOTS.map((slot) => [slot, this.prod.partOptions(this.team, slot)]));
    // Universal arms: one type goes on both sides ([OL1-W2] the same part key on both slots)
    const arms = [];
    let shield = null; // [A16] best arm without weapons whose abilities armies.json values (photon deflector): goes on one side
    for (const arm of opts[ARMS.slot]) {
      const st = this.#stat(arm.key, ARMS.canonicalSlot);
      const weapons = groundWeapons(st);
      if (!weapons.length) {
        const boost = abilityBoost(w, [st], NO_CLASSES, scale);
        const cost = (st.cost?.ore ?? 0) + w.energyWeight * (st.cost?.energy ?? 0);
        if (boost > 1 && (!shield || (boost - 1) / Math.max(1, cost) > shield.rate)) {
          shield = { left: arm.key, part: this.#stat(arm.key, 'leftArm'), rate: (boost - 1) / Math.max(1, cost) }; // [OL1-W3] robot's left
        }
        continue;
      }
      const rs = this.#stat(arm.key, 'rightArm');
      arms.push({
        left: arm.key, right: arm.key, classes: weapons.map((x) => x.class),
        // v2: damage after the seen enemy armour counts (counter.armor = 1 without counters)
        dps: weapons.reduce((s, x) => s + weaponDps(x) * counter.armor(x), 0) * 2, range: Math.max(...weapons.map((x) => x.range ?? 0)),
        parts: [st, rs],
      });
    }
    const fits = (a, r) => a.classes.some((c) => (armies.roleClasses[r] ?? []).includes(c));
    // [A1-5] energy tight: only arms without an energy cost (when the team has any); the role becomes one they fit
    let pickable = arms;
    if (this.#energyTight(now)) {
      const oreArms = arms.filter((a) => a.parts.every((p) => (p.cost?.energy ?? 0) <= 0));
      if (oreArms.length) {
        pickable = oreArms;
        if (!oreArms.some((a) => fits(a, role))) role = Object.keys(phase.roles).find((r) => oreArms.some((a) => fits(a, r))) ?? role;
      }
    }
    let fitting = pickable.filter((a) => fits(a, role));
    if (!fitting.length) { role = armies.fallbackRole; fitting = pickable.filter((a) => fits(a, role)); }
    if (!fitting.length) fitting = pickable;
    const partCost = (st) => (st.cost?.ore ?? 0) + w.energyWeight * (st.cost?.energy ?? 0);
    fitting = fitting.sort((a, b) => b.dps / Math.max(1, partCost(a.parts[0]) * 2) - a.dps / Math.max(1, partCost(b.parts[0]) * 2)).slice(0, TOP_ARMS);
    // [A16] tank variant of every fitting arm: the weapon on the robot's right arm, the shield arm on its left ([OL1-W3]
    // slots = robot sides, the same physical hands as before) (half the dps);
    // not while energy is tight and the shield costs energy
    if (shield && !(this.#energyTight(now) && (shield.part.cost?.energy ?? 0) > 0)) {
      fitting = fitting.concat(fitting.map((a) => ({ ...a, left: shield.left, parts: [shield.part, a.parts[1]], dps: a.dps / 2 })));
    }
    // [A16] torsos: abilities armies.json values (deflect…) raise the hp share of the pre-selection
    const torsoKey = (st) => ((st.hp + 10 * dpsOf(st)) * abilityBoost(w, [st], NO_CLASSES, scale)) / Math.max(1, partCost(st));
    const torsos = opts.torso.map((e) => ({ key: e.key, st: this.#stat(e.key, 'torso') }))
      .sort((a, b) => torsoKey(b.st) - torsoKey(a.st))
      .slice(0, TOP_TORSOS);
    // [A10-tech] map terrain (armies.json terrain): hover legs drive mud / dust at full speed, walking legs do not
    const legs = opts.legs.map((e) => {
      const st = this.#stat(e.key, 'legs');
      return { key: e.key, st, terrain: this.#terrainFactor(st.mobility?.movementType === 'hover' ? 'hover' : 'legs') };
    });
    const combos = [];
    const armless = fitting.length ? fitting : [null];
    for (const a of armless) {
      for (const t of torsos) {
        for (const l of legs) {
          const parts = [l.st, t.st, ...(a ? a.parts : [])];
          const ore = parts.reduce((s, p) => s + (p.cost?.ore ?? 0), 0);
          const energy = parts.reduce((s, p) => s + (p.cost?.energy ?? 0), 0);
          const hp = parts.reduce((s, p) => s + (p.hp ?? 0), 0);
          const armor = parts.reduce((s, p) => s + (p.armor?.physical ?? 0) * (p.hp ?? 0), 0) / Math.max(1, hp);
          const dps = (a?.dps ?? 0) + dpsOf(t.st) + dpsOf(l.st);
          if (dps <= 0) continue;
          const range = Math.max(a?.range ?? 0, ...groundWeapons(t.st).map((x) => x.range ?? 0));
          const carried = (t.st.mass ?? 0) + (a ? a.parts.reduce((s, p) => s + (p.mass ?? 0), 0) : 0);
          let value = Math.sqrt(hp * (1 + w.armor * armor / 100) * dps * (1 + w.rangeBonus * range))
            / Math.max(1, ore + w.energyWeight * energy) ** costExp;
          if (carried > (l.st.loadCapacity ?? Infinity)) value *= w.overloadPenalty;
          value *= abilityBoost(w, parts, a?.classes ?? NO_CLASSES, scale); // [A16] deflect / charge / hover legs (armies.json score)
          value *= l.terrain; // [A10-tech]
          combos.push({ value, ore, energy, loadout: { legs: l.key, torso: t.key, leftArm: a?.left ?? null, rightArm: a?.right ?? null } });
        }
      }
    }
    if (!combos.length) return null;
    let pool = combos.filter((c) => c.ore <= maxOre && c.energy <= maxEnergy);
    if (!pool.length) pool = [combos.sort((a, b) => a.ore + a.energy - b.ore - b.energy)[0]];
    // [A1-5] energy tight: an ore-only loadout (torso / legs too) when there is one
    if (this.#energyTight(now)) {
      const oreOnly = combos.filter((c) => c.energy <= 0 && c.ore <= maxOre);
      if (oreOnly.length) pool = oreOnly;
    }
    pool.sort((a, b) => b.value - a.value);
    // Quality 1 = always the best; lower = a random one of the best (1 - quality) share
    const top = Math.max(1, Math.round(pool.length * (1 - (ai.diff.loadoutQuality ?? 1))));
    const chosen = pool[ai.rng.int(top)];
    return { role, loadout: chosen.loadout };
  }
}

function dpsOf(st) { return groundWeapons(st).reduce((s, w) => s + weaponDps(w), 0); }

const NO_CLASSES = Object.freeze([]);

/**
 * [A16] Score multiplier of the parts' abilities and movement type (armies.json score.abilities / score.movementTypes):
 * 1 + Σ value × ability chance (1 without a chance) over every ability listed there – an entry with `needsClass` counts
 * only when an arm weapon of that class is mounted (a charge needs a melee weapon) – + the value of the legs'
 * mobility.movementType. 1 without the tables (old data: scores unchanged).
 */
function abilityBoost(w, parts, classes, scale = null) {
  const table = w.abilities;
  const moves = w.movementTypes;
  if (!table && !moves) return 1;
  let k = 1;
  for (const p of parts) {
    if (table) {
      for (const a of p.abilities ?? []) {
        const e = table[a.type];
        if (!e || (e.needsClass && !classes.includes(e.needsClass))) continue;
        k += e.value * abilityMagnitude(a, e.stat) * (scale?.[a.type] ?? 1); // [A10-tech] score.abilityShare
      }
    }
    if (moves && p.kind === 'legs') {
      const mt = p.mobility?.movementType;
      k += (moves[mt] ?? 0) * (scale?.[mt] ?? 1);
    }
  }
  return k;
}

/**
 * [AB1-W1] Size of an ability for its armies.json score entry: `stat` names the ability field (capacity of a shield,
 * hpPerSecond of a regen, value of an evasion); 'reduction' = 1 − mean of a guard's damageTaken (physical, energy);
 * no `stat` = the ability's chance, 1 when it has none (A16 rule: deflect chance, charge 1).
 */
function abilityMagnitude(a, stat) {
  if (!stat) return a.chance ?? 1;
  if (stat === 'reduction') return 1 - ((a.damageTaken?.physical ?? 1) + (a.damageTaken?.energy ?? 1)) / 2;
  const v = a[stat];
  return typeof v === 'number' ? v : 0;
}
