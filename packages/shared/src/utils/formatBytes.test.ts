import assert from 'node:assert/strict';
import test from 'node:test';

import { formatBytes } from './formatBytes';

test('formatBytes returns "0 Bytes" for zero', () => {
  assert.equal(formatBytes(0), '0 Bytes');
});

test('formatBytes formats sizes across units', () => {
  assert.equal(formatBytes(1024), '1 KB');
  assert.equal(formatBytes(1536), '1.5 KB');
  assert.equal(formatBytes(1048576), '1 MB');
});

test('formatBytes respects the decimals parameter', () => {
  assert.equal(formatBytes(1536, 0), '2 KB');
  assert.equal(formatBytes(1536, 3), '1.5 KB');
});

test('formatBytes throws a RangeError for negative input', () => {
  assert.throws(() => formatBytes(-1), RangeError);
});

test('formatBytes throws a RangeError for non-finite input', () => {
  assert.throws(() => formatBytes(NaN), RangeError);
  assert.throws(() => formatBytes(Infinity), RangeError);
});
