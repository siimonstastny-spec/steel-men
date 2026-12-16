// STEEL MEN: Crew - checks of block C99 (campaign: the Mars chapter): the objective search + trigger searched of
// src/sim/campaignPlan.js + campaign.js (stay in zones, progress kept, halted by a near enemy), the storm (AI sight
// share, the dust config + StormDustView), missions R2 / R3 / R4 / R5 (data/campaign/missions/r2-r5.json) against the
// campaign data, the arenas, the balance and the catalog, their i18n, the outro cutscene r5_outro, the consequences of
// choice 2 (settlement: spare / burn) on the counts of R3 / R4 / R5 and Oren's guide in R5, robotic passes (R5 both
// branches: starts damaged, ends on foot), an AI run of R3 (informative), determinism. Open dev/campaign-mars-test.html
// through the local server (port 8090). Nothing is saved.
import * as THREE from 'three';
import { ArenaSim, RESULT } from '../src/sim/ArenaSim.js';
import { createCommand } from '../src/sim/mech.js';
import { damageMech } from '../src/sim/damage.js';
import { resolveMatch } from '../src/sim/match.js';
import { planCampaign, TRIG, OBJ, ACT } from '../src/sim/campaignPlan.js';
import { OBJ_STATE, NOTICE, focusObjective, objectiveMarker, objectiveProgress, searchArea, searchedCount } from '../src/sim/campaign.js';
import { damageVehicle, HOLD } from '../src/sim/vehicles.js';
import { createBrain } from '../src/ai/MechBrain.js';
import { ARENA_RULES } from '../src/config.js';
import { CAMPAIGN_MISSION, CAMPAIGN_VARIANT_LOOK, CAMPAIGN_DUST } from '../src/config/campaign.js';
import { loadLoadoutData } from '../src/loadout/data.js';
import { mergeBalancePatch } from '../src/loadout/convert.js';
import { loadCampaign } from '../src/campaign/data.js';
import { getMission } from '../src/campaign/campaign.js';
import { cleanCampaignState } from '../src/campaign/save.js';
import { applyMissionResult, effectsFor, effectTotals } from '../src/campaign/progress.js';
import { cleanMissionScript } from '../src/campaign/mission.js';
import { buildMissionSession } from '../src/campaign/missionSession.js';
import { cleanCutscene } from '../src/view/campaign/cutsceneData.js';
import { StormDustView } from '../src/view/StormDustView.js';
import { validateMapCultures } from '../src/view/assets/mapLayout.js';
import { MAP_PATHS, MAP_PLANETS } from '../src/config/maps.js';
import cs from '../src/i18n/cs.js';
import en from '../src/i18n/en.js';

const MARS = ['r2', 'r3', 'r4', 'r5'];
const DETERMINISM_TICKS = 1500;
const HASH_EVERY = 250;
const SEED = 4343;   // the campaign seed of the test saves (effect rolls)
const MIN_MINUTES = 3;   // a robotic pass is faster than a player; the brief asks ~5-8 min of play (informative below this)

const out = document.getElementById('out');
const lines = [];
let failures = 0;
const log = (s) => { lines.push(s); out.innerHTML = lines.join('\n'); };
const check = (ok, label, detail = '') => {
  if (!ok) failures++;
  log(`<span class="${ok ? 'ok' : 'bad'}">${ok ? 'OK  ' : 'FAIL'}</span> ${label}${detail ? ` - ${detail}` : ''}`);
};
const info = (s) => log(`<span class="info">INFO</span> ${s}`);
const section = (title) => log(`\n<b>${title}</b>`);
const json = (path) => fetch(new URL(`../${path}`, import.meta.url)).then((r) => { if (!r.ok) throw new Error(`${path}: ${r.status}`); return r.json(); });

const rules = ARENA_RULES;
const data = { balance: null, arenas: {} };

