// Measuring loaded model trees (block C2M). Used once per model at load time, never per frame.
import * as THREE from 'three';

const _geoBox = new THREE.Box3();

/**
 * Bounding box and meshes of an object tree in the space of its scene (matrixWorld; the GLB scene has no transform).
 * @param {THREE.Object3D} root
 * @returns {{ box: THREE.Box3, meshes: THREE.Mesh[] }}
 */
export function measureTree(root) {
  root.updateWorldMatrix(true, true);
  const box = new THREE.Box3();
  const meshes = [];
  root.traverse((o) => {
    if (!o.isMesh) return;
    const geometry = o.geometry;
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    _geoBox.copy(geometry.boundingBox).applyMatrix4(o.matrixWorld);
    box.union(_geoBox);
    meshes.push(o);
  });
  return { box, meshes };
}

/** Position of a node in scene space (the tree must have been measured / updated before) */
export function nodePosition(node, out) {
  node.updateWorldMatrix(true, false);
  return out.setFromMatrixPosition(node.matrixWorld);
}

/** First object of the tree (the root included) with this name, or throws a readable error */
export function requireNode(root, name, what) {
  const node = root.getObjectByName(name);
  if (!node) throw new Error(`${what}: node "${name}" not found`);
  return node;
}
