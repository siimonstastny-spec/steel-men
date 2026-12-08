// STEEL MEN: Crew - block C32: control targets on the glass (HUD levels light / clear, touch only; drawing T, ctlRing).
// A translucent shape of the faction's style (data/cockpit.json glass.ring: circle / square / hexagon / [C41] diamond,
// its dots along the upper edges; [C44] the Mars square of drawing ctlSq, its square dots in a row above the top edge)
// exactly on the
// touch zones: legs = the move joystick zone (layout.moveLever, joystickRadius), weapons = its mirror on the aim half.
// Inner shape = the joystick knob's size. Dots over the top: legs = legs health, weapons = ready missiles (no missile
// weapon: one dot per weapon arm, lit when ready). Label under each target.
//
// Two small canvases (one per target, sized to the shape + dots + label), pointer-events none. Redrawn on layout and
// when a lit count changed, at most COCKPIT_RINGS.redrawHz per second (graphics tier). No allocation per frame.

import { COCKPIT_RINGS } from '../../config.js';
import { el } from '../dom.js';
import { legsShare, litOf, missileReadout } from './hudValues.js';

const TAU = Math.PI * 2;
const HEX_TOP = -Math.PI / 2;   // [C37] pointy-top hexagon: the first corner straight up (drawing T, hexPts)

/**
 * Path of a shape of "radius" r at (x, y): circle, square (half side r x squareShare; [C44] COCKPIT_RINGS.square.halfShare
 * for the zone, 1 for the knob), [C37] pointy-top hexagon (corner radius r x hexShare, COCKPIT_RINGS.hexRadiusShare),
 * [C41] rhombus (COCKPIT_RINGS.diamond: corners r x radiusShare up / down, x halfWidth of that sideways)
 */
function shapePath(ctx, shape, x, y, r, hexShare = 1, squareShare = 1) {
  ctx.beginPath();
  if (shape === 'square') { const h = r * squareShare; ctx.rect(x - h, y - h, 2 * h, 2 * h); return; }
  if (shape === 'diamond') {
    const D = COCKPIT_RINGS.diamond;
    const R = r * D.radiusShare, hw = R * D.halfWidth;
    ctx.moveTo(x, y - R); ctx.lineTo(x + hw, y); ctx.lineTo(x, y + R); ctx.lineTo(x - hw, y);
    ctx.closePath();
    return;
  }
  if (shape === 'hexagon') {
    const R = r * hexShare;
    for (let i = 0; i < 6; i++) {
      const a = HEX_TOP + (i * TAU) / 6;
      if (i === 0) ctx.moveTo(x + R * Math.cos(a), y + R * Math.sin(a));
      else ctx.lineTo(x + R * Math.cos(a), y + R * Math.sin(a));
    }
    ctx.closePath();
    return;
  }
  ctx.arc(x, y, r, 0, TAU);
}

export class ControlRings {
  /**
   * @param {HTMLElement} parent  touch overlay root
   * @param {(key: string) => string} t
   * @param {object} sim          ArenaSim (read only)
   * @param {{ glow: string, ring: string }} glass  the faction's glass style
   * @param {string} tier         'full' | 'reduced' | 'minimal' (graphics)
   * @param {Element|null} before the targets are inserted before this child (under the floating joystick)
   */
  constructor(parent, t, sim, glass, tier, before = null) {
    this.before = before;
    const c = COCKPIT_RINGS;
    this.cfg = c;
    this.sim = sim;
    this.glow = glass.glow;
    this.shape = glass.ring;
    this.redrawMs = 1000 / (c.redrawHz[tier] ?? c.redrawHz.full);
    this.ratioMax = c.pixelRatioMax[tier] ?? c.pixelRatioMax.full;
    const up = (s) => String(s).toLocaleUpperCase();
    this.rings = [
      this.makeRing(parent, up(t('arena.glass.legs'))),
      this.makeRing(parent, up(t('arena.glass.weapons'))),
    ];
    this.readout = { ready: 0, total: 0, missiles: false };
    this.lastDraw = -Infinity;
    this.placed = false;
  }

