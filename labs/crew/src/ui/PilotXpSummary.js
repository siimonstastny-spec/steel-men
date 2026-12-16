// STEEL MEN: Crew - the pilot's XP summary after a round (block C15): XP lines (parts, mechs, targets, win, first clear),
// the difficulty multiplier, the XP bar of the reached level, "Level up!" + skill points (spent in block C16) and the parts the
// new level opened in the workshop. One component for every round:
//   xpSummaryHtml(award, catalog, credits?)        -> HTML (the hangar's mission banner)
//   showXpSummary({ award, catalog, credits? })    -> Promise (free battle / network game: a small dialog over the menu, confirmDialog.css)
//   closeXpSummary()                               -> [C45] closes it (a network match starts while it is still open)
// [C22] credits = roundCredits(...) of src/progression/credits.js (free battle / network game only) shown above the XP.
// award = roundAward(...) of src/progression/award.js.
// [C26] defense = { summary, record, games } of a Defense game (MainMenu): wave reached, "Nový rekord!", kills by monster
// type, bosses; its credits come as lines (kills / waves).
import { getLanguage, t } from '../i18n/i18n.js';
import { esc, money, partName, sectionName } from './HangarFormat.js';
import { xpBarHtml, xpProgressText } from './PilotFormat.js';

/** Decimals of the difficulty multiplier ("×0.75") */
const MULT_DECIMALS = 2;
let multFormat = null;   // { lang, format } - rebuilt when the language changes

/** Multiplier in the number format of the current language: "×1,5" (cs) / "×1.5" (en), 2 decimals at most */
export function multText(m) {
  const lang = getLanguage();
  if (multFormat?.lang !== lang) {
    let format;
    try { format = new Intl.NumberFormat(lang, { maximumFractionDigits: MULT_DECIMALS }); } catch { format = null; }
    multFormat = { lang, format };
  }
  return `×${multFormat.format ? multFormat.format.format(m) : String(m)}`;
}

/** Parts unlocked by the new level: one row each - part name (as in the workshop) and its section */
function unlocksHtml(unlocks, catalog) {
  if (unlocks.length === 0) return '';
  const rows = unlocks.map((u) => {
    const part = catalog?.parts?.[u.id];
    return part ? `<div class="st-row"><span>${esc(partName(part))}</span><b>${esc(sectionName(part.section))}</b></div>`
      : `<div class="st-row"><span>${esc(u.id)}</span><b></b></div>`;
  });
  return `<div class="st-note up">${esc(t('xp.unlocked'))}:</div>${rows.join('')}`;
}

/** Does the award have anything to show (XP gained or a level reached)? */
export const awardWorthShowing = (award) => !!award && (award.xp.total > 0 || award.gain.levelsGained > 0);

/**
 * [C22] Credits of a round outside a mission (src/progression/credits.js roundCredits): the total, why (win / loss) and,
 * once repairs exist, the repair cost (net = gross - repair, never below 0)
 */
function creditsHtml(credits) {
  if (!credits) return '';
  const rows = [
    `<div class="st-row total xp-head xp-credits"><span>${esc(t('hangar.credits'))}</span><b class="${credits.net > 0 ? 'up' : ''}">+${money(credits.net)}</b></div>`,
  ];
  if (Array.isArray(credits.lines)) {   // [C26] Defense: kills / waves instead of win / loss
    for (const l of credits.lines) {
      rows.push(`<div class="st-row"><span>${esc(t(`roundCredits.${l.key}`))}${l.count > 1 ? ` ×${l.count}` : ''}</span><b>+${money(l.credits)}</b></div>`);
    }
  } else rows.push(`<div class="st-row"><span>${esc(t(`roundCredits.${credits.outcome}`))}</span><b>+${money(credits.gross)}</b></div>`);
  if (credits.repair > 0) rows.push(`<div class="st-row"><span>${esc(t('roundCredits.repair'))}</span><b class="down">-${money(credits.repair)}</b></div>`);
  return rows.join('');
}

/** [C26] Monster type name (monster.<id>, keys proposed by C24); the id when the key is missing */
function monsterName(id) {
  const key = `monster.${id}`;
  const s = t(key);
  return s === key ? id : s;
}

/**
 * [C26] The Defense part: wave reached (+ "Nový rekord!" / the record), kills by monster type, bosses.
 * defense = { summary: defenseSummary(...) (src/progression/defense.js), record: recordDefenseWave(...) | null, games,
 *   titleKey? ([C105] Monster Hunter: 'mode.hunter'; default 'defense.summary.title') }
 */
