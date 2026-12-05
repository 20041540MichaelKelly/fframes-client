// @ts-check
/**
 * Application context: the document store (with undo), the asset store, and
 * ephemeral session state (selection, playhead) that must NOT be in undo history.
 * Components receive this object and talk to each other only through it.
 */
import { Store } from '../core/store.js';
import { createProject, createImageScene, createTextScene, uid, normalizeProject } from '../core/model.js';
import { totalDuration, sceneStarts, sceneIndexAt } from '../core/timeline.js';
import { AssetStore } from '../io/assets.js';

/** @typedef {import('../core/model.js').Project} Project */
/** @typedef {import('../core/model.js').Scene} Scene */

export class Session extends EventTarget {
  constructor() {
    super();
    /** @type {Store<Project>} */ this.store = new Store(createProject());
    this.assets = new AssetStore();
    /** @type {string | null} */ this.selectedId = null;
    this.time = 0;
    this.playing = false;
    this.store.subscribe((next) => {
      if (this.selectedId && !next.scenes.some((s) => s.id === this.selectedId)) this.select(next.scenes[0]?.id ?? null);
      const total = totalDuration(next);
      if (this.time > total) this.seek(total);
    });
  }

  get project() { return this.store.state; }
  get selected() { return this.project.scenes.find((s) => s.id === this.selectedId) ?? null; }

  /** @param {string | null} id @param {{seek?: boolean}} [o] */
  select(id, o = {}) {
    this.selectedId = id;
    if (o.seek && id) {
      const i = this.project.scenes.findIndex((s) => s.id === id);
      if (i >= 0) this.seek(sceneStarts(this.project)[i] + 0.001);
    }
    this.dispatchEvent(new Event('select'));
  }

  /** @param {number} t */
  seek(t) {
    this.time = Math.max(0, Math.min(t, totalDuration(this.project)));
    this.dispatchEvent(new Event('time'));
  }

  /** Follow the playhead: select whichever scene is on screen. */
  syncSelectionToTime() {
    const s = this.project.scenes[sceneIndexAt(this.project, this.time)];
    if (s && s.id !== this.selectedId) { this.selectedId = s.id; this.dispatchEvent(new Event('select')); }
  }

  /** @param {boolean} on */
  setPlaying(on) {
    this.playing = on;
    this.dispatchEvent(new Event('playing'));
  }

  // ───────────── actions (all document edits go through the store) ─────────────

  /** @param {File[]} files */
  async addImages(files) {
    const images = files.filter((f) => f.type.startsWith('image/'));
    /** @type {Scene[]} */ const scenes = [];
    for (const f of images) {
      try {
        const assetId = await this.assets.add(f, f.name);
        scenes.push(createImageScene({ assetId, name: f.name }));
      } catch (e) {
        console.warn('[fframes] could not decode', f.name, e);
      }
    }
    if (!scenes.length) return 0;
    this.insertScenes(scenes);
    return scenes.length;
  }

  addTextScene() { this.insertScenes([createTextScene()]); }

  /** Insert after the selected scene (or at the end) and select the first. @param {Scene[]} scenes */
  insertScenes(scenes) {
    const at = this.selectedId ? this.project.scenes.findIndex((s) => s.id === this.selectedId) + 1 : this.project.scenes.length;
    this.store.update('', (p) => p.scenes.splice(at, 0, ...scenes));
    this.select(scenes[0].id, { seek: true });
  }

  /** @param {string} id */
  removeScene(id) {
    const i = this.project.scenes.findIndex((s) => s.id === id);
    if (i < 0) return;
    const next = this.project.scenes[i + 1] ?? this.project.scenes[i - 1];
    this.store.update('', (p) => p.scenes.splice(i, 1));
    this.select(next?.id ?? null);
  }

  /** @param {string} id */
  duplicateScene(id) {
    const s = this.project.scenes.find((x) => x.id === id);
    if (s) this.insertScenes([{ ...structuredClone(s), id: uid() }]);
  }

  /** @param {number} from @param {number} to */
  moveScene(from, to) {
    const n = this.project.scenes.length;
    if (from === to || from < 0 || to < 0 || from >= n || to >= n) return;
    this.store.update('', (p) => { const [s] = p.scenes.splice(from, 1); p.scenes.splice(to, 0, s); });
  }

  /** @param {string} id @param {Partial<Scene>} patch @param {string} [key] coalesce key */
  updateScene(id, patch, key = '') {
    this.store.update(key && `${key}:${id}`, (p) => {
      const s = p.scenes.find((x) => x.id === id);
      if (s) Object.assign(s, patch);
    });
  }

  /** @param {Partial<Project>} patch @param {string} [key] */
  updateProject(patch, key = '') {
    this.store.update(key && `project:${key}`, (p) => Object.assign(p, patch));
  }

  /** Replace the whole document (open / sample / new). @param {Project} project */
  load(project) {
    this.setPlaying(false);
    this.store.reset(normalizeProject(project));
    this.assets.gc(new Set(this.project.scenes.map((s) => s.assetId).filter((x) => !!x)));
    this.select(this.project.scenes[0]?.id ?? null);
    this.seek(0);
  }
}
