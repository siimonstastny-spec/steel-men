// Mech built from the RTS parts (block C2M): legs -> torso -> two arms, assembled by the RTS sockets.
// Created by ModelLibrary.createMech(typeId, teamColor); one MechType per mech type (measured once), one MechModel per mech.
//
// Frame of the result (arena frame): metres, origin on the ground in the middle of the torso mount, -Z = front,
// +X = the pilot's right. Nodes (all direct handles, no lookups needed per frame):
//   root                     put it at the mech position, rotate it only if you want the whole mech turned
//   root.legs                legs group, rotation.y = leg yaw
//   legs.legL / legs.legR    thigh nodes with shin and foot (hip joints), rotation.x swings the leg (see setPose)
//   root.torso               torso group at the torso mount, rotation.y = torso yaw (a SIBLING of legs, so give it the
//                            world yaw, i.e. legYaw + twist, when root itself is not turned)
//   torso.armL / torso.armR  arm groups at the shoulders, rotation.x raises the arm (0 = hanging down, + = forward / up)
//
// [C18] setCosmetics({ head: 'bunny_ears' }, cosmeticLibrary) attaches cosmetic pieces to the torso group (looks only; mount points
// measured once per type: MechType.cosmeticAnchors / cosmeticUnit), setCosmeticsVisible(false) hides them (graphics level).
// Geometry and base materials are shared through the ModelLibrary (never disposed here). Team colour is a shared material
// per (source material, colour). A part that is damaged or flashing gets its own material copies on first use (rare).
import * as THREE from 'three';
import { MECH_SHAPE, MECH_MODEL, MODEL_FACING_YAW, MODEL_SOCKETS } from '../../config.js';
import { COSMETICS_VIEW } from '../../config/cosmetics.js';   // [C18] until config.js re-exports it
import { measureTree, nodePosition, requireNode } from './measure.js';

/** Part names of setDamage / setFlash / setPartVisible. legs = the hull (pelvis) only, legL / legR = the legs, torso = the torso body */
export const MECH_PARTS = ['legs', 'legL', 'legR', 'torso', 'armL', 'armR'];

const Y_AXIS = new THREE.Vector3(0, 1, 0);
const DAMAGED = new THREE.Color(MECH_MODEL.damagedColor);
const FLASH = new THREE.Color(MECH_MODEL.flashColor);
const clamp01 = (v) => (v > 0 ? (v < 1 ? v : 1) : 0);
const DEG = Math.PI / 180;
const _cosOffset = new THREE.Vector3();

/**
 * [C18] Mount points of the cosmetic slots in the model space of the torso (RTS units, before the facing turn / scale), measured
 * once per type: head = top centre of the bounds of the head node (*_Head), else the top centre of the torso; back = the back face
 * of the torso; shoulderL / shoulderR = above the arm sockets. unit = the head height (placeholder pieces are sized by it).
 */
function cosmeticAnchors(roots, torsoBox, shoulderL, shoulderR, armL, armR) {
  const V = COSMETICS_VIEW;
  let head = null;
  roots.torso.traverse((o) => { if (!head && o !== roots.torso && o.name.endsWith(V.headNodeSuffix)) head = o; });
  const headBox = head ? measureTree(head).box : null;
  const useHead = headBox && !headBox.isEmpty();
  const torsoHeight = torsoBox.max.y - torsoBox.min.y;
  const unit = useHead ? headBox.max.y - headBox.min.y : torsoHeight * V.fallbackHeadShare;
  const box = useHead ? headBox : torsoBox;
  const centre = (b) => [(b.min.x + b.max.x) / 2, (b.min.z + b.max.z) / 2];
  const [hx, hz] = centre(box);
  const [tx] = centre(torsoBox);
  const anchors = {
    head: new THREE.Vector3(hx, box.max.y, hz),
    back: new THREE.Vector3(tx, torsoBox.min.y + torsoHeight * V.backDepthShare, torsoBox.min.z),   // the RTS models face +Z
    // the arm sockets: above the top of the arm (the pilot's left arm sits at model +x)
    shoulderL: new THREE.Vector3(shoulderL.x, shoulderL.y + Math.max(0, armL.box.max.y), shoulderL.z),
    shoulderR: new THREE.Vector3(shoulderR.x, shoulderR.y + Math.max(0, armR.box.max.y), shoulderR.z),
  };
  return { anchors, unit: unit > 0 ? unit : torsoHeight * V.fallbackHeadShare };
}

