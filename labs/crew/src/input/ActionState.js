// STEEL MEN: Crew - one frame of player actions, the common language of all input sources (keyboard + mouse, touch,
// gamepad, gyroscope). Sources write their own ActionState, InputManager merges them into one.
// Axes: moveY -1..1 (forward +), turnX -1..1 (right +). Aim deltas in radians since the last frame
// (aimYaw + = left, aimPitch + = up), already scaled by the sensitivity settings. Edges are true for one frame.

export class ActionState {
  constructor() { this.clear(); }

  clear() {
    this.moveY = 0;
    this.turnX = 0;
    this.sprint = false;
    this.fireLeft = false;
    this.fireRight = false;
    this.aimYaw = 0;
    this.aimPitch = 0;
    // written by GyroSource: fine aim added on top of the finger / mouse aim, radians per frame (+ = left / up, invertY
    // and gyroSens already applied); InputManager adds it to aimYaw / aimPitch
    this.gyroYaw = 0;
    this.gyroPitch = 0;
    this.centerTorso = false;   // edge
    this.pause = false;         // edge
    // fire presses since the last simulation tick (a click shorter than one tick still fires)
    this.fireLeftPressed = false;
    this.fireRightPressed = false;
    // block C4: lock button held + pressed since the last tick (a tap shorter than a tick still locks)
    this.lockTarget = false;
    this.lockPressed = false;
    // block C4 edges: energy preset (balance.energy.presets key or null), release the mouse cursor (PC, no pause)
    this.energyPreset = null;
    this.freeCursor = false;
    // [C60] service at the building (Defense): held + pressed since the last tick (a tap shorter than a tick still
    // counts); the simulation starts / ends the service on the press (sim/service.js serviceCommand)
    this.service = false;
    this.servicePressed = false;
    // [C85] torso / legs slot (Q / E: weapon of the torso / legs part, later a C86 active ability): held + pressed since
    // the last tick (a tap shorter than a tick still fires; InputManager.abilityForTick)
    this.ability1 = false;
    this.ability2 = false;
    this.ability1Pressed = false;
    this.ability2Pressed = false;
    // [C108] shield bash (physical shield arm): held + pressed since the last tick. No source has a default binding
    // (KEYBINDINGS / gamepad / touch: assign it in Settings); raising the shield needs nothing here - it is the shield
    // arm's own fire button (the simulation reads that trigger as "shield up": src/sim/mech.js stepShieldRaise)
    this.shieldBash = false;
    this.shieldBashPressed = false;
    // [C76] building (Defense with structures). Edges (one frame, endFrame clears them) and two held states; what they
    // do depends on the build bar (BuildControl in view/BuildPreview.js), the sources never know it:
    //   buildMenu      edge  open / close the build bar (key, LB, touch toggle)
    //   buildSelect    edge  type index 0.. (-1 none): the energy preset keys / D-pad in their order, touch type icons
    //   buildCycle     edge  +1 / -1 next / previous type (RB = the lock button on the pad)
    //   buildRotate    edge  quarter turns (+ / -, mouse wheel steps add up; key, pad A, touch)
    //   buildPlace     edge  touch "Place" (keyboard / pad place with the fire buttons in the bar)
    //   buildCancel    edge  pad B / touch: close the bar, or cancel the work
    //   buildRepair    edge  repair the aimed structure (key, pad A, touch)
    //   buildDemolish  held  demolish the aimed own structure once held demolishHoldSeconds (key, pad B, touch)
    this.buildMenu = false;
    this.buildSelect = -1;
    this.buildCycle = 0;
    this.buildRotate = 0;
    this.buildPlace = false;
    this.buildCancel = false;
    this.buildRepair = false;
    this.buildDemolish = false;
    // [C79] 'ready' in the first Defense countdown (edge: key, pad Back; touch = a tap on the HUD prompt). It travels with
    // the build edges (cleared / merged with them: InputManager merges a source's per-frame edges only there)
    this.ready = false;
  }

  /** Clears the per-frame parts (aim deltas, edges); held states stay */
  endFrame() {
    this.aimYaw = 0;
    this.aimPitch = 0;
    this.gyroYaw = 0;
    this.gyroPitch = 0;
    this.centerTorso = false;
    this.pause = false;
    this.energyPreset = null;
    this.freeCursor = false;
    this.clearBuildEdges();
  }

  /** [C76] Clears the build edges (buildDemolish is held, it stays) */
  clearBuildEdges() {
    this.buildMenu = false;
    this.buildSelect = -1;
    this.buildCycle = 0;
    this.buildRotate = 0;
    this.buildPlace = false;
    this.buildCancel = false;
    this.buildRepair = false;
    this.ready = false;   // [C79]
  }

  /** [C76] Adds source s's build actions of this frame to this state (InputManager.update merges every source) */
  mergeBuild(s) {
    this.buildMenu = this.buildMenu || s.buildMenu;
    if (s.buildSelect >= 0) this.buildSelect = s.buildSelect;
    this.buildCycle += s.buildCycle;
    this.buildRotate += s.buildRotate;
    this.buildPlace = this.buildPlace || s.buildPlace;
    this.buildCancel = this.buildCancel || s.buildCancel;
    this.buildRepair = this.buildRepair || s.buildRepair;
    this.buildDemolish = this.buildDemolish || s.buildDemolish;
    this.ready = this.ready || s.ready;   // [C79]
  }
}

/** Energy preset action -> balance.energy.presets key (block C4) */
export const ENERGY_PRESET_ACTIONS = Object.freeze({
  energyBalanced: 'balanced',
  energyAttack: 'attack',
  energyDefense: 'defense',
  energySpeed: 'speed',
});

/**
 * [C76] Energy preset (balance.energy.presets key) -> build type index of the same key / D-pad direction in the build
 * bar: the order of ENERGY_PRESET_ACTIONS (keys 1 2 3 4; pad up / left / down / right)
 */
export const BUILD_SELECT_OF_PRESET = Object.freeze(Object.fromEntries(Object.values(ENERGY_PRESET_ACTIONS).map((p, i) => [p, i])));
