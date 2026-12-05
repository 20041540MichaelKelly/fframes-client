// @ts-check
/**
 * "Living photo": seamlessly looping motion inside part of a still image —
 * drifting clouds, flowing water, rising mist.
 *
 * Based on Holynski et al., "Animating Pictures with Eulerian Motion Fields"
 * (CVPR 2021): fluid motion is well approximated by a *static* velocity field
 * v(x); the image is advected along it, and a seamless loop of length L comes
 * from blending two copies advected in opposite time directions
 * ("symmetric" looping):
 *
 *   I(τ)(x) = (1 − τ/L) · I₀(x − τ·v)  +  (τ/L) · I₀(x + (L − τ)·v)
 *
 * At τ = 0 and τ = L both terms reduce to I₀, so the loop has no seam.
 * The paper predicts v with a neural network and splats deep features; we
 * take v from the user (a direction and speed inside a painted or
 * depth-derived mask) and gather pixels directly — no model, no server.
 */

/**
 * @param {Uint8ClampedArray} src RGBA w×h
 * @param {Float32Array} mask 0..1 per pixel (feathered edges avoid tearing)
 * @param {number} vx @param {number} vy  velocity, pixels per second at this resolution
 * @param {number} tau seconds into the loop @param {number} L loop length (s)
 * @param {Uint8ClampedArray} out
 */
export function eulerLoop(src, mask, vx, vy, tau, L, w, h, out) {
  tau = ((tau % L) + L) % L;
  const alpha = tau / L;
  const xm = w - 1.001, ym = h - 1.001, stride = w * 4;
  const d0x = vx * tau, d0y = vy * tau;               // copy 1: advected forward τ
  const d1x = -vx * (L - tau), d1y = -vy * (L - tau); // copy 2: advected back L−τ
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i++) {
      const m = mask[i];
      const o = i * 4;
      if (m <= 0.002) {
        out[o] = src[o]; out[o + 1] = src[o + 1]; out[o + 2] = src[o + 2]; out[o + 3] = 255;
        continue;
      }
      let r = 0, g = 0, b = 0, wsum = 0;
      for (let k = 0; k < 2; k++) {
        let wk = k === 0 ? 1 - alpha : alpha;
        if (wk <= 0) continue;
        let sx = x - (k === 0 ? d0x : d1x) * m, sy = y - (k === 0 ? d0y : d1y) * m;
        sx = sx < 0 ? 0 : sx > xm ? xm : sx; sy = sy < 0 ? 0 : sy > ym ? ym : sy;
        const x0 = sx | 0, y0 = sy | 0, tx = sx - x0, ty = sy - y0;
        // Mask-aware sampling: only fluid may flow into fluid. A copy whose
        // source lies outside the mask (the sun, a lamp, a shoreline) is
        // down-weighted, so static objects never smear into the motion.
        const ms = mask[y0 * w + x0];
        wk *= ms >= 0.6 ? 1 : ms <= 0.1 ? 0 : (ms - 0.1) / 0.5;
        if (wk <= 0) continue;
        wsum += wk;
        const p = y0 * stride + x0 * 4;
        const w00 = (1 - tx) * (1 - ty) * wk, w10 = tx * (1 - ty) * wk, w01 = (1 - tx) * ty * wk, w11 = tx * ty * wk;
        r += src[p] * w00 + src[p + 4] * w10 + src[p + stride] * w01 + src[p + stride + 4] * w11;
        g += src[p + 1] * w00 + src[p + 5] * w10 + src[p + stride + 1] * w01 + src[p + stride + 5] * w11;
        b += src[p + 2] * w00 + src[p + 6] * w10 + src[p + stride + 2] * w01 + src[p + stride + 6] * w11;
      }
      if (wsum < 1e-3) {
        out[o] = src[o]; out[o + 1] = src[o + 1]; out[o + 2] = src[o + 2]; out[o + 3] = 255;
        continue;
      }
      r /= wsum; g /= wsum; b /= wsum;
      out[o] = r; out[o + 1] = g; out[o + 2] = b; out[o + 3] = 255;
    }
  }
  return out;
}

