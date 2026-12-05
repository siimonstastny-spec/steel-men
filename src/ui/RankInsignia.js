// Steel Men – [UPR1] rank insignia: military style signs (chevrons, star) as inline SVG markup, one cached string per rank index.
// regular 1 chevron, veteran 2, elite 3, ace star + 2 chevrons, recruit an empty plate (config.js RANK_INSIGNIA.designs).
// The colours come from CSS (hud.css .ri*: --hud-accent / --hud-pending / --hud-muted), so the sign follows the faction tint.
// Pure markup helpers for the HUD panels; the animation above units is RankPromotion.js.
import { RANK_INSIGNIA as R } from '../config.js';
import { t } from '../i18n/i18n.js';
import { getStats } from '../data/Stats.js';

const markup = new Map(); // rank index -> svg string (built once)
const DEC = 10 ** R.decimals;
const num = (v) => String(Math.round(v * DEC) / DEC);

/** Polygon points of the chevron band whose lower tip line is at y */
function chevronPoints(y) {
  const c = R.chevron;
  const mid = R.viewBox / 2;
  const l = mid - c.halfWidth;
  const r = mid + c.halfWidth;
  const pts = [[l, y], [mid, y - c.rise], [r, y], [r, y + c.thickness], [mid, y - c.rise + c.thickness], [l, y + c.thickness]];
  return pts.map(([px, py]) => `${num(px)},${num(py)}`).join(' ');
}

/** Polygon points of the star (outer / inner radius alternating, one tip pointing up) */
function starPoints() {
  const s = R.star;
  const out = [];
  for (let i = 0; i < s.points * 2; i++) {
    const rad = i % 2 === 0 ? s.outer : s.inner;
    const a = -Math.PI / 2 + (i * Math.PI) / s.points;
    out.push(`${num(s.cx + rad * Math.cos(a))},${num(s.cy + rad * Math.sin(a))}`);
  }
  return out.join(' ');
}

/** The design drawn for a rank index (an index beyond the list reuses the last one; below 0 = null) */
function designOf(index) {
  if (!(index >= 0)) return null;
  return R.designs[Math.min(index, R.designs.length - 1)];
}

function build(index) {
  const d = designOf(index);
  if (!d) return '';
  const c = R.chevron;
  let body = '';
  const bottomY = c.bottom - c.thickness; // y of the lower tip line of the lowest chevron
  for (let k = 0; k < d.chevrons; k++) {
    body += `<polygon class="${d.plate ? 'ri-plate' : 'ri-c'}" points="${chevronPoints(bottomY - k * c.pitch)}"/>`;
  }
  if (d.star) body += `<polygon class="ri-s" points="${starPoints()}"/>`;
  const tier = index >= R.designs.length - 1 ? ' ri-top' : '';
  return `<svg class="ri ri-r${Math.min(index, R.designs.length - 1)}${tier}" viewBox="0 0 ${R.viewBox} ${R.viewBox}" aria-hidden="true" focusable="false">${body}</svg>`;
}

/** SVG markup of the sign of a rank index (cached; '' for an unknown / negative index) */
export function rankInsigniaSvg(index) {
  let s = markup.get(index);
  if (s === undefined) { s = build(index); markup.set(index, s); }
  return s;
}

/** Rank index of any unit: crew / vehicle `rank.index`, a mech the rank of its crew; -1 = no rank (building, no crew, loading) */
export function rankIndexOf(u) {
  const r = u?.isMech ? u.crew?.rank : u?.rank;
  return r?.index ?? -1;
}

/** The rank object (rankFor result) of a unit, like rankIndexOf; null when it has none */
export const rankOfUnit = (u) => (u?.isMech ? u.crew?.rank : u?.rank) ?? null;

/** Number of ranks in the data (stats.json experience.ranks) */
export const rankCount = () => getStats()?.experience?.ranks?.length ?? R.designs.length;

/** Rank name: i18n key `rank.<id>` when there is one, else the name from the data */
export function rankName(rank) {
  if (!rank) return '';
  const key = `rank.${rank.id}`;
  const name = t(key);
  return name === key ? rank.name ?? rank.id : name;
}

/** Plain tooltip text: "Veteran – 450/900 XP" (the top rank without the target: "Ace – 2100 XP") */
export function rankTooltip(rank, xp = 0) {
  if (!rank) return '';
  const name = rankName(rank);
  const have = Math.floor(xp);
  const key = rank.next ? 'rank.tooltip' : 'rank.tooltipMax';
  const text = t(key, { name, xp: have, next: rank.next ?? '' });
  if (text !== key) return text;
  return rank.next ? `${name} – ${have}/${rank.next} XP` : `${name} – ${have} XP`; // key not translated yet
}

const escAttr = (s) => String(s ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');

/**
 * Badge for HUD panels: `<span class="ri-badge" title="Veteran – 450/900 XP">svg</span>`. `cls` adds a CSS class
 * (e.g. 'ri-mini' for a corner sign). '' without a rank. A recruit shows the empty plate only when `showRecruit`.
 */
export function rankBadgeHtml(rank, xp = 0, cls = '', showRecruit = true) {
  if (!rank || (rank.index === 0 && !showRecruit)) return '';
  const svg = rankInsigniaSvg(rank.index);
  if (!svg) return '';
  return `<span class="ri-badge${cls ? ` ${cls}` : ''}" title="${escAttr(rankTooltip(rank, xp))}">${svg}</span>`;
}

/** Badge of a unit (mech = its crew's rank, with the crew's XP) */
export function unitRankBadge(u, cls = '', showRecruit = true) {
  const holder = u?.isMech ? u.crew : u;
  return rankBadgeHtml(holder?.rank, holder?.xp ?? 0, cls, showRecruit);
}
