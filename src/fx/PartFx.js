// Steel Men – [NM3-W1] effects of the moving mech parts (docs/notes/nm3-w1.md): harpoon line (chain / cable), held melter beam,
// orb between the fingers, light of a spear stab, shock wave of a stomp, rings of the phase legs, sparks and flakes of rust.
// [NM3-W1b] Vehicles: spent cartridges, ground wave of a pulse discharge, flash of the shields it drains.
// Batched: six instanced meshes for the whole world (links, cable, light segments, light balls, flat rings, cartridges) +
// the particle field of the explosions. Visual only: never read by the simulation, own randomness of the field, colours by the maker of
// the part (data/fxModels.json makerColors). Two kinds of calls:
//   held (between beginFrame and endFrame, MechV2Batcher per drawn frame): tether, beam, ball – they follow the joints
//   one-off (any time): flash, pop, ring, emit, blink, stompWave, rust – they live on in update(dt) (simulation step)
// Nothing is allocated per frame. Owned by Effects (partFx).
import * as THREE from 'three';
import { PART_FX as F, VFX } from '../config.js';
import { effectCount, effectScale, getRenderSettings } from '../core/Graphics.js';

const TAU = Math.PI * 2;
const TINY = 1e-6;
const FLASH = 0, POP = 1, RING = 2; // kinds of one-off items
const LINK_SIDES = [5, 8];          // tube / ring segments of a chain link
const TUBE_SIDES = 6;               // sides of a cable / light segment
const BALL_SIDES = [12, 8];

const _m = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _n = new THREE.Vector3();
const _d = new THREE.Vector3();
const _s = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _roll = new THREE.Quaternion();
const _flat = new THREE.Quaternion();
const _c = new THREE.Color();
const _white = new THREE.Color(1, 1, 1);
const UP = new THREE.Vector3(0, 1, 0);
const noRaycast = () => {};
const between = (range) => range[0] + Math.random() * (range[1] - range[0]); // visual only, never world.rng

/** One instanced mesh with a running count */
class Batch {
  constructor(scene, geometry, material, capacity, order) {
    this.scene = scene;
    this.capacity = capacity;
    this.n = 0;
    const m = new THREE.InstancedMesh(geometry, material, capacity);
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    m.setColorAt(0, _white); // allocates instanceColor
    m.instanceColor.setUsage(THREE.DynamicDrawUsage);
    m.count = 0;
    m.visible = false;
    m.frustumCulled = false; // instances move, the geometry's sphere would cull them
    m.castShadow = false;
    m.receiveShadow = false;
    m.renderOrder = order;
    m.raycast = noRaycast;
    scene.add(m);
    this.mesh = m;
  }

  /** Instance from the scratch _p, _q, _s in `color` × strength */
  write(color, strength) {
    if (this.n >= this.capacity) return;
    this.mesh.setMatrixAt(this.n, _m.compose(_p, _q, _s));
    this.mesh.setColorAt(this.n, _c.copy(color).multiplyScalar(strength));
    this.n++;
  }

  finish() {
    const m = this.mesh;
    m.count = this.n;
    m.visible = this.n > 0; // no empty draw call
    if (this.n > 0) { m.instanceMatrix.needsUpdate = true; m.instanceColor.needsUpdate = true; }
  }

  dispose() {
    this.scene.remove(this.mesh);
    this.mesh.dispose();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}

const lightMaterial = () => new THREE.MeshBasicMaterial({
  color: 0xffffff, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
});

export class PartFx {
  /**
   * @param {THREE.Scene} scene
   * @param {() => (object|null)} getField  explosion ParticleField (null = no particles yet)
   */
  constructor(scene, getField) {
    this.scene = scene;
    this.getField = getField;
    this.disposed = false;
    this.batches = null;       // built on first use
    this.list = null;          // the same as an array
    this.items = [];           // live one-off effects
    this.free = [];            // recycled
    this.colors = new Map();   // maker → THREE.Color
    this.ropes = new Map();    // maker → { style, radius, color }
    this.makerHex = null;      // fxModels.json makerColors
    this.fallback = new THREE.Color(F.fallbackColor);
    this.framed = false;       // drawn by the render side since the last update (else update draws, see there)
    // [NM3-W1b] vehicles
    this.shells = [];          // flying cartridges
    this.freeShells = [];
    this.shellShare = 0;       // cartridges owed (effect density below 1)
    this.shellColor = new THREE.Color(F.shell.color);
    this.shieldColor = new THREE.Color(F.shieldHit.color);
    this.pulses = [];          // discharges whose drained shields flash in the next update (recycled)
    this.pulseCount = 0;
  }