/** One mech type: measured parts, scale to metres and the numbers the view / sim may want (info) */
export class MechType {
  /**
   * @param {string} id
   * @param {object} def   catalog entry (data/models.json mechTypes.<id>)
   * @param {{legs: THREE.Object3D, torso: THREE.Object3D, armL: THREE.Object3D, armR: THREE.Object3D}} roots  loaded source trees
   * @param {import('./ModelLibrary.js').ModelLibrary} library
   * @param {number} [height]  mech height in metres (default MECH_SHAPE.height)
   */
  constructor(id, def, roots, library, height = MECH_SHAPE.height) {
    this.id = id;
    this.def = def;
    this.roots = roots;
    this.library = library;

    const legs = measureTree(roots.legs);
    const torso = measureTree(roots.torso);
    const armL = measureTree(roots.armL);
    const armR = measureTree(roots.armR);

    // model space (RTS units): torso mount in the legs, shoulders in the torso, hips
    this.mount = nodePosition(requireNode(roots.legs, MODEL_SOCKETS.torso, `${id} legs`), new THREE.Vector3());
    this.shoulderL = nodePosition(requireNode(roots.torso, def.armL.socket, `${id} torso`), new THREE.Vector3());
    this.shoulderR = nodePosition(requireNode(roots.torso, def.armR.socket, `${id} torso`), new THREE.Vector3());
    if (this.shoulderL.x <= this.shoulderR.x) {
      console.warn(`[models] ${id}: armL socket is not at model +x (the left arm would be on the wrong side)`);
    }
    const hipA = nodePosition(requireNode(roots.legs, def.legs.legNodes[0], `${id} legs`), new THREE.Vector3());
    const hipB = nodePosition(requireNode(roots.legs, def.legs.legNodes[1], `${id} legs`), new THREE.Vector3());
    const hipY = (hipA.y + hipB.y) / 2;

    const minY = legs.box.min.y;
    const modelHeight = this.mount.y + torso.box.max.y - minY;
    const s = height / modelHeight;
    this.scale = s;

    // where the legs wrap sits so that the torso mount is the origin of x / z and the feet stand on y = 0
    this.legsOffset = new THREE.Vector3().copy(this.mount).multiplyScalar(s).applyAxisAngle(Y_AXIS, MODEL_FACING_YAW).negate();
    this.legsOffset.y = -minY * s;
    this.torsoPivotY = (this.mount.y - minY) * s;

    // [C18] cosmetic mount points (model space of the torso) and the head unit
    const cos = cosmeticAnchors(roots, torso.box, this.shoulderL, this.shoulderR, armL, armR);
    this.cosmeticAnchors = cos.anchors;
    this.cosmeticUnit = cos.unit;

    const span = (this.shoulderL.x + armL.box.max.x) - (this.shoulderR.x + armR.box.min.x);
    const legsWidth = legs.box.max.x - legs.box.min.x;
    const torsoWidth = torso.box.max.x - torso.box.min.x;
    const depth = Math.max(legs.box.max.z - legs.box.min.z, torso.box.max.z - torso.box.min.z);
    this.info = Object.freeze({
      scale: s,                                              // metres per model unit
      height,                                                // head top above the ground
      hipY: (hipY - minY) * s,                               // leg swing pivot height
      torsoPivotY: this.torsoPivotY,                         // torso group height (torso yaw axis)
      shoulderY: (this.mount.y + (this.shoulderL.y + this.shoulderR.y) / 2 - minY) * s,   // arm pivot height
      shoulderX: Math.abs(this.shoulderL.x - this.shoulderR.x) * s / 2,                  // arm pivot distance from the axis
      armLength: (armL.box.max.y - armL.box.min.y) * s,
      width: Math.max(span, legsWidth, torsoWidth) * s,
      legsWidth: legsWidth * s,
      torsoWidth: torsoWidth * s,
      depth: depth * s,
    });
  }

