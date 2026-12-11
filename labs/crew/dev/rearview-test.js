// STEEL MEN: Crew - block C65: headless checks of the rear view (src/view/RearView.js; no arena, no simulation change):
// the camera direction (torso + 180 deg, tilted down), the refresh every N-th frame by the graphics preset, the setting
// (default off, Profile clean-up, i18n cs / en), off = nothing created, the pass / picture against a fake renderer (no
// pass while paused, none while inactive), and the placement: clear of every HUD box (hudFit.js fitHud = the layout Hud.js
// uses), the C59 alert band, the crosshair, the centre band and the touch targets, inside the upper half of the view, for
// 4:3 / 16:9 / 21:9 / phone 800x360 / notch phone x HUD levels x cockpits x touch on / off x touch scale 0.7 / 1.0 / 1.4 x
// HUD size min / 1 / max x left-handed x Defense. Open dev/rearview-test.html through the local server; ALL OK at the end.
import * as THREE from 'three';
import {
  HUD_LEVELS, CONTROLS_DEFAULTS, CONTROLS_RANGES, CONTROL_LAYOUT, COCKPIT_LAYOUTS, COCKPIT_DATA,
} from '../src/config.js';
import { REAR_VIEW } from '../src/config.js';
import { cleanControls } from '../src/core/Profile.js';
import { getRenderSettings } from '../src/core/Graphics.js';
import { aimDirection } from '../src/sim/aim.js';
import { computeControlLayout, createControlLayout } from '../src/input/controlLayout.js';
import { createHudFit, createHudFitInput, fitHud, HUD_BOXES } from '../src/view/cockpit/hudFit.js';
import {
  rearYaw, rearForward, refreshEvery, isRefreshFrame, rearVerticalFov, rearTargetHeight, placeRearView,
  createRearPlacement, rearObstacles, syncRearView,
} from '../src/view/RearView.js';
import csTexts from '../src/i18n/cs.js';
import enTexts from '../src/i18n/en.js';

const out = document.getElementById('out');
const lines = [];
let failed = 0;
function check(name, ok, detail = '') {
  if (!ok) failed++;
  lines.push(`<span class="${ok ? 'ok' : 'bad'}">${ok ? 'OK  ' : 'FAIL'}</span> ${name}${detail ? ` - ${detail}` : ''}`);
}
const info = (text) => lines.push(`<span class="info">INFO</span> ${text}`);
const EPS = 1e-6;
const DEG = Math.PI / 180;

// ------------------------------------------------------------------ 1. camera direction
function checkDirection() {
  const a = { x: 0, y: 0, z: 0 }, b = { x: 0, y: 0, z: 0 }, c = new THREE.Vector3();
  const cam = new THREE.PerspectiveCamera(60, 2, 0.1, 10);
  cam.rotation.order = 'YXZ';
  let worst = 0, worstThree = 0, wrapOk = true;
  for (let i = -12; i <= 12; i++) {
    const yaw = i * 0.55;   // beyond +-PI: wraps
    const ry = rearYaw(yaw);
    if (!(ry > -Math.PI - EPS && ry <= Math.PI + EPS)) wrapOk = false;
    aimDirection(yaw, 0, a);              // the torso's forward (simulation)
    rearForward(ry, 0, b);                // the rear camera's forward
    worst = Math.max(worst, Math.hypot(a.x + b.x, a.y + b.y, a.z + b.z));   // opposite: a + b = 0
    // the same through three.js (rotation order YXZ like RearView.pose)
    cam.rotation.set(-REAR_VIEW.pitchDownDeg * DEG, ry, 0);
    cam.updateMatrixWorld();
    cam.getWorldDirection(c);
    rearForward(ry, -REAR_VIEW.pitchDownDeg * DEG, b);
    worstThree = Math.max(worstThree, Math.hypot(c.x - b.x, c.y - b.y, c.z - b.z));
  }
  check('rear camera looks opposite the torso (torso + 180 deg)', worst < 1e-9, `max error ${worst.toExponential(1)}`);
  check('rear yaw wrapped to (-PI, PI]', wrapOk);
  check('three.js camera direction = rearForward (pitch down included)', worstThree < 1e-6,
    `max error ${worstThree.toExponential(1)}`);
  rearForward(0, -REAR_VIEW.pitchDownDeg * DEG, b);
  check('rear camera tilted down', b.y < 0 && REAR_VIEW.pitchDownDeg > 0, `pitch ${-REAR_VIEW.pitchDownDeg} deg`);
  const v = rearVerticalFov(REAR_VIEW.fovDeg, REAR_VIEW.aspect);
  const h = 2 * Math.atan(Math.tan((v * DEG) / 2) * REAR_VIEW.aspect) / DEG;
  check('horizontal FOV of the camera = REAR_VIEW.fovDeg', Math.abs(h - REAR_VIEW.fovDeg) < 1e-6,
    `vertical ${v.toFixed(1)} deg, horizontal ${h.toFixed(1)} deg`);
}

