// STEEL MEN: Crew - campaign radio (block C93): a window with the speaker's portrait, name and the subtitle; messages queue up and
// play one after another. Only the view: the mission script of the simulation (C92) emits { kind: 'radio', speaker, key,
// duration? }; the arena hands the events to radio.receive(event) (or radioEventSink(radio)). Nothing here is simulation state.
//
//   const radio = new Radio({ root, data, save });   // root = arena root (the window goes in, bottom centre)
//   radio.push({ speaker: 'dral', key: 'campaign.radio.r1.dral1' });   // duration optional (s), otherwise by text length
//   radio.update(dt);  radio.clear();  radio.dispose();
//
// Placement: bottom centre between the touch sticks, under the crosshair (CAMPAIGN_RADIO.bottomShare / widthShare): it never
// covers the crosshair or the touch controls. Settings (settings.audio): `radio` false = no window (the queue and the voice hook
// still run), `subtitleSize` = text size (CAMPAIGN_SUBTITLE_SCALE). The look is the HUD glass panel (.smc-panel of arenaStyles.js).
import { CAMPAIGN_RADIO, CAMPAIGN_SUBTITLE_SCALE } from '../../config/campaignUi.js';
import { SUBTITLE_SIZES } from '../../config/audio.js';
import { PORTRAIT_IMAGE_BASE } from '../../config/portraits.js';
import { getCampaign, getSettings, onSettingsChange } from '../../core/Profile.js';
import { messageSeconds, playVoice, resolveSpeaker, speakerText, stopVoice, validSpeaker } from './speakers.js';

const CSS = `
.smc-radio { position: absolute; left: 50%; transform: translateX(-50%); pointer-events: none; display: flex; justify-content: center;
  box-sizing: border-box; --smc-radio-s: 1; }
.smc-radio-hud { bottom: calc(env(safe-area-inset-bottom, 0px) + var(--smc-radio-bottom, 17vh)); }
.smc-radio-cutscene { bottom: calc(env(safe-area-inset-bottom, 0px) + var(--smc-radio-bottom, 2vh)); }
.smc-radio-box { position: relative; display: flex; align-items: center; gap: 10px; max-width: 100%; box-sizing: border-box;
  padding: 6px 12px 6px 6px; background: rgba(28, 31, 34, 0.62); border: 1px solid rgba(200, 205, 210, 0.25);
  border-left: 3px solid var(--smc-radio-accent, #c9ced3); color: #e6e9ec; }
.smc-radio-face { flex: 0 0 auto; line-height: 0; }
.smc-radio-face .pt-face { position: relative; display: inline-block; width: var(--pt-w); height: var(--pt-h); overflow: hidden;
  background: rgba(255, 255, 255, 0.06); border: 1px solid rgba(200, 205, 210, 0.3); }
.smc-radio-face .pt-face img { display: block; width: 100%; height: 100%; object-fit: cover; }
.smc-radio-body { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.smc-radio-name { font-size: calc(var(--smc-radio-name, 11px) * var(--smc-radio-s)); text-transform: uppercase; letter-spacing: 0.1em;
  color: var(--smc-radio-accent, #c9ced3); opacity: 0.9; }
.smc-radio-text { font-size: calc(var(--smc-radio-text, 15px) * var(--smc-radio-s)); line-height: 1.35; text-shadow: 0 1px 2px #000; }
`;

const STATE = Object.freeze({ IDLE: 0, SHOW: 1, GAP: 2 });

/** The function the arena hands simulation events to: radio events go to the radio, anything else is ignored */
export const radioEventSink = (radio) => (event) => radio.receive(event);

export class Radio {
  /**
   * @param {object} o
   * @param {HTMLElement} o.root        parent element (arena root; the cutscene layer for subtitles)
   * @param {object} [o.data]           cleaned campaign data (C91 loadCampaign) - names / portraits of the characters
   * @param {object} [o.save]           profile.campaign (the mercenary's portrait / gender); default getCampaign() per message
   * @param {'hud'|'cutscene'} [o.placement]
   * @param {string} [o.accent]         frame colour (a faction hue); default CAMPAIGN_RADIO.accent
   * @param {string} [o.base]           image URL prefix (dev pages: '../')
   * @param {() => object} [o.getAudio] settings.audio source (tests); default the profile settings
   */
  constructor({ root, data = null, save = null, placement = 'hud', accent = CAMPAIGN_RADIO.accent, base = PORTRAIT_IMAGE_BASE,
    getAudio = null, cfg = CAMPAIGN_RADIO } = {}) {
    this.cfg = cfg;
    this.data = data;
    this.save = save;
    this.base = base;
    this.getAudio = getAudio ?? (() => getSettings()?.audio ?? null);
    this.queue = [];
    this.state = STATE.IDLE;
    this.time = 0;
    this.duration = 0;
    this.current = null;
    this.opacity = -1;
    this.enabled = true;
    this.visible = true;
    this.disposed = false;

    const layer = document.createElement('div');
    layer.className = `smc-radio smc-radio-${placement === 'cutscene' ? 'cutscene' : 'hud'}`;
    layer.style.zIndex = String(cfg.zIndex);
    if (placement !== 'cutscene') layer.style.setProperty('--smc-radio-bottom', `${cfg.bottomShare * 100}vh`);
    layer.style.width = `min(${cfg.widthShare * 100}vw, ${cfg.maxWidthPx}px)`;
    layer.style.setProperty('--smc-radio-accent', accent);
    layer.style.setProperty('--smc-radio-text', `${cfg.textPx}px`);
    layer.style.setProperty('--smc-radio-name', `${cfg.namePx}px`);
    layer.setAttribute('aria-live', 'polite');
    const style = document.createElement('style');
    style.textContent = CSS;
    const box = document.createElement('div');
    box.className = 'smc-radio-box smc-radio-glass';
    const face = document.createElement('div');
    face.className = 'smc-radio-face';
    const body = document.createElement('div');
    body.className = 'smc-radio-body';
    const name = document.createElement('div');
    name.className = 'smc-radio-name';
    const text = document.createElement('div');
    text.className = 'smc-radio-text';
    body.append(name, text);
    box.append(face, body);
    layer.append(style, box);
    layer.style.opacity = '0';
    root.appendChild(layer);
    this.layer = layer;
    this.faceEl = face;
    this.nameEl = name;
    this.textEl = text;
    this.applySettings();
    this.offSettings = typeof onSettingsChange === 'function' ? onSettingsChange(() => this.applySettings()) : null;
  }

