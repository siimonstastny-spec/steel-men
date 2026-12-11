// STEEL MEN: Crew - checks of block C59 (announcer, HUD alerts) without the Web Audio API: AlertRules on fake simulations
// (event / state -> alert ids for the own mech, armour hysteresis, locks, spectator, round alerts), the Announcer queue with a
// fake ArenaAudio and a fake clock / timer (priority, merging, cooldown, full queue, voice off, earcon -> voice, ducking),
// the data (classes, earcons, Crew lines), every voice WAV for both voices, i18n cs / en, and a HudAlerts smoke test.
// Open dev/announcer-test.html through the local server (port 8090). Last line: ALL OK.
import { ANNOUNCER, ANNOUNCER_VOICES, AUDIO_DEFAULTS, HUD_ALERTS } from '../src/config.js';
import { AlertRules, Announcer, ALERT_STATUS, voiceUrl } from '../src/audio/Announcer.js';
import { HudAlerts } from '../src/view/HudAlerts.js';
import { EventBuffer, EV } from '../src/sim/events.js';
import { RESULT } from '../src/sim/match.js';
import { PHASE } from '../src/sim/ArenaSim.js';
import { DEFENSE_PHASE } from '../src/sim/defense.js';
import cs from '../src/i18n/cs.js';
import en from '../src/i18n/en.js';

const out = document.getElementById('out');
const lines = [];
let failures = 0;
const log = (s) => { lines.push(s); out.innerHTML = lines.join('\n'); };
const check = (ok, label, detail = '') => {
  if (!ok) failures++;
  log(`<span class="${ok ? 'ok' : 'bad'}">${ok ? 'OK  ' : 'FAIL'}</span> ${label}${detail ? ` - ${detail}` : ''}`);
};
const info = (s) => log(`<span class="info">INFO</span> ${s}`);
const section = (title) => log(`\n<b>${title}</b>`);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const loadJson = async (path) => (await fetch(new URL(path, new URL('../', import.meta.url)))).json();

// ---- fake simulation ----------------------------------------------------------------------------------------------------
const PARTS = [
  { id: 'leftLeg', role: 'leg', cx: -0.6, hp: 100 }, { id: 'rightLeg', role: 'leg', cx: 0.6, hp: 100 },
  { id: 'torso', role: 'core', cx: 0, hp: 200 }, { id: 'leftArm', role: 'arm', cx: -1.4, hp: 80 }, { id: 'rightArm', role: 'arm', cx: 1.4, hp: 80 },
];
const DEF = { parts: PARTS, legParts: [0, 1] };
const MAX_HP = PARTS.reduce((s, p) => s + p.hp, 0);

function makeSim({ teams = [0, 1], coop = false, goalKills = 0, limit = -1, defense = null, core = null } = {}) {
  const mechs = teams.map((team) => ({
    team, alive: true, hp: MAX_HP, maxHp: MAX_HP, shield: 50, shieldMax: 50, partHp: PARTS.map((p) => p.hp), def: DEF,
  }));
  return {
    mechs, playerIndex: 0, events: new EventBuffer(32), phase: PHASE.PLAYING, match: { coop, goalKills }, left: limit,
    defense, core,
    get player() { return this.mechs[this.playerIndex]; },
    timeLeft() { return this.left; },
    enemiesAlive() { return this.mechs.filter((m) => m.alive && m.team !== this.player.team).length; },
    enemiesTotal() { return this.mechs.filter((m) => m.team !== this.player.team).length; },
  };
}

/** One tick: push events (fn), run the rules, return the alert ids */
function tick(sim, rules, fn = null) {
  sim.events.clear();
  fn?.(sim.events);
  const ids = [];
  rules.onTick(sim, (id) => ids.push(id));
  return ids;
}
const push = (type, a = 0, b = 0, c = 0, d = -1) => (ev) => { const e = ev.push(type, a, b, c); e.d = d; };
const setHp = (sim, share) => { sim.player.hp = sim.player.maxHp * share; };
/** Rules of a player who already sees the arena (Arena: announcer.setLive(true) in onBooted) */
const liveRules = (data) => { const r = new AlertRules(data); r.live = true; return r; };

