// STEEL MEN: Crew - Steelfront jungle (block C125): camps of Defense monsters and two scaled-down Monster Hunter bosses
// between the lanes. ArenaSim calls it in a Steelfront match whose map has jungle places (arena steelfront.jungle) and
// whose balance carries the monster data (balance.steelfrontMonsters = { defense: data/defense.json, hunter:
// data/hunter.json }); balance = data/steelfront.json `jungle` (camps by difficulty, bosses by tier).
//
//   createJungle(sim, balance)   once (constructor, after createSteelfront / createShop): world.defense = the jungle's
//                                monster world, sim.monsters = the pool, sim.jungle = the state below (null = no jungle)
//   resetJungle(sim)             round start: every camp and boss stands on its place
//   stepJungle(sim, dt)          every tick after the projectiles (before stepSteelfront): deaths -> money + events,
//                                cleared camps / killed bosses count down and come back, boss fight notices
//   hashJungle(sim, add), mirrorJungle(sim, d) (network client), jungleEntry(sim, k) / bossLeft(sim, k) (HUD, bots)
//
// The monsters are the existing ones (src/sim/monsters.js): the Defense AI for the camps, the Monster Hunter AI (attack
// choice, leap, agility) for the bosses - both with the CAMP mode of monsters.js (monster.camp >= 0, see "[C125] Camp mode"
// there): a monster takes a mech only within aggroRange (and that mech within leashRadius of the camp), never walks to a
// base, goes back along its crumbs once it is leashRadius from its spot and is healed to full there. The towers never
// shoot monsters (steelfront.js shoots mechs / tanks only), the tanks never drive into the jungle (their lanes) and
// never choose a monster; the monsters hit mechs of both teams (and a tank only by a stray shot or splash).
//
// world.defense here = a Monster Hunter-shaped world (defenseWorld.js prepareDefense with hunter = true) built from the
// types the jungle data names - the Defense types of the camps and the two boss types without their signature moves -
// then hunter / pin / points / respawn set to null: no Hunter wave logic, no knock-down, no points, no Defense respawn.
// sim.defense stays null (no waves, no building, no Defense HUD); monsters.js counts into sim.jungle.tally instead.
//
// Money (steelfront.js awardKill): a camp monster = KILL.MONSTER with its camp's monsterKill / monsterNearby (killer =
// its last hitter); a boss = KILL.BOSS: bossTeam to every mech of the killer's team + bossLastHit to the killer.
// Deterministic (no rng here; the monsters use sim.rng), no allocation per tick.
//
// sim.jungle = {
//   camps[]        entries (map order): { index, id, kind (JUNGLE_KIND), x, z, yaw, tier (1 / 2 for a boss, else 0),
//                  difficulty, aggro, lose, leash, respawn, kill, near, bossTeam, bossLastHit, notice, hpMul, damageMul,
//                  scale, leapScale, tierIndex, first (into the member arrays), count, members [{ type, x, z, yaw }] }
//   up, alive, timer, noticeT   per entry: monsters present (1) / living count / s until it comes back / s until the
//                  next SF_BOSS_FIGHT
//   slot, mid, live            per member (entry.first + k): pool slot, monster id, living (1)
//   tally          the Defense-shaped counters monsters.js keeps (alive, killed, ...) - also the network's Defense record
//   C              STEELFRONT_JUNGLE (crumbs, way home)
//   calmTicks      [C125 review] data jungle.calmSeconds in ticks: no hit that long on its spot = healed (monsters.js)
// }

import { EV } from './events.js';
import { yawOf } from './math.js';
import { prepareDefense } from './defenseWorld.js';
import { createMonsterPool, resetMonsterPool, spawnMonster, scaleMonster } from './monsters.js';
import { hashMechFlow } from './mechFlow.js';
import { awardKill, KILL } from './steelfront.js';
import { STEELFRONT_JUNGLE } from '../config/steelfront.js';   // plain constants (the way home of a camp monster)

/** Kind of a jungle place (entry.kind; EV.SF_CAMP_SPAWN.b) */
export const JUNGLE_KIND = Object.freeze({ CAMP: 0, BOSS: 1 });

