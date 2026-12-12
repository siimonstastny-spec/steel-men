// STEEL MEN: Crew - [C46] HUD size by the view and the fit of the HUD parts against each other (user 2026-12-08: "HUD on
// small displays should stretch with the display"). Pure arithmetic: no DOM, no three.js. Hud.js lays the HUD out with
// it on every resize / HUD level / settings change, dev/hud-levels.js checks the very same result (no own copy of the
// layout, the C41 lesson).
//
// 1. Size: view = min(h / refHeightPx, w / refWidthPx) clamped (ARENA_HUD.view) - the glass HUD is proportional to the
//    view height already, the DOM HUD follows it now. DOM shapes s = view x hudScale (>= HUD_SCALE.minShapeScale), DOM
//    text t = view x hudScale (>= HUD_SCALE.minTextScale), both in real CSS px. The glass keeps hudScale (its own units).
// 2. Boxes (CSS px) of what must not overlap: the stats panel (tl), the centre panel (torso / legs at level full), the
//    Defense panel (def: under the centre panel or beside it, see placeDef), the crosshair group, the glass tape, arm readouts and side clusters (levels light / clear), the touch
//    pause / centre buttons and control targets (touch shown; targets at light / clear), the mask console's ears (full).
// 3. Stats panel: at its edge, or past an obstacle in its height band (the left ear), normal or compact (two columns),
//    shrinking in steps down to the text floor when nothing else fits.
// 4. Glass side clusters (light / clear): each side first moves inwards / up / down (smallest move), then gets smaller,
//    never below COCKPIT_GLASS.fit.minScale; GlassHud.setFit draws them there. At light / clear the stats panel takes
//    the form (normal / compact / compact at the floor) that leaves the glass the most sides fitting, then the largest.
// 5. [C46 QA] Glass text floors: HUD_SCALE.minTextScale and fit.minTextPx real px (glassTextScale); the side boxes grow
//    their labels by that (text factor f), the left energy element moves off the heat label (energyShift). The glass
//    arm readouts move up over the touch control targets (armDy). Panels keep the safe-area insets (input.inset*).
// Resize-time only; the work arrays are module constants (no allocation besides the out object made once).

import {
  ARENA_HUD, HUD_SCALE, COCKPIT_GLASS, COCKPIT_GLASS_VENUS, COCKPIT_GLASS_MERCURY, COCKPIT_GLASS_MARS, COCKPIT_LAYOUTS,
  COCKPIT_DATA, COCKPIT_MASK, COCKPIT_RINGS, AUX_HUD,
} from '../../config.js';
import { energyIconPos, ENERGY_ICON_COUNT } from './energyIcons.js';   // [C81] corner icons in the left side box

const GLASS_CFG = { earth: COCKPIT_GLASS, venus: COCKPIT_GLASS_VENUS, mercury: COCKPIT_GLASS_MERCURY, mars: COCKPIT_GLASS_MARS };
const DEG = Math.PI / 180;
const EPS = 1e-6;
const NONE = 1e9;

/** Box names (CSS px) the fit fills; `on` = present in this layout */
export const HUD_BOXES = ['tl', 'centre', 'def', 'cross', 'tape', 'armL', 'armR', 'glassL', 'glassR', 'pause', 'centerBtn',
  'ringL', 'ringR', 'earL', 'earR', 'aux'];   // [C85 QA fix] aux = torso / legs slot rows (fitAuxBox)
// the Defense panel keeps clear of these (placed before the stats panel, which then avoids it)
const DEF_OBSTACLES = ['centre', 'cross', 'aux', 'earL', 'earR', 'pause', 'centerBtn'];
// the stats panel keeps clear of these (the glass sides move around it instead)
const TL_OBSTACLES = ['centre', 'def', 'earL', 'earR', 'pause', 'centerBtn', 'tape'];
// the glass sides keep clear of these
const SIDE_OBSTACLES = ['tl', 'centre', 'def', 'cross', 'aux', 'tape', 'armL', 'armR', 'pause', 'centerBtn', 'ringL', 'ringR'];

// work arrays (drawing units) of the side fit
const OB = { n: 0, x0: new Float64Array(16), y0: new Float64Array(16), x1: new Float64Array(16), y1: new Float64Array(16) };
const SB = { x0: 0, y0: 0, x1: 0, y1: 0 };
const TB = { half: 0, y0: 0, y1: 0 };
const SIZE = { w: 0, h: 0 };
const EDGE = { t: 0, r: 0, b: 0, l: 0 };   // [C46 QA] panel edges of the current fit (CSS px, incl. safe-area insets)

/** View factor of the DOM HUD for a w x h view (CSS px) */
export function hudViewScale(w, h) {
  const V = ARENA_HUD.view;
  return Math.min(V.max, Math.max(V.min, Math.min(h / V.refHeightPx, w / V.refWidthPx)));
}

/** Fit input (Hud keeps one and fills it) */
export function createHudFitInput() {
  return {
    w: 1, h: 1,
    hudScale: 1,
    level: 'full',                       // 'full' | 'light' | 'clear'
    cockpit: COCKPIT_DATA.layout,        // COCKPIT_LAYOUTS key (glass variant, console kind)
    ring: COCKPIT_DATA.glass.ring,       // control target shape
    controls: null,                      // control layout (computeControlLayout) - always (the console's unit u)
    touchOn: false,                      // touch controls shown
    mirror: false,                       // left-handed: stats panel top right
    statRows: 4,                         // stats panel rows besides the armour row
    defense: false,                      // Defense panel shown
    armChars: 0,                         // [C70] glyphs of the longest arm label on the glass (Hud sets it; 0 = labelHalf only)
    auxRows: 0,                          // [C85 QA fix] torso / legs slot rows under the crosshair (Hud sets it; 0 = none)
    insetT: 0, insetR: 0, insetB: 0, insetL: 0,   // [C46 QA] safe-area insets (CSS px; Hud measures them on resize)
  };
}