  /** Settings (subtitles on / off, size) - at once and on every change */
  applySettings() {
    const a = this.getAudio() ?? {};
    this.enabled = a.radio !== false;
    const size = SUBTITLE_SIZES.includes(a.subtitleSize) ? a.subtitleSize : 'medium';
    this.layer.style.setProperty('--smc-radio-s', String(CAMPAIGN_SUBTITLE_SCALE[size] ?? 1));
    this.#writeOpacity(true);
  }

  /** New campaign data / save (names, portraits) */
  setData(data, save = this.save) { this.data = data; this.save = save; }

  /** Shown at all (a cutscene hides the HUD radio and uses its own) */
  setVisible(v) { this.visible = !!v; this.#writeOpacity(true); }

  /**
   * Queues a message. msg = { speaker, key, duration?, params? }; false = refused (bad speaker / key, disposed).
   * A full queue drops its oldest waiting message.
   */
  push(msg) {
    if (this.disposed || !msg || !validSpeaker(msg.speaker) || typeof msg.key !== 'string' || msg.key === '') return false;
    const duration = Number.isFinite(msg.duration) && msg.duration > 0 ? msg.duration : null;
    if (this.queue.length >= this.cfg.maxQueue) this.queue.shift();
    this.queue.push({ speaker: msg.speaker, key: msg.key, duration, params: msg.params ?? null });
    if (this.state === STATE.IDLE) this.#next();
    return true;
  }

  /** A simulation event (C92): { kind: 'radio', speaker, key, duration? } -> push; anything else = false */
  receive(event) {
    return event?.kind === 'radio' ? this.push(event) : false;
  }

  /** Messages waiting (not counting the one on screen) */
  get pending() { return this.queue.length; }

  /** Something on screen or waiting */
  get busy() { return this.state !== STATE.IDLE || this.queue.length > 0; }

  /** Advances the message on screen (no allocation) */
  update(dt) {
    if (this.disposed || this.state === STATE.IDLE) return;
    this.time += dt > 0 ? dt : 0;
    if (this.state === STATE.SHOW) {
      if (this.time >= this.duration) {
        this.state = STATE.GAP;
        this.time = 0;
      }
    } else if (this.time >= this.cfg.gapSeconds) {
      this.#next();
      return;
    }
    this.#writeOpacity(false);
  }

  /** Starts the next queued message (or goes idle) */
  #next() {
    const msg = this.queue.shift();
    if (!msg) {
      this.state = STATE.IDLE;
      this.current = null;
      this.#writeOpacity(false);
      return;
    }
    const save = this.save ?? getCampaign?.() ?? null;
    const who = resolveSpeaker(this.data, save, msg.speaker, { size: this.cfg.portraitPx, base: this.base });
    const text = speakerText(msg.key, msg.speaker, save, msg.params ?? {});
    const voice = playVoice(msg.key, { speaker: msg.speaker, gender: save?.gender ?? null, owner: this });   // [C114] the dub
    const byText = messageSeconds(text, msg.duration, this.cfg);
    this.duration = voice !== null && voice > byText ? voice : byText;
    this.faceEl.innerHTML = who.faceHtml;   // built from data ids only (escaped)
    this.nameEl.textContent = who.name;
    this.textEl.textContent = text;
    this.current = { speaker: msg.speaker, key: msg.key, text, name: who.name, known: who.known, duration: this.duration,
      voice };   // [C114] seconds of the dub line (null = subtitle only)
    this.state = STATE.SHOW;
    this.time = 0;
    this.#writeOpacity(false);
  }

  /** Empties the queue and hides the window */
  clear() {
    stopVoice(this);   // [C114] the line of this radio stops with it (skip, mission end)
    this.queue.length = 0;
    this.state = STATE.IDLE;
    this.current = null;
    this.time = 0;
    this.#writeOpacity(true);
  }

  /** Opacity of the window now (fade in / out at the ends of a message) */
  get opacityNow() {
    if (this.state !== STATE.SHOW || !this.enabled || !this.visible) return 0;
    const f = this.cfg.fadeSeconds;
    if (f <= 0) return 1;
    const a = this.time / f, b = (this.duration - this.time) / f;
    const v = a < b ? a : b;
    return v < 0 ? 0 : v > 1 ? 1 : v;
  }

  #writeOpacity(force) {
    if (!this.layer) return;
    const q = Math.round(this.opacityNow * this.cfg.opacitySteps);
    if (!force && q === this.opacity) return;
    this.opacity = q;
    this.layer.style.opacity = String(q / this.cfg.opacitySteps);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    stopVoice(this);   // [C114]
    this.offSettings?.();
    this.offSettings = null;
    this.queue.length = 0;
    this.layer?.remove();
    this.layer = null;
    this.faceEl = this.nameEl = this.textEl = null;
    this.current = null;
  }
}
