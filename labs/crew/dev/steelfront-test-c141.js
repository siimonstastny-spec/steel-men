// STEEL MEN: Crew - headless checks of block C141 (Steelfront bots: tower hold, stall guard, lane offset, the T3 jungler's
// push, jungle roles with a human, gang; passable rubble in the bots' navigation). Run by dev/steelfront-test.js with the
// other bot checks (all, ?only=bots, ?only=botunits). Helpers (makeSim, ready, place, ...) through `A` as in
// steelfront-test-bots.js. Map = the mode's map (steelfront1).
//
//   rubble     the bots' grid and feelers: a standing tower blocks, its rubble does not (mobaNav navSync, navigation.js)
//   hold       a lane bot at an uncovered enemy tower never swings into its range (towerHold), 25 s
//   behind     a lane bot put behind its own tower box (its way down the lane through the box) gets past it
//   unstick    a bot that wants to walk but is pinned for a window starts a detour (unstick)
//   offset     lane bots walking their lane keep metres off its axis, the sides differ (laneOffset)
//   push       a jungler with the push kit leaves the jungle for the lane with the most enemy towers, stays >= 60 s,
//              moves only to a strictly weaker lane, never on a tie
//   roles      a human farming the jungle: the jungler finishes its camp and takes the empty lane; the jungle left empty:
//              the bot of the lane with two of the team (bot + human) takes it
//   gank       a quiet lane bot runs to a low-HP enemy mech on another lane and is back within gank.maxSeconds; a bot
//              pressed on its own lane does not go

import { SF_KIND, hitStructure } from '../src/sim/steelfront.js';
import { sumHp } from '../src/sim/damage.js';
import { MOBA_MODE, JUNGLE_ROLE, laneWp } from '../src/ai/MobaBrain.js';
import { mobaNav, cellOf, lineFree } from '../src/ai/mobaNav.js';
import { freeDistance } from '../src/ai/navigation.js';

const HOLD_SECONDS = 25;           // tower hold watched this long (> lane.towerHoldMaxSeconds 20 since round 2: the
                                   // walk back is inside the window and must not enter the range either)
const BEHIND_SECONDS = 40;         // the bot behind its own tower gets past it within this
const BEHIND_PAST = 15;            // ... m past the tower's place along its way
const PIN_WINDOWS = 2;             // unstick: a detour within this many sampleSeconds windows of being pinned
const OFFSET_SECONDS = 40;         // lane walk sampled this long
const OFFSET_MIN_SHARE = 0.3;      // mean distance from the axis >= this x the bot's offMetres (from the axis at the
                                   // start it walks straight to the offset point: ~0.5 on a long leg)
const PUSH_PICK_SECONDS = 5;       // the jungler picks its push lane within this
const PUSH_ARRIVE_SECONDS = 150;   // ... and arrives within this
const PUSH_SWITCH_SLACK = 5;       // s: it moves to the strictly weaker lane within minLaneStaySeconds + this
const PUSH_TIE_SECONDS = 120;      // a tie watched this long: no move
const ROLE_LEAVE_SECONDS = 150;    // the jungler takes a lane within playerFarmSeconds + this (its camp first)
const ROLE_TAKE_SECONDS = 260;     // the jungle taken within this after the human left it
const GANK_START_SECONDS = 3;      // a gang starts within this (cooldown cleared)
const GANK_PRESS_SECONDS = 5;      // a pressed bot stays this long
const FOE_HP_SHARE = 0.3;          // the gang's foe is left with this share of its parts' HP
const HUMAN_CAMP = 'camp_top_a_easy';   // the human farms near this camp ...
const HUMAN_CAMP_SHARE = 0.8;      // ... at this share of jungleRole.presenceRadius from it (outside the aggro range 28)
const HUMAN_LANE_POINT = { x: -150, z: 150 };   // then stands on the mid lane (steelfront1: the axis x = -z)
const GANK_BOT_AT = { x: -310, z: 100 };        // a top-lane bot of team A here (steelfront1)
const GANK_FOE_AT = { x: -150, z: 150 };        // the low-HP enemy on the mid lane (167 m away)
const PRESS_SHARE = 0.5;           // the pressing enemy stands this share of gank.safeRadius from the bot
const FAR = { x: 300, z: 300 };    // out of the way (team B's corner)

