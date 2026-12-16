// Steel Men – [AN1-F7] MechRig library: rig nodes + clips (models/animbase/MechRig.glb, MechClips.glb) + data/anim.json.
// Visual only: the simulation reads nothing from here. Loaded once for the whole game (shared, never cloned per mech).
// Rig side L = +X = robot's left = game slot leftArm ([OL1-W3] ARMS.sides, blender/anim/v2/notes/rig.md "Strany").
import { loadGltf } from '../../core/AssetLoader.js';
import { ANIM_V2, ARMS } from '../../config.js';

let libraryPromise = null;
let library = null;

/**
 * @typedef {object} RigLibrary
 * @property {object} data            data/anim.json (rig, clips meta, gaits, mounts, aliases …)
 * @property {Map<string, import('three').Object3D>} nodes  rig node by name (pelvis, thigh_L …)
 * @property {Map<string, import('three').AnimationClip>} clips  clip by name (aliases resolved)
 * @property {import('three').Object3D} root  rig scene (template – an animator clones it)
 */

/** Loads rig, clips and anim.json once. Resolves to a RigLibrary. */
export function loadRigLibrary() {
  libraryPromise ??= (async () => {
    const [rig, clipGltf, data] = await Promise.all([
      loadGltf(ANIM_V2.rigFile),
      loadGltf(ANIM_V2.clipFile),
      fetch(ANIM_V2.dataUrl).then((res) => {
        if (!res.ok) throw new Error(`[RigLibrary] ${ANIM_V2.dataUrl}: HTTP ${res.status}`);
        return res.json();
      }),
    ]);
    const nodes = collectNodes(rig.scene);
    const clips = new Map();
    for (const clip of clipGltf.animations) clips.set(clip.name, clip);
    for (const clip of rig.animations) if (!clips.has(clip.name)) clips.set(clip.name, clip);
    const aliases = data.aliases ?? {};
    for (const name of Object.keys(aliases)) {
      const target = clips.get(aliases[name]);
      if (target && !clips.has(name)) clips.set(name, target);
    }
    library = { data, nodes, clips, root: rig.scene };
    return library;
  })();
  libraryPromise.catch(() => { libraryPromise = null; });
  return libraryPromise;
}

/** The loaded library or null (synchronous access after loadRigLibrary resolved). */
export function getRigLibrary() { return library; }

/** Rig nodes of a (cloned) rig scene by name. GLTFLoader may split the root into MechRig + MechRig_1: first name wins. */
export function collectNodes(scene) {
  const nodes = new Map();
  scene.traverse((o) => { if (o.name && !nodes.has(o.name)) nodes.set(o.name, o); });
  return nodes;
}

/** Rig side suffix ('L' / 'R') of a game arm slot ('leftArm' → 'L', [OL1-W3] ARMS.sides). */
export function rigSideOfSlot(slot) { return ARMS.sides[slot]?.rig; }

/** Clip name for a game arm slot: sideClipName('aim_forearm', 'leftArm') → 'aim_forearm_L'. */
export function sideClipName(base, slot) { return `${base}_${rigSideOfSlot(slot)}`; }

/** Clip meta from anim.json (duration, layer, class, feet, sections …) or null. */
export function clipMeta(name) {
  const clips = library?.data?.clips;
  if (!clips) return null;
  return clips[name] ?? clips[library.data.aliases?.[name]] ?? null;
}

/** Time (s) of the hit in a clip = end of its strike section, or null. */
export function hitTimeOf(name) {
  return clipMeta(name)?.sections?.strike?.to ?? null;
}

/** Leg scale s of a leg set: hip height (V2 file units of that set) / rig hip height 18.22. */
export function legScaleOf(hipHeight) {
  return hipHeight > 0 ? hipHeight / ANIM_V2.rigHipHeight : 1;
}
