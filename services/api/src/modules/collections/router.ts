import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../../deps';
import { ok } from '../../lib/http';
import { protect } from '../../middleware';
import { parse, requireAuth } from '../../middleware/auth.exports';
import { listAssets, type ListAssetsQuery } from '../assets/service';
import { createCollection, deleteCollection, getCollectionDetail, getCollectionRow, listCollections, updateCollection } from './service';

const createSchema = z.object({ name: z.string().trim().min(1).max(255), parent_id: z.string().uuid().nullable().optional() });
const updateSchema = z.object({ name: z.string().trim().min(1).max(255).optional(), parent_id: z.string().uuid().nullable().optional() });

export async function collectionRoutes(app: FastifyInstance, deps: AppDeps) {
  app.post('/collections', { preHandler: protect(deps, { scope: 'files:upload', roles: ['editor', 'admin'] }) }, async (request, reply) => {
    const auth = requireAuth(request);
    const body = parse(createSchema, request.body);
    return reply.status(201).send(ok(await createCollection(deps, auth.workspace.id, auth.member.id, body.name, body.parent_id ?? null)));
  });

  /** GET /collections[?parent_id=] — folders at the root, or inside parent_id. */
  app.get<{ Querystring: { parent_id?: string } }>('/collections', { preHandler: protect(deps, { scope: 'files:read' }) }, async (request) => {
    const auth = requireAuth(request);
    if (request.query.parent_id) await getCollectionRow(deps, auth.workspace.id, request.query.parent_id);
    const items = await listCollections(deps, auth.workspace.id, request.query.parent_id ?? null);
    return ok(items, { hasMore: false, total: items.length, cursor: null });
  });

  app.get<{ Params: { id: string } }>('/collections/:id', { preHandler: protect(deps, { scope: 'files:read' }) }, async (request) => {
    const auth = requireAuth(request);
    return ok(await getCollectionDetail(deps, auth.workspace.id, request.params.id));
  });

  app.patch<{ Params: { id: string } }>('/collections/:id', { preHandler: protect(deps, { scope: 'files:upload', roles: ['editor', 'admin'] }) }, async (request) => {
    const auth = requireAuth(request);
    return ok(await updateCollection(deps, auth.workspace.id, request.params.id, parse(updateSchema, request.body)));
  });

  app.delete<{ Params: { id: string } }>('/collections/:id', { preHandler: protect(deps, { scope: 'files:delete', roles: ['editor', 'admin'] }) }, async (request) => {
    const auth = requireAuth(request);
    return ok(await deleteCollection(deps, auth.workspace.id, request.params.id));
  });

  /** GET /collections/:id/assets — cursor paginated, with sort, order and type filters. */
  app.get<{ Params: { id: string } }>('/collections/:id/assets', { preHandler: protect(deps, { scope: 'files:read' }) }, async (request) => {
    const auth = requireAuth(request);
    await getCollectionRow(deps, auth.workspace.id, request.params.id);
    const { items, meta } = await listAssets(deps, auth.workspace.id, { ...(request.query as ListAssetsQuery), collection_id: request.params.id });
    return ok(items, meta);
  });
}
