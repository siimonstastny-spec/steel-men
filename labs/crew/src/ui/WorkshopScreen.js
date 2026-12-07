// STEEL MEN: Crew - workshop screen (block C6): pick a slot (legs, torso, left arm, right arm) and a faction, browse the parts with
// price and a green / red comparison against the mounted part, buy, mount, save the loadout into one of 3 slots and load it back.
// Mouse / touch: tap a part to select it (comparison), tap the action button (Buy / Mount). Keyboard: Up / Down part, Left / Right
// slot, Enter = action, Esc = back (the menu's). The preview shows the loadout with the models of block C2M.
// Rendered into [data-screen="workshop"]; own click handler by delegation (data-ws attributes).
//
//   const ws = new WorkshopScreen(sectionEl, { navigate });  ws.open(); ws.close(); ws.attach(el); ws.dispose();
import { LOADOUT_SLOTS, MECH_PREVIEW, PROGRESS_LIMITS, SLOT_SECTION, WORKSHOP_UI } from '../config/loadout.js';
import { getProgress, updateProgress } from '../core/Profile.js';
import { getPart, partsFor, tierFor } from '../loadout/catalog.js';
import { compareSummaries, loadoutParts, sameLoadout, summarize } from '../loadout/loadout.js';
import { buyPart, canBuy, loadSlot, mountPart, saveSlot, setFaction } from '../loadout/progress.js';
import { t } from '../i18n/i18n.js';
import { ensureHangarData } from './HangarContext.js';
import { compareHtml, esc, factionName, money, partName, slotName, summaryHtml, tr, weaponTypeName } from './HangarFormat.js';
import { WorkshopPreview } from './WorkshopPreview.js';

const MS = 1000;

export class WorkshopScreen {
  constructor(el, { navigate }) {
    this.navigate = navigate;
    this.data = null;
    this.error = '';
    this.isOpen = false;
    this.slot = LOADOUT_SLOTS[0];
    this.sel = null;              // part id selected in the list (the candidate)
    this.message = '';
    this.messageKind = '';
    this.messageTimer = 0;
    this.preview = null;
    this.el = null;
    this.onClick = (e) => this.#onClick(e);
    this.onKey = (e) => this.#onKey(e);
    this.attach(el);
  }

  attach(el) {
    this.preview?.dispose();
    this.preview = null;
    this.el?.removeEventListener('click', this.onClick);
    this.el = el;
    el.addEventListener('click', this.onClick);
    if (this.isOpen) this.#build();
  }

  open() {
    this.isOpen = true;
    this.error = '';
    this.message = '';
    this.sel = null;
    window.addEventListener('keydown', this.onKey);
    this.#build();
    ensureHangarData().then((d) => {
      this.data = d;
      if (this.isOpen) this.#fill();
    }).catch((err) => {
      this.error = err?.message ?? String(err);
      if (this.isOpen) this.#fill();
    });
  }

  close() {
    this.isOpen = false;
    window.removeEventListener('keydown', this.onKey);
    clearTimeout(this.messageTimer);
    this.preview?.dispose();
    this.preview = null;
  }

  // ------------------------------------------------------------------------------------------------------------- layout

