// Steel Men – registry of scenario conditions and actions (DESIGN 3.1 / 3.2). conditions.js / actions.js register the K1
// catalog; later blocks (K3a, K3b, K5) add their own files that call registerCondition / registerAction – no edit here.
//   registerCondition(type, { evaluate(sc, cond) → boolean, compile?(cond, ctx) })
//   registerAction(type, { run(sc, action), compile?(action, ctx) })
// compile (optional) runs once at load (MissionLoader): converts seconds to ticks, resolves references, reports errors
// via ctx.error(msg). evaluate / run are simulation code: deterministic, no allocation where avoidable.

const conditions = new Map();
const actions = new Map();

export function registerCondition(type, def) {
  if (!def || typeof def.evaluate !== 'function') throw new Error(`[scenario] condition ${type}: evaluate missing`);
  conditions.set(type, def);
}

export function registerAction(type, def) {
  if (!def || typeof def.run !== 'function') throw new Error(`[scenario] action ${type}: run missing`);
  actions.set(type, def);
}

export const getCondition = (type) => conditions.get(type) ?? null;
export const getAction = (type) => actions.get(type) ?? null;

/** Registered types (validation messages, tools) */
export const conditionTypes = () => [...conditions.keys()].sort();
export const actionTypes = () => [...actions.keys()].sort();
