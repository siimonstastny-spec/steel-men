// [C64] Curved screen edges (Panini projection of the world only; src/view/LensPass.js). The player's strength is
// settings.controls.lens (0 = off: no render target, no pass, the picture exactly as without the block). User 2026-12-11:
// "must switch off completely in the settings". To be re-exported through src/config.js by the coordinator
// (docs/notes/c64-lens.md); until then src/config/controls.js and src/view/* import this file directly.

/**
 * Panini ("Pannini") projection, see LensPass.js lensForward / LENS_FRAGMENT for the formula. Per player strength k (0..1):
 *   d = k x dMax   Panini distance: 0 = rectilinear (today's picture), 1 = the classic Panini (strong bend at the edges)
 *   s = k x sMax   vertical compression: 0 = plain Panini (straight verticals); > 0 also squeezes the sides vertically
 *                  (rounder, more fisheye-like), at the price of a little more zoom (fit)
 * The picture is always scaled so the whole screen samples inside today's view (crop to fit): the field of view at the
 * screen's side edges stays today's (no wider view = no advantage), the centre is magnified a little instead
 * (16:9 at the default 0.35: x1.16; 4:3 x1.10; 21:9 x1.24). Centre point stays exact (the crosshair sits on the aim).
 */
export const LENS = {
  defaultStrength: 0.35,   // settings.controls.lens default (coordinator: mild; to be tuned with the user)
  offBelow: 0.001,         // a strength below this counts as off (no target, no pass)
  dMax: 1,
  sMax: 0,
  msaaSamples: 4,          // samples of the world target when the main renderer has MSAA (WebGL2), capped by maxSamples
  scaleStepTan: 0.001,     // finite-difference step (tan units) of the local scale of a mapped point (HUD bracket size)
};
