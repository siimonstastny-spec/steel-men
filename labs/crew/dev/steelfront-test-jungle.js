// STEEL MEN: Crew - headless checks of the Steelfront jungle (block C125, src/sim/steelfrontJungle.js + the camp mode of
// src/sim/monsters.js), run by dev/steelfront-test.js (all checks, or only these with ?only=jungle). The helpers (makeSim,
// ready, buy, ...) come from steelfront-test.js through `A`. Map = the mode's map (steelfront1: 12 camps, 2 boss dens).
//
//   places          one per map entry, the pool = every member, all on their spots, composition / boss size by the data
//   leash           a monster lured past leashRadius walks back along its crumbs, ignores mechs, full HP at its spot
//   respawn         a cleared camp / killed boss comes back after its data respawn (events, timers), money of the kills
//   tanks / towers  no tank comes within aggroRange of a camp, no tower / tank hits a monster
//   boss strength   a real boss vs real mechs (bought kits; their sustained DPS x HIT_SHARE applied as damage every tick):
//                   4 mechs with one T1 arm lose to boss 1, 3 full-T2 mechs win; 4 full-T2 lose to boss 2, 3 full-T3 win
//   determinism     two bot runs with the jungle (and a scripted camp fight) give the same hashes; reset
//   network         the Defense section carries the jungle's monsters, the Steelfront section its places; size printed

import { EV } from '../src/sim/events.js';
import { MONEY_REASON } from '../src/sim/steelfront.js';
import { JUNGLE_KIND, placeMonster, bossLeft, mirrorJungle } from '../src/sim/steelfrontJungle.js';
import { damageMonster } from '../src/sim/monsters.js';
import { KILLER_MONSTER } from '../src/sim/damage.js';   // [C125 review] a death by a monster pays nobody
import { encodeSnapshot, decodeSnapshot, createSnapshot, createPacketWriter, EventHistory, CONTROL } from '../src/net/protocol.js';
import { PacketReader } from '../src/net/packet.js';
import { NET_QUANT } from '../src/config/net.js';
import { STEELFRONT_JUNGLE } from '../src/config/steelfront.js';
import { shopItems, loadoutItem, fitLeft } from '../src/sim/steelfrontShop.js';
import { growthAt, prepareGrowthRules } from '../src/sim/steelfrontGrowth.js';   // [C146] the boss at its encounter minute

const PROTOCOL_C125 = 38;          // protocol with the jungle (Defense section in Steelfront, places in the Steelfront section)
const IDLE_SECONDS = 10;           // nobody near: every monster stays on its spot this long
const BAIT_REACH_MARGIN = 4;       // m past the monster's strike reach the bait is kept (start and chase; < aggroRange)
const CHASE_TRIES = 72;            // directions round the monster (5 degrees apart) tried for the bait, up to 90 off outward
const CHASE_SAMPLE = 2;            // m between the points tested from the monster to the bait
const CHASE_PAD = 1;               // m more the bait's way keeps from an obstacle (past the larger of monster / mech radius)
const CHASE_PLACE_CLEAR = 25;      // m the bait's way keeps from every other jungle place (its monsters body-block)
const CHASE_OUTWARD_MIN = 1;       // m from its spot under which "outward" = towards the map centre
const EPS_ANGLE = 1e-9;
const BAIT_PARK = 120;            // m from the camp the bait goes once the monster gave up
const LEASH_MAX_SECONDS = 60;
const HOME_SLACK = 1;              // m past homeArrive that still counts as "on its spot"
const HURT_SHARE = 0.5;            // the lured monster's HP share before the chase (it must come home full)
const RESPAWN_SLACK_TICKS = 2;
const MONEY_NEAR = 10;             // m from the killer a team mate stands for the nearby money (< money.nearbyRadius)
const FAR_SHOT = 80;              // m from a boss den a mech shoots it (beyond leashRadius: no target, the review case)
const CALM_HIT_SECONDS = 3;        // s of hits from afar
const CALM_HIT_PER_TICK = 5;       // HP a tick
const CALM_INSIDE_MARGIN = 2;      // m inside leashRadius of the den the second hitter stands
const CALM_HEAL_MAX_SECONDS = 15;  // s the boss may take to walk back and be healed after calmSeconds
const DEATH_MAX_SECONDS = 30;      // s a mech with 1 HP a part stands in a hard camp at most
const TANK_RUN_SECONDS = 240;      // waves on: tanks of the first waves on every lane
const HIT_SHARE = 0.6;             // share of a mech's sustained DPS that lands (misses, aiming, its own moves)
const FIGHT_MAX_SECONDS = 240;
const FIGHT_DISTANCE = 18;         // m in front of the den's opening the fighters stand
const FIGHT_SPACING = 5;           // m between the fighters, across the opening
const TUNE_HP = 1e9;               // ?tune=1: a boss that cannot die (the teams' damage curves)
const TUNE_WIN_MIN = 30;           // s: the strong team kills the boss no sooner (coordinator 2026-12-16: 30-120 s)
const TUNE_WIN_MAX = 120;          // s: ... and no later
const TUNE_ROUND = 250;            // HP the picked value is rounded to
// candidates per boss tier, minute-0 values ([C146] boss 1 higher: QA round 2 found no window up to 10, the boss deals ~2 a
// damageMul unit to T1 kits; the data = the pick x growth at the encounter minute, printed by the tune run)
// [C146 round 2] boss 1: QA found a cliff between 6 (nobody dies) and 10 (everybody dies in ~25 s) -> half steps there;
// boss 2: the window was widest at 5
// [C146 round 3] QA round 2: boss 1 window at 7-7.5, cliff 7.5-8; every candidate now runs both team variants
const TUNE_DAMAGE_MUL = { 1: [6.5, 7, 7.5, 8], 2: [4, 5, 6, 7] };
const SECONDS_PER_MINUTE = 60;
const HP_EPS = 1e-6;              // HP rise that counts as a reset of the boss (it never regenerates otherwise)
const FIT_MAX_SECONDS = 30;       // a bought part is on within this (assembly.swapSeconds is far less)
const DET_TICKS = 3600;            // 1 min with bots
const DET_HASH_EVERY = 30;
const DET_FIGHT_DISTANCE = 10;     // m from a hard camp bot 0 is put for the scripted camp fight
const NET_BUDGET_BYTES = 1000;     // the jungle's extra bytes per snapshot (14 places, 42 monsters) at most
const POS_SLACK = 0.2;            // m: a decoded monster position (monsterPosScale) vs the host's

