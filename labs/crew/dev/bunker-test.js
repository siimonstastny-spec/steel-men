// STEEL MEN: Crew - headless checks of the team bunkers (block C68): light barriers (src/sim/barriers.js) stop shots,
// missiles, beams, strikes and sight casts from both sides, the other team's mech cannot walk through, its own team can;
// hangar roofs stop shots from below; data checks of the bunkers (quarter turns, bad data); the map Okrsek 7 TDM
// (data/arenas/district7_tdm.json): bays clear of obstacles, barriers in doorways, the sunken floor and the ramps
// (groundAt, ground hits of castSegment, walls reaching down to the floor), the bunker structure in every mode.
// Barrier checks run on the C67 test arena (data/arenas/tdm_test.json) with barriers + roofs added in memory, so they
// do not depend on the map. Open dev/bunker-test.html through the local server (port 8090). Output: ALL OK or failures.
import { ArenaSim } from '../src/sim/ArenaSim.js';
import { resolveMatch } from '../src/sim/match.js';
import { castSegment, createHit } from '../src/sim/raycast.js';
import { pushCircleOutOfRect } from '../src/sim/collision.js';
import { EV, SURFACE } from '../src/sim/events.js';
import { TEAM, WEAPON_KIND } from '../src/sim/world.js';
import {
  prepareBarriers, bunkerYaw, collideBarriers, barrierBlocks, barrierIndexAt, barrierOfHit, BARRIER_HIT_BASE, ROOF_HIT_BASE,
  groundAt, clampMuzzle,
} from '../src/sim/barriers.js';
import { ARENA_RULES } from '../src/config.js';

