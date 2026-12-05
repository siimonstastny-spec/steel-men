// Steel Men – [GFX3] the scene of the graphics test: the same fixed battle at every run (docs/notes/gfx3-benchmark.md).
// A 2-player match on a fixed map and seed, no fog of war, both sides with their starting base and a big army of crewed robots
// (loadouts of the start robots cycled, LOADOUT.player) that start GRAPHICS.benchmark.scene.engageGap apart on the line between
// the two starts and attack-move at each other: the simulation runs normally (its CPU load is part of the test), orders go
// through the commandBus only (queued by go() for a fixed tick after the crews have boarded), the units are created while the world is paused (fixed entity ids, tick 0), the camera flies
// along a fixed path over the battle. Player input is not handled here (BenchmarkUi puts a shield over the page); the sound is muted.
// Visual side + scene set-up only; the simulation is not changed. Constants: GRAPHICS.benchmark.scene in config.js.
//   const scene = new BenchmarkScene({ world, game, commandBus, camera, controls, startGame });
//   await scene.start();   // match + armies + orders, still paused
//   scene.go();            // the battle begins (world.paused = false)
//   scene.update(now);     // every frame of the main loop (camera path), now = rAF time in ms
//   scene.dispose();
import { GRAPHICS, SIM } from '../config.js';
import { loadStats, raceList, raceName } from '../data/Stats.js';
import { loadPartCatalog } from './PartStock.js';
import { startLoadouts } from './StartLoadouts.js';
import { ModularMech } from '../units/ModularMech.js';
import { Crew } from '../units/Crew.js';
import { setSoundMuted } from '../audio/Sound.js';
import { t } from '../i18n/i18n.js';

const S = GRAPHICS.benchmark.scene;
const MS = GRAPHICS.frameGate.msPerSecond;
const DEG = Math.PI / 180;
const SMOOTHSTEP_A = 3, SMOOTHSTEP_B = 2;   // smoothstep f² (3 − 2f): the camera eases in and out of every key

/** The settings for startGame of the test match: fixed map, seed and fog, nobody plays (seats are human, no AI) */
export function benchmarkMatchSettings(races) {
  return {
    playerCount: S.playerCount, races, seats: Array.from({ length: S.playerCount }, () => 'human'), seed: S.seed, map: S.mapId,
    fogOfWar: S.fogOfWar, fixedPlayerOptions: true,   // fixedPlayerOptions: the player's profile options do not change the run
  };
}

/** Race keys of the two sides: raceIndexes into the race list of the data (the code knows no faction names) */
export function benchmarkRaces() {
  const all = raceList();
  return S.raceIndexes.map((i) => all[i % all.length].key);
}

const smooth = (f) => f * f * (SMOOTHSTEP_A - SMOOTHSTEP_B * f);

export class BenchmarkScene {
  /** @param {{world, game, commandBus, camera, controls, startGame: (settings) => Promise}} ctx the objects of main.js */
  constructor({ world, game, commandBus, camera, controls, startGame }) {
    this.world = world; this.game = game; this.commandBus = commandBus; this.camera = camera; this.controls = controls;
    this.startGame = startGame;
    this.flightStart = 0;          // rAF time of the first update after go()
    this.flying = false;
    // the camera path in world space: [x, y, z] of the camera and of the look-at point per key, filled by #buildPath
    this.path = { pos: [], look: [] };
    this.centre = { x: 0, z: 0 };
    this.sides = [];               // per team: { team, eids, front, boardSeconds } (filled by start())
    this.disposed = false;
  }

  /**
   * Starts the match paused, adds both armies (the orders are queued by go()). Resolves when everything stands at tick 0; call go()
   * to start the battle. The loading screen of main.js stays up around this.
   */
  async start() {
    await loadStats();
    const races = benchmarkRaces();
    this.world.paused = true;        // nothing ticks while the units are added: the same entity ids at every run
    setSoundMuted(true);
    this.controls.enabled = false;   // the camera follows the path only
    await this.startGame(benchmarkMatchSettings(races));
    const geometry = this.#geometry();
    const catalog = await loadPartCatalog();
    this.sides.length = 0;
    for (let team = 0; team < S.playerCount; team++) this.sides.push(await this.#addArmy(team, races[team], geometry, catalog));
    this.#buildPath(geometry);
    return this;
  }

  /**
   * The battle begins: the simulation runs, the camera starts its flight with the next update(). The attack orders are put into
   * the command queue of a fixed tick here (the crews board first: a robot ignores orders until boarding is over), so they run
   * at the same tick at every run, independent of the frame rate.
   */
  go() {
    this.#queueOrders();
    this.flying = true;
    this.flightStart = 0;
    this.world.paused = false;
  }

  /** Camera along the fixed path (call it every frame of the main loop after the other camera movers, before controls.update()) */
  update(now) {
    if (!this.flying || !this.path.pos.length) return;
    if (!this.flightStart) this.flightStart = now;
    const keys = this.path.pos.length;
    const loop = (((now - this.flightStart) / (S.cameraPath.cycleSeconds * MS)) % 1) * keys;   // 0 .. keys, the path loops
    const i = Math.floor(loop);
    const f = smooth(loop - i);
    const a = this.path.pos[i], b = this.path.pos[(i + 1) % keys];
    const la = this.path.look[i], lb = this.path.look[(i + 1) % keys];
    this.camera.position.set(a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f);
    this.controls.target.set(la[0] + (lb[0] - la[0]) * f, la[1] + (lb[1] - la[1]) * f, la[2] + (lb[2] - la[2]) * f);
    this.camera.lookAt(this.controls.target);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.flying = false;
    this.controls.enabled = true;
    setSoundMuted(false);
    this.path.pos.length = 0;
    this.path.look.length = 0;
    this.sides.length = 0;
    this.world =this.game = this.commandBus = this.camera = this.controls = this.startGame = null;
  }

  // ---------------------------------------------------------------- set-up

  /** Axis between the two start positions: the unit vector from team 0 towards team 1, its perpendicular, the battle centre */
  #geometry() {
    const a = this.game.bases[0], b = this.game.bases[1];
    const dx = b.x - a.x, dz = b.z - a.z;
    const dist = Math.hypot(dx, dz) || 1;
    const ux = dx / dist, uz = dz / dist;
    return { ux, uz, px: -uz, pz: ux, cx: (a.x + b.x) / 2, cz: (a.z + b.z) / 2, gap: Math.min(S.engageGap, dist) };
  }

