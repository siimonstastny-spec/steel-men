// STEEL MEN: Crew - checks of block C95 (campaign ground vehicles): src/sim/vehicles.js, the vehicle groups / routes /
// escort losses / groupEnter of src/sim/campaignPlan.js + campaign.js, the hit test (raycast.js) and damage (ArenaSim
// resolveHit), the data (balance.vehicles vs data/rts/stats.json), the synced models, mission Z1 (data/campaign/missions/
// z1.json) and its i18n. Open dev/campaign-vehicles-test.html through the local server (port 8090). Nothing is saved.
import { ArenaSim, RESULT } from '../src/sim/ArenaSim.js';
import { createCommand } from '../src/sim/mech.js';
import { damageMech } from '../src/sim/damage.js';
import { resolveMatch } from '../src/sim/match.js';
import { castSegment, createHit } from '../src/sim/raycast.js';
import { planCampaign, FAIL } from '../src/sim/campaignPlan.js';
import { OBJ_STATE, NOTICE } from '../src/sim/campaign.js';
import { damageVehicle, VEHICLE_EV, SURFACE_VEHICLE, BEHAVIOR, HOLD, vehicleRules, vehicleBody, vehicleRadius, prepareVehicleType } from '../src/sim/vehicles.js';
import { MONSTER_LOCK, VEHICLE_LOCK, isMonsterRef, isVehicleRef } from '../src/sim/monsterRef.js';
import { LOCK, lockWeapon } from '../src/sim/lock.js';
import { createBrain } from '../src/ai/MechBrain.js';
import { ARENA_RULES } from '../src/config.js';
import { CAMPAIGN_MISSION } from '../src/config/campaign.js';
import * as THREE from 'three';   // [C102] the view check (importmap in the .html)
import { VehiclesView } from '../src/view/VehiclesView.js';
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
const NEW_SIM_FILES = ['sim/vehicles.js'];
const EPS = 1e-6;
const DETERMINISM_TICKS = 1500;
const HASH_EVERY = 250;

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
const data = { balance: null, stats: null, duel: null, district7: null };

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
const objState = (sim, id) => sim.campaign.obj[sim.campaign.plan.objectives.findIndex((o) => o.id === id)];
const wreck = (sim, v) => damageVehicle(sim, v, 0, 1e9, -1, 0, v.x, v.y + 1, v.z);

/** A synthetic duel-arena convoy script (south band z = -95, east-bound) */
const convoyScript = (o = {}) => ({
  // the player ahead of the convoy (east): never "behind" it, so the escort never waits for it (escortLeash)
  version: 1, id: 'tv', arena: 'duel', player: { x: 95, z: -80, yawDeg: 90 },
  zones: { dest: { x: 80, z: -95, r: 12 }, mid: { x: 0, z: -95, r: 10 } },
  routes: { south: [{ x: -80, z: -95 }, { x: 0, z: -95 }, { x: 80, z: -95 }] },
  groups: [
    { id: 'trucks', side: 'allies', kind: 'vehicle', vehicle: 'truckBuilder', count: o.trucks ?? 1, behavior: 'escort', route: 'south',
      speed: 6, points: [{ x: -90, z: -95, yawDeg: -90 }, { x: -100, z: -95, yawDeg: -90 }, { x: -100, z: -100, yawDeg: -90 }] },
    { id: 'tanks', side: 'allies', kind: 'vehicle', vehicle: 'tankCannon', effect: 'tanks', count: 0, behavior: 'guard',
      points: [{ x: -60, z: 95, yawDeg: 0 }, { x: -40, z: 95, yawDeg: 0 }] },
    { id: 'veh', side: 'enemies', kind: 'vehicle', mech: 'gunner', count: 1, points: [{ x: 80, z: 80 }] },
  ],
  objectives: [{ id: 'convoy', type: 'escort', groups: ['trucks'], zone: 'dest', losses: o.losses ?? 0, text: 'campaign.goal.z1.convoy', start: true }],
  triggers: [{ on: { type: 'groupEnter', group: 'trucks', zone: 'mid' }, do: [{ type: 'radio', speaker: 'wendt', key: 'campaign.radio.z1.clear' }] }],
});

/** One RTS weapon in Crew numbers (the shared balance.vehicles.rules; [C133] no number tuned per unit) */
const expectedWeapon = (R, w) => ({
  id: w.id,
  type: w.projectileShape === 'missile' ? 'missile' : 'projectile',
  damageKind: (w.damage?.energy ?? 0) > (w.damage?.physical ?? 0) ? 'energy' : 'physical',
  damage: ((w.damage?.physical ?? 0) + (w.damage?.energy ?? 0)) * R.damageScale,
  interval: (w.cooldown ?? 0) + (w.attackTime ?? 0),
  burst: w.burst ?? 1,
  speed: w.projectileSpeed > 0 ? w.projectileSpeed * R.speedScale : R.hitscanSpeed,
  spreadDeg: (1 - (w.accuracy ?? 1)) * R.spreadPerMissDeg,
  range: w.range * R.rangeScale,
  minRange: (w.minRange ?? 0) * R.rangeScale,
  splash: w.splashRadius ?? 0,
  homing: w.homing === true,
  fireArcDeg: w.fireArc ?? 360,
});

