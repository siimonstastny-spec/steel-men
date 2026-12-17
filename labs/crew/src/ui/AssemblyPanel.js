// STEEL MEN: Crew - Steelfront assembly panel (block C126; simulation src/sim/steelfrontShop.js). The player's side of buying
// and swapping mech parts during a Steelfront match: opens only while the own mech holds an assembly zone of its team, shows
// the four slots (legs, torso, left arm, right arm) and for the selected slot the team's offer with tier, price, a few stats
// and the state (mounted / owned = free / buy / not enough money). A purchase is a command (fill: cmd.shopSlot = slot + 1,
// cmd.shopItem = item), held until the simulation answers (EV.SF_SHOP / SF_FITTED / SF_SHOP_DENIED of the own mech) but at
// least NET_SESSION.cmdRedundancy ticks and at most STEELFRONT_SHOP_UI.holdMaxSeconds - the pattern of
// src/game/UpgradeControl.js (a repeated command for the mounted part does nothing in the simulation, so holding is safe).
//
// Controls (actions of src/input, no own keys - KEYBINDINGS stay as they are): `servicePressed` (key / pad X / touch
// "Service" - the service of the Defense mode is off in Steelfront) opens and closes it; buildSelect 0..3 (energy preset
// keys / D-pad) = slot; buildCycle (RB) + buildRotate (mouse wheel / T / pad A / touch) = next part of the slot; a fire edge
// / buildPlace = buy the highlighted part; buildCancel (pad B) = close; without the captured pointer (touch) a click on a
// slot or a part row. While open it takes fire / lock (suppress).
// Reads the simulation the view reads (a network client: the mirror). DOM made once; the list is rebuilt only when what it
// shows changes (open, slot, money, loadout, inventory, mounting) - never per frame.
//
//   const p = new AssemblyPanel(root, t, sim);
//   per frame: p.input(actions, dt) (before the fire / lock actions are used), p.update(dt); per tick: p.fill(cmd);
//   p.onEvent(e) for every simulation event; p.reset() new round; p.dispose()
//   p.suppress = the panel took this frame's fire / lock; p.prompt = it may be opened now (HUD prompt, touch button)
//
// [C127] (UI block): the tier has its colour (T1 / T2 / T3 / basic); a comparison of the highlighted part with the mounted
// one of the slot (HP, DPS, range, mass, load: the new value and the difference, green = better, red = worse); the
// recommended next purchase (the cheapest part of a higher tier than the one mounted in its slot that the money buys, or
// an owned free one) is marked in its row and on its slot tab - only a highlight; a key line from KEYBINDINGS
// (p.setKeyHints({ close, slots, next, buy }) from Arena.js, null on touch = the touch line). No part preview (the
// workshop's WorkshopPreview is a WebGL renderer of its own - too dear for an in-match panel; see the C127 note).

import { NET_SESSION, STEELFRONT_SHOP_UI as U } from '../config.js';
import { EV } from '../sim/events.js';
import { PHASE } from '../sim/ArenaSim.js';
import { moneyOf } from '../sim/steelfront.js';
import { SHOP_SLOTS, SHOP_SLOT_SECTION, SHOP_DENY, zoneOf, shopItems, loadoutItem, freeFor, fitLeft, fitSlotOf,
  loadoutStamp } from '../sim/steelfrontShop.js';
import { partName, tr } from './HangarFormat.js';
import { sustainedDps } from '../loadout/catalog.js';   // [C149] the shop's DPS = the C146 bridge's sustained DPS
import { el } from '../view/dom.js';

/** SHOP_DENY code -> i18n key part (sf.shop.deny.<key>) */
export const SHOP_DENY_KEY = Object.freeze(Object.fromEntries(Object.entries(SHOP_DENY).map(([k, v]) => [v, k.toLowerCase()])));

