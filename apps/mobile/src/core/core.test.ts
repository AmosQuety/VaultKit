import assert from 'node:assert/strict';
import test from 'node:test';
import { createApiClient, type StoredSession, type TokenStore } from './api';
import { flushQueue, newQueueItem, processQueueItem, type QueueItem } from './uploadQueue';
import { applyEdit, newEdit } from './offlineEdits';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const ok = (data: unknown, status = 200) => json(status, { success: true, data });

function memoryTokens(initial: StoredSession | null): TokenStore & { value: StoredSession | null } {
  return {
    value: initial,
    async get() {
      return this.value;
    },
    async set(s) {
      this.value = s;
    },
    async clear() {
      this.value = null;
    }
  };
}

const session: StoredSession = { accessToken: 'a1', refreshToken: 'r1', workspaceId: 'w1', workspaceSlug: 'w', workspaceName: 'W', memberId: 'm1', role: 'editor', email: 'e@x.co', name: null };

test('api client sends bearer, workspace and idempotency headers', async () => {
  let seen: Record<string, string> = {};
  const api = createApiClient({ baseUrl: 'http://api/v1', tokens: memoryTokens(session), fetchImpl: async (_u, init) => ((seen = init!.headers as Record<string, string>), ok({ id: 1 })) });
  await api.send('POST', '/collections', { name: 'x' });
  assert.equal(seen.Authorization, 'Bearer a1');
  assert.equal(seen['X-Workspace-ID'], 'w1');
  assert.match(seen['Idempotency-Key'], /[0-9a-f-]{36}/);
});

test('api client refreshes once on 401 (long offline gap) and keeps the same idempotency key', async () => {
  const tokens = memoryTokens(session);
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const api = createApiClient({
    baseUrl: 'http://api/v1',
    tokens,
    fetchImpl: async (url, init) => {
      const headers = init!.headers as Record<string, string>;
      calls.push({ url: String(url), headers });
      if (String(url).endsWith('/auth/refresh')) return ok({ access_token: 'a2', refresh_token: 'r2' });
      return headers.Authorization === 'Bearer a1' ? json(401, { success: false, error: { code: 'INVALID_TOKEN', message: 'expired', status: 401 } }) : ok({ done: true });
    }
  });
  const res = await api.send<{ done: boolean }>('POST', '/share', { asset_id: 'x' });
  assert.equal(res.done, true);
  assert.equal(tokens.value?.accessToken, 'a2');
  assert.equal(tokens.value?.refreshToken, 'r2');
  assert.equal(calls[0].headers['Idempotency-Key'], calls[2].headers['Idempotency-Key']);
});

test('api client clears the session when refresh fails', async () => {
  const tokens = memoryTokens(session);
  let expired = false;
  const api = createApiClient({ baseUrl: 'http://api/v1', tokens, onSessionExpired: () => (expired = true), fetchImpl: async () => json(401, { success: false, error: { code: 'SESSION_EXPIRED', message: 'x', status: 401 } }) });
  await assert.rejects(() => api.get('/auth/me'));
  assert.equal(tokens.value, null);
  assert.equal(expired, true);
});

function fakeServer(totalChunks: number, opts: { already?: number[]; dropAt?: number } = {}) {
  const received = new Set(opts.already ?? []);
  let dropped = false;
  const inits: string[] = [];
  const fetchImpl = async (url: unknown, init?: RequestInit) => {
    const u = String(url);
    if (opts.dropAt !== undefined && !dropped && u.includes(`/chunk/${opts.dropAt}`)) {
      dropped = true;
      throw new TypeError('Network request failed');
    }
    if (u.endsWith('/assets/upload/init')) {
      inits.push((init!.headers as Record<string, string>)['Idempotency-Key']);
      return ok({ session_id: 's1', chunk_size_bytes: 4, total_chunks: totalChunks, uploaded_chunks: received.size, uploaded_chunk_indexes: [...received], expires_at: '' }, 201);
    }
    if (u.endsWith('/assets/upload/s1')) return ok({ session_id: 's1', chunk_size_bytes: 4, total_chunks: totalChunks, uploaded_chunks: received.size, uploaded_chunk_indexes: [...received].sort(), expires_at: '' });
    const m = /\/chunk\/(\d+)$/.exec(u);
    if (m) {
      received.add(Number(m[1]));
      return ok({});
    }
    if (u.endsWith('/complete')) return ok({ asset_id: 'asset-1', name: 'f', status: 'processing', version_number: 1, message: '' }, 201);
    if (u.includes('/assets/asset-1')) return ok({});
    throw new Error(`unexpected ${u}`);
  };
  return { received, inits, fetchImpl };
}

