// STEEL MEN: Crew - block C44: HUD projected on the visor glass, Mars variant (HUD levels light / clear). Binding layout
// of drawings A / T (docs/cockpit-concepts/mars/index.html, glassHud): a straight heading tape with square ticks and a
// square legs marker above it (top); square block columns - heat (left) and armour (right, the parts' remaining hit
// points), lit from the bottom; the riveted energy triangle (bottom left: dot = the actual split, hollow ring = the target
// split, draggable through CockpitInstruments' hit area like the Earth triangle) and the analog speed dial; the own mech
// parts by state and the square radar with its grid (bottom right); under the crosshair per arm a roller counter (arms
// with a magazine) or readiness blocks (others); a yellow artillery sight with the distance over the locked target.
//
// Values the simulation does not have are not invented: the gatling spin-up ring is drawn inactive (the simulation has no
// spin-up), the armour shows the real part boxes (front view) by state, no lead dot. The shield is not shown on the Mars
// glass (the right column is the armour, as in the drawing).
//
// Same canvas / lock box / redraw rules as GlassHud (the base class); no allocation per frame (the sight's distance text
// is rebuilt only when the rounded distance changes).

import { COCKPIT_GLASS_MARS } from '../../config.js';
import { WEAPON_KIND } from '../../sim/world.js';
import { LOCK } from '../../sim/lock.js';
import { MONSTER_LOCK, isVehicleRef, vehicleOfRef } from '../../sim/monsterRef.js';
import { GlassHud } from './GlassHud.js';
import { armorShare, litOf } from './hudValues.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const TRI_COS = Math.sqrt(3) / 2;   // triangle corners: (0, -s), (+-cos 30 x s, s / 2)
const TAU = Math.PI * 2;
const DEG = Math.PI / 180;
const DIGITS = '0123456789';
const DASH = '-';   // a lost arm's counter rollers
const COUNTER_DIGITS = 3;
const COUNTER_MAX = 999;
const TEN = 10;
const LOCK_TICKS_DEG = [0, 90, 180, 270];
const RING_FROM = -Math.PI / 2, RING_TO = Math.PI;   // the spin-up ring's arc (drawing counter ring)

export class GlassHudMars extends GlassHud {
  /** Same parameters as GlassHud (the drawing config is COCKPIT_GLASS_MARS unless given) */
  constructor(parent, t, sim, hud, glass, tier, cfg = COCKPIT_GLASS_MARS) {
    super(parent, t, sim, hud, glass, tier, cfg);
    this.t = t;
    this.kmh = -1;
    this.armorLit = -1;
    this.rangeM = -1;
    this.pt = { x: 0, y: 0 };
    this.text.armor = String(t('arena.glass.armor')).toLocaleUpperCase();
  }

  reset() {
    super.reset();
    this.kmh = -1;
    this.armorLit = -1;
    this.rangeM = -1;
  }

  /**
   * Mars target: an artillery sight - ring, four cross ticks outside it, a dashed range arc inside on the right, the
   * label "TARGET · NNN m" above (drawing target())
   */
  buildLockBox() {
    const g = this.cfg, L = g.lock;
    const s = L.size;
    const svg = document.createElementNS(SVG_NS, 'svg');
    // the viewBox matches the base's box (GlassHud.relayout); the ticks reach beyond it (overflow visible)
    svg.setAttribute('viewBox', `${-s - L.width} ${-s - g.smallFont - L.labelGap - L.width} ${2 * (s + L.width)} ${2 * s + g.smallFont + L.labelGap + 2 * L.width}`);
    svg.style.overflow = 'visible';
    const ring = `M${s} 0A${s} ${s} 0 1 1 ${-s} 0A${s} ${s} 0 1 1 ${s} 0Z`;
    let ticks = '';
    for (const a of LOCK_TICKS_DEG) {
      const c = Math.cos(a * DEG), n = Math.sin(a * DEG);
      ticks += `M${(s * c).toFixed(2)} ${(s * n).toFixed(2)}L${((s + L.tick) * c).toFixed(2)} ${((s + L.tick) * n).toFixed(2)}`;
    }
    const ar = s - L.arcInset, a0 = -L.arcDeg * DEG, a1 = L.arcDeg * DEG;
    const arc = `M${(ar * Math.cos(a0)).toFixed(2)} ${(ar * Math.sin(a0)).toFixed(2)}A${ar} ${ar} 0 0 1 ${(ar * Math.cos(a1)).toFixed(2)} ${(ar * Math.sin(a1)).toFixed(2)}`;
    const mk = (d, width, color, dash = null) => {
      const p = document.createElementNS(SVG_NS, 'path');
      p.setAttribute('d', d);
      p.setAttribute('fill', 'none');
      p.setAttribute('stroke', color);
      p.setAttribute('stroke-width', String(width));
      if (dash && dash.length) p.setAttribute('stroke-dasharray', dash.join(' '));
      return p;
    };
    const rimW = 2 * g.rim;
    const label = document.createElementNS(SVG_NS, 'text');
    label.setAttribute('x', '0');
    label.setAttribute('y', String(-s - L.labelGap));
    label.setAttribute('fill', g.target);
    label.setAttribute('text-anchor', 'middle');
    label.setAttribute('font-size', String(g.smallFont));
    label.setAttribute('font-weight', g.fontWeight);
    label.setAttribute('font-family', g.fontFamily);
    label.setAttribute('stroke', g.rimColor);
    label.setAttribute('stroke-width', String(g.rim));
    label.setAttribute('paint-order', 'stroke');
    label.textContent = this.text.target;
    svg.append(mk(ring, L.width + rimW, g.rimColor), mk(ticks, L.tickWidth + rimW, g.rimColor),
      mk(arc, L.arcWidth + rimW, g.rimColor, L.dash), mk(ring, L.width, g.target), mk(ticks, L.tickWidth, g.target),
      mk(arc, L.arcWidth, g.target, L.dash), label);
    this.lockSvg = svg;
    this.lockLabel = label;
    this.lockBox.appendChild(svg);
  }

