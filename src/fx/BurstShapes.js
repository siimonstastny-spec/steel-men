// Steel Men – [OL2] the four explosion shapes, built in code (fireBall, shockDome, empBlast, spiral). Visual only.
// Geometries (per effect density) and textures are shared by every effect; a mesh with its own material (opacity, colour,
// texture scroll, wobble time) is taken from a pool and returned to it, so an explosion allocates nothing after warm-up.
// Effects.js animates them (scale, fade, spin, scroll). Sizes, colours and detail: config.js BURST_SHAPES.
import * as THREE from 'three';
import { VFX, BURST_SHAPES as C } from '../config.js';
import { getRenderSettings } from '../core/Graphics.js';

const TAU = Math.PI * 2;
const DEG = Math.PI / 180;

// ---------------------------------------------------------------- textures (own seeded noise, never Math.random)

function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Tileable value noise 0..1 over u, v in 0..1 (cells × cells lattice) */
function valueNoise(rand, cells) {
  const grid = Float32Array.from({ length: cells * cells }, rand);
  const at = (x, y) => grid[(((y % cells) + cells) % cells) * cells + (((x % cells) + cells) % cells)];
  const ease = (t) => t * t * (3 - 2 * t);
  return (u, v) => {
    const x = u * cells, y = v * cells;
    const ix = Math.floor(x), iy = Math.floor(y);
    const fx = ease(x - ix), fy = ease(y - iy);
    const top = at(ix, iy) + (at(ix + 1, iy) - at(ix, iy)) * fx;
    const bottom = at(ix, iy + 1) + (at(ix + 1, iy + 1) - at(ix, iy + 1)) * fx;
    return top + (bottom - top) * fy;
  };
}

