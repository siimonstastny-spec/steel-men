// Key bindings. KEYBINDINGS = the shipped defaults (docs/blocks/_interface.md); it is never modified at run time -
// the profile stores only the remapped actions and src/ui/SettingsKeybindings.js merges them (resolveKeybindings).
// A value is a KeyboardEvent.code or 'Mouse0' / 'Mouse1' / 'Mouse2' (mouse buttons).

export const KEYBINDINGS = Object.freeze({
  moveForward: Object.freeze(['KeyW']),
  moveBack: Object.freeze(['KeyS']),
  turnLeft: Object.freeze(['KeyA']),
  turnRight: Object.freeze(['KeyD']),
  sprint: Object.freeze(['ShiftLeft']),
  fireLeft: Object.freeze(['Mouse0']),
  fireRight: Object.freeze(['Mouse2']),
  centerTorso: Object.freeze(['KeyC']),
  lockTarget: Object.freeze(['KeyR']),
  ability1: Object.freeze(['KeyQ']),
  ability2: Object.freeze(['KeyE']),
  ability3: Object.freeze(['KeyF']),
  shieldBash: Object.freeze([]),                // [C108] bash with the physical shield arm: no default key (Settings)
  energyBalanced: Object.freeze(['Digit1']),   // [C4] reactor energy presets
  energyAttack: Object.freeze(['Digit2']),
  energyDefense: Object.freeze(['Digit3']),
  energySpeed: Object.freeze(['Digit4']),
  freeCursor: Object.freeze(['KeyX']),          // [C4] releases pointer lock without pausing (cockpit instruments)
  service: Object.freeze(['KeyV']),             // [C60] service at the building (Defense): start / end
  buildMenu: Object.freeze(['KeyB']),           // [C76] Defense build bar open / close
  buildRotate: Object.freeze(['KeyT']),         // [C76] rotate the hologram +90° (also the mouse wheel)
  structureRepair: Object.freeze(['KeyG']),     // [C76] repair the aimed structure
  structureDemolish: Object.freeze(['KeyZ']),   // [C76] hold: demolish the own aimed structure
  ready: Object.freeze(['Enter']),              // [C79] ready during the first Defense countdown (all ready -> 5 s)
  pause: Object.freeze(['Escape']),
});

/** Actions that cannot be remapped */
export const KEYS_FIXED = Object.freeze(['pause']);

/** Remappable actions in display order (i18n: key.<action>) */
export const KEY_ACTIONS = Object.freeze(Object.keys(KEYBINDINGS).filter((a) => !KEYS_FIXED.includes(a)));

/** Keys shown / editable per action (primary + alternative) */
export const KEY_SLOTS = 2;

/** Mouse buttons that can be bound (Mouse<button> = MouseEvent.button) */
export const MOUSE_BUTTONS = Object.freeze([0, 1, 2]);
export const MOUSE_CODE_PREFIX = 'Mouse';

/** Keys that cannot be bound at all (browser keys, Escape = pause) */
export const FORBIDDEN_KEYS = Object.freeze(['Escape', 'F5', 'F11', 'F12', 'Tab', 'MetaLeft', 'MetaRight', 'ContextMenu']);
