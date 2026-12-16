// STEEL MEN: Crew - [C121] animation library on the RTS MechRig (block RTS AN1). Adapted from RTS src/anim/v2/RigLibrary.js
// (AN1-F7, 2026-12-15; own code of Crew from now on). Loaded ONCE per page and shared by every mech:
//   models/rts/anim/MechRig.glb   rig nodes (no meshes / skin), rest rotations identity (sync copy, never edit)
//   models/rts/anim/MechClips.glb clips (each keys only the nodes it moves; hover_*, shield*, jetpack_* included)
//   data/rts/anim.json            clip meta (duration, loop, layer, feet, sections), gaits, mounts, rig limits, aliases
//   data/rts/stats.json           rules.anim (gaits balance, rig.<set>.<arm|legs|torso> mount / melee / recoil / gait,
//                                 meleeHitTypes) + parts.<set>.legs.mobility (hover legs)
//   data/animation.json           Crew view parameters (attack phase timing, shield.procedural, pin)
//
//   const lib = await loadAnimLibrary();   // never rejects: null (warned) when the kit cannot be read -> fixed poses
//   const lib = getAnimLibrary();          // loaded or null (starts loading on the first call)
//   const animator = lib.createAnimator(mechModel);   // src/anim/v2/MechAnimatorV2.js
//
// Clips are prepared once per clip for the whole page (interpolants per track, rig node index); nothing per mech type
// is re-targeted any more: the V2 joint groups of a MechModel have identity rest rotations like the rig, so a rig node's
// local rotation IS the group's local rotation (MechAnimatorV2 writes it).
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MODEL_ROOT_URL, LOADOUT_DATA, PART_ID_SEPARATOR } from '../../config.js';
import { ANIM_DATA_PATH, ANIM_RIG, HOVER_ANIM } from '../../config.js';
import { MechAnimatorV2 } from './MechAnimatorV2.js';

let shared = null;        // promise of the page's library
let sharedLib = null;     // the library once loaded
let sharedFailed = false; // the last load failed: getAnimLibrary() does not try again by itself (loadAnimLibrary() does)

/**
 * The page's animation library, loaded once. Never rejects: resolves to null (logged) when the rig, the clips or the data
 * cannot be read - the views then keep their old fixed poses.
 * @param {object} [options] { rootUrl } - only the first call counts
 */
export function loadAnimLibrary(options = {}) {
  shared ??= RigLibrary.load(options).then((lib) => { sharedLib = lib; sharedFailed = false; return lib; }).catch((err) => {
    console.warn('[anim] library:', err);
    shared = null;          // an explicit later call tries again
    sharedFailed = true;
    return null;
  });
  return shared;
}

/** The loaded library or null (starts loading on the first call; after a failed load it stays null) */
export function getAnimLibrary() {
  if (!sharedLib && !shared && !sharedFailed) loadAnimLibrary();
  return sharedLib;
}

const fetchJson = (url) => fetch(url).then((r) => {
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.json();
});

/** Set of a part id ('<Set>.<section>'; '@type' / none -> null) */
function setOfId(id) {
  if (typeof id !== 'string' || id === '' || id.startsWith('@')) return null;
  const i = id.lastIndexOf(PART_ID_SEPARATOR);
  return i > 0 ? id.slice(0, i) : id;
}

export class RigLibrary {
  /** Loads rig, clips, data/rts/anim.json, data/rts/stats.json and data/animation.json (rejects on a missing file) */
  static async load({ rootUrl = MODEL_ROOT_URL } = {}) {
    const url = (p) => new URL(p, rootUrl).href;
    const loader = new GLTFLoader();
    const [rig, clipGltf, anim, stats, view] = await Promise.all([
      loader.loadAsync(url(ANIM_RIG.rigFile)),
      loader.loadAsync(url(ANIM_RIG.clipFile)),
      fetchJson(url(ANIM_RIG.dataPath)),
      fetchJson(url(LOADOUT_DATA.stats)).catch((err) => { console.warn('[anim] stats.json not read: no rules.anim', err); return null; }),
      fetchJson(url(ANIM_DATA_PATH)),
    ]);
    return new RigLibrary(rig, clipGltf, anim, stats, view);
  }

