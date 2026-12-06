// @ts-check
/**
 * Paint where a still image should move ("living motion"). Shows the image
 * with the mask as a tinted overlay; drag to paint or erase. The mask is a
 * grayscale bitmap in image coordinates, saved as an asset on pointer-up.
 */
import { h } from './dom.js';

/**
 * @param {{ image: ImageBitmap, mask: ImageBitmap | undefined, onCommit: (blob: Blob) => void }} o
 */
export function createMaskEditor({ image, mask, onCommit }) {
  const W = 268;
  const H = Math.round((W * image.height) / image.width);
  const k = Math.min(1, 512 / Math.max(image.width, image.height));
  const mw = Math.max(1, Math.round(image.width * k)), mh = Math.max(1, Math.round(image.height * k));

  const maskCanvas = new OffscreenCanvas(mw, mh);
  const mctx = /** @type {OffscreenCanvasRenderingContext2D} */ (maskCanvas.getContext('2d', { willReadFrequently: true }));
  mctx.fillStyle = '#000';
  mctx.fillRect(0, 0, mw, mh);
  if (mask) mctx.drawImage(mask, 0, 0, mw, mh);

  const view = /** @type {HTMLCanvasElement} */ (h('canvas.mask-view', { width: W, height: H, title: 'Drag to paint where the image moves' }));
  const vctx = /** @type {CanvasRenderingContext2D} */ (view.getContext('2d'));
  const tint = new OffscreenCanvas(mw, mh);
  const tctx = /** @type {OffscreenCanvasRenderingContext2D} */ (tint.getContext('2d'));

  let brush = 0.06, erase = false;
  const size = /** @type {HTMLInputElement} */ (h('input', { type: 'range', min: '0.02', max: '0.2', step: '0.01', value: String(brush), title: 'Brush size' }));
  size.oninput = () => { brush = +size.value; };
  const modeBtn = h('button.sm', { type: 'button' }, 'Paint');
  modeBtn.onclick = () => { erase = !erase; modeBtn.textContent = erase ? 'Erase' : 'Paint'; };

  function redraw() {
    vctx.drawImage(image, 0, 0, W, H);
    // Mask → red tint (alpha from mask luminance).
    const src = mctx.getImageData(0, 0, mw, mh);
    const out = tctx.createImageData(mw, mh);
    for (let i = 0; i < mw * mh; i++) {
      out.data[i * 4] = 124; out.data[i * 4 + 1] = 92; out.data[i * 4 + 2] = 255;
      out.data[i * 4 + 3] = src.data[i * 4] * 0.55;
    }
    tctx.putImageData(out, 0, 0);
    vctx.drawImage(tint, 0, 0, W, H);
  }

  let down = false;
  /** @param {PointerEvent} e */
  function paint(e) {
    const r = view.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * mw, y = ((e.clientY - r.top) / r.height) * mh;
    const rad = brush * Math.max(mw, mh);
    const g = mctx.createRadialGradient(x, y, 0, x, y, rad);
    const c = erase ? '0,0,0' : '255,255,255';
    g.addColorStop(0, `rgba(${c},0.9)`);
    g.addColorStop(1, `rgba(${c},0)`);
    mctx.fillStyle = g;
    mctx.fillRect(x - rad, y - rad, rad * 2, rad * 2);
    redraw();
  }
  view.addEventListener('pointerdown', (e) => { down = true; view.setPointerCapture(e.pointerId); paint(e); });
  view.addEventListener('pointermove', (e) => { if (down) paint(e); });
  const commit = async () => onCommit(await maskCanvas.convertToBlob({ type: 'image/png' }));
  view.addEventListener('pointerup', () => { if (!down) return; down = false; commit(); });

  const fill = (/** @type {string} */ col) => () => { mctx.fillStyle = col; mctx.fillRect(0, 0, mw, mh); redraw(); commit(); };
  redraw();
  return h('div.mask-editor', null, view,
    h('div.btn-row', null, modeBtn, h('label.hint', null, 'Brush ', size),
      h('button.sm', { type: 'button', onclick: fill('#000') }, 'Clear'),
      h('button.sm', { type: 'button', onclick: fill('#fff') }, 'All')));
}