const CSS = `
.smc-asm { position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%); width: min(560px, 94vw);
  max-height: 78vh; display: none; flex-direction: column; gap: 8px; padding: 12px 14px; box-sizing: border-box;
  background: rgba(12,16,20,0.92); border: 1px solid rgba(255,255,255,0.22); border-radius: 6px; pointer-events: auto;
  font: 600 13px/1.3 ui-monospace, Consolas, monospace; color: #e6e9ec; }
.smc-asm.smc-on { display: flex; }
.smc-asm-head { display: flex; justify-content: space-between; align-items: baseline; }
.smc-asm-head b { font-size: 16px; letter-spacing: 0.06em; }
.smc-asm-money { color: #ffd75e; }
.smc-asm-tabs { display: flex; gap: 6px; }
.smc-asm-tab { flex: 1; padding: 5px 4px; text-align: center; border: 1px solid rgba(255,255,255,0.2); border-radius: 4px;
  cursor: pointer; opacity: 0.7; }
.smc-asm-tab.smc-sel { opacity: 1; border-color: #4fa3ff; background: rgba(79,163,255,0.16); }
.smc-asm-tab small { display: block; font-weight: 400; opacity: 0.8; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.smc-asm-list { overflow-y: auto; display: flex; flex-direction: column; gap: 4px; }
.smc-asm-row { display: grid; grid-template-columns: 3.2em 1fr auto; gap: 2px 10px; padding: 5px 8px; border-radius: 4px;
  border: 1px solid transparent; cursor: pointer; background: rgba(255,255,255,0.04); }
.smc-asm-row.smc-sel { border-color: #ffd75e; }
.smc-asm-row.smc-poor { opacity: 0.5; }
.smc-asm-tier { color: #9fe8ff; }
.smc-asm-state { text-align: right; white-space: nowrap; }
.smc-asm-state.smc-mounted { color: #8be28b; }
.smc-asm-state.smc-owned { color: #9fe8ff; }
.smc-asm-stats { grid-column: 2 / 4; font-weight: 400; font-size: 12px; opacity: 0.8; }
.smc-asm-foot { min-height: 1.3em; color: #ffb74d; }
.smc-asm-t0 { color: #b8bec4; }
.smc-asm-t1 { color: #8be28b; }
.smc-asm-t2 { color: #6fb6ff; }
.smc-asm-t3 { color: #d59bff; }
.smc-asm-row.smc-rec { background: rgba(255,215,94,0.10); }
.smc-asm-rec { color: #ffd75e; }
.smc-asm-cmp { display: flex; flex-wrap: wrap; gap: 2px 14px; font-size: 12px; min-height: 1.3em; padding: 4px 2px 0;
  border-top: 1px solid rgba(255,255,255,0.15); }
.smc-asm-cmp i { font-style: normal; opacity: 0.7; }
.smc-asm-up { color: #8be28b; }
.smc-asm-down { color: #ff7a6a; }
.smc-asm-keys { font-weight: 400; font-size: 11px; opacity: 0.7; }
.smc-asm-prompt { position: absolute; left: 50%; transform: translateX(-50%); display: none; pointer-events: none;
  font: 700 15px/1.2 ui-monospace, Consolas, monospace; color: #ffd75e; text-shadow: 0 1px 3px #000; white-space: nowrap; }
.smc-asm-prompt.smc-on { display: block; }
`;

const ROUND = (v) => Math.round(v);
// [C127] compared numbers (sf.shop.cmp.<key>) and whether less is better
const COMPARE = Object.freeze([['hp', false], ['dps', false], ['range', false], ['mass', true], ['capacity', false]]);
const PROMPT_FIT = 1000;   // prompt key base of the mounting countdown (updatePrompt)
const REPAIR_EPS = 0.5;    // HP below the maximum that still counts as whole (the repair rounds onto it)

export class AssemblyPanel {
  /**
   * @param {HTMLElement} root  the HUD root
   * @param {(key: string, p?: object) => string} t  i18n
   * @param {object} sim  ArenaSim (or a network mirror) with sim.shop
   */
  constructor(root, t, sim) {
    this.sim = sim;
    this.t = t;
    this.minHoldTicks = Math.max(1, NET_SESSION.cmdRedundancy | 0);
    this.maxHoldTicks = Math.max(this.minHoldTicks, Math.ceil(U.holdMaxSeconds / sim.dt));
    this.style = el('style', '', root);
    this.style.textContent = CSS;
    // prompt "Assembly - press X" (also the mounting / repair line while not open)
    this.promptNode = el('div', 'smc-asm-prompt', root, '');
    this.promptNode.style.bottom = `${U.promptBottomPx}px`;
    this.promptNode.style.zIndex = String(U.zIndex);
    this.box = el('div', 'smc-asm', root);
    this.box.style.zIndex = String(U.zIndex);
    const head = el('div', 'smc-asm-head', this.box);
    el('b', '', head, t('sf.shop.title'));
    this.moneyNode = el('span', 'smc-asm-money', head, '');
    const tabs = el('div', 'smc-asm-tabs', this.box);
    this.onTab = (e) => this.clickTab(e);
    this.tabs = SHOP_SLOTS.map((slot, k) => {
      const node = el('div', 'smc-asm-tab', tabs, t(`sf.shop.slot.${slot}`));
      const name = el('small', '', node, '');
      node.addEventListener('click', this.onTab);
      node.dataset.slot = String(k);
      return { node, name };
    });
    this.list = el('div', 'smc-asm-list', this.box);
    this.onRow = (e) => this.clickRow(e);
    this.cmp = el('div', 'smc-asm-cmp', this.box, '');    // [C127] highlighted vs mounted
    this.foot = el('div', 'smc-asm-foot', this.box, '');
    this.keysNode = el('div', 'smc-asm-keys', this.box, '');   // [C127] key line
    this.keyText = '';
    this.keyHints = undefined;   // [C127] setKeyHints: object | null (touch); undefined = not set yet
    this.setKeyHints(null);
    this.reset();
  }

