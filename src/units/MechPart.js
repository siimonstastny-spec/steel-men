// Steel Men – jedna část robota s vlastním HP – SIT
import * as THREE from 'three';
import { applyArmor } from '../data/Stats.js';
import { MUZZLE, HIGHLIGHT } from '../config.js';
import { localTeam } from '../core/LocalPlayer.js';
import { areAllies } from '../game/Alliances.js';

const HOVER_COLOR = new THREE.Color(HIGHLIGHT.color);
const BLACK = new THREE.Color(0x000000);
const DARK_FACTOR = 0.25;

// [AN1-F1] scratch of the rest-pose transforms (no allocation per shot / tick)
const _restChain = new THREE.Matrix4();
const _restNode = new THREE.Matrix4();
const _restP = new THREE.Vector3();
const _restQ = new THREE.Quaternion();
const _restBox = new THREE.Box3();

/**
 * [AN1-F1] Simulation transform of `node` relative to `stop` (null = the scene root): every glTF node of a part model
 * in its rest pose (userData.rest = the pose it was loaded in, before any clip), part roots, mechs, vehicles and the
 * scene with their own transform (set only by the simulation: mounting, movement, wreck flight). Never reads
 * matrixWorld, so neither an animation mixer nor the renderer can change the result. No allocation.
 * Node scales are not animated (AnimLibrary.retargetClip keeps quaternions + the pelvis position only), so they count as they are.
 * @param {THREE.Object3D} node
 * @param {THREE.Object3D|null} stop  ancestor whose space the result is in (not included)
 * @param {THREE.Matrix4} out
 */
export function restMatrix(node, stop, out) {
  out.identity();
  for (let o = node; o && o !== stop; o = o.parent) {
    const rest = o.userData.mechPart ? null : o.userData.rest;
    if (rest) _restNode.compose(_restP.fromArray(rest.p), _restQ.fromArray(rest.q), o.scale);
    else _restNode.compose(o.position, o.quaternion, o.scale);
    out.premultiply(_restNode);
  }
  return out;
}

/**
 * [AN1-F1] Root node of a part model that clips turn (first glTF child that is not a socket, as AnimLibrary.bindPart),
 * or null. Wrecks move it (display only) so the drawn pose lies on the ground; restMatrix takes it in its rest pose.
 */
export function modelRootNode(object) {
  return object.children.find((c) => c.userData.gltfNode && c.userData.rest && !c.name.startsWith('socket_')) ?? null;
}