// ------------------------------------------------------------------ 2. refresh
function checkRefresh() {
  const want = { full: 2, reduced: 3, minimal: 4 };
  for (const [k, n] of Object.entries(want)) {
    check(`refresh every ${n}. frame at effect density ${k}`, refreshEvery(k) === n, String(refreshEvery(k)));
  }
  check('unknown effect density refreshes the slowest', refreshEvery('nope') === 4, String(refreshEvery('nope')));
  for (const n of [2, 3, 4]) {
    let passes = 0;
    for (let f = 0; f < 120; f++) if (isRefreshFrame(f, n)) passes++;
    check(`120 frames at N = ${n}: ${120 / n} passes`, passes === 120 / n, String(passes));
  }
  const th = rearTargetHeight(100, 2, 'full'), tm = rearTargetHeight(100, 2, 'minimal');
  check('target resolution follows the preset (full > minimal) within the px limits',
    th > tm && th <= REAR_VIEW.maxTargetPx && tm >= REAR_VIEW.minTargetPx, `${th} / ${tm} px`);
}

// ------------------------------------------------------------------ 3. setting, i18n
function checkSetting() {
  check('settings.controls.rearView default off', CONTROLS_DEFAULTS.rearView === false, String(CONTROLS_DEFAULTS.rearView));
  const on = cleanControls({ ...CONTROLS_DEFAULTS, rearView: true });
  const junk = cleanControls({ ...CONTROLS_DEFAULTS, rearView: 'yes' });
  const old = { ...CONTROLS_DEFAULTS };
  delete old.rearView;
  const missing = cleanControls(old);
  check('Profile keeps true, junk / missing -> default off',
    on?.rearView === true && junk?.rearView === false && missing?.rearView === false,
    `${on?.rearView} / ${junk?.rearView} / ${missing?.rearView}`);
  for (const [lang, dict] of [['cs', csTexts], ['en', enTexts]]) {
    const keys = ['settings.game.rearView', 'settings.game.rearView.hint', 'hud.rearView.label'];
    const miss = keys.filter((k) => typeof dict[k] !== 'string' || !dict[k]);
    check(`i18n ${lang}: rear view keys`, miss.length === 0, miss.join(', '));
  }
}

// ------------------------------------------------------------------ 4. off = nothing; pass / picture (fake renderer)
function fakeRenderer() {
  return {
    passes: 0, blits: 0, target: null,
    shadowMap: { autoUpdate: true, needsUpdate: false },
    getPixelRatio: () => 1,
    getRenderTarget() { return this.target; },
    setRenderTarget(t) { this.target = t; },
    clear() {},
    render(scene, camera) {
      if (this.target) {
        this.passes++;
        if (this.shadowMap.autoUpdate || this.shadowMap.needsUpdate) this.shadowDuringPass = true;
        if (this.worldCamera.visible) this.cockpitDuringPass = true;
      } else this.blits++;
    },
  };
}

