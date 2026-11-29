// Steel Men – [K7] evacuation drop pod (visual only, no effect on the simulation): when a hero is wounded in co-op the pod descends
// on his position, waits a moment, lifts off and removes itself. Geometries and materials are shared by all pods (reference counted,
// freed with the last pod). Animation runs on wall-clock time from its own requestAnimationFrame loop that only exists while a pod
// is alive. `EvacPods` = the manager CampaignHud owns (scene + height function); `EvacPod` = one pod.
import * as THREE from 'three';

// ---- tunables (sizes in world units; times in seconds) ----
const HULL_RADIUS = 1.5;
const HULL_HEIGHT = 3.2;
const NOSE_HEIGHT = 1.6;
const LEG_LENGTH = 2.2;
const LEG_THICK = 0.22;
const LEG_SPREAD = 1.7;          // horizontal distance of a leg foot from the axis
const LEG_COUNT = 3;
const FLAME_RADIUS = 1.1;
const FLAME_LENGTH = 4.5;
const RING_INNER = 2.2;
const RING_OUTER = 3.2;
const SEGMENTS = 14;
const DESCEND_S = 2.4;
const HOLD_S = 2.2;
const ASCEND_S = 2.6;
const START_HEIGHT = 48;         // above the ground where the descent starts
const END_HEIGHT = 80;           // lift-off ends here, then the pod is removed
const FLAME_FLICKER_HZ = 22;
const FLAME_FLICKER = 0.25;      // ± relative length
const RING_MIN_SCALE = 0.55;
const MAX_FRAME_S = 0.1;         // a long frame (hidden tab) does not skip the whole animation
const HULL_COLOR = 0x9aa5b1;
const NOSE_COLOR = 0xd6dde4;
const LEG_COLOR = 0x5d6772;
const FLAME_COLOR = 0xffa648;
const RING_COLOR = 0xffd27a;
const RING_OPACITY = 0.55;
const FLAME_OPACITY = 0.85;

// ---- shared resources ----
let shared = null;
let refs = 0;

function acquire() {
  if (!shared) {
    const legGeo = new THREE.CylinderGeometry(LEG_THICK / 2, LEG_THICK / 2, 1, 6); // length via scale
    const flame = new THREE.ConeGeometry(FLAME_RADIUS, FLAME_LENGTH, SEGMENTS, 1, true);
    flame.rotateX(Math.PI);                      // flip: wide end up (at the hull), apex down
    flame.translate(0, -FLAME_LENGTH / 2, 0);    // origin at the wide end, the flame hangs below it
    shared = {
      geo: {
        hull: new THREE.CylinderGeometry(HULL_RADIUS * 0.8, HULL_RADIUS, HULL_HEIGHT, SEGMENTS),
        nose: new THREE.ConeGeometry(HULL_RADIUS * 0.8, NOSE_HEIGHT, SEGMENTS),
        leg: legGeo,
        flame,
        ring: new THREE.RingGeometry(RING_INNER, RING_OUTER, SEGMENTS * 2),
      },
      mat: {
        hull: new THREE.MeshStandardMaterial({ color: HULL_COLOR, metalness: 0.6, roughness: 0.45 }),
        nose: new THREE.MeshStandardMaterial({ color: NOSE_COLOR, metalness: 0.5, roughness: 0.4 }),
        leg: new THREE.MeshStandardMaterial({ color: LEG_COLOR, metalness: 0.5, roughness: 0.6 }),
        flame: new THREE.MeshBasicMaterial({ color: FLAME_COLOR, transparent: true, opacity: FLAME_OPACITY, blending: THREE.AdditiveBlending,
          depthWrite: false, side: THREE.DoubleSide }),
        ring: new THREE.MeshBasicMaterial({ color: RING_COLOR, transparent: true, opacity: RING_OPACITY, depthWrite: false, side: THREE.DoubleSide }),
      },
    };
  }
  refs++;
  return shared;
}

function release() {
  if (--refs > 0 || !shared) { refs = Math.max(0, refs); return; }
  for (const g of Object.values(shared.geo)) g.dispose();
  for (const m of Object.values(shared.mat)) m.dispose();
  shared = null;
  refs = 0;
}

const easeOut = (u) => 1 - (1 - u) * (1 - u);

