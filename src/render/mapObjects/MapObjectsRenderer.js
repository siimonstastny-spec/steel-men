// Steel Men – [K11-mapObjects] map objects on `B` cells: GLB models instead of rock (visual only).
// Life cycle (hooks in World.loadMap, see docs/notes/k11-map-objects.md):
//   const mo = new MapObjectsRenderer(map); await mo.load();   // table + needed GLBs, layout (before map.build)
//   map.setStoneExclusions(mo.stoneExclusions());              // no rock where a model stands
//   map.build(…); mo.build(scene, heightAt);                    // after map.build (paintGround changed the heights)
//   mo.attachFog((m) => fog.patchMaterial(m));                  // after the fog exists
//   mo.update(dt) every rendered frame; mo.dispose() with the map
// Static parts are drawn as InstancedMesh per (geometry, material, chunk); roots with a looping idle clip, and gates on
// a scenario marker, are their own copies with an AnimationMixer. The map state is only read: GameMap.wallOverride of
// a marker rect (K3b setWallOverride) opens / closes gates and plays the destruction (<File>_Destroy.glb when it exists,
// else the ruin root, else the model just goes). Nothing here touches nav, LOS, heights or the simulation.
// [MD1] Doors that are no gates open by reading the world (never writing it): elevators while a unit stands at them (table
// entry open: 'units'), objects named in the mission key mapObjects.open [{ marker, flag }] by that scenario flag (vault).
// The countdown light of an armed charge blinks (k10count record of the bound entity), the laser barrier goes dark when open.
import * as THREE from 'three';
import { MAP_OBJECTS, SIM } from '../../config.js';
import { loadGltf } from '../../core/AssetLoader.js';
import { getBuildingQuality } from '../../core/Graphics.js';
import { loadMapObjectTable, MapObjectCatalog } from './MapObjectCatalog.js';
import { MapObjectLayout } from './MapObjectLayout.js';
import { MapObjectMaterials, LOOK_NORMAL, LOOK_DARK, LOOK_SHIELD } from './MapObjectMaterials.js';
import { rootsOf, buildPrototype } from './MapObjectPrototypes.js';

const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _scale = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _q2 = new THREE.Quaternion();
const _zero = new THREE.Matrix4().makeScale(0, 0, 0);
const AXIS_Y = new THREE.Vector3(0, 1, 0);
const AXIS_Z = new THREE.Vector3(0, 0, 1);
const AXIS_HINGE_Y = new THREE.Vector3(0, 0, -1); // Blender local Y in the glTF frame (hinge_y ramps)
const QUARTER = Math.PI / 2;
const ROTATE_PHASE_STEP = 7; // seconds of phase between two turning copies (several observatories do not move in step)
const GLOW_PREFIX = 'glow_';      // [MD1] material name prefix of light-emitting parts
const MARKER_REF = 'm:';          // [MD1] marker reference prefix in missions (m:v1)
const CHARGE_ARMED = 0;           // [MD1] record.state of an armed charge (scenario/k10/count.js ARMED)

/** Is o inside the subtree of the node named `name` of the copy `root`? */
function within(o, root, name) {
  if (!name) return false;
  for (let p = o; p && p !== root; p = p.parent) if (p.name === name) return true;
  return false;
}

/** Does a mobile unit of the list stand within MAP_OBJECTS.open.reachUnits of the rect? (reads only) */
function anyUnitAt(units, rect) {
  const m = MAP_OBJECTS.open.reachUnits;
  for (let i = 0; i < (units?.length ?? 0); i++) {
    const u = units[i];
    if (u.dead || u.removed || u.inside) continue;
    const { x, z } = u.position;
    if (x > rect.x0 - m && x < rect.x1 + m && z > rect.z0 - m && z < rect.z1 + m) return true;
  }
  return false;
}

/** Switches parts { mesh, on, off } between their lit and dark shared material (no allocation) */
function setLit(parts, lit) {
  for (let i = 0; i < parts.length; i++) parts[i].mesh.material = lit ? parts[i].on : parts[i].off;
}

