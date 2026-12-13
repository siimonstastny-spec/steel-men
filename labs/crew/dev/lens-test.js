// STEEL MEN: Crew - lens test (block C64, [C73] barrel): the mapping of src/view/LensPass.js.
//   - strength 0 = identity (no curve), centre point = itself, centre scale = 1 (no zoom, C73),
//   - symmetry (left / right, up / down), monotonic towards the edges, the edges compressed (scale falls off),
//   - lensInverse(lensForward(p)) = p (markers and the picture use one mapping),
//   - [C103] overscan: every screen pixel incl. the corners samples INSIDE the rendered (wider) picture, |uv| <= 1
//     without the clamp, for strengths 0.05..1, aspects 4:3 / 16:9 / 21:9 / phone 800 x 360, fov 70 / 72; the camera's
//     own view edge shows inside the screen; the inverse never flips direction (maxTheta guard),
//   - [C103] the overscan projection: a world point projected by the swapped camera lands exactly where the shader
//     samples for the screen pixel showing it (HUD mapNdc = picture); begin / end put the camera's matrices back,
//   - [C103] target size: off = the buffer, uncapped = centre pixel density of the screen (buffer x srcTan / tan),
//     capped by the tier / maxRenderResolution / GPU side; the cost table for 1920 x 1080 and 800 x 360,
//   - GPU: the shader (LENS_FRAGMENT, debug uv) samples the same point as lensInverse (same constants), all in 0..1,
//   - LensPass: target only while active (overscan size), freed at strength 0, dispose.
// Output ALL OK / FAIL. The GPU part is SKIP (not a failure) without WebGL2 + float render targets.

import * as THREE from 'three';
import {
  LensPass, lensParams, lensForward, lensInverse, lensForwardScaled, lensFade, lensTargetSize,
} from '../src/view/LensPass.js';
import { LENS } from '../src/config/lens.js';

const FOV = 70;                                  // ARENA_VIEW.fovDeg (the test's own copy: only the shape matters)
const FOVS = [70, 72, 100];                      // [C103] cockpit / on foot / [C103 review] extreme (cutscene max, guard)
const ASPECTS = [4 / 3, 16 / 9, 21 / 9, 800 / 360];   // [C103] + phone landscape
const STRENGTHS = [0.05, 0.35, 0.6, 0.7, 1];
const EDGE_SAMPLES = 64;                         // [C103] screen border points per side (+ the corners) of the coverage check
const COST_SCREENS = [[1920, 1080], [800, 360]];   // [C103] the cost table (drawing buffer px)
const COST_STRENGTHS = [0.6, 1];
const CFGS = [
  { name: 'LENS', cfg: LENS },
  { name: 'LENS + bendMax 1', cfg: { ...LENS, bendMax: 1 } },   // the equidistant limit (kappa 0) and the maxTheta guard
];
const GRID = 9;
const EPS = 1e-9;
const GPU_EPS_UV = 2e-3;                         // GPU trig is not exact: uv tolerance (~1 px at 500 px)
const GPU_W = 64, GPU_H = 36;

const out = document.getElementById('out');
const lines = [];
let failures = 0;
const log = (s) => { lines.push(s); out.innerHTML = lines.join('\n'); };
const check = (ok, label, detail = '') => {
  if (!ok) failures++;
  log(`<span class="${ok ? 'ok' : 'bad'}">${ok ? 'OK  ' : 'FAIL'}</span> ${label}${detail ? ` - ${detail}` : ''}`);
};
const skip = (label) => log(`<span class="skip">SKIP</span> ${label}`);

const a = { x: 0, y: 0, scale: 1 };
const b = { x: 0, y: 0, scale: 1 };

