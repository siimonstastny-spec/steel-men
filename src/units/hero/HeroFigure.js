// Steel Men – one campaign hero figure (HM4, docs/notes/hm4-hero-ingame.md): the skinned model Hero<Id>.glb with the clips of
// HeroAnims.glb. It has the member API Crew.js uses for procedural / GLB crew figures (setMotion, tick, setTeamColor,
// enableBatching, dispose, glbScale) plus the hero events (playHit, playBoard, playEject, becomeCorpse, playGesture).
//   const factory = await prepareHeroFigure('HeroMira');   // null = no hero model (disabled / load failed): ordinary crew figure
//   const figure = factory.create(teamColor, phase);        // phase 0..1: where the idle breathing starts (deterministic per hero slot)
// Everything here is VISUAL ONLY: no simulation value reads the figure, a clip or a bone, and nothing in here changes one.
// Quality (GRAPHICS.heroDetail, by the effect density setting): ponytail on / off, mixer step rate of far / off-screen heroes.
// Clips: idle / walk / run (cross-faded, walk ↔ run keep their phase, timeScale = speed / reference speed → no foot sliding),
// board / eject / death (one-shots), hit (additive flinch over whatever plays), talk / point / salute (API for cutscenes).
import * as THREE from 'three';
import { HERO_MODEL, GRAPHICS, GLB_MODELS, CREW_ANIM } from '../../config.js';
import { applyTeamColor } from '../../core/TeamColor.js';
import { getRenderSettings } from '../../core/Graphics.js';
import { loadHeroTemplate, loadHeroAnims, cloneSkinned, noRaycast } from './HeroAssets.js';
import { HeroPonytail } from './HeroPonytail.js';

const SLOT_BASE = 'A'.charCodeAt(0);
const PICK_MATERIAL = new THREE.MeshBasicMaterial({ visible: false });   // never drawn; the raycaster ignores `visible`
const _pos = new THREE.Vector3();
const _camPos = new THREE.Vector3();
const _sphere = new THREE.Sphere();
const _frustum = new THREE.Frustum();
const _proj = new THREE.Matrix4();

let gameCamera = null;   // the game camera, for the distance / off-screen stepping of far heroes
/** Gives the figures the game camera (main.js once, after createScene); null = no distance / view based stepping */
export function setHeroCamera(camera) { gameCamera = camera ?? null; }

/** Deterministic idle phase of a hero slot ('A', 'B' …): two heroes of a co-op match do not breathe together */
export const heroPhase = (slot) => (((String(slot ?? 'A').charCodeAt(0) - SLOT_BASE) + 1) * CREW_ANIM.phaseStep) % 1;

/**
 * Factory for the figures of one model: { create(teamColor, phase) → HeroFigure } or null (heroes off / no model name / the
 * GLB or the clips failed to load – the caller then draws the ordinary crew figure).
 */
export async function prepareHeroFigure(model) {
  if (!HERO_MODEL.enabled || !model) return null;
  try {
    const [tpl, anims] = await Promise.all([loadHeroTemplate(model), loadHeroAnims()]);
    return { create: (teamColor, phase = 0) => new HeroFigure(tpl, anims, { teamColor, phase }) };
  } catch (err) {
    console.warn(`[hero] ${model}: model failed to load, the ordinary crew figure is used`, err);
    return null;
  }
}

/** Quality row of GRAPHICS.heroDetail for the effect density in force (one live object, no allocation) */
const detail = () => GRAPHICS.heroDetail[getRenderSettings().effectDensity] ?? GRAPHICS.heroDetail.full;

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const isStride = (name) => name === 'walk' || name === 'run';

// ---------------------------------------------------------------- corpses
// A dead hero's squad leaves the world at once, but its figure stays behind for the death clip: a visual copy in the scene,
// stepped here by real time (it is no unit, nothing of the simulation touches it) and released when the hold is over.
const corpses = new Set();
let corpseFrame = 0;
let corpseLast = -1;

function corpseLoop(now) {
  const dt = corpseLast < 0 ? 0 : Math.min(HERO_MODEL.corpseMaxDt, Math.max(0, (now - corpseLast) / 1000));
  corpseLast = now;
  for (const figure of corpses) figure.corpseStep(dt);   // a finished one removes itself (deleting while iterating a Set is safe)
  if (corpses.size) corpseFrame = requestAnimationFrame(corpseLoop);
  else { corpseFrame = 0; corpseLast = -1; }
}

/** Releases every corpse at once (mission end, tools); a figure that is still alive is not touched */
export function disposeHeroCorpses() {
  for (const figure of [...corpses]) figure.releaseCorpse();
}

