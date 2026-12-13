// STEEL MEN: Crew - turns the frame's actions into the simulation command, with local aim prediction.
// Torso model (user decision 2026-12-06): A / D (stick X) turns only the legs; the torso keeps its WORLD direction and
// turns on its own (mouse, touch drag / fire buttons, right stick), at most ±twistMax against the legs - when the legs
// turn past the limit, the torso is dragged along at the limit. With settings.controls.legsMode 'strafe' /
// 'strafeAlign' (C2 addendum) A / D steps sideways instead (command strafe), 'strafeAlign' also sets legsAlign.
// The aim input moves an aim target (desired world yaw / pitch); the predicted torso chases it with the simulation's
// own rate limits every drawn frame, so the camera (= torso) turns at once and smoothly. The command carries the
// predicted world torso yaw as the aim target; the simulation applies the same limits and lands on the same angles
// (an AI or a remote client cannot turn faster than the rules allow).
// The legs are predicted at the present (sim state + the time the accumulator is ahead, with the simulation's own leg
// formula) for the ±twistMax limit and the HUD legs indicator.
// Angles: world yaw (0 = -Z, + = left), twist = torso relative to the legs (+ = left), pitch (+ = up), radians.

// Block C4: the energy split target (triangle / preset keys -> setEnergy) goes into every command; the lock button and a
// tap on an enemy marker (requestLock) become the command's lockTarget / lockIndex press.

// Block C8: optional aim assist (AimAssist.js) pulls the aim target onto an enemy's torso and, at 'high', turns the legs
// (a turn command when the player does not turn them); setAimAssist() enables it, the arena sets assistActive per frame
// (touch / gamepad) and passes the simulation to update().

import { approach, approachAngle, angleDiff, clamp, clampAngleAround, wrapAngle } from '../sim/math.js';
import { nextLegYaw, legTurnShare, twistLimit } from '../sim/mech.js';   // [C109] twistLimit: ±pin.twist while downed
import { normalizeEnergy } from '../sim/energy.js';
import { canSpectate, firstSpectate, stepSpectate } from '../sim/spectate.js';
import { AimAssist } from './AimAssist.js';

// Block C20: spectator. Once the own mech is destroyed and the round goes on (team match / free for all), the player
// watches a living mech (teammates; anyone in a free-for-all) - updateSpectate() picks it from the frame's switch
// actions (the fire / lock buttons, a tap) after a short look at the own wreck. Only reads the simulation.

const EVEN = 1 / 3;

/**
 * What A / D, the joystick X axis and the left stick X (action turnX) do (settings.controls.legsMode):
 * TURN = turn the legs; STRAFE = side step, legs keep their yaw; STRAFE_ALIGN = side step and the legs slowly turn
 * towards the torso's world direction (where the player aims).
 */
export const LEGS_MODE = Object.freeze({ TURN: 'turn', STRAFE: 'strafe', STRAFE_ALIGN: 'strafeAlign' });

/** Unknown / missing values fall back to TURN */
export function normalizeLegsMode(mode) {
  return mode === LEGS_MODE.STRAFE || mode === LEGS_MODE.STRAFE_ALIGN ? mode : LEGS_MODE.TURN;
}

export class PlayerController {
  /**
   * @param {object} mech       prepared mech definition (sim.player.def: twistMax, twistRate, pitchUp, pitchDown, pitchRate)
   * @param {number} maxLead    the aim target never runs more than this ahead of the torso (rad)
   * @param {string} [legsMode] LEGS_MODE value (settings.controls.legsMode); missing = 'turn'
   */
  constructor(mech, maxLead, legsMode = LEGS_MODE.TURN) {
    this.mech = mech;
    this.maxLead = maxLead;
    this.energy = { shield: EVEN, weapons: EVEN, move: EVEN };   // energy split target (sum 1)
    this.assist = null;          // AimAssist (block C8) once setAimAssist() was called
    this.assistActive = false;   // set by the arena every frame: the current input source gets the assist
    this.loadoutChoice = -1;     // [C67] team deathmatch: loadout index picked on the respawn screen (-1 = none / not TDM)
    this.setLegsMode(legsMode);
    this.reset();
  }

  /**
   * Aim assist (block C8): cfg = AIM_ASSIST, level = settings.controls.aimAssist ('off' | 'low' | 'medium' | 'high').
   * Can be called again when the setting changes.
   */
  setAimAssist(cfg, level) {
    if (!this.assist) this.assist = new AimAssist(cfg);
    this.assist.setLevel(level);
  }

  /** No assist this frame (paused, a wreck, mouse): drops the target and the leg turn */
  clearAssist() {
    if (this.assist) { this.assist.target = -1; this.assist.turn = 0; this.assist.legsTurning = false; }
  }

  /** Leg turn of the aim assist this frame (0 = none) */
  get assistTurn() { return this.assist ? this.assist.turn : 0; }