export class MapObjectsRenderer {
  /** @param {import('../../game/Map.js').GameMap} map */
  constructor(map) {
    this.map = map;
    this.catalog = null;
    this.files = new Map();      // file → { gltf, roots } (null = failed)
    this.protos = new Map();     // `${file}/${root}` → prototype | null
    this.placements = [];
    this.placed = new Set();     // structure indices that got a model
    this.layout = null;
    this.group = null;
    this.materials = new MapObjectMaterials(map.half); // shared per culture material name; fog patch any time
    this.meshes = [];            // InstancedMesh
    this.anims = [];             // own copies { object, mixer, openAction, openNode, openMode, rest, t, target, done }
    this.tracked = [];           // structures on scenario markers (state read from the map)
    this.bound = [];             // [UPR2c] tracked structures with a live scenario entity (bindEntity): gone when the entity dies
    this.geometries = new Set(); // geometries drawn (disposed with the renderer)
    this.loading = new Map();    // file → Promise (lazy destroy GLBs)
    this.disposed = false;
    this.stateTimer = 0;
    this.stateVersion = -1;
    this.world = null;           // [MD1] World of the bound scenario entities (read only)
    this.openers = null;         // [MD1] doors opened by units / a mission flag { t, flag, hold }, built once the scenario exists
    this.openTimer = 0;
  }

  // ---------- loading ----------

