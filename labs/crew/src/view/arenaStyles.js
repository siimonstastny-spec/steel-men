// STEEL MEN: Crew - CSS of the arena's DOM layers (HUD, touch outlines, pause / round-over overlay). Injected by
// Arena.js as one <style> element inside the arena root and removed with it. Class prefix: smc-.
// Grey PoC look; the cockpit instruments get their real design at the end of the project.
// [C38] HUD size: Hud.setLook sets --smc-hud-s (shapes: the crosshair group), --smc-hud-t (text panels, never below
// HUD_SCALE.minTextScale) and --smc-hud-tc (= t / s: text inside the crosshair group) on .smc-hud; the panels use the
// `scale` property (it composes with their own translateX(-50%); the origin is the point that must stay put).
// [C46] The variables carry view x hudScale now (Hud.refit, src/view/cockpit/hudFit.js); the stats panel has its own
// --smc-tl-s / --smc-tl-dx (fitted: shrunk / shifted past the left ear) and a compact two-column form (smc-tl-compact);
// its sizes come from ARENA_HUD.fit.tl (the fit computes with the same numbers). No smc-narrow class any more.

import { CROSSHAIRS, CROSSHAIR_SHAPES, ARENA_HUD, DEFENSE_HUD, AUX_HUD } from '../config.js';   // [C60] DEFENSE_HUD.service colours, [C85] AUX_HUD

const TL = ARENA_HUD.fit.tl;

const attr = (s) => String(s).replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

/**
 * [C38] Crosshair drawing (inline SVG markup, CROSSHAIR_SHAPES): the shape over a dark rim in `color`. Used by the
 * HUD (Hud.setLook, on change only) and the settings preview. An unknown shape = the first of CROSSHAIRS.
 * @param {string} shape  CROSSHAIRS key
 * @param {string} color  CSS colour
 */
export function crosshairSvg(shape, color) {
  const C = CROSSHAIR_SHAPES;
  const s = C.shapes[shape] ?? C.shapes[CROSSHAIRS[0]];
  const h = C.size / 2;
  const strokes = (stroke, width) => s.lines.map((d) =>
    `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`).join('')
    + s.rings.map(([x, y, r]) => `<circle cx="${x}" cy="${y}" r="${r}" fill="none" stroke="${stroke}" stroke-width="${width}"/>`).join('');
  const dots = (fill, extra) => s.dots.map(([x, y, r]) => `<circle cx="${x}" cy="${y}" r="${r + extra}" fill="${fill}"/>`).join('');
  const rim = attr(C.rimColor), col = attr(color);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${C.size}" height="${C.size}" viewBox="${-h} ${-h} ${C.size} ${C.size}" overflow="visible">`
    + `${strokes(rim, C.stroke + 2 * C.rim)}${dots(rim, C.rim)}${strokes(col, C.stroke)}${dots(col, 0)}</svg>`;
}

