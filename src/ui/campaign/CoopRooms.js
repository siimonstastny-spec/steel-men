// Steel Men – [UPR2] list of open co-op rooms inside the co-op entry screen (CoopLobby, phase 'join').
// Wraps a LobbyDirectory of kind 'coop' (src/net/LobbyDirectory.js, own Nostr topic, P2P only): subscribed only while
// the list is on screen (sync(true)), dropped otherwise. Rows reuse the skirmish list styles (lobby.css .lobby-game).
//   const rooms = new CoopRooms({ onUpdate })   onUpdate() = the entries / the state changed: redraw the list box only
//   rooms.sync(want, p2p)   want = list shown; p2p = the prepared transport supports the list (true / false / null = unknown yet)
//   rooms.find(key) -> entry | null;  rooms.html(selKey) -> list markup;  rooms.dispose()
// UI only (Date.now / real time fine); everything from the network is escaped.
import { t } from '../../i18n/i18n.js';
import { iconHtml } from '../icons.js';
import { LobbyDirectory } from '../../net/LobbyDirectory.js';
import { esc } from './coopShared.js';

/** Translated text, or `fallback` when the key has no translation */
const tr = (key, fallback) => {
  const s = t(key);
  return s === key ? fallback : s;
};

/** "Campaign · Mission (difficulty)" of an entry; a room without a chosen mission shows the campaign or a dash */
export function coopRoomMission(e) {
  const parts = [];
  if (e.campaign) parts.push(tr(`campaign.${e.campaign}.title`, e.campaign));
  if (e.mission) parts.push(tr(`mission.${e.mission}.title`, e.mission));
  if (!parts.length) return t('campaignUi.coop.rooms.noMission');
  const diff = e.mission && e.diff ? ` (${tr(`ai.difficulty.${e.diff}`, e.diff)})` : '';
  return parts.join(' · ') + diff;
}

/** Why a row is greyed out ('' = playable) */
function whyOff(e) {
  if (e.why === 'build') return t('lobby.list.otherVersion', { build: e.build });
  if (e.why === 'sim') return t('lobby.error.simVersion');
  if (e.why === 'data') return t('lobby.error.dataVersion');
  if (e.full) return t('lobby.list.full');
  return '';
}

export class CoopRooms {
  constructor({ onUpdate }) {
    this.onUpdate = onUpdate;
    this.dir = null;
    this.pending = false;
    this.failed = false;
    this.p2p = null;
    this.token = 0;
    this.off = null;
    this.disposed = false;
  }

  /** Starts the directory when the list is shown on a P2P transport, drops it otherwise */
  sync(want, p2p) {
    this.p2p = p2p;
    if (!want || p2p !== true || this.disposed) { this.#drop(); return; }
    if (this.dir || this.pending || this.failed) return;
    this.pending = true;
    const token = this.token;
    (async () => {
      let fp = null;
      try { fp = await (await import('../../net/campaignFingerprint.js')).computeCampaignFingerprint(); } catch { fp = null; } // null = data not compared
      return LobbyDirectory.create({ kind: 'coop', fp });
    })().then((dir) => {
      if (token !== this.token || this.disposed) { dir?.dispose(); return; }
      this.pending = false;
      if (!dir) { this.failed = true; this.onUpdate?.(); return; }
      this.dir = dir;
      this.off = dir.onChange(() => this.onUpdate?.());
      this.onUpdate?.();
    }, () => {
      if (token !== this.token || this.disposed) return;
      this.pending = false;
      this.failed = true;
      this.onUpdate?.();
    });
  }

  find(key) {
    return this.dir?.entries().find((e) => e.key === key) ?? null;
  }

  /** The list box content: status line or rows (button data-coop="pick" data-key) */
  html(selKey = null) {
    const status = (key, busy = false) => `<p class="lobby-status" role="status">${busy ? '<span class="lobby-spinner" aria-hidden="true"></span>' : ''}${esc(t(key))}</p>`;
    if (this.p2p === false) return status('lobby.list.p2pOnly');
    if (this.failed) return status('lobby.list.offline');
    const dir = this.dir;
    if (!dir) return status('campaignUi.coop.rooms.searching', true);
    const list = dir.entries();
    const state = dir.state();
    if (!list.length) {
      if (state === 'offline') return status('lobby.list.offline');
      return state === 'open' ? status('campaignUi.coop.rooms.empty') : status('campaignUi.coop.rooms.searching', true);
    }
    const head = `<div class="lobby-game head"><span>${esc(t('lobby.list.col.name'))}</span><span>${esc(t('lobby.list.col.host'))}</span>
      <span>${esc(t('campaignUi.coop.rooms.col.mission'))}</span><span>${esc(t('lobby.list.col.players'))}</span><span></span></div>`;
    const rows = list.map((e) => {
      const why = whyOff(e);
      const off = !!why;
      const mission = coopRoomMission(e);
      return `<button type="button" class="lobby-game${off ? ' off' : ''}${selKey === e.key ? ' on' : ''}" data-coop="pick" data-key="${esc(e.key)}"${off ? ' disabled' : ''}
          title="${esc(why || `${e.name} – ${mission}`)}">
        <b>${esc(e.name)}</b><span>${esc(e.host || t('common.player'))}</span><span>${esc(mission)}</span>
        <span>${e.n}/${e.max}</span><span class="lobby-lock" ${e.lock ? `title="${esc(t('lobby.locked'))}"` : 'aria-hidden="true"'}>${e.lock ? iconHtml('lock') : ''}</span>
      </button>`;
    }).join('');
    return `<div class="lobby-games" role="list">${head}${rows}</div>`;
  }

  #drop() {
    this.token++;
    this.pending = false;
    this.failed = false;
    try { this.off?.(); } catch { /* gone */ }
    this.off = null;
    this.dir?.dispose();
    this.dir = null;
  }

  dispose() {
    this.#drop();
    this.disposed = true;
    this.onUpdate = null;
  }
}
