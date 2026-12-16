// STEEL MEN: Crew - the Steelfront bots' strategy (block C130): role, mode and purchases of one bot. MechBrain (the fight:
// perception, aim, fire, walking) owns one MobaPlan per bot in a Steelfront match (this.moba) and asks it every tick where
// to walk; the plan never fires or aims itself. Deterministic (no rng, no clock), no three.js / DOM, no allocation per tick
// (a walking field of src/ai/mobaNav.js is built once per goal cell, the first time a bot needs it). The rules are data:
// data/steelfront.json `bots` (handed over by steelfrontShop.js createShop as sim.steelfrontBots).
//
// Why a plan object inside MechBrain (and not a MechBrain subclass): MechBrain.js creates the brains, so a subclass module
// would import it back (a cycle, like PracticeBrain avoids with a factory); and every fight rule of the Steelfront bots
// (targets, aim, fire, cover, the C123-C126 lane walk) stays the one MechBrain already has - the plan only adds the
// strategy layer on top (where to be, what to buy), the parts of MechBrain it touches are marked [C130].
//
// Role (start of the match, bots.roles by the mech's place in its team): a lane (index of world.steelfront.lanes) or the
// jungle. Modes (re-planned every bots.planSeconds x difficulty planShare, staggered over the bots):
//   LANE    - MechBrain's lane walk with the wave (C124), last hits on tanks, never the nearest body of an uncovered tower
//   JUNGLE  - the camp it can handle (kit tier sum vs bots.jungle.kitSum), own side first, then the nearest by walking steps
//   BOSS    - its team has enough bots with the kit for a standing boss: rally on the common path, fight at the den
//   DEFEND  - an own generator / exposed main building under attack: the nearest bots of the team go back
//   RECALL  - low HP or money for the next part: back to a free assembly zone (repair + purchases, C126 shopWays)
// Tower safety works in every mode (towerSafety): inside an uncovered enemy tower's range + margin = walk out.
//
// MechBrain hooks (all [C130]): think -> tick() (sets brain.forced / forcedX / forcedZ, forcedStatic); decide -> searchGoal()
// (the goal without a target in JUNGLE / BOSS / DEFEND); perceive -> skipTarget(), structureAllowed(), vehicleShare2(),
// monster targets (MON_REF + pool slot, monsterBody()); move -> routeTo() (grid way to a static goal behind walls).

import { SF_KIND, coreExposed, structuresStanding } from '../sim/steelfront.js';
import { JUNGLE_KIND } from '../sim/steelfrontJungle.js';
import { botShopPlan, BOT_PREFER, kitTiers, zoneOf, freeZoneFor, sustainedDps, pickItem, SHOP_SLOTS, SHOP_SECTIONS }
  from '../sim/steelfrontShop.js';
import { monsterAimY } from '../sim/monsterRef.js';
import { TEAM, WEAPON_KIND } from '../sim/world.js';
import { STEELFRONT_AI, STEELFRONT_NAV } from '../config.js';
import { mobaNav, navCarrot, navSteps, lineFree, navPrepare, navFreeze, navPrepareLane, navLaneCarrot } from './mobaNav.js';

/** Modes of a Steelfront bot (MobaPlan.mode; tests read it) */
export const MOBA_MODE = Object.freeze({ LANE: 0, JUNGLE: 1, BOSS: 2, DEFEND: 3, RECALL: 4 });
/** MechBrain target reference of a jungle monster: MON_REF + pool slot (above SF_REF: no lock, missiles fly straight) */
export const MON_REF = 1 << STEELFRONT_AI.monsterRefShift;
/** Role value of a jungler (else the lane index) */
export const JUNGLE_ROLE = -1;
const BOSS_PHASE = Object.freeze({ GATHER: 0, FIGHT: 1 });
const NONE = -1;
const EPS = 1e-6;
const SIDES = 2;           // camp ordering: own side first (key 0) before the other side (key 1)
const TIER_BITS = 8;       // tiers 0..7 fit the purchase plan's bit masks (the catalog has 0..3)
// [C130 round 2] tuning values in src/config/steelfront.js STEELFRONT_AI (arrivedShare, idleHoldShare, planFallbackSeconds)
const ARRIVED_SHARE = STEELFRONT_AI.arrivedShare;
const IDLE_HOLD_SHARE = STEELFRONT_AI.idleHoldShare;
const PLAN_FALLBACK_SECONDS = STEELFRONT_AI.planFallbackSeconds;

// ---------------------------------------------------------------------------------------------------------------- data

const prepared = new WeakMap();   // sim -> prepared bots data (once per simulation)

const num = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const slotIndexOf = Object.freeze(Object.fromEntries(SHOP_SLOTS.map((s, k) => [s, k])));
const PREFER_OF = Object.freeze({ price: BOT_PREFER.PRICE, reach: BOT_PREFER.REACH, hp: BOT_PREFER.HP });

