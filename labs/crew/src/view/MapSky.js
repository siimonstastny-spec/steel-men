// STEEL MEN: Crew - sky dome of a big map (block C28b): gradient from the horizon (= the fog colour, so distant buildings
// fade into it) over `mid` to the zenith, glow and disc of the sun in the map's sun direction, soft seeded clouds
// (static; off on GRAPHICS.map.skyClouds = false). One sphere, one draw call: drawn first (renderOrder), no depth test /
// write, rotated with the camera in the vertex shader but never moved (no parallax, nothing to update per frame), no fog.
// [C52] Space sky (sky.kind 'space', MAP_SETTINGS): seeded stars computed in the shader on a cube-face grid (layers by
// GRAPHICS.map.skyStars; stars smaller than a pixel are spread and dimmed, no flicker) and a planet disc (gnomonic
// projection around its direction: terminator from the sun direction, seeded maria, polar cap, limb darkening, thin lit
// rim). Still one sphere, one draw call; the variants are shader defines (SKY_STARS, SKY_PLANET).
//
//   const sky = new MapSky({ sky: MAP_PLANETS.earth.sky, horizon: look.background, sunDir: look.sunDir,
//     clouds: mapGraphics().skyClouds, stars: mapGraphics().skyStars, cfg: MAP_SKY });
//   scene.add(sky.mesh);  ...  sky.setClouds(false);  sky.setStars(1);  sky.dispose();
import * as THREE from 'three';

const VERT = /* glsl */`
varying vec3 vSkyDir;
void main() {
  vSkyDir = position;
  // camera rotation only (no translation): the dome is always centred on the camera
  vec4 clip = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
  gl_Position = vec4(clip.xy, 0.0, clip.w);
}
`;

