import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pushPull, sliceLayers } from '../web/src/render/parallax.js';
import { heuristicDepth } from '../web/src/io/depth.js';

test('push-pull fills holes from known neighbours', () => {
  const w = 8, h = 8;
  const rgb = new Float32Array(w * h * 3), wt = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    if (i % w < 4) { wt[i] = 1; rgb[i * 3] = 200; rgb[i * 3 + 1] = 100; rgb[i * 3 + 2] = 50; }
  }
  pushPull(rgb, wt, w, h);
  for (let i = 0; i < w * h; i++) {
    assert.equal(wt[i], 1);
    assert.ok(Math.abs(rgb[i * 3] - 200) < 1e-3, 'uniform known colour propagates exactly');
  }
});

test('slice layers: background opaque, near layer only where near, holes inpainted', () => {
  const w = 16, h = 4, n = 2;
  const rgba = new Uint8ClampedArray(w * h * 4);
  const depth = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, near = x >= 8;
    depth[i] = near ? 0.9 : 0.1;
    rgba.set(near ? [255, 0, 0, 255] : [0, 0, 255, 255], i * 4);
  }
  const L = sliceLayers(rgba, depth, w, h, n);
  assert.equal(L.length, 2);
  assert.ok(L[0].depth < L[1].depth);
  // Background layer: fully opaque, and the red foreground region is filled with blue-ish background.
  for (let i = 0; i < w * h; i++) assert.equal(L[0].rgba[i * 4 + 3], 255);
  const hole = (1 * w + 12) * 4;
  assert.ok(L[0].rgba[hole + 2] > 200 && L[0].rgba[hole] < 50, 'hole takes background colour, not a ghost of the foreground');
  // Near layer: transparent over the far region, opaque red over the near region.
  assert.equal(L[1].rgba[(1 * w + 2) * 4 + 3], 0);
  assert.equal(L[1].rgba[(1 * w + 12) * 4 + 3], 255);
  assert.equal(L[1].rgba[(1 * w + 12) * 4], 255);
});

test('heuristic depth: bottom of frame is nearer than the top', () => {
  const w = 32, h = 32;
  const rgba = new Uint8ClampedArray(w * h * 4).fill(128);
  const d = heuristicDepth(rgba, w, h);
  assert.ok(d[(h - 2) * w + 16] > d[1 * w + 16]);
  for (const v of d) assert.ok(v >= 0 && v <= 1);
});

import { alphaBounds } from '../web/src/render/parallax.js';
test('alphaBounds crops to visible pixels with padding', () => {
  const w = 20, h = 10, a = new Uint8ClampedArray(w * h * 4);
  a[(5 * w + 10) * 4 + 3] = 255;
  assert.deepEqual(alphaBounds(a, w, h), { x: 8, y: 3, w: 5, h: 5 });
  assert.equal(alphaBounds(new Uint8ClampedArray(16), 2, 2), null);
});
