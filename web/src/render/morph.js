// @ts-check
/**
 * Optical-flow frame interpolation ("morph") for image sequences.
 *
 * A crossfade between two stills shows both at once: a sun that moved
 * appears twice, half-transparent. Morphing estimates where every pixel
 * went (dense optical flow) and slides both frames toward each other, so
 * in-between frames show the sun *travelling* — the difference between a
 * slideshow and fluid motion.
 *
 * Flow: coarse-to-fine block matching on a 4-level pyramid of high-passed
 * grayscale images (high-pass makes it robust to the brightness changes of
 * a time-lapse), with a smoothness penalty and box-filtered flow between
 * levels. Computed once per frame pair at ~160px, then upsampled.
 * Warp: out(x) = (1−t)·A(x − t·F) + t·B(x + (1−t)·F), bilinear sampling.
 *
 * Pure maths (`estimateFlow`, `warpBlend`) is unit-tested in Node; `Morpher`
 * adds caching around ImageBitmaps and runs on the main thread or in workers.
 */

const FLOW_EDGE = 160;

/**
 * @param {Uint8ClampedArray} rgba @param {number} w @param {number} h
 * @param {number} tw @param {number} th
 * @returns {Float32Array} grayscale, area-averaged to tw×th
 */
export function grayDownsample(rgba, w, h, tw, th) {
  const out = new Float32Array(tw * th);
  const cnt = new Float32Array(tw * th);
  for (let y = 0; y < h; y++) {
    const ty = Math.min(th - 1, Math.floor((y * th) / h));
    for (let x = 0; x < w; x++) {
      const tx = Math.min(tw - 1, Math.floor((x * tw) / w));
      const i = (y * w + x) * 4, o = ty * tw + tx;
      out[o] += 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
      cnt[o]++;
    }
  }
  for (let i = 0; i < out.length; i++) out[i] /= cnt[i] || 1;
  return out;
}

/** Box blur (separable, edge-clamped). @param {Float32Array} a */
function blur(a, w, h, r) {
  const tmp = new Float32Array(a.length), out = new Float32Array(a.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let k = -r; k <= r; k++) s += a[y * w + Math.min(w - 1, Math.max(0, x + k))];
      tmp[y * w + x] = s / (2 * r + 1);
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let k = -r; k <= r; k++) s += tmp[Math.min(h - 1, Math.max(0, y + k)) * w + x];
      out[y * w + x] = s / (2 * r + 1);
    }
  }
  return out;
}

/** Halve resolution (2×2 average). */
function half(a, w, h) {
  const w2 = Math.max(1, w >> 1), h2 = Math.max(1, h >> 1);
  const out = new Float32Array(w2 * h2);
  for (let y = 0; y < h2; y++) {
    for (let x = 0; x < w2; x++) {
      const x0 = Math.min(w - 1, x * 2), y0 = Math.min(h - 1, y * 2);
      const x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1);
      out[y * w2 + x] = (a[y0 * w + x0] + a[y0 * w + x1] + a[y1 * w + x0] + a[y1 * w + x1]) / 4;
    }
  }
  return { a: out, w: w2, h: h2 };
}

/**
 * Dense optical flow from A to B (B(x + F(x)) ≈ A(x)).
 * @param {Float32Array} A grayscale @param {Float32Array} B grayscale @param {number} w @param {number} h
 * @param {{levels?: number, radius?: number, patch?: number, smooth?: number}} [o]
 * @returns {{fx: Float32Array, fy: Float32Array}} in pixels of the input resolution
 */
