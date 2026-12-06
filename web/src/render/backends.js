// @ts-check
/**
 * Preview rasterizer backends behind one interface.
 *
 *   canvas — Canvas2D with pre-decoded bitmaps (default; also used for export)
 *   svg    — fframes-style SVG string rasterized by the browser
 *   wasm   — the same SVG string rasterized by resvg compiled to WASM (+simd128)
 *
 * svg and wasm exist to prove the template is portable: the identical SVG can
 * be rendered on a server or at the edge for offloaded exports.
 */
import { renderFrame } from './canvas-renderer.js';
import { buildSvg } from './svg-builder.js';
import { resolveFrame } from '../core/timeline.js';

/** @typedef {import('../core/model.js').Project} Project */
/** @typedef {import('../io/assets.js').AssetStore} AssetStore */

/**
 * @typedef {Object} Backend
 * @property {'canvas'|'svg'|'wasm'} id
 * @property {string} label
 * @property {(ctx: CanvasRenderingContext2D, project: Project, t: number) => Promise<void>} draw
 *   Draws to the whole canvas, whatever its pixel size (preview may be below project size).
 */

/** @param {AssetStore} assets @returns {Backend} */
export function canvasBackend(assets) {
  return {
    id: 'canvas', label: 'Canvas2D',
    async draw(ctx, project, t) {
      renderFrame(ctx, project, resolveFrame(project, t), assets, ctx.canvas.width / project.width);
    },
  };
}

/** Text measurement for SVG layout that matches what the browser will draw. */
function canvasMeasure(family) {
  const c = new OffscreenCanvas(1, 1).getContext('2d');
  return (/** @type {string} */ text, /** @type {number} */ px, /** @type {number} */ weight) => {
    if (!c) return text.length * px * 0.55;
    c.font = `${weight} ${px}px ${family}`;
    return c.measureText(text).width;
  };
}

/** @param {AssetStore} assets @param {Project} project @param {number} t */
async function svgFor(assets, project, t) {
  const frame = resolveFrame(project, t);
  const ids = frame.layers.flatMap((l) => [l.scene.assetId, ...(l.scene.frames ?? [])]).filter((x) => !!x);
  /** @type {Record<string, string>} */
  const hrefs = {};
  for (const id of ids) hrefs[/** @type {string} */ (id)] = await assets.dataUrl(/** @type {string} */ (id));
  return buildSvg(project, frame, { imageHref: (id) => hrefs[id], measure: canvasMeasure(project.font) });
}

/** @param {AssetStore} assets @returns {Backend} */
export function svgBackend(assets) {
  return {
    id: 'svg', label: 'SVG (browser raster)',
    async draw(ctx, project, t) {
      const svg = await svgFor(assets, project, t);
      const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
      try {
        const img = new Image();
        img.src = url;
        await img.decode();
        ctx.drawImage(img, 0, 0, ctx.canvas.width, ctx.canvas.height);
      } finally {
        URL.revokeObjectURL(url);
      }
    },
  };
}

/**
 * Loads the wasm-pack output from ./wasm/ if it has been built.
 * @param {AssetStore} assets @returns {Promise<Backend | null>}
 */
export async function wasmBackend(assets) {
  /** @type {any} */ let mod;
  try {
    const path = '../wasm/fframes_wasm.js';
    mod = await import(/* @vite-ignore */ path);
    await mod.default();
  } catch {
    return null; // not built — `npm run wasm` to enable
  }
  return {
    id: 'wasm', label: 'resvg (WASM SIMD)',
    async draw(ctx, project, t) {
      const svg = await svgFor(assets, project, t);
      const rgba = mod.render_frame(JSON.stringify({ svg, width: project.width, height: project.height }));
      const px = new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.byteLength);
      const bmp = await createImageBitmap(new ImageData(px, project.width, project.height));
      ctx.drawImage(bmp, 0, 0, ctx.canvas.width, ctx.canvas.height);
      bmp.close();
    },
  };
}
