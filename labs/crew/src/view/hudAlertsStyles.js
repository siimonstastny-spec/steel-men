// STEEL MEN: Crew - styles of the HUD alerts (block C59, src/view/HudAlerts.js). Injected by HudAlerts into the HUD root.
// Size follows the HUD text scale (--smc-hud-t: view fit x HUD size, set by Hud.refit); the info colour follows the
// cockpit glass glow (--smc-alert-info, HudAlerts.setGlow). Colours, periods and sizes: HUD_ALERTS (config/announcer.js),
// handed over as CSS variables. The banner sits where the strips are (HudAlerts hides the strips while it shows).
import { HUD_ALERTS } from '../config.js';

const A = HUD_ALERTS;
const TOP = `max(${A.topShare}%, calc(env(safe-area-inset-top, 0px) + ${A.topPx}px * var(--smc-hud-t)))`;
const VARS = `--smc-alert-crit: ${A.colors.critical}; --smc-alert-warn: ${A.colors.warning}; --smc-alert-info: ${A.colors.info};
  --smc-alert-draw: ${A.colors.draw};`;

export const HUD_ALERTS_CSS = `
.smc-alerts { position: absolute; left: 50%; top: ${TOP};
  transform: translateX(-50%); display: flex; flex-direction: column; align-items: center; gap: 4px;
  scale: var(--smc-hud-t); transform-origin: 0 0; pointer-events: none; ${VARS} }
.smc-alerts.smc-hidden, .smc-alert-banner.smc-hidden { visibility: hidden; }
.smc-alert-marks { display: flex; gap: 6px; min-height: 18px; }
.smc-alert-mark { display: none; padding: 1px 7px; font-size: 11px; letter-spacing: 0.08em; text-transform: uppercase;
  border: 1px solid currentColor; background: rgba(20, 10, 8, 0.45); white-space: nowrap; }
.smc-alert-mark.smc-on { display: block; }
.smc-alert-mark[data-cls="critical"] { color: var(--smc-alert-crit); }
.smc-alert-mark[data-cls="warning"] { color: var(--smc-alert-warn); }
.smc-alert-mark.smc-blink { animation: smc-alert-blink ${A.markBlinkSec}s steps(2, jump-none) infinite; }
.smc-alert { display: flex; align-items: center; gap: 8px; padding: 4px 14px; min-width: 150px; justify-content: center;
  font-size: 14px; font-weight: 600; letter-spacing: 0.1em; text-transform: uppercase; white-space: nowrap;
  background: rgba(16, 18, 20, 0.6); border-left: 3px solid currentColor; border-right: 3px solid currentColor;
  opacity: 0; transition: opacity ${A.fadeSec}s ease-out; }
.smc-alert.smc-on { opacity: 1; transition: none; }
.smc-alert[data-cls="critical"] { color: var(--smc-alert-crit); }
.smc-alert[data-cls="warning"] { color: var(--smc-alert-warn); }
.smc-alert[data-cls="info"] { color: var(--smc-alert-info); }
.smc-alert[data-cls="critical"].smc-on .smc-alert-text { animation: smc-alert-blink ${A.textBlinkSec}s steps(2, jump-none) infinite; }
.smc-alert-icon { font-size: 12px; line-height: 1; }
.smc-alert[data-cls="critical"] .smc-alert-icon::before { content: '\\25B2\\25B2'; }
.smc-alert[data-cls="warning"] .smc-alert-icon::before { content: '\\25B2'; }
.smc-alert[data-cls="info"] .smc-alert-icon::before { content: '\\25C6'; }
.smc-alert-banner { position: absolute; left: 50%; top: ${TOP}; transform: translateX(-50%); pointer-events: none;
  font-size: calc(${A.bannerFontPx}px * var(--smc-hud-t)); font-weight: 700; letter-spacing: 0.22em; text-transform: uppercase;
  white-space: nowrap; text-shadow: 0 0 12px currentColor; opacity: 0; transition: opacity ${A.fadeSec}s ease-out; ${VARS} }
.smc-alert-banner.smc-on { opacity: 1; transition: none; }
.smc-alert-banner[data-kind="win"] { color: var(--smc-alert-info); }
.smc-alert-banner[data-kind="lose"] { color: var(--smc-alert-crit); }
.smc-alert-banner[data-kind="draw"] { color: var(--smc-alert-draw); }
.smc-alert-vignette { position: absolute; inset: 0; pointer-events: none; opacity: 0;
  transition: opacity ${A.vignetteFadeSec}s ease-out;
  box-shadow: inset 0 0 ${A.vignetteBlurPx}px ${A.vignetteSpreadPx}px ${A.vignetteColor}; }
.smc-alert-vignette.smc-on { animation: smc-alert-pulse ${A.vignettePulseSec}s ease-in-out infinite; }
@keyframes smc-alert-blink { 0% { opacity: 1; } 100% { opacity: 0.35; } }
@keyframes smc-alert-pulse { 0%, 100% { opacity: var(--smc-vig, 0.5); } 50% { opacity: calc(var(--smc-vig, 0.5) * ${A.vignettePulseLow}); } }
`;
