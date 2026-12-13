// STEEL MEN: Crew - [C107] Monster Hunter: the landing circle of a leaping monster on the ground, shown during its flight
// (from its MONSTER_LEAP event: landing point, attack radius, flight time), so mechs see where it comes down. Works the
// same on the host and on a network client (the events travel; the monster's state LEAP comes with the snapshot).
//
// One InstancedMesh for the fill (a disc growing to the full radius as the landing nears), one for the edge ring and one
// for a dark rim outside it (contrast on pale shallow water; C107 review), one instance per pool slot at most; geometries / materials shared, freed by dispose(). No allocation per frame.
// Look: rules.defense.hunter.view.marker (src/config/arena.js ARENA_DEFENSE.hunter.view).

import * as THREE from 'three';
import { EV } from '../sim/events.js';
import { MONSTER_STATE } from '../sim/monsters.js';

const TAU = Math.PI * 2;

const _m = new THREE.Matrix4();

export class LeapMarkers {
  /**
   * @param {THREE.Scene} scene
   * @param {object} sim  ArenaSim (host) or the network mirror's sim (sim.monsters, sim.world.defense, sim.rules)
   */
  constructor(scene, sim, effectScale = 1) {
    this.scene = scene;
    this.sim = sim;
    const cfg = sim.rules.defense.hunter.view.marker;
    const segments = effectScale < cfg.lowEffectScale ? cfg.lowSegments : cfg.segments;   // graphics setting
    this.cfg = cfg;
    const capacity = sim.monsters.list.length;
    this.capacity = capacity;
    // per pool slot: the leap being shown (id 0 = none)
    this.id = new Float64Array(capacity);   // monster ids grow as u32: a double keeps them exact
    this.x = new Float32Array(capacity);
    this.z = new Float32Array(capacity);
    this.r = new Float32Array(capacity);
    this.left = new Float32Array(capacity);
    this.flight = new Float32Array(capacity);
    this.time = 0;

    this.fillGeo = new THREE.CircleGeometry(1, segments).rotateX(-Math.PI / 2);
    this.edgeGeo = new THREE.RingGeometry(cfg.edgeInnerShare, 1, segments, 1).rotateX(-Math.PI / 2);
    this.rimGeo = new THREE.RingGeometry(1, cfg.rimOuterShare, segments, 1).rotateX(-Math.PI / 2);   // dark contrast rim
    this.fillMat = new THREE.MeshBasicMaterial({ color: cfg.color, transparent: true, opacity: cfg.fillOpacity, depthWrite: false });
    this.edgeMat = new THREE.MeshBasicMaterial({ color: cfg.color, transparent: true, opacity: cfg.edgeOpacity, depthWrite: false });
    this.rimMat = new THREE.MeshBasicMaterial({ color: cfg.rimColor, transparent: true, opacity: cfg.rimOpacity, depthWrite: false });
    this.fill = new THREE.InstancedMesh(this.fillGeo, this.fillMat, capacity);
    this.edge = new THREE.InstancedMesh(this.edgeGeo, this.edgeMat, capacity);
    this.rim = new THREE.InstancedMesh(this.rimGeo, this.rimMat, capacity);
    for (const mesh of [this.fill, this.edge, this.rim]) {
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.frustumCulled = false;
      mesh.count = 0;
      mesh.renderOrder = -1;
      scene.add(mesh);
    }
  }

  reset() {
    this.id.fill(0);
    this.left.fill(0);
    this.fill.count = 0;
    this.edge.count = 0;
    this.rim.count = 0;
  }

  /** A simulation event (ArenaView forwards the Defense events): a take-off shows its landing circle, a landing ends it */
  onEvent(e) {
    if (e.type === EV.MONSTER_LEAP) {
      const s = e.a;
      if (s < 0 || s >= this.capacity) return;
      const m = this.sim.monsters.list[s];
      const t = m ? this.sim.world.defense.types[m.type] : null;
      const at = t?.attacks?.[e.b];
      if (!at) return;
      // [C115] the landing circle by the monster's size (Monster Hunter waves.scale; 1 otherwise), as monsters.js land
      this.id[s] = e.u; this.x[s] = e.x; this.z[s] = e.z; this.r[s] = at.radius * (m.scale ?? 1);
      this.flight[s] = e.c > 0 ? e.c : at.flight; this.left[s] = this.flight[s];
    } else if (e.type === EV.MONSTER_LAND || e.type === EV.MONSTER_KILLED) {
      const s = e.a;
      if (s >= 0 && s < this.capacity && this.id[s] === e.u) { this.id[s] = 0; this.left[s] = 0; }
    }
  }

  /** @param {number} dt frame seconds; frozen = round over (nothing counts down) */
  update(dt, frozen = false) {
    const cfg = this.cfg;
    const list = this.sim.monsters.list;
    if (!frozen) this.time += dt;
    let n = 0;
    for (let s = 0; s < this.capacity; s++) {
      if (this.id[s] === 0) continue;
      const m = list[s];
      // the slot holds another monster / none, or the flight is over (its MONSTER_LAND ends it; on a network client the
      // state may trail the event a little, so only a monster no longer in the air after the flight time ends it here)
      if (!m.active || m.id !== this.id[s]) { this.id[s] = 0; this.left[s] = 0; continue; }
      if (!frozen) this.left[s] -= dt;
      if (this.left[s] <= 0 && m.state !== MONSTER_STATE.LEAP) { this.id[s] = 0; continue; }
      const k = this.flight[s] > 0 ? Math.min(1, Math.max(0, 1 - this.left[s] / this.flight[s])) : 1;
      const r = this.r[s];
      const fr = r * (cfg.minFill + (1 - cfg.minFill) * k);
      _m.makeScale(fr, 1, fr);
      _m.setPosition(this.x[s], cfg.lift, this.z[s]);
      this.fill.setMatrixAt(n, _m);
      _m.makeScale(r, 1, r);
      _m.setPosition(this.x[s], cfg.edgeLift, this.z[s]);
      this.edge.setMatrixAt(n, _m);
      _m.setPosition(this.x[s], cfg.rimLift, this.z[s]);
      this.rim.setMatrixAt(n, _m);
      n++;
    }
    this.fill.count = n;
    this.edge.count = n;
    this.rim.count = n;
    if (n) {
      this.fill.instanceMatrix.needsUpdate = true;
      this.edge.instanceMatrix.needsUpdate = true;
      this.rim.instanceMatrix.needsUpdate = true;
      this.edgeMat.opacity = cfg.edgeOpacity * (1 - cfg.pulseShare * (0.5 - 0.5 * Math.sin(this.time * TAU * cfg.pulseHz)));
    }
  }

  dispose() {
    this.scene.remove(this.fill, this.edge, this.rim);
    this.fill.dispose();
    this.edge.dispose();
    this.rim.dispose();
    this.fillGeo.dispose();
    this.edgeGeo.dispose();
    this.rimGeo.dispose();
    this.fillMat.dispose();
    this.edgeMat.dispose();
    this.rimMat.dispose();
  }
}
