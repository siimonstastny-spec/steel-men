// STEEL MEN: Crew - announcer (block C59): voice alerts with the RTS voices ("Armor critical", "Shield down", "Victory" ...)
// and the alert strips / status marks of the HUD (src/view/HudAlerts.js shows them). Pattern: the RTS src/audio/Announcer.js
// (queue, classes, cooldown, earcon -> voice, effects ducking), copied and changed - Crew's own code from here on.
//
// Two parts:
//   AlertRules - which alerts a simulation tick gives for the OWN mech (sim.playerIndex) and for the round: reads sim.events
//                and the sim state, never writes. Pure (no DOM / audio / clock): dev/announcer-test.js drives it with fake sims.
//   Announcer  - cooldown per id, a queue (one announcement at a time, higher class first), earcon + radio voice through
//                ArenaAudio, the visual callback. Real time (UI only): performance.now / setTimeout - never in src/sim.
//
//   const announcer = new Announcer({ audio, onShow: (id, cls, banner) => hud.alerts.show(id, cls, banner) });
//   ...each tick, after audio.onTick(sim):   announcer.onTick(sim);
//   announcer.announce('playerLeft');         // alerts from outside the simulation (network lobby)
//   announcer.status / announcer.lockLevel    // permanent marks for the HUD (ALERT_STATUS bits, 0 / 1 locking / 2 locked)
//   announcer.reset();                         // new round: queue, cooldowns and rule state forgotten
//   announcer.dispose();
//   previewAnnouncerVoice('male');             // Settings screen: a sample line in that voice (on ArenaAudio.active)
//
// Data: data/announcements.json (classes, thresholds, announcements). Voice files: ANNOUNCER.voicePaths by the line's src,
// only the chosen voice is loaded (when the announcer starts and when the voice setting changes).
import { ANNOUNCER, AUDIO_ROOT_URL } from '../config.js';
import { EV } from '../sim/events.js';
import { RESULT } from '../sim/match.js';
import { PHASE } from '../sim/ArenaSim.js';
import { DEFENSE_PHASE } from '../sim/defense.js';
import { ArenaAudio } from './ArenaAudio.js';
import { shieldReadout } from '../view/cockpit/hudValues.js';   // [C83] the total shield every HUD shows

const MS_PER_SEC = 1000;

/** Permanent status bits of the own mech (HudAlerts marks); 0 while dead / spectating */
export const ALERT_STATUS = Object.freeze({ SHIELD_DOWN: 1, ARM_LEFT: 2, ARM_RIGHT: 4, ARMOR_CRITICAL: 8, LOCKED_ON: 16 });

/** File URL of a voice line ('' when the voice is off or unknown) */
export function voiceUrl(src, id, voice) {
  const pattern = ANNOUNCER.voicePaths[src];
  if (!pattern || !ANNOUNCER.voices.includes(voice)) return '';
  return new URL(pattern.replace('{voice}', voice).replace('{id}', id), AUDIO_ROOT_URL).href;
}

// ---------------------------------------------------------------------------------------------------------------------

export class AlertRules {
  /** @param {{ thresholds: object }} data  data/announcements.json */
  constructor(data) {
    this.th = data.thresholds;
    this.status = 0;
    this.lockLevel = 0;            // 0 nobody, 1 an enemy is locking me, 2 an enemy has locked me
    this.lockers = new Int8Array(0);   // lock level per mech index on the own mech
    this.live = false;             // the player sees the arena (Announcer.setLive); reset() keeps it
    // [C83] total shield of the own mech (reactor + part + own area shield, hudValues.shieldReadout): reused, no allocation
    this.shieldOut = { value: 0, max: 0 };
    this.reset();
  }

  /** New round: everything may be announced again */
  reset() {
    this.started = false;          // roundStart said
    this.lastEnemyDone = false;
    this.timeWarnDone = false;
    this.firstLeft = -1;           // time left when first seen (the warning only when the limit is longer than it)
    this.coreCritDone = false;
    this.waveWarnFor = -1;         // Defense: wave number whose "approaching" was said
    this.armCrit = true;           // armed (hysteresis: re-armed when the armour climbs back / on a respawn)
    this.armDmg = true;
    this.legs = true;
    this.legLost = false;          // a leg was destroyed this life: legsDamaged is not re-armed until a respawn / new round
    this.shieldWasDown = false;
    this.status = 0;
    this.lockLevel = 0;
    this.lockers.fill(0);
  }

