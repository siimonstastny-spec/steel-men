// STEEL MEN: Crew - Steelfront (block C123): the MOBA mode's structures, towers, money and match end. ArenaSim calls it
// when match.steelfront is set (balance.modes.<id>.steelfront = true; data balance.steelfront = data/steelfront.json,
// prepared by steelfrontWorld.js into world.steelfront). The respawn is the team deathmatch's (reinforce.js with
// unlimited reinforcements); this module overrides its delay / protection from the mode's data.
//
//   createSteelfront(sim)                 once (constructor, after createReinforce): state below, tower range
//   resetSteelfront(sim)                  round start: every structure whole, money = money.start
//   stepSteelfront(sim, dt)               every tick after the projectiles: money for mechs destroyed this tick, towers fire
//   structureOfBox(sim, obstacleIndex)    structure index of an obstacle box hit, -1 = a static obstacle (ArenaSim.resolveHit)
//   hitStructure(sim, si, damage, owner, x, y, z) -> true = it took the damage (resolveHit)
//   awardKill(sim, kind, victimTeam, killer, x, z, ref)   money for a kill (KILL kinds; C124 / C125 call it for units / monsters)
//   unitHitStructure(sim, box, damage, team, x, y, z)     [C124] a wave unit's shot on a structure (x unitDamageShare)
//   towerCandidates: the bodies a tower may shoot = enemy mechs + (block C124) living wave units of sim.vehicles of the other
//   team (nearest wins; s.target = -2 - pool index for a unit)
//   hashSteelfront(sim, add), mirrorSteelfront(sim, d), structuresStanding(sim, team, lane), coreProtected(sim, team)
//
// Rules (user 2026-12-15, docs/bank_napadu/dota-styl.md, docs/blocks/C123.md):
// - structures never heal, have no armour, take every hit in full; their own team cannot hurt them; owner < 0 (towers,
//   turrets) never hurts a structure. The main building (core) takes damage only after at least one generator of its team
//   fell (until then SF_PROTECTED); its fall decides the match for the other team (sim.decide).
// - [C140] a destroyed structure is rubble that blocks nothing (user 2026-12-17 'ani vraky budov například věží. normálně
//   je kresli, ale budou průchozí'): its box keeps the footprint (structureOfBox, monsters' distToBox) but box.pass = true
//   (mechs, tanks, monsters, the walking goal pushes skip it: mech.js collideObstacle, obstacleGrid.js pushOutOfObstacles,
//   vehicles.js freeAhead) and box.maxY = RUBBLE_COVER (0: shots and sight lines fly over it - the rubble covers nobody).
//   The view still draws the rubble from type.rubbleHeight. (Before C140: maxY = rubbleHeight and it blocked walking.)
// - towers (also the tower at the generator) fire at the NEAREST enemy body in range with a free line from the muzzle
//   (castSegment: the first body hit must be an enemy - a wall, the bunker's light barrier or another obstacle in between =
//   not a target). No switching by who attacks it, no growing damage. A tower shot is an ordinary projectile (owner -1,
//   the tower's team), its life = the tower range / speed (it falls without damage beyond, like every shot in the mode).
// - money (whole numbers, nothing is ever taken): a mech kill pays the killer mechKill and every other living team mate
//   within nearbyRadius mechNearby (a kill by a tower: every living mech of the other team in the radius mechNearby);
//   a tower / generator pays EVERY mech of the attacking team towerTeam / generatorTeam + the mech of the last hit
//   towerLastHit / generatorLastHit. Events MONEY per payment (HUD "+N").
//   [C148] assists (user: snipers paid too): a mech of the paid team that damaged a killed mech / wave tank / camp monster
//   within money.assistSeconds and is not the killer gets max(nearby, kill x assistShare) at ANY distance (MONEY_REASON
//   .ASSIST) instead of the nearby money (one payment per mech and kill); who hit whom: steelfrontAssist.js.
// Deterministic (no rng at all), no allocation per tick.
//
// sim.steelfront = {
//   world,             // world.steelfront
//   list[],            // structures (index = world.steelfront.structures index): see createStructure
//   money: Int32Array, // per mech
//   towerRange,        // m (largest reduced weapon range of the match x tower rangeShare)
//   exposed: Uint8Array(teams), // 1 = a generator of that team fell (its core takes damage)
//   stats,             // [C127] per-mech round counters (numbers only, no combat logic): see createStats
//   rules, shieldStride, shieldIdle, shieldLast   // [C145] growth / arm shield rules and recovery timers (steelfrontGrowth.js;
//                      set by createShop -> createGrowth, reset here, stepped at the end of stepSteelfront, hashed)
// }
// [C127] EV.MONEY.u = the KILL kind + 1 that paid (0 = unknown): the HUD names the reason (kill / near / tower / camp / boss).

