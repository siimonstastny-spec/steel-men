// STEEL MEN: Crew - checks of block C97 (campaign aircraft): src/sim/aircraft.js on top of src/sim/vehicles.js, the
// aircraft groups and the raid / shootDown objectives of src/sim/campaignPlan.js + campaign.js, the proximity fuse
// (projectiles.js -> aircraft.js proximityBurst), the data (balance.aircraft vs data/rts/stats.json), the synced models,
// mission Z2 (data/campaign/missions/z2.json) and its i18n. Open dev/campaign-aircraft-test.html through the local server
// (port 8090). Nothing is saved.
import { ArenaSim, RESULT } from '../src/sim/ArenaSim.js';
import { createCommand } from '../src/sim/mech.js';
import { damageMech } from '../src/sim/damage.js';
import { resolveMatch } from '../src/sim/match.js';
import { castSegment, createHit } from '../src/sim/raycast.js';
import { planCampaign, OBJ } from '../src/sim/campaignPlan.js';
import { OBJ_STATE, NOTICE, objectiveProgress } from '../src/sim/campaign.js';
import { damageVehicle, SURFACE_VEHICLE } from '../src/sim/vehicles.js';
import { AIR_PHASE, AIR_BEHAVIOR, aircraftRules, aircraftBody, proximityBurst, raidersAlive } from '../src/sim/aircraft.js';
import { TEAM } from '../src/sim/world.js';
import { EV } from '../src/sim/events.js';
import { createBrain } from '../src/ai/MechBrain.js';
import { ARENA_RULES } from '../src/config.js';
import { CAMPAIGN_MISSION } from '../src/config/campaign.js';
import * as THREE from 'three';   // [C102] the view check (importmap in the .html)
import { AircraftView } from '../src/view/AircraftView.js';
import { checkUnitGlbs, checkViewModels, OLD_FILE_PROBE } from '../src/view/unitGlbCheck.js';
import { loadLoadoutData } from '../src/loadout/data.js';
import { mergeBalancePatch } from '../src/loadout/convert.js';
import { loadCampaign } from '../src/campaign/data.js';
import { getMission } from '../src/campaign/campaign.js';
import { emptyCampaign } from '../src/campaign/save.js';
import { cleanMissionScript } from '../src/campaign/mission.js';
import { buildMissionSession } from '../src/campaign/missionSession.js';
import cs from '../src/i18n/cs.js';
import en from '../src/i18n/en.js';

const FORBIDDEN = /Math\.random|Date\.now|performance\.now|new Date\b|\bdocument\b|\bwindow\b|requestAnimationFrame|from\s+['"]three['"]|\bfetch\s*\(|localStorage|navigator\./;
const NEW_SIM_FILES = ['sim/aircraft.js'];
const DETERMINISM_TICKS = 1500;
const HASH_EVERY = 250;
const ROBOT_FLAK_RANGE = 110;   // m: the robotic player "shoots down" an enemy aircraft this near the ramp centre

const out = document.getElementById('out');
const lines = [];
let failures = 0;
const log = (s) => { lines.push(s); out.innerHTML = lines.join('\n'); };
const check = (ok, label, detail = '') => {
  if (!ok) failures++;
  log(`<span class="${ok ? 'ok' : 'bad'}">${ok ? 'OK  ' : 'FAIL'}</span> ${label}${detail ? ` - ${detail}` : ''}`);
  return !!ok;   // [C102] unitGlbCheck.js skips the rest of a type after a failed step
};
const info = (s) => log(`<span class="info">INFO</span> ${s}`);
const section = (title) => log(`\n<b>${title}</b>`);
const json = (path) => fetch(new URL(`../${path}`, import.meta.url)).then((r) => { if (!r.ok) throw new Error(`${path}: ${r.status}`); return r.json(); });
const near = (a, b, tol = 1e-3) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));

const rules = ARENA_RULES;
const data = { balance: null, stats: null, duel: null, forefield: null };