export class HeroFigure extends THREE.Group {
  /** @param {object} o { teamColor, phase 0..1 } */
  constructor(tpl, anims, { teamColor, phase = 0 }) {
    super();
    this.name = `Hero:${tpl.model}`;
    this.isHeroFigure = true;
    this.tpl = tpl;
    tpl.users++;
    this.anims = anims;
    this.glbScale = HERO_MODEL.sizeRatio;   // Crew.load scales the figure by this (the export is already in game units)
    this.teamColor = teamColor;
    this.phase = phase;
    this.disposed = false;
    this.corpse = false;
    this.corpseAge = 0;
    this.corpseEnd = 0;

    this.root = cloneSkinned(tpl.scene);
    this.add(this.root);
    this.skinned = [];
    this.root.traverse((o) => {
      if (!o.isSkinnedMesh) return;
      o.raycast = noRaycast;
      this.skinned.push(o);
    });
    this.pickBox = new THREE.Mesh(tpl.pickGeometry, PICK_MATERIAL);   // what the mouse picks (shared geometry / material)
    this.pickBox.visible = false;
    this.pickBox.castShadow = false;
    this.add(this.pickBox);
    applyTeamColor(this, teamColor);   // every textured material becomes a private copy in the team colour (textures are shared)

    this.mixer = new THREE.AnimationMixer(this.root);
    this.actions = new Map();     // logical clip name → AnimationAction (created on first use) | null
    this.current = null;          // the action that dominates the pose
    this.mode = 'loco';           // 'loco' | 'board' | 'eject' | 'gesture' | 'dead'
    this.modeTime = 0;
    this.modeEnd = 0;             // clip length of the running one-shot
    this.gestureLoop = false;
    this.locoName = null;         // idle | walk | run while mode is 'loco'
    this.speed = 0;               // units / s from Crew (setMotion)
    this.acc = 0;                 // time not yet given to the mixer (far / off-screen steps)
    this.skipped = 0;
    this.nextFade = null;         // cross-fade for the next locomotion switch (after a one-shot / gesture), null = HERO_MODEL.fade
    this.ponytail = null;
    // The bones of the ponytail chain that carry skin weight on this model (none = no ponytail, nothing to animate)
    const hair = HERO_MODEL.ponytail.bones.filter((name) => tpl.hairBones.has(name)).map((name) => this.#bone(name)).filter(Boolean);
    if (hair.length) this.ponytail = new HeroPonytail(hair);
    this.#setLoop('idle', 0);
    this.mixer.update(0);         // the idle pose at once (without it the first frame would show the bind pose)
  }

  #bone(name) {
    let found = null;
    this.root.traverse((o) => { if (!found && o.isBone && o.name === name) found = o; });
    return found;
  }

  // ---------------------------------------------------------------- Crew member API

  /** Speed (units / s) the squad moves with: picks idle / walk / run and the clip speed */
  setMotion(speed) { this.speed = speed; }

  /** Repaints the figure in the team colour (materials are private copies, the recoloured textures are cached and shared) */
  setTeamColor(color) {
    this.teamColor = color;
    applyTeamColor(this, color);
  }

  enableBatching() {}   // procedural-figure API: the hero draws its own skinned meshes

  /** One simulation tick of animation (dt = tick length); far / off-screen heroes step less often (GRAPHICS.heroDetail) */
  tick(dt) {
    if (this.disposed || this.corpse) return;
    this.acc += dt;
    if (!this.chainVisible()) { this.acc = 0; this.skipped = 0; return; }   // fog of war / inside a mech: no animation work
    if (++this.skipped < this.#interval(detail())) return;
    this.skipped = 0;
    const step = this.acc;
    this.acc = 0;
    this.#advance(step);
  }

  chainVisible() {
    for (let o = this; o; o = o.parent) if (!o.visible) return false;
    return true;
  }

  // Ticks between two mixer steps: 1 near the camera and in view; farInterval beyond farDistance, offscreenInterval out of view
  #interval(q) {
    if (q.farInterval <= 1 && q.offscreenInterval <= 1) return 1;
    const cam = gameCamera;
    if (!cam) return 1;   // no camera given (setHeroCamera): every figure steps every tick
    _pos.setFromMatrixPosition(this.matrixWorld);
    let every = _pos.distanceTo(_camPos.setFromMatrixPosition(cam.matrixWorld)) > q.farDistance ? q.farInterval : 1;
    if (q.offscreenInterval > 1) {
      _proj.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
      _frustum.setFromProjectionMatrix(_proj);
      const h = this.tpl.height * this.scale.x;
      _sphere.center.copy(_pos);
      _sphere.center.y += h / 2;
      _sphere.radius = h;
      if (!_frustum.intersectsSphere(_sphere)) every = Math.max(every, q.offscreenInterval);
    }
    return every;
  }

  // ---------------------------------------------------------------- state machine

