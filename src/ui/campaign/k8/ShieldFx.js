// Steel Men – [K8-W1] shield bubble (mission key `shields`, k8/shield.js): a translucent dome over every unit the shield
// guards while it is up, a short flash when a hit is blocked (unit.scnShieldHits grows) and a pulse when a shield goes up.
// Reads the k8 extension state each frame (sc.k8.list[].up / guarded – read only). Batched: one InstancedMesh (hemisphere),
// built lazily, fixed slot count. Grow / flash state is kept per unit (WeakMap, one small object when a unit first gets a
// bubble), so a bubble keeps its state when another one disappears and its slot moves. Visual only.
import * as THREE from 'three';
import { uiConst } from '../k5/shared.js';

const MAX_BUBBLES = uiConst('shieldMaxBubbles', 24);
const COLOR = uiConst('shieldColor', 0x4fc3ff);
const FLASH_COLOR = uiConst('shieldFlashColor', 0xd8f4ff);
const LEVEL = uiConst('shieldLevel', 0.28);          // base brightness (additive)
const FLASH_SECONDS = uiConst('shieldFlashSeconds', 0.35);
const PULSE_HZ = uiConst('shieldPulseHz', 0.8);
const GROW = uiConst('shieldGrow', 1.35);            // dome radius = footprint half size × GROW + PAD
const PAD = uiConst('shieldPad', 1.5);
const MIN_HEIGHT = uiConst('shieldMinHeight', 4);
const UP_SECONDS = uiConst('shieldUpSeconds', 0.5);  // grow-in time after the shield went up
const HEIGHT_SCALE = uiConst('shieldHeightScale', 1.2); // dome height = unit height × this (at least MIN_HEIGHT)
const SEGMENTS = uiConst('shieldSegments', [24, 10]);   // hemisphere width / height segments
const TAU = Math.PI * 2;

const _obj = new THREE.Object3D();
const _col = new THREE.Color();
const _tmp = new THREE.Color();
const _base = new THREE.Color(COLOR);
const _flash = new THREE.Color(FLASH_COLOR);

export class ShieldFx {
  /** @param {{ scene: THREE.Scene, world: object }} opts */
  constructor({ scene, world }) {
    this.scene = scene;
    this.world = world;
    this.time = 0;
    this.frame = 0;               // frames drawn (a unit missing for a frame grows in again)
    this.state = new WeakMap();   // unit → { grow, flash, hits, frame }
    this.warnedFull = false;
    this.mesh = null;
    this.geo = this.mat = null;
  }

  #build() {
    this.geo = new THREE.SphereGeometry(1, SEGMENTS[0], SEGMENTS[1], 0, TAU, 0, Math.PI / 2);
    this.mat = new THREE.MeshBasicMaterial({
      color: 0xffffff, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, toneMapped: false,
    });
    const m = new THREE.InstancedMesh(this.geo, this.mat, MAX_BUBBLES);
    m.name = 'k8ShieldBubble';
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    _col.setRGB(0, 0, 0);
    _obj.position.set(0, 0, 0); _obj.scale.set(0, 0, 0); _obj.updateMatrix();
    for (let i = 0; i < MAX_BUBBLES; i++) { m.setMatrixAt(i, _obj.matrix); m.setColorAt(i, _col); }
    m.instanceColor.setUsage(THREE.DynamicDrawUsage);
    m.count = 0;
    m.frustumCulled = false;
    m.renderOrder = 2;
    m.raycast = () => {}; // never picked (clicks go to the unit under it)
    this.scene.add(m);
    this.mesh = m;
  }

  /** Event `shield { id, on: true }`: only the bubbles of that shield grow in again (others keep their state) */
  pulse(id) {
    const g = this.world?.scenario?.k8?.get?.(id)?.guarded;
    if (!g) return;
    for (let i = 0; i < g.length; i++) { const st = this.state.get(g[i]); if (st) st.grow = 0; }
  }

  clear() {
    this.state = new WeakMap();
    if (this.mesh) this.mesh.count = 0;
  }

  update(dt) {
    this.time += dt;
    this.frame++;
    const list = this.world?.scenario?.k8?.list;
    let n = 0;
    if (list) {
      for (let s = 0; s < list.length; s++) {
        const sh = list[s];
        if (!sh.up) continue;
        const g = sh.guarded;
        for (let i = 0; i < g.length; i++) {
          const u = g[i];
          if (!u || u.dead || u.destroyed || u.removed) continue;
          if (n >= MAX_BUBBLES) {
            if (!this.warnedFull) { this.warnedFull = true; console.warn(`[k8] ShieldFx: more than ${MAX_BUBBLES} shielded units (MECHANICS.ui.shieldMaxBubbles) – the rest drawn without a bubble`); }
            break;
          }
          this.#place(n++, u, dt);
        }
      }
    }
    if (!this.mesh) { if (!n) return; this.#build(); }
    this.mesh.count = n;
    if (n) {
      this.mesh.instanceMatrix.needsUpdate = true;
      this.mesh.instanceColor.needsUpdate = true;
    }
  }

  #place(i, u, dt) {
    if (!this.mesh) this.#build();
    const hits = u.scnShieldHits | 0;
    let st = this.state.get(u);
    if (!st) { st = { grow: 0, flash: 0, hits, frame: this.frame - 1 }; this.state.set(u, st); }
    if (st.frame !== this.frame) { // [K8 QA2] a unit under two shields is placed twice per frame: update its state once
      if (st.frame !== this.frame - 1) { st.grow = 0; st.flash = 0; st.hits = hits; } // was not drawn last frame: grows in again
      else if (hits !== st.hits) { st.hits = hits; st.flash = 1; }
      else if (st.flash > 0) st.flash = Math.max(0, st.flash - dt / FLASH_SECONDS);
      st.frame = this.frame;
      st.grow = Math.min(1, st.grow + dt / UP_SECONDS);
    }
    const hx = u.footprint?.halfX ?? u.radius ?? 2;
    const hz = u.footprint?.halfZ ?? u.radius ?? 2;
    // height: ScenarioEntity.visualHeight (Entities.js), Structure.bodyHeight (Structure.js setup), mechs / vehicles bodyHeight
    const h = Math.max(MIN_HEIGHT, (u.visualHeight ?? u.bodyHeight ?? u.fp?.bodyHeight ?? MIN_HEIGHT) * HEIGHT_SCALE);
    const k = st.grow * (2 - st.grow); // ease out
    const x = u.position.x, z = u.position.z;
    const y = this.world.heightAt?.(x, z) ?? u.position.y;
    _obj.position.set(x, y, z);
    _obj.rotation.set(0, 0, 0);
    _obj.scale.set((hx * GROW + PAD) * k, h * k, (hz * GROW + PAD) * k);
    _obj.updateMatrix();
    this.mesh.setMatrixAt(i, _obj.matrix);
    const pulse = 0.85 + 0.15 * Math.sin(this.time * TAU * PULSE_HZ + i);
    const f = st.flash;
    _col.copy(_base).multiplyScalar(LEVEL * pulse * (1 - f));
    _tmp.copy(_flash).multiplyScalar(LEVEL * 2 * f);
    _col.add(_tmp);
    this.mesh.setColorAt(i, _col);
  }

  dispose() {
    if (this.mesh) { this.scene?.remove(this.mesh); this.mesh.dispose?.(); }
    this.geo?.dispose();
    this.mat?.dispose();
    this.mesh = this.geo = this.mat = null;
    this.state = new WeakMap();
    this.world = this.scene = null;
  }
}
