// STEEL MEN: Crew - block C85: torso / legs slot (Q / E, actions ability1 / ability2) outside the simulation: gamepad
// buttons, touch buttons, HUD readout. The simulation's numbers (burst interval, stand speed, legs arc, splash, stun,
// ammo per weapon) are balance data (data/balance.json auxWeapons), the RTS -> Crew conversion is data/loadout.json
// auxWeapons. Re-exported by src/config.js (import from there).

/**
 * Gamepad buttons (standard mapping) of the two slots (fix C85, review defect 1). Every button of the standard mapping
 * is taken (ARENA_INPUT.gamepad: A / B / X / LB build + service, RB lock, Y centre torso, L3 sprint, Back ready,
 * Start pause, D-pad presets; Home 16 is the system's), R3 (11) was the last free one. So both slots share R3:
 *   R3 alone             = torso slot (ability1)
 *   hold Y + press R3    = legs slot (ability2); Y (centreTorso) aligns the torso with the legs on its press, which a
 *                          legs weapon needs anyway (AUX_STATUS.ARC: torso within legArcDeg of the legs)
 * Nothing of the Defense building (B cancel / demolish, A rotate / repair) is used any more. ARENA_INPUT.gamepad.ability1 /
 * ability2 (a plain button index each, coordinator) override this pair when set (GamepadSource).
 */
export const AUX_GAMEPAD = Object.freeze({ button: 11, legsModifier: 3 });

/**
 * Touch buttons of the two slots (from the bottom-right like CONTROL_LAYOUT.service, shares of u; mirrored with
 * leftHanded). Shown and hit-tested only while the slot holds something (TouchSource.setAuxButtons).
 * Index 0 = torso (ability1), 1 = legs (ability2).
 */
export const AUX_TOUCH = Object.freeze([
  Object.freeze({ x: 0.62, y: 0.56, r: 0.065 }),
  Object.freeze({ x: 0.6, y: 0.38, r: 0.065 }),
]);

/**
 * HUD slot readout (HudCombat): cooldown shown rounded up to whole steps of cooldownStep s (whole seconds: no decimal
 * separator to localise; the text changes only when the shown value does). Size / look in the arena stylesheet
 * (src/view/arenaStyles.js .smc-aux-*). dimOpacity = a row whose slot is not ready (.smc-aux-dim). impactStep = the
 * howitzer's "impact in {s} s" counts down in whole steps of this many s (fix C85, review defect 5).
 * [C85 QA fix] The rows sit in the crosshair group (.smc-aux, every HUD level and cockpit), centred under the arm status
 * boxes / hit arcs (src/view/cockpit/hudFit.js fitAuxBox): widthPx x rowPx per row = design CSS px at text scale 1 (the
 * fit's box and the stylesheet use the same numbers). When the energy triangle (+ its corner icons: triMarginShare of
 * the triangle rect's larger side around it) would be under them, they go above the crosshair group instead.
 */
export const AUX_HUD = Object.freeze({
  cooldownStep: 1,
  dimOpacity: 0.7,
  impactStep: 1,
  widthPx: 230,
  rowPx: 16,
  triMarginShare: 0.35,
});

/**
 * [C85 fix] Slot weapon effects (src/view/EffectsView.js, batched; counts x the graphics effect density, at least the
 * *Min): a ray's trace (laser colour of the side) for raySeconds, the EMP blast as a flat ring growing from 0 to the
 * radius over empSeconds and fading (additive, empColor), empRingWidth = ring width as a share of the radius,
 * empSegments = ring segments; the ring lies at the event's height (the blasting mech's aim height, EMP_BLAST y).
 */
export const AUX_FX = Object.freeze({
  raySeconds: 0.15,
  rayWidth: 0.3,
  rayMax: 16,
  rayMin: 4,
  empSeconds: 0.7,
  empRingWidth: 0.12,
  empSegments: 48,
  empColor: '#7fd8ff',
  empMax: 4,
  empMin: 1,
});