const DEG = Math.PI / 180;
// plan entry [slot, section, tier, anyClass]: anyClass = [C146 round 3] the arm of the tier with the highest sustained DPS of
// ANY class (after the melee boost of the bridge a melee arm), else the best ranged one
const T1_ARM = [[2, 'arm', 1]];
const FULL = (tier) => [[0, 'legs', tier], [1, 'torso', tier], [2, 'arm', tier], [3, 'arm', tier]];
const T1_ARM_ANY = [[2, 'arm', 1, true]];
const FULL_ANY = (tier) => [[0, 'legs', tier], [1, 'torso', tier], [2, 'arm', tier, true], [3, 'arm', tier, true]];

/** A Steelfront sim on the mode's map with the jungle, no tank waves, no start delay */
const jsim = (A, opts = {}) => A.makeSim({ arena: A.data.modeArena, jungle: true, sfOver: A.noWaves, over: { startDelay: 0 }, ...opts });
const dist = (ax, az, bx, bz) => Math.hypot(ax - bx, az - bz);
const placesOf = (sim, kind) => sim.jungle.camps.filter((e) => e.kind === kind);

/** Kills every living monster of place k (killer = mech index) between two ticks; returns how many */
function killPlace(sim, k, killer) {
  const e = sim.jungle.camps[k];
  let n = 0;
  for (let j = 0; j < e.count; j++) {
    const m = placeMonster(sim, k, j);
    if (!m) continue;
    damageMonster(sim, m.slot, m.hp + 1e9, killer, m.x, m.height * 0.5, m.z);
    n++;
  }
  return n;
}

// ---------------------------------------------------------------------------------------------------------------- places

function placeChecks(A) {
  const { check } = A;
  const sim = jsim(A);
  const J = sim.jungle;
  const raw = A.data.modeArena.steelfront?.jungle ?? [];
  check(!!J && J.camps.length === raw.length && sim.defense === null && !!sim.world.defense && !!sim.monsters,
    'jungle: one place per map entry; monster world + pool, no Defense waves (sim.defense null)', `${J?.camps.length} of ${raw.length}`);
  if (!J) return;
  const members = J.camps.reduce((s, e) => s + e.count, 0);
  check(sim.monsters.capacity === members && J.tally.alive === members && sim.monsters.active === members,
    'jungle: pool = every member of every place; all standing at round start',
    `pool ${sim.monsters.capacity}, alive ${J.tally.alive}, members ${members}`);
  const D = A.data.sf.jungle;
  const bad = [];
  for (const e of placesOf(sim, JUNGLE_KIND.CAMP)) {
    const c = D.camps[e.difficulty];
    const want = c.monsters.flatMap((g) => new Array(g.count).fill(sim.world.defense.typeIndex[g.type]));
    for (let j = 0; j < e.count; j++) {
      const m = placeMonster(sim, e.index, j);
      if (!m || m.type !== want[j] || dist(m.x, m.z, e.members[j].x, e.members[j].z) > A.EPS || m.camp !== e.index
        || dist(m.x, m.z, e.x, e.z) > e.leash) bad.push(`${e.id}[${j}]`);
    }
    if (e.count !== want.length) bad.push(`${e.id} count ${e.count}/${want.length}`);
  }
  check(bad.length === 0, 'camps: the data group of their difficulty, each monster on its spot of the ring', bad.slice(0, 5).join(', '));
  const info = [];
  const badBoss = [];
  for (const e of placesOf(sim, JUNGLE_KIND.BOSS)) {
    const b = D.bosses[String(e.tier)];
    const m = placeMonster(sim, e.index, 0);
    const r = raw[e.index].r ?? Infinity;
    if (!m || m.type !== sim.world.defense.typeIndex[b.type] || Math.abs(m.height - b.height) > 1e-6 || Math.abs(m.maxHp - b.hp) > 1e-6
      || 2 * m.radius > r || dist(m.x, m.z, e.x, e.z) > A.EPS) badBoss.push(e.id);
    if (m) info.push(`${e.id} ${b.type} h ${m.height.toFixed(1)} r ${m.radius.toFixed(1)} (den r ${r}) HP ${m.maxHp.toFixed(0)}`);
  }
  check(badBoss.length === 0 && info.length === 2, 'bosses: their data type, height (scaled), HP; the body fits the den (2 x radius <= den r)',
    info.join('; '));
  A.run(sim, A.ticks(sim, IDLE_SECONDS));
  let moved = 0;
  for (const e of J.camps) for (let j = 0; j < e.count; j++) {
    const m = placeMonster(sim, e.index, j);
    if (!m || dist(m.x, m.z, e.members[j].x, e.members[j].z) > STEELFRONT_JUNGLE.homeArrive + HOME_SLACK) moved++;
  }
  check(moved === 0, `nobody near: every monster stays on its spot (${IDLE_SECONDS} s, mechs in their bunkers)`, `${moved} moved`);
}

// ---------------------------------------------------------------------------------------------------------------- leash

/** Ground point (x, z) is free for a body: `p` m from every static obstacle, inside the arena, away from other places */
function freeAt(sim, e, x, z, p) {
  const arena = sim.world.arena;
  if (Math.abs(x) > arena.half - p || Math.abs(z) > arena.half - p) return false;
  const obs = arena.obstacles;
  for (let i = 0; i < obs.length; i++) {
    const b = obs[i];
    if (x >= b.minX - p && x <= b.maxX + p && z >= b.minZ - p && z <= b.maxZ + p) return false;
  }
  for (const o of sim.jungle.camps) if (o !== e && dist(x, z, o.x, o.z) < CHASE_PLACE_CLEAR) return false;
  return true;
}

/**
 * [C125 review, QA round 3] Where the bait stands this tick, steered round the terrain (rounds 2-3 used one fixed line:
 * the hard camp's line to the centre ran into a rock, then no fixed line at all was clear): `ahead` m from monster m in
 * the most outward direction (away from its spot; at its spot: towards the map centre) whose segment from the monster
 * keeps `p` m from obstacles, stays in the arena and away from other jungle places - tried at CHASE_TRIES angles up to
 * 90 degrees off outward, nearest first. Writes out[0..1]; false = no free direction (then the bait stays).
 */
