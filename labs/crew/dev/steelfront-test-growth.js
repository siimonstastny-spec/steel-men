// STEEL MEN: Crew - headless checks of block C145 (src/sim/steelfrontGrowth.js, damage.js, abilities.js attackFactor,
// steelfrontShop.js shopItemPrice): run by dev/steelfront-test.js (all checks, or only these with ?only=growth). The helpers
// (makeSim, ready, buy, ...) come from steelfront-test.js through `A`.
//
//   growth curve    growthAt at 4:00 / 4:59 / 5:00 / 6:00 / 54:59 / 55:00 = 1 / 1 / 1 / 1.02 / 1.98 / 2; the sim sets mech.growth
//                   from its tick; hidden: a hit at x2 takes half the base HP (stored numbers / max unchanged), own weapons x2
//   shield + T1     at the start every team buys its T1 shield + its dearest T1 weapon, then a second T1 weapon is refused
//   two states      [round 2] lowered = plain C8 side cover, raised = giant capacity + legs covered, no jump of the bar
//   wave on shield  a mech with a raised shield faces a whole wave (6 light + 1 heavy, towers silent) for the time the
//                   slowest T1 melee weapon of all factions needs to kill that wave: [C151 round 2, user 2026-12-17
//                   "0,7×, vlnu skoro"] the wave nearly drains the raised shield (at least WAVE_DRAIN_MIN of its capacity
//                   taken, or broken) and the mech lives (the overflow past an empty shield goes to the armour)
//   recovery        a lowered shield recovers only after regenDelay without a hit, at regenPerSecond; a raised one never

import { EV } from '../src/sim/events.js';
import { damageMech, armShieldCover } from '../src/sim/damage.js';
import { attackFactor } from '../src/sim/abilities.js';
import { yawOf } from '../src/sim/math.js';
import { placeWaveUnit } from '../src/sim/vehicles.js';
import { growthAt, prepareGrowthRules, armShieldScale } from '../src/sim/steelfrontGrowth.js';
import { shopItems, isShieldPart, sustainedDps, loadoutItem, SHOP_DENY } from '../src/sim/steelfrontShop.js';
import { steelfrontShopData } from '../src/net/matchSetup.js';

const GROWTH_EPS = 1e-9;
const MINUTE = 60;
const BEHIND = 30;                 // m behind the mech a "no cover" hit comes from
const WAVE_DISTANCE = 40;          // m from the shield mech the placed wave stands (< light range 80, inside sight)
const WAVE_SPREAD = 4;             // m between the placed tanks across the line (inside the raised cone +-75 deg)
const WAVE_CLEAR = 7;              // m from every obstacle a placed tank keeps
const WAVE_DIRECTIONS = 16;        // directions tried around the free spot for the wave line
const MELEE_EFFICIENCY = 0.6;      // share of the time a T1 melee mech really hits (walking between tanks, misses) - data shield._capacity
const WAVE_DRAIN_MIN = 0.85;       // [C151 r2] share of the shield capacity the wave must take at least ("skoro vyčerpá")
const REGEN_EARLY = 0.5;          // s before regenDelay ends: nothing recovered yet
const REGEN_RUN = 2;               // s of recovery measured after the delay
const REGEN_SLACK = 0.05;          // share of the expected recovery allowed off (tick rounding)
const RAISE_SECONDS = 2;           // s held raised: no recovery

/** Every check of the block (A = steelfront-test.js helpers) */
export async function growthChecks(A) {
  if (!A.data.sf.growth || !A.data.sf.shield) { A.check(false, 'C145: data/steelfront.json has growth and shield'); return; }
  curveChecks(A);
  simGrowthChecks(A);
  if (!A.data.catalog) { A.check(false, 'C145: workshop catalog for the shop / shield checks'); return; }
  startKitChecks(A);
  twoStateChecks(A);
  waveShieldCheck(A);
  regenChecks(A);
}

function curveChecks(A) {
  const R = prepareGrowthRules(A.data.sf.growth);
  const at = (min, sec = 0) => growthAt(R, min * MINUTE + sec);
  const want = [[4, 0, 1], [4, 59, 1], [5, 0, 1], [6, 0, 1.02], [54, 59, 1.98], [55, 0, 2]];
  const bad = want.filter(([m, s, g]) => Math.abs(at(m, s) - g) > GROWTH_EPS);
  A.check(bad.length === 0, 'growth: x1 until 5:59, 6:00 x1.02, 55:00 x2 (every whole minute from minute 5 +2 %)',
    want.map(([m, s]) => `${m}:${String(s).padStart(2, '0')} x${at(m, s).toFixed(2)}`).join(', '));
}