function campaignSim(script, { effects = {}, seed = 1, brains = false, autoPlayer = false, balance = data.balance, options = null } = {}) {
  const arena = data[script.arena];
  const opts = options ?? { arena: script.arena, playerMech: 'standard', campaign: { mission: script.id, script, effects } };
  const match = resolveMatch(balance, CAMPAIGN_MISSION.mode, opts);
  return new ArenaSim({ balance, arena, match, rules, seed, createBrain: brains ? createBrain : null, autoPlayer });
}
const idle = createCommand();
function stepFor(sim, s, notes = null, each = null) {
  const n = Math.ceil(s * sim.hz);
  for (let i = 0; i < n && sim.result === RESULT.NONE; i++) {
    each?.(sim);
    sim.step(idle);
    if (notes && sim.campaign) for (let k = 0; k < sim.campaign.outCount; k++) notes.push(sim.campaign.out[k]);
  }
}
function kill(sim, m) {
  for (let n = 0; n < 4 && m.alive; n++) {
    m.shield = 0;
    for (let pi = 0; pi < m.def.parts.length && m.alive; pi++) {
      if (m.partHp[pi] > 0) damageMech(sim, m, pi, m.partHp[pi] + 1000, -1, m.x, m.z, m.x, m.def.parts[pi].cy, m.z);
    }
  }
  return !m.alive;
}
const groupOf = (sim, gid) => sim.campaign.plan.groups.find((x) => x.id === gid);
const unitsOf = (sim, gid) => {
  const g = groupOf(sim, gid);
  if (!g) return [];
  return g.vehicle ? sim.vehicles.list.slice(g.first, g.first + g.count) : sim.mechs.slice(g.first, g.first + g.count);
};
const objIndex = (sim, id) => sim.campaign.plan.objectives.findIndex((o) => o.id === id);
const objState = (sim, id) => sim.campaign.obj[objIndex(sim, id)];
const wreck = (sim, v) => damageVehicle(sim, v, 0, 1e9, -1, 0, v.x, v.y + 1, v.z);
const eventsOf = (sim, type) => sim.events.list.slice(0, sim.events.count).filter((e) => e.type === type);

/** A synthetic raid on the forefield plain (the Z2 ramp zone), one group of `type` */
const raidScript = (type = 'jetFighter', o = {}) => ({
  version: 1, id: 'ta', arena: 'forefield', player: o.player ?? { x: 60, z: 200, yawDeg: 0 },
  zones: { ramp: { x: 165, z: -95, r: 34 } },
  groups: [
    { id: 'air', side: 'enemies', kind: 'aircraft', aircraft: type, faction: o.faction ?? 'earth', count: o.count ?? 1, spawn: o.spawn ?? 'start',
      behavior: o.behavior ?? 'raid', target: 'ramp', passes: o.passes ?? 2,
      points: [{ x: 165, z: -300, yawDeg: 180 }, { x: 140, z: -300, yawDeg: 180 }, { x: 190, z: -300, yawDeg: 180 }] },
    ...(o.groups ?? []),
  ],
  objectives: [
    { id: 'ramp', type: 'raid', zone: 'ramp', groups: ['air'], hp: o.hp ?? 3000, text: 'campaign.goal.z2.ramp', start: true },
    { id: 'down', type: 'shootDown', groups: ['air'], count: o.shoot ?? 0, optional: true, text: 'campaign.goal.z2.aircraft', start: true },
  ],
  triggers: [],
});

/** Expected balance.aircraft.types.<id> from the RTS stats (the conversion documented in balance.aircraft._comment) */
function expectedType(R, s, rtsId) {
  const mob = s.mobility ?? {};
  return {
    body: rtsId,                                            // [C102] the body of the type's own GLB; [C133] body key = the type id
    scale: R.rtsScale,                                      // [C102] GLB 1:1 in RTS units (before: modelScale x rtsScale)
    hp: s.hp * R.hpScale,
    armor: { physical: s.armor?.physical ?? 0, energy: s.armor?.energy ?? 0 },
    speed: mob.moveSpeed * R.moveScale,
    accel: mob.acceleration * R.moveScale,
    turnRateDeg: mob.turnSpeed * R.turnScale,
    sight: s.sightRange * R.rangeScale,
    weapons: (s.weapons ?? []).map((w) => {
      const bomb = w.class === 'artillery';
      return {
        id: w.id,
        type: bomb ? 'bomb' : w.projectileShape === 'missile' ? 'missile' : 'projectile',
        damageKind: (w.damage?.energy ?? 0) > (w.damage?.physical ?? 0) ? 'energy' : 'physical',
        damage: ((w.damage?.physical ?? 0) + (w.damage?.energy ?? 0)) * R.damageScale,
        interval: (w.cooldown ?? 0) + (w.attackTime ?? 0),
        burst: bomb && Array.isArray(w.launchSockets) ? w.launchSockets.length : (w.burst ?? 1),
        speed: w.projectileSpeed > 0 ? w.projectileSpeed * R.speedScale : R.hitscanSpeed,
        spreadDeg: (1 - (w.accuracy ?? 1)) * R.spreadPerMissDeg,
        range: w.range * R.rangeScale,
        minRange: (w.minRange ?? 0) * R.rangeScale,
        splash: w.splashRadius ?? 0,
        homing: w.homing === true,
        air: Array.isArray(w.targets) && w.targets.includes('air'),
      };
    }),
  };
}

