// STEEL MEN: Crew - [C121] copy of RTS src/anim/v2/LegRetarget.js (AN1-F7, 2026-12-15; own code of Crew from now on,
// only the config import changed: ANIM_V2.legIk -> ANIM_RIG.legIk; [C139] solveLeg takes the bisection steps).
// Leg retarget: legs of any leg set follow the rig's ankle path scaled by the leg scale s,
// solved by a two-bone IK (RTS blender/anim/v2/notes/rig.md "Retarget nohou"; reference clip_lib.two_bone_ik,
// check_clip.Asm.retarget). glTF / three.js frame: Y up, front +Z, +X = robot's left. Visual only, no allocations
// per call (module scratch objects). Blender → glTF: rotation about x keeps its angle, rotation about Blender y by b
// = rotation about glTF z by −b.
import * as THREE from 'three';
import { ANIM_RIG } from '../../config.js';

const DEG = Math.PI / 180;
const K = ANIM_RIG.legIk;
// Knee hinge range and hip pitch window in radians (config ANIM_V2.legIk = clip_lib.py KNEE_MAX, HIP_PITCH)
export const LEG_IK = {
  kneeMax: K.kneeMaxDeg * DEG, hipPitchMin: K.hipPitchMinDeg * DEG, hipPitchMax: K.hipPitchMaxDeg * DEG,
  iterations: K.iterations, coarseIterations: K.coarseIterations, rollEpsilon: K.rollEpsilon, epsilon: K.epsilon,
};

const AXIS_X = new THREE.Vector3(1, 0, 0);
const AXIS_Z = new THREE.Vector3(0, 0, 1);
const FORWARD = new THREE.Vector3(0, 0, 1);
const _d = new THREE.Vector3();
const _v = new THREE.Vector3();
const _u = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _qInv = new THREE.Quaternion();
const _qa = new THREE.Quaternion();
const _qb = new THREE.Quaternion();

/** |t0 + Rx(th)·s0| without allocations */
function legLength(t0, s0, th) {
  const c = Math.cos(th), s = Math.sin(th);
  const x = t0.x + s0.x;
  const y = t0.y + s0.y * c - s0.z * s;
  const z = t0.z + s0.y * s + s0.z * c;
  return Math.sqrt(x * x + y * y + z * z);
}

function wrapPi(x) {
  const t = (x + Math.PI) % (2 * Math.PI);
  return (t < 0 ? t + 2 * Math.PI : t) - Math.PI;
}

/**
 * Two-bone IK of one leg (all in one frame, e.g. the mech's rig space in the leg set's file units).
 * @param {THREE.Quaternion} qPelvis  pelvis rotation (parent of the thigh)
 * @param {THREE.Vector3} hip         hip pivot position
 * @param {THREE.Vector3} ankle       ankle target
 * @param {THREE.Vector3} t0          thigh rest offset hip → knee (leg set)
 * @param {THREE.Vector3} s0          shin rest offset knee → ankle (leg set)
 * @param {THREE.Quaternion} qFoot    wanted foot rotation in the frame (= rig foot world rotation)
 * @param {THREE.Quaternion} outThigh @param {THREE.Quaternion} outShin @param {THREE.Quaternion} outFoot  local results
 * @param {number} [iterations]  [C139 Crew] knee bisection steps (default LEG_IK.iterations; far / cheap: coarseIterations)
 */
