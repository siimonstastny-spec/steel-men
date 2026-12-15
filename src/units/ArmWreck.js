// Steel Men – utržená ruka ležící na zemi (vrak), kterou lze sebrat – SIT
// Při pádu hraje animaci Amputated*ArmSkeleton (ruka se zaškube a lehne si).
// [AN1-F1] The clip is display only: start transform, flight, landing (ARM_WRECK.landTime) and bounds come from the
// arm's rest pose (MechPart.restMatrix / restBounds); the drawn pose is only lifted onto the ground (#fitLook).
import * as THREE from 'three';
import { bindPart, retargetClip } from '../anim/AnimLibrary.js';
import { WRECK, ARM_WRECK } from '../config.js';
import { createArmWreckView } from './ProcMechVisual.js'; // [proc-robot]
import { applyWreckFog, restMatrix, modelRootNode } from './MechPart.js';

const UP = new THREE.Vector3(0, 1, 0);
const _box = new THREE.Box3();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _m = new THREE.Matrix4();

/**
 * [UPR2-W4] A part that leaves the game without a wreck (World.rollWreck failed): detached from the scene and the mech and
 * its own per-part material clones (MechPart makes them unique, shared geometries / textures stay) are released.
 */
export function discardPart(part) {
  part.object.removeFromParent();
  part.setHighlighted(false);
  part.mech = null;
  part.slot = null;
  part.wreck = null;
  for (const mesh of part.meshes) {
    for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) if (m?.userData?.unique) m.dispose();
  }
  part.meshes.length = 0; // nothing may pick it any more
}

export class ArmWreck {
  /**
   * @param {import('./MechPart.js').MechPart} part  utržená ruka
   * @param {import('../game/World.js').World} world
   * @param {THREE.Object3D} fromMech  robot, ze kterého ruka upadla
   * @param {object} lib               knihovna animací (AnimLibrary)
   */
  constructor(part, world, fromMech, lib) {
    this.part = part;
    this.object = part.object;
    this.team = fromMech.team; // [P2711-W2] owner of the mech it fell off (fog of war: own / allied wrecks are always shown)
    this.collected = false;
    this.grounded = false;
    this.landed = false;
    this.age = 0; // [AN1-F1] s since the arm fell off (landing waits ARM_WRECK.landTime, not for the clip)

    const slot = part.slot ?? part.key; // strana, ze které ruka upadla
    // [AN1-F1] start transform = the arm's rest-pose world transform (mount chain in rest pose × the mech's / vehicle's
    // own transform), not where the playing clip holds it: where the wreck flies is simulation state. Measured while
    // still mounted; the scene has no transform of its own (as scene.attach before).
    restMatrix(this.object, null, _m);
    part.mech = null;
    part.slot = null;
    part.wreck = this;
    part.setHighlighted(false);

    // Detach z trupu do hlavní scény (se zrcadlením)
    this.object.removeFromParent();
    _m.decompose(this.object.position, this.object.quaternion, this.object.scale);
    world.scene.add(this.object);
    const mirrored = this.object.scale.x < 0;
    // Ponecháme jen natočení robota, polohu „vleže“ určí animace
    this.object.quaternion.setFromAxisAngle(UP, fromMech.rotation.y);

    // Směr odskoku: od středu robota k ruce (vodorovně)
    fromMech.getWorldPosition(_a); // the mech / vehicle itself: its own transform, no animated node
    _b.copy(this.object.position);
    const dir = _b.sub(_a).setY(0);
    // Seeded random direction: where the wreck lands is simulation state (it can be picked up / shot)
    if (dir.lengthSq() < WRECK.minFlingDirection) dir.set(world.rng.next() - 0.5, 0, world.rng.next() - 0.5);
    dir.normalize();
    this.velocity = dir.multiplyScalar(WRECK.flingSpeed).add(new THREE.Vector3(0, WRECK.flingUp, 0));

    // Animace utržené ruky – [AN1-F1] display only (nothing of the simulation waits for it or reads its pose)
    this.mixer = new THREE.AnimationMixer(this.object);
    const src = lib?.amputated[slot];
    if (src) {
      const clip = retargetClip(src, bindPart(this.object, slot, lib, mirrored), lib);
      const action = this.mixer.clipAction(clip);
      action.setLoop(THREE.LoopOnce, 1);
      action.clampWhenFinished = true;
      action.play();
    }
    this.lookDuration = src?.duration ?? 0; // display: the clip plays out even after the wreck has landed
    this.lookTime = 0;
    this.lookGround = 0;                    // display: ground height under the landed wreck (#fitLook after landing)
    this.lookRoot = modelRootNode(this.object); // node lowered / lifted so the drawn (animated) arm lies on the ground
    // [proc-robot] procedural arm model following the (hidden) GLB arm – display only, null = GLB arm drawn
    this.procView = createArmWreckView(part, fromMech, world.scene);
  }