import { EV } from './events.js';
import { castSegment, createHit } from './raycast.js';
import { SURFACE } from './events.js';
import { WEAPON_KIND } from './world.js';
import { KILLER_MONSTER } from './damage.js';   // [C125 review] a death by a monster pays nobody
import { groundAt } from './barriers.js';
import { SF_KIND, SF_TEAMS } from './steelfrontWorld.js';
import { repairShop, hashShop } from './steelfrontShop.js';   // [C126] assembly: repair in the zones, its hash part
import { resetGrowth, stepGrowth, hashGrowth } from './steelfrontGrowth.js';   // [C145] growth of the parts, arm shields
import { BODY, assistBodyOf, markAssisters, clearBody, resetAssist, hashAssist } from './steelfrontAssist.js';   // [C148]

export { SF_KIND };

/** Kill kinds of awardKill (MONEY_REASON pairs) */
export const KILL = Object.freeze({ MECH: 0, TOWER: 1, GENERATOR: 2, UNIT: 3, MONSTER: 4, BOSS: 5 });   // [C125] BOSS = jungle boss
/** EV.MONEY.b: why money came */
export const MONEY_REASON = Object.freeze({
  KILL: 1,          // own kill (mech / unit / monster)
  NEARBY: 2,        // near a kill of the team
  TEAM: 3,          // the team destroyed a tower / generator
  LAST_HIT: 4,      // bonus of the last hit on a tower / generator
  ASSIST: 5,        // [C148] damaged the victim within money.assistSeconds (any distance), not the killer
});
/** MechBrain target reference of a structure: SF_REF + structure index (above VEHICLE_REF = 1 << 24) */
export const SF_REF = 1 << 25;

const EPS = 1e-6;
const NONE = -1;
const MUZZLE_EDGE = 0.5;   // m: a tower's muzzle this far past its box corner (geometry, not balance)
const RUBBLE_COVER = 0;    // [C140] m: top of a destroyed structure's box for shots / sight (rubble covers nobody)

/** [C140] Box of structure s standing (its height, blocks) or rubble (passable, no cover) */
function setStructureBox(s, alive) {
  s.box.maxY = alive ? s.type.h : RUBBLE_COVER;
  s.box.pass = !alive;
}

// scratch (module constants, reused)
const hit = createHit();

const otherTeam = (t) => (t === 0 ? 1 : 0);
const ticksOf = (sim, s) => Math.max(0, Math.round(s * sim.hz));

function createStructure(src, type) {
  return {
    index: src.index,
    id: src.id,
    kind: src.kind,
    team: src.team,
    lane: src.lane,
    x: src.x, z: src.z, yaw: src.yaw,
    hw: src.hw, hd: src.hd,
    type,                       // world.steelfront.types[kind]
    box: src.box,               // its obstacle box (world.arena.obstacles)
    hp: type.hp, maxHp: type.hp,
    alive: true,
    fireTimer: 0,               // towers: s until the next shot / target look
    target: NONE,               // towers: mech index of the last shot (-1 none; view: barrel)
    aimYaw: src.yaw,            // towers: barrel facing (view)
    lastHitBy: NONE,            // mech of the last damaging hit (money: last hit bonus)
    hitTick: -1,                // last tick it took damage (view flash)
    // MechBrain target body (bots attack structures like mechs): aim height, no motion
    def: { aimY: type.hitHeight },
    alt: 0, prevX: src.x, prevZ: src.z,
    radius: Math.max(src.hw, src.hd),
  };
}

/**
 * Largest reduced range of the match's weapons (arm weapons of world.weapons capped by steelfrontWorld.js capArmWeapon,
 * torso / legs slot weapons of every mech definition): the tower range before rangeShare. Melee and uncapped weapons
 * do not count (a tower would otherwise outrange everything). Allocation-free enough (constructor only).
 */
function largestRange(world) {
  let best = 0;
  for (const w of Object.values(world.weapons)) if (w.sfCap < Infinity && w.range > best) best = w.range;
  const defs = Object.values(world.mechs);
  for (const s of world.arena.mechSpawns) defs.push(s.def);
  for (const d of defs) {
    if (!Array.isArray(d?.aux)) continue;
    for (const a of d.aux) if (a && a.sfCap < Infinity && a.range > best) best = a.range;   // only capped behaviours
  }
  return best;
}

