// Steel Men – campaign character portraits (DESIGN 10): SVG 120×150 generated from the parameters in
// data/campaign/characters.json. Pure functions + a tiny mount class; UI only (never touches the simulation).
//   portraitSvg(params, { race, seed })  → SVG markup string
//   resolvePortrait(params, seed)        → fully specified parameters (a `generic` preset is drawn from the seed)
//   new Portrait(parent).set(params, { race, seed }) / dispose()
// Layers (back to front): background (faction gradient), back hair, shoulders + collar + insignia, neck, ears, head, beard,
// nose, mouth, eyes, brows, scar, age lines, front hair, headgear. A drawn portrait set can later replace the renderer under
// the same character ids.
import { getStats } from '../../data/Stats.js';
import { drawnPortraitUrl } from './portraits/index.js'; // [P1] hand-drawn SVG portraits (same ids)

export const PORTRAIT_WIDTH = 120;   // viewBox
export const PORTRAIT_HEIGHT = 150;
// faction frame: thin border in the race's uiColor.neon + soft outer and inner glow (so the faction is clear at a glance)
const FRAME_GLOW_PX = 7;
const FRAME_INNER_GLOW_PX = 4;
const FRAME_SMALL_MAX_PX = 80;       // portraits up to this width (briefing 48 px, co-op rows) get a milder glow
const FRAME_SMALL_GLOW_SCALE = 0.5;  // glow factor of those small portraits
export const PORTRAIT_FRAME_CLASS = 'portrait-frame';  // shared look, rules in campaign-hud.css (reads --portrait-neon / glow vars)
const PORTRAIT_NEUTRAL_CLASS = 'is-neutral';           // no race: plain menu border, no glow

/**
 * Inline CSS custom properties of the faction frame: --portrait-neon (uiColor.neon of the race) + glow radii.
 * '' for an unknown race. widthPx (optional) = displayed width, small portraits get a milder glow.
 */
export function portraitFrameVars(race, widthPx = Infinity) {
  if (!race) return '';
  const k = widthPx <= FRAME_SMALL_MAX_PX ? FRAME_SMALL_GLOW_SCALE : 1;
  return `--portrait-neon:${raceColors(race).neon};--portrait-glow:${FRAME_GLOW_PX * k}px;--portrait-glow-in:${FRAME_INNER_GLOW_PX * k}px;`;
}

/** class attribute value for HTML strings: `<img class="${portraitFrameClass(race)}" style="${portraitFrameVars(race, w)}">` */
export function portraitFrameClass(race) {
  return race ? PORTRAIT_FRAME_CLASS : `${PORTRAIT_FRAME_CLASS} ${PORTRAIT_NEUTRAL_CLASS}`;
}

/** Applies the shared faction frame to a live element (call again to change race; null/'' race = neutral) */
export function applyPortraitFrame(el, race, widthPx = Infinity) {
  if (!el) return;
  el.classList.add(PORTRAIT_FRAME_CLASS);
  el.classList.toggle(PORTRAIT_NEUTRAL_CLASS, !race);
  for (const v of ['--portrait-neon', '--portrait-glow', '--portrait-glow-in']) el.style.removeProperty(v);
  const vars = portraitFrameVars(race, widthPx);
  if (vars) el.style.cssText += vars;
}

