// STEEL MEN: Crew - Steelfront minimap (block C127). A DOM canvas (2D) in the HUD corner (top right; left-handed HUD
// smc-mirror: top left), no WebGL draw call:
//   - the outline is drawn ONCE per size into an offscreen canvas from the arena data (arena.steelfront: lanes + laneWidth,
//     jungle walls (closed = a filled jungle quarter, open = a den's arc) and their entries, the common path; arena.bunkers,
//     assemblies, jungle camps and boss dens) - see "Místa, která se rozejdou" in docs/notes/c127-steelfront-ui.md;
//   - every STEELFRONT_MINIMAP.byDensity[density].redrawSeconds: that canvas + the markers (structures, tanks, mechs, the
//     own mech's arrow), batched by colour (one path per colour), no allocation;
//   - what the enemy shows is decided by SteelfrontVision (src/view/steelfrontVision.js): its rays run every frame within
//     the density's budget (src/core/Graphics.js effectDensity).
// Orientation: the own main building bottom left (of the four rotations of the square the first that puts it there; no
// mirror - the own arrow must turn with the mech). On steelfront1 team A sees the world as it is, team B turned 180° (the
// map is mirror-symmetric, so team B's lane "top" shows bottom right: see the C127 note).
// A tap / click toggles the big size (touch: small in the corner by default).
// [C151] The own position stands out (user 2026-12-17 "na mapě bude zvýrazněná moje pozice"): a view cone along the
// torso, a pulsing ring, the arrow with a dark outline (STEELFRONT_MINIMAP_ME). A mech's death leaves a flare for
// data fog.deathFlareSeconds ("když padne mech, tak tam bude jen flare ... jen na mapě, pár s."): an own team's always, an
// enemy's only when the team saw it die (steelfrontFogMap.js DeathFlares; from the mirrored alive state, nothing on the
// wire). The data file is read once per page (steelfrontViewData); until then no flares.
//
//   const mm = new SteelfrontMinimap(root, sim, arenaData);   mm.update(dt);   mm.setCompact(touch);   mm.reset();
//   mm.dispose();   mm.vision (the team's SteelfrontVision: HudSteelfront asks it too)

import { STEELFRONT_MINIMAP as C, STEELFRONT_MINIMAP_ME as ME } from '../config.js';
import { effectDensity } from '../core/Graphics.js';
import { SF_KIND } from '../sim/steelfront.js';
import { SteelfrontVision } from './steelfrontVision.js';
import { DeathFlares, steelfrontViewData } from './steelfrontFogMap.js';   // [C151]
import { el } from './dom.js';

const CSS = `
.smc-sfmap { position: absolute; top: max(${C.marginPx}px, env(safe-area-inset-top)); right: max(${C.marginPx}px, env(safe-area-inset-right));
  pointer-events: auto; cursor: pointer; border: 1px solid ${C.colors.frame}; border-radius: 3px; touch-action: manipulation; }
.smc-mirror .smc-sfmap { right: auto; left: max(${C.marginPx}px, env(safe-area-inset-left)); }
`;

/**
 * The four orientations (u, v in 0..1 of the map side; v grows downward): [ux, uz, vx, vz] of the normalised x / z.
 * Rotations only (determinant +1): a mirrored map would turn the own arrow the wrong way when the mech turns.
 */
const ORIENT = [
  [1, 0, 0, 1],     // as the world: +x right, +z down
  [0, -1, 1, 0],    // turned 90°
  [-1, 0, 0, -1],   // turned 180°
  [0, 1, -1, 0],    // turned 270°
];