/** Fit result (Hud keeps one) */
export function createHudFit() {
  const boxes = {};
  for (const n of HUD_BOXES) boxes[n] = { on: false, x0: 0, y0: 0, x1: 0, y1: 0 };
  return {
    view: 1, s: 1, t: 1,                 // DOM view factor, shapes, text
    tl: { compact: false, scale: 1, dx: 0, ok: true },   // stats panel: form, scale, shift from its edge (px)
    def: { scale: 1, dx: 0, top: 0, ok: true },          // Defense panel: scale, centre offset from the view centre, top below the edge (px)
    glass: [{ sc: 1, dx: 0, dy: 0, ok: true }, { sc: 1, dx: 0, dy: 0, ok: true }],   // left / right side (units)
    tapeDy: 0,                           // the model's tape shift under the Defense panel (units)
    armDy: 0,                            // [C46 QA] glass arm readouts raised over the control targets (units, <= 0)
    auxTop: 0,                           // [C85 QA fix] top of the slot rows below the crosshair point (CSS px, < 0 = above)
    k: 1,                               // CSS px per drawing unit
    boxes,
  };
}

/** Stats panel design size (CSS px at scale 1, ARENA_HUD.fit.tl) */
export function tlSize(compact, statRows, out = SIZE) {
  const T = ARENA_HUD.fit.tl;
  if (compact) {
    out.w = T.compactWidthPx;
    out.h = 2 * (T.compactPadY + T.border) + T.compactBarPx + T.rowPx * Math.ceil((statRows + 1) / 2);
  } else {
    out.w = T.widthPx;
    out.h = 2 * (T.padY + T.border) + T.barPx + T.rowPx * (statRows + 1);
  }
  return out;
}

/**
 * Control target extent around its centre (CSS px) for a zone radius r: half width, reach above, reach below (incl.
 * the label under it) - the ring drawings of ControlRings (COCKPIT_RINGS)
 */
export function ringReach(shape, r, out) {
  const C = COCKPIT_RINGS, D = C.diamond, Q = C.square;
  if (shape === 'square') {
    out.half = r * (Q.halfShare + Q.dotHalf);
    out.up = r * (Q.halfShare + Q.dotLift + Q.dotHalf);
  } else if (shape === 'diamond') {
    out.half = r * (D.radiusShare * D.halfWidth + D.dotLift + D.dotHalf * Math.SQRT2);
    out.up = r * (D.radiusShare + D.dotLift + D.dotHalf * Math.SQRT2);
  } else {
    const body = shape === 'hexagon' ? r * C.hexRadiusShare : r;
    const dots = r * ((C.dotRadiusShare[shape] ?? C.dotRadiusShare.circle) + C.dotSizeShare);
    out.half = out.up = Math.max(body, dots);
  }
  const label = Math.max(C.labelMinPx, r * C.labelShare);
  out.down = Math.max(out.up, r * C.labelBelowShare + label / 2);
  return out;
}
const RR = { half: 0, up: 0, down: 0 };

/**
 * [C46 QA] Text scale of a glass group drawn at scale `sc` (k = CSS px per unit): never below HUD_SCALE.minTextScale,
 * and the main font (fontSize) never below fit.minTextPx real px. GlassHud.group: tcomp = this / sc.
 */
export function glassTextScale(G, sc, k) {
  return Math.max(sc, HUD_SCALE.minTextScale, G.fit.minTextPx / (G.fontSize * k));
}

/** Energy element of the left side: Earth triangle, Venus core, Mercury prism, Mars triangle */
function energyCfg(G) {
  return G === COCKPIT_GLASS_VENUS ? G.core : G === COCKPIT_GLASS_MERCURY ? G.prism : G === COCKPIT_GLASS_MARS ? G.tri
    : G.energyTri;
}
/** Half width of the energy element itself (units) */
function energyHalf(G, E) {
  return G === COCKPIT_GLASS_VENUS ? E.r : G === COCKPIT_GLASS_MERCURY || G === COCKPIT_GLASS_MARS ? E.s : E.size / 2;
}
/** Half width of the energy label ("ENERGIE"; Earth "33 · 33 · 33") at text factor 1 (units) */
function energyLabelHalf(G, E) { return (G.fit.labelHalf * (E.labelSize ?? G.smallFont)) / G.fontSize; }

/**
 * [C46 QA] Shift right (units) of the left side's energy element (and the speedometer, which moves with it) so that
 * element and its label stay fit.gap right of the heat label (label at the rail + heat.labelDx, half labelHalf), with
 * the side's text factor f (text / shape scale): on narrow views (4:3) the element sits close to the rail
 * ("TEPLOTAENERGIE" in verify-c45-c48). GlassHud.energyShift and the side boxes use this.
 */
export function energyShift(G, W, f = 1) {
  const E = energyCfg(G);
  const labelRight = W * G.heat.xW + (G.heat.labelDx ?? 0) + G.fit.labelHalf * f;
  const ex = W * E.xW + (E.dxC ?? 0);
  return Math.max(0, labelRight + G.fit.gap + Math.max(energyHalf(G, E), energyLabelHalf(G, E) * f) - ex);
}

/**
 * [C46 QA] Heat label and energy element (with its label) of the left side in group units (before the side's scale /
 * shift), text factor f: for dev/hud-levels (they must not overlap)
 */
export function glassEnergyBoxes(G, W, f, heat, energy) {
  const E = energyCfg(G), L = G.fit.labelHalf * f, Hh = G.heat;
  const lx = W * Hh.xW + (Hh.labelDx ?? 0);
  heat.x0 = lx - L; heat.x1 = lx + L;
  heat.y0 = Hh.labelY - G.fontSize * f; heat.y1 = Hh.labelY + G.fontSize * G.fit.descent * f;
  const ex = W * E.xW + (E.dxC ?? 0) + energyShift(G, W, f);
  const half = Math.max(energyHalf(G, E), energyLabelHalf(G, E) * f);
  energy.x0 = ex - half; energy.x1 = ex + half;
  energy.y0 = E.y - energyHalf(G, E);
  energy.y1 = E.labelY + (E.labelSize ?? G.smallFont) * G.fit.descent * f;
}

