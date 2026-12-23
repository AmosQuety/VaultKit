import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalStorageAdapter, verifyLocalSignature } from './local.adapter';
import { S3CompatibleStorageAdapter } from './s3-compatible.adapter';
import { assetKey, previewKey, safeFilename } from './keys';

test('local adapter round-trips, lists and deletes files', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vk-storage-'));
  try {
    const store = new LocalStorageAdapter({ storageDir: dir, signingSecret: 's3cret' });
    await store.upload('ws/a/file.txt', Buffer.from('hello'), 'text/plain');
    assert.equal((await store.download('ws/a/file.txt')).toString(), 'hello');
    assert.equal(await store.exists('ws/a/file.txt'), true);
    await store.move('ws/a/file.txt', 'ws/b/file.txt');
    assert.deepEqual(await store.list('ws'), ['ws/b/file.txt']);
    await store.delete('ws/b/file.txt');
    assert.equal(await store.exists('ws/b/file.txt'), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('local adapter refuses keys that escape the storage folder', async () => {
  const store = new LocalStorageAdapter({ storageDir: tmpdir() + '/vk-none' });
  await assert.rejects(() => store.download('../../etc/passwd'));
});

test('local presigned URLs are signed and expire', async () => {
  const store = new LocalStorageAdapter({ storageDir: tmpdir(), apiBaseUrl: 'http://api.test', signingSecret: 'k' });
  const url = new URL(await store.presign('ws/a/x.png', 60));
  const expires = Number(url.searchParams.get('expires'));
  const sig = url.searchParams.get('sig')!;
  assert.equal(url.pathname, '/api/v1/files');
  assert.equal(verifyLocalSignature('k', 'ws/a/x.png', expires, sig), true);
  assert.equal(verifyLocalSignature('k', 'ws/a/other.png', expires, sig), false);
  assert.equal(verifyLocalSignature('wrong', 'ws/a/x.png', expires, sig), false);
  assert.equal(verifyLocalSignature('k', 'ws/a/x.png', expires, sig, expires + 1), false);
});

test('S3 presigned URLs sign only the host header', async () => {
  const s3 = new S3CompatibleStorageAdapter({ endpoint: 'https://s3.example.com', region: 'auto', accessKeyId: 'AK', secretAccessKey: 'SK', bucket: 'b' });
  const url = new URL(await s3.presign('ws/a/x.png', 3600));
  assert.equal(url.pathname, '/b/ws/a/x.png');
  assert.equal(url.searchParams.get('X-Amz-SignedHeaders'), 'host');
  assert.equal(url.searchParams.get('X-Amz-Expires'), '3600');
  assert.match(url.searchParams.get('X-Amz-Signature') ?? '', /^[0-9a-f]{64}$/);
});

test('storage keys follow the documented layout', () => {
  assert.equal(assetKey('w', 'a', 'my photo.jpg'), 'w/a/my_photo.jpg');
  assert.equal(assetKey('w', 'a', 'x.jpg', 3), 'w/a/v3/x.jpg');
  assert.equal(previewKey('w', 'a', 'sm'), 'w/a/previews/sm.webp');
  assert.equal(safeFilename('../../evil.sh'), 'evil.sh');
});
