// Steel Men – [K11-mapObjects] prototypes of map object roots: one per GLB root node (Kit_<Culture>_<Module>,
// Map_<Object>[_<Variant>]), read once from the cached glTF (AssetLoader.loadGltf). A prototype lists the root's meshes
// as parts (geometry + source material + matrix relative to the root) for instancing, its glTF extras (footprint,
// ruin, anim_<kind>_clip …), the clips it can play and whether it must be drawn as its own animated copy.
import * as THREE from 'three';

const _inv = new THREE.Matrix4();
const _box = new THREE.Box3();
const ANCHOR_BEAM = 'beam'; // node name prefix of a crane's tractor beam (effects later)
const NODE_OPEN = 'anim_open';           // node name prefix of a moving leaf (door, gate)
const NODE_COUNTDOWN = 'glow_countdown'; // [MD1] node name prefix of a charge's countdown light (blinks while armed)

/** Root nodes of a glTF scene by name (direct children of gltf.scene) */
export function rootsOf(gltf) {
  const out = new Map();
  for (const o of gltf.scene.children) out.set(o.name, o);
  return out;
}

/** First descendant (or the node) whose name starts with prefix, or null */
function findByPrefix(node, prefix) {
  let hit = null;
  node.traverse((o) => { if (!hit && o !== node && o.name.startsWith(prefix)) hit = o; });
  return hit;
}

/** Is o inside the subtree of the node named `name` (sanitized like GLTFLoader names)? */
function under(o, root, name) {
  if (!name) return false;
  for (let p = o; p && p !== root; p = p.parent) if (p.name === name) return true;
  return false;
}

/**
 * Prototype of one root, or null when the GLB has no such root.
 * @param {object} gltf      cached glTF (never modified)
 * @param {Map} roots        rootsOf(gltf)
 * @param {string} file      GLB name without extension (logs, destroy file)
 * @param {string} name      root node name
 */
export function buildPrototype(gltf, roots, file, name) {
  const node = roots.get(name);
  if (!node) return null;
  const extras = node.userData ?? {};
  const fp = Array.isArray(extras.footprint) ? extras.footprint : [1, 1];
  node.updateMatrixWorld(true);
  _inv.copy(node.matrixWorld).invert();
  const shieldNode = typeof extras.shield_node === 'string' ? extras.shield_node : null;
  const parts = [];
  let topY = 0;
  let halfX = 0, halfZ = 0; // real half extents about the root origin (model X / Z)
  node.traverse((o) => {
    if (!o.isMesh) return;
    const matrix = new THREE.Matrix4().multiplyMatrices(_inv, o.matrixWorld);
    if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
    _box.copy(o.geometry.boundingBox).applyMatrix4(matrix);
    topY = Math.max(topY, _box.max.y);
    halfX = Math.max(halfX, -_box.min.x, _box.max.x);
    halfZ = Math.max(halfZ, -_box.min.z, _box.max.z);
    parts.push({ geometry: o.geometry, material: o.material, matrix, shield: under(o, node, shieldNode) });
  });
  const clip = (kind) => {
    const clipName = extras[`anim_${kind}_clip`];
    return clipName ? gltf.animations.find((c) => c.name === clipName) ?? null : null;
  };
  // [MD1] extras open_node: the moving part has its own name (beams of the laser barrier)
  const ownOpen = typeof extras.open_node === 'string' ? findByPrefix(node, extras.open_node) : null;
  const openNode = findByPrefix(node, NODE_OPEN) ?? ownOpen;
  const blinkNode = findByPrefix(node, NODE_COUNTDOWN);
  const idle = clip('idle');
  // [UPR2c] turning part without a clip in the GLB (extras <node name>: "rotate_z" = about the model's vertical axis): drawn as an own copy
  const rotNode = idle ? null : findByPrefix(node, 'anim_rotate');
  const rotateNode = rotNode && extras[rotNode.name] === 'rotate_z' ? rotNode.name : null;
  // effect anchors kept for later (smoke particles, screen image, crane beam): node name → matrix relative to the root
  const anchors = {};
  for (const [key, prefix] of [['smoke', extras.smoke_node], ['screen', extras.screen_node], ['beam', ANCHOR_BEAM]]) {
    const a = typeof prefix === 'string' ? findByPrefix(node, prefix) : null;
    if (a) anchors[key] = { name: a.name, matrix: new THREE.Matrix4().multiplyMatrices(_inv, a.matrixWorld) };
  }
  const travel = Number(extras.anim_open_travel);
  return {
    file,
    name,
    node,
    extras,
    footprint: [Number(fp[0]) || 1, Number(fp[1]) || 1],
    parts,
    topY,
    size: [2 * halfX, 2 * halfZ], // real width (model X) and depth (model Z), symmetric about the origin
    clips: { idle, open: clip('open'), destroy: clip('destroy') },
    openNode: openNode ? openNode.name : null,
    rotateNode,
    openMode: typeof extras.anim_open === 'string' ? extras.anim_open : null,
    glowOffOpen: Boolean(ownOpen) && extras.anim_open === 'fade', // [MD1] the glow outside the beams goes dark with them
    blinkNode: blinkNode ? blinkNode.name : null,
    openTravel: travel > 0 ? travel : null, // GLB slide length (leaf hidden when fully open), else MAP_OBJECTS.gateSlide
    openRest: extras.anim_open_rest === 'open', // leaf modelled open (closing = anim_open_close_deg from the rest pose)
    openCloseRad: THREE.MathUtils.degToRad(Number(extras.anim_open_close_deg) || 0),
    anchors,
    // own animated copy: a looping idle clip, a gate leaf (opened by the map state), or a blinking countdown light
    animated: Boolean((idle && extras.anim_idle_loop !== false) || openNode || rotateNode || blinkNode),
  };
}