export function estimateFlow(A, B, w, h, { levels = 4, radius = 2, patch = 2, smooth = 0.02 } = {}) {
  // Local contrast normalization: subtract the local mean, divide by the local
  // std-dev. A frame that got darker *or* flatter (dusk) still matches its features.
  const hp = (/** @type {Float32Array} */ g) => {
    const m = blur(g, w, h, 4);
    const d = g.map((v, i) => v - m[i]);
    const sd = blur(d.map((v) => v * v), w, h, 4);
    return d.map((v, i) => v / (Math.sqrt(sd[i]) + 4));
  };
  const pyrA = [{ a: hp(A), w, h }], pyrB = [{ a: hp(B), w, h }];
  for (let l = 1; l < levels; l++) {
    const pa = pyrA[l - 1], pb = pyrB[l - 1];
    if (pa.w < 48 || pa.h < 48) break; // a tiny top level aliases periodic texture
    pyrA.push(half(pa.a, pa.w, pa.h));
    pyrB.push(half(pb.a, pb.w, pb.h));
  }

  let fx = new Float32Array(pyrA[pyrA.length - 1].w * pyrA[pyrA.length - 1].h);
  let fy = new Float32Array(fx.length);
  for (let l = pyrA.length - 1; l >= 0; l--) {
    const { a: ga, w: lw, h: lh } = pyrA[l];
    const gb = pyrB[l].a;
    if (l < pyrA.length - 1) {
      // Upsample the coarser flow ×2 as the prediction for this level.
      const cw = pyrA[l + 1].w, ch = pyrA[l + 1].h;
      const ux = new Float32Array(lw * lh), uy = new Float32Array(lw * lh);
      for (let y = 0; y < lh; y++) {
        for (let x = 0; x < lw; x++) {
          const c = Math.min(ch - 1, y >> 1) * cw + Math.min(cw - 1, x >> 1);
          ux[y * lw + x] = fx[c] * 2;
          uy[y * lw + x] = fy[c] * 2;
        }
      }
      fx = ux; fy = uy;
    }
    // Contrast scale for the smoothness penalty.
    let energy = 1e-3;
    for (let i = 0; i < ga.length; i++) energy += ga[i] * ga[i];
    const lambda = smooth * (energy / ga.length) * (2 * patch + 1) ** 2;

    // The coarsest level has no prediction yet, so search wider there.
    const R = l === pyrA.length - 1 ? radius * 2 : radius;
    const nx = new Float32Array(lw * lh), ny = new Float32Array(lw * lh);
    const side = 2 * R + 1;
    const cost = new Float32Array(side * side);
    for (let y = 0; y < lh; y++) {
      for (let x = 0; x < lw; x++) {
        const i = y * lw + x;
        const px = Math.round(fx[i]), py = Math.round(fy[i]);
        let best = Infinity, bx = px, by = py;
        for (let dy = -R; dy <= R; dy++) {
          for (let dx = -R; dx <= R; dx++) {
            const cx = px + dx, cy = py + dy;
            let ssd = 0;
            for (let v = -patch; v <= patch; v++) {
              const ay = Math.min(lh - 1, Math.max(0, y + v));
              const by2 = Math.min(lh - 1, Math.max(0, y + v + cy));
              for (let u = -patch; u <= patch; u++) {
                const ax = Math.min(lw - 1, Math.max(0, x + u));
                const bx2 = Math.min(lw - 1, Math.max(0, x + u + cx));
                const d = ga[ay * lw + ax] - gb[by2 * lw + bx2];
                ssd += d * d;
              }
            }
            ssd += lambda * (dx * dx + dy * dy);
            cost[(dy + R) * side + (dx + R)] = ssd;
            if (ssd < best) { best = ssd; bx = cx; by = cy; }
          }
        }
        // Sub-pixel refinement: fit a parabola through the cost at the best
        // integer offset and its two neighbours on each axis. Removes the
        // 1-px quantisation that makes morphs wobble.
        const ix = bx - px + R, iy = by - py + R;
        let sx = 0, sy = 0;
        if (ix > 0 && ix < side - 1) {
          const l = cost[iy * side + ix - 1], c = cost[iy * side + ix], r = cost[iy * side + ix + 1];
          const d = l - 2 * c + r;
          if (d > 1e-9) sx = Math.max(-0.5, Math.min(0.5, (l - r) / (2 * d)));
        }
        if (iy > 0 && iy < side - 1) {
          const u = cost[(iy - 1) * side + ix], c = cost[iy * side + ix], dn = cost[(iy + 1) * side + ix];
          const d = u - 2 * c + dn;
          if (d > 1e-9) sy = Math.max(-0.5, Math.min(0.5, (u - dn) / (2 * d)));
        }
        nx[i] = bx + sx; ny[i] = by + sy;
      }
    }
    fx = blur(nx, lw, lh, 1);
    fy = blur(ny, lw, lh, 1);
  }
  return { fx: blur(fx, w, h, 2), fy: blur(fy, w, h, 2) };
}

