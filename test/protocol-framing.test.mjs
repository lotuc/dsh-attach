import assert from 'node:assert/strict';
import test from 'node:test';

import { takeLines } from '../lib/shared/protocol.js';

test('takeLines splits multi-chunk single lines and multi-line chunks linearly', () => {
  const buffer = { value: '' };
  assert.deepEqual(takeLines(buffer, ''), []);
  assert.deepEqual(takeLines(buffer, '{"a":'), []);
  assert.deepEqual(takeLines(buffer, '1}\n{"b":2}\n{"c":'), ['{"a":1}', '{"b":2}']);
  assert.equal(buffer.value, '{"c":');
  assert.deepEqual(takeLines(buffer, '3}\n'), ['{"c":3}']);
  assert.equal(buffer.value, '');
});

test('takeLines handles a large multi-chunk line without rescanning from zero', () => {
  const buffer = { value: '' };
  const chunk = 'x'.repeat(64 * 1024);
  for (let i = 0; i < 64; i += 1) {
    assert.deepEqual(takeLines(buffer, chunk), []);
  }
  const lines = takeLines(buffer, 'end\nnext');
  assert.equal(lines.length, 1);
  assert.equal(lines[0].length, 64 * 64 * 1024 + 3);
  assert.equal(buffer.value, 'next');
});
