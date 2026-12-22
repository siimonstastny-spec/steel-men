// Steel Men – GLB vehicle / aircraft model with the API of a procedural unit (ProcUnit, src/procedural/units/UnitKit.js),
// so Vehicle / CombatVehicle / Aircraft / ProcDriver drive it unchanged (docs/notes/glb-deploy.md). Visual only.
// Code nodes: turret (yaw, CombatVehicle sets rotation.y), barrel (setBarrelPitch), wheel_* / sprocket_* (spin by speed),
// track_* (UV scroll). Clips: idle / move / hover / fly loops, fire* / hit / reload / bomb bay one-shots, deploy (scrubbed
// by setDeployed), construct / repair / drill (setWork), cloak_in / cloak_out, destroy / burn / crash (wreck, GlbWreck.js).
// [VZ1-W2] new models <Type><Role><Planet>.glb: pickup / drop / unload (salvage cargo, playCargo), takeoff (playTakeoff),
// charge after a shot (recharge look), paired sockets (muzzle_b: no clip of its own), drawn turret yaw limit, wheels stand
// still while deployed (VEHICLE_GLB in config.js).
// [MD1] moving track cleats with the graphics option trackCleats (TrackCleats.js), deploy → scan cross-fade (sensor mast of
// TruckTargetingMercury), defence guns of JetBomberHeavyMars (aimBarrel, muzzle_tail with a clip of its own).
// [NM3-W2] shield truck: deploy scrubbed by the simulation's deployT, deploy → repair cross-fade while the aura heals
// (setAuraWork / auraOn); walker: `walk` clip paced by speed (and by turning on the spot), fire_aa against aircraft;
// pulse tank: `charge` stretched over the weapon's chargeTime (beginCharge), then `fire` from the charged pose; prism
// tank: the shots of a multi-target burst share one `fire` clip (docs/notes/nm3-w2.md).
import * as THREE from 'three';
import { GLB_MODELS, VEHICLE_GLB } from '../../config.js';
import { GlbModel } from './GlbModel.js';
import { attachCleats, releaseCleats, trackCleatsOn } from './TrackCleats.js'; // [MD1]
import { NM3_W2 } from './Nm3W2.js'; // [NM3-W2]

const _q = new THREE.Quaternion();
const _xAxis = new THREE.Vector3(1, 0, 0);
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const DEG = Math.PI / 180;

// Clip candidates per socket kind (first existing wins); constant arrays – no allocation per shot
const FIRE_MAIN = ['fire', 'fire_ground', 'fire_air', 'fire_missile'];
const FIRE_SECOND = ['fire_2', 'fire_aa', 'fire_air', 'fire'];
const FIRE_MISSILE = ['fire_missile', 'fire'];
const FIRE_LAUNCH = ['fire', 'fire_missile', 'fire_ground'];   // [VZ1-W2] JetFighterHeavyMars: missiles are in fire_ground
const FIRE_TAIL = ['fire_tail', 'fire_air'];   // [MD1] tail gun of a bomber (VEHICLE_GLB.splitClips)
const WHEEL_SIDE = /^(?:wheel|sprocket)_([LR])/;   // [MD1] track side of a wheel node
const WORK_CLIP = { build: 'construct', repair: 'repair' };