  /** Lock box (base) + the distance to the locked mech / monster in the label (rangeStepM steps, text on a change only) */
  updateLock(p, markers) {
    super.updateLock(p, markers);
    if (!this.v.lockOn || p.lockState === LOCK.NONE) return;
    const sim = this.sim, lt = p.lockTarget;
    let tx = 0, tz = 0, ok = false;
    if (isVehicleRef(lt)) {   // [C95] a campaign vehicle
      const o = vehicleOfRef(sim, lt);
      if (o) { tx = o.x; tz = o.z; ok = true; }
    } else if (lt >= MONSTER_LOCK) {
      const mons = sim.monsters;
      if (mons) {
        for (let i = 0; i < mons.list.length; i++) {
          const o = mons.list[i];
          if (o.id + MONSTER_LOCK === lt) { tx = o.x; tz = o.z; ok = true; break; }
        }
      }
    } else if (lt >= 0 && lt < sim.mechs.length) {
      const o = sim.mechs[lt];
      tx = o.x; tz = o.z; ok = true;
    }
    if (!ok) return;
    const step = this.cfg.lock.rangeStepM;
    const m = Math.round(Math.hypot(tx - p.x, tz - p.z) / step) * step;
    if (m === this.rangeM) return;
    this.rangeM = m;
    this.lockLabel.textContent = this.t('arena.glass.range', { target: this.text.target, m });
  }

  /** Triangle centre x in drawing units */
  triX() { return this.W * this.cfg.tri.xW + this.cfg.tri.dxC + this.energyShift(); }   // [C46 QA]

  /** Hit area: a square around the triangle (CSS px, before the HUD size: the base applies it, C38) */
  layoutTri() {
    const T = this.cfg.tri;
    const half = T.s * (1 + T.hitPad);
    const r = this.triRect;
    r.x = (this.triX() - half) * this.k;
    r.y = (T.y - half) * this.k;
    r.w = r.h = 2 * half * this.k;
    r.on = true;
  }

  /** Drag corners = the triangle corners: a = shield (top), b = weapons (right down), c = move (left down) */
  triCorners() {
    const T = this.cfg.tri;
    const tc = this.tc ??= { ax: 0, ay: 0, bx: 0, by: 0, cx: 0, cy: 0 };
    const x = this.triX(), y = T.y, s = T.s;
    tc.ax = x; tc.ay = y - s;
    tc.bx = x + s * TRI_COS; tc.by = y + s / 2;
    tc.cx = x - s * TRI_COS; tc.cy = y + s / 2;
    return tc;
  }

  /** Speed in km/h (the dial's text) and the lit armour blocks */
  extraDirty(p) {
    const kmh = Math.round(Math.abs(p.speed) * this.cfg.kmhPerMs);
    const ar = litOf(armorShare(p), this.cfg.heat.segs);
    if (kmh === this.kmh && ar === this.armorLit) return false;
    this.kmh = kmh;
    this.armorLit = ar;
    return true;
  }

