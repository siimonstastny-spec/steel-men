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
