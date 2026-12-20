// Steel Men AI – construction: the opening build order, reactive builds (power, supply), builders for unfinished
// buildings and the base defence plan (towers, walls with turrets, a killbox on the hard difficulty).
// Spots are searched in rings around the HQ with the same placement test as the UI (Construction.canPlace), with a
// free gap around every building; the cone in front of the HQ stays free for the army and the defences.
// Buildings are ordered with placeStructure / placeWall / placeTurret commands; their result comes back through a
// ticket (buildCommands.newTicket), a refused spot is avoided for a while.
import { AI, AI_RESUME, WALL, CMD_WALL, AI_BASE, PATHFINDING, PLACEMENT, AID1 } from '../../config.js';
import { passageWidth } from '../../game/Pathfinding.js';
import { getStats, unitStats } from '../../data/Stats.js';
import { cachedFootprint, modelFootprint } from '../../units/Structure.js';
import { canPlace, placementBox, terrainFit } from '../../game/Construction.js';
import { boxInArea } from '../../game/PreBuild.js';
import { newTicket, quantizeYaw, checkRules } from '../../game/commands/buildCommands.js';
import { planWallLine, wallCommandOf, checkWallCommand } from '../../game/Walls.js';
import { PRIORITY, dist, posOf, rotate, add, isIdle, nearest, quarterYaw, yawOf, sumCost, affordsAbove, boxHitsShape, alive } from '../util.js';
import { resolveStructure, structureMatches, buildableStructures, STRUCTURE_ROLES } from '../AiData.js';
import { plannedPower, powerGap } from '../power.js';
import { TECH_BACK_ROLES, techOf } from './Tech.js';

let segmentIds = null;
/**
 * [pathfinding-v2] Collision radius of the widest builder vehicle of a race in stats.json (vehicles with a 'construct'
 * ability; simBody.radius with the race's byRace override – own race, else its modelRace, as Stats.resolveUnit picks
 * it), 0 when none. Read from the data, so it follows balance changes; cached per stats object and race.
 */
const builderRadiusCache = { stats: null, byRace: {} }; // (reset when stats.json is reloaded)
function builderVehicleRadius(race) {
  const stats = getStats();
  if (builderRadiusCache.stats !== stats) { builderRadiusCache.stats = stats; builderRadiusCache.byRace = {}; }
  const cached = builderRadiusCache.byRace[race];
  if (cached !== undefined) return cached;
  const modelRace = stats?.races?.[race]?.modelRace;
  let radius = 0;
  const vehicles = stats?.vehicles ?? {};
  for (const id of Object.keys(vehicles)) {
    const v = vehicles[id];
    if (!v?.abilities?.some((a) => a.type === 'construct')) continue;
    const body = v.simBody;
    if (!body) continue;
    const variant = body.byRace?.[race] ?? body.byRace?.[modelRace];
    radius = Math.max(radius, variant?.radius ?? body.radius ?? 0);
  }
  builderRadiusCache.byRace[race] = radius;
  return radius;
}

/** Wall posts, wall segments and turrets on posts (built as chains; they take no parallel build slot) */

function isWallPiece(s) {
  segmentIds ??= new Set(Object.values(getStats().structures ?? {}).map((x) => x.wallSegment).filter(Boolean));
  const p = s?.stats?.placement;
  return p === 'wall' || p === 'post' || segmentIds.has(s?.unitId);
}
const BACK_ROLES = ['power', 'supply', 'storage', 'deepMining', ...TECH_BACK_ROLES]; // [H5] deep extractors behind the HQ too; [A9-F4b] superweapon
/** [A1-5 r2] #start result: the building waits for a requirement that is being built (think tries the next task) */
const REQUIREMENT_BUILDING = 'requirementBuilding';

export class ConstructionManager {
  constructor(ai) {
    this.ai = ai;
    this.step = 0;             // index of the next build order step
    this.stepAt = 0;           // the next step may start at this sim time (difficulty.buildStepDelay)
    this.pending = [];         // placements waiting for their result: { unitId, x, z, time, kind }
    this.failed = [];          // refused spots: { x, z, until }
    this.skips = new Map();    // structure id -> number of times no spot was found
    this.noBuilderSince = new Map(); // unfinished structure eid -> sim time since nobody works on it
    this.busyBuilders = new Map();   // builder eid -> sim time until it counts as busy (order not applied yet)
    this.defense = { index: 0, jobs: [], done: false };
    this.noSpot = new Map();   // structure id -> { count, retryAt, gaveUp } (no free spot found)
    this.builderWantedAt = -Infinity; // last sim time a task waited for a builder (Maintenance leaves trucks alone)
    this.searchStats = { searches: 0, tests: 0, fallbacks: 0 }; // spot searches / canPlace tests / [A10-base] spots found by the fallback search
    this.deferred = [];        // [A10-base] build order steps with no room yet: { value, count } (wanted until owned)
  }

  /** Did construction need a builder recently? (other managers borrow HoverTrucks only when it did not) */
  needsBuilder(now) { return now - this.builderWantedAt < AI.maintenance.builderFreeSeconds; }

