// Steel Men – [D3] technical notice in a screen corner: sound files that could not be loaded (any sound, not only dubbing).
// Deliberately plain (system / monospace font, grey box, no game graphics) so it reads as an error, not as part of the game.
// The text is technical and not translated (exception from i18n, see docs/notes/d3-dub-playback.md). It never throws and never
// blocks input. installDevNotice() is idempotent; the DOM changes only when a file is reported.
import { DUB } from '../config.js';
import { onSoundFileMissing } from '../audio/Sound.js';

const N = DUB.notice;
const MS_PER_SEC = 1000;

export class DevNotice {
  /** @param {{ parent?: HTMLElement }} [opts] */
  constructor({ parent = document.body } = {}) {
    this.files = [];            // reported urls while the box is visible
    this.timer = 0;
    this.el = document.createElement('div');
    this.el.setAttribute('role', 'status');
    this.el.style.cssText = `${N.style}z-index:${N.zIndex};`;
    this.el.hidden = true;
    parent.appendChild(this.el);
    this._hide = () => this.hide(); // before subscribing: the subscription replays earlier reports at once
    this.unsub = onSoundFileMissing((url) => this.report(url));
  }

  /** Adds a file to the list (each file once) and restarts the hide timer */
  report(url) {
    if (!this.el || !url) return;
    if (!this.files.includes(url)) this.files.push(url);
    const shown = this.files.slice(0, N.maxLines);
    let text = shown.map((f) => N.prefix + f).join('\n');
    if (this.files.length > shown.length) text += `\n${N.more.replace('{n}', String(this.files.length - shown.length))}`;
    this.el.textContent = text;
    this.el.hidden = false;
    clearTimeout(this.timer);
    this.timer = setTimeout(this._hide, N.hideSec * MS_PER_SEC);
  }

  hide() {
    clearTimeout(this.timer);
    this.timer = 0;
    this.files.length = 0;
    if (this.el) { this.el.hidden = true; this.el.textContent = ''; }
  }

  dispose() {
    this.unsub?.();
    this.unsub = null;
    clearTimeout(this.timer);
    this.el?.remove();
    this.el = null;
    this.files.length = 0;
    if (instance === this) instance = null;
  }
}

let instance = null;

/** Creates the one page-wide notice (main.js calls it at start; the campaign UI also calls it as a fallback). */
export function installDevNotice() {
  if (!instance && typeof document !== 'undefined' && document.body) instance = new DevNotice();
  return instance;
}
