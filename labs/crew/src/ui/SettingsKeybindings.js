// STEEL MEN: Crew - key bindings: defaults (KEYBINDINGS, never modified), merging the saved remaps, validation, key names.
// The profile stores only the remapped actions (settings.keybindings = { action: [codes] }); resolveKeybindings builds the
// full { action: string[] } object that main.js hands to the arena.
import { FORBIDDEN_KEYS, KEYBINDINGS, KEY_ACTIONS, KEYS_FIXED, MOUSE_BUTTONS, MOUSE_CODE_PREFIX } from '../config.js';
import { getSettings } from '../core/Profile.js';
import { t } from '../i18n/i18n.js';

export const REMAPPABLE = KEY_ACTIONS;

/** Default codes of an action (a fresh array) */
export const defaultKeys = (action) => [...KEYBINDINGS[action]];

const isCode = (c) => typeof c === 'string' && c.length > 0;

/** Full key bindings { action: string[] }: the defaults, remappable actions replaced by the saved ones (a fresh object).
 *  `saved` = settings.keybindings; garbage in it is ignored, a fixed action (pause) always keeps its default. */
export function resolveKeybindings(saved = getSettings().keybindings) {
  const out = {};
  for (const action of Object.keys(KEYBINDINGS)) {
    const codes = saved?.[action];
    const remapped = !KEYS_FIXED.includes(action) && Array.isArray(codes) && codes.every(isCode) && !codes.some((c) => FORBIDDEN_KEYS.includes(c));
    out[action] = remapped ? [...codes] : defaultKeys(action);
  }
  return out;
}

/** Only the actions that differ from the defaults (what the profile stores) */
export function keybindingsDiff(keys) {
  const diff = {};
  for (const a of REMAPPABLE) if (JSON.stringify(keys[a]) !== JSON.stringify(defaultKeys(a))) diff[a] = [...keys[a]];
  return diff;
}

/** Code of a mouse button ('Mouse0' for the left one), null for a button that cannot be bound */
export const mouseCode = (button) => (MOUSE_BUTTONS.includes(button) ? `${MOUSE_CODE_PREFIX}${button}` : null);

/**
 * Checks whether `code` may be put on slot `slot` of `action`, against `keys` ({ action: string[] }, the draft).
 * @returns {null | {reason: 'forbidden'|'conflict', other?: string}}
 */
export function validateKey(keys, action, slot, code) {
  if (FORBIDDEN_KEYS.includes(code)) return { reason: 'forbidden' };
  // the fixed actions (pause) keep their keys too: no other action may take them
  for (const other of Object.keys(KEYBINDINGS)) {
    const list = KEYS_FIXED.includes(other) ? KEYBINDINGS[other] : keys[other];
    for (let i = 0; i < list.length; i++) {
      if (list[i] === code && !(other === action && i === slot)) return { reason: 'conflict', other };
    }
  }
  return null;
}

/** Human-readable name of a key code or mouse button */
export function keyLabel(code) {
  if (!code) return '';
  if (code.startsWith(MOUSE_CODE_PREFIX)) return t(`key.mouse${code.slice(MOUSE_CODE_PREFIX.length)}`);
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Arrow')) return { Up: '↑', Down: '↓', Left: '←', Right: '→' }[code.slice(5)] ?? code;
  return code.replace('Numpad', 'Num ').replace('Left', ' L').replace('Right', ' R').trim();
}
