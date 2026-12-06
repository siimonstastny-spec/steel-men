// Audio settings (settings.audio in the profile). Only the volumes are stored for now; playing sounds comes later.

export const AUDIO_DEFAULTS = { master: 0.8, effects: 1, music: 0.6, ui: 0.8 };

/** Volume sliders in display order (i18n: settings.audio.<id>) and their range */
export const AUDIO_VOLUMES = ['master', 'effects', 'music', 'ui'];
export const AUDIO_RANGE = { min: 0, max: 1, step: 0.05 };

/** Arena sounds (block C5, src/audio/ArenaAudio.js). What is played when is data/sounds.json; these are the engine numbers. */
export const AUDIO_ROOT_URL = new URL('../../', import.meta.url).href;   // project root (this file sits in src/config/)

export const ARENA_AUDIO = {
  soundsPath: 'data/sounds.json',
  maxVoices: 20,                  // simultaneous one-shot sounds (a pool of pre-made node chains)
  uiVoices: 4,                    // the same for menu sounds (own pool, own bus)
  slots: 16,                      // sources (mech indices) with their own rate limit per sound
  defaultRange: 250,              // m: a sound farther than this is not played (per sound: `range` in the data)
  panner: { model: 'equalpower', distanceModel: 'inverse', refDistance: 12, rolloff: 1, maxDistance: 10000 },
  airAbsorption: { nearHz: 20000, farHz: 3500 },   // low-pass of a sound grows with distance (0 .. its range)
  filterQ: 0.7,
  stealFadeSeconds: 0.012,        // a voice taken over by a more important sound fades out this long first
  rampTau: 0.04,                  // s: time constant of volume changes of loops (no crackle)
  pauseFadeSeconds: 0.06,         // master fade before the context is suspended / after it resumes
  masterRampSeconds: 0.03,
  pitchVarMax: 0.5,               // safety clamp of a sound's pitchVar
  synth: { peak: 0.9, attack: 0.004, release: 0.025, defaultHarmonic: 0.35 },
  steps: {
    minSpeed: 0.8,                // m/s: slower = no steps
    strideLength: 5.5,            // m per step of a heavy mech (interval = stride / speed)
    minInterval: 0.22,            // s
    maxInterval: 0.9,
    rateBase: 0.9,                // playback rate of a step, alternating left / right by +- rateSwing
    rateSwing: 0.05,
    gainAtWalk: 0.8,              // share of the sound's gain at walking speed; grows to gainMax at sprint
    gainMax: 1.1,
    ownGain: 0.55,                // the player's own steps are quieter (the cockpit)
  },
  servo: {
    startThreshold: 0.12,         // torso / pitch motion (share of the max rate) that starts the whine
    kickThreshold: 0.35,          // a fast start also plays the servo kick sound
    kickReset: 0.1,               // the kick can fire again once the motion fell below this
    rateMin: 0.8,
    rateMax: 1.5,
  },
  alarm: { heatWarnShare: 0.82 },   // heat share (of max) where the slow heat beeps start (volumes: data/sounds.json)
  laserHum: { rate: 1 },
  ownHit: { damageRef: 40, minGain: 0.55, maxGain: 1.25 },   // dull hit of the own mech: gain by damage / damageRef
  ownHitWarnCooldown: 0.35,       // s between warning beeps of own hits
  heatMaxFallback: 100,
};
