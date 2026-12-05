// @ts-check
/**
 * 2.5D parallax: slice a photo into depth layers that can move independently.
 *
 * Given an image and a depth map (white = near), we build N cumulative layers:
 * layer k is opaque wherever depth ≥ k/N. Pixels that belong to *nearer*
 * layers are "holes" in layer k — when the near layer slides away during the
 * camera move, whatever is behind it becomes visible. Those holes are filled
 * by push-pull inpainting (a mip pyramid of known colours, pulled back down),
 * so the revealed background is a smooth continuation, not a ghost copy of
 * the foreground.
 *
 * The pixel maths (`sliceLayers`, `pushPull`) is pure and unit-tested in Node;
 * `buildParallaxLayers` wraps it with OffscreenCanvas and works in workers.
 */
import { clamp01 } from '../core/timeline.js';

export const DEFAULT_LAYERS = 6;
const MAX_EDGE = 1600;

/**
 * Fill pixels with weight < 1 from their neighbourhood (push-pull / pull-push).
 * Mutates `rgb` (w*h*3 floats) in place.
 * @param {Float32Array} rgb @param {Float32Array} wt @param {number} w @param {number} h
 */
export function pushPull(rgb, wt, w, h) {
  if (w <= 1 && h <= 1) return;
  const cw = Math.ceil(w / 2), ch = Math.ceil(h / 2);
  const crgb = new Float32Array(cw * ch * 3);
  const cwt = new Float32Array(cw * ch);
  // Push: weighted 2×2 average.
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x, wi = wt[i];
      if (wi <= 0) continue;
      const c = (y >> 1) * cw + (x >> 1);
      crgb[c * 3] += rgb[i * 3] * wi;
      crgb[c * 3 + 1] += rgb[i * 3 + 1] * wi;
      crgb[c * 3 + 2] += rgb[i * 3 + 2] * wi;
      cwt[c] += wi;
    }
  }
  for (let c = 0; c < cw * ch; c++) {
    const s = cwt[c];
    if (s > 0) { crgb[c * 3] /= s; crgb[c * 3 + 1] /= s; crgb[c * 3 + 2] /= s; }
    cwt[c] = Math.min(1, s);
  }
  pushPull(crgb, cwt, cw, ch);
  // Pull: blend the (now hole-free) coarse level back in, bilinearly.
  for (let y = 0; y < h; y++) {
    const fy = Math.min(ch - 1, Math.max(0, (y + 0.5) / 2 - 0.5));
    const y0 = Math.floor(fy), y1 = Math.min(ch - 1, y0 + 1), ty = fy - y0;
    for (let x = 0; x < w; x++) {
      const i = y * w + x, wi = wt[i];
      if (wi >= 1) continue;
      const fx = Math.min(cw - 1, Math.max(0, (x + 0.5) / 2 - 0.5));
      const x0 = Math.floor(fx), x1 = Math.min(cw - 1, x0 + 1), tx = fx - x0;
      for (let k = 0; k < 3; k++) {
        const a = crgb[(y0 * cw + x0) * 3 + k] * (1 - tx) + crgb[(y0 * cw + x1) * 3 + k] * tx;
        const b = crgb[(y1 * cw + x0) * 3 + k] * (1 - tx) + crgb[(y1 * cw + x1) * 3 + k] * tx;
        rgb[i * 3 + k] = rgb[i * 3 + k] * wi + (a * (1 - ty) + b * ty) * (1 - wi);
      }
      wt[i] = 1;
    }
  }
}

/**
 * Slice an RGBA image into N cumulative depth layers with inpainted holes.
 * @param {Uint8ClampedArray} rgba @param {Float32Array} depth 0..1, 1 = near
 * @param {number} w @param {number} h @param {number} [n]
 * @returns {{rgba: Uint8ClampedArray, depth: number}[]}  back (far) to front (near)
 */
