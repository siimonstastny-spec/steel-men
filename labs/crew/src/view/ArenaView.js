// STEEL MEN: Crew - three.js view of the arena. Reads the simulation state (never writes it) and interpolates between
// ticks; the player's own aim (torso twist / pitch) comes from the local prediction (PlayerController), so the view
// turns at once. Draws two layers: the world (+ the upper cockpit frame on the camera), then - over a cleared depth
// buffer - the lower console fixed to the screen. Walk bob, hit shake and recoil move only the world camera.
// Grey boxes for the PoC; the look is tuned at the end of the project.
// Block C10: three passes - world (+ frame with canopy / shutter on the camera), the own arms (viewmodel, following the
// camera, over a cleared depth buffer so walls never cut them), then the console with the instrument screens. Own
// tracers, missiles and laser beams start at the arm's barrel (EffectsView.setOwnMuzzles) and meet the simulation's
// true path within COCKPIT_ARMS.tracerConvergeM.

import * as THREE from 'three';
import { clamp, lerp, lerpAngle, angleDiff, yawOf, DEG_TO_RAD } from '../sim/math.js';
import { eyePosition } from '../sim/mech.js';
import { torsoToWorld } from '../sim/aim.js';
import { EV, EV_FLAG } from '../sim/events.js';
import { TEAM } from '../sim/world.js';
import { castSegment, createHit } from '../sim/raycast.js';
import { Rng } from '../sim/Rng.js';
import { TargetsView } from './TargetsView.js';
import { EffectsView } from './EffectsView.js';
import { MechsView } from './MechsView.js';
import { CockpitFrame } from './CockpitFrame.js';
import { CockpitConsole } from './CockpitConsole.js';
import { MapObjectModels, rectFromBox } from './assets/MapObjectModels.js';
import { ArmsView } from './cockpit/ArmsView.js';
import { cockpitScreens } from './cockpit/screens.js';
import { disposeCockpitModels, hasCockpitModels, loadCockpitModels } from './cockpit/cockpitModels.js';
// [C10] own config area; to be re-exported through src/config.js by the coordinator (docs/notes/c10-cockpit.md)
import { COCKPIT_ARMS, COCKPIT_MODELS, COCKPIT_TOP, COCKPIT_WEAPONS } from '../config/cockpit.js';


// scratch
const _eye = { x: 0, y: 0, z: 0 };
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _v = new THREE.Vector3();
const _sm = { x: 0, y: 0, z: 0 };
const _types = ['none', 'none'];

/**
 * Placeholder key per mount of a mech: 'shield' (shield arm, block C8 - wins over its weapon: a workshop shield arm may
 * still carry a bash weapon), else its weapon type, else 'none'
 */
function mountTypes(mech, out) {
  const mounts = mech.def.mounts;
  for (let i = 0; i < out.length; i++) {
    const mt = mounts[i];
    out[i] = !mt ? 'none' : mt.shieldHp > 0 ? 'shield' : mt.weapon ? mt.weapon.type : 'none';
  }
  return out;
}

