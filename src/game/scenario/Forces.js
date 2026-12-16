// Steel Men – scripted forces of a mission (DESIGN 4.2 step 3, 6): waves, patrols, holding units, spawns of the
// scenario, run inside the simulation (no APM, no host – deterministic in coop too).
//   new Forces(sc) (Scenario constructor, before startSimulation – no world.rng there)
//   spawnWave(nameOrDef, { label, scale }), spawnUnits(team, specs, at, { tag, order, label, scale }), order(units, orderDef),
//   aliveCount(label), unitsOf(label), setMode(team, params), update() (every SCENARIO.forcesEveryTicks), hashInto(mix), dispose()
//   unitJobs(world, team, race, spec, point, opts) → {load, add}[] – shared with MissionSetup (placement)
// Rules: units in eid order, randomness only world.rng (choice of the wave entrance), spawns through world.spawnDeferred,
// orders through the same unit methods the unit commands use (attackMoveTo, moveTo, patrol, guard, attackUnit – never
// commandBus: this runs inside the tick). Scripted units ignore faction exclusivity and the tech filter.
// Counts: max(1, round(n × waveUnits × scale)) per spec (waveUnits only for sides with role 'enemy'); live scripted units
// of non-human sides are capped at diff.maxUnits ?? SCENARIO.maxScriptedUnits – a spawn is cut from the end of its list.
// Modes of a team (side.ai.mode, action aiMode → setMode): 'waves' (after its order: attack-move on the nearest player
// target), 'patrol' (side path `ai.path`, fighting on contact and going on – native patrol order), 'hold' (guard the
// spot it stands on), 'script' (nothing of its own). Other modes (fullBase / fortress / ally / convoy) are not
// driven here; wave units of such a side still behave like 'waves'.
// [K3a] (docs/notes/k3a-forces.md): every driven unit has unit.scnDriven = true (AI seats ignore it); 'civilians' (ai.area:
// unarmed – unit.scnUnarmed –, wander in the area with world.rng pauses, run from combat noted by the Combat hook);
// a patrol unit that fought resumes at the nearest point of its path; relationsChanged() after a relation flip.
import * as THREE from 'three';
import { SCENARIO, SIM, LOADOUT, basicLoadout } from '../../config.js';
import { getStats, unitStats, crewStats, raceName } from '../../data/Stats.js';
import { Structure } from '../../units/Structure.js';
import { structureClassFor } from '../../units/structureClasses.js';
import { Crew } from '../../units/Crew.js';
import { ModularMech } from '../../units/ModularMech.js';
import { loadVehicle } from '../../units/Aircraft.js';
import { loadPartCatalog, MECH_SLOTS } from '../PartStock.js';
import { clearQueue, issueOrder } from '../../units/OrderQueue.js';
import { resumeOrder } from '../../units/UnitCombat.js';
import { isTargetable, areEnemies } from '../Combat.js';
import { entityJob, disposeEntities } from './Entities.js';
import { isLive, lostFrom } from './Zones.js';
import { t } from '../../i18n/i18n.js';

const FORCE_MODES = ['waves', 'patrol', 'hold', 'script', 'civilians'];
const ROUTE_ORDERS = ['attackMove', 'move'];
const ORDER_TYPES = ['attackMove', 'move', 'patrol', 'guard', 'hold', 'attackTarget'];
const MODE_CODE = { none: 0, waves: 1, patrol: 2, hold: 3, script: 4, civilians: 5 };
const KIND_CODE = { none: 0, attackMove: 1, move: 2, patrol: 3, guard: 4, hold: 5, attackTarget: 6, seek: 7, wander: 8, pause: 9, flee: 10 };
const MODE_BEHAVIOURS = ['hold', 'seek', 'patrol', 'wander', 'pause', 'flee']; // kinds a mode change ends

// [K3a] civilians (config.js SCENARIO.civ*; seconds → ticks once)
const secTicks = (s) => Math.max(1, Math.round(s * SIM.tickRate));
const CIV_PAUSE = secTicks(SCENARIO.civPauseSeconds);              // least idle time between walks
const CIV_PAUSE_RAND = secTicks(SCENARIO.civPauseRandomSeconds);   // + world.rng.int(this) ticks
const CIV_ALERT = secTicks(SCENARIO.civAlertSeconds);              // a hit is "combat nearby" this long
const CIV_ALERT_RADIUS = SCENARIO.civAlertRadius;                  // world units around victim / shooter
const CIV_FLEE_DISTANCE = SCENARIO.civFleeDistance;                // one run, world units
const CIV_FLEE_REPLAN = secTicks(SCENARIO.civFleeReplanSeconds);   // a running squad re-aims this often
const CIV_EVENTS = SCENARIO.civCombatEvents;                       // ring of recent hits (no allocation)
const CIV_MAP_MARGIN = SCENARIO.civMapMargin;                      // runs stop this far from the map edge
const UNIT_KINDS = ['vehicle', 'structure', 'mech', 'crew', 'entity'];
const UNIT_LISTS = ['mechs', 'vehicles', 'crews', 'structures'];
const EMPTY = Object.freeze([]);

// issue results
const ISSUED = 1;
const WAIT = 0;     // cannot take it now (a mech whose crew is still boarding) – try again next update
const DONE = -1;    // finished / impossible

const _p = new THREE.Vector3();
const _off = { x: 0, z: 0 };
const byEid = (a, b) => (a.eid ?? 0) - (b.eid ?? 0);

// ---------- spread of units around a point ----------

/** Offset of slot k on a square spiral (slot 0 = the point itself), spacing apart; writes into out */
function slotOffset(k, spacing, out) {
  if (k <= 0) { out.x = 0; out.z = 0; return out; }
  const r = Math.ceil((Math.sqrt(k + 1) - 1) / 2);
  const i = k - (2 * r - 1) ** 2;
  const side = Math.floor(i / (2 * r));
  const pos = i % (2 * r);
  let x;
  let z;
  if (side === 0) { x = -r + pos; z = -r; } else if (side === 1) { x = r; z = -r + pos; } else if (side === 2) { x = r - pos; z = r; } else { x = -r; z = r - pos; }
  out.x = x * spacing;
  out.z = z * spacing;
  return out;
}

