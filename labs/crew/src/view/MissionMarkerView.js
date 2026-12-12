// STEEL MEN: Crew - campaign mission marker in the world (block C92): a light column + a ground ring where the current
// objective is (src/sim/campaign.js focusObjective / objectiveMarker: a zone = its circle, a unit to destroy / escort = a
// thin column over it). Only the view: reads sim.campaign, never writes it. One column and one ring for the whole mission
// (shared geometry / material, made once); hidden when nothing is to be marked. The pulse follows the graphics setting
// (effectScale below CAMPAIGN_MARKER.pulseMinScale = steady), the size never.
//
//   const mk = new MissionMarkerView(scene, sim, effectScale);   mk.update(dt);   mk.setVisible(on);   mk.reset();   mk.dispose();
import * as THREE from 'three';
import { CAMPAIGN_MARKER } from '../config.js';
import { focusObjective, objectiveMarker } from '../sim/campaign.js';
import { groundAt } from '../sim/barriers.js';

const _mark = { x: 0, z: 0, r: 0 };

export class MissionMarkerView {
  /**
   * @param {THREE.Scene} scene
   * @param {object} sim  ArenaSim with sim.campaign
   * @param {number} effectScale  graphics effect density (Graphics.effectScale)
   */
  constructor(scene, sim, effectScale = 1, cfg = CAMPAIGN_MARKER) {
    this.scene = scene;
    this.sim = sim;
    this.cfg = cfg;
    this.pulse = effectScale >= cfg.pulseMinScale;
    this.time = 0;
    this.visible = true;
    this.group = new THREE.Group();
    this.group.name = 'missionMarker';
    this.columnGeo = new THREE.CylinderGeometry(1, 1, 1, cfg.segments, 1, true);
    this.columnGeo.translate(0, 0.5, 0);   // base on the ground, scaled to the height
    this.columnMat = new THREE.MeshBasicMaterial({ color: cfg.color, transparent: true, opacity: cfg.columnOpacity,
      depthWrite: false, side: THREE.DoubleSide, fog: false });
    this.column = new THREE.Mesh(this.columnGeo, this.columnMat);
    this.ringGeo = new THREE.RingGeometry(1 - cfg.ringWidthShare, 1, cfg.segments);
    this.ringGeo.rotateX(-Math.PI / 2);
    this.ringMat = new THREE.MeshBasicMaterial({ color: cfg.color, transparent: true, opacity: cfg.ringOpacity,
      depthWrite: false, side: THREE.DoubleSide, fog: false });
    this.ring = new THREE.Mesh(this.ringGeo, this.ringMat);
    this.group.add(this.column, this.ring);
    this.group.visible = false;
    scene.add(this.group);
  }

  /** Cutscene / intro: hidden regardless of the objective */
  setVisible(on) { this.visible = on; if (!on) this.group.visible = false; }

  /**
   * Per frame: where the current objective is (no allocation). camera (optional, [C98 QA2]): the column fades out as the
   * camera comes near its axis (cfg.nearFadeStart..nearFadeEnd m from its surface) and is hidden inside it - from within, the
   * see-through column (no fog) tinted the whole view (Z4 at night, the player starting in the defended zone).
   */
  update(dt, camera = null) {
    const sim = this.sim;
    const i = sim.campaign ? focusObjective(sim) : -1;
    const on = this.visible && i >= 0 && objectiveMarker(sim, i, _mark);
    this.group.visible = !!on;
    if (!on) return;
    const cfg = this.cfg;
    const y = groundAt(sim.world.arena, _mark.x, _mark.z) + cfg.groundLift;
    this.group.position.set(_mark.x, y, _mark.z);
    const zone = _mark.r > 0;
    const r = zone ? _mark.r : cfg.unitRadius;
    this.column.scale.set(zone ? cfg.columnRadius : cfg.unitColumnRadius, cfg.columnHeight, zone ? cfg.columnRadius : cfg.unitColumnRadius);
    this.ring.visible = zone;
    if (zone) this.ring.scale.set(r, 1, r);
    let k = 1;
    if (this.pulse) {
      this.time += dt;
      k = 1 - cfg.pulseShare * 0.5 * (1 + Math.sin(this.time * cfg.pulseHz * Math.PI * 2));
    }
    let near = 1;   // [C98 QA2] 0 = the camera is at / inside the column
    if (camera) {
      const cr = zone ? cfg.columnRadius : cfg.unitColumnRadius;
      const d = Math.hypot(camera.position.x - _mark.x, camera.position.z - _mark.z) - cr;
      near = Math.min(1, Math.max(0, (d - cfg.nearFadeEnd) / Math.max(1e-3, cfg.nearFadeStart - cfg.nearFadeEnd)));
    }
    this.column.visible = near > 0;
    this.columnMat.opacity = cfg.columnOpacity * k * near;
    this.ringMat.opacity = cfg.ringOpacity * k;
  }

  reset() { this.time = 0; this.group.visible = false; }

  dispose() {
    this.scene.remove(this.group);
    this.columnGeo.dispose();
    this.columnMat.dispose();
    this.ringGeo.dispose();
    this.ringMat.dispose();
  }
}
