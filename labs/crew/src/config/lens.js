// [C64] Curved screen edges ([C73] barrel projection of the world only; src/view/LensPass.js). The player's strength is
// settings.controls.lens (0 = off: no render target, no pass, the picture exactly as without the block). User 2026-12-11:
// "must switch off completely in the settings". Re-exported through src/config.js (src/view/* import it from there);
// src/config/controls.js imports this file directly (the default strength in one place).

/**
 * [C73] Barrel ("rounded glass", variant A of dev/lens-lab.html, the user's pick 2026-12-11; replaces the C64 Panini,
 * which with its crop to fit mostly zoomed the centre). See LensPass.js lensForward / LENS_FRAGMENT for the formula:
 * a ray at angle theta from the view axis shows at the screen radius r = tan(kappa theta) / kappa (tan units),
 *   kappa = 1 - k x bendMax   (k = player strength 0..1; kappa 1 = today's rectilinear picture, 0.5 = stereographic)
 * The centre keeps scale exactly 1 (no zoom, the crosshair sits on the aim), the edges are squeezed and straight lines
 * bend. The screen's edge would show MORE than today's view: that extra is never rendered (the world target has today's
 * view) -> no wider view, no advantage (C64 rule). [C73 QA A1] Instead of a black band the pass shows that strip as the
 * picture's border pixels stretched outward (clamped sampling: no new information) under a wide screen-space vignette:
 * per axis the brightness falls from 1 (starting edgeFadeInner x the strip's width inside where today's view ends) to
 * edgeFadeMin at the screen's edge; the two axes multiply, so only the corners get (almost) black.
 */
export const LENS = {
  defaultStrength: 0.6,    // settings.controls.lens default ([C73] the lab's start value; to be tuned with the user)
  offBelow: 0.001,         // a strength below this counts as off (no target, no pass)
  bendMax: 0.5,            // kappa = 1 - k x bendMax: at strength 1 the stereographic projection
  edgeFadeInner: 1,        // vignette start inside today's view edge, in widths of the strip beyond it (screen units)
  edgeFadeMin: 0.12,       // brightness at the screen's side / top edge (corners: its square)
  maxThetaRad: 1.5,        // guard: a screen ray never turns beyond this angle from the axis (tan stays finite, no wrap)
  msaaSamples: 4,          // samples of the world target when the main renderer has MSAA (WebGL2), capped by maxSamples
  scaleStepTan: 0.001,     // finite-difference step (tan units) of the local scale of a mapped point (HUD bracket size)
};
