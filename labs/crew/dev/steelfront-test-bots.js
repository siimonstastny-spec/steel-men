// STEEL MEN: Crew - headless checks of the Steelfront bots (block C130, src/ai/MobaBrain.js + src/ai/mobaNav.js + the bot
// purchases of src/sim/steelfrontShop.js), run by dev/steelfront-test.js (all checks, or only these with ?only=bots). The
// helpers (makeSim, ready, buy, ...) come from steelfront-test.js through `A`. Map = the mode's map (steelfront1).
//
//   roles        one bot per lane + one jungler per team (data bots.roles); without the jungle the jungler takes its lane
//   purchases    the role's plan: steps only, the lowest next tier first (saveFirst), nothing without money
//   nav          every camp and boss den is reachable on the walking grid from both bunkers (through the jungle's entries)
//   tower        a lane bot put under an uncovered enemy tower walks out of its range
//   last hit     a tank it can finish counts nearer than a whole one (perceive's share)
//   monsters     a monster biting a lane bot becomes its target (MON_REF)
//   jungler      the jungler goes into a camp and hits its monsters within the first minutes
//   defence      an own generator under attack with a foe near calls 1..defense.mechs bots of the team (DEFEND)
//   boss         a team of full-T3 bots decides on boss 1 by itself, gathers and kills it
//   determinism  two bot runs with the jungle give the same hashes
//   pace         botPace(): money / min, full-T3 time per bot, boss kills, deaths under an enemy tower (the bot match of
//                steelfront-test.js botMatchCheck feeds it every tick)

import { EV } from '../src/sim/events.js';
import { SF_KIND, coreOf, KILL, MONEY_REASON } from '../src/sim/steelfront.js';
import { JUNGLE_KIND } from '../src/sim/steelfrontJungle.js';
import { botShopPlan, kitTiers, pickSlot, pickItem, shopItems, loadoutItem, fitLeft, SHOP_SLOTS } from '../src/sim/steelfrontShop.js';
import { MOBA_MODE, MON_REF, JUNGLE_ROLE } from '../src/ai/MobaBrain.js';
import { mobaNav, navSteps, navCarrot, cellOf, navLaneCarrot } from '../src/ai/mobaNav.js';

const TOWER_PLACE_SHARE = 0.5;      // the bot is put this share of the tower range in front of an enemy tower
const TOWER_OUT_SECONDS = 15;       // ... and is out of its range (+ towerMargin) within this
const MONSTER_BAIT_SHARE = 0.5;     // a lane bot put this share of a camp's aggro range from it
const MONSTER_TARGET_SECONDS = 20;  // ... takes a monster as its target within this
const JUNGLE_HIT_MINUTES = 4;       // the jungler hits a monster of a camp within this (from the match start)
const DEFEND_SECONDS = 3;           // bots of the team switch to DEFEND within this (> planSeconds x planShare)
const DEFEND_FOE_SHARE = 0.5;       // the foe stands this share of defense.radius from the generator
const BOSS_MINUTES = 5;             // full-T3 bots kill boss 1 within this
const FIT_MAX_SECONDS = 30;         // a bought part is on within this
const LAST_HIT_SHOP_SECONDS = 60;   // after the ride the bots bought their first (ranged) arm within this
const FARM_MINUTES = 6;            // [round 2] every lane bot of both teams kills tanks of the wave (own kill money) within this
const STAND_SAMPLE_SECONDS = 5;     // [round 3] farm diagnostics: position sample step ...
const STAND_METRES = 2;             // ... moved less than this between two samples = standing
const PARTS_MINUTES = 12;           // [round 3] botPace prints every mech's parts at this minute (QA: "12. min")
const NAV_WALK_START = { x: -121, z: 285 };   // [round 3] where the jungler stood in QA round 2 (lane side of the wall) ...
const NAV_WALK_CAMP = 'camp_bot_a_easy';     // ... walking to this camp
const NAV_WALK_JUMPS = 200;         // carrot jumps at most per walk
const NAV_WALK_ARRIVE = 10;         // m from the goal = arrived
const NAV_WALK_SAMPLE = 0.5;        // x cell: sample step of the free-line test of a jump (= STEELFRONT_NAV.lineStep)
const NAV_WALK_REPORT = 6;          // failed walks listed at most
const EPS_M = 1e-3;                 // m: a jump shorter than this = no progress
const LANE_BACK_STARTS = [{ x: -165, z: -273, lane: 'top' }, { x: -273, z: -165, lane: 'top' }];   // [round 5] QA round 4: mech 5 and its mirror
const DET_TICKS = 3600;             // 2 min of bots with the jungle
const DET_HASH_EVERY = 30;
const RICH = 1e7;                   // money for the bought test kits
const T3 = 3;

// ---------------------------------------------------------------------------------------------------------------- helpers

