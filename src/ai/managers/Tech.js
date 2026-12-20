// Steel Men AI – [A9-F4b] advanced technology (docs/notes/a9-f4b-ai.md, docs/roadmap/05-research-t2.md ch. 4).
// Not a manager of its own (AiPlayer's list stays as it is): the managers call it through techOf(ai):
//   Economy.#wishes   → wishes(wants, now)  next tier building (DataRelay), imaging poles, detectors,
//                                           railguns, superweapon (bb.wantStructures with `near`)
//   Strategy.think    → superweapon(now)    launch at the most valuable known enemy cluster (launchSuperweapon)
//   Military.think    → evacuate(now)       own units inside an active strike circle run out of it (bb.evacuating);
//                                           idle units and workers leave a radiation zone; safeRally(point)
//   all managers      → strikeAt / dangerAt / siteInDanger / dangerNear: no order into a strike circle, no work in it
//                       or in a radiation zone ([SW1] docs/notes/sw1-w3.md; only the public warning circle is known)
// Settings: difficulty.json `tech` (missing / enabled false = nothing of this). No faction or building names: buildings
// are found by role (AiData STRUCTURE_ROLES) or from rules.research.tiers; only what Perception knows is used.
import { AI_TECH } from '../../config.js';
import { getStats, unitStats, teamRule } from '../../data/Stats.js';
import { checkRules } from '../../game/commands/buildCommands.js';
import { launchCommand } from '../../game/commands/superweaponCommands.js';
import { warningRadius } from '../../game/Superweapons.js';
import { terrainClassOf } from '../../game/TerrainTypes.js';
import { canCrossRift } from '../../game/Movement.js';
import { PRIORITY, dist, posOf, add, rotate, affordsAbove, strengthOf, isIdle, alive } from '../util.js';
import { resolveStructure, structureMatches, buildableStructures, productionLines } from '../AiData.js';

/** Structure roles that count as production buildings (DataRelay condition) */
const PRODUCTION_ROLES = ['@parts', '@assembly', '@vehicles', '@aircraft'];
const NO_STRIKES = Object.freeze([]);
/** [SW1] Commands that do not move a unit: they stay in the rate limiter while the unit runs out of a circle */
const STILL_COMMANDS = ['stance', 'behaviour'];

/**
 * [A10-tech] Is an A10 mechanism on for this AI? `cfg` = its data block: missing / enabled false = off; campaign AIs
 * (ai.campaign) only with inCampaign true – the 52 missions keep their behaviour unless the data says otherwise.
 */
export function a10Active(ai, cfg) {
  if (!cfg || cfg.enabled === false) return false;
  return !ai.campaign || cfg.inCampaign === true;
}

/** The team's TechManager (created on first use) */
export function techOf(ai) {
  ai.tech ??= new TechManager(ai);
  return ai.tech;
}

export class TechManager {
  constructor(ai) {
    this.ai = ai;
    this.maxTier = 0;          // highest research tier this team had open (a lost tier building is rebuilt urgently)
    this.evac = new Map();     // unit eid -> strike id it runs from (bb.evacuating)
    this.escapes = new Map();  // [SW1] unit eid -> { x, z, at } escape point sent (strikes)
    this.zoneLeft = new Map(); // [SW1] unit eid -> sim time of its last order out of a radiation zone
    this.released = new Map(); // [SW1] bay eid -> sim time of the last serviceRelease sent because of a strike
    this.boarders = new Map(); // [SW1] crew eid -> eid of the crewless robot it saves from a strike (#findBoarders)
    this.launchedAt = -Infinity;
    this.lookedAt = -Infinity; // [SW1] last target search without a result
    this.lastLaunch = null;    // { x, z, value, time } (status)
    this.wished = '';          // ids wished at the last think (status)
    this.evacuations = 0;
  }

  get cfg() { return this.ai.diff?.tech ?? null; }
  get own() { return this.ai.perception.own; }

  /** status(): tier, what is wished, superweapon state */
  status() {
    const sw = this.ai.world.superweapons;
    const b = sw?.buildingOf?.(this.ai.team);
    const state = b ? sw.stateOf(b)?.state ?? '-' : '-';
    return `T${this.ai.world.research?.openTier?.(this.ai.team) ?? 0} ${this.wished || '-'} sw:${state} evac:${this.evacuations}`;
  }

  // ---------- buildings ----------

  /** Pushes the tech building wishes (Economy.#wishes) */
  wishes(wants, now) {
    const cfg = this.cfg;
    const ai = this.ai;
    const bb = ai.bb;
    this.wished = '';
    const research = ai.world.research;
    if (!cfg?.enabled || !research) return;
    const open = research.openTier(ai.team);
    this.maxTier = Math.max(this.maxTier, open);
    const list = [];
    // a lost tier building (DataRelay) comes back like a lost HQ: urgent, also while defending
    this.#tierBuilding(list, open);
    // [SW1] a far threat (raiders at a remote deposit, not the base) does not stop the superweapon: an AI that defends
    // most of the game (bb.farThreat is only set by attackPlan.main) never built one
    const defending = bb.state === 'defend';
    if (bb.openingDone && !bb.econ?.hold && (!defending || bb.farThreat)) this.#superweapon(list);
    if (!bb.openingDone || bb.econ?.hold || defending) return this.#push(wants, list);
    this.#detectors(list);
    this.#turretRail(list);
    this.#watchPosts(list, now);
    this.#surplusBuildings(list);
    this.#push(wants, list);
  }

