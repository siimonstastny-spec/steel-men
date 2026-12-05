// Steel Men – K1 action catalog (DESIGN 3.2, rows K1 only; K3 / K5 register gate / convoy / mechanic / cinematic in their
// own files). compile(a, ctx, path) at load (seconds → ticks, nested lists, reference checks), run(sc, a) inside the
// simulation tick (deterministic; units always in eid order). Nested lists (after / if / switch) run through
// sc.runActions, so registered K3 / K5 actions work inside them too.
import { registerAction } from './registry.js';
import { SCENARIO } from '../../config.js';

const OBJECTIVE_OPS = ['active', 'done', 'failed', 'hidden', 'doneIfActive'];
const TIMER_OPS = ['start', 'stop', 'restart', 'set'];
const ORDER_TYPES = ['attackMove', 'move', 'patrol', 'guard', 'hold', 'attackTarget'];
const RELATIONS = ['hostile', 'allied', 'neutral'];

registerAction('dialog', {
  compile(a, ctx, path) {
    if (!Array.isArray(a.lines) || !a.lines.length) { ctx.error(`${path}.lines: missing`); a.lines = []; return; }
    a.lines.forEach((l, i) => {
      if (!l?.id) ctx.error(`${path}.lines[${i}]: id missing`);
      l.ticks = Math.max(1, ctx.ticks(l.seconds ?? SCENARIO.dialogDefaultSeconds));
    });
  },
  run(sc, a) { sc.queueDialog(a.lines); },
});

registerAction('objective', {
  compile(a, ctx, path) {
    ctx.checkObjective(a.id, path);
    if (a.state != null && !OBJECTIVE_OPS.includes(a.state)) ctx.error(`${path}: unknown state "${a.state}"`);
    if (a.state == null && a.progress == null) ctx.error(`${path}: state or progress expected`);
  },
  run(sc, a) {
    if (a.progress != null) sc.objectives.progress(a.id, a.progress);
    if (a.state != null) sc.objectives.set(a.id, a.state);
  },
});

registerAction('flag', {
  compile(a, ctx, path) { if (!a.id) ctx.error(`${path}: id missing`); },
  run(sc, a) { sc.setFlag(a.id, a.set ?? true); },
});

registerAction('counter', {
  compile(a, ctx, path) {
    if (!a.id) ctx.error(`${path}: id missing`);
    if (a.set == null && a.add == null) ctx.error(`${path}: set or add expected`);
  },
  run(sc, a) {
    if (a.set != null) sc.setCounter(a.id, a.set);
    if (a.add != null) sc.setCounter(a.id, (sc.counters[a.id] ?? 0) + a.add);
  },
});

registerAction('timer', {
  compile(a, ctx, path) {
    ctx.checkTimer(a.id, path);
    if (!TIMER_OPS.includes(a.op)) ctx.error(`${path}: unknown op "${a.op}"`);
    if (a.op === 'set') a.ticks = ctx.ticks(a.seconds);
  },
  run(sc, a) { sc.timerOp(a.id, a.op, a.ticks); },
});

registerAction('spawnWave', {
  compile(a, ctx, path) { ctx.checkWave(a.wave, `${path}.wave`); },
  run(sc, a) {
    if (!sc.forces) { sc.warn('spawnWave: no Forces'); return; }
    sc.forces.spawnWave(a.wave, { label: a.label ?? null, scale: a.scale ?? 1 });
  },
});

/** Splits unit specs for two coop players: A gets ceil(n / 2), B floor(n / 2) (alternating A, B by eid order) */
function splitSpecs(units, part) {
  const out = [];
  for (const spec of units) {
    const n = Math.max(1, Math.round(spec.n ?? 1));
    const k = part === 0 ? Math.ceil(n / 2) : Math.floor(n / 2);
    if (k > 0) out.push({ ...spec, n: k });
  }
  return out;
}

