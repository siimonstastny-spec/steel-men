// STEEL MEN: Crew - dev page: runs the arena without the menu (own WebGLRenderer, default settings and keys from the
// config, t() returns the key). For checking block C1 before it is wired into main.js. Console: window.steelMenCrew.
import * as THREE from 'three';
import { CONTROLS_DEFAULTS, KEYBINDINGS } from '../src/config.js';
import { mountArena } from '../src/game/Arena.js';

const DEV_MAX_PIXEL_RATIO = 2;
const canvas = document.getElementById('view');
const container = document.getElementById('arena');
const msg = document.getElementById('msg');

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, DEV_MAX_PIXEL_RATIO));
renderer.setSize(window.innerWidth, window.innerHeight, false);

// ?controls={"leftHanded":true,"touchScale":1.2} overrides controls for quick tests
function devControls() {
  const q = new URLSearchParams(location.search).get('controls');
  if (!q) return { ...CONTROLS_DEFAULTS };
  try { return { ...CONTROLS_DEFAULTS, ...JSON.parse(q) }; } catch { return { ...CONTROLS_DEFAULTS }; }
}

// ?mode=duel&enemies=3&difficulty=hard&arena=duel -> settings.arenaMode / settings.arenaOptions (block C2)
function devMatch() {
  const q = new URLSearchParams(location.search);
  const options = {};
  if (q.has('enemies')) options.enemies = Number.parseInt(q.get('enemies'), 10);
  if (q.has('difficulty')) options.difficulty = q.get('difficulty');
  if (q.has('arena')) options.arena = q.get('arena');
  return { arenaMode: q.get('mode') || undefined, arenaOptions: options };
}

function showMessage(text, buttonText, onClick) {
  msg.textContent = '';
  const p = document.createElement('div');
  p.textContent = text;
  msg.appendChild(p);
  if (buttonText) {
    const b = document.createElement('button');
    b.textContent = buttonText;
    b.addEventListener('click', onClick);
    msg.appendChild(b);
  }
  msg.style.display = 'flex';
}

let arena = null;
async function start() {
  msg.style.display = 'none';
  try {
    arena = await mountArena({
      container,
      renderer,
      settings: { controls: devControls(), ...devMatch() },
      keybindings: KEYBINDINGS,
      t: (key) => key,
      onExit: () => {
        arena?.dispose();
        arena = null;
        window.steelMenCrew.arena = null;
        showMessage('onExit()', 'start again', start);
      },
    });
    window.steelMenCrew = { arena: arena.debug, renderer };
  } catch (err) {
    console.error(err);
    showMessage(`arena failed: ${err?.message || err}`, 'retry', start);
  }
}
window.steelMenCrew = { arena: null, renderer };
start();
