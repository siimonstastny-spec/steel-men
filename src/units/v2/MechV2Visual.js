// Steel Men – [V2R-W1] V2 robot drawn over a ModularMech (docs/notes/v2r-w1.md). DISPLAY ONLY.
// [OL1-W3] The simulation body is data (MechPart.object = empty nodes placed from data/mechSim.json: muzzles, radius, aim
// height, mounts; no meshes, no GLB). This visual never writes a transform of it and never calls updateMatrixWorld /
// getWorldPosition on it: pose() runs in the scene's onBeforeRender (MechV2Batcher), after the renderer refreshed every
// matrixWorld, and only READS the rig nodes' matrixWorld (part.object's only without a rig).
//
// Kinematics (per V2 joint, world space, s = faction scale):
//   part root (pelvis / torso / upper arm): rotation = the bound rig node's rotation relative to its rest pose
//     (node.matrixWorld × restInverse, mirror of a mirrored stand-in arm cancels out), position = the V2 attach point:
//     legs at their own rest place (feet on the ground) moved like the rig pelvis; torso at the legs' waist; arms at the
//     torso's shoulder pivots – so V2 parts always join at V2 pivots, whatever the stand-in proportions are.
//   child joint: position = parent × (pivot − parent pivot), rotation = its rig node's rotation relative to rest.
//   fixed joint (piston, node without a rig counterpart): parent × its rest offset.
// API for W2 (holograms, wrecks, pistons, shield, muzzles): see jointWorld / socketWorld / onPose / lod in the note.
// [V2R-W2b] pistons (pst_*) aim at each other after the joints (solvePistons), the shield cover (MechV2Shield) replaces the
// rig node matrices of the torso and arms in the V2 pose only (V2Slot.over), cloak (setCloaked), wrecks (MechV2PartView).
import * as THREE from 'three';
import { TEAMS, MECH_V2, ANIM_V2, SHOT_ORIGIN_V2, PART_FX } from '../../config.js';
import { V2_SLOTS, SLOT_SIDE, partModel, partAsset } from './MechV2Assets.js';
import { mechV2BatcherFor } from './MechV2Batcher.js';
import { createMechV2Shield } from './MechV2Shield.js';
import { createMechV2Motion } from './MechV2Motion.js';

let shieldWarned = false; // [V2R-W5] a shield build error is logged once
let motionWarned = false; // [NM3-W1] the same for the moving nodes (display only: never interrupts a simulation step)
function warnMotion(err) {
  if (motionWarned) return;
  motionWarned = true;
  console.warn('[MechV2] part motion', err);
}
const HEADER_TEXELS = 2;
const PST = MECH_V2.pistons;
const NATIVE = MECH_V2.nativePaint;
const LUMA_R = 0.2126; // Rec. 709 luminance weights of linear RGB (as MECH_V2.nativePaint)
const LUMA_G = 0.7152;
const LUMA_B = 0.0722;
const ONE = new THREE.Vector3(1, 1, 1);
const _m = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _v = new THREE.Vector3();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _axis = new THREE.Vector3();
const _r = new THREE.Matrix4();
const _white = new THREE.Color(1, 1, 1);

/** Team paint of the V2 team material: the owner's colour (linear), luminance kept readable (GlbSkin 'native' rule) */
function nativePaint(color, out) {
  out.set(color);
  const lum = LUMA_R * out.r + LUMA_G * out.g + LUMA_B * out.b;
  if (lum < NATIVE.minLum) out.lerp(_white, (NATIVE.minLum - lum) / (1 - lum));
  else if (lum > NATIVE.maxLum) out.multiplyScalar(NATIVE.maxLum / lum);
  return out;
}

/** [AN1-F7 muzzle] Indices of an asset's launch sockets (SHOT_ORIGIN_V2.socketPattern), sorted by socket name; slot build only */
function launchSockets(asset) {
  const list = asset.sockets;
  const out = [];
  for (let i = 0; i < list.length; i++) if (SHOT_ORIGIN_V2.socketPattern.test(list[i].name)) out.push(i);
  out.sort((a, b) => (list[a].name < list[b].name ? -1 : list[a].name > list[b].name ? 1 : 0));
  return out;
}

