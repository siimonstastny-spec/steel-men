// STEEL MEN: Crew - the choice after a campaign mission and the ending (block C93). A full screen over the arena / menu: the
// speaker of the choice (who it is about / who gives the order: data/campaign.json `choice.speaker`), a short situation text,
// the mercenary and two (up to CAMPAIGN_LIMITS.maxOptions) options, each with the mercenary's line. No time limit and no way to
// close it without choosing (Esc and the backdrop do nothing). Mouse, touch, keys (arrows / WASD + Enter / Space) and a gamepad
// (d-pad / stick + A) - the menu keys are fixed like every dialog (CAMPAIGN_CHOICE.keys).
//
//   const optionId = await showCampaignChoice(mission, { data, save });   // = C92's hook onMissionChoice(mission)
//   const endingId = await showCampaignEnding({ data, save });             // the last choice (outline 9a) + the epilogue card
//
// mission = a cleaned mission (C91, `choice` = choice id) or its id. data = loadCampaign() result (default: loaded here),
// save = profile.campaign (default getCampaign()). The speakers come from the raw data (cleanCampaign does not keep them):
// `choice.speaker`, `choice.options[].speaker` (optional), `ending.speaker`, `ending.options[].speaker`.
// Texts (i18n): campaign.choice.<id>.title / .situation, campaign.choice.<id>.<option>.name / .line (C91; the mercenary's line
// may have .m / .f forms), campaign.endingChoice.title / .situation, campaign.ending.<option>.name / .line / .epilogue.
import { CAMPAIGN_CHOICE, CAMPAIGN_RADIO } from '../config/campaignUi.js';   // [C93] -> src/config.js once re-exported
import { PORTRAIT_IMAGE_BASE } from '../config/portraits.js';
import { getCampaign } from '../core/Profile.js';
import { getMission } from '../campaign/campaign.js';
import { loadCampaign, loadCampaignData } from '../campaign/data.js';
import { portraitFaceHtml } from '../portraits/html.js';
import { t } from '../i18n/i18n.js';
import { resolveSpeaker, speakerText, validSpeaker } from '../view/campaign/speakers.js';
import { choiceTitle, missionCode, missionName, optionName, endingName } from './CampaignFormat.js';
import { esc, tr } from './HangarFormat.js';

let queue = Promise.resolve();
// [C101 review 1.2] the screen open now: { close() } (null = none) - closeCampaignChoice() ends it from outside
let current = null;

/**
 * [C101 review 1.2] Closes the open choice / ending / epilogue screen at once (the menu or the lab goes away while it is
 * open): its key listener and gamepad loop end; a choice resolves with its first option, the epilogue resolves.
 */
export function closeCampaignChoice() {
  closedGen++;   // a flow still running (the ending -> its epilogue) opens nothing more
  current?.close();
}
let closedGen = 0;

/** Speakers of a choice / the ending from the raw data: { speaker, options: { optionId: speaker } } (unknown = nulls) */
export function choiceSpeakersOf(raw, choiceId) {
  const out = { speaker: null, options: {} };
  let c = null;
  if (raw?.ending?.id === choiceId) c = raw.ending;
  else for (const m of Array.isArray(raw?.missions) ? raw.missions : []) if (m?.choice?.id === choiceId) { c = m.choice; break; }
  if (!c) return out;
  if (validSpeaker(c.speaker)) out.speaker = c.speaker;
  for (const o of Array.isArray(c.options) ? c.options : []) if (typeof o?.id === 'string' && validSpeaker(o.speaker)) out.options[o.id] = o.speaker;
  return out;
}

async function rawSpeakers(choiceId) {
  try { return choiceSpeakersOf(await loadCampaignData(), choiceId); } catch { return { speaker: null, options: {} }; }
}

/**
 * The choice after a mission. Resolves with the option id the player took (the caller passes it to applyMissionResult as
 * `choice`). A mission without a choice resolves null at once.
 * context: { data?, save?, speaker? (overrides the data), base? (image prefix, dev pages '../'), root? (default body) }
 */