function checkLifecycle() {
  const root = document.createElement('div');
  const r = fakeRenderer();
  const scene = new THREE.Scene();
  const worldCamera = new THREE.PerspectiveCamera();
  r.worldCamera = worldCamera;
  const opts = { renderer: r, scene, worldCamera, root, t: (k) => k };
  let rv = syncRearView(null, false, opts);
  check('off: nothing created (no object, no DOM)', rv === null && root.childElementCount === 0);
  rv = syncRearView(rv, true, opts);
  const same = syncRearView(rv, true, opts);
  check('on: one RearView with a frame in the HUD root', rv !== null && same === rv && root.querySelector('.smc-rear') !== null);
  // layout on a 1280x720 view
  const fi = createHudFitInput(), fo = createHudFit();
  const L = createControlLayout();
  computeControlLayout(1280, 720, { ...CONTROLS_DEFAULTS }, CONTROL_LAYOUT, L);
  fi.w = 1280; fi.h = 720; fi.controls = L; fi.statRows = 5;
  fitHud(fi, fo);
  rv.setLayout(1280, 720, fi, fo);
  const n = refreshEvery(getRenderSettings().effectDensity);
  for (let f = 0; f < 12 * n; f++) { rv.pose(1, 2, 3, 0.4); rv.draw(true); }
  check(`12 x N frames (N = ${n}): 12 passes, a picture every frame`, r.passes === 12 && r.blits === 12 * n,
    `${r.passes} passes, ${r.blits} pictures`);
  check('pass: no shadow map update, cockpit hidden, all restored afterwards',
    !r.shadowDuringPass && !r.cockpitDuringPass && r.shadowMap.autoUpdate === true && worldCamera.visible === true
      && r.target === null);
  const p0 = r.passes, b0 = r.blits;
  for (let i = 0; i < 5; i++) rv.draw(true);   // paused: draw() only
  check('paused redraw: the last picture, no new pass', r.passes === p0 && r.blits === b0 + 5);
  rv.draw(false);
  const box = root.querySelector('.smc-rear');
  check('inactive (spectator / overview / shutter / dead): nothing drawn, frame hidden',
    r.passes === p0 && r.blits === b0 + 5 && !box.classList.contains('smc-on'));
  rv.pose(1, 2, 3, 0.4); rv.draw(true);
  check('active again: a fresh pass at once', r.passes === p0 + 1);
  check('picture there: frame background transparent, shown (monsters behind drawn)',
    box.classList.contains('smc-rear-live') && rv.shown === true);
  // [C65 QA] no place for the frame (an obstacle over the whole view): hidden, nothing drawn, shown = false
  const full = createHudFit();
  full.t = fo.t;
  full.boxes.tl.on = true; full.boxes.tl.x0 = 0; full.boxes.tl.y0 = 0; full.boxes.tl.x1 = 1280; full.boxes.tl.y1 = 720;
  rv.setLayout(1280, 720, fi, full);
  const p1 = r.passes, b1 = r.blits;
  rv.pose(1, 2, 3, 0.4); rv.draw(true);
  check('no place: frame hidden, no pass, no picture', !rv.place.ok && r.passes === p1 && r.blits === b1
    && !box.classList.contains('smc-on') && rv.shown === false);
  rv.setLayout(1280, 720, fi, fo);
  rv.pose(1, 2, 3, 0.4); rv.draw(true);
  check('place again: shown with a fresh pass', rv.place.ok && rv.shown && r.passes === p1 + 1);
  rv = syncRearView(rv, false, opts);
  check('off again: disposed, frame and style removed', rv === null && root.childElementCount === 0);
}

// ------------------------------------------------------------------ 5. placement
function circleHits(c, R, gap) {
  if (!(c.r > 0)) return false;
  const nx = Math.max(R.x, Math.min(c.x, R.x + R.w)), ny = Math.max(R.y, Math.min(c.y, R.y + R.h));
  return Math.hypot(c.x - nx, c.y - ny) < c.r + gap - EPS;
}