export function solveLeg(qPelvis, hip, ankle, t0, s0, qFoot, outThigh, outShin, outFoot, iterations = LEG_IK.iterations) {
  _qInv.copy(qPelvis).invert();
  _d.subVectors(ankle, hip).applyQuaternion(_qInv);
  const L = _d.length();
  let th = 0;
  if (L < legLength(t0, s0, 0)) {
    let lo = 0, hi = LEG_IK.kneeMax;
    for (let i = 0; i < iterations; i++) {
      const mid = 0.5 * (lo + hi);
      if (legLength(t0, s0, mid) > L) lo = mid; else hi = mid;
    }
    th = 0.5 * (lo + hi);
  }
  outShin.setFromAxisAngle(AXIS_X, th);
  _v.copy(s0).applyQuaternion(outShin).add(t0);
  const len = _v.length();
  if (L > LEG_IK.epsilon) _d.multiplyScalar(len / L);
  // hip pitch about x: Blender (y, z) = glTF (−z, y)
  const R = Math.hypot(_v.y, _v.z);
  const delta = Math.atan2(_v.y, -_v.z);
  const c = R > LEG_IK.epsilon ? Math.max(-1, Math.min(1, -_d.z / R)) : 1;
  const ac = Math.acos(c);
  const c1 = wrapPi(ac - delta), c2 = wrapPi(-ac - delta);
  const ok1 = c1 >= LEG_IK.hipPitchMin && c1 <= LEG_IK.hipPitchMax;
  const ok2 = c2 >= LEG_IK.hipPitchMin && c2 <= LEG_IK.hipPitchMax;
  let a;
  if (ok1 && ok2) a = Math.abs(c1) <= Math.abs(c2) ? c1 : c2;
  else if (ok1) a = c1;
  else if (ok2) a = c2;
  else a = Math.abs(c1) <= Math.abs(c2) ? c1 : c2;
  _qa.setFromAxisAngle(AXIS_X, a);
  _u.copy(_v).applyQuaternion(_qa);
  // abduction (Blender y) = glTF z with the opposite sign
  const b = Math.atan2(_d.x, _d.y) - Math.atan2(_u.x, _u.y);
  _qb.setFromAxisAngle(AXIS_Z, -b);
  outThigh.multiplyQuaternions(_qb, _qa);
  outFoot.copy(qPelvis).multiply(outThigh).multiply(outShin).invert().multiply(qFoot);
}

/**
 * Ankle target of a leg set: rest ankle of the set + (rig ankle − rig rest ankle)·s, corrected for a rolling foot
 * (toes down → toe contact pinned, toes up → heel): += s·(q·pRig − pRig) − (q·pSet − pSet).
 * @param {THREE.Vector3} out
 * @param {THREE.Vector3} setRestAnkle @param {THREE.Vector3} rigAnkle @param {THREE.Vector3} rigRestAnkle
 * @param {number} s  leg scale
 * @param {THREE.Quaternion} qFootRig  rig foot rotation in the frame
 * @param {{toe:THREE.Vector3, heel:THREE.Vector3}} rigContacts  sole contact edges of the rig's (Earth Basic) foot, foot-joint space
 * @param {{toe:THREE.Vector3, heel:THREE.Vector3}} setContacts  same for the leg set
 */
export function ankleTarget(out, setRestAnkle, rigAnkle, rigRestAnkle, s, qFootRig, rigContacts, setContacts) {
  out.subVectors(rigAnkle, rigRestAnkle).multiplyScalar(s).add(setRestAnkle);
  _fwd.copy(FORWARD).applyQuaternion(qFootRig);
  const pitch = Math.atan2(-_fwd.y, Math.hypot(_fwd.x, _fwd.z));
  if (Math.abs(pitch) <= LEG_IK.rollEpsilon || !rigContacts || !setContacts) return out;
  const pr = pitch > 0 ? rigContacts.toe : rigContacts.heel;
  const pa = pitch > 0 ? setContacts.toe : setContacts.heel;
  _a.copy(pr).applyQuaternion(qFootRig).sub(pr).multiplyScalar(s);
  _b.copy(pa).applyQuaternion(qFootRig).sub(pa);
  return out.add(_a).sub(_b);
}

/**
 * Toe / heel contact edges of a foot (setup only, allocates): lowest vertices (within soleBand) of the foot meshes,
 * expressed in foot-joint space. toe = frontmost (+Z), heel = rearmost.
 * @param {THREE.Object3D} footJoint  joint the foot meshes hang under (its matrixWorld must be current, rest pose)
 * @param {number} soleBand  height band above the lowest vertex counted as sole (rig.md: 0.05 file units)
 */
export function footContacts(footJoint, soleBand) {
  const inv = new THREE.Matrix4().copy(footJoint.matrixWorld).invert();
  const p = new THREE.Vector3();
  const pts = [];
  footJoint.traverse((o) => {
    const pos = o.isMesh ? o.geometry?.attributes?.position : null;
    if (!pos) return;
    for (let i = 0; i < pos.count; i++) {
      p.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld).applyMatrix4(inv);
      pts.push(p.x, p.y, p.z);
    }
  });
  if (!pts.length) return null;
  let low = Infinity;
  for (let i = 1; i < pts.length; i += 3) low = Math.min(low, pts[i]);
  let zMin = Infinity, zMax = -Infinity;
  for (let i = 0; i < pts.length; i += 3) {
    if (pts[i + 1] >= low + soleBand) continue;
    zMin = Math.min(zMin, pts[i + 2]); zMax = Math.max(zMax, pts[i + 2]);
  }
  return { toe: new THREE.Vector3(0, low, zMax), heel: new THREE.Vector3(0, low, zMin) };
}
