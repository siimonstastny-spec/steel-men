// Steel Men – [A9-F4a] UI of superweapons and detection:
//   • SuperweaponTargeting – launch targeting (CommandInput.setPlacement-compatible: move / confirm / cancel): a ring of the
//     warning radius follows the cursor on the terrain, left click launches, right click / Esc cancels
//   • SuperweaponWarnings  – warning for everybody (world.superweapons 'warning'): banner with countdown, warning ring on the
//     terrain and a countdown label projected over its centre (pooled; DOM is only written when something changed)
//   • RangeRings           – detection (green) circle of the selected building / unit and of a building being placed
//   • drawStrikeMarks      – pulsing circles of the strikes on the minimap (called by Minimap.#draw)
// [SW1] The circles are the WARNING circle (Superweapons.warningRadius): the strike falls somewhere inside. The smaller
// destruction radius and the real impact point are never shown here (secret until the warhead appears – SuperweaponFx).
// Colours: own / allied / hostile launch (relation of the launching team to the local one).
// Pure view of the simulation: the only thing it sends is the launch command. Every class has dispose().
import * as THREE from 'three';
import { ORDER_BUTTONS, STEALTH } from '../config.js';
import { t } from '../i18n/i18n.js';
import { unitStats } from '../data/Stats.js';
import { isLocal, localTeam } from '../core/LocalPlayer.js';
import { relation } from '../game/Alliances.js';
import { commandBus } from '../game/commands/CommandBus.js';
import { launchCommand } from '../game/commands/superweaponCommands.js';
import { warningRadius } from '../game/Superweapons.js';

// Stylesheet next to this module (no index.html change needed), same way as minimap.css
try {
  const href = new URL('./superweapon.css', import.meta.url).href;
  if (!document.querySelector(`link[href="${href}"]`)) {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    document.head.appendChild(link);
  }
} catch { /* no DOM: the markup still works, just unstyled */ }

/** UI constants of this module (not simulation balance) */
export const SW_UI = {
  ringSegments: 160,         // segments of a ring on the terrain ([SW1] a 90 u circle: 3.5 u each – smooth, follows the hills)
  ringWidth: 0.9,            // world units, ribbon width of a ring
  strikeRingWidth: 2,        // [SW1] ... of a warning / targeting circle (seen from far away)
  ringLift: 0.7,             // world units above the terrain (no z-fighting)
  ringRenderOrder: 5,
  maxStrikeSlots: 8,         // strikes shown at the same time (marker + banner each); one superweapon per team
  targetColor: '#ffd24a',    // launch targeting circle
  targetOpacity: 0.85,
  enemyStrikeColor: '#ff4a3a', // warning circle of a strike launched by an enemy (or neutral) team
  allyStrikeColor: '#5ab8ff',  // [SW1] ... by an ally (superweapon.css .ally)
  ownStrikeColor: '#ffb03a',   // ... by the local team (superweapon.css .own)
  strikeOpacity: 0.8,
  detectionColor: '#9aff6a',
  detectionOpacity: 0.7,
  labelHeightPx: 0,          // extra pixel offset of the countdown label
  minimapLineWidth: 2,
  minimapPulsesPerSec: 1.5,
  minimapMinRadiusPx: 3,
  minimapFillAlpha: 0.18,
  minimapDotPx: 2,           // [SW1] radius of the dot in the centre (the aimed point, not the impact)
};

/** [SW1] Whose strike is it for the local player: 'own' | 'ally' | 'enemy' */
const sideOf = (team) => (isLocal(team) ? 'own' : relation(localTeam(), team) === 'allied' ? 'ally' : 'enemy');
const SIDE_COLOR = { own: SW_UI.ownStrikeColor, ally: SW_UI.allyStrikeColor, enemy: SW_UI.enemyStrikeColor };

const TAU = Math.PI * 2;
const SIN = new Float32Array(SW_UI.ringSegments + 1);
const COS = new Float32Array(SW_UI.ringSegments + 1);
for (let i = 0; i <= SW_UI.ringSegments; i++) { SIN[i] = Math.sin((i / SW_UI.ringSegments) * TAU); COS[i] = Math.cos((i / SW_UI.ringSegments) * TAU); }

