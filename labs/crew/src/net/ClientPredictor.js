// STEEL MEN: Crew - client-side prediction of the own mech in a network match (block C7, phase B). The client steps a
// private copy of its mech with its own commands at once (no wait for the host), using the simulation's own body step
// (src/sim/predict.js + stepMechBody: legs, torso, energy, heat, collisions). When a snapshot arrives, the copy is
// rewound to the host's state at the snapshot tick and the commands the host has not applied yet are replayed. The
// visible jump of that correction is kept as an offset that decays (NET_PREDICT.correctionSeconds), large errors snap.
// Block C7c: the own arms are predicted too (trigger, cooldown, magazine, reload, heat per shot - as stepMechWeapons):
// (block C13: arm raise too - a shot only with the arm up, a press on a lowered arm commits one shot, melee wind-up)
// a shot the host will fire is queued at once as a predicted FIRE (muzzle flash, recoil, sound without the round
// trip; NetMirror matches the host's FIRE later and drops it). The rewind restores the arms from the snapshot and the
// replay never queues a tick twice (firedUntil). The weapon timers come bit-exact (protocol v4, writeOwnTimers), so
// the replay fires on the host's ticks; a replay shot on an already shown tick that no shown shot covers (within
// NET_PREDICT.shotMatchTicks) is queued late rather than lost (a correction moved it earlier, e.g. a command the host
// got late). Projectiles, hits, damage and HP still come from the host only.
// Block C60: the service at the building (Defense) is predicted with the simulation's own service.js (press, standing,
// no shots, repair incl. arm shields, end - also SERVICE_END.ZONE when pushed out of the zone); the rewind takes
// servicing / serviceHeld (protocol v14) and the arm shield HP from the snapshot.
// Block C74: building / repairing (mech.work) - the rewind takes the own work, its slot and buildOpHeld from the
// snapshot's build part (protocol v16); the replay ends it like the host (structures.js predictWork: moving, CANCEL,
// service, death) and fires no shot while it runs. Starting a build / repair is NOT predicted (it needs the host's
// checks): the mech stands from the snapshot that reports it (about one round trip later).
// [C85 fix] The torso / legs slots (Q / E) are predicted like the arms: auxWeapons.js stepAuxSlot (the host's own timer
// step), a slot shot is queued as shot index auxShotIndex(k) < 0 and NetMirror shows it as a predicted AUX_FIRE; the
// rewind takes ammo / cooldown / volley from the snapshot (applyAuxSlots).
// [C86] Active abilities (jetpack flight, hop, charge, cloak time) need nothing here: stepMechBody runs them
// (activeAbilities.js activeCommand / stepActiveMove / stepVertical); the rewind takes height, move, cloak and the
// buttons held at S from the snapshot (applyActive, protocol v22). Charge hits and cloak state stay the host's.
// [C109] Monster Hunter knock-down: the rewind takes downed / pinnedBy at S (Defense section, protocol v25); stepMechBody
// then keeps the legs standing, the torso within ±pin.twist and adds pin.lie to the pitch like the host. Knock-down and
// release are the host's only (about one round trip late in the prediction; the rewind corrects it).
// Pure (no three.js, DOM, clock or randomness): runs in the browser and in the offline tests (dev/net-test).
//
//   const pred = new ClientPredictor({ world: mirror.world, rules, mechs: mirror.mechs, me });
//   commandSource: fill cmd; quantizeCommand(cmd); pred.step(cmd, tick);
//   on a new snapshot: pred.reconcile(snap, client)       // client.commandAt(tick) = own command history
//   every frame: pred.update(dt); pred.writeTo(mirror.mechs[me]);

