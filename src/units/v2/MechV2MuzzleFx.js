// Steel Men – [OL1-W4] muzzle flashes of a V2 mech (replaces the old procedural/robots/GlbAttackFx.js, same look and timing;
// constants: MECH_MUZZLE_FX in config.js). DISPLAY ONLY: never writes a transform of the mech, never calls updateMatrixWorld /
// getWorldPosition on it. Used at the minimal effect density only (weaponFxTier() 'simple'): the denser tier draws the flash
// models in Effects at the projectile start. The simulation's projectile start (MechPart.muzzlePoint) never reads anything here.
// The flashes live in their own group in the scene (not under the mech), so Box3 / picking / highlight / traversals of the mech
// never see them. Visual only: time comes from update(dt); update allocates nothing (pool + slots built once); dispose()
// releases the group and the shared geometry / materials (ModularMech.attackFx, disposed by World when the mech is removed).
import * as THREE from 'three';
import { MECH_MUZZLE_FX as F, SHOT_ORIGIN_V2 } from '../../config.js';
import { weaponFxTier } from '../../core/Graphics.js';

// ---- shared GPU data (module level, ref-counted by the mechs using it)
let sharedGeo = null;
let geoRefs = 0;
const sharedMats = new Map();   // colour hex -> { mat, refs }

function acquireGeo() {
  if (!sharedGeo) {
    // cone along +Z, base at the muzzle (radius 1, length 1 – scaled per kind)
    sharedGeo = new THREE.ConeGeometry(1, 1, F.coneSegments, 1, true);
    sharedGeo.rotateX(Math.PI / 2);
    sharedGeo.translate(0, 0, 0.5);
  }
  geoRefs++;
  return sharedGeo;
}

function releaseGeo() {
  if (--geoRefs > 0 || !sharedGeo) return;
  sharedGeo.dispose();
  sharedGeo = null;
}

function acquireMat(hex) {
  let e = sharedMats.get(hex);
  if (!e) {
    const mat = new THREE.MeshBasicMaterial({
      color: hex, transparent: true, opacity: F.opacity, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false,
    });
    e = { mat, refs: 0 };
    sharedMats.set(hex, e);
  }
  e.refs++;
  return e.mat;
}

function releaseMat(hex) {
  const e = sharedMats.get(hex);
  if (!e || --e.refs > 0) return;
  e.mat.dispose();
  sharedMats.delete(hex);
}

const NO_RAYCAST = () => {};   // flashes are never picked
const _c = new THREE.Color();

/** Kind of a weapon (MECH_MUZZLE_FX.kinds key) or null (melee: nothing to add) */
export function muzzleFxKind(stats) {
  if (!stats || stats.class === 'melee') return null;
  return F.byShape[stats.projectileShape] ?? F.byClass[stats.class] ?? (stats.projectileColor ? 'beam' : 'gun');
}

export class MechV2MuzzleFx {
  /** @param {THREE.Object3D} mech  ModularMech – only read (position, rotation, scale, parent, procModel, parts) */
  constructor(mech) {
    this.mech = mech;
    this.group = null;         // own scene group of the flashes (built on the first shot)
    this.flashes = null;       // pool
    this.attacks = [];
    for (let i = 0; i < F.maxAttacks; i++) {
      this.attacks.push({ active: false, part: null, cfg: null, time: 0, next: 0, interval: 0, left: 0, index: 0, hex: 0 });
    }
    this.disposed = false;
  }

