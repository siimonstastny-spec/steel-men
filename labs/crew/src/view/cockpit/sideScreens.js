// STEEL MEN: Crew - [C41 QA] placement of a console's side screen (Mercury shield screens shL / shR, Venus holo boards)
// next to the console lever of its side (CockpitConsole.layoutShield / layoutCapsule; dev/hud-levels.js checks the same
// function with the measured models). The levers are touch controls sized in the control unit u, the side screens are
// capped (a smaller unit when their top would pass COCKPIT_CONSOLE.sideHeight), so at a large touch scale a lever can
// reach under a screen and even above the console limit. Order of choice:
//   1. the lever is not under the screen: the screen stays at its place and size;
//   2. above the lever, smaller so its top stays within the limit, if it keeps at least minShare of its size;
//   3. otherwise beside the lever at its normal bottom: outside (between the side edge and the lever) or inside (from the
//      lever towards the centre, its inner edge at most innerMax from the side edge), whichever is bigger;
//      if neither is bigger than "above", above (never smaller than any choice, never zero while any room is left);
//   4. [C46 QA] still below the size floor minK (optional, > 0): above the lever at minK, its top past the limit
//      (mode 'aboveMin'; Venus holo boards at 4:3 and touch 1.4 were 74 x 36 px, unreadable).
// Pure arithmetic (no three.js, no DOM), all lengths in CSS px measured from the left side edge for the left screen
// (the right screen is its mirror). No allocation: the result is written into `out`.

/**
 * @param {{ limit: number, outer: number, bottom: number, k: number, fw: number, fh: number,
 *   leverOut: number, leverIn: number, leverTop: number, gap: number, innerMax: number, minShare: number }} o
 *   limit: highest allowed top (px above the screen bottom edge); outer / bottom: the screen's outer frame edge (px from
 *   the side edge) and frame bottom (px above the bottom edge) at its normal place; k: its normal scale (px per file
 *   unit); fw / fh: frame width / height (file units); leverOut / leverIn: the lever's outer / inner edge (px from the
 *   side edge); leverTop: its top incl. the gap (px above the bottom edge); gap: px between lever and screen sideways;
 *   innerMax: farthest inner frame edge (px from the side edge); minShare: smallest share of k accepted above the lever;
 *   minK (optional): size floor (px per file unit) - below it the screen goes above the lever at minK past the limit
 * @param {{ k: number, outer: number, bottom: number, mode: string }} out
 *   mode 'free' | 'above' | 'outside' | 'inside' | 'aboveMin'
 */
export function placeSideScreen(o, out) {
  out.k = o.k; out.outer = o.outer; out.bottom = o.bottom; out.mode = 'free';
  const under = o.leverIn > o.outer && o.leverOut < o.outer + o.fw * o.k && o.leverTop > o.bottom;
  if (!under) return out;
  const fit = (o.limit - o.bottom) / o.fh;   // the tallest scale at the normal bottom
  const kAbove = clampK(Math.min(o.k, (o.limit - o.leverTop) / o.fh));
  if (kAbove >= o.minShare * o.k) { setOut(out, kAbove, o.outer, o.leverTop, 'above'); return out; }
  const kOutside = clampK(Math.min(o.k, fit, (o.leverOut - o.gap - o.outer) / o.fw));
  const inner = o.leverIn + o.gap;
  const kInside = clampK(Math.min(o.k, fit, (o.innerMax - inner) / o.fw));
  if (kInside >= kOutside && kInside > kAbove) setOut(out, kInside, inner, o.bottom, 'inside');
  else if (kOutside > kAbove) setOut(out, kOutside, o.outer, o.bottom, 'outside');
  else setOut(out, kAbove, o.outer, o.leverTop, 'above');
  const floor = Math.min(o.k, o.minK ?? 0);   // [C46 QA] never bigger than the screen's normal size
  if (out.k < floor) setOut(out, floor, o.outer, o.leverTop, 'aboveMin');
  return out;
}

/**
 * [C44 QA] Farthest inner frame edge (px from the side edge) for a w x h view: wideShare x w from aspect aspects[1] up,
 * narrowShare x w at aspects[0] and below, lerped between (a narrow view gives the screen beside the lever more room)
 */
export function innerMaxPx(w, h, wideShare, narrowShare = wideShare, aspects = null) {
  if (!aspects) return wideShare * w;
  const t = Math.min(1, Math.max(0, (w / h - aspects[0]) / (aspects[1] - aspects[0])));
  return (narrowShare + (wideShare - narrowShare) * t) * w;
}

/**
 * [C46 QA] innerMax with a floor: room for at least minPx of frame width beside the lever (leverIn + gap + minPx; minPx
 * grows with the view, CockpitConsole: minFramePx x hudViewScale), never past centreMax (the console's centre part).
 * Small views (4:3, touch 1.4) left the screens 52 x 24 px.
 */
export function innerMaxWithFloor(innerMax, leverIn, gap, minPx, centreMax) {
  return Math.max(innerMax, Math.min(leverIn + gap + minPx, centreMax));
}

function clampK(k) { return k > 0 ? k : 0; }

function setOut(out, k, outer, bottom, mode) {
  out.k = k; out.outer = outer; out.bottom = bottom; out.mode = mode;
}
