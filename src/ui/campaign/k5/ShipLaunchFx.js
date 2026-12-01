// Steel Men – ship launch effect (event `shipLaunch { index, x, z, seconds }`): a simple ship rises from the pad on a
// flame while smoke trails and puffs away. Batched: hull / flame / flame core / smoke = 4 InstancedMeshes with shared
// geometries and materials, pools preallocated, nothing allocated per frame. Visual only (the simulation already removed
// the pad's ship entity at the launch tick). Time = visual time passed to update(dt) (the caller skips it while paused).
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { uiConst, smooth01 } from './shared.js';
import { effectCount, effectScale } from '../../../core/Graphics.js';

const SHIP_MAX = uiConst('shipMax', 6);                 // ships in flight at once (the oldest is replaced)
const SMOKE_MAX = uiConst('shipSmokeMax', 120);
const SHIP_SCALE = uiConst('shipScale', 1.0);           // 1 = ~24 units long
const LAUNCH_SECONDS = uiConst('shipLaunchSeconds', 6); // used when the event has no `seconds`
const RISE_HEIGHT = uiConst('shipRiseHeight', 320);     // units gained over the launch (accelerating)
const FLAME_LEN = uiConst('shipFlameLength', 15);
const FLAME_WIDTH = uiConst('shipFlameWidth', 2.4);
const SMOKE_RATE = uiConst('shipSmokeRate', 28);        // puffs per second per ship at the pad, falls with height
const SMOKE_LIFE = uiConst('shipSmokeLife', [2.6, 4.6]);
const SMOKE_RADIUS = uiConst('shipSmokeRadius', [1.6, 7]);
const SMOKE_COLOR = uiConst('shipSmokeColor', 0x8d8780);
const FLAME_COLOR = uiConst('shipFlameColor', 0xff8a2a);
const CORE_COLOR = uiConst('shipFlameCoreColor', 0xfff1b0);
const LCG_SEED = 0x51f15e;
const IGNITION_PUFFS = uiConst('shipIgnitionPuffs', 10); // smoke puffs thrown out at the moment of the launch
const IGNITION_SPREAD = uiConst('shipIgnitionSpread', 1.8); // sideways speed factor of those puffs
const PAD_HEIGHT = uiConst('shipPadHeight', 40);         // rise (units) below which the ship still blasts the pad
const PAD_SPREAD = uiConst('shipPadSpread', 2.6);        // sideways speed factor of the pad smoke
const CLIMB_SPREAD = uiConst('shipClimbSpread', 0.6);    // … of the trail smoke while climbing
const CLIMB_SMOKE_SHARE = uiConst('shipClimbSmokeShare', 0.35); // trail density relative to the pad smoke
const PUFF_RING = uiConst('shipPuffRing', 3);            // radius (units) the puffs start in
const PUFF_RISE = uiConst('shipPuffRise', [0.8, 2.4]);   // initial climb speed range of a puff (units/s)
const PUFF_SPEED_JITTER = uiConst('shipPuffSpeedJitter', 3); // sideways speed = spread × (1 + random × this)
const PUFF_DRAG = uiConst('shipPuffDrag', 0.6);          // sideways speed lost per second
const PUFF_GROW_FROM = uiConst('shipPuffGrowFrom', 0.35); // puff size at birth (share of its radius), grows to 1 over the first half of its life
const PUFF_VANISH_AT = uiConst('shipPuffVanishAt', 0.7); // share of the life after which the puff shrinks away
const PUFF_FLATTEN = uiConst('shipPuffFlatten', 0.8);    // height / width of a puff
const FLAME_FLICKER = uiConst('shipFlameFlicker', [38, 71]); // flicker frequencies (rad/s): main, fine
const FLAME_START_POWER = uiConst('shipFlameStartPower', 0.55); // flame strength at the launch (grows to 1 within the first quarter)
const SHIP_FADE_IN = 4;                                  // flame growth: smooth01(age share × this)

const _dummy = new THREE.Object3D();

/** Simple ship: body, nose, three fins, engine bell – one merged geometry with vertex colours, base at y = 0, axis up */
function buildHullGeometry() {
  const parts = [];
  const add = (geo, color) => {
    const n = geo.attributes.position.count;
    const c = new THREE.Color(color);
    const arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
    geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    parts.push(geo);
  };
  add(new THREE.CylinderGeometry(1.7, 2.3, 13, 12).translate(0, 8, 0), 0xc4ccd4);   // body
  add(new THREE.ConeGeometry(1.7, 6.5, 12).translate(0, 17.75, 0), 0xc2573e);       // nose
  add(new THREE.CylinderGeometry(1.1, 1.7, 1.6, 12).translate(0, 0.8, 0), 0x3b4148); // engine bell
  for (let k = 0; k < 3; k++) {
    const fin = new THREE.BoxGeometry(0.45, 4.2, 2.6).translate(0, 0, 3.6).translate(0, 3.7, 0);
    fin.rotateY((k * Math.PI * 2) / 3);
    add(fin, 0x6f7882);
  }
  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  return merged;
}

