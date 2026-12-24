import type { FastifyInstance } from 'fastify';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { DEFAULT_CHUNK_SIZE, tagsFromPath, type UploadCompleteResponse, type UploadInitResponse } from '@vaultkit/shared';
import { assetKey, chunkKey } from '@vaultkit/storage-adapter';
import type { AppDeps } from '../../deps';
import { asset_versions, assets, upload_chunks, upload_sessions, workspaces } from '../../db/schema';
import { AppError, badRequest, conflict, notFound } from '../../lib/errors';
import { headerValue, ok } from '../../lib/http';
import { md5Hex, sha256Hex } from '../../lib/crypto';
import { protect } from '../../middleware';
import { parse, requireAuth, type RequestAuth } from '../../middleware/auth.exports';
import { assertCollection, findAsset } from './service';
import { addTags } from './tags';
import { notify } from '../notifications/service';

const MAX_UPLOAD_BYTES = Number(process.env.MAX_UPLOAD_BYTES ?? 500 * 1024 * 1024);
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

const initSchema = z.object({
  filename: z.string().trim().min(1).max(500),
  file_type: z.string().trim().min(1).max(100).default('application/octet-stream'),
  size_bytes: z.number().int().positive(),
  total_chunks: z.number().int().positive().optional(),
  collection_id: z.string().uuid().nullable().optional(),
  content_hash: z.string().trim().max(80).optional(),
  asset_id: z.string().uuid().optional(), // upload a new version of this asset
  note: z.string().max(1000).optional()
});

function normalizeHash(raw: string | undefined): string | null {
  if (!raw) return null;
  const h = raw.replace(/^sha256:/i, '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(h)) throw badRequest('content_hash must be a SHA-256 hex digest');
  return h;
}

type Session = typeof upload_sessions.$inferSelect;

async function loadSession(deps: AppDeps, auth: RequestAuth, id: string): Promise<Session> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound('Upload session');
  const rows = await deps.db
    .select()
    .from(upload_sessions)
    .where(and(eq(upload_sessions.id, id), eq(upload_sessions.workspace_id, auth.workspace.id), eq(upload_sessions.member_id, auth.member.id)))
    .limit(1);
  if (!rows[0]) throw notFound('Upload session');
  return rows[0];
}

async function uploadedIndexes(deps: AppDeps, sessionId: string): Promise<number[]> {
  const rows = await deps.db.select({ i: upload_chunks.chunk_index }).from(upload_chunks).where(eq(upload_chunks.session_id, sessionId)).orderBy(asc(upload_chunks.chunk_index));
  return rows.map((r) => r.i);
}

function sessionDto(s: Session, indexes: number[]): UploadInitResponse & { status: string; asset_id: string | null } {
  return {
    session_id: s.id,
    chunk_size_bytes: s.chunk_size_bytes,
    total_chunks: s.total_chunks,
    uploaded_chunks: indexes.length,
    uploaded_chunk_indexes: indexes,
    expires_at: s.expires_at.toISOString(),
    status: s.status,
    asset_id: s.result_asset_id
  };
}

function quotaError(used: number, adding: number, quota: number) {
  return new AppError(409, 'QUOTA_EXCEEDED', `This upload needs ${adding} bytes but only ${Math.max(0, quota - used)} are left in the workspace's storage`);
}

/**
 * Chunked, resumable uploads (workplan 1-H, FR6 delta-sync):
 *   POST /assets/upload/init                     -> session (or the same one again for the same Idempotency-Key)
 *   PUT  /assets/upload/:id/chunk/:index         -> one 512 KB chunk, checked against X-Chunk-Checksum (md5)
 *   GET  /assets/upload/:id                      -> which chunks the server has, to resume after a drop
 *   POST /assets/upload/:id/complete             -> assembles, hashes, creates the asset or a new version, queues processing
 */
