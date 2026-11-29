// Steel Men – [K3a] scenario state of the campaign AI modes (DESIGN 3.1 `losses`, 6; docs/notes/k3a-forces.md).
// One instance per Scenario (sc.k3a), created by Scenario through registerScenarioExtension (k3a/index.js):
//   - Combat hook (setScenarioCombatHooks): every hit with a known attacker → losses counters (kills), provocations of
//     neutral sides with provokeOnDamage, civilian alarm (Forces.noteCombat); collateral: neutrals take blasts / strays.
//   - update(tick) (start of Scenario.update, every tick): queued provocations → relation 'hostile' (+ event 'relation');
//     relation flip (Alliances.relationsVersion changed) → attack orders on non-enemies dropped, Forces re-plan.
//   - track(target, by, since) → tracker index (losses.prepare); lossCount(i) O(1).
//   - initialStructuresOf(team) → frozen [{ unitId, x, z, yaw }] placed before the Scenario (W1 fortress rebuild).
// The constructor changes nothing global: the Combat hooks are installed at the first update (QA V1), removed in dispose.
// Simulation code: hits arrive in simulation order, units in list order, no world.rng, no allocation per hit.
import { setScenarioCombatHooks, scenarioCombatHooks, areEnemies } from '../../Combat.js';
import { areNeutral, relationsVersion } from '../../Alliances.js';
import { resumeOrder, returnHome } from '../../../units/UnitCombat.js';

const UNIT_LISTS = ['mechs', 'vehicles', 'crews', 'structures'];
const T_TAG = 1;
const T_TEAMS = 2;
const T_WAVE = 3;
const T_ENTITY = 4;
const T_ZONE = 5;
const EMPTY = Object.freeze([]);

export class K3aState {
  /** @param {import('../Scenario.js').Scenario} sc */
  constructor(sc) {
    this.sc = sc;
    this.world = sc.world;
    this.trackers = [];   // losses: { key, kind, tag, teams, label, entity, zoneRef, zone, by, since, count }
    this.trackerByKey = new Map();
    const n = sc.teamCount;
    this.provokes = new Uint8Array(n); // team → its side provokes on damage
    for (const s of sc.def.sides) if (s.provokeOnDamage === true || s.ai?.provokeOnDamage === true) this.provokes[s.team] = 1;
    this.provokeQueued = new Uint8Array(n * n); // victim × attacker already queued
    this.provokeQueue = new Int16Array(n * n * 2); // [victim, attacker] pairs
    this.provokeLen = 0;
    this.provokeCount = 0;
    this.relVersion = -1; // baseline taken at the first update (the constructor runs before Scenario sets the relations)
    this.flips = 0;
    this.disposed = false;
    this.hooks = {
      onDamage: (attacker, unit, dealt, killed) => this.#onDamage(attacker, unit, dealt, killed),
      collateral: (attacker, unit) => areNeutral(attacker.team, unit.team),
    };
    this.hooked = false; // Combat hooks go in at the first update (QA V1: a throwing Scenario constructor leaves nothing global)
    this.initial = this.#snapshotStructures();
    sc.k3a = this;
  }

  // ---------- initial structures (W1 fortress: what to rebuild) ----------

