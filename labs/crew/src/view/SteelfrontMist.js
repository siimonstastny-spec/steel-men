// STEEL MEN: Crew - [C151] Steelfront mist (user 2026-12-17, PLAN kap. 1 "fog of war Steelfrontu jako mlha"): grey-white
// mist over everything the own team does not see; a band past the sight edge where things are hard to see, beyond it
// nothing; own lanes' edges and own structures show through faintly. Drawing only: who sees whom stays
// src/view/steelfrontVision.js (an enemy out of sight is still not drawn at all), nothing on the wire.
//
// How (the cheaper of the two ways the block offered, and why):
//   - NOT a post-process: that needs a depth texture + a full-screen pass + a change of ArenaView's render path
//     (render target, LensPass, the cockpit frame passes) - one more full-screen pass on a phone.
//   - The scene fog's shader chunks instead: every material with fog (all built-in ones: terrain, map pieces, structures,
//     mechs, tanks, effects; WaterView's ShaderMaterial) already runs three's fog chunk per fragment. This module patches
//     fog_pars_vertex / fog_vertex / fog_pars_fragment / fog_fragment ONCE at import: the new code sits under
//     `USE_FOG && FOG_EXP2`, the original code stays word for word in the other branch. Only the Steelfront scene fog
//     (SteelfrontSceneFog: a THREE.Fog that also says isFogExp2) turns FOG_EXP2 on, so other modes compile exactly the
//     old shaders (separate program keys) and pay nothing. The scene's linear distance fog (near / far) keeps working.
//   - Per fragment: 1 texture read of the sight map (steelfrontFogMap.js, a 64..128 px RGBA DataTexture refreshed a few
//     times per second) + `steps` reads along the view (mist between the camera and the point; 0 at minimal density).
//   - The uniforms are module-global and SHARED by every material: their objects answer clone() with themselves, so
//     three's per-material uniform copies (UniformsUtils.clone of ShaderLib / UniformsLib.fog) point at them.
//   - The mist colour follows three's fog colour space: the scene fog's colour getRGB (called by three for every material
//     with fog, with the target's colour space) also writes the mist colour.
//   - The sky (MapSky, no fog) is covered over a foggy view by a mist wall: an open cylinder round the camera (one draw
//     call, transparent, drawn first of the transparent ones), its alpha = the mist along the view to it.
//
//   const mist = new SteelfrontMist(scene, sim, arenaData);   per frame: mist.update(dt, camera);   mist.dispose()
//   mist.drawStats() -> { drawCalls, texels, observers, updateMs }

import * as THREE from 'three';
import { STEELFRONT_MIST, MODEL_ROOT_URL } from '../config.js';
import { effectDensity } from '../core/Graphics.js';
import { SteelfrontFogMap, steelfrontViewData } from './steelfrontFogMap.js';

// ------------------------------------------------------------------------------------------------ shared uniforms

/** A uniform value every material shares (three's cloneUniforms copies Color / Vector / Texture values by clone()) */
function shared(value) {
  value.clone = function cloneShared() { return this; };
  return value;
}

let MIST_TEX = shared(new THREE.DataTexture(new Uint8Array([255, 0, 0, 255]), 1, 1, THREE.RGBAFormat));
MIST_TEX.magFilter = THREE.LinearFilter;
MIST_TEX.minFilter = THREE.LinearFilter;
MIST_TEX.generateMipmaps = false;
MIST_TEX.needsUpdate = true;

/**
 * sfFogA: x = 1 / map side (m), y = samples along the view, z = fog.pathStrength, w = on (0 / 1)
 * sfFogB: x = fog.bandDensity, y = fog.edgeShare, z = fog.outlineShow, w = fog.noiseShare
 */
const U = {
  sfFogMap: { value: MIST_TEX },
  sfFogA: { value: shared(new THREE.Vector4(0, 0, 0, 0)) },
  sfFogB: { value: shared(new THREE.Vector4(0, 0.25, 0, 0)) },
  sfFogColor: { value: shared(new THREE.Color(1, 1, 1)) },
};

const MAX_STEPS = Math.max(1, STEELFRONT_MIST.maxSteps | 0);

// GLSL: no backticks below (they would end the JS template)
const PARS_VERTEX = /* glsl */ `
#if defined( USE_FOG ) && defined( FOG_EXP2 )
	varying vec2 vSfFogXZ;
#endif`;

// world xz without a new uniform: mvPosition = R (world - camera) -> world = camera + R^T mvPosition (R = mat3(viewMatrix),
// orthonormal; R^T v = (dot(R[0], v), dot(R[1], v), dot(R[2], v)) with the columns R[i]; GLSL ES 1 has no transpose())
const VERTEX = /* glsl */ `
#if defined( USE_FOG ) && defined( FOG_EXP2 )
	mat3 sfFogR = mat3( viewMatrix );
	vSfFogXZ = cameraPosition.xz + vec2( dot( sfFogR[ 0 ], mvPosition.xyz ), dot( sfFogR[ 2 ], mvPosition.xyz ) );
#endif`;

