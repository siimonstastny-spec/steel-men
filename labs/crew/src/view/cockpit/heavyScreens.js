// STEEL MEN: Crew - block C44: the Mars heavy console's screens (atlas profile 'heavy', COCKPIT_HEAVY_SCREENS), painted by
// InstrumentPainter (functions take the painter: its canvas, fonts, cached values and helpers). Opaque CRTs: dark
// background, faint scan lines on the better tiers, a rounded inner outline (the model's frame covers the corners),
// red-orange content:
//   hvRadar  - square radar with a grid, contacts clamped to the square (painter.squareClamp)
//   hvMech   - the own mech parts (front view) by state + the armour share (parts' remaining hit points)
//   hvHammer - the readiness blocks of the arm without the counter (label = its weapon or its state)
//   hvHeat   - heat blocks (warning colour while overheated)
//   hvDigit0..2 - the roller counter: ammo of the first arm with a magazine (hundreds, tens, units), dashes without one
// Values the simulation does not have are not drawn. No allocation per repaint except the canvas' own strings.

import { litOf } from './hudValues.js';

const DIGITS = '0123456789';
const COUNTER_MAX = 999;
const TEN = 10;

/**
 * Arms the heavy console shows -> out { counter, hammer } (indices into p.arms, -1 = none): counter = the arm with a
 * magazine on the lowest mount, hammer = the other arm on the lowest mount
 */
export function heavyArms(p, out) {
  out.counter = -1;
  out.hammer = -1;
  let cm = Infinity, hm = Infinity;
  for (let i = 0; i < p.arms.length; i++) {
    const a = p.arms[i];
    if (a.weapon.magazine > 0 && a.mount.index < cm) { cm = a.mount.index; out.counter = i; }
  }
  for (let i = 0; i < p.arms.length; i++) {
    if (i === out.counter) continue;
    const m = p.arms[i].mount.index;
    if (m < hm) { hm = m; out.hammer = i; }
  }
  return out;
}

/**
 * Starts a heavy screen in atlas rect r: background, scan lines (tier), rounded inner outline. Sets P.padX / P.padY =
 * the content margins (padSafe x the corner margins `safe`)
 */
function begin(P, r, small) {
  const ctx = P.ctx, hc = P.hc;
  ctx.save();
  ctx.beginPath();
  ctx.rect(r.x, r.y, r.w, r.h);
  ctx.clip();
  ctx.fillStyle = hc.background;
  ctx.fillRect(r.x, r.y, r.w, r.h);
  if (P.hvScan > 0) {
    const step = Math.max(2, P.hvScan * r.h);
    ctx.globalAlpha = hc.scanAlpha;
    ctx.fillStyle = '#000000';
    for (let y = r.y; y < r.y + r.h; y += step) ctx.fillRect(r.x, y, r.w, 1);
    ctx.globalAlpha = 1;
  }
  const sf = small ? hc.safe.small : hc.safe.large;
  P.padX = sf[0] * r.w * hc.padSafe;
  P.padY = sf[1] * r.h * hc.padSafe;
  const lw = Math.max(1, hc.inner.width * r.h);
  P.roundRect(r.x + sf[0] * r.w, r.y + sf[1] * r.h, r.w - 2 * sf[0] * r.w, r.h - 2 * sf[1] * r.h, hc.corner * r.h);
  ctx.globalAlpha = hc.inner.alpha;
  ctx.strokeStyle = hc.glow;
  ctx.lineWidth = lw;
  ctx.stroke();
  ctx.globalAlpha = 1;
  ctx.textBaseline = 'middle';
}

/** A row of n square-ish blocks from x0 over width w at centre y (height h), `lit` of them in `on` */
function blockRow(P, x0, w, y, h, n, lit, on) {
  const ctx = P.ctx, hc = P.hc;
  const bw = w / (n + (n - 1) * hc.blocks.gap), step = bw * (1 + hc.blocks.gap);
  for (let i = 0; i < n; i++) {
    ctx.fillStyle = i < lit ? on : hc.off;
    ctx.fillRect(x0 + i * step, y - h / 2, bw, h);
  }
}

/** hvRadar: square radar with a grid (halves), contacts clamped to the square */
export function drawHeavyRadar(P, r, torsoYaw) {
  const ctx = P.ctx, hc = P.hc, Rd = hc.radar;
  begin(P, r, false);
  const R = Rd.r * r.h, cx = r.x + r.w / 2, cy = r.y + r.h / 2;
  const ref = (2 * R) / P.cfg.radarDiscShare;
  ctx.lineWidth = Math.max(1, P.cfg.lineWidth * ref);
  ctx.strokeStyle = hc.glow;
  ctx.globalAlpha = Rd.gridAlpha;
  ctx.beginPath();
  ctx.moveTo(cx, cy - R); ctx.lineTo(cx, cy + R);
  ctx.moveTo(cx - R, cy); ctx.lineTo(cx + R, cy);
  ctx.moveTo(cx - R / 2, cy - R); ctx.lineTo(cx - R / 2, cy + R);
  ctx.moveTo(cx + R / 2, cy - R); ctx.lineTo(cx + R / 2, cy + R);
  ctx.moveTo(cx - R, cy - R / 2); ctx.lineTo(cx + R, cy - R / 2);
  ctx.moveTo(cx - R, cy + R / 2); ctx.lineTo(cx + R, cy + R / 2);
  ctx.stroke();
  ctx.globalAlpha = 1;
  ctx.strokeRect(cx - R, cy - R, 2 * R, 2 * R);
  P.squareClamp = true;
  P.drawRadarDisc(cx, cy, R, ref, torsoYaw, P.hvPal, false);
  P.squareClamp = false;
  P.end();
}