  /**
   * Alerts of one simulation tick (call right after the step, sim.events = that tick).
   * @param {object} sim                ArenaSim (or the network client's mirror)
   * @param {(id: string) => void} say  called once per alert, in order
   */
  onTick(sim, say) {
    const me = sim.playerIndex;
    const p = sim.player;
    if (this.lockers.length !== sim.mechs.length) this.lockers = new Int8Array(sim.mechs.length);   // once per match
    // roundStart only once the player sees the arena (setLive: the shutter opened; a network match ticks before that)
    if (this.live && !this.started && sim.phase === PHASE.PLAYING) { this.started = true; say('roundStart'); }

    const ev = sim.events;
    for (let i = 0; i < ev.count; i++) this.#onEvent(ev.list[i], sim, me, p, say);

    const th = this.th;
    if (p.alive) {
      // armour: critical / damaged once, again only after it climbed back by armorRearm (repairs) or a respawn (full HP)
      const share = p.maxHp > 0 ? p.hp / p.maxHp : 1;
      if (share <= th.armorCritical) {
        if (this.armCrit) { this.armCrit = false; this.armDmg = false; say('armorCritical'); }
      } else if (share <= th.armorDamaged) {
        if (this.armDmg) { this.armDmg = false; say('armorDamaged'); }
      }
      if (share > th.armorCritical + th.armorRearm) this.armCrit = true;
      if (share > th.armorDamaged + th.armorRearm) this.armDmg = true;
      // shield back over the threshold after it went down ([C83] the total shield: reactor + part + own area shield)
      const so = shieldReadout(p, this.shieldOut);
      if (this.shieldWasDown && so.max > 0 && so.value >= th.shieldOnline * so.max) {
        this.shieldWasDown = false;
        say('shieldOnline');
      }
      // legs: share of the leg parts' HP
      const legs = legShare(p);
      if (legs <= th.legsDamaged) { if (this.legs) { this.legs = false; say('legsDamaged'); } }
      else if (!this.legLost && legs > th.legsDamaged + th.armorRearm) this.legs = true;
    }

    // round alerts (everyone, spectators too)
    if (sim.phase === PHASE.PLAYING) {
      if (!this.lastEnemyDone && !sim.match.coop && sim.enemiesTotal() > 1 && sim.enemiesAlive() === 1) {
        this.lastEnemyDone = true;
        say('lastEnemy');
      }
      const left = sim.timeLeft();
      if (left >= 0) {
        if (this.firstLeft < 0) this.firstLeft = left;
        if (!this.timeWarnDone && left > 0 && left <= th.timeWarningSec && this.firstLeft > th.timeWarningSec) {
          this.timeWarnDone = true;
          say('timeWarning');
        }
      }
      const d = sim.defense;
      if (d && d.phase === DEFENSE_PHASE.BREAK && d.timer > 0 && d.timer <= th.waveApproachingSec && this.waveWarnFor !== d.wave) {
        this.waveWarnFor = d.wave;
        // [C134] Monster Hunter: "Monster approaching." (no number - user 2026-12-15); Defense: "Wave approaching."
        say(sim.match?.hunter === true ? 'monsterApproaching' : 'waveApproaching');
      }
      const core = sim.core;
      if (core && core.alive && !this.coreCritDone && core.maxHp > 0 && core.hp / core.maxHp <= th.coreCritical) {
        this.coreCritDone = true;
        say('coreCritical');
      }
    }
    this.#updateStatus(p);
  }

