// Active abilities of the torso / legs parts (block C86, src/sim/activeAbilities.js): constants of the VIEW, the HUD and
// the sound. The rules of the simulation are balance data (data/balance.json activeAbilities), the ability numbers come
// from the workshop catalog (data/loadout.json abilities.active). Re-exported by src/config.js (until the coordinator
// adds the line, the view imports this file directly).

/**
 * Drawing (MechsView, ArenaView). Cloak: the mech's meshes swap to one of two SHARED materials while it is cloaked (no
 * per-mech copies); enemy = a faint shimmer (opacity pulses between shimmerMin and shimmerMax, shimmerHz), ally / own =
 * half transparent. Jet flame: sparks under a flying jetpack mech (EffectsView.burst, x the graphics effect density).
 */
export const ACTIVE_VIEW = {
  cloakAllyColor: 0x9fd8ff,     // ally / own mech while cloaked
  cloakAllyOpacity: 0.35,
  cloakEnemyColor: 0xcfe8ff,    // enemy while cloaked (hidden): a faint shimmer
  shimmerMin: 0.02,
  shimmerMax: 0.09,
  shimmerHz: 1.3,
  flameEvery: 0.06,             // s between two flame bursts of a flying mech (x 1 / effect density: fewer on low)
  flameSparks: 3,               // sparks per burst (EffectsView.burst scales them by the effect density)
  flameDrop: 1.2,               // m under the feet where the flame shows
  flameNearDistance: 160,       // m from the camera: farther mechs show no flame
  landShakeSpeed: 8,            // m/s of an own landing (ACTIVE_END c) that gives the full landing shake
  landShakeMax: 0.35,           // m of camera dip at the full landing shake (x the shake setting)
  landShakeSeconds: 0.35,       // s the dip takes to fade
};

/**
 * [C144] Shield bubbles and area fields (src/view/ShieldFieldView.js), seen from outside AND from the own cockpit.
 * One instanced draw (additive, unlit, depthWrite off) of a unit icosphere: per mech a bubble that lights up only on a
 * shield hit (SHIELD_HIT of any layer, ARM_SHIELD_HIT, DEFLECTED: a ripple ring running from the hit point + a glow spot,
 * an energy grid along the sphere's triangle edges) or when a shield empties (*_SHIELD_DOWN: one soft flash of the whole
 * bubble); per area shield bearer a dome over its radius (faint, a brighter curtain at the ground = the field's edge,
 * pulses on an absorbed hit). The OWN bubble in the cockpit is centred on the camera (ownRadius; the cockpit frame,
 * drawn in the world pass, hides it outside the windows): seen from inside it has no rim, only the ripple / spot in the
 * hit's direction. Colours per shield layer (index = SHIELD_LAYER: 0 reactor C4, 1 part shield C83, 2 area shield
 * C83; 3 arm shield C8 / C108, 4 deflect). byDensity = graphics effect density (Graphics.effectDensity, live).
 */