/** hvMech: the own mech parts (front view) as translucent outlined boxes by state, the armour share to the right */
export function drawHeavyMech(P, r) {
  const ctx = P.ctx, hc = P.hc, Mc = hc.mech, f = P.hvFonts.hvMech;
  begin(P, r, false);
  const sm = P.schem;
  const areaW = r.w * Mc.area - P.padX, areaH = r.h - 2 * Mc.pad * r.h;
  const k = Math.min(areaW / (sm.maxX - sm.minX), areaH / sm.maxY);
  const x0 = r.x + P.padX + (areaW - (sm.maxX - sm.minX) * k) / 2;
  const y0 = r.y + (r.h - sm.maxY * k) / 2;
  const parts = P.sim.player.def.parts;
  ctx.lineWidth = Math.max(1, Mc.lineWidth * r.h);
  for (let i = 0; i < parts.length; i++) {
    const b = parts[i].box;
    const st = P.partState[i];
    const color = st <= 0 ? hc.glow : st === 1 ? hc.hot : st === 2 ? hc.warn : hc.off;
    const x = x0 + (b[0] - sm.minX) * k, y = y0 + (sm.maxY - b[4]) * k;
    const w = Math.max(1, (b[3] - b[0]) * k - 1), h = Math.max(1, (b[4] - b[1]) * k - 1);
    ctx.globalAlpha = Mc.fillAlpha;
    ctx.fillStyle = color;
    ctx.fillRect(x, y, w, h);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = color;
    ctx.strokeRect(x, y, w, h);
  }
  const tx = r.x + Mc.textX * r.w, tw = r.w * (1 - Mc.area) - P.padX;
  ctx.textAlign = 'center';
  P.label(P.textUp.armor, tx, r.y + r.h * 0.34, f.font, hc.glow, tw);
  P.label(`${P.v.armor} %`, tx, r.y + r.h * 0.66, f.value, hc.light, tw);
  P.end();
}

/** hvHammer: label (weapon or state) over the readiness blocks of the hammer arm; nothing lit without such an arm */
export function drawHeavyHammer(P, r) {
  const hc = P.hc, B = hc.blocks, f = P.hvFonts.hvHammer;
  const p = P.sim.player;
  begin(P, r, true);
  const x0 = r.x + P.padX, w = r.w - 2 * P.padX;
  const ai = P.hvArms.hammer;
  let lit = 0, color = hc.glow;
  if (ai >= 0) {
    const arm = p.arms[ai];
    const sig = P.armSig[ai];
    const state = sig % 4;
    const steps = P.hud.lockRingSteps;
    const tx = P.textUp;
    const text = state === 3 ? tx.lost : state === 1 ? tx.reloading : state === 2 ? tx.overheat : P.armLabelsUp[ai];
    P.ctx.textAlign = 'center';
    P.label(text, r.x + r.w / 2, r.y + B.labelY * r.h, f.font, state >= 2 ? hc.warn : state === 1 ? hc.hot : hc.glow, w);
    const fill = state >= 2 ? 0 : (Math.floor(sig / 4) % (steps + 1)) / steps;
    lit = state === 3 ? 0 : Math.round(fill * B.n);
    color = state === 1 ? hc.hot : hc.glow;
    if (!arm.alive) lit = 0;
  }
  blockRow(P, x0, w, r.y + B.y * r.h, B.h * r.h, B.n, lit, color);
  P.end();
}

/** hvHeat: label over the heat blocks (warning colour + overheat label while overheated) */
export function drawHeavyHeat(P, r) {
  const hc = P.hc, B = hc.blocks, f = P.hvFonts.hvHeat, v = P.v;
  begin(P, r, true);
  const x0 = r.x + P.padX, w = r.w - 2 * P.padX;
  P.ctx.textAlign = 'center';
  P.label(v.hot ? P.textUp.overheat : P.textUp.heat, r.x + r.w / 2, r.y + B.labelY * r.h, f.font, v.hot ? hc.warn : hc.glow, w);
  blockRow(P, x0, w, r.y + B.y * r.h, B.h * r.h, hc.heat.n, litOf(v.heat / P.hud.percent, hc.heat.n), v.hot ? hc.warn : hc.hot);
  P.end();
}

/** hvDigit<i>: one roller of the counter (i 0 = hundreds); P.v.hvAmmo < 0 = a dash */
export function drawHeavyDigit(P, r, i) {
  const ctx = P.ctx, hc = P.hc;
  ctx.save();
  ctx.beginPath();
  ctx.rect(r.x, r.y, r.w, r.h);
  ctx.clip();
  ctx.fillStyle = hc.background;
  ctx.fillRect(r.x, r.y, r.w, r.h);
  const ammo = P.v.hvAmmo;
  let ch = hc.digit.dash;
  if (ammo >= 0) {
    const n = Math.min(COUNTER_MAX, ammo);
    const div = i === 0 ? TEN * TEN : i === 1 ? TEN : 1;
    ch = DIGITS[Math.floor(n / div) % TEN];
  }
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  P.label(ch, r.x + r.w / 2, r.y + r.h / 2, P.hvDigitFont, hc.light, r.w);
  P.end();
}