export class GlbUnitModel extends GlbModel {
  constructor(tpl, opts) {
    super(tpl, { ...opts, name: 'GlbUnit' });
    this.air = !!opts.air;
    this.speed = 0;
    this.turn = 0;
    this.throttle = 0;
    this.turretYaw = 0;
    this.barrelPitch = 0;
    this.deployed = 0;
    this.status = 'idle';
    this.workKind = 'none';
    this.workAmount = 0;
    this.working = false;
    this.drilling = false;
    this.turretBone = this.getBone('turret');
    this.barrelBone = this.getBone('barrel');
    this.barrelRest = this.barrelBone ? this.barrelBone.quaternion.clone() : null;
    // [NM3-W2] pitchLimits of a model whose barrel tilts further than the default (walker: 57° up at aircraft, prism: 52° up / 20° down)
    this.pitchLimits = NM3_W2.pitchLimits[tpl.model] ?? (this.hasClip('deploy') ? GLB_MODELS.artilleryPitchLimits : GLB_MODELS.pitchLimits);
    // wheels / sprockets spin around X by distance / radius; tracks scroll their UV
    this.wheels = [];
    for (const [name, radius] of tpl.wheelRadius) {
      const node = this.getBone(name);
      if (!node) continue;
      const side = tpl.cleats?.sideX[WHEEL_SIDE.exec(name)?.[1]] ?? 0;   // [MD1] sideways offset of the wheel's track
      this.wheels.push({ node, radius: radius * this.glbScale, rest: node.quaternion.clone(), angle: 0, x: side * this.glbScale });   // world radius (#1)
    }
    this.cleatRig = null;         // [MD1] moving track cleats (TrackCleats.js) while the graphics option draws them
    const tile = tpl.materials.paint?.userData?.detailTile;   // material extras: GLB units per detail tile
    this.trackUvPerUnit = 1 / ((tile > 0 ? tile : GLB_MODELS.defaultDetailTile) * this.glbScale);   // per world unit (#1)
    this.fireClips = new Map();   // socket name → clip name ('' = none), filled on first shot
    this.lastSocket = '';       // socket of the last fire() (dropBomb follows only a bomb socket)
    // queued one-shots (bomb bay, reload, drill): fixed slots sorted by time, no object per shot (#10)
    this.sequence = Array.from({ length: GLB_MODELS.sequenceSlots }, () => ({ name: '', at: 0, hold: false, loop: false }));
    this.sequenceCount = 0;
    this.sequenceTime = 0;
    this.workClip = null;         // construct / repair loop playing now (exclusive, #2)
    this.deployAction = null;
    this.hovers = this.hasClip('hover');   // [MD1] a hovering vehicle keeps floating while its mast is deployed
    this.scanMix = 0;             // [MD1] 0 = deploy clip … 1 = scan loop (cross-fade once fully deployed)
    // [NM3-W2] loop that follows `deploy`: scan (sensor mast, always once deployed) or repair (shield truck, only while the aura heals)
    this.afterDeploy = !this.hasClip('deploy') ? '' : this.hasClip('scan') ? 'scan' : opts.auraRepair && this.hasClip('repair') ? 'repair' : '';
    this.auraActive = false;      // [NM3-W2] the vehicle's repair aura healed in its last step (setAuraWork)
    this.auraHold = 0;            // s left of the repair look after the last healing step
    this.preCharge = opts.preCharge === true;   // [NM3-W2] a weapon charges before it fires: `charge` is not the recharge look
    this.charging = false;        // [NM3-W2] the charge clip plays (beginCharge … fire / grace)
    this.chargeLeft = 0;
    this.walks = this.hasClip('walk') && !this.hasClip('move');   // [NM3-W2] legs: `walk` is the move clip, paced by speed
    this.walkStride = (NM3_W2.walk.strides[tpl.model] ?? NM3_W2.walk.defaultStride) * this.glbScale;   // world units per cycle
    this.barrelRestPitch = (VEHICLE_GLB.barrelRestPitch[tpl.model] ?? 0) * DEG;   // [MD1] see aimBarrel
    const limit = opts.yawLimit;   // [VZ1-W3] drawn yaw limit (°) = the simulation's stats turret.yawLimit (opts in degrees → this.yawLimit in rad) or null
    this.yawLimit = limit > 0 ? limit * DEG : null;
    this.playLoop(this.#baseLoop());
  }

  /** [VZ1-W2] Turret yaw as drawn: the aim clamped to the model's yaw limit (TankStealthVenus: gun in the bow) */
  #drawnYaw() {
    const y = this.turretYaw;
    const l = this.yawLimit;
    return l === null ? y : y < -l ? -l : y > l ? l : y;
  }

  // ---------- procedural unit API ----------

  setMotion(speed, turn = 0) { this.speed = speed; this.turn = turn; }
  setThrottle(t) { this.throttle = clamp01(t); }

