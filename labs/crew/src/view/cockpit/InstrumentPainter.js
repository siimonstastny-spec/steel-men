// STEEL MEN: Crew - block C10: paints the cockpit instruments (block C4 content) into the screens atlas
// (cockpit/screens.js). Four screens, left to right:
//   heat   - vertical column, red zone, recovery mark, "overheat" warning
//   tri    - energy triangle: shield top, weapons bottom left, move bottom right; hollow knob = target split, dot = the
//            reactor's actual split; percentages of the actual split below
//   mid    - shield bar (capacity mark moves with the shield share) + the own mech schematic (part states)
//   radar  - heading-up (torso direction = up): mechs, missiles in flight, locked target; lock status line
// Each frame update() only compares rounded values with the cached ones; a screen whose values changed is marked dirty
// and repainted at most COCKPIT_SCREENS.redrawHz times per second (graphics tier). No allocation per frame.

import { WEAPON_KIND } from '../../sim/world.js';
import { LOCK, lockWeapon } from '../../sim/lock.js';
// [C25] Defense on the radar: monsters (boss bigger), the building (square), open portals (rings), the locked monster
import { MONSTER_LOCK } from '../../sim/monsterRef.js';
import { DEFENSE_HUD } from '../../config.js';
import { openPortalMask, portalIsOpen } from '../portalState.js';

const LOCK_KEYS = ['arena.lock.none', 'arena.lock.search', 'arena.lock.locked'];
const SQRT3_2 = Math.sqrt(3) / 2;
const TAU = Math.PI * 2;
const EVEN = 1 / 3;
const SCREEN = { heat: 0, tri: 1, mid: 2, radar: 3 };
// radar signature mixing (change detection only; a collision just delays one repaint)
const SIG_X = 73856093, SIG_Y = 19349663, SIG_F = 83492791, SIG_MOD = 2147483647;

export class InstrumentPainter {
  /**
   * @param {object} screens  CockpitScreens
   * @param {(key: string) => string} t
   * @param {object} sim      ArenaSim (read only)
   * @param {object} hud      ARENA_HUD (heatRedZoneShare, triangle*, radar*, part thresholds)
   */
  constructor(screens, t, sim, hud) {
    this.screens = screens;
    this.cfg = screens.cfg;
    this.hud = hud;
    this.sim = sim;
    this.ctx = screens.ctx;
    this.text = {
      heat: t('arena.hud.heat'), overheat: t('arena.hud.overheat'), shield: t('arena.energy.shield'),
      weapons: t('arena.energy.weapons'), move: t('arena.energy.move'), lock: LOCK_KEYS.map((k) => t(k)),
    };
    this.hasLock = lockWeapon(sim.player) !== null;
    const capCurve = sim.world.energy.shieldCapacity;
    this.shieldTop = sim.world.shield.max * Math.max(capCurve[0], 1, capCurve[1]);

    // energy triangle in the tri screen, in units of the screen height (x from the left, y from the top)
    const c = this.cfg;
    const a = screens.atlas.tri;
    const aspect = a.w / a.h;
    const S = c.triSize;
    const left = (aspect - S) / 2;
    const pad = (S * hud.trianglePad) / hud.triangleViewBox;
    const side = S - 2 * pad;
    const th = side * SQRT3_2;
    const top = c.triTop + (S - th) / 2;
    this.triAspect = aspect;
    this.ax = left + S / 2; this.ay = top;
    this.bx = left + pad; this.by = top + th;
    this.cx = left + S - pad; this.cy = top + th;
    this.det = (this.by - this.cy) * (this.ax - this.cx) + (this.cx - this.bx) * (this.ay - this.cy);
    this.bary = { s: EVEN, w: EVEN, m: EVEN };

    // schematic: part boxes, front view (x right, y up) - bounds of the own mech
    const parts = sim.player.def.parts;
    let minX = Infinity, maxX = -Infinity, maxY = 0;
    for (const p of parts) {
      minX = Math.min(minX, p.box[0]); maxX = Math.max(maxX, p.box[3]); maxY = Math.max(maxY, p.box[4]);
    }
    this.schem = { minX, maxX, maxY };
    this.partState = new Int8Array(parts.length).fill(-1);

    // fonts: every atlas rect has the same height, so the sizes are fixed for the painter's lifetime
    const px = (share) => Math.max(1, Math.round(share * a.h));
    this.font = `${px(c.labelSize)}px ${c.font}`;
    this.fontBold = `bold ${px(c.labelSize)}px ${c.font}`;
    this.fontValue = `${px(c.valueSize)}px ${c.font}`;

    this.dirty = new Uint8Array(4);
    this.lastDraw = -Infinity;
    this.reset();
  }

