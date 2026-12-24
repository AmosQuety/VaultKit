import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { eq } from 'drizzle-orm';
import * as schema from '../src/db/schema';
import { signWebhook } from '../src/modules/webhooks/service';
import { addMember, as, createTestApp, seedWorkspace, uploadFile, type TestCtx } from './helpers';

describe('share links and the WhatsApp approval flow', () => {
  let ctx: TestCtx;
  before(async () => {
    ctx = await createTestApp();
  });
  after(async () => ctx.close());

  const pub = (ctx: TestCtx, method: 'GET' | 'POST', url: string, payload?: object, headers: Record<string, string> = {}) =>
    ctx.app.inject({ method, url: `/api/v1${url}`, payload, headers });

  test('admin shares a file, the client opens it without logging in and approves (Phase 1 check 4)', async () => {
    const { ws, admin } = await seedWorkspace(ctx);
    const editor = await addMember(ctx, ws.id, 'editor');
    const up = await uploadFile(ctx, editor, 'hero.png', Buffer.from('img'));
    await ctx.db.insert(schema.asset_previews).values({ asset_id: up.asset_id, size: 'md', storage_key: `${ws.id}/${up.asset_id}/previews/md.webp` });

    const share = await as(ctx, admin)('POST', '/share', { asset_id: up.asset_id, permission: 'view', expires_in: '24h', is_whatsapp: true });
    assert.equal(share.status, 201);
    const link = share.body.data;
    assert.match(link.url, /^http:\/\/web\.test\/s\/[A-Za-z0-9_-]+$/);
    assert.ok(link.whatsapp_url.startsWith('https://wa.me/?text='));
    assert.ok(decodeURIComponent(link.whatsapp_url).includes(link.url));

    const view = await pub(ctx, 'GET', `/s/${link.token}`);
    assert.equal(view.statusCode, 200, view.body);
    const data = view.json().data;
    assert.equal(data.workspace.name, ws.name);
    assert.equal(data.assets[0].name, 'hero.png');
    assert.ok(decodeURIComponent(data.assets[0].preview_url).includes('previews/md.webp'));
    assert.equal(data.assets[0].download_url, null, 'view-only links give no download');

    const act = await pub(ctx, 'POST', `/s/${link.token}/action`, { action: 'approved', name: 'Acme' });
    assert.equal(act.statusCode, 200);
    const [asset] = await ctx.db.select().from(schema.assets).where(eq(schema.assets.id, up.asset_id));
    assert.equal(asset.approval_status, 'approved');
    const events = await ctx.db.select().from(schema.approval_events).where(eq(schema.approval_events.asset_id, up.asset_id));
    assert.equal(events[0].client_name, 'Acme');
    // The uploader and admins are told (FR5).
    const notes = await ctx.db.select().from(schema.notifications).where(eq(schema.notifications.type, 'approval'));
    const recipients = new Set(notes.map((n) => n.member_id));
    assert.ok(recipients.has(editor.id) && recipients.has(admin.id));
    assert.equal(notes.filter((n) => n.member_id === admin.id).length, 1, 'no duplicate notification for the admin who made the link');

    const approvals = await as(ctx, admin)('GET', '/approvals');
    assert.equal(approvals.body.data.recent[0].action, 'approved');
  });

  test('a revision request needs a note', async () => {
    const { admin } = await seedWorkspace(ctx);
    const up = await uploadFile(ctx, admin, 'a.png', Buffer.from('a'));
    const link = (await as(ctx, admin)('POST', '/share', { asset_id: up.asset_id })).body.data;
    assert.equal((await pub(ctx, 'POST', `/s/${link.token}/action`, { action: 'revision_requested' })).statusCode, 400);
    const ok = await pub(ctx, 'POST', `/s/${link.token}/action`, { action: 'revision_requested', note: 'Bolder font please' });
    assert.equal(ok.statusCode, 200);
  });

  test('password-protected links check the password server-side', async () => {
    const { admin } = await seedWorkspace(ctx);
    const up = await uploadFile(ctx, admin, 'a.png', Buffer.from('a'));
    const link = (await as(ctx, admin)('POST', '/share', { asset_id: up.asset_id, password: 'open sesame' })).body.data;
    assert.equal(link.password_protected, true);
    const none = await pub(ctx, 'GET', `/s/${link.token}`);
    assert.equal(none.statusCode, 401);
    assert.equal(none.json().error.code, 'PASSWORD_REQUIRED');
    const wrong = await pub(ctx, 'GET', `/s/${link.token}`, undefined, { 'x-share-password': 'nope' });
    assert.equal(wrong.json().error.code, 'INVALID_PASSWORD');
    assert.equal((await pub(ctx, 'GET', `/s/${link.token}`, undefined, { 'x-share-password': 'open sesame' })).statusCode, 200);
    assert.equal((await pub(ctx, 'POST', `/s/${link.token}/action`, { action: 'approved' })).statusCode, 401);
    const [row] = await ctx.db.select().from(schema.share_links).where(eq(schema.share_links.id, link.id));
    assert.ok(row.password_hash?.startsWith('scrypt$'), 'only a hash is stored');
  });

  test('download links count downloads and single-use links stop after one', async () => {
    const { admin } = await seedWorkspace(ctx);
    const up = await uploadFile(ctx, admin, 'doc.txt', Buffer.from('the file'), { type: 'text/plain' });
    const link = (await as(ctx, admin)('POST', '/share', { asset_id: up.asset_id, permission: 'download', single_use: true })).body.data;
    const view = (await pub(ctx, 'GET', `/s/${link.token}`)).json().data;
    const dl = view.assets[0].download_url.replace('http://api.test', '');
    const first = await ctx.app.inject({ method: 'GET', url: dl });
    assert.equal(first.statusCode, 302);
    const file = await ctx.app.inject({ method: 'GET', url: String(first.headers.location).replace('http://api.test', '') });
    assert.equal(file.body, 'the file');
    const second = await ctx.app.inject({ method: 'GET', url: dl });
    assert.equal(second.statusCode, 410);
    assert.equal((await pub(ctx, 'GET', `/s/${link.token}`)).statusCode, 410);
  });

  test('expired and revoked links answer 410', async () => {
    const { admin } = await seedWorkspace(ctx);
    const up = await uploadFile(ctx, admin, 'a.png', Buffer.from('a'));
    const link = (await as(ctx, admin)('POST', '/share', { asset_id: up.asset_id, expires_in: '1h' })).body.data;
    await ctx.db.update(schema.share_links).set({ expires_at: new Date(Date.now() - 1000) }).where(eq(schema.share_links.id, link.id));
    assert.equal((await pub(ctx, 'GET', `/s/${link.token}`)).json().error.code, 'LINK_EXPIRED');

    const link2 = (await as(ctx, admin)('POST', '/share', { asset_id: up.asset_id })).body.data;
    assert.equal((await as(ctx, admin)('DELETE', `/share/${link2.id}`)).status, 200);
    assert.equal((await pub(ctx, 'GET', `/s/${link2.token}`)).json().error.code, 'LINK_REVOKED');
    assert.equal((await pub(ctx, 'GET', '/s/doesnotexist123')).statusCode, 404);
  });

  test('deleting a file turns off its links', async () => {
    const { admin } = await seedWorkspace(ctx);
    const up = await uploadFile(ctx, admin, 'a.png', Buffer.from('a'));
    const link = (await as(ctx, admin)('POST', '/share', { asset_id: up.asset_id })).body.data;
    await as(ctx, admin)('DELETE', `/assets/${up.asset_id}`);
    assert.equal((await pub(ctx, 'GET', `/s/${link.token}`)).statusCode, 410);
  });

  test('folder links show every file and take an asset_id for approvals', async () => {
    const { admin } = await seedWorkspace(ctx);
    const col = (await as(ctx, admin)('POST', '/collections', { name: 'Batch' })).body.data;
    const a = await uploadFile(ctx, admin, 'a.png', Buffer.from('a'), { collection_id: col.id });
    await uploadFile(ctx, admin, 'b.png', Buffer.from('b'), { collection_id: col.id });
    const link = (await as(ctx, admin)('POST', '/share', { collection_id: col.id })).body.data;
    const view = (await pub(ctx, 'GET', `/s/${link.token}`)).json().data;
    assert.equal(view.collection.name, 'Batch');
    assert.equal(view.assets.length, 2);
    assert.equal((await pub(ctx, 'POST', `/s/${link.token}/action`, { action: 'approved' })).statusCode, 400);
    assert.equal((await pub(ctx, 'POST', `/s/${link.token}/action`, { action: 'approved', asset_id: a.asset_id })).statusCode, 200);
  });

  test('the free plan allows 5 active links', async () => {
    const { admin } = await seedWorkspace(ctx);
    const up = await uploadFile(ctx, admin, 'a.png', Buffer.from('a'));
    for (let i = 0; i < 5; i++) assert.equal((await as(ctx, admin)('POST', '/share', { asset_id: up.asset_id })).status, 201);
    const sixth = await as(ctx, admin)('POST', '/share', { asset_id: up.asset_id });
    assert.equal(sixth.status, 409);
    assert.equal(sixth.body.error.code, 'PLAN_LIMIT_REACHED');
  });

  test('viewers cannot create links; only the creator or an admin can revoke', async () => {
    const { ws, admin } = await seedWorkspace(ctx, { plan: 'pro' });
    const viewer = await addMember(ctx, ws.id, 'viewer');
    const editor = await addMember(ctx, ws.id, 'editor');
    const other = await addMember(ctx, ws.id, 'editor');
    const up = await uploadFile(ctx, admin, 'a.png', Buffer.from('a'));
    assert.equal((await as(ctx, viewer)('POST', '/share', { asset_id: up.asset_id })).status, 403);
    const link = (await as(ctx, editor)('POST', '/share', { asset_id: up.asset_id })).body.data;
    assert.equal((await as(ctx, other)('DELETE', `/share/${link.id}`)).status, 403);
    assert.equal((await as(ctx, admin)('DELETE', `/share/${link.id}`)).status, 200);
  });
});

