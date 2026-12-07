// STEEL MEN: Crew - aim assist (block C8): client side, part of the local aim prediction (PlayerController). It only
// moves the aim target (desired torso yaw / pitch) and, at the 'high' level, adds a leg turn to the command; the
// simulation sees an ordinary command, so it works the same in single player, as a host and as a network client.
// Settings: settings.controls.aimAssist ('off' | 'low' | 'medium' | 'high'), tuning AIM_ASSIST (src/config/controls.js).
// Active only while the arena says so (touch / gamepad without pointer lock - see Arena.js); the mouse gets none.
//
// Target: a living enemy mech or a standing hostile target (targets mode, C8 addendum: the first mission), visible
// (static-world ray from the eye to its aim point, like the HUD markers), within the level's range and cone around the
// crosshair (= the predicted torso); the closest to the crosshair wins. The current target is kept while it stays
// within the larger keep cone and in sight; another one takes over only when it is clearly closer to the crosshair
// (switchShare). Aim point = a mech's torso centre (def.aimY); a target's 'torso' zone centre, else its body centre.
// Pull: an exponential share of the error per second (strength), at most maxRateDeg per second. A fast manual aim
// (a flick to another target) suspends the pull for that frame. No allocation per frame.

import { angleDiff, clamp, wrapAngle, yawOf, DEG_TO_RAD } from '../sim/math.js';
import { castSegment, createHit } from '../sim/raycast.js';
import { TEAM } from '../sim/world.js';

const MIN_AIM_DISTANCE = 1;   // m: the pitch is computed over at least this ground distance (no division by ~0)
const AIM_ZONE = 'torso';     // target shape zone aimed at (else the centre of all zones)

/** Aim height of a target kind (prepared kind: shape.zones[].box), cached per kind object (computed once) */
const kindAimY = new WeakMap();
function targetAimY(kind) {
  let y = kindAimY.get(kind);
  if (y !== undefined) return y;
  const zones = kind.shape.zones;
  let lo = Infinity, hi = -Infinity;
  for (const z of zones) {
    if (z.id === AIM_ZONE) { lo = z.box[1]; hi = z.box[4]; break; }
    lo = Math.min(lo, z.box[1]); hi = Math.max(hi, z.box[4]);
  }
  y = Number.isFinite(lo) ? (lo + hi) / 2 : 0;
  kindAimY.set(kind, y);
  return y;
}

export class AimAssist {
  /** @param {object} cfg AIM_ASSIST (src/config/controls.js) */
  constructor(cfg) {
    this.cfg = cfg;
    this.hit = createHit();
    this.k = { cone: 0, keepCone: 0, range: 0, strength: 0, maxRate: 0, turnLegs: false };
    this.override = cfg.overrideDegPerSec * DEG_TO_RAD;
    this.legsBeyond = cfg.turnLegsBeyondDeg * DEG_TO_RAD;
    this.legsStop = cfg.turnLegsStopDeg * DEG_TO_RAD;
    this.level = 'off';
    this.on = false;
    this.best = -1; this.bestIsMech = true; this.bestOff = Infinity;   // scratch of choose()
    this.dist = 0; this.yaw = 0; this.pitchTo = 0;                      // last bearing
    this.reset();
  }

  /** Level from the settings (unknown = off); takes effect at once */
  setLevel(level) {
    const L = this.cfg.levels[level];
    this.on = !!L;
    this.level = L ? level : 'off';
    if (L) {
      const k = this.k;
      k.cone = L.coneDeg * DEG_TO_RAD;
      k.keepCone = L.keepConeDeg * DEG_TO_RAD;
      k.range = L.range;
      k.strength = L.strength;
      k.maxRate = L.maxRateDeg * DEG_TO_RAD;
      k.turnLegs = L.turnLegs === true;
    }
    this.reset();
  }

  /** New round / assist off: no target, no leg turn */
  reset() {
    // what is assisted - also for the HUD / debugging: a mech index (targetIsMech) or a sim.targets index; -1 = none
    this.target = -1;
    this.targetIsMech = true;
    this.timer = 0;          // s until the next target choice / line-of-sight check
    this.turn = 0;           // leg turn command of this frame (0 = none; + = right, as the command)
    this.legsTurning = false;
    this.ax = 0; this.ay = 0; this.az = 0;   // aim point of the last aim() call (world)
  }

  /**
   * Aim point of candidate i (isMech: sim.mechs, else sim.targets) into this.ax / ay / az; false when it is not a
   * valid foe (destroyed, own team, the player itself).
   */
  aim(sim, p, isMech, i) {
    if (isMech) {
      const o = sim.mechs[i];
      if (!o || o === p || !o.alive || o.team === p.team) return false;
      this.ax = o.x; this.ay = o.def.aimY; this.az = o.z;
      return true;
    }
    const t = sim.targets?.[i];
    if (!t || !t.alive || t.team === p.team) return false;
    this.ax = t.x; this.ay = targetAimY(t.kind); this.az = t.z;
    return true;
  }