/** Shield label of the right side: centre x and baseline y (units; GlassHud.rail, GlassHudVenus / Mercury / Mars) */
function shieldLabel(G, W, out) {
  const Hh = G.heat;
  if (G === COCKPIT_GLASS_VENUS) { out.x = W * G.shield.xW; out.y = G.shield.labelY; }
  else {
    out.x = W * (1 - Hh.xW) - (G === COCKPIT_GLASS_MERCURY || G === COCKPIT_GLASS_MARS ? Hh.labelDx : 0);
    out.y = Hh.labelY;
  }
  return out;
}
const SL = { x: 0, y: 0 };

/**
 * [C46 QA] Shift left (units) of the right side's radar and the element beside it (Earth schematic, Venus cloak,
 * Mercury / Mars armour) so the radar stays fit.gap left of the shield label (half labelHalf x the text factor f)
 * where they share a height: a small side's text grows against its drawing (verify-c45-c48 2.2: the Mercury radar
 * rhombus over "ŠTÍT"). Mirror of energyShift; GlassHud*.shieldShift and the side boxes use it.
 */
export function shieldShift(G, W, f = 1) {
  const S = G.sonar, r = S.r * (S.ring2 ?? 1), gap = G.fit.gap;
  shieldLabel(G, W, SL);
  if (S.y + r + gap <= SL.y - G.fontSize * f || S.y - r - gap >= SL.y + G.fontSize * G.fit.descent * f) return 0;
  return Math.max(0, W * S.xW + (S.dxC ?? 0) + r + gap - (SL.x - G.fit.labelHalf * f));
}

/** [C46 QA] Shield label and radar of the right side in group units, text factor f: for dev/hud-levels */
export function glassShieldBoxes(G, W, f, label, radar) {
  const S = G.sonar, r = S.r * (S.ring2 ?? 1), L = G.fit.labelHalf * f;
  shieldLabel(G, W, SL);
  label.x0 = SL.x - L; label.x1 = SL.x + L;
  label.y0 = SL.y - G.fontSize * f; label.y1 = SL.y + G.fontSize * G.fit.descent * f;
  const x = W * S.xW + (S.dxC ?? 0) - shieldShift(G, W, f);
  radar.x0 = x - r; radar.x1 = x + r; radar.y0 = S.y - r; radar.y1 = S.y + r;
}

/** The glass variant config of a cockpit layout key */
export function glassCfgOf(cockpit) {
  const lay = COCKPIT_LAYOUTS[cockpit] ?? COCKPIT_LAYOUTS[COCKPIT_DATA.layout];
  return GLASS_CFG[lay.glass] ?? COCKPIT_GLASS;
}

/**
 * Side cluster box of a glass variant at scale 1 (drawing units, absolute): rail / slat / block column, its label, the
 * energy triangle / core / prism (with its hit area), speedometer / ladder / dial (left); shield rail / arcs, sonar /
 * radar, schematic / cloak / armour (right). Mirrors the drawing code of GlassHud*.js - change both together.
 * [C46 QA] f = text factor of the side (glassTextScale / scale): labels grow by it, the left energy element (and the
 * speedometer) moves right by energyShift.
 */
