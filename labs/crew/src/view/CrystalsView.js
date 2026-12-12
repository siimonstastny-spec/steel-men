// STEEL MEN: Crew - crystals of the Defense mode (block C76; simulation C74 src/sim/crystals.js). Reads sim.crystals
// (pool; a network client's mirror gets them twice a second and does not count their life down - the view does) and
// draws them, never writes:
//   - a glowing octahedron per crystal (one InstancedMesh, unlit): hovers at hoverY (well above the ground: seen from the
//     cockpit's 8 m eye over the dashboard from a distance; a crystal close to the mech is picked up anyway), turns,
//     pulses; pops in when dropped; blinks in its last blinkSeconds
//   - a faint light pillar over each (one InstancedMesh, additive) so crystals read from far - only at effect density
//     >= pillarMinScale
//   - pick-up / expiry: a burst of crystal-coloured particles (EffectsView.splat, scaled by the effect density)
// No allocation per frame.

import * as THREE from 'three';
import { DEFENSE_BUILD_VIEW } from '../config.js';
import { effectScale } from '../core/Graphics.js';
import { EV } from '../sim/events.js';

const TAU = Math.PI * 2;
const DEG = Math.PI / 180;

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();
const Y_AXIS = new THREE.Vector3(0, 1, 0);

export class CrystalsView {
  /**
   * @param {THREE.Scene} scene
   * @param {object} sim   ArenaSim with sim.crystals (C74; null = inert)
   * @param {{ cfg?: object, effects?: object }} [opts]  cfg = DEFENSE_BUILD_VIEW (its crystal part), effects = EffectsView
   */
  constructor(scene, sim, { cfg = DEFENSE_BUILD_VIEW, effects = null } = {}) {
    this.scene = scene;
    this.sim = sim;
    this.cfg = cfg.crystal;
    this.effects = effects;
    const c = this.cfg;
    const cap = sim.crystals ? sim.crystals.list.length : 1;
    this.color = new THREE.Color(c.color);
    this.geo = new THREE.OctahedronGeometry(0.5, 0).scale(0.7, 1.2, 0.7);
    this.mat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    this.mesh = new THREE.InstancedMesh(this.geo, this.mat, cap);
    this.pillarGeo = new THREE.CylinderGeometry(0.5, 0.5, 1, 6, 1, true).translate(0, 0.5, 0);
    this.pillarMat = new THREE.MeshBasicMaterial({ color: c.pillarColor, transparent: true, opacity: c.pillarOpacity,
      blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
    this.pillars = new THREE.InstancedMesh(this.pillarGeo, this.pillarMat, cap);
    for (const m of [this.mesh, this.pillars]) {
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.count = 0;
      m.frustumCulled = false;
      scene.add(m);
    }
    this.mesh.setColorAt(0, this.color);
    this.mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    // per slot: crystal id shown, its own life count-down, the sim life last read, age since it appeared, phase offset
    this.id = new Int32Array(cap);
    this.life = new Float32Array(cap);
    this.simLife = new Float32Array(cap);
    this.age = new Float32Array(cap);
    this.time = 0;
  }

  reset() {
    this.id.fill(0);
    this.time = 0;
  }

  onEvent(e) {
    const fx = this.effects;
    if (!fx) return;
    const c = this.cfg;
    switch (e.type) {
      case EV.CRYSTAL_PICK: fx.splat(e.x, c.hoverY, e.z, c.pickParticles, this.color, 0.8); break;
      case EV.CRYSTAL_EXPIRE: fx.splat(e.x, c.hoverY, e.z, c.expireParticles, this.color, 0.5, 0.4); break;
      default: break;
    }
  }

  /** dt = frame seconds; frozen = round over (they stand still) */
  update(dt, frozen = false) {
    const pool = this.sim.crystals;
    if (!pool) return;
    const c = this.cfg;
    if (!frozen) this.time += dt;
    const t = this.time;
    const list = pool.list;
    const pillars = effectScale() >= c.pillarMinScale;
    let n = 0, np = 0;
    for (let i = 0; i < list.length; i++) {
      const k = list[i];
      if (!k.active) { this.id[i] = 0; continue; }
      if (this.id[i] !== k.id) {   // a new crystal in this slot
        this.id[i] = k.id;
        this.life[i] = k.life;
        this.simLife[i] = k.life;
        this.age[i] = 0;
      } else if (k.life !== this.simLife[i]) {   // a fresh value (host: every tick; client: a crystal snapshot)
        this.simLife[i] = k.life;
        this.life[i] = k.life;
      } else if (!frozen) this.life[i] = Math.max(0, this.life[i] - dt);
      if (!frozen) this.age[i] += dt;
      const life = this.life[i];
      if (life < c.blinkSeconds && Math.sin(t * TAU * c.blinkHz) < 0) continue;   // blink: off half the time
      const pop = Math.min(1, this.age[i] / c.popSeconds);
      const phase = (k.id * c.phaseStep) % 1;   // each crystal out of step with the others
      const size = c.size * pop * (1 + c.pulse * Math.sin((t * c.pulseHz + phase) * TAU));
      const y = c.hoverY + c.bob * Math.sin((t * c.bobHz + phase) * TAU);
      _q.setFromAxisAngle(Y_AXIS, (t * c.spinDegPerSec * DEG) + phase * TAU);
      _m.compose(_p.set(k.x, y, k.z), _q, _s.set(size, size, size));
      this.mesh.setMatrixAt(n, _m);
      _c.copy(this.color).multiplyScalar(c.glowBase + c.glowPulse * Math.sin((t * c.pulseHz + phase) * TAU));
      this.mesh.setColorAt(n, _c);
      n++;
      if (pillars) {
        _m.compose(_p.set(k.x, 0, k.z), _q.identity(), _s.set(c.pillarWidth, c.pillarHeight * pop, c.pillarWidth));
        this.pillars.setMatrixAt(np++, _m);
      }
    }
    this.mesh.count = n;
    this.mesh.visible = n > 0;
    if (n) { this.mesh.instanceMatrix.needsUpdate = true; this.mesh.instanceColor.needsUpdate = true; }
    this.pillars.count = np;
    this.pillars.visible = np > 0;
    if (np) this.pillars.instanceMatrix.needsUpdate = true;
  }

  dispose() {
    this.scene.remove(this.mesh, this.pillars);
    this.mesh.dispose();
    this.pillars.dispose();
    this.geo.dispose();
    this.pillarGeo.dispose();
    this.mat.dispose();
    this.pillarMat.dispose();
  }
}
