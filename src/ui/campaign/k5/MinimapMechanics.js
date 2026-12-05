// Steel Men – minimap layer of the K5 mechanics (Minimap.setLayer, drawn under the fog of war): shade zones (blue, outlined),
// burnt ground behind the heat front (red; only the front's own shade zones are cut out, e.g. canyons are flooded while the
// night basins hold), the front line, and the furnace glow on the lit ground during the sun warning / burn. View only: reads
// `world.scenario.k5` instances (sun.mask, front.line / mask). The static parts are cached canvases, re-rendered only when
// a shade set, the front line or the minimap resolution changes.
//   const layer = new MinimapMechanics({ world });  minimap.setLayer(layer);  …  minimap.setLayer(null); layer.dispose();
import { uiConst } from './shared.js';

const SHADE_COLOR = uiConst('minimapShadeColor', '#3f8fff');       // shade fill (drawn with SHADE_ALPHA)
const SHADE_ALPHA = uiConst('minimapShadeAlpha', 0.22);
const SHADE_EDGE = uiConst('minimapShadeEdge', '#9fd0ff');         // outline of the shade union
const SHADE_EDGE_W = uiConst('minimapShadeEdgeWidth', 1);          // logical px (outside the zone)
const BURNT_COLOR = uiConst('minimapBurntColor', '#c8280a');
const BURNT_ALPHA = uiConst('minimapBurntAlpha', 0.5);
const FRONT_COLOR = uiConst('minimapFrontColor', '#ffb43c');
const FRONT_W = uiConst('minimapFrontWidth', 2);                   // logical px
const SUN_COLOR = uiConst('minimapSunColor', '#ff7a1e');
const SUN_ALPHA_WARN = uiConst('minimapSunAlphaWarn', 0.12);       // lit-ground tint in the warning phase
const SUN_ALPHA_BURN = uiConst('minimapSunAlphaBurn', 0.32);       // … in the burn phase (pulse peak)
const SUN_PULSE_S = uiConst('minimapSunPulseSeconds', 1);          // pulse period of the burn tint (visual seconds)
const SUN_PULSE_MIN = 0.55;                                        // pulse floor (share of the peak)
const TWO_PI = Math.PI * 2;

export class MinimapMechanics {
  /** @param {{ world: { map?: { size: number }, scenario?: object } }} opts */
  constructor({ world }) {
    this.world = world;
    this.shade = null;   // cached canvases (backing pixels = n × res)
    this.lit = null;
    this.burnt = null;
    this.px = 0;         // backing size the caches were built for
    this.rects = null;   // shade rects the caches were built for (identity) …
    this.frontRects = null; // … rects that protect against the front (null = none)
    this.burntPos = NaN; // front line the burnt cache was built for
    this.burntAxis = '';
    this.burntDir = 0;
  }

  /** Called by Minimap.#draw after the terrain + fog (ctx in logical px, n = logical size, res = backing ratio) */
  draw(ctx, n, res, time) {
    const k5 = this.world?.scenario?.k5;
    const size = this.world?.map?.size;
    if (!k5 || !(size > 0)) return;
    const sun = k5.get?.('sun');
    const front = k5.get?.('front');
    const sunOn = !!sun?.on;
    const frontOn = !!front?.on;
    if (!sunOn && !frontOn) return;
    const rects = (sunOn ? sun.mask?.rects : null) ?? front?.mask?.rects ?? sun?.mask?.rects ?? null;
    const frontRects = front && front.p?.shadeProtects !== false ? (front.mask?.rects ?? null) : null;
    const px = Math.max(1, Math.round(n * res));
    if (px !== this.px || rects !== this.rects || frontRects !== this.frontRects) this.#rebuild(px, n, rects, frontRects, size);

    // furnace glow on the lit ground (warning: steady, burn: pulsing)
    if (sunOn && (sun.phase === 'warning' || sun.phase === 'burn')) {
      const pulse = sun.phase === 'burn' ? SUN_PULSE_MIN + (1 - SUN_PULSE_MIN) * (0.5 + 0.5 * Math.sin(time * TWO_PI / SUN_PULSE_S)) : 1;
      ctx.globalAlpha = (sun.phase === 'burn' ? SUN_ALPHA_BURN : SUN_ALPHA_WARN) * pulse;
      ctx.drawImage(this.lit, 0, 0, n, n);
    }
    const line = frontOn ? front.line : null;
    const burning = !!line && front.bandIndex > 0 && Number.isFinite(line.pos);
    const p = burning ? (line.pos / size + 0.5) * n : 0;
    // shade: behind the front only where the front's own shade still protects (flooded canyons lose their blue)
    ctx.globalAlpha = 1;
    if (burning) {
      ctx.save();
      ctx.beginPath();
      const a = line.dir > 0 ? p : 0;      // the side not burnt yet
      const w = line.dir > 0 ? n - p : p;
      if (line.axis === 'z') ctx.rect(0, a, n, w); else ctx.rect(a, 0, w, n);
      this.#rectsPath(ctx, this.frontRects, n, size, false);
      ctx.clip();
      ctx.drawImage(this.shade, 0, 0, n, n);
      ctx.restore();
      // burnt ground behind the front line
      if (line.pos !== this.burntPos || line.axis !== this.burntAxis || line.dir !== this.burntDir) this.#renderBurnt(line, size);
      ctx.globalAlpha = BURNT_ALPHA;
      ctx.drawImage(this.burnt, 0, 0, n, n);
      ctx.globalAlpha = 1;
    } else {
      ctx.drawImage(this.shade, 0, 0, n, n);
    }
    // the front line itself
    if (burning) {
      ctx.strokeStyle = FRONT_COLOR;
      ctx.lineWidth = FRONT_W;
      ctx.beginPath();
      if (line.axis === 'z') { ctx.moveTo(0, p); ctx.lineTo(n, p); } else { ctx.moveTo(p, 0); ctx.lineTo(p, n); }
      ctx.stroke();
    }
  }

