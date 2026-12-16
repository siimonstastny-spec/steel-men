// Steel Men – [OL1-W4] invisible pick boxes of the mech parts. The simulation body has no meshes (MechPart.object = empty
// nodes from data/mechSim.json), so clicking a mech or one of its parts raycasts one box per part: a child of the part's
// object (it follows the part through mounting, movement and wreck flight), sized from the part's data box (MechPart.restBox).
// One shared unit-cube geometry and one shared invisible material for every part of every mech (the Raycaster ignores
// `visible`; the renderer draws nothing). The box is `part.meshes[0]` (World.pickables, ModularMech.pickables,
// CommandInput.findMechPart read part.meshes; the hit object's parents lead to part.object.userData.mechPart).
// Display / UI only: nothing here is read by the simulation.
import * as THREE from 'three';
import { MECH_PICK } from '../config.js';

const GEOMETRY = new THREE.BoxGeometry(1, 1, 1);
const MATERIAL = new THREE.MeshBasicMaterial({ visible: false, side: THREE.DoubleSide });
const MIN_SIZE = 1e-3;
const _size = new THREE.Vector3();

/**
 * Creates the part's pick box, or re-fits it to the part's current data box (an arm moved to the other side takes that side's
 * box). Idempotent; allocates only when the box is created.
 * @param {import('./MechPart.js').MechPart} part
 */
export function syncPickProxy(part) {
  let mesh = part.meshes[0];
  if (!mesh) {
    mesh = new THREE.Mesh(GEOMETRY, MATERIAL);
    mesh.name = 'pickBox';
    mesh.visible = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    part.object.add(mesh);
    part.meshes[0] = mesh;
  }
  const box = part.restBox;
  box.getCenter(mesh.position);
  box.getSize(_size).multiplyScalar(MECH_PICK.boxScale);
  mesh.scale.set(Math.max(_size.x, MIN_SIZE), Math.max(_size.y, MIN_SIZE), Math.max(_size.z, MIN_SIZE));
  return mesh;
}

/**
 * [OL1-W6] Hangs the part's pick box under `parent` (a node under part.object whose frame starts as the part's own, e.g.
 * ArmWreck's tipped `look` node, so the box lies like the drawn wreck); default = back on part.object. The box keeps its
 * local transform (part frame). No allocation.
 */
export function reparentPickProxy(part, parent = part.object) {
  const mesh = part.meshes[0];
  if (mesh && mesh.parent !== parent) parent.add(mesh);
}

/** Removes the part's pick box (the shared geometry / material stay); the part cannot be picked any more */
export function disposePickProxy(part) {
  for (const mesh of part.meshes) mesh.removeFromParent();
  part.meshes.length = 0;
}
