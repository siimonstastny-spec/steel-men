// Steel Men – HUD / radar colours derived from the colour the player picked (lobby / new game, TEAMS[team].color).
// Pure functions, no DOM, no allocation beyond the returned object (called once per match start / colour change).
//   hudColorsFor(colorHex) -> { primary, accent, neon, panelTop, panelBottom, frameFilter } | null (invalid colour)
import { HUD_COLOR as C } from '../config.js';

const HEX_RE = /^#[0-9a-f]{6}$/i;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function toHsl(hex) {
  const r = parseInt(hex.slice(1, 3), 16) / 255, g = parseInt(hex.slice(3, 5), 16) / 255, b = parseInt(hex.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  const l = (max + min) / 2;
  let h = 0;
  if (d > 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  return { h, s, l };
}

function hslToHex(h, s, l) {
  const k = (n) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n) => Math.round(255 * (l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1))))).toString(16).padStart(2, '0');
  return `#${f(0)}${f(8)}${f(4)}`;
}

const hsla = (h, s, l, a) => `hsla(${Math.round(h)}, ${Math.round(s * 100)}%, ${Math.round(l * 100)}%, ${a})`;

/** [C2-2] Grey / black / white player colour: no hue anywhere (grayscale frame, light grey neon, untinted panels). `l` = HSL lightness. */
function neutralColors(l) {
  const light = clamp(l, C.minLightness, C.maxLightness);
  const neonL = C.neutralNeonLightness + (C.neutralNeonLightnessDark - C.neutralNeonLightness) * (1 - l); // darker player → lighter lines
  const brightness = (C.neutralBrightnessBase + C.neutralBrightnessLight * l).toFixed(2);
  return {
    primary: hslToHex(0, 0, light),
    accent: hslToHex(0, 0, clamp(light + C.neutralAccentLightnessAdd, light, C.accentMaxLightness)),
    neon: hslToHex(0, 0, neonL),
    panelTop: hsla(0, 0, C.panelTopLightness, C.neutralPanelAlpha),
    panelBottom: hsla(0, 0, C.panelBottomLightness, C.neutralPanelAlpha),
    frameFilter: `grayscale(1) brightness(${brightness}) contrast(${C.neutralContrast})`,
  };
}

/** HUD colours for a player colour '#rrggbb'. Too dark / grey colours are lightened / tinted; null for an invalid colour. */
export function hudColorsFor(colorHex) {
  if (typeof colorHex !== 'string' || !HEX_RE.test(colorHex)) return null;
  const { h, s, l } = toHsl(colorHex);
  if (s < C.neutralSaturation) return neutralColors(l);
  const sat = clamp(s, C.minSaturation, C.maxSaturation);
  const light = clamp(l, C.minLightness, C.maxLightness);
  const hue = s === 0 ? C.frameBaseHue : h; // pure grey has no hue: keep the artwork blue
  const accentHue = (hue + C.accentHueShift + 360) % 360;
  const rotate = Math.round(((hue - C.frameBaseHue) % 360 + 360) % 360);
  return {
    primary: hslToHex(hue, sat, light),
    accent: hslToHex(accentHue, sat, clamp(light + C.accentLightnessAdd, light, C.accentMaxLightness)),
    neon: hslToHex(hue, sat, clamp(C.neonLightness, C.minLightness, C.maxLightness)),
    panelTop: hsla(hue, sat * C.panelSaturation / C.maxSaturation, C.panelTopLightness, C.panelAlpha),
    panelBottom: hsla(hue, sat * C.panelSaturation / C.maxSaturation, C.panelBottomLightness, C.panelAlpha),
    frameFilter: `hue-rotate(${rotate}deg) saturate(${C.frameSaturate})`,
  };
}
