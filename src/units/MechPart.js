// Steel Men – jedna část robota s vlastním HP – SIT
import * as THREE from 'three';
import { applyArmor, mechBody } from '../data/Stats.js';
import { MECH_BODY, ARMS } from '../config.js';
import { localTeam } from '../core/LocalPlayer.js';
import { areAllies } from '../game/Alliances.js';

// [AN1-F1] scratch of the simulation transforms (no allocation per shot / tick)
const _restChain = new THREE.Matrix4();
const _restNode = new THREE.Matrix4();

/**
 * [AN1-F1] Simulation transform of `node` relative to `stop` (null = the scene root): [OL1-W3] the empty body nodes of
 * the parts (MechPart.object and its named points), mechs, vehicles and the scene with their own transform – set only by
 * the simulation (mounting, movement, wreck flight); nothing animates them. Never reads matrixWorld, so neither the
 * animator nor the renderer can change the result. No allocation.
 * @param {THREE.Object3D} node
 * @param {THREE.Object3D|null} stop  ancestor whose space the result is in (not included)
 * @param {THREE.Matrix4} out
 */
export function restMatrix(node, stop, out) {
  out.identity();
  for (let o = node; o && o !== stop; o = o.parent) {
    _restNode.compose(o.position, o.quaternion, o.scale);
    out.premultiply(_restNode);
  }
  return out;
}

/** [OL1-W3] data/mechSim.json side ('L' | 'R') of a mech slot, null for legs / torso */
export const dataSideOfSlot = (slot) => ARMS.sides[slot]?.data ?? null;

export class MechPart {
  /**
   * [OL1-W3] The part's simulation body comes from data/mechSim.json (Stats.mechBody): `object` is an empty Object3D (no
   * mesh, no GLB) with named points – mounts (MECH_BODY.nodes), grip, muzzles socket_muzzle_N – placed in the part's own
   * frame (legs: mech root, feet on y 0; torso: its waist; arm: its shoulder). The V2 visual and the animator read
   * `object` as the part's place in the mech; nothing draws it. An arm takes the body of the side it is mounted on
   * (useSlot): each side has its own data, nothing is mirrored.
   * @param {string} key      slot the part was made for: 'legs' | 'torso' | 'leftArm' | 'rightArm'
   * @param {object} stats   resolved part stats from Stats.partStats() (set, kind, race → body)
   * @param {number} [maxHp]  optional override of stats.hp
   */
  constructor(key, stats, maxHp = stats.hp) {
    this.key = key;
    this.stats = stats;
    this.set = stats.set; // sada dílu, např. 'Basic', 'Hammer' (určuje útočné animace)
    // [V2R-W3] race id of the faction that built this part as a fusion (stats.fusionMaker from its fusion part key,
    // [OL1-W2] stats.key = the part key, src/data/PartKeys.js), null = a native part. Read by the V2 visual (fusion model
    // resolver); never changes.
    this.fusionMaker = stats.fusionMaker ?? null;
    this.object = new THREE.Object3D();
    this.maxHp = maxHp;
    this.hp = maxHp;
    // Runtime weapon state; cooldown = seconds until the weapon can fire again
    this.weapons = stats.weapons.map((def) => ({ def, part: this, cooldown: 0 }));
    this.mech = null;   // robot, na kterém je díl namontován
    this.wreck = null;  // ArmWreck, pokud díl leží na zemi
    this.slot = key;    // kotevní slot, na kterém je díl (u rukou se může lišit od key)
    this.highlighted = false;
    this.charred = false; // součást zničeného robota
    this.meshes = [];   // [OL1-W4] only the invisible pick box (PickProxy.js), nothing drawn
    this.procView = null; // V2 view of this part lying as a wreck (ProcMechVisual.js), display only
    // [OL1-W6] race of the body, fixed when the part is made: a Chassis part (no race of its own, stats take the owner's)
    // keeps its body after a capture / pick-up by another race (setStats), like a raced part does
    this.bodyRace = stats.race ?? null;

    this.object.name = `part_${key}`;
    this.object.userData.mechPart = this;
    // [OL1-W3] body tables in the part's own frame (filled by #applyBody): restBox = the part's box; muzzleOffsets = its
    // launch points in turn (data muzzles; a ranged part without a muzzle socket has one at its box centre in the data,
    // a part without any = the box centre); points = named Object3D children (mounts, grip, muzzles)
    this.body = null;
    this.side = null;   // data side of the current body ('L' | 'R'), null = legs / torso
    this.restBox = new THREE.Box3();
    this.muzzleOffsets = [];
    this.points = new Map(); // name → Object3D child of `object`
    this.#applyBody(dataSideOfSlot(key));
  }

