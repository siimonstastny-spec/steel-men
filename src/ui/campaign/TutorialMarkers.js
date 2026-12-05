// Steel Men – tutorial markers (UPR2b, extended UPR2e-P3): pulsing rings on the ground under highlighted units, rings (+ dots on the
// minimap) on places, outlines of rectangular zones (draped on the terrain + rectangle on the minimap), highlights of scenario
// entities / buildings / units by tag or id, and arrows at the edge of the screen pointing to a target that is out of view.
// Generic: any mission's tutorial coach may use it. UI only (reads units / terrain / scenario, writes nothing into the simulation).
// Pattern: ObjectiveMarkers.js.
//   const m = new TutorialMarkers({ scene, camera, minimap, world });
//   m.setUnits(units)          // units (objects or entity ids): ring under each, arrow when none of them is in view; [] / null = off
//   m.setPoint(x, z, r)        // = setPoints([{ x, z, r }]): one ring + minimap dot (replaces the point set); null = off
//   m.setPoints(points, opts)  // points [{ x, z, r? }] (scenario.points() output fits): ring + minimap dot each, arrow to the nearest out of view
//   m.setZones(zones, opts)    // zones [{ x0, z0, x1, z1 }] (world units): outline on the terrain + rectangle on the minimap
//   m.setEntities(list, opts)  // units / entity ids / references ('tag:gate', '@hero', 'entity:bridge', 'wave:x'): ring (small) or outline (large)
//   m.setSpec(spec)            // data spec { marker, markers, zones, shift, radius, tag, tags, entity, hero, refs, arrow } → the three calls above
//   m.clearPoint()             // only the points off (setPoint(null) does the same)
//   m.clear()                  // everything off
//   m.update(dt)               // every frame (animation, follows the units / entities, arrows); no allocations
//   m.dispose()                // meshes, geometry, material, DOM, listeners
// opts.arrow: 'offscreen' (default for points: arrow whenever a target is out of view, to the nearest such), 'lost' (default for zones and
// entities: only when no target is in view), 'none'. Static helpers for the coach (marker / tag → position): TutorialMarkers.zoneOf,
// pointsOf, entitiesOf, resolveSpec.
// Pulsing follows the graphics setting (effect density, tutorialHighlight.isUiPulsing): minimal density = static rings, outlines and arrows.
// Minimap dots / rectangles are DOM elements inside #minimap (Minimap.setMarkers belongs to ObjectiveMarkers – one list only).
import * as THREE from 'three';
import { TUTORIAL_FX as FX } from '../../config.js';
import { isUiPulsing, syncTutorialFx } from '../tutorialHighlight.js';
import { onGraphicsChange } from '../../core/Graphics.js';

const TAU = Math.PI * 2;
const HALF = 0.5;
const CSS_SCALE_VAR = '--hud-scale';
const ARROW_OFFSCREEN = 'offscreen';  // arrow whenever some target is out of view (to the nearest such)
const ARROW_LOST = 'lost';            // arrow only when no target is in view
const ARROW_NONE = 'none';
const ZONE_SIDES = 4;                 // sides of a zone rectangle
const BAR_COUNT = 4;                  // instanced bars of one entity outline
const finite = Number.isFinite;
const _obj = new THREE.Object3D();    // scratch for instance matrices (no allocation per frame)
const isLive = (u) => !!u && !u.dead && !u.destroyed && !u.removed && !!u.position;

/** Arrow state: a DOM element + the last placed values (moved only when they change) */
function makeArrow() {
  const el = document.createElement('div');
  el.className = 'tut-arrow';
  document.body.appendChild(el);
  return { el, on: false, x: Infinity, y: Infinity, angle: Infinity };
}

