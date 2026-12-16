// Steel Men – utržená ruka ležící na zemi (vrak), kterou lze sebrat – SIT
// [AN1-F1] Start transform, flight, landing (ARM_WRECK.landTime) and bounds come from the arm's body (MechPart.restMatrix /
// restBounds; [OL1-W3] data/mechSim.json, upright, no clip). Display only: a `look` node under the arm tips the drawn
// (V2) arm over so it lies on the ground (#fitLook) – the simulation never reads it.
import * as THREE from 'three';
import { WRECK, ARM_WRECK, MECH_BODY } from '../config.js';
import { createArmWreckView } from './ProcMechVisual.js'; // [proc-robot]
import { applyWreckFog, restMatrix } from './MechPart.js';
import { disposePickProxy, reparentPickProxy } from './PickProxy.js'; // [OL1-W4]

const UP = new THREE.Vector3(0, 1, 0);
const AXIS_Z = new THREE.Vector3(0, 0, 1);
const DEG = Math.PI / 180;
const _box = new THREE.Box3();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _b2 = new THREE.Vector3(); // tipLook scratch (the wreck's own scratch _b / _c are not shared with it)
const _c2 = new THREE.Vector3();

/**
 * [UPR2-W4] A part that leaves the game without a wreck (World.rollWreck failed): detached from the scene and the mech.
 * [OL1-W3] The body has no meshes / materials of its own; [OL1-W4] its invisible pick box (shared geometry / material) goes.
 */
export function discardPart(part) {
  part.object.removeFromParent();
  part.setHighlighted(false);
  part.mech = null;
  part.slot = null;
  part.wreck = null;
  part.procView?.dispose(); // [OL1-W4] a loose V2 view of the part (truck cargo) goes with it
  disposePickProxy(part); // nothing may pick it any more
}

/**
 * [OL1-W3] Display only: tips `look` about the centre of `box` (local Z, `angle` rad) and lifts it so the tipped box still rests
 * where the upright one does (its lowest point = the box's lowest point). Allocates nothing (module scratch).
 * [OL1-W4] Shared by the wreck (ArmWreck.#fitLook) and the arm riding on a truck (Vehicle cargo).
 * @param {THREE.Object3D} look
 * @param {THREE.Box3} box  the part's data box (MechPart.restBox)
 * @param {number} angle
 */
export function tipLook(look, box, angle) {
  look.quaternion.setFromAxisAngle(AXIS_Z, angle);
  box.getCenter(_c2);
  look.position.copy(_c2).sub(_b2.copy(_c2).applyQuaternion(look.quaternion)); // rotate about the box centre
  const s = Math.sin(angle);
  const c = Math.cos(angle);
  const lowest = Math.min(box.min.x * s, box.max.x * s) + Math.min(box.min.y * c, box.max.y * c) + look.position.y;
  look.position.y += box.min.y - lowest;
}