registerAction('spawn', {
  compile(a, ctx, path) {
    ctx.checkSide(a.side, `${path}.side`);
    if (!Array.isArray(a.units) || !a.units.length) ctx.error(`${path}.units: missing`);
  },
  run(sc, a) {
    if (!sc.forces) { sc.warn('spawn: no Forces'); return; }
    const teams = sc.teams(a.side);
    if (!teams.length) return;
    const opts = { tag: a.tag ?? null, order: a.order ?? null, label: a.label ?? null };
    if (a.side === '@players' && teams.length > 1) { // DESIGN 8: alternate players
      teams.forEach((team, i) => {
        const specs = i < 2 ? splitSpecs(a.units, i) : [];
        if (specs.length) sc.forces.spawnUnits(team, specs, a.at ?? 'start', opts);
      });
      return;
    }
    sc.forces.spawnUnits(teams[0], a.units, a.at ?? 'start', opts);
  },
});

registerAction('give', {
  compile(a, ctx, path) { ctx.checkSide(a.side ?? '@players', `${path}.side`); },
  run(sc, a) {
    const teams = sc.teams(a.side ?? '@players');
    const split = (a.side ?? '@players') === '@players' && teams.length > 1;
    for (const r of ['ore', 'energy']) {
      const total = Math.round(a[r] ?? 0);
      if (!total) continue;
      if (split) { // halves, odd remainder to A
        const half = Math.floor(total / teams.length);
        teams.forEach((team, i) => sc.giveResource(team, r, half + (i === 0 ? total - half * teams.length : 0)));
      } else for (const team of teams) sc.giveResource(team, r, total);
    }
  },
});

// The action's own "type" is 'order', so the order itself is either nested like in waves
// ({ "type": "order", "target": "tag:g", "order": { "type": "patrol", "path": [...] } }) or flat with `orderType`
// ({ "type": "order", "target": "tag:g", "orderType": "attackMove", "to": "start:1" }).
const orderOf = (a) => (a.order && typeof a.order === 'object' ? a.order : { ...a, type: a.orderType ?? 'attackMove' });

registerAction('order', {
  compile(a, ctx, path) {
    ctx.checkTarget(a.target, `${path}.target`);
    a._order = orderOf(a);
    if (!ORDER_TYPES.includes(a._order.type)) ctx.error(`${path}: unknown order type "${a._order.type}"`);
  },
  run(sc, a) {
    if (!sc.forces) { sc.warn('order: no Forces'); return; }
    const units = sc.units(a.target);
    if (units.length) sc.forces.order(units, a._order ?? orderOf(a));
  },
});

registerAction('setOwner', {
  compile(a, ctx, path) {
    ctx.checkTarget(a.target, `${path}.target`);
    ctx.checkSide(a.side, `${path}.side`);
    if (a.share != null && !(a.share > 0 && a.share <= 1)) ctx.error(`${path}.share: 0 < share ≤ 1 expected`);
  },
  run(sc, a) {
    const teams = sc.teams(a.side);
    if (!teams.length) return;
    const units = sc.units(a.target); // ascending eid
    const share = a.share ?? 1;
    let k = 0;
    for (let i = 0; i < units.length; i++) {
      if (Math.floor((i + 1) * share) <= Math.floor(i * share)) continue; // share 0.5 = every second unit
      const team = a.side === '@players' ? teams[k % teams.length] : teams[0]; // coop: alternate A, B
      k++;
      sc.setOwner(units[i], team);
    }
  },
});

registerAction('relation', {
  compile(a, ctx, path) {
    ctx.checkSide(a.a, `${path}.a`);
    ctx.checkSide(a.b, `${path}.b`);
    if (!RELATIONS.includes(a.to)) ctx.error(`${path}.to: unknown relation "${a.to}"`);
  },
  run(sc, a) { sc.setRelation(a.a, a.b, a.to); },
});

registerAction('aiMode', {
  compile(a, ctx, path) {
    ctx.checkSide(a.side, `${path}.side`);
    if (!a.mode) ctx.error(`${path}: mode missing`);
  },
  run(sc, a) { for (const team of sc.teams(a.side)) sc.setAiMode(team, a); },
});

registerAction('reveal', {
  compile(a, ctx, path) {
    if (typeof a.at !== 'string') ctx.error(`${path}.at: marker reference expected`);
    ctx.checkSide(a.side ?? '@players', `${path}.side`);
    a.ticks = ctx.ticks(a.seconds ?? 0); // 0 = for the rest of the mission
  },
  run(sc, a) { sc.reveal(a.at, a.side ?? '@players', a.ticks); },
});

