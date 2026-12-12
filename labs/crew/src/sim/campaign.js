// STEEL MEN: Crew - campaign mission in the simulation (block C92, mode with format 'campaign'): runs the plan of
// campaignPlan.js (match.campaign) - objectives, triggers, groups that spawn, the player's start conditions, the mission's
// win / loss. Called by ArenaSim when match.campaign is set:
//   createCampaign(sim)        once (constructor, before the brains): unit flags, sight range of the variant, state below
//   resetCampaign(sim)         round start (after the mechs / brains were reset): hidden groups, start conditions, objectives
//   stepCampaign(sim, dt)      end of every tick: objectives, triggers (spawns, radio, next objectives), win / loss
//   hashCampaign(sim, add)     state hash part
// Pure simulation: deterministic (no rng needed - the choices were rolled by the campaign), no allocation per tick, no
// three.js / DOM. Every mech of the mission exists from the start (match.mechs = the player + every unit of every group):
// a group spawned by a trigger waits "offstage" (alive false, deathTick -1, mech.offstage: no collision, no target, the
// view hides it - reinforce.js mechShown) until its spawn action puts it on its points (resetMech, MECH_RESPAWN).
//
// sim.campaign = {
//   plan,                  // match.campaign (campaignPlan.js)
//   obj[i], objTime[i],    // OBJ_STATE of objective i, s it has been active (survive / defend count it)
//   objZone[i],            // defend a zone: s an enemy stood inside it
//   objHp[i],              // [C97] raid: integrity left of the objective's zone (starts at objective.hp)
//   search[k],             // [C99] s the player stayed in search zone k (objective.areaBase + index in its areas)
//   trig[i], trigTime[i],  // TRIG_STATE of trigger i, s of its delay passed
//   spawned[g],            // 1 = group g is in the match (start group or spawned)
//   time,                  // s of the mission
//   reason,                // FAIL.* of a lost mission ('' = not lost)
//   out[], outCount,       // what happened this tick for the arena: references to the prepared notices below
//                          // ({ kind: 'radio', speaker, key, duration? } = the C93 radio event, { kind: 'objective', index,
//                          // id, state: 'active' | 'done' | 'failed', text }, { kind: 'end', success, reason })
// }

import { EV } from './events.js';
import { resetMech, clearCommand } from './mech.js';
import { resetEnergy } from './energy.js';
import { sumHp, updateMobility } from './damage.js';
import { refreshAbilities } from './abilities.js';
import { OBJ, TRIG, ACT, FAIL, PARLEY, PARLEY_FLAG, inZone } from './campaignPlan.js';   // [C98] PARLEY*
// [C94] the pedestrian: where the player is (on foot or mech 0), on foot from the start, the script's on-foot actions
import { createOnFoot, resetOnFoot, hashOnFoot, playerX, playerZ, playerDown } from './onFoot.js';
import { boardMech, exitMech, scriptBlast, scriptDestroy } from './onFootScript.js';
// [C95] vehicle groups (group.vehicle: units in sim.vehicles.list from group.first, vehicles.js)
import { hideVehicle, spawnVehicle } from './vehicles.js';
// [C98 follow-up] a withdrawing unit leaves only out of the player's sight
import { castSegment, createHit } from './raycast.js';
import { TEAM } from './world.js';
import { angleDiff, yawOf, DEG_TO_RAD } from './math.js';
// [C101] boss phases (shield / rage below HP thresholds, trigger bossPhase)
import { createBossState, resetBossState, stepBoss, bossPhaseReached, hashBoss } from './boss.js';

/** [C95] Unit k of group g: a mech (sim.mechs) or a vehicle (sim.vehicles.list); both have alive / x / z / team */
export const groupUnit = (sim, g, k) => (g.vehicle ? sim.vehicles.list[g.first + k] : sim.mechs[g.first + k]);
/** [C98] Out of the fight: destroyed, withdrawn (offstage again) or withdrawing (a group's retreat) */
export const unitOut = (u) => !u.alive || u.withdrawing === true;
/**
 * [C97] Shot down / destroyed: out and not offstage (an aircraft that flew off is offstage again - out, not shot down;
 * a unit not spawned yet is offstage too)
 */
export const unitShot = (u) => !u.alive && !u.offstage && u.withdrawing !== true;
/** [C98] Unit k of group g withdrew (started its retreat; it is never destroyed then) */
export const unitWithdrew = (sim, g, k) => !g.vehicle && sim.campaign.withdraw[g.first + k] >= 0;
const WITHDRAW_SLACK = 1 + 1e-9;   // [C98] the core stops exactly at its floor (minCoreShare): float slack of the test
// [C98 follow-up] scratch hit of playerSees: made on first use (no allocation per tick; not at module load, where an
// import cycle through raycast.js could leave createHit uninitialised)
let seeHit = null;

/** sim.campaign.obj[i] */
export const OBJ_STATE = Object.freeze({ IDLE: 0, ACTIVE: 1, DONE: 2, FAILED: 3 });
/** sim.campaign.trig[i] */
export const TRIG_STATE = Object.freeze({ WAIT: 0, DELAY: 1, FIRED: 2 });
/** Notice kinds of sim.campaign.out (the arena hands 'radio' to the C93 radio, the rest to the mission HUD) */
export const NOTICE = Object.freeze({ RADIO: 'radio', OBJECTIVE: 'objective', END: 'end' });

const STATE_NAMES = ['idle', 'active', 'done', 'failed'];
const FAIL_CODES = Object.values(FAIL);   // hash: index of the reason
const TEAM_ENEMY = 1;   // = world.js TEAM.HOSTILE (a defended zone fails by enemies of this team)