const bsim = (A, { waves = false, seed = 'steelfront-c141' } = {}) => A.makeSim({
  arena: A.data.modeArena, jungle: true, brains: true, kit: true, seed, over: { startDelay: 0 },
  sfOver: (s) => { if (!waves) A.noWaves(s); },
});
const dist = (ax, az, bx, bz) => Math.hypot(ax - bx, az - bz);
const planOf = (sim, i) => sim.brains[i]?.moba ?? null;
const laneOfId = (sim, id) => sim.world.steelfront.laneIndex[id];
const check = (A, ok, name, detail = '') => A.check(ok, `C141 bots: ${name}`, detail);

/** The lane walk without tanks: the waves count as started (MechBrain.keepWithWave then walks on; no tank comes) */
const lanesOpen = (sim) => { const W = sim.vehicles?.waves; if (W) W.count = Math.max(1, W.count); };

/** Bot i at (x, z) walking its plan's lane from there (no assembly visit) */
function putOnLane(A, sim, i, x, z) {
  const m = sim.mechs[i], B = sim.brains[i], P = planOf(sim, i);
  A.place(m, x, z);
  B.exiting = false;   // out of its bunker already (MechBrain.bunkerWays would walk it back to the doorway)
  B.sf.shopping = false;
  B.sf.lane = P.lane;
  B.sf.wp = laneWp(sim.world.steelfront.lanes[P.lane].points, m.team, x, z);
  B.thinkTimer = 0;
}

/** The first point of polyline pts walked from team `team`'s end that is within d of (tx, tz) (1 m steps) */
function laneApproach(pts, team, tx, tz, d) {
  const q = team === 0 ? pts : pts.slice().reverse();
  for (let k = 1; k < q.length; k++) {
    const a = q[k - 1], b = q[k];
    const n = Math.max(1, Math.ceil(dist(a.x, a.z, b.x, b.z)));
    for (let s = 0; s <= n; s++) {
      const x = a.x + (b.x - a.x) * (s / n), z = a.z + (b.z - a.z) * (s / n);
      if (dist(x, z, tx, tz) <= d) return { x, z };
    }
  }
  return null;
}

/** Distance from (x, z) to polyline pts */
function axisDist(pts, x, z) {
  let best = Infinity;
  for (let k = 1; k < pts.length; k++) {
    const a = pts[k - 1], b = pts[k];
    const sx = b.x - a.x, sz = b.z - a.z;
    const l2 = sx * sx + sz * sz;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - a.x) * sx + (z - a.z) * sz) / l2)) : 0;
    best = Math.min(best, dist(a.x + sx * t, a.z + sz * t, x, z));
  }
  return best;
}

/** Team 0 lane bots (plan role >= 0), mech 0 included (the test's autoPlayer) */
const laneBots = (A, sim, t = 0) => A.teamMechs(sim, t).filter((i) => planOf(sim, i) && planOf(sim, i).role >= 0);
const junglerOf = (A, sim, t = 0) => A.teamMechs(sim, t).find((i) => planOf(sim, i)?.role === JUNGLE_ROLE);
const killStructure = (sim, si, owner) => { const s = sim.steelfront.list[si]; hitStructure(sim, si, 1e12, owner, s.x, 3, s.z); };

// ---------------------------------------------------------------------------------------------------------------- checks