  /** Loads the table and the GLBs this map needs, lays the objects out. Safe to await even when disabled. */
  async load() {
    if (!MAP_OBJECTS.enabled || !this.map?.ascii) return this;
    let table = null;
    try { table = await loadMapObjectTable(); } catch (err) { console.warn(err?.message ?? err); }
    if (!table || this.disposed) return this;
    try { // a visual feature must never break the map load: any error → no objects, rock stays everywhere
      this.catalog = new MapObjectCatalog(table);
      this.layout = new MapObjectLayout(this.map, this.catalog);
      const { jobs, files } = this.layout.plan();
      await Promise.all([...files].map((f) => this.#loadFile(f)));
      if (this.disposed) return this;
      for (const f of files) { const e = this.files.get(f); if (e) this.materials.addPalette(e.gltf); } // cultureAtlas colours
      const { placements, placed } = this.layout.place(jobs, (file, root) => this.#proto(file, root));
      this.placements = placements;
      this.placed = placed;
    } catch (err) {
      console.warn('[mapObjects] layout failed, map objects off for this map:', err);
      this.placements = [];
      this.placed = new Set();
    }
    return this;
  }

  #loadFile(file) {
    if (this.files.has(file)) return Promise.resolve(this.files.get(file));
    let job = this.loading.get(file);
    if (!job) {
      job = loadGltf(`${MAP_OBJECTS.modelDir}${file}.glb`)
        .then((gltf) => ({ gltf, roots: rootsOf(gltf) }))
        .catch(() => null)
        .then((entry) => { this.files.set(file, entry); this.loading.delete(file); return entry; });
      this.loading.set(file, job);
    }
    return job;
  }

  /** Prototype of a loaded root (null when the file failed or has no such root) */
  #proto(file, root) {
    const key = `${file}/${root}`;
    if (this.protos.has(key)) return this.protos.get(key);
    const entry = this.files.get(file);
    const p = entry ? buildPrototype(entry.gltf, entry.roots, file, root) : null;
    this.protos.set(key, p);
    return p;
  }

  /** World rects [{ x0, z0, x1, z1 }] of the structures that got a model (GameMap.setStoneExclusions) */
  stoneExclusions() {
    const out = [];
    if (!this.layout) return out;
    for (const sid of this.placed) {
      if (this.layout.isPassable(sid)) continue; // [UPR2c] [object] on walkable ground (bridge, pad, terminal): no rock to leave out
      for (const r of this.layout.structures[sid].rects ?? []) {
        const w = this.layout.rectOf(r);
        if (w) out.push({ x0: w.x0, z0: w.z0, x1: w.x1, z1: w.z1 });
      }
    }
    return out;
  }

  // ---------- building ----------

  /**
   * Adds the objects to the scene. Call after map.build (terrain heights final).
   * @param {THREE.Scene} scene
   * @param {(x: number, z: number) => number} heightAt
   */
  build(scene, heightAt) {
    this.#clearScene();
    if (!this.placements.length || this.disposed) return null;
    try {
      return this.#build(scene, heightAt);
    } catch (err) { // never break World.loadMap (the rock under the rects is already left out: only the objects are missing)
      console.warn('[mapObjects] build failed, map objects off for this map:', err);
      this.#clearScene();
      return null;
    }
  }

  #build(scene, heightAt) {
    const group = new THREE.Group();
    group.name = 'mapObjects';
    this.group = group;
    this.#track();
    const trackedOf = new Map(this.tracked.map((t) => [t.sid, t]));
    const buckets = new Map(); // `${geometry.uuid}|${material.uuid}|${chunk}` → { geometry, material, matrices, slots }
    const kitFiles = new Set(Object.values(this.catalog?.kits ?? {}));
    const cpsObj = Math.max(1, MAP_OBJECTS.chunksPerSide);
    const cpsKit = Math.max(1, MAP_OBJECTS.kitChunksPerSide ?? cpsObj);
    const half = this.map.half;
    const decks = new Map(); // [UPR2c] sid → highest ground point of a `base: "high"` structure (bridge deck stays level over a rift)
    for (const p of this.placements) {
      if (p.high) decks.set(p.sid, Math.max(decks.get(p.sid) ?? -Infinity, this.#baseHeight(p, heightAt, true)));
    }
    for (const p of this.placements) {
      p.y = p.topOf ? p.topOf.y + p.topOf.proto.topY * p.topOf.scale
        : (p.high ? decks.get(p.sid) : this.#baseHeight(p, heightAt, false)) - MAP_OBJECTS.sink + (p.persist ? MAP_OBJECTS.underlayLift : 0);
      p.matrix = new THREE.Matrix4().compose(_pos.set(p.x, p.y, p.z), _quat.setFromAxisAngle(AXIS_Y, p.rot), _scale.setScalar(p.scale));
      const t = p.persist ? null : trackedOf.get(p.sid) ?? null; // [UPR2c] a persistent underlay (pad) is not part of the tracked state
      if (t) t.placements.push(p);
      // own copy: looping idle clip, or on a marker a gate / door (opened by its clip, its leaf node, or by hiding it) or a blinking light
      if ((p.proto.animated && (p.proto.clips.idle || p.proto.rotateNode || t)) || t?.isGate) { this.#spawnCopy(p, p.proto, p.look, t); continue; }
      const cps = kitFiles.has(p.proto.file) ? cpsKit : cpsObj; // ≤ cps² pieces per (geometry, material)
      const chunk = this.map.size / cps;
      const ck = `${cps}:${Math.min(cps - 1, Math.floor((p.x + half) / chunk))},${Math.min(cps - 1, Math.floor((p.z + half) / chunk))}`;
      for (const part of p.proto.parts) {
        const material = this.materials.get(part.material, part.shield ? LOOK_SHIELD : p.look, p.atlas, p.proto.extras.culture ?? null);
        const key = `${part.geometry.uuid}|${material.uuid}|${ck}`;
        let b = buckets.get(key);
        if (!b) buckets.set(key, b = { geometry: part.geometry, material, matrices: [], slots: [] });
        const m = new THREE.Matrix4().multiplyMatrices(p.matrix, part.matrix);
        if (t) t.slots.push({ bucket: b, index: b.matrices.length, matrix: m });
        b.matrices.push(m);
      }
    }
    for (const b of buckets.values()) {
      const mesh = new THREE.InstancedMesh(b.geometry, b.material, b.matrices.length);
      mesh.name = 'mapObject';
      for (let i = 0; i < b.matrices.length; i++) mesh.setMatrixAt(i, b.matrices[i]);
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      b.mesh = mesh;
      group.add(mesh);
      this.meshes.push(mesh);
      this.geometries.add(b.geometry);
    }
    for (const t of this.tracked) for (const s of t.slots) s.mesh = s.bucket.mesh;
    scene.add(group);
    return group;
  }

  /** Lowest terrain point under the placement footprint (no gap on slopes), like GameMap walls; highest when `high` */
  #baseHeight(p, heightAt, high) {
    const { x, z, hx, hz } = p;
    if (high) { // [UPR2c] 3 × 3 samples over the footprint: the plate / deck must not end up under a bump of the ground
      let top = -Infinity;
      for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) top = Math.max(top, heightAt(x + i * hx, z + j * hz));
      return top;
    }
    return Math.min(heightAt(x, z), heightAt(x - hx, z - hz), heightAt(x + hx, z - hz), heightAt(x - hx, z + hz), heightAt(x + hx, z + hz));
  }

  /** Structures on scenario markers: their state comes from GameMap.wallOverride of the marker rect */
  #track() {
    this.tracked = [];
    if (!this.layout || typeof this.map.wallOverride !== 'function') return;
    for (const sid of this.placed) {
      const s = this.layout.structures[sid];
      const marker = s.marker ? this.map.marker?.(s.marker) : null;
      const rect = marker ? this.map.markerRect(marker) : null;
      if (!rect) continue;
      this.tracked.push({
        sid, rect, isGate: s.kind === 'gate', placements: [], slots: [], copies: [],
        open: false, destroyed: false, hidden: false, prevVisual: false,
      });
    }
  }

  /**
   * [UPR2c] A scenario entity stands on the marker rect of a tracked structure and this model is its look (Entities.js
   * entityJob.add): when the entity dies the model goes (or turns into its ruin). Needed where the destruction changes no
   * wall override: bridges (nav close), landers leaving (shipLaunch), entities with nav keep. Gates follow their override.
   * @returns {boolean} true when a drawn structure was bound to the entity
   */
  bindEntity(rect, entity) {
    if (!rect || !entity) return false;
    this.world ??= entity.world ?? null;
    for (const t of this.tracked) {
      const r = t.rect;
      if (!t.placements.length || t.isGate || r.c0 !== rect.c0 || r.r0 !== rect.r0 || r.c1 !== rect.c1 || r.r1 !== rect.r1) continue;
      const old = this.bound.find((b) => b.t === t);
      if (old) old.entity = entity; // a newer entity on the same structure (re-placed) replaces the old binding
      else this.bound.push({ t, entity, phase: 0, lit: true }); // phase / lit: countdown blink
      return true;
    }
    return false;
  }

  /** Own copy of a root (animated or a tracked gate / destroy / ruin), materials swapped for the shared ones */
  #spawnCopy(p, proto, look, tracked, matrix = p.matrix) {
    const object = proto.node.clone(true);
    object.matrixAutoUpdate = true;
    matrix.decompose(object.position, object.quaternion, object.scale);
    const shieldName = typeof proto.extras.shield_node === 'string' ? proto.extras.shield_node : null;
    const blink = []; // [MD1] { mesh, on, off }: countdown light of a charge
    const glow = [];  // [MD1] { mesh, on, off }: lights that go out with the beams of an open barrier
    object.traverse((o) => {
      if (!o.isMesh) return;
      const src = o.material;
      const culture = proto.extras.culture ?? null;
      o.material = this.materials.get(src, within(o, object, shieldName) ? LOOK_SHIELD : look, p.atlas, culture);
      const list = within(o, object, proto.blinkNode) ? blink
        : proto.glowOffOpen && src.name?.startsWith(GLOW_PREFIX) && !within(o, object, proto.openNode) ? glow : null;
      list?.push({ mesh: o, on: o.material, off: this.materials.get(src, LOOK_DARK, p.atlas, culture) });
      o.castShadow = true;
      o.receiveShadow = true;
      this.geometries.add(o.geometry);
    });
    const t0 = proto.openRest ? 1 : 0; // GLB modelled open (anim_open_rest "open"): starts open
    const anim = {
      object, mixer: null, openAction: null, openNode: null, openMode: proto.openMode, openTravel: proto.openTravel,
      openRest: proto.openRest, closeRad: proto.openCloseRad, rest: null, t: t0, target: t0,
      blink: blink.length ? blink : null, glow: glow.length ? glow : null,
    };
    // [UPR2c] turning part without a clip (proto.rotateNode): swept procedurally in update(), phase from its own copy index
    if (proto.rotateNode) {
      const node = object.getObjectByName(proto.rotateNode) ?? null;
      if (node) anim.rotate = { node, rest: node.quaternion.clone(), t: this.anims.length * ROTATE_PHASE_STEP };
    }
    const clips = proto.clips;
    if (clips.idle || clips.open || clips.destroy) anim.mixer = new THREE.AnimationMixer(object);
    if (clips.idle && proto.extras.anim_idle_loop !== false) anim.mixer.clipAction(clips.idle).play();
    if (clips.open) {
      const a = anim.mixer.clipAction(clips.open);
      a.setLoop(THREE.LoopOnce, 1);
      a.clampWhenFinished = true;
      anim.openAction = a;
    } else if (proto.openNode) {
      anim.openNode = object.getObjectByName(proto.openNode) ?? null;
      if (anim.openNode) anim.rest = { p: anim.openNode.position.clone(), q: anim.openNode.quaternion.clone() };
    }
    this.group.add(object);
    this.anims.push(anim);
    if (tracked) tracked.copies.push(anim);
    return anim;
  }