  #onEvent(e, sim, me, p, say) {
    switch (e.type) {
      // [C83] "shield down" = the TOTAL shield is gone: whichever layer empties last (reactor SHIELD_DOWN, part shield
      // PART_SHIELD_DOWN, own area shield AREA_SHIELD_DOWN a = bearer); a layer down while another holds says nothing
      case EV.SHIELD_DOWN:
      case EV.PART_SHIELD_DOWN:
        if (e.b === me) this.#shieldLayerDown(p, say);
        break;
      case EV.AREA_SHIELD_DOWN:
        if (e.a === me) this.#shieldLayerDown(p, say);
        break;
      case EV.PART_DESTROYED: {
        if (e.a !== me || !p.alive) break;
        const part = p.def.parts[e.b];
        if (part?.role === 'arm') say(part.cx < 0 ? 'armLostLeft' : 'armLostRight');   // cx < 0 = left of the torso
        else if (part?.role === 'leg') {
          this.legLost = true;
          if (this.legs) { this.legs = false; say('legsDamaged'); }
        }
        break;
      }
      case EV.ARM_SHIELD_BROKEN: if (e.b === me && p.alive) say('armShieldBroken'); break;
      case EV.OVERHEAT: if (e.b === me && p.alive) say('heatCritical'); break;
      case EV.ENERGY_OVERLOAD: if (e.b === me && p.alive) say('energyOverload'); break;
      case EV.LOCK_START:
        if (e.a === me && e.b !== me && e.b >= 0 && e.b < this.lockers.length) {
          this.lockers[e.b] = 1;
          if (p.alive) say('lockWarning');
        }
        break;
      case EV.LOCK_ACQUIRED:
        if (e.a === me && e.b !== me && e.b >= 0 && e.b < this.lockers.length) {
          this.lockers[e.b] = 2;
          if (p.alive) say('missileLock');
        }
        break;
      case EV.LOCK_LOST:
        if (e.a === me && e.b >= 0 && e.b < this.lockers.length) this.lockers[e.b] = 0;
        break;
      case EV.MECH_DESTROYED: {
        if (e.a >= 0 && e.a < this.lockers.length) this.lockers[e.a] = 0;   // a destroyed locker locks nothing
        if (e.a === me) { this.lockers.fill(0); this.shieldWasDown = false; say('mechDestroyed'); break; }
        const m = sim.mechs[e.a];
        if (!m) break;
        if (m.team === p.team) say('allyDown');   // team / co-op allies (free for all: every mech is its own team)
        else if (e.d === me && p.alive) say('enemyDestroyed');
        break;
      }
      case EV.MECH_RESPAWN:
        if (e.a === me) {
          this.armCrit = true; this.armDmg = true; this.legs = true; this.legLost = false; this.shieldWasDown = false;
          say('systemsOnline');
        }
        break;
      case EV.ROUND_END: {
        const mission = sim.match.goalKills > 0 || !!sim.match.campaign;   // [C92] campaign missions too
        if (e.a === RESULT.WIN) say(mission ? 'missionComplete' : 'victory');
        else if (e.a === RESULT.LOSE) say(mission ? 'missionFailed' : 'defeat');
        else say('draw');   // no draw result in the simulation yet (RESULT.NONE): kept for a future one
        break;
      }
      // [C134] Monster Hunter: "Monster down." (its own line; Defense keeps "Wave cleared.")
      case EV.WAVE_CLEARED: say(sim.match?.hunter === true ? 'monsterDown' : 'waveCleared'); break;
      case EV.BOSS_SPAWN: say('bossIncoming'); break;
      case EV.PORTAL_OPEN: say('portalOpened'); break;
      case EV.CORE_HIT: say('coreUnderAttack'); break;   // the cooldown keeps it rare
      default: break;
    }
  }

  /** [C83] A shield layer of the own mech emptied: shieldDown once the total shield (shieldReadout) is gone */
  #shieldLayerDown(p, say) {
    if (!p.alive || this.shieldWasDown) return;
    if (shieldReadout(p, this.shieldOut).value > 0) return;
    this.shieldWasDown = true;
    say('shieldDown');
  }

  #updateStatus(p) {
    let lock = 0;
    for (let i = 0; i < this.lockers.length; i++) if (this.lockers[i] > lock) lock = this.lockers[i];
    if (!p.alive) { this.status = 0; this.lockLevel = 0; return; }
    let s = 0;
    const so = shieldReadout(p, this.shieldOut);   // [C83] total shield (reactor + part + own area)
    if (so.max > 0 && (this.shieldWasDown || so.value <= 0)) s |= ALERT_STATUS.SHIELD_DOWN;
    const parts = p.def.parts;
    for (let i = 0; i < parts.length; i++) {
      if (parts[i].role !== 'arm' || p.partHp[i] > 0) continue;
      s |= parts[i].cx < 0 ? ALERT_STATUS.ARM_LEFT : ALERT_STATUS.ARM_RIGHT;
    }
    if (p.maxHp > 0 && p.hp / p.maxHp <= this.th.armorCritical) s |= ALERT_STATUS.ARMOR_CRITICAL;
    if (lock > 0) s |= ALERT_STATUS.LOCKED_ON;
    this.status = s;
    this.lockLevel = lock;
  }
}

/** Share (0..1) of the leg parts' HP left; 1 for a mech without legs */
function legShare(p) {
  const legs = p.def.legParts;
  if (!legs || legs.length === 0) return 1;
  let hp = 0, max = 0;
  for (let k = 0; k < legs.length; k++) {
    const i = legs[k];
    hp += Math.max(0, p.partHp[i]);
    max += p.def.parts[i].hp;
  }
  return max > 0 ? hp / max : 1;
}

