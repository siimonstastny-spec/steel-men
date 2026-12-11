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
  }
}

/** Energy preset action -> balance.energy.presets key (block C4) */
export const ENERGY_PRESET_ACTIONS = Object.freeze({
  energyBalanced: 'balanced',
  energyAttack: 'attack',
  energyDefense: 'defense',
  energySpeed: 'speed',
});
