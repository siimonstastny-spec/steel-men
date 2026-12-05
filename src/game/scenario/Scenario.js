// Steel Men – mission scenario: part of the simulation (DESIGN 1, 4). world.scenario = new Scenario(world, def, opts) after
// Economy / Research / Production and the placement (scenarioPlacementJobs), before startSimulation.
//
// Per tick (end of World.update): timers, `after` queue, dialog queue, scripts. Every SCENARIO.evalEveryTicks
// (tick % n === 0): zone recount → heroes → built-in "all humans eliminated" → triggers (array order). Every
// SCENARIO.forcesEveryTicks: Forces.update(). Randomness only world.rng, time only world.tick, units in eid order.
// [UPR1] Once an outcome is decided (`outcome`) only the dialog queue runs on; the outcome is final (`ended`, missionEnd,
// Match ends the match) when the closing lines are over / skipped or after SCENARIO.endDialogMaxSeconds (#closing).
// Never reads the local player or UI; the UI listens (on / off) and asks snapshot().
//
// API for other modules (docs/notes/k1-interfaces.md): world, def, diff, data, teamOf(sideId), sideOf(team) → side def,
// teams(ref), units(ref), points(ref), markerRect(ref), tag(unit, tag), flags, counters, emit, victory, defeat,
// isCoopHuman(team), skipVote(team), cmdState. UI: on, off, snapshot(), mission, localHeroSlot(team), silent,
// coopStatus(team, out) [K7].
import { SCENARIO, SIM, VICTORY } from '../../config.js';
import { ScenarioEvents } from './ScenarioEvents.js';
import { Zones, isLive, lostFrom } from './Zones.js';
import { Triggers } from './Triggers.js';
import { Objectives } from './Objectives.js';
import { Heroes } from './Hero.js';
import { resolvePoints, markerBox } from './MissionSetup.js';
import { Forces } from './Forces.js';
import { installTech, allowTech } from './TechFilter.js';
import * as techFilter from './TechFilter.js'; // uninstallTech (K1b) – namespace: optional until K1b exports it
import { getScript } from './scripts/index.js';
import { setRelations, setRelation, hashRelations } from '../Alliances.js';
import { setScenarioContext } from '../../data/Stats.js';
import { dealDamage } from '../Combat.js';
import { clearQueue } from '../../units/OrderQueue.js';
import { coopStatus } from './coop/coopStatus.js'; // [K7] UI read of the co-op rules (docs/notes/k7-sim.md)
import './conditions.js';
import './actions.js';

const EMPTY = Object.freeze([]);
const UNIT_LISTS = ['mechs', 'vehicles', 'crews', 'structures'];
const byEid = (a, b) => (a.eid ?? 0) - (b.eid ?? 0);
const OUTCOME_CODE = { victory: 1, defeat: 2 };
const ROLE_GROUP = { '@players': 'player', '@enemies': 'enemy', '@allies': 'ally', '@neutral': 'neutral' };
// `destroy` of a unit without destroy() (crews): damage = max HP × this – no armour / resistance can absorb it
const DESTROY_OVERKILL = 1000;

