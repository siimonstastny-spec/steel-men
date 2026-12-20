// Steel Men – [PAGES3] right arms are the mirrored left ones: only the left file of an arm pair is loaded (and published, see
// tools/optimize-web-models.ps1), the right one is made from it here. DISPLAY ONLY, load time only (allocates). The same
// module is in STEEL MEN: Crew (src/view/assets/mirrorScene.js).
import * as THREE from 'three';

const swapSide = (name) => name.replace(/[LR]$/, (c) => (c === 'L' ? 'R' : 'L'));

/** Copy of a geometry mirrored at x = 0: positions / normals / tangents flipped, triangles wound the other way */
function mirrorGeometry(source) {
  const out = new THREE.BufferGeometry();
  out.name = source.name;
  for (const [name, attribute] of Object.entries(source.attributes)) {
    const a = attribute.clone();   // own copy: disposing one side must not free the buffers of the other
    const tangent = name === 'tangent';
    if (tangent || name === 'position' || name === 'normal') {
      for (let i = 0; i < a.count; i++) {
        a.setX(i, -a.getX(i));
        if (tangent) a.setW(i, -a.getW(i));
      }
    }
    out.setAttribute(name, a);
  }
  const count = source.index ? source.index.count : source.attributes.position.count;
  const index = source.attributes.position.count > 65535 ? new Uint32Array(count) : new Uint16Array(count);
  for (let i = 0; i + 2 < count; i += 3) {
    for (let k = 0; k < 3; k++) {
      const from = i + (k === 0 ? 0 : 3 - k);   // corners 0, 2, 1
      index[i + k] = source.index ? source.index.getX(from) : from;
    }
  }
  out.setIndex(new THREE.BufferAttribute(index, 1));
  out.computeBoundingBox();
  out.computeBoundingSphere();
  return out;
}

/**
 * Mirrored copy of a loaded glTF scene (static meshes: no skins, morph targets or clips): own nodes and geometries, shared
 * materials and textures. Node names ending with L / R change the side; userData.rest (rest pose) is mirrored too.
 */
export function mirrorScene(source) {
  const root = source.clone(true);
  const done = new Map();   // source geometry -> mirrored one
  root.traverse((o) => {
    o.name = swapSide(o.name);
    o.position.x = -o.position.x;
    o.quaternion.set(o.quaternion.x, -o.quaternion.y, -o.quaternion.z, o.quaternion.w);
    o.updateMatrix();
    const rest = o.userData.rest;   // (userData is a deep copy in a clone)
    if (rest) { rest.p[0] = -rest.p[0]; rest.q[1] = -rest.q[1]; rest.q[2] = -rest.q[2]; }
    if (!o.isMesh) return;
    let g = done.get(o.geometry);
    if (!g) { g = mirrorGeometry(o.geometry); done.set(o.geometry, g); }
    o.geometry = g;
  });
  return root;
}