  /** Energy split target from the triangle or a preset (any non-negative weights; normalised to sum 1) */
  setEnergy(shield, weapons, move) {
    const e = this.energy;
    e.shield = shield; e.weapons = weapons; e.move = move;
    normalizeEnergy(e, e);
  }

  /** Tap on an enemy marker (touch): lock that mech with the next command */
  requestLock(index) {
    this.lockTap = index;
  }

  /** Settings changed (pause menu): takes effect from the next command */
  setLegsMode(mode) {
    this.legsMode = normalizeLegsMode(mode);
  }

  /** turnX -> command turn (only in TURN mode); without a manual turn the aim assist may turn the legs (C8 'high') */
  turnInput(actions) {
    const manual = this.legsMode === LEGS_MODE.TURN ? clamp(actions.turnX, -1, 1) : 0;
    return manual !== 0 ? manual : this.assistTurn;
  }

  /** turnX -> command strafe (the strafe modes) */
  strafeInput(actions) {
    return this.legsMode === LEGS_MODE.TURN ? 0 : clamp(actions.turnX, -1, 1);
  }

  /** @param {object} [player] sim.player to take the legs / torso from (new round) */
  reset(player = null) {
    if (player?.def) this.mech = player.def;   // [C67] a respawn may bring another loadout (team deathmatch)
    this.legYaw = player ? player.legYaw : 0;               // predicted legs (world)
    this.torsoYaw = player ? wrapAngle(player.legYaw + player.twist) : 0;   // predicted torso = camera (world)
    this.desiredYaw = this.torsoYaw;                         // aim target (world)
    this.pitch = player ? player.pitch : 0;
    this.desiredPitch = this.pitch;
    this.centering = false;  // centre torso requested: chase the legs until there or the player aims again
    this.lockTap = -1;       // tapped enemy waiting for the next command
    this.lastLock = false;   // lockTarget sent with the last command (a tap needs a released tick before it)
    this.setEnergy(EVEN, EVEN, EVEN);   // the simulation starts each round at an even split
    this.assist?.reset();
    this.spectate = -1;      // [C20] mech index being watched (-1 = the own cockpit)
    this.spectateWait = 0;   // [C20] s left before the view moves (own wreck / the watched mech's wreck)
    this.spectateDown = false;   // [C20] the own mech was seen destroyed (the first wait started)
    this.spectateLost = false;   // [C20] the watched mech went down (its wreck is shown before the switch)
  }

  /**
   * [C67] Riding up the lift (team deathmatch): the view faces where the mech stands on the bay - the shaft's yaw, level
   * (legs + twist, pitch of the restored mech). Every frame of the ride, so a network client that got the new pose with a
   * later snapshot than LIFT_START still looks straight. No allocation.
   */
  faceMech(player) {
    this.legYaw = player.legYaw;
    this.torsoYaw = wrapAngle(player.legYaw + player.twist);
    this.desiredYaw = this.torsoYaw;
    this.pitch = player.pitch;
    this.desiredPitch = this.pitch;
    this.centering = false;
  }

  /**
   * [C20] Spectator step (call every frame). dir = -1 / +1 from a switch action this frame, else 0; cfg =
   * ARENA_SPECTATE { delaySeconds (own wreck first), switchSeconds (a watched mech destroyed: its wreck first) }.
   * Returns the mech index to watch, -1 = stay in the own cockpit (alive, still waiting, nobody to watch).
   */
  updateSpectate(sim, dt, dir, cfg) {
    const viewer = sim.playerIndex;
    // [C67] riding up the lift (team deathmatch): back in the own cockpit, like a living mech
    if (sim.mechs[viewer].alive || sim.mechs[viewer].arriving > 0) {
      this.spectate = -1; this.spectateWait = 0; this.spectateDown = false; this.spectateLost = false;
      return -1;
    }
    if (!this.spectateDown) { this.spectateDown = true; this.spectateWait = cfg.delaySeconds; }
    const cur = this.spectate;
    // the watched mech went down: its wreck for a moment, then its killer (free for all) or the next one
    if (cur >= 0 && !this.spectateLost && !canSpectate(sim, viewer, cur)) {
      this.spectateLost = true;
      this.spectateWait = cfg.switchSeconds;
    }
    if (this.spectateWait > 0) {
      this.spectateWait -= dt;
      return cur;
    }
    if (cur < 0) this.spectate = firstSpectate(sim, viewer);
    else if (this.spectateLost) {
      const k = sim.mechs[cur].killer;
      this.spectate = canSpectate(sim, viewer, k) ? k : stepSpectate(sim, viewer, cur, 1);
    } else if (dir !== 0) this.spectate = stepSpectate(sim, viewer, cur, dir);
    this.spectateLost = false;
    return this.spectate;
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
    // [C85 fix] a stunned mech's legs stand (sim stepMechBody); [C109] so do a knocked-down mech's (Monster Hunter)
    if (player.alive && !(player.stun > 0) && !(player.downed > 0)) {
      // the simulation's own leg formula (damaged legs turn slower; strafeAlign turns them towards the torso)
      const align = this.legsMode === LEGS_MODE.STRAFE_ALIGN;
      this.legYaw = nextLegYaw(player.legYaw, this.turnInput(actions), align, wrapAngle(player.legYaw + player.twist),
        player.speed, this.mech, legTurnShare(player), ahead);
    } else {
      this.legYaw = player.legYaw;
    }
    this.clampToLegs();
  }

