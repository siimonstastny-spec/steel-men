// Steel Men – SOL1 solar interlude: GLSL sources (Sun surface, corona billboard, atmosphere, HELIOVRT beam, stars, arks).
// All materials are ShaderMaterial with three's tone mapping + colour space chunks, so HDR colours roll off like the rest.
// Simplex noise: Ashima Arts / Stefan Gustavson (MIT licence), the usual public webgl-noise implementation.

const NOISE = /* glsl */ `
vec3 mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 mod289(vec4 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 permute(vec4 x) { return mod289(((x * 34.0) + 1.0) * x); }
vec4 taylorInvSqrt(vec4 r) { return 1.79284291400159 - 0.85373472095314 * r; }
float snoise(vec3 v) {
  const vec2 C = vec2(1.0 / 6.0, 1.0 / 3.0);
  const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
  vec3 i = floor(v + dot(v, C.yyy));
  vec3 x0 = v - i + dot(i, C.xxx);
  vec3 g = step(x0.yzx, x0.xyz);
  vec3 l = 1.0 - g;
  vec3 i1 = min(g.xyz, l.zxy);
  vec3 i2 = max(g.xyz, l.zxy);
  vec3 x1 = x0 - i1 + C.xxx;
  vec3 x2 = x0 - i2 + C.yyy;
  vec3 x3 = x0 - D.yyy;
  i = mod289(i);
  vec4 p = permute(permute(permute(i.z + vec4(0.0, i1.z, i2.z, 1.0)) + i.y + vec4(0.0, i1.y, i2.y, 1.0)) + i.x + vec4(0.0, i1.x, i2.x, 1.0));
  float n_ = 0.142857142857;
  vec3 ns = n_ * D.wyz - D.xzx;
  vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
  vec4 x_ = floor(j * ns.z);
  vec4 y_ = floor(j - 7.0 * x_);
  vec4 x = x_ * ns.x + ns.yyyy;
  vec4 y = y_ * ns.x + ns.yyyy;
  vec4 h = 1.0 - abs(x) - abs(y);
  vec4 b0 = vec4(x.xy, y.xy);
  vec4 b1 = vec4(x.zw, y.zw);
  vec4 s0 = floor(b0) * 2.0 + 1.0;
  vec4 s1 = floor(b1) * 2.0 + 1.0;
  vec4 sh = -step(h, vec4(0.0));
  vec4 a0 = b0.xzyw + s0.xzyw * sh.xxyy;
  vec4 a1 = b1.xzyw + s1.xzyw * sh.zzww;
  vec3 p0 = vec3(a0.xy, h.x);
  vec3 p1 = vec3(a0.zw, h.y);
  vec3 p2 = vec3(a1.xy, h.z);
  vec3 p3 = vec3(a1.zw, h.w);
  vec4 norm = taylorInvSqrt(vec4(dot(p0, p0), dot(p1, p1), dot(p2, p2), dot(p3, p3)));
  p0 *= norm.x; p1 *= norm.y; p2 *= norm.z; p3 *= norm.w;
  vec4 m = max(0.6 - vec4(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), 0.0);
  m = m * m;
  return 42.0 * dot(m * m, vec4(dot(p0, x0), dot(p1, x1), dot(p2, x2), dot(p3, x3)));
}
float fbm4(vec3 p) {
  float s = 0.0; float a = 0.5;
  for (int k = 0; k < 4; k++) { s += a * snoise(p); p = p * 2.03 + vec3(17.1, 3.7, 9.2); a *= 0.5; }
  return s;
}
float fbm3(vec3 p) {
  float s = 0.0; float a = 0.5;
  for (int k = 0; k < 3; k++) { s += a * snoise(p); p = p * 2.07 + vec3(5.3, 11.9, 2.1); a *= 0.5; }
  return s;
}
`;

const OUTPUT = /* glsl */ `
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
`;

