import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createProject, createImageScene, createTextScene } from '../web/src/core/model.js';
import { sceneStarts, totalDuration, transitionLen, resolveFrame, frameCount, motion, sceneIndexAt } from '../web/src/core/timeline.js';

const proj = (...scenes) => createProject({ scenes });
const img = (d, type = 'fade', td = 0.5) => createImageScene({ duration: d, transition: { type, duration: td } });

test('empty project has zero duration and no layers', () => {
  const p = proj();
  assert.equal(totalDuration(p), 0);
  assert.deepEqual(resolveFrame(p, 1).layers, []);
  assert.equal(frameCount(p), 1);
});

test('cuts lay scenes end to end', () => {
  const p = proj(img(2, 'cut'), img(3, 'cut'));
  assert.deepEqual(sceneStarts(p), [0, 2]);
  assert.equal(totalDuration(p), 5);
});

test('transitions overlap neighbours (xfade semantics)', () => {
  const p = proj(img(2, 'fade', 0.5), img(3, 'fade', 0.5));
  assert.deepEqual(sceneStarts(p), [0, 1.5]);
  assert.equal(totalDuration(p), 4.5);
  assert.equal(transitionLen(p, 1), 0, 'last scene has no outgoing transition');
});

test('transition length is clamped to half of either neighbour', () => {
  const p = proj(img(1, 'fade', 5), img(4));
  assert.equal(transitionLen(p, 0), 0.5);
});

test('during a fade both layers are drawn, incoming alpha ramps 0→1', () => {
  const p = proj(img(2, 'fade', 1), img(2));
  const before = resolveFrame(p, 0.9);
  assert.equal(before.layers.length, 1);
  const start = resolveFrame(p, 1.0001);
  assert.equal(start.layers.length, 2);
  assert.ok(start.layers[1].alpha < 0.01);
  const mid = resolveFrame(p, 1.5);
  assert.ok(Math.abs(mid.layers[1].alpha - 0.5) < 1e-9);
  const after = resolveFrame(p, 2.01);
  assert.equal(after.layers.length, 1);
  assert.equal(after.layers[0].index, 1);
});

test('slide transitions move layers in opposite directions', () => {
  const p = proj(img(2, 'slide-left', 1), img(2));
  const [out, inc] = resolveFrame(p, 1.5).layers;
  assert.ok(out.dx < 0 && inc.dx > 0);
  assert.ok(Math.abs(out.dx - (inc.dx - 1)) < 1e-9);
});

test('time is clamped to the timeline', () => {
  const p = proj(img(2, 'cut'));
  assert.equal(resolveFrame(p, -5).t, 0);
  assert.equal(resolveFrame(p, 99).t, 2);
  assert.equal(resolveFrame(p, 99).layers[0].progress, 1);
});

test('sceneIndexAt returns the incoming scene during an overlap', () => {
  const p = proj(img(2, 'fade', 1), img(2), createTextScene({ duration: 2 }));
  assert.equal(sceneIndexAt(p, 0.5), 0);
  assert.equal(sceneIndexAt(p, 1.2), 1);
  assert.equal(sceneIndexAt(p, 2.6), 2);
});

test('every motion preset stays inside its overscan margin', () => {
  for (const anim of ['ken-burns', 'zoom-in', 'zoom-out', 'pan-left', 'pan-right', 'pan-up', 'pan-down', 'none']) {
    for (let p = 0; p <= 1; p += 0.05) {
      const m = motion(anim, p);
      const margin = (m.scale - 1) / 2 + 1e-9;
      assert.ok(Math.abs(m.tx) <= margin && Math.abs(m.ty) <= margin, `${anim} @${p.toFixed(2)} shows an edge`);
    }
  }
});

test('frame count matches duration × fps', () => {
  const p = proj(img(2, 'cut'), img(1, 'cut'));
  p.fps = 30;
  assert.equal(frameCount(p), 90);
});

import { sequenceFrame, parallaxLayer } from '../web/src/core/timeline.js';
import { createSequenceScene } from '../web/src/core/model.js';

test('sequence holds then crossfades each frame', () => {
  const s = createSequenceScene(['a', 'b', 'c', 'd'], { seqFps: 2, blend: 0.5 });
  assert.deepEqual(sequenceFrame(s, 0), { i: 0, next: 1, mix: 0 });
  assert.equal(sequenceFrame(s, 0.2).mix, 0, 'solid during first half of the slot');
  const m = sequenceFrame(s, 0.375); // frac 0.75 → halfway through the blend
  assert.equal(m.i, 0);
  assert.ok(Math.abs(m.mix - 0.5) < 1e-9);
  assert.equal(sequenceFrame(s, 0.5).i, 1);
});

test('non-looping sequence freezes on its last frame; looping wraps', () => {
  const s = createSequenceScene(['a', 'b', 'c'], { seqFps: 1, blend: 1 });
  assert.deepEqual(sequenceFrame(s, 10), { i: 2, next: 2, mix: 0 });
  s.loop = true;
  const w = sequenceFrame(s, 2.5);
  assert.equal(w.i, 2);
  assert.equal(w.next, 0);
});

test('sequence duration defaults to frames / fps', () => {
  assert.equal(createSequenceScene(['a', 'b', 'c', 'd', 'e', 'f'], { seqFps: 3 }).duration, 2);
});

test('parallax: near layers move more, all stay inside overscan', () => {
  for (const anim of ['ken-burns', 'pan-left', 'zoom-in', 'pan-up']) {
    for (let p = 0; p <= 1; p += 0.1) {
      const mo = motion(anim, p);
      let prev = -1;
      for (let d = 0; d <= 1; d += 0.25) {
        const L = parallaxLayer(mo, d, 1);
        const mag = Math.abs(L.tx) + Math.abs(L.ty) + (L.scale - 1);
        assert.ok(mag >= prev - 1e-12, 'monotonic in depth');
        prev = mag;
        const margin = (L.scale - 1) / 2 + 1e-9;
        assert.ok(Math.abs(L.tx) <= margin && Math.abs(L.ty) <= margin, `${anim} d=${d}`);
      }
    }
  }
});