import { createMech, resetMech, restartRefill, stepArmRaise, stepMagazineRefill, stepMechBody } from '../sim/mech.js';
import { addHeat } from '../sim/heat.js';
import { WEAPON_TYPES } from '../sim/weapons.js';
import { eyePosition, muzzlePoint } from '../sim/aim.js';
import { resetEnergy } from '../sim/energy.js';
import { createStepContext } from '../sim/predict.js';
import { angleDiff, wrapAngle } from '../sim/math.js';
import { NET_PREDICT } from '../config/net.js';
import { MELEE_VARIANTS } from '../config/anim.js';   // [C121] melee variant counter wrap (same as the sim)
import { serviceCommand, stepServiceMech } from '../sim/service.js';
import { predictWork } from '../sim/structures.js';   // [C74]
import { holdPose, dragMech } from '../sim/monsters.js';   // [C109 C111] the hold's cockpit tilt by the monster's head, [C112] the pull's drag
import { huntScale } from '../sim/defense.js';         // ... at its wave size (as NetMirror / spawnHunt)
import { stepMechStatus, clearMechStatus } from '../sim/monsterSig.js';   // [C113] statuses of the ranged signatures
import { applyAuxSlots, applyMechExtras, applyActive, copyCommand, createNetCommand } from './protocol.js';
// [C85 fix, review defect 4] torso / legs slots predicted like the arms: the same timer step as the host (stepAuxSlot),
// a shot = a predicted AUX_FIRE queued with the arm shots under the index auxShotIndex(k) (< 0; NetMirror)
import { ABILITY_FLAGS, auxMuzzle, resetAux, stepAuxSlot } from '../sim/auxWeapons.js';

/** Shot-queue index of slot k (the arms use 0..; drainShots hands it to NetMirror, auxSlotOfShot turns it back) */
export const auxShotIndex = (k) => -1 - k;
/** Slot of a shot-queue index (-1 = an arm) */
export const auxSlotOfShot = (i) => (i < 0 ? -1 - i : -1);

const NEUTRAL = createNetCommand();
const eye = { x: 0, y: 0, z: 0 };      // scratch: muzzle of a predicted shot
const muzzle = { x: 0, y: 0, z: 0 };
const _pose = { dist: 0, aim: 0, lie: 0, spot: -1 };   // [C109 C111] scratch: holdPose result
const RELOAD_EPS = 1e-6;   // s: smallest reload left (snapshot sends whole ms)
const NO_END = 0x7fffffff; // endTick while the round is not decided

export class ClientPredictor {
  /**
   * @param {{ world: object, rules: object, mechs: object[], me: number }} o
   *   world / rules as in the simulation (the mirror sim's world), mechs = the other mechs as the client sees them
   *   (they only block movement; the mirror's mechs, updated every frame), me = own mech index
   */
  constructor({ world, rules, mechs, me }) {
    this.me = me;
    this.dt = 1 / rules.sim.hz;
    this.maxShots = rules.sim.maxShotsPerTick;
    this.mech = createMech(world.arena.mechSpawns[me], me);
    const list = mechs.slice();
    list[me] = this.mech;
    this.ctx = createStepContext({ world, rules, mechs: list });
    this.last = createNetCommand();
    // [C112] the pull's drag at the last snapshot (reconcile): the monster's place, gap, speed (0 = not pulled), step height
    this.pullX = 0; this.pullZ = 0; this.pullGap = 0; this.pullSpeed = 0; this.pullStep = 0;
    const n = NET_PREDICT.historyTicks;
    this.ringTick = new Int32Array(n);
    this.ringX = new Float64Array(n);
    this.ringZ = new Float64Array(n);
    // predicted shots waiting for NetMirror (ring): arm index, command tick, muzzle
    const q = NET_PREDICT.shotQueue;
    this.shotArm = new Int8Array(q);
    this.shotTick = new Int32Array(q);
    this.shotX = new Float64Array(q); this.shotY = new Float64Array(q); this.shotZ = new Float64Array(q);
    this.shotStart = 0;
    this.shotCount = 0;
    this.shotsPredicted = 0;   // statistics
    this.shotsRecovered = 0;   // ... of them queued late by a replay (statistics)
    // shown shots (ring): arm, tick, claimed by a shot of the replay running now (one-to-one)
    const rc = NET_PREDICT.shotRecords;
    this.recArm = new Int8Array(rc);
    this.recTick = new Int32Array(rc);
    this.recClaim = new Uint8Array(rc);
    this.recCount = 0;
    this.recNext = 0;
    this.replayFrom = -1;      // during a reconcile's replay: its snapshot tick (else -1)
    this.stats = { samples: 0, sumError: 0, maxError: 0, lastError: 0, bad: 0, snaps: 0, replayed: 0, reconciles: 0 };
    this.reset();
  }

