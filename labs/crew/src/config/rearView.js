// [C65] Rear view (src/view/RearView.js): a small picture of what is behind the own mech, in a frame at the screen edge.
// A setting for everyone (settings.controls.rearView, default off: phone performance). The graphics preset never switches
// it off - it only sets the picture's resolution and how often it is refreshed. Re-exported through src/config.js.

export const REAR_VIEW = {
  // ------------------------------------------------------------ camera
  fovDeg: 60,                 // HORIZONTAL field of view of the rear camera (deg); the vertical one follows from `aspect`
  pitchDownDeg: 6,            // the rear camera looks this much below the horizon (sees the ground close behind)
  near: 0.3,                  // m; the eye sits inside the own (hidden) mech, so a little further than the world camera
  far: 260,                   // m; shorter than the world camera: a small picture needs no distant detail
  // ------------------------------------------------------------ picture
  aspect: 2.2,                // width / height of the frame (a wide strip like a car mirror)
  // refresh: a new rear pass every N-th rendered frame, by the effect density of the graphics preset (full / medium /
  // reduced presets = effectDensity full / reduced / minimal); in between the last picture stays
  refreshEvery: { full: 2, reduced: 3, minimal: 4 },
  // render target height = frame CSS height x renderer pixel ratio x this (by effect density), clamped to the px limits
  resolutionScale: { full: 1, reduced: 0.75, minimal: 0.5 },
  minTargetPx: 48,
  maxTargetPx: 360,
  // ------------------------------------------------------------ placement (CSS px of the view; see placeRearView)
  heightShare: 0.15,          // wanted frame height = this share of the view height ...
  minHeightPx: 64,            // ... the frame shrinks to this first on all slots ...
  // [C65 QA] ... then, where even that fits nowhere (phones, Defense panel, small HUD), down to this (coordinator
  // 2026-12-11); nothing fits even then = the frame is not shown (no picture, nothing covers the HUD)
  hideBelowHeightPx: 48,
  maxWidthShare: 0.32,        // ... and never wider than this share of the view width
  shrinkStep: 0.9,            // nothing fits: the frame shrinks by this factor per try (down to hideBelowHeightPx)
  // [C65 QA] touch circles of the control layout (computeControlLayout) the frame keeps clear of besides the HUD fit
  // boxes (fitHud has no box for the fire buttons nor the C60 service button): with touch shown only
  touchObstacles: ['fireLeft', 'fireRight', 'service', 'pause', 'centerTorso'],
  edgePx: 10,                 // distance from the view edge (max with the safe-area inset, like the HUD panels)
  gapPx: 8,                   // clear space kept to every HUD box / touch target
  centreKeepShare: 0.14,      // never in the middle: the frame stays out of the band w/2 +- this share of the width
  maxBottomShare: 0.5,        // the frame's bottom edge stays in the upper half of the view
  // band of the C59 alert strips / round-end banner (centred, top = max(HUD_ALERTS.topShare %, inset + topPx x t)):
  // half width and height in CSS px at HUD text scale 1
  alertsHalfPx: 200,
  alertsHeightPx: 96,
  // ------------------------------------------------------------ frame look (DOM)
  borderPx: 1.5,              // frame line (HUD colour: crosshair colour / the cockpit's glass glow)
  frameZIndex: 0,             // inside the HUD root (under the pause card / settings layers)
  labelFontPx: 10,            // "REAR" label, x the HUD text scale (never below it: HUD_SCALE floor applies via t)
  labelInsetPx: { x: 4, y: 2 },   // label offset from the frame's top-left corner
  fallbackColor: '#8fe6d6',   // frame colour until setColor (the default glass glow)
  // [C65 QA] the frame's DOM lies over the WebGL picture: dark only while there is no picture yet, then transparent
  waitBackground: 'rgba(0, 0, 0, 0.35)',
};
