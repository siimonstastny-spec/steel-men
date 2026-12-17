// STEEL MEN: Crew - headless checks of block C150 (melee blows reach low targets under the mech: src/sim/weapons.js
// stepMelee assist by the body's envelope, meleeGap; src/config/melee.js MELEE_ASSIST): run by dev/steelfront-test.js (all
// checks, or only these with ?only=melee). The helpers (makeSim, ready, place, ...) come from steelfront-test.js through `A`.
//
//   meleeGap        the reach / cone rule alone: envelope at the reach edge in / just past out, a body under the feet in
//                   whatever its bearing, a body beside the cone whose circle overlaps the cone edge in, behind out
//   arm x tank      EVERY melee weapon of the Steelfront world (balance fist + every melee arm of the workshop catalog the
//                   assembly sells) x EVERY wave unit (4 factions x light / heavy, at waves.unitScale 0.7): the tank right
//                   under the mech, touching its collision circle, and at the edge of reach (envelope) -> the blow hits it,
//                   at torso pitch 0 and pitched fully down, tank turned 0 / 90 deg; a tank past the reach -> no hit
//   arm x mech      an enemy mech with its CENTRE at the edge of reach is hit (mechs and monsters keep the rule before
//                   C150, round 4: the envelope is for vehicles only; monsters are not checked here)
//
// The blow is driven straight through the arm's handler (weapons.js stepMelee: press, wind-up, strike) without stepping the
// simulation: the wave units stand where they were placed.

import { WEAPON_KIND } from '../src/sim/world.js';
import { weaponHandler, meleeGap } from '../src/sim/weapons.js';
import { placeWaveUnit } from '../src/sim/vehicles.js';

const FACTIONS = ['earth', 'mars', 'venus', 'mercury'];   // the wave units of every faction (data/steelfront.json byFaction)
const STRIKER = { x: 0, z: -40 };   // open ground of steelfront_test (C148 tankAssistCheck stands its mechs / tank here)
const FACING = Math.PI;             // torso yaw: facing +Z (towards z -40 .. -24)
const UNDER = 0.5;                  // m: centre distance of the tank "under the mech" (its body overlaps the mech's)
const EDGE_IN = 0.25;               // m inside the reach edge (envelope)
const PAST = 1.5;                   // m past the reach edge (envelope): no hit
const TANK_YAWS = [0, Math.PI / 2];
const SWING_MAX_TICKS = 300;        // ticks a wind-up may take at most
const BIG_HP = 1e9;

/** Every check of the block (A = steelfront-test.js helpers) */
export async function meleeChecks(A) {
  A.log('\n<b>[C150] melee blows on low targets under the mech</b>');
  gapChecks(A);
  if (!A.data.catalog) { A.check(false, 'C150: workshop catalog (melee arms) loaded'); return; }
  for (const f of FACTIONS) armTankChecks(A, f);
  armMechChecks(A);
}

/** meleeGap alone (reach 10.2 = fist 7 + mech radius 3.2, cone half angle 40 deg, facing +Z) */
function gapChecks(A) {
  const reachR = 10.2, cos = Math.cos(40 * Math.PI / 180), fx = 0, fz = 1, r = 2.8;
  const ok = (v) => v !== Infinity;
  A.check(ok(meleeGap(reachR, 0, reachR + r - 0.01, r, fx, fz, cos)) && !ok(meleeGap(reachR, 0, reachR + r + 0.01, r, fx, fz, cos)),
    'C150 meleeGap: a body whose envelope is at the reach edge is in, just past it out');
  A.check(ok(meleeGap(reachR, 1, -1, r, fx, fz, cos)) && ok(meleeGap(reachR, 0, 0, r, fx, fz, cos)),
    'C150 meleeGap: a body under the striker (centre within its radius, even behind) is in');
  // beside the cone: bearing 55 deg at d 6 -> 15 deg past the edge, distance to the edge 6 x sin 15 = 1.55 m
  const d = 6, a = 55 * Math.PI / 180, sx = Math.sin(a) * d, sz = Math.cos(a) * d;
  A.check(ok(meleeGap(reachR, sx, sz, 1.7, fx, fz, cos)) && !ok(meleeGap(reachR, sx, sz, 1.4, fx, fz, cos)),
    'C150 meleeGap: a body beside the cone is in when its circle overlaps the cone edge');
  A.check(!ok(meleeGap(reachR, 0, -6, r, fx, fz, cos)) && !ok(meleeGap(reachR, 6, 0, r, fx, fz, cos)),
    'C150 meleeGap: a body behind / beside the striker clear of the cone is out');
}

/** A sim whose team 1 is `faction` (its wave units), team 0 another faction; with the catalog kit (shop weapons) */
function factionSim(A, faction) {
  const other = faction === FACTIONS[0] ? FACTIONS[1] : FACTIONS[0];
  const sfOver = (s) => { A.noWaves(s); s.factions = { ...s.factions, default: [other, faction] }; };
  // the data default (start kit) and the match option (the wave units' faction per team) both set
  const sim = A.makeSim({ over: { startDelay: 0 }, sfOver, kit: true, options: { factions: [other, faction] } });
  A.check(sim.world.steelfront.factions[1] === faction, `C150: team 1 plays ${faction}`, `${sim.world.steelfront.factions}`);
  A.ready(sim);
  return sim;
}

/** The melee weapons of the world: [id, prepared weapon] (fist + the catalog's melee arms the assembly can bring) */
const meleeWeapons = (sim) => Object.entries(sim.world.weapons).filter(([, w]) => w.kind === WEAPON_KIND.melee && w.reach > 0);

