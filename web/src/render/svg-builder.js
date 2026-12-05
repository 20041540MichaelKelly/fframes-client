// @ts-check
/**
 * SVG backend — the fframes-style "template → SVG" path.
 *
 * Produces a self-contained SVG string for a frame. The same string can be
 * rasterized by the browser (svg-raster backend), by the Rust/WASM crate
 * (resvg), or by a server — that portability is the point of keeping it.
 * Pure: image data URIs and text measurement are injected.
 */
import { motion, captionAlpha, textEntrance, sequenceFrame } from '../core/timeline.js';
import { wrapText, metrics } from '../core/layout.js';

/** @typedef {import('../core/model.js').Project} Project */
/** @typedef {import('../core/timeline.js').Layer} Layer */
/** @typedef {import('../core/timeline.js').FrameDescription} FrameDescription */
/** @typedef {(text: string, px: number, weight: number) => number} SvgMeasure */

export const escapeXml = (/** @type {string} */ s) =>
  String(s).replace(/[<>&'"]/g, (c) => /** @type {Record<string,string>} */ ({
    '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;',
  })[c]);

/** Fallback measure: ~0.55em per glyph. Good enough for tests and headless servers. */
export const approxMeasure = (/** @type {string} */ t, /** @type {number} */ px) => t.length * px * 0.55;

const n = (/** @type {number} */ v) => +v.toFixed(3);

/**
 * @param {Project} project
 * @param {FrameDescription} frame
 * @param {{ imageHref: (assetId: string) => string | undefined, measure?: SvgMeasure }} deps
 */
