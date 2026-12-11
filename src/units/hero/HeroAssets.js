// Steel Men – assets of the campaign hero figures (HM4, docs/notes/hm4-hero-ingame.md). Visual only.
//   loadHeroTemplate(model) → Promise<HeroTemplate>   one per Hero<Id>.glb (cached; the shared geometry / textures live as long as the page)
//   loadHeroAnims()         → Promise<{ clips: Map, hitAdditive }>   HeroAnims.glb once, its node scene is released after reading
//   cloneSkinned(root)      → a copy of a scene with its OWN skeleton (SkeletonUtils.clone; the vendored three has no SkeletonUtils)
// A template is the loaded scene (never drawn itself) plus what is measured once: units per metre, figure height, the bones whose
// skin weights are really used (a ponytail only moves on a model that has one), a shared pick box geometry.
import * as THREE from 'three';
import { HERO_MODEL } from '../../config.js';
import { loadGltf } from '../../core/AssetLoader.js';

const templates = new Map();   // model name → Promise<HeroTemplate>
let animsJob = null;           // Promise<{ clips, hitAdditive }>
const _scale = new THREE.Vector3();
const _box = new THREE.Box3();
const _part = new THREE.Box3();

/** Shared clips of HeroAnims.glb: { clips: Map name → AnimationClip, hitAdditive: additive copy of the hit clip (reference = frame 0) | null } */
export function loadHeroAnims() {
  if (!animsJob) {
    const job = loadGltf(HERO_MODEL.dir + HERO_MODEL.animFile).then((gltf) => {
      const clips = new Map();
      for (const clip of gltf.animations) clips.set(clip.name, clip);
      gltf.scene.clear();   // the nodes of the animation file are never used (only the clip tracks, bound by bone name)
      const hit = clips.get(HERO_MODEL.clips.hit);
      const hitAdditive = hit ? THREE.AnimationUtils.makeClipAdditive(hit.clone(), 0) : null;   // the flinch is added on top of what plays
      return { clips, hitAdditive };
    });
    animsJob = job;
    job.catch(() => { if (animsJob === job) animsJob = null; });   // a failed load is tried again next time
  }
  return animsJob;
}

/** Template of Hero<model>.glb (cached per model name) */
export function loadHeroTemplate(model) {
  let job = templates.get(model);
  if (!job) {
    job = loadGltf(`${HERO_MODEL.dir}${model}.glb`).then((gltf) => buildTemplate(model, gltf));
    templates.set(model, job);
    job.catch(() => { if (templates.get(model) === job) templates.delete(model); });
  }
  return job;
}

function buildTemplate(model, gltf) {
  const scene = gltf.scene;
  scene.updateMatrixWorld(true);
  const bones = new Map();
  const skinned = [];
  scene.traverse((o) => {
    if (o.isBone) bones.set(o.name, o);
    if (o.isSkinnedMesh) {
      o.frustumCulled = false;   // the pelvis leaves the rest bounds in board / eject / death: never culled by the rest sphere
      o.castShadow = true;
      o.receiveShadow = true;
      skinned.push(o);
    }
  });
  const reference = bones.get(HERO_MODEL.referenceBone);
  const unitsPerMeter = reference ? _scale.setFromMatrixScale(reference.matrixWorld).y : 1;
  // Height of the rest pose (feet on y = 0): the pick box and the off-screen test use it
  _box.makeEmpty();
  for (const mesh of skinned) {
    mesh.computeBoundingBox();
    _box.union(_part.copy(mesh.boundingBox).applyMatrix4(mesh.matrixWorld));
  }
  const height = _box.isEmpty() ? 0 : _box.max.y;
  const pickWidth = height * HERO_MODEL.pickWidthRatio;
  const pickGeometry = new THREE.BoxGeometry(pickWidth, height, pickWidth).translate(0, height / 2, 0);
  return { model, scene, bones, unitsPerMeter, height, pickGeometry, hairBones: weightedBones(skinned, HERO_MODEL.ponytail.bones), users: 0 };
}

/** Which of the named bones carry skin weight on any vertex (the ponytail chain of a model without a ponytail does nothing) */
function weightedBones(skinned, names) {
  const used = new Set();
  for (const mesh of skinned) {
    const index = mesh.geometry.getAttribute('skinIndex');
    const weight = mesh.geometry.getAttribute('skinWeight');
    if (!index || !weight) continue;
    const slots = new Map();   // joint slot in the skin → bone name
    mesh.skeleton.bones.forEach((b, i) => { if (names.includes(b.name)) slots.set(i, b.name); });
    if (!slots.size) continue;
    for (let v = 0; v < index.count; v++) {
      for (let k = 0; k < 4; k++) {
        const name = slots.get(index.getComponent(v, k));
        if (name && weight.getComponent(v, k) > HERO_MODEL.ponytail.minWeight) used.add(name);
      }
    }
  }
  return used;
}

/** Raycast stub of the skinned meshes of a figure (5 000 skinned triangles are never ray-tested: an invisible box is picked) */
export function noRaycast() {}

// ---------------------------------------------------------------- skinned clone

/** Copy of a scene whose skinned meshes follow the COPIED bones (Object3D.clone alone leaves them on the source skeleton) */
export function cloneSkinned(source) {
  const sourceOf = new Map();   // clone node → source node
  const cloneOf = new Map();    // source node → clone node
  const clone = source.clone();
  parallelTraverse(source, clone, (s, c) => { sourceOf.set(c, s); cloneOf.set(s, c); });
  clone.traverse((node) => {
    if (!node.isSkinnedMesh) return;
    const src = sourceOf.get(node);
    const skeleton = src.skeleton.clone();
    skeleton.bones = src.skeleton.bones.map((b) => cloneOf.get(b));
    node.bind(skeleton, src.bindMatrix);
  });
  return clone;
}

function parallelTraverse(a, b, callback) {
  callback(a, b);
  for (let i = 0; i < a.children.length; i++) parallelTraverse(a.children[i], b.children[i], callback);
}