registerAction('cameraLook', {
  compile(a, ctx, path) { if (typeof a.at !== 'string') ctx.error(`${path}.at: point reference expected`); },
  run(sc, a) {
    if (!sc.events.wants('cameraLook')) return;
    const p = sc.points(a.at)[0];
    if (p) sc.emit('cameraLook', { x: p.x, z: p.z, teams: a.side ? sc.teams(a.side) : null });
  },
});

registerAction('hint', {
  compile(a, ctx, path) { if (!a.textKey) ctx.error(`${path}: textKey missing`); },
  run(sc, a) { sc.emit('hint', { textKey: a.textKey, seconds: a.seconds ?? SCENARIO.hintDefaultSeconds }); },
});

registerAction('enable', {
  compile(a, ctx, path) { ctx.checkTrigger(a.trigger, path); },
  run(sc, a) { sc.triggers.setEnabled(a.trigger, true); },
});

registerAction('disable', {
  compile(a, ctx, path) { ctx.checkTrigger(a.trigger, path); },
  run(sc, a) { sc.triggers.setEnabled(a.trigger, false); },
});

registerAction('after', {
  compile(a, ctx, path) {
    a.ticks = ctx.ticks(a.seconds ?? 0);
    ctx.compileList(a.do ?? [], `${path}.do`);
  },
  run(sc, a) { sc.schedule(a); },
});

registerAction('if', {
  compile(a, ctx, path) {
    ctx.compileCond(a.cond, `${path}.cond`);
    ctx.compileList(a.do ?? [], `${path}.do`);
    ctx.compileList(a.else ?? [], `${path}.else`);
  },
  run(sc, a) {
    const list = sc.evalCondition(a.cond) ? a.do : a.else;
    if (list?.length) sc.runActions(list);
  },
});

registerAction('switch', {
  compile(a, ctx, path) {
    if (!a.counter) ctx.error(`${path}: counter missing`);
    for (const [k, list] of Object.entries(a.cases ?? {})) ctx.compileList(list, `${path}.cases.${k}`);
    ctx.compileList(a.default ?? [], `${path}.default`);
  },
  run(sc, a) {
    const list = a.cases?.[String(sc.counters[a.counter] ?? 0)] ?? a.default;
    if (list?.length) sc.runActions(list);
  },
});

// [UPR1] both wait for the queued dialog lines (closing speech) before the end screen – Scenario.#closing
registerAction('victory', { run(sc, a) { sc.victory(a.reason ?? 'victory', true); } });
registerAction('defeat', { run(sc, a) { sc.defeat(a.reason ?? 'defeat', true); } });

const checkTargetOrArea = (a, ctx, path) => {
  if (a.target != null) ctx.checkTarget(a.target, `${path}.target`);
  else if (typeof a.area !== 'string' || !a.area.startsWith('m:')) ctx.error(`${path}: target or area 'm:…' expected`);
};

registerAction('destroy', {
  compile: checkTargetOrArea,
  run(sc, a) {
    const units = a.target != null ? sc.units(a.target) : sc.unitsInArea(a.area, a.side ?? '*');
    for (const u of units) sc.destroyUnit(u);
  },
});

registerAction('damage', {
  compile(a, ctx, path) {
    checkTargetOrArea(a, ctx, path);
    if (!(a.amount > 0)) ctx.error(`${path}.amount: > 0 expected`);
  },
  run(sc, a) {
    const units = a.target != null ? sc.units(a.target) : sc.unitsInArea(a.area, a.side ?? '*');
    for (const u of units) sc.damageUnit(u, a.amount, a.damageType);
  },
});

registerAction('tech', {
  compile(a, ctx, path) {
    ctx.checkSide(a.side ?? '@players', `${path}.side`);
    if (!a.allow || typeof a.allow !== 'object') ctx.error(`${path}.allow: object expected`);
  },
  run(sc, a) { for (const team of sc.teams(a.side ?? '@players')) sc.allowTech(team, a.allow); },
});

registerAction('script', {
  compile(a, ctx, path) { if (!a.name) ctx.error(`${path}: name missing`); },
  run(sc, a) { sc.startScript(a.name, a.params ?? {}); },
});
