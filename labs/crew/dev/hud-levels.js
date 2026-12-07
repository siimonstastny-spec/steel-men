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

run().catch((err) => { out.innerHTML = `<span class="bad">ERROR</span> ${err?.stack ?? err}`; });
