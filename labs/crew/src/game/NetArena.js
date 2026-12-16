// STEEL MEN: Crew - simulation drivers of the arena (block C7, phase B). Arena.js runs one loop for every kind of
// match; the driver decides where the state comes from and how a tick happens:
//   LocalDriver   single player: the arena steps its own ArenaSim (as before)
//   HostDriver    network host: HostSession owns the authoritative ArenaSim; the arena steps it once per tick with the
//                 host player's command, the session sends the snapshots; the match never pauses
//   ClientDriver  network client: ClientSession sends one command per tick, NetMirror turns the snapshots into a
//                 never-stepped ArenaSim (own mech predicted, the rest interpolated) that view, HUD and sounds read
// Every driver: driver.sim (what the view reads), begin(dt) -> ahead (s since the last tick, for the legs
// prediction), run(fill, onTick) (fill(cmd) fills one tick's command, onTick() after each tick / event batch),
// alpha (view interpolation), linked (C9: the "link" step of the cockpit start; client = first snapshot accepted), restart(),
// dispose(). No DOM / three.js here.
// Block C7d: the network drivers watch the link (src/net/LinkWatch.js) - linkNotice() is the message to show over the
// arena (NetScreen shows it: net.onDriver / net.onDriverGone, set by the network screen), the client ends the match
// through onHostLost(failKey) when the link does not come back.
//
// Network setup (prepareNetMatch): the start payload (src/net matchSetup.readStartPayload) + the game data the
// network screen loaded (balance, arena) -> the same match on every machine (matchFromStart), checked against the
// host's data fingerprint.

import { ARENA_SIM, ARENA_RULES, NET_ARENA } from '../config.js';
import { ArenaSim } from '../sim/ArenaSim.js';
import { createCommand } from '../sim/mech.js';
import { createBrain } from '../ai/MechBrain.js';
import { HostSession } from '../net/HostSession.js';
import { ClientSession } from '../net/ClientSession.js';
import { NetMirror } from '../net/NetMirror.js';
import { copyCommand } from '../net/protocol.js';
import { dataFingerprint, matchFromStart } from '../net/matchSetup.js';
import { randomSeed } from '../net/Lobby.js';
import { ClientLinkWatch, LINK, LINK_TEXT, hostLinkNotices } from '../net/LinkWatch.js';

/** i18n keys of a network match that cannot start */
export const NET_ARENA_ERROR = Object.freeze({
  data: 'net.error.dataMismatch',
  mode: 'net.error.mode',
});

const netError = (key) => Object.assign(new Error(key), { i18nKey: key });

/**
 * Validates a network start and resolves its match.
 * @param {{ lobby: object, start: object, balance: object, arenaData: object }} net  from the network screen
 * @returns {{ match, me: number, isHost: boolean, names: string[], bots: boolean[], pilots: ({ name, level, portrait }|null)[] }}
 *   names[i] = player name of mech i ('' = bot), bots[i] = mech i is a bot, [C16] pilots[i] = its pilot from the start payload
 *   (name + level; null = a bot / no pilot) - the HUD's label at the locked target
 */
export function prepareNetMatch(net) {
  const { lobby, start, balance, arenaData } = net;
  if (dataFingerprint(balance, arenaData) !== start.dataHash) throw netError(NET_ARENA_ERROR.data);
  const match = matchFromStart(balance, start);
  if (!match) throw netError(NET_ARENA_ERROR.mode);
  const isHost = lobby.isHost;
  const me = start.mechs.find((m) => m.peerId === lobby.selfId)?.mech ?? -1;
  if (me < 0 || (isHost && me !== 0)) throw netError(NET_ARENA_ERROR.mode);
  return { match, me, isHost, names: start.mechs.map((m) => (m.peerId ? m.name : '')), bots: start.mechs.map((m) => m.bot),
    // [C16]; [C87] + portrait id ('' = none: the round results show a silhouette)
    pilots: start.mechs.map((m) => (m.pilot?.name ? { name: m.pilot.name, level: m.pilot.level, portrait: m.pilot.portrait ?? '' } : null)),
    // [C136] mech paint id per mech: a human's choice ('' = sent none: the palette's default), null = a bot (dealt colour)
    paints: start.mechs.map((m) => (m.peerId ? (m.pilot?.paint ?? '') : null)) };
}

