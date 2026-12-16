// STEEL MEN: Crew - checks of block C98 (campaign: the rest of the Earth chapter): the group retreat of
// src/sim/campaignPlan.js + campaign.js (withdrawal below an HP threshold, trigger retreated) with the MechBrain withdrawal,
// missions Z3 / Z4 / Z5 (data/campaign/missions/z3-z5.json) against the campaign data, the arenas, the balance and the
// catalog, their i18n, the consequences of choice 1 (warehouse: release / obey) on the counts of Z4 / Z5, robotic passes,
// an AI run of Z4 (Kowacz is never destroyed), determinism. Open dev/campaign-earth-test.html through the local server
// (port 8090). Nothing is saved.
import { ArenaSim, RESULT } from '../src/sim/ArenaSim.js';
import { createCommand } from '../src/sim/mech.js';
import { damageMech } from '../src/sim/damage.js';
import { resolveMatch } from '../src/sim/match.js';
import { planCampaign, TRIG, PARLEY, PARLEY_FLAG, conditionHolds, flagConditionHolds } from '../src/sim/campaignPlan.js';   // [C98 parley] PARLEY*; [C98 QA V5] conditions
import { OBJ_STATE, NOTICE, focusObjective, objectiveMarker, unitOut, parleyHoldsFire, parleyStatus, campaignFlagsOf } from '../src/sim/campaign.js';
import { damageVehicle } from '../src/sim/vehicles.js';
import { createBrain } from '../src/ai/MechBrain.js';
import { EV } from '../src/sim/events.js';
import { yawOf } from '../src/sim/math.js';
import { ARENA_RULES } from '../src/config.js';
import { CAMPAIGN_MISSION, CAMPAIGN_SAVE } from '../src/config/campaign.js';   // [C98 parley] CAMPAIGN_SAVE
import { loadLoadoutData } from '../src/loadout/data.js';
import { mergeBalancePatch } from '../src/loadout/convert.js';
import { loadCampaign } from '../src/campaign/data.js';
import { getMission } from '../src/campaign/campaign.js';
import { cleanCampaignState, emptyCampaign } from '../src/campaign/save.js';
import { applyMissionResult, effectsFor, effectTotals, resetCampaign as resetSave } from '../src/campaign/progress.js';
import { cleanMissionScript } from '../src/campaign/mission.js';
import { buildMissionSession } from '../src/campaign/missionSession.js';
import { Radio } from '../src/view/campaign/Radio.js';   // [C98 QA3] the backlog after the decision
import { CAMPAIGN_RADIO } from '../src/config/campaignUi.js';
import cs from '../src/i18n/cs.js';
import en from '../src/i18n/en.js';

const EARTH = ['z3', 'z4', 'z5'];
const DETERMINISM_TICKS = 1500;
const HASH_EVERY = 250;
const SEED = 4242;   // the campaign seed of the test saves (effect rolls)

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
/** Every part of m far past its HP (a group with retreat keeps its core at the threshold); shooter -1 = nobody, 0 = the player */
function kill(sim, m, shooter = -1) {
  for (let n = 0; n < 4 && m.alive; n++) {
    m.shield = 0;
    for (let pi = 0; pi < m.def.parts.length && m.alive; pi++) {
      if (m.partHp[pi] > 0) damageMech(sim, m, pi, m.partHp[pi] + 1000, shooter, m.x, m.z, m.x, m.def.parts[pi].cy, m.z);
    }
  }
  return !m.alive;
}
/** [C98 parley] One hit of the player (mech 0) on m's core; true = it took damage */
function playerHit(sim, m) {
  const core = m.def.corePart;
  m.shield = 0;
  const before = m.partHp[core];
  damageMech(sim, m, core, 50, sim.playerIndex, sim.player.x, sim.player.z, m.x, m.def.parts[core].cy, m.z);   // true only when a part breaks
  return m.partHp[core] < before;
}
const wreck = (sim, v) => damageVehicle(sim, v, 0, 1e9, -1, 0, v.x, v.y + 1, v.z);
const groupOf = (sim, gid) => sim.campaign.plan.groups.find((x) => x.id === gid);
const unitsOf = (sim, gid) => {
  const g = groupOf(sim, gid);
  if (!g) return [];
  return g.vehicle ? sim.vehicles.list.slice(g.first, g.first + g.count) : sim.mechs.slice(g.first, g.first + g.count);
};
const objState = (sim, id) => sim.campaign.obj[sim.campaign.plan.objectives.findIndex((o) => o.id === id)];
/** Destroyed for real (not offstage: a unit waiting for its spawn or one that withdrew is offstage) */
const destroyed = (m) => !m.alive && !m.offstage;

/** Synthetic duel-arena script: a rival with a retreat (points free of the duel arena's obstacles, as in C95's test) */
const retreatScript = (o = {}) => ({
  version: 1, id: 'tr', arena: 'duel', player: { x: 95, z: -80, yawDeg: 90 },
  zones: {},
  groups: [
    { id: 'rival', side: 'enemies', mech: 'gunner', count: 1, character: 'kowacz',
      retreat: o.retreat ?? { hp: 0.4, x: -60, z: 95, seconds: 3 }, points: [{ x: 80, z: 80, yawDeg: 180 }] },
    ...(o.groups ?? []),
  ],
  objectives: o.objectives ?? [{ id: 'duel', type: 'boss', groups: ['rival'], text: 'campaign.goal.z4.duel', start: true, next: ['wait'] },
    { id: 'wait', type: 'survive', seconds: 5, text: 'campaign.goal.z4.report' }],
  triggers: [{ on: { type: 'retreated', group: 'rival' }, do: [{ type: 'radio', speaker: 'kowacz', key: 'campaign.radio.z4.retreat' }] },
    ...(o.triggers ?? [])],
});
const synth = (script, effects = {}, campaignFlags = {}) => ({ arena: script.arena, playerMech: 'standard',
  campaign: { mission: script.id, script, effects, campaignFlags } });   // [C98 parley] campaignFlags
/** [C98 parley] The retreat script with a parley on the rival + a radio line per outcome */
const parleyScript = (o = {}) => retreatScript({
  retreat: { hp: 0.4, x: -60, z: 95, seconds: 2 },
  objectives: [{ id: 'duel', type: 'boss', groups: ['rival'], text: 'campaign.goal.z4.duel', start: true, next: ['wait'] },
    { id: 'wait', type: 'survive', seconds: 40, text: 'campaign.goal.z4.report' }],
  ...o,
  triggers: ['start', 'decide', 'spared', 'refused', 'ejected'].map((outcome) => ({ on: { type: 'parley', group: 'rival', outcome },
    do: [{ type: 'radio', speaker: 'kowacz', key: `campaign.radio.z4.${{ start: 'plead', decide: 'plead2', spared: 'spared', refused: 'refused', ejected: 'eject' }[outcome]}` }] })),
});
/** retreatScript's rival + parley (the group object is patched after retreatScript builds it) */
const withParley = (script, parley = { at: 0.4, ejectAt: 0.2, choice: 'testflag' }) => {
  script.groups[0] = { ...script.groups[0], parley };
  return script;
};