function simGrowthChecks(A) {
  const sim = A.makeSim({ over: { startDelay: 0 }, sfOver: A.noWaves });
  A.ready(sim);
  const m = sim.mechs[0];
  // the match clock = the HUD time (roundSeconds: stats.ticks); sim.tick moves with it
  const stepAt = (seconds) => { sim.tick = sim.stats.ticks = A.ticks(sim, seconds) - 1; sim.step(); return m.growth; };
  const g4 = stepAt(4 * MINUTE), g5 = stepAt(5 * MINUTE), g6 = stepAt(6 * MINUTE), g55 = stepAt(55 * MINUTE);
  A.check(g4 === 1 && g5 === 1 && Math.abs(g6 - 1.02) < GROWTH_EPS && Math.abs(g55 - 2) < GROWTH_EPS
    && sim.mechs.every((o) => o.growth === g55), 'growth: every mech of the simulation gets the multiplier from the match tick (4. / 5. / 6. / 55. min)',
  `x${g4} / x${g5} / x${g6.toFixed(2)} / x${g55.toFixed(2)}`);
  // hidden: at x2 a hit from behind (no arm shield) takes half as much stored HP; the part's max stays the base one
  const core = m.def.corePart;
  const max = m.def.parts[core].hp;
  m.partHp[core] = max;
  m.shield = 0;   // the energy shield (C4) would take a share first
  m.protect = 0;  // the respawn protection after the lift ignores hits
  const before = m.partHp[core];
  const yaw = m.legYaw + m.twist;
  damageMech(sim, m, core, 100, -1, m.x + Math.sin(yaw) * BEHIND, m.z + Math.cos(yaw) * BEHIND, m.x, 0, m.z);
  const taken = before - m.partHp[core];
  A.check(Math.abs(taken - 50) < 1e-6 && m.def.parts[core].hp === max, 'growth x2: a hit of 100 takes 50 stored HP (HP x2, hidden: max / HUD numbers stay the base ones)',
    `taken ${taken.toFixed(2)}, max ${max}`);
  const w = m.arms[0]?.weapon;
  const f2 = w ? attackFactor(m, w) : 0;
  m.growth = 1;
  const f1 = w ? attackFactor(m, w) : 0;
  A.check(w && Math.abs(f2 - 2 * f1) < 1e-9, 'growth x2: the mech\'s own weapons deal x2 (attackFactor)', `x${f1} -> x${f2}`);
}

/** [C145] Team t's T1 shield item and its T1 weapon arms (sim prices) */
function teamArms(sim, t) {
  const items = shopItems(sim, t);
  const C = sim.shop.catalog;
  const shields = [], weapons = [];
  items.forEach((it, k) => {
    if (it.section !== 'arm' || it.tier !== 1 || !(it.price > 0)) return;
    (isShieldPart(C.parts[it.id], C.config) ? shields : weapons).push(k);
  });
  return { items, shields, weapons };
}

function startKitChecks(A) {
  const sim = A.shopSim();
  A.ready(sim);
  const res = [];
  let allOk = true;
  for (const t of [0, 1]) {
    const i = A.teamMechs(sim, t)[0];
    const { items, shields, weapons } = teamArms(sim, t);
    if (shields.length === 0 || weapons.length === 0) { allOk = false; res.push(`team ${t}: no T1 shield / weapon`); continue; }
    const shield = shields.reduce((a, b) => (items[b].price < items[a].price ? b : a));
    const dear = weapons.reduce((a, b) => (items[b].price > items[a].price ? b : a));
    A.intoZone(sim, i, A.zoneOfTeam(sim, t));
    sim.steelfront.money[i] = A.data.sf.money.start;
    const b1 = A.buy(sim, i, 3, shield);
    A.run(sim, A.ticks(sim, A.data.sf.assembly.swapSeconds) + 1);
    const b2 = A.buy(sim, i, 2, dear);
    A.run(sim, A.ticks(sim, A.data.sf.assembly.swapSeconds) + 1);
    const cheap = weapons.reduce((a, b) => (items[b].price < items[a].price ? b : a));
    const b3 = A.buy(sim, i, 3, cheap);
    const ok = b1.shop.length === 1 && b2.shop.length === 1 && loadoutItem(sim, i, 3) === shield && loadoutItem(sim, i, 2) === dear
      && sim.steelfront.money[i] >= 0 && b3.denied[0]?.b === SHOP_DENY.MONEY;
    if (!ok) allOk = false;
    res.push(`team ${t} ${sim.shop.teams[t].faction}: ${items[shield].id} ${items[shield].price} (${b1.shop.length ? 'bought' : 'REFUSED'}) + `
      + `${items[dear].id} ${items[dear].price} (${b2.shop.length ? 'bought' : 'REFUSED'}), left ${sim.steelfront.money[i]}, `
      + `second weapon ${b3.denied[0]?.b === SHOP_DENY.MONEY ? 'refused' : 'NOT refused for money'}`);
  }
  A.check(allOk, 'start money: T1 shield + the dearest T1 weapon at once (every team), a second T1 weapon refused (money)',
    res.join('; '));
}