// ---------------------------------------------------------------- single player

export class LocalDriver {
  // [C124] brains = false: AI mechs stand where they are (dev view dev/arena.html?mode=steelfront&waves=only: the tank
  // waves alone fight on the lanes, the bots stay in their bunkers)
  constructor({ balance, arenaData, match, seed, brains = true }) {
    this.sim = new ArenaSim({ balance, arena: arenaData, match, rules: ARENA_RULES, seed, createBrain: brains ? createBrain : null });
    this.cmd = createCommand();
    this.acc = 0;
    this.net = false;
  }

  get alpha() { return this.acc / this.sim.dt; }

  /** [C9] the "link" step of the cockpit start: nothing to connect to in single player */
  get linked() { return true; }

  begin(dt) { this.acc += dt; return this.acc; }

  run(fill, onTick, maxTicks = ARENA_SIM.maxTicksPerFrame) {
    const sim = this.sim;
    let ticks = 0;
    while (this.acc >= sim.dt && ticks < maxTicks) {
      fill(this.cmd);
      sim.step(this.cmd);
      onTick();
      this.acc -= sim.dt;
      ticks++;
    }
    if (ticks >= maxTicks) this.acc = 0;
    return this.acc;
  }

  /** Clock back to the present after a pause (the paused time is not simulated) */
  resync() { this.acc = 0; }

  restart(seed) { this.sim.reset(seed); this.acc = 0; }

  dispose() {}
}

// ---------------------------------------------------------------- network host

export class HostDriver {
  /** @param {{ lobby, start, balance, arenaData }} net  @param {object} setup prepareNetMatch result */
  constructor(net, setup) {
    this.cmd = createCommand();
    this.host = new HostSession({
      balance: net.balance, arena: net.arenaData, match: setup.match, rules: ARENA_RULES, createBrain,
      seed: net.start.seed, mechs: net.start.mechs, channel: net.lobby.channel, selfId: net.lobby.selfId,
      localCommand: (cmd) => { copyCommand(this.cmd, cmd); }, round: net.start.round,
    });
    this.sim = this.host.sim;
    this.acc = 0;
    this.net = true;
    this.isHost = true;
    this.lost = false;   // the host never loses the host
    this.names = setup.names;
    this.runs = 0;
    this.netHooks = net;
    net.onDriver?.(this);   // [C7d] the network screen shows linkNotice() over the arena
  }

  get alpha() { return this.acc / this.sim.dt; }

  /** [C9] the host is the link: its session exists as soon as the driver does (the players joined in the lobby) */
  get linked() { return true; }

  begin(dt) {
    this.host.advance(dt);
    this.acc += dt;
    return this.acc;
  }

  run(fill, onTick, maxTicks = ARENA_SIM.maxTicksPerFrame) {
    const dt = this.sim.dt;
    this.runs++;
    let ticks = 0;
    while (this.acc >= dt && ticks < maxTicks) {
      fill(this.cmd);
      this.host.step();      // also sends the snapshots; runs on after the round is decided (clients see the end)
      onTick();
      this.acc -= dt;
      ticks++;
    }
    if (ticks >= maxTicks) this.acc = 0;
    return this.acc;
  }

  resync() {}   // a network match never stops: nothing to catch up

  /** Next round with the same slots (clients follow the round number in the snapshots) */
  restart() { this.host.restart(randomSeed()); this.acc = 0; }

  stats() { return this.host.stats(); }

  /** [C7d] Message over the arena: players whose mechs the AI drives (link lost / left); null = nothing to show */
  linkNotice() {
    const lines = hostLinkNotices(this.host, this.names);
    return lines.length ? { lines, back: false } : null;
  }

  dispose() { this.netHooks.onDriverGone?.(this); this.host.dispose(); }
}

// ---------------------------------------------------------------- network client

