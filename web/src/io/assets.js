// @ts-check
/**
 * Asset store: owns image pixels so the project document doesn't.
 *
 * Each asset keeps the original Blob (for saving), a decoded ImageBitmap (for
 * fast rendering) and a lazily-built data URI (only needed by the SVG/WASM
 * backends and JSON export). Large photos are downscaled once on import to
 * the largest size any preset can use, which keeps memory and export time sane.
 */
import { uid } from '../core/model.js';
import { buildParallaxLayers, layersKey } from '../render/parallax.js';
import { Morpher } from '../render/morph.js';
import { LivingAnimator } from '../render/living.js';

const MAX_EDGE = 2560;

/**
 * @typedef {Object} Asset
 * @property {string} id
 * @property {string} name
 * @property {Blob} blob
 * @property {ImageBitmap} bitmap
 * @property {string} thumbUrl
 * @property {string} [dataUrl]
 */

export class AssetStore extends EventTarget {
  constructor() {
    super();
    /** @type {Map<string, Asset>} */ this.map = new Map();
    /** @type {Map<string, import('../render/parallax.js').ParallaxLayer[]>} */ this.layerCache = new Map();
    /** @type {Map<string, Promise<void>>} */ this.layerJobs = new Map();
    this.morpher = new Morpher((id) => this.bitmap(id));
    this.animator = new LivingAnimator();
  }

  /** Looping Eulerian motion frame (see render/living.js). */
  living(key, src, maskId, p, tau, maxEdge) {
    const mask = this.bitmap(maskId);
    return mask ? this.animator.frame(`${key}|${maskId}`, src, mask, p, tau, maxEdge) : null;
  }

  /** Optical-flow in-between frame (see render/morph.js). */
  morph(/** @type {string} */ a, /** @type {string} */ b, /** @type {number} */ t, /** @type {number} */ maxEdge) {
    return this.morpher.frame(a, b, t, maxEdge);
  }

  /**
   * Parallax layers for a scene, or undefined while they're being built.
   * Building starts lazily on first request; a 'change' event fires when ready.
   * @param {import('../core/model.js').Scene} scene
   */
  layers(scene) {
    const cached = this.layerCache.get(layersKey(scene));
    if (cached) return cached;
    this.ensureLayers(scene);
    return undefined;
  }

  /** @param {import('../core/model.js').Scene} scene */
  ensureLayers(scene) {
    const key = layersKey(scene);
    if (this.layerCache.has(key)) return Promise.resolve();
    const running = this.layerJobs.get(key);
    if (running) return running;
    const img = scene.assetId ? this.bitmap(scene.assetId) : undefined;
    const depth = scene.parallax?.depthId ? this.bitmap(scene.parallax.depthId) : undefined;
    if (!img || !depth) return Promise.resolve();
    const job = buildParallaxLayers(img, depth)
      .then((layers) => { this.layerCache.set(key, layers); this.dispatchEvent(new Event('change')); })
      .catch((e) => console.warn('[fframes] parallax layers failed', e))
      .finally(() => this.layerJobs.delete(key));
    this.layerJobs.set(key, job);
    return job;
  }

  /** @param {string} id */
  bitmap(id) { return this.map.get(id)?.bitmap; }
  /** @param {string} id */
  get(id) { return this.map.get(id); }
  has(id) { return this.map.has(id); }
  ids() { return [...this.map.keys()]; }

  /**
   * Decode + register an image. Returns the asset id.
   * @param {Blob} blob @param {string} [name] @param {string} [id]
   */
  async add(blob, name = 'image', id = uid('a')) {
    const { bitmap, resized } = await decodeImage(blob);
    // Store a portable copy if we shrank it, or if the original format may not
    // decode everywhere (HEIC, TIFF…): exports, the SVG path and saved
    // projects then work in any browser.
    if (resized || !/^image\/(jpeg|png|webp|gif)$/.test(blob.type)) {
      blob = await bitmapToBlob(bitmap, blob.type === 'image/png' ? 'image/png' : 'image/jpeg');
    }
    const asset = { id, name, blob, bitmap, thumbUrl: URL.createObjectURL(blob) };
    this.map.set(id, asset);
    this.dispatchEvent(new Event('change'));
    return id;
  }

