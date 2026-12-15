// Steel Men – [K9] DETECT: condition `detected` – "an enemy has spotted a unit of the player" (alarm; Z3, docs/notes/k9-w1.md).
//   { "type": "detected",
//     "by": "@enemies",        watching sides (side id / group / array; default '@enemies')
//     "target": "@players",    whose units must stay unseen: side ref / group / tag:x / @hero / wave:x (default '@players')
//     "watchers": "tag:tower", optional: only these units watch (per-unit sight check, see below)
//     "zone": "m:z",           optional: only targets standing in this marker zone count
//     "range": 60,             optional: fixed sight radius of every watcher (world units; per-unit check)
//     "rangeMul": 0.8,         optional: × each watcher's own sight radius (per-unit check)
//     "seconds": 2,            suspicion: sight needed (accumulated) before the alarm; 0 = at once (default)
//     "decay": 1,              suspicion falls this many times as fast as it grows while unseen (0 = never; default 1)
//     "mode": "latch" }        latch (default) = true from the alarm on; state = true while the suspicion is full;
//                              edge = true only in the evaluation in which the suspicion became full
// Sight = the game's own fog of war: without watchers / range / rangeMul a target is seen when FogOfWar.canTeamSee(team, unit)
// for a team of `by` (team sight grid: sight radius × STORM / VORTEX, alliance-shared, scenario reveal boxes, cloak + detection).
// Per-unit check (or fog mode 'off' / no fog): a watcher sees a target within max(FOG.minSight, sightRange × scenarioSightMul)
// (× rangeMul, or `range`), with the FogOfWar rules for who sees (alive, outside, finished building, crewed mech) and
// Stealth.hiddenFrom for cloaked targets.
// Extension `k9detect` (sc.k9detect): one watch per distinct parameter set, updated every SCENARIO.evalEveryTicks in
// update(tick) – before the triggers of the same tick – whether or not a trigger evaluates it; state hashed.
//   sc.k9detect.level(i) → 0..1 suspicion, alarmed(i), spotted(i) → eid of the last seen target (-1), alarms(i) → count.
// Simulation code: world.tick only, units in eid order (collectUnits), no allocation in update (scratch arrays).
import { FOG, SCENARIO } from '../../../config.js';
import { registerScenarioExtension } from '../Scenario.js';
import { registerCondition } from '../registry.js';
import { isLive } from '../Zones.js';
import { scenarioSightMul } from '../../Auras.js';
import { areAllies } from '../../Alliances.js';

const MODES = ['latch', 'state', 'edge'];
const MODE_CODE = { latch: 0, state: 1, edge: 2 };
const HASH_SEED = 0x6b390d01;
const TARGETS = [];  // scratch: targets of one watch (single-threaded, not re-entrant)
const WATCHERS = []; // scratch: watcher units of one watch

/** Does a unit reveal its surroundings? (same rules as FogOfWar.#sees; scenario entities are objects, not watchers) */
function canWatch(u) {
  if (!isLive(u) || u.inside || !u.world || u.isEntity) return false;
  if (u.isStructure && !u.complete && !u.stats?.revealsWhileBuilding) return false;
  return !('parts' in u) || !!u.crew || FOG.crewlessMechsSee;
}

class K9Detect {
  /** @param {import('../Scenario.js').Scenario} sc */
  constructor(sc) {
    this.sc = sc;
    this.world = sc.world;
    this.every = Math.max(1, SCENARIO.evalEveryTicks);
    this.watches = [];        // { key, by, target, watchers, zone, range, rangeMul, need, decay, mode, level, over, alarmed, edgeTick, spotted, alarms }
    this.byKey = new Map();   // key -> index (lookup only, never iterated)
    sc.k9detect = this;
  }

  /** Watch of a compiled `detected` condition (prepare); same parameters share one watch → index */
  watch(c) {
    const key = [c.by ?? '@enemies', c.target ?? '@players', c.watchers ?? '', c.zone ?? '', c.range ?? '', c.rangeMul ?? '',
      c._need ?? 0, c.decay ?? 1, c.mode ?? 'latch'].join('|');
    const known = this.byKey.get(key);
    if (known !== undefined) return known;
    const zone = c.zone ? this.sc.zones.zoneOf(c.zone) : -1;
    if (c.zone && zone < 0) this.sc.warn(`detected: map has no zone ${c.zone}`);
    this.watches.push({
      key, by: c.by ?? '@enemies', target: c.target ?? '@players', watchers: c.watchers ?? null,
      zoneRef: c.zone ?? null, zone, range: c.range ?? 0, rangeMul: c.rangeMul ?? 1,
      perUnit: c.watchers != null || c.range != null || c.rangeMul != null,
      need: c._need ?? 0, decay: c.decay ?? 1, mode: MODE_CODE[c.mode ?? 'latch'] ?? 0,
      level: 0, over: false, alarmed: false, edgeTick: -1, spotted: -1, alarms: 0,
    });
    this.byKey.set(key, this.watches.length - 1);
    return this.watches.length - 1;
  }

  update(tick) {
    if (!this.watches.length || tick % this.every !== 0) return;
    const fog = this.world.fog;
    const gridOk = !!fog && fog.mode !== 'off';
    for (let i = 0; i < this.watches.length; i++) {
      const w = this.watches[i];
      const seen = w.perUnit || !gridOk ? this.#scanUnits(w) : this.#scanFog(w, fog);
      if (seen) w.level = Math.min(w.need, w.level + this.every);
      else w.level = Math.max(0, w.level - this.every * w.decay);
      const over = w.need === 0 ? seen : w.level >= w.need; // decay 0: a full suspicion stays full
      if (over && !w.over) { w.edgeTick = tick; w.alarms++; }
      if (over) w.alarmed = true;
      w.over = over;
    }
  }

