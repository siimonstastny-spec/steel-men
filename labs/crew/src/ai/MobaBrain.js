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
//
// [C141] (user 2026-12-17, docs/blocks/C141.md; rules = data bots.lane.offset / towerHold*, unstick, push, jungleRole, gank):
//   tower hold   - in the band just outside an uncovered tower's range it holds instead of stepping in and being sent
//                  out again (the swing 'dopředu a dozadu'); towerHold
//   unstick      - wanted to walk, but stood / swung in place for a window: a detour (corner of the box, or a side step)
//   lane offset  - walking the lane it keeps a few metres beside the axis (the tanks' way), in a fight it goes anywhere
//   push         - a jungler with the push kit leaves the jungle for the weakest lane (most enemy towers), stays >= 60 s,
//                  moves only to a strictly weaker one (pushPick)
//   jungle roles - the team's jungle state (teamUpdate): a human farming it sends the jungler to an empty lane after its
//                  camp; a jungle nobody visits is taken by a lane bot (first from a lane with two of the team)
//   gang         - a quiet lane bot runs to a near lane for a low-HP enemy mech or a covered enemy tower, back after
//                  gank.maxSeconds at most (gankPlan)
//   Roles change during the match (setRole: role, home lane, purchase plan); a lane change keeps the walk where it joins.

import { SF_KIND, coreExposed, structuresStanding } from '../sim/steelfront.js';
import { JUNGLE_KIND } from '../sim/steelfrontJungle.js';
import { botShopPlan, BOT_PREFER, kitTiers, zoneOf, freeZoneFor, sustainedDps, pickItem, SHOP_SLOTS, SHOP_SECTIONS }
  from '../sim/steelfrontShop.js';
import { monsterAimY } from '../sim/monsterRef.js';
import { TEAM, WEAPON_KIND } from '../sim/world.js';
import { STEELFRONT_AI, STEELFRONT_NAV } from '../config.js';
import { mobaNav, navCarrot, navSteps, lineFree, navPrepare, navFreeze, navPrepareLane, navLaneCarrot, navTick } from './mobaNav.js';
import { detourPoint, freeDistance } from './navigation.js';   // [C141] unstick: round the corner of the box in the way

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
const TEAM_COUNT = 2;      // [C141] Steelfront is two teams (team states of the jungle roles)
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
    // [C141] (every section missing in the data = that behaviour off, the C130 bots)
    const LO = L.offset ?? {};
    const U = B.unstick ?? {};
    const PU = B.push ?? {};
    const JR = B.jungleRole ?? {};
    const G = B.gank ?? {};
    const list = (a) => (Array.isArray(a) ? a.filter((v) => typeof v === 'number' && Number.isFinite(v)) : []);
    P.lane.offsetSides = list(LO.sides);
    P.lane.offsetMetres = list(LO.metres);
    P.lane.holdBand = Math.max(0, num(L.towerHoldBand, 0));
    P.lane.holdMaxSeconds = num(L.towerHoldMaxSeconds, Infinity);
    P.lane.backSeconds = Math.max(0, num(L.towerBackSeconds, 0));
    P.lane.backMetres = Math.max(0, num(L.towerBackMetres, 0));   // [round 2]
    P.unstick = { sampleSeconds: Math.max(0, num(U.sampleSeconds, 0)), stuckMetres: num(U.stuckMetres, 0),
      wantShare: num(U.wantShare, 1), wantMetres: num(U.wantMetres, 0), detourSeconds: num(U.detourSeconds, 0),
      sideMetres: num(U.sideMetres, 0), cornerMargin: num(U.cornerMargin, 0), radiusShare: num(U.radiusShare, 1) };
    P.push = { kitMin: num(PU.kitMin, Infinity), minLaneStaySeconds: num(PU.minLaneStaySeconds, 0),
      arriveMetres: num(PU.arriveMetres, 0) };
    P.jungleRole = { presenceRadius: num(JR.presenceRadius, 0), playerFarmSeconds: num(JR.playerFarmSeconds, Infinity),
      playerForgetShare: num(JR.playerForgetShare, 1), idleSeconds: num(JR.idleSeconds, Infinity),
      minRoleSeconds: num(JR.minRoleSeconds, 0), laneNear: num(JR.laneNear, 0) };
    P.gank = { firstSeconds: num(G.firstSeconds, 0), cooldownSeconds: num(G.cooldownSeconds, 0),
      maxSeconds: num(G.maxSeconds, 0), maxDistance: num(G.maxDistance, 0), foeHpShare: num(G.foeHpShare, 0),
      safeRadius: num(G.safeRadius, 0), minHpShare: num(G.minHpShare, 1), laneNear: num(G.laneNear, 0),
      arriveMetres: num(G.arriveMetres, 0), push: G.push !== false };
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
/** [C146 round 2] did any arm of the mech fire within the last `ticks` ticks (arm.firedTick, src/sim/mech.js) */
function firedWithin(m, tick, ticks) {
  for (let k = 0; k < m.arms.length; k++) if (m.arms[k].firedTick >= 0 && tick - m.arms[k].firedTick <= ticks) return true;
  return false;
}
/** [C146 round 3] Range of the mech's longest-reaching living arm with a weapon (m, 0 = none) */
function longestReach(m) {
  let r = 0;
  for (let k = 0; k < m.arms.length; k++) {
    const a = m.arms[k];
    if (a.alive && a.weapon && m.partHp[a.mount.part] > 0 && a.weapon.range > r) r = a.weapon.range;
  }
  return r;
}

/** [C141] Squared distance from (x, z) to the polyline pts */
function laneDist2(pts, x, z) {
  let best = Infinity;
  for (let i = 1; i < pts.length; i++) {
    const ax = pts[i - 1].x, az = pts[i - 1].z;
    const sx = pts[i].x - ax, sz = pts[i].z - az;
    const len2 = sx * sx + sz * sz;
    const s = len2 > EPS ? Math.max(0, Math.min(1, ((x - ax) * sx + (z - az) * sz) / len2)) : 0;
    const d = dist2(ax + sx * s, az + sz * s, x, z);
    if (d < best) best = d;
  }
  return best;
}

