// @ts-check
/**
 * Export facade. Chooses the best available engine and hides the differences:
 *
 *   1. worker   — OffscreenCanvas + WebCodecs in a Web Worker (UI never blocks)
 *   2. main     — WebCodecs on the main thread (Safari < 17 style environments)
 *   3. recorder — MediaRecorder → WebM in real time (no WebCodecs at all)
 *
 * Callers get one `ExportJob` with progress events, cancel(), and a result.
 */
import { renderTime } from '../render/canvas-renderer.js';
import { frameCount } from '../core/timeline.js';
import { encodeMp4, CancelledError } from './pipeline.js';
import { bitrateFor } from './codecs.js';
import { sceneAssetIds } from '../core/model.js';
import { layersKey } from '../render/parallax.js';

/** @typedef {import('../core/model.js').Project} Project */
/** @typedef {'pool'|'worker'|'main'|'recorder'} Engine */
/**
 * @typedef {Object} ExportResult
 * @property {Blob} blob
 * @property {string} ext
 * @property {Engine} engine
 * @property {string} codec
 * @property {string} acceleration
 * @property {number} elapsedMs
 * @property {number} frames
 */

/** Probe once whether WebCodecs + OffscreenCanvas are available inside a worker. */
let workerCaps = /** @type {Promise<boolean> | null} */ (null);
function workerSupported() {
  if (workerCaps) return workerCaps;
  workerCaps = new Promise((resolve) => {
    if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') return resolve(false);
    try {
      const w = new Worker(new URL('./export.worker.js', import.meta.url), { type: 'module' });
      const timer = setTimeout(() => { w.terminate(); resolve(false); }, 3000);
      w.onmessage = (e) => {
        if (e.data?.type !== 'ready') return;
        clearTimeout(timer);
        w.terminate();
        resolve(!!(e.data.webcodecs && e.data.offscreen));
      };
      w.onerror = () => { clearTimeout(timer); resolve(false); };
    } catch { resolve(false); }
  });
  return workerCaps;
}

/** Render workers for the parallel engine: leave a core for encoding + UI. */
export const poolSize = () => Math.max(1, Math.min(6, ((globalThis.navigator?.hardwareConcurrency) || 2) - 1));

/** Which engine will be used — shown in the UI before exporting. @returns {Promise<Engine>} */
export async function detectEngine() {
  if (await workerSupported()) return poolSize() > 1 ? 'pool' : 'worker';
  if (typeof VideoEncoder !== 'undefined') return 'main';
  return 'recorder';
}

export class ExportJob extends EventTarget {
  /**
   * @param {Project} project
   * @param {import('../io/assets.js').AssetStore} assets
   * @param {{quality?: 'standard'|'high'|'max', engine?: Engine, workers?: number}} [opts]
   */
  constructor(project, assets, opts = {}) {
    super();
    this.project = structuredClone(project);
    this.assets = assets;
    this.quality = opts.quality ?? 'high';
    this.forcedEngine = opts.engine;
    this.workers = opts.workers;
    this.cancelled = false;
    /** @type {(() => void) | null} */ this.onCancel = null;
  }

  cancel() {
    this.cancelled = true;
    this.onCancel?.();
  }

  /** @param {{frame: number, total: number, fps: number}} p */
  progress(p) { this.dispatchEvent(new CustomEvent('progress', { detail: p })); }

  /** @returns {Promise<ExportResult>} */
  async run() {
    const p = this.project;
    if (!p.scenes.length) throw new Error('Add at least one scene first');
    // Parallax layers are built lazily for preview; make sure they all exist before frame 0.
    await Promise.all(p.scenes.filter((s) => s.parallax?.enabled).map((s) => this.assets.ensureLayers(s)));
    const engine = this.forcedEngine ?? (await detectEngine());
    const bitrate = bitrateFor(p.width, p.height, p.fps, this.quality);
    if (engine === 'pool') return this.runPool(bitrate);
    if (engine === 'worker') return this.runWorker(bitrate);
    if (engine === 'main') return this.runMain(bitrate);
    return this.runRecorder(bitrate);
  }

  /** Clone every bitmap + parallax layer a project needs (each worker owns its copies). */
  async cloneAssets() {
    const p = this.project;
    /** @type {Record<string, ImageBitmap>} */ const bitmaps = {};
    /** @type {Record<string, import('../render/parallax.js').ParallaxLayer[]>} */ const layers = {};
    for (const s of p.scenes) {
      for (const id of sceneAssetIds(s)) {
        const b = this.assets.bitmap(id);
        if (b && !bitmaps[id]) bitmaps[id] = await createImageBitmap(b);
      }
      const L = s.parallax?.enabled ? this.assets.layerCache.get(layersKey(s)) : undefined;
      if (L && !layers[layersKey(s)]) layers[layersKey(s)] = await Promise.all(L.map(async (l) => ({ ...l, bitmap: await createImageBitmap(l.bitmap) })));
    }
    const transfer = [...Object.values(bitmaps), ...Object.values(layers).flat().map((l) => l.bitmap)];
    return { bitmaps, layers, transfer };
  }

