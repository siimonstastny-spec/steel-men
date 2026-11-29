// Steel Men – shared team colour picker: preset swatches (MENU.teamPalette) + one custom swatch (native colour input).
// Used by the new-game menu, the multiplayer lobby and the profile settings. The look comes from menu.css (.swatches / .swatch).
// Callers keep their own event handling: buttons carry `data-value` (the colour) plus the caller's attributes.
import { MENU } from '../config.js';
import { colorsTooSimilar } from '../core/ColorCheck.js';
import { t } from '../i18n/i18n.js';

const NO_COLOR_VALUE = '#808080'; // initial value of the custom input when no colour is chosen
const escapeHtml =(s) => String(s).replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
const isPreset = (color) => MENU.teamPalette.some((p) => p.color === color);

/**
 * HTML of the picker.
 * @param {object} o
 * @param {string} o.color        current colour '#rrggbb'
 * @param {string[]} [o.others]   colours of the other players: too similar swatches are disabled
 * @param {string} [o.buttonAttrs] extra attributes of every preset button (e.g. `data-lb="color"`)
 * @param {string} [o.inputAttrs]  extra attributes of the custom colour input
 */
export function colorPickerHtml({ color, others = [], buttonAttrs = '', inputAttrs = '' }) {
  const palette = MENU.teamPalette.map((p) => {
    const blocked = others.some((c) => colorsTooSimilar(c, p.color));
    return `<button class="swatch${p.color === color ? ' on' : ''}${blocked ? ' blocked' : ''}" ${buttonAttrs} data-value="${p.color}"
        title="${escapeHtml(t(p.nameKey))}" aria-label="${escapeHtml(t(p.nameKey))}" aria-pressed="${p.color === color}" style="--c:${p.color}"${blocked ? ' disabled' : ''}></button>`;
  }).join('');
  const preset = !color || isPreset(color); // '' = no colour chosen (profile favourite): custom swatch stays off
  return `<div class="swatches">${palette}
      <label class="swatch custom${preset ? '' : ' on'}" title="${escapeHtml(t('setup.customColor'))}" style="--c:${preset ? 'transparent' : color}">
        <input type="color" ${inputAttrs} value="${escapeHtml(color || NO_COLOR_VALUE)}" aria-label="${escapeHtml(t('setup.customColor'))}"><span>+</span></label></div>`;
}

/** Updates an already rendered picker (the `.swatches` element or a parent holding exactly one) without redrawing it */
export function syncColorPicker(root, color, others = []) {
  for (const b of root.querySelectorAll('.swatch[data-value]')) {
    const blocked = others.some((c) => colorsTooSimilar(c, b.dataset.value));
    b.classList.toggle('on', b.dataset.value === color);
    b.classList.toggle('blocked', blocked);
    b.setAttribute('aria-pressed', String(b.dataset.value === color));
    b.disabled = blocked;
  }
  const custom = root.querySelector('.swatch.custom');
  if (!custom) return;
  const preset = !color || isPreset(color);
  custom.classList.toggle('on', !preset);
  custom.style.setProperty('--c', preset ? 'transparent' : color);
  custom.querySelector('input').value = color || NO_COLOR_VALUE;
}
