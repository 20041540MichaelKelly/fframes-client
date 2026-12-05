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
    let bitmap = await createImageBitmap(blob);
    const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
    if (scale < 1) {
      const w = Math.round(bitmap.width * scale), h = Math.round(bitmap.height * scale);
      const resized = await createImageBitmap(bitmap, { resizeWidth: w, resizeHeight: h, resizeQuality: 'high' });
      bitmap.close();
      bitmap = resized;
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
