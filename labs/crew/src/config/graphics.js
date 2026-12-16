// Graphics quality presets and automatic-graphics constants (src/core/Graphics.js, GraphicsAuto.js, Profile.js).
// Copied from the RTS config and cut down to what Crew uses (no buildings, no graphics benchmark yet).
// Graphics are fine-tuned at the end of the project (docs/PLAN.md): only the machinery lives here now.

/** Version of the saved graphics settings (settings.graphics.version) */
const GRAPHICS_VERSION = 1;

/** Advanced options of the Full preset (the shipped default of settings.graphics.advanced) */
const GRAPHICS_FULL = {
  pixelRatioCap: 2, pixelRatioScale: 1, shadows: true, shadowMapSize: 2048, shadowType: 'PCFSoftShadowMap',
  // render resolution cap (a monitor resolution), FPS cap (0 = Unlimited), MSAA, effect density
  maxRenderResolution: '3840x2160', fpsCap: 0, dynamicResolution: false, antialias: true, effectDensity: 'full',
};

export const GRAPHICS = {
  qualities: ['full', 'medium', 'reduced'],
  presets: {
    full: { ...GRAPHICS_FULL },
    medium: {
      pixelRatioCap: 1.5, pixelRatioScale: 0.8, shadows: true, shadowMapSize: 1024, shadowType: 'PCFShadowMap',
      maxRenderResolution: '2560x1440', fpsCap: 0, dynamicResolution: false, antialias: true, effectDensity: 'reduced',
    },
    reduced: {
      pixelRatioCap: 1, pixelRatioScale: 0.6, shadows: true, shadowMapSize: 512, shadowType: 'BasicShadowMap',
      maxRenderResolution: '1920x1080', fpsCap: 0, dynamicResolution: false, antialias: false, effectDensity: 'minimal',
    },
  },
  settingsVersion: GRAPHICS_VERSION,
  minPixelRatio: 0.4,             // floor of the scale / cap result (pixelRatioScale x device ratio)
  // Final pixel ratio = min(scale / cap result, sqrt(cap pixels / CSS area)), never below absoluteMinPixelRatio
  renderResolutions: { '3840x2160': [3840, 2160], '2560x1440': [2560, 1440], '1920x1080': [1920, 1080], '1280x720': [1280, 720] },
  pixelsPerMpx: 1e6,              // only for the antialiasAuto.maxMpx comparison
  absoluteMinPixelRatio: 0.25,
  // MSAA is switched off by itself when the render buffer is already dense / large (WebGL decides antialiasing at context creation)
  antialiasAuto: { maxPixelRatio: 1.5, maxMpx: 6 },
  powerPreference: 'high-performance',
  // FPS cap (frame gate): a frame may come this early and still be drawn (rAF timestamps jitter)
  frameGate: { toleranceMs: 2, msPerSecond: 1000 },
  // Multiplier of effect counts (particles, debris, smoke...) per effectDensity choice
  effectDensityScale: { full: 1, reduced: 0.5, minimal: 0.2 },
  // [C25] Defense mode per effectDensity choice: lodDistance = monster detail parts (spikes, claws, teeth) only closer
  // than this (m); ballDetail = icosahedron detail of round parts (read when the view is built); blobShadows = dark disc
  // under every monster; smokePerSec = smoke puffs of a badly damaged building (x its damage share)
  defense: {
    full: { lodDistance: 110, ballDetail: 1, blobShadows: true, smokePerSec: 6 },
    reduced: { lodDistance: 70, ballDetail: 1, blobShadows: true, smokePerSec: 3 },
    minimal: { lodDistance: 40, ballDetail: 0, blobShadows: false, smokePerSec: 1.5 },
  },
  // [C28] Big maps per effectDensity choice (read when the arena is built; windows also live): groundTexture = px side of the
  // two procedural ground detail textures; maskTexelsPerM = surface mask resolution; windows = lit windows of the
  // buildings (atlas emission); glow = small glowing parts (lamps); backdropDetail = backdrop pieces up to this `detail`
  // (1 = always); shadows = the sun casts building shadows (also needs advanced.shadows); anisotropy of the atlases / ground
  map: {
    // [C28b] relief = fake relief of the soil surfaces (normal from the soil height texture), skyClouds = clouds of the sky dome
    // [C52] skyStars = star layers of a space sky (MAP_SETTINGS sky.kind 'space'; 0..MAP_SKY.space.maxStarLayers, layer 0 =
    // the few bright stars); the procedural rocks of an asteroid follow backdropDetail (MAP_ROCKS.share)
    // [C106] water = detail tier of the water around an island (MAP_WATER, src/view/WaterView.js): 0 flat colours + tone
    // ripple, 1 + ripple normals / sun glint, 2 + vertex swell / broken foam
    full: { groundTexture: 512, maskTexelsPerM: 1, windows: true, glow: true, backdropDetail: 3, shadows: true, anisotropy: 4,
      relief: true, skyClouds: true, skyStars: 2, water: 2 },
    reduced: { groundTexture: 256, maskTexelsPerM: 0.5, windows: true, glow: true, backdropDetail: 2, shadows: false, anisotropy: 2,
      relief: true, skyClouds: true, skyStars: 2, water: 1 },
    minimal: { groundTexture: 128, maskTexelsPerM: 0.5, windows: false, glow: false, backdropDetail: 1, shadows: false, anisotropy: 1,
      relief: false, skyClouds: false, skyStars: 1, water: 0 },
  },
  // [C57] Mech animation per effectDensity choice ([C121] src/anim/v2/MechAnimatorV2.js via MechsView): farEvery / offscreenEvery = a far
  // (ANIM_VIEW.farDistance) / off-screen mech recomputes its pose every N-th frame (1 = every frame; the time still runs);
  // farLean = far mechs lean the torso with the attack clips. Arms always come up and attack (it is game information, C13).
  // [C121] as RTS ANIM_V2.thin after v52: every frame up to farDistance (m from the camera / own mech), thinner only beyond
  // it (an off-screen mech beyond it: offscreenEvery); legIk = leg retarget IK within ANIM_VIEW.farDistance (else rig legs)
  anim: {
    full: { farDistance: 160, farEvery: 2, offscreenEvery: 4, farLean: true, legIk: true },
    reduced: { farDistance: 110, farEvery: 2, offscreenEvery: 6, farLean: true, legIk: true },
    minimal: { farDistance: 70, farEvery: 3, offscreenEvery: 10, farLean: false, legIk: false },
  },
  // [C88] Weapon effects per effectDensity choice (Graphics.weaponFxTier()): 'glb' = projectiles, muzzle flashes and
  // impacts from the RTS GLB models (src/view/fx/**, limits WEAPON_FX / WEAPON_FX_CLIPS of src/config/weaponFx.js);
  // 'simple' = the boxes and sparks of before (the GLB files are not loaded at all)
  weaponFx: { full: 'glb', reduced: 'glb', minimal: 'simple' },
  // Device class from the WebGL renderer name (regex sources joined by '|', case insensitive; first class in `order` that matches wins)
  deviceClasses: {
    order: ['software', 'discrete', 'integrated'],
    unknown: 'unknown',
    patterns: {
      software: ['swiftshader', 'llvmpipe', 'softpipe', 'software', 'microsoft basic render'],
      discrete: ['nvidia', 'geforce', 'rtx', 'gtx', 'quadro', 'radeon rx (?!vega\\s*(3|6|7|8|10|11)\\b)', 'radeon pro', 'arc\\s*[ab]\\d{3}'],
      integrated: ['intel', 'uhd', 'iris', 'hd graphics', 'vega\\s*(3|6|7|8|10|11)\\b', 'radeon\\(tm\\) graphics', 'radeon\\s+\\d{3}m',
        'apple', 'adreno', 'mali', 'powervr', 'videocore'],
    },
  },
  // Preset picked from the device on the first run; a mobile device takes `mobile` whatever its GPU is
  autoPreset: { software: 'reduced', integrated: 'medium', discrete: 'full', unknown: 'full', mobile: 'reduced' },
  // Dynamic resolution regulator (GraphicsAuto.js; an Advanced option, off in every preset). Same meaning as in the RTS.
  dynamicResolution: {
    targetFps: 60,
    steps: [1, 0.85, 0.7, 0.55],
    slowFactor: 1.2, fastFactor: 1.1, smoothing: 0.08, fastSmoothing: 0.02, slowSeconds: 2.5, upSeconds: 20,
    trialFailSeconds: 45, upResetSeconds: 900, upBackoff: 2, upMaxSeconds: 600,
    maxFrameMs: 250, loadGapMs: 2000, graceSeconds: 6,
    stepCheckSeconds: 5, minGain: 0.08, ineffectiveBackoffSeconds: 300, ineffectiveBackoffGrow: 2, ineffectiveMaxSeconds: 1800,
    verdictSamples: 60,
  },
  customQuality: 'custom',  // quality id shown when the advanced options match no preset (not selectable)
  // Advanced options (Settings -> Graphics -> Advanced). Order = display order; `values` = allowed choices (select box),
  // type 'boolean' = checkbox. i18n: settings.graphics.adv.<key>, choice labels settings.graphics.adv.<key>.<value>.
  advanced: {
    pixelRatioScale: { values: [1, 0.8, 0.6, 0.5, 0.4], percent: true },   // render resolution scale (x device pixel ratio)
    pixelRatioCap: { values: [2, 1.5, 1] },                                // max device pixel ratio used
    shadows: { type: 'boolean' },
    shadowMapSize: { values: [2048, 1024, 512] },
    shadowType: { values: ['PCFSoftShadowMap', 'PCFShadowMap', 'BasicShadowMap'] },
    maxRenderResolution: { values: ['3840x2160', '2560x1440', '1920x1080', '1280x720'] },
    fpsCap: { values: [0, 30, 60, 120] },                                  // 0 = Unlimited (the default)
    dynamicResolution: { type: 'boolean' },
    antialias: { type: 'boolean', reload: true },                          // reload: takes effect when a renderer is created
    effectDensity: { values: ['full', 'reduced', 'minimal'] },
  },
};
