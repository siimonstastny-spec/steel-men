// Steel Men – [K6-W2] condition `k6w2HeroInZone` (M07 escape to the lift, M12 back to the shaft):
//   { "type": "k6w2HeroInZone", "zone": "m:v1", "slot"?: "A" | "B", "atLeast"?: n }
// Live heroes (of the slot, else all) standing in the marker zone. Without atLeast: every live hero is in the zone (and at
// least one lives) – in co-op a wounded (evacuated) hero no longer counts. A hero driving a mech counts by the mech.
// Simulation code: reads only world state, no allocation per evaluation (module scratch list).
import { registerCondition } from '../../registry.js';

const NAME = 'k6w2HeroInZone';
const SCRATCH = []; // evaluation is single-threaded and not re-entrant

const heroRef = (c) => (c.slot ? `@hero:${c.slot}` : '@hero');

registerCondition(NAME, {
  compile(c, ctx, path) {
    if (typeof c.zone !== 'string' || !c.zone.startsWith('m:')) ctx.error(`${path}.zone: marker reference 'm:…' expected`);
    if (c.slot != null && (typeof c.slot !== 'string' || !c.slot)) ctx.error(`${path}.slot: hero slot ('A' / 'B') expected`);
    if (c.atLeast != null && !(Number.isInteger(c.atLeast) && c.atLeast >= 1)) ctx.error(`${path}.atLeast: integer ≥ 1 expected`);
    c._heroRef = heroRef(c);
  },
  prepare(sc, c) {
    c._zone = sc.zones.zoneOf(c.zone);
    if (c._zone < 0) sc.warn(`condition ${NAME}: map has no zone ${c.zone}`);
  },
  evaluate(sc, c) {
    const zone = c._zone ?? -1;
    if (zone < 0) return false;
    SCRATCH.length = 0;
    sc.collectUnits(c._heroRef ?? heroRef(c), SCRATCH);
    const alive = SCRATCH.length;
    let n = 0;
    for (let i = 0; i < alive; i++) {
      const u = SCRATCH[i];
      const host = u.inside && typeof u.inside === 'object' && u.inside.position ? u.inside : u;
      if (sc.zones.contains(zone, host.position.x, host.position.z)) n++;
    }
    SCRATCH.length = 0;
    if (c.atLeast != null) return n >= c.atLeast;
    return alive > 0 && n === alive;
  },
});
