// Steel Men – campaign objective markers: a pin + ground ring in the world and a mark on the minimap, for every ACTIVE objective
// of kind main / side / bonus that has a `marker` {x, z} and whose place the local player has already revealed (fog: explored).
// Done, failed and hidden objectives show nothing; a place still unexplored shows nothing.
//   const m = new ObjectiveMarkers({ scene, world, minimap });
//   m.setAll(snapshot.objectives);   m.update(objectiveEvent);   m.tick(dt);  // tick every frame (fog + animation, no allocations)
//   m.dispose();
// UI only, reads the scenario state it is given. Shared geometry / materials (one per colour), disposed in dispose().
import * as THREE from 'three';
import { OBJECTIVE_MARKER as M } from '../../config.js';

const SHOWN_KINDS = ['main', 'side', 'bonus'];
const TAU = Math.PI * 2;

export class ObjectiveMarkers {
  /**
   * @param {{ scene?: THREE.Scene|null, world: object, minimap?: { setMarkers(list: object[]): void }|null }} opts
   */
  constructor({ scene = null, world, minimap = null }) {
    this.scene = scene;
    this.world = world;
    this.minimap = minimap;
    this.items = new Map();        // id → { id, kind, state, marker, color, group, shown }
    this.list = [];                // minimap marks (recycled entries { x, z, color }), same array handed to minimap.setMarkers
    this.pool = [];                // spare minimap entries
    this.time = 0;
    this.dirty = true;
    this.disposed = false;
    this.pinGeometry = new THREE.OctahedronGeometry(M.worldSize, 0);
    this.ringGeometry = new THREE.RingGeometry(M.ringRadius - M.ringWidth, M.ringRadius, 32);
    this.ringGeometry.rotateX(-Math.PI / 2);
    this.materials = new Map();    // colour → MeshBasicMaterial (shared)
    minimap?.setMarkers(this.list);
  }

  /** Whole state at once (attach / restore) – objectives from snapshot() */
  setAll(objectives) {
    for (const it of this.items.values()) this.#removeGroup(it);
    this.items.clear();
    for (const o of objectives ?? []) this.#set(o);
    this.dirty = true;
  }

  /** `objective` event { id, state, kind, ... } (the event carries no marker: it is kept from setAll) */
  update(ev) {
    if (!ev?.id) return;
    const it = this.items.get(ev.id);
    if (!it) { this.#set(ev); this.dirty = true; return; }
    if (ev.state) it.state = ev.state;
    if (ev.kind) it.kind = ev.kind;
    this.dirty = true;
  }

  /** Every frame: fog check (a place becomes revealed), animation, minimap list when something changed */
  tick(dt) {
    if (this.disposed) return;
    this.time += dt;
    const fog = this.world?.fog;
    for (const it of this.items.values()) {
      const want = !!it.marker && it.state === 'active' && SHOWN_KINDS.includes(it.kind)
        && (!fog || fog.isPointExplored(it.marker.x, it.marker.z));
      if (want !== it.shown) { it.shown = want; this.dirty = true; if (it.group) it.group.visible = want; }
      if (want && it.group) this.#animate(it);
    }
    if (this.dirty) this.#syncMinimap();
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    for (const it of this.items.values()) this.#removeGroup(it);
    this.items.clear();
    this.list.length = 0;
    this.pool.length = 0;
    this.minimap?.setMarkers(this.list);
    this.pinGeometry.dispose();
    this.ringGeometry.dispose();
    for (const mat of this.materials.values()) mat.dispose();
    this.materials.clear();
    this.minimap = this.scene = this.world = null;
  }

  // ---------- internals ----------

  #set(o) {
    if (!o?.id) return;
    const color = M.colors[o.kind] ?? M.fallbackColor;
    const marker = o.marker ? { x: o.marker.x, z: o.marker.z } : null;
    const it = { id: o.id, kind: o.kind, state: o.state, marker, color, group: null, shown: false };
    if (marker && this.scene) it.group = this.#makeGroup(it);
    this.items.set(o.id, it);
  }

  #material(color) {
    let mat = this.materials.get(color);
    if (!mat) {
      mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: M.opacity, depthWrite: false, side: THREE.DoubleSide });
      this.materials.set(color, mat);
    }
    return mat;
  }

  #makeGroup(it) {
    const mat = this.#material(it.color);
    const group = new THREE.Group();
    const pin = new THREE.Mesh(this.pinGeometry, mat);
    pin.name = 'pin';
    const ring = new THREE.Mesh(this.ringGeometry, mat);
    group.add(pin, ring);
    const y = this.world?.heightAt?.(it.marker.x, it.marker.z) ?? 0;
    group.position.set(it.marker.x, y, it.marker.z);
    pin.position.y = M.worldHeight;
    ring.position.y = 0.2;
    group.visible = false;
    this.scene.add(group);
    return group;
  }

  #removeGroup(it) {
    if (!it.group) return;
    this.scene?.remove(it.group); // geometry / materials are shared, freed in dispose()
    it.group = null;
  }

  #animate(it) {
    const pin = it.group.children[0];
    pin.position.y = M.worldHeight + Math.sin(this.time * M.bobSpeed) * M.bobAmplitude;
    pin.rotation.y = (this.time * M.spinSpeed) % TAU;
  }

  #syncMinimap() {
    this.dirty = false;
    const list = this.list;
    while (list.length) this.pool.push(list.pop());
    for (const it of this.items.values()) {
      if (!it.shown) continue;
      const e = this.pool.pop() ?? { x: 0, z: 0, color: '' };
      e.x = it.marker.x; e.z = it.marker.z; e.color = it.color;
      list.push(e);
    }
  }
}