/** Tileable texture: heat(u, v, noise) 0..1 mapped onto the fire colour ramp */
function fireTexture(heat) {
  const size = C.texture.size;
  const rand = seeded(C.texture.seed);
  const coarse = valueNoise(rand, C.texture.cells);
  const fine = valueNoise(rand, C.texture.cells * 2);
  const noise = (u, v) => coarse(u, v) * (1 - C.texture.fine) + fine(u, v) * C.texture.fine;
  const ramp = C.texture.ramp.map((hex) => [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255]);
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const h = Math.min(1, Math.max(0, heat(x / size, y / size, noise))) * (ramp.length - 1);
      const i = Math.min(ramp.length - 2, Math.floor(h));
      const f = h - i;
      const o = (y * size + x) * 4;
      for (let k = 0; k < 3; k++) data[o + k] = Math.round(ramp[i][k] + (ramp[i + 1][k] - ramp[i][k]) * f);
      data[o + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

// ---------------------------------------------------------------- geometry (every shape is made of parametric patches)

class Patches {
  constructor() { this.pos = []; this.nor = []; this.uv = []; this.col = []; this.index = []; }

  /** nu × nv cells; fn(s, t) → [x, y, z, nx, ny, nz, u, v, brightness] for s, t in 0..1 */
  add(nu, nv, fn) {
    const base = this.pos.length / 3;
    for (let j = 0; j <= nv; j++) {
      for (let i = 0; i <= nu; i++) {
        const [x, y, z, nx, ny, nz, u, v, c] = fn(i / nu, j / nv);
        this.pos.push(x, y, z);
        this.nor.push(nx, ny, nz);
        this.uv.push(u, v);
        this.col.push(c, c, c);
      }
    }
    for (let j = 0; j < nv; j++) {
      for (let i = 0; i < nu; i++) {
        const a = base + j * (nu + 1) + i, b = a + nu + 1;
        this.index.push(a, b, a + 1, a + 1, b, b + 1);
      }
    }
  }

  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setIndex(this.index);
    g.computeBoundingSphere();
    return g;
  }
}

/** Lumpy flaming ball around a hot core */
function fireBallGeometry(d) {
  const S = C.fireBall;
  const p = new Patches();
  const noise = valueNoise(seeded(C.texture.seed + 1), S.lumpCells);
  const sphere = (radius, lump, bright) => (s, t) => {
    const a = s * TAU, b = (t - 0.5) * Math.PI;
    const nx = Math.cos(b) * Math.cos(a), ny = Math.sin(b), nz = Math.cos(b) * Math.sin(a);
    const n = noise(s, t) * 2 - 1;
    const r = radius + lump * n * Math.sin(t * Math.PI); // no lumps at the poles (one point there)
    return [nx * r, ny * r, nz * r, nx, ny, nz, s * S.textureRepeat, t, bright * (1 + S.lumpShade * n)];
  };
  p.add(d.around, d.rings, sphere(S.radius - S.lump, S.lump, S.outer));
  if (d.extras) p.add(Math.ceil(d.around / 2), Math.ceil(d.rings / 2), sphere(S.coreRadius, 0, S.core));
  return p.build();
}

/** Shock wave dome with a bright rim on the ground */
function shockDomeGeometry(d) {
  const S = C.shockDome;
  const p = new Patches();
  p.add(d.around, d.rings, (s, t) => {
    const a = s * TAU, b = t * Math.PI / 2;
    const nx = Math.cos(b) * Math.cos(a), ny = Math.sin(b), nz = Math.cos(b) * Math.sin(a);
    return [nx * S.radius, ny * S.radius, nz * S.radius, nx, ny, nz, s * S.textureRepeat, 0.5 + t * 0.5,
      S.bottom + (S.top - S.bottom) * t];
  });
  if (d.extras) {
    p.add(d.around, 2, (s, t) => {
      const a = s * TAU, r = S.ringInner + (S.ringOuter - S.ringInner) * t;
      const x = Math.cos(a), z = Math.sin(a);
      return [x * r, S.ringHeight, z * r, 0, 1, 0, s * S.textureRepeat, 0.25, t === 0.5 ? S.ringShade : 0];
    });
  }
  return p.build();
}

/** Electric ring wall around a flat discharge disc */
function empBlastGeometry(d) {
  const S = C.empBlast;
  const p = new Patches();
  const profile = S.profile; // [radius, y, brightness] bottom to top
  const streak = (s) => 1 - S.streak * (0.5 - 0.5 * Math.cos(s * TAU * S.streaks));
  p.add(d.around, (profile.length - 1) * d.profileSteps, (s, t) => {
    const k = Math.min(profile.length - 2, Math.floor(t * (profile.length - 1)));
    const f = t * (profile.length - 1) - k;
    const r = profile[k][0] + (profile[k + 1][0] - profile[k][0]) * f;
    const y = profile[k][1] + (profile[k + 1][1] - profile[k][1]) * f;
    const c = profile[k][2] + (profile[k + 1][2] - profile[k][2]) * f;
    const a = s * TAU, x = Math.cos(a), z = Math.sin(a);
    return [x * r, y, z * r, x, 0, z, s * S.textureRepeat, t, c * streak(s)];
  });
  if (d.extras) {
    p.add(d.around, 2, (s, t) => {
      const a = s * TAU, r = S.discInner + (S.discOuter - S.discInner) * t;
      const x = Math.cos(a), z = Math.sin(a);
      return [x * r, S.discHeight, z * r, 0, 1, 0, s * S.textureRepeat, 0.35, t === 0.5 ? S.discShade * streak(s) : 0];
    });
  }
  return p.build();
}

/** Rising helical ribbon, brightest along its middle, fading at both ends */
function spiralGeometry(d) {
  const S = C.spiral;
  const p = new Patches();
  p.add(Math.ceil(S.turns * d.perTurn), 2, (s, t) => {
    const a = S.startDeg * DEG + s * S.turns * TAU;
    const x = Math.cos(a), z = Math.sin(a);
    const mid = t === 0.5;
    const r = mid ? S.radius : S.edgeRadius;
    const y = S.bottom + s * S.rise + t * S.width;
    const fade = Math.min(1, s * S.fadeIn + S.endShade, (1 - s) * S.fadeOut + S.endShade);
    return [x * r, y, z * r, x, 0, z, s * S.textureRepeat, (y - S.bottom) / (S.rise + S.width), fade * (mid ? 1 : S.edgeShade)];
  });
  return p.build();
}

const BUILDERS = { fireBall: fireBallGeometry, shockDome: shockDomeGeometry, empBlast: empBlastGeometry, spiral: spiralGeometry };

// ---------------------------------------------------------------- material

const VERTEX_PARS = 'uniform float uScroll;\nuniform float uTime;\nuniform float uWobble;\nvarying float vFacing;\n';
const VERTEX_WOBBLE = `#include <begin_vertex>
  transformed += normal * (uWobble * sin(position.x * 0.55 + uTime * 9.0) * sin(position.y * 0.45 + uTime * 7.0)
    * cos(position.z * 0.5 + uTime * 8.0));`;
const VERTEX_FACING = `#include <project_vertex>
  vFacing = abs(dot(normalize(normalMatrix * normal), normalize(-mvPosition.xyz)));`;
const VERTEX_SCROLL = `#include <uv_vertex>
  #ifdef USE_MAP
    vMapUv.y += uScroll;
  #endif`;
const FRAGMENT_PARS = 'uniform float uSoft;\nuniform float uRim;\nvarying float vFacing;\n';
// uSoft fades the silhouette (a glowing ball), uRim fades the middle (a thin shell)
const FRAGMENT_ALPHA = `diffuseColor.a *= mix(1.0, vFacing * vFacing, uSoft) * mix(1.0, 1.0 - vFacing * vFacing, uRim);
  #include <opaque_fragment>`;

function burstMaterial(map) {
  const material = new THREE.MeshBasicMaterial({
    map, vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide,
    forceSinglePass: true, // else three draws a transparent double-sided mesh twice and rebuilds its program key each time
    blending: VFX.additive ? THREE.AdditiveBlending : THREE.NormalBlending,
  });
  const uniforms = {
    uScroll: { value: 0 }, uTime: { value: 0 }, uWobble: { value: 0 }, uSoft: { value: 0 }, uRim: { value: 0 },
  };
  material.userData.uniforms = uniforms;
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = VERTEX_PARS + shader.vertexShader
      .replace('#include <uv_vertex>', VERTEX_SCROLL)
      .replace('#include <begin_vertex>', VERTEX_WOBBLE)
      .replace('#include <project_vertex>', VERTEX_FACING);
    shader.fragmentShader = FRAGMENT_PARS + shader.fragmentShader.replace('#include <opaque_fragment>', FRAGMENT_ALPHA);
  };
  material.customProgramCacheKey = () => 'burstShape';
  return material;
}

