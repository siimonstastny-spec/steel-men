// STEEL MEN: Crew - animation library of the RTS robot skeleton (block C57). Copied from RTS src/anim/AnimLibrary.js and
// adapted (own code of Crew from now on): one skeleton GLB (node animations, no skinning) with ~120 clips; the nodes of a
// MechModel's parts are paired with the skeleton nodes by their rest position (nearest node within bindMaxDistance), the
// clips are re-targeted onto them (rotations + the pelvis offset). Re-targeted clips are cached PER MECH TYPE, not per mech.
//
//   const lib = await loadAnimLibrary();          // once per page (shared promise); getAnimLibrary() = loaded or null
//   const animator = lib.createAnimator(mechModel);   // src/anim/MechAnimator.js
//
// Differences from the RTS: data in data/animation.json (paths, segment roots, weapon -> clip table, marks); the torso body
// of a MechModel is not under the pelvis and the arms are not under the torso body (MechModel builds them from groups), so
// the clip's pelvis motion drives MechModel.torsoBase and the torso rotation drives MechModel.torsoLean (re-expressed in the
// arena frame); the arms sit in torsoLean and follow. Nodes socket_* / pst_* (pistons, RTS RIG-V2) are never paired.
// Weapon sections are ranges (from / to) of the ORIGINAL clips, never baked: src/anim/source.js turns them into the marks
// (raiseFrom / ready / hit / end) and checks every clip's source reference (fingerprint) on load -> this.sourceWarnings.
// [C62] V2 parts: MechType.boneMap (data/models-v2.json bones: joint group name -> skeleton node) pairs the joint groups
// explicitly; nodes without an entry fall back to the nearest rest position (M1 parts: boneMap null = all nearest).
// [C71] Attack clips by the ARM SET the model draws (RTS MechAnimator.attack + clipsForSet + classifyClipSides, user
// 2026-12-11): attackFor(type, set, side) - redirect (data/rts/stats.json rules.combat.attackClipSet, RTS data) -> the
// set's own clips moving that arm (sides measured as RTS, overridden by rules.combat.attackClipSides) -> the set's stand-in
// (data/rts/stats.json standInSet / standInModel; Crew deviation) -> the weapon type table (data weapons, as before C71).
// Sections: measured (data sets) or automatic from the RTS hitAt (ANIM_SETS.autoTypes only). docs/anim/GUIDE.md section 3.
// [C84] Hover legs (RTS AB1-W4): HoverClips.glb (HOVER_ANIM.clipsFile, 11 hover_* clips keying only the legs nodes
// part00-part10) loads beside the skeleton (missing = warned, hoverClips empty: hover legs walk as before). sourceClip()
// finds them like the skeleton's clips (re-targeted onto the 'legs' segment); isHover(mechType) = the drawn legs part has
// stats mobility.movementType HOVER_ANIM.hoverType. legNodes = skeleton nodes of the legs (part00 without the torso subtree).
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MODEL_ROOT_URL, MODEL_FACING_YAW, LOADOUT_DATA, SLOT_SECTION, PART_ID_SEPARATOR } from '../config.js';
import { ANIM_DATA_PATH, ANIM_NODES, ANIM_SETS, ANIM_SOURCE, HOVER_ANIM } from '../config/anim.js';   // until config.js re-exports it
import { markGltfNodes } from './rest.js';
import { applySections, setEntries, verifySources } from './source.js';
import { MechAnimator } from './MechAnimator.js';

/** Section of the arm parts in data/rts/stats.json parts.<Set>.<section> */
const ARM_SECTION = SLOT_SECTION.armL;
/** RTS clip sides (RTS 'leftArm' = skeleton part18 = Crew armR) -> Crew sides */
const RTS_SIDE = { left: 'armR', right: 'armL', both: 'both' };

/** Segments of a mech: legs (pelvis + legs + torso base), torso (lean + torso nodes), the two arms (Crew sides) */
export const ANIM_SEGMENTS = ['legs', 'torso', 'armL', 'armR'];

const FACING = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), MODEL_FACING_YAW);
const FACING_INV = FACING.clone().invert();

let shared = null;        // promise of the page's library
let sharedLib = null;     // the library once loaded
let sharedFailed = false; // the last load failed: getAnimLibrary() does not try again by itself (loadAnimLibrary() does)