/** Sets up the state (ArenaSim constructor, before the brains are made: they keep world.difficulty) */
export function createCampaign(sim) {
  const plan = sim.match.campaign;
  // the units' fixed flags (sides.js, damage.js); every mech after the player belongs to a group in plan order
  for (let gi = 0; gi < plan.groups.length; gi++) {
    const g = plan.groups[gi];
    if (g.vehicle) continue;   // [C95] vehicles.js sets a vehicle's flags itself (createVehicles)
    for (let k = 0; k < g.count; k++) {
      const m = sim.mechs[g.first + k];
      if (!m) continue;
      m.campaignGroup = gi;
      m.invulnerable = g.protected;
      m.neutral = g.neutral;
      m.damageScale = g.damageScale;
      m.speedShare = g.speedShare ?? 1;   // [C99] MechBrain scales its throttle / strafe by it
      m.damageOut = g.damageOut ?? 1;     // [C99] damage.js damageMech scales this unit's hits by it
      m.followPlayer = g.follow && g.ai;   // [C92 QA] MechBrain: back to the player when no enemy is seen
      // [C98] retreat: the core keeps the threshold (never destroyed); MechBrain walks a withdrawing unit to its point
      if (g.retreat) {
        m.minCoreShare = g.retreat.hp;
        m.withdrawX = g.retreat.x;
        m.withdrawZ = g.retreat.z;
      }
      if (g.parley) m.minCoreShare = g.parley.at;   // [C98 parley] it begs at this share (lowered to ejectAt once refused)
    }
  }
  for (let i = 0; i < sim.mechs.length; i++) {   // [C98] the same fields on every mech of a mission (MechBrain reads them)
    const m = sim.mechs[i];
    m.withdrawing = false;
    m.parleying = false;   // [C98 parley] begging: MechBrain stands, never fires
    m.parleyHitBy = -1; m.parleyHitTick = -1;   // [C98 QA C100] the last hit while begging, before any shield (damage.js)
    m.holdFire = false;   // [C98 review] the player's weapons blocked by a parley (stepParley; mech.js / auxWeapons.js)
    if (m.withdrawX === undefined) { m.withdrawX = 0; m.withdrawZ = 0; }
  }
  if (plan.conditions.training) {   // training: hits on the player are weaker, its core never goes below the floor
    sim.player.damageScale = plan.rules.trainingDamageFactor;
    sim.player.minCoreShare = plan.rules.trainingCoreFloor;
  } else if (plan.levers) sim.player.damageScale = plan.levers.playerDamage;   // [C96] the difficulty's hits on the player
  // variant (night, storm): the AI sees less far (the look is the view's: ArenaView / Graphics)
  const d = sim.world.difficulty;
  if (d && plan.sightShare < 1) sim.world.difficulty = { ...d, sightRange: d.sightRange * plan.sightShare };
  const no = plan.objectives.length, nt = plan.triggers.length;
  const notes = plan.objectives.map((o, index) => STATE_NAMES.map((state) => Object.freeze({ kind: NOTICE.OBJECTIVE, index, id: o.id,
    state, text: o.text })));
  const ends = {};
  for (const reason of FAIL_CODES) ends[reason] = Object.freeze({ kind: NOTICE.END, success: reason === FAIL.NONE, reason });
  sim.campaign = {
    plan,
    obj: new Int8Array(no),
    objTime: new Float64Array(no),
    objZone: new Float64Array(no),
    objHp: new Float64Array(no),   // [C97] raid integrity left
    search: new Float64Array(plan.searchSlots ?? 0),   // [C99] s the player stayed in each search objective's zone
    trig: new Int8Array(nt),
    trigTime: new Float64Array(nt),
    spawned: new Uint8Array(plan.groups.length),
    withdraw: new Float64Array(sim.mechs.length).fill(-1),   // [C98] s mech i has withdrawn (-1 = it has not)
    // [C98 parley] per mech: PARLEY.* state, s in the current parley phase, tick the decision time began (hits after it count)
    parleyState: new Int8Array(sim.mechs.length),
    parleyTime: new Float64Array(sim.mechs.length),
    parleyFrom: new Float64Array(sim.mechs.length).fill(-1),
    team: Int16Array.from(plan.groups, (g) => g.team),   // [C100] current team of group g (side action; reset = the script's)
    time: 0,
    reason: FAIL.NONE,
    failText: null,   // [C99] own failure text of a lose action (i18n key) or null
    // per tick: at most every objective changes twice, every radio line, one end
    out: new Array(no * 2 + plan.radio.length + nt + 2).fill(null),
    outCount: 0,
    notes,
    ends,
  };
  createOnFoot(sim);   // [C94] sim.onFoot (inactive until the condition / an exitMech action)
  createBossState(sim);   // [C101] cs.bossPhase, mech.bossRage
}

/** Round start (ArenaSim.reset, after resetMech of every mech and the brains' reset) */
export function resetCampaign(sim) {
  const cs = sim.campaign;
  const plan = cs.plan;
  cs.obj.fill(OBJ_STATE.IDLE);
  cs.objTime.fill(0);
  cs.objZone.fill(0);
  cs.objHp.fill(0);   // [C97] set when a raid objective starts
  cs.search.fill(0);  // [C99]
  cs.trig.fill(TRIG_STATE.WAIT);
  cs.trigTime.fill(0);
  cs.spawned.fill(0);
  cs.withdraw.fill(-1);   // [C98]
  cs.parleyState.fill(PARLEY.NONE);   // [C98 parley]
  cs.parleyTime.fill(0);
  cs.parleyFrom.fill(-1);
  sim.player.holdFire = false;   // [C98 review]
  cs.time = 0;
  cs.reason = FAIL.NONE;
  cs.failText = null;   // [C99]
  cs.outCount = 0;
  for (let gi = 0; gi < plan.groups.length; gi++) {
    const g = plan.groups[gi];
    if (g.atStart) cs.spawned[gi] = 1;
    if (g.vehicle) {   // [C95] a vehicle group spawned by a trigger waits offstage
      if (!g.atStart) for (let k = 0; k < g.count; k++) hideVehicle(sim.vehicles.list[g.first + k]);
      continue;
    }
    for (let k = 0; k < g.count; k++) {
      const m = sim.mechs[g.first + k];
      if (!m) continue;
      m.withdrawing = false;            // [C98] a new round: back in the fight
      m.parleying = false;              // [C98 parley]
      if (g.parley) m.minCoreShare = g.parley.at;   // a refusal lowered it to ejectAt
      m.invulnerable = g.protected;
      m.offstage = !g.atStart;
      if (m.offstage) { m.alive = false; m.deathTick = -1; m.speed = 0; }
    }
  }
  for (let gi = 0; gi < plan.groups.length; gi++) {   // [C100] a side action of the last round is undone
    const g = plan.groups[gi];
    setGroupSide(sim, gi, g.team, g.neutral, g.follow);
  }
  resetBossState(sim);   // [C101] phase 0, the group's own shield, no rage
  applyStart(sim);
  resetOnFoot(sim);   // [C94] condition onFoot: the pedestrian at the player's point, mech 0 offstage
  for (let i = 0; i < plan.objectives.length; i++) {
    const o = plan.objectives[i];
    if (o.start && o.enabled) startObjective(sim, i);
  }
}

