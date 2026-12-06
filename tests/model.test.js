import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeProject, createProject, SCHEMA_VERSION, MIN_DURATION } from '../web/src/core/model.js';

test('normalize never throws on garbage', () => {
  for (const raw of [null, undefined, 42, 'x', [], { scenes: 'nope' }, { scenes: [null, 1, 'a'] }]) {
    const p = normalizeProject(raw);
    assert.equal(p.version, SCHEMA_VERSION);
    assert.deepEqual(p.scenes, []);
  }
});

test('migrates the original v1 scaffold shape', () => {
  const p = normalizeProject({ width: 1080, height: 1920, fps: 30, scenes: [{ image: 'data:...', duration: 3, animation: 'zoom-in' }] });
  assert.equal(p.scenes[0].type, 'image');
  assert.equal(p.scenes[0].animation, 'zoom-in');
  assert.equal(p.scenes[0].transition.type, 'cut', 'v1 had no transitions — keep its timing');
  assert.ok(p.scenes[0].id);
});

test('clamps and sanitizes values', () => {
  const p = normalizeProject({ version: 2, width: 1081, height: 99999, fps: -3, scenes: [
    { type: 'text', duration: 0, animation: 'spin', transition: { type: 'explode', duration: 99 } },
  ] });
  assert.equal(p.width % 2, 0, 'H.264 needs even dimensions');
  assert.equal(p.height, 4096);
  assert.equal(p.fps, 1);
  const s = p.scenes[0];
  assert.equal(s.duration, MIN_DURATION);
  assert.equal(s.animation, 'zoom-in');
  assert.equal(s.transition.type, 'fade');
  assert.equal(s.transition.duration, 5);
});

test('round-trips a valid project unchanged', () => {
  const p = createProject({ name: 'x', title: 't' });
  assert.deepEqual(normalizeProject(JSON.parse(JSON.stringify(p))), p);
});

test('v3: sequence and parallax fields normalize and survive round-trips', () => {
  const p = normalizeProject({ version: 3, scenes: [
    { type: 'sequence', frames: ['a', 3, '', 'b'], seqFps: 999, blend: 2, loop: 1 },
    { type: 'image', assetId: 'x', parallax: { enabled: 1, strength: 9, depthId: 'd', depthSource: 'bogus' } },
  ] });
  const [seq, img] = p.scenes;
  assert.deepEqual(seq.frames, ['a', 'b']);
  assert.equal(seq.seqFps, 60);
  assert.equal(seq.blend, 1);
  assert.equal(seq.loop, true);
  assert.deepEqual(img.parallax, { enabled: true, strength: 2, depthId: 'd' });
  assert.deepEqual(normalizeProject(JSON.parse(JSON.stringify(p))), p);
});

import { looksLikeImage } from '../web/src/io/assets.js';
test('looksLikeImage accepts phone-picker quirks, rejects obvious non-images', () => {
  const f = (name, type) => ({ name, type });
  for (const ok of [f('a.jpg', 'image/jpeg'), f('IMG_1234', ''), f('IMG_1234', 'application/octet-stream'), f('x.HEIC', ''), f('p.png', 'application/octet-stream')]) assert.ok(looksLikeImage(ok), JSON.stringify(ok));
  for (const no of [f('notes.txt', 'text/plain'), f('doc.pdf', 'application/pdf'), f('clip.mp4', 'video/mp4')]) assert.ok(!looksLikeImage(no), JSON.stringify(no));
});