const EPS = 1e-6;
const NONE = -1;
const TWO_PI = Math.PI * 2;
const DEG = Math.PI / 180;

const num = (v, fallback) => (Number.isFinite(v) ? v : fallback);
const nonNeg = (v, fallback = 0) => (Number.isFinite(v) && v >= 0 ? v : fallback);
const whole = (v, fallback = 0) => (Number.isFinite(v) && v >= 0 ? Math.round(v) : fallback);

// ---------------------------------------------------------------------------------------------------------------- prepare

/** A copy of a data monster type for the jungle world: weak spots carry their source's multiplier, no signature moves */
function typeCopy(id, src) {
  const t = src?.monsters?.[id];
  if (!t || typeof t !== 'object') throw new Error(`steelfront jungle: unknown monster type "${id}"`);
  const c = JSON.parse(JSON.stringify(t));
  const mul = src.weakSpot?.damageMul;
  if (Array.isArray(c.weakSpots) && Number.isFinite(mul) && mul > 0) {
    for (const s of c.weakSpots) if (s && !(Number.isFinite(s.mul) && s.mul > 0)) s.mul = mul;
  }
  // the movement / ranged signatures need the island / the sea (dive, burrow, roll) or their own network part (zones,
  // flyers): left out in the jungle (docs/notes/c125-steelfront-jungle.md)
  delete c.signature;
  delete c.rangedSignature;
  return c;
}

/**
 * The jungle of a Steelfront world: null without map places, jungle data or monster data. Else { def (the monster world
 * set as world.defense), camps (entries without state), capacity (pool size = every member) }. Throws on broken data.
 */