export function glassSideBox(G, side, W, out, f = 1) {
  const kind = G === COCKPIT_GLASS_VENUS ? 'venus' : G === COCKPIT_GLASS_MERCURY ? 'mercury' : G === COCKPIT_GLASS_MARS ? 'mars' : 'earth';
  const L = G.fit.labelHalf * f, desc = G.fontSize * G.fit.descent * f;
  const Hh = G.heat;
  const es = side < 0 ? energyShift(G, W, f) : 0;
  const rs = side > 0 ? shieldShift(G, W, f) : 0;   // [C46 QA] radar + its neighbour left of the shield label
  if (kind === 'earth') {
    if (side < 0) {
      const lx = W * Hh.xW, T = G.energyTri, tx = W * T.xW + es;
      const triLabel = (L * G.smallFont) / G.fontSize;   // "33 · 33 · 33" under the triangle
      out.x0 = Math.min(lx - W * Hh.bulgeW, lx - L, tx - T.size / 2, tx - triLabel);
      out.x1 = Math.max(tx + T.size * (0.5 + T.hitPad), tx + triLabel);
      out.y0 = Hh.top - G.rim;
      out.y1 = Math.max(Hh.labelY, T.labelY) + desc;
    } else {
      const rx = W * (1 - Hh.xW), S = G.sonar, C = G.schematic, sx = W * S.xW - rs, R = S.r * S.ring2;
      out.x0 = Math.min(W * C.xW + C.dxC - rs - C.size / 2, sx - R);
      out.x1 = Math.max(rx + W * Hh.bulgeW, rx + L, sx + R);
      out.y0 = Math.min(Hh.top - G.rim, S.y - R, C.y - C.size / 2);
      out.y1 = Math.max(Hh.labelY + desc, S.y + R, C.y + C.size / 2);
    }
  } else if (kind === 'venus') {
    if (side < 0) {
      const hx = W * Hh.xW, C = G.core, cx = W * C.xW + C.dxC + es, cr = C.r * (1 + C.hitPad), Sp = G.speed;
      const sx = W * Sp.xW + Sp.dxC + es, el = energyLabelHalf(G, C) * f;   // [C46 QA] + "ENERGIE" under the core
      out.x0 = Math.min(hx - Hh.bulge - Hh.pillW / 2, hx - L, cx - cr, cx - el);
      out.x1 = Math.max(sx + Sp.r, cx + cr, cx + el);
      out.y0 = Hh.bottom - (Hh.segs - 1) * Hh.step - G.rim;
      out.y1 = Math.max(Math.max(Hh.labelY, C.labelY) + desc, C.y + cr, Sp.y + Sp.r);
    } else {
      const S = G.shield, sx = W * S.xW, Cm = G.camo, cmx = W * Cm.xW + Cm.dxC - rs, R = G.sonar, rx = W * R.xW + R.dxC - rs;
      let deg = 0;
      for (const a of S.arcs) deg = Math.max(deg, Math.abs(a[0]), Math.abs(a[1]));
      out.x0 = Math.min(cmx - L, rx - R.r);
      out.x1 = Math.max(sx + S.width, sx + L, rx + R.r);
      out.y0 = Math.min(S.y - S.r * Math.sin(deg * DEG) - S.width, R.y - R.r);
      out.y1 = Math.max(Math.max(S.labelY, Cm.labelY) + desc, R.y + R.r);
    }
  } else if (kind === 'mercury') {
    if (side < 0) {
      const ml = W * Hh.xW, P = G.prism, px = W * P.xW + P.dxC + es, ph = P.s * (1 + P.hitPad), Sp = G.speed;
      const sx = W * Sp.xW + Sp.dxC + es, el = energyLabelHalf(G, P) * f;   // [C46 QA] + "ENERGIE" under the prism
      out.x0 = Math.min(ml - Hh.slant, ml + Hh.labelDx - L, px - ph, px - el, sx);
      out.x1 = Math.max(ml + Hh.w + Hh.slant, px + ph, px + el, sx + Sp.w);
      out.y0 = Math.min(Hh.top, P.y - ph, Sp.y - Sp.h) - G.rim;
      out.y1 = Math.max(Math.max(P.labelY, Hh.labelY, Sp.y + Sp.textDy) + desc, P.y + ph);
    } else {
      const mr = W * (1 - Hh.xW), A = G.armor, ax = W * A.xW + A.dxC - rs, R = G.sonar, rx = W * R.xW + R.dxC - rs;
      out.x0 = Math.min(ax - A.size / 2, rx - R.r, mr - Hh.w - Hh.slant);
      out.x1 = Math.max(mr + Hh.slant, mr - Hh.labelDx + L, rx + R.r);
      out.y0 = Math.min(Hh.top - G.rim, A.y - A.size / 2, R.y - R.r);
      out.y1 = Math.max(Math.max(A.y + A.labelDy, Hh.labelY) + desc, R.y + R.r);
    }
  } else {   // mars
    if (side < 0) {
      const al = W * Hh.xW, T = G.tri, tx = W * T.xW + T.dxC + es, th = T.s * (1 + T.hitPad), Sp = G.speed;
      const dx = W * Sp.xW + Sp.dxC + es, el = energyLabelHalf(G, T) * f;   // [C46 QA] + "ENERGIE" under the triangle
      out.x0 = Math.min(al, al + Hh.labelDx - L, tx - th, tx - el, dx - Sp.r);
      out.x1 = Math.max(al + Hh.w, tx + th, tx + el, dx + Sp.r);
      out.y0 = Hh.top - G.rim;
      out.y1 = Math.max(Math.max(T.labelY, Hh.labelY) + desc, Sp.y + Sp.r, T.y + th);
    } else {
      const ar = W * (1 - Hh.xW), A = G.armor, ax = W * A.xW + A.dxC - rs, R = G.sonar, rx = W * R.xW + R.dxC - rs;
      out.x0 = Math.min(ax - A.size / 2, rx - R.r, ar - Hh.w);
      out.x1 = Math.max(ar, ar - Hh.labelDx + L, rx + R.r);
      out.y0 = Math.min(Hh.top - G.rim, A.y - A.size / 2, R.y - R.r);
      out.y1 = Math.max(Math.max(A.y + A.labelDy, Hh.labelY) + desc, R.y + R.r);
    }
  }
  if (side < 0) energyIconsBox(G, kind, W * energyCfg(G).xW + (energyCfg(G).dxC ?? 0) + es, f, out);   // [C81]
  return out;
}

const SQRT3 = Math.sqrt(3);
const IC = { x: 0, y: 0 };
/**
 * [C81] Grows the left side box `out` by the energy element's corner icons (energyIcons.js), element centre x `ex`
 * (units), text factor f (the icons grow like the labels). Mirrors GlassHud.drawEnergyIcons and the corners of
 * GlassHud / GlassHudMars / GlassHudMercury.triCorners and the Venus core (reach past the arcs) - change them together.
 * energyShift does not count the icons: they sit beside / above the element, apart from the heat label's height band.
 */
function energyIconsBox(G, kind, ex, f, out) {
  const E = energyCfg(G), I = E.icon;
  if (!I) return;
  const size = I.size * f, half = size * (0.5 + G.energyIcon.line / 2 + G.energyIcon.rim), ey = E.y;   // + half the stroke
  for (let i = 0; i < ENERGY_ICON_COUNT; i++) {
    let ax = ex, ay = ey, reach = 0;
    if (kind === 'venus') reach = E.r * (1 + E.width / 2);
    else if (kind === 'earth') {
      ax = i === 0 ? ex : ex + (i === 1 ? -1 : 1) * E.size / 2;
      ay = i === 0 ? ey - (E.size * SQRT3) / 3 : ey + (E.size * SQRT3) / 6;
    } else {   // mars / mercury: b = weapons right down, c = move left down
      ax = i === 0 ? ex : ex + (i === 1 ? 1 : -1) * (E.s * SQRT3) / 2;
      ay = i === 0 ? ey - E.s : ey + E.s / 2;
    }
    energyIconPos(ax, ay, I.deg[i], reach + I.gap + size / 2, IC);
    out.x0 = Math.min(out.x0, IC.x - half); out.x1 = Math.max(out.x1, IC.x + half);
    out.y0 = Math.min(out.y0, IC.y - half); out.y1 = Math.max(out.y1, IC.y + half);
  }
}