/** A sim on the mode's map with the jungle, bots on the start kit, no start delay (waves only when `waves`) */
const bsim = (A, { waves = false, jungle = true, seed = 'steelfront-bots-unit', sfOver = null } = {}) => A.makeSim({
  arena: A.data.modeArena, jungle, brains: true, kit: true, seed, over: { startDelay: 0 },
  sfOver: (s) => { if (!waves) A.noWaves(s); if (sfOver) sfOver(s); },
});
const dist = (ax, az, bx, bz) => Math.hypot(ax - bx, az - bz);
const planOf = (sim, i) => sim.brains[i]?.moba ?? null;
const MODE_NAMES = Object.keys(MOBA_MODE);

/** [round 3] Mounted parts of mech i: "legs id T, torso id T, armL id T, armR id T" */
function partsOf(sim, i) {
  if (!sim.shop) return '-';
  const items = shopItems(sim, sim.mechs[i].team);
  return SHOP_SLOTS.map((slot, k) => { const it = items[loadoutItem(sim, i, k)]; return it ? `${it.id} T${it.tier}` : '?'; }).join(', ');
}

/** [round 3] What bot i does now (QA diagnostics): position, mode, fight state, target, walk, assembly */
function botLine(sim, i) {
  const m = sim.mechs[i], B = sim.brains[i], P = planOf(sim, i);
  const mode = P ? `${MODE_NAMES[P.mode]} place ${P.place} lane ${P.lane}` : 'no plan';
  return `(${m.x.toFixed(0)}, ${m.z.toFixed(0)}) alive ${m.alive} ${mode} state ${B?.state} target ${B?.target}`
    + ` visible ${B?.visible} forced ${B?.forced} goalStatic ${B?.goalStatic}`
    + (P ? ` route blocked ${P.routeBlocked} carrot (${P.carrot.x.toFixed(0)}, ${P.carrot.z.toFixed(0)})` : '')
    + ` zone ${sim.shop ? sim.shop.zoneOf[i] : -1} shopping ${!!B?.sf?.shopping} money ${sim.steelfront.money[i].toFixed(0)}`;
}

/** Ranged arm of tier t with the largest reach (range x sustained DPS), else the dearest part of the section */
function bestPart(A, sim, t, section, tier) {
  const items = shopItems(sim, t);
  let best = -1;
  if (section === 'arm') {
    for (let k = 0; k < items.length; k++) {
      const it = items[k];
      if (it.section !== 'arm' || it.tier !== tier || !it.ranged) continue;
      if (best < 0 || it.reach > items[best].reach) best = k;
    }
  }
  return best >= 0 ? best : A.itemOf(sim, t, section, { tier, dearest: true });
}

/**
 * Mech i buys a full kit of `tier` in zone `zone` (n-th) of its team (then back where it stood); '' = ok, else why not.
 * Its brain is detached meanwhile: a bot in a zone sends its own purchase command every tick, which overrode the test's
 * (QA C130 round 1: "legs not mounted" - not a shop rule, the bot bought its own pick in that tick).
 */
function equipFull(A, sim, i, tier, zone = 0) {
  const brain = sim.brains[i];
  sim.brains[i] = null;
  try { return equipWith(A, sim, i, tier, zone); } finally { sim.brains[i] = brain; }
}

function equipWith(A, sim, i, tier, zone) {
  const m = sim.mechs[i], t = m.team;
  const x = m.x, z = m.z;
  A.intoZone(sim, i, A.zoneOfTeam(sim, t, zone));
  for (let slot = 0; slot < SHOP_SLOTS.length; slot++) {
    const section = SHOP_SLOTS[slot] === 'armL' || SHOP_SLOTS[slot] === 'armR' ? 'arm' : SHOP_SLOTS[slot];
    let item = -1;
    for (let q = tier; q >= 1 && item < 0; q--) item = bestPart(A, sim, t, section, q);
    if (item < 0) return `no ${section} T${tier}`;
    sim.steelfront.money[i] = RICH;
    // [round 3] QA round 2 "legs refused (5)" = SHOP_DENY.BUSY: the bot's own purchase (after its ride) was still being
    // mounted - wait until nothing is mounted, then buy
    A.runUntil(sim, (s) => fitLeft(s, i) <= 0, A.ticks(sim, FIT_MAX_SECONDS));
    const r = A.buy(sim, i, slot, item);
    if (r.denied.length > 0) return `${section} refused (${r.denied[0].b})`;
    A.runUntil(sim, (s) => fitLeft(s, i) <= 0, A.ticks(sim, FIT_MAX_SECONDS));
    if (loadoutItem(sim, i, slot) !== item) return `${section} not mounted`;
  }
  sim.steelfront.money[i] = 0;
  A.place(m, x, z);
  sim.step();
  return '';
}

// ---------------------------------------------------------------------------------------------------------------- checks

