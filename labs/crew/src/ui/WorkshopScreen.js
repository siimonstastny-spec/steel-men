// STEEL MEN: Crew - workshop screen (block C6): pick a slot (legs, torso, left arm, right arm), browse the parts of the pilot's
// faction (shared + exclusive; [C14] the faction is the pilot's and fixed, no switch here) with price and a green / red comparison
// against the mounted part, buy, mount, save the loadout into one of PROGRESS_LIMITS.saveSlots (6) slots and load it back.
// [C66] The saves bar is one compact row: 6 slot chips (number, role icons, name - own or the default "<main role> <n>") and the
// buttons of the selected slot (Name = a small dialog, Save); a tap on a saved chip loads it at once (user 2026-12-11); role badges from src/loadout/roles.js; the top row shows the
// live badges of the active loadout.
// Mouse / touch: tap a part to select it (comparison), tap the action button (Buy / Mount). Keyboard: Up / Down part, Left / Right
// slot, Enter = action, Esc = back (the menu's). The preview shows the loadout with the models of block C2M.
// [C18] Row "Cosmetics": wear / take off the owned cosmetic items per slot (looks only); saved loadouts carry them.
// Rendered into [data-screen="workshop"]; own click handler by delegation (data-ws attributes).
//
//   const ws = new WorkshopScreen(sectionEl, { navigate });  ws.open(); ws.close(); ws.attach(el); ws.dispose();
import { LOADOUT_SLOTS, PROGRESS_LIMITS, SLOT_SECTION, WORKSHOP_UI } from '../config/loadout.js';
import { getActivePilot, getCosmetics, getProgress, updateProgress } from '../core/Profile.js';   // [C18] getCosmetics: owned by the device
import { getPart, partsFor } from '../loadout/catalog.js';
import { compareSummaries, loadoutParts, sameLoadout, summarize } from '../loadout/loadout.js';
import { buyPart, buyRequirement, canBuy, loadSlot, mountPart, renameSlot, saveSlot } from '../loadout/progress.js';
import { loadoutRoles, roleIcon } from '../loadout/roles.js';   // [C66] role badges
import { levelFromXp } from '../progression/progression.js';   // [C15] pilot level for the level gate
import { getLanguage, t } from '../i18n/i18n.js';
import { ensureHangarData } from './HangarContext.js';
import { compareHtml, esc, money, partName, roleBadgesHtml, roleText, savedLoadoutName, slotName, summaryHtml, tr, weaponTypeName } from './HangarFormat.js';
import { PREVIEW_OWN_PAINT, WorkshopPreview } from './WorkshopPreview.js';   // [C136] the active pilot's paint
import { pilotHeadHtml } from './PilotFormat.js';   // [C14] pilot name and faction in the heading
import { choiceDialog } from './ChoiceDialog.js';   // [C66] confirm loading over an unsaved active loadout
import { multText } from './PilotXpSummary.js';   // [C16 QA] "×0,9" in the language's number format (legs speed)
import { cosmeticFitsFaction, getCosmetic, usedCosmeticSlots } from '../cosmetics/catalog.js';
import { mountCosmetic, wornCosmetic } from '../cosmetics/loadout.js';
import { cosmeticName, cosmeticSlotName } from './CosmeticsFormat.js';
import { keyLabel, resolveKeybindings } from './SettingsKeybindings.js';   // [C85 fix] slot key labels (Q / E remapped)

const MS = 1000;
const WORKSHOP_AUX_JOIN = ' · ';   // [C85] separator of the slot weapon's notes (stands only, homing, stun, ...)

let numFormat = null;   // [C85] { lang, format } - rebuilt when the language changes (like PilotXpSummary multText)

/** [C85] A plain number in the language's format ("11,2" cs / "11.2" en); the caller rounds it first */
function numText(v) {
  const lang = getLanguage();
  if (numFormat?.lang !== lang) {
    let format;
    try { format = new Intl.NumberFormat(lang, { maximumFractionDigits: Math.max(0, Math.round(Math.log10(WORKSHOP_UI.abilityRound))) }); } catch { format = null; }
    numFormat = { lang, format };
  }
  return numFormat.format ? numFormat.format.format(v) : String(v);
}

