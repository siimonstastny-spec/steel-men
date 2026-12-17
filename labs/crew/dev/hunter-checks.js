// STEEL MEN: Crew - [C105] Monster Hunter checks of dev/sim-test.js (own module: sim-test.js only imports and calls it,
// so the parallel blocks editing sim-test.js touch three lines). Pure simulation, no three.js / DOM.
//   hunterChecks({ check, log, balance, rules }) loads data/hunter.json + data/arenas/hunter_test.json itself.
// What it checks (docs/blocks/C105.md, "Testy"): the match / world (no building, portals, structures; points and open
// upgrades), wave 1 = waves.order[0] and one monster per wave rising at an emerge point, HP by the mechs, the tier of the
// cycle, the nearest mech as target, points (sum of the % shares, kill bonus, paid to a destroyed mech too), the respawn
// only after the wave, the end when every mech is down, upgrades without the lock, determinism (same seed = same hashes).
//   [C107] hunterAttackChecks({ check, log, balance, rules }): attacks[] / agility of the 11 types, the choice by distance
// and cooldown, bite, leap at the predicted point, landing (damage, knock-back, shield, mech in the air, mechs outside),
// lunge short of an obstacle vs. a leap over a low wall, rising out of the sea, dodge, ranged after its cooldown, never
// into the deep water (isle, 4 bots), determinism, and Defense unchanged (attack vs. attacks: [attack] = same hashes).
//   [C109] hunterPinChecks({ check, log, balance, rules }): the knock-down (data pin) - frequency about pin.chance,
// event / state / facing / one held, downed (no walk, torso ±twist, lie, guns fire), bites every bitePeriod, melee
// throw-off at once, a striking mech never pinned, a passive shield no protection, releaseShare x maxHp (solo; a rescue
// counts for the rescuer), protection after standing up, deaths, maxSeconds, 4 bots on the isle (determinism), Defense
// unchanged with a pin section in its data. A raised shield (RAISED bit) is not forced here (C108's shield arms need the
// workshop catalog): the roll's condition is the same expression as MELEE's.
//   [C115] hunterRandomChecks (called at the end of hunterChecks, rows 'C115:'): the wave bag (each type once per cycle, no
// repeat across a boundary, by the round seed, not the fight's rng), pick 'order' without scale = as before, size / HP /
// damage by the wave (data waves.scale x the type factors), the same type small and big (bite / leap windows, landing
// circle, hold distance), determinism, Defense hash unchanged. The C105 - C109 checks run on legacyWaves (as before C115).
//   [C110] hunterBotChecks (rows 'C110:'): HunterBrain - leap dodge before / after (small and big monster), spread, a
// downed bot freed (fist, guns, allies), never into the deep water, pedestrian clamp, holdYaw, Defense reference hashes,
// determinism, the average wave of 4 bots (log; slow: C110_AVG_SEEDS x up to C110_AVG_MAX_S of simulation).

import { ArenaSim } from '../src/sim/ArenaSim.js';
import { createCommand, resetMech, lieOf } from '../src/sim/mech.js';   // [C109 C111] lieOf: the cockpit tilt
import { resolveMatch, modeLimits } from '../src/sim/match.js';
import { damageMech } from '../src/sim/damage.js';
import { damageMonster, MONSTER_STATE, HUNT_HOOK, PIN_RELEASE, holdPose } from '../src/sim/monsters.js';
import { SIG, SIG_END, HUNT_HOOK_HEAD2, forceHuntSignatures } from '../src/sim/monsters.js';   // [C112]
import { RSIG, RZONE, RFX, RSTATUS, huntAtk } from '../src/sim/monsterSig.js';   // [C113] ranged signatures
import { yawOf } from '../src/sim/math.js';                                     // [C113]
import { WEAPON_KIND } from '../src/sim/world.js';                               // [C113] the test shot at a flyer
import { HUNT_ATTACK } from '../src/sim/defenseWorld.js';   // [C107]
import { weakSpotCenter } from '../src/sim/raycast.js';     // [C109 QA] head over the held mech
import { DEFENSE_PHASE, startHuntWave, huntType, huntTier, respawnWaitsForBreak, huntWaveType, huntScale, huntLeapScale }
  from '../src/sim/defense.js';   // [C115] huntWaveType, huntScale, huntLeapScale
import { seedFrom } from '../src/sim/Rng.js';   // [C115] a network client's numeric round seed
import { POINTS_REASON } from '../src/sim/crystals.js';
import { UPGRADE_DENY, upgradeCost, upgradeLevel } from '../src/sim/upgrades.js';
import { EV, EV_FLAG } from '../src/sim/events.js';
import { TEAM } from '../src/sim/world.js';
import { createBrain } from '../src/ai/MechBrain.js';
import { DefenseBrain } from '../src/ai/DefenseBrain.js';   // [C110] "before": the C107 / C109 minimum
import { HunterBrain } from '../src/ai/HunterBrain.js';     // [C110]
import { createOnFoot, startOnFoot, stepOnFoot } from '../src/sim/onFoot.js';   // [C110] pedestrian on the isle
import { prepareWater, deepRadiusAt, islandRayLimit } from '../src/sim/barriers.js';   // [C134] the irregular deep edge
import { huntPace, huntRewardMul, huntKilled } from '../src/sim/defense.js';             // [C134]
import { UPGRADE_REPAIR_OP, fullRepairNeeded, fullRepairCost } from '../src/sim/upgrades.js';   // [C134] full repair
import cs from '../src/i18n/cs.js';   // [C134] texts without a wave number
import en from '../src/i18n/en.js';

const HUNT_NEVER = 1e6;          // isolated checks: no wave starts by itself
const HUNT_EPS = 1e-6;
const HUNT_HASH_EVERY = 30;
const HUNT_DET_TICKS = 30 * 150;   // 150 s of bots: the first wave (30 s break) and its fight
const HUNT_WAIT_TICKS = 30 * 40;   // at most 40 s for a respawn after the wave
const SHARE_A = 0.3;               // mech 0's share of the monster's HP (points check); the rest is mech 1's
const FAR = Object.freeze({ x: -60, z: -60 });   // hunter_test: open ground, far from every emerge point (radius 110)

/**
 * [C115] The C105 - C109 checks run on the waves as before C115 (their numbers are the types' own): the fixed order
 * (waves.pick 'order') and no waves.scale. The C115 checks (hunterRandomChecks) pass waveScale true: the data as it is.
 * [C134] also without the pace (waves.speedPerWave / cooldownPerWave), the reward growth (points.perWave) and the full
 * repair (upgrades.repair): the C105 - C110 numbers stay those of before C134; hunterRulesChecks uses the data as it is.
 */
function legacyWaves(def) {
  def.waves.pick = 'order';
  delete def.waves.scale;
  delete def.waves.speedPerWave;
  delete def.waves.cooldownPerWave;
  if (def.hunter?.points) delete def.hunter.points.perWave;
  if (def.upgrades) delete def.upgrades.repair;
  return def;
}

/** balance + data/hunter.json as balance.defense (patch(copy) may change the copy); [C115] waveScale: see legacyWaves */
function hunterBalance(data, patch = null, waveScale = false) {
  const def = JSON.parse(JSON.stringify(data.hunter));
  if (!waveScale) legacyWaves(def);
  return { ...data.balance, defense: patch ? patch(def) : def };
}

const isolated = (d) => { d.waves.firstBreak = HUNT_NEVER; return d; };

/**
 * [C112 + C113] The signatures the data has on (data/hunter.json `enabled: true`): user's decision 2026-12-16,
 * docs/PLAN.md kap. 1 ("jenom je zapni a napiš, aby se pak ověřili"). Must match data/hunter.json; every other
 * signature / rangedSignature stays off. Keys = type id, values = which sections are on.
 */
const HUNT_SIGS_ENABLED = Object.freeze({
  leaper: Object.freeze({ ranged: true, signature: false }),     // slime
  scythe: Object.freeze({ ranged: true, signature: false }),     // spineFan
  lurer: Object.freeze({ ranged: true, signature: false }),      // flash
  burrower: Object.freeze({ ranged: true, signature: true }),    // lava + burrow
  abyssal: Object.freeze({ ranged: true, signature: true }),     // geyser + dive
});

/**
 * Copy patch: every signature and rangedSignature off (enabled false). The "off" checks (C107, C112, C113) force this
 * themselves instead of relying on the data (2026-12-16 the data turned 7 of them on).
 */
function allSigsOff(d) {
  for (const [id, t] of Object.entries(d.monsters ?? {})) {
    if (id.startsWith('_') || !t || typeof t !== 'object') continue;
    if (t.signature) t.signature.enabled = false;
    if (t.rangedSignature) t.rangedSignature.enabled = false;
  }
  return d;
}

function hunterSim(data, seed, { allies = 1, brains = false, auto = false, patch = isolated, options = {}, waveScale = false } = {}) {
  const b = hunterBalance(data, patch, waveScale);
  return new ArenaSim({ balance: b, arena: data.arena, rules: data.rules, seed, createBrain: brains ? createBrain : null,
    autoPlayer: auto, match: resolveMatch(b, 'hunter', { allies, ...options }) });
}

function place(m, x, z) { m.x = x; m.z = z; }

function killMech(sim, m) {
  m.protect = 0;
  m.shield = 0;
  const part = m.def.corePart;
  damageMech(sim, m, part, m.partHp[part] + 1, -1, m.x, m.z, m.x, 5, m.z);
}

/** The living monster of the wave (slot) or -1 */
function huntSlot(sim) {
  const list = sim.monsters.list;
  for (let i = 0; i < list.length; i++) if (list[i].alive) return i;
  return -1;
}

const evCopies = (s) => { const a = []; for (let k = 0; k < s.events.count; k++) a.push({ ...s.events.list[k] }); return a; };

/** Steps (idle) until an event matches, max ticks; every tick's events are collected; returns { found, evs } */
function stepUntil(s, max, pred) {
  const evs = [];
  for (let i = 0; i < max; i++) {
    s.step(null);
    const e = evCopies(s);
    evs.push(...e);
    if (e.some(pred)) return { found: true, evs };
  }
  return { found: false, evs };
}

/** Mech 0 presses upgrade branch b (an edge: a tick without it first); returns that tick's events */
function buy(s, b) {
  s.step(createCommand());
  const c = createCommand();
  c.upgrade = b + 1;
  s.step(c);
  return evCopies(s);
}

function hashRun(s, ticks) {
  const out = [];
  for (let t = 1; t <= ticks; t++) {
    s.step(null);
    if (t % HUNT_HASH_EVERY === 0) out.push(s.stateHash());
  }
  return out;
}

export async function hunterChecks({ check, log, balance, rules }) {
  const load = async (p) => (await fetch(p)).json();
  const data = { balance, rules, hunter: await load('../data/hunter.json'), arena: await load('../data/arenas/hunter_test.json') };

  // match / limits
  const b = hunterBalance(data);
  const lim = modeLimits(b, 'hunter');
  const m4 = resolveMatch(b, 'hunter');
  check(lim.coop && lim.hunter === true && lim.minMechs === 1 && lim.maxMechs === 4 && m4.coop && m4.hunter === true
    && m4.mechs.length === 4 && m4.mechs.every((e) => e.team === 0) && m4.defenseRespawnBetweenWaves === true
    && m4.arena === b.modes.hunter.arena && resolveMatch(b, 'defense').hunter === false,   // [C106] isle by default
  'C105: hunter = co-op (1..4, team 0), match.hunter, respawn between waves forced; defense keeps hunter false');

  // world: no building / portals / structures, points + upgrades open from the start
  const s = hunterSim(data, 'c105-world');
  const def = s.world.defense;
  const order = data.hunter.waves.order;
  check(s.core === null && def.core === null && def.portals.length === 0 && def.build === null && s.structures === null
    && !!s.crystals && !!s.upgrades && s.upgrades.unlocked === s.upgrades.def.maxLevel && !!s.defense.hunt
    && def.hunter.order.length === order.length && def.hunter.emerge.length === data.arena.hunter.emerge.length
    && def.types.length === Object.keys(data.hunter.monsters).filter((k) => !k.startsWith('_')).length,
  'C105: hunter world - no building, portals or structures; points, upgrades open (unlocked = maxLevel), hunt state',
  `types ${def.types.length}, emerge ${def.hunter.emerge.length}, unlocked ${s.upgrades?.unlocked}`);

  // wave 1 = order[0], one monster at an emerge point; HP x hpByMechs
  place(s.mechs[1], FAR.x, FAR.z);
  startHuntWave(s, 1);
  const slot = huntSlot(s);
  const m = slot >= 0 ? s.monsters.list[slot] : null;
  const h = s.defense.hunt;
  const em = h.emerge >= 0 ? def.hunter.emerge[h.emerge] : null;
  check(!!m && s.defense.alive === 1 && m.type === def.typeIndex[order[0]] && m.tier === 0 && h.slot === slot && h.id === m.id
    && h.maxHp === m.maxHp && !!em && Math.abs(m.x - em.x) < HUNT_EPS && Math.abs(m.z - em.z) < HUNT_EPS
    && huntType(def, 1) === def.typeIndex[order[0]] && s.defense.phase === DEFENSE_PHASE.ACTIVE,
  'C105: wave 1 = waves.order[0], exactly one monster, rising at an emerge point', m ? `${def.types[m.type].id} at ${m.x.toFixed(1)}, ${m.z.toFixed(1)}` : 'no monster');
  const s1 = hunterSim(data, 'c105-world', { allies: 0 });
  startHuntWave(s1, 1);
  const m1 = s1.monsters.list[huntSlot(s1)];
  const byMechs = data.hunter.waves.hpByMechs;
  check(!!m1 && Math.abs(m.maxHp / m1.maxHp - byMechs[1] / byMechs[0]) < HUNT_EPS,
    'C105: monster HP x waves.hpByMechs[mechs - 1] (2 mechs vs. solo)', `${m.maxHp.toFixed(0)} / ${m1?.maxHp.toFixed(0)}`);

  // the nearest mech is its target (no building to walk to)
  place(s.mechs[0], em.x * 0.5, em.z * 0.5); place(s.mechs[1], -em.x * 0.5, -em.z * 0.5);
  for (let i = 0; i < s.hz; i++) s.step(null);
  check(m.target === 0, 'C105: the monster goes for the nearest mech', `target ${m.target}`);

  // points: mech 0 deals SHARE_A, is destroyed, mech 1 the rest + the kill; paid at the wave end, the dead one too
  const sp = hunterSim(data, 'c105-points', { options: { defenseDeathWipe: true } });
  place(sp.mechs[0], FAR.x, FAR.z); place(sp.mechs[1], -FAR.x, FAR.z);
  startHuntWave(sp, 1);
  const ps = huntSlot(sp);
  const pm = sp.monsters.list[ps];
  damageMonster(sp, ps, pm.maxHp * SHARE_A, 0, pm.x, 2, pm.z);
  killMech(sp, sp.mechs[0]);
  sp.step(null);
  for (let i = 0; i < sp.hz; i++) sp.step(null);   // 1 s of the running wave: the wreck stays down
  const waits = respawnWaitsForBreak(sp, 0) && !sp.mechs[0].alive;
  damageMonster(sp, ps, 1e9, 1, pm.x, 2, pm.z);
  // QA C105: the wreck may come back in the very tick the wave ends (respawn of the break): that tick's events are kept
  const cleared = stepUntil(sp, 3, (e) => e.type === EV.WAVE_CLEARED);
  const P = data.hunter.hunter.points;
  const pay = (i, reason) => cleared.evs.filter((e) => e.type === EV.POINTS && e.a === i && e.b === reason).reduce((a, e) => a + e.c, 0);
  const a0 = pay(0, POINTS_REASON.HUNT_DAMAGE), a1 = pay(1, POINTS_REASON.HUNT_DAMAGE), k1 = pay(1, POINTS_REASON.HUNT_KILL);
  const want0 = Math.round(SHARE_A * 100 * P.perPercent), want1 = Math.round((1 - SHARE_A) * 100 * P.perPercent);
  check(cleared.found && waits && a0 === want0 && a1 === want1 && k1 === P.killBonus
    && pay(0, POINTS_REASON.HUNT_KILL) === 0 && Math.abs(sp.defense.points[0] - want0) < HUNT_EPS
    && Math.abs(sp.defense.points[1] - want1 - P.killBonus) < HUNT_EPS && sp.defense.hunt.killer === 1,
  'C105: points at the wave end - floor(% x perPercent) each (sum 100), killBonus to the killer, the destroyed mech paid too',
  `mech 0 ${a0} (want ${want0}), mech 1 ${a1} + ${k1} (want ${want1} + ${P.killBonus}), waited for the break ${waits}`);

  // respawn only in the break: mech 0 stayed down through the wave (waits), comes back with or after WAVE_CLEARED
  // (QA C105: the same tick - WAVE_CLEARED is pushed before the respawn, so it comes first in the list)
  const isBack = (e) => e.type === EV.MECH_RESPAWN && e.a === 0;
  const clearAt = cleared.evs.findIndex((e) => e.type === EV.WAVE_CLEARED);
  const backAt = cleared.evs.findIndex(isBack);
  const back = backAt >= 0 ? { found: backAt > clearAt } : stepUntil(sp, HUNT_WAIT_TICKS, isBack);
  check(waits && back.found && sp.mechs[0].alive && sp.defense.phase === DEFENSE_PHASE.BREAK,
    'C105: the destroyed mech waits for the end of the wave, then respawns',
    `alive ${sp.mechs[0].alive}, respawn ${backAt >= 0 ? 'in the wave-end tick' : 'later'}`);

  // every mech down during the wave = the round is lost (no rescue respawn)
  const sl = hunterSim(data, 'c105-lost', { allies: 1 });
  place(sl.mechs[0], FAR.x, FAR.z); place(sl.mechs[1], -FAR.x, FAR.z);
  startHuntWave(sl, 1);
  killMech(sl, sl.mechs[0]);
  for (let i = 0; i < 3; i++) sl.step(null);
  const aliveOne = sl.winnerTeam < 0;
  killMech(sl, sl.mechs[1]);
  for (let i = 0; i < 3; i++) sl.step(null);
  check(aliveOne && sl.winnerTeam === TEAM.MONSTERS,
    'C105: one mech down - the hunt goes on; every mech down during the wave - the monsters win', `winner ${sl.winnerTeam}`);

  // upgrades without the lock: level 1 bought before any wave
  const su = hunterSim(data, 'c105-upg', { allies: 0 });
  su.defense.points[0] = upgradeCost(su.upgrades.def, 1) + upgradeCost(su.upgrades.def, 2);
  const e1 = buy(su, 0);
  const e2 = buy(su, 0);
  const upOk = e1.some((e) => e.type === EV.UPGRADE && e.a === 0 && e.c === 1) && e2.some((e) => e.type === EV.UPGRADE && e.c === 2);
  const locked = [...e1, ...e2].some((e) => e.type === EV.UPGRADE_DENIED && e.b === UPGRADE_DENY.LOCKED);
  check(upOk && !locked && upgradeLevel(su, 0, 0) === 2 && su.defense.wave === 0,
    'C105: upgrades without the boss lock (levels 1-2 bought before the first wave)', `level ${upgradeLevel(su, 0, 0)}`);

  // the cycle: after waves.order the same order again, one tier bigger (at most the last tier)
  const n = order.length;
  const st = hunterSim(data, 'c105-tier', { allies: 0 });
  place(st.mechs[0], FAR.x, FAR.z);
  startHuntWave(st, n + 1);
  const mt = st.monsters.list[huntSlot(st)];
  const lastTier = def.tiers.length - 1;
  check(!!mt && mt.type === def.typeIndex[order[0]] && mt.tier === 1 && huntTier(def, n) === 0 && huntType(def, n) === def.typeIndex[order[n - 1]]
    && huntTier(def, n * 50 + 1) === lastTier && mt.maxHp > m1.maxHp,
  'C105: wave order + 1 = order[0] again one tier bigger (stronger); the tier stops at the last one',
  `wave ${n + 1}: ${mt ? def.types[mt.type].id : '-'} tier ${mt?.tier}, HP ${mt?.maxHp.toFixed(0)}`);

  // determinism: 4 bots hunting, same seed -> same hashes
  const detA = hunterSim(data, 'c105-det', { allies: 3, brains: true, auto: true, patch: null });
  const detB = hunterSim(data, 'c105-det', { allies: 3, brains: true, auto: true, patch: null });
  const ha = hashRun(detA, HUNT_DET_TICKS), hb = hashRun(detB, HUNT_DET_TICKS);
  const diff = ha.findIndex((x, i) => x !== hb[i]);
  check(diff === -1 && detA.defense.wave >= 1,
    'C105: determinism - 4 bots hunting, same seed -> same state hashes',
    diff === -1 ? `${ha.length} hashes, wave ${detA.defense.wave}, monster kills ${detA.defense.killedTotal}` : `first difference at sample ${diff}`);
  log(`     C105 bots: wave ${detA.defense.wave} after ${HUNT_DET_TICKS / detA.hz} s, points ${Array.from(detA.defense.points ?? []).map((x) => Math.round(x)).join('/')}`);

  await hunterRandomChecks({ check, log, data });   // [C115] rows 'C115:' (sim-test.js calls only hunterChecks)
  await hunterRulesChecks({ check, log, data });    // [C134] rows 'C134:'
}

// ------------------------------------------------------------------------------------------------ [C107] attacks

const C107_TYPES = 11;                           // monsters of data/hunter.json, each with bite + leap + ranged + agility
const C107_BASE = Object.freeze({ x: -60, z: -85 });   // hunter_test: open ground, no obstacle within 30 m
const C107_OTHER = Object.freeze({ x: 60, z: -85 });   // a second mech, far from the first
const C107_HALF_TICK = 0.5;                      // a timer of half a tick ends in the next step
const C107_NEVER = 1e6;                          // a cooldown / timer that never runs out in a check
const C107_TOL = 1e-6;
const C107_MOVE_TOL = 1e-3;                      // knock-back distances (float sums of the steps)
const C107_DODGE_TOL = 0.2;                      // m: dodge distance (collision / snapping)
const C107_LAND_D = 3;                           // m from a landing centre to the mech in the landing checks
const C107_ACCEL_TICKS = 60;                     // ticks of full throttle before the lead check (the mech is running)
const C107_AIR_ALT = 10;                         // m: feet of the "flying" mech in the air check
const C107_SHIELD_DIRS = 8;                      // landing directions tried round the shielded mech
const C107_LOW_WALL = Object.freeze({ x: -30, z: -55 });   // hunter_test obstacle h 3.5 (a leap clears it)
const C107_TALL_BOX = Object.freeze({ x: 0, z: -20 });     // hunter_test obstacle h 10 (above every arc)
const C107_ISLE_TICKS = 30 * 150;                // 4 bots on the isle: the first wave (30 s break) and its fight
const C107_DEF_TICKS = 30 * 90;                  // Defense equivalence: a wave of bots
const C107_LOG_ATTACKS = ['bite', 'leap', 'ranged'];
const C107_CORNER_GAP = 2;                       // m from the monster's body to the arena square in the corner check

/** A hunter sim whose wave 1 is typeId; mech 0 at C107_BASE (others at C107_OTHER), protection off; { s, m, t, o, def } */
function huntOne(data, typeId, seed, { allies = 0, balance = null, patch = null } = {}) {
  const d2 = { ...data, balance: balance ?? data.balance };
  // [C109 QA] the C107 checks predate the knock-down: pin.chance 0 (a pinned mech is not thrown); C109's patch sets its own
  const s = hunterSim(d2, seed, { allies, patch: (d) => {
    isolated(d); d.waves.order = [typeId];
    if (d.pin) d.pin.chance = 0;
    return patch ? patch(d) : d;
  } });
  for (let i = 0; i < s.mechs.length; i++) {
    const o = s.mechs[i];
    o.protect = 0;
    const p = i === 0 ? C107_BASE : C107_OTHER;
    o.x = o.prevX = p.x; o.z = o.prevZ = p.z;
  }
  startHuntWave(s, 1);
  const slot = huntSlot(s);
  const m = s.monsters.list[slot];
  const def = s.world.defense;
  return { s, m, t: def.types[m.type], o: s.mechs[0], def };
}

/** Ends the rise, no attack / dodge until the check says so: walking, no think pending */
function settle(m) {
  m.state = MONSTER_STATE.WALK; m.y = 0; m.timer = 0; m.atk = -1;
  m.thinkTimer = C107_NEVER; m.dodgeT = 0; m.dodgeCool = C107_NEVER; m.dodgeWant = false;
}

/** Monster m on mech o's +x side with the ground gap `edge`, facing it (forward = (-sin yaw, -cos yaw)) */
function besides(s, m, o, edge) {
  m.x = o.x + edge + m.radius + s.rules.mech.radius; m.z = o.z;
  m.yaw = Math.PI / 2;
}

/** The choice at one think with the gap `edge` and cooldowns `cool`: the attack index of its wind-up, -1 = none */
function choiceAt(s, m, o, edge, cool) {
  settle(m);
  for (let k = 0; k < m.cool.length; k++) m.cool[k] = cool[k] ?? 0;
  besides(s, m, o, edge);
  m.thinkTimer = 0;
  s.step(null);
  return m.state === MONSTER_STATE.WINDUP ? m.atk : -1;
}

