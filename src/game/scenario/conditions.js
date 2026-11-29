// Steel Men – K1 condition catalog (DESIGN 3.1, rows K1 only; K3 / K5 register theirs in their own files).
// Hooks: compile(c, ctx, path) at load (seconds → ticks, reference checks), prepare(sc, c) once when the Scenario starts
// (map-dependent: zone indices, hold trackers), evaluate(sc, c) → boolean at every evaluation (no allocation: shared
// scratch arrays, counts from Zones).
// Comparisons: atLeast / atMost / eq (all given ones must hold).
import { registerCondition } from './registry.js';
import { isLive } from './Zones.js';

const SCRATCH = []; // recycled unit list (evaluation is single-threaded and not re-entrant)
const UNIT_LISTS = ['mechs', 'vehicles', 'crews', 'structures'];
const RESOURCES = ['ore', 'energy'];

/** value against c.atLeast / c.atMost / c.eq; `def` = default atLeast when none is given */
function compare(value, c, def = 1) {
  const has = c.atLeast != null || c.atMost != null || c.eq != null;
  if (!has) return value >= def;
  if (c.atLeast != null && value < c.atLeast) return false;
  if (c.atMost != null && value > c.atMost) return false;
  if (c.eq != null && value !== c.eq) return false;
  return true;
}

const kindOk = (u, kind) => {
  switch (kind ?? 'any') {
    case 'mech': return !!u.isMech;
    case 'vehicle': return !!u.isVehicle;
    case 'structure': return !!u.isStructure;
    case 'crew': return !u.isMech && !u.isVehicle && !u.isStructure;
    default: return !u.isStructure; // any = mobile units
  }
};

const OF_KINDS = ['*', 'mech', 'crew', 'vehicle', 'structure', 'entity'];

/** Splits a countOf `of` ('vehicle:<id>' / 'vehicle:*' / 'mech' / 'crew' / 'structure:<id>' / 'structure:*' / 'entity:<id>') once */
export function parseOf(of) {
  if (!of || of === '*') return { kind: '*', id: '*' };
  const i = of.indexOf(':');
  return { kind: i < 0 ? of : of.slice(0, i), id: i < 0 ? '*' : of.slice(i + 1) };
}

/** Does a unit match a parsed `of` (kind, id)? No allocation. */
export function unitMatches(u, kind, id) {
  switch (kind) {
    case '*': return true;
    case 'mech': return !!u.isMech;
    case 'crew': return !u.isMech && !u.isVehicle && !u.isStructure;
    case 'vehicle': return !!u.isVehicle && (id === '*' || u.unitId === id);
    case 'structure': return !!u.isStructure && !u.isEntity && (id === '*' || u.unitId === id);
    case 'entity': return !!u.isEntity && (id === '*' || u.entityId === id);
    default: return false;
  }
}

const checkZone = (c, ctx, path, key = 'zone') => {
  if (typeof c[key] !== 'string' || !c[key].startsWith('m:')) ctx.error(`${path}.${key}: marker reference 'm:…' expected`);
};
const prepareZone = (sc, c, key = 'zone') => {
  c._zone = sc.zones.zoneOf(c[key]);
  if (c._zone < 0) sc.warn(`condition ${c.type}: map has no zone ${c[key]}`);
};

registerCondition('time', {
  compile(c, ctx) { c.ticks = ctx.ticks(c.atLeast ?? 0); },
  evaluate(sc, c) {
    const from = c.since ? sc.flagSince(c.since) : sc.startTick;
    return from >= 0 && sc.world.tick - from >= c.ticks;
  },
});

registerCondition('timer', {
  compile(c, ctx, path) {
    ctx.checkTimer(c.id, path);
    c.leftTicks = c.leftAtMost != null ? ctx.ticks(c.leftAtMost) : -1;
  },
  evaluate(sc, c) {
    const t = sc.timerState(c.id);
    if (!t) return false;
    if (c.is === 'expired' && !t.expired) return false;
    if (c.is === 'running' && !t.running) return false;
    if (c.is === 'stopped' && (t.running || t.expired)) return false;
    if (c.leftTicks >= 0 && !(t.running && t.endTick - sc.world.tick <= c.leftTicks)) return false;
    return true;
  },
});

