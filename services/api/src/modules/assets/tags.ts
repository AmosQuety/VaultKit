import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Db } from '../../db/client';
import { asset_tags, tags } from '../../db/schema';

export function normalizeTags(names: string[]): string[] {
  const out = new Set<string>();
  for (const raw of names) {
    const t = raw.toLowerCase().trim().replace(/\s+/g, '-').replace(/[^a-z0-9-_.]/g, '').slice(0, 100);
    if (t) out.add(t);
  }
  return [...out];
}

type Tx = Pick<Db, 'select' | 'insert' | 'delete'>;

async function ensureTags(tx: Tx, workspaceId: string, names: string[]) {
  if (names.length === 0) return [] as { id: string; name: string }[];
  await tx.insert(tags).values(names.map((name) => ({ workspace_id: workspaceId, name }))).onConflictDoNothing();
  return tx.select({ id: tags.id, name: tags.name }).from(tags).where(and(eq(tags.workspace_id, workspaceId), inArray(tags.name, names)));
}

/** Replaces an asset's tags with exactly `names`. */
export async function setTags(tx: Tx, workspaceId: string, assetId: string, names: string[], addedBy: string | null) {
  const wanted = normalizeTags(names);
  await tx.delete(asset_tags).where(eq(asset_tags.asset_id, assetId));
  const rows = await ensureTags(tx, workspaceId, wanted);
  if (rows.length) await tx.insert(asset_tags).values(rows.map((t) => ({ asset_id: assetId, tag_id: t.id, added_by: addedBy }))).onConflictDoNothing();
  return wanted;
}

/** Adds tags to assets without removing existing ones (bulk tag, folder auto-tags). */
export async function addTags(tx: Tx, workspaceId: string, assetIds: string[], names: string[], addedBy: string | null) {
  const wanted = normalizeTags(names);
  if (!wanted.length || !assetIds.length) return;
  const rows = await ensureTags(tx, workspaceId, wanted);
  const values = assetIds.flatMap((assetId) => rows.map((t) => ({ asset_id: assetId, tag_id: t.id, added_by: addedBy })));
  if (values.length) await tx.insert(asset_tags).values(values).onConflictDoNothing();
}

export async function tagsForAssets(db: Db, assetIds: string[]): Promise<Map<string, string[]>> {
  const map = new Map<string, string[]>();
  if (!assetIds.length) return map;
  const rows = await db
    .select({ asset_id: asset_tags.asset_id, name: tags.name })
    .from(asset_tags)
    .innerJoin(tags, eq(tags.id, asset_tags.tag_id))
    .where(inArray(asset_tags.asset_id, assetIds))
    .orderBy(sql`${tags.name} asc`);
  for (const r of rows) {
    const list = map.get(r.asset_id) ?? [];
    list.push(r.name);
    map.set(r.asset_id, list);
  }
  return map;
}
