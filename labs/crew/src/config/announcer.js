// STEEL MEN: Crew - announcer (voice alerts) and the HUD alert strips (block C59). What is announced when, the classes,
// cooldowns and thresholds are data/announcements.json; these are the engine numbers. Re-exported by src/config/audio.js
// (so src/config.js already has them; the coordinator may move the re-export into src/config.js).

/** Settings values of settings.audio.voice: the speakers with files + 'off' (earcon and visual only). Same speakers as the RTS. */
export const ANNOUNCER_VOICES = ['female', 'male', 'off'];

export const ANNOUNCER = {
  dataPath: 'data/announcements.json',
  voices: ['female', 'male'],      // speakers with files (Kokoro af_heart = 3, am_michael = 16: tools/crew-voice-lines.json)
  voiceOff: 'off',
  defaultVoice: 'female',
  // voice file per source of the line (announcements[id].src): Crew's own lines / the RTS lines copied by the sync
  voicePaths: {
    crew: 'sounds/crew/voice/{voice}/{id}.wav',
    rts: 'sounds/rts/voice/{voice}/{id}.wav',
  },
  preview: { src: 'crew', id: 'systemsOnline' },   // played when the voice is changed in the Settings screen
  previewEarcon: 'alert.earcon.info',              // ... and this earcon for 'off'
  previewTailSec: 0.15,                            // over the paused arena: the context sleeps again this long after the sample
  // queue (one announcement at a time, like the RTS Announcer)
  maxQueue: 3,                     // waiting announcements
  voiceGapSec: 0.06,               // pause between the earcon and the voice
  gapSec: 0.25,                    // pause between two announcements
  minDurationSec: 0.3,             // an announcement that played nothing still blocks the queue this long
  // ducking of the effects bus while an announcement plays (a class / announcement may set its own duckGain)
  duckGain: 0.35,
  duckAttackSec: 0.08,
  duckReleaseSec: 0.45,
  // radio / walkie-talkie voice (RTS AUDIO.radioPresets.default)
  radio: {
    highpassHz: 300, lowpassHz: 3400, q: 0.7,   // band-pass of the voice
    drive: 2.2,                    // soft clipping of the WaveShaper (0 = clean)
    shaperSamples: 1024,
    noiseGain: 0.025,              // hiss under the voice (white noise through the same band-pass)
    noiseSeconds: 1.5,             // length of the looped noise buffer (made once)
    leadSec: 0.09,                 // the voice starts this long after the opening click
    tailSec: 0.03,                 // the closing click this long after the voice ends
    click: { seconds: 0.035, freq: 2200, q: 1.5, gain: 0.35 },   // squelch click: decaying noise through a band-pass
  },
  voiceGain: 1,                    // voice level on the alerts bus (volume: settings.audio.alerts)
  alertVoices: 2,                  // one-shot voices of the alerts bus (earcons)
};

/** Visual alerts on the HUD glass (src/view/HudAlerts.js) */
export const HUD_ALERTS = {
  maxStrips: 2,                    // strips shown at once (a new one replaces the oldest; the same id refreshes its strip)
  showSec: { critical: 4, warning: 2.5, info: 2.5 },   // how long a strip stays, per announcement class
  fadeSec: 0.3,                    // CSS fade of a strip / the banner
  bannerSec: 2.2,                  // big round-end text (VICTORY / DEFEAT); shorter than the round-end delay of the sim
  vignetteMax: 0.6,                // opacity of the red edge at full effect density (x Graphics effectScale)
  vignetteMinScale: 0.25,          // below this effect density the vignette stays off (weak devices)
  topShare: 20,                    // % of the view height: strips start here at least (below the top panels)
  topPx: 66,                       // ... or this far below the top inset x HUD text scale (the larger wins)
  levelsAll: ['full', 'light'],    // HUD levels that show every class; others ('clear' = visor only) show only critical
  // look (hudAlertsStyles.js -> CSS variables on .smc-alerts / the banner / the vignette)
  colors: { critical: '#ff5040', warning: '#ffa63a', info: '#8fe6d6', draw: '#e6e9ec' },   // info = default of the glass glow
  markBlinkSec: 0.5,               // blink period of a critical status mark
  textBlinkSec: 0.6,               // blink period of a critical strip text
  bannerFontPx: 44,                // banner font size x HUD text scale
  vignetteFadeSec: 0.4,            // vignette fade out
  vignettePulseSec: 1.6,           // vignette pulse period
  vignettePulseLow: 0.55,          // pulse low point = opacity x this
  vignetteBlurPx: 140,             // inset box-shadow blur of the red edge
  vignetteSpreadPx: 40,            // ... and its spread
  vignetteColor: 'rgba(230, 30, 20, 0.9)',
};
