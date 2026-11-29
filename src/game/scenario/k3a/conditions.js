// Steel Men – [K3a] scenario conditions (DESIGN 3.1, rows K3a). Registered on import (k3a/index.js).
//   losses { target, by?, since?, atLeast? / atMost? / eq? }
//     kills of `target` (tag:x, side reference / group, wave:label, entity:id, m:zone – victim position at death) made
//     by teams of `by` (side reference / group, default '*' = any known attacker); only kills while flag `since` is set
//     (optional). A kill = the hit that destroyed the unit (Combat hook → K3aState). Default: atLeast 1. O(1).
import { registerCondition } from '../registry.js';

function compare(value, c, def = 1) {
  const has = c.atLeast != null || c.atMost != null || c.eq != null;
  if (!has) return value >= def;
  if (c.atLeast != null && value < c.atLeast) return false;
  if (c.atMost != null && value > c.atMost) return false;
  if (c.eq != null && value !== c.eq) return false;
  return true;
}

registerCondition('losses', {
  compile(c, ctx, path) {
    ctx.checkTarget(c.target, `${path}.target`);
    if (typeof c.target === 'string' && c.target.startsWith('@hero')) ctx.error(`${path}.target: @hero not supported (use condition hero)`);
    ctx.checkSide(c.by ?? '*', `${path}.by`);
    if (c.since != null && typeof c.since !== 'string') ctx.error(`${path}.since: flag id expected`);
  },
  prepare(sc, c) {
    c._lt = sc.k3a ? sc.k3a.track(c.target, c.by ?? '*', c.since ?? null) : -1;
    if (c._lt < 0) sc.warn('losses: K3a extension not registered (import src/game/scenario/k3a/index.js)');
  },
  evaluate(sc, c) { return compare(c._lt >= 0 ? sc.k3a.lossCount(c._lt) : 0, c); },
});