function baitSpot(sim, e, m, ahead, p, out) {
  let ox = m.x - m.homeX, oz = m.z - m.homeZ;
  let ol = Math.hypot(ox, oz);
  if (ol < CHASE_OUTWARD_MIN) { ox = -e.x; oz = -e.z; ol = Math.hypot(ox, oz) || 1; }
  const a0 = Math.atan2(oz / ol, ox / ol);
  const step = (2 * Math.PI) / CHASE_TRIES;
  for (let k = 0; k < CHASE_TRIES; k++) {
    const off = (k % 2 ? 1 : -1) * Math.ceil(k / 2) * step;
    if (Math.abs(off) > Math.PI / 2 + EPS_ANGLE) continue;
    const dx = Math.cos(a0 + off), dz = Math.sin(a0 + off);
    let clear = true;
    for (let s = Math.min(ahead, m.radius + p); clear && s <= ahead; s += CHASE_SAMPLE) clear = freeAt(sim, e, m.x + dx * s, m.z + dz * s, p);
    if (clear && freeAt(sim, e, m.x + dx * ahead, m.z + dz * ahead, p)) {
      out[0] = m.x + dx * ahead; out[1] = m.z + dz * ahead;
      return true;
    }
  }
  return false;
}

function leashChecks(A) {
  const { check } = A;
  for (const diff of ['easy', 'hard']) {
    const sim = jsim(A);
    A.ready(sim);
    const k = sim.jungle.camps.findIndex((c) => c.kind === JUNGLE_KIND.CAMP && c.difficulty === diff);
    const e = sim.jungle.camps[k];
    // a melee member (a ranged one shoots from where it stands: its reach 44+ m is past the camp's aggroRange 28-32 m)
    let m = null;
    for (let j = 0; j < e.count && !m; j++) {
      const c = placeMonster(sim, k, j);
      if (c && !sim.world.defense.types[c.type].attack.ranged) m = c;
    }
    if (!m) { check(false, `leash (${diff}): a melee monster in the camp`); continue; }
    const id = m.id;
    const B = sim.mechs[0];
    // [C125 QA] the bait stands past the monster's strike reach (`ahead` = radius + mech radius + attack range + margin:
    // runner 17 m, brute 19.8 m) - closer, it strikes from where it stands and never walks (QA round 1: "crumbs 0");
    // steered round the terrain every tick (baitSpot - QA rounds 2-3: a rock on the hard camp's straight line)
    const t0 = sim.world.defense.types[m.type];
    const ahead = m.radius + sim.rules.mech.radius + t0.attack.range * m.scale + BAIT_REACH_MARGIN;
    const pad = Math.max(m.radius, sim.rules.mech.radius) + CHASE_PAD;
    const spot = [0, 0];
    if (!baitSpot(sim, e, m, ahead, pad, spot)) { check(false, `leash (${diff}): a free spot for the bait next to the camp`); continue; }
    A.place(B, spot[0], spot[1]);
    let homing = false, far = 0, maxCrumbs = 0, back = -1, chased = false, maxOut = 0, hurt = false, blocked = 0;
    const max = A.ticks(sim, LEASH_MAX_SECONDS);
    for (let t = 0; t < max; t++) {
      B.protect = LEASH_MAX_SECONDS;   // the bait takes no damage (the camp's other monsters strike it too)
      sim.step();
      if (m.id !== id || !m.alive) break;
      maxOut = Math.max(maxOut, dist(m.x, m.z, m.homeX, m.homeZ));
      if (!homing) {
        if (m.target === 0) chased = true;
        // hurt once it chases: at its spot without a target it heals (the reset after a fight), so not before
        if (chased && !hurt) { m.hp = m.maxHp * HURT_SHARE; hurt = true; }
        maxCrumbs = Math.max(maxCrumbs, m.crumbN);
        if (m.homing) {
          homing = true;
          far = dist(m.x, m.z, m.homeX, m.homeZ);
          // parked far out, on the side the monster went (beyond every aggroRange / leashRadius of the camp)
          const ol = far || 1;
          A.place(B, e.x + ((m.x - m.homeX) / ol) * BAIT_PARK, e.z + ((m.z - m.homeZ) / ol) * BAIT_PARK);
        } else if (chased) {
          if (baitSpot(sim, e, m, ahead, pad, spot)) A.place(B, spot[0], spot[1]);
          else blocked++;   // nowhere outward: the bait stays this tick
        }
      } else if (!m.homing && dist(m.x, m.z, m.homeX, m.homeZ) <= STEELFRONT_JUNGLE.homeArrive + HOME_SLACK) { back = t; break; }
      else if (m.target >= 0) { back = -2; break; }   // a homing monster must not take a mech
    }
    check(chased && homing && far >= e.leash && maxCrumbs > 0, `leash (${diff}): the monster chases its bait and gives up past leashRadius`,
      `chased ${chased}, gave up at ${far.toFixed(1)} m (leash ${e.leash}), crumbs ${maxCrumbs}, farthest ${maxOut.toFixed(1)} m, `
      + `bait ${ahead.toFixed(1)} m ahead, state ${m.state}, ${blocked} ticks with no free bait spot`);
    check(back >= 0 && m.alive && m.id === id && m.hp === m.maxHp && m.target < 0,
      `leash (${diff}): back along its crumbs to its spot, ignoring mechs, full HP there`,
      `back after ${back >= 0 ? (back / sim.hz).toFixed(1) : back} s, HP ${m.hp.toFixed(0)} / ${m.maxHp.toFixed(0)}`);
  }
}

// ---------------------------------------------------------------------------------------------------------------- respawn, money

