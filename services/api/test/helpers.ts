import path from 'node:path';
import os from 'node:os';
import { mkdtempSync, rmSync } from 'node:fs';
import { createSign, generateKeyPairSync, randomUUID, createHash } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { LocalStorageAdapter } from '@vaultkit/storage-adapter';
import { buildApp } from '../src/app';
import { loadConfig } from '../src/config';
import type { AppDeps } from '../src/deps';
import type { Db } from '../src/db/client';
import * as schema from '../src/db/schema';
import { MemoryKV } from '../src/lib/kv';
import { InMemoryQueue } from '../src/lib/queue';
import { createSecretBox } from '../src/lib/crypto';
import { createJwksVerifier } from '../src/auth/tokens';
import type { AuthHubClient, AuthHubTokenResponse } from '../src/modules/auth/authhub.client';
import type { Notifier, PushMessage } from '../src/modules/notifications/notifier';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const KID = 'test-key';
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: KID, alg: 'RS256', use: 'sig' };

/** Signs a JWT the way AuthHub does (RS256 with a kid). */
export function signJwt(claims: Record<string, unknown>, opts: { expiresIn?: number; key?: typeof privateKey; kid?: string } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: opts.kid ?? KID })).toString('base64url');
  const body = Buffer.from(JSON.stringify({ iat: now, exp: now + (opts.expiresIn ?? 900), iss: 'http://authhub.test', ...claims })).toString('base64url');
  const sig = createSign('RSA-SHA256').update(`${header}.${body}`).sign(opts.key ?? privateKey).toString('base64url');
  return `${header}.${body}.${sig}`;
}

/** An AuthHub-style access token: `scopes` array, no client_id (as AuthHub issues them today). */
export function accessToken(sub: string, scopes: string[] = ['openid', 'profile', 'email', 'files:read', 'files:upload', 'files:delete', 'workspace:manage'], opts: { expiresIn?: number } = {}) {
  return signJwt({ sub, sid: randomUUID(), roles: ['USER'], scopes }, opts);
}

export class FakeAuthHub implements AuthHubClient {
  users = new Map<string, { email: string; userId: string; clientId: string }>();
  codes = new Map<string, { sub: string; email: string; clientId: string; verified: boolean; scopes?: string[] }>();
  validClients = new Map<string, string>();
  lastExchange: Record<string, unknown> | null = null;
  revoked: string[] = [];

  authorizeUrl(input: { clientId: string; redirectUri: string; scope: string; state: string; codeChallenge: string; nonce?: string }) {
    const u = new URL('http://authhub.test/api/v1/oauth/authorize');
    for (const [k, v] of Object.entries({ client_id: input.clientId, redirect_uri: input.redirectUri, scope: input.scope, state: input.state, code_challenge: input.codeChallenge, code_challenge_method: 'S256', nonce: input.nonce ?? '' })) u.searchParams.set(k, v);
    return u.toString();
  }
  async exchangeCode(input: { code: string; state: string; clientId: string; clientSecret?: string | null; redirectUri: string; codeVerifier: string }): Promise<AuthHubTokenResponse> {
    this.lastExchange = input;
    const c = this.codes.get(input.code);
    if (!c || c.clientId !== input.clientId) {
      const { AppError } = await import('../src/lib/errors');
      throw new AppError(401, 'INVALID_TOKEN', 'invalid_grant');
    }
    return {
      access_token: accessToken(c.sub, c.scopes),
      refresh_token: signJwt({ sub: c.sub, type: 'refresh' }, { expiresIn: 7 * 86400 }),
      id_token: signJwt({ sub: c.sub, aud: input.clientId, email: c.email, email_verified: c.verified, name: c.email.split('@')[0], nonce: this.nonce }),
      token_type: 'Bearer',
      expires_in: 900
    };
  }
  nonce: string | undefined;
  async refresh(input: { refreshToken: string; clientId: string }): Promise<AuthHubTokenResponse> {
    const parts = input.refreshToken.split('.');
    const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
    // Mirrors AuthHub today: refreshed access tokens carry no scopes.
    return { access_token: accessToken(claims.sub, []), refresh_token: signJwt({ sub: claims.sub, type: 'refresh' }), token_type: 'Bearer', expires_in: 900 };
  }
  async revoke(token: string) {
    this.revoked.push(token);
  }
  async verifyClientCredentials(input: { clientId: string; clientSecret: string }) {
    return this.validClients.get(input.clientId) === input.clientSecret;
  }
  async registerUser(input: { clientId: string; email: string }) {
    const userId = `user_${createHash('sha1').update(input.clientId + input.email).digest('hex').slice(0, 12)}`;
    this.users.set(userId, { email: input.email, userId, clientId: input.clientId });
    return { userId };
  }
}

export class CapturingNotifier implements Notifier {
  pushes: { tokens: string[]; message: PushMessage }[] = [];
  async push(tokens: string[], message: PushMessage) {
    this.pushes.push({ tokens, message });
  }
}

export async function createTestDb(): Promise<{ db: Db; pg: PGlite }> {
  const pg = new PGlite();
  const db = drizzle(pg, { schema });
  await migrate(db, { migrationsFolder: path.resolve(__dirname, '../src/db/migrations') });
  return { db: db as unknown as Db, pg };
}

