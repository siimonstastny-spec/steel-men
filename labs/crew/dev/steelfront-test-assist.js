// STEEL MEN: Crew - headless checks of block C148 (src/sim/steelfrontAssist.js, steelfront.js awardKill assists, monsters.js
// camp mode: a far shooter is chased): run by dev/steelfront-test.js (all checks, or only these with ?only=assist). The
// helpers (makeSim, ready, place, ...) come from steelfront-test.js through `A`.
//
//   mech assist     a sniper 150 m away damages an enemy mech, a mate kills it: the sniper gets the assist money (MONEY
//                   reason ASSIST), a mate as far away without damage nothing; kill > assist >= nearby; a mate nearby that
//                   also hit gets ONE payment (the assist); a hit older than assistSeconds.mech pays nothing
//   real path       the same through a projectile kill in a tick (stepSteelfront): the MONEY event of the sniper is ASSIST
//   tank assist     a hit on a wave tank (EV.VEHICLE_HIT of a tick) + a kill by a mate: unit assist money
//   camp assist     a hit on a camp monster + a kill by a mate: the camp's assist money
//   far shot        [Dodatek] a camp monster hit from 100 m takes the shooter and runs at it, its camp mates too; past its
//                   leash it walks home and is healed

import { EV } from '../src/sim/events.js';
import { awardKill, KILL, MONEY_REASON, assistAmount } from '../src/sim/steelfront.js';
import { damageMech } from '../src/sim/damage.js';
import { damageVehicle, placeWaveUnit } from '../src/sim/vehicles.js';
import { damageMonster } from '../src/sim/monsters.js';
import { JUNGLE_KIND, placeMonster } from '../src/sim/steelfrontJungle.js';
import { groundAt } from '../src/sim/barriers.js';
import { WEAPON_KIND } from '../src/sim/world.js';

const SNIPER_RANGE = 150;      // m from the victim the sniper stands (far past money.nearbyRadius)
const NEAR = 20;               // m from the victim a "nearby" mate stands
const SNIPE_DAMAGE = 10;       // HP of the sniper's hit
const FAR_SHOT = 100;          // m from a camp monster the far shooter stands (Dodatek)
const CHASE_SECONDS = 3;       // s the monster has to start running at the shooter
const LEASH_MAX_SECONDS = 60;  // s it may take to give up and come home
const HOME_SLACK = 3;          // m from its spot that counts as home
const REHIT_SECONDS = 1;       // [C148 r2] s between the far shooter's hits until the monster passes its leash (< calmSeconds)
const KILL_MAX_SECONDS = 2;    // s the projectile kill may take
const NONE = -1;

const dist = (ax, az, bx, bz) => Math.hypot(ax - bx, az - bz);

/** Every check of the block (A = steelfront-test.js helpers) */
export async function assistChecks(A) {
  A.log('\n<b>[C148] assists, far shots at the jungle</b>');
  mechAssistChecks(A);
  realPathCheck(A);
  tankAssistCheck(A);
  campAssistCheck(A);
  farShotChecks(A);
  busyCheck(A);
}

/** [C148 r2] a monster fighting a mech within aggroLose is NOT pulled off it by a far sniper (review C147/C148 point 2) */
function busyCheck(A) {
  const sim = jsim(A);
  A.ready(sim);
  const J = sim.jungle;
  const c = J.camps.findIndex((e) => e.kind === JUNGLE_KIND.CAMP);
  const m = placeMonster(sim, c, 0);
  const near = sim.mechs[1], far = sim.mechs[0];
  const lose = sim.world.defense.types[m.type].aggroLose;
  A.place(near, m.x + Math.min(10, lose * 0.5), m.z);
  const l = Math.hypot(m.x, m.z) || 1;
  A.place(far, m.x - (m.x / l) * FAR_SHOT, m.z - (m.z / l) * FAR_SHOT);
  near.protect = far.protect = 1e6;
  damageMonster(sim, m.slot, 1, 1, m.x, m.height * 0.5, m.z);   // the near mech first: its target
  const first = m.target;
  damageMonster(sim, m.slot, 1, 0, m.x, m.height * 0.5, m.z);   // then the far sniper
  A.check(first === 1 && m.target === 1, `C148 r2: a far sniper (${FAR_SHOT} m) does not pull a camp monster off the mech it fights`,
    `target after the near hit ${first}, after the sniper ${m.target}`);
}

/** A ready sim without waves; team 0: killer k, sniper s, other f; team 1 victim v (all placed) */
function duelSetup(A) {
  const sim = A.makeSim({ over: { startDelay: 0 }, sfOver: A.noWaves });
  A.ready(sim);
  const [k, s, f] = A.teamMechs(sim, 0);
  const v = A.teamMechs(sim, 1)[0];
  A.place(sim.mechs[v], -90, -20);
  A.place(sim.mechs[k], -100, -20);
  A.place(sim.mechs[s], -90 + SNIPER_RANGE, -20);
  A.place(sim.mechs[f], -90 - SNIPER_RANGE, -20);
  for (const m of sim.mechs) m.protect = 0;
  return { sim, k, s, f, v, V: sim.mechs[v] };
}