registerCondition('flag', {
  compile(c, ctx, path) { if (!c.id) ctx.error(`${path}: id missing`); },
  evaluate(sc, c) { return (sc.flags[c.id] === true) === (c.is ?? true); },
});

registerCondition('counter', {
  compile(c, ctx, path) { if (!c.id) ctx.error(`${path}: id missing`); },
  evaluate(sc, c) { return compare(sc.counters[c.id] ?? 0, c); },
});

registerCondition('unitsInZone', {
  compile(c, ctx, path) {
    checkZone(c, ctx, path);
    ctx.checkSide(c.side ?? '@players', `${path}.side`);
    if (c.tag) c._tagRef = `tag:${c.tag}`; // built once, not per evaluation
  },
  prepare: (sc, c) => prepareZone(sc, c),
  evaluate(sc, c) {
    const teams = sc.teams(c.side ?? '@players');
    let n;
    if (c.tag) {
      n = 0;
      sc.collectUnits(c._tagRef ?? `tag:${c.tag}`, SCRATCH);
      for (let i = 0; i < SCRATCH.length; i++) {
        const u = SCRATCH[i];
        if (!u.inside && teams.includes(u.team) && kindOk(u, c.kind) && sc.zones.contains(c._zone, u.position.x, u.position.z)) n++;
      }
      SCRATCH.length = 0;
    } else n = sc.zones.count(c._zone, teams, c.kind ?? 'any');
    return compare(n, c);
  },
});

registerCondition('zoneClear', {
  compile(c, ctx, path) { checkZone(c, ctx, path); ctx.checkSide(c.of ?? '@enemies', `${path}.of`); },
  prepare: (sc, c) => prepareZone(sc, c),
  evaluate(sc, c) { return sc.zones.count(c._zone, sc.teams(c.of ?? '@enemies'), c.kind ?? 'any') === 0; },
});

registerCondition('zoneHeld', {
  compile(c, ctx, path) {
    checkZone(c, ctx, path);
    ctx.checkSide(c.by ?? '@players', `${path}.by`);
    c.ticks = ctx.ticks(c.seconds ?? 0);
  },
  prepare(sc, c) { prepareZone(sc, c); c._hold = sc.zones.registerHold(c._zone, c.by ?? '@players'); },
  evaluate(sc, c) {
    const held = sc.zones.heldTicks(c._hold);
    return held > 0 && held - 1 >= c.ticks;
  },
});

registerCondition('destroyed', {
  compile(c, ctx, path) { ctx.checkTarget(c.target, `${path}.target`); },
  evaluate(sc, c) {
    // tag / hero references count their dead (sc.deadCount): atLeast = destroyed members (default: all, at least one died)
    // other references (side, marker) have no dead count: destroyed = none left
    sc.collectUnits(c.target, SCRATCH);
    const live = SCRATCH.length;
    SCRATCH.length = 0;
    if (!sc.keepsDead(c.target)) return live === 0;
    const dead = sc.deadCount(c.target);
    if (c.atLeast != null) return dead >= c.atLeast;
    return dead > 0 && live === 0;
  },
});

registerCondition('alive', {
  compile(c, ctx, path) { ctx.checkTarget(c.target, `${path}.target`); },
  evaluate(sc, c) {
    sc.collectUnits(c.target, SCRATCH);
    let n = 0;
    for (let i = 0; i < SCRATCH.length; i++) {
      if (c.hpBelow == null || sc.hpFraction(SCRATCH[i]) < c.hpBelow) n++;
    }
    SCRATCH.length = 0;
    return compare(n, c);
  },
});

