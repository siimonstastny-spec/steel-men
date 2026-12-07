// STEEL MEN: Crew - block C10: the cockpit's instrument screens as one shared atlas canvas. Two users meet here without
// knowing each other: the HUD's CockpitInstruments paints the instruments into the atlas (InstrumentPainter), the
// view's CockpitConsole shows the atlas on the centre panel (one CanvasTexture, one draw call). The registry is keyed
// by an owner object both of them have (the simulation), so Arena.js / Hud.js need no new wiring.
//
//   const screens = cockpitScreens(sim);   // created on first use, the same object afterwards
//   screens.atlas.tri  -> { x, y, w, h } canvas px (fixed for the screens' lifetime)
//   screens.rects.tri  -> { x, y, w, h, on } CSS px on the screen (set by layoutScreens on resize; layoutVersion++)
//   screens.version    -> bumped after every repaint (the console then re-uploads the texture)
//
// The atlas resolution follows the graphics effect density tier (COCKPIT_SCREENS.atlasPxPerU), not the screen size,
// so a resize never re-allocates the canvas.
//
// Block C32: two screen profiles share the atlas - 'panel' (the console.glb centre panel: atlas, row 1) and 'mask'
// (the five screens of mask_console.glb: maskAtlas, row 2; COCKPIT_MASK_SCREENS). The console says which one it shows
// (setMode: 'panel' | 'mask' | 'off' = no console, HUD level light / clear); the painter paints only that one (none
// while 'off'). rects (CSS px) are keyed by screen id across both profiles (weapons only exists on the mask).
//
// Block C37: a third profile 'capsule' (the four holo boards of the Venus capsule, COCKPIT_CAPSULE_SCREENS: capsuleAtlas,
// row 3), drawn translucent. `readout` = values of the own mech the painter writes every update in every mode (also
// 'off'): the 3D cockpit lights read them (Venus ear gauges, energy core) without knowing the simulation.

import { COCKPIT_CAPSULE_SCREENS, COCKPIT_MASK_SCREENS, COCKPIT_QUALITY, COCKPIT_SCREENS } from '../../config.js';
import { effectScale } from '../../core/Graphics.js';

/** Effect density multiplier -> 'full' | 'reduced' | 'minimal' (COCKPIT_QUALITY) */
export function qualityTier(scale, q = COCKPIT_QUALITY) {
  return scale >= q.fullFrom ? 'full' : scale >= q.reducedFrom ? 'reduced' : 'minimal';
}

const registry = new WeakMap();

/**
 * The screens of `owner` (usually the ArenaSim); created on first use with the tier of the current graphics settings
 * (or `tier` when given, dev page).
 */
export function cockpitScreens(owner, tier = null) {
  let s = registry.get(owner);
  if (!s) {
    s = new CockpitScreens(COCKPIT_SCREENS, tier ?? qualityTier(effectScale()), COCKPIT_MASK_SCREENS, COCKPIT_CAPSULE_SCREENS);
    registry.set(owner, s);
  }
  return s;
}

/** Forgets the screens of `owner` (the next cockpitScreens call creates new ones; dev page quality switch) */
export function releaseCockpitScreens(owner) {
  registry.delete(owner);
}

export class CockpitScreens {
  /**
   * @param {object} cfg       COCKPIT_SCREENS (panel profile)
   * @param {string} tier      'full' | 'reduced' | 'minimal'
   * @param {object} [maskCfg] COCKPIT_MASK_SCREENS ([C32] mask profile; without it only the panel exists)
   * @param {object} [capsuleCfg] COCKPIT_CAPSULE_SCREENS ([C37] capsule profile; without it no capsule screens)
   */
  constructor(cfg, tier, maskCfg = null, capsuleCfg = null) {
    this.cfg = cfg;
    this.maskCfg = maskCfg;
    this.capsuleCfg = capsuleCfg;
    this.tier = tier;
    const pxPerU = cfg.atlasPxPerU[tier] ?? cfg.atlasPxPerU.full;
    const g = cfg.atlasGutter;
    const h = Math.round(cfg.height * pxPerU);
    this.atlas = {};
    this.rects = {};
    let x = g;
    for (const id of cfg.order) {
      const w = Math.round(cfg.width[id] * pxPerU);
      this.atlas[id] = { x, y: g, w, h };
      this.rects[id] = { x: 0, y: 0, w: 0, h: 0, on: false };
      x += w + g;
    }
    let width = x;
    let height = h + 2 * g;
    // [C32] mask profile: a second row under the panel's
    this.maskAtlas = {};
    if (maskCfg) {
      const mpx = maskCfg.atlasPxPerU[tier] ?? maskCfg.atlasPxPerU.full;
      let mx = g, rowH = 0;
      for (const id of maskCfg.order) {
        const [sw, sh] = maskCfg.size[id];
        const r = { x: mx, y: height, w: Math.round(sw * mpx), h: Math.round(sh * mpx) };
        this.maskAtlas[id] = r;
        this.rects[id] ??= { x: 0, y: 0, w: 0, h: 0, on: false };
        mx += r.w + g;
        rowH = Math.max(rowH, r.h);
      }
      width = Math.max(width, mx);
      height += rowH + g;
    }
    // [C37] capsule profile: a third row
    this.capsuleAtlas = {};
    if (capsuleCfg) {
      const cpx = capsuleCfg.atlasPxPerU[tier] ?? capsuleCfg.atlasPxPerU.full;
      let cx = g, rowH = 0;
      for (const id of capsuleCfg.order) {
        const [sw, sh] = capsuleCfg.size[id];
        const r = { x: cx, y: height, w: Math.round(sw * cpx), h: Math.round(sh * cpx) };
        this.capsuleAtlas[id] = r;
        this.rects[id] ??= { x: 0, y: 0, w: 0, h: 0, on: false };
        cx += r.w + g;
        rowH = Math.max(rowH, r.h);
      }
      this.capsulePxPerU = cpx;
      width = Math.max(width, cx);
      height += rowH + g;
    }
    // [C37] own mech values for the 3D lights (painter writes, cockpit reads): shield share of the shield top, actual
    // energy split
    this.readout = { shield: 0, energyShield: 1 / 3, energyWeapons: 1 / 3, energyMove: 1 / 3 };
    this.canvas = document.createElement('canvas');
    this.canvas.width = width;
    this.canvas.height = height;
    this.ctx = this.canvas.getContext('2d');
    this.redrawMs = cfg.msPerSecond / (cfg.redrawHz[tier] ?? cfg.redrawHz.full);
    // bezel panels behind the screens: one in centre mode, two in split mode (CSS px rects)
    this.groups = cfg.splitGroups.map(() => ({ x: 0, y: 0, w: 0, h: 0, on: false, scale: 1 }));
    this.split = false;
    this.mode = 'panel';         // [C32] 'panel' | 'mask' | 'off' (set by the console)
    this.modeVersion = 0;
    this.version = 0;
    this.layoutVersion = 0;
  }