/** A shop plan of botShopPlan from bots.shop for one role ('lane' / 'jungle') */
function shopPlan(S, role) {
  const order = (S?.order?.[role] ?? SHOP_SLOTS).map((s) => slotIndexOf[s]).filter((k) => k >= 0);
  const tiers = new Uint8Array(SHOP_SECTIONS.length);
  for (let k = 0; k < SHOP_SECTIONS.length; k++) {
    const list = S?.tiers?.[SHOP_SECTIONS[k]];
    if (Array.isArray(list)) for (const t of list) if (t >= 0 && t < TIER_BITS) tiers[k] |= 1 << t;
  }
  return { order: Int8Array.from(order), tiers, saveFirst: S?.saveFirst === true,
    prefer: PREFER_OF[S?.prefer?.[role]] ?? BOT_PREFER.PRICE, rangedArms: S?.rangedArms === true, ignoreMoney: false };
}

/**
 * The bots' rules of sim (data/steelfront.json `bots`, sim.steelfrontBots) with the difficulty's shares applied; null =
 * no bots data (MechBrain then plays the C126 bots). Built once per simulation.
 */
export function prepareBots(sim) {
  if (prepared.has(sim)) return prepared.get(sim);
  const B = sim.steelfrontBots;
  let P = null;
  if (B && typeof B === 'object') {
    const D = B.difficulty?.[sim.world.difficulty?.id] ?? {};
    const L = B.lane ?? {};
    const R = B.repair ?? {};
    const J = B.jungle ?? {};
    const O = B.boss ?? {};
    const S = B.shop ?? {};
    const F = B.defense ?? {};
    const bossTier = (t) => (O[t] ? { kitSum: num(O[t].kitSum, 0), mechs: Math.max(1, num(O[t].mechs, 1)),
      refDamageMul: Math.max(EPS, num(O[t].refDamageMul, 1)), dpsSeconds: num(O[t].dpsSeconds, 0) } : null);
    P = {
      roles: Array.isArray(B.roles) ? B.roles.slice() : [],
      planSeconds: Math.max(EPS, num(B.planSeconds, PLAN_FALLBACK_SECONDS) * num(D.planShare, 1)),
      lane: { towerMargin: num(L.towerMargin, 0) * num(D.towerMarginShare, 1), tankCover: Math.max(1, num(L.tankCover, 1)),
        coverGap: num(L.coverGap, 0), retreatExtra: num(L.retreatExtra, 0), lastHitShots: num(L.lastHitShots, 1),
        lastHitShare: num(D.lastHitShare, num(L.lastHitShare, 1)), lowHpShare: num(L.lowHpShare, 1),
        behindWave: Math.max(0, num(L.behindWave, 0)) },   // [round 5] m behind its foremost own tank (MechBrain.keepWithWave)
      repair: { recallHpShare: num(R.recallHpShare, 0), leaveHpShare: num(R.leaveHpShare, 1), maxSeconds: num(R.maxSeconds, 0) },
      jungle: { kitSum: J.kitSum ?? {}, ownSideFirst: J.ownSideFirst !== false, holdRadius: num(J.holdRadius, 0),
        fallbackLane: J.fallbackLane ?? null, monsterShare: num(J.monsterShare, 1),
        engageRadius: num(J.engageRadius, Infinity) },
      boss: { tiers: [null, bossTier('1'), bossTier('2')], gatherDistance: num(O.gatherDistance, 0),
        gatherRadius: num(O.gatherRadius, 0), gatherSeconds: num(O.gatherSeconds, 0), holdRadius: num(O.holdRadius, 0),
        retreatHpShare: num(O.retreatHpShare, 0), abortShare: num(O.abortShare, 0), maxMechs: Math.max(1, num(O.maxMechs, 4)),
        cooldownSeconds: num(O.cooldownSeconds, 0) },
      shop: { lane: shopPlan(S, 'lane'), jungle: shopPlan(S, 'jungle'), recallMinTier: num(S.recallMinTier, 0),
        recallMinSeconds: num(S.recallMinSeconds, 0) },
      defense: { hitSeconds: num(F.hitSeconds, 0), mechs: Math.max(0, num(F.mechs, 0)), radius: num(F.radius, 0) },
    };
  }
  prepared.set(sim, P);
  if (P) prepareNav(sim, P);
  return P;
}

/**
 * [round 2, review C130] Every fixed goal's walking field now (match start), then the grid is frozen: camps and dens, the
 * dens' rally points, assembly zones, structures (DEFEND / lane goals). Only here: a world shares its grid across sims.
 */
function prepareNav(sim, P) {
  const nav = mobaNav(sim);
  if (nav.frozen) return;
  const J = sim.jungle;
  if (J) {
    for (const e of J.camps) {
      navPrepare(nav, e.x, e.z);
      if (e.kind === JUNGLE_KIND.BOSS) { rallyOf(e, P.boss.gatherDistance, scratchPt); navPrepare(nav, scratchPt.x, scratchPt.z); }
    }
  }
  if (sim.shop) for (const z of sim.shop.zones) navPrepare(nav, z.x, z.z);
  for (const s of sim.steelfront.list) navPrepare(nav, s.x, s.z);
  // [round 4] lane points (MechBrain.laneGoal): both ends (from the bunker / the zones to the lane start - QA round 3:
  // the top / bottom lane bots never left the bunker area, no field for the lane's first point = a straight walk into the
  // bunker's walls) and every point whose leg from / to a neighbour is not a free line
  for (const L of sim.world.steelfront.lanes) {
    const pts = L.points;
    for (let k = 0; k < pts.length; k++) {
      const p = pts[k];
      const end = k === 0 || k === pts.length - 1;
      const prevBlocked = k > 0 && !lineFree(nav, pts[k - 1].x, pts[k - 1].z, p.x, p.z);
      const nextBlocked = k < pts.length - 1 && !lineFree(nav, p.x, p.z, pts[k + 1].x, pts[k + 1].z);
      if (end || prevBlocked || nextBlocked) navPrepare(nav, p.x, p.z);
    }
  }
  // [round 5] a field back onto every lane (a goal without its own field, a stall: mobaPlan.routeTo)
  const lanes = sim.world.steelfront.lanes;
  for (let l = 0; l < lanes.length; l++) navPrepareLane(nav, l, lanes[l].points);
  navFreeze(nav);
}