function compare(label, a, b, diffs) {
  if (typeof b === 'number') { if (!(typeof a === 'number' && near(a, b))) diffs.push(`${label} ${a} != ${b}`); return; }
  if (typeof b !== 'object' || b === null) { if (a !== b) diffs.push(`${label} ${a} != ${b}`); return; }
  if (Array.isArray(b)) {
    if (!Array.isArray(a) || a.length !== b.length) { diffs.push(`${label} length ${a?.length} != ${b.length}`); return; }
    b.forEach((x, i) => compare(`${label}[${i}]`, a[i], x, diffs));
    return;
  }
  for (const k of Object.keys(b)) compare(`${label}.${k}`, a?.[k], b[k], diffs);
}

async function main() {
  [data.balance, data.stats, data.duel, data.forefield] = await Promise.all([json('data/balance.json'), json('data/rts/stats.json'),
    json('data/arenas/duel.json'), json('data/arenas/forefield.json')]);
  const modeRules = data.balance.modes.campaign;
  const AC = data.balance.aircraft;
  check(!!AC && !!AC.types && !!AC.bodies && !!AC.rules, 'balance.aircraft has rules, bodies, types');
  const A = aircraftRules(AC.rules);

  section('Data: balance.aircraft vs data/rts/stats.json');
  for (const [id, t] of Object.entries(AC.types)) {
    const s = data.stats.vehicles?.[t.rts];
    if (!s) { check(false, `${id}: RTS aircraft "${t.rts}" in stats.json`); continue; }
    check(s.mobility?.movementType === 'air', `${id}: the RTS unit flies`);
    const diffs = [];
    compare(id, t, expectedType(AC.rules, s, t.rts), diffs);
    check(diffs.length === 0, `${id} = stats.json ${t.rts} x rules`, diffs.slice(0, 4).join('; '));
    check(!!AC.bodies[t.body]?.hull, `${id}: body ${t.body} measured`);
    check(t.attackAlt <= t.alt && t.alt > 0, `${id}: attackAlt <= alt`, `${t.attackAlt} / ${t.alt}`);
  }
  {
    const rtsAir = Object.entries(data.stats.vehicles ?? {}).filter(([, s]) => s.mobility?.movementType === 'air').map(([k]) => k);
    const missing = rtsAir.filter((k) => !Object.values(AC.types).some((t) => t.rts === k));
    check(missing.length === 0, 'every RTS aircraft has a type', missing.join(', '));
  }

  section('Models: approved RTS unit GLBs (models/rts/units, data/rts/glbModels.json; C102)');
  await checkUnitGlbs({ air: true, section: AC, syncManifest: await json('tools/sync-manifest.json'),
    rootUrl: new URL('../', import.meta.url).href, check, info });
  {
    // the probe carries OLD_FILE_PROBE, so checkViewModels does not count it as a view request
    const old = await fetch(new URL(`../models/rts/aircraft/JetFighterEarth.glb?${OLD_FILE_PROBE}`, import.meta.url), { method: 'HEAD' });
    check(!old.ok, 'the old models/rts/aircraft are gone (C102)');
    const used = new Set();
    for (const m of (await json('data/campaign/missions/index.json')).missions ?? []) {
      const s = await json(`data/campaign/missions/${m}.json`).catch(() => null);
      for (const g of s?.groups ?? []) if (g.kind === 'aircraft' && g.aircraft) used.add(g.aircraft);
    }
    const unknown = [...used].filter((id) => !AC.types[id]);
    check(used.size > 0 && unknown.length === 0, `every aircraft type of the missions is a checked type (${[...used].join(', ')})`, unknown.join(', '));
    // every RTS aircraft has one GLB race: any faction draws (and flies with) that body
    const bx = aircraftBody(AC.bodies, 'jetFighter', 'earth'), bz = aircraftBody(AC.bodies, 'jetFighter', 'venus');
    check(bz === bx && bx.model === 'jetFighter' && bx.race === 'earth', 'jetFighter: race venus = the base body (jetFighter earth)', `${bx?.model} ${bx?.race}`);
    const hj = campaignSim(raidScript('jetFighter', { faction: 'venus' }));
    const [v] = unitsOf(hj, 'air');
    check(v?.def.model === 'jetFighter' && v.def.modelRace === 'earth', 'a venus hover jet draws jetFighter earth', `${v?.def.model} ${v?.def.modelRace}`);
  }

  section('Plan (campaignPlan.js)');
  {
    const mechOk = (id) => Object.hasOwn(data.balance.mechs, id);
    const vehicleOk = (id) => Object.hasOwn(data.balance.vehicles.types, id);
    const aircraftOk = (id) => Object.hasOwn(AC.types, id);
    const ctx = (script, effects = {}) => ({ mission: 'ta', script, effects });
    const { plan, problems } = planCampaign(modeRules, ctx(raidScript('jetFighter', { count: 3 })), mechOk, vehicleOk, aircraftOk);
    check(problems.length === 0, 'raid script plans without problems', problems.join('; '));
    const g = plan.groups.find((x) => x.id === 'air');
    check(g.vehicle && g.air && g.count === 3 && g.first === 0, 'aircraft group -> plan.vehicles from 0, air');
    check(plan.vehicles.length === 3 && plan.vehicles.every((u) => u.air && u.zone === 0 && u.behavior === AIR_BEHAVIOR.RAID && u.passes === 2),
      'units: air, raid, zone, passes');
    check(plan.vehicles.map((u) => u.slot).join() === '0,1,2' && plan.vehicles.every((u) => u.slots === 3), 'line-abreast slots');
    check(plan.objectives[0].type === OBJ.RAID && plan.objectives[0].hp === 3000 && plan.objectives[1].type === OBJ.SHOOT_DOWN, 'raid (hp) and shootDown objectives');
    check(plan.unsupported.length === 0, 'nothing unsupported', plan.unsupported.join(', '));
    const bad = planCampaign(modeRules, ctx({ ...raidScript(), groups: [{ ...raidScript().groups[0], aircraft: 'nope' }] }), mechOk, vehicleOk, aircraftOk);
    check(bad.problems.some((p) => p.includes('unknown aircraft')), 'an unknown aircraft type is reported');
    const noZone = planCampaign(modeRules, ctx({ ...raidScript(), groups: [{ ...raidScript().groups[0], target: undefined }] }), mechOk, vehicleOk, aircraftOk);
    check(noZone.problems.some((p) => p.includes('target zone')), 'a raid without a target zone is reported');
    const many = planCampaign({ ...modeRules, maxAircraft: 2 }, ctx(raidScript('jetFighter', { count: 3 })), mechOk, vehicleOk, aircraftOk);
    check(many.plan.vehicles.length <= 2, 'maxAircraft bounds the aircraft', `${many.plan.vehicles.length} planned`);
  }

  section('A raid: approach / run / egress / passes / leave');
  {
    const sim = campaignSim(raidScript('jetFighter', { passes: 2 }));
    const [v] = unitsOf(sim, 'air');
    check(!!v && v.air && v.alive && !v.offstage, 'the jet is in the air at the start');
    const gy0 = 0;
    check(v.y >= gy0 + v.cruiseAlt - 1e-6, 'at cruise height', `y ${v.y.toFixed(1)}, alt ${v.cruiseAlt}`);
    const phases = [v.phase];
    let minRun = 1e9, minY = 1e9, maxY = -1e9, runs = 0, n = 0;
    while (sim.result === RESULT.NONE && n < 180 * sim.hz) {
      sim.step(idle); n++;
      if (v.alive) {
        if (phases[phases.length - 1] !== v.phase) { phases.push(v.phase); if (v.phase === AIR_PHASE.RUN) runs++; }
        minRun = Math.min(minRun, Math.hypot(v.x - v.runX, v.z - v.runZ));
        minY = Math.min(minY, v.y); maxY = Math.max(maxY, v.y);
      }
    }
    info(`phases ${phases.join(' > ')} (0 approach, 1 run, 2 egress, 3 leave)`);
    check(phases.includes(AIR_PHASE.EGRESS) && phases[phases.length - 1] === AIR_PHASE.LEAVE, 'it ran in, egressed and left');
    check(phases.filter((p) => p === AIR_PHASE.EGRESS).length === 2, 'two passes (passes 2)', `${phases.filter((p) => p === AIR_PHASE.EGRESS).length} egress(es)`);
    check(minRun < 25, 'it flew over its raid point', `closest ${minRun.toFixed(1)} m`);
    check(minY >= v.attackAlt * 0.6 && maxY <= v.cruiseAlt + 30, 'it kept a flying height', `${minY.toFixed(1)}..${maxY.toFixed(1)} m`);
    check(!v.alive && v.offstage && v.left, 'gone: offstage, left, not destroyed');
    check(sim.result === RESULT.WIN && objState(sim, 'ramp') === OBJ_STATE.DONE, 'raid objective done once every raider is out', `${(n / sim.hz).toFixed(0)} s`);
    check(objState(sim, 'down') !== OBJ_STATE.DONE, 'a jet that flew off is not shot down');
  }

  section('Hit in the air (raycast), flak proximity fuse');
  {
    const sim = campaignSim(raidScript('jetFighter'));
    const [v] = unitsOf(sim, 'air');
    stepFor(sim, 2);
    const hit = createHit();
    const hy = v.y + v.def.aimY;
    check(castSegment(sim, v.x - 30, hy, v.z, v.x + 30, hy, v.z, TEAM.PLAYER, hit) && hit.surface === SURFACE_VEHICLE && hit.index === v.index,
      'a player shot through the jet hits it', `surface ${hit.surface}`);
    const missed = castSegment(sim, v.x - 30, 1, v.z, v.x + 30, 1, v.z, TEAM.PLAYER, hit) && hit.surface === SURFACE_VEHICLE;
    check(!missed, 'a shot on the ground below it does not');
    const hp0 = v.hp;
    castSegment(sim, v.x - 30, hy, v.z, v.x + 30, hy, v.z, TEAM.PLAYER, hit);
    sim.applyHit(-1, 30, v.x - 30, v.z, hit, false, true, false, 0, true);
    check(v.hp < hp0, 'damage taken in the air', `${hp0} -> ${v.hp.toFixed(1)}`);
    const p = { x: v.x - 20, y: hy + 3, z: v.z, splash: 4, gravity: 0, team: TEAM.PLAYER };
    check(proximityBurst(sim, p, v.x + 20, hy + 3, v.z, hit) && hit.index === v.index && hit.surface === SURFACE_VEHICLE, 'a flak shell passing 3 m away bursts on the jet');
    check(!proximityBurst(sim, { ...p, y: hy + 25 }, v.x + 20, hy + 25, v.z, hit), 'one passing 25 m away does not');
    check(!proximityBurst(sim, { ...p, splash: 0 }, v.x + 20, hy + 3, v.z, hit), 'a shot without splash does not');
    check(!proximityBurst(sim, { ...p, team: v.team }, v.x + 20, hy + 3, v.z, hit), 'an own-side shell does not');
    check(!proximityBurst(sim, { ...p, gravity: 20 }, v.x + 20, hy + 3, v.z, hit), 'a ballistic shell (bomb) does not');
  }

  section('Bombs on the raid point, raid integrity');
  {
    const sim = campaignSim(raidScript('jetBomberHeavy', { passes: 1, hp: 100000 }));
    const [v] = unitsOf(sim, 'air');
    const impacts = [];
    const orig = sim.onProjectileHit.bind(sim);
    sim.onProjectileHit = (pr, h) => { if (pr.air && pr.gravity > 0) impacts.push([h.x, h.z]); return orig(pr, h); };
    let bombs = 0, n = 0;
    while (sim.result === RESULT.NONE && n < 120 * sim.hz) {
      sim.step(idle); n++;
      bombs += eventsOf(sim, EV.AIRCRAFT_BOMB).length;
    }
    check(bombs === v.def.weapons[0].burst, 'one salvo per pass (BOMB events = burst)', `${bombs}`);
    check(impacts.length === bombs, 'every bomb landed', `${impacts.length}`);
    const z = sim.campaign.plan.zones[0];
    const far = impacts.map(([x, zz]) => Math.hypot(x - z.x, zz - z.z)).filter((d) => d > z.r + v.def.weapons[0].splash);
    check(impacts.length > 0 && far.length === 0, 'bombs land in the ramp zone (+ splash)', impacts.map(([x, zz]) => `${Math.hypot(x - z.x, zz - z.z).toFixed(0)} m`).join(' '));
    const i = objIndex(sim, 'ramp');
    const lost = 100000 - sim.campaign.objHp[i];
    check(lost > 0, 'the bombs took the zone\'s integrity', `${lost.toFixed(0)} (one salvo ~${(v.def.weapons[0].damage * bombs).toFixed(0)})`);
  }

  section('Shot down: fall, crash, shootDown objective');
  {
    const sim = campaignSim(raidScript('jetFighter', { count: 2, shoot: 1 }));
    const [v] = unitsOf(sim, 'air');
    stepFor(sim, 3);
    check(raidersAlive(sim) === 2, 'HUD raid count: 2 in the air');
    wreck(sim, v);
    check(!v.alive && v.falling && v.deathTick >= 0, 'shot down: dead, falling');
    let crash = null, n = 0;
    while (!crash && n < (A.crashSeconds + 2) * sim.hz) {
      sim.step(idle); n++;
      crash = eventsOf(sim, EV.AIRCRAFT_CRASH).find((e) => e.a === v.index) ?? null;
    }
    check(!!crash && !v.falling, 'it fell and crashed (CRASH event)', `${(n / sim.hz).toFixed(1)} s, at y ${crash ? crash.y.toFixed(1) : '-'}`);
    check(raidersAlive(sim) === 1, 'HUD raid count: 1 left');
    stepFor(sim, 0.2);
    check(objState(sim, 'down') === OBJ_STATE.DONE, 'shootDown count 1 done');
    const prog = { done: 0, total: 0, seconds: -1, hp: -1 };
    objectiveProgress(sim, objIndex(sim, 'ramp'), prog);
    check(prog.hp > 0 && prog.hp <= 1, 'raid progress: integrity share 0..1', `${prog.hp}`);
    sim.reset(1);
    check(v.alive && !v.falling && !v.left && v.y > 20, 'reset: the jet flies again');
  }

  section('Determinism');
  {
    const script = raidScript('jetFighter', { count: 3, groups: [
      { id: 'bomb', side: 'enemies', kind: 'aircraft', aircraft: 'jetStealthBomber', faction: 'venus', count: 1, behavior: 'raid', target: 'ramp',
        points: [{ x: 300, z: -95, yawDeg: 90 }] },
      { id: 'tank', side: 'allies', kind: 'vehicle', vehicle: 'tankCannon', count: 1, behavior: 'guard', points: [{ x: 200, z: -62, yawDeg: -90 }] }] });
    script.player = { x: 150, z: -58, yawDeg: 0 };
    const a = campaignSim(script, { brains: true, autoPlayer: true, seed: 5 });
    const b = campaignSim(script, { brains: true, autoPlayer: true, seed: 5 });
    let same = true;
    for (let i = 1; i <= DETERMINISM_TICKS && same; i++) {
      a.step(null); b.step(null);
      if (i % HASH_EVERY === 0) same = a.stateHash() === b.stateHash();
    }
    check(same, `jets + bomber + tank + AI player twice, same seed: same state hash over ${DETERMINISM_TICKS} ticks`);
  }

  section('View: every aircraft type drawn as its GLB (AircraftView, C102)');
  {
    const ids = Object.keys(AC.types);
    const groups = ids.map((id, i) => ({ id: `a${i}`, side: 'enemies', kind: 'aircraft', aircraft: id, faction: AC.bodies[AC.types[id].body].race,
      count: 1, spawn: 'start', behavior: 'raid', target: 'ramp', passes: 1, points: [{ x: 40 + i * 30, z: -300, yawDeg: 180 }] }));
    check(groups.length <= modeRules.maxAircraft, `${groups.length} aircraft fit maxAircraft`);
    const script = { ...raidScript(), groups,
      objectives: [{ id: 'ramp', type: 'raid', zone: 'ramp', groups: groups.map((g) => g.id), hp: 1e6, text: 'campaign.goal.z2.ramp', start: true }] };
    const sim = campaignSim(script);
    check(sim.vehicles?.list.filter((v) => v.air).length === groups.length, 'the simulation has every aircraft', `${sim.vehicles?.list.length}`);
    stepFor(sim, 1);
    const av = new AircraftView(new THREE.Scene(), sim, { effects: null });
    await checkViewModels({ view: av, label: 'AircraftView', check, camera: new THREE.PerspectiveCamera() });
  }

  section('Mission Z2');
  const { catalog } = await loadLoadoutData();
  const campaignData = await loadCampaign({ catalog });
  const index = await json(CAMPAIGN_MISSION.index);
  check(index.missions.includes('z2'), 'index lists z2');
  const mission = getMission(campaignData, 'z2');
  const raw = await json(CAMPAIGN_MISSION.file.replace('{id}', 'z2'));
  const r = cleanMissionScript(raw, { mission, data: campaignData, arena: data.forefield, balance: data.balance, catalog });
  check(r.ok && r.problems.length === 0, 'z2: script ok (points, aircraft types, briefing)', r.problems.join('; '));
  if (r.warnings.length) info(`z2 warnings: ${r.warnings.join('; ')}`);
  {
    // the ramp zone: no obstacle box within it
    const z = raw.zones.ramp;
    const inside = data.forefield.obstacles.filter((o) => {
      const dx = Math.max(Math.abs(o.x - z.x) - o.w / 2, 0), dz = Math.max(Math.abs(o.z - z.z) - o.d / 2, 0);
      return dx * dx + dz * dz < z.r * z.r;
    });
    check(inside.length === 0, 'z2: nothing of the arena stands in the ramp zone', inside.map((o) => `(${o.x}, ${o.z})`).join(' '));
  }
  const session = buildMissionSession(catalog, { mission, script: r.script, save: emptyCampaign() });
  check(!!session && session.arenaMode === 'campaign', 'z2: arena session built');
  const balance = mergeBalancePatch(data.balance, session.arenaOptions.balancePatch);
  const z2Sim = (o = {}) => campaignSim({ arena: session.arenaOptions.arena }, { balance, options: o.options ?? session.arenaOptions, ...o });
  {
    const plan = planCampaign(modeRules, session.arenaOptions.campaign).plan;
    const keys = [...plan.objectives.map((o) => o.text), ...plan.radio.map((l) => l.key), 'campaign.hud.integrity', 'campaign.hud.raid',
      'campaign.mission.z2.name', 'campaign.mission.z2.desc', 'campaign.objective.defend', 'campaign.objective.aircraft'];
    const missing = keys.filter((k) => !(k in cs) || !(k in en));
    check(missing.length === 0, 'z2: every text / radio key in cs and en', missing.join(', '));
    check(plan.unsupported.length === 0, 'z2: nothing unsupported', plan.unsupported.join(', '));
    const air = plan.vehicles.filter((u) => u.air).length;
    check(air > 0 && air <= modeRules.maxAircraft, 'z2: aircraft within maxAircraft', `${air}`);
  }
  {
    const sim = z2Sim();
    check(unitsOf(sim, 'guard').length === 2 && unitsOf(sim, 'jets1').length === 3 && unitsOf(sim, 'bombers').length === 2, 'z2: 2 tanks, 3 jets, 2 heavy bombers (no effects)');
    check(unitsOf(sim, 'jets1').every((v) => v.offstage && !v.alive), 'z2: raiders wait offstage');
    const up = data.balance.mechs[data.balance.modes?.campaign?.baseMech ?? 'standard']?.pitchUpDegByTorso?.['Flak.torso'] ?? 45;
    check(near(sim.player.def.pitchUp * 180 / Math.PI, up), 'z2: the Flak torso aims up farther (pitchUpDegByTorso)', `${(sim.player.def.pitchUp * 180 / Math.PI).toFixed(1)} deg`);
    const eff = z2Sim({ options: { ...session.arenaOptions, campaign: { ...session.arenaOptions.campaign, effects: { tanks: 1, enemies: 1 } } } });
    check(unitsOf(eff, 'guard').length === 3 && unitsOf(eff, 'jets1').length === 4, 'z2 with effects tanks +1, enemies +1');
  }

  section('Z2 played by a robotic player (stays at the ramp, shoots down what comes near)');
  {
    const sim = z2Sim({ seed: 3 });
    const p = sim.player;
    p.invulnerable = true;   // the run checks the script's flow, not the player's survival
    const ramp = sim.campaign.plan.zones[0];
    const notes = [];
    let shot = 0;
    const defend = (s) => {
      for (let i = 1; i < s.mechs.length; i++) { const m = s.mechs[i]; if (m.alive && m.team !== p.team) kill(s, m); }
      for (const v of s.vehicles.list) {
        if (!v.alive || v.team === p.team || !v.air) continue;
        if (Math.hypot(v.x - ramp.x, v.z - ramp.z) < ROBOT_FLAK_RANGE) { wreck(s, v); shot++; }
      }
    };
    stepFor(sim, sim.campaign.plan.timeLimit + 5, notes, defend);
    const t = sim.campaign.time;
    const i = objIndex(sim, 'ramp');
    check(sim.result === RESULT.WIN, 'z2 won by the robotic player', `${sim.result === RESULT.WIN ? 'won' : `reason "${sim.campaign.reason}"`} after ${t.toFixed(0)} s, integrity ${(sim.campaign.objHp[i] / 30).toFixed(0)} %`);
    check(t >= 300 && t <= 480, 'z2 takes 5-8 min', `${t.toFixed(0)} s`);
    check(objState(sim, 'aircraft') === OBJ_STATE.DONE, 'z2: shoot-down objective done', `${shot} shot down`);
    const said = new Set(notes.filter((x) => x.kind === NOTICE.RADIO).map((x) => x.key));
    for (const k of ['wave1', 'wave2', 'wave3', 'wave4', 'heavyDown', 'done']) check(said.has(`campaign.radio.z2.${k}`), `z2 radio ${k} said`);
  }
  section('Z2 without defence (the raid must win)');
  {
    const sim = z2Sim({ seed: 4 });
    sim.player.invulnerable = true;
    const p = sim.player;
    const clearGround = (s) => { for (let i = 1; i < s.mechs.length; i++) { const m = s.mechs[i]; if (m.alive && m.team !== p.team) kill(s, m); } };
    stepFor(sim, sim.campaign.plan.timeLimit + 5, null, clearGround);
    const i = objIndex(sim, 'ramp');
    check(sim.result === RESULT.LOSE && objState(sim, 'ramp') === OBJ_STATE.FAILED, 'an undefended ramp falls',
      `${sim.result === RESULT.LOSE ? 'lost' : 'not lost'} after ${sim.campaign.time.toFixed(0)} s, integrity ${(sim.campaign.objHp[i] / 30).toFixed(0)} %`);
  }
  section('Z2 played by the AI player (to the end, informative)');
  {
    const sim = z2Sim({ seed: 9, brains: true, autoPlayer: true });
    stepFor(sim, sim.campaign.plan.timeLimit + 5);
    const i = objIndex(sim, 'ramp');
    const air = sim.vehicles.list.filter((v) => v.air && v.team !== sim.player.team);
    info(`Z2 AI run: ${sim.result === RESULT.WIN ? 'won' : `lost (${sim.campaign.reason})`} after ${sim.campaign.time.toFixed(0)} s; integrity ${(sim.campaign.objHp[i] / 30).toFixed(0)} %, ` +
      `aircraft shot ${air.filter((v) => !v.alive && !v.left && !v.offstage).length} / left ${air.filter((v) => v.left).length} / ${air.length}`);
  }

  section('Forbidden APIs in the new simulation files');
  for (const f of NEW_SIM_FILES) {
    const src = await (await fetch(new URL(`../src/${f}`, import.meta.url))).text();
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    const m = code.match(FORBIDDEN);
    check(!m, `src/${f} uses no forbidden API`, m ? `found "${m[0]}"` : '');
  }
  check(aircraftRules({}).thinkSeconds > 0, 'aircraftRules defaults');

  log(failures ? `\n<span class="bad">${failures} check(s) failed</span>` : '\n<span class="ok">all checks passed</span>');
}

main().catch((err) => { console.error(err); log(`<span class="bad">ERROR</span> ${err?.stack || err}`); });
