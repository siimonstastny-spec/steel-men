// STEEL MEN: Crew - blowing dust of a campaign arena variant (block C99, R3 "Dust": the storm). Only the view: a box of dust
// motes round the camera carried by the wind (with gusts), wrapped round when they leave the box, so the storm is
// everywhere the camera goes. One THREE.Points (one draw call, a small round texture made in code), positions moved on the
// CPU per frame (no allocation). The count follows the graphics effect density (src/core/Graphics.js effectCount; below
// cfg.minScale none, live on a change). The fog of the variant (ArenaView.applyVariantLook) fades the far motes.
// What the AI sees in a storm is the simulation's (balance modes.campaign.variants.storm.sightShare).
//
//   const dust = new StormDustView(scene, CAMPAIGN_DUST.storm);   dust.update(dt, camera);   dust.dispose();
import * as THREE from 'three';
import { effectScale, onGraphicsChange } from '../core/Graphics.js';

const SEED = 0x5eed99;   // the motes' start places (a fixed pattern: the view's own little generator)
const MIN_TEXTURE_PX = 4;   // smallest mote texture (a round falloff needs a few pixels)

/** A tiny deterministic generator for the start places (0..1) */
function lcg(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** A round soft mote (alpha falls off to the edge), size x size px, made without the DOM */
function moteTexture(size) {
  const n = Math.max(MIN_TEXTURE_PX, size | 0);
  const data = new Uint8Array(n * n * 4);
  const c = (n - 1) / 2;
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const d = Math.hypot(x - c, y - c) / (c + 0.5);
      const a = Math.max(0, 1 - d);
      const i = (y * n + x) * 4;
      data[i] = 255; data[i + 1] = 255; data[i + 2] = 255;
      data[i + 3] = Math.round(255 * a * a);
    }
  }
  const tex = new THREE.DataTexture(data, n, n, THREE.RGBAFormat);
  tex.needsUpdate = true;
  return tex;
}

export class StormDustView {
  /** scene = the arena scene, cfg = CAMPAIGN_DUST.<id> */
  constructor(scene, cfg) {
    this.scene = scene;
    this.cfg = cfg;
    this.max = Math.max(0, cfg.count | 0);
    this.time = 0;
    this.placed = false;   // the motes are scattered round the camera on the first update
    this.positions = new Float32Array(this.max * 3);
    this.geometry = new THREE.BufferGeometry();
    this.attr = new THREE.BufferAttribute(this.positions, 3);
    this.attr.setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute('position', this.attr);
    this.texture = moteTexture(cfg.texture);
    this.material = new THREE.PointsMaterial({
      color: cfg.color, size: cfg.size, map: this.texture, transparent: true, opacity: cfg.opacity,
      depthWrite: false, sizeAttenuation: true, fog: true,
    });
    this.points = new THREE.Points(this.geometry, this.material);
    this.points.frustumCulled = false;   // the box always surrounds the camera
    this.points.renderOrder = cfg.renderOrder;
    scene.add(this.points);
    this.shown = 0;
    this.applyDensity();
    this.offGraphics = onGraphicsChange(() => this.applyDensity());
  }

  /** Motes drawn by the effect density (none below cfg.minScale) */
  applyDensity() {
    const k = effectScale();
    this.shown = k < this.cfg.minScale ? 0 : Math.min(this.max, Math.round(this.max * k));
    this.geometry.setDrawRange(0, this.shown);
    this.points.visible = this.shown > 0;
  }

  /** Scatters every mote through the box round (cx, cy, cz) */
  scatter(cx, cy, cz) {
    const rnd = lcg(SEED);
    const w = this.cfg.halfWidth, h = this.cfg.height;
    const floor = h * this.cfg.floorShare;
    const p = this.positions;
    for (let i = 0; i < this.max; i++) {
      p[i * 3] = cx + (rnd() * 2 - 1) * w;
      p[i * 3 + 1] = cy + rnd() * h - floor;
      p[i * 3 + 2] = cz + (rnd() * 2 - 1) * w;
    }
    this.placed = true;
  }

  /** Per frame: the wind moves the motes, the ones that left the box round the camera come in on the other side */
  update(dt, camera) {
    if (!this.points.visible || !camera) return;
    const cx = camera.position.x, cy = camera.position.y, cz = camera.position.z;
    if (!this.placed) this.scatter(cx, cy, cz);
    const c = this.cfg;
    this.time += dt;
    const g = 1 + c.gust * Math.sin(this.time * c.gustHz * Math.PI * 2);
    const wx = c.wind[0] * g * dt, wy = c.wind[1] * dt, wz = c.wind[2] * g * dt;
    const w = c.halfWidth, w2 = w * 2;
    const lo = cy - c.height * c.floorShare, h = c.height;
    const jit = c.jitter * dt, jitY = jit * c.wobbleY;
    const p = this.positions;
    const t = this.time;
    const rx = c.wobbleRate[0] * t, ry = c.wobbleRate[1] * t, rz = c.wobbleRate[2] * t;
    for (let i = 0; i < this.shown; i++) {
      const k = i * 3;
      // a little own wobble per mote (phase from its index), so the cloud is not one rigid sheet
      const ph = i * c.wobblePhase;
      let x = p[k] + wx + Math.sin(rx + ph) * jit;
      let y = p[k + 1] + wy + Math.cos(ry + ph) * jitY;
      let z = p[k + 2] + wz + Math.cos(rz + ph) * jit;
      // wrapped into the box (also after a camera jump: a cutscene cut, a respawn)
      x -= cx - w; x -= Math.floor(x / w2) * w2;
      z -= cz - w; z -= Math.floor(z / w2) * w2;
      y -= lo; y -= Math.floor(y / h) * h;
      p[k] = x + cx - w; p[k + 1] = y + lo; p[k + 2] = z + cz - w;
    }
    this.attr.needsUpdate = true;
  }

  dispose() {
    this.offGraphics?.();
    this.offGraphics = null;
    this.scene.remove(this.points);
    this.geometry.dispose();
    this.material.dispose();
    this.texture.dispose();
  }
}
