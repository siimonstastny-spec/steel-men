// Steel Men – drawn campaign portraits (block P1). Dev tool, never imported by the game:
//   node src/ui/campaign/portraits/draw.mjs
// Writes <id>.svg (viewBox 120×150, semi-realistic comic style) for every character in CHARACTERS below + index.js (registry).
// Shared drawing layers (light from the upper left, faction neon rim on the right) + a hand-tuned spec per character:
// face geometry, expression, hair, headgear, outfit, scars and marks. Edit a spec, run the script, check tools/portrait-gallery.html.
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = dirname(fileURLToPath(import.meta.url));
// copy of data/stats.json races.<r>.uiColor (primary, accent, neon) – the SVGs are static files
const FACTION = {
  earth: { p: '#3a7bd5', a: '#8cc4ff', n: '#3ea6ff' }, // Earth – blue
  mars: { p: '#c0392b', a: '#ff9a6b', n: '#ff3b30' }, // Mars – red
  venus: { p: '#8a4fd0', a: '#5fd39a', n: '#b84dff' }, // Venus – purple
  mercury: { p: '#e8a21a', a: '#ffd75e', n: '#ffb62e' }, // Mercury – yellow
};
const INK = '#15171d';
const GOLD = '#c9a24a';

// ---------- helpers ----------
const rn = (v) => (Math.abs(v) < 1 ? Math.round(v * 100) / 100 : Math.round(v * 10) / 10);
/** template tag: rounds every number (keeps the files small) */
const d = (s, ...v) => s.reduce((a, str, i) => a + str + (i < v.length ? (typeof v[i] === 'number' ? rn(v[i]) : v[i]) : ''), '');
const rgb = (h) => { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
const hex = (a) => `#${a.map((c) => Math.round(Math.max(0, Math.min(255, c))).toString(16).padStart(2, '0')).join('')}`;
const mix = (a, b, t) => { const A = rgb(a); const B = rgb(b); return hex(A.map((c, i) => c + (B[i] - c) * t)); };
const shade = (h, f) => (f <= 1 ? mix('#000000', h, f) : mix(h, '#ffffff', f - 1));
const op = (o) => (o < 1 ? d` opacity="${o}"` : '');
const ink = (w = 1) => d` stroke="${INK}" stroke-width="${w}" stroke-linejoin="round"`;
const P = (dd, fill, extra = '') => `<path d="${dd}" fill="${fill}"${extra}/>`;
const L = (dd, col, w, o = 1) => d`<path d="${dd}" fill="none" stroke="${col}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"${op(o)}/>`;
const E = (x, y, rx, ry, fill, extra = '') => d`<ellipse cx="${x}" cy="${y}" rx="${rx}" ry="${ry}" fill="${fill}"${extra}/>`;
const C = (x, y, r, fill, extra = '') => d`<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}"${extra}/>`;
/** union look for overlapping shapes: thick ink under, fills on top (no inner seams) */
const inked = (paths, fill, w = 1.7) => paths.map((p) => P(p, fill, ink(w))).join('') + paths.map((p) => P(p, fill)).join('');
const hairCols = (hc) => ({ base: hc, hl: shade(hc, 1.3), hs: shade(hc, 0.62) });
function star(x, y, r, fill, extra = '') {
  let s = '';
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5; const rr = i % 2 ? r * 0.42 : r;
    s += `${i ? 'L' : 'M'}${rn(x + Math.cos(a) * rr)} ${rn(y + Math.sin(a) * rr)}`;
  }
  return P(`${s}Z`, fill, extra);
}

// ---------- geometry ----------
function geom(s) {
  const f = s.female;
  const g = {
    cx: 60, w: s.faceW ?? (f ? 19.5 : 21), top: s.top ?? 30, eyeY: s.eyeY ?? 62, chin: s.chin ?? (f ? 96.5 : 98),
    jaw: s.jawW ?? (f ? 13.5 : 16), chinW: s.chinW ?? (f ? 5 : 6.5), eyeDX: s.eyeDX ?? (f ? 9.2 : 9.5), nw: s.neckW ?? (f ? 8 : 9.5),
    cheek: s.cheek ?? 1,
  };
  g.jawY = s.jawY ?? g.chin - 13;
  g.noseY = s.noseY ?? g.eyeY + 14;
  g.mouthY = s.mouthY ?? g.noseY + 9;
  return g;
}
function headPath(g) {
  const { cx, w, top, eyeY, chin, jaw, jawY, chinW, cheek } = g;
  return d`M${cx - w} ${eyeY - 6} C${cx - w} ${top + 10} ${cx - w * 0.6} ${top} ${cx} ${top} C${cx + w * 0.6} ${top} ${cx + w} ${top + 10} ${cx + w} ${eyeY - 6} `
    + d`C${cx + w + cheek} ${eyeY + 4} ${cx + jaw + 2} ${jawY - 6} ${cx + jaw} ${jawY} C${cx + jaw - 2} ${jawY + 5} ${cx + chinW + 4} ${chin} ${cx + chinW} ${chin + 0.3} `
    + d`Q${cx} ${chin + 2} ${cx - chinW} ${chin + 0.3} C${cx - chinW - 4} ${chin} ${cx - jaw + 2} ${jawY + 5} ${cx - jaw} ${jawY} C${cx - jaw - 2} ${jawY - 6} ${cx - w - cheek} ${eyeY + 4} ${cx - w} ${eyeY - 6}Z`;
}
const rimPath = (g) => d`M${g.cx + g.w} ${g.eyeY - 6} C${g.cx + g.w + g.cheek} ${g.eyeY + 4} ${g.cx + g.jaw + 2} ${g.jawY - 6} ${g.cx + g.jaw} ${g.jawY} C${g.cx + g.jaw - 2} ${g.jawY + 5} ${g.cx + g.chinW + 4} ${g.chin} ${g.cx + g.chinW} ${g.chin + 0.3}`;
function torso(g, s) {
  const { cx, nw } = g; const B = s.broad ?? (s.female ? 0.92 : 1); const sh = s.shY ?? 124; const X = (v) => cx + v * B;
  // shoulder line follows the shoulder pads / pauldrons: flat from the neck, rounding down at the shoulder tip
  const R = d`C${X(30)} ${sh - 11} ${X(46)} ${sh - 6} ${X(52)} ${sh + 6} C${X(55)} ${sh + 12} ${X(58)} ${sh + 15} 122 ${sh + 20}`;
  return { T: d`M-2 152 L-2 ${sh + 20} C${X(-58)} ${sh + 15} ${X(-55)} ${sh + 12} ${X(-52)} ${sh + 6} C${X(-46)} ${sh - 6} ${X(-30)} ${sh - 11} ${cx - nw - 5} ${sh - 12} L${cx + nw + 5} ${sh - 12} ${R} L122 152Z`,
    rim: d`M${cx + nw + 5} ${sh - 12} ${R}`, X, sh, B };
}
function eyePts(g, s, sg) {
  const ex = g.cx + sg * g.eyeDX; const ey = g.eyeY; const W = s.eyeW ?? (s.female ? 5.2 : 5); const o = s.eyeOpen ?? 1; const t = s.eyeTilt ?? 0;
  const up = 2.9 * o; const lo = 1.9 * o; const ox = ex + sg * W; const ix = ex - sg * W;
  const upper = d`M${ix} ${ey + 0.4} C${ix + sg * W * 0.55} ${ey - up * 1.3} ${ox - sg * W * 0.45} ${ey - up * 1.25 - t * 0.5} ${ox} ${ey - t}`;
  const lower = d` C${ox - sg * W * 0.4} ${ey + lo * 1.15 - t * 0.3} ${ix + sg * W * 0.55} ${ey + lo * 1.15} ${ix} ${ey + 0.4}Z`;
  return { ex, ey, W, up, lo, ox, ix, t, upper, shape: upper + lower };
}

// ---------- defs + background ----------
function defs(g, s, c, out) {
  const { T } = torso(g, s);
  let o = `<defs><clipPath id="hc"><path d="${headPath(g)}"/></clipPath><clipPath id="bc"><path d="${T}"/></clipPath>`;
  o += `<clipPath id="eL"><path d="${eyePts(g, s, -1).shape}"/></clipPath><clipPath id="eR"><path d="${eyePts(g, s, 1).shape}"/></clipPath>`;
  o += `<linearGradient id="bg" x1="0" y1="0" x2="0.3" y2="1"><stop offset="0" stop-color="${shade(c.p, 0.66)}"/><stop offset="1" stop-color="${shade(c.p, 0.14)}"/></linearGradient>`;
  o += `<radialGradient id="gw"><stop offset="0" stop-color="${c.a}" stop-opacity="0.42"/><stop offset="1" stop-color="${c.a}" stop-opacity="0"/></radialGradient>`;
  o += `<radialGradient id="gl" cx="0.35" cy="0.35"><stop offset="0" stop-color="${shade(c.n, 1.5)}"/><stop offset="0.5" stop-color="${c.n}"/><stop offset="1" stop-color="${shade(c.n, 0.3)}"/></radialGradient>`;
  o += `<pattern id="ht" width="3" height="3" patternUnits="userSpaceOnUse"><circle cx="1.5" cy="1.5" r="0.45" fill="#fff" fill-opacity="0.07"/></pattern>`;
  o += out ?? '';
  return `${o}</defs>`;
}
const SKYLINE = [[0, 18, 22], [8, 10, 34], [18, 12, 26], [30, 8, 40], [38, 14, 20], [52, 10, 30], [62, 16, 24], [78, 9, 44], [87, 12, 28], [99, 8, 36], [107, 13, 22]];
function background(s, c) {
  let o = '<rect width="120" height="150" fill="url(#bg)"/>';
  if (s.race === 'mercury') o += C(106, 12, 34, '#ffcf7a', op(0.13)) + C(106, 12, 22, '#fff0c4', op(0.13)) + L('M70 30 q6 -3 12 0 t12 0 M64 40 q6 -3 12 0 t12 0', '#ffe2a0', 0.8, 0.18);
  if (s.race === 'earth') o += P(SKYLINE.map(([x, w, h]) => d`M${x} 124 V${124 - h} H${x + w} V124Z`).join(''), shade(c.p, 0.24), op(0.75)) + SKYLINE.map(([x, w, h], i) => (i % 2 ? d`<rect x="${x + 2}" y="${124 - h + 4}" width="1.4" height="1.4" fill="${c.a}" opacity="0.5"/>` : '')).join('');
  if (s.race === 'mars') o += P('M0 108 L12 101 L24 103 L31 94 L47 95 L52 90 L68 91 L76 99 L92 97 L99 88 L113 89 L120 95 V150 H0Z', shade(c.p, 0.22), op(0.8)) + C(22, 22, 4, '#e6d8c8', op(0.35)) + C(31, 15, 2, '#e6d8c8', op(0.3));
  if (s.race === 'venus') o += L('M-4 26 C20 16 40 34 64 22 S104 14 126 24 M-4 44 C24 36 46 50 72 40 S108 34 126 42 M-4 98 C18 90 38 104 60 96', c.a, 2.2, 0.12);
  o += C(58, 64, 54, 'url(#gw)');
  return o;
}
function frame(c) {
  return d`<rect x="0.75" y="0.75" width="118.5" height="148.5" fill="none" stroke="${c.n}" stroke-opacity="0.6" stroke-width="1.5"/>`
    + L('M3 14 V3 H14 M106 3 H117 V14 M3 136 V147 H14 M106 147 H117 V136', '#d8e0ea', 1.2, 0.55)
    + '<rect width="120" height="150" fill="url(#ht)"/>';
}