  dispose() {
    for (const c of [this.shade, this.lit, this.burnt]) if (c) { c.width = 0; c.height = 0; }
    this.shade = this.lit = this.burnt = this.rects = this.frontRects = this.world = null;
  }

  // ---------- internals ----------
  #canvas(old, px) {
    const c = old ?? document.createElement('canvas');
    c.width = px; c.height = px;          // also clears it and resets the context state
    return c;
  }

  /** Adds world rects (px = (w / size + 0.5) × k) to the path; `begin` starts a new one. One path → the union fills once. */
  #rectsPath(ctx, rects, k, size, begin = true) {
    if (begin) ctx.beginPath();
    if (!rects) return;
    for (let i = 0; i < rects.length; i++) {
      const r = rects[i];
      const x0 = (r.x0 / size + 0.5) * k, z0 = (r.z0 / size + 0.5) * k;
      const x1 = (r.x1 / size + 0.5) * k, z1 = (r.z1 / size + 0.5) * k;
      ctx.rect(x0, z0, x1 - x0, z1 - z0);
    }
  }

  #rebuild(px, n, rects, frontRects, size) {
    this.px = px; this.rects = rects; this.frontRects = frontRects;
    const edge = SHADE_EDGE_W * px / n;
    // shade: outline of the union (stroke, then cut the inside away), fill on top
    this.shade = this.#canvas(this.shade, px);
    const s = this.shade.getContext('2d');
    s.strokeStyle = SHADE_EDGE; s.lineWidth = edge * 2;
    this.#rectsPath(s, rects, px, size); s.stroke();
    s.globalCompositeOperation = 'destination-out';
    this.#rectsPath(s, rects, px, size); s.fill();
    s.globalCompositeOperation = 'source-over';
    s.globalAlpha = SHADE_ALPHA; s.fillStyle = SHADE_COLOR;
    this.#rectsPath(s, rects, px, size); s.fill();
    // lit ground = everything but the shade (full opacity; the alpha is applied when drawn)
    this.lit = this.#canvas(this.lit, px);
    const l = this.lit.getContext('2d');
    l.fillStyle = SUN_COLOR; l.fillRect(0, 0, px, px);
    l.globalCompositeOperation = 'destination-out';
    this.#rectsPath(l, rects, px, size); l.fill();
    this.burnt = this.#canvas(this.burnt, px);
    this.burntPos = NaN;                 // re-rendered on the next draw with a burning front
  }

  #renderBurnt(line, size) {
    this.burntPos = line.pos; this.burntAxis = line.axis; this.burntDir = line.dir;
    const px = this.px;
    const c = this.#canvas(this.burnt, px);
    const b = c.getContext('2d');
    const p = Math.max(0, Math.min(px, (line.pos / size + 0.5) * px));
    const a = line.dir > 0 ? 0 : p;      // burnt side = behind the line (from the starting edge)
    const w = line.dir > 0 ? p : px - p;
    b.fillStyle = BURNT_COLOR;
    if (line.axis === 'z') b.fillRect(0, a, px, w); else b.fillRect(a, 0, w, px);
    if (this.frontRects) {               // only the front's own shade holds (canyons flood, night basins stay)
      b.globalCompositeOperation = 'destination-out';
      this.#rectsPath(b, this.frontRects, px, size); b.fill();
    }
    this.burnt = c;
  }
}
