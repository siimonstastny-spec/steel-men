// STEEL MEN: Crew - campaign mission plan (block C92): a mission script (data/campaign/missions/<id>.json, cleaned by
// src/campaign/mission.js) + what the campaign brings to this mission (the choices' effect totals, the mission's start
// conditions and arena variant) -> the concrete plan the simulation runs (match.campaign). Pure and deterministic: no
// I/O, no rng (the choices were rolled by the campaign, src/campaign/progress.js), no three.js / DOM. Called by
// resolveMatch (match.js) for the mode with format 'campaign'; src/campaign/mission.js uses it to validate scripts.
//
//   const { plan, problems } = planCampaign(modeRules, { mission, script, effects, conditions, variant }, mechOk);
//   // modeRules = balance.modes.campaign (cleaned here), mechOk(id) = the balance knows the mech id
//
// The code knows no mission: every point, group, objective and line comes from the script. Shape of a script (version 1):
//   { id, arena, difficulty?, timeLimit? (s, 0 = none), player? { x, z, yawDeg }, cutscenes? { intro?, outro? },
//     start? { partHp? { <part id>: share 0..1 }, armDisabled? <arm part id> }   (conditions damagedMech / armDisabled)
//     zones: { <id>: { x, z, r } (circle) | { x, z, w, d } (rectangle) },
//     groups: [{ id, side: allies | enemies | neutral, band? (neutral: which neutral side, default 'neutral'),
//                mech (balance mech id; the menu turns a loadout into one), count, effect? (allies | enemies | patrols |
//                tanks: count + the effect's total), if? (flag | !flag), spawn: start | trigger, points: [{ x, z, yawDeg }],
//                ai? (default true; false = stands, never fires: a training dummy / an object to defend), follow?
//                (allies, default true: while it sees no enemy it walks back to the player, rules.allyFollowDistance),
//                protected? (cannot be hurt nor targeted: RTS characters), boss?, shield? (0..1 share of every hit a boss
//                absorbs, x the bossShield effect), character? (campaign character id, informative), kind? (mech; vehicle
//                / aircraft = blocks K6 / K7: reported unsupported, no units) }],
//     objectives: [{ id, type: reach | destroy | boss | defend | survive | escort, text (i18n key of the HUD line), brief
//                (the C91 objective key of the briefing it belongs to), zone?, groups? [ids], seconds?, start? (active at
//                the start), next? [objective ids started when it is done], optional? (not needed for the win), if? }],
//     triggers: [{ on: { type: start | time | enter | objectiveDone | objectiveStart | objectiveFailed | groupDestroyed |
//                unitDestroyed, s?, zone?, objective?, group?, unit? }, if?, delay? (s), emptyOk? ([C98] groupDestroyed /
//                unitDestroyed on a group / unit the plan left empty: fire at once; default never), do: [{ type: spawn | radio |
//                objective | win | lose, group?, objective?, speaker?, key?, duration?, reason? }] }] }
// Effects: allies / enemies / patrols / tanks change the count of the groups whose `effect` names them; the flags calm,
// guide, intel, ally, longRoute (total > 0 = on) switch groups, objectives and triggers with `if`; bossShield scales the
// boss groups' shield (modeRules.bossShieldStep per point); tanks are only recorded (vehicles come in block K6).
// [C94] On foot (block K5): onFoot? (true = the player starts on foot, like the condition onFoot), outroBoot? (true or
// { group, unit? } = after the outro cutscene of a won mission the player boards that unit and the cockpit's systems start -
// C39 boot - instead of the power-down), props? [{ piece
// (data/mapPieces.json id), x, z, rot? (0/90/180/270), scale? }] (visual only, no collision: the view adds them to the big
// map like its backdrop). Actions: board { group, unit? }, exitMech { group?, unit?, mech?: stay | explode }, blast { x, z },
// destroy { group, unit? } (src/sim/onFootScript.js).

// [C95] Vehicles (block K6): routes? { <id>: [{ x, z }] } (paths vehicles drive); a group with kind 'vehicle' names
// vehicle (balance.vehicles.types id), faction? (faction id, e.g. earth | mars | venus: the model's race, default earth), behavior? (escort | attack |
// patrol | guard, default guard), route? (route id: escort / patrol need one, attack drives it until it sees a target),
// speed? (m/s cap: a convoy keeps together), hp? (x the type's HP), and its points / count / effect (tanks) / side / ai /
// protected as a mech group. Its units go to plan.vehicles (sim.vehicles.list, vehicles.js; group.first = index there,
// group.vehicle = true), not to plan.units. Objective escort: losses? (n: failed once n of its units are destroyed;
// default = all). Trigger on groupEnter { group, zone }: a living unit of the group is inside the zone. A vehicle group
// without a vehicle type, or aircraft (K7), is still reported in plan.unsupported; the effect tanks only when no group
// uses it.
// [C98] Withdrawal (a rival who must live on): a mech group's retreat? { hp (0..1: below this share of its core or of its
// whole HP a unit withdraws), x?, z? (where it walks; default its group's first point), seconds? (after this it leaves the
// scene as soon as the player does not see it; default rules.retreatSeconds), maxSeconds? (it leaves then even in sight,
// with a smoke burst; default rules.retreatMaxSeconds) }. "Seen" = within rules.retreatSightDistance of the player, inside
// rules.retreatViewDeg of the player's torso heading and with a clear line of sight (campaign.js playerSees). Its core never drops below hp (mech.minCoreShare), so it cannot be destroyed;
// withdrawing it cannot be hurt nor targeted (invulnerable), never fires, sprints to the point (MechBrain) and then waits
// offstage like a unit not spawned. A withdrawing / withdrawn unit counts as down for destroy / boss objectives,
// groupDestroyed and the HUD (campaign.js unitOut). Trigger on retreated { group, unit? } = that unit (any without unit)
// started to withdraw. Vehicle groups cannot retreat (reported).
// [C100] Side switch during the mission: action side { group, side: allies | enemies | neutral, band? (neutral: which
// neutral side, default 'neutral'), follow? (to allies: walk back to the player, default the group's follow) } = every unit
// of the group (mechs and vehicles, spawned or not) changes its team from now on (campaign.js switchSide; the AI re-picks
// its targets, MechBrain drops a target that became a team mate). A new round restores the script's side. The view keeps
// the units' paint (a false flag stays in its colours); HUD markers / radar follow the team.
// [C98 parley] (docs/campaign/kowacz-parley.md) A mech group with retreat may have parley? { at? (0..1, default
// rules.parley.at), ejectAt? (below at, default rules.parley.ejectAt), choice (campaign flag id) }: below `at` (core or whole
// HP share; its core never drops below it before) the unit stops fighting and begs - it is invulnerable and the player's fire is
// blocked for rules.parley.holdFireSeconds (>= 2.5 s; Arena drops the fire of the command, campaign.js parleyHoldsFire), then
// the player has rules.parley.decideSeconds: no hit of the player = spared (the group's retreat starts), a hit = refused (it
// fights on, its core floor drops to ejectAt; at ejectAt it ejects: the mech is destroyed, nobody gets the kill). Its threshold
// retreat (retreat.hp) is then not used. The outcome goes to the result (campaignFlagsOf) and the save:
// profile.campaign.flags[choice] = spared | refused. Trigger on parley { group, unit?, outcome?: start | decide | spared |
// refused | ejected } (default start; refused also holds once it ejected). ifFlag { <flag>: value | [values] } on a group /
// objective / trigger = only when the save's flags (ctx.campaignFlags) match (a missing flag matches nothing).
import { onFootRules } from './onFoot.js';   // [C94] balance.modes.campaign.onFoot
import { BEHAVIOR_IDS, BEHAVIOR } from './vehicles.js';   // [C95]
// [C97] Aircraft (block K7): a group with kind 'aircraft' names aircraft (balance.aircraft.types id), faction? (model race,
// default earth), behavior? (raid | orbit | patrol, default raid), target? (zone id: raid = its attack runs cross it, orbit =
// circles over it; both need one), route? (raid: the approach path before the first run; patrol: the path it flies round),
// passes? (raid: attack runs before it leaves through its spawn point - out of the match, not destroyed; default
// balance.aircraft.rules.defaultPasses), alt? (cruise height over the ground, m; default the type's), hp? (x the type's HP),
// and points (spawn: outside the walls is fine, within balance.aircraft.rules.edgeMargin) / count / effect / side / ai /
// protected as a vehicle group. Its units go to plan.vehicles with air: true (sim.vehicles.list; group.vehicle = true,
// group.air = true), bounded by rules.maxAircraft. A unit that flew off is out like a destroyed one for groupDestroyed /
// destroy, but not "shot down". Objectives: raid { zone, groups (the raiders), hp? (integrity, default 100) } = what the
// raiders' weapons / bombs / crashing wrecks put into the zone takes integrity (balance.aircraft.rules.integrityFactor);
// 0 = failed, done once every raider group is in the match and none of its units is still flying; shootDown { groups,
// count? (default all) } = shoot down that many (aircraft that flew off do not count; failed once not enough are left).
import { AIR_BEHAVIOR_IDS, AIR_BEHAVIOR } from './aircraft.js';
// [C96] difficulty: ctx.difficulty (the player's choice: easy | normal | hard) x ctx.chapter's profile x the script's
// `difficulty` (string = the AI base level as before; object = lever factors + ai?) -> plan.levers (campaignDifficulty.js):
// enemy group counts, playerDamage (sim.player.damageScale, campaign.js), boss HP, survive / defend seconds, time limit,
// plan.difficulty = the AI level (match.js uses it).
// [C99] Objective search { zones: [ids] (or zone), seconds, contested? }: stay `seconds` in each of its zones (in any
// order; the time spent is kept when the player leaves a zone - search a house, plant a charge), done when every zone is;
// contested (m) = no progress while a living enemy mech / ground vehicle is that near the player. seconds are not scaled
// by the holdTimer lever. HUD: zones done / all + the current zone's share; the marker = the nearest zone not done.
// Trigger on searched { objective, zone? } = that zone of the search objective is done (without zone: any of them).
// [C99 QA] Group effectMax: n = a positive count effect adds at most n units to it (negative effects are not capped).
// Mech group speedShare: number | { easy?, normal?, hard? } (0.1..1) = its AI drives at most that share of its speed.
// Group damageOut: number | { easy?, normal?, hard? } (0.1..2) = x every hit its units deal (mechs and vehicles).
// Trigger ifUnits: <group id> = the trigger exists only when that group has units in this plan (an effect / `if`
// may leave it 0: no "they are coming" line for nobody). unitDestroyed unit "any" = the first of the group destroyed.
// Action lose { reason?, text? }: text = own i18n key of the failure (HUD; sim.campaign.failText for the result screen).
// [C101] Boss phases: a mech group's phases? [{ hp, shield?, rage? }] (src/sim/boss.js head): below each hp share its
// shield / rage change; trigger on bossPhase { group, phase (1 = the first threshold crossed), unit? } (TRIG.BOSS_PHASE:
// a = group, b = unit (-1 = any), s = the phase). group.shieldShare = the group's own shield after the bossShield effect (HUD).
import { computeCampaignDifficulty, difficultyChoices, scaledCount, DEFAULT_DIFFICULTY_CHOICE } from './campaignDifficulty.js';
import { cleanBossPhases } from './boss.js';   // [C101]
// [C99] limits of a group's speedShare / damageOut (data r5.json): [lowest, highest]
const GROUP_SPEED_SHARE = Object.freeze([0.1, 1]);
const GROUP_DAMAGE_OUT = Object.freeze([0.1, 2]);

