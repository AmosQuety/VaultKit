import type { FastifyInstance } from 'fastify';
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import type { AppDeps } from '../../deps';
import { webhook_endpoints } from '../../db/schema';
import { notFound } from '../../lib/errors';
import { ok } from '../../lib/http';
import { randomToken } from '../../lib/crypto';
import { protect } from '../../middleware';
import { parse, requireAuth } from '../../middleware/auth.exports';
import { WEBHOOK_EVENTS } from './service';

const createSchema = z.object({
  url: z
    .string()
    .url()
    .refine((u) => u.startsWith('https://') || process.env.NODE_ENV !== 'production', 'Webhook URLs must use https'),
  events: z.array(z.enum(WEBHOOK_EVENTS)).min(1)
});

export async function webhookRoutes(app: FastifyInstance, deps: AppDeps) {
  const admin = protect(deps, { scope: 'workspace:manage', roles: ['admin'] });

  app.get('/webhooks', { preHandler: admin }, async (request) => {
    const auth = requireAuth(request);
    const rows = await deps.db.select().from(webhook_endpoints).where(and(eq(webhook_endpoints.workspace_id, auth.workspace.id), isNull(webhook_endpoints.deleted_at)));
    return ok(rows.map((r) => ({ id: r.id, url: r.url, events: r.events, last_delivery_at: r.last_delivery_at?.toISOString() ?? null, last_delivery_status: r.last_delivery_status, created_at: r.created_at.toISOString() })));
  });

  /** The signing secret is shown once, here, and stored encrypted. */
  app.post('/webhooks', { preHandler: admin }, async (request, reply) => {
    const auth = requireAuth(request);
    const body = parse(createSchema, request.body);
    const secret = `whsec_${randomToken(24)}`;
    const [row] = await deps.db
      .insert(webhook_endpoints)
      .values({ workspace_id: auth.workspace.id, url: body.url, events: body.events, secret: deps.secrets.encrypt(secret), created_by: auth.member.id })
      .returning();
    return reply.status(201).send(ok({ id: row.id, url: row.url, events: row.events, secret }));
  });

  app.delete<{ Params: { id: string } }>('/webhooks/:id', { preHandler: admin }, async (request) => {
    const auth = requireAuth(request);
    const rows = await deps.db
      .update(webhook_endpoints)
      .set({ deleted_at: new Date() })
      .where(and(eq(webhook_endpoints.id, request.params.id), eq(webhook_endpoints.workspace_id, auth.workspace.id), isNull(webhook_endpoints.deleted_at)))
      .returning();
    if (!rows[0]) throw notFound('Webhook');
    return ok({ id: rows[0].id, deleted: true });
  });
}
