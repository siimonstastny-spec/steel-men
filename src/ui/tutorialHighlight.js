// Steel Men – tutorial highlight of menu items (UPR2b). One shared state: the ids (building / vehicle / part ids from
// stats.json) the tutorial wants the player to click now. The option grid (OptionGrid) reads it on every redraw and marks the
// matching cells (class TUTORIAL_FX.pulseClass, the other cells dimmed), so the mark survives any menu rebuild.
//   setUiHighlight('matterConverter')    setUiHighlight(['solarPanel', 'vehicleFactory'])    setUiHighlight(null)  // off
//   getUiHighlight()  → string[] | null  (read-only)      onUiHighlightChange(fn) → unsubscribe     (fn(ids|null))
//   isUiPulsing()     → false when the graphics setting asks for less animation (static frame instead of a pulse)
//   uiId(kind, key)   → 'cmd:guard', 'slot:torso', 'part:torso:Basic', 'research:<id>', 'researchTier:2', 'btn:assemble' (UPR2e; see UI_ID)
//   isUiHighlighted(id) → true when id is in the current highlight (cheap; views use it to compute tab ids only while a highlight is on)
// Plain ids (no prefix) stay the stats.json building / vehicle ids of the build and production menus ('crew' = crew training button).
// UI only: nothing here touches the simulation. Pulsing follows the graphics setting (effect density, src/core/Graphics.js).
import { TUTORIAL_FX as FX } from '../config.js';
import { effectScale, onGraphicsChange } from '../core/Graphics.js';

/** [UPR2e] Prefixes of the highlightable ids outside the build / vehicle menus (cell / tab / button id = prefix + key) */
export const UI_ID = {
  cmd: 'cmd:',                        // command grid cell: key = command name (Hud.js HUD.commandGrid.layouts), e.g. cmd:guard
  slot: 'slot:',                      // robot production slot tab: key = mech slot (torso, legs, leftArm, rightArm) or factory slot (legs, torso, arm)
  part: 'part:',                      // part cell of a robot production page: key = '<slot>:<set>' (slot as in the tab, set = catalog set name)
  btn: 'btn:',                        // single buttons: assemble, noArm, clearDraft, releaseCrew, stock, stance, clearRally
  research: 'research:',              // research cell: key = research id (stats.json research)
  researchTier: 'researchTier:',      // research tier tab: key = tier number, or 'salvage' (RESEARCH.analysisTab) for the salvage analysis tab
};

/** 'cmd' + 'guard' → 'cmd:guard' */
export const uiId = (kind, key) => UI_ID[kind] + key;

let ids = null;                       // current highlight (array of ids) or null
const listeners = new Set();
let offGraphics = null;               // graphics listener, installed while a highlight is active
let cssReady = false;

/** Effect density says "animate": pulse; otherwise a static frame */
export const isUiPulsing = () => effectScale() >= FX.pulseMinEffectScale;

function syncRoot() {
  const root = document.documentElement;
  if (!cssReady) {                    // colours / timings for hud.css come from config (once)
    cssReady = true;
    root.style.setProperty('--tut-color', FX.color);
    root.style.setProperty('--tut-dim', String(FX.dimOpacity));
    root.style.setProperty('--tut-period', `${FX.pulseSeconds}s`);
    root.style.setProperty('--tut-arrow-size', String(FX.arrowSizePx));
    root.style.setProperty('--tut-arrow-z', String(FX.arrowZIndex));
  }
  root.classList.toggle(FX.staticClass, !isUiPulsing());
}

/** Applies the graphics-dependent class and the CSS variables now (TutorialMarkers calls it when it shows something) */
export const syncTutorialFx = syncRoot;

/** Highlight these ids (string or array); null / [] / undefined = off */
export function setUiHighlight(value) {
  const list = value == null ? [] : [].concat(value).filter((id) => typeof id === 'string' && id);
  const next = list.length ? list : null;
  if (next === ids || (next && ids && next.length === ids.length && next.every((id, i) => id === ids[i]))) return;
  ids = next;
  if (ids) {
    syncRoot();
    offGraphics ??= onGraphicsChange(syncRoot);
  } else {
    offGraphics?.();
    offGraphics = null; // the static class stays: it only affects tutorial elements, TutorialMarkers may still use it
  }
  for (const fn of [...listeners]) fn(ids);
}

/** The highlighted ids (array, do not modify) or null */
export const getUiHighlight = () => ids;

/** True when some highlighted id starts with `prefix` (no allocation) */
export function hasUiHighlightPrefix(prefix) {
  if (ids === null) return false;
  for (let i = 0; i < ids.length; i++) if (ids[i].startsWith(prefix)) return true;
  return false;
}

/** True when `id` is currently highlighted */
export const isUiHighlighted = (id) => ids !== null && ids.includes(id);

/** Calls fn(ids|null) on every change; returns unsubscribe */
export function onUiHighlightChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
