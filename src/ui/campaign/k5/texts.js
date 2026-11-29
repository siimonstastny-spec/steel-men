// Steel Men – texts of the K5 UI (mechanics HUD, warnings). The coordinator copies the tables into the i18n files
// (docs/notes/k5-w2.md); until then registerK5Texts() adds the keys that are still missing to LANGUAGES at runtime
// (same trick as the `fake.*` dev texts), so `t()` works either way. Existing i18n keys are never overwritten.
import { LANGUAGES } from '../../../i18n/i18n.js';

export const K5_TEXTS = {
  cs: {
    'k5.hud.aria': 'Stav mechanik mise',
    'k5.mech.sun': 'Výheň',
    'k5.mech.front': 'Fronta žáru',
    'k5.mech.storm': 'Bouře',
    'k5.phase.sun.calm': 'Klid',
    'k5.phase.sun.warning': 'Blíží se žár',
    'k5.phase.sun.burn': 'Žár – do stínu!',
    'k5.phase.front.advancing': 'Postupuje',
    'k5.phase.front.band': 'Spáleno {n}/{total}',
    'k5.phase.front.done': 'Dosáhla cíle',
    'k5.phase.storm.clear': 'Jasno',
    'k5.phase.storm.warning': 'Blíží se bouře',
    'k5.phase.storm.storm': 'Snížený dohled',
    'k5.phase.other': '{phase}',
    'k5.warn.sun': 'Přichází žár – schovejte jednotky do stínu!',
    'k5.warn.sunBurn': 'Žár! Jednotky mimo stín dostávají poškození.',
    'k5.warn.front': 'Fronta žáru postupuje – ustupte před ní!',
    'k5.warn.storm': 'Blíží se bouře – dohled klesne.',
    'k5.warn.stormOn': 'Bouře! Dohled je snížen.',
    'k5.cine.aria': 'Scénka',
  },
  en: {
    'k5.hud.aria': 'Mission mechanics status',
    'k5.mech.sun': 'Furnace',
    'k5.mech.front': 'Heat front',
    'k5.mech.storm': 'Storm',
    'k5.phase.sun.calm': 'Calm',
    'k5.phase.sun.warning': 'Heat incoming',
    'k5.phase.sun.burn': 'Burning – get to shade!',
    'k5.phase.front.advancing': 'Advancing',
    'k5.phase.front.band': 'Burnt {n}/{total}',
    'k5.phase.front.done': 'Complete',
    'k5.phase.storm.clear': 'Clear',
    'k5.phase.storm.warning': 'Storm incoming',
    'k5.phase.storm.storm': 'Reduced vision',
    'k5.phase.other': '{phase}',
    'k5.warn.sun': 'Heat incoming – move your units into shade!',
    'k5.warn.sunBurn': 'Burning! Units outside shade take damage.',
    'k5.warn.front': 'The heat front is advancing – fall back!',
    'k5.warn.storm': 'Storm incoming – vision will drop.',
    'k5.warn.stormOn': 'Storm! Vision is reduced.',
    'k5.cine.aria': 'Cutscene',
  },
};

/** Adds the K5 keys missing in LANGUAGES (idempotent, never overwrites) */
export function registerK5Texts() {
  for (const lang of Object.keys(K5_TEXTS)) {
    const table = (LANGUAGES[lang] ??= {});
    for (const [key, text] of Object.entries(K5_TEXTS[lang])) if (!(key in table)) table[key] = text;
  }
}
