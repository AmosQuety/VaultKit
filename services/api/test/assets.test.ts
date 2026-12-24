import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { randomBytes, createHash, randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import * as schema from '../src/db/schema';
import { addMember, as, createTestApp, seedWorkspace, uploadFile, type TestCtx } from './helpers';

const MB = 1024 * 1024;

describe('chunked uploads', () => {
  let ctx: TestCtx;
  before(async () => {
    ctx = await createTestApp();
  });
  after(async () => ctx.close());

  test('a 5 MB image uploads in chunks, becomes an asset and queues processing (Phase 1 check 3)', async () => {
    const { ws, admin } = await seedWorkspace(ctx);
    const data = randomBytes(5 * MB);
    const done = await uploadFile(ctx, admin, 'hero banner.png', data);
    assert.equal(done.version_number, 1);
    const [asset] = await ctx.db.select().from(schema.assets).where(eq(schema.assets.id, done.asset_id));
    assert.equal(asset.size_bytes, data.length);
    assert.equal(asset.content_hash, createHash('sha256').update(data).digest('hex'));
    assert.equal(asset.status, 'processing');
    assert.equal(asset.storage_key, `${ws.id}/${asset.id}/hero_banner.png`);
    assert.deepEqual((await ctx.deps.storage.download(asset.storage_key)).equals(data), true);
    const jobs = ctx.queue.jobs.filter((j) => j.data.assetId === asset.id).map((j) => j.name);
    assert.deepEqual(jobs, ['blurhash', 'thumbnail', 'metadata']);
    const [w] = await ctx.db.select().from(schema.workspaces).where(eq(schema.workspaces.id, ws.id));
    assert.equal(w.storage_used_bytes, data.length);
  });

  test('upload init without Idempotency-Key gives 400 (Phase 1 check 9)', async () => {
    const { admin } = await seedWorkspace(ctx);
    const res = await as(ctx, admin)('POST', '/assets/upload/init', { filename: 'a.png', file_type: 'image/png', size_bytes: 10 }, { 'idempotency-key': '' });
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'MISSING_IDEMPOTENCY_KEY');
  });

  test('the same Idempotency-Key returns the cached response and makes no duplicate (Phase 1 check 6)', async () => {
    const { admin } = await seedWorkspace(ctx);
    const call = as(ctx, admin);
    const key = randomUUID();
    const body = { filename: 'a.png', file_type: 'image/png', size_bytes: 10 };
    const first = await call('POST', '/assets/upload/init', body, { 'idempotency-key': key });
    const second = await call('POST', '/assets/upload/init', body, { 'idempotency-key': key });
    assert.equal(first.status, 201);
    assert.equal(second.status, 201);
    assert.equal(second.headers['idempotent-replayed'], 'true');
    assert.equal(second.body.data.session_id, first.body.data.session_id);
    const sessions = await ctx.db.select().from(schema.upload_sessions).where(eq(schema.upload_sessions.member_id, admin.id));
    assert.equal(sessions.length, 1);
    const reused = await call('POST', '/assets/upload/init', { ...body, size_bytes: 11 }, { 'idempotency-key': key });
    assert.equal(reused.status, 422);
    assert.equal(reused.body.error.code, 'IDEMPOTENCY_KEY_REUSED');
  });

  test('a completed upload replayed with its key does not create a second asset', async () => {
    const { admin } = await seedWorkspace(ctx);
    const call = as(ctx, admin);
    const init = await call('POST', '/assets/upload/init', { filename: 'x.txt', file_type: 'text/plain', size_bytes: 3 });
    const sid = init.body.data.session_id;
    await call('PUT', `/assets/upload/${sid}/chunk/0`, Buffer.from('abc'));
    const key = randomUUID();
    const a = await call('POST', `/assets/upload/${sid}/complete`, undefined, { 'idempotency-key': key });
    const b = await call('POST', `/assets/upload/${sid}/complete`, undefined, { 'idempotency-key': key });
    const c = await call('POST', `/assets/upload/${sid}/complete`); // new key: still the same asset
    assert.equal(a.body.data.asset_id, b.body.data.asset_id);
    assert.equal(a.body.data.asset_id, c.body.data.asset_id);
    const rows = await ctx.db.select().from(schema.assets).where(eq(schema.assets.uploaded_by, admin.id));
    assert.equal(rows.length, 1);
  });

  test('an interrupted upload resumes from the chunks the server already has', async () => {
    const { admin } = await seedWorkspace(ctx);
    const call = as(ctx, admin);
    const data = randomBytes(3 * 512 * 1024 + 100);
    const init = await call('POST', '/assets/upload/init', { filename: 'big.bin', file_type: 'application/octet-stream', size_bytes: data.length, total_chunks: 4 });
    const sid = init.body.data.session_id;
    const size = init.body.data.chunk_size_bytes;
    await call('PUT', `/assets/upload/${sid}/chunk/0`, data.subarray(0, size));
    await call('PUT', `/assets/upload/${sid}/chunk/2`, data.subarray(2 * size, 3 * size));
    const early = await call('POST', `/assets/upload/${sid}/complete`);
    assert.equal(early.status, 409);
    assert.deepEqual(early.body.error.details.missing_chunks, [1, 3]);
    const status = await call('GET', `/assets/upload/${sid}`);
    assert.deepEqual(status.body.data.uploaded_chunk_indexes, [0, 2]);
    await call('PUT', `/assets/upload/${sid}/chunk/1`, data.subarray(size, 2 * size));
    await call('PUT', `/assets/upload/${sid}/chunk/3`, data.subarray(3 * size));
    const done = await call('POST', `/assets/upload/${sid}/complete`);
    assert.equal(done.status, 201);
    const [asset] = await ctx.db.select().from(schema.assets).where(eq(schema.assets.id, done.body.data.asset_id));
    assert.equal(asset.content_hash, createHash('sha256').update(data).digest('hex'));
  });

  test('a damaged chunk is refused by its checksum and wrong sizes are refused', async () => {
    const { admin } = await seedWorkspace(ctx);
    const call = as(ctx, admin);
    const init = await call('POST', '/assets/upload/init', { filename: 'x.txt', file_type: 'text/plain', size_bytes: 5 });
    const sid = init.body.data.session_id;
    const bad = await call('PUT', `/assets/upload/${sid}/chunk/0`, Buffer.from('hello'), { 'x-chunk-checksum': 'md5:00000000000000000000000000000000' });
    assert.equal(bad.status, 422);
    const md5 = createHash('md5').update('hello').digest('hex');
    const good = await call('PUT', `/assets/upload/${sid}/chunk/0`, Buffer.from('hello'), { 'x-chunk-checksum': `md5:${md5}` });
    assert.equal(good.status, 200);
    const wrongSize = await call('PUT', `/assets/upload/${sid}/chunk/0`, Buffer.from('hi'));
    assert.equal(wrongSize.status, 400);
    const outOfRange = await call('PUT', `/assets/upload/${sid}/chunk/5`, Buffer.from('hello'));
    assert.equal(outOfRange.status, 400);
  });

  test('a content_hash that does not match fails the upload', async () => {
    const { admin } = await seedWorkspace(ctx);
    const call = as(ctx, admin);
    const init = await call('POST', '/assets/upload/init', { filename: 'x.txt', file_type: 'text/plain', size_bytes: 3, content_hash: `sha256:${'0'.repeat(64)}` });
    const sid = init.body.data.session_id;
    await call('PUT', `/assets/upload/${sid}/chunk/0`, Buffer.from('abc'));
    const done = await call('POST', `/assets/upload/${sid}/complete`);
    assert.equal(done.status, 422);
  });

  test('storage quota is enforced with QUOTA_EXCEEDED and admins hear about 80%', async () => {
    const { admin } = await seedWorkspace(ctx, { quota: 1000 });
    const call = as(ctx, admin);
    const tooBig = await call('POST', '/assets/upload/init', { filename: 'a.bin', file_type: 'application/octet-stream', size_bytes: 1001 });
    assert.equal(tooBig.status, 409);
    assert.equal(tooBig.body.error.code, 'QUOTA_EXCEEDED');
    await uploadFile(ctx, admin, 'a.bin', randomBytes(850), { type: 'application/octet-stream' });
    const notes = await ctx.db.select().from(schema.notifications).where(eq(schema.notifications.member_id, admin.id));
    assert.ok(notes.some((n) => n.type === 'quota_warning'));
  });

  test('viewers cannot upload', async () => {
    const { ws } = await seedWorkspace(ctx);
    const viewer = await addMember(ctx, ws.id, 'viewer');
    const res = await as(ctx, viewer)('POST', '/assets/upload/init', { filename: 'a.png', file_type: 'image/png', size_bytes: 10 });
    assert.equal(res.status, 403);
  });

  test('uploading a new version keeps history and resets approval', async () => {
    const { admin } = await seedWorkspace(ctx);
    const v1 = await uploadFile(ctx, admin, 'logo.png', Buffer.from('version one'));
    await ctx.db.update(schema.assets).set({ approval_status: 'approved' }).where(eq(schema.assets.id, v1.asset_id));
    const v2 = await uploadFile(ctx, admin, 'logo.png', Buffer.from('version two!'), { asset_id: v1.asset_id });
    assert.equal(v2.asset_id, v1.asset_id);
    assert.equal(v2.version_number, 2);
    const detail = await as(ctx, admin)('GET', `/assets/${v1.asset_id}`);
    assert.equal(detail.body.data.version_number, 2);
    assert.equal(detail.body.data.approval_status, 'pending');
    assert.deepEqual(detail.body.data.versions.map((v: any) => v.version_number), [2, 1]);
    const old = await as(ctx, admin)('GET', `/assets/${v1.asset_id}/presign?version=1`);
    assert.equal(old.status, 200);
    const file = await ctx.app.inject({ method: 'GET', url: old.body.data.url.replace('http://api.test', '') });
    assert.equal(file.body, 'version one');
  });
});