export class EvacPod {
  /**
   * @param {{ scene: THREE.Object3D, x: number, y?: number, z: number }} opts  y = ground height at (x, z)
   */
  constructor({ scene, x, y = 0, z }) {
    const r = acquire();
    this.scene = scene;
    this.groundY = y;
    this.time = 0;
    this.disposed = false;
    this.group = new THREE.Group();
    this.group.position.set(x, y + START_HEIGHT, z);
    const hull = new THREE.Mesh(r.geo.hull, r.mat.hull);
    hull.position.y = HULL_HEIGHT / 2 + LEG_LENGTH * 0.6;
    const nose = new THREE.Mesh(r.geo.nose, r.mat.nose);
    nose.position.y = HULL_HEIGHT + LEG_LENGTH * 0.6 + NOSE_HEIGHT / 2;
    this.group.add(hull, nose);
    for (let i = 0; i < LEG_COUNT; i++) {
      const a = (i / LEG_COUNT) * Math.PI * 2;
      const leg = new THREE.Mesh(r.geo.leg, r.mat.leg);
      leg.scale.y = LEG_LENGTH;
      leg.position.set(Math.cos(a) * LEG_SPREAD * 0.5, LEG_LENGTH / 2, Math.sin(a) * LEG_SPREAD * 0.5);
      leg.rotation.set(Math.sin(a) * 0.35, 0, -Math.cos(a) * 0.35);   // splayed outward
      this.group.add(leg);
    }
    this.flame = new THREE.Mesh(r.geo.flame, r.mat.flame);
    this.flame.position.y = LEG_LENGTH * 0.6;
    this.group.add(this.flame);
    // landing marker: stays on the ground (outside the moving group)
    this.ring = new THREE.Mesh(r.geo.ring, r.mat.ring);
    this.ring.rotation.x = -Math.PI / 2;
    this.ring.position.set(x, y + 0.15, z);
    this.ring.scale.setScalar(RING_MIN_SCALE);
    this.group.frustumCulled = false;
    scene.add(this.ring, this.group);
  }

  /** Advances the animation; returns false when the pod is finished (the manager then disposes it) */
  update(dt) {
    if (this.disposed) return false;
    this.time += dt;
    const t = this.time;
    const holdAt = DESCEND_S;
    const liftAt = DESCEND_S + HOLD_S;
    const endAt = liftAt + ASCEND_S;
    if (t >= endAt) return false;
    let h;
    let burn = true;
    if (t < holdAt) {
      const u = t / DESCEND_S;
      h = START_HEIGHT * (1 - easeOut(u));
      this.ring.scale.setScalar(RING_MIN_SCALE + (1 - RING_MIN_SCALE) * u);
    } else if (t < liftAt) {
      h = 0;
      burn = false;
      this.ring.scale.setScalar(1);
    } else {
      const u = (t - liftAt) / ASCEND_S;
      h = END_HEIGHT * u * u;
      this.ring.visible = u < 0.5;
    }
    this.group.position.y = this.groundY + h;
    this.flame.visible = burn;
    if (burn) this.flame.scale.set(1, 1 + FLAME_FLICKER * Math.sin(t * FLAME_FLICKER_HZ * Math.PI * 2), 1);
    return true;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.scene.remove(this.group, this.ring);   // meshes only reference the shared geometries / materials
    this.group.clear();
    release();
  }
}

/** Owns the pods of one HUD and the animation loop (runs only while a pod exists) */
export class EvacPods {
  /** @param {{ scene: THREE.Object3D, heightAt?: (x: number, z: number) => number }} opts */
  constructor({ scene, heightAt = null }) {
    this.scene = scene;
    this.heightAt = heightAt;
    this.pods = [];
    this.raf = 0;
    this.last = 0;
    this.disposed = false;
    this.tick = (now) => this.#tick(now);
  }

  /** A pod on (x, z); non-finite coordinates are ignored */
  spawn(x, z) {
    if (this.disposed || !this.scene || !Number.isFinite(x) || !Number.isFinite(z)) return null;
    let y = 0;
    try { y = this.heightAt?.(x, z) ?? 0; } catch { y = 0; }
    const pod = new EvacPod({ scene: this.scene, x, y: Number.isFinite(y) ? y : 0, z });
    this.pods.push(pod);
    if (!this.raf) { this.last = 0; this.raf = requestAnimationFrame(this.tick); }
    return pod;
  }

  #tick(now) {
    this.raf = 0;
    if (this.disposed) return;
    const dt = this.last ? Math.min(MAX_FRAME_S, (now - this.last) / 1000) : 0;
    this.last = now;
    for (let i = this.pods.length - 1; i >= 0; i--) {
      if (!this.pods[i].update(dt)) { this.pods[i].dispose(); this.pods.splice(i, 1); }
    }
    if (this.pods.length) this.raf = requestAnimationFrame(this.tick);
  }

  dispose() {
    this.disposed = true;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    for (const p of this.pods) p.dispose();
    this.pods.length = 0;
    this.scene = null;
    this.heightAt = null;
  }
}
