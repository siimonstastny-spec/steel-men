// STEEL MEN: Crew - network game screen (block C7, phase B): host a room or join one with its code, then the lobby -
// slots of team A / B (pilot, bot, ready), the host's team sizes, AI difficulty and Start. Rendered into a menu section
// ([data-screen="net"]), same interface as the hangar screens:
//
//   const screen = new NetScreen(sectionEl, { navigate, onStart: (net) => ... });
//   screen.open(); screen.close(); screen.attach(el); screen.dispose();
//   screen.isOpen, screen.inMatch
//
// onStart(net) gets { lobby, start, balance, arenaData } (mountArena's `net` option). On the host it runs synchronously
// inside the click on Start (the arena wants the user gesture); on a client it runs when the host's start arrives.
// The screen owns the transport and the lobby: they live on through the match (the arena's sessions use the lobby's
// channel) and the screen shows the lobby again when it is opened after the match. Leaving the screen outside a
// match (Back, Esc) leaves the room. Errors: t(err.i18nKey).

import { NET, NET_LOBBY, NET_UI } from '../config.js';
import { t } from '../i18n/i18n.js';
import { createTransport } from '../net/transports/index.js';
import { Lobby, normalizeCode } from '../net/Lobby.js';
import { dataFingerprint, maxTeamSize, slotActive, slotTeam } from '../net/matchSetup.js';
import { resolveMatch } from '../sim/match.js';
import { esc } from './HangarFormat.js';

const VIEW = Object.freeze({ MENU: 'menu', BUSY: 'busy', LOBBY: 'lobby' });

async function loadJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`net: cannot load ${url} (${res.status})`);
  return res.json();
}

const balanceUrl = () => new URL(NET_UI.balanceUrl, import.meta.url);
const arenaUrl = (id) => new URL(NET_UI.arenaUrl.replace('{id}', id), import.meta.url);

function savedName() {
  try { return localStorage.getItem(NET_UI.nameStorageKey) ?? ''; } catch { return ''; }
}

function saveName(name) {
  try { localStorage.setItem(NET_UI.nameStorageKey, name); } catch { /* storage off: the name is just not kept */ }
}

const errorText = (err) => (err?.i18nKey ? t(err.i18nKey) : (typeof err === 'string' ? t(err) : (err?.message ?? String(err))));

export class NetScreen {
  /**
   * @param {HTMLElement} el  menu section
   * @param {{ navigate: (screen: string) => void, onStart: (net: object) => void }} opts
   */
  constructor(el, { navigate, onStart }) {
    this.navigate = navigate;
    this.onStart = onStart;
    this.isOpen = false;
    this.inMatch = false;       // a match of this lobby runs (keep the room when the menu closes)
    this.view = VIEW.MENU;
    this.status = '';
    this.error = '';
    this.name = savedName();
    this.code = '';
    this.transport = null;
    this.lobby = null;
    this.lobbyOffs = [];
    this.attempt = 0;           // +1 per connect / leave: a late connection result of an old attempt is dropped
    this.data = null;           // { balance, arenaData, mode } of the lobby's mode
    this.dataError = '';
    this.renderedKey = '';
    this.el = null;
    this.onClick = (e) => this.#onClick(e);
    this.onInput = (e) => this.#onInput(e);
    this.attach(el);
  }

  attach(el) {
    if (this.el) {
      this.el.removeEventListener('click', this.onClick);
      this.el.removeEventListener('input', this.onInput);
      this.el.removeEventListener('change', this.onInput);
    }
    this.el = el;
    el.addEventListener('click', this.onClick);
    el.addEventListener('input', this.onInput);
    el.addEventListener('change', this.onInput);
    this.renderedKey = '';
    if (this.isOpen) this.#render();
  }

  /** Shown (also after a match: the lobby is still there, the host reopens it) */
  open() {
    this.isOpen = true;
    if (this.inMatch) {
      this.inMatch = false;
      if (this.lobby?.isHost) this.lobby.reopen();
    }
    this.renderedKey = '';
    this.#render();
  }

  /** Hidden: outside a match the room is left */
  close() {
    this.isOpen = false;
    if (!this.inMatch) this.#leave();
  }

  dispose() {
    this.isOpen = false;
    this.#leave();
    if (this.el) {
      this.el.removeEventListener('click', this.onClick);
      this.el.removeEventListener('input', this.onInput);
      this.el.removeEventListener('change', this.onInput);
    }
    this.el = null;
  }

  // ---------------------------------------------------------------- actions