  /**
   * [C127] Key line of the panel (labels of the first bound key, Arena.js from KEYBINDINGS): { close (service), slots
   * (energy presets, e.g. "1-4"), next (buildRotate), buy (fireLeft) }; null = touch (tap a slot, tap a part twice).
   * Text set only when it changed.
   */
  setKeyHints(h) {
    const same = h === this.keyHints || (h && this.keyHints && h.close === this.keyHints.close && h.slots === this.keyHints.slots
      && h.next === this.keyHints.next && h.buy === this.keyHints.buy);
    if (same) return;
    this.keyHints = h ? { close: h.close ?? '', slots: h.slots ?? '', next: h.next ?? '', buy: h.buy ?? '' } : null;
    this.keysNode.textContent = this.keyHints ? this.t('sf.shop.keys', this.keyHints) : this.t('sf.shop.keysTouch');
  }

  /** Text of the key / button that opens the panel (Arena.js: serviceKeyText; '' on touch) */
  setKeyText(text) {
    const s = typeof text === 'string' ? text : '';
    if (s !== this.keyText) { this.keyText = s; this.promptShown = null; }
  }

  /** The match has an assembly */
  get available() { return !!this.sim.shop; }

  /** The own mech holds an assembly zone now (the panel may open) */
  get inZone() {
    const sim = this.sim;
    return this.available && sim.phase === PHASE.PLAYING && !(sim.winnerTeam >= 0) && !!sim.player?.alive
      && zoneOf(sim, sim.playerIndex) >= 0;
  }

  /** The panel may be opened now (HUD prompt, the touch "Service" button: Arena.js setServiceButton) */
  get prompt() { return this.inZone && !this.open; }

  reset() {
    this.open = false;
    this.slot = 2;            // left arm first (the first purchase the data expects: shop.botOrder)
    this.sel = 0;             // highlighted row of the slot's list
    this.op = 0;              // held command: (slot + 1) << 8 | item, 0 = none
    this.opTicks = 0;
    this.opAnswered = false;
    this.gap = false;
    this.pending = 0;
    this.prevFire = true;
    this.suppress = false;
    this.denyCode = -1;
    this.denyTimer = 0;
    this.stamp = -1;          // what the list shows (stampOf); -1 = rebuild
    this.promptShown = null;
    this.box.classList.remove('smc-on');
    this.promptNode.classList.remove('smc-on');
  }

  setOpen(on) {
    if (on === this.open) return;
    this.open = on;
    this.box.classList.toggle('smc-on', on);
    if (on) { this.sel = this.mountedRow(this.slot); this.stamp = -1; }
  }

