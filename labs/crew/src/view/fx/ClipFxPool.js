// STEEL MEN: Crew - [C88] muzzle flashes (Muzzle_*.glb, clip <Root>__fire) and impacts (Impact_*.glb, clip <Root>__hit)
// played from a pool of cloned instances. Own copy of the RTS src/fx/ClipFxPool.js (block FX1-W2) with Crew changes:
// limits from WEAPON_FX_CLIPS.byDensity of the Crew effect density, move() for held effects that follow a beam, and
// the airburst height decided here (impact(..., groundY)).
// PURELY VISUAL: no simulation state; time only from update(dt).
// Every effect name has a template (FxLibrary, never changed). An instance = template.clone(true) (geometry shared with
// the library) with converted SHARED materials (one per source material, one per tint colour) + one AnimationMixer
// whose action is paused and driven by hand (action.time = t; mixer.update(0)): exact hold_frames loops and clip end.
// Idle instances are out of the scene. Nothing is allocated in update() / when spawning from the free list (an instance
// is built once, the first time a name needs one more).
// GLB axes after the glTF export: +Y up, muzzle axis +Z, ground y = 0 of an impact at its root.
import * as THREE from 'three';
import { WEAPON_FX, WEAPON_FX_CLIPS as C } from '../../config.js';
import { effectDensity, onGraphicsChange } from '../../core/Graphics.js';

const NO_RAYCAST = () => {};
const Z_AXIS = new THREE.Vector3(0, 0, 1);
const DEG = Math.PI / 180;
const _q = new THREE.Quaternion();
const _qRoll = new THREE.Quaternion();
const _c = new THREE.Color();
const _white = new THREE.Color(1, 1, 1);

const MUZZLE = 0;
const IMPACT = 1;

const matchesAny = (patterns, name) => {
  for (let i = 0; i < patterns.length; i++) if (patterns[i].test(name)) return true;
  return false;
};

