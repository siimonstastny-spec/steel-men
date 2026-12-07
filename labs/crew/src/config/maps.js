// Big maps (block C28): planets (allowed cultures, light, sky, fog, ground palette), the procedural ground, the static map
// world (pieces of data/mapPieces.json, edge, backdrop, shadows) and the layout checks of dev/map-test.html.
// What a map holds is data (data/arenas/<id>.json + data/mapPieces.json); these are the code constants.
// Graphics quality switches (ground texture size, windows, backdrop density, building shadows): GRAPHICS.map
// (src/config/graphics.js). Re-exported by src/config.js: import from there.

/** Paths from the project root (MODEL_ROOT_URL) */
export const MAP_PATHS = {
  pieces: 'data/mapPieces.json',
  arenaDir: 'data/arenas/',      // data/arenas/<id>.json
};

/**
 * Surface recipe of the ground shader (MapGround): colorA / colorB = base colour and blotch colour (sRGB hex);
 * the rest are 0..1 strengths of the detail channels - blotch (colour -> colorB by stains), grain (fine tone),
 * pebbles (lighter stones), scratches (lighter lines), slabs (dark slab joints), slabTone (per-slab tone), cracks (dark
 * lines), stains (dark oil spots).
 */
const surface = (colorA, colorB, blotch, grain, pebbles, scratches, slabs, slabTone, cracks, stains, soil = null) =>
  Object.freeze({ colorA, colorB, blotch, grain, pebbles, scratches, slabs, slabTone, cracks, stains, soil });

/**
 * [C28b] Soil look of a loose surface (trodden earth / gravel; MapGround, soil texture of groundTextures.js), replacing the
 * surface's detail look by `amount` (0..1). Strengths 0..1: stones (lighter stones and pebbles, colour `stone`), grain
 * (fine tone), relief (fake relief, GRAPHICS.map.relief), wet (darker wet patches, colour `wet`), dust (lighter dusty
 * patches, colour `dust`), clods (mid-size lumps), rim (light edge of the stones). Colours sRGB hex.
 * Optional `extra` (asphalt): wear (lighter worn stripes, colour wearColor), cracks (dark wandering cracks), stonesB
 * (share of the larger stones of the second sample; default MAP_GROUND.soil.weightB).
 */
const soil = (amount, stones, grain, relief, wet, dust, clods, rim, stone, wetColor, dustColor,
  { wear = 0, wearColor = null, cracks = 0, stonesB = null } = {}) =>
  Object.freeze({ amount, stones, grain, relief, wet, dust, clods, rim, stone, wetColor, dustColor, wear, wearColor, cracks, stonesB });

/**
 * Planets: an arena names one (`planet`); only its cultures (+ 'neutral', + the arena's explicit `allowCultures`) may be
 * placed, cultures only by districts (docs/PLAN.md, maps). look = sky / fog / light (sunDir = direction towards the
 * sun, y up; windowEmit = glow of the lit windows of the atlas); ground = surfaces the arena's `ground` may name,
 * markings = colours of `ground.markings[].color`.
 * [C28b] sky = sky dome (src/view/MapSky.js): the horizon is look.background (= the fog colour, so distant buildings fade
 * into it), then `mid` up to `midHeight` (sine of the elevation), `zenith` at the top; sunGlow = additive glow around the
 * sun (glowPower / glowStrength: wide halo, discPower / discStrength: the disc); clouds (null = none) = seeded fbm on a
 * curved plane: scale (size), coverage (0..1 threshold, higher = fewer), softness, opacity, horizonFade (sine of the
 * elevation where they fade out), bend (flattening towards the horizon), lit / shade colours.
 */
const sky = (mid, zenith, midHeight, sunGlow, glowPower, glowStrength, discPower, discStrength, clouds) =>
  Object.freeze({ mid, zenith, midHeight, sunGlow, glowPower, glowStrength, discPower, discStrength, clouds });
const clouds = (scale, coverage, softness, opacity, horizonFade, bend, lit, shade) =>
  Object.freeze({ scale, coverage, softness, opacity, horizonFade, bend, lit, shade });