function campaignSim(options, { seed = 1, brains = false, autoPlayer = false, balance = data.balance } = {}) {
  const match = resolveMatch(balance, CAMPAIGN_MISSION.mode, options);
  return new ArenaSim({ balance, arena: data.arenas[options.arena], match, rules, seed, createBrain: brains ? createBrain : null, autoPlayer });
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
/** Every part of m far past its HP (a group with retreat keeps its core at the threshold) */
function kill(sim, m) {
  for (let n = 0; n < 4 && m.alive; n++) {
    m.shield = 0;
    for (let pi = 0; pi < m.def.parts.length && m.alive; pi++) {
      if (m.partHp[pi] > 0) damageMech(sim, m, pi, m.partHp[pi] + 1000, -1, m.x, m.z, m.x, m.def.parts[pi].cy, m.z);
    }
  }
  return !m.alive;
}
const wreck = (sim, v) => damageVehicle(sim, v, 0, 1e9, -1, 0, v.x, v.y + 1, v.z);
const groupOf = (sim, gid) => sim.campaign.plan.groups.find((x) => x.id === gid);
const unitsOf = (sim, gid) => {
  const g = groupOf(sim, gid);
  if (!g) return [];
  return g.vehicle ? sim.vehicles.list.slice(g.first, g.first + g.count) : sim.mechs.slice(g.first, g.first + g.count);
};
const objIndex = (sim, id) => sim.campaign.plan.objectives.findIndex((o) => o.id === id);
const objState = (sim, id) => sim.campaign.obj[objIndex(sim, id)];
const said = (notes) => new Set(notes.filter((x) => x.kind === NOTICE.RADIO).map((x) => x.key));
const place = (o, x, z) => { o.x = o.prevX = x; o.z = o.prevZ = z; };

/** Synthetic duel-arena script with a search objective (points free of the duel arena's obstacles, as in C95 / C98) */
const searchScript = (o = {}) => ({
  version: 1, id: 'ts', arena: 'duel', player: { x: 95, z: -80, yawDeg: 90 },
  zones: { a: { x: 95, z: -80, r: 8 }, b: { x: -60, z: 95, r: 8 }, c: { x: 80, z: 80, r: 8 } },
  groups: [{ id: 'rival', side: 'enemies', mech: 'gunner', count: 1, spawn: 'start', ai: false, points: [{ x: -90, z: -95, yawDeg: 0 }] }],
  objectives: o.objectives ?? [
    { id: 'look', type: 'search', zones: ['a', 'b'], seconds: 4, contested: 30, text: 'campaign.goal.r2.search', start: true, next: ['wait'] },
    { id: 'wait', type: 'survive', seconds: 3, text: 'campaign.goal.r2.orders' }],
  triggers: o.triggers ?? [
    { on: { type: 'searched', objective: 'look', zone: 'a' }, do: [{ type: 'radio', speaker: 'merc', key: 'campaign.radio.r2.hut1' }] },
    { on: { type: 'searched', objective: 'look', zone: 'b' }, do: [{ type: 'radio', speaker: 'merc', key: 'campaign.radio.r2.hut2' }] },
    { on: { type: 'searched', objective: 'look' }, do: [{ type: 'radio', speaker: 'merc', key: 'campaign.radio.r2.nothing' }] }],
});
const synth = (script, effects = {}) => ({ arena: script.arena, playerMech: 'standard', campaign: { mission: script.id, script, effects } });

/** A save with the mercenary made and the Earth chapter + R1 done (choice 2 not taken yet) */
const saveBeforeR2 = () => cleanCampaignState({ gender: 'm', portrait: 'merc_m1', seed: SEED, done: ['p1', 'p2', 'z1', 'z2', 'z3', 'z4', 'z5', 'r1'] });

async function main() {
  const arenaIds = ['duel', 'red_mine', 'anchorage'];
  const [balance, ...arenas] = await Promise.all([json('data/balance.json'), ...arenaIds.map((a) => json(`data/arenas/${a}.json`))]);
  data.balance = balance;
  arenaIds.forEach((a, i) => { data.arenas[a] = arenas[i]; });
  const modeRules = balance.modes.campaign;

  section('Search in the plan');
  {
    const { plan, problems } = planCampaign(modeRules, synth(searchScript()).campaign);
    check(problems.length === 0, 'no problems', problems.join('; '));
    const o = plan.objectives.find((x) => x.id === 'look');
    check(o.type === OBJ.SEARCH && o.zone === -1 && o.areas.join() === '0,1' && o.seconds === 4 && o.contested === 30 && o.areaBase === 0,
      'search objective: zones, seconds, contested, no single zone', JSON.stringify({ areas: o.areas, zone: o.zone, base: o.areaBase }));
    check(plan.searchSlots === 2, 'plan.searchSlots = zones of all search objectives');
    const st = plan.triggers.filter((t) => t.on === TRIG.SEARCHED);
    check(st.length === 3 && st[0].b === 0 && st[1].b === 1 && st[2].b === -1, 'trigger searched: zone index / -1 = any');
    const two = planCampaign(modeRules, synth(searchScript({ objectives: [
      { id: 'one', type: 'search', zone: 'c', seconds: 2, text: 'campaign.goal.r2.search', start: true, next: ['two'] },
      { id: 'two', type: 'search', zones: ['a', 'b'], seconds: 2, text: 'campaign.goal.r2.search' }], triggers: [] })).campaign).plan;
    check(two.searchSlots === 3 && two.objectives[1].areaBase === 1 && two.objectives[0].areas.join() === '2', 'two search objectives: slots in a row, zone = one area');
    const bad = (objectives, triggers = []) => planCampaign(modeRules, synth(searchScript({ objectives, triggers })).campaign).problems;
    check(bad([{ id: 'x', type: 'search', seconds: 3, text: 'campaign.goal.r2.search', start: true }]).some((p) => p.includes('zones')), 'search without zones reported');
    check(bad([{ id: 'x', type: 'search', zones: ['a'], text: 'campaign.goal.r2.search', start: true }]).some((p) => p.includes('seconds')), 'search without seconds reported');
    check(bad([{ id: 'x', type: 'survive', seconds: 3, text: 'campaign.goal.r2.orders', start: true }],
      [{ on: { type: 'searched', objective: 'x' }, do: [] }]).length > 0, 'trigger searched on a non-search objective reported');
    check(bad([{ id: 'x', type: 'search', zones: ['a'], seconds: 3, text: 'campaign.goal.r2.search', start: true }],
      [{ on: { type: 'searched', objective: 'x', zone: 'b' }, do: [] }]).length > 0, 'trigger searched on a zone outside the objective reported');
  }

  section('Search in the simulation');
  {
    const sim = campaignSim(synth(searchScript()));
    const notes = [];
    const cs0 = sim.campaign;
    const i = objIndex(sim, 'look');
    const prog = { done: 0, total: 0, seconds: 0, hp: 0, blocked: true };
    const p = sim.player;
    const rival = unitsOf(sim, 'rival')[0];
    check(searchArea(sim, i) === 0, 'the player starts in zone a: searchArea = 0');
    stepFor(sim, 2, notes);
    objectiveProgress(sim, i, prog);
    check(prog.done === 0 && prog.total === 2 && prog.hp > 0.4 && prog.hp < 0.6 && !prog.blocked, 'half way in zone a: progress ~50 %, not blocked', JSON.stringify(prog));
    place(p, 80, 80);   // out of every zone (zone c is not the objective's)
    const kept = cs0.search[0];
    stepFor(sim, 1, notes);
    objectiveProgress(sim, i, prog);
    check(cs0.search[0] === kept && searchArea(sim, i) === -1 && prog.hp === -1, 'outside: progress kept, not growing, hp -1');
    place(p, 95, -80);
    stepFor(sim, 2.2, notes);
    check(searchedCount(sim, i) === 1 && said(notes).has('campaign.radio.r2.hut1') && said(notes).has('campaign.radio.r2.nothing'),
      'zone a done: searched a fired, "any" also once', `${[...said(notes)].join(', ')}`);
    const mk = { x: 0, z: 0, r: 0 };
    check(objectiveMarker(sim, i, mk) && mk.x === -60 && mk.z === 95, 'marker = the unsearched zone b');
    place(p, -60, 95);
    place(rival, -60, 80);   // 15 m away: inside contested 30
    stepFor(sim, 2, notes);
    objectiveProgress(sim, i, prog);
    check(cs0.search[1] === 0 && prog.blocked, 'an enemy within contested: progress halted, blocked shown', `${cs0.search[1]}`);
    const h1 = sim.stateHash();
    kill(sim, rival);
    stepFor(sim, 4.2, notes);
    check(searchedCount(sim, i) === 2 && objState(sim, 'look') === OBJ_STATE.DONE, 'enemy down: zone b done, objective done');
    check(said(notes).has('campaign.radio.r2.hut2'), 'searched b fired');
    check(notes.filter((n) => n.kind === NOTICE.RADIO && n.key === 'campaign.radio.r2.nothing').length === 1, 'searched "any" fired once');
    check(sim.stateHash() !== h1, 'search progress is in the state hash (hash changed)');
    stepFor(sim, 3.5, notes);
    check(sim.result === RESULT.WIN, 'mission won after the wait');
    sim.reset();
    check(sim.campaign.search.every((v) => v === 0) && sim.campaign.obj[i] === OBJ_STATE.ACTIVE, 'reset: no progress, search active again');
    // without contested: an enemy next to the player does not halt it
    const free = searchScript();
    free.objectives[0] = { ...free.objectives[0], contested: 0 };
    const sim2 = campaignSim(synth(free));
    place(unitsOf(sim2, 'rival')[0], 95, -70);
    stepFor(sim2, 4.2);
    check(searchedCount(sim2, 0) === 1, 'contested 0: a near enemy does not halt the search');
  }

  section('Storm (variant storm: AI sees less, dust)');
  {
    const share = modeRules.variants?.storm?.sightShare;
    check(Number.isFinite(share) && share < 1, 'balance modes.campaign.variants.storm.sightShare < 1', `${share}`);
    const look = CAMPAIGN_VARIANT_LOOK.storm;
    check(!!look && !!CAMPAIGN_DUST[look.dust], 'storm look names a dust config (CAMPAIGN_DUST)', look?.dust);
    const dust = CAMPAIGN_DUST.storm;
    check(dust.count > 0 && dust.halfWidth > 0 && dust.height > 0 && Array.isArray(dust.wind) && dust.wind.length === 3, 'dust config complete');
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(70, 1, 0.1, 1000);
    const view = new StormDustView(scene, dust);
    check(scene.children.includes(view.points), 'StormDustView adds its points to the scene');
    const before = view.geometry.attributes.position.array[0];
    camera.position.set(100, 2, 50);
    for (let k = 0; k < 30; k++) view.update(1 / 30, camera);
    check(!view.points.visible || view.geometry.attributes.position.array[0] !== before, 'the motes move with the wind', `visible ${view.points.visible}`);
    view.dispose();
    check(!scene.children.includes(view.points), 'dispose removes them');
  }

  section('Missions R2, R3, R4, R5: scripts, sessions, i18n');
  const { catalog } = await loadLoadoutData();
  const campaignData = await loadCampaign({ catalog });
  const index = await json(CAMPAIGN_MISSION.index);
  const scripts = {};
  for (const id of MARS) {
    check(index.missions.includes(id), `index lists ${id}`);
    const mission = getMission(campaignData, id);
    const raw = await json(CAMPAIGN_MISSION.file.replace('{id}', id));
    const r = cleanMissionScript(raw, { mission, data: campaignData, arena: data.arenas[mission.arena], balance, catalog });
    check(r.ok && r.problems.length === 0, `${id}: script ok (points, groups, briefing, speakers)`, r.problems.join('; '));
    if (r.warnings.length) info(`${id} warnings: ${r.warnings.join('; ')}`);
    scripts[id] = { mission, script: r.script };
    const session = buildMissionSession(catalog, { mission, script: r.script, save: saveBeforeR2() });
    check(!!session && session.arenaMode === 'campaign', `${id}: arena session built`);
    if (!session) continue;
    const plan = planCampaign(modeRules, session.arenaOptions.campaign).plan;
    const keys = [...plan.objectives.map((o) => o.text), ...plan.radio.map((l) => l.key)];
    const missing = keys.filter((k) => !(k in cs) || !(k in en));
    check(missing.length === 0, `${id}: every text / radio key in cs and en`, missing.join(', '));
    const genderOnly = Object.keys(cs).filter((k) => k.startsWith(`campaign.radio.${id}.`) && /\.(m|f)$/.test(k) && !(k.replace(/\.(m|f)$/, '') in cs));
    check(genderOnly.length === 0, `${id}: every .m / .f line has its base key`, genderOnly.join(', '));
    const noEn = Object.keys(cs).filter((k) => (k.startsWith(`campaign.radio.${id}.`) || k.startsWith(`campaign.goal.${id}.`)) && !(k in en));
    check(noEn.length === 0, `${id}: every cs key (gendered too) is in en`, noEn.join(', '));
    check(plan.unsupported.length === 0, `${id}: nothing unsupported`, plan.unsupported.join(', '));
    check(plan.variant === (mission.variant ?? null), `${id}: variant ${plan.variant ?? 'none'}`);
    const hard = plan.groups.find((g) => g.id === 'hardSquad');
    check(!!hard && hard.count === 0, `${id}: the hard-only group is off on normal`);
    const hardPlan = planCampaign(modeRules, { ...session.arenaOptions.campaign, difficulty: 'hard' }).plan;
    check(hardPlan.groups.find((g) => g.id === 'hardSquad')?.count === 1, `${id}: the hard-only group has 1 unit on hard`);
  }
  check(['campaign.hud.search', 'campaign.hud.searchBlocked'].every((k) => k in cs && k in en), 'HUD search keys in cs and en');
  {
    const cut = cleanCutscene(await json('data/campaign/cutscenes/r5_outro.json'));
    check(!!cut.cutscene && cut.problems.length === 0, 'r5_outro: cutscene ok', cut.problems.join('; '));
    const ck = [cut.cutscene?.title, cut.cutscene?.sub, ...(cut.cutscene?.subtitles ?? []).map((s) => s.key)].filter(Boolean);
    const cm = ck.filter((k) => !(k in cs) || !(k in en));
    check(ck.length > 0 && cm.length === 0, 'r5_outro: title / subtitle keys in cs and en', cm.join(', '));
    const plan = planCampaign(modeRules, buildMissionSession(catalog, { mission: scripts.r5.mission, script: scripts.r5.script, save: saveBeforeR2() }).arenaOptions.campaign).plan;
    check(plan.cutscenes.outro === 'r5_outro', 'r5: outro cutscene r5_outro');
    check(plan.props.length === 1, 'r5: the boat prop');
  }
  const sessionFor = (id, save) => {
    const s = scripts[id];
    const session = buildMissionSession(catalog, { mission: s.mission, script: s.script, save });
    return { session, balance: mergeBalancePatch(balance, session.arenaOptions.balancePatch) };
  };
  const simFor = (id, save, o = {}) => {
    const { session, balance: b } = sessionFor(id, save);
    return campaignSim(session.arenaOptions, { balance: b, ...o });
  };

  section('Storm in R3: the AI sight range');
  {
    const r2 = simFor('r2', saveBeforeR2());
    const r3 = simFor('r3', saveBeforeR2());
    const a = r2.world.difficulty?.sightRange, b = r3.world.difficulty?.sightRange;
    check(r3.campaign.plan.variant === 'storm' && Math.abs(b - a * modeRules.variants.storm.sightShare) < 1e-6, 'R3 storm: sightRange x storm sightShare', `${a} -> ${b}`);
  }

  section('Choice 2 (settlement) changes R3 / R4 / R5 (data/campaign.json effects)');
  const base = saveBeforeR2();
  const after = (choice) => {
    const s2 = applyMissionResult(base, 'r2', { success: true, choice }, campaignData);
    const s3 = applyMissionResult(s2.save, 'r3', { success: true }, campaignData);
    const s4 = applyMissionResult(s3.save, 'r4', { success: true }, campaignData);
    return { ok: s2.ok && s3.ok && s4.ok, s2: s2.save, s3: s3.save, s4: s4.save,
      r3: effectTotals(effectsFor(s2.save, 'r3')), r4: effectTotals(effectsFor(s3.save, 'r4')), r5: effectTotals(effectsFor(s4.save, 'r5')) };
  };
  const spare = after('spare');
  const burn = after('burn');
  {
    check(spare.ok && burn.ok, 'r2 + r3 + r4 results accepted for both options');
    info(`spare: r3 ${JSON.stringify(spare.r3)}, r4 ${JSON.stringify(spare.r4)}, r5 ${JSON.stringify(spare.r5)}; burn: r3 ${JSON.stringify(burn.r3)}, r4 ${JSON.stringify(burn.r4)}, r5 ${JSON.stringify(burn.r5)}`);
    check(spare.r3.enemies <= -1 && spare.r4.enemies <= -1 && !spare.r5.enemies && spare.r5.guide === 1 && !spare.r3.guide && !spare.r4.guide,
      'spare: fewer enemies in R3 + R4, the guide in R5 only');
    check(burn.r3.enemies >= 1 && burn.r4.enemies >= 1 && burn.r5.enemies >= 1 && !burn.r5.guide, 'burn: more enemies in R3, R4, R5, no guide');
    // [C99 final] a replay plays the branch of the first time: effectsFor(save, id, data) rebuilds the used-up effects
    for (const [label, o] of [['spare', spare], ['burn', burn]]) {
      const done = applyMissionResult(o.s4, 'r5', { success: true }, campaignData);
      const again = effectTotals(effectsFor(done.save, 'r5', campaignData));
      check(done.ok && JSON.stringify(again) === JSON.stringify(o.r5) && effectsFor(done.save, 'r5').length === 0,
        `${label}: an R5 replay gets the same choice effects as the first play`, `${JSON.stringify(again)} vs ${JSON.stringify(o.r5)}`);
      const r3again = effectTotals(effectsFor(applyMissionResult(o.s4, 'r5', { success: true }, campaignData).save, 'r3', campaignData));
      check(JSON.stringify(r3again) === JSON.stringify(o.r3), `${label}: an R3 replay too`, JSON.stringify(r3again));
    }
    const count = (sim, gid) => unitsOf(sim, gid).length;
    const none3 = simFor('r3', base), sp3 = simFor('r3', spare.s2), bu3 = simFor('r3', burn.s2);
    info(`R3 clans: none ${count(none3, 'clans')}, spare ${count(sp3, 'clans')}, burn ${count(bu3, 'clans')}`);
    check(count(sp3, 'clans') < count(none3, 'clans') && count(bu3, 'clans') > count(none3, 'clans'), 'R3: spare = fewer clan mechs, burn = more');
    const none4 = simFor('r4', base), sp4 = simFor('r4', spare.s3), bu4 = simFor('r4', burn.s3);
    info(`R4 alarm: none ${count(none4, 'alarm')}, spare ${count(sp4, 'alarm')}, burn ${count(bu4, 'alarm')}`);
    check(count(sp4, 'alarm') < count(none4, 'alarm') && count(bu4, 'alarm') > count(none4, 'alarm'), 'R4: spare = a smaller alarm, burn = a bigger one');
    const sp5 = simFor('r5', spare.s4), bu5 = simFor('r5', burn.s4), none5 = simFor('r5', base);
    info(`R5 hunters + pursuit: none ${count(none5, 'hunters') + count(none5, 'pursuit')}, burn ${count(bu5, 'hunters') + count(bu5, 'pursuit')}`);
    check(count(bu5, 'hunters') + count(bu5, 'pursuit') > count(none5, 'hunters') + count(none5, 'pursuit'), 'R5: burn = more hunters / pursuers');
    // an objective with `if` stays in the plan, switched off (enabled false) [C99 QA]
    const flagOn = (sim, id) => sim.campaign.plan.objectives.find((o) => o.id === id)?.enabled === true;
    check(count(sp5, 'sahr') === 2 && count(sp5, 'artillery') === 0 && count(sp5, 'roadblock') === 0, 'R5 spare: two Sahr mechs, no artillery, no road block');
    check(count(bu5, 'sahr') === 0 && count(bu5, 'artillery') === 1 && count(bu5, 'roadblock') === 1, 'R5 burn: no Sahr mechs, artillery and the road block');
    info(`R5 objectives spare: ${sp5.campaign.plan.objectives.map((o) => o.id).join(', ')}; burn: ${bu5.campaign.plan.objectives.map((o) => o.id).join(', ')}`);
    check(!!flagOn(sp5, 'ravine') && !flagOn(sp5, 'south'), 'R5 spare: the short way through the ravine');
    check(!flagOn(bu5, 'ravine') && !!flagOn(bu5, 'south') && !!flagOn(bu5, 'market'), 'R5 burn: the long way through the colony');
  }

  section('Fixes after QA (ifUnits, effectMax, lose text, unit any, scripted props)');
  {
    // ifUnits: the "clans are coming" line only when group clans has units (spare can leave it 0)
    const radioTrig = (sim, key) => sim.campaign.plan.triggers.some((t) => t.actions.some((a) => a.type === ACT.RADIO && sim.campaign.plan.radio[a.index].key === key));
    const sp3 = simFor('r3', spare.s2), none3 = simFor('r3', base);
    info(`R3 clans: spare ${unitsOf(sp3, 'clans').length}, none ${unitsOf(none3, 'clans').length}`);
    check(unitsOf(sp3, 'clans').length > 0 || !radioTrig(sp3, 'campaign.radio.r3.clans'), 'R3: no "clans are coming" trigger when the group has 0 units');
    check(radioTrig(none3, 'campaign.radio.r3.clans'), 'R3: the clans line stays when the clans come');
    const zero = planCampaign(modeRules, synth({ ...searchScript(), groups: [...searchScript().groups,
      { id: 'none', side: 'enemies', mech: 'gunner', count: 0, spawn: 'trigger', points: [{ x: 80, z: 80 }] }],
    triggers: [{ on: { type: 'time', s: 1 }, ifUnits: 'none', do: [{ type: 'radio', speaker: 'merc', key: 'campaign.radio.r2.hut1' }] },
      { on: { type: 'time', s: 1 }, ifUnits: 'rival', do: [{ type: 'radio', speaker: 'merc', key: 'campaign.radio.r2.hut2' }] }] }).campaign);
    check(zero.problems.length === 0 && zero.plan.triggers.length === 1 && zero.plan.radio[zero.plan.triggers[0].actions[0].index].key === 'campaign.radio.r2.hut2',
      'ifUnits: a trigger of a 0-unit group is dropped, of a group with units kept', zero.problems.join('; '));
    // effectMax: a positive effect adds at most effectMax to the group
    const capped = (effects) => planCampaign(modeRules, synth({ ...searchScript(), groups: [
      { id: 'rival', side: 'enemies', mech: 'gunner', count: 1, effect: 'enemies', effectMax: 1, spawn: 'start', ai: false,
        points: [{ x: -90, z: -95 }, { x: 80, z: 80 }, { x: -60, z: 95 }, { x: 95, z: -80 }] }] }, effects).campaign).plan.groups[0].count;
    check(capped({ enemies: 3 }) === 2 && capped({ enemies: -1 }) === 0 && capped({}) === 1, 'effectMax caps +3 to +1, a negative effect stays',
      `+3 -> ${capped({ enemies: 3 })}, -1 -> ${capped({ enemies: -1 })}`);
    const bu5 = simFor('r5', burn.s4);
    const n = (gid) => unitsOf(bu5, gid).length;
    info(`R5 burn (enemies ${burn.r5.enemies}): hunters ${n('hunters')}, pursuit ${n('pursuit')}, roadblock ${n('roadblock')}, lastWave ${n('lastWave')}`);
    check(n('hunters') <= 2 && n('pursuit') <= 2, 'R5 burn: hunters / pursuit get at most +1 each (effectMax)');
    // lose text: the enemy convoy of R3 reaches the meeting by itself (no robot) = lost with the own failure text
    const lost = simFor('r3', base, { seed: 31 });
    const notes = [];
    stepFor(lost, lost.campaign.plan.timeLimit + 5, notes);
    const end = notes.find((x) => x.kind === NOTICE.END);
    check(lost.result === RESULT.LOSE && lost.campaign.failText === 'campaign.fail.r3.convoy' && end?.text === 'campaign.fail.r3.convoy',
      'R3: the convoy at the meeting = lost with its own failure text', `${lost.campaign.time.toFixed(0)} s, reason ${lost.campaign.reason}, text ${lost.campaign.failText}`);
    check('campaign.fail.r3.convoy' in cs && 'campaign.fail.r3.convoy' in en, 'R3 failure text in cs and en');
    lost.reset();
    check(lost.campaign.failText === null, 'reset clears the failure text');
    // unit "any": the line fires for whichever truck goes first
    const anyT = simFor('r3', base, { seed: 32 });
    const an = [];
    let wrecked = false;
    stepFor(anyT, 25, an, (s) => {
      const t = unitsOf(s, 'convoy');
      if (!wrecked && s.campaign.spawned[s.campaign.plan.groups.findIndex((g) => g.id === 'convoy')] && t[2]?.alive && !t[2].offstage) { wreck(s, t[2]); wrecked = true; }
    });
    check(wrecked && said(an).has('campaign.radio.r3.first'), 'R3: "one truck down" for the third truck (unitDestroyed unit any)');
    // scripted props skip the planet / district culture check (R5: an Earth boat on Mars)
    const pieces = await json(MAP_PATHS.pieces);
    const prop = { piece: 'earth_ship_docked', x: 200, z: 205, rot: 0, scale: 0.55, detail: 1 };
    const mine = data.arenas.red_mine;
    const errs = (p) => validateMapCultures({ ...mine, backdrop: [...(mine.backdrop ?? []), p] }, pieces, MAP_PLANETS).filter((e) => e.includes('earth_ship_docked'));
    check(errs(prop).length > 0 && errs({ ...prop, scripted: true }).length === 0, 'scripted prop: no culture error (an unscripted one still reported)');
  }

  /** Robot: stands at the focused objective's place (reach zone / nearest search zone; on foot: the pedestrian),
   * every enemy (not protected / not withdrawing) removed, vehicles and aircraft too */
  const marker = { x: 0, z: 0, r: 0 };
  const robot = () => (s) => {
    const p = s.player;
    const i = focusObjective(s);
    const o = i >= 0 ? s.campaign.plan.objectives[i] : null;
    if (o && (o.type === OBJ.SEARCH || (o.type === OBJ.REACH && o.zone >= 0)) && objectiveMarker(s, i, marker)) {
      if (s.onFoot?.active) place(s.onFoot, marker.x, marker.z);
      else place(p, marker.x, marker.z);
    }
    for (let k = 1; k < s.mechs.length; k++) {
      const m = s.mechs[k];
      if (m.alive && m.team !== p.team && !m.neutral && !m.invulnerable) kill(s, m);
    }
    if (s.vehicles) for (const v of s.vehicles.list) if (v.alive && v.team !== p.team && !v.neutral && !v.invulnerable) wreck(s, v);
  };
  const pass = (id, save, seed, wanted, never = [], watch = null) => {
    const sim = simFor(id, save, { seed });
    const notes = [];
    const bot = robot();
    stepFor(sim, sim.campaign.plan.timeLimit + 5, notes, (s) => { watch?.(s); bot(s); });   // watch sees the tick before the robot
    check(sim.result === RESULT.WIN, `${id} won`, sim.result === RESULT.WIN ? `${sim.campaign.time.toFixed(0)} s` : `reason "${sim.campaign.reason}"`);
    if (sim.campaign.time < MIN_MINUTES * 60) info(`${id}: a robotic pass takes ${sim.campaign.time.toFixed(0)} s (no walking, no fighting)`);
    const keys = said(notes);
    for (const k of wanted) check(keys.has(`campaign.radio.${id}.${k}`), `${id} radio ${k} said`);
    for (const k of never) check(!keys.has(`campaign.radio.${id}.${k}`), `${id} radio ${k} not said`);
    return { sim, notes, keys };
  };

  section('Escort leash only on the player\'s side (vehicles.js, C99)');
  {
    // [C99 QA] synthetic duel convoys (south band z = -95, east-bound from x -90, points as in
    // dev/campaign-vehicles-test.js); the player stands still at (-60, 95), a point inside the arena (QA: a point outside is
    // pulled to the edge): once a truck passes x -60 the player is "behind" it and ~190 m away - farther than escortLeash
    // (75) and escortThreatRange (70), so an enemy truck is never stopped by the player's threat either
    const STAND = { x: -60, z: 95 };
    const convoy = (side) => ({
      version: 1, id: 'tl', arena: 'duel', player: { x: STAND.x, z: STAND.z, yawDeg: 90 },
      zones: { dest: { x: 80, z: -95, r: 12 } },
      routes: { south: [{ x: -80, z: -95 }, { x: 0, z: -95 }, { x: 80, z: -95 }] },
      groups: [{ id: 'trucks', side, kind: 'vehicle', vehicle: 'truckBuilder', count: 1, behavior: 'escort', route: 'south', speed: 6,
        points: [{ x: -90, z: -95, yawDeg: -90 }] }],
      objectives: [{ id: 's', type: 'survive', seconds: 90, text: 'campaign.goal.r3.report', start: true }],
      triggers: [{ on: { type: 'groupEnter', group: 'trucks', zone: 'dest' }, do: [{ type: 'radio', speaker: 'dral', key: 'campaign.radio.r3.lost' }] }],
    });
    const run = (side) => {
      const sim = campaignSim(synth(convoy(side)));
      const [truck] = unitsOf(sim, 'trucks');
      const notes = [];
      const x0 = truck.x;
      let leash = 0;
      stepFor(sim, 40, notes, (s) => {
        place(s.player, STAND.x, STAND.z);
        if (truck.hold === HOLD.LEASH) leash++;
      });
      return { truck, x0, leash, arrived: said(notes).has('campaign.radio.r3.lost'), sim };
    };
    const foe = run('enemies');
    check(foe.truck.team !== foe.sim.player.team && foe.arrived && foe.leash === 0, 'enemy convoy reaches its target without the player (never waits on the leash)',
      `x ${foe.x0.toFixed(0)} -> ${foe.truck.x.toFixed(0)}, leash ticks ${foe.leash}, hold ${foe.truck.hold}`);
    const al = run('allies');
    check(al.truck.team === al.sim.player.team && !al.arrived && al.leash > 0 && al.truck.hold === HOLD.LEASH && al.truck.x > STAND.x,
      'allied convoy waits for the player left behind (leash)', `x ${al.x0.toFixed(0)} -> ${al.truck.x.toFixed(0)}, hold ${al.truck.hold}`);
    // Z1: the escorted trucks are on the player's side; the player stays at its start (inside the map), every enemy is
    // removed (no threat stop): once the convoy is more than escortLeash ahead the lead truck waits
    const z1m = getMission(campaignData, 'z1');
    const z1raw = await json(CAMPAIGN_MISSION.file.replace('{id}', 'z1'));
    data.arenas[z1m.arena] ??= await json(`data/arenas/${z1m.arena}.json`);
    const z1 = cleanMissionScript(z1raw, { mission: z1m, data: campaignData, arena: data.arenas[z1m.arena], balance, catalog });
    const z1s = buildMissionSession(catalog, { mission: z1m, script: z1.script, save: base });
    const z1sim = campaignSim(z1s.arenaOptions, { balance: mergeBalancePatch(balance, z1s.arenaOptions.balancePatch) });
    const z1trucks = unitsOf(z1sim, 'trucks');
    check(z1trucks.length > 0 && z1trucks.every((v) => v.team === z1sim.player.team), 'Z1: escorted trucks on the player\'s team (leash kept)');
    const sx = z1sim.player.x, sz = z1sim.player.z;
    // [C99 re-check] the convoy may stop right on the leash (QA: 74.97 m, hold of the stopped truck not LEASH: it waits
    // behind the one ahead): the check is the farthest distance a truck ever gets from the player = within the leash + a
    // margin (without the leash it drives on, hundreds of metres away)
    const LEASH_MARGIN = 20;   // [C99 final] bigger vehicle models (C102) stop a little farther; without the leash: hundreds of m
    const leashM = balance.vehicles?.rules?.escortLeash ?? 75;
    let z1leash = 0, far = 0;
    stepFor(z1sim, 90, null, (s) => {
      place(s.player, sx, sz);
      for (let k = 1; k < s.mechs.length; k++) { const m = s.mechs[k]; if (m.alive && m.team !== s.player.team && !m.neutral) kill(s, m); }
      for (const v of s.vehicles.list) if (v.alive && v.team !== s.player.team && !v.neutral) wreck(s, v);
      if (z1trucks.some((v) => v.hold === HOLD.LEASH)) z1leash++;
      for (const v of z1trucks) far = Math.max(far, Math.hypot(v.x - sx, v.z - sz));
    });
    check(far <= leashM + LEASH_MARGIN, 'Z1: the convoy waits for the player left at the start (stays within the leash)',
      `farthest ${far.toFixed(1)} m (leash ${leashM}), ${z1leash} LEASH tick(s), lead at (${z1trucks[0].x.toFixed(0)}, ${z1trucks[0].z.toFixed(0)})`);
  }

  section('R2 played by a robotic player (search, clans withdraw)');
  {
    const { sim } = pass('r2', base, 2, ['hello', 'merc', 'dral', 'oren', 'defend', 'hut1', 'hut2', 'hut3', 'hut4', 'hut5', 'hut6', 'elders', 'nothing', 'burn', 'plea', 'think']);
    const i = objIndex(sim, 'search');
    check(searchedCount(sim, i) === 6, 'r2: all six houses searched');
    const clan = [...unitsOf(sim, 'watch'), ...unitsOf(sim, 'defenders'), ...unitsOf(sim, 'elders')];
    check(clan.every((m) => m.deathTick === -1), 'r2: clan mechs withdraw, never destroyed (retreat)');
  }

  section('R3 played by a robotic player (storm, convoy)');
  {
    const { sim } = pass('r3', base, 3, ['hello', 'merc', 'convoy', 'first', 'weapons', 'right', 'cache', 'rearguard', 'crates', 'done', 'quiet'], ['lost']);
    check(searchedCount(sim, objIndex(sim, 'cache')) === 2, 'r3: the meeting place searched (two zones)');
  }

  section('R4 played by a robotic player (charges, ammo, escape)');
  {
    const { sim } = pass('r4', base, 4, ['hello', 'merc', 'clans', 'first', 'armed', 'alarm', 'out', 'boom', 'done', 'doubt']);
    check(searchedCount(sim, objIndex(sim, 'charges')) === 4, 'r4: four charges placed');
  }

  section('R5 played by a robotic player (both branches of choice 2)');
  for (const [label, save, wanted, never] of [
    ['spare (guide)', spare.s4, ['hello', 'merc', 'hunters', 'oren', 'pursuit', 'trail', 'cover', 'engines', 'last', 'bombers', 'fit', 'hit', 'goodbye'], ['alone', 'artillery', 'roadblock']],
    ['burn (no guide)', burn.s4, ['hello', 'merc', 'hunters', 'alone', 'pursuit', 'artillery', 'roadblock', 'engines', 'bombers', 'fit', 'hit', 'goodbye'], ['oren', 'trail', 'cover', 'last']],
  ]) {
    info(`R5 ${label}`);
    const probe = simFor('r5', save, { seed: 5 });
    const p = probe.player;
    const def = p.def;
    const armL = def.parts.findIndex((x) => x.id === 'leftArm');
    const torso = def.parts.findIndex((x) => x.id === 'torso');
    check(armL >= 0 && p.partHp[armL] === 0 && p.arms.some((a) => a.mount.part === armL && !a.alive), 'r5: starts with the left arm (hammer) dead');
    // [C99 re-check] ~55 % armour: torso 0.6 of r5.json start.partHp
    check(torso >= 0 && Math.abs(p.partHp[torso] - def.parts[torso].hp * 0.6) < 1e-6 && p.hp < p.maxHp * 0.75 && p.hp > p.maxHp * 0.45,
      'r5: starts damaged (torso 60 %, about half the armour)', `${(p.hp / p.maxHp * 100).toFixed(0)} % HP`);
    check(!probe.onFoot?.active, 'r5: starts in the mech');
    // [C99 QA] the pedestrian steps out on the hatch side (exitMech toward): nearer the hatch than the mech it left
    let exitAt = null;
    const { sim } = pass('r5', save, 5, wanted, never, (s) => {
      if (!exitAt && s.onFoot?.active) {
        const w = unitsOf(s, 'wreck')[0];
        const h = s.campaign.plan.zones.find((z) => z.id === 'hatch');
        exitAt = { foot: Math.hypot(s.onFoot.x - h.x, s.onFoot.z - h.z), mech: Math.hypot(w.x - h.x, w.z - h.z) };
      }
    });
    check(!!exitAt && exitAt.foot < exitAt.mech - 3, 'r5: on foot on the hatch side of the mech', exitAt ? `${exitAt.foot.toFixed(1)} m vs mech ${exitAt.mech.toFixed(1)} m` : 'never on foot');
    check(sim.onFoot?.active === true, 'r5: ends on foot');
    const wr = unitsOf(sim, 'wreck')[0];
    check(!!wr && !wr.alive && !wr.offstage, 'r5: the empty mech is wrecked at boarding');
    const held = objState(sim, 'hold') === OBJ_STATE.DONE || objState(sim, 'holdAlone') === OBJ_STATE.DONE;   // [C99 final] burn: a short hold
    check(held, 'r5: the pier held while the boat warmed up');
    check(objState(sim, 'takeoff') === OBJ_STATE.DONE, 'r5: the boat lifted off');
  }

  section('R5 escape without invincibility (robot only flees; normal must get through)');
  {
    // [C99 final] coordinator: R5 is an escape - on normal fleeing alone reaches the boat, on hard it is not enough.
    // The robot: no teleports, no shooting. It moves at ESC_RUN m/s (about the damaged mech's sprint; on foot ESC_WALK)
    // along obstacle-free waypoints of each reach objective (computed with a grid path search against the red_mine
    // obstacles, mech radius 5 m), stands still during survive objectives. Enemy AI on, the difficulty's player damage,
    // nothing invulnerable. A stuck robot (ESC_STUCK_S s without progress) hops ESC_HOP m on to the next waypoint.
    const ESC_RUN = 8, ESC_WALK = 3, ESC_STUCK_S = 2, ESC_HOP = 6, ESC_NEAR = 3;
    const WAYS = {
      breakout: [[-84, -148], [-80, -144], [-60, -62]],
      ravine: [[60, -52], [64, -48], [72, 56], [75, 60]],
      south: [[-60, -52], [-64, -48], [-68, 32], [-120, 84], [-150, 120]],
      market: [[-116, 80], [-80, 76], [12, 152], [30, 175]],
      pier: null,   // from the ravine or the market: chosen below by where the robot is
      hatch: null,  // on foot: straight to the zone (the boat is a prop without collision)
    };
    const PIER_FROM_RAVINE = [[72, 92], [72, 136], [178, 178]];
    const PIER_FROM_MARKET = [[68, 176], [72, 172], [76, 168], [172, 172], [178, 178]];
    const flee = (save, seed, difficulty = null) => {
      const { session, balance: b } = sessionFor('r5', save);
      const options = difficulty ? { ...session.arenaOptions, campaign: { ...session.arenaOptions.campaign, difficulty } } : session.arenaOptions;
      const sim = campaignSim(options, { balance: b, seed, brains: true });
      const dt = 1 / sim.hz;
      let way = null, wayObj = -1, wi = 0, still = 0, minHp = 1, lastX = 0, lastZ = 0;
      const mk = { x: 0, z: 0, r: 0 };
      stepFor(sim, sim.campaign.plan.timeLimit + 5, null, (s) => {
        const foot = s.onFoot?.active;
        const me = foot ? s.onFoot : s.player;
        if (!foot) minHp = Math.min(minHp, s.player.hp / s.player.maxHp);
        const i = focusObjective(s);
        const o = i >= 0 ? s.campaign.plan.objectives[i] : null;
        if (!o || o.type !== OBJ.REACH || o.zone < 0 || !objectiveMarker(s, i, mk)) return;
        if (wayObj !== i) {
          wayObj = i; wi = 0; still = 0;
          way = WAYS[o.id] ?? (o.id === 'pier' ? (me.z > 100 ? PIER_FROM_MARKET : PIER_FROM_RAVINE) : null) ?? [[mk.x, mk.z]];
        }
        let [tx, tz] = way[Math.min(wi, way.length - 1)];
        if (Math.hypot(tx - me.x, tz - me.z) < ESC_NEAR && wi < way.length - 1) { wi++; [tx, tz] = way[wi]; }
        const dx = tx - me.x, dz = tz - me.z, d = Math.hypot(dx, dz);
        if (d < 0.3) return;
        const step = Math.min(d, (foot ? ESC_WALK : ESC_RUN) * dt);
        me.x += (dx / d) * step; me.z += (dz / d) * step;
        if (!foot) s.player.legYaw = Math.atan2(-dx, -dz);
        still = Math.hypot(me.x - lastX, me.z - lastZ) < step * 0.2 ? still + dt : 0;
        if (still > ESC_STUCK_S) { const h = Math.min(d, ESC_HOP); me.x += (dx / d) * h; me.z += (dz / d) * h; still = 0; }
        lastX = me.x; lastZ = me.z;
      });
      return { sim, minHp };
    };
    const hg = simFor('r5', burn.s4).campaign.plan.groups.find((g) => g.id === 'hunters');
    check(hg?.speedShare === 0.6 && hg?.damageOut === 0.5, 'R5 normal: hunters at 60 % speed and half damage (speedShare / damageOut)', `speed ${hg?.speedShare}, damage ${hg?.damageOut}`);
    for (const [label, save] of [['spare', spare.s4], ['burn', burn.s4]]) {
      for (const seed of [41, 42]) {
        const { sim, minHp } = flee(save, seed);
        const ok = sim.result === RESULT.WIN;
        check(ok, `R5 ${label} (seed ${seed}): only fleeing reaches the boat on normal`,
          `${ok ? 'won' : `lost (${sim.campaign.reason})`} after ${sim.campaign.time.toFixed(0)} s, lowest mech HP ${(minHp * 100).toFixed(0)} %`);
      }
      const hard = flee(save, 43, 'hard');
      info(`R5 ${label} on hard, only fleeing: ${hard.sim.result === RESULT.WIN ? 'won' : `lost (${hard.sim.campaign.reason})`} after ${hard.sim.campaign.time.toFixed(0)} s, lowest HP ${(hard.minHp * 100).toFixed(0)} % (meant to be tight)`);
    }
  }

  section('R3 played by the AI player (informative)');
  {
    const sim = simFor('r3', base, { seed: 9, brains: true, autoPlayer: true });
    stepFor(sim, sim.campaign.plan.timeLimit + 5);
    check(sim.result !== RESULT.NONE, 'r3 AI run decided before the time limit + 5 s');
    info(`R3 AI run: ${sim.result === RESULT.WIN ? 'won' : `lost (${sim.campaign.reason})`} after ${sim.campaign.time.toFixed(0)} s`);
  }

  section('Determinism');
  for (const [id, save] of [['r2', base], ['r4', base], ['r5', burn.s4]]) {
    const a = simFor(id, save, { seed: 7, brains: true, autoPlayer: true });
    const b = simFor(id, save, { seed: 7, brains: true, autoPlayer: true });
    let same = true;
    for (let i = 1; i <= DETERMINISM_TICKS && same; i++) {
      a.step(null); b.step(null);
      if (i % HASH_EVERY === 0) same = a.stateHash() === b.stateHash();
    }
    check(same, `${id} twice, same seed: same state hash over ${DETERMINISM_TICKS} ticks`);
  }

  log(failures ? `\n<span class="bad">${failures} check(s) failed</span>` : '\n<span class="ok">all checks passed</span>');
}

main().catch((err) => { console.error(err); log(`<span class="bad">ERROR</span> ${err?.stack || err}`); });
