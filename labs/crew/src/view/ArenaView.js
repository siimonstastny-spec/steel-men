// STEEL MEN: Crew - three.js view of the arena. Reads the simulation state (never writes it) and interpolates between
// ticks; the player's own aim (torso twist / pitch) comes from the local prediction (PlayerController), so the view
// turns at once. Draws two layers: the world (+ the upper cockpit frame on the camera), then - over a cleared depth
// buffer - the lower console fixed to the screen. Walk bob, hit shake and recoil move only the world camera.
// Grey boxes for the PoC; the look is tuned at the end of the project.

import * as THREE from 'three';
import { clamp, DEG_TO_RAD } from '../sim/math.js';
import { eyePosition } from '../sim/player.js';
import { EV } from '../sim/events.js';
import { WEAPON_KIND } from '../sim/world.js';
import { TargetsView } from './TargetsView.js';
import { EffectsView } from './EffectsView.js';
import { CockpitFrame } from './CockpitFrame.js';
import { CockpitConsole } from './CockpitConsole.js';


// scratch
const _eye = { x: 0, y: 0, z: 0 };
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class ArenaView {
  /**
   * @param {{ renderer: THREE.WebGLRenderer, sim: object, controls: object, layout: object, effectScale: number,
   *           cfg: { view, fx, frame, console, mech } }} opts
   *   cfg = { view: ARENA_VIEW, fx: ARENA_FX, frame: COCKPIT_FRAME, console: COCKPIT_CONSOLE, mech: MECH_SHAPE }
   */
  constructor({ renderer, sim, controls, layout, effectScale, cfg }) {
    this.renderer = renderer;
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

    this.buildStatic();
    this.targets = new TargetsView(this.scene, sim, v);
    this.effects = new EffectsView(this.scene, sim, cfg.fx, effectScale);
    this.frame = new CockpitFrame(this.camera, cfg.frame);
    this.console = new CockpitConsole(cfg.console, layout);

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

  /** New round: forget animation state */
  reset() {
    this.bobPhase = 0;
    this.bobY = 0;
    this.shakeTimer = 0;
    this.recoil = 0;
    this.effects.clear();
    this.console.reset();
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
  }

  /** One simulation event (called after each tick for every event of the tick) */
  onEvent(e) {
    const fx = this.cfg.fx;
    switch (e.type) {
      case EV.FIRE: {
        this.console.onFire(e.a);
        const kind = this.sim.player.arms[e.a]?.weapon.kind;
        this.recoil += (kind === WEAPON_KIND.rapid ? this.cfg.view.recoilDeg.rapid : this.cfg.view.recoilDeg.projectile) * DEG_TO_RAD;
        break;
      }
      case EV.ENEMY_FIRE: this.effects.burst(e.x, e.y, e.z, fx.sparksPerEnemyShot); break;
      case EV.IMPACT: this.effects.burst(e.x, e.y, e.z, fx.sparksPerImpact); break;
      case EV.HIT_TARGET:
        this.targets.onHit(e.a, e.b);
        this.effects.burst(e.x, e.y, e.z, fx.sparksPerHit);
        break;
      case EV.PLAYER_HIT: this.shakeTimer = this.cfg.view.shakeSeconds; break;
      default: break;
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
    const speed = Math.abs(p.speed);
    this.bobPhase += (speed * dt * Math.PI) / v.bobStepLength;
    const amp = clamp(this.controls.walkBob, 0, 1) * clamp(speed / v.bobSpeedRef, 0, 1);
    this.bobY = -Math.abs(Math.sin(this.bobPhase)) * v.bobHeight * amp;
    const roll = Math.sin(this.bobPhase) * v.bobRollDeg * DEG_TO_RAD * amp;

    let sx = 0, sy = 0, sz = 0;
    if (this.shakeTimer > 0) {
      this.shakeTimer -= dt;
      const s = v.shakeMeters * Math.max(0, this.shakeTimer / v.shakeSeconds);
      sx = (Math.random() - 0.5) * 2 * s; sy = (Math.random() - 0.5) * 2 * s; sz = (Math.random() - 0.5) * 2 * s;
    }
    this.recoil *= Math.exp(-v.recoilReturnPerSec * dt);

    this.camera.position.set(_eye.x + sx, _eye.y + this.bobY + sy, _eye.z + sz);
    this.camera.rotation.set(aim.pitch + this.recoil, torsoYaw, roll);
    this.frame.setBob(this.bobY, v.bobFrameFactor);

    this.targets.update(dt, alpha);
    this.effects.update(dt, alpha);
    this.console.update(dt, levers);
    this.draw();
  }

  /** Draws the current state again without advancing anything (paused, resized) */
  draw() {
    const r = this.renderer;
    r.autoClear = false;
    r.clear();
    r.render(this.scene, this.camera);
    r.clearDepth();
    r.render(this.console.scene, this.console.camera);
  }

  dispose() {
    this.targets.dispose();
    this.effects.dispose();
    this.frame.dispose();
    this.console.dispose();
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