export function buildSvg(project, frame, { imageHref, measure = approxMeasure }) {
  const { width: w, height: h } = project;
  const m = metrics(project);
  const ff = escapeXml(project.font);
  const defs = [];
  const body = [];

  for (const layer of frame.layers) {
    const L = layer.index;
    const s = layer.scene;
    if (layer.alpha <= 0 || layer.clip <= 0) continue;
    const mo = motion(s.animation, layer.progress, project.easing, s.focus);
    const sc = mo.scale * layer.scaleMul;
    const cam = `translate(${n(w / 2 + mo.tx * w)} ${n(h / 2 + mo.ty * h)}) scale(${n(sc)}) translate(${-w / 2} ${-h / 2})`;
    let clipAttr = '';
    if (layer.clip < 1) {
      defs.push(`<clipPath id="c${L}"><rect width="${n(w * layer.clip)}" height="${h}"/></clipPath>`);
      clipAttr = ` clip-path="url(#c${L})"`;
    }
    const parts = [];
    if (s.type === 'text') {
      defs.push(
        `<linearGradient id="g${L}" x1="0" y1="0" x2="${w}" y2="${h}" gradientUnits="userSpaceOnUse">` +
        `<stop offset="0" stop-color="${escapeXml(s.bg1 || '#111')}"/><stop offset="1" stop-color="${escapeXml(s.bg2 || '#333')}"/></linearGradient>`,
      );
      parts.push(`<g transform="${cam}"><rect x="${-w * 0.1}" y="${-h * 0.1}" width="${w * 1.2}" height="${h * 1.2}" fill="url(#g${L})"/></g>`);
      parts.push(headline(project, layer, m, ff, measure));
    } else if (s.type === 'sequence') {
      const frames = s.frames ?? [];
      const { i, next, mix } = sequenceFrame(s, layer.local);
      const img = (/** @type {string|undefined} */ id, op = 1) => {
        const href = id ? imageHref(id) : undefined;
        return href ? `<image href="${escapeXml(href)}" width="${w}" height="${h}" preserveAspectRatio="xMidYMid slice"${op < 1 ? ` opacity="${n(op)}"` : ''}/>` : '';
      };
      parts.push(`<g transform="${cam}">${img(frames[i])}${mix > 0 && next !== i ? img(frames[next], mix) : ''}</g>`);
    } else {
      // Parallax layers are a Canvas2D feature; SVG renders the flat image.
      const href = s.assetId ? imageHref(s.assetId) : undefined;
      parts.push(href
        ? `<g transform="${cam}"><image href="${escapeXml(href)}" width="${w}" height="${h}" preserveAspectRatio="xMidYMid slice"/></g>`
        : `<rect width="${w}" height="${h}" fill="#1b1b22"/>`);
    }
    if (s.caption) parts.push(caption(project, layer, m, ff, measure));
    body.push(
      `<g opacity="${n(layer.alpha)}"${clipAttr}><g transform="translate(${n(layer.dx * w)} ${n(layer.dy * h)})">${parts.join('')}</g></g>`,
    );
  }

  if (project.title) {
    body.push(`<text x="${m.pad}" y="${m.pad + m.title * 0.85}" fill="#fff" font-family="${ff}" font-weight="700" font-size="${m.title}">${escapeXml(project.title)}</text>`);
  }
  if (project.progressBar && frame.total > 0) {
    body.push(`<rect y="${h - m.bar}" width="${w}" height="${m.bar}" fill="#fff" fill-opacity="0.18"/>`);
    body.push(`<rect y="${h - m.bar}" width="${n((w * frame.t) / frame.total)}" height="${m.bar}" fill="${escapeXml(project.accent)}"/>`);
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
    `<defs>${defs.join('')}</defs><rect width="${w}" height="${h}" fill="#000"/>${body.join('')}</svg>`;
}

function headline(project, layer, m, ff, measure) {
  const { width: w, height: h } = project;
  const s = layer.scene;
  const e = textEntrance(layer);
  const maxW = w - m.pad * 3;
  const head = wrapText(s.text || '', maxW, (t) => measure(t, m.headline, 800));
  const sub = s.subtext ? wrapText(s.subtext, maxW, (t) => measure(t, m.sub, 500)) : [];
  const lhH = m.headline * 1.12, lhS = m.sub * 1.35;
  const blockH = head.length * lhH + (sub.length ? m.sub * 0.8 + sub.length * lhS : 0);
  let y = h / 2 - blockH / 2 + m.headline * 0.85 + (1 - e) * m.headline * 0.6;
  const color = escapeXml(s.color || '#fff');
  const barW = m.headline * 1.4 * e;
  const out = [`<g opacity="${n(e)}">`,
    `<rect x="${n(w / 2 - barW / 2)}" y="${n(y - m.headline * 1.25)}" width="${n(barW)}" height="${Math.max(3, m.bar)}" fill="${color}"/>`];
  for (const line of head) {
    out.push(`<text x="${w / 2}" y="${n(y)}" text-anchor="middle" fill="${color}" font-family="${ff}" font-weight="800" font-size="${m.headline}">${escapeXml(line)}</text>`);
    y += lhH;
  }
  if (sub.length) y += m.sub * 0.5;
  for (const line of sub) {
    out.push(`<text x="${w / 2}" y="${n(y)}" text-anchor="middle" fill="${color}" fill-opacity="0.82" font-family="${ff}" font-weight="500" font-size="${m.sub}">${escapeXml(line)}</text>`);
    y += lhS;
  }
  out.push('</g>');
  return out.join('');
}

function caption(project, layer, m, ff, measure) {
  const a = captionAlpha(layer);
  if (a <= 0) return '';
  const { width: w, height: h } = project;
  const padX = m.caption * 0.7, padY = m.caption * 0.45, lh = m.caption * 1.25;
  const meas = (/** @type {string} */ t) => measure(t, m.caption, 650);
  const lines = wrapText(layer.scene.caption, w - m.pad * 2 - padX * 2, meas);
  const boxW = Math.max(...lines.map(meas)) + padX * 2, boxH = lines.length * lh + padY * 2;
  const pos = layer.scene.captionPos;
  const y = (pos === 'top' ? m.pad * 2.2 : pos === 'center' ? (h - boxH) / 2 : h - m.pad * 2.2 - boxH) + (1 - a) * m.caption * 0.4;
  const x = (w - boxW) / 2;
  const texts = lines.map((line, i) =>
    `<text x="${w / 2}" y="${n(y + padY + lh * (i + 0.5))}" dominant-baseline="central" text-anchor="middle" fill="#fff" font-family="${ff}" font-weight="650" font-size="${m.caption}">${escapeXml(line)}</text>`);
  return `<g opacity="${n(a)}"><rect x="${n(x)}" y="${n(y)}" width="${n(boxW)}" height="${n(boxH)}" rx="${m.radius}" fill="#08080c" fill-opacity="0.62"/>${texts.join('')}</g>`;
}