  /** Forget cached values (new round): everything repaints */
  reset() {
    this.v = { heat: -1, hot: null, kx: -1, ky: -1, dx: -1, dy: -1, ps: -1, pw: -1, pm: -1, sh: -1, cap: -1,
      radar: -1, lock: -1, lockFill: -1 };
    this.partState.fill(-1);
    this.dirty.fill(1);
    this.lastDraw = -Infinity;
  }

  /**
   * Barycentric split (shield, weapons, move) of a point given in shares of the tri screen (nx right, ny down),
   * clamped into the triangle, snapped to the even split nearby -> this.bary
   */
  barycentric(nx, ny) {
    const x = nx * this.triAspect, y = ny;
    let s = ((this.by - this.cy) * (x - this.cx) + (this.cx - this.bx) * (y - this.cy)) / this.det;
    let w = ((this.cy - this.ay) * (x - this.cx) + (this.ax - this.cx) * (y - this.cy)) / this.det;
    let m = 1 - s - w;
    s = Math.max(0, s); w = Math.max(0, w); m = Math.max(0, m);
    const sum = s + w + m || 1;
    s /= sum; w /= sum; m /= sum;
    const snap = this.hud.triangleSnap;
    if (Math.abs(s - EVEN) < snap && Math.abs(w - EVEN) < snap && Math.abs(m - EVEN) < snap) { s = EVEN; w = EVEN; m = EVEN; }
    const b = this.bary;
    b.s = s; b.w = w; b.m = m;
    return b;
  }

  /**
   * @param {number} torsoYaw  view yaw (world; radar heading)
   * @param {{ shield: number, weapons: number, move: number }} target  energy split target
   * @param {number} now       ms (performance.now): the repaint rate limit
   */
  update(torsoYaw, target, now) {
    const sim = this.sim;
    const p = sim.player;
    const hud = this.hud;
    const v = this.v;
    const PERCENT = hud.percent;
    const d = this.dirty;

    // heat
    const heat = Math.round((p.heat / sim.world.heat.max) * PERCENT);
    if (heat !== v.heat || p.overheated !== v.hot) { v.heat = heat; v.hot = p.overheated; d[SCREEN.heat] = 1; }

    // energy (positions quantised to the HUD step share of the triangle)
    const q = PERCENT / hud.triangleStep;
    const kx = Math.round(target.shield * q), ky = Math.round(target.weapons * q);
    const en = p.energy;
    const dx = Math.round(en.shield * q), dy = Math.round(en.weapons * q);
    const ps = Math.round(en.shield * PERCENT), pw = Math.round(en.weapons * PERCENT), pm = Math.round(en.move * PERCENT);
    if (kx !== v.kx || ky !== v.ky || dx !== v.dx || dy !== v.dy || ps !== v.ps || pw !== v.pw || pm !== v.pm) {
      v.kx = kx; v.ky = ky; v.dx = dx; v.dy = dy; v.ps = ps; v.pw = pw; v.pm = pm;
      d[SCREEN.tri] = 1;
    }

    // shield + schematic
    const sh = Math.round((p.shield / this.shieldTop) * PERCENT);
    const cap = Math.round((p.shieldMax / this.shieldTop) * PERCENT);
    if (sh !== v.sh || cap !== v.cap) { v.sh = sh; v.cap = cap; d[SCREEN.mid] = 1; }
    const parts = p.def.parts;
    for (let i = 0; i < parts.length; i++) {
      const st = this.partStateOf(p, i);
      if (st !== this.partState[i]) { this.partState[i] = st; d[SCREEN.mid] = 1; }
    }

    // radar + lock
    const sig = this.radarSignature(torsoYaw);
    if (sig !== v.radar) { v.radar = sig; d[SCREEN.radar] = 1; }
    if (this.hasLock) {
      const st = p.lockState;
      const w = lockWeapon(p);
      const f = w && st !== LOCK.NONE ? Math.round((p.lockProgress / w.lockTime) * PERCENT) : 0;
      if (st !== v.lock || f !== v.lockFill) { v.lock = st; v.lockFill = f; d[SCREEN.radar] = 1; }
    }

    if (!(d[0] | d[1] | d[2] | d[3]) || now - this.lastDraw < this.screens.redrawMs) return;
    this.lastDraw = now;
    if (d[SCREEN.heat]) this.drawHeat(this.screens.atlas.heat);
    if (d[SCREEN.tri]) this.drawTri(this.screens.atlas.tri, target);
    if (d[SCREEN.mid]) this.drawMid(this.screens.atlas.mid);
    if (d[SCREEN.radar]) this.drawRadar(this.screens.atlas.radar, torsoYaw);
    d.fill(0);
    this.screens.markDrawn();
  }