function roleChecks(A) {
  const roles = A.data.sf.bots.roles;
  for (const jungle of [true, false]) {
    const sim = bsim(A, { jungle });
    const W = sim.world.steelfront;
    let ok = true;
    const got = [];
    for (let t = 0; t < 2; t++) {
      const mine = A.teamMechs(sim, t);
      const want = mine.map((i, k) => {
        const id = roles[k % roles.length];
        return id === 'jungle' ? (jungle ? JUNGLE_ROLE : W.laneIndex[A.data.sf.bots.jungle.fallbackLane]) : W.laneIndex[id];
      });
      const have = mine.map((i) => planOf(sim, i)?.role ?? null);
      got.push(have.join(' '));
      if (have.some((r, k) => r !== want[k])) ok = false;
    }
    check(A, ok, `bots: roles by data (${roles.join(', ')})${jungle ? '' : ', without the jungle the jungler plays its fallback lane'}`,
      `team A ${got[0]}, team B ${got[1]} (lanes ${W.lanes.map((l, k) => `${k}=${l.id ?? k}`).join(' ')}, jungle ${JUNGLE_ROLE})`);
  }
}

function shopPlanChecks(A) {
  const sim = bsim(A);
  A.ready(sim);
  const lane = A.teamMechs(sim, 0).find((i) => planOf(sim, i) && planOf(sim, i).role !== JUNGLE_ROLE);
  const jungler = A.teamMechs(sim, 0).find((i) => planOf(sim, i)?.role === JUNGLE_ROLE);
  if (lane === undefined || jungler === undefined) { check(A, false, 'bots: a lane bot and a jungler in team A'); return; }
  const items = shopItems(sim, 0);
  const kit = { min: 0, sum: 0 };
  for (const i of [lane, jungler]) {
    const P = planOf(sim, i);
    sim.steelfront.money[i] = 0;
    const none = botShopPlan(sim, i, P.buy);
    sim.steelfront.money[i] = RICH;
    const p = botShopPlan(sim, i, P.buy);
    const it = p ? items[pickItem(p)] : null;
    const slot = p ? SHOP_SLOTS[pickSlot(p)] : '-';
    kitTiers(sim, i, kit);
    // the start kit is tier 0: the lowest allowed next step is a T1 arm (bots.shop.tiers.arm starts at 1), the first ranged
    check(A, none === 0 && !!it && it.section === 'arm' && it.ranged && it.tier > kit.min,
      `bots: purchase plan of the ${i === lane ? 'lane bot' : 'jungler'} - nothing without money, the first step a ranged arm above its kit`,
      `${it ? `${slot} ${it.id} T${it.tier} ${it.price}` : 'none'}; kit min ${kit.min} sum ${kit.sum}; poor ${none}`);
  }
  // saveFirst: with money for the cheap step of a later slot only, it saves (0) while its focus step is dearer
  const P = planOf(sim, lane);
  sim.steelfront.money[lane] = RICH;
  const first = botShopPlan(sim, lane, P.buy);
  if (first) {
    const price = items[pickItem(first)].price;
    sim.steelfront.money[lane] = Math.max(0, price - 1);
    const saved = botShopPlan(sim, lane, P.buy);
    check(A, !P.buy.saveFirst || saved === 0 || items[pickItem(saved)].price <= price - 1,
      'bots: saveFirst - short of the focus step it buys nothing else (or a cheaper part of the same step)',
      `focus ${items[pickItem(first)].id} ${price}, with ${price - 1}: ${saved ? items[pickItem(saved)].id : 'none'}`);
  }
}

function navChecks(A) {
  const sim = bsim(A);
  const nav = mobaNav(sim);
  const J = sim.jungle;
  const bunkers = sim.world.arena.bunkers;
  let bad = [];
  for (let t = 0; t < bunkers.length; t++) {
    const b = bunkers[t];
    for (let k = 0; k < J.camps.length; k++) {
      const e = J.camps[k];
      if (navSteps(sim, nav, b.x, b.z, e.x, e.z) < 0) bad.push(`${e.id} from ${t}`);
    }
  }
  const c = { x: 0, z: 0, steps: 0 };
  const e = J.camps[0];
  const moved = navCarrot(sim, nav, bunkers[0].x, bunkers[0].z, e.x, e.z, c);
  check(A, bad.length === 0 && moved, 'bots: every camp and boss den is reachable on the walking grid from both bunkers',
    `${bad.join(', ') || 'all'}; grid ${nav.cols} x ${nav.cols} cells of ${nav.cell} m; carrot ${c.x.toFixed(0)}, ${c.z.toFixed(0)}`);
  navWalkChecks(A, sim, nav);
}

/**
 * [round 3] Walking the carrots: from a start, jump to navCarrot's point again and again; every jump must be a free
 * straight line on the grid (the start cell excepted) and the walk must end at the goal. QA round 2: the jungler stood at
 * (-121, 285) - its carrot lay behind the corner of the wall by camp_bot_a_easy. Starts: that point and its team 1 twin
 * (the map's mirror (x, z) -> (z, x): camp_bot_a_easy -> camp_bot_b_easy), and every assembly zone to every camp and den.
 */