// Next free slot per point for the spawns of one tick (placement: everything in one tick; waves of one tick at one
// entrance). Deterministic: depends only on the order of the calls, which is the same on every client. Cleared at the
// start of every mission (resetSlots from scenarioPlacementJobs, and in the Forces constructor) – never carried over
// from the previous match.
const slotState = new WeakMap(); // world → { tick, next: Map(key → slot) }

/** Forgets the spawn slots of the world (call at the start of a mission's placement) */
export function resetSlots(world) { slotState.delete(world); }

function takeSlots(world, point, count) {
  let st = slotState.get(world);
  if (!st || st.tick !== world.tick) slotState.set(world, st = { tick: world.tick, next: new Map() });
  const key = `${Math.round(point.x * 10)},${Math.round(point.z * 10)}`;
  const first = st.next.get(key) ?? 0;
  st.next.set(key, first + count);
  return first;
}

// ---------- unit jobs (placement and spawns) ----------

/** 'vehicle:tankCannon' → { kind: 'vehicle', id: 'tankCannon' }; 'mech' / 'crew' without id */
function parseUnit(unit) {
  if (typeof unit !== 'string') throw new Error(`unit "${unit}": string expected`);
  const i = unit.indexOf(':');
  const kind = i < 0 ? unit : unit.slice(0, i);
  const id = i < 0 ? null : unit.slice(i + 1);
  if (!UNIT_KINDS.includes(kind)) throw new Error(`unit "${unit}": unknown kind`);
  if ((kind === 'vehicle' || kind === 'structure' || kind === 'entity') && !id) throw new Error(`unit "${unit}": id missing`);
  return { kind, id };
}

/** Members of each squad for n crew members: squads of at most the race's squadSize, sizes as equal as possible */
function squadSizes(n, race, team, single) {
  if (single) return [n];
  let size = 1;
  try { size = crewStats(race, team).squadSize; } catch { size = getStats()?.crew?.squadSize ?? 1; }
  size = Math.max(1, size | 0);
  const count = Math.ceil(n / size);
  const base = Math.floor(n / count);
  const extra = n % count;
  return Array.from({ length: count }, (_, i) => base + (i < extra ? 1 : 0));
}

/**
 * Part keys { legs, torso, leftArm, rightArm } of a named loadout (data/campaign/loadouts.json: part set ids) or an
 * inline { slot: set } object. Ignores exclusivity / research (scripted units): the set of the race, raceless, any
 * race – in that order; a missing set falls back to Basic, then to config basicLoadout. [OL1-W2] The catalog has
 * every set for every race (no model race step any more).
 */
export function resolveLoadout(catalog, race, loadout, data) {
  const lo = typeof loadout === 'string' ? data?.loadouts?.[loadout] : (loadout && typeof loadout === 'object' ? loadout : null);
  if (typeof loadout === 'string' && !lo) console.warn(`[scenario] loadout "${loadout}" not in loadouts.json – Basic`);
  const basic = basicLoadout(race);
  const out = {};
  for (const slot of MECH_SLOTS) {
    const list = catalog?.[slot] ?? EMPTY;
    const find = (set) => list.find((p) => p.set === set && p.race === race && !p.fusionMaker)
      ?? list.find((p) => p.set === set && p.race == null)
      ?? list.find((p) => p.set === set && !p.fusionMaker)
      ?? list.find((p) => p.set === set) ?? null;
    out[slot] = (lo?.[slot] ? find(lo[slot])?.key : null) ?? find(LOADOUT.fallbackSet)?.key ?? basic[slot];
  }
  return out;
}

const nameOf = (group, id) => { const key = `${group}.${id}`; const text = t(key); return text === key ? id : text; };

/**
 * Jobs that create the units of one spec at a point (DESIGN 2.2 references): `vehicle:<id>`, `structure:<id>`, `mech`
 * (+ `loadout` name from loadouts.json, `crew` – true by default, false = crewless), `crew` (+ `n` members, split into
 * squads of the race's squadSize; `hero` / opts.hero = one squad of n), `entity:<id>`. `n` units (entities, vehicles,
 * structures, mechs) are spread around the point on a spiral (SCENARIO.spawnSpacing). Each job's add returns its unit.
 * @param {import('../World.js').World} world
 * @param {number} team
 * @param {string} race
 * @param {{unit:string, n?:number, loadout?:string|object, crew?:boolean, hero?:string}} spec
 * @param {{x:number, z:number, yaw?:number}} point
 * @param {{tag?:string|null, data?:object, catalog?:object, complete?:boolean, hero?:string, heroChar?:{charId:string, model:string|null, slot:string}}} [opts]
 *   [HM4] heroChar = the character of a hero squad (MissionSetup): its `model` (characters.json) gives the crew its own figure
 * @returns {{load: () => Promise<object>, add: (obj: object) => object}[]}
 */
export function unitJobs(world, team, race, spec, point, opts = {}) {
  const { kind, id } = parseUnit(spec?.unit);
  const n = Math.max(1, Math.round(Number(spec.n ?? 1) || 1));
  const data = opts.data ?? world.scenario?.data ?? {};
  const yaw = Number.isFinite(point?.yaw) ? point.yaw : 0;
  const stats = getStats();
  if (kind === 'vehicle' && !stats?.vehicles?.[id]) throw new Error(`vehicle "${id}" not in stats.json`);
  if (kind === 'structure' && !stats?.structures?.[id]) throw new Error(`structure "${id}" not in stats.json`);
  if (kind === 'entity' && !data?.entities?.[id]) throw new Error(`entity "${id}" not in entities.json`);
  const counts = kind === 'crew' ? squadSizes(n, race, team, Boolean(opts.hero ?? spec.hero)) : null;
  const total = counts ? counts.length : n;
  const first = takeSlots(world, point, total);
  const spacing = SCENARIO.spawnSpacing * (kind === 'structure' || kind === 'entity' ? SCENARIO.structureSpacingMul : 1);
  const jobs = [];
  for (let i = 0; i < total; i++) {
    const off = slotOffset(first + i, spacing, { x: 0, z: 0 });
    const x = point.x + off.x;
    const z = point.z + off.z;
    jobs.push(oneJob(world, team, race, kind, id, spec, { x, z, yaw }, data, opts, counts?.[i]));
  }
  return jobs;
}