// ---------------------------------------------------------------------------------------------------------------------

/** One waiting announcement (pooled) */
class Entry {
  constructor() { this.id = null; this.def = null; this.rank = 0; }
}

const defaultNow = () => performance.now();

export class Announcer {
  #audio; #data = null; #rules = null; #onShow; #now; #schedule; #cancel;
  #queue = [];
  #queued = 0;
  #currentId = null;
  #timer = null;
  #lastUse = new Map();          // id -> ms the id was last accepted
  #voiceLoaded = null;           // voice whose files were requested
  #disposed = false;
  #live = false;                 // setLive (kept for rules created after the data loads)
  #ready;

  /**
   * @param {{ audio?: ArenaAudio|null, data?: object|null, onShow?: (id: string, cls: string, banner: boolean) => void,
   *           now?: () => number, schedule?: (fn: () => void, ms: number) => any, cancel?: (handle: any) => void }} [o]
   *   data = data/announcements.json already loaded (tests); otherwise it is fetched. now / schedule / cancel = clock and
   *   timer (tests pass fakes; defaults performance.now / setTimeout / clearTimeout).
   */
  constructor({ audio = null, data = null, onShow = null, now = defaultNow, schedule = null, cancel = null } = {}) {
    this.#audio = audio;
    this.#onShow = onShow;
    this.#now = now;
    this.#schedule = schedule ?? ((fn, ms) => setTimeout(fn, ms));
    this.#cancel = cancel ?? ((h) => clearTimeout(h));
    for (let i = 0; i < ANNOUNCER.maxQueue; i++) this.#queue.push(new Entry());
    this.say = (id) => { this.announce(id); };   // bound once (the rules call it, no closure per tick)
    this.onTimer = () => { this.#timer = null; this.#currentId = null; this.#next(); };
    this.#ready = data ? Promise.resolve(this.#init(data)) : this.#load();
  }

  /** Resolves when the data is loaded (the game need not wait: nothing is announced before) */
  get ready() { return this.#ready; }
  get isReady() { return this.#rules !== null; }
  get rules() { return this.#rules; }
  /** ALERT_STATUS bits of the own mech (HUD marks) */
  get status() { return this.#rules ? this.#rules.status : 0; }
  /** 0 / 1 an enemy is locking the own mech / 2 locked */
  get lockLevel() { return this.#rules ? this.#rules.lockLevel : 0; }
  /** Debug / tests: { current, queued: [ids] } */
  get state() {
    const ids = [];
    for (let i = 0; i < this.#queued; i++) ids.push(this.#queue[i].id);
    return { current: this.#currentId, queued: ids };
  }

  async #load() {
    try {
      const r = await fetch(new URL(ANNOUNCER.dataPath, AUDIO_ROOT_URL));
      if (!r.ok) throw new Error(`${ANNOUNCER.dataPath}: HTTP ${r.status}`);
      const data = await r.json();
      if (!this.#disposed) this.#init(data);
    } catch (err) {
      console.warn('[announcer] not available:', err);
    }
  }

  #init(data) {
    this.#data = data;
    this.#rules = new AlertRules(data);
    this.#rules.live = this.#live;
    this.#preloadVoice();
  }

  /**
   * The player sees the arena (Arena: on after the cockpit boot / shutter, off on a new round). Until then roundStart
   * waits, so a network match that ticks during the boot does not say "Engage." behind the shutter.
   */
  setLive(on) {
    this.#live = on === true;
    if (this.#rules) this.#rules.live = this.#live;
  }

  /** Alerts of one simulation tick: call right after audio.onTick(sim) (sim.events holds that tick only) */
  onTick(sim) {
    if (!this.#rules || this.#disposed) return;
    if (this.#audio && this.#audio.voice !== this.#voiceLoaded) this.#preloadVoice();   // the setting changed
    this.#rules.onTick(sim, this.say);
  }

  /**
   * Announces `id` (data/announcements.json). Shows it at once (onShow) unless the same id is playing / waiting or on its
   * cooldown; the sound is queued when audio runs. Never throws.
   * @returns {boolean} true = shown / queued / merged into the same waiting or playing one
   */
  announce(id) {
    try {
      const def = this.#data?.announcements?.[id];
      if (!def || this.#disposed) return false;
      if (this.#currentId === id) return true;
      for (let i = 0; i < this.#queued; i++) if (this.#queue[i].id === id) return true;
      const now = this.#now();
      const last = this.#lastUse.get(id);
      if (last !== undefined && now - last < (def.cooldownMs ?? 0)) return false;
      this.#lastUse.set(id, now);
      this.#onShow?.(id, def.class, def.banner === true);
      const audio = this.#audio;
      if (!audio || !audio.alertsRunning) return true;   // locked / paused: visual only, nothing queued for later
      if (this.#enqueue(id, def, this.#classOf(def)?.rank ?? 0) && this.#currentId === null) this.#next();
      return true;
    } catch (err) {
      console.warn('[announcer] announce failed', id, err);
      return false;
    }
  }

  /** New round: the queue, cooldowns and rule state are dropped (a playing voice finishes) */
  reset() {
    if (this.#timer !== null) { this.#cancel(this.#timer); this.#timer = null; }
    for (let i = 0; i < this.#queue.length; i++) { this.#queue[i].id = null; this.#queue[i].def = null; }
    this.#queued = 0;
    this.#currentId = null;
    this.#lastUse.clear();
    this.#rules?.reset();
  }

  dispose() {
    this.reset();
    this.#disposed = true;
    this.#onShow = null;
    this.#audio = null;
  }

  #classOf(def) {
    const classes = this.#data.classes;
    return classes[def.class] ?? classes.info ?? null;
  }

  /** Requests the chosen voice's files (decoded once, shared); nothing for 'off' */
  #preloadVoice() {
    const audio = this.#audio;
    if (!audio || !this.#data) return;
    const voice = audio.voice;
    this.#voiceLoaded = voice;
    if (!ANNOUNCER.voices.includes(voice)) return;
    for (const [id, def] of Object.entries(this.#data.announcements)) {
      const url = voiceUrl(def.src, def.voice ?? id, voice);
      if (url) audio.loadVoice(url);
    }
  }

  /** Sorted insert (rank desc, FIFO among equal ranks); a full queue drops its lowest entry if the new one ranks higher */
  #enqueue(id, def, rank) {
    const q = this.#queue;
    const max = q.length;
    if (!max) return false;
    if (this.#queued === max) {
      if (q[max - 1].rank >= rank) return false;
      this.#queued--;
    }
    const entry = q[this.#queued];   // spare object at the end
    let i = this.#queued;
    while (i > 0 && q[i - 1].rank < rank) { q[i] = q[i - 1]; i--; }
    q[i] = entry;
    entry.id = id; entry.def = def; entry.rank = rank;
    this.#queued++;
    return true;
  }

  #next() {
    if (this.#queued === 0 || this.#disposed) { this.#currentId = null; return; }
    const q = this.#queue;
    const first = q[0];
    const id = first.id, def = first.def;
    for (let i = 1; i < this.#queued; i++) q[i - 1] = q[i];
    q[this.#queued - 1] = first;
    first.id = null; first.def = null;
    this.#queued--;
    this.#currentId = id;
    const A = ANNOUNCER;
    const audio = this.#audio;
    let total = 0;
    if (audio && audio.alertsRunning) {
      const cls = this.#classOf(def);
      const earconId = def.earcon !== undefined ? def.earcon : cls?.earcon;
      const earcon = earconId || null;   // '' = none (C5 already plays its own cue)
      const url = voiceUrl(def.src, def.voice ?? id, audio.voice);
      if (cls?.earconWithVoice === false && url) {
        total = audio.playVoice(url, 0);
        if (!(total > 0) && earcon) total = audio.playAlert(earcon);   // voice not decoded yet: the earcon instead
      } else {
        const earconSec = earcon ? audio.playAlert(earcon) : 0;
        total = earconSec;
        if (url) total = Math.max(total, audio.playVoice(url, earconSec > 0 ? earconSec + A.voiceGapSec : 0));
      }
      if (total > 0) audio.duckEffects(def.duckGain ?? cls?.duckGain ?? A.duckGain, audio.alertTime + total);
    }
    this.#timer = this.#schedule(this.onTimer, (Math.max(total, A.minDurationSec) + A.gapSec) * MS_PER_SEC);
  }
}

/**
 * Settings screen: plays the preview line (ANNOUNCER.preview) in `voice` on the live ArenaAudio ('off' = the earcon
 * ANNOUNCER.previewEarcon), over the paused arena too. Silent when no ArenaAudio exists yet (main.js makes it at the first
 * Play). Call inside the change event (a user gesture).
 * @returns {boolean} something was asked to play
 */
export function previewAnnouncerVoice(voice) {
  const audio = ArenaAudio.active;
  if (!audio) return false;
  audio.previewVoice(voiceUrl(ANNOUNCER.preview.src, ANNOUNCER.preview.id, voice));   // '' (off) = the earcon
  return true;
}
