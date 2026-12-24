import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { generateKeyPairSync } from 'node:crypto';
import { eq } from 'drizzle-orm';
import * as schema from '../src/db/schema';
import { accessToken, addMember, as, createTestApp, seedWorkspace, signJwt, type TestCtx } from './helpers';

describe('authentication and zero-trust checks', () => {
  let ctx: TestCtx;
  before(async () => {
    ctx = await createTestApp();
  });
  after(async () => ctx.close());

  test('health endpoints answer without a token', async () => {
    const res = await ctx.app.inject({ method: 'GET', url: '/api/v1/health' });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().database, 'ok');
  });

  test('no token gives 401', async () => {
    const res = await ctx.app.inject({ method: 'GET', url: '/api/v1/auth/me' });
    assert.equal(res.statusCode, 401);
    assert.equal(res.json().error.code, 'INVALID_TOKEN');
  });

  test('an expired token gives 401 before any workspace lookup (Phase 1 check 7)', async () => {
    const { admin } = await seedWorkspace(ctx);
    const res = await as(ctx, { ...admin, token: accessToken(admin.sub, undefined, { expiresIn: -3600 }) })('GET', '/auth/me');
    assert.equal(res.status, 401);
    assert.match(res.body.error.message, /expired/);
  });

  test('a token signed by another key gives 401', async () => {
    const { admin } = await seedWorkspace(ctx);
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const forged = signJwt({ sub: admin.sub, scopes: ['files:read'] }, { key: privateKey });
    const res = await as(ctx, { ...admin, token: forged })('GET', '/auth/me');
    assert.equal(res.status, 401);
  });

  test('a refresh token cannot be used as an access token', async () => {
    const { admin } = await seedWorkspace(ctx);
    const res = await as(ctx, { ...admin, token: signJwt({ sub: admin.sub, type: 'refresh' }) })('GET', '/auth/me');
    assert.equal(res.status, 401);
  });

  test('missing workspace gives 400 MISSING_WORKSPACE', async () => {
    const { admin } = await seedWorkspace(ctx);
    const res = await ctx.app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { authorization: `Bearer ${admin.token}` } });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().error.code, 'MISSING_WORKSPACE');
  });

  test('a valid user who is not a member gets 403 NOT_A_MEMBER', async () => {
    const a = await seedWorkspace(ctx);
    const b = await seedWorkspace(ctx);
    const res = await as(ctx, { token: a.admin.token, workspace_id: b.ws.id })('GET', '/auth/me');
    assert.equal(res.status, 403);
    assert.equal(res.body.error.code, 'NOT_A_MEMBER');
  });

  test('the workspace can be named by slug as well as id', async () => {
    const { ws, admin } = await seedWorkspace(ctx);
    const res = await as(ctx, { token: admin.token, workspace_id: ws.slug })('GET', '/auth/me');
    assert.equal(res.status, 200);
    assert.equal(res.body.data.workspace.id, ws.id);
    assert.equal(res.body.data.member.role, 'admin');
  });

  test('a removed member loses access on the very next request', async () => {
    const { ws } = await seedWorkspace(ctx);
    const editor = await addMember(ctx, ws.id, 'editor');
    assert.equal((await as(ctx, editor)('GET', '/auth/me')).status, 200);
    await ctx.db.update(schema.workspace_members).set({ deleted_at: new Date() }).where(eq(schema.workspace_members.id, editor.id));
    assert.equal((await as(ctx, editor)('GET', '/auth/me')).status, 403);
  });

  test('effective scopes are the token scopes cut down to the role', async () => {
    const { ws } = await seedWorkspace(ctx);
    const viewer = await addMember(ctx, ws.id, 'viewer');
    const me = await as(ctx, viewer)('GET', '/auth/me');
    assert.deepEqual(me.body.data.scopes, ['files:read']);
    const narrow = await as(ctx, { ...viewer, token: accessToken(viewer.sub, ['openid']) })('GET', '/auth/me');
    // A token with no VaultKit scopes (AuthHub refresh tokens today) falls back to the role.
    assert.deepEqual(narrow.body.data.scopes, ['files:read']);
  });

  test('a token without files:delete cannot delete (Phase 1 check 8)', async () => {
    const { ws } = await seedWorkspace(ctx);
    const editor = await addMember(ctx, ws.id, 'editor');
    const res = await as(ctx, { ...editor, token: accessToken(editor.sub, ['files:read', 'files:upload']) })('DELETE', '/assets/00000000-0000-4000-8000-000000000000');
    assert.equal(res.status, 403);
    assert.equal(res.body.error.code, 'INSUFFICIENT_PERMISSION');
  });
});