export class ArenaView {
  /**
   * @param {{ renderer: THREE.WebGLRenderer, sim: object, controls: object, layout: object, effectScale: number,
   *           cfg: { view, fx, frame, console, mech } }} opts
   *   cfg = { view: ARENA_VIEW, fx: ARENA_FX, frame: COCKPIT_FRAME, console: COCKPIT_CONSOLE, mech: MECH_SHAPE,
   *           mechView: MECH_VIEW }
   * @param {{ library: object, arenaId: string, mechTypes: string[] }} [opts.models]  RTS models (block C2M): shared
   *   ModelLibrary (disposed by the caller after this view), arena id (seed of the map object pick), model type per
   *   mech index. Until the library has loaded, obstacles and mechs stay grey boxes.
   */
  constructor({ renderer, sim, controls, layout, effectScale, cfg, models = null }) {
    this.renderer = renderer;
    this.disposed = false;
    this.mapBuilt = null;
    this.sim = sim;
    this.controls = controls;
    this.cfg = cfg;
    const v = cfg.view;
    this.savedAutoClear = renderer.autoClear;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(v.background);
    this.scene.fog = new THREE.Fog(v.background, v.fogNear, v.fogFar);
    this.camera = new THREE.PerspectiveCamera(v.fovDeg, 1, v.near, v.far);
    this.camera.rotation.order = 'YXZ';
    this.scene.add(this.camera);

    const hemi = new THREE.HemisphereLight(v.hemiSky, v.hemiGround, v.hemiIntensity);
    const sun = new THREE.DirectionalLight(v.sunColor, v.sunIntensity);
    sun.position.set(v.sunDir.x, v.sunDir.y, v.sunDir.z);
    this.scene.add(hemi, sun);

    // the view's own PRNG (camera shake, sparks, debris): repeatable, and never the simulation's generator
    this.rng = new Rng(v.viewSeed);
    this.buildStatic();
    this.targets = new TargetsView(this.scene, sim, v);
    this.effects = new EffectsView(this.scene, sim, cfg.fx, effectScale, this.rng);
    this.mechs = new MechsView(this.scene, sim, cfg.mechView, cfg.mech, this.rng,
      models ? { library: models.library, types: models.mechTypes } : null);
    if (models) {
      models.library.loadMapObjects()
        .then(() => this.applyMapModels(models.library, models.arenaId))
        .catch((err) => console.warn('[crew] map objects not loaded', err));
    }
    // C12: team* materials of the cockpit models (arms, console, frame) take the own team's paint, as in the RTS
    const teamColors = cfg.mechView?.modelTeamColors;
    const teamColor = teamColors?.[sim.player.team] ?? teamColors?.[0] ?? null;
    // frame / console: placeholders at once, the GLB models (COCKPIT_MODELS) replace them once loaded
    this.frame = new CockpitFrame(this.camera, cfg.frame, COCKPIT_TOP, { modelPath: COCKPIT_MODELS.frame, teamColor });
    // instrument screens: the HUD's CockpitInstruments paints the same atlas (registry keyed by the simulation)
    this.console = new CockpitConsole(cfg.console, layout,
      { screens: cockpitScreens(sim), modelPath: COCKPIT_MODELS.console, teamColor });

    // own arms (block C10): placeholders from the loadout, GLB models when COCKPIT_MODELS names any
    this.arms = new ArmsView({ camera: this.camera, cfg: COCKPIT_ARMS, shapes: COCKPIT_WEAPONS, effectScale, rng: this.rng,
      teamColor });
    this.arms.setLoadout(mountTypes(sim.player, _types));
    this.armModels = null;
    if (hasCockpitModels(COCKPIT_MODELS)) {
      loadCockpitModels(COCKPIT_MODELS).then((m) => {
        if (this.disposed) { disposeCockpitModels(m); return; }
        this.armModels = m;
        this.arms.applyModels(m);
      });
    }
    this.armMotion = { bobPhase: 0, bobAmp: 0, yawRate: 0 };
    this.armBeam = new Uint8Array(this.arms.arms.length);
    this.muzzleOffsets = new Float32Array(this.arms.arms.length * 3);   // viewmodel muzzle - sim muzzle, per mount
    this.prevYaw = NaN;

    // enemy markers for the HUD, one per mech (index = mech index): on screen + in line of sight, CSS px
    this.markers = sim.mechs.map(() => ({ on: false, x: 0, y: 0, dist: 0, pxPerM: 0 }));
    this.markerLos = new Uint8Array(sim.mechs.length);
    this.losTimer = 0;
    this.losHit = createHit();

    // [C20] spectator: a chase camera behind a living mech instead of the own (destroyed) cockpit; cfg.spectate =
    // ARENA_SPECTATE. The cockpit layers (frame, arms, console) are not drawn meanwhile.
    this.spectate = -1;
    this.specSnap = true;
    this.specX = 0; this.specY = 0; this.specZ = 0; this.specYaw = 0;
    this.specHit = createHit();

    this.width = 1;
    this.height = 1;
    this.focalPx = 1;
    this.reset();
  }