export const SHIELD_FX = {
  layerColors: [0x7fc4ff, 0x6fe8ff, 0x8affc0, 0xa8d8ff, 0xffd98a],
  downColor: 0xc8e6ff,          // a shield emptied: the whole bubble flashes once
  bubbleRadiusShare: 1.45,      // other mechs' bubble: horizontal radius = mech radius x this
  bubbleHeightShare: 0.62,      // vertical half axis = mech height x this, centred at half the mech height
  ownRadius: 4.2,               // m, own bubble round the cockpit camera (outside the cockpit glass, > camera near)
  ownStrength: 0.7,             // x the own bubble's brightness (seen from inside: never fill the view)
  // [C144 round 3] QA: the full-size ripple + grid swept the whole cockpit view for ~0.5 s. Own bubble: ripple / spot /
  // ring width x ownRippleShare (angles; 0.3 = spot ~8 deg, ring out to ~27 deg), grid x ownGridShare, down flash x
  // ownDownShare (0 = none: an emptied own shield shows on the HUD only)
  ownRippleShare: 0.3,
  ownGridShare: 0,
  ownDownShare: 0,
  hitSeconds: 0.55,             // s a bubble fades after its last hit
  restartSeconds: 0.22,         // s: a hit sooner than this after the last keeps the running ripple (beam ticks: no strobe)
  damageRef: 18,                // absorbed damage that lights a hit at full strength (less = dimmer)
  minStrength: 0.35,            // weakest hit (a beam tick, a graze)
  downSeconds: 0.5,             // s of a *_SHIELD_DOWN flash
  downStrength: 0.55,
  rippleSpeed: 3.2,             // rad of the unit sphere per s: how fast the ring runs from the hit point
  rippleWidth: 0.22,            // rad, half width of the ring
  rippleReach: 1.6,             // rad from the hit point where the ring has faded out
  spotSize: 0.45,               // rad, glow spot round the hit point
  rimPower: 2.6,                // fresnel rim of a bubble seen from outside
  rimStrength: 0.55,
  gridWidth: 0.06,              // barycentric width of the energy grid lines
  gridStrength: 0.8,
  opacity: 0.55,                // overall multiplier of every bubble / dome
  domeOpacity: 0.12,            // area field at full charge (x charge share), body of the dome
  domeCurtain: 2.5,             // m of the brighter band over the ground (the field's edge)
  domeCurtainStrength: 0.9,
  domePulseSeconds: 0.45,       // s an area hit makes the dome brighter
  domePulseStrength: 2.2,
  armSparks: 3,                 // sparks of an arm shield hit (another mech); own: x ownArmSparkShare
  ownArmSparkShare: 0.5,
  // [C147 round 4] user 2026-12-17: 'u země a marsu akorát nic nesvítí, ale ubývá hp tomu štítu ... stejná mechanika jen bez
  // efektu'. A PHYSICAL shield arm = the RTS shield-bash arm (data/loadout.json bash.shieldArm: its only RTS weapon is
  // melee + a guard / shield ability -> mount.shieldBash; today the RTS set Shield, physical armour 70 vs energy 20). Its
  // hits draw no ARM bubble and no cockpit edge flash (only the metal sparks above and the HUD bar); the energy shield
  // arms (no RTS weapon: ShieldEnergy, ShieldLaser, DeflectorPhoton) glow. true = physical ones glow too (pre-C147 r4).
  armBashGlow: false,
  // [C144 round 2] screen overlay of the own cockpit (src/view/CockpitShieldOverlay.js, its own pass after the world, not
  // in the rear view). Distances in "edge units": 0 = screen centre, 1 = the middle of a screen side (x by the aspect).
  overlay: {
    // own cloak (user 2026-12-17: "a faint blue veil on the glass edges while the cloak lasts")
    cloakColor: 0x9fd8ff,
    cloakOpacity: 0.5,          // at full strength (round 3: 0.3 was hardly visible - QA)
    cloakInner: 0.62,           // the veil starts here (round 3: 0.72) ...
    cloakOuter: 1.12,           // ... and is full here (round 3: 1.4 = only the corners; now the sides too)
    cloakFadeSeconds: 0.35,     // s to fade in / out
    shimmer: 0.3,               // share of the slow ripple along the edge (byDensity.veilShimmer x this)
    shimmerHz: 0.5,
    shimmerWaves: 6,            // ripples round the screen
    // shield hit outside the view (user: "a short flash on the screen edge from the hit's direction")
    edgeSeconds: 0.45,          // s a flash fades
    edgeOpacity: 0.5,           // x the hit strength (SHIELD_FX damageRef / minStrength)
    edgeInner: 0.68,
    edgeOuter: 1.4,
    edgeSharpness: 5,           // power of the cosine towards the hit's side (higher = narrower)
    edgeSameDot: 0.9,           // [C144 round 3] a hit within ~25 deg of a lit flash's direction refreshes that slot
    edgeMinShare: 0.15,         // a hit point in front within NDC 1 - this counts as seen (its ripple shows): no flash
    // [C147] user: 'nevidím z kokpitu, že by laser shield svítil při zásahu' - an own ARM shield hit lights the edge
    // towards the hit even when its point is in view (x this; outside the view the full flash as above)
    armSeenShare: 0.75,
  },
  byDensity: {
    full: { detail: 3, grid: 1, domes: true, maxDistance: 320, veilShimmer: 1 },
    reduced: { detail: 2, grid: 0.7, domes: true, maxDistance: 220, veilShimmer: 1 },
    minimal: { detail: 1, grid: 0, domes: true, maxDistance: 140, veilShimmer: 0 },   // no grid lines, coarse sphere, still veil
  },
};

/**
 * HUD rows of the abilities (HudCombat: the C85 slot rows show an ability when the slot has no weapon). Status words are
 * i18n keys arena.act.status.<name>, kinds arena.act.kind.<type>.
 */
export const ACTIVE_HUD = {
  statusKeys: ['', 'ready', 'active', 'cooldown', 'busy', 'broken', 'heat'],   // index = ACT_STATUS
  kindKeys: ['', 'flight', 'hopRun', 'charge', 'cloak'],                      // index = ACT_KIND
};

/** Sounds (ArenaAudio): existing data/sounds.json entries only, volume x */
export const ACTIVE_SOUND = {
  thrust: 'shot.flame',         // take-off / hop / charge start
  thrustVolume: 0.45,
  land: 'impact.ground',        // landing / a hard fall
  landVolume: 0.8,
  chargeHit: 'melee.hit',       // charge hit on a mech / monster
  chargeHitVolume: 1,
  cloak: 'laser.off',           // cloak on / off (quiet)
  cloakVolume: 0.3,
};