  // ---------- per frame ----------

  /**
   * Fog of war: (material) => fog.patchMaterial(material), applied to every current and future map object material.
   * @param {(m: THREE.Material) => void} fn
   */
  attachFog(fn) { this.materials?.attachFog(fn); }

  /** Clips, gate motion and the map state check. Visual time, once per rendered frame; no allocations. */
  update(dt) {
    const anims = this.anims;
    const spin = getBuildingQuality().full > 0; // [UPR2c] buildingAnimations = off stops the procedural turning (the rest pose stays)
    for (let i = 0; i < anims.length; i++) {
      const a = anims[i];
      if (a.mixer) a.mixer.update(dt);
      if (a.openNode && a.t !== a.target) this.#stepGate(a, dt);
      if (a.rotate && spin) this.#stepRotate(a.rotate, dt);
    }
    const bound = this.bound; // [UPR2c] entity gone → its model goes (no allocation unless one dies)
    for (let i = bound.length - 1; i >= 0; i--) {
      if (!bound[i].entity.dead) { this.#stepBlink(bound[i], dt, spin); continue; }
      const t = bound[i].t;
      bound.splice(i, 1);
      if (!t.destroyed) this.#destroy(t);
    }
    if (!this.tracked.length) return;
    this.openTimer += dt;
    if (this.openTimer >= MAP_OBJECTS.stateCheckSeconds) { // [MD1] elevator / vault doors
      this.#syncOpeners(this.openTimer);
      this.openTimer = 0;
    }
    const v = this.map.overrideVersion;
    if (typeof v === 'number') {
      if (v === this.stateVersion) return;
      this.stateVersion = v;
    } else {
      this.stateTimer += dt;
      if (this.stateTimer < MAP_OBJECTS.stateCheckSeconds) return;
      this.stateTimer = 0;
    }
    this.#syncState();
  }

  /** Reads the wall overrides of the tracked marker rects (K3b) and turns them into gate / destroy / hide visuals */
  #syncState() {
    for (let i = 0; i < this.tracked.length; i++) {
      const t = this.tracked[i];
      const o = this.map.wallOverride(t.rect);
      if (t.isGate) {
        if (o.nav !== t.open) this.#setGateOpen(t, o.nav);
      } else if (!t.destroyed) {
        // destroyed: the rect opened (nav 'open'), or the entity block on it went while the walls stay (nav keep / close)
        if (o.nav || (t.prevVisual && !o.visual)) this.#destroy(t);
        else if (MAP_OBJECTS.hideUnderEntity && o.visual !== t.hidden) this.#setHidden(t, o.visual);
      }
      t.prevVisual = o.visual;
    }
  }

