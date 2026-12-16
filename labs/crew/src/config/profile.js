// Local player profile (src/core/Profile.js): ONE localStorage key. On the web Crew shares the domain with the RTS,
// so every key starts with STORAGE_PREFIX ('steelMenCrew.', see app.js) and never touches the RTS settings.
import { STORAGE_PREFIX } from './app.js';
import { AUDIO_DEFAULTS } from './audio.js';
import { CONTROLS_DEFAULTS } from './controls.js';
import { GRAPHICS } from './graphics.js';
import { ARENA_MENU } from './ui.js';

export const PROFILE = {
  storageKey: `${STORAGE_PREFIX}profile`,
  // 2 = [C90]: the old missions and the player tier are gone (pilot.progress.missions / .tier are dropped when a profile or a
  // transfer code of version 1 is read; achievements of the removed missions are dropped too, ACHIEVEMENT_REMOVED_IDS).
  // 3 = [FN1]: faction ids are planet ids (earth, mars, venus, mercury). [C133] the old faction keys of an older profile,
  // transfer code or backup are no longer converted (RTS FN3b, user: old profiles need not load): an unknown faction (Profile.js).
  // A transfer code of a newer version than this is refused (ProfileTransfer.js), an older one is migrated on import.
  version: 3,
};

/**
 * [C34] Transfer code of the profile (src/core/ProfileTransfer.js, Settings -> Profile): the player's progress as text, to continue on
 * another device. Code = prefix + formatVersion + encoding flag + '.' + base64url data + '.' + CRC32 (8 hex) of everything before it.
 * Data = JSON { v: PROFILE.version, savedAt (ISO), data: { <keys> } }, deflate-raw compressed where the browser can.
 * `keys` = the profile keys that travel (settings never do: every device keeps its own); a new key also needs its cleaner in the
 * transfer section of Profile.js (TRANSFER_CLEANERS).
 */
export const PROFILE_TRANSFER = Object.freeze({
  prefix: 'SMC',
  formatVersion: 1,
  separator: '.',
  encodings: Object.freeze({ deflate: '', plain: 'p' }),   // flag right after the version: 'SMC1.' compressed, 'SMC1p.' plain JSON
  compression: 'deflate-raw',                               // CompressionStream format
  checksumHexLength: 8,                                     // CRC32 as 8 lowercase hex digits
  // [C33] achievements of the device travel too; [C91] the mercenary campaign (= CAMPAIGN_SAVE.profileKey of config/campaign.js)
  // [C136] the mech paint travels with the pilots (pilot.paint); a code of the first C136 version with data.paint is still read
  keys: Object.freeze(['pilots', 'cosmetics', 'achievements', 'campaign']),
  backupKey: `${STORAGE_PREFIX}profileBackup`,              // the profile before the last import (restoreProfileBackup)
  maxInputLength: 120_000,                                  // longer pasted text is refused without decoding (tooLong)
  maxJsonLength: 262_144,                                   // decompressed data limit in bytes (a bigger result = corrupt)
  quoteChars: '"\'`„“”‚‘’«»‹›',                             // stripped around a pasted code (messengers add them)
});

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
  // last battle setup (Play screen); same keys and order as cleanArena of Profile.js ([C26] allies: Defense ally bots)
  arena: { mode: ARENA_MENU.defaultMode, enemies: ARENA_MENU.enemies.default, allies: ARENA_MENU.allies.default, difficulty: ARENA_MENU.defaultDifficulty },
};
