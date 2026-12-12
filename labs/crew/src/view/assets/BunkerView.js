// STEEL MEN: Crew - the look of the team bunkers (block C68): the sunken hangar (walls, berm, floor, ramps, rails,
// roof), the lift shafts with their platforms and light rims, and the light barriers in the doorways. Visual only: the
// geometry comes from the prepared arena (src/sim/barriers.js: world.arena.boxes in obstacles with `bunker`, grounds,
// roofs, barriers; world.arena.bunkers for the bays) and the lift state from the simulation (reinforce.js).
//
//   const bunkers = BunkerView.create({ scene, sim });   // null when the arena has no bunker geometry / bays
//   bunkers.attachGround(materials);  // the terrain's materials (MapGround.materials(), ArenaView's grey ground):
//                                     // they skip the pixels over the sunken floor and ramps (stencil bit 1)
//   bunkers.onImpact(x, y, z);        // IMPACT / MISSILE_HIT / MELEE_HIT of SURFACE.WALL: flash the barrier hit there
//   bunkers.update(dt);               // platforms, rims, barrier shimmer / flash (no allocation)
//   bunkers.dispose();
//
// The terrain is one plane at y = 0, so the sunken parts would hide under it. Stencil (renderer stencil buffer on, the
// three.js default): quads over the floor + ramps (renderOrder HOLE_ORDER, no colour, no depth) write bit 1, the terrain
// materials draw only where bit 1 is clear; discs over the shafts write bit 2 and the floor draws only where bit 2 is clear.
// Draw calls: structure 1 (all walls, berm, rails, roofs, ramps of both bunkers merged, vertex colours), floor 1,
// stencil 2, shafts 3 (instanced tube, platform, rim), barriers 1 (instanced). No point lights, no shadows.
import * as THREE from 'three';
import { BUNKER_VIEW } from '../../config.js';
import { mapGraphics, onGraphicsChange } from '../../core/Graphics.js';
import { barrierIndexAt, groundAt } from '../../sim/barriers.js';
import { PHASE } from '../../sim/ArenaSim.js';   // [C76] Defense round over: the lift stands

const HOLE_ORDER = -10;        // stencil writers draw before every opaque mesh
const BIT_TERRAIN = 1;         // stencil bit: no terrain here (sunken floor / ramp)
const BIT_SHAFT = 2;           // stencil bit: no floor here (open shaft)

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _p = new THREE.Vector3();
const _c = new THREE.Color();

/** Growing vertex buffer (build time only) */
class Mesher {
  constructor() { this.pos = []; this.nor = []; this.col = []; this.idx = []; }
  get count() { return this.pos.length / 3; }
  /** Quad a-b-c-d (counter-clockwise seen from the normal's side), flat colour */
  quad(a, b, c, d, n, color) {
    const i = this.count;
    for (const v of [a, b, c, d]) { this.pos.push(v[0], v[1], v[2]); this.nor.push(n[0], n[1], n[2]); this.col.push(color.r, color.g, color.b); }
    this.idx.push(i, i + 1, i + 2, i, i + 2, i + 3);
  }
  /** Axis-aligned box, all six faces */
  box(b, color) {
    const { minX: x0, maxX: x1, minY: y0, maxY: y1, minZ: z0, maxZ: z1 } = b;
    this.quad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], [0, 1, 0], color);    // top
    this.quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [0, -1, 0], color);   // bottom
    this.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1], color);    // +z
    this.quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [0, 0, -1], color);   // -z
    this.quad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [1, 0, 0], color);    // +x
    this.quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [-1, 0, 0], color);   // -x
  }
  geometry(colors = true) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    if (colors) g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setIndex(this.idx);
    return g;
  }
}

/** Height of a ground piece at (x, z), as barriers.js (corners of the quads) */
function pieceHeight(g, x, z) {
  if (g.a0 === g.a1) return g.y0;
  const u = Math.min(1, Math.max(0, ((g.axis === 0 ? x : z) - g.a0) / (g.a1 - g.a0)));
  return g.y0 + (g.y1 - g.y0) * u;
}

/** Top quad of a ground piece lifted by `lift` (y from pieceHeight, or the fixed y when given) */
function groundQuad(mesher, g, lift, color, fixedY = null) {
  const y = (x, z) => (fixedY ?? pieceHeight(g, x, z)) + lift;
  mesher.quad([g.minX, y(g.minX, g.maxZ), g.maxZ], [g.maxX, y(g.maxX, g.maxZ), g.maxZ],
    [g.maxX, y(g.maxX, g.minZ), g.minZ], [g.minX, y(g.minX, g.minZ), g.minZ], [0, 1, 0], color);
}