  /** [MD1] Tracked doors that are no gates: by units at the object (table), or by a scenario flag (mission key mapObjects.open) */
  #findOpeners(scenario) {
    const rules = scenario.def?.mapObjects?.open;
    const out = [];
    for (const t of this.tracked) {
      if (t.isGate || !t.copies.length) continue;
      const s = this.layout.structures[t.sid];
      const rule = Array.isArray(rules) ? rules.find((r) => r?.marker === MARKER_REF + s.marker && r.flag) : null;
      if (rule || this.catalog.entryFor(s)?.open === 'units') out.push({ t, flag: rule?.flag ?? null, hold: 0 });
    }
    return out;
  }

  /** [MD1] Opens / closes the doors of #findOpeners (every MAP_OBJECTS.stateCheckSeconds; step = seconds since the last call) */
  #syncOpeners(step) {
    const world = this.world;
    const scenario = world?.scenario;
    if (!scenario) return;
    this.openers ??= this.#findOpeners(scenario);
    for (let i = 0; i < this.openers.length; i++) {
      const o = this.openers[i];
      const t = o.t;
      if (t.destroyed) continue;
      let open;
      if (o.flag) open = Boolean(scenario.flags[o.flag]);
      else {
        const at = anyUnitAt(world.mechs, t.rect) || anyUnitAt(world.crews, t.rect) || anyUnitAt(world.vehicles, t.rect);
        o.hold = at ? MAP_OBJECTS.open.holdSeconds : Math.max(0, o.hold - step);
        open = o.hold > 0;
      }
      if (open !== t.open) this.#setGateOpen(t, open);
    }
  }

  /**
   * [MD1] Countdown light of a charge: blinks faster towards the explosion while the charge is armed; steady when it is not
   * armed (yet) or building animations are off (animate = false). No allocation.
   */
  #stepBlink(b, dt, animate) {
    const copies = b.t.copies;
    if (!copies.length || !copies[0].blink) return;
    const list = animate ? this.world?.scenario?.k10count?.list : null;
    let lit = true;
    for (let i = 0; i < (list?.length ?? 0); i++) {
      const ch = list[i];
      if (ch.eid !== b.entity.eid) continue;
      if (ch.state === CHARGE_ARMED) {
        const B = MAP_OBJECTS.blink;
        const left = Math.max(0, ch.endTick - this.world.tick) / SIM.tickRate;
        const period = B.fastSeconds + (B.slowSeconds - B.fastSeconds) * Math.min(1, left / B.rampSeconds);
        b.phase = (b.phase + dt / period) % 1;
        lit = b.phase < B.duty;
      }
      break;
    }
    if (lit === b.lit) return;
    b.lit = lit;
    for (let i = 0; i < copies.length; i++) if (copies[i].blink) setLit(copies[i].blink, lit);
  }

  #setGateOpen(t, open) {
    t.open = open;
    for (const a of t.copies) {
      if (a.openAction) {
        a.openAction.timeScale = open ? 1 : -1;
        a.openAction.paused = false;
        a.openAction.play();
      } else if (a.openNode) a.target = open ? 1 : 0;
      else a.object.visible = !open; // gate model without an open clip / leaf: an open gate just goes
    }
  }

  /** Dome-like part: sweeps about the vertical axis between centre ± amplitude (MAP_OBJECTS.rotate) */
  #stepRotate(r, dt) {
    const R = MAP_OBJECTS.rotate;
    r.t += dt;
    const angle = THREE.MathUtils.degToRad(R.centerDeg + R.amplitudeDeg * Math.sin((r.t / R.periodSeconds) * Math.PI * 2));
    r.node.quaternion.copy(r.rest).multiply(_q2.setFromAxisAngle(AXIS_Y, angle));
  }

  /** Procedural gate leaf (GLB without an `open` clip yet): extras anim_open slide_* / swing* / fade */
  #stepGate(a, dt) {
    const step = dt / Math.max(MAP_OBJECTS.gateFallbackSeconds, 1e-3);
    a.t = a.target > a.t ? Math.min(a.target, a.t + step) : Math.max(a.target, a.t - step);
    const n = a.openNode, r = a.rest;
    n.position.copy(r.p);
    n.quaternion.copy(r.q);
    // a GLB slide length (anim_open_travel) ends inside the lintel / ceiling: the fully open leaf is hidden
    n.visible = !(a.openTravel && a.t >= 1);
    if (a.openRest) { // leaf modelled open: closing turns it away from the rest pose
      if (a.openMode === 'hinge_y') n.quaternion.multiply(_q2.setFromAxisAngle(AXIS_HINGE_Y, (1 - a.t) * a.closeRad));
      return;
    }
    const d = a.t * (a.openTravel ?? MAP_OBJECTS.gateSlide);
    switch (a.openMode) {
      case 'slide_up': n.position.y += d; break;
      case 'slide_down': n.position.y -= d; break;
      case 'slide_x': n.position.x += d; break;
      case 'swing_up': n.quaternion.multiply(_q2.setFromAxisAngle(AXIS_Z, a.t * QUARTER)); break;
      case 'swing': n.quaternion.multiply(_q2.setFromAxisAngle(AXIS_Y, a.t * QUARTER)); break;
      case 'hinge_y': n.quaternion.multiply(_q2.setFromAxisAngle(AXIS_HINGE_Y, a.t * (a.closeRad || QUARTER))); break;
      default: // fade
        n.visible = a.t < 0.5;
        if (a.glow) setLit(a.glow, n.visible); // [MD1] threshold line + post edges go dark with the beams
    }
  }

  #setHidden(t, hide) {
    t.hidden = hide;
    for (const s of t.slots) { s.mesh.setMatrixAt(s.index, hide ? _zero : s.matrix); s.mesh.instanceMatrix.needsUpdate = true; }
    for (const a of t.copies) a.object.visible = !hide;
  }

  /** Destruction: the model goes, <File>_Destroy.glb plays when present (last frame stays), else the ruin root */
  #destroy(t) {
    t.destroyed = true;
    this.#setHidden(t, true);
    for (const a of t.copies) { // the intact copies leave the scene and the frame loop
      this.group?.remove(a.object);
      a.mixer?.stopAllAction();
      a.mixer?.uncacheRoot(a.object);
      const i = this.anims.indexOf(a);
      if (i >= 0) this.anims.splice(i, 1);
    }
    t.copies.length = 0;
    const suffix = this.catalog.destroySuffix;
    for (const p of t.placements) {
      // <File>_Destroy.glb only for files listed in the table (destroyFiles): no blind requests (404)
      const file = this.catalog.destroyFiles.has(p.proto.file) ? `${p.proto.file}${suffix}` : null;
      (file ? this.#loadFile(file) : Promise.resolve(null)).then(() => {
        if (this.disposed || !this.group) return;
        const d = file ? this.#proto(file, `${p.proto.name}${suffix}`) : null;
        if (d) {
          const a = this.#spawnCopy(p, d, LOOK_NORMAL, null);
          if (d.clips.destroy && a.mixer) {
            const act = a.mixer.clipAction(d.clips.destroy);
            act.setLoop(THREE.LoopOnce, 1);
            act.clampWhenFinished = true;
            act.play();
          }
          return;
        }
        // ruin root: the GLB's own extras.ruin, else the table entry's `ruin` (same file; e.g. Map_Bridge_Ruin)
        const ruinRoot = typeof p.proto.extras.ruin === 'string' ? p.proto.extras.ruin
          : this.catalog.entryFor(this.layout.structures[p.sid])?.ruin;
        const ruin = typeof ruinRoot === 'string' ? this.#proto(p.proto.file, ruinRoot) : null;
        if (ruin) this.#spawnCopy(p, ruin, LOOK_NORMAL, null);
      });
    }
  }

  // ---------- cleanup ----------

  #clearScene() {
    for (const a of this.anims) { a.mixer?.stopAllAction(); a.mixer?.uncacheRoot(a.object); }
    for (const m of this.meshes) m.dispose();
    this.group?.parent?.remove(this.group);
    this.group = null;
    this.meshes = [];
    this.anims = [];
    this.tracked = [];
    this.bound = [];
    this.openers = null;
  }

  /** Removes everything from the scene and frees instance buffers, geometries, materials and textures */
  dispose() {
    this.disposed = true;
    this.#clearScene();
    this.world = null;
    for (const g of this.geometries) g.dispose();
    this.geometries.clear();
    this.materials?.dispose();
    this.placements = [];
    this.placed.clear();
    this.protos.clear();
    this.files.clear();
  }
}