/**
 * [C127] Round statistics per mech (the end-of-match board): kills = enemy mechs destroyed (killer of KILL.MECH), deaths,
 * structures = enemy structures whose last damaging hit was its, units = wave tanks killed, monsters = jungle camp monsters
 * killed, bosses = jungle bosses killed (last hit), earned = money received (every payment). Counted where the money is
 * decided (awardKill / destroyStructure / pay / the death loop) - nothing else reads them.
 */
function createStats(n) {
  return {
    kills: new Int16Array(n), deaths: new Int16Array(n), structures: new Int16Array(n), units: new Int16Array(n),
    monsters: new Int16Array(n), bosses: new Int16Array(n), earned: new Int32Array(n),
  };
}

/** [C127] Names of the stats arrays (fixed order: reset, hash, tests) */
export const SF_STAT_KEYS = Object.freeze(['kills', 'deaths', 'structures', 'units', 'monsters', 'bosses', 'earned']);

/** [C127] Round counters of the match (sim.steelfront.stats) or null - a network mirror has them all 0 (host only) */
export const steelfrontStats = (sim) => sim.steelfront?.stats ?? null;

/** Sets up the state (ArenaSim constructor, match.steelfront, after createReinforce) */
export function createSteelfront(sim) {
  const W = sim.world.steelfront;
  const list = W.structures.map((s) => createStructure(s, W.types[s.kind]));
  // round 2: main buildings remember per mech the tick of the last SF_PROTECTED (throttle; not hashed: events only)
  for (const s of list) if (s.kind === SF_KIND.CORE) s.noticeTick = new Int32Array(sim.mechs.length).fill(NONE);
  const tower = W.types[SF_KIND.TOWER];
  sim.steelfront = {
    world: W,
    list,
    noticeTicks: Math.max(1, ticksOf(sim, W.protectedNoticeSeconds)),
    money: new Int32Array(sim.mechs.length),
    towerRange: largestRange(sim.world) * tower.rangeShare,
    exposed: new Uint8Array(SF_TEAMS),
    stats: createStats(sim.mechs.length),   // [C127]
  };
  // the respawn of the mode (reinforce.js: unlimited reinforcements): delay / protection from data/steelfront.json
  const r = sim.reinforce;
  if (r) {
    r.rules = { ...r.rules, respawnDelay: W.respawn.delay, protect: W.respawn.protect };
    r.delayTicks = ticksOf(sim, W.respawn.delay);
  }
  // a shot whose life (= its reduced range) ran out sends SHOT_SPENT: the view drops it to the ground
  sim.projectiles.spentEvents = true;
}

/** Round start: every structure whole and standing, cores protected, money = money.start */
export function resetSteelfront(sim) {
  const S = sim.steelfront;
  const list = S.list;
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    s.hp = s.maxHp;
    s.alive = true;
    setStructureBox(s, true);   // [C140]
    s.fireTimer = s.type.firstShotDelay;
    s.target = NONE;
    s.aimYaw = s.yaw;
    s.lastHitBy = NONE;
    s.hitTick = -1;
    if (s.noticeTick) s.noticeTick.fill(NONE);
  }
  S.exposed.fill(0);
  S.money.fill(S.world.money.start);
  resetGrowth(sim);   // [C145] every mech x1, shield timers 0 (no-op before createShop set the rules up)
  resetAssist(sim);   // [C148] nobody hit anybody; [C148 r2] the store is created here (never in a tick)
  for (let k = 0; k < SF_STAT_KEYS.length; k++) S.stats[SF_STAT_KEYS[k]].fill(0);   // [C127]
}

// ---------------------------------------------------------------------------------------------------------------- hits

/** Structure index of an obstacle box (raycast hit.index into world.arena.obstacles), -1 = a static obstacle */
export function structureOfBox(sim, index) {
  const o = sim.world.arena.obstacles[index];
  return o && o.sf !== undefined ? o.sf : NONE;
}

/** Does team `team`'s main building take damage (a generator of the team fell)? */
export const coreExposed = (sim, team) => (sim.steelfront ? sim.steelfront.exposed[team] === 1 : false);

/**
 * A shot / blow / beam tick of mech `owner` hits structure si (ArenaSim.resolveHit). Returns true when the structure took
 * the damage. Nothing happens to a destroyed structure (rubble), from its own team, from owner < 0 (towers / turrets),
 * after the match was decided; a protected core sends SF_PROTECTED.
 */
