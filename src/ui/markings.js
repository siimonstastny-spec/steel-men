// Steel Men – [UX1] industrial marking helpers (config.js HUD_MARKINGS). Markup strings only, built once per panel build.
import { HUD_MARKINGS as M } from '../config.js';

const pad = (n, digits) => String(n).padStart(digits, '0');

/** Heading plate code text, e.g. "SEL · 01"; `n` overrides the fixed serial (grid: number of cells). '' when codes are off. */
export function codeText(key, n = M.serial[key]) {
  if (!M.codes) return '';
  return `${M.prefix[key]}${M.codeSeparator}${pad(n ?? 0, M.slotDigits)}`;
}

/** ` data-code="…"` attribute for a heading (CSS draws it at the right end); '' when codes are off */
export function codeAttr(key, n) {
  const c = codeText(key, n);
  return c ? ` data-code="${c}"` : '';
}

/** Slot number span for grid cell index `i` (0-based); '' when slot numbers are off */
export function slotNumberHtml(i) {
  return M.slotNumbers ? `<span class="no">${pad(i + 1, M.slotDigits)}</span>` : '';
}
