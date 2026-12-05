import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../web/src/core/store.js';

test('undo/redo walk history and notify', () => {
  const s = new Store({ n: 0 });
  let calls = 0;
  s.subscribe(() => calls++);
  s.update('', (d) => { d.n = 1; });
  s.update('', (d) => { d.n = 2; });
  s.undo();
  assert.equal(s.state.n, 1);
  s.redo();
  assert.equal(s.state.n, 2);
  assert.equal(calls, 4);
});

test('updates never mutate previous snapshots', () => {
  const s = new Store({ list: [1] });
  const before = s.state;
  s.update('', (d) => d.list.push(2));
  assert.deepEqual(before.list, [1]);
});

test('same coalesce key within the window is one undo step', () => {
  const s = new Store({ v: 0 });
  for (let i = 1; i <= 10; i++) s.update('slider', (d) => { d.v = i; });
  assert.equal(s.past.length, 1);
  s.undo();
  assert.equal(s.state.v, 0);
});

test('a new edit clears the redo stack', () => {
  const s = new Store({ v: 0 });
  s.update('', (d) => { d.v = 1; });
  s.undo();
  s.update('', (d) => { d.v = 5; });
  assert.equal(s.canRedo, false);
});

test('reset clears history', () => {
  const s = new Store({ v: 0 });
  s.update('', (d) => { d.v = 1; });
  s.reset({ v: 9 });
  assert.equal(s.canUndo, false);
});
