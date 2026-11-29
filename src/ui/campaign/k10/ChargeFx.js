// Steel Men – [K10] COUNT effect (docs/notes/k10-w2.md): a pulsing ground ring = defuse range around every armed charge
// (one InstancedMesh, colour per instance: red armed, green while defused) and a screen label above it (countdown, defuse
// bar, "yours" / "ally" in co-op). Reads the ChargeStore; labels are a fixed DOM pool (COUNT_FX.maxCharges).
// Clock = simulation time (pause / speed right). No allocation in update() except the label transform strings; dispose().
import * as THREE from 'three';
import { t } from '../../../i18n/i18n.js';
import { formatClock } from '../MissionTimers.js';
import { COUNT_FX as FX, ChargeStore, simSeconds } from './shared.js';

const TAU = Math.PI * 2;
const _m = new THREE.Matrix4();
const _v = new THREE.Vector3();
const _c = new THREE.Color();
const ARMED = 0;
const DEFUSED = 1;

export class ChargeFx {
  /**
   * @param {{ world: object, scene: THREE.Scene, camera: THREE.Camera, store: ChargeStore, parent?: HTMLElement,
   *   canvas?: HTMLElement|null, localTeam?: number|(() => number) }} opts
   */
  constructor({ world, scene, camera, store, parent = document.body, canvas = null, localTeam = 0 }) {
    this.world = world;
    this.scene = scene;
    this.camera = camera;
    this.store = store;
    this.canvas = canvas;
    this.localTeam = typeof localTeam === 'function' ? localTeam : () => localTeam;
    this.sc = null;
    this.max = Math.max(1, FX.maxCharges | 0);
    this.time = 0;
    this.warnedMax = false;
    this.disposed = false;
    const geo = new THREE.RingGeometry(FX.ringInner, 1, FX.ringSegments);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: FX.ringOpacity, depthWrite: false, side: THREE.DoubleSide });
    this.rings = new THREE.InstancedMesh(geo, mat, this.max);
    this.rings.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.rings.frustumCulled = false;
    for (let i = 0; i < this.max; i++) this.rings.setColorAt(i, _c.setHex(FX.ringColor)); // instanceColor before the first render
    this.rings.count = 0;
    this.rings.visible = false;
    scene.add(this.rings);
    this.root = document.createElement('div');
    this.root.className = 'k5-root k10-labels';
    parent.appendChild(this.root);
    this.labels = [];
    for (let i = 0; i < this.max; i++) {
      const el = document.createElement('div');
      el.className = 'k10-charge';
      el.hidden = true;
      el.innerHTML = '<b></b><i class="k10-bar"><i></i></i><span class="k10-who"></span>';
      this.root.appendChild(el);
      this.labels.push({
        el, time: el.querySelector('b'), bar: el.querySelector('.k10-bar'), fill: el.querySelector('.k10-bar > i'),
        who: el.querySelector('.k10-who'), eid: -1, shown: -2, share: -1, state: -1, x: NaN, y: NaN, urgent: -1, mine: -1,
      });
    }
  }

  attach(scenario) {
    this.sc = scenario ?? null;
    for (const l of this.labels) { l.eid = -1; l.shown = -2; l.state = -1; l.el.hidden = true; }
  }

  /** Re-reads texts after a language change */
  retranslate() { for (const l of this.labels) { l.shown = -2; l.mine = -1; } }

  update(dt) {
    if (this.disposed || !this.sc) return;
    if (!this.world.paused) this.time += dt;
    const list = this.store.list;
    if (!list.length) { if (this.rings.visible) this.rings.visible = false; return; } // no DOMRect / work without charges
    if (list.length > this.max && !this.warnedMax) {
      this.warnedMax = true;
      console.warn(`[k10 ChargeFx] ${list.length} charges, only ${this.max} drawn (SCENARIO_K10.count.fx.maxCharges)`);
    }
    const now = simSeconds(this.sc);
    const pulse = 1 + FX.pulseScale * Math.sin((this.time / FX.pulseSeconds) * TAU);
    const me = this.localTeam();
    const rect = this.canvas?.getBoundingClientRect?.() ?? null;
    const left = rect ? rect.left : 0;
    const top = rect ? rect.top : 0;
    const width = rect ? rect.width : window.innerWidth;
    const height = rect ? rect.height : window.innerHeight;
    let rings = 0;
    let slot = 0;
    for (let i = 0; i < list.length && slot < this.max; i++) {
      const rec = list[i];
      const done = rec.state !== ARMED;
      if (done && (rec.doneAt < 0 || now - rec.doneAt > FX.doneShowSeconds)) continue;
      const gy = this.world.heightAt?.(rec.x, rec.z) ?? 0;
      if (!done) {
        const r = rec.reach * pulse;
        _m.makeScale(r, 1, r).setPosition(rec.x, gy + FX.lift, rec.z);
        this.rings.setMatrixAt(rings, _m);
        this.rings.setColorAt(rings, _c.setHex(rec.defusing ? FX.defuseColor : FX.ringColor));
        rings++;
      }
      this.#label(this.labels[slot++], rec, now, me, gy, left, top, width, height);
    }
    for (let i = slot; i < this.max; i++) { const l = this.labels[i]; if (!l.el.hidden) { l.el.hidden = true; l.eid = -1; } }
    this.rings.count = rings;
    this.rings.visible = rings > 0;
    if (rings > 0) {
      this.rings.instanceMatrix.needsUpdate = true;
      if (this.rings.instanceColor) this.rings.instanceColor.needsUpdate = true;
    }
  }

  #label(l, rec, now, me, gy, left, top, width, height) {
    if (l.eid !== rec.eid) { l.eid = rec.eid; l.shown = -2; l.share = -1; l.state = -1; l.urgent = -1; l.mine = -1; }
    if (l.state !== rec.state) { l.state = rec.state; l.el.dataset.state = String(rec.state); l.shown = -2; }
    const mine = rec.assignee < 0 ? 0 : (rec.assignee === me ? 1 : 2);
    if (l.mine !== mine) {
      l.mine = mine;
      l.el.dataset.mine = mine === 1 ? '1' : '0';
      l.who.textContent = mine === 1 ? t('k10.charges.mine') : (mine === 2 ? t('k10.charges.ally') : '');
      l.who.hidden = mine === 0 || this.sc?.coop !== true;
    }
    if (rec.state === ARMED) {
      const sec = Math.ceil(ChargeStore.left(rec, now));
      if (sec !== l.shown) {
        l.shown = sec;
        l.time.textContent = formatClock(sec);
        const urgent = sec <= FX.urgentSeconds ? 1 : 0;
        if (urgent !== l.urgent) { l.urgent = urgent; l.el.dataset.urgent = String(urgent); }
      }
      const share = ChargeStore.share(rec, now);
      const pct = Math.round(share * 100);
      if (pct !== l.share) { l.share = pct; l.fill.style.width = `${pct}%`; l.bar.hidden = pct <= 0 && !rec.defusing; }
    } else if (l.shown !== -1) {
      l.shown = -1;
      l.time.textContent = t(rec.state === DEFUSED ? 'k10.charges.defused' : 'k10.charges.exploded');
      l.bar.hidden = true;
      if (l.urgent !== 0) { l.urgent = 0; l.el.dataset.urgent = '0'; }
    }
    _v.set(rec.x, gy, rec.z).project(this.camera);
    if (_v.z > 1 || _v.z < -1) { if (!l.el.hidden) l.el.hidden = true; return; }
    if (l.el.hidden) l.el.hidden = false;
    const x = left + ((_v.x + 1) / 2) * width;
    const y = top + ((1 - _v.y) / 2) * height + FX.labelLiftPx;
    if (!(Math.abs(x - l.x) <= FX.labelMovePx && Math.abs(y - l.y) <= FX.labelMovePx)) { // NaN at first = move
      l.x = x; l.y = y;
      l.el.style.transform = `translate(${x}px, ${y}px) translate(-50%, -100%)`;
    }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.scene.remove(this.rings);
    this.rings.geometry.dispose();
    this.rings.material.dispose();
    this.rings.dispose?.();
    this.root.remove();
    this.labels.length = 0;
    this.sc = null;
  }
}
