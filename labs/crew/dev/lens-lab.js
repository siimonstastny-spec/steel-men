// STEEL MEN: Crew - [C73] lens lab: three curved-edge variants to pick from (dev page, also published as an artifact).
// No three.js and no game code: the street scene is ray-traced in one fragment shader, each screen pixel first mapped by
// the chosen variant (screen point in tan units -> direction of the world ray). That equals sampling an infinitely sharp
// rectilinear picture, which is what LensPass does with its render target in the game.
// The cockpit frame, arms and crosshair are drawn straight on a 2D canvas over it (like ArenaView draws them after the pass).
//
// Variants (screen radius r in tan units, angle theta of the ray from the view axis):
//   A barrel      r = tan(kappa theta) / kappa, kappa = 1 - k pMax  (1 = today, 0.5 = stereographic, 0 = equidistant):
//                 centre scale exactly 1, edges squeezed, lines bend outward; the screen edge would show MORE than
//                 today's view -> with "clip" that extra is dark (no wider view, no advantage)
//   B stretched   same formula, kappa = 1 + k pMax (> 1, pincushion): centre scale 1, objects at the edges wider,
//                 lines bend; the screen edge shows LESS than today (never an advantage, nothing dark)
//   C Panini      the C64 version (v46/v47; a copy of its lensParams / lensInverse, crop to fit -> centre zoom = fit)
// [C73] The user picked A; the game's LensPass.js now uses A (with a soft dark fade instead of the hatching), C is only
// kept here as the old comparison (docs/notes/c73-lens-visible.md, "places that diverge").

const FOV_DEG = 70;            // vertical fov, a copy of ARENA_VIEW.fovDeg (src/config/arena.js)
const EYE_HEIGHT = 3.6;        // camera height above the street (m), roughly a mech cockpit
const DPR_MAX = 1.5;
const VIEW_MAX_VH = 0.68;      // the view's height cap (share of the window height)
const EDGE_PROBE = 0.95;       // where "at the side edge" is measured (share of the half width)
const PMAX = [                 // per variant: slider range and start value of pMax
  { min: 0.2, max: 1, step: 0.05, value: 0.5, label: 'Max. ohyb (κ při 100 %)' },
  { min: 0.2, max: 1, step: 0.05, value: 0.5, label: 'Max. roztažení (κ při 100 %)' },
  { min: 0.2, max: 2, step: 0.05, value: 1, label: 'Panini dMax' },
];
const DESC = [
  'A – oblé sklo (barrel, „přilba / rybí oko“): střed beze změny velikosti, okraje se stlačí a rovné čáry se u krajů ohýbají ven jako za zakřiveným sklem. Na kraji by šlo vidět víc než dnes – to se nekreslí (tmavý pruh, ve hře pod rámem helmy / vinětace), takže výhoda v síti nevznikne.',
  'B – roztažené okraje (jak jsi popsal: „budova u kraje vypadá širší“): střed beze změny velikosti, předměty u krajů se rozšíří a vodorovné čáry se prohnou. Na kraji je vidět o kus méně než dnes (žádná výhoda), nic tmavého.',
  'C – dnešní Panini (verze v46/v47) pro srovnání, jen se silnějšími volbami: aby kraj ukazoval dnešní zorné pole, celý obraz se zvětší (přiblížení středu), a proto to působí jako zoom, ne jako zakřivení.',
];

const $ = (id) => document.getElementById(id);
const state = { v: 0, aspect: 16 / 9, k: 0.6, pMax: PMAX.map((p) => p.value), sMax: 0, frame: true, clip: true, off: false };

// ---------- mapping (JS twin of the shader's rayDir) ----------
const tanV = Math.tan((FOV_DEG * Math.PI) / 360);

