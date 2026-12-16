// STEEL MEN: Crew - Steelfront faction vote dialog (block C128). A card over the menu: the vote time left, one button per
// candidate faction (data/steelfront.json vote.factions, names via loadout.faction.<id>) with the votes of the own team, the
// own team's players and what they voted (never the other team's), then the result of both teams ("by lot" on a tie).
// Mouse / touch: tap. Keys: arrows / WASD move, Enter / Space confirm, Esc = cancel (when the caller offers it). Gamepad
// (standard mapping): d-pad / left stick move, A confirms (a button held when the card opens counts only after release).
//
//   const d = new SteelfrontVoteDialog({ catalog, onVote: (id) => ..., onCancel, onStart, cancelKey, startKey });
//   d.update(view);   // view = Lobby.voteView() shape + team[i].name / ourTeam / bots (see #html); null closes nothing
//   d.dispose();
//   const h = openSoloVote({ catalog, rules, teamSize, onDone: (factions) => ..., onCancel });   // single player (Steelfront)
//   h.close();
//   const rules = await loadVoteRules();   // voteRules(data/steelfront.json)
//
// Single player (openSoloVote): the player votes for its team (team A, + teamSize - 1 bots) against teamSize bots; its click
// ends the vote at once, the result shows with Start (click / Enter / A = the user gesture) which calls onDone([a, b]); only
// after vote.resultSeconds + STEELFRONT_VOTE.startFallbackSeconds without it the round starts by itself (fallback: without the
// gesture main.js only misses audio unlock / fullscreen / gyro, nothing breaks - like a network client's start).
// Gamepad B / Esc = cancel during the vote.
// No simulation code: the seed is crypto random (Lobby.randomSeed), the lot itself is steelfrontVote.voteResult.

import { STEELFRONT_SETUP, STEELFRONT_VOTE } from '../config/steelfront.js';   // (re-export in src/config.js: coordinator)
import { t } from '../i18n/i18n.js';
import { esc } from './HangarFormat.js';
import { pilotFactionName } from './PilotFormat.js';
import { VOTE_PHASE, voteResult, voteRules } from '../net/steelfrontVote.js';
import { randomSeed } from '../net/Lobby.js';

// [C137] look: menu.css .sf-vote-* (RTS dialog style: card width, list rows, the faction buttons' row)

/** data/steelfront.json -> voteRules (rejects when it cannot be loaded) */
export async function loadVoteRules() {
  const res = await fetch(new URL(STEELFRONT_SETUP.dataUrl, import.meta.url));
  if (!res.ok) throw new Error(`steelfront vote: cannot load data (${res.status})`);
  return voteRules(await res.json());
}