/** Rest transform of an object relative to the mech (glTF rest pose of rig nodes, current TRS of the rest) */
export function restInMech(obj, mech, out) {
  out.identity();
  for (let o = obj; o && o !== mech; o = o.parent) {
    const r = o.userData.rest;
    _m.compose(r ? _p.fromArray(r.p) : _p.copy(o.position), r ? _q.fromArray(r.q) : _q.copy(o.quaternion), o.scale);
    out.premultiply(_m);
  }
  return out;
}

/** One mounted part drawn by V2: its asset, joint matrices and block in the joint texture */
export class V2Slot {
  constructor(visual, slot, part, path, asset) {
    this.visual = visual;
    this.slot = slot;
    this.part = part;
    this.path = path;
    this.asset = asset;
    asset.users++;            // [V2R-W2b] releaseUnusedMechV2Assets keeps a model while a slot draws it
    this.released = false;
    this.visible = true;
    this.reveal = 0;          // [CHASSIS] cut at a world height (MechV2Batcher variant 'reveal'); 0 = whole part
    this.base = 0;            // first texel of the block (MechV2Batcher packs the visible blocks every frame)
    this.texels = HEADER_TEXELS + asset.joints.length * 4;
    this.items = [];          // instanced group items (one per batch of the drawn level)
    this.drawnLod = -1;
    this.paint = new THREE.Color();
    this.paintSource = null;  // team colour the paint was computed from
    this.scale = asset.scale;
    this.scaleV = new THREE.Vector3(asset.scale, asset.scale, asset.scale);
    this.world = asset.joints.map(() => new THREE.Matrix4()); // joint world matrices (W2: read after onPose)
    this.nodes = [];          // rig node per joint (null = follows its parent)
    this.restInv = [];        // inverse rest (mech space) of each rig node
    this.over = asset.joints.map(() => null); // [V2R-W2b] world matrix used instead of the rig node's (shield cover)
    this.rootK = new THREE.Matrix4(); // root without a V2 parent: restInverse × T(rest position) × S(s)
    this.restPos = new THREE.Vector3();
    // [AN1-F7 muzzle] launch sockets of the asset (indices into asset.sockets, name order) – drawn shot origin
    this.muzzles = launchSockets(asset);
    // [NM3-W1] per joint, set by MechV2Motion (null = rest pose, emission as in the model): shift along / turn about the
    // node's own +Y (file units / rad) of a fixed joint, emission factor
    this.slide = null;
    this.turn = null;
    this.glow = null;
  }

  itemFor(k) {
    return (this.items[k] ??= { slot: this, group: null, index: -1 });
  }

  /** [V2R-W2b] The slot no longer draws (rebuild / dispose): its instances leave, the model may be released */
  release() {
    if (this.released) return;
    this.released = true;
    for (const it of this.items) it.group?.remove(it);
    this.asset.users--;
  }

  /**
   * Binds the joints to the mech's MechRig clone (MechAnimatorV2.rig) by node name (MECH_V2.bones); allocates: rebuild
   * only. Without a rig (MechRig failed to load) the part root follows the stand-in part and the joints stay at rest.
   */
  bind(mech) {
    const part = this.part;
    const rig = ANIM_V2.enabled ? (mech.animator?.inner ?? mech.animator)?.rig ?? null : null;
    const joints = this.asset.joints;
    for (let i = 0; i < joints.length; i++) {
      const bone = joints[i].bone;
      const rigNode = rig && bone ? rig.getObjectByName(bone) ?? null : null;
      const node = rigNode ?? (i === 0 ? part.object : null);
      this.nodes[i] = node;
      this.restInv[i] = node ? restInMech(node, mech, new THREE.Matrix4()).invert() : null;
    }
  }
}

// ---------------------------------------------------------------- shared per-frame steps (MechV2Visual, MechV2PartView)

