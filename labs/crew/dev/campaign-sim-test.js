// STEEL MEN: Crew - checks of block C92 (campaign mode of the simulation): src/sim/campaignPlan.js (plan from a script),
// src/sim/campaign.js (objectives, triggers, spawns, win / loss), src/sim/sides.js (neutral sides, protected units), the start
// conditions, the variant's AI sight, determinism; the mission scripts data/campaign/missions/p2.json and r1.json against the
// campaign data, arenas, balance and part catalog (src/campaign/mission.js), their arena sessions (missionSession.js) and a run
// of each to the end. Open dev/campaign-sim-test.html through the local server (port 8090). Nothing is saved.
import { ArenaSim, RESULT } from '../src/sim/ArenaSim.js';
import { createCommand } from '../src/sim/mech.js';
import { damageMech } from '../src/sim/damage.js';
import { resolveMatch } from '../src/sim/match.js';
import { mayTarget } from '../src/sim/sides.js';
import { planCampaign, FAIL, OBJ } from '../src/sim/campaignPlan.js';
import { computeCampaignDifficulty, scaledCount } from '../src/sim/campaignDifficulty.js';   // [C96]
import { OBJ_STATE, NOTICE, focusObjective, objectiveMarker, objectiveProgress } from '../src/sim/campaign.js';
import { createBrain } from '../src/ai/MechBrain.js';
import { ARENA_RULES } from '../src/config.js';
import { CAMPAIGN_DIFFICULTY, CAMPAIGN_MISSION } from '../src/config/campaign.js';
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
const NEW_SIM_FILES = ['sim/campaign.js', 'sim/campaignPlan.js', 'sim/sides.js', 'sim/campaignDifficulty.js'];   // [C96] + difficulty
const DETERMINISM_TICKS = 1200;
const HASH_EVERY = 300;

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
const data = { balance: null, duel: null, red_mine: null };

/** A campaign simulation of a script (balance mech ids only) */
function campaignSim(script, { effects = {}, conditions = [], variant = null, seed = 1, brains = false, autoPlayer = false,
  balance = data.balance, options = null } = {}) {
  const arena = data[script.arena];
  const opts = options ?? { arena: script.arena, playerMech: 'standard', campaign: { mission: script.id, script, effects, conditions, variant } };
  const match = resolveMatch(balance, CAMPAIGN_MISSION.mode, opts);
  return new ArenaSim({ balance, arena, match, rules, seed, createBrain: brains ? createBrain : null, autoPlayer });
}

const idle = createCommand();
/** Steps s seconds (idle player); every notice of sim.campaign.out is collected */
function stepFor(sim, s, notes = null) {
  const n = Math.ceil(s * sim.hz);
  for (let i = 0; i < n; i++) {
    sim.step(idle);
    if (notes && sim.campaign) for (let k = 0; k < sim.campaign.outCount; k++) notes.push(sim.campaign.out[k]);
  }
}
function teleport(m, x, z) { m.x = x; m.z = z; m.prevX = x; m.prevZ = z; }
/** Destroys a mech outright (no shooter); false when it stays up (a protected unit, a core floor) */
function kill(sim, m) {
  for (let n = 0; n < 40 && m.alive; n++) {
    m.shield = 0;
    for (let pi = 0; pi < m.def.parts.length && m.alive; pi++) {
      if (m.partHp[pi] > 0) damageMech(sim, m, pi, m.partHp[pi] + 1000, -1, m.x, m.z, m.x, m.def.parts[pi].cy, m.z);
    }
    if (n > 3) break;
  }
  return !m.alive;
}
const unitsOf = (sim, gid) => {
  const g = sim.campaign.plan.groups.find((x) => x.id === gid);
  return g ? sim.mechs.slice(g.first, g.first + g.count) : [];
};
const objState = (sim, id) => sim.campaign.obj[sim.campaign.plan.objectives.findIndex((o) => o.id === id)];

