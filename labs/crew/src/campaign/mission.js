// STEEL MEN: Crew - mission scripts of the campaign (block C92): checks a script (data/campaign/missions/<id>.json,
// format in src/sim/campaignPlan.js) against the campaign data, the arena, the balance and the part catalog. Pure: no I/O
// (missionData.js fetches), nothing thrown. The simulation plans the script itself (match.js -> campaignPlan.js); this
// check runs before the Start button is offered, so a broken script never reaches the arena.
//
//   const { ok, script, problems, warnings } = cleanMissionScript(raw, { mission, data, arena, balance, catalog });
//   missionMechId(missionId, groupId)   // balance id of a group's loadout mech (the session's balance patch)
import { CAMPAIGN_MISSION } from '../config/campaign.js';
import { MECH_SHAPE } from '../config/arena.js';
import { planCampaign, RADIO_SPEAKER_MERC, ACT, CONDITION, TRIG } from '../sim/campaignPlan.js';
import { difficultyChoices } from '../sim/campaignDifficulty.js';   // [C101 release] branches of `if` (difficulty)
import { cleanMech } from './campaign.js';
import { vehicleRadius as vehicleRadiusOf } from '../sim/vehicles.js';   // [C95]
import { aircraftRules } from '../sim/aircraft.js';   // [C97] how far beyond the walls aircraft may start (edgeMargin)