/** Packs the visible slot blocks from texel `offset`; returns the next free texel */
export function assignSlotBases(list, offset) {
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    if (!s.visible) continue;
    if (s.base !== offset) {
      s.base = offset;
      for (let k = 0; k < s.items.length; k++) if (s.items[k].group) s.items[k].group.setBase(s.items[k]);
    }
    offset += s.texels;
  }
  return offset;
}

/** [NM3-W1] M × turn `a` (rad) about the local +Y × shift `d` along it; elements only, no allocation */
function moveLocalY(M, a, d) {
  const e = M.elements;
  if (d !== 0) { e[12] += e[4] * d; e[13] += e[5] * d; e[14] += e[6] * d; }
  if (a === 0) return;
  const c = Math.cos(a);
  const s = Math.sin(a);
  for (let i = 0; i < 3; i++) {
    const x = e[i];
    const z = e[8 + i];
    e[i] = x * c - z * s;
    e[8 + i] = x * s + z * c;
  }
}

/** Joint world matrices of a slot (root = object whose matrixWorld stands in for a missing root rig node) */
function poseSlot(s, root, parentM, attach) {
  const joints = s.asset.joints;
  const over = s.over;
  for (let j = 0; j < joints.length; j++) {
    const J = s.world[j];
    const jt = joints[j];
    const node = s.nodes[j];
    if (j === 0) {
      J.multiplyMatrices(over[0] ?? (node ?? root).matrixWorld, s.rootK);
      if (parentM) { _p.copy(attach).applyMatrix4(parentM); J.setPosition(_p); }
      continue;
    }
    const P = s.world[jt.parent];
    if (jt.fixed) {
      J.multiplyMatrices(P, jt.local);
      if (s.turn !== null) moveLocalY(J, s.turn[j], s.slide[j]); // [NM3-W1] barrels, whip links, drill …
      continue;
    }
    _p.copy(jt.offset).applyMatrix4(P);
    if (node) {
      J.multiplyMatrices(over[j] ?? node.matrixWorld, s.restInv[j]);
      J.decompose(_v, _q, _s);
      J.compose(_p, _q, ONE).scale(_s.multiply(s.scaleV));
    } else {
      J.copy(P).setPosition(_p);
    }
  }
}

/**
 * [V2R-W2b] Turns the +Y axis of joint matrix M (origin `from`) towards `to`, keeping its roll as far as possible (shortest
 * rotation); stretchLength > 0 scales the +Y column to (distance / stretchLength) – hoses / bellows.
 */
function aimY(M, from, to, stretchLength) {
  _v.subVectors(to, from);
  const len = _v.length();
  if (len < PST.minLength) return;
  _v.divideScalar(len);
  _axis.setFromMatrixColumn(M, 1);
  const sy = _axis.length();
  if (sy < PST.minLength) return;
  _axis.divideScalar(sy);
  _q.setFromUnitVectors(_axis, _v);
  _r.makeRotationFromQuaternion(_q);
  M.setPosition(0, 0, 0).premultiply(_r).setPosition(from);
  if (stretchLength > 0) {
    const k = len / (stretchLength * sy);
    const e = M.elements;
    e[4] *= k; e[5] *= k; e[6] *= k;
  }
}

/** [V2R-W2b] Pistons of a posed slot follow their joints (RIG-V2.md §3); joint matrices only, no allocation */
export function solvePistons(s) {
  const list = s.asset.pistons;
  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    const A = s.world[p.a];
    const B = s.world[p.b];
    _a.setFromMatrixPosition(A);
    _b.setFromMatrixPosition(B);
    if (p.kind === 'stretch') aimY(A, _a, _b, p.fileLength);
    else aimY(A, _a, _b, 0);
    if (p.kind === 'piston') aimY(B, _b, _a, 0);
  }
}

