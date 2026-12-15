// Steel Men – legs or torso thrown off a destroyed mech (rules.salvageDrop in stats.json).
// A salvageable wreck stays on the ground as loot: mechs cannot mount it in the field. A future builder
// unit will carry it to the base (the mech assembly building) where it can be researched – see
// rules.salvageResearch and World.takeSalvage. A non-salvageable piece is just charred debris (e.g. a
// torso left hanging after its legs were thrown off) that falls over and sinks like the hulk.
import * as THREE from 'three';
import { WRECK, MECH } from '../config.js';
// [AN1-F1] Simulation without animation: start transform, landing and bounds come from the part's rest pose
// (MechPart.restMatrix / restBounds), not from the death pose the clips left; the drawn pose is only fitted onto the ground.
import { applyWreckFog, restMatrix, modelRootNode } from './MechPart.js'; // [P2711] hidden in the fog of war like other foreign objects
import { createSalvageWreckView } from './ProcMechVisual.js'; // [V2R-W2b] V2 legs / torso (display only)

const _box = new THREE.Box3();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _axis = new THREE.Vector3();
const _m = new THREE.Matrix4();          // [AN1-F1] rest-pose start transform
const _lift = new THREE.Vector3();       // [AN1-F1] #fitLook: ground offset in part space
const _invQ = new THREE.Quaternion();    // [AN1-F1] #fitLook: inverse orientation of the wreck

export class SalvageWreck {
  /**
   * @param {import('./MechPart.js').MechPart} part  legs or torso, already removed from mech.parts
   * @param {import('../game/World.js').World} world
   * @param {THREE.Object3D} fromMech  destroyed mech
   * @param {object} [opts]  { salvageable = true }
   */
  constructor(part, world, fromMech, { salvageable = true } = {}) {
    this.part = part;
    this.object = part.object;
    this.salvageable = salvageable;
    this.collected = false;
    this.grounded = false;
    this.landed = false;
    this.removed = false;
    this.team = fromMech.team; // [P2711] owner of the destroyed mech (fog of war display only)
    this.sinkTimer = MECH.hulkSinkDelay;
    // What a builder delivers to the base (research of enemy-exclusive parts, rules.salvageResearch)
    this.info = {
      path: part.stats.path, set: part.set, kind: part.stats.kind, race: part.stats.race,
      hp: part.hp, maxHp: part.maxHp, team: fromMech.team,
    };

    // [AN1-F1] start = the part's rest-pose world transform (mount chain in rest pose × the mech's / vehicle's own
    // transform), measured while still attached – not where the death clip holds it. The scene has no transform.
    restMatrix(this.object, null, _m);
    part.mech = null;
    part.slot = null;
    part.wreck = this;
    part.setHighlighted(false);
    part.setCharred(!salvageable);

    this.object.removeFromParent();
    _m.decompose(this.object.position, this.object.quaternion, this.object.scale);
    world.scene.add(this.object);
    // [AN1-F1] display only: the model's root node is moved so the drawn (death) pose lies on the ground (#fitLook)
    this.lookRoot = modelRootNode(this.object);
    this.lookBase = this.lookRoot ? this.lookRoot.position.clone() : null; // its pose when thrown off (frozen clip pose)
    // Fling away from the hulk and fall over around a random horizontal axis
    fromMech.getWorldPosition(_a); // the mech / vehicle itself: its own transform, no animated node
    _b.copy(this.object.position);
    const dir = _b.sub(_a).setY(0);
    // Seeded random direction: where the loot lands is simulation state
    if (dir.lengthSq() < WRECK.minFlingDirection) dir.set(world.rng.next() - 0.5, 0, world.rng.next() - 0.5);
    dir.normalize();
    this.velocity = dir.clone().multiplyScalar(WRECK.flingSpeed).setY(WRECK.flingUp);
    const tilt = WRECK.salvageTilt[this.info.kind] ?? 0;
    _axis.set(-dir.z, 0, dir.x).normalize(); // falls in the fling direction
    this.startQuat = this.object.quaternion.clone();
    this.endQuat = new THREE.Quaternion().setFromAxisAngle(_axis, tilt).multiply(this.startQuat);
    this.tiltTime = 0;
    // [V2R-W2b] the V2 part of a mech drawn by V2 follows the (hidden) stand-in part – display only, null = stand-in drawn
    this.procView = createSalvageWreckView(part, fromMech, world.scene);
  }

