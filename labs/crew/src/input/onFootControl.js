// STEEL MEN: Crew - the action layer on foot (block C94, campaign K5): turns the merged actions (keyboard + mouse, touch,
// gamepad, gyroscope - the same ActionState the mech reads) into the pedestrian's command. No devices here.
//   W / S, left stick, touch joystick Y = moveY   -> forward / back (cmd.throttle)
//   A / D, left stick, touch joystick X = turnX   -> side steps (cmd.strafe; on foot A / D strafe, they do not turn)
//   sprint (Shift, pad, touch joystick pushed far) -> run (cmd.sprint)
//   mouse / right stick / touch drag / gyro = aimYaw / aimPitch -> free look (cmd.aimYaw / aimPitch in the world)
// Weapons, lock, energy, slots and building do nothing on foot (the command keeps them off). Keys only through
// KEYBINDINGS (the arena's keyboard source); nothing new to bind.
//
//   const ctl = new OnFootControl(ON_FOOT_INPUT);
//   ctl.reset(sim.onFoot);            // the pedestrian appeared (start, exitMech): look where it looks
//   ctl.update(actions, maxPitch);    // once per frame (immediate look, before the ticks)
//   ctl.fill(cmd, actions);           // per tick: the command
import { clearCommand } from '../sim/mech.js';
import { clamp, wrapAngle } from '../sim/math.js';

export class OnFootControl {
  /** @param {{ lookScale: number }} cfg  ON_FOOT_INPUT */
  constructor(cfg) {
    this.cfg = cfg;
    this.yaw = 0;     // look yaw in the world (rad, 0 = -Z, + = left)
    this.pitch = 0;   // look pitch (rad, + = up)
  }

  /** Look as the pedestrian looks now ({ yaw, pitch }: sim.onFoot) */
  reset(foot) {
    this.yaw = Number.isFinite(foot?.yaw) ? foot.yaw : 0;
    this.pitch = Number.isFinite(foot?.pitch) ? foot.pitch : 0;
  }

  /** This frame's look (aim deltas of the actions; maxPitch = the simulation's limit, sim.onFoot.maxPitch) */
  update(actions, maxPitch) {
    const k = this.cfg.lookScale;
    this.yaw = wrapAngle(this.yaw + actions.aimYaw * k);
    this.pitch = clamp(this.pitch + actions.aimPitch * k, -maxPitch, maxPitch);
  }

  /** The command of one tick: walk / strafe / run + the look; nothing else */
  fill(cmd, actions) {
    clearCommand(cmd);
    cmd.throttle = clamp(actions.moveY, -1, 1);
    cmd.strafe = clamp(actions.turnX, -1, 1);
    cmd.sprint = actions.sprint === true;
    cmd.aimYaw = this.yaw;
    cmd.aimPitch = this.pitch;
  }
}
