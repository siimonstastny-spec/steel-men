// STEEL MEN: Crew - weapon effects from the RTS GLB models (block C88, src/view/fx/**): projectiles, muzzle flashes and
// impacts of models/rts/fx/** by data/rts/fxModels.json. Visual only, the simulation never reads any of it.
// Numbers taken over from the RTS (src/config.js WEAPON_FX, WEAPON_FX_CLIPS, block FX1) are marked "(RTS)"; the Crew
// scales (sizeScale, impactScale ...) are own: the RTS draws from far above, the cockpit sees the effects from a few metres.
// Re-exported by src/config.js (import from there).

/** Weapon effects (WeaponFx, ProjectileFx, WeaponFxMap) */
export const WEAPON_FX = {
  // data and models (relative to the project root; fxModels.json `paths` are relative to modelsDir)
  dataPath: 'data/rts/fxModels.json',
  statsPath: 'data/rts/stats.json',   // RTS weapons: splashRadius (impact class S/M/L), projectileSize, projectileColor
  modelsDir: 'models/rts/',
  // stock Crew weapons of data/balance.json (bots of the stock mechs) drawn like this RTS weapon (view alias only;
  // missing / empty = today's look). The fist and the Defense turret gun stay today's look (block C88 brief).
  stockRtsIds: { autocannon: 'gattling', cannon: 'tankCannon', missiles: 'rocketArm', laser: 'mediumLaser' },
  // scales: RTS units -> the cockpit view (m)
  sizeScale: 0.35,             // projectile model scale = RTS projectileSize (or fxModels fallbackSize / defaultSize) x this
  defaultSize: 0.6,            // (RTS) size of a weapon without projectileSize and fallbackSize
  muzzleScale: 0.45,           // muzzle flash scale = projectile size x this (fxModels muzzleScale fixed value x muzzleFixedScale)
  muzzleFixedScale: 0.5,       // flash of a beam / flame / EMP (fxModels muzzleScale, 1 in the data) x this
  ownMuzzleScale: 0.16,        // the own arms' flash at the barrel in the cockpit (small: must not hide the crosshair)
  // [C88 QA] x ownMuzzleScale for big flash models (the heavy rocket flash covered a quarter of the view)
  ownMuzzleFamilyScale: { RocketHeavy: 0.5, ShellHeavy: 0.6, Artillery: 0.6, Photon: 0.7 },
  // [C88 QA] the own flash is drawn after the arms' pose of the frame, only when the barrel is in view (NDC |x|, |y|
  // within this): an arm still coming up shows no flash in the air
  ownFlashNdcMax: 0.98,
  ownAuxMuzzleScale: 0.3,      // the own torso / legs slot weapon's flash (sim muzzle, outside the cockpit arms)
  impactScale: 0.55,           // impact radius = (fxModels impactScale | RTS splashRadius | defaultImpactRadius) x this
  defaultImpactRadius: 2,      // (RTS)
  ownMeleeImpactScale: 0.5,    // x the impact of an own melee blow (right in front of the cockpit)
  impactClassFrom: { M: 4, L: 10 },   // (RTS) splashRadius -> impact class S (< M) / M / L (>= L)
  impactClassOrder: { S: ['S', 'M', 'L'], M: ['M', 'S', 'L'], L: ['L', 'M', 'S'] },   // (RTS) missing class fallback
  // a fast shot is stretched along its flight (a 520 m/s autocannon round would be a dot): z scale at least
  // speed x stretchSeconds / model length, at most maxStretch x its size
  stretchSeconds: 0.012,
  maxStretch: 8,
  // halo of models with extras glow (RTS): same geometry, additive
  haloWidth: 0.35,
  haloLength: 0.06,
  haloStrength: 0.22,
  // beams (scale_mode beam: Proj_Laser / Proj_Arc / rail trail) and laser bolts (a beam model on a projectile)
  beamWidthScale: 0.45,        // beam x / y = extras beam_width (arc_width) x fxModels beamWidth x this
  beamMinWidth: 0.08,          // never thinner (readability at range)
  boltLength: 4,               // a projectile of a beam family (laser repeater) = a beam segment this long behind it (m)
  raySeconds: 0.14,            // a slot ray (C85 RAY) beam lifetime (RTS beamSeconds 0.12)
  beamFadeFraction: 0.5,       // (RTS)
  // EMP (user 2026-12-12: the impact only after the wave): Proj_EmpWave grows 0 -> blast radius over the model's
  // expand_seconds, then fades; Impact_Emp_* starts when the wave reached the radius
  waveFadeSeconds: 0.35,       // (RTS)
  // [C88 QA] height scale of the wave model (fixed: scaled with the radius it was a 14 m wall round the cockpit that
  // turned the canopy white); the own wave has no halo
  waveHeight: 1.2,
  ownEmpImpact: false,         // [C88 QA, user] no impact of the own EMP (it is centred on the own mech: white canopy)
  // flamethrower (user 2026-12-12: only the GLB cone): one Proj_Flame cone per arm while it fires, the flame projectiles
  // are not drawn; Muzzle_Flame held while it fires
  flameMaxLength: 22,          // (m) cone length = min(weapon range, this)
  flameHalfDeg: 9,             // half angle of the cone
  flameHoldGap: 0.25,          // (RTS, s) no shot this long -> the cone / held flash end
  flameConeDeg: 40,            // (RTS) cone angle of Proj_Flame when extras cone_angle is missing
  // drunk missiles (fxModels wobble [Hz, amplitude]): sideways swing x this, faded in over wobbleRampSeconds
  wobbleScale: 0.5,
  wobbleRampSeconds: 0.25,
  // impact matching (events carry no weapon): a vanished tracked projectile near the event point, else the shooter's
  // last shot (recentShots ring, recentSeconds); one GLB impact per dedupeRadius and tick (MISSILE_HIT + HIT_MECH)
  matchSlack: 3,               // (m) event point distance to a tracked projectile's last segment
  matchTicks: 2,               // a tracked projectile's segment = its velocity x (this many sim ticks + the frame time)
  fallbackHz: 30,              // sim rate when the sim has no dt (never in the game)
  recentShots: 48,
  recentSeconds: 4,
  // [C88 review V1 / V2] GLB impacts drawn lately (any path: hit, ray end, blow, EMP): another one within dedupeRadius and
  // dedupeSeconds is not drawn; impacts known only from the recentShots ring wait to the next frame (pendingImpacts),
  // when every AUX_FIRE of the tick is in the ring and the ray's own end impact has been drawn
  dedupeRadius: 1.5,
  dedupeSeconds: 0.12,
  drawnImpacts: 16,
  pendingImpacts: 32,
  armSlots: 4,                 // per-arm effect state slots per mech (arms with a higher index draw no GLB beam / flame)
  minDirSq: 1e-8,              // squared length below which a direction is unusable
  // sparks (ARENA_FX burst) beside a GLB impact / muzzle: x this share (0 = only the GLB)
  sparksWithGlb: 0.4,
  renderOrder: 5,              // drawn after the opaque world
  rngSeed: 0x5eed0c88,         // own visual generator (phases), never the simulation's
  // per graphics effectDensity (whether the GLBs are drawn at all is GRAPHICS.weaponFx, Graphics.weaponFxTier()):
  // maxPerMesh = instances per Proj_* model; maxItems = beams / waves / flames (visual-only items)
  byDensity: {
    full:    { maxPerMesh: 192, maxItems: 96 },
    reduced: { maxPerMesh: 96,  maxItems: 48 },
    minimal: { maxPerMesh: 0,   maxItems: 0 },
  },
};

