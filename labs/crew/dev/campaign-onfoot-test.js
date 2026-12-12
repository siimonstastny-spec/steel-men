// STEEL MEN: Crew - checks of block C94 (campaign K5, on foot): the pedestrian of the simulation (src/sim/onFoot.js: walk / run /
// strafe, look, collision with obstacles / mechs / the arena edge, blasts only stagger it, state hash), the script actions
// board / exitMech / blast / destroy (src/sim/onFootScript.js), the plan fields onFoot / outroBoot / props, the action layer on
// foot (src/input/onFootControl.js), the mission P1 (data/campaign/missions/p1.json: script, session, i18n, the outro cutscene
// p1_outro, AI ignoring the pedestrian, a robot run to the hall = win) and determinism. Open dev/campaign-onfoot-test.html
// through the local server (port 8090). Nothing is saved.
import { ArenaSim, RESULT, PHASE } from '../src/sim/ArenaSim.js';
import { createCommand, clearCommand } from '../src/sim/mech.js';
import { resolveMatch } from '../src/sim/match.js';
import { planCampaign } from '../src/sim/campaignPlan.js';
import { NOTICE, focusObjective, objectiveMarker } from '../src/sim/campaign.js';
import { onFootRules, playerX, playerZ, playerDown, stepOnFoot } from '../src/sim/onFoot.js';
import { boardMech, scriptDestroy } from '../src/sim/onFootScript.js';
import { createBrain } from '../src/ai/MechBrain.js';
import { yawOf, wrapAngle } from '../src/sim/math.js';
import { ARENA_RULES } from '../src/config.js';
import { CAMPAIGN_MISSION } from '../src/config/campaign.js';
import { ON_FOOT_VIEW, ON_FOOT_INPUT, ON_FOOT_BOARDING } from '../src/config/onFoot.js';
import { OnFootControl } from '../src/input/onFootControl.js';
import { loadLoadoutData } from '../src/loadout/data.js';
import { mergeBalancePatch } from '../src/loadout/convert.js';
import { loadCampaign } from '../src/campaign/data.js';
import { getMission } from '../src/campaign/campaign.js';
import { emptyCampaign } from '../src/campaign/save.js';
import { cleanMissionScript } from '../src/campaign/mission.js';
import { buildMissionSession } from '../src/campaign/missionSession.js';
import { cleanCutscene } from '../src/view/campaign/cutsceneData.js';
import cs from '../src/i18n/cs.js';
import en from '../src/i18n/en.js';

