// STEEL MEN: Crew - test fixture of the arena District 7 (block C27): zones, team pairs and the buildings as boxes, taken
// from the approved proposal (docs/maps/district7-proposal.html, its script: P, Z, PAIRS). dev/sim-test.js and
// dev/net-test.js use data/arenas/district7.json (block C28) when it exists and this fixture otherwise.
//   const { arena, source } = await loadDistrict7();   // source: 'data' | 'fixture'

const HALF = 180;
const ROUND_SHARE = 0.8;   // round models (cooling tower, fuel tank) count with this share of their box (as the proposal)

// [x, z, w, d, h, round] - slot a at (x, z), slot b (a different model of similar size) at the point mirror (-x, -z)
const CENTRE = [0, 0, 53, 55, 61.7];
const SLOTS = [
  [[-80, -151, 26, 58, 12.9], [33, 50, 13.7]],
  [[80, -152, 21, 49, 29.7], [25, 50, 28.8]],
  [[151, -80, 49, 23, 17.7], [58, 12, 14]],
  [[150, 80, 51, 25, 17.7], [60, 21, 12.1]],
  [[-82, -78, 54, 55, 54.9, 1], [51, 53, 45.7]],
  [[0, -70, 53, 27, 14.3], [53, 27, 12.3]],
  [[65, -75, 49, 43, 44.9], [52, 52, 12.1]],
  [[65, 0, 51, 59, 18.3], [52, 52, 19.5]],
  [[112, -36, 14, 14, 20.5], [20, 20, 20.1]],
  [[-34, -44, 7, 7, 7.8], [8, 7, 5.2]],
  [[-30, -118, 11, 10, 8.5, 1], [7, 7, 7.8]],
  [[118, 22, 7, 7, 5.2], [16, 10, 3.2]],
  [[0, -42, 11, 7, 2.8], [10, 10, 3.6]],
  [[10, -110, 27, 6, 4.5], [27, 2, 4.1]],
];

const box = (x, z, w, d, h, round) => {
  const s = round ? ROUND_SHARE : 1;
  return { x, z, w: w * s, d: d * s, h };
};

/** The fixture arena (a fresh object per call: the tests may patch it) */
export function district7Fixture() {
  const obstacles = [box(...CENTRE)];
  for (const [a, b] of SLOTS) {
    obstacles.push(box(a[0], a[1], a[2], a[3], a[4], a[5]));
    obstacles.push(box(-a[0], -a[1], b[0], b[1], b[2], b[3]));
  }
  return {
    id: 'district7',
    size: HALF * 2,
    wallHeight: 12,
    playerStart: { x: 0, z: 153, yawDeg: 0 },   // legacy fallback (ignored with spawn zones)
    obstacles,
    spawnZones: {
      zones: [
        { id: 'N', x: 0, z: -153, w: 60, d: 30 }, { id: 'S', x: 0, z: 153, w: 60, d: 30 },
        { id: 'E', x: 153, z: 0, w: 30, d: 60 }, { id: 'W', x: -153, z: 0, w: 30, d: 60 },
        { id: 'NE', x: 139, z: -139, w: 40, d: 40 }, { id: 'SW', x: -139, z: 139, w: 40, d: 40 },
        { id: 'NW', x: -139, z: -139, w: 40, d: 40 }, { id: 'SE', x: 139, z: 139, w: 40, d: 40 },
      ],
      teamPairs: [['N', 'S'], ['E', 'W'], ['NE', 'SW'], ['NW', 'SE']],
    },
  };
}

/** data/arenas/district7.json (block C28) when it exists and has spawn zones, else the fixture */
export async function loadDistrict7(base = '../data/arenas/') {
  try {
    const res = await fetch(`${base}district7.json`);
    if (res.ok) {
      const arena = await res.json();
      if (Array.isArray(arena?.spawnZones?.zones) && arena.spawnZones.zones.length > 0) return { arena, source: 'data' };
    }
  } catch { /* no data yet */ }
  return { arena: district7Fixture(), source: 'fixture' };
}