function rubbleChecks(A) {
  const sim = bsim(A);
  A.ready(sim);
  const nav = mobaNav(sim);
  const list = sim.steelfront.list;
  const ti = list.findIndex((s) => s.id === 'b_top_t1');
  const owner = A.teamMechs(sim, 0)[0];
  if (ti < 0) { check(A, false, 'rubble: tower b_top_t1 on the map'); return; }
  const s = list[ti];
  const r = sim.rules.mech.radius;
  const span = s.hw + 2 * r + 6;
  const x0 = s.x - span, x1 = s.x + span;
  const cellBefore = nav.blocked[cellOf(nav, s.x, s.z)];
  const lineBefore = lineFree(nav, x0, s.z, x1, s.z);
  const feelBefore = freeDistance(sim, x0, s.z, 1, 0, x1 - x0, r, 1, -1);
  killStructure(sim, ti, owner);
  sim.step();
  const lineAfter = lineFree(nav, x0, s.z, x1, s.z);   // syncs the grid
  const cellAfter = nav.blocked[cellOf(nav, s.x, s.z)];
  const feelAfter = freeDistance(sim, x0, s.z, 1, 0, x1 - x0, r, 1, -1);
  check(A, cellBefore === 1 && !lineBefore && feelBefore < x1 - x0 - 1e-6 && !s.alive && cellAfter === 0 && lineAfter
    && feelAfter >= x1 - x0 - 1e-6, 'a standing tower blocks the bots\' grid and feelers, its rubble does not (C140 box.pass)',
  `cell ${cellBefore} -> ${cellAfter}, free line ${lineBefore} -> ${lineAfter}, feeler ${feelBefore.toFixed(1)} -> ${feelAfter.toFixed(1)} of ${(x1 - x0).toFixed(1)} m, grid version ${nav.version}`);
}

function holdChecks(A) {
  const sim = bsim(A);
  A.ready(sim);
  lanesOpen(sim);
  const i = laneBots(A, sim).find((j) => j !== 0) ?? laneBots(A, sim)[0];
  const P = planOf(sim, i), m = sim.mechs[i];
  const pts = sim.world.steelfront.lanes[P.lane].points;
  const list = sim.steelfront.list;
  // the first enemy tower on its lane (from its own end)
  let ti = -1, best = Infinity;
  for (let k = 0; k < list.length; k++) {
    const s = list[k];
    if (s.kind !== SF_KIND.TOWER || s.team === m.team || s.lane !== P.lane) continue;
    const d = dist(s.x, s.z, pts[0].x, pts[0].z);
    if (d < best) { best = d; ti = k; }
  }
  if (ti < 0) { check(A, false, 'hold: an enemy tower on the bot\'s lane'); return; }
  const s = list[ti];
  const r = sim.steelfront.towerRange + P.P.lane.towerMargin;
  const at = laneApproach(pts, m.team, s.x, s.z, r + P.P.lane.holdBand * 0.5);
  if (!at) { check(A, false, 'hold: a lane point before the tower'); return; }
  putOnLane(A, sim, i, at.x, at.z);
  // [round 2] review: team B's bots fought it there (its result hung on their fight) - they stand in their corner now
  for (const k of A.teamMechs(sim, 1)) { sim.brains[k] = null; A.place(sim.mechs[k], FAR.x, FAR.z); }
  let entries = 0, inside = false, insideTicks = 0, held = 0, nearest = Infinity;
  for (let t = 0; t < A.ticks(sim, HOLD_SECONDS) && m.alive; t++) {
    sim.step();
    const d = dist(m.x, m.z, s.x, s.z);
    nearest = Math.min(nearest, d);
    const now = d < r;
    if (now && !inside) entries++;
    if (now) insideTicks++;
    if (P.holding) held++;
    inside = now;
  }
  check(A, m.alive && entries === 0, `a lane bot at an uncovered enemy tower holds at its edge, never swings into its range (${HOLD_SECONDS} s)`,
    `entries ${entries}, ${(insideTicks / sim.hz).toFixed(1)} s inside, nearest ${nearest.toFixed(1)} m of ${r.toFixed(1)}, holding ${(held / sim.hz).toFixed(1)} s, alive ${m.alive}`);
}

