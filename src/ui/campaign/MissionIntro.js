// Steel Men – mission intro before the match starts ([M05], docs/notes/m05-intro.md). Pure presentation: it runs while the
// simulation still stands at tick 0 (solo: before startHeld is released; co-op: before this client's Continue reaches the
// others), so nothing in the world moves and every client starts the match at the same tick whatever it watched.
// Mission JSON (top level):
//   "intro": { "hide": ["units", "structures"],   // toggle: what is hidden during the intro (empty / missing = show all)
//              "fog": false,                       // false = no fog of war while it plays (default true = fog stays)
//              "letterbox": true, "skippable": true,
//              "steps": [ { "at": "m:m1" | { "x", "z" }, "zoom", "seconds", "titleKey", "speaker", "demo": "shade" | { "type", "bands" } } ] }
// Hiding: unit / structure roots get visible = false (saved, restored); batched buildings (InstancedMesh `BuildingBatch:*`,
// re-created by LOD) are moved to a layer the camera never renders, checked every frame. Fog off: the shared fog texture
// uniform points at a white 1×1 texture (ground, map objects and the mechanics overlay all read the same uniform).
import * as THREE from 'three';

const HIDE_LAYER = 31;                        // camera / shadow cameras render layer 0 only
const BATCH_PREFIX = 'BuildingBatch:';        // BuildingBatcher mesh names
const HIDE_KINDS = Object.freeze({
  units: ['mechs', 'vehicles', 'crews', 'wrecks', 'salvage'],
  structures: ['structures'],
});

/** Normalized intro of a mission definition, or null when it has none */
export function introOf(def) {
  const raw = def?.intro;
  if (!raw || !Array.isArray(raw.steps) || !raw.steps.length) return null;
  const hide = new Set((Array.isArray(raw.hide) ? raw.hide : []).filter((k) => HIDE_KINDS[k]));
  return {
    hide,
    fog: raw.fog !== false,
    letterbox: raw.letterbox !== false,
    skippable: raw.skippable !== false,
    steps: raw.steps,
    seconds: raw.steps.reduce((sum, s) => sum + (s.seconds > 0 ? s.seconds : 0), 0),
  };
}

export class MissionIntro {
  /**
   * @param {{ world: object, scene: THREE.Scene, cinematic: import('./Cinematic.js').Cinematic, fx?: object|null,
   *   voice?: import('../../audio/CampaignVoice.js').CampaignVoice|null }} opts  voice: CampaignHud's (mission already loaded)
   */
  constructor({ world, scene, cinematic, fx = null, voice = null }) {
    this.world = world;
    this.scene = scene;
    this.cinematic = cinematic;
    this.fx = fx;
    this.voice = voice;
    this.running = false;
    this.hideBatches = false;
    this.hidden = new Map();        // Object3D → visible before the intro
    this.layered = new Map();       // batch mesh → layers.mask before the intro
    this.fogUniform = null;
    this.fogValue = null;
    this.whiteTex = null;
  }

  /**
   * Plays the intro of `def` (mission definition) on this client. Resolves 'done' | 'skipped' ('none' without an intro);
   * the last shot stays until finish() (co-op: hold() shows the waiting line meanwhile).
   */
  play(def) {
    const intro = introOf(def);
    if (!intro || this.running || !this.cinematic) return Promise.resolve('none');
    this.running = true;
    for (const kind of intro.hide) this.#hideKind(kind);
    this.hideBatches = intro.hide.has('structures');
    this.#hideBatches();
    if (!intro.fog) this.#fogOff();
    const steps = intro.steps.map((s) => this.#resolveStep(s));
    return this.cinematic.playLocal({
      steps, skippable: intro.skippable, letterbox: intro.letterbox,
      onStep: (s) => this.#onStep(s),
    });
  }

  // demo preview + dubbed line of a step (id = line id in sounds/dub/<campaign>/<MISSION>/); null = intro over / skipped
  #onStep(s) {
    this.fx?.preview?.(s?.demo ?? null, s?.seconds ?? 0);
    if (s?.id && s.speaker) this.voice?.playLine({ line: s.id, speaker: s.speaker });
    else this.voice?.stop();
  }

  /** Waiting line over the last shot (co-op: the others are still watching) */
  hold(text) { if (this.running) this.cinematic.holdLocal(text); }

  /** Per frame while it runs: batches re-created by LOD are hidden too */
  update() { if (this.running && this.hideBatches) this.#hideBatches(); }

  /** Ends the intro: camera back, everything shown again, fog back */
  finish() {
    if (!this.running) return;
    this.running = false;
    this.cinematic?.endLocal();
    this.fx?.preview?.(null);
    try { this.voice?.stop(); } catch (err) { console.warn('[MissionIntro] voice stop', err); } // CampaignHud may be disposed first
    for (const [obj, vis] of this.hidden) obj.visible = vis;
    this.hidden.clear();
    for (const [mesh, mask] of this.layered) mesh.layers.mask = mask;
    this.layered.clear();
    this.hideBatches = false;
    if (this.fogUniform) this.fogUniform.value = this.fogValue;
    this.fogUniform = this.fogValue = null;
    this.whiteTex?.dispose();
    this.whiteTex = null;
  }

  dispose() {
    this.finish();
    this.world = this.scene = this.cinematic = this.fx = this.voice = null; // the voice belongs to CampaignHud
  }

  #resolveStep(s) {
    let p = null;
    try { p = s.at != null ? this.world.scenario?.points(s.at)?.[0] ?? null : null; } catch (err) { console.warn('[MissionIntro] step point', s.at, err); }
    const demo = typeof s.demo === 'string' ? { type: s.demo } : (s.demo ?? null);
    return { id: s.id ?? null, x: p?.x, z: p?.z, zoom: s.zoom, seconds: s.seconds, titleKey: s.titleKey ?? null, speaker: s.speaker ?? null, demo };
  }

  #hideKind(kind) {
    for (const list of HIDE_KINDS[kind]) {
      for (const item of this.world[list] ?? []) {
        const obj = item?.isObject3D ? item : item?.object; // wrecks / salvage keep their mesh in `.object`
        if (!obj?.isObject3D || this.hidden.has(obj)) continue;
        this.hidden.set(obj, obj.visible);
        obj.visible = false;
      }
    }
  }

  #hideBatches() {
    const children = this.scene?.children;
    if (!children) return;
    for (let i = 0; i < children.length; i++) {
      const c = children[i];
      if (!c.name.startsWith(BATCH_PREFIX) || this.layered.has(c)) continue;
      this.layered.set(c, c.layers.mask);
      c.layers.set(HIDE_LAYER);
    }
  }

  #fogOff() {
    const u = this.world.fog?.uniforms?.fogMap;
    if (!u) return;
    this.whiteTex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    this.whiteTex.needsUpdate = true;
    this.fogUniform = u;
    this.fogValue = u.value;
    u.value = this.whiteTex;
  }
}