function navWalkChecks(A, sim, nav) {
  const J = sim.jungle;
  const bad = [];
  const walk = (x, z, gx, gz) => {
    const c = { x: 0, z: 0, steps: 0 };
    for (let k = 0; k < NAV_WALK_JUMPS; k++) {
      if (dist(x, z, gx, gz) <= NAV_WALK_ARRIVE) return '';
      if (!navCarrot(sim, nav, x, z, gx, gz, c)) return `no way at (${x.toFixed(0)}, ${z.toFixed(0)})`;
      if (!segmentFree(nav, x, z, c.x, c.z)) return `jump through a wall (${x.toFixed(0)}, ${z.toFixed(0)}) -> (${c.x.toFixed(0)}, ${c.z.toFixed(0)})`;
      if (dist(x, z, c.x, c.z) < EPS_M) return `no progress at (${x.toFixed(0)}, ${z.toFixed(0)})`;
      x = c.x; z = c.z;
    }
    return `not there after ${NAV_WALK_JUMPS} jumps (${x.toFixed(0)}, ${z.toFixed(0)})`;
  };
  const camp = J.camps.find((e) => e.id === NAV_WALK_CAMP);
  if (camp) {
    for (const [x, z, gx, gz] of [[NAV_WALK_START.x, NAV_WALK_START.z, camp.x, camp.z],
      [NAV_WALK_START.z, NAV_WALK_START.x, camp.z, camp.x]]) {
      const why = walk(x, z, gx, gz);
      if (why) bad.push(`(${x}, ${z}) -> (${gx}, ${gz}): ${why}`);
    }
  } else bad.push(`no camp ${NAV_WALK_CAMP}`);
  for (const zn of sim.shop?.zones ?? []) {
    for (const e of J.camps) {
      const why = walk(zn.x, zn.z, e.x, e.z);
      if (why) bad.push(`zone (${zn.x.toFixed(0)}, ${zn.z.toFixed(0)}) -> ${e.id}: ${why}`);
    }
  }
  check(A, bad.length === 0, 'bots: walking the grid carrots - every jump a free straight line, every camp / den reached (entries, wall corners)',
    bad.slice(0, NAV_WALK_REPORT).join('; ') + (bad.length > NAV_WALK_REPORT ? `; ... ${bad.length} in all` : ''));
  // [round 4] QA round 3: the top / bottom lane bots never got from the bunker to their lane (no field for the lane's
  // first point). From every bunker and every assembly zone of a team to the start of every lane of that team.
  const lanes = [];
  for (const b of sim.world.arena.bunkers) {
    const t = b.team;
    const starts = [{ x: b.x, z: b.z, name: `bunker ${t}` }];
    for (const zn of sim.shop?.zones ?? []) if (zn.team === t) starts.push({ x: zn.x, z: zn.z, name: `zone (${zn.x.toFixed(0)}, ${zn.z.toFixed(0)})` });
    for (const L of sim.world.steelfront.lanes) {
      const p = t === 0 ? L.points[0] : L.points[L.points.length - 1];
      for (const s of starts) {
        const why = walk(s.x, s.z, p.x, p.z);
        if (why) lanes.push(`team ${t} ${s.name} -> lane ${L.id} start (${p.x}, ${p.z}): ${why}`);
      }
    }
  }
  check(A, lanes.length === 0, 'bots: walking the grid carrots from every bunker and assembly zone to the start of every lane of its team',
    lanes.slice(0, NAV_WALK_REPORT).join('; ') + (lanes.length > NAV_WALK_REPORT ? `; ... ${lanes.length} in all` : ''));
  // [round 5] back onto the lane (navLaneCarrot) from behind the jungle wall along the top lane: every jump free, on the
  // lane at the end (QA round 4: mech 5 stood 305 s at (-165, -273))
  const back = [];
  const laneList = sim.world.steelfront.lanes;
  for (const s of LANE_BACK_STARTS) {
    const l = laneList.findIndex((L) => L.id === s.lane);
    if (l < 0 || !nav.laneFields.has(l)) { back.push(`no lane field ${s.lane}`); continue; }
    const c = { x: 0, z: 0, steps: 0 };
    let x = s.x, z = s.z, k = 0, wall = false;
    for (; k < NAV_WALK_JUMPS && navLaneCarrot(nav, l, x, z, c); k++) {
      if (!segmentFree(nav, x, z, c.x, c.z)) { wall = true; break; }
      x = c.x; z = c.z;
    }
    const at = `(${s.x}, ${s.z}) -> (${x.toFixed(0)}, ${z.toFixed(0)})`;
    if (wall) back.push(`${at}: jump through a wall to (${c.x.toFixed(0)}, ${c.z.toFixed(0)})`);
    else if (k >= NAV_WALK_JUMPS) back.push(`${at}: not on the lane after ${k} jumps`);
    else if (nav.laneFields.get(l)[cellOf(nav, x, z)] !== 0) back.push(`${at}: stopped off the lane`);
  }
  check(A, back.length === 0, 'bots: walking back onto the lane (lane field) from behind the jungle wall along the top lane',
    back.join('; ') || LANE_BACK_STARTS.map((s) => `(${s.x}, ${s.z})`).join(', '));
}

