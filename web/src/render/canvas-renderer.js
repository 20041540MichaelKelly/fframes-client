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
import { motion, captionAlpha, textEntrance } from '../core/timeline.js';
import { wrapText, metrics, font } from '../core/layout.js';

/** @typedef {import('../core/model.js').Project} Project */
/** @typedef {import('../core/timeline.js').Layer} Layer */
/** @typedef {import('../core/timeline.js').FrameDescription} FrameDescription */
/** @typedef {CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D} Ctx */
/** @typedef {(assetId: string) => (ImageBitmap | HTMLImageElement | null | undefined)} BitmapLookup */

/**
 * Draw one frame.
 * @param {Ctx} ctx @param {Project} project @param {FrameDescription} frame @param {BitmapLookup} getBitmap
 */
export function renderFrame(ctx, project, frame, getBitmap) {
  const { width: w, height: h } = project;
  const m = metrics(project);
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, w, h);

  if (!frame.layers.length) {
    drawEmpty(ctx, project, m);
    ctx.restore();
    return;
  }

  for (const layer of frame.layers) drawLayer(ctx, project, layer, getBitmap, m);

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

/** @param {Ctx} ctx @param {Project} project @param {Layer} layer @param {BitmapLookup} getBitmap @param {ReturnType<typeof metrics>} m */
function drawLayer(ctx, project, layer, getBitmap, m) {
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
  const mo = motion(scene.animation, layer.progress);
  const s = mo.scale * layer.scaleMul;
  ctx.save();
  ctx.translate(w / 2 + mo.tx * w, h / 2 + mo.ty * h);
  ctx.scale(s, s);
  ctx.translate(-w / 2, -h / 2);
  if (scene.type === 'text') drawTextBackground(ctx, project, layer);
  else drawCover(ctx, scene.assetId ? getBitmap(scene.assetId) : null, w, h, m, project);
  ctx.restore();

  if (scene.type === 'text') drawHeadline(ctx, project, layer, m);
  if (scene.caption) drawCaption(ctx, project, layer, m);
  ctx.restore();
}

/** object-fit: cover */
function drawCover(ctx, img, w, h, m, project) {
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
  const r = Math.max(w / img.width, h / img.height);
  const dw = img.width * r, dh = img.height * r;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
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