/**
 * [C145 round 2] Lowered = the plain C8 side cover (one stored HP = one damage), raised = the giant capacity and the legs
 * covered; the stored share does not change when the shield goes up or down (no jump of the bar).
 */
function twoStateChecks(A) {
  const sim = A.shopSim({ sfOver: silent(A) });
  A.ready(sim);
  const t = 0, i = A.teamMechs(sim, t)[0], m = sim.mechs[i];
  const { shields } = teamArms(sim, t);
  A.intoZone(sim, i, A.zoneOfTeam(sim, t));
  sim.steelfront.money[i] = 1e6;
  A.buy(sim, i, 3, shields[0]);
  A.run(sim, A.ticks(sim, A.data.sf.assembly.swapSeconds) + 1);
  const k = m.def.mounts.findIndex((mt) => mt.shieldRaise);
  const p = A.freeSpot(sim);
  A.place(m, p.x, p.z);
  A.run(sim, 1);
  if (k < 0) { A.check(false, 'two shield states: a shield mount'); return; }
  const mt = m.def.mounts[k];
  const core = m.def.corePart;
  const leg = m.def.parts.findIndex((pt) => pt.role === 'leg');
  const scale = armShieldScale(sim, m, k);
  const hit = (part, sx, sz) => { m.shield = 0; m.protect = 0; damageMech(sim, m, part, 100, -1, sx, sz, m.x, 0, m.z); };
  // lowered: a side direction its C8 cone covers
  let side = null;
  for (let a = 0; a < 360 && !side; a += 5) {
    const r = (a * Math.PI) / 180;
    const sx = m.x + Math.sin(r) * BEHIND, sz = m.z + Math.cos(r) * BEHIND;
    if (armShieldCover(sim, m, core, sx, sz) === k) side = { sx, sz };
  }
  const h0 = m.armShieldHp[k];
  if (side) hit(core, side.sx, side.sz);
  const lowDrop = h0 - m.armShieldHp[k];
  A.check(!!side && Math.abs(lowDrop - 100 * mt.shieldAbsorb) < 1e-6, 'lowered shield: plain C8 side cover (a 100 hit takes absorb x 100 of its pool, no giant capacity)',
    `drop ${lowDrop.toFixed(2)} (want ${(100 * mt.shieldAbsorb).toFixed(2)}), pool ${mt.shieldHp}`);
  // raising / lowering changes nothing stored (the bar does not jump)
  const cmd = sim.commands[i];
  const before = m.armShieldHp[k];
  cmd[mt.trigger] = true;
  A.run(sim, A.ticks(sim, 1));
  const up = m.armShieldHp[k];
  // raised: a hit on a LEG from the front goes into the shield, at the giant scale
  const yaw = m.legYaw + m.twist;
  const fx = m.x - Math.sin(yaw) * BEHIND, fz = m.z - Math.cos(yaw) * BEHIND;
  const legHp = m.partHp[leg];
  const s0 = m.armShieldHp[k];
  hit(leg, fx, fz);
  const raisedDrop = (s0 - m.armShieldHp[k]) * scale;
  const legTaken = legHp - m.partHp[leg];   // the rest; a guard of the shield part (C83) may cut it further
  // [C147] the share in effect: steelfront.json raisedAbsorb, never below the C108 floor (damage.armShieldRaisedAbsorb, 1)
  const ra = Math.max(A.data.sf.shield.raisedAbsorb, sim.world.damage.raisedAbsorb);
  const afterHit = m.armShieldHp[k];
  cmd[mt.trigger] = false;
  A.run(sim, A.ticks(sim, 1));   // < regenDelay: no recovery yet
  const down = m.armShieldHp[k];
  A.check(up === before && down === afterHit && Math.abs(raisedDrop - 100 * ra) < 1e-6 && legTaken <= 100 * (1 - ra) + 1e-6,
    'raised shield: covers the legs, holds the giant capacity; raising / lowering keeps the stored share (no jump)',
    `share ${(before / mt.shieldHp).toFixed(3)} -> up ${(up / mt.shieldHp).toFixed(3)}; leg hit: shield ${raisedDrop.toFixed(2)} (want ${100 * ra}), leg ${legTaken.toFixed(2)}`);
}

