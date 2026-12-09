// Steel Men – bars above units: health (shown when selected, recently damaged, or always via
// world.settings.ui.alwaysShowHealthBars), boarding progress of a mech and production progress at the
// spawn point of the item being produced. Plain DOM elements projected from 3D every frame.
import * as THREE from 'three';
import { HUD } from '../config.js';
import { isLocal } from '../core/LocalPlayer.js';
import { hpColor, unitHp } from './hudUtil.js';
import { progressOf } from './ProductionQueue.js';
import { iconHtml } from './icons.js';
import { rankIndexOf, rankInsigniaSvg } from './RankInsignia.js'; // [UPR1]

const _v = new THREE.Vector3();
// [PERF1] precision of the written values (finer changes are not written): bar width in 1/BAR_STEPS, position in 1/PX_STEPS px
const BAR_STEPS = HUD.overlays.barSteps;
const PX_STEPS = HUD.overlays.pixelSteps;

/** [PERF1] Writes `hidden` only when it changes */
function setHidden(el, hidden) { if (el.hidden !== hidden) el.hidden = hidden; }

/** [PERF1] Progress bar width (0..1), written only when the shown step changes */
function setProgress(e, ratio) {
  const w = Math.round(ratio * BAR_STEPS);
  if (e.progW === w) return;
  e.progW = w;
  e.progBar.style.width = `${(w * 100) / BAR_STEPS}%`;
}

export class UnitOverlays {
  /**
   * @param {object} deps  { world, camera, dom (canvas), input, queue (ProductionQueue), spawnPoint(producer) -> {x,z} }
   */
  constructor({ world, camera, dom, input, queue, spawnPoint }) {
    this.world = world;
    this.camera = camera;
    this.dom = dom;
    this.input = input;
    this.queue = queue;
    this.spawnPoint = spawnPoint;
    this.root = document.createElement('div');
    this.root.id = 'unit-overlays';
    document.body.appendChild(this.root);
    this.entries = new Map();   // unit or queue item -> { el, hpBar, progBar, lastHp, damagedFor }
    this.time = 0;
  }

