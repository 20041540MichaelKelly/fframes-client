// @ts-check
/**
 * Canvas2D backend — the default for preview and export.
 *
 * Works on both HTMLCanvasElement and OffscreenCanvas, so the exact same code
 * draws the live preview on the main thread and the export frames inside the
 * encoder worker. Images are pre-decoded ImageBitmaps, so a frame costs a few
 * drawImage calls instead of re-decoding a data URI (which is what the SVG
 * path has to do).
 */
import { motion, captionAlpha, textEntrance, sequenceFrame, parallaxLayer, resolveFrame } from '../core/timeline.js';
import { wrapText, metrics, font } from '../core/layout.js';

/** @typedef {import('../core/model.js').Project} Project */
/** @typedef {import('../core/timeline.js').Layer} Layer */
/** @typedef {import('../core/timeline.js').FrameDescription} FrameDescription */
/** @typedef {CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D} Ctx */
/** @typedef {ImageBitmap | HTMLImageElement} Drawable */
/**
 * What the renderer needs from the asset layer. Implemented by AssetStore on
 * the main thread and by a plain object inside the export worker.
 * @typedef {Object} RenderAssets
 * @property {(assetId: string) => (Drawable | null | undefined)} bitmap
 * @property {(scene: import('../core/model.js').Scene) => (import('./parallax.js').ParallaxLayer[] | undefined)} [layers]
 * @property {(idA: string, idB: string, t: number, maxEdge?: number) => (OffscreenCanvas | null)} [morph]  optical-flow in-between
 * @property {(key: string, src: ImageBitmap | OffscreenCanvas, maskId: string, p: {angle: number, speed: number, loop: number}, tau: number, maxEdge?: number) => (OffscreenCanvas | null)} [living]  looping Eulerian motion
 */

/**
 * Draw one frame.
 * @param {Ctx} ctx @param {Project} project @param {FrameDescription} frame @param {RenderAssets} assets
 * @param {number} [scale]  device pixels per project pixel (preview renders below full size)
 */
export function renderFrame(ctx, project, frame, assets, scale = 1) {
  const { width: w, height: h } = project;
  const m = metrics(project);
  ctx.save();
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, w, h);

  if (!frame.layers.length) {
    drawEmpty(ctx, project, m);
    ctx.restore();
    return;
  }

  for (const layer of frame.layers) drawLayer(ctx, project, layer, assets, m);

  ctx.globalAlpha = 1;
  if (project.title) {
    ctx.font = font(m.title, project.font, 700);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.shadowColor = 'rgba(0,0,0,0.55)';
    ctx.shadowBlur = m.title * 0.5;
    ctx.fillStyle = '#fff';
    ctx.fillText(project.title, m.pad, m.pad);
    ctx.shadowBlur = 0;
    ctx.shadowColor = 'transparent';
  }
  if (project.progressBar && frame.total > 0) {
    ctx.fillStyle = 'rgba(255,255,255,0.18)';
    ctx.fillRect(0, h - m.bar, w, m.bar);
    ctx.fillStyle = project.accent;
    ctx.fillRect(0, h - m.bar, (w * frame.t) / frame.total, m.bar);
  }
  ctx.restore();
}

/** @param {Ctx} ctx @param {Project} project @param {Layer} layer @param {RenderAssets} assets @param {ReturnType<typeof metrics>} m */
function drawLayer(ctx, project, layer, assets, m) {
  const { width: w, height: h } = project;
  const { scene } = layer;
  if (layer.alpha <= 0 || layer.clip <= 0) return;

  ctx.save();
  ctx.globalAlpha = layer.alpha;
  if (layer.clip < 1) {
    ctx.beginPath();
    ctx.rect(0, 0, w * layer.clip, h);
    ctx.clip();
  }
  ctx.translate(layer.dx * w, layer.dy * h);

  // Camera motion applies to the background only; captions stay steady.
  const mo = motion(scene.animation, layer.progress, project.easing, scene.focus);
  const camera = (/** @type {{scale: number, tx: number, ty: number}} */ c) => {
    const s = c.scale * layer.scaleMul;
    ctx.translate(w / 2 + c.tx * w, h / 2 + c.ty * h);
    ctx.scale(s, s);
    ctx.translate(-w / 2, -h / 2);
  };

  const plx = scene.type === 'image' && scene.parallax?.enabled ? assets.layers?.(scene) : undefined;
  const lv = scene.type === 'image' && scene.living?.enabled && scene.living.maskId && assets.living ? scene.living : null;
  const k = ctx.getTransform().a; // device px per project px → work resolution for per-pixel effects
  if (plx?.length) {
    // 2.5D: each depth slice gets its own camera; near slices travel further.
    plx.forEach((L, idx) => {
      ctx.save();
      camera(parallaxLayer(mo, L.depth, scene.parallax?.strength ?? 1));
      // Living motion animates the farthest (fully opaque) layer: sky, sea, mist.
      const animated = lv && idx === 0
        ? /** @type {NonNullable<RenderAssets['living']>} */ (assets.living)(`${scene.assetId}:L0`, L.bitmap, /** @type {string} */ (lv.maskId), lv, layer.local, Math.max(w, h) * k)
        : null;
      // The animated frame may be lower-res than the layer: draw it at the layer's size.
      drawCover(ctx, animated ?? L.bitmap, w, h, m, project, { ...L, bw: L.bitmap.width, bh: L.bitmap.height });
      ctx.restore();
    });
  } else if (lv && scene.assetId && assets.bitmap(scene.assetId)) {
    ctx.save();
    camera(mo);
    const src = /** @type {ImageBitmap} */ (assets.bitmap(scene.assetId));
    const f = /** @type {NonNullable<RenderAssets['living']>} */ (assets.living)(scene.assetId, src, /** @type {string} */ (lv.maskId), lv, layer.local, Math.max(w, h) * k);
    drawCover(ctx, f ?? src, w, h, m, project);
    ctx.restore();
  } else {
    ctx.save();
    camera(mo);
    if (scene.type === 'text') drawTextBackground(ctx, project, layer);
    else if (scene.type === 'sequence') drawSequence(ctx, scene, layer.local, assets, w, h, m, project);
    else drawCover(ctx, scene.assetId ? assets.bitmap(scene.assetId) : null, w, h, m, project);
    ctx.restore();
  }

  if (scene.type === 'text') drawHeadline(ctx, project, layer, m);
  if (scene.caption) drawCaption(ctx, project, layer, m);
  ctx.restore();
}

