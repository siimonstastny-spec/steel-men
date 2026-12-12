// STEEL MEN: Crew - cockpit instruments (block C4 content). Since block C10 they are drawn on the cockpit's screens
// (centre panel, 3D console layer): this class paints them into the shared screens atlas (cockpit/screens.js,
// cockpit/InstrumentPainter.js) and CockpitConsole shows the atlas as one CanvasTexture. Only input stays in the DOM:
// a transparent hit area over the energy triangle screen (drag a finger / the mouse = barycentric split ->
// onEnergy(shield, weapons, move)), positioned from the screen rects the console lays out on resize.
// The own mech schematic is drawn on the mid screen too; `schematicSlot` stays (HudCombat still fills it) but hidden.
// [C85 QA fix] The torso / legs slot rows are not in it any more (Hud's .smc-aux in the crosshair group).
// Heat, energy split, shield, part states, radar and lock are compared as rounded values every frame; a changed screen
// is repainted at most COCKPIT_SCREENS.redrawHz times per second (graphics tier). No allocation per frame.

import { el } from './dom.js';
import { cockpitScreens } from './cockpit/screens.js';
import { InstrumentPainter } from './cockpit/InstrumentPainter.js';

// the old .smc-instr panel (arenaStyles.js) becomes an invisible, zero-size container of the hit area
const ROOT_STYLE = {
  position: 'absolute', left: '0', top: '0', bottom: 'auto', width: '0', height: '0', padding: '0', border: '0',
  background: 'none', transform: 'none', display: 'block', overflow: 'visible', pointerEvents: 'none',
};

export class CockpitInstruments {
  /**
   * @param {HTMLElement} parent  HUD root
   * @param {(key: string, params?: object) => string} t
   * @param {object} sim          ArenaSim
   * @param {object} cfg          ARENA_HUD
   * @param {{ onEnergy?: (shield: number, weapons: number, move: number) => void }} [opts]
   */
  constructor(parent, t, sim, cfg, { onEnergy = null } = {}) {
    this.sim = sim;
    this.cfg = cfg;
    this.t = t;
    this.onEnergy = onEnergy;
    this.screens = cockpitScreens(sim);
    this.painter = new InstrumentPainter(this.screens, t, sim, cfg);
    const root = el('div', 'smc-instr', parent);
    Object.assign(root.style, ROOT_STYLE);
    this.root = root;
    this.triHit = el('div', 'smc-tri-hit', root);
    Object.assign(this.triHit.style, {
      position: 'absolute', left: '0', top: '0', width: '0', height: '0', pointerEvents: 'auto', touchAction: 'none',
      cursor: 'pointer',
    });
    this.schematicSlot = el('div', 'smc-mech-slot', root);   // HudCombat fills it; the mid screen shows the schematic
    this.schematicSlot.style.display = 'none';
    this.layoutVersion = -1;
    this.triVersion = 0;        // [C85 QA fix] +1 whenever the triangle's rect (triRect) was placed again (Hud: slot rows)
    this.glass = null;        // [C32] GlassHud of the light / clear levels: the triangle is drawn on the glass

    // triangle drag (pointer: finger or mouse; works without pointer lock)
    this.dragId = -1;
    this.rect = null;
    this.onDown = (e) => {
      if (this.dragId !== -1) return;
      e.preventDefault();
      e.stopPropagation();
      this.dragId = e.pointerId;
      this.rect = this.triHit.getBoundingClientRect();
      try { this.triHit.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
      this.dragTo(e);
    };
    this.onMove = (e) => {
      if (e.pointerId !== this.dragId) return;
      e.preventDefault();
      this.dragTo(e);
    };
    this.onUp = (e) => { if (e.pointerId === this.dragId) this.dragId = -1; };
    this.triHit.addEventListener('pointerdown', this.onDown);
    this.triHit.addEventListener('pointermove', this.onMove);
    this.triHit.addEventListener('pointerup', this.onUp);
    this.triHit.addEventListener('pointercancel', this.onUp);
    this.triHit.addEventListener('lostpointercapture', this.onUp);
    this.reset();
  }

  /** Forget cached values (new round) */
  reset() {
    this.painter.reset();
  }

  dragTo(e) {
    const r = this.rect;
    if (!r || r.width <= 0 || r.height <= 0) return;
    const src = this.glass ?? this.painter;
    const b = src.barycentric((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
    this.onEnergy?.(b.s, b.w, b.m);
  }

  /**
   * [C32] The energy triangle moves to the glass (GlassHud) or back to the cockpit screens (null): the hit area and the
   * drag follow it.
   */
  setGlass(glass) {
    if (glass === this.glass) return;
    this.glass = glass;
    this.layoutVersion = -1;
    this.dragId = -1;
  }

  /** Moves the triangle hit area over the triangle screen (after the console laid the screens out) or the glass one */
  placeHitArea() {
    const src = this.glass ?? this.screens;
    this.layoutVersion = src.layoutVersion;
    const r = this.glass ? this.glass.triRect : this.screens.rects.tri;
    const st = this.triHit.style;
    st.display = r.on ? 'block' : 'none';
    st.left = `${Math.round(r.x)}px`;
    st.top = `${Math.round(r.y)}px`;
    st.width = `${Math.round(r.w)}px`;
    st.height = `${Math.round(r.h)}px`;
    this.triVersion++;
  }

  /** [C85 QA fix] CSS px rect { x, y, w, h, on } of the energy triangle in use (the glass one or the console screen) */
  get triRect() {
    return this.glass ? this.glass.triRect : this.screens.rects.tri;
  }

  /**
   * @param {number} torsoYaw  view yaw (world; radar heading)
   * @param {{ shield: number, weapons: number, move: number }} target  energy split target (PlayerController.energy)
   */
  update(torsoYaw, target) {
    if (this.layoutVersion !== (this.glass ?? this.screens).layoutVersion) this.placeHitArea();
    this.painter.update(torsoYaw, target, performance.now());
  }

  dispose() {
    this.triHit.removeEventListener('pointerdown', this.onDown);
    this.triHit.removeEventListener('pointermove', this.onMove);
    this.triHit.removeEventListener('pointerup', this.onUp);
    this.triHit.removeEventListener('pointercancel', this.onUp);
    this.triHit.removeEventListener('lostpointercapture', this.onUp);
    this.painter.dispose();
    this.root.remove();
  }
}