/**
 * The player's start conditions: damagedMech (part HP shares of the script, else rules.damagedPartShare), armDisabled
 * (the arm part of the script, else the first mount's: HP 0, its weapon stops this tick - mech.js)
 */
function applyStart(sim) {
  const plan = sim.campaign.plan;
  const c = plan.conditions;
  if (!c.damaged && !c.armDisabled) return;
  const p = sim.player;
  const def = p.def;
  if (c.damaged) {
    for (let i = 0; i < def.parts.length; i++) {
      const share = plan.start.partHp[def.parts[i].id] ?? plan.rules.damagedPartShare;
      p.partHp[i] = def.parts[i].hp * share;
    }
  }
  if (c.armDisabled) {
    let pi = def.parts.findIndex((part) => part.id === plan.start.armDisabled && part.role === 'arm');
    if (pi < 0 && def.mounts.length > 0) pi = def.mounts[0].part;
    if (pi >= 0) {
      p.partHp[pi] = 0;
      for (let i = 0; i < p.arms.length; i++) if (p.arms[i].mount.part === pi) p.arms[i].alive = false;
    }
  }
  sumHp(p);
  updateMobility(p, sim.world.damage);
  if (def.abilities.any) refreshAbilities(p);
}

/** Notice for the arena (a reference to a prepared object; full buffer = dropped, cannot happen with its size) */
function notify(cs, note) {
  if (cs.outCount < cs.out.length) cs.out[cs.outCount++] = note;
}

function startObjective(sim, i) {
  const cs = sim.campaign;
  if (cs.obj[i] !== OBJ_STATE.IDLE || !cs.plan.objectives[i].enabled) return;
  cs.obj[i] = OBJ_STATE.ACTIVE;
  cs.objTime[i] = 0;
  cs.objZone[i] = 0;
  cs.objHp[i] = cs.plan.objectives[i].hp ?? 0;   // [C97] raid: full integrity
  notify(cs, cs.notes[i][OBJ_STATE.ACTIVE]);
}

/** [C97] Shot-down units of objective i's groups, and how many could still be (flying + not spawned yet) - into _air */
const _air = { shot: 0, possible: 0, total: 0, flying: 0 };
function airTally(sim, o) {
  const cs = sim.campaign;
  _air.shot = 0; _air.possible = 0; _air.total = 0; _air.flying = 0;
  for (let n = 0; n < o.groups.length; n++) {
    const gi = o.groups[n];
    const g = cs.plan.groups[gi];
    _air.total += g.count;
    if (!cs.spawned[gi]) { _air.possible += g.count; continue; }
    for (let k = 0; k < g.count; k++) {
      const u = groupUnit(sim, g, k);
      if (unitShot(u)) { _air.shot++; _air.possible++; } else if (!unitOut(u)) { _air.possible++; _air.flying++; }
    }
  }
  return _air;
}

/**
 * [C97] A shot / bomb / crash of an aircraft (projectile p.air, ArenaSim.onProjectileHit) at hit: every active raid
 * objective whose zone it landed in (or within the blast's splash of) loses p.damage x integrityFactor of integrity.
 * Only the player's enemies' fire counts (an allied wreck does not hurt the defended object).
 */
export function raidHit(sim, p, hit) {
  const cs = sim.campaign;
  if (sim.result !== 0 || p.team !== TEAM_ENEMY || !(p.damage > 0)) return;
  const plan = cs.plan;
  const factor = sim.vehicles?.air ? sim.vehicles.air.integrityFactor : 1;
  for (let i = 0; i < cs.obj.length; i++) {
    if (cs.obj[i] !== OBJ_STATE.ACTIVE) continue;
    const o = plan.objectives[i];
    if (o.type !== OBJ.RAID) continue;
    const z = plan.zones[o.zone];
    const m = p.splash > 0 ? p.splash : 0;
    const dx = Math.abs(hit.x - z.x), dz = Math.abs(hit.z - z.z);
    const inside = z.circle ? dx * dx + dz * dz <= (z.r + m) * (z.r + m) : dx <= z.hw + m && dz <= z.hd + m;
    if (inside) cs.objHp[i] = Math.max(0, cs.objHp[i] - p.damage * factor);
  }
}

function finishObjective(sim, i, state) {
  const cs = sim.campaign;
  cs.obj[i] = state;
  notify(cs, cs.notes[i][state]);
  const o = cs.plan.objectives[i];
  if (state === OBJ_STATE.DONE) for (let k = 0; k < o.next.length; k++) startObjective(sim, o.next[k]);
  else if (!o.optional) endMission(sim, FAIL.OBJECTIVE);
}

/** Every unit of group gi destroyed (spawned and down; a group without units counts once it is in the match) */
export function groupDestroyed(sim, gi) {
  const cs = sim.campaign;
  const g = cs.plan.groups[gi];
  // [C98 QA C100] a group with no unit (count 0: its `if` / ifFlag off, an effect took them all) never comes: destroyed -
  // its spawn trigger may be switched off too (Z4 noquota with calm), so it must not wait for the spawn
  if (g.count === 0) return true;
  if (!cs.spawned[gi]) return false;
  for (let k = 0; k < g.count; k++) if (!unitOut(groupUnit(sim, g, k))) return false;   // [C98] withdrawn = out too
  return true;
}

/** Units of the groups of objective i: [destroyed, total] into out (HUD progress; no allocation) */
export function objectiveProgress(sim, i, out) {
  const cs = sim.campaign;
  const o = cs.plan.objectives[i];
  let down = 0, total = 0;
  for (let n = 0; n < o.groups.length; n++) {
    const gi = o.groups[n];
    const g = cs.plan.groups[gi];
    total += g.count;
    if (!cs.spawned[gi]) continue;
    for (let k = 0; k < g.count; k++) if (unitOut(groupUnit(sim, g, k))) down++;   // [C98] withdrawn = out too
  }
  out.done = down;
  out.total = total;
  out.seconds = o.seconds > 0 ? Math.max(0, o.seconds - cs.objTime[i]) : -1;
  out.hp = -1;   // [C97] raid: integrity share 0..1 (-1 = not a raid)
  out.blocked = false;   // [C99] search: an enemy near halts the progress
  if (o.type === OBJ.SEARCH) {   // [C99] zones done / all; hp = share of the zone the player stands in (-1 = none open)
    const cur = searchArea(sim, i);
    out.done = searchedCount(sim, i);
    out.total = o.areas.length;
    out.hp = cur >= 0 ? Math.min(1, cs.search[o.areaBase + cur] / o.seconds) : -1;
    out.blocked = cur >= 0 && searchContested(sim, o);
    return out;
  }
  if (o.type === OBJ.RAID) out.hp = o.hp > 0 ? cs.objHp[i] / o.hp : 0;
  if (o.type === OBJ.SHOOT_DOWN || o.type === OBJ.RAID) {   // [C97] shot down (flown off = not counted) of the goal
    const a = airTally(sim, o);
    out.done = a.shot;
    out.total = o.type === OBJ.SHOOT_DOWN && o.count > 0 ? o.count : a.total;
  }
  return out;
}