// [K3a] Scenario extensions (k3a/index.js registers its state – docs/notes/k3a-forces.md). Created in the constructor
// in registration order (before the condition prepare hooks); per tick update(tick) before the timers, hashInto(mix),
// dispose(). Module order is the same on every client → deterministic.
const EXTENSIONS = [];
export function registerScenarioExtension(name, create) {
  if (!EXTENSIONS.some((e) => e.name === name)) EXTENSIONS.push({ name, create });
  // [K5] modules register in load order (main.js imports them in parallel) → sort by name: same order on every client
  EXTENSIONS.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

export class Scenario {
  /**
   * @param {import('../World.js').World} world
   * @param {object} def  validated MissionDef (MissionLoader.validateMission)
   * @param {{campaignId?: string, missionId?: string, difficulty?: string, coop?: boolean, diff?: object, data?: object,
   *   tech?: {teams: object[]}|null}} [opts]
   */
  constructor(world, def, opts = {}) {
    this.world = world;
    this.def = def;
    this.mission = def;
    this.campaignId = opts.campaignId ?? null;
    this.missionId = opts.missionId ?? def.id;
    this.difficulty = opts.difficulty ?? 'normal';
    this.coop = Boolean(opts.coop ?? def.coopActive);
    // [UPR2b] id of the running tutorial ('m01') or null: start choice (settings.campaign.tutorial → validateMission
    // def.tutorialActive), the same on every client; read by the condition `tutorial` and the UI TutorialCoach
    this.tutorial = def.tutorialActive ?? null;
    this.diff = opts.diff ?? {};
    this.data = opts.data ?? {};
    this.tech = opts.tech ?? null;
    this.events = new ScenarioEvents();
    this.teamCount = def.sides.length;
    this.startTick = 0;  // startSimulation resets world.tick to 0 right after construction
    this.outcome = null; // { outcome: 'victory' | 'defeat', reason } – decided (scenario logic stops)
    // [UPR1] closing dialog: a decided outcome becomes final (`ended`, event missionEnd, Match ends the match) only once the
    // queued dialog lines are over (or skipped), at the latest at endCapTick (SCENARIO.endDialogMaxSeconds)
    this.ended = false;
    this.endCapTick = 0;
    this.endWaitTicks = Math.max(0, Math.round((SCENARIO.endDialogMaxSeconds ?? 0) * SIM.tickRate));
    this.disposed = false;
    this.warned = new Set(); // console only, not simulation state
    this.evalEvery = Math.max(1, SCENARIO.evalEveryTicks);
    this.forcesEvery = Math.max(1, SCENARIO.forcesEveryTicks);

    // groups → ascending team lists (frozen, cached; roles never change during a mission)
    this.groups = new Map();
    this.arrayGroups = new WeakMap(); // ref arrays from the data (same object every evaluation) -> group
    this.humanTeams = Object.freeze(def.sides.filter((s) => s.seat === 'human').map((s) => s.team));
    this.sideById = new Map(def.sides.map((s) => [s.id, s]));

    // state (hashed)
    this.flags = { ...def.initialFlags };
    this.flagTicks = {};               // flag name -> tick it was last set true (time.since)
    this.counters = { ...def.initialCounters };
    this.cmdState = {};                // numbers only – scenario commands (K1d)
    this.timers = def.timers.map((t) => {
      const mul = t.lever ? (this.diff[t.lever] ?? 1) : 1;
      const duration = Math.max(0, Math.round((Number(t.seconds) || 0) * mul * SIM.tickRate));
      return { id: t.id, def: t, duration, left: duration, endTick: 0, running: false, expired: false };
    });
    this.timerById = new Map(this.timers.map((t) => [t.id, t]));
    this.pending = [];                 // `after` queue { due, seq, action }, sorted by (due, seq)
    this.pendingSeq = 0;
    this.dlgQueue = [];                // dialog lines (def objects) and their sequence numbers
    this.dlgSeqs = [];
    this.dlgHead = 0;
    this.dlgCurrent = null;
    this.dlgEnd = 0;
    this.dlgCurrentSeq = 0;
    this.dlgSeq = 0;
    this.skipVotes = 0;                // bit per team
    this.reveals = [];                 // { teams, ref, box, until } (until -1 = whole mission)
    this.aiModes = new Array(this.teamCount).fill(null);
    this.scripts = [];                 // { name, inst }

    // tags placed by MissionSetup (unit.scnTags)
    this.tagIndex = new Map();         // tag -> live units sorted by eid (dead ones are pruned every evaluation …)
    this.tagDead = new Map();          // tag -> … and counted here (`destroyed`)
    this.tagTeams = new Map();         // [capture] tag -> team of each member when it was tagged (parallel to tagIndex; lostFrom)
    for (const key of UNIT_LISTS) for (const u of world[key]) for (const tag of u.scnTags ?? EMPTY) this.#indexTag(u, tag);

    this.zones = new Zones(this);
    this.objectives = new Objectives(this, def.objectives);
    this.triggers = new Triggers(this, def.triggers);
    this.ext = []; // [K3a] extension instances (registerScenarioExtension)
    for (const e of EXTENSIONS) { const inst = e.create(this); if (inst) this.ext.push(inst); }
    this.#prepareTree();

    // relations (team pairs), tech, resources, difficulty multipliers
    setRelations(this.#relationPairs());
    if (this.tech?.teams) installTech(world, this.tech.teams);
    this.#applyResources();
    this.#applyTeamMultipliers();

    this.forces = new Forces(this);
    this.heroes = new Heroes(this);
  }

  // ---------- setup helpers ----------

  #relationPairs() {
    const out = [];
    for (const [a, b, rel] of this.def.relations) {
      for (const ta of this.teams(a)) for (const tb of this.teams(b)) if (ta !== tb) out.push([ta, tb, rel]);
    }
    return out;
  }

  #applyResources() {
    const eco = this.world.economy;
    if (!eco?.accounts) return;
    for (const s of this.def.sides) {
      const acc = eco.accounts[s.team];
      if (!acc || !s.resources) continue;
      const mul = s.seat === 'human' ? (this.diff.playerStart ?? 1) : 1;
      for (const [r, v] of Object.entries(s.resources)) {
        const value = Math.max(0, Math.round((Number(v) || 0) * mul));
        acc[r] = Math.min(value, eco.capOf?.(r, s.team) ?? Infinity);
      }
    }
  }

  #applyTeamMultipliers() {
    for (const s of this.def.sides) {
      if (s.seat !== 'ai' || s.role !== 'enemy') continue;
      this.world.economy?.setTeamIncomeMul?.(s.team, this.diff.aiIncome ?? 1);
      this.world.production?.setTeamSpeedMul?.(s.team, this.diff.aiBuildSpeed ?? 1);
    }
  }

  /** Numbers every action (stable ids for the `after` queue hash) and runs condition prepare hooks (zones, holds) */
  #prepareTree() {
    let aid = 0;
    const cond = (node) => {
      if (!node || typeof node !== 'object') return;
      if (node._op === 1) node.all.forEach(cond);
      else if (node._op === 2) node.any.forEach(cond);
      else if (node._op === 3) cond(node.not);
      else if (node._op === 4) node._h.prepare?.(this, node);
    };
    const list = (actions) => {
      if (!Array.isArray(actions)) return;
      for (const a of actions) {
        Object.defineProperty(a, '_aid', { value: aid++, enumerable: false, configurable: true, writable: true });
        if (a.cond) cond(a.cond);
        list(a.do);
        list(a.else);
        list(a.default);
        if (a.cases && typeof a.cases === 'object') for (const k of Object.keys(a.cases).sort()) list(a.cases[k]);
      }
    };
    for (const t of this.def.triggers) { cond(t.when); list(t.do); }
  }

  // ---------- references ----------

  /** Team index of a side id, -1 when unknown */
  teamOf(sideId) { return this.sideById.get(sideId)?.team ?? -1; }

  /** Side definition of a team (id, race, role, seat, ai …), or null */
  sideOf(team) { return this.def.sides[team] ?? null; }

  /** Teams of a reference: '@players' / '@enemies' / '@allies' / '@neutral' / '*' / side id / team number / array → ascending */
  teams(ref) {
    if (typeof ref === 'string') { const g = this.groups.get(ref); if (g) return g; } // hot path: no allocation
    else if (Array.isArray(ref)) { const g = this.arrayGroups.get(ref); if (g) return g; }
    return this.#buildGroup(ref);
  }

  #buildGroup(ref) {
    let key;
    let list;
    if (typeof ref === 'number') { key = `#${ref}`; list = this.def.sides[ref] ? [ref] : []; }
    else if (Array.isArray(ref)) { key = ref.join('|'); list = [...new Set(ref.flatMap((r) => this.teams(r)))].sort((a, b) => a - b); }
    else if (typeof ref === 'string') {
      key = ref;
      const role = ROLE_GROUP[ref];
      if (ref === '*') list = this.def.sides.map((s) => s.team);
      else if (role) list = this.def.sides.filter((s) => s.role === role).map((s) => s.team);
      else { const side = this.sideById.get(ref); list = side ? [side.team] : []; }
    } else return EMPTY;
    let g = this.groups.get(key);
    if (!g) this.groups.set(key, g = Object.freeze(list));
    if (Array.isArray(ref)) this.arrayGroups.set(ref, g);
    return g;
  }

  /** Does `ref` count its dead members (tag / hero lists – `destroyed`)? */
  keepsDead(ref) { return typeof ref === 'string' && (ref.startsWith('tag:') || ref.startsWith('@hero')); }

  /** Destroyed members of a tag / hero reference (0 for other references); [capture] a tag member lost to a hostile team counts */
  deadCount(ref) {
    if (typeof ref !== 'string') return 0;
    if (ref.startsWith('tag:')) {
      let n = this.tagDead.get(ref) ?? 0;
      const list = this.tagIndex.get(ref); // dead ones not pruned yet (died since the last evaluation)
      const teams = this.tagTeams.get(ref);
      if (list) for (let i = 0; i < list.length; i++) if (!isLive(list[i]) || lostFrom(list[i], teams[i])) n++;
      return n;
    }
    if (ref === '@hero' || ref.startsWith('@hero:')) {
      let n = 0;
      for (const s of this.heroes?.slots ?? EMPTY) {
        const match = ref === '@hero' || (ref.length === 6 + s.slot.length && ref.endsWith(s.slot)); // '@hero:<slot>'
        if (match && s.unit && !isLive(s.unit)) n++;
      }
      return n;
    }
    return 0;
  }

  /**
   * Appends the live units of a reference to `out`, sorted by eid: 'tag:x', '@hero', '@hero:A', 'm:t1' (units standing in
   * the marker zone), 'wave:label', 'entity:id', side references. Dead members of tags / heroes: deadCount(ref).
   * [capture] skipLost: tag / wave members lost to a hostile team (lostFrom: captured mech, defector) are left out.
   */
  collectUnits(ref, out, skipLost = false) {
    const start = out.length;
    if (typeof ref !== 'string') return out;
    if (ref.startsWith('tag:')) {
      const list = this.tagIndex.get(ref); // keyed by the whole reference: no string slicing per evaluation
      const teams = this.tagTeams.get(ref);
      if (list) for (let i = 0; i < list.length; i++) if (isLive(list[i]) && !(skipLost && lostFrom(list[i], teams[i]))) out.push(list[i]);
      return out; // kept in eid order
    }
    if (ref === '@hero' || ref.startsWith('@hero:')) {
      this.heroes?.units(out, ref.length > 6 ? ref.slice(6) : null);
      this.#dropDead(out, start);
      return out;
    }
    if (ref.startsWith('wave:')) {
      const label = ref.slice(5);
      if (typeof this.forces?.unitsOf === 'function') {
        const list = this.forces.unitsOf(label);
        const teams = this.forces.teamsOf?.(label); // [capture] parallel join teams
        for (let i = 0; i < (list?.length ?? 0); i++) {
          if (isLive(list[i]) && !(skipLost && teams && lostFrom(list[i], teams[i]))) out.push(list[i]);
        }
      } else {
        const list = this.tagIndex.get(`tag:${ref}`); // fallback: wave units tagged 'wave:<label>'
        const teams = this.tagTeams.get(`tag:${ref}`);
        if (list) for (let i = 0; i < list.length; i++) if (isLive(list[i]) && !(skipLost && lostFrom(list[i], teams[i]))) out.push(list[i]);
      }
      this.#sortFrom(out, start);
      return out;
    }
    const zone = ref.startsWith('m:') ? this.zones.zoneOf(ref) : -1;
    const entity = ref.startsWith('entity:') ? ref.slice(7) : null;
    const teams = zone < 0 && entity === null ? this.teams(ref) : null;
    if (teams && !teams.length) return out;
    if (zone < 0 && ref.startsWith('m:')) return out;
    for (let l = 0; l < UNIT_LISTS.length; l++) {
      const list = this.world[UNIT_LISTS[l]];
      for (let i = 0; i < list.length; i++) {
        const u = list[i];
        if (!isLive(u) || u.inside) continue; // crews inside a mech / bay follow it
        if (zone >= 0) { if (!this.zones.contains(zone, u.position.x, u.position.z)) continue; }
        else if (entity !== null) { if (!u.isEntity || (entity !== '*' && u.entityId !== entity)) continue; }
        else if (!teams.includes(u.team)) continue;
        out.push(u);
      }
    }
    this.#sortFrom(out, start);
    return out;
  }

  #sortFrom(out, start) {
    if (out.length - start < 2) return;
    if (start === 0) { out.sort(byEid); return; }
    const tail = out.splice(start).sort(byEid);
    for (const u of tail) out.push(u);
  }

  #dropDead(out, start) {
    let w = start;
    for (let i = start; i < out.length; i++) if (isLive(out[i])) out[w++] = out[i];
    out.length = w;
  }

  /** Live units of a reference as a new array sorted by eid (for other modules; conditions use collectUnits) */
  units(ref) { return this.collectUnits(ref, []); }

  /** Live units of the side reference standing in a marker zone ('m:…') */
  unitsInArea(area, sideRef = '*') {
    const teams = this.teams(sideRef);
    return this.collectUnits(area, []).filter((u) => teams.includes(u.team));
  }

  /** Points of a reference ('m:a1', 'm:w', 'start:1', 'start:<sideId>', 'start' of `sideId`) → [{x, z, yaw}] */
  points(ref, sideId = null) {
    if (ref && typeof ref === 'object' && Number.isFinite(ref.x)) return [{ x: ref.x, z: ref.z, yaw: ref.yaw ?? 0 }];
    const side = sideId != null ? (typeof sideId === 'number' ? this.def.sides[sideId] : this.sideById.get(sideId)) : null;
    return resolvePoints(this.world.map, this.def, ref, side);
  }

  /** World box { x0, z0, x1, z1, c0, r0, c1, r1 } of a marker reference, or null */
  markerRect(ref) { return markerBox(this.world.map, ref); }

  /** Centre { x, z } of a marker reference (objective markers), or null */
  markerCentre(ref) {
    const b = this.markerRect(ref);
    return b ? { x: (b.x0 + b.x1) / 2, z: (b.z0 + b.z1) / 2 } : null;
  }

  /** Gives a unit a tag (Forces, scripts); the tag list stays sorted by eid */
  tag(unit, tag) {
    if (!unit || !tag || !isLive(unit)) return;
    unit.scnTags ??= [];
    if (!unit.scnTags.includes(tag)) unit.scnTags.push(tag);
    this.#indexTag(unit, tag);
  }

  /** tagIndex key = the reference 'tag:<tag>' */
  #indexTag(unit, tag) {
    const key = `tag:${tag}`;
    let list = this.tagIndex.get(key);
    let teams = this.tagTeams.get(key);
    if (!list) { this.tagIndex.set(key, list = []); this.tagTeams.set(key, teams = []); }
    if (list.includes(unit)) return;
    let i = list.length;
    while (i > 0 && (list[i - 1].eid ?? 0) > (unit.eid ?? 0)) i--;
    list.splice(i, 0, unit);
    teams.splice(i, 0, unit.team); // [capture] the team it joins with (lostFrom)
  }

  /** Every evaluation: dead tagged units leave the lists (their objects are freed) and are counted in tagDead */
  #pruneTags() { this.tagIndex.forEach(this.#pruneTag); } // order does not matter: each list is independent

  #pruneTag = (list, key) => { // one closure per scenario, no allocation per call
    const teams = this.tagTeams.get(key); // [capture] kept parallel to the list
    let w = 0;
    let dead = 0;
    for (let i = 0; i < list.length; i++) {
      if (isLive(list[i])) { teams[w] = teams[i]; list[w++] = list[i]; } else dead++;
    }
    if (!dead) return;
    list.length = w;
    teams.length = w;
    this.tagDead.set(key, (this.tagDead.get(key) ?? 0) + dead);
  };

  /** Share of HP left (mech: all parts together) */
  hpFraction(u) {
    if (u.isMech) {
      let hp = 0;
      let max = 0;
      for (const key in u.parts) { const p = u.parts[key]; hp += p.hp ?? 0; max += p.maxHp ?? 0; }
      return max > 0 ? hp / max : 0;
    }
    return u.maxHp > 0 ? u.hp / u.maxHp : 0;
  }

  /**
   * Is the team out? Like Victory 'destruction' (buildings, combat units, builder – VICTORY rules) and, for missions
   * without a base, no crew left either (a hero squad keeps its side alive). No allocation.
   */
  isEliminated(team) {
    const w = this.world;
    for (const s of w.structures) if (s.team === team && isLive(s) && !s.isEntity && (VICTORY.countUnfinishedBuildings || s.complete)) return false;
    for (const m of w.mechs) if (m.team === team && isLive(m) && (VICTORY.crewlessMechsCount || m.crew)) return false;
    for (const v of w.vehicles) {
      if (v.team !== team || !isLive(v)) continue;
      if ((v.stats?.weapons?.length ?? 0) >= VICTORY.combatVehicleMinWeapons) return false;
      if (VICTORY.builderKeepsAlive && v.canConstruct) return false;
    }
    for (const c of w.crews) if (c.team === team && isLive(c)) return false;
    return true;
  }

  isHuman(team) { return this.humanTeams.includes(team); }

  /** A human seat in a coop mission (scnGive / scnReinforce, K1d) */
  isCoopHuman(team) { return this.coop && this.humanTeams.includes(team); }

  /** Hero slot of a team (UI portrait), or null */
  localHeroSlot(team) { return this.heroes?.slotOfTeam(team) ?? null; }

  /** [K7] UI only (never the simulation): co-op give / reinforce state of `team` written into `out` (coop/coopStatus.js) */
  coopStatus(team, out = {}) { return coopStatus(this, team, out); }

  // ---------- state changes (actions, scripts, commands) ----------

  setFlag(id, value) {
    const v = Boolean(value);
    if (v && this.flags[id] !== true) this.flagTicks[id] = this.world.tick;
    this.flags[id] = v;
  }

  /** Tick the flag was set (time.since), -1 when it is not set */
  flagSince(id) { return this.flags[id] === true ? (this.flagTicks[id] ?? this.startTick) : -1; }

  setCounter(id, value) { this.counters[id] = Number(value) || 0; }

  timerState(id) { return this.timerById.get(id) ?? null; }

  timerOp(id, op, ticks) {
    const t = this.timerById.get(id);
    if (!t) { this.warn(`timer "${id}" not found`); return; }
    const tick = this.world.tick;
    switch (op) {
      case 'start':
        if (t.running) return;
        if (t.expired || t.left <= 0) t.left = t.duration;
        t.running = true; t.expired = false; t.endTick = tick + t.left;
        break;
      case 'stop':
        if (!t.running) return;
        t.left = Math.max(0, t.endTick - tick); t.running = false;
        break;
      case 'restart':
        t.left = t.duration; t.running = true; t.expired = false; t.endTick = tick + t.duration;
        break;
      case 'set':
        t.duration = Math.max(0, ticks | 0);
        if (t.running) t.endTick = tick + t.duration; else t.left = t.duration;
        break;
      default: return;
    }
    this.#emitTimer(t, op);
  }

  #emitTimer(t, op) {
    if (!this.events.wants('timer')) return;
    const left = t.running ? Math.max(0, t.endTick - this.world.tick) : t.left;
    this.emit('timer', { id: t.id, op, secondsLeft: left / SIM.tickRate, labelKey: t.def.labelKey ?? null, visible: !!t.def.visible });
  }

  /** `after` action: its `do` list runs at tick now + after.ticks (queue order = due tick, then scheduling order) */
  schedule(action) {
    const entry = { due: this.world.tick + (action.ticks ?? 0), seq: this.pendingSeq++, action };
    let i = this.pending.length;
    while (i > 0 && this.pending[i - 1].due > entry.due) i--;
    this.pending.splice(i, 0, entry);
  }

  queueDialog(lines) {
    const seq = ++this.dlgSeq;
    let added = 0;
    for (const line of lines) {
      if ((line.coopOnly && !this.coop) || (line.soloOnly && this.coop)) continue;
      this.dlgQueue.push(line);
      this.dlgSeqs.push(seq);
      added++;
    }
    if (added && !this.dlgCurrent) this.#nextLine();
  }

  #nextLine() {
    const tick = this.world.tick;
    if (this.dlgHead < this.dlgQueue.length) {
      const line = this.dlgQueue[this.dlgHead];
      const seq = this.dlgSeqs[this.dlgHead];
      this.dlgHead++;
      if (seq !== this.dlgCurrentSeq) { // new sequence (also right after a skip): votes start over
        this.dlgCurrentSeq = seq;
        this.skipVotes = 0;
        if (this.events.wants('skipVotes')) this.emit('skipVotes', { teams: [], needed: this.humanTeams.length });
      }
      this.dlgCurrent = line;
      this.dlgEnd = tick + (line.ticks ?? 1);
      if (this.events.wants('dialogLine')) this.emit('dialogLine', this.#linePayload(line));
      return;
    }
    this.dlgCurrent = null;
    this.dlgQueue.length = 0;
    this.dlgSeqs.length = 0;
    this.dlgHead = 0;
    this.skipVotes = 0;
    this.emit('dialogEnd', null);
  }

  #linePayload(line) {
    return {
      line: line.id, speaker: line.speaker ?? null, textKey: `dlg.${this.missionId}.${line.id}`,
      portrait: this.data?.characters?.[line.speaker]?.portrait ?? null,
      seconds: (line.ticks ?? 0) / SIM.tickRate, skippable: true,
    };
  }

  dialogIdle() { return this.dlgCurrent === null; }

  /**
   * scnSkip (K1d): a human team votes to skip the current dialog sequence. Solo one vote, coop every human seat.
   * Votes reset with every new sequence.
   */
  skipVote(team) {
    if (!this.dlgCurrent || !this.isHuman(team) || this.ended) return; // [UPR1] the closing dialog can be skipped too
    this.skipVotes |= 1 << team;
    let votes = 0;
    for (const t of this.humanTeams) if (this.skipVotes & (1 << t)) votes++;
    const needed = this.humanTeams.length;
    if (this.events.wants('skipVotes')) {
      this.emit('skipVotes', { teams: this.humanTeams.filter((t) => this.skipVotes & (1 << t)), needed });
    }
    if (votes < needed) return;
    const seq = this.dlgCurrentSeq; // drop the rest of this sequence (queued lines of it follow the head)
    while (this.dlgHead < this.dlgQueue.length && this.dlgSeqs[this.dlgHead] === seq) this.dlgHead++;
    this.#nextLine();
  }

  giveResource(team, resource, amount) {
    if (!amount) return;
    this.world.economy?.add(team, resource, amount, 'start');
  }

  /** Changes the owner of a unit (a mech takes its crew along); production / AI follow-ups are K3 */
  setOwner(unit, team) {
    if (!unit || unit.team === team || !isLive(unit)) return;
    unit.team = team;
    this.#rejoin(unit); // [capture] a scripted owner change is no loss for the unit's groups (lostFrom)
    if (this.isHuman(team)) { // [K3a] the player's now (Forces drops it; a K3b convoy mark stays)
      if (unit.scnDriven === true) unit.scnDriven = false;
      if (unit.crew?.scnDriven === true) unit.crew.scnDriven = false;
      unit.scnUnarmed = false;
    }
    if (unit.crew && typeof unit.crew === 'object') { unit.crew.team = team; this.#rejoin(unit.crew); unit.crew.refreshTeamColor?.(); }
    if ('order' in unit) unit.order = null;
    clearQueue(unit); // [K3a] queued orders of the old owner end too (vehicles, mechs, crews)
    if (unit.isMech) { // [K3a] a mech keeps its previous owner's paint otherwise (as scripts/defectHalf.js repaint)
      unit.colorTeam = null;
      if (unit.parts) for (const key in unit.parts) unit.parts[key].paintTeam = undefined;
    }
    unit.refreshTeamColor?.();
  }

  /** [capture] Records the unit's current team as its join team in its tag lists and wave labels (setOwner only, rare) */
  #rejoin(unit) {
    for (const tag of unit.scnTags ?? EMPTY) {
      const key = `tag:${tag}`;
      const i = this.tagIndex.get(key)?.indexOf(unit) ?? -1;
      if (i >= 0) this.tagTeams.get(key)[i] = unit.team;
    }
    this.forces?.rejoin?.(unit);
  }

  setRelation(aRef, bRef, rel, cause = 'action') {
    for (const a of this.teams(aRef)) for (const b of this.teams(bRef)) if (a !== b) setRelation(a, b, rel);
    if (this.events.wants('relation')) this.emit('relation', { a: aRef, b: bRef, to: rel, cause }); // [K3a] UI
  }

  /** aiMode action: kept for the AI (host, K3) and the scripted forces */
  setAiMode(team, action) {
    const { type, side, ...params } = action;
    this.aiModes[team] = params;
    this.forces?.setMode?.(team, params);
  }

  aiModeOf(team) { return this.aiModes[team] ?? null; }

  /** reveal action: the area is visible to the teams for `ticks` (0 = rest of the mission). FogOfWar reads revealsFor. */
  reveal(ref, sideRef, ticks) {
    const box = this.markerRect(ref);
    if (!box) { this.warn(`reveal: no marker ${ref}`); return; }
    const teams = this.teams(sideRef);
    this.reveals.push({ teams, ref, box, until: ticks > 0 ? this.world.tick + ticks : -1 });
    this.emit('reveal', { teams, box, seconds: ticks / SIM.tickRate });
  }

  /** Active reveal boxes of a team (FogOfWar, K1 wiring by the coordinator) appended to `out` */
  revealsFor(team, out) {
    for (const r of this.reveals) if (r.teams.includes(team)) out.push(r.box);
    return out;
  }

  allowTech(team, allow) { allowTech(this.world, team, allow); }

  destroyUnit(u) {
    if (!isLive(u) || u.inside) return;
    if (typeof u.destroy === 'function') u.destroy();
    else dealDamage(null, u, { energy: Math.max(1, u.maxHp ?? 0) * DESTROY_OVERKILL }, u.position);
  }

  damageUnit(u, amount, type = 'energy') {
    if (!isLive(u) || !(amount > 0)) return;
    dealDamage(null, u, { [type ?? 'energy']: amount }, u.position);
  }

  startScript(name, params) {
    const def = getScript(name);
    if (!def) { this.warn(`script "${name}" not registered`); return null; }
    const inst = typeof def === 'function' ? new def() : Object.create(def);
    this.scripts.push({ name, inst });
    inst.init?.(this, params);
    return inst;
  }

  /**
   * Decides the outcome; the first decision stands. [UPR1] `waitDialog`: the outcome becomes final only after the dialog
   * lines queued so far (and by the rest of the running action list) are over or skipped, at the latest after
   * SCENARIO.endDialogMaxSeconds – checked at the end of every tick (update → #closing). Without it the outcome is final
   * in this tick. Scripted victory waits (action `victory`); built-in defeats (eliminated, hero dead) do not, the
   * `defeat` action does (actions.js).
   */
  victory(reason = 'victory', waitDialog = true) { this.#end('victory', reason, waitDialog); }

  defeat(reason = 'defeat', waitDialog = false) { this.#end('defeat', reason, waitDialog); }

  /**
   * [UPR1] Match (surrender / disconnect of the last human side): final at once, also over an outcome still waiting
   * for its closing dialog
   */
  endNow(outcome, reason) {
    if (this.ended) return;
    this.outcome = null;
    this.#end(outcome, reason, false);
  }

  #end(outcome, reason, waitDialog) {
    if (this.outcome) return;
    this.outcome = { outcome, reason: String(reason) };
    this.endCapTick = this.world.tick + this.endWaitTicks;
    if (!waitDialog) this.#finish();
  }

  /** [UPR1] The decided outcome is final: event missionEnd (UI end screen), Match ends the match in this tick */
  #finish() {
    if (this.ended) return;
    this.ended = true;
    this.emit('missionEnd', { outcome: this.outcome.outcome, reason: this.outcome.reason });
  }

  /** [UPR1] Closing dialog of a decided outcome: lines play on (and can be skipped), nothing else of the scenario runs */
  #closing(tick) {
    if (this.dlgCurrent && tick >= this.dlgEnd) this.#nextLine();
    if (!this.dlgCurrent || tick >= this.endCapTick) this.#finish();
  }

  // ---------- evaluation ----------

  evalCondition(node) {
    switch (node?._op) {
      case 1: for (let i = 0; i < node.all.length; i++) if (!this.evalCondition(node.all[i])) return false; return true;
      case 2: for (let i = 0; i < node.any.length; i++) if (this.evalCondition(node.any[i])) return true; return false;
      case 3: return !this.evalCondition(node.not);
      case 4: return !!node._h.evaluate(this, node);
      default: return false;
    }
  }

  runActions(list) {
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      const h = a?._h;
      if (!h) continue;
      try { h.run(this, a); } catch (err) { console.error(`[scenario] action ${a.type} failed`, err); }
    }
  }

  /** One simulation tick (called at the end of World.update) */
  update(dt) {
    if (this.disposed || this.ended) return;
    const tick = this.world.tick;
    if (!this.outcome) this.#play(tick, dt);
    if (this.outcome) this.#closing(tick); // [UPR1] also in the tick the outcome was decided (after the whole action list)
  }

  /** Mission logic of one tick (until an outcome is decided) */
  #play(tick, dt) {
    for (let i = 0; i < this.ext.length; i++) this.ext[i].update?.(tick); // [K3a] provocations, relation flips
    // 1. every tick: timers, `after` queue, dialog
    for (const t of this.timers) {
      if (t.running && tick >= t.endTick) {
        t.running = false; t.expired = true; t.left = 0;
        this.#emitTimer(t, 'expired');
      }
    }
    while (this.pending.length && this.pending[0].due <= tick && !this.outcome) {
      const e = this.pending.shift();
      if (e.action.do?.length) this.runActions(e.action.do);
    }
    if (this.dlgCurrent && tick >= this.dlgEnd) this.#nextLine();
    for (let i = 0; i < this.scripts.length; i++) {
      const s = this.scripts[i];
      if (s.inst.update) { try { s.inst.update(this, dt); } catch (err) { console.error(`[scenario] script ${s.name} failed`, err); } }
    }
    if (this.outcome) return;
    // 2. evaluation: zones → heroes → built-in elimination → triggers
    if (tick % this.evalEvery === 0) {
      this.zones.recount();
      this.#pruneTags();
      this.heroes.update();
      if (!this.outcome && this.#humansEliminated()) this.defeat('eliminated'); // immediate (no closing dialog)
      this.#pruneReveals(tick);
      if (!this.outcome) this.triggers.evaluate();
    }
    // 3. scripted forces re-plan
    if (!this.outcome && tick % this.forcesEvery === 0) this.forces?.update();
  }

  /** Built-in rule (DESIGN 4.1): every human side eliminated → defeat('eliminated') */
  #humansEliminated() {
    if (!this.humanTeams.length) return false;
    for (let i = 0; i < this.humanTeams.length; i++) if (!this.isEliminated(this.humanTeams[i])) return false;
    return true;
  }

  /** Match: are all human teams out? `outA` / `outB` = teams Match removed for good (surrendered, disconnected) */
  humansOut(outA, outB = null) {
    for (let i = 0; i < this.humanTeams.length; i++) {
      const t = this.humanTeams[i];
      if (!outA?.has(t) && !outB?.has(t) && !this.isEliminated(t)) return false;
    }
    return this.humanTeams.length > 0;
  }

  #pruneReveals(tick) {
    let w = 0;
    for (let i = 0; i < this.reveals.length; i++) {
      const r = this.reveals[i];
      if (r.until < 0 || r.until > tick) this.reveals[w++] = r;
    }
    this.reveals.length = w;
  }

  // ---------- hash / UI ----------

  /** Mixes the scenario state into World.stateHash (only called when a scenario runs) */
  hashInto(mix) {
    const text = (s) => { const v = String(s ?? ''); for (let i = 0; i < v.length; i++) mix(v.charCodeAt(i)); mix(v.length); };
    const num = (v) => mix(Math.round((Number(v) || 0) * 1000));
    mix(0x5ce7a210);
    mix(OUTCOME_CODE[this.outcome?.outcome] ?? 0);
    text(this.outcome?.reason ?? '');
    mix(this.ended ? 1 : 0); mix(this.endCapTick); // [UPR1]
    if (this.tutorial) text(this.tutorial); // [UPR2b] only with a tutorial on: hashes of every other run stay unchanged
    for (const k of Object.keys(this.flags).sort()) { text(k); mix(this.flags[k] ? 1 : 0); mix(this.flagTicks[k] ?? -1); }
    for (const k of Object.keys(this.counters).sort()) { text(k); num(this.counters[k]); }
    for (const k of Object.keys(this.cmdState).sort()) { text(k); num(this.cmdState[k]); }
    for (const t of this.timers) { mix((t.running ? 1 : 0) | (t.expired ? 2 : 0)); mix(t.endTick); mix(t.left); mix(t.duration); }
    this.objectives.hashInto(mix);
    this.triggers.hashInto(mix);
    mix(this.pending.length);
    for (const e of this.pending) { mix(e.due); mix(e.seq); mix(e.action._aid ?? -1); }
    mix(this.dlgQueue.length - this.dlgHead);
    text(this.dlgCurrent?.id ?? '');
    mix(this.dlgEnd); mix(this.dlgCurrentSeq); mix(this.dlgSeq); mix(this.skipVotes);
    this.heroes.hashInto(mix);
    this.zones.hashInto(mix);
    mix(this.reveals.length);
    for (const r of this.reveals) { text(r.ref); mix(r.until); }
    for (const m of this.aiModes) text(m?.mode ?? '');
    mix(this.scripts.length);
    for (const s of this.scripts) { text(s.name); s.inst.hash?.(mix); }
    for (const key of [...this.tagIndex.keys()].sort()) { text(key); mix(this.tagIndex.get(key).length); mix(this.tagDead.get(key) ?? 0); }
    this.forces?.hashInto?.(mix);
    for (const set of this.tech?.teams ?? EMPTY) set?.hashTech?.(mix);
    hashRelations?.(mix);
    for (const e of this.ext) e.hashInto?.(mix); // [K3a]
  }

  get silent() { return this.events.silent; }
  set silent(v) { this.events.silent = Boolean(v); }

  on(type, fn) { this.events.on(type, fn); }
  off(type, fn) { this.events.off(type, fn); }
  emit(type, payload) { this.events.emit(type, payload); }

  /** Whole UI state at once (after a restore / silent replay) – DESIGN 4.4 */
  snapshot() {
    const tick = this.world.tick;
    return {
      missionId: this.missionId,
      campaignId: this.campaignId,
      coop: this.coop,
      tutorial: this.tutorial, // [UPR2b]
      objectives: this.objectives.snapshot(),
      timers: this.timers.map((t) => ({
        // [UPR2b] a timer never started (full time left, not running / expired) reports invisible: the panel would show it
        // "paused" from the mission start; its `start` event carries visible from the definition
        id: t.id, running: t.running, expired: t.expired, labelKey: t.def.labelKey ?? null,
        visible: !!t.def.visible && (t.running || t.expired || t.left < t.duration),
        secondsLeft: (t.running ? Math.max(0, t.endTick - tick) : t.left) / SIM.tickRate,
      })),
      dialog: this.dlgCurrent ? { ...this.#linePayload(this.dlgCurrent), secondsLeft: Math.max(0, this.dlgEnd - tick) / SIM.tickRate } : null,
      heroes: this.heroes.snapshot(),
      outcome: this.ended ? { ...this.outcome } : null, // [UPR1] only once final (closing dialog over)
      skipVotes: this.dlgCurrent ? this.#skipVotesPayload() : null, // [K7] restore in the middle of a vote (same shape as the event)
    };
  }

  /** [K7] { teams, needed } of the running dialog sequence (event `skipVotes` / snapshot) */
  #skipVotesPayload() {
    return { teams: this.humanTeams.filter((t) => this.skipVotes & (1 << t)), needed: this.humanTeams.length };
  }

  warn(msg) {
    if (this.warned.has(msg)) return;
    this.warned.add(msg);
    console.warn(`[scenario ${this.missionId}] ${msg}`);
  }

  /** Ends the scenario's hold on shared modules (Stats tech context, Alliances relations) – before the next match */
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    setScenarioContext(null);
    techFilter.uninstallTech?.(this.world);
    setRelations(null);
    this.forces?.dispose?.();
    for (const e of this.ext) e.dispose?.(); // [K3a]
    this.ext.length = 0;
    for (const s of this.scripts) s.inst.dispose?.();
    this.scripts.length = 0;
    this.events.dispose();
    this.tagIndex.clear();
    this.tagDead.clear();
    this.tagTeams.clear();
    this.pending.length = 0;
  }
}
