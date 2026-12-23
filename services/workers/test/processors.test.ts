import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import path from 'node:path';
import os from 'node:os';
import { mkdtempSync, rmSync } from 'node:fs';
import sharp from 'sharp';
import { eq } from 'drizzle-orm';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { LocalStorageAdapter } from '@vaultkit/storage-adapter';
import * as schema from '@vaultkit/api/dist/db/schema';
import type { Db } from '@vaultkit/api/dist/db/client';
import type { WorkerContext } from '../src/context';
import { runJob } from '../src/processors';
import { cleanupExpiredUploads, markColdAssets, recalculateQuotas, runCleanup } from '../src/maintenance';

const silent = { info() {}, warn() {}, error() {} };

describe('asset processing jobs', () => {
  let pg: PGlite;
  let ctx: WorkerContext;
  let dir: string;
  let notices: { type: string; title: string }[];
  let ws: typeof schema.workspaces.$inferSelect;
  let member: typeof schema.workspace_members.$inferSelect;

  before(async () => {
    pg = new PGlite();
    const db = drizzle(pg, { schema });
    await migrate(db, { migrationsFolder: path.resolve(__dirname, '../../api/src/db/migrations') });
    dir = mkdtempSync(path.join(os.tmpdir(), 'vk-workers-'));
    notices = [];
    ctx = { db: db as unknown as Db, storage: new LocalStorageAdapter({ storageDir: dir }), log: silent, notify: async (n) => void notices.push(n) };
    [ws] = await ctx.db.insert(schema.workspaces).values({ name: 'W', slug: 'w', authhub_tenant_id: 't', authhub_client_id: 'c' }).returning();
    [member] = await ctx.db.insert(schema.workspace_members).values({ workspace_id: ws.id, authhub_user_id: 'u', email: 'u@x.co', role: 'admin' }).returning();
  });
  after(async () => {
    await pg.close();
    rmSync(dir, { recursive: true, force: true });
  });

  async function addAsset(name: string, fileType: string, data: Buffer) {
    const id = crypto.randomUUID();
    const key = `${ws.id}/${id}/${name}`;
    await ctx.storage.upload(key, data, fileType);
    await ctx.db.insert(schema.assets).values({ id, workspace_id: ws.id, name, file_type: fileType, size_bytes: data.length, content_hash: 'x'.repeat(64), storage_key: key, uploaded_by: member.id });
    await ctx.db.insert(schema.asset_versions).values({ asset_id: id, workspace_id: ws.id, version_number: 1, size_bytes: data.length, content_hash: 'x'.repeat(64), storage_key: key, uploaded_by: member.id });
    return { assetId: id, workspaceId: ws.id, storageKey: key, fileType, filename: name, versionNumber: 1 };
  }

  test('an image gets a blur-hash, sm/md/lg WebP previews, metadata, and becomes ready (workplan 1-J)', async () => {
    const png = await sharp({ create: { width: 1600, height: 900, channels: 3, background: { r: 232, g: 120, b: 74 } } }).png().toBuffer();
    const data = await addAsset('banner.png', 'image/png', png);
    for (const name of ['blurhash', 'thumbnail', 'metadata'] as const) await runJob(ctx, name, data, { attempt: 1, maxAttempts: 3 });

    const [asset] = await ctx.db.select().from(schema.assets).where(eq(schema.assets.id, data.assetId));
    assert.equal(asset.status, 'ready');
    assert.ok(asset.blur_hash && asset.blur_hash.length >= 6);
    assert.equal((asset.metadata as any).width, 1600);
    const previews = await ctx.db.select().from(schema.asset_previews).where(eq(schema.asset_previews.asset_id, data.assetId));
    const bySize = Object.fromEntries(previews.map((p) => [p.size, p]));
    assert.equal(bySize.sm.width_px, 100);
    assert.equal(bySize.md.width_px, 400);
    assert.equal(bySize.lg.width_px, 1200);
    const sm = await ctx.storage.download(bySize.sm.storage_key);
    assert.equal((await sharp(sm).metadata()).format, 'webp');
    assert.ok(sm.length < 10 * 1024, 'the small preview stays under 10 KB (FR7)');
    assert.ok(notices.some((n) => n.type === 'upload_ready'));
    const jobs = await ctx.db.select().from(schema.processing_jobs).where(eq(schema.processing_jobs.asset_id, data.assetId));
    assert.deepEqual(jobs.map((j) => j.status).sort(), ['done', 'done', 'done']);
  });

  test('small images are not enlarged', async () => {
    const png = await sharp({ create: { width: 50, height: 40, channels: 3, background: '#fff' } }).png().toBuffer();
    const data = await addAsset('tiny.png', 'image/png', png);
    await runJob(ctx, 'thumbnail', data, { attempt: 1, maxAttempts: 3 });
    const previews = await ctx.db.select().from(schema.asset_previews).where(eq(schema.asset_previews.asset_id, data.assetId));
    assert.ok(previews.every((p) => p.width_px === 50));
  });

  test('a PDF gets a page count and a document preview', async () => {
    const pdf = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Pages /Count 3 >> endobj\n2 0 obj << /Type /Page >> endobj\n3 0 obj << /Type /Page >> endobj\n4 0 obj << /Type /Page >> endobj\n%%EOF');
    const data = await addAsset('brief.pdf', 'application/pdf', pdf);
    await runJob(ctx, 'metadata', data, { attempt: 1, maxAttempts: 3 });
    await runJob(ctx, 'pdf_preview', data, { attempt: 1, maxAttempts: 3 });
    const [asset] = await ctx.db.select().from(schema.assets).where(eq(schema.assets.id, data.assetId));
    assert.equal((asset.metadata as any).page_count, 3);
    assert.equal(asset.status, 'ready');
  });

  test('a broken image fails, retries, and after the last attempt is dead-lettered as processing_failed', async () => {
    const data = await addAsset('broken.png', 'image/png', Buffer.from('not an image'));
    await assert.rejects(() => runJob(ctx, 'thumbnail', data, { attempt: 1, maxAttempts: 3 }));
    let [job] = await ctx.db.select().from(schema.processing_jobs).where(eq(schema.processing_jobs.asset_id, data.assetId));
    assert.equal(job.status, 'failed');
    await assert.rejects(() => runJob(ctx, 'thumbnail', data, { attempt: 3, maxAttempts: 3 }));
    [job] = await ctx.db.select().from(schema.processing_jobs).where(eq(schema.processing_jobs.asset_id, data.assetId));
    assert.equal(job.status, 'dead_letter');
    const [asset] = await ctx.db.select().from(schema.assets).where(eq(schema.assets.id, data.assetId));
    assert.equal(asset.status, 'processing_failed');
    assert.ok(notices.some((n) => n.type === 'processing_failed'));
  });

  test('jobs for an older version are skipped', async () => {
    const png = await sharp({ create: { width: 10, height: 10, channels: 3, background: '#000' } }).png().toBuffer();
    const data = await addAsset('v.png', 'image/png', png);
    await ctx.db.update(schema.assets).set({ version_number: 2 }).where(eq(schema.assets.id, data.assetId));
    assert.equal(await runJob(ctx, 'blurhash', data, { attempt: 1, maxAttempts: 3 }), null);
    const [asset] = await ctx.db.select().from(schema.assets).where(eq(schema.assets.id, data.assetId));
    assert.equal(asset.blur_hash, null);
  });

  test('maintenance: expired uploads, old previews, orphans, quota and cold tier', async () => {
    const [s] = await ctx.db
      .insert(schema.upload_sessions)
      .values({ workspace_id: ws.id, member_id: member.id, idempotency_key: 'k1', filename: 'a', total_size_bytes: 1, total_chunks: 1, expires_at: new Date(Date.now() - 1000) })
      .returning();
    await ctx.storage.upload(`_uploads/${s.id}/000000`, Buffer.from('x'), 'application/octet-stream');
    await ctx.db.insert(schema.upload_chunks).values({ session_id: s.id, chunk_index: 0, size_bytes: 1 });
    assert.equal(await cleanupExpiredUploads(ctx), 1);
    assert.equal(await ctx.storage.exists(`_uploads/${s.id}/000000`), false);

    const png = await sharp({ create: { width: 20, height: 20, channels: 3, background: '#123' } }).png().toBuffer();
    const deleted = await addAsset('old.png', 'image/png', png);
    await runJob(ctx, 'thumbnail', deleted, { attempt: 1, maxAttempts: 3 });
    await ctx.db.update(schema.assets).set({ deleted_at: new Date(Date.now() - 8 * 86400_000) }).where(eq(schema.assets.id, deleted.assetId));
    await ctx.storage.upload(`${ws.id}/${crypto.randomUUID()}/stray.bin`, Buffer.from('orphan'), 'application/octet-stream');
    const result = await runCleanup(ctx);
    assert.equal(result.previewsRemoved, 3);
    assert.equal(result.orphansRemoved, 1);
    assert.equal(await ctx.storage.exists(deleted.storageKey), true, 'originals of deleted files are kept');

    await ctx.db.update(schema.workspaces).set({ storage_used_bytes: 999999 }).where(eq(schema.workspaces.id, ws.id));
    await recalculateQuotas(ctx);
    const [w] = await ctx.db.select().from(schema.workspaces).where(eq(schema.workspaces.id, ws.id));
    assert.ok(w.storage_used_bytes < 999999);

    const stale = await addAsset('stale.png', 'image/png', png);
    await ctx.db.update(schema.assets).set({ created_at: new Date(Date.now() - 100 * 86400_000) }).where(eq(schema.assets.id, stale.assetId));
    assert.ok((await markColdAssets(ctx)) >= 1);
    const [cold] = await ctx.db.select().from(schema.assets).where(eq(schema.assets.id, stale.assetId));
    assert.equal(cold.storage_tier, 'cold');
  });
});
