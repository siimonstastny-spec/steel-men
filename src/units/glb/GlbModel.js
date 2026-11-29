// Steel Men – base of one GLB instance (vehicle, aircraft, building, crew figure): a clone of a prepared template
// (GlbAssets.js) with its own AnimationMixer, team paint, LOD switching and sockets. Visual only.
// Subclasses (GlbUnitModel, GlbStructureModel, GlbCrewMember) add the procedural-model API their callers use.
import * as THREE from 'three';
import { GLB_MODELS } from '../../config.js';
import { acquirePaint, releasePaint, createPrivatePaint, disposePrivatePaint, setPaintTeam, unpoweredGlow, setPrivateHighlight } from './GlbAssets.js';

const _pos = new THREE.Vector3();
const _cam = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _xAxis = new THREE.Vector3(1, 0, 0);
const _yAxis = new THREE.Vector3(0, 1, 0);
const WRECK_CLIPS = ['destroy', 'explode', 'crash', 'burn'];

export class GlbModel extends THREE.Group {
  /**
   * @param {object} tpl template from loadGlbTemplate
   * @param {object} o { teamColor, scale (uniform, footprint-matched), lod: { near, far, interval } }
   */
  constructor(tpl, { teamColor, scale = 1, lod = GLB_MODELS.lod, name = 'GlbModel' }) {
    super();
    this.name = `${name}:${tpl.file}`;
    this.isGlbModel = true;
    this.userData.procedural = true;   // PlacementHologram / previews release it with dispose()
    this.tpl = tpl;
    tpl.users++;                      // disposeGlbAssets keeps a template while instances live
    this.shared = tpl;                 // ProcDriver only drives a model with `shared`
    this.glbScale = scale;
    this.teamColor = teamColor;
    this.highlighted = false;
    this.lodCfg = lod;
    this.lodLevel = 0;
    this.lodTimer = 0;
    this.time = 0;
    this.root = tpl.scene.clone(true);
    this.add(this.root);
    this.nodes = new Map();       // name → Object3D (every node: code nodes, sockets, glows)
    this.sockets = new Map();     // name → socket node (extras.socket)
    this.lodMeshes = [[], [], []];
    this.paintMeshes = [];
    this.trackMeshes = [];
    this.glowMeshes = [];
    this.emblemMeshes = [];       // (PlacementHologram hides them)
    this.root.traverse((o) => {
      if (o.isMesh) {
        const lvl = o.userData.glbLod ?? 0;
        this.lodMeshes[lvl].push(o);
        const role = o.userData.glbRole;
        if (role === 'glow') this.glowMeshes.push(o);
        else if (role === 'emblem') this.emblemMeshes.push(o);
        else if (role === 'track') this.trackMeshes.push(o);
        else this.paintMeshes.push(o);
        return;
      }
      if (o.name) this.nodes.set(o.name, o);
      if (o.userData?.socket) this.sockets.set(o.name, o);
    });
    // PlacementHologram API of the procedural models: glow it hides (body glow such as an energy wall stays visible)
    this.glowLayers = this.glowMeshes.filter((m) => !m.userData.glbBody).map((mesh) => ({ mesh }));
    // One set per template material: paint = shared team copy (acquirePaint), track = private copy (own UV scroll);
    // cloak = private transparent copy while cloaked. Glow sets switch to a dim copy when unpowered.
    this.paintSets = [];
    this.glowSets = [];
    for (const m of [...this.paintMeshes, ...this.trackMeshes]) {
      const track = m.userData.glbRole === 'track';
      let set = this.paintSets.find((s) => s.base === m.material && s.track === track);
      if (!set) {
        set = { base: m.material, track, material: track ? createPrivatePaint(m.material, teamColor) : acquirePaint(m.material, teamColor), cloak: null, meshes: [] };
        this.paintSets.push(set);
      }
      set.meshes.push(m);
      m.material = set.material;
    }
    for (const m of this.glowMeshes) {
      let set = this.glowSets.find((s) => s.base === m.material);
      if (!set) { set = { base: m.material, meshes: [] }; this.glowSets.push(set); }
      set.meshes.push(m);
    }
    this.trackMaterials = this.paintSets.filter((s) => s.track).map((s) => s.material);
    this.cloak = 0;
    this.powered = true;
    this.mixer = new THREE.AnimationMixer(this.root);
    // A finished one-shot that does not hold its last frame is stopped: its nodes get their rest values once and code-driven
    // nodes (barrel pitch) are not reset by it on every later mixer step
    // (stopped after the mixer step: stopping inside its own update loop would skip another action)
    this.finished = [];
    this.onFinished = (e) => { if (!e.action.clampWhenFinished) this.finished.push(e.action); };
    this.mixer.addEventListener('finished', this.onFinished);
    this.actions = new Map();     // clip short name → AnimationAction (created on first use)
    this.loop = null;             // current looping base action
    this.exclusiveUntil = 0;      // this.time until which a one-shot owns the nodes it shares with the base loop (#2)
    // clips that animate the code-driven turret / barrel rotation: the aim is composed onto them after the mixer step (#4)
    this.aimNode = this.getBone('turret');
    this.pitchNode = this.getBone('barrel');
    this.aimClips = this.#clipsTouching('turret');
    this.pitchClips = this.#clipsTouching('barrel');
    this.disposed = false;
  }