function behindChecks(A) {
  const sim = bsim(A);
  A.ready(sim);
  lanesOpen(sim);
  const i = laneBots(A, sim).find((j) => j !== 0 && planOf(sim, j).lane === laneOfId(sim, 'top'));
  if (i === undefined) { check(A, false, 'behind: a top-lane bot of team A'); return; }
  const P = planOf(sim, i), m = sim.mechs[i];
  const pts = sim.world.steelfront.lanes[P.lane].points;
  const list = sim.steelfront.list;
  // its own top tower nearest to the lane's middle point, the bot put behind it (on its far side from the way on)
  let ti = -1, best = Infinity;
  const mid = pts[Math.floor(pts.length / 2)];
  for (let k = 0; k < list.length; k++) {
    const s = list[k];
    if (s.kind !== SF_KIND.TOWER || s.team !== m.team || s.lane !== P.lane) continue;
    const d = dist(s.x, s.z, mid.x, mid.z);
    if (d < best) { best = d; ti = k; }
  }
  if (ti < 0) { check(A, false, 'behind: an own tower on the top lane'); return; }
  const s = list[ti];
  const r = sim.rules.mech.radius;
  // team 0 walks the top lane from (-310, 250) towards -z: behind = +z of the tower
  putOnLane(A, sim, i, s.x, s.z + s.hd + r + 1);
  const start = s.z;
  const n = A.runUntil(sim, () => !m.alive || m.z < start - BEHIND_PAST, A.ticks(sim, BEHIND_SECONDS));
  check(A, m.alive && m.z < start - BEHIND_PAST, `a lane bot behind its own tower box gets past it within ${BEHIND_SECONDS} s`,
    `${(n / sim.hz).toFixed(1)} s, at (${m.x.toFixed(0)}, ${m.z.toFixed(0)}), tower (${s.x.toFixed(0)}, ${s.z.toFixed(0)}), detours ${P.unstickCount}`);
}

function unstickChecks(A) {
  const sim = bsim(A);
  A.ready(sim);
  lanesOpen(sim);
  const i = laneBots(A, sim).find((j) => j !== 0) ?? laneBots(A, sim)[0];
  const P = planOf(sim, i), m = sim.mechs[i];
  const U = P.P.unstick;
  const pts = sim.world.steelfront.lanes[P.lane].points;
  const k = Math.min(1, pts.length - 1);
  const x = (pts[0].x + pts[k].x) / 2, z = (pts[0].z + pts[k].z) / 2;
  putOnLane(A, sim, i, x, z);
  const before = P.unstickCount;
  let n = 0;
  for (; n < A.ticks(sim, U.sampleSeconds * PIN_WINDOWS) && P.unstickCount === before; n++) {
    A.place(m, x, z);   // pinned: it wants to walk on the lane, it never moves
    sim.step();
  }
  check(A, P.unstickCount > before && P.detourTime > 0, `a bot pinned while it wants to walk starts a detour within ${PIN_WINDOWS} x ${U.sampleSeconds} s`,
    `${(n / sim.hz).toFixed(1)} s, detours ${P.unstickCount - before}, detour point (${P.detourPt.x.toFixed(0)}, ${P.detourPt.z.toFixed(0)})`);
}