/**
 * Where objective i points (HUD / world marker): a zone's centre (r = its radius), else the nearest unit of its groups
 * still standing (r = 0). Returns false when it points nowhere (survive, every unit down / not spawned yet).
 */
export function objectiveMarker(sim, i, out) {
  const cs = sim.campaign;
  const o = cs.plan.objectives[i];
  if (o.type === OBJ.SEARCH) {   // [C99] the nearest zone not searched yet
    const px = playerX(sim), pz = playerZ(sim);
    let best = Infinity;
    for (let j = 0; j < o.areas.length; j++) {
      if (cs.search[o.areaBase + j] >= o.seconds) continue;
      const z = cs.plan.zones[o.areas[j]];
      const d = (z.x - px) * (z.x - px) + (z.z - pz) * (z.z - pz);
      if (d < best) { best = d; out.x = z.x; out.z = z.z; out.r = z.r; }
    }
    return best < Infinity;
  }
  if (o.zone >= 0 && o.type !== OBJ.DESTROY && o.type !== OBJ.BOSS) {
    const z = cs.plan.zones[o.zone];
    out.x = z.x; out.z = z.z; out.r = z.r;
    return true;
  }
  const px = playerX(sim), pz = playerZ(sim);   // [C94] the pedestrian while on foot
  let best = Infinity;
  for (let n = 0; n < o.groups.length; n++) {
    const gi = o.groups[n];
    if (!cs.spawned[gi]) continue;
    const g = cs.plan.groups[gi];
    for (let k = 0; k < g.count; k++) {
      const m = groupUnit(sim, g, k);
      if (unitOut(m)) continue;   // [C98] a withdrawing unit is no target any more
      const d = (m.x - px) * (m.x - px) + (m.z - pz) * (m.z - pz);
      if (d < best) { best = d; out.x = m.x; out.z = m.z; out.r = 0; }
    }
  }
  return best < Infinity;
}

/** The objective the HUD shows: the first active required one, else the first active one; -1 = none */
export function focusObjective(sim) {
  const cs = sim.campaign;
  let any = -1;
  for (let i = 0; i < cs.obj.length; i++) {
    if (cs.obj[i] !== OBJ_STATE.ACTIVE) continue;
    if (!cs.plan.objectives[i].optional) return i;
    if (any < 0) any = i;
  }
  return any;
}

/** s left of the mission's time limit, -1 = none */
export function missionTimeLeft(sim) {
  const lim = sim.campaign.plan.timeLimit;
  return lim > 0 ? Math.max(0, lim - sim.campaign.time) : -1;
}

/**
 * [C100] Every unit of group gi (mechs and vehicles, spawned or still offstage) on team `team` (neutral: a neutral band's
 * team, sides.js), allies following the player when `follow` (and the group has AI). The brains re-pick their targets at
 * their next perception (MechBrain drops a target that became a team mate; vehicles.js checks the team at every choice).
 */
function setGroupSide(sim, gi, team, neutral, follow) {
  const cs = sim.campaign;
  const g = cs.plan.groups[gi];
  cs.team[gi] = team;
  for (let k = 0; k < g.count; k++) {
    const u = groupUnit(sim, g, k);
    if (!u) continue;
    u.team = team;
    u.neutral = neutral;
    if (!g.vehicle) u.followPlayer = follow && g.ai;
  }
}

/** Puts group gi on its points (spawn action; once) */
function spawnGroup(sim, gi) {
  const cs = sim.campaign;
  if (cs.spawned[gi]) return;
  cs.spawned[gi] = 1;
  const g = cs.plan.groups[gi];
  if (g.vehicle) {   // [C95] onto its points, whole (EV.VEHICLE_SPAWN)
    for (let k = 0; k < g.count; k++) spawnVehicle(sim, sim.vehicles.list[g.first + k]);
    return;
  }
  for (let k = 0; k < g.count; k++) {
    const idx = g.first + k;
    const m = sim.mechs[idx];
    m.offstage = false;
    resetMech(m);
    resetEnergy(sim, m);
    clearCommand(sim.commands[idx]);
    sim.brains[idx]?.reset(sim);
    const e = sim.events.push(EV.MECH_RESPAWN, idx, 0, 0, m.x, 0, m.z);
    if (e) e.d = -1;
  }
}

/** The mission ends (win: reason FAIL.NONE); the round is decided at once, the mode's roundEndDelay runs */
function endMission(sim, reason, note = null) {
  const cs = sim.campaign;
  if (sim.result !== 0) return;   // RESULT.NONE (match.js; not imported: no cycle through ArenaSim)
  cs.reason = reason;
  cs.failText = note ? note.text : null;   // [C99] a lose action's own failure text (i18n key; null = campaign.fail.<reason>)
  notify(cs, note ?? cs.ends[reason] ?? cs.ends[FAIL.SCRIPT]);
  sim.decide(reason === FAIL.NONE ? sim.player.team : TEAM_ENEMY);
}

/** [C99] Index (into objective i's areas) of the search zone the player stands in and has not finished; -1 = none */
export function searchArea(sim, i) {
  const cs = sim.campaign;
  const o = cs.plan.objectives[i];
  if (o.type !== OBJ.SEARCH || playerDown(sim)) return -1;
  const px = playerX(sim), pz = playerZ(sim);
  for (let j = 0; j < o.areas.length; j++) {
    if (cs.search[o.areaBase + j] < o.seconds && inZone(cs.plan.zones[o.areas[j]], px, pz)) return j;
  }
  return -1;
}

/** [C99] Zones of search objective i done */
export function searchedCount(sim, i) {
  const cs = sim.campaign;
  const o = cs.plan.objectives[i];
  let n = 0;
  for (let j = 0; j < o.areas.length; j++) if (cs.search[o.areaBase + j] >= o.seconds) n++;
  return n;
}