export function sliceLayers(rgba, depth, w, h, n = DEFAULT_LAYERS) {
  const px = w * h;
  const feather = 0.35 / n;
  const out = [];
  for (let k = 0; k < n; k++) {
    const lo = k / n, hi = (k + 1) / n;
    const rgb = new Float32Array(px * 3);
    const wt = new Float32Array(px);
    // Known colours: only this layer's own depth band. Nearer pixels are the
    // holes to fill; using just the band (not the sky behind it) means a
    // revealed area continues the surface it belongs to instead of glowing.
    for (let i = 0; i < px; i++) {
      if ((k === n - 1 || depth[i] < hi) && (k === 0 || depth[i] >= lo)) {
        wt[i] = 1;
        rgb[i * 3] = rgba[i * 4]; rgb[i * 3 + 1] = rgba[i * 4 + 1]; rgb[i * 3 + 2] = rgba[i * 4 + 2];
      }
    }
    pushPull(rgb, wt, w, h);
    const layer = new Uint8ClampedArray(px * 4);
    for (let i = 0; i < px; i++) {
      layer[i * 4] = rgb[i * 3]; layer[i * 4 + 1] = rgb[i * 3 + 1]; layer[i * 4 + 2] = rgb[i * 3 + 2];
      layer[i * 4 + 3] = k === 0 ? 255 : 255 * smoothstep(lo - feather, lo + feather, depth[i]);
    }
    out.push({ rgba: layer, depth: (lo + hi) / 2 });
  }
  return out;
}

const smoothstep = (/** @type {number} */ a, /** @type {number} */ b, /** @type {number} */ x) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/**
 * A layer is stored cropped to its visible (alpha > 0) bounding box; x/y
 * place it inside the full fullW×fullH image. Near layers are mostly empty,
 * so cropping cuts the pixels drawn per frame several-fold.
 * @typedef {{bitmap: ImageBitmap, depth: number, x: number, y: number, fullW: number, fullH: number}} ParallaxLayer
 */

/** Bounding box of alpha > 0 (padded by 2px), or null if fully transparent. */
export function alphaBounds(/** @type {Uint8ClampedArray} */ rgba, /** @type {number} */ w, /** @type {number} */ h) {
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (rgba[(y * w + x) * 4 + 3] === 0) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      y1 = y;
    }
  }
  if (x1 < 0) return null;
  x0 = Math.max(0, x0 - 2); y0 = Math.max(0, y0 - 2);
  return { x: x0, y: y0, w: Math.min(w, x1 + 3) - x0, h: Math.min(h, y1 + 3) - y0 };
}

/**
 * Build GPU-ready layers from an image + depth map. Works on the main thread or in a worker.
 * @param {ImageBitmap} image @param {ImageBitmap} depthMap @param {number} [n]
 * @returns {Promise<ParallaxLayer[]>}
 */
export async function buildParallaxLayers(image, depthMap, n = DEFAULT_LAYERS) {
  const k = Math.min(1, MAX_EDGE / Math.max(image.width, image.height));
  const w = Math.max(1, Math.round(image.width * k)), h = Math.max(1, Math.round(image.height * k));
  const c = new OffscreenCanvas(w, h);
  const ctx = /** @type {OffscreenCanvasRenderingContext2D} */ (c.getContext('2d', { willReadFrequently: true }));
  ctx.drawImage(image, 0, 0, w, h);
  const rgba = ctx.getImageData(0, 0, w, h).data;

  // Depth: resample to image size and soften so layer edges don't stair-step.
  ctx.clearRect(0, 0, w, h);
  ctx.filter = `blur(${Math.max(1, Math.round(Math.max(w, h) / 400))}px)`;
  ctx.drawImage(depthMap, 0, 0, w, h);
  ctx.filter = 'none';
  const dd = ctx.getImageData(0, 0, w, h).data;
  const depth = new Float32Array(w * h);
  for (let i = 0; i < depth.length; i++) depth[i] = dd[i * 4] / 255;

  const layers = sliceLayers(rgba, depth, w, h, n);
  /** @type {ParallaxLayer[]} */
  const out = [];
  for (const L of layers) {
    const b = alphaBounds(L.rgba, w, h);
    if (!b) continue; // nothing at this depth
    const full = new ImageData(/** @type {Uint8ClampedArray<ArrayBuffer>} */ (L.rgba), w, h);
    out.push({ bitmap: await createImageBitmap(full, b.x, b.y, b.w, b.h), depth: L.depth, x: b.x, y: b.y, fullW: w, fullH: h });
  }
  return out;
}

/** Cache key for a scene's layers. @param {{assetId?: string, parallax?: {depthId?: string}}} s */
export const layersKey = (s) => `${s.assetId}|${s.parallax?.depthId}`;