  /**
   * Parallel engine: N render workers draw frames concurrently; this thread
   * encodes them strictly in order. Optical flows for morphing sequences are
   * computed once here and shared, so no worker repeats that work.
   * @param {number} bitrate @returns {Promise<ExportResult>}
   */
  async runPool(bitrate) {
    const p = this.project;
    const n = Math.max(1, this.workers ?? poolSize());
    // Pre-compute (or reuse cached) flows for every morphing sequence pair.
    /** @type {Record<string, any>} */ const flows = {};
    for (const s of p.scenes) {
      if (s.type !== 'sequence' || s.interp !== 'morph' || !s.frames) continue;
      for (let i = 0; i + 1 < s.frames.length; i++) {
        const f = this.assets.morpher.flow(s.frames[i], s.frames[i + 1]);
        if (f) flows[`${s.frames[i]}>${s.frames[i + 1]}`] = f;
      }
    }
    const workers = [];
    try {
      for (let k = 0; k < n; k++) {
        const w = new Worker(new URL('./render.worker.js', import.meta.url), { type: 'module' });
        const { bitmaps, layers, transfer } = await this.cloneAssets();
        await new Promise((resolve, reject) => {
          w.onmessage = (e) => (e.data.type === 'ready' ? resolve(null) : reject(new Error(e.data.message)));
          w.onerror = (e) => reject(new Error(e.message || 'render worker failed to start'));
          w.postMessage({ type: 'init', project: p, bitmaps, layers, flows }, transfer);
        });
        workers.push(w);
      }
      const total = frameCount(p);
      /** @type {Map<number, {resolve: (b: ImageBitmap) => void, reject: (e: Error) => void, promise: Promise<ImageBitmap>}>} */
      const pending = new Map();
      const want = (/** @type {number} */ i) => {
        if (i >= total || pending.has(i)) return;
        /** @type {any} */ const d = {};
        d.promise = new Promise((resolve, reject) => { d.resolve = resolve; d.reject = reject; });
        pending.set(i, d);
        workers[i % n].postMessage({ type: 'frame', i });
      };
      for (const w of workers) {
        w.onmessage = (e) => {
          const m = e.data;
          if (m.type === 'frame') pending.get(m.i)?.resolve(m.bitmap);
          else if (m.type === 'error') for (const d of pending.values()) d.reject(new Error(m.message));
        };
      }
      const ahead = n * 2; // frames in flight: keeps every worker busy, bounds memory
      for (let i = 0; i < Math.min(ahead, total); i++) want(i);
      const res = await encodeMp4({
        width: p.width, height: p.height, fps: p.fps, frameCount: total, bitrate,
        drawFrame: async (i) => {
          want(i + ahead);
          const d = /** @type {any} */ (pending.get(i));
          const bmp = await d.promise;
          pending.delete(i);
          return bmp;
        },
        onProgress: (x) => this.progress(x),
        isCancelled: () => this.cancelled,
      });
      return {
        blob: new Blob([/** @type {BlobPart} */ (res.bytes)], { type: 'video/mp4' }), ext: 'mp4', engine: 'pool',
        codec: res.codec, acceleration: res.acceleration, elapsedMs: res.elapsedMs, frames: total,
      };
    } finally {
      for (const w of workers) w.terminate();
    }
  }