export function prepareJungle(balance, world, rules) {
  const W = world.steelfront;
  const places = Array.isArray(W?.jungle) ? W.jungle : [];
  const J = balance?.steelfront?.jungle;
  const src = balance?.steelfrontMonsters;
  if (places.length === 0 || !J || typeof J !== 'object' || !src?.defense || !src?.hunter) return null;
  const campData = J.camps ?? {};
  const bossData = J.bosses ?? {};
  // the types in use, in a fixed order (camp difficulties in data order, then the boss tiers 1, 2 ...): host and clients
  // build the same type indexes (they travel in the monster records)
  const monsters = {};
  const order = [];
  const want = (id, from) => {
    if (Object.hasOwn(monsters, id)) return;
    monsters[id] = typeCopy(id, from);
    order.push(id);
  };
  for (const key of Object.keys(campData)) {
    if (key.startsWith('_')) continue;
    for (const g of campData[key]?.monsters ?? []) want(g?.type, src.defense);
  }
  const bossTiers = Object.keys(bossData).filter((k) => !k.startsWith('_')).sort((a, b) => Number(a) - Number(b));
  for (const k of bossTiers) want(bossData[k]?.type, src.hunter);
  if (order.length === 0) return null;
  const data = {
    monsters,
    tiers: src.defense.tiers,
    weakSpot: src.defense.weakSpot,   // (every weak spot above already carries its own file's multiplier)
    // the Hunter-shaped world needs a wave order and a pool size; nothing reads them in the jungle (no waves)
    waves: { order: [order[0]], maxAlive: 1, pick: 'order' },
  };
  // its flow field leads to the map centre (only a monster with no target and no camp would follow it: none here)
  const fake = { id: `${world.arena.id ?? 'arena'}:jungle`, hunter: { emerge: [{ x: 0, z: 0 }], center: { x: 0, z: 0 } } };
  const def = prepareDefense(data, fake, world.arena.obstacles, world.arena.half, rules, null, true);
  def.hunter = null;        // no Hunter waves / emerge / size by the wave (views, mirror and HUD read it as "Hunter mode")
  def.pin = null;           // no knock-down
  def.points = null;        // no Hunter points
  def.respawn = null;       // the Steelfront respawn (reinforce.js), never the Defense one
  def.armBreaks = false;    // (the mode's own rule: world.steelfront.armBreaks, set before this)
  def.sigOn = false; def.sigForce = false;
  def.jungle = true;        // [C125] marker: the monster world of a Steelfront jungle
  // per type: the body scale every monster of that type gets (bosses: data height / type height; the camps 1) - the
  // network mirror sizes its copies with it (NetMirror.#applyMonsters)
  def.typeScale = new Float64Array(def.types.length).fill(1);
  def.typeLeapScale = new Float64Array(def.types.length).fill(1);
  const tierOf = (view, what) => {
    const k = def.tiers.findIndex((tr) => tr.view === view);
    if (k < 0) throw new Error(`steelfront jungle: ${what} has unknown tier "${view}"`);
    return k;
  };
  const camps = [];
  let first = 0;
  for (let index = 0; index < places.length; index++) {
    const p = places[index];
    if (!Number.isFinite(p?.x) || !Number.isFinite(p?.z)) throw new Error(`steelfront jungle: place ${index} needs x, z`);
    const id = typeof p.id === 'string' ? p.id : `j${index}`;
    if (p.kind === 'boss') {
      const b = bossData[String(p.tier)];
      if (!b) throw new Error(`steelfront jungle: no bosses.${p.tier} for den ${id}`);
      const type = def.typeIndex[b.type];
      const t = def.types[type];
      const tierIndex = tierOf(b.tier ?? 't1', `bosses.${p.tier}`);
      const tier = def.tiers[tierIndex];
      const scale = Number.isFinite(b.height) && b.height > 0 ? b.height / t.height : 1;
      const leapScale = Math.pow(scale, nonNeg(b.leapTravelExp, 1));
      def.typeScale[type] = scale;
      def.typeLeapScale[type] = leapScale;
      // facing the den's opening (openingDeg = atan2(z, x) in degrees; simulation yaw 0 = -Z, positive = left)
      const a = num(p.openingDeg, 0) * DEG;
      const yaw = yawOf(Math.cos(a), Math.sin(a));
      camps.push({
        index, id, kind: JUNGLE_KIND.BOSS, x: p.x, z: p.z, yaw, tier: p.tier, difficulty: null,
        aggro: nonNeg(b.aggroRange), lose: nonNeg(b.loseRange), leash: nonNeg(b.leashRadius),
        respawn: nonNeg(b.respawn), kill: 0, near: 0,
        bossTeam: whole(b.bossTeam), bossLastHit: whole(b.bossLastHit), notice: nonNeg(b.noticeSeconds),
        hpMul: Number.isFinite(b.hp) && b.hp > 0 ? b.hp / (t.hp * tier.hp) : 1,
        damageMul: nonNeg(b.damageMul, 1),
        scale, leapScale, tierIndex, first, count: 1,
        members: [{ type, x: p.x, z: p.z, yaw }],
      });
      first += 1;
      continue;
    }
    const c = campData[p.difficulty];
    if (!c) throw new Error(`steelfront jungle: no camps.${p.difficulty} for camp ${id}`);
    const tierIndex = tierOf(c.tier ?? 't1', `camps.${p.difficulty}`);
    const kinds = [];
    for (const g of c.monsters ?? []) {
      const n = Math.max(0, Math.floor(nonNeg(g?.count)));
      for (let k = 0; k < n; k++) kinds.push(def.typeIndex[g.type]);
    }
    if (kinds.length === 0) throw new Error(`steelfront jungle: camps.${p.difficulty} has no monsters`);
    const spread = nonNeg(c.spread);
    const members = kinds.map((type, k) => {
      const a = (k * TWO_PI) / kinds.length;
      const x = p.x + Math.cos(a) * spread, z = p.z + Math.sin(a) * spread;
      // facing out of the group (yaw of the direction (cos a, sin a))
      return { type, x, z, yaw: yawOf(Math.cos(a), Math.sin(a)) };
    });
    const M = W.money;
    camps.push({
      index, id, kind: JUNGLE_KIND.CAMP, x: p.x, z: p.z, yaw: 0, tier: 0, difficulty: p.difficulty,
      aggro: nonNeg(c.aggroRange), lose: nonNeg(c.loseRange), leash: nonNeg(c.leashRadius),
      respawn: nonNeg(c.respawn),
      kill: whole(c.monsterKill, M.monsterKill), near: whole(c.monsterNearby, M.monsterNearby),
      bossTeam: 0, bossLastHit: 0, notice: 0,
      hpMul: nonNeg(c.hpMul, 1), damageMul: nonNeg(c.damageMul, 1),
      scale: 1, leapScale: 1, tierIndex, first, count: members.length, members,
    });
    first += members.length;
  }
  def.waves.maxAlive = Math.max(1, first);   // the pool: every member of every place at once
  return { def, camps, capacity: first, calmSeconds: Math.max(0, num(J.calmSeconds, 0)) };   // [C125 review]
}