export class SteelfrontVoteDialog {
  /**
   * @param {{ catalog?: object|null, onVote: (id: string) => void, onCancel?: () => void, onStart?: () => void,
   *   cancelKey?: string, startKey?: string, root?: HTMLElement }} opts
   */
  constructor({ catalog = null, onVote, onCancel = null, onStart = null, cancelKey = 'common.back', startKey = 'sf.vote.start',
    root = document.body }) {
    this.catalog = catalog;
    this.onVote = onVote;
    this.onCancel = onCancel;
    this.onStart = onStart;
    this.cancelKey = cancelKey;
    this.startKey = startKey;
    this.view = null;
    this.key = '';
    this.endsAt = 0;
    this.disposed = false;
    this.backdrop = document.createElement('div');
    this.backdrop.className = 'confirm-backdrop sf-vote';
    this.backdrop.style.zIndex = String(STEELFRONT_VOTE.zIndex);
    this.card = document.createElement('div');
    this.card.className = 'confirm-dialog p9 sym sf-vote-card';
    this.card.setAttribute('role', 'dialog');
    this.card.setAttribute('aria-modal', 'true');
    this.backdrop.appendChild(this.card);
    root.appendChild(this.backdrop);
    this.onClick = (e) => this.#click(e);
    this.onKey = (e) => this.#key(e);
    this.card.addEventListener('click', this.onClick);
    window.addEventListener('keydown', this.onKey, true);
    this.timer = setInterval(() => this.#tick(), STEELFRONT_VOTE.uiTickMs);
    this.padHeld = true;
    this.padRepeat = 0;
    this.lastPad = performance.now();
    this.raf = requestAnimationFrame(() => this.#pad());
  }

  /** Shows a vote view (Lobby.voteView() + names); the countdown runs from view.msLeft */
  update(view) {
    if (this.disposed || !view) return;
    this.view = view;
    this.endsAt = performance.now() + (view.msLeft ?? 0);
    const html = this.#html(view);
    if (html !== this.key) {
      const focused = this.card.contains(document.activeElement) ? document.activeElement?.dataset?.sfKey ?? '' : '';
      this.key = html;
      this.card.innerHTML = html;
      const again = focused ? this.card.querySelector(`[data-sf-key="${focused}"]`) : null;
      (again && !again.disabled ? again : this.#buttons()[0])?.focus({ preventScroll: true });
    }
    this.#tick();
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    clearInterval(this.timer);
    cancelAnimationFrame(this.raf);
    window.removeEventListener('keydown', this.onKey, true);
    this.card.removeEventListener('click', this.onClick);
    this.backdrop.remove();
  }

  #name(id) { return pilotFactionName(id, this.catalog); }

  #html(v) {
    const F = v.factions ?? [];
    const result = v.phase === VOTE_PHASE.RESULT && v.result;
    const teamName = (t0) => t(t0 === 1 ? 'net.lobby.teamB' : 'net.lobby.teamA');
    const ours = v.ourTeam === 1 ? 1 : 0;
    const counts = F.map((id) => (v.team ?? []).filter((e) => e.faction === id).length);
    const neon = (id) => this.catalog?.factions?.[id]?.neon;
    const btn = (id, i) => {
      const on = v.myVote === id;
      const c = neon(id);
      const style = typeof c === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(c) ? ` style="border-left:4px solid ${c}"` : '';
      return `<button type="button" class="menu-btn${on ? ' primary' : ''}" data-sf-vote="${esc(id)}" data-sf-key="v-${esc(id)}"
        aria-pressed="${on}"${style}>${esc(this.#name(id))}${counts[i] > 0 ? ` <small>(${counts[i]})</small>` : ''}</button>`;
    };
    const members = (v.team ?? []).map((e) => `<div class="sf-vote-row"><span>${esc(e.name ?? '')}${e.me ? ` <small>${esc(t('net.lobby.you'))}</small>` : ''}</span>
      <span class="menu-muted">${esc(e.faction ? this.#name(e.faction) : t('sf.vote.none'))}</span></div>`).join('');
    const bots = v.bots > 0 ? `<p class="menu-muted">${esc(t('sf.vote.bots', { n: v.bots }))}</p>` : '';
    const actions = [];
    if (this.onCancel && !result) actions.push(`<button type="button" class="menu-btn" data-sf-act="cancel" data-sf-key="cancel">${esc(t(this.cancelKey))}</button>`);
    if (result && this.onStart) actions.push(`<button type="button" class="menu-btn primary" data-sf-act="start" data-sf-key="start">${esc(t(this.startKey))}</button>`);
    const foot = actions.length ? `<div class="menu-actions">${actions.join('')}</div>` : '';
    if (result) {
      const line = (t0) => `<div class="sf-vote-row"><span>${esc(teamName(t0))}${t0 === ours ? ` <small>${esc(t('sf.vote.ours'))}</small>` : ''}</span>
        <b>${esc(this.#name(v.result.factions[t0]))}${v.result.tie[t0] ? ` <small class="menu-muted">${esc(t('sf.vote.lot'))}</small>` : ''}</b></div>`;
      const own = Array.isArray(v.counts) ? F.map((id, i) => (v.counts[i] > 0 ? `${this.#name(id)} ${v.counts[i]}` : '')).filter(Boolean).join(' · ') : '';
      return `<h2>${esc(t('sf.vote.resultTitle'))}</h2>
        <div class="sf-vote-list">${line(0)}${line(1)}</div>
        ${own ? `<p class="menu-muted">${esc(t('sf.vote.ownVotes', { list: own }))}</p>` : ''}
        <p class="menu-muted" role="status">${esc(t('sf.vote.starting'))} <span data-sf-timer></span></p>${foot}`;
    }
    return `<h2>${esc(t('sf.vote.title'))}</h2>
      <p class="menu-muted">${esc(teamName(ours))} · <span data-sf-timer role="timer"></span></p>
      <div class="menu-actions sf-vote-choices">${F.map(btn).join('')}</div>
      <div class="sf-vote-list">${members}</div>${bots}
      <p class="menu-muted">${esc(t('sf.vote.hint'))}</p>${foot}`;
  }

  #tick() {
    const span = this.card.querySelector('[data-sf-timer]');
    if (!span) return;
    const s = Math.max(0, Math.ceil((this.endsAt - performance.now()) / 1000));
    const text = t('sf.vote.timer', { s });
    if (span.textContent !== text) span.textContent = text;
  }

  #click(e) {
    const b = e.target.closest?.('button');
    if (!b || b.disabled) return;
    if (b.dataset.sfVote) { if (this.view?.phase === VOTE_PHASE.VOTE) this.onVote?.(b.dataset.sfVote); }
    else if (b.dataset.sfAct === 'cancel') this.onCancel?.();
    else if (b.dataset.sfAct === 'start') this.onStart?.();
  }

  #buttons() { return [...this.card.querySelectorAll('button:not(:disabled)')]; }

