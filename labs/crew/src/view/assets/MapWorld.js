// STEEL MEN: Crew - the look of a big map (block C28): planet light / sky / fog, procedural ground, the static buildings
// (arena pieces, edge, backdrop) and the static sun shadows. ArenaView creates it for an arena whose data has a `planet`
// and pieces / ground (data/arenas/<id>.json); other arenas keep the grey-box look. Visual only: the simulation reads
// the same arena file's `obstacles` and knows nothing of this.
//
//   const data = await loadMapData('district7');      // { arena, catalog } or null (no big-map data)
//   const world = new MapWorld({ scene, renderer, data, library, lights: { hemi, sun },
//     onGround: () => ..., onPieces: (info) => ... });  // the ground at once, the buildings when their GLBs loaded
//   world.dispose();                                    // also gives the renderer its shadow settings back
//
// Shadows: only the sun, only buildings and ground (GRAPHICS.map.shadows + advanced.shadows), drawn ONCE into the
// shadow map after the build (renderer.shadowMap.autoUpdate = false while the map lives): nothing that casts moves.
import * as THREE from 'three';
import { MAP_GROUND, MAP_PATHS, MAP_PLANETS, MAP_ROCKS, MAP_SETTINGS, MAP_SIDES, MAP_SKY, MAP_TEST, MAP_WORLD, MODEL_ROOT_URL } from '../../config.js';
import { getRenderSettings, mapGraphics, mapShadowsOn, onGraphicsChange } from '../../core/Graphics.js';
import { MapGround } from '../MapGround.js';
import { MapSky } from '../MapSky.js';
import { BunkerShell } from './BunkerShell.js';
import { MapAtlasMaterials } from './MapAtlasMaterials.js';
import { MapPieceWorld, edgePlacements, piecesToLoad } from './MapPieceWorld.js';
import { MapRocks } from './MapRocks.js';
import { checkObstacles, resolveMapEnvironment, validateMapCultures } from './mapLayout.js';
import { resolveMapSides } from './mapSides.js';   // [C129] faction sides

const _corner = new THREE.Vector3();

async function fetchJson(path, rootUrl) {
  const res = await fetch(new URL(path, rootUrl));
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return res.json();
}

/**
 * Arena data + piece catalog of a big map, or null when the arena has no big-map data (no planet, or neither pieces
 * nor ground). Rejects when a file cannot be read.
 */
export async function loadMapData(arenaId, rootUrl = MODEL_ROOT_URL) {
  const arena = await fetchJson(`${MAP_PATHS.arenaDir}${arenaId}.json`, rootUrl);
  if (!arena.planet || (!arena.pieces && !arena.ground)) return null;
  const catalog = await fetchJson(MAP_PATHS.pieces, rootUrl);
  return { arena, catalog };
}

/**
 * Planet / district rule and obstacles-vs-pieces check of a big map; errors (empty = ok). [C129] A map with faction
 * sides has no districts: its cultures follow the factions (resolveMapSides reports its own errors; dev/map-test.html
 * checks every faction pair with validateMapSides).
 */
export function checkMapData({ arena, catalog }) {
  return [...(arena.sides ? [] : validateMapCultures(arena, catalog, MAP_PLANETS)), ...checkObstacles(arena, catalog, MAP_TEST.obstacleTolerance),
    ...resolveMapEnvironment(MAP_PLANETS, MAP_SETTINGS, arena).errors];   // [C52] unknown setting
}

