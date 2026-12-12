// STEEL MEN: Crew - screen layout of the touch controls in CSS px, shared by the touch source (hit zones), the touch
// outlines and the cockpit console (levers and triggers sit exactly under the zones). Pure function of the screen size
// and settings.controls (touchScale, leftHanded, touchFireButtons); computed on resize only.
//
// leftHanded mirrors the layout (joystick on the right, weapon buttons on the left); the arm buttons keep their sides
// (the left-arm button stays the left one of the pair).
//
// [C46] The mask console's joysticks stand on the move zone centre (and its mirror) and grow with u: on a landscape view
// at a large touch scale their top passed COCKPIT_CONSOLE.sideHeight (45 % at touch 1.4). The zone centre therefore
// sits no higher than sideHeight x h - COCKPIT_MASK.leverReach x u above the bottom edge (the same for every cockpit: one
// touch layout); at touch scale <= ~1.2 nothing changes.

import { COCKPIT_CONSOLE, COCKPIT_MASK, AUX_TOUCH } from '../config.js';   // AUX_TOUCH: [C85]

const circle = () => ({ x: 0, y: 0, r: 0 });

export function createControlLayout() {
  return {
    w: 1, h: 1, u: 1, mirror: false,
    fireButtons: false,      // big L / R fire buttons active + drawn (settings.controls.touchFireButtons); the circles
                             // fireLeft / fireRight below stay valid either way (the console triggers sit under them)
    moveOnLeft: true,        // joystick half of the screen
    splitX: 0.5,
    topDeadBand: 0,          // no joystick / aim starts above this y
    joystickRadius: 1,
    sprintOverreach: 1,
    joystickKnobShare: 1,
    buttonHitScale: 1,
    moveLever: circle(),     // r unused
    weaponLever: circle(),
    fireLeft: circle(),
    fireRight: circle(),
    centerTorso: circle(),
    pause: circle(),
    service: circle(),       // [C60] context button, active only while TouchSource.serviceButton
    // [C76] building buttons, each active only while TouchSource.setBuildUi offers it; types = the bar's type icons
    build: { toggle: circle(), rotate: circle(), place: circle(), repair: circle(), demolish: circle(), types: [],
      typeCount: 0, typeGap: 0 },
    aux: [circle(), circle()],   // [C85] torso / legs slot buttons (AUX_TOUCH), active only while TouchSource offers them
  };
}

/** [C76] Fills circle `out` from a spec { x, y, r } measured from the bottom-right (shares of u) */
function fromBottomRight(out, spec, w, h, u, mx) {
  out.x = mx(w - spec.x * u);
  out.y = h - spec.y * u;
  out.r = spec.r * u;
}

/**
 * @param {number} w CSS px
 * @param {number} h CSS px
 * @param {{ touchScale: number, leftHanded: boolean, touchFireButtons: boolean }} controls
 * @param {object} cfg CONTROL_LAYOUT
 * @param {object} out from createControlLayout (filled in place)
 */