  #move(d) {
    const list = this.#buttons();
    if (list.length === 0) return;
    const i = list.indexOf(document.activeElement);
    list[i < 0 ? (d > 0 ? 0 : list.length - 1) : (i + d + list.length) % list.length].focus({ preventScroll: true });
  }

  #confirm() {
    const list = this.#buttons();
    const i = list.indexOf(document.activeElement);
    if (i >= 0) list[i].click(); else list[0]?.focus({ preventScroll: true });
  }

  #key(e) {
    if (this.disposed) return;
    const K = STEELFRONT_VOTE.keys;
    if (K.prev.includes(e.code)) this.#move(-1);
    else if (K.next.includes(e.code)) this.#move(1);
    else if (K.confirm.includes(e.code)) { if (!e.repeat) this.#confirm(); }
    else if (e.code === 'Tab') this.#move(e.shiftKey ? -1 : 1);
    else if (e.code === 'Escape') { if (!e.repeat && this.view?.phase === VOTE_PHASE.VOTE) this.onCancel?.(); }
    else return;
    e.preventDefault();
    e.stopPropagation();
  }

  #pad() {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(() => this.#pad());
    if (typeof navigator === 'undefined' || !navigator.getGamepads) return;
    const P = STEELFRONT_VOTE.pad;
    let confirm = false, cancel = false, dir = 0;
    for (const p of navigator.getGamepads()) {
      if (!p || !p.connected) continue;
      if (p.buttons[P.confirm]?.pressed) confirm = true;
      if (p.buttons[P.cancel]?.pressed) cancel = true;   // [C128 round 3] B = back / cancel (like Esc)
      for (const b of P.prev) if (p.buttons[b]?.pressed) dir = -1;
      for (const b of P.next) if (p.buttons[b]?.pressed) dir = 1;
      const ax = p.axes[P.axis] ?? 0, ay = p.axes[P.axisY] ?? 0;
      const a = Math.abs(ax) > Math.abs(ay) ? ax : ay;
      if (dir === 0 && Math.abs(a) >= P.axisDead) dir = a < 0 ? -1 : 1;
    }
    const now = performance.now();
    const dt = (now - this.lastPad) / 1000;
    this.lastPad = now;
    if (!confirm && !cancel && dir === 0) { this.padHeld = false; this.padRepeat = 0; return; }
    if (this.padHeld) return;
    if (cancel) {
      this.padHeld = true;
      if (this.view?.phase === VOTE_PHASE.VOTE) this.onCancel?.();
      return;
    }
    if (dir !== 0) {
      this.padRepeat -= dt;
      if (this.padRepeat <= 0) { this.#move(dir); this.padRepeat = P.repeatSeconds; }
    } else this.padRepeat = 0;
    if (confirm) { this.#confirm(); this.padHeld = true; }
  }
}

/**
 * [C128] Single player Steelfront vote: the player (team A) + teamSize - 1 bots against teamSize bots. onDone([a, b]) after
 * the result (Start or vote.resultSeconds); onCancel = Back / Esc during the vote. Returns { close() } (closes, no callback).
 */
export function openSoloVote({ catalog = null, rules, teamSize, onDone, onCancel = null, root = document.body }) {
  const seed = randomSeed();
  const size = Math.max(1, teamSize | 0);
  let phase = VOTE_PHASE.VOTE;
  let mine = null;
  let result = null;
  let endsAt = performance.now() + rules.seconds * 1000;
  let closed = false;
  let timer = 0;
  const close = () => { if (closed) return; closed = true; clearInterval(timer); dialog.dispose(); };
  const view = () => ({
    phase, msLeft: Math.max(0, endsAt - performance.now()), factions: rules.factions, ourTeam: 0, myVote: mine, bots: size - 1,
    team: [{ slot: 1, name: t('sf.vote.player'), faction: mine, me: true }],
    result: result ? { factions: result.factions, tie: result.tie } : null, counts: result ? result.teams[0].counts : null,
  });
  const finish = () => {
    if (closed || phase !== VOTE_PHASE.VOTE) return;
    result = voteResult([{ votes: [mine], bots: size - 1 }, { votes: [], bots: size }], rules, seed);
    phase = VOTE_PHASE.RESULT;
    // [C128 round 3] Start (a click = the user gesture) is the way in; the timer is only the fallback after the result screen
    endsAt = performance.now() + (rules.resultSeconds + STEELFRONT_VOTE.startFallbackSeconds) * 1000;
    dialog.update(view());
  };
  const done = () => {
    if (closed || !result?.factions) return;
    const f = result.factions.slice();
    close();
    onDone?.(f);   // synchronous inside the Start click (the round wants the user gesture)
  };
  const dialog = new SteelfrontVoteDialog({
    catalog, root,
    onVote: (id) => { if (phase === VOTE_PHASE.VOTE && rules.factions.includes(id)) { mine = id; finish(); } },
    onCancel: () => { if (phase === VOTE_PHASE.VOTE) { close(); onCancel?.(); } },
    onStart: done,
  });
  timer = setInterval(() => {
    if (performance.now() < endsAt) return;
    if (phase === VOTE_PHASE.VOTE) finish(); else done();
  }, STEELFRONT_VOTE.tickMs);
  dialog.update(view());
  return { close };
}
