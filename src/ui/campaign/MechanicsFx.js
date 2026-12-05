// Steel Men – visual effects of the K5 mechanics (campaign II): furnace glow, advancing front, storm, ship launches.
// Reads `world.scenario.k5` (events `mechanic`, `shipLaunch`, instances via `k5.get(id)`, state after a restore via
// `k5.snapshot()`); never changes the simulation. Everything is batched: one ground overlay mesh (GroundFx), one storm
// InstancedMesh + one DOM tint (StormFx), four InstancedMeshes for the ships (ShipLaunchFx). No allocations in update().
// While sun / front run, the ground carries a permanent night (shade) / day (lit) tint. A cutscene step with `demo`
// (events cinematicStep / cinematic) previews a mechanic: 'shade' pulses the shade blue, 'sun' plays a heat wave,
// 'front' sweeps the front line from the edge over `bands` strips – visual only, the real state returns afterwards.
//   const fx = new MechanicsFx({ scene, world, camera, controls, parent });
//   fx.attach(world.scenario);  fx.update(dt);  fx.dispose();
import { GroundFx } from './k5/GroundFx.js';
import { StormFx } from './k5/StormFx.js';
import { ShipLaunchFx } from './k5/ShipLaunchFx.js';
import { uiConst, clamp01, smooth01, bandOfPhase, TICK_RATE } from './k5/shared.js';

const SUN_WARN_LEVEL = uiConst('sunWarnLevel', 0.3);     // glow strength in the warning phase (burn = 1)
const SUN_FADE_RATE = uiConst('sunFadeRate', 1.4);       // 1/s, approach speed of the glow
const SUN_PULSE_S = uiConst('sunPulseSeconds', 1.0);     // pulse period when the instance has no `pulse`
const WARN_PULSE_S = uiConst('sunWarnPulseSeconds', 2.4);
const FRONT_PULSE_S = uiConst('frontPulseSeconds', 1.8);
const FRONT_FOLLOW_RATE = uiConst('frontFollowRate', 1.6); // 1/s, the drawn line follows the simulated one (bands jump)
const STORM_FADE_RATE = uiConst('stormFadeRate', 2.5);
const STORM_WARN_LEVEL = uiConst('stormWarnLevel', 0.12);  // intensity shown in the warning phase when the instance has none
const MAX_SHADE = 16;                                    // = MAX_SHADE of GroundFx (shader array size)
const SUN_OFF_EPSILON = 0.004;                           // glow below this counts as off
const STORM_OFF_EPSILON = 0.01;
const FRONT_DONE_GLOW = uiConst('frontDoneGlow', 0.45);  // edge glow strength once every band is burnt (0..1)
const PULSE_WRAP = 1e4;                                  // pulse clock wraps after this many periods
const TWO_PI = Math.PI * 2;
const AMBIENT_FADE_RATE = uiConst('shadeAmbientFadeRate', 1.2); // 1/s, fade of the permanent night / day tint
const GLOW_FADE_RATE = uiConst('shadeGlowFadeRate', 3);         // 1/s, fade of the demo shade highlight
const DEMO_FRONT_SHARE = uiConst('demoFrontShare', 0.8);        // the demo front reaches its band at this share of the step
const DEMO_GLOW_PULSE_S = uiConst('demoGlowPulseSeconds', 1.2); // pulse period while a demo runs
const DEFAULT_BANDS = 8;                                        // demo front without a front mechanic / bands

