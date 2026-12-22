// Steel Men – [V2R-W2b] one V2 part drawn on its own: a torn-off arm (ArmWreck) or thrown-off legs / torso (SalvageWreck)
// of a mech that was drawn by V2 (docs/notes/v2r-w2b.md). DISPLAY ONLY.
// [OL1-W3/W4] The simulation part (MechPart: data body, no meshes) does the wreck flight, landing, bounds; picking is its
// invisible pick box (PickProxy.js). The V2 part takes over the joint matrices the mech's V2 pose had when it came off, as
// fixed offsets from an anchor node of the part (arm: the ArmWreck `look` node that tips it over; legs / torso: the part
// root) – rigid, pistons in their last pose; no fall clip. Drawn by the scene's MechV2Batcher like a robot (shared
// geometries, one instance per batch); LOD by distance with a nearest level per building quality (MECH_V2.wreck.minLod).
import * as THREE from 'three';
import { MECH_V2, PROC_ROBOTS, TEAMS } from '../../config.js';
import { V2Slot, assignSlotBases, writeSlot } from './MechV2Visual.js';
import { mechV2BatcherFor } from './MechV2Batcher.js';

const _inv = new THREE.Matrix4();

export class MechV2PartView {
  /**
   * @param {object} source  V2Slot of the mech's visual that drew the part (its world matrices = the last pose)
   * @param {THREE.Object3D} anchor  stand-in node the part follows (its matrixWorld is current)
   * @param {THREE.Scene} scene
   * @param {*} team  team whose colour the part keeps (the mech's paint team)
   */
  constructor(source, anchor, scene, team) {
    const part = source.part;
    this.part = part;
    this.anchor = anchor;
    this.mech = anchor;          // MechV2Batcher reads mech.matrixWorld (distance, culling)
    this.isMechV2PartView = true;
    this.team = team;
    this.highlighted = false;
    this.darkness = 0;
    this.cloak = 0;
    this.slot = new V2Slot(this, source.slot, part, source.path, source.asset);
    this.slots = { [source.slot]: this.slot };
    this.slotList = [this.slot];
    // fixed offsets: joint = anchor × local (anchor.matrixWorld as of the source pose – both read before the fall moved it)
    _inv.copy(anchor.matrixWorld).invert();
    this.local = source.world.map((J) => new THREE.Matrix4().multiplyMatrices(_inv, J));
    // [NM3-W1] loose nodes (barrels, whip, drones in the air …) go back to their rest place on the part; parents come first
    source.asset.joints.forEach((jt, j) => { if (jt.seg === 'loose') this.local[j].multiplyMatrices(this.local[jt.parent], jt.local); });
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

  /** Drawn while the stand-in object is in the scene and not hidden (fog of war: applyWreckFog sets its visible) */
  drawable() {
    const o = this.part.object;
    return !this.disposed && o.visible && o.parent !== null;
  }

  assignBases(offset) { return assignSlotBases(this.slotList, offset); }

  /** Render side: joints follow the anchor; broken / charred = dark like the hulk */
  pose(data) {
    const s = this.slot;
    const A = this.anchor.matrixWorld;
    for (let j = 0; j < s.world.length; j++) s.world[j].multiplyMatrices(A, this.local[j]);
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
  }
}