  /** Barrel elevation (rad, up positive), clamped to pitchLimits */
  setBarrelPitch(pitch) {
    const [lo, hi] = this.pitchLimits;
    this.barrelPitch = pitch < lo ? lo : pitch > hi ? hi : pitch;
    if (this.barrelBone) this.barrelBone.quaternion.copy(this.barrelRest).multiply(_q.setFromAxisAngle(_xAxis, -this.barrelPitch));
  }

  /** [MD1] Barrel at an absolute elevation (rad): the GLB may model it raised (VEHICLE_GLB.barrelRestPitch), same limits */
  aimBarrel(pitch) { this.setBarrelPitch(pitch - this.barrelRestPitch); }

  setTurretYaw(yaw) {
    this.turretYaw = yaw;
    if (this.turretBone) this.turretBone.rotation.y = this.#drawnYaw();
  }

  /** Flash / recoil clip of the weapon at a socket (visual only) */
  fire(socket = 'muzzle', atAir = false, sameBurst = false) {
    this.lastSocket = socket;
    let clip = this.fireClips.get(socket);
    if (clip === undefined) {
      const list = VEHICLE_GLB.pairedSockets.includes(socket) ? null   // [VZ1-W2] shot already in the pair's fire clip
        : socket === 'muzzle_tail' ? FIRE_TAIL : socket === 'muzzle_2' ? FIRE_SECOND : socket.startsWith('launch_2_') ? FIRE_MISSILE
          : socket.startsWith('launch') ? FIRE_LAUNCH : socket.startsWith('bomb') ? null : FIRE_MAIN;
      clip = list?.find((n) => this.hasClip(n)) ?? '';
      this.fireClips.set(socket, clip);
    }
    if (!clip) return;
    // [NM3-W2] a main gun against aircraft plays its fire_aa clip (WalkerGunMars: the barrel bundle tilts up, 2 turns instead of 1)
    if (atAir && clip === 'fire' && this.hasClip('fire_aa')) clip = 'fire_aa';
    // [NM3-W2] later shots of one multi-target burst (prism: 5 beams in 0.2 s) share the clip that is already running
    if (sameBurst && this.actions.get(clip)?.isRunning()) return;
    const recharge = VEHICLE_GLB.rechargeClip;
    if (clip === 'fire') { this.stopClip(recharge); this.charging = false; }   // [VZ1-W2] a new shot ends the recharge look
    const len = this.playOnce(clip);
    if (clip === 'fire' && this.preCharge) this.holdExclusive(len);   // [NM3-W2] starts in the charged pose: the base loop must not blend in
    else if (clip === 'fire' && this.hasClip('reload')) this.#queue('reload', len);
    else if (clip === 'fire' && this.hasClip(recharge)) this.#queue(recharge, len);   // [VZ1-W2] TankLaserHeavyMercury
  }

  /**
   * [NM3-W2] The weapon starts charging (chargeTime s, TankPulseVenus): the `charge` clip is stretched over that time and
   * holds its last frame until the shot (fire() plays `fire` from the charged pose). No shot in chargeTime + grace
   * (target died, stunned): it fades back to the base loop.
   */
  beginCharge(seconds) {
    const a = this.action(VEHICLE_GLB.rechargeClip);
    if (!a || !this.preCharge || !(seconds > 0) || this.disposed) return;
    a.reset();
    a.setLoop(THREE.LoopOnce, 1);
    a.clampWhenFinished = true;
    a.timeScale = a.getClip().duration / seconds;
    a.enabled = true;
    a.setEffectiveWeight(1);
    a.play();
    this.charging = true;
    this.chargeLeft = seconds + NM3_W2.charge.grace;
  }

  /** [NM3-W2] The vehicle's repair aura healed in its last step (Vehicle.tickProc): the repair look stays NM3_W2.auraHold s */
  setAuraWork(active) { this.auraActive = active; }

  /** [NM3-W2] The repair look (loop + beams) is on */
  get auraOn() { return this.auraHold > 0; }