// ---------- face ----------
function neck(g, s, sk) {
  const { cx, jawY, chin, nw } = g;
  let o = P(d`M${cx - nw} ${jawY - 4} C${cx - nw} ${jawY + 10} ${cx - nw - 1} 112 ${cx - nw - 3} 119 L${cx + nw + 3} 119 C${cx + nw + 1} 112 ${cx + nw} ${jawY + 10} ${cx + nw} ${jawY - 4}Z`, sk.base);
  o += P(d`M${cx - nw} ${jawY - 4} L${cx + nw} ${jawY - 4} L${cx + nw} ${chin + 2} Q${cx} ${chin + 9} ${cx - nw} ${chin + 2}Z`, sk.sh, op(0.85));
  o += P(d`M${cx + nw * 0.3} ${chin + 6} L${cx + nw} ${chin + 2} L${cx + nw + 3} 119 L${cx + nw * 0.5} 119Z`, sk.sh, op(0.6));
  o += L(d`M${cx - nw} ${jawY - 2} C${cx - nw} ${jawY + 10} ${cx - nw - 1} 112 ${cx - nw - 3} 119 M${cx + nw} ${jawY - 2} C${cx + nw} ${jawY + 10} ${cx + nw + 1} 112 ${cx + nw + 3} 119`, INK, 1);
  o += L(d`M${cx - nw + 2} ${chin + 6} Q${cx - 4} 112 ${cx - 2} 117`, sk.line, 0.7, 0.35);
  if (!s.female) o += L(d`M${cx - 0.5} ${chin + 9} q1.2 2 0 4`, sk.line, 0.8, 0.5);
  if ((s.age ?? 0) > 0.6) o += L(d`M${cx - nw + 2} ${chin + 11} q${nw - 2} 3 ${2 * nw - 4} 0 M${cx - nw + 3} ${chin + 15} q${nw - 3} 2.5 ${2 * nw - 6} 0`, sk.line, 0.7, 0.5);
  return o;
}
function ears(g, s, sk) {
  let o = '';
  if (s.hood) return o; // covered by the hood
  for (const sg of [-1, 1]) {
    const x = g.cx + sg * (g.w + 0.8); const y = g.eyeY + 4;
    o += E(x, y, 3.4, 6.4, sg > 0 ? sk.sh : sk.base, ink(0.9));
    o += L(d`M${x - sg * 0.4} ${y - 3.6} q${sg * 1.9} 1.6 ${sg * 0.5} 5.4`, sk.line, 0.8, 0.7);
    if (s.earring && sg < 0) o += C(x - 0.5, y + 6.8, 1.1, GOLD, ink(0.4));
  }
  return o;
}
function head(g, s, sk) {
  const { cx, w, top, eyeY, chin, jaw, jawY, noseY, mouthY } = g;
  let o = P(headPath(g), sk.base);
  o += '<g clip-path="url(#hc)">';
  o += E(cx - 6, top + 15, w * 0.62, s.bald ? 13 : 9, sk.hl, op(s.bald ? 0.7 : 0.5));
  o += E(cx - w * 0.52, eyeY + 9, 5, 4, sk.hl, op(0.35));
  o += P(d`M${cx + w + 6} ${top - 6} L${cx + w * 0.42} ${top - 6} C${cx + w * 0.8} ${eyeY - 16} ${cx + w * 0.58} ${eyeY - 3} ${cx + w * 0.7} ${eyeY + 6} C${cx + w * 0.82} ${jawY - 8} ${cx + jaw * 0.55} ${jawY + 3} ${cx + 1} ${chin + 3} L${cx + w + 6} ${chin + 6}Z`, sk.sh, op(0.72));
  o += L(d`M${cx - w + 2} ${eyeY + 11} Q${cx - w + 4} ${jawY - 6} ${cx - jaw + 4} ${jawY}`, sk.sh, 2.6, s.hollow ? 0.7 : 0.25);
  if (s.hollow) o += L(d`M${cx + w - 2} ${eyeY + 11} Q${cx + w - 4} ${jawY - 6} ${cx + jaw - 4} ${jawY}`, sk.deep, 2.4, 0.4);
  for (const sg of [-1, 1]) o += E(cx + sg * g.eyeDX, eyeY - 1.5, 7, 4.6, sk.sh, op(sg > 0 ? 0.6 : 0.38));
  o += E(cx + 1, noseY + 4.6, 4.2, 1.6, sk.sh, op(0.5)) + E(cx + 0.5, mouthY + 5.2, 4, 1.6, sk.sh, op(0.5)) + E(cx - 1, chin - 4, 4, 2.2, sk.hl, op(0.3));
  if (s.blush) o += E(cx - 12, eyeY + 11, 4.5, 2.6, '#e0786a', op(0.22)) + E(cx + 12, eyeY + 11, 4.5, 2.6, '#e0786a', op(0.18));
  if (s.hood || s.capShade) o += P(d`M${cx - w - 4} ${top - 4} H${cx + w + 4} V${eyeY - (s.hood ? 0 : 6)} C${cx + w * 0.5} ${top + (s.hood ? 18 : 14)} ${cx - w * 0.5} ${top + (s.hood ? 18 : 14)} ${cx - w - 4} ${eyeY - (s.hood ? 0 : 6)}Z`, '#000', op(0.3));
  if (s.hood) o += P(d`M${cx - w - 4} ${eyeY - 8} C${cx - w + 4} ${eyeY + 4} ${cx - w + 3} ${jawY} ${cx - jaw} ${jawY + 6} H${cx - w - 4}Z M${cx + w + 4} ${eyeY - 8} C${cx + w - 4} ${eyeY + 4} ${cx + w - 3} ${jawY} ${cx + jaw} ${jawY + 6} H${cx + w + 4}Z`, '#000', op(0.25));
  o += '</g>';
  return o;
}
function eye(g, s, sg, sk) {
  const e = eyePts(g, s, sg); const ir = s.irisR ?? 2.3; const x = e.ex + (s.look ?? 0); const y = e.ey - 0.3;
  let o = P(e.shape, '#eee8df');
  o += d`<g clip-path="url(#${sg < 0 ? 'eL' : 'eR'})">` + C(x, y, ir, s.iris, d` stroke="${shade(s.iris, 0.5)}" stroke-width="0.6"`) + C(x, y, ir * 0.45, '#0b0b0f')
    + d`<rect x="${e.ex - 8}" y="${e.ey - e.up * 1.4}" width="16" height="${e.up * 0.8}" fill="#000" opacity="0.25"/></g>`;
  o += C(x - 0.8, y - 0.8, 0.65, '#fff');
  o += L(d`M${e.ix + sg * 0.8} ${e.ey - 1.6} C${e.ix + sg * e.W * 0.6} ${e.ey - e.up * 1.3 - 2.4} ${e.ox - sg * e.W * 0.5} ${e.ey - e.up * 1.25 - e.t * 0.5 - 2.2} ${e.ox + sg * 0.2} ${e.ey - e.t - 1.6}`, sk.line, 0.7, 0.55);
  if (s.heavyLid) o += P(d`${e.upper} C${e.ox - sg * e.W * 0.45} ${e.ey - e.up * 0.6} ${e.ix + sg * e.W * 0.55} ${e.ey - e.up * 0.7} ${e.ix} ${e.ey + 0.4}Z`, sk.sh);
  o += L(e.upper, INK, s.female ? 1.5 : 1.25);
  if (s.female) o += L(d`M${e.ox} ${e.ey - e.t} l${sg * 1.7} ${-1.2}`, INK, 1.1);
  o += L(d`M${e.ox - sg * 0.5} ${e.ey - e.t + 0.6} Q${e.ex} ${e.ey + e.lo * 1.25} ${e.ix + sg * 0.8} ${e.ey + 0.8}`, sk.line, 0.6, 0.6);
  if (s.bags || (s.age ?? 0) >= 0.5) o += L(d`M${e.ox - sg * 1.2} ${e.ey + 2.4} Q${e.ex} ${e.ey + 4.8} ${e.ix + sg * 0.6} ${e.ey + 2.6}`, sk.line, 0.7, 0.45);
  return o;
}
function brow(g, s, sg) {
  const by = g.eyeY - 6.8 - (s.browH ?? 0); const th = s.browTh ?? (s.female ? 1.5 : 2.1); const arch = s.browArch ?? (s.female ? 2 : 1.2);
  const ix = g.cx + sg * (g.eyeDX - 6); const ox = g.cx + sg * (g.eyeDX + 6.5); const mx = g.cx + sg * (g.eyeDX + 1.5);
  const iy = by + (s.browIn ?? 0.5); const oy = by + (s.browOut ?? 0) + 1.2; const my = by - arch;
  const col = s.browC ?? shade(s.hc ?? '#2a2420', 0.85);
  return P(d`M${ix} ${iy} Q${mx} ${my - th * 0.3} ${ox} ${oy} Q${mx} ${my + th * 0.7} ${ix} ${iy + th}Z`, col, s.bushy ? ink(0.4) : '');
}
function nose(g, s, sk) {
  const { cx, eyeY, noseY } = g; const nw = s.noseW ?? (s.female ? 3.4 : 4);
  let o = L(d`M${cx + 2} ${eyeY + 1} C${cx + 3} ${eyeY + 6} ${cx + 3.6} ${noseY - 6} ${cx + nw * 0.7} ${noseY - 1}`, sk.sh, 1.6, 0.8);
  if (s.hook) o += L(d`M${cx + 1} ${eyeY + 4} q2.8 3 1.4 7.5`, INK, 0.9, 0.7);
  o += L(d`M${cx - 1.5} ${eyeY + 3} L${cx - 1.8} ${noseY - 3}`, sk.hl, 1.1, 0.7);
  o += P(d`M${cx - nw} ${noseY + 1.2} Q${cx} ${noseY + 5} ${cx + nw} ${noseY + 1.2} Q${cx} ${noseY + 2.8} ${cx - nw} ${noseY + 1.2}Z`, sk.sh, op(0.8));
  o += L(d`M${cx - nw - 0.4} ${noseY - 1.6} Q${cx - nw - 1.4} ${noseY + 1.6} ${cx - nw + 1.4} ${noseY + 2} M${cx + nw + 0.4} ${noseY - 1.6} Q${cx + nw + 1.4} ${noseY + 1.6} ${cx + nw - 1.4} ${noseY + 2}`, INK, 0.9, 0.75);
  o += E(cx - 2, noseY + 2.1, 1.1, 0.55, sk.deep) + E(cx + 2, noseY + 2.1, 1.1, 0.55, sk.deep) + E(cx - 0.6, noseY - 0.6, 1.3, 0.9, sk.hl, op(0.7));
  return o;
}
function mouth(g, s, sk) {
  const { cx, mouthY: my } = g; const mw = s.mouthW ?? (s.female ? 5.8 : 6.2); const ex = s.mouth ?? 'flat';
  const lip = s.lipC ?? mix(sk.base, '#9a3c3c', s.female ? 0.4 : 0.2);
  if (ex === 'open') {
    const oh = s.openH ?? 3.2;
    let o = P(d`M${cx - mw} ${my} Q${cx} ${my - 1.8} ${cx + mw} ${my} Q${cx} ${my + oh * 1.7} ${cx - mw} ${my}Z`, '#2a1214', ink(0.9));
    o += P(d`M${cx - mw * 0.72} ${my - 0.5} Q${cx} ${my - 1.3} ${cx + mw * 0.72} ${my - 0.5} L${cx + mw * 0.6} ${my + 0.7} Q${cx} ${my + 0.2} ${cx - mw * 0.6} ${my + 0.7}Z`, '#e6dfd4');
    o += P(d`M${cx - mw} ${my} Q${cx - mw * 0.4} ${my - 2.6} ${cx} ${my - 2} Q${cx + mw * 0.4} ${my - 2.6} ${cx + mw} ${my} Q${cx} ${my - 1.5} ${cx - mw} ${my}Z`, shade(lip, 0.82));
    o += P(d`M${cx - mw * 0.8} ${my + oh * 0.9} Q${cx} ${my + oh * 1.75 + 1.8} ${cx + mw * 0.8} ${my + oh * 0.9} Q${cx} ${my + oh * 1.6} ${cx - mw * 0.8} ${my + oh * 0.9}Z`, lip);
    return o;
  }
  let cL = 0; let cR = 0; let mid = 0.6;
  if (ex === 'smile') { cL = -1.8; cR = -1.8; mid = 1.3; }
  if (ex === 'soft') { cL = -0.8; cR = -0.8; mid = 0.8; }
  if (ex === 'smirk') { cL = 0.3; cR = -1.9; mid = 0.6; }
  if (ex === 'frown') { cL = 1.5; cR = 1.5; mid = 0; }
  if (ex === 'grim') { cL = 0.8; cR = 0.8; mid = 0.1; }
  const lu = s.lipU ?? (s.female ? 1.7 : 1.4); const ll = s.lipL ?? (s.female ? 2.2 : 1.8);
  let o = P(d`M${cx - mw} ${my + cL} Q${cx - mw * 0.45} ${my - lu - 0.3} ${cx - 1.2} ${my - lu} Q${cx} ${my - lu + 0.7} ${cx + 1.2} ${my - lu} Q${cx + mw * 0.45} ${my - lu - 0.3} ${cx + mw} ${my + cR} Q${cx} ${my + mid} ${cx - mw} ${my + cL}Z`, shade(lip, 0.8));
  o += P(d`M${cx - mw * 0.85} ${my + cL * 0.8 + 0.3} Q${cx} ${my + mid + ll * 2.1} ${cx + mw * 0.85} ${my + cR * 0.8 + 0.3} Q${cx} ${my + mid + 0.2} ${cx - mw * 0.85} ${my + cL * 0.8 + 0.3}Z`, lip);
  o += E(cx - 1, my + mid + ll * 0.85, mw * 0.3, 0.5, '#fff', op(0.3));
  o += L(d`M${cx - mw - 0.3} ${my + cL} Q${cx} ${my + mid} ${cx + mw + 0.3} ${my + cR}`, INK, 1, 0.85);
  if (cL < -1) o += L(d`M${cx - mw - 1.2} ${my + cL - 0.8} q-0.6 1.4 0.4 2.4`, sk.line, 0.7, 0.6);
  if (cR < -1) o += L(d`M${cx + mw + 1.2} ${my + cR - 0.8} q0.6 1.4 -0.4 2.4`, sk.line, 0.7, 0.6);
  if (ex === 'frown' || ex === 'grim') o += L(d`M${cx - mw - 0.8} ${my + cL + 0.6} l-0.8 2 M${cx + mw + 0.8} ${my + cR + 0.6} l0.8 2`, sk.line, 0.7, 0.55);
  return o;
}
function ageLines(g, s, sk) {
  const a = s.age ?? 0; if (a < 0.3) return '';
  const { cx, eyeY, noseY, mouthY, top, chin } = g; const o1 = Math.min(0.8, (a - 0.15) * 1.1);
  let o = L(d`M${cx - 5.5} ${noseY} Q${cx - 9.5} ${noseY + 5} ${cx - 8.5} ${mouthY + 3} M${cx + 5.5} ${noseY} Q${cx + 9.5} ${noseY + 5} ${cx + 8.5} ${mouthY + 3}`, s.skinLine ?? sk.line, 0.8, o1);
  if (a >= 0.45) o += L(d`M${cx - 10} ${top + 16} Q${cx} ${top + 14} ${cx + 10} ${top + 16} M${cx - 8} ${top + 20} Q${cx} ${top + 18.5} ${cx + 8} ${top + 20} M${cx - 1.5} ${eyeY - 8} l0.4 3 M${cx + 1.5} ${eyeY - 8} l-0.4 3`, sk.line, 0.7, o1 * 0.8);
  if (a >= 0.6) o += L(d`M${cx - 15.5} ${eyeY - 1} l-3 -1.6 M${cx - 15.5} ${eyeY + 1.5} l-3 0.8 M${cx + 15.5} ${eyeY - 1} l3 -1.6 M${cx + 15.5} ${eyeY + 1.5} l3 0.8 M${cx - 8} ${mouthY + 4} q-0.5 3 -2 5 M${cx + 8} ${mouthY + 4} q0.5 3 2 5`, sk.line, 0.7, o1);
  if (a >= 0.8) o += L(d`M${cx - 11} ${top + 24} Q${cx} ${top + 22.5} ${cx + 11} ${top + 24} M${cx - 16} ${eyeY + 8} q2 3 1.5 6 M${cx + 16} ${eyeY + 8} q-2 3 -1.5 6 M${cx - 4} ${chin - 3} q4 1.5 8 0`, sk.line, 0.7, o1);
  return o;
}
function scars(g, s, sk) {
  let o = '';
  for (const [x1, y1, x2, y2] of s.scars ?? []) {
    const ax = g.cx + x1; const ay = g.eyeY + y1; const bx = g.cx + x2; const by = g.eyeY + y2;
    const len = Math.hypot(bx - ax, by - ay); const nx = -(by - ay) / len; const ny = (bx - ax) / len;
    o += L(d`M${ax} ${ay} L${bx} ${by}`, mix(sk.base, '#f0c0b0', 0.55), 1.8, 0.95) + L(d`M${ax} ${ay} L${bx} ${by}`, sk.deep, 0.5, 0.7);
    for (let i = 1; i <= 3; i++) { const t = i / 4; const px = ax + (bx - ax) * t; const py = ay + (by - ay) * t; o += L(d`M${px - nx * 1.3} ${py - ny * 1.3} L${px + nx * 1.3} ${py + ny * 1.3}`, sk.deep, 0.5, 0.6); }
  }
  return o;
}
function marks(g, s, sk, c) {
  const { cx, eyeY, noseY, mouthY, jaw, jawY, chin, w, top } = g; const m = s.marks ?? []; let o = '';
  if (m.includes('freckles')) for (const [x, y] of [[-12, 9], [-9, 11], [-14, 12], [-6, 10], [6, 10], [10, 11], [13, 9], [8, 13], [-2, 8], [2, 8.5]]) o += C(cx + x, eyeY + y, 0.45, sk.deep, op(0.55));
  if (m.includes('soot')) o += E(cx - 13, eyeY + 12, 4, 2, '#2a2420', op(0.3)) + E(cx + 9, top + 14, 5, 1.6, '#2a2420', op(0.25)) + E(cx + 5, chin - 3, 3, 1.4, '#2a2420', op(0.25));
  if (m.includes('dust')) o += E(cx - 13, eyeY + 10, 5, 3, '#8a4a2a', op(0.22)) + E(cx + 12, top + 15, 6, 2, '#8a4a2a', op(0.18)) + E(cx + 9, chin - 5, 4, 2, '#8a4a2a', op(0.2))
    + [[-16, 14], [-11, 15], [-14, 18], [10, 13], [14, 16], [6, 18], [-4, -14], [3, -16]].map(([x, y]) => C(cx + x, eyeY + y, 0.5, '#6a3a20', op(0.5))).join('');
  if (m.includes('sunburn')) o += E(cx - 11, eyeY + 9, 4.5, 2.4, '#d0583a', op(0.2)) + E(cx + 11, eyeY + 9, 4.5, 2.4, '#d0583a', op(0.16)) + E(cx, noseY - 2, 2.4, 3.2, '#d0583a', op(0.18));
  if (m.includes('dirt')) o += E(cx + 12, eyeY + 13, 3.5, 2, '#6a4a30', op(0.35)) + E(cx - 6, top + 16, 3, 1.2, '#6a4a30', op(0.25));
  if (m.includes('tattoo')) { const t = shade(c.a, 0.55); o += L(d`M${cx - 15} ${eyeY + 6} l3 3 l-3 3 M${cx - 12} ${eyeY + 6} l3 3 l-3 3 M${cx - 1} ${top + 14} v6 M${cx - 3} ${top + 16} h4`, t, 1.1, 0.85); }
  if (m.includes('warpaint')) o += P(d`M${cx - w} ${eyeY - 4} L${cx + w} ${eyeY - 5} L${cx + w} ${eyeY + 2} L${cx - w} ${eyeY + 3}Z`, '#a3352a', op(0.38));
  if (m.includes('facepaint')) o += L(d`M${cx - 16} ${eyeY + 8} l7 -1 M${cx - 16} ${eyeY + 11} l7 -1`, '#1a1e18', 1.6, 0.7);
  if (m.includes('burn')) o += P(d`M${cx + jaw - 6} ${jawY - 10} C${cx + jaw + 2} ${jawY - 8} ${cx + jaw + 3} ${jawY + 4} ${cx + jaw - 2} ${jawY + 10} C${cx + jaw - 6} ${jawY + 6} ${cx + jaw - 10} ${jawY - 2} ${cx + jaw - 6} ${jawY - 10}Z`, '#c87a6a', op(0.45)) + L(d`M${cx + jaw - 5} ${jawY - 6} q2 4 0 9`, '#8a4a40', 0.6, 0.6);
  if (m.includes('cleft')) o += L(d`M${cx} ${chin - 4} v2.5`, sk.line, 0.8, 0.6);
  if (m.includes('doubleChin')) o += L(d`M${cx - 9} ${chin + 3} Q${cx} ${chin + 8} ${cx + 9} ${chin + 3}`, sk.line, 0.9, 0.6);
  if (m.includes('mole')) o += C(cx + 8, mouthY - 3, 0.7, sk.deep);
  return o;
}
function beard(g, s, sk) {
  const { cx, w, eyeY, chin, jaw, jawY, chinW, mouthY, noseY } = g; const bc = s.beardC ?? s.hc; const H = hairCols(bc);
  const region = (ext, o2) => P(d`M${cx - w + 0.3} ${eyeY + 1} C${cx - w} ${jawY - 4} ${cx - jaw - 1} ${jawY + 1} ${cx - chinW - 2} ${chin + ext * 0.6} Q${cx} ${chin + ext + 2} ${cx + chinW + 2} ${chin + ext * 0.6} C${cx + jaw + 1} ${jawY + 1} ${cx + w} ${jawY - 4} ${cx + w - 0.3} ${eyeY + 1} L${cx + w - 3} ${eyeY + 3} C${cx + w - 4} ${noseY + 4} ${cx + 8} ${mouthY - 4} ${cx + 3} ${mouthY - 3.4} L${cx} ${mouthY - 3.8} L${cx - 3} ${mouthY - 3.4} C${cx - 8} ${mouthY - 4} ${cx - w + 4} ${noseY + 4} ${cx - w + 3} ${eyeY + 3}Z`, bc, o2 === 1 ? ink(0.9) : op(o2));
  const stache = (th) => P(d`M${cx - 8.5} ${mouthY + 1} Q${cx - 7} ${mouthY - 4} ${cx} ${mouthY - 3.6} Q${cx + 7} ${mouthY - 4} ${cx + 8.5} ${mouthY + 1} Q${cx + 5} ${mouthY - 1.6 + th * 0.2} ${cx} ${mouthY - 1.3} Q${cx - 5} ${mouthY - 1.6 + th * 0.2} ${cx - 8.5} ${mouthY + 1}Z`, bc, ink(0.7));
  const strands = (ext) => L(d`M${cx - 10} ${jawY} q1 5 3 ${ext * 0.6 + 5} M${cx - 4} ${chin} q0 ${ext * 0.5} 1 ${ext * 0.9} M${cx + 4} ${chin} q0 ${ext * 0.5} -1 ${ext * 0.9} M${cx + 10} ${jawY} q-1 5 -3 ${ext * 0.6 + 5}`, H.hs, 0.8, 0.8)
    + L(d`M${cx - 12} ${jawY - 4} q1 4 2.5 7 M${cx - 6} ${chin - 2} q0 3 0.6 6`, H.hl, 0.7, 0.6);
  switch (s.beard) {
    case 'stubble': return { under: region(-1, 0.3) + P(d`M${cx - 7} ${mouthY - 2.2} Q${cx} ${mouthY - 4.4} ${cx + 7} ${mouthY - 2.2} Q${cx} ${mouthY - 2.8} ${cx - 7} ${mouthY - 2.2}Z`, bc, op(0.3)), over: '' };
    case 'mustache': return { under: '', over: stache(1.5) + L(d`M${cx - 5} ${mouthY - 3} l1 1.6 M${cx + 5} ${mouthY - 3} l-1 1.6`, H.hl, 0.6, 0.6) };
    case 'goatee': return { under: P(d`M${cx - 6} ${mouthY + 3.2} Q${cx} ${mouthY + 5.5} ${cx + 6} ${mouthY + 3.2} L${cx + 4.5} ${chin + 2} Q${cx} ${chin + 5} ${cx - 4.5} ${chin + 2}Z`, bc, ink(0.7)), over: P(d`M${cx - 7.5} ${mouthY + 0.5} Q${cx - 6} ${mouthY - 3.4} ${cx} ${mouthY - 3} Q${cx + 6} ${mouthY - 3.4} ${cx + 7.5} ${mouthY + 0.5} Q${cx + 4} ${mouthY - 1.6} ${cx} ${mouthY - 1.6} Q${cx - 4} ${mouthY - 1.6} ${cx - 7.5} ${mouthY + 0.5}Z`, bc, ink(0.6)) };
    case 'beardShort': return { under: region(1, 0.85), over: stache(1) };
    case 'beardNeat': return { under: region(3, 1) + strands(2), over: stache(1.2) };
    case 'beardFull': return { under: region(18, 1) + strands(18), over: stache(2) };
    case 'beardBraided': {
      let br = '';
      for (let i = 0; i < 4; i++) br += E(cx, chin + 14 + i * 5.2, 3.6 - i * 0.4, 3.2, i % 2 ? H.hs : bc, ink(0.8));
      br += d`<rect x="${cx - 3}" y="${chin + 33}" width="6" height="2.4" fill="${GOLD}"${ink(0.6)}/>` + L(d`M${cx - 1.5} ${chin + 35.5} l-0.6 4 M${cx + 1.5} ${chin + 35.5} l0.6 4`, bc, 1.2);
      return { under: region(10, 1) + strands(10) + br, over: stache(1.6) };
    }
    default: return { under: '', over: '' };
  }
}