/** Sky mask from a depth map (white = near): far pixels → 1, feathered. @param {Uint8ClampedArray} depthRgba */
export function skyMaskFromDepth(depthRgba, w, h, far = 0.1, feather = 0.06) {
  const m = new Float32Array(w * h);
  for (let i = 0; i < m.length; i++) {
    const d = depthRgba[i * 4] / 255;
    const t = Math.min(1, Math.max(0, (far + feather - d) / (2 * feather)));
    m[i] = t * t * (3 - 2 * t);
  }
  return m;
}

/** Small LRU. */
class Lru extends Map {
  constructor(max) { super(); this.max = max; }
  get(k) { const v = super.get(k); if (v !== undefined) { super.delete(k); super.set(k, v); } return v; }
  set(k, v) { super.set(k, v); while (this.size > this.max) this.delete(this.keys().next().value); return this; }
}

/**
 * Caching animator. One per thread (main for preview, worker for export).
 */
export class LivingAnimator {
  /** @param {number} [maxEdge] */
  constructor(maxEdge = 1280) { // soft fluids (clouds, water) gain nothing from more pixels
    this.maxEdge = maxEdge;
    /** @type {Lru} */ this.cache = new Lru(4);
    /** @type {OffscreenCanvas | null} */ this.canvas = null;
    /** @type {OffscreenCanvasRenderingContext2D | null} */ this.ctx = null;
    /** @type {ImageData | null} */ this.img = null;
  }

  /**
   * @param {string} key  stable id for (source, mask)
   * @param {ImageBitmap | OffscreenCanvas} source @param {ImageBitmap} maskBmp grayscale, white = moves
   * @param {{angle: number, speed: number, loop: number}} p  degrees; fraction of width per second; seconds
   * @param {number} tau seconds @param {number} [maxEdge]
   */
  frame(key, source, maskBmp, p, tau, maxEdge = this.maxEdge) {
    maxEdge = Math.max(64, Math.round(Math.min(this.maxEdge, maxEdge) / 64) * 64);
    const k = Math.min(1, maxEdge / Math.max(source.width, source.height));
    const w = Math.max(2, Math.round(source.width * k)), h = Math.max(2, Math.round(source.height * k));
    const ck = `${key}@${w}x${h}`;
    let c = this.cache.get(ck);
    if (!c) {
      const oc = new OffscreenCanvas(w, h);
      const x = /** @type {OffscreenCanvasRenderingContext2D} */ (oc.getContext('2d', { willReadFrequently: true }));
      x.drawImage(source, 0, 0, w, h);
      const src = x.getImageData(0, 0, w, h).data;
      x.clearRect(0, 0, w, h);
      x.filter = `blur(${Math.max(1, Math.round(w / 300))}px)`; // feather painted edges
      x.drawImage(maskBmp, 0, 0, w, h);
      x.filter = 'none';
      const md = x.getImageData(0, 0, w, h).data;
      const mask = new Float32Array(w * h);
      for (let i = 0; i < mask.length; i++) mask[i] = md[i * 4] / 255;
      c = { src, mask };
      this.cache.set(ck, c);
    }
    if (!this.canvas || this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas = new OffscreenCanvas(w, h);
      this.ctx = /** @type {OffscreenCanvasRenderingContext2D} */ (this.canvas.getContext('2d'));
      this.img = this.ctx.createImageData(w, h);
    }
    const rad = (p.angle * Math.PI) / 180;
    const speedPx = p.speed * w; // fraction of width per second → px/s at this resolution
    const img = /** @type {ImageData} */ (this.img);
    eulerLoop(c.src, c.mask, Math.cos(rad) * speedPx, Math.sin(rad) * speedPx, tau, Math.max(0.5, p.loop), w, h, img.data);
    /** @type {OffscreenCanvasRenderingContext2D} */ (this.ctx).putImageData(img, 0, 0);
    return this.canvas;
  }
}
