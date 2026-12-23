import type { FastifyInstance, FastifyRequest } from 'fastify';
import { and, asc, eq, inArray, isNull, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { PublicShareAsset, PublicShareView } from '@vaultkit/shared';
import type { AppDeps } from '../../deps';
import { approval_events, asset_previews, assets, collections, share_links, workspace_members, workspaces } from '../../db/schema';
import { AppError, badRequest, gone, notFound } from '../../lib/errors';
import { headerValue, ok } from '../../lib/http';
import { randomToken, verifyPassword } from '../../lib/crypto';
import { parse } from '../../middleware/validate';
import { ipRateLimit } from '../../middleware/rateLimit';
import { notify } from '../notifications/service';
import { emitWebhook } from '../webhooks/service';
import type { ShareRow } from './service';

const GRANT_TTL = 60 * 60;

const actionSchema = z.object({
  action: z.enum(['approved', 'revision_requested']),
  note: z.string().trim().max(2000).optional(),
  name: z.string().trim().max(255).optional(),
  asset_id: z.string().uuid().optional()
});

/**
 * Public share and WhatsApp approval endpoints (FR4, FR5). No login. Every call checks
 * that the link exists, is not revoked or expired, and (if set) that the password is
 * right. Passwords go in the X-Share-Password header; `?password=` is accepted too.
 */
export async function publicShareRoutes(app: FastifyInstance, deps: AppDeps) {
  const { db, storage, config, kv } = deps;

  async function loadLink(request: FastifyRequest<{ Params: { token: string } }>, opts: { checkPassword: boolean }) {
    const token = request.params.token;
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(token)) throw notFound('Share link');
    const rows = await db.select().from(share_links).where(eq(share_links.token, token)).limit(1);
    const link = rows[0];
    if (!link) throw notFound('Share link');
    if (link.revoked_at) throw gone('This link was turned off by the person who shared it', 'LINK_REVOKED');
    if (link.expires_at && link.expires_at.getTime() < Date.now()) throw gone('This link has expired', 'LINK_EXPIRED');
    if (link.single_use && link.download_count > 0) throw gone('This single-use link has already been used', 'LINK_EXPIRED');
    const ws = (await db.select().from(workspaces).where(and(eq(workspaces.id, link.workspace_id), isNull(workspaces.deleted_at))).limit(1))[0];
    if (!ws) throw notFound('Share link');
    if (opts.checkPassword && link.password_hash) {
      const given = headerValue(request, 'x-share-password') ?? (request.query as Record<string, string | undefined>).password;
      if (!given) throw new AppError(401, 'PASSWORD_REQUIRED', 'This link is protected by a password');
      if (!(await verifyPassword(given, link.password_hash))) throw new AppError(401, 'INVALID_PASSWORD', 'That password is not right');
    }
    return { link, ws };
  }

  async function linkAssets(link: ShareRow) {
    const base = and(eq(assets.workspace_id, link.workspace_id), isNull(assets.deleted_at));
    if (link.link_type === 'asset' && link.asset_id) {
      return db.select().from(assets).where(and(base, eq(assets.id, link.asset_id))).limit(1);
    }
    if (link.collection_id) {
      const col = (await db.select().from(collections).where(and(eq(collections.id, link.collection_id), isNull(collections.deleted_at))).limit(1))[0];
      if (!col) return [];
      return db.select().from(assets).where(and(base, eq(assets.collection_id, col.id))).orderBy(asc(assets.name)).limit(200);
    }
    return [];
  }

  app.get<{ Params: { token: string } }>('/s/:token', { preHandler: ipRateLimit(deps, 'share-view', 60) }, async (request) => {
    const { link, ws } = await loadLink(request, { checkPassword: true });
    const rows = await linkAssets(link);
    if (rows.length === 0 && link.link_type === 'asset') throw gone('The shared file is no longer available', 'LINK_REVOKED');

    const ids = rows.map((r) => r.id);
    const previews = ids.length ? await db.select().from(asset_previews).where(inArray(asset_previews.asset_id, ids)) : [];
    const uploaders = rows.length
      ? await db.select({ id: workspace_members.id, name: workspace_members.display_name }).from(workspace_members).where(inArray(workspace_members.id, [...new Set(rows.map((r) => r.uploaded_by))]))
      : [];

    // A download grant lets the browser fetch files without sending the password again.
    let grant: string | null = null;
    if (link.permission === 'download') {
      grant = randomToken(18);
      await kv.set(`share-grant:${grant}`, link.id, GRANT_TTL);
    }

    const items: PublicShareAsset[] = [];
    for (const a of rows) {
      const p = previews.filter((x) => x.asset_id === a.id);
      // Data-saver: the share page loads the md preview (400px), not the original (FR7).
      const preview = p.find((x) => x.size === 'md') ?? p.find((x) => x.size === 'sm') ?? p.find((x) => x.size === 'lg');
      items.push({
        id: a.id,
        name: a.name,
        file_type: a.file_type,
        size_bytes: a.size_bytes,
        blur_hash: a.blur_hash,
        preview_url: preview ? await storage.presign(preview.storage_key, config.presignExpirySeconds) : null,
        download_url: grant ? `${config.apiBaseUrl}/api/v1/s/${link.token}/download?asset=${a.id}&grant=${grant}` : null,
        approval_status: a.approval_status,
        uploaded_by: uploaders.find((u) => u.id === a.uploaded_by)?.name ?? ws.name,
        created_at: a.created_at.toISOString()
      });
    }

    await db.update(share_links).set({ access_count: sql`${share_links.access_count} + 1`, last_accessed_at: new Date() }).where(eq(share_links.id, link.id));
    if (link.notify_on_access) {
      // At most one "link opened" alert per link per hour.
      const throttle = `share-accessed:${link.id}`;
      if (!(await kv.get(throttle))) {
        await kv.set(throttle, '1', 3600);
        const name = rows[0]?.name ?? 'your shared files';
        await notify(deps, { workspaceId: ws.id, audience: { memberIds: [link.created_by] }, type: 'share_accessed', title: `Someone opened your link to ${name}`, shareLinkId: link.id, assetId: rows[0]?.id ?? null }).catch(() => undefined);
        void emitWebhook(deps, ws.id, 'share_link.accessed', { share_link_id: link.id, asset_id: link.asset_id, collection_id: link.collection_id });
      }
    }

    const collectionName = link.collection_id ? (await db.select({ name: collections.name }).from(collections).where(eq(collections.id, link.collection_id)).limit(1))[0]?.name ?? null : null;
    const view: PublicShareView = {
      link_type: link.link_type as 'asset' | 'collection',
      workspace: { name: ws.name },
      permission: link.permission as 'view' | 'download',
      is_whatsapp: link.is_whatsapp,
      expires_at: link.expires_at?.toISOString() ?? null,
      collection: collectionName ? { name: collectionName } : null,
      assets: items
    };
    return ok(view);
  });

  /** POST /s/:token/action — the client approves or asks for a revision. */
  app.post<{ Params: { token: string } }>('/s/:token/action', { config: { idempotent: false }, preHandler: ipRateLimit(deps, 'share-action', 30) }, async (request) => {
    const { link, ws } = await loadLink(request, { checkPassword: true });
    const body = parse(actionSchema, request.body);
    const targetId = link.link_type === 'asset' ? link.asset_id : body.asset_id;
    if (!targetId) throw badRequest('asset_id is required for a folder link');
    const target = (await linkAssets(link)).find((a) => a.id === targetId);
    if (!target) throw notFound('Asset');
    if (body.action === 'revision_requested' && !body.note) throw badRequest('Tell the team what to change in the note');

    await db.transaction(async (tx) => {
      await tx.update(assets).set({ approval_status: body.action, updated_at: new Date() }).where(eq(assets.id, target.id));
      await tx.insert(approval_events).values({
        share_link_id: link.id,
        asset_id: target.id,
        action: body.action,
        client_note: body.note ?? null,
        client_name: body.name ?? null,
        client_ip: request.ip.slice(0, 45),
        client_ua: (headerValue(request, 'user-agent') ?? '').slice(0, 500)
      });
    });

    const who = body.name || 'Your client';
    const title = body.action === 'approved' ? `${who} approved ${target.name}` : `${who} asked for changes to ${target.name}`;
    await notify(deps, {
      workspaceId: ws.id,
      audience: { memberIds: [target.uploaded_by, link.created_by], roles: ['admin'] },
      type: 'approval',
      title,
      body: body.note ?? null,
      assetId: target.id,
      shareLinkId: link.id
    }).catch((err) => request.log.warn({ err }, 'approval notification failed'));
    void emitWebhook(deps, ws.id, body.action === 'approved' ? 'asset.approved' : 'asset.revision_requested', {
      asset_id: target.id,
      asset_name: target.name,
      share_link_id: link.id,
      client_note: body.note ?? null
    });

    return ok({ message: `Your response has been sent to ${ws.name}.`, approval_status: body.action });
  });

  /** GET /s/:token/download?asset=&grant= — counts the download, then redirects to a pre-signed URL. */
  app.get<{ Params: { token: string }; Querystring: { asset?: string; grant?: string } }>(
    '/s/:token/download',
    { preHandler: ipRateLimit(deps, 'share-download', 60) },
    async (request, reply) => {
      const { link } = await loadLink(request, { checkPassword: false });
      if (link.permission !== 'download') throw new AppError(403, 'INSUFFICIENT_PERMISSION', 'This link is view-only');
      if (link.password_hash) {
        const grantLink = request.query.grant ? await kv.get(`share-grant:${request.query.grant}`) : null;
        if (grantLink !== link.id) throw new AppError(401, 'PASSWORD_REQUIRED', 'Open the link again and enter the password');
      }
      const target = (await linkAssets(link)).find((a) => a.id === (request.query.asset ?? link.asset_id));
      if (!target) throw notFound('Asset');
      if (link.single_use) {
        // Atomic claim so two quick clicks can't both download a single-use link.
        const claimed = await db
          .update(share_links)
          .set({ download_count: sql`${share_links.download_count} + 1` })
          .where(and(eq(share_links.id, link.id), lt(share_links.download_count, 1)))
          .returning({ id: share_links.id });
        if (!claimed[0]) throw gone('This single-use link has already been used', 'LINK_EXPIRED');
      } else {
        await db.update(share_links).set({ download_count: sql`${share_links.download_count} + 1` }).where(eq(share_links.id, link.id));
      }
      const url = await storage.presign(target.storage_key, config.presignExpirySeconds);
      return reply.redirect(url, 302);
    }
  );
}
