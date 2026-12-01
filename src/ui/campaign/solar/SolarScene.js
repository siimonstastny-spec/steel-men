// Steel Men – SOL1 solar interlude: the 3D scene (Sun, planets, belt, HELIOVRT beam, arks, sky) and the camera flight.
// Built once per play from one solar.json mission entry; update(dt) animates it without allocating; dispose() frees all.
// Pure presentation, no simulation state. Planet appearance uses a fixed seed per planet (Earth looks the same in every
// mission); only the ark traffic is seeded from the mission id.
import * as THREE from 'three';
import { SOLAR_INTERLUDE as S, SOLAR_PROLOGUE as SP } from '../../../config.js';
import * as SH from './shaders.js';
import { effectCount, effectScale } from '../../../core/Graphics.js'; // [GFX1] effect density (stars, rocks, dust, arks, Sun detail)
import {
  paintRocky, paintClouds, paintEarth, paintEarthClouds, paintMars, paintGas, paintNebula, paintGlow, paintRings,
  makeNoise, mulberry32, hashString,
} from './textures.js';

const UP = new THREE.Vector3(0, 1, 0);
const ORIGIN = new THREE.Vector3(0, 0, 0);
const BAND_NORMAL = new THREE.Vector3(0.32, 1, 0.18).normalize(); // galactic band of the sky (stars + nebula)
const STAR_TINTS = ['#ffffff', '#cfe0ff', '#ffe8c8', '#ffd2a8', '#bcd2ff'];
const ROCK_TINT_VARIATION = 0.22;
const HERO_DETAIL = 3;

// reusable temporaries (update loop must not allocate)
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _d = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _col = new THREE.Color();
const _qa = new THREE.Quaternion();
const _qb = new THREE.Quaternion();
const AXIS_X = new THREE.Vector3(1, 0, 0);
const AXIS_Y = new THREE.Vector3(0, 1, 0);

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const smoothstep = (e0, e1, x) => { const t = clamp01((x - e0) / (e1 - e0)); return t * t * (3 - 2 * t); };
const smootherstep = (x) => { const t = clamp01(x); return t * t * t * (t * (t * 6 - 15) + 10); };
function bezier3(out, p0, p1, p2, p3, t) {
  const u = 1 - t;
  const w0 = u * u * u; const w1 = 3 * u * u * t; const w2 = 3 * u * t * t; const w3 = t * t * t;
  out.set(
    p0.x * w0 + p1.x * w1 + p2.x * w2 + p3.x * w3,
    p0.y * w0 + p1.y * w1 + p2.y * w2 + p3.y * w3,
    p0.z * w0 + p1.z * w1 + p2.z * w2 + p3.z * w3);
  return out;
}

const TAU = Math.PI * 2;
/**
 * [PRO1-3] Prograde transfer arc source → dest around the Sun (planets orbit in the direction of increasing angle): writes
 * 6 floats at c[o..]: start angle, sweep, start radius, end radius, radial lane offset, height offset.
 */
function transferParams(c, o, src, dest, laneOff, liftOff) {
  const a0 = Math.atan2(src.z, src.x);
  let sweep = (((Math.atan2(dest.z, dest.x) - a0) % TAU) + TAU) % TAU;
  if (sweep < THREE.MathUtils.degToRad(S.arks.sweepMinDeg)) sweep += TAU;
  c[o] = a0; c[o + 1] = sweep; c[o + 2] = Math.hypot(src.x, src.z); c[o + 3] = Math.hypot(dest.x, dest.z);
  c[o + 4] = laneOff; c[o + 5] = liftOff;
}
/** Point at s (0..1) of a transfer arc: angle linear (monotonic in the orbit direction), radius eased; ends at dest exactly. */
function transferPoint(out, c, o, s) {
  const e = smootherstep(s);
  const a = c[o] + c[o + 1] * s;
  const sn = Math.sin(Math.PI * s);
  const r = c[o + 2] + (c[o + 3] - c[o + 2]) * e + c[o + 4] * sn;
  return out.set(Math.cos(a) * r, c[o + 5] * sn, Math.sin(a) * r);
}

/** Colour keys of the Sun for a sun value (interpolated between SOLAR_INTERLUDE.sun.stops). */
function sunColors(sun) {
  const stops = S.sun.stops;
  let i = 0;
  while (i < stops.length - 2 && sun > stops[i + 1].at) i++;
  const s0 = stops[i]; const s1 = stops[i + 1];
  const f = clamp01((sun - s0.at) / ((s1.at - s0.at) || 1));
  const mix = (k) => new THREE.Color(s0[k]).lerp(new THREE.Color(s1[k]), f);
  return { a: mix('a'), b: mix('b'), c: mix('c'), corona: mix('corona'), flare: mix('flare') };
}

export class SolarScene {
  /**
   * @param {object} entry solar.json mission entry ({ sun, focus, planets, beam, arks, arksFrom, act })
   * @param {string} missionId seeds the ark traffic
   * @param {{ prologue?: object }} [opts] [PRO1] prologue = data/campaign/prologue.json (shot list drives camera, Sun, planet
   *   heat, arks and the faint Sun → Mercury beam instead of the single SOL1 fly-to-focus). entry then carries the END state
   *   ({ sun: visual max, focus, planets: end states, arks: 1, arksFrom }).
   */
  constructor(entry, missionId, opts = {}) {
    this.entry = entry;
    this._proData = opts.prologue || null;   // [PRO1]
    this._pro = null;                        // [PRO1] resolved shots (built in #initPrologue)
    this._heatList = [];                     // [PRO1] per planet: overlay / atmosphere / heat materials animated by heat level
    this._arkLevel = 1; this._arkT0 = 0; this._arkPhaseMul = 1; this._arkLaunchS = 0; this._arkSizeMul = 1; this._arkAlphaMul = 1;  // [PRO1] ark traffic fade-in (SOL1: constant)
    this._sunMesh = null; this._coronaMesh = null; this._sunU = null; this._coronaU = null;
    this._sunC0 = null; this._sunC1 = null; this._sunMaxV = 1;
    this._beamMercury = null;                // [PRO1] { mats[], meshes[] }
    this._routes = null;                     // [PRO1-3] planned routes { lines, markers, markerMat, geo, segTotal }
    this.missionId = String(missionId || '');
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(S.render.fov, 1, S.render.near, S.render.far);
    this.time = 0;
    const tm = S.timing;
    this.moveSeconds = tm.establishS + tm.flyS;
    this.duration = this.moveSeconds + tm.holdS;
    if (this._proData) {
      let sum = 0;
      for (const sh of this._proData.shots || []) sum += Number(sh.durationS) || 0;
      this.duration = sum;
    }
    this.focusKey = entry.focus || 'earth';
    this.focusPos = new THREE.Vector3();
    this.focusRadius = 1;
    this.sun = clamp01(Number(entry.sun) || 0);
    this.sunRadius = S.sun.radius * (1 + this.sun * S.sun.growth);
    this.beam = clamp01(Number(entry.beam) || 0);
    this._geos = [];
    this._mats = [];
    this._texs = [];
    this._spinners = [];         // { obj, speed }
    this._planetPos = {};        // key → Vector3 (static during the interlude)
    this._uniformsTime = [];     // uniform objects { value } advanced by time
    this._corona = null;
    this._belt = null;
    this._arks = null;
    this._node = null;
    // camera path (filled in #buildCameraPath)
    this._p0 = new THREE.Vector3(); this._p1 = new THREE.Vector3(); this._p2 = new THREE.Vector3(); this._p3 = new THREE.Vector3();
    this._dir = new THREE.Vector3();
    this._offset = new THREE.Vector3();
    this._qYaw = new THREE.Quaternion();
    this._qPitch = new THREE.Quaternion();
    this._sunLeft = true;
    this._vw = 1280; this._vh = 720;            // until setSize()
    this._labelPx = S.reticle.labelFallbackPx;  // until setLabelWidth()
    this._built = false;
    this.frameDist = 1;                          // end camera distance from the focus (after the safe-zone fit)
    this.frameNdc = new THREE.Vector2();         // focus centre in NDC at the end
    this.frameSize = S.camera.frameSize;         // [SOL1-3] focus radius in NDC of the height at the end
    this.labelLeft = false;                      // [SOL1-3] planet label left of the reticle (overlay class is-left)
    // [GFX1] fine Sun granulation (extra noise per pixel) only when effect density allows it; lower = capped below the shader's branch threshold
    this._detailMul = effectScale() >= S.gfx.sunDetailMinScale ? 1 : S.gfx.sunDetailLowMul;
    this._sunDetail = { value: 0 };            // [SOL1-2] sun shader uDetail (Sun radius on screen)
    this._tanHalfY = Math.tan(THREE.MathUtils.degToRad(S.render.fov) / 2);
  }