/** [C66 QA B1] Same worn cosmetics ({ slot: id }; missing / empty = none) - sameLoadout compares only the parts */
function sameWorn(a, b) {
  const ca = a?.cosmetics ?? {};
  const cb = b?.cosmetics ?? {};
  const keys = new Set([...Object.keys(ca), ...Object.keys(cb)]);
  for (const k of keys) if ((ca[k] ?? null) !== (cb[k] ?? null)) return false;
  return true;
}

export class WorkshopScreen {
  constructor(el, { navigate }) {
    this.navigate = navigate;
    this.data = null;
    this.error = '';
    this.isOpen = false;
    this.slot = LOADOUT_SLOTS[0];
    this.sel = null;              // part id selected in the list (the candidate)
    this.cosFocus = null;         // [C18] cosmetic slot the preview camera looks at (null = the whole mech)
    this.message = '';
    this.messageKind = '';
    this.messageTimer = 0;
    this.preview = null;
    this.el = null;
    this.saveSel = null;          // [C66] saved slot picked in the bar (null = the one of the active loadout / first empty)
    this.nameDialog = null;       // [C66] { el, onKey } of the open name dialog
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
    this.cosFocus = null;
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
    this.#closeNameDialog();   // [C66]
    clearTimeout(this.messageTimer);
    this.preview?.dispose();
    this.preview = null;
  }

  // ------------------------------------------------------------------------------------------------------------- layout