function paniniParams(k, dMax, sMax, tanH) {
  const p = { d: k * dMax, s: k * sMax, fit: 1 };
  if (k < 0.001) return p;
  const c = 1 / Math.sqrt(1 + tanH * tanH);
  const S = (p.d + 1) / (p.d + c);
  p.fit = 1 / ((S + (1 - S) * p.s) * c);
  return p;
}

function paniniInverse(u, v, p, out) {
  const x = u / p.fit;
  const y = v / p.fit;
  const A = p.d + 1;
  const R = Math.sqrt(x * x + A * A);
  const phi = Math.acos(Math.min(1, Math.max(-1, (-x * p.d) / R))) - Math.atan2(A, x);
  const c = Math.cos(phi);
  const S = A / (p.d + c);
  out.x = Math.tan(phi);
  out.y = y / (S + (1 - S) * p.s) / c;
  return out;
}

/** Parameters of the current variant: { kappa, pan } */
function params() {
  const tanH = tanV * state.aspect;
  const k = state.off ? 0 : state.k;
  const pm = state.pMax[state.v];
  const kappa = state.v === 0 ? 1 - k * pm : state.v === 1 ? 1 + k * pm : 1;
  const pan = paniniParams(state.v === 2 ? k : 0, pm, state.sMax, tanH);
  return { tanH, kappa, pan };
}

const _o = { x: 0, y: 0 };
/** Angle (rad) from the view axis of the ray shown at the screen point (u, 0) on the horizontal axis */
function thetaAt(u, P) {
  if (state.v === 2) return Math.atan(paniniInverse(u, 0, P.pan, _o).x);
  const r = Math.abs(u);
  return P.kappa < 1e-4 ? r : Math.atan(P.kappa * r) / P.kappa;
}
function thetaAtV(v, P) {
  if (state.v === 2) { paniniInverse(0, v, P.pan, _o); return Math.atan(_o.y); }
  const r = Math.abs(v);
  return P.kappa < 1e-4 ? r : Math.atan(P.kappa * r) / P.kappa;
}

// ---------- scene (boxes baked into the shader source) ----------
function sceneBoxes() {
  const b = [];
  const add = (x0, y0, z0, x1, y1, z1, col, kind) => b.push({ mn: [x0, y0, z0], mx: [x1, y1, z1], col, kind });
  const facade = [[0.55, 0.52, 0.48], [0.42, 0.46, 0.52], [0.6, 0.47, 0.38], [0.36, 0.4, 0.38], [0.5, 0.5, 0.55]];
  let i = 0;
  for (const side of [-1, 1]) {
    for (let z = -40; z < 170; i++) {
      const len = 9 + ((i * 7) % 8);
      const h = 9 + ((i * 13) % 22);
      const depth = 10 + ((i * 5) % 6);
      const x0 = 9.5 + ((i * 3) % 3);
      const xa = side * x0;
      const xb = side * (x0 + depth);
      add(Math.min(xa, xb), 0, z, Math.max(xa, xb), h, z + len, facade[i % facade.length], 0);
      z += len + 2 + (i % 3) * 2;
    }
  }
  for (const side of [-1, 1]) {            // pillars near the screen edges
    for (let z = 3; z <= 51; z += 8) add(side * 6.3 - 0.35, 0, z - 0.35, side * 6.3 + 0.35, 8.5, z + 0.35, [0.85, 0.66, 0.2], 1);
  }
  const m = [0.3, 0.34, 0.4];             // a mech in the middle of the street, ~22 m ahead
  const z = 22;
  add(-1.6, 0, z - 0.6, -0.5, 4.2, z + 0.6, m, 1);
  add(0.5, 0, z - 0.6, 1.6, 4.2, z + 0.6, m, 1);
  add(-2.4, 4.2, z - 1.4, 2.4, 7.6, z + 1.4, [0.38, 0.42, 0.48], 1);
  add(-0.9, 7.6, z - 1.0, 0.9, 8.8, z + 0.6, [0.82, 0.3, 0.12], 1);
  add(-3.6, 4.6, z - 0.7, -2.4, 7.4, z + 0.7, m, 1);
  add(2.4, 4.6, z - 0.7, 3.6, 7.4, z + 0.7, m, 1);
  return b;
}

