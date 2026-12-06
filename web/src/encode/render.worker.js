// @ts-check
/// <reference lib="webworker" />
/**
 * Render worker for the parallel export pool. Each worker holds its own copy
 * of the assets and renders whichever frame indices it is given; the
 * coordinator encodes them in order. Rendering (parallax compositing, morph
 * and living-motion warps, motion blur) is the expensive part of an export,
 * so it is what gets spread across cores.
 *
 * main → worker: { type: 'init', project, bitmaps, layers, flows }
 *                { type: 'frame', i }
 * worker → main: { type: 'ready' }
 *                { type: 'frame', i, bitmap }   (bitmap transferred)
 *                { type: 'error', message }
 */
import { renderTime } from '../render/canvas-renderer.js';
import { layersKey } from '../render/parallax.js';
import { Morpher } from '../render/morph.js';
import { LivingAnimator } from '../render/living.js';

/** @type {any} */ let state = null;

self.onmessage = (/** @type {MessageEvent} */ e) => {
  const msg = e.data;
  try {
    if (msg.type === 'init') {
      const { project, bitmaps, layers, flows } = msg;
      const morpher = new Morpher((id) => bitmaps[id]);
      for (const [k, f] of Object.entries(flows ?? {})) morpher.flows.set(k, f); // shared, not recomputed
      const animator = new LivingAnimator();
      const canvas = new OffscreenCanvas(project.width, project.height);
      const blur = project.motionBlur ?? 1;
      state = {
        project, bitmaps, layers, blur,
        ctx: canvas.getContext('2d', { alpha: false }),
        canvas,
        scratch: blur > 1 ? new OffscreenCanvas(project.width, project.height).getContext('2d', { alpha: false }) : null,
        assets: {
          bitmap: (id) => bitmaps[id],
          layers: (s) => layers[layersKey(s)],
          morph: (a, b, t, m) => morpher.frame(a, b, t, m),
          living: (key, src, maskId, p, tau, m) => (bitmaps[maskId] ? animator.frame(`${key}|${maskId}`, src, bitmaps[maskId], p, tau, m) : null),
        },
      };
      self.postMessage({ type: 'ready' });
    } else if (msg.type === 'frame') {
      const s = state;
      renderTime(s.ctx, s.scratch, s.project, msg.i / s.project.fps, s.assets, s.blur);
      const bitmap = s.canvas.transferToImageBitmap();
      self.postMessage({ type: 'frame', i: msg.i, bitmap }, { transfer: [bitmap] });
    }
  } catch (err) {
    self.postMessage({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
