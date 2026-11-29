// Steel Men – English texts of the Venus campaign "Proof" (K8: V01–V12). Keys must match campaign.venus.cs.js
// (check: tools\check-i18n-keys.ps1). Mission texts live in per-worker part files: a = V01 V02 V04 V06, b = V07–V10,
// c = V03 V05 V11, d = V12, mech = K8 test missions and mechanic UI. Only shared campaign keys (new characters) are here.
import a from './campaign.venus.a.en.js';
import b from './campaign.venus.b.en.js';
import c from './campaign.venus.c.en.js';
import d from './campaign.venus.d.en.js';
import mech from './campaign.venus.mech.en.js';

export default {
  ...mech, ...a, ...b, ...c, ...d,
  'char.venusObserver.name': 'Observer Ivi Sorn',
  'char.venusObserver.role': 'Venusian observation patrol',
  'char.loyalist.name': 'Loyalist Commander',
  'char.loyalist.role': "Protector's guard",
};