export class MechPart {
  /**
   * @param {string} key      typ modelu: 'legs' | 'torso' | 'leftArm' | 'rightArm'
   * @param {THREE.Object3D} object  kořen načteného modelu
   * @param {object} stats   resolved part stats from Stats.partStats()
   * @param {number} [maxHp]  optional override of stats.hp
   */
  constructor(key, object, stats, maxHp = stats.hp) {
    this.key = key;
    this.stats = stats;
    this.set = stats.set; // sada dílu, např. 'Basic', 'HammerHand' (určuje útočné animace)
    // [V2R-W3] race id of the faction that built this part as a fusion (stats.fusionMaker from its fusion model path,
    // Stats.parseFusionPath), null = a native part. Read by the V2 visual (fusion model resolver); never changes.
    this.fusionMaker = stats.fusionMaker ?? null;
    this.object = object;
    this.maxHp = maxHp;
    this.hp = maxHp;
    // Runtime weapon state; cooldown = seconds until the weapon can fire again
    this.weapons = stats.weapons.map((def) => ({ def, part: this, cooldown: 0 }));
    this.mech = null;   // robot, na kterém je díl namontován
    this.wreck = null;  // ArmWreck, pokud díl leží na zemi
    this.slot = key;    // kotevní slot, na kterém je díl (u rukou se může lišit od key)
    this.highlighted = false;
    this.charred = false; // součást zničeného robota
    this.meshes = [];
    this.procView = null; // [proc-robot] procedural model of this arm lying as a wreck (ProcMechVisual.js), display only

    object.name = `part_${key}`;
    object.userData.mechPart = this;

    // Vlastní meshe pouze tohoto dílu (MechPart vzniká dřív, než se díly spojí)
    object.traverse((o) => {
      if (!o.isMesh) return;
      o.castShadow = true;
      o.receiveShadow = true;
      // Kopie materiálu, aby zvýraznění/poškození neovlivnilo jiné díly a roboty
      o.material = Array.isArray(o.material) ? o.material.map((m) => m.clone()) : o.material.clone();
      for (const m of this.#materials(o)) m.userData.unique = true; // TeamColor may recolour it in place
      for (const m of this.#materials(o)) m.userData.baseColor = m.color ? m.color.clone() : null;
      this.meshes.push(o);
    });

    // [AN1-F1] rest-pose tables, measured once from the loaded model (userData.rest, before any clip plays):
    // restBox = this part's own geometry in part-local space; muzzleOffsets = its launch sockets in part-local space
    // (MUZZLE.socketPatterns), or the centre of restBox when the model has none (the part's origin when it has no mesh)
    this.restBox = new THREE.Box3();
    for (const mesh of this.meshes) {
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      this.restBox.union(_restBox.copy(mesh.geometry.boundingBox).applyMatrix4(restMatrix(mesh, object, _restChain)));
    }
    this.muzzleOffsets = this.#findMuzzles().map((s) => new THREE.Vector3().setFromMatrixPosition(restMatrix(s, object, _restChain)));
    if (!this.muzzleOffsets.length) this.muzzleOffsets.push(this.restBox.isEmpty() ? new THREE.Vector3() : this.restBox.getCenter(new THREE.Vector3()));
  }

  /**
   * World position a shot leaves from (simulation): the part's launch sockets in turn (MUZZLE.socketPatterns), or the
   * centre of this part's own geometry when the model has none. [AN1-F1] Rest-pose offset (muzzleOffsets) × the mount
   * chain in rest pose × the mech's transform (restMatrix) – the animated nodes (clips, mixer, render) are never read,
   * so the point depends on simulation state only (position, rotation, mounted parts). No aim of the arm towards the
   * target: the simulation keeps no arm aim angle (weapons fire forward within fireArc).
   * @param {number} [index]  shot number within a burst – several muzzles take turns
   */
  muzzlePoint(index = 0, out = new THREE.Vector3()) {
    const offset = this.muzzleOffsets[index % this.muzzleOffsets.length];
    return out.copy(offset).applyMatrix4(restMatrix(this.object, null, _restChain));
  }

  /**
   * [AN1-F1] World-space box of this part's own geometry in its rest pose, placed by restMatrix (simulation: no
   * animated node is read). Used for wreck landing / hits (ArmWreck).
   * @param {THREE.Box3} out
   */
  restBounds(out) {
    return out.copy(this.restBox).applyMatrix4(restMatrix(this.object, null, _restChain));
  }

  // Launch sockets of this part only (arms hang under torso nodes – stop at other parts' roots)
  #findMuzzles() {
    const found = [];
    const visit = (o) => {
      if (o !== this.object && o.userData.mechPart) return;
      if (MUZZLE.socketPatterns.some((re) => re.test(o.name))) found.push(o);
      for (const c of o.children) visit(c);
    };
    visit(this.object);
    return found;
  }

  /**
   * New stats for the same model (research of the owner changed, or the part changed owner). HP keep their
   * share of max HP; runtime weapon state (cooldowns) stays, linked to the new weapon data.
   */
  setStats(stats) {
    const ratio = this.maxHp > 0 ? this.hp / this.maxHp : 1;
    this.stats = stats;
    this.fusionMaker = stats.fusionMaker ?? null; // [V2R-W3] same model path = same maker
    this.maxHp = stats.hp;
    if (this.hp > 0) this.hp = Math.max(Number.EPSILON, ratio * this.maxHp);
    this.weapons.forEach((w, i) => { if (stats.weapons[i]) w.def = stats.weapons[i]; });
  }

  get alive() { return this.hp > 0; }
  get isArm() { return this.key === 'leftArm' || this.key === 'rightArm'; }

  /**
   * @param {number|object} damage  number = physical, or { physical, energy }; reduced by this part's armor
   * @param {THREE.Vector3} [source] odkud zásah přišel (pro animaci zásahu)
   * @returns {number} HP actually removed
   */
  takeDamage(damage, source = null) {
    if (!this.alive) return 0;
    return this.loseHp(applyArmor(damage, this.stats.armor).total, source);
  }

  /**
   * Removes HP without armour (damage already reduced, e.g. spilled over from another part – Combat.damageMechPart)
   * @returns {number} HP actually removed
   */
  loseHp(amount, source = null) {
    if (!this.alive || amount <= 0) return 0;
    const dealt = Math.min(amount, this.hp);
    this.hp -= dealt;
    if (this.hp < 1e-6) this.hp = 0; // float leftovers of an even split must not keep a part "alive"
    this.#applyLook();
    this.mech?.onPartDamaged(this, source, dealt);
    return dealt;
  }

  /** Obnoví část HP (podíl z maxHp) a vrátí původní vzhled */
  restore(ratio) {
    this.hp = Math.min(this.maxHp, this.hp + Math.round(this.maxHp * ratio));
    this.charred = false;
    this.#applyLook();
  }

  /**
   * [R1] Can a repair restore HP of this part? Below max HP and alive – or a broken arm (0 HP) still mounted on
   * a mech: repairing it makes it work again (weapons come back as soon as it has HP – ModularMech.weapons).
   * Torso / legs at 0 HP mean a destroyed mech: never repairable.
   */
  get repairable() { return this.hp < this.maxHp && (this.alive || (this.isArm && this.mech !== null && !this.charred)); }

  /** Adds HP (repair) up to maxHp; [R1] a broken mounted arm comes back to life, other 0 HP parts cannot be repaired */
  heal(amount) {
    if (!this.repairable || amount <= 0) return;
    const revived = !this.alive;
    this.hp = Math.min(this.maxHp, this.hp + amount);
    if (revived) this.#applyLook(); // no longer drawn dark
  }

  updateWeapons(dt) {
    for (const w of this.weapons) w.cooldown = Math.max(0, w.cooldown - dt);
  }

  setCharred(on) { this.charred = on; this.#applyLook(); }
  setHighlighted(on) { this.highlighted = on; this.#applyLook(); this.procView?.setHighlighted(on); } // [proc-robot]

  #applyLook() {
    const dark = !this.alive || this.charred;
    for (const mesh of this.meshes) {
      for (const m of this.#materials(mesh)) {
        if (m.userData.baseColor) {
          m.color.copy(m.userData.baseColor);
          if (dark) m.color.multiplyScalar(DARK_FACTOR);
        }
        if (m.emissive) {
          m.emissive.copy(this.highlighted ? HOVER_COLOR : BLACK);
          m.emissiveIntensity = this.highlighted ? HIGHLIGHT.intensity : 1;
        }
      }
    }
  }

  #materials(mesh) { return Array.isArray(mesh.material) ? mesh.material : [mesh.material]; }
}

// Najde MechPart k libovolnému objektu (jde nahoru po rodičích)
export function findMechPart(object) {
  for (let o = object; o; o = o.parent) {
    if (o.userData.mechPart) return o.userData.mechPart;
  }
  return null;
}

/**
 * [P2711-W2] Display only: a wreck lying on the ground (arm / legs / torso) is drawn only where the local player
 * sees (own and allied wrecks always) – like every other foreign object. Never read by the simulation.
 * @param {{ part: MechPart, team: number }} wreck  ArmWreck / SalvageWreck (team = owner of the mech it fell off)
 * @param {import('../game/World.js').World} world
 * @returns {boolean} visible
 */
export function applyWreckFog(wreck, world) {
  const part = wreck.part;
  const fog = world.fog;
  let shown = true;
  if (fog && Number.isInteger(wreck.team) && !areAllies(wreck.team, localTeam())) {
    shown = fog.isPointVisibleTo(localTeam(), part.object.position.x, part.object.position.z);
  }
  if (part.object.visible !== shown) part.object.visible = shown;
  const model = part.procView?.model;
  if (model && model.visible !== shown) model.visible = shown;
  return shown;
}
