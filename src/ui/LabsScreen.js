// [LABS1] Steel Men – "Labs" screen of the start menu: one card per experimental project found in labs/manifest.json
// (written by tools/gen-labs-manifest.ps1 from labs/<id>/lab.json). No manifest or an empty one = "Nothing here yet".
// A card opens the lab's own page (location.href), so the lab runs as a separate app. Texts go through i18n.
import { LABS } from '../config.js';
import { getLanguage, t } from '../i18n/i18n.js';

/** Text of a { cs, en } object in the current language, then LABS.textLanguages, then the fallback */
export function labText(obj, fallback) {
  if (typeof obj === 'string') return obj;
  for (const lang of [getLanguage(), ...LABS.textLanguages]) {
    if (typeof obj?.[lang] === 'string' && obj[lang]) return obj[lang];
  }
  return fallback;
}

/** Valid manifest rows only (id and entry are plain path segments: no slashes, no ".."; url = [PAGES2] lab on its own web site) */
function cleanLabs(manifest) {
  const rows = Array.isArray(manifest?.labs) ? manifest.labs : [];
  const ok = (s) => typeof s === 'string' && s !== '' && !/[\\/]/.test(s) && s !== '..' && s !== '.';
  const okUrl = (s) => s === undefined || (typeof s === 'string' && s.startsWith('https://'));
  return rows.filter((l) => l && ok(l.id) && ok(l.entry ?? 'index.html') && okUrl(l.url));
}

export class LabsScreen {
  /** @param {{ onBack: () => void }} opts */
  constructor({ onBack }) {
    this.onBack = onBack;
    this.el = null;
    this.labs = null;      // null = not loaded yet, [] = nothing / load failed
    this.loadId = 0;       // guards against a slow earlier fetch overwriting a newer one
    this.onClick = (e) => this.#click(e);
  }

  /** Draws the screen into the (re-created) menu section; the loaded list survives a language change */
  attach(el) {
    this.el?.removeEventListener('click', this.onClick);
    this.el = el;
    this.el.addEventListener('click', this.onClick);
    this.#render();
  }

  /** Screen shown: reloads the manifest (no-store, so a new lab shows up without a restart) */
  async open() {
    const id = ++this.loadId;
    let labs = [];
    try {
      const res = await fetch(LABS.manifestUrl, { cache: 'no-store' });
      if (res.ok) labs = cleanLabs(await res.json());
    } catch { /* no manifest = empty Labs */ }
    if (id !== this.loadId) return;
    this.labs = labs;
    this.#render();
  }

  close() { this.loadId++; }

  dispose() {
    this.loadId++;
    this.el?.removeEventListener('click', this.onClick);
    this.el = null;
    this.onBack = null;
  }

  #click(e) {
    const btn = e.target.closest('button');
    if (!btn || btn.disabled) return;
    if (btn.dataset.labOpen !== undefined) {
      const lab = this.labs?.find((l) => l.id === btn.dataset.labOpen);
      if (lab) location.href = lab.url ?? `${LABS.baseDir}${encodeURIComponent(lab.id)}/${encodeURIComponent(lab.entry ?? 'index.html')}`;
    } else if (btn.dataset.labsBack !== undefined) this.onBack?.();
  }

  #render() {
    if (!this.el) return;
    const root = this.el;
    root.textContent = '';
    const h2 = document.createElement('h2');
    h2.textContent = t('labs.title');
    const intro = document.createElement('p');
    intro.className = 'menu-muted labs-intro';
    intro.textContent = t('labs.intro');
    const list = document.createElement('div');
    list.className = 'labs-list';
    if (this.labs === null) {
      list.appendChild(this.#note(t('labs.loading')));
    } else if (this.labs.length === 0) {
      list.appendChild(this.#note(t('labs.empty')));
    } else {
      for (const lab of this.labs) list.appendChild(this.#card(lab));
    }
    const actions = document.createElement('div');
    actions.className = 'menu-actions';
    const back = document.createElement('button');
    back.className = 'menu-btn';
    back.dataset.labsBack = '';
    back.textContent = t('common.back');
    actions.appendChild(back);
    root.append(h2, intro, list, actions);
    // the old Back button is gone: without focus inside the menu the Esc listener of MainMenu never fires
    if (!root.closest('[hidden]')) back.focus();
  }

  #note(text) {
    const p = document.createElement('p');
    p.className = 'menu-muted labs-empty';
    p.textContent = text;
    return p;
  }

  #card(lab) {
    const card = document.createElement('button');
    card.className = 'labs-card';
    card.dataset.labOpen = lab.id;
    const title = document.createElement('b');
    title.className = 'labs-card-title';
    title.textContent = labText(lab.title, lab.id);
    const desc = document.createElement('span');
    desc.className = 'labs-card-desc';
    desc.textContent = labText(lab.description, '');
    card.append(title, desc);
    if (lab.version) {
      const ver = document.createElement('small');
      ver.className = 'menu-muted labs-card-version';
      ver.textContent = t('labs.version', { v: lab.version });
      card.appendChild(ver);
    }
    return card;
  }
}