export class MechanicsFx {
  /**
   * @param {{ scene: import('three').Scene, world: object, controls: { target: import('three').Vector3 }, parent?: HTMLElement }} opts
   *   world: heightAt(), map.size, paused (read only)
   */
  constructor({ scene, world, controls, parent = document.body }) {
    this.world = world;
    this.sc = null;
    this.ground = new GroundFx({ scene, world });
    this.storm = new StormFx({ scene, parent, controls });
    this.ships = new ShipLaunchFx({ scene, world });
    this.state = { sun: { on: false, phase: '' }, front: { on: false, phase: '' }, storm: { on: false, phase: '' } };
    this.shade = Array.from({ length: MAX_SHADE }, () => ({ x0: 0, z0: 0, x1: 0, z1: 0 }));
    this.shadeN = 0;
    this.frontShade = Array.from({ length: MAX_SHADE }, () => ({ x0: 0, z0: 0, x1: 0, z1: 0 }));
    this.time = 0;              // visual clock (does not run while the game is paused)
    this.pulsePhase = 0;
    this.sunLevel = 0;
    this.stormLevel = 0;
    this.frontPos = 0;
    this.frontAxis = '';
    this.frontDir = 0;
    this.frontInit = false;
    this.ambientLevel = 0;
    this.glowLevel = 0;
    this.demo = { type: '', bands: 0, t: 0, seconds: 0 }; // [M05] cutscene step preview (type '' = none)
    this.disposed = false;
    this._onMechanic = (p) => this.#onMechanic(p);
    this._onLaunch = (p) => this.ships.launch(p);
    this._onCine = (p) => { if (p && !p.on) this.#setDemo(null, 0, 0); };
    this._onCineStep = (p) => this.#setDemo(p?.demo, p?.seconds, 0);
  }

  /** (Re)subscribes to a scenario and takes the current state from `k5.snapshot()` (no fade-in after a restore) */
  attach(scenario) {
    this.detach();
    this.sc = scenario ?? null;
    this.ships.clear();
    for (const s of Object.values(this.state)) { s.on = false; s.phase = ''; }
    this.frontInit = false;
    this.#setDemo(null, 0, 0);
    if (!scenario?.k5 && !scenario?.k5cine) return;
    scenario.on('mechanic', this._onMechanic);
    scenario.on('shipLaunch', this._onLaunch);
    scenario.on('cinematic', this._onCine);
    scenario.on('cinematicStep', this._onCineStep);
    let snap = null;
    try { snap = scenario.k5?.snapshot?.(); } catch (err) { console.error('[MechanicsFx] snapshot failed', err); }
    if (Array.isArray(snap)) for (const p of snap) this.#apply(p);
    let cine = null;
    try { cine = scenario.k5cine?.snapshot?.(); } catch (err) { console.error('[MechanicsFx] cinematic snapshot failed', err); }
    if (cine?.demo) this.#setDemo(cine.demo, cine.stepSeconds, Math.max(0, cine.stepSeconds - cine.stepSecondsLeft));
    this.#readShade();
    this.#readFrontShade();
    this.sunLevel = this.#sunTarget();   // snap
    this.stormLevel = this.#stormTarget();
    this.ambientLevel = this.#ambientTarget();
  }

  detach() {
    if (this.sc) {
      this.sc.off('mechanic', this._onMechanic); this.sc.off('shipLaunch', this._onLaunch);
      this.sc.off('cinematic', this._onCine); this.sc.off('cinematicStep', this._onCineStep);
    }
    this.sc = null;
  }

  /** `dt` = frame seconds; the clock of the effects stops while `world.paused` */
  update(dt) {
    if (this.disposed) return;
    const step = this.world?.paused ? 0 : dt;
    this.time += step;
    const k5 = this.sc?.k5;
    const st = this.state;
    const demo = this.demo;
    if (demo.type) demo.t += dt;          // cutscene preview runs on the visual clock

    // pulse clock: fast in the burn phase, slow while warning / front only
    const sunInst = st.sun.on ? k5?.get?.('sun') : null;
    const period = demo.type === 'sun' ? SUN_PULSE_S
      : demo.type ? DEMO_GLOW_PULSE_S
      : st.sun.phase === 'burn'
        ? (sunInst?.p?.pulse > 0 ? sunInst.p.pulse / TICK_RATE : SUN_PULSE_S)  // k5 Sun keeps its params in `p`, in TICKS
        : (st.front.on ? FRONT_PULSE_S : WARN_PULSE_S);
    this.pulsePhase += step / period;
    if (this.pulsePhase > PULSE_WRAP) this.pulsePhase -= PULSE_WRAP;   // keep the float precise in long sessions
    const pulse = 0.5 + 0.5 * Math.sin(this.pulsePhase * TWO_PI);

    // furnace glow
    const sunTarget = this.#sunTarget();
    this.sunLevel += (sunTarget - this.sunLevel) * Math.min(1, dt * SUN_FADE_RATE);
    if (sunTarget === 0 && this.sunLevel < SUN_OFF_EPSILON) this.sunLevel = 0;
    this.ground.setSun(this.sunLevel);

    // permanent night / day light while a furnace mechanic runs (or a cutscene preview); demo highlight of the shade
    const ambientTarget = this.#ambientTarget();
    this.ambientLevel += (ambientTarget - this.ambientLevel) * Math.min(1, dt * AMBIENT_FADE_RATE);
    if (ambientTarget === 0 && this.ambientLevel < SUN_OFF_EPSILON) this.ambientLevel = 0;
    this.ground.setAmbient(this.ambientLevel);
    const glowTarget = demo.type === 'shade' ? 1 : 0;
    this.glowLevel += (glowTarget - this.glowLevel) * Math.min(1, dt * GLOW_FADE_RATE);
    this.ground.setShadeGlow(this.glowLevel);

    // front: the drawn line follows the simulated one; a 'front' preview sweeps it from the edge instead
    const inst = st.front.on ? k5?.get?.('front') : null;
    const line = inst?.line;
    if (demo.type === 'front') {
      const fi = k5?.get?.('front');
      const size = this.world?.map?.size ?? 0;
      const axis = fi?.line?.axis ?? 'x';
      const dir = fi?.line?.dir ?? 1;
      const bands = fi?.bands > 0 ? fi.bands : DEFAULT_BANDS;
      const reach = Math.min(bands, demo.bands > 0 ? demo.bands : bands);
      const t = demo.seconds > 0 ? smooth01(demo.t / (demo.seconds * DEMO_FRONT_SHARE)) : 1;
      this.frontPos = -dir * size / 2 + dir * (size / bands) * reach * t;
      this.frontInit = false;            // the real line snaps back after the preview
      this.ground.setFront(true, axis, dir, this.frontPos, 1);
    } else if (line && Number.isFinite(line.pos)) {
      if (!this.frontInit || line.axis !== this.frontAxis || line.dir !== this.frontDir) {
        this.frontPos = line.pos; this.frontAxis = line.axis; this.frontDir = line.dir; this.frontInit = true;
      } else this.frontPos += (line.pos - this.frontPos) * Math.min(1, dt * FRONT_FOLLOW_RATE);
      this.ground.setFront(true, line.axis, line.dir, this.frontPos, st.front.phase === 'done' ? FRONT_DONE_GLOW : 1);
    } else {
      this.frontInit = false;
      this.ground.setFront(false);
    }
    this.ground.setPulse(pulse);
    this.ground.update(this.time);

    // storm
    const stormTarget = this.#stormTarget();
    this.stormLevel += (stormTarget - this.stormLevel) * Math.min(1, dt * STORM_FADE_RATE);
    if (stormTarget === 0 && this.stormLevel < STORM_OFF_EPSILON) this.stormLevel = 0;
    this.storm.setIntensity(this.stormLevel);
    this.storm.update(this.time);

    this.ships.update(step, this.time);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.detach();
    this.ground.dispose();
    this.storm.dispose();
    this.ships.dispose();
    this.world = null;
  }

  // ---------- internals ----------
  #onMechanic(p) {
    this.#apply(p);
    if (p?.id === 'sun') this.#readShade();
    else if (p?.id === 'front') this.#readFrontShade();
  }

