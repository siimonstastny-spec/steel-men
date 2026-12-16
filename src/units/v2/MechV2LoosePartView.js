// Steel Men – [OL1-W4] one V2 part drawn on its own in its rest pose, without a mech visual to take a pose from: salvage riding
// on a truck (Vehicle cargo), and a wreck whose mech was not drawn by V2 (a dropped cargo falls from the truck as a new wreck).
// DISPLAY ONLY. The part's simulation object (MechPart.object, an empty node placed from data/mechSim.json) is the frame: the
// V2 reference point of the part (legs: feet on y 0, torso: waist pivot, arm: shoulder pivot – the same points MechHologram
// uses) lies at the object's origin. Joint world = holder.matrixWorld × local (fixed per build, like MechV2AssemblyView).
// Drawn by the scene's MechV2Batcher (shared geometries, one instance per batch).
import * as THREE from 'three';
import { MECH_V2, PROC_ROBOTS, TEAMS, ARMS } from '../../config.js';
import { V2Slot, assignSlotBases, writeSlot } from './MechV2Visual.js';
import { mechV2BatcherFor } from './MechV2Batcher.js';
import { partModel, partAsset } from './MechV2Assets.js';
import { restOf } from './MechV2AssemblyView.js';

const _m = new THREE.Matrix4();
const _ref = new THREE.Vector3();

/** Mech slot a part is drawn for: legs / torso by key, an arm by the data side of its current body (the side it was mounted on) */
export function looseSlotOf(part) {
  if (part.key === 'legs' || part.key === 'torso') return part.key;
  return ARMS.slots.find((s) => ARMS.sides[s].data === part.side) ?? part.key;
}

export class MechV2LoosePartView {
  /**
   * @param {import('../MechPart.js').MechPart} part
   * @param {THREE.Object3D} holder  node whose matrixWorld places the part's frame (part.object, or a display node on it)
   * @param {THREE.Scene} scene
   * @param {*} team  team whose colour the part keeps when it has no paint team of its own
   * @param {string} slot  mech slot of the model (looseSlotOf)
   * @param {string} path  V2 model path
   * @param {object} asset  loaded LOD0 asset of the path
   */
  constructor(part, holder, scene, team, slot, path, asset) {
    this.part = part;
    this.holder = holder;
    this.mech = holder;          // MechV2Batcher reads mech.matrixWorld (distance, culling)
    this.isMechV2LooseView = true;
    this.team = team;
    this.highlighted = false;
    this.darkness = 0;
    this.cloak = 0;
    this.slot = new V2Slot(this, slot, part, path, asset);
    this.slots = { [slot]: this.slot };
    this.slotList = [this.slot];
    const s = asset.scale;
    const ref = slot === 'legs' ? _ref.set(0, asset.minY, 0) : slot === 'torso' ? _ref.copy(asset.pivots.waist) : _ref.copy(asset.joints[0].pivot);
    _m.makeScale(s, s, s).setPosition(-ref.x * s, -ref.y * s, -ref.z * s);
    this.local = restOf(asset).map((R) => new THREE.Matrix4().multiplyMatrices(_m, R));
    this.batcher = null;
    this.lod = -1;
    this.forceLod = -1;
    this.minLod = MECH_V2.wreck.minLod; // MechV2Batcher: nearest level per building quality
    this.shown = false;
    this.layoutDirty = true;
    this.dist2 = 0;
    this.rank = 0;
    this.disposed = false;
    mechV2BatcherFor(scene).add(this);
  }

  /**
   * Drawn while the part's object is in the scene and neither it nor an ancestor is hidden (fog of war: applyWreckFog hides a
   * wreck, FogOfWar a foreign truck carrying the part). A few parents at most (part → truck → scene), no allocation.
   */
  drawable() {
    if (this.disposed) return false;
    for (let o = this.part.object; o; o = o.parent) {
      if (!o.visible) return false;
      if (o.isScene) return true;
    }
    return false;
  }

  assignBases(offset) { return assignSlotBases(this.slotList, offset); }

  /** Render side (batcher, per frame): joints follow the holder; broken / charred = dark like the hulk */
  pose(data) {
    const s = this.slot;
    const H = this.holder.matrixWorld;
    for (let j = 0; j < s.world.length; j++) s.world[j].multiplyMatrices(H, this.local[j]);
    const p = this.part;
    this.darkness = p.charred || !p.alive ? 1 - PROC_ROBOTS.charredFactor : 0;
    writeSlot(s, data, TEAMS[p.paintTeam ?? this.team]?.color, this.highlighted, this.darkness, 0);
  }

  slotLod() { return this.shown ? this.slot.drawnLod : -1; }

  setHighlighted(on) { this.highlighted = on; }

  /** ArmWreck calls it after the wreck moved: nothing to do (the batcher poses on the render side) */
  update() {}

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.batcher?.remove(this);
    this.slot.release();
    if (this.part.procView === this) this.part.procView = null;
  }
}

/**
 * Loose V2 view of a part, or null (no V2 model / its LOD0 is not loaded / no scene): the caller then draws nothing.
 * @param {import('../MechPart.js').MechPart} part
 * @param {THREE.Object3D} holder
 * @param {THREE.Scene} scene
 * @param {*} team
 */
export function createLooseView(part, holder, scene, team) {
  if (!scene) return null;
  const slot = looseSlotOf(part);
  const path = partModel(part, slot, part.stats.race ?? null, true);
  const asset = path ? partAsset(path) : null;
  return asset ? new MechV2LoosePartView(part, holder, scene, team, slot, path, asset) : null;
}
