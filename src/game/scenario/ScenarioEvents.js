// Steel Men – scenario → UI events (DESIGN 4.4). Called synchronously from the simulation; listeners must not change the
// simulation (commands only). `silent` (headless replay / restore) drops every event; the UI then reads snapshot().
// Listener lists are arrays in registration order; emit never allocates beyond the payload the caller passes.

export class ScenarioEvents {
  constructor() {
    this.silent = false;
    this.listeners = new Map(); // type -> fn[]
  }

  on(type, fn) {
    if (typeof fn !== 'function') return;
    let list = this.listeners.get(type);
    if (!list) this.listeners.set(type, list = []);
    if (!list.includes(fn)) list.push(fn);
  }

  off(type, fn) {
    const list = this.listeners.get(type);
    if (!list) return;
    const i = list.indexOf(fn);
    if (i >= 0) list.splice(i, 1);
  }

  /** true when somebody listens and events are not muted (callers skip building the payload otherwise) */
  wants(type) {
    if (this.silent) return false;
    const list = this.listeners.get(type);
    return !!list && list.length > 0;
  }

  emit(type, payload) {
    if (this.silent) return;
    const list = this.listeners.get(type);
    if (!list || !list.length) return;
    for (let i = 0; i < list.length; i++) {
      try { list[i](payload); } catch (err) { console.error(`[scenario] listener ${type} failed`, err); }
    }
  }

  dispose() { this.listeners.clear(); }
}