/** [C97] An aircraft group's point: inside the arena square grown by the aircraft's edgeMargin (no obstacle check: it flies) */
function airPoint(arena, balance, x, z) {
  const lim = arena.size / 2 + aircraftRules(balance?.aircraft?.rules).edgeMargin;
  return Math.abs(x) <= lim && Math.abs(z) <= lim;
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const ID_RE = /[^a-z0-9_]/gi;
export const MAX_BRANCHES = 64;   // [C101 release] at most this many if / ifFlag combinations are planned by the check
const OWN_BRANCH = 'own';         // [C101 release] label of the player's branch (cleanMissionScript ctx branch)

/**
 * [C101 release] The branches of a script's conditions: every combination of the difficulty choices (when an `if` names
 * one), each flag effect an `if` names (off / on) and each campaign flag an `ifFlag` names (missing / each value named).
 * { list: [{ label ('' = the default plan), difficulty, effects, campaignFlags }], capped }. The first is the default.
 */
export function scriptBranches(script, modeRules) {
  const ifKeys = new Set();
  const flagValues = new Map();
  const visit = (o) => {
    if (!isObj(o)) return;
    if (typeof o.if === 'string' && o.if) ifKeys.add(o.if.replace(/^!/, ''));
    if (isObj(o.ifFlag)) {
      for (const [k, v] of Object.entries(o.ifFlag)) {
        if (!flagValues.has(k)) flagValues.set(k, new Set());
        for (const x of Array.isArray(v) ? v : [v]) if (typeof x === 'string') flagValues.get(k).add(x.replace(/^!/, ''));
      }
    }
  };
  for (const l of [script.groups, script.objectives, script.triggers, script.cutscenes?.intro, script.cutscenes?.outro]) if (Array.isArray(l)) l.forEach(visit);
  const diffs = difficultyChoices(modeRules?.difficultyRules);
  const dims = [];   // each: options [{ label, apply(branch) }]
  if ([...ifKeys].some((k) => diffs.includes(k))) dims.push(diffs.map((d) => ({ label: `difficulty ${d}`, apply: (b) => { b.difficulty = d; } })));
  for (const k of ifKeys) {
    if (diffs.includes(k)) continue;
    dims.push([{ label: '', apply: () => {} }, { label: `effect ${k}`, apply: (b) => { b.effects[k] = 1; } }]);
  }
  for (const [k, vals] of flagValues) {
    dims.push([{ label: '', apply: () => {} }, ...[...vals].map((v) => ({ label: `${k}=${v}`, apply: (b) => { b.campaignFlags[k] = v; } }))]);
  }
  let combos = [[]];
  let capped = false;
  for (const opts of dims) {
    const next = [];
    for (const c of combos) for (const o of opts) { if (next.length >= MAX_BRANCHES) { capped = true; break; } next.push([...c, o]); }
    combos = next;
  }
  const list = combos.map((c) => {
    const b = { label: '', difficulty: null, effects: {}, campaignFlags: {} };
    for (const o of c) o.apply(b);
    b.label = c.map((o) => o.label).filter(Boolean).join(', ');   // '' only for the default (nothing applied)
    return b;
  });
  return { list, capped };
}

/** Balance id of the loadout mech of group `groupId` in mission `missionId` (the patch of missionSession.js) */
export const missionMechId = (missionId, groupId) => `${CAMPAIGN_MISSION.mechPrefix}${String(missionId).replace(ID_RE, '_')}_${String(groupId).replace(ID_RE, '_')}`;

/** A loadout mech of a group: { faction, legs, torso, armL, armR, mixed? } (else a balance mech id string) */
export const isLoadoutMech = (m) => isObj(m) && typeof m.legs === 'string';

/**
 * Is (x, z) inside the arena (a mech radius off the walls) and outside every obstacle box. [C138 QA] An arena with model
 * collision attached (src/game/mapCollision.js) is checked against its composed shapes (cylinders as circles; overhead
 * shapes, bottom at the walk limit or higher, do not block a point); else against its JSON boxes as before.
 */
function freePoint(arena, x, z, r) {
  const half = arena.size / 2 - r;
  if (!(Math.abs(x) <= half && Math.abs(z) <= half)) return false;
  const model = Array.isArray(arena.modelObstacles);
  const list = model ? arena.modelObstacles : Array.isArray(arena.obstacles) ? arena.obstacles : [];
  const walkLimit = model ? arena.modelWalkLimit : Infinity;
  for (const o of list) {
    if ((o.y ?? 0) >= walkLimit) continue;   // overhead: a mech stands under it
    if (o.r !== undefined) {
      if (Math.hypot(x - o.x, z - o.z) < o.r + r) return false;
    } else if (Math.abs(x - o.x) < o.w / 2 + r && Math.abs(z - o.z) < o.d / 2 + r) return false;
  }
  return true;
}

/** [C95] Collision radius (m) of a vehicle group's type (balance.vehicles), 0 = not a vehicle group / unknown */
function vehicleRadius(balance, g) {
  if (!isObj(g) || g.kind !== 'vehicle' || typeof g.vehicle !== 'string' || !balance?.vehicles) return 0;
  return vehicleRadiusOf(balance.vehicles.types?.[g.vehicle], balance.vehicles.bodies, g.faction ?? null);   // the model race's body
}

/**
 * The script checked. ctx: mission (cleaned C91 mission of data/campaign.json), data (cleaned campaign: characters),
 * arena (data/arenas/<id>.json, null = no point checks), balance (data/balance.json: mech ids, modes.campaign; null = no
 * mech id check), catalog (part catalog: loadout mechs; null = shape only).
 * branch ([C101 release], optional) = the player's { difficulty, effects, campaignFlags } (as planCampaign's ctx): an
 * objective nothing starts in that branch is a problem; in another if / ifFlag branch only a warning. null = the default plan.
 * ok = usable (no problem); warnings do not stop it (an objective of the briefing no script objective belongs to ...).
 * script = a deep copy of raw (the session rewrites loadout mechs into balance ids).
 */
export function cleanMissionScript(raw, { mission = null, data = null, arena = null, balance = null, catalog = null, branch = null } = {}) {
  const problems = [];
  const warnings = [];
  if (!isObj(raw)) return { ok: false, script: null, problems: ['script: not an object'], warnings };
  const script = JSON.parse(JSON.stringify(raw));
  if (script.version !== CAMPAIGN_MISSION.version) problems.push(`script: version ${script.version} (expected ${CAMPAIGN_MISSION.version})`);
  if (mission) {
    if (script.id !== mission.id) problems.push(`script: id "${script.id}" is not mission "${mission.id}"`);
    if (script.arena !== mission.arena) problems.push(`script: arena "${script.arena}" is not the mission's "${mission.arena}"`);
  }
  // [C94] a mission without the employer's mech (on foot, C91 mech null) starts on foot (condition onFoot or script onFoot)
  // and names the mech the player boards later (script playerMech: a loadout - mech 0's def, the boot's diagnostics)
  const onFoot = script.onFoot === true || (mission?.conditions ?? []).includes(CONDITION.ON_FOOT);
  if (mission && !mission.mech && !onFoot) problems.push('script: the mission has no mech and is not on foot');
  if (script.playerMech !== undefined) {
    if (!isLoadoutMech(script.playerMech)) problems.push('script: playerMech must be a loadout { faction, legs, torso, armL, armR }');
    else for (const x of cleanMech(script.playerMech, catalog).problems) problems.push(`playerMech: ${x}`);
  } else if (mission && !mission.mech) problems.push('script: an on-foot mission needs playerMech (the mech it boards)');
  // groups: loadout mechs (catalog) or balance mech ids
  const loadoutIds = new Set();
  for (const g of Array.isArray(script.groups) ? script.groups : []) {
    if (!isObj(g)) continue;
    if (isLoadoutMech(g.mech)) {
      const { problems: p } = cleanMech(g.mech, catalog);
      for (const x of p) problems.push(`group ${g.id}: ${x}`);
      loadoutIds.add(missionMechId(script.id, g.id));
    } else if (typeof g.mech === 'string' && balance && !Object.hasOwn(balance.mechs ?? {}, g.mech)) {
      problems.push(`group ${g.id}: unknown balance mech "${g.mech}"`);
    }
  }
  // the plan without effects (the structure; effects only change counts and switch parts on / off)
  const planned = { ...script, groups: (script.groups ?? []).map((g) => (isObj(g) && isLoadoutMech(g.mech) ? { ...g, mech: missionMechId(script.id, g.id) } : g)) };
  const mechOk = (id) => loadoutIds.has(id) || !balance || Object.hasOwn(balance.mechs ?? {}, id);
  const modeRules = balance?.modes?.[CAMPAIGN_MISSION.mode] ?? null;
  if (balance && !modeRules) problems.push(`balance: no mode "${CAMPAIGN_MISSION.mode}"`);
  // [C95] vehicle groups: the type must be in balance.vehicles.types
  const vehicleOk = (id) => !balance || Object.hasOwn(balance.vehicles?.types ?? {}, id);
  const aircraftOk = (id) => !balance || Object.hasOwn(balance.aircraft?.types ?? {}, id);   // [C97]
  const { plan, problems: pp } = planCampaign(modeRules, { mission: script.id, script: planned, conditions: mission?.conditions ?? [],
    variant: mission?.variant ?? null }, mechOk, vehicleOk, aircraftOk);
  problems.push(...pp);
  if (!plan) return { ok: false, script, problems, warnings };

  // points inside the arena, off the obstacles
  if (arena) {
    const r = MECH_SHAPE.radius;
    const where = (p, label) => { if (p && !freePoint(arena, p.x, p.z, r)) problems.push(`${label}: (${p.x}, ${p.z}) is outside the arena or in an obstacle`); };
    where(plan.player, 'player');
    for (const g of Array.isArray(script.groups) ? script.groups : []) {
      // [C95] a vehicle's point: its own collision radius (vehicles.js prepareVehicleType) instead of the mech's
      const vr = vehicleRadius(balance, g);
      if (isObj(g) && g.kind === 'aircraft') {   // [C97] spawn points may lie beyond the walls (within edgeMargin)
        (Array.isArray(g.points) ? g.points : []).forEach((p, i) => {
          if (isObj(p) && !airPoint(arena, balance, p.x, p.z)) problems.push(`group ${g.id} point ${i}: (${p.x}, ${p.z}) is too far outside the arena`);
        });
        continue;
      }
      const check = vr > 0 ? (p, label) => { if (p && !freePoint(arena, p.x, p.z, vr)) problems.push(`${label}: (${p.x}, ${p.z}) is outside the arena or in an obstacle`); } : where;
      (Array.isArray(g?.points) ? g.points : []).forEach((p, i) => check(p, `group ${g.id} point ${i}`));
    }
    // [C95] route points: a mech radius off the walls and obstacles (the vehicles' feelers steer round the rest)
    // [C97] a route only aircraft fly is not checked (it may cross roofs and leave the walls)
    const airOnly = (id) => {
      const users = (Array.isArray(script.groups) ? script.groups : []).filter((g) => isObj(g) && g.route === id);
      return users.length > 0 && users.every((g) => g.kind === 'aircraft');
    };
    for (const route of plan.routes) if (!airOnly(route.id)) route.points.forEach((p, i) => where(p, `route ${route.id} point ${i}`));
    for (const z of plan.zones) {
      if (Math.abs(z.x) > arena.size / 2 || Math.abs(z.z) > arena.size / 2) problems.push(`zone ${z.id}: centre outside the arena`);
    }
  }
  // the briefing's objectives (C91 keys) and the script's: the same words in the briefing and the HUD
  const briefs = new Set(mission?.objectives ?? []);
  for (const o of plan.objectives) {
    if (o.brief !== null && mission && !briefs.has(o.brief)) problems.push(`objective ${o.id}: brief "${o.brief}" is not an objective of the mission`);
  }
  for (const b of briefs) if (!plan.objectives.some((o) => o.brief === b)) warnings.push(`briefing objective "${b}" has no script objective`);
  // every required objective can start (start, next of another, or a trigger's objective action) - [C101 release] in every
  // branch of the script's if / ifFlag (difficulty, flag effects, the save's campaign flags): an objective that is off in a
  // branch is not checked there, one that is on must have a start there (the triggers of that branch only)
  // The player's own branch (ctx branch = the save's difficulty / effects / flags; none = the default) is a problem (no Start),
  // another branch a warning (dev/campaign-*-test require none).
  const branches = scriptBranches(script, modeRules);
  if (branches.capped) warnings.push(`objective starts checked in the first ${MAX_BRANCHES} of the script's if / ifFlag branches only`);
  const planOf = (b) => planCampaign(modeRules, { mission: script.id, script: planned, conditions: mission?.conditions ?? [],
    variant: mission?.variant ?? null, difficulty: b.difficulty ?? null, chapter: mission?.chapter ?? null, effects: b.effects ?? {},
    campaignFlags: b.campaignFlags ?? {} },
  mechOk, vehicleOk, aircraftOk).plan;
  const own = isObj(branch) ? { label: OWN_BRANCH, ...branch } : { label: OWN_BRANCH };
  const dead = new Map();   // message -> branch labels
  for (const br of [own, ...branches.list]) {
    if (br !== own && br.label === '' && !isObj(branch)) continue;   // the default branch = own without ctx branch: done
    const bp = br === own && !isObj(branch) ? plan : planOf(br);
    if (!bp) continue;
    // [C101 release D] reachability: an objective counts as started only from something that can happen in this branch -
    // its own start, `next` of a started (enabled) objective, or an objective action of a trigger that can fire (a trigger
    // on objectiveDone / objectiveStart / objectiveFailed of an objective nothing starts or that is off never fires)
    const started = new Set();
    bp.objectives.forEach((o, i) => { if (o.enabled && o.start) started.add(i); });
    for (let grew = true; grew;) {
      grew = false;
      const add = (i) => { if (!started.has(i)) { started.add(i); grew = true; } };
      for (const i of [...started]) if (bp.objectives[i]?.enabled) for (const n of bp.objectives[i].next) add(n);
      for (const t of bp.triggers) {
        const onObjective = t.on === TRIG.OBJ_DONE || t.on === TRIG.OBJ_START || t.on === TRIG.OBJ_FAILED;
        if (onObjective && !(started.has(t.a) && bp.objectives[t.a]?.enabled)) continue;
        for (const a of t.actions) if (a.type === ACT.OBJECTIVE) add(a.index);
      }
    }
    bp.objectives.forEach((o, i) => {
      if (!o.enabled || o.optional || started.has(i)) return;
      const msg = `objective ${o.id}: nothing starts it`;
      if (!dead.has(msg)) dead.set(msg, []);
      dead.get(msg).push(br.label || 'default');
    });
  }
  for (const [msg, labels] of dead) {
    if (labels.includes(OWN_BRANCH)) problems.push(msg);
    else warnings.push(`${msg} in branch ${labels.join(' | ')}`);
  }
  // radio speakers: campaign characters or the mercenary
  for (const line of plan.radio) {
    if (line.speaker !== RADIO_SPEAKER_MERC && data && !Object.hasOwn(data.characters ?? {}, line.speaker)) {
      problems.push(`radio ${line.key}: unknown speaker "${line.speaker}"`);
    }
  }
  if (plan.unsupported.length > 0) warnings.push(`not supported yet: ${plan.unsupported.join(', ')}`);
  return { ok: problems.length === 0, script, problems, warnings };
}
