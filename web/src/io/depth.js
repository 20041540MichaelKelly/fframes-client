// @ts-check
/**
 * Depth estimation for photos. Output is a grayscale PNG (white = near).
 *
 *   ai        Depth Anything V2 (small) through transformers.js, running locally
 *             in the browser on WebGPU (or WASM). Loaded on demand from a CDN,
 *             with the model downloaded once and cached by the browser. The image itself never leaves the device.
 *   estimate  Offline heuristic: lower in frame + more texture ⇒ nearer.
 *             Decent for landscapes, weak for portraits; always available.
 *
 * Callers use `estimateDepth`, which tries AI and falls back automatically.
 */

const TRANSFORMERS_URL = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3';
const MODEL = 'onnx-community/depth-anything-v2-small';

/** @type {Promise<any> | null} */
let aiPipeline = null;

/**
 * @param {ImageBitmap} image
 * @param {(msg: string) => void} [onStatus]
 * @returns {Promise<Blob>}
 */
export async function estimateDepthAI(image, onStatus = () => {}) {
  if (!aiPipeline) {
    aiPipeline = (async () => {
      onStatus('Loading depth model…');
      const tf = await import(/* @vite-ignore */ TRANSFORMERS_URL);
      const device = 'gpu' in navigator ? 'webgpu' : 'wasm';
      return tf.pipeline('depth-estimation', MODEL, {
        device,
        progress_callback: (/** @type {any} */ p) => {
          if (p.status === 'progress' && p.total) onStatus(`Downloading model ${Math.round((p.loaded / p.total) * 100)}%`);
        },
      });
    })().catch((e) => { aiPipeline = null; throw e; });
  }
  const estimator = await aiPipeline;
  onStatus('Estimating depth…');
  const c = new OffscreenCanvas(image.width, image.height);
  /** @type {OffscreenCanvasRenderingContext2D} */ (c.getContext('2d')).drawImage(image, 0, 0);
  const url = URL.createObjectURL(await c.convertToBlob({ type: 'image/png' }));
  try {
    const { depth } = await estimator(url);
    const out = depth.toCanvas();
    return out.convertToBlob ? out.convertToBlob({ type: 'image/png' }) : new Promise((r) => out.toBlob(r, 'image/png'));
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Heuristic depth from position and local texture. Pure pixel maths on a
 * small working copy, then upscaled smoothly by the canvas.
 * @param {ImageBitmap} image @returns {Promise<Blob>}
 */
export async function estimateDepthHeuristic(image) {
  const W = 256, H = Math.max(1, Math.round((256 * image.height) / image.width));
  const c = new OffscreenCanvas(W, H);
  const ctx = /** @type {OffscreenCanvasRenderingContext2D} */ (c.getContext('2d', { willReadFrequently: true }));
  ctx.drawImage(image, 0, 0, W, H);
  const src = ctx.getImageData(0, 0, W, H).data;
  const d = heuristicDepth(src, W, H);
  const img = ctx.createImageData(W, H);
  for (let i = 0; i < W * H; i++) {
    const v = Math.round(d[i] * 255);
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v;
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return c.convertToBlob({ type: 'image/png' });
}

/**
 * @param {Uint8ClampedArray} rgba @param {number} w @param {number} h
 * @returns {Float32Array} depth 0..1 (1 = near)
 */
export function heuristicDepth(rgba, w, h) {
  const n = w * h;
  const lum = new Float32Array(n);
  for (let i = 0; i < n; i++) lum[i] = 0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2];
  // Texture = gradient magnitude, box-blurred: detailed regions tend to be nearer.
  const grad = new Float32Array(n);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      grad[i] = Math.abs(lum[i + 1] - lum[i - 1]) + Math.abs(lum[i + w] - lum[i - w]);
    }
  }
  const tex = boxBlur(grad, w, h, Math.max(2, Math.round(w / 24)));
  let max = 1e-6;
  for (let i = 0; i < n; i++) max = Math.max(max, tex[i]);
  const out = new Float32Array(n);
  for (let y = 0; y < h; y++) {
    const pos = Math.pow(y / Math.max(1, h - 1), 1.3);
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      out[i] = Math.min(1, 0.72 * pos + 0.28 * Math.sqrt(tex[i] / max));
    }
  }
  return boxBlur(out, w, h, 2);
}

/** Separable box blur. @param {Float32Array} a @param {number} w @param {number} h @param {number} r */
function boxBlur(a, w, h, r) {
  const tmp = new Float32Array(a.length), out = new Float32Array(a.length);
  for (let y = 0; y < h; y++) {
    let s = 0, c = 0;
    for (let x = -r; x < w; x++) {
      if (x + r < w) { s += a[y * w + x + r]; c++; }
      if (x - r - 1 >= 0) { s -= a[y * w + x - r - 1]; c--; }
      if (x >= 0) tmp[y * w + x] = s / c;
    }
  }
  for (let x = 0; x < w; x++) {
    let s = 0, c = 0;
    for (let y = -r; y < h; y++) {
      if (y + r < h) { s += tmp[(y + r) * w + x]; c++; }
      if (y - r - 1 >= 0) { s -= tmp[(y - r - 1) * w + x]; c--; }
      if (y >= 0) out[y * w + x] = s / c;
    }
  }
  return out;
}

/**
 * Try AI depth first, fall back to the heuristic.
 * @param {ImageBitmap} image @param {{ai?: boolean, onStatus?: (m: string) => void}} [o]
 * @returns {Promise<{blob: Blob, source: 'ai' | 'estimate', error?: string}>}
 */
export async function estimateDepth(image, { ai = true, onStatus } = {}) {
  if (ai) {
    try {
      return { blob: await estimateDepthAI(image, onStatus), source: 'ai' };
    } catch (e) {
      console.warn('[fframes] AI depth unavailable, using heuristic', e);
      const blob = await estimateDepthHeuristic(image);
      return { blob, source: 'estimate', error: e instanceof Error ? e.message : String(e) };
    }
  }
  return { blob: await estimateDepthHeuristic(image), source: 'estimate' };
}

/**
 * Subject point for the automatic camera: centroid of the nearest ~12% of
 * pixels (white = near), in 0..1 coordinates.
 * @param {Uint8ClampedArray} rgba @param {number} w @param {number} h
 */
export function focusFromDepth(rgba, w, h) {
  const hist = new Uint32Array(256);
  for (let i = 0; i < w * h; i++) hist[rgba[i * 4]]++;
  let cut = 255, acc = 0;
  for (; cut > 0; cut--) { acc += hist[cut]; if (acc >= w * h * 0.12) break; }
  let sx = 0, sy = 0, n = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (rgba[(y * w + x) * 4] >= cut) { sx += x; sy += y; n++; }
    }
  }
  return n ? { x: (sx / n + 0.5) / w, y: (sy / n + 0.5) / h } : { x: 0.5, y: 0.5 };
}

/** Read a bitmap's pixels at most `edge` px. @param {ImageBitmap} bmp */
export function readPixels(bmp, edge = 256) {
  const k = Math.min(1, edge / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * k)), h = Math.max(1, Math.round(bmp.height * k));
  const c = new OffscreenCanvas(w, h);
  const x = /** @type {OffscreenCanvasRenderingContext2D} */ (c.getContext('2d', { willReadFrequently: true }));
  x.drawImage(bmp, 0, 0, w, h);
  return { data: x.getImageData(0, 0, w, h).data, w, h };
}
