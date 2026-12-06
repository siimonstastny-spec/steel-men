// STEEL MEN: Crew - dev page for block C2M: shows the model library without the arena (own renderer, orbit camera).
//   dev/models.html            mechs of every type in both team colours (walk / twist / arm demo, damage test),
//                              all map object models in a grid, the obstacles of an arena fitted by MapObjectModels
//   ?view=mechs|map|arena      first view. Console: window.steelMenCrew.models = { library, mapModels, ... }
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { MODEL_DEV } from '../src/config.js';
import { ModelLibrary } from '../src/view/assets/ModelLibrary.js';
import { MapObjectModels } from '../src/view/assets/MapObjectModels.js';

const canvas = document.getElementById('view');
const bar = document.getElementById('bar');
const info = document.getElementById('info');

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, MODEL_DEV.maxPixelRatio));
const scene = new THREE.Scene();
scene.background = new THREE.Color(MODEL_DEV.background);
const camera = new THREE.PerspectiveCamera(MODEL_DEV.fovDeg, 1, MODEL_DEV.near, MODEL_DEV.far);
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.minDistance = MODEL_DEV.orbitMinDistance;
controls.maxDistance = MODEL_DEV.orbitMaxDistance;

scene.add(new THREE.HemisphereLight(MODEL_DEV.hemiSky, MODEL_DEV.hemiGround, MODEL_DEV.hemiIntensity));
const sun = new THREE.DirectionalLight(MODEL_DEV.sunColor, MODEL_DEV.sunIntensity);
sun.position.set(MODEL_DEV.sunDir.x, MODEL_DEV.sunDir.y, MODEL_DEV.sunDir.z).multiplyScalar(MODEL_DEV.far / 10);
scene.add(sun);
const ground = new THREE.Mesh(new THREE.PlaneGeometry(MODEL_DEV.far, MODEL_DEV.far), new THREE.MeshStandardMaterial({ color: MODEL_DEV.groundColor }));
ground.rotation.x = -Math.PI / 2;
scene.add(ground);

function resize() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
resize();

// ---- views ----------------------------------------------------------------------------------------------------------
const views = { mechs: new THREE.Group(), map: new THREE.Group(), arena: new THREE.Group() };
for (const group of Object.values(views)) { group.visible = false; scene.add(group); }
const buttons = {};
let currentView = null;
const state = { walking: true, damaged: false, wire: true };
const demoMechs = [];      // { model, phase }
const wireBoxes = [];
const infoText = { mechs: '', map: '', arena: '' };

function addButton(label, onClick) {
  const b = document.createElement('button');
  b.textContent = label;
  b.addEventListener('click', onClick);
  bar.appendChild(b);
  return b;
}

function setView(name) {
  currentView = name;
  for (const [key, group] of Object.entries(views)) group.visible = key === name;
  for (const [key, b] of Object.entries(buttons)) b.classList.toggle('on', key === name);
  camera.position.set(0, MODEL_DEV.viewHeight[name], MODEL_DEV.viewDistance[name]);
  controls.target.set(0, MODEL_DEV.viewTargetY[name], 0);
  controls.update();
  info.textContent = infoText[name] || '';
}

function fmt(v, digits = 2) { return Number(v).toFixed(digits); }

// ---- build ----------------------------------------------------------------------------------------------------------
function buildMechs(library) {
  const ids = library.mechTypeIds().filter((id) => library.hasMech(id));
  const lines = [];
  ids.forEach((id, col) => {
    MODEL_DEV.teamColors.forEach((color, row) => {
      const model = library.createMech(id, color);
      if (!model) return;
      model.root.position.set((col - (ids.length - 1) / 2) * MODEL_DEV.mechSpacing, 0, row * MODEL_DEV.mechRowSpacing);
      views.mechs.add(model.root);
      demoMechs.push({ model, phase: col + row * 0.5 });
    });
    const i = library.getMechType(id).info;
    lines.push(`${id}: height ${fmt(i.height)} m, width ${fmt(i.width)}, depth ${fmt(i.depth)}, hip ${fmt(i.hipY)}, torso pivot ${fmt(i.torsoPivotY)}, `
      + `shoulder ${fmt(i.shoulderY)} (x ±${fmt(i.shoulderX)}), arm ${fmt(i.armLength)}, scale ${fmt(i.scale, 4)} m/unit`);
  });
  const failed = [...library.failed].filter((k) => k.startsWith('mech:'));
  if (failed.length) lines.push(`FAILED: ${failed.join(', ')}`);
  infoText.mechs = lines.length ? lines.join('\n') : 'no mech type loaded';
}

function buildMapGrid(library) {
  const list = library.mapModelList;
  const lines = [];
  const base = new THREE.Matrix4();
  const origin = new THREE.Matrix4();
  list.forEach((model, i) => {
    const column = i % MODEL_DEV.mapGridColumns;
    const row = Math.floor(i / MODEL_DEV.mapGridColumns);
    const holder = new THREE.Group();
    holder.position.set((column - (MODEL_DEV.mapGridColumns - 1) / 2) * MODEL_DEV.mapGridSpacing, 0, row * MODEL_DEV.mapGridSpacing);
    const extent = Math.max(model.size.x, model.size.y, model.size.z);
    const k = MODEL_DEV.mapGridCellSize > 0 ? MODEL_DEV.mapGridCellSize / extent : 1;
    base.makeScale(k, k, k);
    origin.makeTranslation(-model.centre.x, -model.minY, -model.centre.z);
    base.multiply(origin);
    for (const part of model.parts) {
      const mesh = new THREE.Mesh(part.geometry, part.material);
      mesh.matrixAutoUpdate = false;
      mesh.matrix.multiplyMatrices(base, part.matrix);
      holder.add(mesh);
    }
    views.map.add(holder);
    lines.push(`[${column},${row}] ${model.id} (${model.file}) ${fmt(model.size.x, 1)} x ${fmt(model.size.y, 1)} x ${fmt(model.size.z, 1)} units`
      + (MODEL_DEV.mapGridCellSize > 0 ? `, shown x${fmt(k)}` : ''));
  });
  infoText.map = lines.join('\n') || 'no map model loaded';
}