export class TutorialMarkers {
  /**
   * @param {{ scene: THREE.Scene, camera: THREE.Camera, minimap?: object|null, world?: object|null }} opts
   *   world: heightAt() for rings on the terrain, entityById() for ids, map.size for the minimap dot (default minimap.world)
   */
  constructor({ scene, camera, minimap = null, world = null }) {
    this.scene = scene;
    this.camera = camera;
    this.minimap = minimap;
    this.world = world ?? minimap?.world ?? null;
    this.refs = [];                 // highlighted units (objects or entity ids)
    this.unitRings = [];            // pooled ring meshes, one per unit slot
    this.pointSlots = [];           // pooled { x, y, z, r, ring }
    this.pointCount = 0;
    this.pointMode = ARROW_OFFSCREEN;
    this.zoneSlots = [];            // pooled { x0, z0, x1, z1, cx, cy, cz, mesh, pos, el }
    this.zoneCount = 0;
    this.zoneMode = ARROW_LOST;
    this.entRefs = [];              // setEntities input (objects, eids, references)
    this.entLive = [];              // resolved live units (refreshed every FX.entityRefreshSeconds)
    this.entRings = [];             // pooled ring meshes of small entities
    this.entBars = null;            // InstancedMesh: outlines of large entities (created on first need)
    this.entTimer = 0;
    this.entDirty = false;
    this.entMode = ARROW_LOST;
    this.specOut = { points: [], zones: [], entities: [] }; // setSpec result, recycled
    this.time = 0;
    this.wave = 0;                  // 0..1 pulse of this frame (always 0 when static)
    this.pulsing = true;
    this.hudScale = 1;
    this.disposed = false;
    this.domDirty = false;          // minimap dots / rectangles need placing
    // shared by every ring: one flat ring of outer radius 1 (scaled per ring), one material (opacity pulses for all)
    this.ringGeometry = new THREE.RingGeometry(FX.ringInnerRatio, 1, FX.ringSegments);
    this.ringGeometry.rotateX(-Math.PI / 2);
    this.barGeometry = new THREE.PlaneGeometry(1, 1);   // unit flat bar, scaled per instance (entity outlines)
    this.barGeometry.rotateX(-Math.PI / 2);
    this.ringMaterial = new THREE.MeshBasicMaterial({
      color: FX.color, transparent: true, opacity: FX.ringOpacity, depthWrite: false, depthTest: FX.ringDepthTest, side: THREE.DoubleSide,
    });
    this.unitArrow = makeArrow();
    this.pointArrow = makeArrow();
    this.zoneArrow = makeArrow();
    this.entArrow = makeArrow();
    this.dots = [];                 // minimap dots, one per point slot (created on demand)
    this.tmp = new THREE.Vector3();
    this.centroid = new THREE.Vector3();
    this.scanTotal = 0;             // arrow scan of one channel: targets, targets in view, nearest target out of view
    this.scanVisible = 0;
    this.scanBestD = Infinity;
    this.scanX = 0; this.scanY = 0; this.scanZ = 0;
    this.scaleDirty = false;
    this.offGraphics = onGraphicsChange(() => { this.pulsing = isUiPulsing(); syncTutorialFx(); this.#readHudScale(); });
    this._onResize = () => { this.domDirty = true; this.scaleDirty = true; };
    window.addEventListener('resize', this._onResize);
    this.pulsing = isUiPulsing();
    syncTutorialFx();
    this.#readHudScale();
  }

  /** Caches --hud-scale (read on construction, setUnits / setPoint, graphics change and once after a resize – never every frame) */
  #readHudScale() {
    this.scaleDirty = false;
    const scale = parseFloat(document.documentElement.style.getPropertyValue(CSS_SCALE_VAR)) || 1;
    if (scale !== this.hudScale) { this.hudScale = scale; this.domDirty = true; } // minimap sizes follow the HUD scale
  }

  /** Ring under each of these units (objects or entity ids); null / [] = no unit highlight */
  setUnits(units) {
    this.refs.length = 0;
    if (units) for (const u of units) if (u !== null && u !== undefined) this.refs.push(u);
    while (this.unitRings.length < this.refs.length) this.unitRings.push(this.#makeRing());
    for (let i = this.refs.length; i < this.unitRings.length; i++) this.unitRings[i].visible = false;
    if (!this.refs.length) this.#hideArrow(this.unitArrow);
    syncTutorialFx();
    this.#readHudScale();
  }

  /** Ring of radius r (world units) on the ground at x, z, a dot on the minimap and an arrow while it is out of view; null = off.
   *  Replaces the whole point set (= setPoints([{ x, z }], { r })). */
  setPoint(x, z, r = FX.pointDefaultRadius) {
    if (x === null || x === undefined) { this.clearPoint(); return; }
    this.setPoints([{ x, z, r }]);
  }

  /**
   * Rings on the ground + one minimap dot each (at most FX.pointMax); replaces the point set.
   * @param {{x:number, z:number, r?:number}[]|null} points  r = ring radius (default opts.r, else FX.pointDefaultRadius)
   * @param {{ r?: number, arrow?: 'offscreen'|'lost'|'none' }} [opts]  arrow: default 'offscreen' (nearest point out of view)
   */
  setPoints(points, opts = null) {
    this.pointMode = opts?.arrow ?? ARROW_OFFSCREEN;
    const defaultR = opts?.r ?? FX.pointDefaultRadius;
    let n = 0;
    if (points) {
      for (const p of points) {
        if (n >= FX.pointMax) break;
        if (!p || !finite(p.x) || !finite(p.z)) continue;
        const s = (this.pointSlots[n] ??= { x: 0, y: 0, z: 0, r: 0, ring: this.#makeRing() });
        s.x = p.x; s.z = p.z; s.r = p.r ?? defaultR;
        s.y = (this.world?.heightAt?.(s.x, s.z) ?? 0) + FX.ringLift;
        s.ring.position.set(s.x, s.y, s.z);
        s.ring.scale.setScalar(s.r);
        s.ring.visible = true;
        n++;
      }
    }
    for (let i = n; i < this.pointSlots.length; i++) this.pointSlots[i].ring.visible = false;
    this.pointCount = n;
    if (!n) this.#hideArrow(this.pointArrow);
    this.domDirty = true;
    syncTutorialFx();
    this.#readHudScale();
  }

  /** Only the points off */
  clearPoint() { this.setPoints(null); }

  /**
   * Outline of rectangular zones (at most FX.zoneMax) draped on the terrain + a rectangle on the minimap; replaces the zone set.
   * @param {{x0:number, z0:number, x1:number, z1:number}[]|null} zones  world units (TutorialMarkers.zoneOf turns 'm:t1' into one)
   * @param {{ arrow?: 'offscreen'|'lost'|'none' }} [opts]  arrow: default 'lost' (none of the zones in view → nearest)
   */
  setZones(zones, opts = null) {
    this.zoneMode = opts?.arrow ?? ARROW_LOST;
    let n = 0;
    if (zones) {
      for (const z of zones) {
        if (n >= FX.zoneMax) break;
        if (!z || !finite(z.x0) || !finite(z.z0) || !finite(z.x1) || !finite(z.z1)) continue;
        const s = (this.zoneSlots[n] ??= this.#makeZoneSlot());
        s.x0 = Math.min(z.x0, z.x1); s.x1 = Math.max(z.x0, z.x1);
        s.z0 = Math.min(z.z0, z.z1); s.z1 = Math.max(z.z0, z.z1);
        s.cx = (s.x0 + s.x1) * HALF; s.cz = (s.z0 + s.z1) * HALF;
        s.cy = (this.world?.heightAt?.(s.cx, s.cz) ?? 0) + FX.zoneLift;
        this.#fillZoneMesh(s);
        s.mesh.visible = true;
        n++;
      }
    }
    for (let i = n; i < this.zoneSlots.length; i++) this.zoneSlots[i].mesh.visible = false;
    this.zoneCount = n;
    if (!n) this.#hideArrow(this.zoneArrow);
    this.domDirty = true;
    syncTutorialFx();
    this.#readHudScale();
  }

  /**
   * Highlights live scenario entities / buildings / units: ring (small) or outline of the footprint (large). Follows the units;
   * references are resolved again every FX.entityRefreshSeconds (units appear / die). At most FX.entityMax.
   * @param {Array<object|number|string>|string|null} list  unit objects, entity ids (numbers) or scenario references:
   *   'tag:gate', '@hero', '@hero:A', 'entity:bridge', 'wave:label', 'm:t1' (units standing in the zone) – the prefix is required
   * @param {{ arrow?: 'offscreen'|'lost'|'none' }} [opts]  arrow: default 'lost' (none in view → nearest)
   */
  setEntities(list, opts = null) {
    this.entMode = opts?.arrow ?? ARROW_LOST;
    this.entRefs.length = 0;
    const items = list && (Array.isArray(list) || list instanceof Set) ? list : (list === null || list === undefined ? null : [list]);
    if (items) for (const e of items) if (e !== null && e !== undefined) this.entRefs.push(e);
    this.entDirty = true;                        // resolved on the next update
    if (!this.entRefs.length) { this.entLive.length = 0; this.#hideEntities(); this.#hideArrow(this.entArrow); }
    syncTutorialFx();
    this.#readHudScale();
  }

  /**
   * One data spec (a tutorial step's `point` object) → setZones + setPoints + setEntities (units are left alone).
   * Format: see resolveSpec. @returns {boolean} something could be resolved (false = unknown markers / nothing to show)
   */
  setSpec(spec) {
    const res = TutorialMarkers.resolveSpec(this.world, spec, this.specOut);
    const opts = spec?.arrow ? { arrow: spec.arrow } : null;
    this.setZones(res.zones, opts);
    this.setPoints(res.points, opts);
    this.setEntities(res.entities, opts);
    return res.zones.length + res.points.length + res.entities.length > 0;
  }

  /** Everything off */
  clear() {
    this.setUnits(null);
    this.setPoints(null);
    this.setZones(null);
    this.setEntities(null);
  }

  // ---------- static helpers (marker / tag → position; for the tutorial coach, no instance needed) ----------

  /**
   * World rectangle of a map marker reference ('m:t1' = one marker; 'm:w' = bounding box of all instances of the letter) or of an
   * object already holding { x0, z0, x1, z1 }. null when the map has no such marker.
   * @returns {{x0:number, z0:number, x1:number, z1:number}|null}
   */
  static zoneOf(world, ref) {
    if (ref && typeof ref === 'object') {
      return finite(ref.x0) && finite(ref.z0) && finite(ref.x1) && finite(ref.z1) ? { x0: ref.x0, z0: ref.z0, x1: ref.x1, z1: ref.z1 } : null;
    }
    const b = typeof ref === 'string' ? world?.scenario?.markerRect?.(ref) : null;
    return b ? { x0: b.x0, z0: b.z0, x1: b.x1, z1: b.z1 } : null;
  }

  /**
   * Points of a reference, appended to `out`: 'm:a1' (marker centre), 'm:w' (centre of every instance, index order), 'start',
   * 'start:1', 'start:<sideId>' (Scenario.points) or a { x, z } object. Unknown reference = nothing appended.
   * @param {{ shift?: {x?:number, z?:number}|null, side?: string|number|null }} [o]  shift: world offset added to every point
   * @returns {{x:number, z:number}[]} out
   */
  static pointsOf(world, ref, { shift = null, side = null } = {}, out = []) {
    const sx = shift?.x ?? 0;
    const sz = shift?.z ?? 0;
    let list = null;
    if (ref && typeof ref === 'object') list = finite(ref.x) && finite(ref.z) ? [ref] : null;
    else if (typeof ref === 'string') list = world?.scenario?.points?.(ref, side) ?? null;
    if (list) for (const p of list) out.push({ x: p.x + sx, z: p.z + sz });
    return out;
  }

  /**
   * Live units / buildings / entities of a reference, appended to `out` (sorted by entity id per reference): 'tag:gate', '@hero',
   * '@hero:A', 'entity:bridge', 'wave:label', 'm:t1', side references; a number = entity id; a unit object is passed through.
   * @returns {object[]} out
   */
  static entitiesOf(world, ref, out = []) {
    if (typeof ref === 'string') world?.scenario?.collectUnits?.(ref, out);
    else if (typeof ref === 'number') { const u = world?.entityById?.(ref); if (isLive(u)) out.push(u); }
    else if (isLive(ref)) out.push(ref);
    return out;
  }

  /**
   * Data spec (tutorial step `point`) → { points, zones, entities } for setPoints / setZones / setEntities (`out` is recycled).
   * Spec keys (all optional, combinable):
   *   marker: 'm:t1'            zone outline (rectangle of the marker; 'm:w' = bounding box of all instances)
   *   zones: ['m:t1', 'm:t2']   several zones
   *   markers: ['m:s1', 'm:s2'] points: ring on the centre of each marker ('m:w' = every instance); also 'start' / 'start:1'
   *   shift: { x, z }           world offset added to every point (e.g. a street mouth next to the marker centre)
   *   radius: 8                 ring radius of the points
   *   tag: 'gate' / tags: [...] entities with that scenario tag     → 'tag:gate'
   *   entity: 'bridge' / entities: [...]  scenario entities        → 'entity:bridge'
   *   hero: true | 'A'          the hero (of that slot)            → '@hero' / '@hero:A'
   *   refs: ['wave:w1']         any other scenario reference as it is
   *   arrow: 'offscreen' | 'lost' | 'none'  arrow mode of all three channels (setSpec only)
   * Unknown markers are skipped (the result simply has fewer items). `entities` holds references (resolved live by setEntities).
   */
  static resolveSpec(world, spec, out = { points: [], zones: [], entities: [] }) {
    out.points.length = 0; out.zones.length = 0; out.entities.length = 0;
    if (!spec || typeof spec !== 'object') return out;
    if (spec.marker !== undefined) { const z = TutorialMarkers.zoneOf(world, spec.marker); if (z) out.zones.push(z); }
    for (const ref of spec.zones ?? []) { const z = TutorialMarkers.zoneOf(world, ref); if (z) out.zones.push(z); }
    for (const ref of spec.markers ?? []) TutorialMarkers.pointsOf(world, ref, { shift: spec.shift, side: spec.side }, out.points);
    if (spec.radius !== undefined) for (const p of out.points) p.r = spec.radius;
    if (spec.tag) out.entities.push(`tag:${spec.tag}`);
    for (const t of spec.tags ?? []) out.entities.push(`tag:${t}`);
    if (spec.entity) out.entities.push(`entity:${spec.entity}`);
    for (const e of spec.entities ?? []) out.entities.push(`entity:${e}`);
    if (spec.hero) out.entities.push(typeof spec.hero === 'string' ? `@hero:${spec.hero}` : '@hero');
    for (const r of spec.refs ?? []) out.entities.push(r);
    return out;
  }

  /** Every frame: pulse, rings / outlines follow the units, arrows to targets out of view. No allocations. */
  update(dt) {
    if (this.disposed) return;
    this.time += dt;
    const wave = this.pulsing ? (Math.sin(this.time * FX.pulseSpeed) + 1) * HALF : 0; // 0..1, always 0 when static
    this.wave = wave;
    const grow = 1 + FX.pulseScale * wave;
    this.ringMaterial.opacity = FX.ringOpacity * (1 - FX.pulseOpacityDrop * wave);
    if (this.scaleDirty) this.#readHudScale(); // once after a resize (Hud applies the new --hud-scale in its own resize handler)
    if (this.domDirty) this.#syncMinimapDom();
    this.#updateUnits(grow);
    this.#updatePoints(grow);
    this.#updateZones();
    this.#updateEntities(dt, grow);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.offGraphics?.();
    this.offGraphics = null;
    window.removeEventListener('resize', this._onResize);
    document.documentElement.classList.remove(FX.staticClass); // syncTutorialFx puts it back when a highlight needs it
    for (const ring of this.unitRings) this.scene?.remove(ring);
    for (const s of this.pointSlots) this.scene?.remove(s.ring);
    for (const ring of this.entRings) this.scene?.remove(ring);
    for (const s of this.zoneSlots) {
      this.scene?.remove(s.mesh);
      s.mesh.geometry.dispose();   // zone outline geometries are per zone (terrain-shaped)
      s.el?.remove();
    }
    if (this.entBars) { this.scene?.remove(this.entBars); this.entBars.dispose(); this.entBars = null; }
    this.unitRings.length = 0;
    this.pointSlots.length = 0;
    this.zoneSlots.length = 0;
    this.entRings.length = 0;
    this.entRefs.length = 0;
    this.entLive.length = 0;
    this.refs.length = 0;
    this.ringGeometry.dispose();
    this.barGeometry.dispose();
    this.ringMaterial.dispose();
    for (const a of [this.unitArrow, this.pointArrow, this.zoneArrow, this.entArrow]) a.el.remove();
    for (const d of this.dots) d.remove();
    this.dots.length = 0;
    this.scene = this.camera = this.minimap = this.world = null;
  }

  // ---------- per-frame channels ----------

  #updateUnits(grow) {
    const world = this.world;
    const refs = this.refs;
    let live = 0;
    let visibleOnScreen = 0;
    const centroid = this.centroid.set(0, 0, 0);
    for (let i = 0; i < refs.length; i++) {
      const ref = refs[i];
      const u = typeof ref === 'number' ? world?.entityById?.(ref) : ref;
      const ring = this.unitRings[i];
      if (!isLive(u)) { ring.visible = false; continue; }
      const p = u.position;
      ring.visible = true;
      ring.position.set(p.x, (world?.heightAt?.(p.x, p.z) ?? p.y) + FX.ringLift, p.z);
      ring.scale.setScalar(FX.unitRingRadius * grow);
      centroid.x += p.x; centroid.y += p.y; centroid.z += p.z;
      live++;
      if (this.#project(p.x, p.y, p.z)) visibleOnScreen++;
    }
    // arrow: only when something is highlighted and none of it is in view (towards the centroid)
    if (live > 0 && visibleOnScreen === 0) {
      centroid.multiplyScalar(1 / live);
      this.#arrowTo(this.unitArrow, centroid.x, centroid.y, centroid.z);
    } else this.#hideArrow(this.unitArrow);
  }

  #updatePoints(grow) {
    const n = this.pointCount;
    if (!n) return;
    this.#scanReset();
    for (let i = 0; i < n; i++) {
      const s = this.pointSlots[i];
      s.ring.scale.setScalar(s.r * grow);
      this.#scan(s.x, s.y, s.z);
    }
    this.#scanArrow(this.pointArrow, this.pointMode);
  }

  #updateZones() {
    const n = this.zoneCount;
    if (!n) return;
    this.#scanReset();
    for (let i = 0; i < n; i++) this.#scanZone(this.zoneSlots[i]);
    this.#scanArrow(this.zoneArrow, this.zoneMode);
  }

  #updateEntities(dt, grow) {
    if (!this.entRefs.length) return;
    this.entTimer -= dt;
    if (this.entDirty || this.entTimer <= 0) this.#resolveEntities();
    const world = this.world;
    const live = this.entLive;
    this.#scanReset();
    let rings = 0;
    let bars = 0;
    for (let i = 0; i < live.length; i++) {
      const u = live[i];
      if (!isLive(u)) continue;                 // died since the last refresh; dropped at the next one
      const p = u.position;
      const fp = u.footprint;
      const hx = fp?.halfX ?? u.radius ?? FX.entityFallbackHalf;
      const hz = fp?.halfZ ?? u.radius ?? FX.entityFallbackHalf;
      const half = Math.max(hx, hz);
      const gy = (world?.heightAt?.(p.x, p.z) ?? p.y) + FX.ringLift;
      if (fp && half >= FX.entityOutlineMinHalf && bars < FX.entityOutlineMax) this.#placeOutline(bars++, p.x, gy, p.z, hx, hz);
      else {
        const ring = (this.entRings[rings] ??= this.#makeRing());
        ring.visible = true;
        ring.position.set(p.x, gy, p.z);
        ring.scale.setScalar(Math.min(FX.entityRingMax, Math.max(FX.unitRingRadius, half * FX.entityRingScale)) * grow);
        rings++;
      }
      this.#scan(p.x, p.y, p.z);
    }
    for (let i = rings; i < this.entRings.length; i++) this.entRings[i].visible = false;
    if (this.entBars) {
      this.entBars.count = bars * BAR_COUNT;
      this.entBars.visible = bars > 0;
      if (bars > 0) this.entBars.instanceMatrix.needsUpdate = true;
    }
    this.#scanArrow(this.entArrow, this.entMode);
  }

  /** References / ids → live units in entLive (capped at FX.entityMax); the scenario tag lists are cheap, zone / side references scan all units */
  #resolveEntities() {
    this.entDirty = false;
    this.entTimer = FX.entityRefreshSeconds;
    const live = this.entLive;
    live.length = 0;
    const refs = this.entRefs;
    for (let i = 0; i < refs.length && live.length < FX.entityMax; i++) TutorialMarkers.entitiesOf(this.world, refs[i], live);
    if (live.length > FX.entityMax) live.length = FX.entityMax;
  }

  #hideEntities() {
    for (const ring of this.entRings) ring.visible = false;
    if (this.entBars) { this.entBars.count = 0; this.entBars.visible = false; }
  }

  // ---------- arrow scan: which targets of one channel are in view, which is the nearest one out of view ----------

  #scanReset() { this.scanTotal = 0; this.scanVisible = 0; this.scanBestD = Infinity; }

  #scan(x, y, z) {
    this.scanTotal++;
    if (this.#project(x, y, z)) { this.scanVisible++; return; }
    this.#consider(x, y, z);
  }

  /** A zone counts as in view when its centre or any corner is */
  #scanZone(s) {
    this.scanTotal++;
    if (this.#project(s.cx, s.cy, s.cz) || this.#project(s.x0, s.cy, s.z0) || this.#project(s.x1, s.cy, s.z0)
      || this.#project(s.x1, s.cy, s.z1) || this.#project(s.x0, s.cy, s.z1)) { this.scanVisible++; return; }
    this.tmp.set(s.cx, s.cy, s.cz).project(this.camera);
    this.#consider(s.cx, s.cy, s.cz);
  }

  /** this.tmp holds the NDC position of the (out of view) target: keep it when it is the nearest to the screen centre so far */
  #consider(x, y, z) {
    const v = this.tmp;
    const d = v.x * v.x + v.y * v.y + (v.z >= FX.arrowOffscreenZ ? FX.arrowBehindPenalty : 0);
    if (d >= this.scanBestD) return;
    this.scanBestD = d; this.scanX = x; this.scanY = y; this.scanZ = z;
  }

  #scanArrow(arrow, mode) {
    const need = mode !== ARROW_NONE && this.scanTotal > 0 && this.scanVisible < this.scanTotal
      && (mode !== ARROW_LOST || this.scanVisible === 0);
    if (need) this.#arrowTo(arrow, this.scanX, this.scanY, this.scanZ);
    else this.#hideArrow(arrow);
  }