  /**
   * The frame's actions (before fire / lock are used): opens / closes, slot / part selection, purchase. Takes the edges it
   * uses (cleared in `a`) and sets `suppress` while open (the caller then drops fire and lock for this frame).
   */
  input(a, dt) {
    const fire = a.fireLeft || a.fireRight || a.fireLeftPressed || a.fireRightPressed;
    const fireEdge = fire && !this.prevFire;
    this.prevFire = fire;
    this.suppress = false;
    if (this.denyTimer > 0) this.denyTimer = Math.max(0, this.denyTimer - dt);
    if (!this.inZone) { this.setOpen(false); this.pending = 0; return; }
    if (a.servicePressed) { this.setOpen(!this.open); a.servicePressed = false; a.service = false; }
    if (!this.open) return;
    this.suppress = true;
    a.service = false;
    if (a.buildCancel) { this.setOpen(false); a.buildCancel = false; return; }
    if (a.buildSelect >= 0 && a.buildSelect < SHOP_SLOTS.length) this.selectSlot(a.buildSelect);
    const items = this.slotItems(this.slot);
    // [round 3] next / previous part: buildCycle (pad RB) + buildRotate (mouse wheel with the captured pointer, key T, pad A,
    // touch rotate) - the pointer stays captured (losing it pauses the match), so the wheel is the PC's list scroll
    const step = (a.buildCycle | 0) + (a.buildRotate | 0);
    if (step !== 0 && items.length > 0) {
      this.sel = (((this.sel + step) % items.length) + items.length) % items.length;
      this.stamp = -1;
    }
    if (fireEdge || a.buildPlace) this.request(this.slot, this.sel);
    a.buildSelect = -1; a.buildCycle = 0; a.buildPlace = false; a.buildRotate = 0; a.buildRepair = false;
  }

  selectSlot(k) {
    if (k === this.slot) return;
    this.slot = k;
    this.sel = this.mountedRow(k);
    this.stamp = -1;
  }

  /** Item indices (team offer) of slot k's section, in offer order (allocates: rebuilt only on change) */
  slotItems(k) {
    if (this.itemsSlot === k && this.itemsCache) return this.itemsCache;
    const items = shopItems(this.sim, this.sim.player.team) ?? [];
    const section = SHOP_SLOT_SECTION[k];
    const out = [];
    for (let i = 0; i < items.length; i++) if (items[i].section === section) out.push(i);
    this.itemsSlot = k;
    this.itemsCache = out;
    return out;
  }

  mountedRow(k) {
    const cur = loadoutItem(this.sim, this.sim.playerIndex, k);
    const list = this.slotItems(k);
    const r = list.indexOf(cur);
    return r >= 0 ? r : 0;
  }

  /** Why a purchase of item `item` into slot k would be refused (SHOP_DENY, 0 = may be bought / swapped) - local check */
  denyOf(k, item) {
    const sim = this.sim;
    const me = sim.playerIndex;
    if (!sim.player.alive) return SHOP_DENY.DEAD;
    if (zoneOf(sim, me) < 0) return SHOP_DENY.NOT_IN_ZONE;
    if (fitLeft(sim, me) > 0) return SHOP_DENY.BUSY;
    const it = shopItems(sim, sim.player.team)?.[item];
    if (!it) return SHOP_DENY.NOT_OFFERED;
    if (it.section !== SHOP_SLOT_SECTION[k]) return SHOP_DENY.WRONG_SLOT;
    if (!freeFor(sim, me, item, k) && moneyOf(sim, me) < it.price) return SHOP_DENY.MONEY;
    return 0;
  }

  /** Buy / swap to row r of slot k: refused locally = the reason at once (nothing sent), else held in the command */
  request(k, r) {
    const item = this.slotItems(k)[r];
    if (item === undefined) return;
    if (loadoutItem(this.sim, this.sim.playerIndex, k) === item) return;   // already mounted
    const code = this.denyOf(k, item);
    if (code !== 0) { this.showDeny(code); return; }
    this.pending = ((k + 1) << 8) | item;
  }

  showDeny(code) {
    this.denyCode = code;
    this.denyTimer = U.deniedSeconds;
    this.foot.textContent = this.t(`sf.shop.deny.${SHOP_DENY_KEY[code] ?? 'invalid'}`);
  }

  /** The purchase of this tick's command (held, see the header) */
  fill(cmd) {
    if (this.op !== 0) {
      this.opTicks++;
      if ((this.opAnswered && this.opTicks > this.minHoldTicks) || this.opTicks > this.maxHoldTicks) {
        this.op = 0;
        this.gap = true;
      }
    }
    if (this.op === 0) {
      if (this.gap) this.gap = false;
      else if (this.pending !== 0 && this.available) {
        this.op = this.pending;
        this.pending = 0;
        this.opTicks = 1;
        this.opAnswered = false;
      }
    }
    cmd.shopSlot = this.op >> 8;
    cmd.shopItem = this.op & 0xff;
  }

  /** A tick the player does not steer: nothing held, nothing sent */
  clear(cmd) {
    this.op = 0; this.pending = 0;
    if (cmd) { cmd.shopSlot = 0; cmd.shopItem = 0; }
  }

