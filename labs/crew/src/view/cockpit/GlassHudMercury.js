// STEEL MEN: Crew - block C41: HUD projected on the visor glass, Mercury variant (HUD levels light / clear). Binding layout
// of drawings A / T (docs/cockpit-concepts/mercury/index.html, glassHud): a straight heading tape with chamfered ends,
// a pointer with the heading above the centre and a diamond legs marker under it (top); slanted slats - heat (left) and
// shield (right), lit from the bottom; the energy prism (bottom left: beams = the actual split, hollow diamond = the
// target split, draggable through CockpitInstruments' hit area like the Earth triangle) and the chevron speed ladder;
// the own mech parts by state ("armour") and the rhombus radar with its view wedge (bottom right); under the crosshair
// both arms' charge beams with a bright head (+ magazine dots); the target <( ◇ )> over the locked target.
//
// Values the simulation does not have are not invented: the armour shows the real part boxes (front view) by state, the
// radar wedge is static (as the Venus one), no lead dot.
//
// Same canvas / lock box / redraw rules as GlassHud (the base class); no allocation per frame.

import { COCKPIT_GLASS_MERCURY } from '../../config.js';
import { WEAPON_KIND } from '../../sim/world.js';
import { LOCK } from '../../sim/lock.js';
import { MONSTER_LOCK } from '../../sim/monsterRef.js';
import { GlassHud } from './GlassHud.js';
import { litOf } from './hudValues.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const PRISM_COS = Math.sqrt(3) / 2;   // prism corners: (0, -s), (+-cos 30 x s, s / 2)

export class GlassHudMercury extends GlassHud {
  /** Same parameters as GlassHud (the drawing config is COCKPIT_GLASS_MERCURY unless given) */
  constructor(parent, t, sim, hud, glass, tier, cfg = COCKPIT_GLASS_MERCURY) {
    super(parent, t, sim, hud, glass, tier, cfg);
    this.kmh = -1;
    this.pt = { x: 0, y: 0 };
    this.text.armor = String(t('arena.glass.armor')).toLocaleUpperCase();
  }

  reset() {
    super.reset();
    this.kmh = -1;
  }

  /** Mercury target <( ◇ )>: two chevron pairs, a diamond in the middle, label above (drawing target()) */
  buildLockBox() {
    const g = this.cfg, L = g.lock;
    const s = L.size;
    const svg = document.createElementNS(SVG_NS, 'svg');
    // the viewBox matches the base's box (GlassHud.relayout); the chevrons reach beyond it (overflow visible)
    svg.setAttribute('viewBox', `${-s - L.width} ${-s - g.smallFont - L.labelGap - L.width} ${2 * (s + L.width)} ${2 * s + g.smallFont + L.labelGap + 2 * L.width}`);
    svg.style.overflow = 'visible';
    let outer = '', inner = '';
    for (const d of [-1, 1]) {
      outer += `M${d * s} ${-s * L.chevronH}L${d * s * L.chevronOut} 0L${d * s} ${s * L.chevronH}`;
      inner += `M${d * (s + L.innerGap)} ${-s * L.innerH}L${d * (s * L.chevronOut + L.innerOut)} 0L${d * (s + L.innerGap)} ${s * L.innerH}`;
    }
    const q = L.diamond;
    const dia = `M0 ${-q}L${q} 0L0 ${q}L${-q} 0Z`;
    const mk = (d, width, color, alpha = 1) => {
      const p = document.createElementNS(SVG_NS, 'path');
      p.setAttribute('d', d);
      p.setAttribute('fill', 'none');
      p.setAttribute('stroke', color);
      p.setAttribute('stroke-width', String(width));
      p.setAttribute('stroke-linejoin', 'miter');
      if (alpha < 1) p.setAttribute('opacity', String(alpha));
      return p;
    };
    const rimW = 2 * g.rim;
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
    svg.append(mk(outer, L.width + rimW, g.rimColor), mk(inner, L.innerWidth + rimW, g.rimColor, L.innerAlpha),
      mk(dia, L.innerWidth + rimW, g.rimColor), mk(outer, L.width, g.red), mk(inner, L.innerWidth, g.red, L.innerAlpha),
      mk(dia, L.innerWidth, g.red), label);
    this.lockSvg = svg;
    this.lockBox.appendChild(svg);
  }

