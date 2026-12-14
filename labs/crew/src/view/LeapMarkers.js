// STEEL MEN: Crew - [C107] Monster Hunter: the landing circle of a leaping monster on the ground, shown during its flight
// (from its MONSTER_LEAP event: landing point, attack radius, flight time), so mechs see where it comes down. Works the
// same on the host and on a network client (the events travel; the monster's state LEAP comes with the snapshot).
//
// One InstancedMesh for the fill (a disc growing to the full radius as the landing nears), one for the edge ring and one
// for a dark rim outside it (contrast on pale shallow water; C107 review), one instance per pool slot at most; geometries / materials shared, freed by dispose(). No allocation per frame.
// Look: rules.defense.hunter.view.marker (src/config/arena.js ARENA_DEFENSE.hunter.view).
// [C112] The same circle warns of a signature move coming up out of the ground / the sea (MONSTER_SIG BURROW_WARN /
// DIVE_WARN: centre, radius v, seconds c) until that monster leaves the warning.

import * as THREE from 'three';
import { EV } from '../sim/events.js';
import { MONSTER_STATE } from '../sim/monsters.js';
import { SIG, zoneWarns } from '../sim/monsterSig.js';   // [C112] the burrow / dive warn circles (import-free part), [C113]
// [C113] The same circle warns of a ranged signature's impact (lob / lava ball / geyser): drawn straight from the zone
// pool sim.monsters.fx (host: the simulation; client: the snapshot's zones, protocol v28) - its radius, time left / long.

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
    const zones = sim.monsters.fx ? sim.monsters.fx.zones.length : 0;   // [C113] + the ranged signatures' warn circles
    const drawn = capacity + zones;
    // per pool slot: the leap being shown (id 0 = none)
    this.id = new Float64Array(capacity);   // monster ids grow as u32: a double keeps them exact
    this.x = new Float32Array(capacity);
    this.z = new Float32Array(capacity);
    this.r = new Float32Array(capacity);
    this.left = new Float32Array(capacity);
    this.flight = new Float32Array(capacity);
    this.warn = new Uint8Array(capacity);   // [C112] 1 = a signature's warn circle (burrow / dive), 0 = a leap's landing
    this.time = 0;

    this.fillGeo = new THREE.CircleGeometry(1, segments).rotateX(-Math.PI / 2);
    this.edgeGeo = new THREE.RingGeometry(cfg.edgeInnerShare, 1, segments, 1).rotateX(-Math.PI / 2);
    this.rimGeo = new THREE.RingGeometry(1, cfg.rimOuterShare, segments, 1).rotateX(-Math.PI / 2);   // dark contrast rim
    this.fillMat = new THREE.MeshBasicMaterial({ color: cfg.color, transparent: true, opacity: cfg.fillOpacity, depthWrite: false });
    this.edgeMat = new THREE.MeshBasicMaterial({ color: cfg.color, transparent: true, opacity: cfg.edgeOpacity, depthWrite: false });
    this.rimMat = new THREE.MeshBasicMaterial({ color: cfg.rimColor, transparent: true, opacity: cfg.rimOpacity, depthWrite: false });
    this.fill = new THREE.InstancedMesh(this.fillGeo, this.fillMat, drawn);
    this.edge = new THREE.InstancedMesh(this.edgeGeo, this.edgeMat, drawn);
    this.rim = new THREE.InstancedMesh(this.rimGeo, this.rimMat, drawn);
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
    this.warn.fill(0);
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
      this.warn[s] = 0;
    } else if (e.type === EV.MONSTER_SIG) {
      // [C112] a burrow's / dive's warning: the circle where it comes up (radius in v, the warning's seconds in c); any
      // other phase of that monster ends it
      const s = e.a;
      if (s < 0 || s >= this.capacity) return;
      if (e.b === SIG.BURROW_WARN || e.b === SIG.DIVE_WARN) {
        this.id[s] = e.u; this.x[s] = e.x; this.z[s] = e.z; this.r[s] = e.v > 0 ? e.v : 1;
        this.flight[s] = e.c > 0 ? e.c : 1; this.left[s] = this.flight[s];
        this.warn[s] = 1;
      } else if (this.id[s] === e.u && this.warn[s] === 1) { this.id[s] = 0; this.left[s] = 0; }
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
      // [C112] a warn circle: until its monster leaves the warning (its MONSTER_SIG ends it; a client trails a little)
      const on = this.warn[s] === 1 ? m.sig === SIG.BURROW_WARN || m.sig === SIG.DIVE_WARN : m.state === MONSTER_STATE.LEAP;
      if (this.left[s] <= 0 && !on) { this.id[s] = 0; continue; }
      const k = this.flight[s] > 0 ? Math.min(1, Math.max(0, 1 - this.left[s] / this.flight[s])) : 1;
      n = this.circle(n, this.x[s], this.z[s], this.r[s], k);
    }
    const fx = this.sim.monsters.fx;   // [C113] impact warnings of the ranged signatures (none while they are off)
    if (fx && fx.zoneCount > 0) {
      const zs = fx.zones;
      for (let i = 0; i < zs.length && n < this.fill.instanceMatrix.count; i++) {
        const z = zs[i];
        if (!z.active || !zoneWarns(z.kind)) continue;
        n = this.circle(n, z.x, z.z, z.r, z.dur > 0 ? Math.min(1, Math.max(0, 1 - z.t / z.dur)) : 1);
      }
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

  /** One circle (instance n) at x / z of radius r, the fill grown by k 0..1 (the warning's progress); returns n + 1 */
  circle(n, x, z, r, k) {
    const cfg = this.cfg;
    const fr = r * (cfg.minFill + (1 - cfg.minFill) * k);
    _m.makeScale(fr, 1, fr);
    _m.setPosition(x, cfg.lift, z);
    this.fill.setMatrixAt(n, _m);
    _m.makeScale(r, 1, r);
    _m.setPosition(x, cfg.edgeLift, z);
    this.edge.setMatrixAt(n, _m);
    _m.setPosition(x, cfg.rimLift, z);
    this.rim.setMatrixAt(n, _m);
    return n + 1;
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