/** [C99] A living enemy (mech, or ground vehicle) within the search objective's contested distance of the player */
function searchContested(sim, o) {
  if (!(o.contested > 0)) return false;
  const px = playerX(sim), pz = playerZ(sim);
  const r2 = o.contested * o.contested;
  for (let k = 1; k < sim.mechs.length; k++) {
    const m = sim.mechs[k];
    if (m.alive && m.team === TEAM_ENEMY && m.withdrawing !== true && (m.x - px) * (m.x - px) + (m.z - pz) * (m.z - pz) <= r2) return true;
  }
  const vl = sim.vehicles ? sim.vehicles.list : null;
  for (let k = 0; vl && k < vl.length; k++) {
    const v = vl[k];
    if (v.alive && !v.air && v.team === TEAM_ENEMY && (v.x - px) * (v.x - px) + (v.z - pz) * (v.z - pz) <= r2) return true;
  }
  return false;
}

/** One objective's check (active) */
function stepObjective(sim, i, dt) {
  const cs = sim.campaign;
  const plan = cs.plan;
  const o = plan.objectives[i];
  cs.objTime[i] += dt;
  switch (o.type) {
    case OBJ.REACH:   // [C94] the pedestrian while on foot
      if (!playerDown(sim) && inZone(plan.zones[o.zone], playerX(sim), playerZ(sim))) finishObjective(sim, i, OBJ_STATE.DONE);
      break;
    case OBJ.DESTROY:
    case OBJ.BOSS: {
      for (let n = 0; n < o.groups.length; n++) if (!groupDestroyed(sim, o.groups[n])) return;
      finishObjective(sim, i, OBJ_STATE.DONE);
      break;
    }
    case OBJ.SURVIVE:
      if (cs.objTime[i] >= o.seconds) finishObjective(sim, i, OBJ_STATE.DONE);
      break;
    case OBJ.DEFEND: {
      // a defended unit down = failed
      for (let n = 0; n < o.groups.length; n++) {
        const gi = o.groups[n];
        if (!cs.spawned[gi]) continue;
        const g = plan.groups[gi];
        // [C98] a unit that withdrew (retreat) is not lost
        for (let k = 0; k < g.count; k++) {
          if (!groupUnit(sim, g, k).alive && !unitWithdrew(sim, g, k)) { finishObjective(sim, i, OBJ_STATE.FAILED); return; }
        }
      }
      // a defended zone: an enemy standing in it long enough = failed
      if (o.zone >= 0 && plan.rules.zoneEnemySeconds > 0) {
        const z = plan.zones[o.zone];
        let inside = false;
        for (let k = 0; k < sim.mechs.length && !inside; k++) {
          const m = sim.mechs[k];
          inside = m.alive && m.team === TEAM_ENEMY && inZone(z, m.x, m.z);
        }
        const vl = sim.vehicles ? sim.vehicles.list : null;   // [C95] enemy vehicles count too
        // [C97] not an aircraft flying over it (a raid objective counts what aircraft drop instead)
        for (let k = 0; vl && k < vl.length && !inside; k++) inside = vl[k].alive && !vl[k].air && vl[k].team === TEAM_ENEMY && inZone(z, vl[k].x, vl[k].z);
        if (inside) cs.objZone[i] += dt;
        if (cs.objZone[i] >= plan.rules.zoneEnemySeconds) { finishObjective(sim, i, OBJ_STATE.FAILED); return; }
      }
      if (cs.objTime[i] >= o.seconds) finishObjective(sim, i, OBJ_STATE.DONE);
      break;
    }
    case OBJ.ESCORT: {   // [C95] convoys: every unit still standing in the zone = done; `losses` down (0: all) = failed
      let alive = 0, inside = 0, lost = 0, spawned = false;
      for (let n = 0; n < o.groups.length; n++) {
        const gi = o.groups[n];
        if (!cs.spawned[gi]) continue;
        spawned = true;
        const g = plan.groups[gi];
        for (let k = 0; k < g.count; k++) {
          const m = groupUnit(sim, g, k);
          if (!m.alive) { lost++; continue; }
          alive++;
          if (inZone(plan.zones[o.zone], m.x, m.z)) inside++;
        }
      }
      if (spawned && (alive === 0 || (o.losses > 0 && lost >= o.losses))) finishObjective(sim, i, OBJ_STATE.FAILED);
      else if (alive > 0 && inside === alive) finishObjective(sim, i, OBJ_STATE.DONE);
      break;
    }
    case OBJ.RAID: {   // [C97] integrity 0 = failed; every raider group in the match and none of them flying = done
      if (cs.objHp[i] <= 0) { finishObjective(sim, i, OBJ_STATE.FAILED); return; }
      for (let n = 0; n < o.groups.length; n++) if (!groupDestroyed(sim, o.groups[n])) return;
      if (o.seconds > 0 && cs.objTime[i] < o.seconds) return;
      finishObjective(sim, i, OBJ_STATE.DONE);
      break;
    }
    case OBJ.SEARCH: {   // [C99] the zone the player stands in gains time (not while contested); every zone done = done
      const j = searchArea(sim, i);
      if (j >= 0 && !searchContested(sim, o)) {
        const k = o.areaBase + j;
        cs.search[k] = Math.min(o.seconds, cs.search[k] + dt);
      }
      if (searchedCount(sim, i) === o.areas.length) finishObjective(sim, i, OBJ_STATE.DONE);
      break;
    }
    case OBJ.SHOOT_DOWN: {   // [C97] enough shot down = done; too few left to reach it = failed
      const a = airTally(sim, o);
      const need = o.count > 0 ? Math.min(o.count, a.total) : a.total;
      if (a.shot >= need) finishObjective(sim, i, OBJ_STATE.DONE);
      else if (a.possible < need) finishObjective(sim, i, OBJ_STATE.FAILED);
      break;
    }
    default: break;
  }
}