/** Objective types (plan.objectives[].type) */
export const OBJ = Object.freeze({ REACH: 1, DESTROY: 2, BOSS: 3, DEFEND: 4, SURVIVE: 5, ESCORT: 6, RAID: 7, SHOOT_DOWN: 8,
  SEARCH: 9 });   // [C97] 7, 8; [C99] search (stay in zones: search a place, plant a charge)
/** Trigger kinds (plan.triggers[].on) */
export const TRIG = Object.freeze({ START: 1, TIME: 2, ENTER: 3, OBJ_DONE: 4, OBJ_START: 5, OBJ_FAILED: 6, GROUP_DESTROYED: 7,
  UNIT_DESTROYED: 8, GROUP_ENTER: 9, RETREATED: 10, SEARCHED: 11,
  BOSS_PHASE: 21,      // [C95] groupEnter, [C98] retreated, [C99] searched; [C101] bossPhase (21: clear of C99 / C100 numbers)
  PARLEY: 31 });       // [C98 parley] (31: clear of C99 - C101 numbers)
/** [C98 parley] sim.campaign.parleyState of a mech (and trigger parley's outcome codes: start = BLOCK, decide = DECIDE) */
export const PARLEY = Object.freeze({ NONE: 0, BLOCK: 1, DECIDE: 2, SPARED: 3, REFUSED: 4, EJECTED: 5 });
/** [C98 parley] the outcome stored in the campaign flags (profile.campaign.flags[choice]) */
export const PARLEY_FLAG = Object.freeze({ SPARED: 'spared', REFUSED: 'refused' });
const PARLEY_OUTCOMES = Object.freeze({ start: PARLEY.BLOCK, decide: PARLEY.DECIDE, spared: PARLEY.SPARED, refused: PARLEY.REFUSED,
  ejected: PARLEY.EJECTED });
const PARLEY_MIN_HOLD = 2.5;   // user 2026-12-12: the player's fire is blocked at least this long (s)
// a campaign flag key (parley choice, e.g. kowaczZ4) = CAMPAIGN_LIMITS.keyPattern of src/config/campaign.js (save.js validFlagKey)
const FLAG_KEY_RE = /^[a-zA-Z][a-zA-Z0-9_]{0,31}$/;
/** Trigger actions (plan.triggers[].actions[].type) */
export const ACT = Object.freeze({ SPAWN: 1, RADIO: 2, OBJECTIVE: 3, WIN: 4, LOSE: 5,
  BOARD: 6, EXIT_MECH: 7, BLAST: 8, DESTROY: 9, SIDE: 10 });   // [C94] on foot: board / exitMech, scripted blast / unit destroyed; [C100] side
/** Sides of a group */
export const SIDE = Object.freeze({ ALLIES: 'allies', ENEMIES: 'enemies', NEUTRAL: 'neutral' });
/** Unit kinds a group may name: only mechs now (vehicles: K6, aircraft: K7) */
export const UNIT_KIND = Object.freeze({ MECH: 'mech', VEHICLE: 'vehicle', AIRCRAFT: 'aircraft' });
/** Why a mission was lost (plan / sim.campaign.reason; i18n campaign.fail.<reason>) */
export const FAIL = Object.freeze({ NONE: '', DESTROYED: 'destroyed', OBJECTIVE: 'objective', TIME: 'time', SCRIPT: 'script', LEFT: 'left' });
/** Start conditions the simulation knows (data/campaign.json conditions; onFoot = block K5 / C94: the pedestrian, onFoot.js) */
export const CONDITION = Object.freeze({ ON_FOOT: 'onFoot', TRAINING: 'training', DAMAGED: 'damagedMech', ARM_DISABLED: 'armDisabled' });
/** Effect keys that change group counts / flag keys / the boss shield (data/campaign.json effects, CAMPAIGN_EFFECT_KEYS) */
export const COUNT_EFFECTS = Object.freeze(['allies', 'enemies', 'patrols', 'tanks']);
export const FLAG_EFFECTS = Object.freeze(['calm', 'guide', 'intel', 'ally', 'longRoute']);
export const BOSS_SHIELD_EFFECT = 'bossShield';
export const RADIO_SPEAKER_MERC = 'merc';   // the mercenary itself speaks (C93: the save's portrait)

const OBJ_TYPES = Object.freeze({ reach: OBJ.REACH, destroy: OBJ.DESTROY, boss: OBJ.BOSS, defend: OBJ.DEFEND, survive: OBJ.SURVIVE,
  escort: OBJ.ESCORT, raid: OBJ.RAID, shootDown: OBJ.SHOOT_DOWN, search: OBJ.SEARCH });   // [C97] raid, shootDown; [C99] search
