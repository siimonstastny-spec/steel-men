// STEEL MEN: Crew - block C37: HUD projected on the visor glass, Venus variant (HUD levels light / clear). Binding layout
// of drawings A / T (docs/cockpit-concepts/venus/index.html, glassHud): curved heading tape with a diamond legs marker
// (top), heat pills on a bulge (left), three shield arcs (right), energy core with three arcs = the actual split (bottom
// left, draggable through CockpitInstruments' hit area like the Earth triangle; hollow knob = the target split),
// speedometer, the cloak outline and the radar with its view wedge (bottom right), both arms' readouts with pills under
// the crosshair, a diamond over the locked target.
//
// Values the simulation does not have are not invented: no jump charges, no stun bolt, no lead dot; the cloak outline is
// drawn dim without a percentage (inactive).
//
// Same canvas / lock box / redraw rules as GlassHud (the base class); no allocation per frame (the orb gradient is
// created again only when the view width changes).

import { COCKPIT_GLASS_VENUS } from '../../config.js';
import { WEAPON_KIND } from '../../sim/world.js';
import { LOCK } from '../../sim/lock.js';
import { MONSTER_LOCK } from '../../sim/monsterRef.js';
import { GlassHud } from './GlassHud.js';
import { camoFigurePath, litOf } from './hudValues.js';

const TAU = Math.PI * 2;
const DEG = Math.PI / 180;
const SVG_NS = 'http://www.w3.org/2000/svg';
const EMPTY_DASH = [];

export class GlassHudVenus extends GlassHud {
  /** Same parameters as GlassHud (the drawing config is COCKPIT_GLASS_VENUS unless given) */
  constructor(parent, t, sim, hud, glass, tier, cfg = COCKPIT_GLASS_VENUS) {
    super(parent, t, sim, hud, glass, tier, cfg);
    this.kmh = -1;
    this.orb = null;
    this.orbW = -1;
    this.pt = { x: 0, y: 0 };
  }

  reset() {
    super.reset();
    this.kmh = -1;
  }

  /** Diamond over the locked target + label above (drawing target(); no stun bolt / lead dot: not in the simulation) */
  buildLockBox() {
    const g = this.cfg, L = g.lock;
    const s = L.size;
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', `${-s - L.width} ${-s - g.smallFont - L.labelGap - L.width} ${2 * (s + L.width)} ${2 * s + g.smallFont + L.labelGap + 2 * L.width}`);
    svg.style.overflow = 'visible';
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', `M0 ${-s}L${s} 0L0 ${s}L${-s} 0Z`);
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', g.red);
    path.setAttribute('stroke-width', String(L.width));
    path.setAttribute('stroke-linejoin', 'round');
    const rim = path.cloneNode();
    rim.setAttribute('stroke', g.rimColor);
    rim.setAttribute('stroke-width', String(L.width + 2 * g.rim));
    const label = document.createElementNS(SVG_NS, 'text');
    label.setAttribute('x', '0');
    label.setAttribute('y', String(-s - L.labelGap));
    label.setAttribute('fill', g.red);
    label.setAttribute('text-anchor', 'middle');
    label.setAttribute('font-size', String(g.smallFont));
    label.setAttribute('font-weight', g.fontWeight);
    label.setAttribute('font-family', g.fontFamily);
    label.setAttribute('stroke', g.rimColor);
    label.setAttribute('stroke-width', String(g.rim));
    label.setAttribute('paint-order', 'stroke');
    label.textContent = this.text.target;
    svg.append(rim, path, label);
    this.lockSvg = svg;
    this.lockBox.appendChild(svg);
  }

  /** Core centre in drawing units */
  coreX() { return this.W * this.cfg.core.xW + this.cfg.core.dxC + this.energyShift(); }   // [C46 QA]

  /** Hit area: a square around the energy core (CSS px, before the HUD size: the base applies it, C38) */
  layoutTri() {
    const C = this.cfg.core;
    const half = C.r * (1 + C.hitPad);
    const r = this.triRect;
    r.x = (this.coreX() - half) * this.k;
    r.y = (C.y - half) * this.k;
    r.w = r.h = 2 * half * this.k;
    r.on = true;
  }

  /** Drag corners at the arc centres (shield, weapons, move), core.tri x r from the core centre */
  triCorners() {
    const C = this.cfg.core;
    const tc = this.tc ??= { ax: 0, ay: 0, bx: 0, by: 0, cx: 0, cy: 0 };
    const x = this.coreX(), d = C.r * C.tri, a = C.arcDeg;
    tc.ax = x + d * Math.cos(a[0] * DEG); tc.ay = C.y - d * Math.sin(a[0] * DEG);
    tc.bx = x + d * Math.cos(a[1] * DEG); tc.by = C.y - d * Math.sin(a[1] * DEG);
    tc.cx = x + d * Math.cos(a[2] * DEG); tc.cy = C.y - d * Math.sin(a[2] * DEG);
    return tc;
  }

