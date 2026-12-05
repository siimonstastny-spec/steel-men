// Steel Men – utržená ruka ležící na zemi (vrak), kterou lze sebrat – SIT
// Při pádu hraje animaci Amputated*ArmSkeleton (ruka se zaškube a lehne si).
import * as THREE from 'three';
import { bindPart, retargetClip } from '../anim/AnimLibrary.js';
import { WRECK } from '../config.js';
import { createArmWreckView } from './ProcMechVisual.js'; // [proc-robot]
import { applyWreckFog } from './MechPart.js';

const UP = new THREE.Vector3(0, 1, 0);
const _box = new THREE.Box3();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();

/**
 * [UPR2-W4] A part that leaves the game without a wreck (World.rollWreck failed): detached from the scene and the mech and
 * its own per-part material clones (MechPart makes them unique, shared geometries / textures stay) are released.
 */
export function discardPart(part) {
  part.object.removeFromParent();
  part.setHighlighted(false);
  part.mech = null;
  part.slot = null;
  part.wreck = null;
  for (const mesh of part.meshes) {
    for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) if (m?.userData?.unique) m.dispose();
  }
  part.meshes.length = 0; // nothing may pick it any more
}

export class ArmWreck {
  /**
   * @param {import('./MechPart.js').MechPart} part  utržená ruka
   * @param {import('../game/World.js').World} world
   * @param {THREE.Object3D} fromMech  robot, ze kterého ruka upadla
   * @param {object} lib               knihovna animací (AnimLibrary)
   */
  constructor(part, world, fromMech, lib) {
    this.part = part;
    this.object = part.object;
    this.team = fromMech.team; // [P2711-W2] owner of the mech it fell off (fog of war: own / allied wrecks are always shown)
    this.collected = false;
    this.grounded = false;
    this.landed = false;
    this.animDone = !lib;

    const slot = part.slot ?? part.key; // strana, ze které ruka upadla
    part.mech = null;
    part.slot = null;
    part.wreck = this;
    part.setHighlighted(false);

    // Detach z trupu do hlavní scény se zachováním světové pozice (a zrcadlení)
    world.scene.attach(this.object);
    const mirrored = this.object.scale.x < 0;
    // Ponecháme jen natočení robota, polohu „vleže“ určí animace
    this.object.quaternion.setFromAxisAngle(UP, fromMech.rotation.y);

    // Směr odskoku: od středu robota k ruce (vodorovně)
    fromMech.getWorldPosition(_a);
    this.object.getWorldPosition(_b);
    const dir = _b.sub(_a).setY(0);
    // Seeded random direction: where the wreck lands is simulation state (it can be picked up / shot)
    if (dir.lengthSq() < WRECK.minFlingDirection) dir.set(world.rng.next() - 0.5, 0, world.rng.next() - 0.5);
    dir.normalize();
    this.velocity = dir.multiplyScalar(WRECK.flingSpeed).add(new THREE.Vector3(0, WRECK.flingUp, 0));

    // Animace utržené ruky
    this.mixer = new THREE.AnimationMixer(this.object);
    const src = lib?.amputated[slot];
    if (src) {
      const clip = retargetClip(src, bindPart(this.object, slot, lib, mirrored), lib);
      const action = this.mixer.clipAction(clip);
      action.setLoop(THREE.LoopOnce, 1);
      action.clampWhenFinished = true;
      action.play();
      this.mixer.addEventListener('finished', () => { this.animDone = true; });
    } else {
      this.animDone = true;
    }
    // [proc-robot] procedural arm model following the (hidden) GLB arm – display only, null = GLB arm drawn
    this.procView = createArmWreckView(part, fromMech, world.scene);
  }

  /** Lze vrak zadat jako cíl sběru (i když ještě padá) */
  get available() { return !this.collected && !this.destroyed; }

  /** Shape for weapon hits (world bounding box; cached once the wreck lies still) */
  bounds() {
    if (this.landed && this._bounds) return this._bounds;
    this.object.updateMatrixWorld(true);
    this._bounds = this.part.worldBounds(this._bounds);
    return this._bounds;
  }

  update(dt, world) {
    if (this.collected) return;
    applyWreckFog(this, world); // [P2711-W2] not drawn in the fog of war
    if (this.landed) return;
    const obj = this.object;
    this.mixer.update(dt);

    if (!this.grounded) {
      this.velocity.y -= WRECK.gravity * dt;
      obj.position.addScaledVector(this.velocity, dt);
    }

    // Dopad: nejnižší bod modelu nesmí jít pod terén (póza se během animace mění)
    obj.updateMatrixWorld(true);
    _box.setFromObject(obj);
    const ground = world.heightAt(obj.position.x, obj.position.z);
    if (this.grounded || _box.min.y <= ground) {
      obj.position.y += ground - _box.min.y;
      this.grounded = true;
      if (this.animDone) this.landed = true;
    }
    this.procView?.update(); // [proc-robot] visual only
  }

  /** Vrak sebrán – uvolní animace */
  dispose() {
    this.collected = true;
    this.object.visible = true; // [P2711-W2] the arm may have been hidden by the fog (truck cargo, remounted on a mech)
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.object);
    this.procView?.dispose(); // [proc-robot] the GLB arm is drawn again (truck cargo, remounted on a mech)
    this.procView = null;
  }
}