function respawnChecks(A) {
  const { check } = A;
  const sim = jsim(A);
  A.ready(sim);
  const J = sim.jungle;
  const M = A.data.sf.money;
  const mine = A.teamMechs(sim, 0), theirs = A.teamMechs(sim, 1);
  const [killer, mate, far] = mine;
  const k = J.camps.findIndex((c) => c.kind === JUNGLE_KIND.CAMP && c.difficulty === 'hard');
  const e = J.camps[k];
  const homeK = [sim.mechs[killer].x, sim.mechs[killer].z], homeM = [sim.mechs[mate].x, sim.mechs[mate].z];
  A.place(sim.mechs[killer], e.x + 25, e.z);
  A.place(sim.mechs[mate], e.x + 25, e.z + MONEY_NEAR);   // far stays in its bunker
  const m0 = Array.from(sim.steelfront.money);
  const n = killPlace(sim, k, killer);
  sim.step();
  const cleared = A.eventsOf(sim, EV.SF_CAMP_CLEARED).filter((v) => v.a === k);
  const kill = A.eventsOf(sim, EV.MONEY).filter((v) => v.a === killer && v.b === MONEY_REASON.KILL).length;
  const d = (i) => sim.steelfront.money[i] - m0[i];
  check(cleared.length === 1 && cleared[0].c === e.respawn && cleared[0].d === killer && cleared[0].b === sim.mechs[killer].team
    && J.up[k] === 0 && J.alive[k] === 0, 'camp cleared: SF_CAMP_CLEARED (team, killer, respawn s); the place is down',
  `${cleared.length} events, c ${cleared[0]?.c}`);
  check(d(killer) === n * e.kill && d(mate) === n * e.near && d(far) === 0 && theirs.every((i) => d(i) === 0) && kill === n,
    'camp money: the killer its difficulty\'s monsterKill per monster, a mate nearby monsterNearby, far / enemy nothing',
    `killer +${d(killer)} (${n} x ${e.kill}), mate +${d(mate)}, far +${d(far)}`);
  // the bosses: both killed now (team money to every mech of the killer's team, the last hit bonus)
  const bosses = placesOf(sim, JUNGLE_KIND.BOSS);
  const m1 = Array.from(sim.steelfront.money);
  for (const b of bosses) killPlace(sim, b.index, killer);
  sim.step();
  A.place(sim.mechs[killer], homeK[0], homeK[1]);   // out of the camp's reach while it comes back
  A.place(sim.mechs[mate], homeM[0], homeM[1]);
  const dead = A.eventsOf(sim, EV.SF_BOSS_KILLED);
  const d1 = (i) => sim.steelfront.money[i] - m1[i];
  const sumTeam = bosses.reduce((s, b) => s + b.bossTeam, 0), sumLast = bosses.reduce((s, b) => s + b.bossLastHit, 0);
  check(dead.length === 2 && bosses.every((b) => dead.some((v) => v.a === b.index && v.c === b.respawn && v.d === killer)),
    'boss killed: SF_BOSS_KILLED per den (killer, respawn s)', dead.map((v) => `${v.a}: ${v.c} s`).join(', '));
  check(mine.every((i) => d1(i) === sumTeam + (i === killer ? sumLast : 0)) && theirs.every((i) => d1(i) === 0),
    'boss money: bossTeam to EVERY mech of the killing team, + bossLastHit to the killer, the other team nothing',
    `killer +${d1(killer)}, far mate +${d1(far)} (team ${sumTeam}, last hit ${sumLast})`);
  // the countdowns: camp after its respawn, each boss after its own (the data), with their events
  const t0 = sim.tick;
  const campCleared = t0 - 1;
  const back = new Map();
  const left0 = bossLeft(sim, bosses[0].index);
  const max = A.ticks(sim, Math.max(e.respawn, ...bosses.map((b) => b.respawn)) + 5);
  let leftOk = true;
  for (let t = 0; t < max && back.size < 3; t++) {
    sim.step();
    for (const v of A.eventsOf(sim, EV.SF_CAMP_SPAWN)) if (v.a === k && !back.has(k)) back.set(k, sim.tick);
    for (const v of A.eventsOf(sim, EV.SF_BOSS_SPAWN)) if (!back.has(v.a)) back.set(v.a, sim.tick);
    if (!back.has(bosses[0].index) && bossLeft(sim, bosses[0].index) > left0) leftOk = false;
  }
  const s = (key, from) => (back.has(key) ? (back.get(key) - from) / sim.hz : Infinity);
  const campS = s(k, campCleared);
  check(Math.abs(campS - e.respawn) <= RESPAWN_SLACK_TICKS / sim.hz && J.up[k] === 1 && J.alive[k] === e.count
    && placeMonster(sim, k, 0)?.hp === placeMonster(sim, k, 0)?.maxHp,
  `camp back after its respawn (${e.respawn} s): SF_CAMP_SPAWN, every monster, full HP`, `${campS.toFixed(2)} s`);
  for (const b of bosses) {
    const bs = s(b.index, t0);
    const m = placeMonster(sim, b.index, 0);
    check(Math.abs(bs - b.respawn) <= RESPAWN_SLACK_TICKS / sim.hz && !!m && Math.abs(m.height - A.data.sf.jungle.bosses[String(b.tier)].height) < 1e-6,
      `boss ${b.tier} back after its respawn (${b.respawn} s): SF_BOSS_SPAWN, scaled again`, `${bs.toFixed(2)} s`);
  }
  check(leftOk && left0 > 0, 'bossLeft counts down while the boss is dead (HUD C127 / bots C130)', `start ${left0.toFixed(1)} s`);
}

// ---------------------------------------------------------------------------------------------------------------- tanks, towers

function tankChecks(A) {
  const { check } = A;
  const sim = A.makeSim({ arena: A.data.modeArena, jungle: true, over: { startDelay: 0 } });   // waves on
  const camps = placesOf(sim, JUNGLE_KIND.CAMP).concat(placesOf(sim, JUNGLE_KIND.BOSS));
  const list = sim.vehicles?.list ?? [];
  let closest = Infinity, where = '', hitByOther = 0, attackOther = 0, tankSeen = 0;
  const max = A.ticks(sim, TANK_RUN_SECONDS);
  for (let t = 0; t < max; t++) {
    sim.step();
    for (const v of list) {
      if (!v.alive) continue;
      tankSeen++;
      for (const e of camps) {
        const d = dist(v.x, v.z, e.x, e.z) - e.aggro;
        if (d < closest) { closest = d; where = `${e.id} (${v.x.toFixed(0)}, ${v.z.toFixed(0)})`; }
      }
    }
    for (const v of A.eventsOf(sim, EV.HIT_MONSTER)) if (!(v.d >= 0 && v.d < sim.mechs.length)) hitByOther++;
    for (const v of A.eventsOf(sim, EV.MONSTER_ATTACK)) if (!(v.b >= 0 && v.b < sim.mechs.length)) attackOther++;
  }
  check(tankSeen > 0 && closest > 0, `tanks keep their lanes: none within a camp's / den's aggroRange (${TANK_RUN_SECONDS} s of waves)`,
    `nearest ${closest.toFixed(1)} m outside, at ${where}`);
  check(hitByOther === 0 && attackOther === 0, 'no tower / tank hits a monster, no monster attacks anything but mechs',
    `hits by others ${hitByOther}, attacks on others ${attackOther}`);
}

// ---------------------------------------------------------------------------------------------------------------- boss strength

/** Sustained DPS of a world weapon: burst (dps or damage / fireInterval) over a magazine + its reload */
function sustainedDps(w) {
  if (!w) return 0;
  const burst = w.dps > 0 ? w.dps : (w.fireInterval > 0 ? w.damage / w.fireInterval : 0);
  if (!(w.magazine > 0) || !(w.reloadTime > 0) || !(w.fireInterval > 0) || w.dps > 0) return burst;
  return (w.magazine * w.damage) / (w.magazine * w.fireInterval + w.reloadTime);
}
/**
 * [C125 QA round 2] Team t's ranged arm of tier q with the highest sustained DPS (the world's weapon), -1 = none.
 * [C146 round 3] anyClass: of any class (melee too; an arm without a weapon - a shield - never)
 */