  /** Zones that protect against the front (front.mask, only with shadeProtects) → no lava drawn there */
  #readFrontShade() {
    const inst = this.sc?.k5?.get?.('front');
    const rects = inst && inst.p?.shadeProtects !== false ? inst.mask?.rects : null;
    let n = 0;
    if (rects) {
      for (let i = 0; i < rects.length && n < MAX_SHADE; i++) {
        const r = rects[i];
        if (!Number.isFinite(r?.x0) || !Number.isFinite(r?.z1)) continue;
        const d = this.frontShade[n++];
        d.x0 = r.x0; d.z0 = r.z0; d.x1 = r.x1; d.z1 = r.z1;
      }
    }
    this.ground.setFrontShade(this.frontShade, n);
  }

  #apply(p) {
    const s = p ? this.state[p.id] : null;
    if (!s) return;
    s.on = p.on !== false;
    s.phase = typeof p.phase === 'string' ? p.phase : '';
    if (p.id === 'front' && bandOfPhase(s.phase) >= 0) s.phase = 'advancing';
  }

  /** [M05] Mission intro (local, no simulation): same preview as a cutscene step; demo = null | 'shade' | { type, bands? } */
  preview(demo, seconds = 0) {
    this.#setDemo(typeof demo === 'string' ? { type: demo } : demo, seconds, 0);
  }

  /** Cutscene step preview: demo = null | { type, bands? }; seconds = step length; t = time already spent in the step */
  #setDemo(demo, seconds, t) {
    const d = this.demo;
    d.type = demo?.type ?? '';
    d.bands = demo?.bands > 0 ? demo.bands : 0;
    d.seconds = seconds > 0 ? seconds : 0;
    d.t = t > 0 ? t : 0;
  }

  #ambientTarget() {
    return this.demo.type || this.state.sun.on || this.state.front.on ? 1 : 0;
  }

  #sunTarget() {
    if (this.demo.type === 'sun') return 1;
    const s = this.state.sun;
    if (!s.on) return 0;
    return s.phase === 'burn' ? 1 : (s.phase === 'warning' ? SUN_WARN_LEVEL : 0);
  }

  #stormTarget() {
    const s = this.state.storm;
    if (!s.on) return 0;
    const inst = this.sc?.k5?.get?.('storm');
    const live = inst?.intensity;
    if (Number.isFinite(live)) return clamp01(live);
    return s.phase === 'storm' ? 1 : (s.phase === 'warning' ? STORM_WARN_LEVEL : 0);
  }

  /** Shade zones of the furnace → world rects for the shader. `sun.shadeZones` = [{x0,z0,x1,z1}] | zone indices | zone refs ('m:u') */
  #readShade() {
    const sc = this.sc;
    const inst = sc?.k5?.get?.('sun');
    let n = 0;
    const add = (r) => {
      if (n >= MAX_SHADE || !r || !Number.isFinite(r.x0) || !Number.isFinite(r.z1)) return;
      const d = this.shade[n++];
      d.x0 = r.x0; d.z0 = r.z0; d.x1 = r.x1; d.z1 = r.z1;
    };
    const addZone = (entry) => {
      if (entry == null) return;
      if (typeof entry === 'number') { for (const r of sc?.zones?.zoneRects?.[entry] ?? []) add(r); return; }
      if (typeof entry === 'string') { addZone(sc?.zones?.index?.get(entry)); return; }
      if (Array.isArray(entry)) { for (const e of entry) addZone(e); return; }
      if (Number.isFinite(entry.x0)) { add(entry); return; }
      if (Array.isArray(entry.rects)) for (const r of entry.rects) add(r);
    };
    const src = inst?.shadeZones;
    if (src != null) addZone(src);
    else addZone(inst?.shade ?? inst?.params?.shade ?? sc?.def?.mechanics?.sun?.shade);
    this.shadeN = n;
    this.ground.setShade(this.shade, n);
  }
}