  // ------------------------------------------------------------------------------------------------ drawing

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

    // [C38] left side (heat blocks + triangle + speed dial) and right side (armour blocks + mech + radar), each scaled
    // around its block column at scale.anchorY ([C46] moved / scaled by the fit: sideGroup)
    const Hc = g.heat;
    this.sideGroup(-1);
    const hx = W * Hc.xW;
    this.column(hx, v.heat, v.hot ? g.red : g.hot);
    this.label(v.hot ? this.text.overheat : this.text.heat, hx + Hc.labelDx, Hc.labelY, g.fontSize, v.hot ? g.red : glow);
    if (aim.energy) this.drawTri(aim.energy, glow);
    this.drawDial(glow);

    this.sideGroup(1);
    const rx = W * (1 - Hc.xW);
    this.column(rx - Hc.w, this.armorLit, glow);
    this.label(this.text.armor, rx - Hc.labelDx, Hc.labelY, g.fontSize, glow);
    this.drawArmor(glow);
    this.drawRadar(aim.torsoYaw, glow);

    // arm readouts under the crosshair (left mount left): roller counter (magazine) or readiness blocks
    const Wp = g.weapons;
    for (let i = 0; i < p.arms.length; i++) {
      const arm = p.arms[i];
      const x = cx + (arm.mount.index === 0 ? -1 : 1) * W * Wp.dxW;
      this.group(x, Wp.y, this.sc, x, Wp.y + this.armDy);   // [C38] around its own centre ([C46 QA] raised over the targets)
      if (arm.weapon.magazine > 0) this.drawCounter(i, x, glow);
      else this.drawBlocks(i, x, glow);
    }
    ctx.globalAlpha = 1;
  }

  /** Text and colour of arm i's label by its state (0 ready = the weapon, 1 reloading, 2 overheated, 3 lost) */
  armText(i, state) {
    const tx = this.text;
    return state === 3 ? tx.lost : state === 1 ? tx.reloading : state === 2 ? tx.overheat : this.armLabels[i];
  }

  armColor(state, glow) {
    const g = this.cfg;
    return state === 0 ? glow : state === 1 ? g.hot : g.red;
  }

  /** Roller counter (drawing counter()): three digit boxes with the ammo, the label above, the inactive spin-up ring */
  drawCounter(i, x, glow) {
    const ctx = this.ctx, g = this.cfg, Wp = g.weapons;
    const arm = this.sim.player.arms[i];
    const state = this.armState[i] % 4;
    const x0 = x + Wp.digitDx, y = Wp.y;
    this.label(this.armText(i, state), x0, y + Wp.labelDy, Wp.labelSize, this.armColor(state, glow), 'left');
    const n = Math.min(COUNTER_MAX, Math.max(0, arm.ammo));
    for (let d = 0; d < COUNTER_DIGITS; d++) {
      const bx = x0 + d * Wp.digitStep;
      ctx.fillStyle = Wp.digitFill;
      ctx.fillRect(bx, y, Wp.digitW, Wp.digitH);
      ctx.lineWidth = Wp.digitStrokeWidth;
      ctx.strokeStyle = Wp.digitStroke;
      ctx.strokeRect(bx, y, Wp.digitW, Wp.digitH);
      const div = d === 0 ? TEN * TEN : d === 1 ? TEN : 1;
      const ch = state === 3 ? DASH : DIGITS[Math.floor(n / div) % TEN];
      this.label(ch, bx + Wp.digitW / 2, y + Wp.digitDy, Wp.digitSize, state === 0 ? g.light : this.armColor(state, glow));
    }
    // spin-up ring: the simulation has no spin-up, so it stays inactive (off colour)
    ctx.beginPath();
    ctx.arc(x0 + Wp.ringDx, y + Wp.ringDy, Wp.ringR, RING_FROM, RING_TO);
    this.stroke(g.off, Wp.ringWidth);
  }

  /** Readiness blocks (drawing BUCHAR): the label above, `blocks` squares lit by the readiness (reload in hot) */
  drawBlocks(i, x, glow) {
    const g = this.cfg, Wp = g.weapons;
    const sig = this.armState[i];
    const state = sig % 4;
    const y = Wp.y;
    this.label(this.armText(i, state), x, y + Wp.blockLabelDy, Wp.labelSize, this.armColor(state, glow));
    const fill = state >= 2 ? 0 : (Math.floor(sig / 4) % (g.steps + 1)) / g.steps;
    const lit = Math.round(fill * Wp.blocks);
    const on = state === 1 ? g.hot : glow;
    for (let b = 0; b < Wp.blocks; b++) {
      this.box(x + Wp.blockDx + b * Wp.blockStep, y + Wp.blockDy, Wp.blockS, Wp.blockS, b < lit ? on : g.off);
    }
  }

  /** Heading tape: a straight line with square ticks turning with the torso, the legs direction as a square above it */
  drawTape(cx, glow) {
    const ctx = this.ctx, g = this.cfg, T = g.tape, v = this.v;
    const ty = T.y + this.tapeDy;
    ctx.beginPath();
    ctx.moveTo(cx - T.halfC, ty); ctx.lineTo(cx + T.halfC, ty);
    this.stroke(glow, g.line);
    const gap = (2 * T.halfC) / (T.ticks - 1);
    const shift = ((v.yaw % g.steps) + g.steps) % g.steps / g.steps;
    const base = Math.floor(v.yaw / g.steps);
    for (let i = -1; i < T.ticks; i++) {
      const x = cx - T.halfC + (i + 1 - shift) * gap;
      if (x < cx - T.halfC || x > cx + T.halfC) continue;
      const major = ((base + i + 1) % T.major + T.major) % T.major === 0;
      const w = major ? T.majorW : T.tickW, h = major ? T.majorH : T.tickH;
      this.box(x - w / 2, ty, w, h, glow);
    }
    const lx = cx + (v.legs / g.steps) * T.halfC;
    this.box(lx - T.markerW / 2, ty - T.markerDy, T.markerW, T.markerH, g.light);
  }

  /** Square block column (drawing blocks()): left edge x, `lit` from the bottom */
  column(x, lit, color) {
    const g = this.cfg, H = g.heat;
    for (let i = 0; i < H.segs; i++) this.box(x, H.top + (H.segs - 1 - i) * H.step, H.w, H.h, i < lit ? color : g.off);
  }

  /**
   * Riveted energy triangle: translucent fill, outline, square rivets in the corners; dot = the actual split, hollow ring
   * = the target split (drag); label under it
   */
  drawTri(target, glow) {
    const ctx = this.ctx, g = this.cfg, T = g.tri;
    const tc = this.triCorners();
    ctx.beginPath();
    ctx.moveTo(tc.ax, tc.ay); ctx.lineTo(tc.bx, tc.by); ctx.lineTo(tc.cx, tc.cy);
    ctx.closePath();
    ctx.globalAlpha = g.opacity * T.fillAlpha;
    ctx.fillStyle = glow;
    ctx.fill();
    ctx.globalAlpha = g.opacity;
    this.stroke(glow, T.line);
    const rv = T.rivet;
    this.box(tc.ax - rv / 2, tc.ay - rv / 2, rv, rv, g.light);
    this.box(tc.bx - rv / 2, tc.by - rv / 2, rv, rv, g.light);
    this.box(tc.cx - rv / 2, tc.cy - rv / 2, rv, rv, g.light);
    this.drawEnergyIcons(T.icon, glow);   // [C81] shield / arm / leg by the corners, under the dot / knob
    const en = this.sim.player.energy, pt = this.pt;
    pt.x = en.shield * tc.ax + en.weapons * tc.bx + en.move * tc.cx;
    pt.y = en.shield * tc.ay + en.weapons * tc.by + en.move * tc.cy;
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, T.dot, 0, TAU);
    ctx.fillStyle = g.light;
    ctx.fill();
    pt.x = target.shield * tc.ax + target.weapons * tc.bx + target.move * tc.cx;
    pt.y = target.shield * tc.ay + target.weapons * tc.by + target.move * tc.cy;
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, T.knob, 0, TAU);
    this.stroke(g.light, g.line);
    this.label(this.text.energy, this.triX(), T.labelY, T.labelSize, glow);
  }

  /** Analog speed dial (drawing dial()): ring, ticks (the last ones in glow), needle = share of the sprint speed, km/h */
  drawDial(glow) {
    const ctx = this.ctx, g = this.cfg, S = g.speed;
    const p = this.sim.player;
    const x = this.W * S.xW + S.dxC + this.energyShift(), y = S.y, r = S.r;   // [C46 QA] moves with the triangle
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    this.stroke(glow, S.ringWidth);
    const step = S.sweep / (S.ticks - 1);
    for (let pass = 0; pass < 2; pass++) {   // light ticks, then the red zone
      ctx.beginPath();
      for (let i = 0; i < S.ticks; i++) {
        if ((i >= S.redFrom) !== (pass === 1)) continue;
        const a = (S.from + i * step) * DEG, c = Math.cos(a), n = Math.sin(a);
        ctx.moveTo(x + r * S.tickIn * c, y + r * S.tickIn * n);
        ctx.lineTo(x + r * S.tickOut * c, y + r * S.tickOut * n);
      }
      this.stroke(pass === 0 ? g.light : glow, S.tickWidth);
    }
    const share = p.def.sprintSpeed > 0 ? Math.min(1, Math.abs(p.speed) / p.def.sprintSpeed) : 0;
    const a = (S.from + S.sweep * share) * DEG;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + r * S.needle * Math.cos(a), y + r * S.needle * Math.sin(a));
    this.stroke(glow, S.needleWidth);
    ctx.beginPath();
    ctx.arc(x, y, S.hub, 0, TAU);
    ctx.fillStyle = g.light;
    ctx.fill();
    this.label(`${this.kmh} ${this.text.kmh}`, x, y + r * S.valueDy, S.valueSize, g.light);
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

  /** Square radar: outline, a grid of halves, contacts (heading up) clamped to the square as squares */
  drawRadar(torsoYaw, glow) {
    const ctx = this.ctx, g = this.cfg, S = g.sonar;
    const sim = this.sim, p = sim.player;
    const x = this.W * S.xW + S.dxC - this.shieldShift(), y = S.y, r = S.r;   // [C46 QA] off the shield label
    ctx.lineWidth = g.line;
    ctx.strokeStyle = glow;
    ctx.globalAlpha = g.opacity * S.gridAlpha;
    ctx.beginPath();
    ctx.moveTo(x, y - r); ctx.lineTo(x, y + r);
    ctx.moveTo(x - r, y); ctx.lineTo(x + r, y);
    ctx.moveTo(x - r / 2, y - r); ctx.lineTo(x - r / 2, y + r);
    ctx.moveTo(x + r / 2, y - r); ctx.lineTo(x + r / 2, y + r);
    ctx.moveTo(x - r, y - r / 2); ctx.lineTo(x + r, y - r / 2);
    ctx.moveTo(x - r, y + r / 2); ctx.lineTo(x + r, y + r / 2);
    ctx.stroke();
    ctx.globalAlpha = g.opacity;
    ctx.beginPath();
    ctx.rect(x - r, y - r, 2 * r, 2 * r);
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
        this.contact(x, y, r, o.x - p.x, o.z - p.z, cos, sin, scale, dr * (o.boss ? g.boss : 1), g.target, o.id + MONSTER_LOCK === locked);
      }
    }
    for (let i = 0; i < sim.mechs.length; i++) {
      if (i === sim.playerIndex) continue;
      const o = sim.mechs[i];
      if (!o.alive) continue;
      this.contact(x, y, r, o.x - p.x, o.z - p.z, cos, sin, scale, dr, this.mechColor(o, glow, g.target), i === locked);   // [C97] neutral
    }
    this.drawVehicleContacts(x, y, r, cos, sin, scale, dr, glow, g.target, locked);   // [C95] campaign vehicles
    const pool = sim.projectiles;
    for (let i = 0; i < pool.count; i++) {
      const pr = pool.list[i];
      if (pr.kind !== WEAPON_KIND.missile) continue;
      this.contact(x, y, r, pr.x - p.x, pr.z - p.z, cos, sin, scale, r * S.missileDot, pr.team === p.team ? glow : g.hot, false);
    }
  }

  /** Radar offset clamped to the square max(|x|, |y|) = r (instead of the base's circle) */
  sonarPoint(dx, dz, cos, sin, scale, r) {
    let rx = (dx * cos - dz * sin) * scale;
    let fy = (-dx * sin - dz * cos) * scale;
    const len = Math.max(Math.abs(rx), Math.abs(fy));
    if (len > r) { rx *= r / len; fy *= r / len; }
    this.sx = rx;
    this.sy = fy;
  }

  /** One radar contact: a square (drawing radar()), framed by a larger square when locked */
  contact(x, y, r, dx, dz, cos, sin, scale, size, color, ring) {
    this.sonarPoint(dx, dz, cos, sin, scale, r);
    const px = x + this.sx, py = y - this.sy;
    this.ctx.fillStyle = color;
    this.ctx.fillRect(px - size, py - size, 2 * size, 2 * size);
    if (ring) {
      this.ctx.beginPath();
      this.ctx.rect(px - 2 * size, py - 2 * size, 4 * size, 4 * size);
      this.stroke(this.cfg.target, this.cfg.line);
    }
  }
}