export const MAP_PLANETS = {
  earth: {
    cultures: ['earth', 'earth_colonial'],
    // late afternoon: low warm sun from the south-west, long shadows, hazy warm sky
    look: {
      background: 0xc4b8a4, fogNear: 160, fogFar: 650,
      hemiSky: 0xc9d4e2, hemiGround: 0x5c5248, hemiIntensity: 1.15,
      sunColor: 0xffd2a0, sunIntensity: 2.3, sunDir: { x: -0.62, y: 0.5, z: 0.6 },
      windowEmit: 0.9,
    },
    // late afternoon: blue sky over a warm haze at the horizon, warm glow around the low sun, light fair-weather clouds
    sky: sky(0x9db3c9, 0x4a78b0, 0.24, 0xffc58a, 5, 0.32, 1600, 2.2,
      clouds(2.2, 0.56, 0.22, 0.8, 0.1, 0.12, 0xfff0dc, 0x98a0ac)),
    ground: {
      surfaces: {
        concrete: surface(0x9d9a92, 0x878379, 0.6, 0.25, 0.05, 0.1, 0.85, 0.2, 0.7, 0.3),
        // worn asphalt: grit and small light stones in the binder, worn lighter stripes, a few wandering cracks; darker
        // and greyer than the gravel strips (C28b: soil look, the old detail look is fully replaced)
        asphalt: surface(0x4b4d50, 0x3d3f42, 0.5, 0.35, 0.15, 0.35, 0, 0, 0.45, 0.6,
          soil(1, 0.32, 0.55, 0.4, 0.45, 0.3, 0.3, 0.05, 0x77787a, 0x303234, 0x66645f,
            { wear: 0.45, wearColor: 0x5d5f61, cracks: 0.75, stonesB: 0.12 })),
        // trodden earth / gravel of the industrial edge (C28b: soil look)
        gravel: surface(0x8a7e6d, 0x6c6356, 0.7, 0.5, 0.9, 0, 0, 0, 0, 0.2,
          soil(1, 0.7, 0.4, 1, 0.5, 0.45, 0.55, 0.14, 0xa59b8b, 0x574e43, 0xb0a48e)),
      },
      markings: { line: 0xd8d3c2, yellow: 0xc9a13a },
    },
  },
  mars: {
    cultures: ['mars', 'mars_native'],
    look: {
      background: 0xc79a78, fogNear: 180, fogFar: 700,
      hemiSky: 0xe0c2a8, hemiGround: 0x6a4030, hemiIntensity: 1.1,
      sunColor: 0xffe1c0, sunIntensity: 2.1, sunDir: { x: 0.5, y: 0.62, z: -0.6 },
      windowEmit: 0.9,
    },
    // butterscotch dusty sky, bluish halo around the sun (as on Mars), thin high dust veils (C29 tunes)
    sky: sky(0xcfa585, 0x8f6f5e, 0.3, 0xb8cce4, 6, 0.3, 2000, 1.8,
      clouds(1.6, 0.66, 0.3, 0.35, 0.12, 0.15, 0xf0d8c0, 0xb08a70)),
    ground: {
      surfaces: {
        dust: surface(0xa45d3e, 0x8a4a31, 0.7, 0.45, 0.4, 0.05, 0, 0, 0.1, 0.15,
          soil(1, 0.55, 0.4, 0.8, 0.2, 0.5, 0.5, 0.12, 0xb87256, 0x7a3f2a, 0xc58060)),
        rock: surface(0x6e3d2c, 0x55301f, 0.6, 0.5, 0.7, 0.1, 0, 0, 0.5, 0.1),
        concrete: surface(0x9a8478, 0x84705f, 0.6, 0.25, 0.05, 0.1, 0.85, 0.2, 0.6, 0.3),
      },
      markings: { line: 0xe0cdb8, yellow: 0xd4a23a },
    },
  },
  mercury: {
    cultures: ['mercury', 'mercury_worker'],
    look: {
      background: 0x3a3c44, fogNear: 140, fogFar: 560,
      hemiSky: 0xb0b8d0, hemiGround: 0x2a2624, hemiIntensity: 1.0,
      sunColor: 0xfff4e6, sunIntensity: 2.8, sunDir: { x: 0.3, y: 0.42, z: 0.7 },
      windowEmit: 1.2,
    },
    // no atmosphere: dark sky over a grey dust haze, small hard sun, no clouds (C29 tunes)
    sky: sky(0x1e2028, 0x07080c, 0.18, 0xfff4e6, 40, 0.12, 3000, 3, null),
    ground: {
      surfaces: {
        basalt: surface(0x3b3936, 0x2c2a28, 0.6, 0.5, 0.5, 0.1, 0, 0, 0.7, 0.1),
        ash: surface(0x5a5652, 0x47433f, 0.7, 0.4, 0.3, 0, 0, 0, 0.2, 0.1,
          soil(1, 0.6, 0.4, 0.9, 0, 0.4, 0.45, 0.16, 0x6c6863, 0x3e3a37, 0x77736d)),
        concrete: surface(0x6f6d68, 0x5c5a55, 0.6, 0.25, 0.05, 0.1, 0.85, 0.2, 0.6, 0.3),
      },
      markings: { line: 0xc8c4b8, yellow: 0xe08a2a },
    },
  },
  venus: {
    cultures: ['venus'],
    look: {
      background: 0xb8a46a, fogNear: 120, fogFar: 480,
      hemiSky: 0xe6d49a, hemiGround: 0x5a4a28, hemiIntensity: 1.2,
      sunColor: 0xffe2a0, sunIntensity: 1.6, sunDir: { x: 0.1, y: 0.8, z: 0.4 },
      windowEmit: 1.0,
    },
    // thick yellow overcast: flat bright sky, wide diffuse sun glow, dense soft cloud layer (C29 tunes)
    sky: sky(0xc8b273, 0xa08c56, 0.35, 0xfff0b8, 3, 0.25, 600, 0.6,
      clouds(1.4, 0.38, 0.4, 0.55, 0.15, 0.2, 0xf2e2a8, 0xa89460)),
    ground: {
      surfaces: {
        sulfur: surface(0x9a8a5a, 0x7d6f45, 0.7, 0.45, 0.3, 0.05, 0, 0, 0.3, 0.2,
          soil(1, 0.5, 0.4, 0.8, 0.15, 0.5, 0.5, 0.12, 0xb0a070, 0x6a5c38, 0xbcae80)),
        rock: surface(0x6a5a3e, 0x54472f, 0.6, 0.5, 0.6, 0.1, 0, 0, 0.5, 0.1),
        concrete: surface(0x958c74, 0x7e765f, 0.6, 0.25, 0.05, 0.1, 0.85, 0.2, 0.6, 0.3),
      },
      markings: { line: 0xe2d8b8, yellow: 0xd8a83a },
    },
  },
};