export function hitStructure(sim, si, damage, owner, x, y, z) {
  const S = sim.steelfront;
  const s = S.list[si];
  if (!s || !s.alive || owner < 0 || !(damage > 0) || sim.winnerTeam >= 0) return false;
  const m = sim.mechs[owner];
  if (!m || m.team === s.team) return false;
  if (s.kind === SF_KIND.CORE && S.exposed[s.team] !== 1) {
    // round 2: at most once per protectedNoticeTicks per shooter (s.noticeTick: last tick it was sent to mech owner)
    if (s.noticeTick && (s.noticeTick[owner] < 0 || sim.tick - s.noticeTick[owner] >= S.noticeTicks)) {
      s.noticeTick[owner] = sim.tick;
      const e = sim.events.push(EV.SF_PROTECTED, si, 0, 0, x, y, z);
      if (e) e.d = owner;
    }
    return false;
  }
  return damageStructure(sim, s, damage, owner, x, y, z);
}

/**
 * [C124] A Steelfront wave unit's shot (team `team`, damage of its weapon) hits obstacle box `boxIndex`
 * (ArenaSim.onProjectileHit; the shot's weapon carries sfUnit): a standing structure of the other team takes damage x
 * its type.unitDamageShare (owner -1: no last-hit bonus, the team money still pays). A protected main building, rubble,
 * the own team and a decided match: nothing (no SF_PROTECTED - that notice is for mechs). True = it took the damage.
 */
export function unitHitStructure(sim, boxIndex, damage, team, x, y, z) {
  const S = sim.steelfront;
  const si = structureOfBox(sim, boxIndex);
  const s = si >= 0 ? S.list[si] : null;
  if (!s || !s.alive || s.team === team || !(damage > 0) || sim.winnerTeam >= 0) return false;
  if (s.kind === SF_KIND.CORE && S.exposed[s.team] !== 1) return false;
  const dmg = damage * s.type.unitDamageShare;
  if (!(dmg > 0)) return false;
  return damageStructure(sim, s, dmg, NONE, x, y, z);
}

/**
 * Damage to structure s by mech `owner` (>= 0; -1 = a wave unit, [C124] unitHitStructure - its share already applied).
 * Always the full amount (no armour, no falloff); destroyed at 0 HP.
 */
export function damageStructure(sim, s, damage, owner, x, y, z) {
  const taken = damage < s.hp ? damage : s.hp;
  s.hp -= taken;
  s.lastHitBy = owner;
  s.hitTick = sim.tick;
  const e = sim.events.push(EV.SF_HIT, s.index, s.kind, taken, x, y, z);
  if (e) { e.d = owner; e.u = Math.floor(s.hp); }
  if (s.hp <= EPS) destroyStructure(sim, s);
  return true;
}

/** s falls: rubble box, SF_DESTROYED, money (tower / generator), the core exposed (generator), the match (core) */
function destroyStructure(sim, s) {
  const S = sim.steelfront;
  s.hp = 0;
  s.alive = false;
  setStructureBox(s, false);   // [C140] passable rubble
  s.target = NONE;
  const e = sim.events.push(EV.SF_DESTROYED, s.index, s.team, s.kind, s.x, s.type.h / 2, s.z);
  if (e) e.d = s.lastHitBy;
  // [C127] the mech of the last damaging hit destroyed it (a wave unit's last hit = owner -1: nobody's)
  if (s.lastHitBy >= 0 && s.lastHitBy < S.stats.structures.length) S.stats.structures[s.lastHitBy]++;
  if (s.kind === SF_KIND.TOWER) awardKill(sim, KILL.TOWER, s.team, s.lastHitBy, s.x, s.z, s.index);
  else if (s.kind === SF_KIND.GENERATOR) {
    awardKill(sim, KILL.GENERATOR, s.team, s.lastHitBy, s.x, s.z, s.index);
    if (S.exposed[s.team] !== 1) {
      S.exposed[s.team] = 1;
      sim.events.push(EV.SF_CORE_EXPOSED, s.team, coreOf(sim, s.team));
    }
  } else if (s.kind === SF_KIND.CORE && sim.winnerTeam < 0) {
    sim.decide(otherTeam(s.team));
  }
}

/** Index of team t's main building (-1 none) */
export function coreOf(sim, t) {
  const list = sim.steelfront.list;
  for (let i = 0; i < list.length; i++) if (list[i].kind === SF_KIND.CORE && list[i].team === t) return i;
  return NONE;
}

