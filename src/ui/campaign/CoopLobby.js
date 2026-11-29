// Steel Men – [K7] entry to the co-op campaign: Create (host) / Join by code / Load a saved co-op game, connection phases, errors.
// A screen (view 'coop') inside the campaign menu; once the session exists CampaignMenu shows the mission map / briefing itself
// (read-only for the guest) with the strip drawn by coopStripHtml(). This class owns the session lifecycle:
//   create transport (opts.coop.createTransport, like the MP lobby) → CoopSession.host / join (src/net/CoopSession.js, loaded lazily so a
//   missing file never breaks the menu) → onSession(session); events onChange / onStart / onError are forwarded; leave() drops the
//   session and the transport. When the session starts the game (onStart) the hand-off flag stops any further teardown: the game owns
//   the session and the transport from then on. UI only – nothing here touches the simulation.
import { LOBBY_CONTINUE } from '../../config.js';
import { t } from '../../i18n/i18n.js';
import { getAvatarImage, getSettings } from '../../core/Profile.js';
import { avatarForNetwork, humanAvatarHtml } from '../Avatar.js';
import { COOP_UI, ensureCoopCss, esc, errorText, cleanName } from './coopShared.js';

const PARTNER_COLOR = '#8fd0ff';   // partner avatar ring (the in-game team colours are chosen by the mission, not here)
const AVATAR_SIZE = 32;

/** Avatar + name of the other player (name / picture come over the network: escaped, picture validated by Avatar.js) */
export function partnerHtml(partner) {
  if (!partner) return '';
  const name = String(partner.name ?? '') || t('common.player');
  return `<span class="coop-partner">${humanAvatarHtml({ image: partner.avatarImg, color: PARTNER_COLOR, size: AVATAR_SIZE, title: name })}<b>${esc(name)}</b></span>`;
}

/** Status strip above the mission map: role, game code (copy), partner, hints. `ctl` = the CoopLobby that owns the session */
export function coopStripHtml(ctl) {
  const s = ctl?.session;
  if (!s) return '';
  const st = s.state ?? {};
  const host = s.role === 'host';
  const code = s.code ? `<span class="coop-code"><span class="row-label">${esc(t('lobby.codeLabel'))}</span><code>${esc(s.code)}</code>
      <button type="button" class="menu-btn coop-copy" data-cmp="copycode">${esc(ctl.copied ? t('lobby.copied') : t('lobby.copy'))}</button></span>` : '';
  let hint = '';
  if (!st.partner) hint = t(host ? 'campaignUi.coop.waitingPartner' : 'campaignUi.coop.connecting');
  else if (host) hint = st.phase === 'lobby' ? t('campaignUi.coop.pickHint') : '';
  else hint = st.phase === 'lobby' ? t('campaignUi.coop.waitChoice') : '';
  const warn = st.versionOk === false ? `<span class="menu-warn">${esc(t('lobby.error.dataVersion'))}</span>` : '';
  const cont = st.isContinue ? `<span class="cmp-chip">${esc(t('campaignUi.coop.loaded'))}</span>` : '';
  return `<div class="coop-strip" role="status">
      <span class="cmp-chip" data-kind="main">${esc(t(host ? 'campaignUi.coop.role.host' : 'campaignUi.coop.role.guest'))}</span>
      ${code}
      ${st.partner ? partnerHtml(st.partner) : ''}
      ${cont}${warn}
      ${hint ? `<span class="coop-hint">${esc(hint)}</span>` : ''}
    </div>`;
}

/** Entry into a restored session after a page reload: coordinator calls it with the result of CoopSession.pendingResume() */
export function openCoopResume(menu, pending) {
  if (!menu || !pending) return;
  menu.show('campaign');
  menu.campaignMenu?.resumeCoop?.(pending);
}

