// STEEL MEN: Crew - block C32: headless checks of the HUD levels (no three.js scene, no simulation change):
// the setting (levels, default, Profile clean-up), the 40 % guard of the mask console (COCKPIT_CONSOLE.sideHeight,
// the same limit dev/sim-test.html checks for the monsters), the control targets on screen and away from the centre for
// 4:3 / 16:9 / 19.5:9 and the touch scale range, the faction style resolution (data/cockpit.json and without it).
// Block C37: the Venus capsule's 40 % guard (incl. the holo boards), the Venus glass inside the view, the layout
// resolution and the cockpit-by-body rule (cockpitKeyFor on a mock catalog).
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
import { cleanControls } from '../src/core/Profile.js';            // [C38]
import { crosshairSvg } from '../src/view/arenaStyles.js';          // [C38]
import { computeControlLayout, createControlLayout } from '../src/input/controlLayout.js';
import { cockpitKeyFor, resolveCockpitStyle } from '../src/view/cockpit/cockpitStyle.js';
import { litOf } from '../src/view/cockpit/hudValues.js';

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
    }
  }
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
          const dotR = r * COCKPIT_RINGS.dotRadiusShare[shape] + r * COCKPIT_RINGS.dotSizeShare;
          const body = shape === 'square' ? r * Math.SQRT2 : shape === 'hexagon' ? r * COCKPIT_RINGS.hexRadiusShare : r;   // [C37]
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
      // DOM crosshair group (lock ring 24 px, hit direction arcs 72 px radius, arm readouts 22 + 92 px wide) on screen
      const reach = Math.max(72, 22 + 92) * s;
      check(`C38: DOM crosshair group on screen (${tag})`, reach < sc.h / 2 && reach < sc.w / 2, `${reach.toFixed(0)} px`);
    }
  }
}

run().catch((err) => { out.innerHTML = `<span class="bad">ERROR</span> ${err?.stack ?? err}`; });