/** The slowest sustained DPS of a T1 melee weapon arm over every faction of the catalog (data shield._capacity: Hammer) */
function slowestT1Melee(A) {
  const C = A.data.catalog;
  let best = Infinity, name = '';
  for (const f of Object.keys(C.factions)) {
    const r = steelfrontShopData(A.data.sf, C, [f, f]);
    for (const it of r?.shop.items[f] ?? []) {
      const part = C.parts[it.id];
      const w = part?.weapon ? C.weapons[part.weapon.id] : null;
      if (it.section !== 'arm' || it.tier !== 1 || !w || w.type !== 'melee') continue;
      const d = sustainedDps(w);
      if (d > 0 && d < best) { best = d; name = it.id; }
    }
  }
  return { dps: best, name };
}

/** A free spot and a direction whose wave line (7 tanks across, WAVE_DISTANCE ahead) keeps WAVE_CLEAR from every obstacle */
function waveSpot(A, sim) {
  const p = A.freeSpot(sim);
  const obs = sim.world.arena.obstacles;
  const clear = (x, z) => obs.every((o) => Math.hypot(Math.max(o.minX - x, 0, x - o.maxX), Math.max(o.minZ - z, 0, z - o.maxZ)) >= WAVE_CLEAR);
  for (let k = 0; k < WAVE_DIRECTIONS; k++) {
    const a = (k / WAVE_DIRECTIONS) * Math.PI * 2;
    const fx = Math.sin(a), fz = Math.cos(a);
    const pts = [];
    for (let n = 0; n < 7; n++) {
      const side = (n - 3) * WAVE_SPREAD;
      pts.push({ x: p.x + fx * WAVE_DISTANCE - fz * side, z: p.z + fz * WAVE_DISTANCE + fx * side });
    }
    if (pts.every((q) => clear(q.x, q.z))) return { x: p.x, z: p.z, pts };
  }
  return null;
}

/** sfOver: no waves, towers silent (they would shoot the placed tanks / the test mech) */
const silent = (A) => (s) => { A.noWaves(s); s.structures.tower.damage = 0; };