/** A save with the mercenary made and the missions before Z3 done (choice 1 not taken yet) */
const saveBeforeZ3 = () => cleanCampaignState({ gender: 'f', portrait: 'merc_f2', seed: SEED, done: ['p1', 'p2', 'z1', 'z2'] });

async function main() {
  const arenaIds = ['duel', 'district7', 'district7_tdm', 'red_mine'];
  const [balance, ...arenas] = await Promise.all([json('data/balance.json'), ...arenaIds.map((a) => json(`data/arenas/${a}.json`))]);
  data.balance = balance;
  arenaIds.forEach((a, i) => { data.arenas[a] = arenas[i]; });
  const modeRules = balance.modes.campaign;

  section('Retreat in the plan');
  {
    const { plan, problems } = planCampaign(modeRules, synth(retreatScript()).campaign);
    const g = plan?.groups.find((x) => x.id === 'rival');
    check(!!g?.retreat && g.retreat.hp === 0.4 && g.retreat.x === -60 && g.retreat.z === 95 && g.retreat.seconds === 3, 'retreat cleaned (hp, point, seconds)', JSON.stringify(g?.retreat));
    check(problems.length === 0, 'no problems', problems.join('; '));
    check(plan.triggers.some((t) => t.on === TRIG.RETREATED && t.b === -1), 'trigger retreated (any unit)');
    const def = planCampaign(modeRules, synth(retreatScript({ retreat: { hp: 0.3 } })).campaign).plan.groups[0].retreat;
    check(def && def.x === 80 && def.z === 80 && def.seconds === modeRules.retreatSeconds, 'default point = first point, default seconds = balance retreatSeconds', JSON.stringify(def));
    const bad = planCampaign(modeRules, synth(retreatScript({ retreat: { hp: 1.5 } })).campaign);
    check(bad.plan.groups[0].retreat === null && bad.problems.some((p) => p.includes('retreat')), 'hp outside 0..1 reported');
    const veh = retreatScript({ groups: [{ id: 'car', side: 'enemies', kind: 'vehicle', vehicle: 'tankMissileLight', count: 1, retreat: { hp: 0.5 },
      points: [{ x: -90, z: -95, yawDeg: 0 }] }], triggers: [{ on: { type: 'retreated', group: 'car' }, do: [] }] });
    const vp = planCampaign(modeRules, synth(veh).campaign);
    check(vp.problems.some((p) => p.includes('car: retreat is for mech groups')), 'retreat on a vehicle group reported');
    check(vp.problems.some((p) => p.includes('has no retreat')), 'trigger retreated on a group without retreat reported');
  }

  section('Retreat in the simulation');
  {
    const sim = campaignSim(synth(retreatScript()));
    const notes = [];
    const rival = unitsOf(sim, 'rival')[0];
    check(rival.minCoreShare === 0.4, 'the rival\'s core keeps the threshold (minCoreShare)');
    kill(sim, rival);
    const core = rival.def.corePart;
    check(rival.alive && rival.partHp[core] > 0, 'killing every part leaves the rival alive', `core ${rival.partHp[core].toFixed(1)} / ${rival.def.parts[core].hp}`);
    stepFor(sim, 0.1, notes);
    check(rival.withdrawing && rival.invulnerable, 'below the threshold: withdrawing, invulnerable');
    check(notes.some((n) => n.kind === NOTICE.RADIO && n.key === 'campaign.radio.z4.retreat'), 'trigger retreated fired');
    check(objState(sim, 'duel') === OBJ_STATE.DONE && unitOut(rival), 'the boss objective counts the withdrawing rival as out');
    const hp = rival.partHp[core];
    damageMech(sim, rival, core, 1e6, 0, sim.player.x, sim.player.z, rival.x, 3, rival.z);
    check(rival.partHp[core] === hp, 'a withdrawing unit takes no damage');
    // [C98 follow-up] the player looks away: the rival leaves right after retreat.seconds
    const p = sim.player;
    p.legYaw = p.prevLegYaw = yawOf(rival.x - p.x, rival.z - p.z) + Math.PI; p.twist = p.prevTwist = 0;
    stepFor(sim, 3.2, notes);
    check(rival.offstage && !rival.alive && rival.deathTick === -1 && !rival.withdrawing, 'after retreat.seconds: offstage, never destroyed', `offstage ${rival.offstage} alive ${rival.alive} deathTick ${rival.deathTick}`);
    check(rival.stats.deaths === 0 && rival.killer === -1, 'no death counted');
    stepFor(sim, 3, notes);
    check(sim.result === RESULT.WIN, 'mission won after the wait objective');
    sim.reset();
    check(!rival.offstage && rival.alive && !rival.withdrawing && !rival.invulnerable && sim.campaign.withdraw.every((w) => w < 0), 'reset: the rival back, no withdrawal');
  }
  {
    // [C98 follow-up] in the player's sight it stays (never vanishes in front of it); at maxSeconds it leaves behind smoke
    const script = retreatScript({ retreat: { hp: 0.4, x: -60, z: 95, seconds: 2, maxSeconds: 5 },
      objectives: [{ id: 'wait', type: 'survive', seconds: 30, text: 'campaign.goal.z4.report', start: true }] });
    const sim = campaignSim(synth(script));
    const rival = unitsOf(sim, 'rival')[0];
    const p = sim.player;
    p.x = p.prevX = rival.x; p.z = p.prevZ = rival.z + 14;   // 14 m south of it, looking at it (yaw 0 = -Z)
    p.legYaw = p.prevLegYaw = yawOf(rival.x - p.x, rival.z - p.z); p.twist = p.prevTwist = 0;
    kill(sim, rival);
    let blasts = 0;
    const count = (s) => { for (let e = 0; e < s.events.count; e++) if (s.events.list[e].type === EV.MISSILE_HIT && s.events.list[e].d === -1) blasts++; };
    stepFor(sim, 4, null, count);
    check(rival.withdrawing && !rival.offstage, 'seen by the player: still there after retreat.seconds');
    stepFor(sim, 1.5, null, count);
    count(sim);
    check(rival.offstage && !rival.alive && rival.deathTick === -1, 'seen: leaves at maxSeconds');
    check(blasts >= 1, 'seen: a smoke burst (scripted blast event) where it left', `${blasts} event(s)`);
    const plan = planCampaign(modeRules, synth(retreatScript({ retreat: { hp: 0.4, seconds: 9, maxSeconds: 3 } })).campaign).plan;
    check(plan.groups[0].retreat.maxSeconds === 9, 'maxSeconds never below seconds');
    check(planCampaign(modeRules, synth(retreatScript({ retreat: { hp: 0.4 } })).campaign).plan.groups[0].retreat.maxSeconds === modeRules.retreatMaxSeconds,
      'default maxSeconds = balance retreatMaxSeconds');
  }
  {
    // the brain: a withdrawing rival sprints towards its point and never fires
    const script = retreatScript({ retreat: { hp: 0.4, x: -60, z: 95, seconds: 6 }, objectives: [{ id: 'wait', type: 'survive', seconds: 30, text: 'campaign.goal.z4.report', start: true }] });
    const sim = campaignSim(synth(script), { brains: true });
    const rival = unitsOf(sim, 'rival')[0];
    stepFor(sim, 1);
    for (let pi = 0; pi < rival.def.parts.length; pi++) if (rival.def.parts[pi].role !== 'leg') rival.partHp[pi] = Math.min(rival.partHp[pi], rival.def.parts[pi].hp * 0.39);
    rival.hp = rival.partHp.reduce((a, b) => a + b, 0);
    stepFor(sim, 0.1);
    check(rival.withdrawing, 'threshold by the core share starts the withdrawal');
    const d0 = Math.hypot(rival.x + 60, rival.z - 95);
    let fired = false;
    stepFor(sim, 4, null, (s) => { for (const a of rival.arms) if (s.commands[rival.index]?.[a.mount.trigger]) fired = true; });
    const d1 = Math.hypot(rival.x + 60, rival.z - 95);
    check(d1 < d0 - 5, 'the brain walks the withdrawing rival to its point', `${d0.toFixed(0)} m -> ${d1.toFixed(0)} m`);
    check(!fired, 'a withdrawing rival never pulls a trigger');
  }
  {
    // [C98 QA2] legs shot off too (mobility 0, QA: Kowacz stood still): the retreatMinMobility floor still walks him away
    const script = retreatScript({ retreat: { hp: 0.4, x: -60, z: 95, seconds: 6 }, objectives: [{ id: 'wait', type: 'survive', seconds: 30, text: 'campaign.goal.z4.report', start: true }] });
    const sim = campaignSim(synth(script), { brains: true });
    const rival = unitsOf(sim, 'rival')[0];
    stepFor(sim, 1);
    for (let pi = 0; pi < rival.def.parts.length; pi++) {
      const p = rival.def.parts[pi];
      rival.partHp[pi] = p.role === 'leg' ? 0 : Math.min(rival.partHp[pi], p.hp * 0.39);
    }
    rival.hp = rival.partHp.reduce((a, b) => a + b, 0);
    rival.mobility = 0; rival.turnShare = 0;   // what damage.js updateMobility leaves after the last leg hit
    stepFor(sim, 0.1);
    check(rival.withdrawing && rival.alive, 'legless rival: withdrawing, still alive');
    const d0 = Math.hypot(rival.x + 60, rival.z - 95);
    stepFor(sim, 4);
    const d1 = Math.hypot(rival.x + 60, rival.z - 95);
    check(d1 < d0 - 3, 'legless rival still moves away towards its point (mobility floor)', `${d0.toFixed(0)} m -> ${d1.toFixed(0)} m, mobility ${rival.mobility?.toFixed?.(2)}`);
  }

  section('[C98 parley] the plan: parley, trigger parley, ifFlag');
  {
    const pr = modeRules.parley;
    const { plan, problems } = planCampaign(modeRules, synth(withParley(parleyScript())).campaign);
    const g = plan?.groups[0];
    check(problems.length === 0, 'parley script: no problems', problems.join('; '));
    check(g?.parley?.at === 0.4 && g.parley.ejectAt === 0.2 && g.parley.choice === 'testflag', 'parley cleaned (at, ejectAt, choice)', JSON.stringify(g?.parley));
    check(g.parley.holdFireSeconds === pr.holdFireSeconds && pr.holdFireSeconds >= 2.5 && g.parley.decideSeconds === pr.decideSeconds,
      'times from balance modes.campaign.parley (fire block >= 2.5 s)', JSON.stringify(pr));
    const outs = plan.triggers.filter((t) => t.on === TRIG.PARLEY).map((t) => t.s);
    check([PARLEY.BLOCK, PARLEY.DECIDE, PARLEY.SPARED, PARLEY.REFUSED, PARLEY.EJECTED].every((s) => outs.includes(s)), 'trigger parley: every outcome parsed');
    const def = planCampaign(modeRules, synth(withParley(parleyScript(), { choice: 'testflag' })).campaign).plan.groups[0].parley;
    check(def.at === pr.at && def.ejectAt === pr.ejectAt, 'default thresholds = balance parley.at / ejectAt');
    const probs = (parley, extra = {}) => planCampaign(modeRules, synth(withParley(parleyScript(extra), parley)).campaign).problems;
    check(probs({ at: 0.3, ejectAt: 0.3, choice: 'x' }).some((p) => p.includes('ejectAt must be below at')), 'ejectAt >= at reported');
    check(probs({ at: 0.4 }).some((p) => p.includes('needs a choice')), 'parley without choice reported');
    const noRet = withParley(parleyScript());
    noRet.groups[0] = { ...noRet.groups[0], retreat: undefined };
    check(planCampaign(modeRules, synth(noRet).campaign).problems.some((p) => p.includes('parley needs retreat')), 'parley without retreat reported');
    const badOut = parleyScript();
    badOut.triggers.push({ on: { type: 'parley', group: 'rival', outcome: 'maybe' }, do: [] });
    check(planCampaign(modeRules, synth(withParley(badOut)).campaign).problems.some((p) => p.includes('outcome "maybe"')), 'unknown parley outcome reported');
    // ifFlag: a group / objective / trigger only when the save's flags match
    const flagged = withParley(parleyScript());
    flagged.groups.push({ id: 'avenger', side: 'enemies', mech: 'gunner', count: 1, ifFlag: { testflag: 'refused' }, points: [{ x: -80, z: 80, yawDeg: 0 }] });
    flagged.groups.push({ id: 'either', side: 'enemies', mech: 'gunner', count: 1, ifFlag: { testflag: ['spared', 'refused'] }, points: [{ x: -80, z: 60, yawDeg: 0 }] });
    const cnt = (fl, id) => planCampaign(modeRules, synth(flagged, {}, fl).campaign).plan.groups.find((x) => x.id === id).count;
    check(cnt({}, 'avenger') === 0 && cnt({ testflag: 'spared' }, 'avenger') === 0 && cnt({ testflag: 'refused' }, 'avenger') === 1,
      'ifFlag { testflag: refused }: only with that flag');
    check(cnt({}, 'either') === 0 && cnt({ testflag: 'spared' }, 'either') === 1 && cnt({ testflag: 'refused' }, 'either') === 1, 'ifFlag with a list of values');
    // [C100] negation "!x": not x, a missing flag included
    flagged.groups.push({ id: 'usual', side: 'enemies', mech: 'gunner', count: 1, ifFlag: { testflag: '!refused' }, points: [{ x: -80, z: 40, yawDeg: 0 }] });
    check(cnt({}, 'usual') === 1 && cnt({ testflag: 'spared' }, 'usual') === 1 && cnt({ testflag: 'refused' }, 'usual') === 0, 'ifFlag "!refused": missing or spared yes, refused no');
  }

  section('[C98 parley] the simulation: spared (no hit during the block, stands, never fires)');
  {
    const sim = campaignSim(synth(withParley(parleyScript())), { brains: true });
    const notes = [];
    const rival = unitsOf(sim, 'rival')[0];
    const pr = sim.campaign.plan.groups[0].parley;
    check(rival.minCoreShare === 0.4, 'before the parley the core keeps parley.at');
    stepFor(sim, 1, notes);
    kill(sim, rival);
    stepFor(sim, sim.dt, notes);   // one tick
    const idx = rival.index;
    check(sim.campaign.parleyState[idx] === PARLEY.BLOCK && rival.parleying && rival.invulnerable, 'below at: parley starts (block), invulnerable');
    check(parleyHoldsFire(sim), 'the player\'s fire is blocked (parleyHoldsFire)');
    {   // [C98 review] the simulation itself ignores the player's fire (no Arena input filter): a command with both triggers
      check(sim.player.holdFire === true, 'sim: player.holdFire set during the block');
      const fire = createCommand();
      fire.fireLeft = true; fire.fireRight = true; fire.ability1 = true; fire.ability2 = true;
      let shots = 0;
      for (let i = 0; i < 3; i++) {
        sim.step(fire);
        for (let e = 0; e < sim.events.count; e++) {
          const ev = sim.events.list[e];
          if ((ev.type === EV.FIRE || ev.type === EV.AUX_FIRE) && ev.b === sim.playerIndex) shots++;
        }
      }
      check(shots === 0 && sim.player.arms.every((a) => !a.trigger), 'sim: a fire command during the block fires nothing', `${shots} shot(s)`);
    }
    check(rival.minCoreShare === pr.ejectAt, 'its core floor drops to ejectAt');
    check(notes.some((n) => n.kind === NOTICE.RADIO && n.key === 'campaign.radio.z4.plead'), 'trigger parley start: the plea on the radio');
    const st = { state: 0, left: 0, mech: -1, character: null };
    check(parleyStatus(sim, st) && st.state === PARLEY.BLOCK && st.mech === idx && st.left > 2, 'parleyStatus: block + seconds left (HUD)', JSON.stringify(st));
    // during the block the player shoots: nothing lands, nothing is refused
    const core = rival.def.corePart;
    const hp0 = rival.partHp[core];
    let landed = false, fired = false;
    const x0 = rival.x, z0 = rival.z;
    stepFor(sim, pr.holdFireSeconds - 0.2, notes, (s) => {
      if (playerHit(s, rival)) landed = true;
      for (const a of rival.arms) if (s.commands[idx]?.[a.mount.trigger]) fired = true;
    });
    check(!landed && rival.partHp[core] === hp0, 'no hit lands during the fire block');
    check(sim.campaign.parleyState[idx] === PARLEY.BLOCK, 'still the block', `state ${sim.campaign.parleyState[idx]}`);
    stepFor(sim, 0.4, notes);
    check(sim.campaign.parleyState[idx] === PARLEY.DECIDE && !parleyHoldsFire(sim) && sim.player.holdFire === false && rival.neutral && !rival.invulnerable,
      'after holdFireSeconds: decide (fire free, the rival neutral to the player\'s side, not invulnerable)');
    check(parleyStatus(sim, st) && st.state === PARLEY.DECIDE && Math.abs(st.left - (pr.decideSeconds - 0.2)) < 0.5, 'parleyStatus: decide countdown', st.left.toFixed(1));
    let moved = 0;
    stepFor(sim, pr.decideSeconds + 0.2, notes, (s) => {
      for (const a of rival.arms) if (s.commands[idx]?.[a.mount.trigger]) fired = true;
      if (s.campaign.parleyState[idx] === PARLEY.DECIDE) moved = Math.max(moved, Math.hypot(rival.x - x0, rival.z - z0));
    });
    check(!fired, 'the begging rival never pulled a trigger');
    check(moved < 3, 'it stood while begging', `${moved.toFixed(1)} m`);
    check(sim.campaign.parleyState[idx] === PARLEY.SPARED && rival.withdrawing && rival.invulnerable && !rival.parleying && !rival.neutral,
      'no hit for decideSeconds: spared, withdrawing (its retreat)');
    check(notes.some((n) => n.kind === NOTICE.RADIO && n.key === 'campaign.radio.z4.spared'), 'trigger parley spared fired');
    check(!notes.some((n) => n.kind === NOTICE.RADIO && n.key === 'campaign.radio.z4.refused'), 'no refused line');
    check(JSON.stringify(campaignFlagsOf(sim)) === JSON.stringify({ testflag: PARLEY_FLAG.SPARED }), 'campaignFlagsOf: { testflag: spared }', JSON.stringify(campaignFlagsOf(sim)));
    check(objState(sim, 'duel') === OBJ_STATE.DONE, 'the duel objective is done (spared)');
    sim.reset();
    check(sim.campaign.parleyState.every((s) => s === PARLEY.NONE) && !rival.parleying && rival.minCoreShare === 0.4 && !rival.neutral,
      'reset: no parley, core floor back at parley.at');
  }

  section('[C98 parley] the simulation: refused -> ejected');
  {
    const sim = campaignSim(synth(withParley(parleyScript())));
    const notes = [];
    const rival = unitsOf(sim, 'rival')[0];
    const idx = rival.index;
    const pr = sim.campaign.plan.groups[0].parley;
    stepFor(sim, 1, notes);
    kill(sim, rival);
    stepFor(sim, pr.holdFireSeconds + 0.2, notes);
    check(sim.campaign.parleyState[idx] === PARLEY.DECIDE, 'decide phase');
    damageMech(sim, rival, rival.def.corePart, 5, -1, rival.x, rival.z, rival.x, 3, rival.z);   // a hit of nobody (shooter -1) does not decide
    stepFor(sim, sim.dt, notes);
    check(sim.campaign.parleyState[idx] === PARLEY.DECIDE, 'a hit not by the player does not refuse');
    check(playerHit(sim, rival), 'the player hits it after the block');
    stepFor(sim, sim.dt, notes);
    check(sim.campaign.parleyState[idx] === PARLEY.REFUSED && !rival.parleying && !rival.neutral && rival.alive, 'refused: it fights on (back on its side)');
    check(notes.some((n) => n.kind === NOTICE.RADIO && n.key === 'campaign.radio.z4.refused'), 'trigger parley refused fired');
    check(JSON.stringify(campaignFlagsOf(sim)) === JSON.stringify({ testflag: PARLEY_FLAG.REFUSED }), 'campaignFlagsOf: { testflag: refused }');
    let ejectedTick = -1;
    kill(sim, rival, 0);
    const core = rival.def.corePart;
    check(rival.alive && rival.partHp[core] >= rival.def.parts[core].hp * pr.ejectAt * 0.999, 'the core stops at ejectAt (no death by the player)');
    stepFor(sim, sim.dt, notes, () => {});
    if (sim.campaign.parleyState[idx] === PARLEY.EJECTED) ejectedTick = sim.tick;
    check(ejectedTick > 0 && !rival.alive && !rival.offstage && rival.deathTick >= 0, 'at ejectAt: ejected, the mech destroyed');
    check(rival.killer !== sim.playerIndex, 'nobody gets the kill (the pilot ejected)', `killer ${rival.killer}`);
    check(notes.some((n) => n.kind === NOTICE.RADIO && n.key === 'campaign.radio.z4.eject'), 'trigger parley ejected fired');
    check(objState(sim, 'duel') === OBJ_STATE.DONE, 'the duel objective is done (refused)');
    check(JSON.stringify(campaignFlagsOf(sim)) === JSON.stringify({ testflag: PARLEY_FLAG.REFUSED }), 'flags after the ejection: still refused');
    check(!sim.campaign.withdraw.some((w) => w >= 0), 'refused: no retreat');
  }
  {
    // [C98 QA C100] a weak hit of the player that the shield swallows whole still refuses (recorded before the shields)
    const sim = campaignSim(synth(withParley(parleyScript())));
    const rival = unitsOf(sim, 'rival')[0];
    const pr = sim.campaign.plan.groups[0].parley;
    stepFor(sim, 1);
    kill(sim, rival);
    stepFor(sim, pr.holdFireSeconds + 0.2);
    const core = rival.def.corePart;
    const before = rival.partHp[core];
    // a full energy shield that takes the whole hit (world.shield.absorb is a share, 0.6 in the balance: 1 for this hit only)
    rival.shield = 1e6;
    const absorb = sim.world.shield.absorb;
    sim.world.shield.absorb = 1;
    damageMech(sim, rival, core, 1, sim.playerIndex, sim.player.x, sim.player.z, rival.x, rival.def.parts[core].cy, rival.z);
    sim.world.shield.absorb = absorb;
    check(rival.partHp[core] === before, 'the 1 HP hit was absorbed by the shield whole');
    stepFor(sim, sim.dt);
    check(sim.campaign.parleyState[rival.index] === PARLEY.REFUSED, 'an absorbed hit of the player still refuses', `state ${sim.campaign.parleyState[rival.index]}`);
  }

  section('Missions Z3, Z4, Z5: scripts, sessions, i18n');
  const { catalog } = await loadLoadoutData();
  const campaignData = await loadCampaign({ catalog });
  const index = await json(CAMPAIGN_MISSION.index);
  const scripts = {};
  for (const id of EARTH) {
    check(index.missions.includes(id), `index lists ${id}`);
    const mission = getMission(campaignData, id);
    const raw = await json(CAMPAIGN_MISSION.file.replace('{id}', id));
    const r = cleanMissionScript(raw, { mission, data: campaignData, arena: data.arenas[mission.arena], balance, catalog });
    check(r.ok && r.problems.length === 0, `${id}: script ok (points, groups, briefing, speakers)`, r.problems.join('; '));
    if (r.warnings.length) info(`${id} warnings: ${r.warnings.join('; ')}`);
    scripts[id] = { mission, script: r.script };
    const session = buildMissionSession(catalog, { mission, script: r.script, save: saveBeforeZ3() });
    check(!!session && session.arenaMode === 'campaign', `${id}: arena session built`);
    if (!session) continue;
    const plan = planCampaign(modeRules, session.arenaOptions.campaign).plan;
    const keys = [...plan.objectives.map((o) => o.text), ...plan.radio.map((l) => l.key)];
    const missing = keys.filter((k) => !(k in cs) || !(k in en));
    check(missing.length === 0, `${id}: every text / radio key in cs and en`, missing.join(', '));
    const genderOnly = Object.keys(cs).filter((k) => k.startsWith(`campaign.radio.${id}.`) && /\.(m|f)$/.test(k) && !(k.replace(/\.(m|f)$/, '') in cs));
    check(genderOnly.length === 0, `${id}: every .m / .f line has its base key`, genderOnly.join(', '));
    check(plan.unsupported.length === 0, `${id}: nothing unsupported`, plan.unsupported.join(', '));
    check(plan.variant === (mission.variant ?? null), `${id}: variant ${plan.variant ?? 'none'}`);
    // [C98 follow-up] one group with if "hard" per mission: off on normal (C96 switches the flag on for the hard choice)
    const hard = plan.groups.find((g) => g.id === 'hardSquad');
    check(!!hard && hard.count === 0, `${id}: the hard-only group is off on normal`);
    const hardPlan = planCampaign(modeRules, { ...session.arenaOptions.campaign, difficulty: 'hard' }).plan;
    check(hardPlan.groups.find((g) => g.id === 'hardSquad')?.count === 1, `${id}: the hard-only group has 1 unit on hard`);   // [C98 QA2]
    // [C98 QA2] every cs radio / goal key of the mission (.m / .f included) has its en twin
    const noEn = Object.keys(cs).filter((k) => (k.startsWith(`campaign.radio.${id}.`) || k.startsWith(`campaign.goal.${id}.`)) && !(k in en));
    check(noEn.length === 0, `${id}: every cs key (gendered too) is in en`, noEn.join(', '));
  }
  // [C139] verify-pre-release-mechs 2: the Atlas guard at the start must not stand in the player (4 m pushed him 2.4 m)
  {
    const z4 = scripts.z4?.script;
    const p = z4?.player;
    const near = Math.min(...(z4?.groups.find((g) => g.id === 'guard')?.points ?? []).map((q) => Math.hypot(q.x - p.x, q.z - p.z)));
    check(!!p && near >= 10, 'z4: every start point of the guard is at least 10 m from the player', `nearest ${near.toFixed(1)} m`);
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

  section('Choice 1 (warehouse) changes Z4 / Z5 (data/campaign.json effects)');
  {
    const base = saveBeforeZ3();
    const after = (choice) => {
      const r3 = applyMissionResult(base, 'z3', { success: true, choice }, campaignData);
      const r4 = applyMissionResult(r3.save, 'z4', { success: true }, campaignData);
      return { z4: effectTotals(effectsFor(r3.save, 'z4')), z5: effectTotals(effectsFor(r4.save, 'z5')), s3: r3.save, s4: r4.save, ok: r3.ok && r4.ok };
    };
    const rel = after('release');
    const obey = after('obey');
    check(rel.ok && obey.ok, 'z3 + z4 results accepted for both options');
    info(`release: z4 ${JSON.stringify(rel.z4)}, z5 ${JSON.stringify(rel.z5)}; obey: z4 ${JSON.stringify(obey.z4)}, z5 ${JSON.stringify(obey.z5)}`);
    check(rel.z4.allies <= -1 && rel.z4.calm >= 1 && rel.z5.allies <= -1, 'release: fewer allies in Z4 and Z5, calm in Z4');
    check(obey.z4.enemies >= 1 && !(obey.z4.tanks) && obey.z5.tanks >= 1, 'obey: more enemies in Z4, a tank more in Z5');
    const count = (sim, gid) => unitsOf(sim, gid).length;
    const none4 = simFor('z4', base), rel4 = simFor('z4', rel.s3), obey4 = simFor('z4', obey.s3);
    info(`Z4 guard / noquota: none ${count(none4, 'guard')} / ${count(none4, 'noquota')}, release ${count(rel4, 'guard')} / ${count(rel4, 'noquota')}, obey ${count(obey4, 'guard')} / ${count(obey4, 'noquota')}`);
    check(count(rel4, 'guard') < count(none4, 'guard') && count(obey4, 'guard') === count(none4, 'guard'), 'Z4: release takes Atlas Guard allies');
    check(count(rel4, 'noquota') === 0 && count(obey4, 'noquota') > count(none4, 'noquota'), 'Z4: release = no Bez kvót (calm), obey = more of them');
    const none5 = simFor('z5', base), rel5 = simFor('z5', rel.s4), obey5 = simFor('z5', obey.s4);
    info(`Z5 colonials / tanks: none ${count(none5, 'colonials')} / ${count(none5, 'tanks')}, release ${count(rel5, 'colonials')} / ${count(rel5, 'tanks')}, obey ${count(obey5, 'colonials')} / ${count(obey5, 'tanks')}`);
    check(count(rel5, 'colonials') < count(none5, 'colonials') && count(obey5, 'tanks') > count(none5, 'tanks'), 'Z5: release = fewer colonial mechs, obey = an Earth tank more');
    const enemies = (sim) => sim.campaign.plan.groups.filter((g) => g.side === 'enemies').reduce((n, g) => n + g.count, 0);
    const allies = (sim) => sim.campaign.plan.groups.filter((g) => g.side === 'allies').reduce((n, g) => n + g.count, 0);
    check(enemies(rel4) !== enemies(obey4) && allies(rel4) !== allies(obey4), 'Z4: the two options give other enemy and ally counts',
      `enemies ${enemies(rel4)} / ${enemies(obey4)}, allies ${allies(rel4)} / ${allies(obey4)}`);
    check(allies(rel5) !== allies(obey5), 'Z5: the two options give other ally counts', `${allies(rel5)} / ${allies(obey5)}`);
  }

  section('[C98 parley] flags in the save (profile.campaign.flags)');
  {
    check(JSON.stringify(emptyCampaign().flags) === '{}', 'an empty save has flags {}');
    const c = cleanCampaignState({ ...saveBeforeZ3(), flags: { kowaczZ4: 'refused', bad: 'Not valid', '9x': 'spared', n: 3 } });
    check(JSON.stringify(c.flags) === JSON.stringify({ kowaczZ4: 'refused' }), 'cleaning keeps valid flag keys (camelCase) / values only', JSON.stringify(c.flags));
    check(JSON.stringify(cleanCampaignState(c)) === JSON.stringify(c), 'cleaning a cleaned save changes nothing (transfer check)');
    const old = { ...saveBeforeZ3() };
    delete old.flags;
    check(JSON.stringify(cleanCampaignState(old).flags) === '{}', 'a save / code from before flags: flags {}');
    check(CAMPAIGN_SAVE.addedKeys.includes('flags'), 'CAMPAIGN_SAVE.addedKeys lists flags (a transfer code without them imports)');
    const r3 = applyMissionResult(saveBeforeZ3(), 'z3', { success: true, choice: 'release' }, campaignData);
    const lost = applyMissionResult(r3.save, 'z4', { success: false, flags: { kowaczZ4: 'spared' } }, campaignData);
    check(lost.ok && !lost.save.flags.kowaczZ4, 'a lost / left mission writes no flag');
    const won = applyMissionResult(r3.save, 'z4', { success: true, flags: { kowaczZ4: 'refused' } }, campaignData);
    check(won.ok && won.save.flags.kowaczZ4 === 'refused' && won.events.flags.kowaczZ4 === 'refused', 'a won mission saves its flag (first time)');
    const again = applyMissionResult(won.save, 'z4', { success: true, flags: { kowaczZ4: 'spared' } }, campaignData);
    check(again.ok && again.save.flags.kowaczZ4 === 'spared' && again.save.done.filter((d) => d === 'z4').length === 1, 'a replay overwrites the flag');
    const same = applyMissionResult(again.save, 'z4', { success: true }, campaignData);
    check(same.save.flags.kowaczZ4 === 'spared', 'a replay without a flag keeps it');
    check(JSON.stringify(resetSave(again.save).flags) === '{}', 'a campaign reset clears the flags');
    // the session hands the save's flags to the plan (ifFlag)
    const sess = sessionFor('z4', again.save).session;
    check(sess.arenaOptions.campaign.campaignFlags?.kowaczZ4 === 'spared', 'the mission session carries the save\'s flags');
  }

  /** Robot: stands at the focused objective's zone (reach) / keeps where it is, every enemy (not protected) removed */
  const marker = { x: 0, z: 0, r: 0 };
  const robot = (keep = null) => (s) => {
    const p = s.player;
    const i = focusObjective(s);
    const o = i >= 0 ? s.campaign.plan.objectives[i] : null;
    if (o && o.zone >= 0 && objectiveMarker(s, i, marker)) { p.x = p.prevX = marker.x; p.z = p.prevZ = marker.z; }
    for (let k = 1; k < s.mechs.length; k++) {
      const m = s.mechs[k];
      if (m.alive && m.team !== p.team && !m.neutral && !m.invulnerable && (!keep || !keep(m))) kill(s, m);
    }
    if (s.vehicles) for (const v of s.vehicles.list) if (v.alive && v.team !== p.team && !v.neutral && !v.invulnerable) wreck(s, v);
  };
  const said = (notes) => new Set(notes.filter((x) => x.kind === NOTICE.RADIO).map((x) => x.key));

  section('Z3 played by a robotic player');
  {
    const sim = simFor('z3', saveBeforeZ3(), { seed: 3 });
    const notes = [];
    const civ = unitsOf(sim, 'civilians');
    check(civ.length === 2 && civ.every((v) => v.neutral && v.invulnerable && v.alive), 'z3: two civilian trucks, neutral and protected');
    check(unitsOf(sim, 'defenders').every((m) => m.offstage), 'z3: defenders wait offstage');
    stepFor(sim, sim.campaign.plan.timeLimit + 5, notes, robot());
    check(sim.result === RESULT.WIN, 'z3 won', sim.result === RESULT.WIN ? `${sim.campaign.time.toFixed(0)} s` : `reason "${sim.campaign.reason}"`);
    check(civ.every((v) => v.alive), 'z3: civilians untouched');
    const keys = said(notes);
    for (const k of ['hello', 'yard', 'rebels', 'raid', 'civilians', 'clear', 'orders', 'think']) check(keys.has(`campaign.radio.z3.${k}`), `z3 radio ${k} said`);
  }

  section('Z4 played by a robotic player (Kowacz withdraws and lives)');
  {
    const sim = simFor('z4', saveBeforeZ3(), { seed: 4 });
    const notes = [];
    const kow = unitsOf(sim, 'kowacz')[0];
    check(!!kow && kow.offstage, 'z4: Kowacz waits offstage');
    let kowDestroyed = false, kowWithdrew = -1, kowGone = -1;
    const base = robot((m) => m === kow);
    stepFor(sim, sim.campaign.plan.timeLimit + 5, notes, (s) => {
      base(s);
      if (kow.alive && !kow.withdrawing && !kow.offstage) kill(s, kow);   // the rival takes everything the robot has
      if (destroyed(kow) && sim.campaign.spawned[s.campaign.plan.groups.indexOf(groupOf(s, 'kowacz'))]) kowDestroyed = true;
      if (kow.withdrawing && kowWithdrew < 0) kowWithdrew = s.campaign.time;
      if (kowWithdrew >= 0 && kow.offstage && kowGone < 0) kowGone = s.campaign.time;
    });
    check(sim.result === RESULT.WIN, 'z4 won', sim.result === RESULT.WIN ? `${sim.campaign.time.toFixed(0)} s` : `reason "${sim.campaign.reason}"`);
    check(!kowDestroyed && kow.deathTick === -1 && kow.stats.deaths === 0, 'z4: Kowacz never destroyed');
    check(kowWithdrew > 0 && kowGone > kowWithdrew, 'z4: Kowacz withdrew and left the scene', `withdrew at ${kowWithdrew.toFixed(0)} s, gone at ${kowGone.toFixed(0)} s`);
    check(sim.campaign.time >= 150, 'z4 lasts the hold (about 3 min) at least', `${sim.campaign.time.toFixed(0)} s`);
    const keys = said(notes);
    // [C98 parley] the robot never hits him as the player: he begs and is spared, then withdraws
    for (const k of ['hello', 'waveA', 'waveB', 'kowaczHello', 'noquota', 'clear', 'duel', 'plead', 'plead2', 'spared', 'letGo', 'done']) check(keys.has(`campaign.radio.z4.${k}`), `z4 radio ${k} said`);
    check(!keys.has('campaign.radio.z4.calm'), 'z4 without calm: no calm line');
    check(!keys.has('campaign.radio.z4.refused') && !keys.has('campaign.radio.z4.eject'), 'z4 spared: no refused / eject lines');
    check(campaignFlagsOf(sim).kowaczZ4 === PARLEY_FLAG.SPARED, 'z4 spared: result flag kowaczZ4 = spared', JSON.stringify(campaignFlagsOf(sim)));
  }

  section('[C98 QA C100] Z4 after "release" (calm: no Bez kvót) played by a robotic player');
  {
    const r3 = applyMissionResult(saveBeforeZ3(), 'z3', { success: true, choice: 'release' }, campaignData);
    const sim = simFor('z4', r3.save, { seed: 4 });
    const notes = [];
    const nq = groupOf(sim, 'noquota');
    check(sim.campaign.plan.flags.calm === true && nq.count === 0, 'z4 calm: noquota has no unit');
    const kow = unitsOf(sim, 'kowacz')[0];
    const base = robot((m) => m === kow);
    stepFor(sim, sim.campaign.plan.timeLimit + 5, notes, (s) => {
      base(s);
      if (kow.alive && !kow.withdrawing && !kow.offstage) kill(s, kow);
    });
    check(sim.result === RESULT.WIN, 'z4 calm won (clear ends without the noquota group)', sim.result === RESULT.WIN ? `${sim.campaign.time.toFixed(0)} s` : `reason "${sim.campaign.reason}"`);
    const keys = said(notes);
    check(keys.has('campaign.radio.z4.calm') && !keys.has('campaign.radio.z4.noquota'), 'z4 calm: the calm line, no noquota line');
  }

  section('[C98 parley] Z4 played by a robotic player that refuses (shoots Kowacz after the block)');
  {
    const sim = simFor('z4', saveBeforeZ3(), { seed: 4 });
    const notes = [];
    const kow = unitsOf(sim, 'kowacz')[0];
    const g = groupOf(sim, 'kowacz');
    check(g?.parley?.choice === 'kowaczZ4' && g.parley.at === 0.35 && g.parley.ejectAt === 0.2, 'z4: Kowacz has parley kowaczZ4 (0.35 / 0.2)');
    const base = robot((m) => m === kow);
    let landedInBlock = false;
    stepFor(sim, sim.campaign.plan.timeLimit + 5, notes, (s) => {
      base(s);
      if (!kow.alive || kow.offstage || kow.withdrawing) return;
      const st = s.campaign.parleyState[kow.index];
      if (st === PARLEY.BLOCK) { if (playerHit(s, kow)) landedInBlock = true; return; }
      kill(s, kow, s.playerIndex);   // the player's own shots (before the parley, then the refusal, then down to the ejection)
    });
    check(sim.result === RESULT.WIN, 'z4 (refused) won', sim.result === RESULT.WIN ? `${sim.campaign.time.toFixed(0)} s` : `reason "${sim.campaign.reason}"`);
    check(!landedInBlock, 'z4: no hit landed during the fire block');
    check(sim.campaign.parleyState[kow.index] === PARLEY.EJECTED && destroyed(kow), 'z4 refused: Kowacz ejected, his mech destroyed');
    check(kow.killer !== sim.playerIndex, 'z4 refused: the kill is nobody\'s (he ejected)', `killer ${kow.killer}`);
    const keys = said(notes);
    for (const k of ['plead', 'plead2', 'refused', 'eject', 'mercEject', 'done']) check(keys.has(`campaign.radio.z4.${k}`), `z4 radio ${k} said`);
    check(!keys.has('campaign.radio.z4.spared') && !keys.has('campaign.radio.z4.letGo'), 'z4 refused: no spared lines');
    check(campaignFlagsOf(sim).kowaczZ4 === PARLEY_FLAG.REFUSED, 'z4 refused: result flag kowaczZ4 = refused');
  }

  section('Z5 played by a robotic player (Wendt pays, Dral calls)');
  {
    const sim = simFor('z5', saveBeforeZ3(), { seed: 5 });
    const notes = [];
    stepFor(sim, sim.campaign.plan.timeLimit + 5, notes, robot());
    check(sim.result === RESULT.WIN, 'z5 won', sim.result === RESULT.WIN ? `${sim.campaign.time.toFixed(0)} s` : `reason "${sim.campaign.reason}"`);
    check(unitsOf(sim, 'colonists').every((v) => v.alive), 'z5: colonist trucks stand');
    const keys = said(notes);
    for (const k of ['hello', 'kaja', 'waveA', 'waveB', 'waveC', 'clear', 'pay', 'mercPay', 'dral', 'mercDral']) check(keys.has(`campaign.radio.z5.${k}`), `z5 radio ${k} said`);
    const order = notes.filter((n) => n.kind === NOTICE.RADIO).map((n) => n.key);
    check(order.indexOf('campaign.radio.z5.pay') < order.indexOf('campaign.radio.z5.dral'), 'z5: Dral calls after Wendt has no more work');
  }
  {
    // [C98 QA3] a decided mission with a radio backlog plays all lines: the run feeds a real Radio tick by tick (as the
    // arena does), then, the mission decided, the radio keeps updating (Arena frame) until drained - every key is shown
    // and the drain ends before CAMPAIGN_RADIO.endWaitMaxSeconds (Arena radioDrained would cut the rest there)
    const sim = simFor('z5', saveBeforeZ3(), { seed: 5 });
    const root = document.createElement('div');
    document.body.appendChild(root);
    const radio = new Radio({ root, getAudio: () => ({ radio: true }) });
    const shown = new Set();
    const pushed = [];
    const tickDt = 1 / sim.hz;
    const each = robot();
    const n = Math.ceil((sim.campaign.plan.timeLimit + 5) * sim.hz);
    for (let i = 0; i < n && sim.result === RESULT.NONE; i++) {
      each(sim);
      sim.step(idle);
      for (let k = 0; k < sim.campaign.outCount; k++) {
        const o = sim.campaign.out[k];
        if (o.kind === NOTICE.RADIO && radio.push(o)) pushed.push(o.key);
      }
      radio.update(tickDt);
      if (radio.current) shown.add(radio.current.key);
    }
    const backlog = (radio.current ? 1 : 0) + radio.pending;
    let waited = 0;
    const frameDt = 1 / 60;
    while (radio.busy && waited < CAMPAIGN_RADIO.endWaitMaxSeconds) {
      radio.update(frameDt);
      waited += frameDt;
      if (radio.current) shown.add(radio.current.key);
    }
    check(sim.result === RESULT.WIN, 'z5 (radio replay) won');
    info(`z5: ${backlog} line(s) on air / queued when decided, drained in ${waited.toFixed(1)} s`);
    check(backlog > 0, 'z5: the decision leaves a radio backlog (the case QA saw)');
    check(!radio.busy && waited < CAMPAIGN_RADIO.endWaitMaxSeconds, 'z5: the backlog drains before endWaitMaxSeconds', `${waited.toFixed(1)} s`);
    const lost = pushed.filter((k) => !shown.has(k));
    check(lost.length === 0, 'z5: decided mission with a radio backlog plays all lines', lost.join(', '));
    for (const k of ['mercPay', 'dral', 'mercDral']) check(shown.has(`campaign.radio.z5.${k}`), `z5 radio ${k} shown`);
    radio.dispose();
    root.remove();
  }

  section('Z4 played by the AI player (informative; Kowacz must live)');
  {
    const sim = simFor('z4', saveBeforeZ3(), { seed: 9, brains: true, autoPlayer: true });
    const kow = unitsOf(sim, 'kowacz')[0];
    let kowDestroyed = false, kowSeen = false;
    stepFor(sim, sim.campaign.plan.timeLimit + 5, null, () => {
      if (!kow.offstage) kowSeen = true;
      if (kowSeen && destroyed(kow)) kowDestroyed = true;
    });
    check(sim.result !== RESULT.NONE, 'z4 AI run decided before the time limit + 5 s');
    // [C98 parley] destroyed only by his own ejection (the AI player refused: its hit after the block)
    check(!kowDestroyed || sim.campaign.parleyState[kow.index] === PARLEY.EJECTED, 'z4 AI run: Kowacz never destroyed (except ejecting after a refusal)');
    info(`Z4 AI run: ${sim.result === RESULT.WIN ? 'won' : `lost (${sim.campaign.reason})`} after ${sim.campaign.time.toFixed(0)} s; Kowacz ${kowSeen ? (sim.campaign.withdraw[kow.index] >= 0 ? 'withdrew' : 'fought') : 'never came'}; parley ${['none', 'block', 'decide', 'spared', 'refused', 'ejected'][sim.campaign.parleyState[kow.index]]}`);
  }

  section('[C98 QA V5] every mission: groupDestroyed / unitDestroyed triggers on a group empty in some branch');
  {
    // branches: difficulty x the save's flags (parley outcomes) x choice effects (data/campaign.json ranges: the most
    // negative / positive values, the flag effects on). A trigger on a group / unit the plan leaves empty never fires
    // (campaign.js) - the script must say it knows: emptyOk true (fire at once) or false (never), else it is reported.
    const DIFFS = ['easy', 'normal', 'hard'];
    const FLAGS = [{}, { kowaczZ4: 'spared', kowaczW4: 'spared' }, { kowaczZ4: 'refused', kowaczW4: 'refused' },
      { kowaczZ4: 'refused', kowaczW4: 'spared' }, { kowaczZ4: 'spared', kowaczW4: 'refused' }];
    const ON = { calm: 1, guide: 1, intel: 1, ally: 1, longRoute: 1 };
    const EFFECTS = [{}, { allies: -2, enemies: -2, patrols: -1 }, { enemies: 3, tanks: 1, ...ON }, { allies: -2, enemies: -2, patrols: -1, ...ON }];
    const reported = [];
    let checked = 0;
    for (const id of index.missions) {
      const mission = getMission(campaignData, id);
      if (!mission) continue;
      const raw = await json(CAMPAIGN_MISSION.file.replace('{id}', id));
      if (mission.arena && !data.arenas[mission.arena]) data.arenas[mission.arena] = await json(`data/arenas/${mission.arena}.json`).catch(() => null);   // every mission's arena
      const r = cleanMissionScript(raw, { mission, data: campaignData, arena: data.arenas[mission.arena] ?? null, balance, catalog });
      if (!r.ok) { info(`${id}: script not usable here (${r.problems.slice(0, 2).join('; ')})`); continue; }
      const session = buildMissionSession(catalog, { mission, script: r.script, save: saveBeforeZ3() });
      if (!session) continue;
      const watched = (raw.triggers ?? []).filter((tr) => tr?.on?.type === 'groupDestroyed' || tr?.on?.type === 'unitDestroyed');
      if (watched.length === 0) continue;
      const seen = new Set();
      for (const difficulty of DIFFS) for (const campaignFlags of FLAGS) for (const effects of EFFECTS) {
        const plan = planCampaign(modeRules, { ...session.arenaOptions.campaign, difficulty, campaignFlags, effects }).plan;
        if (!plan) continue;
        for (const tr of watched) {
          if (!conditionHolds(tr.if, plan.flags) || !flagConditionHolds(tr.ifFlag, plan.campaignFlags)) continue;   // off in this branch
          const g = plan.groups.find((x) => x.id === tr.on.group);
          if (!g) continue;
          checked++;
          const unit = tr.on.type === 'unitDestroyed' && Number.isInteger(tr.on.unit) ? tr.on.unit : 0;
          const empty = g.count === 0 || unit >= g.count;
          const key = `${id} trigger #${(raw.triggers ?? []).indexOf(tr)} ${tr.on.type} ${tr.on.group}${tr.on.type === 'unitDestroyed' ? `[${unit}]` : ''}`;
          if (!empty || seen.has(key)) continue;
          seen.add(key);
          const branch = `${difficulty}, flags ${JSON.stringify(campaignFlags)}, effects ${JSON.stringify(effects)}`;
          if (typeof tr.emptyOk === 'boolean') info(`${key}: empty in ${branch} - emptyOk ${tr.emptyOk} (decided)`);
          else reported.push(`${key} (e.g. ${branch})`);
        }
      }
    }
    info(`${checked} trigger x branch combinations checked`);
    check(reported.length === 0, 'no groupDestroyed / unitDestroyed trigger on a group empty in some branch without emptyOk',
      reported.length ? `\n      ${reported.join('\n      ')}` : '');
  }

  section('Determinism');
  for (const id of ['z4', 'z5']) {
    const a = simFor(id, saveBeforeZ3(), { seed: 7, brains: true, autoPlayer: true });
    const b = simFor(id, saveBeforeZ3(), { seed: 7, brains: true, autoPlayer: true });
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