const FALLBACK_COLORS = { primary: '#3a7bd5', accent: '#8cc4ff', neon: '#3ea6ff' };
const CX = 60;                       // head axis
const SKIN_PALETTE = ['#f0c8a4', '#d9a67c', '#c89a7a', '#a9744f', '#8a5a3c', '#6b4429'];
const HAIR_PALETTE = ['#2a2420', '#4a3426', '#7a5a3a', '#b08a54', '#8a8a8a', '#c8c8c8', '#1a1a1e'];
const EYE_COLOR = '#222a33';
const AGE_LINES_FROM = 0.4;          // age above which wrinkles appear
const AGE_LINES_GAIN = 1.3;          // stroke opacity = (age − AGE_LINES_FROM) × gain
// head shapes: w = half width at the temples, top / chin = y, k = top roundness, jawMin / jawMax = half jaw width as a share of w
const HEADS = {
  oval:   { w: 23, top: 32, chin: 97,  k: 0.62, jawMin: 0.42, jawMax: 0.9 },
  square: { w: 25, top: 34, chin: 95,  k: 0.78, jawMin: 0.78, jawMax: 1.0 },
  long:   { w: 21, top: 30, chin: 101, k: 0.6,  jawMin: 0.42, jawMax: 0.82 },
  round:  { w: 26, top: 35, chin: 94,  k: 0.55, jawMin: 0.62, jawMax: 0.98 },
};
// generic presets: pools the seed picks from
const PRESETS = {
  officer:   { head: ['oval', 'square', 'long'], hair: ['short', 'short', 'shaved'], headgear: ['cap', 'none', 'cap'], eyes: ['narrow', 'tired', 'wide'],
               beard: ['none', 'none', 'mustache', 'stubble'], collar: ['high'], insignia: ['bars', 'chevron'], age: [0.3, 0.7] },
  engineer:  { head: ['round', 'oval', 'square'], hair: ['short', 'tied', 'shaved'], headgear: ['goggles', 'helmet', 'none'], eyes: ['round', 'wide', 'tired'],
               beard: ['none', 'stubble', 'goatee'], collar: ['open', 'wide'], insignia: ['ring', 'cross'], age: [0.25, 0.65] },
  soldier:   { head: ['square', 'oval', 'round'], hair: ['short', 'shaved'], headgear: ['helmet', 'helmet', 'visor'], eyes: ['narrow', 'wide'],
               beard: ['none', 'stubble'], collar: ['high', 'open'], insignia: ['chevron', 'none'], age: [0.2, 0.5] },
  civilian:  { head: ['round', 'oval', 'long'], hair: ['short', 'long', 'tied', 'none'], headgear: ['none', 'none', 'hood'], eyes: ['wide', 'round', 'tired'],
               beard: ['none', 'none', 'stubble', 'goatee'], collar: ['open', 'wide'], insignia: ['none'], age: [0.2, 0.85] },
  scientist: { head: ['long', 'oval'], hair: ['tied', 'short', 'long'], headgear: ['goggles', 'none'], eyes: ['round', 'wide'],
               beard: ['none', 'goatee'], collar: ['wide'], insignia: ['ring', 'none'], age: [0.3, 0.8] },
};

let svgCounter = 0; // unique gradient / clip ids per rendered SVG

// ---------- helpers ----------
const lerp = (a, b, f) => a + (b - a) * f;
const num = (v, d = 0) => (Number.isFinite(v) ? v : d);
const clamp01 = (v) => Math.min(1, Math.max(0, num(v, 0)));
const f1 = (v) => Math.round(v * 10) / 10;

function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex ?? '').trim());
  if (!m) return [128, 128, 128];
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
const toHex = (rgb) => `#${rgb.map((c) => Math.round(Math.min(255, Math.max(0, c))).toString(16).padStart(2, '0')).join('')}`;
/** factor < 1 darkens towards black, > 1 lightens towards white */
function shade(hex, factor) {
  const rgb = hexToRgb(hex);
  if (factor <= 1) return toHex(rgb.map((c) => c * factor));
  return toHex(rgb.map((c) => c + (255 - c) * (factor - 1)));
}

/** FNV-1a 32-bit hash of a string → seed */
export function hashSeed(text) {
  let h = 0x811c9dc5;
  const s = String(text ?? '');
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}
/** mulberry32 – small deterministic generator (UI only, never the simulation's world.rng) */
function makeRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Faction colours { primary, accent, neon } from stats.json races[race].uiColor (the code names no faction) */
export function raceColors(race) {
  let c = null;
  try { c = getStats()?.races?.[race]?.uiColor ?? null; } catch { /* stats not loaded yet: fallback */ }
  return { ...FALLBACK_COLORS, ...(c ?? {}) };
}

/**
 * Completes the parameters: `generic` preset → every field drawn from the seed (the same id always gives the same face).
 * Explicit parameters win over the drawn ones.
 */
export function resolvePortrait(params, seed = 0) {
  const p = params && typeof params === 'object' ? params : {};
  if (!p.generic) return p;
  const preset = PRESETS[p.generic] ?? PRESETS.officer;
  const rnd = makeRng(typeof seed === 'number' ? seed : hashSeed(seed));
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const drawn = {
    head: pick(preset.head), jaw: f1(rnd()), skin: pick(SKIN_PALETTE), hair: pick(preset.hair), hairColor: pick(HAIR_PALETTE),
    headgear: pick(preset.headgear), eyes: pick(preset.eyes), brow: f1(0.2 + rnd() * 0.7), beard: pick(preset.beard),
    scar: rnd() < 0.2 ? pick(['cheekL', 'cheekR', 'brow']) : 'none', age: f1(lerp(preset.age[0], preset.age[1], rnd())),
    mouth: pick(['flat', 'flat', 'grim', 'smile']), collar: pick(preset.collar), insignia: pick(preset.insignia),
  };
  return { ...drawn, ...p };
}