/**
 * Upsample a low-res flow field to w×h, converting to image-pixel units.
 * @param {{fx: Float32Array, fy: Float32Array, w: number, h: number}} flow
 */
export function upsampleFlow(flow, w, h) {
  const ux = new Float32Array(w * h), uy = new Float32Array(w * h);
  const sx = flow.w / w, sy = flow.h / h, kx = w / flow.w, ky = h / flow.h;
  const fw = flow.w, fx = flow.fx, fy = flow.fy;
  for (let y = 0; y < h; y++) {
    const yy = Math.min(flow.h - 1.001, Math.max(0, (y + 0.5) * sy - 0.5));
    const y0 = yy | 0, ty = yy - y0;
    for (let x = 0; x < w; x++) {
      const xx = Math.min(flow.w - 1.001, Math.max(0, (x + 0.5) * sx - 0.5));
      const x0 = xx | 0, tx = xx - x0, j = y0 * fw + x0;
      const a = fx[j] + (fx[j + 1] - fx[j]) * tx, b = fx[j + fw] + (fx[j + fw + 1] - fx[j + fw]) * tx;
      const c = fy[j] + (fy[j + 1] - fy[j]) * tx, d = fy[j + fw] + (fy[j + fw + 1] - fy[j + fw]) * tx;
      ux[y * w + x] = (a + (b - a) * ty) * kx;
      uy[y * w + x] = (c + (d - c) * ty) * ky;
    }
  }
  return { ux, uy };
}

/**
 * Hot loop: out(x) = (1−t)·A(x − t·F) + t·B(x + (1−t)·F), bilinear.
 * Flow is already at image resolution; no per-pixel allocations or calls.
 * @param {Uint8ClampedArray} a @param {Uint8ClampedArray} b
 * @param {Float32Array} ux @param {Float32Array} uy
 */
export function warpBlendFull(a, b, ux, uy, w, h, t, out) {
  const wa = 1 - t, wb = t, xm = w - 1.001, ym = h - 1.001, stride = w * 4;
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i++) {
      const dx = ux[i], dy = uy[i];
      // sample A
      let sx = x - t * dx, sy = y - t * dy;
      sx = sx < 0 ? 0 : sx > xm ? xm : sx; sy = sy < 0 ? 0 : sy > ym ? ym : sy;
      let x0 = sx | 0, y0 = sy | 0, fx = sx - x0, fy = sy - y0;
      let p = y0 * stride + x0 * 4;
      let w00 = (1 - fx) * (1 - fy) * wa, w10 = fx * (1 - fy) * wa, w01 = (1 - fx) * fy * wa, w11 = fx * fy * wa;
      let r = a[p] * w00 + a[p + 4] * w10 + a[p + stride] * w01 + a[p + stride + 4] * w11;
      let g = a[p + 1] * w00 + a[p + 5] * w10 + a[p + stride + 1] * w01 + a[p + stride + 5] * w11;
      let bl = a[p + 2] * w00 + a[p + 6] * w10 + a[p + stride + 2] * w01 + a[p + stride + 6] * w11;
      // sample B
      sx = x + wa * dx; sy = y + wa * dy;
      sx = sx < 0 ? 0 : sx > xm ? xm : sx; sy = sy < 0 ? 0 : sy > ym ? ym : sy;
      x0 = sx | 0; y0 = sy | 0; fx = sx - x0; fy = sy - y0;
      p = y0 * stride + x0 * 4;
      w00 = (1 - fx) * (1 - fy) * wb; w10 = fx * (1 - fy) * wb; w01 = (1 - fx) * fy * wb; w11 = fx * fy * wb;
      r += b[p] * w00 + b[p + 4] * w10 + b[p + stride] * w01 + b[p + stride + 4] * w11;
      g += b[p + 1] * w00 + b[p + 5] * w10 + b[p + stride + 1] * w01 + b[p + stride + 5] * w11;
      bl += b[p + 2] * w00 + b[p + 6] * w10 + b[p + stride + 2] * w01 + b[p + stride + 6] * w11;
      const o = i * 4;
      out[o] = r; out[o + 1] = g; out[o + 2] = bl; out[o + 3] = 255;
    }
  }
  return out;
}