const snipe = (sim, V, s) => damageMech(sim, V, V.def.corePart, SNIPE_DAMAGE, s, sim.mechs[s].x, sim.mechs[s].z, V.x, V.def.aimY, V.z);

function mechAssistChecks(A) {
  const { check } = A;
  const M = (sim) => sim.world.steelfront.money;
  {
    const { sim, k, s, f, v, V } = duelSetup(A);
    const W = M(sim);
    snipe(sim, V, s);
    const m0 = Array.from(sim.steelfront.money);
    awardKill(sim, KILL.MECH, V.team, k, V.x, V.z, v, NONE, NONE, v);
    const d = (i) => sim.steelfront.money[i] - m0[i];
    const want = assistAmount(W, W.mechKill, W.mechNearby);
    const ev = A.eventsOf(sim, EV.MONEY).find((e) => e.a === s);
    check(d(s) === want && want >= W.mechNearby && W.mechKill > want && d(k) === W.mechKill && d(f) === 0
      && ev?.b === MONEY_REASON.ASSIST,
    `C148: a sniper ${SNIPER_RANGE} m away that damaged the victim gets the assist (kill > assist >= nearby), a far mate without damage nothing`,
    `killer +${d(k)}, sniper +${d(s)} (want ${want}, reason ${ev?.b}), far +${d(f)}`);
  }
  {
    // a mate nearby that also hit: one payment (the assist), not assist + nearby
    const { sim, k, s, v, V } = duelSetup(A);
    const W = M(sim);
    A.place(sim.mechs[s], V.x + NEAR, V.z);
    snipe(sim, V, s);
    const m0 = Array.from(sim.steelfront.money);
    awardKill(sim, KILL.MECH, V.team, k, V.x, V.z, v, NONE, NONE, v);
    const n = A.eventsOf(sim, EV.MONEY).filter((e) => e.a === s).length;
    check(sim.steelfront.money[s] - m0[s] === assistAmount(W, W.mechKill, W.mechNearby) && n === 1,
      'C148: a nearby mate that also damaged the victim is paid once (the assist, not + nearby)', `${n} payments`);
  }
  {
    // too old a hit: nothing
    const { sim, k, s, v, V } = duelSetup(A);
    const W = M(sim);
    snipe(sim, V, s);
    A.run(sim, A.ticks(sim, W.assistMechSeconds) + 2);
    for (const m of sim.mechs) m.protect = 0;
    const m0 = Array.from(sim.steelfront.money);
    awardKill(sim, KILL.MECH, V.team, k, V.x, V.z, v, NONE, NONE, v);
    check(sim.steelfront.money[s] === m0[s], `C148: a hit older than assistSeconds.mech (${W.assistMechSeconds} s) pays no assist`,
      `+${sim.steelfront.money[s] - m0[s]}`);
  }
}

/** The kill inside a tick (a projectile of the killer): stepSteelfront pays the sniper's assist */
function realPathCheck(A) {
  const { sim, k, s, V } = duelSetup(A);
  snipe(sim, V, s);
  const y = V.def.aimY + groundAt(sim.world.arena, V.x, V.z);
  const vy = V.legYaw + V.twist, fx = -Math.sin(vy), fz = -Math.cos(vy);
  const speed = 200, from = 6;
  sim.projectiles.spawn(V.x + fx * from, y, V.z + fz * from, -fx * speed, 0, -fz * speed, 1, sim.mechs[k].team, k, 1e9,
    WEAPON_KIND.projectile);
  let ev = null;
  for (let t = 0; t < A.ticks(sim, KILL_MAX_SECONDS) && !ev; t++) {
    sim.step();
    ev = A.eventsOf(sim, EV.MONEY).find((e) => e.a === s && e.b === MONEY_REASON.ASSIST) ?? null;
  }
  A.check(!V.alive && !!ev, 'C148: a projectile kill in a tick pays the sniper an ASSIST (the HUD figure "ASISTENCE +N")',
    `victim ${V.alive ? 'alive' : 'destroyed'}, assist event ${ev ? `+${ev.c}` : 'none'}`);
}

