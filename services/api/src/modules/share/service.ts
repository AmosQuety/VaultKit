import { and, count, eq, gt, isNull, or } from 'drizzle-orm';
import { limitsForPlan, type ShareLinkItem } from '@vaultkit/shared';
import type { AppDeps } from '../../deps';
import { assets, collections, share_links } from '../../db/schema';
import { AppError, badRequest, forbidden, notFound } from '../../lib/errors';
import { hashPassword, randomToken } from '../../lib/crypto';
import type { RequestAuth } from '../../middleware/auth';
import { findAsset } from '../assets/service';
import { getCollectionRow } from '../collections/service';

export type ShareRow = typeof share_links.$inferSelect;

const EXPIRY_MS: Record<string, number | null> = { '1h': 3600_000, '24h': 86_400_000, '7d': 7 * 86_400_000, never: null };

export interface CreateShareInput {
  asset_id?: string;
  collection_id?: string;
  permission: 'view' | 'download';
  expires_in: '1h' | '24h' | '7d' | 'never' | 'custom';
  expires_at?: string;
  password?: string;
  is_whatsapp: boolean;
  single_use: boolean;
  notify_on_access: boolean;
}

export function shareUrl(deps: AppDeps, token: string) {
  return `${deps.config.publicShareBaseUrl}/s/${token}`;
}

export function toShareItem(deps: AppDeps, row: ShareRow, targetName: string): ShareLinkItem {
  const url = shareUrl(deps, row.token);
  const text = row.link_type === 'asset' ? `Please review "${targetName}": ${url}` : `Please review the files in "${targetName}": ${url}`;
  return {
    id: row.id,
    token: row.token,
    url,
    whatsapp_url: `https://wa.me/?text=${encodeURIComponent(text)}`,
    link_type: row.link_type as 'asset' | 'collection',
    asset_id: row.asset_id,
    collection_id: row.collection_id,
    target_name: targetName,
    permission: row.permission as 'view' | 'download',
    is_whatsapp: row.is_whatsapp,
    single_use: row.single_use,
    password_protected: Boolean(row.password_hash),
    access_count: row.access_count,
    expires_at: row.expires_at?.toISOString() ?? null,
    revoked_at: row.revoked_at?.toISOString() ?? null,
    created_at: row.created_at.toISOString()
  };
}

export function activeLinkCondition(workspaceId: string) {
  return and(eq(share_links.workspace_id, workspaceId), isNull(share_links.revoked_at), or(isNull(share_links.expires_at), gt(share_links.expires_at, new Date())));
}

/** FR4: expiring, optionally password-protected, view-or-download, optionally single-use links. */
export async function createShareLink(deps: AppDeps, auth: RequestAuth, input: CreateShareInput) {
  const { db } = deps;
  if (Boolean(input.asset_id) === Boolean(input.collection_id)) throw badRequest('Send exactly one of asset_id or collection_id');
  const targetName = input.asset_id
    ? (await findAsset(db, auth.workspace.id, input.asset_id)).name
    : (await getCollectionRow(deps, auth.workspace.id, input.collection_id!)).name;

  const max = limitsForPlan(auth.workspace.plan).active_share_links;
  if (max !== null) {
    const [{ n }] = await db.select({ n: count() }).from(share_links).where(activeLinkCondition(auth.workspace.id));
    if (Number(n) >= max) throw new AppError(409, 'PLAN_LIMIT_REACHED', `The ${auth.workspace.plan} plan allows ${max} active share links. Revoke one first.`);
  }

  let expiresAt: Date | null;
  if (input.expires_in === 'custom') {
    if (!input.expires_at) throw badRequest('expires_at is required when expires_in is "custom"');
    expiresAt = new Date(input.expires_at);
    if (Number.isNaN(expiresAt.getTime()) || expiresAt.getTime() <= Date.now()) throw badRequest('expires_at must be a future date');
  } else {
    const ms = EXPIRY_MS[input.expires_in];
    expiresAt = ms === null ? null : new Date(Date.now() + ms);
  }

  const [row] = await db
    .insert(share_links)
    .values({
      workspace_id: auth.workspace.id,
      token: randomToken(18),
      link_type: input.asset_id ? 'asset' : 'collection',
      asset_id: input.asset_id ?? null,
      collection_id: input.collection_id ?? null,
      created_by: auth.member.id,
      password_hash: input.password ? await hashPassword(input.password) : null,
      permission: input.permission,
      is_whatsapp: input.is_whatsapp,
      single_use: input.single_use,
      notify_on_access: input.notify_on_access,
      expires_at: expiresAt
    })
    .returning();
  return toShareItem(deps, row, targetName);
}

export async function listShareLinks(deps: AppDeps, workspaceId: string, filter: { asset_id?: string; collection_id?: string; include_inactive?: boolean }) {
  const conds = [filter.include_inactive ? eq(share_links.workspace_id, workspaceId) : activeLinkCondition(workspaceId)!];
  if (filter.asset_id) conds.push(eq(share_links.asset_id, filter.asset_id));
  if (filter.collection_id) conds.push(eq(share_links.collection_id, filter.collection_id));
  const rows = await deps.db
    .select({ link: share_links, asset_name: assets.name, collection_name: collections.name })
    .from(share_links)
    .leftJoin(assets, eq(assets.id, share_links.asset_id))
    .leftJoin(collections, eq(collections.id, share_links.collection_id))
    .where(and(...conds))
    .orderBy(share_links.created_at);
  return rows.reverse().map((r) => toShareItem(deps, r.link, r.asset_name ?? r.collection_name ?? 'Untitled'));
}

export async function revokeShareLink(deps: AppDeps, auth: RequestAuth, id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound('Share link');
  const rows = await deps.db.select().from(share_links).where(and(eq(share_links.id, id), eq(share_links.workspace_id, auth.workspace.id))).limit(1);
  const link = rows[0];
  if (!link) throw notFound('Share link');
  if (link.created_by !== auth.member.id && auth.member.role !== 'admin') throw forbidden('Only the person who made this link or an admin can revoke it');
  const [updated] = await deps.db.update(share_links).set({ revoked_at: link.revoked_at ?? new Date(), updated_at: new Date() }).where(eq(share_links.id, link.id)).returning();
  return { id: updated.id, revoked: true, revoked_at: updated.revoked_at!.toISOString() };
}