  /** Is a target countable (outside a vehicle / mech, inside the zone when one is given)? */
  #targetOk(w, u) {
    if (u.inside) return false;
    return w.zone < 0 || this.sc.zones.contains(w.zone, u.position.x, u.position.z);
  }

  /** Team sight grids (FogOfWar) of the watching sides */
  #scanFog(w, fog) {
    const teams = this.sc.teams(w.by);
    this.sc.collectUnits(w.target, TARGETS);
    let seen = false;
    for (let i = 0; i < TARGETS.length && !seen; i++) {
      const u = TARGETS[i];
      if (!this.#targetOk(w, u)) continue;
      for (let k = 0; k < teams.length; k++) {
        if (areAllies(teams[k], u.team)) continue; // own / allied units are never "spotted"
        if (fog.canTeamSee(teams[k], u)) { seen = true; w.spotted = u.eid; break; }
      }
    }
    TARGETS.length = 0;
    return seen;
  }

  /** Per-unit sight circles of the watchers (watchers ref, range / rangeMul, or fog mode 'off') */
  #scanUnits(w) {
    const sc = this.sc;
    const teams = sc.teams(w.by);
    const stealth = this.world.stealth;
    sc.collectUnits(w.target, TARGETS);
    sc.collectUnits(w.watchers ?? '*', WATCHERS); // '*': collectUnits takes only a string ref; `teams` below limits to `by` (array too)
    let seen = false;
    for (let i = 0; i < TARGETS.length && !seen; i++) {
      const u = TARGETS[i];
      if (!this.#targetOk(w, u)) continue;
      const ux = u.position.x;
      const uz = u.position.z;
      for (let k = 0; k < WATCHERS.length; k++) {
        const v = WATCHERS[k];
        if (!teams.includes(v.team) || areAllies(v.team, u.team) || !canWatch(v)) continue;
        const r = (w.range > 0 ? w.range : Math.max(FOG.minSight, (v.stats?.sightRange ?? 0) * scenarioSightMul(v))) * w.rangeMul;
        const dx = v.position.x - ux;
        const dz = v.position.z - uz;
        if (dx * dx + dz * dz > r * r) continue;
        if (u.cloaked && stealth?.hiddenFrom(v.team, u)) continue;
        seen = true;
        w.spotted = u.eid;
        break;
      }
    }
    TARGETS.length = 0;
    WATCHERS.length = 0;
    return seen;
  }

  /** Condition value of watch i in the current evaluation */
  active(i) {
    const w = this.watches[i];
    if (!w) return false;
    if (w.mode === 1) return w.over;
    if (w.mode === 2) return w.edgeTick === this.world.tick;
    return w.alarmed;
  }

  level(i) { const w = this.watches[i]; return !w ? 0 : w.need === 0 ? (w.over ? 1 : 0) : w.level / w.need; }
  alarmed(i) { return !!this.watches[i]?.alarmed; }
  spotted(i) { return this.watches[i]?.spotted ?? -1; }
  alarms(i) { return this.watches[i]?.alarms ?? 0; }

  hashInto(mix) {
    if (!this.watches.length) return; // missions without DETECT: hash unchanged
    mix(HASH_SEED);
    mix(this.watches.length);
    for (const w of this.watches) {
      mix(Math.round(w.level * 1000)); mix(w.over ? 1 : 0); mix(w.alarmed ? 1 : 0); mix(w.edgeTick); mix(w.spotted); mix(w.alarms);
    }
  }

  dispose() {
    this.watches.length = 0;
    if (this.sc.k9detect === this) this.sc.k9detect = null;
  }
}

registerScenarioExtension('k9detect', (sc) => new K9Detect(sc));

registerCondition('detected', {
  compile(c, ctx, path) {
    ctx.checkSide(c.by ?? '@enemies', `${path}.by`);
    ctx.checkTarget(c.target ?? '@players', `${path}.target`);
    if (c.watchers != null) ctx.checkTarget(c.watchers, `${path}.watchers`);
    if (c.zone != null && (typeof c.zone !== 'string' || !c.zone.startsWith('m:'))) ctx.error(`${path}.zone: marker reference 'm:…' expected`);
    if (c.range != null && !(c.range > 0)) ctx.error(`${path}.range: > 0 expected`);
    if (c.rangeMul != null && !(c.rangeMul > 0)) ctx.error(`${path}.rangeMul: > 0 expected`);
    if (c.seconds != null && !(c.seconds >= 0)) ctx.error(`${path}.seconds: ≥ 0 expected`);
    if (c.decay != null && !(c.decay >= 0)) ctx.error(`${path}.decay: ≥ 0 expected`);
    if (c.mode != null && !MODES.includes(c.mode)) ctx.error(`${path}.mode: one of ${MODES.join(' / ')} expected`);
    c._need = ctx.ticks(c.seconds ?? 0);
  },
  prepare(sc, c) {
    c._w = sc.k9detect ? sc.k9detect.watch(c) : -1;
    if (c._w < 0) sc.warn('detected: K9 extension not registered (import src/game/scenario/k9/index.js)');
  },
  evaluate(sc, c) {
    if (c._w === undefined) c._w = sc.k9detect ? sc.k9detect.watch(c) : -1; // not prepared (nested list): once
    return c._w >= 0 && sc.k9detect.active(c._w);
  },
});