/** Rally point of a den: gatherDistance m from it towards the map centre (the common path) -> out */
function rallyOf(e, gatherDistance, out) {
  const d = Math.sqrt(e.x * e.x + e.z * e.z);
  const k = d > EPS ? Math.min(1, gatherDistance / d) : 0;
  out.x = e.x - e.x * k;
  out.z = e.z - e.z * k;
  return out;
}
const scratchPt = { x: 0, z: 0 };

/** Role of a mech: the k-th of its team (roster order) takes roles[k]; a lane index or JUNGLE_ROLE */
export function roleOf(sim, mech, P) {
  const W = sim.world.steelfront;
  const lanes = W.lanes.length;
  let k = 0;
  for (let i = 0; i < sim.mechs.length && sim.mechs[i] !== mech; i++) if (sim.mechs[i].team === mech.team) k++;
  const id = P.roles.length > 0 ? P.roles[k % P.roles.length] : null;
  if (id === 'jungle') return sim.jungle ? JUNGLE_ROLE : laneIndex(W, P.jungle.fallbackLane, k);
  return laneIndex(W, id, k);
}

function laneIndex(W, id, k) {
  const n = W.lanes.length;
  if (n === 0) return 0;
  const i = typeof id === 'string' ? W.laneIndex?.[id] : undefined;
  return Number.isInteger(i) && i >= 0 && i < n ? i : k % n;
}

/** Sustained DPS of a mech's working arms (boss decision) */
function mechDps(m) {
  let s = 0;
  for (let a = 0; a < m.arms.length; a++) {
    const arm = m.arms[a];
    if (arm.alive && m.partHp[arm.mount.part] > 0) s += sustainedDps(arm.weapon);
  }
  return s;
}

const hpShareOf = (m) => (m.def.maxHp > 0 ? m.hp / m.def.maxHp : 1);
const dist2 = (ax, az, bx, bz) => (ax - bx) * (ax - bx) + (az - bz) * (az - bz);

// ---------------------------------------------------------------------------------------------------------------- plan

export class MobaPlan {
  /** null-safe factory: a plan only in a Steelfront match with bots data */
  static create(sim, mech) {
    if (!sim.steelfront) return null;
    const P = prepareBots(sim);
    return P ? new MobaPlan(sim, mech, P) : null;
  }

  constructor(sim, mech, P) {
    this.mech = mech;
    this.P = P;
    this.nav = mobaNav(sim);
    this.role = roleOf(sim, mech, P);
    this.homeLane = this.role >= 0 ? this.role : laneIndex(sim.world.steelfront, P.jungle.fallbackLane, 0);
    this.buy = this.role === JUNGLE_ROLE ? P.shop.jungle : P.shop.lane;   // botShopPlan plan of its role
    const list = sim.steelfront.list;
    this.cover = new Float64Array(list.length);   // enemy towers: distance of the nearest covering own tank (Infinity none)
    this.kit = { min: 0, sum: 0 };
    this.carrot = { x: 0, z: 0, steps: 0 };
    this.rallyPt = { x: 0, z: 0 };   // BOSS: the rally point of its den (rally)
    // camp side (map `side` of world.steelfront.jungle by id; -1 unknown) - own side first
    const J = sim.jungle;
    this.campSide = new Int8Array(J ? J.camps.length : 0).fill(NONE);
    if (J) {
      const raw = sim.world.steelfront.jungle;
      for (let k = 0; k < J.camps.length; k++) {
        const src = raw.find((p) => p.id === J.camps[k].id);
        this.campSide[k] = Number.isInteger(src?.side) ? src.side : NONE;
      }
    }
    // monster target stand-in (MechBrain reads x, z, alive, team, def.aimY, alt, prevX / prevZ, radius)
    this.proxy = { x: 0, z: 0, alive: false, team: TEAM.MONSTERS, def: { aimY: 0 }, alt: 0, prevX: 0, prevZ: 0, radius: 0,
      hp: 0, maxHp: 0 };
    this.monId = 0;
    this.reset(sim);
  }

