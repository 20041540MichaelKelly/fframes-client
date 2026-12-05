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

import { depthBands } from '../web/src/render/parallax.js';
test('depth bands: cuts fall between surfaces, not through them', () => {
  // Three surfaces: sky at 0.0, ridge spread over 0.30–0.40, foreground 0.85–0.95.
  const d = new Float32Array(3000);
  for (let i = 0; i < 1000; i++) { d[i] = 0; d[1000 + i] = 0.3 + 0.1 * (i / 999); d[2000 + i] = 0.85 + 0.1 * (i / 999); }
  const { cuts, centers } = depthBands(d, 3);
  assert.equal(centers.length, 3);
  assert.ok(cuts[1] > 0.02 && cuts[1] < 0.3, `cut 1 between sky and ridge: ${cuts[1]}`);
  assert.ok(cuts[2] > 0.4 && cuts[2] < 0.85, `cut 2 between ridge and foreground: ${cuts[2]}`);
});
test('depth bands collapse when the scene has fewer distinct depths than layers', () => {
  const d = new Float32Array(100).map((_, i) => (i < 50 ? 0 : 1));
  assert.equal(depthBands(d, 6).centers.length, 2);
});

test('silhouette guard band: mixed edge pixels ride with neither layer', () => {
  const w = 16, h = 4, n = 2;
  const rgba = new Uint8ClampedArray(w * h * 4), depth = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    // far: blue (x<7); anti-aliased edge pixel at x=7 is a blue/red mix with mid depth; near: red (x>7)
    depth[i] = x < 7 ? 0.1 : x === 7 ? 0.5 : 0.9;
    rgba.set(x < 7 ? [0, 0, 255, 255] : x === 7 ? [128, 0, 128, 255] : [255, 0, 0, 255], i * 4);
  }
  const L = sliceLayers(rgba, depth, w, h, n, 1);
  const at = (l, x) => [...L[l].rgba.subarray((1 * w + x) * 4, (1 * w + x) * 4 + 4)];
  assert.equal(at(1, 7)[3], 0, 'near layer excludes the mixed edge pixel');
  assert.ok(at(1, 10)[3] === 255, 'near layer keeps its interior');
  assert.ok(at(0, 8)[2] > 200 && at(0, 8)[0] < 60, 'far layer fills behind the edge with clean background, not the purple mix');
});