  /** World position of a point of the formation of `team`: row 0 = the front rank (gap / 2 from the centre), col centred */
  #spot(team, row, col, g) {
    const side = team === 0 ? -1 : 1;                       // team 0 stands on the negative side of the axis, the other on the positive
    const along = side * (g.gap / 2 + row * S.rowSpacing);
    const across = (col - (S.columns - 1) / 2) * S.columnSpacing;
    return { x: g.cx + g.ux * along + g.px * across, z: g.cz + g.uz * along + g.pz * across };
  }

  /** Mechs with crews of one side in a fixed order (load all, then add in order) */
  async #addArmy(team, race, g, catalog) {
    const loadouts = startLoadouts(race, catalog).player;
    const yaw = Math.atan2(team === 0 ? g.ux : -g.ux, team === 0 ? g.uz : -g.uz);   // facing the other side
    const jobs = Array.from({ length: S.armySize }, (_, i) => ({
      loadout: loadouts[i % loadouts.length],
      row: Math.floor(i / S.columns), col: i % S.columns, n: i + 1,
    }));
    const loaded = await Promise.all(jobs.map((j) => Promise.all([
      new ModularMech(j.loadout, { name: t('unit.mechName', { n: j.n, race: raceName(race) }), team, race }).load(),
      new Crew(race, { name: t('unit.crewName', { n: j.n, race: raceName(race) }), nameIndex: j.n, team }).load(),
    ])));
    const eids = [];
    let boardSeconds = 0;
    loaded.forEach(([mech, crew], i) => {      // fixed order = fixed entity ids
      const p = this.#spot(team, jobs[i].row, jobs[i].col, g);
      this.world.addMech(mech, p.x, p.z, yaw);
      this.world.addCrew(crew, p.x, p.z, yaw);
      mech.boardCrew(crew);
      boardSeconds = Math.max(boardSeconds, mech.boardTimer);   // data-driven (rules.crew.boardTime / the crew's boardSpeed)
      eids.push(mech.eid);
    });
    return { team, eids, front: this.#spot(team, 0, (S.columns - 1) / 2, g), boardSeconds };
  }

  /**
   * Both armies attack-move at the front rank of the other side. A robot refuses orders while its crew boards (boardTimer, counted
   * down by the ticks), so the commands go into the queue of the first tick after the longest boarding + orderMarginTicks
   * (absolute tick = world.tick now + the delay: the same tick at every run). Team order = the queue order = deterministic.
   */
  #queueOrders() {
    const board = this.sides.reduce((m, s) => Math.max(m, s.boardSeconds), 0);
    const tick = this.world.tick + Math.ceil(board * SIM.tickRate) + S.orderMarginTicks;   // executeTick(world.tick + 1) is the next one
    for (const side of this.sides) {
      const enemy = this.sides.find((s) => s.team !== side.team);
      if (!enemy) continue;
      this.commandBus.enqueue(tick, {
        type: 'attackMove', team: side.team, units: side.eids.slice(), point: { x: enemy.front.x, z: enemy.front.z }, queued: false,
        origin: this.commandBus.clientId,   // as submit() stamps it
      });
    }
  }

  /** GRAPHICS.benchmark.scene.cameraPath keys (look-at point + orbit angle / distance / elevation, in battle axes) into world space */
  #buildPath(g) {
    const P = S.cameraPath;
    const toWorld = (along, across, height) => [g.cx + g.ux * along + g.px * across, height, g.cz + g.uz * along + g.pz * across];
    this.path.look = P.points.map((p) => toWorld(p.look[0], p.look[1], P.lookHeight));
    this.path.pos = P.points.map((p) => {
      const az = p.azimuthDeg * DEG, el = p.elevationDeg * DEG;
      const h = p.distance * Math.cos(el);
      // azimuth 0 = behind team 0 looking towards team 1: the offset from the look-at point is (−cos az, sin az) × h in (along, across)
      return toWorld(p.look[0] - Math.cos(az) * h, p.look[1] + Math.sin(az) * h, P.lookHeight + p.distance * Math.sin(el));
    });
    this.centre = { x: g.cx, z: g.cz };
  }
}
