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
import { renderFrame } from '../render/canvas-renderer.js';
import { resolveFrame, frameCount } from '../core/timeline.js';
import { encodeMp4, CancelledError } from './pipeline.js';
import { bitrateFor } from './codecs.js';

/** @typedef {import('../core/model.js').Project} Project */
/** @typedef {'worker'|'main'|'recorder'} Engine */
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

/** Which engine will be used — shown in the UI before exporting. @returns {Promise<Engine>} */
export async function detectEngine() {
  if (await workerSupported()) return 'worker';
  if (typeof VideoEncoder !== 'undefined') return 'main';
  return 'recorder';
}

export class ExportJob extends EventTarget {
  /**
   * @param {Project} project
   * @param {(id: string) => ImageBitmap | undefined} getBitmap
   * @param {{quality?: 'standard'|'high'|'max', engine?: Engine}} [opts]
   */
  constructor(project, getBitmap, opts = {}) {
    super();
    this.project = structuredClone(project);
    this.getBitmap = getBitmap;
    this.quality = opts.quality ?? 'high';
    this.forcedEngine = opts.engine;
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
    const engine = this.forcedEngine ?? (await detectEngine());
    const bitrate = bitrateFor(p.width, p.height, p.fps, this.quality);
    if (engine === 'worker') return this.runWorker(bitrate);
    if (engine === 'main') return this.runMain(bitrate);
    return this.runRecorder(bitrate);
  }

  /** @param {number} bitrate @returns {Promise<ExportResult>} */
  async runWorker(bitrate) {
    const p = this.project;
    // Clone bitmaps: the worker owns (and closes) its copies.
    /** @type {Record<string, ImageBitmap>} */
    const bitmaps = {};
    for (const s of p.scenes) {
      const b = s.assetId ? this.getBitmap(s.assetId) : undefined;
      if (b && s.assetId && !bitmaps[s.assetId]) bitmaps[s.assetId] = await createImageBitmap(b);
    }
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
        worker.postMessage({ type: 'start', project: p, bitmaps, bitrate }, Object.values(bitmaps));
      });
    } finally {
      worker.terminate();
    }
  }

  /** @param {number} bitrate @returns {Promise<ExportResult>} */
  async runMain(bitrate) {
    const p = this.project;
    const canvas = document.createElement('canvas');
    canvas.width = p.width;
    canvas.height = p.height;
    const ctx = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d', { alpha: false }));
    let lastYield = performance.now();
    const res = await encodeMp4({
      width: p.width, height: p.height, fps: p.fps, frameCount: frameCount(p), bitrate,
      drawFrame: async (i) => {
        // Yield to the event loop ~every 50ms so the progress bar can paint.
        if (performance.now() - lastYield > 50) { await new Promise((r) => setTimeout(r)); lastYield = performance.now(); }
        renderFrame(ctx, p, resolveFrame(p, i / p.fps), this.getBitmap);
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
      renderFrame(ctx, p, resolveFrame(p, i / p.fps), this.getBitmap);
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