  /** New mech of this type in the given team colour (0xRRGGBB / '#rrggbb' / THREE.Color) */
  create(teamColor = MECH_MODEL.defaultTeamColor) {
    return new MechModel(this, teamColor);
  }
}

export class MechModel {
  #type;
  #slots = { legs: [], legL: [], legR: [], torso: [], armL: [], armR: [] };
  #damage = { legs: 0, legL: 0, legR: 0, torso: 0, armL: 0, armR: 0 };
  #flash = { legs: 0, legL: 0, legR: 0, torso: 0, armL: 0, armR: 0 };
  #owned = [];            // per-mech material copies (damage / flash), disposed with the mech
  #teamColor = new THREE.Color();
  // [C18] cosmetics: wanted map, the library of the pieces, attached groups and their meshes (shared geometry / materials)
  #cosWanted = null;
  #cosLibrary = null;
  #cosGroups = [];
  #cosMeshes = [];        // { mesh, src } (src = the piece material, re-painted on a team colour change)
  #cosVisible = true;
  #disposed = false;

  constructor(type, teamColor) {
    this.#type = type;
    this.info = type.info;
    const s = type.scale;
    const def = type.def;

    this.root = new THREE.Group();
    this.root.name = 'mech';

    // legs
    this.legs = new THREE.Group();
    this.legs.name = 'legs';
    this.root.add(this.legs);
    const legsWrap = wrap(type.roots.legs.clone(true), s);
    legsWrap.position.copy(type.legsOffset);
    this.legs.add(legsWrap);
    const thighA = requireNode(legsWrap, def.legs.legNodes[0], `${type.id} legs`);
    const thighB = requireNode(legsWrap, def.legs.legNodes[1], `${type.id} legs`);
    // the thigh at the larger model x is on the pilot's left (the arena looks to -Z, the model to +Z)
    this.legL = thighA.position.x >= thighB.position.x ? thighA : thighB;
    this.legR = this.legL === thighA ? thighB : thighA;
    this.legL.name = 'legL';
    this.legR.name = 'legR';

    // torso
    this.torso = new THREE.Group();
    this.torso.name = 'torso';
    this.torso.position.set(0, type.torsoPivotY, 0);
    this.root.add(this.torso);
    const torsoWrap = wrap(type.roots.torso.clone(true), s);
    this.torso.add(torsoWrap);

    // arms (at the sockets of the torso, hanging down)
    this.armL = this.#mountArm('armL', type.shoulderL, s);
    this.armR = this.#mountArm('armR', type.shoulderR, s);

    // parts -> meshes (a mesh belongs to the innermost part)
    const partOf = new Map();
    const mark = (node, part) => node.traverse((o) => { if (o.isMesh) partOf.set(o, part); });
    mark(legsWrap, 'legs');
    mark(this.legL, 'legL');
    mark(this.legR, 'legR');
    mark(torsoWrap, 'torso');
    mark(this.armL, 'armL');
    mark(this.armR, 'armR');
    this.nodes = { legs: this.legs, legL: this.legL, legR: this.legR, torso: this.torso, armL: this.armL, armR: this.armR };
    for (const [mesh, part] of partOf) {
      if (Array.isArray(mesh.material)) continue;   // GLTFLoader gives one material per mesh; a multi-material mesh keeps its materials
      this.#slots[part].push({ mesh, src: mesh.material, base: mesh.material, own: null });
    }
    this.setTeamColor(teamColor);
  }