  /** Speed in km/h (the speedometer) */
  extraDirty(p) {
    const kmh = Math.round(Math.abs(p.speed) * this.cfg.kmhPerMs);
    if (kmh === this.kmh) return false;
    this.kmh = kmh;
    return true;
  }

  // ------------------------------------------------------------------------------------------------ drawing

  /** Rounded pill with a dark rim (x, y = top left) */
  pill(x, y, w, h, color) {
    const ctx = this.ctx, g = this.cfg;
    const r = h / 2;
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
    ctx.lineWidth = g.rim;
    ctx.strokeStyle = g.rimColor;
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.fill();
  }

  /** Arc stroke with round caps and a dark rim: centre, radius, angles in degrees (canvas: clockwise, y down) */
  arcStroke(x, y, r, a0, a1, color, width) {
    const ctx = this.ctx;
    ctx.beginPath();
    ctx.arc(x, y, r, a0 * DEG, a1 * DEG);
    ctx.lineCap = 'round';
    this.stroke(color, width);
    ctx.lineCap = 'butt';
  }

  draw(aim) {
    const ctx = this.ctx, g = this.cfg, v = this.v, W = this.W;
    const p = this.sim.player;
    const s = this.k * this.ratio;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.setTransform(s, 0, 0, s, 0, 0);
    this.S = s;   // [C38] base of group()
    ctx.globalAlpha = g.opacity;
    ctx.lineJoin = 'round';
    ctx.textBaseline = 'alphabetic';
    const glow = this.glow;
    const cx = W / 2;

    this.group(cx, g.tape.y + this.tapeDy);   // [C38] the tape's top line stays, it grows down and sideways
    this.drawTape(cx, glow);

    // [C38] left side (heat + core + speedometer) and right side (shield + cloak + radar), each scaled around its rail
    // at scale.anchorY ([C46] moved / scaled by the fit: sideGroup)
    this.sideGroup(-1);
    // heat pills on a bulge (left, from the bottom up), shield arcs (right, from the bottom up)
    const Hc = g.heat;
    const hx = W * Hc.xW;
    const mid = (Hc.segs - 1) / 2;
    for (let i = 0; i < Hc.segs; i++) {
      const t = (i - mid) / mid;
      this.pill(hx - Hc.bulge * (1 - t * t) - Hc.pillW / 2, Hc.bottom - i * Hc.step, Hc.pillW, Hc.pillH,
        i < v.heat ? (v.hot ? g.red : g.hot) : g.off);
    }
    this.label(v.hot ? this.text.overheat : this.text.heat, hx, Hc.labelY, g.fontSize, v.hot ? g.red : glow);
    if (aim.energy) this.drawCore(aim.energy, glow);
    this.drawSpeed(glow);

    this.sideGroup(1);
    const S = g.shield;
    const sx = W * S.xW;
    for (let i = 0; i < S.arcs.length; i++) {
      // canvas degrees (clockwise, the drawing's): arcs[0] = the lowest, lit from the bottom up
      this.arcStroke(sx - S.r, S.y, S.r, S.arcs[i][0], S.arcs[i][1], i < v.sh ? glow : g.off, S.width);
    }
    this.label(this.text.shield, sx, S.labelY, g.fontSize, glow);
    this.drawCloak(glow);
    this.drawRadar(aim.torsoYaw, glow);

    // arm readouts with pills under the crosshair (left mount left)
    const Wp = g.weapons;
    const rowW = Wp.pills * Wp.pillW + (Wp.pills - 1) * Wp.pillGap;
    for (let i = 0; i < p.arms.length; i++) {
      const arm = p.arms[i];
      const sig = this.armState[i];
      const state = sig % 4;
      const w = arm.weapon;
      const x = cx + (arm.mount.index === 0 ? -1 : 1) * W * Wp.dxW;
      this.group(x, Wp.y, this.sc, x, Wp.y + this.armDy);   // [C38] around its own centre ([C46 QA] raised over the targets)
      const text = state === 3 ? this.text.lost : state === 1 ? this.text.reloading : state === 2 ? this.text.overheat
        : w.magazine > 0 ? `${this.armLabels[i]} ${arm.ammo}` : this.armLabels[i];
      this.label(text, x, Wp.y, g.fontSize, state === 0 ? glow : state === 1 ? g.hot : g.red, 'center', this.armMaxW());
      const fill = (Math.floor(sig / 4) % (g.steps + 1)) / g.steps;
      const lit = state >= 2 ? 0 : state === 0 && w.magazine > 0 ? litOf(arm.ammo / w.magazine, Wp.pills)
        : Math.round(fill * Wp.pills);
      const on = state === 1 ? g.hot : g.pink;
      for (let j = 0; j < Wp.pills; j++) {
        this.pill(x - rowW / 2 + j * (Wp.pillW + Wp.pillGap), Wp.y + Wp.pillDy, Wp.pillW, Wp.pillH, j < lit ? on : g.off);
      }
    }
    ctx.globalAlpha = 1;
  }