export class MapWorld {
  /**
   * @param {object} opts
   * @param {THREE.Scene} opts.scene
   * @param {THREE.WebGLRenderer} opts.renderer
   * @param {{ arena: object, catalog: object }} opts.data   loadMapData result
   * @param {import('./ModelLibrary.js').ModelLibrary} opts.library  loads the GLB pieces (shared, disposed by its owner)
   * @param {{ hemi: THREE.HemisphereLight, sun: THREE.DirectionalLight }} opts.lights  the view's lights (retuned)
   * @param {() => void} [opts.onGround]       the ground is in the scene (hide the old ground)
   * @param {(info: { edge: boolean, stats: object }) => void} [opts.onPieces]  the buildings are in the scene
   * @param {{ factions: (string|null)[] | null, team: number } | null} [opts.sides]  [C129] a map with faction sides:
   *   the factions of team 0 / 1 (null = the arena's defaults) and the local player's team (sky / light)
   */
  constructor({ scene, renderer, data, library, lights, onGround = null, onPieces = null, sides = null }) {
    this.disposed = false;
    this.scene = scene;
    this.renderer = renderer;
    this.sun = lights.sun;
    this.ground = null;
    this.pieces = null;
    this.shadowKey = '';
    this.savedShadowMap = null;
    let { arena } = data;
    const { catalog } = data;
    this.half = arena.size / 2;
    // [C53] underground (arena `ceiling`): no sun, so no sun shadows whatever the graphics settings say
    this.underground = Number.isFinite(arena.ceiling) && arena.ceiling > 0;
    // [C53 review] and the sun out of the shaders altogether (intensity 0 would still be computed per fragment);
    // dispose() turns it back on for the next map
    if (this.underground) this.sun.visible = false;
    // [C53] a bunker's rock walls + ceiling (BunkerShell) replace all grey boxes once the pieces are in
    const shelled = this.underground || !!arena.grid;
    for (const e of checkMapData(data)) console.error(`[map] ${e}`);
    // [C52] look of the planet, overridden by the arena's optional setting (MAP_SETTINGS, e.g. the asteroid)
    let planet;
    this.sides = null;
    if (arena.sides) {
      // [C129] each half of the map in the cultures of its team's faction: the slots get models, the ground both
      // palettes, sky / light the player's team's planet. The collision (arena.obstacles) is the same for every faction.
      const r = resolveMapSides({ arena, catalog, planets: MAP_PLANETS, settings: MAP_SETTINGS,
        factions: sides?.factions ?? null, team: sides?.team ?? 0, cfg: MAP_SIDES });
      for (const e of r.errors) console.error(`[map] ${e}`);
      for (const w of r.warnings) console.warn(`[map] ${w}`);
      arena = r.arena;
      planet = r.env;
      this.sides = r.sides;   // { factions, planets, cultures } (debugging: window.steelMenCrew.arena.view.mapWorld.sides)
    } else {
      planet = resolveMapEnvironment(MAP_PLANETS, MAP_SETTINGS, arena);
    }
    this.#applyLook(scene, lights, planet.look);

    const graphics = mapGraphics();
    // [C28b] sky dome of the planet (instead of the flat background colour); [C52] space sky: stars + planet disc
    this.sky = null;
    if (planet.sky) {
      this.sky = new MapSky({ sky: planet.sky, horizon: planet.look.background, sunDir: planet.look.sunDir,
        clouds: graphics.skyClouds, stars: graphics.skyStars, cfg: MAP_SKY });
      scene.add(this.sky.mesh);
    }
    if (arena.ground) {
      this.ground = new MapGround({ ground: arena.ground, half: this.half, planet, graphics, cfg: MAP_GROUND });
      scene.add(this.ground.group);
      onGround?.();
    }
    // [C52] procedural rocks of an asteroid (horizon ring, rift rims): one merged mesh, density by backdropDetail
    this.rocks = null;
    if (arena.rocks && planet.rocks) {
      try {
        this.rocks = new MapRocks({ arena, catalog, colors: planet.rocks, curve: planet.ground.curve,
          detail: graphics.backdropDetail, cfg: MAP_ROCKS });
        scene.add(this.rocks.mesh);
      } catch (err) { console.error(`[map] rocks: ${err.message}`); }
    }
    // [C53] bunker shell: rock walls of the arena's grid + the ceiling (2 meshes, emissive light strips, no shadows)
    this.shell = null;
    if (shelled) {
      try {
        this.shell = new BunkerShell({ arena, textureSize: graphics.groundTexture, anisotropy: graphics.anisotropy });
        scene.add(this.shell.group);
      } catch (err) { console.error(`[map] bunker shell: ${err.message}`); }
    }
    this.materials = new MapAtlasMaterials({ windows: graphics.windows, windowEmit: planet.look.windowEmit,
      anisotropy: graphics.anisotropy });
    const placements = [
      ...(arena.pieces ?? []),
      ...edgePlacements(catalog, arena, MAP_WORLD.edgeFlush),
      ...(arena.backdrop ?? []).filter((b) => (b.detail ?? 1) <= graphics.backdropDetail),
    ];
    let needed = [];
    try { needed = piecesToLoad(catalog, placements); } catch (err) { console.error(`[map] ${err.message}`); }
    this.ready = library.loadMapPieces(catalog.dir, needed).then((models) => {
      if (this.disposed) return;
      try {
        this.pieces = new MapPieceWorld({ catalog, placements, models, materials: this.materials, glow: graphics.glow });
      } catch (err) {
        console.error(`[map] ${err.message}`);
        return;
      }
      scene.add(this.pieces.group);
      if (this.pieces.stats.missing.length) console.warn(`[map] models not loaded: ${this.pieces.stats.missing.join(', ')}`);
      this.updateShadows();
      // edge: true = ArenaView hides every grey box (walls too); [C53] the shell stands in for the walls and the ceiling
      onPieces?.({ edge: !!arena.edge || !!this.shell, stats: this.pieces.stats });
    }).catch((err) => console.error('[map] pieces not loaded', err));   // the grey boxes stay
    this.offGraphics = onGraphicsChange(() => {
      const g = mapGraphics();
      this.materials.setWindows(g.windows);
      this.sky?.setClouds(g.skyClouds);
      this.sky?.setStars(g.skyStars);
      this.ground?.setRelief(g.relief);
      this.updateShadows();
    });
  }