  #build() {
    this.preview?.dispose();
    this.preview = null;
    this.el.innerHTML = `
      <h2>${t('workshop.title')} <span data-role="pilot"></span></h2>
      <div class="hg-top" data-role="top"></div>
      <div class="ws-main">
        <div class="ws-left">
          <div class="mech-preview" data-role="preview"></div>
          <div class="hg-stats" data-role="stats"></div>
          <div class="ws-cos" data-role="cosmetics"></div>
        </div>
        <div class="ws-right">
          <div class="tabs ws-slots" data-role="slots" role="tablist"></div>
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
    const d = this.data;
    this.#q('pilot').innerHTML = pilotHeadHtml(getActivePilot(), d?.catalog);   // [C14]
    this.#q('top').innerHTML = `<span>${t('hangar.credits')}: <b>${money(progress.credits)}</b></span>`   // [C90] no tier any more
      + (d?.progression ? `<span>${t('workshop.pilotLevel')}: <b>${this.#gate().level}</b></span>` : '')   // [C15]
      + (d && progress.active ? `<span class="ws-roles-live">${roleBadgesHtml(d.catalog, loadoutRoles(d.catalog, progress.active))}</span>` : '');   // [C66] live badges
    const msg = this.#q('msg');
    msg.textContent = this.error ? t('hangar.error', { error: this.error }) : this.message;
    msg.className = `ws-msg ${this.error ? 'down' : this.messageKind}`;
    if (!d || !progress.active) {
      for (const role of ['stats', 'slots', 'parts', 'detail', 'saves', 'cosmetics']) this.#q(role).innerHTML = '';
      if (!this.error) this.#q('parts').innerHTML = `<p class="menu-muted">${t('hangar.loading')}</p>`;
      return;
    }
    const active = progress.active;
    const mounted = loadoutParts(d.catalog, active);
    if (!this.sel || getPart(d.catalog, this.sel)?.section !== SLOT_SECTION[this.slot]) this.sel = active[this.slot];

    // slots (tabs)
    this.#q('slots').innerHTML = LOADOUT_SLOTS.map((s) => `<button class="tab ${s === this.slot ? 'on' : ''}" role="tab" aria-selected="${s === this.slot}" data-slot="${s}">
      <span>${slotName(s)}</span><small>${mounted[s] ? esc(partName(mounted[s])) : '-'}</small></button>`).join('');
    // parts of the slot for the pilot's faction (shared + exclusive)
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
    this.#fillCosmetics(active, d);   // [C18]
    if (current) this.#ensurePreview(current.model, active.cosmetics ?? null, active);
  }

  /**
   * [C18] Row "Cosmetics": per slot that has items, the owned items the faction can wear + "None"; the worn one is marked.
   * Tap = wear it (None = take it off). The saved loadouts carry what is worn.
   */
  #fillCosmetics(active, d) {
    const host = this.#q('cosmetics');
    const cat = d.cosmetics;
    const slots = usedCosmeticSlots(cat);
    if (!cat || slots.length === 0) { host.innerHTML = ''; return; }
    const owned = getCosmetics().owned;
    const rows = slots.map((slot) => {
      const worn = wornCosmetic(active, slot);
      const items = owned.map((id) => getCosmetic(cat, id)).filter((it) => it && it.slot === slot && cosmeticFitsFaction(it, active.faction));
      const chip = (id, label) => `<button class="ws-cos-item ${worn === id ? 'on' : ''}" aria-pressed="${worn === id}" data-cos-slot="${esc(slot)}" data-cos-item="${esc(id ?? '')}">${esc(label)}</button>`;
      return `<div class="ws-cos-row"><span class="ws-cos-slot">${esc(cosmeticSlotName(slot))}</span>
        <div class="ws-cos-items">${chip(null, t('workshop.cosmetic.none'))}${items.map((it) => chip(it.id, cosmeticName(it))).join('')}</div></div>`;
    });
    const none = owned.every((id) => !getCosmetic(cat, id)) ? `<small class="menu-muted">${t('workshop.cosmetic.noneOwned')}</small>` : '';
    host.innerHTML = `<div class="ws-cos-head"><span>${t('workshop.cosmetics')}</span><button class="menu-btn" data-ws="shop">${t('workshop.cosmetic.shop')}</button></div>${rows.join('')}${none}`;
  }

  /** [C18] Wears an item in a slot of the active loadout (id '' = take it off) */
  #wearCosmetic(slot, id) {
    const d = this.data;
    if (!d?.cosmetics) return;
    const item = id ? getCosmetic(d.cosmetics, id) : null;
    const owned = getCosmetics().owned;
    this.cosFocus = slot;   // the preview zooms to the slot (back to the whole mech on a part slot / part choice)
    const r = updateProgress((p) => mountCosmetic(p, d.cosmetics, slot, item ? item.id : null, owned));
    if (!r.ok) this.#say(t(`cosmetics.error.${r.code}`), 'down');
    else this.#say(item ? t('workshop.cosmetic.mounted', { item: cosmeticName(item) }) : t('workshop.cosmetic.removed'), 'up');
    this.#fill();
  }

  /** [C15] Level gate of the active pilot for canBuy: { progression, level } (no progression data: null = no level check) */
  #gate() {
    const prog = this.data?.progression;
    return prog ? { progression: prog, level: levelFromXp(prog, getActivePilot()?.xp ?? 0).level } : null;
  }

  #partRow(p, active, progress) {
    const mountedId = active[this.slot];
    const owned = progress.owned.includes(p.id);
    const gate = this.#gate();
    const need = buyRequirement(this.data.catalog, p, active.faction, gate);   // [C15] pilot level ([C90] the only rule)
    const locked = !owned && gate !== null && gate.level < need.value;
    const poor = !owned && !locked && progress.credits < p.price;
    const state = p.id === mountedId ? 'mounted' : (owned ? 'owned' : (locked ? 'locked' : (poor ? 'poor' : 'buy')));
    const lockTag = t('workshop.level', { n: need.value });   // "from level N"
    const tag = p.id === mountedId ? t('workshop.mounted') : (owned ? t('workshop.owned') : (locked ? lockTag : money(p.price)));
    return `<button class="ws-part ${state} ${p.id === this.sel ? 'on' : ''}" role="option" aria-selected="${p.id === this.sel}" data-part="${esc(p.id)}">
      <span class="ws-part-name">${esc(partName(p))}</span><span class="ws-part-info">${esc(this.#partInfo(p))}</span><span class="ws-part-tag">${esc(tag)}</span></button>`;
  }

  /** One line about a part: the numbers that matter for its slot */
  #partInfo(p) {
    const hp = `${t('loadout.stat.hp')} ${Math.round(p.hp)}`;
    if (p.section === 'legs') return `${hp} · ${t('loadout.stat.capacity')} ${p.capacity} · ${t('loadout.stat.speed')} ${multText(p.speedModifier)}`;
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
      const c = canBuy(progress, d.catalog, part.id, active.faction, this.#gate());   // [C15] level gate
      label = t('workshop.buy', { price: money(part.price) });
      if (!c.ok) {
        disabled = true;
        kind = 'down';
        if (c.code === 'level') reason = t('workshop.needLevel', { n: c.need.value });
        else reason = t(`workshop.error.${c.code}`);
      }
    }
    action.textContent = label;
    action.disabled = disabled;
    detail.innerHTML = `<b>${esc(partName(part))}</b> <small>${esc(this.#partInfo(part))}</small>`
      + this.#abilityRows(part).map((r) => `<div class="st-note">${esc(r)}</div>`).join('')
      + `${reason ? `<div class="st-note ${kind}">${esc(reason)}</div>` : ''}`;
  }

  /**
   * [C83] Lines about the part's passive abilities (catalog part.abilities in Crew units, hover legs, a shield-bash arm):
   * i18n workshop.ability.*; [C86] active abilities (workshop.act.*) after the slot weapon.
   */
  #abilityRows(part) {
    const pct = (v) => Math.round(v * WORKSHOP_UI.percentScale);
    // [C85] in the language's number format ("11,2/s" in Czech, like multText), not the JS decimal point
    const n = (v) => numText(Math.round(v * WORKSHOP_UI.abilityRound) / WORKSHOP_UI.abilityRound);
    const types = (a) => {
      const list = Array.isArray(a.absorbs) ? a.absorbs : ['physical', 'energy'];
      const key = list.includes('physical') && list.includes('energy') ? 'both' : (list.includes('energy') ? 'energy' : 'physical');
      return t(`workshop.ability.types.${key}`);
    };
    const rows = [];
    for (const a of part.abilities ?? []) {
      if (a.type === 'shield') {
        rows.push(t('workshop.ability.shield', { capacity: n(a.capacity), regen: n(a.regenPerSecond ?? 0), types: types(a) }));
      } else if (a.type === 'areaShield') {
        rows.push(t('workshop.ability.areaShield',
          { capacity: n(a.capacity), radius: n(a.radius ?? 0), regen: n(a.regenPerSecond ?? 0), types: types(a) }));
      } else if (a.type === 'guard') {
        rows.push(t('workshop.ability.guard',
          { physical: pct(1 - (a.damageTaken?.physical ?? 1)), energy: pct(1 - (a.damageTaken?.energy ?? 1)) }));
      } else if (a.type === 'evasion') {
        rows.push(t('workshop.ability.evasion', { value: pct(a.value ?? 0) }));
      } else if (a.type === 'regen') {
        rows.push(t('workshop.ability.regen', { hp: n(a.hpPerSecond ?? 0), delay: n(a.outOfCombatDelay ?? 0) }));
      } else if (a.type === 'deflect') {
        rows.push(t(a.beams ? 'workshop.ability.deflectBeams' : 'workshop.ability.deflect', { chance: pct(a.chance ?? 0) }));
      } else if (a.type === 'damageBonus') {
        const p = { pct: pct((a.multiplier ?? 1) - 1) };
        rows.push(t(a.weaponClass === 'ranged' ? 'workshop.ability.damageBonusRanged' : 'workshop.ability.damageBonus', p));
      }
    }
    if (part.shieldArm) rows.push(t('workshop.ability.shieldBash'));
    if (part.hover) {
      const h = part.hover;
      // strafeSpeedFactor null = the base side step (catalog.js hoverOf): shown as a dash
      const side = h.strafeSpeedFactor != null ? multText(h.strafeSpeedFactor) : WORKSHOP_UI.missingValue;
      rows.push(t('workshop.ability.hover', { side, back: multText(h.reverseSpeedFactor), pivot: multText(h.pivotTurnFactor) }));
    }
    const aw = part.auxWeapon;   // [C85] torso / legs slot weapon (Q / E): damage, burst, range, reload, ammo per life
    if (aw) {
      // [C85 fix, review defect 6] the slot's key from the (remapped) bindings; none bound = the label without a key
      const key = keyLabel(resolveKeybindings()[part.section === SLOT_SECTION.legs ? 'ability2' : 'ability1']?.find((c) => !!c) ?? '');
      rows.push(t('workshop.aux.line', {
        slot: key ? t(`workshop.aux.slot.${part.section}`, { key }) : t(`workshop.aux.slotNoKey.${part.section}`),
        kind: t(`arena.aux.kind.${aw.behavior}`),
        damage: n(aw.damage),
        burst: aw.burst > 1 ? t('workshop.aux.burst', { n: aw.burst }) : '',
        range: n(aw.range),
        cooldown: n(aw.cooldown),
        ammo: aw.ammo,
      }));
      const notes = [];
      if (aw.stopsToFire) notes.push(t('workshop.aux.stops'));
      if (aw.homing) notes.push(t('workshop.aux.homing'));
      if (aw.stun > 0) notes.push(t('workshop.aux.stun', { s: n(aw.stun) }));
      if (aw.splash > 0) notes.push(t('workshop.aux.splash', { r: n(aw.splash) }));
      if (aw.minRange > 0) notes.push(t('workshop.aux.minRange', { m: n(aw.minRange) }));
      if (notes.length > 0) rows.push(notes.join(WORKSHOP_AUX_JOIN));
    }
    // [C86] active abilities of a torso / legs part on its slot key (a slot weapon wins: no ability row then) and the
    // passive detection (Recon); catalog numbers in Crew units (data/loadout.json abilities.active)
    const slotOf = () => {
      const key = keyLabel(resolveKeybindings()[part.section === SLOT_SECTION.legs ? 'ability2' : 'ability1']?.find((c) => !!c) ?? '');
      return key ? t(`workshop.act.slot.${part.section}`, { key }) : t(`workshop.act.slotNoKey.${part.section}`);
    };
    const slotPart = part.section === SLOT_SECTION.legs || part.section === SLOT_SECTION.torso;
    for (const a of part.abilities ?? []) {
      if (a.type === 'detection') { rows.push(t('workshop.act.detection', { radius: n(a.radius ?? 0) })); continue; }
      if (!slotPart || aw) continue;
      if (a.type === 'flight') {
        rows.push(t('workshop.act.flight', { slot: slotOf(), range: n(a.range ?? 0), height: n(a.height ?? 0), cooldown: n(a.cooldown ?? 0) }));
      } else if (a.type === 'hopRun') {
        rows.push(t('workshop.act.hopRun', { slot: slotOf(), range: n(a.range ?? 0), height: n(a.height ?? 0) }));
      } else if (a.type === 'charge') {
        const d = (a.hitDamage?.physical ?? 0) + (a.hitDamage?.energy ?? 0);
        rows.push(t('workshop.act.charge', { slot: slotOf(), range: n(a.range ?? 0), damage: n(d), cooldown: n(a.cooldown ?? 0) }));
      } else if (a.type === 'cloak') {
        rows.push(t('workshop.act.cloak', { slot: slotOf(), duration: n(a.duration ?? 0), cooldown: n(a.cooldown ?? 0) }));
        const notes = [t(a.whileMoving ? 'workshop.act.cloakMoving' : 'workshop.act.cloakStanding')];
        if (a.breaksOnAttack) notes.push(t('workshop.act.breaksOnAttack'));
        rows.push(notes.join(WORKSHOP_AUX_JOIN));
      }
    }
    return rows;
  }