function oneJob(world, team, race, kind, id, spec, at, data, opts, members) {
  const { x, z, yaw } = at;
  switch (kind) {
    case 'vehicle':
      return {
        load: () => loadVehicle(id, race, { team, name: nameOf('vehicle', id) }),
        add: (v) => world.addVehicle(v, x, z, yaw),
      };
    case 'structure':
      return {
        load: () => {
          const st = unitStats('structures', id, race, team);
          const Cls = structureClassFor(st, Structure); // armed buildings, wall posts (structureClasses.js)
          return new Cls(id, race, { team, complete: opts.complete !== false, yaw, name: nameOf('structure', id) }).load();
        },
        add: (s) => world.addStructure(s, x, z),
      };
    case 'crew':
      return {
        load: () => new Crew(race, { team, name: 'Crew', members, hero: opts.heroChar ?? null }).load(), // [HM4] heroChar = { charId, model, slot } of a hero (own model, visual only)
        add: (c) => {
          world.addCrew(c, x, z, yaw);
          c.nameIndex = c.eid; // generated name 'Crew {n} ({race})' (Crew.displayName); a hero gets its own (Hero.js)
          return c;
        },
      };
    case 'mech': {
      let crew = null; // loaded with the mech, boards it when both are in the world (same as startingBaseJobs)
      return {
        load: async () => {
          const catalog = opts.catalog ?? world.production?.catalog ?? await loadPartCatalog();
          const loadout = resolveLoadout(catalog, race, spec.loadout, data);
          const [mech, c] = await Promise.all([
            new ModularMech(loadout, { name: 'Robot', team, race }).load(),
            spec.crew === false ? null : new Crew(race, { team, name: 'Crew' }).load(),
          ]);
          crew = c;
          return mech;
        },
        add: (mech) => {
          world.addMech(mech, x, z, yaw);
          mech.name = t('unit.mechName', { n: mech.eid, race: raceName(race) });
          if (crew) {
            world.addCrew(crew, x, z, yaw);
            crew.nameIndex = crew.eid;
            mech.boardCrew(crew);
          }
          return mech;
        },
      };
    }
    case 'entity':
      return entityJob(world, id, { x, z }, team, opts.tag ?? null, data);
    default:
      throw new Error(`unit kind "${kind}"`);
  }
}

// ---------- Forces ----------

const canMove = (u) => typeof u?.moveTo === 'function';
/**
 * [K3a] scnDriven of a driven unit and the crew inside its mech (rec.crew remembers it: a crew that left – bailed out of
 * a destroyed mech, swapped – is freed). Clearing touches only `true` (a K3b 'convoy' mark stays). No allocation.
 */
function setDriven(rec, on) {
  const u = rec.unit;
  const crew = on && u.isMech && u.crew && typeof u.crew === 'object' ? u.crew : null;
  if (rec.crew && rec.crew !== crew && rec.crew.scnDriven === true) rec.crew.scnDriven = false;
  rec.crew = crew;
  if (on) {
    if (u.scnDriven !== 'convoy') u.scnDriven = true;
    if (crew && crew.scnDriven !== 'convoy') crew.scnDriven = true;
  } else if (u.scnDriven === true) u.scnDriven = false;
}
const canFight = (u) => typeof u.attackMoveTo === 'function' && (u.isMech ? Boolean(u.crew) : Boolean(u.canAttack));
const notReady = (u) => u.isMech && u.active === false; // crew still boarding: orders are refused

export class Forces {
  /** @param {import('./Scenario.js').Scenario} sc */
  constructor(sc) {
    this.sc = sc;
    this.world = sc.world;
    this.recs = [];               // driven units { unit, slot, plan, step, issued, kind, fallback, wave }, sorted by eid
    this.labels = new Map();      // label → { units: [] (eid order), pending } – creation order = simulation order
    this.modes = new Array(sc.teamCount).fill(null); // team → { mode, path: Vector3[] | null, plan }
    this.pendingScripted = 0;     // requested units of non-human sides not in the world yet (cap)
    this.pending = [];            // requested spawns { due, applied, group, human } – failures found inside the tick (#reap)
    this.spawnSeq = 0;            // spawn requests so far
    this.disposed = false;
    this._list = [];              // scratch unit list (target picks)
    // [K3a] recent hits for civilians (Combat hook → noteCombat): ring of preallocated entries, filled in tick order
    this.combat = Array.from({ length: CIV_EVENTS }, () => ({ seq: 0, tick: 0, vx: 0, vz: 0, ax: 0, az: 0 }));
    this.combatHead = 0;
    this.combatSeq = 0;
    this.civTeams = 0;            // teams in mode 'civilians' (0 = noteCombat does nothing)
    resetSlots(this.world);       // runtime spawns never continue the slots of the placement / a previous match
    for (const side of sc.def.sides) this.#setTeamMode(side.team, side.ai ?? null, false);
    this.#adoptPlaced();
  }

  // ---------- modes ----------

  /** aiMode action (Scenario.setAiMode): { mode, path?, … } for a team */
  setMode(team, params) {
    if (this.disposed || !this.sc.sideOf(team)) return;
    this.#setTeamMode(team, params, true);
  }