export function showCampaignChoice(mission, context = {}) {
  const gen = closedGen;
  const run = queue.then(async () => {
    if (gen !== closedGen) return null;   // [C93 review] closeCampaignChoice() while it waited in the queue: opens nothing
    const data = context.data ?? await loadCampaign();
    const m = typeof mission === 'string' ? getMission(data, mission) : mission;
    const choice = m?.choice ? data.choices?.[m.choice] : null;
    if (!choice) return null;
    const sp = await rawSpeakers(choice.id);
    if (gen !== closedGen) return null;
    return openScreen({
      kind: 'choice',
      data,
      save: context.save ?? getCampaign?.() ?? null,
      base: context.base ?? PORTRAIT_IMAGE_BASE,
      root: context.root ?? document.body,
      speaker: context.speaker ?? sp.speaker,
      kicker: `${missionCode(m)} · ${missionName(m.id)}`,
      title: choiceTitle(choice.id),
      situation: tr(`campaign.choice.${choice.id}.situation`, ''),
      options: choice.options.map((o) => ({ id: o.id, speaker: sp.options[o.id] ?? null, name: optionName(choice.id, o.id),
        lineKey: `campaign.choice.${choice.id}.${o.id}.line` })),
    });
  });
  queue = run.catch(() => null);
  return run;
}

/** C92's hook name */
export const onMissionChoice = (mission, context) => showCampaignChoice(mission, context);

/**
 * The ending (outline 9a): stay on Venus / fly with Kowacz, then the epilogue card (its text, the finale reward portrait,
 * the credits lines, Continue). Resolves with the option id after Continue; null = the data has no ending.
 * The caller saves it (applyMissionResult(..., { ending }) / setCampaignEnding of C91).
 */
export function showCampaignEnding(context = {}) {
  const run = queue.then(async () => {
    const data = context.data ?? await loadCampaign();
    const ending = data.ending;
    if (!ending) return null;
    const gen = closedGen;   // [C101 review 1.2]
    const sp = await rawSpeakers(ending.id);
    const save = context.save ?? getCampaign?.() ?? null;
    const base = context.base ?? PORTRAIT_IMAGE_BASE;
    const root = context.root ?? document.body;
    const id = await openScreen({
      kind: 'ending', data, save, base, root,
      speaker: context.speaker ?? sp.speaker,
      kicker: t('campaign.endingChoice.kicker'),
      title: t('campaign.endingChoice.title'),
      situation: tr('campaign.endingChoice.situation', ''),
      options: ending.options.map((o) => ({ id: o, speaker: sp.options[o] ?? null, name: endingName(o), lineKey: `campaign.ending.${o}.line` })),
    });
    if (gen === closedGen) await openEpilogue({ id, data, save, base, root });   // closed from outside: no epilogue
    return id;
  });
  queue = run.catch(() => null);
  return run;
}

// ------------------------------------------------------------------------------------------------ the screen

const C = CAMPAIGN_CHOICE;
const now = () => (typeof performance !== 'undefined' ? performance.now() : 0) / 1000;   // UI only (not the simulation)