// ---------------------------------------------------------------------------------------------------------------- state

/** Sets up the jungle (ArenaSim constructor, Steelfront): sim.jungle (null = none), world.defense, sim.monsters */
export function createJungle(sim, balance) {
  sim.jungle = null;
  const prep = prepareJungle(balance, sim.world, sim.rules);
  if (!prep) return;
  sim.world.defense = prep.def;
  sim.monsters = createMonsterPool(sim.world, sim.rules);
  const C = STEELFRONT_JUNGLE;
  for (const m of sim.monsters.list) m.crumbs = new Float32Array(2 * C.crumbs);   // the way home (monsters.js camp mode)
  const n = prep.camps.length, cap = prep.capacity;
  let hunt = false;
  for (const t of prep.def.types) hunt = hunt || t.hunt;
  sim.jungle = {
    camps: prep.camps,
    up: new Uint8Array(n),
    alive: new Int16Array(n),
    timer: new Float64Array(n),
    noticeT: new Float64Array(n),
    slot: new Int16Array(cap).fill(NONE),
    mid: new Int32Array(cap),
    live: new Uint8Array(cap),
    C,
    calmTicks: Math.round(prep.calmSeconds * sim.hz),   // [C125 review] data jungle.calmSeconds in ticks (monsters.js)
    hunt,  // some type has the Monster Hunter AI: the monster records carry height / attack (protocol HUNT_ON)
    // monsters.js counters (spawnMonster / killMonster) and the network's Defense record (protocol.js writeDefense)
    tally: {
      wave: 0, phase: 'jungle', timer: 0, toSpawn: 0, bossToSpawn: 0, waveTotal: 0, waveBosses: 0, spawned: 0,
      killed: 0, killedTotal: 0, alive: 0, bossAlive: 0, openPortals: 0, openMask: 0, readyMask: 0, readyHumans: 0,
      respawnTick: new Int32Array(sim.mechs.length).fill(NONE), lift: null,
    },
  };
}

/** Round start: an empty pool, then every camp and boss on its place */
export function resetJungle(sim) {
  const J = sim.jungle;
  resetMonsterPool(sim.monsters);
  const T = J.tally;
  T.killed = 0; T.killedTotal = 0; T.alive = 0; T.bossAlive = 0; T.spawned = 0;
  J.slot.fill(NONE); J.mid.fill(0); J.live.fill(0);
  J.timer.fill(0); J.noticeT.fill(0); J.alive.fill(0); J.up.fill(0);
  for (let k = 0; k < J.camps.length; k++) spawnPlace(sim, k, false);
}

/** Puts the monsters of place k on their spots; emit = the place came back (event) */
function spawnPlace(sim, k, emit) {
  const J = sim.jungle;
  const e = J.camps[k];
  const list = sim.monsters.list;
  let n = 0;
  for (let j = 0; j < e.count; j++) {
    const g = e.first + j;
    const mb = e.members[j];
    const slot = spawnMonster(sim, mb.type, e.tierIndex, mb.x, mb.z, mb.yaw, NONE, e.hpMul, e.damageMul);
    J.slot[g] = slot;
    if (slot < 0) { J.live[g] = 0; J.mid[g] = 0; continue; }   // never with the pool = every member (a guard)
    if (e.scale !== 1) scaleMonster(sim, slot, e.scale, e.leapScale, 1);
    const m = list[slot];
    m.camp = k;
    m.homeX = mb.x; m.homeZ = mb.z;
    m.homing = false; m.crumbN = 0; m.crumbHead = 0; m.homeBest = -1; m.homeStuck = 0;
    J.mid[g] = m.id;
    J.live[g] = 1;
    n++;
  }
  J.tally.spawned += n;
  J.alive[k] = n;
  J.up[k] = n > 0 ? 1 : 0;
  J.timer[k] = 0;
  J.noticeT[k] = 0;
  if (!emit) return;
  if (e.kind === JUNGLE_KIND.BOSS) {
    const ev = sim.events.push(EV.SF_BOSS_SPAWN, k, e.tier, n, e.x, 0, e.z);
    if (ev) ev.d = NONE;
  } else sim.events.push(EV.SF_CAMP_SPAWN, k, e.kind, n, e.x, 0, e.z);
}

