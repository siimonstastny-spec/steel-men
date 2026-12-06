// STEEL MEN: Crew - AI of an enemy mech: a source of commands inside the simulation (same command shape as the
// player's). Deterministic (own Rng seeded from the round seed and the mech index, no Math.random / clock), no DOM,
// no three.js; allocation-free per tick. Reads the simulation state, writes only its own fields and the command.
//
// States:  SEARCH  - no line of sight: walks to where the target was last seen, later hunts its real position
//          ENGAGE  - target visible: keeps the preferred distance (weapons' optimal range x difficulty), circles it
//                    (walks backwards when backing off, legs keep facing the threat), fires with an aim error
//          COVER   - too hot: walks behind an obstacle that hides it from the target until the heat drops
//          RETREAT - core badly damaged: falls back to cover far from the target, still fires when it can
// Difficulty (balance.ai.difficulty.<id>, prepared in world.js): reaction time, aim error, target leading, fire cone,
// heat discipline, cover / retreat thresholds, sight range, torso turn share, bursts.
// Tuning that is not balance: rules.ai (ARENA_AI).
//
// Factory for ArenaSim: createBrain(sim, mech) -> { reset(sim), think(sim, cmd, dt), hash(add) }

import { Rng, seedFrom } from '../sim/Rng.js';
import { angleDiff, approach, approachAngle, clamp, clampAngleAround, lerp, wrapAngle, yawOf, DEG_TO_RAD } from '../sim/math.js';
import { createHit } from '../sim/raycast.js';
import { WEAPON_KIND } from '../sim/world.js';
import { lineOfSight, steer, findCover } from './navigation.js';

export const AI_STATE = Object.freeze({ IDLE: 0, SEARCH: 1, ENGAGE: 2, COVER: 3, RETREAT: 4 });

const SEED_MIX = 0x9e3779b1;     // golden-ratio mix of the mech index into the round seed
const ERR_PITCH_SHARE = 0.6;     // vertical aim error vs. horizontal
const WANDER_JITTER = 0.4;       // aim error re-roll interval varies by ± this share
const MIN_THROTTLE = 0.3;        // throttle never drops below this while walking (except turning in place)
const TURN_THROTTLE = 0.15;      // throttle while turning in place
const SPRINT_ALIGN = 0.35;       // sprints only when the legs are within this (rad) of the heading

/** Factory passed to ArenaSim ({ createBrain }) */
export function createBrain(sim, mech) {
  return new MechBrain(sim, mech);
}

export class MechBrain {
  constructor(sim, mech) {
    this.mech = mech;
    this.cfg = sim.rules.ai;
    this.diff = sim.world.difficulty;
    const c = this.cfg;
    this.k = {
      orbit: c.orbitAngleDeg * DEG_TO_RAD,
      approach: c.approachAngleDeg * DEG_TO_RAD,
      backOff: c.backOffAngleDeg * DEG_TO_RAD,
      reverse: c.reverseBeyondDeg * DEG_TO_RAD,
      turnInPlace: c.turnInPlaceDeg * DEG_TO_RAD,
      feelerStep: c.feelerStepDeg * DEG_TO_RAD,
    };
    this.rng = new Rng(0);
    this.hit = createHit();
    this.cover = { x: 0, z: 0 };
    this.coverOpts = {
      radius: sim.rules.mech.radius,
      eyeHeight: sim.rules.mech.eyeHeight,
      aimY: mech.def.aimY,
      minHeight: c.coverMinHeight,
      margin: c.coverMargin,
      retreatWeight: c.retreatWeight,
    };
    this.reset(sim);
  }

