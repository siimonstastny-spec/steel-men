// STEEL MEN: Crew - campaign mission HUD (block C92): the current objective at the top (its text, units left / seconds left,
// an arrow towards it with the distance), the mission's time limit, a short notice when an objective is done / failed / new,
// and - only while no C93 radio is registered (src/campaign/missionHooks.js) - the radio lines as plain subtitles.
// Reads the simulation only (sim.campaign, src/sim/campaign.js); DOM made once, written only when a value changes.
//
//   const h = new HudMission(root, t, sim);   h.notice(note);   h.subtitle(line, speakerName);   h.update(dt, torsoYaw);
//   h.reset();   h.dispose();
// note = a sim.campaign.out entry (NOTICE.OBJECTIVE / NOTICE.END); line = a radio entry { speaker, key, duration? }.
import { CAMPAIGN_HUD } from '../config.js';
import { focusObjective, missionTimeLeft, objectiveMarker, objectiveProgress, NOTICE, parleyStatus } from '../sim/campaign.js';   // [C98] parleyStatus
import { OBJ, PARLEY } from '../sim/campaignPlan.js';   // [C98] PARLEY
import { playerX, playerZ } from '../sim/onFoot.js';   // [C94]
import { angleDiff, yawOf } from '../sim/math.js';
import { raidersAlive } from '../sim/aircraft.js';   // [C97] the raid line
import { AIRCRAFT_HUD } from '../config.js';   // [C97] src/config/aircraft.js
import { el } from './dom.js';
import { bossStatus } from '../sim/boss.js';   // [C101] the boss bar

const CSS = `
.smc-mission { position: absolute; left: 50%; transform: translateX(-50%); display: flex; flex-direction: column;
  align-items: center; gap: 4px; pointer-events: none; font: 600 14px/1.3 ui-monospace, Consolas, monospace; color: #e6f7ff;
  text-shadow: 0 1px 2px #000; max-width: 70vw; text-align: center; }
.smc-mission-obj { display: flex; align-items: center; gap: 8px; padding: 3px 10px; background: rgba(10, 30, 40, 0.45);
  border: 1px solid rgba(127, 227, 255, 0.35); }
.smc-mission-obj.smc-off { display: none; }
.smc-mission-arrow { display: inline-block; width: 1em; text-align: center; color: #7fe3ff; }
.smc-mission-dist, .smc-mission-count { color: #7fe3ff; white-space: nowrap; }
.smc-mission-time { font-size: 12px; opacity: 0.85; }
.smc-mission-raid { font-size: 13px; padding: 1px 10px; color: #ffb199; background: rgba(60, 10, 0, 0.45); display: none; }
.smc-mission-raid.smc-on { display: block; animation: smc-raid-pulse 1.2s ease-in-out infinite; }
@keyframes smc-raid-pulse { 50% { opacity: 0.55; } }
.smc-mission-boss { display: none; width: min(46vw, 420px); padding: 2px 8px 4px; background: rgba(40, 8, 8, 0.5);
  border: 1px solid rgba(255, 138, 128, 0.45); font-size: 12px; color: #ffd6d0; }
.smc-mission-boss.smc-on { display: block; }
.smc-mission-boss-head { display: flex; justify-content: space-between; gap: 8px; }
.smc-mission-boss-bar { position: relative; height: 7px; margin-top: 2px; background: rgba(0, 0, 0, 0.55); }
.smc-mission-boss-fill { position: absolute; left: 0; top: 0; bottom: 0; width: 100%; background: #ff6b5a; transform-origin: left; }
.smc-mission-boss-shield { position: absolute; left: 0; right: 0; bottom: -3px; height: 2px; background: #7fe3ff;
  transform-origin: left; }
.smc-mission-boss.smc-rage .smc-mission-boss-fill { background: #ffb02e; }
.smc-mission-parley { display: none; padding: 3px 12px; font-size: 14px; color: #fff2c4; background: rgba(50, 40, 0, 0.55);
  border: 1px solid rgba(255, 214, 102, 0.55); }
.smc-mission-parley.smc-on { display: block; }
.smc-mission-parley.smc-blocked { color: #ffd0c4; border-color: rgba(255, 138, 128, 0.6); background: rgba(60, 10, 0, 0.55); }
.smc-mission-note { font-size: 13px; padding: 2px 10px; background: rgba(0, 0, 0, 0.4); display: none; }
.smc-mission-note.smc-on { display: block; }
.smc-mission-note.smc-done { color: #9cff9c; }
.smc-mission-note.smc-failed { color: #ff8a80; }
.smc-mission-sub { position: absolute; left: 50%; bottom: 18vh; transform: translateX(-50%); max-width: 60vw; padding: 4px 12px;
  background: rgba(0, 0, 0, 0.5); font: 500 15px/1.35 system-ui, sans-serif; color: #fff; text-align: center; display: none;
  pointer-events: none; }
.smc-mission-sub.smc-on { display: block; }
.smc-mission-sub b { color: #7fe3ff; margin-right: 6px; }
`;