  /** A building id we found no room for: wait before trying again (reactive builds stop wanting it after a while) */
  #spotBlocked(id, now) {
    const e = this.noSpot.get(id);
    return Boolean(e) && now < e.retryAt;
  }

  #spotFailed(id, now) {
    const cfg = AI.noSpot;
    const e = this.noSpot.get(id) ?? { count: 0, retryAt: 0, gaveUp: false };
    e.count++;
    if (e.count >= cfg.giveUpAfter) {
      e.retryAt = now + cfg.giveUpSeconds;
      if (!e.gaveUp) this.ai.note(`no room for ${id} – paused ${cfg.giveUpSeconds} s`);
      e.gaveUp = true;
      e.count = 0; // after the pause it starts again with the widest search
    } else {
      e.retryAt = now + Math.min(cfg.retryMax, cfg.retryBase * 2 ** (e.count - 1));
      if (e.count === 1 && !e.gaveUp) this.ai.note(`no spot for ${id} – searching farther`);
    }
    this.noSpot.set(id, e);
  }

  /**
   * Search limits of a building after earlier failures: farther out, the front cone allowed from the 2nd failure,
   * [A1-5] rings sampled densely (AI.placement.denseSpacing) from the 1st failure – 24 angles leave ~80 u gaps at
   * r 300, where only small flat pockets between the hills (terrainFit) are left once the base plateau is full
   */
  #searchOf(id) {
    const cfg = AI.noSpot;
    const e = this.noSpot.get(id);
    const fails = e ? (e.gaveUp ? cfg.giveUpAfter : e.count) : 0;
    return {
      maxRadius: Math.min(cfg.maxRadiusLimit, AI.placement.maxRadius + fails * cfg.radiusGrowth),
      keepFront: fails < 2,
      dense: fails > 0,
    };
  }

  get world() { return this.ai.world; }
  get own() { return this.ai.perception.own; }

  think(now) {
    this.#expire(now);
    this.#helpOrphans(now);
    this.#advanceBuildOrder(now);
    this.#reserve({}); // set again below while the next building waits for resources (+ placements not paid yet)
    const prevWait = this.waiting;
    this.waiting = null;
    const tasks = this.#nextTasks(now);
    const task = tasks[0] ?? null;
    if (task && prevWait) this.waiting = prevWait; // #start sets it again (keeps `since` while the reason stays)
    this.defenseStep = task?.value ?? null; // [AID1] defenseText: the build step a beforeOpening plan runs beside
    if (!task) { this.#defense(now); return; }
    // [v20] status(): other builds come first; [AID1] a beforeOpening plan sets its own reason below (it runs beside)
    if (!this.defense.done && !this.ai.defensePlan?.beforeOpening) this.defenseWhy = `after ${task.value}`;
    let short = this.#start(task, now);
    // [A1-5 r2] the first task waits for its requirement to finish (assembly bay → part factory being built): the
    // next task may start meanwhile – before, nothing else was built while the part factory went up
    for (let i = 1; short === REQUIREMENT_BUILDING && i < tasks.length; i++) short = this.#start(tasks[i], now);
    if (short === REQUIREMENT_BUILDING) short = undefined;
    // v4: the first build waits for energy only (ore is there) – a power plant first, or the wait never ends
    if (short?.length === 1 && short[0] === 'energy') {
      const power = tasks.find((t) => t !== task && structureMatches('@power', resolveStructure(t.value, this.ai.race, this.ai.teamUnlocks) ?? ''));
      if (power) this.#start(power, now, { keepReserve: true });
    }
    // [AID1] plan.beforeOpening (Defender plans): the defence plan also runs BESIDE the build order (before, only in its
    // gaps) – with spare money only: no reserve of its own, the build order keeps the money it waits for
    if (this.ai.defensePlan?.beforeOpening && !this.defense.done) this.#defense(now, true);
  }

  /** v4: is this building an economy build Economy marked (bb.econ.structures: vehicle factory / supply in a trap)? */
  #isEcon(id) {
    return (this.ai.bb.econ?.structures ?? []).some((v) => structureMatches(v, id));
  }

  /** v4: cost of placements sent but not paid yet (no result) – optionally only economy builds */
  #pendingCost(econOnly = false) {
    return sumCost(...this.pending.filter((p) => p.kind === 'structure' && !p.result && p.cost && (!econOnly || this.#isEcon(p.unitId)))
      .map((p) => p.cost));
  }

  // ---------- bookkeeping ----------

  #expire(now) {
    for (const p of this.pending) if (now - p.time >= AI.buildResultTimeout && !p.result) p.onResult?.({ error: 'timeout' });
    this.pending = this.pending.filter((p) => now - p.time < AI.buildResultTimeout);
    this.failed = this.failed.filter((f) => f.until > now);
    for (const [eid, until] of this.busyBuilders) if (until <= now) this.busyBuilders.delete(eid);
  }

  /** Own structures answering a role / id + placements still waiting for their result */
  ownedCount(value) {
    const n = this.own.structures.filter((s) => structureMatches(value, s.unitId)).length;
    return n + this.#unseenPending().filter((p) => structureMatches(value, p.unitId)).length;
  }

  /** Placements not in Perception's lists yet (waiting for their result, or placed since the last refresh) */
  #unseenPending() {
    return this.pending.filter((p) => p.kind === 'structure' && !(p.structure && this.own.structures.includes(p.structure)));
  }

  /** Buildings under construction that take a parallel slot (wall pieces do not) */
  get activeBuilds() {
    return this.own.building.filter((s) => !isWallPiece(s)).length + this.#unseenPending().length;
  }

  /**
   * Idle builders (not just ordered), nearest to a point first. For a race whose buildings go on alone
   * (continuesWithoutBuilder) a builder that already started its building counts as free: a new order replaces
   * the old one and the started building keeps growing.
   */
  idleBuilders(near) {
    const alone = Boolean(getStats().races?.[this.ai.race]?.construction?.continuesWithoutBuilder);
    const started = (b) => alone && b.order?.type === 'build' && (b.order.structure?.progress ?? 0) > 0 && !(b.orderQueue?.length);
    const evac = this.ai.bb.evacuating; // [A9-F4b] running from a superweapon strike
    const list = this.own.builders.filter((b) => (isIdle(b) || started(b)) && !this.busyBuilders.has(b.eid) && !evac?.has(b.eid));
    return near ? list.sort((a, b) => dist(posOf(a), near) - dist(posOf(b), near)) : list;
  }

  #reserveBuilder(b, now) { this.busyBuilders.set(b.eid, now + 3); }

  /**
   * Resources kept for the next building (bb.buildReserve). bb.reserved = that + what Research saves for its next
   * item (bb.researchReserve) – Production spends no normal-priority money below it.
   */
  #reserve(cost, econ = false) {
    const bb = this.ai.bb;
    // v4: a placement keeps its money until it is paid; [K3a] + the next fortress rebuild (undefined outside a campaign)
    bb.buildReserve = sumCost(this.#pendingCost(), cost, this.ai.campaign?.buildReserve);
    bb.reserved = sumCost(bb.buildReserve, bb.researchReserve);
    // v4: an economy build (Economy: bb.econ.structures) is kept even from high-priority spending (Production
    // #canSpend) – robots, crews and bay repairs ate the income of one truck, the vehicle factory never fitted
    bb.econReserve = sumCost(this.#pendingCost(true), econ ? cost : {});
  }

  // ---------- builders for unfinished buildings ----------

  #targeted(s) {
    return this.own.builders.some((b) => b.order?.structure === s || b.orderQueue?.some((e) => e.ref?.structure === s));
  }

  #helpOrphans(now) {
    const chainBusy = this.own.builders.some((b) => b.order?.type === 'build' && isWallPiece(b.order.structure ?? {}));
    const alone = Boolean(getStats().races?.[this.ai.race]?.construction?.continuesWithoutBuilder);
    const tech = techOf(this.ai);
    for (const s of this.own.building) {
      const goesOn = alone && s.progress > 0; // started buildings of this race finish without a builder
      if (goesOn || s.builders?.size > 0 || this.#targeted(s) || (isWallPiece(s) && chainBusy)) { this.noBuilderSince.delete(s.eid); continue; }
      const since = this.noBuilderSince.get(s.eid) ?? now;
      this.noBuilderSince.set(s.eid, since);
      if (now - since < AI.orphanSeconds) continue;
      if (tech.structureInDanger(s)) continue; // [SW1] strike circle / radiation: work goes on once it is over
      const b = this.idleBuilders(posOf(s))[0];
      if (!b) return;
      this.#reserveBuilder(b, now);
      this.noBuilderSince.set(s.eid, now);
      this.ai.issue({ type: 'helpBuild', units: [b.eid], structure: s.eid, queued: false }, { priority: PRIORITY.high, key: `build:${b.eid}` });
    }
  }

  // ---------- takeover of a game in progress (A2-ai) ----------

  /**
   * [A2-ai] The AI took over a running base (src/ai/Resume.js): build order steps whose buildings stand already
   * (finished or under construction) are passed at once – the same count test as every think – and defence plan
   * items whose towers / wall lines stand near their planned spots are skipped. Nothing is placed here.
   * @returns {{ step: number, defence: number }} build order step reached, defence items skipped
   */
  resume(now) {
    this.#advanceBuildOrder(now);
    return { step: this.step, defence: this.#resumeDefense(now) };
  }

  /** [A2-ai] Turret job for the posts (planned spots) of a wall that stands already; null when it has no turrets to add */
  #standingWallTurrets(job, now) {
    if (job.kind !== 'wall' || !job.turrets?.length) return null;
    const points = job.turrets.filter((i) => i < (job.posts ?? Infinity)).map((i) => add(job.start, job.along, WALL.postSpacing * i));
    return points.length ? { kind: 'turrets', points, since: now } : null;
  }

  #resumeDefense(now) {
    const plan = this.ai.defensePlan;
    const d = this.defense;
    if (!plan?.items?.length || !this.own.anchor) return 0;
    let skipped = 0;
    const claimed = new Set(); // towers / posts already matched to an earlier job (one-off, not in a loop of update())
    const extra = []; // turret jobs of walls that stand already (their turrets may be missing)
    while (d.index < plan.items.length) {
      const jobs = this.#expand(plan.items[d.index]);
      const left = jobs.filter((job) => !this.#jobStands(job, claimed));
      if (left.length === jobs.length) break; // nothing of this item stands: #defense builds it as usual
      for (const job of jobs) {
        if (left.includes(job)) continue;
        const turrets = this.#standingWallTurrets(job, now);
        if (turrets) extra.push(turrets);
      }
      d.index++;
      if (left.length) { d.jobs = left; break; } // partly there: only the missing pieces
      skipped++;
    }
    d.jobs.push(...extra); // after the missing pieces: #turrets skips posts that carry a turret and drops posts that are not there
    if (d.index >= plan.items.length && !d.jobs.length) d.done = true;
    return skipped;
  }

  /**
   * [A2-ai] Does an own tower / wall line stand where this defence job would put it? A tower counts within the
   * search radius the plan places it in (each tower matches one job only: close towers of two items are told apart);
   * a straight wall when a post stands within half its length of its centre; an edge wall (running outwards) when a
   * post stands AI_RESUME.defense.edgeProbePosts posts out along it – a side wall near its start does not count.
   * Matched pieces go to `claimed`.
   */
  #jobStands(job, claimed) {
    const R = AI_RESUME.defense;
    let point;
    let reach;
    let match;
    if (job.kind === 'tower') {
      point = job.point;
      reach = AI.placement.defenseSearchRadius;
      match = '@tower';
    } else if (job.kind === 'wall' && job.edge) {
      point = add(job.start, job.along, WALL.postSpacing * R.edgeProbePosts);
      reach = AI.wallShiftStep * Math.ceil(AI.wallTries / 2) + R.slack;
      match = '@wallPost';
    } else if (job.kind === 'wall') {
      const half = WALL.postSpacing * (job.posts - 1) / 2;
      point = add(job.start, job.along, half);
      reach = half + R.slack;
      match = '@wallPost';
    } else return false;
    let found = false;
    for (const s of this.own.structures) {
      if (claimed.has(s.eid) || !structureMatches(match, s.unitId) || dist(posOf(s), point) > reach) continue;
      claimed.add(s.eid);
      found = true;
      if (job.kind === 'tower') break; // one tower per job; a wall line takes all its posts
    }
    return found;
  }

  // ---------- build order ----------

  #advanceBuildOrder(now) {
    const ai = this.ai;
    const order = ai.buildOrder;
    while (this.step < order.length) {
      const s = order[this.step];
      if (s.unit) {
        ai.bb.minVehicles[s.unit] = Math.max(ai.bb.minVehicles[s.unit] ?? 0, s.count ?? 1);
        this.step++;
        continue;
      }
      const id = resolveStructure(s.build, ai.race, ai.teamUnlocks);
      // nothing fits this race / no room even with the widest search ([A1-5 r2] was 3 failures: a step could be dropped
      // before its widest search, and nothing wanted e.g. the assembly bay again until a later step)
      if (!id) { this.step++; continue; }
      if ((this.skips.get(id) ?? 0) >= AI.noSpot.giveUpAfter) {
        // [A10-base] the step stays wanted (#nextTasks) – before, a skipped assembly bay was never built again
        // [A10-base r2] campaign: skipped for good as before (AI_BASE.deferredInCampaign)
        if ((!ai.campaign || AI_BASE.deferredInCampaign) && !this.deferred.some((d) => d.value === s.build)) {
          this.deferred.push({ value: s.build, count: s.count ?? 1 });
          ai.note(`build order: ${id} deferred (no room yet)`);
        }
        this.step++;
        continue;
      }
      if (this.ownedCount(s.build) >= (s.count ?? 1)) {
        this.step++;
        this.stepAt = now + (ai.diff.buildStepDelay ?? 0);
        continue;
      }
      break;
    }
    if (this.step >= order.length && !ai.bb.openingDone) {
      ai.bb.openingDone = true;
      ai.note('opening build order done');
    }
  }

  /** Candidate builds now, best first (empty while every parallel slot is taken) */
  #nextTasks(now) {
    const ai = this.ai;
    if (this.activeBuilds >= ai.diff.parallelBuilds) return [];
    const tasks = [];
    const step = ai.buildOrder[this.step];
    const blocked = (value) => {
      const id = resolveStructure(value, ai.race, ai.teamUnlocks);
      return Boolean(id) && this.#spotBlocked(id, now);
    };
    if (step?.build && now >= this.stepAt && !blocked(step.build)) tasks.push({ value: step.build, priority: PRIORITY.high, order: true });
    // [E1] economy hold after the opening (too few trucks): only economy builds – before, defences, plants and supply
    // ate the ore of the one truck left and the hold never ended (wave E2: normal "trucks 1/3" for 20 min)
    const hold = ai.bb.openingDone && ai.bb.econ?.hold;
    // [A10-base] deferred build order steps (no room at their turn): wanted until owned, after the noSpot pauses
    for (let i = ai.campaign?.blocksWishes ? -1 : this.deferred.length - 1; i >= 0; i--) { // [A10-base r2] not in a fortress
      const d = this.deferred[i];
      if (this.ownedCount(d.value) >= d.count) { this.deferred.splice(i, 1); continue; }
      if (hold && !(ai.bb.econ.structures ?? []).includes(d.value)) continue;
      if (!blocked(d.value)) tasks.push({ value: d.value, priority: PRIORITY[AI_BASE.deferredPriority] ?? PRIORITY.high, near: null });
    }
    for (const w of ai.bb.wantStructures ?? []) {
      if (ai.campaign?.blocksWishes) break; // [K3a] fortress: only its own rebuilds (campaign/Fortress.js)
      if (hold && !(ai.bb.econ.structures ?? []).includes(w.value)) continue;
      // [A9-F4b] `near`: the wish names its spot (railgun in front of the base, imaging pole at a deposit…)
      if (this.ownedCount(w.value) < w.count && !blocked(w.value)) tasks.push({ value: w.value, priority: w.priority ?? PRIORITY.normal, near: w.near ?? null });
    }
    tasks.sort((a, b) => b.priority - a.priority || Number(Boolean(b.order)) - Number(Boolean(a.order)));
    return tasks;
  }

  /**
   * Starts a build. @returns {string[] | undefined} resources it waits for (v4), otherwise nothing.
   * keepReserve (v4): a power plant squeezed in while the first build waits for energy – it may use the ore of that
   * build's reservation and leaves the reservation as it is.
   */
  #start(task, now, { keepReserve = false } = {}) {
    const ai = this.ai;
    const { race, team } = ai;
    let id = resolveStructure(task.value, race, ai.teamUnlocks);
    if (!id) return;
    let near = task.near ?? null; // [A9-F4b] spot named by the wish (dropped when another building is swapped in)
    const econ = this.#isEcon(id); // v4: a requirement swapped in below is part of the economy build too
    let stats = unitStats('structures', id, race, team);
    const rule = checkRules(this.world, team, race, id, stats);
    if (rule === 'requires') {
      // Build the missing requirement first (e.g. a part factory before the assembly bay)
      const missing = (stats.requires ?? []).find((r) => this.ownedCount(r) === 0);
      if (!missing) return REQUIREMENT_BUILDING; // the requirement is being built – wait (think tries the next task)
      id = resolveStructure(missing, race, ai.teamUnlocks);
      if (!id) return;
      near = null;
      stats = unitStats('structures', id, race, team);
      if (checkRules(this.world, team, race, id, stats)) return;
    } else if (rule) {
      if (task.order) this.step++;
      return;
    }
    // D3: a consumer the energy plan does not cover – a power plant goes first (Economy also raises its target)
    // ([SW1] a superweapon draws its charge: without plants for it the charge would stand still)
    const powerUse = (stats.energyUse ?? 0) + (stats.superweapon?.chargeEnergyPerSecond ?? 0);
    if (!keepReserve && powerUse > 0 && !this.powerCovers(powerUse, now)) {
      const plant = this.#plantInstead(now);
      if (plant) { id = plant; near = null; stats = unitStats('structures', id, race, team); }
    }
    const eco = this.world.economy;
    const need = sumCost(stats.cost, this.#pendingCost()); // v4: money of unpaid placements is taken
    if (!eco.canAfford(team, need)) {
      if (keepReserve) return;
      this.#reserve(stats.cost, econ);
      this.#wait(id, econ, `money ${missingText(eco, team, stats.cost)}`, now);
      return Object.keys(eco.missing(team, need));
    }
    if (!keepReserve) this.#reserve({});
    const anchor = this.own.anchor;
    const builder = this.idleBuilders(near ?? anchor)[0];
    if (!builder) {
      this.builderWantedAt = now;
      if (econ && !keepReserve) this.#reserve(stats.cost, true); // v4: keep the money of an economy build until a builder is free
      if (!keepReserve) this.#wait(id, econ, 'no builder', now);
      return;
    }
    if (this.#spotBlocked(id, now)) { if (!keepReserve) this.#wait(id, econ, 'no spot', now); return; } // a requirement swapped in above may be waiting for room
    if (!keepReserve) this.waiting = null;
    // [SW1] a strike falls on the place: wait (15 s) instead of a failed search
    const tech = techOf(ai);
    const centre = near ?? anchor;
    if (centre && tech.strikeAt(centre.x, centre.z)) { if (!keepReserve) this.#wait(id, econ, 'strike', now); return; }
    // [A1-5 r2] footprint not loaded yet: load it and wait – not a failed search (it widened the search, counted a
    // skip and delayed the retry)
    if (!cachedFootprint(id, race)) {
      this.world.trackLoad(modelFootprint(id, race)).catch(() => {}); // [I1] the next tick waits for it
      if (!keepReserve) this.#wait(id, econ, 'footprint', now);
      return;
    }
    const back = BACK_ROLES.some((r) => STRUCTURE_ROLES[r](stats, id));
    // [A9-F4b] a wish with its own spot: rings around that point (no front cone – it may stand in front on purpose),
    // reaching AI.placement.defenseSearchRadius farther with every failure
    const search = this.#searchOf(id);
    // [A10-base] deep extractors stay inside the protected base (user 2026-11-24: at most ~300 u from the HQ)
    const a10 = this.#a10Placement;
    const limit = a10 && STRUCTURE_ROLES.deepMining(stats, id) ? (ai.diff.deepExtractor?.maxDistance ?? AI_BASE.deepExtractorMaxDistance) : Infinity;
    search.maxRadius = Math.min(search.maxRadius, limit);
    const gap = this.#passageGap();
    let spot = near
      ? this.findSpot(id, { near, builders: [builder], prefer: 'any', gap, keepFront: false, minRadius: 0,
        maxRadius: AI.placement.defenseSearchRadius * (1 + (this.noSpot.get(id)?.count ?? 0)), dense: search.dense })
      : this.findSpot(id, { near: anchor, builders: [builder], prefer: back ? 'back' : 'sides', gap, ...search });
    // [A10-base] after a failure around the HQ (the HQ may stand in a corner of its plateau): rings around the other
    // own buildings – the base can grow along its own buildings, also far from the HQ
    if (!spot && !near && search.dense && anchor && a10) spot = this.#fallbackSpot(id, builder, back, gap, search.keepFront, limit);
    if (!spot) {
      // [SW1] a strike circle / radiation zone closes spots here: says nothing about the room, no failure counted
      if (tech.danger && centre && tech.dangerNear(centre, near ? AI.placement.defenseSearchRadius : search.maxRadius)) {
        this.noSpot.set(id, { count: 0, gaveUp: false, ...this.noSpot.get(id), retryAt: now + AI.noSpot.retryBase });
        if (!keepReserve) this.#wait(id, econ, 'danger', now);
        return;
      }
      this.skips.set(id, (this.skips.get(id) ?? 0) + 1);
      this.#spotFailed(id, now);
      if (!keepReserve) this.#wait(id, econ, 'no spot', now);
      return;
    }
    this.noSpot.delete(id);
    this.skips.delete(id);
    this.place(id, spot, builder, now, 'structure');
  }

  /**
   * D3: does the energy plan (src/ai/power.js) cover a new consumer drawing `use` per second within
   * difficulty.power.gateSlack? When not, bb.powerRequest asks Economy for the plants it needs.
   */
  powerCovers(use, now) {
    const ai = this.ai;
    const cfg = ai.diff.power ?? {};
    if (cfg.gate === false || ai.world.economy.infiniteResources) return true;
    this.powerPlan ??= {};
    const plan = plannedPower(ai, this.powerPlan);
    if (!plan.plantId || plan.plantIncome <= 0) return true; // nothing to build for it
    const gap = powerGap(plan, use, cfg.coverage ?? 1, ai.economy?.avgDemand ?? 0);
    if (gap <= (cfg.gateSlack ?? 0)) return true;
    if ((cfg.maxPlants ?? Infinity) <= plan.plants) return true; // no more plants planned: build anyway
    ai.bb.powerRequest ??= { use: 0, until: -Infinity };
    ai.bb.powerRequest.use = use;
    ai.bb.powerRequest.until = now + (cfg.requestSeconds ?? 0);
    this.powerWaits = (this.powerWaits ?? 0) + 1;
    return false;
  }

  /** D3: power plant id to build instead of an uncovered consumer, or null (none for the race / no room for it now) */
  #plantInstead(now) {
    const ai = this.ai;
    const id = resolveStructure('@power', ai.race, ai.teamUnlocks);
    if (!id || this.#spotBlocked(id, now)) return null;
    if (checkRules(this.world, ai.team, ai.race, id, unitStats('structures', id, ai.race, ai.team))) return null;
    return id;
  }

  /**
   * [E1] / [pathfinding-v2] Free space kept around a new base building so a crew squad and the AI's own builder
   * vehicles (e.g. the HoverTruck) can always pass between two buildings (wave E2: a hard crew spawned at a CryoFarm was
   * walled in by buildings 7 u apart). Width = Pathfinding.passageWidth(radius): both inflations (radius +
   * PATHFINDING.clearance) + one whole nav cell of reserve, safe at any grid alignment. Radius = max(biggest own squad
   * – else AI.placement.passRadius –, widest builder vehicle of the AI's race). Defence pieces keep AI.placement.gap
   * (walls are meant to close).
   */
  #passageGap() {
    let radius = 0;
    for (const c of this.own.crews) radius = Math.max(radius, c.radius ?? 0);
    if (!(radius > 0)) radius = AI.placement.passRadius;
    radius = Math.max(radius, builderVehicleRadius(this.ai.race));
    // [A10-base] reserve of AI_BASE.passageAnchorSteps anchor-lattice steps instead of a whole nav cell (17.6 → 13.4 u)
    if (!this.#a10Placement) return Math.max(AI.placement.gap, passageWidth(radius)); // [A10-base r2] campaign: as before
    const reserve = (PATHFINDING.cellSize / Math.max(1, PATHFINDING.anchorSubdiv | 0)) * AI_BASE.passageAnchorSteps;
    return Math.max(AI.placement.gap, passageWidth(radius, reserve));
  }

  /** [A10-base r2] A10 placement rules apply (always outside a campaign; in one only with AI_BASE.placementInCampaign) */
  get #a10Placement() { return !this.ai.campaign || AI_BASE.placementInCampaign; }

  /**
   * [A10-base] Fallback spot: dense rings (AI_BASE.fallback) around own buildings other than the HQ, nearest the HQ
   * first (ties: eid), at most maxCentres of them; the front cone rule of the current search stays. `limit` = most
   * distance of the spot from the HQ (deep extractors). @returns {{x, z, yaw} | null}
   */
  #fallbackSpot(id, builder, back, gap, keepFront, limit) {
    const cfg = AI_BASE.fallback;
    const anchor = this.own.anchor;
    const list = FALLBACK;
    list.length = 0;
    for (const s of this.own.structures) {
      if (s === this.own.hq || isWallPiece(s)) continue;
      const d = Math.hypot(s.position.x - anchor.x, s.position.z - anchor.z);
      if (d - cfg.maxRadius > limit) continue;
      list.push(s);
    }
    SORT_ANCHOR.x = anchor.x;
    SORT_ANCHOR.z = anchor.z;
    list.sort(byFallbackDist);
    BUILDERS[0] = builder;
    FALLBACK_ARGS.id = id;
    FALLBACK_ARGS.n = Math.min(list.length, cfg.maxCentres);
    const o = FALLBACK_OPTS;
    o.prefer = back ? 'back' : 'sides';
    o.keepFront = keepFront;
    o.minRadius = cfg.minRadius;
    o.maxRadius = cfg.maxRadius;
    o.gap = gap;
    o.limit = limit;
    const nav = this.world.nav;
    try {
      return nav?.withObstacleSnapshot ? nav.withObstacleSnapshot(this.#fallbackRun) : this.#fallbackRun();
    } finally { // [A10-base r2] no references kept, also when a search throws
      list.length = 0;
      BUILDERS[0] = null;
    }
  }

  /** [A10-base r2] Body of #fallbackSpot (FALLBACK_ARGS / FALLBACK_OPTS filled; one bound function, no closure per call) */
  #fallbackRun = () => {
    for (let i = 0; i < FALLBACK_ARGS.n; i++) {
      const s = FALLBACK[i];
      CENTRE.x = s.position.x;
      CENTRE.z = s.position.z;
      const spot = this.#search(FALLBACK_ARGS.id, FALLBACK_OPTS);
      if (spot) { this.searchStats.fallbacks++; return spot; }
    }
    return null;
  };

  /**
   * [A10-base] Placement test of one candidate: the padded box (building + `gap` passage) against static obstacles
   * (buildings, map ridges, crewless mechs) and the map edge; then the building's own box with the game's full test
   * (canPlace: units, deposits, obstacles, edge) – units and deposits no longer block the passage margin (an army at
   * the rally point or crews near the HQ blocked every spot within ~25 u of them). No allocation.
   */
  #fits(box, gap, builders) {
    const world = this.world;
    const padded = Object.assign(PADDED, box);
    padded.halfX = box.halfX + gap;
    padded.halfZ = box.halfZ + gap;
    if (!this.#a10Placement) return canPlace(world, padded, builders); // [A10-base r2] campaign: the old padded test
    const lim = (world.map?.half ?? world.nav.half) - PLACEMENT.mapMargin;
    if (Math.abs(padded.x) + padded.halfX > lim || Math.abs(padded.z) + padded.halfZ > lim) return false;
    const shapes = world.nav.obstacles();
    for (let i = 0; i < shapes.length; i++) {
      const s = shapes[i];
      if (s.owner && builders.includes(s.owner)) continue;
      if (boxHitsShape(padded, s)) return false;
    }
    return canPlace(world, box, builders);
  }

  /** v4: what the next building waits for (status().econBlock / buildWait): { id, econ, why, since } */
  #wait(id, econ, why, now) {
    const same = this.waiting?.id === id && this.waiting.why.split(' ')[0] === why.split(' ')[0];
    this.waiting = { id, econ, why, since: same ? this.waiting.since : now };
  }

  /** Orders a building at a spot; the builder goes there */
  place(id, spot, builder, now, kind = 'structure') {
    const ai = this.ai;
    const cost = unitStats('structures', id, ai.race, ai.team)?.cost ?? {};
    const job = { unitId: id, x: spot.x, z: spot.z, time: now, kind, cost };
    const ticket = newTicket(ai.team, (res) => this.#onResult(job, res));
    this.pending.push(job);
    this.#reserveBuilder(builder, now);
    ai.issue({
      type: 'placeStructure', race: ai.race, unitId: id, x: spot.x, z: spot.z, yaw: spot.yaw,
      builders: [builder.eid], queued: false, ticket,
    }, { priority: PRIORITY.urgent, onDrop: () => { this.#forget(job); job.onResult?.({ error: 'dropped' }); } });
    ai.note(`build ${id}`);
    return job;
  }

  #forget(job) { this.pending = this.pending.filter((p) => p !== job); }

  #onResult(job, res) {
    job.result = res;
    if (res?.structure) {
      // Kept a moment longer: Perception lists the new building at its next refresh
      job.structure = res.structure;
      job.time = this.ai.now - AI.buildResultTimeout + AI.perceptionInterval * 4;
    } else this.#forget(job);
    if (res?.error === 'blocked') this.failed.push({ x: job.x, z: job.z, until: this.ai.now + AI.failedSpotSeconds });
    if (res?.error) this.#refused(job, res.error);
    job.onResult?.(res);
  }

  /**
   * v4: the game refused a placement. Counted (status().refused) and logged once per building + reason within
   * AI.econ.refusalNoteSeconds – before v4 a refused vehicle factory only showed as "build factoryVehicle" again.
   */
  #refused(job, error) {
    this.refusedCount = (this.refusedCount ?? 0) + 1;
    const key = `${job.unitId}:${error}`;
    this.lastRefusal = { id: job.unitId, error, time: this.ai.now };
    this.refusalNotes ??= new Map();
    if (this.ai.now - (this.refusalNotes.get(key) ?? -Infinity) < AI.econ.refusalNoteSeconds) return;
    this.refusalNotes.set(key, this.ai.now);
    this.ai.note(`build ${job.unitId} refused: ${error}`);
  }

  // ---------- spots ----------

  /** Yaw of buildings: facing the front, rounded to a quarter turn */
  get baseYaw() { return quantizeYaw(quarterYaw(yawOf(this.ai.perception.frontDir()))); }

  #nearFailed(x, z) { return this.failed.some((f) => Math.hypot(f.x - x, f.z - z) < AI.placement.step); }

  /**
   * Free spot for a building: rings around `near`, angles closest to the preferred direction first.
   * prefer: 'back' | 'sides' | 'any'; keepFront = keep the cone in front of the HQ free.
   * @returns {{x, z, yaw} | null}
   */
  findSpot(id, opts) {
    // Hundreds of canPlace tests: one frozen obstacle list for the whole search (the AI thinks between ticks)
    const nav = this.world.nav;
    return nav?.withObstacleSnapshot ? nav.withObstacleSnapshot(() => this.#search(id, opts)) : this.#search(id, opts);
  }

  #search(id, { near, builders = [], prefer = 'any', keepFront = true, minRadius = AI.placement.minRadius, maxRadius = AI.placement.maxRadius, gap = AI.placement.gap, dense = false, limit = Infinity }) {
    const cfg = AI.placement;
    this.searchStats.searches++;
    const fp = cachedFootprint(id, this.ai.race);
    // loads for the next try; [I1] the next tick waits for it, so the retry happens at the same tick everywhere
    if (!fp) { this.world.trackLoad(modelFootprint(id, this.ai.race)).catch(() => {}); return null; }
    const yaw = this.baseYaw;
    const front = this.ai.perception.frontDir();
    const anchor = this.own.anchor ?? near;
    const prefDirs = prefer === 'back' ? [rotate(front, Math.PI)]
      : prefer === 'sides' ? [rotate(front, Math.PI / 2), rotate(front, -Math.PI / 2)] : null;
    // [A1-5 r2] the 24 base angles live in a recycled module list (same rng draws, same order as before)
    const angles = baseAngles(cfg.angles, prefDirs, this.ai.rng);
    // [A1-5 r2] 'any': the dense ring starts at the best base angle (drawn above) – it always started at +x
    const phase = prefDirs ? 0 : (angles[0].k / cfg.angles) * Math.PI * 2;
    const tech = techOf(this.ai);
    const { danger } = tech;
    for (let r = minRadius; r <= maxRadius; r += cfg.step) {
      // [A1-5] dense: as many angles as fit the ring at denseSpacing (preferred side first; no rng – 'any' keeps
      // the natural order from `phase`, so a dense search draws no more random numbers than a normal one)
      const n = dense ? Math.ceil((2 * Math.PI * r) / cfg.denseSpacing) : 0;
      const useDense = n > cfg.angles;
      if (useDense) ringAngles(n, prefDirs, phase);
      const count = r > 0 ? (useDense ? n : cfg.angles) : 1; // [A10-base] r 0: one point, not 24 copies of it
      for (let i = 0; i < count; i++) {
        let dx, dz;
        if (useDense) { const k = RING.order[i]; dx = RING.x[k]; dz = RING.z[k]; } else { dx = angles[i].x; dz = angles[i].z; }
        const x = near.x + dx * r;
        const z = near.z + dz * r;
        if (this.#nearFailed(x, z)) continue;
        if (limit < Infinity && Math.hypot(x - anchor.x, z - anchor.z) > limit) continue; // [A10-base] deep extractor range
        if (keepFront) {
          const ox = x - anchor.x;
          const oz = z - anchor.z;
          const len = Math.hypot(ox, oz);
          if (len > cfg.frontClearFrom && (ox * front.x + oz * front.z) / len > cfg.frontConeDot) continue;
        }
        const box = placementBox(fp, x, z, yaw);
        if (this.ai.campaign && !this.ai.campaign.allowsBox(box)) continue; // [K3a] fortress: only inside its area
        if (danger && tech.siteInDanger(box.x, box.z, box.halfX, box.halfZ)) continue; // [SW1] strike circle / radiation
        this.searchStats.tests++;
        // v4: the same tests as the placeStructure command (buildCommands.checkPlace) – without the slope (R6) and
        // pre-build square (N8) checks the game refused the spot as 'blocked' again and again (vehicle factory never built)
        // [A10-base] #fits: passage margin against static obstacles only, the building's own box against everything
        if (this.#fits(box, gap, builders) && boxInArea(this.world, this.ai.team, box) && terrainFit(this.world, box).ok) return { x, z, yaw };
      }
    }
    return null;
  }

  // ---------- defence plan ----------

  #defense(now, beside = false) {
    const ai = this.ai;
    const plan = ai.defensePlan;
    const d = this.defense;
    this.defenseBeside = beside; // [AID1] #defenseWait / #defenseAffords: beside the build order = no reserve
    if (!plan?.items?.length) return;
    if (d.done) { if (plan.rebuild?.enabled) this.#rebuildCheck(now, plan.rebuild); return; } // [AID1 r7] plan.rebuild
    // [AID1] plan.beforeOpening (Defender plans): the defence starts at startAfter even while the build order still runs
    if ((!ai.bb.openingDone && !plan.beforeOpening) || now < (plan.startAfter ?? 0)) { this.defenseWhy = 'later'; return; }
    if (ai.bb.econ?.hold) { this.defenseWhy = 'econ hold'; return; } // [E1] trucks first (see #nextTasks)
    if (this.pending.length || this.activeBuilds >= ai.diff.parallelBuilds) { this.defenseWhy = 'slots'; return; }
    const ready = (plan.requires ?? []).every((r) => this.own.complete.some((s) => structureMatches(r, s.unitId)));
    if (!ready) { this.defenseWhy = 'requires'; return; }
    if (!d.jobs.length) {
      if (d.index >= plan.items.length) {
        d.done = true;
        if (d.rebuilding) this.rebuildCountAt = now + AI.perceptionInterval * 4; // [AID1 r7b] counted once Perception lists the new pieces
        else ai.note('defence plan done');
        d.rebuilding = false;
        return;
      }
      d.jobs = this.#expand(plan.items[d.index++]);
      return;
    }
    const job = d.jobs[0];
    if (job.state === 'waiting') {
      // Its command is under way; no result in time (dropped / lost) = try again
      if (now - job.waitingSince > AI.buildResultTimeout) { job.state = null; job.tries = (job.tries ?? 0) + 1; job.why = 'no result'; }
      if ((job.tries ?? 0) >= AI.wallTries) job.state = 'failed';
      return;
    }
    job.waitingSince = now;
    if (job.state === 'done' || job.state === 'failed') { d.jobs.shift(); return; }
    // [AID1] plan.armyGate { after, minArmy } (bastion): items from index `after` on (walls, turrets) start no new job
    // and keep no reserve while the army has fewer than minArmy units – the towers come first, then an army, then walls
    const gate = plan.armyGate;
    if (gate && !d.rebuilding && d.index - 1 >= (gate.after ?? 0)) { // [AID1 r7] a rebuild is not gated
      const army = ai.military?.army.length ?? 0;
      if (army < (gate.minArmy ?? 0)) { this.defenseWhy = `army ${army}<${gate.minArmy}`; return; }
    }
    // [SW1] no tower / wall / turret in a strike circle or radiation zone: the job waits (walls: #wall checks the whole line)
    if (techOf(ai).danger) {
      const site = job.kind === 'turrets' ? job.points[0] : job.kind === 'wallFix' ? job.posts[0] : job.point ?? job.start;
      const half = job.kind === 'tower' ? AI.placement.defenseSearchRadius : 0;
      if (site && techOf(ai).siteInDanger(site.x, site.z, half)) {
        if (job.kind === 'turrets') job.since = now; // its own time limit starts over
        this.#defenseWait('danger');
        return;
      }
    }
    if (job.kind === 'turrets') { this.#turrets(job, now); return; }
    this.defenseMinOre ??= { ore: plan.minOre ?? 0 };
    // spare ore above the plan's minOre. [v20] Kept as the build reserve meanwhile: Production spent every ore on
    // parts (normal priority) and the spare ore never came – no tower in 20 min
    if (!affordsAbove(this.world.economy, ai.team, this.defenseMinOre, this.defenseBeside ? ai.bb.buildReserve : null)) { this.#defenseWait('ore', this.defenseMinOre); return; }
    if (job.kind === 'tower') this.#tower(job, now);
    else if (job.kind === 'wall') this.#wall(job, now);
    else if (job.kind === 'wallFix') this.#wallFix(job, now); // [AID1 r7] rebuild of a wall gap
  }

  // ---------- [AID1 r7] rebuild of the defence plan (plan.rebuild { enabled, afterSeconds, minOre }) ----------
  // While the plan is built, every finished piece is remembered (this.defenseBuilt: towers with their structure, walls
  // with the placed line). Once the plan is done, Construction checks them: a destroyed tower, wall segment / post or
  // turret is built again ON THE SAME PLACE – after afterSeconds since the loss was noticed, with minOre spare ore, not
  // during a fight at the base (state defend, unless bb.farThreat). The missing pieces become jobs of the normal defence
  // flow (d.done = false, d.rebuilding = true; no armyGate), which marks the plan done again when they are finished.
  // [r7b] A piece counts as rebuilt (defenseRebuilt) when it stands again at the end of its round – read from the world,
  // not from command results (one per tower, wall gap / post, turret). Rounds that build nothing (blocked, rules) are
  // tried at most AID1.rebuildMaxFails times in a row, then not again until the number of missing pieces changes.

  /** Plan done: anything to rebuild? Sets the jobs when its time has come */
  #rebuildCheck(now, cfg) {
    const ai = this.ai;
    const d = this.defense;
    if (this.rebuildRound) { // [r7b] the last round is counted first (its new pieces must be in Perception's lists)
      if (now < this.rebuildCountAt) return;
      this.#rebuildDone();
    }
    if (ai.bb.state === 'defend' && !ai.bb.farThreat) { this.defenseWhy = 'rebuild after the fight'; return; }
    const jobs = this.rebuildScan ??= [];
    if (now >= (this.rebuildScanAt ?? 0)) { // the scan reads every own building: only every AID1.rebuildScanSeconds
      this.rebuildScanAt = now + AID1.rebuildScanSeconds;
      this.rebuildPieces = this.#missingDefense(jobs);
    }
    const pieces = this.rebuildPieces ?? 0;
    if (!pieces) { this.rebuildSince = null; this.rebuildFails = 0; this.rebuildNoted = 0; this.defenseWhy = null; return; }
    if ((this.rebuildFails ?? 0) >= AID1.rebuildMaxFails && pieces === this.rebuildFailPieces) {
      this.rebuildSince = null;
      this.defenseWhy = `rebuild ${pieces}: gave up`;
      return;
    }
    this.rebuildSince ??= now;
    if (now - this.rebuildSince < (cfg.afterSeconds ?? 0)) { this.defenseWhy = `rebuild ${pieces} soon`; return; }
    this.rebuildOre ??= { ore: cfg.minOre ?? 0 };
    if (!affordsAbove(this.world.economy, ai.team, this.rebuildOre)) { this.defenseWhy = `rebuild ${pieces}: ore`; return; }
    this.rebuildRound = jobs.slice(); // checked when the round is done (d.jobs is used up)
    this.rebuildRoundPieces = pieces;
    d.jobs = jobs.slice();
    d.done = false;
    d.rebuilding = true;
    this.rebuildSince = null;
    if (pieces !== this.rebuildNoted) { ai.note(`defence rebuild: ${pieces} piece(s)`); this.rebuildNoted = pieces; }
  }

  /** A rebuild round is done: counts the pieces of its jobs that stand again */
  #rebuildDone() {
    const ai = this.ai;
    let n = 0;
    for (const job of this.rebuildRound ?? []) {
      if (job.kind === 'tower') { if (alive(job.rebuild.structure)) n++; continue; }
      if (job.kind === 'wallFix') {
        const seg = job.segments.length > 0;
        if (this.#wallPieceAt(seg ? job.segments[0] : job.posts[0], seg ? job.entry.segId : null, seg ? AID1.rebuildSegmentRadius : WALL.snapRadius)) n++;
        continue;
      }
      for (let i = 0; i < job.all.length; i++) if (this.#turretAt(job.all[i])) n++; // turrets
    }
    const why = n < this.rebuildRoundPieces ? this.#rebuildWhy() : ''; // [r7c] why pieces are missing (rare: a string)
    this.rebuildRound = null;
    this.rebuildScanAt = 0; // a fresh scan before the next round
    this.defenseRebuilt = (this.defenseRebuilt ?? 0) + n;
    if (n > 0) { this.rebuildFails = 0; ai.note(`defence rebuilt: ${n} piece(s)${why ? `; not built: ${why}` : ''}`); return; }
    this.rebuildFails = (this.rebuildFails ?? 0) + 1;
    this.rebuildFailPieces = this.rebuildRoundPieces;
    if (this.rebuildFails === 1) ai.note(`defence rebuild failed: ${why}`);
    else if (this.rebuildFails === AID1.rebuildMaxFails) ai.note(`defence rebuild given up: ${why}`);
  }

  /** [AID1 r7c] Reasons of the round's jobs that ended without their piece ('tower rules tier (id), wallFix check blocked') */
  #rebuildWhy() {
    let text = '';
    for (const job of this.rebuildRound ?? []) {
      if (job.state === 'done' && !job.why) continue;
      if (job.kind === 'tower' && alive(job.rebuild.structure)) continue;
      text += `${text ? ', ' : ''}${job.kind} ${job.why ?? job.state ?? 'unfinished'}`;
    }
    return text || 'not standing';
  }

  /**
   * Fills `out` with jobs for the destroyed pieces of the built plan (towers, wall gaps / posts, turrets of standing
   * posts) and returns the number of missing pieces. Allocates only for a missing piece.
   */
  #missingDefense(out) {
    out.length = 0;
    const built = this.defenseBuilt;
    if (!built) return 0;
    let pieces = 0;
    for (let k = 0; k < built.length; k++) {
      const e = built[k];
      if (e.kind === 'tower') {
        if (alive(e.structure)) continue;
        out.push({ kind: 'tower', point: { x: e.x, z: e.z }, tries: 0, rebuild: e });
        pieces++;
        continue;
      }
      // wall: a missing segment = a 2-post line over its gap (standing posts are reused by position); a missing post
      // between standing segments = a single new post. gaps: bit i = segment i missing (≤ WALL.maxSegments)
      let gaps = 0;
      for (let i = 0; i < e.segments.length; i++) {
        if (this.#wallPieceAt(e.segments[i], e.segId, AID1.rebuildSegmentRadius)) continue;
        gaps |= 1 << i;
        out.push({ kind: 'wallFix', entry: e, posts: [e.posts[i], e.posts[i + 1]], segments: [e.segments[i]], tries: 0, rebuild: true });
        pieces++;
      }
      for (let i = 0; i < e.posts.length; i++) {
        if ((gaps & (1 << i)) || (i > 0 && (gaps & (1 << (i - 1))))) continue; // built by a gap job
        if (this.#wallPieceAt(e.posts[i], null, WALL.snapRadius)) continue;
        out.push({ kind: 'wallFix', entry: e, posts: [e.posts[i]], segments: [], tries: 0, rebuild: true });
        pieces++;
      }
      let turrets = 0;
      for (let i = 0; i < e.turrets.length; i++) { const p = e.posts[e.turrets[i]]; if (p && !this.#turretAt(p)) turrets++; }
      if (!turrets) continue;
      const points = [];
      for (let i = 0; i < e.turrets.length; i++) { const p = e.posts[e.turrets[i]]; if (p && !this.#turretAt(p)) points.push(p); }
      out.push({ kind: 'turrets', points, all: points.slice(), since: null, rebuild: true });
      pieces += turrets;
    }
    return pieces;
  }

  /** Does an own wall piece stand within r of p (segId: a segment of that id; null: a wall post)? */
  #wallPieceAt(p, segId, r) {
    const list = this.own.structures;
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      if (!(segId ? s.unitId === segId : s.stats.placement === 'wall')) continue;
      if (dist(s.position, p) <= r) return true;
    }
    return false;
  }

  /** Does an own wall post with a turret stand at p? */
  #turretAt(p) {
    const list = this.own.structures;
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      if (s.stats.placement === 'wall' && s.hasTurret && dist(s.position, p) <= WALL.snapRadius) return true;
    }
    return false;
  }

  /**
   * [AID1 r7c] Tower id of a rebuild: the destroyed tower's own type while the rules allow it, else today's @tower
   * (as the plan's first build)
   */
  #rebuildTowerId(job) {
    const ai = this.ai;
    const old = job.rebuild.structure?.unitId;
    if (old) {
      const stats = unitStats('structures', old, ai.race, ai.team);
      if (stats && !checkRules(this.world, ai.team, ai.race, old, stats)) return old;
    }
    return resolveStructure('@tower', ai.race, ai.teamUnlocks);
  }

  /** Remembers a finished piece of the defence plan for plan.rebuild (callers check plan.rebuild.enabled first) */
  #rememberDefense(entry) { (this.defenseBuilt ??= []).push(entry); }

  /** [AID1 r7b] Does the defence plan rebuild its pieces (plan.rebuild)? */
  get #rebuilds() { return Boolean(this.ai.defensePlan?.rebuild?.enabled); }

  /** Builds one wall gap again: the same posts / segment as the placed line (checked like the player's placement) */
  #wallFix(job, now) {
    const ai = this.ai;
    const e = job.entry;
    const builder = this.idleBuilders(job.posts[0])[0];
    if (!builder) { this.#defenseWait('builder'); return; }
    const cmd = {
      type: 'placeWall', race: ai.race, unitId: e.postId, yaw: e.yaw, team: ai.team,
      posts: job.posts.map((p) => ({ x: p.x, z: p.z, eid: null })), segments: job.segments,
      builders: [builder.eid], queued: false,
    };
    const res = checkWallCommand(this.world, cmd);
    if (res.error === 'resources') { this.#defenseWait('money', res.cost); return; }
    if (res.error) { job.state = 'failed'; job.why = `check ${res.error}`; return; } // blocked / nothing to build (the post stands again)
    job.state = 'waiting';
    this.#reserveBuilder(builder, now);
    const ticket = newTicket(ai.team, (r) => {
      if (r?.error) { job.state = null; job.why = `place ${r.error}`; job.tries++; if (job.tries >= AI.wallTries) job.state = 'failed'; return; }
      job.state = 'done'; // [r7b] counted by #rebuildDone (what stands again)
      job.why = null;
    });
    const { team: _team, ...payload } = cmd;
    ai.issue({ ...payload, ticket }, { priority: PRIORITY.normal, onDrop: () => { job.state = null; } });
  }

  /** Data item → jobs: { kind: 'tower', point } | { kind: 'wall', posts: [p], turrets: [index], dir } */
  #expand(item) {
    const p = this.ai.perception;
    const anchor = p.own.anchor;
    const dir = rotate(p.frontDir(), item.angleOffset ?? 0);
    const perp = rotate(dir, Math.PI / 2);
    const jobs = [];
    if (item.type === 'tower') {
      const n = item.count ?? 1;
      for (let i = 0; i < n; i++) {
        const off = n > 1 ? (i - (n - 1) / 2) * 2 * (item.spread ?? 0) / Math.max(1, n - 1) : 0;
        jobs.push({ kind: 'tower', point: add(anchor, rotate(dir, off), item.distance), tries: 0 });
      }
    } else if (item.type === 'wall') {
      const n = Math.max(2, item.posts ?? 2);
      const centre = add(anchor, dir, item.distance);
      const start = add(centre, perp, -WALL.postSpacing * (n - 1) / 2);
      const order = [...Array(n).keys()].sort((a, b) => Math.abs(a - (n - 1) / 2) - Math.abs(b - (n - 1) / 2));
      jobs.push({ kind: 'wall', start, along: perp, posts: n, turrets: order.slice(0, item.turrets ?? 0), shift: dir, tries: 0 });
    } else if (item.type === 'funnel') {
      const gapCentre = add(anchor, dir, item.distance);
      for (const side of [1, -1]) {
        const armDir = normalize({ x: perp.x * side + dir.x * (item.flare ?? 0), z: perp.z * side + dir.z * (item.flare ?? 0) });
        const start = add(gapCentre, perp, side * (item.gap ?? 30) / 2);
        const turrets = [...Array(Math.min(item.turretsPerArm ?? 0, item.armPosts ?? 3)).keys()];
        jobs.push({ kind: 'wall', start, along: armDir, posts: Math.max(2, item.armPosts ?? 3), turrets, shift: dir, tries: 0 });
      }
    } else if (item.type === 'edgeWall') {
      // Flank closing: straight outwards from the side of the base to the map edge (cut there by the game's planner)
      const start = add(anchor, dir, item.distance);
      const turrets = [...Array(Math.max(0, item.turrets ?? 0)).keys()];
      const maxLength = Math.min(item.maxLength ?? Infinity, WALL.postSpacing * WALL.maxSegments);
      jobs.push({ kind: 'wall', edge: true, start, along: dir, maxLength, turrets, shift: perp, tries: 0 });
    }
    return jobs;
  }

  #tower(job, now) {
    const ai = this.ai;
    const id = job.rebuild ? this.#rebuildTowerId(job) : resolveStructure('@tower', ai.race, ai.teamUnlocks);
    if (!id) { job.state = 'failed'; job.why = 'no tower id'; return; }
    const stats = unitStats('structures', id, ai.race, ai.team);
    const rules = checkRules(this.world, ai.team, ai.race, id, stats);
    if (rules) { job.state = 'failed'; job.why = `rules ${rules} (${id})`; return; } // job.why: [AID1 r7c] rebuild log
    if (!this.#defenseAffords(stats.cost)) { this.#defenseWait('money', stats.cost); return; }
    if (!this.#defensePowered(job, stats, now)) { this.#defenseWait('power'); return; } // D3: plants first
    const builder = this.idleBuilders(job.point)[0];
    if (!builder) { this.#defenseWait('builder', stats.cost); return; }
    this.defenseWhy = null;
    // [AID1 r7c] a rebuilt tower: the nearest free spot around the old one within a wider ring (the old place may be
    // blocked – ruin, units); one search from radius 0 outwards, so the same random draws as a normal tower
    const reach = AI.placement.defenseSearchRadius * (job.rebuild ? AID1.rebuildSearchFactor : 1);
    const spot = this.findSpot(id, { near: job.point, builders: [builder], keepFront: false, minRadius: 0, maxRadius: reach });
    if (!spot) { job.state = 'failed'; job.why = `no spot within ${reach} (${id})`; return; }
    job.state = 'waiting';
    const placed = this.place(id, spot, builder, now, 'structure');
    placed.onResult = (res) => {
      job.state = res?.structure ? 'done' : (++job.tries >= AI.wallTries ? 'failed' : null);
      if (!res?.structure) { job.why = `place ${res?.error ?? '?'} (${id})`; return; }
      // [AID1 r7] plan.rebuild: remember the tower (its place) / the rebuilt one (counted by #rebuildDone)
      job.why = null;
      if (job.rebuild) job.rebuild.structure = res.structure;
      else if (this.#rebuilds) this.#rememberDefense({ kind: 'tower', x: spot.x, z: spot.z, structure: res.structure });
    };
  }

  /**
   * Plan of a wall job made by the game's own line planner (Walls.planWallLine – the same geometry as the player's
   * wall placement). Straight line: `posts` posts from `start` along `along`; edge wall: from `start` along `along`
   * to the map edge (the last segment cut there). Every retry moves the start by AI.wallShiftStep along `shift`
   * (edge walls: alternately to both sides). @returns plan or null (footprint not loaded / edge out of reach)
   */
  #wallPlan(job, postId) {
    const k = job.tries;
    const offset = job.edge ? (k % 2 ? -1 : 1) * Math.ceil(k / 2) : k;
    const start = add(job.start, job.shift, offset * AI.wallShiftStep);
    const length = job.edge ? job.maxLength : WALL.postSpacing * (job.posts - 1);
    const plan = planWallLine(this.world, this.ai.team, this.ai.race, postId, start, add(start, job.along, length));
    if (!plan || !plan.ok || !plan.segments.length) return null;
    if (job.edge && !this.#reachesEdge(plan)) return null;
    return plan;
  }

  /** Does a planned line end at the map edge (cut last segment, or its last post next to the edge)? */
  #reachesEdge(plan) {
    if (plan.segments.some((s) => s.trim)) return true;
    const half = this.world.map?.half ?? this.world.nav?.half ?? Infinity;
    const last = plan.posts.at(-1);
    return Math.max(Math.abs(last.x), Math.abs(last.z)) >= half - CMD_WALL.edgeMargin - WALL.postSpacing;
  }

  #wall(job, now) {
    const ai = this.ai;
    const postId = resolveStructure('@wallPost', ai.race, ai.teamUnlocks);
    if (!postId) { job.state = 'failed'; return; }
    const postStats = unitStats('structures', postId, ai.race, ai.team);
    const segId = postStats.wallSegment;
    if (!segId || checkRules(this.world, ai.team, ai.race, postId, postStats)) { job.state = 'failed'; return; }
    if (!cachedFootprint(postId, ai.race) || !cachedFootprint(segId, ai.race)) {
      this.world.trackLoad(modelFootprint(postId, ai.race)).catch(() => {}); // [I1] next tick waits for it
      this.world.trackLoad(modelFootprint(segId, ai.race)).catch(() => {});
      return;
    }
    const builder = this.idleBuilders(job.start)[0];
    if (!builder) return;
    // The game's own placeWall check decides whether the line stands (no own copy of the wall geometry)
    let cmd = null;
    let waitForMoney = false;
    this.world.nav.withObstacleSnapshot(() => {
      while (job.tries < AI.wallTries) {
        const plan = this.#wallPlan(job, postId);
        if (plan) {
          const c = { ...wallCommandOf(plan, { race: ai.race, postId, builders: [builder] }), team: ai.team };
          const res = checkWallCommand(this.world, c);
          if (!res.error || res.error === 'resources') { cmd = c; waitForMoney = Boolean(res.error); job.plan = plan; return; }
          if (res.error !== 'blocked') { job.tries = AI.wallTries; return; }
        }
        job.tries++;
      }
    });
    if (!cmd) { job.state = 'failed'; ai.note(job.edge ? 'edge wall does not fit / edge too far' : 'defence wall does not fit'); return; }
    if (waitForMoney) return; // fits; tried again once affordable
    const plan = job.plan;
    const tech = techOf(ai);
    if (tech.danger && plan.posts.some((p) => tech.siteInDanger(p.x, p.z))) { this.#defenseWait('danger'); return; } // [SW1]
    job.state = 'waiting';
    this.#reserveBuilder(builder, now);
    const ticket = newTicket(ai.team, (res) => {
      if (res?.error) { job.state = null; job.tries++; if (job.tries >= AI.wallTries) job.state = 'failed'; return; }
      job.state = 'done';
      const points = job.turrets.map((i) => plan.posts[i]).filter(Boolean);
      if (points.length) this.defense.jobs.splice(1, 0, { kind: 'turrets', points, since: this.ai.now });
      // [AID1 r7] plan.rebuild: remember the placed line (posts, segments, turret posts) for gaps later
      if (this.#rebuilds) {
        this.#rememberDefense({ kind: 'wall', postId: cmd.unitId, segId, yaw: cmd.yaw, turrets: job.turrets.filter((i) => i < plan.posts.length),
          posts: cmd.posts.map((p) => ({ x: p.x, z: p.z })),
          segments: cmd.segments.map((s) => ({ x: s.x, z: s.z, yaw: s.yaw, length: s.length, trim: s.trim })) });
      }
    });
    const { team: _team, ...payload } = cmd;
    ai.issue({ ...payload, ticket }, { priority: PRIORITY.normal, onDrop: () => { job.state = null; } });
    ai.note(`${job.edge ? 'edge' : 'defence'} wall of ${plan.posts.length} posts`);
  }

  #turrets(job, now) {
    const ai = this.ai;
    job.since ??= now; // [AID1 r7] a rebuild turret job starts its wait when it comes up
    if (now - job.since > AI.turretWaitSeconds || !job.points.length) {
      job.state = 'done';
      if (job.points.length) job.why = 'turret wait over'; // [AID1 r7c] rebuild log
      return;
    }
    const posts = this.own.structures.filter((s) => s.stats.placement === 'wall');
    const point = job.points[0];
    const post = nearest(posts, point);
    if (!post || dist(posOf(post), point) > WALL.snapRadius) {
      if (!this.pending.length && now - job.since > AI.orphanSeconds * 2) job.points.shift(); // post never built / destroyed
      return;
    }
    if (post.hasTurret) { job.points.shift(); return; }
    if (!post.complete) return;
    const turretId = this.#turretFor(post);
    if (!turretId) { job.state = 'done'; job.why = 'no turret id'; return; }
    const stats = unitStats('structures', turretId, ai.race, ai.team);
    if (!this.#defenseAffords(stats.cost)) { this.#defenseWait('money', stats.cost); return; }
    if (!this.#defensePowered(job, stats, now)) { this.#defenseWait('power'); return; } // D3: plants first
    const builder = this.idleBuilders(point)[0];
    if (!builder) { this.#defenseWait('builder', stats.cost); return; }
    this.defenseWhy = null;
    job.state = 'waiting';
    this.#reserveBuilder(builder, now);
    const ticket = newTicket(ai.team, (res) => {
      job.state = null;
      if (!res?.error || res.error === 'noPost') job.points.shift();
    });
    ai.issue({ type: 'placeTurret', race: ai.race, unitId: turretId, post: post.eid, builders: [builder.eid], queued: false, ticket },
      { priority: PRIORITY.normal, onDrop: () => { job.state = null; } });
  }

  /**
   * [v20] A defence job waits: `why` for status().defense; `cost` is kept as the build reserve (bb.reserved – Production
   * spends no normal-priority money below it) until the next think of Construction resets it.
   */
  #defenseWait(why, cost = null) {
    this.defenseWhy = why;
    if (cost && !this.defenseBeside) this.#reserve(cost); // [AID1] beside the build order: its reserve stays
  }

  /** May the defence pay `cost` now? [AID1] Beside the build order (plan.beforeOpening) only ore above its reserve */
  #defenseAffords(cost) {
    const eco = this.world.economy;
    if (!eco.canAffordUpfront(this.ai.team, cost)) return false;
    if (!this.defenseBeside) return true;
    const ore = this.defenseOre ??= { ore: 0 };
    ore.ore = cost.ore ?? 0;
    return affordsAbove(eco, this.ai.team, ore, this.ai.bb.buildReserve);
  }

  /** [v20] status(): "2/6" (defence items started / all), "done", "-" (no plan) + what it waits for */
  defenseText() {
    const items = this.ai.defensePlan?.items?.length ?? 0;
    if (!items) return '-';
    if (this.defense.done) return 'done';
    const beside = this.defenseBeside && this.defenseStep ? `, beside ${this.defenseStep}` : ''; // [AID1] beforeOpening
    return `${this.defense.index}/${items}${this.defenseWhy ? ` ${this.defenseWhy}` : ''}${beside}`;
  }

  /**
   * D3: may a tower / turret be built – the energy plan covers it? While not, Economy is asked for plants and the job
   * waits; after difficulty.power.defenseWaitSeconds (no room for plants…) it is built anyway.
   */
  #defensePowered(job, stats, now) {
    if (this.powerCovers(stats.energyUse ?? 0, now)) { job.powerSince = null; job.powerNoted = false; return true; }
    job.powerSince ??= now;
    if (now - job.powerSince < (this.ai.diff.power?.defenseWaitSeconds ?? Infinity)) {
      if (!job.powerNoted) { job.powerNoted = true; this.ai.note('defence waits for power'); }
      return false;
    }
    return true;
  }

  /** Cheapest turret this race may put on the post */
  #turretFor(post) {
    const ai = this.ai;
    const candidates = [];
    for (const id of buildableStructures(ai.race, ai.teamUnlocks)) {
      if (!structureMatches('@turret', id)) continue;
      const s = unitStats('structures', id, ai.race, ai.team);
      if (s.mountOn !== post.unitId) continue;
      if (checkRules(this.world, ai.team, ai.race, id, s)) continue;
      candidates.push({ id, cost: (s.cost?.ore ?? 0) + (s.cost?.energy ?? 0) });
    }
    candidates.sort((a, b) => a.cost - b.cost);
    return candidates[0]?.id ?? null;
  }
}

/** v4: "ore 120/250 energy 30/60" – only the resources that are short */
function missingText(eco, team, cost = {}) {
  return Object.entries(cost).filter(([r, v]) => eco.amount(team, r) < (v ?? 0))
    .map(([r, v]) => `${r} ${Math.round(eco.amount(team, r))}/${v}`).join(' ');
}

/** Best of the preferred directions for (x, z) (dot product) */
function prefScore(prefDirs, x, z) {
  let best = -Infinity;
  for (const p of prefDirs) best = Math.max(best, p.x * x + p.z * z);
  return best;
}

// [A1-5 r2] Recycled spot-search lists (no allocation per search; the AI thinks between ticks, never re-entrantly)
/** Padded placement box handed to canPlace */
const PADDED = { x: 0, z: 0, halfX: 0, halfZ: 0 };
/** [A10-base] Fallback search: candidate buildings, the ring centre and the one-builder list (recycled) */
const FALLBACK = [];
const CENTRE = { x: 0, z: 0 };
const BUILDERS = [null];
const fallbackDist = (s, anchor) => Math.hypot(s.position.x - anchor.x, s.position.z - anchor.z);
const SORT_ANCHOR = { x: 0, z: 0 };
const byFallbackDist = (a, b) => fallbackDist(a, SORT_ANCHOR) - fallbackDist(b, SORT_ANCHOR) || a.eid - b.eid;
const FALLBACK_ARGS = { id: null, n: 0 };
/** #search options of the fallback rings (near = CENTRE, builders = BUILDERS; the rest set per call) */
const FALLBACK_OPTS = { near: CENTRE, builders: BUILDERS, prefer: 'sides', keepFront: true, minRadius: 0, maxRadius: 0, gap: 0, dense: true, limit: Infinity };
/** Base angles of the ring search: { k, x, z, score } */
const BASE = [];
const byBaseScore = (a, b) => b.score - a.score || a.k - b.k; // ties: natural order (as the stable sort of a fresh list)

/**
 * The `count` base directions, best first: closest to the preferred ones, or ([no preference]) by one rng draw each
 * in k order – the same draws and order as before A1-5 r2. Returns the recycled module list.
 */
function baseAngles(count, prefDirs, rng) {
  while (BASE.length < count) BASE.push({ k: 0, x: 0, z: 0, score: 0 });
  BASE.length = count;
  for (let k = 0; k < count; k++) {
    const e = BASE[k];
    const a = (k / count) * Math.PI * 2;
    e.k = k;
    e.x = Math.cos(a);
    e.z = Math.sin(a);
    e.score = prefDirs ? prefScore(prefDirs, e.x, e.z) : rng.next();
  }
  BASE.sort(byBaseScore);
  return BASE;
}

/** Dense ring: directions x[k], z[k], their score and the visiting order (indices) */
const RING = { x: [], z: [], score: [], order: [] };
const byRingScore = (a, b) => RING.score[b] - RING.score[a] || a - b;

/**
 * [A1-5] n directions around a ring, closest to the preferred ones first; no preference: natural order from `phase`
 * (rad – [A1-5 r2] the best base angle, the dense ring started at +x every time). Fills the recycled RING.
 */
function ringAngles(n, prefDirs, phase) {
  RING.order.length = n;
  for (let k = 0; k < n; k++) {
    const a = (k / n) * Math.PI * 2 + phase;
    const x = Math.cos(a);
    const z = Math.sin(a);
    RING.x[k] = x;
    RING.z[k] = z;
    RING.score[k] = prefDirs ? prefScore(prefDirs, x, z) : 0;
    RING.order[k] = k;
  }
  if (prefDirs) RING.order.sort(byRingScore);
}

function normalize(d) {
  const len = Math.hypot(d.x, d.z) || 1;
  return { x: d.x / len, z: d.z / len };
}
