// STEEL MEN: Crew - block C32: headless checks of the HUD levels (no three.js scene, no simulation change):
// the setting (levels, default, Profile clean-up), the 40 % guard of the mask console (COCKPIT_CONSOLE.sideHeight,
// the same limit dev/sim-test.html checks for the monsters), the control targets on screen and away from the centre for
// 4:3 / 16:9 / 19.5:9 and the touch scale range, the faction style resolution (data/cockpit.json and without it).
// Block C37: the Venus capsule's 40 % guard (incl. the holo boards), the Venus glass inside the view, the layout
// resolution and the cockpit-by-body rule (cockpitKeyFor on a mock catalog).
// Block C41: the Mercury shield console's 40 % guard (incl. its side screens), the Mercury glass inside the view and off
// the centre (incl. the HUD size), the diamond control target, the vsplit shutter covering the view closed and clearing
// it open (COCKPIT_SHUTTER_VSPLIT; 4:3 / 16:9 / 19.5:9 and 21:9). [C41 QA] the side screens of both consoles next to
// their levers with the game's layout (models measured through three.js, placeSideScreen), touch scale min..max.
// Block C44: the Mars heavy console's 40 % guard (incl. its CRTs, also next to the levers with the model), the square
// control target, the Mars glass inside the view and off the centre (incl. the HUD size), the drop shutter covering the
// view closed (also at the jerk) and clearing it open (COCKPIT_SHUTTER_DROP; 4:3 / 16:9 / 19.5:9 and 21:9), the Mars
// entry resolving to the mars layout.
// Open dev/hud-levels.html through the local server; results print on the page.
import {
  HUD_LEVELS, CONTROLS_DEFAULTS, CONTROLS_RANGES, CONTROL_LAYOUT, COCKPIT_CONSOLE, COCKPIT_MASK, COCKPIT_RINGS,
  COCKPIT_DATA, COCKPIT_MODELS, COCKPIT_GLASS,
  COCKPIT_CAPSULE, COCKPIT_CAPSULE_SCREENS, COCKPIT_GLASS_VENUS, COCKPIT_CAMO_FIGURE, COCKPIT_LAYOUTS,   // [C37]
} from '../src/config.js';
import {
  CROSSHAIRS, CROSSHAIR_COLORS, CROSSHAIR_COLOR_VALUES, CROSSHAIR_SHAPES, HUD_SCALE, HUD_SETTING_KEYS, CONTROLS_SETTINGS_VERSION,
  INGAME_SETTINGS,
} from '../src/config.js';   // [C38]
import {
  COCKPIT_SHIELD, COCKPIT_SHIELD_SCREENS, COCKPIT_GLASS_MERCURY, COCKPIT_SHUTTER_VSPLIT, COCKPIT_HELMET,
} from '../src/config.js';   // [C41]
import {
  COCKPIT_HEAVY, COCKPIT_HEAVY_SCREENS, COCKPIT_GLASS_MARS, COCKPIT_SHUTTER_DROP, COCKPIT_HELMET_MARS,
} from '../src/config.js';   // [C44]
import { cleanControls } from '../src/core/Profile.js';            // [C38]
import { crosshairSvg } from '../src/view/arenaStyles.js';          // [C38]
import { computeControlLayout, createControlLayout } from '../src/input/controlLayout.js';
import { cockpitKeyFor, resolveCockpitStyle } from '../src/view/cockpit/cockpitStyle.js';
import { litOf } from '../src/view/cockpit/hudValues.js';
import { innerMaxPx, placeSideScreen } from '../src/view/cockpit/sideScreens.js';   // [C41 QA], [C44 QA] innerMaxPx

const out = document.getElementById('out');
const lines = [];
let failed = 0;
function check(name, ok, detail = '') {
  if (!ok) failed++;
  lines.push(`<span class="${ok ? 'ok' : 'bad'}">${ok ? 'OK  ' : 'FAIL'}</span> ${name}${detail ? ` - ${detail}` : ''}`);
}

// screen sizes (CSS px, landscape) of the three aspect ratios the block names
const SCREENS = [
  { name: '4:3', w: 1024, h: 768 },
  { name: '16:9', w: 1280, h: 720 },
  { name: '19.5:9', w: 844, h: 390 },
];
// [C41 QA] side screens next to the levers (checkSideScreens): smallest accepted share of their normal size, screens
// of the QA report (phone 19.5:9 and 4:3 at 760 px wide) besides SCREENS
const SIDE_SCREEN_MIN_SHARE = 0.4;
const SIDE_SCREENS_EXTRA = [{ name: '760x351', w: 760, h: 351 }, { name: '760x570', w: 760, h: 570 }];
// [C41] the shield console's screen frames are this much (u) larger than the screen on each side
// (docs/notes/c40-mercury-cockpit-models.md: frame 0.27 x 0.13 around the 0.254 x 0.114 screen)
const SHIELD_FRAME_PAD = 0.008;
// [C44] the heavy console's CRT frames around the screen (docs/notes/c43-mars-cockpit-models.md: frame 0.231 x 0.118
// around the 0.207 x 0.094 screen) and the frame bottom of screen_L / R above the bottom edge (u)
const HEAVY_FRAME_PAD = 0.012;
const HEAVY_FRAME_BOTTOM = 0.322;