describe('sign-in flow with AuthHub', () => {
  let ctx: TestCtx;
  before(async () => {
    ctx = await createTestApp();
  });
  after(async () => ctx.close());

  async function startLogin(slug: string, extra = '') {
    const res = await ctx.app.inject({ method: 'GET', url: `/api/v1/auth/login?workspace=${slug}${extra}` });
    return res;
  }

  test('login redirects to AuthHub with the workspace client_id and a PKCE challenge', async () => {
    const { ws } = await seedWorkspace(ctx);
    const res = await startLogin(ws.slug);
    assert.equal(res.statusCode, 302);
    const url = new URL(res.headers.location as string);
    assert.equal(url.searchParams.get('client_id'), ws.authhub_client_id);
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
    assert.ok(url.searchParams.get('code_challenge'));
    assert.equal(url.searchParams.get('redirect_uri'), 'http://web.test/auth/callback');
  });

  test('login needs a workspace slug and a real workspace', async () => {
    assert.equal((await ctx.app.inject({ method: 'GET', url: '/api/v1/auth/login' })).statusCode, 400);
    assert.equal((await startLogin('nope')).statusCode, 404);
  });

  test('callback exchanges the code (echoing state and the client secret) and sets HttpOnly cookies', async () => {
    const { ws, admin } = await seedWorkspace(ctx);
    const res = await startLogin(ws.slug, '&return_to=/w/x');
    const url = new URL(res.headers.location as string);
    const state = url.searchParams.get('state')!;
    ctx.authhub.nonce = url.searchParams.get('nonce')!;
    ctx.authhub.codes.set('code-1', { sub: admin.sub, email: admin.email, clientId: ws.authhub_client_id, verified: true });

    const cb = await ctx.app.inject({ method: 'POST', url: '/api/v1/auth/callback', payload: { code: 'code-1', state } });
    assert.equal(cb.statusCode, 200, cb.body);
    assert.equal(ctx.authhub.lastExchange?.state, state);
    assert.equal(ctx.authhub.lastExchange?.clientSecret, 'secret');
    assert.ok(ctx.authhub.lastExchange?.codeVerifier);
    const body = cb.json();
    assert.equal(body.data.workspace.slug, ws.slug);
    assert.equal(body.data.return_to, '/w/x');
    assert.equal(body.data.access_token, undefined, 'web sign-in never returns tokens to JavaScript');
    const cookies = ([] as string[]).concat(cb.headers['set-cookie'] as string[]);
    assert.ok(cookies.some((c) => c.startsWith('vk_access=') && c.includes('HttpOnly')));
    assert.ok(cookies.some((c) => c.startsWith('vk_refresh=') && c.includes('Path=/api/v1/auth')));
    assert.ok(cookies.some((c) => c.startsWith(`vk_workspace=${ws.id}`)));

    // The state is single use.
    const again = await ctx.app.inject({ method: 'POST', url: '/api/v1/auth/callback', payload: { code: 'code-1', state } });
    assert.equal(again.statusCode, 400);
    assert.equal(again.json().error.code, 'CSRF_STATE_EXPIRED');

    // The cookies alone authenticate API calls.
    const cookieHeader = cookies.map((c) => c.split(';')[0]).join('; ');
    const me = await ctx.app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: cookieHeader } });
    assert.equal(me.statusCode, 200);
    assert.equal(me.json().data.member.id, admin.id);
  });

  test('a failed exchange keeps the state so the user can retry', async () => {
    const { ws } = await seedWorkspace(ctx);
    const state = new URL((await startLogin(ws.slug)).headers.location as string).searchParams.get('state')!;
    const bad = await ctx.app.inject({ method: 'POST', url: '/api/v1/auth/callback', payload: { code: 'wrong', state } });
    assert.equal(bad.statusCode, 401);
    assert.ok(await ctx.kv.get(`login:${state}`));
  });

  test('a pending invite becomes a membership on first sign-in with a verified email', async () => {
    const { ws, admin } = await seedWorkspace(ctx);
    const invite = await as(ctx, admin)('POST', `/workspaces/${ws.id}/members/invite`, { email: 'designer@agency.co', role: 'editor' });
    assert.equal(invite.status, 200);

    const state = new URL((await startLogin(ws.slug)).headers.location as string).searchParams.get('state')!;
    ctx.authhub.nonce = undefined;
    ctx.authhub.codes.set('code-inv', { sub: 'new-user-1', email: 'designer@agency.co', clientId: ws.authhub_client_id, verified: true });
    const cb = await ctx.app.inject({ method: 'POST', url: '/api/v1/auth/callback', payload: { code: 'code-inv', state } });
    assert.equal(cb.statusCode, 200, cb.body);
    assert.equal(cb.json().data.member.role, 'editor');
    const notes = await ctx.db.select().from(schema.notifications).where(eq(schema.notifications.member_id, admin.id));
    assert.ok(notes.some((n) => n.type === 'member_joined'));
  });

  test('an invite is not claimed with an unverified email', async () => {
    const { ws, admin } = await seedWorkspace(ctx);
    await as(ctx, admin)('POST', `/workspaces/${ws.id}/members/invite`, { email: 'someone@agency.co', role: 'viewer' });
    const state = new URL((await startLogin(ws.slug)).headers.location as string).searchParams.get('state')!;
    ctx.authhub.codes.set('code-unv', { sub: 'attacker', email: 'someone@agency.co', clientId: ws.authhub_client_id, verified: false });
    const cb = await ctx.app.inject({ method: 'POST', url: '/api/v1/auth/callback', payload: { code: 'code-unv', state } });
    assert.equal(cb.statusCode, 403);
    assert.equal(cb.json().error.code, 'NOT_A_MEMBER');
  });

  test('mobile sign-in returns tokens and refresh works with them', async () => {
    const { ws, admin } = await seedWorkspace(ctx);
    const login = await ctx.app.inject({ method: 'GET', url: `/api/v1/auth/login?workspace=${ws.slug}&platform=mobile&format=json` });
    assert.equal(login.statusCode, 200);
    const authorizeUrl = new URL(login.json().data.authorize_url);
    assert.equal(authorizeUrl.searchParams.get('redirect_uri'), 'vaultkit://auth/callback');
    const state = login.json().data.state;
    ctx.authhub.codes.set('code-m', { sub: admin.sub, email: admin.email, clientId: ws.authhub_client_id, verified: true });
    const cb = await ctx.app.inject({ method: 'POST', url: '/api/v1/auth/callback', payload: { code: 'code-m', state } });
    assert.equal(cb.statusCode, 200, cb.body);
    const { access_token, refresh_token } = cb.json().data;
    assert.ok(access_token && refresh_token);

    const refreshed = await ctx.app.inject({ method: 'POST', url: '/api/v1/auth/refresh', payload: { refresh_token, workspace: ws.slug } });
    assert.equal(refreshed.statusCode, 200, refreshed.body);
    // AuthHub drops scopes on refresh; the role still grants admin access.
    const me = await as(ctx, { token: refreshed.json().data.access_token, workspace_id: ws.id })('GET', '/auth/me');
    assert.equal(me.status, 200);
    assert.ok(me.body.data.scopes.includes('workspace:manage'));
  });

  test('mobile redirect URIs are checked against an allow list', async () => {
    const { ws } = await seedWorkspace(ctx);
    const res = await ctx.app.inject({ method: 'GET', url: `/api/v1/auth/login?workspace=${ws.slug}&platform=mobile&redirect_uri=https://evil.test/cb` });
    assert.equal(res.statusCode, 400);
  });

  test('logout clears cookies and revokes the refresh token', async () => {
    const res = await ctx.app.inject({ method: 'POST', url: '/api/v1/auth/logout', headers: { cookie: 'vk_refresh=r1' } });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(ctx.authhub.revoked, ['r1']);
    const cookies = ([] as string[]).concat(res.headers['set-cookie'] as string[]);
    assert.ok(cookies.every((c) => c.includes('Max-Age=0')));
  });

  test('same email in two workspaces signs in to each without collision (Phase 1 check 5)', async () => {
    const a = await seedWorkspace(ctx);
    const b = await seedWorkspace(ctx);
    const inA = await addMember(ctx, a.ws.id, 'editor', 'same@person.co');
    const inB = await addMember(ctx, b.ws.id, 'viewer', 'same@person.co');
    const meA = await as(ctx, inA)('GET', '/auth/me');
    const meB = await as(ctx, inB)('GET', '/auth/me');
    assert.equal(meA.body.data.workspace.id, a.ws.id);
    assert.equal(meA.body.data.member.role, 'editor');
    assert.equal(meB.body.data.workspace.id, b.ws.id);
    assert.equal(meB.body.data.member.role, 'viewer');
  });
});
