// [C6-ring] Drapes a flat ring mesh (THREE.RingGeometry, rotation.x = -PI/2, child of a unit) over the terrain.
// Vertices are lifted to heightAt() + RINGS.height relative to the unit's own position.y. The state lives on the
// mesh (userData), so rings rebuilt by a unit are handled without extra bookkeeping. Redraws only when the unit moved
// or turned past the thresholds in config.js (RING_TERRAIN); no allocations after the first call per ring.
// The ring's geometry is unique per ring (each unit owns and disposes it).
import { RINGS, RING_TERRAIN } from '../config.js';

/**
 * @param {import('three').Mesh} ring   selection / team ring (RingGeometry, rotated flat)
 * @param {import('three').Object3D & {world:any}} unit   owner (position.y = ground or hover height, rotation.y = yaw)
 */
export function drapeRing(ring, unit) {
  if (!ring || !ring.visible) return; // hidden rings are refreshed when they show up (state stays stale)
  const world = unit.world;
  if (!world?.heightAt) return;
  const pos = ring.geometry.attributes.position;
  let s = ring.userData.terrain;
  if (!s) {
    // First use: remember the flat xy of every vertex, the ring height now comes from the vertices
    const n = pos.count;
    const base = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) { base[i * 2] = pos.getX(i); base[i * 2 + 1] = pos.getY(i); }
    s = ring.userData.terrain = { base, x: NaN, y: NaN, z: NaN, yaw: NaN };
    ring.position.y = 0;
  }
  const p = unit.position;
  const yaw = unit.rotation.y;
  if (Math.abs(p.x - s.x) < RING_TERRAIN.moveThreshold && Math.abs(p.z - s.z) < RING_TERRAIN.moveThreshold
    && Math.abs(p.y - s.y) < RING_TERRAIN.moveThreshold && Math.abs(yaw - s.yaw) < RING_TERRAIN.turnThreshold) return;
  s.x = p.x; s.y = p.y; s.z = p.z; s.yaw = yaw;
  const cos = Math.cos(yaw);
  const sin = Math.sin(yaw);
  const base = s.base;
  for (let i = 0, n = pos.count; i < n; i++) {
    // geometry (gx, gy) -> unit-local (gx, -gy) after the flat rotation, then yaw into the world
    const lx = base[i * 2];
    const lz = -base[i * 2 + 1];
    const wx = p.x + lx * cos + lz * sin;
    const wz = p.z - lx * sin + lz * cos;
    pos.setZ(i, world.heightAt(wx, wz) - p.y + RINGS.height);
  }
  pos.needsUpdate = true;
  ring.geometry.computeBoundingSphere(); // [C6 QA] lifted vertices: keep frustum culling right (reuses the sphere, no alloc)
}