// ---------- hair ----------
function crown(g, vol, hl, sideY) {
  const { cx, w, top } = g;
  return d`M${cx - w - 1} ${sideY} C${cx - w - 2 - vol} ${top + 2 - vol} ${cx - w * 0.55} ${top - 4 - vol} ${cx} ${top - 4 - vol} C${cx + w * 0.55} ${top - 4 - vol} ${cx + w + 2 + vol} ${top + 2 - vol} ${cx + w + 1} ${sideY} `
    + d`C${cx + w - 1} ${hl + 2} ${cx + w * 0.55} ${hl} ${cx} ${hl} C${cx - w * 0.55} ${hl} ${cx - w + 1} ${hl + 2} ${cx - w - 1} ${sideY}Z`;
}
const sideburns = (g, len) => [d`M${g.cx - g.w - 1} ${g.eyeY - 7} L${g.cx - g.w + 2.4} ${g.eyeY - 7} L${g.cx - g.w + 1.8} ${g.eyeY + len} L${g.cx - g.w - 0.4} ${g.eyeY + len}Z`,
  d`M${g.cx + g.w + 1} ${g.eyeY - 7} L${g.cx + g.w - 2.4} ${g.eyeY - 7} L${g.cx + g.w - 1.8} ${g.eyeY + len} L${g.cx + g.w + 0.4} ${g.eyeY + len}Z`];
