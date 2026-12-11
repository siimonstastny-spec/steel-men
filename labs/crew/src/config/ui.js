// Menu / UI constants (src/ui/*, src/main.js)

/** Screens of the main menu (MainMenu.show) */
export const MENU = {
  screens: ['home', 'battle', 'settings', 'credits'],
  defaultScreen: 'home',
  backScreen: 'home',          // Esc in a sub-screen leads here
};

export const UI_SCALE = {
  // One-time "turn on full screen" offer: not in fullscreen and the window is smaller than this (a phone browser always is)
  fullscreenOffer: { width: 1280, height: 720 },
};

/** Boot loader (index.html keeps its own inline copy: i18n and config are modules that may be the ones that failed) */
export const BOOT = { maxReloads: 3, reloadDelayMs: 500, sessionKey: 'steelMenCrew.bootAttempts' };

/** Tabs of the Settings screen in display order (i18n: settings.tab.<id>) */
export const SETTINGS_TABS = Object.freeze(['game', 'graphics', 'audio', 'controls', 'keys', 'profile']);   // [C34] profile = transfer code
/** Factor of a 0-1 value shown as a percentage (sliders) */
export const PERCENT_SCALE = 100;

/** In-game Settings (block C11): the Settings screen opened from the pause menu over the running arena (src/game/PauseSettings.js) */
export const INGAME_SETTINGS = Object.freeze({
  hiddenTabs: Object.freeze(['profile']),                // [C34] profile: importing progress in the middle of a match makes no sense
  // [C38] the Game tab shows only these sections over the arena: language stays out (the arena texts are built at mount,
  // a change would show half-and-half); the HUD section applies at once
  gameSections: Object.freeze(['hud']),
  nextStartOptions: Object.freeze(['effectDensity']),    // graphics options that apply only in part at once (hint under them, i18n settings.graphics.adv.<key>.nextStart)
  layoutKeys: Object.freeze(['touchScale', 'leftHanded', 'touchFireButtons']),   // controls that change the touch layout / the HUD side
  zIndex: 32,                                            // above the pause card (BOOT_VIEW.overlayZIndex 31) and the cockpit start overlay
});

/** Forced landscape on touch devices (src/ui/OrientationGuard.js). Lock: fullscreen + screen.orientation.lock (Android only in fullscreen,
 *  iOS cannot lock); fallback: a full-screen "rotate your phone" overlay while the arena runs in portrait (the game is paused). */
export const ORIENTATION = {
  touchMedia: '(pointer: coarse)',        // touch device = the lock / overlay apply
  portraitMedia: '(orientation: portrait)',
  lockMode: 'landscape',                  // screen.orientation.lock() argument
  requestFullscreen: true,                // Play on a touch device also asks for fullscreen (the lock needs it on Android)
};

/** Battle setup screen (Play -> "Battle"; saved as settings.arena = { mode, enemies, difficulty }).
 *  mode -> mountArena settings.arenaMode; enemies + difficulty -> settings.arenaOptions. Values are the ids of balance.modes / balance.ai. */
export const ARENA_MENU = {
  modes: ['duel', 'tdm', 'targets', 'defense'],       // order = button order (i18n: menu.mode.<id>); [C26] defense = co-op vs. monster waves
  defaultMode: 'duel',
  enemies: { min: 1, max: 3, default: 2 },     // duel only
  allies: { min: 0, max: 3, default: 3 },      // [C26] defense only: ally bots beside the player
  difficulties: ['easy', 'medium', 'hard'],    // i18n: menu.difficulty.<id>
  defaultDifficulty: 'medium',
};
