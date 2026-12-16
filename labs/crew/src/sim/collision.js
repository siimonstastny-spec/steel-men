// STEEL MEN: Crew - collision primitives of the simulation (pure, no allocation, no three.js).

const EPS = 1e-9;

/**
 * Segment p0 + d * t (t in [0, 1]) against an axis-aligned box (slab method). Returns the entry t, 0 when p0 starts
 * inside, -1 when the segment misses.
 */
export function segmentAabb(x0, y0, z0, dx, dy, dz, minX, minY, minZ, maxX, maxY, maxZ) {
  let tMin = 0;
  let tMax = 1;
  // X slab
  if (Math.abs(dx) < EPS) {
    if (x0 < minX || x0 > maxX) return -1;
  } else {
    const inv = 1 / dx;
    let t1 = (minX - x0) * inv;
    let t2 = (maxX - x0) * inv;
    if (t1 > t2) { const s = t1; t1 = t2; t2 = s; }
    if (t1 > tMin) tMin = t1;
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return -1;
  }
  // Y slab
  if (Math.abs(dy) < EPS) {
    if (y0 < minY || y0 > maxY) return -1;
  } else {
    const inv = 1 / dy;
    let t1 = (minY - y0) * inv;
    let t2 = (maxY - y0) * inv;
    if (t1 > t2) { const s = t1; t1 = t2; t2 = s; }
    if (t1 > tMin) tMin = t1;
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return -1;
  }
  // Z slab
  if (Math.abs(dz) < EPS) {
    if (z0 < minZ || z0 > maxZ) return -1;
  } else {
    const inv = 1 / dz;
    let t1 = (minZ - z0) * inv;
    let t2 = (maxZ - z0) * inv;
    if (t1 > t2) { const s = t1; t1 = t2; t2 = s; }
    if (t1 > tMin) tMin = t1;
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return -1;
  }
  return tMin;
}

/**
 * [C138] Segment p0 + d * t (t in [0, 1]) against an upright cylinder (axis through (cx, cz), radius r, from minY to
 * maxY). Returns the entry t, 0 when p0 starts inside, -1 when the segment misses. No allocation.
 */
export function segmentCylinder(x0, y0, z0, dx, dy, dz, cx, cz, r, minY, maxY) {
  let tMin = 0;
  let tMax = 1;
  if (Math.abs(dy) < EPS) {
    if (y0 < minY || y0 > maxY) return -1;
  } else {
    const inv = 1 / dy;
    let t1 = (minY - y0) * inv;
    let t2 = (maxY - y0) * inv;
    if (t1 > t2) { const s = t1; t1 = t2; t2 = s; }
    if (t1 > tMin) tMin = t1;
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return -1;
  }
  const fx = x0 - cx;
  const fz = z0 - cz;
  const c = fx * fx + fz * fz - r * r;
  const a = dx * dx + dz * dz;
  if (a < EPS) {
    if (c > 0) return -1;              // vertical segment beside the cylinder
  } else {
    const b = fx * dx + fz * dz;
    const disc = b * b - a * c;
    if (disc < 0) return -1;
    const s = Math.sqrt(disc);
    const t1 = (-b - s) / a;
    const t2 = (-b + s) / a;
    if (t1 > tMin) tMin = t1;
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return -1;
  }
  return tMin;
}

/**
 * Pushes a circle (body.x, body.z, radius r) out of an axis-aligned rectangle on the ground. Mutates body; returns true
 * when it was pushed.
 */
export function pushCircleOutOfRect(body, r, minX, minZ, maxX, maxZ) {
  const cx = body.x < minX ? minX : body.x > maxX ? maxX : body.x;
  const cz = body.z < minZ ? minZ : body.z > maxZ ? maxZ : body.z;
  const dx = body.x - cx;
  const dz = body.z - cz;
  const d2 = dx * dx + dz * dz;
  if (d2 >= r * r) return false;
  if (d2 > EPS) {
    const d = Math.sqrt(d2);
    body.x = cx + (dx / d) * r;
    body.z = cz + (dz / d) * r;
    return true;
  }
  // centre inside the rectangle: leave through the nearest side
  const left = body.x - minX;
  const right = maxX - body.x;
  const back = body.z - minZ;
  const front = maxZ - body.z;
  const m = Math.min(left, right, back, front);
  if (m === left) body.x = minX - r;
  else if (m === right) body.x = maxX + r;
  else if (m === back) body.z = minZ - r;
  else body.z = maxZ + r;
  return true;
}

/** Pushes circle `body` (radius r) out of a circle at (cx, cz) with radius cr. Mutates body; true when pushed. */
export function pushCircleOutOfCircle(body, r, cx, cz, cr) {
  const dx = body.x - cx;
  const dz = body.z - cz;
  const min = r + cr;
  const d2 = dx * dx + dz * dz;
  if (d2 >= min * min) return false;
  if (d2 > EPS) {
    const d = Math.sqrt(d2);
    body.x = cx + (dx / d) * min;
    body.z = cz + (dz / d) * min;
  } else {
    body.z = cz + min;   // exactly on top: deterministic direction
  }
  return true;
}