  buildStatic() {
    const v = this.cfg.view;
    const arena = this.sim.world.arena;
    const size = arena.half * 2;
    this.groundGeo = new THREE.PlaneGeometry(size + v.groundMargin * 2, size + v.groundMargin * 2);
    this.groundMat = new THREE.MeshLambertMaterial({ color: v.groundColor });
    const ground = new THREE.Mesh(this.groundGeo, this.groundMat);
    ground.rotation.x = -Math.PI / 2;
    this.grid = new THREE.GridHelper(size, Math.round(size / v.gridStep), v.gridColor, v.gridColor);
    this.grid.position.y = v.gridLift;

    const boxes = arena.obstacles.length + arena.walls.length;
    this.boxGeo = new THREE.BoxGeometry(1, 1, 1);
    this.boxMat = new THREE.MeshLambertMaterial({ color: v.boxBaseColor });
    this.boxes = new THREE.InstancedMesh(this.boxGeo, this.boxMat, boxes);
    let i = 0;
    const put = (b, color) => {
      _m.makeScale(b.maxX - b.minX, b.maxY - b.minY, b.maxZ - b.minZ);
      _m.setPosition((b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2, (b.minZ + b.maxZ) / 2);
      this.boxes.setMatrixAt(i, _m);
      this.boxes.setColorAt(i, _c.setHex(color));
      i++;
    };
    for (const b of arena.obstacles) put(b, v.obstacleColor);
    for (const b of arena.walls) put(b, v.wallColor);
    this.boxes.instanceMatrix.needsUpdate = true;
    if (this.boxes.instanceColor) this.boxes.instanceColor.needsUpdate = true;
    this.boxes.computeBoundingSphere();
    this.scene.add(ground, this.grid, this.boxes);
  }

  /**
   * Obstacles as RTS map objects (each model fitted into its collision box, which stays the simulation's); the grey
   * obstacle boxes are hidden, the outer walls stay boxes. No-op when the library has no map models (load failed).
   */
  applyMapModels(library, arenaId) {
    if (this.disposed || this.mapBuilt) return;
    const obstacles = this.sim.world.arena.obstacles;
    this.mapBuilt = new MapObjectModels(library, { seed: arenaId }).build(obstacles.map(rectFromBox), { parent: this.scene });
    if (!this.mapBuilt) return;
    _m.makeScale(0, 0, 0);
    for (let i = 0; i < obstacles.length; i++) this.boxes.setMatrixAt(i, _m);   // obstacles come first in buildStatic
    this.boxes.instanceMatrix.needsUpdate = true;
    this.boxes.computeBoundingSphere();
  }

  /** New round: forget animation state */
  reset() {
    this.bobPhase = 0;
    this.bobY = 0;
    this.shakeTimer = 0;
    this.recoil = 0;
    this.deathTime = 0;
    this.losTimer = 0;
    this.markerLos.fill(0);
    for (const mk of this.markers) mk.on = false;
    this.rng.seed(this.cfg.view.viewSeed);
    this.effects.clear();
    this.mechs.reset();
    this.console.reset();
    this.arms.reset();
    this.prevYaw = NaN;
    this.setSpectate(-1);
  }

  /**
   * [C20] Watch mech i through the chase camera (-1 = back in the own cockpit). A new mech snaps the camera behind it;
   * the cockpit frame (with its shutter) hides meanwhile, arms and console are skipped in draw().
   */
  setSpectate(i) {
    const next = this.cfg.spectate && i >= 0 && i < this.sim.mechs.length ? i : -1;
    if (next === this.spectate) return;
    this.spectate = next;
    this.specSnap = true;
    this.frame.group.visible = next < 0;
  }

  /** Screen size in CSS px (after renderer.setSize and the control layout update) */
  resize(w, h) {
    this.width = w;
    this.height = h;
    this.camera.aspect = w / Math.max(1, h);
    this.camera.updateProjectionMatrix();
    this.focalPx = (h / 2) / Math.tan((this.camera.fov * DEG_TO_RAD) / 2);
    this.frame.layout();
    this.console.resize(w, h);
    // [C17] real top edge of the side consoles (NDC) for the arm guard b); setConsoleTop lays the arms out again
    this.arms.setConsoleTop(-1 + (2 * this.cfg.console.sideHeight * this.console.layout.u) / Math.max(1, h));
  }

  /** One simulation event (called after each tick for every event of the tick) */
  onEvent(e) {
    const fx = this.cfg.fx;
    const me = this.sim.playerIndex;
    switch (e.type) {
      case EV.FIRE: {
        if (e.b !== me) { this.effects.burst(e.x, e.y, e.z, fx.sparksPerEnemyShot); break; }   // other mech's muzzle
        const arm = this.sim.player.arms[e.a];
        if (arm) {
          this.console.onFire(arm.mount.index);   // the trigger on that mount's side (empty mounts have no arm)
          this.arms.onFire(arm.mount.index);      // recoil / punch / flash of that arm
        }
        const type = arm?.weapon.type;
        this.recoil += (this.cfg.view.recoilDeg[type] ?? 0) * DEG_TO_RAD;
        break;
      }
      case EV.ENEMY_FIRE: this.effects.burst(e.x, e.y, e.z, fx.sparksPerEnemyShot); break;
      case EV.IMPACT: this.effects.burst(e.x, e.y, e.z, fx.sparksPerImpact); break;
      case EV.MELEE_HIT:
        this.effects.burst(e.x, e.y, e.z, fx.sparksPerMelee);
        if (e.b === me) this.shakeTimer = this.cfg.view.shakeSeconds;   // own fist landed: the cockpit jolts
        break;
      case EV.MISSILE_HIT: this.effects.burst(e.x, e.y, e.z, fx.sparksPerMissile); break;
      case EV.SHIELD_HIT:
        if (e.b !== me && !(e.f & EV_FLAG.BEAM)) this.effects.burst(e.x, e.y, e.z, fx.sparksPerShield);
        break;
      // laser beam ticks (EV_FLAG.BEAM, every tick): no sparks (EffectsView draws the beam's own), no shake restart
      case EV.HIT_TARGET:
        this.targets.onHit(e.a, e.b);
        if (!(e.f & EV_FLAG.BEAM)) this.effects.burst(e.x, e.y, e.z, fx.sparksPerHit);
        break;
      case EV.HIT_MECH: {
        const beam = (e.f & EV_FLAG.BEAM) !== 0;
        if (e.a === me) {
          if (!beam || this.shakeTimer <= 0) { this.shakeTimer = this.cfg.view.shakeSeconds; this.arms.onHit(); }
        }
        else {
          this.mechs.onHit(e.a, e.b);
          if (!beam) this.effects.burst(e.x, e.y, e.z, fx.sparksPerHit);
        }
        break;
      }
      case EV.PART_DESTROYED: this.mechs.onPartDestroyed(e.a, e.b); break;
      case EV.MECH_DESTROYED:
        if (e.a !== me) this.effects.burst(e.x, this.cfg.mech.eyeHeight, e.z, fx.sparksPerWreck);
        break;
      default: break;
    }
  }

  /**
   * Projects the other living enemy mechs to the screen for the HUD markers (this.markers[mech index]): on = in front of
   * the camera, on screen and in line of sight (re-checked every markerLosSeconds through the static world). Teammates
   * (team match, block C4b) get no marker, so they cannot be tapped to lock either.
   */
  updateMarkers(dt, alpha) {
    const sim = this.sim;
    const v = this.cfg.view;
    const cam = this.camera;
    this.losTimer -= dt;
    const checkLos = this.losTimer <= 0;
    if (checkLos) this.losTimer = v.markerLosSeconds;
    const ex = cam.position.x, ey = cam.position.y, ez = cam.position.z;
    for (let i = 0; i < sim.mechs.length; i++) {
      const mk = this.markers[i];
      const m = sim.mechs[i];
      mk.on = false;
      if (i === sim.playerIndex || !m.alive || m.team === sim.player.team) continue;
      const x = lerp(m.prevX, m.x, alpha);
      const z = lerp(m.prevZ, m.z, alpha);
      const y = m.def.aimY;
      if (checkLos) {
        this.markerLos[i] = castSegment(sim, ex, ey, ez, x, y, z, TEAM.NONE, this.losHit) ? 0 : 1;
      }
      if (!this.markerLos[i]) continue;
      _v.set(x, y, z).project(cam);
      if (_v.z < -1 || _v.z > 1 || _v.x < -1 || _v.x > 1 || _v.y < -1 || _v.y > 1) continue;
      const dist = Math.hypot(x - ex, y - ey, z - ez);
      mk.on = true;
      mk.x = (_v.x + 1) * 0.5 * this.width;
      mk.y = (1 - _v.y) * 0.5 * this.height;
      mk.dist = dist;
      mk.pxPerM = dist > 0 ? this.focalPx / dist : 0;
    }
  }

  /** Offset of the aim target from the crosshair in CSS px (HUD marker); written into out { markerX, markerY } */
  aimMarker(controller, out) {
    out.markerX = -Math.tan(controller.aimLeadYaw) * this.focalPx;
    out.markerY = -Math.tan(controller.desiredPitch - controller.pitch) * this.focalPx;
    return out;
  }

  /**
   * Draws one frame.
   * @param {number} dt       frame seconds
   * @param {number} alpha    0..1 = accumulator / tick: targets and projectiles interpolate between the previous and the
   *                          current tick; the player's own mech is shown at the present (extrapolated by alpha)
   * @param {object} aim      predicted { torsoYaw (world), pitch } (PlayerController)
   * @param {object} levers   { moveY, turnX, aimX, aimY, fireLeft, fireRight, center } for the console
   */
  render(dt, alpha, aim, levers) {
    const v = this.cfg.view;
    const p = this.sim.player;
    // own mech at the present like the predicted legs: last tick's displacement carried on (no jitter at walls)
    const x = p.x + (p.x - p.prevX) * alpha;
    const z = p.z + (p.z - p.prevZ) * alpha;
    const torsoYaw = aim.torsoYaw;
    eyePosition(x, z, torsoYaw, this.cfg.mech, _eye);

    // walk bob (settings.controls.walkBob): a dip per step, slight roll
    const speed = Math.hypot(p.speed, p.strafeSpeed);   // walking and side-stepping both bob
    this.bobPhase += (speed * dt * Math.PI) / v.bobStepLength;
    // the gyroscope aims with the phone: a bobbing view would fight the tilt (block C4)
    const gyroDamp = this.controls.gyroMode && this.controls.gyroMode !== 'off' ? v.gyroBobDamp : 1;
    const amp = clamp(this.controls.walkBob, 0, 1) * clamp(speed / v.bobSpeedRef, 0, 1) * gyroDamp;
    this.bobY = -Math.abs(Math.sin(this.bobPhase)) * v.bobHeight * amp;
    const roll = Math.sin(this.bobPhase) * v.bobRollDeg * DEG_TO_RAD * amp;

    let sx = 0, sy = 0, sz = 0;
    if (this.shakeTimer > 0) {
      this.shakeTimer -= dt;
      const s = v.shakeMeters * Math.max(0, this.shakeTimer / v.shakeSeconds);
      sx = this.rng.range(-s, s); sy = this.rng.range(-s, s); sz = this.rng.range(-s, s);
    }
    this.recoil *= Math.exp(-v.recoilReturnPerSec * dt);

    // own mech destroyed: the cockpit sinks and rolls over
    let dropY = 0, deathRoll = 0, deathPitch = 0;
    if (!p.alive) {
      this.deathTime += dt;
      const t = clamp(this.deathTime / v.deathSeconds, 0, 1);
      const e = t * t * (3 - 2 * t);
      dropY = v.deathDrop * e;
      deathRoll = v.deathRollDeg * DEG_TO_RAD * e;
      deathPitch = v.deathPitchDeg * DEG_TO_RAD * e;
    }

    if (this.spectate >= 0) {
      this.spectatorCamera(dt, alpha);   // [C20] the own mech is a wreck: chase camera behind the watched mech
    } else {
      this.camera.position.set(_eye.x + sx, _eye.y + this.bobY + sy - dropY, _eye.z + sz);
      this.camera.rotation.set(aim.pitch + this.recoil + deathPitch, torsoYaw, roll + deathRoll);
      this.frame.setBob(this.bobY, v.bobFrameFactor);
      this.camera.updateMatrixWorld();

      // own arms: follow the camera, sway with the walk / torso turn, react to beams and lost arm parts
      const mo = this.armMotion;
      mo.bobPhase = this.bobPhase;
      mo.bobAmp = amp;
      mo.yawRate = Number.isNaN(this.prevYaw) || dt <= 0 ? 0 : angleDiff(this.prevYaw, torsoYaw) / dt;
      this.prevYaw = torsoYaw;
      this.updateArms(dt, p, x, z, torsoYaw, aim.pitch);
    }

    this.targets.update(dt, alpha);
    this.mechs.update(dt, alpha);
    this.effects.update(dt, alpha);
    if (this.spectate >= 0) for (const mk of this.markers) mk.on = false;   // [C20] nothing to lock as a spectator
    else this.updateMarkers(dt, alpha);
    this.console.update(dt, levers);
    this.draw();
  }

  /**
   * [C20] Chase camera behind the watched mech's torso (interpolated like MechsView draws it), pulled in front of a wall
   * / obstacle between the mech and the camera, following smoothly (a new mech snaps), looking at the torso.
   */
  spectatorCamera(dt, alpha) {
    const c = this.cfg.spectate;
    const m = this.sim.mechs[this.spectate];
    const x = lerp(m.prevX, m.x, alpha);
    const z = lerp(m.prevZ, m.z, alpha);
    const yaw = lerpAngle(m.prevLegYaw + m.prevTwist, m.legYaw + m.twist, alpha);
    const snap = this.specSnap || dt <= 0;
    this.specYaw = snap ? yaw : lerpAngle(this.specYaw, yaw, 1 - Math.exp(-c.yawFollowRate * dt));
    const ly = c.lookHeight;
    let cx = x + Math.sin(this.specYaw) * c.chaseDistance;   // behind = against the facing (-sin, -cos)
    let cy = c.chaseHeight;
    let cz = z + Math.cos(this.specYaw) * c.chaseDistance;
    const hit = this.specHit;
    if (castSegment(this.sim, x, ly, z, cx, cy, cz, TEAM.NONE, hit)) {
      const k = Math.max(c.minDistance, hit.t * c.chaseDistance - c.wallMargin) / c.chaseDistance;
      cx = x + (cx - x) * k; cy = ly + (cy - ly) * k; cz = z + (cz - z) * k;
    }
    if (snap) {
      this.specX = cx; this.specY = cy; this.specZ = cz;
      this.specSnap = false;
    } else {
      const f = 1 - Math.exp(-c.followRate * dt);
      this.specX += (cx - this.specX) * f;
      this.specY += (cy - this.specY) * f;
      this.specZ += (cz - this.specZ) * f;
    }
    const dx = x - this.specX, dz = z - this.specZ;
    this.camera.position.set(this.specX, this.specY, this.specZ);
    this.camera.rotation.set(Math.atan2(ly - this.specY, Math.hypot(dx, dz)), yawOf(dx, dz), 0);
    this.camera.updateMatrixWorld();
  }

  /**
   * Arms of the own mech for this frame (camera matrix already final): beams, shot-off arms (sparks at the elbow), the
   * procedural motion, then the barrel offsets for EffectsView (viewmodel muzzle - simulation muzzle, per mount).
   */
  updateArms(dt, p, x, z, torsoYaw, pitch) {
    const arms = this.arms;
    const mounts = p.def.mounts;
    arms.syncToCamera();
    this.armBeam.fill(0);
    for (let i = 0; i < p.arms.length; i++) if (p.arms[i].beamOn) this.armBeam[p.arms[i].mount.index] = 1;
    for (let i = 0; i < arms.arms.length; i++) {
      arms.setBeam(i, this.armBeam[i] === 1);
      const mt = mounts[i];
      const lost = !!mt && p.partHp[mt.part] <= 0;
      if (arms.setLost(i, lost)) {
        const at = arms.lostAt;
        this.effects.burst(at.x, at.y, at.z, COCKPIT_ARMS.lostSparks);
      }
      arms.setRaise(i, 0);     // [C13] shield / empty mounts (no sim arm) hang along the body
      arms.setWindup(i, -1);
    }
    // [C13] raise and fist wind-up from the simulation's arms; a shot within the hold time counts as raised too
    // (a client whose snapshots do not carry arm.raise yet still sees the arm up while it fires)
    const sim = this.sim;
    const hold = sim.world.armRaise?.holdSeconds ?? 0;
    for (let i = 0; i < p.arms.length; i++) {
      const arm = p.arms[i];
      const recent = arm.firedTick >= 0 && (sim.tick - arm.firedTick) * sim.dt < hold;
      arms.setRaise(arm.mount.index, recent ? 1 : (arm.raise ?? 0));
      const ws = arm.weapon.windupSeconds;
      if (ws > 0 && arm.swingTimer >= 0) arms.setWindup(arm.mount.index, 1 - arm.swingTimer / ws);
    }
    arms.update(dt, this.armMotion);

    eyePosition(x, z, torsoYaw, this.cfg.mech, _eye);
    const off = this.muzzleOffsets;
    for (let i = 0; i < arms.arms.length; i++) {
      const mt = mounts[i];
      if (!mt || !arms.muzzleWorld(i, _v)) { off[i * 3] = off[i * 3 + 1] = off[i * 3 + 2] = 0; continue; }
      torsoToWorld(mt.muzzle.x, mt.muzzle.y, mt.muzzle.z, torsoYaw, pitch, _sm);
      off[i * 3] = _v.x - (_eye.x + _sm.x);
      off[i * 3 + 1] = _v.y - (_eye.y + _sm.y);
      off[i * 3 + 2] = _v.z - (_eye.z + _sm.z);
    }
    this.effects.setOwnMuzzles(off, torsoYaw, x, z, COCKPIT_ARMS.tracerConvergeM);
  }

  /** [C10] viewport shutter of the cockpit frame: 0 = open .. 1 = closed (hook for the C9 start sequence) */
  setShutter(k) { this.frame.setShutter(k); }

  /** [C10] cockpit power 0..1: cabin lights + instrument screen brightness (hook for the C9 start sequence) */
  setCockpitPower(k) {
    this.frame.setLights(k);
    this.console.setScreenPower(k);
  }

  /** Draws the current state again without advancing anything (paused, resized) */
  draw() {
    const r = this.renderer;
    r.autoClear = false;
    r.clear();
    r.render(this.scene, this.camera);
    if (this.spectate >= 0) return;   // [C20] spectator: the world only (no own arms, no console)
    // the arms over the world (never cut by walls); hidden behind a closing viewport shutter. [C17] Own camera: same
    // pose / fov, near plane close to the eye (the forearm comes ~0.14 m in front of it)
    if (this.frame.shutter <= 0) {
      r.clearDepth();
      r.render(this.arms.scene, this.arms.eyeCamera);
    }
    r.clearDepth();
    r.render(this.console.scene, this.console.camera);
  }

  dispose() {
    this.disposed = true;   // a map-object load finishing later builds nothing
    this.mapBuilt?.dispose();
    this.mapBuilt = null;
    this.targets.dispose();
    this.mechs.dispose();
    this.effects.dispose();
    this.frame.dispose();
    this.console.dispose();
    this.arms.dispose();
    disposeCockpitModels(this.armModels);
    this.armModels = null;
    this.groundGeo.dispose();
    this.groundMat.dispose();
    this.grid.geometry.dispose();
    this.grid.material.dispose();
    this.boxes.dispose();
    this.boxGeo.dispose();
    this.boxMat.dispose();
    this.scene.clear();
    this.renderer.autoClear = this.savedAutoClear;
  }
}