  /** [C66] Selected saved slot: the user's pick, else the slot equal to the active loadout, else the first empty one, else 0 */
  #saveIndex(progress) {
    const n = PROGRESS_LIMITS.saveSlots;
    if (Number.isInteger(this.saveSel) && this.saveSel >= 0 && this.saveSel < n) return this.saveSel;
    const same = progress.slots.findIndex((s) => s && progress.active && sameLoadout(s, progress.active));
    const empty = progress.slots.findIndex((s) => !s);
    return same >= 0 ? same : (empty >= 0 ? empty : 0);
  }

  /**
   * Saved loadouts ([C66 QA] compact: one row): 6 slot chips (number, role icons, name - own or the default "<main role> <n>") and
   * the buttons of the selected slot: Name (dialog), Save (no Load button: a tap on a saved chip loads it, #pickSaved); on wide
   * screens also its role badges + power.
   */
  #fillSaves(progress, d) {
    const sel = this.#saveIndex(progress);
    const chips = [];
    for (let i = 0; i < PROGRESS_LIMITS.saveSlots; i++) {
      const s = progress.slots[i];
      const same = s && progress.active && sameLoadout(s, progress.active);
      const roles = s ? loadoutRoles(d.catalog, s) : [];
      const name = s ? savedLoadoutName(d.catalog, s, i) : '';
      const icons = roles.map((id) => roleIcon(d.catalog, id)).join('');
      const title = s ? `${name} · ${roleText(d.catalog, roles)}` : t('workshop.saveEmpty', { n: i + 1 });
      chips.push(`<button class="ws-save ${i === sel ? 'sel' : ''} ${same ? 'on' : ''} ${s ? '' : 'empty'} ${s?.name ? '' : 'dflt'}" data-save-sel="${i}"
        aria-pressed="${i === sel}" title="${esc(title)}"><span class="ws-save-n">${i + 1}</span><i aria-hidden="true">${esc(icons)}</i><span class="ws-save-label">${s ? esc(name) : '–'}</span></button>`);
    }
    const s = progress.slots[sel];
    const sum = s ? summarize(d.catalog, s) : null;
    const info = s ? `${roleBadgesHtml(d.catalog, loadoutRoles(d.catalog, s))}${sum ? `<small>${t('loadout.stat.power')} ${sum.power}</small>` : ''}` : '';
    this.#q('saves').innerHTML = `<div class="ws-save-chips" role="group">${chips.join('')}</div>
      <div class="ws-save-acts"><span class="ws-save-info">${info}</span>
        <button class="menu-btn" data-ws="rename" ${s ? '' : 'disabled'} title="${esc(t('workshop.slotNameEdit'))}">✎<span class="ws-save-btn-text"> ${t('workshop.slotNameEdit')}</span></button>
        <button class="menu-btn" data-save="${sel}">${t('workshop.save')}</button></div>`;
  }

  /**
   * [C66, user 2026-12-11] Tap on a slot chip: an empty slot is only selected (the active loadout stays, to be saved into it);
   * a saved slot is selected AND loaded at once (parts, cosmetics, preview; loadSlot repairs invalid parts). The active loadout is
   * a working copy: loading replaces it; only when it is saved in no slot (its changes would be lost) a short confirmation comes.
   */
  async #pickSaved(i) {
    const d = this.data;
    const progress = getProgress();
    const saved = progress.slots[i];
    this.saveSel = i;
    // [C66 QA B1] same parts AND same cosmetics = nothing to load; same parts with other cosmetics still loads (no confirm: parts kept)
    if (!d || !saved || (progress.active && sameLoadout(saved, progress.active) && sameWorn(saved, progress.active))) { this.#fill(); return; }
    const unsaved = progress.active && !progress.slots.some((s) => s && sameLoadout(s, progress.active));
    if (unsaved) {
      this.#fill();   // the chip shows as selected under the dialog
      const choice = await choiceDialog({ messageKey: 'workshop.slotLoadConfirm', params: { name: savedLoadoutName(d.catalog, saved, i) },
        choices: [{ id: 'cancel', labelKey: 'common.cancel' }, { id: 'load', labelKey: 'workshop.load' }], cancelId: 'cancel', defaultId: 'load' });
      if (choice !== 'load' || !this.isOpen) { if (this.isOpen) this.#fill(); return; }
    }
    this.#loadSaved(i);
  }

  /** Loads saved slot i as the active loadout ([C18] worn cosmetics repaired too) */
  #loadSaved(i) {
    const d = this.data;
    const cosmetics = d.cosmetics ? { catalog: d.cosmetics, owned: getCosmetics().owned } : null;
    const r = updateProgress((p) => loadSlot(p, d.catalog, i, cosmetics));
    this.sel = null;
    this.cosFocus = null;   // [C66 QA] the preview camera back on the whole mech (a cosmetic pick zoomed it to its slot)
    this.#say(r.ok ? t(r.repaired ? 'workshop.loadedRepaired' : 'workshop.loaded', { n: i + 1 }) : t('workshop.error.invalid'), r.ok ? 'up' : 'down');
    this.#fill();
  }

  /**
   * [C66 QA] Name dialog of a saved slot (own layer on document.body, top of the screen so a phone keyboard does not hide it):
   * one text field (max PROGRESS_LIMITS.nameMaxLength), placeholder = the default name; OK / Enter = rename, Cancel / Esc / backdrop
   * = nothing. Empty name = the default name of the main role.
   */
  #openNameDialog(i) {
    const d = this.data;
    const s = getProgress().slots[i];
    if (!d || !s) return;
    this.#closeNameDialog();
    const dlg = document.createElement('div');
    dlg.className = 'confirm-backdrop ws-name-backdrop';
    dlg.innerHTML = `<div class="confirm-dialog p9 sym ws-name-dialog" role="dialog" aria-modal="true">
      <p>${esc(t('workshop.slotNameTitle', { n: i + 1 }))}</p>
      <input class="ws-save-name" type="text" data-name="${i}" maxlength="${PROGRESS_LIMITS.nameMaxLength}" value="${esc(s.name ?? '')}"
        placeholder="${esc(savedLoadoutName(d.catalog, { ...s, name: '' }, i))}" aria-label="${esc(t('workshop.slotNameLabel', { n: i + 1 }))}"
        autocomplete="off" autocapitalize="sentences" spellcheck="false" enterkeyhint="done">
      <small class="menu-muted">${esc(t('workshop.slotNameHint', { max: PROGRESS_LIMITS.nameMaxLength }))}</small>
      <div class="confirm-buttons"><button type="button" data-name-act="cancel">${t('common.cancel')}</button>
        <button type="button" data-name-act="ok">${t('workshop.slotNameOk')}</button></div></div>`;
    const input = dlg.querySelector('input');
    const close = () => this.#closeNameDialog();
    const commit = () => {
      const r = updateProgress((p) => renameSlot(p, i, input.value));
      if (!r.ok) { this.#say(t('workshop.slotNameInvalid', { max: PROGRESS_LIMITS.nameMaxLength }), 'down'); this.#fill(); input.focus(); return; }
      const saved = getProgress().slots[i];
      this.#say(saved?.name ? t('workshop.slotNameSaved', { name: saved.name }) : t('workshop.slotNameCleared', { n: i + 1 }), 'up');
      close();
      this.#fill();
    };
    const onKey = (e) => {
      if (e.key === 'Enter' || e.code === 'Enter' || e.code === 'NumpadEnter') {   // e.key: phone keyboards may send no code
        if (e.target?.dataset?.nameAct === 'cancel') close(); else commit();
      }
      else if (e.key === 'Escape' || e.code === 'Escape') close();
      else return;
      e.preventDefault();      // MainMenu ignores a handled Esc (no "back")
      e.stopPropagation();     // the workshop keys (Enter = buy / mount) do not see it
    };
    dlg.addEventListener('click', (e) => {
      const act = e.target.closest?.('[data-name-act]')?.dataset.nameAct;
      if (act === 'ok') commit();
      else if (act === 'cancel' || e.target === dlg) close();
    });
    window.addEventListener('keydown', onKey, true);
    document.body.appendChild(dlg);
    this.nameDialog = { el: dlg, onKey };
    input.focus();
    input.select();
  }

  #closeNameDialog() {
    if (!this.nameDialog) return;
    window.removeEventListener('keydown', this.nameDialog.onKey, true);
    this.nameDialog.el.remove();
    this.nameDialog = null;
  }

  #ensurePreview(model, cosmetics = null, loadout = null) {
    const host = this.#q('preview');
    if (!host) return;
    this.preview ??= new WorkshopPreview(host);
    this.preview.setCosmetics(cosmetics);   // [C18] before setModel: a new model wears them at once
    this.preview.setFocus(this.cosFocus);   // [C18] a piece just worn / taken off: the camera looks at its slot
    this.preview.setModel(model, PREVIEW_OWN_PAINT, loadout);   // [C62] the loadout's V2 parts; [C136] in the pilot's paint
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
      const gate = this.#gate();   // [C15] read before updateProgress (the pilot is not changed by buying)
      const bought = updateProgress((p) => buyPart(p, d.catalog, part.id, p.active.faction, gate));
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
    if (btn.dataset.slot) { this.slot = btn.dataset.slot; this.sel = null; this.cosFocus = null; this.#fill(); return; }
    if (btn.dataset.part) { this.sel = btn.dataset.part; this.cosFocus = null; this.#fill(); return; }
    if (btn.dataset.saveSel !== undefined) { this.#pickSaved(Number(btn.dataset.saveSel)); return; }   // [C66] pick (and load) a saved slot
    if (btn.dataset.ws === 'rename') { this.#openNameDialog(this.#saveIndex(getProgress())); return; }             // [C66] name dialog
    if (btn.dataset.save !== undefined && d) {
      const i = Number(btn.dataset.save);
      updateProgress((p) => saveSlot(p, i));
      this.#say(t('workshop.saved', { n: i + 1 }), 'up');
      this.#fill();
      return;
    }
    if (btn.dataset.cosSlot !== undefined && d) { this.#wearCosmetic(btn.dataset.cosSlot, btn.dataset.cosItem); return; }   // [C18]
    const ws = btn.dataset.ws;
    if (ws === 'back') this.navigate('hangar');
    else if (ws === 'shop') this.navigate('cosmetics');   // [C18] the cosmetics shop
    else if (ws === 'action') this.#act();
  }

  // Up / Down part, Left / Right slot, Enter action (Esc = back is the menu's)
  #onKey(e) {
    if (!this.isOpen || e.defaultPrevented || e.repeat || !this.data || this.el.closest('[hidden]')) return;
    if (e.target?.matches?.('input, textarea')) return;   // [C66] typing a slot name: the arrows move the caret, not the parts
    const progress = getProgress();
    if (!progress.active) return;
    const section = SLOT_SECTION[this.slot];
    if (e.code === 'ArrowDown' || e.code === 'ArrowUp') {
      const list = partsFor(this.data.catalog, progress.active.faction, section);
      const i = list.findIndex((p) => p.id === this.sel);
      const next = list[Math.min(list.length - 1, Math.max(0, (i < 0 ? 0 : i) + (e.code === 'ArrowDown' ? 1 : -1)))];
      if (next) { e.preventDefault(); this.sel = next.id; this.cosFocus = null; this.#fill(); }
    } else if (e.code === 'ArrowLeft' || e.code === 'ArrowRight') {
      const i = LOADOUT_SLOTS.indexOf(this.slot);
      this.slot = LOADOUT_SLOTS[(i + (e.code === 'ArrowRight' ? 1 : LOADOUT_SLOTS.length - 1)) % LOADOUT_SLOTS.length];
      this.sel = null;
      this.cosFocus = null;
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