// ---------- geometry ----------
function headGeometry(p) {
  const h = HEADS[p.head] ?? HEADS.oval;
  const jaw = clamp01(p.jaw ?? 0.5);
  const jw = h.w * lerp(h.jawMin, h.jawMax, jaw);
  const tm = h.top + (h.chin - h.top) * 0.4;       // temple line
  const jy = h.top + (h.chin - h.top) * 0.82;      // where the jaw turns
  return { w: h.w, top: h.top, chin: h.chin, k: h.k, jw, tm, jy, eyeY: tm + 2, mouthY: h.chin - 14 };
}

function headPath(g) {
  const { w, top, chin, k, jw, tm, jy } = g;
  const up = top + (tm - top) * (1 - k);
  return `M${CX - w} ${f1(tm)} C${CX - w} ${f1(up)} ${f1(CX - w * 0.55)} ${top} ${CX} ${top} C${f1(CX + w * 0.55)} ${top} ${CX + w} ${f1(up)} ${CX + w} ${f1(tm)} `
    + `C${CX + w} ${f1(jy - 6)} ${f1(CX + jw)} ${f1(jy)} ${f1(CX + jw * 0.45)} ${chin - 2} Q${CX} ${chin + 3} ${f1(CX - jw * 0.45)} ${chin - 2} `
    + `C${f1(CX - jw)} ${f1(jy)} ${CX - w} ${f1(jy - 6)} ${CX - w} ${f1(tm)} Z`;
}

/** lower-face region (beards): from the cheeks down to the chin, upper edge dips around the mouth */
function beardPath(g, full) {
  const { w, chin, jw, tm, jy, mouthY } = g;
  const up = full ? mouthY - 7 : mouthY + 3;
  return `M${CX - w} ${f1(tm + 8)} C${CX - w} ${f1(jy - 6)} ${f1(CX - jw)} ${f1(jy)} ${f1(CX - jw * 0.45)} ${chin - 2} Q${CX} ${chin + 4} ${f1(CX + jw * 0.45)} ${chin - 2} `
    + `C${f1(CX + jw)} ${f1(jy)} ${CX + w} ${f1(jy - 6)} ${CX + w} ${f1(tm + 8)} C${f1(CX + w * 0.8)} ${f1(up - 4)} ${f1(CX + w * 0.35)} ${f1(up - 2)} ${CX} ${f1(up)} `
    + `C${f1(CX - w * 0.35)} ${f1(up - 2)} ${f1(CX - w * 0.8)} ${f1(up - 4)} ${CX - w} ${f1(tm + 8)} Z`;
}

/** hair cap: sits over the skull from temple to temple */
function hairCap(g, lift) {
  const { w, top, tm } = g;
  const o = lift; // how far the hair stands off the skull
  return `M${CX - w - 1} ${f1(tm - 2)} C${CX - w - 2 - o} ${f1(top - 4)} ${f1(CX - w * 0.5)} ${top - 8 - o} ${CX} ${top - 8 - o} `
    + `C${f1(CX + w * 0.5)} ${top - 8 - o} ${CX + w + 2 + o} ${f1(top - 4)} ${CX + w + 1} ${f1(tm - 2)} `
    + `C${f1(CX + w * 0.86)} ${f1(top + 4)} ${f1(CX + w * 0.5)} ${f1(top + 9)} ${CX} ${f1(top + 7)} C${f1(CX - w * 0.5)} ${f1(top + 9)} ${f1(CX - w * 0.86)} ${f1(top + 4)} ${CX - w - 1} ${f1(tm - 2)} Z`;
}

// ---------- layers ----------
function layerBackground(id, col) {
  const dark = shade(col.primary, 0.32);
  const mid = shade(col.primary, 0.55);
  return `<defs><linearGradient id="${id}bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${mid}"/><stop offset="1" stop-color="${dark}"/></linearGradient>`
    + `<pattern id="${id}st" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(35)"><rect width="2" height="6" fill="${col.accent}" opacity="0.07"/></pattern></defs>`
    + `<rect width="${PORTRAIT_WIDTH}" height="${PORTRAIT_HEIGHT}" fill="url(#${id}bg)"/><rect width="${PORTRAIT_WIDTH}" height="${PORTRAIT_HEIGHT}" fill="url(#${id}st)"/>`
    + `<rect x="1" y="1" width="${PORTRAIT_WIDTH - 2}" height="${PORTRAIT_HEIGHT - 2}" fill="none" stroke="${col.neon}" stroke-opacity="0.55" stroke-width="2"/>`;
}