  /** @param {string} id */
  async dataUrl(id) {
    const a = this.map.get(id);
    if (!a) return '';
    if (!a.dataUrl) a.dataUrl = await blobToDataUrl(a.blob);
    return a.dataUrl;
  }

  /** Drop assets no scene references any more. @param {Set<string>} keep */
  gc(keep) {
    for (const [id, a] of this.map) {
      if (keep.has(id)) continue;
      a.bitmap.close();
      URL.revokeObjectURL(a.thumbUrl);
      this.map.delete(id);
    }
    for (const [key, layers] of this.layerCache) {
      const [img, depth] = key.split('|');
      if (keep.has(img) && keep.has(depth)) continue;
      layers.forEach((l) => l.bitmap.close());
      this.layerCache.delete(key);
    }
  }

  clear() { this.gc(new Set()); }
}

/**
 * Decode any image the browser can show, robustly:
 *  - via an <img> element first: honours EXIF orientation (phone photos
 *    aren't sideways) and decodes HEIC where the browser supports it;
 *  - downscales while drawing, so a 48-megapixel photo never needs a
 *    full-size bitmap (which can exhaust a phone's memory);
 *  - falls back to createImageBitmap where <img> isn't available (workers).
 * @param {Blob} blob @returns {Promise<{bitmap: ImageBitmap, resized: boolean}>}
 */
export async function decodeImage(blob) {
  if (typeof Image !== 'undefined') {
    const url = URL.createObjectURL(blob);
    try {
      const img = new Image();
      img.decoding = 'async';
      img.src = url;
      await img.decode();
      const W = img.naturalWidth, H = img.naturalHeight;
      if (!W || !H) throw new Error('empty image');
      const k = Math.min(1, MAX_EDGE / Math.max(W, H));
      const w = Math.max(1, Math.round(W * k)), h = Math.max(1, Math.round(H * k));
      const c = new OffscreenCanvas(w, h);
      const ctx = /** @type {OffscreenCanvasRenderingContext2D} */ (c.getContext('2d'));
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, w, h);
      return { bitmap: await createImageBitmap(c), resized: k < 1 };
    } catch (e) {
      // fall through to createImageBitmap, which some formats only decode there
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  let bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
  const k = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
  if (k < 1) {
    const r = await createImageBitmap(bitmap, { resizeWidth: Math.round(bitmap.width * k), resizeHeight: Math.round(bitmap.height * k), resizeQuality: 'high' });
    bitmap.close();
    bitmap = r;
  }
  return { bitmap, resized: k < 1 };
}

/**
 * Could this file be an image? Be generous: phone pickers and in-app browsers
 * often report an empty type or "application/octet-stream" (no extension),
 * so anything not clearly another kind of file is worth a decode attempt —
 * a failed decode is reported to the user, never silently dropped.
 * @param {File} f
 */
export const looksLikeImage = (f) => {
  if (f.type.startsWith('image/')) return true;
  if (/\.(jpe?g|png|webp|gif|heic|heif|avif|bmp|tiff?)$/i.test(f.name)) return true;
  return !f.type || f.type === 'application/octet-stream';
};

/** @param {Blob} blob @returns {Promise<string>} */
export function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(/** @type {string} */ (r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

/** @param {string} url */
export async function dataUrlToBlob(url) {
  return (await fetch(url)).blob();
}

/** @param {ImageBitmap} bitmap @param {string} type */
async function bitmapToBlob(bitmap, type) {
  const c = new OffscreenCanvas(bitmap.width, bitmap.height);
  /** @type {OffscreenCanvasRenderingContext2D} */ (c.getContext('2d')).drawImage(bitmap, 0, 0);
  return c.convertToBlob({ type, quality: 0.92 });
}