export const ARENA_CSS = `
.smc-arena { position: absolute; inset: 0; overflow: hidden; user-select: none; -webkit-user-select: none;
  touch-action: none; -webkit-touch-callout: none; font-family: inherit; color: #e6e9ec; }
.smc-input { position: absolute; inset: 0; touch-action: none; cursor: crosshair; }
.smc-hud, .smc-touch { position: absolute; inset: 0; pointer-events: none; }
/* [C46 QA] Hud.resize reads the safe-area insets from its padding (the fit keeps the panels inside them) */
.smc-safe-probe { position: absolute; left: 0; top: 0; width: 0; height: 0; visibility: hidden;
  padding: env(safe-area-inset-top, 0px) env(safe-area-inset-right, 0px) env(safe-area-inset-bottom, 0px) env(safe-area-inset-left, 0px); }
.smc-hud { --smc-hud-s: 1; --smc-hud-t: 1; --smc-hud-tc: 1; --smc-tl-s: 1; --smc-tl-dx: 0px;
  --smc-def-s: 1; --smc-def-dx: 0px; --smc-def-top: ${ARENA_HUD.fit.defTopPx}px; }   /* [C38] [C46] HUD size / fit (Hud.refit) */

/* --- instruments (top / centre only) --- */
.smc-panel { position: absolute; background: rgba(28, 31, 34, 0.55); border: 1px solid rgba(200, 205, 210, 0.25);
  padding: 6px 10px; font-size: 13px; line-height: 1.35; letter-spacing: 0.03em; }
.smc-tl { top: max(10px, env(safe-area-inset-top)); left: calc(max(10px, env(safe-area-inset-left)) + var(--smc-tl-dx));
  width: ${TL.widthPx}px; box-sizing: border-box; padding: ${TL.padY}px ${TL.padX}px; border-width: ${TL.border}px;
  scale: var(--smc-tl-s); transform-origin: 0 0; }
/* [C46] fixed row height (ARENA_HUD.fit.tl.rowPx; the bar = 7 + 3 + 5 px = barPx): the fit knows the panel's height */
.smc-tl > .smc-row { height: ${TL.rowPx}px; align-items: center; white-space: nowrap; }
/* [C46] compact form (short views): armour | first stat, the armour bar across, then two stats per row */
.smc-tl.smc-tl-compact { display: grid; grid-template-columns: 1fr 1fr; grid-auto-flow: row dense;
  column-gap: ${TL.compactColGap}px; width: ${TL.compactWidthPx}px; padding: ${TL.compactPadY}px ${TL.padX}px; }
.smc-tl-compact > .smc-row { gap: ${TL.compactCellGap}px; overflow: hidden; }
.smc-tl-compact > .smc-bar { grid-column: 1 / -1; grid-row: 2; margin: 1px 0 2px; }
.smc-tc { top: max(10px, env(safe-area-inset-top)); left: 50%; transform: translateX(-50%); width: ${ARENA_HUD.fit.tcWidthPx}px; text-align: center;
  scale: var(--smc-hud-t); transform-origin: 0 0; }
.smc-row { display: flex; justify-content: space-between; gap: 10px; }
.smc-label { opacity: 0.7; text-transform: uppercase; font-size: 11px; }
.smc-bar { position: relative; height: 7px; background: rgba(255, 255, 255, 0.12); margin: 3px 0 5px; overflow: hidden; }
.smc-fill { position: absolute; inset: 0; transform-origin: 0 50%; background: #c9ced3; }
.smc-hp .smc-fill { background: #b8d0b0; }
.smc-twist { position: relative; height: 12px; margin: 4px auto 0; border-bottom: 1px solid rgba(255,255,255,0.35); }
.smc-twist-legs { position: absolute; left: 50%; bottom: -4px; width: 2px; height: 8px; margin-left: -1px; background: #8fa0b0; }
.smc-twist-torso { position: absolute; left: 50%; bottom: 0; width: 10px; height: 10px; margin-left: -5px;
  border: 2px solid #e6e9ec; border-bottom: none; }

/* --- crosshair and arm status --- */
.smc-cross { position: absolute; left: 50%; top: 50%; width: 0; height: 0; scale: var(--smc-hud-s); transform-origin: 0 0; }
/* [C38] crosshair shape (inline SVG of crosshairSvg; box size / offset set by Hud from CROSSHAIR_SHAPES.size) */
.smc-cross-shape { position: absolute; line-height: 0; }
.smc-cross-shape svg { display: block; }
.smc-aim { position: absolute; left: -6px; top: -6px; width: 8px; height: 8px; border: 2px solid rgba(160, 220, 255, 0.85);
  border-radius: 50%; visibility: hidden; }
.smc-hitmark { position: absolute; left: -22px; top: -22px; width: 44px; height: 44px; opacity: 0;
  background: linear-gradient(45deg, transparent 46%, #fff 46%, #fff 54%, transparent 54%),
              linear-gradient(-45deg, transparent 46%, #fff 46%, #fff 54%, transparent 54%);
  -webkit-mask: radial-gradient(circle, transparent 9px, #000 10px); mask: radial-gradient(circle, transparent 9px, #000 10px); }
.smc-hitmark.smc-on { opacity: 1; }
.smc-hitmark.smc-kill { filter: drop-shadow(0 0 3px #f6c35a) sepia(1) saturate(4); }
/* [C61] weak spot hit: bigger cross in its own colour (the kill marker replaces it, Hud.showHit) */
.smc-hitmark.smc-weak { scale: ${ARENA_HUD.weakMarkerScale};
  background: linear-gradient(45deg, transparent 44%, ${ARENA_HUD.weakMarkerColor} 44%, ${ARENA_HUD.weakMarkerColor} 56%, transparent 56%),
              linear-gradient(-45deg, transparent 44%, ${ARENA_HUD.weakMarkerColor} 44%, ${ARENA_HUD.weakMarkerColor} 56%, transparent 56%);
  filter: drop-shadow(0 0 3px ${ARENA_HUD.weakMarkerColor}); }
/* [C46 QA] sizes = ARENA_HUD.fit.crossArm* (the fit's crosshair reach) */
.smc-arm { position: absolute; top: ${ARENA_HUD.fit.crossArmTopPx}px; width: ${ARENA_HUD.fit.crossArmWidthPx}px; font-size: 11px;
  text-transform: uppercase; letter-spacing: 0.04em; scale: var(--smc-hud-tc); }
.smc-arm > div { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.smc-arm-l { right: ${ARENA_HUD.fit.crossArmInsetPx}px; text-align: right; transform-origin: 100% 0; }
.smc-arm-r { left: ${ARENA_HUD.fit.crossArmInsetPx}px; transform-origin: 0 0; }
/* [C46] (the smc-narrow rules are gone: the whole HUD scales with the view instead) */
/* left-handed layout (mirrored touch controls, pause top-left): the stats panel moves to the top right */
.smc-mirror .smc-tl { left: auto; right: calc(max(10px, env(safe-area-inset-right)) + var(--smc-tl-dx)); transform-origin: 100% 0; }
.smc-arm .smc-bar { height: 4px; margin: 2px 0; }
.smc-arm.smc-blocked { color: #f08a6f; }
.smc-arm.smc-blocked .smc-fill { background: #e07a5f; }
.smc-damage { position: absolute; inset: 0; box-shadow: inset 0 0 120px 30px rgba(220, 60, 40, 0.55); opacity: 0;
  transition: opacity 0.25s ease-out; }
.smc-damage.smc-on { opacity: 1; transition: none; }
.smc-hint { position: absolute; left: 50%; top: 36%; transform: translateX(-50%); padding: 6px 12px; text-align: center;
  max-width: calc(${ARENA_HUD.fit.hintMaxShare * 100}% / var(--smc-hud-t)); width: max-content;   /* [C46] wraps, off the glass sides */
  background: rgba(28, 31, 34, 0.6); font-size: 13px; visibility: hidden; scale: var(--smc-hud-t); transform-origin: 0 0; }
.smc-hint.smc-on { visibility: visible; }
/* [C46] Defense, own mech down: the "click to take control" hint would cover the building warning */
.smc-def-down .smc-hint.smc-on:not(.smc-spectate) { visibility: hidden; }
/* [C20] spectator strip (top, not over the watched mech); crosshair and target info hidden while spectating */
.smc-spectate { top: calc(max(10px, env(safe-area-inset-top)) + 54px * var(--smc-hud-t)); text-align: center; }
.smc-spectating .smc-cross, .smc-spectating .smc-tc { visibility: hidden; }
/* [C21] the own mech's armour and cockpit instruments (energy triangle) mean nothing while watching another mech */
.smc-spectating .smc-own { display: none; }
.smc-spectating .smc-instr { display: none !important; }   /* its root has an inline display: block */
/* [C25] Defense, own mech down (wreck, then the building overview) until the respawn: the same as a spectator */
.smc-def-down .smc-cross, .smc-def-down .smc-tc { visibility: hidden; }
.smc-def-down .smc-own { display: none; }
.smc-def-down .smc-instr { display: none !important; }

/* --- combat (block C2): own parts schematic, zone label, part messages, damage direction, enemy markers --- */
.smc-mech-slot { display: flex; justify-content: center; margin: 2px 0 6px; }
.smc-mech { position: relative; }
.smc-mp { position: absolute; box-sizing: border-box; border: 1px solid rgba(20, 22, 24, 0.6); }
/* [C85] torso / legs slot rows (HudCombat): dim while not ready, lit while ready; the howitzer's impact countdown
   (AUX_HUD). [C85 QA fix] They live in .smc-aux in the crosshair group (Hud.placeAux sets its top from hudFit.fitAuxBox:
   under the arm status boxes / hit arcs, or above the crosshair when the energy triangle is under them), centred,
   text scaled like the arm boxes (--smc-hud-tc); AUX_HUD.widthPx x rowPx per row = the fit's box */
.smc-mech-slot { flex-wrap: wrap; }
.smc-aux { position: absolute; left: 0; top: 0; width: ${AUX_HUD.widthPx}px; transform: translateX(-50%);
  scale: var(--smc-hud-tc); transform-origin: 0 0; pointer-events: none;
  text-shadow: 0 0 2px rgba(0, 0, 0, 0.95), 0 0 4px rgba(0, 0, 0, 0.7); }
.smc-aux-row, .smc-aux-impact { text-align: center; font-size: 12px; line-height: ${AUX_HUD.rowPx}px; height: ${AUX_HUD.rowPx}px;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.smc-aux-row.smc-aux-dim { opacity: ${AUX_HUD.dimOpacity}; }
.smc-aux-row.smc-aux-ready { color: #c8f0b8; }
.smc-aux-impact { color: #ffd27a; }
.smc-p-ok { background: #9fbf98; }
.smc-p-dmg { background: #d8c070; }
.smc-p-crit { background: #e0704f; }
.smc-p-dead { background: rgba(40, 42, 44, 0.8); border-color: #e0704f; }
.smc-p-broken { background: repeating-linear-gradient(45deg, rgba(40, 42, 44, 0.8) 0 3px, ${DEFENSE_HUD.service.armBrokenColor} 3px 5px);
  border-color: ${DEFENSE_HUD.service.armBrokenColor}; }
.smc-zone-label { position: absolute; left: 0; top: 44px; transform: translateX(-50%); white-space: nowrap;
  font-size: 12px; text-transform: uppercase; letter-spacing: 0.06em; visibility: hidden; color: #f2f4f6;
  scale: var(--smc-hud-tc); transform-origin: 0 0; }
.smc-zone-label.smc-on { visibility: visible; }
/* [C108] "shield up" under the zone label (HudCombat.shieldEl; shown by display while the raised cover holds) */
.smc-shield-up { position: absolute; left: 0; top: 62px; transform: translateX(-50%); white-space: nowrap;
  font-size: 12px; text-transform: uppercase; letter-spacing: 0.06em; color: #a8d8ff;
  text-shadow: 0 0 3px rgba(0, 0, 0, 0.8); scale: var(--smc-hud-tc); transform-origin: 0 0; pointer-events: none; }
.smc-zone-label[data-role="core"] { color: #f6c35a; }
.smc-zone-label[data-role="leg"] { color: #a8c8e8; }
/* [C16] pilot of the locked mech (network), above the crosshair; bottom offset = ARENA_HUD.lockLabelAbovePx (Hud.js) */
/* [C46 QA] at most the crosshair group's width (2 x ARENA_HUD.fit.crossReachGlassPx in real px x s: the box is scaled
   by tc inside the group's s), longer names end with an ellipsis */
.smc-lock-label { position: absolute; left: 0; transform: translateX(-50%); white-space: nowrap;
  max-width: calc(${2 * ARENA_HUD.fit.crossReachGlassPx}px / var(--smc-hud-tc)); overflow: hidden; text-overflow: ellipsis;
  font-size: 12px; text-transform: uppercase; letter-spacing: 0.06em; visibility: hidden; color: #f2f4f6;
  text-shadow: 0 0 3px rgba(0, 0, 0, 0.8); scale: var(--smc-hud-tc); transform-origin: 0 100%; }
.smc-lock-label.smc-on { visibility: visible; }
.smc-partmsg { position: absolute; left: 50%; top: 30%; transform: translateX(-50%); padding: 4px 12px; white-space: nowrap;
  background: rgba(28, 31, 34, 0.6); font-size: 14px; text-transform: uppercase; letter-spacing: 0.06em;
  visibility: hidden; color: #f6c35a; scale: var(--smc-hud-t); transform-origin: 0 0; }
.smc-partmsg.smc-on { visibility: visible; }
.smc-partmsg.smc-own { color: #f08a6f; }
.smc-hitdir { position: absolute; left: -${ARENA_HUD.fit.crossReachGlassPx}px; top: -${ARENA_HUD.fit.crossReachGlassPx}px;
  width: ${2 * ARENA_HUD.fit.crossReachGlassPx}px; height: ${2 * ARENA_HUD.fit.crossReachGlassPx}px; box-sizing: border-box;
  border-radius: 50%; border: 5px solid transparent; border-top-color: rgba(240, 90, 60, 0.9); opacity: 0; }
.smc-marker { position: absolute; left: 0; top: 0; box-sizing: border-box; visibility: hidden;
  border: 2px solid rgba(255, 150, 120, 0.75); border-radius: 2px; }
.smc-marker.smc-on { visibility: visible; }
.smc-marker-dist { position: absolute; top: 100%; left: 50%; transform: translateX(-50%); margin-top: 2px;
  font-size: 11px; white-space: nowrap; color: rgba(255, 190, 170, 0.95); }
/* [C82] co-op: pilot name over another human's mech (HudCombat.setNameplates). The anchor (zero size, moved by transform)
   is the point over the mech's top; the text hangs centred above it, scaled with the HUD text size, never takes taps */
.smc-nameplate { position: absolute; left: 0; top: 0; width: 0; height: 0; visibility: hidden; pointer-events: none; }
.smc-nameplate.smc-on { visibility: visible; }
.smc-nameplate-text { position: absolute; left: 0; bottom: 0; transform: translateX(-50%); white-space: nowrap;
  font-size: 13px; letter-spacing: 0.04em; color: rgba(150, 225, 255, 0.9); opacity: 0.85; pointer-events: none;
  text-shadow: 0 0 2px rgba(0, 0, 0, 0.95), 0 0 4px rgba(0, 0, 0, 0.7); scale: var(--smc-hud-t); transform-origin: 0 100%; }
.smc-arm.smc-lost { color: #8a8e92; text-decoration: line-through; }
.smc-arm.smc-lost .smc-fill { background: transparent; }

/* --- block C4: lock (crosshair ring, marker states) --- */
.smc-lockring { position: absolute; left: -24px; top: -24px; width: 48px; height: 48px; border-radius: 50%; --p: 0%;
  background: conic-gradient(rgba(246, 195, 90, 0.95) var(--p), transparent 0);
  -webkit-mask: radial-gradient(circle, transparent 20px, #000 21px); mask: radial-gradient(circle, transparent 20px, #000 21px);
  visibility: hidden; }
.smc-lockring[data-state="1"], .smc-lockring[data-state="2"] { visibility: visible; }
.smc-lockring[data-state="2"] { background: rgba(255, 90, 70, 0.95); }
.smc-marker.smc-lock-search { border-color: rgba(246, 195, 90, 0.95); border-style: dashed; }
.smc-marker.smc-lock-on { border-color: rgba(255, 80, 60, 1); border-width: 3px; box-shadow: 0 0 6px rgba(255, 80, 60, 0.7); }

/* --- block C4: cockpit console (bottom centre, between the thumb zones) --- */
.smc-instr { position: absolute; left: 50%; bottom: max(8px, env(safe-area-inset-bottom)); transform: translateX(-50%);
  display: flex; align-items: flex-end; gap: 10px; padding: 6px 10px; background: rgba(28, 31, 34, 0.6);
  border: 1px solid rgba(200, 205, 210, 0.25); font-size: 11px; line-height: 1.3; letter-spacing: 0.03em; }
.smc-ins { display: flex; flex-direction: column; align-items: center; }
.smc-heatcol { position: relative; width: 12px; height: 88px; margin: 3px 0; background: rgba(255, 255, 255, 0.12);
  overflow: hidden; }
.smc-heatred { position: absolute; left: 0; right: 0; top: 0; background: rgba(224, 112, 79, 0.35); }
.smc-heatfill { position: absolute; inset: 0; transform-origin: 50% 100%; transform: scaleY(0); background: #d8b878; }
.smc-ins-heat.smc-hot .smc-heatfill { background: #e07a5f; }
.smc-heatmark { position: absolute; left: -2px; right: -2px; height: 1px; background: rgba(160, 220, 255, 0.9); }
.smc-heatwarn { visibility: hidden; color: #f08a6f; font-weight: bold; }
.smc-ins-heat.smc-hot .smc-heatwarn { visibility: visible; }
.smc-ins-tri { position: relative; }
.smc-tri { display: block; touch-action: none; cursor: pointer; pointer-events: auto; }
.smc-tri-face { fill: rgba(255, 255, 255, 0.08); stroke: rgba(230, 233, 236, 0.6); stroke-width: 1.5; }
.smc-tri-axis { stroke: rgba(230, 233, 236, 0.18); stroke-width: 1; }
.smc-tri-knob { fill: none; stroke: #f6d68c; stroke-width: 2; }
.smc-tri-dot { fill: #a0dcff; }
.smc-tri-labels { display: flex; justify-content: space-between; gap: 6px; width: 100%; }
.smc-tri-label { display: flex; flex-direction: column; align-items: center; }
.smc-tri-pct { font-variant-numeric: tabular-nums; }
.smc-ins-mid { width: 92px; align-items: stretch; }
.smc-shield .smc-fill { background: #a0dcff; }
.smc-shieldcap { position: absolute; top: 0; bottom: 0; width: 2px; margin-left: -1px; background: #f2f4f6; }
.smc-ins-mid .smc-mech-slot { margin: 4px 0 0; }
.smc-radar { position: relative; border-radius: 50%; border: 1px solid rgba(230, 233, 236, 0.4);
  background: radial-gradient(circle, rgba(120, 200, 140, 0.10) 0, rgba(120, 200, 140, 0.04) 70%, transparent 71%); }
.smc-radar-me { position: absolute; left: 50%; top: 50%; width: 0; height: 0; margin: -6px 0 0 -4px;
  border-left: 4px solid transparent; border-right: 4px solid transparent; border-bottom: 9px solid #e6e9ec; }
.smc-rdot { position: absolute; left: -3px; top: -3px; width: 6px; height: 6px; border-radius: 50%; visibility: hidden; }
.smc-rdot.smc-on { visibility: visible; }
.smc-rdot-mech { background: #ff8a70; }
.smc-rdot-mech.smc-locked { box-shadow: 0 0 0 2px rgba(255, 80, 60, 0.9); }
.smc-rdot-mech.smc-friend { background: #7ad0ff; }
.smc-rdot-missile { left: -2px; top: -2px; width: 4px; height: 4px; background: #ffd27a; }
.smc-rdot-missile.smc-own { background: #e8f4ff; }
.smc-lockrow { width: 100%; margin-top: 3px; text-transform: uppercase; text-align: center; }
.smc-lockrow[data-state="1"] { color: #f6c35a; }
.smc-lockrow[data-state="2"] { color: #ff7a60; font-weight: bold; }
.smc-lockbar { height: 3px; margin: 2px 0 0; }
.smc-lockbar .smc-fill { background: currentColor; }

/* --- block C25: Defense (wave panel, banner, building warning, respawn, blocked, monster lock) --- */
/* [C46] place and size from the fit (Hud.refit, hudFit placeDef): under the torso panel, in its place at light / clear,
   or beside it on short views */
.smc-def { top: calc(max(10px, env(safe-area-inset-top)) + var(--smc-def-top)); left: calc(50% + var(--smc-def-dx));
  transform: translateX(-50%); width: ${ARENA_HUD.fit.defWidthPx}px; text-align: center; scale: var(--smc-def-s);
  transform-origin: 0 0; }
.smc-def-wave { font-size: 17px; font-weight: bold; letter-spacing: 0.1em; text-transform: uppercase; color: #f6d68c; }
.smc-def-status { font-size: 12px; opacity: 0.85; margin-bottom: 3px; font-variant-numeric: tabular-nums; }
.smc-def .smc-row { font-size: 12px; }
.smc-def-core .smc-fill { background: #8fd8f0; }
.smc-def-core.smc-def-low .smc-fill { background: #e0704f; }
.smc-def-core.smc-def-hit { box-shadow: 0 0 0 1px rgba(255, 110, 80, 0.9); }
.smc-def-boss { display: none; margin-top: 2px; }
.smc-def-boss.smc-on { display: block; }
.smc-def-boss .smc-label { color: #ff8a70; opacity: 1; }
.smc-def-boss .smc-fill { background: #ff5a40; }
/* banner / warning / respawn stacked under the wave panel (which grows by the boss bar): never over it, even at 720 px */
.smc-def-banner { position: absolute; left: 50%;
  top: min(max(22%, calc(env(safe-area-inset-top) + 196px * var(--smc-hud-t))), calc(100% - 64px * var(--smc-hud-t)));   /* [C38] under the scaled panel, on screen */
  transform: translateX(-50%); text-align: center;
  white-space: nowrap; font-size: 30px; font-weight: bold; letter-spacing: 0.14em; text-transform: uppercase;
  color: #f6d68c; text-shadow: 0 0 10px rgba(0, 0, 0, 0.8); visibility: hidden;
  scale: var(--smc-hud-t); transform-origin: 0 0; }   /* [C46] sized with the view (was smc-narrow 22 px) */
.smc-def-banner.smc-on { visibility: visible; }
.smc-def-banner-sub { font-size: 18px; color: #ff7a60; }
.smc-def-warn { position: absolute; left: 50%; top: min(max(31%, calc(env(safe-area-inset-top) + 268px * var(--smc-hud-t))), calc(100% - 34px * var(--smc-hud-t))); transform: translateX(-50%); padding: 4px 12px; white-space: nowrap;
  background: rgba(60, 20, 16, 0.7); color: #ff9a80; font-size: 14px; text-transform: uppercase; letter-spacing: 0.06em;
  visibility: hidden; scale: var(--smc-hud-t); transform-origin: 0 0; }
.smc-def-warn.smc-on { visibility: visible; animation: smc-def-blink 0.6s steps(2, start) infinite; }
.smc-def-respawn { position: absolute; left: 50%; top: min(max(42%, calc(env(safe-area-inset-top) + 306px * var(--smc-hud-t))), calc(100% - 40px * var(--smc-hud-t))); transform: translateX(-50%); padding: 6px 14px; white-space: nowrap;
  background: rgba(28, 31, 34, 0.7); font-size: 18px; letter-spacing: 0.06em; visibility: hidden;
  scale: var(--smc-hud-t); transform-origin: 0 0; }
.smc-def-respawn.smc-on { visibility: visible; }
.smc-def-blocked { position: absolute; left: 0; top: 60px; transform: translateX(-50%); white-space: nowrap; font-size: 13px;
  font-weight: bold; text-transform: uppercase; letter-spacing: 0.08em; color: #8fe0ff; visibility: hidden;
  scale: var(--smc-hud-tc); transform-origin: 0 0; }
.smc-def-blocked.smc-on { visibility: visible; }
.smc-hitdir.smc-def-blockdir { border-top-color: rgba(120, 210, 255, 0.95); opacity: 0; }
.smc-hitdir.smc-def-blockdir.smc-on { opacity: 1; }
.smc-def-mmark { border-color: rgba(255, 190, 110, 0.8); }
.smc-bar.smc-def-protect { animation: smc-def-blink 0.4s steps(2, start) infinite; }
/* [C109] Monster Hunter knock-down: own box (title + stop marks, hint, release bar), ally line, icons over downed allies */
.smc-def-pin { position: absolute; left: 50%; top: min(max(58%, calc(env(safe-area-inset-top) + 340px * var(--smc-hud-t))), calc(100% - 96px * var(--smc-hud-t)));
  transform: translateX(-50%); min-width: 220px; padding: 6px 14px 8px; text-align: center; white-space: nowrap;
  background: rgba(60, 20, 16, 0.72); border: 1px solid rgba(255, 122, 96, 0.7); scale: var(--smc-hud-t); transform-origin: 0 0; }
.smc-def-pin-head { display: flex; align-items: center; justify-content: center; gap: 12px; }
.smc-def-pin-title { font-size: 20px; font-weight: bold; letter-spacing: 0.16em; color: #ff9a80;
  animation: smc-def-blink 0.8s steps(2, start) infinite; }
.smc-def-pin-stop { font-size: 14px; color: rgba(255, 154, 128, 0.25); }
.smc-def-pin-stop.smc-on { color: #ffd27a; text-shadow: 0 0 6px rgba(255, 210, 122, 0.9); }
.smc-def-pin-hint { margin-top: 2px; font-size: 13px; color: #f6d68c; letter-spacing: 0.04em; }
.smc-bar.smc-def-pin-bar { margin-top: 6px; }
.smc-def-pin-bar .smc-fill { background: #ffd27a; }
.smc-def-pin-line { position: absolute; left: 50%; top: min(max(36%, calc(env(safe-area-inset-top) + 286px * var(--smc-hud-t))), calc(100% - 48px * var(--smc-hud-t)));
  transform: translateX(-50%); padding: 3px 12px; white-space: nowrap; font-size: 14px; letter-spacing: 0.06em;
  text-transform: uppercase; background: rgba(28, 31, 34, 0.7); color: #ffb08c; scale: var(--smc-hud-t); transform-origin: 0 0; }
/* [C112] signature warning over the sight ("Under you!" / "Tentacles!"; HudDefense.updateSig blinks it) */
.smc-def-sig { position: absolute; left: 50%; top: min(max(30%, calc(env(safe-area-inset-top) + 240px * var(--smc-hud-t))), calc(100% - 96px * var(--smc-hud-t)));
  transform: translateX(-50%); padding: 4px 16px; white-space: nowrap; font-size: 20px; font-weight: bold; letter-spacing: 0.1em;
  text-transform: uppercase; background: rgba(60, 18, 8, 0.72); color: #ff8a20; border: 1px solid #ff8a20;
  scale: var(--smc-hud-t); transform-origin: 0 0; pointer-events: none; }
/* [C113] ranged signatures: status icons under the sight (slowed / shield locked), white blinding over the whole view,
   ink blobs on the glass (HudDefense.updateRanged sets their opacity / count) */
.smc-def-rstat { position: absolute; left: 50%; top: min(max(64%, calc(env(safe-area-inset-top) + 380px * var(--smc-hud-t))), calc(100% - 72px * var(--smc-hud-t)));
  transform: translateX(-50%); display: flex; gap: 8px; scale: var(--smc-hud-t); transform-origin: 0 0; pointer-events: none; }
.smc-def-rstat span { padding: 2px 10px; font-size: 14px; font-weight: bold; letter-spacing: 0.08em; white-space: nowrap;
  text-transform: uppercase; border-radius: 3px; }
.smc-def-rstat .smc-slow { color: #10220a; background: #9fe06a; }
.smc-def-rstat .smc-lock { color: #fff2c8; background: #3a5ad8; box-shadow: 0 0 8px rgba(120, 150, 255, 0.8); }
.smc-def-blind { position: absolute; inset: 0; background: #ffffff; opacity: 0; pointer-events: none; }
.smc-def-ink { position: absolute; inset: 0; pointer-events: none; opacity: 0; }
.smc-def-ink i { position: absolute; width: 34vmin; height: 26vmin; border-radius: 48% 52% 44% 56%;
  background: radial-gradient(closest-side, rgba(6, 8, 18, 0.95), rgba(6, 8, 18, 0.8) 70%, rgba(6, 8, 18, 0)); }
.smc-def-pin-icon { position: absolute; left: 0; top: 0; padding: 1px 6px; font-size: 12px; font-weight: bold;
  letter-spacing: 0.08em; white-space: nowrap; color: #2a0f0a; background: #ff9a80; border-radius: 3px;
  box-shadow: 0 0 8px rgba(255, 122, 96, 0.8); pointer-events: none; animation: smc-def-blink 0.6s steps(2, start) infinite; }
@keyframes smc-def-blink { to { opacity: 0.35; } }

/* --- touch zone outlines (over the cockpit levers) --- */
.smc-touch { visibility: hidden; }
.smc-touch.smc-on { visibility: visible; }
.smc-zone { position: absolute; border: 2px solid rgba(230, 233, 236, 0.28); border-radius: 50%; box-sizing: border-box;
  display: flex; align-items: center; justify-content: center; font-size: 12px; color: rgba(230, 233, 236, 0.6);
  text-transform: uppercase; letter-spacing: 0.04em; }
.smc-zone.smc-on { border-color: rgba(246, 214, 140, 0.85); background: rgba(246, 214, 140, 0.12); }
.smc-zone-service { border-color: ${DEFENSE_HUD.service.titleColor}; color: ${DEFENSE_HUD.service.titleColor}; }
.smc-zone-aux { font-size: 12px; border-style: dashed; }   /* [C85] torso / legs slot buttons (TouchControlsView) */
.smc-zone-shield { border-style: double; border-color: #a8d8ff; color: #a8d8ff; }   /* [C108] fire button of a shield arm */
.smc-joy-base, .smc-joy-knob { left: 0; top: 0; }
.smc-joy-base { position: absolute; border: 2px solid rgba(230, 233, 236, 0.3); border-radius: 50%; box-sizing: border-box; }
.smc-joy-knob { position: absolute; background: rgba(230, 233, 236, 0.35); border-radius: 50%; }
.smc-joy-knob.smc-sprint { background: rgba(246, 214, 140, 0.7); }
.smc-joy-hint { position: absolute; border: 2px dashed rgba(230, 233, 236, 0.18); border-radius: 50%; box-sizing: border-box; }

/* --- pause / round over: [C137] the RTS in-game menu and end screen (user 2026-12-15 "the same style as in the RTS").
   Own copy of ../steel-mans src/ui/match.css (.match-overlay, .match-card, .match-scroll, buttons, .won / .lost title,
   [UX1] hazard stripe of an irreversible action); the card wears the universal frame .p9.sym (frame2.css), colours and
   fonts are the menu.css variables. Not the HUD: nothing above this line changes. --- */
.smc-overlay { position: absolute; inset: 0; display: none; align-items: center; justify-content: center; padding: 8px;
  box-sizing: border-box; background: rgba(0, 0, 0, 0.6); touch-action: manipulation;
  font-family: var(--menu-font); color: var(--menu-text); font-size: var(--ui-font-dialog, 14px); }
.smc-overlay.smc-on { display: flex; }
.smc-dialog { display: flex; flex-direction: column; min-width: 260px; max-width: calc(100vw - 24px); max-height: 100%;
  box-sizing: border-box; text-align: center; }
.smc-dialog-body { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; }
.smc-dialog h2 { margin: 0 0 12px; font-size: 22px; text-transform: uppercase; letter-spacing: 0.18em; color: var(--menu-text-bright); }
.smc-dialog.smc-won h2 { color: var(--menu-accent); text-shadow: var(--menu-neon-glow); }
.smc-dialog.smc-lost h2 { color: color-mix(in srgb, var(--menu-accent) 60%, #e0645a);
  text-shadow: 0 0 10px color-mix(in srgb, var(--menu-accent) 40%, transparent); }
.smc-stats { margin: 0 0 8px; font-size: 13px; line-height: 1.5; text-align: left; }
.smc-dialog .smc-stats > .smc-row { padding: 1px 4px; border-bottom: 1px solid var(--menu-border-soft); }
.smc-dialog .smc-label { opacity: 1; color: var(--menu-muted); letter-spacing: 0.1em; }
.smc-dialog .smc-stats > .smc-row.smc-label { padding-top: 8px; color: var(--menu-accent); border-bottom-color: var(--menu-border); }
.smc-btn { display: block; width: 100%; min-height: var(--ui-hit-target, 32px); margin: 8px 0 0; padding: 8px 16px; box-sizing: border-box;
  color: var(--menu-text); background: var(--menu-brushed), var(--menu-plate); border: 1px solid var(--menu-border); border-radius: 0;
  cursor: pointer; font: 700 14px var(--menu-font); text-transform: uppercase; letter-spacing: 0.12em;
  box-shadow: var(--menu-edge), var(--menu-drop); transition: background 0.12s, border-color 0.12s, box-shadow 0.12s; }
.smc-btn:hover { border-color: var(--menu-accent); color: var(--menu-text-bright); box-shadow: var(--menu-edge), var(--menu-drop), var(--menu-neon-glow); }
.smc-btn:focus-visible { outline: 1px solid var(--menu-accent); outline-offset: 2px; border-color: var(--menu-accent);
  color: var(--menu-text-bright); box-shadow: var(--menu-edge), var(--menu-drop), var(--menu-neon-glow); }
.smc-btn:active { transform: translateY(1px); }
.smc-btn:disabled { color: var(--menu-faint); background: #1a1e23; border-color: var(--menu-border-soft); box-shadow: none; cursor: not-allowed; }
.smc-btn.primary { color: var(--menu-accent-text); border-color: color-mix(in srgb, var(--menu-accent) 60%, #fff);
  background: linear-gradient(180deg, color-mix(in srgb, var(--menu-accent) 70%, #fff), var(--menu-accent) 55%, color-mix(in srgb, var(--menu-accent) 65%, #000)); }
.smc-btn.danger { position: relative; padding-left: 30px; border-color: var(--hud-hazard, #e8b423);
  background: linear-gradient(180deg, #8a3434, var(--menu-danger-bg)); }
.smc-btn.danger::before { content: ""; position: absolute; left: 0; top: 0; bottom: 0; width: 14px; pointer-events: none;
  background: repeating-linear-gradient(-45deg, var(--hud-hazard, #e8b423) 0 4px, var(--hud-hazard-ink, #111) 4px 8px); }
.smc-btn.danger:hover:not(:disabled), .smc-btn.danger:focus-visible { border-color: var(--hud-hazard, #e8b423); }
/* same breakpoints as menu.css / match.css (UI_SCALE compact / tiny; @media cannot read var()) */
@media (max-height: 799px), (max-width: 1099px) {
  .smc-dialog h2 { margin-bottom: 8px; font-size: 18px; }
  .smc-btn { margin-top: 6px; padding-top: 4px; padding-bottom: 4px; }
}
@media (max-height: 649px) {
  .smc-dialog h2 { margin-bottom: 6px; font-size: 16px; }
  .smc-stats { font-size: 12px; line-height: 1.4; }
  .smc-btn { margin-top: 4px; }
}
`;
