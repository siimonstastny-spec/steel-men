// Steel Men – [K7] entry to the co-op campaign: Create (host) / Join by code / Load a saved co-op game, connection phases, errors.
// A screen (view 'coop') inside the campaign menu; once the session exists CampaignMenu shows the mission map / briefing itself
// (read-only for the guest) with the strip drawn by coopStripHtml(). This class owns the session lifecycle:
//   create transport (opts.coop.createTransport, like the MP lobby) → CoopSession.host / join (src/net/CoopSession.js, loaded lazily so a
//   missing file never breaks the menu) → onSession(session); events onChange / onStart / onError are forwarded; leave() drops the
//   session and the transport. When the session starts the game (onStart) the hand-off flag stops any further teardown: the game owns
//   the session and the transport from then on. UI only – nothing here touches the simulation.
// [UPR2] Rooms: the create form chooses the visibility (public = co-op room list, P2P only; COOP_UI.defaultVisibility),
//   the join screen shows the open co-op rooms (CoopRooms) above the join-by-code form; a click joins (locked → password
//   first). The create / join screens prepare the transport up front (its kind decides whether the list exists) and the
//   attempt then uses it. The host's choice is kept in sessionStorage for the Next / Retry resume; the strip button
//   data-cmp="coopvis" (CampaignMenu → ctl.toggleVisibility()) switches it in the lobby.
import { LOBBY_CONTINUE, LOBBY } from '../../config.js';
import { t } from '../../i18n/i18n.js';
import { getAvatarImage, getSettings } from '../../core/Profile.js';
import { avatarForNetwork, humanAvatarHtml } from '../Avatar.js';
import { supportsDirectory } from '../../net/transports/index.js';
import { COOP_UI, ensureCoopCss, ensureLobbyCss, esc, errorText, cleanName, loadCoopVisibility, saveCoopVisibility } from './coopShared.js';
import { CoopRooms } from './CoopRooms.js';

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
  // [UPR2] host on P2P: room visibility (click switches public / code only; CampaignMenu routes data-cmp="coopvis")
  const vis = ctl.canToggleVisibility?.() ? (() => {
    const v = ctl.session.lobby.visibility;
    return `<button type="button" class="menu-btn coop-copy" data-cmp="coopvis" aria-pressed="${v === 'public'}"
      title="${esc(t(`lobby.visibility.${v}.hint`))}">${esc(t(`lobby.visibility.${v}`))}</button>`;
  })() : '';
  return `<div class="coop-strip" role="status">
      <span class="cmp-chip" data-kind="main">${esc(t(host ? 'campaignUi.coop.role.host' : 'campaignUi.coop.role.guest'))}</span>
      ${code}${vis}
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
    ensureLobbyCss(); // [UPR2] room list rows, visibility buttons
    this.coop = coop;
    this.saveLoad = saveLoad;
    this.onSession = onSession;
    this.onChange = onChange;
    this.onLeft = onLeft;
    this.onBack = onBack;
    this.el = null;
    this.phase = 'entry';           // 'entry' | 'create' | 'join' (room list + code) | 'connecting'
    this.errorView = 'entry';       // [UPR2] where a failed attempt returns ('create' / 'join' keep their screen)
    this.error = '';
    this.form = { name: '', password: '', code: '', visibility: COOP_UI.defaultVisibility };
    // [UPR2] transport prepared on the create / join screens (its kind decides the room list); the attempt takes it over
    this.prepared = null;
    this.preparing = false;
    this.prepFailed = false;
    this.prepToken = 0;
    this.rooms = new CoopRooms({ onUpdate: () => this.#renderRooms() });
    this.browseSel = null;          // locked room picked { key, code, name } (asks for its password)
    this.browsePassword = '';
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
    this._onKey = (e) => { if (e.key === 'Enter' && e.target?.matches?.('input')) { e.preventDefault(); this.#submit(e.target.dataset?.coopInput); } };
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
    this.#toEntry();
    this.continueSave = null;
    this.form.code = '';
    this.#render();
  }

  /** [UPR2] Entry screen state: no prepared transport, no room list, no password kept */
  #toEntry() {
    this.phase = 'entry';
    this.errorView = 'entry';
    this.error = '';
    this.form.password = '';
    this.browseSel = null;
    this.browsePassword = '';
    this.#dropPrepared();
  }

  // ---------- [UPR2] prepared transport ----------

  /** Creates the transport for the create / join screen once (kind known → visibility buttons / room list) */
  #prepare() {
    if (this.prepared || this.preparing || this.prepFailed || this.disposed) return;
    this.preparing = true;
    const token = this.prepToken;
    Promise.resolve().then(() => this.coop?.createTransport?.()).then((tr) => {
      if (token !== this.prepToken || this.disposed) { try { tr?.dispose?.(); } catch { /* gone */ } return; }
      this.preparing = false;
      if (!tr) { this.prepFailed = true; } else this.prepared = tr;
      this.#render();
    }, (err) => {
      if (token !== this.prepToken || this.disposed) return;
      console.warn('[CoopLobby] transport failed', err);
      this.preparing = false;
      this.prepFailed = true;
      this.#render();
    });
  }

  /** The prepared transport for an attempt (ownership passes to the caller), null when none is ready */
  #takePrepared() {
    const tr = this.prepared;
    this.prepared = null;
    this.#dropPrepared();
    return tr;
  }

  #dropPrepared() {
    this.prepToken++;
    this.preparing = false;
    this.prepFailed = false;
    const tr = this.prepared;
    this.prepared = null;
    try { tr?.dispose?.(); } catch { /* gone */ }
  }

  /** true / false = the prepared transport has / lacks the room list (P2P); null = not known yet */
  #p2p() {
    if (this.prepared) return supportsDirectory(this.prepared);
    return this.prepFailed ? false : null;
  }

  /** After every render: transport for create / join, room list only on the join screen */
  #syncResources() {
    const screen = this.phase === 'create' || this.phase === 'join';
    if (screen && !this.session) this.#prepare();
    this.rooms.sync(this.phase === 'join' && !this.session, this.#p2p());
  }

  // ---------- [UPR2] visibility in the lobby (host) ----------

  /** Host of a P2P co-op lobby: can switch public / code only */
  canToggleVisibility() {
    const l = this.session?.lobby;
    return !!(l && l.isHost && this.session.role === 'host' && supportsDirectory(this.transport) && !l.started && LOBBY.visibilities.includes(l.visibility));
  }

  toggleVisibility() {
    if (!this.canToggleVisibility()) return;
    const l = this.session.lobby;
    const next = l.visibility === 'public' ? 'code' : 'public';
    try { l.setVisibility(next); } catch (err) { console.error('[CoopLobby] visibility failed', err); return; }
    saveCoopVisibility(l.visibility);
    this.onChange?.();
    this.#refreshVisibilityButtons(); // the strip is not redrawn while the briefing is open (CampaignMenu redraws only the map view)
  }

  /** [UPR2] Label / hint / pressed state of every strip visibility button on the page, set in place */
  #refreshVisibilityButtons() {
    const v = this.session?.lobby?.visibility;
    if (!LOBBY.visibilities.includes(v) || typeof document === 'undefined') return;
    for (const btn of document.querySelectorAll('button[data-cmp="coopvis"]')) {
      btn.textContent = t(`lobby.visibility.${v}`);
      btn.title = t(`lobby.visibility.${v}.hint`);
      btn.setAttribute('aria-pressed', String(v === 'public'));
    }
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

  /**
   * kind: 'host' | 'join' | 'resume'; `pending` = CoopSession.pendingResume() result for 'resume';
   * [UPR2] `target` = { code, password } of a room picked in the list (instead of the code form)
   */
  async #connect(kind, pending = null, target = null) {
    this.#cancel();
    const token = this.token;
    const ac = new AbortController();
    this.abort = ac;
    const signal = ac.signal;
    this.resuming = kind === 'resume';
    this.errorView = kind === 'resume' ? 'entry' : kind === 'host' ? 'create' : 'join'; // [UPR2] a failure keeps the screen
    const visibility = kind === 'host' ? this.form.visibility : loadCoopVisibility(); // [UPR2] resume: the choice before the reload
    if (kind === 'host') saveCoopVisibility(visibility);
    let transport = kind === 'resume' ? null : this.#takePrepared(); // [UPR2] the screen's transport (null: not ready → new one)
    if (kind === 'resume') this.#dropPrepared();
    this.rooms.sync(false, null);
    this.phase = 'connecting';
    this.error = '';
    this.#render();
    let session = null;
    const formPassword = target ? target.password : this.form.password;
    this.form.password = '';                                  // used once, never kept
    this.browsePassword = '';
    try {
      const api = await this.#api();
      if (!api) throw new Error(t('campaignUi.coop.unavailable'));
      transport ??= await this.coop.createTransport?.();
      if (!transport) throw new Error(t('menu.multiplayer.noConnection'));
      const ident = await this.#identity();
      const password = (pending?.password ?? formPassword) || '';
      const guest = kind === 'join' || (kind === 'resume' && pending?.role === 'guest');
      if (guest) {
        const code = kind === 'resume' ? pending.code : (target?.code ?? this.form.code.trim());
        session = await api.join(code, { transport, ...ident, password, signal });
      } else {
        const opts = {
          transport, ...ident, password, signal, visibility,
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
    this.#toEntry();
    this.error = errorText(err);
    this.#render();
    this.onLeft?.();
  }

  #fail(err) {
    const view = this.errorView;
    if (view === 'entry') this.#toEntry();
    this.error = errorText(err);
    this.phase = view; // [UPR2] create / join: back on that screen (a fresh transport is prepared by the render)
    this.browseSel = null;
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
    this.#toEntry();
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
    else if (d.coopInput === 'browsePassword') this.browsePassword = e.target.value;
  }

  #submit(fromInput = null) {
    if (this.phase === 'create') this.#connect('host');
    else if (this.phase === 'join' && fromInput === 'browsePassword') this.#joinPicked();
    else if (this.phase === 'join' && this.form.code.trim()) this.#connect('join');
  }

  /** [UPR2] A room row was clicked: locked → ask for its password below the list, else join at once */
  #pickRoom(key) {
    const e = this.rooms.find(key);
    if (!e || !e.compatible || e.full) return;
    this.error = '';
    if (e.lock) {
      this.browseSel = { key: e.key, code: e.code, name: e.name };
      this.browsePassword = '';
      this.#render();
      return;
    }
    this.browseSel = null;
    this.#connect('join', null, { code: e.code, password: '' });
  }

  #joinPicked() {
    const sel = this.browseSel;
    if (!sel) return;
    this.#connect('join', null, { code: sel.code, password: this.browsePassword });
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
    this.form.visibility = loadCoopVisibility(); // [UPR2] last choice in this tab, else COOP_UI.defaultVisibility
    this.phase = 'create';
    this.error = '';
    this.#render();
  }

  #click(e) {
    const btn = e.target.closest?.('button[data-coop]');
    if (!btn || btn.disabled) return;
    switch (btn.dataset.coop) {
      case 'create': this.continueSave = null; this.#openCreate(); break;
      case 'join': this.phase = 'join'; this.errorView = 'join'; this.error = ''; this.form.code = ''; this.form.password = ''; this.browseSel = null; this.#render(); break;
      case 'load': this.#pickSave(); break;
      case 'go': this.#submit(); break;
      case 'visibility': // [UPR2]
        if (LOBBY.visibilities.includes(btn.dataset.value)) { this.form.visibility = btn.dataset.value; this.#render(); }
        break;
      case 'pick': this.#pickRoom(btn.dataset.key); break;
      case 'browseJoin': this.#joinPicked(); break;
      case 'browseCancel': this.browseSel = null; this.browsePassword = ''; this.error = ''; this.#render(); break;
      case 'cancel': this.#cancel(); this.continueSave = null; this.#toEntry(); this.#render(); break;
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
            ${this.#visibilityHtml()}
            <label class="row-label" for="coop-pass">${esc(t('lobby.form.password'))}</label>
            <input id="coop-pass" class="coop-text" data-coop-input="password" type="password" maxlength="${COOP_UI.passwordMaxLength}"
              autocomplete="off" spellcheck="false" value="${esc(this.form.password)}">
            <small class="menu-muted">${esc(t('lobby.form.passwordHint'))}</small>
          </div>${err}
          <div class="menu-actions">${back()}<button class="menu-btn primary" data-coop="go">${esc(t('lobby.form.create'))}</button></div>`;
        break;
      }
      case 'join': {
        const sel = this.browseSel;
        const ask = sel ? `<div class="coop-form lobby-pass-ask">
            <label class="row-label" for="coop-bpass">${esc(t('lobby.list.passwordFor', { name: sel.name }))}</label>
            <input id="coop-bpass" class="coop-text" data-coop-input="browsePassword" data-coop-focus type="password" maxlength="${COOP_UI.passwordMaxLength}"
              autocomplete="off" spellcheck="false" value="${esc(this.browsePassword)}">
            <div class="lobby-buttons">
              <button type="button" class="menu-btn" data-coop="browseCancel">${esc(t('common.back'))}</button>
              <button type="button" class="menu-btn primary" data-coop="browseJoin">${esc(t('lobby.joinGo'))}</button>
            </div>
          </div>` : '';
        body = `<h3 class="row-label">${esc(t('campaignUi.coop.rooms.title'))}</h3>
          <div class="lobby-browse" data-role="coop-rooms" aria-live="polite">${this.#roomsHtml()}</div>
          ${ask}
          <h3 class="row-label">${esc(t('lobby.joinByCode'))}</h3>
          <div class="coop-form">
            <label class="row-label" for="coop-code">${esc(t('lobby.codeLabel'))}</label>
            <input id="coop-code" class="coop-text" data-coop-input="code" data-coop-focus type="text" maxlength="${COOP_UI.codeMaxLength}"
              autocomplete="off" spellcheck="false" placeholder="${esc(t('lobby.codePlaceholder'))}" value="${esc(this.form.code)}">
            <label class="row-label" for="coop-jpass">${esc(t('lobby.form.password'))}</label>
            <input id="coop-jpass" class="coop-text" data-coop-input="password" type="password" maxlength="${COOP_UI.passwordMaxLength}"
              autocomplete="off" spellcheck="false" value="${esc(this.form.password)}">
          </div>${err}
          <div class="menu-actions">${back()}<button class="menu-btn primary" data-coop="go">${esc(t('lobby.joinGo'))}</button></div>`;
        break;
      }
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
    this.#syncResources(); // [UPR2]
  }

  /** [UPR2] Visibility buttons of the create form (public disabled outside P2P; the lobby then uses 'code' anyway) */
  #visibilityHtml() {
    const p2p = this.#p2p() !== false;
    const current = p2p ? this.form.visibility : 'code';
    const buttons = LOBBY.visibilities.map((v) => {
      const off = v === 'public' && !p2p;
      return `<button type="button" class="faction${v === current ? ' on' : ''}" data-coop="visibility" data-value="${esc(v)}" aria-pressed="${v === current}"
        title="${esc(t(off ? 'lobby.list.p2pOnly' : `lobby.visibility.${v}.hint`))}"${off ? ' disabled' : ''}><b>${esc(t(`lobby.visibility.${v}`))}</b></button>`;
    }).join('');
    return `<div class="row-label">${esc(t('lobby.form.visibility'))}</div>
      <div class="factions lobby-visibility">${buttons}</div>
      <small class="menu-muted">${esc(t(p2p ? 'campaignUi.coop.rooms.publicHint' : 'lobby.list.p2pOnly'))}</small>`;
  }

  /** [UPR2] Content of the room list box */
  #roomsHtml() {
    if (this.prepFailed) return `<p class="lobby-status" role="status">${esc(t('menu.multiplayer.noConnection'))}</p>`;
    return this.rooms.html(this.browseSel?.key ?? null);
  }

  /** [UPR2] Directory update: only the list box is redrawn (typed code / password and focus stay) */
  #renderRooms() {
    if (this.phase !== 'join' || !this.el) return;
    const box = this.el.querySelector('[data-role="coop-rooms"]');
    if (box) box.innerHTML = this.#roomsHtml();
  }

  dispose() {
    this.disposed = true;
    this.#cancel();
    clearTimeout(this.copyTimer);
    this.#drop();
    this.#dropPrepared(); // [UPR2]
    this.rooms.dispose();
    this.#unbind();
    this.onSession = this.onChange = this.onLeft = this.onBack = this.coop = this.saveLoad = null;
    this.continueSave = null;
  }
}