export class ArmWreck {
  /**
   * @param {import('./MechPart.js').MechPart} part  utržená ruka
   * @param {import('../game/World.js').World} world
   * @param {THREE.Object3D} fromMech  robot, ze kterého ruka upadla
   */
  constructor(part, world, fromMech) {
    this.part = part;
    this.object = part.object;
    this.team = fromMech.team; // [P2711-W2] owner of the mech it fell off (fog of war: own / allied wrecks are always shown)
    this.collected = false;
    this.grounded = false;
    this.landed = false;
    this.age = 0; // [AN1-F1] s since the arm fell off (landing waits ARM_WRECK.landTime)

    // [AN1-F1] start transform = the arm's world transform from the mount chain × the mech's / vehicle's own transform
    // (simulation nodes only): where the wreck flies is simulation state. Measured while still mounted; the scene has no
    // transform of its own (as scene.attach before).
    restMatrix(this.object, null, _m);
    part.mech = null;
    part.slot = null;
    part.wreck = this;
    part.setHighlighted(false);

    // Detach z trupu do hlavní scény
    this.object.removeFromParent();
    _m.decompose(this.object.position, this.object.quaternion, this.object.scale);
    world.scene.add(this.object);
    // Ponecháme jen natočení robota
    this.object.quaternion.setFromAxisAngle(UP, fromMech.rotation.y);

    // Směr odskoku: od středu robota k ruce (vodorovně)
    fromMech.getWorldPosition(_a); // the mech / vehicle itself: its own transform, no animated node
    _b.copy(this.object.position);
    const dir = _b.sub(_a).setY(0);
    // Seeded random direction: where the wreck lands is simulation state (it can be picked up / shot)
    if (dir.lengthSq() < WRECK.minFlingDirection) dir.set(world.rng.next() - 0.5, 0, world.rng.next() - 0.5);
    dir.normalize();
    // [OL1-W4] its own vector: `dir` is the module scratch _b, so every wreck shared one velocity (and #fitLook overwrote it)
    this.velocity = new THREE.Vector3().copy(dir).multiplyScalar(WRECK.flingSpeed);
    this.velocity.y += WRECK.flingUp;

    // [OL1-W3] display only: the drawn arm tips over sideways, away from the mech (local x of the fling direction)
    this.look = new THREE.Object3D();
    this.look.name = 'wreckLook';
    this.object.add(this.look);
    this.object.userData.lookNode = this.look; // ProcMechVisual anchors the drawn arm here
    reparentPickProxy(part, this.look); // [OL1-W6] the (invisible) pick box lies like the drawn arm, not upright
    _c.copy(this.velocity).setY(0).applyQuaternion(_q.copy(this.object.quaternion).invert());
    this.lookSign = _c.x >= 0 ? 1 : -1;
    // the drawn arm keeps the pose it had on the mech at the last frame: the look node starts at the arm's drawn place
    this.look.matrixWorld.copy(this.object.matrixWorld);
    // [proc-robot] V2 arm following the wreck – display only, null = nothing drawn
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
    if (this.landed) return;
    const obj = this.object;
    this.age += dt;

    if (!this.grounded) {
      this.velocity.y -= WRECK.gravity * dt;
      obj.position.addScaledVector(this.velocity, dt);
    }

    // Dopad: nejnižší bod ruky nesmí jít pod terén ([AN1-F1] simulation: the body box, never the drawn pose)
    this.part.restBounds(_box);
    const ground = world.heightAt(obj.position.x, obj.position.z);
    if (this.grounded || _box.min.y <= ground) {
      obj.position.y += ground - _box.min.y;
      this.grounded = true;
      if (this.age >= ARM_WRECK.landTime) {
        this.landed = true;
        this._bounds = this.part.restBounds(this._bounds ?? new THREE.Box3()); // [AN1-F1] cache = the final resting place
      }
    }
    this.#fitLook();
    this.procView?.update(); // [proc-robot] visual only
  }

  /**
   * [OL1-W3] Display only: tips the look node about the body box centre (local Z, away from the mech) by up to
   * MECH_BODY.wreckLook.lieAngleDeg over ARM_WRECK.landTime and lifts it so the tipped box still rests where the upright
   * one does (its lowest point = the body's lowest point, which the simulation puts on the ground). The simulation never
   * reads the look node (restMatrix / restBounds start at the arm root). Allocates nothing.
   */
  #fitLook() {
    const t = Math.min(1, this.age / ARM_WRECK.landTime);
    const angle = this.lookSign * MECH_BODY.wreckLook.lieAngleDeg * DEG * THREE.MathUtils.smoothstep(t, 0, 1);
    tipLook(this.look, this.part.restBox, angle);
  }

  /** Vrak sebrán – the look node goes (the arm is upright again: truck cargo, remounted on a mech) */
  dispose() {
    this.collected = true;
    this.object.visible = true; // [P2711-W2] the arm may have been hidden by the fog (truck cargo, remounted on a mech)
    this.procView?.dispose(); // [proc-robot] the drawn wreck goes
    this.procView = null;
    reparentPickProxy(this.part); // [OL1-W6] the pick box back on the (upright) arm before its look node goes
    this.look.removeFromParent();
    if (this.object.userData.lookNode === this.look) delete this.object.userData.lookNode;
  }
}