// ---------------------------------------------------------------------------------------------------------------- tick

/**
 * One tick (ArenaSim, after the projectiles / abilities, before stepSteelfront): a member whose monster died this tick
 * pays its money (killer = its last hitter); a place with nobody left starts its respawn countdown (SF_CAMP_CLEARED /
 * SF_BOSS_KILLED), a counted-down place comes back. A boss hit by a mech or going for one sends SF_BOSS_FIGHT at most
 * every noticeSeconds. Countdowns stop once the match is decided.
 */
export function stepJungle(sim, dt) {
  const J = sim.jungle;
  const list = sim.monsters.list;
  const camps = J.camps;
  const decided = sim.winnerTeam >= 0;
  for (let k = 0; k < camps.length; k++) {
    const e = camps[k];
    if (J.up[k] === 0) {
      if (decided) continue;
      J.timer[k] -= dt;
      if (J.timer[k] <= EPS) spawnPlace(sim, k, true);
      continue;
    }
    if (J.noticeT[k] > 0) { J.noticeT[k] -= dt; if (J.noticeT[k] < EPS) J.noticeT[k] = 0; }
    let n = 0;
    let lastKiller = NONE;
    for (let j = 0; j < e.count; j++) {
      const g = e.first + j;
      if (J.live[g] === 0) continue;
      const m = list[J.slot[g]];
      if (m.id === J.mid[g] && m.alive) {
        n++;
        if (e.kind === JUNGLE_KIND.BOSS) bossNotice(sim, k, e, m);
        continue;
      }
      // died this tick (killMonster: alive false, dying; lastHitBy = the mech of the killing hit, -1 = none)
      J.live[g] = 0;
      const killer = m.id === J.mid[g] ? m.lastHitBy : NONE;
      lastKiller = killer;
      if (e.kind === JUNGLE_KIND.BOSS) awardKill(sim, KILL.BOSS, NONE, killer, m.x, m.z, k, e.bossTeam, e.bossLastHit);
      else awardKill(sim, KILL.MONSTER, NONE, killer, m.x, m.z, NONE, e.kill, e.near, J.slot[g]);   // [C148] slot: assists
    }
    J.alive[k] = n;
    if (n > 0) continue;
    J.up[k] = 0;
    J.timer[k] = e.respawn;
    const team = lastKiller >= 0 && lastKiller < sim.mechs.length ? sim.mechs[lastKiller].team : NONE;
    const ev = sim.events.push(e.kind === JUNGLE_KIND.BOSS ? EV.SF_BOSS_KILLED : EV.SF_CAMP_CLEARED, k, team, e.respawn, e.x, 0, e.z);
    if (ev) ev.d = lastKiller;
  }
}

/** SF_BOSS_FIGHT of boss place k (monster m): hit by a mech this tick, or going for one; throttled by noticeSeconds */
function bossNotice(sim, k, e, m) {
  const J = sim.jungle;
  if (J.noticeT[k] > 0 || sim.winnerTeam >= 0) return;
  let mech = NONE;
  if (m.hitTick === sim.tick && m.lastHitBy >= 0) mech = m.lastHitBy;
  else if (m.target >= 0) mech = m.target;
  if (mech < 0 || mech >= sim.mechs.length) return;
  J.noticeT[k] = e.notice > 0 ? e.notice : sim.dt;
  const ev = sim.events.push(EV.SF_BOSS_FIGHT, k, sim.mechs[mech].team, Math.ceil(m.hp), m.x, 0, m.z);
  if (ev) ev.d = mech;
}

// ---------------------------------------------------------------------------------------------------------------- reads

