// STEEL MEN: Crew - constants of the player on foot (block C94, campaign K5): the view (src/view/OnFootView.js), the look
// control (src/input/onFootControl.js) and the arena's switch / systems start after boarding (src/game/Arena.js).
// Gameplay numbers (speeds, stagger, radius) are balance: data/balance.json modes.campaign.onFoot (src/sim/onFoot.js).
// To be re-exported through src/config.js by the coordinator (docs/notes/c94-on-foot.md); until then imported directly.

/** First person on foot (OnFootView) */
export const ON_FOOT_VIEW = Object.freeze({
  eyeHeight: 1.65,        // m over the ground
  fovDeg: 72,             // camera fov on foot (the cockpit's comes back when the player boards)
  // walk bob (x settings.controls.walkBob = the camera motion comfort setting; 0 = none)
  bobStepLength: 1.5,     // m per step (one dip per step)
  bobHeight: 0.05,        // m dip at full speed
  bobRollDeg: 0.6,        // roll per step at full speed
  bobSpeedRef: 5.6,       // m/s of the full bob (= run speed)
  // shake of a near blast (sim.onFoot.jolt 0..1 x walkBob): offsets fading over shakeSeconds
  shakeSeconds: 0.7,
  shakeMeters: 0.12,      // position offset at jolt 1
  shakePitchDeg: 1.8,     // look kick at jolt 1
  shakeHz: 17,            // reduced effects (effect density below fullShakeScale): a smooth sine instead of random jitter
  fullShakeScale: 0.6,
  viewSeed: 94,           // the shake's own generator (never the simulation's)
  // the arena root while on foot gets this class; the HUD then shows only the mission objective / marker / subtitles
  rootClass: 'smc-onfoot',
});

/** Look control on foot (OnFootControl): the input layer's aim deltas x lookScale (the mouse / touch / pad sensitivities apply) */
export const ON_FOOT_INPUT = Object.freeze({
  lookScale: 1,
});

/** After the boarding outro (script outroBoot): the cockpit's systems start (C39 boot), then the mission ends */
export const ON_FOOT_BOARDING = Object.freeze({
  holdSeconds: 2.5,       // s the open cockpit stays on screen after the start before the result screen
});
