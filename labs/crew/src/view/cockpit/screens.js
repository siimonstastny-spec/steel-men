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

import { COCKPIT_QUALITY, COCKPIT_SCREENS } from '../../config/cockpit.js';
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
    s = new CockpitScreens(COCKPIT_SCREENS, tier ?? qualityTier(effectScale()));
    registry.set(owner, s);
  }
  return s;
}

/** Forgets the screens of `owner` (the next cockpitScreens call creates new ones; dev page quality switch) */
export function releaseCockpitScreens(owner) {
  registry.delete(owner);
}

export class CockpitScreens {
  constructor(cfg, tier) {
    this.cfg = cfg;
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
    this.canvas = document.createElement('canvas');
    this.canvas.width = x;
    this.canvas.height = h + 2 * g;
    this.ctx = this.canvas.getContext('2d');
    this.redrawMs = cfg.msPerSecond / (cfg.redrawHz[tier] ?? cfg.redrawHz.full);
    // bezel panels behind the screens: one in centre mode, two in split mode (CSS px rects)
    this.groups = cfg.splitGroups.map(() => ({ x: 0, y: 0, w: 0, h: 0, on: false, scale: 1 }));
    this.split = false;
    this.version = 0;
    this.layoutVersion = 0;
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
  for (const id of cfg.order) s.rects[id].on = false;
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