function stencilWriter(bit) {
  return new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, stencilWrite: true, stencilRef: bit,
    stencilWriteMask: bit, stencilFunc: THREE.AlwaysStencilFunc, stencilZPass: THREE.ReplaceStencilOp });
}

/** A material draws only where `bit` is clear */
function skipBit(mat, bit) {
  mat.stencilWrite = true;
  mat.stencilRef = bit;
  mat.stencilFuncMask = bit;
  mat.stencilWriteMask = 0;
  mat.stencilFunc = THREE.NotEqualStencilFunc;
  mat.needsUpdate = true;
}

export class BunkerView {
  /** A BunkerView for the sim's arena, or null when it has no bunker geometry and no bays */
  static create({ scene, sim }) {
    const a = sim.world.arena;
    const any = (a.barriers?.length ?? 0) + (a.roofs?.length ?? 0) + (a.grounds?.length ?? 0) > 0
      || a.obstacles.some((o) => o.bunker !== undefined) || (a.bunkers?.length ?? 0) > 0;
    return any ? new BunkerView({ scene, sim }) : null;
  }

  constructor({ scene, sim }) {
    this.sim = sim;
    this.arena = sim.world.arena;
    this.group = new THREE.Group();
    this.group.name = 'bunkers';
    this.disposables = [];
    this.groundMats = [];
    this.time = 0;
    const cfg = BUNKER_VIEW;
    this.#buildStructure(cfg);
    this.#buildBays(cfg);
    this.#buildBarriers(cfg);
    this.glow = mapGraphics().glow;
    this.offGraphics = onGraphicsChange(() => { this.glow = mapGraphics().glow; });
    scene.add(this.group);
  }

  #keep(...things) { this.disposables.push(...things); return things[0]; }

