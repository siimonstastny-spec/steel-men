// STEEL MEN: Crew - dev page: runs the arena without the menu (own WebGLRenderer, default settings and keys from the
// config, texts through the game's i18n in the saved / browser language). Console: window.steelMenCrew.
import * as THREE from 'three';
import { CONTROLS_DEFAULTS, KEYBINDINGS } from '../src/config.js';
import { mountArena } from '../src/game/Arena.js';
import { t } from '../src/i18n/i18n.js';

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
// block C4 loadouts: &weapons=laser,missiles (player arms left,right) &mech=brawler &enemyMechs=lancer,brawler
// block C8: &goal=3 (targets mode: the round ends with a win after 3 kills); aim assist: &controls={"aimAssist":"high"}
function devMatch() {
  const q = new URLSearchParams(location.search);
  const options = {};
  const list = (k) => q.get(k).split(',').map((s) => s.trim()).filter(Boolean);
  if (q.has('enemies')) options.enemies = Number.parseInt(q.get('enemies'), 10);
  if (q.has('difficulty')) options.difficulty = q.get('difficulty');
  if (q.has('arena')) options.arena = q.get('arena');
  if (q.has('weapons')) options.playerWeapons = list('weapons');
  if (q.has('mech')) options.playerMech = q.get('mech');
  if (q.has('enemyMechs')) options.enemyMechs = list('enemyMechs');
  if (q.has('goal')) options.goal = { kills: Number.parseInt(q.get('goal'), 10) };   // block C8: mission goal (kills)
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
      t,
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