/** Free straight line on the grid, the start cell excepted (a bot pressed to a wall stands in the clearance band) */
function segmentFree(nav, x0, z0, x1, z1) {
  const own = cellOf(nav, x0, z0);
  const n = Math.max(1, Math.ceil(dist(x0, z0, x1, z1) / (nav.cell * NAV_WALK_SAMPLE)));
  for (let s = 0; s <= n; s++) {
    const k = cellOf(nav, x0 + (x1 - x0) * (s / n), z0 + (z1 - z0) * (s / n));
    if (k !== own && nav.blocked[k] === 1) return false;
  }
  return true;
}

function towerChecks(A) {
  const sim = bsim(A);
  A.ready(sim);
  const list = sim.steelfront.list;
  const ti = list.findIndex((s) => s.kind === SF_KIND.TOWER && s.team === 1);
  const i = A.teamMechs(sim, 0).find((j) => planOf(sim, j) && planOf(sim, j).role !== JUNGLE_ROLE && j !== 0);
  if (ti < 0 || i === undefined) { check(A, false, 'bots: tower safety (an enemy tower and a lane bot)'); return; }
  const s = list[ti];
  const core = list[coreOf(sim, 0)];
  const d = dist(s.x, s.z, core.x, core.z);
  const range = sim.steelfront.towerRange;
  const m = sim.mechs[i];
  A.place(m, s.x + ((core.x - s.x) / d) * range * TOWER_PLACE_SHARE, s.z + ((core.z - s.z) / d) * range * TOWER_PLACE_SHARE);
  const r = range + planOf(sim, i).P.lane.towerMargin;
  const n = A.runUntil(sim, (q) => !m.alive || dist(m.x, m.z, s.x, s.z) >= r, A.ticks(sim, TOWER_OUT_SECONDS));
  check(A, m.alive && n <= A.ticks(sim, TOWER_OUT_SECONDS),
    `bots: a lane bot under an uncovered enemy tower walks out of its range + margin within ${TOWER_OUT_SECONDS} s`,
    `${(n / sim.hz).toFixed(1)} s, ${dist(m.x, m.z, s.x, s.z).toFixed(0)} m of ${r.toFixed(0)}, alive ${m.alive}`);
}

function lastHitChecks(A) {
  // [QA round 1: "best hit 0"] the start kit has only basic (melee) arms: the bots first buy their T1 ranged arm
  const sim = bsim(A);
  A.ready(sim);
  A.run(sim, A.ticks(sim, LAST_HIT_SHOP_SECONDS));
  let i = -1;
  for (const j of [...A.teamMechs(sim, 0), ...A.teamMechs(sim, 1)]) {
    const Q = planOf(sim, j);
    if (!Q) continue;
    Q.weaponsOf(sim.mechs[j]);
    if (Q.bestHit > 0) { i = j; break; }
  }
  if (i < 0) { check(A, false, `bots: a bot has a ranged arm after ${LAST_HIT_SHOP_SECONDS} s (its first purchase)`); return; }
  const P = planOf(sim, i);
  const low = { hp: P.bestHit * 0.5, maxHp: P.bestHit * 20 };
  const half = { hp: P.bestHit * 10, maxHp: P.bestHit * 20 };
  const full = { hp: P.bestHit * 20, maxHp: P.bestHit * 20 };
  const a = P.vehicleShare2(low), b = P.vehicleShare2(half), c = P.vehicleShare2(full);
  check(A, P.bestHit > 0 && a < b && b < c, 'bots: a tank it can finish counts nearest, a hurt one nearer than a whole one (last hits)',
    `shares ${a.toFixed(2)} < ${b.toFixed(2)} < ${c.toFixed(2)}; best hit ${P.bestHit.toFixed(0)}`);
}

function monsterChecks(A) {
  const sim = bsim(A);
  A.ready(sim);
  const J = sim.jungle;
  const k = J.camps.findIndex((e) => e.kind === JUNGLE_KIND.CAMP);
  const i = A.teamMechs(sim, 0).find((j) => planOf(sim, j) && planOf(sim, j).role !== JUNGLE_ROLE && j !== 0);
  if (k < 0 || i === undefined) { check(A, false, 'bots: monster target (a camp and a lane bot)'); return; }
  const e = J.camps[k];
  const m = sim.mechs[i];
  const mon = sim.monsters.list[J.slot[e.first]];
  const ang = Math.atan2(-e.z, -e.x);   // towards the map centre (the camps' entries open inwards)
  A.place(m, mon.x + Math.cos(ang) * e.aggro * MONSTER_BAIT_SHARE, mon.z + Math.sin(ang) * e.aggro * MONSTER_BAIT_SHARE);
  const B = sim.brains[i];
  const n = A.runUntil(sim, () => B.target >= MON_REF, A.ticks(sim, MONSTER_TARGET_SECONDS));
  check(A, n <= A.ticks(sim, MONSTER_TARGET_SECONDS), `bots: a monster going for a lane bot becomes its target within ${MONSTER_TARGET_SECONDS} s`,
    `${(n / sim.hz).toFixed(1)} s, camp ${e.id}, target ${B.target}, alive ${m.alive}`);
}