  /** A simulation event (own purchases / refusals answer the held command) */
  onEvent(e) {
    const me = this.sim.playerIndex;
    if (e.a !== me) return;
    if (e.type === EV.SF_SHOP || e.type === EV.SF_FITTED) {
      this.opAnswered = true;
      this.stamp = -1;
    } else if (e.type === EV.SF_SHOP_DENIED) {
      this.opAnswered = true;
      this.showDeny(e.b);
    }
  }

  /** What the list shows, as one number (a change = rebuild): money, loadout, mounting, slot, selection, deny */
  stampOf() {
    const sim = this.sim, me = sim.playerIndex;
    const fit = fitLeft(sim, me) > 0 ? 1 : 0;
    let s = (moneyOf(sim, me) | 0) * 31 + loadoutStamp(sim, me);
    s = (Math.imul(s, 31) + this.slot * 64 + this.sel * 2 + fit) | 0;
    return (Math.imul(s, 31) + (this.denyTimer > 0 ? this.denyCode : -1)) | 0;
  }

  /** Per frame: prompt line, the open panel (rebuilt only when its content changed) */
  update(dt) {
    const sim = this.sim;
    if (!this.available || !sim.player) return;
    this.updatePrompt();
    if (!this.open) return;
    const stamp = this.stampOf();
    if (stamp === this.stamp && this.ownedStamp === this.ownedCount()) return;
    this.stamp = stamp;
    this.ownedStamp = this.ownedCount();
    this.render();
  }

  /** Items the own mech owns (inventory changes without a loadout change: a purchase in mounting) */
  ownedCount() {
    const S = this.sim.shop, me = this.sim.playerIndex;
    let n = 0;
    for (let k = 0; k < S.maxItems; k++) n += S.owned[me * S.maxItems + k];
    return n;
  }

  /** Prompt / mounting / repair line under the crosshair (text set only when its key changes) */
  updatePrompt() {
    const sim = this.sim, me = sim.playerIndex;
    // number key: 0 hidden, 1 prompt, PROMPT_FIT + whole s = mounting (no string per frame; setKeyText forces a redraw)
    const fit = fitLeft(sim, me);
    // 2 = the prompt + "repairing" (the zone repairs the own mech: a part below its maximum or a deactivated arm)
    const shown = fit > 0 ? PROMPT_FIT + Math.ceil(fit) : this.prompt ? (this.repairing() ? 2 : 1) : 0;
    if (shown === this.promptShown) return;
    this.promptShown = shown;
    this.promptNode.classList.toggle('smc-on', shown !== 0);
    if (shown >= PROMPT_FIT) this.promptNode.textContent = this.t('sf.shop.fitting', { s: shown - PROMPT_FIT });
    else if (shown > 0) {
      const p = this.keyText ? this.t('sf.shop.prompt', { key: this.keyText }) : this.t('sf.shop.promptTouch');
      this.promptNode.textContent = shown === 2 ? this.t('sf.shop.promptRepair', { prompt: p }) : p;
    }
  }

  /** The own mech is repaired by its zone now (a part below its maximum HP or a deactivated arm) - no allocation */
  repairing() {
    const m = this.sim.player;
    const parts = m.def.parts;
    for (let i = 0; i < parts.length; i++) if (m.partHp[i] < parts[i].hp - REPAIR_EPS) return true;
    for (let i = 0; i < m.arms.length; i++) if (!m.arms[i].alive) return true;
    return false;
  }