/** Does trigger t's condition hold now (level: it stays true once met) */
function triggerMet(sim, t) {
  const cs = sim.campaign;
  switch (t.on) {
    case TRIG.START: return true;
    case TRIG.TIME: return cs.time >= t.s;
    case TRIG.ENTER: return !playerDown(sim) && inZone(cs.plan.zones[t.a], playerX(sim), playerZ(sim));   // [C94] on foot too
    case TRIG.OBJ_DONE: return cs.obj[t.a] === OBJ_STATE.DONE;
    case TRIG.OBJ_START: return cs.obj[t.a] !== OBJ_STATE.IDLE;
    case TRIG.OBJ_FAILED: return cs.obj[t.a] === OBJ_STATE.FAILED;
    // [C98 QA V5] a group / unit that is not in the plan (count 0: if / ifFlag off, an effect took it; a unit index past a
    // smaller count) was never there to be destroyed: its trigger fires only with emptyOk (at once then). Objectives
    // still count an empty group as destroyed (groupDestroyed).
    case TRIG.GROUP_DESTROYED:
      if (cs.plan.groups[t.a].count === 0) return t.emptyOk === true;
      return groupDestroyed(sim, t.a);
    case TRIG.UNIT_DESTROYED: {
      const g = cs.plan.groups[t.a];
      if (g.count === 0 || t.b >= g.count) return t.emptyOk === true;
      if (!cs.spawned[t.a]) return false;
      if (t.b < 0) {   // [C99] any unit
        for (let k = 0; k < g.count; k++) {
          const v = groupUnit(sim, g, k);
          if (!v.alive && !unitWithdrew(sim, g, k) && v.left !== true) return true;
        }
        return false;
      }
      const u = groupUnit(sim, g, t.b);
      // [C98] withdrawn = not destroyed; [C97] an aircraft that flew off (left) = not destroyed either
      return !u.alive && !unitWithdrew(sim, g, t.b) && u.left !== true;
    }
    case TRIG.RETREATED: {   // [C98] unit t.b (-1 = any) of group t.a started to withdraw
      if (!cs.spawned[t.a]) return false;
      const g = cs.plan.groups[t.a];
      if (t.b >= 0) return t.b < g.count && unitWithdrew(sim, g, t.b);
      for (let k = 0; k < g.count; k++) if (unitWithdrew(sim, g, k)) return true;
      return false;
    }
    case TRIG.SEARCHED: {   // [C99] zone t.b of search objective t.a done (-1 = any of its zones)
      const o = cs.plan.objectives[t.a];
      if (t.b >= 0) return cs.search[o.areaBase + t.b] >= o.seconds;
      for (let j = 0; j < o.areas.length; j++) if (cs.search[o.areaBase + j] >= o.seconds) return true;
      return false;
    }
    case TRIG.PARLEY: {   // [C98 parley] unit t.b (-1 = any) of group t.a reached parley outcome t.s
      if (!cs.spawned[t.a]) return false;
      const g = cs.plan.groups[t.a];
      if (g.vehicle) return false;
      for (let k = 0; k < g.count; k++) {
        if (t.b >= 0 && k !== t.b) continue;
        if (parleyReached(cs.parleyState[g.first + k], t.s)) return true;
      }
      return false;
    }
    case TRIG.BOSS_PHASE:   // [C101] unit t.b (-1 = any) of group t.a reached phase t.s
      return cs.spawned[t.a] === 1 && bossPhaseReached(sim, cs.plan.groups[t.a], t.b, t.s);
    case TRIG.GROUP_ENTER: {   // [C95] a living unit of group t.a inside zone t.b
      if (!cs.spawned[t.a]) return false;
      const g = cs.plan.groups[t.a];
      const z = cs.plan.zones[t.b];
      for (let k = 0; k < g.count; k++) {
        const u = groupUnit(sim, g, k);
        if (u.alive && inZone(z, u.x, u.z)) return true;
      }
      return false;
    }
    default: return false;
  }
}

function fireTrigger(sim, t) {
  const cs = sim.campaign;
  for (let k = 0; k < t.actions.length; k++) {
    const a = t.actions[k];
    switch (a.type) {
      case ACT.SPAWN: spawnGroup(sim, a.index); break;
      case ACT.RADIO:   // [C101 QA] a line bound to a stage that is over is outdated: skipped
        if (!(a.stage >= 0) || cs.obj[a.stage] <= OBJ_STATE.ACTIVE) notify(cs, cs.plan.radio[a.index]);
        break;
      case ACT.OBJECTIVE: startObjective(sim, a.index); break;
      case ACT.WIN: endMission(sim, FAIL.NONE); break;
      case ACT.LOSE: endMission(sim, a.reason, a.note); break;   // [C99] note: own failure text
      // [C94] on foot (onFootScript.js)
      case ACT.BOARD: boardMech(sim, a.index, a.unit); break;
      case ACT.EXIT_MECH: exitMech(sim, a.index, a.unit, a.explode, a.toward ?? -1); break;   // [C99 QA] toward
      case ACT.BLAST: scriptBlast(sim, a.x, a.z); break;
      case ACT.DESTROY: scriptDestroy(sim, a.index, a.unit); break;
      case ACT.SIDE: setGroupSide(sim, a.index, a.team, a.neutral, a.follow); break;   // [C100]
      default: break;
    }
  }
}

/**
 * [C98] Retreat of the groups that have one: a unit at / below its threshold (core or whole HP share) starts to withdraw
 * (cannot be hurt nor targeted, MechBrain sprints it to the group's point, never fires); after retreat.seconds it leaves
 * the scene (offstage, like a unit not spawned; no destroyed event). No allocation.
 */
/**
 * [C98 follow-up] Does the player see mech m: within rules.retreatSightDistance, inside rules.retreatViewDeg of the
 * player's torso heading (the cockpit view) and with a clear line through the static world (ground, walls, obstacles)
 */
function playerSees(sim, m) {
  const rules = sim.campaign.plan.rules;
  if (playerDown(sim)) return false;
  const px = playerX(sim), pz = playerZ(sim);
  const dx = m.x - px, dz = m.z - pz;
  const d2 = dx * dx + dz * dz;
  if (d2 > rules.retreatSightDistance * rules.retreatSightDistance) return false;
  const p = sim.player;
  const look = sim.onFoot?.active ? sim.onFoot.yaw ?? p.legYaw + p.twist : p.legYaw + p.twist;
  if (d2 > 1 && Math.abs(angleDiff(look, yawOf(dx, dz))) > rules.retreatViewDeg * DEG_TO_RAD) return false;
  const eye = sim.rules.mech.eyeHeight;
  if (!seeHit) seeHit = createHit();
  return !castSegment(sim, px, eye, pz, m.x, m.def.aimY, m.z, TEAM.NONE, seeHit);
}