/** Writes a slot block: header (team paint, highlight, darkness, emission, [V2R-W2b] cloak, [CHASSIS] reveal) + joint matrices */
export function writeSlot(s, data, team, highlighted, darkness, cloak) {
  if (team !== s.paintSource) { s.paintSource = team; nativePaint(team ?? 0xffffff, s.paint); }
  let o = s.base * 4;
  data[o] = s.paint.r;
  data[o + 1] = s.paint.g;
  data[o + 2] = s.paint.b;
  data[o + 3] = highlighted ? 1 : 0;
  data[o + 4] = 1 - darkness;
  data[o + 5] = darkness > 0 ? 0 : 1;
  data[o + 6] = cloak;
  data[o + 7] = s.reveal;
  o += HEADER_TEXELS * 4;
  const glow = s.glow; // [NM3-W1] element 3 of the affine matrix = emission factor − 1 (MechV2Batcher shader)
  for (let j = 0; j < s.world.length; j++, o += 16) {
    data.set(s.world[j].elements, o);
    data[o + 3] = glow === null ? 0 : glow[j] - 1;
  }
}

/**
 * V2 drawing of one mech (mech.procModel while drawn): setHighlighted, setPartVisible, setTeamColor, setDarkness, covers,
 * tick, dispose. [OL1-W5] the old GlbSkin code is gone; muzzle flashes: MechV2MuzzleFx.
 */
export class MechV2Visual {
  constructor(mech, race, teamColor) {
    this.mech = mech;
    this.race = race;
    this.isMechV2 = true;
    this.highlighted = false;
    this.darkness = 0;
    this.teamColor = teamColor;
    this.slots = {};          // slot -> V2Slot
    this.slotList = [];       // the same, in V2_SLOTS order (legs, torso, arms: parents first)
    this.covered = new Set(); // MechParts drawn by V2
    this.key = '';
    this.batcher = null;      // MechV2Batcher while registered
    this.lod = -1;            // current LOD (batcher), -1 = not decided yet
    this.forceLod = -1;       // console / test: fixed LOD (−1 = by distance)
    this.shown = false;       // instances placed this frame
    this.layoutDirty = true;
    this.dist2 = 0;
    this.animV2 = null;       // [AN1-F7] MechAnimatorV2 whose rig this visual reads (#setupRigV2)
    this.rank = 0;
    this.poseHooks = [];      // W2: fn(visual) after the joint matrices, before they are written
    this.cloak = 0;           // [V2R-W2b] 0..1 (ModularMech → setCloaked); > 0 = transparent variant, no shadow
    this.shield = null;       // [V2R-W2b] MechV2Shield when an arm holds a shield
    this.motion = null;       // [NM3-W1] MechV2Motion when a part has moving / glowing nodes
    this.rustTime = 0;        // [NM3-W1] s until the next flake of rust (armour shred)
  }

  /** Key of the current part combination (MechPart objects + models) */
  partKey() {
    let key = '';
    for (const slot of V2_SLOTS) key += `${this.mech.parts[slot]?.object.uuid ?? '-'}|`;
    return key;
  }