/**
 * Procedural ground (src/view/assets/groundTextures.js + src/view/MapGround.js; after the terrain of the RTS). Two
 * seamless detail textures of shape values, generated once per size (GRAPHICS.map.groundTexture) and shared:
 *   detail1 (tile fineScale m): R grain, G pebbles, B blotches, A scratches
 *   detail2 (tile coarseScale m): R slab joints, G slab tone, B cracks, A stains
 * px values are for a 512 px texture and scale with the texture size. The surface mask (rects of the arena's `ground`)
 * is a small texture of maskTexelsPerM (GRAPHICS.map), blurred, its edges moved by noise in the shader.
 */
export const MAP_GROUND = {
  detail: {
    seed: 2807,
    fineScale: 8,              // m per detail1 tile
    coarseScale: 24,           // m per detail2 tile (slabs: slabCells x slabCells per tile = 6 m concrete slabs)
    macroScale: 190,           // m per tile of the macro variation (detail1 blotch sampled large, against tiling)
    macroStrength: 0.18,       // +- brightness share of the macro variation
    grain: { period: 8, octaves: 4 },
    blotch: { period: 3, octaves: 4, contrast: 0.2 },
    pebbles: { cells: 28, chance: 0.6, radius: [0.2, 0.48] },
    scratches: { count: 60, length: [0.04, 0.16], width: 1.3, strength: [0.4, 1] },   // length = share of the tile
    slabs: { cells: 4, splitChance: 0.3, jointWidth: 2.2, chip: 0.6, chipPeriod: 12 },  // jointWidth px
    cracks: { cells: 5, width: 2.2, warp: 0.06, warpPeriod: 6, presence: 0.48, presencePeriod: 3, fineStrength: 0.6 },
    stains: { count: 22, radius: [0.03, 0.08], strength: [0.5, 1] },                  // radius = share of the tile
  },
  // [C28b] soil texture (surfaces with a `soil` recipe): RGBA = R height, G stone tone (0 = no stone), B clods, A grain.
  // Sampled twice (tileA, and tileB turned by rotationDeg: bigger stones, no visible repeat); wet / dust patches from the
  // detail1 blotch / grain sampled at patchTile; detail (stones, grain, relief) calms down between fade[0] and fade[1] m
  // from the camera (no shimmer on the phone). Stones are splatted discs (no Worley cell borders), radius in metres of a
  // tileA tile; cells per tile must keep radius < tileA / cells.
  soil: {
    seed: 2833,
    tileA: 3.2,                // m per soil tile (small stones, grain)
    tileB: 7.9,                // m per tile of the second sample (larger stones, clods)
    rotationDeg: 37,
    weightB: 0.85,             // share of the second sample's stones / relief
    patchTile: 43,             // m per tile of the wet / dust patches
    wet: [0.6, 0.78],          // wet where the patch noise passes this smoothstep range
    dust: [0.6, 0.84],
    fade: [16, 110],           // m: full detail near, calm far
    farDetail: 0.35,           // share of the stone / grain contrast left far away
    relief: 2.6,               // slope gain of the fake relief (per texel height difference)
    rimGain: 5,                // light stone edge from the slope
    stones: [
      { cells: 40, chance: 0.55, radius: [0.012, 0.032], height: [0.45, 0.85] },
      { cells: 15, chance: 0.42, radius: [0.04, 0.085], height: [0.7, 1] },
    ],
    wobble: 0.22,              // irregular stone outline (share of the radius)
    clods: { period: 8, octaves: 4 },
    grain: { period: 64, octaves: 3 },
    height: { clods: 0.32, grain: 0.1, stones: 0.62 },   // mix of the height channel
    // worn stripes (recipes with `wear`): detail1 blotch stretched long x short m, along x or z by the macro noise
    wear: { long: 70, short: 2.6, range: [0.55, 0.8] },
    // cracks texture (recipes with `cracks`): wandering lines (no cell network) on a turned tile, only where the macro
    // noise passes crackPresence; px values for referenceSize, length = share of the tile, branches = mean per crack
    crackTile: 23,
    crackLowResFade: 2,        // cracks fade on small textures (min(1, size / referenceSize x this)): fat lines there
    crackRotationDeg: 23,
    crackPresence: [0.45, 0.62],
    cracks: { seed: 2851, count: 9, length: [0.12, 0.4], width: 1.1, wander: 0.5, branches: 1.3, strength: [0.55, 1] },
  },
  referenceSize: 512,          // texture size the px values above are written for
  mask: { padding: 12, blurPasses: 2, edgeNoise: 0.35, edgeSoftness: 0.12 },   // padding m around the rects (base)
  markings: { lift: 0.04, polygonOffsetFactor: -1, polygonOffsetUnits: -4 },
  defaultMargin: 300,          // ground beyond the walls when the arena's ground has no margin (m)
  maxOverlaySurfaces: 3,       // surfaces besides the base the shader mixes (mask channels R, G, B)
  defaultMarkingSurface: 'asphalt',
};

