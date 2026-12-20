// Steel Men – načítání GLB s cache – SIT
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MODELS_BASE, MODEL_ENCODING, BASE64_MODEL_SUFFIX, MODEL_MIRROR } from '../config.js';
import { mirrorScene } from './mirrorScene.js';

const loader = new GLTFLoader();
const cache = new Map(); // url -> Promise<gltf>

/** Načte GLB (jednou) a označí uzly glTF + jejich klidovou pózu */
export function loadGltf(path) {
  if (!path) return Promise.reject(new Error('[AssetLoader] empty model path'));
  const url = MODELS_BASE + path;
  if (!cache.has(url)) {
    const job = MODEL_MIRROR.pattern.test(path)
      ? loadGltf(path.replace(MODEL_MIRROR.pattern, MODEL_MIRROR.source)).then(mirrorGltf)   // [PAGES3]
      : fetchGltf(url).then(markNodes);
    // [I1] a failed load is not cached: the next request tries again (one failure must not stay for the whole session)
    job.catch(() => { if (cache.get(url) === job) cache.delete(url); });
    cache.set(url, job);
  }
  return cache.get(url);
}

function fetchGltf(url) {
  if (MODEL_ENCODING !== 'base64') return loader.loadAsync(url);
  // Artifact build: the GLB bytes are stored as base64 text next to where the .glb would be
  return fetch(url + BASE64_MODEL_SUFFIX)
    .then((res) => {
      if (!res.ok) throw new Error(`Model ${url}: HTTP ${res.status}`);
      return res.text();
    })
    .then((text) => {
      const binary = atob(text.trim());
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      return loader.parseAsync(bytes.buffer, url.slice(0, url.lastIndexOf('/') + 1));
    });
}

/** [PAGES3] The loaded left arm as a right one (own nodes and geometries, shared materials and textures) */
function mirrorGltf(gltf) {
  const scenes = gltf.scenes.map(mirrorScene);
  return { ...gltf, scene: scenes[Math.max(0, gltf.scenes.indexOf(gltf.scene))], scenes };
}

// userData se při clone() kopíruje, takže značky má i každá kopie
function markNodes(gltf) {
  gltf.scene.traverse((o) => {
    const assoc = gltf.parser.associations.get(o);
    if (assoc?.nodes === undefined) return;
    o.userData.gltfNode = true;
    o.userData.rest = { p: o.position.toArray(), q: o.quaternion.toArray() };
  });
  return gltf;
}
