// @ts-check
/**
 * Application context: the document store (with undo), the asset store, and
 * ephemeral session state (selection, playhead) that must NOT be in undo history.
 * Components receive this object and talk to each other only through it.
 */
import { Store } from '../core/store.js';
import { createProject, createImageScene, createTextScene, createSequenceScene, sceneAssetIds, uid, normalizeProject } from '../core/model.js';
import { estimateDepth, focusFromDepth, readPixels } from '../io/depth.js';
import { skyMaskFromDepth } from '../render/living.js';
import { totalDuration, sceneStarts, sceneIndexAt, transitionLen } from '../core/timeline.js';
import { AssetStore, looksLikeImage } from '../io/assets.js';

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
    /** Try the in-browser AI depth model (set false for offline / deterministic runs). */
    this.aiDepth = true;
    this.store.subscribe((next) => {
      if (this.selectedId && !next.scenes.some((s) => s.id === this.selectedId)) this.select(next.scenes[0]?.id ?? null);
      const total = totalDuration(next);
      if (this.time > total) this.seek(total);
      // Warm parallax layers in the background so 3D scenes never flash flat.
      for (const s of next.scenes) {
        if (s.parallax?.enabled) this.assets.ensureLayers(s);
        if (s.type === 'sequence' && s.interp === 'morph' && s.frames) this.assets.morpher.warm(s.frames);
      }
    });
  }

  get project() { return this.store.state; }
  get selected() { return this.project.scenes.find((s) => s.id === this.selectedId) ?? null; }

  /** @param {string | null} id @param {{seek?: boolean}} [o] */
  select(id, o = {}) {
    this.selectedId = id;
    if (o.seek && id) {
      const i = this.project.scenes.findIndex((s) => s.id === id);
      if (i >= 0) {
        // Land on a representative frame: past the incoming transition and the
        // title fade-in, so a selected title card never looks blank.
        const s = this.project.scenes[i];
        const tIn = i > 0 ? transitionLen(this.project, i - 1) : 0;
        this.seek(sceneStarts(this.project)[i] + Math.min(s.duration * 0.6, tIn + 1.0));
      }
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

  /**
   * Add photos as scenes. Never fails silently: returns what was added and
   * what couldn't be read, so the UI can say so.
   * @param {File[]} files @param {(done: number, total: number) => void} [onProgress]
   * @returns {Promise<{added: number, failed: string[]}>}
   */
  async addImages(files, onProgress) {
    const images = files.filter(looksLikeImage);
    const failed = files.filter((f) => !looksLikeImage(f)).map((f) => f.name);
    /** @type {Scene[]} */ const scenes = [];
    for (const [i, f] of images.entries()) {
      onProgress?.(i, images.length);
      try {
        const assetId = await this.assets.add(f, f.name || `photo-${i + 1}.jpg`);
        scenes.push(createImageScene({ assetId, name: f.name }));
      } catch (e) {
        console.warn('[fframes] could not decode', f.name, e);
        failed.push(f.name || 'image');
      }
    }
    if (scenes.length) this.insertScenes(scenes);
    return { added: scenes.length, failed };
  }

  addTextScene() { this.insertScenes([createTextScene()]); }

  /**
   * One scene from many stills, played as a blended flipbook. Files are
   * sorted by name so camera bursts / exported frames land in order.
   * @param {File[]} files @param {number} [fps]
   */
  async addSequence(files, fps = 6) {
    const images = files.filter(looksLikeImage)
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    if (images.length < 2) return 0;
    const ids = [];
    for (const f of images) {
      try { ids.push(await this.assets.add(f, f.name)); } catch (e) { console.warn('[fframes] could not decode', f.name, e); }
    }
    this.insertScenes([createSequenceScene(ids, { seqFps: fps, name: `${ids.length} frames` })]);
    return ids.length;
  }

  /**
   * Make sure an image scene has a depth map (estimating one if needed).
   * Also records the subject point used by the 'auto-3d' camera.
   * @param {string} id @param {(msg: string) => void} [onStatus]
   * @returns {Promise<{depthId: string, source: 'ai'|'estimate'|'exact'} | undefined>}
   */
  async ensureDepth(id, onStatus) {
    const s = this.project.scenes.find((x) => x.id === id);
    if (!s || s.type !== 'image' || !s.assetId) return;
    if (s.parallax?.depthId && this.assets.has(s.parallax.depthId)) {
      return { depthId: s.parallax.depthId, source: s.parallax.depthSource ?? 'estimate' };
    }
    const img = this.assets.bitmap(s.assetId);
    if (!img) return;
    const { blob, source } = await estimateDepth(img, { ai: this.aiDepth, onStatus });
    const depthId = await this.assets.add(blob, `${s.name || 'image'}.depth.png`);
    const depthBmp = this.assets.bitmap(depthId);
    const focus = depthBmp ? (({ data, w, h }) => focusFromDepth(data, w, h))(readPixels(depthBmp)) : undefined;
    const cur = this.project.scenes.find((x) => x.id === id);
    if (cur) {
      this.updateScene(id, {
        parallax: { enabled: cur.parallax?.enabled ?? false, strength: cur.parallax?.strength ?? 1, depthId, depthSource: source },
        ...(focus ? { focus } : {}),
      });
    }
    return { depthId, source };
  }

  /**
   * Turn on 2.5D parallax for an image scene, estimating depth if needed.
   * @param {string} id @param {(msg: string) => void} [onStatus]
   * @returns {Promise<'ai'|'estimate'|'exact'|undefined>}
   */
  async enableParallax(id, onStatus) {
    const d = await this.ensureDepth(id, onStatus);
    const s = this.project.scenes.find((x) => x.id === id);
    if (!d || !s) return;
    this.updateScene(id, { parallax: { ...(s.parallax ?? { strength: 1 }), enabled: true, depthId: d.depthId, depthSource: d.source } });
    return d.source;
  }

  /**
   * Turn on living motion. With from = 'sky', the mask is derived from the
   * depth map (far pixels); otherwise it starts empty for painting.
   * @param {string} id @param {'sky'|'blank'} [from] @param {(msg: string) => void} [onStatus]
   */
  async enableLiving(id, from = 'sky', onStatus) {
    const s = this.project.scenes.find((x) => x.id === id);
    if (!s || s.type !== 'image' || !s.assetId) return;
    let blob;
    if (from === 'sky') {
      const d = await this.ensureDepth(id, onStatus);
      const bmp = d && this.assets.bitmap(d.depthId);
      if (!bmp) return;
      const { data, w, h } = readPixels(bmp, 512);
      const m = skyMaskFromDepth(data, w, h);
      blob = await maskToBlob(m, w, h);
    } else {
      const img = this.assets.bitmap(s.assetId);
      if (!img) return;
      const k = Math.min(1, 512 / Math.max(img.width, img.height));
      blob = await maskToBlob(new Float32Array(Math.round(img.width * k) * Math.round(img.height * k)), Math.round(img.width * k), Math.round(img.height * k));
    }
    await this.setLivingMask(id, blob);
  }

  /** Store a painted / generated mask and enable living motion. @param {string} id @param {Blob} blob */
  async setLivingMask(id, blob) {
    const maskId = await this.assets.add(blob, 'motion-mask.png');
    const cur = this.project.scenes.find((x) => x.id === id);
    if (!cur) return;
    this.updateScene(id, { living: { angle: 0, speed: 0.015, loop: 4, ...(cur.living ?? {}), enabled: true, maskId } });
  }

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
    this.assets.gc(new Set(this.project.scenes.flatMap(sceneAssetIds)));
    this.select(this.project.scenes[0]?.id ?? null);
    this.seek(0);
  }
}

/** Grayscale PNG from a 0..1 mask. @param {Float32Array} m @param {number} w @param {number} h */
async function maskToBlob(m, w, h) {
  const c = new OffscreenCanvas(w, h);
  const x = /** @type {OffscreenCanvasRenderingContext2D} */ (c.getContext('2d'));
  const img = x.createImageData(w, h);
  for (let i = 0; i < m.length; i++) {
    const v = Math.round(m[i] * 255);
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v;
    img.data[i * 4 + 3] = 255;
  }
  x.putImageData(img, 0, 0);
  return c.convertToBlob({ type: 'image/png' });
}