// --- Sun surface: warped convection + fine granules + spots, limb darkening and a hot rim -----------------------------
export const SUN_VERT = /* glsl */ `
varying vec3 vPos;
varying vec3 vViewN;
void main() {
  vPos = position;
  vViewN = normalize(normalMatrix * normal);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

export const SUN_FRAG = /* glsl */ `
uniform float uTime;
uniform vec3 uColA;
uniform vec3 uColB;
uniform vec3 uColC;
uniform float uSpots;
uniform float uBright;
uniform float uDetail;   // [SOL1-2] 0..1 by the Sun's size on screen: finer granulation scales fade in
uniform float uLimbMin;  // brightness at the limb
varying vec3 vPos;
varying vec3 vViewN;
${NOISE}
void main() {
  vec3 p = normalize(vPos);
  float t = uTime;
  // large convection: low contrast colour drift only (no big blotches)
  float big = fbm3(p * 1.7 + vec3(0.0, t * 0.035, 0.0));
  vec3 q = p * 4.6 + vec3(big * 1.1);
  float meso = fbm4(q + vec3(t * 0.07, -t * 0.045, t * 0.05));
  float heat = clamp(0.55 + 0.32 * meso, 0.0, 1.0);
  vec3 col = mix(uColB, uColA, smoothstep(0.3, 0.9, heat));
  // granulation: bright cells with dark lanes (noise zero crossings); finer scales only when the Sun is big on screen
  float gran = mix(0.8, 1.0, smoothstep(0.0, 0.35, abs(snoise(p * 22.0 + vec3(t * 0.12, 0.0, -t * 0.09)))));
  if (uDetail > 0.0) {
    float g2 = smoothstep(0.0, 0.35, abs(snoise(p * 48.0 + vec3(-t * 0.18, t * 0.1, 0.0))));
    gran *= mix(1.0, mix(0.78, 1.0, g2), smoothstep(0.0, 0.6, uDetail));
  }
  if (uDetail > 0.4) {
    float g3 = smoothstep(0.0, 0.4, abs(snoise(p * 105.0 + vec3(0.0, -t * 0.25, t * 0.2))));
    gran *= mix(1.0, mix(0.84, 1.0, g3), smoothstep(0.4, 1.0, uDetail));
  }
  col *= gran;
  // spots: small, clustered in active regions; dark umbra inside a filamented penumbra
  float actReg = smoothstep(0.1, 0.5, snoise(p * 1.3 + vec3(3.1, 0.0, t * 0.005)));
  float s = snoise(p * 6.5 + vec3(7.1, 1.3, t * 0.01)) * actReg;
  float pen = smoothstep(0.45, 0.58, s) * uSpots;
  float umb = smoothstep(0.62, 0.7, s) * uSpots;
  if (pen > 0.0) {
    float fil = 0.82 + 0.18 * snoise(p * 70.0);
    col = mix(col, uColC * 1.1 * fil, pen * 0.75);
    col = mix(col, uColC * 0.08, umb);
  }
  float mu = clamp(dot(normalize(vViewN), vec3(0.0, 0.0, 1.0)), 0.0, 1.0);
  // faculae: bright patches around active regions, visible towards the limb
  col += uColA * smoothstep(0.28, 0.45, s) * (1.0 - pen) * pow(1.0 - mu, 1.5) * uSpots * 0.35;
  // limb darkening + reddening towards the limb
  col = mix(col, uColB * 0.7 + uColC * 0.3, pow(1.0 - mu, 2.5) * 0.5);
  col *= mix(uLimbMin, 1.0, pow(mu, 0.55));
  gl_FragColor = vec4(col * uBright, 1.0);
  ${OUTPUT}
}`;

// --- Corona: camera-facing quad through the Sun's centre; the sphere hides the inside, streamers + prominences outside ---
export const CORONA_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

export const CORONA_FRAG = /* glsl */ `
uniform float uTime;
uniform float uFlare;
uniform float uHalf;
uniform float uIntensity;
uniform vec3 uCore;
uniform vec3 uEdge;
uniform vec3 uFlareCol;
varying vec2 vUv;
${NOISE}
void main() {
  vec2 p = (vUv - 0.5) * 2.0 * uHalf;
  float r = length(p);
  if (r < 0.93 || r > uHalf) discard;
  vec2 d = p / r;
  float h = max(r - 1.0, 0.0);
  float t = uTime;
  float stream = fbm3(vec3(d * 2.3, t * 0.045));
  float fine = snoise(vec3(d * 10.0, t * 0.14));
  float corona = exp(-h * 6.0) * (0.85 + 0.4 * stream + 0.12 * fine)
               + exp(-h * 1.7) * (0.30 + 0.28 * stream)
               + exp(-h * 0.6) * 0.11;
  float f = fbm3(vec3(d * 4.2 + vec2(3.7, 1.9), t * 0.16));
  float tongue = smoothstep(0.12, 0.55, f);
  float reach = tongue * (0.08 + 0.55 * uFlare);
  float prom = tongue * uFlare * (1.0 - smoothstep(reach * 0.15, reach, h));
  float wisps = snoise(vec3(d * 18.0, t * 0.4 + h * 3.0));
  prom *= 0.7 + 0.3 * wisps;
  vec3 col = mix(uEdge, uCore, exp(-h * 4.5)) * corona + uFlareCol * prom * 2.2;
  float edgeFade = 1.0 - smoothstep(uHalf * 0.6, uHalf, r);
  float innerFade = smoothstep(0.93, 1.0, r);
  gl_FragColor = vec4(col * uIntensity * edgeFade * innerFade, 1.0);
  ${OUTPUT}
}`;

// --- Atmosphere shell (front side, additive): soft limb glow on the day side; uNight lets hot worlds glow at night too ---
export const ATMO_VERT = /* glsl */ `
varying vec3 vWN;
varying vec3 vWP;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWP = wp.xyz;
  vWN = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * wp;
}`;

export const ATMO_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform float uIntensity;
uniform float uInner;
uniform float uNight;
varying vec3 vWN;
varying vec3 vWP;
void main() {
  vec3 n = normalize(vWN);
  vec3 v = normalize(cameraPosition - vWP);
  vec3 l = normalize(-vWP);
  float d = clamp(dot(n, v), 0.0, 1.0);
  float glow = smoothstep(0.0, uInner, d) * pow(1.0 - d, 1.6) * 2.2;
  float day = smoothstep(-0.35, 0.55, dot(n, l));
  float lit = mix(day, 1.0, uNight);
  gl_FragColor = vec4(uColor * glow * lit * uIntensity, 1.0);
  ${OUTPUT}
}`;