export class CoopLobby {
  /**
   * @param {object} opts
   * @param {{ createTransport: Function, onStart?: Function, api?: object }} opts.coop  `api` replaces CoopSession (tests / FakeCoopSession)
   * @param {object|null} [opts.saveLoad]  SaveLoadView: "Load co-op game" (pick mode, multiplayer saves)
   * @param {(session: object, pending: object|null) => void} opts.onSession  a session exists (host created / guest joined)
   * @param {() => void} opts.onChange   the session state changed (redraw the map / briefing)
   * @param {() => void} opts.onLeft     the session is gone (left or failed) – the menu returns to the entry screen / map
   * @param {() => void} opts.onBack     Back on the entry screen
   */
  constructor({ coop, saveLoad = null, onSession, onChange, onLeft, onBack }) {
    ensureCoopCss();
    this.coop = coop;
    this.saveLoad = saveLoad;
    this.onSession = onSession;
    this.onChange = onChange;
    this.onLeft = onLeft;
    this.onBack = onBack;
    this.el = null;
    this.phase = 'entry';           // 'entry' | 'create' | 'join' | 'connecting'
    this.error = '';
    this.form = { name: '', password: '', code: '' };
    this.continueSave = null;       // MP save picked for "Load co-op game"
    this.session = null;
    this.transport = null;
    this.offs = [];
    this.token = 0;                 // bumped on every leave / cancel: an await that finds another value was abandoned
    this.abort = null;              // AbortController of the attempt in flight (signal for CoopSession.host / join)
    this.resuming = false;          // the attempt restores a session after a reload (texts: coop.status.reconnecting)
    this.handedOff = false;
    this.copied = false;
    this.copyTimer = 0;
    this.disposed = false;
    this._onClick = (e) => this.#click(e);
    this._onInput = (e) => this.#input(e);
    this._onKey = (e) => { if (e.key === 'Enter' && e.target?.matches?.('input')) { e.preventDefault(); this.#submit(); } };
  }

  /** Mounts into the view container (re-called on every menu re-render = language change; the session is kept) */
  attach(el) {
    this.#unbind();
    this.el = el;
    el.addEventListener('click', this._onClick);
    el.addEventListener('input', this._onInput);
    el.addEventListener('keydown', this._onKey);
    this.#render();
  }

  #unbind() {
    if (!this.el) return;
    this.el.removeEventListener('click', this._onClick);
    this.el.removeEventListener('input', this._onInput);
    this.el.removeEventListener('keydown', this._onKey);
    this.el = null;
  }

  /** The 'coop' view is shown: start from the entry screen (a session in progress is not touched) */
  open() {
    if (this.session) return;
    this.#cancel();
    this.phase = 'entry';
    this.error = '';
    this.continueSave = null;
    this.form.password = '';
    this.form.code = '';
    this.#render();
  }

  /** Re-draw (language change) */
  refresh() { this.#render(); }

  // ---------- session lifecycle ----------

  async #api() {
    if (this.coop?.api) return this.coop.api;
    const mod = await import('../../net/CoopSession.js');
    return mod.CoopSession ?? mod.default;
  }

  async #identity() {
    return { name: getSettings().nickname || t('common.player'), avatarImg: await avatarForNetwork(getAvatarImage()) };
  }