/** Heading tape box of a glass variant at scale 1 around (centre, tape.y): half width, top, bottom (units) */
export function glassTapeBox(G, out) {
  const T = G.tape;
  if (G === COCKPIT_GLASS_VENUS) {
    const span = ((T.arcDeg * T.ticks) / (T.ticks - 1)) * DEG;
    out.half = T.R * Math.sin(span) + T.markerS;
    out.y0 = T.y - G.rim;
    out.y1 = T.y + T.R * (1 - Math.cos(span)) + T.markerDy + T.markerS + G.rim;
  } else if (G === COCKPIT_GLASS_MERCURY) {
    out.half = T.halfC + T.chamfer;
    out.y0 = T.y - T.headingDy - T.headingSize;
    out.y1 = T.y + T.markerDy + T.markerS + G.rim;
  } else if (G === COCKPIT_GLASS_MARS) {
    out.half = T.halfC + T.markerW / 2;
    out.y0 = T.y - G.rim;
    out.y1 = T.y + T.markerDy + T.markerH + G.rim;
  } else {
    out.half = T.halfC + T.markerW;
    out.y0 = T.y - G.rim;
    out.y1 = T.markerY + G.rim;
  }
  return out;
}

/** [C70] Half width (units) of an arm label of `chars` glyphs + the ammo count at text factor f (0 chars = 0) */
export function glassArmLabelHalf(G, chars, f = 1) {
  return chars > 0 ? ((chars + G.fit.armExtraChars) * G.fit.armGlyphEm * G.fontSize * f) / 2 : 0;
}

/**
 * Arm readout box of a glass variant at scale 1 around (its x, weapons.y): half width, top, bottom (units);
 * [C46 QA] f = text factor (the label grows)
 */
export function glassArmBox(G, out, f = 1, armChars = 0) {
  // [C70] the label is the arm part's name (up to armChars glyphs + the ammo count), not ~6 glyphs
  const Wp = G.weapons, L = Math.max(G.fit.labelHalf * f, glassArmLabelHalf(G, armChars, f));
  out.y0 = Wp.y - G.fontSize * f;
  if (G === COCKPIT_GLASS_VENUS) {
    const rowW = Wp.pills * Wp.pillW + (Wp.pills - 1) * Wp.pillGap;
    out.half = Math.max(rowW / 2, L);
    out.y1 = Wp.y + Wp.pillDy + Wp.pillH;
  } else if (G === COCKPIT_GLASS_MERCURY) {
    out.half = Math.max(Wp.barW / 2 + Wp.headW, Wp.dotSpan / 2 + Wp.dotW, L);
    out.y1 = Wp.y + Wp.dotDy + Wp.dotH / 2;
  } else if (G === COCKPIT_GLASS_MARS) {
    out.half = Math.max(-Math.min(Wp.digitDx, Wp.blockDx), Wp.ringDx + Wp.ringR + Wp.ringWidth / 2,
      Wp.digitDx + 2 * Wp.digitStep + Wp.digitW, Wp.blockDx + (Wp.blocks - 1) * Wp.blockStep + Wp.blockS, L);
    out.y0 = Wp.y + Wp.labelDy - Wp.labelSize * f;
    out.y1 = Wp.y + Math.max(Wp.digitH, Wp.blockDy + Wp.blockS);
  } else {
    out.half = Math.max(Wp.barW / 2, L);
    out.y1 = Wp.y + Wp.barGap + Wp.barH;
  }
  return out;
}

/**
 * Lays the HUD out for one view (see the file comment).
 * @param {object} o    createHudFitInput()
 * @param {object} out  createHudFit() (filled in place)
 */
