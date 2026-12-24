import { and, asc, desc, eq, gt, gte, ilike, inArray, isNull, lt, lte, or, sql, type SQL } from 'drizzle-orm';
import type { AssetDetail, AssetListItem, PreviewUrls } from '@vaultkit/shared';
import type { AppDeps } from '../../deps';
import type { Db } from '../../db/client';
import { asset_previews, asset_tags, asset_versions, assets, collections, share_links, tags, workspace_members, workspaces } from '../../db/schema';
import { AppError, badRequest, conflict, forbidden, notFound } from '../../lib/errors';
import { clampLimit, decodeCursor, encodeCursor } from '../../lib/cursor';
import type { RequestAuth } from '../../middleware/auth';
import { addTags, setTags, tagsForAssets } from './tags';

export type AssetRow = typeof assets.$inferSelect;

export const TYPE_FILTERS: Record<string, (col: typeof assets.file_type) => SQL> = {
  image: (c) => ilike(c, 'image/%'),
  video: (c) => ilike(c, 'video/%'),
  audio: (c) => ilike(c, 'audio/%'),
  document: (c) =>
    or(ilike(c, 'application/pdf'), ilike(c, 'text/%'), ilike(c, 'application/msword'), ilike(c, 'application/vnd.%'), ilike(c, 'application/rtf'))!
};

const SORTS = {
  name: assets.name,
  created_at: assets.created_at,
  updated_at: assets.updated_at,
  size: assets.size_bytes
} as const;

export interface ListAssetsQuery {
  collection_id?: string; // a collection id, or "root" for files outside any collection
  q?: string;
  tag?: string | string[];
  type?: string;
  uploaded_by?: string;
  approval_status?: string;
  status?: string;
  from?: string;
  to?: string;
  sort?: string;
  order?: string;
  cursor?: string;
  limit?: string | number;
}

export async function presignPreviews(deps: AppDeps, rows: { asset_id: string; size: string; storage_key: string }[]): Promise<Map<string, PreviewUrls>> {
  const map = new Map<string, PreviewUrls>();
  for (const r of rows) {
    const urls = map.get(r.asset_id) ?? { sm: null, md: null, lg: null };
    if (r.size === 'sm' || r.size === 'md' || r.size === 'lg') urls[r.size] = await deps.storage.presign(r.storage_key, deps.config.presignExpirySeconds);
    map.set(r.asset_id, urls);
  }
  return map;
}

/** Builds the list payload for a page of asset rows: previews, tags, uploader. */
export async function toListItems(deps: AppDeps, rows: (AssetRow & { uploader_name: string | null; uploader_avatar: string | null })[]): Promise<AssetListItem[]> {
  const ids = rows.map((r) => r.id);
  const previewRows = ids.length ? await deps.db.select().from(asset_previews).where(inArray(asset_previews.asset_id, ids)) : [];
  const previews = await presignPreviews(deps, previewRows);
  const tagMap = await tagsForAssets(deps.db, ids);
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    file_type: r.file_type,
    extension: r.extension,
    size_bytes: r.size_bytes,
    version_number: r.version_number,
    status: r.status,
    approval_status: r.approval_status,
    blur_hash: r.blur_hash,
    collection_id: r.collection_id,
    previews: previews.get(r.id) ?? { sm: null, md: null, lg: null },
    tags: tagMap.get(r.id) ?? [],
    uploaded_by: { id: r.uploaded_by, name: r.uploader_name ?? 'Unknown', avatar_url: r.uploader_avatar },
    created_at: r.created_at.toISOString(),
    updated_at: r.updated_at.toISOString()
  }));
}

