// Steel Men – české texty kampaně Venuše „Důkaz“ (K8: V01–V12). Klíče musí odpovídat campaign.venus.en.js
// (kontrola: tools\check-i18n-keys.ps1, páry <jméno>.cs.js / <jméno>.en.js). Texty misí jsou v dílčích souborech podle workerů
// K8 (souběžná práce bez přepisování): a = V01 V02 V04 V06, b = V07–V10, c = V03 V05 V11, d = V12, mech = testy a UI mechanik K8.
// Tady jen společné klíče kampaně (nové postavy). Dílčí soubory se sem jen importují.
import a from './campaign.venus.a.cs.js';
import b from './campaign.venus.b.cs.js';
import c from './campaign.venus.c.cs.js';
import d from './campaign.venus.d.cs.js';
import mech from './campaign.venus.mech.cs.js';

export default {
  ...mech, ...a, ...b, ...c, ...d,
  'char.venusObserver.name': 'Pozorovatelka Ivi Sorn',
  'char.venusObserver.role': 'Venušská pozorovací hlídka',
  'char.loyalist.name': 'Velitel Věrných',
  'char.loyalist.role': 'Protektorova garda',
};