const _v = new THREE.Vector3();
const RING_INDEX = (() => {
  const n = SW_UI.ringSegments;
  const index = new Uint16Array(n * 6);
  for (let i = 0; i < n; i++) {
    const a = i * 2;
    index.set([a, a + 1, a + 2, a + 1, a + 3, a + 2], i * 6);
  }
  return index;
})();

const ringMaterial = (color, opacity) => new THREE.MeshBasicMaterial({
  color, transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
});

/** A ring (ribbon) lying on the terrain; set() re-drapes it only when centre or radius changed */
class DrapedRing {
  constructor(scene, material, width = SW_UI.ringWidth) {
    this.scene = scene;
    this.material = material;
    this.width = width;
    const n = SW_UI.ringSegments;
    this.positions = new THREE.BufferAttribute(new Float32Array((n + 1) * 2 * 3), 3);
    this.positions.setUsage(THREE.DynamicDrawUsage);
    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', this.positions);
    this.geometry.setIndex(new THREE.BufferAttribute(RING_INDEX, 1)); // shared index data, never changes
    this.mesh = new THREE.Mesh(this.geometry, material);
    this.mesh.frustumCulled = false; // the positions change: the bounding sphere is not kept up to date
    this.mesh.renderOrder = SW_UI.ringRenderOrder;
    this.mesh.visible = false;
    this.mesh.raycast = () => {}; // never picked
    scene.add(this.mesh);
    this.x = this.z = this.r = NaN;
  }

  /** Shows the ring around (x, z); `world.heightAt` drapes it on the terrain */
  show(world, x, z, radius) {
    this.mesh.visible = true;
    if (x === this.x && z === this.z && radius === this.r) return;
    this.x = x; this.z = z; this.r = radius;
    const half = this.width / 2;
    // [SW1] a big circle often reaches over the map edge: the ground height there is the one at the edge (World.heightAt
    // outside the height field casts a ray per vertex)
    const edge = world.map?.half ?? Infinity;
    const arr = this.positions.array;
    for (let i = 0, o = 0; i <= SW_UI.ringSegments; i++) {
      const c = COS[i];
      const s = SIN[i];
      for (let side = 0; side < 2; side++) {
        const r = radius + (side ? half : -half);
        const px = x + c * r;
        const pz = z + s * r;
        const y = world.heightAt(Math.max(-edge, Math.min(edge, px)), Math.max(-edge, Math.min(edge, pz)));
        arr[o++] = px; arr[o++] = y + SW_UI.ringLift; arr[o++] = pz;
      }
    }
    this.positions.needsUpdate = true;
  }

  hide() { this.mesh.visible = false; }

  dispose() {
    this.scene.remove(this.mesh);
    this.geometry.dispose();
    this.scene = this.mesh = this.geometry = this.positions = this.material = null;
  }
}

// ---------- launch targeting ----------

/**
 * Targeting mode after the "Launch" button / key. Plugs into CommandInput.setPlacement (move / confirm / cancel); the left click
 * submits the launch command, the right click and Esc cancel (CommandInput calls cancel()).
 */
export class SuperweaponTargeting {
  /** @param {{world:object, input:object, building:object, team:number}} deps */
  constructor({ world, input, building, team }) {
    this.world = world;
    this.input = input;
    this.building = building;
    this.team = team;
    this.radius = warningRadius(building.stats?.superweapon); // [SW1] the circle everybody will see
    this.material = ringMaterial(SW_UI.targetColor, SW_UI.targetOpacity);
    this.ring = new DrapedRing(world.scene, this.material, SW_UI.strikeRingWidth);
    this.done = false;
    input.dom.style.cursor = ORDER_BUTTONS.pendingCursor;
  }

  move(point) {
    if (this.done) return;
    if (!point) this.ring.hide();
    else this.ring.show(this.world, point.x, point.z, this.radius);
  }

  confirm(point) {
    if (this.done) return;
    if (point && this.world.superweapons?.canLaunch(this.building)) {
      commandBus.submit(launchCommand(this.team, this.building, point.x, point.z));
    }
    this.cancel();
  }

