// Cockpit start-up sequence (block C9): loading shown as the start of the mech's systems (src/game/BootSequence.js logic,
// src/view/BootView.js picture). Re-export from src/config.js is the coordinator's job (docs/notes/c9-boot.md); until then the
// modules import this file directly. Texts are i18n (boot.*), nothing here is a user-visible string.

/**
 * Steps in order (the order they light up). `id` -> i18n `boot.step.<id>`; `weight` = share of the bar; `netOnly` = only in a
 * network game; `critical` = a failure stops the start (the others only mark the step "degraded" and the start goes on).
 * What each step really waits for in Arena.js is in docs/notes/c9-boot.md.
 */
export const BOOT_STEPS = Object.freeze([
  Object.freeze({ id: 'reactor', weight: 2, critical: true, netOnly: false }),        // engine, shaders, sounds
  Object.freeze({ id: 'diagnostics', weight: 2, critical: false, netOnly: false }),   // mech models + data from the loadout
  Object.freeze({ id: 'sensors', weight: 2, critical: true, netOnly: false }),        // arena layout, terrain
  Object.freeze({ id: 'targets', weight: 2, critical: false, netOnly: false }),       // enemy models, effects
  Object.freeze({ id: 'link', weight: 2, critical: true, netOnly: true }),            // network: host, waiting for players
]);

/** Timing (seconds). Nothing is ever prolonged beyond `minSeconds` (the bar cannot fill faster than 1 / minSeconds per second). */
export const BOOT_TIMING = Object.freeze({
  minSeconds: 2,               // shortest start (a flash would look like a glitch)
  readyHoldSeconds: 0.3,       // everything is up: short pause before the shutter opens
  shutterSeconds: 0.9,         // the viewport shutter opens
  skipShutterSeconds: 0.25,    // ... after a tap / key while everything is loaded
  stallSeconds: 2.5,           // a step that does not move this long shows the "stabilising" message / pulse
  stallRepeatSeconds: 2,       // the message repeats (alternates) this often while the step stays stuck
  shutdownSeconds: 1.6,        // systems go dark one by one
  shutterCloseSeconds: 0.7,    // the shutter closes at the end of a shutdown
  maxDt: 0.25,                 // a longer frame (hidden tab) counts as this much, so the animation does not jump
  restartMinSeconds: 0.6,      // a new round after a shutdown: the systems only wake up again (everything is loaded already)
  failExitSeconds: 3,          // a critical failure after the arena is mounted: the fault stays on screen this long, then the arena exits
});

/** Diagnostics slot -> ids of the simulation parts it shows (sim.player.def.parts[].id); the slot's share of health = the mean of its parts */
export const BOOT_PART_SLOTS = Object.freeze({
  legs: Object.freeze(['leftLeg', 'rightLeg']),
  torso: Object.freeze(['torso']),
  armL: Object.freeze(['leftArm']),
  armR: Object.freeze(['rightArm']),
});

/** Reasons for shutdown(reason) (i18n boot.shutdown.<reason>) */
export const BOOT_SHUTDOWN = Object.freeze({
  destroyed: Object.freeze({ alarm: true }),    // the mech was destroyed: alarm, red
  roundEnd: Object.freeze({ alarm: false }),
  exit: Object.freeze({ alarm: false }),
});

/** Phases of a BootSequence */
export const BOOT_PHASE = Object.freeze({
  LOADING: 'loading', READY: 'ready', OPENING: 'opening', OPEN: 'open', FAILED: 'failed', SHUTDOWN: 'shutdown', OFF: 'off',
});

/** Diagnostics: share of HP at or above which a part lights green, below which orange; 0 = red (destroyed) */
export const BOOT_DIAGNOSTICS = Object.freeze({ okShare: 0.6, warnShare: 0.01 });

/** Picture (BootView). `fx` follows the graphics settings: effectScale() >= full -> everything, >= mid -> no scanlines / glow, below -> no animation. */
export const BOOT_VIEW = Object.freeze({
  zIndex: 30,                  // above the arena layers
  overlayZIndex: 31,           // the pause / round-over card of the arena goes above the shutter (Arena.js sets it)
  fxFull: 1,
  fxMid: 0.5,
  intervalMs: 250,             // safety tick while the tab is hidden (requestAnimationFrame stops there)
  rafMinMs: 33,                // the overlay draws at most ~30 fps
  lightCount: 14,              // little lamps on the dashboard strip
  shutterColor: '#171b20',
  shutterEdge: '#3a434d',
  accent: '#3ea6ff',
  ok: '#5fd16b',
  warn: '#ffb454',
  bad: '#ff5b4b',
  fontPx: 14,
  // [C19] 3D cockpit shutter / cabin power (BootView.attachScene)
  darkColor: '#050607',        // the plates before the 3D cockpit is drawn (BootView expectScene): a dark cabin, not armour
  scenePanelMaxPx: 420,        // width of the see-through corner panel over the 3D shutter
  scenePrecision: 1000,        // shutter / power pushed to the view in steps of 1 / this (no redraw for tiny changes)
  lowFxShutterSteps: 4,        // low effect density: the 3D shutter moves in this many steps (fewer redraws); it always opens fully
  // [C19] while the overlay is shown the container (arena root) carries this class; the HUD parts under the corner panel hide
  containerClass: 'smc-booting',
  hideWhileBooting: '.smc-tl',   // HUD top-left stats (src/view/Hud.js) - the boot panel sits there; back when the shutter opens
});

/** Proposed sound events (ids of data/sounds.json "events" to add; docs/notes/c9-boot.md) - BootSequence calls onSound(id) */
export const BOOT_SOUNDS = Object.freeze({
  ignite: 'boot.reactor',        // start: the reactor kicks in
  relay: 'boot.relay',           // a step / part comes online (relay click)
  shutter: 'boot.shutter',       // the shutter starts to open
  fail: 'boot.fail',             // a step failed
  shutdown: 'boot.shutdown',     // systems powering down
  alarm: 'boot.alarm',           // destroyed: alarm
  shutterClose: 'boot.shutterClose',
});
