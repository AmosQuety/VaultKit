import type { FastifyInstance } from 'fastify';
import { and, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { AppDeps } from '../../deps';
import { approval_events, asset_tags, asset_versions, assets, processing_jobs, tags } from '../../db/schema';
import { notFound } from '../../lib/errors';
import { ok } from '../../lib/http';
import { protect } from '../../middleware';
import { parse, requireAuth } from '../../middleware/auth.exports';
import { assertCanDelete, bulkUpdate, findAsset, getAssetDetail, listAssets, softDeleteAssets, updateAsset, type ListAssetsQuery } from './service';

const updateSchema = z.object({
  name: z.string().trim().min(1).max(500).optional(),
  description: z.string().max(5000).nullable().optional(),
  collection_id: z.string().uuid().nullable().optional(),
  tags: z.array(z.string().max(100)).max(50).optional(),
  version_number: z.number().int().positive().optional()
});
const bulkSchema = z.object({
  asset_ids: z.array(z.string().uuid()).min(1).max(200),
  action: z.enum(['move', 'tag', 'untag', 'delete']),
  collection_id: z.string().uuid().nullable().optional(),
  tags: z.array(z.string().max(100)).max(50).optional()
});

export async function assetRoutes(app: FastifyInstance, deps: AppDeps) {
  const { db, storage, config } = deps;

  /** GET /assets — search across the workspace: q, tag, type, uploaded_by, approval_status, from, to, collection_id. */
  app.get('/assets', { preHandler: protect(deps, { scope: 'files:read' }) }, async (request) => {
    const auth = requireAuth(request);
    const { items, meta } = await listAssets(deps, auth.workspace.id, request.query as ListAssetsQuery);
    return ok(items, meta);
  });

  app.get('/tags', { preHandler: protect(deps, { scope: 'files:read' }) }, async (request) => {
    const auth = requireAuth(request);
    const rows = await db
      .select({ name: tags.name, count: sql<number>`count(${asset_tags.asset_id})::int` })
      .from(tags)
      .leftJoin(asset_tags, eq(asset_tags.tag_id, tags.id))
      .where(eq(tags.workspace_id, auth.workspace.id))
      .groupBy(tags.name)
      .orderBy(tags.name);
    return ok(rows.map((r) => ({ name: r.name, asset_count: Number(r.count) })));
  });

  /** GET /approvals — assets waiting for a client decision plus the latest client responses. */
  app.get('/approvals', { preHandler: protect(deps, { scope: 'files:read' }) }, async (request) => {
    const auth = requireAuth(request);
    const pending = await listAssets(deps, auth.workspace.id, { approval_status: 'pending', limit: 50, sort: 'updated_at' });
    const events = await db
      .select({ event: approval_events, asset_name: assets.name })
      .from(approval_events)
      .innerJoin(assets, eq(assets.id, approval_events.asset_id))
      .where(eq(assets.workspace_id, auth.workspace.id))
      .orderBy(desc(approval_events.created_at))
      .limit(30);
    return ok({
      pending: pending.items,
      recent: events.map((e) => ({
        id: e.event.id,
        asset_id: e.event.asset_id,
        asset_name: e.asset_name,
        action: e.event.action,
        client_note: e.event.client_note,
        client_name: e.event.client_name,
        created_at: e.event.created_at.toISOString()
      }))
    });
  });

  app.post('/assets/bulk', { preHandler: protect(deps, { scope: 'files:upload', roles: ['editor', 'admin'] }) }, async (request) => {
    const auth = requireAuth(request);
    return ok(await bulkUpdate(deps, auth, parse(bulkSchema, request.body)));
  });

  app.get<{ Params: { id: string } }>('/assets/:id', { preHandler: protect(deps, { scope: 'files:read' }) }, async (request) => {
    const auth = requireAuth(request);
    return ok(await getAssetDetail(deps, auth.workspace.id, request.params.id));
  });

  app.patch<{ Params: { id: string } }>('/assets/:id', { preHandler: protect(deps, { scope: 'files:upload', roles: ['editor', 'admin'] }) }, async (request) => {
    const auth = requireAuth(request);
    return ok(await updateAsset(deps, auth, request.params.id, parse(updateSchema, request.body)));
  });

  app.delete<{ Params: { id: string } }>('/assets/:id', { preHandler: protect(deps, { scope: 'files:delete', roles: ['editor', 'admin'] }) }, async (request) => {
    const auth = requireAuth(request);
    const asset = await findAsset(db, auth.workspace.id, request.params.id);
    assertCanDelete(auth, asset);
    await softDeleteAssets(deps, auth, [asset]);
    return ok({ id: asset.id, deleted_at: new Date().toISOString() });
  });

  /** GET /assets/:id/presign[?version=N] — a fresh 1-hour download URL. */
  app.get<{ Params: { id: string }; Querystring: { version?: string } }>('/assets/:id/presign', { preHandler: protect(deps, { scope: 'files:read', bucket: 'presign' }) }, async (request) => {
    const auth = requireAuth(request);
    const asset = await findAsset(db, auth.workspace.id, request.params.id);
    let key = asset.storage_key;
    if (request.query.version) {
      const v = await db
        .select()
        .from(asset_versions)
        .where(and(eq(asset_versions.asset_id, asset.id), eq(asset_versions.version_number, Number(request.query.version))))
        .limit(1);
      if (!v[0]) throw notFound('Version');
      key = v[0].storage_key;
    }
    await db.update(assets).set({ last_accessed_at: new Date() }).where(eq(assets.id, asset.id));
    return ok({ url: await storage.presign(key, config.presignExpirySeconds), expires_at: new Date(Date.now() + config.presignExpirySeconds * 1000).toISOString() });
  });

  app.get<{ Params: { id: string } }>('/assets/:id/processing', { preHandler: protect(deps, { scope: 'files:read' }) }, async (request) => {
    const auth = requireAuth(request);
    const asset = await findAsset(db, auth.workspace.id, request.params.id);
    const jobs = await db.select().from(processing_jobs).where(eq(processing_jobs.asset_id, asset.id));
    return ok({
      status: asset.status,
      jobs: jobs.map((j) => ({ type: j.job_type, status: j.status, attempts: j.attempts, error: j.error_message, duration_ms: j.duration_ms, updated_at: j.updated_at.toISOString() }))
    });
  });

  /** POST /assets/:id/reprocess — retries thumbnails etc. for a file whose processing failed (NFR6). */
  app.post<{ Params: { id: string } }>('/assets/:id/reprocess', { preHandler: protect(deps, { scope: 'files:upload', roles: ['editor', 'admin'] }) }, async (request) => {
    const auth = requireAuth(request);
    const asset = await findAsset(db, auth.workspace.id, request.params.id);
    await db.update(assets).set({ status: 'processing', updated_at: new Date() }).where(eq(assets.id, asset.id));
    await db.delete(processing_jobs).where(eq(processing_jobs.asset_id, asset.id));
    const jobs = await deps.queue.enqueueAssetJobs({
      assetId: asset.id,
      workspaceId: asset.workspace_id,
      storageKey: asset.storage_key,
      fileType: asset.file_type ?? 'application/octet-stream',
      filename: asset.name,
      versionNumber: asset.version_number,
      runId: String(Date.now())
    });
    return ok({ id: asset.id, status: 'processing', jobs });
  });

  /** GET /assets/recent — the dashboard's recent files. */
  app.get('/assets/recent', { preHandler: protect(deps, { scope: 'files:read' }) }, async (request) => {
    const auth = requireAuth(request);
    const { items } = await listAssets(deps, auth.workspace.id, { sort: 'updated_at', order: 'desc', limit: 12 });
    return ok(items);
  });
}
