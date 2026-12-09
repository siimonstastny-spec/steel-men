// STEEL MEN: Crew - procedural rocks of an asteroid map (block C52; RTS models of rock ridges / boulders are missing,
// docs/models-backlog.md "Kotviště"): a few seeded low-poly boulder shapes (deformed icosahedra, flat faces) placed many
// times and merged once into ONE mesh with vertex colours - one draw call. Visual only: the simulation knows nothing of
// them (the rifts' collision is the arena's `rifts` boxes in `obstacles`).
//
//   const rocks = new MapRocks({ arena, catalog, colors: env.rocks, curve: env.ground.curve,
//     detail: mapGraphics().backdropDetail, cfg: MAP_ROCKS });
//   scene.add(rocks.mesh);  ...  rocks.setShadows(true);  rocks.dispose();
//
// arena.rocks = { seed?, horizon: true (ring of ridges and boulders beyond the edge), rifts: true (small boulders along
// the long edges inside the rift boxes) }. Horizon rocks stand on the curved ground (groundDrop) and never inside a
// backdrop piece; their number follows GRAPHICS.map.backdropDetail (MAP_ROCKS.share), the rift rims are always built.
// Built once at load: no per-frame work.
import * as THREE from 'three';
import { Rng } from '../../sim/Rng.js';
import { groundDrop, placementBounds } from './mapLayout.js';

const _n = new THREE.Vector3();
const _c = new THREE.Color();
const _base = new THREE.Color();
const _dark = new THREE.Color();
const _light = new THREE.Color();

/** Seeded boulder shape: unit icosahedron, every corner pushed in / out (shared corners move together), face normals */
function boulderShape(rng, subdivisions, jitter) {
  const geometry = new THREE.IcosahedronGeometry(1, subdivisions);   // non-indexed: 3 vertices per face
  const pos = geometry.attributes.position;
  const moved = new Map();
  for (let i = 0; i < pos.count; i++) {
    const key = `${pos.getX(i).toFixed(4)},${pos.getY(i).toFixed(4)},${pos.getZ(i).toFixed(4)}`;
    let k = moved.get(key);
    if (k === undefined) moved.set(key, k = 1 + (rng.next() - 0.5) * 2 * jitter);
    pos.setXYZ(i, pos.getX(i) * k, pos.getY(i) * k, pos.getZ(i) * k);
  }
  geometry.computeVertexNormals();   // non-indexed: one normal per face (flat, low-poly look)
  const out = { position: Float32Array.from(pos.array), normal: Float32Array.from(geometry.attributes.normal.array) };
  geometry.dispose();
  return out;
}

export class MapRocks {
  /**
   * @param {object} opts
   * @param {object} opts.arena     arena data (rocks, rifts, backdrop, size)
   * @param {object} opts.catalog   data/mapPieces.json (bounds of the backdrop pieces)
   * @param {{ base: number, dark: number, light: number }} opts.colors  MAP_SETTINGS.<setting>.rocks
   * @param {object|null} opts.curve  ground curve (MAP_SETTINGS ground.curve) or null = flat
   * @param {number} opts.detail    GRAPHICS.map.backdropDetail (1..3)
   * @param {object} opts.cfg       MAP_ROCKS
   */
  constructor({ arena, catalog, colors, curve, detail, cfg }) {
    const spec = arena.rocks ?? {};
    const rng = new Rng(spec.seed ?? cfg.seed);   // the view's look only, never the simulation's generator
    this.shapes = [];
    for (let i = 0; i < cfg.variants; i++) this.shapes.push(boulderShape(rng, cfg.subdivisions, cfg.jitter));
    _base.set(colors.base);
    _dark.set(colors.dark);
    _light.set(colors.light);
    this.cfg = cfg;
    this.curve = curve;
    this.rocks = [];   // { x, z, r, v } before merging
    this.half = arena.size / 2;
    if (spec.horizon) {
      const share = cfg.share[Math.max(0, Math.min(cfg.share.length - 1, (detail ?? 1) - 1))];
      const avoid = (arena.backdrop ?? []).map((b) => placementBounds(catalog, b));
      this.#horizon(rng, share, avoid);
    }
    if (spec.rifts) this.#rims(rng, arena.rifts ?? []);
    this.geometry = this.#merge(rng);
    this.material = new THREE.MeshLambertMaterial({ vertexColors: true });
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.name = 'mapRocks';
    this.mesh.matrixAutoUpdate = false;
    this.stats = { rocks: this.rocks.length, triangles: this.geometry.attributes.position.count / 3 };
    this.rocks = null;
    this.shapes = null;   // merged: the shapes are no longer needed
  }