  /**
   * [A10-tech] Surplus mode (Production sets bb.surplus from armies.json surplus): one more production line at a time
   * – the first role of surplus.buildings ({ role: most owned }, data order) below its count that the team may build.
   */
  #surplusBuildings(list) {
    const ai = this.ai;
    const cfg = ai.armies?.surplus;
    if (!ai.bb.surplus || !a10Active(ai, cfg) || !cfg.buildings) return;
    for (const value in cfg.buildings) {
      const have = this.#owned(value);
      // [FP1] × the race's build time factor of what the line makes (AiData.productionLines)
      if (have >= productionLines(cfg.buildings[value], value, ai.race)) continue;
      const id = this.#buildable(value);
      if (!id) continue;
      list.push({ value: id, count: have + 1, priority: PRIORITY[cfg.buildingPriority] ?? PRIORITY.normal });
      this.#noteOnce(`surplus:${id}:${have + 1}`, `surplus: production line ${id} #${have + 1}`);
      return;
    }
  }

  #push(wants, list) {
    const max = this.cfg?.maxWishes ?? list.length;
    for (let i = 0; i < list.length && i < max; i++) wants.push(list[i]);
    this.wished = list.slice(0, max).map((w) => w.value).join(',');
  }

  /** Building id for a role / id the team may build now (rules pass), or null */
  #buildable(value) {
    const ai = this.ai;
    const id = resolveStructure(value, ai.race, ai.teamUnlocks);
    if (!id) return null;
    const rule = checkRules(ai.world, ai.team, ai.race, id, unitStats('structures', id, ai.race, ai.team));
    return rule === '' ? id : null;
  }

  #owned(value) { return this.ai.construction?.ownedCount(value) ?? 0; }

  /** The cost of `id` + `minOre` spare ore are there (no allocation after the first call per id / minOre) */
  #spare(id, minOre) {
    const ai = this.ai;
    this.spareNeed ??= new Map();
    const key = `${id}|${minOre}`;
    let need = this.spareNeed.get(key);
    if (!need) {
      const cost = unitStats('structures', id, ai.race, ai.team)?.cost ?? {};
      need = { ore: (cost.ore ?? 0) + (minOre ?? 0), energy: cost.energy ?? 0 };
      this.spareNeed.set(key, need);
    }
    return affordsAbove(ai.world.economy, ai.team, need);
  }

  /**
   * Buildings the next research tier needs (rules.research.tiers[t].requiresStructures – the advanced research
   * facility / DataRelay): once the rules allow it, with `minProducers` finished production buildings and the trucks
   * of the economy guard (the 05 doc: "2 production buildings and income"). Lost after the tier was open: urgent.
   */
  #tierBuilding(list, open) {
    const cfg = this.cfg.advancedFacility;
    const ai = this.ai;
    if (!cfg) return;
    const research = ai.world.research;
    // from tier 2: the research facility (tier 1) is Economy's (research.json plan, also when it is lost)
    for (let tier = 2; tier <= Math.max(open + 1, this.maxTier); tier++) {
      const st = research.tierStatus(ai.team, tier);
      for (const m of st.missing) {
        if (m.type !== 'structure' || this.#owned(m.id) > 0) continue;
        if (!this.#buildable(m.id)) continue; // research facility: Economy wants it; requiresTier not open yet: later
        const rebuild = tier <= this.maxTier;
        // [A10-tech] research ran dry at its tier (Research.stalledSince): the gates below must not keep the DataRelay
        // back for good (A9: Earth hard "no research for roles" from 840 s with 29 600 ore and no DataRelay – e.g. 'defend')
        const stalled = !rebuild && this.#researchStalled();
        if (!rebuild && !stalled) {
          const producers = this.own.complete.filter((s) => PRODUCTION_ROLES.some((r) => structureMatches(r, s.unitId))).length;
          if (producers < (cfg.minProducers ?? 0)) { this.#noteOnce(`tierwait:${m.id}:p`, `tier ${tier} building waits: producers ${producers}/${cfg.minProducers}`); continue; }
          if (this.own.harvesters.length < (cfg.minHarvesters ?? 0)) { this.#noteOnce(`tierwait:${m.id}:h`, `tier ${tier} building waits: trucks ${this.own.harvesters.length}/${cfg.minHarvesters}`); continue; }
          if (ai.bb.econ?.hold || ai.bb.state === 'defend') continue;
        }
        if (stalled && ai.bb.econ?.hold) continue;
        if (stalled) this.#noteOnce(`tierstall:${m.id}`, `tier ${tier} building ${m.id}: research stalled`);
        const priority = rebuild || stalled ? PRIORITY.urgent : PRIORITY[cfg.priority] ?? PRIORITY.normal;
        list.unshift({ value: m.id, count: 1, priority });
        if (!rebuild) this.#noteOnce(`tier:${m.id}`, `tier ${tier} needs ${m.id}`);
        return;
      }
    }
  }

  /** [A10-tech] Has the research manager had nothing to queue for AI_TECH.tierStall.seconds? */
  #researchStalled() {
    const ai = this.ai;
    const since = ai.researcher?.stalledSince;
    return since !== null && since !== undefined && a10Active(ai, AI_TECH.tierStall)
      && ai.now - since >= AI_TECH.tierStall.seconds;
  }

  /** The superweapon building (role @superweapon, one per team): Normal+ (tech.superweapon) and the match option on */
  #superweapon(list) {
    const cfg = this.cfg;
    const sw = this.ai.world.superweapons;
    if (!cfg.superweapon || !sw?.enabled || this.#owned('@superweapon') > 0) return;
    const id = this.#buildable('@superweapon');
    if (!id) return;
    list.push({ value: id, count: 1, priority: PRIORITY[cfg.superweaponPriority] ?? PRIORITY.high });
  }

  /**
   * Could enemies cloak? A cloaked / cloak-capable enemy was seen (Perception.cloak), or an enemy faction's exclusive
   * research changes the stealth rules (a faction built around cloaking) – no faction names.
   */
  #cloakThreat() {
    const p = this.ai.perception;
    if (p.cloakSeen(this.ai.now)) return true;
    const research = this.ai.world.research;
    const races = getStats().races ?? {};
    const defs = research?.defs ?? {};
    for (const team of p.enemyTeams) {
      const race = research?.races?.[team];
      for (const id of races[race]?.exclusive?.research ?? []) {
        if ((defs[id]?.effects ?? []).some((e) => e.type === 'rule' && String(e.path ?? '').startsWith('stealth.'))) return true;
      }
    }
    return false;
  }

  /** Detection buildings (@detector) against cloaking enemies: in front of the HQ, then at the rally point */
  #detectors(list) {
    const cfg = this.cfg.detectors;
    if (!cfg || !(cfg.max > 0) || !this.#cloakThreat()) return;
    const have = this.#owned('@detector');
    if (have >= cfg.max) return;
    const id = this.#buildable('@detector');
    if (!id || !this.#spare(id, cfg.minOre)) return;
    const anchor = this.own.anchor;
    const front = this.ai.perception.frontDir();
    const point = have === 0 ? add(anchor, front, cfg.frontDistance ?? 0) : (this.ai.bb.rally ?? anchor);
    list.push({ value: id, count: have + 1, priority: PRIORITY[cfg.priority] ?? PRIORITY.normal, near: point });
  }

  /**
   * Rail turrets (turretRail): the buildable tower with the longest ground range, when it reaches farther than the defence plan's
   * tower (@tower) – at the main approach in front of the base, the second one turned aside.
   */
  #turretRail(list) {
    const cfg = this.cfg.turretRail;
    const ai = this.ai;
    if (!cfg || !(cfg.max > 0)) return;
    const id = this.#longRangeTower();
    if (!id) return;
    const have = this.#owned(id);
    if (have >= cfg.max || !this.#buildable(id) || !this.#spare(id, cfg.minOre)) return;
    const front = rotate(ai.perception.frontDir(), (have % 2 ? -1 : 1) * Math.ceil(have / 2) * (cfg.spread ?? 0));
    list.push({ value: id, count: have + 1, priority: PRIORITY[cfg.priority] ?? PRIORITY.normal,
      near: add(this.own.anchor, front, cfg.frontDistance ?? 0) });
  }

  #longRangeTower() {
    const ai = this.ai;
    this.towerRange ??= new Map(); // id -> longest ground range (base stats: only compared, research changes nothing here)
    const range = (id) => {
      if (!this.towerRange.has(id)) {
        this.towerRange.set(id, (getStats().structures[id]?.weapons ?? [])
          .filter((w) => (w.targets ?? ['ground']).includes('ground')).reduce((m, w) => Math.max(m, w.range ?? 0), 0));
      }
      return this.towerRange.get(id);
    };
    const base = resolveStructure('@tower', ai.race, ai.teamUnlocks);
    if (!base) return null;
    let best = null;
    let bestRange = range(base);
    for (const id of buildableStructures(ai.race, ai.teamUnlocks)) {
      if (!structureMatches('@tower', id)) continue;
      const r = range(id);
      if (r > bestRange) { best = id; bestRange = r; }
    }
    return best;
  }

  /**
   * Lookout towers (towerLookout, @watchPost): on the edges of the base (left, right, front at edgeDistance), then next to the
   * deposits own trucks mine away from the base (nearest first, no super node). One at a time, up to `max`.
   */
  #watchPosts(list, now) {
    const cfg = this.cfg.towerLookout;
    const ai = this.ai;
    if (!cfg || !(cfg.max > 0) || now < (cfg.startAt ?? 0)) return;
    const have = this.#owned('@watchPost');
    if (have >= cfg.max) return;
    const id = this.#buildable('@watchPost');
    if (!id || !this.#spare(id, cfg.minOre)) return;
    const anchor = this.own.anchor;
    const front = ai.perception.frontDir();
    const edge = cfg.edgeDistance ?? 0;
    const points = [add(anchor, rotate(front, Math.PI / 2), edge), add(anchor, rotate(front, -Math.PI / 2), edge), add(anchor, front, edge)];
    const mined = [];
    for (const v of this.own.harvesters) {
      const d = v.order?.type === 'harvest' ? v.order.deposit : null;
      if (!d || d.superNode || mined.includes(d) || dist(d, anchor) < edge) continue;
      mined.push(d);
    }
    mined.sort((a, b) => dist(a, anchor) - dist(b, anchor) || a.eid - b.eid);
    for (const d of mined) points.push({ x: d.x, z: d.z });
    const point = points[have];
    if (!point) return;
    list.push({ value: id, count: have + 1, priority: PRIORITY[cfg.priority] ?? PRIORITY.low, near: point });
  }

  // ---------- superweapon launch ----------

  /**
   * Fires a ready superweapon at the most valuable known enemy cluster (Perception memory only).
   * [SW1] The real impact falls anywhere inside the warning circle, so a target counts by its distance from the centre:
   * fully up to warning radius − 2 × destruction radius (covered by most impacts), then linearly down to 0 at the edge
   * of the warning circle. Candidate centres are the known enemy buildings: units run away within the warning time, so
   * the army (tech.launch.weights.army) only helps to choose between targets – the buildings alone must reach minValue.
   * Never chosen: a circle (+ ownMargin) with an own / allied building or more than maxOwnUnits own / allied combat
   * units, and a place another strike falls on already. Nothing suitable = wait.
   * Candidates in eid order (ties keep the lower eid). Sent through commandBus (launchSuperweapon).
   */
  superweapon(now) {
    const cfg = this.cfg?.launch;
    const ai = this.ai;
    const sw = ai.world.superweapons;
    if (!cfg || !this.cfg.superweapon || !sw?.enabled) return;
    if (now - this.launchedAt < (cfg.resendSeconds ?? 0) || now - this.lookedAt < (cfg.retrySeconds ?? 0)) return;
    const b = sw.buildingOf(ai.team);
    if (!b || !sw.canLaunch(b)) return;
    const spec = b.stats?.superweapon ?? {};
    const radius = warningRadius(spec);
    if (!(radius > 0)) return;
    const full = Math.max(0, radius - 2 * (spec.radius ?? 0));
    const w = cfg.weights ?? {};
    const structureFactor = spec.structureDamageFactor ?? 1;
    const structures = getStats().structures ?? {};
    const valueOf = (m) => {
      if (!m.isStructure) return (m.strength ?? 0) * (w.army ?? 0);
      const s = structures[m.unitId];
      if (s?.placement === 'wall' || wallSegments.has(m.unitId)) return 0; // [SW1] a long wall line is no base
      const base = m.hq ? (w.hq ?? 0) : (s?.produces?.length ? (w.production ?? 0) : (w.structure ?? 0));
      return base * structureFactor;
    };
    const wallSegments = new Set();
    for (const id in structures) if (structures[id].wallSegment) wallSegments.add(structures[id].wallSegment);
    const known = ai.perception.known().sort((a, b2) => a.eid - b2.eid);
    const half = ai.world.nav?.half ?? Infinity;
    let best = null;
    let boxes = null; // own + allied building boxes, read once per search (Structure.obstacle creates an object)
    for (const c of known) {
      // threatAt: no centre inside a circle already on its way (own strikes too) – nearer than the warning radius two
      // equal circles share more than ~39 % of their area, so mostly covered targets never pass
      if (!c.isStructure || Math.abs(c.x) > half || Math.abs(c.z) > half || sw.threatAt(c.x, c.z)) continue;
      let buildings = 0;
      let value = 0;
      for (const m of known) {
        const d = dist(m, c);
        if (d >= radius) continue;
        const v = valueOf(m) * (d <= full ? 1 : (radius - d) / (radius - full));
        value += v;
        if (m.isStructure) buildings += v;
      }
      if (buildings < (cfg.minValue ?? 0) || value <= (best?.value ?? 0)) continue;
      boxes ??= [...this.own.structures, ...this.own.allyStructures].map((s) => s.obstacle);
      if (!this.#safeFor(c, radius + (cfg.ownMargin ?? 0), cfg.maxOwnUnits ?? 0, boxes)) continue;
      best = { x: c.x, z: c.z, value };
    }
    if (!best) { this.lookedAt = now; return; } // [SW1] nothing suitable: the next search after retrySeconds
    this.launchedAt = now;
    this.lastLaunch = { x: Math.round(best.x), z: Math.round(best.z), value: Math.round(best.value * 10) / 10, time: Math.round(now) };
    ai.issue(launchCommand(ai.team, b, best.x, best.z), { priority: PRIORITY.urgent, key: 'superweapon' });
    ai.note(`superweapon launched at ${this.lastLaunch.x},${this.lastLaunch.z} (value ${this.lastLaunch.value})`);
  }

  /** No own or allied building (`boxes` = their footprints) within `r` of the point, at most maxUnits own / allied combat units */
  #safeFor(p, r, maxUnits, boxes) {
    const own = this.own;
    const perception = this.ai.perception;
    for (const box of boxes) if (boxDistance(p, box) <= r) return false;
    const world = this.ai.world;
    let n = 0;
    for (const u of own.army) if (dist(u.position, p) <= r && ++n > maxUnits) return false;
    for (const list of [world.mechs, world.vehicles]) {
      for (const u of list) {
        if (!perception.isAllyTeam(u.team) || !alive(u) || dist(u.position, p) > r || !(strengthOf(u) > 0)) continue;
        if (++n > maxUnits) return false;
      }
    }
    return true;
  }

  // ---------- [SW1] dangerous places (strike circles, radiation zones) ----------

  get #strikes() { return this.cfg?.evacuate ? this.ai.world.superweapons?.activeStrikes?.() ?? NO_STRIKES : NO_STRIKES; }

  /** Radiation zones this AI avoids, those still waiting for their start included */
  get #zones() { return this.cfg?.radiation ? this.ai.world.superweapons?.activeResidues?.() ?? NO_STRIKES : NO_STRIKES; }

  /** Is there any strike circle or radiation zone now? (false = none of the tests below can hit) */
  get danger() { return this.#strikes.length > 0 || this.#zones.length > 0; }

  /** First strike circle (+ evacuate.margin + `reach`) containing the point, or null */
  strikeAt(x, z, reach = 0) { return circleAt(this.#strikes, x, z, (this.cfg?.evacuate?.margin ?? 0) + reach); }

  /** First radiation zone (+ radiation.margin + `reach`) containing the point, or null */
  zoneAt(x, z, reach = 0) { return circleAt(this.#zones, x, z, (this.cfg?.radiation?.margin ?? 0) + reach); }

  /** Does the point lie in a strike circle or a radiation zone? */
  dangerAt(x, z, reach = 0) { return Boolean(this.strikeAt(x, z, reach) ?? this.zoneAt(x, z, reach)); }

  /** Does the straight way between two points touch a strike circle or a radiation zone? (patrol legs, Garrison) */
  crossesDanger(a, b) {
    return wayHit(this.#strikes, a, b, this.cfg?.evacuate?.margin ?? 0) || wayHit(this.#zones, a, b, this.cfg?.radiation?.margin ?? 0);
  }

  /**
   * May units working at this box (building site, ore deposit: centre + half sizes) end up in danger? avoid.work covers
   * the distance a truck keeps from its work, so a site is closed whenever somebody working at it would have to leave.
   */
  siteInDanger(x, z, halfX = 0, halfZ = halfX) {
    if (!this.danger) return false;
    const work = this.cfg?.avoid?.work ?? 0;
    BOX.x = x; BOX.z = z; BOX.halfX = halfX; BOX.halfZ = halfZ;
    return boxHit(this.#strikes, BOX, (this.cfg?.evacuate?.margin ?? 0) + work)
      || boxHit(this.#zones, BOX, (this.cfg?.radiation?.margin ?? 0) + work);
  }

  structureInDanger(s) {
    if (!this.danger) return false;
    const b = s.obstacle;
    return this.siteInDanger(b.x, b.z, b.halfX, b.halfZ);
  }

  /** Does a circle / zone reach into the surroundings (radius r) of the point? (a failed spot search says nothing then) */
  dangerNear(p, r) { return this.dangerAt(p.x, p.z, r); }

  /**
   * The rally point pushed straight out of strike circles and radiation zones (avoid.rally beyond their margin): new
   * robots and the army at home do not gather there. The point itself when it is free or no way out was found.
   */
  safeRally(point) {
    const reach = this.cfg?.avoid?.rally ?? 0;
    if (!this.danger || !this.dangerAt(point.x, point.z, reach)) return point;
    const half = this.ai.world.nav?.half ?? Infinity;
    const p = { x: point.x, z: point.z };
    for (let i = 0; i < AI_TECH.escape.rallyTries; i++) {
      const strike = this.strikeAt(p.x, p.z, reach);
      const c = strike ?? this.zoneAt(p.x, p.z, reach);
      if (!c) return p;
      const a = this.#angleFrom(c, p);
      const r = c.radius + ((strike ? this.cfg.evacuate : this.cfg.radiation).margin ?? 0) + reach + 1;
      p.x = Math.max(-half, Math.min(half, c.x + Math.cos(a) * r));
      p.z = Math.max(-half, Math.min(half, c.z + Math.sin(a) * r));
    }
    return this.dangerAt(p.x, p.z) ? point : p;
  }

  /** Direction (rad) from a circle's centre to a point; at the very centre towards home */
  #angleFrom(c, p) {
    let dx = p.x - c.x;
    let dz = p.z - c.z;
    if (Math.hypot(dx, dz) < 1) {
      const home = this.own.anchor;
      dx = (home?.x ?? 0) - c.x;
      dz = (home?.z ?? 0) - c.z;
    }
    return Math.atan2(dz, dx);
  }

  // ---------- strike warning ----------

  /**
   * Own units inside an active strike circle (+ tech.evacuate.margin) run out of it: one move per side of the circle
   * (AI_TECH.escape.sectors) to a passable point beyond its edge + `extra`. They stay in bb.evacuating (the other
   * managers leave them alone) until their strike hit. Strikes of every team count (own strikes hit own units).
   * [SW1] A unit still inside that is not on its way out (order lost) gets the order again after resendSeconds; waiting
   * commands that would send it elsewhere are withdrawn. Crews that can save a robot without a crew board it instead
   * (#findBoarders). Then the radiation zones.
   */
  evacuate(now) {
    this.ai.bb.evacuating = this.evac;
    const strikes = this.#strikes;
    if (strikes.length) this.#leaveStrikes(now, strikes);
    else if (this.evac.size || this.released.size) {
      this.evac.clear();
      this.escapes.clear();
      this.released.clear();
    }
    this.#leaveZones(now);
  }

  #leaveStrikes(now, strikes) {
    const ai = this.ai;
    const cfg = this.cfg.evacuate;
    for (const [eid, id] of this.evac) {
      if (strikes.some((s) => s.id === id)) continue;
      this.evac.delete(eid);
      this.escapes.delete(eid);
    }
    const groups = new Map(); // "strike:sector" -> { circle, units }
    const own = this.own;
    let fresh = 0;
    const visit = (u) => {
      if (u.inside || u.removed || u.dead || u.destroyed) return;
      const s = this.strikeAt(u.position.x, u.position.z);
      if (!s) return;
      const sent = this.escapes.get(u.eid);
      if (sent) {
        if (now - sent.at < (cfg.resendSeconds ?? 0)) return;
        if (ai.queue.some((q) => q.cmd.type === 'move' && isEscape(sent, q.cmd.point))) return; // not sent yet (rate limiter)
        const to = u.order?.type === 'move' ? u.order.target : null;
        if (to && !circleAt(strikes, to.x, to.z, 0)) return; // on its way out (formation spots may lie within the margin)
      } else fresh++;
      this.#join(groups, s, u);
    };
    // a robot whose crew is just getting in refuses orders: next step (else it would wait for resendSeconds)
    for (const m of own.mechs) if (m.crew && !(m.boardTimer > 0)) visit(m);
    for (const v of own.vehicles) if (!v.crewless) visit(v);
    this.#findBoarders(now, strikes);
    for (const c of own.freeCrews) if (!this.boarders.has(c.eid)) visit(c);
    this.#releaseBays(now);
    this.#sendOut(groups, cfg, (u, point, circle) => {
      this.evac.set(u.eid, circle.id);
      this.escapes.set(u.eid, { x: point.x, z: point.z, at: now });
    });
    if (this.evac.size) this.#withdraw(this.evac);
    this.evacuations += fresh;
    if (fresh) ai.note(`superweapon warning: ${fresh} units run`);
  }

  /**
   * Robots serviced in a bay inside a strike circle are let out (their crews drive them away). A part being swapped
   * holds the robot (Production.check): asked again at every step until the swap is done; a robot still inside after
   * resendSeconds is let out again. Own key: a service command of Maintenance does not replace the release.
   */
  #releaseBays(now) {
    const ai = this.ai;
    for (const bay of this.own.complete) {
      if (!bay.service?.mech || !this.strikeAt(bay.position.x, bay.position.z)) continue;
      if (now - (this.released.get(bay.eid) ?? -Infinity) < (this.cfg.evacuate.resendSeconds ?? 0)) continue;
      const cmd = { type: 'serviceRelease', bay: bay.eid };
      if (!ai.world.production.check({ ...cmd, team: ai.team }).ok) continue;
      this.released.set(bay.eid, now);
      ai.issue(cmd, { priority: PRIORITY.urgent, key: `strikeRelease:${bay.eid}` });
    }
  }

  /**
   * Robots / vehicles standing without a crew in a strike circle are saved by a free crew that has the time to walk
   * there, board and drive out (evacuate.board): the crew already on its way (wherever it is; no reserve needed any
   * more), else the nearest free one in the circle within `within` with `reserveSeconds` to spare. These crews
   * (this.boarders) do not run on foot. A crew on its way that is too late runs too – or stops, when it is still
   * outside the circle. Once running, a crew is not called back.
   */
  #findBoarders(now, strikes) {
    this.boarders.clear();
    const ai = this.ai;
    const own = this.own;
    const mil = ai.military;
    const cfg = this.cfg.evacuate.board;
    if (!cfg || !mil || !own.freeCrews.length) return;
    const taken = new Set([...mil.promised.values()].map((pr) => pr.crew));
    for (const list of [own.uncrewedMechs, own.crewlessVehicles]) {
      for (const m of list) {
        if (!alive(m) || m.removed || !(m.isMech ? m.crew === null : m.crewless)) continue;
        if (!this.strikeAt(m.position.x, m.position.z)) continue;
        const promised = mil.promised.get(m.eid)?.crew;
        const going = own.freeCrews.find((c) => !c.inside && !c.dead && !this.evac.has(c.eid)
          && (c.order?.type === 'board' ? c.order.mech === m : c.eid === promised));
        if (going) {
          if (this.#boardSlack(going, m, strikes) >= 0) {
            this.boarders.set(going.eid, m.eid);
            // the order got lost (rate limiter, refused)
            if (going.order?.type !== 'board' && !ai.isQueued(`crew:${going.eid}`)) mil.sendToBoard(going, m, now, PRIORITY.urgent);
            continue;
          }
          mil.promised.delete(m.eid);
          if (!this.strikeAt(going.position.x, going.position.z)) {
            ai.issue({ type: 'stop', units: [going.eid] }, { priority: PRIORITY.urgent, key: `crew:${going.eid}` });
          }
          continue;
        }
        if (!m.canBoard) continue;
        let crew = null;
        let near = cfg.within ?? 0;
        for (const c of own.freeCrews) {
          if (c.inside || c.dead || c.order?.type === 'board' || taken.has(c.eid) || this.evac.has(c.eid) || this.boarders.has(c.eid)) continue;
          const d = dist(c.position, m.position);
          if (d > near || (crew && d === near)) continue;
          if (!this.strikeAt(c.position.x, c.position.z) || !mil.mayBoard(c, m, now)) continue;
          crew = c;
          near = d;
        }
        if (!crew || this.#boardSlack(crew, m, strikes) < (cfg.reserveSeconds ?? 0)) continue;
        this.boarders.set(crew.eid, m.eid);
        mil.sendToBoard(crew, m, now, PRIORITY.urgent);
        ai.note('superweapon warning: a crew saves a robot');
      }
    }
  }

  /** Seconds left before the impact once the crew has walked to the robot, boarded and driven it out of the circles */
  #boardSlack(crew, mech, strikes) {
    let left = Infinity;
    let way = 0;
    for (const s of strikes) {
      const depth = s.radius - dist(mech.position, s);
      if (depth <= 0) continue;
      way = Math.max(way, depth);
      left = Math.min(left, this.ai.world.superweapons.timeLeft(s));
    }
    if (left === Infinity) return left; // only within the margin: no hurry
    const walk = Math.max(0, dist(crew.position, mech.position) - (getStats().rules.crew.boardRange ?? 0));
    const board = mech.isMech ? teamRule(this.ai.team, 'crew.boardTime') : 0;
    return left - walk / speedOf(crew) - board - way / speedOf(mech);
  }

  /**
   * Idle and patrolling ground units, and trucks / builders whose work lies in the zone, leave a radiation zone (also
   * before it starts). Units with another order pass through or fight on; while the base is defended the army stays as it is.
   */
  #leaveZones(now) {
    const zones = this.#zones;
    if (!zones.length) { if (this.zoneLeft.size) this.zoneLeft.clear(); return; }
    const cfg = this.cfg.radiation;
    const own = this.own;
    const groups = new Map();
    const wave = this.ai.bb.wave;
    const attackers = wave && !wave.ended && wave.phase === 'go' ? wave.units : null; // the attack goes on
    const visit = (u) => {
      if (u.airborne || u.inside || u.removed || u.dead || u.destroyed || this.evac.has(u.eid) || attackers?.has(u.eid)) return;
      const z = this.zoneAt(u.position.x, u.position.z);
      if (!z || !this.#staysIn(u)) return;
      if (now - (this.zoneLeft.get(u.eid) ?? -Infinity) < (cfg.resendSeconds ?? 0)) return;
      this.#join(groups, z, u);
    };
    const fighting = this.ai.bb.state === 'defend';
    if (!fighting) for (const m of own.mechs) if (m.crew) visit(m);
    for (const v of own.vehicles) if (!v.crewless && !(fighting && own.combatVehicles.includes(v))) visit(v);
    for (const c of own.freeCrews) visit(c);
    if (!groups.size) return;
    this.#sendOut(groups, cfg, (u) => this.zoneLeft.set(u.eid, now));
  }

  /** Would the unit stay there: nothing to do (and not fighting), on patrol, or working at a site that is in danger? */
  #staysIn(u) {
    const o = u.order;
    if (!o) return isIdle(u);
    if (o.type === 'harvest') return this.siteInDanger(o.deposit.x, o.deposit.z, o.deposit.radius);
    if (o.type === 'build') return this.structureInDanger(o.structure);
    if (o.type === 'patrol') return true; // goes to and fro through the zone (Garrison picks other points meanwhile)
    if (o.type === 'salvage') return this.dangerAt(o.wreck.object.position.x, o.wreck.object.position.z);
    return false;
  }

  /**
   * Was the unit led out of a radiation zone and the point lies in one? Orders of posts at home (super node squad,
   * garrison, rest) must not send it back in and out again (Military.order); the attack wave is free to go.
   */
  keepsOut(u, point) {
    if (!this.zoneLeft.has(u.eid) || !this.zoneAt(point.x, point.z)) return false;
    const wave = this.ai.bb.wave;
    return !(wave && !wave.ended && wave.units.has(u.eid));
  }

  // ---------- [SW1] escape routes ----------

  /** Adds the unit to the group of its circle and side */
  #join(groups, circle, u) {
    const n = AI_TECH.escape.sectors;
    const sector = ((Math.round((this.#angleFrom(circle, u.position) / (Math.PI * 2)) * n) % n) + n) % n;
    const key = `${circle.id}:${sector}`;
    let g = groups.get(key);
    if (!g) groups.set(key, g = { circle, units: [] });
    g.units.push(u);
  }

  /**
   * One move per group to its escape point; groups with the longest way go first (the rate limiter sends equal
   * priorities in this order). `sent(unit, point, circle)` is called for every unit.
   */
  #sendOut(groups, cfg, sent) {
    const list = [...groups.values()];
    for (const g of list) {
      g.lead = null; // the unit deepest inside: its way is the longest one
      g.depth = -Infinity;
      for (const u of g.units) {
        const depth = g.circle.radius - dist(u.position, g.circle);
        if (depth > g.depth) { g.depth = depth; g.lead = u; }
      }
    }
    list.sort((a, b) => b.depth - a.depth || a.lead.eid - b.lead.eid);
    for (const g of list) {
      const reach = g.circle.radius + (cfg.margin ?? 0) + (cfg.extra ?? 0);
      const point = this.#escapePoint(g.circle, reach, g.units, g.lead);
      for (const u of g.units) sent(u, point, g.circle);
      this.ai.issue({ type: 'move', units: g.units.map((u) => u.eid), point, queued: false }, { priority: PRIORITY.urgent });
    }
  }

  /**
   * Where a group leaves a circle: `reach` from its centre in the mean direction of the group, else turned aside by
   * AI_TECH.escape steps – inside the map, outside every other circle and zone. Points in a straight free line from
   * the lead unit first, then by the planned path (at most maxPaths; the shortest wins).
   */
  #escapePoint(circle, reach, units, lead) {
    const cfg = AI_TECH.escape;
    const nav = this.ai.world.nav;
    let dx = 0;
    let dz = 0;
    for (const u of units) {
      const a = this.#angleFrom(circle, u.position);
      dx += Math.cos(a);
      dz += Math.sin(a);
    }
    const base = Math.atan2(dz, dx);
    const half = nav ? nav.half - (lead.radius ?? 0) : Infinity;
    const at = (a) => ({
      x: Math.max(-half, Math.min(half, circle.x + Math.cos(a) * reach)),
      z: Math.max(-half, Math.min(half, circle.z + Math.sin(a) * reach)),
    });
    const points = [];
    for (let k = 0; k <= cfg.steps * 2; k++) { // 0, +1, −1, +2, −2 … steps
      const turn = Math.ceil(k / 2) * (k % 2 ? 1 : -1) * cfg.stepDeg * (Math.PI / 180);
      const p = at(base + turn);
      if (!this.dangerAt(p.x, p.z)) points.push(p);
    }
    if (!points.length) return at(base);
    const ground = units.filter((u) => !u.airborne);
    if (!nav || !ground.length) return points[0];
    const walker = ground.includes(lead) ? lead : ground[0];
    const best = nav.withObstacleSnapshot(() => this.#shortestWay(nav, walker, ground, points));
    return best ?? points[0];
  }

  /** Reachable point of `points` with the shortest path for the walker (see #escapePoint), or null */
  #shortestWay(nav, walker, ground, points) {
    const cfg = AI_TECH.escape;
    let radius = 0;
    for (const u of ground) radius = Math.max(radius, u.radius ?? 0);
    const crossRift = ground.every(canCrossRift);
    const ignore = [walker];
    const shapes = nav.shapesFor(radius, ignore, crossRift, null, walker.team); // valid until the next query
    const from = posOf(walker);
    const open = points.filter((p) => nav.pointClear(p, shapes));
    const clear = new Set(open.filter((p) => nav.segmentClear(from, p, shapes)));
    const order = [...clear, ...open.filter((p) => !clear.has(p))];
    if (!order.length) order.push(...points); // all blocked: the path ends at the nearest free spot
    const opts = { radius, ignore, crossRift, team: walker.team, terrainClass: terrainClassOf(walker.stats) };
    let best = null;
    let bestLength = Infinity;
    for (let i = 0; i < order.length && i < cfg.maxPaths; i++) {
      const path = nav.findPath(from, order[i], opts);
      const goal = path.goal;
      if (this.dangerAt(goal.x, goal.z)) continue; // unreachable: the path ends inside
      let length = 0;
      let last = from;
      for (const w of path.waypoints) { length += dist(last, w); last = w; }
      length += dist(last, goal);
      if (length < bestLength) { best = { x: goal.x, z: goal.z }; bestLength = length; }
      if (length <= dist(from, goal) * cfg.goodDetour) break;
    }
    return best;
  }

  /** Takes escaping units out of the commands still waiting in the rate limiter (a command without units is dropped) */
  #withdraw(eids) {
    const ai = this.ai;
    const dropped = [];
    const moves = this.escapes;
    ai.queue = ai.queue.filter((q) => {
      const { cmd } = q;
      const key = cmd.units ? 'units' : cmd.builders ? 'builders' : null;
      if (!key || STILL_COMMANDS.includes(cmd.type) || !cmd[key].some((eid) => eids.has(eid))) return true;
      if (cmd.type === 'move' && cmd[key].every((eid) => isEscape(moves.get(eid), cmd.point))) return true;
      const left = cmd[key].filter((eid) => !eids.has(eid));
      if (left.length) { cmd[key] = left; return true; }
      dropped.push(q);
      return false;
    });
    for (const q of dropped) q.onDrop?.();
  }

  // ---------- helpers ----------

  /** Logs a text once per key (aiReport log) */
  #noteOnce(key, text) {
    this.noted ??= new Set();
    if (this.noted.has(key)) return;
    this.noted.add(key);
    this.ai.note(text);
  }
}

