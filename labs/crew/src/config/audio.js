// Audio settings (settings.audio in the profile). Only the volumes are stored for now; playing sounds comes later.

export const AUDIO_DEFAULTS = { master: 0.8, effects: 1, music: 0.6, ui: 0.8 };

/** Volume sliders in display order (i18n: settings.audio.<id>) and their range */
export const AUDIO_VOLUMES = ['master', 'effects', 'music', 'ui'];
export const AUDIO_RANGE = { min: 0, max: 1, step: 0.05 };
