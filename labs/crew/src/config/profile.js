// Local player profile (src/core/Profile.js): ONE localStorage key. On the web Crew shares the domain with the RTS,
// so every key starts with STORAGE_PREFIX ('steelMenCrew.', see app.js) and never touches the RTS settings.
import { STORAGE_PREFIX } from './app.js';
import { AUDIO_DEFAULTS } from './audio.js';
import { CONTROLS_DEFAULTS } from './controls.js';
import { GRAPHICS } from './graphics.js';
import { ARENA_MENU } from './ui.js';

export const PROFILE = {
  storageKey: `${STORAGE_PREFIX}profile`,
  version: 1,
};

/** Defaults of the player settings saved in the profile (see the Settings screen) */
export const SETTINGS_DEFAULTS = {
  language: null,                 // null = detect from the browser the first time
  keybindings: {},                // action -> list of key codes, only the remapped ones (defaults: KEYBINDINGS in keys.js)
  controls: { ...CONTROLS_DEFAULTS },
  audio: { ...AUDIO_DEFAULTS },
  // quality: 'full' | 'medium' | 'reduced' | 'custom' (always derived from `advanced`, see GRAPHICS); the game picks the preset
  // from the device on the first run, afterwards only the player changes it
  graphics: { quality: 'full', version: GRAPHICS.settingsVersion, advanced: { ...GRAPHICS.presets.full } },
  ui: { fullscreenOffered: false },   // the one-time "turn on full screen" offer was dealt with
  arena: { mode: ARENA_MENU.defaultMode, enemies: ARENA_MENU.enemies.default, difficulty: ARENA_MENU.defaultDifficulty },   // last battle setup (Play screen)
};
