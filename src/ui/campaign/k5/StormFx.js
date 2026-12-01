// Steel Men – storm effect: wind-blown dust streaks around the camera target (ONE InstancedMesh, count × intensity) and a dusty
// screen tint (one DOM layer, opacity × intensity). Visual only: the random numbers are a private LCG, not world.rng.
import * as THREE from 'three';
import { uiConst, clamp01 } from './shared.js';
import { effectScale } from '../../../core/Graphics.js';

const MAX_STREAKS = uiConst('stormStreaks', 260);        // particles at intensity 1
const BOX = uiConst('stormBox', 170);                    // edge (units) of the dust volume around the camera target
const BOX_HEIGHT = uiConst('stormHeight', 55);           // dust volume height above the ground
const WIND_X = uiConst('stormWindX', 0.9);               // wind direction (normalised below)
const WIND_Z = uiConst('stormWindZ', 0.35);
const WIND_SPEED = uiConst('stormWindSpeed', 85);        // units / s
const STREAK_LEN = uiConst('stormStreakLength', [5, 13]);
const STREAK_THICK = uiConst('stormStreakThickness', 0.16);
const STREAK_COLOR = uiConst('stormColor', 0xd9b27c);
const STREAK_OPACITY = uiConst('stormStreakOpacity', 0.5);
const OVERLAY_MAX = uiConst('stormOverlayOpacity', 0.5); // screen tint opacity at intensity 1
const EDGE_FADE = 0.2;                                    // streaks shrink over the outer 20 % of the box (no popping)
const LCG_SEED = 0x2f6e2b1;
const OPACITY_STEPS = 100;                                // the DOM tint opacity is rounded to 1/OPACITY_STEPS (written only when it changes)
const MIN_INTENSITY = 0.01;                               // below this nothing is drawn
const STREAK_MIN_OPACITY = uiConst('stormStreakMinOpacity', 0.4); // streak opacity share at the lowest visible intensity (grows to 1)
const FIELD_SPAN = 4;                                     // the base pattern covers this many boxes (wrapped into one box)

const _dummy = new THREE.Object3D();

export class StormFx {
  /** @param {{ scene: THREE.Scene, parent: HTMLElement, controls: { target: THREE.Vector3 } }} opts */
  constructor({ scene, parent, controls }) {
    this.scene = scene;
    this.controls = controls;
    this.intensity = 0;
    this.shownOpacity = -1;

    const n = MAX_STREAKS;
    this.base = new Float32Array(n * 3);   // base x, y, z of every streak inside the box
    this.len = new Float32Array(n);
    let s = LCG_SEED;
    const rnd = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
    for (let i = 0; i < n; i++) {
      this.base[i * 3] = (rnd() - 0.5) * BOX * FIELD_SPAN;   // wide range: the world-fixed pattern repeats every BOX (wrapped below)
      this.base[i * 3 + 1] = rnd() * BOX_HEIGHT;
      this.base[i * 3 + 2] = (rnd() - 0.5) * BOX * FIELD_SPAN;
      this.len[i] = STREAK_LEN[0] + rnd() * (STREAK_LEN[1] - STREAK_LEN[0]);
    }
    const wl = Math.hypot(WIND_X, WIND_Z) || 1;
    this.wx = WIND_X / wl; this.wz = WIND_Z / wl;
    this.rotY = -Math.atan2(this.wz, this.wx);   // long axis (local +X) along the wind

    this.geometry = new THREE.BoxGeometry(1, 1, 1);
    this.material = new THREE.MeshBasicMaterial({ color: STREAK_COLOR, transparent: true, opacity: 0, depthWrite: false, fog: false });
    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, n);
    this.mesh.name = 'k5StormFx';
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = this.mesh.receiveShadow = false;
    this.mesh.raycast = () => {};
    this.mesh.visible = false;
    scene.add(this.mesh);

    this.overlay = document.createElement('div');
    this.overlay.className = 'k5-storm';
    this.overlay.setAttribute('aria-hidden', 'true');
    this.overlay.style.opacity = '0';
    parent.appendChild(this.overlay);
  }

  setIntensity(v) { this.intensity = clamp01(Number.isFinite(v) ? v : 0); }

  update(time) {
    const k = this.intensity;
    const op = Math.round(k * OVERLAY_MAX * OPACITY_STEPS) / OPACITY_STEPS;
    if (op !== this.shownOpacity) { this.shownOpacity = op; this.overlay.style.opacity = String(op); }
    // [GFX1] streak count follows the effect density (live, the buffer is sized for full density); at least one while visible
    const count = k > MIN_INTENSITY ? Math.max(1, Math.ceil(MAX_STREAKS * k * effectScale())) : 0;
    this.mesh.visible = count > 0;
    if (!count) { this.mesh.count = 0; return; }
    this.material.opacity = STREAK_OPACITY * (STREAK_MIN_OPACITY + (1 - STREAK_MIN_OPACITY) * k);
    const c = this.controls.target;
    const half = BOX / 2;
    const drift = time * WIND_SPEED;
    const ox = this.wx * drift;
    const oz = this.wz * drift;
    _dummy.rotation.set(0, this.rotY, 0);
    for (let i = 0; i < count; i++) {
      // world-fixed field, wrapped into a box centred on the camera target
      let ux = this.base[i * 3] + ox - c.x;
      let uz = this.base[i * 3 + 2] + oz - c.z;
      ux -= BOX * Math.floor(ux / BOX + 0.5);
      uz -= BOX * Math.floor(uz / BOX + 0.5);
      const edge = Math.max(Math.abs(ux), Math.abs(uz)) / half;           // 0 centre … 1 border
      const fade = edge > 1 - EDGE_FADE ? (1 - edge) / EDGE_FADE : 1;
      const f = fade < 0 ? 0 : fade;
      _dummy.position.set(c.x + ux, this.base[i * 3 + 1], c.z + uz);
      _dummy.scale.set(this.len[i] * f, STREAK_THICK * f, STREAK_THICK * f);
      _dummy.updateMatrix();
      this.mesh.setMatrixAt(i, _dummy.matrix);
    }
    this.mesh.count = count;
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  dispose() {
    this.scene.remove(this.mesh);
    this.mesh.dispose();
    this.geometry.dispose();
    this.material.dispose();
    this.overlay.remove();
    this.scene = this.controls = null;
  }
}