export function computeControlLayout(w, h, controls, cfg, out) {
  const u = Math.min(w, h) * controls.touchScale;
  const mirror = controls.leftHanded === true;
  const mx = (x) => (mirror ? w - x : x);
  out.w = w; out.h = h; out.u = u; out.mirror = mirror;
  out.fireButtons = controls.touchFireButtons === true;
  out.moveOnLeft = !mirror;
  out.splitX = w / 2;
  out.topDeadBand = cfg.topDeadBand * u;
  out.joystickRadius = cfg.joystickRadius * u;
  out.sprintOverreach = cfg.sprintOverreach;
  out.joystickKnobShare = cfg.joystickKnobShare;
  out.buttonHitScale = cfg.buttonHitScale;

  out.moveLever.x = mx(cfg.moveLever.x * u);
  // [C46] the joystick on it stays within the console limit (see the file comment)
  out.moveLever.y = h - Math.min(cfg.moveLever.y * u, COCKPIT_CONSOLE.sideHeight * h - COCKPIT_MASK.leverReach * u);
  out.weaponLever.x = mx(w - cfg.weaponLever.x * u);
  out.weaponLever.y = h - cfg.weaponLever.y * u;
  // mirrored: swap the two specs so the left-arm button stays on the left
  const specL = mirror ? cfg.fireRight : cfg.fireLeft;
  const specR = mirror ? cfg.fireLeft : cfg.fireRight;
  out.fireLeft.x = mx(w - specL.x * u); out.fireLeft.y = h - specL.y * u; out.fireLeft.r = specL.r * u;
  out.fireRight.x = mx(w - specR.x * u); out.fireRight.y = h - specR.y * u; out.fireRight.r = specR.r * u;
  out.centerTorso.x = mx(w - cfg.centerTorso.x * u);
  out.centerTorso.y = h - cfg.centerTorso.y * u;
  out.centerTorso.r = cfg.centerTorso.r * u;
  out.pause.x = mx(w - cfg.pause.x * u);
  out.pause.y = cfg.pause.yTop * u;
  out.pause.r = cfg.pause.r * u;
  if (cfg.service) {   // [C60]
    out.service.x = mx(w - cfg.service.x * u);
    out.service.y = h - cfg.service.y * u;
    out.service.r = cfg.service.r * u;
  }
  // [C85] torso / legs slot buttons (from bottom-right, AUX_TOUCH)
  for (let k = 0; k < out.aux.length && k < AUX_TOUCH.length; k++) fromBottomRight(out.aux[k], AUX_TOUCH[k], w, h, u, mx);
  const bc = cfg.build;
  if (bc) {   // [C76] building buttons (from bottom-right; type icons in a centred row under the top edge)
    const b = out.build;
    fromBottomRight(b.toggle, bc.toggle, w, h, u, mx);
    fromBottomRight(b.rotate, bc.rotate, w, h, u, mx);
    fromBottomRight(b.place, bc.place, w, h, u, mx);
    fromBottomRight(b.repair, bc.repair, w, h, u, mx);
    fromBottomRight(b.demolish, bc.demolish, w, h, u, mx);
    while (b.types.length < bc.typesMax) b.types.push(circle());   // created once (first layout)
    b.typeGap = bc.types.gap * u;
    placeBuildTypes(out, b.typeCount > 0 ? b.typeCount : b.types.length);
    for (let i = 0; i < b.types.length; i++) {
      b.types[i].y = bc.types.yTop * u;
      b.types[i].r = bc.types.r * u;
    }
  }
  return out;
}

/**
 * [C76] Centres the first n type icons of the build bar on the screen's middle (TouchSource.setBuildUi with the number of
 * structure types; also after each layout). Icons past n keep their places but are never offered.
 */
export function placeBuildTypes(layout, n) {
  const b = layout.build;
  const k = Math.max(0, Math.min(n, b.types.length));
  b.typeCount = k;
  for (let i = 0; i < k; i++) b.types[i].x = layout.w / 2 + (i - (k - 1) / 2) * b.typeGap;
}

// [C76 QA C77 B2] HUD boxes (hudFit.js, CSS px) the build buttons rotate / demolish keep clear of, the touch circles each
// must not overlap (the ones shown with it: rotate with the open bar, demolish out of it), and how many rows to try
const BUILD_CLEAR_BOXES = Object.freeze(['tl', 'centre', 'def', 'tape', 'cross', 'armL', 'armR']);
const ROTATE_AVOID = Object.freeze(['toggle', 'place']);
const DEMOLISH_AVOID = Object.freeze(['toggle', 'repair']);
const SHARED_AVOID = Object.freeze(['fireLeft', 'fireRight', 'centerTorso', 'service', 'pause']);
const CLEAR_ROWS = 4;