  #applyLook(scene, { hemi, sun }, look) {
    if (scene.background?.isColor) scene.background.set(look.background);
    if (scene.fog) {
      scene.fog.color.set(look.background);
      scene.fog.near = look.fogNear;
      scene.fog.far = look.fogFar;
    }
    hemi.color.set(look.hemiSky);
    hemi.groundColor.set(look.hemiGround);
    hemi.intensity = look.hemiIntensity;
    sun.color.set(look.sunColor);
    sun.intensity = look.sunIntensity;
    sun.position.set(look.sunDir.x, look.sunDir.y, look.sunDir.z).normalize().multiplyScalar(MAP_WORLD.sunDistance);
  }

  /** Shadow state from the graphics settings (call after a settings change; no-op when nothing changed) */
  updateShadows() {
    if (!this.pieces || this.disposed) return;
    const s = getRenderSettings();
    const on = !this.underground && mapShadowsOn();   // [C53] no sun under a ceiling
    const key = on ? `on|${s.shadowMapSize}|${s.shadowType}` : 'off';
    if (key === this.shadowKey) return;
    this.shadowKey = key;
    const sun = this.sun;
    const shadowMap = this.renderer.shadowMap;
    if (on) {
      if (!this.savedShadowMap) this.savedShadowMap = { enabled: shadowMap.enabled, autoUpdate: shadowMap.autoUpdate, type: shadowMap.type };
      sun.castShadow = true;
      if (sun.shadow.mapSize.x !== s.shadowMapSize) {
        sun.shadow.mapSize.set(s.shadowMapSize, s.shadowMapSize);
        sun.shadow.map?.dispose();
        sun.shadow.map = null;
      }
      this.#fitShadowCamera();
      shadowMap.enabled = true;
      shadowMap.type = THREE[s.shadowType] ?? THREE.PCFSoftShadowMap;
      shadowMap.autoUpdate = false;   // static world: drawn once below
      shadowMap.needsUpdate = true;
    } else {
      sun.castShadow = false;
      this.#restoreShadowMap();
    }
    this.pieces.setShadows(on);
    this.ground?.setShadows(on);
    this.rocks?.setShadows(on);
    // the shadow switch / type changes the shaders of everything the sun lights
    this.scene.traverse((o) => { if (o.material) for (const m of [].concat(o.material)) m.needsUpdate = true; });
  }

  /** Orthographic sun camera around the arena (+ margin, up to maxHeight), seen from the sun (load time only) */
  #fitShadowCamera() {
    const S = MAP_WORLD.shadow;
    const sun = this.sun;
    const cam = sun.shadow.camera;
    cam.position.copy(sun.position);
    cam.lookAt(sun.target.position);
    cam.updateMatrixWorld(true);
    const inv = cam.matrixWorldInverse.copy(cam.matrixWorld).invert();
    const h = this.half + S.margin;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const x of [-h, h]) {
      for (const y of [0, S.maxHeight]) {
        for (const z of [-h, h]) {
          _corner.set(x, y, z).applyMatrix4(inv);
          x0 = Math.min(x0, _corner.x); x1 = Math.max(x1, _corner.x);
          y0 = Math.min(y0, _corner.y); y1 = Math.max(y1, _corner.y);
        }
      }
    }
    cam.left = x0; cam.right = x1; cam.bottom = y0; cam.top = y1;
    cam.near = S.near; cam.far = S.far;
    cam.updateProjectionMatrix();
    sun.shadow.bias = S.bias;
    sun.shadow.normalBias = S.normalBias;
  }

  #restoreShadowMap() {
    const saved = this.savedShadowMap;
    if (!saved) return;
    const shadowMap = this.renderer.shadowMap;
    shadowMap.enabled = saved.enabled;
    shadowMap.autoUpdate = saved.autoUpdate;
    shadowMap.type = saved.type;
    this.savedShadowMap = null;
  }

  dispose() {
    this.disposed = true;
    this.offGraphics();
    this.pieces?.dispose();
    this.pieces = null;
    this.ground?.dispose();
    this.ground = null;
    this.rocks?.dispose();
    this.rocks = null;
    this.shell?.dispose();
    this.shell = null;
    this.sky?.dispose();
    this.sky = null;
    this.materials.dispose();
    this.sun.visible = true;   // [C53] hidden under a ceiling
    this.sun.castShadow = false;
    this.sun.shadow.map?.dispose();
    this.sun.shadow.map = null;
    this.#restoreShadowMap();
  }
}