  /** Rebuilds the open panel's content (allocates: only when something it shows changed) */
  render() {
    const sim = this.sim, me = sim.playerIndex, t = this.t;
    const team = sim.player.team;
    const items = shopItems(sim, team) ?? [];
    const parts = sim.shop.catalog.parts ?? {};
    const money = moneyOf(sim, me);
    this.moneyNode.textContent = t('sf.hud.money', { n: money });
    const rec = this.recommended();   // [C127] { slot, item } or null
    for (let k = 0; k < this.tabs.length; k++) {
      const T = this.tabs[k];
      T.node.classList.toggle('smc-sel', k === this.slot);
      const it = items[loadoutItem(sim, me, k)];
      const name = it && parts[it.id] ? partName(parts[it.id]) : '';
      T.name.textContent = rec && rec.slot === k ? `${t('sf.shop.recMark')} ${name}` : name;   // [C127]
    }
    this.list.textContent = '';
    const list = this.slotItems(this.slot);
    const mounted = loadoutItem(sim, me, this.slot);
    // [round 3] the part being mounted shows "mounting" on its own row (the old part stays "mounted" until it is on)
    const fitItem = fitSlotOf(sim, me) === this.slot && fitLeft(sim, me) > 0 ? sim.shop.fitItem[me] : -1;
    for (let r = 0; r < list.length; r++) {
      const k = list[r];
      const it = items[k];
      const part = parts[it.id];
      const owned = freeFor(sim, me, k, this.slot);   // [round 3] a free copy for this slot (an arm owned once = one arm slot)
      const poor = !owned && money < it.price;
      const row = el('div', 'smc-asm-row', this.list);
      row.dataset.row = String(r);
      row.addEventListener('click', this.onRow);
      if (r === this.sel) row.classList.add('smc-sel');
      if (poor) row.classList.add('smc-poor');
      const isRec = rec && rec.slot === this.slot && rec.item === k;   // [C127]
      if (isRec) row.classList.add('smc-rec');
      // [C127] tier colour (smc-asm-t0 basic .. t3)
      el('span', `smc-asm-tier smc-asm-t${Math.max(0, Math.min(3, it.tier | 0))}`, row,
        it.tier > 0 ? t('sf.shop.tier', { n: it.tier }) : t('sf.shop.basic'));
      el('span', '', row, `${isRec ? `${t('sf.shop.recMark')} ` : ''}${part ? partName(part) : it.id}`);
      const state = k === fitItem ? t('sf.shop.fittingShort') : k === mounted ? t('sf.shop.mounted')
        : owned ? t('sf.shop.owned') : poor ? t('sf.shop.poor', { n: it.price }) : t('sf.shop.buy', { n: it.price });
      const st = el('span', 'smc-asm-state', row, state);
      if (k === mounted || k === fitItem) st.classList.add('smc-mounted');
      else if (owned) st.classList.add('smc-owned');
      el('span', 'smc-asm-stats', row, this.statsText(part));
    }
    this.renderCompare(parts, items[list[this.sel]], items[mounted]);   // [C127]
    if (!(this.denyTimer > 0)) this.foot.textContent = rec ? t('sf.shop.recommend', {
      slot: t(`sf.shop.slot.${SHOP_SLOTS[rec.slot]}`), name: parts[items[rec.item].id] ? partName(parts[items[rec.item].id]) : items[rec.item].id,
    }) : '';
  }

  /** [C127] Numbers of a catalog part for the comparison (allocates: render only) */
  partNumbers(part) {
    const n = { hp: 0, dps: 0, range: 0, mass: 0, capacity: 0 };
    if (!part) return n;
    n.hp = part.hp > 0 ? part.hp : 0;
    n.mass = part.mass > 0 ? part.mass : 0;
    n.capacity = part.capacity > 0 ? part.capacity : 0;
    const w = part.weapon?.id ? this.sim.world.weapons[part.weapon.id] : null;
    if (w) {
      n.dps = sustainedDps(w);   // [C149] as statsText
      n.range = w.range > 0 ? w.range : 0;
    }
    return n;
  }

  /**
   * [C127] The highlighted part against the mounted one of the slot: per number shown by either "label new (±diff)",
   * green = better (more HP / DPS / range / load, less mass), red = worse. The mounted part itself: its numbers only.
   */
  renderCompare(parts, sel, cur) {
    const t = this.t;
    this.cmp.textContent = '';
    if (!sel) return;
    const a = this.partNumbers(parts[cur?.id]), b = this.partNumbers(parts[sel.id]);
    const same = sel === cur;
    for (const [key, lowerBetter] of COMPARE) {
      if (!(a[key] > 0) && !(b[key] > 0)) continue;
      const cell = el('span', '', this.cmp);
      el('i', '', cell, `${t(`sf.shop.cmp.${key}`)} `);
      el('span', '', cell, String(ROUND(b[key])));
      const d = ROUND(b[key]) - ROUND(a[key]);
      if (same || d === 0) continue;
      const better = lowerBetter ? d < 0 : d > 0;
      el('span', better ? 'smc-asm-up' : 'smc-asm-down', cell, ` (${d > 0 ? '+' : ''}${d})`);
    }
  }