/** One choice screen; resolves with the chosen option id */
function openScreen(spec) {
  return new Promise((resolve) => {
    const { data, save, base } = spec;
    const who = spec.speaker ? resolveSpeaker(data, save, spec.speaker, { size: C.portraitPx, base }) : null;
    const merc = portraitFaceHtml(save?.portrait ?? null, { size: C.mercPortraitPx, base, title: t('campaign.mercenary') });
    const backdrop = document.createElement('div');
    backdrop.className = 'cmp-choice-backdrop';
    backdrop.style.zIndex = String(C.zIndex);
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.dataset.kind = spec.kind;
    const optionsHtml = spec.options.map((o) => {
      const face = o.speaker ? resolveSpeaker(data, save, o.speaker, { size: C.optionPortraitPx, base }).faceHtml : '';
      const line = speakerText(o.lineKey, CAMPAIGN_RADIO.merc, save);
      const lineHtml = line && line !== o.lineKey ? `<q class="cmp-choice-line">${esc(line)}</q>` : '';
      return `<button type="button" class="cmp-choice-opt" data-option="${esc(o.id)}">${face}<span class="cmp-choice-opt-text"><b>${esc(o.name)}</b>${lineHtml}</span></button>`;
    }).join('');
    backdrop.innerHTML = `
      <div class="cmp-choice p9 sym">
        <div class="cmp-choice-head">
          ${who ? `<div class="cmp-choice-who">${who.faceHtml}<span>${esc(who.name)}</span></div>` : ''}
          <div class="cmp-choice-text">
            <div class="cmp-choice-kicker">${esc(spec.kicker)}</div>
            <h2>${esc(spec.title)}</h2>
            ${spec.situation ? `<p class="cmp-choice-situation">${esc(spec.situation)}</p>` : ''}
          </div>
        </div>
        <div class="cmp-choice-merc">${merc}<span>${esc(t('campaign.choice.prompt'))}</span></div>
        <div class="cmp-choice-options">${optionsHtml}</div>
        <p class="cmp-choice-hint">${esc(t('campaign.choice.hint'))}</p>
      </div>`;
    const buttons = [...backdrop.querySelectorAll('.cmp-choice-opt')];
    const openedAt = now();
    let raf = 0;
    let padHeld = true;      // a button / direction held at the start counts only after release
    let padRepeat = 0;
    let lastPad = now();
    let closed = false;

    const ready = () => now() - openedAt >= C.openDelaySeconds;
    const close = (id) => {
      if (closed) return;
      closed = true;
      if (current === handle) current = null;
      window.removeEventListener('keydown', onKey, true);
      cancelAnimationFrame(raf);
      backdrop.remove();
      resolve(id);
    };
    const handle = { close: () => close(spec.options[0]?.id ?? null) };   // [C101 review 1.2]
    current = handle;
    const choose = (btn) => { if (btn && ready()) close(btn.dataset.option); };
    const focusAt = (i) => buttons[(i + buttons.length) % buttons.length]?.focus();
    const focusedIndex = () => buttons.indexOf(document.activeElement);
    const move = (d) => { const i = focusedIndex(); focusAt(i < 0 ? (d > 0 ? 0 : buttons.length - 1) : i + d); };

    for (const b of buttons) b.addEventListener('click', () => choose(b));
    const onKey = (e) => {
      const K = C.keys;
      if (K.prev.includes(e.code)) move(-1);
      else if (K.next.includes(e.code)) move(1);
      else if (K.confirm.includes(e.code)) { if (!e.repeat) { const i = focusedIndex(); if (i >= 0) choose(buttons[i]); else focusAt(0); } }
      else if (e.code === 'Tab') move(e.shiftKey ? -1 : 1);   // focus stays inside the screen
      else if (e.code !== 'Escape') return;                    // Esc: swallowed - the screen cannot be closed without a choice
      e.preventDefault();
      e.stopPropagation();
    };
    const P = C.pad;
    const padFrame = () => {
      if (!backdrop.isConnected) { handle.close(); return; }   // [C101 review 1.2] removed with its root: stop
      raf = requestAnimationFrame(padFrame);
      if (typeof navigator === 'undefined' || !navigator.getGamepads) return;
      const pads = navigator.getGamepads();
      let confirm = false, dir = 0;
      for (let i = 0; i < pads.length; i++) {
        const p = pads[i];
        if (!p || !p.connected) continue;
        if (p.buttons[P.confirm]?.pressed) confirm = true;
        for (let k = 0; k < P.prev.length; k++) if (p.buttons[P.prev[k]]?.pressed) dir = -1;
        for (let k = 0; k < P.next.length; k++) if (p.buttons[P.next[k]]?.pressed) dir = 1;
        const ax = p.axes[P.axis] ?? 0, ay = p.axes[P.axisY] ?? 0;
        const a = Math.abs(ax) > Math.abs(ay) ? ax : ay;
        if (dir === 0 && Math.abs(a) >= P.axisDead) dir = a < 0 ? -1 : 1;
      }
      const tNow = now();
      const dt = tNow - lastPad;
      lastPad = tNow;
      if (!confirm && dir === 0) { padHeld = false; padRepeat = 0; return; }
      if (padHeld) return;
      if (dir !== 0) {
        padRepeat -= dt;
        if (padRepeat <= 0) { move(dir); padRepeat = P.repeatSeconds; }
      } else padRepeat = 0;
      if (confirm && ready()) {
        const i = focusedIndex();
        if (i >= 0) choose(buttons[i]); else focusAt(0);
        padHeld = true;
      }
    };
    window.addEventListener('keydown', onKey, true);
    spec.root.appendChild(backdrop);
    buttons[0]?.focus();
    raf = requestAnimationFrame(padFrame);
  });
}