// ---------------------------------------------------------------------------------------------------------------- money

/** Adds `amount` to mech i's money (MONEY event); nothing for 0. [C127] kind = the KILL kind that paid (event u = kind + 1) */
function pay(sim, i, amount, reason, ref, x, z, kind) {
  if (!(amount > 0)) return;
  sim.steelfront.money[i] += amount;
  sim.steelfront.stats.earned[i] += amount;   // [C127]
  const e = sim.events.push(EV.MONEY, i, reason, amount, x, 0, z);
  if (e) { e.d = ref; e.u = kind + 1; }
}

/**
 * Money for a kill. kind = KILL.*, victimTeam = the destroyed body's team (-1 = neutral: a jungle monster), killer =
 * mech index (-1 = a tower / unit / nobody), (x, z) = where, ref = victim mech / structure index (event d).
 * MECH / UNIT / MONSTER: the killer kill money, every other living mech of its team within nearbyRadius the nearby money
 * (a kill without a killer mech: the nearby money for the team opposite the victim - none for a neutral victim).
 * TOWER / GENERATOR: every mech of the attacking team (= the other team) the team money, the killer the last hit bonus.
 * [C125] BOSS (a jungle boss, victimTeam -1): every mech of the killer's team the team money, the killer the last hit
 * bonus (no killer mech: nothing). ownAmount / nearAmount (>= 0) replace the data amounts: the kill / nearby money of a
 * jungle camp's difficulty (MONSTER), the bossTeam / bossLastHit of its tier (BOSS; required there).
 * Death never costs money.
 */
export function awardKill(sim, kind, victimTeam, killer, x, z, ref = NONE, ownAmount = NONE, nearAmount = NONE,
  assistSlot = NONE) {
  const S = sim.steelfront;
  if (!S || sim.winnerTeam >= 0) return;
  const M = S.world.money;
  const mechs = sim.mechs;
  const k = killer >= 0 && killer < mechs.length ? mechs[killer] : null;
  if (kind === KILL.TOWER || kind === KILL.GENERATOR || kind === KILL.BOSS) {
    const team = victimTeam >= 0 ? otherTeam(victimTeam) : (k ? k.team : NONE);
    const all = ownAmount >= 0 ? ownAmount : kind === KILL.TOWER ? M.towerTeam : kind === KILL.GENERATOR ? M.generatorTeam : 0;
    const last = nearAmount >= 0 ? nearAmount : kind === KILL.TOWER ? M.towerLastHit : kind === KILL.GENERATOR ? M.generatorLastHit : 0;
    for (let i = 0; i < mechs.length; i++) if (mechs[i].team === team) pay(sim, i, all, MONEY_REASON.TEAM, ref, x, z, kind);
    if (k && k.team === team) pay(sim, killer, last, MONEY_REASON.LAST_HIT, ref, x, z, kind);
    if (kind === KILL.BOSS && k) S.stats.bosses[killer]++;   // [C127] (tower / generator: destroyStructure counts)
    return;
  }
  const own = ownAmount >= 0 ? ownAmount : kind === KILL.MECH ? M.mechKill : kind === KILL.UNIT ? M.unitKill : M.monsterKill;
  const near = nearAmount >= 0 ? nearAmount : kind === KILL.MECH ? M.mechNearby : kind === KILL.UNIT ? M.unitNearby : M.monsterNearby;
  const team = k ? k.team : (victimTeam >= 0 ? otherTeam(victimTeam) : NONE);
  const body = assistBody(sim, kind, assistSlot);   // [C148]
  if (team < 0 || (k && k.team === victimTeam)) {
    if (body >= 0) clearBody(sim, body);   // [C148 r2] nobody paid: its attackers are forgotten all the same (next life)
    return;
  }
  if (k) {
    pay(sim, killer, own, MONEY_REASON.KILL, ref, x, z, kind);
    // [C127] counters of the killer (an enemy / neutral victim: checked above)
    const st = S.stats;
    if (kind === KILL.MECH) st.kills[killer]++;
    else if (kind === KILL.UNIT) st.units[killer]++;
    else if (kind === KILL.MONSTER) st.monsters[killer]++;
  }
  // [C148] assists: the killer's team mates that damaged the victim within assistSeconds, at any distance (marks)
  const marked = body >= 0 ? markAssisters(sim, body, assistTicks(sim, M, kind), killer, team) : 0;
  const assist = assistAmount(M, own, near);
  const A = S.assist;
  const r2 = M.nearbyRadius * M.nearbyRadius;
  for (let i = 0; i < mechs.length; i++) {
    const o = mechs[i];
    if (i === killer || o.team !== team) continue;
    const helped = marked > 0 && A.mark[i] === 1;
    if (helped) A.mark[i] = 0;
    const dx = o.x - x, dz = o.z - z;
    const close = o.alive && dx * dx + dz * dz <= r2;
    // one payment per mech and kill: the assist (any distance, alive or not) or nearby, the higher
    if (helped && assist >= near) pay(sim, i, assist, MONEY_REASON.ASSIST, ref, x, z, kind);
    else if (close) pay(sim, i, near, MONEY_REASON.NEARBY, ref, x, z, kind);
    else if (helped) pay(sim, i, assist, MONEY_REASON.ASSIST, ref, x, z, kind);
  }
  if (body >= 0) clearBody(sim, body);
}