  /** After every lift ride (and the round start): back to its role */
  reset(sim) {
    this.mode = MOBA_MODE.LANE;
    this.place = NONE;           // JUNGLE / BOSS: jungle place; DEFEND: structure index
    this.phase = BOSS_PHASE.GATHER;
    this.modeTime = 0;           // s in the current mode
    this.zoneTime = 0;           // RECALL: s inside the zone
    this.lane = this.homeLane;
    this.planTimer = this.P.planSeconds * ((this.mech.index % STEELFRONT_AI.planStagger) / STEELFRONT_AI.planStagger);
    this.shopAgo = 0;            // s since the last assembly visit (a lift ride ends in one)
    this.bossCool = 0;           // s until the next boss try (after an aborted one)
    this.danger = NONE;          // enemy tower it walks out of (towerSafety)
    this.forcedStatic = false;   // brain.forced points at a fixed place this tick (grid way allowed)
    this.routeGX = NaN; this.routeGZ = NaN; this.routeAge = 0; this.routeBlocked = false;
    this.routeBest = Infinity; this.routeStall = 0; this.routeOff = 0;   // [round 4] stall fallback (routeTo)
    this.bestHit = 0; this.range = 0; this.hp = 1;
    this.cover.fill(Infinity);
    this.monId = 0;
  }

  hash(add) {
    add(this.role); add(this.mode); add(this.place); add(this.phase); add(this.modeTime); add(this.zoneTime);
    add(this.lane); add(this.planTimer); add(this.shopAgo); add(this.bossCool); add(this.danger);
    add(this.routeBlocked ? 1 : 0); add(this.routeAge); add(this.monId);
    add(this.routeStall); add(this.routeOff); add(Number.isFinite(this.routeBest) ? this.routeBest : -1);
    if (this.danger >= 0) add(this.cover[this.danger]);
  }

  // -------------------------------------------------------------------------------------------------------- per tick

  /** Every tick of a living bot (MechBrain.think, after bunkerWays): plan, assembly visit, the mode's way, tower safety */
  tick(sim, B, cmd, dt) {
    this.modeTime += dt;
    this.shopAgo += dt;
    if (this.bossCool > 0) this.bossCool -= dt;
    this.routeAge += dt;
    this.planTimer -= dt;
    if (this.planTimer <= 0) {
      this.planTimer += this.P.planSeconds;
      this.plan(sim, B);
    }
    this.forcedStatic = false;
    // C126: the assembly visit (after a ride, or a recall arrived) buys with the role's plan
    if (B.sf.shopping && !B.forced) {
      B.shopWays(sim, cmd, dt);
      this.shopAgo = 0;
      if (B.forced) this.forcedStatic = this.mode === MOBA_MODE.RECALL;   // only a recall walks the grid way to the zone
    }
    if (!B.forced) this.travel(sim, B, dt);
    this.towerSafety(sim, B);
    if (B.sf.lane !== this.lane) { B.sf.lane = this.lane; B.sf.wp = 0; }   // [round 2] a new lane (laneFor): from its own end
  }

  /** The way of the current mode (sets brain.forced to a fixed place) */
  travel(sim, B, dt) {
    const m = this.mech;
    switch (this.mode) {
      case MOBA_MODE.RECALL: {
        const S = sim.shop;
        const z = S ? freeZoneFor(sim, m.index, m.x, m.z) : NONE;
        // no free zone, or the way back took too long (blocked): back to the role (the next lift ride shops anyway)
        if (z < 0 || (this.zoneTime === 0 && this.modeTime > STEELFRONT_AI.recallMaxSeconds)) {
          this.setMode(MOBA_MODE.LANE, NONE); this.planTimer = 0; return;
        }
        if (zoneOf(sim, m.index) >= 0) {
          if (this.zoneTime === 0) {   // arrived: purchases (C126) from the next tick on
            B.sf.shopping = true; B.sf.shopTime = 0; B.sf.shopTries = 0; B.sf.shopZone = z;
          }
          this.zoneTime += dt;
          const done = this.hp >= this.P.repair.leaveHpShare || this.zoneTime >= this.P.repair.maxSeconds;
          if (done && !B.sf.shopping) { this.setMode(MOBA_MODE.LANE, NONE); this.planTimer = 0; return; }
        }
        this.force(B, S.zones[z].x, S.zones[z].z, true);
        return;
      }
      case MOBA_MODE.JUNGLE: {
        const e = sim.jungle.camps[this.place];
        if (sim.jungle.up[this.place] === 0) { this.planTimer = 0; return; }   // cleared: plan the next one now
        if (dist2(m.x, m.z, e.x, e.z) > this.P.jungle.holdRadius * this.P.jungle.holdRadius) this.force(B, e.x, e.z, true);
        return;
      }
      case MOBA_MODE.BOSS: {
        const e = sim.jungle.camps[this.place];
        const O = this.P.boss;
        if (this.phase === BOSS_PHASE.GATHER) {
          this.rally(sim, e);
          const r = O.gatherRadius * ARRIVED_SHARE;
          if (dist2(m.x, m.z, this.rallyPt.x, this.rallyPt.z) > r * r) this.force(B, this.rallyPt.x, this.rallyPt.z, true);
        } else if (dist2(m.x, m.z, e.x, e.z) > O.holdRadius * O.holdRadius
          || (!(B.visible && B.target >= MON_REF)
            && dist2(m.x, m.z, e.x, e.z) > (O.holdRadius * IDLE_HOLD_SHARE) * (O.holdRadius * IDLE_HOLD_SHARE))) {
          this.force(B, e.x, e.z, true);
        }
        return;
      }
      case MOBA_MODE.DEFEND: {
        const s = sim.steelfront.list[this.place];
        const r = this.P.defense.radius * ARRIVED_SHARE;
        if (!B.visible && dist2(m.x, m.z, s.x, s.z) > r * r) this.force(B, s.x, s.z, true);
        return;
      }
      default: return;
    }
  }