/** Attack k starts now (its wind-up ends in the next step) at mech 0 */
function forceStrike(s, m, k) {
  m.state = MONSTER_STATE.WINDUP; m.atk = k; m.timer = s.dt * C107_HALF_TICK;
  m.target = 0; m.strikeTarget = 0; m.thinkTimer = C107_NEVER;
}

/** Leap k of m lands at (cx, cz) in the next step (it comes from its landing radius away on the +x side) */
function forceLand(s, m, k, cx, cz) {
  const at = s.world.defense.types[m.type].attacks[k];
  m.state = MONSTER_STATE.LEAP; m.atk = k; m.y = 0; m.thinkTimer = C107_NEVER;
  m.leapSX = cx + at.radius; m.leapSZ = cz; m.leapEX = cx; m.leapEZ = cz;
  m.x = m.leapSX; m.z = m.leapSZ;
  m.leapT = at.flight; m.timer = s.dt * C107_HALF_TICK;
}

const attackOf = (evs, slot, mech) => evs.find((e) => e.type === EV.MONSTER_ATTACK && e.a === slot && e.b === mech);
const hpOf = (o) => o.hp + o.shield;

/** Mech o is landed on C107_LAND_D m from the +x side (direction angle `ang` round it when given): what happened */
function landOn(s, m, o, ang = 0) {
  const t = s.world.defense.types[m.type];
  const k = t.leap;
  const cx = o.x + Math.cos(ang) * C107_LAND_D, cz = o.z + Math.sin(ang) * C107_LAND_D;
  const x0 = o.x, z0 = o.z, hp0 = hpOf(o);
  forceLand(s, m, k, cx, cz);
  s.step(null);
  const evs = evCopies(s);
  const at = t.attacks[k];
  const reach = at.radius + s.rules.mech.radius;
  const share = 1 - at.falloff * (C107_LAND_D / reach);
  return { evs, at, share, moved: Math.hypot(o.x - x0, o.z - z0), ux: (o.x - x0), uz: (o.z - z0), hpLost: hp0 - hpOf(o),
    land: evs.find((e) => e.type === EV.MONSTER_LAND && e.a === m.slot), hit: attackOf(evs, m.slot, o.index),
    dirX: -Math.cos(ang), dirZ: -Math.sin(ang) };
}

export async function hunterAttackChecks({ check, log, balance, rules }) {
  const load = async (p) => (await fetch(p)).json();
  const data = { balance, rules, hunter: await load('../data/hunter.json'), arena: await load('../data/arenas/hunter_test.json') };
  const mechR = rules.mech.radius;

  // data: 11 types with bite (first = the legacy t.attack), leap, ranged and agility; first cooldowns at the spawn
  const L = huntOne(data, 'leaper', 'c107-data');
  const types = L.def.types;
  const bad = types.filter((t) => !(t.hunt && t.attacks.length === 3 && t.attacks[0].hunt === HUNT_ATTACK.BITE
    && t.leap >= 0 && t.attacks[t.leap].hunt === HUNT_ATTACK.LEAP && t.hasRanged && !!t.agility && !t.attack.ranged
    && t.attacks.every((a) => a.cooldown > 0 && a.maxRange >= a.minRange)));
  const coolOk = L.m.cool.every((c, k) => k >= L.t.attacks.length || Math.abs(c - L.t.attacks[k].firstCooldown) < C107_TOL);
  check(types.length === C107_TYPES && bad.length === 0 && coolOk && L.m.dmgMul > 0,
    'C107: data - every hunter type has bite + leap + ranged and agility; the spawn starts the first cooldowns',
    bad.length ? `bad: ${bad.map((t) => t.id).join(', ')}` : `${types.length} types, cooldowns ${L.m.cool.map((c) => c.toFixed(1)).join('/')}`);

  // rising out of the sea: under the ground, rising, no attack even next to its mech, then walking at y 0
  const E = huntOne(data, 'leaper', 'c107-emerge');
  const em = E.m;
  const y0 = em.y, eSecs = E.def.hunter.emergeSeconds;
  besides(E.s, em, E.o, 1);
  em.cool.fill(0);
  const riseTicks = Math.floor(eSecs * E.s.hz) - 2;
  let riseWindup = false, rising = true, yPrev = em.y;
  for (let i = 0; i < riseTicks; i++) {
    E.s.step(null);
    if (evCopies(E.s).some((e) => e.type === EV.MONSTER_WINDUP && e.a === em.slot)) riseWindup = true;
    if (em.y < yPrev - C107_TOL) rising = false;
    yPrev = em.y;
  }
  const midState = em.state, midY = em.y;
  for (let i = 0; i < 4; i++) E.s.step(null);
  check(y0 < 0 && midState === MONSTER_STATE.EMERGE && midY > y0 && midY < 0 && rising && !riseWindup
    && em.state !== MONSTER_STATE.EMERGE && em.y === 0,
  'C107: the monster rises out of the sea (y < 0 -> 0) without attacking, then hunts',
  `y ${y0.toFixed(2)} -> ${midY.toFixed(2)} -> ${em.y}, state ${em.state}`);

  // [C107 review] killed while rising (y < 0): it comes up to the ground while dying, never jumps there
  const K = huntOne(data, 'leaper', 'c107-emerge-kill');
  const km = K.m;
  const ky0 = km.y;
  damageMonster(K.s, km.slot, km.hp + 1, 0, km.x, 0, km.z);
  K.s.step(null);
  const ky1 = km.y;
  // [C132] the giants die over ARENA_DEFENSE.hunter.dyingSeconds (3.5 s, was the Defense 0.9 s): wait 1 s longer than that
  const dieTicks = Math.ceil(((rules.defense.hunter.dyingSeconds ?? rules.defense.dyingSeconds) + 1) * K.s.hz);
  for (let i = 0; i < dieTicks && km.active; i++) K.s.step(null);
  const fallStep = rules.defense.hunter.attacks.dyingFallSpeed * K.s.dt;
  check(ky0 < 0 && !km.alive && ky1 > ky0 && ky1 <= ky0 + fallStep + C107_TOL && (!km.active || km.y === 0),
    'C107: a monster killed while rising comes up to the ground at dyingFallSpeed (no jump)',
    `y ${ky0.toFixed(2)} -> ${ky1.toFixed(2)} -> ${km.y}`);

  // the choice by distance and cooldown (leaper: bite <= 5, leap 8-40, ranged 20-70 with a line of sight)
  // [2026-12-16] signatures forced off: the leaper's slime (on in the data) would replace its plain ranged attack
  const C = huntOne(data, 'leaper', 'c107-choice', { patch: allSigsOff });
  const cm = C.m, ct = C.t, lp = ct.leap;
  const rg = ct.attacks.findIndex((a) => a.ranged);
  const never = (k) => { const a = [0, 0, 0]; a[k] = C107_NEVER; return a; };
  const picks = {
    biteClose: choiceAt(C.s, cm, C.o, 3, [0, 0, 0]),
    leapMid: choiceAt(C.s, cm, C.o, 15, [0, 0, 0]),
    leapNoRanged: choiceAt(C.s, cm, C.o, 30, never(rg)),
    rangedNoLeap: choiceAt(C.s, cm, C.o, 30, never(lp)),
    rangedFar: choiceAt(C.s, cm, C.o, 55, [0, 0, 0]),
    noneFar: choiceAt(C.s, cm, C.o, 55, never(rg)),
    noneBiteCool: choiceAt(C.s, cm, C.o, 3, never(0)),
  };
  check(picks.biteClose === 0 && picks.leapMid === lp && picks.leapNoRanged === lp && picks.rangedNoLeap === rg
    && picks.rangedFar === rg && picks.noneFar === -1 && picks.noneBiteCool === -1,
  'C107: attack choice by the gap and the cooldowns (bite close, leap in its window, ranged far; none while cooling)',
  JSON.stringify(picks));

  // ranged: fired after its wind-up (MONSTER_FIRE d = its index), its cooldown starts at the shot
  const pr = choiceAt(C.s, cm, C.o, 55, [0, 0, 0]);
  const fr = stepUntil(C.s, C.s.hz * 2, (e) => e.type === EV.MONSTER_FIRE && e.a === cm.slot);
  const fe = fr.evs.find((e) => e.type === EV.MONSTER_FIRE && e.a === cm.slot);
  check(pr === rg && !!fe && fe.d === rg && Math.abs(cm.cool[rg] - ct.attacks[rg].cooldown) < C107_TOL,
    'C107: ranged attack fires after its wind-up and only then starts its cooldown', `fire d ${fe?.d}, cooldown ${cm.cool[rg]?.toFixed(2)}`);

  // bite: its damage x tier / difficulty, the C108 hook bits (pin, no leap)
  const B = huntOne(data, 'leaper', 'c107-bite');
  const bk = choiceAt(B.s, B.m, B.o, 2, [0, C107_NEVER, C107_NEVER]);
  const hpB = hpOf(B.o);
  const br = stepUntil(B.s, B.s.hz * 2, (e) => e.type === EV.MONSTER_ATTACK && e.a === B.m.slot);
  const be = attackOf(br.evs, B.m.slot, 0);
  const bDmg = B.t.attacks[0].damage * B.m.dmgMul;
  check(bk === 0 && !!be && Math.abs(be.c - bDmg) < C107_TOL && (be.v & HUNT_HOOK.PIN) !== 0 && (be.v & HUNT_HOOK.LEAP) === 0
    && hpOf(B.o) < hpB,
  'C107: bite hits its mech for damage x dmgMul (hook bits: PIN, not LEAP)', `damage ${be?.c?.toFixed(1)} / ${bDmg.toFixed(1)}, bits ${be?.v}`);

  // leap at the predicted point: a running mech, its velocity x flight x lead ahead; lands there, arcs on the way
  const P = huntOne(data, 'leaper', 'c107-lead');
  const pm = P.m, po = P.o, pat = P.t.attacks[P.t.leap];
  settle(pm); pm.state = MONSTER_STATE.RECOVER; pm.timer = C107_NEVER;
  po.legYaw = po.prevLegYaw = 0; po.twist = po.prevTwist = 0;
  const run = createCommand();
  run.throttle = 1;
  for (let i = 0; i < C107_ACCEL_TICKS; i++) P.s.step(run);
  besides(P.s, pm, po, 20);
  forceStrike(P.s, pm, P.t.leap);
  P.s.step(run);
  const le = evCopies(P.s).find((e) => e.type === EV.MONSTER_LEAP && e.a === pm.slot);
  const ahead = (pat.flight * pat.lead) / P.s.dt;
  const ex = po.x + (po.x - po.prevX) * ahead, ez = po.z + (po.z - po.prevZ) * ahead;
  const vel = Math.hypot(po.x - po.prevX, po.z - po.prevZ) * P.s.hz;
  let maxY = 0, landed = null;
  for (let i = 0; i < P.s.hz * 2 && !landed; i++) {
    P.s.step(run);
    if (pm.y > maxY) maxY = pm.y;
    landed = evCopies(P.s).find((e) => e.type === EV.MONSTER_LAND && e.a === pm.slot) ?? null;
  }
  check(!!le && le.b === P.t.leap && vel > 1 && Math.abs(le.x - ex) < C107_TOL && Math.abs(le.z - ez) < C107_TOL
    && !!landed && Math.abs(landed.x - le.x) < C107_TOL && Math.abs(landed.z - le.z) < C107_TOL
    && maxY > pat.arcHeight * 0.9 && maxY <= pat.arcHeight + C107_TOL && pm.y === 0 && pm.state === MONSTER_STATE.RECOVER,
  'C107: leap aims where the running mech will be (velocity x flight x lead), arcs and lands exactly there',
  le ? `mech ${vel.toFixed(1)} m/s, aim ${le.x.toFixed(2)}, ${le.z.toFixed(2)} / ${ex.toFixed(2)}, ${ez.toFixed(2)}, top ${maxY.toFixed(2)} m` : 'no leap');

  // landing: damage + knock-back x (1 - falloff x share) away from the centre; a mech outside the circle untouched
  const D = huntOne(data, 'leaper', 'c107-land', { allies: 1 });
  settle(D.m);
  const o1 = D.s.mechs[1];
  const o1x = o1.x, o1z = o1.z, hp1 = hpOf(o1);
  const ld = landOn(D.s, D.m, D.o);
  const kExp = ld.at.knockback * ld.share;
  check(!!ld.land && ld.land.d === 1 && !!ld.hit && Math.abs(ld.hit.c - ld.at.damage * D.m.dmgMul * ld.share) < C107_TOL
    && (ld.hit.v & HUNT_HOOK.LEAP) !== 0 && ld.hpLost > 0 && Math.abs(ld.moved - kExp) < C107_MOVE_TOL
    && Math.abs(ld.ux / ld.moved - ld.dirX) < C107_MOVE_TOL && !attackOf(ld.evs, D.m.slot, 1)
    && o1.x === o1x && o1.z === o1z && hpOf(o1) === hp1,
  'C107: landing hurts and throws the mech in its circle (x falloff share), not the one outside',
  `thrown ${ld.moved.toFixed(3)} / ${kExp.toFixed(3)} m, damage ${ld.hit?.c?.toFixed(1)}, hits ${ld.land?.d}`);

  // a mech in the air (feet above leapAirTolerance) is missed
  const A = huntOne(data, 'leaper', 'c107-air');
  settle(A.m);
  A.o.alt = C107_AIR_ALT;
  const la = landOn(A.s, A.m, A.o);
  check(!!la.land && la.land.d === 0 && !la.hit && Math.abs(la.ux) < C107_TOL,
    'C107: landing misses a mech in the air (jump / flight / roof)', `hits ${la.land?.d}`);
  A.o.alt = 0;

  // an arm shield facing the landing blocks it: BLOCKED + SHIELD bit, thrown x blockedKnockShare
  const shieldBal = JSON.parse(JSON.stringify(balance));
  shieldBal.mechs.standard.armShields = [{ hp: 200, absorb: 0.5 }, null];
  let blocked = null;
  for (let i = 0; i < C107_SHIELD_DIRS && !blocked; i++) {
    const S = huntOne(data, 'leaper', `c107-shield-${i}`, { balance: shieldBal });
    settle(S.m);
    S.o.legYaw = S.o.prevLegYaw = 0; S.o.twist = S.o.prevTwist = 0;
    const r = landOn(S.s, S.m, S.o, (i / C107_SHIELD_DIRS) * 2 * Math.PI);
    if (r.hit && (r.hit.f & EV_FLAG.BLOCKED)) blocked = r;
  }
  const bShare = rules.defense.hunter.attacks.blockedKnockShare;
  check(!!blocked && (blocked.hit.v & HUNT_HOOK.SHIELD) !== 0
    && Math.abs(blocked.moved - blocked.at.knockback * blocked.share * bShare) < C107_MOVE_TOL,
  'C107: arm shield blocks a landing (BLOCKED, hook bit SHIELD) and halves the throw',
  blocked ? `thrown ${blocked.moved.toFixed(3)} m, bits ${blocked.hit.v}` : 'no direction blocked');

  // lunge (arcHeight 0) stops short of an obstacle; a leap clears a low wall but not a box above its arc
  const obs = data.arena.obstacles;
  const tall = obs.find((b) => b.x === C107_TALL_BOX.x && b.z === C107_TALL_BOX.z);
  const margin = rules.defense.hunter.attacks.leapStopMargin;
  const leapAt = (typeId, seed, mx, mz, ox, oz) => {
    const Q = huntOne(data, typeId, seed);
    settle(Q.m);
    Q.o.x = Q.o.prevX = ox; Q.o.z = Q.o.prevZ = oz;
    Q.m.x = mx; Q.m.z = mz; Q.m.yaw = Math.PI;   // facing +z
    forceStrike(Q.s, Q.m, Q.t.leap);
    Q.s.step(null);
    return { e: evCopies(Q.s).find((e) => e.type === EV.MONSTER_LEAP && e.a === Q.m.slot), r: Q.m.radius };
  };
  const tallMinZ = tall ? tall.z - tall.d / 2 : 0;
  const lunge = leapAt('sailback', 'c107-lunge', tall?.x ?? 0, tallMinZ - 16, tall?.x ?? 0, tallMinZ + 15);
  const over = leapAt('leaper', 'c107-over', C107_LOW_WALL.x, C107_LOW_WALL.z - 20, C107_LOW_WALL.x, C107_LOW_WALL.z + 15);
  const stopTall = leapAt('leaper', 'c107-tall', tall?.x ?? 0, tallMinZ - 16, tall?.x ?? 0, tallMinZ + 15);
  check(!!tall && !!lunge.e && lunge.e.z <= tallMinZ - lunge.r - margin + C107_TOL
    && !!over.e && Math.abs(over.e.z - (C107_LOW_WALL.z + 15)) < C107_TOL
    && !!stopTall.e && stopTall.e.z <= tallMinZ - stopTall.r - margin + C107_TOL,
  'C107: lunge stops short of an obstacle; a leap clears a low wall, not a box taller than its arc',
  `lunge ${lunge.e?.z.toFixed(2)}, over ${over.e?.z.toFixed(2)}, tall ${stopTall.e?.z.toFixed(2)} (box from ${tallMinZ})`);

  // [C107 review] never out of the arena (hunter_test, a square without water): its mech gone, a leap straight ahead
  // into a corner lands inside half - its radius on both axes
  const W = huntOne(data, 'leaper', 'c107-corner', { allies: 1 });   // mech 1 lives on (the round goes on)
  settle(W.m);
  killMech(W.s, W.o);
  const half = W.s.world.arena.half, wr = W.m.radius;
  W.m.x = -half + wr + C107_CORNER_GAP; W.m.z = -half + wr + C107_CORNER_GAP;
  W.m.yaw = Math.PI / 4;   // forward (-sin, -cos) = into the (-x, -z) corner
  forceStrike(W.s, W.m, W.t.leap);
  W.s.step(null);
  const we = evCopies(W.s).find((e) => e.type === EV.MONSTER_LEAP && e.a === W.m.slot);
  const lim = half - wr + C107_TOL;
  check(!!we && Math.abs(we.x) <= lim && Math.abs(we.z) <= lim && we.d === -1,
    'C107: a leap never lands outside the arena (corner of hunter_test)', we ? `landing ${we.x.toFixed(2)}, ${we.z.toFixed(2)} (limit ${(half - wr).toFixed(2)})` : 'no leap');

  // dodge after a hit (dodgeOnHit 1): dodgeDistance sideways in dodgeSeconds, no attack meanwhile
  const G = huntOne(data, 'leaper', 'c107-dodge', { patch: (d) => { d.monsters.leaper.agility.dodgeOnHit = 1; return d; } });
  const gm = G.m, ga = G.t.agility;
  settle(gm);
  gm.cool.fill(C107_NEVER); gm.dodgeCool = 0;
  besides(G.s, gm, G.o, 12);
  damageMonster(G.s, gm.slot, 1, 0, gm.x, 2, gm.z);
  const gx = gm.x, gz = gm.z;
  gm.thinkTimer = 0;
  const dTicks = Math.ceil(ga.dodgeSeconds * G.s.hz - C107_TOL);
  for (let i = 0; i < dTicks; i++) G.s.step(null);
  const side = Math.abs(gm.z - gz), fwd = Math.abs(gm.x - gx);
  check(gm.dodgeCool > 0 && Math.abs(side - ga.dodgeDistance) < C107_DODGE_TOL && fwd < C107_DODGE_TOL
    && gm.state === MONSTER_STATE.WALK,
  'C107: a hit makes an agile monster dodge sideways (dodgeDistance in dodgeSeconds)',
  `sideways ${side.toFixed(2)} / ${ga.dodgeDistance} m, forward ${fwd.toFixed(2)} m`);

  // the isle: 4 bots, never a landing in the deep water (radius - its body), same seed = same hashes
  const isle = await load('../data/arenas/isle.json');
  const dataIsle = { ...data, arena: isle };
  const iA = hunterSim(dataIsle, 'c107-isle', { allies: 3, brains: true, auto: true, patch: null });
  const iB = hunterSim(dataIsle, 'c107-isle', { allies: 3, brains: true, auto: true, patch: null });
  const deepW = iA.world.arena.water;   // [C134] the irregular edge: deepRadiusAt in the landing's direction
  const used = [0, 0, 0];
  let wet = 0, leaps = 0, diffAt = -1, n = 0;
  for (let tck = 1; tck <= C107_ISLE_TICKS; tck++) {
    iA.step(null); iB.step(null);
    for (let k = 0; k < iA.events.count; k++) {
      const e = iA.events.list[k];
      if (e.type === EV.MONSTER_WINDUP && e.d >= 0) {
        const tt = iA.world.defense.types[iA.monsters.list[e.a].type];
        if (tt.hunt && tt.attacks[e.d]) used[tt.attacks[e.d].hunt - 1]++;
      }
      if (e.type === EV.MONSTER_LEAP) {
        leaps++;
        const r = iA.monsters.list[e.a].radius;
        if (Math.hypot(e.x, e.z) > deepRadiusAt(deepW, e.x, e.z) - r + C107_TOL) wet++;
      }
    }
    if (tck % HUNT_HASH_EVERY === 0) { if (diffAt < 0 && iA.stateHash() !== iB.stateHash()) diffAt = n; n++; }
  }
  check(wet === 0 && diffAt === -1 && iA.defense.wave >= 1,
    'C107: isle, 4 bots - no leap lands in the deep water; same seed -> same hashes',
    `${leaps} leaps (${wet} wet), windups ${C107_LOG_ATTACKS.map((x, i) => `${x} ${used[i]}`).join(', ')}, ${diffAt < 0 ? `${n} hashes` : `first difference at ${diffAt}`}`);

  // Defense unchanged: data with attacks: [attack] (one Defense attack) plays exactly as attack (same hashes)
  const defData = await load('../data/defense.json');
  const defArena = await load('../data/arenas/defense.json');
  const defSim = (asList) => {
    const d = JSON.parse(JSON.stringify(defData));
    if (asList) for (const [id, t] of Object.entries(d.monsters)) {
      if (id.startsWith('_') || !t.attack) continue;
      t.attacks = [t.attack];
      delete t.attack;
    }
    const b = { ...balance, defense: d };
    return new ArenaSim({ balance: b, arena: defArena, rules, seed: 'c107-defense', createBrain, autoPlayer: true,
      match: resolveMatch(b, 'defense', { allies: 3 }) });
  };
  const dA = defSim(false), dB = defSim(true);
  const typesSame = dA.world.defense.types.every((t) => !t.hunt && t.attacks.length === 1 && t.attacks[0] === t.attack && t.leap === -1);
  const ha = hashRun(dA, C107_DEF_TICKS), hb = hashRun(dB, C107_DEF_TICKS);
  const dd = ha.findIndex((x, i) => x !== hb[i]);
  check(typesSame && dd === -1 && dA.defense.wave >= 1,
    'C107: Defense unchanged - no hunt behaviour; attacks: [attack] = attack (same hashes)',
    dd === -1 ? `${ha.length} hashes, wave ${dA.defense.wave}` : `first difference at sample ${dd}`);
  log(`     C107 Defense hash after ${C107_DEF_TICKS / dA.hz} s (seed c107-defense): ${ha[ha.length - 1]} (compare with a pre-C107 copy)`);
}

// ------------------------------------------------------------------------------------------------ [C109] knock-down
const C109_FREQ_N = 400;            // forced bites of the frequency check
const C109_FREQ_SIGMAS = 4;         // tolerance of the pin share: this many standard deviations of a binomial
const C109_BITE_GAP = 2;            // m: ground gap monster - mech for a bite (leaper bite reach 5)
const C109_HOLD_SECONDS = 2;        // s of holding in the bite / no-movement checks
const C109_TWIST_TRY = 1;           // rad: the aim command tries this far off the legs (limit pin.twist)
const C109_FIRST_SHARE = 0.6;       // share of the release damage dealt first (still held)
const C109_TIMEOUT_S = 2;           // pin.maxSeconds of the timeout check
const C109_DET_TICKS = 30 * 150;    // 4 bots on the isle: 150 s
const C109_DET_CHANCE = 0.5;        // pin chance of the bot run (more knock-downs to watch)
const C109_TOL = 1e-6;
const C109_ANGLE_TOL = 1e-3;
const C109_OTHER_BEHIND = 6;        // m: the second mech of the hold check stands this far behind mech 0
const C109_HOLD_TOL = 0.05;        // m: the held monster's centre distance vs holdDist
const C109_AIM_TOL = 8 * Math.PI / 180;   // rad: head elevation vs holdAim (the head twitch turns it sideways)
const C109_SPOT = { x: 0, y: 0, z: 0, r: 0 };   // weakSpotCenter scratch
const C109_VIEW_TOL = 15 * Math.PI / 180;   // rad: the head's elevation vs the cockpit tilt (the jaws in the middle of the view)
const C109_LOW_TYPES = ['skimmer', 'hive'];   // [C109 C111] heads below the eye at wave 1 (the first: below even as a target)
const FIST_WEAPONS =Object.freeze(['fist', 'autocannon']);   // left arm a fist (fireLeft), right an autocannon