const PARS_FRAGMENT = /* glsl */ `
#if defined( USE_FOG ) && defined( FOG_EXP2 )
	#define SF_FOG_MAX_STEPS ${MAX_STEPS}
	uniform float fogNear;
	uniform float fogFar;
	uniform sampler2D sfFogMap;
	uniform vec4 sfFogA;
	uniform vec4 sfFogB;
	uniform vec3 sfFogColor;
	varying vec2 vSfFogXZ;
	vec4 sfFogTex( vec2 xz ) { return texture2D( sfFogMap, xz * sfFogA.x + 0.5 ); }
	// mist of one map sample: up to the band density over the first edge share past the sight, then to 1 over the last
	float sfFogOf( vec4 s ) {
		float band = sfFogB.x * ( 1.0 - sfFogB.w * s.b ) * smoothstep( 0.0, sfFogB.y, s.r );
		return mix( band, 1.0, smoothstep( 1.0 - sfFogB.y, 1.0, s.r ) );
	}
	// mist between the camera and xz: the mean of n samples along the way, x pathStrength
	float sfFogPath( vec2 xz, float n ) {
		if ( n < 0.5 ) return 0.0;
		vec2 c = cameraPosition.xz;
		float sum = 0.0;
		for ( int i = 1; i <= SF_FOG_MAX_STEPS; i ++ ) {
			if ( float( i ) > n ) break;
			sum += sfFogOf( sfFogTex( mix( c, xz, float( i ) / ( n + 1.0 ) ) ) );
		}
		return sfFogA.z * sum / n;
	}
	// the mist at a surface point: its own and the way to it; the orientation (G) shows through the full mist
	float sfFogAmount( vec2 xz ) {
		vec4 s = sfFogTex( xz );
		float a = max( sfFogOf( s ), sfFogPath( xz, sfFogA.y ) );
		return a * ( 1.0 - sfFogB.z * s.g * smoothstep( 1.0 - sfFogB.y, 1.0, s.r ) ) * sfFogA.w;
	}
#endif`;

const FRAGMENT = /* glsl */ `
#if defined( USE_FOG ) && defined( FOG_EXP2 )
	float fogFactor = smoothstep( fogNear, fogFar, vFogDepth );
	gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, fogFactor );
	gl_FragColor.rgb = mix( gl_FragColor.rgb, sfFogColor, sfFogAmount( vSfFogXZ ) );
#else`;

let patched = false;
/** [C151 r3] The mist that owns the shared uniforms / texture now (the newest; null after its dispose) */
let owner = null;

/** Once per page: the fog chunks (the original code kept in the non-Steelfront branch) and the shared uniforms */
function patchThree() {
  if (patched) return;
  patched = true;
  const C = THREE.ShaderChunk;
  // [C151 r3] a second copy of this module (another import URL, e.g. ?v= in a build / lab) must not wrap the chunks
  // twice (double declarations: no material with fog would compile anywhere)
  if (C.fog_fragment.includes('sfFogAmount')) {
    // ... and takes over the shared uniforms the first copy put into three (the materials point at those)
    const L = THREE.UniformsLib.fog;
    if (L.sfFogMap && L.sfFogA && L.sfFogB && L.sfFogColor) {
      U.sfFogMap = L.sfFogMap; U.sfFogA = L.sfFogA; U.sfFogB = L.sfFogB; U.sfFogColor = L.sfFogColor;
      MIST_TEX = U.sfFogMap.value;
    }
    return;
  }
  C.fog_pars_vertex = `${C.fog_pars_vertex}\n${PARS_VERTEX}`;
  C.fog_vertex = `${C.fog_vertex}\n${VERTEX}`;
  C.fog_pars_fragment = `${C.fog_pars_fragment}\n${PARS_FRAGMENT}`;
  C.fog_fragment = `${FRAGMENT}\n${C.fog_fragment}\n#endif`;
  // the materials take their uniforms from ShaderLib (merged at three's load) and UniformsLib.fog (ShaderMaterials such as
  // WaterView): the shared ones go into both, before any match builds a material
  Object.assign(THREE.UniformsLib.fog, U);
  for (const k of Object.keys(THREE.ShaderLib)) {
    const u = THREE.ShaderLib[k].uniforms;
    if (u && u.fogColor) Object.assign(u, U);
  }
}
patchThree();   // at import: ArenaView imports SteelfrontView imports this module before any material exists