  constructor(rig, clipGltf, anim, stats, view) {
    this.data = view;                         // Crew view data (attack, shield, pin) - views read lib.data as before C121
    this.anim = anim;                         // data/rts/anim.json
    this.rules = stats?.rules?.anim ?? {};    // stats.json rules.anim
    this.parts = stats?.parts ?? {};
    this.root = rig.scene;
    // rig nodes by name in a fixed order (index = pose slot); GLTFLoader may split the root into MechRig + MechRig_1
    this.nodeNames = [];
    this.nodeIndex = new Map();
    this.root.traverse((o) => {
      if (!o.name || this.nodeIndex.has(o.name)) return;
      this.nodeIndex.set(o.name, this.nodeNames.length);
      this.nodeNames.push(o.name);
    });
    this.restPos = this.nodeNames.map((n) => this.root.getObjectByName(n).position.clone());
    this.clips = new Map();
    for (const c of clipGltf.animations) this.clips.set(c.name, c);
    for (const c of rig.animations) if (!this.clips.has(c.name)) this.clips.set(c.name, c);
    const aliases = anim.aliases ?? {};
    for (const name of Object.keys(aliases)) {
      const target = this.clips.get(aliases[name]);
      if (target && !this.clips.has(name)) this.clips.set(name, target);
    }
    this.prepared = new Map();    // clip name -> { name, duration, loop, feet, tracks: [{ idx, pos, interp }] } | null
    this.types = new WeakMap();   // MechType -> per type info (typeInfo)
  }

  /** Index of a rig node (-1 = none) */
  idx(name) { return this.nodeIndex.get(name) ?? -1; }

  /** Clip meta of data/rts/anim.json (aliases resolved) or null */
  meta(name) {
    const c = this.anim.clips;
    return c?.[name] ?? c?.[this.anim.aliases?.[name]] ?? null;
  }

  /** Prepared clip (cached for the page; warned once and null when missing) */
  prepare(name) {
    if (!name) return null;
    if (this.prepared.has(name)) return this.prepared.get(name);
    const clip = this.clips.get(name);
    let prep = null;
    if (clip) {
      const meta = this.meta(name);
      const tracks = [];
      for (const track of clip.tracks) {
        const dot = track.name.lastIndexOf('.');
        const idx = this.nodeIndex.get(track.name.slice(0, dot));
        const prop = track.name.slice(dot + 1);
        if (idx === undefined || (prop !== 'quaternion' && prop !== 'position')) continue;
        if (prop === 'position' && this.nodeNames[idx] !== 'pelvis') continue;
        tracks.push({ idx, pos: prop === 'position', interp: track.createInterpolant() });
      }
      prep = { name, duration: meta?.duration ?? clip.duration, loop: meta?.loop ?? false, feet: meta?.feet ?? 'none',
        sections: meta?.sections ?? null, tracks };
    } else console.warn(`[anim] clip "${name}" missing in ${ANIM_RIG.clipFile}`);
    this.prepared.set(name, prep);
    return prep;
  }

  /** rules.anim.rig.<set>.<kind> ({ mount, melee, recoil, gait }) or null */
  rigData(set, kind) {
    return (set && this.rules.rig?.[set]?.[kind]) || null;
  }

  /** Gait of a legs set: anim.json gaits.<g> (clip names) + rules.anim.gaits.<g> (balance) */
  gaitOf(legSet) {
    let g = this.rigData(legSet, 'legs')?.gait ?? ANIM_RIG.defaultGait;
    const clips = this.anim.gaits ?? {};
    if (!clips[g]) g = ANIM_RIG.defaultGait;
    return clips[g] ? { name: g, ...clips[g], ...(this.rules.gaits?.[g] ?? {}) } : null;
  }

  /** Mount data (anim.json mounts.<m>) or null */
  mount(name) {
    return (name && this.anim.mounts?.[name]) || null;
  }

  /**
   * Per mech type info (cached): leg set, hover, gait, faction. Reads MechType.v2 (ModelLibrary / MechV2.js resolveV2Parts).
   */
  typeInfo(mechType) {
    let t = this.types.get(mechType);
    if (t) return t;
    const legSet = setOfId(mechType?.v2?.parts?.legs?.part);
    const mt = legSet ? this.parts?.[legSet]?.legs?.mobility?.movementType : null;
    t = {
      legSet,
      hover: mt === HOVER_ANIM.hoverType,
      gait: this.gaitOf(legSet),
      faction: mechType?.v2?.faction ?? null,
    };
    this.types.set(mechType, t);
    return t;
  }

  /** [C84] Legs of the MechType hover (kept for the views' API) */
  isHover(mechType) { return this.typeInfo(mechType).hover; }

  /** A Crew weapon type the arms can animate (AnimArms.setLoadout: 'shield' / 'none' = no attack clip) */
  weapon(type) {
    return !!type && (type === 'melee' || Object.hasOwn(ANIM_RIG.mountOfType, type));
  }

  /** New animator of a MechModel */
  createAnimator(model) {
    return new MechAnimatorV2(this, model);
  }

  /** Drops the caches (keyframe data only, no GPU data; the rig is never added to a scene) */
  dispose() {
    this.prepared.clear();
    this.types = new WeakMap();
    if (sharedLib === this) { sharedLib = null; shared = null; }
  }
}
