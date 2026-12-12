// STEEL MEN: Crew - block C81: icons of the energy split corners (user 2026-12-11: "u trojúhelníku s rozdělením energie
// je ve všech HUD potřeba mít texty nebo ikonky, čeho se to týká. ikonky jako třeba ruce, nohy a štít"). One shared
// definition for every HUD that draws the split (glass Earth / Venus / Mercury / Mars, the console's tri screen):
//   0 = shield  (corner a)  - shield outline
//   1 = weapons (corner b)  - mech arm holding a gun ("ruce")
//   2 = move    (corner c)  - mech leg with its foot ("nohy")
// The order is the energy split's (shield, weapons, move) and the corners' a / b / c (triCorners, triGeometry).
//
// Shapes are command lists in a unit square centred on 0 (x right, y down, extent -0.5 .. 0.5); the Path2D objects are
// built once when the module loads (no allocation while drawing), energyIconSvgD gives the same shape as an SVG `d`.
// Stroke only: a dark rim under the colour (as the glass HUD's lines). Sizes, gaps and directions are in the configs
// (COCKPIT_GLASS.energyIcon + `icon` of each energy element, COCKPIT_SCREENS.triIcon, COCKPIT_MASK_SCREENS.triIcon).

const TAU = Math.PI * 2;
const DEG = Math.PI / 180;

/** Icon ids in the energy split's order (= corners a, b, c) */
export const ENERGY_ICON = { shield: 0, weapons: 1, move: 2 };
export const ENERGY_ICON_COUNT = 3;

// commands: ['M', x, y] move, ['L', x, y] line, ['Q', cx, cy, x, y] quadratic curve, ['O', x, y, r] circle, ['Z'] close
const SHAPES = [
  // shield: heater shield outline + a centre rib
  [
    ['M', -0.38, -0.44], ['L', 0.38, -0.44], ['L', 0.38, 0], ['Q', 0.38, 0.3, 0, 0.48], ['Q', -0.38, 0.3, -0.38, 0], ['Z'],
    ['M', 0, -0.3], ['L', 0, 0.28],
  ],
  // weapons: shoulder pad, upper arm, forearm with the gun body, barrel (right), grip
  [
    ['M', -0.46, -0.44], ['L', -0.12, -0.44], ['L', -0.12, -0.2], ['L', -0.46, -0.2], ['Z'],
    ['M', -0.29, -0.2], ['L', -0.29, 0.04],
    ['M', -0.42, 0.04], ['L', 0.22, 0.04], ['L', 0.22, 0.26], ['L', -0.42, 0.26], ['Z'],
    ['M', 0.22, 0.15], ['L', 0.48, 0.15],
    ['M', 0.04, 0.26], ['L', 0.04, 0.44],
  ],
  // move: hip joint, thigh forward to the knee, shin back to the ankle, foot
  [
    ['O', -0.12, -0.36, 0.1],
    ['M', -0.06, -0.28], ['L', 0.18, -0.04], ['L', -0.04, 0.3],
    ['M', -0.34, 0.44], ['L', 0.36, 0.44], ['L', 0.24, 0.3], ['L', -0.24, 0.3], ['Z'],
  ],
];

function buildPath(cmds) {
  const p = new Path2D();
  for (const c of cmds) {
    if (c[0] === 'M') p.moveTo(c[1], c[2]);
    else if (c[0] === 'L') p.lineTo(c[1], c[2]);
    else if (c[0] === 'Q') p.quadraticCurveTo(c[1], c[2], c[3], c[4]);
    else if (c[0] === 'O') { p.moveTo(c[1] + c[3], c[2]); p.arc(c[1], c[2], c[3], 0, TAU); }
    else p.closePath();
  }
  return p;
}

// built once (no Path2D outside a browser: hudFit's arithmetic may load this module elsewhere)
const PATHS = typeof Path2D === 'undefined' ? null : SHAPES.map(buildPath);

/**
 * Draw energy icon `id` (ENERGY_ICON) centred at (x, y), `size` wide (current canvas units). lineShare / rimShare =
 * stroke width / dark rim per side as shares of the size; rimColor null = no rim. No allocation.
 */
export function drawEnergyIcon(ctx, id, x, y, size, color, lineShare, rimColor = null, rimShare = 0) {
  if (!PATHS) return;
  const p = PATHS[id];
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size, size);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  if (rimColor && rimShare > 0) {
    ctx.lineWidth = lineShare + 2 * rimShare;
    ctx.strokeStyle = rimColor;
    ctx.stroke(p);
  }
  ctx.lineWidth = lineShare;
  ctx.strokeStyle = color;
  ctx.stroke(p);
  ctx.restore();
}

/**
 * Centre of a corner icon: `dist` from the anchor (ax, ay) in the direction `deg` (degrees counterclockwise from the
 * right, as the Venus arcDeg; y down) -> out { x, y }
 */
export function energyIconPos(ax, ay, deg, dist, out) {
  out.x = ax + dist * Math.cos(deg * DEG);
  out.y = ay - dist * Math.sin(deg * DEG);
  return out;
}

/** The same shape as an SVG path `d` in the unit square (for a future DOM / SVG HUD; strokes only) */
export function energyIconSvgD(id) {
  let d = '';
  for (const c of SHAPES[id]) {
    if (c[0] === 'O') {
      const [, x, y, r] = c;
      d += `M${x + r} ${y}A${r} ${r} 0 1 1 ${x - r} ${y}A${r} ${r} 0 1 1 ${x + r} ${y}Z`;
    } else d += c[0] + c.slice(1).join(' ');
  }
  return d;
}