  /** Lze vrak zadat jako cíl sběru (i když ještě padá) */
  get available() { return !this.collected && !this.destroyed; }

  /**
   * Shape for weapon hits (world bounding box; cached once the wreck lies still). [AN1-F1] The arm's rest pose placed
   * at the wreck's transform (MechPart.restBounds) – the same on every client, whatever the fall clip shows.
   */
  bounds() {
    if (this.landed && this._bounds) return this._bounds;
    this._bounds = this.part.restBounds(this._bounds ?? new THREE.Box3());
    return this._bounds;
  }

  update(dt, world) {
    if (this.collected) return;
    applyWreckFog(this, world); // [P2711-W2] not drawn in the fog of war
    if (this.landed) {
      // [AN1-F1] display only: a fall clip longer than ARM_WRECK.landTime plays out instead of freezing mid-clip
      if (this.lookTime < this.lookDuration) { this.#fitLook(dt, this.lookGround); this.procView?.update(); }
      return;
    }
    const obj = this.object;
    this.age += dt;

    if (!this.grounded) {
      this.velocity.y -= WRECK.gravity * dt;
      obj.position.addScaledVector(this.velocity, dt);
    }

    // Dopad: nejnižší bod ruky v klidové póze nesmí jít pod terén ([AN1-F1] simulation: rest pose, not the clip pose)
    this.part.restBounds(_box);
    const ground = world.heightAt(obj.position.x, obj.position.z);
    if (this.grounded || _box.min.y <= ground) {
      obj.position.y += ground - _box.min.y;
      this.grounded = true;
      if (this.age >= ARM_WRECK.landTime) {
        this.landed = true;
        this._bounds = this.part.restBounds(this._bounds ?? new THREE.Box3()); // [AN1-F1] cache = the final resting place
        this.lookGround = ground;
      }
    }
    this.#fitLook(dt, ground);
    this.procView?.update(); // [proc-robot] visual only
  }

  /**
   * [AN1-F1] Display only: plays the fall clip and moves the arm model's root node up / down so the lowest point of the
   * DRAWN (animated) pose rests on the ground, as the whole wreck used to be moved. The simulation never sees it:
   * restMatrix / restBounds take that node in its rest pose. Allocates nothing.
   */
  #fitLook(dt, ground) {
    this.mixer.update(dt);
    this.lookTime += dt;
    const root = this.lookRoot;
    if (root) root.position.y = root.userData.rest.p[1];
    this.object.updateMatrixWorld(true);
    if (!root) return;
    _box.setFromObject(this.object);
    if (_box.isEmpty()) return;
    let lift = ground - _box.min.y;
    if (!this.grounded && lift < 0) lift = 0; // in flight it is only kept above the terrain
    if (lift === 0) return;
    root.position.y += lift / this.object.scale.y; // the wreck turns about Y only: local Y = world Y
    root.updateMatrixWorld(true);
  }

  /** Vrak sebrán – uvolní animace */
  dispose() {
    this.collected = true;
    this.object.visible = true; // [P2711-W2] the arm may have been hidden by the fog (truck cargo, remounted on a mech)
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.object);
    if (this.lookRoot) this.lookRoot.position.y = this.lookRoot.userData.rest.p[1]; // [AN1-F1] drop the ground fit
    this.procView?.dispose(); // [proc-robot] the GLB arm is drawn again (truck cargo, remounted on a mech)
    this.procView = null;
  }
}
