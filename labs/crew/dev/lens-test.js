// STEEL MEN: Crew - lens test (block C64, [C73] barrel): the mapping of src/view/LensPass.js.
//   - strength 0 = identity (no curve), centre point = itself, centre scale = 1 (no zoom, C73),
//   - symmetry (left / right, up / down), monotonic towards the edges, the edges compressed (scale falls off),
//   - lensInverse(lensForward(p)) = p (markers and the picture use one mapping),
//   - no wider view: the whole rendered picture lands on the screen, the rest of the screen samples beyond it (dark),
//     the inverse never flips direction (maxTheta guard),
//   - GPU: the shader (LENS_FRAGMENT, debug uv) samples the same point as lensInverse (same constants),
//   - LensPass: target only while active, freed at strength 0, dispose.
// Output ALL OK / FAIL. The GPU part is SKIP (not a failure) without WebGL2 + float render targets.

import * as THREE from 'three';
import { LensPass, lensParams, lensForward, lensInverse, lensForwardScaled, lensFade } from '../src/view/LensPass.js';
import { LENS } from '../src/config/lens.js';

const FOV = 70;                                  // ARENA_VIEW.fovDeg (the test's own copy: only the shape matters)
const ASPECTS = [4 / 3, 16 / 9, 21 / 9];
const STRENGTHS = [0.05, 0.35, 0.7, 1];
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
    for (const aspect of ASPECTS) {
      for (const k of STRENGTHS) {
        const p = lensParams(k, FOV, aspect, cfg, {});
        const tag = `${name} k ${k} aspect ${aspect.toFixed(2)}`;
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

        // no wider view: every point of the rendered picture (its border) lands inside the screen, the screen's side
        // edge samples beyond the picture (that strip is the dark fade, never extra world)
        let lost = 0;
        for (let i = 0; i < GRID * 3; i++) {
          const t = i / (GRID * 3 - 1) * 2 - 1;
          lensForward(p.tanH, t * p.tanV, p, a); lost = Math.max(lost, Math.abs(a.x) - p.tanH, Math.abs(a.y) - p.tanV);
          lensForward(t * p.tanH, p.tanV, p, a); lost = Math.max(lost, Math.abs(a.x) - p.tanH, Math.abs(a.y) - p.tanV);
        }
        lensInverse(p.tanH, 0, p, a);
        check(lost < 1e-9 && a.x > p.tanH, `${tag}: whole picture on screen, screen edge beyond it (dark)`,
          `picture overshoot ${lost.toExponential(2)}, side edge -> ${a.x.toFixed(4)} / ${p.tanH.toFixed(4)}`);

        // the inverse never flips (direction kept, finite) even in the screen corners
        let flip = false;
        for (const [su, sv] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) {
          lensInverse(su * p.tanH, sv * p.tanV, p, b);
          if (!Number.isFinite(b.x) || Math.sign(b.x) !== su || Math.sign(b.y) !== sv) flip = true;
        }
        check(!flip, `${tag}: corners map outward, finite`, `corner -> ${b.x.toFixed(3)}, ${b.y.toFixed(3)}`);

        // [C73 QA A1] vignette, not a black band: untouched centre, starts well inside today's view edge (wide ramp),
        // still half bright where today's view ends, the side / top edge dim but not black, only the corners near black
        const fEdge = lensFade(p.edgeX, 0, p);
        const fSide = lensFade(1, 0, p);
        const fCorner = lensFade(1, 1, p);
        const wide = p.fadeX0 < p.edgeX && (1 - p.fadeX0) >= 1.9 * (1 - p.edgeX) - 1e-9;
        check(lensFade(0, 0, p) === 1 && lensFade(p.fadeX0, 0, p) === 1 && wide && fEdge >= 0.4
          && Math.abs(fSide - cfg.edgeFadeMin) < 1e-9 && fSide > 0 && fCorner <= fSide,
        `${tag}: soft wide vignette`, `start ${p.fadeX0.toFixed(3)}, view edge ${p.edgeX.toFixed(3)} (x${fEdge.toFixed(2)}), side x${fSide.toFixed(2)}, corner x${fCorner.toFixed(3)}`);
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
        worst = Math.max(worst, Math.abs(px[o] - u), Math.abs(px[o + 1] - v), Math.abs(px[o + 2] - lensFade(nx, ny, p)));
      }
      check(worst < GPU_EPS_UV, `GPU ${name} k ${k}: shader samples the point of lensInverse, vignette = lensFade`, `worst ${worst.toExponential(2)} uv`);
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
