import { afterEach, describe, expect, it, vi } from 'vitest';
import { uploadFile } from '../lib/upload';

const CHUNK = 512 * 1024;
const ok = (data: unknown, status = 200) => new Response(JSON.stringify({ success: true, data }), { status, headers: { 'Content-Type': 'application/json' } });

afterEach(() => vi.restoreAllMocks());

describe('chunked uploader', () => {
  it('sends only the chunks the server is missing, retries a dropped chunk, then completes', async () => {
    const file = new File([new Uint8Array(CHUNK * 2 + 10)], 'clip.mp4', { type: 'video/mp4' });
    const calls: string[] = [];
    let failedOnce = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      calls.push(`${init?.method} ${url}`);
      if (url.endsWith('/assets/upload/init')) {
        const body = JSON.parse(String(init!.body));
        expect(body.size_bytes).toBe(CHUNK * 2 + 10);
        expect(body.content_hash).toMatch(/^sha256:[0-9a-f]{64}$/);
        return ok({ session_id: 's1', chunk_size_bytes: CHUNK, total_chunks: 3, uploaded_chunks: 1, uploaded_chunk_indexes: [0], expires_at: '' }, 201);
      }
      if (url.includes('/chunk/2') && !failedOnce) {
        failedOnce = true;
        throw new TypeError('network down');
      }
      if (url.includes('/chunk/')) return ok({});
      if (url.endsWith('/complete')) return ok({ asset_id: 'a1', name: 'clip.mp4', status: 'processing', version_number: 1, message: '' }, 201);
      throw new Error(`unexpected ${url}`);
    });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const progress: number[] = [];
    const res = await uploadFile(file, { onProgress: (p) => progress.push(p.uploadedChunks) });
    vi.useRealTimers();
    expect(res.asset_id).toBe('a1');
    expect(calls.filter((c) => c.includes('/chunk/0'))).toHaveLength(0);
    expect(calls.filter((c) => c.includes('/chunk/2'))).toHaveLength(2);
    expect(progress.at(-1)).toBe(3);
  });

  it('does not retry a chunk the server refused for a client error', async () => {
    const file = new File([new Uint8Array(10)], 'a.txt', { type: 'text/plain' });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/init')) return ok({ session_id: 's', chunk_size_bytes: CHUNK, total_chunks: 1, uploaded_chunks: 0, uploaded_chunk_indexes: [], expires_at: '' }, 201);
      return new Response(JSON.stringify({ success: false, error: { code: 'VALIDATION_ERROR', message: 'bad', status: 400 } }), { status: 400 });
    });
    await expect(uploadFile(file)).rejects.toMatchObject({ status: 400 });
  });
});