/**
 * [round 2] QA round 1: earth's lane bots (T1 RocketVolley = missiles) earned 2-3 money / min - MechBrain fired missiles
 * only on a lock and never locks a tank. Every lane bot of BOTH teams (both factions' T1 arms) gets own tank kills.
 */
function farmChecks(A) {
  const sim = bsim(A, { waves: true, seed: 'steelfront-bots-farm' });
  const n = sim.mechs.length;
  const kills = new Float64Array(n);
  // [round 3] diagnostics per mech (QA round 2: mechs 1, 2, 5 earned nothing): shots, deaths, seconds per mode, the
  // longest stand (< STAND_METRES per STAND_SAMPLE_SECONDS, also at the bunker / zones) and where
  const shots = new Float64Array(n), deaths = new Float64Array(n), still = new Float64Array(n), worst = new Float64Array(n);
  const lastX = new Float64Array(n), lastZ = new Float64Array(n);
  const modeSec = MODE_NAMES.map(() => new Float64Array(n));
  const worstAt = new Array(n).fill('');
  const max = A.ticks(sim, FARM_MINUTES * 60);
  const sample = A.ticks(sim, STAND_SAMPLE_SECONDS);
  for (let t = 1; t <= max; t++) {
    sim.step();
    for (const e of A.eventsOf(sim, EV.MONEY)) {
      if (e.a >= 0 && e.a < n && e.b === MONEY_REASON.KILL && e.u === KILL.UNIT + 1) kills[e.a] += e.c;
    }
    for (const e of A.eventsOf(sim, EV.MECH_DESTROYED)) if (e.a >= 0 && e.a < n) deaths[e.a]++;
    for (let i = 0; i < n; i++) {
      const m = sim.mechs[i];
      for (const arm of m.arms) if (arm.firedTick === sim.tick) shots[i]++;
      const P = planOf(sim, i);
      if (P && m.alive) modeSec[P.mode][i] += sim.dt;
      if (t % sample !== 0) continue;
      const moved = Math.hypot(m.x - lastX[i], m.z - lastZ[i]) >= STAND_METRES;
      lastX[i] = m.x; lastZ[i] = m.z;
      if (!m.alive || moved) { still[i] = 0; continue; }
      still[i] += STAND_SAMPLE_SECONDS;
      if (still[i] > worst[i]) { worst[i] = still[i]; worstAt[i] = botLine(sim, i); }
    }
  }
  const lane = [];
  for (let i = 0; i < n; i++) {
    const P = planOf(sim, i);
    if (P && P.role !== JUNGLE_ROLE) lane.push(i);
  }
  check(A, lane.length > 0 && lane.every((i) => kills[i] > 0),
    `bots: every lane bot of both teams earns tank kill money within ${FARM_MINUTES} min (missile arms fire at tanks)`,
    lane.map((i) => `mech ${i} (team ${sim.mechs[i].team}): ${kills[i]}`).join(', '));
  for (let i = 0; i < n; i++) {
    const modes = MODE_NAMES.map((k, q) => `${k} ${modeSec[q][i].toFixed(0)}`).join(' ');
    A.log(`     (farm mech ${i} team ${sim.mechs[i].team} role ${planOf(sim, i)?.role}: tank kills ${kills[i]}, shots ${shots[i]},`
      + ` deaths ${deaths[i]}, s per mode ${modes}; parts ${partsOf(sim, i)}; now ${botLine(sim, i)};`
      + ` longest stand ${worst[i]} s ${worstAt[i]})`);
  }
}