registerCondition('countOf', {
  compile(c, ctx, path) {
    ctx.checkSide(c.side ?? '@players', `${path}.side`);
    const { kind, id } = parseOf(c.of);
    if (!OF_KINDS.includes(kind)) ctx.error(`${path}.of: unknown unit kind "${c.of}"`);
    c._ofKind = kind;
    c._ofId = id;
  },
  evaluate(sc, c) {
    const teams = sc.teams(c.side ?? '@players');
    const w = sc.world;
    let n = 0;
    for (let l = 0; l < UNIT_LISTS.length; l++) {
      const list = w[UNIT_LISTS[l]];
      for (let i = 0; i < list.length; i++) {
        const u = list[i];
        if (isLive(u) && teams.includes(u.team) && unitMatches(u, c._ofKind, c._ofId)) n++;
      }
    }
    return compare(n, c);
  },
});

registerCondition('structureCount', {
  compile(c, ctx, path) {
    ctx.checkSide(c.side ?? '@players', `${path}.side`);
    if (!Array.isArray(c.of) || !c.of.length) ctx.error(`${path}.of: structure id list expected`);
  },
  evaluate(sc, c) {
    // finished structures of the side whose id is in `of`: sum (atLeast / atMost / eq); `each: n` = every id ≥ n
    const teams = sc.teams(c.side ?? '@players');
    const list = sc.world.structures;
    const ids = c.of ?? [];
    let total = 0;
    for (let k = 0; k < ids.length; k++) {
      let n = 0;
      for (let i = 0; i < list.length; i++) {
        const s = list[i];
        if (s.complete && isLive(s) && !s.isEntity && s.unitId === ids[k] && teams.includes(s.team)) n++;
      }
      if (c.each != null && n < c.each) return false;
      total += n;
    }
    return c.atLeast == null && c.atMost == null && c.eq == null ? (c.each != null || total >= 1) : compare(total, c);
  },
});

registerCondition('waveAlive', {
  compile(c, ctx, path) { if (!c.label) ctx.error(`${path}: label missing`); },
  evaluate(sc, c) {
    const n = sc.forces?.aliveCount(c.label) ?? 0;
    return c.atLeast == null && c.atMost == null && c.eq == null ? n === 0 : compare(n, c);
  },
});

registerCondition('objective', {
  compile(c, ctx, path) { ctx.checkObjective(c.id, path); },
  evaluate(sc, c) { return sc.objectives.stateOf(c.id) === (c.state ?? 'done'); },
});

registerCondition('hero', {
  compile(c, ctx, path) { if (!['alive', 'wounded', 'dead'].includes(c.state ?? 'alive')) ctx.error(`${path}: unknown state "${c.state}"`); },
  evaluate(sc, c) { return sc.heroes.stateOf(c.slot ?? 'A') === (c.state ?? 'alive'); },
});

registerCondition('eliminated', {
  compile(c, ctx, path) { ctx.checkSide(c.side, `${path}.side`); },
  evaluate(sc, c) {
    const teams = sc.teams(c.side);
    if (!teams.length) return false;
    for (let i = 0; i < teams.length; i++) if (!sc.isEliminated(teams[i])) return false;
    return true;
  },
});

registerCondition('resources', {
  compile(c, ctx, path) { ctx.checkSide(c.side ?? '@players', `${path}.side`); },
  evaluate(sc, c) {
    // sum over the side's teams; `ore` / `energy` = at least this much
    const eco = sc.world.economy;
    if (!eco) return false;
    const teams = sc.teams(c.side ?? '@players');
    for (let k = 0; k < RESOURCES.length; k++) {
      const r = RESOURCES[k];
      if (c[r] == null) continue;
      let sum = 0;
      for (let i = 0; i < teams.length; i++) sum += eco.amount(teams[i], r);
      if (sum < c[r]) return false;
    }
    return true;
  },
});

registerCondition('dialogIdle', { evaluate: (sc) => sc.dialogIdle() });

registerCondition('coop', { evaluate: (sc, c) => sc.coop === (c.is ?? true) });

registerCondition('difficulty', {
  evaluate: (sc, c) => (Array.isArray(c.is) ? c.is.includes(sc.difficulty) : sc.difficulty === c.is),
});