/** Image sequence: current frame, with the next one crossfaded on top. */
function drawSequence(ctx, scene, local, assets, w, h, m, project) {
  const frames = scene.frames ?? [];
  if (!frames.length) return drawCover(ctx, null, w, h, m, project);
  const { i, next, mix } = sequenceFrame(scene, local);
  if (scene.interp === 'morph' && assets.morph) {
    // Every frame goes through the morpher (even key frames), so sharpness never flickers.
    // Morph only as many pixels as will be seen: device scale × frame size.
    const k = ctx.getTransform().a;
    const f = assets.morph(frames[i], frames[next], next === i ? 0 : mix, Math.max(w, h) * k);
    if (f) return drawCover(ctx, f, w, h, m, project);
  }
  drawCover(ctx, assets.bitmap(frames[i]), w, h, m, project);
  if (mix > 0 && next !== i) {
    const base = ctx.globalAlpha;
    ctx.globalAlpha = base * mix;
    drawCover(ctx, assets.bitmap(frames[next]), w, h, m, project);
    ctx.globalAlpha = base;
  }
}

/**
 * object-fit: cover. `crop` places a cropped bitmap (parallax layer) inside
 * the full image it was cut from, so transparent margins are never drawn.
 * @param {{x: number, y: number, fullW: number, fullH: number, bw?: number, bh?: number}} [crop]
 *   bw/bh: the crop's size in full-image pixels when `img` is a resampled
 *   stand-in (e.g. a living-motion frame rendered below layer resolution).
 */
function drawCover(ctx, img, w, h, m, project, crop) {
  if (!img || !img.width) {
    ctx.fillStyle = '#1b1b22';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#666';
    ctx.font = font(m.sub, project.font, 500);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('missing image', w / 2, h / 2);
    return;
  }
  const fw = crop?.fullW ?? img.width, fh = crop?.fullH ?? img.height;
  const r = Math.max(w / fw, h / fh);
  const ox = (w - fw * r) / 2, oy = (h - fh * r) / 2;
  ctx.imageSmoothingEnabled = true;
  // 'high' (mipmapped) only pays off when shrinking a lot; bilinear is
  // visually identical when upscaling and several times cheaper on CPU.
  ctx.imageSmoothingQuality = r < 0.6 ? 'high' : 'low';
  const iw = crop?.bw ?? img.width, ih = crop?.bh ?? img.height;
  ctx.drawImage(img, ox + (crop?.x ?? 0) * r, oy + (crop?.y ?? 0) * r, iw * r, ih * r);
}

/** @param {Ctx} ctx @param {Project} project @param {Layer} layer */
function drawTextBackground(ctx, project, layer) {
  const { width: w, height: h } = project;
  const s = layer.scene;
  const g = ctx.createLinearGradient(0, 0, w, h);
  g.addColorStop(0, s.bg1 || '#111');
  g.addColorStop(1, s.bg2 || '#333');
  ctx.fillStyle = g;
  ctx.fillRect(-w * 0.1, -h * 0.1, w * 1.2, h * 1.2);
  // Soft light blob that drifts with progress — gives flat cards some depth.
  const bx = w * (0.25 + 0.5 * layer.progress), by = h * 0.3;
  const rg = ctx.createRadialGradient(bx, by, 0, bx, by, Math.max(w, h) * 0.6);
  rg.addColorStop(0, 'rgba(255,255,255,0.16)');
  rg.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = rg;
  ctx.fillRect(-w * 0.1, -h * 0.1, w * 1.2, h * 1.2);
}