const HAIR = {
  none: () => ({}),
  tousled(g, s) {
    const { cx, w, top, eyeY } = g; const H = hairCols(s.hc);
    const fringe = d`M${cx - w - 1} ${top + 8} L${cx - w + 2} ${top + 19} L${cx - 13} ${top + 12} L${cx - 9} ${top + 20} L${cx - 4} ${top + 12} L${cx + 1} ${top + 19} L${cx + 5} ${top + 11} L${cx + 12} ${top + 17} L${cx + 13} ${top + 10} L${cx + w + 1} ${top + 14} L${cx + w + 2} ${top + 3} L${cx - w} ${top + 2}Z`;
    const tufts = d`M${cx - 12} ${top - 3} l-2 -6 l5 3 l2 -5 l3 5 l4 -4 l1 5 l5 -2 l-2 5Z`;
    return { front: inked([crown(g, 3, top + 12, eyeY - 5), fringe, tufts, ...sideburns(g, 3)], H.base)
      + L(d`M${cx - 10} ${top - 2} q3 4 2.5 8 M${cx + 2} ${top - 4} q3 4 2 8 M${cx + 12} ${top - 1} q2 3 1 6 M${cx - 16} ${top + 4} q2 3 1 6`, H.hl, 0.8, 0.45)
      + L(d`M${cx - 6} ${top + 1} q2 5 1 10 M${cx + 7} ${top} q2 5 0 9`, H.hs, 0.8, 0.8) };
  },
  ponytail(g, s, c) {
    const { cx, w, top, eyeY } = g; const H = hairCols(s.hc);
    const right = d`M${cx - 5} ${top - 3} C${cx + 6} ${top - 4} ${cx + w + 3} ${top + 4} ${cx + w + 1.5} ${eyeY - 4} C${cx + w + 2} ${eyeY + 4} ${cx + w + 1} ${eyeY + 10} ${cx + w - 1} ${eyeY + 15} C${cx + w - 3} ${eyeY + 4} ${cx + w - 3} ${top + 16} ${cx + 6} ${top + 12} C${cx + 1} ${top + 10} ${cx - 3} ${top + 8} ${cx - 5} ${top + 4}Z`;
    const left = d`M${cx - 5} ${top - 3} C${cx - 12} ${top - 3} ${cx - w - 3} ${top + 4} ${cx - w - 1} ${eyeY - 4} L${cx - w + 1} ${eyeY + 1} C${cx - w + 1} ${top + 16} ${cx - 12} ${top + 12} ${cx - 5} ${top + 6}Z`;
    const tail = d`M${cx + w - 6} ${top + 3} C${cx + w + 14} ${top + 1} ${cx + w + 18} ${eyeY + 22} ${cx + w + 9} ${eyeY + 50} C${cx + w + 6} ${eyeY + 36} ${cx + w + 7} ${eyeY + 12} ${cx + w - 2} ${top + 14}Z`;
    return { back: inked([tail], H.base) + L(d`M${cx + w + 6} ${top + 10} q8 14 4 34`, H.hl, 0.9, 0.6) + E(cx + w + 3, top + 7, 2.4, 3.4, s.tie ?? c.a, ink(0.6)),
      front: inked([crown(g, 1.5, top + 12, eyeY - 5), right, left], H.base)
        + L(d`M${cx - 4} ${top - 1} C${cx + 6} ${top} ${cx + w} ${top + 6} ${cx + w} ${eyeY - 2} M${cx - 6} ${top} C${cx - 12} ${top + 2} ${cx - w} ${top + 6} ${cx - w} ${top + 14}`, H.hl, 0.9, 0.7) };
  },
  bun(g, s) {
    const { cx, w, top, eyeY } = g; const H = hairCols(s.hc);
    return { back: inked([d`M${cx - 6} ${top - 2} C${cx - 7} ${top - 14} ${cx + 15} ${top - 15} ${cx + 13} ${top - 2}Z`], H.base) + L(d`M${cx - 2} ${top - 9} q6 -4 11 1`, H.hl, 0.8, 0.7),
      front: inked([crown(g, 0.5, top + 10, eyeY - 6)], H.base)
        + P(d`M${cx - w + 1} ${top + 9} C${cx - w + 2} ${top + 2} ${cx - 10} ${top - 3} ${cx - 3} ${top - 4} C${cx - 8} ${top + 1} ${cx - 12} ${top + 6} ${cx - 13} ${top + 11}Z`, s.streak ?? H.hl, op(0.9))
        + L(d`M${cx - 6} ${top + 10} C${cx - 6} ${top + 3} ${cx - 2} ${top - 2} ${cx + 4} ${top - 4} M${cx + 6} ${top + 10} C${cx + 8} ${top + 3} ${cx + 12} ${top} ${cx + 15} ${top} M${cx + 14} ${top + 12} q4 -6 6 -9`, H.hs, 0.8, 0.7)
        + L(d`M${cx - w + 2} ${top + 11} C${cx - w - 2} ${eyeY - 2} ${cx - w + 2} ${eyeY + 8} ${cx - w - 1} ${eyeY + 17}`, s.streak ?? H.hl, 1.4, 0.9) };
  },
  shaved(g, s) { return { front: P(crown(g, -1.5, g.top + 12, g.eyeY - 3), s.hc, op(0.42)) }; },
  buzz(g, s) { return { front: P(crown(g, 0, g.top + 12, g.eyeY - 4), s.hc, op(0.7)) + L(d`M${g.cx - 8} ${g.top - 1} q8 -3 16 0`, shade(s.hc, 1.5), 0.8, 0.4) }; },
  sidePart(g, s) {
    const { cx, w, top, eyeY } = g; const H = hairCols(s.hc);
    const sweep = d`M${cx - 8} ${top - 5} C${cx + 6} ${top - 9} ${cx + w + 5} ${top} ${cx + w + 1} ${eyeY - 5} L${cx + w - 1} ${top + 15} C${cx + w - 6} ${top + 9} ${cx + 4} ${top + 8} ${cx - 2} ${top + 12} C${cx - 5} ${top + 10} ${cx - 7} ${top + 6} ${cx - 8} ${top + 3}Z`;
    return { front: inked([crown(g, 2.5, top + 12, eyeY - 5), sweep, ...sideburns(g, 1)], H.base)
      + L(d`M${cx - 8} ${top - 4} L${cx - 8.5} ${top + 5}`, H.hs, 1, 0.9)
      + L(d`M${cx - 4} ${top - 5} C${cx + 6} ${top - 6} ${cx + 14} ${top - 2} ${cx + 18} ${top + 6} M${cx - 2} ${top} C${cx + 6} ${top - 1} ${cx + 12} ${top + 3} ${cx + 15} ${top + 9} M${cx - 11} ${top - 3} q-6 3 -8 10`, H.hl, 0.8, 0.75)
      + L(d`M${cx - 6} ${top - 2} C${cx + 4} ${top - 3} ${cx + 12} ${top + 1} ${cx + 17} ${top + 10} M${cx} ${top + 4} C${cx + 6} ${top + 3} ${cx + 11} ${top + 6} ${cx + 13} ${top + 11} M${cx - 13} ${top + 1} q-4 4 -5 10 M${cx + w - 2} ${top + 6} q2 5 1 9`, H.hs, 0.7, 0.8) };
  },
  slick(g, s) {
    const { cx, w, top, eyeY } = g; const H = hairCols(s.hc);
    const cap = d`M${cx - w - 1} ${eyeY - 8} C${cx - w - 2} ${top + 1} ${cx - w * 0.55} ${top - 4} ${cx} ${top - 4} C${cx + w * 0.55} ${top - 4} ${cx + w + 2} ${top + 1} ${cx + w + 1} ${eyeY - 8} C${cx + w - 1} ${top + 12} ${cx + 14} ${top + 6} ${cx + 8} ${top + 7} Q${cx + 3} ${top + 8} ${cx} ${top + 12} Q${cx - 3} ${top + 8} ${cx - 8} ${top + 7} C${cx - 14} ${top + 6} ${cx - w + 1} ${top + 12} ${cx - w - 1} ${eyeY - 8}Z`;
    return { front: inked([cap, ...sideburns(g, -1)], H.base)
      + L(d`M${cx - 6} ${top + 7} C${cx - 7} ${top} ${cx - 5} ${top - 2} ${cx - 3} ${top - 3} M${cx + 4} ${top + 7} C${cx + 5} ${top} ${cx + 6} ${top - 2} ${cx + 8} ${top - 3} M${cx - 13} ${top + 9} C${cx - 15} ${top + 3} ${cx - 13} ${top} ${cx - 10} ${top - 2} M${cx + 12} ${top + 9} C${cx + 15} ${top + 3} ${cx + 14} ${top} ${cx + 12} ${top - 2}`, H.hs, 0.8, 0.8)
      + L(d`M${cx - 1} ${top + 9} C${cx - 2} ${top + 2} ${cx} ${top - 1} ${cx + 2} ${top - 3}`, H.hl, 1, 0.8) };
  },
  crew(g, s) {
    const { cx, w, top, eyeY } = g; const H = hairCols(s.hc);
    const cap = d`M${cx - w - 1} ${eyeY - 5} L${cx - w - 1.5} ${top + 3} Q${cx - w} ${top - 3} ${cx - w + 7} ${top - 3.5} L${cx + w - 7} ${top - 3.5} Q${cx + w} ${top - 3} ${cx + w + 1.5} ${top + 3} L${cx + w + 1} ${eyeY - 5} C${cx + w - 1} ${top + 12} ${cx + w * 0.5} ${top + 10} ${cx} ${top + 10.5} C${cx - w * 0.5} ${top + 10} ${cx - w + 1} ${top + 12} ${cx - w - 1} ${eyeY - 5}Z`;
    let tex = ''; for (let i = -3; i <= 3; i++) tex += d`M${cx + i * 5} ${top - 2.5} l0.5 3 `;
    return { front: inked([cap], H.base) + L(tex, H.hl, 0.8, 0.7) + L(d`M${cx - w + 2} ${top + 3} H${cx + w - 2}`, H.hs, 0.7, 0.5) };
  },
  bob(g, s) {
    const { cx, w, top, eyeY, jawY } = g; const H = hairCols(s.hc);
    const back = d`M${cx - w - 3} ${eyeY - 4} C${cx - w - 6} ${top - 2} ${cx - w * 0.5} ${top - 7} ${cx} ${top - 7} C${cx + w * 0.5} ${top - 7} ${cx + w + 6} ${top - 2} ${cx + w + 3} ${eyeY - 4} C${cx + w + 5} ${eyeY + 12} ${cx + w + 5} ${jawY} ${cx + w + 3} ${jawY + 5} L${cx - w - 3} ${jawY + 5} C${cx - w - 5} ${jawY} ${cx - w - 5} ${eyeY + 12} ${cx - w - 3} ${eyeY - 4}Z`;
    const front = d`M${cx + w + 3} ${jawY + 5} C${cx + w + 5} ${eyeY + 10} ${cx + w + 6} ${top} ${cx + 4} ${top - 7} C${cx - 10} ${top - 7} ${cx - w - 6} ${top + 2} ${cx - w - 3} ${eyeY} C${cx - w - 4} ${eyeY + 12} ${cx - w - 3} ${jawY} ${cx - w - 2} ${jawY + 5} L${cx - w + 2} ${jawY + 3} C${cx - w + 1} ${eyeY + 10} ${cx - w} ${eyeY - 4} ${cx - w + 3} ${top + 18} C${cx - 6} ${top + 16} ${cx + 2} ${top + 10} ${cx + 7} ${top + 6} C${cx + 12} ${top + 10} ${cx + w - 1} ${top + 14} ${cx + w - 1} ${eyeY} C${cx + w - 1} ${eyeY + 10} ${cx + w - 1} ${jawY} ${cx + w - 2} ${jawY + 3}Z`;
    return { back: inked([back], H.hs), front: inked([front], H.base)
      + L(d`M${cx + 6} ${top - 5} C${cx - 4} ${top - 3} ${cx - w} ${top + 6} ${cx - w - 1} ${eyeY + 6} M${cx + 10} ${top - 4} C${cx + w + 2} ${top + 2} ${cx + w + 3} ${eyeY + 6} ${cx + w + 2} ${jawY} M${cx + 4} ${top + 2} C${cx - 4} ${top + 6} ${cx - 10} ${top + 12} ${cx - 14} ${top + 16}`, H.hl, 0.9, 0.75) };
  },
  asymBob(g, s) {
    const { cx, w, top, eyeY, jawY } = g; const H = hairCols(s.hc);
    const back = d`M${cx - w - 3} ${eyeY - 4} C${cx - w - 6} ${top - 2} ${cx - w * 0.5} ${top - 6} ${cx} ${top - 6} C${cx + w * 0.5} ${top - 6} ${cx + w + 6} ${top - 2} ${cx + w + 3} ${eyeY - 4} C${cx + w + 6} ${eyeY + 14} ${cx + w + 6} ${jawY + 4} ${cx + w + 2} ${jawY + 9} L${cx - w - 2} ${eyeY + 12} C${cx - w - 4} ${eyeY + 6} ${cx - w - 4} ${eyeY} ${cx - w - 3} ${eyeY - 4}Z`;
    const front = d`M${cx + w + 2} ${jawY + 9} C${cx + w + 6} ${eyeY + 10} ${cx + w + 6} ${top} ${cx - 2} ${top - 6} C${cx - 12} ${top - 6} ${cx - w - 5} ${top + 2} ${cx - w - 3} ${eyeY - 2} L${cx - w - 2} ${eyeY + 12} L${cx - w + 1} ${eyeY + 6} C${cx - w} ${eyeY - 4} ${cx - w + 2} ${top + 13} ${cx - 6} ${top + 10} C${cx} ${top + 12} ${cx + 8} ${top + 16} ${cx + 12} ${eyeY - 7} C${cx + 15} ${eyeY - 4} ${cx + w - 1} ${eyeY} ${cx + w - 1} ${eyeY + 8} C${cx + w - 1} ${jawY} ${cx + w - 1} ${jawY + 3} ${cx + w - 2} ${jawY + 6}Z`;
    return { back: inked([back], H.hs), front: inked([front], H.base)
      + P(d`M${cx + 2} ${top - 5} C${cx + 10} ${top - 2} ${cx + 15} ${top + 8} ${cx + 13} ${eyeY - 7} C${cx + 10} ${top + 12} ${cx + 6} ${top + 6} ${cx + 2} ${top - 5}Z`, s.streak ?? H.hl, op(0.9))
      + L(d`M${cx - 4} ${top - 4} C${cx - 12} ${top - 2} ${cx - w} ${top + 6} ${cx - w - 1} ${eyeY + 4} M${cx + w + 2} ${eyeY} q1 10 -1 ${jawY - eyeY + 4}`, H.hl, 0.8, 0.7) };
  },
  undercut(g, s) {
    const { cx, w, top, eyeY } = g; const H = hairCols(s.hc);
    const topM = d`M${cx - w + 1} ${top + 10} C${cx - w - 1} ${top - 3} ${cx - 6} ${top - 9} ${cx + 6} ${top - 9} C${cx + w + 5} ${top - 8} ${cx + w + 9} ${top + 4} ${cx + w + 4} ${top + 15} C${cx + w + 1} ${top + 8} ${cx + 10} ${top + 6} ${cx + 2} ${top + 11} C${cx - 6} ${top + 14} ${cx - w + 4} ${top + 15} ${cx - w + 1} ${top + 10}Z`;
    return { front: P(crown(g, -1.5, top + 12, eyeY - 4), shade(s.hc, 0.55), op(0.55)) + inked([topM], H.base)
      + L(d`M${cx - 10} ${top + 2} C${cx - 4} ${top - 6} ${cx + 8} ${top - 7} ${cx + w + 4} ${top + 8} M${cx - 4} ${top + 8} C${cx + 2} ${top + 1} ${cx + 12} ${top} ${cx + w + 2} ${top + 10}`, H.hs, 0.8, 0.7)
      + L(d`M${cx - 8} ${top - 2} C${cx} ${top - 7} ${cx + 10} ${top - 6} ${cx + 18} ${top + 2}`, '#ffffff', 0.9, 0.7) };
  },
  mohawk(g, s) {
    const { cx, top, eyeY } = g;
    const strip = d`M${cx - 6} ${top + 12} L${cx - 7} ${top - 2} L${cx - 10} ${top - 12} L${cx - 4} ${top - 6} L${cx - 3} ${top - 18} L${cx + 1} ${top - 7} L${cx + 5} ${top - 17} L${cx + 5} ${top - 5} L${cx + 11} ${top - 11} L${cx + 7} ${top + 1} L${cx + 6} ${top + 12}Z`;
    return { front: P(crown(g, -1.5, top + 12, eyeY - 4), s.hc, op(0.35)) + inked([strip], 'url(#hg)')
      + L(d`M${cx - 1} ${top + 10} L${cx - 2} ${top - 12} M${cx + 3} ${top + 10} L${cx + 4} ${top - 10}`, shade(s.hc, 1.5), 0.8, 0.6) + L(d`M${g.cx - g.w + 2} ${eyeY - 9} l3 -5 M${g.cx - g.w + 4} ${eyeY - 8} l3 -5`, '#1a1414', 0.9, 0.6),
      defs: `<linearGradient id="hg" x1="0" y1="1" x2="0" y2="0"><stop offset="0.35" stop-color="${s.hc}"/><stop offset="1" stop-color="${s.tips}"/></linearGradient>` };
  },
  bald(g, s) {
    const { cx, w, eyeY, top } = g; const H = hairCols(s.hc);
    const side = (sg) => d`M${cx + sg * (w + 1)} ${eyeY - 12} C${cx + sg * (w + 2.5)} ${eyeY - 3} ${cx + sg * (w + 0.5)} ${eyeY + 2} ${cx + sg * (w - 1)} ${eyeY + 4} L${cx + sg * (w - 3)} ${eyeY - 2} C${cx + sg * (w - 2.5)} ${eyeY - 8} ${cx + sg * (w - 3)} ${top + 18} ${cx + sg * (w - 6)} ${top + 14} C${cx + sg * (w - 1)} ${top + 14} ${cx + sg * (w + 1)} ${eyeY - 16} ${cx + sg * (w + 1)} ${eyeY - 12}Z`;
    return { front: inked([side(-1), side(1)], H.base) + L(d`M${cx - w + 0.5} ${eyeY - 10} q1 4 0 8 M${cx + w - 0.5} ${eyeY - 10} q-1 4 0 8`, H.hs, 0.7, 0.7) };
  },
  receding(g, s) {
    const { cx, w, top, eyeY } = g; const H = hairCols(s.hc);
    const side = (sg) => d`M${cx + sg * (w + 1.5)} ${eyeY - 10} C${cx + sg * (w + 2)} ${eyeY - 2} ${cx + sg * w} ${eyeY + 1} ${cx + sg * (w - 1)} ${eyeY + 2} L${cx + sg * (w - 2)} ${eyeY - 8} C${cx + sg * (w - 2)} ${top + 12} ${cx + sg * (w - 4)} ${top + 8} ${cx + sg * (w - 6)} ${top + 5}Z`;
    return { front: P(crown(g, 0.3, top + 5, eyeY - 8), H.base, op(0.75)) + inked([side(-1), side(1)], H.base)
      + L(d`M${cx - 12} ${top + 4} C${cx - 4} ${top - 2} ${cx + 8} ${top - 2} ${cx + 16} ${top + 4} M${cx - 10} ${top + 1} C${cx - 2} ${top - 4} ${cx + 8} ${top - 4} ${cx + 14} ${top}`, H.hs, 0.8, 0.8) };
  },
  cropGrey(g, s) {
    const { cx, w, top, eyeY } = g; const H = hairCols(s.hc);
    let tex = ''; let tex2 = '';
    for (let i = -4; i <= 4; i++) { tex += d`M${cx + i * 4} ${top - 2 + Math.abs(i) * 0.5} l0.6 2.5 `; tex2 += d`M${cx + i * 4 + 2} ${top + 3 + Math.abs(i) * 0.6} l0.5 2.5 `; }
    const hairline = d`M${cx - w} ${eyeY - 6} C${cx - w + 2} ${top + 13} ${cx - 8} ${top + 10} ${cx} ${top + 10.5} C${cx + 8} ${top + 10} ${cx + w - 2} ${top + 13} ${cx + w} ${eyeY - 6}`;
    return { front: inked([crown(g, 0.5, top + 11, eyeY - 5)], H.base) + inked(sideburns(g, 1), s.temples ?? H.base, 1.2) + L(tex, H.hl, 0.7, 0.8) + L(tex2, H.hs, 0.7, 0.8)
      + L(hairline, H.hs, 1.4, 0.7) };
  },
  messy(g, s) {
    const { cx, w, top, eyeY } = g; const H = hairCols(s.hc);
    const locks = d`M${cx - w} ${top + 6} L${cx - w + 1} ${top + 16} L${cx - 12} ${top + 10} L${cx - 10} ${top + 16} L${cx - 5} ${top + 9} L${cx - 1} ${top + 15} L${cx + 3} ${top + 9} L${cx + 8} ${top + 15} L${cx + 10} ${top + 8} L${cx + w - 1} ${top + 15} L${cx + w + 1} ${top + 4}Z`;
    const tufts = d`M${cx - 14} ${top - 2} l-3 -5 l5 2 l2 -6 l3 6 l4 -5 l1 6 l5 -3 l-1 5 l5 -2 l-3 6Z`;
    return { front: inked([crown(g, 2.5, top + 12, eyeY - 5), locks, tufts, ...sideburns(g, 2)], H.base)
      + L(d`M${cx - 8} ${top - 3} q2 6 1 12 M${cx + 6} ${top - 3} q-1 6 1 11 M${cx - 16} ${top + 3} q2 5 0 9`, H.hl, 0.8, 0.7) };
  },
  long(g, s) {
    const { cx, w, top, eyeY, jawY } = g; const H = hairCols(s.hc);
    const back = (sg) => d`M${cx + sg * (w + 2)} ${top + 6} C${cx + sg * (w + 11)} ${eyeY} ${cx + sg * (w + 14)} 118 ${cx + sg * (w + 9)} 140 L${cx + sg * (w - 1)} 136 C${cx + sg * (w + 1)} 116 ${cx + sg * w} ${jawY} ${cx + sg * (w - 1)} ${eyeY}Z`;
    const strand = (sg) => d`M${cx + sg * (w + 1)} ${eyeY - 5} C${cx + sg * (w + 3)} ${eyeY + 8} ${cx + sg * (w + 2)} ${jawY} ${cx + sg * (w + 4)} ${jawY + 14} L${cx + sg * (w - 1)} ${jawY + 7} C${cx + sg * (w - 1)} ${eyeY + 10} ${cx + sg * (w - 1)} ${eyeY} ${cx + sg * (w - 2)} ${eyeY - 7}Z`;
    return { back: inked([back(-1), back(1)], H.base) + L(d`M${cx - w - 6} ${eyeY + 10} q-3 20 0 40 M${cx + w + 6} ${eyeY + 10} q3 20 0 40`, H.hs, 0.8, 0.7),
      front: inked([crown(g, 1, top + 11, eyeY - 2), strand(-1), strand(1)], H.base) + L(d`M${cx - w} ${eyeY} q1 10 2 22 M${cx + w} ${eyeY} q-1 10 -2 22`, H.hs, 0.7, 0.7) };
  },
  braid(g, s, c) {
    const { cx, w, top, eyeY, jawY } = g; const H = hairCols(s.hc);
    let br = '';
    for (let i = 0; i < 8; i++) br += E(cx + w + 1 + i * 0.9, jawY + 2 + i * 5.6, 3.5 - i * 0.12, 3.6, i % 2 ? H.hs : H.base, ink(0.8)) + L(d`M${cx + w - 1 + i * 0.9} ${jawY + 1 + i * 5.6} q2 -1.5 4 0.4`, H.hl, 0.6, 0.6);
    br += C(cx + w + 8.6, jawY + 48, 2.2, s.bead ?? c.a, ink(0.6)) + L(d`M${cx + w + 8} ${jawY + 50} l-1 6 M${cx + w + 9.4} ${jawY + 50} l1 6`, H.base, 1.4);
    return { front: inked([crown(g, 0, top + 11, eyeY - 6)], H.base) + L(d`M${cx} ${top - 2} V${top + 9}`, H.hs, 0.9, 0.8), over: br };
  },
  headscarf(g, s) {
    const { cx, w, top, eyeY, jawY } = g; const sc = s.scarf; const H = hairCols(s.hc);
    const back = d`M${cx - w - 5} ${eyeY - 6} C${cx - w - 7} ${top - 4} ${cx - w * 0.5} ${top - 9} ${cx} ${top - 9} C${cx + w * 0.5} ${top - 9} ${cx + w + 7} ${top - 4} ${cx + w + 5} ${eyeY - 6} C${cx + w + 8} ${eyeY + 20} ${cx + w + 10} 112 ${cx + w + 15} 128 L${cx - w - 15} 128 C${cx - w - 10} 112 ${cx - w - 8} ${eyeY + 20} ${cx - w - 5} ${eyeY - 6}Z`;
    const front = d`M${cx - w - 5} ${eyeY - 6} C${cx - w - 7} ${top - 4} ${cx - w * 0.5} ${top - 9} ${cx} ${top - 9} C${cx + w * 0.5} ${top - 9} ${cx + w + 7} ${top - 4} ${cx + w + 5} ${eyeY - 6} C${cx + w + 6} ${eyeY + 14} ${cx + w + 4} ${jawY + 4} ${cx + w + 1} ${jawY + 10} L${cx + w - 1} ${jawY + 2} C${cx + w + 1} ${eyeY + 8} ${cx + w} ${eyeY - 4} ${cx + w - 2} ${top + 12} C${cx + w * 0.5} ${top + 6} ${cx - w * 0.5} ${top + 6} ${cx - w + 2} ${top + 12} C${cx - w} ${eyeY - 4} ${cx - w - 1} ${eyeY + 8} ${cx - w + 1} ${jawY + 2} L${cx - w - 1} ${jawY + 10} C${cx - w - 4} ${jawY + 4} ${cx - w - 6} ${eyeY + 14} ${cx - w - 5} ${eyeY - 6}Z`;
    return { back: inked([back], shade(sc, 0.75)),
      front: P(d`M${cx - 10} ${top + 10} Q${cx - 2} ${top + 13} ${cx + 4} ${top + 10} L${cx + 2} ${top + 15} Q${cx - 4} ${top + 15} ${cx - 8} ${top + 16}Z`, H.base) + inked([front], sc)
        + L(d`M${cx - w - 3} ${eyeY} q-1 14 2 26 M${cx + w + 3} ${eyeY} q1 14 -2 26 M${cx - 12} ${top - 6} q12 -4 24 0 M${cx - 15} ${top - 2} q15 -5 30 0`, shade(sc, 0.65), 0.8, 0.8)
        + L(d`M${cx - 12} ${top - 5} q6 -2 12 -2`, shade(sc, 1.35), 0.8, 0.7) };
  },
  shavedTattoo(g, s, c) {
    const { cx, w, top, eyeY } = g; const t = shade(c.a, 0.5);
    return { front: P(crown(g, -1.5, top + 12, eyeY - 3), s.hc, op(0.3))
      + L(d`M${cx - w + 1} ${eyeY - 8} C${cx - w + 2} ${top + 6} ${cx - 10} ${top - 1} ${cx - 2} ${top - 2} M${cx - w + 4} ${eyeY - 9} l3 -4 l-1 5 l4 -4 M${cx - 12} ${top + 2} l2 -4 l2 4 l2 -4 l2 4`, t, 1.1, 0.9) };
  },
  tightBun(g, s) {
    const { cx, top, eyeY } = g; const H = hairCols(s.hc);
    return { back: inked([d`M${cx + 2} ${top - 2} C${cx + 1} ${top - 11} ${cx + 18} ${top - 11} ${cx + 17} ${top + 1}Z`], H.base),
      front: inked([crown(g, 0.4, top + 11, eyeY - 6)], H.base) + L(d`M${cx - 14} ${top + 9} C${cx - 10} ${top} ${cx} ${top - 4} ${cx + 10} ${top - 3} M${cx + 14} ${top + 10} C${cx + 15} ${top + 4} ${cx + 15} ${top} ${cx + 13} ${top - 2} M${cx - 4} ${top + 10} C${cx - 2} ${top + 3} ${cx + 4} ${top - 1} ${cx + 9} ${top - 2}`, H.hl, 0.8, 0.75) };
  },
};

