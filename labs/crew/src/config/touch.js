// Touch fire gesture: double tap + hold (src/input/TouchSource.js) and its first-play hint (TouchControlsView).
// The left control (leg joystick) fires the left arm, the right control (torso drag) the right arm: the first touch only
// steers, a quick second tap on the same side, held, steers AND fires that arm until the finger is lifted.
// Distances are fractions of the layout unit u (min(screen w, h) x touchScale), so they scale with the phone.

export const TOUCH_FIRE = {
  tapMaxMs: 250,           // a touch shorter than this (and moved less than tapMaxMoveU) counts as the first tap
  tapMaxMoveU: 0.04,       // max finger travel of the first tap
  doubleTapWindowMs: 300,  // the second touch must start within this after the first tap was lifted
  doubleTapMaxDistU: 0.12, // ...and within this distance of where the first tap started
};

/** First-play hint "2x tap and hold = fire" (shown until the gesture was used once or the time ran out) */
export const TOUCH_HINT = {
  seconds: 15,             // visible this long at most (counted from the first drawn frame), then remembered as seen
  topShare: 0.3,           // vertical position, share of the screen height (clear of HUD at the top and thumbs at the bottom)
  fontPx: 14,
  storageKey: 'touchHintSeen',   // key suffix under STORAGE_PREFIX
};