  reset(sim) {
    const m = this.mech;
    const c = this.cfg;
    this.rng.seed((seedFrom(sim.seed) ^ Math.imul(m.index + 1, SEED_MIX)) >>> 0);
    this.state = AI_STATE.SEARCH;
    this.target = -1;
    this.visible = false;
    this.seeTime = 0;          // s of continuous line of sight (reaction)
    this.lostTime = 0;         // s since the target was last seen
    this.hasLastSeen = false;
    this.lastSeenX = m.x; this.lastSeenZ = m.z;
    this.thinkTimer = (c.thinkSeconds * (m.index % 4)) / 4;   // staggered decisions
    this.orbitDir = this.rng.chance(0.5) ? 1 : -1;
    this.orbitTimer = this.rng.range(c.orbitFlipSeconds[0], c.orbitFlipSeconds[1]);
    this.hasCover = false;
    this.coverTimer = 0;
    this.goalX = m.x; this.goalZ = m.z;
    this.hasGoal = false;
    this.errYaw = 0; this.errPitch = 0;
    this.errTargetYaw = 0; this.errTargetPitch = 0;
    this.wanderTimer = 0;
    this.aimYaw = wrapAngle(m.legYaw + m.twist);
    this.aimPitch = m.pitch;
    this.wantYaw = this.aimYaw;    // where it means to point (incl. aim error)
    this.wantPitch = 0;
    this.targetDist = 0;
    this.stuckTimer = 0;
    this.stuckX = m.x; this.stuckZ = m.z;
    this.burstTimer = this.diff.burstSeconds;
    this.bursting = true;
    this.preferred = this.preferredRange();
  }

  /** Average optimal range of the weapons still attached, x the difficulty's share */
  preferredRange() {
    const arms = this.mech.arms;
    let sum = 0, n = 0;
    for (let i = 0; i < arms.length; i++) if (arms[i].alive) { sum += arms[i].weapon.optimalRange; n++; }
    return n > 0 ? (sum / n) * this.diff.preferredRangeShare : this.cfg.arriveDistance;
  }

  /** Speed of the first working weapon's shots (target leading) */
  shotSpeed() {
    const arms = this.mech.arms;
    for (let i = 0; i < arms.length; i++) if (arms[i].alive) return arms[i].weapon.projectileSpeed;
    return 0;
  }

  hash(add) {
    add(this.rng.state & 0xffff); add(this.rng.state >>> 16);
    add(this.state); add(this.target); add(this.orbitDir); add(this.seeTime); add(this.lostTime);
    add(this.aimYaw); add(this.aimPitch); add(this.errYaw); add(this.errPitch); add(this.thinkTimer);
  }

  // ------------------------------------------------------------------ per tick
  think(sim, cmd, dt) {
    const m = this.mech;
    cmd.centerTorso = false;
    for (let i = 0; i < m.arms.length; i++) cmd[m.arms[i].mount.trigger] = false;
    if (!m.alive) { cmd.throttle = 0; cmd.turn = 0; cmd.strafe = 0; cmd.sprint = false; return; }

    this.thinkTimer -= dt;
    // the target went down since the last decision: re-think now instead of shooting the wreck
    if (this.target >= 0 && !sim.mechs[this.target].alive && this.thinkTimer > 0) {
      this.visible = false;
      this.thinkTimer = 0;
    }
    if (this.thinkTimer <= 0) {
      this.thinkTimer += this.cfg.thinkSeconds;
      this.perceive(sim);
      this.decide(sim);
    }
    const t = this.target >= 0 ? sim.mechs[this.target] : null;
    this.updateTimers(dt);
    this.move(sim, cmd, t, dt);
    this.aim(sim, cmd, t, dt);
    this.fire(sim, cmd, t, dt);
  }

  updateTimers(dt) {
    const c = this.cfg;
    this.orbitTimer -= dt;
    if (this.orbitTimer <= 0) {
      this.orbitDir = -this.orbitDir;
      this.orbitTimer = this.rng.range(c.orbitFlipSeconds[0], c.orbitFlipSeconds[1]);
    }
    // aim error: drifts towards a random offset that is re-rolled every aimWanderSeconds
    this.wanderTimer -= dt;
    if (this.wanderTimer <= 0) {
      this.wanderTimer = c.aimWanderSeconds * this.rng.range(1 - WANDER_JITTER, 1 + WANDER_JITTER);
      const e = this.diff.aimError;
      this.errTargetYaw = this.rng.range(-e, e);
      this.errTargetPitch = this.rng.range(-e, e) * ERR_PITCH_SHARE;
    }
    const k = Math.min(1, c.aimWanderRate * dt);
    this.errYaw += (this.errTargetYaw - this.errYaw) * k;
    this.errPitch += (this.errTargetPitch - this.errPitch) * k;
    if (this.bursting) {
      this.burstTimer -= dt;
      if (this.burstTimer <= 0 && this.diff.burstPause > 0) { this.bursting = false; this.burstTimer = this.diff.burstPause; }
    } else {
      this.burstTimer -= dt;
      if (this.burstTimer <= 0) { this.bursting = true; this.burstTimer = this.diff.burstSeconds; }
    }
  }