function layerBackHair(p, g) {
  const col = p.hairColor;
  if (p.headgear === 'hood') return '';
  if (p.hair === 'long') {
    return `<path d="M${CX - g.w - 4} ${f1(g.tm - 6)} C${CX - g.w - 10} ${g.chin} ${CX - g.w - 8} 114 ${CX - g.w - 4} 122 L${CX - g.w + 8} 122 L${CX - g.w + 6} ${f1(g.tm)} Z `
      + `M${CX + g.w + 4} ${f1(g.tm - 6)} C${CX + g.w + 10} ${g.chin} ${CX + g.w + 8} 114 ${CX + g.w + 4} 122 L${CX + g.w - 8} 122 L${CX + g.w - 6} ${f1(g.tm)} Z" fill="${col}"/>`;
  }
  if (p.hair === 'tied') { // ponytail behind the neck on the right
    return `<path d="M${CX + g.w - 2} ${f1(g.tm - 10)} C${CX + g.w + 14} ${f1(g.tm - 4)} ${CX + g.w + 16} ${f1(g.tm + 26)} ${CX + g.w + 6} ${f1(g.tm + 34)} C${CX + g.w + 6} ${f1(g.tm + 20)} ${CX + g.w + 2} ${f1(g.tm + 8)} ${CX + g.w - 6} ${f1(g.tm + 2)} Z" fill="${col}"/>`;
  }
  return '';
}

function layerShoulders(p, col, id) {
  const body = shade(col.primary, 0.85);
  const edge = shade(col.primary, 1.25);
  let s = `<path d="M2 150 C4 126 30 114 60 114 C90 114 116 126 118 150 Z" fill="${body}" stroke="${shade(col.primary, 0.45)}" stroke-width="1"/>`;
  s += `<path d="M18 150 C22 132 40 122 60 122 C80 122 98 132 102 150" fill="none" stroke="${edge}" stroke-opacity="0.35" stroke-width="1.5"/>`;
  // collar
  if (p.collar === 'high') {
    s += `<path d="M42 112 L78 112 L84 128 L60 134 L36 128 Z" fill="${shade(col.primary, 0.62)}" stroke="${col.accent}" stroke-opacity="0.6" stroke-width="1"/>`;
  } else if (p.collar === 'wide') {
    s += `<path d="M34 114 L50 112 L60 128 L70 112 L86 114 L74 136 L60 140 L46 136 Z" fill="${shade(col.primary, 0.62)}" stroke="${col.accent}" stroke-opacity="0.6" stroke-width="1"/>`;
  } else { // open: V neck
    s += `<path d="M44 112 L60 132 L76 112 L84 118 L60 146 L36 118 Z" fill="${shade(col.primary, 0.62)}" stroke="${col.accent}" stroke-opacity="0.6" stroke-width="1"/>`;
  }
  s += layerInsignia(p.insignia, col, id);
  return s;
}

function layerInsignia(kind, col, id) {
  const x = 26, y = 136, c = col.accent;
  switch (kind) {
    case 'rebelStar': // five-pointed star
      return `<path d="M${x} ${y - 7} L${x + 2} ${y - 2} L${x + 7} ${y - 2} L${x + 3} ${y + 1.5} L${x + 4.5} ${y + 7} L${x} ${y + 3.5} L${x - 4.5} ${y + 7} L${x - 3} ${y + 1.5} L${x - 7} ${y - 2} L${x - 2} ${y - 2} Z" fill="${c}" opacity="0.9"/>`;
    case 'bars':
      return `<g fill="${c}" opacity="0.9"><rect x="${x - 7}" y="${y - 6}" width="14" height="3"/><rect x="${x - 7}" y="${y - 1}" width="14" height="3"/><rect x="${x - 7}" y="${y + 4}" width="14" height="3"/></g>`;
    case 'chevron':
      return `<g fill="none" stroke="${c}" stroke-width="2.4" opacity="0.9"><path d="M${x - 7} ${y - 4} L${x} ${y + 1} L${x + 7} ${y - 4}"/><path d="M${x - 7} ${y + 3} L${x} ${y + 8} L${x + 7} ${y + 3}"/></g>`;
    case 'ring':
      return `<circle cx="${x}" cy="${y}" r="6" fill="none" stroke="${c}" stroke-width="2.4" opacity="0.9"/><circle cx="${x}" cy="${y}" r="1.8" fill="${c}" opacity="0.9"/>`;
    case 'cross':
      return `<g fill="${c}" opacity="0.9"><rect x="${x - 2}" y="${y - 7}" width="4" height="14"/><rect x="${x - 7}" y="${y - 2}" width="14" height="4"/></g>`;
    default:
      return '';
  }
}