const f = (n) => n.toFixed(3);
const v3 = (a) => `vec3(${f(a[0])},${f(a[1])},${f(a[2])})`;

function fragmentSource() {
  const calls = sceneBoxes().map((b) => `  box(ro,rd,inv,${v3(b.mn)},${v3(b.mx)},${v3(b.col)},${b.kind}.0);`).join('\n');
  return `#version 300 es
precision highp float;
uniform vec2 uRes;
uniform vec2 uTan;      // tanH, tanV
uniform int uVar;       // 0 A, 1 B, 2 C
uniform float uKappa;   // A / B
uniform vec3 uPan;      // C: d, s, 1 / fit
uniform float uClip;
uniform float uOff;
out vec4 oCol;

float tB; vec3 nB; vec3 cB; float kB; vec3 pB;

void box(vec3 ro, vec3 rd, vec3 inv, vec3 mn, vec3 mx, vec3 col, float kind) {
  vec3 t1 = (mn - ro) * inv, t2 = (mx - ro) * inv;
  vec3 a = min(t1, t2), b = max(t1, t2);
  float t0 = max(max(a.x, a.y), a.z), t3 = min(min(b.x, b.y), b.z);
  if (t3 < max(t0, 0.0) || t0 >= tB || t0 <= 0.0) return;
  tB = t0; cB = col; kB = kind;
  nB = t0 == a.x ? vec3(-sign(rd.x), 0.0, 0.0) : t0 == a.y ? vec3(0.0, -sign(rd.y), 0.0) : vec3(0.0, 0.0, -sign(rd.z));
}

vec3 rayDir(vec2 o) {
  if (uOff > 0.5) return normalize(vec3(o, 1.0));
  if (uVar == 2) {
    float d = uPan.x, s = uPan.y;
    vec2 q = o * uPan.z;
    float A = d + 1.0;
    float R = sqrt(q.x * q.x + A * A);
    float phi = acos(clamp(-q.x * d / R, -1.0, 1.0)) - atan(A, q.x);
    float c = cos(phi);
    float S = A / (d + c);
    return normalize(vec3(tan(phi), q.y / (S + (1.0 - S) * s) / c, 1.0));
  }
  float r = length(o);
  if (r < 1e-6) return vec3(0.0, 0.0, 1.0);
  float th = uKappa < 1e-4 ? r : atan(uKappa * r) / uKappa;
  return vec3(o / r * sin(th), cos(th));
}

vec3 sky(vec3 rd) {
  return mix(vec3(0.62, 0.66, 0.7), vec3(0.32, 0.44, 0.6), clamp(rd.y * 1.6, 0.0, 1.0));
}

float lineAA(float x, float period, float w) {
  float g = abs(fract(x / period + 0.5) - 0.5) * period;
  float fw = fwidth(x) + 1e-4;
  return 1.0 - smoothstep(w, w + fw, g);
}

void main() {
  vec2 ndc = gl_FragCoord.xy / uRes * 2.0 - 1.0;
  vec3 rd = rayDir(ndc * uTan);
  vec3 ro = vec3(0.0, ${f(EYE_HEIGHT)}, 0.0);
  vec3 inv = 1.0 / (rd + vec3(1e-7));
  tB = 1e9; kB = -1.0;
${calls}
  vec3 col;
  vec3 sun = normalize(vec3(-0.45, 0.8, -0.35));
  if (kB >= 0.0) {
    vec3 p = ro + rd * tB;
    col = cB;
    if (kB < 0.5 && abs(nB.y) < 0.5) {
      vec2 fc = abs(nB.x) > 0.5 ? vec2(p.z, p.y) : vec2(p.x, p.y);
      float win = step(0.35, fract(fc.x / 2.6)) * step(0.3, fract(fc.y / 3.2)) * step(1.2, p.y);
      col = mix(col, vec3(0.12, 0.15, 0.2), win * 0.85);
      col *= 1.0 - 0.5 * lineAA(fc.y, 3.2, 0.06);
    }
    col *= 0.38 + 0.72 * max(dot(nB, sun), 0.0);
  } else if (rd.y < 0.0) {
    float t = -ro.y / rd.y;
    tB = t;
    vec3 p = ro + rd * t;
    float ax = abs(p.x);
    col = ax < 7.0 ? vec3(0.2, 0.21, 0.22) : ax < 9.5 ? vec3(0.42, 0.41, 0.39) : vec3(0.3, 0.29, 0.26);
    float grid = max(lineAA(p.x, 4.0, 0.05), lineAA(p.z, 4.0, 0.05));
    col = mix(col, vec3(0.62, 0.64, 0.66), grid * 0.6);
    float dash = step(abs(p.x), 0.15) * step(0.5, fract(p.z / 6.0));
    col = mix(col, vec3(0.95, 0.85, 0.35), dash);
    col *= 0.9;
  } else {
    col = sky(rd);
    tB = 1e4;
  }
  col = mix(col, sky(rd), 1.0 - exp(-tB * 0.006));
  if (uClip > 0.5) {
    bool outV = rd.z <= 1e-5;
    vec2 X = rd.xy / max(rd.z, 1e-5);
    if (outV || abs(X.x) > uTan.x * 1.0005 || abs(X.y) > uTan.y * 1.0005) {
      float hatch = step(0.5, fract((gl_FragCoord.x + gl_FragCoord.y) / 14.0));
      col = col * 0.1 + vec3(0.03) * hatch;
    }
  }
  oCol = vec4(pow(col, vec3(1.0 / 1.1)), 1.0);
}`;
}