const _prog = { done: 0, total: 0, seconds: -1, hp: -1, blocked: false };   // [C99] blocked: search halted by an enemy
const _mark = { x: 0, z: 0, r: 0 };
const ARROW_STEPS = 64;   // arrow angle written in these steps (fewer DOM writes)
// [C92 review] what the objective counter shows (update compares integer keys, countText formats on change)
const COUNT = Object.freeze({ NONE: 0, CLOCK: 1, INTEGRITY: 2, FRACTION: 3, SEARCH_BLOCKED: 4, SEARCH: 5, ESCORT: 6 });
// [C101] boss bar: HP / shield written in these steps; scratch status (no allocation per frame)
const BOSS_STEPS = 100;
const _boss = { hp: 0, phase: 0, phases: 1, shield: 0, rage: false, character: null, group: -1 };
const _parley = { state: 0, left: 0, mech: -1, character: null };   // [C98 parley] scratch status (campaign.js parleyStatus)

export class HudMission {
  /**
   * @param {HTMLElement} root  the HUD root
   * @param {(key: string, p?: object) => string} t  i18n
   * @param {object} sim  ArenaSim with sim.campaign
   */
  constructor(root, t, sim, cfg = CAMPAIGN_HUD) {
    this.sim = sim;
    this.t = t;
    this.cfg = cfg;
    this.style = el('style', '', root);
    this.style.textContent = CSS;
    this.box = el('div', 'smc-mission', root);
    this.box.style.top = `${cfg.topPx}px`;
    this.objRow = el('div', 'smc-mission-obj smc-off', this.box);
    this.arrow = el('span', 'smc-mission-arrow', this.objRow, '↑');
    this.text = el('span', 'smc-mission-text', this.objRow, '');
    this.count = el('span', 'smc-mission-count', this.objRow, '');
    this.dist = el('span', 'smc-mission-dist', this.objRow, '');
    this.time = el('div', 'smc-mission-time', this.box, '');
    // [C97] raid line ("Air raid: 3 aircraft"), shown while enemy aircraft fly (AIRCRAFT_HUD.raidClass)
    this.raid = el('div', `smc-mission-raid ${AIRCRAFT_HUD.raidClass}`, this.box, '');
    this.hasAir = (sim.vehicles?.airCount ?? 0) > 0;
    // [C101] boss bar: name + phase, HP fill, the shield as a thin line under it (shown while a boss objective's unit fights)
    this.boss = el('div', 'smc-mission-boss', this.box);
    const bossHead = el('div', 'smc-mission-boss-head', this.boss);
    this.bossName = el('span', '', bossHead, '');
    this.bossPhase = el('span', '', bossHead, '');
    const bossBar = el('div', 'smc-mission-boss-bar', this.boss);
    this.bossFill = el('div', 'smc-mission-boss-fill', bossBar);
    this.bossShield = el('div', 'smc-mission-boss-shield', bossBar);
    // [C98 parley] "Weapons blocked" (the fire block) / "Hold fire - let him go: 0:07" (the time to decide)
    this.parley = el('div', 'smc-mission-parley', this.box, '');
    this.note = el('div', 'smc-mission-note', this.box, '');
    this.sub = el('div', 'smc-mission-sub', root);
    this.subName = el('b', '', this.sub, '');
    this.subText = el('span', '', this.sub, '');
    // the texts of every objective once (no string per frame)
    this.texts = sim.campaign.plan.objectives.map((o) => (o.text ? t(o.text) : ''));
    this.subQueue = [];
    this.reset();
  }

  /** A simulation notice of this tick (sim.campaign.out): objective started / done / failed, the mission's end */
  notice(n) {
    if (n.kind === NOTICE.OBJECTIVE) {
      const key = n.state === 'done' ? 'campaign.hud.objDone' : n.state === 'failed' ? 'campaign.hud.objFailed' : 'campaign.hud.objNew';
      if (this.sim.campaign.plan.objectives[n.index]?.optional && n.state === 'active') return;
      this.showNote(this.t(key, { text: this.texts[n.index] ?? '' }), n.state);
    } else if (n.kind === NOTICE.END) {
      // [C99] a lose action may carry its own failure text (n.text)
      this.showNote(this.t(n.success ? 'campaign.hud.success' : (n.text || `campaign.fail.${n.reason || 'script'}`)), n.success ? 'done' : 'failed');
    }
  }

