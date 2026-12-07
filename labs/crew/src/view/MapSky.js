// STEEL MEN: Crew - sky dome of a big map (block C28b): gradient from the horizon (= the fog colour, so distant buildings
// fade into it) over `mid` to the zenith, glow and disc of the sun in the map's sun direction, soft seeded clouds
// (static; off on GRAPHICS.map.skyClouds = false). One sphere, one draw call: drawn first (renderOrder), no depth test /
// write, rotated with the camera in the vertex shader but never moved (no parallax, nothing to update per frame), no fog.
//
//   const sky = new MapSky({ sky: MAP_PLANETS.earth.sky, horizon: look.background, sunDir: look.sunDir,
//     clouds: mapGraphics().skyClouds, cfg: MAP_SKY });
//   scene.add(sky.mesh);  ...  sky.setClouds(false);  sky.dispose();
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
  col += sSunGlow * (pow(s, sShape.y) * sShape.z + pow(s, sDisc.x) * sDisc.y);
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export class MapSky {
  /**
   * @param {object} opts
   * @param {object} opts.sky       MAP_PLANETS.<planet>.sky
   * @param {number} opts.horizon   horizon colour (the planet's look.background = fog colour)
   * @param {{ x: number, y: number, z: number }} opts.sunDir  direction towards the sun (look.sunDir)
   * @param {boolean} opts.clouds   draw the clouds (GRAPHICS.map.skyClouds)
   * @param {object} opts.cfg       MAP_SKY
   */
  constructor({ sky, horizon, sunDir, clouds, cfg }) {
    this.hasClouds = !!sky.clouds;
    const cl = sky.clouds ?? { scale: 1, coverage: 1, softness: 1, opacity: 0, horizonFade: 1, bend: 1, lit: 0xffffff, shade: 0xffffff };
    // seeded offset of the cloud pattern (the view's look only; never the simulation's generator)
    const ox = ((cfg.seed * 0.618034) % 1) * cfg.seedSpread;
    const oz = ((cfg.seed * 0.414214) % 1) * cfg.seedSpread;
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      defines: { SKY_OCTAVES: cfg.cloudOctaves },
      uniforms: {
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
    this.setClouds(clouds);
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

  dispose() {
    this.mesh.removeFromParent();
    this.geometry.dispose();
    this.material.dispose();
  }
}