  /** @param {number} bitrate @returns {Promise<ExportResult>} */
  async runWorker(bitrate) {
    const p = this.project;
    // Clone bitmaps: the worker owns (and closes) its copies.
    /** @type {Record<string, ImageBitmap>} */
    const bitmaps = {};
    /** @type {Record<string, import('../render/parallax.js').ParallaxLayer[]>} */
    const layers = {};
    for (const s of p.scenes) {
      for (const id of sceneAssetIds(s)) {
        const b = this.assets.bitmap(id);
        if (b && !bitmaps[id]) bitmaps[id] = await createImageBitmap(b);
      }
      const L = s.parallax?.enabled ? this.assets.layerCache.get(layersKey(s)) : undefined;
      if (L && !layers[layersKey(s)]) {
        layers[layersKey(s)] = await Promise.all(L.map(async (l) => ({ ...l, bitmap: await createImageBitmap(l.bitmap) })));
      }
    }
    const transfer = [...Object.values(bitmaps), ...Object.values(layers).flat().map((l) => l.bitmap)];
    const worker = new Worker(new URL('./export.worker.js', import.meta.url), { type: 'module' });
    this.onCancel = () => worker.postMessage({ type: 'cancel' });
    try {
      return await new Promise((resolve, reject) => {
        worker.onerror = (e) => reject(new Error(e.message || 'Export worker crashed'));
        worker.onmessage = (e) => {
          const m = e.data;
          if (m.type === 'progress') this.progress(m);
          else if (m.type === 'error') reject(m.cancelled ? new CancelledError() : new Error(m.message));
          else if (m.type === 'done') {
            resolve({
              blob: new Blob([m.bytes], { type: 'video/mp4' }), ext: 'mp4', engine: 'worker',
              codec: m.codec, acceleration: m.acceleration, elapsedMs: m.elapsedMs, frames: frameCount(p),
            });
          }
        };
        worker.postMessage({ type: 'start', project: p, bitmaps, layers, bitrate }, transfer);
      });
    } finally {
      worker.terminate();
    }
  }

  /** Scratch context for motion-blur sub-frames. @param {Project} p */
  scratch(p) {
    if ((p.motionBlur ?? 1) <= 1) return null;
    const c = document.createElement('canvas');
    c.width = p.width;
    c.height = p.height;
    return /** @type {CanvasRenderingContext2D} */ (c.getContext('2d', { alpha: false }));
  }

  /** @param {number} bitrate @returns {Promise<ExportResult>} */
  async runMain(bitrate) {
    const p = this.project;
    const canvas = document.createElement('canvas');
    canvas.width = p.width;
    canvas.height = p.height;
    const ctx = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d', { alpha: false }));
    const scratch = this.scratch(p);
    let lastYield = performance.now();
    const res = await encodeMp4({
      width: p.width, height: p.height, fps: p.fps, frameCount: frameCount(p), bitrate,
      drawFrame: async (i) => {
        // Yield to the event loop ~every 50ms so the progress bar can paint.
        if (performance.now() - lastYield > 50) { await new Promise((r) => setTimeout(r)); lastYield = performance.now(); }
        renderTime(ctx, scratch, p, i / p.fps, this.assets, p.motionBlur ?? 1);
        return canvas;
      },
      onProgress: (x) => this.progress(x),
      isCancelled: () => this.cancelled,
    });
    return {
      blob: new Blob([/** @type {BlobPart} */ (res.bytes)], { type: 'video/mp4' }), ext: 'mp4', engine: 'main',
      codec: res.codec, acceleration: res.acceleration, elapsedMs: res.elapsedMs, frames: frameCount(p),
    };
  }

  /** Real-time fallback for browsers without WebCodecs. @param {number} bitrate @returns {Promise<ExportResult>} */
  async runRecorder(bitrate) {
    const p = this.project;
    if (typeof MediaRecorder === 'undefined') throw new Error('This browser cannot encode video (no WebCodecs or MediaRecorder)');
    const canvas = document.createElement('canvas');
    canvas.width = p.width;
    canvas.height = p.height;
    const ctx = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d', { alpha: false }));
    const stream = canvas.captureStream(p.fps);
    const mime = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4']
      .find((t) => MediaRecorder.isTypeSupported(t)) ?? '';
    const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: bitrate });
    /** @type {Blob[]} */ const parts = [];
    rec.ondataavailable = (e) => e.data.size && parts.push(e.data);
    const stopped = new Promise((r) => (rec.onstop = r));
    const total = frameCount(p);
    const t0 = performance.now();
    rec.start(250);
    for (let i = 0; i < total; i++) {
      if (this.cancelled) { rec.stop(); throw new CancelledError(); }
      renderTime(ctx, null, p, i / p.fps, this.assets);
      // MediaRecorder timestamps are wall-clock, so pace to real time.
      const due = t0 + ((i + 1) * 1000) / p.fps;
      await new Promise((r) => setTimeout(r, Math.max(0, due - performance.now())));
      this.progress({ frame: i + 1, total, fps: p.fps });
    }
    rec.stop();
    await stopped;
    const type = mime.split(';')[0] || 'video/webm';
    return {
      blob: new Blob(parts, { type }), ext: type.includes('mp4') ? 'mp4' : 'webm', engine: 'recorder',
      codec: mime || 'default', acceleration: 'n/a', elapsedMs: performance.now() - t0, frames: total,
    };
  }
}