  /** Horizontal reach of a boulder of radius r (largest stretch x outward vertex noise) */
  #extent(r) {
    return r * this.cfg.stretch[1] * (1 + this.cfg.jitter);
  }

  /** Point of the ring beyond the edge: side 0..3, position along it, distance t from the edge */
  #ringPoint(rng, out) {
    const H = this.cfg.horizon;
    const t = H.inner + (H.outer - H.inner) * Math.pow(rng.next(), H.edgeBias);   // a few more near the edge
    const d = this.half + t;
    const u = (rng.next() * 2 - 1) * d;
    const side = rng.int(4);
    out.x = side === 0 ? u : side === 1 ? u : side === 2 ? d : -d;
    out.z = side === 0 ? -d : side === 1 ? d : u;
    out.dir = side < 2 ? 0 : Math.PI / 2;   // along the side
  }

  /** The whole boulder (its reach) inside the ring (edge + inner .. edge + outer) and clear of the backdrop pieces */
  #free(x, z, r, avoid) {
    const H = this.cfg.horizon;
    const ext = this.#extent(r);
    const m = Math.max(Math.abs(x), Math.abs(z)) - this.half;
    if (m - ext < H.inner || m + ext > H.outer) return false;
    for (const b of avoid) {
      const k = H.keepOut + ext;
      if (x > b.minX - k && x < b.maxX + k && z > b.minZ - k && z < b.maxZ + k) return false;
    }
    return true;
  }

  #horizon(rng, share, avoid) {
    const H = this.cfg.horizon;
    const p = { x: 0, z: 0, dir: 0 };
    const ridges = Math.round(H.ridges * share);
    for (let i = 0; i < ridges; i++) {
      this.#ringPoint(rng, p);
      const length = H.ridgeLength[0] + rng.next() * (H.ridgeLength[1] - H.ridgeLength[0]);
      const rMax = H.ridgeRadius[0] + rng.next() * (H.ridgeRadius[1] - H.ridgeRadius[0]);
      let dir = p.dir + (rng.next() < 0.5 ? 0 : Math.PI) + (rng.next() - 0.5) * H.ridgeWander;
      let x = p.x, z = p.z, s = 0;
      while (s < length) {
        // largest in the middle of the ridge
        const r = rMax * (H.ridgeProfile[0] + H.ridgeProfile[1] * Math.sin(Math.PI * Math.min(1, s / length)))
          * (H.radiusJitter[0] + rng.next() * (H.radiusJitter[1] - H.radiusJitter[0]));
        if (this.#free(x, z, r, avoid)) this.rocks.push({ x, z, r, v: rng.int(this.shapes.length) });
        const step = Math.max(1, r * H.ridgeStep);
        dir += (rng.next() - 0.5) * H.ridgeWander;
        x += Math.cos(dir) * step;
        z += Math.sin(dir) * step;
        s += step;
      }
    }
    const boulders = Math.round(H.boulders * share);
    for (let i = 0; i < boulders; i++) {
      const r = H.boulderRadius[0] + Math.pow(rng.next(), H.boulderBias) * (H.boulderRadius[1] - H.boulderRadius[0]);
      for (let t = 0; t < H.tries; t++) {
        this.#ringPoint(rng, p);
        if (!this.#free(p.x, p.z, r, avoid)) continue;
        this.rocks.push({ x: p.x, z: p.z, r, v: rng.int(this.shapes.length) });
        break;
      }
    }
  }

  /**
   * Small boulders along both long edges inside each rift box (the box keeps the mech away from them): the whole
   * boulder (its reach) stays inside the box, also at the ends of a segment (bridge gap, wall)
   */
  #rims(rng, rifts) {
    const R = this.cfg.rim;
    const J = R.spacingJitter;
    for (const rift of rifts) {
      const alongX = rift.w >= rift.d;
      const len = alongX ? rift.w : rift.d;
      const halfDepth = (alongX ? rift.d : rift.w) / 2;
      for (const sideSign of [-1, 1]) {
        let s = this.#extent(R.radius[1]);
        while (true) {
          const r = R.radius[0] + rng.next() * (R.radius[1] - R.radius[0]);
          const ext = this.#extent(r);
          if (s < ext) s = ext;
          if (s > len - ext) break;
          const off = Math.min(halfDepth - R.inset, halfDepth - ext);
          const a = -len / 2 + s, b = sideSign * Math.max(0, off - rng.next() * r * R.inward);
          this.rocks.push({ x: rift.x + (alongX ? a : b), z: rift.z + (alongX ? b : a), r, v: rng.int(this.shapes.length) });
          s += R.spacing * (J[0] + rng.next() * (J[1] - J[0]));
        }
      }
    }
  }

  /** All rocks into one geometry: scaled / turned shape, set on the (curved) ground, sunk a bit, vertex tones */
  #merge(rng) {
    const cfg = this.cfg;
    const per = this.shapes[0].position.length;
    const count = this.rocks.length;
    const pos = new Float32Array(count * per);
    const nor = new Float32Array(count * per);
    const col = new Float32Array(count * per);
    let o = 0;
    for (const rock of this.rocks) {
      const shape = this.shapes[rock.v];
      const sx = rock.r * (cfg.stretch[0] + rng.next() * (cfg.stretch[1] - cfg.stretch[0]));
      const sz = rock.r * (cfg.stretch[0] + rng.next() * (cfg.stretch[1] - cfg.stretch[0]));
      const sy = rock.r * (cfg.flatten[0] + rng.next() * (cfg.flatten[1] - cfg.flatten[0]));
      const yaw = rng.next() * Math.PI * 2;
      const cy = Math.cos(yaw), syaw = Math.sin(yaw);
      const tone = cfg.tone[0] + rng.next() * (cfg.tone[1] - cfg.tone[0]);
      // centre so that the share `sink` of the height (2 sy) lies under the ground
      const y0 = -groundDrop(rock.x, rock.z, this.curve) + sy * (1 - 2 * cfg.sink);
      for (let i = 0; i < per; i += 3) {
        const lx = shape.position[i] * sx, ly = shape.position[i + 1] * sy, lz = shape.position[i + 2] * sz;
        pos[o + i] = rock.x + lx * cy + lz * syaw;
        pos[o + i + 1] = y0 + ly;
        pos[o + i + 2] = rock.z - lx * syaw + lz * cy;
        // normal of a scaled shape: divide by the scale, then turn
        _n.set(shape.normal[i] / sx, shape.normal[i + 1] / sy, shape.normal[i + 2] / sz).normalize();
        nor[o + i] = _n.x * cy + _n.z * syaw;
        nor[o + i + 1] = _n.y;
        nor[o + i + 2] = -_n.x * syaw + _n.z * cy;
        // dusty light tops, dark undersides
        _c.copy(_base);
        if (_n.y > 0) _c.lerp(_light, _n.y * cfg.topLight);
        else _c.lerp(_dark, -_n.y);
        col[o + i] = _c.r * tone;
        col[o + i + 1] = _c.g * tone;
        col[o + i + 2] = _c.b * tone;
      }
      o += per;
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geometry.computeBoundingSphere();
    return geometry;
  }

  /** Cast / receive the static sun shadows (the material recompiles once) */
  setShadows(on) {
    this.mesh.castShadow = on;
    this.mesh.receiveShadow = on;
  }

  dispose() {
    this.mesh.removeFromParent();
    this.geometry.dispose();
    this.material.dispose();
  }
}
