import { test } from 'node:test';
import assert from 'node:assert/strict';
import { estimateFlow, warpBlend } from '../web/src/render/morph.js';

// Smooth textured pattern so block matching has something to lock onto.
const pattern = (w, h, ox, oy, gain = 1) => {
  const g = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const u = x - ox, v = y - oy;
    g[y * w + x] = gain * (128 + 60 * Math.sin(u * 0.35) * Math.cos(v * 0.28) + 40 * Math.sin((u + v) * 0.13));
  }
  return g;
};
const median = (a) => [...a].sort((p, q) => p - q)[a.length >> 1];

test('flow recovers a pure translation', () => {
  const w = 96, h = 72;
  const { fx, fy } = estimateFlow(pattern(w, h, 0, 0), pattern(w, h, 5, -3), w, h);
  assert.ok(Math.abs(median(fx) - 5) <= 1, `fx≈5, got ${median(fx)}`);
  assert.ok(Math.abs(median(fy) + 3) <= 1, `fy≈-3, got ${median(fy)}`);
});

test('flow is robust to a global brightness change (time-lapse light)', () => {
  const w = 96, h = 72;
  const { fx } = estimateFlow(pattern(w, h, 0, 0), pattern(w, h, 4, 0, 0.6), w, h);
  assert.ok(Math.abs(median(fx) - 4) <= 1, `fx≈4, got ${median(fx)}`);
});

test('warp at t=0 / t=1 reproduces the endpoints; t=0.5 moves a feature halfway', () => {
  const w = 40, h = 4;
  const img = (pos) => { const a = new Uint8ClampedArray(w * h * 4); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = Math.abs(x - pos) < 2 ? 255 : 0; a.set([v, v, v, 255], (y * w + x) * 4); } return a; };
  const A = img(10), B = img(20);
  const flow = { fx: new Float32Array(w * h).fill(10), fy: new Float32Array(w * h), w, h };
  assert.deepEqual(warpBlend(A, B, flow, w, h, 0), A);
  assert.deepEqual(warpBlend(A, B, flow, w, h, 1), B);
  const mid = warpBlend(A, B, flow, w, h, 0.5);
  const row = [...Array(w)].map((_, x) => mid[(1 * w + x) * 4]);
  const peak = row.indexOf(Math.max(...row));
  assert.ok(Math.abs(peak - 15) <= 1, `feature at 15, got ${peak}`);
  assert.ok(row[10] < 40 && row[20] < 40, 'no ghost at either endpoint (unlike a crossfade)');
});

import { visibility, warpBlendOcc } from '../web/src/render/morph.js';

test('forward-backward consistency marks occluded pixels', () => {
  const w = 20, h = 1;
  // Foreground at x∈[5,8] moves +4; background static. In B the foreground covers x∈[9,12].
  const fx = new Float32Array(w), bx = new Float32Array(w), z = new Float32Array(w);
  for (let x = 5; x <= 8; x++) fx[x] = 4;
  for (let x = 9; x <= 12; x++) bx[x] = -4;
  const vA = visibility(fx, z, bx, z, w, h);
  assert.ok(vA[6] > 0.9, 'moving foreground is consistent');
  assert.ok(vA[2] > 0.9, 'static background is consistent');
  assert.ok(vA[10] < 0.2, 'background in A that the foreground covers in B is occluded');
});

test('occlusion-aware fusion takes hidden regions from the frame that sees them', () => {
  const w = 20, h = 2, n = w * h, z = new Float32Array(n);
  const A = new Uint8ClampedArray(n * 4), B = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    const x = i % w;
    A.set([x * 10, 0, 0, 255], i * 4);            // same background ramp in A…
    B.set([x * 10, 0, 0, 255], i * 4);            // …and B
  }
  const va = new Float32Array(n).fill(1), vb = new Float32Array(n).fill(1);
  for (const i of [10, 30]) { va[i] = 0.05; A.set([255, 255, 255, 255], i * 4); } // A shows a foreground pixel that B doesn't
  const out = warpBlendOcc(A, B, z, z, z, z, va, vb, w, h, w, h, 0.5, new Uint8ClampedArray(n * 4));
  assert.ok(Math.abs(out[10 * 4] - 107) < 10, `x=10 mostly from B, got ${out[10 * 4]}`);
  assert.ok(out[10 * 4 + 1] < 30, 'little foreground bleeds in');
});

test('sub-pixel flow: recovers fractional shifts', () => {
  const w = 160, h = 120;
  const pat = (ox) => { const g = new Float32Array(w * h); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const u = x - ox; g[y * w + x] = 128 + 50 * Math.sin(u * 0.21 + y * 0.05) + 35 * Math.cos(u * 0.083 - y * 0.17) + 20 * Math.sin((u + 2 * y) * 0.031); } return g; };
  for (const shift of [2.5, 3.3, 1.7]) {
    const { fx } = estimateFlow(pat(0), pat(shift), w, h);
    const m = median(fx);
    assert.ok(Math.abs(m - shift) < 0.3, `shift ${shift}: got ${m.toFixed(2)}`);
  }
});