  makeRing(parent, label) {
    const canvas = el('canvas', 'smc-ctl-ring');
    parent.insertBefore(canvas, this.before);
    Object.assign(canvas.style, { position: 'absolute', left: '0', top: '0', pointerEvents: 'none' });
    return { canvas, ctx: canvas.getContext('2d'), label, x: 0, y: 0, r: 1, knob: 1, hw: 1, top: 1, h: 1, n: -1, lit: -1, dirty: true };
  }

  /** Control layout changed (resize, settings): place both targets on the joystick zone and its mirror */
  layout(L) {
    const c = this.cfg;
    const ratio = Math.min(this.ratioMax, globalThis.devicePixelRatio || 1);
    for (let i = 0; i < 2; i++) {
      const g = this.rings[i];
      g.x = i === 0 ? L.moveLever.x : L.w - L.moveLever.x;
      g.y = L.moveLever.y;
      g.r = L.joystickRadius;
      g.knob = (L.joystickRadius * L.joystickKnobShare) / 2;
      const r = g.r;
      g.labelPx = Math.max(c.labelMinPx, r * c.labelShare);
      g.font = c.font.replace('{px}', String(Math.round(g.labelPx)));
      g.ctx.font = g.font;
      const labelW = g.ctx.measureText(g.label).width;
      const line = Math.max(c.lineMinPx, r * c.widthShare);
      const dotR = r * (c.dotRadiusShare[this.shape] ?? c.dotRadiusShare.circle);
      const body = this.shape === 'square' ? r * c.square.halfShare * Math.SQRT2 : this.shape === 'hexagon' ? r * c.hexRadiusShare
        : this.shape === 'diamond' ? r * c.diamond.radiusShare : r;   // [C37] / [C41] / [C44]
      const dots = this.shape === 'diamond' ? r * (c.diamond.radiusShare + c.diamond.dotLift + c.diamond.dotHalf * Math.SQRT2)
        : this.shape === 'square' ? r * (c.square.halfShare + c.square.dotLift + c.square.dotHalf)   // [C44] row above the top
          : dotR + r * c.dotSizeShare;   // [C41] rhombus: dots above its upper edges
      const outer = Math.max(dots, body) + line;
      g.hw = Math.ceil(Math.max(outer, labelW / 2 + c.labelPad));
      g.top = Math.ceil(outer);
      g.h = g.top + Math.ceil(r * c.labelBelowShare + g.labelPx / 2 + c.labelPad);
      g.ratio = ratio;
      g.canvas.width = Math.round(2 * g.hw * ratio);
      g.canvas.height = Math.round(g.h * ratio);
      g.canvas.style.width = `${2 * g.hw}px`;
      g.canvas.style.height = `${g.h}px`;
      g.canvas.style.transform = `translate(${g.x - g.hw}px, ${g.y - g.top}px)`;
      g.dirty = true;
    }
    this.placed = true;
    this.lastDraw = -Infinity;
  }

  /** @param {number} now ms (performance.now): the repaint rate limit */
  update(now) {
    if (!this.placed) return;
    const c = this.cfg, p = this.sim.player;
    const legs = this.rings[0], weapons = this.rings[1];
    const legsLit = litOf(legsShare(p), c.dots);
    if (legs.n !== c.dots || legs.lit !== legsLit) { legs.n = c.dots; legs.lit = legsLit; legs.dirty = true; }
    const ro = missileReadout(p, this.readout);
    const few = ro.total <= c.dots;
    const n = few ? Math.max(1, ro.total) : c.dots;
    const lit = few ? ro.ready : litOf(ro.ready / ro.total, c.dots);
    if (weapons.n !== n || weapons.lit !== lit) { weapons.n = n; weapons.lit = lit; weapons.dirty = true; }
    if (!(legs.dirty || weapons.dirty) || now - this.lastDraw < this.redrawMs) return;
    this.lastDraw = now;
    if (legs.dirty) this.draw(legs);
    if (weapons.dirty) this.draw(weapons);
  }