  // ------------------------------------------------------------------ perception / decisions (every thinkSeconds)
  perceive(sim) {
    const m = this.mech;
    const step = this.cfg.thinkSeconds;
    const ex = m.x, ey = sim.rules.mech.eyeHeight, ez = m.z;
    const range2 = this.diff.sightRange * this.diff.sightRange;
    let seen = -1, seenD = Infinity, any = -1, anyD = Infinity;
    for (let i = 0; i < sim.mechs.length; i++) {
      const o = sim.mechs[i];
      if (!o.alive || o.team === m.team) continue;
      const dx = o.x - ex, dz = o.z - ez;
      const d = dx * dx + dz * dz;
      if (d < anyD) { anyD = d; any = i; }
      if (d > range2 || d >= seenD) continue;
      if (lineOfSight(sim, ex, ey, ez, o.x, o.def.aimY, o.z, this.hit)) { seen = i; seenD = d; }
    }
    if (seen >= 0) {
      if (seen !== this.target) this.seeTime = 0;
      this.target = seen;
      this.visible = true;
      this.seeTime += step;
      this.lostTime = 0;
      const t = sim.mechs[seen];
      this.hasLastSeen = true;
      this.lastSeenX = t.x; this.lastSeenZ = t.z;
      this.targetDist = Math.sqrt(seenD);
    } else {
      this.visible = false;
      this.seeTime = 0;
      this.lostTime += step;
      const cur = this.target >= 0 ? sim.mechs[this.target] : null;
      if (!cur || !cur.alive) { this.target = any; this.hasLastSeen = false; }
      if (this.target >= 0) {
        const t = sim.mechs[this.target];
        this.targetDist = Math.hypot(t.x - m.x, t.z - m.z);
      }
    }
  }

  decide(sim) {
    const m = this.mech;
    const def = m.def;
    const c = this.cfg;
    const d = this.diff;
    this.preferred = this.preferredRange();
    this.coverTimer -= c.thinkSeconds;
    const coreShare = m.partHp[def.corePart] / def.parts[def.corePart].hp;
    const heatShare = m.heat / sim.world.heat.max;
    const t = this.target >= 0 ? sim.mechs[this.target] : null;

    let state;
    if (!t) state = AI_STATE.IDLE;
    else if (this.state === AI_STATE.RETREAT || (d.retreatBelow > 0 && coreShare < d.retreatBelow)) state = AI_STATE.RETREAT;
    else if (this.state === AI_STATE.COVER && heatShare > c.coverExitHeatShare) state = AI_STATE.COVER;
    else if (this.visible && heatShare >= d.coverHeatShare) state = AI_STATE.COVER;
    else state = this.visible ? AI_STATE.ENGAGE : AI_STATE.SEARCH;

    if (state !== this.state) { this.hasCover = false; this.coverTimer = 0; }
    this.state = state;

    if (state === AI_STATE.COVER || state === AI_STATE.RETREAT) {
      if (!this.hasCover || this.coverTimer <= 0) {
        const tx = this.visible ? t.x : this.lastSeenX;
        const tz = this.visible ? t.z : this.lastSeenZ;
        this.hasCover = findCover(sim, m.x, m.z, tx, tz, state === AI_STATE.RETREAT, this.coverOpts, this.hit, this.cover);
        this.coverTimer = c.coverRecheckSeconds;
      }
      if (this.hasCover) { this.goalX = this.cover.x; this.goalZ = this.cover.z; this.hasGoal = true; }
      else this.hasGoal = false;
    } else if (state === AI_STATE.SEARCH) {
      if (this.hasLastSeen && this.lostTime < c.memorySeconds
        && Math.hypot(this.lastSeenX - m.x, this.lastSeenZ - m.z) > c.arriveDistance) {
        this.goalX = this.lastSeenX; this.goalZ = this.lastSeenZ;
      } else {
        this.goalX = t.x; this.goalZ = t.z;   // hunt: it knows roughly where the enemy is
      }
      this.hasGoal = true;
    } else {
      this.hasGoal = false;
    }
  }