function offsetChecks(A) {
  const sim = bsim(A);
  A.ready(sim);
  lanesOpen(sim);
  const bots = laneBots(A, sim);
  for (const i of bots) {
    const P = planOf(sim, i);
    const p = sim.world.steelfront.lanes[P.lane].points[0];
    putOnLane(A, sim, i, p.x, p.z);
  }
  const sum = new Map(), cnt = new Map();
  for (let t = 0; t < A.ticks(sim, OFFSET_SECONDS); t++) {
    sim.step();
    for (const i of bots) {
      const B = sim.brains[i], P = planOf(sim, i), m = sim.mechs[i];
      if (!m.alive || B.visible || !B.forced || P.mode !== MOBA_MODE.LANE || P.holding) continue;
      const d = axisDist(sim.world.steelfront.lanes[P.lane].points, m.x, m.z);
      sum.set(i, (sum.get(i) ?? 0) + d);
      cnt.set(i, (cnt.get(i) ?? 0) + 1);
    }
  }
  const rows = bots.map((i) => {
    const P = planOf(sim, i);
    const mean = cnt.get(i) ? sum.get(i) / cnt.get(i) : 0;
    return { i, mean, want: P.offMetres, side: P.offSide, ok: P.offMetres <= 0 || mean >= P.offMetres * OFFSET_MIN_SHARE };
  });
  const sides = new Set(rows.map((q) => q.side));
  check(A, rows.length > 0 && rows.every((q) => q.ok) && sides.size > 1,
    `lane bots walking their lane keep >= ${OFFSET_MIN_SHARE} x their offset off the axis, not all on one side`,
    rows.map((q) => `mech ${q.i}: mean ${q.mean.toFixed(1)} m (offset ${q.want} side ${q.side})`).join('; '));
}

function pushChecks(A) {
  const sim = bsim(A);
  A.ready(sim);
  lanesOpen(sim);
  const j = junglerOf(A, sim);
  if (j === undefined) { check(A, false, 'push: a jungler in team A'); return; }
  const P = planOf(sim, j), m = sim.mechs[j];
  // [round 2] this plan only (review: the shared rules made team B's jungler push too): the push kit counts as there
  // (the kit measure itself is C130's kitTiers); its money stays 0 - the towers killed below pay the team, and a recall
  // for a part (priority over the push, as the brief says) delayed the move in QA round 2 (65 s)
  P.P = { ...P.P, push: { ...P.P.push, kitMin: 0 } };
  const broke = () => { sim.steelfront.money[j] = 0; };
  sim.brains[j].sf.shopping = false;
  const owner = A.teamMechs(sim, 0)[0];
  const list = sim.steelfront.list;
  const towersOf = (l) => list.map((s, k) => k).filter((k) => list[k].alive && list[k].team === 1 && list[k].lane === l
    && list[k].kind === SF_KIND.TOWER);
  const lanes = sim.world.steelfront.lanes.length;
  const top = laneOfId(sim, 'top');
  // one enemy tower down on every lane but top: top is the weakest
  for (let l = 0; l < lanes; l++) if (l !== top) killStructure(sim, towersOf(l)[0], owner);
  broke();
  const n1 = A.runUntil(sim, () => (broke(), P.pushing && P.pushLane >= 0), A.ticks(sim, PUSH_PICK_SECONDS));
  check(A, P.pushing && P.pushLane === top && P.mode === MOBA_MODE.LANE,
    'a jungler with the push kit leaves the jungle for the lane with the most enemy towers',
    `${(n1 / sim.hz).toFixed(1)} s, pushing ${P.pushing}, lane ${P.pushLane} (top ${top}), mode ${P.mode}, towers ${[...Array(lanes).keys()].map((l) => towersOf(l).length).join('/')}`);
  const n2 = A.runUntil(sim, () => (broke(), P.pushArrive >= 0), A.ticks(sim, PUSH_ARRIVE_SECONDS));
  if (P.pushArrive < 0) { check(A, false, `push: the jungler arrives on its lane within ${PUSH_ARRIVE_SECONDS} s`, `at (${m.x.toFixed(0)}, ${m.z.toFixed(0)}) alive ${m.alive}`); return; }
  // two top towers down: the others are strictly weaker now - it moves only after minLaneStaySeconds there
  const arrived = P.pushArrive;
  const tt = towersOf(top);
  killStructure(sim, tt[0], owner); killStructure(sim, tt[1], owner);
  const stay = P.P.push.minLaneStaySeconds;
  broke();
  const n3 = A.runUntil(sim, () => (broke(), P.pushLane !== top), A.ticks(sim, stay + PUSH_SWITCH_SLACK));
  const moved = (sim.tick - arrived) / sim.hz;
  check(A, P.pushLane !== top && moved >= stay && moved <= stay + PUSH_SWITCH_SLACK,
    `the pushing jungler stays >= ${stay} s on its lane, then moves to a strictly weaker one`,
    `arrived ${(n2 / sim.hz).toFixed(1)} s after the pick, moved ${moved.toFixed(1)} s after arriving to lane ${P.pushLane}; ${(n3 / sim.hz).toFixed(1)} s`);
  // the other two lanes now tie (2 / 2): no move between them. [round 2] a move after a tower of its lane fell (the
  // jungler pushes it: then the other lane is strictly weaker, a right move) does not count - only moves while tied
  const chosen = P.pushLane;
  const other = [...Array(lanes).keys()].find((l) => l !== top && l !== chosen);
  let changes = 0, last = chosen, tied = 0;
  for (let t = 0; t < A.ticks(sim, PUSH_TIE_SECONDS); t++) {
    broke();
    sim.step();
    const tie = towersOf(chosen).length === towersOf(other).length;
    if (tie) tied++;
    if (P.pushLane !== last) { if (tie) changes++; last = P.pushLane; }
  }
  check(A, changes === 0, `on a tie the pushing jungler keeps its lane (${PUSH_TIE_SECONDS} s)`,
    `lane ${chosen}, changes while tied ${changes}, tied ${(tied / sim.hz).toFixed(1)} s, towers ${[...Array(lanes).keys()].map((l) => towersOf(l).length).join('/')}`);
}