  /** Heading tape: an arc of radius R through tape.y, ticks turning with the torso, diamond legs marker under it */
  drawTape(cx, glow) {
    const ctx = this.ctx, g = this.cfg, T = g.tape, v = this.v;
    const ty = T.y + this.tapeDy;
    const oy = ty + T.R;                      // arc centre (far below)
    const span = (T.arcDeg * T.ticks) / (T.ticks - 1);
    ctx.beginPath();
    ctx.arc(cx, oy, T.R, (-90 - span) * DEG, (-90 + span) * DEG);
    const gapDeg = (2 * T.arcDeg) / (T.ticks - 1);
    const shift = ((v.yaw % g.steps) + g.steps) % g.steps / g.steps;
    const base = Math.floor(v.yaw / g.steps);
    for (let i = -1; i < T.ticks; i++) {
      const d = -T.arcDeg + (i + 1 - shift) * gapDeg;
      if (d < -T.arcDeg || d > T.arcDeg) continue;
      const major = ((base + i + 1) % T.major + T.major) % T.major === 0;
      const a = (-90 + d) * DEG, l = major ? T.tickLong : T.tickShort;
      const c = Math.cos(a), sn = Math.sin(a);
      ctx.moveTo(cx + T.R * c, oy + T.R * sn);
      ctx.lineTo(cx + (T.R - l) * c, oy + (T.R - l) * sn);
    }
    this.stroke(glow, g.line);
    // legs direction: diamond on the tape's arc
    const a = (-90 + (v.legs / g.steps) * T.arcDeg) * DEG;
    const mx = cx + (T.R - T.markerDy) * Math.cos(a), my = oy + (T.R - T.markerDy) * Math.sin(a);
    const m = T.markerS;
    ctx.beginPath();
    ctx.moveTo(mx, my - m); ctx.lineTo(mx + m, my); ctx.lineTo(mx, my + m); ctx.lineTo(mx - m, my);
    ctx.closePath();
    ctx.lineWidth = g.rim;
    ctx.strokeStyle = g.rimColor;
    ctx.stroke();
    ctx.fillStyle = glow;
    ctx.fill();
  }