/** Search and list assets with cursor pagination (FR3 search, API "cursor-based, never offset"). */
export async function listAssets(deps: AppDeps, workspaceId: string, q: ListAssetsQuery) {
  const { db } = deps;
  const limit = clampLimit(q.limit);
  const sortKey = (q.sort && q.sort in SORTS ? q.sort : 'created_at') as keyof typeof SORTS;
  const sortCol = SORTS[sortKey];
  const descending = (q.order ?? (sortKey === 'name' ? 'asc' : 'desc')) !== 'asc';
  const conds: SQL[] = [eq(assets.workspace_id, workspaceId), isNull(assets.deleted_at)];

  if (q.collection_id === 'root') conds.push(isNull(assets.collection_id));
  else if (q.collection_id) conds.push(eq(assets.collection_id, q.collection_id));
  if (q.q) conds.push(ilike(assets.name, `%${q.q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`));
  if (q.type) {
    const f = TYPE_FILTERS[q.type];
    if (!f) throw badRequest('type must be image, video, audio or document');
    conds.push(f(assets.file_type));
  }
  if (q.uploaded_by) conds.push(eq(assets.uploaded_by, q.uploaded_by));
  if (q.approval_status) conds.push(eq(assets.approval_status, q.approval_status));
  if (q.status) conds.push(eq(assets.status, q.status));
  if (q.from) conds.push(gte(assets.created_at, new Date(q.from)));
  if (q.to) conds.push(lte(assets.created_at, new Date(q.to)));
  const tagList = (Array.isArray(q.tag) ? q.tag : q.tag ? q.tag.split(',') : []).map((t) => t.trim().toLowerCase()).filter(Boolean);
  for (const t of tagList) {
    conds.push(
      sql`exists (select 1 from ${asset_tags} at join ${tags} t on t.id = at.tag_id where at.asset_id = ${assets.id} and t.name = ${t})`
    );
  }

  const cursor = decodeCursor(q.cursor);
  if (cursor) {
    const v = sortKey === 'created_at' || sortKey === 'updated_at' ? new Date(String(cursor.v)) : cursor.v;
    const cmp = descending ? lt : gt;
    conds.push(or(cmp(sortCol, v as never), and(eq(sortCol, v as never), cmp(assets.id, cursor.id)))!);
  }

  const rows = await db
    .select({ asset: assets, uploader_name: workspace_members.display_name, uploader_avatar: workspace_members.avatar_url })
    .from(assets)
    .leftJoin(workspace_members, eq(workspace_members.id, assets.uploaded_by))
    .where(and(...conds))
    .orderBy(descending ? desc(sortCol) : asc(sortCol), descending ? desc(assets.id) : asc(assets.id))
    .limit(limit + 1);

  const page = rows.slice(0, limit);
  const items = await toListItems(deps, page.map((r) => ({ ...r.asset, uploader_name: r.uploader_name, uploader_avatar: r.uploader_avatar })));
  const last = page[page.length - 1]?.asset;
  const sortValue = last ? (sortKey === 'size' ? last.size_bytes : sortKey === 'name' ? last.name : (last[sortKey] as Date).toISOString()) : null;
  return {
    items,
    meta: { cursor: rows.length > limit && last ? encodeCursor({ v: sortValue, id: last.id }) : null, hasMore: rows.length > limit }
  };
}

export async function findAsset(db: Db, workspaceId: string, id: string): Promise<AssetRow> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound('Asset');
  const rows = await db.select().from(assets).where(and(eq(assets.id, id), eq(assets.workspace_id, workspaceId), isNull(assets.deleted_at))).limit(1);
  if (!rows[0]) throw notFound('Asset');
  return rows[0];
}

export async function getAssetDetail(deps: AppDeps, workspaceId: string, id: string): Promise<AssetDetail> {
  const { db, storage, config } = deps;
  const asset = await findAsset(db, workspaceId, id);
  const uploader = await db.select().from(workspace_members).where(eq(workspace_members.id, asset.uploaded_by)).limit(1);
  const [item] = await toListItems(deps, [{ ...asset, uploader_name: uploader[0]?.display_name ?? null, uploader_avatar: uploader[0]?.avatar_url ?? null }]);
  const versions = await db.select().from(asset_versions).where(eq(asset_versions.asset_id, asset.id)).orderBy(desc(asset_versions.version_number));
  const collection = asset.collection_id
    ? (await db.select({ id: collections.id, name: collections.name, path: collections.path }).from(collections).where(eq(collections.id, asset.collection_id)).limit(1))[0] ?? null
    : null;
  const expiresAt = new Date(Date.now() + config.presignExpirySeconds * 1000);
  await db.update(assets).set({ last_accessed_at: new Date() }).where(eq(assets.id, asset.id));
  return {
    ...item,
    description: asset.description,
    content_hash: asset.content_hash,
    metadata: (asset.metadata as Record<string, unknown> | null) ?? null,
    download_url: await storage.presign(asset.storage_key, config.presignExpirySeconds),
    download_url_expires_at: expiresAt.toISOString(),
    versions: versions.map((v) => ({
      version_number: v.version_number,
      size_bytes: v.size_bytes,
      content_hash: v.content_hash,
      note: v.note,
      uploaded_by: v.uploaded_by,
      created_at: v.created_at.toISOString()
    })),
    collection
  };
}

export async function assertCollection(db: Db, workspaceId: string, collectionId: string | null | undefined) {
  if (!collectionId) return null;
  const rows = await db.select().from(collections).where(and(eq(collections.id, collectionId), eq(collections.workspace_id, workspaceId), isNull(collections.deleted_at))).limit(1);
  if (!rows[0]) throw notFound('Collection');
  return rows[0];
}