  /** Has the GLB this clip ('idle', 'fire' …)? */
  hasClip(name) { return this.tpl.clips.has(name); }

  // Clips (wreck clips excluded) that animate the rotation of a code-driven node
  #clipsTouching(node) {
    const out = [];
    const key = `${node}.quaternion`;
    for (const [name, nodes] of this.tpl.clipNodes) if (nodes.has(key) && !WRECK_CLIPS.includes(name)) out.push(name);
    return out;
  }

  /** A one-shot clip owns the nodes it shares with the base loop for `seconds` (the loop weight drops to 0 meanwhile) */
  holdExclusive(seconds) {
    const until = this.time + seconds;
    if (until > this.exclusiveUntil) this.exclusiveUntil = until;
  }

  /** True while an exclusive clip plays (subclasses add their held states: deploy, drill, charge …) */
  isExclusive() { return this.time < this.exclusiveUntil; }

  /** Yaw / pitch the code wants on turret / barrel (composed onto clips that animate them) */
  currentYaw() { return 0; }
  currentPitch() { return 0; }

  // Any of these clips running now?
  #running(list) {
    for (let i = 0; i < list.length; i++) if (this.actions.get(list[i])?.isRunning()) return true;
    return false;
  }

  /** AnimationAction of a clip (cached), or null */
  action(name) {
    let a = this.actions.get(name);
    if (a === undefined) {
      const clip = this.tpl.clips.get(name);
      a = clip ? this.mixer.clipAction(clip) : null;
      this.actions.set(name, a);
    }
    return a;
  }

  /** Cross-fades the looping base clip (no-op when it is already playing or missing) */
  playLoop(name, fade = GLB_MODELS.fade) {
    const a = this.action(name);
    if (!a || a === this.loop) return;
    a.reset();
    a.setLoop(THREE.LoopRepeat, Infinity);
    a.enabled = true;
    a.setEffectiveWeight(1);
    a.play();
    if (this.loop) this.loop.crossFadeTo(a, fade, false);
    this.loop = a;
  }

  /** Plays a clip once and holds its last frame until it is stopped / restarted; returns its duration (0 = missing) */
  playOnce(name, hold = false) {
    const a = this.action(name);
    if (!a) return 0;
    a.reset();
    a.setLoop(THREE.LoopOnce, 1);
    a.clampWhenFinished = hold;
    a.enabled = true;
    a.setEffectiveWeight(1);
    a.play();
    return a.getClip().duration;
  }

  /** Stops a clip (its nodes return to the rest pose when no other clip drives them) */
  stopClip(name) { this.actions.get(name)?.stop(); }

  /** Socket by name; procedural names that the GLB does not have go through GLB_MODELS.socketAlias */
  getSocket(name) {
    const s = this.sockets.get(name);
    if (s) return s;
    const alias = GLB_MODELS.socketAlias[name] ?? (name?.startsWith('muzzle') || name?.startsWith('launch') ? GLB_MODELS.socketAlias.muzzle : null);
    if (alias) for (let i = 0; i < alias.length; i++) { const a = this.sockets.get(alias[i]); if (a) return a; }
    return null;
  }

  get socketNames() { return [...this.sockets.keys()]; }

  /** Code-driven node ('turret', 'barrel', 'wheel_L1' …) or null */
  getBone(name) { return this.nodes.get(name) ?? null; }

  get dims() { return this.tpl.dims; }

  setTeamColor(color) {
    this.teamColor = color;
    this.#swapPaint();
    for (const s of this.paintSets) {
      if (s.track) setPaintTeam(s.material, color);
      if (s.cloak) setPaintTeam(s.cloak, color);
    }
  }

  setHighlighted(on) {
    if (this.highlighted === on) return;
    this.highlighted = on;
    this.#swapPaint();
  }

  // Shared team copies of the paint sets follow the team colour and the hover highlight
  #swapPaint() {
    for (const s of this.paintSets) {
      if (s.cloak) setPrivateHighlight(s.cloak, this.highlighted);   // (#11) private copies light up too
      if (s.track) { setPrivateHighlight(s.material, this.highlighted); continue; }
      const next = acquirePaint(s.base, this.teamColor, this.highlighted);
      releasePaint(s.material);
      s.material = next;
      if (!s.cloak) for (const m of s.meshes) m.material = next;
    }
  }

  /** Cloak look 0..1: paint fades to GLB_MODELS.cloakOpacity, glow / emblem hide past the half (visual only) */
  setCloaked(v) {
    const c = v < 0 ? 0 : v > 1 ? 1 : v;
    if (c === this.cloak) return;
    this.cloak = c;
    const opacity = 1 - c * (1 - GLB_MODELS.cloakOpacity);
    for (const s of this.paintSets) {
      if (c > 0 && !s.cloak) {
        s.cloak = createPrivatePaint(s.base, this.teamColor, { transparent: true });
        if (this.highlighted) setPrivateHighlight(s.cloak, true);
        for (const m of s.meshes) m.material = s.cloak;
      } else if (c === 0 && s.cloak) {
        disposePrivatePaint(s.cloak);
        s.cloak = null;
        for (const m of s.meshes) m.material = s.material;
      }
      if (s.cloak) s.cloak.opacity = opacity;
      for (const m of s.meshes) m.castShadow = c === 0 && (m.userData.glbLod ?? 0) < 2;
    }
    const extras = c < 0.5;
    for (const m of this.glowMeshes) m.visible = extras;
    for (const m of this.emblemMeshes) m.visible = extras;
  }

  /** Building power look: unpowered = dim glow (copy shared by the instances of the template) */
  setPowered(on) {
    if (this.powered === on) return;
    this.powered = on;
    for (const s of this.glowSets) {
      const mat = on ? s.base : unpoweredGlow(this.tpl, s.base);
      for (const m of s.meshes) m.material = mat;
    }
  }

  /** LOD level by camera distance (checked every lod.interval ticks); layers hide a level without hiding child nodes */
  updateLod() {
    if (--this.lodTimer > 0) return;
    this.lodTimer = this.lodCfg.interval ?? GLB_MODELS.lod.interval;
    const cam = globalThis.window?.steelMen?.camera;
    let level = 0;
    if (cam) {
      _pos.setFromMatrixPosition(this.matrixWorld);
      _cam.setFromMatrixPosition(cam.matrixWorld);
      const d = _pos.distanceTo(_cam);
      // (#15) hysteresis: back to a nearer level only GLB_MODELS.lodHysteresis inside its threshold
      const h = GLB_MODELS.lodHysteresis;
      const near = this.lodLevel > 0 ? this.lodCfg.near * h : this.lodCfg.near;
      const far = this.lodLevel > 1 ? this.lodCfg.far * h : this.lodCfg.far;
      level = d < near ? 0 : d < far ? 1 : 2;
    }
    this.setLod(level);
  }

  /** Shows one LOD level (falls back to the nearest existing one) */
  setLod(level) {
    let l = level;
    while (l > 0 && this.lodMeshes[l].length === 0) l--;
    if (l === this.lodLevel) return;
    for (const m of this.lodMeshes[this.lodLevel]) m.layers.disableAll();
    for (const m of this.lodMeshes[l]) m.layers.enable(0);
    this.lodLevel = l;
  }

  /** Visible up the parent chain (fog of war / hidden crews: no animation work) */
  chainVisible() {
    for (let o = this; o; o = o.parent) if (!o.visible) return false;
    return true;
  }

  /** Mixer step (only while visible) */
  advance(dt) {
    this.time += dt;
    // (#2) an exclusive clip (crane arm, deploy, drill, charge, bomb bay) is not averaged with the base loop on shared nodes
    if (this.loop) this.loop.weight = this.isExclusive() ? 0 : 1;
    if (this.chainVisible()) {
      this.mixer.update(dt);
      // (#4) a clip that animates turret / barrel rotation must not drop the aim: the code aim is composed onto it
      if (this.aimNode && this.aimClips.length && this.#running(this.aimClips)) this.aimNode.quaternion.premultiply(_q.setFromAxisAngle(_yAxis, this.currentYaw()));
      if (this.pitchNode && this.pitchClips.length && this.#running(this.pitchClips)) this.pitchNode.quaternion.multiply(_q.setFromAxisAngle(_xAxis, -this.currentPitch()));
    }
    while (this.finished.length) this.finished.pop().stop();
  }

  // Batching API of the procedural models: GLB instances draw their own merged meshes
  enableBatching() {}
  applyBatchLod() {}
  get batched() { return false; }
  setDarkness() {}
  setDamage() {}
  update() {}

  /** { triangles, drawCalls, visibleDrawCalls } of the current LOD (debug, ModelBudget style) */
  stats() {
    let triangles = 0;
    let drawCalls = 0;
    for (const m of this.lodMeshes[this.lodLevel]) {
      const g = m.geometry;
      triangles += (g.index ? g.index.count : g.attributes.position.count) / 3;
      drawCalls++;
    }
    return { triangles, drawCalls, visibleDrawCalls: drawCalls };
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.mixer.stopAllAction();
    this.mixer.removeEventListener('finished', this.onFinished);
    this.tpl.users--;
    this.mixer.uncacheRoot(this.root);
    this.removeFromParent();
    for (const s of this.paintSets) {
      if (s.track) disposePrivatePaint(s.material);
      else releasePaint(s.material);
      disposePrivatePaint(s.cloak);
    }
    this.paintSets.length = 0;
    this.glowSets.length = 0;
    this.trackMaterials.length = 0;
    this.actions.clear();
    this.nodes.clear();
    this.sockets.clear();
    this.clear();
  }
}