function junglerChecks(A) {
  const sim = bsim(A, { waves: true });
  const jungler = A.teamMechs(sim, 0).find((i) => planOf(sim, i)?.role === JUNGLE_ROLE);
  if (jungler === undefined) { check(A, false, 'bots: a jungler in team A'); return; }
  const max = A.ticks(sim, JUNGLE_HIT_MINUTES * 60);
  let hitAt = -1, mode = '';
  const n = A.runUntil(sim, (s) => {
    if (hitAt < 0) for (const e of A.eventsOf(s, EV.HIT_MONSTER)) if (e.d === jungler) { hitAt = s.tick; break; }
    return hitAt >= 0;
  }, max);
  const P = planOf(sim, jungler);
  const B = sim.brains[jungler], m = sim.mechs[jungler];
  const e = P.place >= 0 ? sim.jungle.camps[P.place] : null;
  // [round 2] where it is and what it does (QA round 1 had only the mode: "mode 1 place 6 kit sum 1")
  mode = `mode ${P.mode} place ${P.place} ${e ? `${e.id} ${dist(m.x, m.z, e.x, e.z).toFixed(0)} m` : ''} kit sum ${P.kit.sum};`
    + ` at (${m.x.toFixed(0)}, ${m.z.toFixed(0)}) alive ${m.alive} state ${B.state} target ${B.target} visible ${B.visible}`
    + ` forced ${B.forced} shopping ${B.sf.shopping} route blocked ${P.routeBlocked} carrot (${P.carrot.x.toFixed(0)}, ${P.carrot.z.toFixed(0)})`;
  check(A, n <= max, `bots: the jungler goes into a camp and hits its monsters within ${JUNGLE_HIT_MINUTES} min`,
    `${(n / sim.hz / 60).toFixed(1)} min; ${mode}`);
}

function defenceChecks(A) {
  const sim = bsim(A);
  A.ready(sim);
  const list = sim.steelfront.list;
  const gi = list.findIndex((s) => s.kind === SF_KIND.GENERATOR && s.team === 0);
  const foe = A.teamMechs(sim, 1)[0];
  if (gi < 0 || foe === undefined) { check(A, false, 'bots: defence (a generator and a foe)'); return; }
  const g = list[gi];
  const F = A.data.sf.bots.defense;
  let most = 0, first = -1;
  const max = A.ticks(sim, DEFEND_SECONDS);
  for (let t = 0; t < max; t++) {
    g.hitTick = sim.tick;   // under attack the whole time, the foe next to it
    A.place(sim.mechs[foe], g.x + F.radius * DEFEND_FOE_SHARE, g.z);
    sim.step();
    let c = 0;
    for (const i of A.teamMechs(sim, 0)) if (planOf(sim, i)?.mode === MOBA_MODE.DEFEND && planOf(sim, i).place === gi) c++;
    most = Math.max(most, c);
    if (c > 0 && first < 0) first = t;
  }
  check(A, first >= 0 && most >= 1 && most <= F.mechs,
    `bots: an own generator under attack calls 1..${F.mechs} bots of the team within ${DEFEND_SECONDS} s (DEFEND)`,
    `first after ${(first / sim.hz).toFixed(1)} s, at most ${most} defending`);
}

function bossChecks(A) {
  const sim = bsim(A);
  A.ready(sim);
  const J = sim.jungle;
  const k = J.camps.findIndex((e) => e.kind === JUNGLE_KIND.BOSS && e.tier === 1);
  if (k < 0) { check(A, false, 'bots: boss 1 den'); return; }
  // the need per den follows the data (bots.boss.<tier> x jungle.bosses.<tier>.damageMul / refDamageMul)
  const P0 = planOf(sim, A.teamMechs(sim, 0)[0]);
  const needs = J.camps.filter((e) => e.kind === JUNGLE_KIND.BOSS).map((e) => {
    const T = A.data.sf.bots.boss[String(e.tier)];
    const want = Math.max(1, Math.min(A.data.sf.bots.boss.maxMechs, Math.ceil(T.mechs * e.damageMul / T.refDamageMul - 1e-6)));
    return { tier: e.tier, need: P0.bossNeed(e), want };
  });
  check(A, needs.every((q) => q.need === q.want), 'bots: bots needed per boss from the data (mechs x damageMul / refDamageMul)',
    needs.map((q) => `boss ${q.tier}: ${q.need}`).join(', '));
  let why = '';
  A.teamMechs(sim, 0).forEach((i, n) => { why = why || equipFull(A, sim, i, T3, n); });   // one zone each
  if (why) { check(A, false, 'bots: team A bought full T3', why); return; }
  const max = A.ticks(sim, BOSS_MINUTES * 60);
  let killedBy = -2, tried = false;
  const n = A.runUntil(sim, (s) => {
    for (const i of A.teamMechs(s, 0)) if (planOf(s, i)?.mode === MOBA_MODE.BOSS) tried = true;
    for (const e of A.eventsOf(s, EV.SF_BOSS_KILLED)) if (e.a === k) killedBy = e.b;
    return killedBy !== -2;
  }, max);
  check(A, tried && killedBy === 0 && n <= max, `bots: full-T3 bots of team A go for boss 1 by themselves and kill it within ${BOSS_MINUTES} min`,
    `${(n / sim.hz / 60).toFixed(1)} min, tried ${tried}, killed by ${killedBy}`);
}

function determinismChecks(A) {
  const a = bsim(A, { waves: true, seed: 'steelfront-bots-det' });
  const b = bsim(A, { waves: true, seed: 'steelfront-bots-det' });
  let same = true;
  for (let t = 1; t <= DET_TICKS && same; t++) {
    a.step(); b.step();
    if (t % DET_HASH_EVERY === 0 && a.stateHash() !== b.stateHash()) same = false;
  }
  check(A, same, 'bots: determinism - two bot runs with the jungle and the waves give the same hashes (2 min)');
}