  /** Walls, berm, rails, roofs and ramps merged; the flat floors apart (they skip the open shafts) */
  #buildStructure(cfg) {
    const a = this.arena;
    const solid = new Mesher();
    const floor = new Mesher();
    const holes = new Mesher();
    const style = (i) => cfg.styles[Math.min(cfg.styles.length - 1, Math.max(0, i ?? 0))];
    for (const o of a.obstacles) {
      if (o.bunker === undefined) continue;
      const st = style(o.style);
      _c.set(o.kind === 'berm' ? st.berm : o.kind === 'rail' ? cfg.colors.rail : st.wall);
      solid.box(o, _c);
    }
    for (const r of a.roofs ?? []) { _c.set(style(r.style).roof); solid.box(r, _c); }
    for (const g of a.grounds ?? []) {
      if (g.ramp) { _c.set(cfg.colors.ramp); groundQuad(solid, g, 0, _c); } else { _c.set(cfg.colors.floor); groundQuad(floor, g, 0, _c); }
      groundQuad(holes, g, cfg.holeLift, _c, 0);   // stencil quad on the terrain plane
    }
    if (solid.count > 0) {
      const mat = this.#keep(new THREE.MeshLambertMaterial({ vertexColors: true }));
      this.group.add(new THREE.Mesh(this.#keep(solid.geometry()), mat));
    }
    if (floor.count > 0) {
      const mat = this.#keep(new THREE.MeshLambertMaterial({ vertexColors: true }));
      skipBit(mat, BIT_SHAFT);
      this.group.add(new THREE.Mesh(this.#keep(floor.geometry()), mat));
    }
    if (holes.count > 0) {
      const mesh = new THREE.Mesh(this.#keep(holes.geometry(false)), this.#keep(stencilWriter(BIT_TERRAIN)));
      mesh.renderOrder = HOLE_ORDER;
      this.group.add(mesh);
    }
  }

  /** Lift shafts (prepared bunkers of the team deathmatch): tube, platform and rim per bay, instanced */
  #buildBays(cfg) {
    const bunkers = this.arena.bunkers ?? [];
    this.bays = [];
    for (const b of bunkers) {
      if (!b) continue;
      for (let i = 0; i < b.bays.length; i++) {
        const bay = b.bays[i];
        this.bays.push({ team: b.team, index: i, x: bay.x, z: bay.z, r: b.radius, y: groundAt(this.arena, bay.x, bay.z) });
      }
    }
    const n = this.bays.length;
    this.shafts = this.platforms = this.rims = this.discs = null;
    if (n === 0) return;
    const seg = cfg.shaftSegments, depth = cfg.shaftDepth;
    const tubeGeo = this.#keep(new THREE.CylinderGeometry(1, 1, 1, seg, 1, true));
    const tubeMat = this.#keep(new THREE.MeshLambertMaterial({ color: cfg.colors.shaft, side: THREE.BackSide }));
    const platGeo = this.#keep(new THREE.CylinderGeometry(1, 1, 1, seg));
    const platMat = this.#keep(new THREE.MeshLambertMaterial({ color: cfg.colors.platform }));
    const rimGeo = this.#keep(new THREE.RingGeometry(1, 1 + cfg.rimWidth, seg).rotateX(-Math.PI / 2));
    const rimMat = this.#keep(new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: cfg.rimOpacity < 1,
      opacity: cfg.rimOpacity, depthWrite: false }));   // [C68 QA] softer on screen
    const discGeo = this.#keep(new THREE.CircleGeometry(1, seg).rotateX(-Math.PI / 2));
    this.shafts = new THREE.InstancedMesh(tubeGeo, tubeMat, n);
    this.platforms = new THREE.InstancedMesh(platGeo, platMat, n);
    this.rims = new THREE.InstancedMesh(rimGeo, rimMat, n);
    this.discs = new THREE.InstancedMesh(discGeo, this.#keep(stencilWriter(BIT_SHAFT)), n);
    this.discs.renderOrder = HOLE_ORDER;
    for (let i = 0; i < n; i++) {
      const b = this.bays[i];
      _m.compose(_p.set(b.x, b.y - depth / 2, b.z), _q.identity(), _s.set(b.r, depth, b.r));
      this.shafts.setMatrixAt(i, _m);
      _m.compose(_p.set(b.x, b.y + cfg.holeLift, b.z), _q.identity(), _s.set(b.r, 1, b.r));
      this.discs.setMatrixAt(i, _m);
      // the ring's inner radius is 1 (scaled by r): its width grows with r a little - fine for 4..6 m bays
      _m.compose(_p.set(b.x, b.y + cfg.rimLift, b.z), _q.identity(), _s.set(b.r, 1, b.r));
      this.rims.setMatrixAt(i, _m);
      this.rims.setColorAt(i, _c.set(cfg.colors.free));
    }
    for (const mesh of [this.shafts, this.platforms, this.rims, this.discs]) {
      mesh.frustumCulled = false;   // spread over two corners of the map: one bounding sphere would cover it all anyway
      this.group.add(mesh);
    }
    this.#placePlatforms();
  }

  /** Thin curtains in the team colours, instanced (additive, no depth write) */
  #buildBarriers(cfg) {
    const bs = this.arena.barriers ?? [];
    this.flash = new Float32Array(bs.length);
    this.dim = new Float64Array(bs.length).fill(1);   // colour share by the own mech's distance (S6)
    this.curtains = null;
    if (bs.length === 0) return;
    const c = cfg.barrier;
    this.curtainMat = this.#keep(new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: c.opacity,
      blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
    this.curtains = new THREE.InstancedMesh(this.#keep(new THREE.BoxGeometry(1, 1, 1)), this.curtainMat, bs.length);
    for (let i = 0; i < bs.length; i++) {
      const b = bs[i];
      const w = b.maxX - b.minX, d = b.maxZ - b.minZ;
      // the drawn curtain is thin along the box's short side
      _s.set(w < d ? Math.min(w, c.thickness) : w, b.maxY - b.minY, d <= w ? Math.min(d, c.thickness) : d);
      _m.compose(_p.set((b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2, (b.minZ + b.maxZ) / 2), _q.identity(), _s);
      this.curtains.setMatrixAt(i, _m);
    }
    this.#paintCurtains();
    this.curtains.frustumCulled = false;
    this.group.add(this.curtains);
  }

  /** The terrain's materials skip the sunken floor / ramps (stencil bit 1); kept so dispose() can give them back */
  attachGround(materials) {
    if (!this.arena.grounds?.length) return;
    for (const m of materials) {
      if (!m || this.groundMats.includes(m)) continue;
      this.groundMats.push(m);
      skipBit(m, BIT_TERRAIN);
    }
  }

  /** A wall-surface hit at (x, y, z): flash the barrier there (no-op elsewhere) */
  onImpact(x, y, z) {
    if (!this.curtains) return;
    const i = barrierIndexAt(this.arena, x, y, z);
    if (i >= 0) this.flash[i] = 1;
  }

  update(dt) {
    this.time += dt;
    if (this.platforms) this.#placePlatforms();
    if (this.curtains) {
      const c = BUNKER_VIEW.barrier;
      let lit = false;
      for (let i = 0; i < this.flash.length; i++) {
        if (this.flash[i] > 0) { this.flash[i] = Math.max(0, this.flash[i] - dt / c.flashSeconds); lit = true; }
      }
      // [C68 review S6] the own team's curtain fades as the own mech comes near (it walks through it)
      const p = this.sim.player;
      let dimmed = false;
      for (let i = 0; i < this.dim.length; i++) {
        const b = this.arena.barriers[i];
        let k = 1;
        if (p && b.team === p.team) {
          const dx = Math.max(b.minX - p.x, 0, p.x - b.maxX), dz = Math.max(b.minZ - p.z, 0, p.z - b.maxZ);
          const u = Math.min(1, Math.sqrt(dx * dx + dz * dz) / c.dimRange);
          k = c.dimShare + (1 - c.dimShare) * u;
        }
        if (k !== this.dim[i]) { this.dim[i] = k; dimmed = true; }
      }
      if (lit || this.wasLit || dimmed) this.#paintCurtains();
      this.wasLit = lit;
      this.curtainMat.opacity = this.glow
        ? c.opacity * (1 + c.shimmerShare * Math.sin(this.time * c.shimmerSpeed)) : c.opacity;
    }
  }

  #paintCurtains() {
    const c = BUNKER_VIEW.barrier;
    const bs = this.arena.barriers;
    for (let i = 0; i < bs.length; i++) {
      _c.set(c.teamColors[Math.min(c.teamColors.length - 1, Math.max(0, bs[i].team))]);
      _c.multiplyScalar((1 + (c.flashBoost - 1) * this.flash[i]) * this.dim[i]);
      this.curtains.setColorAt(i, _c);
    }
    this.curtains.instanceColor.needsUpdate = true;
  }

  /**
   * Platform height and rim colour of every bay from the lift state: riding = rises with the mech, a mech on it = up,
   * cooldown after it left = going down, free = at the bottom of the shaft (green rim; orange otherwise).
   */
  #placePlatforms() {
    // [C76] team deathmatch reinforcements or the Defense bunker lift (C75 defenseLift.js: the same bayMech / bayFree /
    // cooldownTicks shape, one team)
    const sim = this.sim, r = sim.reinforce ?? sim.defense?.lift, cfg = BUNKER_VIEW;
    const lift = sim.match?.tdm?.liftSeconds ?? sim.defense?.lift?.liftSeconds ?? 1;
    const stopped = !sim.reinforce && !!sim.defense?.lift && sim.phase !== PHASE.PLAYING;
    const depth = cfg.shaftDepth, th = cfg.platformThickness;
    for (let i = 0; i < this.bays.length; i++) {
      const b = this.bays[i];
      let down = 1;   // 0 = at the floor, 1 = at the bottom
      let busy = false;
      if (r) {
        const mi = r.bayMech[b.team]?.[b.index] ?? -1;
        const m = mi >= 0 ? sim.mechs[mi] : null;
        // [C76] Defense round over mid-ride (the lift is no longer stepped): the platform stands at the floor
        if (m && m.arriving > 0 && !stopped) { down = Math.min(1, Math.max(0, m.arriving / lift)); busy = true; }
        else if (m) { down = 0; busy = true; }
        else {
          const left = (r.bayFree[b.team]?.[b.index] ?? 0) - sim.tick;
          if (left > 0 && r.cooldownTicks > 0) { down = 1 - left / r.cooldownTicks; busy = true; }
        }
      }
      _m.compose(_p.set(b.x, b.y - depth * down - th / 2, b.z), _q.identity(),
        _s.set(b.r * cfg.platformShare, th, b.r * cfg.platformShare));
      this.platforms.setMatrixAt(i, _m);
      this.rims.setColorAt(i, _c.set(busy ? cfg.colors.busy : cfg.colors.free));
    }
    this.platforms.instanceMatrix.needsUpdate = true;
    this.rims.instanceColor.needsUpdate = true;
  }

  get stats() {
    let meshes = 0, triangles = 0;
    this.group.traverse((o) => {
      if (!o.isMesh) return;
      meshes++;
      const g = o.geometry;
      triangles += (g.index ? g.index.count : g.attributes.position.count) / 3 * (o.isInstancedMesh ? o.count : 1);
    });
    return { meshes, triangles };
  }

  dispose() {
    this.offGraphics?.();
    this.group.removeFromParent();
    for (const m of [this.shafts, this.platforms, this.rims, this.discs, this.curtains]) m?.dispose();
    for (const d of this.disposables) d.dispose();
    this.disposables.length = 0;
    for (const m of this.groundMats) {   // the terrain may outlive the bunkers (debug rebuilds)
      m.stencilWrite = false;
      m.stencilFunc = THREE.AlwaysStencilFunc;
      m.stencilRef = 0;
      m.stencilFuncMask = 0xff;
      m.stencilWriteMask = 0xff;
      m.needsUpdate = true;
    }
    this.groundMats.length = 0;
  }
}
