// STEEL MEN: Crew - checks of block C101 (campaign: the Venus chapter V1-V5 and the end of the campaign): the generic boss
// phases of src/sim/boss.js (plan: cleaning, the bossShield effect, the bossHp lever; simulation: shield / rage per HP
// threshold, trigger bossPhase, reset, HUD status, the raging MechBrain), missions V1-V5 (data/campaign/missions/v1-v5.json)
// against the campaign data, the arenas, the balance and the catalog, their i18n, the cutscenes v1_intro / v5_outro, choice 3
// (archive: Tesa helps in V1), choice 4 (dral: both branches, bossShield on Kolar), robotic passes of V1-V5, the ending
// (both options saved, npc_kowacz + campaign_finale, the ending hook), determinism, forbidden APIs. Open
// dev/campaign-venus-test.html through the local server (port 8090). Nothing is saved.
import { ArenaSim, RESULT } from '../src/sim/ArenaSim.js';
import { createCommand } from '../src/sim/mech.js';
import { damageMech } from '../src/sim/damage.js';
import { resolveMatch } from '../src/sim/match.js';
import { planCampaign, TRIG, OBJ, ACT } from '../src/sim/campaignPlan.js';
import { OBJ_STATE, NOTICE, focusObjective, objectiveMarker } from '../src/sim/campaign.js';
import { bossStatus, OBJ_ACTIVE } from '../src/sim/boss.js';
import { damageVehicle } from '../src/sim/vehicles.js';
import { createBrain, AI_STATE } from '../src/ai/MechBrain.js';
import { ARENA_RULES } from '../src/config.js';
import { CAMPAIGN_MISSION } from '../src/config/campaign.js';
import { CAMPAIGN_RADIO } from '../src/config/campaignUi.js';
import { loadLoadoutData } from '../src/loadout/data.js';
import { mergeBalancePatch } from '../src/loadout/convert.js';
import { loadCampaign } from '../src/campaign/data.js';
import { getMission } from '../src/campaign/campaign.js';
import { cleanCampaignState } from '../src/campaign/save.js';
import { applyMissionResult, effectsFor, effectTotals } from '../src/campaign/progress.js';
import { cleanMissionScript, scriptBranches } from '../src/campaign/mission.js';
import { buildMissionSession } from '../src/campaign/missionSession.js';
import { missionEnding, setCampaignHooks } from '../src/campaign/missionHooks.js';
import { bakeCutscene, loadCutscene } from '../src/view/campaign/cutsceneData.js';
import { routeHitsObstacle } from '../src/view/IntroFlyover.js';
import { cleanAchievements, syncFromProfile } from '../src/achievements/achievements.js';
import { loadAchievementData } from '../src/achievements/data.js';
import cs from '../src/i18n/cs.js';
import en from '../src/i18n/en.js';