  // --- resource tracking --------------------------------------------------------------------------------------------
  #geo(g) { this._geos.push(g); return g; }
  #mat(m) { this._mats.push(m); return m; }
  #tex(canvas, srgb = true) {
    const t = new THREE.CanvasTexture(canvas);
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 4;
    this._texs.push(t);
    return t;
  }
  #timeUniform() { const u = { value: 0 }; this._uniformsTime.push(u); return u; }

  /**
   * Builds everything. `yieldFrame` (async) is awaited between heavy texture paints so the overlay keeps animating.
   */
  async build(yieldFrame = async () => {}) {
    const glowTex = this.#tex(paintGlow(), true);
    this._glowTex = glowTex;
    this.#buildSky();
    await yieldFrame();
    const col = sunColors(this.sun);
    this.#buildSun(col);
    this.#buildOrbits();
    for (const key of Object.keys(S.planets)) {
      this.#buildPlanet(key);
      await yieldFrame();
    }
    this.#buildMoon();
    this.#buildBelt();
    await yieldFrame();
    this.#buildOuter();
    await yieldFrame();
    if (this.beam > 0) this.#buildBeam();
    // [PRO1-3] the prologue shows planned routes instead of flying arks unless a shot asks for them
    if (!this._proData || this._proData.shots.some((sh) => Array.isArray(sh.arks) && (Number(sh.arks[0]) > 0 || Number(sh.arks[1]) > 0))) this.#buildArks();
    if (this._proData) {
      this.#buildRoutes();
      this.#buildMercuryBeam();
      this.#initPrologue();
    } else {
      this.#resolveFocus();
      this.#buildCameraPath();
    }
    this._built = true;
    this.update(0);
  }
  // [PRO1] note: the sun mesh / planets are built at the END state of the prologue and animated by #updatePrologue

  // --- sky ----------------------------------------------------------------------------------------------------------
  #buildSky() {
    const st = S.stars;
    const neb = paintNebula(S.textures.nebula, 0x5eed, S.nebula.colors, [BAND_NORMAL.x, BAND_NORMAL.y, BAND_NORMAL.z]);
    const nebMat = this.#mat(new THREE.MeshBasicMaterial({ map: this.#tex(neb), side: THREE.BackSide, depthWrite: false }));
    nebMat.color.setScalar(S.nebula.opacity);
    const nebMesh = new THREE.Mesh(this.#geo(new THREE.SphereGeometry(st.radius * 1.2, 48, 24)), nebMat);
    nebMesh.renderOrder = -2;
    this.scene.add(nebMesh);

    const rand = mulberry32(0x57a25);
    const n = effectCount(st.count, S.gfx.minStars);
    const pos = new Float32Array(n * 3); const size = new Float32Array(n); const phase = new Float32Array(n); const colr = new Float32Array(n * 3);
    const tints = STAR_TINTS.map((h) => new THREE.Color(h));
    // basis of the band plane
    const e1 = new THREE.Vector3(1, 0, 0).cross(BAND_NORMAL).normalize();
    const e2 = BAND_NORMAL.clone().cross(e1).normalize();
    for (let i = 0; i < n; i++) {
      if (rand() < st.bandShare) {
        const a = rand() * Math.PI * 2;
        const off = (rand() + rand() + rand() - 1.5) * st.bandWidth;
        _a.copy(e1).multiplyScalar(Math.cos(a)).addScaledVector(e2, Math.sin(a)).addScaledVector(BAND_NORMAL, off).normalize();
      } else {
        const z = rand() * 2 - 1; const a = rand() * Math.PI * 2; const r = Math.sqrt(1 - z * z);
        _a.set(r * Math.cos(a), z, r * Math.sin(a));
      }
      pos[i * 3] = _a.x * st.radius; pos[i * 3 + 1] = _a.y * st.radius; pos[i * 3 + 2] = _a.z * st.radius;
      size[i] = st.sizeMin + (st.sizeMax - st.sizeMin) * Math.pow(rand(), 5);
      phase[i] = rand();
      const c = tints[Math.floor(rand() * tints.length)];
      const b = 0.35 + 0.65 * Math.pow(rand(), 1.8);
      colr[i * 3] = c.r * b; colr[i * 3 + 1] = c.g * b; colr[i * 3 + 2] = c.b * b;
    }
    const g = this.#geo(new THREE.BufferGeometry());
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
    g.setAttribute('aPhase', new THREE.BufferAttribute(phase, 1));
    g.setAttribute('aColor', new THREE.BufferAttribute(colr, 3));
    this._starUniforms = { uTime: this.#timeUniform(), uPR: { value: 1 }, uTwinkle: { value: st.twinkle } };
    const m = this.#mat(new THREE.ShaderMaterial({
      uniforms: this._starUniforms, vertexShader: SH.STARS_VERT, fragmentShader: SH.STARS_FRAG,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    const pts = new THREE.Points(g, m);
    pts.renderOrder = -1;
    pts.frustumCulled = false;
    this.scene.add(pts);
  }

  // --- Sun ----------------------------------------------------------------------------------------------------------
  #buildSun(col) {
    const R = this.sunRadius;
    const sunMat = this.#mat(new THREE.ShaderMaterial({
      uniforms: {
        uTime: this.#timeUniform(), uColA: { value: col.a }, uColB: { value: col.b }, uColC: { value: col.c },
        uSpots: { value: smoothstep(S.sun.spotsFrom, S.sun.spotsFull, this.sun) }, uBright: { value: S.sun.brightness },
        uDetail: this._sunDetail, uLimbMin: { value: S.sun.limbMin },
      },
      vertexShader: SH.SUN_VERT, fragmentShader: SH.SUN_FRAG,
    }));
    const sun = new THREE.Mesh(this.#geo(new THREE.SphereGeometry(1, 96, 64)), sunMat);
    sun.scale.setScalar(R);
    this.scene.add(sun);
    this._sunMesh = sun; this._sunU = sunMat.uniforms;
    this._spinners.push({ obj: sun, speed: S.sun.spin });

    const coronaMat = this.#mat(new THREE.ShaderMaterial({
      uniforms: {
        uTime: this.#timeUniform(), uFlare: { value: smoothstep(S.sun.flareFrom, S.sun.flareFull, this.sun) },
        uHalf: { value: S.sun.coronaHalf }, uIntensity: { value: S.sun.coronaIntensity },
        uCore: { value: col.a.clone().lerp(col.corona, 0.5) }, uEdge: { value: col.corona }, uFlareCol: { value: col.flare },
      },
      vertexShader: SH.CORONA_VERT, fragmentShader: SH.CORONA_FRAG,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    const corona = new THREE.Mesh(this.#geo(new THREE.PlaneGeometry(2, 2)), coronaMat);
    corona.scale.setScalar(R * S.sun.coronaHalf);
    corona.frustumCulled = false;
    this.scene.add(corona);
    this._corona = corona;
    this._coronaMesh = corona; this._coronaU = coronaMat.uniforms;

    const light = new THREE.PointLight(col.b.clone().lerp(col.a, 0.6), S.sun.lightIntensity, 0, 0);
    this.scene.add(light);
    this.scene.add(new THREE.AmbientLight(new THREE.Color(S.sun.ambientColor), S.sun.ambient));
  }

  // --- orbits -------------------------------------------------------------------------------------------------------
  #buildOrbits() {
    const seg = S.orbits.segments;
    const arr = new Float32Array(seg * 3);
    for (let i = 0; i < seg; i++) { const a = (i / seg) * Math.PI * 2; arr[i * 3] = Math.cos(a); arr[i * 3 + 2] = Math.sin(a); }
    const g = this.#geo(new THREE.BufferGeometry());
    g.setAttribute('position', new THREE.BufferAttribute(arr, 3));
    const color = new THREE.Color(S.orbits.color);
    const mat = this.#mat(new THREE.LineBasicMaterial({ color, transparent: true, opacity: S.orbits.opacity, depthWrite: false }));
    const focusMat = this.#mat(new THREE.LineBasicMaterial({ color, transparent: true, opacity: S.orbits.focusOpacity, depthWrite: false }));
    const focusPlanet = this.focusKey === S.moon.parent || this.focusKey === 'moon' ? S.moon.parent : this.focusKey;
    for (const [key, p] of Object.entries(S.planets)) {
      const line = new THREE.LineLoop(g, key === focusPlanet ? focusMat : mat);
      line.scale.setScalar(p.orbit);
      this.scene.add(line);
    }
  }

  // --- planets ------------------------------------------------------------------------------------------------------
  #paintSurface(key, p, state, width) {
    const seed = hashString(key);
    const pal = S.palettes;
    switch (p.surface) {
      case 'rocky': return paintRocky(width, seed, pal, state, S.lava);
      case 'clouds': return paintClouds(width, seed, pal, state, S.lava);
      case 'earth': return paintEarth(width, seed, pal, state, S.lava, S.cityLights);
      case 'mars': return paintMars(width, seed, pal, state, S.lava, S.cityLights * clamp01(Number(this.entry.arks) || 0));
      case 'gas': return { map: paintGas(width, seed, pal), emissive: null };
      default: return paintRocky(width, seed, pal, state, S.lava);
    }
  }

  #sphere() {
    if (!this._sphereGeo) this._sphereGeo = this.#geo(new THREE.SphereGeometry(1, 64, 32));
    return this._sphereGeo;
  }

  #atmosphere(parent, radius, color, state) {
    if (!color) return null;
    const shell = S.atmosphere.shell;
    const m = this.#mat(new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: new THREE.Color(color) },
        uIntensity: { value: state === 'normal' ? S.atmosphere.intensity : S.atmosphere.hotIntensity },
        uInner: { value: Math.sqrt(1 - 1 / (shell * shell)) },
        uNight: { value: state === 'scorched' ? S.atmosphere.nightGlowScorched : state === 'hot' ? S.atmosphere.nightGlowHot : 0 },
      },
      vertexShader: SH.ATMO_VERT, fragmentShader: SH.ATMO_FRAG,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    const mesh = new THREE.Mesh(this.#sphere(), m);
    mesh.scale.setScalar(radius * shell);
    parent.add(mesh);
    return m;
  }

  /** [SOL1-2] Reddened Sun-facing side of a hot / scorched planet (shell just above the surface). */
  #heat(parent, radius, state, own = false) {
    const k = state === 'scorched' ? S.heat.scorched : state === 'hot' ? S.heat.hot : 0;
    if (!k) return null;
    if (own) { // [PRO1] animated per planet: not shared
      const om = this.#mat(new THREE.ShaderMaterial({
        uniforms: { uColor: { value: new THREE.Color(S.heat.color) }, uIntensity: { value: 0 } },
        vertexShader: SH.ATMO_VERT, fragmentShader: SH.HEAT_FRAG,
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      }));
      const hm = new THREE.Mesh(this.#sphere(), om);
      hm.scale.setScalar(radius * SP.scene.heatScale);
      hm.visible = false;
      parent.add(hm);
      return { mat: om, mesh: hm, base: k };
    }
    if (!this._heatMats) this._heatMats = {};
    if (!this._heatMats[state]) {
      this._heatMats[state] = this.#mat(new THREE.ShaderMaterial({
        uniforms: { uColor: { value: new THREE.Color(S.heat.color) }, uIntensity: { value: k } },
        vertexShader: SH.ATMO_VERT, fragmentShader: SH.HEAT_FRAG,
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      }));
    }
    const mesh = new THREE.Mesh(this.#sphere(), this._heatMats[state]);
    mesh.scale.setScalar(radius * 1.004);
    parent.add(mesh);
  }

  #buildPlanet(key) {
    const p = S.planets[key];
    const endState = this.entry.planets?.[key] || 'normal';
    const state = this._proData ? 'normal' : endState; // [PRO1] prologue starts normal, end state is crossfaded in
    const width = key === this.focusKey || this._proData ? S.textures.focus : S.textures.other;
    const { map, emissive } = this.#paintSurface(key, p, state, width);
    const mat = this.#mat(new THREE.MeshStandardMaterial({
      map: this.#tex(map), roughness: 0.92, metalness: 0,
      emissiveMap: emissive ? this.#tex(emissive) : null,
      emissive: emissive ? 0xffffff : 0x000000, emissiveIntensity: emissive ? 1.6 : 0,
    }));
    const group = new THREE.Group();
    group.position.set(Math.cos(p.angle) * p.orbit, 0, Math.sin(p.angle) * p.orbit);
    this._planetPos[key] = group.position;
    const tilt = new THREE.Group();
    tilt.rotation.z = p.tilt;
    group.add(tilt);
    const body = new THREE.Mesh(this.#sphere(), mat);
    body.scale.setScalar(p.radius);
    tilt.add(body);
    this._spinners.push({ obj: body, speed: p.spin });
    if (p.surface === 'earth') {
      const clouds = paintEarthClouds(width, hashString(key), S.palettes, state);
      const cm = this.#mat(new THREE.MeshStandardMaterial({ map: this.#tex(clouds), transparent: true, depthWrite: false, roughness: 1, metalness: 0 }));
      const cmesh = new THREE.Mesh(this.#sphere(), cm);
      cmesh.scale.setScalar(p.radius * 1.012);
      tilt.add(cmesh);
      this._spinners.push({ obj: cmesh, speed: p.spin * 1.35 });
    }
    const a0 = this.#atmosphere(group, p.radius, p.atmo?.[state] ?? null, state);
    if (this._proData && endState !== 'normal') {
      // [PRO1] end-state surface as a transparent shell on the body (rotates with it), end atmosphere and heat glow:
      // all faded in by the heat level of the shots (#updatePrologue)
      const hs = this.#paintSurface(key, p, endState, width);
      const om = this.#mat(new THREE.MeshStandardMaterial({
        map: this.#tex(hs.map), roughness: 0.92, metalness: 0,
        emissiveMap: hs.emissive ? this.#tex(hs.emissive) : null,
        emissive: hs.emissive ? 0xffffff : 0x000000, emissiveIntensity: hs.emissive ? 1.6 : 0,
        transparent: true, opacity: 0, depthWrite: false,
      }));
      const shell = new THREE.Mesh(this.#sphere(), om);
      shell.scale.setScalar(SP.scene.shellScale);
      shell.visible = false;
      body.add(shell);
      const a1 = this.#atmosphere(group, p.radius, p.atmo?.[endState] ?? null, endState);
      if (a1) a1.uniforms.uIntensity.value = 0;
      const ht = this.#heat(group, p.radius, endState, true);
      this._heatList.push({
        key, shell, om, a0, a1, a0Base: S.atmosphere.intensity, a1Base: S.atmosphere.hotIntensity,
        heat: ht?.mat ?? null, heatMesh: ht?.mesh ?? null, heatBase: ht?.base ?? 0,
      });
    }
    this.#heat(group, p.radius, state);
    this.scene.add(group);
  }

  #buildMoon() {
    const mo = S.moon;
    const parentPos = this._planetPos[mo.parent];
    if (!parentPos) return;
    const { map } = paintRocky(this.focusKey === 'moon' ? S.textures.focus : S.textures.other, hashString('moon'), S.palettes, 'normal', S.lava, true);
    const mat = this.#mat(new THREE.MeshStandardMaterial({ map: this.#tex(map), roughness: 0.95, metalness: 0 }));
    const moon = new THREE.Mesh(this.#sphere(), mat);
    moon.scale.setScalar(mo.radius);
    moon.position.set(parentPos.x + Math.cos(mo.angle) * mo.orbit, 0.4 * mo.radius, parentPos.z + Math.sin(mo.angle) * mo.orbit);
    this._planetPos.moon = moon.position;
    this.scene.add(moon);
    this._spinners.push({ obj: moon, speed: mo.spin });
  }

  // --- [PRO1-4] outer planets (Saturn with rings, Uranus, Neptune): static scenery behind Jupiter ------------------------
  #buildOuter() {
    const O = S.outer;
    const orbitG = this.#geo(new THREE.BufferGeometry());
    const seg = S.orbits.segments;
    const arr = new Float32Array(seg * 3);
    for (let i = 0; i < seg; i++) { const a = (i / seg) * TAU; arr[i * 3] = Math.cos(a); arr[i * 3 + 2] = Math.sin(a); }
    orbitG.setAttribute('position', new THREE.BufferAttribute(arr, 3));
    const orbitM = this.#mat(new THREE.LineBasicMaterial({ color: new THREE.Color(S.orbits.color), transparent: true, opacity: O.orbitOpacity, depthWrite: false }));
    let ringGeo = null;
    for (const key of ['saturn', 'uranus', 'neptune']) {
      const p = O[key];
      if (!p) continue;
      const line = new THREE.LineLoop(orbitG, orbitM);
      line.scale.setScalar(p.orbit);
      this.scene.add(line);
      const map = paintGas(S.textures.other, hashString(key), { gas: { normal: p.pal } });
      const mat = this.#mat(new THREE.MeshStandardMaterial({ map: this.#tex(map), roughness: 0.92, metalness: 0 }));
      const group = new THREE.Group();
      group.position.set(Math.cos(p.angle) * p.orbit, 0, Math.sin(p.angle) * p.orbit);
      const tilt = new THREE.Group();
      tilt.rotation.z = p.tilt;
      group.add(tilt);
      const body = new THREE.Mesh(this.#sphere(), mat);
      body.scale.setScalar(p.radius);
      tilt.add(body);
      this._spinners.push({ obj: body, speed: p.spin });
      if (p.rings) {
        const rg = p.rings;
        const rm = this.#mat(new THREE.MeshStandardMaterial({
          map: this.#tex(paintRings(O.ringTexture, hashString(`${key}-rings`), rg.color, rg.alpha ?? 0.85)),
          roughness: 1, metalness: 0, side: THREE.DoubleSide, transparent: true, depthWrite: false,
        }));
        const geo = this.#geo(new THREE.RingGeometry(p.radius * rg.inner, p.radius * rg.outer, 96, 1));
        const pa = geo.attributes.position; const uv = geo.attributes.uv;       // radial u (RingGeometry uv is planar)
        for (let i = 0; i < pa.count; i++) {
          const r = Math.hypot(pa.getX(i), pa.getY(i));
          uv.setXY(i, (r - p.radius * rg.inner) / (p.radius * (rg.outer - rg.inner)), 0.5);
        }
        const ring = new THREE.Mesh(geo, rm);
        ring.rotation.x = Math.PI / 2;
        tilt.add(ring);
        ringGeo = geo;
      }
      this.scene.add(group);
    }
    return ringGeo;
  }

  // --- asteroid belt ------------------------------------------------------------------------------------------------
  #buildBelt() {
    const b = S.belt;
    const rand = mulberry32(0xbe17);
    const group = new THREE.Group();
    const rockGeo = this.#geo(new THREE.IcosahedronGeometry(1, 0));
    const rockMat = this.#mat(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0, flatShading: true }));
    const rockCount = effectCount(b.count, S.gfx.minRocks);
    const dustCount = effectCount(b.dust, S.gfx.minDust);
    const rocks = new THREE.InstancedMesh(rockGeo, rockMat, rockCount);
    const dummy = new THREE.Object3D();
    const base = new THREE.Color(b.color);
    const tint = new THREE.Color();
    for (let i = 0; i < rockCount; i++) {
      const r = b.inner + (b.outer - b.inner) * (rand() + rand()) * 0.5;
      const a = rand() * Math.PI * 2;
      dummy.position.set(Math.cos(a) * r, (rand() + rand() - 1) * b.thickness * 0.5, Math.sin(a) * r);
      dummy.rotation.set(rand() * 6.3, rand() * 6.3, rand() * 6.3);
      const s = b.rockMin + (b.rockMax - b.rockMin) * Math.pow(rand(), 2.5);
      dummy.scale.set(s * (0.7 + rand() * 0.6), s * (0.6 + rand() * 0.5), s);
      dummy.updateMatrix();
      rocks.setMatrixAt(i, dummy.matrix);
      const v = 1 + (rand() - 0.5) * 2 * ROCK_TINT_VARIATION;
      tint.copy(base).multiplyScalar(v);
      rocks.setColorAt(i, tint);
    }
    rocks.instanceMatrix.needsUpdate = true;
    if (rocks.instanceColor) rocks.instanceColor.needsUpdate = true;
    group.add(rocks);

    const dust = new Float32Array(dustCount * 3);
    for (let i = 0; i < dustCount; i++) {
      const r = b.inner - 2 + (b.outer - b.inner + 4) * (rand() + rand() + rand()) / 3;
      const a = rand() * Math.PI * 2;
      dust[i * 3] = Math.cos(a) * r; dust[i * 3 + 1] = (rand() - 0.5) * b.thickness * 1.4; dust[i * 3 + 2] = Math.sin(a) * r;
    }
    const dg = this.#geo(new THREE.BufferGeometry());
    dg.setAttribute('position', new THREE.BufferAttribute(dust, 3));
    const dm = this.#mat(new THREE.PointsMaterial({
      color: new THREE.Color(b.dustColor), size: b.dustSize, map: this._glowTex, transparent: true, opacity: b.dustOpacity,
      depthWrite: false, sizeAttenuation: true,
    }));
    group.add(new THREE.Points(dg, dm));
    this.scene.add(group);
    this._belt = group;

    // hero asteroid: belt focus + HELIOVRT node
    const hero = this.#geo(new THREE.IcosahedronGeometry(1, HERO_DETAIL));
    const nz = makeNoise(0x4e20);
    const pa = hero.attributes.position;
    for (let i = 0; i < pa.count; i++) {
      _a.fromBufferAttribute(pa, i).normalize();
      const k = 0.78 + 0.5 * (nz.fbm(_a.x * 1.6 + 3, _a.y * 1.6, _a.z * 1.6, 3) - 0.5) * 2 * 0.5 + 0.12 * nz.n3(_a.x * 6, _a.y * 6, _a.z * 6);
      _a.multiplyScalar(k);
      pa.setXYZ(i, _a.x * 1.35, _a.y * 0.82, _a.z);
    }
    hero.computeVertexNormals();
    const heroMat = this.#mat(new THREE.MeshStandardMaterial({ color: new THREE.Color(b.color), roughness: 1, metalness: 0, flatShading: true }));
    const heroMesh = new THREE.Mesh(hero, heroMat);
    heroMesh.scale.setScalar(b.heroRadius);
    this._anchor = new THREE.Vector3(Math.cos(b.anchorAngle) * b.anchorRadius, 0, Math.sin(b.anchorAngle) * b.anchorRadius);
    heroMesh.position.copy(this._anchor);
    this.scene.add(heroMesh);
    this._spinners.push({ obj: heroMesh, speed: 0.06 });
    if (this.focusKey === 'belt') {
      const glow = new THREE.Sprite(this.#mat(new THREE.SpriteMaterial({
        map: this._glowTex, color: new THREE.Color(b.baseLights), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true,
      })));
      glow.scale.setScalar(b.heroRadius * 1.1);
      glow.position.copy(this._anchor).addScaledVector(UP, b.heroRadius * 0.7);
      this.scene.add(glow);
    }
  }

  // --- HELIOVRT beam ------------------------------------------------------------------------------------------------
  #buildBeam() {
    const bm = S.beam;
    const dir = _a.copy(this._anchor).normalize();
    const start = _b.copy(dir).multiplyScalar(this.sunRadius * 0.98);
    const end = _c.copy(this._anchor).addScaledVector(dir, -S.belt.heroRadius * 0.8);
    const len = start.distanceTo(end);
    const geo = this.#geo(new THREE.CylinderGeometry(1, 1, 1, 20, 1, true));
    const faint = this.beam < 1;
    const make = (radius, halo) => {
      const m = this.#mat(new THREE.ShaderMaterial({
        uniforms: {
          uTime: this.#timeUniform(), uIntensity: { value: bm.intensity * this.beam * (halo ? 0.8 : 1) },
          uPulses: { value: bm.pulses }, uSpeed: { value: bm.speed }, uFlicker: { value: faint ? 1 : 0 }, uHalo: { value: halo ? 1 : 0 },
          uColor: { value: new THREE.Color(bm.color) }, uCore: { value: new THREE.Color(bm.core) },
        },
        vertexShader: SH.BEAM_VERT, fragmentShader: SH.BEAM_FRAG,
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      }));
      const mesh = new THREE.Mesh(geo, m);
      mesh.position.copy(start).add(end).multiplyScalar(0.5);
      mesh.quaternion.setFromUnitVectors(UP, dir);
      mesh.scale.set(radius, len, radius);
      this.scene.add(mesh);
    };
    make(bm.radius, false);
    make(bm.radius * 3.2, true);

    // glow where the beam leaves the Sun + the node ring around the hero asteroid
    const spriteMat = (color, opacity) => this.#mat(new THREE.SpriteMaterial({
      map: this._glowTex, color: new THREE.Color(color), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity,
    }));
    const drill = new THREE.Sprite(spriteMat(bm.core, this.beam));
    drill.position.copy(start);
    drill.scale.setScalar(this.sunRadius * 0.45);
    this.scene.add(drill);
    const nodeGlow = new THREE.Sprite(spriteMat(bm.nodeColor, 0.9 * this.beam));
    nodeGlow.position.copy(this._anchor);
    nodeGlow.scale.setScalar(S.belt.heroRadius * 5);
    this.scene.add(nodeGlow);
    const ringMat = this.#mat(new THREE.MeshBasicMaterial({ color: new THREE.Color(bm.nodeColor).multiplyScalar(1.4 * this.beam) }));
    const ring = new THREE.Mesh(this.#geo(new THREE.TorusGeometry(S.belt.heroRadius * 1.9, S.belt.heroRadius * 0.07, 8, 64)), ringMat);
    ring.position.copy(this._anchor);
    ring.quaternion.setFromUnitVectors(_d.set(0, 0, 1), dir);
    this.scene.add(ring);
    this._node = { glow: nodeGlow, baseScale: S.belt.heroRadius * 5 };
  }

  // --- arks (light points flying to Mars) ------------------------------------------------------------------------------
  #buildArks() {
    const ak = S.arks;
    const level = clamp01(Number(this.entry.arks) || 0);
    const sources = (this.entry.arksFrom || []).filter((k) => this._planetPos[k] && k !== 'mars');
    const dest = this._planetPos.mars;
    const n = level > 0 ? effectCount(Math.round(level * ak.max), S.gfx.minArks) : 0;
    if (!n || !sources.length || !dest) return;
    const rand = mulberry32(hashString(this.missionId) ^ 0xa4c5);
    const curves = new Float32Array(n * 6);
    const params = new Float32Array(n * 2); // phase, speed
    for (let i = 0; i < n; i++) {
      const src = this._planetPos[sources[i % sources.length]];
      transferParams(curves, i * 6, src, dest, (rand() - 0.5) * ak.lane, (rand() - 0.5) * ak.lift); // [PRO1-3] orbital arc, not a bezier
      params[i * 2] = rand();
      params[i * 2 + 1] = ak.speedMin + (ak.speedMax - ak.speedMin) * rand();
    }
    const total = n * ak.trail;
    const pos = new Float32Array(total * 3); const size = new Float32Array(total); const alpha = new Float32Array(total);
    const g = this.#geo(new THREE.BufferGeometry());
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aSize', new THREE.BufferAttribute(size, 1).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aAlpha', new THREE.BufferAttribute(alpha, 1).setUsage(THREE.DynamicDrawUsage));
    this._arkUniforms = { uPR: { value: 1 }, uColor: { value: new THREE.Color(ak.color) } };
    const m = this.#mat(new THREE.ShaderMaterial({
      uniforms: this._arkUniforms, vertexShader: SH.ARKS_VERT, fragmentShader: SH.ARKS_FRAG,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    const pts = new THREE.Points(g, m);
    pts.frustumCulled = false;
    this.scene.add(pts);
    this._arks = { n, curves, params, pos, size, alpha, geo: g };
  }

  #updateArks() {
    const A = this._arks;
    if (!A) return;
    const ak = S.arks;
    const trail = ak.trail;
    for (let i = 0; i < A.n; i++) {
      const c = i * 6;
      let head;
      let pending = false;
      if (this._arkLaunchS > 0) { // [PRO1] each ark leaves its source at its own time after _arkT0, then flies (and loops) at a faster speed
        const u = this.time - this._arkT0 - A.params[i * 2] * this._arkLaunchS;
        pending = u < 0;
        head = pending ? 0 : (u * A.params[i * 2 + 1] * SP.arks.speedMul) % 1;
      } else head = (A.params[i * 2] * this._arkPhaseMul + Math.max(0, this.time - this._arkT0) * A.params[i * 2 + 1]) % 1; // SOL1: t0 / phase mul = 0 / 1
      for (let k = 0; k < trail; k++) {
        if (pending) { A.alpha[i * trail + k] = 0; continue; }
        const j = i * trail + k;
        const t = head - k * ak.trailStep;
        if (t <= 0) { A.alpha[j] = 0; continue; }
        transferPoint(_a, A.curves, c, t);
        A.pos[j * 3] = _a.x; A.pos[j * 3 + 1] = _a.y; A.pos[j * 3 + 2] = _a.z;
        const fade = smoothstep(0, 0.06, t) * (1 - smoothstep(0.9, 1, t));
        A.alpha[j] = fade * (1 - k / trail) * this._arkLevel * this._arkAlphaMul;
        A.size[j] = ak.size * (1 - 0.6 * k / trail) * this._arkSizeMul;
      }
    }
    A.geo.attributes.position.needsUpdate = true;
    A.geo.attributes.aSize.needsUpdate = true;
    A.geo.attributes.aAlpha.needsUpdate = true;
  }

  // --- [PRO1] prologue: faint Sun → Mercury beam, shot list ------------------------------------------------------------
  /** Faint flickering HELIOVRT beam from the Sun to Mercury (no label); intensity is driven by the beam window in #updatePrologue. */
  #buildMercuryBeam() {
    const bw = this._proData.beamMercury;
    const mp = this._planetPos.mercury;
    if (!bw || !mp) return;
    const bm = S.beam;
    const pc = this._proData.beamStyle || {};
    const dir = _a.copy(mp).normalize();
    const start = _b.copy(dir).multiplyScalar(S.sun.radius * (Number(pc.startFrac) || SP.scene.beamStartFrac));
    const end = _c.copy(mp).addScaledVector(dir, -S.planets.mercury.radius * (Number(pc.endGap) || SP.scene.beamEndGap));
    const len = start.distanceTo(end);
    const geo = this.#geo(new THREE.CylinderGeometry(1, 1, 1, 20, 1, true));
    const radius = Number(pc.radius) || bm.radius * SP.scene.beamRadiusMul;
    this._beamMercury = { mats: [], bases: [], meshes: [] };
    const make = (r, halo) => {
      const m = this.#mat(new THREE.ShaderMaterial({
        uniforms: {
          uTime: this.#timeUniform(), uIntensity: { value: 0 },
          uPulses: { value: bm.pulses }, uSpeed: { value: bm.speed }, uFlicker: { value: 1 }, uHalo: { value: halo ? 1 : 0 },
          uColor: { value: new THREE.Color(bm.color) }, uCore: { value: new THREE.Color(bm.core) },
        },
        vertexShader: SH.BEAM_VERT, fragmentShader: SH.BEAM_FRAG,
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      }));
      const mesh = new THREE.Mesh(geo, m);
      mesh.position.copy(start).add(end).multiplyScalar(0.5);
      mesh.quaternion.setFromUnitVectors(UP, dir);
      mesh.scale.set(r, len, r);
      mesh.visible = false;
      this.scene.add(mesh);
      this._beamMercury.mats.push(m);
      this._beamMercury.bases.push((Number(pc.intensity) || bm.intensity * SP.scene.beamIntensityMul) * (halo ? SP.scene.beamHaloMul : 1));
      this._beamMercury.meshes.push(mesh);
    };
    make(radius, false);
    make(radius * SP.scene.beamHaloRadiusMul, true);
  }

  /** Dashed planned routes (source planets → Mars) as ONE LineSegments (draw range = draw-in) + one Points object (source markers). */
  #buildRoutes() {
    const R = SP.routes;
    const from = (this._proData.routesFrom || []).filter((k) => this._planetPos[k] && k !== 'mars');
    const dest = this._planetPos.mars;
    if (!from.length || !dest) return;
    const nR = from.length; const D = R.dashes; const sub = R.subSegs;
    const cs = new Float32Array(nR * 6);
    for (let r = 0; r < nR; r++) transferParams(cs, r * 6, this._planetPos[from[r]], dest, 0, 0);
    const arr = new Float32Array(D * nR * sub * 6);
    let w = 0;
    for (let d = 0; d < D; d++) {
      for (let r = 0; r < nR; r++) {
        for (let j = 0; j < sub; j++) {
          for (let e = 0; e < 2; e++) {
            transferPoint(_a, cs, r * 6, (d + (R.dashFrac * (j + e)) / sub) / D);
            arr[w++] = _a.x; arr[w++] = R.y; arr[w++] = _a.z;
          }
        }
      }
    }
    const g = this.#geo(new THREE.BufferGeometry());
    g.setAttribute('position', new THREE.BufferAttribute(arr, 3));
    g.setDrawRange(0, 0);
    const mat = this.#mat(new THREE.LineBasicMaterial({
      color: new THREE.Color(R.color), transparent: true, opacity: R.opacity, depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    const lines = new THREE.LineSegments(g, mat);
    lines.frustumCulled = false;
    lines.visible = false;
    this.scene.add(lines);
    const mp = new Float32Array(nR * 3);
    for (let r = 0; r < nR; r++) {
      const p = this._planetPos[from[r]];
      mp[r * 3] = p.x; mp[r * 3 + 1] = p.y + S.planets[from[r]].radius * R.markerLift; mp[r * 3 + 2] = p.z;
    }
    const mg = this.#geo(new THREE.BufferGeometry());
    mg.setAttribute('position', new THREE.BufferAttribute(mp, 3));
    const mm = this.#mat(new THREE.PointsMaterial({
      map: this._glowTex, color: new THREE.Color(R.markerColor), size: R.markerSize, sizeAttenuation: true,
      transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    const markers = new THREE.Points(mg, mm);
    markers.frustumCulled = false;
    markers.visible = false;
    this.scene.add(markers);
    this._routes = { lines, markers, markerMat: mm, geo: g, segTotal: D * nR * sub };
  }

  /** Resolves the shot list (poses → world positions, carried sun / heat / ark levels) – once, after the planets exist. */
  #initPrologue() {
    const d = this._proData;
    const posOf = (key) => (key === 'sun' ? ORIGIN : (this._planetPos[key] || ORIGIN));
    const pose = (src) => {
      const tgt = new THREE.Vector3().copy(posOf(src.target));
      const radial = new THREE.Vector3(tgt.x, 0, tgt.z);
      if (radial.lengthSq() < 1e-6) radial.set(1, 0, 0);
      radial.normalize();
      const tangent = new THREE.Vector3(-radial.z, 0, radial.x);
      const ce = Math.cos(src.elev);
      const pos = new THREE.Vector3().copy(radial).multiplyScalar(Math.cos(src.az) * ce)
        .addScaledVector(tangent, Math.sin(src.az) * ce).addScaledVector(UP, Math.sin(src.elev)).multiplyScalar(src.dist).add(tgt);
      return { tgt, pos };
    };
    const camDef = SP.scene.defaultPose;
    const n = this._heatList.length;
    const mul = Number(d.sunVisualMul) || 1;
    const P = { shots: [], idx: 0, mul, beam: null };
    let prevTo = camDef;
    let sunCur = 0; let arkCur = 0; let routeCur = 0;
    const heatCur = new Float32Array(n);
    let t0 = 0;
    for (const sh of d.shots) {
      const cam = sh.camera || {};
      const to = { ...prevTo, ...(cam.to || {}) };
      const from = { ...prevTo, ...(cam.from || {}) };
      const a = pose(from); const b = pose(to);
      const heatA = new Float32Array(n); const heatB = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const h = sh.heat?.[this._heatList[i].key];
        heatA[i] = Array.isArray(h) ? clamp01(h[0]) : heatCur[i];
        heatB[i] = Array.isArray(h) ? clamp01(h[1]) : heatA[i];
        heatCur[i] = heatB[i];
      }
      const sunA = Array.isArray(sh.sun) ? Number(sh.sun[0]) || 0 : sunCur;
      const sunB = Array.isArray(sh.sun) ? Number(sh.sun[1]) || 0 : sunA;
      const arkA = Array.isArray(sh.arks) ? clamp01(sh.arks[0]) : arkCur;
      const arkB = Array.isArray(sh.arks) ? clamp01(sh.arks[1]) : arkA;
      const routeA = Array.isArray(sh.routes) ? clamp01(sh.routes[0]) : routeCur;
      const routeB = Array.isArray(sh.routes) ? clamp01(sh.routes[1]) : routeA;
      if (arkB > 0 && P.arkStart === undefined) P.arkStart = t0;
      const dur = Math.max(0.01, Number(sh.durationS) || 1);
      P.shots.push({
        t0, t1: t0 + dur, dur, moveS: Math.max(0.01, Number(sh.moveS) || dur), ease: clamp01(sh.ease ?? SP.camera.ease),
        lift: Number(sh.lift) || 0, fromPos: a.pos, fromTgt: a.tgt, toPos: b.pos, toTgt: b.tgt,
        sunA, sunB, heatA, heatB, arkA, arkB, routeA, routeB,
      });
      sunCur = sunB; arkCur = arkB; routeCur = routeB; prevTo = to; t0 += dur;
    }
    this._arkT0 = P.arkStart ?? 0;
    this._arkPhaseMul = Number(d.arkPhaseMul) || 1;
    this._arkLaunchS = SP.arks.launchSpreadS; this._arkSizeMul = SP.arks.sizeMul; this._arkAlphaMul = SP.arks.alphaMul;
    if (d.beamMercury) P.beam = { t0: Number(d.beamMercury.atS) || 0, t1: (Number(d.beamMercury.atS) || 0) + (Number(d.beamMercury.durS) || SP.scene.beamDefaultDurS), fade: Math.max(SP.scene.beamMinFadeS, Number(d.beamMercury.fadeS) || SP.scene.beamDefaultFadeS) };
    this._sunMaxV = clamp01(this.sun);
    this._sunC0 = sunColors(0);
    this._sunC1 = sunColors(this._sunMaxV);
    this._pro = P;
  }

  /** Sun radius / colours / activity for the visual sun value v (0..sunMaxV) – no allocations. */
  #applySun(v) {
    const R = S.sun.radius * (1 + v * S.sun.growth);
    this.sunRadius = R;
    this._sunMesh.scale.setScalar(R);
    this._coronaMesh.scale.setScalar(R * S.sun.coronaHalf);
    const f = this._sunMaxV > 0 ? clamp01(v / this._sunMaxV) : 1;
    const c0 = this._sunC0; const c1 = this._sunC1; const su = this._sunU; const cu = this._coronaU;
    su.uColA.value.copy(c0.a).lerp(c1.a, f);
    su.uColB.value.copy(c0.b).lerp(c1.b, f);
    su.uColC.value.copy(c0.c).lerp(c1.c, f);
    su.uSpots.value = smoothstep(S.sun.spotsFrom, S.sun.spotsFull, v);
    cu.uFlare.value = smoothstep(S.sun.flareFrom, S.sun.flareFull, v);
    cu.uEdge.value.copy(c0.corona).lerp(c1.corona, f);
    cu.uCore.value.copy(c0.a).lerp(c0.corona, 0.5).lerp(_col.copy(c1.a).lerp(c1.corona, 0.5), f);
    cu.uFlareCol.value.copy(c0.flare).lerp(c1.flare, f);
  }

  #updatePrologue() {
    const P = this._pro;
    if (!P) return;
    const t = this.time;
    while (P.idx < P.shots.length - 1 && t >= P.shots[P.idx].t1) P.idx++;
    const s = P.shots[P.idx];
    const local = Math.max(0, t - s.t0);
    const lin = clamp01(local / s.dur);
    const mv = clamp01(local / s.moveS);
    const e = mv + (smoothstep(0, 1, mv) - mv) * s.ease;
    const cam = this.camera;
    cam.position.lerpVectors(s.fromPos, s.toPos, e);
    if (s.lift) cam.position.y += s.lift * Math.sin(Math.PI * e);
    _a.lerpVectors(s.fromTgt, s.toTgt, e);
    _m.lookAt(cam.position, _a, UP);
    cam.quaternion.setFromRotationMatrix(_m);
    this.#applySun((s.sunA + (s.sunB - s.sunA) * lin) * P.mul);
    this._arkLevel = s.arkA + (s.arkB - s.arkA) * lin;
    for (let i = 0; i < this._heatList.length; i++) {
      const r = this._heatList[i];
      const L = s.heatA[i] + (s.heatB[i] - s.heatA[i]) * lin;
      const on = L > SP.scene.onEps;
      r.shell.visible = on; r.om.opacity = L;
      if (r.a0) r.a0.uniforms.uIntensity.value = r.a0Base * (1 - L);
      if (r.a1) r.a1.uniforms.uIntensity.value = r.a1Base * L;
      if (r.heat) { r.heat.uniforms.uIntensity.value = r.heatBase * L; r.heatMesh.visible = on; }
    }
    const rt = this._routes;
    if (rt) {
      const p = s.routeA + (s.routeB - s.routeA) * lin;
      const on = p > SP.scene.onEps;
      rt.lines.visible = on; rt.markers.visible = on;
      if (on) {
        rt.geo.setDrawRange(0, Math.floor(p * rt.segTotal) * 2);
        rt.markerMat.opacity = SP.routes.markerOpacity * smoothstep(0, SP.routes.markerRampP, p);
      }
    }
    const bm = this._beamMercury;
    if (bm && P.beam) {
      const b = P.beam;
      const env = smoothstep(b.t0, b.t0 + b.fade, t) * (1 - smoothstep(b.t1 - b.fade, b.t1, t));
      for (let i = 0; i < bm.mats.length; i++) {
        bm.mats[i].uniforms.uIntensity.value = bm.bases[i] * env;
        bm.meshes[i].visible = env > SP.scene.onEps;
      }
    }
  }

  /** Scene position of a planet / the moon (static; null when unknown) – the prologue overlay projects its labels from it. */
  planetPosition(key) { return this._planetPos[key] || null; }
  planetRadius(key) { return (S.planets[key] || S.planets.earth).radius; }

  // --- focus + camera -----------------------------------------------------------------------------------------------
  #resolveFocus() {
    const key = this.focusKey;
    if (key === 'belt') { this.focusPos.copy(this._anchor); this.focusRadius = S.belt.heroRadius; return; }
    if (key === 'moon' && this._planetPos.moon) { this.focusPos.copy(this._planetPos.moon); this.focusRadius = S.moon.radius * 2.2; return; }
    const pos = this._planetPos[key] || this._planetPos.earth;
    this.focusPos.copy(pos);
    this.focusRadius = (S.planets[key] || S.planets.earth).radius;
  }

  #spherePoint(out, dist, elev, az) {
    return out.set(Math.cos(az) * Math.cos(elev) * dist, Math.sin(elev) * dist, Math.sin(az) * Math.cos(elev) * dist);
  }

  #buildCameraPath() {
    const cam = S.camera;
    const f = this.focusPos;
    const az = Math.atan2(f.z, f.x);
    this.#spherePoint(this._p0, cam.startDist, cam.startElev, az + cam.startAzOffset);
    this.#spherePoint(this._p1, cam.midDist, cam.midElev, az + cam.midAzOffset);
    const radial = _a.set(f.x, 0, f.z).normalize();
    const tangent = _b.set(-radial.z, 0, radial.x);
    const dir = _c.copy(radial).multiplyScalar(1 - cam.focusSide).addScaledVector(tangent, cam.focusSide).addScaledVector(UP, cam.focusUp).normalize();
    this._dir.copy(dir);
    // Sun left or right of the planet seen from the end position → the planet goes to the other side of the frame
    _d.copy(f).add(dir);                                   // a camera position along dir (distance irrelevant for the side)
    _b.copy(f).sub(_d).cross(UP);                          // camera right
    this._sunLeft = _a.copy(ORIGIN).sub(_d).dot(_b) < 0;
    this.#fitFrame();
  }

  /**
   * [SOL1-2] End framing for the current aspect: planet NDC position (away from the Sun), camera distance so that
   * planet + reticle ring + label stay inside the safe zone. Sets _offset, _p2, _p3, _qYaw, _qPitch.
   */
  #fitFrame() {
    const cam = S.camera;
    const rt = S.reticle;
    const w = this._vw; const h = this._vh;
    const tanY = Math.tan(THREE.MathUtils.degToRad(S.render.fov) / 2);
    const tanX = tanY * (w / h);
    const padX = (rt.ringPadPx * 2) / w; const padY = (rt.ringPadPx * 2) / h;
    const labelX = ((rt.labelGapPx + this._labelPx) * 2) / w;
    const sign = this._sunLeft ? 1 : -1;     // planet on the side away from the Sun
    const prefLeft = sign > 0;                // label towards the screen centre
    let size = cam.frameSize;
    let px = 0; let py = 0; let labelLeft = prefLeft; let alpha = 0;
    for (let guard = 0; guard < 64; guard++) {
      alpha = Math.atan(size * tanY);         // angular radius that gives `size` (NDC of the height) on the axis
      const hx0 = (Math.tan(alpha) / tanX) * rt.ringScale + padX;
      const hy0 = size * rt.ringScale + padY;
      const ylo = Math.max(cam.safeBottom + hy0, -cam.frameMaxY); const yhi = Math.min(cam.safeTop - hy0, cam.frameMaxY);
      let ok = false;
      if (ylo <= yhi) {
        py = Math.min(yhi, Math.max(ylo, cam.framePlanetY));
        for (let k = 0; k < 2 && !ok; k++) {
          const left = k === 0 ? prefLeft : !prefLeft;
          const lo = Math.max(-cam.safeX + hx0 + (left ? labelX : 0), -cam.frameMaxX);
          const hi = Math.min(cam.safeX - hx0 - (left ? 0 : labelX), cam.frameMaxX);
          if (lo > hi) continue;
          px = Math.min(hi, Math.max(lo, sign * cam.framePlanetX));
          // exact extents off-axis (perspective stretches an off-centre sphere)
          const tx = Math.atan(px * tanX); const ty = Math.atan(py * tanY);
          const x0 = Math.tan(tx - alpha) / tanX; const x1 = Math.tan(tx + alpha) / tanX;
          const y0 = Math.tan(ty - alpha) / tanY; const y1 = Math.tan(ty + alpha) / tanY;
          const cx = (x0 + x1) / 2; const cy = (y0 + y1) / 2;
          const rx = ((x1 - x0) / 2) * rt.ringScale + padX; const ry = ((y1 - y0) / 2) * rt.ringScale + padY;
          const xl = cx - rx - (left ? labelX : 0); const xr = cx + rx + (left ? 0 : labelX);
          if (xl >= -cam.safeX && xr <= cam.safeX && cy - ry >= cam.safeBottom && cy + ry <= cam.safeTop) { ok = true; labelLeft = left; }
        }
      }
      if (ok || size <= cam.frameSizeFloor) break;
      size = size > cam.frameSizeMin + 1e-6 ? Math.max(cam.frameSizeMin, size - cam.sizeStep) : Math.max(cam.frameSizeFloor, size * 0.9);
    }
    const d = this.focusRadius / Math.sin(alpha);
    this.labelLeft = labelLeft;
    this.frameSize = size;
    this.frameDist = d;
    this.frameNdc.set(px, py);
    this._offset.copy(this._dir).multiplyScalar(d);
    this._p3.copy(this.focusPos).add(this._offset);
    this._p2.copy(this._p3).addScaledVector(this._offset, cam.approachLen);
    this._qYaw.setFromAxisAngle(AXIS_Y, Math.atan(px * tanX));    // turn left → the planet moves right
    this._qPitch.setFromAxisAngle(AXIS_X, -Math.atan(py * tanY)); // look down → the planet moves up
  }

  /** Camera orientation that puts the focus at frameNdc as seen from `pos`. */
  #framedQuat(out, pos) {
    _m.lookAt(pos, this.focusPos, UP);
    return out.setFromRotationMatrix(_m).multiply(this._qYaw).multiply(this._qPitch);
  }

  #updateCamera() {
    const cam = S.camera;
    const camera = this.camera;
    if (this.time < this.moveSeconds) {
      const e = smootherstep(this.time / this.moveSeconds);
      bezier3(camera.position, this._p0, this._p1, this._p2, this._p3, e);
      _m.lookAt(camera.position, ORIGIN, UP);
      _qa.setFromRotationMatrix(_m);
      this.#framedQuat(_qb, camera.position);
      camera.quaternion.slerpQuaternions(_qa, _qb, smoothstep(cam.targetFrom, cam.targetTo, e));
    } else {
      const h = this.time - this.moveSeconds;
      const ease = h - 0.8 * (1 - Math.exp(-h / 0.8));          // starts at zero speed, then constant drift
      _d.copy(this._offset).applyAxisAngle(UP, cam.holdDrift * ease); // same distance → same framing
      camera.position.copy(this.focusPos).add(_d);
      this.#framedQuat(camera.quaternion, camera.position);
    }
  }

  /** Viewport size + pixel ratio (point sprites are sized in CSS px × ratio); refits the end framing. */
  setSize(width, height, pixelRatio) {
    this._vw = Math.max(1, width);
    this._vh = Math.max(1, height);
    this.camera.aspect = this._vw / this._vh;
    this.camera.updateProjectionMatrix();
    if (this._starUniforms) this._starUniforms.uPR.value = pixelRatio;
    if (this._arkUniforms) this._arkUniforms.uPR.value = pixelRatio;
    if (this._built && !this._proData) this.#fitFrame();
  }

  /** [SOL1-2] Width of the planet label in CSS px (measured by the overlay) – part of the framing safe zone. */
  setLabelWidth(px) {
    this._labelPx = Math.max(0, Number(px) || 0);
    if (this._built && !this._proData) this.#fitFrame();
  }

  /** Advances the animation by dt seconds (no allocations). */
  update(dt) {
    this.time += dt;
    const t = this.time;
    for (let i = 0; i < this._uniformsTime.length; i++) this._uniformsTime[i].value = t;
    for (let i = 0; i < this._spinners.length; i++) { const s = this._spinners[i]; s.obj.rotation.y += s.speed * dt; }
    if (this._belt) this._belt.rotation.y += S.belt.spin * dt;
    if (this._node) this._node.glow.scale.setScalar(this._node.baseScale * (0.9 + 0.15 * Math.sin(t * 3.1)));
    this.#updateArks();
    if (this._proData) this.#updatePrologue(); else this.#updateCamera();
    if (this._corona) this._corona.quaternion.copy(this.camera.quaternion);
    const sunDist = Math.max(this.sunRadius * 1.01, this.camera.position.length());
    const sunPx = (this.sunRadius / (sunDist * this._tanHalfY)) * (this._vh / 2);
    this._sunDetail.value = smoothstep(S.sun.detailFromPx, S.sun.detailFullPx, sunPx) * this._detailMul;
  }

  /** Caption value: Sun radius growth in percent. */
  get sunPercent() { return Math.round(this.sun * S.sun.growth * 100); }

  dispose() {
    this.scene.traverse((o) => { if (o.isInstancedMesh || o.isLight) o.dispose?.(); });
    this.scene.clear();
    for (const g of this._geos) g.dispose();
    for (const m of this._mats) m.dispose();
    for (const t of this._texs) t.dispose();
    this._geos.length = 0; this._mats.length = 0; this._texs.length = 0;
    this._spinners.length = 0; this._uniformsTime.length = 0;
    this._arks = null; this._belt = null; this._corona = null; this._node = null;
    this._heatList.length = 0; this._pro = null; this._beamMercury = null; this._routes = null;       // [PRO1]
    this._sunMesh = null; this._coronaMesh = null; this._sunU = null; this._coronaU = null; this._sunC0 = null; this._sunC1 = null;
  }
}