export function fitHud(o, out) {
  const F = ARENA_HUD.fit;
  const w = o.w, h = o.h;
  const view = hudViewScale(w, h);
  const want = view * o.hudScale;
  out.view = view;
  out.s = Math.max(want, HUD_SCALE.minShapeScale);
  out.t = Math.max(want, HUD_SCALE.minTextScale);
  const B = out.boxes;
  for (const n of HUD_BOXES) B[n].on = false;
  const glassOn = o.level !== 'full';
  const G = glassCfgOf(o.cockpit);
  const k = h / G.unitsPerHeight;
  out.k = k;
  const t = out.t, s = out.s;
  // [C46 QA] panel edges: max(edgePx, safe-area inset), like the CSS max(10px, env(safe-area-inset-*))
  EDGE.t = Math.max(F.edgePx, o.insetT); EDGE.r = Math.max(F.edgePx, o.insetR);
  EDGE.b = Math.max(F.edgePx, o.insetB); EDGE.l = Math.max(F.edgePx, o.insetL);
  const edge = EDGE.t;

  // centre panel: torso / legs (level full)
  if (!glassOn) setBox(B.centre, w / 2 - (F.tcWidthPx * t) / 2, edge, w / 2 + (F.tcWidthPx * t) / 2, edge + F.tcHeightPx * t);
  // crosshair group ([C46 QA] shapes by s, its text boxes by t; see ARENA_HUD.fit)
  const reach = glassOn ? F.crossReachGlassPx * s : F.crossArmInsetPx * s + F.crossArmWidthPx * t;
  const reachY = Math.max(F.crossReachYPx * s, F.crossArmTopPx * s + F.crossArmHeightPx * t,
    ARENA_HUD.lockLabelAbovePx * s + F.lockLabelHeightPx * t);
  setBox(B.cross, w / 2 - reach, h / 2 - reachY, w / 2 + reach, h / 2 + reachY);
  // [C85 QA fix] torso / legs slot rows under the crosshair group (the energy triangle is not known yet: Hud places them
  // again with it, fitAuxBox)
  fitAuxBox(o, out, null);
  // touch buttons and control targets
  const L = o.controls;
  if (L && o.touchOn) {
    circleBox(B.pause, L.pause.x, L.pause.y, L.pause.r);
    circleBox(B.centerBtn, L.centerTorso.x, L.centerTorso.y, L.centerTorso.r);
    if (glassOn) {
      ringReach(o.ring, L.joystickRadius, RR);
      const a = L.moveLever.x, b = w - L.moveLever.x, y = L.moveLever.y;
      setBox(B.ringL, Math.min(a, b) - RR.half, y - RR.up, Math.min(a, b) + RR.half, y + RR.down);
      setBox(B.ringR, Math.max(a, b) - RR.half, y - RR.up, Math.max(a, b) + RR.half, y + RR.down);
    }
  }
  // mask console ears (level full)
  const lay = COCKPIT_LAYOUTS[o.cockpit] ?? COCKPIT_LAYOUTS[COCKPIT_DATA.layout];
  if (!glassOn && L && lay.console === 'mask') {
    const M = COCKPIT_MASK, u = L.u;
    const kk = Math.min(1, Math.max(0, (w / u - M.earNarrowW) / (M.earWideW - M.earNarrowW)));
    const r = M.earRadius * (M.earScaleNarrow + (1 - M.earScaleNarrow) * kk) * u;
    const ey = h - M.earHeight * u;
    circleBox(B.earL, M.earInset * u, ey, r);
    circleBox(B.earR, w - M.earInset * u, ey, r);
  }
  // Defense panel (before the stats panel, which keeps clear of it)
  if (o.defense) placeDef(o, out, glassOn);
  // glass tape (under the Defense panel like GlassHud.measureAvoid) and arm readouts
  out.tapeDy = 0;
  if (glassOn) {
    const hs = o.hudScale, W = w / k, cx = W / 2;
    glassTapeBox(G, TB);
    if (o.defense) out.tapeDy = Math.max(0, B.def.y1 / k + G.tape.avoidGap - G.tape.y);
    const ty = G.tape.y + out.tapeDy;
    setBox(B.tape, (cx - TB.half * hs) * k, (ty + (TB.y0 - G.tape.y) * hs) * k, (cx + TB.half * hs) * k,
      (ty + (TB.y1 - G.tape.y) * hs) * k);
    glassArmBox(G, TB, glassTextScale(G, hs, k) / hs, o.armChars);
    const Wp = G.weapons;
    for (let i = 0; i < 2; i++) {
      const x = cx + (i === 0 ? -1 : 1) * W * Wp.dxW;
      setBox(i === 0 ? B.armL : B.armR, (x - TB.half * hs) * k, (Wp.y + (TB.y0 - Wp.y) * hs) * k, (x + TB.half * hs) * k,
        (Wp.y + (TB.y1 - Wp.y) * hs) * k);
    }
    // [C46 QA] arm readouts over the control targets (4:3, touch >= ~1.2): both move up above the higher target
    out.armDy = 0;
    let dyPx = 0;
    for (let i = 0; i < 4; i++) {
      const a = i < 2 ? B.armL : B.armR, r = (i & 1) ? B.ringR : B.ringL;
      if (r.on && overlaps(r, a.x0, a.y0, a.x1, a.y1, F.gapPx)) dyPx = Math.min(dyPx, r.y0 - F.gapPx - a.y1);
    }
    if (dyPx < 0) {
      out.armDy = dyPx / k;
      B.armL.y0 += dyPx; B.armL.y1 += dyPx; B.armR.y0 += dyPx; B.armR.y1 += dyPx;
    }
  } else out.armDy = 0;

  // stats panel (+ the glass sides around it at light / clear)
  if (!glassOn) {
    const scN = placeTl(o, out, false, t);                       // normal form, the largest scale that fits
    if (scN >= t - EPS) return out;                              // fits at full size
    const scC = placeTl(o, out, true, t);                        // compact form (placed if it fits)
    if (scC > 0 && (scN < 0 || scC > scN + EPS)) return out;     // the compact form is larger
    placeTlOrEdge(o, out, false, t, scN);                        // the normal form again (or at its edge: nothing fits)
    return out;
  }
  let best = -1, bestI = 0;
  for (let i = 0; i < 3; i++) {
    const score = tryGlassOption(o, out, i, G);
    if (score > best + EPS) { best = score; bestI = i; }
  }
  tryGlassOption(o, out, bestI, G);   // the winner again (out holds the last try)
  return out;
}

/**
 * [C85 QA fix] Box of the torso / legs slot rows (o.auxRows rows of AUX_HUD.widthPx x rowPx at text scale t, centred on
 * the crosshair): under the crosshair group (below the hit arcs and the arm status boxes, gapPx apart), or above it
 * (over the lock label) when the energy triangle `tri` (CSS px { x, y, w, h, on }; null = unknown) with its corner icons
 * (AUX_HUD.triMarginShare of its larger side around it) would be under them. Sets out.boxes.aux and out.auxTop (CSS px
 * of the rows' top from the crosshair point). Hud calls it again whenever the triangle's rect moves (resize-time only).
 * @param {object} o    createHudFitInput()
 * @param {object} out  createHudFit() after fitHud
 * @param {{ x: number, y: number, w: number, h: number, on: boolean }|null} tri
 */
