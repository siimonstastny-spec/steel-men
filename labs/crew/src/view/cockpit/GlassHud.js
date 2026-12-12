// STEEL MEN: Crew - block C32: HUD projected on the visor glass (HUD levels light / clear). Binding layout of drawings
// A / T (docs/cockpit-concepts/earth/index.html, glassHud): heading tape with the legs marker (top), heat (left) and
// shield (right) as segment rails, energy triangle (bottom left, draggable through CockpitInstruments' hit area),
// sonar + own mech schematic (bottom right), both arms' readouts under the crosshair, the missile lock box over the
// locked target (square military brackets). Colour = the faction's glass glow (data/cockpit.json), lines with a dark
// rim (readable against the sky).
//
// One canvas over the view (pointer-events none) in drawing units (view height = COCKPIT_GLASS.unitsPerHeight), plus
// one small DOM box for the lock (it follows the target every frame by a transform). update() compares quantised
// values with the cached ones; the canvas is redrawn only when one changed, at most COCKPIT_GLASS.redrawHz per second
// (graphics tier), pixel ratio capped per tier. No allocation per frame. dispose() removes both elements and the
// resize observer.
//
// Block C37: the drawing config is a constructor parameter and the energy hit area / drag corners / lock box / extra
// dirty values are overridable methods (layoutTri, triCorners, buildLockBox, extraDirty): GlassHudVenus draws the Venus
// variant on the same base.

import { hudWeaponName } from '../weaponLabel.js';
import { COCKPIT_GLASS,COCKPIT_SCREENS, DEFENSE_HUD } from '../../config.js';
import { energyShift, glassArmLabelHalf, glassTextScale, shieldShift } from './hudFit.js';   // [C46 QA] text floors, labels kept clear
import { openPortalMask, portalIsOpen } from '../portalState.js';   // [C25] Defense portals on the sonar
import { WEAPON_KIND } from '../../sim/world.js';
import { LOCK } from '../../sim/lock.js';
import { MONSTER_LOCK, VEHICLE_LOCK, isVehicleRef } from '../../sim/monsterRef.js';
import { VEHICLE_HUD } from '../../config.js';   // [C95] vehicle contacts on the sonar
import { CONTACT_HUD } from '../../config.js';   // [C97] aircraft triangles, neutral contacts
import { el } from '../dom.js';
import { litOf, shieldReadout, shieldTopOf } from './hudValues.js';
import { drawEnergyIcon, energyIconPos, ENERGY_ICON_COUNT } from './energyIcons.js';   // [C81] corner icons
import { isArmBroken, PART_STATE_BROKEN, weaponLostKey } from '../armState.js';   // [C60] Defense: broken arm != shot off

const TAU = Math.PI * 2;
const EVEN = 1 / 3;
// equilateral triangle of side 1 around its centroid: apex above, base below
const TRI_APEX = Math.sqrt(3) / 3, TRI_BASE = Math.sqrt(3) / 6;
const EMPTY_DASH = [];
const SVG_NS = 'http://www.w3.org/2000/svg';
// radar / schematic signature mixing (change detection only; a collision just delays one repaint)
const SIG_X = 73856093, SIG_Y = 19349663, SIG_F = 83492791, SIG_MOD = 2147483647;

