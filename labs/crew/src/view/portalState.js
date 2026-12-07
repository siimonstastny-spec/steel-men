// STEEL MEN: Crew - which Defense portals are open (block C25, read by the portal view, the HUD banner, the radar and
// the sounds). Portals open one by one (block C24 keeps the state in sim.defense, src/sim/defense.js); read defensively:
//   sim.defense.openMask                  bit i set = portal i open (preferred)
//   sim.defense.openPortals + portalOrder the first openPortals entries of portalOrder (portal indexes) are open
//                                         (portalOrder missing = portals 0..n-1 in index order)
//   neither (an older simulation / mirror) = every portal open
// Openings are detected by the change of this mask (no event needed, the same on a network client whose mirror carries
// the state). Leaf module: pure reads, no allocation.

const MAX_PORTALS = 31;   // bits of a 32-bit integer mask (sign bit unused)
const ALL = 0x7fffffff;

/** Bit mask of the open portals (bit i = portal i), limited to the first `count` portals */
export function openPortalMask(sim, count) {
  const n = Math.min(count, MAX_PORTALS);
  const all = n >= MAX_PORTALS ? ALL : (1 << n) - 1;
  const d = sim.defense;
  if (!d) return all;
  if (Number.isFinite(d.openMask)) return d.openMask & all;
  if (Number.isFinite(d.openPortals)) {
    const k = Math.max(0, Math.min(n, Math.floor(d.openPortals)));
    const order = Array.isArray(d.portalOrder) ? d.portalOrder : null;
    if (!order) return k >= MAX_PORTALS ? ALL : (1 << k) - 1;
    let mask = 0;
    for (let j = 0; j < k && j < order.length; j++) {
      const p = order[j];
      if (p >= 0 && p < n) mask |= 1 << p;
    }
    return mask;
  }
  return all;
}

/** Portal i is open in the mask */
export const portalIsOpen = (mask, i) => i < MAX_PORTALS && ((mask >>> i) & 1) === 1;

/** First portal that is open in `mask` and was not in `prev` (-1 = none); several at once: the lowest */
export function newlyOpened(prev, mask) {
  const added = mask & ~prev;
  if (!added) return -1;
  return 31 - Math.clz32(added & -added);
}