  draw(g) {
    g.dirty = false;
    const c = this.cfg, ctx = g.ctx, glow = this.glow;
    const r = g.r, x = g.hw, y = g.top;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, g.canvas.width, g.canvas.height);
    ctx.setTransform(g.ratio, 0, 0, g.ratio, 0, 0);
    ctx.fillStyle = glow;
    ctx.strokeStyle = glow;
    // zone and knob shapes
    shapePath(ctx, this.shape, x, y, r, c.hexRadiusShare, c.square.halfShare);
    ctx.globalAlpha = c.fillAlpha; ctx.fill();
    ctx.globalAlpha = c.strokeAlpha; ctx.lineWidth = Math.max(c.lineMinPx, r * c.widthShare); ctx.stroke();
    shapePath(ctx, this.shape, x, y, g.knob, c.hexRadiusShare);
    ctx.globalAlpha = c.innerFillAlpha; ctx.fill();
    ctx.globalAlpha = c.innerStrokeAlpha; ctx.lineWidth = Math.max(c.lineMinPx, r * c.innerWidthShare); ctx.stroke();
    // dots over the top
    const dotR = r * (c.dotRadiusShare[this.shape] ?? c.dotRadiusShare.circle);
    const a0 = c.dotArc[0], a1 = c.dotArc[1];
    ctx.globalAlpha = c.dotAlpha;
    if (this.shape === 'diamond') this.drawDiamondDots(g);
    else if (this.shape === 'square') this.drawSquareDots(g);   // [C44]
    else for (let i = 0; i < g.n; i++) {
      const a = Math.PI * (g.n > 1 ? a0 + (i * (a1 - a0)) / (g.n - 1) : (a0 + a1) / 2);
      ctx.beginPath();
      ctx.arc(x + Math.cos(a) * dotR, y + Math.sin(a) * dotR, r * c.dotSizeShare, 0, TAU);
      ctx.fillStyle = i < g.lit ? glow : c.off;
      ctx.fill();
    }
    // label
    ctx.globalAlpha = 1;
    ctx.font = g.font;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = c.rim;
    ctx.strokeStyle = c.rimColor;
    ctx.strokeText(g.label, x, y + r * c.labelBelowShare);
    ctx.fillStyle = glow;
    ctx.fillText(g.label, x, y + r * c.labelBelowShare);
  }

  /**
   * [C41] Rhombus dots (drawing ctlDia): rotated squares spread over the width (t = (i + 0.5) / n), each dotLift above
   * the upper edge at its x
   */
  drawDiamondDots(g) {
    const c = this.cfg, D = c.diamond, ctx = g.ctx;
    const r = g.r, x = g.hw, y = g.top;
    const R = r * D.radiusShare, hw = R * D.halfWidth, span = r * D.dotSpan, m = r * D.dotHalf * Math.SQRT2;
    for (let i = 0; i < g.n; i++) {
      const px = x - span + ((i + 0.5) / g.n) * 2 * span;
      const py = y - R * Math.max(0, 1 - Math.abs(px - x) / hw) - r * D.dotLift;
      ctx.beginPath();
      ctx.moveTo(px, py - m); ctx.lineTo(px + m, py); ctx.lineTo(px, py + m); ctx.lineTo(px - m, py);
      ctx.closePath();
      ctx.fillStyle = i < g.lit ? this.glow : c.off;
      ctx.fill();
    }
  }

  /**
   * [C44] Square dots (drawing ctlSq): small squares in a row spread over the width (t = (i + 0.5) / n), dotLift above
   * the top edge
   */
  drawSquareDots(g) {
    const c = this.cfg, Q = c.square, ctx = g.ctx;
    const r = g.r, x = g.hw, y = g.top;
    const span = r * Q.dotSpan, m = r * Q.dotHalf;
    const py = y - r * Q.halfShare - r * Q.dotLift;
    for (let i = 0; i < g.n; i++) {
      const px = x - span + ((i + 0.5) / g.n) * 2 * span;
      ctx.fillStyle = i < g.lit ? this.glow : c.off;
      ctx.fillRect(px - m, py - m, 2 * m, 2 * m);
    }
  }

  dispose() {
    for (const g of this.rings) { g.canvas.width = g.canvas.height = 0; g.canvas.remove(); }
    this.rings.length = 0;
    this.sim = null;
  }
}