/**
 * Render the in-between frame at t ∈ [0,1] (convenience wrapper).
 * @param {Uint8ClampedArray} a @param {Uint8ClampedArray} b  same w×h
 * @param {{fx: Float32Array, fy: Float32Array, w: number, h: number}} flow  (any resolution)
 * @param {number} w @param {number} h @param {number} t
 * @param {Uint8ClampedArray} [out]
 */
export function warpBlend(a, b, flow, w, h, t, out = new Uint8ClampedArray(w * h * 4)) {
  const { ux, uy } = upsampleFlow(flow, w, h);
  return warpBlendFull(a, b, ux, uy, w, h, t, out);
}

/**
 * Forward-backward consistency → soft visibility (Sundaram et al. 2010;
 * used for occlusion reasoning in Super SloMo, Jiang et al. 2018).
 * A pixel p in A is visible in B if following A→B then B→A returns to p.
 * @param {Float32Array} fx @param {Float32Array} fy  A→B
 * @param {Float32Array} bx @param {Float32Array} by  B→A
 * @returns {Float32Array} 0..1 per pixel of A
 */
export function visibility(fx, fy, bx, by, w, h, sigma = 1.5) {
  const v = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const tx = Math.min(w - 1, Math.max(0, Math.round(x + fx[i])));
      const ty = Math.min(h - 1, Math.max(0, Math.round(y + fy[i])));
      const j = ty * w + tx;
      const ex = fx[i] + bx[j], ey = fy[i] + by[j];
      const e2 = (ex * ex + ey * ey) / (sigma * sigma);
      v[i] = 0.05 + 0.95 / (1 + e2);
    }
  }
  return v;
}

/**
 * Occlusion-aware interpolation. Intermediate flows follow Super SloMo
 * (Jiang et al., CVPR 2018, eq. 4):
 *   F(t→0) = −(1−t)·t·F(0→1) + t²·F(1→0)
 *   F(t→1) = (1−t)²·F(0→1) − t·(1−t)·F(1→0)
 * and the fusion weights each frame by its visibility, so a pixel that is
 * hidden in one frame is taken from the other instead of half-blended:
 *   I(t) = [(1−t)·V0·A(x+F(t→0)) + t·V1·B(x+F(t→1))] / [(1−t)·V0 + t·V1]
 * Flows are at image resolution; visibility maps at flow resolution (vw×vh).
 */