describe('collections, assets and search', () => {
  let ctx: TestCtx;
  before(async () => {
    ctx = await createTestApp();
  });
  after(async () => ctx.close());

  test('nested folders, breadcrumbs and auto-tags from the folder path (FR3)', async () => {
    const { admin } = await seedWorkspace(ctx);
    const call = as(ctx, admin);
    const clients = await call('POST', '/collections', { name: 'Clients' });
    assert.equal(clients.status, 201);
    const acme = await call('POST', '/collections', { name: 'Acme Corp', parent_id: clients.body.data.id });
    assert.equal(acme.body.data.path, '/clients/acme-corp');
    const dupe = await call('POST', '/collections', { name: 'acme corp', parent_id: clients.body.data.id });
    assert.equal(dupe.status, 409);

    const up = await uploadFile(ctx, admin, 'poster.png', Buffer.from('poster'), { collection_id: acme.body.data.id });
    const detail = await call('GET', `/assets/${up.asset_id}`);
    assert.deepEqual(detail.body.data.tags, ['acme-corp', 'clients']);
    assert.equal(detail.body.data.collection.name, 'Acme Corp');

    const col = await call('GET', `/collections/${acme.body.data.id}`);
    assert.deepEqual(col.body.data.breadcrumbs.map((b: any) => b.name), ['Clients']);
    assert.equal(col.body.data.asset_count, 1);
    const root = await call('GET', '/collections');
    assert.equal(root.body.data[0].child_count, 1);

    // Renaming the parent rewrites the child's path.
    assert.equal((await call('PATCH', `/collections/${clients.body.data.id}`, { name: 'Customers' })).status, 200);
    const moved = await call('GET', `/collections/${acme.body.data.id}`);
    assert.equal(moved.body.data.path, '/customers/acme-corp');
    const loop = await call('PATCH', `/collections/${clients.body.data.id}`, { parent_id: acme.body.data.id });
    assert.equal(loop.status, 400);
    const notEmpty = await call('DELETE', `/collections/${clients.body.data.id}`);
    assert.equal(notEmpty.status, 409);
  });

  test('search by name, tag and type with stable cursor pagination', async () => {
    const { admin } = await seedWorkspace(ctx);
    const call = as(ctx, admin);
    for (let i = 0; i < 5; i++) await uploadFile(ctx, admin, `photo-${i}.png`, Buffer.from(`p${i}`));
    const pdf = await uploadFile(ctx, admin, 'brief.pdf', Buffer.from('%PDF'), { type: 'application/pdf' });
    await call('PATCH', `/assets/${pdf.asset_id}`, { tags: ['Q1 Campaign', 'brief'] });

    const page1 = await call('GET', '/assets?type=image&limit=2&sort=name&order=asc');
    assert.deepEqual(page1.body.data.map((a: any) => a.name), ['photo-0.png', 'photo-1.png']);
    assert.equal(page1.body.meta.hasMore, true);
    const page2 = await call('GET', `/assets?type=image&limit=2&sort=name&order=asc&cursor=${page1.body.meta.cursor}`);
    assert.deepEqual(page2.body.data.map((a: any) => a.name), ['photo-2.png', 'photo-3.png']);
    const page3 = await call('GET', `/assets?type=image&limit=2&sort=name&order=asc&cursor=${page2.body.meta.cursor}`);
    assert.deepEqual(page3.body.data.map((a: any) => a.name), ['photo-4.png']);
    assert.equal(page3.body.meta.hasMore, false);

    assert.deepEqual((await call('GET', '/assets?q=brief')).body.data.map((a: any) => a.name), ['brief.pdf']);
    assert.deepEqual((await call('GET', '/assets?tag=q1-campaign')).body.data.map((a: any) => a.name), ['brief.pdf']);
    assert.deepEqual((await call('GET', '/assets?type=document')).body.data.map((a: any) => a.name), ['brief.pdf']);
    const tags = await call('GET', '/tags');
    assert.deepEqual(tags.body.data.map((t: any) => t.name), ['brief', 'q1-campaign']);
  });

  test('stale writes are refused with 409 CONFLICT', async () => {
    const { admin } = await seedWorkspace(ctx);
    const up = await uploadFile(ctx, admin, 'a.png', Buffer.from('a'));
    const call = as(ctx, admin);
    assert.equal((await call('PATCH', `/assets/${up.asset_id}`, { name: 'b.png', version_number: 1 })).status, 200);
    const stale = await call('PATCH', `/assets/${up.asset_id}`, { name: 'c.png', version_number: 7 });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.error.code, 'CONFLICT');
  });

  test('workspaces are isolated from each other', async () => {
    const a = await seedWorkspace(ctx);
    const b = await seedWorkspace(ctx);
    const up = await uploadFile(ctx, a.admin, 'secret.png', Buffer.from('s'));
    assert.equal((await as(ctx, b.admin)('GET', `/assets/${up.asset_id}`)).status, 404);
    assert.equal((await as(ctx, b.admin)('GET', '/assets')).body.data.length, 0);
    assert.equal((await as(ctx, b.admin)('PATCH', `/assets/${up.asset_id}`, { name: 'x' })).status, 404);
  });

  test('editors delete only their own files; admins delete any; quota is released', async () => {
    const { ws, admin } = await seedWorkspace(ctx);
    const editor = await addMember(ctx, ws.id, 'editor');
    const mine = await uploadFile(ctx, editor, 'mine.png', Buffer.from('mine'));
    const theirs = await uploadFile(ctx, admin, 'theirs.png', Buffer.from('theirs'));
    assert.equal((await as(ctx, editor)('DELETE', `/assets/${theirs.asset_id}`)).status, 403);
    assert.equal((await as(ctx, editor)('DELETE', `/assets/${mine.asset_id}`)).status, 200);
    assert.equal((await as(ctx, admin)('DELETE', `/assets/${theirs.asset_id}`)).status, 200);
    assert.equal((await as(ctx, admin)('GET', `/assets/${mine.asset_id}`)).status, 404);
    const [w] = await ctx.db.select().from(schema.workspaces).where(eq(schema.workspaces.id, ws.id));
    assert.equal(w.storage_used_bytes, 0);
  });

  test('bulk move, tag and delete', async () => {
    const { admin } = await seedWorkspace(ctx);
    const call = as(ctx, admin);
    const folder = await call('POST', '/collections', { name: 'Final' });
    const ids = [];
    for (let i = 0; i < 3; i++) ids.push((await uploadFile(ctx, admin, `f${i}.png`, Buffer.from(`f${i}`))).asset_id);
    assert.equal((await call('POST', '/assets/bulk', { asset_ids: ids, action: 'move', collection_id: folder.body.data.id })).status, 200);
    assert.equal((await call('POST', '/assets/bulk', { asset_ids: ids, action: 'tag', tags: ['final'] })).status, 200);
    const inFolder = await call('GET', `/collections/${folder.body.data.id}/assets`);
    assert.equal(inFolder.body.data.length, 3);
    assert.ok(inFolder.body.data.every((a: any) => a.tags.includes('final')));
    assert.equal((await call('POST', '/assets/bulk', { asset_ids: ids.slice(0, 2), action: 'delete' })).status, 200);
    assert.equal((await call('GET', `/collections/${folder.body.data.id}/assets`)).body.data.length, 1);
    assert.equal((await call('POST', '/assets/bulk', { asset_ids: [randomUUID()], action: 'tag', tags: ['x'] })).status, 404);
  });

  test('pre-signed local file URLs work, and expire or fail when tampered with', async () => {
    const { admin } = await seedWorkspace(ctx);
    const up = await uploadFile(ctx, admin, 'note.txt', Buffer.from('hello file'), { type: 'text/plain' });
    const pre = await as(ctx, admin)('GET', `/assets/${up.asset_id}/presign`);
    const path = pre.body.data.url.replace('http://api.test', '');
    const ok = await ctx.app.inject({ method: 'GET', url: path });
    assert.equal(ok.statusCode, 200);
    assert.equal(ok.body, 'hello file');
    const tampered = await ctx.app.inject({ method: 'GET', url: path.replace(/sig=[^&]+/, 'sig=abc') });
    assert.equal(tampered.statusCode, 403);
  });
});