  // ------------------------------------------------------------------ legs
  move(sim, cmd, t, dt) {
    const m = this.mech;
    const c = this.cfg;
    const k = this.k;
    let heading = m.legYaw;
    let walk = false;
    let sprint = false;
    let threat = NaN;    // bearing to the threat (walk backwards when heading away from it)

    if (t) threat = yawOf(t.x - m.x, t.z - m.z);
    switch (this.state) {
      case AI_STATE.ENGAGE: {
        const s = clamp((this.targetDist - this.preferred) / c.rangeBand, -1, 1);
        const off = s >= 0 ? lerp(k.orbit, k.approach, s) : lerp(k.orbit, k.backOff, -s);
        heading = wrapAngle(threat + this.orbitDir * off);
        walk = true;
        break;
      }
      case AI_STATE.SEARCH:
      case AI_STATE.COVER:
      case AI_STATE.RETREAT: {
        if (this.hasGoal) {
          const dx = this.goalX - m.x, dz = this.goalZ - m.z;
          const dist = Math.sqrt(dx * dx + dz * dz);
          walk = dist > c.arriveDistance;
          heading = yawOf(dx, dz);
          sprint = dist > c.sprintBeyond || this.state === AI_STATE.RETREAT;
          if (this.state === AI_STATE.SEARCH) threat = NaN;   // searching: legs lead, the torso looks around
        } else if (t && this.state !== AI_STATE.SEARCH) {
          heading = wrapAngle(threat + this.orbitDir * k.backOff);   // no cover: back off while facing it
          walk = true;
        }
        break;
      }
      default: break;
    }
    sprint = sprint && m.heat < sim.world.heat.max * c.sprintHeatShare;

    cmd.legsAlign = false;
    cmd.strafe = 0;
    let reverse = false;
    if (walk) {
      const look = Math.max(c.feelerMin, Math.hypot(m.speed, m.strafeSpeed) * c.feelerSeconds);
      heading = steer(sim, m.x, m.z, heading, look, sim.rules.mech.radius, k.feelerStep, c.feelerSteps,
        this.orbitDir, c.feelerRadiusShare);
      if (this.state === AI_STATE.ENGAGE && c.engageStrafe && m.def.strafeSpeed > 0 && !Number.isNaN(threat)) {
        this.strafeTowards(cmd, threat, heading);
        return this.checkStuck(dt);
      }
      reverse = !Number.isNaN(threat) && Math.abs(angleDiff(threat, heading)) > k.reverse;
    }
    // standing: legs face the threat (keeps it in torso reach), else stay
    const standYaw = Number.isNaN(threat) ? m.legYaw : threat;
    const legHeading = reverse ? wrapAngle(heading + Math.PI) : (walk ? heading : standYaw);
    const diff = angleDiff(m.legYaw, legHeading);
    cmd.turn = clamp(-diff * c.turnGain, -1, 1);
    let throttle = 0;
    if (walk) {
      const ad = Math.abs(diff);
      throttle = ad > k.turnInPlace ? TURN_THROTTLE : Math.max(MIN_THROTTLE, Math.cos(ad));
      if (reverse) throttle = -throttle;
    }
    cmd.throttle = throttle;
    cmd.sprint = sprint && throttle > 0 && Math.abs(diff) < SPRINT_ALIGN;
    this.checkStuck(dt, walk);
  }