  /**
   * Structures of every team as placed before the Scenario (placement is done by then; a restored save replays the
   * same placement → same snapshot). Not walls / gates / entities. Per team a frozen array of frozen
   * { unitId, x, z, yaw } in eid order. Derived from the mission data – not hashed.
   */
  #snapshotStructures() {
    const per = Array.from({ length: this.sc.teamCount }, () => []);
    const list = [...this.world.structures].sort((a, b) => (a.eid ?? 0) - (b.eid ?? 0));
    for (const s of list) {
      if (!per[s.team] || s.isEntity || s.destroyed || s.removed || s.post) continue; // towers on wall posts: not fortress slots (as Fortress.#record)
      const st = s.stats;
      if (st && (st.placement === 'wall' || st.gate || st.gateUpgrade)) continue;
      per[s.team].push(Object.freeze({ unitId: s.unitId, x: s.position.x, z: s.position.z, yaw: s.rotation?.y ?? 0 }));
    }
    return per.map((a) => Object.freeze(a));
  }

  /** Initial structures of a team (frozen array, no allocation; empty for an unknown team) */
  initialStructuresOf(team) { return this.initial[team] ?? EMPTY; }

  // ---------- losses ----------

  /**
   * Tracker of kills of `target` (tag:x / side ref or group / wave:label / entity:id / m:zone) by teams of `by`, counted
   * only while flag `since` is set (null = always). Same parameters share one tracker. Called from losses.prepare.
   */
  track(target, by = '*', since = null) {
    const key = `${target}|${by}|${since ?? ''}`;
    const known = this.trackerByKey.get(key);
    if (known !== undefined) return known;
    const sc = this.sc;
    const tr = { key, kind: T_TEAMS, tag: null, teams: null, label: null, entity: null, zone: -1, by: sc.teams(by), since, count: 0 };
    if (target.startsWith('tag:')) { tr.kind = T_TAG; tr.tag = target.slice(4); }
    else if (target.startsWith('wave:')) { tr.kind = T_WAVE; tr.label = target.slice(5); }
    else if (target.startsWith('entity:')) { tr.kind = T_ENTITY; tr.entity = target.slice(7); }
    else if (target.startsWith('m:')) {
      tr.kind = T_ZONE;
      tr.zone = sc.zones.zoneOf(target);
      if (tr.zone < 0) sc.warn(`losses: map has no zone ${target}`);
    } else tr.teams = sc.teams(target);
    this.trackers.push(tr);
    this.trackerByKey.set(key, this.trackers.length - 1);
    return this.trackers.length - 1;
  }

  lossCount(i) { return this.trackers[i]?.count ?? 0; }

  #matches(tr, u) {
    switch (tr.kind) {
      case T_TAG: return Boolean(u.scnTags?.includes(tr.tag));
      case T_WAVE: return this.sc.forces?.unitsOf(tr.label).includes(u) ?? false; // dead ones stay until the next prune
      case T_ENTITY: return Boolean(u.isEntity) && (tr.entity === '*' || u.entityId === tr.entity);
      case T_ZONE: return tr.zone >= 0 && this.sc.zones.contains(tr.zone, u.position.x, u.position.z);
      default: return tr.teams.includes(u.team);
    }
  }

  // ---------- Combat hook ----------

  #onDamage(attacker, unit, dealt, killed) {
    if (this.disposed || unit.world !== this.world || !(dealt > 0 || killed)) return;
    const at = attacker.team;
    const vt = unit.team;
    this.sc.forces?.noteCombat(unit, attacker);
    // provocation: a neutral side with provokeOnDamage hurt by team `at` (applied in update – not inside Combat's loops)
    const n = this.provokes.length;
    if (vt !== at && at >= 0 && at < n && this.provokes[vt] === 1 && areNeutral(vt, at)) {
      const k = vt * n + at; // both teams inside the table: no aliasing of another pair
      if (this.provokeQueued[k] === 0) {
        this.provokeQueued[k] = 1;
        this.provokeQueue[this.provokeLen++] = vt;
        this.provokeQueue[this.provokeLen++] = at;
      }
    }
    if (!killed) return;
    const flags = this.sc.flags;
    for (let i = 0; i < this.trackers.length; i++) {
      const tr = this.trackers[i];
      if (!tr.by.includes(at) || (tr.since !== null && flags[tr.since] !== true) || !this.#matches(tr, unit)) continue;
      tr.count++;
    }
  }

  // ---------- per tick ----------

  update() {
    if (this.disposed) return;
    const sc = this.sc;
    if (this.relVersion < 0) this.relVersion = relationsVersion(); // relations of the mission are set by now
    if (!this.hooked) { setScenarioCombatHooks(this.hooks); this.hooked = true; } // the Scenario is fully built now
    // provocations in hit order: victim side ↔ attacker side hostile (event 'relation' cause 'provoke')
    for (let i = 0; i < this.provokeLen; i += 2) {
      const vt = this.provokeQueue[i];
      const at = this.provokeQueue[i + 1];
      this.provokeQueued[vt * this.provokes.length + at] = 0;
      if (!areNeutral(vt, at)) continue; // changed meanwhile (action `relation`)
      const a = sc.sideOf(vt);
      const b = sc.sideOf(at);
      if (!a || !b) continue;
      sc.setRelation(a.id, b.id, 'hostile', 'provoke');
      this.provokeCount++;
    }
    this.provokeLen = 0;
    const v = relationsVersion();
    if (v === this.relVersion) return;
    this.relVersion = v;
    this.flips++;
    this.#afterFlip();
  }

  /** Relation table changed: drop attacks / remembered attackers that are no longer enemies; Forces re-plan seekers */
  #afterFlip() {
    const w = this.world;
    for (let l = 0; l < UNIT_LISTS.length; l++) {
      const list = w[UNIT_LISTS[l]];
      for (let i = 0; i < list.length; i++) {
        const u = list[i];
        const o = u.order;
        if (o?.type === 'attack' && o.target && !areEnemies(u, o.target)) {
          // attack-move / patrol / guard goes on, a defending unit walks home, a plain attack ends (as UnitCombat.updateTarget)
          u.order = o.resume ? resumeOrder(o.resume) : o.home ? returnHome(o.home) : null;
        }
        if (u.lastAttacker && !areEnemies(u, u.lastAttacker)) u.lastAttacker = null;
        const q = u.orderQueue; // queued attacks on units that are no longer enemies are dropped (in place)
        if (q?.length) {
          let k = 0;
          for (let j = 0; j < q.length; j++) {
            const t = q[j].type === 'attack' ? q[j].ref?.target : null;
            if (t && typeof t === 'object' && 'team' in t && !areEnemies(u, t)) continue;
            q[k++] = q[j];
          }
          q.length = k;
        }
      }
    }
    this.sc.forces?.relationsChanged?.();
  }

  // ---------- hash / dispose ----------

  hashInto(mix) {
    mix(0x3a3a0001);
    mix(this.trackers.length);
    for (const tr of this.trackers) mix(tr.count);
    mix(this.provokeLen);
    mix(this.provokeCount);
    mix(this.flips);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    if (this.hooked && scenarioCombatHooks() === this.hooks) setScenarioCombatHooks(null);
    if (this.sc.k3a === this) this.sc.k3a = null;
    this.trackers.length = 0;
    this.trackerByKey.clear();
  }
}
