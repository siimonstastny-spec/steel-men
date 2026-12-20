// Steel Men AI – [K3a] campaign modes of an economic AI seat (docs/campaign/DESIGN.md kap. 6, docs/notes/k3a-ai.md).
// Exists only when the match runs a scenario (world.scenario) and the team's side has seat 'ai'
// (ai.mode fullBase / fortress / ally); every hook in the AI is `ai.campaign?.…` / `if (ai.campaign)`, so without a
// scenario the AI behaves and commands exactly as before (MP / skirmish / AI-vs-AI reference unchanged).
//   fullBase – today's AI + profile: expansion yes/no, first attack, wave interval / size (× scenario difficulty),
//              attack target (scenario reference) instead of the AI's own pick
//   fortress – no expansion (builds / mines only in its area), no waves, rebuilds the original buildings in the area
//              (Fortress.js), repairs, defends its surroundings (units go back once past area + leashMargin)
//   ally     – fullBase towards the scenario's attack target (action aiMode attackTarget), helps allied (human) teams,
//              never attacks human teams; without a target it only defends and helps
//   any other mode set by the action aiMode (script, waves…) = passive: the AI sends no commands until a seat mode returns
// Parameters: data/ai/campaign.json modes[mode] ← profiles[ai.profile] ← side.ai keys ← aiMode keys (runtime, read
// once per AI update by identity of Scenario.aiModeOf(team) – the action stores a new object each time).
// Runs outside the simulation like the rest of the AI: reads scenario / world state, acts only through ai.issue.
import { AI } from '../../config.js';
import { merge } from '../AiData.js';
import { PRIORITY, dist, posOf, alive } from '../util.js';
import { FortressManager } from './Fortress.js';

/** ai.mode values with an AiPlayer (same list as MissionLoader.AI_SEAT_MODES; not imported: the AI must not load the scenario engine) */
const SEAT_MODES = ['fullBase', 'fortress', 'ally'];
/** Keys of side.ai / aiMode that are not profile parameters */
const META_KEYS = ['mode', 'profile'];
/** A reached scenario target point is not chosen again for this long (s) – Military's visited map */
const REVISIT_SECONDS = AI.campaign.revisitSeconds;
/** Wave centre this close to a scenario target unit: direct attack order on it (u) */
const ENGAGE_RADIUS = AI.campaign.engageRadius;
/** Timer offset between manager entries (s) – same spread as AiPlayer #init (i × 0.1) */
const MANAGER_SPREAD = 0.1;
/** Profiles file (data/ai/campaign.json) */
const PROFILES_FILE = 'campaign.json';

let profilesPromise = null;

/** data/ai/campaign.json (cached; missing / broken file = built-in empty profiles, the AI keeps its defaults) */
export function loadCampaignProfiles() {
  profilesPromise ??= fetch(`${AI.dataPath}${PROFILES_FILE}`)
    .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
    .catch((err) => { console.warn(`[AI] ${PROFILES_FILE} not loaded – campaign AI uses defaults`, err); return { modes: {}, profiles: {} }; });
  return profilesPromise;
}

/** The scenario side of a team when it is an economic AI seat, else null (no campaign AI) */
export function campaignSideOf(world, team) {
  const side = world?.scenario?.sideOf?.(team) ?? null;
  return side && side.seat === 'ai' ? side : null;
}

const without = (obj, keys) => {
  const out = {};
  for (const k of Object.keys(obj ?? {})) if (!keys.includes(k)) out[k] = obj[k];
  return out;
};
const scaleCount = (n, mul) => Math.max(1, Math.round(n * mul));
const isPointRef = (ref) => typeof ref === 'string' && (ref.startsWith('m:') || ref === 'start' || ref.startsWith('start:'));