/** @param {Ctx} ctx @param {Project} project @param {Layer} layer @param {ReturnType<typeof metrics>} m */
function drawHeadline(ctx, project, layer, m) {
  const { width: w, height: h } = project;
  const s = layer.scene;
  const e = textEntrance(layer);
  const maxW = w - m.pad * 3;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';

  ctx.font = font(m.headline, project.font, 800);
  const head = wrapText(s.text || '', maxW, (t) => ctx.measureText(t).width);
  ctx.font = font(m.sub, project.font, 500);
  const sub = s.subtext ? wrapText(s.subtext, maxW, (t) => ctx.measureText(t).width) : [];

  const lhH = m.headline * 1.12, lhS = m.sub * 1.35;
  const blockH = head.length * lhH + (sub.length ? m.sub * 0.8 + sub.length * lhS : 0);
  let y = h / 2 - blockH / 2 + m.headline * 0.85 + (1 - e) * m.headline * 0.6;

  const base = ctx.globalAlpha;
  ctx.globalAlpha = base * e;
  // Accent bar grows in above the headline.
  ctx.fillStyle = s.color || '#fff';
  const barW = m.headline * 1.4 * e;
  ctx.fillRect(w / 2 - barW / 2, y - m.headline * 1.25, barW, Math.max(3, m.bar));

  ctx.fillStyle = s.color || '#fff';
  ctx.font = font(m.headline, project.font, 800);
  for (const line of head) { ctx.fillText(line, w / 2, y); y += lhH; }
  if (sub.length) {
    y += m.sub * 0.5;
    ctx.globalAlpha = base * e * 0.82;
    ctx.font = font(m.sub, project.font, 500);
    for (const line of sub) { ctx.fillText(line, w / 2, y); y += lhS; }
  }
  ctx.globalAlpha = base;
}

/** @param {Ctx} ctx @param {Project} project @param {Layer} layer @param {ReturnType<typeof metrics>} m */
function drawCaption(ctx, project, layer, m) {
  const a = captionAlpha(layer);
  if (a <= 0) return;
  const { width: w, height: h } = project;
  const pos = layer.scene.captionPos;
  ctx.font = font(m.caption, project.font, 650);
  const padX = m.caption * 0.7, padY = m.caption * 0.45, lh = m.caption * 1.25;
  const lines = wrapText(layer.scene.caption, w - m.pad * 2 - padX * 2, (t) => ctx.measureText(t).width);
  const textW = Math.max(...lines.map((l) => ctx.measureText(l).width));
  const boxW = textW + padX * 2, boxH = lines.length * lh + padY * 2;
  const x = (w - boxW) / 2;
  const lift = (1 - a) * m.caption * 0.4;
  const y = (pos === 'top' ? m.pad * 2.2 : pos === 'center' ? (h - boxH) / 2 : h - m.pad * 2.2 - boxH) + lift;

  const base = ctx.globalAlpha;
  ctx.globalAlpha = base * a;
  ctx.fillStyle = 'rgba(8,8,12,0.62)';
  roundRect(ctx, x, y, boxW, boxH, m.radius);
  ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  lines.forEach((line, i) => ctx.fillText(line, w / 2, y + padY + lh * (i + 0.5)));
  ctx.globalAlpha = base;
}

function drawEmpty(ctx, project, m) {
  const { width: w, height: h } = project;
  const g = ctx.createLinearGradient(0, 0, w, h);
  g.addColorStop(0, '#111118');
  g.addColorStop(1, '#1d1a33');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = 'rgba(255,255,255,0.55)';
  ctx.font = font(m.sub, project.font, 600);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('Drop images here or load the sample', w / 2, h / 2);
}

/** Path helper (ctx.roundRect isn't on every OffscreenCanvas yet). */
export function roundRect(ctx, x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/**
 * Render time t with motion blur: average `samples` sub-frames spread over a
 * 180° shutter (half the frame interval), like a film camera. Fast pans get
 * a natural smear instead of strobing. samples ≤ 1 renders a single frame.
 * @param {Ctx} ctx target @param {Ctx | null} scratch same size as target
 * @param {Project} project @param {number} t @param {RenderAssets} assets
 * @param {number} [samples] @param {number} [scale]
 */
export function renderTime(ctx, scratch, project, t, assets, samples = 1, scale = 1) {
  if (samples <= 1 || !scratch) {
    renderFrame(ctx, project, resolveFrame(project, t), assets, scale);
    return;
  }
  const shutter = 0.5 / project.fps;
  for (let j = 0; j < samples; j++) {
    const tj = t + ((j + 0.5) / samples - 0.5) * shutter;
    renderFrame(scratch, project, resolveFrame(project, tj), assets, scale);
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1 / (j + 1); // running average
    ctx.drawImage(scratch.canvas, 0, 0);
    ctx.restore();
  }
}
