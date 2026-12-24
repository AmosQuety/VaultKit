import { generateIdempotencyKey, type ApiErrorBody, type PageMeta } from '@vaultkit/shared';

export const API_BASE = ((import.meta.env.VITE_API_BASE_URL as string | undefined) || '/api/v1').replace(/\/+$/, '');

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown
  ) {
    super(message);
  }
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  headers?: Record<string, string>;
  /** Reuse a key when retrying the same logical action (uploads do this). */
  idempotencyKey?: string;
  signal?: AbortSignal;
}

let refreshing: Promise<boolean> | null = null;
let onSessionExpired: (() => void) | null = null;

export function setSessionExpiredHandler(fn: (() => void) | null) {
  onSessionExpired = fn;
}

/** Rotates the HttpOnly cookies once; concurrent 401s share one refresh. */
export function refreshSession(): Promise<boolean> {
  if (!refreshing) {
    refreshing = fetch(`${API_BASE}/auth/refresh`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: '{}' })
      .then((r) => r.ok)
      .catch(() => false)
      .finally(() => {
        setTimeout(() => (refreshing = null), 0);
      });
  }
  return refreshing;
}

async function send(path: string, opts: RequestOptions): Promise<Response> {
  const method = opts.method ?? 'GET';
  const headers: Record<string, string> = { Accept: 'application/json', ...opts.headers };
  let body: BodyInit | undefined;
  if (opts.body instanceof Blob || opts.body instanceof ArrayBuffer) {
    body = opts.body as BodyInit;
    headers['Content-Type'] = 'application/octet-stream';
  } else if (opts.body !== undefined) {
    body = JSON.stringify(opts.body);
    headers['Content-Type'] = 'application/json';
  }
  if (method !== 'GET' && !headers['Idempotency-Key']) headers['Idempotency-Key'] = opts.idempotencyKey ?? generateIdempotencyKey();
  return fetch(`${API_BASE}${path}`, { method, headers, body, credentials: 'include', signal: opts.signal });
}

async function parse<T>(res: Response): Promise<{ data: T; meta?: PageMeta & Record<string, unknown> }> {
  let payload: unknown = null;
  try {
    payload = await res.json();
  } catch {
    /* empty body */
  }
  if (!res.ok) {
    const err = (payload as ApiErrorBody | null)?.error;
    throw new ApiError(res.status, err?.code ?? 'HTTP_ERROR', err?.message ?? `Request failed (${res.status})`, err?.details);
  }
  return payload as { data: T; meta?: PageMeta & Record<string, unknown> };
}

/** Calls the VaultKit API. On a 401 it refreshes the session once and retries with the same key. */
export async function apiRequest<T>(path: string, opts: RequestOptions = {}): Promise<{ data: T; meta?: PageMeta & Record<string, unknown> }> {
  const key = opts.method && opts.method !== 'GET' ? opts.idempotencyKey ?? generateIdempotencyKey() : undefined;
  const withKey = { ...opts, idempotencyKey: key };
  let res = await send(path, withKey);
  if (res.status === 401 && !path.startsWith('/auth/')) {
    if (await refreshSession()) res = await send(path, withKey);
    if (res.status === 401) onSessionExpired?.();
  }
  return parse<T>(res);
}

export async function api<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  return (await apiRequest<T>(path, opts)).data;
}

/** Public share endpoints: no cookies, optional password header. */
export async function publicApi<T>(path: string, opts: { method?: 'GET' | 'POST'; body?: unknown; password?: string } = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  if (opts.password) headers['X-Share-Password'] = opts.password;
  const res = await fetch(`${API_BASE}${path}`, { method: opts.method ?? 'GET', headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined, credentials: 'omit' });
  return (await parse<T>(res)).data;
}

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error) return err.message;
  return 'Something went wrong';
}