  cancel() {
    if (this.done) return;
    this.done = true;
    if (this.input.placement === this) this.input.placement = null;
    this.input.dom.style.cursor = '';
    this.ring.dispose();
    this.material.dispose();
    this.world = this.input = this.building = this.ring = this.material = null;
  }
}

// ---------- warning for everybody ----------

export class SuperweaponWarnings {
  /** @param {{world:object, camera:THREE.Camera, dom:HTMLElement}} deps  dom = the render canvas (label projection) */
  constructor({ world, camera, dom }) {
    this.world = world;
    this.camera = camera;
    this.dom = dom;
    this.root = document.createElement('div');
    this.root.className = 'sw-warn';
    this.banners = document.createElement('div');
    this.banners.className = 'sw-warn-banners';
    this.labels = document.createElement('div');
    this.labels.className = 'sw-warn-labels';
    this.root.append(this.banners, this.labels);
    document.body.appendChild(this.root);
    this.materials = {
      own: ringMaterial(SW_UI.ownStrikeColor, SW_UI.strikeOpacity),
      ally: ringMaterial(SW_UI.allyStrikeColor, SW_UI.strikeOpacity),
      enemy: ringMaterial(SW_UI.enemyStrikeColor, SW_UI.strikeOpacity),
    };
    this.slots = [];
    for (let i = 0; i < SW_UI.maxStrikeSlots; i++) {
      const banner = document.createElement('div');
      banner.className = 'sw-warn-banner';
      banner.hidden = true;
      const label = document.createElement('div');
      label.className = 'sw-warn-label';
      label.hidden = true;
      this.banners.appendChild(banner);
      this.labels.appendChild(label);
      const ring = new DrapedRing(world.scene, this.materials.enemy, SW_UI.strikeRingWidth);
      this.slots.push({ banner, label, ring, id: -1, seconds: -1, y: 0, name: '', px: NaN, py: NaN });
    }
    this.rect = null; // canvas rectangle, read again with every new strike and every second of a countdown
    this.dirty = true;
    this.off = world.superweapons.on('warning', () => { this.dirty = true; }); // a new strike: every slot is set again (ids start over in a new match)
  }

  /** Call every frame (UI only) */
  update() {
    if (!this.root) return;
    const sw = this.world.superweapons;
    const strikes = sw.activeStrikes();
    if (strikes.length && (this.dirty || !this.rect)) this.rect = this.dom.getBoundingClientRect();
    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i];
      const strike = strikes[i];
      if (!strike) { if (slot.id !== -1) this.#release(slot); continue; }
      if (this.dirty || strike.id !== slot.id) this.#assign(slot, strike);
      const seconds = Math.ceil(sw.timeLeft(strike));
      if (seconds !== slot.seconds) {
        slot.seconds = seconds;
        slot.banner.textContent = t('superweapon.warning', { name: slot.name, s: seconds });
        slot.label.textContent = String(seconds);
        this.rect = this.dom.getBoundingClientRect();
      }
      _v.set(strike.x, slot.y, strike.z).project(this.camera);
      const behind = _v.z > 1 || _v.z < -1;
      if (slot.label.hidden !== behind) slot.label.hidden = behind;
      if (behind) continue;
      const rect = this.rect;
      const x = Math.round(rect.left + ((_v.x + 1) / 2) * rect.width);
      const y = Math.round(rect.top + ((1 - _v.y) / 2) * rect.height + SW_UI.labelHeightPx);
      if (x === slot.px && y === slot.py) continue; // the camera stands still: no string, no style write
      slot.px = x; slot.py = y;
      slot.label.style.transform = `translate(${x}px, ${y}px) translate(-50%, -50%)`;
    }
    this.dirty = false;
  }

  #assign(slot, strike) {
    const side = sideOf(strike.team);
    slot.id = strike.id;
    slot.seconds = -1;
    slot.name = t(`structure.${strike.kind}`);
    slot.y = this.world.heightAt(strike.x, strike.z);
    slot.ring.mesh.material = this.materials[side];
    slot.ring.show(this.world, strike.x, strike.z, strike.radius);
    for (const el of [slot.banner, slot.label]) {
      el.classList.toggle('own', side === 'own');
      el.classList.toggle('ally', side === 'ally');
    }
    slot.banner.hidden = false;
  }

  #release(slot) {
    slot.id = -1;
    slot.seconds = -1;
    slot.ring.x = NaN; // another map may lie under the same circle next time: drape it again
    slot.ring.hide();
    slot.banner.hidden = true;
    slot.label.hidden = true;
  }

  dispose() {
    this.off?.();
    for (const slot of this.slots) slot.ring.dispose();
    for (const side in this.materials) this.materials[side].dispose();
    this.root?.remove();
    this.slots.length = 0;
    this.root = this.banners = this.labels = this.world = this.camera = this.dom = this.off = this.materials = this.rect = null;
  }
}

