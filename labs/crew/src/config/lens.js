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
 * bend.
 *
 * [C103] Overscan (user 2026-12-13: "really curved like modern games, not just 'as if'"; C73 smeared the clamped border
 * pixels over ~8 % of each side, which swam in motion): the world target is drawn with a WIDER projection, srcTanH x
 * srcTanV (tan units), so that every screen pixel incl. the corners maps back (lensInverse) inside the rendered picture.
 * The screen's edges show the real world through the curve (the corner decides: the mapping is radial). The target's
 * resolution = drawing buffer x (srcTan / tan) per axis, so the centre keeps today's pixel density, capped per graphics
 * tier (overscanByDensity, keyed like GRAPHICS.effectDensityScale): a low tier draws a smaller target (softer centre)
 * rather than losing FPS. The only darkening left is a faint optional glass vignette (vignetteStart / vignetteMin).
 */
export const LENS = {
  defaultStrength: 0.6,    // settings.controls.lens default ([C73] the lab's start value; to be tuned with the user)
  offBelow: 0.001,         // a strength below this counts as off (no target, no pass)
  bendMax: 0.5,            // kappa = 1 - k x bendMax: at strength 1 the stereographic projection
  // [C103] faint glass vignette (screen-space, per axis, the axes multiply; JS lensFade = shader): brightness falls from 1
  // at vignetteStart (fraction of the half width / height) to vignetteMin at the screen's edge. vignetteMin 1 = none
  vignetteStart: 0.6,
  vignetteMin: 0.88,       // side / top edge x0.88, corners x0.77 (only a hint of glass, the edges show the world)
  maxThetaRad: 1.5,        // guard: a screen ray never turns beyond this angle from the axis (tan stays finite, no wrap)
  overscanMargin: 0.01,    // [C103] source range = the corner's inverse x (1 + this): filtering never reaches the border
  // [C103 review] guard: srcTan <= tan x this per axis (coordinator 2026-12-13). Beyond it (a very wide fov or aspect at
  // high strength, e.g. 21:9 / phone at strength 1, fov 100) the effective bend is reduced until the screen corner fits
  // exactly (lensParams, bisection over kappa): the picture stays real, only less curved; never a clamped smear
  maxSrcTanRatio: 2.5,
  bendSearchIterations: 30,   // bisection steps of that search (kappa to ~1e-9; only on a strength / fov / aspect change)
  // [C103 review] target resize hysteresis: grow at once, shrink only below (1 - this) x the current size (an animated
  // fov or a dragged window does not reallocate the target every frame; uv does not depend on the target's size)
  resizeTolerance: 0.15,
  // [C103] world target size per effectDensity ('full' | 'reduced' | 'minimal', Graphics.js): the ideal size (drawing
  // buffer x srcTan / tan per axis) is scaled down uniformly to at most maxBufferFactor x the drawing buffer's pixels and
  // maxRenderFactor x the pixels of the maxRenderResolution option (render.maxRenderPixels). Below 1 the centre is softer.
  overscanByDensity: {
    full: { maxBufferFactor: 2.5, maxRenderFactor: 2 },
    reduced: { maxBufferFactor: 2, maxRenderFactor: 1.5 },
    minimal: { maxBufferFactor: 1.3, maxRenderFactor: 1 },
  },
  overscanDefaultDensity: 'full',   // tier used without graphics settings (dev pages) or for an unknown density key
  msaaSamples: 4,          // samples of the world target when the main renderer has MSAA (WebGL2), capped by maxSamples
  scaleStepTan: 0.001,     // finite-difference step (tan units) of the local scale of a mapped point (HUD bracket size)
};