export function fitAuxBox(o, out, tri) {
  const B = out.boxes.aux;
  B.on = false;
  if (!(o.auxRows > 0)) return;
  const F = ARENA_HUD.fit, A = AUX_HUD, w = o.w, h = o.h, s = out.s, t = out.t, gap = F.gapPx;
  const half = (A.widthPx * t) / 2, rows = o.auxRows * A.rowPx * t;
  const x0 = w / 2 - half, x1 = w / 2 + half;
  let top = Math.max(F.crossReachYPx * s, F.crossArmTopPx * s + F.crossArmHeightPx * t) + gap;
  if (tri && tri.on && tri.w > 0 && tri.h > 0) {
    const m = A.triMarginShare * Math.max(tri.w, tri.h);
    const y0 = h / 2 + top;
    if (tri.x - m < x1 + gap && tri.x + tri.w + m > x0 - gap && tri.y - m < y0 + rows + gap && tri.y + tri.h + m > y0 - gap) {
      top = -Math.max(F.crossReachYPx * s, ARENA_HUD.lockLabelAbovePx * s + F.lockLabelHeightPx * t) - gap - rows;
    }
  }
  out.auxTop = top;
  setBox(B, x0, h / 2 + top, x1, h / 2 + top + rows);
}

/**
 * Defense panel: under the torso panel (level full; light / clear: in its place at the top edge), or at full beside the
 * torso panel at the top edge on the side away from the stats panel (short views: under it the panel would reach the
 * crosshair group); the largest scale from the text scale down to the text floor, under before beside at the same scale.
 * Falls back to "under" at the text scale (overlapping: the check reports it).
 */
function placeDef(o, out, glassOn) {
  const F = ARENA_HUD.fit, B = out.boxes, w = o.w, gap = F.gapPx, t = out.t, floor = HUD_SCALE.minTextScale;
  const top = EDGE.t + (glassOn ? 0 : F.defTopPx * t);
  const steps = Math.max(0, Math.ceil((t - floor) / F.scaleStep - EPS));
  const D = out.def;
  for (let n = 0; n <= steps; n++) {
    const sc = Math.max(floor, t - n * F.scaleStep);
    const pw = F.defWidthPx * sc, ph = F.defHeightPx * sc;
    for (let c = 0; c < (glassOn ? 1 : 2); c++) {
      let x0, y0;
      if (c === 0) { x0 = w / 2 - pw / 2; y0 = top; }
      else {
        const half = (F.tcWidthPx * t) / 2;
        x0 = o.mirror ? w / 2 - half - gap - pw : w / 2 + half + gap;
        y0 = EDGE.t;
      }
      if (x0 < EDGE.l || x0 + pw > w - EDGE.r) continue;
      if (hitsAny(B, DEF_OBSTACLES, x0, y0, x0 + pw, y0 + ph, gap)) continue;
      setBox(B.def, x0, y0, x0 + pw, y0 + ph);
      D.scale = sc; D.dx = x0 + pw / 2 - w / 2; D.top = y0 - EDGE.t; D.ok = true;
      return;
    }
  }
  const pw = F.defWidthPx * t;
  setBox(B.def, w / 2 - pw / 2, top, w / 2 + pw / 2, top + F.defHeightPx * t);
  D.scale = t; D.dx = 0; D.top = top - EDGE.t; D.ok = false;
}

/**
 * One form of the stats panel at light / clear and the glass sides around it. Score: each part that fits (stats panel,
 * left side, right side) 100, then the smaller scale of the sides that fit ([C46 QA]: a side that does not fit counts
 * 0, not its full size - before, the failing form won)
 */
function tryGlassOption(o, out, i, G) {
  const compact = i > 0;
  const scale = i === 2 ? HUD_SCALE.minTextScale : out.t;
  const sc = placeTl(o, out, compact, scale);
  if (sc < 0) placeTlOrEdge(o, out, compact, scale, -1);
  const W = o.w / out.k;
  const l = fitSide(o, out, -1, G, W), r = fitSide(o, out, 1, G, W);
  return (sc > 0 ? 100 : 0) + (l > 0 ? 100 : 0) + (r > 0 ? 100 : 0) + Math.min(Math.max(l, 0), Math.max(r, 0));
}

/** placeTl's result, or (scFound < 0) the panel at its edge at `scale` (overlapping: the check reports it) */
function placeTlOrEdge(o, out, compact, scale, scFound) {
  if (scFound > 0 && placeTl(o, out, compact, scale) > 0) return;
  tlSize(compact, o.statRows, SIZE);
  const pw = SIZE.w * scale, ph = SIZE.h * scale;
  const x0 = o.mirror ? o.w - EDGE.r - pw : EDGE.l;
  setBox(out.boxes.tl, x0, EDGE.t, x0 + pw, EDGE.t + ph);
  const T = out.tl;
  T.compact = compact; T.scale = scale; T.dx = 0; T.ok = false;
}

/**
 * Stats panel at its top edge (right edge when mirrored), shifted past an obstacle in its height band if needed, in its
 * half of the view; tries scaleMax down to the text floor. Returns the scale placed (out.tl, boxes.tl) or -1.
 */
function placeTl(o, out, compact, scaleMax) {
  const F = ARENA_HUD.fit, B = out.boxes, w = o.w, gap = F.gapPx, floor = HUD_SCALE.minTextScale;
  tlSize(compact, o.statRows, SIZE);
  const steps = Math.max(0, Math.ceil((scaleMax - floor) / F.scaleStep - EPS));
  const top = EDGE.t, side = o.mirror ? EDGE.r : EDGE.l;   // CSS: max(10px, inset) + --smc-tl-dx
  for (let n = 0; n <= steps; n++) {
    const sc = Math.max(floor, scaleMax - n * F.scaleStep);
    const pw = SIZE.w * sc, ph = SIZE.h * sc;
    for (let i = -1; i < TL_OBSTACLES.length; i++) {
      let d = 0;
      if (i >= 0) {
        const b = B[TL_OBSTACLES[i]];
        if (!b.on || b.y1 + gap <= top || b.y0 - gap >= top + ph) continue;
        d = (o.mirror ? w - b.x0 : b.x1) + gap - side;
        if (d <= 0) continue;
      }
      const x0 = o.mirror ? w - side - d - pw : side + d;
      if (x0 < 0 || x0 + pw > w || (o.mirror ? x0 < w / 2 : x0 + pw > w / 2)) continue;
      if (hitsAny(B, TL_OBSTACLES, x0, top, x0 + pw, top + ph, gap)) continue;
      setBox(B.tl, x0, top, x0 + pw, top + ph);
      const T = out.tl;
      T.compact = compact; T.scale = sc; T.dx = d; T.ok = true;
      return sc;
    }
  }
  return -1;
}