// ---------- headgear + gear ----------
function hood(g, s) {
  const { cx, w, top, eyeY } = g; const hc = s.hood; const dark = shade(hc, 0.68);
  // dark interior shows as a gap round the face, so the hood never reads as hair
  const back = P(d`M${cx - w - 15} 130 C${cx - w - 19} ${eyeY} ${cx - w - 13} ${top - 14} ${cx} ${top - 19} C${cx + w + 13} ${top - 14} ${cx + w + 19} ${eyeY} ${cx + w + 15} 130Z`, dark, ink(1.1))
    + P(d`M${cx - w - 9} 126 C${cx - w - 11} ${eyeY} ${cx - w - 7} ${top - 4} ${cx} ${top - 6} C${cx + w + 7} ${top - 4} ${cx + w + 11} ${eyeY} ${cx + w + 9} 126Z`, '#0c0a0d', op(0.92));
  const inner = d`M${cx + w + 4} 124 C${cx + w + 8} ${eyeY + 8} ${cx + w + 6} ${top + 2} ${cx} ${top - 2} C${cx - w - 6} ${top + 2} ${cx - w - 8} ${eyeY + 8} ${cx - w - 4} 124`;
  const rim = d`M${cx - w - 11} 128 C${cx - w - 14} ${eyeY} ${cx - w - 10} ${top - 12} ${cx} ${top - 17} C${cx + w + 10} ${top - 12} ${cx + w + 14} ${eyeY} ${cx + w + 11} 128 L` + inner.slice(1) + 'Z';
  let front = P(rim, hc, ink(1.1)) + L(d`M${cx - w - 9} ${eyeY - 4} q-2 20 1 42 M${cx + w + 9} ${eyeY - 4} q2 20 -1 42 M${cx - 9} ${top - 11} q9 -5 18 0 M${cx - w - 4} ${top + 4} q3 -8 9 -12`, dark, 1, 0.85)
    + L(d`M${cx - w - 11} ${eyeY - 8} C${cx - w - 10} ${top - 6} ${cx - 10} ${top - 15} ${cx} ${top - 16}`, shade(hc, 1.35), 1, 0.6) + L(inner, '#000', 1.6, 0.45);
  if (s.hoodTrim) front += L(inner, s.hoodTrim, 1.3, 0.9);
  if (s.fur) front += L(inner, s.fur, 5) + L(inner, shade(s.fur, 1.35), 2.2, 0.9).replace('/>', ' stroke-dasharray="1.2 1.8"/>') + L(inner, shade(s.fur, 0.6), 0.8, 0.7).replace('/>', ' stroke-dasharray="0.8 2.6"/>');
  if (s.torn) front += P(d`M${cx + w + 11} 128 l-2 -6 l-2 5 l-2 -4 l-1 5Z`, '#0c0a0d');
  return { back, front };
}
const GEAR = {
  earpiece(g, s, c) { const x = g.cx + g.w + 1.5; const y = g.eyeY + 3; return d`<rect x="${x - 1.6}" y="${y - 2.6}" width="3.6" height="6" rx="1.6" fill="#2a2e36"${ink(0.6)}/>` + C(x + 0.2, y - 0.6, 0.8, c.n) + L(d`M${x} ${y + 3.4} q1 6 -2 11`, '#2a2e36', 0.7); },
  headset(g, s, c) {
    const { cx, w, top, eyeY, mouthY } = g;
    return L(d`M${cx - w - 3} ${eyeY + 1} C${cx - w - 6} ${top - 9} ${cx + w + 6} ${top - 9} ${cx + w + 3} ${eyeY + 1}`, '#262a31', 2.8) + L(d`M${cx - w - 2} ${eyeY - 8} C${cx - w - 3} ${top - 4} ${cx - 6} ${top - 7} ${cx} ${top - 7}`, '#5a606c', 0.8)
      + d`<rect x="${cx - w - 7}" y="${eyeY - 3}" width="7.5" height="13" rx="3" fill="#30343c"${ink(0.9)}/><rect x="${cx + w - 0.5}" y="${eyeY - 1}" width="5" height="9" rx="2.2" fill="#30343c"${ink(0.9)}/>`
      + L(d`M${cx - w - 5.5} ${eyeY - 1} v9`, c.n, 1, 0.9) + L(d`M${cx - w - 3} ${eyeY + 9} C${cx - w - 2} ${mouthY + 3} ${cx - 13} ${mouthY + 3} ${cx - 7.5} ${mouthY + 1.5}`, '#262a31', 1.6) + E(cx - 7, mouthY + 1.4, 1.8, 1.4, '#3a3f48', ink(0.6));
  },
  earmuffs(g, s, c) {
    const { cx, w, top, eyeY } = g;
    return L(d`M${cx - w - 4} ${eyeY - 2} C${cx - w - 6} ${top - 10} ${cx + w + 6} ${top - 10} ${cx + w + 4} ${eyeY - 2}`, '#3a3d34', 3.4) + L(d`M${cx - w - 3} ${eyeY - 9} C${cx - w - 4} ${top - 5} ${cx - 6} ${top - 8} ${cx} ${top - 8}`, '#7a7e70', 0.8)
      + E(cx - w - 3, eyeY + 4, 5.6, 8.5, '#4a4e42', ink(1)) + E(cx + w + 3, eyeY + 4, 5.6, 8.5, '#3a3d34', ink(1)) + E(cx - w - 4, eyeY + 2, 2, 4, '#7a7e70', op(0.6)) + d`<rect x="${cx + w + 1}" y="${eyeY + 1}" width="4" height="2" fill="${c.n}"/>`;
  },
  goggles(g, s, c) {
    const { cx, w, top } = g; const y = s.gogY ?? top + 7;
    let o = L(d`M${cx - w - 2} ${y + 1} C${cx - w} ${y - 3} ${cx + w} ${y - 3} ${cx + w + 2} ${y + 1}`, '#2c2824', 3.6);
    for (const sg of [-1, 1]) o += C(cx + sg * 8, y, 6.4, 'url(#gl)', d` stroke="#6a645c" stroke-width="2.2"`) + C(cx + sg * 8, y, 7.6, 'none', ink(0.9)) + L(d`M${cx + sg * 8 - 3.5} ${y - 2} q2 -2.6 5 -2.4`, '#fff', 1, 0.7);
    return o + d`<rect x="${cx - 2}" y="${y - 1.4}" width="4" height="2.8" fill="#6a645c"${ink(0.6)}/>`;
  },
  monocular(g, s, c) {
    const { cx, w, top, eyeY } = g; const ex = cx + g.eyeDX;
    return L(d`M${cx + w + 2} ${eyeY - 3} C${cx + w} ${top + 4} ${cx - 4} ${top - 4} ${cx - w} ${top + 6}`, '#23262c', 2.2)
      + d`<rect x="${ex + 4}" y="${eyeY - 3}" width="${w - g.eyeDX}" height="5" fill="#353a42"${ink(0.8)}/>` + C(ex, eyeY, 6.6, '#2a2e35', ink(1)) + C(ex, eyeY, 4.4, 'url(#gl)') + C(ex, eyeY, 1.4, '#fff', op(0.8)) + L(d`M${ex - 4} ${eyeY - 4.6} a6 6 0 0 1 6 -1.6`, '#8a929e', 0.9);
  },
  hudVisor(g, s, c) {
    const { cx, w, eyeY } = g;
    return P(d`M${cx - w - 2} ${eyeY - 5.5} L${cx + w + 2} ${eyeY - 6} L${cx + w + 1} ${eyeY + 3.5} Q${cx} ${eyeY + 6} ${cx - w - 1} ${eyeY + 3.5}Z`, c.n, d` opacity="0.3" stroke="${c.a}" stroke-width="0.8"`)
      + L(d`M${cx + 3} ${eyeY - 3.6} h8 M${cx + 3} ${eyeY - 2} h5 M${cx - 16} ${eyeY + 2.4} h6`, c.a, 0.6, 0.9)
      + d`<rect x="${cx - w - 4.5}" y="${eyeY - 4}" width="4" height="7" rx="1.4" fill="#4a463e"${ink(0.7)}/><rect x="${cx + w + 0.5}" y="${eyeY - 4}" width="4" height="7" rx="1.4" fill="#4a463e"${ink(0.7)}/>`;
  },
  glasses(g, s) {
    const { cx, w, eyeY } = g; const dx = g.eyeDX; let o = '';
    for (const sg of [-1, 1]) o += s.glasses === 'round' ? C(cx + sg * dx, eyeY, 5.8, '#e8f0ff', d` fill-opacity="0.1" stroke="#1a1a1a" stroke-width="1.1"`) : d`<rect x="${cx + sg * dx - 6.4}" y="${eyeY - 3.8}" width="12.8" height="7.6" rx="1.8" fill="#e8f0ff" fill-opacity="0.1" stroke="#1a1a1a" stroke-width="1.1"/>`;
    return o + L(d`M${cx - dx + 6} ${eyeY - 1} q${dx - 6} -2 ${2 * (dx - 6)} 0 M${cx - dx - 6} ${eyeY - 1} L${cx - w - 1} ${eyeY - 1} M${cx + dx + 6} ${eyeY - 1} L${cx + w + 1} ${eyeY - 1}`, '#1a1a1a', 1) + L(d`M${cx - dx - 3} ${eyeY - 2.5} l2 -1.5 M${cx + dx - 3} ${eyeY - 2.5} l2 -1.5`, '#fff', 0.8, 0.7);
  },
  cyberEye(g, s, c) {
    const { cx, eyeY } = g; const ex = cx - g.eyeDX;
    return P(d`M${ex - 7.5} ${eyeY - 6} L${ex + 5} ${eyeY - 7.5} L${ex + 7} ${eyeY + 1} L${ex + 3} ${eyeY + 7} L${ex - 6.5} ${eyeY + 6}Z`, '#7a8088', ink(0.9))
      + L(d`M${ex - 7.5} ${eyeY - 6} L${ex - 13} ${eyeY - 4} M${ex - 6.5} ${eyeY + 6} L${ex - 12} ${eyeY + 9}`, '#5a6068', 1) + C(ex, eyeY, 3.6, '#1a1e22', ink(0.7)) + C(ex, eyeY, 2.4, c.a) + C(ex, eyeY, 0.9, '#fff')
      + C(ex - 5, eyeY - 4, 0.6, '#30343a') + C(ex + 4.2, eyeY + 4, 0.6, '#30343a') + L(d`M${ex - 4} ${eyeY - 6.4} l8 -1`, '#c0c8d0', 0.7, 0.8);
  },
  respirator(g, s) {
    const { cx, chin } = g;
    return P(d`M${cx - 9} ${chin + 8} Q${cx} ${chin + 4} ${cx + 9} ${chin + 8} L${cx + 7} ${chin + 18} Q${cx} ${chin + 22} ${cx - 7} ${chin + 18}Z`, '#3a3a3e', ink(1)) + C(cx - 9, chin + 15, 4, '#2a2a2e', ink(0.9)) + C(cx + 9, chin + 15, 4, '#2a2a2e', ink(0.9))
      + L(d`M${cx - 11} ${chin + 14} h4 M${cx + 7} ${chin + 14} h4 M${cx - 3} ${chin + 12} h6 M${cx - 3} ${chin + 15} h6`, '#6a6a70', 0.7) + L(d`M${cx - 4} ${chin + 6} q4 -1 8 0`, '#8a8a90', 0.8, 0.7);
  },
  peakedCap(g, s, c) {
    const { cx, w, top } = g; const cap = shade(c.p, 0.34);
    return P(d`M${cx - w - 3} ${top + 12} C${cx - w - 4} ${top - 4} ${cx - w * 0.4} ${top - 11} ${cx + 2} ${top - 11} C${cx + w * 0.6} ${top - 11} ${cx + w + 6} ${top - 3} ${cx + w + 3} ${top + 12}Z`, cap, ink(1.1))
      + L(d`M${cx - w * 0.5} ${top - 7} q${w * 0.5} -3 ${w} 0`, shade(c.p, 0.6), 1, 0.8)
      + P(d`M${cx - w - 3} ${top + 7} L${cx + w + 3} ${top + 7} L${cx + w + 3} ${top + 13} L${cx - w - 3} ${top + 13}Z`, '#15161a', ink(0.9)) + L(d`M${cx - w - 3} ${top + 10} H${cx + w + 3}`, c.a, 0.9, 0.9)
      + P(d`M${cx - w - 1} ${top + 13} Q${cx} ${top + 11} ${cx + w + 1} ${top + 13} Q${cx} ${top + 22} ${cx - w - 1} ${top + 13}Z`, '#0e0f12', ink(0.9)) + L(d`M${cx - 10} ${top + 15} q8 2.5 18 0`, '#5a5e68', 0.8, 0.8)
      + C(cx, top + 2, 3.8, GOLD, ink(0.7)) + star(cx, top + 2, 2.4, c.p);
  },
  beret(g, s, c) {
    const { cx, w, top } = g; const col = s.beretC ?? shade(c.p, 0.5);
    return P(d`M${cx - w - 3} ${top + 12} C${cx - w - 7} ${top - 2} ${cx - 6} ${top - 11} ${cx + 8} ${top - 10} C${cx + w + 10} ${top - 9} ${cx + w + 13} ${top + 4} ${cx + w + 6} ${top + 9} L${cx + w + 1} ${top + 12} Q${cx} ${top + 9} ${cx - w - 3} ${top + 12}Z`, col, ink(1.1))
      + L(d`M${cx - w - 3} ${top + 12} Q${cx} ${top + 9} ${cx + w + 1} ${top + 12}`, '#15161a', 2.2) + L(d`M${cx - 8} ${top - 6} q12 -4 24 2`, shade(col, 1.35), 0.9, 0.7)
      + C(cx - 12, top + 5, 3.2, GOLD, ink(0.6)) + C(cx - 12, top + 5, 1.3, c.n);
  },
  helmetOpen(g, s, c) {
    const { cx, w, top, eyeY, jawY } = g; const m = '#5d5a52'; const mh = '#8a857a';
    return P(d`M${cx - w - 5} ${jawY} C${cx - w - 7} ${top} ${cx - w * 0.5} ${top - 9} ${cx} ${top - 9} C${cx + w * 0.5} ${top - 9} ${cx + w + 7} ${top} ${cx + w + 5} ${jawY} L${cx + w - 1} ${jawY - 2} L${cx + w - 1} ${eyeY - 4} C${cx + w - 2} ${top + 13} ${cx + 6} ${top + 11} ${cx} ${top + 12} C${cx - 6} ${top + 11} ${cx - w + 2} ${top + 13} ${cx - w + 1} ${eyeY - 4} L${cx - w + 1} ${jawY - 2}Z`, m, ink(1.2))
      + L(d`M${cx - w + 1} ${eyeY - 5} C${cx - w + 2} ${top + 12} ${cx - 6} ${top + 10} ${cx} ${top + 11} C${cx + 6} ${top + 10} ${cx + w - 2} ${top + 12} ${cx + w - 1} ${eyeY - 5}`, c.n, 1.3, 0.95)
      + P(d`M${cx - 3} ${top - 9} L${cx + 3} ${top - 9} L${cx + 2} ${top + 10} L${cx - 2} ${top + 10}Z`, shade(c.p, 0.8), ink(0.7)) + L(d`M${cx - w - 3} ${eyeY} C${cx - w - 4} ${top + 2} ${cx - 10} ${top - 6} ${cx - 3} ${top - 7}`, mh, 1.2, 0.8)
      + L(d`M${cx + w + 3} ${eyeY + 4} v${jawY - eyeY - 6}`, shade(m, 0.6), 1, 0.8);
  },
  riotHelmet(g, s, c) {
    const { cx, w, top, eyeY } = g; const m = '#2e3138';
    return P(d`M${cx - w - 4} ${eyeY + 4} C${cx - w - 6} ${top - 2} ${cx - w * 0.5} ${top - 10} ${cx} ${top - 10} C${cx + w * 0.5} ${top - 10} ${cx + w + 6} ${top - 2} ${cx + w + 4} ${eyeY + 4} L${cx + w} ${eyeY + 4} L${cx + w - 1} ${top + 12} Q${cx} ${top + 9} ${cx - w + 1} ${top + 12} L${cx - w} ${eyeY + 4}Z`, m, ink(1.2))
      + P(d`M${cx - w - 2} ${top + 2} Q${cx} ${top - 6} ${cx + w + 2} ${top + 2} L${cx + w} ${top + 9} Q${cx} ${top + 3} ${cx - w} ${top + 9}Z`, c.a, d` fill-opacity="0.35" stroke="${INK}" stroke-width="0.9"`)
      + L(d`M${cx - w + 2} ${top + 1} Q${cx - 6} ${top - 3} ${cx - 2} ${top - 3.4}`, '#fff', 0.9, 0.6) + L(d`M${cx - w - 3.5} ${top + 14} v5 M${cx + w + 3.5} ${top + 14} v5`, c.n, 1.6)
      + L(d`M${cx - w - 1} ${eyeY + 4} C${cx - w} ${g.jawY + 6} ${cx - 6} ${g.chin + 1} ${cx} ${g.chin + 1.5} C${cx + 6} ${g.chin + 1} ${cx + w} ${g.jawY + 6} ${cx + w + 1} ${eyeY + 4}`, '#1a1c20', 1.3);
  },
  flightHelmet(g, s, c) {
    const { cx, w, top, eyeY, mouthY } = g; const m = s.helmC ?? '#4a4e44';
    return P(d`M${cx - w - 5} ${eyeY + 10} C${cx - w - 7} ${top - 2} ${cx - w * 0.5} ${top - 11} ${cx} ${top - 11} C${cx + w * 0.5} ${top - 11} ${cx + w + 7} ${top - 2} ${cx + w + 5} ${eyeY + 10} L${cx + w + 1} ${eyeY + 10} L${cx + w} ${top + 13} Q${cx} ${top + 10} ${cx - w} ${top + 13} L${cx - w - 1} ${eyeY + 10}Z`, m, ink(1.2))
      + P(d`M${cx - w} ${top + 3} Q${cx} ${top - 8} ${cx + w} ${top + 3} L${cx + w - 2} ${top + 10} Q${cx} ${top + 2} ${cx - w + 2} ${top + 10}Z`, 'url(#gl)', d` fill-opacity="0.75" stroke="${INK}" stroke-width="0.9"`)
      + L(d`M${cx - w + 3} ${top + 2} Q${cx - 5} ${top - 4} ${cx} ${top - 4}`, '#fff', 0.9, 0.6) + d`<rect x="${cx - 3}" y="${top - 12}" width="6" height="4" fill="${c.n}"${ink(0.6)}/>`
      + C(cx - w - 2, eyeY + 3, 4, shade(m, 0.7), ink(0.9)) + L(d`M${cx - w - 2} ${eyeY + 6} C${cx - w} ${mouthY + 3} ${cx - 12} ${mouthY + 3} ${cx - 7.5} ${mouthY + 1.5}`, '#22252a', 1.6) + E(cx - 7, mouthY + 1.4, 1.8, 1.4, '#3a3f48', ink(0.6));
  },
};