function layerNeck(p, g) {
  const skin = shade(p.skin, 0.82);
  return `<path d="M${CX - 11} ${f1(g.chin - 8)} L${CX - 12} 118 L${CX + 12} 118 L${CX + 11} ${f1(g.chin - 8)} Z" fill="${skin}"/>`;
}

function layerEars(p, g) {
  const skin = shade(p.skin, 0.92);
  const y = g.tm + 6;
  return `<ellipse cx="${CX - g.w - 1}" cy="${f1(y)}" rx="3.4" ry="6" fill="${skin}"/><ellipse cx="${CX + g.w + 1}" cy="${f1(y)}" rx="3.4" ry="6" fill="${skin}"/>`;
}

function layerHead(p, g) {
  return `<path d="${headPath(g)}" fill="${p.skin}" stroke="${shade(p.skin, 0.7)}" stroke-width="0.8"/>`
    + `<path d="M${CX + g.w * 0.45} ${f1(g.tm - 6)} C${CX + g.w * 0.9} ${f1(g.tm + 10)} ${CX + g.jw * 0.9} ${f1(g.jy - 2)} ${f1(CX + g.jw * 0.4)} ${g.chin - 2} L${CX + g.w} ${f1(g.tm)} Z" fill="#000" opacity="0.07"/>`; // light from the left
}

function layerBeard(p, g) {
  const col = p.hairColor;
  switch (p.beard) {
    case 'stubble':
      return `<path d="${beardPath(g, false)}" fill="${col}" opacity="0.28"/>`;
    case 'full':
      return `<path d="${beardPath(g, true)}" fill="${col}"/>`;
    case 'goatee':
      return `<path d="M${CX - 7} ${f1(g.mouthY + 2)} Q${CX} ${f1(g.mouthY + 7)} ${CX + 7} ${f1(g.mouthY + 2)} L${CX + 5} ${g.chin} Q${CX} ${g.chin + 4} ${CX - 5} ${g.chin} Z" fill="${col}"/>`
        + `<path d="M${CX - 9} ${f1(g.mouthY - 4)} Q${CX} ${f1(g.mouthY - 8)} ${CX + 9} ${f1(g.mouthY - 4)} Q${CX} ${f1(g.mouthY - 2)} ${CX - 9} ${f1(g.mouthY - 4)} Z" fill="${col}"/>`;
    case 'mustache':
      return `<path d="M${CX - 11} ${f1(g.mouthY - 3)} Q${CX - 5} ${f1(g.mouthY - 9)} ${CX} ${f1(g.mouthY - 6)} Q${CX + 5} ${f1(g.mouthY - 9)} ${CX + 11} ${f1(g.mouthY - 3)} Q${CX + 5} ${f1(g.mouthY - 3)} ${CX} ${f1(g.mouthY - 4)} Q${CX - 5} ${f1(g.mouthY - 3)} ${CX - 11} ${f1(g.mouthY - 3)} Z" fill="${col}"/>`;
    default:
      return '';
  }
}

function layerFace(p, g) {
  const line = shade(p.skin, 0.55);
  const nose = `<path d="M${CX - 1} ${f1(g.eyeY + 3)} L${CX - 3.5} ${f1(g.eyeY + 15)} Q${CX} ${f1(g.eyeY + 17)} ${CX + 3.5} ${f1(g.eyeY + 15)}" fill="none" stroke="${line}" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" opacity="0.8"/>`;
  const my = g.mouthY;
  let mouth;
  if (p.mouth === 'smile') mouth = `<path d="M${CX - 7} ${f1(my - 1)} Q${CX} ${f1(my + 5)} ${CX + 7} ${f1(my - 1)}" fill="none" stroke="${shade(p.skin, 0.4)}" stroke-width="1.6" stroke-linecap="round"/>`;
  else if (p.mouth === 'grim') mouth = `<path d="M${CX - 7} ${f1(my + 1)} Q${CX} ${f1(my - 2)} ${CX + 7} ${f1(my + 1)}" fill="none" stroke="${shade(p.skin, 0.4)}" stroke-width="1.6" stroke-linecap="round"/>`;
  else mouth = `<path d="M${CX - 6} ${my} L${CX + 6} ${my}" fill="none" stroke="${shade(p.skin, 0.4)}" stroke-width="1.6" stroke-linecap="round"/>`;
  return nose + mouth;
}