describe('notifications and webhooks', () => {
  let ctx: TestCtx;
  before(async () => {
    ctx = await createTestApp();
  });
  after(async () => ctx.close());

  test('list, count unread, mark read, and preferences silence a type', async () => {
    const { admin } = await seedWorkspace(ctx);
    const call = as(ctx, admin);
    const up = await uploadFile(ctx, admin, 'a.png', Buffer.from('a'));
    const link = (await call('POST', '/share', { asset_id: up.asset_id })).body.data;
    await ctx.app.inject({ method: 'POST', url: `/api/v1/s/${link.token}/action`, payload: { action: 'approved' } });
    const list = await call('GET', '/notifications');
    assert.equal(list.body.meta.unread, 1);
    assert.equal(list.body.data[0].type, 'approval');
    await call('POST', '/notifications/read', { notification_ids: [list.body.data[0].id] });
    assert.equal((await call('GET', '/notifications?unread_only=true')).body.data.length, 0);

    assert.equal((await call('PUT', '/notifications/preferences', { approval: false })).body.data.approval, false);
    const link2 = (await call('POST', '/share', { asset_id: up.asset_id })).body.data;
    await ctx.app.inject({ method: 'POST', url: `/api/v1/s/${link2.token}/action`, payload: { action: 'approved' } });
    assert.equal((await call('GET', '/notifications')).body.meta.unread, 0);
  });

  test('push tokens get push messages', async () => {
    const { ws, admin } = await seedWorkspace(ctx);
    await as(ctx, admin)('POST', '/notifications/push-tokens', { token: 'ExponentPushToken[abc123xyz]', platform: 'android' });
    const up = await uploadFile(ctx, admin, 'a.png', Buffer.from('a'));
    const link = (await as(ctx, admin)('POST', '/share', { asset_id: up.asset_id })).body.data;
    await ctx.app.inject({ method: 'POST', url: `/api/v1/s/${link.token}/action`, payload: { action: 'approved', name: 'Kato' } });
    const push = ctx.notifier.pushes.find((p) => p.message.title.includes('Kato'));
    assert.ok(push);
    assert.deepEqual(push!.tokens, ['ExponentPushToken[abc123xyz]']);
    void ws;
  });

  test('webhooks are admin-only, return the secret once and sign payloads', async () => {
    const { ws, admin } = await seedWorkspace(ctx);
    const editor = await addMember(ctx, ws.id, 'editor');
    assert.equal((await as(ctx, editor)('POST', '/webhooks', { url: 'https://crm.test/hook', events: ['asset.approved'] })).status, 403);
    const created = await as(ctx, admin)('POST', '/webhooks', { url: 'https://crm.test/hook', events: ['asset.approved'] });
    assert.equal(created.status, 201);
    assert.match(created.body.data.secret, /^whsec_/);
    const [row] = await ctx.db.select().from(schema.webhook_endpoints).where(eq(schema.webhook_endpoints.id, created.body.data.id));
    assert.ok(row.secret.startsWith('enc:v1:'), 'secret is encrypted at rest');
    const list = await as(ctx, admin)('GET', '/webhooks');
    assert.equal(list.body.data[0].secret, undefined);
    assert.match(signWebhook('k', 1, '{}'), /^sha256=[0-9a-f]{64}$/);
  });
});