function roleChecks(A) {
  const sim = bsim(A);
  A.ready(sim);
  const R = A.data.sf.bots.jungleRole;
  const j = junglerOf(A, sim);
  if (j === undefined || !sim.jungle) { check(A, false, 'roles: a jungler and the jungle'); return; }
  const P = planOf(sim, j);
  // mech 0 = the human (no brain: it stands where the test puts it)
  sim.brains[0] = null;
  const human = sim.mechs[0];
  const camp = sim.jungle.camps.find((e) => e.id === HUMAN_CAMP);
  const k = R.presenceRadius * HUMAN_CAMP_SHARE;
  const hx = camp.x + (camp.x > 0 ? -k : k), hz = camp.z;
  let leftAt = -1, campOpen = -1, placeAt = NONE_PLACE;
  const max1 = A.ticks(sim, R.playerFarmSeconds + ROLE_LEAVE_SECONDS);
  for (let t = 0; t < max1 && P.role === JUNGLE_ROLE; t++) {
    A.place(human, hx, hz);
    placeAt = P.mode === MOBA_MODE.JUNGLE ? P.place : NONE_PLACE;
    sim.step();
    if (P.role !== JUNGLE_ROLE) { leftAt = sim.tick; campOpen = placeAt >= 0 ? sim.jungle.up[placeAt] : -1; }
  }
  const mid = laneOfId(sim, 'mid');
  check(A, leftAt >= 0 && P.role === mid && campOpen !== 1,
    'a human farming the jungle: the jungler finishes its camp and takes the empty lane (mid)',
    `left at ${(leftAt / sim.hz).toFixed(0)} s, role ${P.role} (mid ${mid}), its camp then ${campOpen === 1 ? 'still up' : 'done / none'}, human alive ${human.alive}`);
  if (leftAt < 0) return;
  // the human goes to the mid lane (two of team A there): after the jungle stayed empty the mid bot takes it
  const ex = j;
  let taker = -1;
  const max2 = A.ticks(sim, ROLE_TAKE_SECONDS);
  for (let t = 0; t < max2 && taker < 0; t++) {
    A.place(human, HUMAN_LANE_POINT.x, HUMAN_LANE_POINT.z);
    sim.step();
    taker = A.teamMechs(sim, 0).find((i) => planOf(sim, i)?.role === JUNGLE_ROLE) ?? -1;
  }
  check(A, taker === ex, 'the jungle left empty is taken by the bot of the lane with two of the team (bot + human)',
    `taker ${taker} (expected ${ex}) after ${((sim.tick - leftAt) / sim.hz).toFixed(0)} s, human alive ${human.alive}`);
}
const NONE_PLACE = -1;