function layerEyes(p, g) {
  const ey = g.eyeY;
  const dx = 10;
  const shape = (cx, side) => {
    switch (p.eyes) {
      case 'narrow': return `<path d="M${cx - 5.5} ${ey} Q${cx} ${f1(ey - 2.4)} ${cx + 5.5} ${ey} Q${cx} ${f1(ey + 1.6)} ${cx - 5.5} ${ey} Z" fill="#e8e8e0"/><circle cx="${cx}" cy="${f1(ey - 0.2)}" r="1.7" fill="${EYE_COLOR}"/>`;
      case 'wide': return `<ellipse cx="${cx}" cy="${ey}" rx="5.6" ry="3.6" fill="#f0f0ea"/><circle cx="${cx}" cy="${ey}" r="2.5" fill="${EYE_COLOR}"/><circle cx="${f1(cx + 0.8)}" cy="${f1(ey - 0.8)}" r="0.7" fill="#fff"/>`;
      case 'round': return `<circle cx="${cx}" cy="${ey}" r="4.4" fill="#f0f0ea"/><circle cx="${cx}" cy="${ey}" r="2.4" fill="${EYE_COLOR}"/><circle cx="${f1(cx + 0.8)}" cy="${f1(ey - 0.8)}" r="0.7" fill="#fff"/>`;
      case 'tired': return `<path d="M${cx - 5.4} ${ey} Q${cx} ${f1(ey - 3.2)} ${cx + 5.4} ${ey} Q${cx} ${f1(ey + 2.8)} ${cx - 5.4} ${ey} Z" fill="#e4e2da"/><circle cx="${cx}" cy="${f1(ey + 0.3)}" r="2" fill="${EYE_COLOR}"/>`
        + `<path d="M${cx - 5.4} ${ey} Q${cx} ${f1(ey - 3.6)} ${cx + 5.4} ${ey}" fill="${shade(p.skin, 0.85)}"/><path d="M${cx - 5} ${f1(ey + 4)} Q${cx} ${f1(ey + 6)} ${cx + 5} ${f1(ey + 4)}" fill="none" stroke="${shade(p.skin, 0.65)}" stroke-width="0.9" opacity="0.7"/>`;
      default: return `<ellipse cx="${cx}" cy="${ey}" rx="5" ry="3" fill="#eeeee8"/><circle cx="${cx}" cy="${ey}" r="2.1" fill="${EYE_COLOR}"/>`;
    }
  };
  return shape(CX - dx, -1) + shape(CX + dx, 1);
}

function layerBrows(p, g) {
  const brow = clamp01(p.brow ?? 0.5);
  const y = g.eyeY - 7;
  const thick = 1.4 + brow * 2.2;
  const tilt = brow * 3.5;               // inner end lower = stern
  const col = p.hairColor && p.hair !== 'shaved' ? p.hairColor : shade(p.skin, 0.4);
  return `<path d="M${CX - 17} ${f1(y - 1)} L${CX - 4} ${f1(y + tilt * 0.5)}" stroke="${col}" stroke-width="${f1(thick)}" stroke-linecap="round" fill="none"/>`
    + `<path d="M${CX + 17} ${f1(y - 1)} L${CX + 4} ${f1(y + tilt * 0.5)}" stroke="${col}" stroke-width="${f1(thick)}" stroke-linecap="round" fill="none"/>`;
}

function layerScar(p, g) {
  const c = '#d8b0a0';
  if (p.scar === 'cheekL') return `<path d="M${CX - 16} ${f1(g.eyeY + 6)} L${CX - 10} ${f1(g.eyeY + 20)}" stroke="${c}" stroke-width="1.6" stroke-linecap="round" opacity="0.85"/><path d="M${CX - 17} ${f1(g.eyeY + 11)} l4 -1 M${CX - 15} ${f1(g.eyeY + 15)} l4 -1" stroke="${c}" stroke-width="0.9" opacity="0.7"/>`;
  if (p.scar === 'cheekR') return `<path d="M${CX + 16} ${f1(g.eyeY + 6)} L${CX + 10} ${f1(g.eyeY + 20)}" stroke="${c}" stroke-width="1.6" stroke-linecap="round" opacity="0.85"/><path d="M${CX + 17} ${f1(g.eyeY + 11)} l-4 -1 M${CX + 15} ${f1(g.eyeY + 15)} l-4 -1" stroke="${c}" stroke-width="0.9" opacity="0.7"/>`;
  if (p.scar === 'brow') return `<path d="M${CX + 8} ${f1(g.eyeY - 13)} L${CX + 13} ${f1(g.eyeY + 5)}" stroke="${c}" stroke-width="1.6" stroke-linecap="round" opacity="0.85"/>`;
  return '';
}