  /**
   * [VZ1-W2] Salvage cargo event (Vehicle #load → 'pickup', #unload → 'unload'): the VEHICLE_GLB.cargoClips of that kind
   * the model has play once (together) and own the nodes they share with the base loop meanwhile
   */
  playCargo(kind) {
    const list = VEHICLE_GLB.cargoClips[kind];
    if (!list || this.disposed) return;
    let len = 0;
    for (let i = 0; i < list.length; i++) {
      if (!this.hasClip(list[i])) continue;
      const d = this.playOnce(list[i]);
      if (d > len) len = d;
    }
    if (len > 0) this.holdExclusive(len);
  }

  /** [VZ1-W2] Aircraft spawned on the ground and climbing: the 'takeoff' clip once (gear up), owns the hull meanwhile */
  playTakeoff() {
    if (!this.air || this.disposed || !this.hasClip('takeoff')) return;
    this.holdExclusive(this.playOnce('takeoff'));
  }

  /** Bomb dropped from bomb socket i: bay_open → bomb_drop → bay_close (once per run while the bay is open) */
  dropBomb(i = 0) {
    if (!this.lastSocket.startsWith('bomb') || this.isExclusive() || !this.hasClip('bomb_drop')) return;
    const open = this.playOnce('bay_open', true);
    const drop = this.tpl.clips.get('bomb_drop').duration;
    this.#queue('bomb_drop', open, true);
    this.#queue('bay_close', open + drop);
    this.holdExclusive(open + drop + (this.tpl.clips.get('bay_close')?.duration ?? 0));   // bay run owns hull / doors (#2)
  }

  /** Short shake when hit (ProcDriver calls it when the HP drop) */
  hit() { this.playOnce('hit'); }

  /** Artillery / targeting mast: the deploy clip scrubbed by v 0..1 (backwards = undeploy), scan loop once fully deployed */
  setDeployed(v) {
    const d = clamp01(v);
    if (d === this.deployed) return;
    this.deployed = d;
    const a = this.action('deploy');
    if (!a) return;
    if (d > 0) {
      if (!this.deployAction) {
        a.reset();
        a.setLoop(THREE.LoopOnce, 1);
        a.clampWhenFinished = true;
        a.setEffectiveWeight(1);
        a.play();
        a.paused = true;
        this.deployAction = a;
      }
      a.time = d * a.getClip().duration;
    } else if (this.deployAction) {
      a.stop();
      this.deployAction = null;
      if (this.afterDeploy) this.stopClip(this.afterDeploy);
      this.scanMix = 0;
    }
  }