  /**
   * Energy core: glowing orb, three arcs (shield / weapons / move) whose length is the actual share (full at
   * core.fullShare), a dark full-length track under each; hollow knob = the target split (drag)
   */
  drawCore(target, glow) {
    const ctx = this.ctx, g = this.cfg, C = g.core;
    const x = this.coreX(), y = C.y, r = C.r;
    if (this.orbW !== this.W || !this.orb) {   // gradient in drawing units: again only when the core moved
      this.orbW = this.W;
      const ro = r * C.orb, st = C.orbStops;
      const gr = ctx.createRadialGradient(x + ro * C.orbFocus[0], y + ro * C.orbFocus[1], 0, x, y, ro * C.orbRadius);
      gr.addColorStop(st[0], C.orbInner);
      gr.addColorStop(st[1], g.light);
      gr.addColorStop(st[2], glow);
      gr.addColorStop(st[3], C.orbOuter);
      this.orb = gr;
    }
    ctx.beginPath();
    ctx.arc(x, y, r * C.orb, 0, TAU);
    ctx.fillStyle = this.orb;
    ctx.fill();
    const en = this.sim.player.energy;
    const width = r * C.width;
    for (let i = 0; i < 3; i++) {
      const share = i === 0 ? en.shield : i === 1 ? en.weapons : en.move;
      const color = i === 0 ? glow : i === 1 ? g.pink : g.light;
      const mid = -C.arcDeg[i];                       // canvas angle (clockwise)
      ctx.beginPath();
      ctx.arc(x, y, r, (mid - C.arcHalf) * DEG, (mid + C.arcHalf) * DEG);
      ctx.lineCap = 'round';
      ctx.lineWidth = width;
      ctx.strokeStyle = g.off;
      ctx.stroke();
      const half = C.arcHalf * Math.min(1, share / C.fullShare);
      if (half > 0) {
        ctx.beginPath();
        ctx.arc(x, y, r, (mid - half) * DEG, (mid + half) * DEG);
        ctx.strokeStyle = color;
        ctx.stroke();
      }
    }
    ctx.lineCap = 'butt';
    // [C81] shield / arm / leg outside the arcs (from the core centre past the arcs' outer edge), under the knob
    this.drawEnergyIcons(C.icon, glow, r * (1 + C.width / 2), x, y);
    // target split: hollow knob between the arc centres
    const tc = this.triCorners();
    const pt = this.pt;
    pt.x = target.shield * tc.ax + target.weapons * tc.bx + target.move * tc.cx;
    pt.y = target.shield * tc.ay + target.weapons * tc.by + target.move * tc.cy;
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, r * C.knob, 0, TAU);
    this.stroke(g.light, g.line);
    this.label(this.text.energy, x, C.labelY, C.labelSize, glow);
  }

  /** Speedometer: km/h, the arc = share of the sprint speed */
  drawSpeed(glow) {
    const g = this.cfg, S = g.speed;
    const p = this.sim.player;
    const x = this.W * S.xW + S.dxC + this.energyShift(), y = S.y, r = S.r;   // [C46 QA] moves with the core
    this.arcStroke(x, y, r, S.from, S.from + S.sweep, g.off, S.width);
    const share = p.def.sprintSpeed > 0 ? Math.min(1, Math.abs(p.speed) / p.def.sprintSpeed) : 0;
    if (share > 0) this.arcStroke(x, y, r, S.from, S.from + S.sweep * share, glow, S.width);
    const vs = Math.round(r * S.value), us = Math.round(r * S.unit);
    this.label(String(this.kmh), x, y + S.valueDy, vs, g.light);
    this.label(this.text.kmh, x, y + r * S.unitDy, us, glow);
  }

  /** Cloak outline, dim and without a value: the simulation has no cloak */
  drawCloak(glow) {
    const ctx = this.ctx, g = this.cfg, Cm = g.camo;
    const x = this.W * Cm.xW + Cm.dxC - this.shieldShift(), y = Cm.y;   // [C46 QA] moves with the radar
    ctx.globalAlpha = g.opacity * g.sonar.dimAlpha;
    ctx.setLineDash(Cm.dash);
    camoFigurePath(ctx, x, y, 1);
    ctx.lineWidth = Cm.width;
    ctx.strokeStyle = g.light;
    ctx.stroke();
    ctx.setLineDash(EMPTY_DASH);
    this.label(this.text.cloak, x, Cm.labelY, g.smallFont, g.light);
    ctx.globalAlpha = g.opacity;
  }

  /** Radar: ring, dim inner ring, the static view wedge, contacts (heading up) */
  drawRadar(torsoYaw, glow) {
    const ctx = this.ctx, g = this.cfg, S = g.sonar;
    const sim = this.sim, p = sim.player;
    const x = this.W * S.xW + S.dxC - this.shieldShift(), y = S.y, r = S.r;   // [C46 QA] off the shield label
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    this.stroke(glow, g.line);
    ctx.globalAlpha = g.opacity * S.dimAlpha;
    ctx.beginPath();
    ctx.arc(x, y, r * S.inner, 0, TAU);
    ctx.lineWidth = g.line;
    ctx.strokeStyle = glow;
    ctx.stroke();
    ctx.globalAlpha = g.opacity * S.wedgeAlpha;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.arc(x, y, r, S.wedge[0] * DEG, S.wedge[1] * DEG, true);
    ctx.closePath();
    ctx.fillStyle = glow;
    ctx.fill();
    ctx.globalAlpha = g.opacity;
    const scale = r / this.hud.radarRangeM;
    const cos = Math.cos(torsoYaw), sin = Math.sin(torsoYaw);
    const locked = p.lockState !== LOCK.NONE ? p.lockTarget : -1;
    const dr = r * S.dot;
    const mons = sim.monsters;
    if (mons) {
      this.drawSonarDefense(x, y, r, cos, sin, scale, dr, glow);
      for (let i = 0; i < mons.list.length; i++) {
        const o = mons.list[i];
        if (!o.alive) continue;
        this.contact(x, y, r, o.x - p.x, o.z - p.z, cos, sin, scale, dr * (o.boss ? g.boss : 1), g.red, o.id + MONSTER_LOCK === locked);
      }
    }
    for (let i = 0; i < sim.mechs.length; i++) {
      if (i === sim.playerIndex) continue;
      const o = sim.mechs[i];
      if (!o.alive) continue;
      this.contact(x, y, r, o.x - p.x, o.z - p.z, cos, sin, scale, dr, this.mechColor(o, glow, g.red), i === locked);   // [C97] neutral
    }
    this.drawVehicleContacts(x, y, r, cos, sin, scale, dr, glow, g.red, locked);   // [C95] campaign vehicles
    const pool = sim.projectiles;
    for (let i = 0; i < pool.count; i++) {
      const pr = pool.list[i];
      if (pr.kind !== WEAPON_KIND.missile) continue;
      this.contact(x, y, r, pr.x - p.x, pr.z - p.z, cos, sin, scale, r * S.missileDot, pr.team === p.team ? glow : g.hot, false);
    }
  }

  dispose() {
    this.orb = null;
    super.dispose();
  }
}
