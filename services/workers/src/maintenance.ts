import { and, eq, inArray, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import { chunkKey } from '@vaultkit/storage-adapter';
import { asset_previews, asset_versions, assets, idempotency_keys, upload_chunks, upload_sessions, workspaces } from '@vaultkit/api/dist/db/schema';
import type { WorkerContext } from './context';

const DAY = 24 * 60 * 60 * 1000;

/** Every 6 hours: abandoned upload sessions are marked failed and their chunk files removed. */
export async function cleanupExpiredUploads(ctx: WorkerContext, now = new Date()) {
  const expired = await ctx.db.select().from(upload_sessions).where(and(eq(upload_sessions.status, 'in_progress'), lt(upload_sessions.expires_at, now)));
  for (const s of expired) {
    const chunks = await ctx.db.select({ i: upload_chunks.chunk_index }).from(upload_chunks).where(eq(upload_chunks.session_id, s.id));
    for (const c of chunks) await ctx.storage.delete(chunkKey(s.id, c.i)).catch(() => undefined);
    await ctx.db.delete(upload_chunks).where(eq(upload_chunks.session_id, s.id));
    await ctx.db.update(upload_sessions).set({ status: 'failed', updated_at: now }).where(eq(upload_sessions.id, s.id));
  }
  ctx.log.info({ job: 'cleanup_uploads', sessions: expired.length }, 'expired upload sessions cleaned');
  return expired.length;
}

/**
 * Every 24 hours (FR10):
 *  - previews of files deleted more than 7 days ago are removed,
 *  - expired idempotency records are dropped,
 *  - orphaned files (storage keys no asset, version or preview points at) are deleted.
 * Originals of deleted files are kept so an admin can still restore them.
 */
export async function runCleanup(ctx: WorkerContext, now = new Date()) {
  const cutoff = new Date(now.getTime() - 7 * DAY);
  const gone = await ctx.db.select({ id: assets.id }).from(assets).where(and(isNotNull(assets.deleted_at), lt(assets.deleted_at, cutoff)));
  let previewsRemoved = 0;
  if (gone.length) {
    const previews = await ctx.db.select().from(asset_previews).where(inArray(asset_previews.asset_id, gone.map((g) => g.id)));
    for (const p of previews) await ctx.storage.delete(p.storage_key).catch(() => undefined);
    if (previews.length) await ctx.db.delete(asset_previews).where(inArray(asset_previews.id, previews.map((p) => p.id)));
    previewsRemoved = previews.length;
  }

  const idem = await ctx.db.delete(idempotency_keys).where(lt(idempotency_keys.expires_at, now)).returning({ key: idempotency_keys.key });

  let orphans = 0;
  const wsRows = await ctx.db.select({ id: workspaces.id }).from(workspaces);
  for (const ws of wsRows) {
    const keys = await ctx.storage.list(`${ws.id}/`).catch(() => [] as string[]);
    if (!keys.length) continue;
    const known = new Set<string>();
    const a = await ctx.db.select({ k: assets.storage_key }).from(assets).where(eq(assets.workspace_id, ws.id));
    const v = await ctx.db.select({ k: asset_versions.storage_key }).from(asset_versions).where(eq(asset_versions.workspace_id, ws.id));
    const p = await ctx.db
      .select({ k: asset_previews.storage_key })
      .from(asset_previews)
      .innerJoin(assets, eq(assets.id, asset_previews.asset_id))
      .where(eq(assets.workspace_id, ws.id));
    for (const r of [...a, ...v, ...p]) known.add(r.k);
    for (const key of keys) {
      if (known.has(key)) continue;
      // Only touch keys under an asset id the database has never heard of, or stray previews.
      const assetId = key.split('/')[1];
      const exists = assetId ? (await ctx.db.select({ id: assets.id }).from(assets).where(eq(assets.id, assetId)).limit(1)).length > 0 : false;
      if (exists && !key.includes('/previews/')) continue;
      await ctx.storage.delete(key).catch(() => undefined);
      orphans += 1;
    }
  }
  ctx.log.info({ job: 'cleanup', previews_removed: previewsRemoved, idempotency_removed: idem.length, orphans_removed: orphans }, 'cleanup done');
  return { previewsRemoved, idempotencyRemoved: idem.length, orphansRemoved: orphans };
}

/** Daily: storage use is recalculated from every stored version of every live file. */
export async function recalculateQuotas(ctx: WorkerContext) {
  const rows = await ctx.db
    .select({ ws: asset_versions.workspace_id, total: sql<string>`coalesce(sum(${asset_versions.size_bytes}), 0)` })
    .from(asset_versions)
    .innerJoin(assets, eq(assets.id, asset_versions.asset_id))
    .where(isNull(assets.deleted_at))
    .groupBy(asset_versions.workspace_id);
  const totals = new Map(rows.map((r) => [r.ws, Number(r.total)]));
  const all = await ctx.db.select({ id: workspaces.id, used: workspaces.storage_used_bytes }).from(workspaces);
  let changed = 0;
  for (const ws of all) {
    const total = totals.get(ws.id) ?? 0;
    if (total !== ws.used) {
      await ctx.db.update(workspaces).set({ storage_used_bytes: total, updated_at: new Date() }).where(eq(workspaces.id, ws.id));
      changed += 1;
    }
  }
  ctx.log.info({ job: 'quota', workspaces: all.length, changed }, 'quota recalculated');
  return changed;
}

/**
 * Weekly (FR10, Phase 3): files nobody opened for 90 days are marked as cold storage.
 * The tier is recorded on the asset; moving the bytes to a colder storage class is a
 * provider setting (for example an R2 lifecycle rule on the bucket) and is not done here.
 */
export async function markColdAssets(ctx: WorkerContext, now = new Date()) {
  const cutoff = new Date(now.getTime() - 90 * DAY);
  const rows = await ctx.db
    .update(assets)
    .set({ storage_tier: 'cold' })
    .where(
      and(
        eq(assets.storage_tier, 'hot'),
        isNull(assets.deleted_at),
        or(lt(assets.last_accessed_at, cutoff), and(isNull(assets.last_accessed_at), lt(assets.created_at, cutoff)))
      )
    )
    .returning({ id: assets.id });
  ctx.log.info({ job: 'lifecycle', moved_to_cold: rows.length }, 'lifecycle done');
  return rows.length;
}
