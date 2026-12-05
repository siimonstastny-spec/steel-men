// Steel Men – [AID1] doctrine choice select of an AI seat (New game + lobby). The labels follow the faction of the seat
// (ai.doctrine.<id>.<raceKey>); a random choice only says "Random" (the real doctrine stays secret).
import { AID1 } from '../config.js';
import { t } from '../i18n/i18n.js';
import { normalizeDoctrineChoice, doctrineChoiceKey, doctrineHintKey, doctrineStyleKey } from '../ai/Doctrine.js';

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

/** Choices in the order of the select: random (the default) first, then the doctrines in AID1.doctrines order */
export const doctrineChoices = () => [AID1.random, ...AID1.doctrines];

/** A stored value that is a valid choice (doctrine id or random), else the default of a new AI seat */
export const choiceOrDefault = (value) => (value === AID1.random || AID1.doctrines.includes(value) ? value : AID1.defaultChoice);

/** Label of a choice for a faction; a faction without a story name (or a missing key) falls back to the generic style name */
export function doctrineLabel(choice, race) {
  const key = doctrineChoiceKey(choice, race);
  const text = t(key);
  if (text !== key) return text;
  return choice === AID1.random ? key : t(doctrineStyleKey(choice));
}

/** Style bubble of a choice */
export const doctrineHint = (choice) => t(doctrineHintKey(choice));

/** <option> list for a faction, `selected` marked */
export function doctrineOptionsHtml(selected, race) {
  const sel = normalizeDoctrineChoice(selected);
  return doctrineChoices().map((id) => `<option value="${id}" title="${escapeHtml(doctrineHint(id))}"${id === sel ? ' selected' : ''}>${escapeHtml(doctrineLabel(id, race))}</option>`).join('');
}

/** Whole <select>; `attrs` = data attribute(s) that identify it (e.g. `data-lb-ai-doctrine="2"`) */
export function doctrineSelectHtml(attrs, selected, race) {
  const sel = normalizeDoctrineChoice(selected);
  return `<select class="seat-select" ${attrs} title="${escapeHtml(doctrineHint(sel))}" aria-label="${escapeHtml(t('ai.doctrine'))}">${doctrineOptionsHtml(sel, race)}</select>`;
}

/** Existing select: option names for the current faction, value and bubble of the chosen one (the options are not rebuilt) */
export function syncDoctrineSelect(select, selected, race) {
  if (!select) return;
  const sel = normalizeDoctrineChoice(selected);
  for (const opt of select.options) opt.textContent = doctrineLabel(opt.value, race);
  select.value = sel;
  select.title = doctrineHint(sel);
}