  /**
   * One weapon attack (ModularMech.#fireWeapon).
   * @param {object} part   MechPart of the weapon
   * @param {object} stats  weapon stats (class, projectileShape, projectileColor)
   * @param {number} duration  attackTime (s)
   * @param {number} [shots]   burst
   * @returns {boolean} a flash sequence started
   */
  attack(part, stats, duration, shots = 1) {
    if (this.disposed) return false;
    this.mech.procModel?.partAttack?.(part, stats, duration, shots); // [NM3-W1] moving nodes of the weapon (every density)
    if (weaponFxTier() === 'glb') return false;                // [FX1-W2] the GLB muzzle flash is drawn by Effects at the projectile start
    const kind = muzzleFxKind(stats);
    const cfg = kind ? F.kinds[kind] : null;
    if (!cfg || part.key === 'legs') return false;
    let e = null;
    for (let i = 0; i < this.attacks.length; i++) {
      const a = this.attacks[i];
      if (a.active && a.part === part) { e = a; break; }
      if (!a.active && !e) e = a;
    }
    if (!e) return false;
    const n = Math.max(1, shots | 0);
    e.active = true; e.part = part; e.cfg = cfg; e.time = 0;
    e.next = duration * cfg.lead; e.interval = (duration * cfg.share) / n; e.left = n; e.index = 0;
    e.hex = _c.set(stats.projectileColor ?? cfg.color).getHex();
    return true;
  }

  /** Call every step (the order against the animator does not matter – nothing is written to the mech) */
  update(dt) {
    if (this.disposed) return;
    for (let i = 0; i < this.attacks.length; i++) {
      const e = this.attacks[i];
      if (!e.active) continue;
      if (e.part.mech !== this.mech || !e.part.alive) { e.active = false; e.part = null; continue; }   // arm lost / part dead
      e.time += dt;
      if (e.time >= e.next) {
        this.#flash(e);
        e.left--;
        e.next += e.interval;
        if (e.left <= 0) { e.active = false; e.part = null; }
      }
    }
    if (!this.flashes) return;
    const k = 1 / F.flashTime;
    const m = this.mech;
    for (let i = 0; i < this.flashes.length; i++) {
      const f = this.flashes[i];
      if (f.timer <= 0) continue;
      f.timer -= dt;
      if (f.timer <= 0) { f.timer = 0; f.mesh.visible = false; continue; }
      const s = f.timer * k * m.scale.x;   // shrinks to nothing
      f.mesh.rotation.y = m.rotation.y;
      f.mesh.scale.set(f.radius * s, f.radius * s, f.length * s);
    }
  }

  #flash(e) {
    const scene = this.mech.parent;
    if (!scene) return;
    if (!this.flashes) {
      const geo = acquireGeo();
      this.group = new THREE.Group();
      this.group.name = 'muzzleFx';
      this.flashes = [];
      for (let i = 0; i < F.maxFlashes; i++) {
        const mesh = new THREE.Mesh(geo, null);
        mesh.visible = false;
        mesh.frustumCulled = false;
        mesh.raycast = NO_RAYCAST;
        this.group.add(mesh);
        this.flashes.push({ mesh, timer: 0, radius: 1, length: 1, hex: undefined });
      }
    }
    if (this.group.parent !== scene) scene.add(this.group);
    let f = null;
    for (let i = 0; i < this.flashes.length; i++) if (this.flashes[i].timer <= 0) { f = this.flashes[i]; break; }
    f ??= this.flashes[0];   // all busy: the first slot is reused
    if (f.hex !== e.hex) {   // shared material per colour, ref-counted
      if (f.hex !== undefined) releaseMat(f.hex);
      f.mesh.material = acquireMat(e.hex);
      f.hex = e.hex;
    }
    // world position once per shot (a flash lasts a few hundredths of a second, the drift is negligible): the launch socket of
    // the drawn V2 part (last drawn pose, SHOT_ORIGIN_V2), else the simulated muzzle of the part (data body, rest pose)
    const v2 = this.mech.procModel?.isMechV2 && SHOT_ORIGIN_V2.enabled ? this.mech.procModel : null;
    if (!v2 || !v2.muzzleWorld(e.part, e.index, f.mesh.position)) e.part.muzzlePoint(e.index, f.mesh.position);
    e.index++;
    f.radius = e.cfg.radius; f.length = e.cfg.length;
    f.timer = F.flashTime;
    f.mesh.visible = true;
  }

  /** Removes the flashes and releases the shared geometry / materials (the mech is never touched) */
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    for (const e of this.attacks) { e.active = false; e.part = null; }
    if (!this.flashes) return;
    this.group.removeFromParent();
    for (const f of this.flashes) if (f.hex !== undefined) releaseMat(f.hex);
    this.flashes = null;
    this.group = null;
    releaseGeo();
  }
}