  showNote(text, state) {
    this.note.textContent = text;
    this.note.classList.add('smc-on');
    this.note.classList.toggle('smc-done', state === 'done');
    this.note.classList.toggle('smc-failed', state === 'failed');
    this.noteTimer = this.cfg.noticeSeconds;
  }

  /** Radio line as a subtitle (only without the C93 radio); queued, each for its duration or by its length */
  subtitle(line, speakerName) {
    this.subQueue.push({ name: speakerName, text: this.t(line.key), duration: line.duration ?? 0 });
    if (this.subTimer <= 0) this.nextSubtitle();
  }

  nextSubtitle() {
    const s = this.subQueue.shift();
    if (!s) { this.sub.classList.remove('smc-on'); this.subTimer = 0; return; }
    const c = this.cfg;
    this.subName.textContent = s.name;
    this.subText.textContent = s.text;
    this.sub.classList.add('smc-on');
    this.subTimer = s.duration > 0 ? s.duration
      : Math.min(c.radioMaxSeconds, Math.max(c.radioMinSeconds, s.text.length * c.radioCharSeconds));
  }

  /** Per frame: the focused objective, its progress, arrow and distance; the time limit; notice / subtitle timers */
  update(dt, torsoYaw) {
    const sim = this.sim;
    const v = this.v;
    if (this.noteTimer > 0) { this.noteTimer -= dt; if (this.noteTimer <= 0) this.note.classList.remove('smc-on'); }
    if (this.subTimer > 0) { this.subTimer -= dt; if (this.subTimer <= 0) this.nextSubtitle(); }
    const i = focusObjective(sim);
    if (i !== v.obj) {
      v.obj = i;
      this.objRow.classList.toggle('smc-off', i < 0);
      this.text.textContent = i >= 0 ? this.texts[i] : '';
      v.countKind = -1; v.dist = -2; v.arrow = 999;   // [C92 QA] -1: the next objective's counter is always written (also '')
    }
    if (i >= 0) {
      const o = sim.campaign.plan.objectives[i];
      objectiveProgress(sim, i, _prog);
      // [C92 review] the counter as integer keys (kind, a, done, total); the text is formatted only when one changes
      const done = _prog.done, total = _prog.total;
      let kind = COUNT.NONE, a = 0;
      if (o.type === OBJ.SURVIVE || o.type === OBJ.DEFEND) { kind = COUNT.CLOCK; a = _prog.seconds < 0 ? -1 : Math.ceil(_prog.seconds); }
      // [C97] raid: the zone's integrity in % (+ shot down / raiders); shootDown: shot down / goal
      else if (o.type === OBJ.RAID) { kind = COUNT.INTEGRITY; a = Math.ceil(Math.max(0, _prog.hp) * 100); }
      else if (o.type === OBJ.SHOOT_DOWN) kind = COUNT.FRACTION;
      // [C99] search: zones done / all, in a zone its progress in % (or "enemy near" while contested)
      else if (o.type === OBJ.SEARCH) {
        kind = _prog.blocked ? COUNT.SEARCH_BLOCKED : _prog.hp >= 0 ? COUNT.SEARCH : COUNT.FRACTION;
        if (kind === COUNT.SEARCH) a = Math.floor(_prog.hp * 100);
      }
      // [C95] escort: the units still standing (a convoy), not the destroyed ones
      else if (o.type === OBJ.ESCORT) kind = COUNT.ESCORT;
      else if (total > 1) kind = COUNT.FRACTION;
      if (kind !== v.countKind || a !== v.countA || done !== v.countDone || total !== v.countTotal) {
        v.countKind = kind; v.countA = a; v.countDone = done; v.countTotal = total;
        this.count.textContent = this.countText(kind, a, done, total);
      }
      const has = objectiveMarker(sim, i, _mark);
      const dx = _mark.x - playerX(sim), dz = _mark.z - playerZ(sim);   // [C94] the pedestrian when on foot
      const d = has ? Math.max(0, Math.hypot(dx, dz) - _mark.r) : -1;
      const dr = d < 0 ? -1 : Math.round(d / this.cfg.distanceRound) * this.cfg.distanceRound;
      if (dr !== v.dist) {
        v.dist = dr;
        this.dist.textContent = dr < 0 ? '' : this.t('campaign.hud.distance', { m: dr });
        this.arrow.style.visibility = dr < 0 ? 'hidden' : '';
      }
      if (has) {
        const rel = angleDiff(torsoYaw, yawOf(dx, dz));   // + = to the left
        const step = Math.round((rel / (Math.PI * 2)) * ARROW_STEPS);
        if (step !== v.arrow) { v.arrow = step; this.arrow.style.transform = `rotate(${(-step / ARROW_STEPS) * 360}deg)`; }
      }
    }
    // [C97] raid line: enemy aircraft in the air now (only in missions with aircraft)
    const raid = this.hasAir ? raidersAlive(sim) : 0;
    if (raid !== v.raid) {
      v.raid = raid;
      this.raid.textContent = raid > 0 ? this.t('campaign.hud.raid', { n: raid }) : '';
      this.raid.classList.toggle('smc-on', raid > 0);
    }
    this.updateBoss();   // [C101]
    this.updateParley();   // [C98 parley]
    const left = missionTimeLeft(sim);
    const ls = left < 0 ? -1 : Math.ceil(left);
    if (ls !== v.left) { v.left = ls; this.time.textContent = ls < 0 ? '' : this.t('campaign.hud.timeLeft', { time: this.clock(ls) }); }
  }

