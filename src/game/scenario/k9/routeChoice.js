// Steel Men – [K9-W4] route choice of an escort (Z8 "Vysílání", docs/notes/k9-w4.md): the K3b convoy takes the route whose
// zone the player has cleared.
//   action    { type: 'routeChoice', tag, routes: [ { id, zones: ['m:…'…], path: [ref…], flag? } …], of?: '@enemies',
//               forcedFlag?, counter?, side?, speed?, stopAt?, spacing?, haltFlag?, doneFlag? }
//   condition { type: 'routeClear', zones: ['m:…'…], of?: '@enemies' } – no live unit of `of` (mobile or structure) in any zone
// Danger of a route = live units of `of` (mechs, vehicles, crews outside, structures) in its zones – the Zones counts of the
// last evaluation (no recount here: zoneHeld timing stays on the evaluation ticks) – exact from a trigger action, up to
// SCENARIO.evalEveryTicks old from an `after` queue / dialog (runs before the recount): do not run it right after a fight.
// A route with a zone missing on the map counts as the worst one (warned). The route with the least danger wins,
// ties → the earlier one in the list (data order = designer's preference). The chosen route's `flag` is set and the other
// routes' flags cleared, `counter` = 1-based index of the chosen route, `forcedFlag` = true when even the chosen route was
// not clear (departure by deadline). Then the K3b `convoy` action runs with the route's path and the shared convoy keys.
// Run it once at departure: a second run replaces the convoy (same tag) and the column starts again at the path's first point.
// Deterministic: counts from Zones (one pass over the world lists), routes in data order; no state of its own (flags /
// counters are hashed by the scenario, the convoy by its K3b controller).
import { registerAction, registerCondition, getAction } from '../registry.js';
import './autopilotPhases.js'; // [W4] test driver 'autopilot:phases' of Z8 / Z11 – registered with this module (one import line in index.js)

const CONVOY_KEYS = ['side', 'speed', 'stopAt', 'spacing', 'haltFlag', 'doneFlag'];
const isZoneRef = (z) => typeof z === 'string' && z.startsWith('m:') && z.length > 2;

function checkZones(zones, ctx, path) {
  if (!Array.isArray(zones) || !zones.length) { ctx.error(`${path}: non-empty array of marker references 'm:…' expected`); return; }
  zones.forEach((z, i) => { if (!isZoneRef(z)) ctx.error(`${path}[${i}]: marker reference 'm:…' expected`); });
}

/** Zone indices of a zone list; null when any zone is missing on the map (warned) – a broken route is never "clear" */
function zoneIndices(sc, zones, what) {
  const out = [];
  let missing = false;
  for (const z of zones ?? []) {
    const i = sc.zones.zoneOf(z);
    if (i < 0) { sc.warn(`${what}: map has no zone ${z}`); missing = true; }
    else out.push(i);
  }
  return missing ? null : out;
}

/** Live units of `teams` in the zones (mobile + structures) */
function danger(sc, zoneIdx, teams) {
  let n = 0;
  for (let i = 0; i < zoneIdx.length; i++) n += sc.zones.count(zoneIdx[i], teams, 'any') + sc.zones.count(zoneIdx[i], teams, 'structure');
  return n;
}

registerAction('routeChoice', {
  compile(a, ctx, path) {
    if (typeof a.tag !== 'string' || !a.tag) ctx.error(`${path}.tag: missing`);
    ctx.checkSide(a.of ?? '@enemies', `${path}.of`);
    for (const k of ['forcedFlag', 'counter']) {
      if (a[k] != null && (typeof a[k] !== 'string' || !a[k])) ctx.error(`${path}.${k}: id expected`);
    }
    if (!Array.isArray(a.routes) || !a.routes.length) { ctx.error(`${path}.routes: non-empty array expected`); return; }
    const convoy = getAction('convoy');
    if (!convoy) ctx.error(`${path}: action 'convoy' not registered (import src/game/scenario/k3b/index.js)`);
    const ids = new Set();
    a.routes.forEach((r, i) => {
      const p = `${path}.routes[${i}]`;
      if (!r || typeof r !== 'object') { ctx.error(`${p}: route object expected`); return; }
      if (typeof r.id !== 'string' || !r.id) ctx.error(`${p}.id: missing`);
      else if (ids.has(r.id)) ctx.error(`${p}.id: duplicate "${r.id}"`);
      else ids.add(r.id);
      if (r.flag != null && (typeof r.flag !== 'string' || !r.flag)) ctx.error(`${p}.flag: flag id expected`);
      checkZones(r.zones, ctx, `${p}.zones`);
      // the convoy action of this route, compiled (validated) once like any other action
      const c = { type: 'convoy', tag: a.tag, path: r.path };
      for (const k of CONVOY_KEYS) if (a[k] != null) c[k] = a[k];
      if (convoy) {
        Object.defineProperty(c, '_h', { value: convoy, enumerable: false, configurable: true });
        convoy.compile?.(c, ctx, p);
      }
      Object.defineProperty(r, '_convoy', { value: c, enumerable: false, configurable: true });
    });
  },
  run(sc, a) {
    const teams = sc.teams(a.of ?? '@enemies');
    let best = -1;
    let bestDanger = Infinity;
    for (let i = 0; i < a.routes.length; i++) {
      const r = a.routes[i];
      const idx = zoneIndices(sc, r.zones, `routeChoice ${r.id}`);
      const d = idx ? danger(sc, idx, teams) : Infinity; // missing zone: worst route
      if (d < bestDanger || best < 0) { best = i; bestDanger = d; } // all broken: the first route, forced
    }
    if (best < 0) return;
    for (let i = 0; i < a.routes.length; i++) if (a.routes[i].flag) sc.setFlag(a.routes[i].flag, i === best);
    if (a.counter) sc.setCounter(a.counter, best + 1);
    if (a.forcedFlag) sc.setFlag(a.forcedFlag, bestDanger > 0);
    const c = a.routes[best]._convoy;
    if (c?._h) c._h.run(sc, c);
    else sc.warn('routeChoice: convoy action missing');
  },
});

registerCondition('routeClear', {
  compile(c, ctx, path) {
    checkZones(c.zones, ctx, `${path}.zones`);
    ctx.checkSide(c.of ?? '@enemies', `${path}.of`);
  },
  prepare(sc, c) { c._zones = zoneIndices(sc, c.zones, 'condition routeClear'); },
  evaluate(sc, c) {
    if (c._zones === undefined) c._zones = zoneIndices(sc, c.zones, 'condition routeClear'); // not prepared (nested list): once
    if (!c._zones?.length) return false; // missing zone (null): never clear
    return danger(sc, c._zones, sc.teams(c.of ?? '@enemies')) === 0;
  },
});