function layerAge(p, g) {
  const age = clamp01(p.age ?? 0.3);
  if (age <= AGE_LINES_FROM) return '';
  const op = f1(Math.min(0.75, (age - AGE_LINES_FROM) * AGE_LINES_GAIN) * 100) / 100;
  const line = shade(p.skin, 0.55);
  let s = `<g fill="none" stroke="${line}" stroke-width="0.9" stroke-linecap="round" opacity="${op}">`;
  s += `<path d="M${CX - 12} ${f1(g.eyeY - 14)} Q${CX} ${f1(g.eyeY - 16)} ${CX + 12} ${f1(g.eyeY - 14)}"/>`;
  s += `<path d="M${CX - 8} ${f1(g.eyeY + 12)} Q${CX - 11} ${f1(g.eyeY + 18)} ${CX - 8} ${f1(g.mouthY - 3)}"/><path d="M${CX + 8} ${f1(g.eyeY + 12)} Q${CX + 11} ${f1(g.eyeY + 18)} ${CX + 8} ${f1(g.mouthY - 3)}"/>`;
  if (age > 0.65) s += `<path d="M${CX - 17} ${f1(g.eyeY - 1)} l-3 -2 M${CX - 17} ${f1(g.eyeY + 2)} l-3 1 M${CX + 17} ${f1(g.eyeY - 1)} l3 -2 M${CX + 17} ${f1(g.eyeY + 2)} l3 1"/>`;
  return `${s}</g>`;
}

function layerFrontHair(p, g) {
  const col = p.hairColor;
  if (p.headgear === 'helmet' || p.headgear === 'hood') return '';
  switch (p.hair) {
    case 'short': return `<path d="${hairCap(g, 1)}" fill="${col}"/>`;
    case 'long': return `<path d="${hairCap(g, 2)}" fill="${col}"/>`;
    case 'tied': return `<path d="${hairCap(g, 0)}" fill="${col}"/>`;
    case 'shaved': return `<path d="${hairCap(g, -1)}" fill="${col}" opacity="0.32"/>`;
    default: return '';
  }
}

function layerHeadgear(p, g, col) {
  const dark = shade(col.primary, 0.5);
  const mid = shade(col.primary, 0.75);
  const acc = col.accent;
  const { w, top, tm } = g;
  switch (p.headgear) {
    case 'cap': // peaked cap
      return `<path d="M${CX - w - 2} ${f1(tm - 6)} C${CX - w - 2} ${top - 12} ${f1(CX - w * 0.5)} ${top - 15} ${CX} ${top - 15} C${f1(CX + w * 0.5)} ${top - 15} ${CX + w + 2} ${top - 12} ${CX + w + 2} ${f1(tm - 6)} Z" fill="${mid}" stroke="${dark}" stroke-width="1"/>`
        + `<path d="M${CX - w - 3} ${f1(tm - 6)} L${CX + w + 3} ${f1(tm - 6)} L${CX + w + 1} ${f1(tm - 1)} L${CX - w - 1} ${f1(tm - 1)} Z" fill="${dark}"/>`
        + `<rect x="${CX - 3}" y="${top - 10}" width="6" height="5" fill="${acc}" opacity="0.9"/>`;
    case 'helmet':
      return `<path d="M${CX - w - 3} ${f1(tm + 4)} C${CX - w - 4} ${top - 8} ${f1(CX - w * 0.5)} ${top - 14} ${CX} ${top - 14} C${f1(CX + w * 0.5)} ${top - 14} ${CX + w + 4} ${top - 8} ${CX + w + 3} ${f1(tm + 4)} L${CX + w - 2} ${f1(tm + 4)} L${CX + w - 3} ${f1(tm - 8)} Q${CX} ${f1(top + 2)} ${CX - w + 3} ${f1(tm - 8)} L${CX - w + 2} ${f1(tm + 4)} Z" fill="${mid}" stroke="${dark}" stroke-width="1"/>`
        + `<path d="M${CX - 3} ${top - 14} L${CX + 3} ${top - 14} L${CX + 3} ${f1(top + 4)} L${CX - 3} ${f1(top + 4)} Z" fill="${acc}" opacity="0.8"/>`
        + `<rect x="${CX - w - 3}" y="${f1(tm - 2)}" width="5" height="${f1(g.mouthY - tm - 2)}" fill="${dark}"/><rect x="${CX + w - 2}" y="${f1(tm - 2)}" width="5" height="${f1(g.mouthY - tm - 2)}" fill="${dark}"/>`;
    case 'visor': // band over the eyes
      return `<rect x="${CX - w - 2}" y="${f1(g.eyeY - 6)}" width="${w * 2 + 4}" height="11" rx="3" fill="${dark}" stroke="${acc}" stroke-opacity="0.7" stroke-width="1"/>`
        + `<rect x="${CX - w + 3}" y="${f1(g.eyeY - 3.5)}" width="${w * 2 - 6}" height="6" rx="2" fill="${col.neon}" opacity="0.55"/>`;
    case 'goggles': { // on the forehead, strap round the head
      const y = tm - 12;
      return `<path d="M${CX - w - 1} ${f1(y)} L${CX + w + 1} ${f1(y)}" stroke="${dark}" stroke-width="4"/>`
        + `<circle cx="${CX - 9}" cy="${f1(y)}" r="7" fill="${col.neon}" opacity="0.5" stroke="${dark}" stroke-width="2.4"/><circle cx="${CX + 9}" cy="${f1(y)}" r="7" fill="${col.neon}" opacity="0.5" stroke="${dark}" stroke-width="2.4"/>`
        + `<path d="M${CX - 12} ${f1(y - 3)} l4 -2 M${CX + 6} ${f1(y - 3)} l4 -2" stroke="#fff" stroke-width="1" opacity="0.6"/>`;
    }
    case 'hood': // cloth round the face
      return `<path d="M${CX - w - 9} 124 C${CX - w - 12} ${f1(tm)} ${CX - w - 6} ${top - 10} ${CX} ${top - 14} C${CX + w + 6} ${top - 10} ${CX + w + 12} ${f1(tm)} ${CX + w + 9} 124 L${CX + w + 1} 124 C${CX + w + 4} ${f1(tm + 14)} ${CX + w + 1} ${f1(tm - 4)} ${CX + w - 3} ${f1(top + 6)} Q${CX} ${f1(top - 1)} ${CX - w + 3} ${f1(top + 6)} C${CX - w - 1} ${f1(tm - 4)} ${CX - w - 4} ${f1(tm + 14)} ${CX - w - 1} 124 Z" fill="${mid}" stroke="${dark}" stroke-width="1"/>`;
    default:
      return '';
  }
}