  /**
   * [C67] Team deathmatch: the own mech's loadout choices (the mirror's sim.reinforce.defs[me]); their arms are prepared
   * here once (own objects: NetMirror writes the snapshot into the mirror's mech, the prediction keeps its own).
   */
  setChoices(defs) {
    if (!Array.isArray(defs) || defs.length === 0) return;
    const spawn = this.mech.spawn;
    this.choiceDefs = defs;
    this.choiceArms = defs.map((def, k) => (k === 0 && def === this.mech.def ? this.mech.arms
      : createMech({ ...spawn, def }, this.me).arms));
    this.choice = 0;
    this.useChoice(0);
  }

  /** [C67] The own mech plays loadout k (as the host reports it); no-op without choices or when already so */
  useChoice(k) {
    const defs = this.choiceDefs;
    if (!defs || !(k >= 0 && k < defs.length) || (k === this.choice && this.mech.def === defs[k])) return;
    this.mech.def = defs[k];
    this.mech.arms = this.choiceArms[k];
    this.choice = k;
    resetAux(this.mech);   // [C85 review] the slots of the new definition (auxNeedsAmmo / HUD as on the host)
  }

  /** New round: the mech at its spawn, no history, no correction */
  reset() {
    if (this.choiceDefs) this.useChoice(0);   // [C67] every round starts with the first loadout (as resetReinforce)
    resetMech(this.mech);
    resetEnergy(this.ctx, this.mech);
    this.tick = 0;
    this.ringTick.fill(-1);
    this.firedUntil = 0;      // newest tick whose shots were queued (a replay never queues them again)
    this.endTick = NO_END;    // last host tick of the round (decided: S + the rest of roundEndDelay); no shots after it
    this.shotStart = 0;
    this.shotCount = 0;
    this.recCount = 0;
    this.recNext = 0;
    this.replayFrom = -1;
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
    serviceCommand(this.ctx, this.mech, cmd);   // [C60] service press (start / end), as ArenaSim before the bodies
    if (this.ctx.world.defense?.build) predictWork(this.ctx, this.mech, cmd);   // [C74] build / repair interrupted
    stepMechBody(this.ctx, this.mech, cmd, this.dt);
    stepMechStatus(this.mech, this.dt);   // [C113] slow / shield lock run out as the host's (after the bodies: stepMonsters)
    // [C112] dragged by tentacles at S: the host's drag towards the monster's place at S (it barely moves meanwhile)
    if (this.mech.pulledBy >= 0 && this.pullSpeed > 0) {
      const left = dragMech(this.ctx, this.mech, this.pullX, this.pullZ, this.pullGap, this.pullSpeed * this.dt, this.pullStep);
      // [C112 review] at the beak the host lets go (stepDrag: arriveDistance) - so does the prediction
      if (left <= this.ctx.rules.defense.hunter.signatures.arriveDistance) { this.pullSpeed = 0; this.mech.pulledBy = -1; }
    }
    this.#stepArms(cmd, tick, tick <= this.endTick);
    this.#stepAux(cmd, tick, tick <= this.endTick);   // [C85 fix] after the arms, as ArenaSim (stepAux)
    stepServiceMech(this.ctx, this.mech, this.dt);   // [C60] repair / end of the service, as ArenaSim at the tick's end
    if (tick > this.firedUntil) this.firedUntil = tick;
    this.tick = tick;
    const k = tick % this.ringTick.length;
    this.ringTick[k] = tick;
    this.ringX[k] = this.mech.x;
    this.ringZ[k] = this.mech.z;
  }

