// Menu / UI constants (src/ui/*, src/main.js)

/** Screens of the main menu (MainMenu.show) */
export const MENU = {
  screens: ['home', 'settings', 'credits'],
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
export const SETTINGS_TABS = Object.freeze(['game', 'graphics', 'audio', 'controls', 'keys']);
/** Factor of a 0-1 value shown as a percentage (sliders) */
export const PERCENT_SCALE = 100;

/** Forced landscape on touch devices (src/ui/OrientationGuard.js). Lock: fullscreen + screen.orientation.lock (Android only in fullscreen,
 *  iOS cannot lock); fallback: a full-screen "rotate your phone" overlay while the arena runs in portrait (the game is paused). */
export const ORIENTATION = {
  touchMedia: '(pointer: coarse)',        // touch device = the lock / overlay apply
  portraitMedia: '(orientation: portrait)',
  lockMode: 'landscape',                  // screen.orientation.lock() argument
  requestFullscreen: true,                // Play on a touch device also asks for fullscreen (the lock needs it on Android)
};