/** huntOne with pin.chance 1, the monster settled (no own attacks) on mech 0's +x side; forced bite -> knocked down */
function pinOne(data, seed, { allies = 0, balance = null, patch = null, bite = true } = {}) {
  const R = huntOne(data, 'leaper', seed, { allies, balance, patch: (d) => { d.pin.chance = 1; return patch ? patch(d) : d; } });
  settle(R.m);
  R.m.cool.fill(C107_NEVER);
  besides(R.s, R.m, R.o, C109_BITE_GAP);
  R.pinEv = null;
  if (bite) {
    forceStrike(R.s, R.m, 0);
    const r = stepUntil(R.s, R.s.hz, (e) => e.type === EV.MECH_PINNED);
    R.pinEv = r.evs.find((e) => e.type === EV.MECH_PINNED) ?? null;
  }
  return R;
}

/** Steps with command c (null = idle) for n ticks; returns the events */
function stepN(s, c, n) {
  const evs = [];
  for (let i = 0; i < n; i++) { s.step(c); evs.push(...evCopies(s)); }
  return evs;
}

const releasedOf = (evs) => evs.find((e) => e.type === EV.MECH_RELEASED) ?? null;

/**
 * [C109 C111] The holding monster R.m's head (holdPose's spot, as weakSpotCenter places it now) seen from the held mech
 * R.o's standing eye: elev (rad, < 0 below), h (m ahead), pose (the type's target: dist, aim, lie), lie (lieOf of the mech)
 */
function headView(R, rules) {
  const pose = holdPose(R.def, rules.mech, R.m.type, R.m.tier, R.m.scale, { dist: 0, aim: 0, lie: 0, spot: -1 });
  const eyeX = R.o.x - Math.sin(R.o.legYaw) * rules.mech.eyeForward, eyeZ = R.o.z - Math.cos(R.o.legYaw) * rules.mech.eyeForward;
  let elev = NaN, h = NaN;
  if (pose.spot >= 0) {
    weakSpotCenter(R.m, R.t, R.def.tiers[R.m.tier], pose.spot, C109_SPOT);
    h = Math.hypot(C109_SPOT.x - eyeX, C109_SPOT.z - eyeZ);
    elev = Math.atan2(C109_SPOT.y - rules.mech.eyeHeight, h);
  }
  return { elev, h, pose, lie: lieOf(R.s, R.o) };
}
const deg = (r) => (r * 180 / Math.PI).toFixed(1);

export async function hunterPinChecks({ check, log, balance, rules }) {
  const load = async (p) => (await fetch(p)).json();
  const data = { balance, rules, hunter: await load('../data/hunter.json'), arena: await load('../data/arenas/hunter_test.json') };
  const fistBal = JSON.parse(JSON.stringify(balance));
  fistBal.mechs.standard.weapons = [...FIST_WEAPONS];

  // data: the pin section prepared (degrees -> rad); a bite and a leap may knock down (at.pin)
  const D = pinOne(data, 'c109-data', { bite: false });
  const P = D.s.world.defense.pin;
  const raw = data.hunter.pin;
  const t0 = D.t;
  check(!!P && P.chance === 1 && Math.abs(P.twist - raw.twistDeg * Math.PI / 180) < C109_TOL
    && Math.abs(P.lie - raw.lieDeg * Math.PI / 180) < C109_TOL && P.releaseShare === raw.releaseShare
    && t0.attacks[0].pin === true && raw.chance > 0 && raw.chance < 1,
  'C109: data/hunter.json pin prepared (chance, ±twist, lie, release share); the bite is a pin attack',
  `chance ${raw.chance}, twist ${P?.twist.toFixed(4)} rad, lie ${P?.lie.toFixed(4)} rad, share ${P?.releaseShare}`);

  // frequency: forced bites on a standing mech (no melee, no raised shield) knock down at about pin.chance
  const F = huntOne(data, 'leaper', 'c109-freq', { patch: (d) => { d.pin.chance = data.hunter.pin.chance; return d; } });
  const chance = F.s.world.defense.pin.chance;
  let bites = 0, pins = 0;
  for (let i = 0; i < C109_FREQ_N; i++) {
    resetMech(F.o, true);
    F.o.x = F.o.prevX = C107_BASE.x; F.o.z = F.o.prevZ = C107_BASE.z;
    F.o.protect = 0;
    settle(F.m);
    F.m.cool.fill(C107_NEVER);
    besides(F.s, F.m, F.o, C109_BITE_GAP);
    forceStrike(F.s, F.m, 0);
    const r = stepUntil(F.s, F.s.hz, (e) => e.type === EV.MONSTER_ATTACK && e.a === F.m.slot && e.b === 0);
    const e = attackOf(r.evs, F.m.slot, 0);
    if (!e || !(e.v & HUNT_HOOK.PIN)) continue;
    bites++;
    if (F.o.downed > 0) pins++;
  }
  const share = bites > 0 ? pins / bites : 0;
  const sigma = Math.sqrt((chance * (1 - chance)) / Math.max(1, bites));
  check(bites > C109_FREQ_N * 0.9 && Math.abs(share - chance) <= C109_FREQ_SIGMAS * sigma,
    'C109: a pin attack knocks down at about pin.chance (sim.rng)',
    `${pins} / ${bites} = ${(share * 100).toFixed(1)} % (data ${(chance * 100).toFixed(0)} %, ±${(C109_FREQ_SIGMAS * sigma * 100).toFixed(1)})`);

  // knocked down: event, state, stats, facing the monster; at most one held (a second mech next to it stays up)
  const K = pinOne(data, 'c109-pin', { allies: 1 });
  const o1 = K.s.mechs[1];
  // behind mech 0 (the monster on its +x side): within reach of a free monster, but not in the way of the hold distance
  o1.x = o1.prevX = K.o.x - C109_OTHER_BEHIND; o1.z = o1.prevZ = K.o.z;
  o1.protect = 0;
  const face = Math.atan2(-(K.m.x - K.o.x), -(K.m.z - K.o.z));
  const faceErr = Math.abs(Math.atan2(Math.sin(K.o.legYaw - face), Math.cos(K.o.legYaw - face)));
  const kEvs = stepN(K.s, null, K.s.hz * C109_HOLD_SECONDS);
  const holdBites = kEvs.filter((e) => e.type === EV.MONSTER_ATTACK && e.a === K.m.slot && (e.v & HUNT_HOOK.HOLD) !== 0);
  const expBites = Math.floor(C109_HOLD_SECONDS / P.bitePeriod);
  check(!!K.pinEv && K.pinEv.a === 0 && K.pinEv.b === K.m.slot && K.o.downed > C109_HOLD_SECONDS - C109_ANGLE_TOL
    && K.o.pinnedBy === K.m.slot && K.m.state === MONSTER_STATE.BITE_HOLD && K.m.strikeTarget === 0
    && K.o.stats.pins === 1 && faceErr < C109_ANGLE_TOL && !(o1.downed > 0)
    && holdBites.every((e) => e.b === 0) && Math.abs(holdBites.length - expBites) <= 1,
  'C109: knocked down - MECH_PINNED, BITE_HOLD on it, faces the monster, bites every bitePeriod, the second mech stays up',
  `downed ${K.o.downed.toFixed(2)} s, bites ${holdBites.length} / ${expBites}, facing off ${faceErr.toFixed(4)} rad, mech 1 downed ${o1.downed}`);

  // [C109 QA] the monster pulls itself in over the mech: centre distance holdDist (closer than the bite's strike gap),
  // its head (holdPose's: the weak spot farthest forward) at the type's target elevation, the cockpit tilted to it
  // (C111: the target follows the real head - pin.holdAim for a tall one, less when the minimum distance pushes it out)
  const hd = Math.hypot(K.m.x - K.o.x, K.m.z - K.o.z);
  const strikeGap = K.m.radius + rules.mech.radius + K.t.attacks[0].maxRange;
  const kv = headView(K, rules);
  check(Math.abs(hd - K.m.holdDist) < C109_HOLD_TOL && Math.abs(K.m.holdDist - kv.pose.dist) < C109_HOLD_TOL
    && hd < strikeGap && Math.abs(kv.elev - kv.pose.aim) < C109_AIM_TOL && kv.pose.aim <= P.holdAim + C109_ANGLE_TOL
    && Math.abs(kv.lie - kv.pose.lie) < C109_ANGLE_TOL && Math.abs(kv.elev - kv.lie) < C109_VIEW_TOL,
  'C109 QA: the holding monster stands over the mech - holdDist, its head at the type\'s target, the cockpit tilted to it',
  `centre ${hd.toFixed(2)} / ${K.m.holdDist.toFixed(2)} m (bite gap ${strikeGap.toFixed(2)}), head ${deg(kv.elev)}° / target ${deg(kv.pose.aim)}° (pin.holdAim ${deg(P.holdAim)}°), cockpit ${deg(kv.lie)}°, ${kv.h.toFixed(2)} m ahead`);

  // [C109 C111] low heads (user 'Kamera dolu podle typu'): skimmer and hive at wave 1 have their head below the eye -
  // it stays below (target < 0 for the skimmer), the cockpit tilts DOWN to it (within pin.lieDown), the jaws in view
  for (const id of C109_LOW_TYPES) {
    const L = scaledOne(data, `c109-low-${id}`, C115_SMALL, 1, id);
    settle(L.m);
    L.m.cool.fill(C107_NEVER);
    besides(L.s, L.m, L.o, C109_BITE_GAP);
    forceStrike(L.s, L.m, 0);
    const lp = stepUntil(L.s, L.s.hz, (e) => e.type === EV.MECH_PINNED);
    stepN(L.s, null, L.s.hz * C109_HOLD_SECONDS);
    const ld = Math.hypot(L.m.x - L.o.x, L.m.z - L.o.z);
    const lv = headView(L, rules);
    check(lp.found && L.m.state === MONSTER_STATE.BITE_HOLD && L.o.downed > 0 && Math.abs(ld - L.m.holdDist) < C109_HOLD_TOL
      && Math.abs(lv.elev - lv.pose.aim) < C109_AIM_TOL && lv.pose.aim < P.holdAim - C109_AIM_TOL
      && (id !== C109_LOW_TYPES[0] || (lv.pose.aim < 0 && lv.lie < 0)) && lv.lie >= -P.lieDown - C109_ANGLE_TOL
      && Math.abs(lv.lie - lv.pose.lie) < C109_ANGLE_TOL && Math.abs(lv.elev - lv.lie) < C109_VIEW_TOL,
    `C109 C111: ${id} at wave ${C115_SMALL} - its low head at the type's target, the cockpit tilted down to it (jaws in view)`,
    `x${L.m.scale.toFixed(2)}: centre ${ld.toFixed(2)} / ${L.m.holdDist.toFixed(2)} m, head ${deg(lv.elev)}° / target ${deg(lv.pose.aim)}°, cockpit ${deg(lv.lie)}° (min −${deg(P.lieDown)}°), ${lv.h.toFixed(2)} m ahead`);
  }

  // [C109 QA] every type at wave 1 and the cap: the held mech's eye outside the DRAWN body (radius x pin.holdBodyShare
  // + holdEyeGap from the monster's centre; cragback at wave 9 had its eye inside the model), never inside the collision
  // circle + mech, the head's target within ±holdAim, the cockpit tilt within -lieDown .. lie
  const B = scaledOne(data, 'c109-body', C115_SMALL);
  const bd = B.def, mr = rules.mech, ef = mr.eyeForward ?? 0;
  const bodyBad = [], bodyRows = [];
  const bp = { dist: 0, aim: 0, lie: 0, spot: -1 };
  for (let k = 0; k < bd.types.length; k++) {
    for (const w of [C115_SMALL, C115_BIG]) {
      const sc = huntScale(bd, k, w);
      holdPose(bd, mr, k, 0, sc, bp);
      const r = bd.types[k].radius * sc;
      const eyeC = bp.dist - ef;   // the eye's distance from the monster's centre (on the line between them)
      const ok = eyeC >= r * bd.pin.holdBodyShare + bd.pin.holdEyeGap - C109_TOL && bp.dist >= r + mr.radius - C109_TOL
        && Math.abs(bp.aim) <= bd.pin.holdAim + C109_ANGLE_TOL && bp.lie >= -bd.pin.lieDown - C109_ANGLE_TOL
        && bp.lie <= bd.pin.lie + C109_ANGLE_TOL;
      const row = `${bd.types[k].id} w${w}: r ${r.toFixed(1)}, eye ${eyeC.toFixed(1)} m (${(eyeC / r).toFixed(2)} r), head ${deg(bp.aim)}°, cockpit ${deg(bp.lie)}°`;
      bodyRows.push(row);
      if (!ok) bodyBad.push(row);
    }
  }
  log(`C109 QA hold by type: ${bodyRows.join('; ')}`);
  check(bodyBad.length === 0 && bd.types.length > 0,
    'C109 QA: every type at wave 1 and the cap holds with the eye outside its drawn body (holdBodyShare), head / tilt in range',
    bodyBad.length ? bodyBad.join('; ') : `${bd.types.length} types x 2 waves`);

  // downed: no walking / turning, the torso within ±pin.twist, the pitch = command + lie; it still fires
  // [C109 QA] releaseShare 1: its own autocannon 2 m away would free it within a second (the check measures the hold)
  const M = pinOne(data, 'c109-move', { patch: (d) => { d.pin.releaseShare = 1; return d; } });
  const x0 = M.o.x, z0 = M.o.z, leg0 = M.o.legYaw;
  const c = createCommand();
  c.throttle = 1; c.turn = 1; c.strafe = 1; c.sprint = true;
  c.aimYaw = leg0 + C109_TWIST_TRY; c.aimPitch = 0; c.fireLeft = true;   // standard: autocannon left
  const mEvs = stepN(M.s, c, M.s.hz * C109_HOLD_SECONDS);
  const shots = mEvs.filter((e) => e.type === EV.FIRE && e.b === 0).length;
  const lie = M.o.pinLie;   // [C109 C111] the hold's tilt by the type's head (holdPose), not the standard pin.lie
  check(M.o.downed > 0 && Math.hypot(M.o.x - x0, M.o.z - z0) < C109_TOL && Math.abs(M.o.legYaw - leg0) < C109_TOL
    && Math.abs(M.o.twist) <= P.twist + C109_TOL && Math.abs(M.o.twist) > P.twist - C109_ANGLE_TOL
    && Math.abs(M.o.pitch - lie) < C109_ANGLE_TOL && shots > 0,
  'C109: downed - no walk / turn, torso stops at ±pin.twist, cockpit lies back by pin.lie, the guns fire',
  `moved ${Math.hypot(M.o.x - x0, M.o.z - z0).toFixed(4)} m, twist ${M.o.twist.toFixed(4)} / ${P.twist.toFixed(4)}, pitch ${M.o.pitch.toFixed(4)} / ${lie.toFixed(4)}, shots ${shots}`);

  // melee: a blow of the held mech throws the monster off at once (MELEE), the monster springs back; protection after
  const ML = pinOne(data, 'c109-melee', { balance: fistBal });
  const mc = createCommand();
  mc.aimYaw = ML.o.legYaw; mc.aimPitch = 0; mc.fireLeft = true;
  const mlEvs = stepN(ML.s, mc, 1);
  mc.fireLeft = false;
  mlEvs.push(...stepN(ML.s, mc, ML.s.hz * C109_HOLD_SECONDS));
  const rel = releasedOf(mlEvs);
  const gap = Math.hypot(ML.m.x - ML.o.x, ML.m.z - ML.o.z);
  check(!!rel && rel.a === 0 && rel.b === PIN_RELEASE.MELEE && ML.o.downed === 0 && ML.o.pinnedBy === -1
    && ML.m.state !== MONSTER_STATE.BITE_HOLD && gap > ML.m.radius + rules.mech.radius + C109_BITE_GAP,
  'C109: a melee blow of the held mech frees it at once (MECH_RELEASED MELEE), the monster springs back',
  `released ${rel ? `reason ${rel.b}` : 'no'}, gap ${gap.toFixed(2)} m`);

  // melee busy (a fist blow just landed) / raised shield: no knock-down even at chance 1
  const MB = pinOne(data, 'c109-meleebusy', { balance: fistBal, bite: false });
  MB.o.arms[0].firedTick = MB.s.tick;
  forceStrike(MB.s, MB.m, 0);
  const mbr = stepUntil(MB.s, MB.s.hz, (e) => e.type === EV.MONSTER_ATTACK && e.a === MB.m.slot);
  const mbe = attackOf(mbr.evs, MB.m.slot, 0);
  check(!!mbe && (mbe.v & HUNT_HOOK.MELEE) !== 0 && !(MB.o.downed > 0) && !(mbe.v & HUNT_HOOK.PINNED),
    'C109: a mech striking in melee is never knocked down (hook bit MELEE)', `bits ${mbe?.v}, downed ${MB.o.downed}`);

  // a passive arm shield does not protect: blocked bite (SHIELD bit, not RAISED) still knocks down
  const shieldBal = JSON.parse(JSON.stringify(balance));
  shieldBal.mechs.standard.armShields = [{ hp: 200, absorb: 0.5 }, null];
  let blockedPin = null;
  for (let i = 0; i < C107_SHIELD_DIRS && !blockedPin; i++) {
    const S = pinOne(data, `c109-shield-${i}`, { balance: shieldBal, bite: false });
    S.o.legYaw = S.o.prevLegYaw = (i / C107_SHIELD_DIRS) * 2 * Math.PI; S.o.twist = S.o.prevTwist = 0;
    forceStrike(S.s, S.m, 0);
    const r = stepUntil(S.s, S.s.hz, (e) => e.type === EV.MONSTER_ATTACK && e.a === S.m.slot);
    const e = attackOf(r.evs, S.m.slot, 0);
    if (e && (e.v & HUNT_HOOK.SHIELD) && !(e.v & HUNT_HOOK.RAISED)) blockedPin = { e, down: S.o.downed > 0 };
  }
  check(!!blockedPin && blockedPin.down && (blockedPin.e.v & HUNT_HOOK.PINNED) !== 0,
    'C109: a passive (not raised) arm shield does not protect from the knock-down', blockedPin ? `bits ${blockedPin.e.v}` : 'no blocked bite');

  // 5 % of maxHp (every source, alone too): 60 % of it keeps the mech held, the rest frees it (DAMAGE, no rescuer)
  const H = pinOne(data, 'c109-damage');
  const need = P.releaseShare * H.m.maxHp;
  damageMonster(H.s, H.m.slot, need * C109_FIRST_SHARE, 0, H.m.x, 2, H.m.z);
  const stillHeld = H.o.downed > 0 && H.m.state === MONSTER_STATE.BITE_HOLD;
  const hEvs = [];
  damageMonster(H.s, H.m.slot, need * (1 - C109_FIRST_SHARE) + C109_TOL, 0, H.m.x, 2, H.m.z);
  hEvs.push(...evCopies(H.s));
  const hr = releasedOf(hEvs);
  check(stillHeld && !!hr && hr.b === PIN_RELEASE.DAMAGE && hr.d === -1 && H.o.downed === 0 && H.o.stats.rescues === 0
    && Math.abs(hr.c - 1) < C109_ANGLE_TOL && H.o.pinProtect > 0,
  'C109: releaseShare x maxHp lost since the knock-down frees the mech (solo, its own shots count)',
  `after ${C109_FIRST_SHARE * 100} % held ${stillHeld}, release ${hr ? `reason ${hr.b}, share ${hr.c.toFixed(2)}` : 'none'}`);

  // a rescue by another mech: rescues++ and MECH_RELEASED d = the rescuer
  const R = pinOne(data, 'c109-rescue', { allies: 1 });
  const needR = P.releaseShare * R.m.maxHp;   // [C109 QA] two mechs: more HP (waves.hpByMechs) than the solo run's
  damageMonster(R.s, R.m.slot, needR + C109_TOL, 1, R.m.x, 2, R.m.z);
  const rr = releasedOf(evCopies(R.s));
  check(!!rr && rr.d === 1 && R.s.mechs[1].stats.rescues === 1 && R.o.downed === 0,
    'C109: another mech\'s damage frees the held one (rescues of the rescuer)', `d ${rr?.d}, rescues ${R.s.mechs[1].stats.rescues}`);

  // protection after standing up: an immediate bite does not knock down again; after protectAfter s it can
  const PR = pinOne(data, 'c109-protect');
  damageMonster(PR.s, PR.m.slot, need + C109_TOL, 0, PR.m.x, 2, PR.m.z);
  settle(PR.m); PR.m.dodgeT = 0;
  besides(PR.s, PR.m, PR.o, C109_BITE_GAP);
  forceStrike(PR.s, PR.m, 0);
  stepUntil(PR.s, PR.s.hz, (e) => e.type === EV.MONSTER_ATTACK && e.a === PR.m.slot);
  const protectedOk = !(PR.o.downed > 0);
  stepN(PR.s, null, Math.ceil(P.protectAfter * PR.s.hz) + 1);
  settle(PR.m); PR.m.dodgeT = 0;
  besides(PR.s, PR.m, PR.o, C109_BITE_GAP);
  forceStrike(PR.s, PR.m, 0);
  stepUntil(PR.s, PR.s.hz, (e) => e.type === EV.MECH_PINNED);
  check(protectedOk && PR.o.downed > 0 && PR.o.stats.pins === 2,
    'C109: protectAfter s after standing up no knock-down, then again possible', `protected ${protectedOk}, pins ${PR.o.stats.pins}`);

  // deaths: the monster killed -> the mech stands (DEATH); the held mech destroyed -> the monster walks on
  const DM = pinOne(data, 'c109-monster-death', { allies: 1 });
  damageMonster(DM.s, DM.m.slot, DM.m.hp + 1, 1, DM.m.x, 2, DM.m.z);
  const dmr = releasedOf(evCopies(DM.s));
  const DH = pinOne(data, 'c109-mech-death', { allies: 1 });   // mech 1 lives on: the round goes on
  killMech(DH.s, DH.o);
  const dhEvs = stepN(DH.s, null, 2);
  const dhr = releasedOf(dhEvs);
  check(!!dmr && dmr.b === PIN_RELEASE.KILLED && DM.o.downed === 0 && DM.o.alive
    && !!dhr && dhr.b === PIN_RELEASE.DEATH && DH.m.state === MONSTER_STATE.WALK && DH.o.downed === 0,
  'C109: a dead monster frees its mech (KILLED), a destroyed held mech frees the monster (DEATH)',
  `monster death ${dmr?.b}, mech death ${dhr?.b}, monster state ${DH.m.state}`);

  // maxSeconds: a stalemate (no bite damage) ends after pin.maxSeconds (TIMEOUT)
  const T = pinOne(data, 'c109-timeout', { patch: (d) => { d.pin.maxSeconds = C109_TIMEOUT_S; d.pin.biteDps = 0; return d; } });
  const tEvs = stepN(T.s, null, Math.ceil(C109_TIMEOUT_S * T.s.hz) + 1);
  const tr = releasedOf(tEvs);
  check(!!tr && tr.b === PIN_RELEASE.TIMEOUT && T.o.downed === 0,
    'C109: pin.maxSeconds ends a hold (TIMEOUT)', tr ? `reason ${tr.b}` : 'still held');

  // the isle, 4 bots, chance 0.5: knock-downs happen, downed bots fire / strike, all end; same seed = same hashes
  const isle = await load('../data/arenas/isle.json');
  const dataIsle = { ...data, arena: isle };
  const patch = (d) => { d.pin.chance = C109_DET_CHANCE; return d; };
  const iA = hunterSim(dataIsle, 'c109-isle', { allies: 3, brains: true, auto: true, patch });
  const iB = hunterSim(dataIsle, 'c109-isle', { allies: 3, brains: true, auto: true, patch });
  const reasons = [0, 0, 0, 0, 0, 0];   // PIN_RELEASE 0..5 (KILLED = 5)
  let pinsN = 0, downedShots = 0, downedBlows = 0, diffAt = -1, n = 0, maxHeld = 0;
  for (let tck = 1; tck <= C109_DET_TICKS; tck++) {
    iA.step(null); iB.step(null);
    for (let k = 0; k < iA.events.count; k++) {
      const e = iA.events.list[k];
      if (e.type === EV.MECH_PINNED) pinsN++;
      else if (e.type === EV.MECH_RELEASED) reasons[e.b]++;
      else if (e.type === EV.FIRE && iA.mechs[e.b].downed > 0) downedShots++;
      else if (e.type === EV.MELEE_HIT && iA.mechs[e.b]?.downed > 0) downedBlows++;
    }
    let held = 0;
    for (const o of iA.mechs) if (o.downed > 0) held++;
    if (held > maxHeld) maxHeld = held;
    if (tck % HUNT_HASH_EVERY === 0) { if (diffAt < 0 && iA.stateHash() !== iB.stateHash()) diffAt = n; n++; }
  }
  const released = reasons.reduce((a, b) => a + b, 0);
  check(diffAt === -1 && pinsN > 0 && released >= pinsN - maxHeld && maxHeld <= 1 && downedShots + downedBlows > 0,
    'C109: isle, 4 bots - knock-downs end, downed bots fight back, one held at a time; same seed -> same hashes',
    `${pinsN} pins, released ${released} (melee ${reasons[0]}, damage ${reasons[1]}, death ${reasons[2]}, timeout ${reasons[3]}, reset ${reasons[4]}, killed ${reasons[5]}), `
    + `downed shots ${downedShots}, blows ${downedBlows}, ${diffAt < 0 ? `${n} hashes` : `first difference at ${diffAt}`}`);

  // Defense unchanged: a pin section in Defense data is ignored (no hunt) - same hashes as without it
  const defData = await load('../data/defense.json');
  const defArena = await load('../data/arenas/defense.json');
  const defSim = (withPin) => {
    const d = JSON.parse(JSON.stringify(defData));
    if (withPin) d.pin = JSON.parse(JSON.stringify(data.hunter.pin));
    const b = { ...balance, defense: d };
    return new ArenaSim({ balance: b, arena: defArena, rules, seed: 'c109-defense', createBrain, autoPlayer: true,
      match: resolveMatch(b, 'defense', { allies: 3 }) });
  };
  const dA = defSim(false), dB = defSim(true);
  const ha = hashRun(dA, C107_DEF_TICKS), hb = hashRun(dB, C107_DEF_TICKS);
  const dd = ha.findIndex((x, i) => x !== hb[i]);
  check(dA.world.defense.pin === undefined && dB.world.defense.pin === undefined && dd === -1,
    'C109: Defense unchanged - no pin rules, a pin section in its data is ignored (same hashes)',
    dd === -1 ? `${ha.length} hashes` : `first difference at sample ${dd}`);
  log(`     C109 Defense hash after ${C107_DEF_TICKS / dA.hz} s (seed c109-defense): ${ha[ha.length - 1]} (compare with a pre-C109 copy; the C107 line above must not change either)`);
}

