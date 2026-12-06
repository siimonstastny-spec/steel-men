// STEEL MEN: Crew - the test arena (block C1): ties the simulation (src/sim), the action layer (src/input) and the
// view (src/view) together. Entry point for main.js (interface: docs/blocks/_interface.md):
//
//   mountArena({ container, renderer, settings, keybindings, t, onExit }) -> Promise<{ dispose(), debug }>
//
// Loop: requestAnimationFrame (graphics FPS cap via the main FrameGate) with a fixed-step accumulator. Per drawn frame:
// input -> local aim prediction -> 0..n simulation ticks (one command each) -> events to view / HUD -> draw with
// interpolation. Pause stops the simulation (Esc, the touch pause button, losing pointer lock, hidden tab).

import {
  ARENA_SIM, MECH_SHAPE, TARGET_SHAPES, ARENA_VIEW, ARENA_FX, COCKPIT_FRAME, COCKPIT_CONSOLE, CONTROL_LAYOUT,
  ARENA_INPUT, ARENA_HUD, CONTROLS_DEFAULTS, KEYBINDINGS,
} from '../config.js';
import { frameGate, setRegulationActive, effectScale } from '../core/Graphics.js';
import { ArenaSim, PHASE } from '../sim/ArenaSim.js';
import { createCommand } from '../sim/player.js';
import { DEG_TO_RAD, angleDiff } from '../sim/math.js';
import { InputManager } from '../input/InputManager.js';
import { ArenaView } from '../view/ArenaView.js';
import { Hud } from '../view/Hud.js';
import { TouchControlsView } from '../view/TouchControlsView.js';
import { ARENA_CSS } from '../view/arenaStyles.js';
import { PlayerController } from './PlayerController.js';
import { PauseOverlay } from './PauseOverlay.js';

const BALANCE_URL = new URL('../../data/balance.json', import.meta.url);

/** A fresh seed per round (outside the simulation, which never touches crypto / Math.random) */
function newSeed() {
  if (globalThis.crypto?.getRandomValues) return globalThis.crypto.getRandomValues(new Uint32Array(1))[0];
  return ARENA_SIM.startSeed;
}

async function loadBalance() {
  const res = await fetch(BALANCE_URL);
  if (!res.ok) throw new Error(`arena: cannot load ${BALANCE_URL} (${res.status})`);
  return res.json();
}

function mergeControls(saved) {
  const c = { ...CONTROLS_DEFAULTS };
  if (saved) for (const k of Object.keys(CONTROLS_DEFAULTS)) if (saved[k] !== undefined) c[k] = saved[k];
  return c;
}

/**
 * @param {{ container: HTMLElement, renderer: import('three').WebGLRenderer, settings: object,
 *           keybindings: object, t: (key: string, params?: object) => string, onExit: () => void }} opts
 */