  #setTeamMode(team, params, replan) {
    const mode = params?.mode ?? null;
    const side = this.sc.sideOf(team);
    let path = null;
    if (Array.isArray(params?.path) && params.path.length) {
      path = [];
      for (const ref of params.path) {
        const p = this.sc.points(ref, side?.id ?? null)[0];
        if (p) path.push(new THREE.Vector3(p.x, this.world.heightAt?.(p.x, p.z) ?? 0, p.z));
        else this.sc.warn(`forces: patrol point "${ref}" not found`);
      }
    }
    // [K3a] civilians wander inside the marker box `ai.area` (none = they only run from combat)
    let area = null;
    if (mode === 'civilians' && params?.area) {
      area = this.sc.markerRect(params.area);
      if (!area) this.sc.warn(`forces: civilians area "${params.area}" not found`);
    }
    this.modes[team] = { mode, path, area, plan: path?.length ? { type: 'patrol', route: null, path, targetRef: null, point: null } : null };
    this.civTeams = 0;
    for (const m of this.modes) if (m?.mode === 'civilians') this.civTeams++;
    if (!replan) return;
    for (const rec of this.recs) {
      if (rec.unit.team !== team) continue;
      rec.fallback = this.#fallbackFor(team, rec.wave);
      if (mode !== 'civilians') rec.unit.scnUnarmed = false;
      // behaviour of the old mode ends now; an own order (plan) of the unit goes on
      if (!rec.plan && MODE_BEHAVIOURS.includes(rec.kind)) {
        this.#stop(rec.unit);
        rec.kind = 'none';
      }
    }
  }

  #fallbackFor(team, wave) {
    const mode = this.modes[team]?.mode;
    if (FORCE_MODES.includes(mode)) return mode;
    return wave ? 'waves' : 'none';
  }

  /** Units placed by MissionSetup on 'script' sides with a mode of ours (waves / patrol / hold / script) */
  #adoptPlaced() {
    const w = this.world;
    const found = [];
    for (const key of UNIT_LISTS) {
      if (key === 'structures') continue;
      for (const u of w[key]) {
        if (!isLive(u) || u.inside || !canMove(u)) continue;
        const side = this.sc.sideOf(u.team);
        if (side?.seat !== 'script' || !FORCE_MODES.includes(this.modes[u.team]?.mode)) continue;
        found.push(u);
      }
    }
    found.sort(byEid);
    found.forEach((u, i) => this.recs.push(this.#newRec(u, i, null, this.#fallbackFor(u.team, false), false)));
  }

  #newRec(unit, slot, plan, fallback, wave) {
    if (fallback === 'civilians') unit.scnUnarmed = true;
    // until: tick of the next civilian step; fought: a patrol unit left its route for a fight; crew: marked crew of a mech
    const rec = { unit, slot, plan, step: 0, issued: false, kind: 'none', fallback, wave, until: 0, fought: false, crew: null };
    setDriven(rec, true); // [K3a] AI seats ignore units the scenario drives, crew inside a mech too (W1)
    return rec;
  }

  #insertRec(rec) {
    let i = this.recs.length;
    while (i > 0 && (this.recs[i - 1].unit.eid ?? 0) > (rec.unit.eid ?? 0)) i--;
    this.recs.splice(i, 0, rec);
  }

  #recOf(unit) { return this.recs.find((r) => r.unit === unit) ?? null; }

  // ---------- spawning ----------

  /**
   * spawnWave action: a wave from def.waves (name) or an inline definition { side, at, units, order, tag }.
   * @returns {number} units requested
   */
  spawnWave(nameOrDef, { label = null, scale = 1 } = {}) {
    if (this.disposed) return 0;
    const def = typeof nameOrDef === 'string' ? this.sc.def.waves?.[nameOrDef] : nameOrDef;
    if (!def || typeof def !== 'object') { this.sc.warn(`spawnWave: unknown wave "${nameOrDef}"`); return 0; }
    const team = this.sc.teams(def.side)[0];
    if (team === undefined) { this.sc.warn(`spawnWave: side "${def.side}" not found`); return 0; }
    return this.#spawn(team, def.units, def.at, { tag: def.tag ?? null, order: def.order ?? null, label, scale, wave: true });
  }

  /**
   * spawn action / scnReinforce: units for a team at a reference (`at`: 'start', 'm:a1', 'start:1', [refs…] or a point;
   * several points → one entrance chosen by world.rng).
   * @returns {number} units requested
   */
  spawnUnits(team, specs, at, { tag = null, order = null, label = null, scale = 1 } = {}) {
    if (this.disposed) return 0;
    return this.#spawn(team, specs, at, { tag, order, label, scale, wave: false });
  }

  #spawn(team, specs, at, { tag, order, label, scale, wave }) {
    const sc = this.sc;
    const world = this.world;
    const side = sc.sideOf(team);
    if (!side || !Array.isArray(specs) || !specs.length) return 0;
    const human = sc.isHuman(team);
    const points = this.#entryPoints(at, side.id);
    if (!points.length) { sc.warn(`spawn: no point for "${JSON.stringify(at)}"`); return 0; }
    const entry = points.length > 1 ? points[world.rng.int(points.length)] : points[0];
    const mul = side.role === 'enemy' ? (sc.diff?.waveUnits ?? 1) : 1;
    const k = (Number(scale) > 0 ? Number(scale) : 1) * mul;
    const jobs = [];
    for (const spec of specs) {
      const n = Math.max(1, Math.round((Number(spec?.n ?? 1) || 1) * k));
      try {
        for (const job of unitJobs(world, team, side.race, { ...spec, n }, entry, { data: sc.data })) jobs.push(job);
      } catch (err) { sc.warn(`spawn: ${err.message}`); }
    }
    if (!human) { // cap of live scripted units, the list is cut from its end
      this.#prune();
      const cap = sc.diff?.maxUnits ?? SCENARIO.maxScriptedUnits;
      const room = Math.max(0, cap - this.#scriptedCount());
      if (jobs.length > room) { sc.warn(`spawn: scripted unit cap ${cap} reached – ${jobs.length - room} units dropped`); jobs.length = room; }
    }
    if (!jobs.length) return 0;
    const plan = order ? this.#plan(order, side.id) : null;
    const fallback = human ? 'none' : this.#fallbackFor(team, wave);
    const group = label ? this.#label(label) : null;
    this.spawnSeq++;
    jobs.forEach((job, slot) => {
      // spawnDeferred applies (or drops a failed load) at the start of the first tick >= due (and after this one); Forces
      // runs at the end of a tick, so an entry still not applied at tick > due has failed (#reap) – counters change only
      // inside the tick
      const entry = { due: world.tick + SIM.spawnDelayTicks, applied: false, group, human };
      this.pending.push(entry);
      if (group) group.pending++;
      if (!human) this.pendingScripted++;
      const done = world.spawnDeferred(job.load, (obj) => {
        if (entry.applied) return job.add(obj);
        entry.applied = true;
        this.#release(entry);
        const u = job.add(obj);
        if (u && !this.disposed) this.#adoptSpawned(u, { human, plan, slot, fallback, wave, group, tag });
        return u;
      });
      done.catch((err) => console.error('[scenario] spawn failed', err)); // log only: no state change outside the tick
    });
    return jobs.length;
  }

  /** A pending spawn left the queue (applied or failed): frees its place in the counters */
  #release(entry) {
    if (entry.group) entry.group.pending = Math.max(0, entry.group.pending - 1);
    if (!entry.human) this.pendingScripted = Math.max(0, this.pendingScripted - 1);
  }

  /** Drops applied spawns from `pending` and releases failed ones (due passed, never applied); in-tick, no allocation */
  #reap() {
    if (!this.pending.length) return;
    const tick = this.world.tick;
    let w = 0;
    for (let i = 0; i < this.pending.length; i++) {
      const e = this.pending[i];
      if (e.applied) continue;
      if (tick > e.due) { e.applied = true; this.#release(e); continue; } // failed load (single-player watchdog)
      this.pending[w++] = e;
    }
    this.pending.length = w;
  }

  /** Points of `at` (string, array of references or a point) for the side */
  #entryPoints(at, sideId) {
    const refs = Array.isArray(at) ? at : [at ?? 'start'];
    const out = [];
    for (const ref of refs) for (const p of this.sc.points(ref, sideId)) out.push(p);
    return out;
  }

  #label(name) {
    let l = this.labels.get(name);
    if (!l) this.labels.set(name, l = { units: [], teams: [], pending: 0 }); // teams: [capture] join team per unit (lostFrom)
    return l;
  }

  #adoptSpawned(u, { human, plan, slot, fallback, wave, group, tag }) {
    if (tag) this.sc.tag(u, tag);
    if (group) { group.units.push(u); group.teams.push(u.team); } // applied in request order = reserved eid order
    if (!canMove(u)) return;          // structures / entities: counted, not driven
    if (human) { if (plan) this.#orderHuman(u, plan, slot); return; }
    const rec = this.#newRec(u, slot, plan, fallback, wave);
    this.#insertRec(rec);
    if (plan && this.#issue(rec) === ISSUED) rec.issued = true;
  }

  /** Live (and pending) scripted units of non-human sides; recs pruned first */
  #scriptedCount() {
    this.#reap();
    let n = this.pendingScripted;
    for (const rec of this.recs) if (!this.sc.isHuman(rec.unit.team)) n++;
    return n;
  }

  // ---------- orders ----------

  /**
   * order action (DESIGN 3.2): { type: attackMove | move | patrol | guard | hold | attackTarget, to, via[], path[], target }.
   * Units of human sides get the order (rest of the route queued) and stay the player's; others are driven by Forces.
   */
  order(units, orderDef) {
    if (this.disposed || !Array.isArray(units) || !orderDef) return;
    const list = units.filter((u) => isLive(u) && canMove(u)).sort(byEid);
    const plans = new Map(); // team → plan ('start' resolves per side; one shared plan per team)
    let slot = 0;
    for (const u of list) {
      if (!plans.has(u.team)) plans.set(u.team, this.#plan(orderDef, this.sc.sideOf(u.team)?.id ?? null));
      const plan = plans.get(u.team);
      if (!plan) continue;
      if (this.sc.isHuman(u.team)) { this.#orderHuman(u, plan, slot++); continue; }
      let rec = this.#recOf(u);
      if (!rec) { rec = this.#newRec(u, slot, null, this.#fallbackFor(u.team, false), false); this.#insertRec(rec); }
      rec.slot = slot++;
      rec.plan = plan;
      rec.step = 0;
      rec.issued = this.#issue(rec) === ISSUED;
      if (!rec.issued && !notReady(u) && !this.#hasSteps(rec)) rec.plan = null;
    }
  }

  /** Resolved order: route / path points (shared by the group), target reference */
  #plan(o, sideId) {
    const type = ORDER_TYPES.includes(o.type) ? o.type : 'attackMove';
    const point = (ref) => {
      const p = typeof ref === 'string' || (ref && typeof ref === 'object') ? this.sc.points(ref, sideId)[0] : null;
      if (!p && ref != null) this.sc.warn(`order: point "${typeof ref === 'string' ? ref : JSON.stringify(ref)}" not found`);
      return p ? new THREE.Vector3(p.x, this.world.heightAt?.(p.x, p.z) ?? 0, p.z) : null;
    };
    const points = (refs) => (Array.isArray(refs) ? refs.map(point).filter(Boolean) : []);
    const plan = { type, route: null, path: null, targetRef: null, point: null };
    switch (type) {
      case 'attackMove':
      case 'move': {
        const route = points(o.via);
        const to = o.to != null ? point(o.to) : null;
        if (to) route.push(to);
        if (!route.length) return null;
        plan.route = route;
        return plan;
      }
      case 'patrol':
        plan.path = points(Array.isArray(o.path) && o.path.length ? o.path : [o.to]);
        return plan.path.length ? plan : null;
      case 'guard':
        if (typeof o.target === 'string') plan.targetRef = o.target;
        else plan.point = point(o.to);
        return plan.targetRef || plan.point ? plan : null;
      case 'attackTarget':
        plan.targetRef = typeof o.target === 'string' ? o.target : null;
        return plan.targetRef ? plan : null;
      default: // hold
        return plan;
    }
  }

  #hasSteps(rec) { return ROUTE_ORDERS.includes(rec.plan?.type) && rec.step < rec.plan.route.length; }

  /** Point of route step / guard point spread by the unit's slot (scratch vector) */
  #spot(base, slot) {
    slotOffset(slot, SCENARIO.orderSpacing, _off);
    const x = base.x + _off.x;
    const z = base.z + _off.z;
    return _p.set(x, this.world.heightAt?.(x, z) ?? base.y, z);
  }

  /** Gives the current step of rec.plan: ISSUED, WAIT (unit not ready), DONE (finished / impossible) */
  #issue(rec) {
    const u = rec.unit;
    const plan = rec.plan;
    if (!plan) return DONE;
    if (notReady(u)) return WAIT;
    switch (plan.type) {
      case 'attackMove':
      case 'move': {
        if (rec.step >= plan.route.length) return DONE;
        const p = this.#spot(plan.route[rec.step], rec.slot);
        const ok = plan.type === 'attackMove' && canFight(u) ? this.#do(u, 'attackMove', p) : this.#do(u, 'move', p);
        rec.kind = plan.type;
        return ok ? ISSUED : DONE;
      }
      case 'patrol':
        rec.kind = 'patrol';
        return this.#patrol(u, plan.path, rec.slot) ? ISSUED : DONE;
      case 'guard': {
        rec.kind = 'guard';
        if (plan.targetRef) {
          const target = this.#pickTarget(u, plan.targetRef, false);
          return target && this.#do(u, 'guard', target) ? ISSUED : DONE;
        }
        return this.#do(u, 'guard', this.#spot(plan.point, rec.slot)) ? ISSUED : DONE;
      }
      case 'attackTarget': {
        rec.kind = 'attackTarget';
        const target = this.#pickTarget(u, plan.targetRef, true);
        return target && this.#do(u, 'attack', target) ? ISSUED : DONE;
      }
      default: // hold
        rec.kind = 'hold';
        this.#hold(u);
        return ISSUED;
    }
  }

  /** One order through the unit's own method (like the unit commands), queue dropped first */
  #do(u, type, arg) {
    clearQueue(u);
    switch (type) {
      case 'attackMove': return typeof u.attackMoveTo === 'function' ? u.attackMoveTo(arg) : Boolean(u.moveTo?.(arg));
      case 'move': return Boolean(u.moveTo?.(arg));
      case 'guard': return typeof u.guard === 'function' ? u.guard(arg) : false;
      case 'attack': return typeof u.attackUnit === 'function' ? u.attackUnit(arg) : false;
      default: return false;
    }
  }

  /** Patrol along the whole path (native patrol order: fights on contact, goes on); 1 point = there and back */
  #patrol(u, path, slot) {
    if (!path?.length) return false;
    if (typeof u.patrol !== 'function') return Boolean(u.moveTo?.(this.#spot(path[0], slot)));
    clearQueue(u);
    if (!u.patrol(this.#spot(path[0], slot))) return false;
    if (path.length > 1 && u.order?.type === 'patrol') {
      const pts = [];
      for (const p of path) { const s = this.#spot(p, slot); pts.push(new THREE.Vector3(s.x, s.y, s.z)); }
      u.order.points = pts;
      u.order.index = 0;
    }
    return true;
  }

  /** Stay and fight around the current spot (guard of the own position); units without guard just stop */
  #hold(u) {
    if (typeof u.guard === 'function') { clearQueue(u); if (u.guard(_p.set(u.position.x, u.position.y, u.position.z))) return; }
    this.#stop(u);
  }

  #stop(u) { u.order = null; clearQueue(u); }

  /** Order for a unit of a human side: first step now, the rest of the route queued (it stays the player's unit) */
  #orderHuman(u, plan, slot) {
    switch (plan.type) {
      case 'attackMove':
      case 'move': {
        const type = plan.type === 'attackMove' && typeof u.attackMoveTo === 'function' ? 'attackMove' : 'move';
        plan.route.forEach((p, i) => {
          const s = this.#spot(p, slot);
          const v = new THREE.Vector3(s.x, s.y, s.z);
          const run = () => (type === 'attackMove' ? u.attackMoveTo(v) : Boolean(u.moveTo?.(v)));
          issueOrder(u, { type, ref: { target: v }, run }, i > 0);
        });
        return;
      }
      case 'patrol': this.#patrol(u, plan.path, slot); return;
      case 'guard': {
        const target = plan.targetRef ? this.#pickTarget(u, plan.targetRef, false) : this.#spot(plan.point, slot);
        if (target) this.#do(u, 'guard', target);
        return;
      }
      case 'attackTarget': { const target = this.#pickTarget(u, plan.targetRef, true); if (target) this.#do(u, 'attack', target); return; }
      default: this.#hold(u);
    }
  }

  /** Nearest live unit of a reference (enemies only for an attack), ties by eid; no allocation */
  #pickTarget(u, ref, enemy) {
    const list = this.sc.collectUnits(ref, this._list);
    let best = null;
    let bestD = Infinity;
    for (let i = 0; i < list.length; i++) {
      const o = list[i];
      if (o === u || !isTargetable(o) || (enemy && !areEnemies(u, o))) continue;
      const d = (o.position.x - u.position.x) ** 2 + (o.position.z - u.position.z) ** 2;
      if (d < bestD) { best = o; bestD = d; } // list is in eid order: the first of equals stays
    }
    list.length = 0;
    return best;
  }

  /** Nearest target of a human side the unit may attack (waves mode), ties by eid; no allocation */
  #nearestPlayerTarget(u) {
    const players = this.sc.humanTeams;
    const w = this.world;
    let best = null;
    let bestD = Infinity;
    for (let l = 0; l < UNIT_LISTS.length; l++) {
      const list = w[UNIT_LISTS[l]];
      for (let i = 0; i < list.length; i++) {
        const o = list[i];
        if (!players.includes(o.team) || !isTargetable(o) || !areEnemies(u, o)) continue;
        const d = (o.position.x - u.position.x) ** 2 + (o.position.z - u.position.z) ** 2;
        if (d < bestD || (d === bestD && (o.eid ?? 0) < (best.eid ?? 0))) { best = o; bestD = d; }
      }
    }
    return best;
  }

  // ---------- update ----------

  /** Re-plans the driven units (Scenario: tick % SCENARIO.forcesEveryTicks === 0); eid order, no allocation */
  update() {
    if (this.disposed) return;
    this.#reap();
    this.#prune();
    const tick = this.world.tick;
    for (let i = 0; i < this.recs.length; i++) {
      const rec = this.recs[i];
      const u = rec.unit;
      if (u.scnDriven === 'convoy') continue; // [K3a] a K3b convoy owns its members
      setDriven(rec, true); // [K3a] refresh (a new crew boarded, a convoy released the unit)
      if (rec.fallback === 'civilians' && !rec.plan) { this.#civilian(rec, tick); continue; } // [K3a] also while walking
      if (rec.kind === 'patrol') this.#patrolResume(rec, u);
      if (u.inside || u.order || u.orderQueue?.length) continue; // busy (or inside a mech / bay)
      if (rec.plan) {
        if (rec.issued) { // the issued step is finished
          rec.issued = false;
          if (ROUTE_ORDERS.includes(rec.plan.type)) rec.step++;
        }
        const r = this.#issue(rec);
        if (r === ISSUED) { rec.issued = true; continue; }
        if (r === WAIT) continue;
        rec.plan = null;
      }
      this.#fallback(rec);
    }
  }

  /** Behaviour of an idle unit without an own order, by the mode of its side */
  #fallback(rec) {
    const u = rec.unit;
    if (notReady(u)) return;
    switch (rec.fallback) {
      case 'waves': {
        if (!canFight(u)) return;
        const target = this.#nearestPlayerTarget(u);
        if (!target) { rec.kind = 'none'; return; }
        if (this.#do(u, 'attackMove', _p.set(target.position.x, target.position.y, target.position.z))) rec.kind = 'seek';
        return;
      }
      case 'patrol': {
        const plan = this.modes[u.team]?.plan;
        if (plan && this.#patrol(u, plan.path, rec.slot)) { rec.kind = 'patrol'; return; }
        if (rec.kind !== 'hold') { this.#hold(u); rec.kind = 'hold'; }
        return;
      }
      case 'hold':
        if (rec.kind !== 'hold') { this.#hold(u); rec.kind = 'hold'; }
        return;
      case 'civilians':
        this.#civilian(rec, this.world.tick);
        return;
      default: // script / none
    }
  }

  // ---------- [K3a] patrol return, civilians, relation flips ----------

  /**
   * A patrol unit broke off for a fight (order 'attack' resuming the patrol); when the patrol order is back, it heads for
   * the nearest point of its path instead of the one it was walking to. No allocation.
   */
  #patrolResume(rec, u) {
    const o = u.order;
    if (!o) return;
    if (o.type === 'attack') { if (o.resume?.type === 'patrol') rec.fought = true; return; }
    if (!rec.fought || o.type !== 'patrol' || !o.points?.length) return;
    rec.fought = false;
    let best = o.index;
    let bestD = Infinity;
    for (let k = 0; k < o.points.length; k++) {
      const p = o.points[k];
      const d = (p.x - u.position.x) ** 2 + (p.z - u.position.z) ** 2;
      if (d < bestD) { best = k; bestD = d; } // first of equals stays
    }
    if (best !== o.index) { o.index = best; resumeOrder(o); }
  }

  /** Combat hook (k3a/K3aState): a hit on `unit` by `attacker` – remembered for civilians who run from it */
  noteCombat(unit, attacker) {
    if (this.disposed || this.civTeams === 0) return;
    const e = this.combat[this.combatHead];
    this.combatHead = (this.combatHead + 1) % this.combat.length;
    e.seq = ++this.combatSeq;
    e.tick = this.world.tick;
    e.vx = unit.position.x; e.vz = unit.position.z;
    e.ax = attacker.position?.x ?? e.vx; e.az = attacker.position?.z ?? e.vz;
  }

  /** Newest recent hit within CIV_ALERT_RADIUS of the unit (victim or shooter), or null */
  #civThreat(u, tick) {
    const r2 = CIV_ALERT_RADIUS * CIV_ALERT_RADIUS;
    const x = u.position.x;
    const z = u.position.z;
    let best = null;
    for (let i = 0; i < this.combat.length; i++) {
      const e = this.combat[i];
      if (e.seq === 0 || tick - e.tick > CIV_ALERT) continue;
      if ((e.vx - x) ** 2 + (e.vz - z) ** 2 > r2 && (e.ax - x) ** 2 + (e.az - z) ** 2 > r2) continue;
      if (!best || e.seq > best.seq) best = e;
    }
    return best;
  }

  /** One run of CIV_FLEE_DISTANCE away from the nearer of the hit's points (victim / shooter), inside the map */
  #civFlee(u, e) {
    const x = u.position.x;
    const z = u.position.z;
    const dv = (e.vx - x) ** 2 + (e.vz - z) ** 2;
    const da = (e.ax - x) ** 2 + (e.az - z) ** 2;
    let dx = x - (dv <= da ? e.vx : e.ax);
    let dz = z - (dv <= da ? e.vz : e.az);
    let len = Math.hypot(dx, dz);
    if (len < 1e-6) { // standing on the spot: a direction from world.rng
      const a = this.world.rng.next() * Math.PI * 2;
      dx = Math.sin(a); dz = Math.cos(a); len = 1;
    }
    const half = this.world.nav?.half ?? this.world.map?.half;
    let tx = x + (dx / len) * CIV_FLEE_DISTANCE;
    let tz = z + (dz / len) * CIV_FLEE_DISTANCE;
    if (half > 0) {
      const m = Math.max(0, half - CIV_MAP_MARGIN);
      tx = Math.min(m, Math.max(-m, tx));
      tz = Math.min(m, Math.max(-m, tz));
    }
    return this.#do(u, 'move', _p.set(tx, this.world.heightAt?.(tx, tz) ?? 0, tz));
  }

  /**
   * Civilians (DESIGN 6): unarmed; a hit nearby (CIV_ALERT) → run away from it (re-aimed every CIV_FLEE_REPLAN while it
   * lasts); otherwise walk to a random point of the side's area, pause (CIV_PAUSE + rng), walk again. world.rng only here,
   * units in eid order (update loop) → deterministic.
   */
  #civilian(rec, tick) {
    const u = rec.unit;
    if (u.inside || notReady(u) || !canMove(u)) return;
    u.scnUnarmed = true;
    const threat = this.#civThreat(u, tick);
    if (threat) {
      if (rec.kind === 'flee' && tick < rec.until) return;
      if (this.#civFlee(u, threat)) { rec.kind = 'flee'; rec.until = tick + CIV_FLEE_REPLAN; }
      return;
    }
    if (u.order || u.orderQueue?.length) return; // walking (a wander or the rest of a run)
    if (rec.kind === 'wander') { rec.kind = 'pause'; rec.until = tick + CIV_PAUSE + this.world.rng.int(CIV_PAUSE_RAND + 1); return; }
    if (rec.kind === 'pause' && tick < rec.until) return;
    const box = this.modes[u.team]?.area;
    if (!box) { rec.kind = 'none'; return; }
    const tx = box.x0 + this.world.rng.next() * (box.x1 - box.x0);
    const tz = box.z0 + this.world.rng.next() * (box.z1 - box.z0);
    if (this.#do(u, 'move', _p.set(tx, this.world.heightAt?.(tx, tz) ?? 0, tz))) rec.kind = 'wander';
    else { rec.kind = 'pause'; rec.until = tick + CIV_PAUSE; } // unreachable point: try another one later
  }

  /**
   * After a relation flip (K3aState): units seeking a player target re-pick on the next update (attack orders on
   * non-enemies are dropped by K3aState itself). No allocation.
   */
  relationsChanged() {
    if (this.disposed) return;
    for (let i = 0; i < this.recs.length; i++) {
      const rec = this.recs[i];
      if (rec.kind !== 'seek') continue;
      this.#stop(rec.unit);
      rec.kind = 'none';
    }
  }

  /** Drops dead units and units now owned by a human side (setOwner) from the driven list and dead ones from labels */
  #prune() {
    let w = 0;
    for (let i = 0; i < this.recs.length; i++) {
      const rec = this.recs[i];
      if (isLive(rec.unit) && !this.sc.isHuman(rec.unit.team)) this.recs[w++] = rec;
      else { // [K3a] dead or the player's now (setOwner); a convoy mark ('convoy', K3b) stays
        setDriven(rec, false); // a crew that bailed out of a destroyed mech is free too
        rec.unit.scnUnarmed = false;
      }
    }
    this.recs.length = w;
    for (const l of this.labels.values()) {
      let k = 0;
      for (let i = 0; i < l.units.length; i++) if (isLive(l.units[i])) { l.teams[k] = l.teams[i]; l.units[k++] = l.units[i]; }
      l.units.length = k;
      l.teams.length = k;
    }
  }

  // ---------- queries ----------

  /**
   * Live units of a label + those still to appear (waveAlive). A mech counts once (its crew is not counted).
   * [capture] A unit lost to a hostile team (captured crewless mech, defector – lostFrom) no longer counts.
   */
  aliveCount(label) {
    const l = this.labels.get(label);
    if (!l) return 0;
    this.#reap();
    let n = l.pending;
    for (let i = 0; i < l.units.length; i++) if (isLive(l.units[i]) && !lostFrom(l.units[i], l.teams[i])) n++;
    return n;
  }

  /** Units of a label in eid order (may contain dead ones until the next update – callers filter) */
  unitsOf(label) { return this.labels.get(label)?.units ?? EMPTY; }

  /** [capture] Team each unit of unitsOf(label) had when it joined (same index) */
  teamsOf(label) { return this.labels.get(label)?.teams ?? EMPTY; }

  /** [capture] Scenario.setOwner: the unit's new team becomes its join team in every label (a scripted change is no loss) */
  rejoin(unit) {
    for (const l of this.labels.values()) {
      const i = l.units.indexOf(unit);
      if (i >= 0) l.teams[i] = unit.team;
    }
  }

  // ---------- hash / dispose ----------

  hashInto(mix) {
    const text = (s) => { const v = String(s ?? ''); for (let i = 0; i < v.length; i++) mix(v.charCodeAt(i)); mix(v.length); };
    mix(0x0f0ce5);
    mix(this.recs.length);
    for (const rec of this.recs) {
      mix(rec.unit.eid ?? -1);
      mix(KIND_CODE[rec.kind] ?? 0);
      mix(MODE_CODE[rec.fallback] ?? 0);
      mix(rec.plan ? ORDER_TYPES.indexOf(rec.plan.type) + 1 : 0);
      mix(rec.step);
      mix(rec.issued ? 1 : 0);
      mix(rec.slot);
      mix(rec.until); mix(rec.fought ? 1 : 0); // [K3a]
    }
    mix(this.combatSeq); mix(this.combatHead); mix(this.civTeams); // [K3a]
    if (this.civTeams > 0) for (const e of this.combat) { mix(e.seq); mix(e.tick); } // recent hits steer future flights
    mix(this.pendingScripted);
    mix(this.pending.length);
    mix(this.spawnSeq);
    for (const name of [...this.labels.keys()].sort()) {
      const l = this.labels.get(name);
      text(name);
      mix(l.pending);
      mix(l.units.length);
    }
    for (const m of this.modes) { mix(MODE_CODE[m?.mode] ?? (m?.mode ? 9 : 0)); mix(m?.path?.length ?? 0); }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    for (const rec of this.recs) { setDriven(rec, false); rec.unit.scnUnarmed = false; } // [K3a]
    this.recs.length = 0;
    this.pending.length = 0;
    this.labels.clear();
    disposeEntities(this.world);
  }
}