function gankChecks(A) {
  const sim = bsim(A);
  A.ready(sim);
  const G = A.data.sf.bots.gank;
  const i = laneBots(A, sim).find((q) => q !== 0 && planOf(sim, q).lane === laneOfId(sim, 'top'));
  const foes = A.teamMechs(sim, 1);
  if (i === undefined || foes.length < 2) { check(A, false, 'gank: a top-lane bot of team A and two foes'); return; }
  const P = planOf(sim, i), m = sim.mechs[i];
  const [f, g] = foes;
  sim.brains[f] = null; sim.brains[g] = null;   // the foes stand
  const foe = sim.mechs[f], presser = sim.mechs[g];
  for (const k of foes) if (k !== f && k !== g) A.place(sim.mechs[k], FAR.x, FAR.z);
  putOnLane(A, sim, i, GANK_BOT_AT.x, GANK_BOT_AT.z);
  for (let p = 0; p < foe.partHp.length; p++) foe.partHp[p] *= FOE_HP_SHARE;
  sumHp(foe);
  A.place(foe, GANK_FOE_AT.x, GANK_FOE_AT.z);
  P.gankCool = 0;
  // pressed: an enemy mech near the bot on its own lane - it stays
  let went = false;
  for (let t = 0; t < A.ticks(sim, GANK_PRESS_SECONDS); t++) {
    A.place(presser, m.x + G.safeRadius * PRESS_SHARE, m.z);
    A.place(foe, GANK_FOE_AT.x, GANK_FOE_AT.z);
    sim.step();
    if (P.gank >= 0) went = true;
  }
  check(A, !went, 'a bot pressed on its own lane (an enemy mech within gank.safeRadius) does not gang');
  A.place(presser, FAR.x, FAR.z);
  const mid = laneOfId(sim, 'mid');
  P.gankCool = 0;
  const n1 = A.runUntil(sim, () => P.gank >= 0, A.ticks(sim, GANK_START_SECONDS));
  check(A, P.gank === mid && P.gankFoe === f, 'a quiet lane bot gangs a low-HP enemy mech on the near mid lane',
    `${(n1 / sim.hz).toFixed(1)} s, gang lane ${P.gank} (mid ${mid}), foe ${P.gankFoe} (${f}), ${dist(m.x, m.z, foe.x, foe.z).toFixed(0)} m`);
  if (P.gank < 0) return;
  let nearest = Infinity;
  const n2 = A.runUntil(sim, () => { nearest = Math.min(nearest, dist(m.x, m.z, foe.x, foe.z)); return P.gank < 0; },
    A.ticks(sim, G.maxSeconds + 2 * A.data.sf.bots.planSeconds + 1));
  const back = n2 / sim.hz;
  A.run(sim, A.ticks(sim, 1));
  check(A, P.gank < 0 && back <= G.maxSeconds + 2 && P.lane === P.role,
    `the gang ends within gank.maxSeconds (${G.maxSeconds} s) and the bot goes back to its lane`,
    `${back.toFixed(1)} s, came within ${nearest.toFixed(0)} m of the foe, foe alive ${foe.alive}, lane ${P.lane} (role ${P.role}), cooldown ${P.gankCool.toFixed(0)} s`);
}

// ---------------------------------------------------------------------------------------------------------------- all

export async function c141Checks(A) {
  A.log('\n<b>[C141] Steelfront bots: tower, stall, lane offset, push, jungle roles, gang</b>');
  if (!A.data.catalog || !A.data.sf.bots) { A.check(false, 'C141 bots: workshop catalog and data bots loaded'); return; }
  rubbleChecks(A);
  holdChecks(A);
  behindChecks(A);
  unstickChecks(A);
  offsetChecks(A);
  pushChecks(A);
  roleChecks(A);
  gankChecks(A);
}