export async function uploadRoutes(app: FastifyInstance, deps: AppDeps) {
  const { db, storage, queue } = deps;

  app.post('/assets/upload/init', { preHandler: protect(deps, { scope: 'files:upload', roles: ['editor', 'admin'], bucket: 'upload' }) }, async (request, reply) => {
    const auth = requireAuth(request);
    const body = parse(initSchema, request.body);
    if (body.size_bytes > MAX_UPLOAD_BYTES) throw new AppError(413, 'PAYLOAD_TOO_LARGE', `Files can be at most ${MAX_UPLOAD_BYTES} bytes`);
    const chunkSize = DEFAULT_CHUNK_SIZE;
    const totalChunks = Math.ceil(body.size_bytes / chunkSize);
    if (body.total_chunks !== undefined && body.total_chunks !== totalChunks) {
      throw badRequest(`total_chunks should be ${totalChunks} for ${body.size_bytes} bytes in ${chunkSize}-byte chunks`);
    }
    const expectedHash = normalizeHash(body.content_hash);
    let collectionId = body.collection_id ?? null;
    if (body.asset_id) {
      const target = await findAsset(db, auth.workspace.id, body.asset_id);
      collectionId = target.collection_id;
    } else {
      await assertCollection(db, auth.workspace.id, collectionId);
    }

    const ws = (await db.select().from(workspaces).where(eq(workspaces.id, auth.workspace.id)).limit(1))[0];
    if (ws.storage_used_bytes + body.size_bytes > ws.storage_quota_bytes) throw quotaError(ws.storage_used_bytes, body.size_bytes, ws.storage_quota_bytes);

    const key = `${auth.member.id}:${headerValue(request, 'idempotency-key')}`;
    const existing = await db.select().from(upload_sessions).where(eq(upload_sessions.idempotency_key, key)).limit(1);
    if (existing[0]) return reply.status(201).send(ok(sessionDto(existing[0], await uploadedIndexes(deps, existing[0].id))));

    const [session] = await db
      .insert(upload_sessions)
      .values({
        workspace_id: auth.workspace.id,
        member_id: auth.member.id,
        idempotency_key: key,
        filename: body.filename,
        file_type: body.file_type,
        total_size_bytes: body.size_bytes,
        chunk_size_bytes: chunkSize,
        total_chunks: totalChunks,
        collection_id: collectionId,
        asset_id: body.asset_id ?? null,
        expected_content_hash: expectedHash,
        version_note: body.note ?? null,
        expires_at: new Date(Date.now() + SESSION_TTL_MS)
      })
      .returning();
    return reply.status(201).send(ok(sessionDto(session, [])));
  });

  app.get<{ Params: { sessionId: string } }>('/assets/upload/:sessionId', { preHandler: protect(deps, { scope: 'files:upload' }) }, async (request) => {
    const auth = requireAuth(request);
    const session = await loadSession(deps, auth, request.params.sessionId);
    return ok(sessionDto(session, await uploadedIndexes(deps, session.id)));
  });

  // Chunks are naturally idempotent (same index, same bytes), so they need no Idempotency-Key.
  app.put<{ Params: { sessionId: string; index: string } }>(
    '/assets/upload/:sessionId/chunk/:index',
    { config: { idempotent: false }, preHandler: protect(deps, { scope: 'files:upload', roles: ['editor', 'admin'] }) },
    async (request) => {
      const auth = requireAuth(request);
      const session = await loadSession(deps, auth, request.params.sessionId);
      if (session.status !== 'in_progress') throw conflict(`This upload is already ${session.status}`);
      if (session.expires_at.getTime() < Date.now()) throw new AppError(410, 'LINK_EXPIRED', 'This upload session expired. Start the upload again.');

      const index = Number(request.params.index);
      if (!Number.isInteger(index) || index < 0 || index >= session.total_chunks) throw badRequest(`Chunk index must be between 0 and ${session.total_chunks - 1}`);
      const body = request.body;
      if (!Buffer.isBuffer(body) || body.length === 0) throw badRequest('Send the chunk as an application/octet-stream body');
      const isLast = index === session.total_chunks - 1;
      const expectedSize = isLast ? session.total_size_bytes - session.chunk_size_bytes * (session.total_chunks - 1) : session.chunk_size_bytes;
      if (body.length !== expectedSize) throw badRequest(`Chunk ${index} should be ${expectedSize} bytes, got ${body.length}`);

      const checksum = md5Hex(body);
      const given = headerValue(request, 'x-chunk-checksum')?.replace(/^md5:/i, '').trim().toLowerCase();
      if (given && given !== checksum) throw new AppError(422, 'CHECKSUM_MISMATCH', `Chunk ${index} arrived damaged (checksum mismatch). Send it again.`);

      await storage.upload(chunkKey(session.id, index), body, 'application/octet-stream');
      await db
        .insert(upload_chunks)
        .values({ session_id: session.id, chunk_index: index, size_bytes: body.length, checksum })
        .onConflictDoUpdate({ target: [upload_chunks.session_id, upload_chunks.chunk_index], set: { checksum, size_bytes: body.length, uploaded_at: new Date() } });
      const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(upload_chunks).where(eq(upload_chunks.session_id, session.id));
      await db.update(upload_sessions).set({ uploaded_chunks: Number(n), updated_at: new Date() }).where(eq(upload_sessions.id, session.id));
      return ok({ chunk_index: index, uploaded_chunks: Number(n), total_chunks: session.total_chunks, percent: Math.round((Number(n) / session.total_chunks) * 100) });
    }
  );

  app.post<{ Params: { sessionId: string } }>('/assets/upload/:sessionId/complete', { preHandler: protect(deps, { scope: 'files:upload', roles: ['editor', 'admin'] }) }, async (request, reply) => {
    const auth = requireAuth(request);
    const session = await loadSession(deps, auth, request.params.sessionId);
    if (session.status === 'complete' && session.result_asset_id) {
      const a = (await db.select().from(assets).where(eq(assets.id, session.result_asset_id)).limit(1))[0];
      return reply.status(201).send(ok<UploadCompleteResponse>({ asset_id: a.id, name: a.name, status: a.status, version_number: a.version_number, message: 'Already uploaded.' }));
    }
    if (session.status !== 'in_progress') throw conflict(`This upload is ${session.status}`);

    const indexes = await uploadedIndexes(deps, session.id);
    if (indexes.length !== session.total_chunks) {
      const missing: number[] = [];
      const have = new Set(indexes);
      for (let i = 0; i < session.total_chunks && missing.length < 50; i++) if (!have.has(i)) missing.push(i);
      throw new AppError(409, 'UPLOAD_INCOMPLETE', `${session.total_chunks - indexes.length} chunks are still missing`, { missing_chunks: missing });
    }

    const parts: Buffer[] = [];
    for (let i = 0; i < session.total_chunks; i++) parts.push(await storage.download(chunkKey(session.id, i)));
    const file = Buffer.concat(parts);
    if (file.length !== session.total_size_bytes) throw conflict('The assembled file has the wrong size. Upload it again.');
    const contentHash = sha256Hex(file);
    if (session.expected_content_hash && session.expected_content_hash !== contentHash) {
      await db.update(upload_sessions).set({ status: 'failed', updated_at: new Date() }).where(eq(upload_sessions.id, session.id));
      throw new AppError(422, 'CHECKSUM_MISMATCH', 'The uploaded file does not match its content_hash');
    }

    const newVersionOf = session.asset_id ? await findAsset(db, auth.workspace.id, session.asset_id) : null;
    const assetId = newVersionOf?.id ?? crypto.randomUUID();
    const version = newVersionOf ? newVersionOf.version_number + 1 : 1;
    const key = assetKey(auth.workspace.id, assetId, session.filename, version);
    await storage.upload(key, file, session.file_type ?? 'application/octet-stream');

    let quotaBefore = 0;
    let quotaAfter = 0;
    let quotaLimit = 0;
    const asset = await db.transaction(async (tx) => {
      const [ws] = await tx.select().from(workspaces).where(eq(workspaces.id, auth.workspace.id)).for('update');
      if (ws.storage_used_bytes + file.length > ws.storage_quota_bytes) throw quotaError(ws.storage_used_bytes, file.length, ws.storage_quota_bytes);
      quotaBefore = ws.storage_used_bytes;
      quotaAfter = ws.storage_used_bytes + file.length;
      quotaLimit = ws.storage_quota_bytes;
      const now = new Date();
      let row;
      if (newVersionOf) {
        [row] = await tx
          .update(assets)
          .set({
            size_bytes: file.length,
            content_hash: contentHash,
            storage_key: key,
            version_number: version,
            file_type: session.file_type,
            extension: session.filename.includes('.') ? session.filename.split('.').pop()!.toLowerCase() : null,
            status: 'processing',
            approval_status: 'pending', // a new revision needs a fresh client decision
            blur_hash: null,
            storage_tier: 'hot',
            updated_at: now
          })
          .where(and(eq(assets.id, newVersionOf.id), isNull(assets.deleted_at)))
          .returning();
      } else {
        [row] = await tx
          .insert(assets)
          .values({
            id: assetId,
            workspace_id: auth.workspace.id,
            collection_id: session.collection_id,
            name: session.filename,
            file_type: session.file_type,
            extension: session.filename.includes('.') ? session.filename.split('.').pop()!.toLowerCase() : null,
            size_bytes: file.length,
            content_hash: contentHash,
            storage_key: key,
            version_number: 1,
            status: 'processing',
            approval_status: 'pending',
            uploaded_by: auth.member.id
          })
          .returning();
      }
      await tx.insert(asset_versions).values({
        asset_id: row.id,
        workspace_id: auth.workspace.id,
        version_number: version,
        size_bytes: file.length,
        content_hash: contentHash,
        storage_key: key,
        uploaded_by: auth.member.id,
        note: session.version_note
      });
      await tx.update(workspaces).set({ storage_used_bytes: sql`${workspaces.storage_used_bytes} + ${file.length}`, updated_at: now }).where(eq(workspaces.id, auth.workspace.id));
      await tx.update(upload_sessions).set({ status: 'complete', storage_key: key, result_asset_id: row.id, updated_at: now }).where(eq(upload_sessions.id, session.id));
      return row;
    });

    // FR3: files in /clients/acme get tagged "clients" and "acme".
    if (!newVersionOf && session.collection_id) {
      const col = await assertCollection(db, auth.workspace.id, session.collection_id).catch(() => null);
      if (col) await addTags(db, auth.workspace.id, [asset.id], tagsFromPath(col.path), null);
    }

    for (let i = 0; i < session.total_chunks; i++) void storage.delete(chunkKey(session.id, i)).catch(() => undefined);

    // NFR7: if the queue is unavailable the upload still succeeds; processing can be retried.
    try {
      await queue.enqueueAssetJobs({ assetId: asset.id, workspaceId: auth.workspace.id, storageKey: key, fileType: asset.file_type ?? 'application/octet-stream', filename: session.filename, versionNumber: version });
    } catch (err) {
      request.log.error({ err, asset_id: asset.id }, 'Could not queue processing jobs');
    }

    for (const threshold of [0.8, 1]) {
      if (quotaLimit > 0 && quotaBefore / quotaLimit < threshold && quotaAfter / quotaLimit >= threshold) {
        await notify(deps, {
          workspaceId: auth.workspace.id,
          audience: { roles: ['admin'] },
          type: 'quota_warning',
          title: threshold >= 1 ? 'Workspace storage is full' : 'Workspace storage is 80% full',
          body: `${Math.round((quotaAfter / quotaLimit) * 100)}% of the workspace's storage is in use.`
        }).catch(() => undefined);
      }
    }

    return reply.status(201).send(
      ok<UploadCompleteResponse>({
        asset_id: asset.id,
        name: asset.name,
        status: asset.status,
        version_number: version,
        message: "Your file is processing. You'll be notified when it's ready."
      })
    );
  });
}