function stepWithdraw(sim, dt) {
  const cs = sim.campaign;
  const groups = cs.plan.groups;
  for (let gi = 0; gi < groups.length; gi++) {
    const g = groups[gi];
    const r = g.retreat;
    if (!r || g.vehicle || !cs.spawned[gi]) continue;
    for (let k = 0; k < g.count; k++) {
      const idx = g.first + k;
      const m = sim.mechs[idx];
      if (!m) continue;
      if (cs.withdraw[idx] < 0) {
        if (!m.alive || g.parley) continue;   // [C98 parley] a parley group withdraws only when spared (stepParley)
        const core = m.def.corePart;
        const low = m.partHp[core] <= m.def.parts[core].hp * r.hp * WITHDRAW_SLACK || m.hp <= m.maxHp * r.hp;
        if (!low) continue;
        cs.withdraw[idx] = 0;
        m.withdrawing = true;
        m.invulnerable = true;   // sides.js: no target / lock; damage.js: no hit
      } else if (m.withdrawing) {
        cs.withdraw[idx] += dt;
        // [C98 QA2] shot-off legs (mobility 0, damage.js updateMobility) kept it standing for the whole retreat: it limps
        // away at least at rules.retreatMinMobility (no hit changes the mobility any more: it is invulnerable)
        const minMob = cs.plan.rules.retreatMinMobility;
        if (m.mobility < minMob) m.mobility = minMob;
        if (m.turnShare < minMob) m.turnShare = minMob;
        // [C98 follow-up] it leaves once out of the player's sight (never vanishes in front of it); at maxSeconds even in
        // sight, then behind a smoke burst (the visual explosion of a scripted blast: no damage)
        const w = cs.withdraw[idx];
        if (w < r.seconds) continue;
        const seen = playerSees(sim, m);
        if (seen && w < r.maxSeconds) continue;
        if (seen) scriptBlast(sim, m.x, m.z);
        {   // gone: offstage as before its spawn (reinforce.js mechShown hides it)
          m.withdrawing = false;
          m.offstage = true;
          m.alive = false;
          m.deathTick = -1;
          m.speed = 0;
        }
      }
    }
  }
}

/** [C98 parley] Does parley state st count as outcome `want` (trigger parley; level: stays true) */
function parleyReached(st, want) {
  switch (want) {
    case PARLEY.BLOCK: return st !== PARLEY.NONE;
    case PARLEY.DECIDE: return st >= PARLEY.DECIDE;
    case PARLEY.SPARED: return st === PARLEY.SPARED;
    case PARLEY.REFUSED: return st === PARLEY.REFUSED || st === PARLEY.EJECTED;
    case PARLEY.EJECTED: return st === PARLEY.EJECTED;
    default: return false;
  }
}

/** [C98 parley] Mech m at / below `share` of its core or of its whole HP */
const belowShare = (m, share) => {
  const core = m.def.corePart;
  return m.partHp[core] <= m.def.parts[core].hp * share * WITHDRAW_SLACK || m.hp <= m.maxHp * share;
};

/**
 * [C98 parley] A rival begs to be let go (docs/campaign/kowacz-parley.md). Per unit of a group with parley:
 *   NONE   -> BLOCK at / below parley.at: stands and never fires (MechBrain: mech.parleying), invulnerable; the player's
 *             fire is blocked (parleyHoldsFire) for holdFireSeconds; its core floor drops to ejectAt
 *   BLOCK  -> DECIDE after holdFireSeconds: it can be hit again, but only by aimed shots of the player: neutral for the
 *             player's side (sides.js: no AI target, no lock)
 *   DECIDE -> REFUSED on the player's first hit (mech.lastHitBy, after the block): it fights on (back on its side)
 *          -> SPARED after decideSeconds without one: the group's retreat starts (stepWithdraw walks it off)
 *   REFUSED-> EJECTED with its core at / below ejectAt: the mech is destroyed (onFootScript scriptDestroy: nobody gets the kill)
 * No allocation.
 */
function stepParley(sim, dt) {
  const cs = sim.campaign;
  const groups = cs.plan.groups;
  for (let gi = 0; gi < groups.length; gi++) {
    const g = groups[gi];
    const p = g.parley;
    if (!p || g.vehicle || !cs.spawned[gi]) continue;
    for (let k = 0; k < g.count; k++) {
      const idx = g.first + k;
      const m = sim.mechs[idx];
      if (!m) continue;
      const st = cs.parleyState[idx];
      if (st === PARLEY.NONE) {
        if (!m.alive || !belowShare(m, p.at)) continue;
        cs.parleyState[idx] = PARLEY.BLOCK;
        cs.parleyTime[idx] = 0;
        m.parleying = true;
        m.invulnerable = true;
        m.minCoreShare = p.ejectAt;
      } else if (st === PARLEY.BLOCK) {
        cs.parleyTime[idx] += dt;
        if (cs.parleyTime[idx] < p.holdFireSeconds) continue;
        cs.parleyState[idx] = PARLEY.DECIDE;
        cs.parleyTime[idx] = 0;
        cs.parleyFrom[idx] = sim.tick;
        m.parleyHitBy = -1; m.parleyHitTick = -1;
        m.invulnerable = g.protected;
        m.neutral = true;
      } else if (st === PARLEY.DECIDE) {
        cs.parleyTime[idx] += dt;
        // [C98 QA C100] any hit of the player, absorbed by a shield too (damage.js records it before the shields while
        // mech.parleying); >= : during the tick the decision began it was still invulnerable (no hit of that tick inside step)
        const hit = m.parleyHitBy === sim.playerIndex && m.parleyHitTick >= cs.parleyFrom[idx];
        if (!hit && cs.parleyTime[idx] < p.decideSeconds) continue;
        m.parleying = false;
        m.neutral = g.neutral;
        if (hit) { cs.parleyState[idx] = PARLEY.REFUSED; continue; }
        cs.parleyState[idx] = PARLEY.SPARED;   // the group's retreat from now on (as if it reached retreat.hp)
        cs.withdraw[idx] = 0;
        m.withdrawing = true;
        m.invulnerable = true;
      } else if (st === PARLEY.REFUSED) {
        // the core alone (limbs shot off often leave the whole HP under ejectAt already: it must fight on first)
        const core = m.def.corePart;
        if (!m.alive || m.partHp[core] > m.def.parts[core].hp * p.ejectAt * WITHDRAW_SLACK) continue;
        cs.parleyState[idx] = PARLEY.EJECTED;
        m.minCoreShare = 0;
        scriptDestroy(sim, gi, k);
      }
    }
  }
  // [C98 review] the fire block in the simulation itself (any driver: input, network, AI player): while a unit is in its
  // BLOCK phase the player's mech counts as busy for weapons (mech.js stepMechWeapons), slot weapons (auxWeapons.js) and
  // active abilities (activeAbilities.js) - from the next tick on, as every command of this tick is already applied
  sim.player.holdFire = parleyHoldsFire(sim);
}