// --- [SOL1-2] Heat glow (shell just above the surface, additive): reddens the Sun-facing side of hot / scorched worlds;
// uses ATMO_VERT. Strongest at the sub-solar point, a little stronger towards the limb (hot haze).
export const HEAT_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform float uIntensity;
varying vec3 vWN;
varying vec3 vWP;
void main() {
  vec3 n = normalize(vWN);
  vec3 v = normalize(cameraPosition - vWP);
  float sunF = max(dot(n, normalize(-vWP)), 0.0);
  float facing = clamp(dot(n, v), 0.0, 1.0);
  vec3 col = uColor * pow(sunF, 1.4) * (0.55 + 0.45 * (1.0 - facing)) * uIntensity;
  gl_FragColor = vec4(col, 1.0);
  ${OUTPUT}
}`;

// --- HELIOVRT beam: open cylinder, bright core facing the camera, pulses run from the Sun to the node ---------------
export const BEAM_VERT = /* glsl */ `
varying vec2 vUv;
varying vec3 vWN;
varying vec3 vWP;
void main() {
  vUv = uv;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWP = wp.xyz;
  vWN = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * wp;
}`;

export const BEAM_FRAG = /* glsl */ `
uniform float uTime;
uniform float uIntensity;
uniform float uPulses;
uniform float uSpeed;
uniform float uFlicker;
uniform float uHalo;
uniform vec3 uColor;
uniform vec3 uCore;
varying vec2 vUv;
varying vec3 vWN;
varying vec3 vWP;
void main() {
  vec3 v = normalize(cameraPosition - vWP);
  float c = abs(dot(normalize(vWN), v));
  float ph = fract(vUv.y * uPulses - uTime * uSpeed);
  float pulse = smoothstep(0.0, 0.06, ph) * (1.0 - smoothstep(0.06, 0.42, ph));
  float ends = smoothstep(0.0, 0.02, vUv.y) * (1.0 - smoothstep(0.985, 1.0, vUv.y));
  float flick = mix(1.0, 0.5 + 0.5 * abs(sin(uTime * 13.0) * sin(uTime * 4.1 + 1.3)), uFlicker);
  vec3 core = uCore * pow(c, 3.0) * (0.7 + 1.8 * pulse) + uColor * pow(c, 1.0) * 0.5;
  vec3 halo = uColor * pow(c, 1.6) * (0.22 + 0.25 * pulse);
  vec3 col = mix(core, halo, uHalo);
  gl_FragColor = vec4(col * uIntensity * ends * flick, 1.0);
  ${OUTPUT}
}`;

// --- Stars: round soft points with a slow twinkle; size in CSS pixels × pixel ratio ------------------------------------
export const STARS_VERT = /* glsl */ `
attribute float aSize;
attribute float aPhase;
attribute vec3 aColor;
uniform float uTime;
uniform float uPR;
uniform float uTwinkle;
varying vec3 vColor;
void main() {
  float tw = 1.0 - uTwinkle + uTwinkle * (0.5 + 0.5 * sin(uTime * (0.7 + aPhase * 1.9) + aPhase * 40.0));
  vColor = aColor * tw;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = aSize * uPR;
  gl_Position = projectionMatrix * mv;
}`;

export const STARS_FRAG = /* glsl */ `
varying vec3 vColor;
void main() {
  float d = length(gl_PointCoord - 0.5);
  float a = smoothstep(0.5, 0.0, d);
  a = a * a;
  gl_FragColor = vec4(vColor * a, 1.0);
  ${OUTPUT}
}`;

// --- Arks: points with per-point size / alpha (trail), positions rewritten each frame -----------------------------------
export const ARKS_VERT = /* glsl */ `
attribute float aSize;
attribute float aAlpha;
uniform float uPR;
varying float vAlpha;
void main() {
  vAlpha = aAlpha;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = aSize * uPR * clamp(60.0 / -mv.z, 0.35, 1.6);
  gl_Position = projectionMatrix * mv;
}`;

export const ARKS_FRAG = /* glsl */ `
uniform vec3 uColor;
varying float vAlpha;
void main() {
  float d = length(gl_PointCoord - 0.5);
  float core = smoothstep(0.18, 0.0, d);
  float glow = smoothstep(0.5, 0.0, d);
  gl_FragColor = vec4(uColor * (core * 1.6 + glow * glow * 0.6) * vAlpha, 1.0);
  ${OUTPUT}
}`;
