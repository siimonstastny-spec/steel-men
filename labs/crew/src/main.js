// STEEL MEN: Crew - entry point. Builds the main menu, creates the renderer from the graphics settings and starts the
// arena (block C1, src/game/Arena.js) through the interface in docs/blocks/_interface.md:
//   mountArena({ container, renderer, settings, keybindings, t, onExit }) -> Promise<{ dispose(), debug }>
// The arena module is loaded on demand: when it is missing or crashes, the menu shows the error and stays usable.
// Console: window.steelMenCrew.
import * as THREE from 'three';
import { GAME_NAME, rtsUrl } from './config.js';
import { getControls, getSettings } from './core/Profile.js';
import { followGraphics, getRenderSettings, rendererOptions, setRegulationActive } from './core/Graphics.js';
import { t } from './i18n/i18n.js';
import { MainMenu } from './ui/MainMenu.js';
import { FullscreenOffer } from './ui/FullscreenOffer.js';
import { OrientationGuard } from './ui/OrientationGuard.js';
import { resolveKeybindings } from './ui/SettingsKeybindings.js';

const menuEl = document.getElementById('menu');
const arenaEl = document.getElementById('arena');
document.title = GAME_NAME;

// ---------------------------------------------------------------- renderer (created on the first Play, then reused)

let renderer = null;
let stopFollowing = null;

function ensureRenderer() {
  if (renderer) return renderer;
  renderer = new THREE.WebGLRenderer(rendererOptions());
  const canvas = renderer.domElement;
  canvas.style.display = 'block';
  canvas.style.touchAction = 'none';
  arenaEl.appendChild(canvas);
  stopFollowing = followGraphics(renderer, arenaEl); // size follows the container, the window and the graphics settings
  return renderer;
}

// ---------------------------------------------------------------- arena

let arena = null;        // { dispose, debug } of the running arena
let starting = false;    // the arena is being loaded / mounted
let exitRequested = false;

/** Shows the menu again (the arena is gone): hides the arena layer, releases pointer lock */
function showMenu() {
  setRegulationActive(false);
  arenaEl.hidden = true;
  document.exitPointerLock?.();
  menu.show('home');
  fullscreenOffer.check();
}

/** onExit of the arena (also safe to call twice): dispose it, then back to the menu */
function leaveArena() {
  if (starting) { exitRequested = true; return; }   // asked before mountArena finished: handled right after it
  if (!arena) return;
  const running = arena;
  arena = null;
  orientationGuard.deactivate();
  try { running.dispose(); } catch (err) { console.error('[crew] arena dispose failed', err); }
  delete window.steelMenCrew.arena;
  showMenu();
}

async function play() {
  if (arena || starting) return;
  starting = true;
  exitRequested = false;
  menu.setBusy(true);
  menu.showError('');
  orientationGuard.lockLandscape();   // inside the click (user gesture): fullscreen + orientation lock on touch devices, failures ignored
  try {
    const { mountArena } = await import('./game/Arena.js');
    arenaEl.hidden = false;           // visible BEFORE the renderer is sized: a hidden element measures 0 x 0
    ensureRenderer();
    menu.show(false);
    window.dispatchEvent(new Event('resize'));   // followGraphics (and the arena) re-measure after every show
    setRegulationActive(true);
    const result = await mountArena({
      container: arenaEl,
      renderer,
      settings: { ...getSettings(), controls: getControls() },   // the whole settings object; controls complete and clamped
      keybindings: resolveKeybindings(),                          // { action: string[] }
      t,
      onExit: leaveArena,
    });
    arena = result;
    window.steelMenCrew.arena = result.debug;
    orientationGuard.activate();   // portrait on a touch device: overlay + pauseArena() (also when it is portrait already)
  } catch (err) {
    orientationGuard.deactivate();
    console.error('[crew] arena failed to start', err);
    for (const child of [...arenaEl.children]) if (child !== renderer?.domElement) child.remove();   // layers a half-mounted arena left behind
    arenaEl.hidden = true;
    setRegulationActive(false);
    menu.show('home');
    menu.showError(t('menu.error.arena', { error: err?.message ?? String(err) }));
  } finally {
    starting = false;
    menu.setBusy(false);
  }
  if (exitRequested) { exitRequested = false; leaveArena(); }
}

// ---------------------------------------------------------------- menu

const menu = new MainMenu(menuEl, {
  onPlay: play,
  onExitToRts: () => { window.location.href = rtsUrl(); },
});

/** The phone turned to portrait while the arena runs: pause it (arena.pause(), docs/blocks/_interface.md); the overlay covers it */
function pauseArena() {
  try { arena?.pause?.(); } catch (err) { console.error('[crew] arena pause failed', err); }
}

// touch devices: landscape lock on Play, "rotate your phone" overlay as the fallback (menu is not guarded)
const orientationGuard = new OrientationGuard({ onPortrait: pauseArena });

// one-time "turn on full screen" offer (small windows / phones), only while the menu is open
const fullscreenOffer = new FullscreenOffer({ canShow: () => !menuEl.hidden });

menu.show('home');
fullscreenOffer.check();

// ---------------------------------------------------------------- console

window.steelMenCrew = {
  game: { menu, get arena() { return arena; }, get renderer() { return renderer; } },
  get settings() { return getSettings(); },
  get graphics() { return getRenderSettings(); },
  keybindings: resolveKeybindings,
  rtsUrl,
  stop() { stopFollowing?.(); },
};
