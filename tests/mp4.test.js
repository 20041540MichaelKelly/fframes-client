import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Mp4Muxer, parseBoxes } from '../web/src/encode/mp4-muxer.js';
import { levelFor, h264Candidates, bitrateFor } from '../web/src/encode/codecs.js';

const chunk = (i, key, size = 100) => ({
  type: key ? 'key' : 'delta', timestamp: Math.round(i * 33333.33), duration: 33333, byteLength: size,
  copyTo: (dst) => dst.fill(i & 255),
});
const AVCC = new Uint8Array([1, 0x64, 0, 0x28, 0xff, 0xe1, 0, 4, 0x67, 0x64, 0, 0x28, 1, 0, 2, 0x68, 0xee]);

function mux(n = 60) {
  const m = new Mp4Muxer({ width: 1920, height: 1080 });
  for (let i = 0; i < n; i++) m.addChunk(chunk(i, i % 30 === 0), i === 0 ? { decoderConfig: { description: AVCC.buffer } } : undefined);
  return m.finalize();
}

test('writes fast-start layout: ftyp, moov, mdat', () => {
  const file = mux();
  assert.deepEqual(parseBoxes(file).map((b) => b.type), ['ftyp', 'moov', 'mdat']);
});

test('mdat holds every sample and stco points at its payload', () => {
  const file = mux(60);
  const top = parseBoxes(file);
  const mdat = top.find((b) => b.type === 'mdat');
  assert.equal(mdat.size, 8 + 60 * 100);
  const i = Buffer.from(file).indexOf('stco');
  const offset = new DataView(file.buffer).getUint32(i + 12);
  assert.equal(offset, mdat.offset + 8);
  assert.equal(file[offset], 0, 'first sample byte');
  assert.equal(file[offset + 100], 1, 'second sample starts after first');
});

test('sync sample table lists keyframes 1-based', () => {
  const file = mux(60);
  const i = Buffer.from(file).indexOf('stss');
  const dv = new DataView(file.buffer);
  assert.equal(dv.getUint32(i + 8), 2);
  assert.equal(dv.getUint32(i + 12), 1);
  assert.equal(dv.getUint32(i + 16), 31);
});

test('embeds the avcC record verbatim', () => {
  const file = mux();
  const i = Buffer.from(file).indexOf('avcC');
  assert.deepEqual([...file.subarray(i + 4, i + 4 + AVCC.length)], [...AVCC]);
});

test('duration is in 90kHz units', () => {
  const file = mux(30);
  const i = Buffer.from(file).indexOf('mvhd');
  const dv = new DataView(file.buffer);
  assert.equal(dv.getUint32(i + 16), 90000);
  assert.ok(Math.abs(dv.getUint32(i + 20) - 90000) <= 30);
});

test('refuses to finalize without decoder config', () => {
  const m = new Mp4Muxer({ width: 2, height: 2 });
  m.addChunk(chunk(0, true));
  assert.throws(() => m.finalize(), /decoder config/);
});

test('H.264 level follows resolution and frame rate', () => {
  assert.equal(levelFor(1280, 720, 30), 0x1f);
  assert.equal(levelFor(1920, 1080, 30), 0x28);
  assert.equal(levelFor(1080, 1920, 30), 0x28);
  assert.equal(levelFor(1920, 1080, 60), 0x2a);
  assert.equal(levelFor(3840, 2160, 30), 0x33);
  assert.equal(h264Candidates(1920, 1080, 30)[0].codec, 'avc1.640028');
});

test('bitrate scales with pixels and stays in bounds', () => {
  assert.ok(bitrateFor(1920, 1080, 30, 'max') > bitrateFor(1920, 1080, 30, 'standard'));
  assert.ok(bitrateFor(16, 16, 1, 'standard') >= 1e6);
});