  /**
   * [C127] The recommended next purchase: per slot one candidate of a higher tier than the part mounted there that the
   * money buys (an owned free copy costs 0) and the local check allows - legs / torso: the cheapest; arms [QA]: only parts
   * with a weapon (DPS > 0, never a shield), of the lowest such tier above the mounted one the one with the highest DPS.
   * Of the slots' candidates the cheapest wins; null = none. Render only.
   */
  recommended() {
    const sim = this.sim, me = sim.playerIndex;
    const items = shopItems(sim, sim.player.team) ?? [];
    const parts = sim.shop.catalog.parts ?? {};
    const money = moneyOf(sim, me);
    let best = null, bestPrice = Infinity;
    for (let k = 0; k < SHOP_SLOTS.length; k++) {
      const cur = items[loadoutItem(sim, me, k)];
      const curTier = cur ? cur.tier | 0 : 0;
      const arm = SHOP_SLOT_SECTION[k] === 'arm';
      const list = this.slotItems(k);
      let pick = -1, pickPrice = Infinity, pickTier = Infinity, pickDps = -1;
      for (let r = 0; r < list.length; r++) {
        const i = list[r];
        const it = items[i];
        if (!it || (it.tier | 0) <= curTier) continue;
        const price = freeFor(sim, me, i, k) ? 0 : it.price;
        if (price > money) continue;
        const dps = arm ? this.partNumbers(parts[it.id]).dps : 0;
        if (arm && !(dps > 0)) continue;   // a shield / no weapon: not as the arm's next step
        const tier = it.tier | 0;
        const better = arm ? (tier < pickTier || (tier === pickTier && dps > pickDps)) : price < pickPrice;
        if (!better) continue;
        const code = this.denyOf(k, i);
        if (code !== 0 && code !== SHOP_DENY.BUSY) continue;   // mounting now: still a good next pick
        pick = i; pickPrice = price; pickTier = tier; pickDps = dps;
      }
      if (pick >= 0 && pickPrice < bestPrice) {
        best = { slot: k, item: pick };
        bestPrice = pickPrice;
      }
    }
    // slotItems caches one slot: put the open slot's list back
    this.slotItems(this.slot);
    return best;
  }

  /** One line of stats of a catalog part (the weapon's range as this match caps it: world weapons) */
  statsText(part) {
    if (!part) return '';
    const t = this.t;
    const out = [];
    if (part.hp > 0) out.push(t('sf.shop.stat.hp', { n: ROUND(part.hp) }));
    if (part.mass > 0) out.push(t('sf.shop.stat.mass', { n: ROUND(part.mass) }));
    if (part.capacity > 0) out.push(t('sf.shop.stat.capacity', { n: ROUND(part.capacity) }));
    const w = part.weapon?.id ? this.sim.world.weapons[part.weapon.id] : null;
    if (w) {
      // [C149] the bridge's sustained DPS (laser its beam dps, magazine weapons with their reload); before: damage /
      // fireInterval = none for a laser (damage 0; user: 'sniper ani nemá damage'), the burst rate for magazine weapons
      const dps = sustainedDps(w);
      if (dps > 0) out.push(t('sf.shop.stat.dps', { n: ROUND(dps) }));
      // [C149] damage of one shot / blow (not of a beam): a sniper's strong single shot is visible
      // (tr: until the coordinator adds the key sf.shop.stat.shot, a plain '× n')
      if (!(w.dps > 0) && w.damage > 0) out.push(tr('sf.shop.stat.shot', `× ${ROUND(w.damage)}`, { n: ROUND(w.damage) }));
      if (w.range > 0) out.push(t('sf.shop.stat.range', { n: ROUND(w.range) }));
    }
    return out.join('  ');
  }

  clickTab(e) {
    const k = Number(e.currentTarget?.dataset?.slot);
    if (Number.isInteger(k)) this.selectSlot(k);
  }

  clickRow(e) {
    const r = Number(e.currentTarget?.dataset?.row);
    if (!Number.isInteger(r)) return;
    if (r === this.sel) this.request(this.slot, r);   // a second click on the highlighted row buys
    else { this.sel = r; this.stamp = -1; }
  }

  dispose() {
    for (const T of this.tabs) T.node.removeEventListener('click', this.onTab);
    this.list.textContent = '';   // the rows' listeners go with them
    this.box.remove();
    this.promptNode.remove();
    this.style.remove();
  }
}