export class CampaignMode {
  /**
   * @param {import('../AiPlayer.js').AiPlayer} ai
   * @param {object} side  scenario side of the team (campaignSideOf)
   */
  constructor(ai, side) {
    this.ai = ai;
    this.sc = ai.world.scenario;
    this.side = side;
    this.data = { modes: {}, profiles: {} };
    this.mode = side.ai?.mode ?? 'fullBase';
    this.params = {};
    this.passive = false;
    this.lastAiMode = null;     // last Scenario.aiModeOf object seen (identity = changed)
    this.area = null;           // { x0, z0, x1, z1 } world box of the area (fortress), lazily from the structures
    this.areaFromMarker = false;
    this.buildReserve = null;   // Fortress: cost kept for the next rebuild (Construction #reserve adds it)
    this.base = null;           // setup(): difficulty / build order / defence / attack plan before any patch
    this.allManagers = null;
    this.targetList = [];       // reused for scenario unit references
    this.pointCache = { ref: null, points: null, keys: null }; // keys[i] = Military visited key of points[i]
    this.homePoint = { x: 0, z: 0 }; // #home result (reused)
    this.clampOut = { x: 0, z: 0 };  // clamp() default result (reused; callers copy it – Military.order does)
    this.outList = [];               // leash(): units past the edge (reused)
    this.changes = 0;           // aiMode changes applied (status)
  }

  /** Loads the profiles (AiPlayer.ready waits for it) */
  load() { return loadCampaignProfiles().then((data) => { this.data = { modes: data.modes ?? {}, profiles: data.profiles ?? {} }; }); }

  /** Scenario difficulty lever (DIFFICULTY.md: firstAttack, waveInterval, waveUnits …), 1 when missing */
  lever(name) { const v = this.sc?.diff?.[name]; return Number.isFinite(v) ? v : 1; }

  get rebuilds() { return !this.passive && this.mode === 'fortress' && this.params.rebuild !== false; }

  // ---------- setup and mode changes ----------

  /**
   * Once from AiPlayer #init, after the attack plan exists and before the managers are created: keeps the unpatched
   * settings and applies the side's mode. Draws nothing from ai.rng.
   */
  setup() {
    const ai = this.ai;
    this.base = {
      diff: ai.diff, buildOrder: ai.buildOrder, defensePlan: ai.defensePlan,
      planCfg: ai.attackPlan.cfg, firstAttackAt: ai.attackPlan.firstAttackAt,
    };
    this.#configure(this.side.ai ?? {}, 0, true);
  }

  /** AiPlayer #init: the full manager list + Fortress (rebuilds, last); returns the entries that run in the current mode */
  managers(list) {
    this.fortress = new FortressManager(this.ai);
    this.allManagers = [...list, { m: this.fortress, interval: AI.intervals.construction, timer: list.length * MANAGER_SPREAD }];
    return this.#activeManagers();
  }

  /**
   * Every AI update (cheap): applies a new aiMode of the scenario. @returns {boolean} false = passive (no thinking,
   * no commands this update)
   */
  update(now) {
    const m = this.sc?.aiModeOf?.(this.ai.team) ?? null;
    if (m !== this.lastAiMode) {
      this.lastAiMode = m;
      if (m) this.#configure(m, now, false);
    }
    return !this.passive;
  }