function bestArm(sim, t, q, anyClass = false) {
  const items = shopItems(sim, t);
  let best = -1, bestDps = 0;
  for (let k = 0; k < items.length; k++) {
    const it = items[k];
    if (it.section !== 'arm' || it.tier !== q || (!anyClass && !it.ranged)) continue;
    const wid = sim.shop.catalog.parts?.[it.id]?.weapon?.id;
    if (anyClass && !wid) continue;
    const d = sustainedDps(wid ? sim.world.weapons[wid] : null);
    if (best < 0 || d > bestDps) { best = k; bestDps = d; }
  }
  return best;
}
const mechDps = (m) => m.arms.reduce((s, a) => s + (a.alive && m.partHp[a.mount.part] > 0 ? sustainedDps(a.weapon) : 0), 0);
const mechHp = (m) => m.partHp.reduce((s, v) => s + Math.max(0, v), 0);

/** Buys the plan's parts for mech i in its team's zone (tier falls back to the highest offered below it) */
function equip(A, sim, i, plan, bought = null) {
  const m = sim.mechs[i], t = m.team;
  const x = m.x, z = m.z;
  A.intoZone(sim, i, A.zoneOfTeam(sim, t));
  const items = shopItems(sim, t);
  for (const [slot, section, tier, anyClass] of plan) {
    // [C125 QA] arms: the ranged arm of the tier with the highest sustained DPS (QA round 1 took the dearest arm, which can
    // be a shield / melee arm; round 2 the dearest ranged one - GunIonPulse T3, 69 DPS a mech < CannonTank T2 127); any
    // arm only if no ranged one. Legs / torso: the dearest.
    let item = -1;
    for (let q = tier; q >= 1 && item < 0; q--) {
      if (section === 'arm') item = bestArm(sim, t, q, !!anyClass);
      if (item < 0) item = A.itemOf(sim, t, section, { tier: q, dearest: true });
    }
    if (item < 0) return `no ${section} T${tier}`;
    sim.steelfront.money[i] = 1e7;
    const r = A.buy(sim, i, slot, item);
    if (r.denied.length > 0) return `${section} refused (${r.denied[0].b})`;
    // [C125 QA] until the part is really on (a fixed wait could leave a mounting mech: it stands, its new arm not fired)
    A.runUntil(sim, (s) => fitLeft(s, i) <= 0, A.ticks(sim, FIT_MAX_SECONDS));
    if (loadoutItem(sim, i, slot) !== item) return `${section} not mounted`;
    if (bought) bought.push(`${items[item].id} T${items[item].tier}`);
  }
  A.place(m, x, z);
  sim.step();
  return '';
}

/**
 * A real fight at boss den `tier`: n mechs with the plan's parts stand FIGHT_DISTANCE in front of its opening (they do
 * not move: the real boss bites / leaps them); every tick each living fighter deals its sustained DPS x HIT_SHARE to the
 * boss (a dead one is out for good). Returns { won, seconds, dealt, hp, dps, mechHp, dead, error }.
 */
function bossFight(A, tier, n, plan, boss = null) {
  // boss = [C125 QA round 2] { hp, damageMul } over the data's jungle.bosses.<tier> (the tuning runs), null = the data
  const sfOver = boss ? (s) => { A.noWaves(s); Object.assign(s.jungle.bosses[String(tier)], boss); } : A.noWaves;
  const sim = jsim(A, { kit: true, sfOver });
  A.ready(sim);
  const J = sim.jungle;
  const k = J.camps.findIndex((c) => c.kind === JUNGLE_KIND.BOSS && c.tier === tier);
  if (k < 0) return { error: `no den of tier ${tier}` };
  if (sim.mechs.length < n) return { error: `${sim.mechs.length} mechs` };
  const fighters = [];
  for (let i = 0; i < n; i++) fighters.push(i);
  const kit = [];
  for (const i of fighters) {
    const err = equip(A, sim, i, plan, i === 0 ? kit : null);
    if (err) return { error: `mech ${i}: ${err}` };
  }
  const e = J.camps[k];
  const raw = A.data.modeArena.steelfront.jungle[k];
  const a = (raw.openingDeg ?? 0) * DEG;
  const ox = Math.cos(a), oz = Math.sin(a), px = -oz, pz = ox;
  const spots = fighters.map((i, q) => {
    const off = (q - (n - 1) / 2) * FIGHT_SPACING;
    return [e.x + ox * FIGHT_DISTANCE + px * off, e.z + oz * FIGHT_DISTANCE + pz * off];
  });
  fighters.forEach((i, q) => A.place(sim.mechs[i], spots[q][0], spots[q][1]));
  const first = placeMonster(sim, k, 0);
  if (!first) return { error: 'no boss' };
  const id = first.id, hp = first.maxHp;
  const curve = [0];   // dealt at the end of every whole second (the tuning reads it)
  const perSecond = sim.hz;
  const dps = fighters.reduce((s, i) => s + mechDps(sim.mechs[i]), 0);
  const hpSum = fighters.reduce((s, i) => s + mechHp(sim.mechs[i]), 0);
  const out = new Set();
  // [C125 QA] dealt = every HP the fighters' hits took (a camp boss back on its spot without a target is reset to full
  // HP, so its HP at the end alone read "dealt 0" in QA round 1); resets = how often its HP went up; the fighters stay on
  // their spots (re-placed every tick: a leap / knock-back does not carry them off - they "do not move", see above)
  let dealt = 0, resets = 0, last = first.hp, targeted = 0;
  let t = 0;
  const max = A.ticks(sim, FIGHT_MAX_SECONDS);
  for (; t < max; t++) {
    const b = placeMonster(sim, k, 0);
    if (!b || b.id !== id) break;
    if (b.hp > last + HP_EPS) resets++;
    if (b.target >= 0) targeted++;
    let fighting = 0;
    fighters.forEach((i, q) => {
      const m = sim.mechs[i];
      if (!m.alive) out.add(i);
      if (out.has(i)) return;
      fighting++;
      A.place(m, spots[q][0], spots[q][1]);
      const before = b.hp;
      damageMonster(sim, b.slot, mechDps(m) * HIT_SHARE * sim.dt, i, b.x, b.height * 0.5, b.z);
      dealt += before - Math.max(0, b.hp);
    });
    if (fighting === 0) break;
    sim.step();
    last = b.hp;
    if ((t + 1) % perSecond === 0) curve.push(dealt);
  }
  const b = placeMonster(sim, k, 0);
  const won = !b || b.id !== id;
  return { won, seconds: t / sim.hz, dealt, hp, dps: dps * HIT_SHARE, mechHp: hpSum, dead: out.size,
    homing: !won && b.homing, resets, targetShare: t > 0 ? targeted / t : 0, kit: kit.join(', '), curve,
    wiped: out.size === n };
}