/**
 * [C148] Assist money of a kill: max(nearby, round(kill x assistShare)), below the kill money (user: an own kill always
 * pays more); 0 without a share
 */
export function assistAmount(M, own, near) {
  if (!(M.assistShare > 0)) return 0;
  const a = Math.round(own * M.assistShare);
  const v = a > near ? a : near;
  // [C148 r2] kill > assist enforced even with bad data (nearby >= kill): then the assist falls below the nearby money
  return v < own ? v : Math.max(0, own - 1);
}

/** [C148] Assist window of a kill kind in ticks (money.assistSeconds) */
function assistTicks(sim, M, kind) {
  const s = kind === KILL.MECH ? M.assistMechSeconds : kind === KILL.UNIT ? M.assistUnitSeconds : M.assistMonsterSeconds;
  return Math.round(s * sim.hz);
}

/**
 * [C148] Assist body of a kill: the victim mech (assistSlot = its index), a camp monster (assistSlot = its pool slot) or a
 * wave tank ([C148 r2] assistSlot = its vehicle pool index, vehicles.js damageVehicle); -1 = none
 */
function assistBody(sim, kind, assistSlot) {
  if (kind === KILL.MECH) return assistBodyOf(sim, BODY.MECH, assistSlot);
  if (kind === KILL.MONSTER) return assistBodyOf(sim, BODY.MONSTER, assistSlot);
  if (kind === KILL.UNIT) return assistBodyOf(sim, BODY.VEHICLE, assistSlot);
  return NONE;
}

// ---------------------------------------------------------------------------------------------------------------- towers

/**
 * [C123 round 2] The tower's muzzle toward (tx, tz): muzzleHeight over its box top, pushed horizontally past the box's
 * corner (hypot(hw, hd) + MUZZLE_EDGE) in the target's direction - a segment from the box centre would first hit the
 * tower's own box for any body closer than ~13 m (under the roof edge). Writes out.mx / my / mz.
 */
function muzzleToward(s, tx, tz, out) {
  const dx = tx - s.x, dz = tz - s.z;
  const d = Math.sqrt(dx * dx + dz * dz);
  const r = Math.sqrt(s.hw * s.hw + s.hd * s.hd) + MUZZLE_EDGE;
  out.mx = d > EPS ? s.x + (dx / d) * r : s.x;
  out.mz = d > EPS ? s.z + (dz / d) * r : s.z;
  out.my = s.type.h + s.type.muzzleHeight;
}

/**
 * Bodies a tower may shoot, nearest first wins: enemy mechs (alive, not riding a lift) and - block C124 - the living wave
 * tanks of the other team (sim.vehicles: the wave pool in this mode). Writes the nearest with a free line into out
 * { ref (mech index, or -2 - vehicle index for a vehicle), x, y, z (aim point), vx, vz (velocity m/s), mx, my, mz (its
 * muzzle: muzzleToward) }; false = none.
 */
