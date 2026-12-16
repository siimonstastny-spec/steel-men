// Steel Men – V2 display of a ModularMech (class ProcMechVisual; the procedural robot branch is gone). DISPLAY ONLY.
// [OL1-W3] The simulation body has no meshes (MechPart.object = empty nodes from data/mechSim.json). [OL1-W4] This wrapper
// hosts the one visual a mech has, MechV2Visual (mech.procModel): it loads the LOD0 of the mounted parts' V2 models, builds
// the visual and keeps it in step with the part combination. A part without a V2 model is not drawn (one console warning,
// MechV2Assets.partModel); with no catalog / no V2 nothing is drawn. Nothing here is read by the simulation.
// Wreck views (torn-off arm, thrown-off legs / torso): the V2 part with the mech's last pose, or a loose V2 view in its rest pose.
import { TEAMS, RACE, PROC_ROBOTS } from '../config.js';
import { MechV2Visual } from './v2/MechV2Visual.js';
import { mechV2On, prepareMechV2 } from './v2/MechV2Assets.js';
import { MechV2PartView } from './v2/MechV2PartView.js'; // [V2R-W2b] V2 arm / legs / torso wrecks
import { createLooseView } from './v2/MechV2LoosePartView.js'; // [OL1-W4] wreck of a mech that had no V2 visual

const SLOTS = ['legs', 'torso', 'leftArm', 'rightArm'];
const KIND = { legs: 'legs', torso: 'torso', leftArm: 'arm', rightArm: 'arm' };

// [BUGV2-1] Display only: an arm is drawn only while its torso is on the mech. When a destroyed mech throws its torso
// off (SalvageWreck), arms that stayed on the hulk (simulation parts) must not hang on the torso wreck or in the air.
function slotShown(mech, slot) {
  return !!mech.parts[slot] && (KIND[slot] !== 'arm' || !!mech.parts.torso);
}

export class ProcMechVisual {
  /** @param {import('./ModularMech.js').ModularMech} mech */
  constructor(mech) {
    this.mech = mech;
    this.charred = false;
    this.v2 = null;          // current MechV2Visual (also mech.procModel) or null = nothing drawn
    this.v2On = mechV2On();  // switch state of the last sync (pollSwitch)
    this.readySig = '';      // part combination whose V2 models are loaded (or have none / failed)
    this.v2Loading = '';     // part combination whose V2 models are loading now
  }

  /** Called every step: the console switch window.steelMen.mechV2 takes effect at once (display only) */
  pollSwitch() {
    if (mechV2On() !== this.v2On) this.sync();
  }

  /**
   * Re-evaluates the display after any part change (lost / mounted / swapped part, destruction): loads the V2 models of
   * the mounted parts, then builds / rebuilds the V2 visual of the current combination. A hulk keeps its visual.
   */
  sync() {
    const m = this.mech;
    this.v2On = mechV2On();
    if (!this.v2On || (m.destroyed && !this.v2)) {
      if (this.v2) this.#dropV2();
      return;
    }
    if (!m.destroyed) {
      const sig = this.#signature();
      if (sig !== this.readySig) {
        const job = prepareMechV2(m); // null = every V2 model of the mounted parts is loaded (or has none / failed)
        if (job) {
          if (this.v2Loading !== sig) {
            this.v2Loading = sig;
            job.then(() => {
              if (this.v2Loading !== sig) return; // the combination changed meanwhile: its own load decides
              this.v2Loading = '';
              this.readySig = sig;
              if (!m.removed && m.procVisual === this && this.#signature() === sig) this.sync();
            });
          }
          if (this.v2) this.#dropV2(); // the old parts are gone; the new ones are not loaded yet
          return;
        }
        this.readySig = sig;
        this.v2Loading = '';
      }
    }
    if (!this.v2) {
      this.v2 = new MechV2Visual(m, m.race ?? RACE, TEAMS[m.paintTeam ?? m.team]?.color);
      this.v2.setHighlighted(!!m.highlighted);
      m.procModel = this.v2;
    }
    if (!m.destroyed) this.v2.rebuild();
    for (const slot of SLOTS) this.v2.setPartVisible(slot, slotShown(m, slot));
    if (this.charred) this.#darken();
  }

  /** Destroyed mech: the whole robot goes dark in every LOD */
  setCharred(on) {
    this.charred = on;
    this.sync();
    this.#darken();
  }

  /** Every simulation step: the visual joins the scene's batcher, the shield cover advances ([V2R-W2b] dt = step) */
  tick(dt = 0) {
    this.v2?.tick(dt);
  }

  /** Releases the visual (mech removed from the world) */
  dispose() {
    if (this.v2) this.#dropV2();
    this.v2Loading = '';
  }

  // Part combination (the parts' objects): what the loaded models and the visual belong to
  #signature() {
    const parts = this.mech.parts;
    let sig = '';
    for (let i = 0; i < SLOTS.length; i++) sig += `${parts[SLOTS[i]]?.object.uuid ?? '-'}|`;
    return sig;
  }