export class ClientDriver {
  /**
   * @param {{ lobby, start, balance, arenaData }} net  @param {object} setup prepareNetMatch result
   * @param {() => void} onHostLost
   */
  constructor(net, setup, onHostLost) {
    this.mirror = new NetMirror({ balance: net.balance, arena: net.arenaData, match: setup.match, rules: ARENA_RULES,
      me: setup.me, seed: net.start.seed });   // [C45] the host's seed: spawn zones as on the host (later rounds: snapshots)
    this.sim = this.mirror.sim;
    this.fill = null;
    this.client = new ClientSession({
      channel: net.lobby.channel, hostId: net.start.hostId, hz: this.sim.hz, round: net.start.round,
      commandSource: (cmd, tick) => {
        this.fill?.(cmd);   // only called inside run(), where fill is set
        this.mirror.predict(cmd, tick);
      },
      onHostLost,
    });
    this.dt = 0;
    this.newRound = false;
    this.net = true;
    this.isHost = false;
    this.me = setup.me;
    this.onHostLost = onHostLost;
    this.watch = new ClientLinkWatch();   // [C7d] no snapshots / own mech driven by the host's AI -> message, then end
    this.problem = LINK.OK;               // the last link problem (the message after FAILED names it)
    this.runs = 0;
    this.netHooks = net;
    net.onDriver?.(this);
  }

  get lost() { return this.client.hostLost; }

  get alpha() { return this.mirror.alpha; }

  /** [C9] the "link" step of the cockpit start: the first snapshot of the host has been accepted */
  get linked() { return this.client.started; }

  begin(dt) {
    this.dt = dt;
    return this.client.acc + dt;
  }

  /** The session sends this frame's commands (fill per tick), then the mirror takes the network state */
  run(fill, onTick) {
    const before = this.client.cmdTick;
    this.runs++;          // [C7d] the network screen hides a waiting message once the arena stops running the driver
    this.fill = fill;
    this.client.update(this.dt);
    this.fill = null;
    if (this.mirror.update(this.client, this.dt)) this.newRound = true;
    this.#watchLink();
    // onTick once per command tick of this frame (sounds count ticks, e.g. footsteps); the events drained into
    // sim.events this frame go with the first call
    let ticks = this.client.cmdTick - before;
    if (ticks < 0 || ticks > ARENA_SIM.maxTicksPerFrame) ticks = 1;
    if (ticks === 0 && this.sim.events.count > 0) ticks = 1;
    for (let i = 0; i < ticks; i++) {
      if (i > 0) this.sim.events.clear();
      onTick();
    }
    return this.client.acc;
  }

  /** [C7d] Link watch after the frame's network update; FAILED once = the match ends (onHostLost(key)) */
  #watchLink() {
    const w = this.watch;
    if (w.state === LINK.FAILED) return;
    if (this.newRound) w.reset();
    const st = w.update(this.dt, this.client, this.me);
    if (st !== LINK.OK && st !== LINK.FAILED) this.problem = st;
    if (st === LINK.FAILED) this.onHostLost?.(w.failKey);   // Arena: endMatch (key: see docs/notes/c7-net.md C7d)
  }

  /** [C7d] The player leaves from the link message (Back): the match ends like a lost link */
  giveUp() {
    this.watch.giveUp();
    this.#watchLink();
  }

  /**
   * [C7d] Message over the arena: { lines: [{ key, params }], back } while the link fails (with the countdown), the
   * reason after the match ended through it; null = link fine
   */
  linkNotice() {
    const w = this.watch;
    if (w.state === LINK.OK || this.client.hostLost) return null;   // host gone: the arena's own card says it
    const head = { waiting: LINK_TEXT.waiting, lost: LINK_TEXT.lost, inputs: LINK_TEXT.inputs };
    const reason = { key: head[w.state === LINK.FAILED ? this.problem : w.state] ?? LINK_TEXT.lost, params: {} };
    const hint = { key: LINK_TEXT.blocked, params: {} };
    if (w.state === LINK.FAILED) return { lines: [reason, hint, { key: LINK_TEXT.failed, params: {} }], back: false };
    return { lines: [reason, hint, { key: LINK_TEXT.retry, params: { s: w.secondsLeft } }], back: true };
  }

  /** true once after the host started a new round (the arena resets its view / HUD / controller) */
  takeNewRound() {
    const r = this.newRound;
    this.newRound = false;
    return r;
  }

  resync() {}

  restart() {}   // only the host starts rounds

  stats() { return { ...this.client.stats(), prediction: this.mirror.predictionStats() }; }

  dispose() { this.netHooks.onDriverGone?.(this); this.client.dispose(); }
}