// ---------------------------------------------------------------- pool

export class BurstShapes {
  constructor() {
    this.textures = null;               // { ball, band }, created with the first mesh
    this.geometries = new Map();        // effect density → { shape key → geometry }
    this.free = [new Map(), new Map()]; // [plain, textured]: shape key → released meshes
    this.all = [];                      // every mesh ever created (dispose)
  }

  #textures() {
    return (this.textures ??= {
      // fire ball: patches of hot and cold flame
      ball: fireTexture((u, v, noise) => (noise(u, v) - 0.5) * C.texture.ballContrast + C.texture.ballHeat),
      // ring shapes: v = 0.25 red, v = 0.75 yellow, repeating so that scrolling stays seamless
      band: fireTexture((u, v, noise) => 0.5 - C.texture.bandRange * Math.cos(TAU * (v - 0.25))
        + (noise(u, v) - 0.5) * C.texture.bandContrast),
    });
  }

  #geometry(key) {
    const density = getRenderSettings().effectDensity;
    const detail = C.byDensity[density] ?? C.byDensity.full;
    let set = this.geometries.get(detail);
    if (!set) this.geometries.set(detail, set = {});
    return (set[key] ??= BUILDERS[key](detail));
  }

  /**
   * A mesh of shape `key` (fireBall | shockDome | empBlast | spiral) in `color` (null = white); textured = false gives a
   * plain glow without the fire texture. null for an unknown key. Give it back with release().
   */
  acquire(key, color = null, textured = true) {
    if (!BUILDERS[key]) return null;
    const pool = this.free[textured ? 1 : 0];
    let list = pool.get(key);
    if (!list) pool.set(key, list = []);
    let mesh = list.pop();
    if (!mesh) {
      const map = textured ? (key === 'fireBall' ? this.#textures().ball : this.#textures().band) : null;
      mesh = new THREE.Mesh(this.#geometry(key), burstMaterial(map));
      mesh.renderOrder = VFX.renderOrder;
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.raycast = () => {};
      mesh.userData.key = key;
      mesh.userData.textured = textured;
      this.all.push(mesh);
    }
    mesh.geometry = this.#geometry(key); // follows a change of the effect density
    const detail = C.byDensity[getRenderSettings().effectDensity] ?? C.byDensity.full;
    const u = mesh.material.userData.uniforms;
    u.uScroll.value = 0;
    u.uTime.value = 0;
    u.uWobble.value = C[key].wobble * detail.wobble;
    u.uSoft.value = C[key].soft;
    u.uRim.value = C[key].rim;
    mesh.material.color.set(color ?? 0xffffff);
    mesh.material.opacity = 1;
    mesh.visible = true;
    mesh.position.set(0, 0, 0);
    mesh.rotation.set(0, 0, 0);
    mesh.scale.set(1, 1, 1);
    return mesh;
  }

  /** Per-frame animation: scroll = texture offset to add, dt = seconds (wobble) */
  animate(mesh, dt, scroll = 0) {
    const u = mesh.material.userData.uniforms;
    u.uTime.value += dt;
    u.uScroll.value = (u.uScroll.value + scroll) % 1;
  }

  /** The mesh (already removed from the scene) goes back to the pool */
  release(mesh) {
    this.free[mesh.userData.textured ? 1 : 0].get(mesh.userData.key)?.push(mesh);
  }

  dispose() {
    for (const mesh of this.all) {
      mesh.removeFromParent();
      mesh.material.dispose();
    }
    this.all.length = 0;
    for (const pool of this.free) pool.clear();
    for (const set of this.geometries.values()) for (const geo of Object.values(set)) geo.dispose();
    this.geometries.clear();
    if (this.textures) { this.textures.ball.dispose(); this.textures.band.dispose(); this.textures = null; }
  }
}