export function warpBlendOcc(a, b, fx, fy, bx, by, va, vb, vw, vh, w, h, t, out) {
  const xm = w - 1.001, ym = h - 1.001, stride = w * 4;
  const c00 = -(1 - t) * t, c01 = t * t, c10 = (1 - t) * (1 - t), c11 = -t * (1 - t);
  const sx = vw / w, sy = vh / h;
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i++) {
      const f0x = fx[i], f0y = fy[i], f1x = bx[i], f1y = by[i];
      // Source positions in A and B for this intermediate pixel.
      let ax = x + c00 * f0x + c01 * f1x, ay = y + c00 * f0y + c01 * f1y;
      let qx = x + c10 * f0x + c11 * f1x, qy = y + c10 * f0y + c11 * f1y;
      ax = ax < 0 ? 0 : ax > xm ? xm : ax; ay = ay < 0 ? 0 : ay > ym ? ym : ay;
      qx = qx < 0 ? 0 : qx > xm ? xm : qx; qy = qy < 0 ? 0 : qy > ym ? ym : qy;
      const v0 = va[((ay * sy) | 0) * vw + ((ax * sx) | 0)] * (1 - t);
      const v1 = vb[((qy * sy) | 0) * vw + ((qx * sx) | 0)] * t;
      const norm = 1 / (v0 + v1 + 1e-6);
      const wa = v0 * norm, wb = v1 * norm;
      let x0 = ax | 0, y0 = ay | 0, tx = ax - x0, ty = ay - y0;
      let p = y0 * stride + x0 * 4;
      let w00 = (1 - tx) * (1 - ty) * wa, w10 = tx * (1 - ty) * wa, w01 = (1 - tx) * ty * wa, w11 = tx * ty * wa;
      let r = a[p] * w00 + a[p + 4] * w10 + a[p + stride] * w01 + a[p + stride + 4] * w11;
      let g = a[p + 1] * w00 + a[p + 5] * w10 + a[p + stride + 1] * w01 + a[p + stride + 5] * w11;
      let bl = a[p + 2] * w00 + a[p + 6] * w10 + a[p + stride + 2] * w01 + a[p + stride + 6] * w11;
      x0 = qx | 0; y0 = qy | 0; tx = qx - x0; ty = qy - y0;
      p = y0 * stride + x0 * 4;
      w00 = (1 - tx) * (1 - ty) * wb; w10 = tx * (1 - ty) * wb; w01 = (1 - tx) * ty * wb; w11 = tx * ty * wb;
      r += b[p] * w00 + b[p + 4] * w10 + b[p + stride] * w01 + b[p + stride + 4] * w11;
      g += b[p + 1] * w00 + b[p + 5] * w10 + b[p + stride + 1] * w01 + b[p + stride + 5] * w11;
      bl += b[p + 2] * w00 + b[p + 6] * w10 + b[p + stride + 2] * w01 + b[p + stride + 6] * w11;
      const o = i * 4;
      out[o] = r; out[o + 1] = g; out[o + 2] = bl; out[o + 3] = 255;
    }
  }
  return out;
}

/** Small LRU map. */
class Lru extends Map {
  constructor(max) { super(); this.max = max; }
  get(k) { const v = super.get(k); if (v !== undefined) { super.delete(k); super.set(k, v); } return v; }
  set(k, v) { super.set(k, v); while (this.size > this.max) this.delete(this.keys().next().value); return this; }
}

/**
 * Caching morph engine around bitmaps. One instance per thread.
 */
export class Morpher {
  /** @param {(id: string) => (ImageBitmap | null | undefined)} getBitmap @param {number} [maxEdge] */
  constructor(getBitmap, maxEdge = 1280) {
    this.getBitmap = getBitmap;
    this.maxEdge = maxEdge;
    /** @type {Lru} */ this.pixels = new Lru(6);       // work-size frames (MBs each)
    /** @type {Lru} */ this.small = new Lru(64);       // flow-size frames (KBs each)
    /** @type {Lru} */ this.flows = new Lru(64);      // low-res, cheap to keep
    /** @type {Lru} */ this.fullFlows = new Lru(2);   // upsampled for the current pair
    /** @type {OffscreenCanvas | null} */ this.canvas = null;
    /** @type {OffscreenCanvasRenderingContext2D | null} */ this.ctx = null;
    /** @type {ImageData | null} */ this.img = null;
  }

  /** Work size from the first frame's aspect. */
  dims(id, maxEdge = this.maxEdge) {
    const b = this.getBitmap(id);
    if (!b) return null;
    const k = Math.min(1, maxEdge / Math.max(b.width, b.height));
    return { w: Math.max(2, Math.round(b.width * k)), h: Math.max(2, Math.round(b.height * k)) };
  }

  /** RGBA of a frame at w×h. */
  rgba(id, w, h) {
    const key = `${id}@${w}x${h}`;
    const cache = Math.max(w, h) <= FLOW_EDGE ? this.small : this.pixels;
    let px = cache.get(key);
    if (!px) {
      const b = this.getBitmap(id);
      if (!b) return null;
      const c = new OffscreenCanvas(w, h);
      const x = /** @type {OffscreenCanvasRenderingContext2D} */ (c.getContext('2d', { willReadFrequently: true }));
      x.drawImage(b, 0, 0, w, h);
      px = x.getImageData(0, 0, w, h).data;
      cache.set(key, px);
    }
    return px;
  }