async function buildArena(library, mapModels) {
  let arena;
  try {
    const response = await fetch(new URL(`../${MODEL_DEV.arenaPath}`, import.meta.url));
    arena = await response.json();
  } catch (err) {
    infoText.arena = `cannot read ${MODEL_DEV.arenaPath}: ${err?.message || err}`;
    return;
  }
  const built = mapModels.build(arena.obstacles, { parent: views.arena });
  if (!built) { infoText.arena = 'no map model loaded'; return; }
  const edges = new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1));
  const wireMaterial = new THREE.LineBasicMaterial({ color: MODEL_DEV.arenaFitBoxColor });
  const lines = [`${arena.id}: ${arena.obstacles.length} obstacles (yellow = the collision box of the simulation)`];
  arena.obstacles.forEach((o, i) => {
    const box = new THREE.LineSegments(edges, wireMaterial);
    box.scale.set(o.w, o.h, o.d);
    box.position.set(o.x, o.h / 2, o.z);
    views.arena.add(box);
    wireBoxes.push(box);
    const p = built.placements[i];
    lines.push(`#${i} ${o.w}x${o.d}x${o.h} -> ${p.modelId} scale ${fmt(p.scale.x)} / ${fmt(p.scale.y)} / ${fmt(p.scale.z)} turn ${fmt(p.rotationY * 180 / Math.PI, 0)}° cost ${fmt(p.cost)}`);
  });
  const ps = arena.playerStart;
  const reference = ps ? library.createMech(library.mechTypeIds()[0], MODEL_DEV.teamColors[0]) : null;
  if (reference) {
    reference.root.position.set(ps.x, 0, ps.z);
    views.arena.add(reference.root);
    lines.push(`reference mech (${fmt(reference.info.height)} m) stands at the player start`);
  }
  const size = arena.size;
  if (size) views.arena.add(new THREE.GridHelper(size, size / 10));
  infoText.arena = lines.join('\n');
  window.steelMenCrew.models.arenaBuilt = built;
}

// ---- demo animation -------------------------------------------------------------------------------------------------
function animate(t) {
  for (const m of demoMechs) {
    const walk = state.walking ? Math.sin(t * MODEL_DEV.walkSpeed * Math.PI * 2 + m.phase) * MODEL_DEV.swingRad : 0;
    const twist = state.walking ? Math.sin(t * 0.6 + m.phase) * MODEL_DEV.twistRad : 0;
    const raise = state.walking ? MODEL_DEV.armRaiseRad * (0.5 + 0.5 * Math.sin(t * 0.8 + m.phase)) : 0;
    m.model.setPose(0, twist, raise, walk);
  }
}

function toggleDamage() {
  state.damaged = !state.damaged;
  for (const m of demoMechs) {
    m.model.setDamage('armL', state.damaged ? 1 : 0);
    m.model.setDamage('legR', state.damaged ? 0.6 : 0);
    m.model.setFlash('torso', state.damaged ? 0.7 : 0);
    m.model.setPartVisible('armR', !state.damaged);
  }
}

// ---- start ----------------------------------------------------------------------------------------------------------
window.steelMenCrew = { ...(window.steelMenCrew || {}), renderer, models: { library: null, mapModels: null } };

async function start() {
  const library = new ModelLibrary();
  const mapModels = new MapObjectModels(library, { seed: 'dev' });
  window.steelMenCrew.models.library = library;
  window.steelMenCrew.models.mapModels = mapModels;

  buttons.mechs = addButton('Mechs', () => setView('mechs'));
  buttons.map = addButton('Map objects', () => setView('map'));
  buttons.arena = addButton('Arena fit', () => setView('arena'));
  const walkButton = addButton('Walk: on', () => {
    state.walking = !state.walking;
    walkButton.textContent = state.walking ? 'Walk: on' : 'Walk: off';
  });
  addButton('Damage test', toggleDamage);
  const wireButton = addButton('Boxes: on', () => {
    state.wire = !state.wire;
    wireButton.textContent = state.wire ? 'Boxes: on' : 'Boxes: off';
    for (const box of wireBoxes) box.visible = state.wire;
  });

  const startView = new URLSearchParams(location.search).get('view');
  setView(views[startView] ? startView : 'mechs');
  info.textContent = 'loading models…';

  const t0 = performance.now();
  await Promise.all([library.loadMechs(), library.loadMapObjects()]);
  buildMechs(library);
  buildMapGrid(library);
  await buildArena(library, mapModels);
  infoText.mechs += `\nloaded in ${fmt((performance.now() - t0) / 1000, 1)} s${library.simple ? ' (simple materials)' : ''}`;
  setView(currentView);
}

function frame(now) {
  requestAnimationFrame(frame);
  animate(now / 1000);
  controls.update();
  renderer.render(scene, camera);
}
requestAnimationFrame(frame);
start().catch((err) => {
  console.error(err);
  info.textContent = `failed: ${err?.message || err}`;
});