  /** Bearing (yaw, pitch) from the player's eye to the last aim point, and the ground distance, into this.* */
  bearing(sim, p) {
    const dx = this.ax - p.x, dz = this.az - p.z;
    this.dist = Math.sqrt(dx * dx + dz * dz);
    this.yaw = yawOf(dx, dz);
    this.pitchTo = Math.atan2(this.ay - sim.rules.mech.eyeHeight, Math.max(this.dist, MIN_AIM_DISTANCE));
  }

  /** Larger of the yaw / pitch offsets of the last bearing from the crosshair (torso yaw / pitch) */
  offCrosshair(ctl) {
    return Math.max(Math.abs(angleDiff(ctl.torsoYaw, this.yaw)), Math.abs(this.pitchTo - ctl.pitch));
  }

  /** Static-world line of sight from the eye to the last aim point */
  visible(sim, p) {
    const ey = sim.rules.mech.eyeHeight;
    return !castSegment(sim, p.x, ey, p.z, this.ax, this.ay, this.az, TEAM.NONE, this.hit);
  }

  /** Scans one list (mechs or targets) for a candidate closer to the crosshair than this.bestOff (skips the current) */
  scan(sim, p, ctl, isMech, count, curIsMech, cur) {
    const k = this.k;
    for (let i = 0; i < count; i++) {
      if (i === cur && isMech === curIsMech) continue;
      if (!this.aim(sim, p, isMech, i)) continue;
      this.bearing(sim, p);
      if (this.dist > k.range) continue;
      const off = this.offCrosshair(ctl);
      if (off > k.cone || off >= this.bestOff) continue;
      if (!this.visible(sim, p)) continue;
      this.best = i; this.bestIsMech = isMech; this.bestOff = off;
    }
  }

  /** Target choice (every retargetSeconds): keeps the current one unless lost or another is clearly closer */
  choose(sim, p, ctl) {
    const k = this.k;
    let cur = -1, curOff = Infinity;
    const curIsMech = this.targetIsMech;
    if (this.target >= 0 && this.aim(sim, p, curIsMech, this.target)) {
      this.bearing(sim, p);
      const off = this.offCrosshair(ctl);
      if (off <= k.keepCone && this.dist <= k.range && this.visible(sim, p)) { cur = this.target; curOff = off; }
    }
    this.best = -1; this.bestIsMech = true; this.bestOff = Infinity;
    this.scan(sim, p, ctl, true, sim.mechs.length, curIsMech, cur);
    if (sim.targets) this.scan(sim, p, ctl, false, sim.targets.length, curIsMech, cur);
    if (cur >= 0 && !(this.best >= 0 && this.bestOff < curOff * this.cfg.switchShare)) {
      this.target = cur; this.targetIsMech = curIsMech;
    } else {
      this.target = this.best; this.targetIsMech = this.bestIsMech;
    }
  }

  /**
   * One drawn frame, after the manual aim was added to ctl.desiredYaw / desiredPitch (before the controller's limits).
   * @param {object} sim       the simulation the view reads (single player / host / client mirror)
   * @param {object} ctl       PlayerController (legYaw, torsoYaw, pitch, desiredYaw, desiredPitch)
   * @param {number} dt        frame seconds
   * @param {number} manualYaw this frame's manual aim (rad), manualPitch likewise
   */
  update(sim, ctl, dt, manualYaw, manualPitch) {
    this.turn = 0;
    const p = sim.player;
    if (!this.on || !p.alive || !(dt > 0)) { this.target = -1; this.legsTurning = false; return; }
    const k = this.k;
    this.timer -= dt;
    if (this.timer <= 0) {
      this.timer = this.cfg.retargetSeconds;
      this.choose(sim, p, ctl);
    }
    if (this.target < 0) { this.legsTurning = false; return; }
    if (!this.aim(sim, p, this.targetIsMech, this.target)) { this.target = -1; this.legsTurning = false; return; }
    this.bearing(sim, p);
    if (this.offCrosshair(ctl) > k.keepCone || this.dist > k.range) { this.target = -1; this.legsTurning = false; return; }

    // pull the aim target towards the torso of the target (not while the player flicks the aim away)
    const manualRate = Math.max(Math.abs(manualYaw), Math.abs(manualPitch)) / dt;
    if (manualRate <= this.override) {
      const share = 1 - Math.exp(-k.strength * dt);
      const maxStep = k.maxRate * dt;
      ctl.desiredYaw = wrapAngle(ctl.desiredYaw + clamp(angleDiff(ctl.desiredYaw, this.yaw) * share, -maxStep, maxStep));
      ctl.desiredPitch += clamp((this.pitchTo - ctl.desiredPitch) * share, -maxStep, maxStep);
    }

    // high: the legs follow, so the torso never runs into its ±twistMax limit
    if (k.turnLegs) {
      const off = angleDiff(ctl.legYaw, this.yaw);   // + = target left of the legs
      const a = Math.abs(off);
      if (a > this.legsBeyond) this.legsTurning = true;
      else if (a < this.legsStop) this.legsTurning = false;
      if (this.legsTurning) this.turn = clamp(-off * this.cfg.turnLegsGain, -1, 1);
    }
  }
}