  /**
   * Flow A→B at ~FLOW_EDGE px. Independent of output size, so one estimate
   * serves preview and export alike (upsampleFlow rescales the vectors).
   */
  flow(idA, idB) {
    const key = `${idA}>${idB}`;
    let f = this.flows.get(key);
    if (!f) {
      const d = this.dims(idA, FLOW_EDGE);
      if (!d) return null;
      const a = this.rgba(idA, d.w, d.h), b = this.rgba(idB, d.w, d.h);
      if (!a || !b) return null;
      const ga = grayDownsample(a, d.w, d.h, d.w, d.h), gb = grayDownsample(b, d.w, d.h, d.w, d.h);
      const fwd = estimateFlow(ga, gb, d.w, d.h);
      const bwd = estimateFlow(gb, ga, d.w, d.h);
      f = {
        fx: fwd.fx, fy: fwd.fy, bx: bwd.fx, by: bwd.fy, w: d.w, h: d.h,
        va: visibility(fwd.fx, fwd.fy, bwd.fx, bwd.fy, d.w, d.h),
        vb: visibility(bwd.fx, bwd.fy, fwd.fx, fwd.fy, d.w, d.h),
      };
      this.flows.set(key, f);
    }
    return f;
  }

  /** A frame resampled to work size, so morphed and key frames match exactly in sharpness. */
  still(id, maxEdge = this.maxEdge) {
    const d = this.dims(id, maxEdge);
    const px = d && this.rgba(id, d.w, d.h);
    if (!d || !px) return null;
    const c = this.target(d.w, d.h);
    /** @type {ImageData} */ (this.img).data.set(px);
    /** @type {OffscreenCanvasRenderingContext2D} */ (this.ctx).putImageData(/** @type {ImageData} */ (this.img), 0, 0);
    return c;
  }

  target(w, h) {
    if (!this.canvas || this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas = new OffscreenCanvas(w, h);
      this.ctx = /** @type {OffscreenCanvasRenderingContext2D} */ (this.canvas.getContext('2d'));
      this.img = this.ctx.createImageData(w, h);
    }
    return this.canvas;
  }

  /** Pre-compute flows for a sequence, yielding between pairs. @param {string[]} frames */
  async warm(frames) {
    for (let i = 0; i + 1 < frames.length; i++) {
      this.flow(frames[i], frames[i + 1]);
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  /**
   * In-between frame as a drawable canvas (reused — draw it before the next call).
   * @param {string} idA @param {string} idB @param {number} t
   * @param {number} [maxEdge]  work resolution; the preview asks for less than export
   * @returns {OffscreenCanvas | null}
   */
  frame(idA, idB, t, maxEdge = this.maxEdge) {
    maxEdge = Math.round(Math.min(this.maxEdge, maxEdge) / 64) * 64 || 64; // bucket → stable caches
    if (idA === idB || t <= 0) return this.still(idA, maxEdge);
    const d = this.dims(idA, maxEdge);
    if (!d) return null;
    const a = this.rgba(idA, d.w, d.h), b = this.rgba(idB, d.w, d.h);
    const f = this.flow(idA, idB);
    if (!a || !b || !f) return null;
    this.target(d.w, d.h);
    const fk = `${idA}>${idB}@${d.w}x${d.h}`;
    let full = this.fullFlows.get(fk);
    if (!full) {
      const F = upsampleFlow(f, d.w, d.h), B = upsampleFlow({ fx: f.bx, fy: f.by, w: f.w, h: f.h }, d.w, d.h);
      full = { fx: F.ux, fy: F.uy, bx: B.ux, by: B.uy };
      this.fullFlows.set(fk, full);
    }
    const img = /** @type {ImageData} */ (this.img);
    warpBlendOcc(a, b, full.fx, full.fy, full.bx, full.by, f.va, f.vb, f.w, f.h, d.w, d.h, t, img.data);
    /** @type {OffscreenCanvasRenderingContext2D} */ (this.ctx).putImageData(img, 0, 0);
    return this.canvas;
  }
}
