import type { FastifyInstance } from 'fastify';
import { and, desc, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { NotificationPreferences } from '@vaultkit/shared';
import type { AppDeps } from '../../deps';
import { notifications, notification_preferences, push_tokens } from '../../db/schema';
import { ok } from '../../lib/http';
import { clampLimit, decodeCursor, encodeCursor } from '../../lib/cursor';
import { protect } from '../../middleware';
import { parse, requireAuth } from '../../middleware/auth.exports';
import { DEFAULT_PREFERENCES } from './service';

const readSchema = z.object({ notification_ids: z.array(z.string().uuid()).max(200).optional(), all: z.boolean().optional() });
const prefsSchema = z.object({
  approval: z.boolean().optional(),
  upload_ready: z.boolean().optional(),
  share_accessed: z.boolean().optional(),
  quota_warning: z.boolean().optional(),
  member_joined: z.boolean().optional()
});
const pushSchema = z.object({ token: z.string().min(10).max(255), platform: z.enum(['ios', 'android', 'web']).optional() });

export async function notificationRoutes(app: FastifyInstance, deps: AppDeps) {
  const { db } = deps;

  app.get('/notifications', { preHandler: protect(deps) }, async (request) => {
    const auth = requireAuth(request);
    const q = request.query as Record<string, string | undefined>;
    const limit = clampLimit(q.limit);
    const cursor = decodeCursor(q.cursor);
    const conds = [eq(notifications.member_id, auth.member.id)];
    if (q.unread_only === 'true') conds.push(isNull(notifications.read_at));
    if (cursor) {
      const at = new Date(String(cursor.v));
      conds.push(or(lt(notifications.created_at, at), and(eq(notifications.created_at, at), lt(notifications.id, cursor.id)))!);
    }
    const rows = await db.select().from(notifications).where(and(...conds)).orderBy(desc(notifications.created_at), desc(notifications.id)).limit(limit + 1);
    const page = rows.slice(0, limit);
    const [{ unread }] = await db
      .select({ unread: sql<number>`count(*)::int` })
      .from(notifications)
      .where(and(eq(notifications.member_id, auth.member.id), isNull(notifications.read_at)));
    const last = page[page.length - 1];
    return {
      success: true,
      data: page.map((n) => ({ id: n.id, type: n.type, title: n.title, body: n.body, asset_id: n.asset_id, read_at: n.read_at?.toISOString() ?? null, created_at: n.created_at.toISOString() })),
      meta: { cursor: rows.length > limit && last ? encodeCursor({ v: last.created_at.toISOString(), id: last.id }) : null, hasMore: rows.length > limit, unread: Number(unread) }
    };
  });

  app.post('/notifications/read', { preHandler: protect(deps) }, async (request) => {
    const auth = requireAuth(request);
    const body = parse(readSchema, request.body ?? {});
    const conds = [eq(notifications.member_id, auth.member.id), isNull(notifications.read_at)];
    if (!body.all) {
      if (!body.notification_ids?.length) return ok({ updated: 0 });
      conds.push(inArray(notifications.id, body.notification_ids));
    }
    const updated = await db.update(notifications).set({ read_at: new Date() }).where(and(...conds)).returning({ id: notifications.id });
    return ok({ updated: updated.length });
  });

  app.get('/notifications/preferences', { preHandler: protect(deps) }, async (request) => {
    const auth = requireAuth(request);
    const rows = await db.select().from(notification_preferences).where(eq(notification_preferences.member_id, auth.member.id)).limit(1);
    return ok({ ...DEFAULT_PREFERENCES, ...((rows[0]?.preferences as Partial<NotificationPreferences>) ?? {}) });
  });

  app.put('/notifications/preferences', { preHandler: protect(deps) }, async (request) => {
    const auth = requireAuth(request);
    const body = parse(prefsSchema, request.body ?? {});
    const rows = await db.select().from(notification_preferences).where(eq(notification_preferences.member_id, auth.member.id)).limit(1);
    const next = { ...DEFAULT_PREFERENCES, ...((rows[0]?.preferences as Partial<NotificationPreferences>) ?? {}), ...body };
    await db
      .insert(notification_preferences)
      .values({ member_id: auth.member.id, workspace_id: auth.workspace.id, preferences: next })
      .onConflictDoUpdate({ target: notification_preferences.member_id, set: { preferences: next, updated_at: new Date() } });
    return ok(next);
  });

  app.post('/notifications/push-tokens', { preHandler: protect(deps) }, async (request) => {
    const auth = requireAuth(request);
    const body = parse(pushSchema, request.body);
    await db.insert(push_tokens).values({ member_id: auth.member.id, token: body.token, platform: body.platform ?? null }).onConflictDoNothing();
    return ok({ registered: true });
  });

  app.delete<{ Params: { token: string } }>('/notifications/push-tokens/:token', { preHandler: protect(deps) }, async (request) => {
    const auth = requireAuth(request);
    await db.delete(push_tokens).where(and(eq(push_tokens.member_id, auth.member.id), eq(push_tokens.token, request.params.token)));
    return ok({ removed: true });
  });
}