/**
 * Static map world (src/view/assets/MapWorld.js, MapPieceWorld.js): edge, shadows of the sun (static shadow map, drawn
 * once after the build: buildings never move), sun placement.
 */
export const MAP_WORLD = {
  sunDistance: 800,            // the sun light sits this far from the map centre along MAP_PLANETS look.sunDir
  shadow: {
    margin: 30,                // the shadow camera covers the arena + this (m) on every side ...
    maxHeight: 100,            // ... up to this height
    near: 1,
    far: 1700,
    bias: -0.0004,
    normalBias: 0.6,
  },
  edgeFlush: 0,                // inner face of the edge wall tiles this far outside the arena border (m)
};

/**
 * [C36] Sides and corners of the arena edge (MapPieceWorld.edgePlacements; arena `edge.sides.<side>`, `edge.corners`):
 * per side the quarter-turn rotation of its tiles (local +z towards the arena centre) and the outward normal; per corner
 * the signs of its x / z. The order is the order of the placements (District 7's edge must not change).
 */
export const MAP_EDGE = Object.freeze({
  sides: Object.freeze([
    Object.freeze({ id: 'north', rot: 0, nx: 0, nz: -1 }),
    Object.freeze({ id: 'south', rot: 180, nx: 0, nz: 1 }),
    Object.freeze({ id: 'east', rot: 270, nx: 1, nz: 0 }),
    Object.freeze({ id: 'west', rot: 90, nx: -1, nz: 0 }),
  ]),
  corners: Object.freeze([
    Object.freeze({ id: 'nw', sx: -1, sz: -1 }),
    Object.freeze({ id: 'ne', sx: 1, sz: -1 }),
    Object.freeze({ id: 'se', sx: 1, sz: 1 }),
    Object.freeze({ id: 'sw', sx: -1, sz: 1 }),
  ]),
});

/**
 * [C28b] Sky dome of a big map (src/view/MapSky.js; colours per planet: MAP_PLANETS.<planet>.sky). A sphere drawn first
 * (renderOrder), without depth test / write, rotated with the camera but never moved (no parallax), no fog.
 */
export const MAP_SKY = {
  radius: 100,                 // m (inside the camera's far plane, outside its near plane)
  widthSegments: 32,
  heightSegments: 16,
  renderOrder: -1000,          // before everything else (MonstersView uses -1)
  cloudOctaves: 5,
  seed: 4127,                  // cloud pattern
  seedSpread: 97,              // offset range of the cloud pattern derived from the seed
};

/** Layout checks (dev/map-test.html; the proposal's rules) */
export const MAP_TEST = {
  obstacleTolerance: 0.5,      // arena obstacles vs the pieces' boxes (m)
  boundsTolerance: 0.5,        // catalog bounds vs the loaded GLB (m)
  passageMin: 11,              // free gap between two 'building' pieces (m)
  sight: { samples: 6, margin: 5, minHeight: 10 },   // zone-to-zone sight: n x n points, zone margin, blocking height
};