// ---------- outfits ----------
/** unzipped front (s.open): undershirt with a scoop neckline and a fuller bust (s.bust = scale), lapels in `cloth` */
function openFront(g, s, sh, cloth) {
  const { cx, nw } = g; const skin = s.skin; const tee = s.tee ?? '#2a2c30'; const bu = s.bust ?? 1;
  const edge = (sg) => d`M${cx + sg * (nw + 2)} ${sh - 12} C${cx + sg * (11 + 3 * bu)} ${sh + 2} ${cx + sg * (14 + 5 * bu)} ${sh + 14} ${cx + sg * (15 + 3 * bu)} 152`;
  let b = P(d`M${cx - nw - 2} ${sh - 12} C${cx - 11 - 3 * bu} ${sh + 2} ${cx - 14 - 5 * bu} ${sh + 14} ${cx - 15 - 3 * bu} 152 L${cx + 15 + 3 * bu} 152 C${cx + 14 + 5 * bu} ${sh + 14} ${cx + 11 + 3 * bu} ${sh + 2} ${cx + nw + 2} ${sh - 12}Z`, tee);
  const nk = sh + 8 + 2 * bu; // neckline depth
  b += P(d`M${cx - nw - 2} ${sh - 12} L${cx + nw + 2} ${sh - 12} C${cx + 11} ${sh - 2} ${cx + 12 + bu} ${sh + 3} ${cx + 12 + 2 * bu} ${sh + 7} Q${cx} ${nk + 8} ${cx - 12 - 2 * bu} ${sh + 7} C${cx - 12 - bu} ${sh + 3} ${cx - 11} ${sh - 2} ${cx - nw - 2} ${sh - 12}Z`, skin);
  b += P(d`M${cx + 2} ${sh - 4} C${cx + 8} ${sh} ${cx + 12} ${sh + 3} ${cx + 12 + 2 * bu} ${sh + 7} Q${cx + 6} ${nk + 4} ${cx + 1} ${nk + 4}Z`, shade(skin, 0.8), op(0.5))
    + L(d`M${cx} ${nk + 3.5} q0.4 2.5 0 ${2 + 2 * bu}`, shade(skin, 0.55), 0.9, 0.75)
    + L(d`M${cx - 12 - 2 * bu} ${sh + 7} Q${cx} ${nk + 8} ${cx + 12 + 2 * bu} ${sh + 7}`, INK, 0.8, 0.8);
  // bust under the shirt: two rounded lower contours, centred about a quarter of the way to the shoulder tip, below the collarbone
  const bx = 10.5 + bu; const r = 5.5 + 2.2 * bu; const by = sh + 13 + bu + (s.bustY ?? 0);
  // clipped to the jacket opening so the contours never cross the jacket
  b += `<clipPath id="of"><path d="${d`M${cx - nw - 2} ${sh - 12} C${cx - 11 - 3 * bu} ${sh + 2} ${cx - 14 - 5 * bu} ${sh + 14} ${cx - 15 - 3 * bu} 152 L${cx + 15 + 3 * bu} 152 C${cx + 14 + 5 * bu} ${sh + 14} ${cx + 11 + 3 * bu} ${sh + 2} ${cx + nw + 2} ${sh - 12}Z`}"/></clipPath><g clip-path="url(#of)">`;
  for (const sg of [-1, 1]) {
    const x = cx + sg * bx;
    b += L(d`M${x + sg * r * 0.95} ${by - r * 0.25} A${r} ${r} 0 0 ${sg > 0 ? 1 : 0} ${x - sg * r * 0.8} ${by + r * 0.55}`, '#000', 1.6, 0.38)
      + E(x - 1.5, by - r * 0.35, r * 0.45, r * 0.28, '#fff', op(sg < 0 ? 0.1 : 0.06));
  }
  b += '</g>';
  for (const sg of [-1, 1]) b += L(edge(sg), INK, 1.1)
    + P(d`M${cx + sg * (nw + 6)} ${sh - 11} L${cx + sg * (nw + 2)} ${sh - 20} L${cx + sg * 12.5} ${sh + 3}Z`, shade(cloth, sg < 0 ? 1.15 : 0.95), ink(0.9));
  return b;
}
const bodyShade = (g, s) => `<g clip-path="url(#bc)">${P(d`M${g.cx + 6} 96 L130 96 L130 160 L${g.cx + 14} 160Z`, '#000', op(0.28))}${E(g.cx - 30, (s.shY ?? 124) + 6, 16, 8, '#fff', op(0.07))}</g>`;
const OUTFIT = {
  rebel(g, s, c) {
    const { cx, nw } = g; const { T, X, sh } = torso(g, s); const cloth = s.cloth ?? shade(c.p, 0.42); const dark = shade(cloth, 0.62); const pad = shade(cloth, 1.18);
    let b = P(T, cloth, ink(1.2)) + bodyShade(g, s);
    for (const sg of [-1, 1]) {
      b += P(d`M${X(sg * 52)} ${sh + 10} C${X(sg * 47)} ${sh - 4} ${X(sg * 32)} ${sh - 9} ${cx + sg * (nw + 9)} ${sh - 10} L${cx + sg * (nw + 11)} ${sh - 1} C${X(sg * 30)} ${sh} ${X(sg * 41)} ${sh + 4} ${X(sg * 45)} ${sh + 14}Z`, sg > 0 ? shade(pad, 0.85) : pad, ink(1));
      b += L(d`M${X(sg * 44)} ${sh + 1} L${X(sg * 39)} ${sh + 7} M${X(sg * 36)} ${sh - 4} L${X(sg * 33)} ${sh + 3} M${X(sg * 27)} ${sh - 6} L${X(sg * 26)} ${sh + 1}`, dark, 1, 0.8);
    }
    if (s.open) b += openFront(g, s, sh, cloth);
    else b += L(d`M${cx + 1} ${sh - 4} L${cx + 3} 152`, dark, 1.4);
    b += L(d`M${X(-34)} ${sh + 22} q6 4 14 2 M${X(18)} ${sh + 26} q6 2 12 -2`, dark, 0.9, 0.7);
    if (s.hiVis) b += L(d`M${X(-48)} ${sh + 20} L${X(-20)} ${sh + 16} M${X(48)} ${sh + 20} L${X(20)} ${sh + 16}`, c.a, 1.6, 0.9);
    if (s.strap !== false) b += P(d`M${X(-31)} ${sh - 8} L${X(-23)} ${sh - 10} L${X(31)} 152 L${X(21)} 152Z`, '#2a2d34', ink(0.9)) + d`<rect x="${cx - 3}" y="${sh + 13}" width="6" height="5" fill="#8a929e"${ink(0.7)}/>`;
    const sx = X(s.open ? -36 : -26); // open jacket: the patch moves off the opening
    if (s.star !== false) b += C(sx, sh + 14, 5.6, shade(cloth, 0.55), ink(0.8)) + star(sx, sh + 14, 4.4, c.a);
    const flap = (sg) => d`M${cx + sg * (nw + 7)} ${sh - 10} L${cx + sg * (nw + 3)} ${sh - 21} Q${cx + sg * 4} ${sh - 17} ${cx} ${sh - 11} L${cx - sg} ${sh - 3}Z`;
    const f = s.open ? '' : P(flap(-1), shade(cloth, 1.08), ink(1)) + P(flap(1), shade(cloth, 0.9), ink(1)) + L(d`M${cx - nw - 3} ${sh - 21} Q${cx - 4} ${sh - 17} ${cx} ${sh - 11} M${cx + nw + 3} ${sh - 21} Q${cx + 4} ${sh - 17} ${cx} ${sh - 11}`, c.n, 0.9, 0.9);
    return { back: b, front: f };
  },
  officer(g, s, c) {
    const { cx, nw } = g; const { T, X, sh } = torso(g, s); const cloth = s.cloth ?? shade(c.p, 0.36); const dark = shade(cloth, 0.6); const gold = s.trim ?? GOLD;
    let b = P(T, cloth, ink(1.2)) + bodyShade(g, s);
    for (const sg of [-1, 1]) b += P(d`M${X(sg * 46)} ${sh + 4} L${X(sg * 24)} ${sh - 7} L${X(sg * 22)} ${sh - 1} L${X(sg * 43)} ${sh + 10}Z`, gold, ink(0.8)) + L(d`M${X(sg * 40)} ${sh + 2.5} L${X(sg * 26)} ${sh - 4}`, shade(c.p, 0.6), 1.2);
    for (let i = 0; i < 4; i++) b += C(cx + 1, sh - 1 + i * 8, 1.2, gold, ink(0.4));
    b += L(d`M${cx - 2} ${sh - 6} L${cx - 1} 152 M${cx + 4} ${sh - 6} L${cx + 5} 152`, dark, 0.8, 0.8);
    const rib = s.ribbons ?? 3; const cols = [c.a, '#3a7bd5', '#d8c060', '#5fd39a', '#e8e8e8', c.p];
    for (let i = 0; i < rib; i++) b += d`<rect x="${X(14) + (i % 3) * 4.4}" y="${sh + 6 + Math.floor(i / 3) * 3}" width="4" height="2.4" fill="${cols[i % cols.length]}"${ink(0.3)}/>`;
    if (s.rank === 'chevron') b += L(d`M${X(-30)} ${sh + 10} l4 3 l4 -3 M${X(-30)} ${sh + 14} l4 3 l4 -3`, gold, 1.4);
    if (s.rank === 'bars') b += L(d`M${X(-31)} ${sh + 10} h8 M${X(-31)} ${sh + 13} h8 M${X(-31)} ${sh + 16} h8`, gold, 1.4);
    const col = d`M${cx - nw - 4} ${sh - 10} L${cx - nw - 2} ${sh - 22} Q${cx} ${sh - 19} ${cx + nw + 2} ${sh - 22} L${cx + nw + 4} ${sh - 10} Q${cx} ${sh - 6} ${cx - nw - 4} ${sh - 10}Z`;
    const f = P(col, shade(cloth, 0.75), ink(1)) + L(d`M${cx - nw - 2} ${sh - 21} Q${cx} ${sh - 18} ${cx + nw + 2} ${sh - 21}`, c.a, 0.9, 0.9)
      + d`<rect x="${cx - nw - 1}" y="${sh - 17}" width="4" height="3" fill="${gold}"${ink(0.4)}/><rect x="${cx + nw - 3}" y="${sh - 17}" width="4" height="3" fill="${gold}"${ink(0.4)}/>`;
    return { back: b, front: f };
  },
  regal(g, s, c) {
    const { cx, nw } = g; const { T, X, sh } = torso(g, s); const cloth = s.cloth ?? mix('#1c1f26', c.p, 0.18); const gold = GOLD;
    let b = P(d`M${cx - nw - 13} ${sh - 6} L${cx - nw - 10} ${sh - 34} Q${cx} ${sh - 27} ${cx + nw + 10} ${sh - 34} L${cx + nw + 13} ${sh - 6}Z`, shade(cloth, 0.8), ink(1.1)) + L(d`M${cx - nw - 10} ${sh - 33} Q${cx} ${sh - 26} ${cx + nw + 10} ${sh - 33}`, gold, 1.1);
    const rim = torso(g, s).rim;
    b += P(T, cloth, ink(1.2)) + bodyShade(g, s) + L(rim, gold, 1.2, 0.9) + `<g transform="matrix(-1 0 0 1 ${2 * cx} 0)">${L(rim, gold, 1.2, 0.9)}</g>`;
    b += P(d`M${X(-36)} ${sh - 6} L${X(-25)} ${sh - 9} L${X(36)} 152 L${X(23)} 152Z`, c.p, ink(0.9)) + L(d`M${X(-30)} ${sh - 6} L${X(30)} 152`, c.a, 0.7, 0.7);
    b += C(X(-20), sh + 16, 5.4, gold, ink(0.8)) + star(X(-20), sh + 16, 3.6, s.medal ?? c.p) + L(d`M${cx - 1} ${sh - 8} V152`, gold, 0.9, 0.8);
    const f = P(d`M${cx - nw - 3} ${sh - 11} L${cx - nw - 1} ${sh - 20} Q${cx} ${sh - 17} ${cx + nw + 1} ${sh - 20} L${cx + nw + 3} ${sh - 11} Q${cx} ${sh - 7} ${cx - nw - 3} ${sh - 11}Z`, shade(cloth, 0.7), ink(0.9)) + L(d`M${cx - nw - 1} ${sh - 19.5} Q${cx} ${sh - 16.5} ${cx + nw + 1} ${sh - 19.5}`, gold, 0.9);
    return { back: b, front: f };
  },
  suit(g, s, c) {
    const { cx, nw } = g; const { T, sh } = torso(g, s); const jacket = s.cloth ?? mix('#2a2c33', c.p, 0.14); const lap = shade(jacket, 0.75);
    let b = P(T, jacket, ink(1.2)) + bodyShade(g, s);
    b += P(d`M${cx - nw - 3} ${sh - 12} L${cx + nw + 3} ${sh - 12} L${cx} ${sh + 24}Z`, '#e8e6e0');
    b += P(d`M${cx - 2.6} ${sh - 7} L${cx + 2.6} ${sh - 7} L${cx + 4} ${sh + 19} L${cx} ${sh + 24} L${cx - 4} ${sh + 19}Z`, s.tie ?? c.p, ink(0.7)) + L(d`M${cx - 2} ${sh + 2} l4 3 M${cx - 3} ${sh + 9} l6 4`, shade(s.tie ?? c.p, 1.3), 0.7, 0.6);
    for (const sg of [-1, 1]) b += P(d`M${cx + sg * (nw + 4)} ${sh - 12} C${cx + sg * (nw + 3)} ${sh - 2} ${cx + sg * 5} ${sh + 14} ${cx + sg} ${sh + 26} L${cx + sg * 6} ${sh + 26} L${cx + sg * 17} ${sh + 6} L${cx + sg * 13} ${sh + 2} L${cx + sg * 19} ${sh - 4} L${cx + sg * (nw + 7)} ${sh - 11}Z`, sg > 0 ? shade(lap, 0.85) : lap, ink(0.9));
    b += C(cx - 18, sh + 2, 1.6, c.n, ink(0.5));
    if (s.sash) b += P(d`M${cx - 34} ${sh - 4} L${cx - 26} ${sh - 8} L${cx + 30} 152 L${cx + 20} 152Z`, s.sash, d`${ink(0.8)} opacity="0.9"`);
    const f = P(d`M${cx - nw - 1} ${sh - 14} L${cx} ${sh - 7} L${cx - 3} ${sh - 1} L${cx - nw - 4} ${sh - 9}Z`, '#f2f0ea', ink(0.8)) + P(d`M${cx + nw + 1} ${sh - 14} L${cx} ${sh - 7} L${cx + 3} ${sh - 1} L${cx + nw + 4} ${sh - 9}Z`, '#dcdad4', ink(0.8))
      + P(d`M${cx - 2.6} ${sh - 8} L${cx + 2.6} ${sh - 8} L${cx + 2} ${sh - 4} L${cx - 2} ${sh - 4}Z`, s.tie ?? c.p, ink(0.6));
    return { back: b, front: f };
  },
  venus(g, s, c) {
    const { cx, nw } = g; const { T, X, sh } = torso(g, s); const cloth = s.cloth ?? '#2c2925'; const metal = '#4c4840';
    let b = P(T, cloth, ink(1.2)) + bodyShade(g, s);
    for (const sg of [-1, 1]) {
      b += P(d`M${X(sg * 52)} ${sh + 12} C${X(sg * 48)} ${sh - 3} ${X(sg * 34)} ${sh - 9} ${X(sg * 22)} ${sh - 9} L${X(sg * 25)} ${sh + 2} C${X(sg * 34)} ${sh + 2} ${X(sg * 42)} ${sh + 8} ${X(sg * 45)} ${sh + 16}Z`, sg > 0 ? shade(metal, 0.85) : shade(metal, 1.15), ink(0.9));
      b += L(d`M${cx + sg * (nw + 5)} ${sh - 9} C${cx + sg * 15} ${sh + 4} ${cx + sg * 19} ${sh + 14} ${cx + sg * 21} 152`, c.n, 3, 0.25) + L(d`M${cx + sg * (nw + 5)} ${sh - 9} C${cx + sg * 15} ${sh + 4} ${cx + sg * 19} ${sh + 14} ${cx + sg * 21} 152`, c.a, 0.9);
    }
    b += d`<rect x="${cx - 6}" y="${sh + 8}" width="12" height="9" rx="2" fill="#1e1c1a"${ink(0.8)}/>` + L(d`M${cx - 4} ${sh + 11} h8 M${cx - 4} ${sh + 14} h5`, c.n, 0.9, 0.9) + C(X(s.open ? -34 : -24), sh + 12, 4, 'none', d` stroke="${c.a}" stroke-width="1.6"`) + C(X(s.open ? -34 : -24), sh + 12, 1.3, c.a);
    if (s.open) b += openFront(g, s, sh, shade(cloth, 1.3));
    const wd = s.wideCollar ? 4 : 0;
    b += P(d`M${cx - nw - 9 - wd} ${sh - 12} Q${cx} ${sh - 27 - wd} ${cx + nw + 9 + wd} ${sh - 12} L${cx + nw + 6 + wd} ${sh - 12} Q${cx} ${sh - 23 - wd} ${cx - nw - 6 - wd} ${sh - 12}Z`, shade(metal, 0.8), ink(0.9));
    let f = s.open ? '' : P(d`M${cx - nw - 9 - wd} ${sh - 12} Q${cx} ${sh - 1 + wd * 0.5} ${cx + nw + 9 + wd} ${sh - 12} L${cx + nw + 8 + wd} ${sh - 6} Q${cx} ${sh + 6 + wd * 0.5} ${cx - nw - 8 - wd} ${sh - 6}Z`, metal, ink(1));
    if (!s.open) for (let i = -2; i <= 2; i++) f += d`<rect x="${cx + i * 5 - 1.4}" y="${sh - 5.6 + Math.abs(i) * -1.4 + wd * 0.4}" width="2.8" height="1.6" fill="${c.n}"/>`;
    return { back: b, front: f };
  },
  armor(g, s, c) {
    const { cx, nw } = g; const { T, X, sh } = torso(g, s); const st = s.steel ?? mix('#6a7078', c.p, 0.25); const trim = s.trim ?? c.p; const light = s.light;
    let b = P(T, '#23262c', ink(1.2)) + bodyShade(g, s);
    b += P(d`M${cx - nw - 4} ${sh - 10} L${cx + nw + 4} ${sh - 10} L${cx + 25} ${sh - 2} L${cx + 23} 152 L${cx - 23} 152 L${cx - 25} ${sh - 2}Z`, st, ink(1)) + P(d`M${cx + 2} ${sh - 9} L${cx + 25} ${sh - 2} L${cx + 23} 152 L${cx + 3} 152Z`, '#000', op(0.22));
    b += L(d`M${cx} ${sh - 9} V152`, shade(st, 1.35), 1, 0.7) + L(d`M${cx - 24} ${sh + 8} L${cx + 24} ${sh + 8}`, trim, 2.2) + L(d`M${cx - 20} ${sh + 18} h40`, shade(st, 0.6), 0.9, 0.8);
    if (s.webbing) b += L(d`M${X(-30)} ${sh - 6} L${cx + 6} 152 M${X(30)} ${sh - 6} L${cx - 6} 152`, '#2a2d24', 3) + d`<rect x="${cx - 14}" y="${sh + 14}" width="7" height="8" rx="1" fill="#3a3d30"${ink(0.6)}/><rect x="${cx + 7}" y="${sh + 14}" width="7" height="8" rx="1" fill="#3a3d30"${ink(0.6)}/>`;
    const r = light ? 0.8 : 1;
    for (const sg of [-1, 1]) {
      b += P(d`M${X(sg * 54 * r)} ${sh + 16} C${X(sg * 55 * r)} ${sh - 4} ${X(sg * 40 * r)} ${sh - 13} ${X(sg * 23)} ${sh - 11} C${X(sg * 26)} ${sh} ${X(sg * 33 * r)} ${sh + 10} ${X(sg * 37 * r)} ${sh + 20}Z`, sg > 0 ? shade(st, 0.82) : shade(st, 1.1), ink(1));
      b += L(d`M${X(sg * 50 * r)} ${sh + 10} C${X(sg * 50 * r)} ${sh - 2} ${X(sg * 39 * r)} ${sh - 9} ${X(sg * 27)} ${sh - 8}`, trim, 1.6, 0.95) + L(d`M${X(sg * 44 * r)} ${sh - 4} q${-sg * 6} -4 ${-sg * 12} -4`, '#fff', 0.8, sg < 0 ? 0.5 : 0.15);
      if (s.trimGold) b += L(d`M${X(sg * 54 * r)} ${sh + 16} C${X(sg * 55 * r)} ${sh - 4} ${X(sg * 40 * r)} ${sh - 13} ${X(sg * 23)} ${sh - 11}`, GOLD, 1.2);
    }
    if (s.emblem === 'star') b += star(cx - 12, sh + 2, 3.4, c.a, ink(0.5));
    if (s.emblem === 'ring') b += C(cx - 12, sh + 2, 3, 'none', d` stroke="${c.a}" stroke-width="1.4"`);
    const f = P(d`M${cx - nw - 5} ${sh - 10} L${cx - nw - 3} ${sh - 21} Q${cx} ${sh - 17} ${cx + nw + 3} ${sh - 21} L${cx + nw + 5} ${sh - 10} Q${cx} ${sh - 5} ${cx - nw - 5} ${sh - 10}Z`, shade(st, 0.9), ink(1)) + L(d`M${cx - nw - 2} ${sh - 15} Q${cx} ${sh - 11} ${cx + nw + 2} ${sh - 15}`, shade(st, 1.4), 0.8, 0.7);
    return { back: b, front: f };
  },
  cloak(g, s, c) {
    const { cx, nw } = g; const { T, X, sh } = torso(g, s); const cloth = s.cloth ?? mix('#5a4434', c.p, 0.16); const cape = shade(cloth, 1.12); const fold = shade(cloth, 0.62); const scarf = s.scarfC ?? mix('#9a6a44', c.p, 0.15);
    let b = P(T, cloth, ink(1.2)) + bodyShade(g, s);
    if (s.hoodDown) b += P(d`M${cx - nw - 13} ${sh - 6} C${cx - nw - 12} ${sh - 24} ${cx + nw + 12} ${sh - 24} ${cx + nw + 13} ${sh - 6}Z`, shade(cloth, 0.8), ink(1));
    b += P(d`M-2 ${sh + 20} C${X(-46)} ${sh + 2} ${X(-30)} ${sh - 8} ${cx - nw - 5} ${sh - 12} L${cx + nw + 5} ${sh - 12} C${X(30)} ${sh - 8} ${X(46)} ${sh + 2} 122 ${sh + 20} L122 ${sh + 28} Q${cx} ${sh + 42} -2 ${sh + 28}Z`, cape, ink(1));
    b += L(d`M${X(-36)} ${sh + 4} q2 10 -1 ${sh > 0 ? 22 : 0} M${X(-16)} ${sh - 2} q2 14 0 32 M${X(16)} ${sh - 2} q-2 14 0 32 M${X(36)} ${sh + 4} q-2 10 1 22`, fold, 1, 0.8);
    if (s.fur) { let fr = `M-2 ${sh + 28}`; for (let i = 1; i <= 16; i++) { const t = i / 16; const x = -2 + 124 * t; const y = sh + 28 + Math.sin(Math.PI * t) * 14; fr += ` L${rn(x - 3.5)} ${rn(y + (i % 2 ? 4 : -1))} L${rn(x)} ${rn(y)}`; } b += L(fr, s.fur, 3) + L(fr, shade(s.fur, 1.3), 0.8, 0.8); }
    b += P(d`M${X(-28)} ${sh - 4} L${X(-21)} ${sh - 6} L${X(26)} 152 L${X(17)} 152Z`, '#4a3020', ink(0.8)) + d`<rect x="${X(-4)}" y="${sh + 24}" width="5" height="4" fill="#9a8a6a"${ink(0.6)}/>`;
    if (s.scrap) { // improvised armour: a riveted scrap plate strapped over the left shoulder
      b += P(d`M${X(-52)} ${sh + 14} L${X(-50)} ${sh + 1} L${X(-38)} ${sh - 7} L${X(-25)} ${sh - 8} L${X(-27)} ${sh + 3} L${X(-40)} ${sh + 9} L${X(-44)} ${sh + 18}Z`, '#6a625a', ink(1))
        + L(d`M${X(-48)} ${sh + 4} L${X(-30)} ${sh - 4}`, '#3a342e', 0.9, 0.8) + L(d`M${X(-42)} ${sh + 2} l1 8 M${X(-34)} ${sh - 2} l1 7`, '#8a4a2a', 1.4, 0.6)
        + [[-46, 8], [-40, -1], [-30, -4], [-43, 13]].map(([x, y]) => C(X(x), sh + y, 0.9, '#a8a098', ink(0.3))).join('');
    }
    b += C(X(-20), sh + 9, 4, shade(c.a, 0.45), ink(0.8)) + C(X(-20), sh + 9, 2, c.a);
    if (s.beads) for (let i = -4; i <= 4; i++) b += C(cx + i * 3.4, sh + 4 + (i * i) * 0.35, 1.3, i % 2 ? '#d8c8a0' : c.a, ink(0.4));
    let f = '';
    if (s.scarf !== false) f += P(d`M${cx - nw - 8} ${sh - 9} C${cx - nw - 7} ${sh - 23} ${cx + nw + 7} ${sh - 23} ${cx + nw + 8} ${sh - 9} C${cx + 8} ${sh - 1} ${cx - 8} ${sh - 1} ${cx - nw - 8} ${sh - 9}Z`, scarf, ink(1))
      + L(d`M${cx - nw - 6} ${sh - 14} Q${cx} ${sh - 9} ${cx + nw + 6} ${sh - 14} M${cx - nw - 4} ${sh - 19} Q${cx} ${sh - 14} ${cx + nw + 4} ${sh - 19}`, shade(scarf, 0.65), 0.9, 0.8)
      + P(d`M${cx + 5} ${sh - 6} L${cx + 13} ${sh + 18} L${cx + 6} ${sh + 17} L${cx + 1} ${sh - 4}Z`, shade(scarf, 0.9), ink(0.8));
    else f += P(d`M${cx - nw - 4} ${sh - 11} Q${cx} ${sh - 3} ${cx + nw + 4} ${sh - 11} L${cx + nw + 3} ${sh - 7} Q${cx} ${sh + 1} ${cx - nw - 3} ${sh - 7}Z`, shade(cloth, 0.8), ink(0.9));
    return { back: b, front: f };
  },
  flight(g, s, c) {
    const { cx, nw } = g; const { T, X, sh } = torso(g, s); const cloth = s.cloth ?? mix(c.p, '#4a5040', 0.55); const dark = shade(cloth, 0.6);
    let b = P(T, cloth, ink(1.2)) + bodyShade(g, s);
    for (const sg of [-1, 1]) b += P(d`M${cx + sg * 14} ${sh - 10} L${cx + sg * 21} ${sh - 9} L${cx + sg * 19} 152 L${cx + sg * 12} 152Z`, '#2a2c30', ink(0.8)) + d`<rect x="${cx + sg * 16.5 - 3.5}" y="${sh + 12}" width="7" height="5" fill="#8a929e"${ink(0.6)}/>`;
    b += L(d`M${cx} ${sh - 8} V152`, dark, 1.3) + d`<rect x="${X(-44)}" y="${sh + 2}" width="9" height="7" fill="${shade(c.p, 0.5)}" transform="rotate(-24 ${X(-40)} ${sh + 5})"${ink(0.7)}/>` + C(X(-40), sh + 5.5, 1.6, c.a);
    const f = P(d`M${cx - nw - 4} ${sh - 10} L${cx - nw - 1} ${sh - 18} L${cx - 1} ${sh - 9} L${cx - 5} ${sh - 3}Z`, shade(cloth, 1.1), ink(0.9)) + P(d`M${cx + nw + 4} ${sh - 10} L${cx + nw + 1} ${sh - 18} L${cx + 1} ${sh - 9} L${cx + 5} ${sh - 3}Z`, shade(cloth, 0.9), ink(0.9));
    return { back: b, front: f };
  },
  refugee(g, s, c) {
    const { cx, nw } = g; const { T, X, sh } = torso(g, s); const knit = s.cloth ?? mix(c.p, '#6a6058', 0.72);
    let b = P(T, knit, ink(1.2)) + bodyShade(g, s);
    for (let i = 0; i < 6; i++) b += L(d`M${cx - 18 + i * 7} ${sh - 4} v40`, shade(knit, 0.75), 0.7, 0.6);
    b += P(d`M-2 ${sh + 6} C${X(-44)} ${sh - 6} ${X(-30)} ${sh - 12} ${cx - nw - 6} ${sh - 12} C${cx - nw - 10} ${sh + 6} ${cx - 20} ${sh + 20} ${cx - 16} 152 L-2 152Z`, 'url(#fo)', ink(1))
      + P(d`M122 ${sh + 10} C${X(44)} ${sh - 4} ${X(32)} ${sh - 10} ${cx + nw + 6} ${sh - 11} C${cx + nw + 8} ${sh + 8} ${cx + 22} ${sh + 22} ${cx + 19} 152 L122 152Z`, 'url(#fo)', ink(1))
      + L(d`M${X(-40)} ${sh + 4} l6 6 l-3 8 M${X(-26)} ${sh} l2 10 l6 6 M${X(34)} ${sh + 4} l-5 7 l3 9`, '#fff6d8', 0.8, 0.8) + L(d`M${X(-34)} ${sh + 10} l4 10 M${X(40)} ${sh + 14} l-4 9`, '#8a7a4a', 0.8, 0.7);
    const f = P(d`M${cx - nw - 4} ${sh - 11} Q${cx} ${sh - 2} ${cx + nw + 4} ${sh - 11} L${cx + nw + 3} ${sh - 6} Q${cx} ${sh + 3} ${cx - nw - 3} ${sh - 6}Z`, shade(knit, 0.85), ink(0.9));
    return { back: b, front: f, defs: '<linearGradient id="fo" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#e8d48a"/><stop offset="0.45" stop-color="#b89a4a"/><stop offset="0.7" stop-color="#f4e8b8"/><stop offset="1" stop-color="#9a8040"/></linearGradient>' };
  },
  rough(g, s, c) {
    const { cx, nw } = g; const { T, X, sh } = torso(g, s); const cloth = s.cloth ?? mix('#3a3434', c.p, 0.18);
    let b = P(d`M${cx - nw - 14} ${sh - 6} C${cx - nw - 13} ${sh - 25} ${cx + nw + 13} ${sh - 25} ${cx + nw + 14} ${sh - 6}Z`, shade(cloth, 0.75), ink(1));
    b += P(T, cloth, ink(1.2)) + bodyShade(g, s) + L(d`M${cx - 5} ${sh} v18 M${cx + 5} ${sh} v16`, '#d8d0c0', 1, 0.9);
    b += P(d`M${X(-50)} ${sh + 8} L${X(-38)} ${sh + 2} L${X(-36)} ${sh + 9} L${X(-48)} ${sh + 16}Z`, c.p, ink(0.8)) + L(d`M${X(-46)} ${sh + 9} l6 -3`, '#fff', 1, 0.8);
    const f = P(d`M${cx - nw - 6} ${sh - 14} Q${cx} ${sh - 8} ${cx + nw + 6} ${sh - 14} L${cx + nw + 5} ${sh - 7} L${cx} ${sh + 9} L${cx - nw - 5} ${sh - 7}Z`, s.bandana ?? c.p, ink(1)) + L(d`M${cx - 8} ${sh - 7} l1 1 M${cx - 2} ${sh - 4} l1 1 M${cx + 4} ${sh - 6} l1 1 M${cx} ${sh + 1} l1 1`, '#fff', 1, 0.7);
    return { back: b, front: f };
  },
};

