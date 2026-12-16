// STEEL MEN: Crew - entry point. Builds the main menu, creates the renderer from the graphics settings and starts the
// arena (block C1, src/game/Arena.js) through the interface in docs/blocks/_interface.md:
//   mountArena({ container, renderer, settings, keybindings, t, onExit }) -> Promise<{ dispose(), debug }>
// The arena module is loaded on demand: when it is missing or crashes, the menu shows the error and stays usable.
// Console: window.steelMenCrew.
import * as THREE from 'three';
import { GAME_NAME, rtsUrl } from './config.js';
import { getArenaSetup, getControls, getSettings, onSettingsChange, getPilots, getActivePilot, setActivePilot, resetPilot } from './core/Profile.js';
import { ArenaAudio } from './audio/ArenaAudio.js'; // [C5]
import { followGraphics, getRenderSettings, rendererOptions, setRegulationActive } from './core/Graphics.js';
import { t } from './i18n/i18n.js';
import { MainMenu } from './ui/MainMenu.js';
import { FullscreenOffer } from './ui/FullscreenOffer.js';
import { OrientationGuard } from './ui/OrientationGuard.js';
import { resolveKeybindings } from './ui/SettingsKeybindings.js';
import { requestGyroPermission } from './input/GyroSource.js'; // [C3]
import { loadPortraitCatalog } from './portraits/data.js'; // [C87]
import { campaignDebug } from './campaign/debug.js'; // [C91] console helpers for the campaign

const menuEl = document.getElementById('menu');
const arenaEl = document.getElementById('arena');
document.title = GAME_NAME;
loadPortraitCatalog(); // [C87] pilot portraits: start loading at once (never rejects), pilot listeners redraw the cards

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

// ---------------------------------------------------------------- audio (one ArenaAudio for the menu clicks and the arena)

let audio = null;

/** Creates the shared ArenaAudio on first use and unlocks the AudioContext. Call it synchronously inside a click / key press
 *  (a browser starts audio only from a user gesture). Never throws: no audio = null, the game runs silent. */
function ensureAudio() {
  try {
    audio ??= new ArenaAudio({ settings: getSettings() });
    audio.unlock();
  } catch (err) {
    console.error('[crew] audio unavailable', err);
    audio = null;
  }
  return audio;
}

// saving the Settings screen: volumes apply at once
onSettingsChange((s) => audio?.setVolumes(s.audio));

// ---------------------------------------------------------------- arena

let arena = null;       // { dispose, debug } of the running arena
let starting = false;    // the arena is being loaded / mounted
let exitRequested = false;

/** Shows the menu again (the arena is gone): hides the arena layer, releases pointer lock.
 *  [C6] afterArena(result): a mission round pays its reward and opens the hangar, a free round shows home. */
function showMenu(result) {
  setRegulationActive(false);
  arenaEl.hidden = true;
  document.exitPointerLock?.();
  menu.afterArena(result);
  fullscreenOffer.check();
}

/** onExit(result) of the arena (also safe to call twice): dispose it, then back to the menu.
 *  `result` = the round result read by Arena.js before dispose (undefined when the arena gives none) */
function leaveArena(result) {
  if (starting) { exitRequested = true; return; }   // asked before mountArena finished: handled right after it
  if (!arena) return;
  const running = arena;
  arena = null;
  orientationGuard.deactivate();
  try { running.dispose(); } catch (err) { console.error('[crew] arena dispose failed', err); }
  delete window.steelMenCrew.arena;
  showMenu(result);
}

/** onPlay(session) of the menu: session = { arenaMode, arenaOptions, missionId } from the hangar / battle screen,
 *  or null (the saved battle setup is used) */
async function play(session) {
  if (arena || starting) return;
  starting = true;
  exitRequested = false;
  menu.setBusy(true);
  menu.showError('');
  // Everything that needs a user gesture happens here, synchronously inside the click on Start (before any await):
  const sharedAudio = ensureAudio();           // [C5] unlock the AudioContext
  orientationGuard.lockLandscape();            // fullscreen + orientation lock on touch devices, failures ignored
  requestGyroPermission().catch(() => {});     // [C3] iOS asks only from a user gesture; no sensor / denied = gyro does nothing
  const setup = getArenaSetup();               // the saved battle setup { mode, enemies, difficulty }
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
      settings: {
        ...getSettings(), controls: getControls(),                // the whole settings object; controls complete and clamped
        arenaMode: session?.arenaMode ?? setup.mode,              // mode id from balance.modes ('duel', 'defense', 'hunter', 'practice' …)
        arenaOptions: session?.arenaOptions ?? { enemies: setup.enemies, difficulty: setup.difficulty },   // [C6] + loadout
      },
      keybindings: resolveKeybindings(),                          // { action: string[] }
      audio: sharedAudio,                                         // [C5] shared instance (null = the arena makes its own / plays silent)
      net: session?.net ?? null,                                  // [C7] network match from the Network game screen (no mission)
      t,
      onExit: (result) => leaveArena(result),                     // [C6] round result for the mission reward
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
    menu.afterArena(undefined, { failed: true });   // [C6] returns a mission's entry cost, shows home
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

// menu sounds: the first click anywhere in the menu creates the shared audio and unlocks it; button clicks play the UI click
menuEl.addEventListener('click', (e) => {
  const a = ensureAudio();
  if (a && e.target.closest?.('button:not(:disabled)')) a.playUi('click');
});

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
  pilots: { getPilots, getActivePilot, setActivePilot, resetPilot },   // [C14]
  campaign: campaignDebug,   // [C91] complete(id, { choice }), reset() … (src/campaign/debug.js)
  rtsUrl,
  stop() { stopFollowing?.(); },
};
