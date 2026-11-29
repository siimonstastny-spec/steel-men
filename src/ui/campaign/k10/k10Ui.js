// Steel Men – [K10] UI of VORTEX / COUNT (docs/notes/k10-w2.md). View only (no commands).
//   const k10 = attachK10Ui({ world, scene, camera, hudRoot: document.body, canvas: renderer.domElement, localTeam });
//   k10.update(dt);   // every frame
//   k10.refresh();    // after a save restore (state from sc.k10count.snapshot() / sc.k5.get('vortex').snapshot())
//   k10.dispose();
// No-op handle unless the mission uses K10 mechanics: sc.k10count, sc.k10grow, def.mechanics.vortex (sc.k10vortex may be
// created later by an action) or the script clanJoins in its triggers.
// Listens to `charge` (COUNT), `mechanic` (id 'vortex'), `camp` (GROW) and `clanJoined` events of world.scenario.
import { onLanguageChange } from '../../../i18n/i18n.js';
import { ChargeStore, simSeconds, useK10Style } from './shared.js';
import { VortexFx } from './VortexFx.js';
import { ChargeFx } from './ChargeFx.js';
import { K10Hud } from './K10Hud.js';

const NOOP = Object.freeze({ update() {}, refresh() {}, dispose() {}, active: false });
const MAX_DEPTH = 32; // usesScript: nesting limit of the mission tree walk

/** Does the mission start the named script anywhere in its triggers / co-op patch? (once per attach) */
function usesScript(def, name) {
  const walk = (v, depth) => {
    if (!v || typeof v !== 'object' || depth > MAX_DEPTH) return false;
    if (Array.isArray(v)) { for (const x of v) if (walk(x, depth + 1)) return true; return false; }
    if (v.type === 'script' && v.name === name) return true;
    for (const k of Object.keys(v)) if (walk(v[k], depth + 1)) return true;
    return false;
  };
  return walk(def?.triggers, 0) || walk(def?.coop, 0);
}

export function attachK10Ui({ world, scene, camera, hudRoot = document.body, canvas = null, localTeam = 0 } = {}) {
  const sc0 = world?.scenario;
  const uses = sc0 && (sc0.k10count || sc0.k10grow || sc0.def?.mechanics?.vortex || usesScript(sc0.def, 'clanJoins'));
  if (!uses) return NOOP;
  const releaseStyle = useK10Style();
  const store = new ChargeStore();
  const vortexFx = new VortexFx({ world, scene });
  const chargeFx = sc0.k10count ? new ChargeFx({ world, scene, camera, store, parent: hudRoot, canvas, localTeam }) : null; // COUNT only
  const hud = new K10Hud({ store, parent: hudRoot });
  let sc = null;
  let disposed = false;

  const onCharge = (p) => {
    if (!p) return;
    const { rec, prev } = store.set(p, simSeconds(sc));
    hud.chargeChanged(rec, prev);
  };
  const onMechanic = (p) => { if (p?.id === 'vortex') hud.setVortex(p, true); };
  const onCamp = (p) => hud.setCamp(p, true);
  const onClan = () => hud.clanJoined();

  function detach() {
    if (!sc) return;
    sc.off('charge', onCharge); sc.off('mechanic', onMechanic); sc.off('camp', onCamp); sc.off('clanJoined', onClan);
  }

  function attach(cur) {
    detach();
    sc = cur ?? null;
    store.clear();
    vortexFx.attach(sc);
    chargeFx?.attach(sc);
    hud.attach(sc);
    if (!sc) return;
    sc.on('charge', onCharge);
    sc.on('mechanic', onMechanic);
    sc.on('camp', onCamp);
    sc.on('clanJoined', onClan);
    const now = simSeconds(sc);
    try {
      const list = sc.k10count?.snapshot?.() ?? [];
      for (const p of list) store.set(p, now);
      const v = sc.k5?.get?.('vortex');
      if (v) hud.setVortex(v.snapshot(), false);
      const camps = sc.k10grow?.snapshot?.() ?? [];
      for (const p of camps) hud.setCamp(p, false);
    } catch (err) { console.error('[k10Ui] snapshot failed', err); }
  }

  attach(sc0);
  const unsubLang = onLanguageChange(() => { hud.retranslate(); chargeFx?.retranslate(); });

  return {
    active: true,
    update(dt) {
      if (disposed) return;
      vortexFx.update(dt);
      chargeFx?.update(dt);
      hud.update(dt);
    },
    refresh() { if (!disposed) attach(world.scenario); },
    dispose() {
      if (disposed) return;
      disposed = true;
      detach();
      sc = null;
      unsubLang?.();
      vortexFx.dispose();
      chargeFx?.dispose();
      hud.dispose();
      store.clear();
      releaseStyle();
    },
  };
}