/** Place k (camps[k]) or null */
export const jungleEntry = (sim, k) => (sim.jungle && k >= 0 && k < sim.jungle.camps.length ? sim.jungle.camps[k] : null);

/** s until place k comes back (0 = its monsters stand; -1 = no such place) - HUD C127, bots C130 */
export function bossLeft(sim, k) {
  const J = sim.jungle;
  if (!J || k < 0 || k >= J.camps.length) return NONE;
  return J.up[k] === 1 ? 0 : Math.max(0, J.timer[k]);
}

/** Living monster of member j of place k, or null (bots, tests) */
export function placeMonster(sim, k, j = 0) {
  const J = sim.jungle;
  const e = jungleEntry(sim, k);
  if (!e || j < 0 || j >= e.count) return null;
  const g = e.first + j;
  if (J.live[g] === 0) return null;
  const m = sim.monsters.list[J.slot[g]];
  return m.id === J.mid[g] && m.alive ? m : null;
}

// ---------------------------------------------------------------------------------------------------------------- network / hash

/**
 * Network mirror (NetMirror): the jungle part of the Steelfront section (protocol.js readJungle): living count and the
 * countdown per place. The monsters themselves come through the Defense section's records like in Defense / Hunter.
 */
export function mirrorJungle(sim, d) {
  const J = sim.jungle;
  if (!J || !d || !d.present) return;
  const n = Math.min(J.camps.length, d.count);
  for (let k = 0; k < n; k++) {
    J.alive[k] = d.alive[k];
    J.up[k] = d.alive[k] > 0 ? 1 : 0;
    J.timer[k] = d.timer[k];
  }
}

/** State hash part (ArenaSim.stateHash; only matches with a jungle) */
export function hashJungle(sim, add) {
  const J = sim.jungle;
  for (let k = 0; k < J.camps.length; k++) { add(J.up[k]); add(J.alive[k]); add(J.timer[k]); add(J.noticeT[k]); }
  for (let g = 0; g < J.slot.length; g++) { add(J.slot[g]); add(J.mid[g]); add(J.live[g]); }
  const T = J.tally;
  add(T.spawned); add(T.killed); add(T.killedTotal); add(T.alive); add(T.bossAlive);
  const pool = sim.monsters;
  const def = sim.world.defense;
  add(pool.nextId); add(pool.active);
  for (let i = 0; i < pool.list.length; i++) {
    const m = pool.list[i];
    if (!m.active) continue;
    add(m.id); add(m.type); add(m.tier); add(m.x); add(m.z); add(m.yaw); add(m.hp); add(m.maxHp); add(m.state); add(m.timer);
    add(m.target); add(m.strikeTarget); add(m.thinkTimer); add(m.direct ? 1 : 0); add(m.alive ? 1 : 0); add(m.lastHitBy);
    add(m.sight ? 1 : 0); add(m.bestDist); add(m.stuck); add(m.calm); add(m.anchor ? 1 : 0); add(m.stun);
    // camp mode
    add(m.camp); add(m.homing ? 1 : 0); add(m.crumbN); add(m.crumbHead); add(m.homeBest); add(m.homeStuck);
    for (let c = 0; c < m.crumbN; c++) {
      const q = (m.crumbHead - 1 - c + J.C.crumbs) % J.C.crumbs;
      add(m.crumbs[2 * q]); add(m.crumbs[2 * q + 1]);
    }
    if (def.types[m.type]?.hunt) {   // the bosses: Monster Hunter attacks / agility / size
      add(m.y); add(m.atk); add(m.dmgMul); add(m.heavy ? 1 : 0); add(m.side); add(m.dodgeWant ? 1 : 0);
      add(m.dodgeT); add(m.dodgeX); add(m.dodgeZ); add(m.dodgeCool);
      add(m.leapSX); add(m.leapSZ); add(m.leapEX); add(m.leapEZ); add(m.leapT);
      for (let k = 0; k < m.cool.length; k++) add(m.cool[k]);
      add(m.scale); add(m.leapScale); add(m.atkNorm); add(m.speed); add(m.coolMul);
    }
  }
  hashMechFlow(pool.mechFlow, add);
}