  partStateOf(p, i) {
    const share = p.partHp[i] / p.def.parts[i].hp;
    return share <= 0 ? 3 : share < this.hud.partCriticalBelow ? 2 : share < this.hud.partDamagedBelow ? 1 : 0;
  }

  /** Integer signature of everything the radar shows (quantised to the radar step) */
  radarSignature(torsoYaw) {
    const sim = this.sim;
    const p = sim.player;
    const hud = this.hud;
    const scale = 1 / (hud.radarRangeM * hud.radarStepPx) * (this.screens.atlas.radar.h * this.cfg.radarDiscShare / 2);
    const cos = Math.cos(torsoYaw), sin = Math.sin(torsoYaw);
    const locked = p.lockState !== LOCK.NONE ? p.lockTarget : -1;
    let sig = 0;
    for (let i = 0; i < sim.mechs.length; i++) {
      if (i === sim.playerIndex) continue;
      const o = sim.mechs[i];
      if (!o.alive) continue;
      const dx = o.x - p.x, dz = o.z - p.z;
      const rx = Math.round((dx * cos - dz * sin) * scale), fy = Math.round((-dx * sin - dz * cos) * scale);
      sig = (sig + (rx * SIG_X) ^ (fy * SIG_Y) ^ ((i + 1) * SIG_F) ^ (i === locked ? SIG_F : 0)) % SIG_MOD;
    }
    const pool = sim.projectiles;
    for (let i = 0; i < pool.count; i++) {
      const pr = pool.list[i];
      if (pr.kind !== WEAPON_KIND.missile) continue;
      const dx = pr.x - p.x, dz = pr.z - p.z;
      const rx = Math.round((dx * cos - dz * sin) * scale), fy = Math.round((-dx * sin - dz * cos) * scale);
      sig = (sig + ((rx * SIG_X) ^ (fy * SIG_Y)) + pr.team) % SIG_MOD;
    }
    // [C25] monsters, the building and the portals turn / move with the own mech too
    const mons = sim.monsters;
    if (mons) {
      const list = mons.list;
      for (let i = 0; i < list.length; i++) {
        const o = list[i];
        if (!o.alive) continue;
        const dx = o.x - p.x, dz = o.z - p.z;
        const rx = Math.round((dx * cos - dz * sin) * scale), fy = Math.round((-dx * sin - dz * cos) * scale);
        sig = (sig + ((rx * SIG_X) ^ (fy * SIG_Y) ^ ((i + 1) * SIG_F)) + (o.id + MONSTER_LOCK === locked ? SIG_F : 0)) % SIG_MOD;
      }
      const c = sim.core;
      if (c) {
        const dx = c.x - p.x, dz = c.z - p.z;
        const rx = Math.round((dx * cos - dz * sin) * scale), fy = Math.round((-dx * sin - dz * cos) * scale);
        sig = (sig + ((rx * SIG_X) ^ (fy * SIG_Y)) + (c.alive ? 1 : 2)) % SIG_MOD;
      }
      const portals = sim.world.defense?.portals;   // only open portals are shown
      if (portals) sig = (sig + (openPortalMask(sim, portals.length) + 1) * SIG_F) % SIG_MOD;
    }
    return sig;
  }

  // ------------------------------------------------------------------------------------------------ drawing helpers

  /** Clears screen rect r and draws its frame */
  begin(r) {
    const ctx = this.ctx;
    const c = this.cfg;
    ctx.save();
    ctx.beginPath();
    ctx.rect(r.x, r.y, r.w, r.h);
    ctx.clip();
    ctx.fillStyle = c.background;
    ctx.fillRect(r.x, r.y, r.w, r.h);
    ctx.strokeStyle = c.frame;
    ctx.lineWidth = Math.max(1, c.lineWidth * r.h);
    ctx.strokeRect(r.x + ctx.lineWidth / 2, r.y + ctx.lineWidth / 2, r.w - ctx.lineWidth, r.h - ctx.lineWidth);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
  }