export interface UpdateAssetInput {
  name?: string;
  description?: string | null;
  collection_id?: string | null;
  tags?: string[];
  version_number?: number;
}

/**
 * Metadata edit with optimistic concurrency: if the caller sends the version_number it
 * last saw and the server has moved on, the write is refused with 409 CONFLICT (NFR4).
 */
export async function updateAsset(deps: AppDeps, auth: RequestAuth, id: string, input: UpdateAssetInput) {
  const { db } = deps;
  const asset = await findAsset(db, auth.workspace.id, id);
  if (input.version_number !== undefined && input.version_number !== asset.version_number) {
    throw conflict(`This file changed since you opened it (now version ${asset.version_number})`, 'CONFLICT', { current_version: asset.version_number });
  }
  if (input.collection_id !== undefined) await assertCollection(db, auth.workspace.id, input.collection_id);
  await db.transaction(async (tx) => {
    const set: Partial<AssetRow> = { updated_at: new Date() };
    if (input.name !== undefined) set.name = input.name;
    if (input.description !== undefined) set.description = input.description;
    if (input.collection_id !== undefined) set.collection_id = input.collection_id;
    await tx.update(assets).set(set).where(eq(assets.id, asset.id));
    if (input.tags) await setTags(tx as unknown as Db, auth.workspace.id, asset.id, input.tags, auth.member.id);
  });
  return getAssetDetail(deps, auth.workspace.id, asset.id);
}

/** Editors may delete their own files; admins may delete any (docs/vaultkit-api.md). */
export function assertCanDelete(auth: RequestAuth, asset: AssetRow) {
  if (auth.member.role === 'admin') return;
  if (auth.member.role === 'editor' && asset.uploaded_by === auth.member.id) return;
  throw forbidden('Editors can only delete files they uploaded');
}

/** Soft delete: the row keeps `deleted_at`, open share links stop working, quota is released. */
export async function softDeleteAssets(deps: AppDeps, auth: RequestAuth, rows: AssetRow[]) {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const now = new Date();
  const total = rows.reduce((sum, r) => sum + r.size_bytes, 0);
  await deps.db.transaction(async (tx) => {
    await tx.update(assets).set({ deleted_at: now, updated_at: now }).where(inArray(assets.id, ids));
    await tx.update(share_links).set({ revoked_at: now, updated_at: now }).where(and(inArray(share_links.asset_id, ids), isNull(share_links.revoked_at)));
    await tx
      .update(workspaces)
      .set({ storage_used_bytes: sql`greatest(0, ${workspaces.storage_used_bytes} - ${total})`, updated_at: now })
      .where(eq(workspaces.id, auth.workspace.id));
  });
  return ids;
}

export interface BulkInput {
  asset_ids: string[];
  action: 'move' | 'tag' | 'untag' | 'delete';
  collection_id?: string | null;
  tags?: string[];
}

/** FR3 bulk operations. Every id must belong to the caller's workspace or nothing happens. */
export async function bulkUpdate(deps: AppDeps, auth: RequestAuth, input: BulkInput) {
  const { db } = deps;
  const ids = [...new Set(input.asset_ids)];
  const rows = await db.select().from(assets).where(and(inArray(assets.id, ids), eq(assets.workspace_id, auth.workspace.id), isNull(assets.deleted_at)));
  if (rows.length !== ids.length) throw notFound('One or more assets');

  switch (input.action) {
    case 'move': {
      await assertCollection(db, auth.workspace.id, input.collection_id ?? null);
      await db.update(assets).set({ collection_id: input.collection_id ?? null, updated_at: new Date() }).where(inArray(assets.id, ids));
      break;
    }
    case 'tag':
      if (!input.tags?.length) throw badRequest('tags is required for action "tag"');
      await addTags(db, auth.workspace.id, ids, input.tags, auth.member.id);
      break;
    case 'untag': {
      if (!input.tags?.length) throw badRequest('tags is required for action "untag"');
      const tagRows = await db.select({ id: tags.id }).from(tags).where(and(eq(tags.workspace_id, auth.workspace.id), inArray(tags.name, input.tags.map((t) => t.toLowerCase()))));
      if (tagRows.length) await db.delete(asset_tags).where(and(inArray(asset_tags.asset_id, ids), inArray(asset_tags.tag_id, tagRows.map((t) => t.id))));
      break;
    }
    case 'delete':
      if (!auth.scopes.includes('files:delete')) throw forbidden('This needs the files:delete permission');
      for (const r of rows) assertCanDelete(auth, r);
      await softDeleteAssets(deps, auth, rows);
      break;
    default:
      throw new AppError(400, 'VALIDATION_ERROR', 'Unknown bulk action');
  }
  return { action: input.action, count: ids.length };
}