/**
 * SVG markup (120×150) of a portrait.
 * @param {object} params  portrait parameters (characters.json `portrait`, `generic` presets allowed)
 * @param {{race?: string, seed?: string|number}} opts  race → faction colours; seed → drawn parameters of a `generic` preset
 */
export function portraitSvg(params, opts = {}) {
  const p = { head: 'oval', jaw: 0.5, skin: SKIN_PALETTE[1], hair: 'short', hairColor: HAIR_PALETTE[0], headgear: 'none', eyes: 'wide', brow: 0.5,
    beard: 'none', scar: 'none', age: 0.3, mouth: 'flat', collar: 'high', insignia: 'none', ...resolvePortrait(params, opts.seed ?? 0) };
  const col = raceColors(p.race ?? opts.race);
  const g = headGeometry(p);
  const id = `pt${++svgCounter}_`;
  const layers = [
    layerBackground(id, col), layerBackHair(p, g), layerShoulders(p, col, id), layerNeck(p, g), layerEars(p, g), layerHead(p, g), layerBeard(p, g),
    layerFace(p, g), layerEyes(p, g), layerBrows(p, g), layerScar(p, g), layerAge(p, g), layerFrontHair(p, g), layerHeadgear(p, g, col),
  ];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${PORTRAIT_WIDTH} ${PORTRAIT_HEIGHT}" role="img" focusable="false" aria-hidden="true">${layers.join('')}</svg>`;
}

/** Mounts one portrait into a DOM element; set() redraws only when called (on events, never per frame) */
export class Portrait {
  /** @param {HTMLElement} parent  @param {{className?: string}} [opts] */
  constructor(parent, opts = {}) {
    this.el = document.createElement('div');
    this.el.className = opts.className ?? 'chud-portrait';
    parent?.appendChild(this.el);
  }

  /**
   * [P1] A character with a hand-drawn SVG (portraits/index.js, looked up by `id` or the `seed` = speaker id) shows that file;
   * otherwise (or when the file fails to load, or `drawn: false`) the generated portrait as before.
   * @param {object|null} params  @param {{race?: string, seed?: string|number, id?: string, drawn?: boolean}} [opts]
   */
  set(params, opts = {}) {
    const url = params && opts.drawn !== false ? drawnPortraitUrl(opts.id ?? opts.seed) : null;
    if (url) {
      const img = document.createElement('img');
      img.alt = '';
      img.draggable = false;
      img.style.cssText = 'display:block;width:100%;height:100%';
      img.onerror = () => { if (this.el && img.parentNode === this.el) this.el.innerHTML = portraitSvg(params, opts); };
      img.src = url;
      this.el.replaceChildren(img);
    } else {
      this.el.innerHTML = params ? portraitSvg(params, opts) : '';
    }
    applyPortraitFrame(this.el, opts.race);
    this.el.hidden = !params;
  }

  dispose() {
    this.el.remove();
    this.el = null;
  }
}
