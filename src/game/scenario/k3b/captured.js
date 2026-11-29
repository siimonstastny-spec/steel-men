// Steel Men – [K3b-W3] condition `captured` (DESIGN 3.1): the owner of the target changed to `by` (a captured building / mech).
//   { "type": "captured", "target": "tag:post", "by": "@players", "from"?: "<side>", "atLeast"?: n }
//   target   unit reference (tag:, entity:, m:, wave:, side …); a tagged building keeps its tag after the change
//   by       side / group that must own the unit now (default '@players')
//   from     optional: side / group that owned the unit at the start (default: anybody not in `by`)
//   atLeast  number of captured units (default: ALL live units of the target, at least one)
// The game has no building capture of its own (crews only capture crewless enemy mechs, ModularMech.#capture); the owner
// changes through the action `setOwner` / scripts (`defectHalf`), through a crew boarding an enemy mech – `captured` sees
// every owner change the same way: unit.team differs from the team recorded the first time the scenario saw the unit
// (`unit.scnOrigTeam`: set in prepare for the placed units, lazily for later spawns).
// Level condition (no latch): a captured unit that is destroyed afterwards leaves the target (like `alive`); use `once`
// triggers (default) to act on the moment. No extra scenario state: the owner is part of the world hash.
import { registerCondition } from '../registry.js';

const SCRATCH = []; // recycled list (evaluation is single-threaded)

/** The team the unit belonged to when the scenario first saw it */
const originOf = (u) => (u.scnOrigTeam ??= u.team);

registerCondition('captured', {
  compile(c, ctx, path) {
    ctx.checkTarget(c.target, `${path}.target`);
    ctx.checkSide(c.by ?? '@players', `${path}.by`);
    if (c.from !== undefined) ctx.checkSide(c.from, `${path}.from`);
    if (c.atLeast != null && !(Number.isInteger(c.atLeast) && c.atLeast >= 1)) ctx.error(`${path}.atLeast: integer ≥ 1 expected`);
  },
  prepare(sc, c) { // record the starting owners (the tag index of the placed units already exists)
    sc.collectUnits(c.target, SCRATCH);
    for (let i = 0; i < SCRATCH.length; i++) originOf(SCRATCH[i]);
    SCRATCH.length = 0;
  },
  evaluate(sc, c) {
    const by = sc.teams(c.by ?? '@players');
    const from = c.from !== undefined ? sc.teams(c.from) : null;
    sc.collectUnits(c.target, SCRATCH);
    const total = SCRATCH.length;
    let n = 0;
    for (let i = 0; i < total; i++) {
      const u = SCRATCH[i];
      const orig = originOf(u);
      if (u.team !== orig && by.includes(u.team) && !by.includes(orig) && (!from || from.includes(orig))) n++;
    }
    SCRATCH.length = 0;
    if (c.atLeast != null) return n >= c.atLeast;
    return total > 0 && n === total;
  },
});