function checkPlacement() {
  const S = CONTROLS_RANGES.touchScale, HR = CONTROLS_RANGES.hudScale;
  const screens = [
    { name: '4:3', w: 1024, h: 768 }, { name: '16:9', w: 1280, h: 720 }, { name: '16:9 big', w: 1920, h: 1080 },
    { name: '21:9', w: 1680, h: 720 }, { name: 'phone 800x360', w: 800, h: 360 },
    { name: 'notch 844x390', w: 844, h: 390, insetT: 0, insetR: 47, insetB: 21, insetL: 47 },
  ];
  const fi = createHudFitInput(), fo = createHudFit();
  const L = createControlLayout();
  const ctl = { ...CONTROLS_DEFAULTS };
  const P = createRearPlacement();
  const gap = REAR_VIEW.gapPx - 0.5;   // the check allows half a px of rounding
  let n = 0, bad = 0, minH = Infinity, minTag = '', hiddenN = 0, small = 0;
  const hidden = {};
  const slots = {};
  const shown = [];
  const summary = {};
  for (const sc of screens) {
    for (const ts of [S.min, 1, S.max]) {
      for (const mirror of [false, true]) {
        ctl.touchScale = ts; ctl.leftHanded = mirror;
        computeControlLayout(sc.w, sc.h, ctl, CONTROL_LAYOUT, L);
        for (const hs of [HR.min, 1, HR.max]) {
          for (const level of HUD_LEVELS) {
            for (const cockpit of Object.keys(COCKPIT_LAYOUTS)) {
              for (const ring of COCKPIT_DATA.ringShapes) {
                for (const touchOn of [true, false]) {
                  for (const defense of [false, true]) {
                    fi.w = sc.w; fi.h = sc.h; fi.hudScale = hs; fi.level = level; fi.cockpit = cockpit; fi.ring = ring;
                    fi.controls = L; fi.touchOn = touchOn; fi.mirror = mirror; fi.defense = defense;
                    fi.insetT = sc.insetT ?? 0; fi.insetR = sc.insetR ?? 0; fi.insetB = sc.insetB ?? 0; fi.insetL = sc.insetL ?? 0;
                    fi.statRows = defense ? 3 : 5;
                    fitHud(fi, fo);
                    placeRearView(fi, fo, P);
                    n++;
                    const tag = `${sc.name} touch ${ts} ${mirror ? 'LH' : 'RH'} HUD ${hs} ${level} ${cockpit}/${ring}`
                      + ` ${touchOn ? 'touch' : 'mouse'}${defense ? ' Defense' : ''}`;
                    let why = '';
                    slots[P.slot] = (slots[P.slot] ?? 0) + 1;
                    // [C65 QA] no place: the frame is hidden (allowed result, counted per screen) - nothing to cover
                    if (!P.ok) {
                      hidden[sc.name] = (hidden[sc.name] ?? 0) + 1;
                      hiddenN++;
                      if (P.w !== 0 || P.h !== 0) { bad++; lines.push(`<span class="bad">  ${tag}: hidden with a size</span>`); }
                      continue;
                    }
                    // own check (independent of the placement's loop): HUD boxes, crosshair, centre band, alerts, view
                    for (const nm of HUD_BOXES) {
                      const b = fo.boxes[nm];
                      if (b.on && P.x < b.x1 + gap && P.x + P.w > b.x0 - gap && P.y < b.y1 + gap && P.y + P.h > b.y0 - gap) {
                        why ||= `overlaps ${nm}`;
                      }
                    }
                    const half = REAR_VIEW.centreKeepShare * sc.w;
                    if (P.x < sc.w / 2 + half && P.x + P.w > sc.w / 2 - half) why ||= 'in the centre band';
                    if (P.x < 0 || P.y < 0 || P.x + P.w > sc.w || P.y + P.h > sc.h * REAR_VIEW.maxBottomShare + EPS) {
                      why ||= 'outside the view / upper half';
                    }
                    // touch targets (whether the HUD fit lists them or not)
                    if (touchOn) {
                      for (const k of ['pause', 'centerTorso', 'fireLeft', 'fireRight', 'service']) {
                        if (circleHits(L[k], P, gap)) why ||= `covers touch ${k}`;
                      }
                      if (circleHits({ x: L.moveLever.x, y: L.moveLever.y, r: L.joystickRadius }, P, gap)) why ||= 'covers the joystick';
                    }
                    if (P.h < REAR_VIEW.hideBelowHeightPx - EPS) why ||= 'below the smallest size';
                    if (P.h < REAR_VIEW.minHeightPx - EPS) small++;
                    if (why) { bad++; if (bad <= 25) lines.push(`<span class="bad">  ${tag}: ${why} [${P.x.toFixed(0)},${P.y.toFixed(0)} ${P.w.toFixed(0)}x${P.h.toFixed(0)}]</span>`); }
                    if (P.h < minH) { minH = P.h; minTag = tag; }
                    const key = `${sc.name} ${level} ${touchOn ? 'touch' : 'mouse'}`;
                    if (ts === 1 && hs === 1 && !mirror && !defense && cockpit === COCKPIT_DATA.layout
                      && ring === COCKPIT_DATA.glass.ring && !summary[key]) {
                      // [C65 QA] side from the real position (the frame's centre), not P.side
                      const real = P.x + P.w / 2 >= sc.w / 2 ? 'right' : 'left';
                      summary[key] = `${P.slot} ${real} at ${P.x.toFixed(0)},${P.y.toFixed(0)}`
                        + ` ${P.w.toFixed(0)}x${P.h.toFixed(0)} px (${((P.h / sc.h) * 100).toFixed(0)} % of h)`;
                      shown.push(key);
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  }
  check(`placement clear of HUD, crosshair, centre, alerts and touch targets (${n} layouts)`, bad === 0, `${bad} bad`);
  info(`smallest frame ${minH.toFixed(0)} px high (${minTag}); below ${REAR_VIEW.minHeightPx} px: ${small} layouts`);
  info(`hidden, no place even at ${REAR_VIEW.hideBelowHeightPx} px: ${hiddenN} of ${n} layouts`
    + `${hiddenN ? ` (${Object.entries(hidden).map(([k, v]) => `${k} ${v}`).join(', ')})` : ''}`);
  info(`slots used: ${Object.entries(slots).map(([k, v]) => `${k} ${v}`).join(', ')}`);
  for (const k of shown) info(`${k}: ${summary[k]}`);
  // the obstacle list really holds the crosshair box and the centre band
  fi.w = 1280; fi.h = 720; fi.hudScale = 1; fi.level = 'full'; fi.touchOn = false; fi.mirror = false; fi.defense = false;
  fi.insetT = fi.insetR = fi.insetB = fi.insetL = 0;
  fitHud(fi, fo);
  const O = rearObstacles(fi, fo);
  let centre = false;
  for (let i = 0; i < O.n; i++) if (O.x0[i] < 640 && O.x1[i] > 640 && O.y0[i] < -1e8) centre = true;
  check('obstacles include the crosshair group and the centre band', fo.boxes.cross.on && centre);
}

async function run() {
  checkDirection();
  checkRefresh();
  checkSetting();
  checkLifecycle();
  checkPlacement();
  lines.push('');
  lines.push(failed ? `<span class="bad">${failed} FAILED</span>` : '<span class="ok">ALL OK</span>');
  out.innerHTML = lines.join('\n');
  window.rearViewTest = { failed };
}

run().catch((err) => {
  lines.push(`<span class="bad">ERROR ${err?.stack ?? err}</span>`);
  out.innerHTML = lines.join('\n');
});