export class GlassHud {
  /**
   * @param {HTMLElement} parent  HUD root
   * @param {(key: string, params?: object) => string} t
   * @param {object} sim          ArenaSim (read only)
   * @param {object} hud          ARENA_HUD
   * @param {{ glow: string }} glass  the faction's glass style
   * @param {string} tier         'full' | 'reduced' | 'minimal' (graphics)
   * @param {object} [cfg]        drawing config ([C37] COCKPIT_GLASS_VENUS for the Venus subclass)
   */
  constructor(parent, t, sim, hud, glass, tier, cfg = COCKPIT_GLASS) {
    const g = cfg;
    this.cfg = g;
    this.fonts = {};   // [C37] canvas font per size (drawing units), filled on first use
    this.hud = hud;
    this.sim = sim;
    this.glow = glass.glow;
    this.redrawMs = 1000 / (g.redrawHz[tier] ?? g.redrawHz.full);
    this.ratioMax = g.pixelRatioMax[tier] ?? g.pixelRatioMax.full;
    const up = (s) => String(s).toLocaleUpperCase();
    this.text = {
      heat: up(t('arena.hud.heat')), overheat: up(t('arena.hud.overheat')), shield: up(t('arena.energy.shield')),
      lock: up(t('arena.glass.lock')), lost: up(t(weaponLostKey(sim.player))), reloading: up(t('arena.hud.reloading')),
      // [C37] Venus glass: lock label, energy core, speedometer unit, the (inactive) cloak
      target: up(t('arena.glass.target')), energy: up(t('arena.glass.energy')), kmh: t('arena.glass.kmh'),
      cloak: up(t('arena.glass.cloak')),
    };
    const p = sim.player;
    this.armLabels = p.arms.map((arm) => up(hudWeaponName(arm.weapon, 'glass')));   // [C70] part name
    this.armChars = this.armLabels.reduce((m, s) => Math.max(m, s.length), 0);   // [C70] longest label (hudFit armChars)
    this.armState = new Int32Array(p.arms.length);
    this.partState = new Int8Array(p.def.parts.length);
    // schematic bounds (front view)
    let minX = Infinity, maxX = -Infinity, maxY = 0;
    for (const part of p.def.parts) {
      minX = Math.min(minX, part.box[0]); maxX = Math.max(maxX, part.box[3]); maxY = Math.max(maxY, part.box[4]);
    }
    this.schem = { minX, maxX, maxY };
    const capCurve = sim.world.energy.shieldCapacity;
    // [C83] reactor shield top + the mech's full part / area shield; shieldOut = shieldReadout result (no allocation)
    // shieldDef: the def it was computed for - a TDM loadout change (reinforce.js applyChoice) swaps p.def: update() recomputes
    this.reactorTop = sim.world.shield.max * Math.max(capCurve[0], 1, capCurve[1]);
    this.shieldTop = shieldTopOf(this.reactorTop, p);
    this.shieldDef = p.def;
    this.shieldOut = { value: 0, max: 0 };

    this.canvas = el('canvas', 'smc-glass smc-own', parent);   // smc-own: hidden while spectating (arenaStyles)
    Object.assign(this.canvas.style, { position: 'absolute', left: '0', top: '0', width: '100%', height: '100%', pointerEvents: 'none' });
    this.ctx = this.canvas.getContext('2d');
    // lock box: square brackets + label (static markup, coloured once), moved by a transform
    this.lockBox = el('div', 'smc-glass-lock', parent);
    Object.assign(this.lockBox.style, { position: 'absolute', left: '0', top: '0', pointerEvents: 'none', display: 'none' });
    this.buildLockBox();
    this.w = 0; this.h = 0; this.k = 1; this.W = 1;
    this.sc = 1;       // [C38] HUD size (shapes) ...
    this.tcomp = 1;    // ... and the text size on top of it (text scale / sc: text never below HUD_SCALE.minTextScale)
    // [C46] side clusters (0 left, 1 right) placed by hudFit.js: scale and shift (drawing units) around (sideX, anchorY);
    // sc null = the HUD size (no fit given)
    this.fit = [{ sc: null, dx: 0, dy: 0 }, { sc: null, dx: 0, dy: 0 }];
    this.armDy = 0;    // [C46 QA] arm readouts raised over the control targets (setFit)
    this.S = 1;        // [C38] base canvas scale of the current draw (CSS px per unit x pixel ratio)
    this.sx = 0; this.sy = 0;   // sonarPoint result
    // [C32 QA] Defense: the heading tape moves below the Defense panel (top centre, HudDefense) instead of touching it
    this.avoid = sim.defense ? parent.querySelector('.smc-def') : null;
    this.tapeDy = 0;
    this.triRect = { x: 0, y: 0, w: 0, h: 0, on: false };   // CSS px of the triangle's hit area
    this.layoutVersion = 0;
    this.bary = { s: EVEN, w: EVEN, m: EVEN };
    this.ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => this.observed()) : null;
    this.ro?.observe(this.canvas);
    // [C37, C32 QA fix] the Defense panel gets its final layout after this constructor (first Defense start): watch its
    // size too, and re-measure a few updates after every reset (no per-frame measuring)
    if (this.avoid) this.ro?.observe(this.avoid);
    this.avoidIn = 0;
    this.reset();
    this.resize();
  }

  /** Forget cached values (new round): everything repaints */
  /** [C67] The own mech came back in another loadout (team deathmatch): weapon labels of its arms again, redrawn */
  refreshArmLabels(sim) {
    const p = sim.player;
    this.armLabels = p.arms.map((arm) => String(hudWeaponName(arm.weapon, 'glass')).toLocaleUpperCase());   // as the constructor's up()
    this.armChars = this.armLabels.reduce((m, s) => Math.max(m, s.length), 0);
    if (this.armState.length !== p.arms.length) this.armState = new Int32Array(p.arms.length);
    this.armState.fill(-1);
    this.dirty = true;
  }

  reset() {
    this.v = { heat: -1, hot: null, sh: -1, cap: -1, kx: -1, ky: -1, dx: -1, dy: -1, ps: -1, pw: -1, pm: -1,
      yaw: 1e9, legs: 1e9, radar: -1, lock: -1, lx: 1e9, ly: 1e9, lockOn: null };
    this.armState.fill(-1);
    this.partState.fill(-1);
    this.dirty = true;
    this.lastDraw = -Infinity;
    if (this.k) this.measureAvoid();
    this.avoidIn = this.cfg.tape.avoidRemeasure ?? 0;   // [C37] once more when the HUD has been laid out
  }

  /** [C37] ResizeObserver: the canvas (view size) or the Defense panel (its final layout) changed */
  observed() {
    this.resize();
    this.remeasureAvoid();
  }

  /** [C37] Measures the Defense panel again; a changed tape shift repaints */
  remeasureAvoid() {
    if (!this.avoid) return;
    const before = this.tapeDy;
    this.measureAvoid();
    if (this.tapeDy !== before) this.dirty = true;
  }

  /** Heading tape shift (drawing units) so it starts tape.avoidGap below the Defense panel; resize / new round only */
  measureAvoid() {
    const e = this.avoid;
    this.tapeDy = 0;
    if (!e || !this.canvas.isConnected) return;
    const er = e.getBoundingClientRect();
    if (er.height <= 0) return;
    const bottom = (er.bottom - this.canvas.getBoundingClientRect().top) / this.k;
    this.tapeDy = Math.max(0, bottom + this.cfg.tape.avoidGap - this.cfg.tape.y);
  }

  /** Square military brackets (Earth lock) as inline SVG: corners + label above (drawing B / A lockBox) */
  buildLockBox() {
    const g = this.cfg, L = g.lock;
    const s = L.size, c = L.corner;
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', `${-s - L.width} ${-s - g.smallFont - L.labelGap - L.width} ${2 * (s + L.width)} ${2 * s + g.smallFont + L.labelGap + 2 * L.width}`);
    svg.style.overflow = 'visible';
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', `M${-s} ${-s + c}V${-s}H${-s + c}M${s - c} ${-s}H${s}V${-s + c}M${s} ${s - c}V${s}H${s - c}M${-s + c} ${s}H${-s}V${s - c}`);
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', g.red);
    path.setAttribute('stroke-width', String(L.width));
    path.setAttribute('paint-order', 'stroke');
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
    label.textContent = this.text.lock;
    svg.append(rim, path, label);
    this.lockSvg = svg;
    this.lockBox.appendChild(svg);
  }

  /** Canvas size from its CSS box (ResizeObserver; also the first call) */
  resize() {
    const w = Math.max(1, this.canvas.clientWidth), h = Math.max(1, this.canvas.clientHeight);
    if (w === this.w && h === this.h) return;
    this.w = w; this.h = h;
    const ratio = Math.min(this.ratioMax, globalThis.devicePixelRatio || 1);
    this.canvas.width = Math.round(w * ratio);
    this.canvas.height = Math.round(h * ratio);
    this.ratio = ratio;
    this.k = h / this.cfg.unitsPerHeight;          // CSS px per drawing unit
    this.W = w / this.k;                            // view width in drawing units
    this.relayout();
  }

  /** [C38] Hit area, lock box and Defense shift after a size change (view or HUD size); everything repaints */
  relayout() {
    this.layoutTri();
    this.scaleRect(this.triRect);
    this.layoutVersion++;
    // lock box size: the drawing's units scaled to the view and the HUD size
    const L = this.cfg.lock;
    const k = this.k * this.sc;
    const bw = 2 * (L.size + L.width) * k;
    const bh = (2 * L.size + this.cfg.smallFont + L.labelGap + 2 * L.width) * k;
    this.lockSvg.setAttribute('width', String(bw));
    this.lockSvg.setAttribute('height', String(bh));
    this.lockOffX = (L.size + L.width) * k;
    this.lockOffY = (L.size + this.cfg.smallFont + L.labelGap + L.width) * k;
    this.v.lx = 1e9;
    this.measureAvoid();
    this.dirty = true;
  }

  /**
   * [C38] HUD size: shapes x `scale`, text x `textScale` (Hud.setLook; HUD_SCALE.minTextScale already applied).
   * Called on a change only; the Defense panel (scaled by CSS before this call) is measured again.
   */
  setScale(scale, textScale = scale) {
    if (scale === this.sc && textScale === this.tsc) return;
    this.sc = scale;
    this.tsc = textScale;   // [C46] (group() derives the text size per group from it)
    this.tcomp = textScale / scale;
    this.fonts = {};   // canvas fonts per size: the sizes changed
    this.relayout();
  }

  /**
   * [C46] Side clusters placed by hudFit.js (Hud on resize / level / settings): [left, right] of { sc, dx, dy } (scale
   * and shift in drawing units around (sideX, scale.anchorY)); null = both at the HUD size, unmoved. Relayout on a change.
   */
  setFit(fit, armDy = 0) {
    let changed = armDy !== this.armDy;
    this.armDy = armDy;   // [C46 QA] arm readouts raised over the touch control targets (drawing units, <= 0)
    for (let i = 0; i < 2; i++) {
      const a = this.fit[i], b = fit ? fit[i] : null;
      const sc = b ? b.sc : null, dx = b ? b.dx : 0, dy = b ? b.dy : 0;
      if (a.sc !== sc || a.dx !== dx || a.dy !== dy) { a.sc = sc; a.dx = dx; a.dy = dy; changed = true; }
    }
    if (changed) this.relayout();
    // the same refit moves / scales the Defense panel (CSS, no ResizeObserver call): measure it again a few updates on
    if (this.avoid) this.avoidIn = this.cfg.tape.avoidRemeasure ?? 0;
  }

  /** [C38] x of the anchor of a side (-1 left, 1 right; drawing units): its rail */
  sideX(side) { return this.W * (side < 0 ? this.cfg.heat.xW : 1 - this.cfg.heat.xW); }

  /**
   * [C46 QA] Shift right (drawing units) of the left side's energy element (and speedometer) so it stays clear of the
   * heat label (narrow views, text grown on a small side; hudFit.energyShift - the fit's boxes use the same formula)
   */
  energyShift() {
    const sc = this.fit[0].sc ?? this.sc;
    return energyShift(this.cfg, this.W, glassTextScale(this.cfg, sc, this.k) / sc);
  }

  /** [C46 QA] x of the Earth energy triangle (drawing units) */
  energyX() { return this.W * this.cfg.energyTri.xW + this.energyShift(); }

  /**
   * [C46 QA] Shift left (drawing units) of the right side's radar and the element beside it so the radar stays clear of
   * the shield label (hudFit.shieldShift - the fit's boxes use the same formula)
   */
  shieldShift() {
    const sc = this.fit[1].sc ?? this.sc;
    return shieldShift(this.cfg, this.W, glassTextScale(this.cfg, sc, this.k) / sc);
  }

  /**
   * [C38] The following drawing is scaled by `sc` (default the HUD size) around (px, py) (drawing units); [C46] and
   * moved so that point lands on (tx, ty). Text keeps its floors at any group scale: HUD_SCALE.minTextScale and
   * [C46 QA] fit.minTextPx real px for the main font (glassTextScale).
   */
  group(px, py, sc = this.sc, tx = px, ty = py) {
    const S = this.S;
    this.ctx.setTransform(S * sc, 0, 0, S * sc, S * (tx - px * sc), S * (ty - py * sc));
    this.tcomp = glassTextScale(this.cfg, sc, this.k) / sc;
  }

  /** [C46] The following drawing belongs to side -1 (left) / 1 (right): its rail at anchorY, scaled / moved by the fit */
  sideGroup(side) {
    const f = this.fit[side < 0 ? 0 : 1];
    const px = this.sideX(side), py = this.cfg.scale.anchorY;
    this.group(px, py, f.sc ?? this.sc, px + f.dx, py + f.dy);
  }

  /** [C38] A rect in CSS px of the left side (the energy hit area) moved / sized like its drawing ([C46] incl. the fit) */
  scaleRect(r) {
    const f = this.fit[0], sc = f.sc ?? this.sc;
    if (sc === 1 && f.dx === 0 && f.dy === 0) return;
    const px = this.sideX(-1) * this.k, py = this.cfg.scale.anchorY * this.k;
    r.x = px + f.dx * this.k + (r.x - px) * sc;
    r.y = py + f.dy * this.k + (r.y - py) * sc;
    r.w *= sc;
    r.h *= sc;
  }

  /** Energy drag hit area -> this.triRect (CSS px, before the HUD size; [C37] the Venus core overrides) */
  layoutTri() {
    const T = this.cfg.energyTri;
    const half = T.size * (0.5 + T.hitPad);
    const r = this.triRect;
    r.x = (this.energyX() - half) * this.k;
    r.y = (T.y - half) * this.k;
    r.w = r.h = 2 * half * this.k;
    r.on = true;
  }

  /**
   * Drag triangle corners in drawing units -> this.tc { ax, ay, bx, by, cx, cy } (a = shield, b = weapons, c = move;
   * [C37] the Venus core overrides)
   */
  triCorners() {
    const T = this.cfg.energyTri;
    const tc = this.tc ??= { ax: 0, ay: 0, bx: 0, by: 0, cx: 0, cy: 0 };
    tc.ax = this.energyX(); tc.ay = T.y - T.size * TRI_APEX;
    tc.bx = tc.ax - T.size / 2; tc.by = T.y + T.size * TRI_BASE;
    tc.cx = tc.ax + T.size / 2; tc.cy = tc.by;
    return tc;
  }

  /** Triangle corners in drawing units: a = shield (top), b = weapons (bottom left), c = move (bottom right) */
  triPoint(s, w, m, out) {
    const T = this.cfg.energyTri;
    const x = this.energyX(), y = T.y, z = T.size;
    out.x = s * x + w * (x - z / 2) + m * (x + z / 2);
    out.y = s * (y - z * TRI_APEX) + (w + m) * (y + z * TRI_BASE);
    return out;
  }

  /**
   * Barycentric split of a point in shares of the hit area (nx right, ny down), clamped into the triangle, snapped
   * to the even split nearby -> this.bary (same rules as the console's triangle)
   */
  barycentric(nx, ny) {
    const r = this.triRect;
    // [C38] the hit area is scaled around the left side's anchor: back to the drawing's (unscaled) units ([C46] + the fit)
    const f = this.fit[0], ax0 = this.sideX(-1), ay0 = this.cfg.scale.anchorY, sc = f.sc ?? this.sc;
    const px = ax0 + ((r.x + nx * r.w) / this.k - ax0 - f.dx) / sc, py = ay0 + ((r.y + ny * r.h) / this.k - ay0 - f.dy) / sc;
    const tc = this.triCorners();
    const ax = tc.ax, ay = tc.ay, bx = tc.bx, by = tc.by, cx = tc.cx, cy = tc.cy;
    const det = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
    let s = ((by - cy) * (px - cx) + (cx - bx) * (py - cy)) / det;
    let w = ((cy - ay) * (px - cx) + (ax - cx) * (py - cy)) / det;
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
   * @param {{ twist: number, torsoYaw: number, energy: object }} aim  (Hud's aim: predicted twist, view yaw, split target)
   * @param {Array} markers  ArenaView.markers (lock box position)
   * @param {number} now     ms (performance.now): the repaint rate limit
   */
  update(aim, markers, now) {
    const sim = this.sim, p = sim.player, hud = this.hud, g = this.cfg, v = this.v;
    const P = hud.percent;
    const steps = g.steps;
    if (this.avoidIn > 0 && --this.avoidIn === 0) this.remeasureAvoid();   // [C37] a few updates after a reset only
    let d = this.dirty;
    const heat = litOf(p.heat / sim.world.heat.max, g.heat.segs);
    if (heat !== v.heat || p.overheated !== v.hot) { v.heat = heat; v.hot = p.overheated; d = true; }
    if (p.def !== this.shieldDef) { this.shieldDef = p.def; this.shieldTop = shieldTopOf(this.reactorTop, p); }   // [C83]
    const sh = litOf(shieldReadout(p, this.shieldOut).value / this.shieldTop, g.shieldSegs ?? g.heat.segs);   // [C37] Venus: three shield arcs
    if (sh !== v.sh) { v.sh = sh; d = true; }
    if (this.extraDirty(p)) d = true;
    const target = aim.energy;
    if (target) {
      const q = P / hud.triangleStep;
      const en = p.energy;
      const kx = Math.round(target.shield * q), ky = Math.round(target.weapons * q);
      const dx = Math.round(en.shield * q), dy = Math.round(en.weapons * q);
      const ps = Math.round(en.shield * P), pw = Math.round(en.weapons * P), pm = Math.round(en.move * P);
      if (kx !== v.kx || ky !== v.ky || dx !== v.dx || dy !== v.dy || ps !== v.ps || pw !== v.pw || pm !== v.pm) {
        v.kx = kx; v.ky = ky; v.dx = dx; v.dy = dy; v.ps = ps; v.pw = pw; v.pm = pm;
        d = true;
      }
    }
    // tape: compass heading (clockwise = -yaw) in steps of a tick, legs marker in steps of the half tape
    const yaw = Math.round((-aim.torsoYaw / TAU) * g.degPerTurn * steps / g.tape.tickDeg);
    const legs = Math.round((aim.twist / p.def.twistMax) * steps);
    if (yaw !== v.yaw || legs !== v.legs) { v.yaw = yaw; v.legs = legs; d = true; }
    for (let i = 0; i < p.def.parts.length; i++) {
      const share = p.partHp[i] / p.def.parts[i].hp;
      const st = p.armsBreak === true && isArmBroken(p, i) ? PART_STATE_BROKEN   // [C60]
        : share <= 0 ? 3 : share < hud.partCriticalBelow ? 2 : share < hud.partDamagedBelow ? 1 : 0;
      if (st !== this.partState[i]) { this.partState[i] = st; d = true; }
    }
    for (let i = 0; i < p.arms.length; i++) {
      const st = this.armSignature(p.arms[i], p.overheated, steps);
      if (st !== this.armState[i]) { this.armState[i] = st; d = true; }
    }
    const sig = this.radarSignature(aim.torsoYaw);
    if (sig !== v.radar) { v.radar = sig; d = true; }
    this.updateLock(p, markers);

    this.dirty = d;
    if (!d || now - this.lastDraw < this.redrawMs) return;
    this.lastDraw = now;
    this.dirty = false;
    this.draw(aim);
  }

  /** [C37] More quantised values of a subclass changed (Venus: speed); the base has none */
  extraDirty() { return false; }

  /** Arm readout signature: state (0 ready, 1 reloading, 2 overheated, 3 lost), ammo, readiness in `steps` */
  armSignature(arm, overheated, steps) {
    if (!arm.alive) return 3;
    const w = arm.weapon;
    let state = 0, fill = 1;
    if (arm.reloadTimer > 0) { state = 1; fill = 1 - arm.reloadTimer / w.reloadTime; }
    else if (overheated) { state = 2; fill = 0; }
    else if (w.fireInterval > 0) fill = 1 - Math.max(0, arm.cooldown) / w.fireInterval;
    const ammo = w.magazine > 0 ? arm.ammo + 1 : 0;
    return state + 4 * (Math.round(fill * steps) + (steps + 1) * ammo);
  }

  /** Integer signature of the sonar (quantised to 1 drawing unit) */
  radarSignature(torsoYaw) {
    const sim = this.sim, p = sim.player;
    const S = this.cfg.sonar;
    const scale = S.r / this.hud.radarRangeM;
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
      sig = (sig + ((Math.round((dx * cos - dz * sin) * scale) * SIG_X) ^ (Math.round((-dx * sin - dz * cos) * scale) * SIG_Y)) + pr.team) % SIG_MOD;
    }
    const mons = sim.monsters;
    if (mons) {
      for (let i = 0; i < mons.list.length; i++) {
        const o = mons.list[i];
        if (!o.alive) continue;
        const dx = o.x - p.x, dz = o.z - p.z;
        const rx = Math.round((dx * cos - dz * sin) * scale), fy = Math.round((-dx * sin - dz * cos) * scale);
        sig = (sig + ((rx * SIG_X) ^ (fy * SIG_Y) ^ ((i + 1) * SIG_F)) + (o.id + MONSTER_LOCK === locked ? SIG_F : 0)) % SIG_MOD;
      }
      // Defense: the building and the open portals move with the own mech too
      const c = sim.core;
      if (c) {
        const dx = c.x - p.x, dz = c.z - p.z;
        const rx = Math.round((dx * cos - dz * sin) * scale), fy = Math.round((-dx * sin - dz * cos) * scale);
        sig = (sig + ((rx * SIG_X) ^ (fy * SIG_Y)) + (c.alive ? 1 : 2)) % SIG_MOD;
      }
      const portals = sim.world.defense?.portals;
      if (portals) sig = (sig + (openPortalMask(sim, portals.length) + 1) * SIG_F) % SIG_MOD;
    }
    return this.vehicleSignature(sig, cos, sin, scale, locked);
  }

  /** [C95] Campaign vehicles mixed into a radar signature (positions quantised by `scale`, side, lock) */
  vehicleSignature(sig, cos, sin, scale, locked) {
    const sim = this.sim, p = sim.player;
    const veh = sim.vehicles;
    if (!veh) return sig;
    for (let i = 0; i < veh.list.length; i++) {
      const o = veh.list[i];
      if (!o.alive || o.offstage) continue;
      const dx = o.x - p.x, dz = o.z - p.z;
      const rx = Math.round((dx * cos - dz * sin) * scale), fy = Math.round((-dx * sin - dz * cos) * scale);
      sig = (sig + ((rx * SIG_X) ^ (fy * SIG_Y) ^ ((i + 1) * SIG_F)) + (VEHICLE_LOCK + i === locked ? SIG_F : 0) + o.team) % SIG_MOD;
    }
    return sig;
  }

  /**
   * [C95] Campaign vehicles as the profile's contacts (this.contact: circle / square / diamond), VEHICLE_HUD.radarSize x
   * the mech dot; hostile = enemy colour, own side = friend colour, [C97] neutral side = CONTACT_HUD.neutral; [C97] an
   * aircraft = a triangle (airContact, every profile); the locked one ringed
   */
  drawVehicleContacts(x, y, r, cos, sin, scale, dr, friend, enemy, locked) {
    const sim = this.sim, p = sim.player;
    const veh = sim.vehicles;
    if (!veh) return;
    const size = dr * VEHICLE_HUD.radarSize;
    const air = dr * CONTACT_HUD.airSize;
    for (let i = 0; i < veh.list.length; i++) {
      const o = veh.list[i];
      if (!o.alive || o.offstage) continue;
      const color = o.neutral ? CONTACT_HUD.neutral : o.team !== p.team ? enemy : friend;
      if (o.air) this.airContact(x, y, r, o.x - p.x, o.z - p.z, cos, sin, scale, air, color, VEHICLE_LOCK + i === locked);
      else this.contact(x, y, r, o.x - p.x, o.z - p.z, cos, sin, scale, size, color, VEHICLE_LOCK + i === locked);
    }
  }

  /** [C97] Mech contact colour: own side = friend, neutral side (sides.js) = CONTACT_HUD.neutral, else enemy */
  mechColor(o, friend, enemy) {
    return o.neutral === true ? CONTACT_HUD.neutral : o.team === this.sim.player.team ? friend : enemy;
  }

  /** [C97] An aircraft contact: a triangle pointing up (half height `size`), a larger outline triangle when locked */
  airContact(x, y, r, dx, dz, cos, sin, scale, size, color, ring) {
    const ctx = this.ctx;
    this.sonarPoint(dx, dz, cos, sin, scale, r);
    const px = x + this.sx, py = y - this.sy;
    this.trianglePath(px, py, size);
    ctx.fillStyle = color;
    ctx.fill();
    if (ring) {
      this.trianglePath(px, py, size * 2);
      this.stroke(this.cfg.red ?? this.cfg.target, this.cfg.line);
    }
  }

  /** [C97] Path of an upward triangle centred at (px, py), half height s */
  trianglePath(px, py, s) {
    const ctx = this.ctx;
    ctx.beginPath();
    ctx.moveTo(px, py - s);
    ctx.lineTo(px - s * 0.85, py + s * 0.6);
    ctx.lineTo(px + s * 0.85, py + s * 0.6);
    ctx.closePath();
  }

  /** Lock box over the locked mech / monster / [C95] vehicle marker (every frame, a transform only when it moved by a pixel) */
  updateLock(p, markers) {
    const v = this.v;
    let on = false, x = 0, y = 0;
    if (markers && p.lockState !== LOCK.NONE && p.lockTarget >= 0) {
      const vi = isVehicleRef(p.lockTarget) ? p.lockTarget - VEHICLE_LOCK : -1;
      const i = p.lockTarget >= MONSTER_LOCK ? this.sim.mechs.length : p.lockTarget;
      const mk = vi >= 0 ? markers.vehicles?.[vi] : markers[i];
      if (mk && mk.on) { on = true; x = Math.round(mk.x); y = Math.round(mk.y); }
    }
    const st = on ? p.lockState : -1;
    if (on !== v.lockOn || st !== v.lock) {
      v.lockOn = on; v.lock = st;
      this.lockBox.style.display = on ? 'block' : 'none';
      this.lockBox.style.opacity = st === LOCK.LOCKED ? '1' : String(this.cfg.opacity * this.cfg.lock.armingAlpha);
    }
    if (on && (x !== v.lx || y !== v.ly)) {
      v.lx = x; v.ly = y;
      this.lockBox.style.transform = `translate(${x - this.lockOffX}px, ${y - this.lockOffY}px)`;
    }
  }

  // ------------------------------------------------------------------------------------------------ drawing

  /** Stroke the current path twice: dark rim, then the colour */
  stroke(color, width) {
    const ctx = this.ctx, g = this.cfg;
    ctx.lineWidth = width + 2 * g.rim;
    ctx.strokeStyle = g.rimColor;
    ctx.stroke();
    ctx.lineWidth = width;
    ctx.strokeStyle = color;
    ctx.stroke();
  }

  /** Filled rect with a dark rim */
  box(x, y, w, h, color) {
    const ctx = this.ctx, g = this.cfg;
    ctx.fillStyle = g.rimColor;
    ctx.fillRect(x - g.rim / 2, y - g.rim / 2, w + g.rim, h + g.rim);
    ctx.fillStyle = color;
    ctx.fillRect(x, y, w, h);
  }

  /** [C37] Canvas font of `size` drawing units (cached per size: a string only on the first use of a size) */
  fontOf(size) {
    return this.fonts[size] ??= this.cfg.font.replace('{px}', String(size));
  }

  /** Text with a dark rim; size in drawing units */
  label(text, x, y, size, color, align = 'center', maxW = undefined) {
    const ctx = this.ctx, g = this.cfg;
    ctx.font = this.fontOf(size * this.tcomp);   // [C38] text never below HUD_SCALE.minTextScale
    ctx.textAlign = align;
    ctx.lineWidth = g.rim;
    ctx.strokeStyle = g.rimColor;
    ctx.strokeText(text, x, y, maxW);
    ctx.fillStyle = color;
    ctx.fillText(text, x, y, maxW);
  }

  /** [C70] Widest an arm readout label may be (units, the box hudFit.glassArmBox reserves): the text is squeezed to it */
  armMaxW() {
    return 2 * glassArmLabelHalf(this.cfg, this.armChars, this.tcomp);
  }

  draw(aim) {
    const ctx = this.ctx, g = this.cfg, v = this.v, W = this.W;
    const sim = this.sim, p = sim.player;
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

    // heading tape + legs marker
    const T = g.tape;
    const ty = T.y + this.tapeDy, my = T.markerY + this.tapeDy;   // [C32 QA] below the Defense panel when it is shown
    this.group(cx, ty);   // [C38] the top line stays (under the Defense panel), the tape grows down and sideways
    ctx.beginPath();
    ctx.moveTo(cx - T.halfC, ty); ctx.lineTo(cx + T.halfC, ty);
    const gap = (2 * T.halfC) / (T.ticks - 1);
    const shift = ((v.yaw % g.steps) + g.steps) % g.steps / g.steps;   // share of a tick the heading moved on
    const base = Math.floor(v.yaw / g.steps);
    for (let i = -1; i < T.ticks; i++) {
      const x = cx - T.halfC + (i + 1 - shift) * gap;
      if (x < cx - T.halfC || x > cx + T.halfC) continue;
      const major = ((base + i + 1) % T.major + T.major) % T.major === 0;
      ctx.moveTo(x, ty); ctx.lineTo(x, ty + (major ? T.tickLong : T.tickShort));
    }
    this.stroke(glow, g.line);
    const lx = cx + (v.legs / g.steps) * T.halfC;
    ctx.beginPath();
    ctx.moveTo(lx - T.markerW, my); ctx.lineTo(lx, my - T.markerH); ctx.lineTo(lx + T.markerW, my);
    ctx.closePath();
    ctx.fillStyle = glow;
    ctx.fill();

    // [C38] left side (heat rail + energy triangle) and right side (shield rail + sonar + schematic), each scaled
    // around its rail at scale.anchorY ([C46] moved / scaled by the fit: sideGroup)
    this.sideGroup(-1);
    // heat (left) and shield (right) rails
    this.rail(W * g.heat.xW, -1, v.heat, v.hot ? g.red : g.hot, v.hot ? this.text.overheat : this.text.heat, v.hot ? g.red : glow);
    // energy triangle: outline, actual split (dot), target (hollow knob), percentages
    if (aim.energy) this.drawTriangle(aim.energy, glow);

    this.sideGroup(1);
    this.rail(W * (1 - g.heat.xW), 1, v.sh, glow, this.text.shield, glow);
    // sonar + schematic
    this.drawSonar(aim.torsoYaw, glow);
    this.drawSchematic(glow);

    // arm readouts under the crosshair (left mount left)
    const Wp = g.weapons;
    for (let i = 0; i < p.arms.length; i++) {
      const arm = p.arms[i];
      const sig = this.armState[i];
      const state = sig % 4;
      const x = cx + (arm.mount.index === 0 ? -1 : 1) * W * Wp.dxW;
      this.group(x, Wp.y, this.sc, x, Wp.y + this.armDy);   // [C38] around its own centre ([C46 QA] raised over the targets)
      const text = state === 3 ? this.text.lost : state === 1 ? this.text.reloading : state === 2 ? this.text.overheat
        : arm.weapon.magazine > 0 ? `${this.armLabels[i]} ${arm.ammo}` : this.armLabels[i];
      this.label(text, x, Wp.y, g.fontSize, state === 0 ? glow : state === 1 ? g.hot : g.red, 'center', this.armMaxW());
      if (state < 2) {
        const fill = (Math.floor(sig / 4) % (g.steps + 1)) / g.steps;
        this.box(x - Wp.barW / 2, Wp.y + Wp.barGap, Wp.barW, Wp.barH, g.off);
        ctx.fillStyle = state === 1 ? g.hot : glow;
        ctx.fillRect(x - Wp.barW / 2, Wp.y + Wp.barGap, Wp.barW * fill, Wp.barH);
      }
    }
    ctx.globalAlpha = 1;
  }

  /** Segment rail at x (side -1 = left, bulging out to the left; 1 = right): `lit` segments from the bottom */
  rail(x, side, lit, color, text, textColor) {
    const ctx = this.ctx, g = this.cfg, R = g.heat, W = this.W;
    ctx.beginPath();
    ctx.moveTo(x, R.top);
    ctx.quadraticCurveTo(x + side * W * R.bulgeW, (R.top + R.bottom) / 2, x, R.bottom);
    this.stroke(this.glow, g.line);
    const sx = side < 0 ? x - W * R.segOffW + R.segX : x + W * R.segOffW - R.segX - R.segW;
    for (let i = 0; i < R.segs; i++) this.box(sx, R.segBottom - i * R.segStep, R.segW, R.segH, i < lit ? color : g.off);
    this.label(text, x, R.labelY, g.fontSize, textColor);
  }

  drawTriangle(target, glow) {
    const ctx = this.ctx, g = this.cfg, T = g.energyTri, v = this.v;
    const x = this.energyX(), y = T.y, z = T.size;
    ctx.beginPath();
    ctx.moveTo(x, y - z * TRI_APEX); ctx.lineTo(x + z / 2, y + z * TRI_BASE); ctx.lineTo(x - z / 2, y + z * TRI_BASE);
    ctx.closePath();
    this.stroke(glow, g.line);
    this.triCorners();
    this.drawEnergyIcons(T.icon, glow);   // [C81] under the dot / knob
    const en = this.sim.player.energy;
    const pt = this.pt ??= { x: 0, y: 0 };
    this.triPoint(en.shield, en.weapons, en.move, pt);
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, z * T.dot, 0, TAU);
    ctx.fillStyle = glow;
    ctx.fill();
    this.triPoint(target.shield, target.weapons, target.move, pt);
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, z * T.knob, 0, TAU);
    this.stroke(COCKPIT_SCREENS.triKnob, g.line);
    this.label(`${v.ps} · ${v.pw} · ${v.pm}`, x, T.labelY, g.smallFont, glow);
  }

  /**
   * [C81] Icons of the energy split (shield / arm / leg, energyIcons.js) by the corners of this.tc (call triCorners()
   * first): each `I.gap` + half its size from its corner in the direction I.deg[i]; with reach > 0 (Venus core) from
   * (ox, oy) by reach + gap + half the size instead. The size follows the text factor (tcomp) like the labels.
   */
  drawEnergyIcons(I, glow, reach = 0, ox = 0, oy = 0) {
    const g = this.cfg, E = g.energyIcon, tc = this.tc;
    const p = this.iconPt ??= { x: 0, y: 0 };
    const size = I.size * this.tcomp, dist = reach + I.gap + size / 2;
    for (let i = 0; i < ENERGY_ICON_COUNT; i++) {
      const ax = reach > 0 ? ox : i === 0 ? tc.ax : i === 1 ? tc.bx : tc.cx;
      const ay = reach > 0 ? oy : i === 0 ? tc.ay : i === 1 ? tc.by : tc.cy;
      energyIconPos(ax, ay, I.deg[i], dist, p);
      drawEnergyIcon(this.ctx, i, p.x, p.y, size, glow, E.line, g.rimColor, E.rim);
    }
  }

  drawSonar(torsoYaw, glow) {
    const ctx = this.ctx, g = this.cfg, S = g.sonar;
    const sim = this.sim, p = sim.player;
    const x = this.W * S.xW - this.shieldShift(), y = S.y, r = S.r;   // [C46 QA] off the shield label
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    this.stroke(glow, g.line);
    ctx.globalAlpha = g.opacity * S.dimAlpha;
    ctx.beginPath();
    ctx.arc(x, y, r * S.inner, 0, TAU);
    ctx.moveTo(x - r, y); ctx.lineTo(x + r, y);
    ctx.moveTo(x, y - r); ctx.lineTo(x, y + r);
    ctx.lineWidth = g.line;
    ctx.strokeStyle = glow;
    ctx.stroke();
    ctx.setLineDash(S.dash);
    ctx.beginPath();
    ctx.arc(x, y, r * S.ring1, 0, TAU);
    ctx.moveTo(x + r * S.ring2, y);
    ctx.arc(x, y, r * S.ring2, 0, TAU);
    ctx.stroke();
    ctx.setLineDash(EMPTY_DASH);
    ctx.globalAlpha = g.opacity;
    // contacts (heading up)
    const scale = r / this.hud.radarRangeM;
    const cos = Math.cos(torsoYaw), sin = Math.sin(torsoYaw);
    const locked = p.lockState !== LOCK.NONE ? p.lockTarget : -1;
    const dr = r * S.dot;
    const mons = sim.monsters;
    if (mons) this.drawSonarDefense(x, y, r, cos, sin, scale, dr, glow);   // Defense: portals + building under the dots
    if (mons) {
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
    this.drawVehicleContacts(x, y, r, cos, sin, scale, dr, glow, g.red, locked);   // [C95]
    const pool = sim.projectiles;
    for (let i = 0; i < pool.count; i++) {
      const pr = pool.list[i];
      if (pr.kind !== WEAPON_KIND.missile) continue;
      this.contact(x, y, r, pr.x - p.x, pr.z - p.z, cos, sin, scale, r * S.missileDot, pr.team === p.team ? glow : g.hot, false);
    }
  }

  /** Defense on the sonar: open portals (hot rings), the building (glow square, an outline once destroyed) */
  drawSonarDefense(x, y, r, cos, sin, scale, dr, glow) {
    const ctx = this.ctx, g = this.cfg, D = DEFENSE_HUD;
    const sim = this.sim, p = sim.player;
    const portals = sim.world.defense?.portals;
    if (portals) {
      const open = openPortalMask(sim, portals.length);
      for (let i = 0; i < portals.length; i++) {
        if (!portalIsOpen(open, i)) continue;
        this.sonarPoint(portals[i].x - p.x, portals[i].z - p.z, cos, sin, scale, r);
        ctx.beginPath();
        ctx.arc(x + this.sx, y - this.sy, dr * D.radarPortalSize, 0, TAU);
        this.stroke(g.hot, g.line);
      }
    }
    const core = sim.core;
    if (core) {
      this.sonarPoint(core.x - p.x, core.z - p.z, cos, sin, scale, r);
      const s = dr * D.radarCoreSize;
      if (core.alive) this.box(x + this.sx - s, y - this.sy - s, 2 * s, 2 * s, glow);
      else {
        ctx.beginPath();
        ctx.rect(x + this.sx - s, y - this.sy - s, 2 * s, 2 * s);
        this.stroke(g.red, g.line);
      }
    }
  }

  /** Sonar offset of a world offset (dx, dz) -> this.sx (right), this.sy (forward); beyond the range on the rim */
  sonarPoint(dx, dz, cos, sin, scale, r) {
    let rx = (dx * cos - dz * sin) * scale;
    let fy = (-dx * sin - dz * cos) * scale;
    const len = Math.sqrt(rx * rx + fy * fy);
    if (len > r) { rx *= r / len; fy *= r / len; }
    this.sx = rx;
    this.sy = fy;
  }

  /** One sonar contact (world offset dx, dz; beyond the range on the rim) */
  contact(x, y, r, dx, dz, cos, sin, scale, size, color, ring) {
    const ctx = this.ctx;
    this.sonarPoint(dx, dz, cos, sin, scale, r);
    const rx = this.sx, fy = this.sy;
    ctx.beginPath();
    ctx.arc(x + rx, y - fy, size, 0, TAU);
    ctx.fillStyle = color;
    ctx.fill();
    if (ring) {
      ctx.beginPath();
      ctx.arc(x + rx, y - fy, size * 2, 0, TAU);
      this.stroke(this.cfg.red, this.cfg.line);
    }
  }

  /** Own mech front view, parts by state (glow ok, hot damaged, red critical, dark destroyed) */
  drawSchematic(glow) {
    const g = this.cfg, S = g.schematic, sm = this.schem;
    const size = S.size;
    const k = Math.min(size / (sm.maxX - sm.minX), size / sm.maxY);
    const x0 = this.W * S.xW + S.dxC - this.shieldShift() - ((sm.maxX - sm.minX) * k) / 2;   // [C46 QA] with the sonar
    const y0 = S.y - (sm.maxY * k) / 2;
    const parts = this.sim.player.def.parts;
    for (let i = 0; i < parts.length; i++) {
      const b = parts[i].box;
      const st = this.partState[i];
      const color = st === PART_STATE_BROKEN ? DEFENSE_HUD.service.armBrokenColor   // [C60] broken arm: kept on, not working
        : st === 0 ? glow : st === 1 ? g.hot : st === 2 ? g.red : g.off;
      this.box(x0 + (b[0] - sm.minX) * k, y0 + (sm.maxY - b[4]) * k, Math.max(1, (b[3] - b[0]) * k - 1), Math.max(1, (b[4] - b[1]) * k - 1), color);
    }
  }

  dispose() {
    this.ro?.disconnect();
    this.ro = null;
    this.canvas.width = this.canvas.height = 0;   // free the backing store at once (mobile browsers keep it until GC)
    this.canvas.remove();
    this.lockBox.remove();
    this.ctx = null;
  }
}
