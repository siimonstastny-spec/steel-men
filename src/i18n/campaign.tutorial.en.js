// Steel Men – English texts of the campaign tutorial guide (UPR2b, src/ui/campaign/TutorialCoach.js, data/campaign/tutorials/*.json).
// Keys must match campaign.tutorial.cs.js. Keys go into the text only through {key…} (KEYBINDINGS, remappable); the guide
// lines (dlg.<mission>.t*) are dubbed from this English file and never contain key names.
export default {
  // ---- shared ----
  'tutorial.key': '(key: {key})',
  'tutorial.mod.ctrl': 'Ctrl',
  'tutorial.mod.shift': 'Shift',
  'tutorial.mod.alt': 'Alt',
  'tutorial.skipStep': 'Skip step',
  'tutorial.skipStep.title': 'Skips only this tutorial step and goes on with the next one',
  'tutorial.cancel': 'Cancel tutorial',
  'tutorial.cancel.title': 'Turns the tutorial off for the rest of this mission and in later missions (the briefing switch turns it on again)',
  'tutorial.label': 'Tutorial',
  'tutorial.line': '{name}: "{text}"',

  // ---- M01 – steps ----
  'tutorial.m01.select': 'Select your combat hovers: left-click on them, or drag a box around them.',
  'tutorial.m01.move': 'Send the selected machines to the marked spot: right-click on the ground. The Move order {keyMove} plus a left click works too.',
  'tutorial.m01.selectTruck': 'Select the construction vehicle – it builds every building of the base.',
  'tutorial.m01.converter': 'Build a matter converter: with the construction vehicle selected, pick the blinking converter in the build menu and place it with a left click.',
  'tutorial.m01.converter.explain': 'The converter turns mined ore into resources – without it most of the ore is lost.',
  'tutorial.m01.converter.wait': 'The matter converter is being built. The construction vehicle has to stay with it until it is finished.',
  'tutorial.m01.power': 'Build a solar panel: select the construction vehicle and pick the blinking solar panel in the build menu.',
  'tutorial.m01.power.explain': 'The panel makes energy. Without enough energy everything is built and produced slowly.',
  'tutorial.m01.power.wait': 'The solar panel is being built. Your energy is shown with your other resources.',
  'tutorial.m01.drill': 'Select the drill truck and right-click on the marked ore field.',
  'tutorial.m01.drill.coopA': 'Mining is your job: select the drill truck and right-click on the marked ore field.',
  'tutorial.m01.delivery': 'The drill truck is on its way to mine. Wait for the first ore – it shows up with your resources.',
  'tutorial.m01.factory': 'Build a vehicle factory: select the construction vehicle and pick the blinking factory in the build menu.',
  'tutorial.m01.factory.explain': 'The factory produces combat vehicles as well as more construction and drill trucks.',
  'tutorial.m01.factory.wait': 'The factory is being built. Meanwhile you can send the hovers to guard the road to the base.',
  'tutorial.m01.produce': 'Select the factory and produce a combat vehicle: click the blinking vehicle button.',
  'tutorial.m01.defend': 'An inspection patrol is coming. Select your combat machines and send them against it: Attack-move {keyAttackMove} and a click on the ground, or right-click on the enemy.',
  'tutorial.m01.defend.coopB': 'Defence is your job. Select your combat machines and send them against the patrol: Attack-move {keyAttackMove} and a click on the ground, or right-click on the enemy.',
  'tutorial.m01.groups': 'Tip: store the selected machines as a group {keyGroup}; pressing the number alone selects them again.',
  'tutorial.m01.done': 'The tutorial is complete. Repel the inspection patrols and destroy their control room.',

  // ---- M01 – guide lines (dubbing, sounds/dub/mercury/M01/t*.mp3) ----
  'dlg.M01.t1': 'First, select your machines. Click on them, or drag a box around them.',
  'dlg.M01.t2': 'Good. Now send them to the marked spot.',
  'dlg.M01.t3': 'The base will not build itself. A matter converter first, so the ore has somewhere to go.',
  'dlg.M01.t6': 'Without power the converter just dozes. Put up a solar panel and everything runs at full speed.',
  'dlg.M01.t4': 'Drill truck to the ore field. Let\'s get moving.',
  'dlg.M01.t5': 'The ore is flowing. Earth\'s inspection will notice soon.',
  'dlg.M01.t7': 'Now the factory. Without vehicles we will not hold this valley.',
  'dlg.M01.t8': 'An inspection patrol is on its way. Meet it with everything you have.',
  'dlg.M01.t9': 'The rest is up to you.',
};
