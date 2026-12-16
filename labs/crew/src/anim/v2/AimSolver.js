// STEEL MEN: Crew - [C121] copy of RTS src/anim/v2/AimSolver.js (AN1-F7 / AN1-ML, 2026-12-15; own code of Crew from now
// on, unchanged; Crew uses aimShoulder with yaw 0 - the torso twist of the sim aims sideways).
// Aim of an arm mount on the MechRig (data/rts/anim.json mounts.<mount>.aimLimits, RTS anim-v2 §4, F4.md).
// The hold clip (aim_<mount>_L/R) points the muzzle straight ahead; the code turns the shoulder by the wanted yaw / pitch
// clamped to aimLimits (yaw + = outward, − = across the chest; mirrored for side R). Inward yaw beyond the limit is
// returned so the caller twists the torso (±torsoTwistMax), the rest is the turn of the whole unit. Visual only, no
// allocations (flat quaternion buffers, module scratch).
import * as THREE from 'three';

const DEG = Math.PI / 180;
const AXIS_X = new THREE.Vector3(1, 0, 0);
const AXIS_Y = new THREE.Vector3(0, 1, 0);
const _qYaw = new THREE.Quaternion();
const _qPitch = new THREE.Quaternion();
const _q = new THREE.Quaternion();
const _flat = new Float32Array(4);

/**
 * Turns the shoulder quaternion at q[off..off+3] (local, parent = torso) by yaw / pitch inside the mount limits.
 * Frame: glTF, front +Z, +X = robot's left; yaw + turns the muzzle towards +X (left), pitch + raises it.
 * @param {Float32Array} q   pose buffer (x, y, z, w per node)
 * @param {number} off       offset of the shoulder in q
 * @param {number} yaw       wanted yaw (rad) relative to the torso front
 * @param {number} pitch     wanted pitch (rad, + = up)
 * @param {{pitch:number[], yaw:number[]}} limits  mounts.<m>.aimLimits (deg)
 * @param {'L'|'R'} side     rig side of the arm (L = +X)
 * @param {number} weight    0..1 (fade of the aim layer)
 * @returns {number} yaw (rad) the shoulder could not take (for the torso twist)
 */
export function aimShoulder(q, off, yaw, pitch, limits, side, weight) {
  // outward = towards the arm's own side: +yaw for L (+X), −yaw for R
  const sign = side === 'L' ? 1 : -1;
  const out = yaw * sign;
  const yMin = (limits?.yaw?.[0] ?? 0) * DEG, yMax = (limits?.yaw?.[1] ?? 0) * DEG;
  const pMin = (limits?.pitch?.[0] ?? 0) * DEG, pMax = (limits?.pitch?.[1] ?? 0) * DEG;
  const outC = Math.min(yMax, Math.max(yMin, out));
  const pC = Math.min(pMax, Math.max(pMin, pitch));
  _qYaw.setFromAxisAngle(AXIS_Y, outC * sign * weight);
  // rig: + rotation about x swings the lower end back (raises an arm pointing forward → negative = up)
  _qPitch.setFromAxisAngle(AXIS_X, -pC * weight);
  _q.fromArray(q, off);
  _q.premultiply(_qPitch).premultiply(_qYaw);
  _q.toArray(_flat);
  q[off] = _flat[0]; q[off + 1] = _flat[1]; q[off + 2] = _flat[2]; q[off + 3] = _flat[3];
  return (out - outC) * sign;
}

/**
 * [AN1-ML] Pitches the torso quaternion at q[off] about the parent's x by `lean` (rad, + = forward / down, rig limits
 * convention), clamped so the torso's own x swing stays inside [xMin, xMax] (rad; an x already outside is not pushed
 * further). x swing read as 2·atan2(qx, qw) – the torso is mostly pitched about x, enough for a small visual lean.
 * @returns {number} the lean applied (rad)
 */
export function pitchTorso(q, off, lean, xMin, xMax) {
  const sw = q[off + 3] < 0 ? -1 : 1; // q and −q are the same turn
  const cur = 2 * Math.atan2(q[off] * sw, q[off + 3] * sw);
  const l = Math.min(Math.max(0, xMax - cur), Math.max(Math.min(0, xMin - cur), lean));
  if (l === 0) return 0;
  _qPitch.setFromAxisAngle(AXIS_X, l);
  _q.fromArray(q, off).premultiply(_qPitch).toArray(_flat);
  q[off] = _flat[0]; q[off + 1] = _flat[1]; q[off + 2] = _flat[2]; q[off + 3] = _flat[3];
  return l;
}

/**
 * Twists the torso quaternion at q[off] about the vertical by yaw (rad), clamped to ±max; returns the remainder.
 */
export function twistTorso(q, off, yaw, max, weight) {
  const y = Math.min(max, Math.max(-max, yaw));
  _qYaw.setFromAxisAngle(AXIS_Y, y * weight);
  _q.fromArray(q, off).premultiply(_qYaw).toArray(_flat);
  q[off] = _flat[0]; q[off + 1] = _flat[1]; q[off + 2] = _flat[2]; q[off + 3] = _flat[3];
  return yaw - y;
}