  /** Own arms for one tick (stepMechWeapons without the shots themselves); live = the host still steps this tick (shots
   * are queued: new ticks at once, shown ticks only from a replay and only when no shown shot covers them) */
  #stepArms(cmd, tick, live) {
    const m = this.mech;
    if (!m.alive) return;
    const dt = this.dt;
    const ctx = this.ctx;
    for (let i = 0; i < m.arms.length; i++) {
      const arm = m.arms[i];
      const w = arm.weapon;
      if (arm.alive && m.partHp[arm.mount.part] <= 0) arm.alive = false;   // part shot off (as stepMechWeapons)
      const busy = m.servicing || m.work > 0 || m.stun > 0;   // [C60] service, [C74] building / repairing, [C85] stun: no attack
      const mt = arm.mount;
      let trigger;
      if (mt.shieldRaise) {   // [C108] as stepMechWeapons: the trigger raises the shield; bash only with it lowered
        const up = m.shieldUp[mt.index] > 0;
        trigger = arm.alive && !busy && !up && mt.shieldBash && cmd.shieldBash === true;
        if (up) { arm.raiseShot = false; arm.swingTimer = -1; }
      } else trigger = arm.alive && !busy && cmd[mt.trigger] === true;
      arm.trigger = trigger;
      if (busy) { arm.raiseShot = false; arm.swingTimer = -1; }   // as stepMechWeapons
      if (!arm.alive) { arm.reloadTimer = 0; arm.swingTimer = -1; arm.raise = 0; arm.raiseShot = false; arm.beamOn = false; restartRefill(arm); continue; }
      // [C13] arm raise as stepMechWeapons: a press on a lowered arm commits one shot; fire only with the arm up
      if (m.overheated || arm.reloadTimer > 0 || arm.handler.step) arm.raiseShot = false;
      else if (trigger && arm.raise < 1) arm.raiseShot = true;
      stepArmRaise(ctx, arm, dt);
      if (arm.reloadTimer > 0) {
        arm.reloadTimer -= dt * m.fireRateFactor;
        if (arm.reloadTimer <= 0) { arm.reloadTimer = 0; arm.ammo = w.magazine; }
      }
      stepMagazineRefill(arm, dt, m.fireRateFactor);   // [C54] the same function as stepMechWeapons
      if (arm.handler === WEAPON_TYPES.melee) {   // a press winds up one blow, it lands up and wound (weapons.js stepMelee)
        if (arm.cooldown > 0) arm.cooldown -= dt;
        const press = trigger && !arm.swingHeld;
        arm.swingHeld = trigger;
        if (m.overheated) { arm.swingTimer = -1; continue; }
        if (arm.swingTimer < 0) {
          if (!press || arm.cooldown > 0) continue;
          arm.swingTimer = w.windupSeconds;
          arm.meleeVariant = ((arm.meleeVariant ?? -1) + 1) % MELEE_VARIANTS.wrap;   // [C121] as weapons.js stepMelee
        } else arm.swingTimer = Math.max(0, arm.swingTimer - dt);
        if (arm.swingTimer > 0 || arm.raise < 1) continue;
        arm.swingTimer = -1;
        if (live) this.#shot(i, tick);
        arm.cooldown = w.fireInterval / m.fireRateFactor;
        addHeat(ctx, m, w.heatPerShot);
        continue;
      }
      if (arm.handler === WEAPON_TYPES.laser) {   // FIRE when the beam switches on (weapons.js stepLaser)
        const on = trigger && !m.overheated && arm.raise >= 1;
        if (on && !arm.beamOn && live) this.#shot(i, tick);
        arm.beamOn = on;
        if (on) addHeat(ctx, m, w.heatPerSec * dt);
        continue;
      }
      arm.cooldown -= dt;
      if (!(trigger || arm.raiseShot) || m.overheated || arm.reloadTimer > 0 || arm.raise < 1) { if (arm.cooldown < 0) arm.cooldown = 0; continue; }
      let shots = 0;
      while (arm.cooldown <= 0 && shots < this.maxShots && !m.overheated && arm.reloadTimer <= 0) {
        if (live) this.#shot(i, tick);
        restartRefill(arm);   // [C54] as stepMechWeapons
        arm.cooldown += w.fireInterval / m.fireRateFactor;
        shots++;
        arm.raiseShot = false;
        addHeat(ctx, m, w.heatPerShot);
        if (w.magazine > 0 && --arm.ammo <= 0) {
          if (w.reloadTime > 0) { arm.ammo = 0; arm.reloadTimer = w.reloadTime; } else arm.ammo = w.magazine;
        }
        if (!trigger) break;   // a committed shot (trigger already released): just the one
      }
      if (arm.cooldown < -w.fireInterval) arm.cooldown = 0;
    }
  }

  /**
   * [C85 fix, review defect 4] Own torso / legs slots for one tick: the host's timer step (stepAuxSlot: ammo, cooldown,
   * volley, stun / service / work / legs breaks); each shot goes through #shot as auxShotIndex(k) (queue / replay match
   * exactly like an arm). Projectiles, rays, splash and stun stay the host's.
   */
  #stepAux(cmd, tick, live) {
    const m = this.mech;
    const R = this.ctx.world.aux;
    if (!R || !m.aux) return;
    for (let k = 0; k < m.aux.length; k++) {
      const shots = stepAuxSlot(R, m, k, cmd[ABILITY_FLAGS[k]] === true, this.dt);
      if (live) for (let i = 0; i < shots; i++) this.#shot(auxShotIndex(k), tick);
    }
  }

  /** A shot of arm i at tick: a new tick is queued at once; a shown tick (replay) only when no shown shot covers it */
  #shot(armIndex, tick) {
    if (tick > this.firedUntil) { this.#queueShot(armIndex, tick); this.#record(armIndex, tick); return; }
    if (this.replayFrom < 0) return;   // a command-clock step back re-steps shown ticks: they were queued already
    // the nearest unclaimed shown shot of the arm after the snapshot tick (the host state at S already holds the
    // shots before it) within the match window stands for this one
    const win = NET_PREDICT.shotMatchTicks;
    const n = this.recArm.length;
    let best = -1, bestD = win + 1;
    for (let j = 0; j < this.recCount; j++) {
      const k = (this.recNext - 1 - j + n) % n;
      if (this.recArm[k] !== armIndex || this.recClaim[k] || this.recTick[k] <= this.replayFrom) continue;
      const d = Math.abs(this.recTick[k] - tick);
      if (d < bestD) { bestD = d; best = k; }
    }
    if (best >= 0) { this.recClaim[best] = 1; return; }
    this.#queueShot(armIndex, tick);   // missed by the earlier prediction: shown late (still before the host's FIRE)
    this.#record(armIndex, tick);
    this.shotsRecovered++;
  }

  #record(armIndex, tick) {
    const n = this.recArm.length;
    const k = this.recNext;
    this.recArm[k] = armIndex; this.recTick[k] = tick; this.recClaim[k] = 1;   // claimed: not another replay shot's
    this.recNext = (k + 1) % n;
    if (this.recCount < n) this.recCount++;
  }

  #queueShot(armIndex, tick) {
    const m = this.mech;
    const q = this.shotArm.length;
    if (this.shotCount >= q) { this.shotStart = (this.shotStart + 1) % q; this.shotCount--; }   // full: oldest goes
    const k = (this.shotStart + this.shotCount) % q;
    eyePosition(m.x, m.z, m.legYaw + m.twist, this.ctx.rules.mech, eye, this.ctx.world.arena);   // [C68] floor / ramp
    eye.y += m.alt;   // [C86] a jump / a roof
    if (armIndex < 0) auxMuzzle(this.ctx.world, m, auxSlotOfShot(armIndex), eye, muzzle);   // [C85 fix] slot shot
    else muzzlePoint(this.ctx, m, m.arms[armIndex], eye, muzzle);
    this.shotArm[k] = armIndex; this.shotTick[k] = tick;
    this.shotX[k] = muzzle.x; this.shotY[k] = muzzle.y; this.shotZ[k] = muzzle.z;
    this.shotCount++;
    this.shotsPredicted++;
  }

  /**
   * Hands the queued predicted shots to fn(armIndex, tick, x, y, z) in order and empties the queue; fn returning false
   * stops (the rest stays queued)
   */
  drainShots(fn) {
    const q = this.shotArm.length;
    while (this.shotCount > 0) {
      const k = this.shotStart;
      if (fn(this.shotArm[k], this.shotTick[k], this.shotX[k], this.shotY[k], this.shotZ[k]) === false) break;
      this.shotStart = (k + 1) % q;
      this.shotCount--;
    }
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
    // decided round: the host stops stepping when roundEndDelay runs out - no predicted shots after that tick
    this.endTick = snap.winnerTeam >= 0 ? S + Math.ceil(snap.endTimer / this.dt) : NO_END;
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
    m.servicing = s.servicing; m.serviceHeld = s.serviceHeld;   // [C60] service and its button at S (press edge)
    const b = snap.defense.present ? snap.defense.build : null;   // [C74] own work at S (protocol v16)
    if (b && b.present) { m.work = b.work; m.workSlot = b.workSlot; m.buildOpHeld = b.buildOpHeld; }
    else { m.work = s.working ? 1 : 0; m.workSlot = -1; }
    const np = Math.min(s.partCount, m.partHp.length);
    for (let i = 0; i < np; i++) m.partHp[i] = s.partHp[i];
    // [C60] arm shields at S: the service repairs them too (needsRepair / end DONE must agree with the host)
    const nsh = Math.min(s.armShieldCount ?? 0, m.armShieldHp.length);
    for (let i = 0; i < nsh; i++) m.armShieldHp[i] = s.armShieldHp[i];
    // [C108] raised shields at S (protocol v24, u8 steps): the replay raises / lowers them on as the host (walk speed,
    // the shield arm's trigger); shieldMove follows in the next body step (stepShieldRaise)
    if (m.def.hasShieldRaise) {
      let top = 0;
      for (let i = 0; i < nsh; i++) { const r = s.shieldUp[i]; m.shieldUp[i] = r; if (r > top) top = r; }
      m.shieldRaise = top;
    }
    applyMechExtras(s, m);   // energy split, shield, lock (energy factors follow in the next body step); [C85] stun at S
    applyAuxSlots(s, m);     // [C85] slot ammo at S (the service's needsRepair counts it, service.js); [C86] ability cooldowns
    applyActive(s, m);       // [C86] height, running jump / charge, cloak and the ability buttons held at S (press edges)
    // [C109] knocked down at S (protocol v25, Monster Hunter): the replay keeps the legs standing, the torso within
    // ±pin.twist and the cockpit lying back as the host (stepMechBody); only the host knocks down / releases
    const dm = snap.defense.present && me < snap.defense.mechCount ? snap.defense.mech[me] : null;
    const knocked = !(m.downed > 0) && !!dm && dm.downed > 0;   // [C109 review] just knocked down: shown at once (below)
    m.downed = dm ? dm.downed : 0; m.pinnedBy = dm ? dm.pinnedBy : -1;
    // [C109 C111] the cockpit tilt of this hold (lieOf): the host's holdPose of the holding monster's type / tier at the
    // snapshot's wave size - a pure function, no wire change (the host computed it at the knock-down the same way)
    const hm = m.downed > 0 && m.pinnedBy >= 0 && m.pinnedBy < snap.defense.monsters.length
      && snap.defense.monsters[m.pinnedBy].active ? snap.defense.monsters[m.pinnedBy] : null;
    const def = this.ctx.world.defense;
    if (hm && def?.pin && def.types[hm.type]) {
      holdPose(def, this.ctx.rules.mech, hm.type, hm.tier, def.hunter ? huntScale(def, hm.type, snap.defense.wave) : 1, _pose);
      m.pinLie = _pose.lie;
    }
    // [C112] pulled at S (protocol v27): the replay drags it as the host's stepDrag (monsters.js dragMech: the monster's
    // place at S, its type's dragSpeed / holdGap at the wave size); the catch and the end are the host's only
    m.pulledBy = dm ? dm.pulledBy ?? -1 : -1;
    // [C113] ranged signatures' statuses at S (protocol v28; slowMul in the host's 1/255 steps: the legs replay exactly);
    // only the host puts them on
    if (dm && dm.slowT !== undefined) {
      m.slowT = dm.slowT; m.slowMul = dm.slowMul; m.lockT = dm.lockT;
      m.blind = dm.blind; m.blindT = dm.blindT; m.ink = dm.ink; m.inkT = dm.inkT; m.sway = dm.sway; m.swayT = dm.swayT;
    } else clearMechStatus(m);
    this.pullSpeed = 0;
    const pm = m.pulledBy >= 0 && m.pulledBy < snap.defense.monsters.length && snap.defense.monsters[m.pulledBy].active
      ? snap.defense.monsters[m.pulledBy] : null;
    const pt = pm && def ? def.types[pm.type] : null;
    if (pt && pt.sig && def.hunter) {
      const sc = huntScale(def, pm.type, snap.defense.wave);
      const R = this.ctx.rules;
      this.pullX = pm.x; this.pullZ = pm.z;
      this.pullGap = pt.radius * sc + R.mech.radius + pt.sig.holdGap * sc;
      this.pullSpeed = pt.sig.dragSpeed;
      this.pullStep = this.ctx.world.act ? this.ctx.world.act.stepHeight : R.defense.hunter.attacks.knockStepHeight;
    }
    // arms at S (cooldown is sent clamped at 0; swingHeld = the trigger at S, as after the host's tick S)
    const na = Math.min(s.armCount, m.arms.length);
    for (let i = 0; i < na; i++) {
      const a = m.arms[i], b = s.arms[i];
      a.alive = b.alive; a.trigger = b.trigger; a.swingHeld = b.trigger; a.ammo = b.ammo;
      // a reload under the wire's resolution still counts (flag), else ammo 0 would "fire" and start a new reload
      a.reloadTimer = b.reloading ? Math.max(b.reloadTimer, RELOAD_EPS) : 0;
      a.cooldown = b.cooldown; a.beamOn = b.beamOn;
      a.raise = b.raise; a.raiseIdle = b.raiseIdle; a.swingTimer = b.swingTimer; a.raiseShot = b.raiseShot;   // [C13]
      a.meleeVariant = b.meleeVariant;   // [C121] the host's variant counter (the replay then counts on from it)
    }
    // exact weapon timers, heat and energy split (fire rate / cooling factors) of the own mech (protocol v4): the
    // replay then fires on the host's ticks, also where a cooldown runs out exactly on a tick
    const ot = snap.ownTimers;
    if (ot && ot.count > 0 && snap.yourMech === me) {
      m.heat = ot.heat;
      m.energy.shield = ot.energy[0]; m.energy.weapons = ot.energy[1]; m.energy.move = ot.energy[2];
      const nt = Math.min(ot.count, na);
      for (let i = 0; i < nt; i++) {
        const a = m.arms[i];
        a.cooldown = ot.cooldown[i]; a.reloadTimer = ot.reloadTimer[i];
        a.refillWait = ot.refillWait[i]; a.refillTimer = ot.refillTimer[i];   // [C54] protocol v13
        a.raise = ot.raise[i]; a.raiseIdle = ot.raiseIdle[i]; a.swingTimer = ot.swingTimer[i];   // [C13] the first shot's tick
      }
    }
    // replay the commands the host has not applied yet: up to the client's command clock (it may be ahead of this
    // copy right after a new round reset it); none once the round is over (host tick frozen)
    const end = snap.phase ? S : Math.max(this.tick, history.cmdTick ?? this.tick);
    if (end <= S) {
      this.tick = S;
      m.prevX = m.x; m.prevZ = m.z; m.prevLegYaw = m.legYaw; m.prevTwist = m.twist; m.prevPitch = m.pitch;
      m.prevAlt = m.alt;   // [C86]
    } else {
      // a skipped tick repeats the newest command at or before it, as on the host
      let prev = null;
      for (let t = S; t > S - this.ringTick.length && !prev; t--) prev = history.commandAt(t);
      this.recClaim.fill(0);
      this.replayFrom = S;
      for (let t = S + 1; t <= end; t++) {
        const c = history.commandAt(t) ?? prev ?? this.last;
        this.#stepOne(c, t);
        prev = c;
        st.replayed++;
      }
      this.replayFrom = -1;
    }
    // the jump becomes an offset that decays; a large one is shown at once
    this.offX = shownX - m.x;
    this.offZ = shownZ - m.z;
    this.offYaw = angleDiff(m.legYaw, shownYaw);
    // [C109 review] the host turned the legs to the monster at once (setMechFacing): no smoothing, else PlayerController
    // clamps the aim round legs that are not the simulation's for a moment (aim beyond ±pin.twist)
    if (knocked || Math.hypot(this.offX, this.offZ) > NET_PREDICT.snapDistanceM
      || Math.abs(this.offYaw) > NET_PREDICT.snapAngleRad) {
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
    dst.servicing = m.servicing;   // [C60] predicted service (HUD at once; other mechs: NetMirror from the snapshot)
    dst.work = m.work; dst.workSlot = m.workSlot; dst.buildOpHeld = m.buildOpHeld;   // [C74] predicted work
    dst.downed = m.downed; dst.pinnedBy = m.pinnedBy;   // [C109] knocked down (counted on by the replay's body steps)
    dst.pulledBy = m.pulledBy;                          // [C112] dragged by tentacles (legs stand, the drag moves it)
    // [C113] ranged signatures' statuses (HUD icons, blind / ink overlay, the camera's sway at once)
    dst.slowT = m.slowT; dst.slowMul = m.slowMul; dst.lockT = m.lockT;
    dst.blind = m.blind; dst.blindT = m.blindT; dst.ink = m.ink; dst.inkT = m.inkT; dst.sway = m.sway; dst.swayT = m.swayT;
    dst.pinLie = m.pinLie;                              // [C109 C111] its cockpit tilt (ArenaView lieOf)
    // energy factors (the arena's leg prediction reads legTurnShare / legSpeedShare of this mech)
    dst.moveSpeedFactor = m.moveSpeedFactor; dst.moveTurnFactor = m.moveTurnFactor; dst.coolFactor = m.coolFactor;
    dst.fireRateFactor = m.fireRateFactor; dst.shieldRegenFactor = m.shieldRegenFactor;
    if (m.def.hasShieldRaise) {   // [C108] predicted shield raise (cockpit arm pose, HUD, leg prediction at once)
      const ns = Math.min(dst.shieldUp.length, m.shieldUp.length);
      for (let i = 0; i < ns; i++) dst.shieldUp[i] = m.shieldUp[i];
      dst.shieldRaise = m.shieldRaise; dst.shieldMove = m.shieldMove;
    }
    // predicted arm state (HUD: ammo, cooldown, reload at once); beams and firedTick stay the host's
    const na = Math.min(dst.arms.length, m.arms.length);
    for (let i = 0; i < na; i++) {
      const a = dst.arms[i], b = m.arms[i];
      if (!a.alive) continue;
      a.trigger = b.trigger; a.ammo = b.ammo; a.reloadTimer = b.reloadTimer; a.cooldown = b.cooldown;
      a.raise = b.raise; a.raiseIdle = b.raiseIdle; a.swingTimer = b.swingTimer; a.raiseShot = b.raiseShot;   // [C13] arm pose
      a.meleeVariant = b.meleeVariant;   // [C121 r3] predicted variant (AnimArms plays the swing the replay started)
    }
    // [C85 fix] predicted slots (HUD: ammo, cooldown, volley at once); firedTick stays the host's
    if (dst.aux && m.aux) {
      const nx = Math.min(dst.aux.length, m.aux.length);
      for (let k = 0; k < nx; k++) {
        const a = dst.aux[k], b = m.aux[k];
        a.ammo = b.ammo; a.cooldown = b.cooldown; a.burstLeft = b.burstLeft; a.trigger = b.trigger;
      }
    }
    // [C86] predicted jump / charge / fall / cloak time (camera height, HUD rows at once); cloaked / revealed stay the
    // host's (stepActive)
    dst.alt = m.alt; dst.prevAlt = m.prevAlt; dst.vy = m.vy;
    dst.actMove = m.actMove; dst.actSlot = m.actSlot; dst.actT = m.actT; dst.actDur = m.actDur;
    dst.actFromX = m.actFromX + this.offX; dst.actFromZ = m.actFromZ + this.offZ; dst.actFromY = m.actFromY;
    dst.actToX = m.actToX + this.offX; dst.actToZ = m.actToZ + this.offZ; dst.actToY = m.actToY; dst.actApex = m.actApex;
    dst.actHeld = m.actHeld; dst.cloak = m.cloak; dst.cloakSlot = m.cloakSlot;
    dst.legCos = Math.cos(dst.legYaw); dst.legSin = Math.sin(dst.legYaw);
    const t = dst.legYaw + dst.twist;
    dst.torsoCos = Math.cos(t); dst.torsoSin = Math.sin(t);
  }

  /** Mean prediction error (m) since the last resetStats */
  get meanError() { return this.stats.samples > 0 ? this.stats.sumError / this.stats.samples : 0; }
}
