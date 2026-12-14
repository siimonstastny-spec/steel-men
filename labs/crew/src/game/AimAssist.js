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
// Breaking away (block C23): the manual aim's part away from the target (projection on the error direction) gets no
// pull that frame; summed over frames (fading while holding) it lets the target go at breakAwayDeg, and a target let
// go (also by leaving the keep cone) is skipped by the target choice for releaseSeconds - it cannot snap back.

// Block C25: monsters of the Defense mode are targets like enemy mechs (aim point = their body centre, monsterAimY, the
// same as the lock); the C23 rules are unchanged. A monster target is remembered by its id (pool slots are reused).

import { angleDiff, clamp, wrapAngle, yawOf, DEG_TO_RAD } from '../sim/math.js';
import { castSegment, createHit } from '../sim/raycast.js';
import { TEAM } from '../sim/world.js';
import { monsterSlot, monsterAimY } from '../sim/monsterRef.js';
import { hiddenForTargets } from '../sim/monsterSig.js';   // [C112] import-free (no cycle through monsters.js)
import { groundAt } from '../sim/barriers.js';   // [C68] sunken bunker floor / ramps
import { hiddenFrom } from '../sim/activeAbilities.js';   // [C86] no assist onto a cloaked enemy

const MIN_AIM_DISTANCE = 1;   // m: the pitch is computed over at least this ground distance (no division by ~0)
const AIM_ZONE = 'torso';     // target shape zone aimed at (else the centre of all zones)
/** What AimAssist.target refers to */
export const KIND = Object.freeze({ MECH: 0, TARGET: 1, MONSTER: 2 });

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
    this.awayDead = cfg.awayDeadDegPerSec * DEG_TO_RAD;   // [C23]
    this.breakAway = cfg.breakAwayDeg * DEG_TO_RAD;
    this.level = 'off';
    this.on = false;
    this.best = -1; this.bestKind = KIND.MECH; this.bestOff = Infinity;   // scratch of choose()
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
    // what is assisted - also for the HUD / debugging: a mech index (targetKind MECH, targetIsMech), a sim.targets index
    // (TARGET) or a monster id ([C25] MONSTER: the id, not the pool slot - slots are reused); -1 = none
    this.target = -1;
    this.targetKind = KIND.MECH;
    this.targetIsMech = true;
    this.timer = 0;          // s until the next target choice / line-of-sight check
    this.turn = 0;           // leg turn command of this frame (0 = none; + = right, as the command)
    this.legsTurning = false;
    this.ax = 0; this.ay = 0; this.az = 0;   // aim point of the last aim() call (world)
    // [C23] breaking away: summed manual aim away from the target (rad), the target let go and how long it stays so
    this.awaySum = 0;
    this.released = -1;
    this.releasedKind = KIND.MECH;
    this.releaseTimer = 0;
  }

  /** Current target (index / monster id + kind); keeps targetIsMech in step */
  setTarget(i, kind) {
    this.target = i;
    this.targetKind = kind;
    this.targetIsMech = kind === KIND.MECH;
  }

  /** [C23] Lets the current target go: no pull, the target choice skips it for releaseSeconds */
  release() {
    this.released = this.target;
    this.releasedKind = this.targetKind;
    this.releaseTimer = this.cfg.releaseSeconds;
    this.target = -1;
    this.legsTurning = false;
    this.awaySum = 0;
  }

  /**
   * Aim point of candidate i (kind MECH: sim.mechs index, TARGET: sim.targets index, MONSTER: monster id) into
   * this.ax / ay / az; false when it is not a valid foe (destroyed / dying, own team, the player itself).
   */
  aim(sim, p, kind, i) {
    if (kind === KIND.MECH) {
      const o = sim.mechs[i];
      // [C86] a cloaked enemy (not revealed) is no target: the assist would give it away
      if (!o || o === p || !o.alive || o.team === p.team || hiddenFrom(o, p.team)) return false;
      this.ax = o.x; this.ay = o.def.aimY + groundAt(sim.world.arena, o.x, o.z) + o.alt; this.az = o.z;   // [C68] [C86] alt
      return true;
    }
    if (kind === KIND.MONSTER) return this.aimMonster(sim, p, monsterSlot(sim, i));
    const t = sim.targets?.[i];
    if (!t || !t.alive || t.team === p.team) return false;
    this.ax = t.x; this.ay = targetAimY(t.kind); this.az = t.z;
    return true;
  }

  /** [C25] Aim point of the monster in pool slot `slot` (its body centre, monsterAimY, like the lock); false = none */
  aimMonster(sim, p, slot) {
    const pool = sim.monsters;
    if (!pool || slot < 0 || pool.team === p.team) return false;
    const m = pool.list[slot];
    if (!m || !m.alive) return false;
    if (hiddenForTargets(sim, m)) return false;   // [C112] under the ground / sea: no target
    this.ax = m.x; this.ay = monsterAimY(sim, m); this.az = m.z;
    return true;
  }

  /** Bearing (yaw, pitch) from the player's eye to the last aim point, and the ground distance, into this.* */
  bearing(sim, p) {
    const dx = this.ax - p.x, dz = this.az - p.z;
    this.dist = Math.sqrt(dx * dx + dz * dz);
    this.yaw = yawOf(dx, dz);
    const ey = sim.rules.mech.eyeHeight + groundAt(sim.world.arena, p.x, p.z) + p.alt;   // [C68] floor / ramp; [C86] alt
    this.pitchTo = Math.atan2(this.ay - ey, Math.max(this.dist, MIN_AIM_DISTANCE));
  }

  /** Larger of the yaw / pitch offsets of the last bearing from the crosshair (torso yaw / pitch) */
  offCrosshair(ctl) {
    return Math.max(Math.abs(angleDiff(ctl.torsoYaw, this.yaw)), Math.abs(this.pitchTo - ctl.pitch));
  }

  /** Static-world line of sight from the eye to the last aim point */
  visible(sim, p) {
    const ey = sim.rules.mech.eyeHeight + groundAt(sim.world.arena, p.x, p.z) + p.alt;   // [C68] [C86] alt
    return !castSegment(sim, p.x, ey, p.z, this.ax, this.ay, this.az, TEAM.NONE, this.hit);
  }

  /**
   * Scans one list for a candidate closer to the crosshair than this.bestOff (skips the current): MECH / TARGET by index
   * (count = list length), MONSTER by pool slot (candidate identity = the monster id)
   */
  scan(sim, p, ctl, kind, count, curKind, cur) {
    const k = this.k;
    const list = kind === KIND.MONSTER ? sim.monsters.list : null;
    for (let i = 0; i < count; i++) {
      const id = list ? list[i].id : i;
      if (id === cur && kind === curKind) continue;
      if (this.releaseTimer > 0 && id === this.released && kind === this.releasedKind) continue;   // [C23] let go
      if (list ? !this.aimMonster(sim, p, i) : !this.aim(sim, p, kind, i)) continue;
      this.bearing(sim, p);
      if (this.dist > k.range) continue;
      const off = this.offCrosshair(ctl);
      if (off > k.cone || off >= this.bestOff) continue;
      if (!this.visible(sim, p)) continue;
      this.best = id; this.bestKind = kind; this.bestOff = off;
    }
  }

  /** Target choice (every retargetSeconds): keeps the current one unless lost or another is clearly closer */
  choose(sim, p, ctl) {
    const k = this.k;
    let cur = -1, curOff = Infinity;
    const curKind = this.targetKind;
    if (this.target >= 0 && this.aim(sim, p, curKind, this.target)) {
      this.bearing(sim, p);
      const off = this.offCrosshair(ctl);
      if (off <= k.keepCone && this.dist <= k.range && this.visible(sim, p)) { cur = this.target; curOff = off; }
    }
    this.best = -1; this.bestKind = KIND.MECH; this.bestOff = Infinity;
    this.scan(sim, p, ctl, KIND.MECH, sim.mechs.length, curKind, cur);
    if (sim.targets) this.scan(sim, p, ctl, KIND.TARGET, sim.targets.length, curKind, cur);
    if (sim.monsters) this.scan(sim, p, ctl, KIND.MONSTER, sim.monsters.list.length, curKind, cur);   // [C25]
    if (cur >= 0 && !(this.best >= 0 && this.bestOff < curOff * this.cfg.switchShare)) this.setTarget(cur, curKind);
    else this.setTarget(this.best, this.bestKind);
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
    if (this.releaseTimer > 0) this.releaseTimer -= dt;
    this.timer -= dt;
    if (this.timer <= 0) {
      this.timer = this.cfg.retargetSeconds;
      this.choose(sim, p, ctl);
    }
    if (this.target < 0) { this.legsTurning = false; this.awaySum = 0; return; }
    if (!this.aim(sim, p, this.targetKind, this.target)) { this.target = -1; this.legsTurning = false; return; }
    this.bearing(sim, p);
    if (this.dist > k.range) { this.target = -1; this.legsTurning = false; return; }
    if (this.offCrosshair(ctl) > k.keepCone) { this.release(); return; }   // [C23] left the keep cone: no snap back

    // [C23] the manual aim's part away from the target (rad, + = away): the error (aim target -> target) grew along it
    const errYaw = angleDiff(ctl.desiredYaw, this.yaw);
    const errPitch = this.pitchTo - ctl.desiredPitch;
    const errLen = Math.sqrt(errYaw * errYaw + errPitch * errPitch);
    const away = errLen > 0 ? -(manualYaw * errYaw + manualPitch * errPitch) / errLen : 0;
    const dragging = away > this.awayDead * dt;
    if (dragging) {
      this.awaySum += away;
      if (this.awaySum >= this.breakAway) { this.release(); return; }
    } else {
      this.awaySum *= Math.exp(-this.cfg.awayDecayPerSec * dt);
    }

    // pull the aim target towards the torso of the target (not while the player drags away from it or flicks)
    const manualRate = Math.max(Math.abs(manualYaw), Math.abs(manualPitch)) / dt;
    if (!dragging && manualRate <= this.override) {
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