/**
 * [C146] Boss `tier` at its encounter minute (data jungle.bosses.<tier>.encounterMinute, missing = 0): the C145 growth g of the
 * mechs then = a minute-0 fight against hp / g and damageMul / g (every mech hit and HP pool x g, the boss does not grow).
 * Returns { minute, g, hp, damageMul } (the minute-0 boss).
 */
function encounterOf(A, tier) {
  const B = A.data.sf.jungle.bosses[String(tier)];
  const minute = Number.isFinite(B.encounterMinute) ? B.encounterMinute : 0;
  const g = growthAt(prepareGrowthRules(A.data.sf.growth), minute * SECONDS_PER_MINUTE);
  return { minute, g, hp: B.hp / g, damageMul: B.damageMul / g };
}

/**
 * [C125 QA round 2] ?only=jungle&tune=1: the boss HP window per damageMul. Every candidate: the weak and the strong team
 * of strengthChecks against a boss that cannot die (hp TUNE_HP): weak = everything it deals until it is wiped (or in
 * FIGHT_MAX_SECONDS), strong = what it has dealt by TUNE_WIN_MIN / TUNE_WIN_MAX s. A boss with HP in (weak, strong at
 * TUNE_WIN_MAX] beats the weak team and falls to the strong one in TUNE_WIN_MIN..TUNE_WIN_MAX s (above strong at
 * TUNE_WIN_MIN). Prints the window and a pick (its middle, rounded to TUNE_ROUND) - copy it into data jungle.bosses.
 */
function tuneBosses(A, runs) {
  const { log } = A;
  const at = (r, sec) => r.curve[Math.min(sec, r.curve.length - 1)];
  for (const tier of [1, 2]) {
    const enc = encounterOf(A, tier);
    log(`  tune boss ${tier}: minute-0 values; data jungle.bosses.${tier} = pick x ${enc.g.toFixed(2)} (growth at the encounter minute ${enc.minute})`);
    for (const mul of TUNE_DAMAGE_MUL[tier]) {
      // [C146 round 3] the window of every team variant (best ranged arms / best arms of any class); the pick from the joint
      // window (the boss must hold for both: lo = the highest of the lows, hi = the lowest of the highs)
      let jLo = 0, jHi = Infinity, err = '';
      for (const any of [false, true]) {
        const weakRun = runs.find((r) => r.tier === tier && !r.win && !!r.any === any);
        const strongRun = runs.find((r) => r.tier === tier && r.win && !!r.any === any);
        if (!weakRun || !strongRun) continue;
        const w = bossFight(A, tier, weakRun.n, weakRun.plan, { hp: TUNE_HP, damageMul: mul });
        const s = bossFight(A, tier, strongRun.n, strongRun.plan, { hp: TUNE_HP, damageMul: mul });
        if (w.error || s.error) { err = w.error ?? s.error; break; }
        const lo = Math.max(w.dealt, at(s, TUNE_WIN_MIN)), hi = at(s, TUNE_WIN_MAX);
        jLo = Math.max(jLo, lo); jHi = Math.min(jHi, hi);
        log(`  tune boss ${tier} damageMul ${mul} ${any ? 'any class' : 'ranged'}: weak ${w.wiped ? `wiped after ${w.seconds.toFixed(0)} s` : 'NOT wiped'}, dealt `
          + `${w.dealt.toFixed(0)}; strong dealt ${at(s, TUNE_WIN_MIN).toFixed(0)} by ${TUNE_WIN_MIN} s, ${hi.toFixed(0)} by ${TUNE_WIN_MAX} s `
          + `(${s.dead} of ${strongRun.n} lost by the end) -> ${lo < hi ? `hp ${lo.toFixed(0)}..${hi.toFixed(0)}` : 'no window'}`);
      }
      if (err) { log(`  tune boss ${tier} x${mul}: ERROR ${err}`); continue; }
      const pick = jLo < jHi ? Math.round((jLo + jHi) / 2 / TUNE_ROUND) * TUNE_ROUND : 0;
      log(`  tune boss ${tier} damageMul ${mul} BOTH: ${pick ? `hp ${jLo.toFixed(0)}..${jHi.toFixed(0)}, pick ${pick}`
        + ` = data hp ${Math.round(pick * enc.g / TUNE_ROUND) * TUNE_ROUND}, damageMul ${(mul * enc.g).toFixed(1)}` : 'no joint window'}`);
    }
  }
}

