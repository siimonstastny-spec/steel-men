// Steel Men – shared helpers of the K5 UI layer (mechanics HUD / effects / cinematic): config lookup, simulation clock, phase levels.
// Constants: `MECHANICS.ui.<key> ?? DEFAULT` (config.js is owned by K7 – until the section exists the defaults below apply).
import * as cfg from '../../../config.js';

const UI_CFG = cfg.MECHANICS?.ui ?? {}; // optional overrides MECHANICS.ui.<key> (keys: docs/notes/k5-w2.md); the defaults live next to the code
export const TICK_RATE = cfg.SIM?.tickRate ?? 30;

/** Config value `MECHANICS.ui[key]` or the module default */
export const uiConst = (key, fallback) => UI_CFG[key] ?? fallback;

/** Simulation clock in seconds (pause and game speed are right): scenario.simTime() → world.tick ÷ tickRate → wall clock */
export function simSeconds(sc) {
  if (typeof sc?.simTime === 'function') return sc.simTime();
  const tick = sc?.world?.tick;
  if (Number.isFinite(tick)) return tick / TICK_RATE;
  return performance.now() / 1000;
}

/** Known mechanic ids (keys of `mechanics` in the mission) in display order */
export const MECHANIC_IDS = ['sun', 'front', 'storm'];

/** Severity of a phase for the HUD chip: 0 = fine, 1 = warning (something is coming), 2 = active danger */
export function phaseLevel(id, phase) {
  switch (id) {
    case 'sun': return phase === 'burn' ? 2 : (phase === 'warning' ? 1 : 0);
    case 'storm': return phase === 'storm' ? 2 : (phase === 'warning' ? 1 : 0);
    case 'front': return phase === 'done' ? 0 : 1;
    default: return 0;
  }
}

/** Band number of a front phase `band:<n>`, else -1 */
export function bandOfPhase(phase) {
  if (typeof phase !== 'string' || !phase.startsWith('band:')) return -1;
  const n = Number(phase.slice(5));
  return Number.isFinite(n) ? n : -1;
}

export const clamp01 = (v) => (v < 0 ? 0 : (v > 1 ? 1 : v));
export const smooth01 = (v) => { const x = clamp01(v); return x * x * (3 - 2 * x); };
