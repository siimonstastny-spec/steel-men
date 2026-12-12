// Pilots (block C14): two pilot slots per device, each with a name, a fixed faction and its own progress (credits, parts,
// saved loadouts, Defense record; [C90] no tier and no missions any more). XP and skills are only stored here (blocks C15 / C16 use them). Settings stay shared by the device.
// Re-export from src/config.js is the coordinator's job (docs/notes/c14-pilots.md); until then modules import this file directly.

/** Limits of the pilot data saved in the profile (src/core/Profile.js, section `pilots`) */
export const PILOT_LIMITS = Object.freeze({
  slots: 2,                                    // pilot slots on the device
  nameMin: 2,
  nameMax: 16,
  // letters (with diacritics), digits, space, '-' and '_'; checked on the trimmed name (length = nameMin..nameMax)
  namePattern: /^[\p{L}\p{N} _-]{2,16}$/u,
  maxXp: 1_000_000_000,
  maxSkills: 64,                               // entries of pilot.skills
  maxSkillLevel: 1000,                         // value of one skill (integer >= 0)
  skillIdPattern: /^[A-Za-z0-9_.:-]{1,48}$/,
  migratedName: 'Pilot 1',                     // name of the pilot made from an old profile without pilots (data, not UI text)
});

/** A new pilot (before the start kit of its faction is applied by src/loadout/progress.js ensureStarted) */
export const PILOT_DEFAULTS = Object.freeze({
  xp: 0,
  skills: Object.freeze({}),
});

/** Codes of a refused createPilot (i18n: pilot.error.<code>) */
export const PILOT_ERROR = Object.freeze({ SLOT: 'slot', NAME: 'name', FACTION: 'faction' });

/** Pilot screens of the main menu (data-screen) and where Esc leads from each (pilotCreate: back only when a pilot exists) */
export const PILOT_SCREENS = Object.freeze(['pilots', 'pilotCreate', 'pilotSkills']);   // [C16] pilotSkills
export const PILOT_BACK = Object.freeze({ pilots: 'home', pilotCreate: 'pilots', pilotSkills: 'hangar' });

/** Pilot UI */
export const PILOT_UI = Object.freeze({
  level: 1,                                    // shown level until block C15 adds XP levels
  xpShare: 0,                                  // fill of the XP bar placeholder (0..1) until C15
  percentScale: 100,
});