  /**
   * [AN1-F7] V2 animator: rig clone scale = the legs' faction scale, leg set for the leg retarget (pivots of the legs'
   * V2 file, pelvis-local, +X side; s = hip height / rig hip height). Must run before the slots bind (rest matrices).
   */
  #setupRigV2(m) {
    const anim = ANIM_V2.enabled ? (m.animator?.inner ?? m.animator) : null;
    this.animV2 = anim?.rig ? anim : null;
    if (!anim?.rig) return;
    const legs = m.parts.legs;
    const path = legs ? partModel(legs, 'legs', m.race) : null;
    const asset = path ? partAsset(path) : null;
    if (!asset) { anim.setLegSet(null); return; }
    anim.setRigScale(asset.scale);
    const J = asset.joints;
    const find = (seg) => J.find((j) => j.seg === seg && (j.side === 'plusX' || j.side === null))?.pivot ?? null;
    const pelvis = J.find((j) => j.seg === 'pelvis')?.pivot ?? null;
    const hip = find('thigh'), knee = find('shin'), ankle = find('foot');
    if (!pelvis || !hip || !knee || !ankle) { anim.setLegSet(null); return; }
    const rel = (v) => new THREE.Vector3(Math.abs(v.x - pelvis.x), v.y - pelvis.y, v.z - pelvis.z);
    anim.setLegSet({ s: (hip.y - asset.minY) / ANIM_V2.rigHipHeight, hip: rel(hip), knee: rel(knee), ankle: rel(ankle) });
  }

  /** Rebuilds the slots for the mech's current parts (part swap); every mounted part must have a loaded V2 model */
  rebuild() {
    const m = this.mech;
    const key = this.partKey();
    if (key === this.key) return;
    this.key = key;
    this.covered.clear();
    const old = this.slotList;
    this.slots = {};
    this.slotList = [];
    this.#setupRigV2(m);
    for (const slot of V2_SLOTS) {
      const part = m.parts[slot];
      if (!part) continue;
      const path = partModel(part, slot, m.race);
      const asset = path ? partAsset(path) : null;
      if (!asset) continue;
      const s = new V2Slot(this, slot, part, path, asset);
      s.bind(m);
      this.slots[slot] = s;
      this.slotList.push(s);
      this.covered.add(part);
    }
    this.#restPositions();
    for (const s of old) s.release(); // [V2R-W2b] instances leave, the model's user count drops
    if (this.batcher) {
      this.shown = false;
      this.layoutDirty = true;
    }
    this.shield?.dispose(); // [V2R-W2b] the shield side / rig nodes follow the parts
    try {
      this.shield = createMechV2Shield(this);
    } catch (err) { // [V2R-W5] display only: no shield instead of an interrupted simulation step
      this.shield = null;
      if (!shieldWarned) { shieldWarned = true; console.warn('[MechV2] shield', err); }
    }
    this.motion?.dispose(); // [NM3-W1] moving nodes of the new parts
    try {
      this.motion = createMechV2Motion(this);
    } catch (err) {
      this.motion = null;
      warnMotion(err);
    }
  }

  // Rest position (mech space) of every part root – used when the parent part is missing (and for the legs always)
  #restPositions() {
    const { legs } = this.slots;
    if (legs) {
      const P = legs.asset.pivots.pelvis;
      legs.restPos.set(P.x * legs.scale, (P.y - legs.asset.minY) * legs.scale, P.z * legs.scale);
    }
    for (const s of this.slotList) {
      if (s !== legs) { // fallback: the rig node's rest place
        const node = s.nodes[0];
        if (node) _m.copy(s.restInv[0]).invert(); else _m.identity();
        s.restPos.setFromMatrixPosition(_m);
      }
      if (s.restInv[0]) s.rootK.copy(s.restInv[0]); else s.rootK.identity();
      s.rootK.multiply(_m.compose(s.restPos, _q.identity(), s.scaleV));
    }
  }

  /** The visual draws this part (its stand-in meshes stay hidden) */
  covers(part) { return this.covered.has(part); }

  setPartVisible(slot, visible) {
    const s = this.slots[slot];
    if (!s || s.visible === visible) return;
    s.visible = visible;
    this.layoutDirty = true;
  }

  setHighlighted(on) { this.highlighted = on; }
  setTeamColor(color) { this.teamColor = color; }
  setDarkness(d) { this.darkness = d; }

  /**
   * [V2R-W2b] Cloak look 0..1 (ModularMech calls it every step, idempotent): transparent material variant with the
   * cloak tint, no shadow – like the procedural robot (ProcUnit.setCloaked). Display only.
   */
  setCloaked(v) {
    let c = v < 0 ? 0 : v > 1 ? 1 : v;
    if (this.motion !== null && this.motion.fade > c) c = this.motion.fade; // [NM3-W1] phase legs: the robot fades while it blinks
    if (c === this.cloak) return;
    if ((c > 0) !== (this.cloak > 0)) this.layoutDirty = true; // other material variant
    this.cloak = c;
  }

  /**
   * Every simulation step (ProcMechVisual.tick): joins the scene's batcher once the mech is in a scene.
   * [V2R-W2b] dt = simulation step (s): advances the shield cover (state from the mech, read only).
   */
  tick(dt = 0) {
    this.shield?.tick(dt);
    try { // [NM3-W1]
      this.motion?.tick(dt);
      this.#rust(dt);
    } catch (err) { warnMotion(err); }
    if (this.batcher) return;
    let root = this.mech;
    while (root.parent) root = root.parent;
    if (root.isScene) mechV2BatcherFor(root).add(this);
  }

  /** [NM3-W1] One attack of a weapon part begins (MechV2MuzzleFx.attack, simulation step): its nodes start to move */
  partAttack(part, stats, duration, shots) {
    try { this.motion?.attack(part, stats, duration, shots); } catch (err) { warnMotion(err); }
  }

  // [NM3-W1] Armour eaten away (StatusEffects.activeShred, read only): flakes of rust fall off the hull while it lasts
  #rust(dt) {
    const m = this.mech;
    if (!this.shown || m.destroyed || !(m.status?.activeShred > 0)) return;
    this.rustTime -= dt;
    if (this.rustTime > 0) return;
    this.rustTime = PART_FX.shred.every;
    const fx = m.world?.effects;
    if (fx && !fx.headless) fx.partFx?.rust(m);
  }

  /** Can be drawn now (in a scene, visible, legs mounted) */
  drawable() {
    const m = this.mech;
    return m.visible && m.parent !== null && !m.removed && !!this.slots.legs;
  }

  /** Packs the visible slot blocks from texel `offset`; returns the next free texel (batcher, per frame) */
  assignBases(offset) { return assignSlotBases(this.slotList, offset); }

  /** Computes the joint world matrices and writes the blocks into the joint texture data (render side, per frame) */
  pose(data) {
    // [AN1-F7] V2 animator: pose the MechRig now (render side, thinned by distance / GRAPHICS), then read it
    if (this.animV2) this.animV2.renderStep(Math.sqrt(this.dist2), true);
    this.poseJoints();
    this.motion?.place(); // [NM3-W1] harpoon and drones in the world, held effects of this frame
    for (let i = 0; i < this.poseHooks.length; i++) this.poseHooks[i](this);
    const list = this.slotList;
    for (let i = 0; i < list.length; i++) if (list[i].visible) this.#write(list[i], data);
  }

  /**
   * Joint world matrices of every slot from the rig (read only): [V2R-W2b] shield cover first (V2Slot.over), pistons
   * last. Render side per frame; also once when a wreck takes over a slot's pose (MechV2PartView).
   */
  poseJoints() {
    const { legs, torso } = this.slots;
    const list = this.slotList;
    const level = this.batcher?.level ?? 'high';
    if (this.shield) this.shield.apply(this.lod <= (MECH_V2.shield.maxLod[level] ?? 0));
    this.motion?.pose(level); // [NM3-W1] shifts, turns and emission of the moving nodes for this frame
    for (let i = 0; i < list.length; i++) {
      const s = list[i]; // hidden slots are posed too (a hologram hides the legs, the torso still stands on them)
      let parentM = null;
      let attach = null;
      if (s.slot === 'torso' && legs) { parentM = legs.world[0]; attach = _v.copy(legs.asset.pivots.waist).sub(legs.asset.pivots.pelvis); }
      else if ((s.slot === 'leftArm' || s.slot === 'rightArm') && torso) {
        parentM = torso.world[0];
        const t = torso.asset.pivots;
        attach = _v.copy(SLOT_SIDE[s.slot] === 'plusX' ? t.shoulderPlusX : t.shoulderMinusX).sub(t.waist);
      }
      poseSlot(s, this.mech, parentM, attach);
    }
    const maxLod = PST.maxLod[level] ?? 0; // [V2R-W2b] moving pistons only near (RIG-V2.md §3), static farther
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      if (s.asset.pistons.length && s.drawnLod >= 0 && s.drawnLod <= maxLod) solvePistons(s);
    }
  }

  #write(s, data) {
    const own = this.mech.paintTeam ?? this.mech.team;
    const team = TEAMS[s.part.paintTeam ?? own]?.color ?? TEAMS[own]?.color ?? this.teamColor;
    writeSlot(s, data, team, this.highlighted, this.darkness, this.cloak);
  }

  // ---------------------------------------------------------------- W2 API

  /** World matrix of a joint of a slot ('pelvis', 'thigh:plusX', 'torso', 'upper', 'fore', 'fist', 'pst_…'), or null */
  jointWorld(slot, name) {
    const s = this.slots[slot];
    const i = s?.asset.jointByName.get(name);
    return i === undefined ? null : s.world[i];
  }

  /** World matrix of a V2 socket (out = Matrix4; false when the slot / socket is missing). Valid after pose (render side). */
  socketWorld(slot, name, out) {
    const s = this.slots[slot];
    if (!s) return false;
    const list = s.asset.sockets;
    for (let i = 0; i < list.length; i++) {
      if (list[i].name !== name) continue;
      out.multiplyMatrices(s.world[list[i].joint], list[i].matrix);
      return true;
    }
    return false;
  }

  /**
   * [AN1-F7 muzzle] World position of launch socket `index` (index % count) of the V2 slot drawing `part`, from the joint
   * matrices of the last drawn pose (read only, no allocation). False when the part is not drawn by V2, its slot is hidden,
   * the visual is not placed, the pose is stale (poseFresh) or its model has no launch socket – the caller keeps the
   * simulated muzzle. dir (optional): barrel axis = the socket's local +Y, normalised (world).
   * @param {object} part  MechPart of the weapon   @param {number} index  shot number in the burst   @param {THREE.Vector3} out
   * @param {THREE.Vector3} [dir]
   */
  muzzleWorld(part, index, out, dir = null) {
    if (!this.poseFresh()) return false;
    const s = this.slotOfPart(part);
    if (!s || !s.visible) return false;
    if (this.motion?.shotStart(s, index, out)) return true; // [NM3-W1] a drone in the air fires, not its cell (no `dir`)
    if (!s.muzzles.length) return false;
    const sock = s.asset.sockets[s.muzzles[index % s.muzzles.length]];
    _m.multiplyMatrices(s.world[sock.joint], sock.matrix);
    out.setFromMatrixPosition(_m);
    if (dir) dir.setFromMatrixColumn(_m, 1).normalize();
    return true;
  }

  /**
   * [AN1-F7 muzzle] The joint matrices show the mech now: placed, and with the V2 animator its render step has not fallen
   * behind the game time by more than SHOT_ORIGIN_V2.maxPoseLag (off screen it is not posed at all). Game time only.
   */
  poseFresh() {
    if (!this.shown) return false;
    const a = this.animV2;
    return !a || (a.posed && a.gameTime - a.consumed <= SHOT_ORIGIN_V2.maxPoseLag);
  }

  /** W2: fn(visual) runs every drawn frame after the joints are computed (pistons, shield); returns unsubscribe */
  onPose(fn) {
    this.poseHooks.push(fn);
    return () => { const i = this.poseHooks.indexOf(fn); if (i >= 0) this.poseHooks.splice(i, 1); };
  }

  /** LOD level drawn for a slot (−1 = not drawn) */
  slotLod(slot) { return this.shown ? this.slots[slot]?.drawnLod ?? -1 : -1; }

  /** [V2R-W2b] The V2Slot drawing a part (wrecks take its last pose over), or null */
  slotOfPart(part) {
    for (let i = 0; i < this.slotList.length; i++) if (this.slotList[i].part === part) return this.slotList[i];
    return null;
  }

  dispose() {
    this.batcher?.remove(this);
    this.shield?.dispose();
    this.shield = null;
    this.motion?.dispose();
    this.motion = null;
    for (const s of this.slotList) s.release();
    this.slots = {};
    this.slotList = [];
    this.covered.clear();
    this.poseHooks.length = 0;
    this.key = '';
  }
}