function waveShieldCheck(A) {
  const sim = A.shopSim({ sfOver: silent(A) });
  A.ready(sim);
  const t = 0, i = A.teamMechs(sim, t)[0], m = sim.mechs[i];
  const { items, shields, weapons } = teamArms(sim, t);
  const melee = weapons.find((k) => !items[k].ranged) ?? weapons[0];
  A.intoZone(sim, i, A.zoneOfTeam(sim, t));
  sim.steelfront.money[i] = 1e6;
  A.buy(sim, i, 3, shields[0]);
  A.run(sim, A.ticks(sim, A.data.sf.assembly.swapSeconds) + 1);
  A.buy(sim, i, 2, melee);
  A.run(sim, A.ticks(sim, A.data.sf.assembly.swapSeconds) + 1);
  const k = m.def.mounts.findIndex((mt) => mt.shieldRaise);
  const spot = waveSpot(A, sim);
  if (k < 0 || !spot) { A.check(false, 'wave on a raised shield: shield mount and a free spot', `mount ${k}, spot ${!!spot}`); return; }
  A.place(m, spot.x, spot.z);
  const lane = 0;
  const roles = sim.vehicles.waves.roles;
  const units = spot.pts.map((q, n) => placeWaveUnit(sim, 1 - t, roles.indexOf(n === 3 ? 'heavy' : 'light'), lane, q.x, q.z));
  if (units.some((v) => !v)) { A.check(false, 'wave on a raised shield: 7 tanks placed'); return; }
  const ehp = Math.max(...[0, 1].map((kind) => units.reduce((s, v) => s + v.maxHp / (v.def.taken[kind] ?? 1), 0)));
  const slow = slowestT1Melee(A);
  const seconds = ehp / slow.dps / MELEE_EFFICIENCY;
  const yaw = yawOf(spot.pts[3].x - spot.x, spot.pts[3].z - spot.z);
  const cmd = sim.commands[i];
  cmd[m.def.mounts[k].trigger] = true;
  let broken = 0, absorbed = 0, hits = 0;
  for (let n = 0; n < A.ticks(sim, seconds) && m.alive; n++) {
    m.legYaw = m.prevLegYaw = yaw; m.twist = m.prevTwist = 0; cmd.aimYaw = yaw;   // aimYaw = torso target in the world
    sim.step();
    for (const e of A.eventsOf(sim, EV.ARM_SHIELD_BROKEN)) if (e.b === i) broken++;
    for (const e of A.eventsOf(sim, EV.ARM_SHIELD_HIT)) if (e.b === i) { absorbed += e.c; hits++; }
  }
  cmd[m.def.mounts[k].trigger] = false;
  const left = m.armShieldHp[k] * armShieldScale(sim, m, k);
  // [C151 round 2] user 2026-12-17 "0,7×, vlnu skoro": the wave nearly drains it (or breaks it), the mech lives
  const cap = A.data.sf.shield.capacity;
  const drained = broken > 0 ? 1 : Math.max(0, Math.min(1, 1 - left / cap));
  A.check(m.alive && hits > 0 && drained >= WAVE_DRAIN_MIN,
    `wave on a raised shield: ${(seconds).toFixed(0)} s (wave ${ehp.toFixed(0)} HP / slowest T1 melee ${slow.name} ${slow.dps.toFixed(0)} dps / ${MELEE_EFFICIENCY}) - the shield nearly drained (>= ${WAVE_DRAIN_MIN * 100} %), the mech lives`,
    `absorbed ${absorbed.toFixed(0)} in ${hits} hits, left ${left.toFixed(0)} of ${cap} (drained ${(drained * 100).toFixed(0)} %), broken ${broken}x, mech ${m.alive ? `${m.hp.toFixed(0)} / ${m.maxHp.toFixed(0)} HP` : 'DESTROYED'}`);
}

function regenChecks(A) {
  const sim = A.shopSim({ sfOver: silent(A) });
  A.ready(sim);
  const t = 0, i = A.teamMechs(sim, t)[0], m = sim.mechs[i];
  const { shields } = teamArms(sim, t);
  A.intoZone(sim, i, A.zoneOfTeam(sim, t));
  sim.steelfront.money[i] = 1e6;
  A.buy(sim, i, 3, shields[0]);
  A.run(sim, A.ticks(sim, A.data.sf.assembly.swapSeconds) + 1);
  const k = m.def.mounts.findIndex((mt) => mt.shieldRaise);
  const p = A.freeSpot(sim);
  A.place(m, p.x, p.z);   // out of the zone: its repair would refill the shield
  const S = A.data.sf.shield;
  const max = m.def.mounts[k].shieldHp;
  const scale = armShieldScale(sim, m, k);
  const half = max / 2;
  m.armShieldHp[k] = half;   // = a hit this tick (the stored HP dropped)
  A.run(sim, A.ticks(sim, S.regenDelay - REGEN_EARLY));
  const early = m.armShieldHp[k];
  A.run(sim, A.ticks(sim, REGEN_EARLY + REGEN_RUN));
  const gained = (m.armShieldHp[k] - half) * scale;
  const want = S.regenPerSecond * REGEN_RUN;
  A.check(early === half && Math.abs(gained - want) <= want * REGEN_SLACK + S.regenPerSecond * sim.dt * 2,
    `recovery: a lowered shield waits ${S.regenDelay} s, then +${S.regenPerSecond} / s (capacity units)`,
    `after ${S.regenDelay - REGEN_EARLY} s ${early === half ? 'unchanged' : 'CHANGED'}, then +${gained.toFixed(0)} in ${REGEN_RUN} s (want ~${want})`);
  // raised: no recovery
  const cmd = sim.commands[i];
  cmd[m.def.mounts[k].trigger] = true;
  A.run(sim, 1);
  const up0 = m.armShieldHp[k];
  A.run(sim, A.ticks(sim, RAISE_SECONDS));
  const up1 = m.armShieldHp[k];
  cmd[m.def.mounts[k].trigger] = false;
  A.check(m.shieldUp[k] > 0 && up1 === up0, 'recovery: a raised shield does not recover', `${(up0 * scale).toFixed(0)} -> ${(up1 * scale).toFixed(0)}`);
}