  // [MD1] Cross-fade deploy ↔ scan (weights always add up to 1: both drive mast and spinner, the mixer would average them).
  // The scan starts where the deploy clip leaves the spinner (VEHICLE_GLB.scan.startTime).
  // [NM3-W2] The same for `repair` of the shield truck (NM3_W2.afterDeploy.repair), but only while the aura heals.
  #blendScan(dt) {
    const deploy = this.deployAction;
    const name = this.afterDeploy;
    if (!deploy || !name) return;
    const goal = this.deployed >= 1 && (name === 'scan' || this.auraHold > 0) ? 1 : 0;
    if (this.scanMix === goal) return;
    const next = this.action(name);
    if (!next) return;
    const cfg = name === 'scan' ? VEHICLE_GLB.scan : NM3_W2.afterDeploy[name];
    if (this.scanMix === 0) {
      next.reset().setLoop(THREE.LoopRepeat, Infinity);
      next.time = cfg.startTime;
      next.play();
    }
    const step = dt / cfg.fade;
    this.scanMix = goal ? Math.min(1, this.scanMix + step) : Math.max(0, this.scanMix - step);
    next.weight = this.scanMix;
    deploy.weight = 1 - this.scanMix;
    if (this.scanMix === 0) next.stop();
  }

  /** Builder / driller tool: construct / repair loops, drill_start → drill → drill_end */
  setWork(kind) {
    if (kind === this.workKind) return;
    const prev = this.workKind;
    this.workKind = kind;
    this.working = kind !== 'none';
    this.workAmount = this.working ? 1 : 0;
    if (this.workClip) { this.stopClip(this.workClip); this.workClip = null; }
    if (prev === 'harvest' && this.drilling) {
      this.drilling = false;
      this.stopClip('drill');
      this.holdExclusive(this.playOnce('drill_end'));   // (#2)
    }
    const clip = WORK_CLIP[kind];
    if (clip && this.hasClip(clip)) {
      this.action(clip).reset().setLoop(THREE.LoopRepeat, Infinity).play();
      this.workClip = clip;
    } else if (kind === 'harvest' && this.hasClip('drill')) {
      this.drilling = true;
      const start = this.playOnce('drill_start');
      this.#queue('drill', start, false, true);
    }
  }

  setStatus(name) { this.status = name; }

  /** Cloak with the cloak_in / cloak_out clips (glow shimmer) on top of the fade of GlbModel */
  setCloaked(v) {
    const was = this.cloak;
    if (v > 0) releaseCleats(this);   // [MD1] the cloaked copy of the paint covers the whole model
    super.setCloaked(v);
    if (was === 0&& this.cloak > 0) this.playOnce('cloak_in', true);
    else if (was > 0 && this.cloak === 0) { this.stopClip('cloak_in'); this.playOnce('cloak_out'); }
  }

  /** Per-step visual update: LOD, wheels / tracks, base loop, queued one-shots, mixer */
  tick(dt) {
    if (this.disposed) return;
    this.updateLod();
    if (this.tpl.cleats) {   // [MD1] follows the live graphics option
      const want = this.cloak === 0 && trackCleatsOn();
      if (want !== (this.cleatRig !== null)) { if (want) attachCleats(this); else releaseCleats(this); }
    }
    // [VZ1-W2] CombatVehicle writes the aim onto the turret bone; a model with a yaw limit draws it clamped
    if (this.yawLimit !== null && this.turretBone) this.turretBone.rotation.y = this.#drawnYaw();
    const dist = this.speed * dt;
    // [VZ1-W2] wheels / tracks stand still while (un)deployed: TankArtilleryMars rests on its folded wheels
    const turned = this.cleatRig !== null ? this.turn * dt : 0;   // [MD1] with moving cleats the wheels run at the speed of their track
    if ((dist !== 0 || turned !== 0) && this.deployed === 0) {
      for (let i = 0; i < this.wheels.length; i++) {
        const w = this.wheels[i];
        w.angle += (dist - turned * w.x) / w.radius;
        w.node.quaternion.copy(w.rest).multiply(_q.setFromAxisAngle(_xAxis, w.angle));
      }
      const dv = GLB_MODELS.trackUvSign * dist * this.trackUvPerUnit;
      for (let i = 0; i < this.trackMaterials.length; i++) { const map = this.trackMaterials[i].map; if (map) map.offset.y += dv; }
    }
    if (this.auraActive) this.auraHold = NM3_W2.auraHold;   // [NM3-W2]
    else if (this.auraHold > 0) this.auraHold -= dt;
    if (this.charging && (this.chargeLeft -= dt) <= 0) {   // [NM3-W2] no shot followed the charge
      this.charging = false;
      this.action(VEHICLE_GLB.rechargeClip)?.fadeOut(NM3_W2.charge.cancelFade);
    }
    if (!this.deployAction || this.hovers) this.playLoop(this.#baseLoop());
    if (this.walks) this.#paceWalk();
    this.#blendScan(dt);
    this.#runSequence(dt);
    this.advance(dt);
  }

  // ---------- wreck (GlbWreck.js) ----------

  /** Starts the death clip: ground units 'destroy', aircraft on the ground 'crash'; returns its duration */
  playDestroy() {
    this.#resetForWreck();
    return this.playOnce(this.hasClip('destroy') ? 'destroy' : 'crash', true);
  }

  /** Falling aircraft: burning loop ('burn') until the impact */
  playBurn() {
    this.#resetForWreck();
    const a = this.action('burn');
    if (a) a.reset().setLoop(THREE.LoopRepeat, Infinity).play();
  }

  /** Impact of a falling aircraft: 'crash' once (held) */
  playCrash() {
    this.stopClip('burn');
    return this.playOnce('crash', true);
  }

  /** Mixer step of a wreck (no LOD / motion logic) */
  tickWreck(dt) { if (!this.disposed) this.mixer.update(dt); }

  /** [MD1] Takes the moving cleats along (last vehicle of a type frees its InstancedMesh) */
  dispose() {
    releaseCleats(this);
    super.dispose();
  }

  // ---------- internal ----------

  /** (#2) exclusive while deployed ([MD1] not when hovering), drilling, a construct / repair loop or a timed one-shot (bomb bay, drill_end) plays */
  isExclusive() {
    return super.isExclusive() || (this.deployAction !== null && !this.hovers) || this.drilling || this.workClip !== null || this.charging;
  }

  /** (#4) code aim composed onto clips that animate turret / barrel */
  currentYaw() { return this.#drawnYaw(); }
  currentPitch() { return this.barrelPitch; }

  #baseLoop() {
    if (this.air) return this.hasClip('fly') ? 'fly' : 'idle';
    if (this.speed > GLB_MODELS.moveEpsilon && this.hasClip('move')) return 'move';
    if (this.walks && (this.speed > GLB_MODELS.moveEpsilon || Math.abs(this.turn) > NM3_W2.walk.minTurn)) return 'walk';   // [NM3-W2] turning on the spot steps too
    return this.hasClip('hover') ? 'hover' : 'idle';
  }

  /**
   * [NM3-W2] `walk` plays at speed / stride cycles per second, so a standing foot does not slide on the ground
   * (turning on the spot: the feet at turnRadius move with the hull's turn rate)
   */
  #paceWalk() {
    const a = this.loop;
    if (a === null || a !== this.action('walk')) return;
    const W = NM3_W2.walk;
    const pace = this.speed > GLB_MODELS.moveEpsilon ? this.speed : Math.abs(this.turn) * W.turnRadius * this.glbScale;
    a.timeScale = Math.min(W.maxTimeScale, pace / this.walkStride);
  }

  #resetForWreck() {
    releaseCleats(this);   // [MD1] a wreck has its static cleats
    this.mixer.stopAllAction();
    this.loop = null;
    this.sequenceCount = 0;
    this.deployAction = null;
    this.scanMix = 0;
    this.workClip = null;
    this.drilling = false;
    this.charging = false;
    this.auraActive = false;
    this.auraHold = 0;
    this.exclusiveUntil = 0;
    GlbModel.prototype.setCloaked.call(this, 0);   // fade back without the cloak_out clip
  }

  // (#10) inserts into the fixed slots, sorted by time; a full buffer drops the request (visual only)
  #queue(name, at, hold = false, loop = false) {
    const q = this.sequence;
    if (this.sequenceCount >= q.length) return;
    const time = this.sequenceTime + at;
    let i = this.sequenceCount++;
    const slot = q[i];   // the free slot object moves to its sorted place
    while (i > 0 && q[i - 1].at > time) { q[i] = q[i - 1]; i--; }
    q[i] = slot;
    slot.name = name; slot.at = time; slot.hold = hold; slot.loop = loop;
  }

  #runSequence(dt) {
    if (!this.sequenceCount) { this.sequenceTime = 0; return; }
    this.sequenceTime += dt;
    const q = this.sequence;
    while (this.sequenceCount && q[0].at <= this.sequenceTime) {
      const s = q[0];
      for (let i = 1; i < this.sequenceCount; i++) q[i - 1] = q[i];   // rotate the used slot to the end
      q[--this.sequenceCount] = s;
      if (s.name === 'bay_close') { this.stopClip('bay_open'); this.stopClip('bomb_drop'); }
      if (s.name === 'drill' && !this.drilling) continue;   // the drill stopped before the start clip ended
      if (s.loop) this.action(s.name)?.reset().setLoop(THREE.LoopRepeat, Infinity).play();
      else this.playOnce(s.name, s.hold);
    }
  }
}
