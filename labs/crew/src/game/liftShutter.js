// STEEL MEN: Crew - timing of the cockpit shutter against the own lift ride (block C67, team deathmatch). Pure functions,
// no DOM / three.js (tested in dev/tdm-test.js). The ride's time left = sim.player.arriving (s, 0 = not riding).
//
//   bootOpenDue(rideLeft, shown, visible, openSeconds) -> true: release the held boot shutter now (round start)
//   liftShutterClosed(rideLeft, visible, openSeconds) -> 1 closed .. 0 open (respawn ride; ArenaView.setShutter)
//
// visible = TDM_VIEW.rideVisibleSeconds: the shutter is fully open with this much ride left.

const MIN_OPEN_SECONDS = 1e-6;   // guards the division (an opening of 0 s = a jump)

/**
 * Round start: the boot sequence holds its shutter closed until the own ride has `visible + openSeconds` left, so the
 * opening (openSeconds, the boot timing) ends with `visible` s of the ride to watch. Not riding: due once the mech has
 * been up this round (`shown`, reinforce.js mechShown - a late network client), held while it still waits for its first
 * ride (start delay).
 */
export function bootOpenDue(rideLeft, shown, visible, openSeconds) {
  if (!(rideLeft > 0)) return !!shown;
  return rideLeft <= Math.max(0, visible) + Math.max(0, openSeconds);
}

/**
 * Respawn ride: shutter closure 1 (closed) .. 0 (open). Closed until `visible + openSeconds` of the ride are left, then
 * opens linearly, fully open with `visible` left and through the arrival.
 */
export function liftShutterClosed(rideLeft, visible, openSeconds) {
  if (!(rideLeft > 0)) return 0;
  const v = Math.max(0, visible);
  const o = Math.max(MIN_OPEN_SECONDS, openSeconds);
  const k = (rideLeft - v) / o;
  return k <= 0 ? 0 : k >= 1 ? 1 : k;
}