  force(B, x, z, fixed) {
    B.forced = true; B.forcedX = x; B.forcedZ = z;
    this.forcedStatic = fixed;
  }

  /** Rally point of a den: gatherDistance m from it towards the map centre (the common path) -> this.rallyPt */
  rally(sim, e) { rallyOf(e, this.P.boss.gatherDistance, this.rallyPt); }

  /**
   * Inside an enemy tower's range + towerMargin while it is not covered (fewer than tankCover own tanks in its range, or
   * the nearest of them not coverGap m nearer to the tower): walk straight out (range + margin + retreatExtra).
   */
  towerSafety(sim, B) {
    const m = this.mech;
    const L = this.P.lane;
    const list = sim.steelfront.list;
    const r = sim.steelfront.towerRange + L.towerMargin;
    this.danger = NONE;
    let worst = Infinity;
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      if (!s.alive || s.team === m.team || s.kind !== SF_KIND.TOWER) continue;
      const d2 = dist2(m.x, m.z, s.x, s.z);
      if (d2 >= r * r || d2 >= worst) continue;
      const d = Math.sqrt(d2);
      if (d > this.cover[i] + L.coverGap) continue;   // its own tanks stand nearer: the tower shoots them
      worst = d2; this.danger = i;
    }
    if (this.danger < 0) return;
    const s = list[this.danger];
    const d = Math.sqrt(worst);
    const out = r + L.retreatExtra;
    const ux = d > EPS ? (m.x - s.x) / d : 0, uz = d > EPS ? (m.z - s.z) / d : 1;
    const lim = sim.world.arena.half - sim.rules.mech.radius;
    this.force(B, Math.max(-lim, Math.min(lim, s.x + ux * out)), Math.max(-lim, Math.min(lim, s.z + uz * out)), false);
  }

  // -------------------------------------------------------------------------------------------------------- plan

  /**
   * [round 2, brief: the role may change when a lane falls] The role's lane (jungler: its fallback lane), unless that lane
   * is dead - no standing structure of either team on it (own ones lost, the enemy's taken): then the lane with the most
   * standing enemy structures (ties: the lower index). A lane with enemy structures left is pushed on, never left.
   */
  laneFor(sim) {
    const own = this.role >= 0 ? this.role : this.homeLane;
    const team = this.mech.team, foe = 1 - team;
    if (structuresStanding(sim, team, own) > 0 || structuresStanding(sim, foe, own) > 0) return own;
    const n = sim.world.steelfront.lanes.length;
    let best = own, most = 0;
    for (let l = 0; l < n; l++) {
      const k = structuresStanding(sim, foe, l);
      if (k > most) { most = k; best = l; }
    }
    return best;
  }

  setMode(mode, place) {
    if (mode !== this.mode || place !== this.place) { this.modeTime = 0; this.zoneTime = 0; this.phase = BOSS_PHASE.GATHER; }
    this.mode = mode; this.place = place;
  }

  /** Every planSeconds: what it knows of itself, the towers' cover, then the mode (priorities in the header) */
  plan(sim, B) {
    const m = this.mech;
    kitTiers(sim, m.index, this.kit);
    this.hp = hpShareOf(m);
    this.weaponsOf(m);
    this.updateCover(sim);
    this.lane = this.laneFor(sim);
    const P = this.P;
    if (this.mode === MOBA_MODE.RECALL) return;   // ends in travel (repaired / bought)
    if (sim.shop && this.hp < P.repair.recallHpShare) { this.setMode(MOBA_MODE.RECALL, NONE); return; }
    const d = this.defendTarget(sim);
    if (d >= 0) { this.setMode(MOBA_MODE.DEFEND, d); return; }
    if (this.mode === MOBA_MODE.BOSS && this.bossGoesOn(sim)) return;
    const k = this.bossPick(sim);
    if (k >= 0) { this.setMode(MOBA_MODE.BOSS, k); return; }
    if (this.recallForMoney(sim, B)) { this.setMode(MOBA_MODE.RECALL, NONE); return; }
    if (this.role === JUNGLE_ROLE) {
      const c = this.mode === MOBA_MODE.JUNGLE && sim.jungle.up[this.place] === 1 ? this.place : this.pickCamp(sim);
      if (c >= 0) { this.setMode(MOBA_MODE.JUNGLE, c); return; }
    }
    this.setMode(MOBA_MODE.LANE, NONE);
  }

  /** Strongest single hit (last hits) and longest range of its working arms */
  weaponsOf(m) {
    let hit = 0, range = 0;
    for (let a = 0; a < m.arms.length; a++) {
      const arm = m.arms[a];
      if (!arm.alive) continue;
      const w = arm.weapon;
      if (w.kind === WEAPON_KIND.melee) continue;
      // a beam (dps) counts its damage of one second as a hit
      hit = Math.max(hit, w.dps > 0 ? w.dps : w.damage);
      range = Math.max(range, w.range);
    }
    this.bestHit = hit; this.range = range;
  }

  /** Per enemy standing tower: distance to it of the nearest own tank when >= tankCover own tanks are in its range */
  updateCover(sim) {
    const m = this.mech;
    const list = sim.steelfront.list;
    const vs = sim.vehicles;
    const range = sim.steelfront.towerRange;
    const r2 = range * range;
    const need = this.P.lane.tankCover;
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      this.cover[i] = Infinity;
      if (!s.alive || s.team === m.team || s.kind !== SF_KIND.TOWER || !vs) continue;
      let n = 0, best = r2;
      for (let k = 0; k < vs.list.length; k++) {
        const v = vs.list[k];
        if (!v.alive || v.offstage || v.team !== m.team) continue;
        const d = dist2(v.x, v.z, s.x, s.z);
        if (d > r2) continue;
        n++;
        if (d < best) best = d;
      }
      if (n >= need) this.cover[i] = Math.sqrt(best);
    }
  }

  /** An own generator (or the exposed main building) under attack that calls this bot (one of the nearest); -1 none */
  defendTarget(sim) {
    const F = this.P.defense;
    if (F.mechs <= 0) return NONE;
    const m = this.mech;
    const list = sim.steelfront.list;
    const hitTicks = F.hitSeconds * sim.hz;
    let pick = NONE, pickD = Infinity;
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      if (!s.alive || s.team !== m.team) continue;
      if (s.kind !== SF_KIND.GENERATOR && !(s.kind === SF_KIND.CORE && coreExposed(sim, m.team))) continue;
      if (s.hitTick < 0 || sim.tick - s.hitTick > hitTicks) continue;
      if (!this.enemyNear(sim, s.x, s.z, F.radius)) continue;
      const d = dist2(m.x, m.z, s.x, s.z);
      if (d >= pickD || !this.amongNearest(sim, s.x, s.z, d, F.mechs)) continue;
      pick = i; pickD = d;
    }
    // keep defending the same structure while it stays threatened (one tick without a fresh hit ends nothing)
    if (pick < 0 && this.mode === MOBA_MODE.DEFEND) {
      const s = list[this.place];
      if (s.alive && sim.tick - s.hitTick <= hitTicks && this.enemyNear(sim, s.x, s.z, F.radius)) return this.place;
    }
    return pick;
  }

  enemyNear(sim, x, z, r) {
    const r2 = r * r;
    const team = this.mech.team;
    for (let i = 0; i < sim.mechs.length; i++) {
      const o = sim.mechs[i];
      if (o.alive && o.team !== team && dist2(o.x, o.z, x, z) <= r2) return true;
    }
    const vs = sim.vehicles;
    if (vs) {
      for (let k = 0; k < vs.list.length; k++) {
        const v = vs.list[k];
        if (v.alive && !v.offstage && v.team !== team && dist2(v.x, v.z, x, z) <= r2) return true;
      }
    }
    return false;
  }

  /** Is this bot among the n nearest living bots of its team to (x, z) (its squared distance d; ties: lower index first) */
  amongNearest(sim, x, z, d, n) {
    const m = this.mech;
    let closer = 0;
    for (let j = 0; j < sim.mechs.length; j++) {
      const o = sim.mechs[j];
      if (o === m || !o.alive || o.team !== m.team || !sim.brains?.[j]?.moba) continue;
      const dj = dist2(o.x, o.z, x, z);
      if (dj < d || (dj === d && j < m.index)) closer++;
    }
    return closer < n;
  }

  /** Needed bots for boss place k (data mechs x the boss's damageMul / refDamageMul) */
  bossNeed(e) {
    const T = this.P.boss.tiers[e.tier];
    if (!T) return 0;
    return Math.max(1, Math.min(this.P.boss.maxMechs, Math.ceil((T.mechs * e.damageMul) / T.refDamageMul - EPS)));
  }

  /** Is mech j a bot of this team fit for boss tier T (kit, HP) */
  fitFor(sim, j, T) {
    const o = sim.mechs[j];
    if (!o.alive || o.team !== this.mech.team || !sim.brains?.[j]?.moba) return false;
    if (hpShareOf(o) < this.P.boss.retreatHpShare) return false;
    return kitTiers(sim, j, scratchKit).sum >= T.kitSum;
  }

  /** A standing boss this team can take now (enough fit bots, their DPS x dpsSeconds >= its HP); -1 none */
  bossPick(sim) {
    const J = sim.jungle;
    if (!J || this.bossCool > 0 || !sim.shop) return NONE;
    for (let k = 0; k < J.camps.length; k++) {
      const e = J.camps[k];
      if (e.kind !== JUNGLE_KIND.BOSS || J.up[k] !== 1) continue;
      const T = this.P.boss.tiers[e.tier];
      if (!T || this.kit.sum < T.kitSum || this.hp < this.P.boss.retreatHpShare) continue;
      const mon = sim.monsters.list[J.slot[e.first]];
      if (!mon || !mon.alive) continue;
      let n = 0, dps = 0;
      for (let j = 0; j < sim.mechs.length; j++) {
        if (!this.fitFor(sim, j, T)) continue;
        n++; dps += mechDps(sim.mechs[j]);
      }
      if (n >= this.bossNeed(e) && dps * T.dpsSeconds >= mon.hp) return k;
    }
    return NONE;
  }

  /** In a boss try: true = go on (gather -> fight); false = it ended (boss down, too few left, own HP low) */
  bossGoesOn(sim) {
    const J = sim.jungle;
    const k = this.place;
    const e = J.camps[k];
    const O = this.P.boss;
    if (J.up[k] !== 1) return false;   // killed (or gone): back to the role
    if (this.hp < O.retreatHpShare) { this.setMode(MOBA_MODE.RECALL, NONE); return true; }
    const need = this.bossNeed(e);
    // team mates in this try (bots in BOSS mode on this place, alive)
    let n = 0, near = 0;
    this.rally(sim, e);
    const g2 = O.gatherRadius * O.gatherRadius;
    for (let j = 0; j < sim.mechs.length; j++) {
      const o = sim.mechs[j];
      const p = sim.brains?.[j]?.moba;
      if (!o.alive || o.team !== this.mech.team || !p || p.mode !== MOBA_MODE.BOSS || p.place !== k) continue;
      n++;
      if (dist2(o.x, o.z, this.rallyPt.x, this.rallyPt.z) <= g2) near++;
    }
    if (this.phase === BOSS_PHASE.GATHER) {
      if (near >= need || this.modeTime >= O.gatherSeconds) this.phase = BOSS_PHASE.FIGHT;
      return true;
    }
    if (n < Math.ceil(need * O.abortShare - EPS)) { this.bossCool = O.cooldownSeconds; return false; }
    return true;
  }

  /** Back to the assembly: its next part (role plan, tier >= recallMinTier) is affordable, last visit long ago, no foe in sight */
  recallForMoney(sim, B) {
    const S = this.P.shop;
    if (!sim.shop || this.shopAgo < S.recallMinSeconds) return false;
    // an enemy mech or a monster in sight: not now (a camp half cleared would heal)
    if (B.visible && B.target >= 0 && (B.target < sim.mechs.length || B.target >= MON_REF)) return false;
    const p = botShopPlan(sim, this.mech.index, this.buy);
    if (p === 0) return false;
    const T = sim.shop.teams[this.mech.team];
    return T.items[pickItem(p)].tier >= S.recallMinTier;
  }

  /** The camp it can take: kit tier sum >= kitSum of the difficulty, standing; own side first, then walking steps */
  pickCamp(sim) {
    const J = sim.jungle;
    const m = this.mech;
    const G = this.P.jungle;
    let best = NONE, bestKey = Infinity;
    for (let k = 0; k < J.camps.length; k++) {
      const e = J.camps[k];
      if (e.kind !== JUNGLE_KIND.CAMP || J.up[k] !== 1 || J.alive[k] <= 0) continue;
      const need = num(G.kitSum[e.difficulty], Infinity);
      if (this.kit.sum < need) continue;
      let steps = navSteps(sim, this.nav, m.x, m.z, e.x, e.z);
      if (steps < 0) steps = Math.sqrt(dist2(m.x, m.z, e.x, e.z)) / this.nav.cell;
      const other = G.ownSideFirst && this.campSide[k] >= 0 && this.campSide[k] !== m.team ? 1 : 0;
      const key = other * SIDES * this.nav.cols * this.nav.cols + steps;   // any own-side camp before the other side
      if (key < bestKey) { bestKey = key; best = k; }
    }
    return best;
  }

  // -------------------------------------------------------------------------------------------------------- MechBrain hooks

  /** decide(): the goal without a target in JUNGLE / BOSS / DEFEND (true = set); LANE = MechBrain.laneGoal */
  searchGoal(sim, B) {
    const m = this.mech;
    if (this.mode === MOBA_MODE.JUNGLE && this.place >= 0) {
      const e = sim.jungle.camps[this.place];
      B.goalX = e.x; B.goalZ = e.z; B.hasGoal = dist2(m.x, m.z, e.x, e.z) > EPS;
      return true;
    }
    if (this.mode === MOBA_MODE.BOSS && this.place >= 0) {
      const e = sim.jungle.camps[this.place];
      if (this.phase === BOSS_PHASE.GATHER) { this.rally(sim, e); B.goalX = this.rallyPt.x; B.goalZ = this.rallyPt.z; }
      else { B.goalX = e.x; B.goalZ = e.z; }
      B.hasGoal = true;
      return true;
    }
    if (this.mode === MOBA_MODE.DEFEND && this.place >= 0) {
      const s = sim.steelfront.list[this.place];
      B.goalX = s.x; B.goalZ = s.z; B.hasGoal = true;
      return true;
    }
    return false;
  }

  /**
   * perceive(): ignore a target inside an uncovered enemy tower's range + towerMargin that is out of its own weapon range
   * (it would have to walk under the tower); d2 = squared distance from the bot
   */
  skipTarget(sim, x, z, d2) {
    if (this.awayFromPlace(sim, x, z)) return true;
    if (d2 <= this.range * this.range) return false;
    const m = this.mech;
    const list = sim.steelfront.list;
    const r = sim.steelfront.towerRange + this.P.lane.towerMargin;
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      if (!s.alive || s.team === m.team || s.kind !== SF_KIND.TOWER || this.cover[i] < Infinity) continue;
      if (dist2(x, z, s.x, s.z) < r * r) return true;
    }
    return false;
  }

  /** perceive(): an enemy tower is a target only while own tanks cover it (they take its shots); other structures as skipTarget */
  structureAllowed(sim, i, d2) {
    const s = sim.steelfront.list[i];
    if (this.awayFromPlace(sim, s.x, s.z)) return false;
    if (s.kind === SF_KIND.TOWER) return this.cover[i] < Infinity;
    return !this.skipTarget(sim, s.x, s.z, d2);
  }

  /**
   * JUNGLE / BOSS: a mech, tank or structure farther than bots.jungle.engageRadius from the camp / den is no target (the
   * bot would close in on a foe seen through a jungle gap and leave its camp; QA C130 round 1: no camp hit in 4 min)
   */
  awayFromPlace(sim, x, z) {
    if ((this.mode !== MOBA_MODE.JUNGLE && this.mode !== MOBA_MODE.BOSS) || this.place < 0) return false;
    const e = sim.jungle.camps[this.place];
    const r = this.P.jungle.engageRadius;
    return dist2(x, z, e.x, e.z) > r * r;
  }

  /** perceive(): squared distance share of an enemy tank (last hit = lastHitShare, else by its HP share) */
  vehicleShare2(v) {
    const L = this.P.lane;
    const s = this.bestHit > 0 && v.hp <= this.bestHit * L.lastHitShots ? L.lastHitShare
      : L.lowHpShare + (1 - L.lowHpShare) * (v.maxHp > 0 ? v.hp / v.maxHp : 1);
    return s * s;
  }

  /**
   * perceive(): is monster `o` (pool slot) a target - it goes for this bot (every mode: a lane bot defends itself), for a
   * team mate (JUNGLE / BOSS: helps at the camp), or it is of the mode's place (the bot starts the fight)
   */
  monsterRelevant(sim, slot, o) {
    if (o.target === this.mech.index) return true;
    if ((this.mode !== MOBA_MODE.JUNGLE && this.mode !== MOBA_MODE.BOSS) || this.place < 0) return false;
    if (o.target >= 0 && o.target < sim.mechs.length && sim.mechs[o.target].team === this.mech.team) return true;
    if (this.mode === MOBA_MODE.BOSS && this.phase !== BOSS_PHASE.FIGHT) return false;
    const J = sim.jungle;
    const e = J.camps[this.place];
    for (let j = 0; j < e.count; j++) if (J.live[e.first + j] === 1 && J.slot[e.first + j] === slot) return true;
    return false;
  }

  /** Squared distance share of a monster target */
  get monsterShare2() { return this.P.jungle.monsterShare * this.P.jungle.monsterShare; }

  /** MechBrain body of a monster reference (the stand-in, refreshed; alive false once the slot holds another monster) */
  monsterBody(sim, slot) {
    const o = sim.monsters?.list[slot];
    const b = this.proxy;
    if (!o) { b.alive = false; return b; }
    b.alive = o.alive && o.id === this.monId;
    b.x = o.x; b.z = o.z; b.prevX = o.prevX; b.prevZ = o.prevZ;
    b.def.aimY = monsterAimY(sim, o);
    b.radius = o.radius; b.hp = o.hp; b.maxHp = o.maxHp;
    return b;
  }

  /**
   * move(): walking point to a fixed goal (gx, gz) - straight when near or in a free line, else down the goal's grid field
   * (mobaNav). Writes this.carrot; the free-line test runs again when the goal moved a cell or every planSeconds.
   */
  routeTo(sim, gx, gz) {
    const m = this.mech;
    const c = this.carrot;
    c.x = gx; c.z = gz;
    const near = STEELFRONT_AI.navMinDistance;
    if (dist2(m.x, m.z, gx, gz) <= near * near) { this.routeBlocked = false; return; }
    const cell = this.nav.cell;
    const moved = !(Math.abs(gx - this.routeGX) < cell && Math.abs(gz - this.routeGZ) < cell);
    if (moved) { this.routeBest = Infinity; this.routeStall = 0; this.routeOff = 0; }   // [round 4] a new goal
    if (moved || this.routeAge >= this.P.planSeconds) {
      this.routeGX = gx; this.routeGZ = gz; this.routeAge = 0;
      this.routeBlocked = !lineFree(this.nav, m.x, m.z, gx, gz);
    }
    // [round 4] stall fallback: the grid way brought it no nearer for stallSeconds -> for offSeconds back onto its lane
    // (round 5: the lane field; on the lane = the old straight walk). QA round 4: mech 5 swung 305 s behind the lane wall
    const N = STEELFRONT_NAV;
    if (this.routeOff > 0) { this.routeOff -= sim.dt; navLaneCarrot(this.nav, this.lane, m.x, m.z, c); return; }
    if (!this.routeBlocked) return;
    const d = Math.sqrt(dist2(m.x, m.z, gx, gz));
    if (d < this.routeBest - N.stallMetres) { this.routeBest = d; this.routeStall = 0; } else this.routeStall += sim.dt;
    if (this.routeStall >= N.stallSeconds) {
      this.routeOff = N.offSeconds; this.routeStall = 0; this.routeBest = Infinity;
      return;
    }
    // [round 5] no field towards this goal (a lane point with free legs): first back onto the lane, then straight on
    if (!navCarrot(sim, this.nav, m.x, m.z, gx, gz, c) && !navLaneCarrot(this.nav, this.lane, m.x, m.z, c)) { c.x = gx; c.z = gz; }
  }
}

const scratchKit = { min: 0, sum: 0 };   // fitFor (other mechs' kits)