  async #host() {
    if (this.view === VIEW.BUSY) return;
    const attempt = this.#busy('net.status.connecting');
    try {
      const data = await this.#loadData(NET_LOBBY.netModes[0]);
      const transport = await this.#transport();
      if (attempt !== this.attempt) return;
      const lobby = await Lobby.host(transport, { name: this.name, mode: data.mode, sizes: [NET_LOBBY.defaultTeamSize,
        NET_LOBBY.defaultTeamSize] });
      if (attempt !== this.attempt) { lobby.dispose(); return; }   // cancelled meanwhile
      this.#enterLobby(lobby);
    } catch (err) {
      if (attempt === this.attempt) this.#fail(err);
    }
  }

  async #join() {
    if (this.view === VIEW.BUSY) return;
    const code = normalizeCode(this.code);
    if (!code) { this.error = t('net.error.badCode'); this.renderedKey = ''; this.#render(); return; }
    const attempt = this.#busy('net.status.waiting');
    try {
      const transport = await this.#transport();
      if (attempt !== this.attempt) return;
      const lobby = await Lobby.join(transport, code, { name: this.name });
      if (attempt !== this.attempt) { lobby.dispose(); return; }   // cancelled meanwhile
      this.#enterLobby(lobby);
      this.#loadData(lobby.state?.mode ?? NET_LOBBY.netModes[0]).catch((err) => {
        this.dataError = errorText(err);
        this.renderedKey = '';
        this.#render();
      });
    } catch (err) {
      if (attempt === this.attempt) this.#fail(err);
    }
  }

  async #transport() {
    if (this.transport) return this.transport;
    const tr = await createTransport();
    if (!tr) throw Object.assign(new Error('net.error.noNetwork'), { i18nKey: 'net.error.noNetwork' });
    this.transport = tr;
    return tr;
  }

  /** Game data of a mode (balance + its arena), loaded once per lobby */
  async #loadData(mode) {
    if (this.data?.mode === mode) return this.data;
    const balance = await loadJson(balanceUrl());
    const match = resolveMatch(balance, mode);
    const arenaData = await loadJson(arenaUrl(match.arena));
    this.data = { balance, arenaData, mode: match.mode, arena: match.arena };
    this.dataError = '';
    if (this.isOpen) { this.renderedKey = ''; this.#render(); }
    return this.data;
  }

  #enterLobby(lobby) {
    this.lobby = lobby;
    this.view = VIEW.LOBBY;
    this.error = '';
    this.status = '';
    this.lobbyOffs.push(
      lobby.on('state', () => { if (this.isOpen) this.#render(); }),
      lobby.on('start', (start) => this.#started(start)),
      lobby.on('error', (key) => this.#lobbyError(key)),
    );
    this.renderedKey = '';
    this.#render();
  }

  #lobbyError(key) {
    if (key === 'net.error.hostLeft') {
      this.#leave();
      this.view = VIEW.MENU;
    }
    this.error = t(key);
    if (this.isOpen) { this.renderedKey = ''; this.#render(); }
  }

  /** 'start' of the lobby (host: inside the Start click; client: from the network) */
  async #started(start) {
    if (!start || this.inMatch) return;
    const lobby = this.lobby;
    try {
      let data = this.data;
      if (!data || data.mode !== start.mode || data.arena !== start.arena) {
        if (lobby.isHost) throw new Error('net: start without the lobby data');
        const balance = data?.balance ?? await loadJson(balanceUrl());
        data = { balance, arenaData: await loadJson(arenaUrl(start.arena)), mode: start.mode, arena: start.arena };
        this.data = data;
      }
      if (dataFingerprint(data.balance, data.arenaData) !== start.dataHash) {
        throw Object.assign(new Error('net.error.dataMismatch'), { i18nKey: 'net.error.dataMismatch' });
      }
      if (this.lobby !== lobby) return;   // left meanwhile
      this.inMatch = true;
      const res = this.onStart?.({ lobby, start, balance: data.balance, arenaData: data.arenaData });
      res?.catch?.((err) => {   // the arena did not start (the call itself stays synchronous for the host's click)
        this.inMatch = false;
        this.error = errorText(err);
        this.renderedKey = '';
        this.#render();
      });
    } catch (err) {
      this.inMatch = false;
      this.error = errorText(err);
      if (this.isOpen) { this.renderedKey = ''; this.#render(); }
    }
  }

  #startMatch() {
    const lobby = this.lobby;
    if (!lobby?.isHost || !this.data) return;
    const round = (lobby.startedRound % NET_LOBBY.maxRound) + 1;
    const res = lobby.start({ balance: this.data.balance, arenaData: this.data.arenaData, round });
    if (res.error) { this.error = t(res.error); this.renderedKey = ''; this.#render(); }
  }

  /** Host: a player (or itself) to the other team - a free active slot there, else swap with its first slot */
  #moveToOtherTeam(peerId) {
    const st = this.lobby?.state;
    if (!st) return;
    const from = st.slots.find((s) => s.peerId === peerId);
    if (!from) return;
    const team = 1 - slotTeam(from.slot);
    const active = st.slots.filter((s) => slotTeam(s.slot) === team && slotActive(s.slot, st.sizes));
    const to = active.find((s) => !s.peerId) ?? active[0];
    if (to) this.lobby.assignSlot(peerId, to.slot);
  }

  /** Shows a status while connecting; returns the attempt number (a cancel / leave starts a new one) */
  #busy(statusKey) {
    this.view = VIEW.BUSY;
    this.status = t(statusKey);
    this.error = '';
    this.renderedKey = '';
    this.#render();
    return ++this.attempt;
  }

  #fail(err) {
    this.#leave();
    this.view = VIEW.MENU;
    this.error = errorText(err);
    this.renderedKey = '';
    if (this.isOpen) this.#render();
  }

  /** Leaves the room and closes the transport */
  #leave() {
    for (const off of this.lobbyOffs) off();
    this.lobbyOffs.length = 0;
    try { this.lobby?.dispose(); } catch (err) { console.error('[crew] lobby dispose failed', err); }
    this.lobby = null;
    try { this.transport?.dispose(); } catch (err) { console.error('[crew] transport dispose failed', err); }
    this.transport = null;
    this.inMatch = false;
    this.attempt++;           // a connection still in progress is dropped when it finishes
    this.view = VIEW.MENU;
  }

  // ---------------------------------------------------------------- events

  #onClick(e) {
    const btn = e.target.closest?.('[data-net]');
    if (!btn || btn.disabled) return;
    const action = btn.dataset.net;
    const lobby = this.lobby;
    if (action === 'back') { this.#leave(); this.navigate('home'); return; }
    if (action === 'host') { this.#host(); return; }
    if (action === 'join') { this.#join(); return; }
    if (action === 'leave') { this.#leave(); this.view = VIEW.MENU; this.error = ''; this.renderedKey = ''; this.#render(); return; }
    if (action === 'cancel') { this.#leave(); this.view = VIEW.MENU; this.renderedKey = ''; this.#render(); return; }
    if (!lobby) return;
    if (action === 'ready') lobby.setReady(!lobby.ready);
    else if (action === 'start') this.#startMatch();
    else if (action === 'move') this.#moveToOtherTeam(btn.dataset.peer);
    this.renderedKey = '';
    this.#render();
  }

  #onInput(e) {
    const f = e.target.dataset?.netField;
    if (!f) return;
    const v = e.target.value;
    if (f === 'name') { this.name = v; saveName(v); return; }   // no re-render while typing
    if (f === 'code') { this.code = v; return; }
    const lobby = this.lobby;
    if (!lobby?.isHost || e.type !== 'change') return;
    const st = lobby.state;
    if (f === 'sizeA') lobby.setOptions({ sizes: [Number(v), st.sizes[1]] });
    else if (f === 'sizeB') lobby.setOptions({ sizes: [st.sizes[0], Number(v)] });
    else if (f === 'difficulty') lobby.setOptions({ difficulty: v });
  }

  // ---------------------------------------------------------------- render

  #render() {
    if (!this.el || !this.isOpen) return;
    let html;
    if (this.view === VIEW.LOBBY && this.lobby?.state) html = this.#lobbyHtml();
    else if (this.view === VIEW.BUSY) html = this.#busyHtml();
    else html = this.#menuHtml();
    if (html === this.renderedKey) return;   // unchanged (the lobby state is republished periodically)
    this.renderedKey = html;
    this.el.innerHTML = html;
  }

  #errorHtml() {
    return this.error ? `<p class="menu-warn" role="alert">${esc(this.error)}</p>` : '';
  }

  #menuHtml() {
    return `
      <h2>${t('net.menu.title')}</h2>
      <label class="setting-row"><span>${t('net.menu.name')}</span>
        <input type="text" data-net-field="name" maxlength="${NET_LOBBY.nameMaxLength}" value="${esc(this.name)}" autocomplete="off"></label>
      <div class="menu-actions">
        <button class="menu-btn primary" data-net="host">${t('net.menu.host')}</button>
      </div>
      <label class="setting-row"><span>${t('net.menu.code')}</span>
        <input type="text" data-net-field="code" maxlength="${NET.codeLength + 2}" value="${esc(this.code)}"
          autocomplete="off" autocapitalize="characters"></label>
      <div class="menu-actions">
        <button class="menu-btn" data-net="back">${t('common.back')}</button>
        <button class="menu-btn primary" data-net="join">${t('net.menu.join')}</button>
      </div>
      ${this.#errorHtml()}`;
  }

  #busyHtml() {
    return `
      <h2>${t('net.menu.title')}</h2>
      <p class="menu-muted">${esc(this.status)}</p>
      <div class="menu-actions"><button class="menu-btn" data-net="cancel">${t('net.lobby.leave')}</button></div>`;
  }

  #lobbyHtml() {
    const lobby = this.lobby;
    const st = lobby.state;
    const host = lobby.isHost;
    const d = this.data;
    const max = d ? maxTeamSize(d.balance, st.mode, d.arenaData) : NET_LOBBY.maxTeamSize;
    const teams = [0, 1].map((team) => {
      const rows = st.slots.filter((s) => slotTeam(s.slot) === team && slotActive(s.slot, st.sizes)).map((s) => {
        const me = s.peerId === lobby.selfId;
        const tags = [];
        if (s.peerId === st.hostId) tags.push(t('net.lobby.host'));
        if (me) tags.push(t('net.lobby.you'));
        const name = s.peerId ? `${esc(s.name || t('net.lobby.player', { n: s.slot }))} ${esc(tags.join(' '))}` : esc(t('net.lobby.bot'));
        const ready = s.peerId ? (s.ready ? t('net.lobby.ready') : t('net.lobby.notReady')) : '';
        const move = host && s.peerId ? `<button class="menu-btn" data-net="move" data-peer="${esc(s.peerId)}">${t('net.lobby.move')}</button>` : '';
        return `<div class="setting-row"><span>${name}</span><span class="menu-muted">${esc(ready)}</span>${move}</div>`;
      }).join('');
      const size = host ? `<label class="setting-row"><span>${t('net.lobby.teamSize')}</span>
        <select data-net-field="${team === 0 ? 'sizeA' : 'sizeB'}">${this.#options(max, st.sizes[team])}</select></label>` : '';
      return `<p class="row-label">${t(team === 0 ? 'net.lobby.teamA' : 'net.lobby.teamB')}</p>${size}${rows}`;
    }).join('');
    const levels = d ? Object.keys(d.balance.ai?.difficulty ?? {}) : [];
    const diffName = (id) => t(`menu.difficulty.${id}`);
    const difficulty = host && levels.length > 0
      ? `<label class="setting-row"><span>${t('net.lobby.difficulty')}</span><select data-net-field="difficulty">${levels.map((id) =>
        `<option value="${esc(id)}"${id === (st.difficulty ?? d.balance.modes?.[st.mode]?.difficulty) ? ' selected' : ''}>${esc(diffName(id))}</option>`).join('')}</select></label>`
      : (st.difficulty ? `<p class="menu-muted">${t('net.lobby.difficulty')}: ${esc(diffName(st.difficulty))}</p>` : '');
    const allReady = st.slots.every((s) => !s.peerId || s.ready);
    let action;
    if (st.started) action = `<p class="menu-muted">${t('net.lobby.matchRunning')}</p>`;
    else if (host) {
      action = `<button class="menu-btn primary" data-net="start"${d && allReady ? '' : ' disabled'}>${t('net.lobby.start')}</button>`;
    } else {
      action = `<button class="menu-btn primary" data-net="ready">${t(lobby.ready ? 'net.lobby.notReadyAction' : 'net.lobby.readyAction')}</button>`;
    }
    const status = !d && !this.dataError ? `<p class="menu-muted">${t('net.lobby.loading')}</p>` : '';
    const dataError = this.dataError ? `<p class="menu-warn">${esc(this.dataError)}</p>` : '';
    return `
      <h2>${t('net.menu.title')}</h2>
      <p class="row-label">${t('net.menu.code')}</p>
      <p class="menu-title"><strong>${esc(st.code)}</strong></p>
      ${teams}
      ${difficulty}
      ${status}${dataError}
      <div class="menu-actions">
        <button class="menu-btn" data-net="leave">${t('net.lobby.leave')}</button>
        ${action}
      </div>
      ${this.#errorHtml()}`;
  }

  #options(max, value) {
    let out = '';
    for (let n = 1; n <= Math.max(1, max); n++) out += `<option value="${n}"${n === value ? ' selected' : ''}>${n}</option>`;
    return out;
  }
}