  /** Can be picked up (by the future builder unit) */
  get available() { return this.salvageable && !this.collected && !this.destroyed && this.landed; }

  /**
   * Shape for weapon hits (world bounding box; cached once the wreck lies still). [AN1-F1] The part's own geometry in
   * its rest pose at the wreck's transform (MechPart.restBounds) – no animated node.
   */
  bounds() {
    if (this.landed && this._bounds) return this._bounds;
    this._bounds = this.part.restBounds(this._bounds ?? new THREE.Box3());
    return this._bounds;
  }

  update(dt, world) {
    if (this.collected || this.removed) return;
    applyWreckFog(this, world);
    const obj = this.object;
    if (this.landed) { if (!this.salvageable) this.#sink(dt, world); return; }

    this.tiltTime = Math.min(WRECK.salvageTiltTime, this.tiltTime + dt);
    obj.quaternion.slerpQuaternions(this.startQuat, this.endQuat, this.tiltTime / WRECK.salvageTiltTime);
    if (!this.grounded) {
      this.velocity.y -= WRECK.gravity * dt;
      obj.position.addScaledVector(this.velocity, dt);
    }
    // The lowest point of the part must not go below the terrain ([AN1-F1] simulation: rest pose, MechPart.restBounds)
    this.part.restBounds(_box);
    const ground = world.heightAt(obj.position.x, obj.position.z);
    if (this.grounded || _box.min.y <= ground) {
      obj.position.y += ground - _box.min.y;
      this.grounded = true;
      if (this.tiltTime >= WRECK.salvageTiltTime) {
        this.landed = true;
        this._bounds = this.part.restBounds(this._bounds ?? new THREE.Box3()); // [AN1-F1] cache = the final resting place
      }
    }
    this.#fitLook(ground);
  }

  /**
   * [AN1-F1] Display only: moves the model's root node so the lowest point of the DRAWN pose (the death pose the clips
   * left, incl. arms still hanging on a torso) rests on the ground, as the whole wreck used to be moved. The simulation
   * never sees it (restMatrix takes that node in its rest pose). Allocates nothing.
   */
  #fitLook(ground) {
    const root = this.lookRoot;
    if (!root) return;
    root.position.copy(this.lookBase);
    this.object.updateMatrixWorld(true);
    _box.setFromObject(this.object);
    if (_box.isEmpty()) return;
    let lift = ground - _box.min.y;
    if (!this.grounded && lift < 0) lift = 0; // in flight it is only kept above the terrain
    if (lift === 0) return;
    // world up × lift in the space of the (tilted, scaled) wreck = the root node's parent space
    _lift.set(0, lift, 0).applyQuaternion(_invQ.copy(this.object.quaternion).invert()).divide(this.object.scale);
    root.position.add(_lift);
    root.updateMatrixWorld(true);
  }

  /** Taken by a carrier – the caller owns the part from now on */
  dispose() {
    this.collected = true;
    this.object.visible = true;
    this.#dropView();
  }

  // [V2R-W2b] the V2 part goes, the stand-in is drawn again wherever the part ends up (display only)
  #dropView() {
    this.procView?.dispose();
    this.procView = null;
  }

  #sink(dt, world) {
    if ((this.sinkTimer -= dt) > 0) return;
    this.object.position.y -= MECH.sinkSpeed * dt;
    if (this.object.position.y < world.heightAt(this.object.position.x, this.object.position.z) - MECH.sinkDepth) {
      this.removed = true;
      this.#dropView();
    }
  }
}