export async function createTestApp(env: Record<string, string> = {}) {
  const { db, pg } = await createTestDb();
  const storageDir = mkdtempSync(path.join(os.tmpdir(), 'vk-api-'));
  const config = loadConfig({
    NODE_ENV: 'test',
    API_BASE_URL: 'http://api.test',
    WEB_APP_URL: 'http://web.test',
    DATABASE_URL: 'pglite://memory',
    AUTHHUB_BASE_URL: 'http://authhub.test/api/v1',
    ENCRYPTION_KEY: 'a'.repeat(64),
    STORAGE_PROVIDER: 'local',
    LOCAL_STORAGE_DIR: storageDir,
    ...env
  });
  const authhub = new FakeAuthHub();
  const queue = new InMemoryQueue();
  const notifier = new CapturingNotifier();
  const kv = new MemoryKV();
  const deps: AppDeps = {
    config,
    db,
    kv,
    queue,
    storage: new LocalStorageAdapter({ storageDir, apiBaseUrl: config.apiBaseUrl, signingSecret: config.storageSigningSecret }),
    verifyToken: createJwksVerifier({ jwksUrl: 'http://authhub.test/jwks', fetchImpl: (async () => new Response(JSON.stringify({ keys: [jwk] }))) as typeof fetch }),
    authhub,
    secrets: createSecretBox(config.encryptionKey),
    notifier
  };
  const app = await buildApp(deps, { logger: false });
  const close = async () => {
    await app.close();
    await pg.close();
    rmSync(storageDir, { recursive: true, force: true });
  };
  return { app, deps, db, authhub, queue, notifier, kv, close };
}

export type TestCtx = Awaited<ReturnType<typeof createTestApp>>;

let counter = 0;
/** Inserts a workspace and its admin straight into the database. */
export async function seedWorkspace(ctx: TestCtx, opts: { slug?: string; plan?: string; quota?: number } = {}) {
  counter += 1;
  const slug = opts.slug ?? `ws-${counter}-${randomUUID().slice(0, 6)}`;
  const [ws] = await ctx.db
    .insert(schema.workspaces)
    .values({
      name: `Workspace ${slug}`,
      slug,
      authhub_tenant_id: `tenant_${slug}`,
      authhub_client_id: `client_${slug}`,
      authhub_client_secret: ctx.deps.secrets.encrypt('secret'),
      plan: opts.plan ?? 'free',
      storage_quota_bytes: opts.quota ?? 2 * 1024 ** 3
    })
    .returning();
  const admin = await addMember(ctx, ws.id, 'admin');
  return { ws, admin };
}

export async function addMember(ctx: TestCtx, workspaceId: string, role: 'admin' | 'editor' | 'viewer', email?: string) {
  counter += 1;
  const sub = `user_${counter}_${randomUUID().slice(0, 8)}`;
  const [m] = await ctx.db
    .insert(schema.workspace_members)
    .values({ workspace_id: workspaceId, authhub_user_id: sub, email: email ?? `${sub}@example.com`, display_name: `Member ${counter}`, role, joined_at: new Date() })
    .returning();
  const token = accessToken(sub);
  return { ...m, sub, token };
}

export type Member = Awaited<ReturnType<typeof addMember>>;

/** Request helper: adds auth, workspace and a fresh Idempotency-Key unless told not to. */
export function as(ctx: TestCtx, member: { token: string; workspace_id: string }) {
  return async (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body?: unknown, headers: Record<string, string> = {}) => {
    const h: Record<string, string> = { authorization: `Bearer ${member.token}`, 'x-workspace-id': member.workspace_id, ...headers };
    if (method !== 'GET' && !('idempotency-key' in headers)) h['idempotency-key'] = randomUUID();
    if (headers['idempotency-key'] === '') delete h['idempotency-key'];
    const isBuffer = Buffer.isBuffer(body);
    if (isBuffer) h['content-type'] = 'application/octet-stream';
    const res = await ctx.app.inject({ method, url: `/api/v1${url}`, headers: h, payload: isBuffer ? (body as Buffer) : (body as object | undefined) });
    let json: any = null;
    try {
      json = res.json();
    } catch {
      /* not JSON */
    }
    return { status: res.statusCode, body: json, headers: res.headers, raw: res };
  };
}

/** Uploads a buffer through init -> chunks -> complete and returns the complete response. */
export async function uploadFile(ctx: TestCtx, member: Member, name: string, data: Buffer, opts: { type?: string; collection_id?: string | null; asset_id?: string } = {}) {
  const call = as(ctx, member);
  const init = await call('POST', '/assets/upload/init', {
    filename: name,
    file_type: opts.type ?? 'image/png',
    size_bytes: data.length,
    collection_id: opts.collection_id ?? null,
    ...(opts.asset_id ? { asset_id: opts.asset_id } : {})
  });
  if (init.status !== 201) throw new Error(`init failed: ${JSON.stringify(init.body)}`);
  const { session_id, chunk_size_bytes, total_chunks } = init.body.data;
  for (let i = 0; i < total_chunks; i++) {
    const r = await call('PUT', `/assets/upload/${session_id}/chunk/${i}`, data.subarray(i * chunk_size_bytes, (i + 1) * chunk_size_bytes));
    if (r.status !== 200) throw new Error(`chunk ${i} failed: ${JSON.stringify(r.body)}`);
  }
  const done = await call('POST', `/assets/upload/${session_id}/complete`);
  if (done.status !== 201) throw new Error(`complete failed: ${JSON.stringify(done.body)}`);
  return done.body.data as { asset_id: string; version_number: number; status: string };
}
