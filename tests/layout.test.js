import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wrapText, metrics } from '../web/src/core/layout.js';

const mono = (s) => s.length * 10;

test('wraps on word boundaries', () => {
  assert.deepEqual(wrapText('the quick brown fox', 100, mono), ['the quick', 'brown fox']);
});
test('keeps a too-long word whole', () => {
  assert.deepEqual(wrapText('supercalifragilistic ok', 50, mono), ['supercalifragilistic', 'ok']);
});
test('respects explicit newlines', () => {
  assert.deepEqual(wrapText('a\nb c', 1000, mono), ['a', 'b c']);
});
test('handles empty input', () => {
  assert.deepEqual(wrapText('', 100, mono), ['']);
});
test('metrics scale with the short edge so 9:16 and 16:9 match', () => {
  assert.deepEqual(metrics({ width: 1080, height: 1920 }), metrics({ width: 1920, height: 1080 }));
});