/** The synthetic script of the duel arena (balance mechs) */
const testScript = () => ({
  version: 1, id: 't1', arena: 'duel', difficulty: 'medium', player: { x: 0, z: 95 },
  zones: { a: { x: 0, z: 70, r: 6 }, box: { x: 40, z: 0, w: 10, d: 10 } },
  groups: [
    { id: 'e1', side: 'enemies', mech: 'gunner', count: 1, effect: 'enemies', spawn: 'start', ai: false,
      points: [{ x: -30, z: -60 }, { x: 30, z: -60 }, { x: 0, z: -80 }] },
    { id: 'w2', side: 'enemies', mech: 'gunner', count: 1, spawn: 'trigger', ai: false, points: [{ x: 0, z: -90 }] },
    { id: 'neu', side: 'neutral', mech: 'gunner', count: 1, spawn: 'start', ai: false, points: [{ x: 70, z: 60 }] },
    { id: 'vip', side: 'allies', mech: 'standard', count: 1, protected: true, spawn: 'start', ai: false, points: [{ x: -70, z: 60 }] },
    { id: 'opt', side: 'enemies', mech: 'gunner', count: 1, if: 'calm', points: [{ x: 80, z: -80 }] },
    { id: 'veh', side: 'enemies', kind: 'vehicle', mech: 'gunner', count: 1, points: [{ x: 80, z: 80 }] },
  ],
  objectives: [
    { id: 'go', type: 'reach', zone: 'a', text: 'campaign.goal.p2.walk', start: true, next: ['kill'] },
    { id: 'kill', type: 'destroy', groups: ['e1', 'w2'], text: 'campaign.goal.p2.aim' },
    { id: 'bad', type: 'reach', text: 'campaign.goal.p2.sprint' },
  ],
  triggers: [
    { on: { type: 'time', s: 1 }, do: [{ type: 'radio', speaker: 'kowacz', key: 'campaign.radio.p2.hello' }] },
    { on: { type: 'objectiveDone', objective: 'go' }, delay: 2, do: [{ type: 'spawn', group: 'w2' }] },
  ],
});