  /** [C101] The boss bar (boss.js bossStatus); DOM written only when a stepped value changes */
  updateBoss() {
    const v = this.v;
    const on = bossStatus(this.sim, _boss);
    if (on !== v.bossOn) { v.bossOn = on; this.boss.classList.toggle('smc-on', on); }
    if (!on) return;
    if (_boss.group !== v.bossGroup) {
      v.bossGroup = _boss.group;
      const id = _boss.character;
      const key = id ? `campaign.character.${id}.name` : '';
      const name = key ? this.t(key) : '';
      this.bossName.textContent = name && name !== key ? name : this.t('campaign.hud.boss');
    }
    const hp = Math.round(_boss.hp * BOSS_STEPS);
    if (hp !== v.bossHp) { v.bossHp = hp; this.bossFill.style.transform = `scaleX(${hp / BOSS_STEPS})`; }
    const sh = Math.round(_boss.shield * BOSS_STEPS);
    if (sh !== v.bossShield) { v.bossShield = sh; this.bossShield.style.transform = `scaleX(${sh / BOSS_STEPS})`; }
    const phase = _boss.phases > 1 ? _boss.phase + 1 : 0;
    if (phase !== v.bossPhase) {
      v.bossPhase = phase;
      this.bossPhase.textContent = phase > 0 ? this.t('campaign.hud.bossPhase', { n: phase, total: _boss.phases }) : '';
    }
    if (_boss.rage !== v.bossRage) { v.bossRage = _boss.rage; this.boss.classList.toggle('smc-rage', _boss.rage); }
  }

  /** [C98 parley] The parley line: the fire block, then the countdown to decide; written only when the second changes */
  updateParley() {
    const v = this.v;
    const on = parleyStatus(this.sim, _parley);
    const state = on ? _parley.state : 0;
    const left = on ? Math.ceil(_parley.left) : -1;
    if (state === v.parleyState && left === v.parleyLeft) return;
    if (state !== v.parleyState) {
      this.parley.classList.toggle('smc-on', on);
      this.parley.classList.toggle('smc-blocked', state === PARLEY.BLOCK);
    }
    v.parleyState = state;
    v.parleyLeft = left;
    if (!on) { this.parley.textContent = ''; return; }
    this.parley.textContent = state === PARLEY.BLOCK
      ? this.t('campaign.hud.parleyBlocked', { time: left })
      : this.t('campaign.hud.parleyDecide', { time: this.clock(left) });
  }

  /** [C92 review] The counter text of the integer keys (only when they change, see update) */
  countText(kind, a, done, total) {
    switch (kind) {
      case COUNT.CLOCK: return this.clock(a);
      case COUNT.INTEGRITY: return this.t('campaign.hud.integrity', { hp: a, done, total });
      case COUNT.FRACTION: return `${done}/${total}`;
      case COUNT.SEARCH_BLOCKED: return this.t('campaign.hud.searchBlocked', { done, total });
      case COUNT.SEARCH: return this.t('campaign.hud.search', { done, total, pct: a });
      case COUNT.ESCORT: return this.t('campaign.hud.escort', { alive: total - done, total });
      default: return '';
    }
  }

  clock(s) {
    if (s < 0) return '';
    const n = Math.ceil(s);
    return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`;
  }

  reset() {
    this.v = { obj: -2, countKind: -1, countA: 0, countDone: 0, countTotal: 0, dist: -2, arrow: 999, left: -2, raid: -1,
      bossOn: null, bossGroup: -2, bossHp: -1, bossShield: -1, bossPhase: -1, bossRage: null,   // [C101]
      parleyState: -1, parleyLeft: -2 };   // [C98 parley]
    this.noteTimer = 0;
    this.subTimer = 0;
    this.subQueue.length = 0;
    this.note.classList.remove('smc-on');
    this.sub.classList.remove('smc-on');
  }

  dispose() {
    this.box.remove();
    this.sub.remove();
    this.style.remove();
  }
}