describe('workspaces and members', () => {
  let ctx: TestCtx;
  before(async () => {
    ctx = await createTestApp();
  });
  after(async () => ctx.close());

  test('creating a workspace checks the AuthHub client, registers the creator as admin and encrypts the secret (Phase 1 check 1)', async () => {
    ctx.authhub.validClients.set('client_new', 'secret_new');
    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/workspaces',
      payload: { name: 'Agency Alpha', slug: 'agency-alpha', email: 'Owner@Agency.co', password: 'longpassword', authhub_tenant_id: 'tenant_new', authhub_client_id: 'client_new', authhub_client_secret: 'secret_new' }
    });
    assert.equal(res.statusCode, 201, res.body);
    const data = res.json().data;
    assert.equal(data.workspace.slug, 'agency-alpha');
    assert.equal(data.member.role, 'admin');
    assert.equal(data.member.email, 'owner@agency.co');
    assert.equal(JSON.stringify(data).includes('secret_new'), false, 'the secret is never sent back');
    const [ws] = await ctx.db.select().from(schema.workspaces).where(eq(schema.workspaces.slug, 'agency-alpha'));
    assert.ok(ws.authhub_client_secret?.startsWith('enc:v1:'));
    assert.equal(ctx.deps.secrets.decrypt(ws.authhub_client_secret!), 'secret_new');

    const dupe = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/workspaces',
      payload: { name: 'Again', slug: 'agency-alpha', email: 'x@y.co', password: 'longpassword', authhub_tenant_id: 't2', authhub_client_id: 'c2', authhub_client_secret: 's2' }
    });
    assert.equal(dupe.statusCode, 409);
    const badSecret = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/workspaces',
      payload: { name: 'Bad', slug: 'bad-secret', email: 'x@y.co', password: 'longpassword', authhub_tenant_id: 't3', authhub_client_id: 'client_new2', authhub_client_secret: 'wrong' }
    });
    assert.equal(badSecret.statusCode, 400);
  });

  test('workspace details include storage use and plan limits', async () => {
    const { ws, admin } = await seedWorkspace(ctx);
    await uploadFile(ctx, admin, 'a.png', Buffer.from('abcd'));
    const res = await as(ctx, admin)('GET', `/workspaces/${ws.id}`);
    assert.equal(res.body.data.storage_used_bytes, 4);
    assert.equal(res.body.data.member_count, 1);
    assert.equal(res.body.data.limits.members, 3);
    assert.equal(res.body.data.pending_approval_count, 1);
    const other = await seedWorkspace(ctx);
    assert.equal((await as(ctx, admin)('GET', `/workspaces/${other.ws.id}`)).status, 403);
  });

  test('invites respect the plan member limit and admins manage roles', async () => {
    const { ws, admin } = await seedWorkspace(ctx);
    const call = as(ctx, admin);
    assert.equal((await call('POST', `/workspaces/${ws.id}/members/invite`, { email: 'a@x.co', role: 'editor' })).status, 200);
    assert.equal((await call('POST', `/workspaces/${ws.id}/members/invite`, { email: 'b@x.co', role: 'viewer' })).status, 200);
    const third = await call('POST', `/workspaces/${ws.id}/members/invite`, { email: 'c@x.co', role: 'viewer' });
    assert.equal(third.status, 409);
    assert.equal(third.body.error.code, 'PLAN_LIMIT_REACHED');
    // Re-inviting the same address refreshes the invite rather than using a seat.
    assert.equal((await call('POST', `/workspaces/${ws.id}/members/invite`, { email: 'a@x.co', role: 'viewer' })).status, 200);
    const invites = await call('GET', `/workspaces/${ws.id}/invites`);
    assert.equal(invites.body.data.length, 2);
    assert.equal((await call('DELETE', `/workspaces/${ws.id}/invites/${invites.body.data[0].id}`)).status, 200);
    assert.equal((await call('GET', `/workspaces/${ws.id}/invites`)).body.data.length, 1);
  });

  test('the last admin cannot be demoted or removed; editors cannot manage members', async () => {
    const { ws, admin } = await seedWorkspace(ctx, { plan: 'pro' });
    const editor = await addMember(ctx, ws.id, 'editor');
    const call = as(ctx, admin);
    assert.equal((await call('PATCH', `/workspaces/${ws.id}/members/${admin.id}`, { role: 'editor' })).status, 409);
    assert.equal((await as(ctx, editor)('PATCH', `/workspaces/${ws.id}/members/${admin.id}`, { role: 'viewer' })).status, 403);
    assert.equal((await call('PATCH', `/workspaces/${ws.id}/members/${editor.id}`, { role: 'admin' })).status, 200);
    assert.equal((await call('PATCH', `/workspaces/${ws.id}/members/${admin.id}`, { role: 'viewer' })).status, 200);
    const members = await as(ctx, editor)('GET', `/workspaces/${ws.id}/members`);
    assert.equal(members.body.data.length, 2);
    assert.equal((await as(ctx, editor)('DELETE', `/workspaces/${ws.id}/members/${admin.id}`)).status, 200);
  });

  test('rate limiting answers 429 with headers', async () => {
    const limited = await createTestApp({ RATE_LIMIT_WINDOW_MS: '60000' });
    try {
      const { ws, admin } = await seedWorkspace(limited);
      // Free plan: 50 upload inits a minute per workspace.
      let last;
      for (let i = 0; i < 51; i++) last = await as(limited, admin)('POST', '/assets/upload/init', { filename: `f${i}.txt`, file_type: 'text/plain', size_bytes: 1 });
      assert.equal(last!.status, 429);
      assert.equal(last!.body.error.code, 'RATE_LIMITED');
      assert.ok(last!.headers['retry-after']);
      void ws;
    } finally {
      await limited.close();
    }
  });
});
