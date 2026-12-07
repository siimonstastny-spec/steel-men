// STEEL MEN: Crew - client-side prediction of the own mech in a network match (block C7, phase B). The client steps a
// private copy of its mech with its own commands at once (no wait for the host), using the simulation's own body step
// (src/sim/predict.js + stepMechBody: legs, torso, energy, heat, collisions). When a snapshot arrives, the copy is
// rewound to the host's state at the snapshot tick and the commands the host has not applied yet are replayed. The
// visible jump of that correction is kept as an offset that decays (NET_PREDICT.correctionSeconds), large errors snap.
// Only the body is predicted (motion); shots, damage, HP, ammo come from the host.
// Pure (no three.js, DOM, clock or randomness): runs in the browser and in the offline tests (dev/net-test).
//
//   const pred = new ClientPredictor({ world: mirror.world, rules, mechs: mirror.mechs, me });
//   commandSource: fill cmd; quantizeCommand(cmd); pred.step(cmd, tick);
//   on a new snapshot: pred.reconcile(snap, client)       // client.commandAt(tick) = own command history
//   every frame: pred.update(dt); pred.writeTo(mirror.mechs[me]);

import { createMech, resetMech, stepMechBody } from '../sim/mech.js';
import { resetEnergy } from '../sim/energy.js';
import { createStepContext } from '../sim/predict.js';
import { angleDiff, wrapAngle } from '../sim/math.js';
import { NET_PREDICT } from '../config/net.js';
import { applyMechExtras, copyCommand, createNetCommand } from './protocol.js';

const NEUTRAL = createNetCommand();

export class ClientPredictor {
  /**
   * @param {{ world: object, rules: object, mechs: object[], me: number }} o
   *   world / rules as in the simulation (the mirror sim's world), mechs = the other mechs as the client sees them
   *   (they only block movement; the mirror's mechs, updated every frame), me = own mech index
   */
  constructor({ world, rules, mechs, me }) {
    this.me = me;
    this.dt = 1 / rules.sim.hz;
    this.mech = createMech(world.arena.mechSpawns[me], me);
    const list = mechs.slice();
    list[me] = this.mech;
    this.ctx = createStepContext({ world, rules, mechs: list });
    this.last = createNetCommand();
    const n = NET_PREDICT.historyTicks;
    this.ringTick = new Int32Array(n);
    this.ringX = new Float64Array(n);
    this.ringZ = new Float64Array(n);
    this.stats = { samples: 0, sumError: 0, maxError: 0, lastError: 0, bad: 0, snaps: 0, replayed: 0, reconciles: 0 };
    this.reset();
  }

  /** New round: the mech at its spawn, no history, no correction */
  reset() {
    resetMech(this.mech);
    resetEnergy(this.ctx, this.mech);
    this.tick = 0;
    this.ringTick.fill(-1);
    this.offX = 0; this.offZ = 0; this.offYaw = 0;
    copyCommand(NEUTRAL, this.last);
  }

  /** Resets the error statistics (tests: after the warm-up) */
  resetStats() {
    const s = this.stats;
    s.samples = 0; s.sumError = 0; s.maxError = 0; s.lastError = 0; s.bad = 0; s.snaps = 0; s.replayed = 0; s.reconciles = 0;
  }

  /**
   * Own command for `tick` (already quantised like the wire): steps the copy. A jump of the command clock steps the
   * skipped ticks with the previous command (as the host repeats it); a step back (resync) just continues from there.
   */
  step(cmd, tick) {
    if (tick <= this.tick) this.tick = tick - 1;
    let n = tick - this.tick;
    if (this.tick === 0 || n > NET_PREDICT.maxCatchUpTicks) n = 1;
    for (let k = n - 1; k >= 1; k--) this.#stepOne(this.last, tick - k);
    copyCommand(cmd, this.last);
    this.#stepOne(cmd, tick);
  }