// ---------- assemble ----------
function draw(s) {
  const c = FACTION[s.race]; const g = geom(s);
  const sk = { base: s.skin, sh: shade(mix(s.skin, c.p, 0.1), 0.74), deep: shade(s.skin, 0.5), hl: shade(s.skin, 1.2), line: shade(s.skin, 0.52) };
  const hair = HAIR[s.hair ?? 'none'](g, s, c); const out = OUTFIT[s.outfit](g, s, c); const hd = s.hood ? hood(g, s) : null; const bd = beard(g, s, sk);
  const { X, sh, B } = torso(g, s);
  const parts = [
    defs(g, s, c, (hair.defs ?? '') + (out.defs ?? '')), background(s, c), hd?.back ?? '', hair.back ?? '', out.back,
    neck(g, s, sk), out.front ?? '', ears(g, s, sk), head(g, s, sk), P(headPath(g), 'none', ink(1.1)), L(rimPath(g), c.a, 1.2, 0.7),
    ...[-1, 1].map((sg) => eye(g, s, sg, sk)), ...[-1, 1].map((sg) => brow(g, s, sg)), nose(g, s, sk), ageLines(g, s, sk), bd.under, mouth(g, s, sk), bd.over,
    scars(g, s, sk), marks(g, s, sk, c), hair.front ?? '', hd?.front ?? '', ...(s.gear ?? []).map((k) => GEAR[k](g, s, c)), hair.over ?? '',
    L(torso(g, s).rim, c.n, 1.4, 0.6), frame(c),
  ];
  void B;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 150">${parts.join('')}</svg>\n`;
}