/**
 * The Steelfront scene fog: a THREE.Fog (near / far / colour work as before: MapWorld / ArenaView set them) that also
 * reports isFogExp2 - three then defines FOG_EXP2, which switches the patched chunks to the mist. Its colour's getRGB also
 * writes the mist colour in the same colour space (three calls it per material with the target's space).
 */
class SteelfrontSceneFog extends THREE.Fog {
  constructor(color, near, far, mist) {
    super(color, near, far);
    this.isFogExp2 = true;
    this.density = 0;   // FogExp2's field (unused: refreshFogUniforms takes the isFog branch)
    const fogColor = this.color;
    fogColor.getRGB = function getRGBWithMist(target, colorSpace) {
      THREE.Color.prototype.getRGB.call(this, target, colorSpace);
      mist.getRGB(U.sfFogColor.value, colorSpace);
      return target;
    };
  }
}

const WALL_VERTEX = /* glsl */ `
varying float vSfWallH;
#include <fog_pars_vertex>
void main() {
	vSfWallH = uv.y;
	vec4 mvPosition = modelViewMatrix * vec4( position, 1.0 );
	gl_Position = projectionMatrix * mvPosition;
	#include <fog_vertex>
}`;

const WALL_FRAGMENT = /* glsl */ `
uniform float sfWallSteps;
uniform float sfWallFade;
uniform float sfWallOpacity;
varying float vSfWallH;
#include <fog_pars_fragment>
void main() {
#if defined( USE_FOG ) && defined( FOG_EXP2 )
	float a = sfFogPath( vSfFogXZ, sfWallSteps ) / max( sfFogA.z, 0.001 ) * sfFogA.w;
	a *= 1.0 - smoothstep( sfWallFade, 1.0, vSfWallH );
	if ( a * sfWallOpacity < 0.004 ) discard;   // no blending where the way is clear (or before the data came)
	gl_FragColor = vec4( sfFogColor, clamp( a, 0.0, 1.0 ) * sfWallOpacity );
#else
	discard;
#endif
}`;

const camPos = new THREE.Vector3();

export class SteelfrontMist {
  /**
   * @param {THREE.Scene} scene  its fog (ArenaView's THREE.Fog) is replaced while the mist lives, given back by dispose()
   * @param {object} sim         ArenaSim or a network mirror with sim.steelfront
   * @param {object} [arena]     the arena data (data/arenas/<id>.json: steelfront.laneWidth for the lane outlines); missing
   *   = read from STEELFRONT_MIST.arenaDir + sim.world.arena.id (until then / failed: the lane axes)
   */
  constructor(scene, sim, arena = null) {
    this.scene = scene;
    this.sim = sim;
    this.disposed = false;
    this.cfg = null;      // data/steelfront.json `fog` (null until read: no mist)
    owner = this;   // [C151 r3] the shared uniforms / texture are this mist's until it is disposed or a newer one comes
    this.densityKey = effectDensity();
    const d = STEELFRONT_MIST.byDensity[this.densityKey] ?? STEELFRONT_MIST.byDensity.full;
    this.density = d;   // steps / wallSteps / updateSeconds follow a live change (#density); the map size stays till the next match
    this.timer = 0;
    this.updateMs = 0;
    this.map = new SteelfrontFogMap(sim, sim.player?.team ?? 0, d.size, arena?.steelfront?.laneWidth ?? 0);
    if (!arena) this.#laneWidth();
    // the shared texture takes this match's map (a size change = a new GL texture)
    const img = MIST_TEX.image;
    const resized = img.width !== d.size || img.height !== d.size;
    MIST_TEX.image = { data: this.map.data, width: d.size, height: d.size };
    if (resized) MIST_TEX.dispose();
    MIST_TEX.needsUpdate = true;
    U.sfFogA.value.set(1 / (2 * this.map.half), d.steps, 0, 0);
    this.mistColor = new THREE.Color(1, 1, 1);
    // the scene fog -> the Steelfront one (same colour / near / far)
    this.prevFog = scene.fog ?? null;
    const f = scene.fog;
    this.fog = new SteelfrontSceneFog(f?.color ?? 0xffffff, f?.near ?? 1, f?.far ?? Number.MAX_VALUE, this.mistColor);
    scene.fog = this.fog;
    // the wall on the horizon
    const W = STEELFRONT_MIST.wall;
    this.wallGeo = new THREE.CylinderGeometry(W.radius, W.radius, W.height, W.segments, 1, true);
    this.wallMat = new THREE.ShaderMaterial({
      uniforms: {
        ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog),   // shared sfFog* (clone() = themselves) + fogColor / near / far
        sfWallSteps: { value: d.wallSteps },
        sfWallFade: { value: W.fadeFrom },
        sfWallOpacity: { value: 0 },
      },
      vertexShader: WALL_VERTEX,
      fragmentShader: WALL_FRAGMENT,
      transparent: true,
      depthWrite: false,
      side: THREE.BackSide,
      fog: true,
    });
    this.wall = new THREE.Mesh(this.wallGeo, this.wallMat);
    this.wall.frustumCulled = false;   // it follows the camera
    this.wall.renderOrder = W.renderOrder;
    // always visible (alpha 0 until the data came: sfFogA.w): ArenaView's shutter veil saves / restores the visibility of
    // the scene's children - a visibility switched while veiled would be overwritten
    scene.add(this.wall);
    steelfrontViewData().then((data) => { if (!this.disposed) this.#apply(data?.fog ?? null); });
  }

  /** The arena's lane width from its data file (the lane edges in the outlines; the axes stay when it cannot be read) */
  async #laneWidth() {
    const id = this.sim.world.arena?.id;
    if (!id) return;
    try {
      const res = await fetch(new URL(`${STEELFRONT_MIST.arenaDir}${id}.json`, MODEL_ROOT_URL));
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const w = (await res.json())?.steelfront?.laneWidth;
      if (!this.disposed && Number.isFinite(w) && w > 0) {
        this.map.paintStatic(w);
        MIST_TEX.needsUpdate = true;
      }
    } catch (err) {
      console.warn(`[steelfront] arena ${id} not read (mist lane outlines: axes)`, err?.message ?? err);
    }
  }