export class ClipFxPool {
  /**
   * @param {THREE.Object3D} scene
   * @param {{ get(name: string): ({ root, clips, extras }|null) }} library FxLibrary
   */
  constructor(scene, library) {
    this.scene = scene;
    this.library = library;
    this.group = new THREE.Group();
    this.group.name = 'clipFxPool';
    scene.add(this.group);
    this.entries = new Map();      // effect name -> entry (built on first use)
    this.entryList = [];
    this.actives = [];             // running instances (swap-remove, inst.idx)
    this.slots = [];               // slot -> instance (handles)
    this.freeSlots = [];
    this.activeKind = [0, 0];
    this.scorchCount = 0;
    this.seq = 0;
    this.baseMats = new Map();     // source material -> converted shared material
    this.tintMats = new Map();     // converted material -> Map(hex -> tinted material)
    this.lim = C.byDensity.full;
    this.disposed = false;
    this.#applyLimits();
    this.offGfx = onGraphicsChange(() => this.#applyLimits());
  }

  /**
   * Muzzle flash at `pos`, the effect's +Z along `dir` (unit shot direction), size = scale.
   * @returns {number} handle (-1 = nothing drawn: not loaded, limits 0, unknown name)
   */
  muzzle(name, pos, dir, scale, colorHex = -1, hold = false) {
    const entry = this.#entry(name, MUZZLE);
    if (!entry) return -1;
    let inst = entry.rapid ? this.#findRestart(entry, pos) : null;
    inst ??= this.#take(entry);
    if (!inst) return -1;
    this.#orient(entry, dir);
    this.#begin(inst, pos, _q, scale, colorHex, hold, false);
    return inst.slot + inst.gen * C.handleSlots;
  }

  /**
   * Impact at `pos` (y = 0 of the effect = pos.y), size = scale. airburst = no ground parts, no scorch.
   * @returns {number} handle (-1 = nothing drawn)
   */
  impact(name, pos, scale, colorHex = -1, airburst = false, hold = false) {
    const entry = this.#entry(name, IMPACT);
    if (!entry) return -1;
    const inst = this.#take(entry);
    if (!inst) return -1;
    _q.identity();
    this.#begin(inst, pos, _q, scale, colorHex, hold, airburst);
    return inst.slot + inst.gen * C.handleSlots;
  }

  /** Moves a running effect (held beam flash / beam end); dir = null keeps the rotation. Stale handles do nothing. */
  move(handle, pos, dir = null) {
    const inst = this.#resolve(handle);
    if (!inst) return false;
    inst.root.position.copy(pos);
    if (dir) { this.#orient(inst.entry, dir); inst.root.quaternion.copy(_q); }
    return true;
  }

  /** True while the handle's effect still runs */
  alive(handle) {
    return this.#resolve(handle) !== null;
  }

  /** Ends the hold of a held effect: it plays out to the end of its clip. Stale / -1 handles do nothing. */
  endHold(handle) {
    const inst = this.#resolve(handle);
    if (inst) inst.hold = false;
  }

  update(dt) {
    if (this.disposed) return;
    const actives = this.actives;
    for (let i = actives.length - 1; i >= 0; i--) {
      const inst = actives[i];
      const e = inst.entry;
      if (inst.phase === 0) {
        inst.t += dt;
        if (inst.hold) {
          inst.holdElapsed += dt;
          if (inst.holdElapsed >= C.maxHoldSeconds) inst.hold = false;
          else if (inst.t >= e.holdB) inst.t = e.holdA + ((inst.t - e.holdA) % (e.holdB - e.holdA));
        }
        if (inst.t >= e.duration) {
          if (inst.scorch) this.#toScorch(inst);
          else { this.#stop(inst); continue; }
        } else {
          inst.action.time = inst.t;
          inst.mixer.update(0);
        }
      } else {
        inst.scorchT += dt;
        if (inst.scorchT >= inst.scorchTotal) { this.#stop(inst); continue; }
        if (inst.scorchT >= inst.scorchNext) {
          inst.scorchNext = inst.scorchT + C.scorchStep;
          const fadeStart = inst.scorchTotal * (1 - C.scorchFadeFraction);
          const k = inst.scorchT > fadeStart ? 1 - (inst.scorchT - fadeStart) / (inst.scorchTotal - fadeStart) : 1;
          const recs = inst.meshes;
          for (let m = 0; m < recs.length; m++) {
            const r = recs[m];
            if (r.scorch) r.mesh.scale.copy(r.endScale).multiplyScalar(k);
          }
        }
      }
    }
    while (this.scorchCount > this.lim.scorchMax) {
      const v = this.#victim(null, -1, true);
      if (!v) break;
      this.#stop(v);
    }
  }

  /** Stops every running effect (round restart); instances stay for reuse */
  clear() {
    for (let i = this.actives.length - 1; i >= 0; i--) this.#stop(this.actives[i]);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.offGfx?.();
    this.offGfx = null;
    this.clear();
    for (const e of this.entryList) while (e.free.length) this.#destroy(e.free.pop());
    this.group.removeFromParent();
    for (const m of this.baseMats.values()) m.dispose();
    for (const byHex of this.tintMats.values()) for (const m of byHex.values()) m.dispose();
    this.baseMats.clear();
    this.tintMats.clear();
    this.entries.clear();
    this.entryList.length = 0;
    this.slots.length = 0;
  }

  // ------------------------------------------------------------------ entries (cold path: first use of a name)

  #entry(name, kind) {
    if (this.disposed || !name) return null;
    let e = this.entries.get(name);
    if (!e) {
      const lib = this.library.get(name);
      if (!lib || !lib.root) return null;   // not loaded yet: draw nothing, ask again next time
      e = this.#buildEntry(name, kind, lib);
      this.entries.set(name, e);
      this.entryList.push(e);
    }
    if (!e.clip) return null;
    return e.kind === kind ? e : null;
  }

  #buildEntry(name, kind, lib) {
    const fps = C.clipFps;
    let ex = lib.extras;
    if (!ex || !Object.keys(ex).length) ex = lib.root.userData ?? {};
    const want = kind === MUZZLE ? '__fire' : '__hit';
    let clip = null;
    const clips = lib.clips ?? [];
    for (let i = 0; i < clips.length; i++) if (clips[i].name.endsWith(want)) { clip = clips[i]; break; }
    clip ??= clips[0] ?? null;
    const hold = Array.isArray(ex.hold_frames) && ex.hold_frames.length >= 2 && ex.hold_frames[1] > ex.hold_frames[0];
    let hasScorch = false;
    lib.root.traverse((o) => { if (o.isMesh && matchesAny(C.scorchNodes, o.name)) hasScorch = true; });
    return {
      name, kind, template: lib.root, clip,
      duration: clip ? (clip.duration > 0 ? clip.duration : (ex.frames ?? 1) / fps) : 0,
      holdA: hold ? ex.hold_frames[0] / fps : -1,
      holdB: hold ? ex.hold_frames[1] / fps : -1,
      rapid: ex.rapid_fire === 'restart',
      rollStep: (ex.roll_step ?? 0) * DEG,
      rollCount: 0,
      tint: !!ex.tint || C.forceTintNames.includes(name),
      upright: C.uprightNames.includes(name),
      scorchSeconds: hasScorch ? (ex.scorch_seconds ?? 0) : 0,
      radiusRef: Number(ex.radius_ref) || 0,
      free: [], active: 0,
    };
  }

  /**
   * [C88 review D5] Builds the entry and one idle instance of an effect now (loading time), so the first shot in the
   * fight clones / converts nothing. muzzle = true for a Muzzle_*, false for an Impact_*.
   */
  prewarm(name, muzzle) {
    const entry = this.#entry(name, muzzle ? MUZZLE : IMPACT);
    if (!entry || entry.free.length > 0 || entry.active > 0) return;
    const perName = muzzle ? this.lim.muzzlePerName : this.lim.impactPerName;
    if (perName > 0) entry.free.push(this.#create(entry));
  }

  /** [C88 review D5] Idle prewarmed instances into the scene (true) for renderer.compile, and out again (false) */
  showIdle(on) {
    for (let i = 0; i < this.entryList.length; i++) {
      const inst = this.entryList[i].free[0];
      if (!inst) continue;
      if (on) this.group.add(inst.root); else inst.root.removeFromParent();
    }
  }

  /** Impact model's extras radius_ref (scale = wanted radius / this); 0 = unknown / not loaded */
  radiusRef(name) {
    const e = this.entries.get(name);
    if (e) return e.radiusRef;
    return Number(this.library.get(name)?.extras?.radius_ref) || 0;
  }

  // _q = rotation of a muzzle flash along dir (+ roll_step)
  #orient(entry, dir) {
    if (entry.upright || !dir) _q.identity(); else _q.setFromUnitVectors(Z_AXIS, dir);
    if (entry.rollStep > 0) {
      _qRoll.setFromAxisAngle(Z_AXIS, (entry.rollCount++ % C.rollSteps) * entry.rollStep);
      _q.multiply(_qRoll);
    }
  }

  // ------------------------------------------------------------------ materials (shared, converted once)

  #base(orig) {
    let m = this.baseMats.get(orig);
    if (m) return m;
    const gain = Math.min(orig.emissiveIntensity ?? 1, C.emissiveCap);
    const emissive = orig.emissive && orig.emissive.r + orig.emissive.g + orig.emissive.b > C.emissiveMin && gain > 0;
    if (emissive) {
      m = new THREE.MeshBasicMaterial({
        color: orig.emissive.clone().multiplyScalar(gain), transparent: true, opacity: orig.opacity,
        blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: C.additiveToneMapped,
        fog: false,
      });
      m.userData.gain = gain;
    } else if (orig.transparent || orig.opacity < 1) {
      m = new THREE.MeshBasicMaterial({ color: orig.color.clone(), transparent: true, opacity: orig.opacity, depthWrite: false,
        side: THREE.DoubleSide });
    } else {
      m = new THREE.MeshLambertMaterial({ color: orig.color.clone(), side: THREE.DoubleSide });
    }
    m.name = orig.name;
    m.userData.tintable = emissive && C.tintMaterialPrefixes.some((p) => orig.name.startsWith(p));
    m.userData.hot = orig.name.endsWith(C.hotMaterialSuffix);
    this.baseMats.set(orig, m);
    return m;
  }

  #tinted(base, hex) {
    let byHex = this.tintMats.get(base);
    if (!byHex) { byHex = new Map(); this.tintMats.set(base, byHex); }
    let m = byHex.get(hex);
    if (!m) {
      m = base.clone();
      _c.setHex(hex);
      if (base.userData.hot) _c.lerp(_white, C.hotTintWhiten);
      m.color.copy(_c).multiplyScalar(base.userData.gain ?? 1);
      byHex.set(hex, m);
    }
    return m;
  }

