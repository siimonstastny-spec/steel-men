// Steel Men – [K3b] GATE: action `gate` and condition `gateOpen` (DESIGN 3.1 / 3.2, docs/notes/k3b-w1.md).
//   { "type": "gate", "gate": "m:g1", "op": "open" | "close" }   wall cells of the marker ↔ passable (nav, LOS, look)
//   { "type": "gateOpen", "gate": "m:g1", "any"?: true }        all (any) gates of the reference open – O(gates)
// `gate` = marker instance (`m:g1` or `g1`) or a marker letter (`m:g` = every instance). State = flag `gate:<markerId>`.
// A gate marker may carry an entity `gate` (destroyed → open, see nav.js); a terminal = data pattern: trigger
// `zoneHeld` on a zone at the terminal → action `gate` open (test_k3b_gate.json).
// Registered on import (k3b/index.js imports this file before validateMission).
import { registerAction, registerCondition } from '../registry.js';
import { gateFlag, setGate } from './nav.js';

const OPS = ['open', 'close'];
const NO_IDS = Object.freeze([]);

const hide = (obj, key, value) => Object.defineProperty(obj, key, { value, writable: true, configurable: true, enumerable: false });

function compileRef(node, ctx, path) {
  const ref = node.gate;
  if (typeof ref !== 'string' || !ref || ref === 'm:') { ctx.error(`${path}.gate: missing marker (m:g1, g1, m:g)`); return; }
  if (ref.includes(':') && !ref.startsWith('m:')) ctx.error(`${path}.gate: "${ref}" is not a marker reference (m:g1, g1, m:g)`);
}

/** Marker ids of the node's reference on the current map (resolved once per map, kept on the node, not enumerable) */
function gateIds(sc, node) {
  const map = sc.world.map;
  const mapId = map?.id ?? null; // only the id is kept on the mission def (never the GameMap itself)
  if (node._gateIds && node._gateMapId === mapId) return node._gateIds;
  const ref = typeof node.gate === 'string' ? node.gate : '';
  const id = ref.startsWith('m:') ? ref.slice(2) : ref;
  const one = id ? map?.marker?.(id) : null;
  const list = one ? [one] : (id ? map?.markersOfKey?.(id) ?? [] : []);
  const ids = list.length ? list.map((m) => m.id) : NO_IDS;
  hide(node, '_gateIds', ids);
  hide(node, '_gateKeys', ids.map(gateFlag));
  hide(node, '_gateMapId', mapId);
  if (!ids.length) sc.warn(`gate "${ref}": no such marker on the map`);
  return ids;
}

registerAction('gate', {
  compile(a, ctx, path) {
    compileRef(a, ctx, path);
    if (a.op === undefined) a.op = 'open';
    if (!OPS.includes(a.op)) ctx.error(`${path}.op: "${a.op}" (open | close)`);
  },
  run(sc, a) {
    const ids = gateIds(sc, a);
    const open = a.op !== 'close';
    for (let i = 0; i < ids.length; i++) setGate(sc, ids[i], open);
  },
});

registerCondition('gateOpen', {
  compile(c, ctx, path) { compileRef(c, ctx, path); },
  evaluate(sc, c) {
    if (!gateIds(sc, c).length) return false;
    const keys = c._gateKeys;
    const flags = sc.flags;
    if (c.any) {
      for (let i = 0; i < keys.length; i++) if (flags[keys[i]] === true) return true;
      return false;
    }
    for (let i = 0; i < keys.length; i++) if (flags[keys[i]] !== true) return false;
    return true;
  },
});