async function main() {
  [data.balance, data.duel, data.red_mine] = await Promise.all([json('data/balance.json'), json('data/arenas/duel.json'), json('data/arenas/red_mine.json')]);
  const modeRules = data.balance.modes.campaign;
  check(!!modeRules && modeRules.format === 'campaign', 'balance.modes.campaign exists with format campaign');

  section('Plan (campaignPlan.js)');
  {
    const { plan, problems } = planCampaign(modeRules, { mission: 't1', script: testScript(), effects: { enemies: 1, tanks: 1 } },
      (id) => Object.hasOwn(data.balance.mechs, id));
    const g = (id) => plan.groups.find((x) => x.id === id);
    check(g('e1').count === 2, 'effect enemies +1 adds a unit', `count ${g('e1').count}`);
    check(g('opt').count === 0, 'a group with if: calm is off without the flag');
    check(plan.unsupported.includes('vehicle:veh') && plan.unsupported.includes('tanks'), 'vehicles / tanks reported unsupported', plan.unsupported.join(', '));
    const bad = plan.objectives.find((o) => o.id === 'bad');
    check(bad && !bad.enabled && problems.some((p) => p.includes('bad') && p.includes('zone')), 'a broken objective is switched off and reported');
    check(g('neu').team === 2 && g('neu').neutral, 'a neutral group gets team 2');
    check(plan.units.length === 5, 'units = 2 + 1 + 1 + 1 (opt 0, vehicle 0)', String(plan.units.length));
    const big = planCampaign(modeRules, { script: testScript(), effects: { enemies: 9 } }).plan;
    check(big.groups.find((x) => x.id === 'e1').count === 3, 'a count is bounded by the group\'s points');
    check(planCampaign(modeRules, { script: { objectives: [] } }).plan === null, 'a script without objectives gives no plan');
  }

  section('[C96] Difficulty levers (campaignDifficulty.js, campaignPlan.js)');
  {
    const dr = modeRules.difficultyRules;
    check(!!dr && Object.keys(dr.choices).join() === CAMPAIGN_DIFFICULTY.ids.join() && dr.default === CAMPAIGN_DIFFICULTY.default, 'balance difficultyRules choices = CAMPAIGN_DIFFICULTY.ids (easy / normal / hard), default normal');
    check(dr.aiLevels.every((l) => Object.hasOwn(data.balance.ai.difficulty, l)), 'aiLevels = balance ai.difficulty ids', dr.aiLevels.join());
    const c = (choice, chapter = 'mars', override = null) => computeCampaignDifficulty(dr, { choice, chapter, override, baseAi: modeRules.difficulty });
    check(JSON.stringify(c('hard', 'venus')) === JSON.stringify(c('hard', 'venus')) && Object.isFrozen(c('hard')), 'pure: the same input, the same frozen result');
    const n = c('normal');
    check(dr.levers.every((l) => n[l] === 1) && n.ai === 'medium' && n.choice === 'normal', 'normal on Mars (profile 1): every lever 1, AI medium');
    const h = c('hard');
    check(h.enemyCount === 1.3 && h.playerDamage === 1.25 && h.bossHp === 1.25 && h.holdTimer === 1.15 && h.deadline === 0.9 && h.ai === 'hard', 'hard on Mars = the hard choice', JSON.stringify(h));
    const e = c('easy');
    check(e.enemyCount === 0.75 && e.deadline === 1.25 && e.ai === 'easy', 'easy on Mars = the easy choice, AI easy');
    const hv = c('hard', 'venus');
    check(hv.enemyCount === 1.495 && hv.playerDamage === 1.375 && hv.deadline === 0.855, 'profile: hard x Venus multiplies', JSON.stringify(hv));
    check(c('normal', 'earth').enemyCount === 0.9 && c('normal', 'venus').enemyCount === 1.15, 'profiles: Earth easier, Venus harder');
    const pro = c('hard', 'prologue', 'easy');
    check(pro.fixed && dr.levers.every((l) => pro[l] === 1) && pro.ai === 'easy' && pro.choice === 'hard', 'prologue (fixed): the choice changes nothing, the script\'s AI stays');
    const ov = c('hard', 'mars', { enemyCount: 0.5, ai: 'easy' });
    check(ov.enemyCount === 0.65 && ov.ai === 'medium', 'override object: x lever, ai = base level moved by the choice (easy + 1 = medium)');
    check(c('hard', 'mars', 'hard').ai === 'hard' && c('easy', 'mars', 'easy').ai === 'easy', 'the AI level stays inside aiLevels');
    check(c('insane').choice === 'normal' && c(null).choice === 'normal', 'unknown / no choice = normal');
    check(computeCampaignDifficulty(null, { choice: 'hard', baseAi: 'medium' }).enemyCount === 1 && computeCampaignDifficulty(null, { baseAi: 'medium' }).ai === 'medium', 'no rules: every lever 1, the base AI');
    check(scaledCount(0, 2) === 0 && scaledCount(1, 0.5) === 1 && scaledCount(2, 1.3) === 3 && scaledCount(4, 0.75) === 3, 'scaledCount: round, at least 1, 0 stays 0');

    // the plan: enemy counts (allies / neutrals untouched), AI level, time limit, hold seconds, boss
    const script = { ...testScript(), timeLimit: 600 };
    script.groups = [...script.groups, { id: 'boss', side: 'enemies', mech: 'gunner', count: 1, boss: true, shield: 0.5, spawn: 'trigger', points: [{ x: -80, z: -80 }] }];
    script.objectives = [...script.objectives, { id: 'hold', type: 'survive', seconds: 100, text: 'campaign.goal.p2.call' }];
    const mechOk = (id) => Object.hasOwn(data.balance.mechs, id);
    const planOf = (difficulty, chapter = 'mars') => planCampaign(modeRules, { mission: 't1', script, effects: { enemies: 1 }, difficulty, chapter }, mechOk).plan;
    const pn = planOf('normal'), ph = planOf('hard'), pe = planOf('easy');
    const gc = (p, id) => p.groups.find((x) => x.id === id).count;
    check(gc(pn, 'e1') === 2 && gc(ph, 'e1') === 3 && gc(pe, 'e1') === 2, 'enemy group (2 after the effect): normal 2, hard 3 (2.6), easy 2 (1.5)');
    check(gc(ph, 'neu') === 1 && gc(ph, 'vip') === 1, 'neutral / allied groups never change');
    check(pn.difficulty === 'medium' && ph.difficulty === 'hard' && pe.difficulty === 'easy', 'plan.difficulty = the AI level (medium / hard / easy)');
    check(pn.timeLimit === 600 && Math.abs(ph.timeLimit - 540) < 1e-9 && pe.timeLimit === 750, 'time limit x deadline (600 / 540 / 750)');
    const hold = (p) => p.objectives.find((o) => o.id === 'hold').seconds;
    check(hold(pn) === 100 && Math.abs(hold(ph) - 115) < 1e-9 && Math.abs(hold(pe) - 85) < 1e-9, 'survive seconds x holdTimer (100 / 115 / 85)');
    const boss = (p) => p.groups.find((x) => x.id === 'boss').damageScale;
    check(boss(pn) === 0.5 && Math.abs(boss(ph) - 0.4) < 1e-9 && Math.abs(boss(pe) - 0.625) < 1e-9, 'boss: share of a hit / bossHp (0.5 / 0.4 / 0.625)');
    check(ph.levers.choice === 'hard' && pn.levers.playerDamage === 1, 'plan.levers carries the result');
    // [C96 follow-up] `if: "hard"` / `"!hard"` / `"easy"`: difficulty flags for groups (objectives / triggers alike)
    const flagScript = { ...script, groups: [...script.groups,
      { id: 'onlyHard', side: 'enemies', mech: 'gunner', count: 2, if: 'hard', spawn: 'trigger', points: [{ x: -60, z: -40 }, { x: -50, z: -40 }] },
      { id: 'notHard', side: 'enemies', mech: 'gunner', count: 1, if: '!hard', spawn: 'trigger', points: [{ x: 60, z: -40 }] },
      { id: 'onlyEasy', side: 'enemies', mech: 'gunner', count: 1, if: 'easy', spawn: 'trigger', points: [{ x: 50, z: -40 }] }] };
    const fp = (difficulty, chapter = 'mars') => planCampaign(modeRules, { mission: 't1', script: flagScript, difficulty, chapter }, mechOk).plan;
    const fc = (p) => ['onlyHard', 'notHard', 'onlyEasy'].map((id) => gc(p, id)).join();
    check(fc(fp('hard')) === '2,0,0' && fc(fp('normal')) === '0,1,0' && fc(fp('easy')) === '0,1,1', 'if hard / !hard / easy switch groups by the choice',
      `${fc(fp('hard'))} | ${fc(fp('normal'))} | ${fc(fp('easy'))}`);
    check(fc(fp('hard', 'prologue')) === '0,1,0', 'a fixed profile (prologue) counts as normal for the flags');
    check(fp('hard').flags.hard === true && fp('normal').flags.hard === false, 'plan.flags has the difficulty flags');
    // [C96 QA] the hard surplus never takes a cap slot a later group's own count needs (Z2: jets1 3 -> 4 left the escort 1)
    const capScript = { ...testScript(), groups: [
      { id: 'first', side: 'enemies', mech: 'gunner', count: 2, spawn: 'trigger', points: [{ x: -60, z: -40 }, { x: -50, z: -40 }, { x: -40, z: -40 }, { x: -30, z: -40 }] },
      { id: 'last', side: 'enemies', mech: 'gunner', count: 2, spawn: 'trigger', points: [{ x: 60, z: -40 }, { x: 50, z: -40 }] }] };
    capScript.objectives = [{ id: 'kill', type: 'destroy', groups: ['first', 'last'], text: 'campaign.goal.p2.aim', start: true }];
    capScript.triggers = [];
    const cp = (difficulty, maxUnits) => planCampaign({ ...modeRules, maxUnits }, { mission: 't1', script: capScript, difficulty, chapter: 'mars' }, mechOk).plan;
    const cc = (p) => `${gc(p, 'first')},${gc(p, 'last')}`;
    check(cc(cp('hard', 4)) === '2,2' && cc(cp('hard', 5)) === '3,2' && cc(cp('hard', 16)) === '3,2' && cc(cp('normal', 4)) === '2,2',
      'cap 4: hard keeps 2 + 2 (the later group keeps its slots); cap 5: the surplus fits', `${cc(cp('hard', 4))} | ${cc(cp('hard', 5))}`);
    // the simulation: hits on the player, the match's AI level
    const sim = (difficulty, conditions = []) => campaignSim(script, { options: { arena: 'duel', playerMech: 'standard',
      campaign: { mission: 't1', script, effects: {}, conditions, variant: null, difficulty, chapter: 'mars' } } });
    const sh = sim('hard'), sn = sim('normal');
    check(sh.player.damageScale === 1.25 && sn.player.damageScale === 1 && sim('easy').player.damageScale === 0.7, 'player hits x playerDamage (1.25 / 1 / 0.7)');
    check(sh.match.difficulty === 'hard' && sn.match.difficulty === 'medium', 'the match takes the plan\'s AI level');
    check(sim('hard', ['training']).player.damageScale === modeRules.trainingDamageFactor, 'training keeps its own factor on any difficulty');
  }

  section('Objectives, triggers, spawns, sides (campaign.js, sides.js)');
  {
    const sim = campaignSim(testScript(), { effects: { enemies: 1 } });
    const notes = [];
    const p = sim.player;
    check(sim.mechs.length === 6, 'roster = player + 5 units', String(sim.mechs.length));
    const [w2] = unitsOf(sim, 'w2');
    check(w2.offstage && !w2.alive, 'a trigger group waits offstage');
    check(objState(sim, 'go') === OBJ_STATE.ACTIVE && objState(sim, 'kill') === OBJ_STATE.IDLE, 'start objective active, next idle');
    check(focusObjective(sim) === 0, 'focus = the active required objective');
    const mk = { x: 0, z: 0, r: 0 };
    check(objectiveMarker(sim, 0, mk) && mk.x === 0 && mk.z === 70 && mk.r === 6, 'marker of a reach objective = its zone');
    stepFor(sim, 1.1, notes);
    const radio = notes.find((n) => n.kind === NOTICE.RADIO);
    check(radio && radio.speaker === 'kowacz' && radio.key === 'campaign.radio.p2.hello' && radio.kind === 'radio', 'time trigger: radio notice in the C93 shape');
    teleport(p, 0, 70);
    stepFor(sim, 0.1, notes);
    check(objState(sim, 'go') === OBJ_STATE.DONE && objState(sim, 'kill') === OBJ_STATE.ACTIVE, 'reach done -> next active');
    check(notes.some((n) => n.kind === NOTICE.OBJECTIVE && n.id === 'go' && n.state === 'done'), 'objective done notice');
    stepFor(sim, 1.5);
    check(w2.offstage, 'spawn waits for the trigger delay');
    stepFor(sim, 0.7);
    check(!w2.offstage && w2.alive, 'spawned after the delay');
    const prog = { done: 0, total: 0, seconds: 0 };
    objectiveProgress(sim, 1, prog);
    check(prog.total === 3 && prog.done === 0, 'destroy progress 0 / 3', `${prog.done}/${prog.total}`);
    // sides
    const [neu] = unitsOf(sim, 'neu');
    const [vip] = unitsOf(sim, 'vip');
    const ni = sim.mechs.indexOf(neu);
    check(!mayTarget(neu, p) && !mayTarget(p, neu), 'neutral and player side never target each other');
    const hp0 = p.hp;
    p.shield = 0;
    damageMech(sim, p, 0, 50, ni, neu.x, neu.z, p.x, p.def.parts[0].cy, p.z);
    check(p.hp === hp0, 'a neutral\'s hit on the player does nothing');
    check(!mayTarget(p, vip) && !mayTarget(neu, vip), 'a protected unit is never a target');
    check(!kill(sim, vip), 'a protected unit cannot be destroyed');
    check(kill(sim, neu), 'a neutral unit can be destroyed (by anyone)');
    for (const m of [...unitsOf(sim, 'e1'), w2]) kill(sim, m);
    stepFor(sim, 0.1, notes);
    check(sim.result === RESULT.WIN && sim.campaign.reason === FAIL.NONE, 'every required objective done = won');
    check(notes.some((n) => n.kind === NOTICE.END && n.success), 'end notice (success)');
    check(sim.campaign.outCount <= sim.campaign.out.length, 'notice buffer bounded');
  }

  section('Losses');
  {
    const s1 = campaignSim(testScript());
    kill(s1, s1.player);
    stepFor(s1, 0.1);
    check(s1.result === RESULT.LOSE && s1.campaign.reason === FAIL.DESTROYED, 'player destroyed = lost (destroyed)');
    const s2 = campaignSim({ ...testScript(), timeLimit: 2 });
    stepFor(s2, 2.1);
    check(s2.result === RESULT.LOSE && s2.campaign.reason === FAIL.TIME, 'time limit = lost (time)');
    const defend = { version: 1, id: 't2', arena: 'duel', player: { x: 0, z: 95 },
      groups: [{ id: 'conv', side: 'allies', mech: 'standard', count: 1, ai: false, points: [{ x: 0, z: 60 }] }],
      objectives: [{ id: 'd', type: 'defend', groups: ['conv'], seconds: 30, text: 'campaign.goal.p2.call', start: true }] };
    const s3 = campaignSim(defend);
    kill(s3, unitsOf(s3, 'conv')[0]);
    stepFor(s3, 0.1);
    check(s3.result === RESULT.LOSE && s3.campaign.reason === FAIL.OBJECTIVE, 'defended unit down = lost (objective)');
    const survive = { version: 1, id: 't3', arena: 'duel', player: { x: 0, z: 95 },
      objectives: [{ id: 's', type: 'survive', seconds: 1, text: 'campaign.goal.p2.call', start: true }],
      triggers: [{ on: { type: 'objectiveDone', objective: 's' }, do: [{ type: 'lose', reason: 'script' }] }] };
    const s4 = campaignSim(survive);
    stepFor(s4, 1.1);
    check(s4.result !== RESULT.NONE, 'survive: decided after its seconds', `reason "${s4.campaign.reason}"`);
    // restart (reset) puts everything back
    s1.reset(1);
    check(s1.result === RESULT.NONE && s1.campaign.reason === FAIL.NONE && unitsOf(s1, 'w2')[0].offstage && s1.player.alive, 'reset: mission from the start');
  }

  section('Start conditions, variant');
  {
    const sim = campaignSim(testScript(), { conditions: ['training', 'damagedMech', 'armDisabled'], variant: 'night' });
    const p = sim.player;
    check(p.damageScale === modeRules.trainingDamageFactor, 'training: hits on the player scaled', String(p.damageScale));
    const share = modeRules.damagedPartShare;
    const okHp = p.def.parts.every((part, i) => p.partHp[i] <= part.hp * share + 1e-6);
    check(okHp, 'damagedMech: parts at most damagedPartShare');
    check(p.arms.some((a) => !a.alive), 'armDisabled: an arm is down');
    p.shield = 0;
    for (let i = 0; i < 6; i++) for (let pi = 0; pi < p.def.parts.length; pi++) damageMech(sim, p, pi, 1e6, -1, p.x, p.z, p.x, 1, p.z);
    check(p.alive, 'training: the core floor keeps the player up');
    const base = data.balance.ai?.difficulty?.medium?.sightRange;
    const night = modeRules.variants.night.sightShare;
    if (Number.isFinite(base)) check(Math.abs(sim.world.difficulty.sightRange - base * night) < 1e-6, 'night: AI sight range x sightShare', `${sim.world.difficulty.sightRange}`);
    else info('balance.ai.difficulty.medium.sightRange not found - variant sight not checked');
  }

  section('Mission scripts P2 / R1');
  const { catalog } = await loadLoadoutData();
  const campaignData = await loadCampaign({ catalog });
  const index = await json(CAMPAIGN_MISSION.index);
  check(Array.isArray(index.missions) && index.missions.includes('p2') && index.missions.includes('r1'), 'index lists p2 and r1');
  const sessions = {};
  for (const id of ['p2', 'r1']) {
    const mission = getMission(campaignData, id);
    const raw = await json(CAMPAIGN_MISSION.file.replace('{id}', id));
    const r = cleanMissionScript(raw, { mission, data: campaignData, arena: data[raw.arena], balance: data.balance, catalog });
    check(r.ok && r.problems.length === 0, `${id}: script ok`, r.problems.join('; '));
    if (r.warnings.length) info(`${id} warnings: ${r.warnings.join('; ')}`);
    const session = buildMissionSession(catalog, { mission, script: r.script, save: emptyCampaign() });
    check(!!session && session.arenaMode === 'campaign' && !!session.arenaOptions.balancePatch, `${id}: arena session built`);
    sessions[id] = { mission, session, script: r.script };
    // i18n of the script
    const plan = planCampaign(modeRules, session.arenaOptions.campaign).plan;
    const keys = [...plan.objectives.map((o) => o.text), ...plan.radio.map((l) => l.key)];
    const missing = keys.filter((k) => !(k in cs) || !(k in en));
    check(missing.length === 0, `${id}: every text / radio key in cs and en`, missing.join(', '));
  }
  const missionSim = (id, o = {}) => {
    const { session } = sessions[id];
    const balance = mergeBalancePatch(data.balance, session.arenaOptions.balancePatch);
    return campaignSim({ arena: session.arenaOptions.arena }, { balance, options: session.arenaOptions, ...o });
  };

  section('P2 played by a scripted player');
  if (sessions.p2?.session) {
    const sim = missionSim('p2', { brains: true });
    const notes = [];
    const p = sim.player;
    const zone = (id) => sim.campaign.plan.zones.find((z) => z.id === id);
    check(p.damageScale < 1, 'P2 is training (player hits scaled)');
    stepFor(sim, 0.5, notes);
    teleport(p, zone('walk').x, zone('walk').z);
    stepFor(sim, 0.2, notes);
    check(objState(sim, 'aim') === OBJ_STATE.ACTIVE, 'walk -> aim');
    for (const m of unitsOf(sim, 'dummies')) kill(sim, m);
    stepFor(sim, 0.2, notes);
    check(objState(sim, 'sprint') === OBJ_STATE.ACTIVE, 'dummies down -> sprint');
    teleport(p, zone('sprint').x, zone('sprint').z);
    stepFor(sim, 0.2, notes);
    const [spar] = unitsOf(sim, 'sparring');
    check(objState(sim, 'duel') === OBJ_STATE.ACTIVE && spar && spar.alive && !spar.offstage, 'sprint -> duel, sparring mech spawned');
    stepFor(sim, 10, notes);
    kill(sim, spar);
    stepFor(sim, 12, notes);
    check(sim.result === RESULT.WIN, 'P2 won', `reason "${sim.campaign.reason}", player ${p.alive ? 'up' : 'down'}`);
    const lines = notes.filter((n) => n.kind === NOTICE.RADIO).length;
    check(lines === sim.campaign.plan.radio.length, 'every radio line of P2 was said', `${lines} / ${sim.campaign.plan.radio.length}`);
  }

  section('R1 played by an AI player (to the end)');
  if (sessions.r1?.session) {
    const sim = missionSim('r1', { brains: true, autoPlayer: true, seed: 7 });
    const plan = sim.campaign.plan;
    check(unitsOf(sim, 'colonials').length === 2 && unitsOf(sim, 'blockade').length === 3, 'R1 groups as scripted (no effects)');
    check(unitsOf(sim, 'wave').every((m) => m.offstage), 'R1 wave waits offstage');
    const limit = Math.ceil((plan.timeLimit + 5) * sim.hz);
    let n = 0;
    while (sim.result === RESULT.NONE && n < limit) { sim.step(idle); n++; }
    check(sim.result !== RESULT.NONE, 'R1 decided before the time limit + 5 s', `${(n / sim.hz).toFixed(0)} s`);
    info(`R1 AI run: ${sim.result === RESULT.WIN ? 'won' : `lost (${sim.campaign.reason})`} after ${(n / sim.hz).toFixed(0)} s; blockade ${objState(sim, 'blockade')}, wave ${objState(sim, 'wave')}`);
    // with the choices' effects (z3 obey: enemies +2)
    const { mission, session } = sessions.r1;
    const effOpts = { ...session.arenaOptions, campaign: { ...session.arenaOptions.campaign, effects: { enemies: 1, allies: -1, patrols: -1 } } };
    const balance = mergeBalancePatch(data.balance, session.arenaOptions.balancePatch);
    const e = campaignSim({ arena: mission.arena }, { balance, options: effOpts });
    check(unitsOf(e, 'blockade').length === 4 && unitsOf(e, 'colonials').length === 1 && unitsOf(e, 'patrol').length === 0,
      'R1 with effects: blockade 4, colonials 1, patrol 0');
    stepFor(e, 0.1);
    check(objState(e, 'blockade') === OBJ_STATE.ACTIVE, 'an empty patrol group counts as destroyed, the blockade still stands');
  }

  section('Determinism');
  if (sessions.r1?.session) {
    const a = missionSim('r1', { brains: true, autoPlayer: true, seed: 11 });
    const b = missionSim('r1', { brains: true, autoPlayer: true, seed: 11 });
    let same = true;
    for (let i = 1; i <= DETERMINISM_TICKS && same; i++) {
      a.step(idle); b.step(idle);
      if (i % HASH_EVERY === 0) same = a.stateHash() === b.stateHash();
    }
    check(same, `R1 twice with the same seed: same state hash over ${DETERMINISM_TICKS} ticks`);
  }
  // [C96] the session carries the save's difficulty + the chapter; R1 on hard is deterministic too; P2 (prologue) is fixed
  if (sessions.r1?.session && sessions.p2?.session) {
    const hardSave = { ...emptyCampaign(), difficulty: 'hard' };
    const hs = buildMissionSession(catalog, { mission: sessions.r1.mission, script: sessions.r1.script, save: hardSave });
    check(hs.arenaOptions.campaign.difficulty === 'hard' && hs.arenaOptions.campaign.chapter === 'mars', '[C96] R1 session: difficulty hard, chapter mars');
    const hp = planCampaign(modeRules, hs.arenaOptions.campaign).plan;
    const np = planCampaign(modeRules, sessions.r1.session.arenaOptions.campaign).plan;
    const enemies = (p) => p.groups.filter((g) => g.side === 'enemies').reduce((s, g) => s + g.count, 0);
    check(hp.levers.choice === 'hard' && hp.difficulty === 'hard' && enemies(hp) >= enemies(np) && hp.timeLimit < np.timeLimit,
      '[C96] R1 hard: AI hard, at least as many enemies (points bound them), shorter time', `${enemies(np)} -> ${enemies(hp)}, ${np.timeLimit} -> ${hp.timeLimit}`);
    const p2h = planCampaign(modeRules, buildMissionSession(catalog, { mission: sessions.p2.mission, script: sessions.p2.script, save: hardSave }).arenaOptions.campaign).plan;
    const p2n = planCampaign(modeRules, sessions.p2.session.arenaOptions.campaign).plan;
    check(p2h.levers.fixed && p2h.difficulty === p2n.difficulty && enemies(p2h) === enemies(p2n), '[C96] P2 (prologue) on hard = as on normal');
    const hardSim = () => {
      const balance = mergeBalancePatch(data.balance, hs.arenaOptions.balancePatch);
      return campaignSim({ arena: hs.arenaOptions.arena }, { balance, options: hs.arenaOptions, brains: true, autoPlayer: true, seed: 11 });
    };
    const a = hardSim(), b = hardSim();
    let same = true;
    for (let i = 1; i <= DETERMINISM_TICKS && same; i++) {
      a.step(idle); b.step(idle);
      if (i % HASH_EVERY === 0) same = a.stateHash() === b.stateHash();
    }
    check(same && a.player.damageScale === hp.levers.playerDamage, `[C96] R1 on hard twice: same state hash over ${DETERMINISM_TICKS} ticks`);
    // [C96 follow-up] Z1: a group of its own for hard (hardWave, if: hard) - enemyCount alone adds nothing there (points)
    const z1m = getMission(campaignData, 'z1');
    const z1raw = await json(CAMPAIGN_MISSION.file.replace('{id}', 'z1'));
    const z1 = cleanMissionScript(z1raw, { mission: z1m, data: campaignData, arena: await json('data/arenas/district7.json'), balance: data.balance, catalog });
    check(z1.ok, '[C96] z1 script (with hardWave) ok', z1.problems.join('; '));
    const z1plan = (difficulty) => planCampaign(modeRules, buildMissionSession(catalog, { mission: z1m, script: z1.script,
      save: { ...emptyCampaign(), difficulty } }).arenaOptions.campaign).plan;
    const hw = (p) => p.groups.find((g) => g.id === 'hardWave').count;
    check(hw(z1plan('hard')) === 2 && hw(z1plan('normal')) === 0 && hw(z1plan('easy')) === 0, '[C96] Z1 hardWave: 2 mechs on hard only');
  }

  section('Forbidden APIs in the new simulation files');
  for (const f of NEW_SIM_FILES) {
    const src = await (await fetch(new URL(`../src/${f}`, import.meta.url))).text();
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    const m = code.match(FORBIDDEN);
    check(!m, `src/${f} uses no forbidden API`, m ? `found "${m[0]}"` : '');
  }

  section('i18n of the mission UI');
  {
    const keys = ['campaign.startLocked', 'campaign.startBroken', 'campaign.hud.objNew', 'campaign.hud.objDone', 'campaign.hud.objFailed',
      'campaign.hud.success', 'campaign.hud.distance', 'campaign.hud.timeLeft', 'campaign.result.success', 'campaign.result.failure',
      'campaign.result.time', 'campaign.result.kills', 'campaign.result.objectives', 'campaign.result.continue', 'campaign.result.map',
      'campaign.result.retry', 'campaign.result.chapterDone', 'campaign.result.finished',
      ...Object.values(FAIL).filter(Boolean).map((r) => `campaign.fail.${r}`)];
    const missing = keys.filter((k) => !(k in cs) || !(k in en));
    check(missing.length === 0, 'HUD / result / fail keys in cs and en', missing.join(', '));
    check(OBJ.REACH > 0, 'OBJ exported');
  }

  log(failures ? `\n<span class="bad">${failures} check(s) failed</span>` : '\n<span class="ok">all checks passed</span>');
}

main().catch((err) => { console.error(err); log(`<span class="bad">ERROR</span> ${err?.stack || err}`); });