  // ------------------------------------------------------------------ instances

  #create(entry) {
    const root = entry.template.clone(true);
    const meshes = [];
    root.traverse((o) => {
      if (!o.isMesh) return;
      const base = this.#base(o.material);
      o.material = base;
      o.castShadow = false;
      o.receiveShadow = false;
      o.raycast = NO_RAYCAST;
      o.frustumCulled = false;   // clip scale curves start at 0: the bounding sphere would be wrong
      o.renderOrder = WEAPON_FX.renderOrder;
      meshes.push({
        mesh: o, base, tintable: base.userData.tintable,
        air: matchesAny(C.airburstHideNodes, o.name), scorch: matchesAny(C.scorchNodes, o.name),
        endScale: new THREE.Vector3(), baseScale: o.scale.clone(),
      });
    });
    const mixer = new THREE.AnimationMixer(root);
    const action = mixer.clipAction(entry.clip);
    action.play();
    action.paused = true;
    const slot = this.freeSlots.length ? this.freeSlots.pop() : this.slots.length;
    const inst = {
      entry, root, mixer, action, meshes, slot, gen: 0, idx: -1, seq: 0, t: 0, phase: 0,
      hold: false, holdElapsed: 0, scorch: false, scorchT: 0, scorchTotal: 0, scorchNext: 0, running: false,
    };
    this.slots[slot] = inst;
    return inst;
  }

  #destroy(inst) {
    inst.root.removeFromParent();
    inst.mixer.stopAllAction();
    inst.mixer.uncacheRoot(inst.root);
    this.slots[inst.slot] = null;
    this.freeSlots.push(inst.slot);
  }

  #take(entry) {
    const lim = this.lim;
    const kind = entry.kind;
    const perName = kind === MUZZLE ? lim.muzzlePerName : lim.impactPerName;
    const total = kind === MUZZLE ? lim.muzzleTotal : lim.impactTotal;
    if (perName <= 0 || total <= 0) return null;
    if (entry.active >= perName) {
      const v = this.#victim(entry, kind, false);
      if (!v) return null;
      this.#stop(v);
    } else if (this.activeKind[kind] >= total) {
      const v = this.#victim(null, kind, false);
      if (!v) return null;
      this.#stop(v);
    }
    return entry.free.pop() ?? this.#create(entry);
  }

  /** Oldest running instance, scorch-phase ones first; held ones last (a beam's flash is not stolen by a shot) */
  #victim(entry, kind, scorchOnly) {
    let best = null;
    const a = this.actives;
    for (let i = 0; i < a.length; i++) {
      const c = a[i];
      if (entry ? c.entry !== entry : (kind >= 0 && c.entry.kind !== kind)) continue;
      if (scorchOnly && c.phase !== 1) continue;
      if (!best || c.phase > best.phase || (c.phase === best.phase && (best.hold && !c.hold
        || (c.hold === best.hold && c.seq < best.seq)))) best = c;
    }
    return best;
  }

  #findRestart(entry, pos) {
    const a = this.actives;
    const r2 = C.restartDistance * C.restartDistance;
    for (let i = 0; i < a.length; i++) {
      const c = a[i];
      if (c.entry === entry && c.phase === 0 && c.root.position.distanceToSquared(pos) < r2) return c;
    }
    return null;
  }

  #begin(inst, pos, quat, scale, colorHex, hold, airburst) {
    const e = inst.entry;
    const root = inst.root;
    if (!inst.running) {
      inst.running = true;
      inst.idx = this.actives.length;
      this.actives.push(inst);
      e.active++;
      this.activeKind[e.kind]++;
      this.group.add(root);
    }
    inst.gen = (inst.gen + 1) & C.handleGenerationMask;
    inst.seq = ++this.seq;
    if (inst.phase === 1) this.scorchCount--;
    inst.phase = 0;
    inst.t = 0;
    inst.hold = hold && e.holdA >= 0;
    inst.holdElapsed = 0;
    inst.scorch = !airburst && e.scorchSeconds > 0 && this.lim.scorchMax > 0 && this.lim.scorchTime > 0;
    root.position.copy(pos);
    root.quaternion.copy(quat);
    root.scale.setScalar(scale);
    const tint = colorHex >= 0 && e.tint;
    const recs = inst.meshes;
    for (let i = 0; i < recs.length; i++) {
      const r = recs[i];
      r.mesh.material = tint && r.tintable ? this.#tinted(r.base, colorHex) : r.base;
      if (r.scorch) r.mesh.scale.copy(r.baseScale);
      r.mesh.visible = !(airburst && r.air);
    }
    inst.action.reset();
    inst.action.paused = true;
    inst.action.play();
    inst.action.time = 0;
    inst.mixer.update(0);
  }

  #toScorch(inst) {
    inst.action.time = inst.entry.duration;
    inst.mixer.update(0);
    const recs = inst.meshes;
    for (let i = 0; i < recs.length; i++) {
      const r = recs[i];
      if (r.scorch) r.endScale.copy(r.mesh.scale); else r.mesh.visible = false;
    }
    inst.phase = 1;
    inst.scorchT = 0;
    inst.scorchNext = 0;
    inst.scorchTotal = inst.entry.scorchSeconds * this.lim.scorchTime;
    this.scorchCount++;
  }

  #stop(inst) {
    if (!inst.running) return;
    inst.running = false;
    const a = this.actives;
    const last = a.pop();
    if (last !== inst) { a[inst.idx] = last; last.idx = inst.idx; }
    inst.idx = -1;
    inst.entry.active--;
    this.activeKind[inst.entry.kind]--;
    if (inst.phase === 1) this.scorchCount--;
    inst.phase = 0;
    inst.hold = false;
    inst.gen = (inst.gen + 1) & C.handleGenerationMask;
    inst.root.removeFromParent();
    inst.entry.free.push(inst);
  }

  #resolve(handle) {
    if (!(handle >= 0)) return null;
    const inst = this.slots[handle % C.handleSlots];
    if (!inst || !inst.running || inst.slot + inst.gen * C.handleSlots !== handle) return null;
    return inst;
  }

  // ------------------------------------------------------------------ graphics settings

  #applyLimits() {
    const lim = C.byDensity[effectDensity()] ?? C.byDensity.full;
    this.lim = lim;
    for (let k = 0; k < 2; k++) {
      const total = k === MUZZLE ? lim.muzzleTotal : lim.impactTotal;
      while (this.activeKind[k] > total) {
        const v = this.#victim(null, k, false);
        if (!v) break;
        this.#stop(v);
      }
    }
    for (let i = 0; i < this.entryList.length; i++) {
      const e = this.entryList[i];
      const perName = e.kind === MUZZLE ? lim.muzzlePerName : lim.impactPerName;
      while (e.active > perName) {
        const v = this.#victim(e, e.kind, false);
        if (!v) break;
        this.#stop(v);
      }
      while (e.free.length > perName) this.#destroy(e.free.pop());
    }
    while (this.scorchCount > lim.scorchMax) {
      const v = this.#victim(null, -1, true);
      if (!v) break;
      this.#stop(v);
    }
  }
}