async function run() {
  // --- setting
  check('HUD levels are full / light / clear', HUD_LEVELS.join() === 'full,light,clear', HUD_LEVELS.join());
  check('default HUD level is full', CONTROLS_DEFAULTS.hudLevel === 'full', CONTROLS_DEFAULTS.hudLevel);

  // --- 40 % guard: the mask console's highest part at the largest touch scale vs. the console limit
  const S = CONTROLS_RANGES.touchScale;
  for (const sc of SCREENS) {
    for (const scale of [S.min, CONTROLS_DEFAULTS.touchScale, S.max]) {
      const u = Math.min(sc.w, sc.h) * scale;
      const topShare = (COCKPIT_MASK.maxTop * u) / sc.h;
      check(`mask top <= ${COCKPIT_CONSOLE.sideHeight * 100} % of the view (${sc.name}, touch scale ${scale})`,
        topShare <= COCKPIT_CONSOLE.sideHeight, `${(topShare * 100).toFixed(1)} %`);
      // [C37] Venus capsule: its highest part, and the side holo boards (CockpitConsole.layoutCapsule: a smaller unit
      // when their top would pass the limit)
      const C = COCKPIT_CAPSULE;
      const capShare = (C.maxTop * u) / sc.h;
      check(`capsule top <= ${COCKPIT_CONSOLE.sideHeight * 100} % (${sc.name}, touch scale ${scale})`,
        capShare <= COCKPIT_CONSOLE.sideHeight, `${(capShare * 100).toFixed(1)} %`);
      const uh = Math.min(u, (COCKPIT_CONSOLE.sideHeight * sc.h) / C.holoSide.top);
      const holoShare = (C.holoSide.top * uh) / sc.h;
      const holoRight = C.holoSide.fromEdge * uh + COCKPIT_CAPSULE_SCREENS.size.holoL[0] * uh;
      check(`capsule holo boards <= ${COCKPIT_CONSOLE.sideHeight * 100} % and off the centre (${sc.name}, touch scale ${scale})`,
        holoShare <= COCKPIT_CONSOLE.sideHeight + 1e-9 && holoRight < sc.w / 2,
        `${(holoShare * 100).toFixed(1)} %, right edge ${holoRight.toFixed(0)} of ${sc.w / 2}`);
      // [C41] Mercury shield console: its highest part, and the side screens (CockpitConsole.layoutShield: frame bottom at
      // screenSide.bottom, a smaller unit when the frame top would pass the limit, ks on narrow screens)
      const SH = COCKPIT_SHIELD, SS = COCKPIT_SHIELD_SCREENS;
      const shShare = (SH.maxTop * u) / sc.h;
      check(`shield console top <= ${COCKPIT_CONSOLE.sideHeight * 100} % (${sc.name}, touch scale ${scale})`,
        shShare <= COCKPIT_CONSOLE.sideHeight, `${(shShare * 100).toFixed(1)} %`);
      const frameH = SS.size.shL[1] + 2 * SHIELD_FRAME_PAD, frameW = SS.size.shL[0] + 2 * SHIELD_FRAME_PAD;
      const shUh = Math.min(u, (COCKPIT_CONSOLE.sideHeight * sc.h) / (SH.screenSide.bottom + frameH));
      const Wu = sc.w / u;
      const ks = SH.screenScaleNarrow + (1 - SH.screenScaleNarrow)
        * Math.min(1, Math.max(0, (Wu - SH.screenNarrowW) / (SH.screenWideW - SH.screenNarrowW)));
      const shTop = (SH.screenSide.bottom * shUh + frameH * ks * shUh) / sc.h;
      const shRight = SH.screenSide.fromEdge * shUh + frameW * ks * shUh;
      // (without the levers: checkSideScreens checks the game's layout next to them)
      check(`shield side screens (no lever) <= ${COCKPIT_CONSOLE.sideHeight * 100} % and off the centre (${sc.name}, touch scale ${scale})`,
        shTop <= COCKPIT_CONSOLE.sideHeight + 1e-9 && shRight < sc.w / 2,
        `${(shTop * 100).toFixed(1)} %, right edge ${shRight.toFixed(0)} of ${sc.w / 2}`);
      // [C44] Mars heavy console: its highest part, and the CRTs L / R (CockpitConsole.layoutHeavy: frame bottom at the
      // file's height, plate centre centerIn from the side, a smaller unit when the frame top would pass the limit, ks
      // and centerInNarrow on narrow screens)
      const HV = COCKPIT_HEAVY, HS = COCKPIT_HEAVY_SCREENS;
      const hvShare = (HV.maxTop * u) / sc.h;
      check(`heavy console top <= ${COCKPIT_CONSOLE.sideHeight * 100} % (${sc.name}, touch scale ${scale})`,
        hvShare <= COCKPIT_CONSOLE.sideHeight, `${(hvShare * 100).toFixed(1)} %`);
      const hfH = HS.size.hvRadar[1] + 2 * HEAVY_FRAME_PAD, hfW = HS.size.hvRadar[0] + 2 * HEAVY_FRAME_PAD;
      const ht = Math.min(1, Math.max(0, (Wu - HV.screenNarrowW) / (HV.screenWideW - HV.screenNarrowW)));
      const hks = HV.screenScaleNarrow + (1 - HV.screenScaleNarrow) * ht;
      const hIn = HV.screenSide.centerInNarrow + (HV.screenSide.centerIn - HV.screenSide.centerInNarrow) * ht;
      const hvUh = Math.min(u, (COCKPIT_CONSOLE.sideHeight * sc.h) / (HEAVY_FRAME_BOTTOM + hfH * hks));
      const hvTop = (HEAVY_FRAME_BOTTOM + hfH * hks) * hvUh / sc.h;
      const hvLeft = (hIn - (hfW / 2) * hks) * hvUh, hvRight = (hIn + (hfW / 2) * hks) * hvUh;
      check(`heavy CRTs (no lever) <= ${COCKPIT_CONSOLE.sideHeight * 100} % and off the centre (${sc.name}, touch scale ${scale})`,
        hvTop <= COCKPIT_CONSOLE.sideHeight + 1e-9 && hvRight < sc.w / 2 && hvLeft >= 0,
        `${(hvTop * 100).toFixed(1)} %, edges ${hvLeft.toFixed(0)} .. ${hvRight.toFixed(0)} of ${sc.w / 2}`);
      // hammer / heat CRTs on the chin (+-screenLow.centerW x W, unit u) inside the view and under the limit
      const lowHalf = (HS.size.hvHammer[0] / 2 + HEAVY_FRAME_PAD) * u;
      const lowLeft = sc.w / 2 - HV.screenLow.centerW * sc.w - lowHalf;
      check(`heavy chin CRTs inside the view (${sc.name}, touch scale ${scale})`, lowLeft >= 0, `left edge ${lowLeft.toFixed(0)}`);
    }
  }
  checkVsplit();
  checkDrop();   // [C44]
  const CS = COCKPIT_CAPSULE_SCREENS;
  check('capsule holo board fits under holoSide.top', COCKPIT_CAPSULE.holoSide.bottom + Math.max(CS.size.holoL[1], CS.size.holoR[1]) <= COCKPIT_CAPSULE.holoSide.top + 1e-9);

  // --- control targets: inside the screen, away from the crosshair, both halves
  const L = createControlLayout();
  const ctl = { ...CONTROLS_DEFAULTS };
  for (const sc of SCREENS) {
    for (const scale of [S.min, S.max]) {
      for (const leftHanded of [false, true]) {
        ctl.touchScale = scale; ctl.leftHanded = leftHanded;
        computeControlLayout(sc.w, sc.h, ctl, CONTROL_LAYOUT, L);
        const r = L.joystickRadius;
        for (const shape of COCKPIT_DATA.ringShapes) {
          const D = COCKPIT_RINGS.diamond;   // [C41] rhombus: dots above its upper edges
          const Q = COCKPIT_RINGS.square;    // [C44] square: a dot row above its top edge
          const dotR = shape === 'diamond' ? r * (D.radiusShare + D.dotLift + D.dotHalf * Math.SQRT2)
            : shape === 'square' ? r * (Q.halfShare + Q.dotLift + Q.dotHalf)
              : r * COCKPIT_RINGS.dotRadiusShare[shape] + r * COCKPIT_RINGS.dotSizeShare;
          const body = shape === 'square' ? r * Q.halfShare * Math.SQRT2 : shape === 'hexagon' ? r * COCKPIT_RINGS.hexRadiusShare
            : shape === 'diamond' ? r * D.radiusShare : r;   // [C37] / [C41] / [C44]
          const outer = Math.max(dotR, body);
          const label = Math.max(COCKPIT_RINGS.labelMinPx, r * COCKPIT_RINGS.labelShare);
          const tag = `${sc.name}, scale ${scale}, ${leftHanded ? 'left-handed' : 'right-handed'}, ${shape}`;
          for (const x of [L.moveLever.x, L.w - L.moveLever.x]) {
            const y = L.moveLever.y;
            const bottom = y + r * COCKPIT_RINGS.labelBelowShare + label / 2;
            const inside = x - outer >= 0 && x + outer <= sc.w && y - outer >= 0 && bottom <= sc.h;
            const centre = Math.hypot(x - sc.w / 2, y - sc.h / 2) > outer;
            if (!inside || !centre) check(`control target (${tag})`, false, `x ${x.toFixed(0)} y ${y.toFixed(0)} outer ${outer.toFixed(0)} bottom ${bottom.toFixed(0)}`);
          }
        }
      }
    }
    check(`control targets inside the screen and off the centre (${sc.name})`, true);
  }

  // --- glass HUD: the bottom row (arm readouts) stays under the centre, the triangle / sonar inside the width
  const G = COCKPIT_GLASS;
  check('glass arm readouts below the crosshair', G.weapons.y > G.unitsPerHeight / 2);
  for (const sc of SCREENS) {
    const W = (sc.w / sc.h) * G.unitsPerHeight;
    const triLeft = W * G.energyTri.xW - G.energyTri.size / 2;
    const sonarRight = W * G.sonar.xW + G.sonar.r * G.sonar.ring2;
    check(`glass triangle / sonar inside the view (${sc.name})`, triLeft >= 0 && sonarRight <= W,
      `tri ${triLeft.toFixed(0)}, sonar ${sonarRight.toFixed(0)} of ${W.toFixed(0)}`);
    // [C37] Venus glass: heat pills, energy core (incl. its hit area), radar, shield arcs inside; core / speedometer and
    // cloak / radar apart
    const V = COCKPIT_GLASS_VENUS;
    const heatLeft = W * V.heat.xW - V.heat.bulge - V.heat.pillW / 2;
    const coreLeft = W * V.core.xW + V.core.dxC - V.core.r * (1 + V.core.hitPad);
    const radarRight = W * V.sonar.xW + V.sonar.dxC + V.sonar.r;
    const shieldRight = W * V.shield.xW + V.shield.width / 2;
    check(`Venus glass inside the view (${sc.name})`, heatLeft >= 0 && coreLeft >= 0 && radarRight <= W && shieldRight <= W,
      `heat ${heatLeft.toFixed(0)}, core ${coreLeft.toFixed(0)}, radar ${radarRight.toFixed(0)}, shield ${shieldRight.toFixed(0)} of ${W.toFixed(0)}`);
    const coreGap = (V.speed.dxC - V.core.dxC) - V.speed.r - V.core.r;
    const radarGap = (V.sonar.dxC - V.camo.dxC) - V.sonar.r - COCKPIT_CAMO_FIGURE.shoulderX;
    check(`Venus core / speedometer and cloak / radar apart (${sc.name})`, coreGap >= 0 && radarGap >= 0,
      `gaps ${coreGap.toFixed(0)}, ${radarGap.toFixed(0)}`);
  }
  check('Venus glass arm readouts below the crosshair', COCKPIT_GLASS_VENUS.weapons.y > G.unitsPerHeight / 2);
  check('Mercury glass arm readouts below the crosshair', COCKPIT_GLASS_MERCURY.weapons.y > G.unitsPerHeight / 2);
  check('Mars glass arm readouts below the crosshair', COCKPIT_GLASS_MARS.weapons.y > G.unitsPerHeight / 2);   // [C44]

  // --- lit dots
  check('litOf: 0 -> 0, tiny -> 1, full -> all', litOf(0, 6) === 0 && litOf(0.01, 6) === 1 && litOf(1, 6) === 6);

  checkC38();

  // --- faction style
  const none = resolveCockpitStyle(null, 'X');
  check('no data: config models + Earth glass', none.models.helmet === COCKPIT_MODELS.helmet && none.glass.glow === COCKPIT_DATA.glass.glow
    && none.glass.ring === COCKPIT_DATA.glass.ring);
  let data = null;
  try {
    const res = await fetch(new URL('../data/cockpit.json', import.meta.url));
    data = res.ok ? await res.json() : null;
  } catch { data = null; }
  check('data/cockpit.json loads', !!data);
  if (data) {
    const ids = Object.keys(data.factions ?? {});
    check('default entry exists', ids.includes(data.default), data.default);
    for (const id of ids) {
      const s = resolveCockpitStyle(data, id);
      check(`faction ${id}: models + glass resolved`, !!s.models.helmet && !!s.models.maskConsole && COCKPIT_DATA.ringShapes.includes(s.glass.ring),
        `${s.glass.ring} ${s.glass.glow}`);
    }
    const unknown = resolveCockpitStyle(data, 'unknown-faction');
    check('unknown faction = default entry', unknown.faction === data.default);
    const bad = resolveCockpitStyle({ default: 'A', factions: { A: { models: { helmet: '../x.glb' }, glass: { glow: 'red', ring: 'star' } } } }, 'A');
    check('invalid values fall back', bad.models.helmet === COCKPIT_MODELS.helmet && bad.glass.glow === COCKPIT_DATA.glass.glow
      && bad.glass.ring === COCKPIT_DATA.glass.ring);
    // [C37] layouts: every entry names a known layout, the default entry's layout for unknown keys, invalid ignored
    for (const id of ids) {
      const s = resolveCockpitStyle(data, id);
      check(`faction ${id}: layout ${s.layout} known, glass carries it`, !!COCKPIT_LAYOUTS[s.layout] && s.glass.layout === s.layout);
    }
    const defLayout = resolveCockpitStyle(data, data.default).layout;
    check('unknown key = the default entry\'s layout', unknown.layout === defLayout, unknown.layout);
    const badLayout = resolveCockpitStyle({ default: 'A', factions: { A: { layout: 'nope' } } }, 'A');
    check('invalid layout = config layout', badLayout.layout === COCKPIT_DATA.layout, badLayout.layout);
    // [C44] the Mars entry (a Mars torso picks it, cockpitKeyFor below): mars layout, its models, the square target
    const marsId = ids.find((id) => data.factions[id]?.layout === 'mars');
    const mars = marsId ? resolveCockpitStyle(data, marsId) : null;
    check('C44: a faction entry uses the mars layout (helmet + heavy console, square target)', !!mars && mars.layout === 'mars'
      && /mars\/helmet\.glb$/.test(mars.models.helmet) && /mars\/heavy_console\.glb$/.test(mars.models.maskConsole)
      && mars.glass.ring === 'square', mars ? `${marsId}: ${mars.layout}, ${mars.models.helmet}, ${mars.models.maskConsole}, ${mars.glass.ring}` : 'none');
    await checkSideScreens(data);   // [C41 QA]
  }

  // --- [C37] cockpit by the drawn body (cockpitKeyFor; mock catalog, no faction names in the code)
  const cat = {
    factionIds: ['P', 'Q', 'R'],
    factions: {
      P: { model: 'mp', modelIsFallback: false },
      Q: { model: 'mq', modelIsFallback: false },
      R: { model: 'mp', modelIsFallback: true },   // drawn with P's model until it gets its own
    },
    parts: {
      tP: { factions: ['P'] }, tQ: { factions: ['Q'] }, tR: { factions: ['R'] }, tShared: { factions: null },
      tPR: { factions: ['P', 'R'] },
    },
  };
  const cases = [
    ['P pilot, own torso', { faction: 'P', torso: 'tP' }, {}, 'P'],
    ['P pilot, Q torso -> Q cockpit', { faction: 'P', torso: 'tQ' }, {}, 'Q'],
    ['Q pilot, P torso -> P cockpit', { faction: 'Q', torso: 'tP' }, {}, 'P'],
    ['Q pilot, shared torso -> Q', { faction: 'Q', torso: 'tShared' }, {}, 'Q'],
    // the torso decides, not the model fallback (user 2026-12-07: a Venus torso = the Venus capsule at once)
    ['R pilot (fallback model), shared torso -> R', { faction: 'R', torso: 'tShared' }, {}, 'R'],
    ['R pilot, torso of P and R -> R', { faction: 'R', torso: 'tPR' }, {}, 'R'],
    ['P pilot, exclusive R torso -> R', { faction: 'P', torso: 'tR' }, {}, 'R'],
    ['unknown torso id -> pilot faction', { faction: 'Q', torso: 'nope' }, {}, 'Q'],
    ['no loadout, model mq -> Q', null, { model: 'mq', faction: 'P' }, 'Q'],
    ['no loadout, model mp -> P (not the fallback R)', null, { model: 'mp' }, 'P'],
    ['no loadout, unknown model -> pilot faction', null, { model: 'zz', faction: 'R' }, 'R'],
    ['no loadout, unknown model, unknown pilot faction -> null', null, { model: 'zz', faction: 'S' }, null],
    ['nothing known -> null (default entry)', null, {}, null],
    ['loadout of an unknown faction -> null (default entry)', { faction: 'S', torso: 'tP' }, {}, null],
  ];
  for (const [name, lo, opts, want] of cases) {
    const got = cockpitKeyFor(lo, cat, opts);
    check(`cockpit key: ${name}`, got === want, `${got}`);
  }
  check('cockpit key without catalog = loadout / pilot faction',
    cockpitKeyFor({ faction: 'Q', torso: 'tP' }, null) === 'Q' && cockpitKeyFor(null, null, { faction: 'R' }) === 'R');

  lines.push('', failed ? `<span class="bad">${failed} FAILED</span>` : '<span class="ok">ALL PASSED</span>');
  out.innerHTML = lines.join('\n');
}

