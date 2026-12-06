// STEEL MEN: Crew - CSS of the arena's DOM layers (HUD, touch outlines, pause / round-over overlay). Injected by
// Arena.js as one <style> element inside the arena root and removed with it. Class prefix: smc-.
// Grey PoC look; the cockpit instruments get their real design at the end of the project.

export const ARENA_CSS = `
.smc-arena { position: absolute; inset: 0; overflow: hidden; user-select: none; -webkit-user-select: none;
  touch-action: none; -webkit-touch-callout: none; font-family: inherit; color: #e6e9ec; }
.smc-input { position: absolute; inset: 0; touch-action: none; cursor: crosshair; }
.smc-hud, .smc-touch { position: absolute; inset: 0; pointer-events: none; }

/* --- instruments (top / centre only) --- */
.smc-panel { position: absolute; background: rgba(28, 31, 34, 0.55); border: 1px solid rgba(200, 205, 210, 0.25);
  padding: 6px 10px; font-size: 13px; line-height: 1.35; letter-spacing: 0.03em; }
.smc-tl { top: max(10px, env(safe-area-inset-top)); left: max(10px, env(safe-area-inset-left)); min-width: 150px; }
.smc-tc { top: max(10px, env(safe-area-inset-top)); left: 50%; transform: translateX(-50%); width: 220px; text-align: center; }
.smc-row { display: flex; justify-content: space-between; gap: 10px; }
.smc-label { opacity: 0.7; text-transform: uppercase; font-size: 11px; }
.smc-bar { position: relative; height: 7px; background: rgba(255, 255, 255, 0.12); margin: 3px 0 5px; overflow: hidden; }
.smc-fill { position: absolute; inset: 0; transform-origin: 0 50%; background: #c9ced3; }
.smc-hp .smc-fill { background: #b8d0b0; }
.smc-heat .smc-fill { background: #d8b878; }
.smc-heat.smc-hot .smc-fill { background: #e07a5f; }
.smc-heat-warn { visibility: hidden; color: #f08a6f; font-weight: bold; font-size: 12px; }
.smc-heat.smc-hot .smc-heat-warn { visibility: visible; }
.smc-twist { position: relative; height: 12px; margin: 4px auto 0; border-bottom: 1px solid rgba(255,255,255,0.35); }
.smc-twist-legs { position: absolute; left: 50%; bottom: -4px; width: 2px; height: 8px; margin-left: -1px; background: #8fa0b0; }
.smc-twist-torso { position: absolute; left: 50%; bottom: 0; width: 10px; height: 10px; margin-left: -5px;
  border: 2px solid #e6e9ec; border-bottom: none; }

/* --- crosshair and arm status --- */
.smc-cross { position: absolute; left: 50%; top: 50%; width: 0; height: 0; }
.smc-cross-dot { position: absolute; left: -2px; top: -2px; width: 4px; height: 4px; background: #f2f4f6; border-radius: 50%; }
.smc-cross-ring { position: absolute; left: -16px; top: -16px; width: 28px; height: 28px; border: 2px solid rgba(242,244,246,0.7);
  border-radius: 50%; }
.smc-aim { position: absolute; left: -6px; top: -6px; width: 8px; height: 8px; border: 2px solid rgba(160, 220, 255, 0.85);
  border-radius: 50%; visibility: hidden; }
.smc-hitmark { position: absolute; left: -22px; top: -22px; width: 44px; height: 44px; opacity: 0;
  background: linear-gradient(45deg, transparent 46%, #fff 46%, #fff 54%, transparent 54%),
              linear-gradient(-45deg, transparent 46%, #fff 46%, #fff 54%, transparent 54%);
  -webkit-mask: radial-gradient(circle, transparent 9px, #000 10px); mask: radial-gradient(circle, transparent 9px, #000 10px); }
.smc-hitmark.smc-on { opacity: 1; }
.smc-hitmark.smc-kill { filter: drop-shadow(0 0 3px #f6c35a) sepia(1) saturate(4); }
.smc-arm { position: absolute; top: 26px; width: 92px; font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; }
.smc-arm > div { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.smc-arm-l { right: 22px; text-align: right; }
.smc-arm-r { left: 22px; }
/* narrow screens (class set by Arena.js below ARENA_HUD.narrowWidthPx): smaller arm status under the crosshair */
.smc-narrow .smc-arm { top: 22px; width: 72px; font-size: 10px; letter-spacing: 0.02em; }
.smc-narrow .smc-arm-l { right: 6px; }
.smc-narrow .smc-arm-r { left: 6px; }
.smc-narrow .smc-panel { font-size: 12px; padding: 4px 8px; }
.smc-narrow .smc-tc { width: 180px; }
/* left-handed layout (mirrored touch controls, pause top-left): the stats panel moves to the top right */
.smc-mirror .smc-tl { left: auto; right: max(10px, env(safe-area-inset-right)); }
.smc-arm .smc-bar { height: 4px; margin: 2px 0; }
.smc-arm.smc-blocked { color: #f08a6f; }
.smc-arm.smc-blocked .smc-fill { background: #e07a5f; }
.smc-damage { position: absolute; inset: 0; box-shadow: inset 0 0 120px 30px rgba(220, 60, 40, 0.55); opacity: 0;
  transition: opacity 0.25s ease-out; }
.smc-damage.smc-on { opacity: 1; transition: none; }
.smc-hint { position: absolute; left: 50%; top: 36%; transform: translateX(-50%); padding: 6px 12px; white-space: nowrap;
  background: rgba(28, 31, 34, 0.6); font-size: 13px; visibility: hidden; }
.smc-hint.smc-on { visibility: visible; }

/* --- combat (block C2): own parts schematic, zone label, part messages, damage direction, enemy markers --- */
.smc-mech-slot { display: flex; justify-content: center; margin: 2px 0 6px; }
.smc-mech { position: relative; }
.smc-mp { position: absolute; box-sizing: border-box; border: 1px solid rgba(20, 22, 24, 0.6); }
.smc-p-ok { background: #9fbf98; }
.smc-p-dmg { background: #d8c070; }
.smc-p-crit { background: #e0704f; }
.smc-p-dead { background: rgba(40, 42, 44, 0.8); border-color: #e0704f; }
.smc-zone-label { position: absolute; left: 0; top: 44px; transform: translateX(-50%); white-space: nowrap;
  font-size: 12px; text-transform: uppercase; letter-spacing: 0.06em; visibility: hidden; color: #f2f4f6; }
.smc-zone-label.smc-on { visibility: visible; }
.smc-zone-label[data-role="core"] { color: #f6c35a; }
.smc-zone-label[data-role="leg"] { color: #a8c8e8; }
.smc-partmsg { position: absolute; left: 50%; top: 30%; transform: translateX(-50%); padding: 4px 12px; white-space: nowrap;
  background: rgba(28, 31, 34, 0.6); font-size: 14px; text-transform: uppercase; letter-spacing: 0.06em;
  visibility: hidden; color: #f6c35a; }
.smc-partmsg.smc-on { visibility: visible; }
.smc-partmsg.smc-own { color: #f08a6f; }
.smc-hitdir { position: absolute; left: -72px; top: -72px; width: 144px; height: 144px; box-sizing: border-box;
  border-radius: 50%; border: 5px solid transparent; border-top-color: rgba(240, 90, 60, 0.9); opacity: 0; }
.smc-marker { position: absolute; left: 0; top: 0; box-sizing: border-box; visibility: hidden;
  border: 2px solid rgba(255, 150, 120, 0.75); border-radius: 2px; }
.smc-marker.smc-on { visibility: visible; }
.smc-marker-dist { position: absolute; top: 100%; left: 50%; transform: translateX(-50%); margin-top: 2px;
  font-size: 11px; white-space: nowrap; color: rgba(255, 190, 170, 0.95); }
.smc-arm.smc-lost { color: #8a8e92; text-decoration: line-through; }
.smc-arm.smc-lost .smc-fill { background: transparent; }

/* --- touch zone outlines (over the cockpit levers) --- */
.smc-touch { visibility: hidden; }
.smc-touch.smc-on { visibility: visible; }
.smc-zone { position: absolute; border: 2px solid rgba(230, 233, 236, 0.28); border-radius: 50%; box-sizing: border-box;
  display: flex; align-items: center; justify-content: center; font-size: 12px; color: rgba(230, 233, 236, 0.6);
  text-transform: uppercase; letter-spacing: 0.04em; }
.smc-zone.smc-on { border-color: rgba(246, 214, 140, 0.85); background: rgba(246, 214, 140, 0.12); }
.smc-joy-base, .smc-joy-knob { left: 0; top: 0; }
.smc-joy-base { position: absolute; border: 2px solid rgba(230, 233, 236, 0.3); border-radius: 50%; box-sizing: border-box; }
.smc-joy-knob { position: absolute; background: rgba(230, 233, 236, 0.35); border-radius: 50%; }
.smc-joy-knob.smc-sprint { background: rgba(246, 214, 140, 0.7); }
.smc-joy-hint { position: absolute; border: 2px dashed rgba(230, 233, 236, 0.18); border-radius: 50%; box-sizing: border-box; }

/* --- pause / round over --- */
.smc-overlay { position: absolute; inset: 0; display: none; align-items: center; justify-content: center;
  background: rgba(12, 14, 16, 0.6); touch-action: manipulation; }
.smc-overlay.smc-on { display: flex; }
.smc-dialog { min-width: 260px; max-width: 90vw; padding: 18px 22px; background: rgba(30, 33, 36, 0.92);
  border: 1px solid rgba(200, 205, 210, 0.35); text-align: center; }
.smc-dialog h2 { margin: 0 0 12px; font-size: 22px; letter-spacing: 0.08em; text-transform: uppercase; }
.smc-stats { margin: 0 0 14px; font-size: 14px; line-height: 1.6; }
.smc-btn { display: block; width: 100%; min-height: 48px; margin: 8px 0 0; padding: 10px 16px; font: inherit; font-size: 16px;
  color: #e6e9ec; background: rgba(70, 75, 80, 0.9); border: 1px solid rgba(200, 205, 210, 0.4); cursor: pointer; }
.smc-btn:hover, .smc-btn:focus-visible { background: rgba(95, 101, 107, 0.95); outline: none; }
`;