  #mountArm(side, shoulder, s) {
    const group = new THREE.Group();
    group.name = side;
    group.position.copy(shoulder).multiplyScalar(s).applyAxisAngle(Y_AXIS, MODEL_FACING_YAW);
    group.add(wrap(this.#type.roots[side].clone(true), s));
    this.torso.add(group);
    return group;
  }

  /** Re-paints the team parts (shared material per source material and colour) */
  setTeamColor(color) {
    this.#teamColor.set(color);
    const library = this.#type.library;
    for (const part of MECH_PARTS) {
      for (const slot of this.#slots[part]) {
        slot.base = library.teamMaterial(slot.src, this.#teamColor);
        this.#refresh(slot, part);
      }
    }
    if (this.#cosLibrary) for (const c of this.#cosMeshes) c.mesh.material = this.#cosLibrary.teamMaterial(c.src, this.#teamColor);
  }

  /**
   * [C18] Wears cosmetic pieces: map = { slot: item id } (null / {} = none), library = a CosmeticLibrary (shared, not disposed
   * here). Pieces not loaded yet are requested and attached when they arrive; an unknown item or one of another slot is skipped.
   * The pieces ride on the torso (head, back, shoulders), share the library's geometry and materials (team* materials painted per
   * colour by the library) and are removed by dispose() / the next setCosmetics. Event-time only (allocates), never per frame.
   */
  setCosmetics(map, library) {
    this.#cosWanted = map && typeof map === 'object' && Object.keys(map).length > 0 ? { ...map } : null;
    this.#cosLibrary = library ?? null;
    this.#buildCosmetics();
  }

  /** [C18] Shows / hides the worn cosmetics (graphics: far mechs on the lowest quality); no-op when unchanged */
  setCosmeticsVisible(visible) {
    if (this.#cosVisible === visible) return;
    this.#cosVisible = visible;
    for (let i = 0; i < this.#cosGroups.length; i++) this.#cosGroups[i].visible = visible;
  }

  /** [C18] Does the mech wear any attached piece now? */
  get hasCosmetics() { return this.#cosGroups.length > 0; }

  #clearCosmetics() {
    for (const g of this.#cosGroups) g.removeFromParent();
    this.#cosGroups.length = 0;
    this.#cosMeshes.length = 0;
  }

  #buildCosmetics() {
    this.#clearCosmetics();
    const wanted = this.#cosWanted;
    const lib = this.#cosLibrary;
    if (!wanted || !lib || this.#disposed) return;
    const type = this.#type;
    const s = type.scale;
    for (const slot of Object.keys(wanted)) {
      const id = wanted[slot];
      const anchor = Object.hasOwn(type.cosmeticAnchors, slot) ? type.cosmeticAnchors[slot] : null;
      if (!anchor || typeof id !== 'string') continue;
      const piece = lib.piece(id);
      if (!piece) {
        if (!lib.isFailed(id)) {
          lib.request(id).then((p) => { if (p && !this.#disposed && this.#cosWanted === wanted && this.#cosLibrary === lib) this.#buildCosmetics(); });
        }
        continue;
      }
      if (piece.slot !== slot) continue;
      const fit = lib.fit(type.id, slot);
      const group = new THREE.Group();
      group.name = `cosmetic:${slot}`;
      // model space of the torso (anchor + data offset) -> the torso group: scale to metres, turn to face -Z (as wrap())
      _cosOffset.set(fit.offset[0], fit.offset[1], fit.offset[2]).add(anchor);
      group.position.copy(_cosOffset).multiplyScalar(s).applyAxisAngle(Y_AXIS, MODEL_FACING_YAW);
      group.rotation.set(fit.rotation[0] * DEG, MODEL_FACING_YAW + fit.rotation[1] * DEG, fit.rotation[2] * DEG);
      group.scale.setScalar(s * fit.scale * (piece.relative ? type.cosmeticUnit : 1));
      group.visible = this.#cosVisible;
      for (const part of piece.parts) {
        const mesh = new THREE.Mesh(part.geometry, lib.teamMaterial(part.material, this.#teamColor));
        part.matrix.decompose(mesh.position, mesh.quaternion, mesh.scale);
        group.add(mesh);
        this.#cosMeshes.push({ mesh, src: part.material });
      }
      this.torso.add(group);
      this.#cosGroups.push(group);
    }
  }

  /**
   * Pose of the whole mech, no allocation. Angles in radians.
   * @param {number} legYaw    yaw of the legs (+ = turn left, like the simulation)
   * @param {number} torsoYaw  yaw of the torso (give legYaw + twist)
   * @param {number} armRaise  both arms: 0 = hanging down, + = raised forward / up (rotation about the shoulder)
   * @param {number} legSwing  + = the left leg forward and the right leg back (walk cycle: feed a sine of the distance walked)
   */
  setPose(legYaw, torsoYaw, armRaise, legSwing) {
    this.legs.rotation.y = legYaw;
    this.torso.rotation.y = torsoYaw;
    this.armL.rotation.x = armRaise;
    this.armR.rotation.x = armRaise;
    // the thigh nodes live in the +Z model frame (turned by MODEL_FACING_YAW), where a positive x rotation swings backwards
    this.legL.rotation.x = -legSwing;
    this.legR.rotation.x = legSwing;
  }

  /** Raises one arm (aim pitch of a weapon arm); side = 'armL' | 'armR' */
  setArmRaise(side, angle) {
    this.nodes[side].rotation.x = angle;
  }

  /** Shows / hides a part (a shot-off arm: setPartVisible('armL', false)). 'torso' also hides its arms, 'legs' the whole legs */
  setPartVisible(part, visible) {
    const node = this.nodes[part];
    if (node) node.visible = visible;
  }

  /** Damage look of a part: 0 = intact, 1 = burnt out (darker, glow fades) */
  setDamage(part, amount) {
    const v = clamp01(amount);
    if (this.#damage[part] === undefined || this.#damage[part] === v) return;
    this.#damage[part] = v;
    for (const slot of this.#slots[part]) this.#refresh(slot, part);
  }

  /** Hit flash of a part: 0 = off, 1 = full white glow (call with the fading value each frame while flashing) */
  setFlash(part, amount) {
    const v = clamp01(amount);
    if (this.#flash[part] === undefined || this.#flash[part] === v) return;
    this.#flash[part] = v;
    for (const slot of this.#slots[part]) this.#refresh(slot, part);
  }

  /**
   * A copy of one arm (hanging pose, in the team colour) for flying debris; it sits at the arm's origin (the shoulder),
   * the caller positions and spins it. Shares geometry and materials: removing it from the scene is all the cleanup it needs.
   */
  armPiece(side) {
    const piece = new THREE.Group();
    piece.name = `${side}Piece`;
    const model = wrap(this.#type.roots[side].clone(true), this.#type.scale);
    model.traverse((o) => {
      if (o.isMesh && !Array.isArray(o.material)) o.material = this.#type.library.teamMaterial(o.material, this.#teamColor);
    });
    piece.add(model);
    return piece;
  }

  /** Removes the mech from the scene and frees its own material copies (shared geometry / materials stay in the library) */
  dispose() {
    this.#disposed = true;
    this.#clearCosmetics();   // [C18] the pieces' geometry / materials belong to the CosmeticLibrary
    this.#cosWanted = null;
    this.#cosLibrary = null;
    for (const m of this.#owned) m.dispose();
    this.#owned.length = 0;
    for (const part of MECH_PARTS) this.#slots[part].length = 0;
    this.root.removeFromParent();
  }

  #refresh(slot, part) {
    const d = this.#damage[part];
    const f = this.#flash[part];
    if (d <= 0 && f <= 0) {
      slot.mesh.material = slot.base;
      return;
    }
    let m = slot.own;
    if (!m) {
      m = slot.base.clone();
      slot.own = m;
      this.#owned.push(m);
    }
    const base = slot.base;
    m.color.copy(base.color).lerp(DAMAGED, d * MECH_MODEL.damagedTint);
    if (m.emissive && base.emissive) {
      m.emissive.copy(base.emissive).multiplyScalar(1 - d);
      m.emissiveIntensity = base.emissiveIntensity;
      if (f > 0) {
        m.emissive.lerp(FLASH, f);
        m.emissiveIntensity = base.emissiveIntensity + (MECH_MODEL.flashEmissive - base.emissiveIntensity) * f;
      }
    }
    slot.mesh.material = m;
  }
}

/** Model tree in a group that turns it to face -Z and scales it to metres */
function wrap(model, scale) {
  const group = new THREE.Group();
  group.scale.setScalar(scale);
  group.rotation.y = MODEL_FACING_YAW;
  group.add(model);
  return group;
}