export async function mountArena({ container, renderer, settings, keybindings, t, onExit }) {
  const balance = await loadBalance();
  const controls = mergeControls(settings?.controls);
  const binds = keybindings || KEYBINDINGS;
  const tr = typeof t === 'function' ? t : (k) => k;

  const sim = new ArenaSim({
    balance, rules: { sim: ARENA_SIM, mech: MECH_SHAPE, targets: TARGET_SHAPES }, seed: newSeed(),
  });

  // DOM: root > [style, input layer, hud, touch outlines, overlay]
  const root = document.createElement('div');
  root.className = 'smc-arena';
  const style = document.createElement('style');
  style.textContent = ARENA_CSS;
  root.appendChild(style);
  const inputLayer = document.createElement('div');
  inputLayer.className = 'smc-input';
  root.appendChild(inputLayer);
  container.appendChild(root);

  let paused = false;
  let disposed = false;
  let lockLostAt = -Infinity;
  const cmd = createCommand();
  const hudAim = { twist: 0, markerX: 0, markerY: 0, showHint: false };
  const levers = { moveY: 0, turnX: 0, aimX: 0, aimY: 0, fireLeft: false, fireRight: false, center: false };
  let acc = 0;
  let raf = 0;
  let needsDraw = true;
  let roundOverShown = false;

  const controller = new PlayerController(sim.world.mech, ARENA_INPUT.maxAimLeadDeg * DEG_TO_RAD);
  controller.reset(sim.player);
  let input = null;
  let view = null;
  let hud = null;
  let touchView = null;
  let overlay = null;
  try {
    input = new InputManager({
      element: inputLayer, keybindings: binds, controls, inputCfg: ARENA_INPUT, layoutCfg: CONTROL_LAYOUT,
      onPointerLockLost: () => {
        if (paused || sim.phase !== PHASE.PLAYING) return;
        lockLostAt = performance.now();
        pause();
      },
      onTouchActive: () => { touchView?.setVisible(true); },
    });
    view = new ArenaView({
      renderer, sim, controls, layout: input.layout, effectScale: effectScale(),
      cfg: { view: ARENA_VIEW, fx: ARENA_FX, frame: COCKPIT_FRAME, console: COCKPIT_CONSOLE, mech: MECH_SHAPE },
    });
    hud = new Hud(root, tr, sim, ARENA_HUD);
    touchView = new TouchControlsView(root, input.touch.view, input.layout, tr);
    touchView.setVisible(input.touchActive);
    overlay = new PauseOverlay(root, tr, {
      onResume: () => resume(),
      onRestart: () => restart(),
      onExit: () => { if (!disposed) onExit?.(); },
    });
    root.classList.toggle('smc-mirror', controls.leftHanded === true);   // HUD panel moves away from the mirrored buttons
    resize();
  } catch (err) {
    // a half-built arena must not leave listeners (window / document) or layers behind
    for (const part of [overlay, touchView, hud, view, input]) {
      try { part?.dispose(); } catch (e) { console.error('[crew] arena cleanup failed', e); }
    }
    root.remove();
    throw err;
  }

  // ---------------------------------------------------------------- size
  function resize() {
    const w = Math.max(1, container.clientWidth);
    const h = Math.max(1, container.clientHeight);
    renderer.setSize(w, h, false);
    root.classList.toggle('smc-narrow', w < ARENA_HUD.narrowWidthPx);
    input.resize(w, h);
    view.resize(w, h);
    touchView.resize();
    needsDraw = true;
  }
  window.addEventListener('resize', resize);
  window.addEventListener('orientationchange', resize);

  // ---------------------------------------------------------------- pause / round
  function pause() {
    if (paused || disposed) return;
    paused = true;
    input.setEnabled(false);
    input.exitPointerLock();
    setRegulationActive(false);
    overlay.showPause();
    needsDraw = true;
  }

  function resume() {
    if (!paused || disposed || sim.phase !== PHASE.PLAYING) return;
    paused = false;
    overlay.hide();
    input.setEnabled(true);
    input.requestPointerLock();   // called from a click / key handler: allowed as a user gesture (may still be refused)
    frameGate.reset();
    acc = 0;
  }

  function restart() {
    if (disposed) return;
    sim.reset(newSeed());
    controller.reset(sim.player);
    view.reset();
    hud.reset();
    overlay.hide();
    roundOverShown = false;
    paused = false;
    input.setEnabled(true);
    input.requestPointerLock();
    frameGate.reset();
    acc = 0;
  }

  function showRoundOver() {
    roundOverShown = true;
    input.setEnabled(false);
    input.exitPointerLock();
    setRegulationActive(false);
    overlay.showRoundOver(sim);
  }

  function onVisibility() { if (document.hidden && sim.phase === PHASE.PLAYING) pause(); }
  document.addEventListener('visibilitychange', onVisibility);

  // ---------------------------------------------------------------- loop
  function processEvents() {
    const ev = sim.events;
    for (let i = 0; i < ev.count; i++) {
      const e = ev.list[i];
      view.onEvent(e);
      hud.onEvent(e);
    }
  }

  function frame(now) {
    raf = requestAnimationFrame(frame);
    if (!frameGate.shouldRender(now)) return;
    const dt = Math.min(frameGate.dt, ARENA_SIM.maxFrameSeconds);
    input.update(dt);
    const a = input.actions;

    if (a.pause && sim.phase === PHASE.PLAYING && now - lockLostAt > ARENA_INPUT.pauseDebounceMs) {
      if (!paused) pause();
      // PC: Esc in the pause only focuses Continue - resuming needs a click (pointer lock wants a user activation)
      else if (input.pauseFromKeyboard) overlay.focusDefault();
      else resume();   // touch / gamepad pause button
    }

    const running = !paused && sim.phase === PHASE.PLAYING;
    if (running) {
      setRegulationActive(true);
      const prevYaw = controller.torsoYaw;
      const prevPitch = controller.pitch;
      acc += dt;
      controller.predictLegs(sim.player, a, acc);
      controller.update(dt, a);
      let ticks = 0;
      while (acc >= sim.dt && ticks < ARENA_SIM.maxTicksPerFrame) {
        controller.fillCommand(cmd, a, input.fireLeftForTick(), input.fireRightForTick());
        sim.step(cmd);
        input.consumeTick();
        processEvents();
        acc -= sim.dt;
        ticks++;
      }
      if (ticks >= ARENA_SIM.maxTicksPerFrame) acc = 0;
      controller.predictLegs(sim.player, a, acc);   // legs at the present again, after the ticks
      if (sim.phase !== PHASE.PLAYING && !roundOverShown) showRoundOver();

      // console levers follow the input (weapon stick = torso motion as a share of the max rate)
      const m = sim.world.mech;
      levers.moveY = a.moveY;
      levers.turnX = a.turnX;
      levers.aimX = dt > 0 ? -angleDiff(prevYaw, controller.torsoYaw) / (m.twistRate * dt) : 0;
      levers.aimY = dt > 0 ? (controller.pitch - prevPitch) / (m.pitchRate * dt) : 0;
      levers.fireLeft = a.fireLeft;
      levers.fireRight = a.fireRight;
      levers.center = input.touch.view.center;

      hudAim.twist = controller.twist;
      view.aimMarker(controller, hudAim);
      hudAim.showHint = !input.touchActive && !input.gamepadActive() && !input.isPointerLocked();
      view.render(dt, acc / sim.dt, controller, levers);
      hud.update(dt, hudAim);
      needsDraw = false;
    } else if (needsDraw) {
      hudAim.showHint = false;
      hud.update(0, hudAim);
      view.draw();
      needsDraw = false;
    }
    touchView.update();
    input.endFrame();
  }

  input.requestPointerLock();   // works only if mounting followed a click (Play button); otherwise the hint asks for one
  frameGate.reset();
  raf = requestAnimationFrame(frame);

  function dispose() {
    if (disposed) return;
    disposed = true;
    cancelAnimationFrame(raf);
    window.removeEventListener('resize', resize);
    window.removeEventListener('orientationchange', resize);
    document.removeEventListener('visibilitychange', onVisibility);
    setRegulationActive(false);
    input.dispose();
    overlay.dispose();
    touchView.dispose();
    hud.dispose();
    view.dispose();
    root.remove();
  }

  return {
    dispose,
    /** Pauses the game and shows the pause overlay (main.js: phone turned to portrait); repeated calls do nothing */
    pause: () => { if (sim.phase === PHASE.PLAYING) pause(); },
    debug: {
      sim, view, input, controller, controls,
      pause, resume, restart,
      get paused() { return paused; },
      fps: () => (frameGate.dt > 0 ? 1 / frameGate.dt : 0),
    },
  };
}