  #configure(src, now, initial) {
    const ai = this.ai;
    const mode = src.mode ?? this.mode;
    const wasPassive = this.passive;
    this.mode = mode;
    this.passive = !SEAT_MODES.includes(mode);
    const sideAi = this.side.ai ?? {};
    const profileId = src.profile ?? sideAi.profile ?? null;
    const named = profileId ? this.data.profiles[profileId] : null;
    if (profileId && !named) console.warn(`[AI ${ai.team}] campaign profile "${profileId}" not in ${PROFILES_FILE}`);
    let p = merge(this.data.modes[mode] ?? {}, named ?? {});
    p = merge(p, without(sideAi, META_KEYS));
    if (!initial) p = merge(p, without(src, META_KEYS));
    this.params = p;
    if (!initial) this.changes++;
    // area: marker of the parameters (aiMode may move it), else the box of the structures (fortress, lazily)
    const rect = typeof p.area === 'string' ? this.sc?.markerRect?.(p.area) : null;
    this.area = rect ? { x0: rect.x0, z0: rect.z0, x1: rect.x1, z1: rect.z1 } : (this.areaFromMarker ? null : this.area);
    this.areaFromMarker = Boolean(rect);
    this.pointCache.ref = null;
    if (this.passive) {
      if (!wasPassive) { ai.queue.length = 0; ai.note(`campaign: passive (mode ${mode})`); }
      return;
    }
    this.#patch(now, initial);
    if (!initial && ai.managers && this.allManagers) ai.managers = this.#activeManagers();
    ai.note(`campaign: mode ${mode}${profileId ? ` (${profileId})` : ''}${p.attackTarget ? ` → ${p.attackTarget}` : ''}`);
  }

  /** Difficulty, build order, defence plan and attack plan for the current parameters (always from the unpatched base) */
  #patch(now, initial) {
    const ai = this.ai;
    const p = this.params;
    const b = this.base;
    const fortress = this.mode === 'fortress';
    // difficulty: nested objects cloned before a change (difficultyOf copies only the top level)
    const d = { ...b.diff, squads: { ...b.diff.squads }, attack: { ...b.diff.attack }, repair: { ...b.diff.repair } };
    if (typeof p.helpAllies === 'boolean') d.squads.helpAllies = p.helpAllies;
    if (p.superNode === false) d.squads.superNode = { ...d.squads.superNode, enabled: false };
    if (p.harass === false) d.squads.harass = { ...d.squads.harass, enabled: false };
    if (p.scoutFirst === false) d.attack.scoutFirst = false;
    if (Number.isFinite(p.repairBelow)) d.repair.buildingBelow = p.repairBelow;
    // [SW1] no superweapon of its own (program, building, launch) unless the side / profile says superweapon: true; it still runs from strikes
    if (p.superweapon !== true && d.tech?.superweapon) d.tech = { ...d.tech, superweapon: false };
    ai.diff = d;
    // fortress: only the vehicle steps of the build order (trucks / builders), no defence plan – Fortress.js rebuilds
    const order = fortress || p.buildOrder === false ? b.buildOrder.filter((s) => s.unit) : b.buildOrder;
    if (ai.buildOrder !== order) {
      ai.buildOrder = order;
      if (!initial && ai.construction) { ai.construction.step = 0; ai.bb.openingDone = false; } // steps of standing buildings pass at once
    }
    ai.defensePlan = fortress || p.defense === false ? null : b.defensePlan;
    // attack plan: first attack, wave interval / size (× scenario difficulty), raid
    const plan = ai.attackPlan;
    const cfg = { ...b.planCfg, wave: { ...b.planCfg.wave }, raid: b.planCfg.raid ? { ...b.planCfg.raid } : b.planCfg.raid, reinforce: { ...b.planCfg.reinforce } };
    const w = p.wave ?? {};
    const units = this.lever('waveUnits');
    cfg.wave.first = scaleCount(Number.isFinite(w.first) ? w.first : cfg.wave.first, units);
    cfg.wave.max = Math.max(cfg.wave.first, scaleCount(Number.isFinite(w.max) ? w.max : cfg.wave.max, units));
    if (Number.isFinite(w.growth)) cfg.wave.growth = w.growth;
    if (Number.isFinite(p.waveInterval)) cfg.wave.cooldown = Math.round(p.waveInterval * this.lever('waveInterval'));
    if (p.reinforce === false) cfg.reinforce.enabled = false;
    if (Number.isFinite(p.firstAttack)) {
      // side profile: seconds from the mission start; aiMode: seconds from the action
      plan.firstAttackAt = Math.round((initial ? 0 : now) + p.firstAttack * this.lever('firstAttack'));
    } else if (initial) plan.firstAttackAt = b.firstAttackAt;
    const raidOn = p.raid !== false && Boolean(cfg.raid?.enabled) && p.attack !== false;
    if (cfg.raid) cfg.raid.enabled = raidOn;
    plan.cfg = cfg;
    if (ai.reinforce) ai.reinforce.cfg = cfg; // Reinforce keeps the plan settings it was created with
    plan.raidAt = raidOn ? Math.max(0, plan.firstAttackAt - cfg.raid.lead) : Infinity;
    plan.raidPrepareAt = raidOn ? Math.max(0, plan.raidAt - cfg.raid.prepare) : Infinity;
    plan.harassCfg = undefined; // AttackPlan.harassConfig caches it
    // a wave out while attacking is no longer allowed (fortress, ally without a target): it comes home
    const wave = ai.bb.wave;
    if (wave && !wave.ended && !this.mayAttack(now)) wave.ended = 'recalled';
  }

  #activeManagers() {
    const p = this.params;
    return this.allManagers.filter((e) => !(p.scout === false && e.m === this.ai.scout));
  }

  // ---------- questions of the managers ----------

  /** Strategy: may a wave be started now (on top of the attack plan's own timing)? */
  mayAttack() {
    const p = this.params;
    if (this.passive || this.mode === 'fortress' || p.attack === false) return false;
    if (p.attackWithoutTarget !== false) return true;
    return Boolean(p.attackTarget) && this.#hasTarget(p.attackTarget);
  }

  /** Military default target loop: a team the mode never attacks (ally: human teams) */
  skipsTeam(team) { return this.params.noHumanTargets === true && Boolean(this.sc?.isHuman?.(team)); }

  /**
   * Military chooseTarget: the scenario's attack target { kind: 'scenario', point, key, attackEid?, team? }, null =
   * no target (an ally without one ends its wave), undefined = the AI's own choice.
   */
  target(from, military) {
    const p = this.params;
    if (p.attackTarget) {
      const t = this.#resolve(p.attackTarget, from, military);
      if (t) return t;
    }
    if (p.attackWithoutTarget !== false) return undefined; // no / spent target: the AI's own pick
    const w = this.ai.bb.wave; // nothing left to attack: the wave comes home (not lost)
    if (w && !w.ended && w.phase === 'go') w.ended = 'done';
    return null;
  }

  #points(ref) {
    const c = this.pointCache;
    if (c.ref !== ref) {
      c.ref = ref;
      c.points = this.sc?.points?.(ref, this.side.id) ?? [];
      c.keys = c.points.map((pt, i) => `scn:${ref}:${i}`);
    }
    return c.points;
  }

  #hasTarget(ref) {
    if (isPointRef(ref)) {
      const visited = this.ai.military?.visited;
      const now = this.ai.now;
      const pts = this.#points(ref);
      const keys = this.pointCache.keys;
      for (let i = 0; i < pts.length; i++) if (!visited || now - (visited.get(keys[i]) ?? -Infinity) > REVISIT_SECONDS) return true;
      return false;
    }
    return this.#nearestUnit(ref, null) !== null;
  }

  #resolve(ref, from, military) {
    if (isPointRef(ref)) {
      const pts = this.#points(ref);
      const keys = this.pointCache.keys;
      const now = this.ai.now;
      let best = null;
      let bestD = Infinity;
      for (let i = 0; i < pts.length; i++) {
        const key = keys[i];
        if (now - (military.visited.get(key) ?? -Infinity) <= REVISIT_SECONDS) continue;
        const d = dist(from, pts[i]);
        if (d < bestD) { bestD = d; best = { kind: 'scenario', point: { x: pts[i].x, z: pts[i].z }, key }; }
      }
      return best;
    }
    const u = this.#nearestUnit(ref, from);
    if (!u) return null;
    return { kind: 'scenario', point: { x: u.position.x, z: u.position.z }, key: `scn:${u.eid}`, attackEid: u.eid, team: u.team };
  }

  /** Nearest live hostile unit of a reference (structures first: a base is the target, its army comes to meet us) */
  #nearestUnit(ref, from) {
    const list = this.targetList;
    list.length = 0;
    this.sc?.collectUnits?.(ref, list);
    const per = this.ai.perception;
    let best = null;
    let bestD = Infinity;
    for (let pass = 0; pass < 2 && !best; pass++) {
      for (let i = 0; i < list.length; i++) {
        const u = list[i];
        if (!alive(u) || u.inside || !per.isEnemyTeam(u.team) || this.skipsTeam(u.team)) continue;
        if (pass === 0 && !u.isStructure) continue;
        if (!from) { best = u; break; }
        const d = dist(from, posOf(u));
        if (d < bestD) { bestD = d; best = u; }
      }
    }
    list.length = 0;
    return best;
  }

  /** Military #attack: a target unit of the scenario within ENGAGE_RADIUS of the wave → direct attack */
  engages(target, centre) { return target?.attackEid != null && dist(centre, target.point) < ENGAGE_RADIUS; }

  // ---------- area (fortress) ----------

  /**
   * Buildings of the team at the mission start [{ unitId, x, z, yaw }] (simulation snapshot after placement, K3aState –
   * the same after a save restore / AI takeover), or null when the scenario has none (then: what the AI sees first)
   */
  startStructures() {
    const list = this.sc?.k3a?.initialStructuresOf?.(this.ai.team);
    return Array.isArray(list) ? list : null;
  }

  /**
   * World box of the area; without a marker the box of the starting buildings (startStructures, else the own
   * structures at the first call that has some) + areaPad
   */
  areaBox() {
    if (this.area) return this.area;
    const start = this.startStructures();
    const list = start?.length ? start : this.ai.perception.own.structures;
    if (!list.length) return null;
    let x0 = Infinity; let z0 = Infinity; let x1 = -Infinity; let z1 = -Infinity;
    for (const s of list) {
      const x = s.position ? s.position.x : s.x;
      const z = s.position ? s.position.z : s.z;
      x0 = Math.min(x0, x); z0 = Math.min(z0, z);
      x1 = Math.max(x1, x); z1 = Math.max(z1, z);
    }
    const pad = this.params.areaPad ?? 0;
    this.area = { x0: x0 - pad, z0: z0 - pad, x1: x1 + pad, z1: z1 + pad };
    return this.area;
  }

  inArea(x, z, margin = 0) {
    const a = this.areaBox();
    return !a || (x >= a.x0 - margin && x <= a.x1 + margin && z >= a.z0 - margin && z <= a.z1 + margin);
  }

  /** Construction #search: may a building box ({x, z, halfX, halfZ}) stand there? fortress = wholly inside the area */
  allowsBox(box) {
    if (this.mode !== 'fortress') return true;
    const a = this.areaBox();
    return !a || (box.x - box.halfX >= a.x0 && box.x + box.halfX <= a.x1 && box.z - box.halfZ >= a.z0 && box.z + box.halfZ <= a.z1);
  }

  /** Construction #nextTasks: are Economy's reactive builds (power, supply, hangar…) wanted? */
  get blocksWishes() { return this.mode === 'fortress' && this.params.extraBuilds !== true; }

  /** Economy #deposits: may the team mine this deposit? (no expansion: fortress = leash box, else homeRadius) */
  mayMine(d) {
    const p = this.params;
    if (this.mode === 'fortress') return this.inArea(d.x, d.z, p.leashMargin ?? 0);
    if (p.expand !== false) return true;
    const home = this.#home();
    return !home || dist(home, d) <= (p.homeRadius ?? AI.baseRadius);
  }

  /** Centre of the area (reused object, no allocation per deposit), else the first base position */
  #home() {
    const a = this.area;
    if (!a) { const per = this.ai.perception; return per.startAnchor ?? per.own.anchor; }
    const h = this.homePoint;
    h.x = (a.x0 + a.x1) / 2;
    h.z = (a.z0 + a.z1) / 2;
    return h;
  }

  /** Military: the rally point (fortress: moved into the area in place – Military creates it fresh every think) */
  rally(point) {
    if (this.mode !== 'fortress' || !point) return point;
    return this.clamp(point, 0, point);
  }

  /**
   * A point moved into the area grown by `margin` (fortress defence point), unchanged without an area. Writes into
   * `out` (default: a reused object – copy it if it must last; Military.order copies x / z).
   */
  clamp(point, margin = this.params.leashMargin ?? 0, out = this.clampOut) {
    const a = this.areaBox();
    if (!a || !point) return point;
    const x = Math.min(a.x1 + margin, Math.max(a.x0 - margin, point.x));
    const z = Math.min(a.z1 + margin, Math.max(a.z0 - margin, point.z));
    out.x = x;
    out.z = z;
    return out;
  }

  /** Military think (last): fortress units past area + leashMargin go back to the rally point */
  leash(military, now) {
    if (this.mode !== 'fortress' || this.passive || !this.ai.bb.rally) return;
    const margin = this.params.leashMargin ?? 0;
    const out = this.outList;
    out.length = 0;
    const army = military.army;
    for (let i = 0; i < army.length; i++) {
      const u = army[i];
      if (!this.inArea(u.position.x, u.position.z, margin)) out.push(u);
    }
    if (out.length) military.order(out, 'move', this.ai.bb.rally, now, PRIORITY.urgent, true);
    out.length = 0;
  }

  // ---------- console ----------

  summary() {
    if (this.passive) return `${this.mode} (passive)`;
    const t = this.params.attackTarget ? ` → ${this.params.attackTarget}` : '';
    const f = this.mode === 'fortress' ? this.fortress?.summary() : null;
    return `${this.mode}${t}${f ? `, ${f}` : ''}${this.changes ? `, changes ${this.changes}` : ''}`;
  }
}