test('an upload interrupted offline resumes from the missing chunk with the same session', async () => {
  const server = fakeServer(3, { dropAt: 1 });
  const api = createApiClient({ baseUrl: 'http://api/v1', tokens: memoryTokens(session), fetchImpl: server.fetchImpl as typeof fetch });
  const saved: QueueItem[] = [];
  const reads: number[] = [];
  const deps = { api, readChunk: async (_i: QueueItem, start: number, end: number) => (reads.push(start), new Uint8Array(end - start)), save: async (i: QueueItem) => void saved.push(i) };
  const item = { ...newQueueItem({ workspaceId: 'w1', uri: 'file:///x', name: 'f.jpg', type: 'image/jpeg', size: 10, tags: ['field'] }) };

  const first = await processQueueItem(item, deps);
  assert.equal(first.status, 'queued', 'a dropped connection keeps the item queued');
  assert.equal(first.uploadedChunks, 1);
  assert.ok(first.error);

  const second = await processQueueItem(first, deps);
  assert.equal(second.status, 'synced');
  assert.equal(second.assetId, 'asset-1');
  assert.deepEqual([...server.received].sort(), [0, 1, 2]);
  assert.equal(server.inits[0], server.inits[1], 'the retry reuses the idempotency key, so the server resumes the same session');
  assert.deepEqual(reads, [0, 4, 4, 8], 'chunk 0 is not read or sent again');
});

test('a client error marks the item failed instead of retrying forever', async () => {
  const api = createApiClient({ baseUrl: 'http://api/v1', tokens: memoryTokens(session), fetchImpl: async () => json(409, { success: false, error: { code: 'QUOTA_EXCEEDED', message: 'full', status: 409 } }) });
  const res = await processQueueItem(newQueueItem({ workspaceId: 'w1', uri: 'u', name: 'f', size: 1 }), { api, readChunk: async () => new Uint8Array(1), save: async () => undefined });
  assert.equal(res.status, 'failed');
  assert.equal(res.error, 'full');
});

test('flushQueue stops at the first network failure', async () => {
  let calls = 0;
  const api = createApiClient({ baseUrl: 'http://api/v1', tokens: memoryTokens(session), fetchImpl: async () => { calls++; throw new TypeError('offline'); } });
  const items = [newQueueItem({ workspaceId: 'w1', uri: 'a', name: 'a', size: 1 }), newQueueItem({ workspaceId: 'w1', uri: 'b', name: 'b', size: 1 })];
  const synced = await flushQueue(items, { api, readChunk: async () => new Uint8Array(1), save: async () => undefined });
  assert.equal(synced, 0);
  assert.equal(calls, 1);
});

test('offline edits: applied, conflict (server wins), offline', async () => {
  const mk = (res: () => Promise<Response>) => createApiClient({ baseUrl: 'http://api/v1', tokens: memoryTokens(session), fetchImpl: res as typeof fetch });
  const edit = newEdit('a1', 2, { name: 'new.jpg' });
  assert.equal(await applyEdit(mk(async () => ok({})), edit), 'applied');
  assert.equal(await applyEdit(mk(async () => json(409, { success: false, error: { code: 'CONFLICT', message: 'x', status: 409 } })), edit), 'conflict');
  assert.equal(await applyEdit(mk(async () => { throw new TypeError('x'); }), edit), 'offline');
});