export class SteelfrontMinimap {
  /**
   * @param {HTMLElement} root  the HUD root (.smc-hud)
   * @param {object} sim        ArenaSim or a network mirror with sim.steelfront
   * @param {object} arena      the arena data (data/arenas/<id>.json) - the outline
   */
  constructor(root, sim, arena) {
    this.sim = sim;
    this.root = root;
    this.rearBox = null;
    this.rearTick = 0;
    this.place = { set: false, rx: 0, ry: 0, rw: 0, rh: 0, s: 0, vw: 0, vh: 0 };
    this.arena = arena;
    this.team = sim.player.team;
    this.half = sim.world.arena.half;
    this.vision = new SteelfrontVision(sim, this.team, C);
    // [C151] death flares (seconds from data fog.deathFlareSeconds, 0 until read) and the own marker's pulse clock
    this.flares = new DeathFlares(sim, this.team);
    this.flareSeconds = 0;
    this.pulse = 0;
    this.disposed = false;
    steelfrontViewData().then((data) => {
      const s = data?.fog?.deathFlareSeconds;
      if (!this.disposed && Number.isFinite(s)) this.flareSeconds = s;
    });
    // orientation: the own main building into the bottom-left quarter
    const list = sim.steelfront.list;
    let core = null;
    for (let i = 0; i < list.length; i++) if (list[i].kind === SF_KIND.CORE && list[i].team === this.team) core = list[i];
    this.orient = ORIENT[0];
    for (const o of ORIENT) {
      const u = this.#u(o, core?.x ?? 0, core?.z ?? 0), v = this.#v(o, core?.x ?? 0, core?.z ?? 0);
      if (u <= 0.5 && v >= 0.5) { this.orient = o; break; }
    }
    this.style = el('style', '', root);
    this.style.textContent = CSS;
    this.canvas = el('canvas', 'smc-sfmap', root);
    this.canvas.style.zIndex = String(C.zIndex);
    this.ctx = this.canvas.getContext('2d');
    this.base = document.createElement('canvas');   // the outline, drawn once per size
    this.baseCtx = this.base.getContext('2d');
    this.compact = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
    this.big = false;
    this.sizeCss = 0;
    this.px = 0;           // canvas pixels per side
    this.redraw = 0;       // s until the next marker redraw
    this.onClick = (e) => { e.stopPropagation(); this.big = !this.big; this.#resize(); };
    this.canvas.addEventListener('click', this.onClick);
    this.#resize();
  }

  // ------------------------------------------------------------------------------------------------ coordinates

  #u(o, x, z) { return 0.5 + (o[0] * x + o[1] * z) / (2 * this.half); }
  #v(o, x, z) { return 0.5 + (o[2] * x + o[3] * z) / (2 * this.half); }
  /** World (x, z) -> canvas px */
  mapX(x, z) { return this.#u(this.orient, x, z) * this.px; }
  mapY(x, z) { return this.#v(this.orient, x, z) * this.px; }

  /** Touch screen (small in the corner) or not - Arena.js may call it every frame (acts on a change) */
  setCompact(on) {
    const c = !!on;
    if (c === this.compact) return;
    this.compact = c;
    this.#resize();
  }

  /** Size (CSS) of the current state; canvas pixels; the outline again */
  #resize() {
    const vw = typeof innerWidth === 'number' ? innerWidth : C.fallbackViewPx.w;
    const vh = typeof innerHeight === 'number' ? innerHeight : C.fallbackViewPx.h;
    const small = this.compact ? C.sizePx.compact : C.sizePx.desktop;
    // [C143 r2] the big map fits the window height (top + bottom margin) and stays in its half of the width, clear of the crosshair
    const big = Math.min(this.compact ? C.bigPx.compact : C.bigPx.desktop, Math.floor(Math.min(vw, vh) * C.bigViewShare),
      vh - 2 * C.marginPx, Math.floor(vw / 2 - C.marginPx - C.crossKeepPx));
    const css = this.big ? Math.max(small, big) : small;
    const ratio = Math.min(C.maxPixelRatio, typeof devicePixelRatio === 'number' && devicePixelRatio > 0 ? devicePixelRatio : 1);
    const px = Math.max(1, Math.round(css * ratio));
    this.sizeCss = css;
    this.canvas.style.width = `${css}px`;
    this.canvas.style.height = `${css}px`;
    this.minPx = C.marker.minPx * ratio;
    if (px !== this.px) {
      this.px = px;
      this.canvas.width = px; this.canvas.height = px;
      this.base.width = px; this.base.height = px;
      this.#drawBase();
    }
    this.redraw = 0;
    this.place.set = false;   // [C143] force a new placement
  }

  /**
   * [C143] Keeps clear of the rear view frame (C65, .smc-rear, placed by RearView.placeRearView inside the same HUD root;
   * its inline left / top / width / height are read - no layout read). The map stays in its corner; when the frame
   * overlaps it, the map moves below the frame, else (no room below) beside it towards the middle, else the frame wins
   * only where nothing fits (the map is small then). Acts only when the frame or the size changed.
   */
  #avoidRear() {
    if (this.rearTick-- > 0 && this.place.set) return;   // reads of the frame only every rearReadFrames (or after a resize)
    this.rearTick = C.rearReadFrames;
    if (!this.rearBox?.isConnected) {
      this.rearBox = null;
      this.rearBox = this.root.querySelector(".smc-rear");
    }
    const box = this.rearBox, st = this.canvas.style, P = this.place;
    const on = !!box && box.classList.contains("smc-on");
    const rx = on ? parseFloat(box.style.left) : 0, ry = on ? parseFloat(box.style.top) : 0;
    const rw = on ? parseFloat(box.style.width) : 0, rh = on ? parseFloat(box.style.height) : 0;
    const vw0 = typeof innerWidth === "number" ? innerWidth : 0, vh0 = typeof innerHeight === "number" ? innerHeight : 0;
    if (P.set && P.rx === rx && P.ry === ry && P.rw === rw && P.rh === rh && P.s === this.sizeCss && P.vw === vw0 && P.vh === vh0) return;
    P.set = true; P.rx = rx; P.ry = ry; P.rw = rw; P.rh = rh; P.s = this.sizeCss; P.vw = vw0; P.vh = vh0;
    const mirror = this.root.closest(".smc-mirror") !== null;
    const onFrame = on && rw > 0 && rh > 0;
    const vw = typeof innerWidth === 'number' ? innerWidth : C.fallbackViewPx.w;
    const vh = typeof innerHeight === 'number' ? innerHeight : C.fallbackViewPx.h;
    const m = C.marginPx, gap = C.rearGapPx, s = this.sizeCss;
    let top = m, side = m;   // from the top / the home side edge (CSS px); the CSS rule gives max(margin, safe-area)
    let useTop = false, useSide = false;
    if (onFrame) {
      const mx0 = mirror ? m : vw - m - s, mx1 = mx0 + s;
      const overlap = mx0 < rx + rw + gap && mx1 > rx - gap && m < ry + rh + gap && m + s > ry - gap;
      if (overlap) {
        if (ry + rh + gap + s <= vh - m) { top = ry + rh + gap; useTop = true; }                 // below the frame
        else {                                                                                  // beside it, to the middle
          const edge = mirror ? rx + rw + gap : vw - rx + gap;                                  // map's side offset
          // never into the middle (the crosshair): beside only while the map stays in its half beyond crossKeepPx
          if (mirror ? edge + s <= vw / 2 - C.crossKeepPx : vw - edge - s >= vw / 2 + C.crossKeepPx) { side = edge; useSide = true; }
        }
      }
    }
    st.top = useTop ? `${top}px` : '';
    if (mirror) { st.left = useSide ? `${side}px` : ''; st.right = ''; } else { st.right = useSide ? `${side}px` : ''; st.left = ''; }
  }

  /** Marker size in canvas px (share of the side, at least minPx) */
  #mk(share) { return Math.max(this.minPx, share * this.px); }

  /** Metres -> canvas px */
  #m(metres) { return (metres / (2 * this.half)) * this.px; }

  // ------------------------------------------------------------------------------------------------ outline (once)

  #drawBase() {
    const g = this.baseCtx, P = this.px, col = C.colors;
    const S = this.arena?.steelfront ?? {};
    g.clearRect(0, 0, P, P);
    g.fillStyle = col.back;
    g.fillRect(0, 0, P, P);
    g.lineCap = 'round'; g.lineJoin = 'round';
    // jungle quarters (closed walls) filled, then lanes and the path over them, then the wall lines and their entries
    const walls = Array.isArray(S.walls) ? S.walls : [];
    for (const w of walls) {
      if (!w?.closed || !Array.isArray(w.points) || w.points.length < 3) continue;
      g.beginPath();
      this.#poly(g, w.points);
      g.closePath();
      g.fillStyle = col.jungle;
      g.fill();
    }
    const strokeLine = (pts, widthM, color) => {
      if (!Array.isArray(pts) || pts.length < 2) return;
      g.beginPath();
      this.#poly(g, pts);
      g.strokeStyle = color;
      g.lineWidth = Math.max(1, this.#m(widthM));
      g.stroke();
    };
    const laneW = Number.isFinite(S.laneWidth) ? S.laneWidth : 0;
    for (const l of Array.isArray(S.lanes) ? S.lanes : []) strokeLine(l?.points, laneW, col.lane);
    if (S.path) strokeLine(S.path.points, Number.isFinite(S.path.width) ? S.path.width : laneW, col.path);
    const line = Math.max(1, C.marker.lineShare * P);
    for (const w of walls) {
      if (!Array.isArray(w?.points) || w.points.length < 2) continue;
      g.beginPath();
      this.#poly(g, w.points);
      if (w.closed) g.closePath();
      g.strokeStyle = col.wall;
      g.lineWidth = line;
      g.stroke();
      for (const e of Array.isArray(w.entries) ? w.entries : []) {   // a gap in the wall: a dot of open ground over it
        if (!Number.isFinite(e?.x) || !Number.isFinite(e?.z)) continue;
        g.beginPath();
        g.arc(this.mapX(e.x, e.z), this.mapY(e.x, e.z), Math.max(line, this.#m((e.width ?? 0) / 2)), 0, Math.PI * 2);
        g.fillStyle = e.kind === 'path' ? col.path : col.lane;
        g.fill();
      }
    }
    // bunkers (team colour, faint), assemblies (rings), camps (dots), dens (rings)
    const b = this.#m(C.bunkerSize);
    for (const k of Array.isArray(this.arena?.bunkers) ? this.arena.bunkers : []) {
      if (!Number.isFinite(k?.x) || !Number.isFinite(k?.z)) continue;
      g.fillStyle = col.bunker;
      g.fillRect(this.mapX(k.x, k.z) - b / 2, this.mapY(k.x, k.z) - b / 2, b, b);
    }
    for (const a of Array.isArray(S.assemblies) ? S.assemblies : []) {
      g.beginPath();
      g.arc(this.mapX(a.x, a.z), this.mapY(a.x, a.z), this.#mk(C.marker.assembly), 0, Math.PI * 2);
      g.strokeStyle = col.team[(a.team | 0) % col.team.length];
      g.lineWidth = line;
      g.stroke();
    }
    for (const j of Array.isArray(S.jungle) ? S.jungle : []) {
      if (!Number.isFinite(j?.x) || !Number.isFinite(j?.z)) continue;
      g.beginPath();
      const boss = j.kind === 'boss';
      g.arc(this.mapX(j.x, j.z), this.mapY(j.x, j.z), this.#mk(boss ? C.marker.den : C.marker.camp), 0, Math.PI * 2);
      if (boss) { g.strokeStyle = col.den; g.lineWidth = line * C.marker.denLineScale; g.stroke(); } else { g.fillStyle = col.camp; g.fill(); }
    }
  }

  #poly(g, pts) {
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const x = this.mapX(p.x, p.z), y = this.mapY(p.x, p.z);
      if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
    }
  }

  // ------------------------------------------------------------------------------------------------ per frame

  /** Per frame: the vision's rays (budget of the density), the markers every redrawSeconds */
  update(dt) {
    const d = C.byDensity[effectDensity()] ?? C.byDensity.full;
    this.flares.step(dt, this.vision, this.flareSeconds);   // [C151] before the rays: the vision's answer at the death
    this.vision.step(d.rays);
    this.pulse += dt > 0 ? dt : 0;
    if (this.pulse >= ME.ring.seconds) this.pulse -= ME.ring.seconds;
    this.#avoidRear();   // [C143]
    this.redraw -= dt;
    if (this.redraw > 0) return;
    this.redraw = d.redrawSeconds;
    this.#draw();
  }

  #draw() {
    const g = this.ctx, sim = this.sim, V = this.vision, col = C.colors, own = this.team;
    g.drawImage(this.base, 0, 0);
    // structures: own always, enemy known (seen now = full colour, else dim); destroyed = an outline
    const list = sim.steelfront.list;
    this.#fillStructures(0);   // own / seen now: full team colour
    this.#fillStructures(1);   // known, not seen now: dim
    let any = false;           // destroyed (own, or enemy known): one outline path
    g.beginPath();
    for (let k = 0; k < list.length; k++) {
      const s = list[k];
      if (!V.structureKnown(k)) continue;
      if (s.team === own ? s.alive : V.structureKnownAlive(k)) continue;
      this.#shape(g, s);
      any = true;
    }
    if (any) { g.strokeStyle = col.dead; g.lineWidth = Math.max(1, C.marker.lineShare * this.px); g.stroke(); }
    // wave tanks: per team one path
    const vs = sim.vehicles?.waves ? sim.vehicles.list : null;
    if (vs) {
      const r = this.#mk(C.marker.unit);
      for (let t = 0; t < col.team.length; t++) {
        let any = false;
        g.beginPath();
        for (let i = 0; i < vs.length; i++) {
          const v = vs[i];
          if (v.team !== t || !v.alive || v.offstage) continue;
          if (t !== own && !V.unitVisible(i)) continue;
          g.rect(this.mapX(v.x, v.z) - r / 2, this.mapY(v.x, v.z) - r / 2, r, r);
          any = true;
        }
        if (any) { g.fillStyle = col.team[t]; g.fill(); }
      }
    }
    // mechs: dots per team (the own one is the arrow below)
    const mechs = sim.mechs, me = sim.playerIndex;
    const rm = this.#mk(C.marker.mech) / 2;
    for (let t = 0; t < col.team.length; t++) {
      let any = false;
      g.beginPath();
      for (let i = 0; i < mechs.length; i++) {
        const m = mechs[i];
        if (i === me || m.team !== t || !m.alive || m.offstage) continue;
        if (t !== own && !V.mechVisible(i)) continue;
        const x = this.mapX(m.x, m.z), y = this.mapY(m.x, m.z);
        g.moveTo(x + rm, y);
        g.arc(x, y, rm, 0, Math.PI * 2);
        any = true;
      }
      if (any) { g.fillStyle = col.team[t]; g.fill(); }
    }
    this.#drawFlares();   // [C151]
    const m = sim.player;
    if (m?.alive) {   // the own mech: an arrow along the torso (world yaw = legYaw + twist; yaw 0 = -Z)
      const yaw = (m.legYaw ?? 0) + (m.twist ?? 0);
      const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
      const o = this.orient;
      let dx = o[0] * fx + o[1] * fz, dy = o[2] * fx + o[3] * fz;
      const len = Math.sqrt(dx * dx + dy * dy) || 1;
      dx /= len; dy /= len;
      const r = this.#mk(C.marker.me) / 2, b = r * C.marker.arrowBack;
      const x = this.mapX(m.x, m.z), y = this.mapY(m.x, m.z);
      // [C151] view cone along the torso, then a pulsing ring (grows and fades over ring.seconds)
      const cone = ME.cone, a = Math.atan2(dy, dx), cl = cone.lengthShare * this.px;
      g.beginPath();
      g.moveTo(x, y);
      g.arc(x, y, cl, a - cone.halfAngle, a + cone.halfAngle);
      g.closePath();
      g.fillStyle = cone.color;
      g.fill();
      const R = ME.ring, k = R.seconds > 0 ? this.pulse / R.seconds : 0;
      g.beginPath();
      g.arc(x, y, Math.max(r, R.share * this.px * (1 + R.pulseShare * k)), 0, Math.PI * 2);
      g.globalAlpha = 1 - k;
      g.strokeStyle = R.color;
      g.lineWidth = Math.max(1, R.lineShare * this.px);
      g.stroke();
      g.globalAlpha = 1;
      g.beginPath();
      g.moveTo(x + dx * r, y + dy * r);
      g.lineTo(x - dx * b - dy * b, y - dy * b + dx * b);
      g.lineTo(x - dx * b + dy * b, y - dy * b - dx * b);
      g.closePath();
      g.strokeStyle = ME.outline;   // [C151] dark outline: readable over the lanes and the team colours
      g.lineWidth = Math.max(1, ME.outlineShare * this.px);
      g.lineJoin = 'round';
      g.stroke();
      g.fillStyle = col.me;
      g.fill();
    }
  }

  /**
   * [C151] Death flares: per flare `rings` rings growing to ringShare of the side (staggered), fading, in the team
   * colour, and a white core fading over the first half. Few at once (one per mech): drawn one by one.
   */
  #drawFlares() {
    const F = this.flares, secs = this.flareSeconds, P = ME.flare, g = this.ctx, col = C.colors;
    if (!(secs > 0)) return;
    const lw = Math.max(1, P.lineShare * this.px);
    for (let i = 0; i < F.left.length; i++) {
      if (!(F.left[i] > 0)) continue;
      const s = F.share(i, secs);
      const x = this.mapX(F.x[i], F.z[i]), y = this.mapY(F.x[i], F.z[i]);
      const c = col.team[(F.team[i] | 0) % col.team.length];
      for (let n = 0; n < P.rings; n++) {
        const q = (s * P.rings - n) / P.rings;   // ring n starts n / rings later
        if (q <= 0 || q >= 1) continue;
        g.beginPath();
        g.arc(x, y, Math.max(this.minPx, P.ringShare * this.px * q), 0, Math.PI * 2);
        g.globalAlpha = 1 - q;
        g.strokeStyle = c;
        g.lineWidth = lw;
        g.stroke();
      }
      const core = 1 - 2 * s;
      if (core > 0) {
        g.beginPath();
        g.arc(x, y, Math.max(this.minPx, P.coreShare * this.px), 0, Math.PI * 2);
        g.globalAlpha = core;
        g.fillStyle = P.core;
        g.fill();
      }
      g.globalAlpha = 1;
    }
  }

  /** Structures of pass 0 (own / seen) or 1 (known, not seen now): one path per team */
  #fillStructures(pass) {
    const g = this.ctx, sim = this.sim, V = this.vision, col = C.colors, own = this.team;
    const list = sim.steelfront.list;
    for (let t = 0; t < col.team.length; t++) {
      let any = false;
      g.beginPath();
      for (let k = 0; k < list.length; k++) {
        const s = list[k];
        if (s.team !== t || !V.structureKnown(k)) continue;
        const alive = s.team === own ? s.alive : V.structureKnownAlive(k);
        if (!alive) continue;
        const p = (s.team === own || V.structureVisible(k)) ? 0 : 1;
        if (p !== pass) continue;
        this.#shape(g, s);
        any = true;
      }
      if (any) { g.fillStyle = pass === 0 ? col.team[t] : col.teamDim[t]; g.fill(); }
    }
  }

  /** A structure's marker into the current path: a tower = square, a generator / main building = diamond */
  #shape(g, s) {
    const r = this.#mk(s.kind === SF_KIND.CORE ? C.marker.core : C.marker.structure);
    const x = this.mapX(s.x, s.z), y = this.mapY(s.x, s.z);
    if (s.kind === SF_KIND.TOWER) { g.rect(x - r / 2, y - r / 2, r, r); return; }
    const h = r / Math.SQRT2;
    g.moveTo(x, y - h); g.lineTo(x + h, y); g.lineTo(x, y + h); g.lineTo(x - h, y); g.closePath();
  }

  /** New round: nothing of the enemy seen, redraw at once */
  reset() {
    this.vision.reset();
    this.flares.reset();   // [C151]
    this.redraw = 0;
  }

  dispose() {
    this.disposed = true;   // [C151] the data read finishing later sets nothing
    this.canvas.removeEventListener('click', this.onClick);
    this.canvas.remove();
    this.style.remove();
    this.base.width = 0; this.base.height = 0;   // frees the offscreen bitmap
  }
}