const FORBIDDEN = /Math\.random|Date\.now|performance\.now|new Date\b|\bdocument\b|\bwindow\b|requestAnimationFrame|from\s+['"]three['"]|\bfetch\s*\(|localStorage|navigator\./;
const MODE = 'tdm';
const SEED = 'bunker-test';
// test barriers / roof in bunker space (front = -z): a 40 m curtain 12 m in front of the bays, a roof over them
const TEST_BARRIER = { x: 0, z: -12, w: 40, d: 1, h: 16 };
const TEST_ROOF = { x: 0, z: 0, w: 60, d: 20, h: 13, t: 1.5 };
const EYE = 8;               // m: a mech's eye / muzzle height for the casts
const SHOT_SPEED = 400;      // m/s of the test projectile
const MECH_R = ARENA_RULES.mech.radius;

const out = document.getElementById('out');
const lines = [];
let failures = 0;
const log = (s) => { lines.push(s); out.innerHTML = lines.join('\n'); };
const check = (ok, label, detail = '') => {
  if (!ok) failures++;
  log(`<span class="${ok ? 'ok' : 'bad'}">${ok ? 'OK  ' : 'FAIL'}</span> ${label}${detail ? ` - ${detail}` : ''}`);
};
const skip = (label, why) => log(`<span class="skip">SKIP</span> ${label} - ${why}`);

const data = { balance: null, arena: null, map: null, pieces: null };

/** tdm_test with the test barrier and roof in every bunker */
function arenaWithBarriers() {
  const a = structuredClone(data.arena);
  for (const b of a.bunkers) { b.barriers = [{ ...TEST_BARRIER }]; b.roof = { ...TEST_ROOF }; }
  return a;
}

function makeSim(arena = arenaWithBarriers(), mode = MODE) {
  const balance = structuredClone(data.balance);
  const match = resolveMatch(balance, mode, {});
  return new ArenaSim({ balance, arena, match, rules: ARENA_RULES, seed: SEED, createBrain: null, autoPlayer: false });
}

/** Front of a bunker's barrier in the world: centre of the box and a point `off` m outside / inside along the normal */
function across(sim, team, off) {
  const b = sim.world.arena.barriers.find((q) => q.team === team);
  const cx = (b.minX + b.maxX) / 2, cz = (b.minZ + b.maxZ) / 2;
  const bunker = sim.world.arena.bunkers[team];
  // outward = from the bunker centre towards the barrier
  const nx = Math.sign(Math.round(cx - bunker.x)), nz = Math.sign(Math.round(cz - bunker.z));
  return { b, cx, cz, outX: cx + nx * off, outZ: cz + nz * off, inX: cx - nx * off, inZ: cz - nz * off };
}

function prepareChecks() {
  // quarter turns: w / d swap on 90 / -90, centre turned like the bays (world.js prepareBunkers)
  const raw = { barriers: [{ x: 0, z: -12, w: 40, d: 1, h: 16 }] };
  const bk = (yawDeg) => [{ team: 0, x: -125, z: 0, yaw: bunkerYaw(yawDeg), raw }];
  const w90 = prepareBarriers(bk(-90)).barriers[0];
  check(Math.abs(w90.maxX - w90.minX - 1) < 1e-9 && Math.abs(w90.maxZ - w90.minZ - 40) < 1e-9
    && Math.abs((w90.minX + w90.maxX) / 2 - -113) < 1e-9 && Math.abs((w90.minZ + w90.maxZ) / 2) < 1e-9,
    'barrier of a bunker turned -90 deg: 1 x 40 m at x -113 (towards the centre)', JSON.stringify(w90));
  const w180 = prepareBarriers([{ team: 1, x: 0, z: -125, yaw: bunkerYaw(180), raw }]).barriers[0];
  check(Math.abs((w180.minZ + w180.maxZ) / 2 - -113) < 1e-9, 'barrier of a bunker turned 180 deg faces the centre');
  let threw = false;
  try { prepareBarriers(bk(45)); } catch { threw = true; }
  check(threw, 'a bunker with barriers at 45 deg is refused (boxes stay axis aligned)');
  threw = false;
  try { prepareBarriers([{ team: 0, x: 0, z: 0, yaw: 0, raw: { barriers: [{ x: 0, z: 0, w: 0, d: 1, h: 16 }] } }]); } catch { threw = true; }
  check(threw, 'a barrier without width is refused');
  const none = prepareBarriers(null);
  check(none.barriers.length === 0 && none.roofs.length === 0, 'no bunkers = no barriers, no roofs');
}

function castChecks() {
  const sim = makeSim();
  const arena = sim.world.arena;
  check(arena.barriers.length === 2 && arena.roofs.length === 2, '2-team round: 2 barriers and 2 roofs prepared',
    `${arena.barriers.length} / ${arena.roofs.length}`);
  check(arena.barriers.every((b, i) => b.team === i), 'barrier team = its bunker team');
  const hit = createHit();
  for (const team of [0, 1]) {
    const p = across(sim, team, 20);
    const foe = 1 - team;
    // a shot from outside (the other team) into the bunker
    castSegment(sim, p.outX, EYE, p.outZ, p.inX, EYE, p.inZ, foe, hit);
    check(hit.surface === SURFACE.WALL && barrierOfHit(hit.index) >= 0 && arena.barriers[barrierOfHit(hit.index)].team === team,
      `team ${team}: enemy shot from outside stops on the barrier`, `surface ${hit.surface}, index ${hit.index}`);
    // a shot from inside (its own team) out
    castSegment(sim, p.inX, EYE, p.inZ, p.outX, EYE, p.outZ, team, hit);
    check(hit.surface === SURFACE.WALL && barrierOfHit(hit.index) >= 0, `team ${team}: own shot from inside stops on the barrier`);
    // sight / lock / aim (TEAM.NONE casts: lock.js, navigation.js, AimAssist)
    castSegment(sim, p.outX, EYE, p.outZ, p.inX, EYE, p.inZ, TEAM.NONE, hit);
    check(hit.surface === SURFACE.WALL && barrierOfHit(hit.index) >= 0, `team ${team}: sight / lock cast is blocked`);
    check(barrierIndexAt(arena, hit.x, hit.y, hit.z) >= 0, `team ${team}: the hit point lies on the barrier (view flash)`);
    // over the curtain (above h) and beside it the world is unchanged
    castSegment(sim, p.outX, p.b.maxY + 1, p.outZ, p.inX, p.b.maxY + 1, p.inZ, foe, hit);
    check(barrierOfHit(hit.index) < 0, `team ${team}: a cast above the barrier passes it`);
    // a shot from inside straight up ends on the hangar roof
    const bay = arena.bunkers[team].bays[0];
    castSegment(sim, bay.x, EYE, bay.z, bay.x, 60, bay.z, team, hit);
    check(hit.surface === SURFACE.WALL && hit.index >= ROOF_HIT_BASE, `team ${team}: shot upwards inside the hangar hits the roof`,
      `index ${hit.index}, y ${hit.y.toFixed(2)}`);
  }
  // the same arena without barriers: the cast through the doorway is free (the barrier is the only blocker)
  const plain = makeSim(structuredClone(data.arena));
  const p = across(sim, 0, 20);
  castSegment(plain, p.outX, EYE, p.outZ, p.inX, EYE, p.inZ, TEAM.NONE, hit);
  check(hit.surface === SURFACE.NONE, 'control: without barriers the same line is free');
  check(plain.world.arena.barriers.length === 0, 'arena without barrier data: none prepared');
}

/** Projectiles / missiles fly into the barrier: removed on it, IMPACT / MISSILE_HIT at a point on the barrier (laser beams
 * and melee strikes are single castSegment calls of the shooter's team: covered by castChecks) */
function projectileChecks() {
  for (const kind of [WEAPON_KIND.projectile, WEAPON_KIND.rapid, WEAPON_KIND.missile]) {
    for (const fromInside of [false, true]) {
      const sim = makeSim();
      const p = across(sim, 0, 30);
      const [sx, sz, ex, ez] = fromInside ? [p.inX, p.inZ, p.outX, p.outZ] : [p.outX, p.outZ, p.inX, p.inZ];
      const len = Math.hypot(ex - sx, ez - sz);
      const team = fromInside ? 0 : 1;
      sim.projectiles.clear();
      sim.events.clear();
      sim.projectiles.spawn(sx, EYE, sz, (ex - sx) / len * SHOT_SPEED, 0, (ez - sz) / len * SHOT_SPEED, 2, team, -1, 10, kind);
      for (let i = 0; i < 30 && sim.projectiles.count > 0; i++) sim.projectiles.step(sim, sim.dt);
      let onBarrier = false;
      for (let i = 0; i < sim.events.count; i++) {
        const e = sim.events.list[i];
        if ((e.type === EV.IMPACT || e.type === EV.MISSILE_HIT) && e.a === SURFACE.WALL && barrierIndexAt(sim.world.arena, e.x, e.y, e.z) >= 0) onBarrier = true;
      }
      check(sim.projectiles.count === 0 && onBarrier, `projectile kind ${kind} from ${fromInside ? 'inside' : 'outside'} ends on the barrier`);
    }
  }
}

/** Mechs: the other team cannot pass, its own team can (collideBarriers) */
function walkChecks() {
  const sim = makeSim();
  const arena = sim.world.arena;
  const p = across(sim, 0, 0);
  // body standing in the curtain's middle
  const foe = { x: p.cx, z: p.cz };
  const gap = (q) => Math.hypot(Math.max(p.b.minX - q.x, 0, q.x - p.b.maxX), Math.max(p.b.minZ - q.z, 0, q.z - p.b.maxZ));
  check(collideBarriers(arena, foe, 1, MECH_R) && gap(foe) >= MECH_R - 1e-6,
    'enemy mech in the doorway is pushed out of the barrier');
  const own = { x: p.cx, z: p.cz };
  check(!collideBarriers(arena, own, 0, MECH_R) && own.x === p.cx && own.z === p.cz, 'own mech stands in the doorway untouched');
  // an enemy walking straight through in small steps never gets to the other side
  const w = across(sim, 0, 20);
  const walker = { x: w.outX, z: w.outZ };
  const steps = 200, sx = (w.inX - w.outX) / steps, sz = (w.inZ - w.outZ) / steps;
  for (let i = 0; i < steps; i++) { walker.x += sx; walker.z += sz; collideBarriers(arena, walker, 1, MECH_R); }
  const sideOut = Math.sign((walker.z - w.cz) * (w.outZ - w.cz) + (walker.x - w.cx) * (w.outX - w.cx));
  check(sideOut > 0, 'enemy walking into the barrier stays outside', `ended at ${walker.x.toFixed(1)}, ${walker.z.toFixed(1)}`);
  const friend = { x: w.outX, z: w.outZ };
  for (let i = 0; i < steps; i++) { friend.x += sx; friend.z += sz; collideBarriers(arena, friend, 0, MECH_R); }
  check(Math.hypot(friend.x - w.inX, friend.z - w.inZ) < 1e-6, 'own mech walks through');
  // navigation API (C69)
  check(barrierBlocks(arena, 1, w.outX, w.outZ, w.inX, w.inZ, MECH_R), 'barrierBlocks: enemy path through the doorway is blocked');
  check(!barrierBlocks(arena, 0, w.outX, w.outZ, w.inX, w.inZ, MECH_R), 'barrierBlocks: own path is free');
  check(pushCircleOutOfRect !== undefined, 'collision primitives loaded');
}

/** The mech simulation calls collideBarriers (mech.js collideBody, wired by the coordinator: docs/notes/c68-bunker.md) */
async function wiringChecks() {
  const src = await (await fetch('../src/sim/mech.js')).text();
  check(/collideBarriers\s*\(/.test(src), 'mech.js collideBody calls collideBarriers (enemy mechs cannot walk through)',
    'wire it: docs/notes/c68-bunker.md, "Změny v cizích souborech"');
  // [C68] height in the simulation (user 2026-12-11): eyes / muzzles / hit zones of a mech stand on groundAt
  const aim = await (await fetch('../src/sim/aim.js')).text();
  const ray = await (await fetch('../src/sim/raycast.js')).text();
  check(/groundAt\s*\(/.test(aim) && /groundAt\s*\(/.test(ray), 'aim.js eyePosition and raycast.js testMechs use groundAt (eyes, muzzles, hit zones on the sunken floor / ramp)',
    'wire it: docs/notes/c68-bunker.md, "Výška terénu v simulaci"');
  for (const f of ['../src/sim/barriers.js']) {
    const s = await (await fetch(f)).text();
    const m = s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '').match(FORBIDDEN);
    check(!m, `${f.slice(3)} uses no forbidden API`, m ? `found "${m[0]}"` : '');
  }
}

/** Okrsek 7 TDM (after the approved proposal): bays clear, barriers in the bunkers, roofs over the bays */
function mapChecks() {
  if (!data.map) { check(false, 'Okrsek 7 TDM (data/arenas/district7_tdm.json) loads'); return; }
  const a = data.map;
  const sim = makeSim(a);
  const arena = sim.world.arena;
  const bunkers = arena.bunkers;
  check(bunkers.length === 2 && arena.barriers.length >= 4, 'two bunkers with at least 2 barriers each', `${arena.barriers.length}`);
  for (const b of bunkers) {
    for (let i = 0; i < b.bays.length; i++) {
      const q = b.bays[i];
      const hitObs = arena.obstacles.findIndex((o) => q.x + b.radius > o.minX && q.x - b.radius < o.maxX && q.z + b.radius > o.minZ && q.z - b.radius < o.maxZ);
      check(hitObs < 0, `team ${b.team} bay ${i + 1} clear of obstacles`, hitObs >= 0 ? `obstacle ${hitObs}` : '');
      const lim = arena.half - b.radius;
      check(Math.abs(q.x) <= lim && Math.abs(q.z) <= lim, `team ${b.team} bay ${i + 1} inside the map`);
    }
    const roof = arena.roofs.find((r) => r.team === b.team);
    check(!!roof && b.bays.every((q) => q.x > roof.minX && q.x < roof.maxX && q.z > roof.minZ && q.z < roof.maxZ),
      `team ${b.team}: every bay under the hangar roof`);
  }
  check(arena.barriers.every((q) => !arena.obstacles.some((o) => q.minX < o.maxX - 0.01 && q.maxX > o.minX + 0.01 && q.minZ < o.maxZ - 0.01 && q.maxZ > o.minZ + 0.01)),
    'barriers stand in free doorways (no obstacle inside a barrier)');
  const inMap = (x, z) => Math.abs(x) < arena.half && Math.abs(z) < arena.half;
  check(arena.barriers.every((q) => inMap(q.minX, q.minZ) && inMap(q.maxX, q.maxZ)), 'barriers inside the map');
  groundChecks(a, sim);
}

/** Bunker space of the blue bunker (-147, -147, yaw 0) -> world */
const blue = (x, z) => [-147 + x, -147 + z];

/** [C68] sunken floor + ramps outside the barrier (approved v5): ground height, ground hits, structure in every mode */
function groundChecks(a, sim) {
  const arena = sim.world.arena;
  check(arena.grounds.length === 6, '2 floors + 4 ramps prepared', `${arena.grounds.length}`);
  const g = (x, z) => groundAt(arena, ...blue(x, z));
  check(g(0, 0) === -5 && g(-13, -22) === -5, 'hangar floor and bays at -5');
  check(Math.abs(g(32, -3) - -2.5) < 1e-9 && Math.abs(g(-3, 32) - -2.5) < 1e-9, 'middle of both ramps at -2.5');
  check(g(43, -3) === 0 && g(60, 60) === 0, 'terrain past the ramp top and outside the bunker at 0');
  const red = (x, z) => groundAt(arena, 147 - x, 147 - z);
  check(red(0, 0) === -5 && Math.abs(red(32, -3) - -2.5) < 1e-9, 'red bunker (180 deg) has the same floor and ramps');
  const barrier = arena.barriers.find((q) => q.team === 0);
  check(barrier.minY === -5 && barrier.maxY === 9, 'barrier stands from the floor (-5) to 9 m', `${barrier.minY}..${barrier.maxY}`);
  const hit = createHit();
  const cast = (x, z, y0, x1, z1, y1) => { const [ax, az] = blue(x, z), [bx, bz] = blue(x1, z1); castSegment(sim, ax, y0, az, bx, y1, bz, TEAM.NONE, hit); return hit; };
  cast(0, 0, 5, 0, 0, -20);
  check(hit.surface === SURFACE.GROUND && Math.abs(hit.y - -5) < 1e-6, 'a cast down in the hangar lands on the floor at -5', `${hit.surface} y ${hit.y?.toFixed(2)}`);
  cast(32, -3, 10, 32, -3, -20);
  check(hit.surface === SURFACE.GROUND && Math.abs(hit.y - -2.5) < 1e-6, 'a cast down onto the ramp lands at -2.5', `y ${hit.y?.toFixed(2)}`);
  // [QA] (80, 80) = world (-67, -67) stood on a building; (50, 50) = world (-97, -97) is open street (checked first)
  const [fx, fz] = blue(50, 50);
  const freeSpot = !arena.obstacles.some((o) => fx >= o.minX && fx <= o.maxX && fz >= o.minZ && fz <= o.maxZ);
  check(freeSpot, 'test spot outside the bunker is free of obstacles', `world ${fx}, ${fz}`);
  cast(50, 50, 10, 50, 50, -20);
  check(hit.surface === SURFACE.GROUND && Math.abs(hit.y) < 1e-6, 'a cast down outside lands on the terrain at 0', `${hit.surface} y ${hit.y?.toFixed(2)}`);
  cast(26, 0, 5, 40, 0, -10);
  check(hit.surface === SURFACE.GROUND && hit.y < 0 && hit.y > -5, 'a slanted shot into the trench lands on the ramp, not on the plane 0', `y ${hit.y?.toFixed(2)}`);
  cast(30, -3, -3, 30, -40, -3);
  check(hit.surface === SURFACE.OBSTACLE, 'a shot along the trench floor sideways hits the berm (boxes reach down to the floor)');
  cast(0, 0, -3, -60, 0, -3);
  check(hit.surface === SURFACE.OBSTACLE, 'a shot low in the hangar hits the wall (not under it)');
  // [review S3] own mech astride its barrier: the muzzle (outside) is pulled back onto the curtain, the shot ends there
  const [ex, ez] = blue(20, -3), [mx, mz] = blue(23.5, -3);
  const muzzle = { x: mx, y: 3, z: mz };
  const moved = clampMuzzle(arena, ex, 3, ez, muzzle);
  check(moved && Math.abs(muzzle.x - barrier.minX) < 1e-6, 'a muzzle beyond the own barrier is pulled back onto it', `x ${muzzle.x.toFixed(2)}`);
  castSegment(sim, muzzle.x, muzzle.y, muzzle.z, muzzle.x + 50, muzzle.y, muzzle.z, 1, hit);
  check(hit.surface === SURFACE.WALL && barrierOfHit(hit.index) >= 0 && hit.t < 1e-6, 'the shot from that muzzle ends on the barrier at once');
  const inside = { x: blue(18, -3)[0], y: 3, z: ez };
  check(!clampMuzzle(arena, ex, 3, ez, inside), 'a muzzle on the same side as the eye is left alone');
  const duel = makeSim(a, 'duel');
  check(duel.world.arena.grounds.length === 6 && duel.world.arena.obstacles.length === arena.obstacles.length,
    'outside the deathmatch the bunker walls, berm, rails and ground exist too');
  check(arena.obstacles.length === a.obstacles.length + a.bunkers.reduce((n, b) => n + b.boxes.length, 0),
    'the bunker boxes join the obstacles (the arena file keeps only the pieces\' boxes)');
}

async function main() {
  const load = async (p) => (await fetch(p)).json();
  data.balance = await load('../data/balance.json');
  data.arena = await load('../data/arenas/tdm_test.json');
  try {
    const r = await fetch('../data/arenas/district7_tdm.json');
    if (r.ok) data.map = await r.json();
  } catch { data.map = null; }
  prepareChecks();
  castChecks();
  projectileChecks();
  walkChecks();
  mapChecks();
  await wiringChecks();
  log(`\n<b class="${failures ? 'bad' : 'ok'}">${failures ? `${failures} FAILED` : 'ALL OK'}</b>`);
}

main().catch((err) => { console.error(err); log(`<span class="bad">ERROR</span> ${err?.stack || err}`); });