  update(dt) {
    this.time += dt;
    const ui = this.world.settings?.ui ?? {};
    const rect = this.dom.getBoundingClientRect();
    const stamp = ++this.#stamp; // [PERF1] entries touched this frame (was a new Set per frame)
    const cfg = HUD.overlays;
    const sel = this.#selected; // [PERF1] selection as a recycled Set (includes() per unit was O(units × selection))
    sel.clear();
    for (const s of this.input.selection) sel.add(s);

    for (const u of this.world.allUnits) {
      if (u.destroyed || u.removed || u.inside || u.visible === false || !u.stats) continue;
      const kind = u.isMech ? 'mech' : u.isVehicle ? 'vehicle' : u.isStructure ? 'structure' : 'crew';
      const e = this.#entry(u, cfg.barWidth[kind]);
      e.stamp = stamp;
      const [hp, maxHp] = unitHp(u);
      if (e.lastHp !== null && hp < e.lastHp) e.damagedFor = cfg.damagedShowTime;
      e.lastHp = hp;
      e.damagedFor = Math.max(0, e.damagedFor - dt);
      const selected = sel.has(u);
      const boarding = u.isMech && u.crew && u.boardTimer > 0;
      const building = u.isStructure && u.underConstruction; // construction progress
      const showHp = ui.alwaysShowHealthBars || selected || e.damagedFor > 0;
      // Boarding / construction of own units is always shown (the player waits for it); other teams' only when selected / always-on
      const showProgress = (boarding || building) && (isLocal(u) || selected || ui.alwaysShowBuildProgress);
      if (!showHp && !showProgress) { setHidden(e.el, true); continue; }

      // [N2] compare as displayed (rounded): a finished building at 439.9 / 440 shows 440/440 and must be "full"
      const ratio = maxHp ? (Math.round(hp) >= Math.round(maxHp) ? 1 : hp / maxHp) : 0;
      const rankIdx = rankIndexOf(u); // [UPR1] small insignia above the bar of a promoted unit (a mech: its crew's rank)
      if (e.rankIdx !== rankIdx) {
        e.rankIdx = rankIdx;
        e.rankEl.innerHTML = rankIdx > 0 ? rankInsigniaSvg(rankIdx) : '';
        e.rankEl.hidden = rankIdx <= 0;
      }
      // [PERF1] DOM / style writes only when the shown value changes (every write per frame forced a style recalc)
      setHidden(e.hpWrap, !showHp);
      const hpW = Math.round(ratio * BAR_STEPS);
      if (e.hpW !== hpW) {
        e.hpW = hpW;
        e.hpBar.style.width = `${(hpW * 100) / BAR_STEPS}%`;
        e.hpBar.style.background = hpColor(ratio);
      }
      const own = isLocal(u);
      if (e.own !== own) { e.own = own; e.hpWrap.style.setProperty('--uo-border', own ? cfg.ownBorder : cfg.enemyBorder); }
      setHidden(e.progWrap, !showProgress);
      if (showProgress && building) {
        setProgress(e, u.progress);
      } else if (showProgress) {
        e.boardTotal = Math.max(e.boardTotal, u.boardTimer); // first value seen = full boarding time
        setProgress(e, 1 - u.boardTimer / e.boardTotal);
      } else e.boardTotal = 0;

      const fullHeight = (u.bodyHeight ?? u.aimHeight * 2) * (building ? u.holder?.scale.y ?? 1 : 1);
      const top = fullHeight + cfg.heightOffset[kind];
      this.#place(e, _v.copy(u.position).setY(u.position.y + top), rect);
    }

    // Production in progress: a bar at the spawn point of the producer (no buildings yet)
    for (const item of this.queue.active) {
      const p = this.spawnPoint?.(item.producer);
      if (!p) continue;
      const e = this.#entry(item, cfg.barWidth.production, iconHtml(item.icon));
      e.stamp = stamp;
      setHidden(e.hpWrap, true);
      setHidden(e.progWrap, false);
      setProgress(e, progressOf(item));
      const y = this.world.heightAt(p.x, p.z) + cfg.productionHeight;
      this.#place(e, _v.set(p.x, y, p.z), rect);
    }

    for (const [key, e] of this.entries) {
      if (e.stamp !== stamp) { e.el.remove(); this.entries.delete(key); }
    }
  }

  #stamp = 0;
  #selected = new Set();

  #place(e, world, rect) {
    world.project(this.camera);
    if (world.z > 1 || world.z < -1) { setHidden(e.el, true); return; }
    // [PERF1] rounded to a fraction of a pixel; the transform is written only when it moved
    const x = Math.round((rect.left + ((world.x + 1) / 2) * rect.width) * PX_STEPS) / PX_STEPS;
    const y = Math.round((rect.top + ((1 - world.y) / 2) * rect.height) * PX_STEPS) / PX_STEPS;
    setHidden(e.el, false);
    if (e.x === x && e.y === y) return;
    e.x = x; e.y = y;
    e.el.style.transform = `translate(${x}px, ${y}px) translate(-50%, -100%)`;
  }

  #entry(key, width, icon = '') {
    let e = this.entries.get(key);
    if (e) return e;
    const el = document.createElement('div');
    el.className = 'uo';
    el.style.setProperty('--uo-h', `${HUD.overlays.barHeight}px`);
    el.innerHTML = `${icon ? `<span class="ico">${icon}</span>` : ''}<span class="ri-ov" hidden></span>`
      + `<div class="b hp" style="width:${width}px"><i></i></div>`
      + `<div class="b prog" style="width:${width}px"><i style="background:${HUD.overlays.progressColor}"></i></div>`;
    this.root.appendChild(el);
    e = {
      el, lastHp: null, damagedFor: 0, boardTotal: 0, rankIdx: -2, rankEl: el.querySelector('.ri-ov'),
      stamp: 0, hpW: -1, progW: -1, own: null, x: NaN, y: NaN, // [PERF1] last written values (write only on change)
      hpWrap: el.querySelector('.hp'), hpBar: el.querySelector('.hp > i'),
      progWrap: el.querySelector('.prog'), progBar: el.querySelector('.prog > i'),
    };
    this.entries.set(key, e);
    return e;
  }
}