  /** [C32] Atlas rects of the shown profile (the mask's while 'mask', [C37] the capsule's while 'capsule', else the panel's) */
  get activeAtlas() { return this.mode === 'mask' ? this.maskAtlas : this.mode === 'capsule' ? this.capsuleAtlas : this.atlas; }

  /**
   * [C32] Which profile the console shows ('panel' | 'mask' | [C37] 'capsule' | 'off'); the painter repaints everything
   * on a change
   */
  setMode(mode) {
    const m = (mode === 'mask' && !this.maskCfg) || (mode === 'capsule' && !this.capsuleCfg) ? 'panel' : mode;
    if (m === this.mode) return;
    this.mode = m;
    this.modeVersion++;
    if (m === 'off') {
      for (const id in this.rects) this.rects[id].on = false;
      this.layoutVersion++;
    }
  }

  /** The painter finished a repaint */
  markDrawn() { this.version++; }
}

/** Width of a row of screens `ids` incl. gaps and bezel at scale 1 (u) */
function rowWidth(cfg, ids) {
  let w = 2 * cfg.bezel + (ids.length - 1) * cfg.gap;
  for (const id of ids) w += cfg.width[id];
  return w;
}

/** Places a row of screens `ids` with its bezel group g: left edge x, bottom edge `bottom` (CSS px), scale k x u */
function placeRow(s, ids, g, x, bottom, k) {
  const cfg = s.cfg;
  const bz = cfg.bezel * k, gap = cfg.gap * k, h = cfg.height * k;
  g.on = true;
  g.scale = k;
  g.x = x;
  g.w = rowWidth(cfg, ids) * k;
  g.h = h + 2 * bz;
  g.y = bottom - g.h;
  let sx = x + bz;
  for (const id of ids) {
    const r = s.rects[id];
    r.on = true;
    r.x = sx; r.y = g.y + bz; r.w = cfg.width[id] * k; r.h = h;
    sx += r.w + gap;
  }
}

/**
 * Lays the screens out for a w x h screen (CSS px) and control layout L: centred between the side consoles
 * (consoleCfg.sideWidth), scaled to fit; when that scale drops below minCenterScale they split into the two
 * splitGroups above the side consoles (above the thumb zones, away from the crosshair).
 */
export function layoutScreens(s, w, h, L, consoleCfg) {
  const cfg = s.cfg;
  const u = L.u;
  const sideW = consoleCfg.sideWidth * u;
  const avail = w - 2 * sideW - 2 * cfg.sideMargin * u;
  const k = Math.min(cfg.maxScale, avail / (rowWidth(cfg, cfg.order) * u));
  for (const g of s.groups) g.on = false;
  for (const id in s.rects) s.rects[id].on = false;   // [C32] the mask-only screens too
  s.split = !(k >= cfg.minCenterScale);
  if (!s.split) {
    const rowW = rowWidth(cfg, cfg.order) * k * u;
    placeRow(s, cfg.order, s.groups[0], (w - rowW) / 2, h - cfg.bottomMargin * u, k * u);
  } else {
    const bottom = h - cfg.splitAbove * u;
    const room = sideW - cfg.sideMargin * u;
    cfg.splitGroups.forEach((ids, gi) => {
      const kg = Math.min(cfg.splitMaxScale, room / (rowWidth(cfg, ids) * u));
      const rowW = rowWidth(cfg, ids) * kg * u;
      const x = gi === 0 ? cfg.sideMargin * u : w - cfg.sideMargin * u - rowW;
      placeRow(s, ids, s.groups[gi], x, bottom, kg * u);
    });
  }
  s.layoutVersion++;
}