export class ShipLaunchFx {
  /** @param {{ scene: THREE.Scene, world: { heightAt?: (x:number,z:number)=>number } }} opts */
  constructor({ scene, world }) {
    this.scene = scene;
    this.world = world;
    this.time = 0;
    this.rng = LCG_SEED;
    // ship slots
    this.active = new Uint8Array(SHIP_MAX);
    this.sx = new Float32Array(SHIP_MAX); this.sy = new Float32Array(SHIP_MAX); this.sz = new Float32Array(SHIP_MAX);
    this.age = new Float32Array(SHIP_MAX); this.dur = new Float32Array(SHIP_MAX);
    this.emit = new Float32Array(SHIP_MAX);     // smoke emission accumulator
    this.nextShip = 0;
    this.liveShips = 0;
    // smoke ring buffer
    this.px = new Float32Array(SMOKE_MAX); this.py = new Float32Array(SMOKE_MAX); this.pz = new Float32Array(SMOKE_MAX);
    this.vx = new Float32Array(SMOKE_MAX); this.vy = new Float32Array(SMOKE_MAX); this.vz = new Float32Array(SMOKE_MAX);
    this.pAge = new Float32Array(SMOKE_MAX).fill(1); this.pLife = new Float32Array(SMOKE_MAX).fill(1);
    this.pRad = new Float32Array(SMOKE_MAX);
    this.nextPuff = 0;

    this.hullGeo = buildHullGeometry();
    this.hullMat = new THREE.MeshLambertMaterial({ vertexColors: true });
    this.hull = this.#mesh(this.hullGeo, this.hullMat, SHIP_MAX, 1);
    // flame: cone with the apex pointing down, its top at the origin (so it hangs below the engine)
    this.flameGeo = new THREE.ConeGeometry(1, 1, 10, 1, true).rotateX(Math.PI).translate(0, -0.5, 0);
    this.flameMat = new THREE.MeshBasicMaterial({ color: FLAME_COLOR, transparent: true, opacity: 0.85, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false });
    this.coreMat = new THREE.MeshBasicMaterial({ color: CORE_COLOR, transparent: true, opacity: 0.9, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false });
    this.flame = this.#mesh(this.flameGeo, this.flameMat, SHIP_MAX, 2);
    this.core = this.#mesh(this.flameGeo, this.coreMat, SHIP_MAX, 3);
    this.smokeGeo = new THREE.IcosahedronGeometry(1, 1);
    this.smokeMat = new THREE.MeshBasicMaterial({ color: SMOKE_COLOR, transparent: true, opacity: 0.5, depthWrite: false, fog: false });
    this.smoke = this.#mesh(this.smokeGeo, this.smokeMat, SMOKE_MAX, 4);
  }

