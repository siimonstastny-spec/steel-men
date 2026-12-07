// STEEL MEN: Crew - cockpit instruments of block C4 as one DOM console at the bottom centre, between the thumb zones
// (DOM, not 3D: a handful of transforms per frame costs less on a phone than extra render targets / textures, and the
// triangle needs pointer input anyway). From left to right:
//   - heat gauge: vertical column with a red zone and the recovery mark, "overheat" warning
//   - energy triangle (SVG): shield top, weapons bottom left, move bottom right; drag a finger / the mouse inside it =
//     barycentric split -> onEnergy(shield, weapons, move); hollow knob = the target, dot = the reactor's actual split
//   - shield bar (capacity mark moves with the shield share) + the own mech schematic slot (HudCombat fills it)
//   - radar, heading-up (torso direction = up): enemy mechs, missiles in flight, the locked target; lock status line
// The console takes pointer events only on the triangle (the rest lets touches through to nothing - it lies over no
// touch zone). DOM is written only when a rounded value changes; no allocation per frame.

import { WEAPON_KIND } from '../sim/world.js';
import { LOCK, lockWeapon } from '../sim/lock.js';
import { el } from './dom.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const LOCK_KEYS = ['arena.lock.none', 'arena.lock.search', 'arena.lock.locked'];