  end() { this.ctx.restore(); }

  label(text, x, y, font, color, maxW) {
    const ctx = this.ctx;
    ctx.font = font;
    ctx.fillStyle = color;
    ctx.fillText(text, x, y, maxW);
  }

  /** Horizontal bar: fill share 0..1, optional mark share (or -1) */
  bar(x, y, w, h, share, color, mark, markColor) {
    const ctx = this.ctx;
    ctx.fillStyle = this.cfg.triFace;
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = color;
    ctx.fillRect(x, y, w * Math.max(0, Math.min(1, share)), h);
    if (mark >= 0) {
      ctx.fillStyle = markColor;
      ctx.fillRect(x + w * Math.min(1, mark) - 1, y - 1, 2, h + 2);
    }
  }

  dot(x, y, r, color) {
    const ctx = this.ctx;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.fill();
  }

  // ------------------------------------------------------------------------------------------------ screens

  drawHeat(r) {
    const c = this.cfg, hud = this.hud, ctx = this.ctx, v = this.v;
    const sim = this.sim;
    this.begin(r);
    const pad = c.pad * r.h;
    this.label(this.text.heat, r.x + r.w / 2, r.y + pad + c.labelSize * r.h / 2, this.font, c.dim, r.w - pad);
    const colW = r.w * c.heatColumnShare;
    const x = r.x + (r.w - colW) / 2;
    const top = r.y + c.heatColumnTop * r.h;
    const bottom = r.y + r.h - c.heatColumnBottom * r.h;
    const h = bottom - top;
    ctx.fillStyle = c.triFace;
    ctx.fillRect(x, top, colW, h);
    ctx.fillStyle = c.heatRed;
    ctx.fillRect(x, top, colW, h * (1 - hud.heatRedZoneShare));
    const share = Math.min(1, v.heat / hud.percent);
    ctx.fillStyle = v.hot ? c.heatHot : c.heatFill;
    ctx.fillRect(x, bottom - h * share, colW, h * share);
    ctx.fillStyle = c.heatMark;
    const markY = bottom - h * (sim.world.heat.recoverBelow / sim.world.heat.max);
    ctx.fillRect(x - colW * 0.2, markY, colW * 1.4, Math.max(1, c.lineWidth * r.h));
    if (v.hot) {
      this.label(this.text.overheat, r.x + r.w / 2, bottom + (r.y + r.h - bottom) / 2, this.fontBold, c.warn, r.w - pad);
    }
    this.end();
  }

  drawTri(r, target) {
    const c = this.cfg, ctx = this.ctx, v = this.v;
    this.begin(r);
    const H = r.h;
    const X = (x) => r.x + x * H, Y = (y) => r.y + y * H;
    ctx.fillStyle = c.triFace;
    ctx.strokeStyle = c.triEdge;
    ctx.lineWidth = Math.max(1, c.lineWidth * H);
    ctx.beginPath();
    ctx.moveTo(X(this.ax), Y(this.ay));
    ctx.lineTo(X(this.bx), Y(this.by));
    ctx.lineTo(X(this.cx), Y(this.cy));
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    const mx = (this.ax + this.bx + this.cx) / 3, my = (this.ay + this.by + this.cy) / 3;
    ctx.strokeStyle = c.triAxis;
    ctx.beginPath();
    ctx.moveTo(X(mx), Y(my)); ctx.lineTo(X(this.ax), Y(this.ay));
    ctx.moveTo(X(mx), Y(my)); ctx.lineTo(X(this.bx), Y(this.by));
    ctx.moveTo(X(mx), Y(my)); ctx.lineTo(X(this.cx), Y(this.cy));
    ctx.stroke();
    // actual split (dot) and target (hollow knob)
    const en = this.sim.player.energy;
    const knobR = (this.hud.triangleKnobR / this.hud.triangleViewBox) * c.triSize * H;
    this.dot(this.splitX(X, en.shield, en.weapons, en.move), this.splitY(Y, en.shield, en.weapons, en.move), knobR / 2, c.triDot);
    ctx.strokeStyle = c.triKnob;
    ctx.lineWidth = Math.max(1, 2 * c.lineWidth * H);
    ctx.beginPath();
    ctx.arc(this.splitX(X, target.shield, target.weapons, target.move),
      this.splitY(Y, target.shield, target.weapons, target.move), knobR, 0, TAU);
    ctx.stroke();
    // percentages: shield (left), weapons (middle), move (right) of the actual split
    const rowY = r.y + (c.triTop + c.triSize) * H;
    const restH = r.y + H - rowY;
    const colW = r.w / 3;
    const nameY = rowY + restH * 0.3, pctY = rowY + restH * 0.7;
    this.label(this.text.shield, r.x + colW * 0.5, nameY, this.font, c.dim, colW);
    this.label(this.text.weapons, r.x + colW * 1.5, nameY, this.font, c.dim, colW);
    this.label(this.text.move, r.x + colW * 2.5, nameY, this.font, c.dim, colW);
    this.label(`${v.ps} %`, r.x + colW * 0.5, pctY, this.fontValue, c.text, colW);
    this.label(`${v.pw} %`, r.x + colW * 1.5, pctY, this.fontValue, c.text, colW);
    this.label(`${v.pm} %`, r.x + colW * 2.5, pctY, this.fontValue, c.text, colW);
    this.end();
  }