// ------------------------------------------------------------------------------------------------ [C115] random waves

const C115_CYCLES = 4;                 // bag cycles looked at per seed
const C115_SEEDS = 40;                 // round seeds of the no-repeat check (120 cycle boundaries)
const C115_TOL = 1e-6;
const C115_REL_TOL = 1e-9;             // relative tolerance of the HP / damage products
const C115_WAVES = Object.freeze([1, 6, 11, 15, 30]);   // waves of the size / strength check (11 = the cap, then beyond)
const C115_SMALL = 1;                  // with one type in waves.order: wave 1 = its smallest ...
const C115_BIG = 11;                   // ... and wave capWave its biggest (data waves.scale.capWave)
const C115_EDGE_IN = 0.1;              // m inside ...
const C115_EDGE_OUT = 0.3;             // ... / outside an attack's scaled window
const C115_HEAVY = 'cragback';         // [C115 QA] a heavy type (collide does not push it off the mechs)
const C115_TWO_CYCLES = 6;             // [C115 review] cycles of the two-type bag check
const C115_DEFENSE_HASH = 2923745771;  // C121: stateHash + meleeVariant (was 3472911895; same with / without meleeSweep, verify-c121.md). docs/notes/verify-c109.md: 'C109 Defense hash' (seed c109-defense, 90 s) before C115

/** [C115] The types of waves 1 .. cycles x n of simulation s (huntWaveType; own = through the sim's cached bag) */
function bagWaves(s, cycles, own = false) {
  const n = s.world.defense.hunter.cycle;
  const out = [];
  for (let w = 1; w <= cycles * n; w++) out.push(huntWaveType(s, w, own));
  return out;
}

/** [C115] A wave list's bag faults in cycles of n: cycles without every type of `types` once, repeats across a boundary */
function bagFaults(list, n, types) {
  let cycles = 0, repeats = 0;
  for (let c = 0; c * n < list.length; c++) {
    const part = list.slice(c * n, c * n + n);
    if (new Set(part).size !== n || !part.every((x) => types.includes(x))) cycles++;
    if (c > 0 && list[c * n] === list[c * n - 1]) repeats++;
  }
  return { cycles, repeats };
}

/** [C115] A hunter sim (data as it is) with only typeId in waves.order (pick 'order'): wave `wave` of it; mech 0 at C107_BASE */
function scaledOne(data, seed, wave, pinChance = 0, typeId = 'leaper') {
  const s = hunterSim(data, seed, { allies: 0, waveScale: true, patch: (d) => {
    isolated(d); d.waves.pick = 'order'; d.waves.order = [typeId]; d.pin.chance = pinChance;
    return d;
  } });
  const o = s.mechs[0];
  o.protect = 0; o.x = o.prevX = C107_BASE.x; o.z = o.prevZ = C107_BASE.z;
  startHuntWave(s, wave);
  const m = s.monsters.list[huntSlot(s)];
  return { s, m, o, t: s.world.defense.types[m.type], def: s.world.defense };
}

/** [C115] Leap k of R's monster lands d m from mech 0 on its +x side: { hit, land (MONSTER_LAND) } */
function landAt(R, k, d) {
  settle(R.m);
  R.o.protect = 0;
  forceLand(R.s, R.m, k, R.o.x + d, R.o.z);
  R.s.step(null);
  const evs = evCopies(R.s);
  return { hit: !!attackOf(evs, R.m.slot, 0), land: evs.find((e) => e.type === EV.MONSTER_LAND && e.a === R.m.slot) ?? null };
}

/** [C115] Knock-down of R's monster (pin chance 1) by a forced bite: { pinned, hold (holdDist), min (radius + mech radius) } */
function holdOf(data, seed, wave, mechR) {
  const R = scaledOne(data, seed, wave, 1);
  settle(R.m);
  R.m.cool.fill(C107_NEVER);
  besides(R.s, R.m, R.o, C109_BITE_GAP);
  forceStrike(R.s, R.m, 0);
  const r = stepUntil(R.s, R.s.hz, (e) => e.type === EV.MECH_PINNED);
  return { pinned: r.found, hold: R.m.holdDist, min: R.m.radius + mechR };
}

/**
 * [C115] Random waves, size and strength by the wave (docs/blocks/C115.md "Testy"); data = hunterChecks' (hunter.json,
 * hunter_test arena, balance, rules)
 */
async function hunterRandomChecks({ check, log, data }) {
  const mechH = data.rules.mech.height;
  const mechR = data.rules.mech.radius;
  const order = data.hunter.waves.order;
  const n = order.length;
  const ids = (def, list) => list.map((x) => def.types[x].id).join(' ');

  // the bag: each type once per cycle, no repeat across a boundary; the sim's own cache = the scratch path
  const sA = hunterSim(data, 'c115-bag-a', { allies: 0, waveScale: true });
  const defA = sA.world.defense;
  const typesA = order.map((id) => defA.typeIndex[id]);
  const listA = bagWaves(sA, C115_CYCLES);
  const sA2 = hunterSim(data, 'c115-bag-a', { allies: 0, waveScale: true });
  const ownA = bagWaves(sA2, C115_CYCLES, true);
  const fA = bagFaults(listA, n, typesA);
  const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
  check(defA.hunter.pick === 'bag' && fA.cycles === 0 && fA.repeats === 0 && same(ownA, listA)
    && sA2.defense.hunt.bagCycle === C115_CYCLES - 1,
  'C115: bag - every cycle of waves.order.length waves brings each type once, no type twice across a boundary',
  `cycle 1: ${ids(defA, listA.slice(0, n))}; cycle 2: ${ids(defA, listA.slice(n, 2 * n))}`);

  // its own stream: the fight's rng untouched; wave 1's monster = the bag's first
  const r0 = sA.rng.state;
  huntWaveType(sA, n + 1, true);
  const rngSame = sA.rng.state === r0;
  place(sA.mechs[0], FAR.x, FAR.z);
  startHuntWave(sA, 1);
  const mA = sA.monsters.list[huntSlot(sA)];
  check(rngSame && !!mA && mA.type === listA[0] && sA.defense.hunt.type === listA[0],
    'C115: bag on its own stream (sim.rng untouched), wave 1 brings the bag\'s first type',
    `wave 1 ${mA ? defA.types[mA.type].id : '-'}, rng ${rngSame ? 'untouched' : 'CHANGED'}`);

  // seeds: another seed another order; the same seed (a reset; a client's numeric round seed) the same
  const sB = hunterSim(data, 'c115-bag-b', { allies: 0, waveScale: true });
  const listB = bagWaves(sB, C115_CYCLES);
  sA2.reset('c115-bag-a');
  const cleared = sA2.defense.hunt.bagCycle === -1;
  const again = bagWaves(sA2, C115_CYCLES, true);
  sA2.reset(seedFrom('c115-bag-a'));
  const numeric = bagWaves(sA2, C115_CYCLES);
  check(!same(listB, listA) && cleared && same(again, listA) && same(numeric, listA),
    'C115: bag by the round seed - another seed another order; the same seed after a reset / as a uint32 (client) the same',
    `seed b cycle 1: ${ids(defA, listB.slice(0, n))}`);

  // no repeat across the boundary over many seeds (a plain reshuffle would repeat at about 1 in n boundaries)
  const sR = hunterSim(data, 'c115-rep', { allies: 0, waveScale: true });
  let badCycles = 0, repeats = 0;
  for (let k = 0; k < C115_SEEDS; k++) {
    sR.reset(`c115-rep-${k}`);
    const f = bagFaults(bagWaves(sR, C115_CYCLES), n, typesA);
    badCycles += f.cycles; repeats += f.repeats;
  }
  check(badCycles === 0 && repeats === 0,
    'C115: bag over many round seeds - every cycle complete, never the same type twice in a row',
    `${C115_SEEDS} seeds x ${C115_CYCLES} cycles: ${badCycles} bad cycles, ${repeats} repeats`);

  // pick 'order' without waves.scale = as before C115 (legacyWaves: the fixed order, the type's size / HP / damage)
  const sO = hunterSim(data, 'c115-order', { allies: 0 });
  const defO = sO.world.defense;
  let orderOk = defO.hunter.pick === 'order' && defO.hunter.scale === null;
  for (let w = 1; w <= 2 * n; w++) {
    if (huntWaveType(sO, w) !== huntType(defO, w) || huntType(defO, w) !== defO.typeIndex[order[(w - 1) % n]]) orderOk = false;
  }
  place(sO.mechs[0], FAR.x, FAR.z);
  startHuntWave(sO, 1);
  const mo = sO.monsters.list[huntSlot(sO)];
  const to = defO.types[mo.type];
  const wantHp = to.hp * defO.tiers[0].hp * data.hunter.waves.hpByMechs[0] * defO.difficulty.hp;
  check(orderOk && mo.scale === 1 && mo.leapScale === 1 && mo.atkNorm === 1 && mo.height === to.height && mo.radius === to.radius
    && Math.abs(mo.maxHp / wantHp - 1) < C115_REL_TOL && Math.abs(mo.dmgMul - defO.tiers[0].damage * defO.difficulty.damage) < C115_TOL,
  'C115: waves.pick "order" without waves.scale = as before C115 (fixed order, the type\'s own size / HP / damage)',
  `wave 1 ${to.id} ${mo.height} m, HP ${Math.round(mo.maxHp)}`);

  // size / HP / bite by the wave (data waves.scale x the type factors), the rise from its own depth
  const S = data.hunter.waves.scale;
  const W = data.hunter.waves;
  const rows = [];
  const badWaves = [];
  for (const w of C115_WAVES) {
    const s = hunterSim(data, `c115-size-${w}`, { allies: 0, waveScale: true });
    place(s.mechs[0], FAR.x, FAR.z);
    startHuntWave(s, w);
    const m = s.monsters.list[huntSlot(s)];
    const def = s.world.defense, t = def.types[m.type], tier = def.tiers[m.tier];
    let g = Math.min(1, (w - 1) / (S.capWave - 1));
    if (S.curve === 'easeOut') g = 1 - (1 - g) * (1 - g);
    const h = (S.heightFirst + (S.heightCap - S.heightFirst) * g) * mechH * t.sizeFactor;
    const hp = S.hpBase * (1 + (S.hpAtCap - 1) * g) * (1 + W.hpPerWave * (w - 1)) * t.hpFactor * tier.hp * W.hpByMechs[0]
      * def.difficulty.hp;
    const bite = S.damageBase * (1 + (S.damageAtCap - 1) * g) * (1 + W.damagePerWave * (w - 1)) * t.damageFactor * tier.damage
      * def.difficulty.damage;
    const got = t.attacks[0].damage * m.dmgMul * m.atkNorm;
    const ok = Math.abs(m.height - h) < C115_TOL && Math.abs(m.radius - (t.radius * h) / t.height) < C115_TOL
      && Math.abs(m.maxHp / hp - 1) < C115_REL_TOL && Math.abs(got / bite - 1) < C115_REL_TOL
      && Math.abs(m.scale - huntScale(def, m.type, w)) < C115_TOL && s.defense.hunt.scale === m.scale
      && Math.abs(m.leapScale - huntLeapScale(def, m.scale)) < C115_TOL
      && Math.abs(m.y + def.hunter.emergeDepth * m.height) < C115_TOL;   // rises from its own depth
    if (!ok) badWaves.push(w);
    rows.push(`w${w} ${t.id} ${(m.height / mechH).toFixed(2)}x mech HP ${Math.round(m.maxHp)} bite ${got.toFixed(1)}`);
  }
  const capOk = defA.types.every((t, k) => huntScale(defA, k, C115_BIG + 4) === huntScale(defA, k, C115_BIG)
    && huntScale(defA, k, C115_BIG) > huntScale(defA, k, C115_BIG - 1)
    && Math.abs((huntScale(defA, k, 1) * t.height) / mechH - S.heightFirst * t.sizeFactor) < C115_TOL
    && Math.abs((huntScale(defA, k, C115_BIG) * t.height) / mechH - S.heightCap * t.sizeFactor) < C115_TOL);
  check(badWaves.length === 0 && capOk,
    'C115: size by the wave (heightFirst .. heightCap x mech height x sizeFactor, the cap at capWave), HP / bite by the wave x factors',
    badWaves.length ? `bad waves ${badWaves.join(', ')}; ${rows.join('; ')}` : rows.join('; '));
  log(`     C115 sizes: ${rows.join(' | ')}`);

  // abilities of one type small (wave 1) and big (the cap): bite / leap windows, landing circle, hold distance
  const sm = scaledOne(data, 'c115-small', C115_SMALL);
  const bg = scaledOne(data, 'c115-big', C115_BIG);
  const bt = sm.t.attacks[0];
  const lk = sm.t.leap;
  const lp = sm.t.attacks[lk];
  const coolOf = (only) => sm.t.attacks.map((a, k) => (k === only ? 0 : C107_NEVER));
  const pick = (R, only, edge) => choiceAt(R.s, R.m, R.o, edge, coolOf(only));
  const win = {
    biteSmallIn: pick(sm, 0, bt.maxRange * sm.m.scale - C115_EDGE_IN) === 0,
    biteSmallOut: pick(sm, 0, bt.maxRange * sm.m.scale + C115_EDGE_OUT) === -1,   // inside the type's unscaled reach
    biteBigIn: pick(bg, 0, bt.maxRange * bg.m.scale - C115_EDGE_IN) === 0,         // beyond it
    biteBigOut: pick(bg, 0, bt.maxRange * bg.m.scale + C115_EDGE_OUT) === -1,
    leapSmallIn: pick(sm, lk, lp.maxRange * sm.m.leapScale - C115_EDGE_IN) === lk,
    leapSmallOut: pick(sm, lk, lp.maxRange * sm.m.leapScale + C115_EDGE_OUT) === -1,
    leapBigIn: pick(bg, lk, lp.maxRange * bg.m.leapScale - C115_EDGE_IN) === lk,
    leapBigNear: pick(bg, lk, lp.minRange * bg.m.leapScale - C115_EDGE_OUT) === -1,
  };
  const winBad = Object.keys(win).filter((k) => !win[k]);
  check(sm.m.scale < 1 && bg.m.scale > 1 && bg.m.type === sm.m.type && winBad.length === 0,
    'C115: one type small and big - its bite window x its size, its leap window x size ^ leapTravelExp',
    `${sm.t.id} x${sm.m.scale.toFixed(2)} / x${bg.m.scale.toFixed(2)}: bite ${(bt.maxRange * sm.m.scale).toFixed(1)} / ${(bt.maxRange * bg.m.scale).toFixed(1)} m, `
    + `leap ${(lp.maxRange * sm.m.leapScale).toFixed(1)} / ${(lp.maxRange * bg.m.leapScale).toFixed(1)} m${winBad.length ? `; failed ${winBad.join(', ')}` : ''}`);

  // the landing circle grows with it: a mech just outside the small one's circle is inside the big one's
  const dLand = lp.radius * sm.m.scale + mechR + 1;
  const ls = landAt(sm, lk, dLand), lb = landAt(bg, lk, dLand);
  check(!ls.hit && lb.hit && !!ls.land && !!lb.land && Math.abs(ls.land.c - lp.radius * sm.m.scale) < C115_TOL
    && Math.abs(lb.land.c - lp.radius * bg.m.scale) < C115_TOL,
  'C115: the landing circle x its size (MONSTER_LAND c = the scaled radius)',
  `mech ${dLand.toFixed(1)} m away: small ${ls.hit ? 'hit' : 'missed'} (r ${ls.land?.c.toFixed(1)}), big ${lb.hit ? 'hit' : 'missed'} (r ${lb.land?.c.toFixed(1)})`);

  const hs = holdOf(data, 'c115-hold-s', C115_SMALL, mechR), hb = holdOf(data, 'c115-hold-b', C115_BIG, mechR);
  check(hs.pinned && hb.pinned && hs.hold >= hs.min - C115_TOL && hb.hold >= hb.min - C115_TOL && hb.hold > hs.hold,
    'C115: knock-down by a small and a big monster of one type; the hold distance grows with its size (never inside the mech)',
    `hold ${hs.hold.toFixed(1)} m (min ${hs.min.toFixed(1)}) / ${hb.hold.toFixed(1)} m (min ${hb.min.toFixed(1)})`);

  // [C115 QA] a big HEAVY monster (collide never pushes it off the mechs) holding: stepHold moves it out to holdDist too
  // (it bit from the strike gap, far inside its hold distance), its head about pin.holdAim above the eye (as C109 QA)
  const HV = scaledOne(data, 'c115-heavy', C115_BIG, 1, C115_HEAVY);
  settle(HV.m);
  HV.m.cool.fill(C107_NEVER);
  besides(HV.s, HV.m, HV.o, C109_BITE_GAP);
  forceStrike(HV.s, HV.m, 0);
  const hvPin = stepUntil(HV.s, HV.s.hz, (e) => e.type === EV.MECH_PINNED);
  stepN(HV.s, null, HV.s.hz * C109_HOLD_SECONDS);
  const hvD = Math.hypot(HV.m.x - HV.o.x, HV.m.z - HV.o.z);
  // [C109 C111] the head = holdPose's spot, compared with the type's target (pin.holdAim for this tall one) and the tilt
  const hv = headView(HV, data.rules);
  check(HV.t.heavy && HV.m.scale > 1 && hvPin.found && HV.m.state === MONSTER_STATE.BITE_HOLD
    && Math.abs(hvD - HV.m.holdDist) < C109_HOLD_TOL && Math.abs(hv.elev - hv.pose.aim) < C109_AIM_TOL
    && Math.abs(hv.lie - hv.pose.lie) < C109_ANGLE_TOL && Math.abs(hv.elev - hv.lie) < C109_VIEW_TOL,
  'C115 QA: a big heavy monster holds from holdDist (backs off to it), its head at the type\'s target, the cockpit tilted to it',
  `${HV.t.id} x${HV.m.scale.toFixed(2)}: centre ${hvD.toFixed(2)} / ${HV.m.holdDist.toFixed(2)} m, head ${deg(hv.elev)}° / target ${deg(hv.pose.aim)}° (pin.holdAim ${deg(HV.def.pin.holdAim)}°), cockpit ${deg(hv.lie)}°`);

  // [C115 review] a bag of two types alternates (never b, b across a boundary)
  const s2 = hunterSim(data, 'c115-bag-two', { allies: 0, waveScale: true, patch: (d) => {
    isolated(d); d.waves.order = order.slice(0, 2);
    return d;
  } });
  const types2 = order.slice(0, 2).map((id) => s2.world.defense.typeIndex[id]);
  let bad2 = { cycles: 0, repeats: 0 };
  const list2 = [];
  for (let k = 0; k < C115_SEEDS; k++) {
    s2.reset(`c115-two-${k}`);
    const l = bagWaves(s2, C115_TWO_CYCLES);
    if (k === 0) list2.push(...l);
    const f = bagFaults(l, 2, types2);
    bad2 = { cycles: bad2.cycles + f.cycles, repeats: bad2.repeats + f.repeats };
  }
  check(bad2.cycles === 0 && bad2.repeats === 0,
    'C115: a bag of two types - every cycle both, never one twice in a row',
    `${C115_SEEDS} seeds x ${C115_TWO_CYCLES} cycles: ${bad2.cycles} bad cycles, ${bad2.repeats} repeats; ${ids(s2.world.defense, list2)}`);

  // determinism: 4 bots with the real data (bag + scale), same seed -> same hashes
  const dA = hunterSim(data, 'c115-det', { allies: 3, brains: true, auto: true, patch: null, waveScale: true });
  const dB = hunterSim(data, 'c115-det', { allies: 3, brains: true, auto: true, patch: null, waveScale: true });
  const ha = hashRun(dA, HUNT_DET_TICKS), hb2 = hashRun(dB, HUNT_DET_TICKS);
  const diff = ha.findIndex((x, i) => x !== hb2[i]);
  const dm = dA.defense.hunt.slot >= 0 ? dA.monsters.list[dA.defense.hunt.slot] : null;
  check(diff === -1 && dA.defense.wave >= 1,
    'C115: determinism - 4 bots, bag + size by the wave, same seed -> same state hashes',
    diff === -1 ? `${ha.length} hashes, wave ${dA.defense.wave} (${dm ? `${dA.world.defense.types[dm.type].id} ${dm.height.toFixed(1)} m` : '-'})`
      : `first difference at sample ${diff}`);

  // Defense unchanged: the same state hash as before C115 (the C109 run: x 1 scales are exact)
  const load = async (p) => (await fetch(p)).json();
  const defData = await load('../data/defense.json');
  const defArena = await load('../data/arenas/defense.json');
  const db = { ...data.balance, defense: defData };
  const dS = new ArenaSim({ balance: db, arena: defArena, rules: data.rules, seed: 'c109-defense', createBrain, autoPlayer: true,
    match: resolveMatch(db, 'defense', { allies: 3 }) });
  const dh = hashRun(dS, C107_DEF_TICKS);
  const last = dh[dh.length - 1];
  check(String(last) === String(C115_DEFENSE_HASH) && dS.world.defense.hunter === null,
    'C115: Defense unchanged - the same state hash as before C115 (seed c109-defense, 90 s, 3 allies)',
    `${last} (before C115 ${C115_DEFENSE_HASH})`);
}

// ------------------------------------------------------------------------------------------------ [C134] hunter rules
const C134_DAMAGE = 0.5;                        // share of each part's max HP taken off before a repair
const C134_REWARD_WAVES = Object.freeze([1, 10, 30, 60]);    // documented reward multipliers (docs/notes/c134-hunter-rules.md)
const C134_PACE_WAVES = Object.freeze([1, 10, 100, 1000, 100000]);   // no cap: still growing far beyond any real round
const C134_PACE_TYPE = 'leaper';                // the type of the pace checks (bite = attacks[0] with a cooldown)
const C134_ANGLES = 3600;                       // directions sampled on the irregular deep edge
const C134_SHAPE_MIN = 1;                       // m: the edge really is irregular (max - min of the samples at least)
const C134_RAY_RAYS = 72;                       // rays of the islandRayLimit checks
const C134_TOL = 1e-6;
const C134_PAY_EPS = 1e-6;                      // the floor of the payout (defense.js PAY_EPS order)
const C134_END_SEEDS = 2;                       // runs of 4 bots on the isle until the natural end (log)
const C134_END_MAX_S = 2400;                    // s at most per run (then it did not end: the check fails)
const C134_TEXT_KEYS = Object.freeze(['hunter.approaching', 'hunter.down', 'hunter.killed', 'hunter.encounterIn',
  'hunter.lost', 'hunter.score.killed', 'hunter.repair.name', 'hunter.repair.level', 'defense.upgrade.deny.nothing',
  'hunter.first.in', 'hunter.summary.record']);   // [C134 QA] the first countdown, the record after the match
const C134_NO_NUMBER = Object.freeze(['hunter.approaching', 'hunter.down']);   // no placeholder at all (no number, no name)

/** [C134] A hunter sim (data as it is) with only C134_PACE_TYPE in waves.order, wave `wave` of it; zero = without the pace */
function paceOne(data, seed, wave, zero) {
  const s = hunterSim(data, seed, { allies: 0, waveScale: true, patch: (d) => {
    isolated(d); d.waves.pick = 'order'; d.waves.order = [C134_PACE_TYPE]; d.pin.chance = 0;
    if (zero) { d.waves.speedPerWave = 0; d.waves.cooldownPerWave = 0; }
    return d;
  } });
  const o = s.mechs[0];
  o.protect = 0; o.x = o.prevX = C107_BASE.x; o.z = o.prevZ = C107_BASE.z;
  startHuntWave(s, wave);
  return { s, m: s.monsters.list[huntSlot(s)] };
}