/** Muzzle flash / impact clips (ClipFxPool, RTS WEAPON_FX_CLIPS of block FX1-W2) */
export const WEAPON_FX_CLIPS = {
  clipFps: 30,                 // (RTS) frames of the GLB extras per second = the Blender scene rate
  handleGenerationMask: 0x3ffff,
  handleSlots: 4096,
  maxHoldSeconds: 6,           // a held effect ends by itself after this long without endHold
  restartDistance: 0.8,        // rapid_fire 'restart': same flash closer than this is restarted, not doubled
  rollSteps: 8,
  uprightNames: ['Muzzle_EmpWave'],
  emissiveCap: 1.2,
  emissiveMin: 0.001,          // emissive r + g + b above this = an emissive (additive) material
  additiveToneMapped: false,
  tintMaterialPrefixes: ['fx_energy', 'fx_laser_'],
  forceTintNames: [],
  hotMaterialSuffix: '_hot',
  hotTintWhiten: 0.5,
  airburstHideNodes: [/^fx_ground/, /^fx_scorch/, /^fx_glow/, /^fx_burn/, /^fx_dust/, /^debris/],
  scorchNodes: [/^fx_scorch/, /^fx_burn/],
  scorchFadeFraction: 0.35,
  scorchStep: 1 / 30,
  airburstHeight: 3,           // (RTS groundBurstHeight) impact this high above the ground = airburst (no ground parts)
  // limits per effectDensity (Crew: fewer than the RTS - one cockpit view, phone target)
  byDensity: {
    full: { muzzlePerName: 5, muzzleTotal: 20, impactPerName: 6, impactTotal: 24, scorchMax: 16, scorchTime: 1 },
    reduced: { muzzlePerName: 3, muzzleTotal: 10, impactPerName: 4, impactTotal: 12, scorchMax: 6, scorchTime: 0.6 },
    minimal: { muzzlePerName: 0, muzzleTotal: 0, impactPerName: 0, impactTotal: 0, scorchMax: 0, scorchTime: 0 },
  },
};