  /** Abandons an attempt in flight: the token invalidates its awaits, the signal stops CoopSession's retries (resume waits up to 90 s) */
  #cancel() {
    this.token++;
    this.abort?.abort();
    this.abort = null;
  }

  /** kind: 'host' | 'join' | 'resume'; `pending` = CoopSession.pendingResume() result for 'resume' */
  async #connect(kind, pending = null) {
    this.#cancel();
    const token = this.token;
    const ac = new AbortController();
    this.abort = ac;
    const signal = ac.signal;
    this.resuming = kind === 'resume';
    this.phase = 'connecting';
    this.error = '';
    this.#render();
    let transport = null;
    let session = null;
    try {
      const api = await this.#api();
      if (!api) throw new Error(t('campaignUi.coop.unavailable'));
      transport = await this.coop.createTransport?.();
      if (!transport) throw new Error(t('menu.multiplayer.noConnection'));
      const ident = await this.#identity();
      const password = (pending?.password ?? this.form.password) || '';
      const guest = kind === 'join' || (kind === 'resume' && pending?.role === 'guest');
      if (guest) {
        session = await api.join(kind === 'resume' ? pending.code : this.form.code.trim(), { transport, ...ident, password, signal });
      } else {
        const opts = {
          transport, ...ident, password, signal, visibility: COOP_UI.visibility,
          gameName: cleanName(pending?.gameName ?? this.form.name) || cleanName(t('lobby.defaultName', { name: ident.name })),
        };
        if (kind === 'resume' && pending?.code) opts.code = pending.code;
        if (kind === 'host' && this.continueSave) opts.continueFrom = this.continueSave;
        session = await api.host(opts);
      }
    } catch (err) {
      try { transport?.dispose?.(); } catch { /* gone */ }
      if (token !== this.token || this.disposed) return;
      this.#fail(err);
      return;
    }
    this.form.password = '';                                  // used once, never kept
    if (this.abort === ac) this.abort = null;
    if (token !== this.token || this.disposed || !session) {   // cancelled while connecting
      try { session?.leave?.(); } catch { /* gone */ }
      try { transport?.dispose?.(); } catch { /* gone */ }
      return;
    }
    this.#adopt(session, transport, pending);
  }

  #adopt(session, transport, pending) {
    this.session = session;
    this.transport = transport;
    this.handedOff = false;
    const sub = (name, fn) => {
      try { const off = session[name]?.(fn); if (typeof off === 'function') this.offs.push(off); } catch (err) { console.error(`[CoopLobby] ${name} failed`, err); }
    };
    sub('onChange', () => this.#changed(session));
    sub('onStart', (info) => this.#started(session, info));
    sub('onError', (err) => { if (this.session === session) this.#sessionError(err); });
    this.onSession?.(session, pending);
    if (session.state?.error && this.session === session) this.#sessionError(session.state.error);
  }

  #changed(session) {
    if (this.session !== session || this.disposed) return;
    if (session.state?.error) { this.#sessionError(session.state.error); return; }
    this.onChange?.();
  }

  /** The partner (or the host) started the mission: the game takes over the session and the transport */
  #started(session, info) {
    if (this.session !== session || this.disposed) return;
    this.handedOff = true;
    const coop = this.coop;
    this.#release();                       // listeners off, no leave / dispose – the game owns them now
    this.session = null;
    this.transport = null;
    try {
      const res = coop.onStart?.(info, session);
      if (res && typeof res.then === 'function') res.then(undefined, (err) => console.error('[CoopLobby] start failed', err));
    } catch (err) { console.error('[CoopLobby] start failed', err); }
    this.onLeft?.(true);                   // CampaignMenu: solo state; the menu itself is being hidden by the loading screen
  }

  #sessionError(err) {
    this.#drop();
    this.error = errorText(err);
    this.phase = 'entry';
    this.#render();
    this.onLeft?.();
  }

  #fail(err) {
    this.error = errorText(err);
    this.phase = 'entry';
    this.#render();
  }

  #release() {
    for (const off of this.offs) { try { off(); } catch { /* gone */ } }
    this.offs.length = 0;
  }

  /** Leaves the session and drops the transport (not after the hand-off) */
  #drop() {
    this.#release();
    const session = this.session;
    const transport = this.transport;
    this.session = null;
    this.transport = null;
    if (this.handedOff) return;
    try { session?.leave?.(); } catch { /* already gone */ }
    try { transport?.dispose?.(); } catch { /* already gone */ }
  }

  /** User leaves: session dropped, entry screen shown again */
  leave() {
    this.#cancel();
    const had = !!this.session;
    this.#drop();
    this.phase = 'entry';
    this.error = '';
    this.#render();
    if (had) this.onLeft?.();
  }

  /** Enter a restored session (CoopSession.pendingResume() result: { role, code, … }) */
  resume(pending) {
    if (!pending || this.session) return;
    return this.#connect('resume', pending);
  }

  // ---------- UI ----------

  copyCode() {
    const code = this.session?.code;
    if (!code) return;
    const done = (ok) => {
      this.copied = ok;
      this.onChange?.();
      clearTimeout(this.copyTimer);
      this.copyTimer = setTimeout(() => { this.copied = false; if (!this.disposed) this.onChange?.(); }, COOP_UI.copyFeedbackMs);
    };
    try { navigator.clipboard.writeText(code).then(() => done(true), () => done(false)); } catch { done(false); }
  }

  #input(e) {
    const d = e.target?.dataset;
    if (!d) return;
    if (d.coopInput === 'name') this.form.name = e.target.value;
    else if (d.coopInput === 'password') this.form.password = e.target.value;
    else if (d.coopInput === 'code') this.form.code = e.target.value;
  }

  #submit() {
    if (this.phase === 'create') this.#connect('host');
    else if (this.phase === 'join' && this.form.code.trim()) this.#connect('join');
  }

  async #pickSave() {
    if (typeof this.saveLoad?.openList !== 'function') return;
    const token = this.token;
    let save = null;
    try { save = await this.saveLoad.openList({ mode: LOBBY_CONTINUE.pickMode, filter: LOBBY_CONTINUE.pickFilter }); } catch (err) { console.error(err); }
    if (!save || token !== this.token || this.disposed || this.phase !== 'entry') return;
    this.continueSave = save;
    this.#openCreate();
  }

  #openCreate() {
    this.form.name = cleanName(t('lobby.defaultName', { name: getSettings().nickname || t('common.player') }));
    this.form.password = '';
    this.phase = 'create';
    this.error = '';
    this.#render();
  }

  #click(e) {
    const btn = e.target.closest?.('button[data-coop]');
    if (!btn || btn.disabled) return;
    switch (btn.dataset.coop) {
      case 'create': this.continueSave = null; this.#openCreate(); break;
      case 'join': this.phase = 'join'; this.error = ''; this.form.code = ''; this.form.password = ''; this.#render(); break;
      case 'load': this.#pickSave(); break;
      case 'go': this.#submit(); break;
      case 'cancel': this.#cancel(); this.continueSave = null; this.phase = 'entry'; this.error = ''; this.#render(); break;
      case 'back': this.onBack?.(); break;
      default: break;
    }
  }

  #render() {
    if (!this.el) return;
    const err = this.error ? `<p class="menu-warn" role="alert">${esc(this.error)}</p>` : '';
    const back = (key = 'cancel') => `<button class="menu-btn" data-coop="${key}">${esc(t('common.back'))}</button>`;
    let body;
    switch (this.phase) {
      case 'connecting':
        body = `<p class="menu-muted" role="status">${esc(t(this.resuming ? 'coop.status.reconnecting' : 'campaignUi.coop.connecting'))}</p>
          <div class="menu-actions"><button class="menu-btn" data-coop="cancel" data-coop-focus>${esc(t('common.back'))}</button></div>`;
        break;
      case 'create': {
        const cont = this.continueSave?.meta;
        body = `${cont ? `<p class="lobby-continue-note"><b>${esc(t('lobby.continue.title'))}:</b> ${esc(cont.name ?? '')}</p>` : ''}
          <div class="coop-form">
            <label class="row-label" for="coop-name">${esc(t('lobby.form.name'))}</label>
            <input id="coop-name" class="coop-text" data-coop-input="name" data-coop-focus type="text" maxlength="${COOP_UI.nameMaxLength}"
              autocomplete="off" spellcheck="false" value="${esc(this.form.name)}">
            <label class="row-label" for="coop-pass">${esc(t('lobby.form.password'))}</label>
            <input id="coop-pass" class="coop-text" data-coop-input="password" type="password" maxlength="${COOP_UI.passwordMaxLength}"
              autocomplete="off" spellcheck="false" value="${esc(this.form.password)}">
            <small class="menu-muted">${esc(t('lobby.form.passwordHint'))}</small>
          </div>${err}
          <div class="menu-actions">${back()}<button class="menu-btn primary" data-coop="go">${esc(t('lobby.form.create'))}</button></div>`;
        break;
      }
      case 'join':
        body = `<div class="coop-form">
            <label class="row-label" for="coop-code">${esc(t('lobby.codeLabel'))}</label>
            <input id="coop-code" class="coop-text" data-coop-input="code" data-coop-focus type="text" maxlength="${COOP_UI.codeMaxLength}"
              autocomplete="off" spellcheck="false" placeholder="${esc(t('lobby.codePlaceholder'))}" value="${esc(this.form.code)}">
            <label class="row-label" for="coop-jpass">${esc(t('lobby.form.password'))}</label>
            <input id="coop-jpass" class="coop-text" data-coop-input="password" type="password" maxlength="${COOP_UI.passwordMaxLength}"
              autocomplete="off" spellcheck="false" value="${esc(this.form.password)}">
          </div>${err}
          <div class="menu-actions">${back()}<button class="menu-btn primary" data-coop="go">${esc(t('lobby.joinGo'))}</button></div>`;
        break;
      default:
        body = `<p class="menu-muted">${esc(t('campaignUi.coop.intro'))}</p>${err}
          <div class="coop-choose">
            <button class="menu-btn primary" data-coop="create" data-coop-focus>${esc(t('campaignUi.coop.create'))}</button>
            <button class="menu-btn" data-coop="join">${esc(t('campaignUi.coop.join'))}</button>
            <button class="menu-btn" data-coop="load"${this.saveLoad ? '' : ' disabled'}>${esc(t('campaignUi.coop.load'))}</button>
          </div>
          <div class="menu-actions">${back('back')}</div>`;
    }
    const prevInput = document.activeElement?.dataset?.coopInput;
    this.el.innerHTML = `<h2>${esc(t('campaignUi.coop.title'))}</h2>${body}`;
    // a redraw (language change) keeps the typing focus; a new phase focuses its first field / button
    const keep = prevInput && this.el.querySelector(`[data-coop-input="${prevInput}"]`);
    (keep ?? this.el.querySelector('[data-coop-focus]'))?.focus({ preventScroll: true });
  }

  dispose() {
    this.disposed = true;
    this.#cancel();
    clearTimeout(this.copyTimer);
    this.#drop();
    this.#unbind();
    this.onSession = this.onChange = this.onLeft = this.onBack = this.coop = this.saveLoad = null;
    this.continueSave = null;
  }
}
