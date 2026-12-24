import { generateIdempotencyKey } from '@vaultkit/shared';

/** What the app keeps after signing in. Tokens live in secure storage on phones. */
export interface StoredSession {
  accessToken: string;
  refreshToken: string | null;
  workspaceId: string;
  workspaceSlug: string;
  workspaceName: string;
  memberId: string;
  role: 'admin' | 'editor' | 'viewer';
  email: string;
  name: string | null;
}

export interface TokenStore {
  get(): Promise<StoredSession | null>;
  set(session: StoredSession): Promise<void>;
  clear(): Promise<void>;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown
  ) {
    super(message);
  }
  /** True when the request never reached the server (offline, DNS, timeout). */
  get isNetwork() {
    return this.status === 0;
  }
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  idempotencyKey?: string;
  headers?: Record<string, string>;
  auth?: boolean;
}

export interface ApiResult<T> {
  data: T;
  meta?: { cursor?: string | null; hasMore?: boolean; unread?: number };
}

/**
 * Platform-neutral client for the VaultKit API (phones and the web build share it).
 * Sends the bearer token and X-Workspace-ID, adds an Idempotency-Key to every write,
 * and on a 401 rotates tokens once with the stored refresh token (the requirement that
 * a session survives a 4-hour offline gap).
 */
export function createApiClient(opts: { baseUrl: string; tokens: TokenStore; fetchImpl?: typeof fetch; onSessionExpired?: () => void }) {
  const doFetch = opts.fetchImpl ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  const base = opts.baseUrl.replace(/\/+$/, '');
  let refreshing: Promise<StoredSession | null> | null = null;

  async function raw(path: string, o: RequestOptions, session: StoredSession | null): Promise<Response> {
    const headers: Record<string, string> = { Accept: 'application/json', ...o.headers };
    let body: BodyInit | undefined;
    if (o.body instanceof Uint8Array) {
      body = o.body as unknown as BodyInit;
      headers['Content-Type'] = 'application/octet-stream';
    } else if (o.body !== undefined) {
      body = JSON.stringify(o.body);
      headers['Content-Type'] = 'application/json';
    }
    if (o.auth !== false && session) {
      headers.Authorization = `Bearer ${session.accessToken}`;
      headers['X-Workspace-ID'] = session.workspaceId;
    }
    if (o.method && o.method !== 'GET') headers['Idempotency-Key'] = o.idempotencyKey ?? generateIdempotencyKey();
    try {
      return await doFetch(`${base}${path}`, { method: o.method ?? 'GET', headers, body, credentials: 'omit' });
    } catch (err) {
      throw new ApiError(0, 'NETWORK_ERROR', 'No connection to VaultKit. Your changes are kept and will sync when you are back online.');
    }
  }

  async function refresh(current: StoredSession): Promise<StoredSession | null> {
    if (!current.refreshToken) return null;
    if (!refreshing) {
      refreshing = (async () => {
        const res = await raw('/auth/refresh', { method: 'POST', body: { refresh_token: current.refreshToken, workspace: current.workspaceId }, auth: false }, null);
        if (!res.ok) return null;
        const payload = (await res.json()) as { data: { access_token: string; refresh_token: string | null } };
        const next = { ...current, accessToken: payload.data.access_token, refreshToken: payload.data.refresh_token ?? current.refreshToken };
        await opts.tokens.set(next);
        return next;
      })().finally(() => {
        setTimeout(() => (refreshing = null), 0);
      });
    }
    return refreshing;
  }

  async function parse<T>(res: Response): Promise<ApiResult<T>> {
    let payload: any = null;
    try {
      payload = await res.json();
    } catch {
      /* no body */
    }
    if (!res.ok) throw new ApiError(res.status, payload?.error?.code ?? 'HTTP_ERROR', payload?.error?.message ?? `Request failed (${res.status})`, payload?.error?.details);
    return payload as ApiResult<T>;
  }

  async function request<T>(path: string, o: RequestOptions = {}): Promise<ApiResult<T>> {
    const options = o.method && o.method !== 'GET' ? { ...o, idempotencyKey: o.idempotencyKey ?? generateIdempotencyKey() } : o;
    let session = o.auth === false ? null : await opts.tokens.get();
    let res = await raw(path, options, session);
    if (res.status === 401 && session) {
      session = await refresh(session);
      if (session) res = await raw(path, options, session);
      else {
        await opts.tokens.clear();
        opts.onSessionExpired?.();
      }
    }
    return parse<T>(res);
  }

  return {
    request,
    get: async <T>(path: string) => (await request<T>(path)).data,
    send: async <T>(method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown, idempotencyKey?: string) => (await request<T>(path, { method, body, idempotencyKey })).data,
    baseUrl: base
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;
