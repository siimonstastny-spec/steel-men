// Steel Men – [ASM-V2] real V2 parts of a mech being assembled in an assembly bay (docs/notes/assembly-build-v2.md).
// DISPLAY ONLY. MechHologram owns it: the parts already built stand here as the real robot (team paint, PBR, shadows,
// LOD by MechV2Batcher / GRAPHICS building quality), the rest stays hologram. Rest pose = the same joint rest transforms
// the hologram's static geometry uses (MechHologram.staticGeometry), so a part turning real does not move.
// Joint world = holder.matrixWorld × local, local = T(anchor − ref·s) × S(s) × rest[joint], fixed per build.
import * as THREE from 'three';
import { TEAMS, MECH_V2 } from '../../config.js';
import { V2Slot, assignSlotBases, writeSlot } from './MechV2Visual.js';
import { mechV2BatcherFor } from './MechV2Batcher.js';

const NO_PART = Object.freeze({}); // V2Slot.part: no MechPart behind an assembly part

/** Rest transform (file frame) of every joint of an asset – shared, as in the hologram's static geometry */
const restCache = new WeakMap(); // asset -> Matrix4[]
export function restOf(asset) { // [OL1-W4] also read by MechV2LoosePartView
  let rest = restCache.get(asset);
  if (!rest) {
    rest = asset.joints.map((j) => (j.frame ? j.frame.clone().invert() : new THREE.Matrix4().makeTranslation(j.pivot.x, j.pivot.y, j.pivot.z)));
    restCache.set(asset, rest);
  }
  return rest;
}

const _m = new THREE.Matrix4();

export class MechV2AssemblyView {
  /**
   * @param {THREE.Object3D} holder  object the parts stand on (the MechHologram group: position, rotation, visibility)
   * @param {THREE.Scene} scene
   */
  constructor(holder, scene) {
    this.holder = holder;
    this.mech = holder;          // MechV2Batcher reads mech.matrixWorld (distance, culling)
    this.isMechV2AssemblyView = true;
    this.team = null;            // paint team (MechHologram.owner)
    this.highlighted = false;
    this.darkness = 0;
    this.cloak = 0;
    this.slots = {};
    this.slotList = [];
    this.local = [];             // per slot: Matrix4[] joint offsets from the holder
    this.batcher = null;
    this.lod = -1;
    this.forceLod = -1;
    this.minLod = null;
    this.shown = false;
    this.layoutDirty = true;
    this.dist2 = 0;
    this.rank = 0;
    this.disposed = false;
    mechV2BatcherFor(scene).add(this);
  }

  /**
   * Replaces the drawn parts (build time only – allocates). @param {Array} parts  [{ slot, path, asset, anchor, ref }]
   * (slot = any key unique in the list, [CHASSIS] the skeleton of a slot has its own):
   * the part's reference point `ref` (file frame) lies at `anchor` (holder frame), as MechHologram's v2Mesh places it.
   */
  setParts(parts) {
    const old = this.slotList;
    this.slots = {};
    this.slotList = [];
    this.local = [];
    for (const p of parts) {
      const a = p.asset;
      const s = new V2Slot(this, p.slot, NO_PART, p.path, a);
      const sc = a.scale;
      _m.makeScale(sc, sc, sc).setPosition(p.anchor.x - p.ref.x * sc, p.anchor.y - p.ref.y * sc, p.anchor.z - p.ref.z * sc);
      this.local.push(restOf(a).map((R) => new THREE.Matrix4().multiplyMatrices(_m, R)));
      this.slots[p.slot] = s;
      this.slotList.push(s);
    }
    for (const s of old) s.release();
    this.shown = false;
    this.layoutDirty = true;
  }

  /**
   * [CHASSIS] Cuts the slot's drawing at a height of the holder frame: keep 1 = what is below it (part growing in), -1 = what is
   * above it (skeleton going away), 0 = whole. Called per frame, no allocation.
   */
  setCut(slot, y, keep) {
    const s = this.slots[slot];
    if (!s) return;
    const e = this.holder.matrixWorld.elements;
    const v = keep === 0 ? 0 : keep * (e[13] + y * e[5] + MECH_V2.reveal.bias);
    if ((v !== 0) !== (s.reveal !== 0)) this.layoutDirty = true; // other material variant
    s.reveal = v;
  }

  /** Drawn while the hologram group is shown in a scene and some part is real */
  drawable() {
    const h = this.holder;
    return !this.disposed && this.slotList.length > 0 && h.visible && h.parent !== null;
  }

  assignBases(offset) { return assignSlotBases(this.slotList, offset); }

  /** Render side (batcher, per frame): joints follow the holder, team paint of the bay's owner */
  pose(data) {
    const H = this.holder.matrixWorld;
    const color = TEAMS[this.holder.owner ?? this.team]?.color; // MechHologram.owner (bay may change hands)
    for (let i = 0; i < this.slotList.length; i++) {
      const s = this.slotList[i];
      const local = this.local[i];
      for (let j = 0; j < s.world.length; j++) s.world[j].multiplyMatrices(H, local[j]);
      writeSlot(s, data, color, false, 0, 0);
    }
  }

  slotLod(slot) { return this.shown ? this.slots[slot]?.drawnLod ?? -1 : -1; }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.batcher?.remove(this);
    for (const s of this.slotList) s.release();
    this.slots = {};
    this.slotList = [];
    this.local = [];
  }
}
