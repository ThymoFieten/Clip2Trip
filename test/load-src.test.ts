import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadSrc } from '../artifact/tools/load-src.mjs';

// The loader the other map tests stand on (artifact/tools/load-src.mjs).
test('loadSrc: a copy of its own each time, stand-ins also inside the files, and a wrong name throws', () => {
  const files = ['base/constants.js', 'base/values.js', 'base/rows.js'];
  const a = loadSrc(files, { platformName: () => 'A' }), b = loadSrc(files, { str: () => 'stand-in' });
  assert.notEqual(a.normUser, b.normUser);
  assert.deepEqual([a.platformName({}), b.platformName({})], ['A', 'Instagram']);
  assert.deepEqual([a.normUser({ id: 1 }).id, b.normUser({ id: 1 }).id], ['1', 'stand-in'], 'the files use the stand-in too');
  assert.equal(a.renderAll, undefined, 'not in these files');
  assert.throws(() => loadSrc(['base/nothing.js']), /has no base\/nothing.js/);
  assert.throws(() => loadSrc(files, { notInTheMap: 1 }), /has no notInTheMap/);
});