function nearestTarget(sim, s, range, out) {
  const r2 = range * range;
  const arena = sim.world.arena;
  let best = r2;
  let found = false;
  const mechs = sim.mechs;
  for (let i = 0; i < mechs.length; i++) {
    const o = mechs[i];
    if (!o.alive || o.team === s.team || o.arriving > 0) continue;
    const dx = o.x - s.x, dz = o.z - s.z;
    const d = dx * dx + dz * dz;
    if (d > best) continue;
    const ty = o.def.aimY + groundAt(arena, o.x, o.z) + o.alt;
    muzzleToward(s, o.x, o.z, mz);
    // a free line: the first body the segment meets is an enemy (a barrier / wall / obstacle in between hides it)
    if (!castSegment(sim, mz.mx, mz.my, mz.mz, o.x, ty, o.z, s.team, hit) || hit.surface !== SURFACE.MECH) continue;
    best = d; found = true;
    out.ref = i; out.x = o.x; out.y = ty; out.z = o.z;
    out.vx = (o.x - o.prevX) * sim.hz; out.vz = (o.z - o.prevZ) * sim.hz;
    out.mx = mz.mx; out.my = mz.my; out.mz = mz.mz;
  }
  const vs = sim.vehicles;   // block C124: the wave tanks of the lanes (null = a map / data without waves)
  if (vs) {
    for (let i = 0; i < vs.list.length; i++) {
      const v = vs.list[i];
      if (!v.alive || v.offstage || v.team === s.team) continue;
      const dx = v.x - s.x, dz = v.z - s.z;
      const d = dx * dx + dz * dz;
      if (d > best) continue;
      const ty = v.y + v.def.aimY;
      muzzleToward(s, v.x, v.z, mz);
      if (!castSegment(sim, mz.mx, mz.my, mz.mz, v.x, ty, v.z, s.team, hit) || hit.surface !== SURFACE.VEHICLE) continue;
      best = d; found = true;
      // [C124] a wave tank: led like a mech (its motion of the last tick)
      out.ref = -2 - i; out.x = v.x; out.y = ty; out.z = v.z; out.vx = (v.x - v.prevX) * sim.hz; out.vz = (v.z - v.prevZ) * sim.hz;
      out.mx = mz.mx; out.my = mz.my; out.mz = mz.mz;
    }
  }
  return found;
}

const aim = { ref: NONE, x: 0, y: 0, z: 0, vx: 0, vz: 0, mx: 0, my: 0, mz: 0 };
const mz = { mx: 0, my: 0, mz: 0 };   // scratch muzzle of nearestTarget

/** One tower: look for the nearest target when ready, fire one projectile at it (lead x type.lead) */
function stepTower(sim, s, dt) {
  if (s.fireTimer > 0) { s.fireTimer -= dt; if (s.fireTimer > EPS) return; }
  const t = s.type;
  const range = sim.steelfront.towerRange;
  if (!(range > 0) || !(t.projectileSpeed > 0) || !nearestTarget(sim, s, range, aim)) {
    s.target = NONE;
    s.fireTimer = t.retargetSeconds;
    return;
  }
  const mx = aim.mx, my = aim.my, mzz = aim.mz;
  let ax = aim.x, az = aim.z;
  if (t.lead > 0) {
    const dx = ax - mx, dz = az - mzz;
    const flight = Math.sqrt(dx * dx + dz * dz) / t.projectileSpeed;
    ax += aim.vx * flight * t.lead;
    az += aim.vz * flight * t.lead;
  }
  let dx = ax - mx, dy = aim.y - my, dz = az - mzz;
  const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
  if (len < EPS) { s.fireTimer = t.retargetSeconds; return; }
  dx /= len; dy /= len; dz /= len;
  const v = t.projectileSpeed;
  // [C123 round 2] life covers the 3D flight to the (led) aim point too: a target at the range edge is still reached
  const life = (len > range ? len : range) / v;
  const p = sim.projectiles.spawn(mx, my, mzz, dx * v, dy * v, dz * v, life, s.team, NONE, t.damage, WEAPON_KIND.projectile);
  if (p) p.dmgKind = 0;   // physical (abilities.js DAMAGE_KIND)
  s.target = aim.ref;
  s.aimYaw = Math.atan2(-dx, -dz);
  s.fireTimer = t.interval;
  const e = sim.events.push(EV.SF_FIRE, s.index, aim.ref >= 0 ? aim.ref : NONE, range, mx, my, mzz);
  if (e) { e.u = ax; e.v = az; }
}

/**
 * [C148] A wave tank spawned this tick (EV.VEHICLE_SPAWN, a = its pool slot, reused by the next wave) starts with no
 * attackers (a tank that left without a paid kill kept its marks). Its hits are noted in vehicles.js damageVehicle.
 */
function clearSpawnedVehicles(sim) {
  if (!sim.vehicles) return;
  const ev = sim.events;
  for (let k = 0; k < ev.count; k++) {
    const e = ev.list[k];
    if (e.type === EV.VEHICLE_SPAWN) clearBody(sim, assistBodyOf(sim, BODY.VEHICLE, e.a));
  }
}