function strengthChecks(A) {
  const { check, log } = A;
  if (!A.data.catalog) { check(false, 'workshop catalog for the boss strength checks'); return; }
  const fmt = (r) => (r.error ? `ERROR ${r.error}` : `${r.won ? 'WON' : 'lost'} after ${r.seconds.toFixed(1)} s, boss HP ${r.hp.toFixed(0)}, dealt ${r.dealt.toFixed(0)}, `
    + `team ${r.dps.toFixed(0)} eff. dps (x ${HIT_SHARE}), ${r.mechHp.toFixed(0)} part HP, ${r.dead} of the fighters destroyed${r.homing ? ', boss went home' : ''}, `
    + `boss had a target ${(r.targetShare * 100).toFixed(0)} % of the time, ${r.resets} HP resets, kit of mech 0: ${r.kit}`);
  const runs = [
    { tier: 1, n: 4, plan: T1_ARM, win: false, label: 'boss 1 vs 4 mechs, start kit + one T1 arm' },
    { tier: 1, n: 3, plan: FULL(2), win: true, label: 'boss 1 vs 3 mechs, full T2' },
    { tier: 2, n: 4, plan: FULL(2), win: false, label: 'boss 2 vs 4 mechs, full T2' },
    { tier: 2, n: 3, plan: FULL(3), win: true, label: 'boss 2 vs 3 mechs, full T3' },
    // [C146 round 3] the same teams with the best arm of ANY class (melee after the bridge's melee boost): the user's rule
    // (boss 1 on full T2, boss 2 on full T3, the weaker team loses) must hold for the stronger variant too
    { tier: 1, n: 4, plan: T1_ARM_ANY, win: false, any: true, label: 'boss 1 vs 4 mechs, start kit + the best T1 arm (any class)' },
    { tier: 1, n: 3, plan: FULL_ANY(2), win: true, any: true, label: 'boss 1 vs 3 mechs, full T2, best arms (any class)' },
    { tier: 2, n: 4, plan: FULL_ANY(2), win: false, any: true, label: 'boss 2 vs 4 mechs, full T2, best arms (any class)' },
    { tier: 2, n: 3, plan: FULL_ANY(3), win: true, any: true, label: 'boss 2 vs 3 mechs, full T3, best arms (any class)' },
  ];
  // [C146] every fight at the boss's encounter minute (growth C145: mechs x g = a minute-0 fight against hp / g, damageMul / g)
  const res = runs.map((r) => {
    const e = encounterOf(A, r.tier);
    return { ...r, enc: e, res: bossFight(A, r.tier, r.n, r.plan, { hp: e.hp, damageMul: e.damageMul }) };
  });
  for (const r of res) {
    check(!r.res.error && r.res.won === r.win, `boss strength: ${r.label} ${r.win ? 'wins' : 'loses'} (minute ${r.enc.minute}, growth x${r.enc.g.toFixed(2)})`,
      fmt(r.res));
  }
  // retune hint: a boss HP between what the weak team dealt and what the strong one could deal in its time
  for (const tier of [1, 2]) for (const any of [false, true]) {
    const of = (win) => res.find((r) => r.tier === tier && r.win === win && !!r.any === any)?.res;
    const weak = of(false), strong = of(true);
    if (!weak || !strong || weak.error || strong.error) continue;
    log(`  boss ${tier} teams: ${any ? 'best arms of any class' : 'best ranged arms'}`);
    const strongCap = strong.won ? strong.dps * FIGHT_MAX_SECONDS : strong.dealt;   // won: it could have dealt more
    const g = encounterOf(A, tier).g;   // [C146] the fights are minute-0 equivalents; the data hold x g
    log(`  boss ${tier} HP hint (minute-0 values): weak team dealt ${weak.dealt.toFixed(0)}${weak.won ? ' (and won: raise HP / damageMul)' : ''}, `
      + `strong team ${strong.won ? `killed ${strong.hp.toFixed(0)} in ${strong.seconds.toFixed(1)} s` : `dealt only ${strong.dealt.toFixed(0)}`}; `
      + `data jungle.bosses.${tier}.hp ${A.data.sf.jungle.bosses[String(tier)].hp} (keep it between ${(weak.dealt * g).toFixed(0)} and `
      + `${(Math.min(strongCap, strong.hp * 1.5) * g).toFixed(0)} = the window x growth ${g.toFixed(2)})`);
  }
  if (new URLSearchParams(location.search).get('tune') === '1') tuneBosses(A, runs);
  else log('  (exact hp / damageMul windows: dev/steelfront-test.html?only=jungle&tune=1)');
}

// ---------------------------------------------------------------------------------------------------------------- determinism

function determinismChecks(A) {
  const { check } = A;
  const mk = () => A.makeSim({ arena: A.data.modeArena, jungle: true, brains: true, kit: true, seed: A.SEED, over: { startDelay: 0 } });
  const a = mk(), b = mk();
  A.ready(a); A.ready(b);
  // the scripted camp fight: bot 0 put next to a hard camp (both runs the same) - its brain walks off, the camp follows
  for (const s of [a, b]) {
    const e = s.jungle.camps.find((c) => c.kind === JUNGLE_KIND.CAMP && c.difficulty === 'hard');
    A.place(s.mechs[0], e.x + DET_FIGHT_DISTANCE, e.z);
  }
  let same = a.stateHash() === b.stateHash(), firstBad = same ? -1 : 0, fought = 0;
  for (let t = 1; same && t <= DET_TICKS; t++) {
    a.step(); b.step();
    fought += A.eventsOf(a, EV.MONSTER_ATTACK).length + A.eventsOf(a, EV.HIT_MONSTER).length;
    if (t % DET_HASH_EVERY === 0 && a.stateHash() !== b.stateHash()) { same = false; firstBad = t; break; }
  }
  check(same && fought > 0, 'jungle determinism: two bot runs with the same seed (and a camp fight) give the same hashes',
    `${fought} monster attacks / hits${firstBad >= 0 ? `, first difference at tick ${firstBad}` : ''}`);
  a.reset(); b.reset();
  const J = a.jungle;
  check(a.stateHash() === b.stateHash() && J.camps.every((e, k) => J.up[k] === 1 && J.alive[k] === e.count)
    && a.monsters.active === J.camps.reduce((s, e) => s + e.count, 0), 'jungle reset: every place up again, same hash');
}

// ---------------------------------------------------------------------------------------------------------------- network

function netChecks(A) {
  const { check, log } = A;
  check(NET_QUANT.version >= PROTOCOL_C125, `protocol version >= C125 (${PROTOCOL_C125}, now ${NET_QUANT.version})`);
  const host = jsim(A);
  A.ready(host);
  const k = host.jungle.camps.findIndex((c) => c.kind === JUNGLE_KIND.CAMP);
  killPlace(host, k, 0);
  A.run(host, A.ticks(host, 1));
  const client = { mechIndex: 0, ackCmdTick: 0, ackEventTick: host.tick, echoStamp: 0, holdMs: 0 };
  const enc = (sim) => encodeSnapshot(createPacketWriter(), sim, client, sim.mechs.map(() => CONTROL.AI), new EventHistory(), 1, false);
  const v = enc(host);
  const snap = createSnapshot();
  const rd = new PacketReader();
  const ok = !!v && rd.attach(v.slice().buffer) && decodeSnapshot(rd, snap);
  const pool = host.monsters.list;
  const D = snap.defense;
  let same = ok && D.present && D.hunt === host.jungle.hunt;
  let count = 0;
  for (let i = 0; same && i < pool.length; i++) {
    const m = pool[i], o = D.monsters[i];
    if (m.active !== o.active) same = false;
    else if (m.active) { count++; if (o.id !== m.id || o.type !== m.type || Math.abs(o.x - m.x) > POS_SLACK || Math.abs(o.z - m.z) > POS_SLACK) same = false; }
  }
  check(same && count === host.monsters.active, 'snapshot: the Defense section carries every jungle monster (slot, id, type, position)',
    `decode ${ok}, ${count} monsters, hunt records ${D.hunt}`);
  const SJ = snap.steelfront.jungle, J = host.jungle;
  const placesOk = ok && SJ.present && SJ.count === J.camps.length
    && J.camps.every((e, i) => SJ.alive[i] === J.alive[i] && Math.abs(SJ.timer[i] - (J.up[i] ? 0 : J.timer[i])) <= 0.1 + A.EPS);
  check(placesOk, 'snapshot: the Steelfront section carries every place (living count, s until back)',
    `${SJ.count} places, camp ${k}: ${SJ.alive[k]} alive, ${SJ.timer[k].toFixed(1)} s`);
  const mirror = jsim(A);
  mirrorJungle(mirror, SJ);
  check(mirror.jungle.up[k] === 0 && Math.abs(mirror.jungle.timer[k] - SJ.timer[k]) < A.EPS && bossLeft(mirror, k) > 0,
    'mirror: mirrorJungle gives the client the places (bossLeft for its HUD)');
  // size: the same match without the jungle (no monster data) - the difference = the jungle's bytes
  const plain = A.makeSim({ arena: A.data.modeArena, sfOver: A.noWaves, over: { startDelay: 0 } });
  A.ready(plain);
  A.run(plain, A.ticks(plain, 1));
  const host2 = jsim(A);
  A.ready(host2);
  A.run(host2, A.ticks(host2, 1));
  const withJ = enc(host2).length, without = enc(plain).length;
  const extra = withJ - without;
  check(extra > 0 && extra <= NET_BUDGET_BYTES, `snapshot size: the jungle (${J.camps.length} places, ${host2.monsters.active} monsters) adds at most ${NET_BUDGET_BYTES} B`,
    `${without} -> ${withJ} B (+${extra} B, ${(extra * 15 / 1024).toFixed(1)} KiB/s at 15 Hz)`);
  log(`  jungle snapshot: ${withJ} B with ${host2.monsters.active} monsters, ${without} B without`);
}

