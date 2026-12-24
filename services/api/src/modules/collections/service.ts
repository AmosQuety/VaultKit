import { and, asc, count, eq, inArray, isNull, like, sql } from 'drizzle-orm';
import type { CollectionDetail, CollectionItem } from '@vaultkit/shared';
import type { AppDeps } from '../../deps';
import { assets, collections } from '../../db/schema';
import { badRequest, conflict, notFound } from '../../lib/errors';

export type CollectionRow = typeof collections.$inferSelect;

export function slugify(name: string): string {
  return name.toLowerCase().trim().replace(/[^a-z0-9-_]+/g, '-').replace(/^-+|-+$/g, '') || 'folder';
}

export async function getCollectionRow(deps: AppDeps, workspaceId: string, id: string): Promise<CollectionRow> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound('Collection');
  const rows = await deps.db.select().from(collections).where(and(eq(collections.id, id), eq(collections.workspace_id, workspaceId), isNull(collections.deleted_at))).limit(1);
  if (!rows[0]) throw notFound('Collection');
  return rows[0];
}

async function withCounts(deps: AppDeps, rows: CollectionRow[]): Promise<CollectionItem[]> {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const assetCounts = await deps.db
    .select({ id: assets.collection_id, n: count() })
    .from(assets)
    .where(and(inArray(assets.collection_id, ids), isNull(assets.deleted_at)))
    .groupBy(assets.collection_id);
  const childCounts = await deps.db
    .select({ id: collections.parent_id, n: count() })
    .from(collections)
    .where(and(inArray(collections.parent_id, ids), isNull(collections.deleted_at)))
    .groupBy(collections.parent_id);
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    path: r.path,
    parent_id: r.parent_id,
    asset_count: Number(assetCounts.find((a) => a.id === r.id)?.n ?? 0),
    child_count: Number(childCounts.find((c) => c.id === r.id)?.n ?? 0),
    created_at: r.created_at.toISOString(),
    updated_at: r.updated_at.toISOString()
  }));
}

export async function listCollections(deps: AppDeps, workspaceId: string, parentId: string | null) {
  const rows = await deps.db
    .select()
    .from(collections)
    .where(and(eq(collections.workspace_id, workspaceId), parentId ? eq(collections.parent_id, parentId) : isNull(collections.parent_id), isNull(collections.deleted_at)))
    .orderBy(asc(collections.name), asc(collections.id));
  return withCounts(deps, rows);
}

async function assertUniqueSibling(deps: AppDeps, workspaceId: string, parentId: string | null, name: string, exceptId?: string) {
  const rows = await deps.db
    .select({ id: collections.id })
    .from(collections)
    .where(
      and(
        eq(collections.workspace_id, workspaceId),
        parentId ? eq(collections.parent_id, parentId) : isNull(collections.parent_id),
        isNull(collections.deleted_at),
        sql`lower(${collections.name}) = ${name.toLowerCase()}`
      )
    );
  if (rows.some((r) => r.id !== exceptId)) throw conflict(`A folder called "${name}" already exists here`);
}

export async function createCollection(deps: AppDeps, workspaceId: string, memberId: string, name: string, parentId: string | null) {
  const parent = parentId ? await getCollectionRow(deps, workspaceId, parentId) : null;
  await assertUniqueSibling(deps, workspaceId, parentId, name);
  const path = `${parent ? parent.path.replace(/\/+$/, '') : ''}/${slugify(name)}`;
  const [row] = await deps.db.insert(collections).values({ workspace_id: workspaceId, parent_id: parentId, name, path, created_by: memberId }).returning();
  return (await withCounts(deps, [row]))[0];
}

export async function getCollectionDetail(deps: AppDeps, workspaceId: string, id: string): Promise<CollectionDetail> {
  const row = await getCollectionRow(deps, workspaceId, id);
  const breadcrumbs: { id: string; name: string }[] = [];
  let cursor: CollectionRow | null = row;
  for (let depth = 0; cursor?.parent_id && depth < 50; depth++) {
    const parent: CollectionRow | undefined = (await deps.db.select().from(collections).where(eq(collections.id, cursor.parent_id)).limit(1))[0];
    if (!parent) break;
    breadcrumbs.unshift({ id: parent.id, name: parent.name });
    cursor = parent;
  }
  const [item] = await withCounts(deps, [row]);
  return { ...item, breadcrumbs, children: await listCollections(deps, workspaceId, row.id) };
}

/** Rename and/or move a folder. Paths of everything under it are rewritten in one go. */
export async function updateCollection(deps: AppDeps, workspaceId: string, id: string, input: { name?: string; parent_id?: string | null }) {
  const row = await getCollectionRow(deps, workspaceId, id);
  const name = input.name ?? row.name;
  const parentId = input.parent_id === undefined ? row.parent_id : input.parent_id;
  let parent: CollectionRow | null = null;
  if (parentId) {
    if (parentId === row.id) throw badRequest('A folder cannot be inside itself');
    parent = await getCollectionRow(deps, workspaceId, parentId);
    if (parent.path === row.path || parent.path.startsWith(row.path + '/')) throw badRequest('A folder cannot move into one of its own subfolders');
  }
  await assertUniqueSibling(deps, workspaceId, parentId, name, row.id);
  const newPath = `${parent ? parent.path.replace(/\/+$/, '') : ''}/${slugify(name)}`;
  await deps.db.transaction(async (tx) => {
    await tx.update(collections).set({ name, parent_id: parentId, path: newPath, updated_at: new Date() }).where(eq(collections.id, row.id));
    if (newPath !== row.path) {
      await tx
        .update(collections)
        .set({ path: sql`${newPath}::text || substring(${collections.path} from ${row.path.length + 1}::int)`, updated_at: new Date() })
        .where(and(eq(collections.workspace_id, workspaceId), like(collections.path, `${row.path.replace(/[%_\\]/g, (c) => `\\${c}`)}/%`)));
    }
  });
  return getCollectionDetail(deps, workspaceId, row.id);
}

export async function deleteCollection(deps: AppDeps, workspaceId: string, id: string) {
  const row = await getCollectionRow(deps, workspaceId, id);
  const [{ a }] = await deps.db.select({ a: count() }).from(assets).where(and(eq(assets.collection_id, row.id), isNull(assets.deleted_at)));
  const [{ c }] = await deps.db.select({ c: count() }).from(collections).where(and(eq(collections.parent_id, row.id), isNull(collections.deleted_at)));
  if (Number(a) > 0 || Number(c) > 0) throw conflict('Move or delete the files and folders inside first');
  await deps.db.update(collections).set({ deleted_at: new Date(), updated_at: new Date() }).where(eq(collections.id, row.id));
  return { id: row.id, deleted: true };
}