  /**
   * Circling with a side step: the legs face the threat (torso reach and the leg armour towards it) and the walk
   * heading is split into throttle (forward) and strafe (+ = right), scaled so the larger one is 1.
   */
  strafeTowards(cmd, threat, heading) {
    const m = this.mech;
    const diff = angleDiff(m.legYaw, threat);
    cmd.turn = clamp(-diff * this.cfg.turnGain, -1, 1);
    const rel = angleDiff(m.legYaw, heading);   // heading relative to the legs (+ = left)
    const fwd = Math.cos(rel), side = -Math.sin(rel);
    const scale = 1 / Math.max(Math.abs(fwd), Math.abs(side));
    cmd.throttle = fwd * scale;
    cmd.strafe = side * scale;
    cmd.sprint = false;
  }

  /** Stuck: walking but hardly moving -> try the other way round / a new cover point */
  checkStuck(dt, walk = true) {
    const m = this.mech;
    const c = this.cfg;
    this.stuckTimer += dt;
    if (this.stuckTimer >= c.stuckSeconds) {
      const moved = Math.hypot(m.x - this.stuckX, m.z - this.stuckZ);
      if (walk && moved < c.stuckDistance) { this.orbitDir = -this.orbitDir; this.hasCover = false; this.coverTimer = 0; }
      this.stuckTimer = 0;
      this.stuckX = m.x; this.stuckZ = m.z;
    }
  }

  // ------------------------------------------------------------------ torso
  aim(sim, cmd, t, dt) {
    const m = this.mech;
    const def = m.def;
    const mechShape = sim.rules.mech;
    const remembered = t && (this.visible || (this.hasLastSeen && this.lostTime < this.cfg.memorySeconds));
    if (remembered) {
      let px, pz;
      if (this.visible) {
        px = t.x; pz = t.z;
        const speed = this.shotSpeed();
        if (speed > 0 && this.diff.leadTarget > 0) {
          const lead = (this.targetDist / speed) * this.diff.leadTarget / dt;   // target displacement per tick x ticks
          px += (t.x - t.prevX) * lead;
          pz += (t.z - t.prevZ) * lead;
        }
      } else {
        px = this.lastSeenX; pz = this.lastSeenZ;
      }
      const dx = px - m.x, dz = pz - m.z;
      const horiz = Math.sqrt(dx * dx + dz * dz);
      this.wantYaw = wrapAngle(yawOf(dx, dz) + this.errYaw);
      this.wantPitch = Math.atan2(t.def.aimY - mechShape.eyeHeight, Math.max(horiz, 1)) + this.errPitch;
    } else {
      this.wantYaw = m.legYaw;   // nothing known: look where it walks
      this.wantPitch = 0;
    }
    const rate = this.diff.aimRateShare * dt;
    this.aimYaw = approachAngle(this.aimYaw, this.wantYaw, def.twistRate * rate);
    this.aimYaw = clampAngleAround(this.aimYaw, m.legYaw, def.twistMax);
    this.aimPitch = approach(this.aimPitch, clamp(this.wantPitch, -def.pitchDown, def.pitchUp), def.pitchRate * rate);
    cmd.aimYaw = this.aimYaw;
    cmd.aimPitch = this.aimPitch;
  }

  // ------------------------------------------------------------------ weapons
  fire(sim, cmd, t, dt) {
    const m = this.mech;
    const d = this.diff;
    if (!t || !this.visible || this.seeTime < d.reactionTime || m.overheated) return;
    const torsoYaw = m.legYaw + m.twist;
    if (Math.abs(angleDiff(torsoYaw, this.wantYaw)) > d.fireCone) return;
    if (Math.abs(m.pitch - this.wantPitch) > d.fireCone) return;
    const heatCap = sim.world.heat.max * d.heatStopShare;
    for (let i = 0; i < m.arms.length; i++) {
      const arm = m.arms[i];
      const w = arm.weapon;
      if (!arm.alive || arm.reloadTimer > 0 || this.targetDist > w.range) continue;
      if (m.heat + w.heatPerShot > heatCap) continue;
      if (w.kind === WEAPON_KIND.rapid && d.burstSeconds > 0 && !this.bursting) continue;
      cmd[arm.mount.trigger] = true;
    }
  }
}
