// Steel Men – procedural ponytail of a campaign hero (HM4). The clips never drive hair_01 / hair_02; after every mixer step the
// tip of each bone follows its rest position (head + rest direction × length, drooped by gravity) through a damped spring in
// WORLD space, so the hair lags behind a running hero. The bone is then turned to point at the tip, at most maxAngleDeg away
// from its rest direction, and the tip never goes below the ground (a lying hero – death – lays the ponytail on the floor).
// Visual only; nothing is allocated per step (module scratch objects).
import * as THREE from 'three';
import { HERO_MODEL } from '../../config.js';

const P = HERO_MODEL.ponytail;
const MAX_ANGLE = P.maxAngleDeg * Math.PI / 180;
const UP = new THREE.Vector3(0, 1, 0);
const _parentPos = new THREE.Vector3();
const _parentQuat = new THREE.Quaternion();
const _parentScale = new THREE.Vector3();
const _head = new THREE.Vector3();
const _restDir = new THREE.Vector3();
const _target = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _qRest = new THREE.Quaternion();
const _qDelta = new THREE.Quaternion();
const _qId = new THREE.Quaternion();
const _qTmp = new THREE.Quaternion();

export class HeroPonytail {
  /**
   * @param {THREE.Object3D[]} bones  the chain in hierarchy order (parent first): hair_01, hair_02
   */
  constructor(bones) {
    this.chain = bones.map((bone, i) => ({
      bone,
      restQuat: bone.quaternion.clone(),
      // length of the bone in its own units: the distance to the next bone of the chain, the last one by constant
      length: bones[i + 1] ? bones[i + 1].position.length() : P.lastBoneLength,
      tip: new THREE.Vector3(),
      vel: new THREE.Vector3(),
      fresh: true,
    }));
    this.active = true;
  }

  /** Puts the bones back to their rest rotation (graphics quality switched the ponytail off) and forgets the spring state */
  rest() {
    for (const s of this.chain) { s.bone.quaternion.copy(s.restQuat); s.fresh = true; s.vel.set(0, 0, 0); }
    this.active = false;
  }

  /** Forget the spring state (the figure was moved away): the tips jump to their targets at the next step */
  snap() { for (const s of this.chain) s.fresh = true; }

  /**
   * One step after the mixer. groundY = world height of the ground under the hero, groundGap = clearance in world units.
   * The scene graph above the chain must be up to date (the caller refreshes the figure's world matrices).
   */
  update(dt, groundY, groundGap) {
    this.active = true;
    for (let i = 0; i < this.chain.length; i++) this.#bone(this.chain[i], dt, groundY + groundGap);
  }

  #bone(s, dt, minY) {
    const bone = s.bone;
    bone.quaternion.copy(s.restQuat);
    bone.parent.updateWorldMatrix(true, false);
    bone.parent.matrixWorld.decompose(_parentPos, _parentQuat, _parentScale);
    _head.copy(bone.position).applyMatrix4(bone.parent.matrixWorld);
    _restDir.copy(UP).applyQuaternion(_qRest.copy(_parentQuat).multiply(s.restQuat));
    const length = s.length * _parentScale.y;
    // Where the tip would hang without any motion: the rest tip, drooped by gravity
    _target.copy(_head).addScaledVector(_restDir, length);
    _target.y -= P.gravity * length;
    if (s.fresh || s.tip.distanceToSquared(_target) > (P.snapLengths * length) ** 2) {
      s.tip.copy(_target);
      s.vel.set(0, 0, 0);
      s.fresh = false;
    }
    // Damped spring of the tip (world space, sub-steps keep it stable after a long accumulated dt)
    const steps = Math.max(1, Math.ceil(dt / P.maxStep));
    const h = dt / steps;
    for (let n = 0; n < steps; n++) {
      s.vel.x += (P.stiffness * (_target.x - s.tip.x) - P.damping * s.vel.x) * h;
      s.vel.y += (P.stiffness * (_target.y - s.tip.y) - P.damping * s.vel.y) * h;
      s.vel.z += (P.stiffness * (_target.z - s.tip.z) - P.damping * s.vel.z) * h;
      s.tip.addScaledVector(s.vel, h);
    }
    // Bone length is fixed: direction head → tip, at most MAX_ANGLE from the rest direction
    _dir.copy(s.tip).sub(_head);
    if (_dir.lengthSq() < P.minLengthSq) _dir.copy(_restDir);
    _dir.normalize();
    _qDelta.setFromUnitVectors(_restDir, _dir);
    const angle = 2 * Math.acos(Math.min(1, Math.abs(_qDelta.w)));
    if (angle > MAX_ANGLE) {
      _qId.identity();
      _qDelta.copy(_qId.slerp(_qDelta, MAX_ANGLE / angle));
    }
    _dir.copy(_restDir).applyQuaternion(_qDelta);
    // Never below the ground: the tip is put on the floor and slides along it at the bone length
    const dy = minY - _head.y;
    if (_head.y + _dir.y * length < minY && Math.abs(dy) < length) {
      const flat = Math.hypot(_dir.x, _dir.z);
      const reach = Math.sqrt(length * length - dy * dy);
      if (flat > P.minFlat) _dir.set((_dir.x / flat) * reach, dy, (_dir.z / flat) * reach).divideScalar(length);
      else _dir.set(0, dy / length, 0);
    }
    s.tip.copy(_head).addScaledVector(_dir, length);   // the spring state follows what was drawn
    // Local rotation: worldDelta · parentWorld · rest, expressed in the parent's frame
    _qDelta.setFromUnitVectors(_restDir, _dir);
    bone.quaternion.copy(_qTmp.copy(_parentQuat).invert()).multiply(_qDelta).multiply(_parentQuat).multiply(s.restQuat);
  }
}
