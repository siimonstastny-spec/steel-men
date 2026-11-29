// Steel Men – GLB building model with the API of a procedural building (ProcModel, src/procedural/ProcModules.js), so
// Structure / DefenseStructure / Walls / Superweapons / PlacementHologram drive it unchanged (docs/notes/glb-deploy.md).
// Visual only. Clips: construct (scrubbed by the construction progress, setConstruction), idle / work loops, open /
// close (setOpen), fire (towers; railgun charge → fire), charge (superweapons: scrubbed by setCharge), destroy /
// explode (ruin, GlbWreck.js). Code nodes: turret (setAim yaw), barrel.
import * as THREE from 'three';
import { GLB_MODELS } from '../../config.js';
import { GlbModel } from './GlbModel.js';

export class GlbStructureModel extends GlbModel {
  constructor(tpl, opts) {
    super(tpl, { ...opts, lod: GLB_MODELS.buildingLod, name: 'GlbStructure' });
    this.progress = 1;            // construction 0..1 (setConstruction); 1 = finished (rest pose = last construct frame)
    this.constructAction = null;
    this.chargeAction = null;
    this.chargeRatio = 0;
    this.launching = 0;           // s the launch clip still plays (charge scrubbing waits)
    this.open = false;
    this.aimYaw = 0;
    this.pendingFire = null;      // s until the railgun's fire clip follows its charge clip
    this.turretBone = this.getBone('turret');
    this.hasConstruct = this.hasClip('construct');
    this.alwaysWork = GLB_MODELS.alwaysWork.includes(tpl.extras?.structure);
    this.glbCentre = null;        // built around the footprint centre (Structure.#attachModel)
    this.playLoop('idle');
  }

  /** Construction progress 0..1: the construct clip is held at that time (frame 0 = start, last = finished) */
  setConstruction(progress) {
    const p = progress < 0 ? 0 : progress > 1 ? 1 : progress;
    this.progress = p;
    if (!this.hasConstruct) return;
    const a = this.action('construct');
    if (p >= 1) {
      if (this.constructAction) { a.stop(); this.constructAction = null; }   // nodes return to the rest = finished pose
      return;
    }
    if (!this.constructAction) {
      this.mixer.stopAllAction();   // no idle while building (loops would fight the stages)
      this.loop = null;
      a.reset();
      a.setLoop(THREE.LoopOnce, 1);
      a.clampWhenFinished = true;
      a.play();
      a.paused = true;
      this.constructAction = a;
    }
    a.time = p * a.getClip().duration * (1 - GLB_MODELS.scrubEpsilon);
  }

  /** Turret yaw of a tower (DefenseStructure: procedural models turn only their head) */
  setAim(yaw) {
    this.aimYaw = yaw;
    if (this.turretBone) this.turretBone.rotation.y = yaw;
    else this.rotation.y = yaw;   // (#14) a tower GLB without a turret node turns as a whole (old GLB behaviour)
  }

  /** (#2) exclusive while a charge is held, the launch / railgun clips play */
  isExclusive() {
    return super.isExclusive() || this.chargeAction !== null || this.launching > 0 || this.pendingFire !== null;
  }

  /** (#4) tower aim composed onto clips that animate the turret (railgun fire) */
  currentYaw() { return this.aimYaw; }

  /** Tower shot: flash / recoil (railgun: charge → fire) */
  fire() {
    if (this.progress < 1) return;
    if (this.hasClip('charge') && this.hasClip('fire') && !this.chargeAction && this.pendingFire === null) {
      const len = this.playOnce('charge', true);
      this.pendingFire = len;
      return;
    }
    this.playOnce('fire');
  }

  /** Superweapon charge: the charge clip held at ratio × its length (state unused – the clip shows it) */
  setCharge(ratio) {
    this.chargeRatio = ratio;
    if (this.launching > 0 || this.progress < 1 || !this.hasClip('charge')) return;
    const a = this.action('charge');
    if (ratio <= 0) {
      if (this.chargeAction) { a.stop(); this.chargeAction = null; }
      return;
    }
    if (!this.chargeAction) {
      a.reset();
      a.setLoop(THREE.LoopOnce, 1);
      a.clampWhenFinished = true;
      a.play();
      a.paused = true;
      this.chargeAction = a;
    }
    a.time = Math.min(1, ratio) * a.getClip().duration * (1 - GLB_MODELS.scrubEpsilon);
  }

  /** Superweapon launch: fire clip (starts charged), then idle */
  launch() {
    if (this.chargeAction) { this.chargeAction.stop(); this.chargeAction = null; }
    this.launching = this.playOnce('fire');
  }

  /** Gate / door: open / close clips when the state changes (close starts open) */
  setOpen(open) {
    if (open === this.open) return;
    this.open = open;
    if (this.progress < 1) return;
    if (open) { this.stopClip('close'); this.playOnce('open', true); }
    else { this.stopClip('open'); this.playOnce('close', true); }
  }

  /**
   * Per-step visual update (Structure.update): LOD, idle / work loop, pending railgun shot, mixer.
   * @param {number} dt s
   * @param {boolean} working producing now (work loop)
   */
  tick(dt, working = false) {
    if (this.disposed) return;
    this.updateLod();
    if (this.launching > 0) this.launching -= dt;
    if (this.pendingFire !== null) {
      this.pendingFire -= dt;
      if (this.pendingFire <= 0) { this.pendingFire = null; this.stopClip('charge'); this.holdExclusive(this.playOnce('fire')); }
    }
    if (this.progress >= 1) this.playLoop((working || this.alwaysWork) && this.powered && this.hasClip('work') ? 'work' : 'idle');
    this.advance(dt);
  }

  // ---------- wreck (GlbWreck.js) ----------

  /** Ruin clip: 'explode' for a finished building that has it (reactor), else 'destroy'; returns its duration */
  playDestroy() {
    const explode = this.progress >= 1 && this.hasClip('explode');
    this.mixer.stopAllAction();   // nodes back to rest first (an interrupted construction must not leave the scaffold up)
    this.loop = this.constructAction = this.chargeAction = this.pendingFire = null;
    return this.playOnce(explode ? 'explode' : 'destroy', true);
  }

  tickWreck(dt) { if (!this.disposed) this.mixer.update(dt); }
}
