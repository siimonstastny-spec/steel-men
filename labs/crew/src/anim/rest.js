// STEEL MEN: Crew - rest pose of glTF nodes (block C57). The clips of the RTS skeleton are bound to the parts by the rest
// positions of their nodes ([C121] no longer: the MechRig animator finds the V2 joint groups by name; the marks stay for
// resetToRest and the dev pages), so every loaded GLB marks its nodes once at load time - as RTS
// src/core/AssetLoader.js markNodes(). userData is copied by Object3D.clone(), so every mech copy carries the marks.
// Load time only (allocates), never per frame.

/**
 * Marks the nodes of a loaded glTF: userData.gltfNode = true (a node of the file, not a primitive mesh GLTFLoader added
 * under it) and userData.rest = { p: [x, y, z], q: [x, y, z, w] } (local position / rotation as loaded).
 * @param {object} gltf  result of GLTFLoader (needs gltf.parser.associations)
 * @param {object} [scene]  tree to mark (default: every scene of the file)
 */
export function markGltfNodes(gltf, scene = null) {
  const assoc = gltf?.parser?.associations;
  if (!assoc) return;
  const mark = (o) => {
    const a = assoc.get(o);
    if (a?.nodes === undefined) return;
    o.userData.gltfNode = true;
    o.userData.rest = { p: o.position.toArray(), q: o.quaternion.toArray() };
  };
  if (scene) { scene.traverse(mark); return; }
  for (const s of gltf.scenes ?? [gltf.scene]) s?.traverse(mark);
}

/** Puts every marked node of a tree back to its rest pose (dev pages, tests) */
export function resetToRest(root) {
  root.traverse((o) => {
    const r = o.userData.rest;
    if (!r) return;
    o.position.fromArray(r.p);
    o.quaternion.fromArray(r.q);
  });
}