  /** Prism centre x in drawing units */
  prismX() { return this.W * this.cfg.prism.xW + this.cfg.prism.dxC + this.energyShift(); }   // [C46 QA]

  /** Hit area: a square around the prism (CSS px, before the HUD size: the base applies it, C38) */
  layoutTri() {
    const P = this.cfg.prism;
    const half = P.s * (1 + P.hitPad);
    const r = this.triRect;
    r.x = (this.prismX() - half) * this.k;
    r.y = (P.y - half) * this.k;
    r.w = r.h = 2 * half * this.k;
    r.on = true;
  }

  /** Drag corners = the prism corners: a = shield (top), b = weapons (right down), c = move (left down) */
  triCorners() {
    const P = this.cfg.prism;
    const tc = this.tc ??= { ax: 0, ay: 0, bx: 0, by: 0, cx: 0, cy: 0 };
    const x = this.prismX(), y = P.y, s = P.s;
    tc.ax = x; tc.ay = y - s;
    tc.bx = x + s * PRISM_COS; tc.by = y + s / 2;
    tc.cx = x - s * PRISM_COS; tc.cy = y + s / 2;
    return tc;
  }

  /** Speed in km/h (the ladder's text) */
  extraDirty(p) {
    const kmh = Math.round(Math.abs(p.speed) * this.cfg.kmhPerMs);
    if (kmh === this.kmh) return false;
    this.kmh = kmh;
    return true;
  }

  // ------------------------------------------------------------------------------------------------ drawing

  /** Path of a diamond of half size m at (x, y) */
  diamondPath(x, y, m) {
    const ctx = this.ctx;
    ctx.beginPath();
    ctx.moveTo(x, y - m); ctx.lineTo(x + m, y); ctx.lineTo(x, y + m); ctx.lineTo(x - m, y);
    ctx.closePath();
  }

