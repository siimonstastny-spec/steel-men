// Steel Men – [AB1-W2] shield bubble (visual only). Draws, in two InstancedMeshes sharing one sphere geometry and one
// material (additive, fresnel shader), (1) a translucent bubble round a mech with a personal shield (shieldHp > 0) and a
// sphere of areaShieldRadius round the carrier of an area shield, visible for a moment after an absorbed hit, brightness
// following hp / max, a short collapse when the capacity is exhausted; (2) a hit flash at the point of the hit.
// Reads only the contract fields of docs/notes/ab1-api.md (missing fields = no shield). No allocation per frame
// (per-mech interpolation state is created once when a mech first shows a shield). Follows the graphics setting
// (effectScale: below SHIELD_FX.bubbleMinEffectScale only the flash). The simulation never reads this.
import * as THREE from 'three';
import { SHIELD_FX, SIM, TEAMS } from '../config.js';
import { effectScale } from '../core/Graphics.js';
import { NM3_W2 } from '../units/glb/Nm3W2.js'; // [NM3-W2] steady dome constants

const VERT = `
varying vec3 vN; varying vec3 vV; varying vec3 vC;
void main() {
  mat4 m = modelMatrix * instanceMatrix;
  vec4 wp = m * vec4(position, 1.0);
  vN = normalize(mat3(m) * position);        // sphere: the object-space position is the normal direction
  vV = normalize(cameraPosition - wp.xyz);
  vC = instanceColor;
  gl_Position = projectionMatrix * viewMatrix * wp;
}`;
const FRAG = `
uniform float rimPower; uniform float rimGain; uniform float bodyGain;
varying vec3 vN; varying vec3 vV; varying vec3 vC;
void main() {
  float f = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), rimPower);
  gl_FragColor = vec4(vC * (bodyGain + f * rimGain), 1.0);
}`;

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();          // identity
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();
const _tint = new THREE.Color(SHIELD_FX.tintColor);
const colorCache = TEAMS.map((t) => new THREE.Color(t.color).lerp(_tint, SHIELD_FX.teamColorMix)); // shield colour per team

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

