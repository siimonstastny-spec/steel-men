// STEEL MEN: Crew - checks of block C100 (campaign: the Mercury chapter W1-W5): the side action of
// src/sim/campaignPlan.js + campaign.js (a group changes side during a mission) with the MechBrain target drop, missions
// W1-W5 (data/campaign/missions/w1-w5.json) and the cutscenes w1_intro / w5_outro against the campaign data, the arenas,
// the balance and the catalog, their i18n, the consequences of choice 3 (archive: free / hand_over) on W4 / W5, robotic
// passes (W5 in both branches), an AI run of W5 (informative), determinism. Open dev/campaign-mercury-test.html through
// the local server (port 8090). Nothing is saved.
import { ArenaSim, RESULT } from '../src/sim/ArenaSim.js';
import { createCommand } from '../src/sim/mech.js';
import { damageMech } from '../src/sim/damage.js';
import { resolveMatch } from '../src/sim/match.js';
import { planCampaign, ACT, PARLEY, flagConditionHolds } from '../src/sim/campaignPlan.js';
import { NOTICE, OBJ_STATE, focusObjective, objectiveMarker, campaignFlagsOf } from '../src/sim/campaign.js';
import { mayTarget } from '../src/sim/sides.js';
import { damageVehicle } from '../src/sim/vehicles.js';
import { createBrain } from '../src/ai/MechBrain.js';
import { ARENA_RULES } from '../src/config.js';
import { CAMPAIGN_MISSION } from '../src/config/campaign.js';
import { loadLoadoutData } from '../src/loadout/data.js';
import { mergeBalancePatch } from '../src/loadout/convert.js';
import { loadCampaign } from '../src/campaign/data.js';
import { getMission } from '../src/campaign/campaign.js';
import { cleanCampaignState } from '../src/campaign/save.js';
import { applyMissionResult, effectsFor, effectTotals } from '../src/campaign/progress.js';
import { cleanMissionScript } from '../src/campaign/mission.js';
import { buildMissionSession } from '../src/campaign/missionSession.js';
import { loadCutscene } from '../src/view/campaign/cutsceneData.js';
import cs from '../src/i18n/cs.js';
import en from '../src/i18n/en.js';

const MERCURY = ['w1', 'w2', 'w3', 'w4', 'w5'];
const CUTSCENES = ['w1_intro', 'w5_outro'];
const DETERMINISM_TICKS = 1500;
const HASH_EVERY = 250;
const SEED = 4343;   // the campaign seed of the test saves (effect rolls)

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
/** Destroyed for real (not offstage: a unit waiting for its spawn or one that withdrew is offstage) */
const destroyed = (m) => !m.alive && !m.offstage;

/** Synthetic duel-arena script (points free of the duel arena's obstacles, as in C95 / C98's tests): a turncoat ally */
const sideScript = (o = {}) => ({
  version: 1, id: 'ts', arena: 'duel', player: { x: 95, z: -80, yawDeg: 90 },
  zones: {},
  groups: [
    { id: 'turncoat', side: 'allies', mech: 'gunner', count: 1, points: [{ x: 80, z: 80, yawDeg: 180 }] },
    { id: 'foe', side: 'enemies', mech: 'gunner', count: 1, points: [{ x: -60, z: 95, yawDeg: 90 }] },
    ...(o.groups ?? []),
  ],
  objectives: [{ id: 'wait', type: 'survive', seconds: 60, text: 'campaign.goal.w1.report', start: true }],
  triggers: o.triggers ?? [{ on: { type: 'time', s: 2 }, do: [{ type: 'side', group: 'turncoat', side: 'enemies' }] }],
});
const synth = (script, effects = {}) => ({ arena: script.arena, playerMech: 'standard', campaign: { mission: script.id, script, effects } });