// ---------- detection circles ----------

const RING_INFO = new Map(); // `${id}:${race}` -> detection radius of a building type (placement preview)

function typeDetection(id, race) {
  const key = `${id}:${race}`;
  let detection = RING_INFO.get(key);
  if (detection === undefined) {
    const s = unitStats('structures', id, race) ?? {};
    detection = s[STEALTH.designationStat] ?? 0;
    for (const a of s.abilities ?? []) if (a.type === STEALTH.detectionType && a.radius > detection) detection = a.radius;
    RING_INFO.set(key, detection);
  }
  return detection;
}

export class RangeRings {
  /** @param {{scene:THREE.Scene, world:object, input:object, buildMenu?:object}} deps */
  constructor({ scene, world, input, buildMenu = null }) {
    this.world = world;
    this.input = input;
    this.buildMenu = buildMenu;
    this.detectionMaterial = ringMaterial(SW_UI.detectionColor, SW_UI.detectionOpacity);
    this.detection = new DrapedRing(scene, this.detectionMaterial);
  }

  /** Call every frame (UI only) */
  update() {
    if (!this.world) return;
    let x = 0;
    let z = 0;
    let detection = 0;
    const ghost = this.buildMenu?.placing?.ghost;
    if (ghost?.point && ghost.fp && ghost.id) { // building being placed: circle at the cursor
      x = ghost.point.x; z = ghost.point.z;
      detection = typeDetection(ghost.id, ghost.race);
    } else {
      const sel = this.input?.selection;
      const u = sel?.length === 1 ? sel[0] : null;
      if (u && !u.destroyed && !u.removed && !u.inside) {
        x = u.position.x; z = u.position.z;
        detection = this.world.stealth?.detectionRadius(u) ?? 0;
      }
    }
    if (detection > 0) this.detection.show(this.world, x, z, detection);
    else this.detection.hide();
  }

  dispose() {
    this.detection.dispose();
    this.detectionMaterial.dispose();
    this.world = this.input = this.buildMenu = this.detection = null;
  }
}

// ---------- minimap ----------

/**
 * Called by Minimap.#draw: for every strike on the way its warning circle (true size) with a dot in the centre and a pulse.
 * [SW1] The pulse runs from the circle inwards: outwards it looked like a zone twice the size. `time` in seconds.
 */
export function drawStrikeMarks(ctx, mapSize, world, time) {
  const strikes = world.superweapons?.activeStrikes();
  if (!strikes?.length) return;
  const size = world.map.size;
  const phase = (time * SW_UI.minimapPulsesPerSec) % 1;
  ctx.save();
  ctx.lineWidth = SW_UI.minimapLineWidth;
  for (let i = 0; i < strikes.length; i++) {
    const s = strikes[i];
    const x = (s.x / size + 0.5) * mapSize;
    const y = (s.z / size + 0.5) * mapSize;
    const r = Math.max(SW_UI.minimapMinRadiusPx, (s.radius / size) * mapSize);
    const color = SIDE_COLOR[sideOf(s.team)];
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.globalAlpha = SW_UI.minimapFillAlpha;
    ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill();
    ctx.globalAlpha = 1;
    ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.stroke();
    ctx.globalAlpha = 1 - phase;
    ctx.beginPath(); ctx.arc(x, y, r * (1 - phase), 0, TAU); ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.beginPath(); ctx.arc(x, y, SW_UI.minimapDotPx, 0, TAU); ctx.fill();
  }
  ctx.restore();
}