function defenseHtml(defense) {
  if (!defense?.summary) return '';
  const s = defense.summary;
  const rec = defense.record;
  const title = t(typeof defense.titleKey === 'string' ? defense.titleKey : 'defense.summary.title');
  // [C134 QA] Monster Hunter (MainMenu passes titleKey 'mode.hunter'): killed monsters instead of the wave (one monster
  // per wave: wavesCleared); the record stays stored as the wave reached (progress.hunter.bestWave) and shows as
  // bestWave - 1 killed monsters (the round ends during the wave after the last kill)
  const hunter = defense.titleKey === 'mode.hunter';
  const head = hunter ? t('hunter.killed', { n: s.wavesCleared }) : t('defense.summary.wave', { n: s.wave });
  const rows = [`<div class="st-row total xp-head xp-defense"><span>${esc(title)}</span><b>${esc(head)}</b></div>`];
  if (rec?.isRecord) rows.push(`<div class="st-note up xp-record"><b>${esc(t('defense.summary.newRecord'))}</b></div>`);
  else if (rec) {
    const best = hunter ? Math.max(0, rec.best - 1) : rec.best;
    rows.push(`<div class="st-row"><span>${esc(t(hunter ? 'hunter.summary.record' : 'defense.summary.record'))}</span><b>${esc(String(best))}</b></div>`);
  }
  if (defense.games > 1) rows.push(`<div class="st-row"><span>${esc(t('defense.summary.games'))}</span><b>${esc(String(defense.games))}</b></div>`);
  rows.push(`<div class="st-row"><span>${esc(t('defense.stat.kills'))}</span><b>${esc(String(s.kills))}</b></div>`);
  for (const [id, n] of Object.entries(s.killsByType)) {
    rows.push(`<div class="st-row xp-sub"><span>${esc(monsterName(id))}</span><b>${esc(String(n))}</b></div>`);
  }
  if (s.bossKills > 0) rows.push(`<div class="st-row"><span>${esc(t('defense.stat.bosses'))}</span><b>${esc(String(s.bossKills))}</b></div>`);
  return rows.join('');
}

/**
 * The summary as HTML (empty string without an award and credits); [C22] credits = roundCredits(...) or null;
 * [C26] defense = Defense summary + record (defenseHtml) or null
 */
export function xpSummaryHtml(award, catalog = null, credits = null, defense = null) {
  if (!award && !credits && !defense) return '';
  if (!award) return `<div class="xp-summary">${defenseHtml(defense)}${creditsHtml(credits)}</div>`;
  const { xp, gain, unlocks } = award;
  const rows = xp.lines.map((l) => `<div class="st-row"><span>${esc(t(`xp.line.${l.key}`))}${l.count > 1 ? ` ×${l.count}` : ''}</span><b class="up">+${l.xp}</b></div>`);
  if (xp.multiplier !== 1 && xp.total > 0) rows.push(`<div class="st-row"><span>${esc(t('xp.difficulty'))}</span><b>${multText(xp.multiplier)}</b></div>`);
  const after = gain.after;
  const share = after.maxed ? 1 : (after.xpForNext > 0 ? after.xpInLevel / after.xpForNext : 0);
  return `<div class="xp-summary">
    ${defenseHtml(defense)}
    ${creditsHtml(credits)}
    <div class="st-row total xp-head"><span>${esc(t('xp.title'))}</span><b class="up">+${xp.total} ${esc(t('xp.unit'))}</b></div>
    ${rows.join('')}
    <div class="xp-level"><span>${esc(t('pilot.level', { n: after.level }))}</span>${xpBarHtml(share)}<small>${esc(xpProgressText(after))}</small></div>
    ${gain.levelsGained > 0 ? `<div class="st-note up xp-levelup"><b>${esc(t('xp.levelUp'))}</b> ${esc(t('xp.points', { n: gain.pointsGained }))}</div>` : ''}
    ${unlocksHtml(unlocks, catalog)}
  </div>`;
}

let open = null;
let closeOpen = null;   // [C45] close() of the open dialog (closeXpSummary)

/**
 * [C45] Closes the open summary as if Continue was pressed (its promise resolves); nothing when none is open. MainMenu calls
 * it when a network match starts: a summary left in the lobby must not stay over the arena.
 */
export function closeXpSummary() {
  closeOpen?.();
}

/**
 * Small dialog with the summary (Continue / Enter / Esc / backdrop closes it). Resolves when closed; a second call while one is
 * open resolves at once (nothing is stacked).
 */
export function showXpSummary({ award, catalog = null, credits = null, defense = null }) {
  if (open || (!award && !credits && !defense)) return Promise.resolve();
  return new Promise((resolve) => {
    const backdrop = document.createElement('div');
    backdrop.className = 'confirm-backdrop';
    backdrop.innerHTML = `<div class="confirm-dialog p9 sym xp-dialog" role="dialog" aria-modal="true">${xpSummaryHtml(award, catalog, credits, defense)}
      <div class="confirm-buttons"><button type="button">${esc(t('xp.continue'))}</button></div></div>`;
    const btn = backdrop.querySelector('button');
    const close = () => {
      window.removeEventListener('keydown', onKey, true);
      btn.removeEventListener('click', close);
      backdrop.removeEventListener('pointerdown', onDown);
      backdrop.remove();
      open = null;
      closeOpen = null;
      resolve();
    };
    const onKey = (e) => {
      if (e.code !== 'Escape' && e.code !== 'Enter' && e.code !== 'NumpadEnter') return;
      e.preventDefault();
      e.stopPropagation();
      close();
    };
    const onDown = (e) => { if (e.target === backdrop) close(); };
    btn.addEventListener('click', close);
    backdrop.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey, true);
    document.body.appendChild(backdrop);
    open = backdrop;
    closeOpen = close;
    btn.focus();
  });
}
