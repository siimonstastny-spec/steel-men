// Steel Men – české texty výukového průvodce kampaně (UPR2b, src/ui/campaign/TutorialCoach.js, data/campaign/tutorials/*.json).
// Klíče musí odpovídat campaign.tutorial.en.js. Klávesy se do textu vkládají jen přes {key…} (KEYBINDINGS, přemapovatelné),
// repliky průvodce (dlg.<mise>.t*) se namlouvají z anglické verze a klávesy nikdy neobsahují.
export default {
  // ---- společné ----
  'tutorial.key': '(klávesa: {key})',
  'tutorial.mod.ctrl': 'Ctrl',
  'tutorial.mod.shift': 'Shift',
  'tutorial.mod.alt': 'Alt',
  'tutorial.skipStep': 'Přeskočit krok',
  'tutorial.skipStep.title': 'Přeskočí jen tento krok výuky a pokračuje dalším',
  'tutorial.cancel': 'Zrušit výuku',
  'tutorial.cancel.title': 'Vypne výuku do konce mise i v dalších misích (zapnout ji jde zase přepínačem v briefingu)',
  'tutorial.label': 'Výuka',
  'tutorial.line': '{name}: „{text}“',

  // ---- M01 – kroky ----
  'tutorial.m01.select': 'Označ svá bojová vznášedla: klikni na ně levým tlačítkem myši, nebo kolem nich natáhni rámeček.',
  'tutorial.m01.move': 'Pošli označené stroje na vyznačené místo: pravým tlačítkem myši klikni na zem. Jde to i příkazem Přesun {keyMove} a levým kliknutím.',
  'tutorial.m01.selectTruck': 'Vyber stavební vůz – staví všechny budovy základny.',
  'tutorial.m01.converter': 'Postav konvertor hmoty: se stavebním vozem vybraným zvol v menu staveb blikající konvertor a umísti ho levým kliknutím.',
  'tutorial.m01.converter.explain': 'Konvertor zpracovává vytěženou rudu na suroviny – bez něj se většina rudy ztratí.',
  'tutorial.m01.converter.wait': 'Konvertor hmoty se staví. Stavební vůz u něj musí zůstat, dokud není hotový.',
  'tutorial.m01.power': 'Postav solární panel: vyber stavební vůz a v menu staveb zvol blikající solární panel.',
  'tutorial.m01.power.explain': 'Panel vyrábí energii. Bez dost energie se všechno staví a vyrábí jen pomalu.',
  'tutorial.m01.power.wait': 'Solární panel se staví. Sleduj stav energie u surovin.',
  'tutorial.m01.drill': 'Vyber vrtný vůz a pravým tlačítkem myši klikni na vyznačené rudné pole.',
  'tutorial.m01.drill.coopA': 'Těžba je tvoje práce: vyber vrtný vůz a pravým tlačítkem myši klikni na vyznačené rudné pole.',
  'tutorial.m01.delivery': 'Vrtný vůz jede těžit. Počkej na první rudu – přibude u surovin.',
  'tutorial.m01.factory': 'Postav továrnu na vozidla: vyber stavební vůz a v menu staveb zvol blikající továrnu.',
  'tutorial.m01.factory.explain': 'Továrna vyrábí bojová vozidla i další stavební a vrtné vozy.',
  'tutorial.m01.factory.wait': 'Továrna se staví. Mezitím můžeš poslat vznášedla hlídat cestu k základně.',
  'tutorial.m01.produce': 'Vyber továrnu a vyrob bojové vozidlo: klikni na blikající tlačítko vozidla.',
  'tutorial.m01.defend': 'Blíží se hlídka inspekce. Označ bojové stroje a pošli je proti ní: Útočný přesun {keyAttackMove} a klik na zem, nebo pravým tlačítkem na nepřítele.',
  'tutorial.m01.defend.coopB': 'Obrana je tvoje práce. Označ bojové stroje a pošli je proti hlídce: Útočný přesun {keyAttackMove} a klik na zem, nebo pravým tlačítkem na nepřítele.',
  'tutorial.m01.groups': 'Tip: označené stroje ulož do skupiny {keyGroup}; stiskem samotného čísla je pak vybereš znovu.',
  'tutorial.m01.done': 'Výuka je hotová. Odraz hlídky inspekce a znič jejich velín.',

  // ---- M01 – repliky průvodce (dabing, sounds/dub/mercury/M01/t*.mp3) ----
  'dlg.M01.t1': 'Nejdřív si označ své stroje. Klikni na ně, nebo kolem nich natáhni rámeček.',
  'dlg.M01.t2': 'Dobře. Teď je pošli na označené místo.',
  'dlg.M01.t3': 'Základna se sama nepostaví. Konvertor hmoty, ať těžba má kam téct.',
  'dlg.M01.t6': 'Konvertor bez proudu jen dřímá. Postav solární panel, ať všechno jede naplno.',
  'dlg.M01.t4': 'Vrtný vůz na rudné pole. Ať se to hne.',
  'dlg.M01.t5': 'Ruda teče. Pozemská inspekce to brzy poznamená.',
  'dlg.M01.t7': 'Teď továrna. Bez vozů to údolí neudržíme.',
  'dlg.M01.t8': 'Hlídka inspekce je na cestě. Postav se jí vším, co máš.',
  'dlg.M01.t9': 'Zbytek je na tobě.',
};