  #build() {
    this.preview?.dispose();
    this.preview = null;
    this.el.innerHTML = `
      <h2>${t('workshop.title')}</h2>
      <div class="hg-top" data-role="top"></div>
      <div class="ws-main">
        <div class="ws-left">
          <div class="mech-preview" data-role="preview"></div>
          <div class="hg-stats" data-role="stats"></div>
        </div>
        <div class="ws-right">
          <div class="tabs ws-slots" data-role="slots" role="tablist"></div>
          <div class="factions ws-factions" data-role="factions"></div>
          <div class="ws-parts" data-role="parts" role="listbox"></div>
          <div class="ws-detail" data-role="detail"></div>
        </div>
      </div>
      <div class="ws-bar">
        <small class="ws-msg" data-role="msg" role="status"></small>
        <div class="ws-saves" data-role="saves"></div>
        <div class="menu-actions">
          <button class="menu-btn" data-ws="back">${t('common.back')}</button>
          <button class="menu-btn primary" data-ws="action" data-role="action" disabled></button>
        </div>
      </div>`;
    this.#fill();
  }

  #q(role) { return this.el.querySelector(`[data-role="${role}"]`); }

  /** Re-draws everything that depends on the progress / selection (the preview host stays) */
  #fill() {
    const progress = getProgress();
    this.#q('top').innerHTML = `<span>${t('hangar.credits')}: <b>${money(progress.credits)}</b></span><span>${t('hangar.tier')}: <b>${progress.tier}</b></span>`;
    const d = this.data;
    const msg = this.#q('msg');
    msg.textContent = this.error ? t('hangar.error', { error: this.error }) : this.message;
    msg.className = `ws-msg ${this.error ? 'down' : this.messageKind}`;
    if (!d || !progress.active) {
      for (const role of ['stats', 'slots', 'factions', 'parts', 'detail', 'saves']) this.#q(role).innerHTML = '';
      if (!this.error) this.#q('parts').innerHTML = `<p class="menu-muted">${t('hangar.loading')}</p>`;
      return;
    }
    const active = progress.active;
    const mounted = loadoutParts(d.catalog, active);
    if (!this.sel || getPart(d.catalog, this.sel)?.section !== SLOT_SECTION[this.slot]) this.sel = active[this.slot];

    // slots (tabs)
    this.#q('slots').innerHTML = LOADOUT_SLOTS.map((s) => `<button class="tab ${s === this.slot ? 'on' : ''}" role="tab" aria-selected="${s === this.slot}" data-slot="${s}">
      <span>${slotName(s)}</span><small>${mounted[s] ? esc(partName(mounted[s])) : '-'}</small></button>`).join('');
    // factions
    this.#q('factions').innerHTML = d.catalog.factionIds.map((id) => `<button class="faction ${id === active.faction ? 'on' : ''}" data-faction="${id}">
      <b>${esc(factionName(d.catalog, id))}</b></button>`).join('');
    // parts of the slot for the faction
    const section = SLOT_SECTION[this.slot];
    const list = partsFor(d.catalog, active.faction, section);
    this.#q('parts').innerHTML = list.map((p) => this.#partRow(p, active, progress)).join('');
    this.#q('parts').querySelector('.ws-part.on')?.scrollIntoView?.({ block: 'nearest' });

    // stats / comparison + detail + action
    const current = summarize(d.catalog, active);
    const part = getPart(d.catalog, this.sel);
    const candidate = part ? { ...active, [this.slot]: part.id } : active;
    const next = sameLoadout(candidate, active) ? null : summarize(d.catalog, candidate);
    this.#q('stats').innerHTML = current ? (next ? compareHtml(compareSummaries(current, next)) : summaryHtml(current)) : '';
    if (next?.overloaded && !current?.overloaded) {
      this.#q('stats').innerHTML += `<div class="st-note down">${t('loadout.warning.overload', { pct: Math.round((1 - next.overloadFactor) * WORKSHOP_UI.percentScale) })}</div>`;
    }
    this.#fillDetail(part, active, progress);
    this.#fillSaves(progress, d);
    if (current) this.#ensurePreview(current.model);
  }

  #partRow(p, active, progress) {
    const mountedId = active[this.slot];
    const owned = progress.owned.includes(p.id);
    const tier = tierFor(p, active.faction);
    const locked = !owned && tier > progress.tier;
    const poor = !owned && !locked && progress.credits < p.price;
    const state = p.id === mountedId ? 'mounted' : (owned ? 'owned' : (locked ? 'locked' : (poor ? 'poor' : 'buy')));
    const tag = p.id === mountedId ? t('workshop.mounted') : (owned ? t('workshop.owned') : (locked ? t('workshop.tier', { tier }) : money(p.price)));
    return `<button class="ws-part ${state} ${p.id === this.sel ? 'on' : ''}" role="option" aria-selected="${p.id === this.sel}" data-part="${esc(p.id)}">
      <span class="ws-part-name">${esc(partName(p))}</span><span class="ws-part-info">${esc(this.#partInfo(p))}</span><span class="ws-part-tag">${esc(tag)}</span></button>`;
  }

  /** One line about a part: the numbers that matter for its slot */
  #partInfo(p) {
    const hp = `${t('loadout.stat.hp')} ${Math.round(p.hp)}`;
    if (p.section === 'legs') return `${hp} · ${t('loadout.stat.capacity')} ${p.capacity} · ${t('loadout.stat.speed')} ×${p.speedModifier}`;
    if (p.section === 'torso') return `${hp} · ${t('loadout.stat.mass')} ${p.mass}`;
    const w = p.weapon ? `${weaponTypeName(p.weapon.type)} ${p.weapon.dps}` : t('loadout.noWeapon');
    return `${w} · ${hp} · ${t('loadout.stat.mass')} ${p.mass}`;
  }

  #fillDetail(part, active, progress) {
    const action = this.#q('action');
    const detail = this.#q('detail');
    if (!part) { detail.innerHTML = ''; action.disabled = true; action.textContent = t('workshop.mount'); return; }
    const d = this.data;
    const mountedId = active[this.slot];
    const owned = progress.owned.includes(part.id);
    let label = t('workshop.mount');
    let disabled = false;
    let reason = '';
    let kind = '';
    if (part.id === mountedId) { label = t('workshop.mounted'); disabled = true; }
    else if (owned) {
      const check = mountPart(structuredClone(progress), d.catalog, this.slot, part.id);   // a dry run on a copy
      if (!check.ok) { disabled = true; reason = t(`loadout.error.${check.code}`); kind = 'down'; }
    } else {
      const c = canBuy(progress, d.catalog, part.id, active.faction);
      label = t('workshop.buy', { price: money(part.price) });
      if (!c.ok) {
        disabled = true;
        kind = 'down';
        reason = c.code === 'tier' ? t('workshop.needTier', { tier: tierFor(part, active.faction) }) : t(`workshop.error.${c.code}`);
      }
    }
    action.textContent = label;
    action.disabled = disabled;
    detail.innerHTML = `<b>${esc(partName(part))}</b> <small>${esc(this.#partInfo(part))}</small>${reason ? `<div class="st-note ${kind}">${esc(reason)}</div>` : ''}`;
  }

  #fillSaves(progress, d) {
    const cells = [];
    for (let i = 0; i < PROGRESS_LIMITS.saveSlots; i++) {
      const s = progress.slots[i];
      const sum = s ? summarize(d.catalog, s) : null;
      const label = s ? `${s.name ? esc(s.name) : t('workshop.saveSlot', { n: i + 1 })} · ${esc(factionName(d.catalog, s.faction))}${sum ? ` · ${sum.power}` : ''}` : t('workshop.saveEmpty', { n: i + 1 });
      cells.push(`<div class="ws-save"><span>${label}</span>
        <button class="menu-btn" data-save="${i}">${t('workshop.save')}</button>
        <button class="menu-btn" data-load="${i}" ${s ? '' : 'disabled'}>${t('workshop.load')}</button></div>`);
    }
    this.#q('saves').innerHTML = cells.join('');
  }

  #ensurePreview(model) {
    const host = this.#q('preview');
    if (!host) return;
    this.preview ??= new WorkshopPreview(host);
    this.preview.setModel(model, MECH_PREVIEW.teamColor);
    this.preview.start();
  }

  #say(text, kind = '') {
    this.message = text;
    this.messageKind = kind;
    clearTimeout(this.messageTimer);
    this.messageTimer = setTimeout(() => { this.message = ''; if (this.isOpen) this.#fill(); }, WORKSHOP_UI.messageSeconds * MS);
  }

  // ------------------------------------------------------------------------------------------------------------- actions

  /** The main button: buy (and mount when it fits) or mount the selected part */
  #act() {
    const d = this.data;
    if (!d || !this.sel) return;
    const part = getPart(d.catalog, this.sel);
    if (!part) return;
    const progress = getProgress();
    if (progress.active[this.slot] === part.id) return;
    const name = partName(part);
    if (!progress.owned.includes(part.id)) {
      const bought = updateProgress((p) => buyPart(p, d.catalog, part.id, p.active.faction));
      if (!bought.ok) { this.#say(t(`workshop.error.${bought.code}`), 'down'); this.#fill(); return; }
      const mounted = updateProgress((p) => mountPart(p, d.catalog, this.slot, part.id));
      this.#say(mounted.ok ? t('workshop.boughtMounted', { part: name }) : t('workshop.bought', { part: name }), 'up');
    } else {
      const r = updateProgress((p) => mountPart(p, d.catalog, this.slot, part.id));
      if (r.ok) this.#say(t('workshop.mountedMsg', { part: name }), 'up');
      else this.#say(tr(`loadout.error.${r.code}`, r.code), 'down');
    }
    this.#fill();
  }

  #onClick(e) {
    const btn = e.target.closest('button');
    if (!btn || btn.disabled) return;
    const d = this.data;
    if (btn.dataset.slot) { this.slot = btn.dataset.slot; this.sel = null; this.#fill(); return; }
    if (btn.dataset.faction && d) {
      const r = updateProgress((p) => setFaction(p, d.catalog, btn.dataset.faction));
      this.sel = null;
      if (!r.ok) this.#say(t('workshop.error.faction'), 'down');
      else this.#say(t('workshop.factionChanged', { faction: factionName(d.catalog, btn.dataset.faction) }));
      this.#fill();
      return;
    }
    if (btn.dataset.part) { this.sel = btn.dataset.part; this.#fill(); return; }
    if (btn.dataset.save !== undefined && d) {
      const i = Number(btn.dataset.save);
      updateProgress((p) => saveSlot(p, i));
      this.#say(t('workshop.saved', { n: i + 1 }), 'up');
      this.#fill();
      return;
    }
    if (btn.dataset.load !== undefined && d) {
      const i = Number(btn.dataset.load);
      const r = updateProgress((p) => loadSlot(p, d.catalog, i));
      this.sel = null;
      this.#say(r.ok ? t(r.repaired ? 'workshop.loadedRepaired' : 'workshop.loaded', { n: i + 1 }) : t('workshop.error.invalid'), r.ok ? 'up' : 'down');
      this.#fill();
      return;
    }
    const ws = btn.dataset.ws;
    if (ws === 'back') this.navigate('hangar');
    else if (ws === 'action') this.#act();
  }

  // Up / Down part, Left / Right slot, Enter action (Esc = back is the menu's)
  #onKey(e) {
    if (!this.isOpen || e.defaultPrevented || e.repeat || !this.data || this.el.closest('[hidden]')) return;
    const progress = getProgress();
    if (!progress.active) return;
    const section = SLOT_SECTION[this.slot];
    if (e.code === 'ArrowDown' || e.code === 'ArrowUp') {
      const list = partsFor(this.data.catalog, progress.active.faction, section);
      const i = list.findIndex((p) => p.id === this.sel);
      const next = list[Math.min(list.length - 1, Math.max(0, (i < 0 ? 0 : i) + (e.code === 'ArrowDown' ? 1 : -1)))];
      if (next) { e.preventDefault(); this.sel = next.id; this.#fill(); }
    } else if (e.code === 'ArrowLeft' || e.code === 'ArrowRight') {
      const i = LOADOUT_SLOTS.indexOf(this.slot);
      this.slot = LOADOUT_SLOTS[(i + (e.code === 'ArrowRight' ? 1 : LOADOUT_SLOTS.length - 1)) % LOADOUT_SLOTS.length];
      this.sel = null;
      e.preventDefault();
      this.#fill();
    } else if (e.code === 'Enter' && !e.target.closest?.('button')) {
      e.preventDefault();
      this.#act();
    }
  }

  dispose() {
    this.close();
    this.el?.removeEventListener('click', this.onClick);
    this.el = null;
  }
}
