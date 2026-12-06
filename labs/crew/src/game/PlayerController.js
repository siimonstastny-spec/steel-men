// STEEL MEN: Crew - turns the frame's actions into the simulation command, with local aim prediction.
// Torso model (user decision 2026-12-06): A / D (stick X) turns only the legs; the torso keeps its WORLD direction and
// turns on its own (mouse, touch drag / fire buttons, right stick), at most ±twistMax against the legs - when the legs
// turn past the limit, the torso is dragged along at the limit.
// The aim input moves an aim target (desired world yaw / pitch); the predicted torso chases it with the simulation's
// own rate limits every drawn frame, so the camera (= torso) turns at once and smoothly. The command carries the
// predicted world torso yaw as the aim target; the simulation applies the same limits and lands on the same angles
// (an AI or a remote client cannot turn faster than the rules allow).
// The legs are predicted at the present (sim state + the time the accumulator is ahead, with the simulation's own leg
// formula) for the ±twistMax limit and the HUD legs indicator.
// Angles: world yaw (0 = -Z, + = left), twist = torso relative to the legs (+ = left), pitch (+ = up), radians.

import { approach, approachAngle, angleDiff, clamp, clampAngleAround, wrapAngle } from '../sim/math.js';
import { legTurnRate } from '../sim/player.js';

export class PlayerController {
  /**
   * @param {object} mech       prepared mech balance (sim.world.mech: twistMax, twistRate, pitchUp, pitchDown, pitchRate)
   * @param {number} maxLead    the aim target never runs more than this ahead of the torso (rad)
   */
  constructor(mech, maxLead) {
    this.mech = mech;
    this.maxLead = maxLead;
    this.reset();
  }

  /** @param {object} [player] sim.player to take the legs / torso from (new round) */
  reset(player = null) {
    this.legYaw = player ? player.legYaw : 0;               // predicted legs (world)
    this.torsoYaw = player ? wrapAngle(player.legYaw + player.twist) : 0;   // predicted torso = camera (world)
    this.desiredYaw = this.torsoYaw;                         // aim target (world)
    this.pitch = player ? player.pitch : 0;
    this.desiredPitch = this.pitch;
    this.centering = false;  // centre torso requested: chase the legs until there or the player aims again
  }

  /** Predicted torso relative to the legs (+ = torso left of the legs) */
  get twist() { return angleDiff(this.legYaw, this.torsoYaw); }

  /** Aim target relative to the predicted torso (HUD marker) */
  get aimLeadYaw() { return angleDiff(this.torsoYaw, this.desiredYaw); }

  /**
   * Legs at the present: the simulation's legs turned on by the current input for `ahead` seconds (the accumulator,
   * i.e. how far real time is ahead of the last tick). Call after adding the frame to the accumulator and again after
   * the ticks of the frame. Derived from the sim state every time, so it never drifts. Drags the torso at the limit.
   */
  predictLegs(player, actions, ahead) {
    const turn = clamp(actions.turnX, -1, 1);
    this.legYaw = wrapAngle(player.legYaw - turn * legTurnRate(player.speed, this.mech) * ahead);
    this.clampToLegs();
  }

  /** Torso and aim target at most ±twistMax from the legs (the torso is dragged along at the limit) */
  clampToLegs() {
    const max = this.mech.twistMax;
    this.torsoYaw = clampAngleAround(this.torsoYaw, this.legYaw, max);
    this.desiredYaw = clampAngleAround(this.desiredYaw, this.legYaw, max);
  }

  /** Per drawn frame (dt = frame seconds), after predictLegs, before the ticks of that frame */
  update(dt, actions) {
    const m = this.mech;
    if (actions.centerTorso) this.centering = true;
    if (actions.aimYaw !== 0) this.centering = false;
    if (this.centering) this.desiredYaw = this.legYaw;
    else this.desiredYaw = wrapAngle(this.desiredYaw + actions.aimYaw);
    this.desiredYaw = clampAngleAround(this.desiredYaw, this.legYaw, m.twistMax);
    this.desiredYaw = clampAngleAround(this.desiredYaw, this.torsoYaw, this.maxLead);
    this.torsoYaw = approachAngle(this.torsoYaw, this.desiredYaw, m.twistRate * dt);
    this.clampToLegs();
    if (this.centering && this.torsoYaw === this.desiredYaw) this.centering = false;

    this.desiredPitch = clamp(this.desiredPitch + actions.aimPitch, -m.pitchDown, m.pitchUp);
    this.desiredPitch = clamp(this.desiredPitch, this.pitch - this.maxLead, this.pitch + this.maxLead);
    this.pitch = approach(this.pitch, this.desiredPitch, m.pitchRate * dt);
  }

  /** Fills the simulation command for one tick (aimYaw = predicted world torso yaw) */
  fillCommand(cmd, actions, fireLeft, fireRight) {
    cmd.throttle = clamp(actions.moveY, -1, 1);
    cmd.turn = clamp(actions.turnX, -1, 1);
    cmd.sprint = actions.sprint;
    cmd.aimYaw = this.torsoYaw;
    cmd.aimPitch = this.pitch;
    cmd.fireLeft = fireLeft;
    cmd.fireRight = fireRight;
    cmd.centerTorso = false;   // centring is part of the predicted aim; the flag is for AI / remote commands
  }
}
