// Big maps (block C28): planets (allowed cultures, light, sky, fog, ground palette), the procedural ground, the static map
// world (pieces of data/mapPieces.json, edge, backdrop, shadows) and the layout checks of dev/map-test.html.
// What a map holds is data (data/arenas/<id>.json + data/mapPieces.json); these are the code constants.
// Graphics quality switches (ground texture size, windows, backdrop density, building shadows): GRAPHICS.map
// (src/config/graphics.js). Re-exported by src/config.js: import from there.

/** Paths from the project root (MODEL_ROOT_URL) */
export const MAP_PATHS = {
  pieces: 'data/mapPieces.json',
  shapes: 'data/mapPieceShapes.json',   // [C138] collision shapes generated from the GLBs (tools/buildings/gen-shapes.ps1)
  arenaDir: 'data/arenas/',      // data/arenas/<id>.json
};

/** [C138] Model collision of the map pieces (src/sim/mapShapes.js; plain constants, imported by the simulation) */
export const MAP_COLLISION = Object.freeze({
  digits: 2,                     // composed world shapes are rounded to this many decimals (m; stable data fingerprint)
});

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
    // [C49] Red Mine (approved plan docs/maps/red-mine-proposal.html): low sun from the north-east (elevation ~28 deg:
    // long shadows across the mine), warm dusty sky light, fog from 180 m (fog by graphics level = open question C49)
    look: {
      background: 0xc79a78, fogNear: 180, fogFar: 700,
      hemiSky: 0xe0c2a8, hemiGround: 0x6a4030, hemiIntensity: 1.1,
      sunColor: 0xffdcb8, sunIntensity: 2.2, sunDir: { x: 0.55, y: 0.45, z: -0.62 },
      windowEmit: 0.9,
    },
    // butterscotch dusty sky, bluish halo around the sun (as on Mars), thin high dust veils; [C49] lighter zenith (the
    // dust lights the whole sky), the horizon stays look.background (= fog colour)
    sky: sky(0xd2a888, 0xa47e66, 0.3, 0xb8cce4, 6, 0.32, 2000, 1.8,
      clouds(1.6, 0.66, 0.3, 0.35, 0.12, 0.15, 0xf0d8c0, 0xb08a70)),
    ground: {
      surfaces: {
        dust: surface(0xa45d3e, 0x8a4a31, 0.7, 0.45, 0.4, 0.05, 0, 0, 0.1, 0.15,
          soil(1, 0.55, 0.4, 0.8, 0.2, 0.5, 0.5, 0.12, 0xb87256, 0x7a3f2a, 0xc58060)),
        // darker rock plates and the driven tracks between the districts: no slab joints, wandering cracks
        rock: surface(0x6e3d2c, 0x55301f, 0.6, 0.5, 0.7, 0.1, 0, 0, 0.6, 0.1),
        concrete: surface(0x9a8478, 0x84705f, 0.6, 0.25, 0.05, 0.1, 0.85, 0.2, 0.6, 0.3),
        // [C49] fields of the clan greenhouse farms: darker tilled red-brown soil, many clods, few stones, damp patches
        field: surface(0x7a3e2a, 0x5e2e1f, 0.6, 0.5, 0.1, 0.05, 0, 0, 0, 0.1,
          soil(1, 0.15, 0.5, 1, 0.45, 0.2, 0.85, 0.06, 0x9a5a40, 0x4a2418, 0xa86a4c)),
      },
      markings: { line: 0xe0cdb8, yellow: 0xd4a23a },
    },
  },
  mercury: {
    cultures: ['mercury', 'mercury_worker'],
    // [C51] The Node (block C51, approved plan docs/maps/node-proposal.html): no atmosphere - a hard white sun low in the
    // south-east (elevation ~19 deg: long sharp shadows of the Node walls), weak sky light (dark shadow sides), only a
    // thin grey dust haze as fog so the giant ring of the backdrop (220-290 m out) stays visible; lit windows brighter
    look: {
      background: 0x4c4c52, fogNear: 170, fogFar: 680,
      hemiSky: 0x9aa2b8, hemiGround: 0x3a3531, hemiIntensity: 0.8,
      sunColor: 0xfff7ec, sunIntensity: 3.2, sunDir: { x: 0.62, y: 0.3, z: 0.62 },
      windowEmit: 1.4,
    },
    // [C51] no atmosphere: near-black sky over a low grey dust haze at the horizon (= look.background), a small sharp sun
    // disc (discPower 6000: ~0.9 deg radius) with only a tight halo, no clouds
    sky: sky(0x181a20, 0x030406, 0.1, 0xfff7ec, 60, 0.1, 6000, 4, null),
    ground: {
      surfaces: {
        // [C51] dark basalt plain with sharp rubble (soil look, no wet patches: there is no water on Mercury)
        basalt: surface(0x3a3835, 0x2b2927, 0.6, 0.5, 0.5, 0.1, 0, 0, 0.6, 0.1,
          soil(0.85, 0.65, 0.45, 1, 0, 0.25, 0.55, 0.18, 0x5a5652, 0x26231f, 0x4d4945)),
        // [C51] fine grey ash of the worker quarter: fewer stones, more dusty patches
        ash: surface(0x5a5652, 0x47433f, 0.7, 0.4, 0.3, 0, 0, 0, 0.2, 0.1,
          soil(1, 0.4, 0.45, 0.8, 0, 0.6, 0.4, 0.12, 0x6c6863, 0x3e3a37, 0x7a766f)),
        concrete: surface(0x6f6d68, 0x5c5a55, 0.6, 0.25, 0.05, 0.1, 0.85, 0.2, 0.6, 0.3),
      },
      markings: { line: 0xc8c4b8, yellow: 0xe08a2a },
    },
  },
  venus: {
    cultures: ['venus'],
    // [C50] Under the Veil (user's decision 2026-12-08: denser fog): the fog starts close and the far side of the map and
    // the backdrop fade out, but a mech 150-200 m away stays readable (linear fog: ~25 % at 150 m, ~40 % at 200 m);
    // diffuse light (weak sun nearly overhead, strong sky light), soft shadows, lit windows and the plasma core brighter
    look: {
      background: 0xb4a066, fogNear: 70, fogFar: 400,
      hemiSky: 0xeadaa2, hemiGround: 0x5e4e2c, hemiIntensity: 1.5,
      sunColor: 0xffe6b0, sunIntensity: 1.15, sunDir: { x: -0.2, y: 0.9, z: 0.3 },
      windowEmit: 1.5,
    },
    // thick yellow overcast (C50): sky nearly flat, the sun only a wide soft bright patch (no disc), a dense cloud layer
    // over almost the whole sky with darker thick parts, down close to the horizon
    sky: sky(0xc0aa6a, 0xa89258, 0.4, 0xfff0c0, 2.5, 0.3, 200, 0.2,
      clouds(1.2, 0.22, 0.45, 0.85, 0.08, 0.2, 0xf0dfa4, 0x9a8650)),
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
 * [C52] Space sky (sky.kind 'space', src/view/MapSky.js): no atmosphere - the gradient is only a faint dark band at the
 * horizon, a small sharp sun without a wide halo, no clouds, plus
 *   stars: layers of seeded stars on a cube-face grid (cells per cube face, chance of a star per cell, radius in cells,
 *     brightness [min, max]); GRAPHICS.map.skyStars = how many layers are drawn (layer 0 = the few bright stars);
 *     tint = colour range of the stars [warm, cool]; horizonFade = sine of the elevation where they fade in;
 *   planet: a disc in the sky - dir = direction of its centre (y up), radius = angular radius (rad), tilt = turn of its
 *     north around dir (rad); plains / maria / cap = colours of the bright plains, dark maria and the polar cap;
 *     mariaScale / mariaAmount = size and share of the maria; capStart = disc height (-1..1 along its north) where the
 *     cap starts; limb = darkening exponent towards the edge; terminator = softness of the day / night border; night =
 *     brightness of its night side (it still hides the stars); light = brightness of its lit side; rim / rimStrength /
 *     rimColor = thin lit haze just outside the disc (width in disc radii).
 */
const spaceSky = (mid, zenith, midHeight, sunGlow, glowPower, glowStrength, discPower, discStrength, stars, planet) =>
  Object.freeze({ ...sky(mid, zenith, midHeight, sunGlow, glowPower, glowStrength, discPower, discStrength, null),
    kind: 'space', stars, planet });
const starLayer = (cells, chance, radius, brightness) => Object.freeze({ cells, chance, radius, brightness });

/**
 * [C52] Map settings independent of the planet (arena `setting`, e.g. "asteroid"; used by C52 Anchorage, open for C53):
 * the arena keeps its `planet` (allowed cultures, district check unchanged), its LOOK comes from MAP_SETTINGS[setting]
 * where given, else from the planet (resolveMapEnvironment in src/view/assets/mapLayout.js; an arena without `setting`
 * looks as before):
 *   look = merged key by key over the planet's look; sky = replaces the planet's sky (a `kind: 'space'` sky above);
 *   ground.surfaces / ground.markings = merged over the planet's (the arena's ground may name both);
 *   ground.curve = curved horizon of the ground (src/view/MapGround.js): flat up to `start` m from the centre on x and z,
 *     beyond it the ground drops by d^2 / (2 radius) (d = distance past `start`; groundDrop() in mapLayout.js);
 *   rocks = colours of the procedural rocks (src/view/assets/MapRocks.js, arena `rocks`): base, dark, light (vertex tones).
 */
export const MAP_SETTINGS = {
  asteroid: {
    // [C52] Anchorage (approved plan docs/maps/anchorage-proposal.html): a small mining asteroid of Mars, no atmosphere -
    // hard warm-white sun from the south-west (elevation ~25 deg: long sharp shadows), weak cold sky light (dark shadow
    // sides), almost no fog (its colour = the sky's horizon, so the backdrop and the rock horizon stay sharp instead of
    // fading into grey); lit windows brighter
    look: {
      background: 0x0b0c12, fogNear: 420, fogFar: 2600,
      hemiSky: 0x8a8f9e, hemiGround: 0x3a302a, hemiIntensity: 0.55,
      sunColor: 0xfff4e6, sunIntensity: 3.0, sunDir: { x: -0.55, y: 0.42, z: 0.72 },
      windowEmit: 1.3,
    },
    // black sky with a faint dark band at the horizon, sharp small sun (discPower 9000: ~0.7 deg radius), stars, Mars
    // high in the north-east (opposite the sun: a gibbous, mostly lit disc, ~16 deg wide as from Deimos)
    sky: spaceSky(0x05060a, 0x010103, 0.08, 0xfff6e8, 80, 0.08, 9000, 6,
      Object.freeze({
        layers: Object.freeze([starLayer(24, 0.45, 0.06, [1.2, 3]), starLayer(80, 0.55, 0.08, [0.18, 0.7])]),
        tint: Object.freeze([0xffe2c4, 0xc8d8ff]),
        horizonFade: 0.06,
      }),
      Object.freeze({
        dir: Object.freeze({ x: 0.45, y: 0.33, z: -0.83 }), radius: 0.14, tilt: 0.35,
        plains: 0xc0683c, maria: 0x6e3422, cap: 0xf2ece4,
        mariaScale: 3.2, mariaAmount: 0.65, capStart: 0.74,
        limb: 0.45, terminator: 0.12, night: 0.015, light: 1.6,
        rim: 0.04, rimStrength: 0.35, rimColor: 0xe8b090,
      })),
    ground: {
      surfaces: {
        // grey-brown regolith with a red tinge of Mars, sharp stones, dusty patches, no wet patches (no water)
        regolith: surface(0x6f625a, 0x574b44, 0.7, 0.5, 0.5, 0.05, 0, 0, 0.3, 0.05,
          soil(1, 0.7, 0.45, 1, 0, 0.35, 0.55, 0.16, 0x8a7d72, 0x3f3530, 0x857467)),
        // concrete landing pad / shipyard slabs
        pad: surface(0x8c8a86, 0x787571, 0.5, 0.25, 0.05, 0.15, 0.85, 0.2, 0.5, 0.25),
        // pale dirty ice around the ice drills
        ice: surface(0xb9c3c8, 0x98a6ae, 0.6, 0.35, 0.2, 0.25, 0, 0, 0.35, 0,
          soil(0.7, 0.35, 0.35, 0.6, 0, 0.5, 0.3, 0.1, 0xdfe6ea, 0x8896a0, 0xd0d8dc)),
        // the rifts: near-black depth (the collision is the arena's `rifts` boxes)
        rift: surface(0x141210, 0x0a0908, 0.4, 0.3, 0.1, 0, 0, 0, 0.2, 0,
          soil(0.6, 0.3, 0.3, 0.4, 0, 0, 0.3, 0.05, 0x2c2622, 0x080706, 0x1a1715)),
      },
      markings: { line: 0xd8d4c8, yellow: 0xd9a032 },
      curve: Object.freeze({ start: 250, radius: 1100 }),
    },
    rocks: Object.freeze({ base: 0x6a5d55, dark: 0x40362f, light: 0x8c7d71 }),
  },
  bunker: {
    // [C53] Šachta 9 (approved plan docs/maps/vault-proposal.html): underground under a rock ceiling (arena `ceiling`,
    // `grid`; walls and ceiling = BunkerShell, MAP_BUNKER) - no sky, no sun, no sun shadows (MapWorld skips them for an
    // arena with a ceiling); the light is the emissive strips of the shell + the hemisphere light: warm from above (the
    // floor), dimmer warm from below (hemiGround lights the downward-facing ceiling); black background, the fog fades
    // the far end of the long corridors into black
    look: {
      background: 0x000000, fogNear: 35, fogFar: 200,
      hemiSky: 0xc8bba6, hemiGround: 0x6e665c, hemiIntensity: 1.6,
      sunColor: 0x000000, sunIntensity: 0, sunDir: { x: 0, y: 1, z: 0 },
      windowEmit: 1.6,
    },
    sky: null,   // no dome: the black background (= fog colour) behind the ceiling
    ground: {
      surfaces: {
        // dark steel floor plates of the central hall: plate joints (slabs), per-plate tone, scratches, oil stains
        // (concrete and ash of the rooms / corridors come from MAP_PLANETS.mercury)
        plates: surface(0x5a5c5c, 0x474948, 0.35, 0.2, 0, 0.45, 0.9, 0.35, 0.15, 0.4),
      },
    },
  },
  acid_sea: {
    // [C106] Isle (Monster Hunter, approved plan docs/maps/isle-proposal.html; user 2026-12-13: "Venuše s kyselým
    // oceánem"): Venus under its yellow overcast, but a yellow-green acid haze over the open sea - the fog (= horizon)
    // takes the sea's colour so the water fades into it without a seam; the fog starts later than in the city (Under
    // the Veil) so a monster is seen rising ~170 m away. The water itself: MAP_WATER.
    look: {
      background: 0xa9a666, fogNear: 110, fogFar: 560,
      hemiSky: 0xe6dca0, hemiGround: 0x5a5430, hemiIntensity: 1.45,
    },
    sky: sky(0xb4ab68, 0x9c8c50, 0.4, 0xfff0c0, 2.5, 0.3, 200, 0.2,
      clouds(1.2, 0.26, 0.45, 0.8, 0.08, 0.2, 0xf0e2a2, 0x948650)),
    ground: {
      surfaces: {
        // pale sulfur sand of the island (dunes only as the soil's fake relief; the beach ring is MAP_WATER)
        sand: surface(0xb8a66e, 0x9a8a58, 0.6, 0.45, 0.2, 0.05, 0, 0, 0.15, 0.1,
          soil(1, 0.35, 0.5, 0.9, 0.3, 0.6, 0.4, 0.1, 0xcab884, 0x6e6238, 0xd2c494)),
      },
    },
  },
};

/**
 * [C106] Water around a round island (src/view/WaterView.js; arena `shape: "circle"` + `water` - the radii come from the
 * arena data, everything visual from here). ONE ring mesh from the beach to the horizon, one shared ShaderMaterial (no
 * texture), transparent over the ground (the bottom shows through the shallows), fog like the rest of the map.
 * Beach: the ring starts `beach` m inside shoreRadius at `beachLift` and rises to `level` at the shore (a wet sand
 * slope); from the shore the surface lies at `level` (m over the simulation's ground y 0: the wading mech's feet are
 * under it). Colours by the distance from the centre: sand -> shallow (shoreRadius) -> deep (from deepRadius, darker with
 * the distance), foam lines at the shore and at the deep edge (where the mechs must stop). GRAPHICS.map.water = detail
 * tier 0..2 (src/config/graphics.js): 0 flat colours + a slow tone ripple, 1 + ripple normals with the sun glint,
 * 2 + vertex swell and broken foam. Times in s, lengths in m.
 */
export const MAP_WATER = Object.freeze({
  level: 0.8,                  // water surface over the ground (m): ankles / knees of a 10 m mech
  beach: 12,                   // wet sand band inside shoreRadius (m)
  beachLift: 0.04,             // y of the ring's inner edge (just over the ground: no z-fighting with it)
  outerRadius: 950,            // m (inside the arena camera's far plane, ARENA_VIEW cameraFar 1000)
  // radii of the ring's vertex circles relative to the arena data: inner = shoreRadius - beach, then these offsets
  // from shoreRadius / deepRadius (more rings where the colour changes), then the far rings (absolute m)
  shoreRings: Object.freeze([-6, 0, 3, 8]),
  deepRings: Object.freeze([-8, -3, 0, 3, 10, 30]),
  farRings: Object.freeze([320, 520, 950]),
  angularSegments: Object.freeze([64, 96, 128]),   // per detail tier 0, 1, 2
  renderOrder: 2,              // after the opaque world (mechs wade through it)
  colors: Object.freeze({
    sand: 0xc9b67e, wetSand: 0x8c7d4c,
    shallow: 0xa8b94e, deep: 0x4a5a20, far: 0x34401a,
    foam: 0xf2ecb0, glint: 0xfff2c4,
  }),
  alpha: Object.freeze({ beach: 0.9, shallow: 0.55, deep: 0.9, far: 1 }),
  beachFade: 4,                // m: the sand band fades in from the ring's inner edge (blends into the island's ground)
  // m: shallow -> deep colour across the deep edge. [C134] 60 (was 6): a slow gradient centred on the middle of the
  // irregular edge's band (WaterView wDeep), so the colour does not show where the mechs must stop (user 2026-12-15)
  deepBlend: 60,
  farBlend: 160,               // m beyond deepRadius where the deep colour reaches `far`
  opaqueFrom: 24,              // m beyond deepRadius from where the water is fully opaque (hides the ground's end)
  // [C134] deepWidth 0 (was 2.2): no foam line at the deep edge (user 2026-12-15: the deep water is not marked)
  foam: Object.freeze({ shoreWidth: 2.6, deepWidth: 0, strength: 0.75, pulse: 0.25, pulseSpeed: 0.7 }),
  ripple: Object.freeze({ scale: 0.11, speed: 0.35, tone: 0.06 }),       // tier 0: tone ripple (1 / m, rad / s, share)
  normal: Object.freeze({ scale: 0.23, speed: 0.6, strength: 0.35 }),    // tier 1+: ripple normals
  glint: Object.freeze({ power: 60, strength: 0.55 }),                   // tier 1+: sun specular
  swell: Object.freeze({ height: 0.18, length: 26, speed: 0.8 }),        // tier 2: vertex swell (m, m, rad / s)
  foamNoise: Object.freeze({ scale: 0.35, speed: 0.5, cut: 0.45 }),      // tier 2: broken foam lines
  // Ripple tone, ripple normals and broken foam are a SUM of these directional waves (QA C106: products of x / z sines
  // tiled into a visible grid of white dashes seen from high up). Directions off the axes and not multiples of each
  // other, wavelength ratios irrational-ish, so the pattern never lines up. angle deg from +X, scale x the base 1 / m,
  // speed x the base rad / s, amp = share (sum ~1).
  waves: Object.freeze([
    Object.freeze({ angle: 17, scale: 1, speed: 1, amp: 0.4 }),
    Object.freeze({ angle: 113, scale: 1.37, speed: -0.83, amp: 0.27 }),
    Object.freeze({ angle: 236, scale: 0.61, speed: 0.71, amp: 0.2 }),
    Object.freeze({ angle: 301, scale: 2.23, speed: 1.19, amp: 0.13 }),
  ]),
  // fade of every small detail (tone ripple, normals -> glint becomes one smooth sun reflection, foam noise) with the
  // distance from the camera (m): near full detail, far flat - no tiling seen from far / high, no specular aliasing
  detailFade: Object.freeze({ near: 45, far: 180 }),
});

/**
 * [C106] Deep-water warning on the HUD (src/view/Hud.js): the own mech's centre within water.warnWidth of its boundary
 * (deepRadius - mech radius) shows the alert strip `alert.deepWater` (class warning; HudAlerts keeps it while refreshed).
 * View only: the simulation and the network do not know it.
 */
export const MAP_WATER_WARNING = Object.freeze({ alertId: 'deepWater', alertClass: 'warning' });

/**
 * [C52] Procedural rocks of an asteroid (src/view/assets/MapRocks.js; arena `rocks: { seed, horizon, rifts }`, colours
 * MAP_SETTINGS.<setting>.rocks): a few shared low-poly boulder shapes (deformed icosahedra) placed many times and merged
 * into ONE mesh (vertex colours, flat shading, 1 draw call). Horizon = ridges (chains of boulders) and single boulders in
 * a ring beyond the arena edge, on the curved ground (groundDrop), never inside a backdrop piece; rims = small boulders
 * along the long edges inside the rift boxes. share = part of the rocks built per GRAPHICS.map.backdropDetail 1..3.
 */
export const MAP_ROCKS = {
  seed: 5113,                  // when the arena's rocks give none
  variants: 6,                 // shared boulder shapes
  subdivisions: 1,             // icosahedron detail (1 = 80 faces)
  jitter: 0.3,                 // radial noise of the vertices (share of the radius)
  flatten: [0.45, 0.85],       // y scale of a boulder
  stretch: [0.8, 1.35],        // x / z scale of a boulder
  tone: [0.82, 1.12],          // brightness range of a boulder (x the colour of its vertices)
  share: [0.35, 0.65, 1],      // part of the horizon rocks per backdropDetail 1, 2, 3 (rims always)
  sink: 0.3,                   // share of the boulder's height under the ground
  topLight: 0.6,               // vertex colour towards `light` on the tops (x normal y); undersides towards `dark`
  // horizontal reach of a boulder = radius x stretch[1] x (1 + jitter): placement keeps THIS clear of the arena / backdrop
  horizon: {
    inner: 8,                  // m outside the arena edge where the ring starts (the edge wall stays free)
    outer: 270,                // m outside the edge where it ends (inside the ground's margin)
    edgeBias: 1.4,             // distance from the edge = inner + (outer - inner) x rnd^edgeBias (more near the edge)
    ridges: 18,                // rock ridges (chains of boulders)
    ridgeLength: [40, 120],    // m
    ridgeRadius: [5, 15],      // boulder radius along a ridge (largest in its middle) ...
    ridgeProfile: [0.4, 0.6],  // ... x (profile[0] + profile[1] x sin(pi x share of the ridge)) ...
    radiusJitter: [0.85, 1.15],   // ... x this random factor
    ridgeStep: 0.7,            // distance between ridge boulders (share of the radius)
    ridgeWander: 0.35,         // sideways wander of a ridge (rad per boulder)
    boulders: 170,             // single boulders
    boulderRadius: [1.5, 7],
    boulderBias: 2,            // radius = min + (max - min) x rnd^boulderBias (more small ones)
    keepOut: 4,                // m around the backdrop pieces' bounds
    tries: 8,                  // placement tries per boulder (outside a backdrop piece)
  },
  // m: along each long rift edge, centre `inset` inside the box (never closer to its edge than the boulder's reach),
  // spacing x spacingJitter, up to inward x radius further in
  rim: { spacing: 3.2, spacingJitter: [0.7, 1.3], radius: [0.5, 1.3], inset: 0.9, inward: 0.5 },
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
  // [C52] curved ground (MAP_SETTINGS ground.curve): the plane is split into this many segments per side and bent on the
  // CPU once (flat ground stays one quad)
  curveSegments: 96,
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
  // [C52] space sky (sky.kind 'space'): star layers the shader holds (GRAPHICS.map.skyStars is clamped to it), seed of
  // the star pattern, smallest drawn star (pixels: smaller stars are spread over this and dimmed instead of flickering)
  space: { maxStarLayers: 2, starSeed: 7331, minStarPixels: 1.2 },
};

/**
 * [C53] Shell of a bunker map (src/view/assets/BunkerShell.js; arena `grid` + `ceiling`): the rock walls of the grid
 * (only the faces towards free cells and the arena border, merged per line: ONE mesh) and the ceiling (one plane: ONE
 * mesh), both with seeded procedural textures (size = GRAPHICS.map.groundTexture) and emissive light strips baked into
 * the textures instead of point lights (phone). Texture tiles: u along a wall / the ceiling, v up the wall.
 */
export const MAP_BUNKER = Object.freeze({
  seed: 9091,
  wallTile: 14,                // m of the rock texture along a wall (one grid cell)
  seamLift: 0.2,               // rock faces reach this far above the ceiling (no gap at the joint)
  ceilingTile: 28,             // m of the ceiling texture: one panel between ribs, with its light strips
  ceilingOverhang: 4,          // m the ceiling plane reaches past the arena edge (over the outer rock)
  stripColor: 0xffe4bc,        // emissive colour of the light strips (wall and ceiling)
  stripIntensity: 1.7,
  // [C53 review] the shell is drawn a little towards the camera: until the GLB pieces load (or when they fail) the grey
  // boxes of the rock and the ceiling slab lie exactly in its planes (no z-fighting; like MAP_GROUND.markings)
  polygonOffsetFactor: -1,
  polygonOffsetUnits: -4,
  // texture noise: weights of the octaves (each next octave twice the frequency, its own seed), tone = noise * contrast
  // - shift (then clamped 0..1: more pure light / dark areas)
  octaves: Object.freeze([0.57, 0.29, 0.14]),
  contrast: 1.4, contrastShift: 0.2,
  ceilingSeedOffset: 31,       // seed of the ceiling texture = seed + this (other pattern than the rock)
  rock: Object.freeze({
    light: 0x6e6961, dark: 0x46423d,   // concrete-faced rock, two tones mixed by noise
    grime: 0x2a2826, grimeHeight: 0.14,   // dark band at the foot (share of the height)
    grimeBase: 0.5,            // grime strength at the foot without noise (the rest of 1 comes from the noise)
    joint: 0x34312d, joints: 6, jointWidth: 0.012,   // horizontal formwork joints per wall height, width (share)
    rib: 0x3b3834, ribWidth: 0.06, rust: 0x6b4630,   // pilaster with rebar at each cell edge (u = 0), rust streaks
    ribNoise: 0.6,             // tone variation of the pilaster (share of the noise, rib -> dark)
    rebarWidth: 0.015, rebarHeight: 0.006,   // rust-coloured rebar ends on the pilaster: half width (u), half height (v)
    // rust streaks beside the pilaster: noise stretched rustStretch x along u, rustCells per tile, own seed offset;
    // where it exceeds rustThreshold the colour goes rustTint towards rust
    rustStretch: 3, rustCells: 8, rustSeedOffset: 7, rustThreshold: 0.72, rustTint: 0.35,
    noiseScale: 6,             // noise cells per texture tile
    // light strip: v band, u span; housing = frame around the lit strip, housingPadV / housingPadU wider (share)
    strip: Object.freeze({ from: 0.72, to: 0.745, start: 0.12, end: 0.88, housing: 0x5c5851, housingPadV: 0.008, housingPadU: 0.01 }),
  }),
  ceiling: Object.freeze({
    panel: 0x5d5a55, dark: 0x45423e,   // slab panels, two tones mixed by noise
    rib: 0x2a2826, ribWidth: 0.05,     // beams along both tile edges (share of the tile)
    ribNoise: 0.4,                     // tone variation of the beams (share of the noise, rib -> dark)
    seam: 0x37342f, seamWidth: 0.008, seams: 4,   // panel joints per tile and direction
    noiseScale: 4,
    strips: Object.freeze([0.3, 0.7]), stripWidth: 0.02, stripStart: 0.1, stripEnd: 0.9,   // light strips along u (v positions)
    housing: 0x7a766f, housingPadV: 0.008, housingPadU: 0.01,   // frame around each strip (share of the tile)
  }),
});

/**
 * [C129] Faction sides of a map (arena `sides`, src/view/assets/mapSides.js): each half of the map looks like the planet
 * of its team's voted faction (data/mapPieces.json factionPlanets + roles); the collision never changes.
 * surfaces = ground surface of each ground role per planet (arena ground.base / split.surface / strokes[].surface name a
 * role: 'open' = the open ground of the half, 'lane' = lanes and paths), names of MAP_PLANETS.<planet>.ground.surfaces.
 * soft = default width (m) of the blend of the two halves' ground along the divider (MapGround split; arena
 * ground.split.soft overrides it). lookFromTeam = sky, light and fog of the local player's team's planet (true), else of
 * the arena's `planet` (neutral).
 * [C129 round 2] edgeSlot = depth / height (m) of the box an edge wall piece is chosen for (its length = arena size /
 * edge.tiles); cornerSlot = the box of a corner block. tieCorners = the side of an edge corner lying on the divider
 * (z = x: nw and se), fixed so both halves get one corner each.
 */
export const MAP_SIDES = Object.freeze({
  edgeSlot: Object.freeze({ d: 5, h: 12 }),
  cornerSlot: Object.freeze({ w: 28, d: 28, h: 14 }),
  tieCorners: Object.freeze({ nw: 0, se: 1 }),
  surfaces: Object.freeze({
    earth: Object.freeze({ open: 'gravel', lane: 'asphalt' }),
    mars: Object.freeze({ open: 'dust', lane: 'concrete' }),
    mercury: Object.freeze({ open: 'ash', lane: 'concrete' }),
    venus: Object.freeze({ open: 'sulfur', lane: 'concrete' }),
  }),
  soft: 6,
  lookFromTeam: true,
});

/** Layout checks (dev/map-test.html; the proposal's rules) */
export const MAP_TEST = {
  obstacleTolerance: 0.5,      // arena obstacles vs the pieces' boxes (m)
  boundsTolerance: 0.5,        // catalog bounds vs the loaded GLB (m)
  passageMin: 11,              // free gap between two 'building' pieces (m)
  sight: { samples: 6, margin: 5, minHeight: 10 },   // zone-to-zone sight: n x n points, zone margin, blocking height
  // [C106] round island (arena shape circle, docs/maps/isle-proposal.html): monsterRadius = estimated radius of the
  // largest (3x mech) monster; passages between 'building' pieces and from a building to the deep water >= passageWidths
  // x its width, around smaller pieces >= coverWidths x its width; the straight lane from every emerge point to the
  // centre keeps the monster's radius clear of every piece (sampled every laneStep m); pieces stay landBeach m inside
  // the shore (on dry land), coop spawns keep spawnClear m from every piece
  island: { monsterRadius: 10.5, passageWidths: 3, coverWidths: 1, laneStep: 0.5, landBeach: 12, spawnClear: 4 },
  // [C129] Steelfront map (dev/steelfront-map-test.html; docs/blocks/C129.md D): mirror = tolerance (m) of the z = x
  // symmetry; laneStep = lane sampling (m), lanes free of boxes for laneWidth / 2 (arena steelfront.laneWidth) except
  // the structures; wall check: rays across the jungle walls every wallStep m, rayHalf m to each side of the wall line,
  // skipping wallEnd m at every corner; den: rays every denStepDeg from the boss, a ray free for denRange m must point
  // within denOpeningDeg of the den's openingDeg (and at least one does); towerRange = tower range (data/steelfront.json
  // weaponRanges longCap 120 x structures.tower.rangeShare 1), towerGapMin = free strip between the tower 1 ranges;
  // reach = walkability grid (cell m, mech radius + clearance grows every box); assemblyGap = smallest assembly spacing;
  // entryMin = smallest free circle in an entry (m across); structureBox = default structure boxes when
  // data/steelfront.json cannot be read
  steelfront: {
    // [C129 round 2] rayHalf 16 -> 12 and only against the wall boxes (slots with a group); wallMinH = wall height (C152: walls 17 m -> 16);
    // towerRange = fallback only (the test derives it from data/steelfront.json); laneWidth = fallback of the arena's;
    // denCut = the boss flood's cut across the common path (m from the boss, half length): nothing past it may be reached;
    // coverCell = raster (m) of the bunker mirror check (covered area, not box by box)
    mirror: 0.05, laneStep: 2, wallStep: 2, rayHalf: 12, wallEnd: 3, wallMinH: 16,
    denStepDeg: 5, denRange: 150, denOpeningDeg: 35,
    towerRange: 120, towerGapMin: 30, laneWidth: 40,
    reach: { cell: 4, clearance: 0.3 },
    denCut: { dist: 90, half: 40 },
    coverCell: 0.5,
    assemblyGap: 20, entryMin: 12,
    structureBox: { tower: 6, generator: 8, core: 14 },
  },
};