const VERT = `#version 300 es
in vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }`;

// ---------- GL setup ----------
const glc = $('gl');
const gl = glc.getContext('webgl2', { antialias: false });
const U = {};
if (!gl) {
  $('desc').textContent = 'Tento prohlížeč neumí WebGL2 – vzorník nejde zobrazit.';
} else {
  const sh = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  };
  const prog = gl.createProgram();
  gl.attachShader(prog, sh(gl.VERTEX_SHADER, VERT));
  gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, fragmentSource()));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
  gl.useProgram(prog);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, 'aPos');
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  for (const n of ['uRes', 'uTan', 'uVar', 'uKappa', 'uPan', 'uClip', 'uOff']) U[n] = gl.getUniformLocation(prog, n);
}

// ---------- 2D overlay: helmet frame, arms, crosshair (straight) ----------
const hud = $('hud');
const ctx = hud.getContext('2d');

function drawHud(W, H) {
  ctx.clearRect(0, 0, W, H);
  if (state.frame) {
    // arms first (C72: they sit under the helmet)
    for (const s of [-1, 1]) {
      ctx.save();
      ctx.translate(W / 2 + s * W * 0.27, H * 1.02);
      ctx.rotate(s * 0.55);
      const g = ctx.createLinearGradient(-H * 0.06, 0, H * 0.06, 0);
      g.addColorStop(0, '#4a4f56'); g.addColorStop(0.5, '#7c838c'); g.addColorStop(1, '#3e4248');
      ctx.fillStyle = g;
      ctx.fillRect(-H * 0.055, -H * 0.36, H * 0.11, H * 0.36);
      ctx.fillStyle = '#5c6168';
      ctx.fillRect(-H * 0.075, -H * 0.46, H * 0.15, H * 0.12);
      ctx.strokeStyle = '#22252a'; ctx.lineWidth = 2;
      ctx.strokeRect(-H * 0.075, -H * 0.46, H * 0.15, H * 0.12);
      ctx.restore();
    }
    // helmet: dark shell with the visor opening, nose plate
    ctx.beginPath();
    ctx.rect(0, 0, W, H);
    const x0 = W * 0.035, y0 = H * 0.05, x1 = W * 0.965, y1 = H * 0.83, rr = H * 0.14;
    ctx.moveTo(x0 + rr, y0);
    ctx.arcTo(x1, y0, x1, y1, rr);
    ctx.arcTo(x1, y1, x0, y1, rr);
    ctx.arcTo(x0, y1, x0, y0, rr);
    ctx.arcTo(x0, y0, x1, y0, rr);
    ctx.closePath();
    ctx.fillStyle = '#17191c';
    ctx.fill('evenodd');
    ctx.strokeStyle = '#4a4f57'; ctx.lineWidth = Math.max(2, H * 0.006);
    ctx.beginPath();
    ctx.moveTo(x0 + rr, y0); ctx.arcTo(x1, y0, x1, y1, rr); ctx.arcTo(x1, y1, x0, y1, rr);
    ctx.arcTo(x0, y1, x0, y0, rr); ctx.arcTo(x0, y0, x1, y0, rr); ctx.closePath(); ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(W * 0.42, H); ctx.lineTo(W * 0.46, H * 0.76); ctx.lineTo(W * 0.54, H * 0.76); ctx.lineTo(W * 0.58, H);
    ctx.closePath(); ctx.fillStyle = '#202328'; ctx.fill(); ctx.stroke();
  }
  // crosshair (centre, exact)
  const c = Math.max(8, H * 0.018);
  ctx.strokeStyle = '#ff4f00'; ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(W / 2, H / 2, c, 0, Math.PI * 2);
  ctx.moveTo(W / 2 - c * 2, H / 2); ctx.lineTo(W / 2 - c * 1.2, H / 2);
  ctx.moveTo(W / 2 + c * 1.2, H / 2); ctx.lineTo(W / 2 + c * 2, H / 2);
  ctx.moveTo(W / 2, H / 2 - c * 2); ctx.lineTo(W / 2, H / 2 - c * 1.2);
  ctx.stroke();
  if (state.off) {
    ctx.fillStyle = '#ff4f00';
    ctx.font = `600 ${Math.round(H * 0.035)}px Geist, sans-serif`;
    ctx.fillText('BEZ ZAKŘIVENÍ', W * 0.06, H * 0.12);
  }
}