function pureChecks() {
  // strength 0 / below offBelow: identity, inactive
  for (const k of [0, LENS.offBelow / 2]) {
    const p = lensParams(k, FOV, 16 / 9, LENS, {});
    let worst = 0;
    for (let i = 0; i < GRID; i++) for (let j = 0; j < GRID; j++) {
      const X = (i / (GRID - 1) * 2 - 1) * p.tanH, Y = (j / (GRID - 1) * 2 - 1) * p.tanV;
      lensForward(X, Y, p, a); lensInverse(X, Y, p, b);
      worst = Math.max(worst, Math.abs(a.x - X), Math.abs(a.y - Y), Math.abs(b.x - X), Math.abs(b.y - Y));
    }
    check(!p.active && worst === 0 && p.kappa === 1, `strength ${k}: off, identity both ways`, `worst ${worst}, kappa ${p.kappa}`);
  }

  for (const { name, cfg } of CFGS) {
    for (const fov of FOVS) for (const aspect of ASPECTS) {
      for (const k of STRENGTHS) {
        const p = lensParams(k, fov, aspect, cfg, {});
        const tag = `${name} fov ${fov} k ${k} aspect ${aspect.toFixed(2)}`;
        // centre
        lensForwardScaled(0, 0, p, a, cfg.scaleStepTan);
        const centreOk = Math.abs(a.x) < EPS && Math.abs(a.y) < EPS && Math.abs(a.scale - 1) < 1e-3;
        check(centreOk && p.active && p.kappa < 1, `${tag}: centre stays, centre scale = 1 (no zoom)`,
          `scale ${a.scale.toFixed(4)}, kappa ${p.kappa.toFixed(3)}`);

        // symmetry + round trip over a grid a bit wider than the screen
        let sym = 0, trip = 0;
        for (let i = 0; i < GRID; i++) for (let j = 0; j < GRID; j++) {
          const X = (i / (GRID - 1) * 2 - 1) * p.tanH * 1.2, Y = (j / (GRID - 1) * 2 - 1) * p.tanV * 1.2;
          lensForward(X, Y, p, a);
          lensForward(-X, Y, p, b); sym = Math.max(sym, Math.abs(b.x + a.x), Math.abs(b.y - a.y));
          lensForward(X, -Y, p, b); sym = Math.max(sym, Math.abs(b.x - a.x), Math.abs(b.y + a.y));
          lensInverse(a.x, a.y, p, b); trip = Math.max(trip, Math.abs(b.x - X), Math.abs(b.y - Y));
        }
        check(sym < EPS, `${tag}: symmetric left / right, up / down`, `worst ${sym.toExponential(2)}`);
        check(trip < 1e-9, `${tag}: inverse(forward(p)) = p`, `worst ${trip.toExponential(2)} tan`);

        // monotonic towards the edges, edges compressed (local scale falls off from the centre)
        let mono = true, prevX = -1, prevY = -1, prevSx = Infinity, prevSy = Infinity;
        for (let i = 0; i <= 20; i++) {
          const t = i / 20;
          lensForwardScaled(t * p.tanH, 0, p, a, cfg.scaleStepTan);
          lensForwardScaled(0, t * p.tanV, p, b, cfg.scaleStepTan);
          if (a.x <= prevX || b.y <= prevY || a.scale > prevSx + 1e-9) mono = false;
          prevX = a.x; prevY = b.y; prevSx = a.scale; prevSy = b.scale;
        }
        check(mono, `${tag}: monotonic to the edge, horizontal scale falls off`, `edge scale ${prevSx.toFixed(3)}`);

        // [C103] overscan coverage: the screen border (the farthest points, the mapping is monotonic) and an inner grid,
        // corners included, all sample inside the wider source picture: |uv| <= 1 without any clamp, with the margin
        let worstUv = 0;
        const n = EDGE_SAMPLES;
        for (let i = 0; i <= n; i++) {
          const t = i / n * 2 - 1;
          for (const [u, v] of [[p.tanH, t * p.tanV], [-p.tanH, t * p.tanV], [t * p.tanH, p.tanV], [t * p.tanH, -p.tanV]]) {
            lensInverse(u, v, p, a);
            worstUv = Math.max(worstUv, Math.abs(a.x / p.srcTanH), Math.abs(a.y / p.srcTanV));
          }
        }
        for (let i = 0; i < GRID; i++) for (let j = 0; j < GRID; j++) {
          lensInverse((i / (GRID - 1) * 2 - 1) * p.tanH, (j / (GRID - 1) * 2 - 1) * p.tanV, p, a);
          worstUv = Math.max(worstUv, Math.abs(a.x / p.srcTanH), Math.abs(a.y / p.srcTanV));
        }
        // tight too (no needless overscan): the farthest sample is close to the edge of the source. Not for the extreme
        // config: past the maxTheta guard the farthest point is a steep peak on the border the samples can step over
        const tight = cfg !== LENS || worstUv > 0.95;
        const srcInfo = `worst |uv| ${worstUv.toFixed(4)}, src ${p.srcTanH.toFixed(3)} x ${p.srcTanV.toFixed(3)} vs ${p.tanH.toFixed(3)} x ${p.tanV.toFixed(3)} tan`;
        // [C103 review 2] ALL cases (fov 100, 800 x 360 at strength 1 too): every pixel inside, no clamp
        check(worstUv <= 1 && tight && p.srcTanH > p.tanH && p.srcTanV > p.tanV,
          `${tag}: every screen pixel samples inside the overscan picture (no clamp)`, srcInfo);
        // the maxSrcTanRatio guard holds; past it the effective bend is reduced just enough (the source then touches it)
        const r = cfg.maxSrcTanRatio;
        const within = p.srcTanH <= p.tanH * r + 1e-9 && p.srcTanV <= p.tanV * r + 1e-9;
        const touches = Math.max(p.srcTanH / p.tanH, p.srcTanV / p.tanV) > r * (1 - 1e-6);
        check(within && (p.bendReduced ? p.kappa > p.kappaWanted && p.kappa < 1 && touches : p.kappa === p.kappaWanted),
          `${tag}: source within maxSrcTanRatio${p.bendReduced ? ', bend reduced to fit' : ''}`,
          `kappa ${p.kappa.toFixed(4)} (wanted ${p.kappaWanted.toFixed(4)}), ratio ${Math.max(p.srcTanH / p.tanH, p.srcTanV / p.tanV).toFixed(4)}`);
        if (cfg === LENS && p.bendReduced && fov <= 72) log(`INFO ${tag}: bend reduced, kappa ${p.kappaWanted.toFixed(3)} -> ${p.kappa.toFixed(3)}`);

        // the camera's own view edge shows inside the screen (the curve squeezes it in), the side edge shows more world
        lensInverse(p.tanH, 0, p, a);
        check(p.edgeX < 1 && p.edgeY < 1 && a.x > p.tanH && a.x <= p.srcTanH,
          `${tag}: camera view edge inside the screen, screen edge shows real world beyond it`,
          `view edge at ${p.edgeX.toFixed(3)} / ${p.edgeY.toFixed(3)}, side edge -> ${a.x.toFixed(4)} tan`);

        // the inverse never flips (direction kept, finite) even in the screen corners
        let flip = false;
        for (const [su, sv] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) {
          lensInverse(su * p.tanH, sv * p.tanV, p, b);
          if (!Number.isFinite(b.x) || Math.sign(b.x) !== su || Math.sign(b.y) !== sv) flip = true;
        }
        check(!flip, `${tag}: corners map outward, finite`, `corner -> ${b.x.toFixed(3)}, ${b.y.toFixed(3)}`);

        // [C103] only a faint glass vignette is left: untouched centre and up to vignetteStart, side edge = vignetteMin,
        // corner = its square, never dark (the edges show the world, not a hidden smear)
        const fSide = lensFade(1, 0, p);
        const fCorner = lensFade(1, 1, p);
        check(lensFade(0, 0, p) === 1 && lensFade(p.fadeX0, 0, p) === 1 && Math.abs(fSide - cfg.vignetteMin) < 1e-9
          && Math.abs(fCorner - cfg.vignetteMin * cfg.vignetteMin) < 1e-9 && fCorner >= 0.5,
        `${tag}: faint glass vignette only`, `start ${p.fadeX0.toFixed(3)}, side x${fSide.toFixed(2)}, corner x${fCorner.toFixed(3)}`);
      }
    }
  }

  // [C73] the default is visible: the edge of a 16:9 screen is squeezed noticeably (horizontal scale at the side edge)
  const p = lensParams(LENS.defaultStrength, FOV, 16 / 9, LENS, {});
  lensInverse(p.tanH, 0, p, b);
  lensForwardScaled(b.x, 0, p, a, LENS.scaleStepTan);
  const xs = a.x;
  lensForward(b.x + LENS.scaleStepTan, 0, p, a);
  const edgeScale = (a.x - xs) / LENS.scaleStepTan;
  check(p.active && edgeScale < 0.85, `default ${LENS.defaultStrength} at 16:9: edges visibly squeezed`,
    `horizontal scale at the side edge x${edgeScale.toFixed(3)}`);
}