const DEFAULT_RAID_HP = 100;   // [C97] a raid objective's integrity when the script names none
const TRIG_TYPES = Object.freeze({ start: TRIG.START, time: TRIG.TIME, enter: TRIG.ENTER, objectiveDone: TRIG.OBJ_DONE,
  objectiveStart: TRIG.OBJ_START, objectiveFailed: TRIG.OBJ_FAILED, groupDestroyed: TRIG.GROUP_DESTROYED,
  unitDestroyed: TRIG.UNIT_DESTROYED, groupEnter: TRIG.GROUP_ENTER, retreated: TRIG.RETREATED, searched: TRIG.SEARCHED,
  bossPhase: TRIG.BOSS_PHASE, parley: TRIG.PARLEY });   // [C101]; [C98 parley]
const ACT_TYPES = Object.freeze({ spawn: ACT.SPAWN, radio: ACT.RADIO, objective: ACT.OBJECTIVE, win: ACT.WIN, lose: ACT.LOSE,
  board: ACT.BOARD, exitMech: ACT.EXIT_MECH, blast: ACT.BLAST, destroy: ACT.DESTROY, side: ACT.SIDE });   // [C94]; [C100] side
/** [C94] exitMech: what happens to the mech left behind */
export const EXIT_MECH = Object.freeze({ STAY: 'stay', EXPLODE: 'explode' });
const MAX_PROPS = 48;   // [C94] script props (visual map pieces) - phone performance
const ID_RE = /^[a-z0-9_]{1,32}$/i;
const KEY_RE = /^[a-zA-Z][a-zA-Z0-9_.]{0,95}$/;   // i18n keys
const TEAM_PLAYER = 0;    // = world.js TEAM.PLAYER (allies)
const TEAM_ENEMY = 1;     // = TEAM.HOSTILE
const FIRST_NEUTRAL_TEAM = 2;   // neutral bands get teams 2, 3, ... (far below TEAM.MONSTERS)
const DEFAULT_BAND = 'neutral';
const DEFAULT_FACTION = 'earth';   // [C95] a vehicle group's model race when the script names none ([FN1] was 'X')