// ---- fake audio + clock -------------------------------------------------------------------------------------------------
function fakeAudio() {
  return {
    voice: 'female', alertsRunning: true, alertTime: 10, played: [], ducks: [], loads: [], decoded: true,
    loadVoice(url) { this.loads.push(url); return Promise.resolve(null); },
    hasVoice() { return this.decoded; },
    playAlert(id) { this.played.push(`E:${id}`); return 0.5; },
    playVoice(url, delay) {   // decoded false = the file is not loaded yet (ArenaAudio returns 0)
      this.played.push(`V:${url.split('/').slice(-2).join('/')}@${delay.toFixed(2)}`);
      return this.voice === 'off' || !this.decoded ? 0 : delay + 1;
    },
    duckEffects(gain, until) { this.ducks.push([gain, until]); },
  };
}
function fakeClock() {
  const c = { t: 0, jobs: [] };
  c.now = () => c.t;
  c.schedule = (fn, ms) => { const job = { fn, at: c.t + ms }; c.jobs.push(job); return job; };
  c.cancel = (job) => { c.jobs = c.jobs.filter((j) => j !== job); };
  c.advance = (ms) => {
    const end = c.t + ms;
    for (;;) {
      c.jobs.sort((a, b) => a.at - b.at);
      const j = c.jobs[0];
      if (!j || j.at > end) break;
      c.jobs.shift();
      c.t = j.at;
      j.fn();
    }
    c.t = end;
  };
  return c;
}