const VENUS = ['v1', 'v2', 'v3', 'v4', 'v5'];
const CUTSCENES = [['v1_intro', 'veil'], ['v5_outro', 'node'], ['v5_outro_grudge', 'node']];
// [C101 kowacz-parley] the campaign flags of the parley (C98 Z4, C100 W4): Kowacz fights in V5 only when refused in both
const GRUDGE = Object.freeze({ kowaczZ4: 'refused', kowaczW4: 'refused' });
const W4_KOWACZ_PLUS_SHIELD = 0.45;   // data/campaign/missions/w4.json group kowaczPlus (C100): V5's Kowacz is stronger still
const DETERMINISM_TICKS = 1500;
const HASH_EVERY = 250;
const SEED = 4242;   // the campaign seed of the test saves (effect rolls)
const VARIANT_SEEDS = 40;   // seeds tried to see both rolled variants of choice 4 'execute'
const FORBIDDEN = /Math\.random|Date\.now|performance\.now|new Date\b|\bdocument\b|\bwindow\b|requestAnimationFrame|from\s+['"]three['"]|\bfetch\s*\(|localStorage|navigator\./;
const NEW_SIM_FILES = ['sim/boss.js'];
const BOSS_HIT_SHARE = 0.06;   // V5 robot: the share of Kolar's core HP it hits him for every BOSS_HIT_SECONDS (before his shield)
const BOSS_HIT_SECONDS = 1;
const V5_WALK_SECONDS = 25;      // [C101 release] V5 robot: s in each reach objective (gate, sector) = the walk there (~200 m)
const KOWACZ_FIGHT_SECONDS = 8;  // [C101 release] V5 robot: Kowacz is hit only after this long (kowaczHello, mercKowacz at 5 s)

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
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;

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
const objState = (sim, id) => sim.campaign.obj[sim.campaign.plan.objectives.findIndex((o) => o.id === id)];
const said = (notes) => new Set(notes.filter((x) => x.kind === NOTICE.RADIO).map((x) => x.key));
const coreShare = (m) => m.partHp[m.def.corePart] / m.def.parts[m.def.corePart].hp;
/** Sets the core to a share of its HP (the boss phases read min(core share, HP share)) */
const setCore = (m, share) => {
  const core = m.def.corePart;
  const hp = m.def.parts[core].hp * share;
  m.hp -= m.partHp[core] - hp;
  m.partHp[core] = hp;
};

/** Synthetic duel-arena script: a boss with two phases (points free of the duel arena's obstacles, as in C98's test) */
const bossScript = (o = {}) => ({
  version: 1, id: 'tb', arena: 'duel', player: { x: 95, z: -80, yawDeg: 90 },
  zones: {},
  groups: [
    { id: 'rival', side: 'enemies', mech: 'gunner', count: 1, character: 'kolar', boss: true, shield: 0.4,
      phases: o.phases ?? [{ hp: 0.33, shield: 0.1, rage: true }, { hp: 0.66, shield: 0.65 }],   // unsorted on purpose
      points: [{ x: 80, z: 80, yawDeg: 180 }] },
    ...(o.groups ?? []),
  ],
  objectives: o.objectives ?? [{ id: 'duel', type: 'boss', groups: ['rival'], text: 'campaign.goal.v5.kolar', start: true, next: ['wait'] },
    { id: 'wait', type: 'survive', seconds: 5, text: 'campaign.goal.v5.report' }],
  triggers: [
    { on: { type: 'bossPhase', group: 'rival', phase: 1 }, do: [{ type: 'radio', speaker: 'kolar', key: 'campaign.radio.v5.phase1' }] },
    { on: { type: 'bossPhase', group: 'rival', phase: 2 }, do: [{ type: 'radio', speaker: 'kolar', key: 'campaign.radio.v5.phase2' }] },
    ...(o.triggers ?? [])],
});
const synth = (script, effects = {}, difficulty = undefined) => ({ arena: script.arena, playerMech: 'standard',
  campaign: { mission: script.id, script, effects, ...(difficulty ? { difficulty } : {}) } });

async function main() {
  const arenaIds = ['duel', 'veil', 'anchorage', 'node'];
  const [balance, ...arenas] = await Promise.all([json('data/balance.json'), ...arenaIds.map((a) => json(`data/arenas/${a}.json`))]);
  data.balance = balance;
  arenaIds.forEach((a, i) => { data.arenas[a] = arenas[i]; });
  const modeRules = balance.modes.campaign;

  // ---------------------------------------------------------------- boss phases: plan
  section('Boss phases in the plan (campaignPlan.js + boss.js)');
  {
    const { plan, problems } = planCampaign(modeRules, synth(bossScript()).campaign);
    check(problems.length === 0, 'no problems', problems.join('; '));
    const g = plan.groups.find((x) => x.id === 'rival');
    check(g.phases.length === 2 && g.phases[0].hp === 0.66 && g.phases[1].hp === 0.33, 'phases sorted by hp, highest first');
    check(Object.isFrozen(g.phases) && Object.isFrozen(g.phases[0]), 'phases frozen');
    const bossHp = (1 - 0.4) / g.damageScale;   // the lever the plan used (group damageScale = (1 - shield) / bossHp)
    check(near(g.shieldShare, 0.4) && near(g.phases[0].shield, 0.65) && near(g.phases[1].shield, 0.1), 'shield shares: group 0.4, phases 0.65 / 0.1');
    check(near(g.phases[0].damageScale, 0.35 / bossHp) && near(g.phases[1].damageScale, 0.9 / bossHp), 'a phase\'s damageScale = (1 - shield) / bossHp, as the group\'s');
    check(g.phases[0].rage === -1 && g.phases[1].rage === 1, 'rage: phase 1 keeps, phase 2 on');
    const trig = plan.triggers.filter((t) => t.on === TRIG.BOSS_PHASE);
    check(trig.length === 2 && trig.every((t) => t.a === plan.groups.indexOf(g) && t.b === -1) && trig[0].s === 1 && trig[1].s === 2, 'trigger bossPhase: group, any unit, phase');
    // the bossShield effect (choice 4 spare): -1 x bossShieldStep 0.5 = half of every shield
    const half = planCampaign(modeRules, synth(bossScript(), { bossShield: -1 }).campaign).plan.groups[0];
    check(near(half.shieldShare, 0.2) && near(half.phases[0].shield, 0.325) && near(half.phases[1].shield, 0.05), 'bossShield -1: every shield halved (group and phases)',
      `${half.shieldShare} / ${half.phases[0].shield} / ${half.phases[1].shield}`);
    check(half.damageScale > g.damageScale && half.phases[0].damageScale > g.phases[0].damageScale, 'bossShield -1: more damage gets through');
    // the bossHp lever (C96 difficulty)
    const hard = planCampaign(modeRules, synth(bossScript(), {}, 'hard').campaign).plan.groups[0];
    const easy = planCampaign(modeRules, synth(bossScript(), {}, 'easy').campaign).plan.groups[0];
    check(hard.phases[0].damageScale < g.phases[0].damageScale && easy.phases[0].damageScale > g.phases[0].damageScale, 'the bossHp lever scales the phases too (hard less, easy more damage)',
      `easy ${easy.phases[0].damageScale.toFixed(3)} / normal ${g.phases[0].damageScale.toFixed(3)} / hard ${hard.phases[0].damageScale.toFixed(3)}`);
    // phases without shield / rage keep them
    const keep = planCampaign(modeRules, synth(bossScript({ phases: [{ hp: 0.5 }] })).campaign).plan.groups[0];
    check(keep.phases.length === 1 && keep.phases[0].damageScale === -1 && keep.phases[0].shield === -1 && keep.phases[0].rage === -1, 'a phase with hp only keeps shield and rage');
    // bad data
    const bad = planCampaign(modeRules, synth(bossScript({ phases: [{ hp: 1.5 }, { hp: 0.5, shield: 2 }, { hp: 0.3, rage: 'yes' }, 'x'] })).campaign);
    check(bad.problems.some((p) => p.includes('phase 0 needs hp')) && bad.problems.some((p) => p.includes('shield must be 0..1'))
      && bad.problems.some((p) => p.includes('rage must be')) && bad.problems.some((p) => p.includes('phase 3 needs hp')), 'bad phases reported', bad.problems.join('; '));
    const notList = planCampaign(modeRules, synth(bossScript({ phases: { hp: 0.5 } })).campaign);
    check(notList.problems.some((p) => p.includes('phases is not a list')) && notList.plan.groups[0].phases.length === 0, 'phases not a list reported, none kept');
    const range = planCampaign(modeRules, synth(bossScript({ triggers: [{ on: { type: 'bossPhase', group: 'rival', phase: 3 }, do: [] }] })).campaign);
    check(range.problems.some((p) => p.includes('bossPhase needs phase 1..2')) && range.plan.triggers.filter((t) => t.on === TRIG.BOSS_PHASE).length === 2, 'bossPhase past the last phase reported and dropped');
    const veh = planCampaign(modeRules, synth(bossScript({ groups: [{ id: 'car', side: 'enemies', kind: 'vehicle', vehicle: 'tankMissileLight', count: 1,
      phases: [{ hp: 0.5 }], points: [{ x: -90, z: -95, yawDeg: 0 }] }] })).campaign);
    check(veh.problems.some((p) => p.includes('car: phases are for mech groups')), 'phases on a vehicle group reported');
    check(planCampaign(modeRules, synth(bossScript()).campaign).plan.rules.bossRageRangeShare === modeRules.bossRageRangeShare, 'rules.bossRageRangeShare from the balance');
    // [C101 kowacz-parley] eject phase
    const ej = planCampaign(modeRules, synth(bossScript({ phases: [{ hp: 0.2, eject: true }, { hp: 0.5, rage: true }] })).campaign);
    check(ej.problems.length === 0 && ej.plan.groups[0].phases[1].eject === true && ej.plan.groups[0].phases[0].eject === false, 'eject kept on its phase');
    check(planCampaign(modeRules, synth(bossScript({ phases: [{ hp: 0.2, eject: 'yes' }] })).campaign).problems.some((p) => p.includes('eject must be')), 'a bad eject reported');
  }
  {
    // [C101 kowacz-parley] cutscenes: an id or a list [{ id, ifFlag }] - the first that holds
    const ctx = (flags) => ({ ...synth({ ...bossScript(), cutscenes: { intro: 'a', outro: [{ id: 'grudge', ifFlag: { ...GRUDGE } }, { foo: 1 }, { id: 'plain' }] } }).campaign, campaignFlags: flags });
    const both = planCampaign(modeRules, ctx({ ...GRUDGE }));
    check(both.plan.cutscenes.intro === 'a' && both.plan.cutscenes.outro === 'grudge', 'cutscene list: the flagged entry when its flags hold');
    check(planCampaign(modeRules, ctx({ kowaczZ4: 'refused', kowaczW4: 'spared' })).plan.cutscenes.outro === 'plain', 'cutscene list: else the first entry that holds');
    check(planCampaign(modeRules, ctx({})).plan.cutscenes.outro === 'plain', 'cutscene list: no flags = the plain entry');
    check(both.problems.some((p) => p.includes('cutscenes: an entry needs an id')), 'cutscene list: an entry without an id reported');
    check(planCampaign(modeRules, ctx({})).problems.some((p) => p.includes('cutscenes: an entry needs an id')), 'cutscene list: reported whichever entry is chosen');
  }
  {
    // [C101 QA] radio stage: a line bound to an objective is skipped once that objective is over
    const script = bossScript({ triggers: [
      { on: { type: 'time', s: 0.5 }, do: [{ type: 'radio', speaker: 'mion', key: 'campaign.radio.v5.selene', stage: 'duel' }] },
      { on: { type: 'time', s: 0.5 }, do: [{ type: 'radio', speaker: 'mion', key: 'campaign.radio.v5.merc', stage: 'nope' }] }] });
    const r = planCampaign(modeRules, synth(script).campaign);
    check(r.problems.some((p) => p.includes('unknown objective "nope"')), 'radio stage: an unknown objective reported');
    const live = campaignSim(synth(script));
    const n1 = [];
    stepFor(live, 1, n1);
    check(said(n1).has('campaign.radio.v5.selene'), 'radio stage: said while its objective is active');
    const over = campaignSim(synth(script));
    kill(over, unitsOf(over, 'rival')[0]);
    const n2 = [];
    stepFor(over, 1, n2);
    check(objState(over, 'duel') === OBJ_STATE.DONE && !said(n2).has('campaign.radio.v5.selene'), 'radio stage: skipped once its objective is done');
  }

  // ---------------------------------------------------------------- boss phases: simulation
  section('Boss phases in the simulation');
  check(OBJ_ACTIVE === OBJ_STATE.ACTIVE, '[C101 review] boss.js OBJ_ACTIVE = campaign.js OBJ_STATE.ACTIVE');
  {
    // [C101 review 4.1] an eject phase with a full shield (damageScale 0) still destroys the mech
    const sim = campaignSim(synth(bossScript({ phases: [{ hp: 0.5, shield: 1 }, { hp: 0.2, eject: true }] })));
    const rival = unitsOf(sim, 'rival')[0];
    setCore(rival, 0.2);
    stepFor(sim, 0.1);
    check(!rival.alive && sim.campaign.bossPhase[rival.index] === 2, 'eject through a phase shield of 1');
  }
  {
    const sim = campaignSim(synth(bossScript()));
    const notes = [];
    const g = groupOf(sim, 'rival');
    const rival = unitsOf(sim, 'rival')[0];
    check(sim.campaign.bossPhase.every((p) => p === 0) && near(rival.damageScale, g.damageScale) && !rival.bossRage, 'start: phase 0, the group\'s damageScale, no rage');
    setCore(rival, 0.7);
    stepFor(sim, 0.1, notes);
    check(sim.campaign.bossPhase[rival.index] === 0 && !said(notes).has('campaign.radio.v5.phase1'), 'core 70 %: still phase 0');
    setCore(rival, 0.6);
    stepFor(sim, 0.1, notes);
    check(sim.campaign.bossPhase[rival.index] === 1 && near(rival.damageScale, g.phases[0].damageScale) && !rival.bossRage, 'core 60 %: phase 1, its shield, no rage');
    check(said(notes).has('campaign.radio.v5.phase1') && !said(notes).has('campaign.radio.v5.phase2'), 'trigger bossPhase 1 fired (only it)');
    const st = { hp: 0, phase: 0, phases: 0, shield: 0, rage: false, character: null, group: -1 };
    check(bossStatus(sim, st) && st.phase === 1 && st.phases === 3 && near(st.shield, 0.65) && !st.rage && st.character === 'kolar' && st.group === sim.campaign.plan.groups.indexOf(g),
      'bossStatus: phase 1 of 3, shield 0.65, Kolar', JSON.stringify(st));
    setCore(rival, 0.3);
    stepFor(sim, 0.1, notes);
    check(sim.campaign.bossPhase[rival.index] === 2 && near(rival.damageScale, g.phases[1].damageScale) && rival.bossRage, 'core 30 %: phase 2, its shield, rage');
    check(said(notes).has('campaign.radio.v5.phase2'), 'trigger bossPhase 2 fired');
    check(bossStatus(sim, st) && st.phase === 2 && near(st.shield, 0.1) && st.rage, 'bossStatus: phase 2, shield 0.1, rage');
    rival.shield = 0;   // the energy shield of the mech (not the boss shield) would take the hit first
    const hp = rival.partHp[rival.def.corePart];
    damageMech(sim, rival, rival.def.corePart, 10, -1, rival.x, rival.z, rival.x, 3, rival.z);
    const dealt = hp - rival.partHp[rival.def.corePart];
    check(dealt > 0 && dealt <= 10 * rival.damageScale + 1e-3, 'a hit is scaled by the phase\'s damageScale (armour may take more)', `${dealt.toFixed(2)} of 10, damageScale ${rival.damageScale.toFixed(2)}`);
    kill(sim, rival);
    stepFor(sim, 0.1, notes);
    check(objState(sim, 'duel') === OBJ_STATE.DONE && !bossStatus(sim, st), 'boss down: objective done, no boss status');
    sim.reset();
    check(sim.campaign.bossPhase.every((p) => p === 0) && near(rival.damageScale, g.damageScale) && !rival.bossRage, 'reset: phase 0, the group\'s shield, no rage');
  }
  {
    // a big hit skips a phase: both phases start in order in the same tick, both triggers fire
    const sim = campaignSim(synth(bossScript()));
    const notes = [];
    const rival = unitsOf(sim, 'rival')[0];
    const g = groupOf(sim, 'rival');
    setCore(rival, 0.2);
    stepFor(sim, 0.1, notes);
    const keys = notes.filter((n) => n.kind === NOTICE.RADIO).map((n) => n.key);
    check(sim.campaign.bossPhase[rival.index] === 2 && near(rival.damageScale, g.phases[1].damageScale) && rival.bossRage, 'one big hit: straight to phase 2');
    check(keys.indexOf('campaign.radio.v5.phase1') >= 0 && keys.indexOf('campaign.radio.v5.phase1') < keys.indexOf('campaign.radio.v5.phase2'), 'both triggers fired, phase 1 first');
  }
  {
    // [C101 kowacz-parley] eject: the core keeps the floor (no hit kills him), at the threshold the script destroys the mech
    const script = bossScript({ phases: [{ hp: 0.5, rage: true }, { hp: 0.2, eject: true }],
      triggers: [{ on: { type: 'bossPhase', group: 'rival', phase: 2 }, do: [{ type: 'radio', speaker: 'kowacz', key: 'campaign.radio.v5.kowaczEject' }] }] });
    const sim = campaignSim(synth(script));
    const notes = [];
    const rival = unitsOf(sim, 'rival')[0];
    check(near(rival.minCoreShare, 0.2), 'eject: the core floor = the eject threshold');
    rival.shield = 0;
    damageMech(sim, rival, rival.def.corePart, 1e6, 0, sim.player.x, sim.player.z, rival.x, 3, rival.z);   // the player's hit
    check(rival.alive && near(coreShare(rival), 0.2, 1e-6), 'eject: a huge hit of the player stops at the floor', `core ${(coreShare(rival) * 100).toFixed(1)} %`);
    stepFor(sim, 0.1, notes);
    check(!rival.alive && !rival.offstage && sim.campaign.bossPhase[rival.index] === 2, 'eject: the mech destroyed by the script (phase 2)');
    check(rival.killer !== 0 && (sim.player.stats?.kills ?? 0) === 0, 'eject: the player gets no kill', `killer ${rival.killer}, kills ${sim.player.stats?.kills}`);
    check(said(notes).has('campaign.radio.v5.kowaczEject') && said(notes).has('campaign.radio.v5.phase1'), 'eject: both phase triggers fired');
    check(objState(sim, 'duel') === OBJ_STATE.DONE, 'eject: the boss objective counts him as down');
    sim.reset();
    check(rival.alive && near(rival.minCoreShare, 0.2) && sim.campaign.bossPhase[rival.index] === 0, 'eject: reset brings him back with the floor');
  }
  {
    // the HP share counts too (not only the core): every other part down
    const sim = campaignSim(synth(bossScript()));
    const rival = unitsOf(sim, 'rival')[0];
    for (let pi = 0; pi < rival.def.parts.length; pi++) if (pi !== rival.def.corePart) { rival.hp -= rival.partHp[pi]; rival.partHp[pi] = 0; }
    stepFor(sim, 0.1);
    const share = rival.hp / rival.maxHp;
    check(sim.campaign.bossPhase[rival.index] === (share <= 0.33 ? 2 : share <= 0.66 ? 1 : 0), 'the whole HP share counts as well', `HP ${(share * 100).toFixed(0)} %, phase ${sim.campaign.bossPhase[rival.index]}`);
  }
  {
    // the brain: a raging boss with a badly damaged core never takes cover or retreats; the same boss without rage does
    const states = (phases) => {
      const sim = campaignSim(synth(bossScript({ phases, objectives: [{ id: 'wait', type: 'survive', seconds: 60, text: 'campaign.goal.v5.report', start: true }] })), { brains: true });
      const rival = unitsOf(sim, 'rival')[0];
      const p = sim.player;
      p.x = p.prevX = rival.x; p.z = p.prevZ = rival.z - 40;   // in its sight
      stepFor(sim, 1);
      setCore(rival, 0.2);
      const seen = new Set();
      stepFor(sim, 8, null, (s) => { seen.add(s.brains[rival.index]?.state); });
      return { seen, rage: rival.bossRage };
    };
    const rage = states([{ hp: 0.33, rage: true }]);
    const calm = states([{ hp: 0.33 }]);
    check(rage.rage && !rage.seen.has(AI_STATE.COVER) && !rage.seen.has(AI_STATE.RETREAT), 'raging boss: never COVER / RETREAT', [...rage.seen].join(','));
    info(`the same boss without rage went through brain states ${[...calm.seen].join(',')} (RETREAT = ${AI_STATE.RETREAT}, COVER = ${AI_STATE.COVER})`);
  }

  // ---------------------------------------------------------------- scripts
  section('Missions V1-V5: scripts, sessions, i18n');
  const { catalog } = await loadLoadoutData();
  const campaignData = await loadCampaign({ catalog });
  const index = await json(CAMPAIGN_MISSION.index);
  const order = campaignData.missions.map((m) => m.id);
  check(order.slice(-VENUS.length).join() === VENUS.join(), 'V1-V5 are the last missions of the data (V5 = the finale)', order.slice(-6).join());

  /** A save with the mercenary made and every mission before `id` done; choices[choiceId] = option (else the first) */
  const saveBefore = (id, choices = {}, seed = SEED) => {
    let s = cleanCampaignState({ gender: 'f', portrait: 'merc_f2', seed });
    for (const m of campaignData.missions) {
      if (m.id === id) break;
      const ch = m.choice ? campaignData.choices[m.choice] : null;
      const r = applyMissionResult(s, m.id, { success: true, choice: ch ? (choices[ch.id] ?? ch.options[0].id) : undefined }, campaignData);
      if (!r.ok) throw new Error(`saveBefore(${id}): ${m.id} refused (${r.code ?? r.error ?? 'no code'})`);
      s = r.save;
    }
    return s;
  };

  const scripts = {};
  for (const id of VENUS) {
    check(index.missions.includes(id), `index lists ${id}`);
    const mission = getMission(campaignData, id);
    const raw = await json(CAMPAIGN_MISSION.file.replace('{id}', id));
    const r = cleanMissionScript(raw, { mission, data: campaignData, arena: data.arenas[mission.arena], balance, catalog });
    check(r.ok && r.problems.length === 0, `${id}: script ok (points, groups, briefing, speakers)`, r.problems.join('; '));
    if (r.warnings.length) info(`${id} warnings: ${r.warnings.join('; ')}`);
    // [C101 release] the check plans every if / ifFlag branch (no dead objective in any) - V5: both Kowacz flags
    const deadElsewhere = r.warnings.filter((w) => w.includes('nothing starts it') || w.includes('branches only'));
    check(deadElsewhere.length === 0, `${id}: every difficulty / effect / flag branch can start its objectives`, deadElsewhere.join('; '));
    if (id === 'v5') {
      const br = scriptBranches(raw, modeRules);
      check(!br.capped && br.list.some((b) => b.campaignFlags.kowaczZ4 === 'refused' && b.campaignFlags.kowaczW4 === 'refused')
        && br.list.some((b) => !b.campaignFlags.kowaczZ4 && !b.campaignFlags.kowaczW4), 'v5: the script check covers both Kowacz branches', `${br.list.length} branches`);
      // without the two '!refused' triggers Kolar has no start in the default branch: reported; kowaczDuel (off there) is not
      const cut = JSON.parse(JSON.stringify(raw));
      cut.triggers = cut.triggers.filter((tr) => !(tr.on?.objective === 'sector' && Object.values(tr.ifFlag ?? {}).includes('!refused')));
      const rc = cleanMissionScript(cut, { mission, data: campaignData, balance, catalog });
      check(rc.problems.some((p) => p.startsWith('objective kolar: nothing starts it')) && !rc.problems.some((p) => p.startsWith('objective kowaczDuel')),
        'v5: a dead objective in one flag branch is reported, an objective off in a branch is not', rc.problems.join('; '));
      // [C139] verify-pre-release-mechs 2: the gate hovers spawn apart (gateD sat between the two gateB points)
      const pts = (gid) => raw.groups.find((g) => g.id === gid)?.points ?? [];
      const gap = Math.min(...pts('gateD').flatMap((d) => pts('gateB').map((b) => Math.hypot(d.x - b.x, d.z - b.z))));
      check(gap >= 15, 'v5: the gateD hover spawns at least 15 m from both gateB points', `nearest ${gap.toFixed(1)} m`);
    }
    scripts[id] = { mission, script: r.script };
    const session = buildMissionSession(catalog, { mission, script: r.script, save: saveBefore(id) });
    check(!!session && session.arenaMode === 'campaign', `${id}: arena session built`);
    if (!session) continue;
    const { plan, problems } = planCampaign(modeRules, session.arenaOptions.campaign);
    check(problems.length === 0, `${id}: plan without problems`, problems.join('; '));
    const keys = [...plan.objectives.map((o) => o.text), ...plan.radio.map((l) => l.key)];
    const missing = keys.filter((k) => !(k in cs) || !(k in en));
    check(missing.length === 0, `${id}: every text / radio key in cs and en`, missing.join(', '));
    const genderOnly = Object.keys(cs).filter((k) => k.startsWith(`campaign.radio.${id}.`) && /\.(m|f)$/.test(k) && !(k.replace(/\.(m|f)$/, '') in cs));
    check(genderOnly.length === 0, `${id}: every .m / .f line has its base key`, genderOnly.join(', '));
    const noEn = Object.keys(cs).filter((k) => (k.startsWith(`campaign.radio.${id}.`) || k.startsWith(`campaign.goal.${id}.`)) && !(k in en));
    check(noEn.length === 0, `${id}: every cs key (gendered too) is in en`, noEn.join(', '));
    const noCs = Object.keys(en).filter((k) => (k.startsWith(`campaign.radio.${id}.`) || k.startsWith(`campaign.goal.${id}.`)) && !(k in cs));
    check(noCs.length === 0, `${id}: every en key is in cs`, noCs.join(', '));
    check(plan.unsupported.length === 0, `${id}: nothing unsupported`, plan.unsupported.join(', '));
    check(plan.variant === (mission.variant ?? null), `${id}: variant ${plan.variant ?? 'none'}`);
    const hard = plan.groups.find((g) => g.id === 'hardSquad');
    check(!!hard && hard.count === 0, `${id}: the hard-only group is off on normal`);
    const hardPlan = planCampaign(modeRules, { ...session.arenaOptions.campaign, difficulty: 'hard' }).plan;
    check(hardPlan.groups.find((g) => g.id === 'hardSquad')?.count === 1, `${id}: the hard-only group has 1 unit on hard`);
    const radioSpeakers = plan.radio.map((l) => l.speaker).filter((s) => s !== CAMPAIGN_RADIO.merc && !campaignData.characters[s]);
    check(radioSpeakers.length === 0, `${id}: every radio speaker is a campaign character or the mercenary`, radioSpeakers.join(', '));
  }
  check(['campaign.hud.boss', 'campaign.hud.bossPhase'].every((k) => k in cs && k in en), 'HUD keys campaign.hud.boss / bossPhase in cs and en');
  check(['kill', 'capture'].every((o) => `campaign.choice.kolar.${o}.name` in cs) && 'campaign.choice.kolar.situation' in en, 'choice 5 (kolar) texts present');
  const sessionFor = (id, save) => {
    const s = scripts[id];
    const session = buildMissionSession(catalog, { mission: s.mission, script: s.script, save });
    return { session, balance: mergeBalancePatch(balance, session.arenaOptions.balancePatch) };
  };
  const simFor = (id, save, o = {}) => {
    const { session, balance: b } = sessionFor(id, save);
    return campaignSim(session.arenaOptions, { balance: b, ...o });
  };

  // ---------------------------------------------------------------- cutscenes
  section('Cutscenes v1_intro, v5_outro');
  for (const [cid, arenaId] of CUTSCENES) {
    const res = await loadCutscene(cid, { rootUrl: new URL('../', location.href).href });
    check(!!res.cutscene && res.problems.length === 0, `${cid}.json loads clean`, res.problems.join('; '));
    const c = res.cutscene;
    if (!c) continue;
    const arena = data.arenas[arenaId];
    check(c.arena === arenaId, `${cid}: arena ${arenaId}`);
    const route = bakeCutscene(c, { half: arena.size / 2, samplesPerSecond: 30 });
    const boxes = arena.obstacles.map((o) => ({ minX: o.x - o.w / 2, maxX: o.x + o.w / 2, minY: 0, maxY: o.h, minZ: o.z - o.d / 2, maxZ: o.z + o.d / 2 }));
    const hit = routeHitsObstacle(route, boxes);
    check(hit < 0, `${cid}: path clear of the ${boxes.length} obstacles`, hit >= 0 ? `segment ${hit} at ${(hit / (route.n - 1) * c.seconds).toFixed(1)} s` : '');
    let minY = Infinity;
    for (let i = 0; i < route.n; i++) minY = Math.min(minY, route.pos[i * 3 + 1]);
    check(minY > 1, `${cid}: camera never below the ground`, `${minY.toFixed(1)} m`);
    let inside = true;
    for (let i = 0; i < route.n; i++) if (Math.abs(route.pos[i * 3]) > arena.size / 2 + 60 || Math.abs(route.pos[i * 3 + 2]) > arena.size / 2 + 60) inside = false;
    check(inside, `${cid}: camera stays over the arena`);
    check(c.subtitles.every((s) => s.speaker === CAMPAIGN_RADIO.merc || campaignData.characters[s.speaker]), `${cid}: every speaker known`);
    const missingSub = c.subtitles.map((s) => s.key).filter((k) => !(k in cs) || !(k in en));
    check(missingSub.length === 0, `${cid}: every subtitle key in cs and en`, missingSub.join(', '));
    const sorted = c.subtitles.every((s, i) => i === 0 || s.at >= c.subtitles[i - 1].at);
    check(sorted && c.subtitles.every((s) => s.at < c.seconds), `${cid}: subtitles in order, inside the cutscene`);
  }
  {
    const cut = (id) => planCampaign(modeRules, sessionFor(id, saveBefore(id)).session.arenaOptions.campaign).plan.cutscenes;
    const c1 = cut('v1'), c5 = cut('v5');
    check(c1?.intro === 'v1_intro' && c5?.outro === 'v5_outro', 'the plans name the cutscenes (v1 intro, v5 outro)', `${JSON.stringify(c1)} / ${JSON.stringify(c5)}`);
  }

  // ---------------------------------------------------------------- choices
  section('Choice 3 (archive) changes V1: Tesa helps after "free"');
  {
    const free = saveBefore('v1', { archive: 'free' });
    const hand = saveBefore('v1', { archive: 'hand_over' });
    const tf = effectTotals(effectsFor(free, 'v1')), th = effectTotals(effectsFor(hand, 'v1'));
    info(`v1 effects: free ${JSON.stringify(tf)}, hand_over ${JSON.stringify(th)}`);
    check((tf.ally ?? 0) >= 1 && !(th.ally > 0), 'free: the ally effect reaches V1 (delay 2), hand_over: none');
    const simF = simFor('v1', free), simH = simFor('v1', hand);
    const tesaF = unitsOf(simF, 'tesa'), tesaH = unitsOf(simH, 'tesa');
    check(tesaF.length === 1 && tesaF[0].alive && tesaF[0].team === simF.player.team, 'free: Tesa fights beside the player in V1');
    check(tesaH.length === 0, 'hand_over: no Tesa in V1');
  }

  section('Choice 4 (dral) changes V4 / V5: execute (rolled variant), spare (bossShield)');
  {
    const enemies = (sim) => sim.campaign.plan.groups.filter((g) => g.side === 'enemies').reduce((n, g) => n + g.count, 0);
    const spare = saveBefore('v4', { dral: 'spare' });
    const base4 = enemies(simFor('v4', spare));
    // the variant is rolled from the campaign seed: try seeds until both are seen
    let fewer = null, more = null;
    for (let seed = 1; seed <= VARIANT_SEEDS && !(fewer && more); seed++) {
      const s = saveBefore('v4', { dral: 'execute' }, seed);
      const t = effectTotals(effectsFor(s, 'v4')).enemies ?? 0;
      if (t < 0 && !fewer) fewer = { seed, s, t };
      if (t > 0 && !more) more = { seed, s, t };
    }
    check(!!fewer && !!more, `execute: both variants rolled within ${VARIANT_SEEDS} seeds`, `fewer ${fewer?.seed ?? '-'}, more ${more?.seed ?? '-'}`);
    if (fewer) {
      const n = enemies(simFor('v4', fewer.s));
      check(n < base4, 'execute (calm variant): fewer enemies in V4', `${n} vs ${base4} (effect ${fewer.t})`);
      const s5 = applyMissionResult(fewer.s, 'v4', { success: true }, campaignData).save;
      check(!(effectTotals(effectsFor(s5, 'v5')).enemies), 'execute (calm variant): lasts one mission, nothing in V5');
    }
    if (more) {
      const n = enemies(simFor('v4', more.s));
      check(n > base4, 'execute (revenge variant): more enemies in V4', `${n} vs ${base4} (effect ${more.t})`);
      const s5 = applyMissionResult(more.s, 'v4', { success: true }, campaignData).save;
      const t5 = effectTotals(effectsFor(s5, 'v5'));
      check((t5.enemies ?? 0) > 0, 'execute (revenge variant): more enemies in V5 too', JSON.stringify(t5));
      check(enemies(simFor('v5', s5)) > enemies(simFor('v5', applyMissionResult(spare, 'v4', { success: true }, campaignData).save)), 'execute (revenge variant): V5 has more enemies than spare');
    }
    // spare: Kolar's shield halved in V5
    const spare5 = applyMissionResult(spare, 'v4', { success: true }, campaignData).save;
    check((effectTotals(effectsFor(spare5, 'v5')).bossShield ?? 0) === -1 && !(effectTotals(effectsFor(spare, 'v4')).bossShield), 'spare: bossShield -1 in V5 (delay 1), not in V4');
    const exec5 = applyMissionResult(fewer?.s ?? saveBefore('v4', { dral: 'execute' }), 'v4', { success: true }, campaignData).save;
    const kS = groupOf(simFor('v5', spare5), 'kolar'), kE = groupOf(simFor('v5', exec5), 'kolar');
    check(near(kE.shieldShare, 0.4) && near(kS.shieldShare, 0.2), 'Kolar\'s shield: 0.4 after execute, 0.2 after spare', `${kE.shieldShare} / ${kS.shieldShare}`);
    check(kS.phases[0].shield < kE.phases[0].shield && kS.damageScale > kE.damageScale, 'spare: the phases\' shields halved as well');
  }

  // [C101 kowacz-parley] the save after Z4 / W4 with these parley flags
  const withFlags = (save, flags) => cleanCampaignState({ ...save, flags: { ...flags } });
  section('Kowacz in V5 by the parley flags (Z4, W4)');
  {
    const cases = [
      ['no flags', {}, false],
      ['spared both', { kowaczZ4: 'spared', kowaczW4: 'spared' }, false],
      ['refused Z4 only', { kowaczZ4: 'refused', kowaczW4: 'spared' }, false],
      ['refused W4 only', { kowaczZ4: 'spared', kowaczW4: 'refused' }, false],
      ['refused Z4, W4 missing', { kowaczZ4: 'refused' }, false],
      ['refused both', { ...GRUDGE }, true],
    ];
    for (const [label, flags, fight] of cases) {
      const save = withFlags(saveBefore('v5'), flags);
      check(JSON.stringify(save.flags ?? {}) === JSON.stringify(flags), `${label}: the save keeps the flags`);
      const plan = planCampaign(modeRules, sessionFor('v5', save).session.arenaOptions.campaign).plan;
      const g = plan.groups.find((x) => x.id === 'kowacz');
      const duel = plan.objectives.find((o) => o.id === 'kowaczDuel');
      check(g && g.count === (fight ? 1 : 0) && duel && duel.enabled === fight, `${label}: Kowacz ${fight ? 'fights' : 'does not come'} in V5`, `count ${g?.count}, duel ${duel?.enabled}`);
      check(plan.cutscenes.outro === (fight ? 'v5_outro_grudge' : 'v5_outro'), `${label}: outro ${fight ? 'grudge' : 'gratitude'}`, plan.cutscenes.outro);
      if (fight) check(g.boss && !g.parley && g.phases.some((p) => p.eject) && g.shieldShare > W4_KOWACZ_PLUS_SHIELD,
        `${label}: a boss without parley, ejects, a stronger shield than his stronger W4 mech`, `shield ${g.shieldShare}`);
    }
  }

  // ---------------------------------------------------------------- robotic passes
  /** Robot: stands at the focused objective's zone (reach) / keeps where it is, every enemy (not protected) removed */
  const marker = { x: 0, z: 0, r: 0 };
  /** [C101 QA] dwell = s an objective with a zone is active before the robot stands there; from = no kills before this
   *  mission time (the intro chatter is bound to the first stage: a robot that ends it at once skips those lines) */
  const robot = (keep = null, { dwell = 0, from = 0 } = {}) => (s) => {
    const p = s.player;
    const i = focusObjective(s);
    const o = i >= 0 ? s.campaign.plan.objectives[i] : null;
    if (o && o.zone >= 0 && o.type === OBJ.REACH && s.campaign.objTime[i] >= dwell && objectiveMarker(s, i, marker)) { p.x = p.prevX = marker.x; p.z = p.prevZ = marker.z; }
    if (s.campaign.time < from) return;
    for (let k = 1; k < s.mechs.length; k++) {
      const m = s.mechs[k];
      if (m.alive && m.team !== p.team && !m.neutral && !m.invulnerable && (!keep || !keep(m))) kill(s, m);
    }
    if (s.vehicles) for (const v of s.vehicles.list) if (v.alive && v.team !== p.team && !v.neutral && !v.invulnerable) wreck(s, v);
  };
  const won = (sim, id) => check(sim.result === RESULT.WIN, `${id} won`, sim.result === RESULT.WIN ? `${sim.campaign.time.toFixed(0)} s` : `reason "${sim.campaign.reason}"`);
  const heard = (keys, id, list) => { for (const k of list) check(keys.has(`campaign.radio.${id}.${k}`), `${id} radio ${k} said`); };
  const times = {};   // [C101 QA] robotic mission times: V5 (the finale) must be the longest

  section('V1 played by a robotic player (with and without Tesa)');
  for (const archive of ['free', 'hand_over']) {
    const sim = simFor('v1', saveBefore('v1', { archive }), { seed: 11 });
    const notes = [];
    stepFor(sim, sim.campaign.plan.timeLimit + 5, notes, robot());
    won(sim, `v1 (${archive})`);
    times.v1 = Math.max(times.v1 ?? 0, sim.campaign.time);
    check(sim.campaign.time >= 200, `v1 (${archive}): lasts the hold at least`, `${sim.campaign.time.toFixed(0)} s`);
    const keys = said(notes);
    heard(keys, 'v1', ['hello', 'merc', 'waveA', 'waveB', 'hovers', 'clear', 'verdict', 'mercDone']);
    if (archive === 'free') { heard(keys, 'v1', ['tesa', 'tesaHovers']); check(!keys.has('campaign.radio.v1.alone'), 'v1 free: no "alone" line'); }
    else { heard(keys, 'v1', ['alone']); check(!keys.has('campaign.radio.v1.tesa') && !keys.has('campaign.radio.v1.tesaHovers'), 'v1 hand_over: no Tesa lines'); }
  }

  section('V2 played by a robotic player (follows the convoy)');
  {
    const sim = simFor('v2', saveBefore('v2'), { seed: 12 });
    const notes = [];
    const trucks = unitsOf(sim, 'trucks');
    check(trucks.length === 3 && sim.campaign.plan.variant === 'night', 'v2: three trucks, night');
    const base = robot();
    stepFor(sim, sim.campaign.plan.timeLimit + 5, notes, (s) => {
      base(s);
      const p = s.player;
      let rear = null;
      for (const t of trucks) if (t.alive && (!rear || t.routeIndex < rear.routeIndex)) rear = t;
      if (rear && objState(s, 'convoy') === OBJ_STATE.ACTIVE) { p.x = p.prevX = rear.x + Math.sin(rear.yaw) * 14; p.z = p.prevZ = rear.z + Math.cos(rear.yaw) * 14; }
    });
    won(sim, 'v2');
    times.v2 = sim.campaign.time;
    // [C101 QA] the trucks drive there themselves (only the player is placed): all three alive and inside the field zone
    const field = sim.campaign.plan.zones.find((z) => z.id === 'field');
    const inField = (u) => Math.hypot(u.x - field.x, u.z - field.z) <= field.r;
    check(trucks.every((t) => t.alive && inField(t)), 'v2: all three trucks arrived in the field (no teleport)',
      trucks.map((t) => `(${t.x.toFixed(0)}, ${t.z.toFixed(0)}) ${Math.hypot(t.x - field.x, t.z - field.z).toFixed(0)} m`).join(', '));
    const tank = unitsOf(sim, 'tanks')[0];
    check(!tank || tank.alive, 'v2: the allied tank lives to the end');
    if (tank) {
      const route = sim.campaign.plan.routes.find?.((r) => r.id === 'data');
      const end = route?.points?.[route.points.length - 1] ?? { x: 168, z: -190 };
      check(Math.hypot(tank.x - end.x, tank.z - end.z) > 20, 'v2: the tank parks off the trucks\' end point', `${Math.hypot(tank.x - end.x, tank.z - end.z).toFixed(0)} m`);
    }
    heard(said(notes), 'v2', ['hello', 'selene', 'merc', 'waveA', 'waveB', 'waveC', 'done', 'mercDone']);
  }

  section('V3 played by a robotic player (Dral and the buyers untouched)');
  {
    const sim = simFor('v3', saveBefore('v3'), { seed: 13 });
    const notes = [];
    const dral = unitsOf(sim, 'dralTruck')[0];
    const buyers = unitsOf(sim, 'buyers');
    check(!!dral && dral.invulnerable && buyers.length === 2 && buyers.every((b) => b.neutral && b.invulnerable), 'v3: Dral protected, buyers neutral and protected');
    // walks in after the intro lines: [C133 QA] the dwell follows the data (C114 moved the approach chatter to 12 / 19 s,
    // a fixed dwell of 15 s ended the stage before `merc` and skipped it): 1 s after the last timed line of stage approach
    const plan = sim.campaign.plan;
    const approach = plan.objectives.findIndex((x) => x.id === 'approach');
    let lastLine = 0;
    for (const t of plan.triggers) {
      if (t.on === TRIG.TIME && t.actions.some((a) => a.type === ACT.RADIO && a.stage === approach)) lastLine = Math.max(lastLine, t.s + t.delay);
    }
    stepFor(sim, plan.timeLimit + 5, notes, robot(null, { dwell: lastLine + 1 }));
    won(sim, 'v3');
    check(dral.alive && buyers.every((b) => b.alive), 'v3: Dral and the buyers still stand (choice 4 comes after)');
    heard(said(notes), 'v3', ['hello', 'merc', 'rules', 'dralSees', 'mercRaid', 'reserve', 'tank', 'dralBeg', 'mercFace', 'mionChoice']);
    const o = notes.filter((n) => n.kind === NOTICE.RADIO).map((n) => n.key);
    check(o.indexOf('campaign.radio.v3.rules') < o.indexOf('campaign.radio.v3.merc') && o.indexOf('campaign.radio.v3.merc') < o.indexOf('campaign.radio.v3.dralSees'),
      'v3: rules, the mercenary, then Dral sees him');
  }
  {
    // [C101 QA] a player who rushes the yard: the approach stage's chatter is outdated and skipped, never said late
    const sim = simFor('v3', saveBefore('v3'), { seed: 13 });
    const notes = [];
    stepFor(sim, sim.campaign.plan.timeLimit + 5, notes, robot());
    won(sim, 'v3 (rushed)');
    const keys = said(notes);
    check(!keys.has('campaign.radio.v3.rules') && !keys.has('campaign.radio.v3.merc'), 'v3 rushed: the approach chatter (stage approach) skipped');
    check(keys.has('campaign.radio.v3.dralSees') && keys.has('campaign.radio.v3.mionChoice'), 'v3 rushed: the stage lines still said');
  }

  section('V4 played by a robotic player (aircraft shot down at once)');
  {
    const sim = simFor('v4', saveBefore('v4', { dral: 'spare' }), { seed: 14 });
    const notes = [];
    stepFor(sim, sim.campaign.plan.timeLimit + 5, notes, robot());
    won(sim, 'v4');
    times.v4 = sim.campaign.time;
    check(objState(sim, 'mastHp') !== OBJ_STATE.FAILED, 'v4: the mast stands');
    check(sim.campaign.time >= 220, 'v4: lasts the hold at least', `${sim.campaign.time.toFixed(0)} s`);
    heard(said(notes), 'v4', ['hello', 'selene', 'merc', 'waveA', 'waveB', 'jets', 'seleneHalf', 'waveC', 'bomber', 'bomberDown', 'clear', 'broadcast', 'mercDone']);
  }

  for (const grudge of [false, true]) {
  section(`V5 played by a robotic player (Kolar worn down through his phases)${grudge ? ' - Kowacz refused in Z4 and W4' : ''}`);
  {
    const sim = simFor('v5', grudge ? withFlags(saveBefore('v5'), GRUDGE) : saveBefore('v5'), { seed: 15 });
    const notes = [];
    const g = groupOf(sim, 'kolar');
    const kolar = unitsOf(sim, 'kolar')[0];
    const kow = unitsOf(sim, 'kowacz')[0] ?? null;
    check(!!kolar && kolar.offstage && g.boss && g.phases.length === 2, 'v5: Kolar waits offstage, a boss with 2 phases');
    check(grudge ? !!kow && kow.offstage : kow === null, grudge ? 'v5: Kowacz waits offstage' : 'v5: no Kowacz');
    // the intro chatter (stage outer) first; [C101 release] dwell = the walk to the gate and into the sector (~200 m each)
    const base = robot((m) => m === kolar || m === kow, { from: 20, dwell: V5_WALK_SECONDS });
    let kowLived = true;
    let kolarEarly = false;   // [C101 release] Kolar / his objective before the sector is done (VADA 1)
    const duelIndex = sim.campaign.plan.objectives.findIndex((x) => x.id === 'kowaczDuel');
    const hitKowacz = (s) => {   // the player's own hits (attacker 0): far past his HP, the floor holds until the eject
      if (!kow || !kow.alive || kow.offstage) return;
      if (s.campaign.objTime[duelIndex] < KOWACZ_FIGHT_SECONDS) return;   // a real duel lasts: his and the merc's lines first
      kow.shield = 0;
      for (let pi = 0; pi < kow.def.parts.length && kow.alive; pi++) if (kow.partHp[pi] > 0) damageMech(s, kow, pi, kow.partHp[pi] + 1000, 0, s.player.x, s.player.z, kow.x, kow.def.parts[pi].cy, kow.z);
      if (!kow.alive) kowLived = false;   // a hit killed him (the eject comes in stepBoss, not here)
    };
    let next = 0, phase1At = -1, phase2At = -1, rageSeen = false;
    const st = { hp: 0, phase: 0, phases: 0, shield: 0, rage: false, character: null, group: -1 };
    let statusOk = false;
    stepFor(sim, sim.campaign.plan.timeLimit + 5, notes, (s) => {
      base(s);
      hitKowacz(s);
      if (objState(s, 'sector') !== OBJ_STATE.DONE && (!kolar.offstage || objState(s, 'kolar') !== OBJ_STATE.IDLE
        || unitsOf(s, 'kolarGuard').some((m) => !m.offstage))) kolarEarly = true;
      if (grudge && objState(s, 'kowaczDuel') !== OBJ_STATE.DONE && (!kolar.offstage || objState(s, 'kolar') !== OBJ_STATE.IDLE)) kolarEarly = true;
      if (!kolar.alive || kolar.offstage) return;
      const ph = s.campaign.bossPhase[kolar.index];
      if (ph >= 1 && phase1At < 0) phase1At = s.campaign.time;
      if (ph >= 2 && phase2At < 0) phase2At = s.campaign.time;
      if (kolar.bossRage) rageSeen = true;
      if (!statusOk && bossStatus(s, st) && st.character === 'kolar' && st.phases === 3) statusOk = true;
      if (s.campaign.time < next) return;
      next = s.campaign.time + BOSS_HIT_SECONDS;
      const core = kolar.def.corePart;
      damageMech(s, kolar, core, kolar.def.parts[core].hp * BOSS_HIT_SHARE, -1, kolar.x, kolar.z, kolar.x, kolar.def.parts[core].cy, kolar.z);
    });
    won(sim, 'v5');
    check(!kolarEarly, grudge ? 'v5: Kolar (and his objective, his guard) offstage until the sector and the Kowacz duel are done'
      : 'v5: Kolar (and his objective, his guard) offstage until the sector is done');
    // the robot walks nowhere (it waits V5_WALK_SECONDS in each reach zone instead): compare with the hold missions; V2 is bound by the convoy's pace
    const longest = Math.max(times.v1 ?? 0, times.v4 ?? 0);
    check(sim.campaign.time > longest, 'v5 (the finale) takes the robot longer than the hold missions V1, V4', `${sim.campaign.time.toFixed(0)} s vs ${longest.toFixed(0)} s`);
    info(`robot times: V1 ${times.v1?.toFixed(0)} s, V2 ${times.v2?.toFixed(0)} s (convoy pace), V4 ${times.v4?.toFixed(0)} s, V5 ${sim.campaign.time.toFixed(0)} s (no walking: real play adds the approach, the walk to the gate and into the sector)`);
    check(objState(sim, 'breach') === OBJ_STATE.DONE && objState(sim, 'breachClear') === OBJ_STATE.DONE, 'v5: the gate held and cleared');
    check(phase1At > 0 && phase2At > phase1At, 'v5: Kolar went through phase 1, then phase 2', `${phase1At.toFixed(0)} s / ${phase2At.toFixed(0)} s`);
    check(rageSeen && statusOk, 'v5: rage in the last phase, the HUD status shows Kolar');
    check(!kolar.alive && !kolar.offstage, 'v5: Kolar is down (killed or captured is choice 5, after the outro)');
    check(unitsOf(sim, 'pylonGuard').length > 0 && sim.campaign.spawned[sim.campaign.plan.groups.indexOf(groupOf(sim, 'pylonGuard'))] === 1, 'v5: phase 1 brought the pylon guard');
    const keys = said(notes);
    heard(keys, 'v5', ['hello', 'selene', 'merc', 'outerDown', 'gateHold', 'mercGate', 'gateHovers', 'gateWest', 'gateHeavy', 'gateOpen', 'kolarHello', 'mercKolar', 'phase1', 'phase1Mion', 'phase2', 'phase2Merc', 'kolarDown', 'protector', 'mercEnd']);
    const o = notes.filter((n) => n.kind === NOTICE.RADIO).map((n) => n.key);
    check(o.indexOf('campaign.radio.v5.phase1') < o.indexOf('campaign.radio.v5.phase2') && o.indexOf('campaign.radio.v5.phase2') < o.indexOf('campaign.radio.v5.kolarDown'), 'v5: phase lines in order, before "Kolar down"');
    if (grudge) {
      heard(keys, 'v5', ['kowaczHello', 'mercKowacz', 'kowaczRage', 'kowaczEject']);
      check(kowLived && !kow.alive && !kow.offstage && sim.campaign.bossPhase[kow.index] === 2 && kow.killer !== 0, 'v5: Kowacz ejected (script), never killed by the player',
        `killer ${kow.killer}, phase ${sim.campaign.bossPhase[kow.index]}`);
      check(objState(sim, 'kowaczDuel') === OBJ_STATE.DONE, 'v5: the Kowacz duel done');
      check(o.indexOf('campaign.radio.v5.kowaczEject') >= 0 && o.indexOf('campaign.radio.v5.kowaczEject') < o.indexOf('campaign.radio.v5.kolarHello'), 'v5: Kowacz before Kolar');
    } else {
      check(['kowaczHello', 'mercKowacz', 'kowaczRage', 'kowaczEject'].every((k) => !keys.has(`campaign.radio.v5.${k}`)), 'v5: no Kowacz lines');
      check(objState(sim, 'kowaczDuel') === OBJ_STATE.IDLE, 'v5: the Kowacz duel never starts');
    }
  }
  }

  // ---------------------------------------------------------------- ending
  section('The end of the campaign (choice 5, ending, finale reward, achievement)');
  const ach = cleanAchievements(await loadAchievementData({ fresh: true }));
  for (const [kolar, ending] of [['kill', 'stay'], ['capture', 'fly']]) {
    const before = saveBefore('v5');
    check(!before.ending && !before.rewards.includes('npc_kowacz'), `${kolar}/${ending}: before V5 no ending, no npc_kowacz`);
    const r = applyMissionResult(before, 'v5', { success: true, choice: kolar, ending }, campaignData);
    check(r.ok, `${kolar}/${ending}: V5 result accepted`);
    if (!r.ok) continue;
    check(r.save.ending === ending && r.save.choices.kolar === kolar, `${kolar}/${ending}: the save keeps the ending and choice 5`);
    check(r.events.finished && r.events.rewards.includes('npc_kowacz') && r.save.rewards.includes('npc_kowacz'), `${kolar}/${ending}: campaign finished, npc_kowacz given`);
    check(r.save.chapters.includes('venus') && r.save.rewards.includes('npc_mion'), `${kolar}/${ending}: chapter venus done, npc_mion given`);
    const u = syncFromProfile({ unlocked: {}, counters: {} }, ach, { pilots: { slots: [] }, campaign: { chapters: r.save.chapters } });
    check(u.unlocked.includes('campaign_finale'), `${kolar}/${ending}: campaign_finale unlocked`, u.unlocked.join());
  }
  {
    const before = saveBefore('v5');
    check(!applyMissionResult(before, 'v5', { success: true, choice: 'kill', ending: 'nowhere' }, campaignData).ok, 'an unknown ending is refused');
    check(!applyMissionResult(before, 'v5', { success: true, choice: 'pardon', ending: 'stay' }, campaignData).ok, 'an unknown choice 5 option is refused');
    const noEnd = applyMissionResult(before, 'v5', { success: true, choice: 'kill' }, campaignData);
    check(noEnd.ok && !noEnd.save.ending && noEnd.events.finished, 'without an ending the campaign still finishes (the ending can be set later)');
  }
  {
    // the ending hook (missionHooks.js): registered screen, unknown id, failing screen, no ending in the data
    const ctx = { data: campaignData, save: saveBefore('v5') };
    setCampaignHooks({ onEnding: async () => 'fly' });
    check(await missionEnding(ctx) === 'fly', 'ending hook: the option the screen returns');
    setCampaignHooks({ onEnding: async () => 'moon' });
    check(await missionEnding(ctx) === campaignData.ending.options[0], 'ending hook: an unknown option = the first one');
    setCampaignHooks({ onEnding: async () => { throw new Error('test'); } });
    check(await missionEnding(ctx) === campaignData.ending.options[0], 'ending hook: a failing screen = the first one');
    setCampaignHooks({ onEnding: async () => 'fly' });
    check(await missionEnding({ data: { ...campaignData, ending: null }, save: ctx.save }) === null, 'no ending in the data = null');
    setCampaignHooks({ onEnding: null });
    check(campaignData.ending.options.join() === 'stay,fly', 'the data\'s ending options: stay, fly');
  }

  // ---------------------------------------------------------------- determinism, APIs
  section('Determinism');
  for (const id of ['v1', 'v5']) {
    const a = simFor(id, saveBefore(id), { seed: 7, brains: true, autoPlayer: true });
    const b = simFor(id, saveBefore(id), { seed: 7, brains: true, autoPlayer: true });
    let same = true;
    for (let i = 1; i <= DETERMINISM_TICKS && same; i++) {
      a.step(null); b.step(null);
      if (i % HASH_EVERY === 0) same = a.stateHash() === b.stateHash();
    }
    check(same, `${id} twice, same seed: same state hash over ${DETERMINISM_TICKS} ticks`);
  }
  {
    // the boss phase is part of the hash
    const a = campaignSim(synth(bossScript())), b = campaignSim(synth(bossScript()));
    const ra = unitsOf(a, 'rival')[0];
    setCore(ra, 0.6);
    a.campaign.bossPhase[ra.index] = 1;
    const rb = unitsOf(b, 'rival')[0];
    setCore(rb, 0.6);
    check(a.stateHash() !== b.stateHash(), 'the boss phase changes the state hash');
  }

  section('Forbidden APIs in the new simulation files');
  for (const f of NEW_SIM_FILES) {
    const src = await (await fetch(new URL(`../src/${f}`, import.meta.url))).text();
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    const m = code.match(FORBIDDEN);
    check(!m, `src/${f} uses no forbidden API`, m ? `found "${m[0]}"` : '');
    check(!/\bnew\s+|\[\s*\]|=>\s*\{/.test(code.slice(code.indexOf('export function stepBoss'), code.indexOf('export function bossPhaseReached'))), `src/${f}: stepBoss allocates nothing`);
  }

  log(failures ? `\n<span class="bad">${failures} check(s) failed</span>` : '\n<span class="ok">all checks passed</span>');
}

main().catch((err) => { console.error(err); log(`<span class="bad">ERROR</span> ${err?.stack || err}`); });
