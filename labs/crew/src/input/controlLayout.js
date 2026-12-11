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

import { COCKPIT_CONSOLE, COCKPIT_MASK } from '../config.js';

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
  };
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
  return out;
}

/** True when (x, y) lies within circle c enlarged by `scale` */
export function inCircle(c, x, y, scale = 1) {
  const dx = x - c.x;
  const dy = y - c.y;
  const r = c.r * scale;
  return dx * dx + dy * dy <= r * r;
}
