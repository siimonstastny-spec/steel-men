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
const surface = (colorA, colorB, blotch, grain, pebbles, scratches, slabs, slabTone, cracks, stains) =>
  Object.freeze({ colorA, colorB, blotch, grain, pebbles, scratches, slabs, slabTone, cracks, stains });

/**
 * Planets: an arena names one (`planet`); only its cultures (+ 'neutral', + the arena's explicit `allowCultures`) may be
 * placed, cultures only by districts (docs/PLAN.md, maps). look = sky / fog / light (sunDir = direction towards the
 * sun, y up; windowEmit = glow of the lit windows of the atlas); ground = surfaces the arena's `ground` may name,
 * markings = colours of `ground.markings[].color`.
 */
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
    ground: {
      surfaces: {
        concrete: surface(0x9d9a92, 0x878379, 0.6, 0.25, 0.05, 0.1, 0.85, 0.2, 0.7, 0.3),
        asphalt: surface(0x4b4d50, 0x3d3f42, 0.5, 0.35, 0.15, 0.35, 0, 0, 0.45, 0.6),
        gravel: surface(0x8c8171, 0x6e665a, 0.7, 0.5, 0.9, 0, 0, 0, 0, 0.2),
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
    ground: {
      surfaces: {
        dust: surface(0xa45d3e, 0x8a4a31, 0.7, 0.45, 0.4, 0.05, 0, 0, 0.1, 0.15),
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
    ground: {
      surfaces: {
        basalt: surface(0x3b3936, 0x2c2a28, 0.6, 0.5, 0.5, 0.1, 0, 0, 0.7, 0.1),
        ash: surface(0x5a5652, 0x47433f, 0.7, 0.4, 0.3, 0, 0, 0, 0.2, 0.1),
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
    ground: {
      surfaces: {
        sulfur: surface(0x9a8a5a, 0x7d6f45, 0.7, 0.45, 0.3, 0.05, 0, 0, 0.3, 0.2),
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

/** Layout checks (dev/map-test.html; the proposal's rules) */
export const MAP_TEST = {
  obstacleTolerance: 0.5,      // arena obstacles vs the pieces' boxes (m)
  boundsTolerance: 0.5,        // catalog bounds vs the loaded GLB (m)
  passageMin: 11,              // free gap between two 'building' pieces (m)
  sight: { samples: 6, margin: 5, minHeight: 10 },   // zone-to-zone sight: n x n points, zone margin, blocking height
};