  #dropV2() {
    const v2 = this.v2;
    this.v2 = null;
    v2.dispose();
    if (this.mech.procModel === v2) this.mech.procModel = null;
  }

  // Charred = darkness 1 − charredFactor (paint colour × charredFactor, glow off)
  #darken() {
    this.v2?.setDarkness(this.charred ? 1 - PROC_ROBOTS.charredFactor : 0);
  }
}

/**
 * V2 view of a torn-off arm (ArmWreck): the arm falls as the V2 part the mech drew (its pose of this moment, rigid on the
 * wreck's look node); a mech without a V2 visual (a truck dropping its cargo) gives the part in its rest pose. null = nothing
 * is drawn (no V2 model of the part is loaded).
 * @param {import('./MechPart.js').MechPart} part
 * @param {THREE.Object3D} fromMech
 * @param {THREE.Scene} scene
 */
export function createArmWreckView(part, fromMech, scene) {
  const anchor = part.object.userData.lookNode ?? part.object;
  const v2 = fromMech.procVisual?.v2 ?? null;
  return (v2 && createV2WreckView(v2, part, fromMech, scene, anchor)) || createLoose(part, fromMech, scene, anchor);
}

/**
 * V2 view of legs / torso thrown off a destroyed mech (SalvageWreck): the part with the mech's last pose (static, rigid on
 * the part root); null = nothing is drawn.
 * @param {import('./MechPart.js').MechPart} part
 * @param {THREE.Object3D} fromMech
 * @param {THREE.Scene} scene
 */
export function createSalvageWreckView(part, fromMech, scene) {
  const v2 = fromMech.procVisual?.v2 ?? null;
  return (v2 && createV2WreckView(v2, part, fromMech, scene, part.object)) || createLoose(part, fromMech, scene, part.object);
}

// Loose V2 view (rest pose) as part.procView of a wreck: null when the part has no loaded V2 model
function createLoose(part, fromMech, scene, anchor) {
  try {
    const view = createLooseView(part, anchor, scene, fromMech.paintTeam ?? fromMech.team);
    if (!view) return null;
    part.procView = view;
    return view;
  } catch (err) {
    warnWreck(err);
    return null;
  }
}

/**
 * [V2R-W2b] V2 wreck of a part that the mech's V2 visual drew: takes over the slot's pose of this moment (the rig is read,
 * nothing written) and follows `anchor` rigidly. null = the visual has no slot for the part.
 */
function createV2WreckView(v2, part, fromMech, scene, anchor) {
  // [V2R-W5] runs inside a simulation step: a display error must not interrupt it (nothing is drawn instead)
  try {
    const source = v2.slotOfPart(part);
    if (!source) return null;
    v2.poseJoints(); // the pose as the mech stands now (the batcher poses only on the render side)
    const view = new MechV2PartView(source, anchor, scene, fromMech.paintTeam ?? fromMech.team);
    return new V2WreckView(part, view);
  } catch (err) {
    warnWreck(err);
    return null;
  }
}

let wreckWarned = false;
function warnWreck(err) {
  if (wreckWarned) return;
  wreckWarned = true;
  console.warn('[MechV2] wreck view', err);
}

/** [V2R-W2b] part.procView of a V2 wreck: the V2 part with the last pose of the mech */
class V2WreckView {
  constructor(part, view) {
    this.part = part;
    this.view = view;
    part.procView = this;
  }

  update() {}

  setHighlighted(on) { this.view.setHighlighted(on); }

  /** Wreck collected / destroyed / sunk: the V2 part goes */
  dispose() {
    this.view.dispose();
    if (this.part.procView === this) this.part.procView = null;
  }
}