const BOX = { x: 0, z: 0, halfX: 0, halfZ: 0 }; // recycled box of siteInDanger

/** [SW1] Move speed (u/s) of a unit; 0 = it cannot drive (a way / 0 = Infinity seconds) */
const speedOf = (u) => u.stats?.mobility?.moveSpeed ?? 0;

/** [SW1] Does the straight way a → b touch a circle of the list (+ margin)? */
function wayHit(list, a, b, margin) {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const len2 = dx * dx + dz * dz;
  for (const c of list) {
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((c.x - a.x) * dx + (c.z - a.z) * dz) / len2)) : 0;
    if (Math.hypot(a.x + dx * t - c.x, a.z + dz * t - c.z) <= c.radius + margin) return true;
  }
  return false;
}

/** [SW1] First circle { x, z, radius } of the list (+ margin) containing the point, or null */
function circleAt(list, x, z, margin) {
  for (const c of list) if (Math.hypot(x - c.x, z - c.z) <= c.radius + margin) return c;
  return null;
}

/** [SW1] Does a circle of the list (+ margin) touch the box { x, z, halfX, halfZ }? */
function boxHit(list, box, margin) {
  for (const c of list) if (boxDistance(c, box) <= c.radius + margin) return true;
  return false;
}

/** [SW1] Distance (XZ) from a point to a box { x, z, halfX, halfZ } (0 inside) */
function boxDistance(p, box) {
  return Math.hypot(Math.max(0, Math.abs(p.x - box.x) - box.halfX), Math.max(0, Math.abs(p.z - box.z) - box.halfZ));
}

/** [SW1] Is `point` the escape point sent ({ x, z, at }; undefined = none)? */
const isEscape = (sent, point) => Boolean(sent && point) && sent.x === point.x && sent.z === point.z;

/** [A9-F4b] Structure roles Construction places behind the HQ (superweapon) */
export const TECH_BACK_ROLES = ['superweapon'];