/** Striker = the first mech of team 0 at STRIKER facing +Z, its arm 0 carrying weapon w; the others out of the way */
function striker(A, sim, w, pitch) {
  const k = A.teamMechs(sim, 0)[0];
  const m = sim.mechs[k];
  A.place(m, STRIKER.x, STRIKER.z);
  m.legYaw = FACING; m.twist = 0; m.pitch = pitch; m.alt = 0;
  const arm = m.arms[0];
  arm.weapon = w;
  arm.handler = weaponHandler(w.type);
  arm.alive = true;
  return { m, arm };
}

/** One blow of arm (press, wind-up, strike) straight through stepMelee; true = it struck */
function swing(sim, m, arm) {
  arm.swingTimer = -1; arm.cooldown = 0; arm.swingHeld = false; arm.raise = 1;
  m.heat = 0; m.overheated = false;
  sim.events.clear();
  arm.handler.step(sim, m, arm, true, sim.dt);
  for (let i = 0; i < SWING_MAX_TICKS && arm.swingTimer >= 0; i++) {
    sim.events.clear();
    arm.handler.step(sim, m, arm, false, sim.dt);
  }
  return arm.swingTimer < 0 && arm.firedTick === sim.tick;
}

function armTankChecks(A, faction) {
  const sim = factionSim(A, faction);
  const weapons = meleeWeapons(sim);
  A.check(weapons.length > 1, `C150 (${faction}): melee arms of the catalog in the Steelfront world`, `${weapons.length} melee weapons`);
  const roles = sim.vehicles.waves.roles;
  const scale = sim.vehicles.waves.unitScale;
  const pitchDown = -(sim.mechs[A.teamMechs(sim, 0)[0]].def.pitchDown ?? 0);
  const mechR = sim.rules.mech.radius;
  for (let r = 0; r < roles.length; r++) {
    const v = placeWaveUnit(sim, 1, r, 0, STRIKER.x, STRIKER.z + 20);
    if (!v) { A.check(false, `C150 (${faction}): a ${roles[r]} wave unit placed`); continue; }
    const misses = [];
    let falseHits = 0, tried = 0;
    for (const [id, w] of weapons) {
      const reachR = w.reach + mechR;
      const spots = [['under', UNDER], ['touching', mechR + v.def.radius], ['reach edge', reachR + v.def.radius - EDGE_IN]];
      for (const pitch of [0, pitchDown]) {
        const { m, arm } = striker(A, sim, w, pitch);
        for (const yaw of TANK_YAWS) {
          v.yaw = v.prevYaw = yaw; v.turretYaw = v.prevTurretYaw = yaw;
          for (const [name, d] of spots) {
            v.x = v.prevX = STRIKER.x; v.z = v.prevZ = STRIKER.z + d; v.hp = BIG_HP;
            tried++;
            if (!swing(sim, m, arm) || !(v.hp < BIG_HP)) misses.push(`${id} ${name} pitch ${Math.round(pitch * 57.3)} yaw ${Math.round(yaw * 57.3)}`);
          }
          if (pitch === 0) {   // past the reach: the free blow along the aim (pitch 0) passes over the low tank
            v.x = v.prevX = STRIKER.x; v.z = v.prevZ = STRIKER.z + reachR + v.def.radius + PAST; v.hp = BIG_HP;
            if (swing(sim, m, arm) && v.hp < BIG_HP) falseHits++;
          }
        }
      }
    }
    A.check(misses.length === 0, `C150 (${faction} ${roles[r]} ${v.def.id}, x${scale}, top ${v.def.height.toFixed(2)} m): every melee arm hits it under the mech, touching and at the reach edge`,
      misses.length ? `${misses.length} / ${tried} missed: ${misses.slice(0, 6).join('; ')}` : `${tried} blows`);
    A.check(falseHits === 0, `C150 (${faction} ${roles[r]}): no hit past the reach (envelope + ${PAST} m)`, `${falseHits} hits`);
    v.alive = false;   // out of the next role's way (the simulation is not stepped)
  }
}

/** [C150] an enemy mech whose centre is at the edge of reach is hit (mechs keep the rule before C150) */
function armMechChecks(A) {
  const sim = factionSim(A, FACTIONS[2]);
  const weapons = meleeWeapons(sim);
  const victim = sim.mechs[A.teamMechs(sim, 1)[0]];
  const mechR = 0;   // [C150 round 4] mechs: the centre rule as before C150 (no envelope)
  const misses = [];
  for (const [id, w] of weapons) {
    const { m, arm } = striker(A, sim, w, 0);
    const reachR = w.reach + sim.rules.mech.radius;
    victim.alive = true; victim.alt = 0; victim.protect = 0;
    A.place(victim, STRIKER.x, STRIKER.z + reachR + mechR - EDGE_IN);
    victim.legYaw = 0; victim.twist = 0;
    // [C150 round 3, QA] no reactor shield (C147: absorb 1 took the whole first blow - fist 95 - and hp stayed: a false
    // miss); landed = hp lost or the hit noted (damage.js lastHitTick; the start kit has no evasion ability)
    victim.shield = 0; victim.lastHitTick = -1;
    const parts = victim.partHp.slice(), hp = victim.hp;
    if (!swing(sim, m, arm) || !(victim.hp < hp || victim.lastHitTick === sim.tick)) misses.push(id);
    for (let p = 0; p < parts.length; p++) victim.partHp[p] = parts[p];   // whole again for the next arm
    victim.hp = hp; victim.alive = true;
  }
  A.check(misses.length === 0, 'C150: an enemy mech with its centre at the reach edge is hit (the rule before C150)',
    misses.length ? `missed: ${misses.slice(0, 6).join(', ')}` : `${weapons.length} arms`);
}
