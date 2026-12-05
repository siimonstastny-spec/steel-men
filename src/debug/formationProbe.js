// Steel Men – [UPR2] formation probe (docs/notes/upr2-formation-soft.md). Debug code only, browser console:
//   const F = await import('./src/debug/formationProbe.js');
//   F.runFormationProbe({ scenario: 'gap' });          // 'open' | 'gap' | 'rock' | 'building' | 'wall'
//   F.runFormationProbe({ scenario: 'rock', n: 9, mode: 'wedge', ticks: 1800, every: 30 });
// Takes the first `n` own crewed mechs of `team`, adds temporary obstacles (a NavGrid source, removed afterwards) between
// / around the group and a point `distance` units ahead (`dir`), sends setFormation + move through the commandBus and
// steps the simulation by hand (world.paused) like the determinism harness. Prints a table every `every` ticks
// (phase, column, leader, member modes: s slot, r regroup, l loose, h loose holding, L leader, - out) and a summary:
// ticks until every unit stopped, spread around the point, units left without an order far from their spot.
// Changes the match state (debug only): reload the page afterwards.
import { SIM } from '../config.js';

const PHASES = ['gather', 'march', 'combat'];
const FAR_FROM_SPOT = 40; // units – a unit standing farther than this from its end spot counts as left behind
const DEFAULTS = { scenario: 'gap', team: 0, n: 8, mode: 'box', distance: 200, dir: { x: 0, z: -1 }, gap: 30, ticks: 2400, every: 30 };

/**
 * @param {object} [opts]  see DEFAULTS; `units` = explicit eids instead of the first n crewed mechs
 * @returns {{ rows: object[], summary: object }}
 */
export function runFormationProbe(opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const S = window.steelMen;
  const { world, commandBus, game } = S;
  const units = o.units
    ? o.units.map((eid) => world.mechs.find((m) => m.eid === eid)).filter(Boolean)
    : world.mechs.filter((m) => m.team === o.team && m.crew && !m.destroyed).slice(0, o.n);
  if (units.length < 2) { console.warn('formationProbe: need at least 2 crewed mechs of team', o.team); return null; }
  let cx = 0, cz = 0;
  for (const u of units) { cx += u.position.x; cz += u.position.z; }
  cx /= units.length; cz /= units.length;
  const len = Math.hypot(o.dir.x, o.dir.z) || 1;
  const dx = o.dir.x / len, dz = o.dir.z / len;
  const point = { x: cx + dx * o.distance, z: cz + dz * o.distance };
  const shapes = scenarioShapes(o, { x: cx, z: cz }, point, dx, dz);
  const remove = shapes.length ? world.nav.addObstacleSource(() => shapes) : null;
  const wasPaused = world.paused;
  world.paused = true;
  const eids = units.map((u) => u.eid);
  const rows = [];
  let stoppedAt = -1;
  const goals = []; // end spot of each unit (after the move ran: snapped by Formation.snapSlots)
  try {
    commandBus.submit({ type: 'setFormation', team: o.team, units: eids, mode: o.mode });
    commandBus.submit({ type: 'move', team: o.team, units: eids, point });
    for (let t = 0; t < o.ticks; t++) {
      commandBus.executeTick(world, world.tick + 1);
      world.update(1 / SIM.tickRate);
      game?.match?.update?.(1 / SIM.tickRate);
      if (t === 0) for (let i = 0; i < units.length; i++) { const g = units[i].order?.target; goals[i] = g ? { x: g.x, z: g.z } : null; }
      const moving = units.some((u) => u.order || u.speed > 0);
      if (!moving && stoppedAt < 0 && t > SIM.tickRate) stoppedAt = t;
      if (moving) stoppedAt = -1;
      if (t % o.every === 0) rows.push(sample(units, t));
    }
  } finally {
    world.paused = wasPaused;
    remove?.();
  }
  const summary = summarize(units, goals, point, stoppedAt);
  console.table(rows);
  console.log('formationProbe', o.scenario, summary);
  return { rows, summary };
}

// Obstacles of a scenario (raw shapes, inflated by the NavGrid per query)
function scenarioShapes(o, c, p, dx, dz) {
  const mx = (c.x + p.x) / 2, mz = (c.z + p.z) / 2;
  const sx = -dz, sz = dx; // sideways
  const across = Math.abs(sx) > Math.abs(sz); // axis-aligned boxes: wall along x when the path runs along z
  switch (o.scenario) {
    case 'gap': { // a wall across the path with one gap of o.gap in the middle
      const w = 120;
      const off = o.gap / 2 + w / 2;
      return [box(mx + sx * off, mz + sz * off, across, w), box(mx - sx * off, mz - sz * off, across, w)];
    }
    case 'rock': return [{ x: p.x, z: p.z, radius: 25 }]; // the point inside a rock
    case 'building': // a building on the point's left half and one beside the path
      return [{ x: p.x + sx * 15, z: p.z + sz * 15, halfX: 15, halfZ: 15 }, { x: mx - sx * 40, z: mz - sz * 40, halfX: 12, halfZ: 12 }];
    case 'wall': // a thin wall right behind the point: the rear / front ranks would stand across it
      return [box(p.x + dx * 10, p.z + dz * 10, across, 140)];
    default: return [];
  }
}

function box(x, z, alongX, length) {
  return alongX ? { x, z, halfX: length / 2, halfZ: 2 } : { x, z, halfX: 2, halfZ: length / 2 };
}

function sample(units, t) {
  const fm = units.map((u) => u.order?.formation).find(Boolean);
  const g = fm?.group;
  const row = { tick: t, phase: g ? (g.done ? 'done' : PHASES[g.phase]) : '-', column: g?.narrow ? 1 : 0, leader: g?.leader?.eid ?? '-' };
  for (const u of units) {
    const m = u.order?.formation;
    const code = !m || !g || g.done ? (u.order ? 'o' : '-') : m === g.leader ? 'L' : m.loose ? (m.looseHold ? 'h' : 'l') : m.regroup ? 'r' : 's';
    row[u.eid] = `${code} ${Math.round(u.position.x)},${Math.round(u.position.z)}`;
  }
  return row;
}

function summarize(units, goals, point, stoppedAt) {
  let spread = 0, far = 0;
  units.forEach((u, i) => {
    const d = Math.hypot(u.position.x - point.x, u.position.z - point.z);
    if (d > spread) spread = d;
    const g = goals[i];
    if (!u.order && g && Math.hypot(u.position.x - g.x, u.position.z - g.z) > FAR_FROM_SPOT) far++;
  });
  return { stoppedAtTick: stoppedAt, spreadFromPoint: Math.round(spread), stillMoving: units.filter((u) => u.order).length, farWithoutOrder: far };
}