/** Lowest bottom (y1) of the HUD boxes the circle (x, y, r) + gap touches, -1 = none; def reaches defBottom at least */
function boxesHit(boxes, x, y, r, gap, defBottom) {
  let low = -1;
  for (let i = 0; i < BUILD_CLEAR_BOXES.length; i++) {
    const id = BUILD_CLEAR_BOXES[i];
    const b = boxes[id];
    if (!b?.on) continue;
    const y1 = id === 'def' ? Math.max(b.y1, defBottom) : b.y1;
    if (x + r + gap <= b.x0 || x - r - gap >= b.x1 || y + r + gap <= b.y0 || y - r - gap >= y1) continue;
    low = Math.max(low, y1);
  }
  return low;
}

function circlesHit(L, list, x, y, r, gap, withTypes) {
  const b = L.build;
  for (let pass = 0; pass < 2; pass++) {
    const names = pass === 0 ? list : SHARED_AVOID;
    for (let i = 0; i < names.length; i++) {
      const c = pass === 0 ? b[names[i]] : L[names[i]];
      if (!c || !(c.r > 0)) continue;
      const dx = x - c.x, dy = y - c.y, d = r + c.r + gap;
      if (dx * dx + dy * dy < d * d) return true;
    }
  }
  if (withTypes) {
    for (let i = 0; i < b.typeCount; i++) {
      const c = b.types[i];
      const dx = x - c.x, dy = y - c.y, d = r + c.r + gap;
      if (dx * dx + dy * dy < d * d) return true;
    }
  }
  return false;
}

/** Moves circle c (at its spec place) to the first free spot: its row inward (to the screen's middle), then rows lower */
function settleButton(L, c, avoid, withTypes, boxes, gap, defBottom) {
  const x0 = c.x, r = c.r;
  const dir = x0 < L.w / 2 ? 1 : -1;
  const step = Math.max(1, r / 2);
  let y = c.y;
  for (let row = 0; row < CLEAR_ROWS; row++) {
    if (y - r < 0 || y + r > L.h) return;   // off the screen: the spec place stays
    let low = -1;
    for (let x = x0; dir > 0 ? x <= L.w / 2 : x >= L.w / 2; x += dir * step) {
      const hit = boxesHit(boxes, x, y, r, gap, defBottom);
      if (hit < 0 && !circlesHit(L, avoid, x, y, r, gap, withTypes)) { c.x = x; c.y = y; return; }
      if (hit > low) low = hit;
    }
    const next = low >= 0 ? low + gap + r : y + 2 * r;   // under the lowest box met on the row, else one button lower
    if (next <= y) return;
    y = next;
  }
}

/**
 * [C76 QA C77 B2] The build buttons rotate / demolish (top row of the build column) off the HUD (Defense panel with its
 * real bottom, torso panel, tape, crosshair group, arm readouts, stats panel): back to their spec places, then each at
 * the first free spot - its row towards the screen's middle, then under the boxes met (the 760 x 360 phone: under the
 * Defense panel). Call after every HUD fit (Arena hud.onRefit; computeControlLayout puts them back on resize).
 * @param {object} L  control layout (filled by computeControlLayout)
 * @param {object} cfg  CONTROL_LAYOUT
 * @param {object} boxes  hudFit boxes (CSS px)
 * @param {number} gap  px between a button and a box / another button
 * @param {number} [defBottom]  the real Defense panel's bottom (CSS px; taller than its fit box with more rows)
 */
export function clearBuildButtons(L, cfg, boxes, gap, defBottom = 0) {
  const bc = cfg.build;
  if (!bc || !boxes || !L.build) return;
  const mx = (x) => (L.mirror ? L.w - x : x);
  const b = L.build;
  fromBottomRight(b.rotate, bc.rotate, L.w, L.h, L.u, mx);
  fromBottomRight(b.demolish, bc.demolish, L.w, L.h, L.u, mx);
  settleButton(L, b.rotate, ROTATE_AVOID, true, boxes, gap, defBottom);
  settleButton(L, b.demolish, DEMOLISH_AVOID, false, boxes, gap, defBottom);
}

/** True when (x, y) lies within circle c enlarged by `scale` */
export function inCircle(c, x, y, scale = 1) {
  const dx = x - c.x;
  const dy = y - c.y;
  const r = c.r * scale;
  return dx * dx + dy * dy <= r * r;
}