  /**
   * [OL1-W3] The part is mounted on `slot` (ModularMech): an arm takes the body of that side (different data per side, no
   * mirroring). Synchronous, deterministic; no-op when the side does not change.
   */
  useSlot(slot) {
    const side = dataSideOfSlot(slot);
    if (side !== this.side) this.#applyBody(side);
  }

  /** Named body point of this part (MECH_BODY.nodes, socket_muzzle_N), or null */
  point(name) { return this.points.get(name) ?? null; }

  #applyBody(side) {
    // [OL1-W6] the body race of creation time (bodyRace), not the current owner's; allocates only here (mount / swap)
    const st = this.stats.race === this.bodyRace ? this.stats : { ...this.stats, race: this.bodyRace };
    const body = mechBody(st, side);
    this.body = body;
    this.side = side;
    this.restBox.min.fromArray(body.box.min);
    this.restBox.max.fromArray(body.box.max);
    const N = MECH_BODY.nodes;
    const wanted = new Map();
    if (body.waist) wanted.set(N.waist, body.waist);
    if (body.shoulder_L) wanted.set(N.shoulder.L, body.shoulder_L);
    if (body.shoulder_R) wanted.set(N.shoulder.R, body.shoulder_R);
    if (body.grip) wanted.set(N.grip, body.grip);
    const muzzles = body.muzzles ?? [];
    for (let i = 0; i < muzzles.length; i++) wanted.set(muzzles[i].name, muzzles[i].pos);
    // points of the previous body that the new one lacks go (only arms change bodies; nothing is mounted on their points)
    for (const [name, node] of this.points) {
      if (wanted.has(name)) continue;
      node.removeFromParent();
      this.points.delete(name);
    }
    for (const [name, pos] of wanted) {
      let node = this.points.get(name);
      if (!node) {
        node = new THREE.Object3D();
        node.name = name;
        this.object.add(node);
        this.points.set(name, node);
      }
      node.position.fromArray(pos);
    }
    this.muzzleOffsets.length = muzzles.length;
    for (let i = 0; i < muzzles.length; i++) (this.muzzleOffsets[i] ??= new THREE.Vector3()).fromArray(muzzles[i].pos);
    if (!muzzles.length) this.muzzleOffsets.push(this.restBox.getCenter(new THREE.Vector3()));
  }

  /**
   * World position a shot leaves from (simulation): the part's muzzles in turn ([OL1-W3] data socket_muzzle_N), or the
   * centre of its box when it has none. [AN1-F1] Offset (muzzleOffsets) × the mount chain × the mech's transform
   * (restMatrix) – nothing animated is read, so the point depends on simulation state only (position, rotation, mounted
   * parts). No aim of the arm towards the target: the simulation keeps no arm aim angle (weapons fire forward within fireArc).
   * @param {number} [index]  shot number within a burst – several muzzles take turns
   */
  muzzlePoint(index = 0, out = new THREE.Vector3()) {
    const offset = this.muzzleOffsets[index % this.muzzleOffsets.length];
    return out.copy(offset).applyMatrix4(restMatrix(this.object, null, _restChain));
  }

  /**
   * [AN1-F1] World-space box of this part ([OL1-W3] data box), placed by restMatrix (simulation: no animated node is
   * read). Used for wreck landing / hits (ArmWreck, SalvageWreck) and truck cargo (Vehicle).
   * @param {THREE.Box3} out
   */
  restBounds(out) {
    return out.copy(this.restBox).applyMatrix4(restMatrix(this.object, null, _restChain));
  }

  /**
   * New stats for the same part key (research of the owner changed, or the part changed owner). HP keep their
   * share of max HP; runtime weapon state (cooldowns) stays, linked to the new weapon data. [OL1-W3] The body stays: it
   * depends on the key (set, kind, race) and, for Chassis, on [OL1-W6] bodyRace (fixed at creation) only.
   */
  setStats(stats) {
    const ratio = this.maxHp > 0 ? this.hp / this.maxHp : 1;
    this.stats = stats;
    this.fusionMaker = stats.fusionMaker ?? null; // [V2R-W3] same part key = same maker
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
    this.mech?.onPartDamaged(this, source, dealt);
    return dealt;
  }

  /** Obnoví část HP (podíl z maxHp) a vrátí původní vzhled */
  restore(ratio) {
    this.hp = Math.min(this.maxHp, this.hp + Math.round(this.maxHp * ratio));
    this.charred = false;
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
    this.hp = Math.min(this.maxHp, this.hp + amount);
  }

  updateWeapons(dt) {
    for (const w of this.weapons) w.cooldown = Math.max(0, w.cooldown - dt);
  }

  setCharred(on) { this.charred = on; } // [OL1-W6] state only: the V2 visual / wreck view draws the darkness
  setHighlighted(on) { this.highlighted = on; this.procView?.setHighlighted(on); }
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
