// Steel Men – [K10] shared helpers of the VORTEX / COUNT UI (docs/notes/k10-w2.md): config, charge store, injected CSS.
// View only: reads scenario events / snapshots, never changes the simulation.
import { SCENARIO_K10 } from '../../../config.js';
import { simSeconds } from '../k5/shared.js';

export { simSeconds };

export const VORTEX_FX = SCENARIO_K10.vortex.fx; // config.js SCENARIO_K10.vortex.fx
export const COUNT_FX = SCENARIO_K10.count.fx;   // config.js SCENARIO_K10.count.fx

// Layout of the K10 HUD: config.js SCENARIO_K10.count.fx hudTopU / barWidthPx / barHeightPx (docs/notes/k10-w2.md)
const HUD_TOP_U = COUNT_FX.hudTopU;
const BAR_WIDTH_PX = COUNT_FX.barWidthPx;
const BAR_HEIGHT_PX = COUNT_FX.barHeightPx;
const css = (hex) => `#${hex.toString(16).padStart(6, '0')}`;

const STATE_CODE = { armed: 0, defused: 1, exploded: 2 };

/**
 * Charges as seen by the UI: eid → record, filled from `charge` events / sc.k10count.snapshot(). Countdown and defuse
 * progress are extrapolated with the simulation clock (simSeconds), so pause and game speed stay right.
 */
export class ChargeStore {
  constructor() {
    this.byEid = new Map();
    this.list = [];        // records in arrival order (frame loops without iterators)
    this.version = 0;      // bumped on every change (HUD re-renders lazily)
  }

  clear() { this.byEid.clear(); this.list.length = 0; this.version++; }

  /** @returns {{rec: object, prev: number}} record and its previous state code (-1 = new) */
  set(p, now) {
    let rec = this.byEid.get(p.eid);
    const prev = rec ? rec.state : -1;
    if (!rec) {
      rec = { eid: p.eid, state: 0, x: 0, z: 0, reach: 0, endAt: 0, defusing: false, progress: 0, progAt: 0, need: 1,
        rate: 0, assignee: -1, index: 0, total: 0, group: '', doneAt: -1 };
      this.byEid.set(p.eid, rec);
      this.list.push(rec);
    }
    rec.state = STATE_CODE[p.state] ?? 0;
    rec.x = p.x; rec.z = p.z; rec.reach = p.reach ?? 0;
    rec.endAt = Number.isFinite(p.secondsLeft) ? now + p.secondsLeft : now;
    rec.defusing = Boolean(p.defusing);
    rec.progress = p.progress ?? 0; rec.progAt = now; rec.need = p.need > 0 ? p.need : 1;
    rec.assignee = p.assignee ?? -1; rec.index = p.index ?? 0; rec.total = p.total ?? 0; rec.group = p.group ?? '';
    if (rec.state !== 0 && prev === 0) rec.doneAt = now;
    else if (rec.state !== 0 && prev < 0) rec.doneAt = -1; // already finished before attach: no label
    this.version++;
    return { rec, prev };
  }

  /** Seconds left of an armed charge at sim time `now` */
  static left(rec, now) { return Math.max(0, rec.endAt - now); }

  /** Defuse share 0..1 at sim time `now` (progress grows only while someone defuses) */
  static share(rec, now) {
    const p = rec.defusing ? rec.progress + (now - rec.progAt) : rec.progress;
    return Math.max(0, Math.min(1, p / rec.need));
  }
}

const STYLE_ID = 'k10-ui-style';
const CSS = `
html.k5-cine .k10-hud, html.k5-cine .k10-labels { display: none; }
.k10-hud { left: 50%; top: calc(${HUD_TOP_U} * var(--k5-u)); transform: translateX(-50%); z-index: 4; display: flex; flex-direction: column; align-items: center; gap: calc(6 * var(--k5-u)); max-width: 92vw; }
.k5-chip[data-id="vortex"] .k5-ico::before { content: "\\21BB"; }
.k5-chip[data-id="charges"] .k5-ico::before { content: "\\26A0"; }
.k5-chip[data-id="camp"] .k5-ico::before { content: "\\25A6"; }
.k10-labels { left: 0; top: 0; width: 0; height: 0; z-index: 3; }
.k10-charge { position: absolute; left: 0; top: 0; display: flex; flex-direction: column; align-items: center; gap: 2px; padding: 2px 6px;
  background: var(--k5-bg); border: 1px solid var(--k5-bad); font-size: var(--k5-fs-small); white-space: nowrap; will-change: transform; }
.k10-charge b { font-variant-numeric: tabular-nums; color: var(--k5-bad); font-size: var(--k5-fs); }
.k10-charge .k10-who { color: var(--k5-muted); }
.k10-charge .k10-bar { display: block; width: ${BAR_WIDTH_PX}px; height: ${BAR_HEIGHT_PX}px; background: rgba(255,255,255,0.12); }
.k10-charge .k10-bar > i { display: block; height: 100%; width: 0; background: ${css(COUNT_FX.defuseColor)}; }
.k10-charge[data-mine="1"] { border-color: var(--k5-warn); }
.k10-charge[data-state="1"] { border-color: ${css(COUNT_FX.defuseColor)}; } .k10-charge[data-state="1"] b { color: ${css(COUNT_FX.defuseColor)}; }
.k10-charge[data-state="2"] { opacity: 0.75; }
.k10-charge[data-urgent="1"] b { animation: k5-blink 1s steps(2, jump-none) infinite; }
`;

/** Injects the K10 UI rules once (reference counted); returns a release function */
let styleUsers = 0;
export function useK10Style() {
  if (styleUsers++ === 0 && !document.getElementById(STYLE_ID)) {
    const el = document.createElement('style');
    el.id = STYLE_ID;
    el.textContent = CSS;
    document.head.appendChild(el);
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--styleUsers <= 0) { styleUsers = 0; document.getElementById(STYLE_ID)?.remove(); }
  };
}