  splitX(X, s, w, m) { return X(s * this.ax + w * this.bx + m * this.cx); }
  splitY(Y, s, w, m) { return Y(s * this.ay + w * this.by + m * this.cy); }

  drawMid(r) {
    const c = this.cfg, ctx = this.ctx, v = this.v, hud = this.hud;
    this.begin(r);
    const pad = c.pad * r.h;
    this.label(this.text.shield, r.x + r.w / 2, r.y + pad + c.labelSize * r.h / 2, this.font, c.dim, r.w - pad);
    const barY = r.y + pad + c.labelSize * r.h + pad * 0.5;
    this.bar(r.x + pad, barY, r.w - 2 * pad, c.barHeight * r.h, v.sh / hud.percent, c.shieldFill, v.cap / hud.percent,
      c.shieldCap);
    // schematic below: fitted into the remaining area, front view
    const top = r.y + c.schematicTop * r.h;
    const areaW = r.w - 2 * c.schematicPad * r.w;
    const areaH = r.y + r.h - top - c.schematicPad * r.h;
    const sm = this.schem;
    const k = Math.min(areaW / (sm.maxX - sm.minX), areaH / sm.maxY);
    const x0 = r.x + (r.w - (sm.maxX - sm.minX) * k) / 2;
    const y0 = top + (areaH - sm.maxY * k) / 2;
    const parts = this.sim.player.def.parts;
    for (let i = 0; i < parts.length; i++) {
      const b = parts[i].box;
      ctx.fillStyle = c.partColors[Math.max(0, this.partState[i])];
      ctx.fillRect(x0 + (b[0] - sm.minX) * k, y0 + (sm.maxY - b[4]) * k,
        Math.max(1, (b[3] - b[0]) * k - 1), Math.max(1, (b[4] - b[1]) * k - 1));
    }
    this.end();
  }

  drawRadar(r, torsoYaw) {
    const c = this.cfg, ctx = this.ctx, hud = this.hud;
    const sim = this.sim;
    const p = sim.player;
    this.begin(r);
    const R = (r.h * c.radarDiscShare) / 2;
    const cx = r.x + r.w / 2;
    const cy = r.y + c.pad * r.h + R;
    ctx.strokeStyle = c.radarRing;
    ctx.lineWidth = Math.max(1, c.lineWidth * r.h);
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, TAU);
    ctx.moveTo(cx + R / 2, cy);
    ctx.arc(cx, cy, R / 2, 0, TAU);
    ctx.stroke();
    // me: triangle pointing up (torso direction)
    const t = c.meTriangle * r.h;
    ctx.fillStyle = c.radarMe;
    ctx.beginPath();
    ctx.moveTo(cx, cy - t);
    ctx.lineTo(cx - t * 0.6, cy + t * 0.6);
    ctx.lineTo(cx + t * 0.6, cy + t * 0.6);
    ctx.closePath();
    ctx.fill();

