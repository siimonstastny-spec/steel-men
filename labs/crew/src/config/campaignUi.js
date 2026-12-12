// [C93] Story parts of the mercenary campaign: the radio (portrait, name, subtitle), the choice screen after a mission (and the
// ending), the cutscene player. The code knows no character / choice / cutscene id: those are data (data/campaign.json,
// data/campaign/cutscenes/<id>.json). Re-exported from src/config.js (the coordinator adds the line).
//
// Settings the player changes (settings.audio, src/config/audio.js): radio (subtitles on / off), subtitleSize (SUBTITLE_SIZES).

/** Radio messages during a mission (src/view/campaign/Radio.js) */
export const CAMPAIGN_RADIO = Object.freeze({
  merc: 'merc',                 // speaker id of the mercenary himself / herself (portrait from the campaign save)
  genderSuffix: true,           // the mercenary's line `<key>.m` / `<key>.f` wins over `<key>` when that text exists (Czech grammar)
  secondsPerChar: 0.065,        // duration of a message = characters x this, clamped to [minSeconds, maxSeconds]
  minSeconds: 2.5,
  maxSeconds: 9,
  gapSeconds: 0.35,             // empty radio between two messages
  fadeSeconds: 0.22,            // fade in / out of the window
  maxQueue: 12,                 // more queued messages = the oldest waiting one is dropped (a burst never piles up)
  endWaitMaxSeconds: 25,        // [C98 QA2] a won mission waits for the queued lines to play out (Arena), at most this long
  endWaitPollMs: 100,           // ... checking the radio this often (real time, view only)
  portraitPx: 56,               // portrait frame width (PORTRAIT_VIEW.heightShare applies)
  textPx: 15,                   // subtitle font size at subtitleSize 'medium' (x CAMPAIGN_SUBTITLE_SCALE)
  namePx: 11,                   // speaker name font size (x the same scale)
  // Placement: bottom centre, above the touch controls' height and below the crosshair (never over the screen centre).
  bottomShare: 0.17,            // share of the view height from the bottom edge (plus the safe area)
  widthShare: 0.46,             // share of the view width at most
  maxWidthPx: 560,
  zIndex: 6,                    // inside the arena root: above the HUD layer, below pause / boot overlays
  accent: '#c9ced3',            // frame line colour (the HUD's bar colour; a faction hue may be passed as `accent`)
  opacitySteps: 40,             // DOM opacity written in these steps (no string per frame)
});

/** Subtitle size scale per settings.audio.subtitleSize value (keys = SUBTITLE_SIZES of config/audio.js) */
export const CAMPAIGN_SUBTITLE_SCALE = Object.freeze({ small: 0.85, medium: 1, large: 1.25, huge: 1.55 });

/** Choice screen after a mission and the ending (src/ui/CampaignChoice.js) */
export const CAMPAIGN_CHOICE = Object.freeze({
  portraitPx: 150,              // the speaker of the choice (who it is about / who gives the order)
  optionPortraitPx: 44,         // an option's own speaker (ending: Mion / Kowacz)
  mercPortraitPx: 64,           // the mercenary beside the options
  zIndex: 40,                   // over the arena (pause 31, in-game settings 32) and the menu
  // Menu keys (not remappable, like every menu / dialog: ChoiceDialog.js): move between the options and confirm
  keys: Object.freeze({
    prev: Object.freeze(['ArrowLeft', 'ArrowUp', 'KeyA', 'KeyW']),
    next: Object.freeze(['ArrowRight', 'ArrowDown', 'KeyD', 'KeyS']),
    confirm: Object.freeze(['Enter', 'NumpadEnter', 'Space']),
  }),
  // Gamepad (standard mapping): d-pad / left stick move, A confirms. A button held when the screen opens does nothing
  // until it is released (no choice by accident straight from the mission).
  pad: Object.freeze({ confirm: 0, prev: Object.freeze([12, 14]), next: Object.freeze([13, 15]), axis: 0, axisY: 1, axisDead: 0.55,
    repeatSeconds: 0.32 }),
  openDelaySeconds: 0.6,        // no confirm at all this long after opening (a held click / tap from the mission)
  endingRewardPx: 96,           // the finale reward portrait on the epilogue card
});

/** Cutscene player (src/view/campaign/Cutscene*.js, data data/campaign/cutscenes/<id>.json) */
export const CAMPAIGN_CUTSCENE = Object.freeze({
  dir: 'data/campaign/cutscenes/',   // from the project root (CAMPAIGN_ROOT_URL)
  version: 1,
  idPattern: /^[a-z][a-z0-9_]{0,31}$/,
  units: Object.freeze(['m', 'arena']),   // point units: metres, or x / z as a share of the arena half size (-1..1; y stays metres)
  limits: Object.freeze({ minKeys: 2, maxKeys: 32, maxSeconds: 120, maxSubtitles: 24, minFov: 15, maxFov: 100, maxCoord: 5000 }),
  defaults: Object.freeze({ fov: 55, fadeIn: 0.8, fadeOut: 0.8, units: 'm' }),
  // Baked camera path: samples per second of cutscene time, by graphics quality (Graphics.getRenderSettings().quality);
  // the camera is linearly interpolated between samples. Lower = less memory on weak devices, smooth enough at 30 FPS.
  samplesPerSecond: Object.freeze({ full: 60, medium: 40, reduced: 24, custom: 40 }),
  tension: 0.5,                 // Catmull-Rom (centripetal-free, uniform) tension of the camera curves
  skipHoldSeconds: 0.9,         // keyboard / pad: hold this long to skip (progress ring on the hint)
  skipKeys: Object.freeze(['Space', 'Enter', 'NumpadEnter', 'Escape']),
  skipPadButtons: Object.freeze([0, 1, 9]),   // A, B, Start
  touchConfirmSeconds: 3,       // phone: a tap shows "tap again to skip" for this long
  skipFadeSeconds: 0.35,        // skip = fade to black this fast, then done
  blackSeconds: 0.2,            // black hold at the end before the promise resolves
  letterboxShare: 0.09,         // black bars top / bottom (share of the view height); 0 = none
  hudHiddenClass: 'smc-cutscene-on',   // class on the root while playing (hides .smc-hud, .smc-touch, the cockpit DOM)
  zIndex: 30,                   // below the pause card (31)
  maxDt: 0.1,                   // s: one frame advances at most this (a hidden tab does not jump to the end)
});
