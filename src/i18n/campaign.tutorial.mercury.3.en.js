// Steel Men – English texts of the Mercury campaign tutorial, batch 3: M09 Propaganda?, M10 Schism, M11 Homeless, M12 Codes
// (UPR2f D3, data/campaign/tutorials/m09.json … m12.json). Keys must match campaign.tutorial.mercury.3.cs.js. Keys go into the
// text only through {key…} (KEYBINDINGS); the guide lines (dlg.M09.t* …) are dubbed from this English file and never contain key names.
export default {
  // ---- M09 – steps ----
  'tutorial.m09.aaBasics': 'Your rivals may attack from the air as well. The anti-air turret needs research first: select the research facility and queue two first-tier researches (e.g. Crew drill and Salvage analysis). Three are needed, you already have one from M08.',
  'tutorial.m09.aaResearch': 'Once those two researches are done, select the research facility and queue Anti-Air Systems (second tier). Research costs ore, energy and time.',
  'tutorial.m09.aa': 'Anti-Air Systems are done. Select a construction vehicle and build the blinking anti-air turret – on a bridge or by a dome.',
  'tutorial.m09.aa.explain': 'It fires only at aircraft.',
  'tutorial.m09.aa.wait': 'The anti-air turret is being built. The construction vehicle has to stay with it until it is finished.',
  'tutorial.m09.bridges': 'Each side has its own bridge. Build an anti-air turret by the second bridge too.',

  // ---- M10 – steps ----
  'tutorial.m10.guardEng': 'The engineers cannot fight. Select your mechs, give the Guard order {keyGuard} and click an engineer – the mechs then protect them and move with them. Lead the engineers to the hangar yourself.',
  'tutorial.m10.guardEng.coopA': 'Your engineers stand in the south of the hall. Select your mechs, give the Guard order {keyGuard} and click an engineer – the mechs then protect them and move with them.',
  'tutorial.m10.guardEng.coopB': 'Your engineers wait in the armoury. Select your mechs, give the Guard order {keyGuard} and click an engineer – the mechs then protect them and move with them.',
  'tutorial.m10.bulk': 'A closed bulkhead can be destroyed: select units, right-click the marked bulkhead and take the shortest road to the hangar.',

  // ---- M11 – steps ----
  'tutorial.m11.truce': 'Earth has called a truce. Select all your units and set the passive behaviour {keyPassive}: with no order they will not fire, not even in self-defence. Do not attack Earth yourself.',
  'tutorial.m11.lab3': 'Build the advanced research facility: select a construction vehicle and pick the blinking building in the build menu.',
  'tutorial.m11.lab3.explain': 'It opens the third research tier.',

  // ---- M12 – steps ----
  'tutorial.m12.groups': 'Split the squad: select some of the units and save them as a group {keyGroup}. Recall a group with the number alone. Save at least two.',
  'tutorial.m12.terminal': 'Hold your units at a terminal for a few seconds – it opens its gate. Terminals are the marked blue blocks.',
  'tutorial.m12.terminal.coopA': 'You hold the terminal in the study: keep your units at it for a few seconds. The other player must hold the terminal in the west storeroom at the same time.',
  'tutorial.m12.terminal.coopB': 'You hold the terminal in the west storeroom: keep your units at it for a few seconds. The other player must hold the terminal in the study at the same time.',
  'tutorial.m12.formation': 'In the narrow shafts, change the formation {keyFormation} so your units do not get in each other\'s way. (The button appears once a group of units is selected.)',

  // ---- guide lines (dubbing, sounds/dub/mercury/M09–M12/t*.mp3) ----
  'dlg.M09.t1': 'Anti-air turret. It fires only at aircraft.',
  'dlg.M09.t2': 'Two bridges, two turrets.',
  'dlg.M10.t2': 'The engineers cannot fight. Have your mechs guard them.',
  'dlg.M10.t3': 'A closed bulkhead can be broken. Take the shortest road.',
  'dlg.M11.t1': 'Earth has called a truce. Order your units to hold fire.',
  'dlg.M11.t2': 'The advanced research facility opens the third tier.',
  'dlg.M12.t1': 'Split the squad into groups. You can send them separately.',
  'dlg.M12.t2': 'Hold the squad at the terminal until the gate opens.',
  'dlg.M12.t3': 'In the narrow shafts, change the formation.',
};