export class ShieldFx {
  /** @param {THREE.Scene} scene */
  constructor(scene) {
    this.scene = scene;
    this.geometry = new THREE.SphereGeometry(1, SHIELD_FX.sphereWidthSegments, SHIELD_FX.sphereHeightSegments);
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: FRAG,
      uniforms: { rimPower: { value: SHIELD_FX.rimPower }, rimGain: { value: SHIELD_FX.rimGain }, bodyGain: { value: SHIELD_FX.bodyGain } },
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    });
    this.bubbles = this.#makeMesh(SHIELD_FX.bubbleCapacity);
    this.flashes = this.#makeMesh(SHIELD_FX.flashCapacity);
    this.track = new Map();   // mech -> { px, py, pz, cx, cy, cz, tick, seen } (previous / current position for interpolation)
    this.frame = 0;
    this.nBubbles = 0;
    this.nFlashes = 0;
  }

  #makeMesh(capacity) {
    const mesh = new THREE.InstancedMesh(this.geometry, this.material, capacity);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.setColorAt(0, _c.setRGB(0, 0, 0));   // creates instanceColor (the shader needs it from the first frame)
    mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    mesh.count = 0;
    mesh.frustumCulled = false;
    mesh.renderOrder = SHIELD_FX.renderOrder;
    this.scene.add(mesh);
    return mesh;
  }

  /**
   * Call once per rendered frame, before renderer.render.
   * @param {object} world  World (mechs, tick)
   * @param {number} dtRender  frame seconds (unused, kept for the uniform call signature)
   * @param {number} [alpha=1]  interpolation 0..1 between the previous and the current tick (main.js `alpha`)
   */
  update(world, dtRender, alpha = 1) {
    const F = SHIELD_FX;
    const rate = SIM.tickRate;
    const bubblesOn = effectScale() >= F.bubbleMinEffectScale;
    const snap = (SIM.interpolationSnapDistance * F.snapDistanceFactor) ** 2;
    const tick = world.tick;
    this.frame++;
    this.nBubbles = 0;
    this.nFlashes = 0;
    const mechs = world.mechs;
    for (let i = 0; i < mechs.length; i++) this.#unit(mechs[i], tick, alpha, rate, bubblesOn, snap);
    // [NM2] vehicles with an area shield (deploying shield truck) – same bubble; they have no personal shield
    const vehicles = world.vehicles ?? [];
    for (let i = 0; i < vehicles.length; i++) if (vehicles[i].areaShieldMax > 0) this.#unit(vehicles[i], tick, alpha, rate, bubblesOn, snap);
    if (this.frame % SHIELD_FX.pruneEveryFrames === 0) this.#prune();
    this.bubbles.count = this.nBubbles;
    this.flashes.count = this.nFlashes;
    this.bubbles.instanceMatrix.needsUpdate = true;
    this.bubbles.instanceColor.needsUpdate = true;
    this.flashes.instanceMatrix.needsUpdate = true;
    this.flashes.instanceColor.needsUpdate = true;
  }

  /** Shields of one mech or vehicle (interpolated position) */
  #unit(mech, tick, alpha, rate, bubblesOn, snap) {
    const F = SHIELD_FX;
    {
      if (mech.destroyed || !mech.visible) return;
      const personal = (mech.shieldMax ?? 0) > 0 || (mech.shieldFxBreakTick ?? -1) >= 0 || (mech.shieldFxHitTick ?? -1) >= 0;
      const area = (mech.areaShieldMax ?? 0) > 0 || (mech.areaShieldFxBreakTick ?? -1) >= 0 || (mech.areaShieldFxHitTick ?? -1) >= 0;
      if (!personal && !area) return;
      let tr = this.track.get(mech);
      if (!tr) {
        tr = { px: mech.position.x, py: mech.position.y, pz: mech.position.z, cx: 0, cy: 0, cz: 0, tick: -1, seen: 0, domeTick: -1 };
        this.track.set(mech, tr);
      }
      tr.seen = this.frame;
      if (tr.tick !== tick) {   // a new tick: the pose of the previous tick = what was current
        if (tr.tick < 0) { tr.cx = mech.position.x; tr.cy = mech.position.y; tr.cz = mech.position.z; }
        tr.px = tr.cx; tr.py = tr.cy; tr.pz = tr.cz;
        tr.cx = mech.position.x; tr.cy = mech.position.y; tr.cz = mech.position.z;
        tr.tick = tick;
      }
      const dx = tr.cx - tr.px, dy = tr.cy - tr.py, dz = tr.cz - tr.pz;
      const k = SIM.interpolate && dx * dx + dy * dy + dz * dz <= snap ? clamp01(alpha) : 1;
      const x = tr.px + dx * k, y = tr.py + dy * k, z = tr.pz + dz * k;
      const color = colorCache[mech.paintTeam ?? mech.team] ?? colorCache[0];
      const r = mech.radius ?? 6;
      const bodyH = mech.bodyHeight ?? F.fallbackBodyHeight;
      if (personal) {
        this.#shield(tick, alpha, rate, bubblesOn, x, y, z, color, r * F.personalRadiusFactor,
          Math.max(bodyH * F.personalHeightFactor, r * F.minHalfHeightFactor), bodyH * F.personalCenterFactor, 1,
          mech.shieldHp ?? 0, mech.shieldMax ?? 0, mech.shieldFxHitTick ?? -1, mech.shieldFxHitX, mech.shieldFxHitY, mech.shieldFxHitZ,
          mech.shieldFxBreakTick ?? -1, 1);
      }
      if (area) {
        const R = mech.areaShieldRadius ?? 0;
        if (R > 0) {
          // [NM3-W2] centre = the carrier's feet and radius = areaShieldRadius, exactly what the simulation uses (Shields.js
          // pointTowards: hit points lie on the sphere round the feet); the model's shield_center (0.55 above the ground) is no different in practice
          this.#shield(tick, alpha, rate, bubblesOn, x, y, z, color, R, R, 0, F.areaIntensityFactor,
            mech.areaShieldHp ?? 0, mech.areaShieldMax ?? 0, mech.areaShieldFxHitTick ?? -1,
            mech.areaShieldFxHitX, mech.areaShieldFxHitY, mech.areaShieldFxHitZ, mech.areaShieldFxBreakTick ?? -1, F.areaFlashRadiusFactor,
            this.#deployedDome(mech, tr, tick, alpha, rate));
        }
      }
    }
  }

  /**
   * [NM3-W2] Steady faint dome of a deployed area shield (deploying shield truck): a flash at the moment it is fully unfolded,
   * then NM3_W2.shield.idleIntensity, dimmer with the remaining capacity. 0 = not deployed / empty (only hits and the collapse show).
   */
  #deployedDome(m, tr, tick, alpha, rate) {
    if (!m.areaShieldWhenDeployed || !(m.deployT >= 1) || !(m.areaShieldHp > 0)) { tr.domeTick = -1; return 0; }
    const S = NM3_W2.shield;
    if (tr.domeTick < 0) tr.domeTick = tick;
    const show = clamp01(1 - (tick - tr.domeTick + alpha) / rate / S.showSeconds);
    const strength = SHIELD_FX.minStrength + (1 - SHIELD_FX.minStrength) * clamp01(m.areaShieldHp / m.areaShieldMax);
    return (S.idleIntensity + (S.showIntensity - S.idleIntensity) * show) * strength;
  }

  /** Writes the bubble (hit window, collapse or the steady dome `idle`) and the flash of one shield */
  #shield(tick, alpha, rate, bubblesOn, x, y, z, color, radius, halfH, centerH, gain, hp, max, hitTick, hx, hy, hz, breakTick, flashScale, idle = 0) {
    const F = SHIELD_FX;
    const hitAge = hitTick >= 0 ? (tick - hitTick + alpha) / rate : Infinity;
    const breakAge = breakTick >= 0 ? (tick - breakTick + alpha) / rate : Infinity;
    if (bubblesOn) {
      let intensity = 0, grow = 1;
      if (max > 0 && hp > 0 && hitAge < F.hitSeconds) {
        const strength = F.minStrength + (1 - F.minStrength) * clamp01(hp / max);
        intensity = F.hitBaseIntensity * (1 - hitAge / F.hitSeconds) * strength;
      } else if (breakAge < F.breakSeconds && hp <= 0) {
        const f = breakAge / F.breakSeconds;
        intensity = F.breakIntensity * (1 - f);
        grow = 1 + F.breakGrow * f;
      }
      if (idle > intensity) intensity = idle; // [NM3-W2]
      if (intensity > 0 && this.nBubbles < F.bubbleCapacity) {
        _p.set(x, y + centerH, z);
        _s.set(radius * grow, halfH * grow, radius * grow);
        this.bubbles.setMatrixAt(this.nBubbles, _m.compose(_p, _q, _s));
        this.bubbles.setColorAt(this.nBubbles, _c.copy(color).multiplyScalar(intensity * gain));
        this.nBubbles++;
      }
    }
    // the flash of the latest absorbed hit; the collapse also flashes where it happened (same fields)
    if (hitAge < F.flashSeconds && hx !== undefined && this.nFlashes < F.flashCapacity) {
      const f = hitAge / F.flashSeconds;
      const rad = (F.flashRadiusFrom + (F.flashRadiusTo - F.flashRadiusFrom) * f) * flashScale;
      _p.set(hx, hy, hz);
      _s.set(rad, rad, rad);
      this.flashes.setMatrixAt(this.nFlashes, _m.compose(_p, _q, _s));
      this.flashes.setColorAt(this.nFlashes, _c.copy(color).multiplyScalar(F.flashIntensity * (1 - f)));
      this.nFlashes++;
    }
  }

  /** Forgets mechs that were not drawn this frame (destroyed / hidden / lost the shield) */
  #prune() {
    for (const [mech, tr] of this.track) if (tr.seen !== this.frame) this.track.delete(mech);
  }

  dispose() {
    this.scene.remove(this.bubbles, this.flashes);
    this.bubbles.dispose();
    this.flashes.dispose();
    this.geometry.dispose();
    this.material.dispose();
    this.track.clear();
  }
}