async function run() {
  const data = await loadJson('data/announcements.json');
  const sounds = await loadJson('data/sounds.json');
  const voiceLines = await loadJson('tools/crew-voice-lines.json');
  const ids = Object.keys(data.announcements);
  info(`${ids.length} announcements`);

  // ---- data ----
  section('Data');
  for (const id of ids) {
    const a = data.announcements[id];
    const cls = data.classes[a.class];
    const earcon = a.earcon !== undefined ? a.earcon : cls?.earcon;
    const problems = [];
    if (!cls) problems.push(`class ${a.class}`);
    if (earcon && !sounds.sounds[earcon]) problems.push(`earcon ${earcon} not in data/sounds.json`);
    if (!ANNOUNCER.voicePaths[a.src]) problems.push(`src ${a.src}`);
    if (a.src === 'crew' && !voiceLines.lines[a.voice ?? id]) problems.push('no line in tools/crew-voice-lines.json');
    if (problems.length) check(false, `announcement ${id}`, problems.join(', '));
  }
  check(true, 'every announcement: class, earcon, source, Crew line (failures listed above)');
  check(Object.values(data.classes).every((c) => c.earconWithVoice === false), 'earcon only without a voice (as the RTS): earconWithVoice false');
  for (const id of Object.keys(voiceLines.lines)) check(ids.some((k) => (data.announcements[k].voice ?? k) === id && data.announcements[k].src === 'crew'), `Crew line ${id} is used`);
  check(same(voiceLines.voices, { female: 3, male: 16 }), 'Kokoro speakers 3 / 16 (as the RTS)', JSON.stringify(voiceLines.voices));
  check(same(ANNOUNCER.voices, ['female', 'male']) && ANNOUNCER_VOICES.includes('off'), 'voice options female / male / off');
  check(AUDIO_DEFAULTS.voice === 'female' && AUDIO_DEFAULTS.alerts === 0.9, 'defaults: female voice, alerts 0.9 (as the RTS)');
  for (const [cls, def] of Object.entries(data.classes)) check(!!sounds.sounds[def.earcon] && sounds.sounds[def.earcon].bus === 'alerts', `class ${cls}: earcon on the alerts bus`);

  // ---- WAV files ----
  section('Voice files (both voices)');
  let missing = 0, files = 0, bytes = 0;
  for (const voice of ANNOUNCER.voices) {
    for (const id of ids) {
      const a = data.announcements[id];
      const url = voiceUrl(a.src, a.voice ?? id, voice);
      const r = await fetch(url, { cache: 'no-store' });
      files++;
      if (!r.ok) { missing++; check(false, `${voice}/${a.voice ?? id}`, `HTTP ${r.status} ${url}`); continue; }
      const buf = await r.arrayBuffer();
      bytes += buf.byteLength;
      const head = new TextDecoder().decode(new Uint8Array(buf, 0, 4));
      if (head !== 'RIFF') check(false, `${voice}/${a.voice ?? id}: not a WAV`);
    }
  }
  check(missing === 0, `${files} voice files present`, `${(bytes / 1048576).toFixed(2)} MB`);
  check(voiceUrl('crew', 'armorCritical', 'off') === '', 'voice off = no file');

  // ---- i18n ----
  section('i18n cs / en');
  const keys = [...ids.map((id) => `alert.${id}`),
    ...ids.filter((id) => data.announcements[id].banner).map((id) => `alert.banner.${id}`),
    'alert.mark.armor', 'alert.mark.shield', 'alert.mark.armLeft', 'alert.mark.armRight', 'alert.mark.lock',
    'settings.audio.alerts', 'settings.audio.voice', 'settings.audio.voiceNote', 'settings.audio.alertStrips', 'settings.audio.alertVignette',
    ...ANNOUNCER_VOICES.map((v) => `settings.audio.voice.${v}`)];
  const missCs = keys.filter((k) => typeof cs[k] !== 'string' || !cs[k]);
  const missEn = keys.filter((k) => typeof en[k] !== 'string' || !en[k]);
  check(missCs.length === 0, `cs: ${keys.length} keys`, missCs.join(', '));
  check(missEn.length === 0, `en: ${keys.length} keys`, missEn.join(', '));

  // ---- rules ----
  section('AlertRules: own mech');
  let sim = makeSim();
  let rules = new AlertRules(data);
  check(same(tick(sim, rules), []), 'not live yet (cockpit boot / shutter closed): no roundStart');
  rules.live = true;
  check(same(tick(sim, rules), ['roundStart']), 'live (shutter open), first tick: roundStart');
  check(same(tick(sim, rules), []), 'roundStart only once');
  sim.player.shield = 0;
  check(same(tick(sim, rules, push(EV.SHIELD_DOWN, 0, 0)), ['shieldDown']), 'SHIELD_DOWN own -> shieldDown');
  check((rules.status & ALERT_STATUS.SHIELD_DOWN) !== 0, 'status: shield down mark');
  check(same(tick(sim, rules, push(EV.SHIELD_DOWN, 0, 1)), []), 'SHIELD_DOWN of another mech -> nothing');
  sim.player.shield = 40;   // 80 % >= shieldOnline 60 %
  check(same(tick(sim, rules), ['shieldOnline']), 'shield back over the threshold -> shieldOnline');
  check((rules.status & ALERT_STATUS.SHIELD_DOWN) === 0, 'status: shield mark gone');
  sim.player.partHp[3] = 0;
  check(same(tick(sim, rules, push(EV.PART_DESTROYED, 0, 3)), ['armLostLeft']), 'PART_DESTROYED left arm (cx < 0) -> armLostLeft');
  sim.player.partHp[4] = 0;
  check(same(tick(sim, rules, push(EV.PART_DESTROYED, 0, 4)), ['armLostRight']), 'PART_DESTROYED right arm -> armLostRight');
  check((rules.status & (ALERT_STATUS.ARM_LEFT | ALERT_STATUS.ARM_RIGHT)) === (ALERT_STATUS.ARM_LEFT | ALERT_STATUS.ARM_RIGHT), 'status: both arm marks');
  check(same(tick(sim, rules, push(EV.PART_DESTROYED, 1, 3)), []), 'arm of another mech -> nothing');
  check(same(tick(sim, rules, push(EV.OVERHEAT, 0, 0)), ['heatCritical']), 'OVERHEAT own -> heatCritical');
  check(same(tick(sim, rules, push(EV.ARM_SHIELD_BROKEN, 0, 0)), ['armShieldBroken']), 'ARM_SHIELD_BROKEN own -> armShieldBroken');
  check(same(tick(sim, rules, push(EV.ENERGY_OVERLOAD, 1, 0)), ['energyOverload']), 'ENERGY_OVERLOAD own -> energyOverload');

  section('AlertRules: armour hysteresis, legs, respawn');
  sim = makeSim(); rules = liveRules(data); tick(sim, rules);
  setHp(sim, 0.45); check(same(tick(sim, rules), ['armorDamaged']), '45 % -> armorDamaged');
  check(same(tick(sim, rules), []), 'still 45 % -> nothing');
  setHp(sim, 0.2); check(same(tick(sim, rules), ['armorCritical']), '20 % -> armorCritical');
  check((rules.status & ALERT_STATUS.ARMOR_CRITICAL) !== 0, 'status: armour critical mark');
  setHp(sim, 0.3); check(same(tick(sim, rules), []), '30 % (repair below the re-arm margin) -> nothing');
  setHp(sim, 0.2); check(same(tick(sim, rules), []), 'back to 20 % without re-arming -> nothing');
  setHp(sim, 0.4); check(same(tick(sim, rules), []), '40 % (> 25 + 10 %): critical re-armed, damaged not (needs > 60 %)');
  setHp(sim, 0.2); check(same(tick(sim, rules), ['armorCritical']), '20 % again -> armorCritical');
  sim.player.partHp[0] = 20; sim.player.partHp[1] = 20;
  check(same(tick(sim, rules), ['legsDamaged']), 'legs at 20 % -> legsDamaged');
  sim.player.partHp[0] = 0;
  check(same(tick(sim, rules, push(EV.PART_DESTROYED, 0, 0)), []), 'leg destroyed after that -> nothing more');
  sim.player.partHp[0] = 100; sim.player.partHp[1] = 100;
  check(same(tick(sim, rules), []), 'legs repaired after a lost leg: not re-armed');
  sim.player.partHp[0] = 20; sim.player.partHp[1] = 20;
  check(same(tick(sim, rules), []), 'legs low again in the same life -> nothing (once per life)');
  sim.player.alive = false;
  check(same(tick(sim, rules, push(EV.MECH_DESTROYED, 0, 0, 0, 1)), ['mechDestroyed']), 'MECH_DESTROYED own -> mechDestroyed');
  check(rules.status === 0, 'status: no marks while dead');
  sim.player.alive = true; sim.player.hp = MAX_HP; sim.player.partHp = PARTS.map((p) => p.hp);
  check(same(tick(sim, rules, push(EV.MECH_RESPAWN, 0)), ['systemsOnline']), 'MECH_RESPAWN own -> systemsOnline');
  setHp(sim, 0.45); check(same(tick(sim, rules), ['armorDamaged']), 'after the respawn armorDamaged comes again');
  sim.player.partHp[0] = 20; sim.player.partHp[1] = 20;
  check(same(tick(sim, rules), ['legsDamaged']), 'after the respawn legsDamaged comes again');
  sim = makeSim(); rules = liveRules(data); tick(sim, rules);
  sim.player.partHp[0] = 0;
  check(same(tick(sim, rules, push(EV.PART_DESTROYED, 0, 0)), ['legsDamaged']), 'leg destroyed at once -> legsDamaged');
  check(same(tick(sim, rules), []), 'after that (other leg intact, share 50 %) -> nothing more, not re-armed');

  section('AlertRules: locks, kills, allies');
  sim = makeSim({ teams: [0, 1, 0] }); rules = liveRules(data); tick(sim, rules);
  check(same(tick(sim, rules, push(EV.LOCK_START, 0, 1)), ['lockWarning']) && rules.lockLevel === 1, 'LOCK_START on me -> lockWarning, lock level 1');
  check((rules.status & ALERT_STATUS.LOCKED_ON) !== 0, 'status: lock mark');
  check(same(tick(sim, rules, push(EV.LOCK_ACQUIRED, 0, 1)), ['missileLock']) && rules.lockLevel === 2, 'LOCK_ACQUIRED on me -> missileLock, level 2');
  check(same(tick(sim, rules, push(EV.LOCK_LOST, 0, 1)), []) && rules.lockLevel === 0, 'LOCK_LOST -> level 0');
  check(same(tick(sim, rules, push(EV.LOCK_START, 1, 0)), []), 'my own lock on an enemy -> nothing');
  check(same(tick(sim, rules, push(EV.LOCK_START, 0, 1)), ['lockWarning']) && rules.lockLevel === 1, 'a new lock again -> lockWarning (the Announcer cooldown keeps repeats rare), level 1');
  sim.mechs[1].alive = false;
  check(same(tick(sim, rules, push(EV.MECH_DESTROYED, 1, 0, 0, 0)), ['enemyDestroyed']) && rules.lockLevel === 0, 'enemy destroyed by me -> enemyDestroyed, its lock gone');
  sim.mechs[2].alive = false;
  check(same(tick(sim, rules, push(EV.MECH_DESTROYED, 2, 0, 0, 1)), ['allyDown']), 'ally destroyed -> allyDown');
  sim = makeSim({ teams: [0, 1, 2] }); rules = liveRules(data); tick(sim, rules);
  sim.mechs[2].alive = false;
  check(same(tick(sim, rules, push(EV.MECH_DESTROYED, 2, 0, 0, 1)), ['lastEnemy']), 'free for all: another pilot destroyed -> no allyDown, lastEnemy');

  section('AlertRules: spectator / destroyed pilot');
  sim = makeSim(); rules = liveRules(data); tick(sim, rules);
  sim.player.alive = false;
  const quiet = tick(sim, rules, (ev) => {
    push(EV.SHIELD_DOWN, 0, 0)(ev); push(EV.LOCK_START, 0, 1)(ev); push(EV.OVERHEAT, 0, 0)(ev); push(EV.PART_DESTROYED, 0, 3)(ev);
    push(EV.MECH_DESTROYED, 1, 0, 0, 0)(ev);
  });
  setHp(sim, 0.1);
  check(same(quiet, []) && same(tick(sim, rules), []), 'dead player: no personal alerts (shield, lock, heat, arm, kill, armour)', JSON.stringify(quiet));
  check(same(tick(sim, rules, push(EV.WAVE_CLEARED, 1)), ['waveCleared']), 'dead player: round alerts still come');
  check(same(tick(sim, rules, push(EV.ROUND_END, RESULT.LOSE)), ['defeat']), 'ROUND_END lose -> defeat');

  section('AlertRules: round');
  sim = makeSim(); rules = liveRules(data); tick(sim, rules);
  check(same(tick(sim, rules, push(EV.ROUND_END, RESULT.WIN)), ['victory']), 'ROUND_END win -> victory');
  check(same(tick(sim, rules, push(EV.ROUND_END, RESULT.NONE)), ['draw']), 'ROUND_END none -> draw (future)');
  sim = makeSim({ goalKills: 3 }); rules = liveRules(data); tick(sim, rules);
  check(same(tick(sim, rules, push(EV.ROUND_END, RESULT.WIN)), ['missionComplete']), 'mission win -> missionComplete');
  check(same(tick(sim, rules, push(EV.ROUND_END, RESULT.LOSE)), ['missionFailed']), 'mission lose -> missionFailed');
  sim = makeSim({ limit: 120 }); rules = liveRules(data); tick(sim, rules);
  sim.left = 61; check(same(tick(sim, rules), []), 'time left 61 s -> nothing');
  sim.left = 59.5; check(same(tick(sim, rules), ['timeWarning']), 'time left 59.5 s -> timeWarning');
  sim.left = 30; check(same(tick(sim, rules), []), 'timeWarning once');
  sim = makeSim({ limit: 45 }); rules = liveRules(data);
  check(same(tick(sim, rules), ['roundStart']), 'limit shorter than the warning -> no timeWarning');
  const defense = { phase: DEFENSE_PHASE.BREAK, timer: 20, wave: 0 };
  const core = { alive: true, hp: 1000, maxHp: 1000 };
  sim = makeSim({ teams: [0, 0], coop: true, defense, core }); rules = liveRules(data); tick(sim, rules);
  defense.timer = 4.9; check(same(tick(sim, rules), ['waveApproaching']), 'Defense break 4.9 s left -> waveApproaching');
  defense.timer = 3; check(same(tick(sim, rules), []), 'once per break');
  defense.phase = DEFENSE_PHASE.ACTIVE; defense.wave = 1; defense.timer = 0; tick(sim, rules);
  defense.phase = DEFENSE_PHASE.BREAK; defense.timer = 4; check(same(tick(sim, rules, push(EV.WAVE_CLEARED, 1)), ['waveCleared', 'waveApproaching']), 'next break: waveCleared, waveApproaching');
  check(same(tick(sim, rules, push(EV.BOSS_SPAWN, 0, 0, 2)), ['bossIncoming']), 'BOSS_SPAWN -> bossIncoming');
  check(same(tick(sim, rules, push(EV.PORTAL_OPEN, 1, 2, 3)), ['portalOpened']), 'PORTAL_OPEN -> portalOpened');
  check(same(tick(sim, rules, push(EV.CORE_HIT, 900, 0, 50)), ['coreUnderAttack']), 'CORE_HIT -> coreUnderAttack');
  core.hp = 240; check(same(tick(sim, rules), ['coreCritical']), 'building at 24 % -> coreCritical');
  check(same(tick(sim, rules), []), 'coreCritical once');
  sim.mechs[1].alive = false;
  check(same(tick(sim, rules, push(EV.MECH_DESTROYED, 1, 0, 0, -1)), ['allyDown']), 'Defense ally destroyed -> allyDown (no lastEnemy in co-op)');
  defense.phase = DEFENSE_PHASE.ACTIVE; core.hp = core.maxHp; rules.reset();
  check(same(tick(sim, rules), ['roundStart']), 'reset: a new round starts again');

  // ---- announcer ----
  section('Announcer: queue, priority, cooldown');
  const clock = fakeClock();
  const audio = fakeAudio();
  const shown = [];
  const ann = new Announcer({ audio, data, now: clock.now, schedule: clock.schedule, cancel: clock.cancel, onShow: (id, cls, banner) => shown.push(`${id}:${cls}${banner ? ':banner' : ''}`) });
  await ann.ready;
  ann.setLive(true);
  check(ann.isReady && ann.rules.live, 'announcer ready with given data, live passed to the rules');
  check(audio.loads.length === ids.length && audio.loads.every((u) => u.includes('/female/')), `preloads only the chosen voice (${audio.loads.length} files)`);
  ann.announce('enemyDestroyed');   // info, plays now
  ann.announce('lockWarning');      // warning
  ann.announce('missileLock');      // critical: jumps ahead of the warning
  check(same(ann.state, { current: 'enemyDestroyed', queued: ['missileLock', 'lockWarning'] }), 'one at a time, critical before warning', JSON.stringify(ann.state));
  check(ann.announce('enemyDestroyed') && shown.filter((s) => s.startsWith('enemyDestroyed')).length === 1, 'same id while playing merges (no second strip)');
  check(ann.announce('lockWarning') && ann.state.queued.length === 2, 'same id while waiting merges');
  ann.announce('timeWarning');      // warning: fills the queue (3)
  ann.announce('lastEnemy');        // info: lower than all waiting -> dropped from the queue (still shown)
  check(same(ann.state.queued, ['missileLock', 'lockWarning', 'timeWarning']), 'full queue keeps the higher ones', JSON.stringify(ann.state.queued));
  check(shown.includes('lastEnemy:info'), 'a dropped announcement is still shown on the HUD');
  ann.announce('mechDestroyed');    // critical: replaces the lowest waiting
  check(same(ann.state.queued, ['missileLock', 'mechDestroyed', 'lockWarning']), 'critical pushes out the last waiting', JSON.stringify(ann.state.queued));
  check(same(audio.played, ['V:female/enemyDestroyed.wav@0.00']), 'voice at once, no earcon with a voice (as the RTS)', audio.played.join(' '));
  check(audio.ducks.length === 1 && audio.ducks[0][0] === data.classes.info.duckGain, 'effects ducked by the class duckGain');
  clock.advance(10000);
  check(ann.state.current === null && ann.state.queued.length === 0, 'queue played out');
  check(audio.played.includes('V:female/missileLock.wav@0.00') && !audio.played.includes('E:alert.earcon.critical'), 'missileLock: voice only');
  const before = shown.length;
  check(!ann.announce('lastEnemy') && shown.length === before, 'cooldown: the same id again too soon (lastEnemy, 30 s) -> refused, not shown');
  clock.advance(data.announcements.lastEnemy.cooldownMs);
  check(ann.announce('lastEnemy'), 'after the cooldown -> accepted');
  clock.advance(5000);
  audio.played.length = 0;
  ann.announce('shieldDown');
  check(same(audio.played, ['V:female/shieldDown.wav@0.00']), 'earcon "" (C5 plays its own cue) -> voice only', audio.played.join(' '));
  clock.advance(5000);
  audio.played.length = 0; audio.voice = 'off';
  ann.announce('armorCritical');
  check(same(audio.played, ['E:alert.earcon.critical']), 'voice off -> earcon only', audio.played.join(' '));
  clock.advance(5000);
  audio.played.length = 0; audio.voice = 'female'; audio.decoded = false;
  ann.announce('missileLock');
  check(same(audio.played, ['V:female/missileLock.wav@0.00', 'E:alert.earcon.critical']), 'voice not decoded yet -> the earcon instead', audio.played.join(' '));
  audio.decoded = true;
  clock.advance(5000);
  audio.voice = 'male'; audio.loads.length = 0;
  ann.onTick(makeSim());   // its roundStart plays first
  clock.advance(5000);
  check(audio.loads.length === ids.length && audio.loads.every((u) => u.includes('/male/')), 'voice changed -> the other voice is loaded');
  audio.played.length = 0;
  ann.announce('victory');
  check(shown.includes('victory:critical:banner') && same(audio.played, ['V:male/victory.wav@0.00']), 'victory: banner + the RTS voice only (C5 plays its round sound)', audio.played.join(' '));
  clock.advance(5000);
  audio.alertsRunning = false; audio.played.length = 0;
  check(ann.announce('allyDown') && audio.played.length === 0 && ann.state.current === null, 'audio locked / paused: shown, nothing queued');
  audio.alertsRunning = true;
  ann.announce('waveCleared'); ann.announce('bossIncoming');
  ann.reset();
  check(ann.state.current === null && ann.state.queued.length === 0 && clock.jobs.length === 0, 'reset: queue and timer dropped');
  check(ann.announce('waveCleared'), 'reset: cooldowns forgotten');
  ann.dispose();
  check(!ann.announce('roundStart'), 'disposed: announces nothing');

  section('Announcer + rules: own mech only (host / client view)');
  const ann2 = new Announcer({ audio: fakeAudio(), data, now: clock.now, schedule: clock.schedule, cancel: clock.cancel, onShow: (id) => shown.push(`2:${id}`) });
  await ann2.ready;
  ann2.setLive(true);
  sim = makeSim(); sim.playerIndex = 1;   // a network client: own mech index 1
  shown.length = 0;
  sim.events.clear(); push(EV.SHIELD_DOWN, 0, 0)(sim.events); push(EV.OVERHEAT, 0, 1)(sim.events);
  ann2.onTick(sim);
  check(same(shown, ['2:roundStart', '2:heatCritical']), 'client (mech 1): host mech\'s shield ignored, own overheat announced', JSON.stringify(shown));
  ann2.dispose();

  // ---- HudAlerts smoke ----
  section('HudAlerts (DOM smoke)');
  const host = document.getElementById('hud-host');
  const ha = new HudAlerts(host, (k) => en[k] ?? k);
  const src = { status: 0, lockLevel: 0 };
  ha.setSource(src);
  ha.setOptions({ alertStrips: true, alertVignette: true });
  ha.setLevel('full');
  ha.show('shieldDown', 'warning', false);
  ha.show('enemyDestroyed', 'info', false);
  ha.show('missileLock', 'critical', false);
  const on = () => [...host.querySelectorAll('.smc-alert.smc-on .smc-alert-text')].map((n) => n.textContent);
  check(on().length === HUD_ALERTS.maxStrips && on().includes('Missile lock'), `at most ${HUD_ALERTS.maxStrips} strips, the newest shown`, on().join(' | '));
  ha.show('missileLock', 'critical', false);
  check(host.querySelectorAll('.smc-alert.smc-on').length === HUD_ALERTS.maxStrips, 'same id refreshes its strip');
  ha.update(HUD_ALERTS.showSec.critical + 0.1);
  check(on().length === 0, 'strips end after their time');
  ha.setLevel('clear');
  ha.show('enemyDestroyed', 'info', false); ha.show('armorCritical', 'critical', false);
  check(same(on(), ['Armor critical']), 'visor-only level: critical strips only', on().join(' | '));
  ha.show('victory', 'critical', true);
  const banner = host.querySelector('.smc-alert-banner');
  check(banner.classList.contains('smc-on') && banner.textContent === 'Victory' && banner.dataset.kind === 'win', 'round-end banner');
  const box = host.querySelector('.smc-alerts');
  check(on().length === 0 && box.classList.contains('smc-hidden'), 'banner: no strip with the same text, the strips hidden under it', on().join(' | '));
  ha.update(HUD_ALERTS.bannerSec + 0.1);
  check(!banner.classList.contains('smc-on') && !box.classList.contains('smc-hidden'), 'banner ends by itself (the result screen is not delayed), strips back');
  ha.setHint(true);
  ha.show('armorCritical', 'critical', false);
  check(box.classList.contains('smc-hidden') && banner.classList.contains('smc-hidden'), 'take-control hint up: strips and banner hidden');
  ha.setHint(false);
  check(!box.classList.contains('smc-hidden') && same(on(), ['Armor critical']), 'hint gone: the running strip shows again', on().join(' | '));
  ha.update(HUD_ALERTS.showSec.critical + 0.1);
  src.status = ALERT_STATUS.SHIELD_DOWN | ALERT_STATUS.LOCKED_ON | ALERT_STATUS.ARMOR_CRITICAL; src.lockLevel = 2;
  ha.update(0.016);
  const marks = [...host.querySelectorAll('.smc-alert-mark.smc-on')].map((n) => n.textContent);
  check(same(marks, ['Armor', 'Shield', 'Lock']) && host.querySelector('.smc-alert-mark.smc-blink')?.textContent === 'Lock', 'status marks; lock blinks when locked', marks.join(', '));
  info(`vignette ${host.querySelector('.smc-alert-vignette').classList.contains('smc-on') ? 'on' : 'off (effect density below the minimum)'}`);
  ha.setOptions({ alertStrips: false, alertVignette: false });
  ha.update(0.016);
  ha.show('roundStart', 'info', false);
  check(on().length === 0 && !host.querySelector('.smc-alert-vignette').classList.contains('smc-on') && host.querySelectorAll('.smc-alert-mark.smc-on').length === 3,
    'visual alerts off: no strips / vignette, the marks stay');
  ha.dispose();
  check(host.children.length === 0, 'dispose removes every element');

  log(failures === 0 ? '\n<b class="ok">ALL OK</b>' : `\n<b class="bad">${failures} FAILURE(S)</b>`);
}

run().catch((err) => { console.error(err); log(`<span class="bad">ERROR</span> ${err.stack ?? err}`); });