// ---------- characters (ids = keys of data/campaign/characters.json) ----------
const CHARACTERS = {
  // Mercury: hero, deputy, comms, engineers, scouts, the Protector and his guard
  ilja: { race: 'mercury', skin: '#c89a7a', iris: '#5b6e4e', hair: 'tousled', hc: '#2a2420', outfit: 'rebel', jawW: 16.5, chinW: 6, eyeOpen: 0.85, eyeTilt: 0.4,
    browIn: 1.5, browOut: -0.5, browTh: 2.4, beard: 'stubble', scars: [[-15, 7, -9, 19]], marks: ['sunburn'], gear: ['earpiece'] },
  mira: { race: 'mercury', female: true, skin: '#d9a67c', iris: '#6b4a2e', hair: 'ponytail', hc: '#5a3a28', outfit: 'rebel', strap: false, open: true, bust: 1.7, bustY: 3, shY: 118, mouth: 'smile', browIn: -0.3,
    marks: ['freckles', 'sunburn'], blush: true, gear: ['earpiece'], look: 0.4 },
  dispatcher: { race: 'mercury', skin: '#e0b896', iris: '#3d5a78', hair: 'sidePart', hc: '#6a5038', outfit: 'rebel', strap: false, faceW: 22, jawW: 17, mouth: 'open',
    openH: 2.4, age: 0.45, glasses: 'rect', gear: ['glasses', 'headset'] },
  engineer: { race: 'mercury', skin: '#d4a882', iris: '#5a6a7a', hair: 'messy', hc: '#8a8478', outfit: 'rebel', strap: false, star: false, hiVis: true, beard: 'beardShort',
    beardC: '#9a948a', age: 0.65, eyeOpen: 0.8, browIn: -0.8, browOut: 0.8, bushy: true, mouth: 'frown', marks: ['soot', 'sunburn'], gear: ['goggles'] },
  scout: { race: 'mercury', skin: '#b88a68', iris: '#3a3a3a', hair: 'buzz', hc: '#3a2a20', outfit: 'armor', light: true, webbing: true, faceW: 19.5, jawW: 14.5, chin: 97,
    eyeOpen: 1.05, browIn: 0.8, marks: ['facepaint', 'sunburn'], gear: ['monocular'] },
  protector: { race: 'mercury', skin: '#e2c0a2', iris: '#9ab8d8', hair: 'slick', hc: '#c8ccd2', browC: '#9a9ea6', outfit: 'regal', faceW: 19.5, jawW: 13,
    chinW: 5, chin: 100, top: 29, eyeOpen: 0.75, eyeTilt: 0.8, browIn: 0.8, browOut: -1.5, browTh: 1.6, noseY: 78, noseW: 3.4, mouth: 'smirk', mouthW: 5.6, lipU: 1,
    lipL: 1.2, age: 0.7, hollow: true },
  loyalist: { race: 'mercury', skin: '#c49474', iris: '#4a3a2a', hair: 'crew', hc: '#1e1a18', outfit: 'armor', trimGold: true, emblem: 'star', faceW: 22.5, jawW: 18.5,
    chinW: 7.5, chin: 99, eyeOpen: 0.8, browIn: 2, browTh: 2.8, mouth: 'grim', scars: [[-6, 9, 6, 5]], age: 0.35, broad: 1.08, neckW: 11, marks: ['cleft'] },
  mercuryCommander: { race: 'mercury', skin: '#efcfb4', faceW: 20.5, jawW: 15.5, iris: '#3e7fa8', hair: 'undercut', hc: '#e4e0d4', browC: '#a89e8a', outfit: 'armor', emblem: 'star', steel: '#5a5a62', webbing: true,
    eyeTilt: 0.6, browIn: 1, mouth: 'grim', marks: ['burn'] },
  // Venus (Z)
  selene: { race: 'venus', female: true, skin: '#e6bfa0', iris: '#7a5a2a', hair: 'bun', hc: '#9c9ca0', streak: '#e2e2e6', browC: '#7a7a80', outfit: 'venus', wideCollar: true,
    chin: 98.5, eyeOpen: 1.05, browIn: -0.2, mouth: 'soft', age: 0.5, gear: ['goggles'], gogY: 31, look: -0.3 },
  daren: { race: 'venus', skin: '#a9744f', iris: '#3a2a1a', hair: 'shaved', hc: '#1a1a1e', outfit: 'armor', steel: '#6e655a', emblem: 'ring', faceW: 22.5, jawW: 19, chinW: 8,
    eyeOpen: 0.8, browIn: 2, browTh: 3, beard: 'stubble', scars: [[7, -13, 11, 3]], mouth: 'grim', age: 0.4, broad: 1.1, neckW: 11 },
  venusCommander: { race: 'venus', skin: '#d8a880', iris: '#6a4a2a', outfit: 'regal', beard: 'beardNeat', hc: '#3a2c22', beardC: '#4a3a2e', faceW: 21.5,
    jawW: 17, eyeOpen: 0.85, browIn: 1, browTh: 2.4, age: 0.5, capShade: true, gear: ['helmetOpen'] },
  venusObserver: { race: 'venus', female: true, skin: '#c69a78', iris: '#4a7a6a', hair: 'asymBob', hc: '#2a2226', streak: '#b84dff', outfit: 'venus', open: true, bust: 1.15, shY: 119, tee: '#2a2236', faceW: 19, chin: 96,
    eyeOpen: 1.1, browIn: 0.2, mouth: 'flat', gear: ['hudVisor'], earring: true },
  // Earth (X)
  reyes: { race: 'earth', skin: '#8a5a3c', iris: '#2a1e14', hair: 'cropGrey', hc: '#2a2624', temples: '#9a968e', outfit: 'officer', rank: 'chevron', ribbons: 5, beard: 'mustache',
    beardC: '#4a4440', faceW: 22, jawW: 18, chinW: 7.5, eyeOpen: 0.75, heavyLid: true, bags: true, browIn: 0.2, browOut: 0.9, mouth: 'flat', age: 0.55, capShade: true,
    gear: ['peakedCap'] },
  lena: { race: 'earth', female: true, skin: '#f0c8a4', iris: '#5a8ab0', hair: 'bob', hc: '#b08a54', browC: '#7a5a34', outfit: 'officer', rank: 'bars', ribbons: 2,
    mouth: 'smirk', eyeTilt: 0.5, browIn: 0.6, browOut: -1, lipC: '#b0525a', gear: ['earpiece'], look: 0.6 },
  earthCommander: { race: 'earth', skin: '#d8b08e', iris: '#4a4a52', hair: 'buzz', hc: '#5a4a3a', outfit: 'officer', rank: 'bars', ribbons: 4, faceW: 22, jawW: 19, chinW: 8.5,
    mouth: 'frown', browIn: 1.4, browTh: 2.4, age: 0.45, marks: ['cleft'], gear: ['beret'] },
  councilHawk: { race: 'earth', skin: '#e4c0a4', iris: '#6a6a6a', hair: 'bald', bald: true, hc: '#c8c4bc', browC: '#b8b4ac', bushy: true, outfit: 'suit', tie: '#1c3a8a',
    hook: true, browIn: 2, browTh: 2.6, eyeOpen: 0.7, mouth: 'frown', age: 0.85, noseW: 4.4, mouthW: 6.6, hollow: true },
  earthHQ: { race: 'earth', female: true, skin: '#d9b394', iris: '#4a5a6a', hair: 'tightBun', hc: '#7a7672', browC: '#5a5652', outfit: 'officer', rank: 'bars', ribbons: 6,
    age: 0.55, mouth: 'flat', browIn: 0.6, gear: ['headset'], faceW: 20 },
  rebelLeader: { race: 'earth', skin: '#b07a58', iris: '#2a1a10', hair: 'mohawk', hc: '#1a1414', tips: '#c0392b', outfit: 'rough', faceW: 20, jawW: 15.5, chin: 97,
    mouth: 'open', openH: 3.6, browIn: 2.2, eyeOpen: 1.1, beard: 'stubble', earring: true, scars: [[-4, -15, 0, -11]] },
  colonialPolice: { race: 'earth', skin: '#ecc4a8', iris: '#6a8aa0', hc: '#a0522d', beard: 'stubble', outfit: 'armor', steel: '#3a3e48', jawW: 18, chinW: 7.5,
    mouth: 'grim', browIn: 1.2, eyeOpen: 0.85, capShade: true, gear: ['riotHelmet'] },
  colonist: { race: 'earth', female: true, skin: '#c8a080', iris: '#5a4030', hair: 'headscarf', hc: '#3a2a20', scarf: '#7a6a5a', outfit: 'refugee', eyeOpen: 0.9, browIn: -1,
    browOut: 0.8, mouth: 'frown', age: 0.5, marks: ['dirt'], faceW: 19 },
  artilleryOfficer: { race: 'earth', skin: '#f0c8a8', iris: '#4a7ab0', hair: 'crew', hc: '#c8a868', browC: '#9a7a48', outfit: 'officer', rank: 'chevron', faceW: 22.5, jawW: 19,
    chinW: 8, mouth: 'flat', browIn: 1, broad: 1.1, gear: ['earmuffs'] },
  // Mars (Y): native clans and the colonial administration
  kaja: { race: 'mars', female: true, skin: '#6b4429', iris: '#3a2a14', hair: 'braid', hc: '#141216', outfit: 'cloak', hood: '#5e4a3c', hoodTrim: '#ff9a6b',
    scars: [[14, 6, 9, 18]], marks: ['tattoo', 'dust'], scrap: true, mouth: 'grim', eyeOpen: 0.8, browIn: 1.6, browTh: 1.9, faceW: 20, jawW: 14.5 },
  arin: { race: 'mars', skin: '#8a5a3c', iris: '#4a3020', hair: 'messy', hc: '#4a3426', beard: 'beardShort', beardC: '#3a2a1e', outfit: 'cloak', scarfC: '#4a6a4a', scrap: true,
    marks: ['dust'], scars: [[-14, 10, -10, 17]], faceW: 20, chin: 100,
    mouth: 'smirk', eyeOpen: 1, browIn: 0, gear: ['goggles'], look: 0.4 },
  colonialGovernor: { race: 'mars', skin: '#f0caa8', iris: '#5a5a5a', hair: 'receding', hc: '#8a7a68', outfit: 'suit', sash: '#c0392b', faceW: 24, jawW: 21, chinW: 9, chin: 100,
    neckW: 12, mouth: 'smirk', eyeOpen: 0.75, age: 0.6, marks: ['doubleChin', 'mole'], glasses: 'round', gear: ['glasses'], broad: 1.08 },
  clanElder: { race: 'mars', skin: '#7a5034', iris: '#8a7a5a', hair: 'long', hc: '#e4e0d8', browC: '#d8d4cc', bushy: true, beard: 'beardFull', outfit: 'cloak', scarf: false,
    beads: true, hood: '#4a4038', age: 1, eyeOpen: 0.65, browTh: 2.6, browIn: 0.4, mouth: 'flat', marks: ['tattoo', 'dust'], skinLine: '#4a2a18' },
  marsCommander: { race: 'mars', skin: '#b88a6a', beard: 'stubble', jawW: 17, iris: '#4a4a3a', hair: 'cropGrey', hc: '#8a8a86', browC: '#5a5a56', outfit: 'officer', cloth: '#4a2622',
    trim: '#ff9a6b', rank: 'bars', ribbons: 4, mouth: 'grim', browIn: 1.2, age: 0.4, scars: [[13, 4, 17, 13]], marks: ['dust'], gear: ['cyberEye'] },
  councilChair: { race: 'mars', skin: '#9a6a4a', iris: '#3a2a1a', hair: 'sidePart', hc: '#8a8580', browC: '#5a5450', outfit: 'suit', tie: '#8a2a22', faceW: 20, jawW: 14.5,
    chin: 100, eyeOpen: 0.7, eyeTilt: 0.3, mouth: 'smile', age: 0.6, hollow: true },
  radicalLeader: { race: 'mars', female: true, skin: '#8a5434', iris: '#2a1a0a', hair: 'shavedTattoo', hc: '#1a1210', outfit: 'cloak', hoodDown: true, scarf: false,
    marks: ['warpaint', 'dust'], scars: [[-15, 8, -11, 16]], scrap: true, mouth: 'open', openH: 3.4, browIn: 2.2, eyeOpen: 1.05, gear: ['respirator'] },
  radicalBor: { race: 'mars', skin: '#7a4c30', iris: '#2a1a0a', hair: 'shaved', hc: '#2a2018', outfit: 'cloak', scarfC: '#3a3438', hood: '#2e2a2e', torn: true, beard: 'stubble',
    scars: [[6, -13, 10, 3]], marks: ['tattoo', 'dust'], mouth: 'grim', eyeOpen: 0.7, browIn: 2.4, browTh: 3, faceW: 20, chin: 100, jawW: 16.5 },
  clanChief: { race: 'mars', skin: '#7f4f33', iris: '#4a3a2a', hc: '#5a4a3a', beard: 'beardBraided', outfit: 'cloak', fur: '#8a7a64', hood: '#5a3e30', scarf: false,
    beads: true, scrap: true, marks: ['dust'], scars: [[-14, -2, -9, 9]], faceW: 23.5, jawW: 20, chin: 97, eyeOpen: 1.05, browIn: 1.4, browTh: 2.8, mouth: 'grim', age: 0.55, broad: 1.1 },
  redFleet: { race: 'mars', skin: '#c09070', iris: '#4a5a3a', hc: '#3a2a20', beard: 'stubble', outfit: 'flight', marks: ['dust'], scars: [[10, 8, 14, 15]], mouth: 'flat', browIn: 0.6, capShade: true, gear: ['flightHelmet'] },
};

const ids = Object.keys(CHARACTERS);
let total = 0;
for (const id of ids) { const svg = draw(CHARACTERS[id]); total += svg.length; writeFileSync(join(OUT, `${id}.svg`), svg, 'utf8'); console.log(`${id}.svg ${(svg.length / 1024).toFixed(1)} kB`); }
const index = `// Steel Men – drawn campaign portraits (block P1). GENERATED by draw.mjs (node src/ui/campaign/portraits/draw.mjs) – do not edit by hand.
// Registry of the characters (data/campaign/characters.json ids) that have a hand-drawn SVG <id>.svg (viewBox 120×150) next to this file.
// Portrait.js shows the drawn file when the id is listed here, otherwise its generated portrait – no request for missing files.
export const DRAWN_PORTRAIT_IDS = Object.freeze([
${ids.map((id) => `  '${id}',`).join('\n')}
]);
const DRAWN = new Set(DRAWN_PORTRAIT_IDS);
// [AI portraits] AI-rendered <id>.jpg (240×300, tools/portraits-ai) replaces the SVG except for these ids
const SVG_ONLY = new Set([]);

/** URL of the drawn portrait of a character id, or null (the caller keeps the generated renderer) */
export function drawnPortraitUrl(id) {
  if (typeof id !== 'string' || !DRAWN.has(id)) return null;
  return new URL(\`./\${id}.\${SVG_ONLY.has(id) ? 'svg' : 'jpg'}\`, import.meta.url).href;
}
`;
writeFileSync(join(OUT, 'index.js'), index, 'utf8');
// classic-script copy of the id list for tools/portrait-gallery.html opened straight from disk (file:// blocks ES modules)
writeFileSync(join(OUT, 'ids.js'), `// GENERATED by draw.mjs – id list for tools/portrait-gallery.html without a server (not used by the game)\nwindow.STEEL_MEN_DRAWN_PORTRAITS = ${JSON.stringify(ids)};\n`, 'utf8');
console.log(`${ids.length} portraits, ${(total / 1024).toFixed(1)} kB total`);