const FORBIDDEN = /Math\.random|Date\.now|performance\.now|new Date\b|\bdocument\b|\bwindow\b|requestAnimationFrame|from\s+['"]three['"]|\bfetch\s*\(|localStorage|navigator\./;
const NEW_SIM_FILES = ['sim/onFoot.js', 'sim/onFootScript.js'];
const DETERMINISM_TICKS = 1800;
const HASH_EVERY = 300;
const ROBOT_LIMIT_S = 420;      // P1 robot run: decided within this (the route is ~430 m, running 5.6 m/s + staggers)
const AI_WATCH_S = 60;          // seconds the AI is watched for a shot at the pedestrian
const EPS = 1e-6;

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
const data = { balance: null, duel: null, district7: null };

/** A campaign simulation from arena options (session.arenaOptions or a synthetic script with balance mech ids) */
function campaignSim(arenaId, opts, { balance = data.balance, seed = 1, brains = false } = {}) {
  const match = resolveMatch(balance, CAMPAIGN_MISSION.mode, opts);
  return new ArenaSim({ balance, arena: data[arenaId], match, rules, seed, createBrain: brains ? createBrain : null });
}
const scriptOpts = (script, playerMech = 'standard') => ({ arena: script.arena, playerMech, campaign: { mission: script.id, script, effects: {}, conditions: [] } });

/** The pedestrian's command of one tick: look yaw (world), throttle / strafe, run */
function footCmd(cmd, yaw, throttle = 1, strafe = 0, sprint = false, pitch = 0) {
  clearCommand(cmd);
  cmd.throttle = throttle; cmd.strafe = strafe; cmd.sprint = sprint; cmd.aimYaw = yaw; cmd.aimPitch = pitch;
  return cmd;
}
const cmdA = createCommand();
const idle = createCommand();
function stepFoot(sim, s, yaw, throttle = 1, strafe = 0, sprint = false) {
  const n = Math.ceil(s * sim.hz);
  for (let i = 0; i < n; i++) sim.step(footCmd(cmdA, yaw, throttle, strafe, sprint));
}
function stepIdle(sim, s, notes = null) {
  const n = Math.ceil(s * sim.hz);
  for (let i = 0; i < n; i++) {
    sim.step(idle);
    if (notes) for (let k = 0; k < sim.campaign.outCount; k++) notes.push(sim.campaign.out[k]);
  }
}
function placeFoot(f, x, z) { f.x = x; f.z = z; f.prevX = x; f.prevZ = z; f.vx = 0; f.vz = 0; }
/** Shortest distance from a point to an obstacle rectangle (0 inside) */
function rectDistance(o, x, z) {
  const dx = Math.max(o.minX - x, 0, x - o.maxX);
  const dz = Math.max(o.minZ - z, 0, z - o.maxZ);
  return Math.hypot(dx, dz);
}
const insideObstacle = (sim, f) => sim.world.arena.obstacles.some((o) => rectDistance(o, f.x, f.z) < f.rules.radius - 1e-3);
const groupIndex = (sim, id) => sim.campaign.plan.groups.findIndex((g) => g.id === id);
const unitOf = (sim, id, k = 0) => { const g = sim.campaign.plan.groups[groupIndex(sim, id)]; return g ? sim.mechs[g.first + k] : null; };

/** Synthetic script on the duel arena: in the mech; exitMech (stand-in, stays), board it again, exitMech (no stand-in, explode) */
const exitScript = () => ({
  version: 1, id: 't94', arena: 'duel', difficulty: 'easy', player: { x: 0, z: 60, yawDeg: 0 },
  zones: {},
  groups: [
    { id: 'standin', side: 'allies', mech: 'standard', count: 1, spawn: 'trigger', ai: false, protected: true, follow: false,
      points: [{ x: 0, z: 60, yawDeg: 0 }] },
  ],
  objectives: [{ id: 'wait', type: 'survive', seconds: 30, text: 'campaign.goal.p2.call', start: true }],
  triggers: [
    { on: { type: 'time', s: 1 }, do: [{ type: 'exitMech', group: 'standin', mech: 'stay' }] },
    { on: { type: 'time', s: 3 }, do: [{ type: 'board', group: 'standin' }] },
    { on: { type: 'time', s: 5 }, do: [{ type: 'exitMech', mech: 'explode' }] },
  ],
});

async function main() {
  [data.balance, data.duel, data.district7] = await Promise.all([json('data/balance.json'), json('data/arenas/duel.json'),
    json('data/arenas/district7.json')]);
  const modeRules = data.balance.modes.campaign;

  section('Rules (balance.modes.campaign.onFoot), config');
  {
    const raw = modeRules?.onFoot;
    const def = onFootRules(null);
    check(!!raw, 'balance.modes.campaign.onFoot exists');
    const keys = Object.keys(def);
    const missing = keys.filter((k) => !Number.isFinite(raw?.[k]));
    check(missing.length === 0, 'every pedestrian value is in the balance', missing.join(', '));
    const r = onFootRules(raw);
    check(keys.every((k) => r[k] === raw[k]), 'onFootRules reads the balance values');
    check(r.runSpeed > r.walkSpeed && r.radius > 0 && r.radius < 1, 'run faster than walk, a small circle');
    const nums = [...Object.values(ON_FOOT_VIEW).filter((v) => typeof v === 'number'), ON_FOOT_INPUT.lookScale, ON_FOOT_BOARDING.holdSeconds];
    check(nums.every(Number.isFinite), 'ON_FOOT_VIEW / ON_FOOT_INPUT / ON_FOOT_BOARDING are numbers');
  }

  section('Plan fields (onFoot, outroBoot, props, actions)');
  {
    const s = exitScript();
    s.onFoot = true;
    s.outroBoot = { group: 'standin', unit: 0 };
    s.props = [{ piece: 'neutral_wreck_mech', x: 10, z: 10, rot: 90 }, { piece: '', x: 0, z: 0 }, { piece: 'neutral_wreck_pile', x: 5, z: 5, rot: 45 }];
    s.triggers.push({ on: { type: 'time', s: 2 }, do: [{ type: 'blast' }, { type: 'board' }, { type: 'exitMech', mech: 'melt' }] });
    const { plan, problems } = planCampaign(modeRules, { mission: 't94', script: s, effects: {} }, (id) => Object.hasOwn(data.balance.mechs, id));
    check(plan.conditions.onFoot === true, 'script onFoot: true -> condition onFoot');
    check(plan.outroBoot?.index === 0 && plan.outroBoot.unit === 0, 'outroBoot { group, unit } -> group index');
    check(plan.props.length === 1 && plan.props[0].rot === 90, 'props: bad entries left out', `${plan.props.length}`);
    check(problems.some((p) => p.includes('blast')) && problems.some((p) => p.includes('board')) && problems.some((p) => p.includes('melt')),
      'blast without a point, board without a group, unknown exitMech mech reported', problems.join('; '));
    check(!plan.unsupported.includes('onFoot'), 'onFoot is no longer reported unsupported');
  }

  section('Action layer on foot (OnFootControl)');
  {
    const ctl = new OnFootControl(ON_FOOT_INPUT);
    ctl.reset({ yaw: 1, pitch: 0 });
    const a = { moveY: 1, turnX: -0.5, sprint: true, aimYaw: 0.25, aimPitch: 5 };
    ctl.update(a, 1.2);
    check(Math.abs(ctl.yaw - wrapAngle(1 + 0.25 * ON_FOOT_INPUT.lookScale)) < EPS && ctl.pitch === 1.2, 'look: yaw adds the aim delta, pitch clamped');
    const c = createCommand();
    c.fireLeft = true; c.lockTarget = true;
    ctl.fill(c, a);
    check(c.throttle === 1 && c.strafe === -0.5 && c.sprint && c.aimYaw === ctl.yaw && !c.fireLeft && !c.lockTarget,
      'command: walk / strafe / run / look, no weapons or lock');
  }

  section('Mission P1 (script, session, i18n, cutscene)');
  const { catalog } = await loadLoadoutData();
  const campaignData = await loadCampaign({ catalog });
  const index = await json(CAMPAIGN_MISSION.index);
  check(index.missions.includes('p1'), 'index lists p1');
  const mission = getMission(campaignData, 'p1');
  const raw = await json(CAMPAIGN_MISSION.file.replace('{id}', 'p1'));
  const r = cleanMissionScript(raw, { mission, data: campaignData, arena: data.district7, balance: data.balance, catalog });
  check(r.ok && r.problems.length === 0, 'p1: script ok', r.problems.join('; '));
  if (r.warnings.length) info(`p1 warnings: ${r.warnings.join('; ')}`);
  check(mission.mech === null, 'P1 has no mission mech (campaign.json) - the script brings playerMech');
  const session = buildMissionSession(catalog, { mission, script: r.script, save: emptyCampaign() });
  check(!!session && session.arenaMode === 'campaign' && !!session.arenaOptions.balancePatch, 'p1: arena session built from playerMech');
  if (!session) { log('\n<span class="bad">no P1 session - stopping</span>'); return; }
  const balance = mergeBalancePatch(data.balance, session.arenaOptions.balancePatch);
  const p1Sim = (o = {}) => campaignSim('district7', session.arenaOptions, { balance, ...o });
  {
    const plan = planCampaign(modeRules, session.arenaOptions.campaign).plan;
    const speakers = plan.radio.map((l) => l.speaker).filter((s) => s !== 'merc' && !campaignData.characters?.some?.((c) => c.id === s));
    const keys = [...plan.objectives.map((o) => o.text), ...plan.radio.map((l) => l.key), ...speakers.map((s) => `campaign.character.${s}.name`)];
    const missing = keys.filter((k) => !(k in cs) || !(k in en));
    check(missing.length === 0, 'p1: every goal / radio / speaker key in cs and en', missing.join(', '));
    check(plan.radio.every((l) => l.speaker !== 'kowacz'), 'p1: Kowacz is not on the radio (only from P2)');
    check(plan.props.length > 0 && plan.outroBoot?.index === groupIndex({ campaign: { plan } }, 'contract'), 'p1: props + outroBoot on the contract mech');
    const cut = cleanCutscene(await json('data/campaign/cutscenes/p1_outro.json'));
    check(!!cut.cutscene && cut.problems.length === 0, 'p1_outro: cutscene ok', cut.problems.join('; '));
    const ck = [cut.cutscene?.title, ...(cut.cutscene?.subtitles ?? []).map((s) => s.key)].filter(Boolean);
    const cm = ck.filter((k) => !(k in cs) || !(k in en));
    check(ck.length > 0 && cm.length === 0, 'p1_outro: title / subtitle keys in cs and en', cm.join(', '));
    check(plan.cutscenes.outro === 'p1_outro', 'p1: outro cutscene p1_outro');
  }

  section('P1 start: on foot');
  {
    const sim = p1Sim();
    const f = sim.onFoot;
    const pt = sim.campaign.plan.player;
    check(f.active && Math.abs(f.x - pt.x) < EPS && Math.abs(f.z - pt.z) < EPS, 'the pedestrian stands at the script player point', `${f.x}, ${f.z}`);
    check(sim.player.offstage && !sim.player.alive && !playerDown(sim), 'mech 0 offstage, the player is not "down"');
    check(playerX(sim) === f.x && playerZ(sim) === f.z, 'playerX / playerZ = the pedestrian');
    const contract = unitOf(sim, 'contract');
    check(contract && contract.alive && !contract.offstage, 'the employer\'s mech stands on the apron');
    // walk / run / back / strafe
    stepIdle(sim, 5.5);   // the scripted blast at 4 s staggers the pedestrian (1.2 s): measure the speeds after it
    const west = Math.PI / 2;
    stepFoot(sim, 1.5, west);
    check(Math.abs(f.speed - f.rules.walkSpeed) < 0.05 * f.rules.walkSpeed, 'walk speed reached', f.speed.toFixed(2));
    check(f.x < pt.x - 2 && Math.abs(f.yaw - west) < EPS, 'walks west, looks where the command looks', `x ${f.x.toFixed(1)}`);
    stepFoot(sim, 1.5, west, 1, 0, true);
    check(Math.abs(f.speed - f.rules.runSpeed) < 0.05 * f.rules.runSpeed && f.running, 'run speed with sprint', f.speed.toFixed(2));
    stepFoot(sim, 1.5, west, -1);
    check(Math.abs(f.speed - f.rules.walkSpeed * f.rules.backShare) < 0.06 * f.rules.walkSpeed, 'backwards slower (backShare)', f.speed.toFixed(2));
    const z0 = f.z;
    stepFoot(sim, 1, west, 0, 1);
    check(f.z < z0 - 1, 'strafe right while looking west = towards -Z', `dz ${(f.z - z0).toFixed(2)}`);
    sim.step(footCmd(cmdA, west, 0, 0, false, 10));
    check(Math.abs(f.pitch - f.maxPitch) < EPS, 'pitch clamped to maxPitchDeg');
  }

  section('Collision');
  {
    const sim = p1Sim();
    const f = sim.onFoot;
    const r0 = f.rules.radius;
    // the hangar's east wall (district7 obstacle 3: x -93.05 .. -66.95)
    placeFoot(f, -62, -150);
    stepFoot(sim, 4, Math.PI / 2);
    const wall = sim.world.arena.obstacles.reduce((best, o) => (rectDistance(o, f.x, f.z) < rectDistance(best, f.x, f.z) ? o : best));
    check(Math.abs(rectDistance(wall, f.x, f.z) - r0) < 0.02 && !insideObstacle(sim, f), 'stops at a wall (circle touching)', `x ${f.x.toFixed(2)}`);
    // arena edge
    const half = sim.world.arena.half;
    placeFoot(f, half - 3, 0);
    stepFoot(sim, 3, -Math.PI / 2);
    check(f.x <= half - r0 + EPS, 'stays inside the arena', `x ${f.x.toFixed(2)} / ${half}`);
    // a mech in the match (the contract mech)
    const m = unitOf(sim, 'contract');
    placeFoot(f, m.x, m.z + 10);
    stepFoot(sim, 4, 0);
    const d = Math.hypot(f.x - m.x, f.z - m.z);
    check(d >= sim.rules.mech.radius + r0 - 0.02, 'does not walk through a mech', `distance ${d.toFixed(2)}`);
    // [C94 review 4.2] a ground vehicle: the open duel arena on foot (exitScript), a stand-in vehicle list entry, stepOnFoot
    // directly (the sim's own step would drive the fake vehicle)
    const vs = campaignSim('duel', scriptOpts(exitScript()));
    stepIdle(vs, 1.1);
    const vf = vs.onFoot;
    const veh = { alive: true, air: false, offstage: false, x: 30, z: 0, def: { radius: 3 } };
    vs.vehicles = { list: [veh] };
    placeFoot(vf, veh.x, veh.z + 10);
    const walk = footCmd(cmdA, 0, 1);   // yaw 0 = towards -Z, straight at the vehicle
    for (let i = 0; i < 4 * vs.hz; i++) stepOnFoot(vs, walk, vs.dt);
    const dv = Math.hypot(vf.x - veh.x, vf.z - veh.z);
    veh.air = true;
    placeFoot(vf, veh.x, veh.z + 1);
    stepOnFoot(vs, idle, vs.dt);
    const underAir = Math.hypot(vf.x - veh.x, vf.z - veh.z) < 1.5;
    vs.vehicles = null;
    check(dv >= 3 + r0 - 0.02, 'does not walk through a ground vehicle', `distance ${dv.toFixed(2)}`);
    check(underAir, 'an aircraft overhead does not push');
  }

  section('Blasts, AI ignores the pedestrian');
  {
    const sim = p1Sim({ brains: true, seed: 3 });
    const f = sim.onFoot;
    // [C94 QA] the blast (4 s, ~15 m away) staggers only briefly (~0.2 s): checked in the tick it lands, not later
    const limitBlast = Math.ceil(6 * sim.hz);
    for (let i = 0; i < limitBlast && f.joltTick < 0; i++) sim.step(idle);
    check(f.joltTick >= 0 && f.jolt > 0 && f.stagger > 0, 'the scripted blast near the start staggers and shakes the pedestrian', `stagger ${f.stagger.toFixed(2)}`);
    let aimed = 0, hits = 0;
    const n = Math.ceil(AI_WATCH_S * sim.hz);
    for (let i = 0; i < n && sim.result === RESULT.NONE; i++) {
      sim.step(idle);
      for (const b of sim.brains) if (b && b.target === sim.playerIndex) aimed++;
      for (let k = 0; k < sim.events.count; k++) if (sim.events.list[k].type !== undefined) hits++;
    }
    check(aimed === 0, `no AI aimed at the player in ${AI_WATCH_S} s`, `${aimed} brain-ticks`);
    check(f.active && sim.player.offstage && !sim.player.alive && sim.result === RESULT.NONE, 'still on foot, mission running');
    const shooting = sim.mechs.filter((m, i) => i > 0 && m.alive && !m.offstage).length;
    info(`after ${AI_WATCH_S} s: ${shooting} mechs standing, ${hits} events (the bands fight each other)`);
  }

  section('exitMech / board (synthetic script, duel)');
  {
    const sim = campaignSim('duel', scriptOpts(exitScript()));
    const f = sim.onFoot;
    const p = sim.player;
    check(!f.active && p.alive && !p.offstage, 'starts in the mech');
    const yaw = p.legYaw + p.twist;
    stepIdle(sim, 1.1);
    const u = unitOf(sim, 'standin');
    check(f.active && p.offstage && !p.alive && !playerDown(sim), 'exitMech: on foot, mech 0 out of the match');
    check(u.alive && !u.offstage && Math.abs(u.x - p.x) < 0.5 && Math.abs(u.z - p.z) < 0.5, 'the stand-in unit stands where the mech stood');
    const behind = Math.hypot(f.x - u.x, f.z - u.z);
    const want = sim.rules.mech.radius + f.rules.radius + f.rules.exitGap;
    check(Math.abs(behind - want) < 0.3, 'the pedestrian appears behind the mech', `${behind.toFixed(2)} / ${want.toFixed(2)}`);
    check(Math.abs(wrapAngle(f.yaw - yaw)) < 0.05, 'looking the way the mech looked');
    stepIdle(sim, 2);
    check(!f.active && p.alive && !p.offstage && u.offstage && !u.alive, 'board: back in the mech, the stand-in gone');
    stepIdle(sim, 2);
    check(f.active && !p.alive && !p.offstage && !playerDown(sim), 'exitMech explode (no stand-in): the mech left behind falls, the player is fine');
    stepIdle(sim, 1);
    check(sim.result === RESULT.NONE, 'the mission goes on after the own mech exploded');
    // [C94 review 4.5] board after the own mech exploded: a whole mech, not the wreck with 0 core HP
    boardMech(sim, groupIndex(sim, 'standin'), 0);
    check(p.alive && !f.active && p.partHp[p.def.corePart] === p.def.parts[p.def.corePart].hp,
      'board after explode: the mech is whole again', `core ${p.partHp[p.def.corePart]}`);
    // boardMech as the Arena's outroBoot uses it (a decided round): mech 0 takes the unit's place
    const s2 = campaignSim('duel', scriptOpts(exitScript()));
    stepIdle(s2, 1.1);
    const gi = groupIndex(s2, 'standin');
    const su = unitOf(s2, 'standin');
    const sx = su.x, sz = su.z;
    boardMech(s2, gi, 0);
    check(!s2.onFoot.active && s2.player.alive && Math.abs(s2.player.x - sx) < EPS && Math.abs(s2.player.z - sz) < EPS && su.offstage,
      'boardMech: mech 0 at the unit\'s pose, the unit offstage');
    // [C94 review 4.1] the script's destroy passes a core floor and a full shield
    const s3 = campaignSim('duel', scriptOpts(exitScript()));
    stepIdle(s3, 1.1);
    const ku = unitOf(s3, 'standin');
    ku.minCoreShare = 0.5;
    ku.damageScale = 0;
    scriptDestroy(s3, groupIndex(s3, 'standin'), 0);
    check(!ku.alive && ku.minCoreShare === 0.5 && ku.damageScale === 0 && ku.invulnerable,
      'destroy: falls despite minCoreShare / damageScale 0 / protected, the values come back');
    // [C94 review 3.1] outroBoot by the command board of the over round (as the Arena's boardingBoot sends it)
    const s4 = campaignSim('duel', scriptOpts({ ...exitScript(), outroBoot: { group: 'standin' } }));
    const lim4 = Math.ceil(60 * s4.hz);
    for (let i = 0; i < lim4 && s4.phase === PHASE.PLAYING; i++) s4.step(idle);
    check(s4.phase === PHASE.OVER && s4.result === RESULT.WIN && s4.onFoot.active, 'outro: the survive mission won and over, on foot');
    s4.step(idle);
    check(s4.onFoot.active, 'outro: a plain command of the over round changes nothing');
    const bc = createCommand();
    bc.board = true;
    s4.step(bc);
    check(!s4.onFoot.active && s4.player.alive && !s4.player.offstage && unitOf(s4, 'standin').offstage
      && s4.player.partHp[s4.player.def.corePart] > 0, 'outro: board command -> in the unit\'s mech, whole');
  }

  section('Determinism');
  {
    const a = p1Sim({ brains: true, seed: 11 });
    const b = p1Sim({ brains: true, seed: 11 });
    let same = true;
    for (let i = 1; i <= DETERMINISM_TICKS && same; i++) {
      const yaw = (i * 0.004) % (Math.PI * 2);
      a.step(footCmd(cmdA, yaw, 1, (i >> 6) % 2 ? 0.5 : 0, i % 3 === 0));
      b.step(footCmd(cmdA, yaw, 1, (i >> 6) % 2 ? 0.5 : 0, i % 3 === 0));
      if (i % HASH_EVERY === 0) same = a.stateHash() === b.stateHash();
    }
    check(same, `P1 twice with the same seed and commands: same state hash over ${DETERMINISM_TICKS} ticks`);
    const h = a.stateHash();
    a.onFoot.x += 0.5;
    check(a.stateHash() !== h, 'the pedestrian is part of the state hash');
  }

  section('P1 played by a robot (straight to each waypoint, running)');
  {
    const sim = p1Sim({ brains: true, seed: 5 });
    const f = sim.onFoot;
    const notes = [];
    const mark = { x: 0, z: 0, r: 0 };
    const limit = Math.ceil(ROBOT_LIMIT_S * sim.hz);
    let n = 0, stuck = 0, inside = 0, lastX = f.x, lastZ = f.z, wiggle = 0;
    while (sim.result === RESULT.NONE && n < limit) {
      const i = focusObjective(sim);
      let yaw = f.yaw;
      if (i >= 0 && objectiveMarker(sim, i, mark)) yaw = yawOf(mark.x - f.x, mark.z - f.z);
      // stuck behind a mech that walked into the way: a side step
      const strafe = wiggle > 0 ? 1 : 0;
      sim.step(footCmd(cmdA, yaw, 1, strafe, true));
      for (let k = 0; k < sim.campaign.outCount; k++) notes.push(sim.campaign.out[k]);
      if (insideObstacle(sim, f)) inside++;
      n++;
      if (wiggle > 0) wiggle--;
      if (n % sim.hz === 0) {
        if (Math.hypot(f.x - lastX, f.z - lastZ) < 0.5) { stuck++; wiggle = sim.hz; }
        lastX = f.x; lastZ = f.z;
      }
    }
    check(sim.result === RESULT.WIN, 'P1 won (the hall reached)', `after ${(n / sim.hz).toFixed(0)} s, reason "${sim.campaign.reason}"`);
    check(inside === 0, 'the pedestrian never stood inside an obstacle', `${inside} ticks`);
    const said = notes.filter((x) => x.kind === NOTICE.RADIO).length;
    check(said === sim.campaign.plan.radio.length, 'every radio line of P1 was said', `${said} / ${sim.campaign.plan.radio.length}`);
    info(`robot run: ${(n / sim.hz).toFixed(0)} s, stuck ${stuck} s, a player walking takes ~${Math.round(430 / f.rules.walkSpeed)} s`);
  }

  section('Forbidden APIs in the new simulation files');
  for (const file of NEW_SIM_FILES) {
    const src = await (await fetch(new URL(`../src/${file}`, import.meta.url))).text();
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    const m = code.match(FORBIDDEN);
    check(!m, `src/${file} uses no forbidden API`, m ? `found "${m[0]}"` : '');
  }

  log(failures ? `\n<span class="bad">${failures} check(s) failed</span>` : '\n<span class="ok">all checks passed</span>');
}

main().catch((err) => { console.error(err); log(`<span class="bad">ERROR</span> ${err?.stack || err}`); });