// ---------- readouts ----------
const deg = (r) => `${Math.round((r * 180) / Math.PI)}°`;
function readouts(P) {
  const today = { h: 2 * Math.atan(P.tanH), v: 2 * Math.atan(tanV) };
  const zoom = state.v === 2 ? P.pan.fit : 1;
  if (state.off) Object.assign(P, { kappa: 1, pan: { d: 0, s: 0, fit: 1 } });
  const z = state.off ? 1 : zoom;
  const h = 2 * thetaAt(P.tanH, P);
  const v = 2 * thetaAtV(tanV, P);
  const u = EDGE_PROBE * P.tanH, e = 1e-3;
  const dth = (thetaAt(u + e, P) - thetaAt(u - e, P)) / (2 * e);
  const th = thetaAt(u, P);
  const size = (Math.cos(th) ** 2) / dth;
  const set = (id, val, bad) => { $(id).querySelector('b').textContent = val; $(id).classList.toggle('bad', !!bad); };
  set('rZoom', `×${z.toFixed(2).replace('.', ',')}`, z > 1.02);
  const more = h > today.h + 0.01;
  set('rFovH', `${deg(h)} (dnes ${deg(today.h)})${more && state.clip ? ' – přebytek tmavě' : ''}`, more && !state.clip);
  set('rFovV', `${deg(v)} (dnes ${deg(today.v)})`, v > today.v + 0.01 && !state.clip);
  set('rEdge', `×${size.toFixed(2).replace('.', ',')} ${size > 1.02 ? 'širší' : size < 0.98 ? 'užší' : ''}`);
}