/**
 * Glass side cluster (side -1 left, 1 right) clear of SIDE_OBSTACLES: largest scale first (hudScale down to
 * fit.minScale), then the smallest inward shift, then the smallest vertical move. Writes out.glass[..] and the box;
 * returns the scale, or -1 when nothing fits (then unchanged place at the HUD size, ok = false).
 * [C46 QA] The box is built per scale with that scale's text factor (labels at their floors), edges include the insets.
 */
function fitSide(o, out, side, G, W) {
  const Fg = G.fit, k = out.k, B = out.boxes;
  const res = out.glass[side < 0 ? 0 : 1];
  const box = side < 0 ? B.glassL : B.glassR;
  const hs = o.hudScale;
  // obstacles in drawing units
  OB.n = 0;
  for (const name of SIDE_OBSTACLES) {
    const b = B[name];
    if (!b.on) continue;
    const i = OB.n++;
    OB.x0[i] = b.x0 / k; OB.y0[i] = b.y0 / k; OB.x1[i] = b.x1 / k; OB.y1[i] = b.y1 / k;
  }
  const ax = W * (side < 0 ? G.heat.xW : 1 - G.heat.xW), ay = G.scale.anchorY;
  const inward = side < 0 ? 1 : -1;
  const eL = Math.max(Fg.edge, o.insetL / k), eR = W - Math.max(Fg.edge, o.insetR / k);
  const eT = Math.max(Fg.edge, o.insetT / k), eB = G.unitsPerHeight - Math.max(Fg.edge, o.insetB / k);
  const lo = Math.min(hs, Fg.minScale);
  const steps = Math.max(0, Math.ceil((hs - lo) / Fg.scaleStep - EPS));
  for (let n = 0; n <= steps; n++) {
    const sc = Math.max(lo, hs - n * Fg.scaleStep);
    glassSideBox(G, side, W, SB, glassTextScale(G, sc, k) / sc);   // labels at their floors (text factor)
    const bx0 = ax + (SB.x0 - ax) * sc, bx1 = ax + (SB.x1 - ax) * sc;
    const by0 = ay + (SB.y0 - ay) * sc, by1 = ay + (SB.y1 - ay) * sc;
    for (let d = 0; d <= Fg.maxShift + EPS; d += Fg.shiftStep) {
      const dx = inward * d;
      const x0 = bx0 + dx, x1 = bx1 + dx;
      if (x0 < eL || x1 > eR) continue;
      const dy = bestDy(x0, by0, x1, by1, Fg.gap, eT, eB);
      if (dy === NONE) continue;
      res.sc = sc; res.dx = dx; res.dy = dy; res.ok = true;
      setBox(box, x0 * k, (by0 + dy) * k, x1 * k, (by1 + dy) * k);
      return sc;
    }
  }
  res.sc = hs; res.dx = 0; res.dy = 0; res.ok = false;
  glassSideBox(G, side, W, SB, glassTextScale(G, hs, k) / hs);
  setBox(box, (ax + (SB.x0 - ax) * hs) * k, (ay + (SB.y0 - ay) * hs) * k, (ax + (SB.x1 - ax) * hs) * k,
    (ay + (SB.y1 - ay) * hs) * k);
  return -1;
}

/**
 * Smallest vertical move (units) that keeps [x0, x1] x [y0 + dy, y1 + dy] within [top, bottom] and off OB (closer
 * than gap); NONE if none
 */
function bestDy(x0, y0, x1, y1, gap, top, bottom) {
  let best = NONE, bestAbs = NONE;
  const n = OB.n;
  for (let c = -2; c < 2 * n; c++) {
    let dy;
    if (c === -2) dy = 0;
    else if (c === -1) dy = y0 < top ? top - y0 : bottom - y1;
    else {
      const i = c >> 1;
      if (!(OB.x0[i] < x1 + gap - EPS && x0 < OB.x1[i] + gap - EPS)) continue;
      dy = (c & 1) ? OB.y0[i] - gap - y1 : OB.y1[i] + gap - y0;
    }
    const a = Math.abs(dy);
    if (a >= bestAbs) continue;
    const ty0 = y0 + dy, ty1 = y1 + dy;
    if (ty0 < top - EPS || ty1 > bottom + EPS) continue;
    let clear = true;
    for (let i = 0; i < n; i++) {
      if (OB.x0[i] < x1 + gap - EPS && x0 < OB.x1[i] + gap - EPS && OB.y0[i] < ty1 + gap - EPS && ty0 < OB.y1[i] + gap - EPS) {
        clear = false;
        break;
      }
    }
    if (clear) { best = dy; bestAbs = a; }
  }
  return best;
}

/** True when the rect (with `gap` around it) touches one of the named boxes that are on */
function hitsAny(B, names, x0, y0, x1, y1, gap) {
  for (const name of names) {
    const b = B[name];
    if (b.on && overlaps(b, x0, y0, x1, y1, gap)) return true;
  }
  return false;
}

/** Box b and the rect overlap (closer than gap) */
export function overlaps(b, x0, y0, x1, y1, gap = 0) {
  return b.x0 < x1 + gap - EPS && x0 < b.x1 + gap - EPS && b.y0 < y1 + gap - EPS && y0 < b.y1 + gap - EPS;
}

function setBox(b, x0, y0, x1, y1) {
  b.on = true; b.x0 = x0; b.y0 = y0; b.x1 = x1; b.y1 = y1;
}

function circleBox(b, x, y, r) { setBox(b, x - r, y - r, x + r, y + r); }