/** The epilogue card after the ending: its text, the finale reward portrait, the credits; resolves on Continue */
function openEpilogue({ id, data, save, base, root }) {
  return new Promise((resolve) => {
    const reward = data.finale?.reward ?? null;
    const backdrop = document.createElement('div');
    backdrop.className = 'cmp-choice-backdrop cmp-epilogue';
    backdrop.style.zIndex = String(C.zIndex);
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    const text = speakerText(`campaign.ending.${id}.epilogue`, CAMPAIGN_RADIO.merc, save);
    backdrop.innerHTML = `
      <div class="cmp-choice p9 sym">
        <div class="cmp-choice-kicker">${esc(t('campaign.endingChoice.kicker'))}</div>
        <h2>${esc(endingName(id))}</h2>
        <p class="cmp-choice-situation">${esc(text)}</p>
        ${reward ? `<div class="cmp-epilogue-reward">${portraitFaceHtml(reward, { size: C.endingRewardPx, base })}<span>${esc(t('campaign.endingChoice.reward'))}</span></div>` : ''}
        <div class="cmp-epilogue-credits"><b>${esc(t('credits.title'))}</b><span>${esc(t('credits.idea'))}</span><span>${esc(t('credits.creator'))}</span></div>
        <div class="menu-actions"><button type="button" class="menu-btn" data-action="continue">${esc(t('campaign.endingChoice.continue'))}</button></div>
      </div>`;
    const btn = backdrop.querySelector('[data-action="continue"]');
    const openedAt = now();
    let raf = 0;
    let padHeld = true;
    let closed = false;
    const end = () => {   // [C101 review 1.2] also from outside (closeCampaignChoice), without the open delay
      if (closed) return;
      closed = true;
      if (current === handle) current = null;
      window.removeEventListener('keydown', onKey, true);
      cancelAnimationFrame(raf);
      backdrop.remove();
      resolve();
    };
    const close = () => { if (now() - openedAt >= C.openDelaySeconds) end(); };
    const handle = { close: end };
    current = handle;
    const onKey = (e) => {
      if (C.keys.confirm.includes(e.code)) { if (!e.repeat) close(); }
      else if (e.code !== 'Escape' && e.code !== 'Tab') return;
      e.preventDefault();
      e.stopPropagation();
    };
    const padFrame = () => {
      if (!backdrop.isConnected) { end(); return; }   // [C101 review 1.2] removed with its root: stop
      raf = requestAnimationFrame(padFrame);
      if (typeof navigator === 'undefined' || !navigator.getGamepads) return;
      let confirm = false;
      for (const p of navigator.getGamepads()) if (p?.connected && p.buttons[C.pad.confirm]?.pressed) confirm = true;
      if (!confirm) { padHeld = false; return; }
      if (!padHeld) { padHeld = true; close(); }
    };
    btn.addEventListener('click', close);
    window.addEventListener('keydown', onKey, true);
    root.appendChild(backdrop);
    btn.focus();
    raf = requestAnimationFrame(padFrame);
  });
}