function check(A, ok, name, detail = '') { A.check(ok, name, detail); }

// ---------------------------------------------------------------------------------------------------------------- pace

/**
 * The pace of a bot match (botMatchCheck): call step(sim) after every sim.step(), report(A, minutes) at the end.
 * Money earned per minute (best / mean bot), the minute each mech first had a full T3 kit, boss kills, deaths under an
 * enemy tower (killed within its range while it stood), the modes in which the bots spent their time.
 */
export function botPace(sim) {
  const n = sim.mechs.length;
  const spent = new Float64Array(n);
  const fullT3 = new Float64Array(n).fill(-1);
  const kit = { min: 0, sum: 0 };
  const modeTicks = new Float64Array(Object.keys(MOBA_MODE).length);
  const bossKills = [];
  let towerDeaths = 0, deaths = 0;
  let parts = null;   // [round 3] every mech's parts and state at PARTS_MINUTES (lines, built once)
  return {
    step(s) {
      for (let k = 0; k < s.events.count; k++) {
        const e = s.events.at ? s.events.at(k) : s.events.list[k];
        if (e.type === EV.SF_SHOP && e.a >= 0 && e.a < n) spent[e.a] += e.c;
        else if (e.type === EV.SF_BOSS_KILLED) bossKills.push({ min: s.tick / s.hz / 60, tier: s.jungle?.camps[e.a]?.tier, team: e.b });
        else if (e.type === EV.MECH_DESTROYED && e.a >= 0 && e.a < n) {
          deaths++;
          const m = s.mechs[e.a];
          const r = s.steelfront.towerRange;
          for (const st of s.steelfront.list) {
            if (st.alive && st.team !== m.team && st.kind === SF_KIND.TOWER && dist(st.x, st.z, e.x, e.z) <= r) { towerDeaths++; break; }
          }
        }
      }
      if (s.tick % s.hz !== 0) return;   // once a second
      if (parts === null && s.tick >= PARTS_MINUTES * 60 * s.hz) {
        parts = s.mechs.map((m, i) => `mech ${i} team ${m.team}: ${partsOf(s, i)}; ${botLine(s, i)}`);
      }
      for (let i = 0; i < n; i++) {
        if (fullT3[i] < 0 && s.shop && kitTiers(s, i, kit).min >= T3) fullT3[i] = s.tick / s.hz / 60;
        const P = s.brains[i]?.moba;
        if (P && s.mechs[i].alive) modeTicks[P.mode]++;
      }
    },
    report(A, minutes) {
      const start = A.data.sf.money.start;
      const perMin = Array.from(spent, (v, i) => (sim.steelfront.money[i] + v - start) / Math.max(minutes, 1e-6));
      const best = Math.max(...perMin);
      const mean = perMin.reduce((a, b) => a + b, 0) / Math.max(1, n);
      const t3 = Array.from(fullT3, (v) => (v < 0 ? '-' : v.toFixed(1)));
      const have = Array.from(fullT3).filter((v) => v >= 0).sort((a, b) => a - b);
      const modes = Object.keys(MOBA_MODE).map((k) => `${k} ${(modeTicks[MOBA_MODE[k]] / 60).toFixed(0)}`).join(', ');
      A.log(`     (bots pace ${minutes.toFixed(1)} min: money / min best ${best.toFixed(0)}, mean ${mean.toFixed(0)}`
        + ` [${perMin.map((v) => v.toFixed(0)).join(' ')}]; full T3 at min [${t3.join(' ')}]`
        + ` (first ${have.length ? have[0].toFixed(1) : '-'}, ${have.length} / ${n}); goal: best ~25, mean ~35)`);
      A.log(`     (bosses: ${bossKills.map((b) => `T${b.tier} by ${b.team} at ${b.min.toFixed(1)}`).join(', ') || 'none'};`
        + ` deaths ${deaths}, under an enemy tower ${towerDeaths}; bot minutes per mode: ${modes})`);
      if (parts) for (const p of parts) A.log(`     (${PARTS_MINUTES}. min ${p})`);
      else A.log(`     (${PARTS_MINUTES}. min: the match ended before)`);
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------- all

export async function botChecks(A) {
  A.log('\n<b>[C130] Steelfront bots</b>');
  if (!A.data.catalog || !A.data.sf.bots) { A.check(false, 'bots: workshop catalog and data bots loaded'); return; }
  roleChecks(A);
  shopPlanChecks(A);
  navChecks(A);
  towerChecks(A);
  lastHitChecks(A);
  monsterChecks(A);
  farmChecks(A);
  junglerChecks(A);
  defenceChecks(A);
  bossChecks(A);
  determinismChecks(A);
}