// ---------- layout and drawing ----------
let W = 0, H = 0, dpr = 1;
function layout() {
  const sw = $('stage').clientWidth;
  const w = Math.min(sw, window.innerHeight * VIEW_MAX_VH * state.aspect);
  const h = w / state.aspect;
  const view = $('view');
  view.style.width = `${w}px`;
  view.style.height = `${h}px`;
  $('stage').style.height = `${h}px`;
  dpr = Math.min(window.devicePixelRatio || 1, DPR_MAX);
  W = Math.round(w * dpr); H = Math.round(h * dpr);
  for (const c of [glc, hud]) { c.width = W; c.height = H; }
  draw();
}

function draw() {
  const P = params();
  if (gl) {
    gl.viewport(0, 0, W, H);
    gl.uniform2f(U.uRes, W, H);
    gl.uniform2f(U.uTan, P.tanH, tanV);
    gl.uniform1i(U.uVar, state.v);
    gl.uniform1f(U.uKappa, P.kappa);
    gl.uniform3f(U.uPan, P.pan.d, P.pan.s, 1 / P.pan.fit);
    gl.uniform1f(U.uClip, state.clip ? 1 : 0);
    gl.uniform1f(U.uOff, state.off ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  drawHud(W, H);
  readouts(P);
}

// ---------- controls ----------
function syncControls() {
  for (const b of $('variants').children) b.setAttribute('aria-pressed', String(+b.dataset.v === state.v));
  for (const b of $('aspects').children) b.setAttribute('aria-pressed', String(Math.abs(+b.dataset.a - state.aspect) < 1e-3));
  const pm = PMAX[state.v];
  const r = $('pMax');
  Object.assign(r, { min: pm.min, max: pm.max, step: pm.step });
  r.value = state.pMax[state.v];
  $('pMaxL').firstChild.textContent = `${pm.label} `;
  $('pMaxOut').textContent = state.v === 0 ? `κ ${(1 - state.pMax[0]).toFixed(2)}` : state.v === 1 ? `κ ${(1 + state.pMax[1]).toFixed(2)}` : state.pMax[2].toFixed(2);
  $('sMaxL').hidden = state.v !== 2;
  $('sMaxOut').textContent = state.sMax.toFixed(2);
  $('strengthOut').textContent = `${Math.round(state.k * 100)} %`;
  $('desc').textContent = DESC[state.v];
}

$('variants').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  state.v = +b.dataset.v; syncControls(); draw();
});
$('aspects').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  state.aspect = +b.dataset.a; syncControls(); layout();
});
$('strength').addEventListener('input', (e) => { state.k = +e.target.value; syncControls(); draw(); });
$('pMax').addEventListener('input', (e) => { state.pMax[state.v] = +e.target.value; syncControls(); draw(); });
$('sMax').addEventListener('input', (e) => { state.sMax = +e.target.value; syncControls(); draw(); });
$('frame').addEventListener('change', (e) => { state.frame = e.target.checked; draw(); });
$('clip').addEventListener('change', (e) => { state.clip = e.target.checked; draw(); });
const hold = (on) => { if (state.off !== on) { state.off = on; draw(); } };
const hb = $('holdBtn');
hb.addEventListener('pointerdown', (e) => { hb.setPointerCapture(e.pointerId); hold(true); });
hb.addEventListener('pointerup', () => hold(false));
hb.addEventListener('pointercancel', () => hold(false));
window.addEventListener('keydown', (e) => { if (e.code === 'Space' && e.target === document.body) { e.preventDefault(); hold(true); } });
window.addEventListener('keyup', (e) => { if (e.code === 'Space') hold(false); });
const ro = new ResizeObserver(layout);
ro.observe($('stage'));

syncControls();
layout();
window.lensLab = { state, draw, params };
