// Steel Men – [K1d] registry of named scenario scripts (DESIGN kap. 5). Same pattern as the commands: a script is
//   registerScript(name, def)   def = object { init(sc, params), update?(sc, dt), hash?(mix), dispose?() } or a class of it
// Scenario.startScript (K1a) takes getScript(name), makes the instance (`new def()` / `Object.create(def)`), calls
// init(sc, params); Scenario.update calls update(sc, dt) every tick and hashes the script through hash(mix)
// (mix(int) – only state that influences the simulation). Per-mission state belongs in a class instance, never in an
// object def (it is shared by every instance).
// Scripts of the catalog (K3–K10) live next to this file and are registered in the list at the bottom; a script
// never imports this module (cycle) – it only exports its def.
import { AUTOPILOT_SCRIPTS } from './autopilot.js';

const registry = new Map();

/** Registers a script (call once per name; a second registration is a programming error) */
export function registerScript(name, def) {
  if (registry.has(name)) throw new Error(`script '${name}' registered twice`);
  const hasInit = typeof def === 'function' ? typeof def.prototype?.init === 'function' : typeof def?.init === 'function';
  if (!hasInit) throw new Error(`script '${name}' has no init()`);
  registry.set(name, def);
}

/**
 * The registered def (object or class), or null when unknown; Scenario.startScript makes the instance
 * (`new def()` for a class, `Object.create(def)` for an object). The short name of a test driver also works:
 * getScript('destroyObjectives') → 'autopilot:destroyObjectives' (mission `test.autopilot`).
 */
export function getScript(name) {
  return registry.get(name) ?? registry.get(`autopilot:${name}`) ?? null;
}

/** Names of all registered scripts (validation messages) */
export const scriptNames = () => [...registry.keys()].sort();

// --- catalog ---
for (const name of Object.keys(AUTOPILOT_SCRIPTS)) registerScript(name, AUTOPILOT_SCRIPTS[name]);
import { ArtillerySalvo, ARTY_SCRIPT } from './artillerySalvo.js'; import { FloodBridge, FLOOD_SCRIPT } from './floodBridge.js'; registerScript(ARTY_SCRIPT, ArtillerySalvo); registerScript(FLOOD_SCRIPT, FloodBridge); // [K8-W1] ARTY + FLOOD (docs/notes/k8-arty.md, k8-w1.md)