/** [C98 parley] The player's fire is blocked now (a unit begs: its BLOCK phase); the simulation sets player.holdFire from it */
export function parleyHoldsFire(sim) {
  const cs = sim.campaign;
  if (!cs) return false;
  for (let i = 0; i < cs.parleyState.length; i++) if (cs.parleyState[i] === PARLEY.BLOCK) return true;
  return false;
}

/**
 * [C98 parley] The parley on now for the HUD: out = { state (PARLEY.BLOCK | DECIDE), left (s of the phase), mech (index),
 * character (campaign character id | null) }; false = none (no allocation)
 */
export function parleyStatus(sim, out) {
  const cs = sim.campaign;
  if (!cs) return false;
  for (let i = 0; i < cs.parleyState.length; i++) {
    const st = cs.parleyState[i];
    if (st !== PARLEY.BLOCK && st !== PARLEY.DECIDE) continue;
    const g = cs.plan.groups[sim.mechs[i].campaignGroup];
    const p = g?.parley;
    if (!p) continue;
    out.state = st;
    out.left = Math.max(0, (st === PARLEY.BLOCK ? p.holdFireSeconds : p.decideSeconds) - cs.parleyTime[i]);
    out.mech = i;
    out.character = g.character;
    return true;
  }
  return false;
}

/**
 * [C98 parley] The campaign flags this mission decided: { <parley choice>: 'spared' | 'refused' } (a parley not decided -
 * never reached, or still on when the mission ended - writes nothing). Called once when the round is decided (allocates).
 */
export function campaignFlagsOf(sim) {
  const cs = sim.campaign;
  const out = {};
  if (!cs) return out;
  for (const g of cs.plan.groups) {
    if (!g.parley || g.vehicle) continue;
    for (let k = 0; k < g.count; k++) {
      const st = cs.parleyState[g.first + k];
      if (st === PARLEY.SPARED) out[g.parley.choice] = PARLEY_FLAG.SPARED;
      else if (st === PARLEY.REFUSED || st === PARLEY.EJECTED) out[g.parley.choice] = PARLEY_FLAG.REFUSED;
    }
  }
  return out;
}

/** One tick (end of ArenaSim.step) */
export function stepCampaign(sim, dt) {
  const cs = sim.campaign;
  if (sim.result !== 0) return;   // decided: the round only runs out its delay
  const plan = cs.plan;
  cs.time += dt;
  if (playerDown(sim)) { endMission(sim, FAIL.DESTROYED); return; }   // [C94] never while on foot
  if (plan.timeLimit > 0 && cs.time >= plan.timeLimit) { endMission(sim, FAIL.TIME); return; }
  stepParley(sim, dt);     // [C98 parley] before the retreat: a spared unit starts to withdraw this tick
  stepWithdraw(sim, dt);   // [C98] before the objectives: a withdrawn rival counts as out at once
  stepBoss(sim);   // [C101] boss phases before the triggers (bossPhase fires this tick)
  for (let i = 0; i < cs.obj.length && sim.result === 0; i++) if (cs.obj[i] === OBJ_STATE.ACTIVE) stepObjective(sim, i, dt);
  for (let i = 0; i < plan.triggers.length && sim.result === 0; i++) {
    const st = cs.trig[i];
    if (st === TRIG_STATE.FIRED) continue;
    const t = plan.triggers[i];
    if (st === TRIG_STATE.WAIT) {
      if (!triggerMet(sim, t)) continue;
      cs.trig[i] = TRIG_STATE.DELAY;
      cs.trigTime[i] = 0;
    } else cs.trigTime[i] += dt;
    if (cs.trigTime[i] >= t.delay) { cs.trig[i] = TRIG_STATE.FIRED; fireTrigger(sim, t); }
  }
  if (sim.result !== 0) return;
  // won: every required objective that applies (not switched off by a flag) is done
  let need = 0, done = 0;
  for (let i = 0; i < cs.obj.length; i++) {
    const o = plan.objectives[i];
    if (!o.enabled || o.optional) continue;
    need++;
    if (cs.obj[i] === OBJ_STATE.DONE) done++;
  }
  if (need > 0 && done === need) endMission(sim, FAIL.NONE);
}

/** Adds the state to a state hash (ArenaSim.stateHash's add) */
export function hashCampaign(sim, add) {
  const cs = sim.campaign;
  add(cs.time);
  add(FAIL_CODES.indexOf(cs.reason));
  for (let i = 0; i < cs.obj.length; i++) { add(cs.obj[i]); add(cs.objTime[i]); add(cs.objZone[i]); }
  for (let i = 0; i < cs.obj.length; i++) if (cs.plan.objectives[i].type === OBJ.RAID) add(cs.objHp[i]);   // [C97] (none: as before)
  for (let i = 0; i < cs.trig.length; i++) { add(cs.trig[i]); add(cs.trigTime[i]); }
  for (let i = 0; i < cs.spawned.length; i++) add(cs.spawned[i]);
  for (let i = 0; i < sim.mechs.length; i++) add(sim.mechs[i].offstage ? 1 : 0);
  for (let i = 0; i < cs.withdraw.length; i++) add(cs.withdraw[i]);   // [C98]
  for (let i = 0; i < cs.parleyState.length; i++) {   // [C98 parley] (no parley: nothing, the hash as before)
    if (cs.parleyState[i] !== PARLEY.NONE) { add(i); add(cs.parleyState[i]); add(cs.parleyTime[i]); add(cs.parleyFrom[i]); }
  }
  for (let i = 0; i < cs.team.length; i++) add(cs.team[i]);   // [C100] group sides (side action)
  for (let i = 0; i < cs.search.length; i++) add(cs.search[i]);       // [C99] (no search objective: as before)
  hashOnFoot(sim, add);   // [C94] the pedestrian (nothing while nobody is on foot: the hash as before)
  hashBoss(sim, add);   // [C101] boss phases (nothing while every unit is in phase 0)
}

/** The mission was left from the pause (the arena: the round result is a loss with this reason) */
export const LEFT_REASON = FAIL.LEFT;