function svg(tag, parent, attrs) {
  const e = document.createElementNS(SVG_NS, tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  parent.appendChild(e);
  return e;
}

export class CockpitInstruments {
  /**
   * @param {HTMLElement} parent  HUD root
   * @param {(key: string, params?: object) => string} t
   * @param {object} sim          ArenaSim
   * @param {object} cfg          ARENA_HUD
   * @param {{ onEnergy?: (shield: number, weapons: number, move: number) => void }} [opts]
   */
  constructor(parent, t, sim, cfg, { onEnergy = null } = {}) {
    this.sim = sim;
    this.cfg = cfg;
    this.t = t;
    this.onEnergy = onEnergy;
    const root = el('div', 'smc-instr', parent);
    root.style.setProperty('--smc-instr-scale', String(cfg.instrumentsNarrowScale));   // used on narrow screens (CSS)
    this.root = root;

    // heat gauge
    const heat = el('div', 'smc-ins smc-ins-heat', root);
    el('div', 'smc-label', heat, t('arena.hud.heat'));
    const col = el('div', 'smc-heatcol', heat);
    const red = el('div', 'smc-heatred', col);
    red.style.height = `${(1 - cfg.heatRedZoneShare) * cfg.percent}%`;
    this.heatFill = el('div', 'smc-heatfill', col);
    const mark = el('div', 'smc-heatmark', col);
    mark.style.bottom = `${(sim.world.heat.recoverBelow / sim.world.heat.max) * cfg.percent}%`;
    this.heatWarn = el('div', 'smc-heatwarn', heat, t('arena.hud.overheat'));
    this.heatBox = heat;

    // energy triangle
    const tri = el('div', 'smc-ins smc-ins-tri', root);
    const vb = cfg.triangleViewBox, pad = cfg.trianglePad;
    const side = vb - 2 * pad;
    const h = side * Math.sqrt(3) / 2;
    const top = (vb - h) / 2;
    // vertices: A shield (top), B weapons (bottom left), C move (bottom right)
    this.ax = vb / 2; this.ay = top;
    this.bx = pad; this.by = top + h;
    this.cx = vb - pad; this.cy = top + h;
    this.det = (this.by - this.cy) * (this.ax - this.cx) + (this.cx - this.bx) * (this.ay - this.cy);
    this.svg = svg('svg', tri, { viewBox: `0 0 ${vb} ${vb}`, class: 'smc-tri' });
    this.svg.style.width = `${cfg.trianglePx}px`;
    this.svg.style.height = `${cfg.trianglePx}px`;
    svg('polygon', this.svg, {
      points: `${this.ax},${this.ay} ${this.bx},${this.by} ${this.cx},${this.cy}`, class: 'smc-tri-face',
    });
    const mx = (this.ax + this.bx + this.cx) / 3, my = (this.ay + this.by + this.cy) / 3;
    svg('line', this.svg, { x1: mx, y1: my, x2: this.ax, y2: this.ay, class: 'smc-tri-axis' });
    svg('line', this.svg, { x1: mx, y1: my, x2: this.bx, y2: this.by, class: 'smc-tri-axis' });
    svg('line', this.svg, { x1: mx, y1: my, x2: this.cx, y2: this.cy, class: 'smc-tri-axis' });
    this.dot = svg('circle', this.svg, { cx: mx, cy: my, r: cfg.triangleKnobR / 2, class: 'smc-tri-dot' });
    this.knob = svg('circle', this.svg, { cx: mx, cy: my, r: cfg.triangleKnobR, class: 'smc-tri-knob' });
    const labels = el('div', 'smc-tri-labels', tri);
    this.pctS = this.triLabel(labels, 'smc-tri-s', t('arena.energy.shield'));
    this.pctW = this.triLabel(labels, 'smc-tri-w', t('arena.energy.weapons'));
    this.pctM = this.triLabel(labels, 'smc-tri-m', t('arena.energy.move'));

    // shield + schematic
    const mid = el('div', 'smc-ins smc-ins-mid', root);
    el('div', 'smc-label', mid, t('arena.energy.shield'));
    const shBar = el('div', 'smc-bar smc-shield', mid);
    this.shieldFill = el('div', 'smc-fill', shBar);
    this.shieldCap = el('div', 'smc-shieldcap', shBar);
    const capCurve = sim.world.energy.shieldCapacity;
    this.shieldTop = sim.world.shield.max * Math.max(capCurve[0], 1, capCurve[1]);
    this.schematicSlot = el('div', 'smc-mech-slot', mid);

    // radar + lock
    const rad = el('div', 'smc-ins smc-ins-radar', root);
    const disc = el('div', 'smc-radar', rad);
    disc.style.width = `${cfg.radarPx}px`;
    disc.style.height = `${cfg.radarPx}px`;
    el('div', 'smc-radar-me', disc);
    this.enemyDots = [];
    for (let i = 0; i < sim.mechs.length; i++) {
      if (i === sim.playerIndex) { this.enemyDots.push(null); continue; }
      // teammates (team match, block C4b) in their own colour
      const cls = sim.mechs[i].team === sim.player.team ? 'smc-rdot smc-rdot-mech smc-friend' : 'smc-rdot smc-rdot-mech';
      this.enemyDots.push({ el: el('div', cls, disc), on: false, x: 1e9, y: 1e9, lock: false });
    }
    this.missileDots = [];
    for (let i = 0; i < cfg.radarMissileDots; i++) {
      this.missileDots.push({ el: el('div', 'smc-rdot smc-rdot-missile', disc), on: false, x: 1e9, y: 1e9, own: null });
    }
    this.hasLock = lockWeapon(sim.player) !== null;
    this.lockRow = el('div', 'smc-lockrow', rad);
    this.lockRow.style.display = this.hasLock ? '' : 'none';
    this.lockText = el('span', '', this.lockRow, '');
    const lockBar = el('div', 'smc-bar smc-lockbar', this.lockRow);
    this.lockFill = el('div', 'smc-fill', lockBar);

    // triangle drag (pointer: finger or mouse; works without pointer lock)
    this.dragId = -1;
    this.rect = null;
    this.onDown = (e) => {
      if (this.dragId !== -1) return;
      e.preventDefault();
      e.stopPropagation();
      this.dragId = e.pointerId;
      this.rect = this.svg.getBoundingClientRect();
      try { this.svg.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
      this.dragTo(e);
    };
    this.onMove = (e) => {
      if (e.pointerId !== this.dragId) return;
      e.preventDefault();
      this.dragTo(e);
    };
    this.onUp = (e) => { if (e.pointerId === this.dragId) this.dragId = -1; };
    this.svg.addEventListener('pointerdown', this.onDown);
    this.svg.addEventListener('pointermove', this.onMove);
    this.svg.addEventListener('pointerup', this.onUp);
    this.svg.addEventListener('pointercancel', this.onUp);
    this.svg.addEventListener('lostpointercapture', this.onUp);

    this.bary = { s: 0, w: 0, m: 0 };
    this.reset();
  }

  triLabel(parent, cls, name) {
    const box = el('div', `smc-tri-label ${cls}`, parent);
    el('span', 'smc-label', box, name);
    return el('span', 'smc-tri-pct', box, '');
  }

  /** Forget cached values (new round) */
  reset() {
    this.v = { heat: -1, hot: null, knobX: 1e9, knobY: 1e9, dotX: 1e9, dotY: 1e9, ps: -1, pw: -1, pm: -1,
      sh: -1, cap: -1, lock: -1, lockFill: -1 };
    for (const d of this.enemyDots) if (d) { d.on = false; d.el.classList.remove('smc-on', 'smc-locked'); d.lock = false; }
    for (const d of this.missileDots) { d.on = false; d.el.classList.remove('smc-on'); }
  }

  /** Barycentric split (shield, weapons, move) of SVG point (x, y), clamped into the triangle -> this.bary */
  barycentric(x, y) {
    let s = ((this.by - this.cy) * (x - this.cx) + (this.cx - this.bx) * (y - this.cy)) / this.det;
    let w = ((this.cy - this.ay) * (x - this.cx) + (this.ax - this.cx) * (y - this.cy)) / this.det;
    let m = 1 - s - w;
    s = Math.max(0, s); w = Math.max(0, w); m = Math.max(0, m);
    const sum = s + w + m || 1;
    s /= sum; w /= sum; m /= sum;
    const even = 1 / 3;
    if (Math.abs(s - even) < this.cfg.triangleSnap && Math.abs(w - even) < this.cfg.triangleSnap
      && Math.abs(m - even) < this.cfg.triangleSnap) { s = even; w = even; m = even; }
    const b = this.bary;
    b.s = s; b.w = w; b.m = m;
    return b;
  }

  dragTo(e) {
    const r = this.rect;
    if (!r || r.width <= 0 || r.height <= 0) return;
    const vb = this.cfg.triangleViewBox;
    const b = this.barycentric(((e.clientX - r.left) / r.width) * vb, ((e.clientY - r.top) / r.height) * vb);
    this.onEnergy?.(b.s, b.w, b.m);
  }

  /** Writes the SVG position of split (s, w, m) into circle c when it moved by a step; keys = cache fields */
  place(c, s, w, m, kx, ky) {
    const step = this.cfg.triangleStep;
    const x = Math.round((s * this.ax + w * this.bx + m * this.cx) / step) * step;
    const y = Math.round((s * this.ay + w * this.by + m * this.cy) / step) * step;
    const v = this.v;
    if (x !== v[kx] || y !== v[ky]) { v[kx] = x; v[ky] = y; c.setAttribute('cx', x); c.setAttribute('cy', y); }
  }

  /**
   * @param {number} torsoYaw  view yaw (world; radar heading)
   * @param {{ shield: number, weapons: number, move: number }} target  energy split target (PlayerController.energy)
   */
  update(torsoYaw, target) {
    const sim = this.sim;
    const p = sim.player;
    const cfg = this.cfg;
    const v = this.v;
    const PERCENT = cfg.percent;

    // heat
    const heat = Math.round((p.heat / sim.world.heat.max) * PERCENT);
    if (heat !== v.heat) { v.heat = heat; this.heatFill.style.transform = `scaleY(${Math.min(1, heat / PERCENT)})`; }
    if (p.overheated !== v.hot) { v.hot = p.overheated; this.heatBox.classList.toggle('smc-hot', p.overheated); }

    // energy: target knob, actual dot, percentages of the actual split
    this.place(this.knob, target.shield, target.weapons, target.move, 'knobX', 'knobY');
    const en = p.energy;
    this.place(this.dot, en.shield, en.weapons, en.move, 'dotX', 'dotY');
    const ps = Math.round(en.shield * PERCENT), pw = Math.round(en.weapons * PERCENT), pm = Math.round(en.move * PERCENT);
    if (ps !== v.ps) { v.ps = ps; this.pctS.textContent = `${ps} %`; }
    if (pw !== v.pw) { v.pw = pw; this.pctW.textContent = `${pw} %`; }
    if (pm !== v.pm) { v.pm = pm; this.pctM.textContent = `${pm} %`; }

    // shield (share of the largest possible shield) + capacity mark
    const sh = Math.round((p.shield / this.shieldTop) * PERCENT);
    if (sh !== v.sh) { v.sh = sh; this.shieldFill.style.transform = `scaleX(${sh / PERCENT})`; }
    const cap = Math.round((p.shieldMax / this.shieldTop) * PERCENT);
    if (cap !== v.cap) { v.cap = cap; this.shieldCap.style.left = `${cap}%`; }

    // radar (heading-up): right = x cos - z sin, forward = -x sin - z cos (yaw 0 = -Z, + = left)
    const R = cfg.radarPx / 2;
    const scale = R / cfg.radarRangeM;
    const cos = Math.cos(torsoYaw), sin = Math.sin(torsoYaw);
    const locked = p.lockState !== LOCK.NONE ? p.lockTarget : -1;
    for (let i = 0; i < sim.mechs.length; i++) {
      const d = this.enemyDots[i];
      if (!d) continue;
      const o = sim.mechs[i];
      const on = o.alive;
      if (on !== d.on) { d.on = on; d.el.classList.toggle('smc-on', on); }
      if (!on) continue;
      this.radarDot(d, o.x - p.x, o.z - p.z, cos, sin, scale, R);
      const lock = i === locked;
      if (lock !== d.lock) { d.lock = lock; d.el.classList.toggle('smc-locked', lock); }
    }
    const pool = sim.projectiles;
    let n = 0;
    for (let i = 0; i < pool.count && n < this.missileDots.length; i++) {
      const pr = pool.list[i];
      if (pr.kind !== WEAPON_KIND.missile) continue;
      const d = this.missileDots[n++];
      if (!d.on) { d.on = true; d.el.classList.add('smc-on'); }
      const own = pr.team === p.team;
      if (own !== d.own) { d.own = own; d.el.classList.toggle('smc-own', own); }
      this.radarDot(d, pr.x - p.x, pr.z - p.z, cos, sin, scale, R);
    }
    for (let i = n; i < this.missileDots.length; i++) {
      const d = this.missileDots[i];
      if (d.on) { d.on = false; d.el.classList.remove('smc-on'); }
    }

    // lock status
    if (this.hasLock) {
      const st = p.lockState;
      if (st !== v.lock) {
        v.lock = st;
        this.lockText.textContent = this.t(LOCK_KEYS[st]);
        this.lockRow.dataset.state = String(st);
      }
      const w = lockWeapon(p);
      const f = w && st !== LOCK.NONE ? Math.round((p.lockProgress / w.lockTime) * PERCENT) : 0;
      if (f !== v.lockFill) { v.lockFill = f; this.lockFill.style.transform = `scaleX(${f / PERCENT})`; }
    }
  }

  /** Places a radar dot for a world offset (dx, dz); beyond the range it sits on the rim */
  radarDot(d, dx, dz, cos, sin, scale, R) {
    let rx = (dx * cos - dz * sin) * scale;
    let fy = (-dx * sin - dz * cos) * scale;
    const len = Math.sqrt(rx * rx + fy * fy);
    if (len > R) { rx *= R / len; fy *= R / len; }
    const step = this.cfg.radarStepPx;
    const x = Math.round((R + rx) / step) * step, y = Math.round((R - fy) / step) * step;
    if (x !== d.x || y !== d.y) { d.x = x; d.y = y; d.el.style.transform = `translate(${x}px, ${y}px)`; }
  }

  dispose() {
    this.svg.removeEventListener('pointerdown', this.onDown);
    this.svg.removeEventListener('pointermove', this.onMove);
    this.svg.removeEventListener('pointerup', this.onUp);
    this.svg.removeEventListener('pointercancel', this.onUp);
    this.svg.removeEventListener('lostpointercapture', this.onUp);
    this.root.remove();
  }
}
