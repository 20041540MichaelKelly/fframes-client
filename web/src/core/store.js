// @ts-check
/**
 * A small observable store with undo/redo.
 *
 * State is treated as immutable: every change goes through `update(label, fn)`,
 * where `fn` receives a structured clone it may mutate freely. Because the
 * project document holds no pixels (assets live elsewhere), snapshots are a
 * few KB and history is cheap.
 *
 * Consecutive edits with the same `coalesceKey` within COALESCE_MS merge into
 * one undo step, so dragging a slider is one undo, not sixty.
 */

const COALESCE_MS = 600;
const HISTORY_LIMIT = 200;

/**
 * @template S
 */
export class Store {
  /** @param {S} initial */
  constructor(initial) {
    /** @type {S} */ this.state = initial;
    /** @type {S[]} */ this.past = [];
    /** @type {S[]} */ this.future = [];
    /** @type {Set<(s: S, prev: S) => void>} */ this.listeners = new Set();
    this.lastKey = '';
    this.lastAt = 0;
  }

  /** @param {(s: S, prev: S) => void} fn */
  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** @param {S} next @param {S} prev */
  emit(next, prev) {
    for (const fn of this.listeners) fn(next, prev);
  }

  /**
   * Apply a change. Returns the new state.
   * @param {string} coalesceKey  e.g. `duration:${sceneId}`; '' never coalesces
   * @param {(draft: S) => void} mutate
   */
  update(coalesceKey, mutate) {
    const prev = this.state;
    const draft = structuredClone(prev);
    mutate(draft);
    const now = Date.now();
    const coalesce = coalesceKey && coalesceKey === this.lastKey && now - this.lastAt < COALESCE_MS;
    if (!coalesce) {
      this.past.push(prev);
      if (this.past.length > HISTORY_LIMIT) this.past.shift();
    }
    this.future = [];
    this.lastKey = coalesceKey;
    this.lastAt = now;
    this.state = draft;
    this.emit(draft, prev);
    return draft;
  }

  /** Replace state without recording history (load / reset). @param {S} next */
  reset(next) {
    const prev = this.state;
    this.state = next;
    this.past = [];
    this.future = [];
    this.lastKey = '';
    this.emit(next, prev);
  }

  get canUndo() { return this.past.length > 0; }
  get canRedo() { return this.future.length > 0; }

  undo() {
    const prev = this.past.pop();
    if (prev === undefined) return;
    this.future.push(this.state);
    const cur = this.state;
    this.state = prev;
    this.lastKey = '';
    this.emit(prev, cur);
  }

  redo() {
    const next = this.future.pop();
    if (next === undefined) return;
    this.past.push(this.state);
    const cur = this.state;
    this.state = next;
    this.lastKey = '';
    this.emit(next, cur);
  }
}