  /** Filled path with a dark rim */
  fillRim(color) {
    const ctx = this.ctx, g = this.cfg;
    ctx.lineWidth = g.rim;
    ctx.strokeStyle = g.rimColor;
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.fill();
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
    ctx.lineJoin = 'miter';
    ctx.textBaseline = 'alphabetic';
    const glow = this.glow;
    const cx = W / 2;

    this.group(cx, g.tape.y + this.tapeDy);   // [C38] the tape's top line stays, it grows down and sideways
    this.drawTape(cx, glow);

    // [C38] left side (heat slats + prism + speed ladder) and right side (shield slats + armour + radar), each scaled
    // around its slat column at scale.anchorY ([C46] moved / scaled by the fit: sideGroup)
    const Hc = g.heat;
    this.sideGroup(-1);
    const hx = W * Hc.xW;
    this.slats(hx, 1, v.heat, v.hot ? g.red : g.hot);
    this.label(v.hot ? this.text.overheat : this.text.heat, hx + Hc.labelDx, Hc.labelY, g.fontSize, v.hot ? g.red : glow);
    if (aim.energy) this.drawPrism(aim.energy, glow);
    this.drawSpeed(glow);

    this.sideGroup(1);
    const rx = W * (1 - Hc.xW);
    this.slats(rx - Hc.w, -1, v.sh, glow);
    this.label(this.text.shield, rx - Hc.labelDx, Hc.labelY, g.fontSize, glow);
    this.drawArmor(glow);
    this.drawRadar(aim.torsoYaw, glow);

    // arm readouts under the crosshair (left mount left): label, charge beam with a bright head, magazine dots
    const Wp = g.weapons;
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
      if (state === 3) continue;
      const fill = state === 2 ? 0 : (Math.floor(sig / 4) % (g.steps + 1)) / g.steps;
      const bx = x - Wp.barW / 2, by = Wp.y + Wp.barDy;
      this.box(bx, by, Wp.barW, Wp.barH, g.off);
      if (fill > 0) {
        ctx.fillStyle = state === 1 ? g.hot : glow;
        ctx.fillRect(bx, by, Wp.barW * fill, Wp.barH);
        this.box(bx + Wp.barW * fill - Wp.headW + Wp.headInset, by + Wp.barH / 2 - Wp.headH / 2, Wp.headW, Wp.headH, g.light);
      }
      if (w.magazine > 0) {   // magazine dots: the loaded share
        const n = Math.min(Wp.dots, w.magazine);
        const lit = state >= 1 ? 0 : litOf(arm.ammo / w.magazine, n);
        for (let j = 0; j < n; j++) {
          const dx = n > 1 ? x - Wp.dotSpan / 2 + (j * Wp.dotSpan) / (n - 1) : x;
          this.box(dx - Wp.dotW / 2, Wp.y + Wp.dotDy - Wp.dotH / 2, Wp.dotW, Wp.dotH, j < lit ? g.light : g.off);
        }
      }
    }
    ctx.globalAlpha = 1;
  }

  /**
   * Heading tape: a straight line with chamfered ends and ticks turning with the torso; a pointer + the heading (degrees)
   * above the centre, the legs direction as a diamond under the tape
   */
  drawTape(cx, glow) {
    const ctx = this.ctx, g = this.cfg, T = g.tape, v = this.v;
    const ty = T.y + this.tapeDy;
    const x0 = cx - T.halfC, x1 = cx + T.halfC;
    ctx.beginPath();
    ctx.moveTo(x0 - T.chamfer, ty + T.chamfer); ctx.lineTo(x0, ty); ctx.lineTo(x1, ty); ctx.lineTo(x1 + T.chamfer, ty + T.chamfer);
    const gap = (2 * T.halfC) / (T.ticks - 1);
    const shift = ((v.yaw % g.steps) + g.steps) % g.steps / g.steps;
    const base = Math.floor(v.yaw / g.steps);
    for (let i = -1; i < T.ticks; i++) {
      const x = x0 + (i + 1 - shift) * gap;
      if (x < x0 || x > x1) continue;
      const major = ((base + i + 1) % T.major + T.major) % T.major === 0;
      ctx.moveTo(x, ty); ctx.lineTo(x, ty + (major ? T.tickLong : T.tickShort));
    }
    this.stroke(glow, g.line);
    // pointer + heading (compass degrees, clockwise) above the centre
    ctx.beginPath();
    ctx.moveTo(cx - T.pointerW, ty - T.pointerDy); ctx.lineTo(cx, ty - T.pointerDy + T.pointerH); ctx.lineTo(cx + T.pointerW, ty - T.pointerDy);
    this.stroke(g.light, g.line + 1);
    const deg = ((Math.round((v.yaw * T.tickDeg) / g.steps) % g.degPerTurn) + g.degPerTurn) % g.degPerTurn;
    this.label(String(deg), cx, ty - T.headingDy, T.headingSize, g.light);
    // legs direction: diamond under the tape
    this.diamondPath(cx + (v.legs / g.steps) * T.halfC, ty + T.markerDy, T.markerS);
    this.fillRim(glow);
  }

  /** Slanted slats (drawing slats()): column at x (left edge), dir 1 = left side, -1 = right; `lit` from the bottom */
  slats(x, dir, lit, color) {
    const ctx = this.ctx, g = this.cfg, H = g.heat;
    for (let i = 0; i < H.segs; i++) {
      const y = H.top + (H.segs - 1 - i) * H.step;
      ctx.beginPath();
      ctx.moveTo(x, y); ctx.lineTo(x + H.w, y); ctx.lineTo(x + H.w - dir * H.slant, y + H.h); ctx.lineTo(x - dir * H.slant, y + H.h);
      ctx.closePath();
      this.fillRim(i < lit ? color : g.off);
    }
  }

  /**
   * Energy prism: translucent triangle, three beams from the centre to the corners whose length is the actual share
   * (full at prism.fullShare; shield light, weapons hot, move glow), a dark full-length track under each; small diamond in
   * the centre; hollow diamond = the target split (drag)
   */
  drawPrism(target, glow) {
    const ctx = this.ctx, g = this.cfg, P = g.prism;
    const tc = this.triCorners();
    const x = this.prismX(), y = P.y;
    ctx.beginPath();
    ctx.moveTo(tc.ax, tc.ay); ctx.lineTo(tc.bx, tc.by); ctx.lineTo(tc.cx, tc.cy);
    ctx.closePath();
    ctx.globalAlpha = g.opacity * P.fillAlpha;
    ctx.fillStyle = glow;
    ctx.fill();
    ctx.globalAlpha = g.opacity;
    this.stroke(glow, P.line);
    this.drawEnergyIcons(P.icon, glow);   // [C81] shield / arm / leg by the corners, under the beams / knob
    const en = this.sim.player.energy;
    for (let i = 0; i < 3; i++) {
      const share = i === 0 ? en.shield : i === 1 ? en.weapons : en.move;
      const ex = i === 0 ? tc.ax : i === 1 ? tc.bx : tc.cx, ey = i === 0 ? tc.ay : i === 1 ? tc.by : tc.cy;
      ctx.beginPath();
      ctx.moveTo(x, y); ctx.lineTo(ex, ey);
      ctx.lineWidth = P.beam;
      ctx.strokeStyle = g.off;
      ctx.stroke();
      const k = Math.min(1, share / P.fullShare);
      if (k > 0) {
        ctx.beginPath();
        ctx.moveTo(x, y); ctx.lineTo(x + (ex - x) * k, y + (ey - y) * k);
        ctx.strokeStyle = i === 0 ? g.light : i === 1 ? g.hot : glow;
        ctx.stroke();
      }
    }
    this.diamondPath(x, y, P.centre);
    ctx.fillStyle = g.light;
    ctx.fill();
    const pt = this.pt;
    pt.x = target.shield * tc.ax + target.weapons * tc.bx + target.move * tc.cx;
    pt.y = target.shield * tc.ay + target.weapons * tc.by + target.move * tc.cy;
    this.diamondPath(pt.x, pt.y, P.knob);
    this.stroke(g.light, g.line);
    this.label(this.text.energy, x, P.labelY, P.labelSize, glow);
  }

  /** Chevron speed ladder (Mercury has no round dials): lit = share of the sprint speed; "NN km/h" above */
  drawSpeed(glow) {
    const ctx = this.ctx, g = this.cfg, S = g.speed;
    const p = this.sim.player;
    const x0 = this.W * S.xW + S.dxC + this.energyShift(), y = S.y, st = S.w / S.n;   // [C46 QA] moves with the prism
    const share = p.def.sprintSpeed > 0 ? Math.min(1, Math.abs(p.speed) / p.def.sprintSpeed) : 0;
    for (let i = 0; i < S.n; i++) {
      const x = x0 + i * st;
      ctx.beginPath();
      ctx.moveTo(x, y - S.h); ctx.lineTo(x + st * 0.5, y); ctx.lineTo(x, y + S.h);
      this.stroke(i < share * S.n ? glow : g.off, S.width);
    }
    this.label(`${this.kmh} ${this.text.kmh}`, x0 + S.w / 2, y - S.textDy, S.textSize, g.light);
  }

  /** Own mech parts (front view) as translucent outlined boxes by state (glow ok, hot damaged, red critical, dark lost) */
  drawArmor(glow) {
    const ctx = this.ctx, g = this.cfg, A = g.armor, sm = this.schem;
    const k = Math.min(A.size / (sm.maxX - sm.minX), A.size / sm.maxY);
    const cx = this.W * A.xW + A.dxC - this.shieldShift();   // [C46 QA] moves with the radar
    const x0 = cx - ((sm.maxX - sm.minX) * k) / 2;
    const y0 = A.y - (sm.maxY * k) / 2;
    const parts = this.sim.player.def.parts;
    for (let i = 0; i < parts.length; i++) {
      const b = parts[i].box;
      const st = this.partState[i];
      const color = st <= 0 ? glow : st === 1 ? g.hot : st === 2 ? g.red : g.off;
      const x = x0 + (b[0] - sm.minX) * k, y = y0 + (sm.maxY - b[4]) * k;
      const w = Math.max(1, (b[3] - b[0]) * k - 1), h = Math.max(1, (b[4] - b[1]) * k - 1);
      ctx.globalAlpha = g.opacity * A.fillAlpha;
      ctx.fillStyle = color;
      ctx.fillRect(x, y, w, h);
      ctx.globalAlpha = g.opacity;
      ctx.beginPath();
      ctx.rect(x, y, w, h);
      this.stroke(color, g.line);
    }
    this.label(this.text.armor, cx, A.y + A.labelDy, A.labelSize, g.light);
  }

  /** Rhombus radar: outer / inner rhombus, cross, the static view wedge, contacts (heading up) clamped to the rhombus */
  drawRadar(torsoYaw, glow) {
    const ctx = this.ctx, g = this.cfg, S = g.sonar;
    const sim = this.sim, p = sim.player;
    const x = this.W * S.xW + S.dxC - this.shieldShift(), y = S.y, r = S.r;   // [C46 QA] off the shield label
    ctx.globalAlpha = g.opacity * S.wedgeAlpha;
    ctx.beginPath();
    ctx.moveTo(x, y); ctx.lineTo(x, y - r); ctx.lineTo(x + r / 2, y - r / 2);
    ctx.closePath();
    ctx.fillStyle = glow;
    ctx.fill();
    ctx.lineWidth = g.line;
    ctx.strokeStyle = glow;
    ctx.globalAlpha = g.opacity * S.crossAlpha;
    ctx.beginPath();
    ctx.moveTo(x, y - r); ctx.lineTo(x, y + r);
    ctx.moveTo(x - r, y); ctx.lineTo(x + r, y);
    ctx.stroke();
    ctx.globalAlpha = g.opacity * S.innerAlpha;
    this.diamondPath(x, y, r * S.inner);
    ctx.stroke();
    ctx.globalAlpha = g.opacity;
    this.diamondPath(x, y, r);
    this.stroke(glow, g.line);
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

  /** Radar offset clamped to the rhombus |x| + |y| = r (instead of the base's circle) */
  sonarPoint(dx, dz, cos, sin, scale, r) {
    let rx = (dx * cos - dz * sin) * scale;
    let fy = (-dx * sin - dz * cos) * scale;
    const len = Math.abs(rx) + Math.abs(fy);
    if (len > r) { rx *= r / len; fy *= r / len; }
    this.sx = rx;
    this.sy = fy;
  }

  /** One radar contact: a diamond (drawing radar()), ringed by a larger diamond when locked */
  contact(x, y, r, dx, dz, cos, sin, scale, size, color, ring) {
    this.sonarPoint(dx, dz, cos, sin, scale, r);
    const px = x + this.sx, py = y - this.sy;
    this.diamondPath(px, py, size);
    this.ctx.fillStyle = color;
    this.ctx.fill();
    if (ring) {
      this.diamondPath(px, py, size * 2);
      this.stroke(this.cfg.red, this.cfg.line);
    }
  }
}
