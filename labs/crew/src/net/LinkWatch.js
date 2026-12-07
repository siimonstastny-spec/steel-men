// STEEL MEN: Crew - link watch of a running network match (block C7d). A match must never leave a player with controls
// that do nothing: the client notices at once when the host's snapshots stop (or never come) and when the host's AI
// drives its mech (our commands do not arrive), shows why with a countdown while it waits for the link to come back,
// and ends the match when it does not; the host lists the players whose mechs its AI took over.
// Pure: time comes in as dt (s), no clock, randomness, DOM or three.js. NetArena feeds it, NetScreen shows the result.
//
//   const watch = new ClientLinkWatch();
//   per frame after client.update(dt):  watch.update(dt, client, me);   watch.state (LINK), watch.secondsLeft
//   host: hostLinkNotices(host, names) -> [{ key, params }]

import { NET_LINK } from '../config/net.js';
import { CONTROL } from './protocol.js';

/** Client link states */
export const LINK = Object.freeze({
  OK: 'ok',
  WAITING: 'waiting',     // no snapshot yet (the link never came up)
  LOST: 'lost',           // snapshots stopped
  INPUTS: 'inputs',       // snapshots arrive, but the host's AI drives the own mech (our commands do not arrive)
  FAILED: 'failed',       // gave up after NET_LINK.giveUpMs: the match is over for this player
});

/** i18n keys of the link messages (the coordinator adds them to src/i18n) */
export const LINK_TEXT = Object.freeze({
  waiting: 'net.link.waiting',             // "Connection to the host could not be established"
  lost: 'net.link.lost',                   // "Connection to the host lost"
  inputs: 'net.link.inputs',               // "The host does not receive your controls - a bot drives your mech"
  blocked: 'net.link.blockedHint',         // "The network may block direct connections (company network, VPN)"
  retry: 'net.link.retry',                 // "Trying to reconnect... {s} s"
  failed: 'net.link.failed',               // "The connection could not be restored."
  back: 'net.link.back',                   // button "Back to menu"
  playerLost: 'net.link.playerLost',       // "{name} lost the connection - a bot drives the mech"
  playerLeft: 'net.link.playerLeft',       // "{name} left - a bot drives the mech"
  errorFailed: 'net.error.linkFailed',     // match end card: never connected
  errorLost: 'net.error.linkLost',         // match end card: connection lost
});

export class ClientLinkWatch {
  constructor() {
    this.time = 0;            // s since the watch began (the match start of this client)
    this.heardAt = 0;         // time of the last snapshot
    this.seenSnapshots = 0;   // client snapshot counter at heardAt
    this.droppedFor = 0;      // s the host's AI has been driving the own mech
    this.everLinked = false;  // a snapshot arrived at least once
    this.state = LINK.OK;
    this.secondsLeft = 0;     // countdown until the match ends (WAITING / LOST / INPUTS)
    this.forced = false;      // the player chose to leave (giveUp)
  }

  /** New round (the host restarted): the link is fine, the countdown starts over */
  reset() {
    this.heardAt = this.time;
    this.droppedFor = 0;
    if (this.state !== LINK.FAILED) this.state = LINK.OK;
  }

  /** The player leaves now (the message's Back button): the next update reports FAILED */
  giveUp() { this.forced = true; }

  /**
   * @param {number} dt  s since the last update
   * @param {object} client  ClientSession (st.snapshotsIn, latest)
   * @param {number} me  own mech index
   * @returns {string} LINK state
   */
  update(dt, client, me) {
    if (this.state === LINK.FAILED) return this.state;
    if (dt > 0) this.time += dt;
    const n = client.st.snapshotsIn;
    if (n !== this.seenSnapshots) { this.seenSnapshots = n; this.heardAt = this.time; this.everLinked = true; }
    const own = client.latest && me >= 0 && me < client.latest.mechCount ? client.latest.mechs[me] : null;
    this.droppedFor = own && own.dropped && own.alive ? this.droppedFor + (dt > 0 ? dt : 0) : 0;
    const silenceMs = (this.time - this.heardAt) * 1000;
    const warnMs = this.everLinked ? NET_LINK.clientWarnMs : NET_LINK.firstWarnMs;
    let state = LINK.OK, waitedMs = 0;
    if (silenceMs > warnMs) { state = this.everLinked ? LINK.LOST : LINK.WAITING; waitedMs = silenceMs - warnMs; }
    else if (this.droppedFor * 1000 > NET_LINK.inputsWarnMs) { state = LINK.INPUTS; waitedMs = this.droppedFor * 1000 - NET_LINK.inputsWarnMs; }
    if (this.forced || (state !== LINK.OK && waitedMs >= NET_LINK.giveUpMs)) state = LINK.FAILED;
    this.secondsLeft = state === LINK.OK || state === LINK.FAILED ? 0 : Math.ceil((NET_LINK.giveUpMs - waitedMs) / 1000);
    this.state = state;
    return state;
  }

  /** i18n key of the match end card when the watch gave up */
  get failKey() { return this.everLinked ? LINK_TEXT.errorLost : LINK_TEXT.errorFailed; }
}

/**
 * Host: messages for the players whose mechs the AI drives because their link failed (DROPPED, back on resume) or
 * who left (AI for the rest of the match). names[i] = player name of mech i.
 * @returns {{ key: string, params: { name: string } }[]}
 */
export function hostLinkNotices(host, names) {
  const out = [];
  for (const c of host.clientList) {
    const name = names[c.mechIndex] || '';
    if (!c.connected) out.push({ key: LINK_TEXT.playerLeft, params: { name } });
    else if (host.controls[c.mechIndex] === CONTROL.DROPPED) out.push({ key: LINK_TEXT.playerLost, params: { name } });
  }
  return out;
}