  /**
   * Torso and aim target at most ±twistMax from the legs (the torso is dragged along at the limit); [C109] ±pin.twist
   * while knocked down (this.twistNow, set by update from the simulation's twistLimit)
   */
  clampToLegs() {
    const max = this.twistNow ?? this.mech.twistMax;
    this.torsoYaw = clampAngleAround(this.torsoYaw, this.legYaw, max);
    this.desiredYaw = clampAngleAround(this.desiredYaw, this.legYaw, max);
  }

  /**
   * Per drawn frame (dt = frame seconds), after predictLegs, before the ticks of that frame. sim = the simulation the
   * view reads (needed by the aim assist; without it, or with assistActive false, there is no assist).
   */
  update(dt, actions, sim = null) {
    const m = this.mech;
    // [C85 fix] stunned by an EMP: the simulation holds torso and pitch, so the view does too (no aim that the next
    // command would only take back; the aim input of the stun is dropped)
    const p = sim?.player;
    // [C109] knocked down (Monster Hunter): the torso at most ±pin.twist off the standing legs, like stepMechBody
    this.twistNow = p ? twistLimit(sim, p) : m.twistMax;
    if (p && p.alive && p.stun > 0) {
      this.torsoYaw = wrapAngle(p.legYaw + p.twist);
      this.desiredYaw = this.torsoYaw;
      this.pitch = p.pitch;
      this.desiredPitch = this.pitch;
      this.centering = false;
      this.clearAssist();
      return;
    }
    if (actions.centerTorso) this.centering = true;
    if (actions.aimYaw !== 0) this.centering = false;
    if (this.centering) this.desiredYaw = this.legYaw;
    else this.desiredYaw = wrapAngle(this.desiredYaw + actions.aimYaw);
    this.desiredPitch += actions.aimPitch;
    if (this.assist && sim && this.assistActive && !this.centering) {
      this.assist.update(sim, this, dt, actions.aimYaw, actions.aimPitch);
    } else this.clearAssist();
    this.desiredYaw = clampAngleAround(this.desiredYaw, this.legYaw, this.twistNow);
    this.desiredYaw = clampAngleAround(this.desiredYaw, this.torsoYaw, this.maxLead);
    this.torsoYaw = approachAngle(this.torsoYaw, this.desiredYaw, m.twistRate * dt);
    this.clampToLegs();
    if (this.centering && this.torsoYaw === this.desiredYaw) this.centering = false;

    this.desiredPitch = clamp(this.desiredPitch, -m.pitchDown, m.pitchUp);   // manual aim (+ assist) added above
    this.desiredPitch = clamp(this.desiredPitch, this.pitch - this.maxLead, this.pitch + this.maxLead);
    this.pitch = approach(this.pitch, this.desiredPitch, m.pitchRate * dt);
  }

  /**
   * Fills the simulation command for one tick (aimYaw = predicted world torso yaw).
   * lockPressed = the lock button was pressed since the last tick (InputManager.lockPressedForTick()).
   */
  fillCommand(cmd, actions, fireLeft, fireRight, lockPressed = false) {
    const key = actions.lockTarget || lockPressed;
    let lock = key, index = -1;
    if (this.lockTap >= 0) {
      if (key) this.lockTap = -1;                  // the button wins over a tap
      else if (this.lastLock) lock = false;        // a released tick first, the tap goes with the next command
      else { lock = true; index = this.lockTap; this.lockTap = -1; }
    }
    this.lastLock = lock;
    cmd.lockTarget = lock;
    cmd.lockIndex = index;
    cmd.loadoutChoice = this.loadoutChoice;   // [C67] loadout for the next arrival (respawn screen), -1 = no change
    const e = this.energy;
    cmd.energy.shield = e.shield;
    cmd.energy.weapons = e.weapons;
    cmd.energy.move = e.move;
    cmd.throttle = clamp(actions.moveY, -1, 1);
    cmd.turn = this.turnInput(actions);
    cmd.strafe = this.strafeInput(actions);
    cmd.legsAlign = this.legsMode === LEGS_MODE.STRAFE_ALIGN;
    cmd.sprint = actions.sprint;
    cmd.aimYaw = this.torsoYaw;
    cmd.aimPitch = this.pitch;
    cmd.fireLeft = fireLeft;
    cmd.fireRight = fireRight;
    cmd.centerTorso = false;   // centring is part of the predicted aim; the flag is for AI / remote commands
    // [C60] service at the building: held or pressed since the last tick (a tap shorter than a tick still counts); the
    // simulation acts on the press edge (sim/service.js serviceCommand)
    cmd.service = actions.service === true || actions.servicePressed === true;
  }
}