/**
 * The page's animation library (skeleton + data), loaded once. Never rejects: resolves to null (logged) when the
 * skeleton or the data cannot be read - the views then keep their old fixed poses.
 * @param {object} [options] { rootUrl, data (object instead of fetching data/animation.json) } - only the first call counts
 */
export function loadAnimLibrary(options = {}) {
  shared ??= AnimLibrary.load(options).then((lib) => { sharedLib = lib; sharedFailed = false; return lib; }).catch((err) => {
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

export class AnimLibrary {
  /**
   * Loads data/animation.json, the skeleton and [C71] data/rts/stats.json (stand-in sets, hitAt; optional: without it the
   * sets have no stand-ins and the automatic sections use ANIM_SETS defaults); resolves to an AnimLibrary (rejects on a
   * missing animation file or skeleton).
   */
  static async load({ rootUrl = MODEL_ROOT_URL, data = null, stats } = {}) {
    let d = data;
    if (!d) {
      const res = await fetch(new URL(ANIM_DATA_PATH, rootUrl));
      if (!res.ok) throw new Error(`${ANIM_DATA_PATH}: HTTP ${res.status}`);
      d = await res.json();
    }
    const statsJob = stats !== undefined ? Promise.resolve(stats)
      : fetch(new URL(LOADOUT_DATA.stats, rootUrl)).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    const loader = new GLTFLoader();
    // [C84] hover legs clips: optional (a missing file only warns - hover legs then walk like every other legs)
    const hoverJob = loader.loadAsync(new URL(HOVER_ANIM.clipsFile, rootUrl).href).catch((err) => {
      console.warn(`[anim] ${HOVER_ANIM.clipsFile} not loaded: hover legs walk`, err);
      return null;
    });
    const [gltf, st, hover] = await Promise.all([loader.loadAsync(new URL(d.skeleton, rootUrl).href), statsJob, hoverJob]);
    if (!st) console.warn(`[anim] ${LOADOUT_DATA.stats} not read: arm sets without redirects / stand-ins, default hitAt`);
    markGltfNodes(gltf);
    return new AnimLibrary(d, gltf, st, hover);
  }

  /**
   * @param {object} data  data/animation.json
   * @param {object} gltf  loaded skeleton (nodes marked by markGltfNodes)
   * @param {object} [stats]  [C71] data/rts/stats.json (null = none)
   * @param {object} [hover]  [C84] loaded HoverClips.glb (null = none: hover legs walk)
   */
  constructor(data, gltf, stats = null, hover = null) {
    this.data = data;
    this.skeleton = gltf.scene.children.length ? gltf.scene : (gltf.scenes.find((s) => s.children.length) ?? gltf.scene);
    this.clips = new Map(gltf.animations.map((c) => [c.name, c]));
    // [C84] hover legs: clips by name, the skeleton's legs nodes (part00 subtree without the torso's); a hover clip keying
    // another node is warned (it would move a node the legs segment does not own)
    this.hoverClips = new Map((hover?.animations ?? []).map((c) => [c.name, c]));
    this.legNodes = new Set();
    const torsoRoot = this.skeleton.getObjectByName(data.roots.torso);
    const addLegs = (o) => { if (o === torsoRoot) return; this.legNodes.add(o.name); for (const c of o.children) addLegs(c); };
    const legsRoot0 = this.skeleton.getObjectByName(data.roots.legs);
    if (legsRoot0) addLegs(legsRoot0);
    for (const c of this.hoverClips.values()) {
      const off = c.tracks.find((t) => !this.legNodes.has(t.name.slice(0, t.name.lastIndexOf('.'))));
      if (off) console.warn(`[anim] hover clip "${c.name}" keys "${off.name}" outside the legs (ignored there)`);
    }
    // pelvis height in the stand clip: the pelvis offset of other legs is counted from it (RTS pelvisRef)
    const legsRoot = data.roots.legs;
    const stand = this.clips.get(data.locomotion.stand)?.tracks.find((t) => t.name === `${legsRoot}.position`);
    const restP = this.skeleton.getObjectByName(legsRoot)?.userData.rest?.p ?? [0, 0, 0];
    this.pelvisRef = stand ? new THREE.Vector3().fromArray(stand.values, 0) : new THREE.Vector3().fromArray(restP);
    this.skipPrefixes = data.skipNodePrefixes ?? ['socket_'];
    this.maxDist2 = (data.bindMaxDistance ?? 6) ** 2;
    this.missing = new Set();          // clip names asked for but not in the skeleton (warned once)
    this.types = new WeakMap();        // MechType -> TypeBinding
    // source references (src/anim/source.js): sections -> marks on the weapon entries, fingerprints vs. the skeleton
    this.sourceWarnings = verifySources(data, (n) => this.clips.get(n));
    // [C71] arm sets: which arm each set clip moves (RTS classifyClipSides), resolved attacks per type / set / side
    this.stats = stats ?? null;
    this.combat = this.stats?.rules?.combat ?? null;   // attackClipSet / attackClipSides (RTS data, synced)
    this.clipSides = this.#classifySides();
    this.attacks = new Map();          // `${type}|${set}|${side}` -> attackFor result
    this.sourceWarnings.push(...this.#setCoverage());
    // [C71] a set's own end -> ready cross-fade (sets.<Set>.returnSeconds) onto its entries (armPhase returnSecondsOf)
    for (const { set, entry } of setEntries(data)) {
      const ret = data.sets[set].returnSeconds;
      if (Number.isFinite(ret) && ret > 0 && !(entry.returnSeconds > 0)) entry.returnSeconds = ret;
    }
    for (const w of this.sourceWarnings) console.warn(`[anim] ${w}`);
  }

  /** Clip of the skeleton or null (warns once per name) */
  sourceClip(name) {
    const c = this.clips.get(name) ?? this.hoverClips.get(name);   // [C84] + the hover legs clips
    if (!c && !this.missing.has(name)) { this.missing.add(name); console.warn(`[anim] clip "${name}" not in the skeleton`); }
    return c ?? null;
  }

  /**
   * [C84] mobility.movementType of the legs part a MechType draws (data/rts/stats.json parts.<Set>.legs.mobility; the
   * loadout part id of MechType.v2.parts.legs, also when drawn with the Basic file) or null (no V2 type / no stats / Basic)
   */
  movementTypeOf(mechType) {
    const id = mechType?.v2?.parts?.legs?.part;
    if (typeof id !== 'string' || id.startsWith('@')) return null;
    const i = id.lastIndexOf(PART_ID_SEPARATOR);
    const set = i > 0 ? id.slice(0, i) : id;
    const t = this.stats?.parts?.[set]?.legs?.mobility?.movementType;
    return typeof t === 'string' ? t : null;
  }

  /** [C84] Legs of the MechType hover (movementType HOVER_ANIM.hoverType) AND the hover clips are loaded */
  isHover(mechType) {
    return this.hoverClips.size > 0 && this.movementTypeOf(mechType) === HOVER_ANIM.hoverType;
  }

  /** Weapon entry of data.weapons for a Crew weapon type (null = no clips: the arm only follows walk / stand) */
  weapon(type) {
    const w = type ? this.data.weapons?.[type] : null;
    return w && typeof w === 'object' ? w : null;
  }

  // ---- [C71] attack clips by arm set (event time: setWeapons; results cached, never per frame) ----------------------

  /**
   * Attack clips of a Crew side for a weapon type and the set of the arm the model draws (src/view/assets/armSet.js).
   * Returns (cached, shared - do not change) { entries: clip entries with marks, torsoLean, source, clipSet, sections }:
   *   source   'set' (own clips) | 'redirect' (stats rules.combat.attackClipSet) | 'standInSet' (stats stand-in) | 'type' (weapons.<type>)
   *            | 'none' (no clips: the arm only walks / stands)
   *   clipSet  set whose clips play (weapons.<type>.set for 'type')
   *   sections 'measured' (data sets / weapons) | 'auto' (from the RTS hitAt) | null
   * @param {string|null} type  Crew weapon type (null = no weapon)
   * @param {string|null} set   arm set ('Basic' / null = by type, as before C71)
   * @param {'armL'|'armR'} side
   */
  attackFor(type, set, side) {
    const key = `${type}|${set}|${side}`;
    let r = this.attacks.get(key);
    if (!r) { r = this.#resolveAttack(type ?? null, set ?? null, side); this.attacks.set(key, r); }
    return r;
  }

  /** Set clips 'RobotParts<Set>_*' that move the Crew side (or both arms); none moves it -> all of the set (as RTS) */
  clipsForSet(set, side = null) {
    const prefix = `${ANIM_SETS.clipPrefix}${set}_`;
    const all = [...this.clips.keys()].filter((n) => n.startsWith(prefix));
    if (!side) return all;
    const matching = all.filter((n) => this.clipSides.get(n) === side || this.clipSides.get(n) === 'both');
    return matching.length ? matching : all;
  }

  /** Stand-in set of an arm set in data/rts/stats.json: standInSet, else the set of standInModel's path; null = none */
  standInSetOf(set) {
    const p = this.stats?.parts?.[set]?.[ARM_SECTION];
    if (!p) return null;
    if (typeof p.standInSet === 'string' && p.standInSet !== '') return p.standInSet;
    const m = typeof p.standInModel === 'string' ? ANIM_SETS.standInModelSet.exec(p.standInModel) : null;
    return m ? m[1] : null;
  }

  /** RTS weapon of an arm set (stats parts.<Set>.arm.weapons[0] + defaults.weapon): { id, attackTime, hitAt } or null */
  rtsWeapon(set) {
    const w = this.stats?.parts?.[set]?.[ARM_SECTION]?.weapons?.[0];
    if (!w) return null;
    const d = this.stats.defaults?.weapon ?? {};
    return { id: w.id ?? null, attackTime: w.attackTime ?? d.attackTime ?? ANIM_SETS.defaultAttackTime,
      hitAt: w.hitAt ?? d.hitAt ?? ANIM_SETS.defaultHitAt };
  }

  #resolveAttack(type, set, side) {
    const byType = () => {
      const w = this.weapon(type);
      return { entries: w?.[side] ?? [], torsoLean: w?.torsoLean ?? 0, source: w ? 'type' : 'none',
        clipSet: w?.set ?? null, sections: w ? 'measured' : null };
    };
    // a beam type holds the hit pose (armPhase laser): set clips (melee swings) would hold a blow - always by type (review C71)
    if (!type || !set || set === ANIM_SETS.basicSet || ANIM_SETS.typeOnlyTypes.includes(type)) return byType();
    // RTS data: stats.json rules.combat.attackClipSet (set -> set whose clips play; RTS Stats.js attackClipSetOf)
    const redirect = (s) => { const r = this.combat?.attackClipSet?.[s]; return typeof r === 'string' && r !== '' ? r : s; };
    const tries = [{ clipSet: redirect(set), source: redirect(set) !== set ? 'redirect' : 'set' }];
    const standIn = this.standInSetOf(set);
    if (standIn && standIn !== set) tries.push({ clipSet: redirect(standIn), source: 'standInSet' });
    for (const t of tries) {
      const r = this.#setAttack(type, set, t.clipSet, side);
      if (r) { r.source = t.source; r.clipSet = t.clipSet; return r; }
    }
    return byType();
  }

  /** Clips of clipSet for the side: measured entries (data sets), else automatic sections (autoTypes); null = none */
  #setAttack(type, set, clipSet, side) {
    const names = this.clipsForSet(clipSet, side);
    if (!names.length) return null;
    const measured = this.data.sets?.[clipSet];
    const lean = Number.isFinite(measured?.torsoLean) ? measured.torsoLean : (this.weapon(type)?.torsoLean ?? 0);
    const list = (measured?.[side] ?? []).filter((e) => this.clips.has(e.clip));
    if (list.length) return { entries: list, torsoLean: lean, sections: 'measured' };
    if (!ANIM_SETS.autoTypes.includes(type)) return null;
    // RTS plays the clip stretched over the attackTime of the weapon that attacks (the drawn set) and hits at its hitAt
    const w = this.rtsWeapon(set) ?? this.rtsWeapon(clipSet);
    return { entries: names.map((n) => this.#autoEntry(n, clipSet, w, side)), torsoLean: lean, sections: 'auto' };
  }

  /** Clip entry with automatic sections (ANIM_SETS shares around hit = hitAt x clip length) */
  #autoEntry(name, clipSet, w, side) {
    const dur = this.clips.get(name).duration;
    const d = this.stats?.defaults?.weapon ?? {};
    // a broken hitAt (> 1 or < 0) in the RTS data must not drop the clip (hit past the end -> applySections zeroes the marks)
    const rawHitAt = w?.hitAt ?? d.hitAt ?? ANIM_SETS.defaultHitAt;
    const hitAt = Number.isFinite(rawHitAt) ? Math.min(1, Math.max(0, rawHitAt)) : ANIM_SETS.defaultHitAt;
    const r = (x) => Number(x.toFixed(ANIM_SOURCE.sectionDecimals));
    const hit = r(hitAt * dur);
    const ready = r(hit * ANIM_SETS.readyShare);
    const end = Math.min(r(hit + (dur - hit) * ANIM_SETS.endShare), dur);
    const from = Math.min(ANIM_SETS.raiseFrom, ready);
    const entry = {
      clip: name,
      sections: { raise: { from, to: ready }, windup: { from: ready, to: hit }, shot: { from: hit, to: end } },
      origin: { set: clipSet, rtsWeapon: w?.id ?? null, attackTime: w?.attackTime ?? d.attackTime ?? ANIM_SETS.defaultAttackTime,
        hitAt, auto: true },
    };
    for (const p of applySections(entry, `auto ${clipSet}.${side}`)) console.warn(`[anim] ${p}`);
    return entry;
  }

  /** RTS classifyClipSides in Crew sides: 'armL' | 'armR' | 'both' per set clip; stats rules.combat.attackClipSides (RTS sides) wins */
  #classifySides() {
    const roots = this.data.roots;
    const subtree = (n) => { const s = new Set(); this.skeleton.getObjectByName(n)?.traverse((o) => s.add(o.name)); return s; };
    const arms = { armL: subtree(roots.armL), armR: subtree(roots.armR) };
    const a = new THREE.Quaternion();
    const b = new THREE.Quaternion();
    const motion = (clip, names) => {
      let total = 0;
      for (const t of clip.tracks) {
        if (!t.name.endsWith('.quaternion') || !names.has(t.name.slice(0, t.name.lastIndexOf('.')))) continue;
        for (let i = 4; i < t.values.length; i += 4) total += a.fromArray(t.values, i - 4).angleTo(b.fromArray(t.values, i));
      }
      return total;
    };
    const fixed = this.combat?.attackClipSides ?? {};   // RTS data: clip -> 'left' | 'right' (RTS Stats.js attackClipSideOf)
    const sides = new Map();
    for (const [name, clip] of this.clips) {
      if (!name.startsWith(ANIM_SETS.clipPrefix)) continue;
      const l = motion(clip, arms.armL);
      const r = motion(clip, arms.armR);
      const own = Math.max(l, r) < Math.min(l, r) * ANIM_SETS.bothArmsRatio ? 'both' : l > r ? 'armL' : 'armR';
      sides.set(name, RTS_SIDE[fixed[name]] ?? own);
    }
    return sides;
  }

  /** Load warnings: set clips of the skeleton that a measured set (data sets) neither measures nor skips */
  #setCoverage() {
    const out = [];
    for (const [set, s] of Object.entries(this.data.sets ?? {})) {
      if (set.startsWith('_') || !s || typeof s !== 'object') continue;
      const skip = new Set(s.skip ?? []);
      for (const side of ['armL', 'armR']) {
        const done = new Set((s[side] ?? []).map((e) => e.clip));
        for (const n of this.clipsForSet(set, side)) {
          if (!done.has(n) && !skip.has(n)) out.push(`set ${set} ${side}: clip "${n}" of the skeleton is not measured (sets.${set}.${side} or skip; dev/anim-lab.html)`);
        }
      }
    }
    return out;
  }

  /** New animator of a MechModel (binding of its type built on the first one) */
  createAnimator(model) {
    return new MechAnimator(this, model);
  }

  /** Binding of the model's type (built from this model's nodes the first time, then shared by every mech of the type) */
  bindingFor(model) {
    const type = model.mechType;
    let b = this.types.get(type);
    if (!b) { b = new TypeBinding(this, model); this.types.set(type, b); }
    return b;
  }

  /** Drops the cached clips (they hold no GPU data; the mechs animated with them must be gone) */
  dispose() {
    this.types = new WeakMap();
    this.attacks.clear();
    this.hoverClips.clear();   // [C84] (keyframe data only, no GPU data)
    // the skeleton GLB may carry helper meshes: free their GPU data (the skeleton is never added to a scene)
    this.skeleton?.traverse((o) => {
      o.geometry?.dispose();
      const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
      for (const m of mats) {
        for (const k of Object.keys(m)) if (m[k]?.isTexture) m[k].dispose();
        m.dispose();
      }
    });
    if (sharedLib === this) { sharedLib = null; shared = null; }
  }

  // ---- binding (load / first mech of a type only: allocates) -------------------------------------------------------

  /** Non-socket node children of a node (marked glTF nodes or the extra groups of a MechModel) */
  nodeChildren(o) {
    return o.children.filter((c) => c.userData.gltfNode && !this.skipPrefixes.some((p) => c.name.startsWith(p)));
  }

  /**
   * Pairs a part tree with a skeleton subtree (RTS bindTree). out: skeleton node name -> [entry]; entry = { name (target
   * node name), restP, restQ, skelRestInv, mode: 'node' | 'delta', pelvis, base }.
   */
  bindTree(partNode, skelNode, stops, out, rootEntry = null, boneMap = null) {
    const rest = partNode?.userData.rest;
    const skelRest = skelNode?.userData.rest;
    if (!rest || !skelRest) return;
    const entry = rootEntry ?? {
      name: partNode.name, mode: 'node', pelvis: false, base: null,
      restP: new THREE.Vector3().fromArray(rest.p),
      restQ: new THREE.Quaternion().fromArray(rest.q),
    };
    entry.skelRestInv = new THREE.Quaternion().fromArray(skelRest.q).invert();
    if (!out.has(skelNode.name)) out.set(skelNode.name, []);
    out.get(skelNode.name).push(entry);
    const skelKids = this.nodeChildren(skelNode).filter((n) => !stops.has(n.name));
    const used = new Set();
    const p = new THREE.Vector3();
    const s = new THREE.Vector3();
    for (const child of this.nodeChildren(partNode)) {
      // [C62] explicit pairing (V2 joint groups, data/models-v2.json bones): the named skeleton child, no distance check
      const named = boneMap && Object.hasOwn(boneMap, child.name) ? boneMap[child.name] : null;
      if (named) {
        const k = skelKids.find((n) => n.name === named && !used.has(n));
        if (k) { used.add(k); this.bindTree(child, k, stops, out, null, boneMap); }
        continue;   // not under this skeleton node: stays still (reported as unbound)
      }
      p.fromArray(child.userData.rest.p);
      let best = null;
      let bestDist = Infinity;
      for (const k of skelKids) {
        if (used.has(k)) continue;
        const d = p.distanceToSquared(s.fromArray(k.userData.rest.p));
        if (d < bestDist) { bestDist = d; best = k; }
      }
      // a node with no skeleton counterpart nearby (an extra gun, a turret) stays still instead of taking a wrong clip
      if (!best || bestDist > this.maxDist2) continue;
      used.add(best);
      this.bindTree(child, best, stops, out, null, boneMap);
    }
  }

  /**
   * Re-targets one skeleton clip onto the entries of a segment (a new AnimationClip whose tracks address target nodes by
   * name; resolved under the action's root). scale = metres per model unit (the torso base moves in metres).
   */
  retarget(src, entries, scale, name) {
    const tracks = [];
    const q = new THREE.Quaternion();
    const v = new THREE.Vector3();
    for (const t of src.tracks) {
      const dot = t.name.lastIndexOf('.');
      const list = entries.get(t.name.slice(0, dot));
      if (!list) continue;
      const prop = t.name.slice(dot + 1);
      for (const b of list) {
        if (prop === 'quaternion') {
          const out = t.values.slice();
          for (let i = 0; i < out.length; i += 4) {
            q.fromArray(out, i).multiply(b.skelRestInv);
            if (b.mode === 'node') q.multiply(b.restQ);
            else q.premultiply(FACING).multiply(FACING_INV);   // a change of the model frame, said in the arena frame
            q.toArray(out, i);
          }
          tracks.push(new THREE.QuaternionKeyframeTrack(`${b.name}.quaternion`, t.times, out));
        } else if (prop === 'position' && b.pelvis) {
          const out = t.values.slice();
          const ref = this.pelvisRef;
          for (let i = 0; i < out.length; i += 3) {
            v.set(out[i] - ref.x, out[i + 1] - ref.y, out[i + 2] - ref.z);
            if (b.mode === 'node') v.add(b.restP);                       // model units, inside the scaled wrap
            else v.multiplyScalar(scale).applyQuaternion(FACING).add(b.base);   // metres, arena frame
            v.toArray(out, i);
          }
          tracks.push(new THREE.VectorKeyframeTrack(`${b.name}.position`, t.times, out));
        }
      }
    }
    return new THREE.AnimationClip(name, src.duration, tracks);
  }
}

/** Bindings and re-targeted clips of one mech type */
class TypeBinding {
  constructor(lib, model) {
    this.lib = lib;
    this.scale = model.mechType.scale;
    this.clips = new Map();    // `${clip}|${segment}|${copy}` -> AnimationClip
    this.entries = {};         // segment -> Map(skeleton node name -> [entry])
    this.unbound = [];         // part nodes without a skeleton pair (dev page / tests)
    const roots = lib.data.roots;
    const skel = (n) => lib.skeleton.getObjectByName(n);
    const r = model.animRoots;
    const map = model.mechType.boneMap ?? null;   // [C62] V2: joint group -> skeleton node (data), else nearest rest position
    // legs: the pelvis node + the torso base group (follows the pelvis in the arena frame, pivot at the torso mount)
    const legs = new Map();
    const pelvisRest = r.legs.userData.rest ?? { p: [0, 0, 0], q: [0, 0, 0, 1] };   // unmarked (old library): see the check below
    if (!r.legs.userData.rest) console.warn(`[anim] ${model.mechType.id}: part nodes carry no rest pose (ModelLibrary must mark them)`);
    const pelvisEntry = { name: r.legs.name, mode: 'node', pelvis: true, base: null,
      restP: new THREE.Vector3().fromArray(pelvisRest.p), restQ: new THREE.Quaternion().fromArray(pelvisRest.q) };
    lib.bindTree(r.legs, skel(roots.legs), new Set([roots.torso]), legs, pelvisEntry, map);
    const follow = { name: ANIM_NODES.torsoBase, mode: 'delta', pelvis: true, base: model.torsoBase.position.clone(),
      restP: null, restQ: null, skelRestInv: pelvisEntry.skelRestInv };
    if (follow.skelRestInv) legs.get(roots.legs)?.push(follow);
    this.entries.legs = legs;
    // torso: the torso body's own rotation -> the lean group; its child nodes (head...) as they are
    const torso = new Map();
    const leanEntry = { name: ANIM_NODES.torsoLean, mode: 'delta', pelvis: false, base: null, restP: null, restQ: null };
    lib.bindTree(r.torso, skel(roots.torso), new Set([roots.armL, roots.armR]), torso, leanEntry, map);
    this.entries.torso = torso;
    // arms (Crew sides)
    for (const side of ['armL', 'armR']) {
      const m = new Map();
      lib.bindTree(r[side], skel(roots[side]), new Set(), m, null, map);
      this.entries[side] = m;
    }
    this.#checkNames(model);
    this.#findUnbound(model);
  }

  /** Re-targeted clip (cached); copy = 0 / 1 (two copies of one clip may play at once: pose cross-fade) or null when missing */
  clip(name, segment, copy = 0) {
    const key = `${name}|${segment}|${copy}`;
    let c = this.clips.get(key);
    if (c === undefined) {
      const src = this.lib.sourceClip(name);
      c = src ? this.lib.retarget(src, this.entries[segment], this.scale, key) : null;
      this.clips.set(key, c);
    }
    return c;
  }

  /** A name that is not unique under its action root would animate the wrong node: drop it (warned) */
  #checkNames(model) {
    const count = (root, name) => { let n = 0; root.traverse((o) => { if (o.name === name) n++; }); return n; };
    for (const seg of ANIM_SEGMENTS) {
      const root = seg === 'armL' || seg === 'armR' ? model[seg] : model.root;
      for (const [skelName, list] of this.entries[seg]) {
        const ok = list.filter((e) => count(root, e.name) === 1);
        if (ok.length !== list.length) console.warn(`[anim] ${model.mechType.id}: node name not unique in ${seg}, not animated`);
        if (ok.length) this.entries[seg].set(skelName, ok); else this.entries[seg].delete(skelName);
      }
    }
  }

  #findUnbound(model) {
    const bound = new Set();
    for (const seg of ANIM_SEGMENTS) for (const list of this.entries[seg].values()) for (const e of list) bound.add(e.name);
    const r = model.animRoots;
    for (const seg of ANIM_SEGMENTS) {
      r[seg].traverse((o) => {
        if (o === r.torso) return;   // the torso body itself drives the lean group
        if (o.userData.gltfNode && !this.lib.skipPrefixes.some((p) => o.name.startsWith(p)) && !bound.has(o.name)) {
          this.unbound.push(`${seg}:${o.name}`);
        }
      });
    }
  }
}
