// Steel Men – [K7] shared bits of the cooperative campaign UI: named constants (COOP_UI, until config.js gets the section),
// lazy loading of coop.css, escaping, error texts. UI only.
import { LOBBY, COOP_UI as COOP_UI_CFG } from '../../config.js';
import { t } from '../../i18n/i18n.js';

/** Constants of the coop UI: config.js COOP_UI + the lobby limits it shares (LOBBY) */
export const COOP_UI = {
  ...COOP_UI_CFG,
  nameMaxLength: LOBBY.nameMaxLength, // game name
  passwordMaxLength: LOBBY.passwordMaxLength,
  codeMaxLength: LOBBY.codeMaxLength,
  copyFeedbackMs: LOBBY.copyFeedbackMs,
};

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export { esc };

let linked = false;
/** coop.css is loaded by the modules that need it (like lobby.css by LobbyScreen); index.html may link it as well – harmless */
export function ensureCoopCss() {
  if (linked || typeof document === 'undefined') return;
  linked = true;
  try {
    const href = new URL('./coop.css', import.meta.url).href;
    if (document.querySelector(`link[href="${href}"]`)) return;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    document.head.appendChild(link);
  } catch { /* no DOM / odd URL: the UI still works, just unstyled */ }
}

let lobbyLinked = false;
/** [UPR2] lobby.css (game list rows, visibility buttons, spinner) – LobbyScreen links it too; a second call is harmless */
export function ensureLobbyCss() {
  if (lobbyLinked || typeof document === 'undefined') return;
  lobbyLinked = true;
  try {
    const href = new URL('../lobby.css', import.meta.url).href;
    if (document.querySelector(`link[href="${href}"]`)) return;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    document.head.appendChild(link);
  } catch { /* unstyled */ }
}

/** [UPR2] The host's last room visibility in this tab (survives the Next / Retry reload), else COOP_UI.defaultVisibility */
export function loadCoopVisibility() {
  let v = null;
  try { v = globalThis.sessionStorage?.getItem(COOP_UI.visibilityKey) ?? null; } catch { v = null; }
  return LOBBY.visibilities.includes(v) ? v : COOP_UI.defaultVisibility;
}

export function saveCoopVisibility(v) {
  if (!LOBBY.visibilities.includes(v)) return;
  try { globalThis.sessionStorage?.setItem(COOP_UI.visibilityKey, v); } catch { /* private mode: default next time */ }
}

const has = (key) => t(key) !== key;

/** Text of an error from CoopSession / the transport: an Error with i18nKey, an i18n key, a code (`lobby.error.<code>`), a message */
export function errorText(err) {
  if (err == null || err === '') return t('lobby.error.generic');
  if (typeof err === 'object') {
    if (err.i18nKey && has(err.i18nKey)) return t(err.i18nKey);
    if (typeof err.code === 'string' && has(`lobby.error.${err.code}`)) return t(`lobby.error.${err.code}`);
    if (typeof err.message === 'string' && err.message) return has(err.message) ? t(err.message) : err.message;
    return t('lobby.error.generic');
  }
  const s = String(err);
  if (has(s)) return t(s);
  if (has(`lobby.error.${s}`)) return t(`lobby.error.${s}`);
  return s.length <= 120 ? s : t('lobby.error.generic');
}

/** Game name typed by the user: single spaces, trimmed, length-capped */
export function cleanName(s) {
  return String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, COOP_UI.nameMaxLength);
}