/** [C133] types.<id>.races.<race> expected from the RTS byRace: its weapons, its chassis (+ speeds when they differ) */
function expectedRaces(R, s) {
  if (!s.byRace) return undefined;
  const out = {};
  for (const [race, b] of Object.entries(s.byRace)) {
    const r = {};
    if (Array.isArray(b.weapons)) r.weapons = b.weapons.map((w) => expectedWeapon(R, w));
    if (b.mobility) {
      const m = b.mobility, base = s.mobility ?? {};
      if (m.chassis) r.chassis = m.chassis;
      if (m.moveSpeed !== base.moveSpeed) r.speed = m.moveSpeed * R.moveScale;
      if (m.acceleration !== base.acceleration) r.accel = m.acceleration * R.moveScale;
      if (m.turnSpeed !== base.turnSpeed) r.turnRateDeg = m.turnSpeed * R.turnScale;
    }
    if (Object.keys(r).length) out[race] = r;
  }
  return Object.keys(out).length ? out : undefined;
}

/** Expected balance.vehicles.types.<id> from the RTS stats (the conversion documented in balance.vehicles._comment) */
function expectedType(R, s, rtsId) {
  const mob = s.mobility ?? {};
  return {
    chassis: mob.chassis,                                   // [C133] tracks / wheels (undefined = none in the RTS)
    turretYawLimitDeg: s.turret?.yawLimit,                  // [C133]
    races: expectedRaces(R, s),                             // [C133] byRace weapons / chassis
    body: rtsId,                                            // [C102] the body of the type's own GLB; [C133] body key = the type id
    scale: R.rtsScale,                                      // [C102] GLB 1:1 in RTS units (before: modelScale x rtsScale)
    hp: s.hp * R.hpScale,
    armor: { physical: s.armor?.physical ?? 0, energy: s.armor?.energy ?? 0 },
    speed: mob.moveSpeed * R.moveScale,
    accel: mob.acceleration * R.moveScale,
    turnRateDeg: mob.turnSpeed * R.turnScale,
    turretTurnRateDeg: s.turret?.turnSpeed ?? R.turretTurnRateDeg,
    sight: s.sightRange * R.rangeScale,
    hover: mob.movementType === 'hover',
    weapons: (s.weapons ?? []).map((w) => expectedWeapon(R, w)),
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
  [data.balance, data.stats, data.duel, data.district7] = await Promise.all([json('data/balance.json'), json('data/rts/stats.json'),
    json('data/arenas/duel.json'), json('data/arenas/district7.json')]);
  const modeRules = data.balance.modes.campaign;
  const V = data.balance.vehicles;
  check(!!V && !!V.types && !!V.bodies && !!V.rules, 'balance.vehicles has rules, bodies, types');

  section('Data: balance.vehicles vs data/rts/stats.json');
  for (const [id, t] of Object.entries(V.types)) {
    const s = data.stats.vehicles?.[t.rts];
    if (!s) { check(false, `${id}: RTS vehicle "${t.rts}" in stats.json`); continue; }
    const diffs = [];
    const want = expectedType(V.rules, s, t.rts);
    compare(id, t, want, diffs);
    check(diffs.length === 0, `${id} = stats.json ${t.rts} x rules`, diffs.slice(0, 4).join('; '));
    check(!!V.bodies[t.body], `${id}: body ${t.body} measured`);
  }

  section('Models: approved RTS unit GLBs (models/rts/units, data/rts/glbModels.json; C102)');
  await checkUnitGlbs({ air: false, section: V, syncManifest: await json('tools/sync-manifest.json'),
    rootUrl: new URL('../', import.meta.url).href, check, info });
  {
    // the probe carries OLD_FILE_PROBE, so checkViewModels does not count it as a view request
    const old = await fetch(new URL(`../models/rts/vehicles/TankCannonEarth.glb?${OLD_FILE_PROBE}`, import.meta.url), { method: 'HEAD' });
    check(!old.ok, 'the old models/rts/vehicles are gone (C102)');
    const used = new Set();
    for (const m of (await json('data/campaign/missions/index.json')).missions ?? []) {
      const s = await json(`data/campaign/missions/${m}.json`).catch(() => null);
      for (const g of s?.groups ?? []) if (g.kind === 'vehicle' && g.vehicle) used.add(g.vehicle);
    }
    const unknown = [...used].filter((id) => !V.types[id]);
    check(used.size > 0 && unknown.length === 0, `every vehicle type of the missions is a checked type (${[...used].join(', ')})`, unknown.join(', '));
  }

  section('Plan (campaignPlan.js)');
  {
    const mechOk = (id) => Object.hasOwn(data.balance.mechs, id);
    const vehicleOk = (id) => Object.hasOwn(V.types, id);
    const { plan, problems } = planCampaign(modeRules, { mission: 'tv', script: convoyScript({ trucks: 2 }), effects: { tanks: 2 } }, mechOk, vehicleOk);
    const g = (id) => plan.groups.find((x) => x.id === id);
    check(problems.length === 0, 'convoy script plans without problems', problems.join('; '));
    check(g('trucks').vehicle && g('trucks').count === 2 && g('trucks').first === 0, 'vehicle group -> plan.vehicles from 0');
    check(g('tanks').count === 2 && g('tanks').first === 2, 'effect tanks +2 adds two tanks', `count ${g('tanks').count}`);
    check(plan.vehicles.length === 4 && plan.units.length === 0, 'vehicles are not mech units', `${plan.vehicles.length} / ${plan.units.length}`);
    check(plan.unsupported.includes('vehicle:veh') && !plan.unsupported.includes('tanks'), 'a vehicle group without a type stays unsupported, used tanks not', plan.unsupported.join(', '));
    check(plan.vehicles[0].behavior === BEHAVIOR.ESCORT && plan.vehicles[0].route === 0 && plan.vehicles[0].speed === 6, 'behaviour, route, speed cap');
    check(plan.objectives[0].losses === 0 && plan.triggers[0].a === plan.groups.indexOf(g('trucks')), 'escort losses, groupEnter group');
    const bad = planCampaign(modeRules, { script: { ...convoyScript(), groups: [{ id: 'x', side: 'allies', kind: 'vehicle', vehicle: 'nope', points: [{ x: 0, z: 0 }] }] } }, mechOk, vehicleOk);
    check(bad.problems.some((p) => p.includes('unknown vehicle')), 'an unknown vehicle type is reported');
    const noRoute = planCampaign(modeRules, { script: { ...convoyScript(), routes: {} } }, mechOk, vehicleOk);
    check(noRoute.problems.some((p) => p.includes('route')), 'escort without a known route is reported');
  }

  section('Driving, escort won (vehicles.js, campaign.js)');
  {
    const sim = campaignSim(convoyScript());
    const [truck] = unitsOf(sim, 'trucks');
    check(!!sim.vehicles && sim.vehicles.list.length === 1 && truck.alive && truck.hp === truck.maxHp, 'one truck, whole');
    check(near(truck.maxHp, V.types.truckBuilder.hp), 'hp = the type\'s', String(truck.maxHp));
    const notes = [];
    const x0 = truck.x;
    stepFor(sim, 3, notes);
    check(truck.x > x0 + 3 && truck.hold === HOLD.NONE, 'the truck drives east along its route', `x ${x0.toFixed(1)} -> ${truck.x.toFixed(1)}, hold ${truck.hold}`);
    check(truck.speed <= 6 + EPS, 'speed cap kept', truck.speed.toFixed(2));
    let n = 0;
    while (sim.result === RESULT.NONE && n < 60 * sim.hz) { sim.step(idle); n++; for (let k = 0; k < sim.campaign.outCount; k++) notes.push(sim.campaign.out[k]); }
    check(notes.some((x) => x.kind === NOTICE.RADIO && x.key === 'campaign.radio.z1.clear'), 'groupEnter: the trigger fired as the truck passed the zone');
    check(sim.result === RESULT.WIN && objState(sim, 'convoy') === OBJ_STATE.DONE, 'escort: the truck in the zone = won', `${(n / sim.hz).toFixed(1)} s, at (${truck.x.toFixed(1)}, ${truck.z.toFixed(1)})`);
  }

  section('Hits, armour, destruction, escort lost');
  {
    const sim = campaignSim(convoyScript({ trucks: 3, losses: 2 }));
    const trucks = unitsOf(sim, 'trucks');
    const [a] = trucks;
    // a hostile segment through the truck (team 1 = enemies) hits it, a friendly one (team 0) does not
    const hit = createHit();
    const hy = a.y + a.def.aimY;
    check(castSegment(sim, a.x, hy, a.z + 20, a.x, hy, a.z - 20, 1, hit) && hit.surface === SURFACE_VEHICLE && hit.index === 0, 'raycast: an enemy shot hits the hull', `surface ${hit.surface}`);
    check(!castSegment(sim, a.x, hy, a.z + 20, a.x, hy, a.z - 20, 0, hit) || hit.surface !== SURFACE_VEHICLE, 'raycast: no friendly fire on the own side\'s vehicle');
    const hp0 = a.hp;
    const dmg = 50;
    sim.applyHit(-1, dmg, a.x, a.z + 20, (castSegment(sim, a.x, hy, a.z + 20, a.x, hy, a.z - 20, 1, hit), hit), false, true, false, 0, true);
    const expect = dmg * V.rules.armorScale / (V.rules.armorScale + V.types.truckBuilder.armor.physical);
    check(near(hp0 - a.hp, expect), 'physical hit x armour factor', `${(hp0 - a.hp).toFixed(2)} vs ${expect.toFixed(2)}`);
    check(sim.events.list.slice(0, sim.events.count).some((e) => e.type === VEHICLE_EV.HIT && e.a === 0), 'HIT event');
    wreck(sim, a);
    check(!a.alive && a.deathTick >= 0 && sim.events.list.slice(0, sim.events.count).some((e) => e.type === VEHICLE_EV.DESTROYED && e.a === 0), 'destroyed: alive false, DESTROYED event');
    stepFor(sim, 0.2);
    check(objState(sim, 'convoy') === OBJ_STATE.ACTIVE, 'one truck down (losses 2): escort goes on');
    wreck(sim, trucks[1]);
    stepFor(sim, 0.2);
    check(sim.result === RESULT.LOSE && sim.campaign.reason === FAIL.OBJECTIVE, 'second truck down = escort failed, mission lost');
    sim.reset(1);
    check(trucks.every((t) => t.alive && t.hp === t.maxHp) && sim.result === RESULT.NONE, 'reset: every vehicle whole again');
    const prot = campaignSim({ ...convoyScript(), groups: [{ ...convoyScript().groups[0], protected: true }] });
    const [pt] = unitsOf(prot, 'trucks');
    check(!wreck(prot, pt) && pt.alive, 'a protected vehicle cannot be destroyed');
  }

  section('A hostile vehicle fires at the player');
  {
    const script = { version: 1, id: 'tf', arena: 'duel', player: { x: 0, z: 95, yawDeg: 0 },
      groups: [{ id: 'tank', side: 'enemies', kind: 'vehicle', vehicle: 'tankCannon', count: 1, behavior: 'guard', points: [{ x: 0, z: 60, yawDeg: 180 }] }],
      objectives: [{ id: 's', type: 'survive', seconds: 60, text: 'campaign.goal.z1.convoy', start: true }] };
    const sim = campaignSim(script);
    const p = sim.player;
    const hp0 = p.hp + p.shield;
    let fired = 0, n = 0;
    while (n < 15 * sim.hz && sim.result === RESULT.NONE) {
      sim.step(idle); n++;
      for (let i = 0; i < sim.events.count; i++) if (sim.events.list[i].type === VEHICLE_EV.FIRE) fired++;
    }
    const [tank] = unitsOf(sim, 'tank');
    check(fired > 0, 'the gun tank fired', `${fired} shot(s), turret ${(tank.turretYaw * 180 / Math.PI).toFixed(0)} deg`);
    check(p.hp + p.shield < hp0, 'the player was hit', `${hp0.toFixed(0)} -> ${(p.hp + p.shield).toFixed(0)}`);
    check(tank.x === 0 && tank.z === 60, 'guard: stays on its point');
  }

  section('[C133] RTS byRace weapons / chassis, limited turret');
  {
    const R = vehicleRules(V.rules);
    const earth = prepareVehicleType('tankHeavy', V.types.tankHeavy, V.bodies, R, 'earth');
    const mars = prepareVehicleType('tankHeavy', V.types.tankHeavy, V.bodies, R, 'mars');
    check(earth.weapons[0].id === 'heavyCannon' && earth.weapons[0].burst === 2 && near(earth.weapons[0].damage * 2, 105),
      'tankHeavy earth: twin cannon, a volley of 2 shots, 105 per volley as before', `${earth.weapons[0].burst} x ${earth.weapons[0].damage}`);
    check(mars.weapons[0].id === 'heavyRocket' && mars.weapons[0].type === 'missile' && near(mars.weapons[0].damage, 105)
      && mars.weapons[1]?.id === 'roofGun', 'tankHeavy mars: rocket block (same damage / cycle) + roof gun', mars.weapons.map((w) => w.id).join(', '));
    const drill = prepareVehicleType('truckDrill', V.types.truckDrill, V.bodies, R, 'earth');
    const drillV = prepareVehicleType('truckDrill', V.types.truckDrill, V.bodies, R, 'venus');
    check(drill.chassis === 'tracks' && drillV.chassis === 'wheels', 'truckDrill: tracks, Venus on wheels', `${drill.chassis} / ${drillV.chassis}`);
    const st = prepareVehicleType('tankStealth', V.types.tankStealth, V.bodies, R, 'venus');
    check(near(st.turretYawLimit, 20 * Math.PI / 180) && earth.turretYawLimit === 0, 'tankStealth: turret limited to 20 deg, others free');
    // [C133 QA] a guard at home (HOLD.HOME) with the limited turret turns its hull to a target behind it and fires
    const script = { version: 1, id: 'ts', arena: 'duel', player: { x: 0, z: 95, yawDeg: 0 },
      groups: [{ id: 'tank', side: 'enemies', kind: 'vehicle', vehicle: 'tankStealth', faction: 'venus', count: 1, behavior: 'guard',
        points: [{ x: 0, z: 60, yawDeg: 0 }] }],
      objectives: [{ id: 's', type: 'survive', seconds: 60, text: 'campaign.goal.z1.convoy', start: true }] };
    const sim = campaignSim(script);
    const [tank] = unitsOf(sim, 'tank');
    const yaw0 = tank.yaw;
    let fired = 0, n = 0, maxOff = 0;
    while (n < 15 * sim.hz && sim.result === RESULT.NONE) {
      sim.step(idle); n++;
      maxOff = Math.max(maxOff, Math.abs(Math.atan2(Math.sin(tank.turretYaw - tank.yaw), Math.cos(tank.turretYaw - tank.yaw))));
      for (let i = 0; i < sim.events.count; i++) if (sim.events.list[i].type === VEHICLE_EV.FIRE) fired++;
    }
    const turned = Math.abs(Math.atan2(Math.sin(tank.yaw - yaw0), Math.cos(tank.yaw - yaw0)));
    check(tank.hold !== HOLD.NONE && turned > Math.PI / 2 && fired > 0 && maxOff <= st.turretYawLimit + 1e-6,
      'tankStealth guarding at home: hull turned to the target behind it, fired, turret never past 20 deg',
      `hold ${tank.hold}, hull turned ${(turned * 180 / Math.PI).toFixed(0)} deg, ${fired} shot(s), turret max ${(maxOff * 180 / Math.PI).toFixed(1)} deg`);
  }

  section('A missile car inside its minRange backs off (C95 QA)');
  {
    const script = { version: 1, id: 'tm', arena: 'duel', player: { x: 95, z: 95, yawDeg: 0 },
      groups: [
        // the tank is the car's target (a protected unit is no target: mayTarget); the car is protected instead, so the
        // tank cannot wreck it before it has backed off and fired
        { id: 'tank', side: 'allies', kind: 'vehicle', vehicle: 'tankCannon', count: 1, behavior: 'guard', points: [{ x: -60, z: -95, yawDeg: 90 }] },
        { id: 'car', side: 'enemies', kind: 'vehicle', vehicle: 'tankMissileLight', count: 1, behavior: 'attack', protected: true, points: [{ x: -45, z: -95, yawDeg: 90 }] }],
      objectives: [{ id: 's', type: 'survive', seconds: 60, text: 'campaign.goal.z1.convoy', start: true }] };
    const sim = campaignSim(script);
    const [tank] = unitsOf(sim, 'tank');
    const [car] = unitsOf(sim, 'car');
    const minR = car.def.weapons[0].minRange;
    check(Math.hypot(car.x - tank.x, car.z - tank.z) < minR, 'the car starts inside its minRange of the tank');
    let fired = 0, n = 0;
    while (n < 15 * sim.hz && sim.result === RESULT.NONE) {
      sim.step(idle); n++;
      for (let i = 0; i < sim.events.count; i++) if (sim.events.list[i].type === VEHICLE_EV.FIRE && sim.events.list[i].a === car.index) fired++;
    }
    const d = Math.hypot(car.x - tank.x, car.z - tank.z);
    check(d >= minR && fired > 0, 'the car drove out of its minRange and fired', `distance ${d.toFixed(1)} m (minRange ${minR}), ${fired} shot(s)`);
  }

  section('MechBrain attacks vehicles');
  {
    const script = { version: 1, id: 'tb', arena: 'duel', player: { x: 95, z: 95, yawDeg: 0 },
      routes: { r: [{ x: -80, z: -95 }] },
      groups: [
        { id: 'truck', side: 'allies', kind: 'vehicle', vehicle: 'truckBuilder', count: 1, behavior: 'guard', points: [{ x: -80, z: -95, yawDeg: 0 }] },
        { id: 'raider', side: 'enemies', mech: 'gunner', count: 1, points: [{ x: -60, z: -40, yawDeg: 180 }] }],
      objectives: [{ id: 's', type: 'survive', seconds: 90, text: 'campaign.goal.z1.convoy', start: true }] };
    const sim = campaignSim(script, { brains: true });
    const [truck] = unitsOf(sim, 'truck');
    stepFor(sim, 20);
    check(truck.hp < truck.maxHp, 'an AI mech attacked the (nearer) vehicle', `hp ${truck.hp.toFixed(0)} / ${truck.maxHp}`);
  }

  section('Target references, lock on a vehicle, bodies per race');
  {
    check(!isMonsterRef(VEHICLE_LOCK) && isVehicleRef(VEHICLE_LOCK + 3) && isMonsterRef(MONSTER_LOCK + 5) && !isVehicleRef(MONSTER_LOCK + 5),
      'monster and vehicle references do not overlap');
    const script = { version: 1, id: 'tl', arena: 'duel', player: { x: 0, z: 95, yawDeg: 0 },
      groups: [{ id: 'tank', side: 'enemies', kind: 'vehicle', vehicle: 'tankCannon', count: 1, behavior: 'guard', points: [{ x: 0, z: 60, yawDeg: 0 }] }],
      objectives: [{ id: 's', type: 'survive', seconds: 60, text: 'campaign.goal.z1.convoy', start: true }] };
    const sim = campaignSim(script);
    const p = sim.player;
    const lw = lockWeapon(p);
    if (!lw) info('the campaign test mech has no lock weapon: lock check skipped');
    else {
      const cmd = createCommand();
      cmd.lockTarget = true; cmd.aimYaw = p.legYaw + p.twist;
      let n = 0;
      while (n < 10 * sim.hz && p.lockState !== LOCK.LOCKED && sim.result === RESULT.NONE) { sim.step(cmd); n++; }
      check(p.lockTarget === VEHICLE_LOCK + 0 && p.lockState === LOCK.LOCKED, 'the player locks onto the tank in front', `target ${p.lockTarget}, state ${p.lockState}`);
    }
    const bodies = V.bodies;
    // [C102] a race with its own GLB has its own body; a race without one = the base (the base race's GLB)
    const rx = vehicleBody(bodies, 'tankCannon', 'earth'), rz = vehicleBody(bodies, 'tankCannon', 'venus'), rw = vehicleBody(bodies, 'tankCannon', 'mercury');
    check(rw === bodies.tankCannon && rx === bodies.tankCannon && rz === bodies.tankCannon, 'tankCannon (only TankCannonEarth.glb): every race = the base');
    const hz = vehicleBody(bodies, 'truckBuilder', 'venus'), hw = vehicleBody(bodies, 'truckBuilder', 'mercury');
    check(hz.hull !== bodies.truckBuilder.hull && hw.hull !== bodies.truckBuilder.hull && hz.race === 'venus' && hw.model === 'truckBuilder',
      'truckBuilder: races mercury / venus have their own body, model and race');
    check(vehicleBody(bodies, 'truckBuilder', 'mars').turret === null, 'a race without its own turret keeps the base one (none)');
    const ry = vehicleBody(bodies, 'tankHeavy', 'mars');
    check(ry.turret !== bodies.tankHeavy.turret && ry.muzzle !== bodies.tankHeavy.muzzle, 'tankHeavy mars: own turret and muzzle');
    const z = campaignSim({ ...convoyScript(), groups: [{ ...convoyScript().groups[0], faction: 'venus' }] });
    const [tz] = unitsOf(z, 'trucks');
    check(near(tz.def.radius, vehicleRadius(V.types.truckBuilder, bodies, 'venus')) && !near(tz.def.radius, vehicleRadius(V.types.truckBuilder, bodies, 'earth')),
      'a venus truck gets the venus body', `${tz.def.radius.toFixed(2)} m`);
    check(tz.def.model === 'truckBuilder' && tz.def.modelRace === 'venus', '[C102] a venus truck draws TruckBuilderVenus', `${tz.def.model} ${tz.def.modelRace}`);
    const [tk] = unitsOf(z, 'tanks').length ? unitsOf(z, 'tanks') : [null];
    if (tk) check(tk.def.modelRace === 'earth', '[C102] a tank without a race GLB draws the base race', tk.def.modelRace);
  }

  section('View: every vehicle type drawn as its GLB (VehiclesView, C102)');
  {
    // every type in its base race, then the race variants (truckBuilder / truckDrill mercury mars venus, tankHeavy mars): two simulations,
    // each within modes.campaign.maxVehicles
    const base = Object.entries(V.types).map(([id, t]) => [id, V.bodies[t.body].race]);
    const variants = Object.entries(V.types).flatMap(([id, t]) => Object.keys(V.bodies[t.body].races ?? {}).map((race) => [id, race]));
    for (const [label, list] of [['base races', base], ['race variants', variants]]) {
      const groups = list.map(([id, race], i) => ({ id: `t${i}`, side: i % 2 ? 'enemies' : 'allies', kind: 'vehicle', vehicle: id,
        faction: race, count: 1, behavior: 'guard', points: [{ x: -90 + (i % 7) * 30, z: i < 7 ? 85 : -40, yawDeg: 0 }] }));   // away from the player (95, -80)
      check(groups.length <= modeRules.maxVehicles, `view check ${label}: ${groups.length} vehicles fit maxVehicles`);
      const sim = campaignSim({ ...convoyScript(), routes: {}, triggers: [], groups,
        objectives: [{ id: 'hold', type: 'survive', seconds: 60, text: 'campaign.goal.z1.convoy', start: true }] });
      check(sim.vehicles?.list.length === groups.length, `view check ${label}: the simulation has every vehicle`, `${sim.vehicles?.list.length}`);
      const vv = new VehiclesView(new THREE.Scene(), sim, { effects: null });
      await checkViewModels({ view: vv, label: `VehiclesView (${label})`, check, camera: new THREE.PerspectiveCamera() });
    }
  }

  section('Determinism');
  {
    const script = convoyScript({ trucks: 3 });
    script.groups.push({ id: 'raid', side: 'enemies', mech: 'gunner', count: 2, points: [{ x: 0, z: -60, yawDeg: 180 }, { x: 40, z: -60, yawDeg: 180 }] });
    script.groups.push({ id: 'cars', side: 'enemies', kind: 'vehicle', vehicle: 'tankMissileLight', count: 1, behavior: 'attack', points: [{ x: 60, z: 95, yawDeg: 180 }] });
    const a = campaignSim(script, { brains: true, autoPlayer: true, seed: 5, effects: { tanks: 1 } });
    const b = campaignSim(script, { brains: true, autoPlayer: true, seed: 5, effects: { tanks: 1 } });
    let same = true;
    for (let i = 1; i <= DETERMINISM_TICKS && same; i++) {
      a.step(null); b.step(null);
      if (i % HASH_EVERY === 0) same = a.stateHash() === b.stateHash();
    }
    check(same, `convoy + raiders + missile car twice, same seed: same state hash over ${DETERMINISM_TICKS} ticks`);
  }

  section('Mission Z1');
  const { catalog } = await loadLoadoutData();
  const campaignData = await loadCampaign({ catalog });
  const index = await json(CAMPAIGN_MISSION.index);
  check(index.missions.includes('z1'), 'index lists z1');
  const mission = getMission(campaignData, 'z1');
  const raw = await json(CAMPAIGN_MISSION.file.replace('{id}', 'z1'));
  const r = cleanMissionScript(raw, { mission, data: campaignData, arena: data.district7, balance: data.balance, catalog });
  check(r.ok && r.problems.length === 0, 'z1: script ok (points, routes, vehicle types, briefing)', r.problems.join('; '));
  if (r.warnings.length) info(`z1 warnings: ${r.warnings.join('; ')}`);
  const session = buildMissionSession(catalog, { mission, script: r.script, save: emptyCampaign() });
  check(!!session && session.arenaMode === 'campaign', 'z1: arena session built');
  const balance = mergeBalancePatch(data.balance, session.arenaOptions.balancePatch);
  const z1Sim = (o = {}) => campaignSim({ arena: session.arenaOptions.arena }, { balance, options: o.options ?? session.arenaOptions, ...o });
  {
    const plan = planCampaign(modeRules, session.arenaOptions.campaign).plan;
    const keys = [...plan.objectives.map((o) => o.text), ...plan.radio.map((l) => l.key), 'campaign.hud.escort'];
    const missing = keys.filter((k) => !(k in cs) || !(k in en));
    check(missing.length === 0, 'z1: every text / radio key in cs and en', missing.join(', '));
    check(plan.unsupported.length === 0, 'z1: nothing unsupported', plan.unsupported.join(', '));
  }
  {
    const sim = z1Sim();
    check(unitsOf(sim, 'trucks').length === 3 && unitsOf(sim, 'tanks').length === 1 && unitsOf(sim, 'leadTank').length === 1, 'z1: 3 trucks, 2 tanks (no effects)');
    check(unitsOf(sim, 'waveB').every((v) => v.offstage && !v.alive), 'z1: missile cars wait offstage');
    const eff = z1Sim({ options: { ...session.arenaOptions, campaign: { ...session.arenaOptions.campaign, effects: { tanks: 1, enemies: 1 } } } });
    check(unitsOf(eff, 'tanks').length === 2 && unitsOf(eff, 'waveA').length === 3 && unitsOf(eff, 'waveB').length === 3, 'z1 with effects tanks +1, enemies +1');
  }
  section('Z1 played by a robotic player (follows the convoy, enemies removed as they come)');
  {
    const sim = z1Sim({ seed: 3 });
    const p = sim.player;
    const trucks = unitsOf(sim, 'trucks');
    const notes = [];
    // [C95 QA] ambush B (missile cars, a vehicle group spawned by groupEnter): seen in play (before the robot wrecks them)
    const carsB = unitsOf(sim, 'waveB');
    let carsSeen = 0, carsSpawnTick = -1;
    const follow = (s) => {
      for (const v of carsB) if (!v.offstage && v.spawnTick > 0 && v.alive) { carsSeen |= 1 << v.index; carsSpawnTick = v.spawnTick; }
      // behind the rear truck still standing, on the way it came
      let rear = null;
      for (const t of trucks) if (t.alive && (!rear || t.routeIndex < rear.routeIndex)) rear = t;
      if (rear) { p.x = p.prevX = rear.x + Math.sin(rear.yaw) * 14; p.z = p.prevZ = rear.z + Math.cos(rear.yaw) * 14; }
      for (let i = 1; i < s.mechs.length; i++) { const m = s.mechs[i]; if (m.alive && m.team !== p.team) kill(s, m); }
      for (const v of s.vehicles.list) if (v.alive && v.team !== p.team) wreck(s, v);
    };
    const limit = sim.campaign.plan.timeLimit + 5;
    stepFor(sim, limit, notes, follow);
    const t = sim.campaign.time;
    check(sim.result === RESULT.WIN, 'z1 won by the robotic player', `${sim.result === RESULT.WIN ? 'won' : `reason "${sim.campaign.reason}"`} after ${t.toFixed(0)} s; trucks at ${trucks.map((x) => `(${x.x.toFixed(0)}, ${x.z.toFixed(0)}) hold ${x.hold}`).join(' ')}`);
    check(t >= 120 && t <= 480, 'z1 convoy drive takes 2-8 min without fighting', `${t.toFixed(0)} s`);
    const seenCount = carsB.filter((v) => (carsSeen >> v.index) & 1).length;
    check(carsB.length === 2 && seenCount === carsB.length, 'z1: ambush B missile cars spawned (groupEnter ambush2)',
      `${seenCount}/${carsB.length} seen alive, spawn tick ${carsSpawnTick}`);
    check(carsB.every((v) => !v.offstage), 'z1: ambush B never back offstage after its spawn', carsB.map((v) => `#${v.index} offstage ${v.offstage} alive ${v.alive} hold ${v.hold}`).join(', '));
    const said = new Set(notes.filter((x) => x.kind === NOTICE.RADIO).map((x) => x.key));
    for (const k of ['campaign.radio.z1.ambush1', 'campaign.radio.z1.ambush2', 'campaign.radio.z1.ambush3', 'campaign.radio.z1.done']) check(said.has(k), `z1 radio ${k.split('.').pop()} said`);
  }
  section('Z1 played by the AI player (to the end, informative)');
  {
    const sim = z1Sim({ seed: 9, brains: true, autoPlayer: true });
    stepFor(sim, sim.campaign.plan.timeLimit + 5);
    const trucks = unitsOf(sim, 'trucks');
    check(sim.result !== RESULT.NONE, 'z1 AI run decided before the time limit + 5 s');
    const carsB = unitsOf(sim, 'waveB');
    if (sim.result === RESULT.WIN) {   // the convoy reached the depot = it passed ambush2: the cars came into play
      check(carsB.every((v) => !v.offstage && v.spawnTick > 0), 'z1 AI run: ambush B spawned',
        carsB.map((v) => `#${v.index} offstage ${v.offstage} alive ${v.alive} spawnTick ${v.spawnTick} hold ${v.hold} at (${v.x.toFixed(0)}, ${v.z.toFixed(0)})`).join(', '));
    }
    info(`Z1 AI run: ${sim.result === RESULT.WIN ? 'won' : `lost (${sim.campaign.reason})`} after ${sim.campaign.time.toFixed(0)} s; trucks ${trucks.filter((x) => x.alive).length}/3, tanks ${unitsOf(sim, 'tanks').concat(unitsOf(sim, 'leadTank')).filter((x) => x.alive).length}/2`);
  }

  section('Forbidden APIs in the new simulation files');
  for (const f of NEW_SIM_FILES) {
    const src = await (await fetch(new URL(`../src/${f}`, import.meta.url))).text();
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    const m = code.match(FORBIDDEN);
    check(!m, `src/${f} uses no forbidden API`, m ? `found "${m[0]}"` : '');
  }
  check(vehicleRules({}).thinkSeconds > 0, 'vehicleRules defaults');

  log(failures ? `\n<span class="bad">${failures} check(s) failed</span>` : '\n<span class="ok">all checks passed</span>');
}

main().catch((err) => { console.error(err); log(`<span class="bad">ERROR</span> ${err?.stack || err}`); });
