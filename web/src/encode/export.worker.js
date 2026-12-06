// @ts-check
/// <reference lib="webworker" />
/**
 * Export worker: renders + encodes off the main thread so the editor stays
 * responsive during long exports.
 *
 * Protocol (main → worker):
 *   { type: 'start', project, bitmaps: Record<assetId, ImageBitmap>, layers: Record<key, Layer[]>, bitrate }
 *   { type: 'cancel' }
 * Protocol (worker → main):
 *   { type: 'progress', frame, total, fps }
 *   { type: 'done', bytes, codec, acceleration, profile, elapsedMs }   (bytes transferred)
 *   { type: 'error', message, cancelled }
 */
import { renderTime } from '../render/canvas-renderer.js';
import { frameCount } from '../core/timeline.js';
import { encodeMp4, CancelledError } from './pipeline.js';
import { layersKey } from '../render/parallax.js';
import { Morpher } from '../render/morph.js';
import { LivingAnimator } from '../render/living.js';

let cancelled = false;

self.onmessage = async (/** @type {MessageEvent} */ e) => {
  const msg = e.data;
  if (msg.type === 'cancel') { cancelled = true; return; }
  if (msg.type !== 'start') return;
  cancelled = false;

  /** @type {import('../core/model.js').Project} */
  const project = msg.project;
  /** @type {Record<string, ImageBitmap>} */
  const bitmaps = msg.bitmaps;
  /** @type {Record<string, import('../render/parallax.js').ParallaxLayer[]>} */
  const layers = msg.layers ?? {};
  const morpher = new Morpher((id) => bitmaps[id]);
  const animator = new LivingAnimator();
  /** @type {import('../render/canvas-renderer.js').RenderAssets} */
  const assets = { bitmap: (id) => bitmaps[id], layers: (s) => layers[layersKey(s)], morph: (a, b, t, e) => morpher.frame(a, b, t, e),
    living: (key, src, maskId, p, tau, e) => (bitmaps[maskId] ? animator.frame(`${key}|${maskId}`, src, bitmaps[maskId], p, tau, e) : null) };
  try {
    const canvas = new OffscreenCanvas(project.width, project.height);
    const ctx = /** @type {OffscreenCanvasRenderingContext2D} */ (canvas.getContext('2d', { alpha: false }));
    const blur = project.motionBlur ?? 1;
    const scratch = blur > 1
      ? /** @type {OffscreenCanvasRenderingContext2D} */ (new OffscreenCanvas(project.width, project.height).getContext('2d', { alpha: false }))
      : null;
    const total = frameCount(project);
    const res = await encodeMp4({
      width: project.width, height: project.height, fps: project.fps, frameCount: total, bitrate: msg.bitrate,
      drawFrame: (i) => {
        renderTime(ctx, scratch, project, i / project.fps, assets, blur);
        return canvas;
      },
      onProgress: (p) => self.postMessage({ type: 'progress', ...p }),
      isCancelled: () => cancelled,
    });
    self.postMessage({ type: 'done', ...res }, { transfer: [res.bytes.buffer] });
  } catch (err) {
    self.postMessage({
      type: 'error',
      message: err instanceof Error ? err.message : String(err),
      cancelled: err instanceof CancelledError,
    });
  } finally {
    for (const b of Object.values(bitmaps ?? {})) b.close?.();
    for (const L of Object.values(layers)) L.forEach((l) => l.bitmap.close?.());
  }
};

// Capability ping so the main thread can tell if WebCodecs exists in workers.
self.postMessage({ type: 'ready', webcodecs: typeof VideoEncoder !== 'undefined', offscreen: typeof OffscreenCanvas !== 'undefined' });