/**
 * [C38] HUD settings: defaults, cleanControls (unknown shape / colour -> default, hudScale clamped), the one-time
 * legsMode migration, crosshair drawings, and the HUD size on 4:3 / 16:9 / 19.5:9 / a landscape phone: the glass
 * sides (scaled around their rail at scale.anchorY), the tape and the arm readouts stay inside the view and off the
 * centre; text never below HUD_SCALE.minTextScale.
 */
function checkC38() {
  // defaults
  check('C38: default legs mode is strafeAlign', CONTROLS_DEFAULTS.legsMode === 'strafeAlign', CONTROLS_DEFAULTS.legsMode);
  check('C38: default HUD look (size 1, gapCross, cockpit colour)', CONTROLS_DEFAULTS.hudScale === 1
    && CONTROLS_DEFAULTS.crosshair === CROSSHAIRS[0] && CONTROLS_DEFAULTS.crosshairColor === 'cockpit');
  check('C38: hudScale range 0.7-1.4 step 0.05', CONTROLS_RANGES.hudScale.min === 0.7 && CONTROLS_RANGES.hudScale.max === 1.4
    && CONTROLS_RANGES.hudScale.step === 0.05);
  check('C38: 5-6 crosshair shapes, each drawn', CROSSHAIRS.length >= 5 && CROSSHAIRS.length <= 6
    && CROSSHAIRS.every((k) => !!CROSSHAIR_SHAPES.shapes[k]));
  check('C38: every colour but cockpit has a value', CROSSHAIR_COLORS.every((k) => k === 'cockpit' || /^#[0-9a-f]{6}$/i.test(CROSSHAIR_COLOR_VALUES[k] ?? '')));
  check('C38: HUD setting keys are controls fields', HUD_SETTING_KEYS.every((k) => k in CONTROLS_DEFAULTS));
  check('C38: Game tab over the arena = HUD only, profile still hidden', INGAME_SETTINGS.gameSections.join() === 'hud'
    && !INGAME_SETTINGS.hiddenTabs.includes('game') && INGAME_SETTINGS.hiddenTabs.includes('profile'));
  for (const k of CROSSHAIRS) {
    const svg = crosshairSvg(k, '#ffffff');
    check(`C38: crosshair ${k} drawing`, svg.startsWith('<svg') && svg.includes('#ffffff') && !svg.includes('undefined'));
  }
  check('C38: unknown crosshair draws the first shape', crosshairSvg('nope', '#fff') === crosshairSvg(CROSSHAIRS[0], '#fff'));

  // cleanControls
  const cur = { version: CONTROLS_SETTINGS_VERSION };
  const a = cleanControls({ ...cur, crosshair: 'star', crosshairColor: 'plaid', hudScale: 9 });
  check('C38: unknown shape / colour -> default, hudScale above -> max', a.crosshair === CONTROLS_DEFAULTS.crosshair
    && a.crosshairColor === CONTROLS_DEFAULTS.crosshairColor && a.hudScale === CONTROLS_RANGES.hudScale.max, JSON.stringify([a.crosshair, a.crosshairColor, a.hudScale]));
  const b = cleanControls({ ...cur, hudScale: 0.1, crosshair: 'brackets', crosshairColor: 'red' });
  check('C38: hudScale below -> min, valid shape / colour kept', b.hudScale === CONTROLS_RANGES.hudScale.min && b.crosshair === 'brackets'
    && b.crosshairColor === 'red');
  check('C38: hudScale not a number -> default', cleanControls({ ...cur, hudScale: 'big' }).hudScale === CONTROLS_DEFAULTS.hudScale);

  // migration
  const fresh = cleanControls(null);
  check('C38: no saved controls -> strafeAlign, current version', fresh.legsMode === 'strafeAlign' && fresh.version === CONTROLS_SETTINGS_VERSION);
  const old = cleanControls({ legsMode: 'turn', mouseSensX: 2 });
  check('C38: old profile (no version, saved turn) -> strafeAlign once, rest kept', old.legsMode === 'strafeAlign' && old.mouseSensX === 2
    && old.version === CONTROLS_SETTINGS_VERSION, old.legsMode);
  const oldStrafe = cleanControls({ version: 0, legsMode: 'strafe' });
  check('C38: version 0 -> migrated too', oldStrafe.legsMode === 'strafeAlign');
  const chosen = cleanControls({ ...old, legsMode: 'turn' });
  check('C38: after the migration the player\'s turn stays', chosen.legsMode === 'turn', chosen.legsMode);
  check('C38: cleaned twice = same (idempotent)', JSON.stringify(cleanControls(chosen)) === JSON.stringify(chosen));

  // text minimum
  const R = CONTROLS_RANGES.hudScale;
  const textAt = (s) => Math.max(s, HUD_SCALE.minTextScale);
  check(`C38: smallest DOM text at ${R.min} >= 8 px`, 10 * textAt(R.min) >= 8, `${(10 * textAt(R.min)).toFixed(1)} px`);

  // HUD size on the screens (glass HUD; drawing units, view height = unitsPerHeight)
  const screens = [...SCREENS, { name: 'phone 800x360', w: 800, h: 360 }];
  const G = COCKPIT_GLASS, V = COCKPIT_GLASS_VENUS;
  for (const sc of screens) {
    const W = (sc.w / sc.h) * G.unitsPerHeight;
    const cx = W / 2;
    for (const s of [R.min, 1, R.max]) {
      const tag = `${sc.name}, HUD ${Math.round(s * 100)} %`;
      const lx = W * G.heat.xW, rx = W * (1 - G.heat.xW), ay = G.scale.anchorY;
      const L = (u) => lx + (u - lx) * s, Rr = (u) => rx + (u - rx) * s, Y = (u) => ay + (u - ay) * s;
      // Earth: heat rail bulge / label, triangle (left); shield rail, sonar rings, schematic (right)
      const labelHalf = G.fontSize * textAt(s) * 3;   // ~6 glyphs of the longest rail label
      const left = Math.min(L(lx - W * G.heat.bulgeW), L(lx) - labelHalf, L(W * G.energyTri.xW - G.energyTri.size / 2));
      const right = Math.max(Rr(rx + W * G.heat.bulgeW), Rr(rx) + labelHalf, Rr(W * G.sonar.xW + G.sonar.r * G.sonar.ring2));
      const leftInner = L(W * G.energyTri.xW + G.energyTri.size / 2);
      const rightInner = Rr(W * G.schematic.xW + G.schematic.dxC - G.schematic.size / 2);
      const bottom = Math.max(Y(G.heat.labelY), G.weapons.y + (G.weapons.barGap + G.weapons.barH) * s);
      const tape = G.tape.halfC * s;
      check(`C38: Earth glass inside the view and off the centre (${tag})`,
        left >= 0 && right <= W && leftInner < cx && rightInner > cx && bottom <= G.unitsPerHeight && tape < cx
          && Y(G.heat.top) > G.tape.markerY,
        `left ${left.toFixed(0)}, right ${right.toFixed(0)} of ${W.toFixed(0)}, inner ${leftInner.toFixed(0)} / ${rightInner.toFixed(0)}, bottom ${bottom.toFixed(0)}`);
      // Venus: heat pills, core (with its hit area), speedometer (left); shield arcs, radar, cloak (right)
      const vl = W * V.heat.xW, vr = W * (1 - V.heat.xW);
      const VL = (u) => vl + (u - vl) * s, VR = (u) => vr + (u - vr) * s;
      const vLeft = Math.min(VL(vl - V.heat.bulge - V.heat.pillW / 2), VL(vl) - labelHalf, VL(W * V.core.xW + V.core.dxC - V.core.r * (1 + V.core.hitPad)));
      const vRight = Math.max(VR(W * V.shield.xW + V.shield.width / 2), VR(vr) + labelHalf, VR(W * V.sonar.xW + V.sonar.dxC + V.sonar.r));
      const vLeftInner = VL(W * V.speed.xW + V.speed.dxC + V.speed.r);
      const vRightInner = VR(W * V.camo.xW + V.camo.dxC - COCKPIT_CAMO_FIGURE.shoulderX);
      check(`C38: Venus glass inside the view and off the centre (${tag})`,
        vLeft >= 0 && vRight <= W && vLeftInner < cx && vRightInner > cx,
        `left ${vLeft.toFixed(0)}, right ${vRight.toFixed(0)} of ${W.toFixed(0)}, inner ${vLeftInner.toFixed(0)} / ${vRightInner.toFixed(0)}`);
      // [C41] Mercury: heat slats, prism (with its hit area), speed ladder (left); shield slats, armour, radar (right);
      // each side scaled around its slat column (sideX) at scale.anchorY like Earth / Venus; tape and arm readouts
      const M = COCKPIT_GLASS_MERCURY, MH = M.heat;
      const ml = W * MH.xW, mr = W * (1 - MH.xW), may = M.scale.anchorY;
      const ML = (u) => ml + (u - ml) * s, MR = (u) => mr + (u - mr) * s, MY = (u) => may + (u - may) * s;
      const prismX = W * M.prism.xW + M.prism.dxC, prismHalf = M.prism.s * (1 + M.prism.hitPad);
      const mLeft = Math.min(ML(ml - MH.slant), ML(ml + MH.labelDx) - labelHalf, ML(prismX - prismHalf));
      const mRight = Math.max(MR(mr + MH.slant), MR(mr - MH.labelDx) + labelHalf, MR(W * M.sonar.xW + M.sonar.dxC + M.sonar.r));
      const mLeftInner = Math.max(ML(prismX + prismHalf), ML(W * M.speed.xW + M.speed.dxC + M.speed.w));
      const mRightInner = MR(W * M.armor.xW + M.armor.dxC - M.armor.size / 2);
      const mBottom = Math.max(MY(M.prism.labelY), MY(MH.labelY), M.weapons.y + (M.weapons.dotDy + M.weapons.dotH / 2) * s);
      const mTapeBottom = M.tape.y + (M.tape.markerDy + M.tape.markerS) * s;
      check(`C41: Mercury glass inside the view and off the centre (${tag})`,
        mLeft >= 0 && mRight <= W && mLeftInner < cx && mRightInner > cx && mBottom <= G.unitsPerHeight
          && M.tape.halfC * s < cx && (MY(MH.top) > mTapeBottom || ML(ml + MH.w) < cx - M.tape.halfC * s),   // slats under or beside the tape
        `left ${mLeft.toFixed(0)}, right ${mRight.toFixed(0)} of ${W.toFixed(0)}, inner ${mLeftInner.toFixed(0)} / ${mRightInner.toFixed(0)}, bottom ${mBottom.toFixed(0)}`);
      const mArm = cx - W * M.weapons.dxW + (M.weapons.barW / 2) * s;   // left arm readout's inner end
      check(`C41: Mercury arm readouts apart (${tag})`, mArm < cx, `${mArm.toFixed(0)} of ${cx.toFixed(0)}`);
      // [C44] Mars: heat blocks, triangle (with its hit area), speed dial (left); armour blocks, mech, square radar
      // (right); each side scaled around its block column (sideX) at scale.anchorY; tape and arm readouts
      const A = COCKPIT_GLASS_MARS, AH = A.heat;
      const al = W * AH.xW, ar = W * (1 - AH.xW), aay = A.scale.anchorY;
      const AL = (u) => al + (u - al) * s, AR = (u) => ar + (u - ar) * s, AY = (u) => aay + (u - aay) * s;
      const triX = W * A.tri.xW + A.tri.dxC, triHalf = A.tri.s * (1 + A.tri.hitPad);
      const dialX = W * A.speed.xW + A.speed.dxC, radarX = W * A.sonar.xW + A.sonar.dxC, armorX = W * A.armor.xW + A.armor.dxC;
      const aLeft = Math.min(AL(al), AL(al + AH.labelDx) - labelHalf, AL(triX - triHalf), AL(dialX - A.speed.r));
      const aRight = Math.max(AR(ar), AR(ar - AH.labelDx) + labelHalf, AR(radarX + A.sonar.r));
      const aLeftInner = Math.max(AL(triX + triHalf), AL(dialX + A.speed.r));
      const aRightInner = Math.min(AR(armorX - A.armor.size / 2), AR(radarX - A.sonar.r));
      const Wa = A.weapons;
      const aBottom = Math.max(AY(A.tri.labelY), AY(AH.labelY), AY(A.armor.y + A.armor.labelDy),
        Wa.y + Math.max(Wa.digitH, Wa.blockDy + Wa.blockS) * s);
      const aTapeBottom = A.tape.y + A.tape.majorH * s;
      check(`C44: Mars glass inside the view and off the centre (${tag})`,
        aLeft >= 0 && aRight <= W && aLeftInner < cx && aRightInner > cx && aBottom <= G.unitsPerHeight
          && A.tape.halfC * s < cx && (AY(AH.top) > aTapeBottom || AL(al + AH.w) < cx - A.tape.halfC * s),   // blocks under or beside the tape
        `left ${aLeft.toFixed(0)}, right ${aRight.toFixed(0)} of ${W.toFixed(0)}, inner ${aLeftInner.toFixed(0)} / ${aRightInner.toFixed(0)}, bottom ${aBottom.toFixed(0)}`);
      // left arm readout's inner end (counter + spin ring, or the readiness blocks) and the right one's outer start
      const reachIn = Math.max(Wa.ringDx + Wa.ringR + Wa.ringWidth / 2, Wa.digitDx + 2 * Wa.digitStep + Wa.digitW,
        Wa.blockDx + (Wa.blocks - 1) * Wa.blockStep + Wa.blockS);
      const reachOut = Math.min(Wa.digitDx, Wa.blockDx);
      const aArmL = cx - W * Wa.dxW + reachIn * s, aArmR = cx + W * Wa.dxW + reachOut * s;
      check(`C44: Mars arm readouts apart (${tag})`, aArmL < cx && aArmR > cx && aArmL < aArmR,
        `${aArmL.toFixed(0)} / ${aArmR.toFixed(0)} of ${cx.toFixed(0)}`);
      // DOM crosshair group (lock ring 24 px, hit direction arcs 72 px radius, arm readouts 22 + 92 px wide) on screen
      const reach = Math.max(72, 22 + 92) * s;
      check(`C38: DOM crosshair group on screen (${tag})`, reach < sc.h / 2 && reach < sc.w / 2, `${reach.toFixed(0)} px`);
    }
  }
}

/**
 * [C41] vsplit shutter (CockpitFrame.shutterVsplit; geometry COCKPIT_SHUTTER_VSPLIT, docs/notes/c40-mercury-cockpit-models.md
 * "Clona Merkuru"): the view at the plates' depth is (refHalfHeight x aspect, refHalfHeight) x depth / refDepth (another
 * fov scales the plates the same way, so the reference fov is enough). Closed: the plates (x stretched by
 * max(1, hw / refHalfWidth)) cover the whole view. Open (shutter 0): the top plate's lowest seam point is above the view,
 * the bottom plate's highest under it. Seam fade from full to off.
 */
function checkVsplit() {
  const V = COCKPIT_SHUTTER_VSPLIT, H = COCKPIT_HELMET;
  const k = V.depth / H.refDepth;
  const halfH = H.refHalfHeight * k;
  const seamLow = Math.min(...V.seam.map((p) => p[1])), seamHigh = Math.max(...V.seam.map((p) => p[1]));
  const aspects = [...SCREENS.map((sc) => [sc.name, sc.w / sc.h]), ['21:9', 21 / 9]];
  for (const [name, aspect] of aspects) {
    const hw = H.refHalfHeight * aspect;
    const sx = Math.max(1, hw / H.refHalfWidth);
    const halfW = hw * k;
    check(`C41: vsplit closed covers the view (${name})`,
      V.halfWidth * sx >= halfW && V.plateReach >= halfH && V.seam[V.seam.length - 1][0] * sx >= halfW,
      `plates ${(V.halfWidth * sx).toFixed(2)} x ${V.plateReach} m, view ${halfW.toFixed(2)} x ${halfH.toFixed(2)} m`);
  }
  check('C41: vsplit open clears the view (top plate above, bottom plate under)',
    seamLow + V.travel > halfH && -seamHigh - V.travel < -halfH,
    `top plate from ${(seamLow + V.travel).toFixed(2)}, bottom plate to ${(seamHigh - V.travel).toFixed(2)}, view +-${halfH.toFixed(2)} m`);
  check('C41: vsplit seam fades from full to off', V.seamFullFrom > V.seamOffBelow && V.seamOffBelow >= 0 && V.seamFullFrom <= 1);
  check('C41: mercury layout uses vsplit, its helmet set and the shield console',
    COCKPIT_LAYOUTS.mercury?.shutter?.kind === 'vsplit' && COCKPIT_LAYOUTS.mercury.console === 'shield'
      && COCKPIT_LAYOUTS.mercury.glass === 'mercury' && !!COCKPIT_LAYOUTS.mercury.helmet);
}

/**
 * [C44] drop shutter (CockpitFrame.shutterDrop; geometry COCKPIT_SHUTTER_DROP, docs/notes/c43-mars-cockpit-models.md
 * "Clona Marsu"): the plate (half size plateHalf, centred on the view when closed, x stretched by max(1, hw /
 * refHalfWidth)) lies at depth[0..1]; the view there is (refHalfHeight x aspect, refHalfHeight) x depth / refDepth, the
 * far depth the largest. Closed covers the view (also lifted by the jerk), open (slid down) its top edge is under the
 * view. The phases run in order, steam has a puff count per tier (none on minimal).
 */
function checkDrop() {
  const D = COCKPIT_SHUTTER_DROP, H = COCKPIT_HELMET_MARS;
  const k = D.depth[1] / H.refDepth;
  const halfH = H.refHalfHeight * k;
  const aspects = [...SCREENS.map((sc) => [sc.name, sc.w / sc.h]), ['21:9', 21 / 9]];
  for (const [name, aspect] of aspects) {
    const hw = H.refHalfHeight * aspect;
    const sx = Math.max(1, hw / H.refHalfWidth);
    const halfW = hw * k;
    check(`C44: drop closed covers 100 % of the view (${name})`,
      D.plateHalf[0] * sx >= halfW && D.plateHalf[1] - D.jerk >= halfH,
      `plate ${(D.plateHalf[0] * sx).toFixed(2)} x ${D.plateHalf[1]} m (jerk ${D.jerk}), view ${halfW.toFixed(2)} x ${halfH.toFixed(2)} m`);
  }
  check('C44: drop open clears the view (plate top under the view)', D.plateHalf[1] - D.slide < -halfH,
    `plate top ${(D.plateHalf[1] - D.slide).toFixed(2)}, view bottom ${(-halfH).toFixed(2)} m`);
  check('C44: drop phases in order (jerk, latches, slide)', D.jerkEnd > 0 && D.lockEnd > D.jerkEnd && D.lockEnd < 1
    && D.steam.from >= 0 && D.steam.to > D.steam.from && D.steam.to <= 1);
  const P = D.steam.puffs;
  check('C44: steam puffs by graphics tier (none on minimal)', P.full >= P.reduced && P.reduced >= P.minimal && P.minimal === 0,
    `${P.full} / ${P.reduced} / ${P.minimal}`);
  check('C44: mars layout uses drop, its helmet set, the heavy console and the mars glass',
    COCKPIT_LAYOUTS.mars?.shutter?.kind === 'drop' && COCKPIT_LAYOUTS.mars.console === 'heavy'
      && COCKPIT_LAYOUTS.mars.glass === 'mars' && COCKPIT_LAYOUTS.mars.helmet === COCKPIT_HELMET_MARS);
}

/**
 * [C41 QA] Side screens next to the console levers with the game's own layout: the Mercury shield screens (shL / shR)
 * and the Venus holo boards (holoL / holoR) measured from their GLB files (lever reach as CockpitConsole: the lever
 * subtree's box from its foot; frames / boards as the console takes them) and placed by placeSideScreen (the function the
 * console uses), touch scale min..max on SCREENS and the QA report's screens. Each screen keeps at least
 * SIDE_SCREEN_MIN_SHARE of its normal size, stays within the console limit, off the centre and clear of the lever.
 */
async function checkSideScreens(data) {
  let THREE, loadCockpitPart, disposeCockpitScene, collectPart, findPart, SCREEN_PREFIX;
  try {
    THREE = await import('three');
    ({ loadCockpitPart, disposeCockpitScene } = await import('../src/view/cockpit/cockpitModels.js'));
    ({ collectPart, findPart, SCREEN_PREFIX } = await import('../src/view/cockpit/modelParts.js'));
  } catch (err) {
    check('C41 QA: three.js and the model helpers load', false, String(err));
    return;
  }
  const lookup = (layout) => Object.values(data.factions ?? {}).find((f) => f.layout === layout)?.models?.maskConsole;
  const leverReach = (scene) => {
    let top = 0, half = 0;
    for (const name of ['lever_legs', 'lever_torso']) {
      const b = collectPart(findPart(scene, name))?.box;
      if (!b || b.isEmpty()) return null;
      top = Math.max(top, b.max.y); half = Math.max(half, -b.min.x, b.max.x);
    }
    return { top, half };
  };
  const screenBox = (node) => {   // the screen* meshes of node in its space (CockpitConsole screenBoxOf)
    if (!node) return null;
    node.updateWorldMatrix(true, true);
    const inv = new THREE.Matrix4().copy(node.matrixWorld).invert();
    let box = null;
    node.traverse((o) => {
      if (!o.isMesh || !SCREEN_PREFIX.test(o.material?.name ?? '')) return;
      if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
      const b = o.geometry.boundingBox.clone().applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld));
      box = box ? box.union(b) : b;
    });
    return box;
  };
  const SH = COCKPIT_SHIELD, CA = COCKPIT_CAPSULE, HV = COCKPIT_HEAVY;
  const consoles = [
    {
      name: 'Mercury shield screens', path: lookup('mercury'), cfg: SH,
      frame: (scene) => {
        const l = collectPart(findPart(scene, COCKPIT_SHIELD_SCREENS.mesh.shL), null, true)?.box;
        const r = collectPart(findPart(scene, COCKPIT_SHIELD_SCREENS.mesh.shR), null, true)?.box;
        return l && r ? { fw: Math.max(l.max.x - l.min.x, r.max.x - r.min.x), fh: l.max.y - l.min.y } : null;
      },
      side: (fh) => ({ fromEdge: SH.screenSide.fromEdge, bottom: SH.screenSide.bottom, top: SH.screenSide.bottom + fh }),
      narrow: [SH.screenScaleNarrow, SH.screenNarrowW, SH.screenWideW],
      gap: SH.screenLeverGap, innerMaxW: SH.screenInnerMaxW, minShare: SH.screenMinShare,
      innerNarrowW: SH.screenInnerMaxNarrowW, innerAspect: SH.screenInnerAspect, leverCapped: true,   // [C44 QA]
    },
    {
      name: 'Venus holo boards', path: lookup('venus'), cfg: CA,
      frame: (scene) => {
        const l = screenBox(findPart(scene, COCKPIT_CAPSULE_SCREENS.mesh.holoL));
        const r = screenBox(findPart(scene, COCKPIT_CAPSULE_SCREENS.mesh.holoR));
        return l && r ? { fw: Math.max(l.max.x - l.min.x, r.max.x - r.min.x), fh: CA.holoSide.top - CA.holoSide.bottom } : null;
      },
      side: () => CA.holoSide,
      narrow: [CA.holoScaleNarrow, CA.holoNarrowW, CA.holoWideW],
      gap: CA.holoLeverGap, innerMaxW: CA.holoInnerMaxW, minShare: CA.holoMinShare,
    },
    {
      // [C44] Mars CRTs: the plate centre (node origin) centerIn from the side (centerInNarrow on narrow screens), the frame
      // bottom at the file's height; the unit is capped by the frame top at the scale ks (CockpitConsole.layoutHeavy)
      name: 'Mars heavy CRTs', path: lookup('mars'), cfg: HV,
      frame: (scene) => {
        const nl = findPart(scene, COCKPIT_HEAVY_SCREENS.mesh.hvRadar), nr = findPart(scene, COCKPIT_HEAVY_SCREENS.mesh.hvMech);
        const l = collectPart(nl, null, true)?.box, r = collectPart(nr, null, true)?.box;
        if (!l || !r) return null;
        return { fw: Math.max(l.max.x - l.min.x, r.max.x - r.min.x), fh: l.max.y - l.min.y, minX: l.min.x,
          bottom: nl.matrixWorld.elements[13] + l.min.y };
      },
      side: (fh, fr) => ({ fromEdge: HV.screenSide.centerIn + fr.minX, bottom: fr.bottom, top: fr.bottom + fh }),
      fromEdgeAt: (ks, t, fr) => HV.screenSide.centerInNarrow + (HV.screenSide.centerIn - HV.screenSide.centerInNarrow) * t
        + fr.minX * ks,
      topAt: (ks, fr) => fr.bottom + fr.fh * ks,
      narrow: [HV.screenScaleNarrow, HV.screenNarrowW, HV.screenWideW],
      gap: HV.screenLeverGap, innerMaxW: HV.screenInnerMaxW, minShare: HV.screenMinShare,
      innerNarrowW: HV.screenInnerMaxNarrowW, innerAspect: HV.screenInnerAspect, leverCapped: true,   // [C44 QA]
    },
  ];
  const S = CONTROLS_RANGES.touchScale;
  const so = {}, sp = {};
  const limitShare = COCKPIT_CONSOLE.sideHeight;
  for (const c of consoles) {
    const scene = c.path ? await loadCockpitPart(c.path) : null;
    const reach = scene ? leverReach(scene) : null;
    const fr = scene ? c.frame(scene) : null;
    check(`C41 QA: ${c.name}: model measured (levers, frames)`, !!(reach && fr), c.path ?? 'no data entry');
    if (!reach || !fr) { if (scene) disposeCockpitScene(scene); continue; }
    const side = c.side(fr.fh, fr);
    let worst = Infinity, worstTag = '', bad = 0;
    for (const sc of [...SCREENS, ...SIDE_SCREENS_EXTRA]) {
      for (let scale = S.min; scale <= S.max + 1e-9; scale += S.step) {
        const u = Math.min(sc.w, sc.h) * scale, W = sc.w / u;
        const [kn, nw, ww] = c.narrow;
        const t = Math.min(1, Math.max(0, (W - nw) / (ww - nw)));
        const ks = kn + (1 - kn) * t;
        const uh = Math.min(u, (limitShare * sc.h) / (c.topAt ? c.topAt(ks, fr) : side.top));   // [C44] Mars: top at ks
        const fromEdge = c.fromEdgeAt ? c.fromEdgeAt(ks, t, fr) : side.fromEdge;
        const lc = sc.w / 2 - (W / 2 - c.cfg.lever.insetW * W) * u;
        // [C44 QA] Mercury / Mars levers sized in a unit capped by the console limit (CockpitConsole lu)
        const lu = c.leverCapped ? Math.min(u, (limitShare * sc.h) / (c.cfg.lever.height + reach.top)) : u;
        if (c.leverCapped && (c.cfg.lever.height + reach.top) * lu > limitShare * sc.h + 1e-6) {
          check(`C44 QA: ${c.name}: lever within the limit (${sc.name}, touch ${scale.toFixed(1)})`, false);
        }
        Object.assign(so, {
          limit: limitShare * sc.h, outer: fromEdge * uh, bottom: side.bottom * uh, k: ks * uh, fw: fr.fw, fh: fr.fh,
          leverOut: lc - reach.half * lu, leverIn: lc + reach.half * lu, leverTop: (c.cfg.lever.height + reach.top) * lu + c.gap * u,
          gap: c.gap * u, innerMax: innerMaxPx(sc.w, sc.h, c.innerMaxW, c.innerNarrowW, c.innerAspect), minShare: c.minShare,
        });
        placeSideScreen(so, sp);
        const share = sp.k / so.k;
        const top = sp.bottom + fr.fh * sp.k, inner = sp.outer + fr.fw * sp.k;
        const clear = sp.mode === 'free' || (sp.mode === 'above' ? sp.bottom >= so.leverTop - 1e-6
          : sp.mode === 'inside' ? sp.outer >= so.leverIn : inner <= so.leverOut);
        const tag = `${sc.name}, touch ${scale.toFixed(1)}`;
        if (share < worst) { worst = share; worstTag = `${tag} (${sp.mode})`; }
        if (share < SIDE_SCREEN_MIN_SHARE || top > so.limit + 1e-6 || inner >= sc.w / 2 || !clear) {
          bad++;
          check(`C41 QA: ${c.name} (${tag})`, false,
            `${sp.mode}, size ${(share * 100).toFixed(0)} %, top ${(top / sc.h * 100).toFixed(1)} %, inner edge ${inner.toFixed(0)} of ${sc.w / 2}, lever clear ${clear}`);
        }
      }
    }
    check(`C41 QA: ${c.name} visible next to the levers, >= ${SIDE_SCREEN_MIN_SHARE * 100} % size, within the limit`, bad === 0,
      `smallest ${(worst * 100).toFixed(0)} % at ${worstTag}`);
    disposeCockpitScene(scene);
  }
}

run().catch((err) => { out.innerHTML = `<span class="bad">ERROR</span> ${err?.stack ?? err}`; });