/** [C134] Points mech 0 earns for a monster of wave `wave` it kills alone (the POINTS events of the wave end) */
function soloPay(data, wave) {
  const s = hunterSim(data, `c134-pay-${wave}`, { allies: 0, waveScale: true });
  place(s.mechs[0], FAR.x, FAR.z);
  startHuntWave(s, wave);
  const slot = huntSlot(s);
  const m = s.monsters.list[slot];
  damageMonster(s, slot, m.maxHp + 1, 0, m.x, 2, m.z);
  const r = stepUntil(s, 3, (e) => e.type === EV.WAVE_CLEARED);
  const sum = (reason) => r.evs.filter((e) => e.type === EV.POINTS && e.a === 0 && e.b === reason).reduce((a, e) => a + e.c, 0);
  return { found: r.found, dmg: sum(POINTS_REASON.HUNT_DAMAGE), kill: sum(POINTS_REASON.HUNT_KILL) };
}

/**
 * [C134] Monster Hunter rules (docs/blocks/C134.md "Testy"): the full repair (fixed price, everything to max, refused
 * without damage / points, Defense without it), the reward by the monster's order, speed / cooldown multipliers without a
 * cap (only the 1-tick floor), the irregular deep edge (never nearer than deepRadius, islandRayLimit), the killed-monster
 * count, the texts without a wave number, 4 bots on the isle until the natural end (log). data = hunterChecks'.
 */
