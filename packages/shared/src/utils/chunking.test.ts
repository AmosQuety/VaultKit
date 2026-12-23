import assert from 'node:assert/strict';
import test from 'node:test';
import { chunkCount, chunkRange, nextMissingChunk, tagsFromPath, DEFAULT_CHUNK_SIZE } from './chunking';
import { requiredJobsFor } from '../types/jobs.types';
import { limitsForPlan } from '../types/plans';

test('chunkCount rounds up to whole chunks', () => {
  assert.equal(chunkCount(1), 1);
  assert.equal(chunkCount(DEFAULT_CHUNK_SIZE), 1);
  assert.equal(chunkCount(DEFAULT_CHUNK_SIZE + 1), 2);
  assert.throws(() => chunkCount(0), RangeError);
});

test('chunkRange clamps the last chunk to the file size', () => {
  assert.deepEqual(chunkRange(0, 10, 4), [0, 4]);
  assert.deepEqual(chunkRange(2, 10, 4), [8, 10]);
});

test('nextMissingChunk finds the resume point', () => {
  assert.equal(nextMissingChunk([0, 1, 3], 4), 2);
  assert.equal(nextMissingChunk([0, 1, 2, 3], 4), null);
});

test('tagsFromPath turns collection paths into tags', () => {
  assert.deepEqual(tagsFromPath('/clients/acme corp/'), ['clients', 'acme-corp']);
});

test('requiredJobsFor picks jobs by file type', () => {
  assert.deepEqual(requiredJobsFor('image/png'), ['blurhash', 'thumbnail', 'metadata']);
  assert.deepEqual(requiredJobsFor('application/pdf'), ['metadata', 'pdf_preview']);
  assert.deepEqual(requiredJobsFor('video/mp4'), ['metadata']);
});

test('limitsForPlan falls back to free', () => {
  assert.equal(limitsForPlan('unknown').members, 3);
  assert.equal(limitsForPlan('agency').members, null);
});
