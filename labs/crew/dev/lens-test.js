// STEEL MEN: Crew - lens test (block C64, dev page): the Panini mapping of src/view/LensPass.js.
//   - strength 0 = identity (no curve), centre point = itself, centre scale = fit (the documented magnification),
//   - symmetry (left / right, up / down), monotonic towards the edges, the edges compressed (scale falls off),
//   - lensInverse(lensForward(p)) = p (markers and the picture use one mapping),
//   - crop to fit: the screen's side edge samples the picture's side edge, nothing outside the picture is sampled,
//   - GPU: the shader (LENS_FRAGMENT, debug uv) samples the same point as lensInverse (same constants),
//   - LensPass: target only while active, freed at strength 0, dispose.
// Output ALL OK / FAIL. The GPU part is SKIP (not a failure) without WebGL2 + float render targets.

import * as THREE from 'three';
import { LensPass, lensParams, lensForward, lensInverse, lensForwardScaled } from '../src/view/LensPass.js';
import { LENS } from '../src/config/lens.js';

const FOV = 70;                                  // ARENA_VIEW.fovDeg (the test's own copy: only the shape matters)
const ASPECTS = [4 / 3, 16 / 9, 21 / 9];
const STRENGTHS = [0.05, 0.35, 0.7, 1];
const CFGS = [
  { name: 'LENS', cfg: LENS },
  { name: 'LENS + sMax 0.4', cfg: { ...LENS, sMax: 0.4 } },   // the vertical compression path too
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
    check(!p.active && worst === 0 && p.fit === 1, `strength ${k}: off, identity both ways`, `worst ${worst}, fit ${p.fit}`);
  }

  for (const { name, cfg } of CFGS) {
    for (const aspect of ASPECTS) {
      for (const k of STRENGTHS) {
        const p = lensParams(k, FOV, aspect, cfg, {});
        const tag = `${name} k ${k} aspect ${aspect.toFixed(2)}`;
        // centre
        lensForwardScaled(0, 0, p, a, cfg.scaleStepTan);
        const centreOk = Math.abs(a.x) < EPS && Math.abs(a.y) < EPS && Math.abs(a.scale - p.fit) < 1e-3 * p.fit;
        check(centreOk && p.active && p.fit >= 1, `${tag}: centre stays, centre scale = fit`,
          `scale ${a.scale.toFixed(4)}, fit ${p.fit.toFixed(4)}`);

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

        // crop to fit: side edge samples the side edge (s = 0 exactly), no screen pixel samples outside the picture
        lensInverse(p.tanH, 0, p, a);
        const sideOk = cfg.sMax > 0 ? a.x <= p.tanH + EPS : Math.abs(a.x - p.tanH) < 1e-9;
        let outside = 0;
        for (let i = 0; i < GRID * 3; i++) for (let j = 0; j < GRID * 3; j++) {
          const u = (i / (GRID * 3 - 1) * 2 - 1) * p.tanH, v = (j / (GRID * 3 - 1) * 2 - 1) * p.tanV;
          lensInverse(u, v, p, b);
          outside = Math.max(outside, Math.abs(b.x) - p.tanH, Math.abs(b.y) - p.tanV);
        }
        check(sideOk && outside < 1e-9, `${tag}: crop to fit, screen samples inside the picture`,
          `side edge -> ${a.x.toFixed(5)} / ${p.tanH.toFixed(5)}, worst overshoot ${outside.toExponential(2)}`);
      }
    }
  }

  // the default is mild: centre zoom of the shipped default at 16:9
  const p = lensParams(LENS.defaultStrength, FOV, 16 / 9, LENS, {});
  check(p.fit > 1 && p.fit < 1.25, `default ${LENS.defaultStrength} at 16:9: mild centre zoom`, `x${p.fit.toFixed(3)}`);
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
      let worst = 0;
      for (let j = 0; j < GPU_H; j++) for (let i = 0; i < GPU_W; i++) {
        const nx = ((i + 0.5) / GPU_W) * 2 - 1, ny = ((j + 0.5) / GPU_H) * 2 - 1;
        lensInverse(nx * p.tanH, ny * p.tanV, p, a);
        const u = a.x / p.tanH * 0.5 + 0.5, v = a.y / p.tanV * 0.5 + 0.5;
        const o = (j * GPU_W + i) * 4;
        worst = Math.max(worst, Math.abs(px[o] - u), Math.abs(px[o + 1] - v));
      }
      check(worst < GPU_EPS_UV, `GPU ${name} k ${k}: shader samples the point of lensInverse`, `worst ${worst.toExponential(2)} uv`);
      pass.dispose();
    }
  }
  rt.dispose();

  // target lifecycle (the real pass, not debug)
  const pass = new LensPass(renderer, LENS);
  pass.setView(FOV, GPU_W / GPU_H);
  check(pass.setStrength(0) === false && pass.target === null, 'LensPass: strength 0 = inactive, no target');
  pass.setStrength(LENS.defaultStrength);
  pass.begin();
  const created = pass.target !== null && pass.target.width === GPU_W && pass.target.height === GPU_H;
  pass.end();
  check(created, 'LensPass: active -> target of the drawing buffer size', pass.target ? `${pass.target.width} x ${pass.target.height}` : 'none');
  pass.setStrength(0);
  check(pass.target === null, 'LensPass: back to 0 frees the target');
  pass.setStrength(0.5);
  pass.begin(); pass.end();
  pass.dispose();
  check(pass.target === null, 'LensPass: dispose frees the target');
  renderer.dispose();
}

function main() {
  pureChecks();
  try { gpuChecks(); } catch (e) { check(false, `GPU checks threw: ${e.message}`); console.error(e); }
  log('');
  log(failures === 0 ? '<span class="ok">ALL OK</span>' : `<span class="bad">FAIL: ${failures}</span>`);
}

main();