  #stepOne(cmd, tick) {
    this.ctx.events.clear();
    stepMechBody(this.ctx, this.mech, cmd, this.dt);
    this.tick = tick;
    const k = tick % this.ringTick.length;
    this.ringTick[k] = tick;
    this.ringX[k] = this.mech.x;
    this.ringZ[k] = this.mech.z;
  }

  /**
   * A new snapshot: measure the prediction error at its tick, rewind to the host's state, replay the own commands
   * after it (client.commandAt(tick); a missing tick repeats the one before, as on the host).
   * @param {object} snap     decoded snapshot (protocol.createSnapshot shape)
   * @param {{ commandAt: (tick: number) => object|null, cmdTick?: number }} history  the ClientSession (own commands,
   *   command clock)
   */
  reconcile(snap, history) {
    const me = this.me;
    if (me >= snap.mechCount) return;
    const s = snap.mechs[me];
    const S = snap.tick;
    const m = this.mech;
    const st = this.stats;
    st.reconciles++;
    const k = S % this.ringTick.length;
    if (this.ringTick[k] === S && s.alive) {
      const err = Math.hypot(this.ringX[k] - s.x, this.ringZ[k] - s.z);
      st.samples++; st.sumError += err; st.lastError = err;
      if (err > st.maxError) st.maxError = err;
      if (err > NET_PREDICT.badErrorM) st.bad++;
    }
    // where the mech is shown now (prediction + the correction still running)
    const shownX = m.x + this.offX, shownZ = m.z + this.offZ, shownYaw = m.legYaw + this.offYaw;
    // rewind to the host's state at S
    m.x = s.x; m.z = s.z; m.legYaw = s.legYaw; m.twist = s.twist; m.pitch = s.pitch;
    m.speed = s.speed; m.strafeSpeed = s.strafeSpeed; m.heat = s.heat; m.overheated = s.overheated;
    m.alive = s.alive; m.mobility = s.mobility; m.turnShare = s.turnShare;
    const np = Math.min(s.partCount, m.partHp.length);
    for (let i = 0; i < np; i++) m.partHp[i] = s.partHp[i];
    applyMechExtras(s, m);   // energy split, shield, lock (energy factors follow in the next body step)
    // replay the commands the host has not applied yet: up to the client's command clock (it may be ahead of this
    // copy right after a new round reset it); none once the round is over (host tick frozen)
    const end = snap.phase ? S : Math.max(this.tick, history.cmdTick ?? this.tick);
    if (end <= S) {
      this.tick = S;
      m.prevX = m.x; m.prevZ = m.z; m.prevLegYaw = m.legYaw; m.prevTwist = m.twist; m.prevPitch = m.pitch;
    } else {
      // a skipped tick repeats the newest command at or before it, as on the host
      let prev = null;
      for (let t = S; t > S - this.ringTick.length && !prev; t--) prev = history.commandAt(t);
      for (let t = S + 1; t <= end; t++) {
        const c = history.commandAt(t) ?? prev ?? this.last;
        this.#stepOne(c, t);
        prev = c;
        st.replayed++;
      }
    }
    // the jump becomes an offset that decays; a large one is shown at once
    this.offX = shownX - m.x;
    this.offZ = shownZ - m.z;
    this.offYaw = angleDiff(m.legYaw, shownYaw);
    if (Math.hypot(this.offX, this.offZ) > NET_PREDICT.snapDistanceM || Math.abs(this.offYaw) > NET_PREDICT.snapAngleRad) {
      this.offX = 0; this.offZ = 0; this.offYaw = 0;
      st.snaps++;
    }
  }

  /** Per drawn frame: the correction offset decays */
  update(dt) {
    if (!(dt > 0)) return;
    const f = Math.exp(-dt / NET_PREDICT.correctionSeconds);
    this.offX *= f; this.offZ *= f; this.offYaw *= f;
  }

  /** Writes the predicted body (plus the correction offset) into a mech the view reads (the mirror's own mech) */
  writeTo(dst) {
    const m = this.mech;
    dst.x = m.x + this.offX; dst.z = m.z + this.offZ;
    dst.prevX = m.prevX + this.offX; dst.prevZ = m.prevZ + this.offZ;
    dst.legYaw = wrapAngle(m.legYaw + this.offYaw); dst.prevLegYaw = wrapAngle(m.prevLegYaw + this.offYaw);
    dst.twist = m.twist; dst.prevTwist = m.prevTwist;
    dst.pitch = m.pitch; dst.prevPitch = m.prevPitch;
    dst.speed = m.speed; dst.strafeSpeed = m.strafeSpeed;
    dst.sprinting = m.sprinting; dst.throttle = m.throttle; dst.turn = m.turn; dst.strafe = m.strafe;
    // energy factors (the arena's leg prediction reads legTurnShare / legSpeedShare of this mech)
    dst.moveSpeedFactor = m.moveSpeedFactor; dst.moveTurnFactor = m.moveTurnFactor; dst.coolFactor = m.coolFactor;
    dst.fireRateFactor = m.fireRateFactor; dst.shieldRegenFactor = m.shieldRegenFactor;
    dst.legCos = Math.cos(dst.legYaw); dst.legSin = Math.sin(dst.legYaw);
    const t = dst.legYaw + dst.twist;
    dst.torsoCos = Math.cos(t); dst.torsoSin = Math.sin(t);
  }

  /** Mean prediction error (m) since the last resetStats */
  get meanError() { return this.stats.samples > 0 ? this.stats.sumError / this.stats.samples : 0; }
}