    const scale = R / hud.radarRangeM;
    const cos = Math.cos(torsoYaw), sin = Math.sin(torsoYaw);
    const locked = p.lockState !== LOCK.NONE ? p.lockTarget : -1;
    const dotR = c.dotPx * r.h;
    if (sim.monsters) this.drawRadarDefense(cx, cy, R, scale, cos, sin, dotR, locked);   // [C25] under the mechs
    for (let i = 0; i < sim.mechs.length; i++) {
      if (i === sim.playerIndex) continue;
      const o = sim.mechs[i];
      if (!o.alive) continue;
      this.radarPoint(o.x - p.x, o.z - p.z, cos, sin, scale, R);
      const x = cx + this.rx, y = cy - this.ry;
      if (i === locked) this.dot(x, y, dotR * 1.8, c.radarLock);
      this.dot(x, y, dotR, o.team === p.team ? c.radarFriend : c.radarEnemy);
    }
    const pool = sim.projectiles;
    const mr = c.missileDotPx * r.h;
    let n = 0;
    for (let i = 0; i < pool.count && n < hud.radarMissileDots; i++) {
      const pr = pool.list[i];
      if (pr.kind !== WEAPON_KIND.missile) continue;
      n++;
      this.radarPoint(pr.x - p.x, pr.z - p.z, cos, sin, scale, R);
      this.dot(cx + this.rx, cy - this.ry, mr, pr.team === p.team ? c.radarOwnMissile : c.radarMissile);
    }

    if (this.hasLock) {
      const st = this.v.lock;
      const color = st === LOCK.LOCKED ? c.lockOn : st === LOCK.NONE ? c.dim : c.lockSearch;
      const rowY = r.y + c.lockRowTop * r.h;
      const pad = c.pad * r.h;
      this.label(this.text.lock[st] ?? '', r.x + r.w * 0.3, rowY, st === LOCK.LOCKED ? this.fontBold : this.font, color,
        r.w * 0.55);
      this.bar(r.x + r.w * 0.6, rowY - c.barHeight * r.h / 2, r.w * 0.4 - pad, c.barHeight * r.h,
        this.v.lockFill / hud.percent, color, -1, null);
    }
    this.end();
  }

  /** [C25] Portals (rings), the building (square), monsters (dots, boss bigger, the locked one ringed) */
  drawRadarDefense(cx, cy, R, scale, cos, sin, dotR, locked) {
    const ctx = this.ctx;
    const sim = this.sim;
    const p = sim.player;
    const D = DEFENSE_HUD;
    const portals = sim.world.defense?.portals;
    if (portals) {
      ctx.strokeStyle = D.radarPortal;
      const open = openPortalMask(sim, portals.length);   // closed portals are not on the radar
      for (let i = 0; i < portals.length; i++) {
        if (!portalIsOpen(open, i)) continue;
        this.radarPoint(portals[i].x - p.x, portals[i].z - p.z, cos, sin, scale, R);
        ctx.beginPath();
        ctx.arc(cx + this.rx, cy - this.ry, dotR * D.radarPortalSize, 0, TAU);
        ctx.stroke();
      }
    }
    const core = sim.core;
    if (core) {
      this.radarPoint(core.x - p.x, core.z - p.z, cos, sin, scale, R);
      const s = dotR * D.radarCoreSize;
      ctx.fillStyle = D.radarCore;
      if (core.alive) ctx.fillRect(cx + this.rx - s, cy - this.ry - s, s * 2, s * 2);
      else { ctx.strokeStyle = D.radarCore; ctx.strokeRect(cx + this.rx - s, cy - this.ry - s, s * 2, s * 2); }
    }
    const list = sim.monsters.list;
    for (let i = 0; i < list.length; i++) {
      const o = list[i];
      if (!o.alive) continue;
      this.radarPoint(o.x - p.x, o.z - p.z, cos, sin, scale, R);
      const x = cx + this.rx, y = cy - this.ry;
      const rr = dotR * (o.boss ? D.radarBossDot : D.radarMonsterDot);
      if (o.id + MONSTER_LOCK === locked) this.dot(x, y, rr * 1.8, this.cfg.radarLock);
      this.dot(x, y, rr, o.boss ? D.radarBoss : D.radarMonster);
    }
  }

  /** Radar offset of a world offset (dx, dz) -> this.rx (right), this.ry (forward); beyond the range on the rim */
  radarPoint(dx, dz, cos, sin, scale, R) {
    let rx = (dx * cos - dz * sin) * scale;
    let fy = (-dx * sin - dz * cos) * scale;
    const len = Math.sqrt(rx * rx + fy * fy);
    if (len > R) { rx *= R / len; fy *= R / len; }
    this.rx = rx;
    this.ry = fy;
  }

  dispose() {
    this.ctx = null;
  }
}