/** [C103] target size: off = buffer, uncapped = the screen's centre density, caps hold; the cost table */
function sizeChecks() {
  const s = {};
  const off = lensParams(0, FOV, 16 / 9, LENS, {});
  lensTargetSize(off, 1920, 1080, 'full', 0, 0, LENS, s);
  check(s.w === 1920 && s.h === 1080 && s.scale === 1 && off.srcTanH === off.tanH && off.srcTanV === off.tanV,
    'size: strength 0 = the drawing buffer, source range = the camera\'s');
  const big = { ...LENS, overscanByDensity: { full: { maxBufferFactor: 1e9, maxRenderFactor: 1e9 } } };
  for (const fov of FOVS) for (const aspect of ASPECTS) for (const k of STRENGTHS) {
    const p = lensParams(k, fov, aspect, LENS, {});
    const bw = 1000, bh = Math.round(1000 / aspect);
    lensTargetSize(p, bw, bh, 'full', 0, 0, big, s);
    const dx = (s.w / bw) * (p.tanH / p.srcTanH), dy = (s.h / bh) * (p.tanV / p.srcTanV);   // centre density vs the screen
    if (!(s.scale === 1 && dx > 0.995 && dx <= 1 && dy > 0.99 && dy <= 1)) {
      check(false, `size fov ${fov} aspect ${aspect.toFixed(2)} k ${k}: uncapped = the screen's centre pixel density`, `x${dx.toFixed(4)} / x${dy.toFixed(4)}`);
    }
    for (const density of Object.keys(LENS.overscanByDensity)) {
      const tier = LENS.overscanByDensity[density];
      const maxRender = 1920 * 1080;
      lensTargetSize(p, bw, bh, density, maxRender, 2048, LENS, s);
      const px = s.w * s.h;
      if (!(px <= bw * bh * tier.maxBufferFactor + 1 && px <= maxRender * tier.maxRenderFactor + 1 && s.w <= 2048 && s.h <= 2048
        && s.scale <= 1 && s.scale > 0)) {
        check(false, `size ${density} fov ${fov} aspect ${aspect.toFixed(2)} k ${k}: caps`, `${s.w} x ${s.h}, scale ${s.scale}`);
      }
    }
  }
  check(true, `size: uncapped targets keep the centre density, caps (tier, maxRenderResolution, GPU side) hold (${FOVS.length * ASPECTS.length * STRENGTHS.length} cases x tiers; failures listed above)`);
  // unknown density -> the default tier; null render settings in LensPass use it too
  lensTargetSize(lensParams(1, FOV, 16 / 9, LENS, {}), 1920, 1080, 'nonsense', 0, 0, LENS, s);
  const d = {};
  lensTargetSize(lensParams(1, FOV, 16 / 9, LENS, {}), 1920, 1080, LENS.overscanDefaultDensity, 0, 0, LENS, d);
  check(s.w === d.w && s.h === d.h, 'size: unknown tier = LENS.overscanDefaultDensity');

  // cost table (info): pixels drawn vs the screen per tier, centre density (1 = today's sharpness)
  for (const [bw, bh] of COST_SCREENS) for (const k of COST_STRENGTHS) {
    const p = lensParams(k, FOV, bw / bh, LENS, {});
    const parts = [];
    for (const density of Object.keys(LENS.overscanByDensity)) {
      lensTargetSize(p, bw, bh, density, 0, 0, LENS, s);
      parts.push(`${density} ${s.w}x${s.h} = x${(s.w * s.h / (bw * bh)).toFixed(2)} px, centre x${s.scale.toFixed(2)}`);
    }
    const ideal = (p.srcTanH / p.tanH) * (p.srcTanV / p.tanV);
    log(`INFO cost ${bw}x${bh} k ${k}: ideal x${ideal.toFixed(2)} px; ${parts.join('; ')}`);
  }
}

