// STEEL MEN: Crew - who a destroyed player may watch (block C20). Pure reads of the simulation state: no state change,
// no allocation, no clock - the spectator view (PlayerController + ArenaView) calls these on the host, a client's
// mirror or single player alike, so watching never changes the simulation.
// Rules: a living mech other than the viewer; in a team match only the viewer's teammates, in a free-for-all anyone.
// The round of a destroyed player ends only with the match (sim.phase 'over').

/** Mech i may be watched by viewer v */
export function canSpectate(sim, viewer, i) {
  const mechs = sim.mechs;
  if (i === viewer || i < 0 || i >= mechs.length || viewer < 0 || viewer >= mechs.length) return false;
  const m = mechs[i];
  return m.alive && (sim.match.ffa === true || m.team === mechs[viewer].team);
}

/**
 * The next mech to watch from `current` in direction dir (+1 / -1, mech order, wrapping); current = -1 starts at the
 * viewer. Returns -1 when nobody may be watched.
 */
export function stepSpectate(sim, viewer, current, dir) {
  const n = sim.mechs.length;
  const from = current >= 0 && current < n ? current : viewer;
  const step = dir < 0 ? -1 : 1;
  for (let k = 1; k <= n; k++) {
    const i = (((from + step * k) % n) + n) % n;
    if (canSpectate(sim, viewer, i)) return i;
  }
  return -1;
}

/**
 * The first mech to watch after the viewer's mech went down: in a free-for-all its killer while it stands (who beat
 * you), else the nearest mech it may watch (lowest index on a tie). -1 = nobody.
 */
export function firstSpectate(sim, viewer) {
  const mechs = sim.mechs;
  if (viewer < 0 || viewer >= mechs.length) return -1;
  const me = mechs[viewer];
  if (canSpectate(sim, viewer, me.killer)) return me.killer;
  let best = -1, bestD = Infinity;
  for (let i = 0; i < mechs.length; i++) {
    if (!canSpectate(sim, viewer, i)) continue;
    const dx = mechs[i].x - me.x, dz = mechs[i].z - me.z;
    const d = dx * dx + dz * dz;
    if (d < bestD) { bestD = d; best = i; }
  }
  return best;
}