/** Every jungle check (dev/steelfront-test.js; ?only=jungle runs just these) */
/**
 * [C125 review] calmSeconds: (1) [C148] a boss hit from far away (FAR_SHOT m, beyond leashRadius of its den) takes the
 * shooter, gives up and is healed at its spot (before C148: no target, healed calmSeconds after the last hit); (2) a hitter within leashRadius of the den but past
 * loseRange of the boss is taken as its target; (3) a mech destroyed by a monster pays nobody (no MONEY event).
 */
function calmChecks(A) {
  const { check } = A;
  const sim = jsim(A);
  A.ready(sim);
  const J = sim.jungle;
  const k = J.camps.findIndex((c) => c.kind === JUNGLE_KIND.BOSS);
  const e = J.camps[k];
  const b = placeMonster(sim, k, 0);
  const B = sim.mechs[0];
  const away = (r) => { const l = Math.hypot(e.x, e.z) || 1; return [e.x - (e.x / l) * r, e.z - (e.z / l) * r]; };   // towards the centre
  A.place(B, ...away(FAR_SHOT));
  const hitTicks = A.ticks(sim, CALM_HIT_SECONDS);
  let chased = false;
  for (let t = 0; t < hitTicks; t++) {
    B.protect = CALM_HEAL_MAX_SECONDS;   // the shooter stands (the boss may reach it)
    damageMonster(sim, b.slot, CALM_HIT_PER_TICK, 0, b.x, b.height * 0.5, b.z);
    sim.step();
    if (b.target === 0) chased = true;
  }
  const hurt = b.hp;
  // [C148] (1) changed: user 'měli by zaútočit na střelce' - the far shooter IS taken (any distance); once the shots stop,
  // the boss gives up past its leash (or calmSeconds after the last hit at home) and is healed on its spot
  A.runUntil(sim, (s) => b.hp === b.maxHp && b.target < 0, A.ticks(sim, CALM_HEAL_MAX_SECONDS + LEASH_MAX_SECONDS));
  check(hurt < b.maxHp && chased && b.hp === b.maxHp && b.target < 0,
    `calm (C148): a boss shot from ${FAR_SHOT} m goes for the shooter, gives up (leash / calm) and is healed at its spot`,
    `HP after the shots ${hurt.toFixed(0)}, chased ${chased}, after ${b.hp.toFixed(0)} / ${b.maxHp.toFixed(0)}, target ${b.target}`);
  // (2) within leashRadius of the den, past loseRange of the boss? Only if the data allow such a spot
  const r = e.leash - CALM_INSIDE_MARGIN;
  if (r > e.lose) {
    A.place(B, ...away(r));
    damageMonster(sim, b.slot, CALM_HIT_PER_TICK, 0, b.x, b.height * 0.5, b.z);
    A.run(sim, A.ticks(sim, 1));
    check(b.target === 0, 'calm: a hitter within leashRadius of the den but past loseRange becomes the boss\'s target', `target ${b.target}`);
  }
  // (3) a death by a monster: no money to anybody
  const sim2 = jsim(A);
  A.ready(sim2);
  const V = sim2.mechs[0];
  const k2 = sim2.jungle.camps.findIndex((c) => c.kind === JUNGLE_KIND.CAMP && c.difficulty === 'hard');
  const e2 = sim2.jungle.camps[k2];
  for (const o of sim2.mechs) if (o !== V && o.team !== V.team) A.place(o, e2.x + MONEY_NEAR, e2.z);   // enemies "present"
  A.place(V, e2.x, e2.z);
  let died = -1, paid = 0;
  for (let t = 0; t < A.ticks(sim2, DEATH_MAX_SECONDS) && died < 0; t++) {
    for (const o of sim2.mechs) if (o !== V) o.protect = DEATH_MAX_SECONDS;
    if (V.alive) { for (let p = 0; p < V.partHp.length; p++) V.partHp[p] = Math.min(V.partHp[p], 1); }   // one blow kills it
    sim2.step();
    paid += A.eventsOf(sim2, EV.MONEY).length;
    if (!V.alive) died = t;
  }
  check(died >= 0 && V.killer === KILLER_MONSTER && paid === 0, 'a mech destroyed by a jungle monster pays nobody (enemies nearby)',
    `${died >= 0 ? `died after ${(died / sim2.hz).toFixed(1)} s, killer ${V.killer}` : 'not destroyed'}, money events ${paid}`);
}

export async function jungleChecks(A) {
  A.log('\n<b>[C125] jungle</b>');
  if (!A.data.modeArena?.steelfront?.jungle?.length) { A.check(false, 'the mode\'s map has jungle places (steelfront.jungle)'); return; }
  placeChecks(A);
  leashChecks(A);
  calmChecks(A);   // [C125 review]
  respawnChecks(A);
  tankChecks(A);
  determinismChecks(A);
  netChecks(A);
  strengthChecks(A);
}