  // ---------- internals ----------

  /** Outline of a footprint: 4 instanced bars (top, bottom, left, right) at instances 4i … 4i+3 */
  #placeOutline(i, x, y, z, hx, hz) {
    if (!this.entBars) {
      const mesh = new THREE.InstancedMesh(this.barGeometry, this.ringMaterial, FX.entityOutlineMax * BAR_COUNT);
      mesh.frustumCulled = false;                 // instances move; the bounding sphere is not maintained
      mesh.renderOrder = FX.ringRenderOrder;
      mesh.count = 0;
      this.scene.add(mesh);
      this.entBars = mesh;
    }
    const e = FX.entityOutlineWidth;
    const pad = FX.entityOutlinePad + FX.entityOutlinePulse * this.wave;
    const w = hx + pad;
    const h = hz + pad;
    const k = i * BAR_COUNT;
    this.#placeBar(k, x, y, z - h - e * HALF, 2 * w + 2 * e, e);
    this.#placeBar(k + 1, x, y, z + h + e * HALF, 2 * w + 2 * e, e);
    this.#placeBar(k + 2, x - w - e * HALF, y, z, e, 2 * h);
    this.#placeBar(k + 3, x + w + e * HALF, y, z, e, 2 * h);
  }

  #placeBar(index, x, y, z, sx, sz) {
    _obj.position.set(x, y, z);
    _obj.scale.set(sx, 1, sz);
    _obj.updateMatrix();
    this.entBars.setMatrixAt(index, _obj.matrix);
  }

  /** Zone slot: a ribbon (outer + inner vertex per perimeter point) with its own geometry, shaped to the terrain in setZones */
  #makeZoneSlot() {
    const per = ZONE_SIDES * FX.zoneSegmentsPerSide;
    const pos = new THREE.BufferAttribute(new Float32Array(per * 2 * 3), 3);
    pos.setUsage(THREE.DynamicDrawUsage);
    const index = new Uint16Array(per * 6);
    for (let i = 0; i < per; i++) {
      const a = i * 2;
      const c = ((i + 1) % per) * 2;
      index.set([a, a + 1, c, a + 1, c + 1, c], i * 6);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', pos);
    geo.setIndex(new THREE.BufferAttribute(index, 1));
    const mesh = new THREE.Mesh(geo, this.ringMaterial);
    mesh.frustumCulled = false;                   // the ribbon is rewritten by setZones; no bounding sphere kept
    mesh.renderOrder = FX.ringRenderOrder;
    mesh.visible = false;
    this.scene.add(mesh);
    return { x0: 0, z0: 0, x1: 0, z1: 0, cx: 0, cy: 0, cz: 0, mesh, pos, el: null };
  }

  /** Writes the ribbon vertices of one zone: outer edge on the rectangle, inner edge `w` inwards, both on the terrain */
  #fillZoneMesh(s) {
    const S = FX.zoneSegmentsPerSide;
    const per = ZONE_SIDES * S;
    const dx = s.x1 - s.x0;
    const dz = s.z1 - s.z0;
    const w = Math.min(THREE.MathUtils.clamp(Math.max(dx, dz) * FX.zoneBandRatio, FX.zoneBandMin, FX.zoneBandMax), Math.min(dx, dz) * FX.zoneBandMaxShare);
    const a = s.pos.array;
    const world = this.world;
    for (let i = 0; i < per; i++) {
      const side = (i / S) | 0;
      const t = (i % S) / S;
      let ox;
      let oz;
      if (side === 0) { ox = s.x0 + dx * t; oz = s.z0; }
      else if (side === 1) { ox = s.x1; oz = s.z0 + dz * t; }
      else if (side === 2) { ox = s.x1 - dx * t; oz = s.z1; }
      else { ox = s.x0; oz = s.z1 - dz * t; }
      const ix = THREE.MathUtils.clamp(ox, s.x0 + w, s.x1 - w);
      const iz = THREE.MathUtils.clamp(oz, s.z0 + w, s.z1 - w);
      const k = i * 6;
      a[k] = ox; a[k + 1] = (world?.heightAt?.(ox, oz) ?? 0) + FX.zoneLift; a[k + 2] = oz;
      a[k + 3] = ix; a[k + 4] = (world?.heightAt?.(ix, iz) ?? 0) + FX.zoneLift; a[k + 5] = iz;
    }
    s.pos.needsUpdate = true;
  }

  #makeRing() {
    const ring = new THREE.Mesh(this.ringGeometry, this.ringMaterial);
    ring.renderOrder = FX.ringRenderOrder;
    ring.visible = false;
    this.scene.add(ring);
    return ring;
  }

  /** Projects a world point into this.tmp (NDC); true when it is inside the visible area of the window (not behind the camera) */
  #project(x, y, z) {
    const v = this.tmp.set(x, y, z).project(this.camera);
    return v.z < FX.arrowOffscreenZ && Math.abs(v.x) <= 1 && Math.abs(v.y) <= 1;
  }

  /** Puts the arrow at the window edge in the direction of the world point */
  #arrowTo(arrow, x, y, z) {
    const v = this.tmp.set(x, y, z).project(this.camera);
    if (v.z >= FX.arrowOffscreenZ) { v.x = -v.x; v.y = -v.y; } // behind the camera: the opposite side
    const W = window.innerWidth;
    const H = window.innerHeight;
    const s = this.hudScale;
    const m = FX.arrowMarginPx * s;
    const top = m;
    const bottom = H - FX.arrowMarginBottomPx * s;
    const cx = W * HALF;
    const cy = (top + bottom) * HALF;
    const dx = (v.x * HALF + HALF) * W - cx;
    const dy = (HALF - v.y * HALF) * H - cy;
    const hx = Math.max(1, W * HALF - m);
    const hy = Math.max(1, (bottom - top) * HALF);
    const t = Math.min(dx === 0 ? Infinity : hx / Math.abs(dx), dy === 0 ? Infinity : hy / Math.abs(dy));
    const px = cx + dx * (Number.isFinite(t) ? t : 0);
    const py = cy + dy * (Number.isFinite(t) ? t : 0);
    const angle = Math.atan2(dy, dx);
    if (!arrow.on) { arrow.on = true; arrow.el.classList.add('on'); arrow.x = Infinity; }
    if (Math.abs(px - arrow.x) < FX.arrowMovePx && Math.abs(py - arrow.y) < FX.arrowMovePx && Math.abs(angle - arrow.angle) < FX.arrowMovePx / hx) return;
    arrow.x = px; arrow.y = py; arrow.angle = angle;
    arrow.el.style.transform = `translate(${px.toFixed(1)}px, ${py.toFixed(1)}px) rotate(${(angle % TAU).toFixed(3)}rad)`;
  }

  #hideArrow(arrow) {
    if (!arrow.on) return;
    arrow.on = false;
    arrow.el.classList.remove('on');
  }

  #makeDot() {
    const dot = document.createElement('div');
    dot.className = 'tut-mini-dot';
    dot.style.zIndex = String(FX.minimapZIndex);
    return dot;
  }

  /** Rectangle on the minimap (no CSS class rule needed: everything inline, so hud.css stays untouched) */
  #makeZoneEl() {
    const el = document.createElement('div');
    el.className = 'tut-mini-zone';
    const st = el.style;
    st.position = 'absolute';
    st.pointerEvents = 'none';
    st.boxSizing = 'border-box';
    st.borderStyle = 'solid';
    st.borderColor = FX.color;
    st.background = `color-mix(in srgb, ${FX.color} ${FX.zoneMinimapFillPercent}%, transparent)`;
    st.zIndex = String(FX.minimapZIndex);
    st.display = 'none';
    return el;
  }

  /**
   * Minimap dots (one per point) and zone rectangles inside #minimap: placed from canvas.offsetLeft / clientWidth; recomputed on
   * setPoints / setZones, window resize and HUD scale change (never every frame).
   */
  #syncMinimapDom() {
    this.domDirty = false;
    const mm = this.minimap;
    const canvas = mm?.canvas;
    const size = this.world?.map?.size;
    const ok = !!(canvas && size && mm.el);
    const ox = ok ? canvas.offsetLeft : 0;
    const oy = ok ? canvas.offsetTop : 0;
    const cw = ok ? canvas.clientWidth : 0;
    const ch = ok ? canvas.clientHeight : 0;
    const dotPx = Math.max(1, Math.round(FX.minimapDotPx * this.hudScale));
    const borderPx = Math.max(1, Math.round(FX.zoneMinimapBorderPx * this.hudScale));
    for (let i = 0; i < this.dots.length || i < this.pointCount; i++) {
      const on = ok && i < this.pointCount;
      const dot = (this.dots[i] ??= this.#makeDot());
      if (!on) { dot.classList.remove('on'); continue; }
      if (dot.parentElement !== mm.el) mm.el.appendChild(dot);   // the minimap element may have been rebuilt
      const p = this.pointSlots[i];
      dot.style.width = dot.style.height = `${dotPx}px`;
      dot.style.left = `${ox + (p.x / size + HALF) * cw}px`;
      dot.style.top = `${oy + (p.z / size + HALF) * ch}px`;
      dot.classList.add('on');
    }
    for (let i = 0; i < this.zoneSlots.length; i++) {
      const s = this.zoneSlots[i];
      const on = ok && i < this.zoneCount;
      if (!s.el) { if (!on) continue; s.el = this.#makeZoneEl(); }
      const st = s.el.style;
      if (!on) { st.display = 'none'; continue; }
      if (s.el.parentElement !== mm.el) mm.el.appendChild(s.el);
      st.left = `${ox + (s.x0 / size + HALF) * cw}px`;
      st.top = `${oy + (s.z0 / size + HALF) * ch}px`;
      st.width = `${((s.x1 - s.x0) / size) * cw}px`;
      st.height = `${((s.z1 - s.z0) / size) * ch}px`;
      st.borderWidth = `${borderPx}px`;
      st.display = 'block';
    }
  }
}