/**
 * [C141] MechBrain lane waypoint (sf.wp, counted from team `team`'s end) of the point AHEAD of (x, z) on polyline pts:
 * the end (in the team's direction) of the nearest leg. A bot moved to another lane walks on from where it joins it,
 * not back to that lane's own end (C130 set wp = 0: a gang / push walked back to the base first).
 */
export function laneWp(pts, team, x, z) {
  const n = pts.length;
  let best = Infinity, seg = 0;
  for (let i = 1; i < n; i++) {
    const ax = pts[i - 1].x, az = pts[i - 1].z;
    const sx = pts[i].x - ax, sz = pts[i].z - az;
    const len2 = sx * sx + sz * sz;
    const s = len2 > EPS ? Math.max(0, Math.min(1, ((x - ax) * sx + (z - az) * sz) / len2)) : 0;
    const d = dist2(ax + sx * s, az + sz * s, x, z);
    if (d < best) { best = d; seg = i - 1; }
  }
  return team === 0 ? Math.min(n - 1, seg + 1) : n - 1 - seg;
}

/** [C141] Is ground segment a -> b nearer than r to (cx, cz)? */
function segmentNear(ax, az, bx, bz, cx, cz, r) {
  const sx = bx - ax, sz = bz - az;
  const len2 = sx * sx + sz * sz;
  const s = len2 > EPS ? Math.max(0, Math.min(1, ((cx - ax) * sx + (cz - az) * sz) / len2)) : 0;
  return dist2(ax + sx * s, az + sz * s, cx, cz) < r * r;
}

// ------------------------------------------------------------------------------------------------ [C141] team roles

/**
 * [C141] Per team of a sim (WeakMap, built once): who is in the jungle. Updated once per tick by the first living bot of
 * the team (MobaPlan.tick -> teamUpdate). User 2026-12-17: a human farming the jungle sends the jungler bot to a lane
 * once its camp is done; a jungle nobody visits for long is taken by a bot (best one from a lane with two mechs).
 *   human  - s a human (a mech without a plan) of the team spent near a camp (forgets playerForgetShare x as fast)
 *   idle   - s since any mech of the team was near a camp (or a bot of it in JUNGLE mode)
 *   swap   - s since the team's last role change (hysteresis: jungleRole.minRoleSeconds)
 */
const teamStates = new WeakMap();

function teamOf(sim, team) {
  let T = teamStates.get(sim);
  if (!T) {
    T = Array.from({ length: TEAM_COUNT }, () => ({ tick: NONE, human: 0, idle: 0, swap: 0, hadJungler: false }));
    teamStates.set(sim, T);
  }
  return T[team];
}

/** [C141] Is (x, z) within r of a jungle camp (boss dens do not count: nobody farms them alone) */
function inJungle(sim, x, z, r) {
  const J = sim.jungle;
  if (!J || r <= 0) return false;
  for (let k = 0; k < J.camps.length; k++) {
    const e = J.camps[k];
    if (e.kind === JUNGLE_KIND.CAMP && dist2(x, z, e.x, e.z) <= r * r) return true;
  }
  return false;
}