/**
 * One tick (ArenaSim, after the projectiles and abilities, before reinforce.js): money for every mech destroyed this tick
 * (mech.deathTick === sim.tick, killer = mech.killer), then the towers. Nothing after the match was decided.
 */
export function stepSteelfront(sim, dt) {
  if (sim.winnerTeam >= 0) return;
  const mechs = sim.mechs;
  for (let i = 0; i < mechs.length; i++) {
    const m = mechs[i];
    if (!m.alive && m.deathTick === sim.tick) {
      sim.steelfront.stats.deaths[i]++;   // [C127]
      // [C125 review] destroyed by a jungle monster: nobody is paid (coordinator 2026-12-16), the death still counts
      if (m.killer !== KILLER_MONSTER) awardKill(sim, KILL.MECH, m.team, m.killer ?? NONE, m.x, m.z, i, NONE, NONE, i);
      else clearBody(sim, assistBodyOf(sim, BODY.MECH, i));   // [C148] its next life starts with no attackers
    }
  }
  clearSpawnedVehicles(sim);   // [C148]
  const list = sim.steelfront.list;
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    if (s.alive && s.kind === SF_KIND.TOWER) stepTower(sim, s, dt);
  }
  if (sim.shop) repairShop(sim, dt);   // [C126] the mechs standing in their assembly zones (after this tick's hits)
  stepGrowth(sim, dt);   // [C145] mech.growth from the match clock, recovery of arm shields not in use
}

// ---------------------------------------------------------------------------------------------------------------- reads

/** Standing structures of team t (lane = lane index, -1 = outside the lanes (the main building), -2 = all) - HUD / tests */
export function structuresStanding(sim, t, lane = -2) {
  const S = sim.steelfront;
  if (!S) return 0;
  let n = 0;
  for (let i = 0; i < S.list.length; i++) {
    const s = S.list[i];
    if (s.alive && s.team === t && (lane === -2 || s.lane === lane)) n++;
  }
  return n;
}

/** Money of mech i (-1 = not a Steelfront match) */
export const moneyOf = (sim, i) => (sim.steelfront && i >= 0 && i < sim.steelfront.money.length ? sim.steelfront.money[i] : -1);

/** Structure body of a MechBrain reference (ref - SF_REF), null = none */
export function structureBody(sim, k) {
  const S = sim.steelfront;
  return S && k >= 0 && k < S.list.length ? S.list[k] : null;
}

// ---------------------------------------------------------------------------------------------------------------- network / hash

/**
 * Network mirror (NetMirror): the host's Steelfront section of a decoded snapshot (protocol.js readSteelfront):
 * structure HP / alive (boxes up / rubble), exposed cores, tower targets, money per mech.
 */
export function mirrorSteelfront(sim, d) {
  const S = sim.steelfront;
  if (!S || !d.present) return;
  const n = Math.min(S.list.length, d.count);
  for (let i = 0; i < n; i++) {
    const s = S.list[i];
    const alive = d.alive[i] === 1;
    if (s.hp !== d.hp[i] && d.hp[i] < s.hp) s.hitTick = sim.tick;
    s.hp = d.hp[i];
    s.alive = alive;
    setStructureBox(s, alive);   // [C140]
    s.target = d.target[i];
    s.aimYaw = d.aimYaw[i];
  }
  for (let t = 0; t < SF_TEAMS; t++) S.exposed[t] = (d.exposedMask >> t) & 1;
  const m = Math.min(S.money.length, d.mechCount);
  for (let i = 0; i < m; i++) S.money[i] = d.money[i];
}

/** State hash part (ArenaSim.stateHash; only Steelfront matches) */
export function hashSteelfront(sim, add) {
  const S = sim.steelfront;
  for (let i = 0; i < S.list.length; i++) {
    const s = S.list[i];
    add(s.hp); add(s.alive ? 1 : 0); add(s.fireTimer); add(s.target); add(s.lastHitBy); add(s.aimYaw);
  }
  for (let t = 0; t < SF_TEAMS; t++) add(S.exposed[t]);
  for (let i = 0; i < S.money.length; i++) add(S.money[i]);
  for (let k = 0; k < SF_STAT_KEYS.length; k++) {   // [C127] round counters
    const a = S.stats[SF_STAT_KEYS[k]];
    for (let i = 0; i < a.length; i++) add(a[i]);
  }
  if (sim.shop) hashShop(sim, add);   // [C126] zones, loadouts, inventory, mounting
  hashGrowth(sim, add);   // [C145] arm shield recovery timers
  hashAssist(sim, add);   // [C148] remembered attackers
}
