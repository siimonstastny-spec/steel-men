// STEEL MEN: Crew - small scalar math for the simulation (no three.js). Pure functions, no allocation.
// Also used by the view / input (interpolation, the local aim prediction must match the simulation exactly).

export const DEG_TO_RAD = Math.PI / 180;
const TWO_PI = Math.PI * 2;

export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

export const lerp = (a, b, t) => a + (b - a) * t;

/** Moves `current` towards `target` by at most `maxStep` (maxStep >= 0) */
export function approach(current, target, maxStep) {
  const d = target - current;
  if (d > maxStep) return current + maxStep;
  if (d < -maxStep) return current - maxStep;
  return target;
}

/** Angle wrapped to (-π, π] */
export function wrapAngle(a) {
  if (a > -Math.PI && a <= Math.PI) return a;
  a %= TWO_PI;
  if (a <= -Math.PI) a += TWO_PI;
  else if (a > Math.PI) a -= TWO_PI;
  return a;
}

/** Shortest signed difference b - a, in (-π, π] */
export const angleDiff = (a, b) => wrapAngle(b - a);

/** Turns angle `current` towards `target` along the shorter way by at most maxStep; result wrapped */
export function approachAngle(current, target, maxStep) {
  return wrapAngle(current + approach(0, angleDiff(current, target), maxStep));
}

/** Angle `a` limited to at most `max` away from `center` (shorter way); result wrapped */
export const clampAngleAround = (a, center, max) => wrapAngle(center + clamp(angleDiff(center, a), -max, max));

/** Interpolates angles along the shorter way */
export const lerpAngle = (a, b, t) => wrapAngle(a + angleDiff(a, b) * t);

/** Yaw (0 = -Z, positive = left) of a ground direction (dx, dz) */
export const yawOf = (dx, dz) => Math.atan2(-dx, -dz);
