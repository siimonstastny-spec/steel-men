// Steel Men – keeps the camera look-at point (OrbitControls target) inside the map.
// The map is a square centred on the origin with side world.map.size (the same convention as Minimap.toMini).
import { CAMERA_BOUNDS } from '../config.js';

let sizeProvider = () => globalThis.steelMen?.world?.map?.size; // lazy: the map can be rebuilt per game

/** Optional explicit wiring (e.g. from main.js): fn() returns the current map side length */
export function setMapSizeProvider(fn) { sizeProvider = fn; }

// Screen height (px) of the tallest bottom HUD block; re-measured only when the window or the HUD scale changes
let hudEls = null;
let hudKeyW = -1;
let hudKeyH = -1;
let hudKeyScale = '';
let hudPx = 0;

/** Height in screen px of the bottom HUD blocks (0 while no HUD is shown). Cached, no allocation once the elements are found. */
export function hudBottomHeightPx() {
  const scale = document.documentElement.style.getPropertyValue('--hud-scale');
  if (hudEls && hudKeyW === window.innerWidth && hudKeyH === window.innerHeight && hudKeyScale === scale) return hudPx;
  hudEls = document.querySelectorAll(CAMERA_BOUNDS.hudBlockSelector);
  hudKeyW = window.innerWidth;
  hudKeyH = window.innerHeight;
  hudKeyScale = scale;
  hudPx = 0;
  for (let i = 0; i < hudEls.length; i++) {
    if (!hudEls[i].offsetParent && getComputedStyle(hudEls[i]).position !== 'fixed') continue; // hidden HUD
    hudPx = Math.max(hudPx, hudEls[i].getBoundingClientRect().height);
  }
  if (!hudPx) hudEls = null; // HUD not built yet: look again next frame
  return hudPx;
}

/** Ground units per screen px at the look-at point, measured along the view's vertical axis (tilt included). */
export function groundUnitsPerPx(camera, target) {
  const dist = camera.position.distanceTo(target);
  const sinElev = Math.max(CAMERA_BOUNDS.minElevationSin, Math.abs(camera.position.y - target.y) / (dist || 1));
  const fov = camera.isPerspectiveCamera ? camera.fov * Math.PI / 180 : 0;
  const perPx = fov ? 2 * dist * Math.tan(fov / 2) / window.innerHeight : 0;
  return perPx / sinElev;
}

/** Overshoot (units) past the map edge allowed right now = max(minimum, HUD height on screen converted to ground units) */
export function currentOvershoot(camera, target) {
  const px = hudBottomHeightPx();
  const hud = px ? px * CAMERA_BOUNDS.hudOvershootFactor * groundUnitsPerPx(camera, target) : 0;
  return Math.min(CAMERA_BOUNDS.maxOvershoot, Math.max(CAMERA_BOUNDS.overshoot, hud));
}

/**
 * Clamps controls.target on the ground plane to the map (+ the HUD overshoot) and shifts the camera by the same amount
 * so the view angle and distance stay. No allocations. Returns true when something was corrected.
 */
export function clampToMap(camera, controls) {
  const size = sizeProvider();
  if (!(size > 0)) return false;
  const t = controls.target;
  const distance = camera.position.distanceTo(t);
  const half = Math.max(0, size / 2 + currentOvershoot(camera, t) - distance * CAMERA_BOUNDS.insetPerDistance);
  const cx = Math.max(-half, Math.min(half, t.x));
  const cz = Math.max(-half, Math.min(half, t.z));
  const dx = cx - t.x;
  const dz = cz - t.z;
  if (!dx && !dz) return false;
  t.x = cx;
  t.z = cz;
  camera.position.x += dx;
  camera.position.z += dz;
  return true;
}