const FRAG = /* glsl */`
uniform vec3 sHorizon;
uniform vec3 sMid;
uniform vec3 sZenith;
uniform vec3 sSunDir;
uniform vec3 sSunGlow;
uniform vec4 sShape;      // mid height, glow power, glow strength, -
uniform vec2 sDisc;       // disc power, disc strength
uniform vec4 sCloud;      // scale, coverage, softness, opacity
uniform vec4 sCloud2;     // offset x, offset z, horizon fade, bend
uniform vec3 sCloudLit;
uniform vec3 sCloudShade;
varying vec3 vSkyDir;

float sHash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float sNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = sHash(i), b = sHash(i + vec2(1.0, 0.0)), c = sHash(i + vec2(0.0, 1.0)), d = sHash(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float sFbm(vec2 p) {
  float sum = 0.0, amp = 0.5, norm = 0.0;
  for (int o = 0; o < SKY_OCTAVES; o++) {
    sum += sNoise(p) * amp;
    norm += amp;
    amp *= 0.5;
    p = mat2(1.6, 1.2, -1.2, 1.6) * p;   // rotate + scale between octaves (no grid alignment)
  }
  return sum / norm;
}

#ifdef SKY_STARS
uniform vec4 sStar[SKY_STAR_SLOTS];        // cells per cube face, chance, radius (cells), seed offset
uniform vec2 sStarBright[SKY_STAR_SLOTS];  // brightness min, max
uniform vec3 sStarTintA;
uniform vec3 sStarTintB;
uniform vec2 sStarFx;                      // horizon fade (sine of the elevation), smallest star (pixels)

// hash of integer-like cell coordinates (stable for large cell indices)
float sHashS(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

vec3 sStars(vec3 d) {
  vec3 a = abs(d);
  vec2 uv;
  float face;
  if (a.x >= a.y && a.x >= a.z) { uv = d.zy / a.x; face = d.x > 0.0 ? 0.0 : 1.0; }
  else if (a.y >= a.z) { uv = d.xz / a.y; face = d.y > 0.0 ? 2.0 : 3.0; }
  else { uv = d.xy / a.z; face = d.z > 0.0 ? 4.0 : 5.0; }
  uv = uv * 0.5 + 0.5;
  // pixel footprint taken before any branch of the loop (derivatives in uniform control flow)
  float pxUv = max(fwidth(uv.x), fwidth(uv.y)) * sStarFx.y;
  vec3 sum = vec3(0.0);
  for (int l = 0; l < SKY_STARS; l++) {
    vec4 L = sStar[l];
    vec2 g = uv * L.x;
    vec2 cell = floor(g);
    vec2 key = cell + vec2(face * 97.0 + L.w, L.w * 3.0);
    if (sHashS(key) > L.y) continue;
    // centre inside its own cell (a star never crosses a cell border)
    vec2 pos = cell + L.z + vec2(sHashS(key + 17.31), sHashS(key + 41.97)) * (1.0 - 2.0 * L.z);
    float rr = max(L.z, pxUv * L.x);
    float k = (1.0 - smoothstep(0.0, rr, length(g - pos))) * (L.z * L.z) / (rr * rr);
    float b = mix(sStarBright[l].x, sStarBright[l].y, pow(sHashS(key + 5.13), 3.0));
    sum += mix(sStarTintA, sStarTintB, sHashS(key + 9.71)) * b * k;
  }
  return sum * smoothstep(0.0, sStarFx.x, d.y);
}
#endif

#ifdef SKY_PLANET
uniform vec3 sPlanetDir;
uniform vec3 sPlanetRight;
uniform vec3 sPlanetUp;
uniform vec4 sPlanetShape;   // tan(angular radius), limb exponent, terminator softness, night brightness
uniform vec4 sPlanetMaria;   // scale, amount, cap start, light
uniform vec3 sPlanetPlains;
uniform vec3 sPlanetDark;
uniform vec3 sPlanetCap;
uniform vec2 sPlanetRim;     // width (disc radii), strength
uniform vec3 sPlanetRimCol;

// the planet over the sky colour: disc in gnomonic coordinates q (|q| = 1 at the edge), lit by the sun direction
vec3 sPlanet(vec3 d, vec3 col) {
  float c = dot(d, sPlanetDir);
  vec2 q = vec2(dot(d, sPlanetRight), dot(d, sPlanetUp)) / (max(c, 1e-3) * sPlanetShape.x);
  float r = length(q);
  float aa = max(fwidth(r), 1e-4);   // before the early return (derivatives in uniform control flow)
  if (c <= 0.0 || r > 1.0 + sPlanetRim.x + 0.05) return col;
  float cover = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, r);
  float z = sqrt(max(0.0, 1.0 - r * r));
  // surface normal facing the viewer
  vec3 n = sPlanetRight * q.x + sPlanetUp * q.y - sPlanetDir * z;
  float lit = dot(n, sSunDir);
  float shade = smoothstep(-sPlanetShape.z, sPlanetShape.z, lit) * mix(0.55, 1.0, max(lit, 0.0));
  // seeded maria in stereographic coordinates (squeezed towards the limb), polar cap along the planet's north
  vec2 sp = q / (1.0 + z);
  float m = sFbm(sp * sPlanetMaria.x + 3.7);
  vec3 pc = mix(sPlanetPlains, sPlanetDark, smoothstep(0.45, 0.72, m) * sPlanetMaria.y);
  pc = mix(pc, sPlanetCap, smoothstep(sPlanetMaria.z, sPlanetMaria.z + 0.06, q.y + (m - 0.5) * 0.1));
  pc *= mix(0.6, 1.0, pow(z, sPlanetShape.y)) * sPlanetMaria.w;
  pc *= max(shade, sPlanetShape.w);
  col = mix(col, pc, cover);
  // thin lit haze just outside the edge (sun side only)
  vec3 nl = sPlanetRight * (q.x / max(r, 1e-4)) + sPlanetUp * (q.y / max(r, 1e-4));
  float haze = (1.0 - smoothstep(1.0, 1.0 + sPlanetRim.x, r)) * step(1.0 - aa, r) * max(dot(nl, sSunDir), 0.0);
  return col + sPlanetRimCol * haze * sPlanetRim.y;
}
#endif

void main() {
  vec3 d = normalize(vSkyDir);
  float hp = max(d.y, 0.0);
  vec3 col = mix(sHorizon, sMid, smoothstep(0.0, sShape.x, hp));
  col = mix(col, sZenith, smoothstep(sShape.x, 1.0, hp));
  float s = max(dot(d, sSunDir), 0.0);
#ifdef SKY_CLOUDS
  if (d.y > 0.0) {
    vec2 p = d.xz / (d.y + sCloud2.w) * sCloud.x + sCloud2.xy;
    float n = sFbm(p);
    float c = smoothstep(sCloud.y, sCloud.y + sCloud.z, n) * smoothstep(0.0, sCloud2.z, d.y) * sCloud.w;
    // thicker parts darker underneath, the sun side lit
    float thick = smoothstep(sCloud.y, sCloud.y + sCloud.z * 2.5, n);
    vec3 cc = mix(sCloudLit, sCloudShade, thick * (1.0 - 0.6 * s));
    col = mix(col, cc, c);
  }
#endif
#ifdef SKY_STARS
  col += sStars(d);
#endif
#ifdef SKY_PLANET
  col = sPlanet(d, col);
#endif
  col += sSunGlow * (pow(s, sShape.y) * sShape.z + pow(s, sDisc.x) * sDisc.y);
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/**
 * [C52] Uniforms of a space sky: star layers (padded to the shader's slots) and the planet disc with its basis (right =
 * the disc's x, up = its north, turned by `tilt` around its direction). Load time only.
 */
function spaceUniforms(sky, cfg, slots) {
  const u = {};
  const st = sky.stars;
  if (st) {
    const layers = [], bright = [];
    for (let i = 0; i < Math.max(1, slots); i++) {
      const L = st.layers[Math.min(i, st.layers.length - 1)];
      const seed = ((cfg.starSeed * (i + 1) * 0.618034) % 1) * 97;   // view look only, never the simulation's generator
      layers.push(new THREE.Vector4(L.cells, L.chance, L.radius, seed));
      bright.push(new THREE.Vector2(L.brightness[0], L.brightness[1]));
    }
    Object.assign(u, {
      sStar: { value: layers },
      sStarBright: { value: bright },
      sStarTintA: { value: new THREE.Color(st.tint[0]) },
      sStarTintB: { value: new THREE.Color(st.tint[1]) },
      sStarFx: { value: new THREE.Vector2(st.horizonFade, cfg.minStarPixels) },
    });
  }
  const p = sky.planet;
  if (p) {
    const dir = new THREE.Vector3(p.dir.x, p.dir.y, p.dir.z).normalize();
    const right = new THREE.Vector3().crossVectors(dir, new THREE.Vector3(0, 1, 0));
    if (right.lengthSq() < 1e-8) right.set(1, 0, 0);
    right.normalize();
    const up = new THREE.Vector3().crossVectors(right, dir).normalize();
    right.applyAxisAngle(dir, p.tilt);
    up.applyAxisAngle(dir, p.tilt);
    Object.assign(u, {
      sPlanetDir: { value: dir },
      sPlanetRight: { value: right },
      sPlanetUp: { value: up },
      sPlanetShape: { value: new THREE.Vector4(Math.tan(p.radius), p.limb, p.terminator, p.night) },
      sPlanetMaria: { value: new THREE.Vector4(p.mariaScale, p.mariaAmount, p.capStart, p.light) },
      sPlanetPlains: { value: new THREE.Color(p.plains) },
      sPlanetDark: { value: new THREE.Color(p.maria) },
      sPlanetCap: { value: new THREE.Color(p.cap) },
      sPlanetRim: { value: new THREE.Vector2(p.rim, p.rimStrength) },
      sPlanetRimCol: { value: new THREE.Color(p.rimColor) },
    });
  }
  return u;
}

export class MapSky {
  /**
   * @param {object} opts
   * @param {object} opts.sky       MAP_PLANETS.<planet>.sky
   * @param {number} opts.horizon   horizon colour (the planet's look.background = fog colour)
   * @param {{ x: number, y: number, z: number }} opts.sunDir  direction towards the sun (look.sunDir)
   * @param {boolean} opts.clouds   draw the clouds (GRAPHICS.map.skyClouds)
   * @param {number} [opts.stars]   [C52] star layers of a space sky (GRAPHICS.map.skyStars)
   * @param {object} opts.cfg       MAP_SKY
   */
  constructor({ sky, horizon, sunDir, clouds, stars = 0, cfg }) {
    this.hasClouds = !!sky.clouds;
    // [C52] space sky: star layers the data has (clamped to the shader's slots), planet disc
    const space = sky.kind === 'space';
    this.starLayers = space && sky.stars ? Math.min(sky.stars.layers.length, cfg.space.maxStarLayers) : 0;
    const cl = sky.clouds ?? { scale: 1, coverage: 1, softness: 1, opacity: 0, horizonFade: 1, bend: 1, lit: 0xffffff, shade: 0xffffff };
    // seeded offset of the cloud pattern (the view's look only; never the simulation's generator)
    const ox = ((cfg.seed * 0.618034) % 1) * cfg.seedSpread;
    const oz = ((cfg.seed * 0.414214) % 1) * cfg.seedSpread;
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      defines: { SKY_OCTAVES: cfg.cloudOctaves, SKY_STAR_SLOTS: Math.max(1, this.starLayers) },
      extensions: { derivatives: true },   // fwidth (stars, planet edge) on WebGL1
      uniforms: {
        ...(space ? spaceUniforms(sky, cfg.space, this.starLayers) : {}),
        sHorizon: { value: new THREE.Color(horizon) },
        sMid: { value: new THREE.Color(sky.mid) },
        sZenith: { value: new THREE.Color(sky.zenith) },
        sSunDir: { value: new THREE.Vector3(sunDir.x, sunDir.y, sunDir.z).normalize() },
        sSunGlow: { value: new THREE.Color(sky.sunGlow) },
        sShape: { value: new THREE.Vector4(sky.midHeight, sky.glowPower, sky.glowStrength, 0) },
        sDisc: { value: new THREE.Vector2(sky.discPower, sky.discStrength) },
        sCloud: { value: new THREE.Vector4(cl.scale, cl.coverage, cl.softness, cl.opacity) },
        sCloud2: { value: new THREE.Vector4(ox, oz, cl.horizonFade, cl.bend) },
        sCloudLit: { value: new THREE.Color(cl.lit) },
        sCloudShade: { value: new THREE.Color(cl.shade) },
      },
      side: THREE.BackSide,
      depthTest: false,
      depthWrite: false,
      fog: false,
    });
    if (space && sky.planet) this.material.defines.SKY_PLANET = '';
    this.setClouds(clouds);
    this.setStars(stars);
    this.geometry = new THREE.SphereGeometry(cfg.radius, cfg.widthSegments, cfg.heightSegments);
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.name = 'mapSky';
    this.mesh.renderOrder = cfg.renderOrder;
    this.mesh.frustumCulled = false;      // positioned in the shader around every camera
    this.mesh.matrixAutoUpdate = false;
  }

  /** Clouds on / off (recompiles the shader once) */
  setClouds(on) {
    const want = on && this.hasClouds;
    if (want === ('SKY_CLOUDS' in this.material.defines)) return;
    if (want) this.material.defines.SKY_CLOUDS = '';
    else delete this.material.defines.SKY_CLOUDS;
    this.material.needsUpdate = true;
  }

  /** [C52] Star layers of a space sky (0 = none; clamped to the sky's layers; recompiles the shader once) */
  setStars(n) {
    const want = Math.max(0, Math.min(Math.floor(n ?? 0), this.starLayers));
    const defines = this.material.defines;
    const have = 'SKY_STARS' in defines ? defines.SKY_STARS : 0;
    if (want === have) return;
    if (want > 0) defines.SKY_STARS = want;
    else delete defines.SKY_STARS;
    this.material.needsUpdate = true;
  }

  dispose() {
    this.mesh.removeFromParent();
    this.geometry.dispose();
    this.material.dispose();
  }
}
