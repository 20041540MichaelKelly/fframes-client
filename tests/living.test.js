import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eulerLoop, skyMaskFromDepth } from '../web/src/render/living.js';
import { motion, parallaxLayer } from '../web/src/core/timeline.js';
import { focusFromDepth } from '../web/src/io/depth.js';

const ramp = (w, h) => { const a = new Uint8ClampedArray(w * h * 4); for (let i = 0; i < w * h; i++) a.set([(i % w) * 8, 50, 200, 255], i * 4); return a; };

test('Eulerian loop is seamless: τ=0 and τ=L both reproduce the still', () => {
  const w = 24, h = 4, src = ramp(w, h), mask = new Float32Array(w * h).fill(1);
  const a = eulerLoop(src, mask, 3, 0, 0, 2, w, h, new Uint8ClampedArray(w * h * 4));
  const b = eulerLoop(src, mask, 3, 0, 2, 2, w, h, new Uint8ClampedArray(w * h * 4));
  assert.deepEqual(a, src);
  assert.deepEqual(b, src);
});

test('Eulerian loop moves content inside the mask only', () => {
  const w = 24, h = 4, src = ramp(w, h);
  const mask = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) if (i % w >= 12) mask[i] = 1; // right half moves
  const out = eulerLoop(src, mask, 4, 0, 0.5, 4, w, h, new Uint8ClampedArray(w * h * 4));
  const i = 1 * w + 18, j = 1 * w + 4;
  assert.notEqual(out[i * 4], src[i * 4], 'masked pixel changed');
  assert.equal(out[j * 4], src[j * 4], 'unmasked pixel untouched');
});

test('sky mask selects far depth with a soft edge', () => {
  const d = new Uint8ClampedArray([0, 0, 0, 255, 26, 26, 26, 255, 255, 255, 255, 255]);
  const m = skyMaskFromDepth(d, 3, 1);
  assert.equal(m[0], 1);
  assert.ok(m[1] > 0 && m[1] < 1);
  assert.equal(m[2], 0);
});

test('auto-3d and dolly-zoom stay inside the overscan margin', () => {
  for (const focus of [{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 0.5, y: 0.3 }, undefined]) {
    for (let p = 0; p <= 1; p += 0.1) {
      for (const anim of ['auto-3d', 'dolly-zoom']) {
        const m = motion(anim, p, 'linear', focus);
        const margin = (m.scale - 1) / 2 + 1e-9;
        assert.ok(Math.abs(m.tx) <= margin && Math.abs(m.ty) <= margin, `${anim} p=${p}`);
        for (let d = 0; d <= 1; d += 0.25) {
          const L = parallaxLayer(m, d, 2);
          assert.ok(Math.abs(L.tx) <= (L.scale - 1) / 2 + 1e-9);
        }
      }
    }
  }
});

test('dolly zoom: background grows, foreground holds', () => {
  const m = motion('dolly-zoom', 1);
  const far = parallaxLayer(m, 0, 1), near = parallaxLayer(m, 1, 1);
  assert.ok(far.scale > near.scale + 0.1);
});

test('focus from depth finds the nearest region', () => {
  const w = 10, h = 10, a = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = x >= 7 && y >= 6 ? 250 : 40; a.set([v, v, v, 255], (y * w + x) * 4); }
  const f = focusFromDepth(a, w, h);
  assert.ok(f.x > 0.7 && f.y > 0.6, JSON.stringify(f));
});

test('mask-aware sampling: a bright object outside the mask never smears into it', () => {
  const w = 40, h = 4, src = new Uint8ClampedArray(w * h * 4), mask = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const x = i % w;
    const bright = x < 10;                         // the "sun", outside the mask
    src.set(bright ? [255, 255, 255, 255] : [20, 40, 80, 255], i * 4);
    mask[i] = x >= 10 ? 1 : 0;
  }
  // Content flows right, so moving pixels sample from the left — towards the sun.
  for (const tau of [0.3, 1, 1.7]) {
    const out = eulerLoop(src, mask, 6, 0, tau, 2, w, h, new Uint8ClampedArray(w * h * 4));
    for (let x = 10; x < 30; x++) assert.ok(out[(1 * w + x) * 4] < 60, `x=${x} τ=${tau} got ${out[(1 * w + x) * 4]}`);
  }
});