  #advance(dt) {
    this.modeTime += dt;
    const moving = this.speed > GLB_MODELS.moveEpsilon;
    switch (this.mode) {
      case 'loco':
        this.#locomotion();
        break;
      case 'eject': // plays to its end (back to idle / walk a fade early); moving cuts it short once the crouch is deepest
        if (this.modeTime >= this.modeEnd - HERO_MODEL.fade || (moving && this.modeTime >= HERO_MODEL.eject.cancelAfter)) this.#toLoco(HERO_MODEL.fade);
        break;
      case 'gesture':
        if (moving || (!this.gestureLoop && this.modeTime >= this.modeEnd - HERO_MODEL.gestureFade)) this.#toLoco(HERO_MODEL.gestureFade);
        break;
      default: break; // board: Crew hides the figure after playBoard()'s seconds; dead: the corpse loop steps it
    }
    this.#step(dt);
  }

  #step(dt) {
    this.mixer.update(dt);
    if (!this.ponytail) return;
    if (detail().ponytail) {
      this.updateWorldMatrix(true, false);   // fresh world matrices for the spring (the figure may have moved since the last frame)
      this.ponytail.update(dt, this.matrixWorld.elements[13], HERO_MODEL.ponytail.groundClearance * this.tpl.unitsPerMeter * this.scale.x);
    } else if (this.ponytail.active) this.ponytail.rest();
  }

  // idle / walk / run from the squad speed: the clip plays at speed / reference speed, so the feet do not slide
  #locomotion() {
    const sp = this.speed;
    const unitsPerMeter = this.tpl.unitsPerMeter * this.scale.x;
    const walkRef = HERO_MODEL.walkSpeedMps * unitsPerMeter;
    const runRef = HERO_MODEL.runSpeedMps * unitsPerMeter;
    let name = 'idle';
    if (sp > GLB_MODELS.moveEpsilon) {
      const limit = (HERO_MODEL.runThreshold + (this.locoName === 'run' ? -HERO_MODEL.thresholdHysteresis : HERO_MODEL.thresholdHysteresis)) * runRef;
      name = sp > limit ? 'run' : 'walk';
    }
    this.#setLoop(name, this.nextFade ?? HERO_MODEL.fade);
    this.nextFade = null;
    if (this.locoName !== name || !this.current) return;   // the clip is missing from HeroAnims.glb: the previous one plays on
    if (name === 'walk') this.current.timeScale = clamp(sp / walkRef, HERO_MODEL.minTimeScale, HERO_MODEL.maxTimeScale);
    else if (name === 'run') this.current.timeScale = clamp(sp / runRef, HERO_MODEL.minTimeScale, HERO_MODEL.maxTimeScale);
  }

  #toLoco(fade) {
    this.mode = 'loco';
    this.locoName = null;
    this.nextFade = fade;
    this.#locomotion();
  }

  #action(name) {
    let a = this.actions.get(name);
    if (a === undefined) {
      const clip = name === 'hit' ? this.anims.hitAdditive : this.anims.clips.get(HERO_MODEL.clips[name]);
      a = clip ? this.mixer.clipAction(clip, this.root) : null;
      this.actions.set(name, a);
    }
    return a;
  }

  // Makes `next` the dominating action (cross-fade from the previous one; the very first one starts at full weight)
  #switchTo(next, fade) {
    const prev = this.current;
    next.enabled = true;
    next.play();
    if (prev && prev !== next && fade > 0) {
      next.setEffectiveWeight(1);
      prev.crossFadeTo(next, fade, false);
    } else {
      if (prev && prev !== next) prev.stop();
      next.setEffectiveWeight(1);
    }
    this.current = next;
  }

  #setLoop(name, fade) {
    const next = this.#action(name);
    if (!next || (this.locoName === name && this.current === next)) return;
    const prev = this.current;
    const prevName = this.locoName;
    next.reset();
    next.setLoop(THREE.LoopRepeat, Infinity);
    next.clampWhenFinished = false;
    next.timeScale = 1;
    const duration = next.getClip().duration;
    if (prev && isStride(prevName) && isStride(name)) {   // walk ↔ run: both cycles start with the left heel strike, keep the phase
      const d = prev.getClip().duration;
      next.time = ((prev.time % d) / d) * duration;
    } else if (name === 'idle') next.time = this.phase * duration;
    this.locoName = name;
    this.#switchTo(next, fade);
  }

  #startOnce(action, clamp, fade) {
    action.reset();
    action.setLoop(THREE.LoopOnce, 1);
    action.clampWhenFinished = clamp;
    action.timeScale = 1;
    this.locoName = null;
    this.modeTime = 0;
    this.modeEnd = action.getClip().duration;
    this.#switchTo(action, fade);
  }

  // ---------------------------------------------------------------- hero events (Crew calls them; all optional for other figures)

  /** The squad took damage: a short additive flinch over whatever plays (not while dead; a running one is not restarted early) */
  playHit() {
    if (this.disposed || this.mode === 'dead') return;
    const a = this.#action('hit');
    if (!a || (a.isRunning() && a.time < a.getClip().duration * HERO_MODEL.hitMinProgress)) return;
    a.reset();
    a.setLoop(THREE.LoopOnce, 1);
    a.clampWhenFinished = false;
    a.timeScale = 1;
    a.setEffectiveWeight(1);
    a.play();
  }

  /** Gets into a mech: the board clip (jump up and forward). @returns {number} seconds the figure must stay in the scene (0 = no clip) */
  playBoard() {
    const a = this.#action('board');
    if (this.disposed || !a || this.mode === 'dead') return 0;
    this.mode = 'board';
    this.#startOnce(a, true, HERO_MODEL.actionFade);
    return Math.min(HERO_MODEL.board.hideAt, this.modeEnd);
  }

  /** Jumps out of a mech / vehicle: the eject clip (drop and crouch), then idle / walk / run again */
  playEject() {
    const a = this.#action('eject');
    if (this.disposed || this.mode === 'dead') return;
    if (!a) { this.leaveBoard(); return; }   // no eject clip: never stay frozen in the board pose
    this.mode = 'eject';
    this.#startOnce(a, true, HERO_MODEL.actionFade);
  }

  /** Cutscene gesture 'talk' (loops until stopGesture) | 'point' | 'salute' (play once). @returns {number} seconds (Infinity = loop, 0 = none) */
  playGesture(name) {
    const a = this.#action(name);
    if (this.disposed || !a || name === 'idle' || (this.mode !== 'loco' && this.mode !== 'gesture')) return 0;
    const loop = HERO_MODEL.loopGestures.includes(name);
    this.mode = 'gesture';
    this.gestureLoop = loop;
    this.#startOnce(a, !loop, HERO_MODEL.actionFade);
    if (loop) a.setLoop(THREE.LoopRepeat, Infinity);
    return loop ? Infinity : this.modeEnd;
  }

  stopGesture() {
    if (this.mode === 'gesture') this.#toLoco(HERO_MODEL.gestureFade);
  }

  /** Leaves the board pose without a jump (the squad comes out of a bay, or the eject clip is missing): back to idle / walk / run */
  leaveBoard() {
    if (this.mode === 'board') this.#toLoco(0);
  }

  /**
   * The squad died: the figure stays in `scene` where it stood, plays the death clip, holds its last frame for
   * HERO_MODEL.death.hold seconds and is released (stepped by real time, see corpses above). dispose() is a no-op from now on.
   * @param {THREE.Object3D} scene  where the corpse is drawn (the world scene); no scene / no death clip = released at once
   * @param {boolean} visible  false when the squad was hidden (fog of war) – the corpse is too
   */
  becomeCorpse(scene, visible = true) {
    if (this.disposed || this.corpse) return;
    const a = this.#action('death');
    if (!scene || !a) { this.dispose(); return; }
    this.actions.get('hit')?.stop();
    this.mode = 'dead';
    this.#startOnce(a, true, HERO_MODEL.actionFade);
    this.speed = 0;
    this.updateWorldMatrix(true, false);
    this.matrixWorld.decompose(this.position, this.quaternion, this.scale);   // keep the place and facing of the squad
    scene.add(this);
    this.visible = visible;
    this.corpse = true;
    this.corpseAge = 0;
    this.corpseEnd = this.modeEnd + HERO_MODEL.death.hold;
    corpses.add(this);
    if (!corpseFrame) corpseFrame = requestAnimationFrame(corpseLoop);
  }

  /** One real-time step of a corpse (corpseLoop) */
  corpseStep(dt) {
    this.corpseAge += dt;
    if (this.corpseAge >= this.corpseEnd) { this.releaseCorpse(); return; }
    if (this.visible) this.#step(dt);
  }

  releaseCorpse() {
    if (!this.corpse) return;
    this.corpse = false;
    this.#release();
  }

  // ---------------------------------------------------------------- release

  /** Releases the figure (mixer, private materials, skeletons). Shared geometry, textures and clips stay. A corpse releases itself. */
  dispose() {
    if (this.disposed || this.corpse) return;
    this.#release();
  }

  #release() {
    if (this.disposed) return;
    this.disposed = true;
    corpses.delete(this);
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.root);
    this.removeFromParent();
    const own = new Set();   // private team-colour copies (userData.unique, TeamColor.js); the shared template materials stay
    for (const mesh of this.skinned) if (mesh.material?.userData?.unique) own.add(mesh.material);
    for (const m of own) m.dispose();
    for (const mesh of this.skinned) mesh.skeleton.dispose();
    this.tpl.users--;
    this.skinned.length = 0;
    this.actions.clear();
    this.current = null;
    this.ponytail = null;
    this.clear();
  }
}