function tankAssistCheck(A) {
  const sim = A.makeSim({ over: { startDelay: 0 }, sfOver: A.noWaves });
  A.ready(sim);
  const W = sim.world.steelfront.money;
  const [k, s] = A.teamMechs(sim, 0);
  A.place(sim.mechs[k], 0, -40);
  A.place(sim.mechs[s], SNIPER_RANGE, -40);
  const roles = sim.vehicles.waves.roles;
  const v = placeWaveUnit(sim, 1, roles.indexOf('light'), 0, 0, -20);
  if (!v) { A.check(false, 'C148: a wave tank placed'); return; }
  damageVehicle(sim, v, 0, 1, s, 0, v.x, v.y, v.z);   // [C148 r2] noted in damageVehicle itself (same tick as the kill)
  const m0 = Array.from(sim.steelfront.money);
  damageVehicle(sim, v, 0, 1e9, k, 0, v.x, v.y, v.z);
  const want = assistAmount(W, W.unitKill, W.unitNearby);
  const got = sim.steelfront.money[s] - m0[s];
  A.check(!v.alive && got === want && sim.steelfront.money[k] - m0[k] === W.unitKill,
    `C148: a tank hit from ${SNIPER_RANGE} m and killed by a mate pays the unit assist`, `sniper +${got} (want ${want})`);
}

const jsim = (A) => A.makeSim({ arena: A.data.modeArena, jungle: true, sfOver: A.noWaves, over: { startDelay: 0 } });

function campAssistCheck(A) {
  const sim = jsim(A);
  A.ready(sim);
  const W = sim.world.steelfront.money;
  const J = sim.jungle;
  const c = J.camps.findIndex((e) => e.kind === JUNGLE_KIND.CAMP);
  const e = J.camps[c];
  const m = placeMonster(sim, c, 0);
  const [k, s] = A.teamMechs(sim, 0);
  A.place(sim.mechs[s], e.x + SNIPER_RANGE, e.z);
  A.place(sim.mechs[k], e.x + 10, e.z);
  for (const o of sim.mechs) o.protect = 1e6;
  damageMonster(sim, m.slot, 1, s, m.x, m.height * 0.5, m.z);
  const m0 = Array.from(sim.steelfront.money);
  damageMonster(sim, m.slot, m.hp + 1e9, k, m.x, m.height * 0.5, m.z);
  sim.step();   // stepJungle pays the kill
  const want = assistAmount(W, e.kill, e.near);
  const got = sim.steelfront.money[s] - m0[s];
  A.check(got === want && want > 0 && e.kill > want, 'C148: a camp monster hit from afar and killed by a mate pays the camp assist',
    `sniper +${got} (want ${want}; kill ${e.kill}, near ${e.near})`);
}

/** [Dodatek] a camp monster hit from FAR_SHOT m runs at the shooter (its mates too); past the leash it goes home healed */
function farShotChecks(A) {
  const sim = jsim(A);
  A.ready(sim);
  const J = sim.jungle;
  const c = J.camps.findIndex((e) => e.kind === JUNGLE_KIND.CAMP && e.count > 1);
  const e = J.camps[c];
  const m = placeMonster(sim, c, 0);
  const mate = placeMonster(sim, c, 1);
  const B = sim.mechs[0];
  const l = Math.hypot(e.x, e.z) || 1;   // towards the map centre (open ground)
  A.place(B, m.x - (e.x / l) * FAR_SHOT, m.z - (e.z / l) * FAR_SHOT);
  B.protect = 1e6;
  const d0 = dist(m.x, m.z, B.x, B.z);
  damageMonster(sim, m.slot, 1, 0, m.x, m.height * 0.5, m.z);
  let took = false, mateTook = false;
  for (let t = 0; t < A.ticks(sim, CHASE_SECONDS); t++) {
    B.protect = 1e6;
    sim.step();
    if (m.target === 0) took = true;
    if (mate && mate.target === 0) mateTook = true;
  }
  const d1 = dist(m.x, m.z, B.x, B.z);
  A.check(took && d1 < d0 - 1 && (!mate || mateTook),
    `C148: a camp monster hit from ${FAR_SHOT} m takes the shooter and runs at it, its camp mates too`,
    `target ${took}, distance ${d0.toFixed(0)} -> ${d1.toFixed(0)} m, mate ${mate ? mateTook : 'none'}`);
  // [C148 r2] the shooter keeps hitting (every REHIT_SECONDS) until the monster is past its leash - one hit is forgotten
  // after calmSeconds and it walks home without the leash (QA round 1), which is fine but not what this check measures
  let homing = false, home = false;
  const rehit = Math.max(1, A.ticks(sim, REHIT_SECONDS));
  for (let t = 0; t < A.ticks(sim, LEASH_MAX_SECONDS) && !home; t++) {
    B.protect = 1e6;
    if (!homing && m.alive && t % rehit === 0) damageMonster(sim, m.slot, 1, 0, m.x, m.height * 0.5, m.z);
    sim.step();
    if (m.homing) homing = true;
    if (homing && !m.homing && dist(m.x, m.z, m.homeX, m.homeZ) <= HOME_SLACK) home = true;
  }
  A.check(homing && home && m.hp === m.maxHp, 'C148: past its leash the monster gives the far shooter up, walks home, healed',
    `homing ${homing}, home ${home}, HP ${m.hp.toFixed(0)} / ${m.maxHp.toFixed(0)}`);
}