async function hunterRulesChecks({ check, log, data }) {
  const load = async (p) => (await fetch(p)).json();
  const H = data.hunter;
  const cost = H.upgrades?.repair?.cost;

  // A. full repair: everything to its max for a fixed price, again and again
  const s = hunterSim(data, 'c134-repair', { allies: 0, waveScale: true });
  const o = s.mechs[0];
  place(o, FAR.x, FAR.z);
  const op = UPGRADE_REPAIR_OP - 1;   // buy(s, b) presses b + 1
  const denied = (evs, why) => evs.some((e) => e.type === EV.UPGRADE_DENIED && e.a === 0 && e.b === why && e.c === op);
  const repairEv = (evs) => evs.find((e) => e.type === EV.HUNT_REPAIR && e.a === 0) ?? null;
  const parts = o.def.parts;
  const armPart = o.arms.length > 0 ? o.arms[0].mount.part : -1;
  const atMax = () => parts.every((p, i) => o.partHp[i] === p.hp) && o.arms.every((a) => a.alive) && !fullRepairNeeded(s, 0);
  const hurt = () => {
    o.protect = 0; o.shield = 0;
    for (let i = 0; i < parts.length; i++) {
      if (i !== armPart) damageMech(s, o, i, parts[i].hp * C134_DAMAGE, -1, o.x, o.z, o.x, 5, o.z);
    }
    if (armPart >= 0) {   // a broken arm (as campaign.js breaks one): part at 0, its arms dead
      o.partHp[armPart] = 0;
      for (let k = 0; k < o.arms.length; k++) if (o.arms[k].mount.part === armPart) o.arms[k].alive = false;
    }
    return o.alive && fullRepairNeeded(s, 0) && !atMax();
  };
  s.defense.points[0] = cost * 2;
  const eFull = buy(s, op);
  const nothing = denied(eFull, UPGRADE_DENY.NOTHING) && !repairEv(eFull) && s.defense.points[0] === cost * 2;
  const paid = [];
  let allMax = true, hurtOk = true;
  for (let k = 0; k < 2; k++) {
    hurtOk = hurt() && hurtOk;
    const before = s.defense.points[0];
    const price = fullRepairCost(s);
    const ev = repairEv(buy(s, op));
    paid.push(before - s.defense.points[0]);
    allMax = allMax && !!ev && ev.v === cost && price === cost && atMax();
  }
  check(Number.isFinite(cost) && cost > 0 && nothing && hurtOk && allMax && paid.every((p) => p === cost)
    && fullRepairCost(s) === cost && s.defense.points[0] === 0,
  'C134: full repair - every part, arm and slot to its max for upgrades.repair.cost, the price never rises; nothing to repair = refused',
  `cost ${cost}, paid ${paid.join(' + ')}, refused at full ${nothing}, broken arm part ${armPart}`);
  hurt();
  s.defense.points[0] = cost - 1;
  const ePoor = buy(s, op);
  check(denied(ePoor, UPGRADE_DENY.POINTS) && !repairEv(ePoor) && fullRepairNeeded(s, 0) && s.defense.points[0] === cost - 1,
    'C134: full repair refused without the points (nothing repaired, nothing spent)', `points ${s.defense.points[0]}`);

  // Defense: no upgrades.repair = the op is ignored like any bad value (no event at all)
  const defData = await load('../data/defense.json');
  const defArena = await load('../data/arenas/defense.json');
  const db = { ...data.balance, defense: defData };
  const dS = new ArenaSim({ balance: db, arena: defArena, rules: data.rules, seed: 'c134-defense',
    match: resolveMatch(db, 'defense', { allies: 0 }) });
  const dEv = dS.upgrades ? buy(dS, op) : [];
  check(!dS.upgrades || (dS.upgrades.def.repair === null
    && !dEv.some((e) => e.type === EV.UPGRADE_DENIED || e.type === EV.HUNT_REPAIR || e.type === EV.UPGRADE)),
  'C134: Defense has no full repair (no data upgrades.repair: the op is ignored); its hash: the C115 row "Defense unchanged"');

  // B. reward by the monster's order: x (1 + perWave x (w - 1)), wave 1 = as before
  const def = s.world.defense;
  const P = H.hunter.points;
  const muls = C134_REWARD_WAVES.map((w) => huntRewardMul(def, w));
  const want = (w) => {
    const mul = huntRewardMul(def, w);
    return { dmg: Math.floor(100 * P.perPercent * mul + C134_PAY_EPS), kill: Math.floor(P.killBonus * mul + C134_PAY_EPS) };
  };
  const pay1 = soloPay(data, 1), pay10 = soloPay(data, 10);
  const w1 = want(1), w10 = want(10);
  check(P.perWave > 0 && muls[0] === 1 && muls.every((x, i) => i === 0 || x > muls[i - 1])
    && Math.abs(muls[1] - (1 + 9 * P.perWave)) < C134_TOL && pay1.found && pay10.found
    && pay1.dmg === w1.dmg && pay1.kill === P.killBonus && pay10.dmg === w10.dmg && pay10.kill === w10.kill && pay10.dmg > pay1.dmg,
  'C134: reward grows mildly with the monster\'s order (points.perWave), monster 1 pays as before',
  `x ${muls.map((x, i) => `${C134_REWARD_WAVES[i]}: ${x.toFixed(2)}`).join(', ')}; solo kill wave 1 ${pay1.dmg} + ${pay1.kill}, wave 10 ${pay10.dmg} + ${pay10.kill}`);

  // C. pace: speed x, cooldown / by the order, without a cap; only the floor of one tick
  const pace = { speedMul: 1, coolMul: 1 };
  const pv = C134_PACE_WAVES.map((w) => ({ ...huntPace(def, w, pace) }));
  const grows = pv.every((p, i) => i === 0 || (p.speedMul > pv[i - 1].speedMul && p.coolMul < pv[i - 1].coolMul && p.coolMul > 0));
  const lastP = pv[pv.length - 1];
  check(pv[0].speedMul === 1 && pv[0].coolMul === 1 && grows && lastP.speedMul > 100 && Number.isFinite(lastP.speedMul),
    'C134: speed / cooldown multipliers by the order - x 1 at monster 1, growing without a cap',
    pv.map((p, i) => `${C134_PACE_WAVES[i]}: speed x ${p.speedMul.toFixed(3)}, cooldown x ${p.coolMul.toFixed(4)}`).join('; '));
  let paceOk = true;
  const rows = [];
  for (const w of C134_PACE_WAVES) {
    const A = paceOne(data, 'c134-pace', w, false), Z = paceOne(data, 'c134-pace', w, true);
    const p = huntPace(A.s.world.defense, w, pace);
    const ratio = A.m.speed / Z.m.speed;   // before any step (nothing else touches the base speed)
    const cd = huntAtk(A.s.world.defense, A.s.world.defense.types[A.m.type].attacks[0]).cooldown;
    settle(A.m);
    A.m.cool.fill(0);
    forceStrike(A.s, A.m, 0);
    A.s.step(null);
    // the strike sets the cooldown, the same tick may already count one dt off it: within one tick of the expectation
    const exp = Math.max(cd * p.coolMul, A.s.dt);
    const ok = Math.abs(ratio - p.speedMul) < C134_TOL && A.m.coolMul === p.coolMul && Z.m.coolMul === 1
      && A.m.cool[0] >= 0 && Math.abs(A.m.cool[0] - exp) <= A.s.dt + C134_TOL;
    paceOk = paceOk && ok;
    rows.push(`${w}: speed ${A.m.speed.toFixed(2)} (x ${ratio.toFixed(3)}), bite cooldown ${A.m.cool[0].toFixed(3)} s (base ${cd})`);
  }
  check(paceOk, 'C134: the monster of order w - speed = type x tier x speedMul, cooldown after a strike = type x coolMul, at least one tick',
    rows.join('; '));

  // D. the irregular deep edge of the isle: never nearer than deepRadius, at most deepMax, really irregular
  const isle = await load('../data/arenas/isle.json');
  const w = prepareWater(isle);
  let lo = Infinity, hi = -Infinity;
  for (let k = 0; k < C134_ANGLES; k++) {
    const a = (2 * Math.PI * k) / C134_ANGLES;
    const r = deepRadiusAt(w, Math.cos(a), Math.sin(a));
    if (r < lo) lo = r;
    if (r > hi) hi = r;
  }
  const emerge = isle.hunter.emerge;
  const emergeOut = emerge.every((e) => Math.hypot(e.x, e.z) > deepRadiusAt(w, e.x, e.z));
  check(w.shapeK !== null && lo >= w.deepRadius - C134_TOL && hi <= w.deepMax + C134_TOL && hi - lo >= C134_SHAPE_MIN && emergeOut,
    'C134: deep edge - irregular, never nearer than the old circle deepRadius in any of the sampled directions; emerge points in the deep',
    `${C134_ANGLES} directions: ${lo.toFixed(2)} .. ${hi.toFixed(2)} m (deepRadius ${w.deepRadius}, deepMax ${w.deepMax})`);

  // islandRayLimit: the circle = the exact quadratic; the shape from the centre = edge - r (within a refined step)
  const circle = prepareWater({ ...isle, water: { ...isle.water, deepShape: undefined } });
  const mechR = data.rules.mech.radius;
  const len = 2 * w.deepMax;
  const refine = w.rayStep / 2 ** w.rayRefine;
  let circleErr = 0, shapeErr = 0, inward = true;
  for (let k = 0; k < C134_RAY_RAYS; k++) {
    const a = (2 * Math.PI * k) / C134_RAY_RAYS;
    const ux = Math.cos(a), uz = Math.sin(a);
    const x = 0.3 * w.deepRadius * Math.cos(3 * a), z = 0.3 * w.deepRadius * Math.sin(5 * a);   // varied starts
    const b = x * ux + z * uz, c = x * x + z * z - (circle.deepRadius - mechR) ** 2;
    circleErr = Math.max(circleErr, Math.abs(islandRayLimit(circle, x, z, ux, uz, mechR, len) - (-b + Math.sqrt(b * b - c))));
    const edge = deepRadiusAt(w, ux, uz) - mechR;
    const t = islandRayLimit(w, 0, 0, ux, uz, mechR, len);
    shapeErr = Math.max(shapeErr, edge - t);
    if (t > edge + C134_TOL) shapeErr = Infinity;
    const ex = ux * (edge + 1), ez = uz * (edge + 1);   // beyond the edge: outwards 0, inwards free
    inward = inward && islandRayLimit(w, ex, ez, ux, uz, mechR, len) === 0 && islandRayLimit(w, ex, ez, -ux, -uz, mechR, len) === len;
  }
  check(circleErr < C134_TOL && shapeErr <= refine + C134_TOL && inward,
    'C134: islandRayLimit - circle = the exact quadratic, irregular edge reached within rayStep / 2^rayRefine, beyond it only inwards',
    `circle error ${circleErr.toExponential(1)} m, shape short by at most ${shapeErr.toFixed(3)} m (allowed ${refine.toFixed(3)})`);

  // E. killed monsters (HUD / pause / end card) and the texts without a wave number
  const kd = (phase, wave) => huntKilled({ phase, wave });
  check(kd(DEFENSE_PHASE.BREAK, 0) === 0 && kd(DEFENSE_PHASE.ACTIVE, 1) === 0 && kd(DEFENSE_PHASE.BREAK, 1) === 1
    && kd(DEFENSE_PHASE.ACTIVE, 7) === 6 && kd(DEFENSE_PHASE.BREAK, 7) === 7 && huntKilled(null) === 0,
  'C134: killed monsters = waves cleared (break after w: w, while w runs: w - 1)');
  const missing = [], numbered = [];
  for (const [name, dict] of [['cs', cs], ['en', en]]) {
    for (const k of C134_TEXT_KEYS) {
      const v = dict[k];
      if (typeof v !== 'string') { missing.push(`${name} ${k}`); continue; }
      if (/\{wave\}/.test(v) || (C134_NO_NUMBER.includes(k) && /\{/.test(v))) numbered.push(`${name} ${k}`);
    }
  }
  check(missing.length === 0 && numbered.length === 0,
    'C134: Hunter texts (cs / en) exist and carry no wave number ("Monster approaching" without number or name)',
    missing.length + numbered.length === 0 ? `${C134_TEXT_KEYS.length} keys x 2` : `missing ${missing.join(', ') || '-'}; numbered ${numbered.join(', ') || '-'}`);

  // F. the natural end: 4 bots on the isle (data as it is, repair bought by the bots) until every pilot is down (log)
  const dataIsle = { ...data, arena: isle };
  const killed = [], secs = [];
  let ended = 0, repairs = 0;
  for (let k = 0; k < C134_END_SEEDS; k++) {
    const r = hunterSim(dataIsle, `c134-end-${k}`, { allies: 3, brains: true, auto: true, patch: null, waveScale: true });
    const max = r.hz * C134_END_MAX_S;
    let n = 0;
    for (; n < max && r.winnerTeam < 0; n++) {
      r.step(null);
      for (let e = 0; e < r.events.count; e++) if (r.events.list[e].type === EV.HUNT_REPAIR) repairs++;
    }
    if (r.winnerTeam >= 0) ended++;
    killed.push(huntKilled(r.defense));
    secs.push(Math.round(n / r.hz));
  }
  const avg = killed.reduce((a, b) => a + b, 0) / Math.max(1, killed.length);
  check(ended === C134_END_SEEDS,
    'C134: 4 bots on the isle reach a natural end (the pace has no cap)',
    `killed monsters ${killed.join(', ')} (average ${avg.toFixed(1)}), after ${secs.join(', ')} s, ${ended} of ${C134_END_SEEDS} ended, full repairs bought ${repairs}`);
  log(`     C134 natural end: average ${avg.toFixed(1)} killed monsters (${killed.join(', ')}), full repairs ${repairs}`);
}

// ------------------------------------------------------------------------------------------------ [C110] bots
// docs/notes/verify-c107.md: Defense, seed c107-defense, 90 s, 3 allies; C117: re-measured after the weakSpots of the
// 8 Defense monsters were recomputed on the clean heads (docs/notes/verify-c117.md; before C117 3161451493)
const C110_DEFENSE_HASH_C107 = 3440812354;   // C121: stateHash + meleeVariant (was 126628576)
const C110_DEFENSE_HASH_C109 = 2923745771;   // C121: stateHash + meleeVariant (was 3472911895). docs/notes/verify-c109.md: Defense, seed c109-defense, 90 s, 3 allies
const C110_NEVER = 1e6;
const C110_TOL = 1e-6;
const C110_SMALL = Object.freeze({ type: 'leaper', wave: 1 });       // the smallest monster (≈ 1.2 x mech)
const C110_BIG = Object.freeze({ type: 'cragback', wave: 11 });      // a big one at the size cap (QA C115: r ≈ 19 m)
const C110_LEAP_ANGLES = 6;            // trials per size and brain: the monster round bot 0 at these many bearings
const C110_NEAR_SHARE = 0.5;           // bots 1..3 start this share of the landing circle's radius from bot 0
const C110_WARM_TICKS = 15;            // s x hz the bots walk before the wind-up (they are moving, as in a fight)
const C110_LAND_TICKS = 30 * 6;        // at most this long until the landing
const C110_ESCAPE_GOAL = 0.5;          // "most bots get out": hit share of the others (not the target) of the big landing below this
const C110_ALLY_RATE_TOL = 0.15;       // allies free a downed bot at least (1 - this) x the solo rate (5 % maxHp / s)
const C110_SPREAD_TICKS = 30 * 150;    // 4 bots on the isle: 150 s
const C110_SAMPLE_EVERY = 15;          // ticks between the spread samples
const C110_HEAP = 12;                  // m: two mechs closer than this stand in a heap (2 x mech diameter)
// ... at most this share of the sampled pairs (unrounded). 0.15: melee bots close in on a monster in RECOVER / holding
// someone (Q1, coordinator 2026-12-13), two of them then stand within the bite reach (< C110_HEAP) by design; the C107
// minimum measured 0.12, the first HunterBrain 0.10 (verify-c110)
const C110_HEAP_SHARE = 0.15;
const C110_MEAN_MIN = 24;              // m: mean distance of the pairs at least this
const C110_LINE_DEG = 10;              // two mechs within this bearing from the monster (log only)
const C110_PIN_GAP = 2;                // m: bite gap of the knock-down (as C109)
const C110_SELF_MELEE_S = 3;           // s: a downed bot with a fist throws the monster off within this
const C110_PIN_WAIT_S = 1;             // s: the forced bite knocks down within this
const C110_ALLY_A = Object.freeze({ x: -35, z: -85 });   // hunter_test: allies within 30 m of C107_BASE (open ground)
const C110_ALLY_B = Object.freeze({ x: -60, z: -60 });
const C110_SHOVE = 8;                  // m the held mech is shoved sideways (holdYaw check)
const C110_SHOVE_S = 1.5;              // s of holding after the shove
const C110_YAW_TOL = 3 * Math.PI / 180;   // rad beyond the head twitch's amplitude
const C110_FOOT_S = 40;                // s a pedestrian walks out to sea (3.2 m/s: past the deep water boundary) ...
const C110_FOOT_FROM = 120;            // ... from this far out on the isle ...
const C110_FOOT_DIR = -Math.PI / 8;    // ... along an emerge lane (-22.5°: between a building and a cover, no obstacle)
const C110_AVG_SEEDS = 3;              // runs of 4 bots without a player (average wave)
const C110_AVG_MAX_S = 900;            // s at most per run (then it counts as "survived")
const C110_AVG_MIN = 2;                // the average wave reached at least this (not hopeless)
const C110_TOUCH_EPS = 0.5;            // m: a mech this close to the deep water boundary touches it
const C110_TOUCH_SHARE = 0.05;         // at most this share of the mech-ticks touch it

/** [C110] A hunter sim on hunter_test, wave `wave` of `type` (waves as data, pin chance `pin`), brains by `factory` */
function botSim(data, seed, factory, { type, wave }, { allies = 3, pin = 0, balance = null, arena = null } = {}) {
  const b = hunterBalance({ ...data, balance: balance ?? data.balance }, (d) => {
    isolated(d); d.waves.pick = 'order'; d.waves.order = [type]; d.pin.chance = pin;
    return d;
  }, true);
  const s = new ArenaSim({ balance: b, arena: arena ?? data.arena, rules: data.rules, seed, createBrain: factory,
    autoPlayer: true, match: resolveMatch(b, 'hunter', { allies }) });
  for (let i = 0; i < s.mechs.length; i++) s.mechs[i].protect = 0;
  startHuntWave(s, wave);
  const m = s.monsters.list[huntSlot(s)];
  return { s, m, t: s.world.defense.types[m.type] };
}

function placeMech(o, x, z) { o.x = o.prevX = x; o.z = o.prevZ = z; o.speed = 0; o.strafeSpeed = 0; }

/**
 * [C110] One leap at bot 0 (the monster from bearing `ang`, at the middle of its leap window), bots 1..3 inside the
 * landing circle round bot 0; the bots walk C110_WARM_TICKS, then the wind-up starts. Returns { target (1 = bot 0
 * hit), others (bots 1..3 hit), mechs, r }.
 */
function leapTrial(data, factory, size, seed, ang) {
  const { s, m, t } = botSim(data, seed, factory, size);
  const mechR = data.rules.mech.radius;
  const at = t.attacks[t.leap];
  const r = at.radius * m.scale + mechR;
  const o0 = s.mechs[0];
  placeMech(o0, C107_BASE.x, C107_BASE.z);
  for (let i = 1; i < s.mechs.length; i++) {
    const a = ang + (2 * Math.PI * i) / s.mechs.length;
    placeMech(s.mechs[i], o0.x + Math.cos(a) * r * C110_NEAR_SHARE, o0.z + Math.sin(a) * r * C110_NEAR_SHARE);
  }
  const d = m.radius + mechR + ((at.minRange + at.maxRange) / 2) * m.leapScale;
  settle(m);
  m.x = o0.x + Math.cos(ang) * d; m.z = o0.z + Math.sin(ang) * d;
  m.yaw = Math.atan2(-(o0.x - m.x), -(o0.z - m.z));
  m.cool.fill(C110_NEVER);
  m.state = MONSTER_STATE.RECOVER; m.timer = C110_NEVER; m.target = 0;   // held still while the bots get going
  for (let k = 0; k < C110_WARM_TICKS; k++) s.step(null);
  m.state = MONSTER_STATE.WINDUP; m.atk = t.leap; m.timer = at.windup; m.target = 0; m.strikeTarget = 0;
  const hit = new Set();
  for (let k = 0; k < C110_LAND_TICKS; k++) {
    s.step(null);
    let landed = false;
    for (let e = 0; e < s.events.count; e++) {
      const ev = s.events.list[e];
      if (ev.type === EV.MONSTER_LAND && ev.a === m.slot) landed = true;
      if (ev.type === EV.MONSTER_ATTACK && ev.a === m.slot && ev.b >= 0) hit.add(ev.b);
    }
    if (landed) break;
  }
  const target = hit.has(0) ? 1 : 0;
  return { target, others: hit.size - target, mechs: s.mechs.length, r };
}

/**
 * [C110] Leap trials of one size and brain. The target (bot 0) and the others (bots 1..3 near it) apart (coordinator
 * 2026-12-13): { hits, total, share } of the others, { tHits, tTotal, tShare } of the target, r
 */
function leapShare(data, factory, size, tag) {
  let hits = 0, total = 0, tHits = 0, tTotal = 0, r = 0;
  for (let k = 0; k < C110_LEAP_ANGLES; k++) {
    const res = leapTrial(data, factory, size, `c110-leap-${tag}-${k}`, (2 * Math.PI * k) / C110_LEAP_ANGLES);
    hits += res.others; total += res.mechs - 1; tHits += res.target; tTotal++; r = res.r;
  }
  return { hits, total, share: total > 0 ? hits / total : 0, tHits, tTotal, tShare: tTotal > 0 ? tHits / tTotal : 0, r };
}

/** [C110] Spread of the living mechs round the monster: run of `ticks` with sampling (wave fight only) */
function spreadRun(s, ticks) {
  const mechs = s.mechs;
  let pairs = 0, heap = 0, line = 0, sum = 0;
  const lineCos = Math.cos(C110_LINE_DEG * Math.PI / 180);
  for (let k = 1; k <= ticks; k++) {
    s.step(null);
    if (k % C110_SAMPLE_EVERY !== 0) continue;
    const slot = huntSlot(s);
    if (slot < 0) continue;
    const m = s.monsters.list[slot];
    if (m.state === MONSTER_STATE.EMERGE) continue;
    for (let i = 0; i < mechs.length; i++) {
      const a = mechs[i];
      if (!a.alive) continue;
      for (let j = i + 1; j < mechs.length; j++) {
        const b = mechs[j];
        if (!b.alive) continue;
        const d = Math.hypot(a.x - b.x, a.z - b.z);
        pairs++; sum += d;
        if (d < C110_HEAP) heap++;
        const ax = a.x - m.x, az = a.z - m.z, bx = b.x - m.x, bz = b.z - m.z;
        const la = Math.hypot(ax, az), lb = Math.hypot(bx, bz);
        if (la > C110_TOL && lb > C110_TOL && (ax * bx + az * bz) / (la * lb) >= lineCos) line++;
      }
    }
  }
  return { pairs, mean: pairs > 0 ? sum / pairs : 0, heap: pairs > 0 ? heap / pairs : 0, line: pairs > 0 ? line / pairs : 0 };
}

/**
 * [C110] Mech 0 knocked down by a forced bite (the bite ticks with an idle command for mech 0: its brain would strike
 * the bite off), then the bots play: { pinned, released, reason, rescuer, seconds }
 */
function pinnedRun(data, seed, { balance = null, allies = 0 } = {}) {
  const { s, m } = botSim(data, seed, createBrain, { type: 'leaper', wave: 1 }, { allies, pin: 1, balance });
  const o = s.mechs[0];
  placeMech(o, C107_BASE.x, C107_BASE.z);
  if (s.mechs[1]) placeMech(s.mechs[1], C110_ALLY_A.x, C110_ALLY_A.z);
  if (s.mechs[2]) placeMech(s.mechs[2], C110_ALLY_B.x, C110_ALLY_B.z);
  settle(m);
  m.cool.fill(C110_NEVER);
  besides(s, m, o, C110_PIN_GAP);
  forceStrike(s, m, 0);
  const idle = createCommand();
  let pinned = false;
  for (let k = 0; k < s.hz * C110_PIN_WAIT_S && !pinned; k++) {
    s.step(idle);
    for (let e = 0; e < s.events.count; e++) if (s.events.list[e].type === EV.MECH_PINNED) pinned = true;
  }
  const max = s.hz * (s.world.defense.pin.maxSeconds + 1);
  for (let k = 1; pinned && k <= max; k++) {
    s.step(null);
    for (let e = 0; e < s.events.count; e++) {
      const ev = s.events.list[e];
      if (ev.type === EV.MECH_RELEASED && ev.a === 0) {
        return { pinned, released: true, reason: ev.b, rescuer: ev.d, seconds: k / s.hz, maxHp: m.maxHp };
      }
    }
  }
  return { pinned, released: false, reason: -1, rescuer: -1, seconds: max / s.hz, maxHp: m.maxHp };
}

const PIN_NAMES = Object.freeze(['MELEE', 'DAMAGE', 'DEATH', 'TIMEOUT', 'RESET', 'KILLED']);
const pinName = (r) => PIN_NAMES[r] ?? '-';

/** [C110] Defense state hash after C107_DEF_TICKS (data/defense.json, 3 allies, createBrain) */
function defenseHash(balance, rules, defData, defArena, seed) {
  const b = { ...balance, defense: JSON.parse(JSON.stringify(defData)) };
  const s = new ArenaSim({ balance: b, arena: defArena, rules, seed, createBrain, autoPlayer: true,
    match: resolveMatch(b, 'defense', { allies: 3 }) });
  const h = hashRun(s, C107_DEF_TICKS);
  return h[h.length - 1];
}

/**
 * [C110] Monster Hunter bots (docs/blocks/C110.md "Testy"): leap dodge (small / big monster, DefenseBrain "before" vs
 * HunterBrain "after"), spread round the monster, a downed bot frees itself (fist / guns) and allies free it, never into
 * the deep water, a pedestrian on the isle is clamped, holdYaw follows a shoved mech, Defense unchanged (both reference
 * hashes), determinism, the average wave of 4 bots without a player (log). Rows 'C110:'.
 */
export async function hunterBotChecks({ check, log, balance, rules }) {
  const load = async (p) => (await fetch(p)).json();
  const data = { balance, rules, hunter: await load('../data/hunter.json'), arena: await load('../data/arenas/hunter_test.json') };
  const isle = await load('../data/arenas/isle.json');
  const dataIsle = { ...data, arena: isle };
  const before = (sim, mech) => new DefenseBrain(sim, mech);   // the C107 / C109 minimum (leapDodge in flight)

  const defData = await load('../data/defense.json');
  const defArena = await load('../data/arenas/defense.json');

  // the brain of a Monster Hunter match is HunterBrain, of Defense DefenseBrain
  const probe = botSim(data, 'c110-probe', createBrain, C110_SMALL);
  const pb = { ...balance, defense: JSON.parse(JSON.stringify(defData)) };
  const dProbe = new ArenaSim({ balance: pb, arena: defArena, rules, seed: 'c110-probe', createBrain, autoPlayer: true,
    match: resolveMatch(pb, 'defense', { allies: 1 }) });
  check(probe.s.brains[0] instanceof HunterBrain && probe.s.brains[1] instanceof HunterBrain
    && dProbe.brains[1] instanceof DefenseBrain && !(dProbe.brains[1] instanceof HunterBrain),
  'C110: Monster Hunter bots are HunterBrain, Defense bots DefenseBrain');

  // A + B: leap dodge - share of the mechs hit, before (DefenseBrain) and after (HunterBrain)
  const sb = leapShare(data, before, C110_SMALL, 'sb'), sa = leapShare(data, createBrain, C110_SMALL, 'sa');
  const bb = leapShare(data, before, C110_BIG, 'bb'), ba = leapShare(data, createBrain, C110_BIG, 'ba');
  const pct = (x) => `${(x.share * 100).toFixed(1)} % (${x.hits}/${x.total})`;
  const tPct = (x) => `${(x.tShare * 100).toFixed(1)} % (${x.tHits}/${x.tTotal})`;
  check(sa.share <= sb.share && ba.share <= bb.share,
    'C110: leap dodge - the others near the target hit no more often than with the C107 minimum (small wave 1, big wave 11)',
    `small r ${sa.r.toFixed(1)} m: before ${pct(sb)}, after ${pct(sa)}; big r ${ba.r.toFixed(1)} m: before ${pct(bb)}, after ${pct(ba)}`);
  check(ba.share < C110_ESCAPE_GOAL,
    'C110: most other bots get out of the big landing circle (wave 11, spread from the predicted landing)',
    `others hit ${pct(ba)} (goal < ${(C110_ESCAPE_GOAL * 100).toFixed(0)} %)`);
  // the target itself (log: by the physics it gets out only when the leap's reach clips the landing - note c110)
  log(`     C110 leap target hit: small before ${tPct(sb)}, after ${tPct(sa)}; big before ${tPct(bb)}, after ${tPct(ba)}`);

  // A: spread - no heap, a mean distance (isle, real data, 4 bots)
  const spA = spreadRun(hunterSim(dataIsle, 'c110-spread', { allies: 3, brains: true, auto: true, patch: null, waveScale: true }), C110_SPREAD_TICKS);
  const spB = (() => {
    const b = hunterBalance(dataIsle, null, true);
    return spreadRun(new ArenaSim({ balance: b, arena: isle, rules, seed: 'c110-spread', createBrain: before, autoPlayer: true,
      match: resolveMatch(b, 'hunter', { allies: 3 }) }), C110_SPREAD_TICKS);
  })();
  const spTxt = (x) => `mean ${x.mean.toFixed(1)} m, heap ${x.heap.toFixed(4)}, line ${x.line.toFixed(4)} of ${x.pairs}`;
  check(spA.pairs > 0 && spA.heap <= C110_HEAP_SHARE && spA.mean >= C110_MEAN_MIN,
    'C110: bots spread round the monster (no heap, never all in one place)',
    `after ${spTxt(spA)}; before ${spTxt(spB)}`);

  // C: a downed bot frees itself - with a fist at once (MELEE), with guns by its own damage (DAMAGE); allies free it
  const fistBal = JSON.parse(JSON.stringify(balance));
  fistBal.mechs.standard.weapons = [...FIST_WEAPONS];
  const pf = pinnedRun(data, 'c110-pin-fist', { balance: fistBal });
  const pg = pinnedRun(data, 'c110-pin-guns');
  const pa = pinnedRun(data, 'c110-pin-allies', { allies: 2 });
  const pTxt = (x) => `${x.pinned ? '' : 'not pinned, '}${x.released ? `${pinName(x.reason)} after ${x.seconds.toFixed(1)} s${x.rescuer >= 0 ? ` (rescuer ${x.rescuer})` : ''}` : 'still held'}`;
  check(pf.pinned && pf.released && pf.reason === PIN_RELEASE.MELEE && pf.seconds <= C110_SELF_MELEE_S,
    'C110: a downed bot with a fist throws the monster off (melee)', pTxt(pf));
  check(pg.pinned && pg.released && pg.reason === PIN_RELEASE.DAMAGE,
    'C110: a downed bot without melee frees itself by its own fire (5 % of the monster HP, not the timeout)', pTxt(pg));
  // the release takes 5 % of the monster's HP, and its HP grows with the mechs (waves.hpByMechs): compare the rate
  const rate = (x) => (x.seconds > C110_TOL ? x.maxHp / x.seconds : 0);
  check(pa.pinned && pa.released && pa.reason === PIN_RELEASE.DAMAGE && rate(pa) >= rate(pg) * (1 - C110_ALLY_RATE_TOL),
    'C110: allies free a downed bot (fire at the holder) - the release rate (monster HP / s) not below alone',
    `${pTxt(pa)} (HP ${pa.maxHp.toFixed(0)}); alone ${pg.seconds.toFixed(1)} s (HP ${pg.maxHp.toFixed(0)}); `
    + `rate ${rate(pa).toFixed(0)} vs ${rate(pg).toFixed(0)} HP/s (tolerance ${(C110_ALLY_RATE_TOL * 100).toFixed(0)} %)`);

  // D: never into the deep water, the shallows avoided; HunterBrain goals on the island; the average wave (log)
  const shore = isle.water.shoreRadius;   // [C134] the deep edge: deepRadiusAt(prepared water, x, z) (irregular)
  const mechR = rules.mech.radius;
  let goalsWet = 0, touch = 0, wet = 0, shallow = 0, mechTicks = 0;
  const waves = [];
  let survived = 0;
  for (let k = 0; k < C110_AVG_SEEDS; k++) {
    // [C134 QA] without the full repair: this row measures the brain (C110's "neither hopeless nor immortal" in 900 s);
    // with the repair the bots last ~1200 - 1500 s (wave 13) - the natural end is C134's own row (until the end)
    const s = hunterSim(dataIsle, `c110-avg-${k}`, { allies: 3, brains: true, auto: true, waveScale: true,
      patch: (d) => { delete d.upgrades.repair; return d; } });
    const max = s.hz * C110_AVG_MAX_S;
    let n = 0;
    const sw = s.world.arena.water;
    for (; n < max && s.winnerTeam < 0; n++) {
      s.step(null);
      for (let i = 0; i < s.mechs.length; i++) {
        const o = s.mechs[i];
        const br = s.brains[i];
        if (br && Math.hypot(br.goalX, br.goalZ) > deepRadiusAt(sw, br.goalX, br.goalZ) - mechR + C110_TOL) goalsWet++;
        if (!o.alive) continue;
        mechTicks++;
        const rr = Math.hypot(o.x, o.z);
        const deep = deepRadiusAt(sw, o.x, o.z);
        if (rr > deep - mechR + C110_TOL) wet++;
        if (rr > deep - mechR - C110_TOUCH_EPS) touch++;
        if (rr > shore) shallow++;
      }
    }
    if (s.winnerTeam < 0) survived++;
    waves.push(s.defense.wave);
  }
  const avg = waves.reduce((a, b) => a + b, 0) / Math.max(1, waves.length);
  check(goalsWet === 0 && wet === 0 && touch <= mechTicks * C110_TOUCH_SHARE,
    'C110: bots never walk into the deep water (goals on the island, hardly touching the boundary)',
    `${mechTicks} mech-ticks: beyond ${wet}, touching ${touch}, in the shallows ${(100 * shallow / Math.max(1, mechTicks)).toFixed(1)} %, wet goals ${goalsWet}`);
  check(avg >= C110_AVG_MIN && survived < C110_AVG_SEEDS,
    'C110: 4 bots without a player - neither hopeless nor immortal (average wave, log for tuning)',
    `waves ${waves.join(', ')} (average ${avg.toFixed(1)}; ${survived} of ${C110_AVG_SEEDS} still alive after ${C110_AVG_MAX_S} s)`);

  // D3: the pilot on foot on the isle stops at the deep water (onFoot.js clampToIsland)
  const fs = hunterSim(dataIsle, 'c110-foot', { allies: 0 });
  createOnFoot(fs);
  const fa = C110_FOOT_DIR, fyaw = Math.atan2(-Math.cos(fa), -Math.sin(fa));   // forward (-sin yaw, -cos yaw) = outwards
  startOnFoot(fs, Math.cos(fa) * C110_FOOT_FROM, Math.sin(fa) * C110_FOOT_FROM, fyaw);
  const fc = createCommand();
  fc.throttle = 1; fc.aimYaw = fyaw; fc.aimPitch = 0;
  let footMax = 0;
  for (let k = 0; k < fs.hz * C110_FOOT_S; k++) {
    stepOnFoot(fs, fc, fs.dt);
    footMax = Math.max(footMax, Math.hypot(fs.onFoot.x, fs.onFoot.z));
  }
  const footLim = deepRadiusAt(fs.world.arena.water, Math.cos(fa), Math.sin(fa)) - fs.onFoot.rules.radius;   // [C134] its direction
  check(footMax <= footLim + C110_TOL && footMax > shore,
    'C110: a pilot on foot on the isle walks into the shallows but never past the deep water boundary',
    `max ${footMax.toFixed(2)} m (limit ${footLim.toFixed(2)})`);

  // E: holdYaw follows a held mech shoved sideways (QA C115)
  const H = huntOne(data, 'leaper', 'c110-holdyaw', { patch: (d) => { d.pin.chance = 1; return d; } });
  settle(H.m);
  H.m.cool.fill(C110_NEVER);
  besides(H.s, H.m, H.o, C110_PIN_GAP);
  forceStrike(H.s, H.m, 0);
  const hp = stepUntil(H.s, H.s.hz, (e) => e.type === EV.MECH_PINNED);
  const ux = H.m.x - H.o.x, uz = H.m.z - H.o.z, ul = Math.hypot(ux, uz);
  placeMech(H.o, H.o.x - (uz / ul) * C110_SHOVE, H.o.z + (ux / ul) * C110_SHOVE);
  stepN(H.s, null, H.s.hz * C110_SHOVE_S);
  const want = Math.atan2(-(H.o.x - H.m.x), -(H.o.z - H.m.z));
  const yawErr = Math.abs(Math.atan2(Math.sin(H.m.yaw - want), Math.cos(H.m.yaw - want)));
  const J = H.s.world.defense.pin.jitter;
  const amp = J.yaw * (Math.abs(J.main) + Math.abs(J.second));
  check(hp.found && H.m.state === MONSTER_STATE.BITE_HOLD && yawErr <= amp + C110_YAW_TOL,
    'C110: a held mech shoved sideways - the monster turns to face it (holdYaw every tick)',
    `off ${(yawErr * 180 / Math.PI).toFixed(1)}° (twitch ±${(amp * 180 / Math.PI).toFixed(1)}°)`);

  // determinism: 4 bots on the isle, 150 s, same seed -> same hashes
  const dA = hunterSim(dataIsle, 'c110-det', { allies: 3, brains: true, auto: true, patch: null, waveScale: true });
  const dB = hunterSim(dataIsle, 'c110-det', { allies: 3, brains: true, auto: true, patch: null, waveScale: true });
  const ha = hashRun(dA, HUNT_DET_TICKS), hb = hashRun(dB, HUNT_DET_TICKS);
  const diff = ha.findIndex((x, i) => x !== hb[i]);
  check(diff === -1 && dA.defense.wave >= 1, 'C110: determinism - 4 HunterBrain bots on the isle, same seed -> same hashes',
    diff === -1 ? `${ha.length} hashes, wave ${dA.defense.wave}` : `first difference at sample ${diff}`);

  // Defense unchanged: both reference hashes (C107 and C109 runs)
  const h107 = defenseHash(balance, rules, defData, defArena, 'c107-defense');
  const h109 = defenseHash(balance, rules, defData, defArena, 'c109-defense');
  check(String(h107) === String(C110_DEFENSE_HASH_C107) && String(h109) === String(C110_DEFENSE_HASH_C109),
    'C110: Defense unchanged - the reference state hashes (seeds c107-defense / c109-defense, 90 s, 3 allies)',
    `${h107} / ${h109} (references ${C110_DEFENSE_HASH_C107} / ${C110_DEFENSE_HASH_C109})`);
}

// ------------------------------------------------------------------------------------------------ [C112] signature moves

const C112_NEVER = 1e6;
const C112_TOL = 1e-6;
const C112_MAX_TICKS = 30 * 15;          // at most 15 s for a whole signature move in a check
const C112_ROLL_GAP = 30;                // m edge to edge: cragback roll window 15..60 (scale 1: legacy waves)
const C112_CRASH_MECH = Object.freeze({ x: 0, z: 5 });     // hunter_test: the tall box (0, -20, 8 x 8) lies between ...
const C112_CRASH_MON = Object.freeze({ x: 0, z: -60 });    // ... the mech and the rolling monster
const C112_BURROW_GAP = 40;              // burrower window 15..120
const C112_ESCAPE = 40;                  // m the mech is moved out of a warn circle
const C112_PULL_GAP = 25;                // beakmaw window 10..45
const C112_SIDESTEP = 15;                // m: the mech steps aside from the tentacles' aim
const C112_BREAK_SHARE = 0.04;           // share of maxHp dealt while dragging (breakShare 0.03)
const C112_HEAD_GAP = 2;                 // twinmaw bite gap to mech 0
const C112_HEAD_SIDE = 8;                // mech 1 this far beside mech 0 (in the second head's reach and arc)
const C112_DIVE_FROM = Object.freeze({ r: 120, deg: 22.5 });   // isle: an emerge lane (no building), on land
const C112_DIVE_LOSS = 0.3;              // share of maxHp lost before the think (hpShare 0.25)
const C112_HIT_DAMAGE = 100;             // damage of the ball checks
const C112_TRIAL_ANGLES = 4;             // bot trials per brain (the monster from these many bearings)
const C112_DET_TICKS = 30 * 150;         // 4 bots on the isle with every signature on
const SIG_NAMES = Object.freeze(['-', 'ROLL_CURL', 'ROLL', 'ROLL_CRASH', 'ROLL_UNCURL', 'BURROW_DIG', 'BURROW_UNDER', 'BURROW_WARN',
  'BURROW_SURFACE', 'DIVE_RUN', 'DIVE_SINK', 'DIVE_UNDER', 'DIVE_WARN', 'PULL_AIM', 'PULL_SHOT', 'PULL_DRAG', 'PULL_BITE',
  'HEADS_WIND', 'HEADS_BITE']);

/** data/hunter.json without any signature section (the reference of "signatures off = as before C112") */
function stripSignatures(d) {
  for (const [id, t] of Object.entries(d.monsters ?? {})) if (!id.startsWith('_') && t && typeof t === 'object') delete t.signature;
  return d;
}

/**
 * [C112] A hunter sim whose wave 1 is typeId with its signature forced on (the dev switch), pin chance `pin`; mech 0 at
 * C107_BASE; the monster settled (walking), every attack of attacks[] on a cooldown that never ends, the signature ready
 */
function sigOne(data, typeId, seed, { allies = 0, pin = 0, arena = null } = {}) {
  const d2 = arena ? { ...data, arena } : data;
  const r = huntOne(d2, typeId, seed, { allies, patch: (d) => { if (d.pin) d.pin.chance = pin; return d; } });
  forceHuntSignatures(r.s, true);
  settle(r.m);
  r.m.cool.fill(C112_NEVER);
  r.m.sigCool = 0;
  r.m.sigHp = r.m.hp;
  return r;
}

/** Steps until the monster's signature is over (m.sig back to 0) or max ticks; returns every event */
function untilSigEnd(s, m, max = C112_MAX_TICKS) {
  const evs = [];
  for (let i = 0; i < max; i++) {
    s.step(null);
    evs.push(...evCopies(s));
    if (m.sig === SIG.NONE && i > 0) break;
  }
  return evs;
}

const sigEv = (evs, slot, phase) => evs.find((e) => e.type === EV.MONSTER_SIG && e.a === slot && e.b === phase) ?? null;

/**
 * [C112] One bot trial: monster `type` (wave 1, signatures forced) from bearing `ang` round bot 0 at gap `gap` (x its size),
 * bots 1..3 behind bot 0 off to both sides (farther from the monster: it keeps bot 0), the bots walk a moment, then its
 * signature starts at its next think. Returns { hits: mechs hit by the move, total: mechs }.
 */
function sigTrial(data, factory, type, seed, ang, gap, sides) {
  const { s, m } = botSim(data, seed, factory, { type, wave: 1 });
  forceHuntSignatures(s, true);
  const mechR = data.rules.mech.radius;
  const o0 = s.mechs[0];
  placeMech(o0, C107_BASE.x, C107_BASE.z);
  const ux = Math.cos(ang), uz = Math.sin(ang);
  for (let i = 1; i < s.mechs.length; i++) {
    const side = sides[(i - 1) % sides.length];
    placeMech(s.mechs[i], o0.x - ux * side.back - uz * side.off, o0.z - uz * side.back + ux * side.off);
  }
  settle(m);
  m.cool.fill(C112_NEVER);
  const d = m.radius + mechR + gap * m.scale;
  m.x = m.prevX = o0.x + ux * d; m.z = m.prevZ = o0.z + uz * d;
  m.yaw = Math.atan2(ux, uz);   // facing bot 0 (forward = (-sin, -cos))
  m.sigCool = C112_NEVER; m.target = 0;
  for (let k = 0; k < C110_WARM_TICKS; k++) s.step(null);
  m.sigCool = 0; m.thinkTimer = 0;
  const evs = untilSigEnd(s, m);
  const hit = new Set();
  for (const e of evs) if (e.type === EV.MONSTER_ATTACK && e.a === m.slot && e.b >= 0) hit.add(e.b);   // reached (blocked too)
  return { hits: hit.size, total: s.mechs.length, started: evs.some((e) => e.type === EV.MONSTER_SIG && e.a === m.slot) };
}

function trialShare(data, factory, type, tag, gap, sides) {
  let hits = 0, total = 0, started = 0;
  for (let a = 0; a < C112_TRIAL_ANGLES; a++) {
    const r = sigTrial(data, factory, type, `c112-${type}-${tag}-${a}`, (a / C112_TRIAL_ANGLES) * 2 * Math.PI + 0.3, gap, sides);
    hits += r.hits; total += r.total; if (r.started) started++;
  }
  return { hits, total, started, share: total > 0 ? hits / total : 0 };
}

/**
 * [C112] Monster Hunter signature moves (docs/blocks/C112.md "Testy"; rows 'C112:'): off = byte for byte as before
 * (hashes with / without the signature data, Defense references), the dev switch, roll (hit, crash at an obstacle,
 * ball takes only weak spot hits in full, mechs beside the lane), burrow (hidden, warn circle, burst / escape), pull
 * (drag + bite, a side step dodges, damage breaks it), twin heads (the second head bites another mech while the first
 * bites), dive (into the water, hidden, comes up in the shallows away from the dive point, rises), bots before / after
 * (roll lane, burrow circle), 4 bots on the isle with every signature on (determinism, nothing beyond the deep water).
 */
export async function hunterSignatureChecks({ check, log, balance, rules }) {
  const load = async (p) => (await fetch(p)).json();
  const data = { balance, rules, hunter: await load('../data/hunter.json'), arena: await load('../data/arenas/hunter_test.json') };
  const isle = await load('../data/arenas/isle.json');
  const dataIsle = { ...data, arena: isle };
  const mechR = rules.mech.radius;
  const before = (sim, mech) => new DefenseBrain(sim, mech);

  // data: every signature present, on exactly as HUNT_SIGS_ENABLED (user 2026-12-16: burrow, dive), the rest off
  const probe = hunterSim(data, 'c112-probe', { patch: null, waveScale: true });
  const kinds = probe.world.defense.types.filter((t) => t.sig).map((t) => `${t.id ?? '?'}:${t.sig.kind}${t.sig.enabled ? '+' : ''}`);
  check(probe.world.defense.types.filter((t) => t.sig).length === 5 && probe.world.defense.sigOn
    && probe.world.defense.types.every((t) => !t.sig || t.sig.enabled === (HUNT_SIGS_ENABLED[t.id]?.signature === true)),
  'C112: five types carry a signature, on exactly as decided 2026-12-16 (burrow, dive), the rest off (sigOn true)', kinds.join(', '));

  // off = as before C112: the same hashes with and without the signature sections (isle, 4 bots, 150 s); both runs
  // force every signature off themselves (the data has some on since 2026-12-16)
  const offA = hunterSim(dataIsle, 'c112-off', { allies: 3, brains: true, auto: true, patch: allSigsOff, waveScale: true });
  const offB = hunterSim(dataIsle, 'c112-off', { allies: 3, brains: true, auto: true,
    patch: (d) => stripSignatures(allSigsOff(d)), waveScale: true });
  const hA = hashRun(offA, HUNT_DET_TICKS), hB = hashRun(offB, HUNT_DET_TICKS);
  const offDiff = hA.findIndex((x, i) => x !== hB[i]);
  check(offDiff === -1 && hA.length === hB.length, 'C112: signatures off - the same state hashes as data without them (isle, 4 bots, 150 s)',
    offDiff === -1 ? `${hA.length} hashes, wave ${offA.defense.wave}` : `first difference at sample ${offDiff}`);
  let sigSeen = 0;
  for (const m of offA.monsters.list) if (m.sig !== SIG.NONE) sigSeen++;
  check(sigSeen === 0 && offA.mechs.every((p) => p.pulledBy === -1), 'C112: signatures off - no monster ever in a signature phase');

  // Defense unchanged (reference hashes)
  const defData = await load('../data/defense.json');
  const defArena = await load('../data/arenas/defense.json');
  const h107 = defenseHash(balance, rules, defData, defArena, 'c107-defense');
  const h109 = defenseHash(balance, rules, defData, defArena, 'c109-defense');
  check(String(h107) === String(C110_DEFENSE_HASH_C107) && String(h109) === String(C110_DEFENSE_HASH_C109),
    'C112: Defense unchanged - the reference state hashes', `${h107} / ${h109}`);

  // the dev switch on / off
  const sw = hunterSim(data, 'c112-switch', { patch: allSigsOff, waveScale: true });   // off by force: the switch alone decides
  const on = forceHuntSignatures(sw, true), off = forceHuntSignatures(sw, false);
  check(on === true && off === false && sw.world.defense.sigForce === false, 'C112: dev switch forceHuntSignatures turns them on and off');

  // ROLL: hits its target, ends; the ball takes only weak spot hits in full
  {
    const { s, m, o } = sigOne(data, 'cragback', 'c112-roll');
    besides(s, m, o, C112_ROLL_GAP);
    m.thinkTimer = 0;
    const hp0 = hpOf(o);
    let ballHp = -1, weakHp = -1;
    const evs = [];
    for (let i = 0; i < C112_MAX_TICKS; i++) {
      s.step(null);
      evs.push(...evCopies(s));
      if (m.sig === SIG.ROLL && ballHp < 0) {   // the ball: a body hit x bodyShare, a weak spot hit in full
        const h0 = m.hp;
        damageMonster(s, m.slot, C112_HIT_DAMAGE, -1, m.x, 1, m.z);
        ballHp = h0 - m.hp;
        const h1 = m.hp;
        damageMonster(s, m.slot, C112_HIT_DAMAGE, -1, m.x, 1, m.z, EV_FLAG.WEAK);
        weakHp = h1 - m.hp;
      }
      if (m.sig === SIG.NONE && i > 0) break;
    }
    const g = s.world.defense.types[m.type].sig;
    check(!!sigEv(evs, m.slot, SIG.ROLL_CURL) && !!sigEv(evs, m.slot, SIG.ROLL) && !!attackOf(evs, m.slot, 0) && hpOf(o) < hp0,
      'C112: roll - curls, rolls and hits its target', `lost ${(hp0 - hpOf(o)).toFixed(1)}`);
    check(Math.abs(ballHp - C112_HIT_DAMAGE * g.bodyShare) < C112_TOL && Math.abs(weakHp - C112_HIT_DAMAGE) < C112_TOL,
      'C112: roll - the ball takes bodyShare of a body hit, a weak spot hit in full', `body ${ballHp}, weak ${weakHp}`);
  }
  // ROLL: an obstacle on the lane - crash short of it, the mech behind it untouched
  {
    const { s, m, o } = sigOne(data, 'cragback', 'c112-crash');
    placeMech(o, C112_CRASH_MECH.x, C112_CRASH_MECH.z);
    m.x = m.prevX = C112_CRASH_MON.x; m.z = m.prevZ = C112_CRASH_MON.z; m.yaw = Math.PI;   // facing +z
    m.thinkTimer = 0;
    const hp0 = hpOf(o);
    const evs = untilSigEnd(s, m);
    const box = s.world.arena.obstacles.find((b) => b.minX <= 0 && b.maxX >= 0 && b.minZ <= -20 && b.maxZ >= -20);
    check(!!sigEv(evs, m.slot, SIG.ROLL_CRASH) && !!box && m.z <= box.minZ - m.radius + C112_TOL && hpOf(o) === hp0,
      'C112: roll - crashes short of an obstacle on its lane (never through it), the mech behind it untouched',
      `stopped at z ${m.z.toFixed(2)} (box from ${box ? box.minZ : '?'} - r ${m.radius.toFixed(1)})`);
  }
  // BURROW: hidden underground, a warn circle at the mech; standing in it = hit, out of it = missed
  for (const escape of [false, true]) {
    const { s, m, o } = sigOne(data, 'burrower', `c112-burrow-${escape ? 'out' : 'in'}`);
    besides(s, m, o, C112_BURROW_GAP);
    m.thinkTimer = 0;
    const hp0 = hpOf(o);
    const evs = [];
    let hidden = false, untouched = false, warnD = -1;
    for (let i = 0; i < C112_MAX_TICKS; i++) {
      s.step(null);
      const e = evCopies(s);
      evs.push(...e);
      if (m.sig === SIG.BURROW_UNDER && !hidden) {
        hidden = true;
        const h = m.hp;
        untouched = !damageMonster(s, m.slot, C112_HIT_DAMAGE, 0, m.x, 1, m.z) && m.hp === h;
      }
      const w = e.find((x) => x.type === EV.MONSTER_SIG && x.a === m.slot && x.b === SIG.BURROW_WARN);
      if (w) {
        warnD = Math.hypot(w.x - o.x, w.z - o.z);
        if (escape) placeMech(o, o.x + C112_ESCAPE, o.z);
      }
      if (m.sig === SIG.NONE && i > 0) break;
    }
    const land = evs.find((e) => e.type === EV.MONSTER_LAND && e.a === m.slot && e.b === -1);
    const hit = !!attackOf(evs, m.slot, 0);
    check(hidden && untouched && warnD >= 0 && !!land && (escape ? !hit && hpOf(o) === hp0 : hit && hpOf(o) < hp0),
      escape ? 'C112: burrow - a mech that steps out of the warn circle is missed'
        : 'C112: burrow - untouchable underground, the warn circle at the mech, the burst hits it',
      `warn ${warnD.toFixed(2)} m from the mech, lost ${(hp0 - hpOf(o)).toFixed(1)}`);
  }
  // PULL: drag + bite; a side step dodges; damage breaks the drag
  {
    const { s, m, o } = sigOne(data, 'beakmaw', 'c112-pull');
    besides(s, m, o, C112_PULL_GAP);
    m.thinkTimer = 0;
    const d0 = Math.hypot(o.x - m.x, o.z - m.z);
    let pulled = false;
    const evs = [];
    for (let i = 0; i < C112_MAX_TICKS; i++) {
      s.step(null);
      evs.push(...evCopies(s));
      if (o.pulledBy === m.slot) pulled = true;
      if (m.sig === SIG.NONE && i > 0) break;
    }
    const d1 = Math.hypot(o.x - m.x, o.z - m.z);
    check(pulled && !!sigEv(evs, m.slot, SIG.PULL_BITE) && !!attackOf(evs, m.slot, 0) && d1 < d0 - C112_PULL_GAP / 2 && o.pulledBy === -1,
      'C112: pull - the tentacles catch the mech, drag it to the beak and it bites', `${d0.toFixed(1)} -> ${d1.toFixed(1)} m`);
  }
  {
    const { s, m, o } = sigOne(data, 'beakmaw', 'c112-pull-dodge');
    besides(s, m, o, C112_PULL_GAP);
    m.thinkTimer = 0;
    const r = stepUntil(s, C112_MAX_TICKS, (e) => e.type === EV.MONSTER_SIG && e.a === m.slot && e.b === SIG.PULL_SHOT);
    placeMech(o, o.x, o.z + C112_SIDESTEP);
    const evs = untilSigEnd(s, m);
    const end = evs.find((e) => e.type === EV.MONSTER_SIG && e.a === m.slot && e.b === SIG.NONE);
    check(r.found && !!end && end.v === SIG_END.MISSED && o.pulledBy === -1, 'C112: pull - a side step out of the aim dodges the tentacles',
      `end reason ${end ? end.v : '-'}`);
  }
  {
    const { s, m, o } = sigOne(data, 'beakmaw', 'c112-pull-break');
    besides(s, m, o, C112_PULL_GAP);
    m.thinkTimer = 0;
    const r = stepUntil(s, C112_MAX_TICKS, (e) => e.type === EV.MONSTER_SIG && e.a === m.slot && e.b === SIG.PULL_DRAG);
    damageMonster(s, m.slot, m.maxHp * C112_BREAK_SHARE, 0, m.x, 1, m.z);
    const evs = untilSigEnd(s, m);
    const end = evs.find((e) => e.type === EV.MONSTER_SIG && e.a === m.slot && e.b === SIG.NONE);
    check(r.found && !!end && end.v === SIG_END.BROKEN && o.pulledBy === -1 && !attackOf(evs, m.slot, 0),
      'C112: pull - breakShare x maxHp of damage while dragging frees the mech (no bite)', `end reason ${end ? end.v : '-'}`);
  }
  // TWIN HEADS: the second head bites mech 1 while the first bites mech 0
  {
    const { s, m, o } = sigOne(data, 'twinmaw', 'c112-heads', { allies: 1 });
    const o1 = s.mechs[1];
    besides(s, m, o, C112_HEAD_GAP);
    placeMech(o1, o.x + C112_HEAD_GAP, o.z + C112_HEAD_SIDE);
    forceStrike(s, m, 0);
    const hp1 = hpOf(o1);
    const evs = [];
    for (let i = 0; i < s.hz * 2; i++) { s.step(null); evs.push(...evCopies(s)); }
    const head = evs.find((e) => e.type === EV.MONSTER_ATTACK && e.a === m.slot && e.b >= 0 && (e.v & HUNT_HOOK_HEAD2) !== 0);
    check(!!attackOf(evs, m.slot, 0) && !!head && head.b === 1 && hpOf(o1) < hp1,
      'C112: twin heads - the second head bites the other mech while the first bites its own',
      head ? `head hit mech ${head.b}, ${head.c.toFixed(1)}` : 'no second head hit');
  }
  // DIVE: after hpShare lost it runs into the water, hides, comes up in the shallows away from the dive point
  {
    const { s, m } = sigOne(data, 'abyssal', 'c112-dive', { arena: isle });
    const a = C112_DIVE_FROM.deg * Math.PI / 180;
    m.x = m.prevX = Math.sin(a) * C112_DIVE_FROM.r; m.z = m.prevZ = Math.cos(a) * C112_DIVE_FROM.r;
    s.mechs.forEach((p) => placeMech(p, 0, 0));
    m.hp = m.maxHp * (1 - C112_DIVE_LOSS); m.sigHp = m.maxHp;
    m.thinkTimer = 0;
    let hidden = false, sinkX = 0, sinkZ = 0;
    let emerged = false;
    const evs = [];
    for (let i = 0; i < C112_MAX_TICKS * 2; i++) {
      s.step(null);
      evs.push(...evCopies(s));
      if (m.sig === SIG.DIVE_SINK) { sinkX = m.sigX; sinkZ = m.sigZ; }
      if (m.sig === SIG.DIVE_UNDER && !hidden) hidden = !damageMonster(s, m.slot, C112_HIT_DAMAGE, 0, m.x, 1, m.z);
      if (m.state === MONSTER_STATE.EMERGE && m.sig === SIG.NONE) emerged = true;
      if (emerged && m.state === MONSTER_STATE.WALK) break;
    }
    const w = s.world.arena.water;
    const r = Math.hypot(m.x, m.z);
    const moved = Math.hypot(m.x - sinkX, m.z - sinkZ);
    const minMove = s.rules.defense.hunter.signatures.diveMinMove * m.scale;
    check(!!sigEv(evs, m.slot, SIG.DIVE_RUN) && hidden && emerged && r > w.shoreRadius - C112_TOL && r < w.deepRadius
      && moved >= minMove - C112_TOL && Math.abs(m.sigHp - m.hp) < C112_TOL,
    'C112: dive - into the water, untouchable, up in the shallows away from where it dived, rising as a wave monster',
    `up at r ${r.toFixed(1)} (shore ${w.shoreRadius}, deep ${w.deepRadius}), ${moved.toFixed(1)} m from the dive point`);
  }

  // bots before / after: roll lane and burrow circle (share of mechs hit)
  const lane = [{ back: 4, off: 8 }, { back: 4, off: -8 }, { back: 10, off: 3 }];
  const rb = trialShare(data, before, 'cragback', 'b', C112_ROLL_GAP, lane);
  const ra = trialShare(data, createBrain, 'cragback', 'a', C112_ROLL_GAP, lane);
  const near = [{ back: 3, off: 5 }, { back: 3, off: -5 }, { back: -3, off: 4 }];
  const bb = trialShare(data, before, 'burrower', 'b', C112_BURROW_GAP, near);
  const ba = trialShare(data, createBrain, 'burrower', 'a', C112_BURROW_GAP, near);
  const pc = (x) => `${(x.share * 100).toFixed(1)} % (${x.hits}/${x.total}, started ${x.started}/${C112_TRIAL_ANGLES})`;
  // (C112_TRIAL_ANGLES x 4 mechs per brain: one hit of tolerance for the noise of so few trials)
  check(ra.hits <= rb.hits + 1 && ba.hits <= bb.hits + 1 && ra.started > 0 && ba.started > 0,
    'C112: bots dodge a roll lane and run out of a burrow circle no worse than the C107 minimum (+1 hit tolerance)',
    `roll before ${pc(rb)}, after ${pc(ra)}; burrow before ${pc(bb)}, after ${pc(ba)}`);

  // 4 bots on the isle, every signature on: determinism, no monster beyond the deep water, the phases seen
  const runOn = () => {
    const s = hunterSim(dataIsle, 'c112-det', { allies: 3, brains: true, auto: true, patch: null, waveScale: true });
    forceHuntSignatures(s, true);
    const w = s.world.arena.water;
    const hashes = [];
    const phases = new Set();
    let outside = 0;
    for (let t = 1; t <= C112_DET_TICKS; t++) {
      s.step(null);
      for (const m of s.monsters.list) {
        if (!m.alive) continue;
        if (m.sig !== SIG.NONE) phases.add(m.sig);
        // the ball's centre in the deep water ([C134] the irregular edge in its direction)
        if (m.sig === SIG.ROLL && Math.hypot(m.x, m.z) > deepRadiusAt(w, m.x, m.z) + C112_TOL) outside++;
      }
      if (t % HUNT_HASH_EVERY === 0) hashes.push(s.stateHash());
    }
    return { hashes, phases, outside, wave: s.defense.wave };
  };
  const dA = runOn(), dB = runOn();
  const dd = dA.hashes.findIndex((x, i) => x !== dB.hashes[i]);
  check(dd === -1 && dA.outside === 0, 'C112: determinism - 4 bots on the isle with every signature on, same seed -> same hashes; no roll past the deep water',
    `${dA.hashes.length} hashes, wave ${dA.wave}, phases ${[...dA.phases].map((p) => SIG_NAMES[p] ?? p).join(' ') || 'none'}`);
}

// ================================================================================================ [C113] ranged signatures
const C113_KINDS = Object.freeze({ leaper: RSIG.SLIME, scythe: RSIG.SPINE_FAN, twinmaw: RSIG.ROAR, skimmer: RSIG.DISCHARGE,
  cragback: RSIG.LOB, hive: RSIG.SWARM, beakmaw: RSIG.INK, sailback: RSIG.BEAM, lurer: RSIG.FLASH, burrower: RSIG.LAVA,
  abyssal: RSIG.GEYSER });
const C113_NEVER = 1e6;
const C113_TOL = 1e-6;
const C113_SHOT_GAP = 30;              // m edge to edge: every projectile / lob / beam / flash window holds it (legacy scale 1)
const C113_ROAR_GAP = 12;              // twinmaw roar window 0..25 (and beyond its second head's 6.5)
const C113_SWARM_GAP = 40;             // hive window 20..80
const C113_FLY_TICKS = 30 * 3;         // at most 3 s for a projectile to arrive
const C113_RAISE_TICKS = 30;           // ticks the shield trigger is held before the strike (fully raised)
const C113_KNOCK_TOL = 0.5;            // m: a throw's distance vs knockback (steps, collision)
const C113_SIDE = 20;                  // m the mech steps sideways out of a beam / circle (escape checks)
const C113_SHOT_SPEED = 150;           // m/s of the test shot at a flyer ...
const C113_SHOT_FROM = 3;              // ... fired from this far beside it
const C113_FLYER_WAIT = 10;            // ticks the flyers fly before the test shot
const C113_OVERFLOW = 20;              // strikes of the pool overflow check
const C113_BURN_TICKS = 30 * 2;        // s x hz in a lava pool
const C113_BLIND_MIN = 0.5;            // looking straight at the lure: blinded at least this much (head above the eye)
const C113_TRIAL_ANGLES = 4;           // bot trials per brain and signature
const C113_TRIAL_TICKS = 30 * 8;       // at most this long per trial
const C113_DET_TICKS = 30 * 150;       // 4 bots on the isle with every signature on
// docs/notes/c113-hunter-ranged-signatures.md: the 'C107 Defense' hash (seed c107-defense, 90 s, 3 allies) after the
// foreign block C117 (coordinator 2026-12-14; C110_DEFENSE_HASH_C107 above predates C117 and stays as it is)
const C113_DEFENSE_HASH_C107 = 3440812354;   // C121: stateHash + meleeVariant (was 126628576)
const C113_SHIELD_MECH = 'c113Shield';   // a test mech with a raisable shield arm (left trigger), as dev/shield-checks.js

/** data/hunter.json without any rangedSignature (the reference of "ranged signatures off = as before C113") */
function stripRanged(d) {
  for (const [id, t] of Object.entries(d.monsters ?? {})) if (!id.startsWith('_') && t && typeof t === 'object') delete t.rangedSignature;
  return d;
}

/** balance + a test mech with a raisable shield arm (left = shield + fist, right = autocannon; dev/shield-checks.js shR) */
function withShieldMech(balance) {
  const std = balance.mechs.standard;
  return { ...balance, mechs: { ...balance.mechs, [C113_SHIELD_MECH]: { ...std, weapons: ['fist', 'autocannon'],
    armShields: [{ hp: 400, absorb: 0.5, raise: true, bash: true }, null] } } };
}

/**
 * [C113] A hunter sim (legacy waves: scale 1) whose wave 1 is typeId, every signature forced on (the dev switch), mech 0
 * at C107_BASE (shield = the test shield mech); the monster settled, every attack and its C112 move on a cooldown that
 * never ends. Returns { s, m, t, g (type.rsig), k (its attack index), o (mech 0) }.
 */
function rangedOne(data, typeId, seed, { shield = false, allies = 0 } = {}) {
  const d2 = shield ? { ...data, balance: withShieldMech(data.balance) } : data;
  const s = hunterSim(d2, seed, { allies, options: shield ? { playerMech: C113_SHIELD_MECH } : {}, patch: (d) => {
    isolated(d); d.waves.order = [typeId];
    if (d.pin) d.pin.chance = 0;
    return d;
  } });
  for (let i = 0; i < s.mechs.length; i++) {
    s.mechs[i].protect = 0;
    const p = i === 0 ? C107_BASE : C107_OTHER;
    placeMech(s.mechs[i], p.x, p.z);
  }
  startHuntWave(s, 1);
  const m = s.monsters.list[huntSlot(s)];
  forceHuntSignatures(s, true);
  settle(m);
  m.cool.fill(C113_NEVER);
  m.sigCool = C113_NEVER;
  const t = s.world.defense.types[m.type];
  return { s, m, t, g: t.rsig, k: t.rsig ? t.rsig.attack : -1, o: s.mechs[0] };
}

/** Monster m at gap `edge` from mech o (its +x side, facing it), its ranged signature's wind-up ending in the next step */
function rangedStrike(r, edge) {
  const { s, m, o, k } = r;
  besides(s, m, o, edge);
  m.prevX = m.x; m.prevZ = m.z;
  forceStrike(s, m, k);
}

/** Steps n ticks with command c (null = idle), collecting the events */
function stepEv(s, n, c = null) {
  const evs = [];
  for (let i = 0; i < n; i++) { s.step(c); evs.push(...evCopies(s)); }
  return evs;
}

/** Mech 0's command holding the shield trigger (left) with the torso towards (x, z) */
function shieldCmd(o, x, z) {
  const c = createCommand();
  c.fireLeft = true;
  c.aimYaw = yawOf(x - o.x, z - o.z);
  c.aimPitch = 0;
  return c;
}

/** Turns mech o (legs and torso) towards (x, z) */
function faceTo(o, x, z) {
  o.legYaw = o.prevLegYaw = yawOf(x - o.x, z - o.z);
  o.twist = o.prevTwist = 0;
}

/** Raises mech 0's shield towards +x (where besides puts the monster) for C113_RAISE_TICKS; returns the command */
function raiseShield(r) {
  const { s, o } = r;
  faceTo(o, o.x + 1, o.z);   // the monster comes on its +x side (besides)
  const c = shieldCmd(o, o.x + 1, o.z);
  for (let i = 0; i < C113_RAISE_TICKS; i++) s.step(c);
  return c;
}

const fxEv = (evs, kind) => evs.filter((e) => e.type === EV.MONSTER_FX && e.b === kind);
const activeZones = (s, kind) => (s.monsters.fx ? s.monsters.fx.zones.filter((z) => z.active && z.kind === kind) : []);
const sec = (s, ticks) => (ticks * s.dt).toFixed(2);

/**
 * [C113] One bot trial: monster `type` (wave 1 at its wave size, signatures forced) from bearing `ang` at gap `gap` from bot 0
 * (alone), the bot walks a moment, then the ranged signature's whole wind-up starts at it. Returns true when the bot lost HP.
 */
function rangedTrial(data, factory, type, seed, ang, gap) {
  const { s, m, t } = botSim(data, seed, factory, { type, wave: 1 }, { allies: 0 });
  forceHuntSignatures(s, true);
  const o0 = s.mechs[0];
  placeMech(o0, C107_BASE.x, C107_BASE.z);
  settle(m);
  m.cool.fill(C113_NEVER);
  m.sigCool = C113_NEVER;
  const ux = Math.cos(ang), uz = Math.sin(ang);
  const place = () => {
    const d = m.radius + data.rules.mech.radius + gap;
    m.x = m.prevX = o0.x + ux * d; m.z = m.prevZ = o0.z + uz * d;
    m.yaw = Math.atan2(ux, uz);
  };
  place();
  for (let k = 0; k < C110_WARM_TICKS; k++) s.step(null);
  place();
  const at = t.rsig.atk;
  m.state = MONSTER_STATE.WINDUP; m.atk = t.rsig.attack; m.timer = at.windup; m.target = 0; m.strikeTarget = 0;
  m.thinkTimer = C113_NEVER;
  const hp0 = hpOf(o0);
  for (let i = 0; i < C113_TRIAL_TICKS; i++) {
    s.step(null);
    const fx = s.monsters.fx;
    if (i > 0 && m.state === MONSTER_STATE.WALK && (!fx || fx.zoneCount === 0)) break;
  }
  return hpOf(o0) < hp0 - C113_TOL;
}

function rangedTrialShare(data, factory, type, tag, gap) {
  let hits = 0;
  for (let a = 0; a < C113_TRIAL_ANGLES; a++) {
    if (rangedTrial(data, factory, type, `c113-${type}-${tag}-${a}`, (a / C113_TRIAL_ANGLES) * 2 * Math.PI + 0.3, gap)) hits++;
  }
  return { hits, total: C113_TRIAL_ANGLES, share: hits / C113_TRIAL_ANGLES };
}

/**
 * [C113] Monster Hunter ranged signatures (docs/blocks/C113.md "Testy"; rows 'C113:'): every one present and off; off =
 * byte for byte as before (hashes with / without the data, no MONSTER_FX, statuses at rest), Defense reference hash; each
 * of the 11 fires its signature; slime (slow + pool, ends, a shield stops it), spine fan (count), roar (throw + sway, a
 * shield lessens the throw), discharge (through a raised shield, locks it, ends), lob (circle, hit / escaped), swarm
 * (flyers, a bite, a shot brings one down), ink (status fades, a shield stops it), beam (damage, stepped out of, a shield
 * takes it), flash (straight look blinds, looking away does not, a shield lessens it, ends), lava (ball, burning pool,
 * out of it), geyser (warning, column, escaped); pool overflow safe; bots before / after (lob, beam, geyser: hit share);
 * 4 bots on the isle with every signature on (determinism).
 */
export async function hunterRangedSignatureChecks({ check, log, balance, rules }) {
  const load = async (p) => (await fetch(p)).json();
  const data = { balance, rules, hunter: await load('../data/hunter.json'), arena: await load('../data/arenas/hunter_test.json') };
  const isle = await load('../data/arenas/isle.json');
  const dataIsle = { ...data, arena: isle };
  const mechR = rules.mech.radius;
  const before = (sim, mech) => new DefenseBrain(sim, mech);
  const after = (sim, mech) => new HunterBrain(sim, mech);

  // data: all 11 present, prepared, on exactly as HUNT_SIGS_ENABLED (user 2026-12-16: slime, spineFan, flash, lava,
  // geyser), the rest off
  const probe = hunterSim(data, 'c113-probe', { patch: null, waveScale: true });
  const pdef = probe.world.defense;
  const bad = [];
  for (const [id, kind] of Object.entries(C113_KINDS)) {
    const t = pdef.types.find((tp) => tp.id === id);
    const g = t?.rsig;
    const want = HUNT_SIGS_ENABLED[id]?.ranged === true;
    if (!g || g.kind !== kind || !!g.enabled !== want || t.attacks[g.attack]?.rsig !== g || g.atk.rsig !== g || !t.attacks[g.attack].ranged) bad.push(id);
  }
  check(bad.length === 0 && pdef.sigOn && !!probe.monsters.fx,
    'C113: the 11 types carry their ranged signature (kind, the ranged attack it replaces), on exactly as decided 2026-12-16 (sigOn true)',
    bad.length ? `wrong: ${bad.join(', ')}` : `pool: ${probe.monsters.fx.zones.length} zones, ${probe.monsters.fx.flyers.length} flyers`);

  // off = as before C113: the same hashes with and without the rangedSignature sections; nothing of it happens
  const offRun = (patch) => {
    const s = hunterSim(dataIsle, 'c113-off', { allies: 3, brains: true, auto: true, patch, waveScale: true });
    const hashes = [];
    let fxEvents = 0, status = 0;
    for (let t = 1; t <= HUNT_DET_TICKS; t++) {
      s.step(null);
      for (let k = 0; k < s.events.count; k++) if (s.events.list[k].type === EV.MONSTER_FX) fxEvents++;
      for (const p of s.mechs) if (p.slowT || p.slowMul !== 1 || p.lockT || p.blind || p.ink || p.sway) status++;
      if (t % HUNT_HASH_EVERY === 0) hashes.push(s.stateHash());
    }
    const fx = s.monsters.fx;
    return { hashes, fxEvents, status, zones: fx ? fx.zoneCount + fx.flyerCount : 0, wave: s.defense.wave };
  };
  // both runs force every signature off themselves (the data has some on since 2026-12-16)
  const oA = offRun(allSigsOff), oB = offRun((d) => stripRanged(allSigsOff(d)));
  const od = oA.hashes.findIndex((x, i) => x !== oB.hashes[i]);
  check(od === -1 && oA.hashes.length === oB.hashes.length,
    'C113: ranged signatures off - the same state hashes as data without them (isle, 4 bots, 150 s)',
    od === -1 ? `${oA.hashes.length} hashes, wave ${oA.wave}` : `first difference at sample ${od}`);
  check(oA.fxEvents === 0 && oA.status === 0 && oA.zones === 0,
    'C113: ranged signatures off - no MONSTER_FX event, no zone / flyer, every mech status at rest',
    `${oA.fxEvents} events, ${oA.status} status ticks, ${oA.zones} zones / flyers`);

  // Defense unchanged (the reference after C117)
  const defData = await load('../data/defense.json');
  const defArena = await load('../data/arenas/defense.json');
  const h107 = defenseHash(balance, rules, defData, defArena, 'c107-defense');
  const h109 = defenseHash(balance, rules, defData, defArena, 'c109-defense');
  check(String(h107) === String(C113_DEFENSE_HASH_C107), 'C113: Defense unchanged - the C107 reference state hash (after C117)',
    `${h107} (C109 seed: ${h109})`);

  // the dev switch turns the ranged signatures on (and off: zones / statuses cleared)
  {
    const sw = hunterSim(data, 'c113-switch', { patch: allSigsOff, waveScale: true });   // off by force: the switch alone decides
    const on = forceHuntSignatures(sw, true);
    const g = sw.world.defense.types[0].rsig;
    const atOn = g ? huntAtk(sw.world.defense, sw.world.defense.types[0].attacks[g.attack]) === g.atk : false;
    const off = forceHuntSignatures(sw, false);
    const atOff = g ? huntAtk(sw.world.defense, sw.world.defense.types[0].attacks[g.attack]) !== g.atk : false;
    check(on === true && off === false && atOn && atOff, 'C113: dev switch - forceHuntSignatures runs the ranged signature in place of its attack, and back');
  }

  // every one of the 11 fires its signature (CAST with its kind) at the end of its wind-up
  {
    const miss = [];
    for (const [id, kind] of Object.entries(C113_KINDS)) {
      const r = rangedOne(data, id, `c113-cast-${id}`);
      rangedStrike(r, id === 'twinmaw' ? C113_ROAR_GAP : id === 'hive' ? C113_SWARM_GAP : C113_SHOT_GAP);
      const evs = stepEv(r.s, 1);
      if (!fxEv(evs, RFX.CAST).some((e) => e.a === r.m.slot && e.c === kind)) miss.push(id);
    }
    check(miss.length === 0, 'C113: each of the 11 types fires its ranged signature at the end of its wind-up', miss.join(', ') || 'all 11');
  }

  // SLIME: the hit slows the legs, a pool stays; the slow ends; a raised shield stops it
  {
    const r = rangedOne(data, 'leaper', 'c113-slime');
    const { s, o, g } = r;
    rangedStrike(r, C113_SHOT_GAP);
    stepUntil(s, C113_FLY_TICKS, (e) => e.type === EV.MONSTER_FX && e.b === RFX.STATUS && e.c === RSTATUS.SLOW);
    const mul = Math.round(g.slowShare * 255) / 255;
    const pool = activeZones(s, RZONE.SLIME)[0];
    const slowed = o.slowT > 0 && Math.abs(o.slowMul - mul) < C113_TOL;
    check(slowed && !!pool && Math.hypot(pool.x - o.x, pool.z - o.z) <= pool.r,
      'C113: slime - a hit slows the legs (slowShare) and leaves a slime pool under the mech', `slowMul ${o.slowMul.toFixed(3)}, ${o.slowT.toFixed(2)} s`);
    placeMech(o, FAR.x, FAR.z);   // out of the pool
    let n = 0;
    while (o.slowT > 0 && n < C113_NEVER) { s.step(null); n++; if (n > (g.slowSeconds + g.puddleLinger) / s.dt + 2) break; }
    check(o.slowT === 0 && o.slowMul === 1, 'C113: slime - the slow ends (slowSeconds), the legs at full speed again', `${sec(s, n)} s`);
    const rs = rangedOne(data, 'leaper', 'c113-slime-shield', { shield: true });
    if (!rs.o.def.hasShieldRaise) log('C113: slime shield check - NELZE (the test mech has no raisable shield)');
    else {
      const c = raiseShield(rs);
      rangedStrike(rs, C113_SHOT_GAP);
      const evs = stepEv(rs.s, C113_FLY_TICKS, c);
      check(evs.some((e) => e.type === EV.MONSTER_BLOCKED && e.a === 0) && rs.o.slowT === 0,
        'C113: slime - a raised shield in front stops it (no slow)', `shieldRaise ${rs.o.shieldRaise.toFixed(2)}`);
    }
  }

  // SPINE FAN: count projectiles at once
  {
    const r = rangedOne(data, 'scythe', 'c113-fan');
    rangedStrike(r, C113_SHOT_GAP);
    const evs = stepEv(r.s, 1);
    const n = evs.filter((e) => e.type === EV.MONSTER_FIRE && e.a === r.m.slot).length;
    check(n === r.g.count, 'C113: spine fan - count projectiles in one strike', `${n} / ${r.g.count}`);
  }

  // ROAR: the mechs in the cone are thrown and their aim sways; a raised shield lessens the throw
  const roarThrow = (shield) => {
    const r = rangedOne(data, 'twinmaw', `c113-roar-${shield ? 'shield' : 'open'}`, { shield });
    if (shield && !r.o.def.hasShieldRaise) return null;
    const c = shield ? raiseShield(r) : null;
    rangedStrike(r, C113_ROAR_GAP);
    const d0 = Math.hypot(r.o.x - r.m.x, r.o.z - r.m.z);
    const mx = r.m.x, mz = r.m.z;
    r.s.step(c);
    return { r, moved: Math.hypot(r.o.x - mx, r.o.z - mz) - d0 };
  };
  {
    const open = roarThrow(false);
    const { r, moved } = open;
    const other = r.s.mechs[1];
    check(moved >= r.g.knockback - C113_KNOCK_TOL && r.o.sway > 0 && Math.abs(r.o.swayT - r.g.swaySeconds) < r.s.dt * 2
      && (!other || other.sway === 0),
    'C113: roar - the mech in the cone is thrown knockback away and its aim sways (swaySeconds); one outside untouched',
    `thrown ${moved.toFixed(2)} m, sway ${r.o.sway.toFixed(2)} for ${r.o.swayT.toFixed(2)} s`);
    const sh = roarThrow(true);
    if (!sh) log('C113: roar shield check - NELZE (the test mech has no raisable shield)');
    else check(sh.moved < moved - C113_KNOCK_TOL && sh.moved <= r.g.knockback * r.g.shieldKnockShare + C113_KNOCK_TOL,
      'C113: roar - a raised shield in front lessens the throw (shieldKnockShare)', `${sh.moved.toFixed(2)} vs ${moved.toFixed(2)} m`);
  }

  // DISCHARGE: through a raised shield (damage), locks it (drops, cannot be raised), the lock ends
  {
    const r = rangedOne(data, 'skimmer', 'c113-discharge', { shield: true });
    if (!r.o.def.hasShieldRaise) log('C113: discharge check - NELZE (the test mech has no raisable shield)');
    else {
      const c = raiseShield(r);
      rangedStrike(r, C113_SHOT_GAP);
      const hp0 = hpOf(r.o);
      stepUntil(r.s, C113_FLY_TICKS, (e) => e.type === EV.MONSTER_FX && e.b === RFX.STATUS && e.c === RSTATUS.LOCK);
      const locked = r.o.lockT > 0;
      stepEv(r.s, 2, c);   // the trigger still held
      check(locked && hpOf(r.o) < hp0 && r.o.shieldRaise === 0,
        'C113: discharge - goes through a raised shield (damage), locks it: it drops and cannot be raised (trigger held)',
        `lost ${(hp0 - hpOf(r.o)).toFixed(1)}, lockT ${r.o.lockT.toFixed(2)}, raise ${r.o.shieldRaise.toFixed(2)}`);
      let n = 0;
      while (r.o.lockT > 0 && n <= r.g.lockSeconds / r.s.dt + 2) { r.s.step(c); n++; }
      stepEv(r.s, C113_RAISE_TICKS, c);
      check(r.o.lockT === 0 && r.o.shieldRaise > 0, 'C113: discharge - the lock ends (lockSeconds), the shield rises again', `${sec(r.s, n)} s`);
    }
  }

  // LOB: a warn circle where the mech stands, then the impact; out of the circle = missed
  for (const escape of [false, true]) {
    const r = rangedOne(data, 'cragback', `c113-lob-${escape ? 'out' : 'in'}`);
    rangedStrike(r, C113_SHOT_GAP);
    r.s.step(null);
    const z = activeZones(r.s, RZONE.LOB)[0];
    const at = !!z && Math.hypot(z.x - r.o.x, z.z - r.o.z) < C113_TOL && Math.abs(z.t - r.g.flightSeconds) < C113_TOL;
    if (escape) placeMech(r.o, r.o.x, r.o.z + C113_SIDE);
    const hp0 = hpOf(r.o);
    const evs = stepEv(r.s, Math.ceil(r.g.flightSeconds / r.s.dt) + 2);
    const hit = hpOf(r.o) < hp0;
    check(at && fxEv(evs, RFX.IMPACT).length === 1 && hit === !escape,
      escape ? 'C113: lob - a mech that left the warn circle is missed' : 'C113: lob - the warn circle at the mech (flightSeconds), the impact hits it',
      `circle ${at ? 'ok' : 'wrong'}, lost ${(hp0 - hpOf(r.o)).toFixed(1)}`);
  }

  // SWARM: count flyers; one bites the mech; a shot brings one down
  {
    const r = rangedOne(data, 'hive', 'c113-swarm');
    const { s, o, g } = r;
    rangedStrike(r, C113_SWARM_GAP);
    s.step(null);
    const fx = s.monsters.fx;
    const n0 = fx.flyerCount;
    stepEv(s, C113_FLYER_WAIT);
    const f = fx.flyers.find((x) => x.active);
    let down = false;
    if (f) {
      const p = s.projectiles.spawn(f.x + C113_SHOT_FROM, f.y, f.z, -C113_SHOT_SPEED, 0, 0, 1, o.team, 0, f.hp + 1, WEAPON_KIND.projectile);
      const evs = p ? stepEv(s, 1) : [];
      down = fxEv(evs, RFX.FLYER_DOWN).some((e) => e.v === 0);
    }
    check(n0 === g.count && down, 'C113: swarm - count flyers; a mech\'s shot passing one brings it down (FLYER_DOWN)', `${n0} flyers`);
    const hp0 = hpOf(o);
    const res = stepUntil(s, Math.ceil(g.flyerLife / s.dt), (e) => e.type === EV.MONSTER_FX && e.b === RFX.FLYER_HIT);
    // [C147 r2] measured at the bite: the reactor shield takes a whole hit since C147 (absorb 1) and recharges it within
    // the following flyerLife (regenDelay 1.8 s) - measured at the end the loss was 0.0 (QA C147)
    const lost = hp0 - hpOf(o);
    stepEv(s, Math.ceil(g.flyerLife / s.dt));
    check(res.found && lost > 0 && fx.flyerCount === 0, 'C113: swarm - a flyer homes on the mech and bites it; every flyer ends (flyerLife)',
      `lost ${lost.toFixed(1)} at the bite`);
  }

  // INK: the glass inked, fades over inkSeconds; a raised shield stops it
  {
    const r = rangedOne(data, 'beakmaw', 'c113-ink');
    rangedStrike(r, C113_SHOT_GAP);
    stepUntil(r.s, C113_FLY_TICKS, (e) => e.type === EV.MONSTER_FX && e.b === RFX.STATUS && e.c === RSTATUS.INK);
    const ink0 = r.o.ink, t0 = r.o.inkT;
    r.s.step(null);
    const fading = r.o.ink < ink0;
    let n = 1;
    while (r.o.inkT > 0 && n <= r.g.inkSeconds / r.s.dt + 2) { r.s.step(null); n++; }
    check(Math.abs(ink0 - r.g.inkStrength) < C113_TOL && Math.abs(t0 - r.g.inkSeconds) < C113_TOL && fading && r.o.ink === 0,
      'C113: ink - a hit inks the glass (inkStrength), it fades out over inkSeconds', `${sec(r.s, n)} s`);
    const rs = rangedOne(data, 'beakmaw', 'c113-ink-shield', { shield: true });
    if (!rs.o.def.hasShieldRaise) log('C113: ink shield check - NELZE (the test mech has no raisable shield)');
    else {
      const c = raiseShield(rs);
      rangedStrike(rs, C113_SHOT_GAP);
      const evs = stepEv(rs.s, C113_FLY_TICKS, c);
      check(evs.some((e) => e.type === EV.MONSTER_BLOCKED && e.a === 0) && rs.o.ink === 0,
        'C113: ink - a raised shield in front stops it (no ink)');
    }
  }

  // BEAM: damage along its line over beamSeconds; a mech beside the line untouched; a raised shield takes it
  for (const variant of ['in', 'out', 'shield']) {
    const r = rangedOne(data, 'sailback', `c113-beam-${variant}`, { shield: variant === 'shield' });
    if (variant === 'shield' && !r.o.def.hasShieldRaise) { log('C113: beam shield check - NELZE (no raisable shield)'); continue; }
    const c = variant === 'shield' ? raiseShield(r) : null;
    rangedStrike(r, C113_SHOT_GAP);
    r.s.step(c);
    const firing = r.m.state === MONSTER_STATE.ATTACK && Math.abs(r.m.timer - r.g.beamSeconds) < r.s.dt * 2;
    if (variant === 'out') placeMech(r.o, r.o.x, r.o.z + C113_SIDE);
    const core0 = r.o.partHp[r.o.def.corePart], hp0 = hpOf(r.o);
    const sh0 = r.o.armShieldHp[0] ?? 0;
    const evs = stepEv(r.s, Math.ceil(r.g.beamSeconds / r.s.dt) + 2, c);
    const beamEv = evs.filter((e) => (e.f & EV_FLAG.BEAM) !== 0).length;
    const off = fxEv(evs, RFX.BEAM_OFF).length === 1 && r.m.state !== MONSTER_STATE.ATTACK;
    if (variant === 'in') check(firing && off && hpOf(r.o) < hp0 && beamEv > 0, 'C113: beam - fires beamSeconds along its facing, the mech on the line takes damage',
      `lost ${(hp0 - hpOf(r.o)).toFixed(1)}, ${beamEv} beam events`);
    else if (variant === 'out') check(firing && off && hpOf(r.o) === hp0, 'C113: beam - a mech stepped out of its line is untouched');
    else check((r.o.armShieldHp[0] ?? 0) < sh0 && r.o.partHp[r.o.def.corePart] === core0,
      'C113: beam - a raised shield in front takes it (drained, the core untouched)', `shield ${sh0.toFixed(0)} -> ${(r.o.armShieldHp[0] ?? 0).toFixed(0)}`);
  }

  // FLASH: looking at the lure blinds, looking away does not, a raised shield lessens it; the blinding ends
  {
    const flash = (look, shield) => {
      const r = rangedOne(data, 'lurer', `c113-flash-${look}-${shield ? 's' : 'o'}`, { shield });
      if (shield && !r.o.def.hasShieldRaise) return null;
      besides(r.s, r.m, r.o, C113_SHOT_GAP);
      const c = shield ? raiseShield(r) : null;
      faceTo(r.o, r.o.x + 1, r.o.z);
      if (look === 'away') { r.o.legYaw += Math.PI; r.o.prevLegYaw = r.o.legYaw; }
      const cmd = c ?? createCommand();
      cmd.aimYaw = r.o.legYaw;   // the torso keeps that way
      rangedStrike(r, C113_SHOT_GAP);
      r.s.step(cmd);
      return r;
    };
    const a = flash('at', false), w = flash('away', false), sh = flash('at', true);
    check(a.o.blind >= C113_BLIND_MIN && Math.abs(a.o.blindT - a.g.blindSeconds * a.o.blind) < a.s.dt * 2 && w.o.blind === 0,
      'C113: flash - a mech looking at the lure is blinded (blindSeconds), one looking away is not',
      `at ${a.o.blind.toFixed(2)} for ${a.o.blindT.toFixed(2)} s, away ${w.o.blind.toFixed(2)}`);
    if (!sh) log('C113: flash shield check - NELZE (no raisable shield)');
    else check(sh.o.blind > 0 && sh.o.blind <= a.o.blind * sh.g.shieldShare + C113_TOL,
      'C113: flash - a raised shield in front lessens it (shieldShare)', `${sh.o.blind.toFixed(2)}`);
    let n = 0;
    while (a.o.blindT > 0 && n <= a.g.blindSeconds / a.s.dt + 2) { a.s.step(null); n++; }
    check(a.o.blind === 0 && a.o.blindT === 0, 'C113: flash - the blinding fades and ends', `${sec(a.s, n)} s`);
  }

  // LAVA: the ball's impact, then a burning pool (burns every burnPeriod while the mech stands in it, not after it left)
  {
    const r = rangedOne(data, 'burrower', 'c113-lava');
    const { s, o, g } = r;
    rangedStrike(r, C113_SHOT_GAP);
    const hp0 = hpOf(o);
    const evs = stepEv(s, Math.ceil(g.flightSeconds / s.dt) + 2);
    const pool = activeZones(s, RZONE.LAVA)[0];
    const burn = fxEv(stepEv(s, C113_BURN_TICKS), RFX.BURN).filter((e) => e.d === 0).length;
    const want = Math.floor((C113_BURN_TICKS * s.dt) / g.burnPeriod);
    placeMech(o, o.x, o.z + pool.r + mechR + C113_SIDE);
    const after2 = fxEv(stepEv(s, C113_BURN_TICKS), RFX.BURN).filter((e) => e.d === 0).length;
    check(fxEv(evs, RFX.IMPACT).length === 1 && !!pool && burn >= want - 1 && after2 === 0 && hpOf(o) < hp0,
      'C113: lava - the ball hits, a burning pool stays: it burns the mech inside every burnPeriod, not after it left',
      `${burn} burns in ${sec(s, C113_BURN_TICKS)} s (want ~${want}), ${after2} after leaving`);
  }

  // GEYSER: a warn circle at the mech, then the column (damage, throw); out of the circle = missed
  for (const escape of [false, true]) {
    const r = rangedOne(data, 'abyssal', `c113-geyser-${escape ? 'out' : 'in'}`);
    rangedStrike(r, C113_SHOT_GAP);
    r.s.step(null);
    const warn = activeZones(r.s, RZONE.GEYSER)[0];
    const x0 = r.o.x, z0 = r.o.z;
    if (escape) placeMech(r.o, r.o.x, r.o.z + C113_SIDE);
    const hp0 = hpOf(r.o);
    stepEv(r.s, Math.ceil(r.g.warnSeconds / r.s.dt) + 1);
    const column = activeZones(r.s, RZONE.COLUMN).length === 1;
    const hit = hpOf(r.o) < hp0;
    const thrown = Math.hypot(r.o.x - x0, r.o.z - z0) > C113_KNOCK_TOL;
    check(!!warn && column && hit === !escape && (escape || thrown),
      escape ? 'C113: geyser - a mech that left the warn circle is missed' : 'C113: geyser - warns at the mech, the column hits and throws it',
      `lost ${(hp0 - hpOf(r.o)).toFixed(1)}`);
  }

  // pool overflow: more zones / flyers than the pool holds - dropped, nothing breaks
  {
    const r = rangedOne(data, 'cragback', 'c113-overflow-zones');
    let err = '';
    try { for (let i = 0; i < C113_OVERFLOW; i++) { rangedStrike(r, C113_SHOT_GAP); r.s.step(null); } } catch (e) { err = String(e); }
    const fx = r.s.monsters.fx;
    const rf = rangedOne(data, 'hive', 'c113-overflow-flyers');
    try { for (let i = 0; i < C113_OVERFLOW; i++) { rangedStrike(rf, C113_SWARM_GAP); rf.s.step(null); } } catch (e) { err = err || String(e); }
    const ff = rf.s.monsters.fx;
    check(!err && fx.zoneCount === fx.zones.length && fx.dropped > 0 && ff.flyerCount === ff.flyers.length && ff.dropped > 0,
      'C113: pool overflow - zones / flyers past the pool are dropped, nothing breaks',
      err || `zones ${fx.zoneCount}/${fx.zones.length} (+${fx.dropped}), flyers ${ff.flyerCount}/${ff.flyers.length} (+${ff.dropped})`);
  }

  // bots before / after: hit share of lob (out of the circle), beam (off the line), geyser (out of the circle)
  for (const [type, gap] of [['cragback', C113_SHOT_GAP], ['sailback', C113_SHOT_GAP], ['abyssal', C113_SHOT_GAP]]) {
    const b = rangedTrialShare(data, before, type, 'before', gap);
    const a = rangedTrialShare(data, after, type, 'after', gap);
    log(`C113: bots ${type} (${C113_KINDS[type] === RSIG.BEAM ? 'beam' : C113_KINDS[type] === RSIG.LOB ? 'lob' : 'geyser'}) - hit before ${Math.round(b.share * 100)} %, after ${Math.round(a.share * 100)} % (escape after ${Math.round((1 - a.share) * 100)} %)`);
    check(a.share <= b.share, `C113: bots ${type} - HunterBrain is hit no more often than DefenseBrain`,
      `${a.hits}/${a.total} vs ${b.hits}/${b.total}`);
  }

  // 4 bots on the isle, every signature on: determinism; what happened (log)
  const runOn = () => {
    const s = hunterSim(dataIsle, 'c113-det', { allies: 3, brains: true, auto: true, patch: null, waveScale: true });
    forceHuntSignatures(s, true);
    const hashes = [];
    const seen = new Set();
    let statusTicks = 0, flyersDown = 0;
    for (let t = 1; t <= C113_DET_TICKS; t++) {
      s.step(null);
      for (let k = 0; k < s.events.count; k++) {
        const e = s.events.list[k];
        if (e.type !== EV.MONSTER_FX) continue;
        if (e.b === RFX.CAST) seen.add(e.c);
        if (e.b === RFX.FLYER_DOWN) flyersDown++;
      }
      for (const p of s.mechs) if (p.slowT > 0 || p.lockT > 0 || p.blindT > 0 || p.inkT > 0 || p.swayT > 0) statusTicks++;
      if (t % HUNT_HASH_EVERY === 0) hashes.push(s.stateHash());
    }
    return { hashes, seen, statusTicks, flyersDown, wave: s.defense.wave };
  };
  const dA = runOn(), dB = runOn();
  const dd = dA.hashes.findIndex((x, i) => x !== dB.hashes[i]);
  check(dd === -1 && dA.hashes.length === dB.hashes.length,
    'C113: determinism - 4 bots on the isle with every signature on, same seed -> same hashes',
    `${dA.hashes.length} hashes, wave ${dA.wave}, kinds cast ${[...dA.seen].join(' ') || 'none'}, status ticks ${dA.statusTicks}, flyers shot ${dA.flyersDown}`);
}