  #mesh(geo, mat, cap, order) {
    const m = new THREE.InstancedMesh(geo, mat, cap);
    m.name = 'k5ShipFx';
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    m.count = 0;
    m.frustumCulled = false;        // instances move far from the origin bounding sphere
    m.castShadow = m.receiveShadow = false;
    m.renderOrder = order;
    m.raycast = () => {};
    this.scene.add(m);
    return m;
  }

  #rnd() { this.rng = (Math.imul(this.rng, 1664525) + 1013904223) >>> 0; return this.rng / 4294967296; }

  /** `shipLaunch { index, x, z, seconds }` */
  launch(p) {
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.z)) return;
    const i = this.nextShip;
    this.nextShip = (this.nextShip + 1) % SHIP_MAX;
    if (!this.active[i]) this.liveShips++;
    this.active[i] = 1;
    this.sx[i] = p.x; this.sz[i] = p.z;
    const h = typeof this.world?.heightAt === 'function' ? this.world.heightAt(p.x, p.z) : 0;
    this.sy[i] = Number.isFinite(h) ? h : 0;
    this.age[i] = 0;
    this.dur[i] = p.seconds > 0 ? p.seconds : LAUNCH_SECONDS;
    this.emit[i] = 0;
    const ignition = effectCount(IGNITION_PUFFS, 1);   // [GFX1] density of the setting
    for (let k = 0; k < ignition; k++) this.#puff(this.sx[i], this.sy[i] + 1, this.sz[i], IGNITION_SPREAD); // ignition blast
  }

  #puff(x, y, z, spread) {
    const j = this.nextPuff;
    this.nextPuff = (this.nextPuff + 1) % SMOKE_MAX;
    const a = this.#rnd() * Math.PI * 2;
    const r = this.#rnd() * PUFF_RING;
    this.px[j] = x + Math.cos(a) * r; this.py[j] = y; this.pz[j] = z + Math.sin(a) * r;
    this.vx[j] = Math.cos(a) * spread * (1 + this.#rnd() * PUFF_SPEED_JITTER); this.vz[j] = Math.sin(a) * spread * (1 + this.#rnd() * PUFF_SPEED_JITTER);
    this.vy[j] = PUFF_RISE[0] + this.#rnd() * (PUFF_RISE[1] - PUFF_RISE[0]);
    this.pAge[j] = 0;
    this.pLife[j] = SMOKE_LIFE[0] + this.#rnd() * (SMOKE_LIFE[1] - SMOKE_LIFE[0]);
    this.pRad[j] = SMOKE_RADIUS[0] + this.#rnd() * (SMOKE_RADIUS[1] - SMOKE_RADIUS[0]);
  }

  /** @param {number} dt visual seconds (0 while the game is paused); time = running clock of the owner */
  update(dt, time) {
    this.time = time;
    if (this.liveShips === 0 && this.#smokeIdle()) { this.hull.count = this.flame.count = this.core.count = this.smoke.count = 0; return; }
    // ships
    let n = 0;
    for (let i = 0; i < SHIP_MAX; i++) {
      if (!this.active[i]) continue;
      this.age[i] += dt;
      const u = this.age[i] / this.dur[i];
      if (u >= 1) { this.active[i] = 0; this.liveShips--; continue; }
      const rise = RISE_HEIGHT * u * u;                       // accelerating climb
      const y = this.sy[i] + rise;
      const power = FLAME_START_POWER + (1 - FLAME_START_POWER) * smooth01(u * SHIP_FADE_IN); // flame grows after the ignition
      const flick = 0.85 + 0.15 * Math.sin(time * FLAME_FLICKER[0] + i * 2.1) + 0.08 * Math.sin(time * FLAME_FLICKER[1] + i);
      // hull (base of the model = engine bell at the pad level)
      _dummy.position.set(this.sx[i], y, this.sz[i]);
      _dummy.rotation.set(0, 0, 0);
      _dummy.scale.set(SHIP_SCALE, SHIP_SCALE, SHIP_SCALE);
      _dummy.updateMatrix();
      this.hull.setMatrixAt(n, _dummy.matrix);
      // flame hangs below the bell
      const fl = FLAME_LEN * SHIP_SCALE * power * flick;
      const fw = FLAME_WIDTH * SHIP_SCALE * (0.9 + 0.1 * flick);
      _dummy.scale.set(fw, fl, fw);
      _dummy.updateMatrix();
      this.flame.setMatrixAt(n, _dummy.matrix);
      _dummy.scale.set(fw * 0.5, fl * 0.6, fw * 0.5);
      _dummy.updateMatrix();
      this.core.setMatrixAt(n, _dummy.matrix);
      n++;
      // smoke trail: dense at the pad, thinner as the ship climbs
      const onPad = rise < PAD_HEIGHT;
      this.emit[i] += dt * SMOKE_RATE * effectScale() * (1 - u) * (onPad ? 1 : CLIMB_SMOKE_SHARE);   // [GFX1]
      while (this.emit[i] >= 1) {
        this.emit[i] -= 1;
        this.#puff(this.sx[i], onPad ? this.sy[i] + 1 : y, this.sz[i], onPad ? PAD_SPREAD : CLIMB_SPREAD);
      }
    }
    this.hull.count = this.flame.count = this.core.count = n;
    this.hull.instanceMatrix.needsUpdate = this.flame.instanceMatrix.needsUpdate = this.core.instanceMatrix.needsUpdate = true;
    // smoke
    let m = 0;
    for (let j = 0; j < SMOKE_MAX; j++) {
      if (this.pAge[j] >= this.pLife[j]) continue;
      this.pAge[j] += dt;
      const a = this.pAge[j] / this.pLife[j];
      if (a >= 1) continue;
      this.px[j] += this.vx[j] * dt; this.py[j] += this.vy[j] * dt; this.pz[j] += this.vz[j] * dt;
      this.vx[j] *= 1 - PUFF_DRAG * dt; this.vz[j] *= 1 - PUFF_DRAG * dt;
      const grow = PUFF_GROW_FROM + (1 - PUFF_GROW_FROM) * smooth01(a * 2);
      const vanish = a > PUFF_VANISH_AT ? 1 - smooth01((a - PUFF_VANISH_AT) / (1 - PUFF_VANISH_AT)) : 1;
      const s = this.pRad[j] * grow * vanish;
      _dummy.position.set(this.px[j], this.py[j], this.pz[j]);
      _dummy.rotation.set(0, 0, 0);
      _dummy.scale.set(s, s * PUFF_FLATTEN, s);
      _dummy.updateMatrix();
      this.smoke.setMatrixAt(m++, _dummy.matrix);
    }
    this.smoke.count = m;
    this.smoke.instanceMatrix.needsUpdate = true;
  }

  #smokeIdle() {
    for (let j = 0; j < SMOKE_MAX; j++) if (this.pAge[j] < this.pLife[j]) return false;
    return true;
  }

  /** Drops every ship and puff (new scenario / restore) */
  clear() {
    this.active.fill(0); this.liveShips = 0;
    this.pAge.fill(1); this.pLife.fill(1);
    this.hull.count = this.flame.count = this.core.count = this.smoke.count = 0;
  }

  dispose() {
    for (const m of [this.hull, this.flame, this.core, this.smoke]) { this.scene.remove(m); m.dispose(); }
    this.hullGeo.dispose(); this.flameGeo.dispose(); this.smokeGeo.dispose();
    this.hullMat.dispose(); this.flameMat.dispose(); this.coreMat.dispose(); this.smokeMat.dispose();
    this.scene = this.world = null;
  }
}
