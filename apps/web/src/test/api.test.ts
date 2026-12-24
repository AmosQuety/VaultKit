import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError } from '../lib/api';

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

afterEach(() => vi.restoreAllMocks());

describe('api client', () => {
  it('sends cookies and an Idempotency-Key on writes', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(json(200, { success: true, data: { ok: 1 } }));
    await api('/collections', { method: 'POST', body: { name: 'x' } });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/v1/collections');
    expect((init as RequestInit).credentials).toBe('include');
    expect(((init as RequestInit).headers as Record<string, string>)['Idempotency-Key']).toMatch(/[0-9a-f-]{36}/);
  });

  it('refreshes the session once on 401 and retries with the same key', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json(401, { success: false, error: { code: 'INVALID_TOKEN', message: 'expired', status: 401 } }))
      .mockResolvedValueOnce(json(200, { success: true, data: {} }))
      .mockResolvedValueOnce(json(201, { success: true, data: { id: 'c1' } }));
    const result = await api<{ id: string }>('/collections', { method: 'POST', body: { name: 'x' } });
    expect(result.id).toBe('c1');
    expect(fetchMock.mock.calls[1][0]).toBe('/api/v1/auth/refresh');
    const first = (fetchMock.mock.calls[0][1] as RequestInit).headers as Record<string, string>;
    const retry = (fetchMock.mock.calls[2][1] as RequestInit).headers as Record<string, string>;
    expect(retry['Idempotency-Key']).toBe(first['Idempotency-Key']);
  });

  it('turns error bodies into ApiError with the server code', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(json(409, { success: false, error: { code: 'QUOTA_EXCEEDED', message: 'full', status: 409 } }));
    await expect(api('/assets/upload/init', { method: 'POST', body: {} })).rejects.toMatchObject({ code: 'QUOTA_EXCEEDED', status: 409 });
    await expect(api('/x')).rejects.toBeInstanceOf(ApiError);
  });
});