/** The cleaned campaign rules of balance.modes.<campaign mode> (defaults when a number is missing / bad) */
export function campaignRules(m) {
  const num = (v, d, lo = 0, hi = Infinity) => (Number.isFinite(v) && v >= lo && v <= hi ? v : d);
  const variants = {};
  for (const [k, v] of Object.entries(m?.variants && typeof m.variants === 'object' ? m.variants : {})) {
    if (ID_RE.test(k) && v && typeof v === 'object') variants[k] = { sightShare: num(v.sightShare, 1, 0.05, 1) };
  }
  return {
    maxUnits: Math.floor(num(m?.maxUnits, 16, 1, 64)),        // mechs beside the player (slots, phone performance)
    maxVehicles: Math.floor(num(m?.maxVehicles, 16, 0, 64)),  // [C95] vehicles of a mission (sim.vehicles.list)
    maxAircraft: Math.floor(num(m?.maxAircraft, 12, 0, 64)),  // [C97] aircraft of a mission (in sim.vehicles.list too)
    trainingDamageFactor: num(m?.trainingDamageFactor, 1, 0, 1),   // training: x every hit on the player
    trainingCoreFloor: num(m?.trainingCoreFloor, 0, 0, 1),      // training: the core never drops below this HP share
    damagedPartShare: num(m?.damagedPartShare, 1, 0.01, 1),     // damagedMech: HP share of a part the script does not name
    bossShieldStep: num(m?.bossShieldStep, 0, 0, 10),          // x (1 + bossShield effect x step) of a boss's shield
    zoneEnemySeconds: num(m?.zoneEnemySeconds, 0, 0, 600),      // defend a zone: an enemy inside this long = failed
    allyFollowDistance: num(m?.allyFollowDistance, 0, 0, 1000),   // allies that see no enemy keep within this of the player (m)
    radioSeconds: num(m?.radioSeconds, 4, 0.5, 60),             // radio line without its own duration
    retreatSeconds: num(m?.retreatSeconds, 8, 0.5, 120),        // [C98] a withdrawing unit may leave the scene after this (s), unseen
    retreatMaxSeconds: num(m?.retreatMaxSeconds, 25, 0.5, 600), // [C98 follow-up] ... and leaves after this even in sight (smoke)
    retreatSightDistance: num(m?.retreatSightDistance, 160, 0, 2000),   // [C98 follow-up] the player sees it within this (m)
    retreatViewDeg: num(m?.retreatViewDeg, 70, 0, 180),        // [C98 follow-up] ... and within this of its torso heading (deg)
    retreatMinMobility: num(m?.retreatMinMobility, 0.5, 0, 1),   // [C98 QA2] a withdrawing unit walks at least at this leg speed share
    // [C98 parley] a rival begs to be let go (docs/campaign/kowacz-parley.md): default thresholds, the player's fire block
    // (>= PARLEY_MIN_HOLD s) and the time to decide after it
    parley: {
      at: num(m?.parley?.at, 0.35, 0.01, 0.99),
      ejectAt: num(m?.parley?.ejectAt, 0.2, 0.01, 0.99),
      holdFireSeconds: num(m?.parley?.holdFireSeconds, PARLEY_MIN_HOLD, PARLEY_MIN_HOLD, 30),
      decideSeconds: num(m?.parley?.decideSeconds, 8, 1, 60),
    },
    bossRageRangeShare: num(m?.bossRageRangeShare, 0.6, 0.05, 1),   // [C101] a raging boss keeps this share of its preferred range
    variants,                                                  // { night: { sightShare }, storm: ... } AI sight range
    onFoot: onFootRules(m?.onFoot),                            // [C94] the pedestrian (onFoot.js)
  };
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const finite = (v) => typeof v === 'number' && Number.isFinite(v);

/** A point { x, z, yawDeg } or null */
function point(p) {
  if (!isObj(p) || !finite(p.x) || !finite(p.z)) return null;
  return { x: p.x, z: p.z, yawDeg: finite(p.yawDeg) ? p.yawDeg : 0 };
}

/**
 * [C94] Script outroBoot: true (the systems start in the mech the player has) or { group, unit? } (the player first takes
 * that unit's place - boardMech, called by the Arena after the round is decided). null = none (the usual power-down).
 */
function cleanOutroBoot(v, groupOf) {
  if (v === true) return Object.freeze({ index: -1, unit: 0 });
  if (!isObj(v)) return null;
  const gi = groupOf(v.group, 'outroBoot');
  if (gi < 0) return null;
  return Object.freeze({ index: gi, unit: Number.isInteger(v.unit) && v.unit >= 0 ? v.unit : 0 });
}

/** [C94] Script props: [{ piece, x, z, rot (0/90/180/270), scale }] (frozen; bad entries reported and left out) */
function cleanProps(list, problems) {
  if (list === undefined) return [];
  if (!Array.isArray(list)) { problems.push('props: not a list'); return []; }
  const out = [];
  for (const [i, p] of list.entries()) {
    if (out.length >= MAX_PROPS) { problems.push(`props: over ${MAX_PROPS}`); break; }
    const rot = p?.rot ?? 0;
    if (!isObj(p) || typeof p.piece !== 'string' || !ID_RE.test(p.piece) || !finite(p.x) || !finite(p.z)
      || ![0, 90, 180, 270].includes(rot) || (p.scale !== undefined && !(finite(p.scale) && p.scale > 0))) {
      problems.push(`props[${i}]: needs piece, x, z (rot 0/90/180/270, scale > 0)`);
      continue;
    }
    out.push(Object.freeze({ piece: p.piece, x: p.x, z: p.z, rot, scale: p.scale ?? 1 }));
  }
  return out;
}

/**
 * [C98] A group's retreat: { hp, x, z, seconds } (frozen) or null (none / unusable: reported). first = the group's first
 * point (the default place it withdraws to).
 */
function cleanRetreat(r, isVehicle, first, rules, problems, id) {
  if (r === undefined || r === null) return null;
  if (isVehicle) { problems.push(`group ${id}: retreat is for mech groups only`); return null; }
  if (!isObj(r) || !finite(r.hp) || !(r.hp > 0 && r.hp < 1)) { problems.push(`group ${id}: retreat needs hp (0..1)`); return null; }
  const named = finite(r.x) && finite(r.z);
  if (!named && !first) return null;   // no point at all: the group already reported "no spawn points"
  const seconds = finite(r.seconds) && r.seconds > 0 ? r.seconds : rules.retreatSeconds;
  return Object.freeze({
    hp: r.hp,
    x: named ? r.x : first.x,
    z: named ? r.z : first.z,
    seconds,
    maxSeconds: Math.max(seconds, finite(r.maxSeconds) && r.maxSeconds > 0 ? r.maxSeconds : rules.retreatMaxSeconds),
  });
}

/**
 * [C98 parley] A group's parley: { at, ejectAt, choice } (frozen; times from rules.parley) or null (none / unusable:
 * reported). Needs the group's retreat (where a spared unit walks off).
 */
function cleanParley(p, isVehicle, retreat, rules, problems, id) {
  if (p === undefined || p === null) return null;
  if (isVehicle) { problems.push(`group ${id}: parley is for mech groups only`); return null; }
  if (!isObj(p) || typeof p.choice !== 'string' || !FLAG_KEY_RE.test(p.choice)) { problems.push(`group ${id}: parley needs a choice id`); return null; }
  if (!retreat) { problems.push(`group ${id}: parley needs retreat (where a spared unit goes)`); return null; }
  const share = (v, d) => (finite(v) && v > 0 && v < 1 ? v : d);
  const at = share(p.at, rules.parley.at);
  const ejectAt = share(p.ejectAt, rules.parley.ejectAt);
  if (!(ejectAt < at)) { problems.push(`group ${id}: parley ejectAt must be below at`); return null; }
  return Object.freeze({ at, ejectAt, choice: p.choice, holdFireSeconds: rules.parley.holdFireSeconds,
    decideSeconds: rules.parley.decideSeconds });
}

/**
 * [C98 parley] `ifFlag` of a group / objective / trigger: { <campaign flag id>: value | [values] } - true when every named
 * flag of the save (ctx.campaignFlags, profile.campaign.flags) has that value (one of them); none = always. A flag the
 * save lacks matches nothing. [C100] A value "!x" = the flag is not x (a missing flag included): W4 Kowacz's usual mech
 * { kowaczZ4: "!refused" } also when Z4 left no flag.
 */
export function flagConditionHolds(cond, campaignFlags) {
  if (cond === undefined || cond === null) return true;
  if (!isObj(cond)) return false;
  for (const [k, v] of Object.entries(cond)) {
    const have = campaignFlags[k];
    if (typeof v === 'string' && v.startsWith('!')) { if (have === v.slice(1)) return false; continue; }   // [C100] negation
    if (typeof have !== 'string') return false;
    if (Array.isArray(v) ? !v.includes(have) : v !== have) return false;
  }
  return true;
}

/**
 * [C101] A script cutscene: an id string, or a list [{ id, ifFlag? }] - the first entry whose ifFlag holds for the save's
 * flags (an entry without ifFlag always holds: put it last). null = none.
 */
function pickCutscene(v, campaignFlags, problems) {
  if (typeof v === 'string') return v;
  if (v !== undefined && v !== null && !Array.isArray(v)) { problems.push('cutscenes: an id or a list of { id, ifFlag? }'); return null; }
  if (!Array.isArray(v)) return null;
  // [C101 QA] the whole list is checked first (a bad entry after the chosen one is still reported), then the first that holds
  let pick = null;
  for (const e of v) {
    const ok = isObj(e) && typeof e.id === 'string';
    if (!ok) problems.push('cutscenes: an entry needs an id');
    else if (e.ifFlag !== undefined && !isObj(e.ifFlag)) problems.push(`cutscenes: ${e.id}: ifFlag must be an object`);
    if (ok && pick === null && flagConditionHolds(e.ifFlag, campaignFlags)) pick = e.id;
  }
  return pick;
}

/** [C99] A group value per difficulty (speedShare, damageOut): number or { <difficulty choice>: number } for this
 * choice, clamped to lo..hi; missing = 1 (no change) */
function groupByDifficulty(v, choice, lo, hi) {
  const raw = typeof v === 'number' ? v : (v && typeof v === 'object' && typeof choice === 'string' ? v[choice] : undefined);
  return typeof raw === 'number' && Number.isFinite(raw) ? Math.min(hi, Math.max(lo, raw)) : 1;
}

/** `if` of a group / objective / trigger: true when it applies with these flags ('flag' on, '!flag' off; none = always) */
export function conditionHolds(cond, flags) {
  if (cond === undefined || cond === null || cond === '') return true;
  if (typeof cond !== 'string') return false;
  const not = cond.startsWith('!');
  const key = not ? cond.slice(1) : cond;
  const on = flags[key] === true;
  return not ? !on : on;
}

/**
 * The plan of a mission. ctx = { mission: id, script, effects?: { key: total }, conditions?: [id], variant?: id,
 * difficulty?: choice id (easy | normal | hard, [C96]), chapter?: the mission's chapter id (its difficulty profile),
 * campaignFlags?: { flag: value } ([C98 parley] profile.campaign.flags, for ifFlag) }.
 * mechOk(id) = the balance has this mech. Never throws: what cannot be used is left out and listed in problems.
 * Returns { plan, problems }: plan = null when the script is unusable (no object, no objective left).
 */
export function planCampaign(modeRules, ctx, mechOk = () => true, vehicleOk = null, aircraftOk = null) {
  // [C95] vehicleOk(id) = the balance knows the vehicle type (null = any id of the right shape: match.js does not pass
  // one yet - src/campaign/mission.js checks the types before a mission starts); [C97] aircraftOk(id) the same for
  // balance.aircraft.types
  const problems = [];
  const rules = campaignRules(modeRules);
  const script = isObj(ctx?.script) ? ctx.script : null;
  if (!script) return { plan: null, problems: ['script: not an object'] };
  const effects = {};
  for (const [k, v] of Object.entries(isObj(ctx.effects) ? ctx.effects : {})) if (finite(v)) effects[k] = Math.trunc(v);
  const flags = {};
  for (const k of FLAG_EFFECTS) flags[k] = (effects[k] ?? 0) > 0;
  // [C98 parley] the save's campaign flags (profile.campaign.flags: parley outcomes) for `ifFlag`
  const campaignFlags = {};
  for (const [k, v] of Object.entries(isObj(ctx.campaignFlags) ? ctx.campaignFlags : {})) if (ID_RE.test(k) && typeof v === 'string') campaignFlags[k] = v;
  const conditions = new Set(Array.isArray(ctx.conditions) ? ctx.conditions.filter((c) => typeof c === 'string') : []);
  const variant = typeof ctx.variant === 'string' && ID_RE.test(ctx.variant) ? ctx.variant : null;
  const unsupported = [];
  // [C94] onFoot is supported now (the pedestrian, onFoot.js); script `onFoot: true` starts on foot without the condition
  if (script.onFoot === true) conditions.add(CONDITION.ON_FOOT);
  // [C95] the effect tanks changes the vehicle groups that name it; a script without one only records it
  const tanksUsed = (Array.isArray(script.groups) ? script.groups : []).some((g) => isObj(g) && g.effect === 'tanks'
    && g.kind === UNIT_KIND.VEHICLE && typeof g.vehicle === 'string');
  if ((effects.tanks ?? 0) !== 0 && !tanksUsed) unsupported.push('tanks');
  // [C96] the difficulty levers of this mission (once, pure)
  const levers = computeCampaignDifficulty(modeRules?.difficultyRules, { choice: ctx.difficulty ?? null, chapter: ctx.chapter ?? null,
    override: script.difficulty ?? null, baseAi: typeof modeRules?.difficulty === 'string' ? modeRules.difficulty : null });
  // [C96] difficulty flags for `if` (groups / objectives / triggers): 'hard' / 'easy' / 'normal' = the player's choice, '!hard'
  // = any other. A fixed profile (prologue) counts as the default choice. A script adds units on hard with a group of its own
  // (`if: "hard"`, its own spawn points), since enemyCount cannot add units past a group's points.
  const choiceNow = levers.fixed ? DEFAULT_DIFFICULTY_CHOICE : levers.choice;   // [C99] also picks speedShare / damageOut
  for (const id of difficultyChoices(modeRules?.difficultyRules)) {
    if (!Object.hasOwn(flags, id)) flags[id] = id === choiceNow;
  }

  // zones
  const zones = [];
  const zoneIndex = {};
  for (const [id, z] of Object.entries(isObj(script.zones) ? script.zones : {})) {
    if (!ID_RE.test(id) || !isObj(z) || !finite(z.x) || !finite(z.z)) { problems.push(`zone ${id}: bad`); continue; }
    if (finite(z.r) && z.r > 0) zones.push({ id, x: z.x, z: z.z, circle: true, r: z.r, hw: z.r, hd: z.r });
    else if (finite(z.w) && finite(z.d) && z.w > 0 && z.d > 0) zones.push({ id, x: z.x, z: z.z, circle: false, r: Math.hypot(z.w, z.d) / 2, hw: z.w / 2, hd: z.d / 2 });
    else { problems.push(`zone ${id}: needs r or w + d`); continue; }
    zoneIndex[id] = zones.length - 1;
  }
  const zoneOf = (id, where) => {
    if (id === undefined || id === null) return -1;
    if (Object.hasOwn(zoneIndex, id)) return zoneIndex[id];
    problems.push(`${where}: unknown zone "${id}"`);
    return -2;
  };

  // [C95] routes (vehicles): { id: [{ x, z }] } -> plan.routes [{ id, points }]
  const routes = [];
  const routeIndex = {};
  for (const [id, pts] of Object.entries(isObj(script.routes) ? script.routes : {})) {
    const points = (Array.isArray(pts) ? pts : []).map(point).filter(Boolean).map((p) => Object.freeze({ x: p.x, z: p.z }));
    if (!ID_RE.test(id) || points.length === 0) { problems.push(`route ${id}: bad id or no points`); continue; }
    routeIndex[id] = routes.length;
    routes.push(Object.freeze({ id, points: Object.freeze(points) }));
  }

  // groups -> units (mech slots after the player, in group order); [C95] vehicle groups -> vehicles
  const groups = [];
  const groupIndex = {};
  const units = [];
  const vehicles = [];
  let groundCount = 0, airCount = 0;   // [C97] plan.vehicles holds both: maxVehicles bounds the ground ones, maxAircraft the others
  const bands = [];
  const bossFactor = Math.max(0, 1 + (effects[BOSS_SHIELD_EFFECT] ?? 0) * rules.bossShieldStep);
  // [C96 QA] the difficulty's extra units (enemyCount above the group's own count) never take a cap slot (maxUnits /
  // maxVehicles / maxAircraft) a later group needs: every group's count without the difficulty is reserved first
  const poolOf = (g) => (g.kind === UNIT_KIND.VEHICLE ? 'ground' : g.kind === UNIT_KIND.AIRCRAFT ? 'air' : 'mech');
  // [C99 QA] a group's effectMax (whole >= 0) caps what a positive effect adds to it (R5: +1 per hunter group at most)
  const effectAdd = (g) => {
    const e = effects[g.effect] ?? 0;
    return e > 0 && Number.isInteger(g.effectMax) && g.effectMax >= 0 ? Math.min(e, g.effectMax) : e;
  };
  const baseCount = (g) => {
    let c = Number.isInteger(g.count) && g.count >= 0 ? g.count : 1;
    if (COUNT_EFFECTS.includes(g.effect)) c += effectAdd(g);
    if (!conditionHolds(g.if, flags) || !flagConditionHolds(g.ifFlag, campaignFlags)) c = 0;   // [C98 parley] ifFlag
    if (g.kind === UNIT_KIND.VEHICLE && typeof g.vehicle !== 'string') c = 0;
    if (g.kind === UNIT_KIND.AIRCRAFT && typeof g.aircraft !== 'string') c = 0;
    return Math.max(0, Math.min(c, Array.isArray(g.points) ? g.points.length : 0));
  };
  const reserved = { mech: 0, ground: 0, air: 0 };
  for (const g of Array.isArray(script.groups) ? script.groups : []) if (isObj(g)) reserved[poolOf(g)] += baseCount(g);
  for (const g of Array.isArray(script.groups) ? script.groups : []) {
    const id = g?.id;
    if (!isObj(g) || typeof id !== 'string' || !ID_RE.test(id) || Object.hasOwn(groupIndex, id)) { problems.push(`group ${id}: bad or repeated id`); continue; }
    const side = Object.values(SIDE).includes(g.side) ? g.side : null;
    if (!side) { problems.push(`group ${id}: unknown side "${g.side}"`); continue; }
    const kind = g.kind ?? UNIT_KIND.MECH;
    const points = (Array.isArray(g.points) ? g.points : []).map(point).filter(Boolean);
    if (points.length === 0) problems.push(`group ${id}: no spawn points`);
    let count = Number.isInteger(g.count) && g.count >= 0 ? g.count : 1;
    const effect = typeof g.effect === 'string' ? g.effect : null;
    if (effect !== null && !COUNT_EFFECTS.includes(effect)) problems.push(`group ${id}: unknown effect "${effect}"`);
    else if (effect) count += effectAdd(g);   // [C99 QA] effectMax
    if (!conditionHolds(g.if, flags) || !flagConditionHolds(g.ifFlag, campaignFlags)) count = 0;   // [C98 parley] ifFlag
    if (side === SIDE.ENEMIES) count = scaledCount(count, levers.enemyCount);   // [C96] before the points bound it
    // [C95] a vehicle group names its type; one without (and aircraft: block K7) is still unsupported
    const vehicle = kind === UNIT_KIND.VEHICLE && typeof g.vehicle === 'string' && ID_RE.test(g.vehicle) ? g.vehicle : null;
    // [C97] an aircraft group names its type (balance.aircraft.types); one without is still unsupported
    const aircraft = kind === UNIT_KIND.AIRCRAFT && typeof g.aircraft === 'string' && ID_RE.test(g.aircraft) ? g.aircraft : null;
    if (kind !== UNIT_KIND.MECH && !vehicle && !aircraft) {
      if (count > 0) unsupported.push(`${kind}:${id}`);
      count = 0;
    }
    if (count > points.length) count = points.length;   // the script's points bound the group
    if (count < 0) count = 0;
    {   // [C96 QA] the surplus only into slots no later group's own count needs
      const pool = poolOf(g);
      const base = baseCount(g);
      reserved[pool] -= base;
      if (count > base) {
        const cap = pool === 'ground' ? rules.maxVehicles : pool === 'air' ? rules.maxAircraft : rules.maxUnits;
        const used = pool === 'ground' ? groundCount : pool === 'air' ? airCount : units.length;
        count = Math.max(base, Math.min(count, cap - used - Math.max(0, reserved[pool])));
      }
    }
    let mech = typeof g.mech === 'string' ? g.mech : null;
    let behavior = BEHAVIOR.GUARD, route = -1;
    let airZone = -1;   // [C97] an aircraft group's target zone
    if (vehicle) {
      mech = null;
      if (count > 0 && vehicleOk && !vehicleOk(vehicle)) { problems.push(`group ${id}: unknown vehicle "${vehicle}"`); count = 0; }
      if (g.behavior !== undefined && !Object.hasOwn(BEHAVIOR_IDS, g.behavior)) problems.push(`group ${id}: unknown behavior "${g.behavior}"`);
      else if (g.behavior !== undefined) behavior = BEHAVIOR_IDS[g.behavior];
      if (g.route !== undefined) {
        if (Object.hasOwn(routeIndex, g.route)) route = routeIndex[g.route];
        else problems.push(`group ${id}: unknown route "${g.route}"`);
      }
      if ((behavior === BEHAVIOR.ESCORT || behavior === BEHAVIOR.PATROL) && route < 0) problems.push(`group ${id}: ${g.behavior} needs a route`);
      if (groundCount + count > rules.maxVehicles) {
        problems.push(`group ${id}: over maxVehicles ${rules.maxVehicles}`);
        count = Math.max(0, rules.maxVehicles - groundCount);
      }
      groundCount += count;
    } else if (aircraft) {   // [C97]
      mech = null;
      if (count > 0 && aircraftOk && !aircraftOk(aircraft)) { problems.push(`group ${id}: unknown aircraft "${aircraft}"`); count = 0; }
      behavior = AIR_BEHAVIOR.RAID;
      if (g.behavior !== undefined && !Object.hasOwn(AIR_BEHAVIOR_IDS, g.behavior)) problems.push(`group ${id}: unknown behavior "${g.behavior}"`);
      else if (g.behavior !== undefined) behavior = AIR_BEHAVIOR_IDS[g.behavior];
      if (g.route !== undefined) {
        if (Object.hasOwn(routeIndex, g.route)) route = routeIndex[g.route];
        else problems.push(`group ${id}: unknown route "${g.route}"`);
      }
      airZone = zoneOf(g.target, `group ${id} target`);
      if ((behavior === AIR_BEHAVIOR.RAID || behavior === AIR_BEHAVIOR.ORBIT) && airZone < 0) {
        if (airZone === -1) problems.push(`group ${id}: ${g.behavior ?? 'raid'} needs a target zone`);
        count = 0;
      }
      if (behavior === AIR_BEHAVIOR.PATROL && route < 0) problems.push(`group ${id}: patrol needs a route`);
      if (airCount + count > rules.maxAircraft) {
        problems.push(`group ${id}: over maxAircraft ${rules.maxAircraft}`);
        count = Math.max(0, rules.maxAircraft - airCount);
      }
      airCount += count;
    } else {
      if (count > 0 && (!mech || !mechOk(mech))) { problems.push(`group ${id}: unknown mech "${mech}"`); count = 0; }
      if (units.length + count > rules.maxUnits) {
        problems.push(`group ${id}: over maxUnits ${rules.maxUnits}`);
        count = Math.max(0, rules.maxUnits - units.length);
      }
    }
    let team = side === SIDE.ALLIES ? TEAM_PLAYER : TEAM_ENEMY;
    if (side === SIDE.NEUTRAL) {
      const band = typeof g.band === 'string' && ID_RE.test(g.band) ? g.band : DEFAULT_BAND;
      if (!bands.includes(band)) bands.push(band);
      team = FIRST_NEUTRAL_TEAM + bands.indexOf(band);
    }
    const shield = finite(g.shield) ? Math.min(1, Math.max(0, g.shield)) : 0;
    const boss = g.boss === true;
    const retreat = cleanRetreat(g.retreat, kind !== UNIT_KIND.MECH, points[0] ?? null, rules, problems, id);   // [C98]
    const group = {
      id, side, team, neutral: side === SIDE.NEUTRAL, kind,
      vehicle: vehicle !== null || aircraft !== null,   // [C95] its units are vehicles (sim.vehicles.list), not mechs
      air: aircraft !== null,      // [C97] ... aircraft
      // mech index of its first unit (0 = the player); [C95] a vehicle group: index into plan.vehicles / sim.vehicles.list
      first: vehicle || aircraft ? vehicles.length : units.length + 1,
      count,
      atStart: g.spawn !== 'trigger',
      ai: g.ai !== false,
      protected: g.protected === true,
      boss,
      // share of a hit that gets through: 1 - shield (boss: x the bossShield effect)
      // [C96] a boss: / the bossHp lever (its effective HP)
      damageScale: (1 - Math.min(1, shield * (boss ? bossFactor : 1))) / (boss ? levers.bossHp : 1),
      // [C99] speedShare: a mech group's AI drives at most this share of its legs' speed (a number, or one per difficulty
      // choice { easy, normal, hard }; missing = 1). R5: the hunters are clearly slower than the damaged player on normal
      speedShare: groupByDifficulty(g.speedShare, choiceNow, ...GROUP_SPEED_SHARE),
      // [C99] damageOut: x every hit a unit of this group deals (mech: damage.js damageMech; vehicle: vehicles.js fireWeapon)
      damageOut: groupByDifficulty(g.damageOut, choiceNow, ...GROUP_DAMAGE_OUT),
      character: typeof g.character === 'string' ? g.character : null,
      follow: side === SIDE.ALLIES && g.follow !== false,   // [C92 QA] allies keep near the player (rules.allyFollowDistance)
      followWanted: g.follow !== false,   // [C100] follow once a side action makes the group allies
      retreat,   // [C98] null = fights to the end
      // [C98 parley] null = none; with one, the retreat starts only when the player spares the unit (campaign.js stepParley)
      parley: cleanParley(g.parley, kind !== UNIT_KIND.MECH, retreat, rules, problems, id),
      // [C101] the shield share the HUD shows, and the phases (boss.js): a phase's shield by the same formula as damageScale
      shieldShare: Math.min(1, shield * (boss ? bossFactor : 1)),
      phases: kind !== UNIT_KIND.MECH
        ? (g.phases !== undefined ? (problems.push(`group ${id}: phases are for mech groups only`), Object.freeze([])) : Object.freeze([]))
        : cleanBossPhases(g.phases, (sh) => {
          const share = Math.min(1, sh * (boss ? bossFactor : 1));
          return { shield: share, damageScale: (1 - share) / (boss ? levers.bossHp : 1) };
        }, problems, id),
    };
    groupIndex[id] = groups.length;
    groups.push(group);
    for (let k = 0; k < count; k++) {
      const p = points[k];
      if (vehicle) {   // [C95] the vehicles.js unit (createVehicles)
        vehicles.push({ group: groups.length - 1, team, neutral: group.neutral, protected: group.protected, ai: group.ai,
          type: vehicle, faction: typeof g.faction === 'string' && ID_RE.test(g.faction) ? g.faction : DEFAULT_FACTION,
          x: p.x, z: p.z, yawDeg: p.yawDeg, behavior, route,
          speed: finite(g.speed) && g.speed > 0 ? g.speed : 0, hpScale: finite(g.hp) && g.hp > 0 ? g.hp : 1 });
      } else if (aircraft) {   // [C97] the aircraft.js unit (a vehicle with air)
        vehicles.push({ group: groups.length - 1, team, neutral: group.neutral, protected: group.protected, ai: group.ai,
          type: aircraft, air: true, faction: typeof g.faction === 'string' && ID_RE.test(g.faction) ? g.faction : DEFAULT_FACTION,
          x: p.x, z: p.z, yawDeg: p.yawDeg, behavior, route, zone: airZone,
          passes: Number.isInteger(g.passes) && g.passes > 0 ? g.passes : 0,   // 0 = balance.aircraft.rules.defaultPasses
          alt: finite(g.alt) && g.alt > 0 ? g.alt : 0, slot: k, slots: count,
          speed: 0, hpScale: finite(g.hp) && g.hp > 0 ? g.hp : 1 });
      } else units.push({ group: groups.length - 1, team, mech, x: p.x, z: p.z, yawDeg: p.yawDeg, ai: group.ai });
    }
  }
  const groupOf = (id, where) => {
    if (typeof id === 'string' && Object.hasOwn(groupIndex, id)) return groupIndex[id];
    problems.push(`${where}: unknown group "${id}"`);
    return -1;
  };

  // objectives (ids first: next / triggers may point forward)
  const rawObjs = (Array.isArray(script.objectives) ? script.objectives : []).filter((o) => {
    const ok = isObj(o) && typeof o.id === 'string' && ID_RE.test(o.id) && Object.hasOwn(OBJ_TYPES, o.type);
    if (!ok) problems.push(`objective ${o?.id}: bad id or unknown type "${o?.type}"`);
    return ok;
  });
  const objIndex = {};
  rawObjs.forEach((o, i) => { if (Object.hasOwn(objIndex, o.id)) problems.push(`objective ${o.id}: repeated`); else objIndex[o.id] = i; });
  const objOf = (id, where) => {
    if (typeof id === 'string' && Object.hasOwn(objIndex, id)) return objIndex[id];
    problems.push(`${where}: unknown objective "${id}"`);
    return -1;
  };
  const objectives = rawObjs.map((o) => {
    const type = OBJ_TYPES[o.type];
    const where = `objective ${o.id}`;
    const zone = zoneOf(o.zone, where);
    const gl = (Array.isArray(o.groups) ? o.groups : []).map((gid) => groupOf(gid, where)).filter((i) => i >= 0);
    // [C96] survive / defend: x the holdTimer lever
    const hold = type === OBJ.SURVIVE || type === OBJ.DEFEND ? levers.holdTimer : 1;
    const seconds = finite(o.seconds) && o.seconds > 0 ? o.seconds * hold : 0;
    // [C99] search: its zones (zones [ids], or zone alone) = places to stay `seconds` each (not the holdTimer lever: the
    // player's own work), progress kept per zone in sim.campaign.search from areaBase
    let areas = [];
    if (type === OBJ.SEARCH) {
      const ids = Array.isArray(o.zones) ? o.zones : o.zone !== undefined ? [o.zone] : [];
      areas = ids.map((zid) => zoneOf(zid, where)).filter((zi) => zi >= 0);
    }
    const broken = [];   // a broken objective is switched off (never starts, never needed), the script is reported
    if (type === OBJ.SEARCH && (areas.length === 0 || seconds <= 0)) broken.push('needs zones and seconds');   // [C99]
    if ((type === OBJ.REACH || type === OBJ.ESCORT) && zone < 0) broken.push('needs a zone');
    if ((type === OBJ.DESTROY || type === OBJ.BOSS || type === OBJ.ESCORT) && gl.length === 0) broken.push('needs groups');
    if ((type === OBJ.SURVIVE || type === OBJ.DEFEND) && seconds <= 0) broken.push('needs seconds');
    if (type === OBJ.DEFEND && zone < 0 && gl.length === 0) broken.push('needs a zone or groups to defend');
    if (type === OBJ.RAID && (zone < 0 || gl.length === 0)) broken.push('needs a zone and the raider groups');   // [C97]
    if (type === OBJ.SHOOT_DOWN && gl.length === 0) broken.push('needs groups');                                // [C97]
    if (typeof o.text !== 'string' || !KEY_RE.test(o.text)) problems.push(`${where}: bad text key`);
    for (const b of broken) problems.push(`${where}: ${b}`);
    return {
      id: o.id, type, text: typeof o.text === 'string' ? o.text : '', brief: typeof o.brief === 'string' ? o.brief : null,
      zone: zone >= 0 && type !== OBJ.SEARCH ? zone : -1, groups: gl, seconds,
      // [C99] search: zone indices to stay in, the first slot of their progress (sim.campaign.search), contested (m: a
      // living enemy this near the player halts the progress; 0 = never)
      areas, areaBase: 0, contested: type === OBJ.SEARCH && finite(o.contested) && o.contested > 0 ? o.contested : 0,
      // [C95] escort: failed once this many of its units are destroyed (0 = only when all are)
      losses: type === OBJ.ESCORT && Number.isInteger(o.losses) && o.losses > 0 ? o.losses : 0,
      // [C97] raid: the zone's integrity (HP); shootDown: how many to shoot down (0 = every unit of its groups)
      hp: type === OBJ.RAID ? (finite(o.hp) && o.hp > 0 ? o.hp : DEFAULT_RAID_HP) : 0,
      count: type === OBJ.SHOOT_DOWN && Number.isInteger(o.count) && o.count > 0 ? o.count : 0,
      start: o.start === true, optional: o.optional === true,
      // false = switched off by a flag (or broken): never starts, never needed
      enabled: broken.length === 0 && conditionHolds(o.if, flags) && flagConditionHolds(o.ifFlag, campaignFlags),   // [C98 parley] ifFlag
      next: [],
      rawNext: Array.isArray(o.next) ? o.next : [],
    };
  });
  let searchSlots = 0;   // [C99] progress slots of every search objective's zones
  for (const o of objectives) {
    o.next = o.rawNext.map((id) => objOf(id, `objective ${o.id} next`)).filter((i) => i >= 0);
    delete o.rawNext;
    o.areaBase = searchSlots;
    searchSlots += o.areas.length;
  }

  // radio lines + triggers
  const radio = [];
  const triggers = [];
  for (const [ti, tr] of (Array.isArray(script.triggers) ? script.triggers : []).entries()) {
    const where = `trigger ${tr?.id ?? ti}`;
    if (!isObj(tr) || !isObj(tr.on) || !Object.hasOwn(TRIG_TYPES, tr.on.type)) { problems.push(`${where}: bad "on"`); continue; }
    const on = TRIG_TYPES[tr.on.type];
    let a = -1, b = -1;
    let s = finite(tr.on.s) && tr.on.s >= 0 ? tr.on.s : 0;
    if (on === TRIG.ENTER) a = zoneOf(tr.on.zone, where);
    else if (on === TRIG.OBJ_DONE || on === TRIG.OBJ_START || on === TRIG.OBJ_FAILED) a = objOf(tr.on.objective, where);
    else if (on === TRIG.GROUP_DESTROYED || on === TRIG.UNIT_DESTROYED) a = groupOf(tr.on.group, where);
    // [C99] unit "any" (-1) = the first unit of the group destroyed, whichever it is
    if (on === TRIG.UNIT_DESTROYED) b = tr.on.unit === 'any' ? -1 : Number.isInteger(tr.on.unit) && tr.on.unit >= 0 ? tr.on.unit : 0;
    if (on === TRIG.RETREATED) {   // [C98] a = group, b = unit (-1 = any of it)
      a = groupOf(tr.on.group, where);
      b = Number.isInteger(tr.on.unit) && tr.on.unit >= 0 ? tr.on.unit : -1;
      if (a >= 0 && !groups[a].retreat) problems.push(`${where}: group "${tr.on.group}" has no retreat`);
    }
    if (on === TRIG.SEARCHED) {   // [C99] a = search objective, b = index into its areas (-1 = any of its zones)
      a = objOf(tr.on.objective, where);
      b = -1;
      if (a >= 0 && objectives[a].type !== OBJ.SEARCH) { problems.push(`${where}: objective "${tr.on.objective}" is no search`); continue; }
      if (a >= 0 && tr.on.zone !== undefined) {
        const zi = zoneOf(tr.on.zone, where);
        b = objectives[a].areas.indexOf(zi);
        if (b < 0) { if (zi >= 0) problems.push(`${where}: zone "${tr.on.zone}" is not searched by "${tr.on.objective}"`); continue; }
      }
    }
    if (on === TRIG.PARLEY) {   // [C98 parley] a = group, b = unit (-1 = any), s = outcome code (PARLEY.*; default start)
      a = groupOf(tr.on.group, where);
      b = Number.isInteger(tr.on.unit) && tr.on.unit >= 0 ? tr.on.unit : -1;
      const outcome = tr.on.outcome ?? 'start';
      if (!Object.hasOwn(PARLEY_OUTCOMES, outcome)) { problems.push(`${where}: parley outcome "${outcome}" (${Object.keys(PARLEY_OUTCOMES).join(' | ')})`); continue; }
      s = PARLEY_OUTCOMES[outcome];
      if (a >= 0 && !groups[a].parley) problems.push(`${where}: group "${tr.on.group}" has no parley`);
    }
    if (on === TRIG.BOSS_PHASE) {   // [C101] a = group, b = unit (-1 = any), s = phase (1..its phase count)
      a = groupOf(tr.on.group, where);
      b = Number.isInteger(tr.on.unit) && tr.on.unit >= 0 ? tr.on.unit : -1;
      s = Number.isInteger(tr.on.phase) && tr.on.phase >= 1 ? tr.on.phase : 0;
      if (a >= 0 && !(s >= 1 && s <= groups[a].phases.length)) { problems.push(`${where}: bossPhase needs phase 1..${groups[a].phases.length} of "${tr.on.group}"`); continue; }
    }
    if (on === TRIG.GROUP_ENTER) {   // [C95] a = group, b = zone
      a = groupOf(tr.on.group, where);
      b = zoneOf(tr.on.zone, where);
      if (b < 0) { if (b === -1) problems.push(`${where}: groupEnter needs a zone`); continue; }
    }
    if (on === TRIG.TIME && !(s > 0)) s = 0;
    if ((on === TRIG.ENTER || on === TRIG.OBJ_DONE || on === TRIG.OBJ_START || on === TRIG.OBJ_FAILED
      || on === TRIG.GROUP_DESTROYED || on === TRIG.UNIT_DESTROYED || on === TRIG.GROUP_ENTER || on === TRIG.RETREATED
      || on === TRIG.SEARCHED || on === TRIG.BOSS_PHASE || on === TRIG.PARLEY) && a < 0) continue;   // [C101] bossPhase; [C98] parley
    const actions = [];
    for (const act of Array.isArray(tr.do) ? tr.do : []) {
      const type = isObj(act) ? ACT_TYPES[act.type] : undefined;
      if (!type) { problems.push(`${where}: unknown action "${act?.type}"`); continue; }
      if (type === ACT.SPAWN) { const gi = groupOf(act.group, where); if (gi >= 0) actions.push({ type, index: gi }); }
      else if (type === ACT.OBJECTIVE) { const oi = objOf(act.objective, where); if (oi >= 0) actions.push({ type, index: oi }); }
      else if (type === ACT.RADIO) {
        const speaker = typeof act.speaker === 'string' && (act.speaker === RADIO_SPEAKER_MERC || ID_RE.test(act.speaker)) ? act.speaker : null;
        if (!speaker || typeof act.key !== 'string' || !KEY_RE.test(act.key)) { problems.push(`${where}: radio needs speaker + key`); continue; }
        // the C93 shape (docs/blocks/C92.md "Rozhraní s C93"): { kind, speaker, key, duration? }
        const line = { kind: 'radio', speaker, key: act.key };
        if (finite(act.duration) && act.duration > 0) line.duration = act.duration;
        radio.push(line);
        // [C101 QA] stage? = an objective id: the line is said only while that objective is not over yet (idle / active);
        // once it is done / failed the line is outdated and skipped (a fast player never hears a stage's chatter late)
        const stage = act.stage === undefined ? -1 : objOf(act.stage, where);
        actions.push({ type, index: radio.length - 1, stage });
      } else if (type === ACT.LOSE) {
        const reason = typeof act.reason === 'string' && Object.values(FAIL).includes(act.reason) ? act.reason : FAIL.SCRIPT;
        // [C99] text = own i18n key of the failure (HUD); note = the frozen end notice (kind 'end' = NOTICE.END of campaign.js)
        const text = typeof act.text === 'string' && KEY_RE.test(act.text) ? act.text : null;
        if (act.text !== undefined && !text) problems.push(`${where}: lose text must be an i18n key`);
        actions.push({ type, reason, text, note: text ? Object.freeze({ kind: 'end', success: false, reason, text }) : null });
      }
      // [C94] on foot: board / destroy need a group, exitMech may name one (its stand-in unit); blast needs a point
      else if (type === ACT.BOARD || type === ACT.DESTROY || type === ACT.EXIT_MECH) {
        const named = act.group !== undefined;
        const gi = named ? groupOf(act.group, where) : -1;
        if (gi < 0 && (named || type !== ACT.EXIT_MECH)) { if (!named) problems.push(`${where}: ${act.type} needs a group`); continue; }
        const unit = Number.isInteger(act.unit) && act.unit >= 0 ? act.unit : 0;
        if (type === ACT.EXIT_MECH && act.mech !== undefined && !Object.values(EXIT_MECH).includes(act.mech)) {
          problems.push(`${where}: exitMech mech "${act.mech}" (stay | explode)`);
        }
        // [C99 QA] exitMech toward: zone id = the pedestrian steps out on the mech's side facing that zone, looking at it
        const toward = type === ACT.EXIT_MECH && act.toward !== undefined ? zoneOf(act.toward, `${where} toward`) : -1;
        actions.push({ type, index: gi, unit, explode: type === ACT.EXIT_MECH && act.mech === EXIT_MECH.EXPLODE, toward });
      } else if (type === ACT.BLAST) {
        if (!finite(act.x) || !finite(act.z)) { problems.push(`${where}: blast needs x + z`); continue; }
        actions.push({ type, x: act.x, z: act.z });
      } else if (type === ACT.SIDE) {   // [C100] the group's units change side: { index, side, team, neutral, follow }
        const gi = groupOf(act.group, where);
        if (gi < 0) continue;
        const side = Object.values(SIDE).includes(act.side) ? act.side : null;
        if (!side) { problems.push(`${where}: side needs side allies | enemies | neutral`); continue; }
        let team = side === SIDE.ALLIES ? TEAM_PLAYER : TEAM_ENEMY;
        if (side === SIDE.NEUTRAL) {
          const band = typeof act.band === 'string' && ID_RE.test(act.band) ? act.band : DEFAULT_BAND;
          if (!bands.includes(band)) bands.push(band);   // a new neutral team (match.js: teams = 2 + bands)
          team = FIRST_NEUTRAL_TEAM + bands.indexOf(band);
        }
        const follow = side === SIDE.ALLIES && (typeof act.follow === 'boolean' ? act.follow : groups[gi].followWanted);
        actions.push({ type, index: gi, side, team, neutral: side === SIDE.NEUTRAL, follow });
      } else actions.push({ type });
    }
    if (!conditionHolds(tr.if, flags) || !flagConditionHolds(tr.ifFlag, campaignFlags)) continue;   // switched off by a flag ([C98 parley] ifFlag)
    if (tr.ifUnits !== undefined) {   // [C99] ifUnits: group id = only when that group has units in this plan (effects / if)
      const gi = groupOf(tr.ifUnits, `${where} ifUnits`);
      if (gi < 0 || groups[gi].count === 0) continue;
    }
    // [C98 QA V5] emptyOk: a groupDestroyed / unitDestroyed trigger on a group / unit not in the plan fires at once (default:
    // never - campaign.js triggerMet)
    triggers.push({ on, a, b, s, delay: finite(tr.delay) && tr.delay > 0 ? tr.delay : 0, actions, emptyOk: tr.emptyOk === true });
  }

  if (objectives.length === 0) problems.push('script: no objective');
  if (!objectives.some((o) => o.start && o.enabled)) problems.push('script: no objective with start: true');
  const start = isObj(script.start) ? script.start : {};
  const partHp = {};
  for (const [k, v] of Object.entries(isObj(start.partHp) ? start.partHp : {})) if (finite(v)) partHp[k] = Math.min(1, Math.max(0.01, v));
  const plan = {
    id: typeof script.id === 'string' ? script.id : (ctx.mission ?? ''),
    mission: typeof ctx.mission === 'string' ? ctx.mission : null,
    rules,
    // [C96] the AI level after the difficulty choice (match.js: plan first); levers = campaignDifficulty.js result
    difficulty: levers.ai,
    levers,
    timeLimit: finite(script.timeLimit) && script.timeLimit > 0 ? script.timeLimit * levers.deadline : 0,
    player: point(script.player),
    variant,
    sightShare: variant && rules.variants[variant] ? rules.variants[variant].sightShare : 1,
    effects,
    flags,
    campaignFlags,   // [C98 parley] the save's flags this plan was made with (ifFlag)
    conditions: {
      training: conditions.has(CONDITION.TRAINING),
      damaged: conditions.has(CONDITION.DAMAGED),
      armDisabled: conditions.has(CONDITION.ARM_DISABLED),
      onFoot: conditions.has(CONDITION.ON_FOOT),
    },
    start: { partHp, armDisabled: typeof start.armDisabled === 'string' ? start.armDisabled : null },
    cutscenes: {   // [C101] an id, or a list [{ id, ifFlag? }]: the first whose ifFlag holds (V5: Kowacz's grudge outro)
      intro: pickCutscene(script.cutscenes?.intro, campaignFlags, problems),
      outro: pickCutscene(script.cutscenes?.outro, campaignFlags, problems),
    },
    // [C94] won: outro cutscene -> (the player boards unit `unit` of group `group`) -> the cockpit's systems start (Arena)
    outroBoot: cleanOutroBoot(script.outroBoot, groupOf),
    props: cleanProps(script.props, problems),   // [C94] visual map pieces (ArenaView adds them to the big map)
    zones, groups, units, objectives, triggers, radio, bands, unsupported,
    routes, vehicles,   // [C95] vehicle routes, vehicle units (vehicles.js createVehicles)
    searchSlots,        // [C99] progress slots of the search objectives' zones (sim.campaign.search)
  };
  return { plan: objectives.length > 0 ? plan : null, problems };
}

/** Is (x, z) inside zone z (plan.zones[i]) */
export function inZone(zone, x, z) {
  const dx = x - zone.x, dz = z - zone.z;
  return zone.circle ? dx * dx + dz * dz <= zone.r * zone.r : Math.abs(dx) <= zone.hw && Math.abs(dz) <= zone.hd;
}