  /** Maker colours of data/fxModels.json (Effects calls it once they are loaded) */
  setMakerColors(map) {
    this.makerHex = map ?? null;
    this.colors.clear();
    this.ropes.clear();
  }

  // Maker of a part: who built the fusion, else the faction the part comes from
  #maker(part) { return part?.fusionMaker ?? part?.bodyRace ?? part?.stats?.race ?? part?.mech?.race ?? ''; }

  /** Colour of the light effects of a part (shared object, read only) */
  colorOf(part) { return this.#color(this.#maker(part)); }

  #color(maker) {
    let c = this.colors.get(maker);
    if (!c) {
      const hex = this.makerHex?.[maker];
      if (!hex) return this.fallback;
      c = new THREE.Color(hex);
      this.colors.set(maker, c);
    }
    return c;
  }

  #rope(maker) {
    let r = this.ropes.get(maker);
    if (!r) {
      const spec = F.tether[maker] ?? F.tether.default;
      const color = new THREE.Color(spec.base);
      const tint = this.#color(maker);
      color.r += tint.r * spec.tint; color.g += tint.g * spec.tint; color.b += tint.b * spec.tint;
      r = { style: spec.style, radius: spec.radius, color };
      this.ropes.set(maker, r);
    }
    return r;
  }

  #build() {
    if (this.batches) return this.batches;
    const link = new THREE.TorusGeometry(1, F.linkTube, LINK_SIDES[0], LINK_SIDES[1]);
    const tube = () => new THREE.CylinderGeometry(1, 1, 1, TUBE_SIDES, 1, true).translate(0, 0.5, 0); // base at the origin, +Y long
    const order = VFX.renderOrder;
    this.batches = {
      link: new Batch(this.scene, link, new THREE.MeshLambertMaterial({ color: 0xffffff }), F.maxLinks, 0),
      cable: new Batch(this.scene, tube(), new THREE.MeshLambertMaterial({ color: 0xffffff }), F.maxLinks, 0),
      light: new Batch(this.scene, tube(), lightMaterial(), F.maxLinks, order),
      ball: new Batch(this.scene, new THREE.SphereGeometry(1, BALL_SIDES[0], BALL_SIDES[1]), lightMaterial(), F.maxBalls, order),
      ring: new Batch(this.scene, new THREE.RingGeometry(F.ring.inner, 1, F.ring.segments).rotateX(-Math.PI / 2), lightMaterial(), F.maxRings, order),
      shell: new Batch(this.scene, new THREE.BoxGeometry(1, 1, 1), new THREE.MeshLambertMaterial({ color: 0xffffff }), F.shell.max, 0),
    };
    this.list = Object.values(this.batches);
    return this.batches;
  }

  // ---------------------------------------------------------------- drawn frame

  /** Start of a drawn frame: counts reset, the one-off items are written */
  beginFrame() {
    if (!this.batches) return;
    for (let i = 0; i < this.list.length; i++) this.list[i].n = 0;
    for (let i = 0; i < this.items.length; i++) this.#drawItem(this.items[i]);
    for (let i = 0; i < this.shells.length; i++) this.#drawShell(this.shells[i]);
  }

  endFrame() {
    this.framed = true;
    if (!this.batches) return;
    for (let i = 0; i < this.list.length; i++) this.list[i].finish();
  }

  #drawItem(it) {
    const k = it.age / it.life;
    const strength = 1 - k * k;
    if (it.kind === FLASH) this.#segment(this.batches.light, it.from, it.to, it.size * (1 - 0.5 * k), it.color, strength);
    else if (it.kind === POP) this.ball(it.from, it.size * Math.sqrt(k), it.color, strength);
    else {
      const r = it.size * (1 - (1 - k) * (1 - k)); // fast first, slowing down
      _p.copy(it.from);
      _q.copy(_flat);
      _s.set(r, 1, r);
      this.batches.ring.write(it.color, strength * F.ring.strength);
    }
  }

  // Tube of radius r from a to b
  #segment(batch, a, b, r, color, strength) {
    _d.subVectors(b, a);
    const len = _d.length();
    if (len < TINY) return;
    _p.copy(a);
    _q.setFromUnitVectors(UP, _d.divideScalar(len));
    _s.set(r, len, r);
    batch.write(color, strength);
  }

  /** Held light beam of a frame: coloured mantle + white core */
  beam(from, to, color, width) {
    const b = this.#build();
    const { mantle, core } = F.beam;
    this.#segment(b.light, from, to, width * mantle[0], color, mantle[1]);
    this.#segment(b.light, from, to, width * core[0], _white, core[1]);
  }

  /** Light ball of a frame */
  ball(at, radius, color, strength) {
    const b = this.#build();
    _p.copy(at);
    _q.identity();
    _s.set(radius, radius, radius);
    b.ball.write(color, strength);
  }

  /** Harpoon line of a frame from the carrier to the harpoon; held = taut (less sag) */
  tether(from, to, part, held) {
    const b = this.#build();
    const rope = this.#rope(this.#maker(part));
    const len = from.distanceTo(to);
    if (len < TINY) return;
    const chain = rope.style === 'chain';
    const share = F.linksByDensity[getRenderSettings().effectDensity] ?? 1;
    const spacing = F.linkSpacing / share;
    const count = chain ? Math.max(1, Math.min(F.maxLinks, Math.floor(len / spacing))) : Math.max(2, Math.round(F.cableSegments * share));
    const sag = len * (held ? F.sagHeld : F.sagFlight);
    const batch = chain ? b.link : rope.style === 'light' ? b.light : b.cable;
    this.#linePoint(from, to, sag, 0, _p);
    for (let i = 0; i < count; i++) {
      this.#linePoint(from, to, sag, (i + 1) / count, _n);
      _d.subVectors(_n, _p);
      const step = _d.length();
      if (step < TINY) continue;
      _q.setFromUnitVectors(UP, _d.divideScalar(step));
      if (chain) { // every other link lies across
        if (i & 1) _q.multiply(_roll.setFromAxisAngle(UP, Math.PI / 2));
        _s.set(rope.radius * F.linkSize[0], Math.max(rope.radius * F.linkSize[1], step * 0.6), rope.radius * F.linkSize[0]);
      } else _s.set(rope.radius, step, rope.radius);
      batch.write(rope.color, 1);
      _p.copy(_n);
    }
  }

  // Point k (0..1) of the slack line
  #linePoint(from, to, sag, k, out) {
    out.lerpVectors(from, to, k);
    out.y -= sag * 4 * k * (1 - k);
  }

  // ---------------------------------------------------------------- one-off effects

  #item(kind, at, size, color, life) {
    this.#build();
    if (this.items.length >= F.maxItems) return null;
    const it = this.free.pop() ?? { from: new THREE.Vector3(), to: new THREE.Vector3(), color: new THREE.Color() };
    it.kind = kind; it.age = 0; it.life = life; it.size = size;
    it.from.copy(at);
    it.color.copy(color);
    this.items.push(it);
    return it;
  }

  /** Short streak of light */
  flash(from, to, color, width, seconds) {
    const it = this.#item(FLASH, from, width * 0.5, color, seconds);
    if (it) it.to.copy(to);
  }

  /** Ball of light that swells and fades */
  pop(at, radius, color, seconds) { this.#item(POP, at, radius, color, seconds); }

  /** Flat ring growing on the ground */
  ring(at, radius, color, seconds) {
    const it = this.#item(RING, at, radius, color, seconds);
    if (it) it.from.y += F.ring.lift;
  }

  /**
   * Particles of a PART_FX spec at a point: in a cone around `dir` (null = all around, flat for cone 0); colour = spec
   * colour, else `color`. Count by the effect density of the graphics settings.
   */
  emit(spec, count, at, dir, color) {
    const field = this.getField();
    const pool = field?.pools[spec.pool];
    if (!pool) return;
    const c = spec.color;
    const n = effectCount(count, 1);
    for (let i = 0; i < n; i++) {
      const a = field.rand() * TAU;
      const speed = spec.speed[0] + field.rand() * (spec.speed[1] - spec.speed[0]);
      if (dir && spec.cone > 0) {
        const u = field.rand() * 2 - 1;
        const w = Math.sqrt(1 - u * u);
        _d.set(Math.cos(a) * w, u, Math.sin(a) * w).multiplyScalar(spec.cone).add(dir).normalize();
      } else _d.set(Math.cos(a), spec.cone * (field.rand() - 0.5), Math.sin(a));
      pool.add(at.x, at.y, at.z, _d.x * speed, _d.y * speed, _d.z * speed,
        spec.life[0] + field.rand() * (spec.life[1] - spec.life[0]), spec.size[0], spec.size[1],
        c ? c[0] : color.r, c ? c[1] : color.g, c ? c[2] : color.b, spec.gravity, spec.drag, at.y);
    }
  }

  /** Phase legs: the robot vanishes / appears here */
  blink(mech, part) {
    const color = this.colorOf(part);
    this.ring(mech.position, (mech.radius ?? 1) * F.blink.radiusFactor, color, F.blink.life);
    _p.copy(mech.position);
    _p.y += mech.aimHeight ?? 1;
    this.emit(F.spark, F.blink.sparks, _p, UP, color);
  }

  /** Blast around a stomping unit: wave to `radius`, dust driven outwards, sparks from the ram */
  stompWave(at, radius, part) {
    const color = this.colorOf(part);
    this.ring(at, radius, color, F.stomp.life);
    _p.copy(at);
    _p.y += F.ring.lift;
    this.emit(F.dust, F.stomp.dust, _p, null, color);
    this.emit(F.metalSpark, F.stomp.sparks, _p, UP, color);
  }

  /** One flake of rust falling off a unit whose armour is eaten away */
  rust(unit) {
    const field = this.getField();
    if (!field) return;
    const r = (unit.radius ?? 1) * F.shred.spread;
    const a = field.rand() * TAU;
    _p.copy(unit.position);
    _p.x += Math.cos(a) * r;
    _p.y += (unit.aimHeight ?? 1) * (0.6 + field.rand() * 0.8);
    _p.z += Math.sin(a) * r;
    this.emit(F.rust, 1, _p, null, _white);
  }

  // ---------------------------------------------------------------- [NM3-W1b] vehicles

  /**
   * Cartridge thrown out of a model node by one shot (CombatVehicle.#muzzle). Reads the node's last drawn matrix only
   * (nothing is recomputed in the simulation step): the side it lies on in its parent is the side the cartridge flies to.
   */
  shell(node, unit) {
    const S = F.shell;
    if (!unit.world || !unit.visible) return;
    _p.setFromMatrixPosition(node.matrixWorld);
    if (_p.distanceToSquared(unit.position) > S.maxOffset * S.maxOffset) return;
    this.shellShare += Math.min(1, effectScale());
    if (this.shellShare < 1) return;
    this.shellShare -= 1;
    if (this.shells.length >= S.max) return;
    this.#build();
    _d.setFromMatrixColumn(node.matrixWorld, 0);
    const scale = _d.length();
    if (scale < TINY) return;
    _d.multiplyScalar((node.position.x < 0 ? -1 : 1) / scale);
    const it = this.freeShells.pop() ?? { pos: new THREE.Vector3(), vel: new THREE.Vector3(), axis: new THREE.Vector3(), world: null };
    it.pos.copy(_p);
    it.vel.copy(_d).multiplyScalar(between(S.side));
    it.vel.x += (Math.random() - 0.5) * S.jitter;
    it.vel.y += between(S.up);
    it.vel.z += (Math.random() - 0.5) * S.jitter;
    it.axis.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize();
    it.angle = Math.random() * TAU;
    it.spin = between(S.spin);
    it.scale = scale;
    it.age = 0;
    it.world = unit.world;
    this.shells.push(it);
  }

  // Flight, bounces and rest on the terrain; the last `fade` s it shrinks away
  #stepShells(dt) {
    const S = F.shell;
    const list = this.shells;
    let n = 0;
    for (let i = 0; i < list.length; i++) {
      const it = list[i];
      it.age += dt;
      if (it.age >= S.life) { it.world = null; this.freeShells.push(it); continue; }
      list[n++] = it;
      it.vel.y -= S.gravity * dt;
      it.pos.addScaledVector(it.vel, dt);
      it.angle += it.spin * dt;
      const ground = it.world.heightAt(it.pos.x, it.pos.z) + S.size[0] * it.scale * 0.5;
      if (it.pos.y > ground) continue;
      it.pos.y = ground;
      it.vel.y = it.vel.y < -S.rest ? -it.vel.y * S.bounce : 0;
      it.vel.x *= S.slide;
      it.vel.z *= S.slide;
      it.spin *= S.slide;
    }
    list.length = n;
  }

  #drawShell(it) {
    const S = F.shell;
    const k = it.scale * Math.min(1, (S.life - it.age) / S.fade);
    _p.copy(it.pos);
    _q.setFromAxisAngle(it.axis, it.angle);
    _s.set(S.size[0] * k, S.size[1] * k, S.size[2] * k);
    this.batches.shell.write(this.shellColor, 1);
  }

  /** Wave over the ground with a flash in its middle (discharge without a wave model: simple effects) */
  groundWave(at, radius, color) {
    const W = F.groundWave;
    this.ring(at, radius, color, W.seconds);
    this.pop(at, radius * W.flash, color, W.flashSeconds);
  }

  /** The shields a discharge around `at` drains in this step flash in the next update (the hits are resolved after it is drawn) */
  shieldPulse(world, at, radius) {
    const p = this.pulses[this.pulseCount] ??= { world: null, x: 0, z: 0, r: 0, tick: 0 };
    this.pulseCount++;
    p.world = world; p.x = at.x; p.z = at.z; p.r = radius; p.tick = world.tick;
  }

  // Reads the hit stamps of the shields (Shields.js): own shield of a robot, area shield of its bearer
  #flashShields(p) {
    const H = F.shieldHit;
    const units = p.world.allUnits; // (world.units builds a new array)
    for (let i = 0; i < units.length; i++) {
      const u = units[i];
      if (!u.visible || u.destroyed || u.dead) continue;
      const area = (u.areaShieldDrainTick ?? -1) >= p.tick;
      if (!area && !((u.shieldFxHitTick ?? -1) >= p.tick)) continue;
      const reach = p.r + (u.radius ?? 0) + (area ? u.areaShieldRadius ?? 0 : 0);
      const dx = u.position.x - p.x;
      const dz = u.position.z - p.z;
      if (dx * dx + dz * dz > reach * reach) continue;
      _p.copy(u.position);
      _p.y += u.aimHeight ?? 1;
      this.pop(_p, (u.radius ?? 1) * H.radiusFactor, this.shieldColor, H.seconds);
    }
  }

  /**
   * Simulation step: ages the one-off effects. The render side draws them while V2 robots are in the world
   * (MechV2Batcher.renderFrame); without them (vehicles only) nobody calls beginFrame, so they are drawn here.
   */
  update(dt) {
    this.#step(dt);
    if (!this.framed) { this.beginFrame(); this.endFrame(); }
    this.framed = false;
  }

  #step(dt) {
    for (let i = 0; i < this.pulseCount; i++) { this.#flashShields(this.pulses[i]); this.pulses[i].world = null; }
    this.pulseCount = 0;
    if (this.shells.length) this.#stepShells(dt);
    const items = this.items;
    let n = 0;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      it.age += dt;
      if (it.age >= it.life) this.free.push(it); else items[n++] = it;
    }
    items.length = n;
  }

  /** Everything off (headless restore) */
  clear() {
    for (let i = 0; i < this.items.length; i++) this.free.push(this.items[i]);
    this.items.length = 0;
    this.#dropVehicleFx();
    this.beginFrame();
    this.endFrame();
  }

  #dropVehicleFx() {
    for (let i = 0; i < this.shells.length; i++) { this.shells[i].world = null; this.freeShells.push(this.shells[i]); }
    this.shells.length = 0;
    for (let i = 0; i < this.pulseCount; i++) this.pulses[i].world = null;
    this.pulseCount = 0;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    if (this.batches) for (const b of this.list) b.dispose();
    this.batches = null;
    this.list = null;
    this.#dropVehicleFx();
    this.freeShells.length = 0;
    this.items.length = 0;
    this.free.length = 0;
    this.colors.clear();
    this.ropes.clear();
  }
}
