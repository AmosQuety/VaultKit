import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../../deps';
import { ok } from '../../lib/http';
import { protect } from '../../middleware';
import { parse, requireAuth } from '../../middleware/auth.exports';
import { createShareLink, listShareLinks, revokeShareLink } from './service';

const createSchema = z.object({
  asset_id: z.string().uuid().optional(),
  collection_id: z.string().uuid().optional(),
  permission: z.enum(['view', 'download']).default('view'),
  expires_in: z.enum(['1h', '24h', '7d', 'never', 'custom']).default('7d'),
  expires_at: z.string().optional(),
  password: z.string().min(4).max(200).optional(),
  is_whatsapp: z.boolean().default(false),
  single_use: z.boolean().default(false),
  notify_on_access: z.boolean().default(false)
});

export async function shareRoutes(app: FastifyInstance, deps: AppDeps) {
  app.post('/share', { preHandler: protect(deps, { scope: 'files:read', roles: ['editor', 'admin'], bucket: 'share' }) }, async (request, reply) => {
    const auth = requireAuth(request);
    return reply.status(201).send(ok(await createShareLink(deps, auth, parse(createSchema, request.body))));
  });

  app.get('/share', { preHandler: protect(deps, { scope: 'files:read' }) }, async (request) => {
    const auth = requireAuth(request);
    const q = request.query as Record<string, string | undefined>;
    return ok(await listShareLinks(deps, auth.workspace.id, { asset_id: q.asset_id, collection_id: q.collection_id, include_inactive: q.include_inactive === 'true' }));
  });

  app.delete<{ Params: { id: string } }>('/share/:id', { preHandler: protect(deps, { scope: 'files:read', roles: ['editor', 'admin'] }) }, async (request) => {
    const auth = requireAuth(request);
    return ok(await revokeShareLink(deps, auth, request.params.id));
  });
}
