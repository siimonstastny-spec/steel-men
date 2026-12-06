// STEEL MEN: Crew - grey boxes for the arena targets (one box per hit zone, from TARGET_SHAPES), interpolated between
// simulation ticks. Zone materials are shared: normal (per zone colour), hit flash, destroyed. A destroyed target sinks
// into the ground until it respawns.

import * as THREE from 'three';
import { lerp, lerpAngle } from '../sim/math.js';

export class TargetsView {
  /**
   * @param {THREE.Scene} scene
   * @param {object} sim  ArenaSim
   * @param {object} cfg  ARENA_VIEW
   */
  constructor(scene, sim, cfg) {
    this.scene = scene;
    this.sim = sim;
    this.cfg = cfg;
    this.geometry = new THREE.BoxGeometry(1, 1, 1);
    this.zoneMats = new Map();   // colour -> material
    this.flashMat = new THREE.MeshLambertMaterial({ color: cfg.hitFlashColor, emissive: cfg.hitFlashColor, emissiveIntensity: cfg.hitFlashEmissive });
    this.deadMat = new THREE.MeshLambertMaterial({ color: cfg.zoneDestroyedColor });
    this.time = 0;
    this.items = sim.targets.map((t) => this.build(t));
  }

  materialFor(color) {
    let m = this.zoneMats.get(color);
    if (!m) { m = new THREE.MeshLambertMaterial({ color }); this.zoneMats.set(color, m); }
    return m;
  }

  build(target) {
    const body = new THREE.Group();
    const head = new THREE.Group();
    body.add(head);
    const zones = target.kind.shape.zones.map((z) => {
      const [x0, y0, z0, x1, y1, z1] = z.box;
      const mat = this.materialFor(this.cfg.targetZoneColors[z.id] ?? this.cfg.targetColor);
      const mesh = new THREE.Mesh(this.geometry, mat);
      mesh.scale.set(x1 - x0, y1 - y0, z1 - z0);
      mesh.position.set((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
      (z.turns ? head : body).add(mesh);
      return { mesh, mat, flashUntil: 0, state: 0 };   // state: 0 normal, 1 flash, 2 destroyed
    });
    this.scene.add(body);
    return { target, body, head, zones };
  }

  onHit(targetIndex, zoneIndex) {
    const z = this.items[targetIndex]?.zones[zoneIndex];
    if (z) z.flashUntil = this.time + this.cfg.hitFlashSeconds;
  }

  update(dt, alpha) {
    this.time += dt;
    const sink = this.cfg.wreckSink;
    for (let i = 0; i < this.items.length; i++) {
      const it = this.items[i];
      const t = it.target;
      it.body.position.set(lerp(t.prevX, t.x, alpha), t.alive ? 0 : -sink, lerp(t.prevZ, t.z, alpha));
      it.body.rotation.y = lerpAngle(t.prevYaw, t.yaw, alpha);
      it.head.rotation.y = lerpAngle(t.prevAimYaw, t.aimYaw, alpha) - it.body.rotation.y;
      for (let zi = 0; zi < it.zones.length; zi++) {
        const z = it.zones[zi];
        const state = !t.alive || t.zoneHp[zi] <= 0 ? 2 : z.flashUntil > this.time ? 1 : 0;
        if (state !== z.state) {
          z.state = state;
          z.mesh.material = state === 2 ? this.deadMat : state === 1 ? this.flashMat : z.mat;
        }
      }
    }
  }

  dispose() {
    for (const it of this.items) this.scene.remove(it.body);
    this.geometry.dispose();
    for (const m of this.zoneMats.values()) m.dispose();
    this.flashMat.dispose();
    this.deadMat.dispose();
  }
}