async function main() {
  const arenaIds = ['duel', 'vault', 'node', 'anchorage', 'veil'];
  const [balance, ...arenas] = await Promise.all([json('data/balance.json'), ...arenaIds.map((a) => json(`data/arenas/${a}.json`))]);
  data.balance = balance;
  arenaIds.forEach((a, i) => { data.arenas[a] = arenas[i]; });
  const modeRules = balance.modes.campaign;

  section('Side action in the plan');
  {
    const { plan, problems } = planCampaign(modeRules, synth(sideScript()).campaign);
    check(problems.length === 0, 'no problems', problems.join('; '));
    const act = plan.triggers[0]?.actions[0];
    check(act?.type === ACT.SIDE && act.team === 1 && act.neutral === false && act.follow === false, 'side enemies -> team 1, not neutral, no follow', JSON.stringify(act));
    const toAllies = planCampaign(modeRules, synth(sideScript({ triggers: [{ on: { type: 'time', s: 1 }, do: [{ type: 'side', group: 'foe', side: 'allies' }] }] })).campaign).plan;
    const a2 = toAllies.triggers[0].actions[0];
    check(a2.team === 0 && a2.follow === true, 'side allies -> team 0, follows by default', JSON.stringify(a2));
    const neutral = planCampaign(modeRules, synth(sideScript({ triggers: [{ on: { type: 'time', s: 1 }, do: [{ type: 'side', group: 'foe', side: 'neutral', band: 'locals' }] }] })).campaign).plan;
    const a3 = neutral.triggers[0].actions[0];
    check(a3.neutral && a3.team === 2 && neutral.bands.includes('locals'), 'side neutral with a new band -> a new neutral team', JSON.stringify(a3));
    const bad = planCampaign(modeRules, synth(sideScript({ triggers: [{ on: { type: 'time', s: 1 }, do: [{ type: 'side', group: 'foe', side: 'pirates' }, { type: 'side', group: 'nobody', side: 'allies' }] }] })).campaign);
    check(bad.problems.some((p) => p.includes('side needs side')) && bad.problems.some((p) => p.includes('unknown group "nobody"')), 'bad side and unknown group reported', bad.problems.join('; '));
    check(bad.plan.triggers[0].actions.length === 0, 'bad side actions left out');
  }

  section('Side action in the simulation');
  {
    const sim = campaignSim(synth(sideScript()), { brains: true });
    const turn = unitsOf(sim, 'turncoat')[0];
    const foe = unitsOf(sim, 'foe')[0];
    const brain = sim.brains[turn.index];
    check(turn.team === 0 && turn.followPlayer === true && foe.team === 1, 'start: turncoat is an ally that follows the player');
    const h0 = sim.stateHash();
    stepFor(sim, 1.5);
    if (brain) { brain.target = foe.index; }   // as if it had been fighting the foe
    stepFor(sim, 1);
    check(turn.team === 1 && turn.neutral === false && turn.followPlayer === false, 'after the action: turncoat on team 1, no follow');
    check(sim.campaign.team[0] === 1, 'campaign state keeps the group team (turncoat = group 0)');
    check(turn.team === foe.team && mayTarget(turn, sim.player), 'turncoat and foe on one team now, the player a target');
    stepFor(sim, 2);
    check(!brain || brain.target !== foe.index, 'MechBrain dropped the target that became a team mate', brain ? `target ${brain.target}` : 'no brain');
    check(sim.stateHash() !== h0, 'state hash changed');
    sim.reset();
    check(turn.team === 0 && turn.followPlayer === true && sim.campaign.team[0] === 0, 'a new round restores the script side');
  }
  {
    // a vehicle group and a group not spawned yet switch too
    const script = sideScript({
      groups: [
        { id: 'car', side: 'neutral', band: 'locals', kind: 'vehicle', vehicle: 'tankMissileLight', count: 1, points: [{ x: -90, z: -95, yawDeg: 0 }] },
        { id: 'late', side: 'enemies', mech: 'gunner', count: 1, spawn: 'trigger', points: [{ x: -60, z: 95, yawDeg: 90 }] },
      ],
      triggers: [{ on: { type: 'time', s: 1 }, do: [{ type: 'side', group: 'car', side: 'allies' }, { type: 'side', group: 'late', side: 'allies' }] }],
    });
    const sim = campaignSim(synth(script));
    const car = unitsOf(sim, 'car')[0];
    const late = unitsOf(sim, 'late')[0];
    check(car.neutral && car.team >= 2 && late.offstage && late.team === 1, 'start: neutral car, late enemy offstage');
    stepFor(sim, 1.5);
    check(car.team === 0 && !car.neutral, 'vehicle group switched to allies');
    check(late.team === 0 && late.offstage, 'a group not spawned yet switched too (still offstage)');
  }

  section('Missions W1-W5: scripts, cutscenes, sessions, i18n');
  const { catalog } = await loadLoadoutData();
  const campaignData = await loadCampaign({ catalog });
  const index = await json(CAMPAIGN_MISSION.index);
  const before = campaignData.missions.slice(0, campaignData.missions.findIndex((m) => m.id === 'w1')).map((m) => m.id);
  /** A save with the mercenary made and every mission before W1 done */
  const saveBeforeW1 = () => cleanCampaignState({ gender: 'm', portrait: 'merc_m1', seed: SEED, done: before });
  const scripts = {};
  for (const id of MERCURY) {
    check(index.missions.includes(id), `index lists ${id}`);
    const mission = getMission(campaignData, id);
    const raw = await json(CAMPAIGN_MISSION.file.replace('{id}', id));
    const r = cleanMissionScript(raw, { mission, data: campaignData, arena: data.arenas[mission.arena], balance, catalog });
    check(r.ok && r.problems.length === 0, `${id}: script ok (points, groups, briefing, speakers)`, r.problems.join('; '));
    if (r.warnings.length) info(`${id} warnings: ${r.warnings.join('; ')}`);
    scripts[id] = { mission, script: r.script };
    const session = buildMissionSession(catalog, { mission, script: r.script, save: saveBeforeW1() });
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
    const hard = plan.groups.find((g) => g.id === 'hardSquad');
    check(!!hard && hard.count === 0, `${id}: the hard-only group is off on normal`);
    const hardPlan = planCampaign(modeRules, { ...session.arenaOptions.campaign, difficulty: 'hard' }).plan;
    check(hardPlan.groups.find((g) => g.id === 'hardSquad')?.count === 1, `${id}: the hard-only group has 1 unit on hard`);
  }
  for (const id of CUTSCENES) {
    const { cutscene, problems } = await loadCutscene(id);
    check(!!cutscene && problems.length === 0, `cutscene ${id} loads clean`, problems.join('; '));
    if (!cutscene) continue;
    const subs = cutscene.subtitles.map((s) => s.key);
    const miss = subs.filter((k) => !(k in cs) || !(k in en));
    check(miss.length === 0, `cutscene ${id}: subtitles in cs and en`, miss.join(', '));
    const speakers = cutscene.subtitles.map((s) => s.speaker).filter((s) => s !== 'merc' && !Object.hasOwn(campaignData.characters, s));
    check(speakers.length === 0, `cutscene ${id}: speakers are characters`, speakers.join(', '));
  }
  check(scripts.w1?.script.cutscenes?.intro === 'w1_intro' && scripts.w5?.script.cutscenes?.outro === 'w5_outro', 'W1 plays w1_intro, W5 plays w5_outro');
  {
    // [C100] the vault cutscene stays below the bunker ceiling
    const { cutscene } = await loadCutscene('w1_intro');
    const top = cutscene ? Math.max(...cutscene.keys.map((k) => k.pos[1])) : Infinity;
    check(top < data.arenas.vault.ceiling - 2, 'w1_intro stays under the vault ceiling', `${top} m`);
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
  /** Saves after W1, W2, W3 with choice 3 = option (and W4 done for W5) */
  const done = (save, id, choice) => {
    const r = applyMissionResult(save, id, choice ? { success: true, choice } : { success: true }, campaignData);
    return r.ok ? r.save : null;
  };
  const afterW2 = done(done(saveBeforeW1(), 'w1'), 'w2');
  /** [C98 parley] the save with Z4's parley outcome (profile.campaign.flags.kowaczZ4) */
  const withFlagsZ4 = (save, value) => cleanCampaignState({ ...save, flags: { ...(save?.flags ?? {}), kowaczZ4: value } });
  const branch = (choice) => {
    const s3 = done(afterW2, 'w3', choice);
    const s4 = s3 ? done(s3, 'w4') : null;
    return { s3, s4, w4: effectTotals(effectsFor(s3, 'w4')), w5: effectTotals(effectsFor(s4, 'w5')) };
  };

  section('Choice 3 (archive) changes W4 / W5 (data/campaign.json effects)');
  const free = branch('free');
  const hand = branch('hand_over');
  {
    check(!!afterW2 && !!free.s4 && !!hand.s4, 'w1 + w2 + w3 + w4 results accepted for both options');
    info(`free: w4 ${JSON.stringify(free.w4)}, w5 ${JSON.stringify(free.w5)}; hand_over: w4 ${JSON.stringify(hand.w4)}, w5 ${JSON.stringify(hand.w5)}`);
    check(free.w5.intel >= 1 && !(free.w5.longRoute > 0), 'free: intel in W5, no long route');
    check(hand.w4.patrols <= -1 && hand.w5.longRoute >= 1 && hand.w5.enemies >= 1, 'hand_over: fewer patrols in W4, long route + more enemies in W5');
    const count = (sim, gid) => unitsOf(sim, gid).length;
    const w4free = simFor('w4', free.s3), w4hand = simFor('w4', hand.s3);
    check(count(w4hand, 'scouts') < count(w4free, 'scouts'), 'W4: hand_over = fewer raider scouts', `${count(w4free, 'scouts')} / ${count(w4hand, 'scouts')}`);
    const w5free = simFor('w5', free.s4), w5hand = simFor('w5', hand.s4);
    const enabled = (sim, oid) => sim.campaign.plan.objectives[objIndex(sim, oid)].enabled;
    check(enabled(w5free, 'escapeNear') && !enabled(w5free, 'escapeFar'), 'W5 free (intel): the short way west');
    check(!enabled(w5hand, 'escapeNear') && enabled(w5hand, 'escapeFar'), 'W5 hand_over (longRoute): the long way north-east');
    check(count(w5free, 'ambush') === 0 && count(w5hand, 'ambush') === 2, 'W5: the ambush only on the long way');
    check(count(w5hand, 'backup') > count(w5free, 'backup') && count(w5hand, 'pickets') < count(w5free, 'pickets'),
      'W5 hand_over: more backup (enemies), fewer pickets (patrols)', `backup ${count(w5free, 'backup')} / ${count(w5hand, 'backup')}, pickets ${count(w5free, 'pickets')} / ${count(w5hand, 'pickets')}`);
  }

  /**
   * Robot: stands at the focused objective's zone (reach; once the objective is active `dwell` s, so delayed radio lines
   * of the script still come) / keeps where it is, every enemy (not protected) removed
   */
  const marker = { x: 0, z: 0, r: 0 };
  const robot = (keep = null, dwell = 0) => (s) => {
    const p = s.player;
    const i = focusObjective(s);
    const o = i >= 0 ? s.campaign.plan.objectives[i] : null;
    if (o && o.zone >= 0 && s.campaign.objTime[i] >= dwell && objectiveMarker(s, i, marker)) { p.x = p.prevX = marker.x; p.z = p.prevZ = marker.z; }
    for (let k = 1; k < s.mechs.length; k++) {
      const m = s.mechs[k];
      if (m.alive && m.team !== p.team && !m.neutral && !m.invulnerable && (!keep || !keep(m))) kill(s, m);
    }
    if (s.vehicles) for (const v of s.vehicles.list) if (v.alive && v.team !== p.team && !v.neutral && !v.invulnerable) wreck(s, v);
  };
  const said = (notes) => new Set(notes.filter((x) => x.kind === NOTICE.RADIO).map((x) => x.key));
  const won = (sim, id) => check(sim.result === RESULT.WIN, `${id} won`, sim.result === RESULT.WIN ? `${sim.campaign.time.toFixed(0)} s` : `reason "${sim.campaign.reason}"`);

  section('W1 played by a robotic player');
  {
    const sim = simFor('w1', saveBeforeW1(), { seed: 1 });
    const notes = [];
    check(unitsOf(sim, 'inspection').every((m) => m.offstage), 'w1: the inspection waits offstage');
    check(unitsOf(sim, 'gate').every((m) => m.offstage), 'w1: the gate squad waits offstage (QA C100: margin at the start)');
    stepFor(sim, 15, notes, null);
    check(unitsOf(sim, 'gate').every((m) => m.offstage), 'w1: the gate squad still offstage while the intro radio plays (15 s)');
    stepFor(sim, sim.campaign.plan.timeLimit + 5, notes, robot());
    won(sim, 'w1');
    const keys = said(notes);
    for (const k of ['hello', 'merc', 'protector', 'hall', 'inspection', 'clear', 'scanner', 'done', 'mercDone']) check(keys.has(`campaign.radio.w1.${k}`), `w1 radio ${k} said`);
  }

  section('W2 played by a robotic player');
  {
    const sim = simFor('w2', done(saveBeforeW1(), 'w1'), { seed: 2 });
    const notes = [];
    stepFor(sim, sim.campaign.plan.timeLimit + 5, notes, robot());
    won(sim, 'w2');
    const keys = said(notes);
    for (const k of ['hello', 'tesa', 'merc', 'jets', 'waveA', 'hint', 'cut', 'wonder', 'bomber', 'tanks', 'clear', 'done', 'thanks']) check(keys.has(`campaign.radio.w2.${k}`), `w2 radio ${k} said`);
    check(sim.campaign.time >= 180, 'w2 lasts the hold (about 3 min) at least', `${sim.campaign.time.toFixed(0)} s`);
  }

  section('W3 played by a robotic player (the archive burns, Tesa found)');
  {
    const sim = simFor('w3', afterW2, { seed: 3 });
    const notes = [];
    const tesa = unitsOf(sim, 'tesa')[0];
    check(!!tesa && tesa.neutral && tesa.invulnerable, 'w3: Tesa\'s truck is neutral and protected');
    stepFor(sim, sim.campaign.plan.timeLimit + 5, notes, robot());
    won(sim, 'w3');
    check(tesa.alive, 'w3: Tesa untouched');
    const keys = said(notes);
    for (const k of ['hello', 'reach', 'evac', 'tesa', 'fire', 'orders', 'waveB', 'copy', 'find', 'here', 'plea', 'report']) check(keys.has(`campaign.radio.w3.${k}`), `w3 radio ${k} said`);
    check(!!getMission(campaignData, 'w3').choice, 'w3 ends with a choice (archive)');
  }

  section('W4: Kowacz\'s mech by the Z4 flag (kowaczZ4, ifFlag) and his parley (kowaczW4)');
  {
    // [C100] ifFlag negation "!x": the flag is not x, a missing flag included
    check(flagConditionHolds({ kowaczZ4: '!refused' }, {}) && flagConditionHolds({ kowaczZ4: '!refused' }, { kowaczZ4: 'spared' })
      && !flagConditionHolds({ kowaczZ4: '!refused' }, { kowaczZ4: 'refused' }), 'ifFlag "!refused": missing / spared hold, refused does not');
    check(!flagConditionHolds({ kowaczZ4: 'refused' }, {}), 'ifFlag "refused": a missing flag matches nothing (C98 as before)');
    const withFlags = (save, flags) => cleanCampaignState({ ...save, flags });
    const kowGroups = (save) => {
      const sim = simFor('w4', save);
      return { plain: unitsOf(sim, 'kowacz').length, plus: unitsOf(sim, 'kowaczPlus').length, sim };
    };
    const none = kowGroups(free.s3), spared = kowGroups(withFlags(free.s3, { kowaczZ4: 'spared' })), refused = kowGroups(withFlags(free.s3, { kowaczZ4: 'refused' }));
    check(none.plain === 1 && none.plus === 0, 'W4 without a Z4 flag: the usual Kowacz mech');
    check(spared.plain === 1 && spared.plus === 0, 'W4 after Z4 spared: the usual Kowacz mech');
    check(refused.plain === 0 && refused.plus === 1, 'W4 after Z4 refused: the stronger Kowacz mech (kowaczPlus)');
    const g = groupOf(none.sim, 'kowacz'), gp = groupOf(refused.sim, 'kowaczPlus');
    check(g.parley?.choice === 'kowaczW4' && gp.parley?.choice === 'kowaczW4', 'both Kowacz groups parley with choice kowaczW4');
    check(gp.damageScale < g.damageScale, 'kowaczPlus takes less of a hit (bigger shield)', `${gp.damageScale.toFixed(2)} < ${g.damageScale.toFixed(2)}`);
    const plan = (sim) => sim.campaign.plan;   // a trigger switched off by ifFlag is left out of plan.triggers (its line stays in plan.radio)
    const pleaAgain = (sim) => plan(sim).triggers.some((t) => t.actions.some((a) => a.type === ACT.RADIO && plan(sim).radio[a.index].key === 'campaign.radio.w4.pleaAgain'));
    check(pleaAgain(spared.sim) && !pleaAgain(none.sim), 'W4: the "again" plea only after Z4 spared');
  }

  section('W4 played by a robotic player (parley: spared = withdraws, refused = ejects; Kowacz lives)');
  for (const [label, save, refuse] of [['spared', free.s3, false], ['refused', withFlagsZ4(hand.s3, 'refused'), true]]) {
    const sim = simFor('w4', save, { seed: 4 });
    const notes = [];
    const gid = refuse ? 'kowaczPlus' : 'kowacz';
    const kow = unitsOf(sim, gid)[0];
    let withdrew = -1, killedByPlayer = false, shotInDecide = false;
    const base = robot((m) => m === kow);
    stepFor(sim, sim.campaign.plan.timeLimit + 5, notes, (s) => {
      base(s);
      const st = s.campaign.parleyState[kow.index];
      if (kow.alive && !kow.offstage && (st === PARLEY.NONE || st === PARLEY.REFUSED)) kill(s, kow);   // never as the player
      if (refuse && st === PARLEY.DECIDE && !shotInDecide && kow.alive) {   // the player fires once in the decision window
        const core = kow.def.corePart;   // a realistic hit (QA C100: 1 HP was swallowed by kowaczPlus's shields before C98's fix)
        damageMech(s, kow, core, 40, s.playerIndex, kow.x, kow.z, kow.x, kow.def.parts[core].cy, kow.z);
        shotInDecide = true;
      }
      if (kow.withdrawing && withdrew < 0) withdrew = s.campaign.time;
      if (kow.stats.deaths > 0 && kow.lastHitBy === s.playerIndex && st !== PARLEY.EJECTED) killedByPlayer = true;
    });
    won(sim, `w4 (${label})`);
    const st = sim.campaign.parleyState[kow.index];
    const flags = campaignFlagsOf(sim);
    if (refuse) {
      check(st === PARLEY.EJECTED, 'w4 (refused): Kowacz ejected (mech destroyed, pilot lives)');
      check(flags.kowaczW4 === 'refused', 'w4 (refused): flag kowaczW4 = refused', JSON.stringify(flags));
    } else {
      check(st === PARLEY.SPARED && withdrew > 0 && kow.deathTick === -1, 'w4 (spared): Kowacz withdrew, never destroyed', `at ${withdrew.toFixed(0)} s`);
      check(flags.kowaczW4 === 'spared', 'w4 (spared): flag kowaczW4 = spared', JSON.stringify(flags));
    }
    check(!killedByPlayer, `w4 (${label}): Kowacz never killed outside the ejection`);
    const keys = said(notes);
    const want = ['hello', 'scouts', 'waveA', 'kowaczHello', 'artillery', 'waveB', 'clear', 'duel', 'plea', 'done', 'mercDone'];
    if (refuse) want.push('newMech', 'refused', 'ejected', 'mercEjected'); else want.push('retreat', 'letGo');
    for (const k of want) check(keys.has(`campaign.radio.w4.${k}`), `w4 (${label}) radio ${k} said`);
  }

  section('W5 played by a robotic player (false flag: the sides switch)');
  for (const [label, save, exitId] of [['free / intel', free.s4, 'escapeNear'], ['hand_over / longRoute', hand.s4, 'escapeFar']]) {
    const sim = simFor('w5', save, { seed: 5 });
    const notes = [];
    const strike = unitsOf(sim, 'strike');
    const militia = unitsOf(sim, 'militia');
    const civ = unitsOf(sim, 'civilians');
    check(strike.every((m) => m.team === 0) && militia.every((m) => m.neutral && m.team >= 2), `w5 (${label}): start - strike team allied, militia neutral`);
    check(civ.length === 2 && civ.every((v) => v.neutral && v.invulnerable), `w5 (${label}): two civilian trucks, neutral and protected`);
    let switchedAt = -1, strikeEnemyBeforeScan = false;
    const scan = objIndex(sim, 'scan');
    const each = robot(null, 12);   // 12 s at each reach objective: Kolar's, Mion's and Tesa's delayed lines come
    stepFor(sim, sim.campaign.plan.timeLimit + 5, notes, (s) => {
      each(s);
      if (switchedAt < 0 && strike.some((m) => m.team === 1)) switchedAt = s.campaign.time;
      if (s.campaign.obj[scan] !== OBJ_STATE.DONE && strike.some((m) => m.team !== 0)) strikeEnemyBeforeScan = true;
    });
    won(sim, `w5 (${label})`);
    check(switchedAt > 0 && !strikeEnemyBeforeScan, `w5 (${label}): the strike team turned enemy at the end of the scan`, `at ${switchedAt.toFixed(0)} s`);
    check(militia.every((m) => m.team === 0 && !m.neutral), `w5 (${label}): the militia is allied after the switch`);
    check(strike.every((m) => !m.alive), `w5 (${label}): the strike team was fought down`);
    check(civ.every((v) => v.alive), `w5 (${label}): civilians untouched`);
    check(sim.campaign.obj[objIndex(sim, exitId)] === OBJ_STATE.DONE, `w5 (${label}): escaped by ${exitId}`);
    const keys = said(notes);
    const want = ['hello', 'colours', 'checkpoint', 'fallBack', 'station', 'civilians', 'burn', 'data', 'turn', 'traitor', 'mion'];
    if (exitId === 'escapeNear') want.push('tesa', 'west', 'tesaMap'); else want.push('northEast', 'longWay');
    for (const k of want) check(keys.has(`campaign.radio.w5.${k}`), `w5 (${label}) radio ${k} said`);
    if (exitId === 'escapeFar') check(!keys.has('campaign.radio.w5.tesa'), 'w5 (long route): no Tesa line without intel');
    const order = notes.filter((n) => n.kind === NOTICE.RADIO).map((n) => n.key);
    check(order.indexOf('campaign.radio.w5.data') < order.indexOf('campaign.radio.w5.turn'), `w5 (${label}): the mercenary reads the data before turning`);
  }

  section('W5 played by the AI player (informative)');
  {
    const sim = simFor('w5', free.s4, { seed: 9, brains: true, autoPlayer: true });
    stepFor(sim, sim.campaign.plan.timeLimit + 5);
    check(sim.result !== RESULT.NONE, 'w5 AI run decided before the time limit + 5 s');
    check(unitsOf(sim, 'civilians').every((v) => v.alive), 'w5 AI run: civilians untouched');
    info(`W5 AI run: ${sim.result === RESULT.WIN ? 'won' : `lost (${sim.campaign.reason})`} after ${sim.campaign.time.toFixed(0)} s`);
  }

  section('Determinism');
  for (const [id, save] of [['w4', free.s3], ['w5', hand.s4]]) {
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