function gpuChecks() {
  let renderer = null;
  try {
    const canvas = document.createElement('canvas');
    renderer = new THREE.WebGLRenderer({ canvas, antialias: false });
  } catch (e) {
    skip(`GPU: no WebGL (${e.message})`);
    return;
  }
  const caps = renderer.capabilities;
  if (!caps.isWebGL2 || !renderer.extensions.has('EXT_color_buffer_float')) {
    skip('GPU: needs WebGL2 + EXT_color_buffer_float');
    renderer.dispose();
    return;
  }
  renderer.setSize(GPU_W, GPU_H, false);
  const rt = new THREE.WebGLRenderTarget(GPU_W, GPU_H, { type: THREE.FloatType, depthBuffer: false });
  const px = new Float32Array(GPU_W * GPU_H * 4);
  for (const { name, cfg } of CFGS) {
    for (const k of [0.35, 1]) {
      const aspect = GPU_W / GPU_H;
      const pass = new LensPass(renderer, cfg, { debugUv: true });
      pass.setView(FOV, aspect);
      pass.setStrength(k);
      renderer.setRenderTarget(rt);
      renderer.render(pass.scene, pass.camera);
      renderer.readRenderTargetPixels(rt, 0, 0, GPU_W, GPU_H, px);
      renderer.setRenderTarget(null);
      const p = pass.params;
      let worst = 0, outside = 0;
      for (let j = 0; j < GPU_H; j++) for (let i = 0; i < GPU_W; i++) {
        const nx = ((i + 0.5) / GPU_W) * 2 - 1, ny = ((j + 0.5) / GPU_H) * 2 - 1;
        lensInverse(nx * p.tanH, ny * p.tanV, p, a);
        const u = a.x / p.srcTanH * 0.5 + 0.5, v = a.y / p.srcTanV * 0.5 + 0.5;   // [C103] the overscan source range
        const o = (j * GPU_W + i) * 4;
        worst = Math.max(worst, Math.abs(px[o] - u), Math.abs(px[o + 1] - v), Math.abs(px[o + 2] - lensFade(nx, ny, p)));
        if (px[o] < 0 || px[o] > 1 || px[o + 1] < 0 || px[o + 1] > 1) outside++;
      }
      check(worst < GPU_EPS_UV, `GPU ${name} k ${k}: shader samples the point of lensInverse, vignette = lensFade`, `worst ${worst.toExponential(2)} uv`);
      check(outside === 0, `GPU ${name} k ${k}: every pixel samples uv in 0..1 before the clamp (overscan)`, `${outside} outside${p.bendReduced ? ", bend reduced" : ""}`);
      pass.dispose();
    }
  }
  rt.dispose();

  // target lifecycle (the real pass, not debug)
  const pass = new LensPass(renderer, LENS);
  pass.setView(FOV, GPU_W / GPU_H);
  check(pass.setStrength(0) === false && pass.target === null, 'LensPass: strength 0 = inactive, no target');
  pass.setStrength(LENS.defaultStrength);
  const cam = new THREE.PerspectiveCamera(FOV, GPU_W / GPU_H, 0.1, 1000);
  const own = cam.projectionMatrix.clone();
  const ownInv = cam.projectionMatrixInverse.clone();
  pass.begin(cam);
  const want = lensTargetSize(pass.params, GPU_W, GPU_H, LENS.overscanDefaultDensity, 0, pass.maxSide, LENS, {});
  const created = pass.target !== null && pass.target.width === want.w && pass.target.height === want.h
    && want.w > GPU_W && want.h > GPU_H;
  const swapped = Math.abs(cam.projectionMatrix.elements[0] - 1 / pass.params.srcTanH) < 1e-6
    && Math.abs(cam.projectionMatrix.elements[5] - 1 / pass.params.srcTanV) < 1e-6;
  // [C103] picture = HUD: for screen points (incl. the corners) the world point the shader shows there (lensInverse ->
  // a ray) lands, through the swapped projection, exactly on the sampled uv; through the camera's own projection +
  // mapNdc (the HUD path) it lands back on the same screen point
  cam.updateMatrixWorld();
  const pts = [];
  for (const [sx, sy] of [[0, 0], [0.5, 0.3], [1, 0], [0, 1], [1, 1], [-1, -1], [-0.8, 0.9]]) {
    const p = pass.params;
    lensInverse(sx * p.tanH, sy * p.tanV, p, a);
    pts.push({ sx, sy, wx: a.x * 7, wy: a.y * 7, uvx: a.x / p.srcTanH, uvy: a.y / p.srcTanV });
  }
  const v3 = new THREE.Vector3();
  let worstPic = 0;
  for (const q of pts) {
    v3.set(q.wx, q.wy, -7).project(cam);
    worstPic = Math.max(worstPic, Math.abs(v3.x - q.uvx), Math.abs(v3.y - q.uvy));
  }
  pass.end();
  let worstHud = 0;
  for (const q of pts) {
    v3.set(q.wx, q.wy, -7).project(cam);
    pass.mapNdc(v3.x, v3.y, b);
    worstHud = Math.max(worstHud, Math.abs(b.x - q.sx), Math.abs(b.y - q.sy));
  }
  check(worstPic < 1e-5 && worstHud < 1e-5, 'LensPass: world point through the overscan pass = the HUD mapping of it (corners too)',
    `picture ${worstPic.toExponential(2)}, HUD ${worstHud.toExponential(2)} NDC`);
  check(created, 'LensPass: active -> overscan target (drawing buffer x srcTan / tan)', pass.target ? `${pass.target.width} x ${pass.target.height} for ${GPU_W} x ${GPU_H}` : 'none');
  check(swapped && cam.projectionMatrix.equals(own) && cam.projectionMatrixInverse.equals(ownInv),
    'LensPass: begin(camera) draws with the overscan projection, end() puts the camera\'s own back');
  check(pass.cullCamera(cam) !== cam && pass.cullCamera(cam).projectionMatrix.elements[0] < cam.projectionMatrix.elements[0],
    'LensPass: cullCamera = the camera\'s pose with the wider projection while active');

  // [C103 review] a pass that threw (begin without end): the next begin restores the camera's own matrices first
  pass.begin(cam);
  pass.begin(cam);
  pass.end();
  check(cam.projectionMatrix.equals(own) && cam.projectionMatrixInverse.equals(ownInv) && pass.swapped === null,
    'LensPass: begin after a pass without end() keeps the camera\'s own projection (no wide matrix saved as its own)');

  // [C103 review] resize hysteresis: slightly smaller wanted = the target stays, bigger = grows at once, much smaller = shrinks
  const sizeAt = (k) => { pass.setStrength(k); pass.begin(); pass.end(); return [pass.target.width, pass.target.height]; };
  const base = sizeAt(LENS.defaultStrength);
  const wantLess = lensTargetSize(lensParams(LENS.defaultStrength - 0.05, FOV, GPU_W / GPU_H, LENS, {}), GPU_W, GPU_H,
    LENS.overscanDefaultDensity, 0, pass.maxSide, LENS, {});
  const less = sizeAt(LENS.defaultStrength - 0.05);
  const more = sizeAt(1);
  const wantMore = lensTargetSize(pass.params, GPU_W, GPU_H, LENS.overscanDefaultDensity, 0, pass.maxSide, LENS, {});
  const small = sizeAt(0.05);
  check(wantLess.w < base[0] && less[0] === base[0] && less[1] === base[1]
    && more[0] === wantMore.w && more[1] === wantMore.h && small[0] < more[0] * (1 - LENS.resizeTolerance),
  'LensPass: target resize hysteresis (stay / grow / shrink)',
  `base ${base}, -0.05 -> ${less} (wanted ${wantLess.w},${wantLess.h}), 1 -> ${more}, 0.05 -> ${small}`);
  pass.setStrength(0);
  check(pass.target === null && pass.cullCamera(cam) === cam, 'LensPass: back to 0 frees the target, cullCamera = the camera');
  pass.setStrength(0.5);
  pass.begin(); pass.end();
  pass.dispose();
  check(pass.target === null, 'LensPass: dispose frees the target');
  renderer.dispose();
}

function main() {
  pureChecks();
  sizeChecks();
  try { gpuChecks(); } catch (e) { check(false, `GPU checks threw: ${e.message}`); console.error(e); }
  log('');
  log(failures === 0 ? '<span class="ok">ALL OK</span>' : `<span class="bad">FAIL: ${failures}</span>`);
}

main();