/** [C141] Living mech j of the team is a human (or any mech without a Steelfront plan) */
const humanAt = (sim, j) => !sim.brains?.[j]?.moba;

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
    // [C141] its offset from the lane's axis while it walks (data lane.offset: the side by mech index, the metres by the
    // next place - different bots differently, deterministic); scratch of the lane counts and the walking points
    const LO = P.lane;
    const ns = LO.offsetSides.length, nm = LO.offsetMetres.length;
    this.offSide = ns > 0 ? Math.sign(LO.offsetSides[mech.index % ns]) : 0;
    this.offMetres = ns > 0 && nm > 0 ? Math.max(0, LO.offsetMetres[Math.floor(mech.index / ns) % nm]) : 0;
    this.laneCount = new Int32Array(sim.world.steelfront.lanes.length);
    this.detourPt = { x: 0, z: 0 };
    this.backPt = { x: 0, z: 0 };
    this.exitPt = { x: 0, z: 0 };   // [C141 round 2] round a wall on the way out of a tower's range (towerSafety)
    this.teamState = teamOf(sim, mech.team);   // [C141] shared by the bots of its team (teamUpdate)
    this.resetMatch(sim);
    this.reset(sim);
  }

  /**
   * [C141] Match start: the role of its place in the team (roleOf) and everything that outlives a lift ride (role
   * changes, the jungler's push lane, the gang cooldown)
   */
  resetMatch(sim) {
    this.homeLane = NONE;
    this.setRole(sim, roleOf(sim, this.mech, this.P));
    this.leaveJungle = false;    // a human farms the jungle: finish the camp, then a lane (teamUpdate)
    this.pushing = false;        // jungler with the push kit (push.kitMin): pushes the weakest lane
    this.pushLane = NONE;
    this.pushArrive = NONE;      // tick it reached pushLane (NONE = on the way)
    this.gankCool = this.P.gank.firstSeconds;
  }

  /**
   * [C141] Role r (a lane index or JUNGLE_ROLE): its home lane (a jungler keeps the lane it came from, the start
   * jungler gets jungle.fallbackLane), its purchase plan; the role clock starts
   */
  setRole(sim, r) {
    const P = this.P;
    this.role = r;
    if (r >= 0) this.homeLane = r;
    else if (this.homeLane < 0) this.homeLane = laneIndex(sim.world.steelfront, P.jungle.fallbackLane, 0);
    this.buy = r === JUNGLE_ROLE ? P.shop.jungle : P.shop.lane;   // botShopPlan plan of its role
    this.roleTime = 0;
    this.leaveJungle = false;
    this.pushing = false;
    this.pushLane = NONE; this.pushArrive = NONE;
  }

  /** After every lift ride (and the round start): back to its role */
  reset(sim) {
    if (this.gank >= 0) this.endGank();         // [C141] died in a gang: the cooldown runs as after any gang
    if (sim.tick === 0) this.resetMatch(sim);   // [C141] a new round: the start roles again (round 2: after endGank,
                                                // which would overwrite the first gang's firstSeconds)
    this.gank = NONE;            // [C141] lane of a running gang (NONE = none) ...
    this.gankFoe = NONE;         // ... its low-HP enemy mech, or
    this.gankTower = NONE;       // ... the covered enemy tower it helps to push
    this.gankX = 0; this.gankZ = 0; this.gankTime = 0;
    this.holding = false;        // [C141] stands at an uncovered enemy tower's edge this tick (towerSafety)
    this.holdTime = 0; this.backTime = 0;
    this.detourTime = 0;         // [C141] unstick: s left of the detour walk to detourPt
    this.winTime = 0; this.wantTime = 0; this.unstickCount = 0;
    this.anchorX = this.mech.x; this.anchorZ = this.mech.z;
    this.wantX = this.mech.x; this.wantZ = this.mech.z;
    this.mode = MOBA_MODE.LANE;
    this.place = NONE;           // JUNGLE / BOSS: jungle place; DEFEND: structure index
    this.phase = BOSS_PHASE.GATHER;
    this.modeTime = 0;           // s in the current mode
    this.zoneTime = 0;           // RECALL: s inside the zone
    // [C141 round 2] the pushing jungler back to its push lane at once (MechBrain.reset then starts it from the lane's own
    // end, wp 0 - the first point has its field; review: laneWp from the bunker skipped it)
    this.lane = this.role === JUNGLE_ROLE && this.pushing && this.pushLane >= 0 ? this.pushLane : this.homeLane;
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
    // [C141]
    add(this.homeLane); add(this.roleTime); add(this.leaveJungle ? 1 : 0); add(this.pushing ? 1 : 0); add(this.pushLane);
    add(this.pushArrive); add(this.gank); add(this.gankFoe); add(this.gankTower); add(this.gankX); add(this.gankZ);
    add(this.gankTime); add(this.gankCool); add(this.holding ? 1 : 0); add(this.holdTime); add(this.backTime);
    add(this.detourTime); add(this.winTime); add(this.wantTime); add(this.unstickCount);
    add(this.anchorX); add(this.anchorZ); add(this.wantX); add(this.wantZ);   // [round 2] review: the whole decision state
    add(this.detourPt.x); add(this.detourPt.z); add(this.backPt.x); add(this.backPt.z);
    const T = this.teamState;
    add(T.human); add(T.idle); add(T.swap); add(T.hadJungler ? 1 : 0);
  }

  // -------------------------------------------------------------------------------------------------------- per tick

  /** Every tick of a living bot (MechBrain.think, after bunkerWays): plan, assembly visit, the mode's way, tower safety */
  tick(sim, B, cmd, dt) {
    const bunker = B.forced;   // [C141] MechBrain.bunkerWays walks it out of the bunker this tick (its own stuck rules)
    navTick(this.nav, sim.tick);   // [C141 round 2] the grid's rebuild budget counts per tick
    this.modeTime += dt;
    this.shopAgo += dt;
    if (this.bossCool > 0) this.bossCool -= dt;
    this.routeAge += dt;
    this.roleTime += dt;                         // [C141]
    if (this.gankCool > 0) this.gankCool -= dt;
    if (this.gank >= 0) this.gankTime += dt;
    this.teamUpdate(sim);
    this.planTimer -= dt;
    if (this.planTimer <= 0) {
      this.planTimer += this.P.planSeconds;
      this.plan(sim, B);
    }
    this.forcedStatic = false;
    const held = this.holding;   // [C141] it stood at a tower's edge last tick (no stall then)
    this.holding = false;
    // C126: the assembly visit (after a ride, or a recall arrived) buys with the role's plan
    if (B.sf.shopping && !B.forced) {
      B.shopWays(sim, cmd, dt);
      this.shopAgo = 0;
      if (B.forced) this.forcedStatic = this.mode === MOBA_MODE.RECALL;   // only a recall walks the grid way to the zone
    }
    if (!B.forced) this.travel(sim, B, dt);
    if (!bunker && !B.sf.shopping) this.unstick(sim, B, dt, held);   // [C141] before the tower: the tower always wins
    else { this.winTime = 0; this.wantTime = 0; }   // [round 2] a fresh window once it walks on its own again
    this.towerSafety(sim, B, dt);
    // [round 2] a new lane (laneFor); [C141] (gang, push, role change) from where it joins it, not from its own end
    if (B.sf.lane !== this.lane) {
      B.sf.lane = this.lane;
      B.sf.wp = laneWp(sim.world.steelfront.lanes[this.lane].points, this.mech.team, this.mech.x, this.mech.z);
    }
  }

  /**
   * [C141] The team's jungle state (teamOf), once per tick by the first of its bots: a human farming the jungle
   * (jungleRole.playerFarmSeconds) sends the jungler bots to a lane (leaveJungle: after their camp); a jungle nobody of
   * the team visited for idleSeconds while no bot has the jungle role is taken by one bot (jungleTaker). Hysteresis:
   * minRoleSeconds since the team's last change and in the taker's role.
   */
  teamUpdate(sim) {
    const T = this.teamState;
    if (T.tick === sim.tick) return;
    if (T.tick > sim.tick) { T.human = 0; T.idle = 0; T.swap = 0; T.tick = NONE; T.hadJungler = false; }   // a new round
    const dt = T.tick >= 0 ? (sim.tick - T.tick) * sim.dt : 0;
    T.tick = sim.tick;
    if (!sim.jungle) return;
    const R = this.P.jungleRole;
    const team = this.mech.team;
    let human = false, present = false, jungler = false;
    for (let j = 0; j < sim.mechs.length; j++) {
      const o = sim.mechs[j];
      if (o.team !== team) continue;
      const p = sim.brains?.[j]?.moba;
      if (p && p.role === JUNGLE_ROLE) jungler = true;
      if (!o.alive) continue;
      const near = inJungle(sim, o.x, o.z, R.presenceRadius);
      if (!p && near) human = true;
      if (near || (p && p.mode === MOBA_MODE.JUNGLE)) present = true;
    }
    // capped at the threshold: a long farm is forgotten as fast as a short one (playerFarmSeconds / playerForgetShare)
    T.human = human ? Math.min(R.playerFarmSeconds, T.human + dt) : Math.max(0, T.human - dt * R.playerForgetShare);
    T.idle = present ? 0 : T.idle + dt;
    T.swap += dt;
    if (T.human >= R.playerFarmSeconds) {
      for (let j = 0; j < sim.mechs.length; j++) {
        const p = sim.mechs[j].team === team ? sim.brains?.[j]?.moba : null;
        if (p && p.role === JUNGLE_ROLE) p.leaveJungle = true;
      }
      return;
    }
    // [round 2] only a team that has had a jungler takes the jungle back (review: a team of <= 3 mechs has none - data
    // _roles 'a smaller team leaves the jungle empty first'; the brief 'vezme JEHO místo'). A pushing T3 jungler keeps
    // the role (coordinator 2026-12-17): while it lives in the team, nobody takes the jungle.
    if (jungler) T.hadJungler = true;
    if (!T.hadJungler || jungler || T.human > 0 || T.idle < R.idleSeconds || T.swap < R.minRoleSeconds) return;
    const p = this.jungleTaker(sim);
    if (!p) return;
    p.setRole(sim, JUNGLE_ROLE);
    p.planTimer = 0;
    T.swap = 0; T.idle = 0;
  }

  /**
   * [C141] The bot of this team that takes the empty jungle: a lane bot in its role for >= minRoleSeconds, first one from
   * a lane where two of the team stand (bot + human, user: 'ideálně ten, kde jsou dva na lajně'), ties: the lower index
   */
  jungleTaker(sim) {
    this.countLanes(sim, null);
    const c = this.laneCount;
    const R = this.P.jungleRole;
    let best = null, bestKey = Infinity;
    for (let j = 0; j < sim.mechs.length; j++) {
      const p = sim.mechs[j].team === this.mech.team ? sim.brains?.[j]?.moba : null;
      if (!p || p.role < 0 || p.roleTime < R.minRoleSeconds) continue;
      // [round 2] coordinator: only a bot under the push kit takes the jungle (a T3 one would leave it at once to push)
      if (kitTiers(sim, j, scratchKit).min >= this.P.push.kitMin) continue;
      const key = (c[p.role] >= 2 ? 0 : 1) * sim.mechs.length + j;
      if (key < bestKey) { bestKey = key; best = p; }
    }
    return best;
  }

  /**
   * [C141] this.laneCount[l] = mechs of its team on lane l: bots by their lane role, humans (no plan, alive) on the lane
   * nearest to them within jungleRole.laneNear m; `skip` (a mech) is not counted
   */
  countLanes(sim, skip) {
    const c = this.laneCount;
    c.fill(0);
    const lanes = sim.world.steelfront.lanes;
    const near2 = this.P.jungleRole.laneNear * this.P.jungleRole.laneNear;
    for (let j = 0; j < sim.mechs.length; j++) {
      const o = sim.mechs[j];
      if (o === skip || o.team !== this.mech.team) continue;
      const p = sim.brains?.[j]?.moba;
      if (p) { if (p.role >= 0 && p.role < c.length) c[p.role]++; continue; }
      if (!o.alive || !humanAt(sim, j)) continue;
      let best = NONE, bestD = near2;
      for (let l = 0; l < lanes.length; l++) {
        const d = laneDist2(lanes[l].points, o.x, o.z);
        if (d <= bestD) { bestD = d; best = l; }
      }
      if (best >= 0) c[best]++;
    }
  }

  /** [C141] Standing enemy towers on lane l (towers = false: any standing enemy structure of the lane) */
  laneWeak(sim, l, towers) {
    const list = sim.steelfront.list;
    const foe = 1 - this.mech.team;
    let n = 0;
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      if (s.alive && s.team === foe && s.lane === l && (!towers || s.kind === SF_KIND.TOWER)) n++;
    }
    return n;
  }

  /** [C141] Count towers (true) or, when no enemy tower stands anywhere, every structure (false) */
  weakByTowers(sim) {
    const n = sim.world.steelfront.lanes.length;
    for (let l = 0; l < n; l++) if (this.laneWeak(sim, l, true) > 0) return true;
    return false;
  }

  /**
   * [C141] The weakest lane (user: 'slabší lajna je ta co má nejvíc nepřátelských věží'): the most standing enemy towers;
   * ties: the nearest lane to the bot, then the lower index. `free` = only lanes with laneCount 0 (NONE when none).
   */
  weakestLane(sim, free) {
    const m = this.mech;
    const lanes = sim.world.steelfront.lanes;
    const towers = this.weakByTowers(sim);
    let best = NONE, bestK = -1, bestD = Infinity;
    for (let l = 0; l < lanes.length; l++) {
      if (free && this.laneCount[l] > 0) continue;
      const k = this.laneWeak(sim, l, towers);
      const d = laneDist2(lanes[l].points, m.x, m.z);
      if (k > bestK || (k === bestK && d < bestD)) { best = l; bestK = k; bestD = d; }
    }
    return best;
  }

  /**
   * [C141] The T3 jungler's lane (user 2026-12-17: 'bude běhat mezi lajnama a pushovat tu nejslabší. když někam doběhne
   * tak tam už aspoň chvilku vydrží, minimálně 1 minutu ... když mají všechny stejně tak si prostě vybere jednu a tu bude
   * pushovat, dokud nebude slabší jiná'): the weakest lane; once it arrived (push.arriveMetres from the lane) it stays
   * push.minLaneStaySeconds, then moves only to a lane STRICTLY weaker (more enemy towers), never on a tie
   */
  pushPick(sim) {
    const m = this.mech;
    const U = this.P.push;
    if (this.pushLane >= 0) {
      if (this.pushArrive < 0) {
        const pts = sim.world.steelfront.lanes[this.pushLane].points;
        if (laneDist2(pts, m.x, m.z) <= U.arriveMetres * U.arriveMetres) this.pushArrive = sim.tick;
        return;   // on the way: keeps its lane
      }
      if ((sim.tick - this.pushArrive) * sim.dt < U.minLaneStaySeconds) return;
      const w = this.weakestLane(sim, false);
      const towers = this.weakByTowers(sim);
      if (w >= 0 && w !== this.pushLane && this.laneWeak(sim, w, towers) > this.laneWeak(sim, this.pushLane, towers)) {
        this.pushLane = w; this.pushArrive = NONE;
      }
      return;
    }
    this.pushLane = this.weakestLane(sim, false);
    this.pushArrive = NONE;
  }

  /**
   * [C141] Jungler -> lane bot (a human farms the jungle): the lane with no mech of its team (user: 'jungler zaujme
   * prázdnou lajnu'; several: the weakest of them), none empty: the weakest lane
   */
  becomeLaner(sim) {
    this.countLanes(sim, this.mech);
    let l = this.weakestLane(sim, true);
    if (l < 0) l = this.weakestLane(sim, false);
    this.setRole(sim, Math.max(0, l));
    this.teamState.swap = 0;
  }

  // -------------------------------------------------------------------------------------------------------- gang

  /**
   * [C141] Gang (user: 'přeběhne z lajny, aby rychle pushnul druhou nebo tam sundal nepřátelské mechy a pak se zase
   * rychle vrátí zpátky'): a lane bot (or the pushing jungler) in LANE mode whose own place is quiet (no enemy mech or
   * tank within gank.safeRadius) and whose HP share >= minHpShare runs to another lane within maxDistance: (1) an enemy
   * mech there with HP share <= foeHpShare (the nearest), else (2, gank.push) an enemy tower there that its own tanks cover
   * with no enemy mech within safeRadius of it. At most maxSeconds (travel included), then cooldownSeconds; it ends sooner
   * when the foe is down or the tower fell / lost its cover. firstSeconds after the match start the first one.
   */
  gankPlan(sim) {
    const G = this.P.gank;
    if (this.gank >= 0) { if (this.gankDone(sim)) this.endGank(); return; }
    if (G.maxSeconds <= 0 || this.gankCool > 0 || this.hp < G.minHpShare) return;
    const m = this.mech;
    if (this.enemyNear(sim, m.x, m.z, G.safeRadius)) return;   // its lane is pressed now: stays
    const lanes = sim.world.steelfront.lanes;
    const max2 = G.maxDistance * G.maxDistance;
    const near2 = G.laneNear * G.laneNear;
    let lane = NONE, foe = NONE, tower = NONE, bestD = max2;
    for (let j = 0; j < sim.mechs.length; j++) {
      const o = sim.mechs[j];
      if (!o.alive || o.team === m.team || hpShareOf(o) > G.foeHpShare) continue;
      const d = dist2(o.x, o.z, m.x, m.z);
      if (d > bestD) continue;
      const l = this.laneAt(lanes, o.x, o.z, near2);
      if (l < 0 || l === this.lane) continue;
      lane = l; foe = j; bestD = d;
    }
    if (foe < 0 && G.push) {
      const list = sim.steelfront.list;
      for (let i = 0; i < list.length; i++) {
        const s = list[i];
        if (!s.alive || s.team === m.team || s.kind !== SF_KIND.TOWER || s.lane === this.lane || s.lane < 0) continue;
        if (this.cover[i] === Infinity) continue;
        const d = dist2(s.x, s.z, m.x, m.z);
        if (d > bestD || this.foeMechNear(sim, s.x, s.z, G.safeRadius)) continue;
        lane = s.lane; tower = i; bestD = d;
      }
    }
    if (lane < 0) return;
    this.gank = lane; this.gankFoe = foe; this.gankTower = tower; this.gankTime = 0;
    this.gankPoint(sim);
  }

  /** [C141] The lane nearest to (x, z) within near2 (squared m); NONE = none */
  laneAt(lanes, x, z, near2) {
    let best = NONE, bestD = near2;
    for (let l = 0; l < lanes.length; l++) {
      const d = laneDist2(lanes[l].points, x, z);
      if (d <= bestD) { bestD = d; best = l; }
    }
    return best;
  }

  /** [C141] A living enemy mech within r of (x, z) */
  foeMechNear(sim, x, z, r) {
    const r2 = r * r;
    for (let j = 0; j < sim.mechs.length; j++) {
      const o = sim.mechs[j];
      if (o.alive && o.team !== this.mech.team && dist2(o.x, o.z, x, z) <= r2) return true;
    }
    return false;
  }

  /** [C141] Where the gang goes: its foe's place, or the tower */
  gankPoint(sim) {
    if (this.gankFoe >= 0) { const o = sim.mechs[this.gankFoe]; this.gankX = o.x; this.gankZ = o.z; }
    else if (this.gankTower >= 0) { const s = sim.steelfront.list[this.gankTower]; this.gankX = s.x; this.gankZ = s.z; }
  }

  /** [C141] The gang is over: time out, the foe down (or healed above foeHpShare), the tower down / uncovered */
  gankDone(sim) {
    const G = this.P.gank;
    if (this.gankTime >= G.maxSeconds) return true;
    if (this.gankFoe >= 0) {
      const o = sim.mechs[this.gankFoe];
      if (!o.alive || hpShareOf(o) > G.foeHpShare) return true;
    } else if (this.gankTower >= 0) {
      const s = sim.steelfront.list[this.gankTower];
      if (!s.alive || this.cover[this.gankTower] === Infinity) return true;
    }
    this.gankPoint(sim);
    return false;
  }

  /** [C141] Back to its own lane (plan sets this.lane), the next gang after cooldownSeconds */
  endGank() {
    if (this.gank < 0) return;
    this.gank = NONE; this.gankFoe = NONE; this.gankTower = NONE;
    this.gankCool = this.P.gank.cooldownSeconds;
  }

  // -------------------------------------------------------------------------------------------------------- unstick

  /**
   * [C141] General stall guard (user: 'boti se můžou zaseknout ... a jen chodí dopředu a dozadu'): over every
   * unstick.sampleSeconds window, a bot that wanted to walk (a forced point or a goal farther than wantMetres, at least
   * wantShare of the window, not holding at a tower) but ended less than stuckMetres from where the window began - it
   * stood or swung - walks a detour for detourSeconds: every other time round the corner of the box in its way
   * (navigation.js detourPoint), else sideMetres to the side of its way (sides alternate). Fight states without a
   * walking point (circling a target) never count.
   */
  unstick(sim, B, dt, held) {
    const U = this.P.unstick;
    if (U.sampleSeconds <= 0) return;
    const m = this.mech;
    if (this.detourTime > 0) {
      this.detourTime -= dt;
      this.force(B, this.detourPt.x, this.detourPt.z, false);
      return;
    }
    // [round 2] the window starts where the bot is at its first tick (QA: the anchor from before a ride / a teleport cost a
    // whole window - the first detour came only after the second one, 12 s)
    if (this.winTime === 0) { this.anchorX = m.x; this.anchorZ = m.z; }
    let wx = NaN, wz = NaN;
    if (B.forced) { wx = B.forcedX; wz = B.forcedZ; }
    else if (!B.visible && B.hasGoal) { wx = B.goalX; wz = B.goalZ; }
    // [round 2] DEFEND walks to the structure's centre: pressed to a big box (the core) it stays > wantMetres away -
    // review: a detour loop every 6 + 5 s; the defence's own arrival radius decides there
    // [round 3] only the goal (the structure's centre, arrived) is out: a forced walk (to it from afar / to the attacker)
    // counts - QA round 3: excluding all of DEFEND left a bot pressed into its core 90 s with no detour
    if (this.mode === MOBA_MODE.DEFEND && !B.forced) wx = NaN;
    // [C146 round 2] a target it does not shoot at (QA C146 round 1: a bot stood 125 s at its own core in the final siege,
    // speed 0.1; a target leaves no goal / forced point, so the guard above never counted it) is a want towards the target's
    // last seen place. "Not shooting" = no shot for the part of the window it may stand (sampleSeconds x (1 - wantShare)
    // = 2.4 s): a bot that fires (or reloads shorter) never fills wantShare.
    // [round 3, review + QA round 2] not in DEFEND (it holds at its structure on purpose, C141 round 2), not while
    // overheated (it waits for its heat); a VISIBLE target only within the reach of its longest living arm (blocked: it
    // could shoot but does not - beyond the reach MechBrain closes in itself); a target out of sight counts at any range
    // (QA round 2: 45 s in LANE, target an enemy tank out of sight, no goal, speed 0)
    // (a target never seen yet: its body's place, B.bodyOf - only the stand's direction, the bot is not told more)
    if (Number.isNaN(wx) && this.mode !== MOBA_MODE.DEFEND && !m.overheated && B.target >= 0
      && !firedWithin(m, sim.tick, U.sampleSeconds * (1 - U.wantShare) * sim.hz)) {
      if (B.visible) {
        const reach = longestReach(m);
        if (B.hasLastSeen && dist2(m.x, m.z, B.lastSeenX, B.lastSeenZ) <= reach * reach) { wx = B.lastSeenX; wz = B.lastSeenZ; }
      } else if (B.hasLastSeen) { wx = B.lastSeenX; wz = B.lastSeenZ; }
      else {
        const o = B.bodyOf(sim, B.target);
        if (o && o.alive) { wx = o.x; wz = o.z; }
      }
    }
    if (!held && !Number.isNaN(wx) && dist2(m.x, m.z, wx, wz) > U.wantMetres * U.wantMetres) {
      this.wantTime += dt; this.wantX = wx; this.wantZ = wz;
    }
    this.winTime += dt;
    if (this.winTime < U.sampleSeconds) return;
    const stuck = this.wantTime >= this.winTime * U.wantShare
      && dist2(m.x, m.z, this.anchorX, this.anchorZ) < U.stuckMetres * U.stuckMetres;
    this.winTime = 0; this.wantTime = 0;
    this.anchorX = m.x; this.anchorZ = m.z;
    if (stuck) this.startDetour(sim, B);
  }

  /** [C141] A detour from the stall towards (wantX, wantZ): a corner of the box in the way, or a side step */
  startDetour(sim, B) {
    const U = this.P.unstick;
    const m = this.mech;
    const r = sim.rules.mech.radius;
    this.unstickCount++;
    const out = this.detourPt;
    const corner = (this.unstickCount & 1) === 1
      && detourPoint(sim, m.x, m.z, this.wantX, this.wantZ, r, U.cornerMargin, U.radiusShare, out);
    if (!corner) {
      const dx = this.wantX - m.x, dz = this.wantZ - m.z;
      const d = Math.sqrt(dx * dx + dz * dz);
      const side = (this.unstickCount & 2) === 0 ? 1 : -1;
      const ux = d > EPS ? dx / d : 0, uz = d > EPS ? dz / d : 1;
      const lim = sim.world.arena.half - r;
      out.x = Math.max(-lim, Math.min(lim, m.x - uz * side * U.sideMetres));
      out.z = Math.max(-lim, Math.min(lim, m.z + ux * side * U.sideMetres));
    }
    this.detourTime = U.detourSeconds;
    this.force(B, out.x, out.z, false);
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
        if (B.visible) return;
        if (dist2(m.x, m.z, s.x, s.z) > r * r) { this.force(B, s.x, s.z, true); return; }
        // [C141 round 3] QA: arrived, the attacker out of sight (behind the core / a box) - the goal (the structure's
        // centre) pressed it into the core box, 90 s standing 10 m from it. Now it walks to the attacker (grid way).
        if (this.threatAt(sim, s.x, s.z, this.P.defense.radius, this.exitPt)) this.force(B, this.exitPt.x, this.exitPt.z, true);
        return;
      }
      default: {
        // [C141] a gang: to its foe / tower (grid way), the fight there is MechBrain's as anywhere
        if (this.gank >= 0) {
          const a = this.P.gank.arriveMetres;
          if (!B.visible && dist2(m.x, m.z, this.gankX, this.gankZ) > a * a) { this.force(B, this.gankX, this.gankZ, true); return; }
        }
        this.laneOffset(sim, B);
        return;
      }
    }
  }

  /**
   * [C141] Walking the lane (no target in sight, the goal = its lane waypoint): the bot walks to a point offset from the
   * lane's axis, its side of the way (offSide: +1 left / -1 right of its walking direction) x offMetres (user: 'boti by
   * měli běhat jinudy než stejnou trasou jako jednotky, třeba trochu vedle'). In a fight (a target in sight) MechBrain
   * goes to the tanks as before. An offset point in a blocked grid cell (a tower stands 10 m beside the axis on
   * steelfront1) or behind a box: the other side, else the axis. offMetres < laneArriveDistance (the waypoint still counts
   * as reached).
   */
  laneOffset(sim, B) {
    if (this.offSide === 0 || this.offMetres <= 0 || B.visible || !B.hasGoal || !B.goalStatic || !B.sf) return;
    const pts = sim.world.steelfront.lanes[this.lane].points;
    const n = pts.length;
    const t0 = this.mech.team === 0;
    // the goal is its waypoint (laneGoal) or the one before (keepWithWave walking back); q = index from its own end
    let q = NONE;
    for (let k = 0; k < 2 && q < 0; k++) {
      const w = B.sf.wp - k;
      if (w < 0 || w >= n) continue;
      const p = pts[t0 ? w : n - 1 - w];
      if (p.x === B.goalX && p.z === B.goalZ) q = w;
    }
    if (q < 0) return;
    const a = pts[t0 ? Math.max(0, q - 1) : n - 1 - Math.max(0, q - 1)];
    const b = pts[t0 ? Math.max(1, q) : n - 1 - Math.max(1, q)];
    const dx = b.x - a.x, dz = b.z - a.z;
    const d = Math.sqrt(dx * dx + dz * dz);
    if (d < EPS) return;
    const gx = B.goalX, gz = B.goalZ;
    for (let k = 0; k < 2; k++) {
      const side = k === 0 ? this.offSide : -this.offSide;
      const ox = gx - (dz / d) * side * this.offMetres, oz = gz + (dx / d) * side * this.offMetres;
      if (!lineFree(this.nav, gx, gz, ox, oz)) continue;   // a tower / wall beside the axis: the other side
      this.force(B, ox, oz, true);
      return;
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
  towerSafety(sim, B, dt) {
    const m = this.mech;
    const L = this.P.lane;
    const list = sim.steelfront.list;
    const r = sim.steelfront.towerRange + L.towerMargin;
    const hr = r + L.holdBand;   // [C141] the hold band outside the range
    this.danger = NONE;
    let worst = Infinity, edge = NONE, edgeD = Infinity;
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      if (!s.alive || s.team === m.team || s.kind !== SF_KIND.TOWER) continue;
      const d2 = dist2(m.x, m.z, s.x, s.z);
      if (d2 >= hr * hr) continue;
      const d = Math.sqrt(d2);
      if (d > this.cover[i] + L.coverGap) continue;   // its own tanks stand nearer: the tower shoots them
      if (d2 < r * r && d2 < worst) { worst = d2; this.danger = i; }
      if (d2 < edgeD) { edgeD = d2; edge = i; }
    }
    if (this.danger < 0) { this.towerHold(sim, B, dt, edge, r); return; }
    this.holdTime = 0;
    const s = list[this.danger];
    const d = Math.sqrt(worst);
    const out = r + L.retreatExtra;
    const ux = d > EPS ? (m.x - s.x) / d : 0, uz = d > EPS ? (m.z - s.z) / d : 1;
    const lim = sim.world.arena.half - sim.rules.mech.radius;
    const ex = Math.max(-lim, Math.min(lim, s.x + ux * out)), ez = Math.max(-lim, Math.min(lim, s.z + uz * out));
    // [C141 round 2] review: a wall in the straight way out (the unstick guard runs before and loses to this) - round the
    // corner of the box in the way instead of pressing into it under the tower's fire
    // [round 3] QA: the grid's lineFree (conservative: clearance band, low boxes) sent bots that could walk straight out to
    // a corner they could not reach - stood 15 s under the tower. Now only a wall the walking feelers hit within
    // unstick.wantMetres ahead, and only a corner farther from the tower than the bot (always on the way out)
    const U = this.P.unstick;
    const rad = sim.rules.mech.radius;
    const left = out - d;
    const near = Math.min(left, U.wantMetres);
    if (left > EPS && freeDistance(sim, m.x, m.z, ux, uz, near, rad, U.radiusShare, m.team) < near - EPS
      && detourPoint(sim, m.x, m.z, ex, ez, rad, U.cornerMargin, U.radiusShare, this.exitPt)
      && dist2(this.exitPt.x, this.exitPt.z, s.x, s.z) > worst) {
      this.force(B, this.exitPt.x, this.exitPt.z, false);
      return;
    }
    this.force(B, ex, ez, false);
  }

  /**
   * [C141] Why the bots swung at a tower (user: 'boti se můžou zaseknout za věží a jen chodí dopředu a dozadu'): inside an
   * uncovered tower's range towerSafety walked them out, one step outside the fight (ENGAGE closing in on a tank under the
   * tower) or the lane walk took them in again - in, out, in, out. Now, in the band lane.towerHoldBand m outside the range
   * (LANE mode): a target in sight, or its walking point / the way to it inside the range = it holds where it stands
   * (shoots from there; the wave's cover lets it in). After towerHoldMaxSeconds of holding it walks back towerBackSeconds
   * to the waypoint behind it (towards its wave), then holds again if it must.
   */
  towerHold(sim, B, dt, i, r) {
    const m = this.mech;
    const L = this.P.lane;
    if (this.backTime > 0) {
      this.backTime -= dt;
      this.force(B, this.backPt.x, this.backPt.z, true);
      return;
    }
    // [round 2] out of the band / another mode: the hold clock starts again; inside the band it only pauses (QA round 2:
    // a target seen on and off reset it every time - 80 s standing, the walk back never came)
    if (i < 0 || this.mode !== MOBA_MODE.LANE || L.holdBand <= 0) { this.holdTime = 0; return; }
    const s = sim.steelfront.list[i];
    // [round 2] review: hold for a target only when it (the way to it) lies under the tower - a target behind / beside
    // the bot is fought as anywhere (the old B.visible froze every fight in the band for up to 30 s)
    let hold = false;
    if (B.visible) {
      const t = B.bodyOf(sim, B.target);
      hold = !!t && segmentNear(m.x, m.z, t.x, t.z, s.x, s.z, r);
    } else {
      const fx = B.forced ? B.forcedX : B.hasGoal ? B.goalX : NaN;
      const fz = B.forced ? B.forcedZ : B.hasGoal ? B.goalZ : NaN;
      hold = !Number.isNaN(fx) && segmentNear(m.x, m.z, fx, fz, s.x, s.z, r);
    }
    if (!hold) return;
    this.holdTime += dt;
    if (this.holdTime >= L.holdMaxSeconds && B.sf) {
      this.holdTime = 0;
      this.backTime = L.backSeconds;
      this.backPoint(sim, B, s, r + L.holdBand);
      this.force(B, this.backPt.x, this.backPt.z, true);
      return;
    }
    this.holding = true;
    this.force(B, m.x, m.z, false);
  }

  /**
   * [C141 round 2] Where it walks back from tower s after a long hold -> this.backPt: the last waypoint before its
   * current one (from its own end) that lies farther than `clear` from the tower (B.sf.wp set there); none (review: wp - 1
   * could be the enemy base past the lane's end, or its own base) = lane.towerBackMetres past `clear` straight away from
   * the tower.
   */
  backPoint(sim, B, s, clear) {
    const m = this.mech;
    const pts = sim.world.steelfront.lanes[this.lane].points;
    const n = pts.length;
    for (let k = Math.min(B.sf.wp, n) - 1; k >= 1; k--) {
      const p = pts[m.team === 0 ? k : n - 1 - k];
      if (dist2(p.x, p.z, s.x, s.z) <= clear * clear) continue;
      this.backPt.x = p.x; this.backPt.z = p.z;
      B.sf.wp = k;
      return;
    }
    const d = Math.sqrt(dist2(m.x, m.z, s.x, s.z));
    const ux = d > EPS ? (m.x - s.x) / d : 0, uz = d > EPS ? (m.z - s.z) / d : 1;
    const far = clear + this.P.lane.backMetres;
    const lim = sim.world.arena.half - sim.rules.mech.radius;
    this.backPt.x = Math.max(-lim, Math.min(lim, s.x + ux * far));
    this.backPt.z = Math.max(-lim, Math.min(lim, s.z + uz * far));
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
    if (mode !== MOBA_MODE.LANE) { this.endGank(); this.backTime = 0; }   // [C141] a recall / defence / boss ends both
    this.mode = mode; this.place = place;
  }

  /**
   * [C141] The lane it walks now: a running gang's, the pushing jungler's (pushPick), else its role's (laneFor)
   */
  laneNow(sim) {
    if (this.gank >= 0) return this.gank;
    if (this.role === JUNGLE_ROLE && this.pushing && this.pushLane >= 0) return this.pushLane;
    return this.laneFor(sim);
  }

  /** Every planSeconds: what it knows of itself, the towers' cover, then the mode (priorities in the header) */
  plan(sim, B) {
    const m = this.mech;
    kitTiers(sim, m.index, this.kit);
    this.hp = hpShareOf(m);
    this.weaponsOf(m);
    this.updateCover(sim);
    this.decidePlan(sim, B);
    this.lane = this.laneNow(sim);   // [C141] after the decision (a gang / push / role change takes effect at once)
  }

  /** The mode by priority: recall (HP), defence, boss, recall (money), the jungle role, else the lane (+ a gang) */
  decidePlan(sim, B) {
    const P = this.P;
    if (this.mode === MOBA_MODE.RECALL) return;   // ends in travel (repaired / bought)
    if (sim.shop && this.hp < P.repair.recallHpShare) { this.setMode(MOBA_MODE.RECALL, NONE); return; }
    const d = this.defendTarget(sim);
    if (d >= 0) { this.setMode(MOBA_MODE.DEFEND, d); return; }
    if (this.mode === MOBA_MODE.BOSS && this.bossGoesOn(sim)) return;
    const k = this.bossPick(sim);
    if (k >= 0) { this.setMode(MOBA_MODE.BOSS, k); return; }
    if (this.recallForMoney(sim, B)) { this.setMode(MOBA_MODE.RECALL, NONE); return; }
    if (this.role === JUNGLE_ROLE && this.leaveJungle) {
      // [C141] a human farms the jungle: its camp first (user: 'dodělá naplánovaný úkol (zabije tábor nepřátel, ke
      // kterým míří)'), then the empty lane
      if (this.mode === MOBA_MODE.JUNGLE && this.place >= 0 && sim.jungle.up[this.place] === 1) return;
      this.becomeLaner(sim);
    } else if (this.role === JUNGLE_ROLE) {
      // [C141] the push kit (user: 'jungler na t3 už v jungli nebude'): the weakest lane instead of the camps
      this.pushing = this.kit.min >= P.push.kitMin;
      if (this.pushing) this.pushPick(sim);
      else {
        const c = this.mode === MOBA_MODE.JUNGLE && sim.jungle.up[this.place] === 1 ? this.place : this.pickCamp(sim);
        if (c >= 0) { this.setMode(MOBA_MODE.JUNGLE, c); return; }
      }
    }
    this.setMode(MOBA_MODE.LANE, NONE);
    this.gankPlan(sim);   // [C141]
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

  /** [C141 round 3] The enemy body (mech / tank) nearest to (x, z) within r -> out; false = none */
  threatAt(sim, x, z, r, out) {
    let best = r * r;
    let found = false;
    const team = this.mech.team;
    for (let i = 0; i < sim.mechs.length; i++) {
      const o = sim.mechs[i];
      if (!o.alive || o.team === team) continue;
      const d = dist2(o.x, o.z, x, z);
      if (d <= best) { best = d; out.x = o.x; out.z = o.z; found = true; }
    }
    const vs = sim.vehicles;
    if (vs) {
      for (let k = 0; k < vs.list.length; k++) {
        const v = vs.list[k];
        if (!v.alive || v.offstage || v.team === team) continue;
        const d = dist2(v.x, v.z, x, z);
        if (d <= best) { best = d; out.x = v.x; out.z = v.z; found = true; }
      }
    }
    return found;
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
        // [C146 round 2] x the bot's C145 growth (its hits deal x growth; the boss's HP is absolute, data = x growth of its
        // encounter minute); mech.growth is 1 outside Steelfront / before minute 5
        const o = sim.mechs[j];
        n++; dps += mechDps(o) * (o.growth > 0 ? o.growth : 1);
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
