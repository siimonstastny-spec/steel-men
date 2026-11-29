// Steel Men – [K3b] CHAIN: explosive scenario entities set each other off (MECHANICS-MATRIX CHAIN, docs/notes/k3b-w1.md).
// An entity with `explosion` (entities.json) damages everything in its radius when destroyed (Entities.js #blast). Another
// explosive entity in that radius is not damaged but PRIMED: it goes off after its own `chainDelay` seconds (data, default
// SCENARIO.chainDelay) – a scheduled entry of the scenario's `after` queue (Scenario.schedule), so the delay is in ticks,
// hashed (due, seq, _aid = CHAIN_AID_BASE − eid) and replayed exactly. Primed in eid order; no randomness, no real time.
// `chain: false` in the data = takes blast damage like any other unit instead.
import { SIM, SCENARIO } from '../../../config.js';

const DEFAULT_DELAY = SCENARIO.chainDelay ?? 0.5; // SCENARIO.chainDelay (s) – delay without data
const CHAIN_AID_BASE = -2; // _aid of a scheduled detonation = CHAIN_AID_BASE − eid (compiled actions ≥ 0, none = −1)
const byEid = (a, b) => a.eid - b.eid;

/** Does this unit take part in chains (live explosive entity without `chain: false`)? */
export const isChainable = (u) => Boolean(u?.isEntity && !u.dead && u.def?.explosion?.radius > 0 && u.def.chain !== false);

/** Delay of an entity def in ticks (≥ 1) */
export function chainTicks(def) {
  const s = Number(def?.chainDelay ?? DEFAULT_DELAY);
  return Math.max(1, Math.round((Number.isFinite(s) ? s : DEFAULT_DELAY) * SIM.tickRate));
}

/** Action handler of a scheduled detonation (runs inside Scenario.update) */
const DETONATE = {
  run(sc, a) {
    const e = sc.world.entities.get(a.eid);
    if (e?.isEntity && !e.dead) e.destroy();
  },
};

/**
 * Primes explosive entities hit by a blast (Entities.js). `list` is sorted by eid in place; each entity is scheduled
 * once. Without a running scenario (tools / tests) they go off at once.
 * @param {import('../../World.js').World} world
 * @param {object[]} list
 */
export function primeChain(world, list) {
  list.sort(byEid);
  const sc = world.scenario;
  for (const e of list) {
    if (e.dead || e.chainPrimed) continue;
    e.chainPrimed = true;
    if (!sc?.schedule || sc.disposed) { e.destroy(); continue; }
    const action = { type: 'after', ticks: chainTicks(e.def), do: [{ type: 'k3bChain', eid: e.eid, _h: DETONATE }] };
    Object.defineProperty(action, '_aid', { value: CHAIN_AID_BASE - e.eid, enumerable: false });
    sc.schedule(action);
  }
}