  /** The data `fog` section: colour and densities into the shared uniforms, the mist on */
  #apply(fog) {
    if (!fog) { console.warn('[steelfront] data/steelfront.json fog missing: no mist'); return; }
    if (owner !== this) return;   // [C151 r3] a newer mist owns the shared state
    this.cfg = fog;
    this.mistColor.set(fog.color);
    U.sfFogA.value.z = fog.pathStrength;
    U.sfFogA.value.w = 1;
    U.sfFogB.value.set(fog.bandDensity, fog.edgeShare, fog.outlineShow, fog.noiseShare);
    this.wallMat.uniforms.sfWallOpacity.value = fog.wallOpacity;
    this.timer = 0;
  }

  /** Per frame: the sight map every updateSeconds (no allocation), the wall round the camera */
  update(dt, camera) {
    if (!this.cfg || owner !== this) return;
    const key = effectDensity();
    if (key !== this.densityKey) this.#density(key);   // [C151 r3] graphics changed during the match
    this.timer -= dt > 0 ? dt : 0;
    if (this.timer <= 0) {
      this.timer = this.density.updateSeconds;
      const t0 = performance.now();
      this.map.update(this.cfg.fadeMeters);
      this.updateMs = performance.now() - t0;
      MIST_TEX.needsUpdate = true;
    }
    if (camera) {
      camera.getWorldPosition(camPos);
      const W = STEELFRONT_MIST.wall;
      this.wall.position.set(camPos.x, camPos.y - W.below + W.height / 2, camPos.z);
    }
  }

  /**
   * [C151 round 3] A live change of the effect density: the samples along the view, the wall's samples and the update
   * period at once (no allocation: the config entry itself); the map size (texture) only from the next match.
   */
  #density(key) {
    this.densityKey = key;
    const d = STEELFRONT_MIST.byDensity[key] ?? STEELFRONT_MIST.byDensity.full;
    this.density = d;
    U.sfFogA.value.y = d.steps;
    this.wallMat.uniforms.sfWallSteps.value = d.wallSteps;
    if (this.timer > d.updateSeconds) this.timer = d.updateSeconds;
  }

  /** New round: the map again at the next frame */
  reset() { this.timer = 0; }

  /** Performance readout (dev / QA): extra draw calls, map texels, observers stamped, ms of the last map update */
  drawStats() {
    return { drawCalls: 1, texels: this.map.size * this.map.size, observers: this.map.observers,
      updateMs: this.updateMs, steps: this.density.steps };
  }

  dispose() {
    this.disposed = true;
    if (this.scene.fog === this.fog) {
      const p = this.prevFog;
      if (p) { p.color.copy(this.fog.color); p.near = this.fog.near; p.far = this.fog.far; }
      this.scene.fog = p;
    }
    this.scene.remove(this.wall);
    this.wallGeo.dispose();
    this.wallMat.dispose();
    if (owner !== this) return;   // [C151 r3] a newer mist owns the shared state: leave it alone
    owner = null;
    U.sfFogA.value.w = 0;
    MIST_TEX.dispose();   // the GL texture (the shared object stays for the next match)
    MIST_TEX.image = { data: new Uint8Array([255, 0, 0, 255]), width: 1, height: 1 };   // frees the match's map
    MIST_TEX.needsUpdate = true;
  }
}
