import type { FastifyInstance } from 'fastify';
import { and, asc, eq, gt, isNull } from 'drizzle-orm';
import { z } from 'zod';
import type { AppDeps } from '../../deps';
import { workspace_invites, workspace_members, workspaces } from '../../db/schema';
import { AppError, badRequest, forbidden, notFound } from '../../lib/errors';
import { headerValue, ok } from '../../lib/http';
import { safeEqual } from '../../lib/crypto';
import { protect } from '../../middleware';
import { assertSameWorkspace, parse, requireAuth } from '../../middleware/auth.exports';
import { ipRateLimit } from '../../middleware/rateLimit';
import { changeMemberRole, createWorkspace, getWorkspaceDetail, inviteMember, removeMember } from './service';

const slug = z
  .string()
  .min(3)
  .max(60)
  .regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/, 'Use lowercase letters, numbers and dashes');
const role = z.enum(['admin', 'editor', 'viewer']);

const createSchema = z.object({
  name: z.string().trim().min(2).max(255),
  slug,
  email: z.string().email(),
  password: z.string().min(8).max(200),
  display_name: z.string().trim().min(1).max(255).optional(),
  authhub_tenant_id: z.string().min(1).max(255),
  authhub_client_id: z.string().min(1).max(255),
  authhub_client_secret: z.string().min(1).max(500)
});
const updateSchema = z.object({ name: z.string().trim().min(2).max(255).optional(), logo_url: z.string().url().max(2000).nullable().optional() });
const inviteSchema = z.object({ email: z.string().email(), role });
const roleSchema = z.object({ role });
const deleteSchema = z.object({ confirm_slug: z.string() });

function memberDto(m: typeof workspace_members.$inferSelect) {
  return {
    id: m.id,
    email: m.email,
    display_name: m.display_name,
    avatar_url: m.avatar_url,
    role: m.role,
    joined_at: m.joined_at?.toISOString() ?? null,
    created_at: m.created_at.toISOString()
  };
}

export async function workspaceRoutes(app: FastifyInstance, deps: AppDeps) {
  const { db, config } = deps;

  /** POST /workspaces — create a workspace from an AuthHub tenant made in the AuthHub dashboard. */
  app.post('/workspaces', { config: { idempotent: false }, preHandler: ipRateLimit(deps, 'create-workspace', 10) }, async (request, reply) => {
    if (!config.allowWorkspaceCreation) throw forbidden('Workspace sign-up is turned off on this server');
    if (config.workspaceCreationToken) {
      const given = headerValue(request, 'x-workspace-creation-token') ?? '';
      if (!safeEqual(given, config.workspaceCreationToken)) throw forbidden('A valid X-Workspace-Creation-Token header is required');
    }
    const body = parse(createSchema, request.body);
    const result = await createWorkspace(deps, body);
    return reply.status(201).send(ok(result));
  });

  app.get('/workspaces/current', { preHandler: protect(deps) }, async (request) => {
    const auth = requireAuth(request);
    return ok(await getWorkspaceDetail(deps, auth.workspace.id));
  });

  app.get<{ Params: { id: string } }>('/workspaces/:id', { preHandler: protect(deps, { scope: 'files:read' }) }, async (request) => {
    const auth = requireAuth(request);
    assertSameWorkspace(auth, request.params.id);
    return ok(await getWorkspaceDetail(deps, request.params.id));
  });

  app.patch<{ Params: { id: string } }>('/workspaces/:id', { preHandler: protect(deps, { scope: 'workspace:manage', roles: ['admin'] }) }, async (request) => {
    const auth = requireAuth(request);
    assertSameWorkspace(auth, request.params.id);
    const body = parse(updateSchema, request.body);
    if (Object.keys(body).length === 0) throw badRequest('Nothing to update');
    await db.update(workspaces).set({ ...body, updated_at: new Date() }).where(eq(workspaces.id, auth.workspace.id));
    return ok(await getWorkspaceDetail(deps, auth.workspace.id));
  });

  /** Danger zone: soft-deletes the workspace. The caller must type the slug to confirm. */
  app.delete<{ Params: { id: string } }>('/workspaces/:id', { preHandler: protect(deps, { scope: 'workspace:manage', roles: ['admin'] }) }, async (request) => {
    const auth = requireAuth(request);
    assertSameWorkspace(auth, request.params.id);
    const body = parse(deleteSchema, request.body ?? {});
    if (body.confirm_slug !== auth.workspace.slug) throw badRequest('confirm_slug must match the workspace slug');
    await db.update(workspaces).set({ deleted_at: new Date(), updated_at: new Date() }).where(eq(workspaces.id, auth.workspace.id));
    return ok({ id: auth.workspace.id, deleted: true });
  });

  app.get<{ Params: { id: string } }>('/workspaces/:id/members', { preHandler: protect(deps, { scope: 'files:read' }) }, async (request) => {
    const auth = requireAuth(request);
    assertSameWorkspace(auth, request.params.id);
    const rows = await db
      .select()
      .from(workspace_members)
      .where(and(eq(workspace_members.workspace_id, auth.workspace.id), isNull(workspace_members.deleted_at)))
      .orderBy(asc(workspace_members.created_at));
    return ok(rows.map(memberDto));
  });

  app.post<{ Params: { id: string } }>('/workspaces/:id/members/invite', { preHandler: protect(deps, { scope: 'workspace:manage', roles: ['admin'] }) }, async (request) => {
    const auth = requireAuth(request);
    assertSameWorkspace(auth, request.params.id);
    const body = parse(inviteSchema, request.body);
    return ok(await inviteMember(deps, auth.workspace, { email: body.email, role: body.role, invitedBy: auth.member.id }));
  });

  app.get<{ Params: { id: string } }>('/workspaces/:id/invites', { preHandler: protect(deps, { scope: 'workspace:manage', roles: ['admin'] }) }, async (request) => {
    const auth = requireAuth(request);
    assertSameWorkspace(auth, request.params.id);
    const rows = await db
      .select()
      .from(workspace_invites)
      .where(
        and(
          eq(workspace_invites.workspace_id, auth.workspace.id),
          isNull(workspace_invites.accepted_at),
          isNull(workspace_invites.revoked_at),
          gt(workspace_invites.expires_at, new Date())
        )
      )
      .orderBy(asc(workspace_invites.created_at));
    return ok(rows.map((i) => ({ id: i.id, email: i.email, role: i.role, expires_at: i.expires_at.toISOString(), created_at: i.created_at.toISOString() })));
  });

  app.delete<{ Params: { id: string; inviteId: string } }>('/workspaces/:id/invites/:inviteId', { preHandler: protect(deps, { scope: 'workspace:manage', roles: ['admin'] }) }, async (request) => {
    const auth = requireAuth(request);
    assertSameWorkspace(auth, request.params.id);
    const rows = await db
      .update(workspace_invites)
      .set({ revoked_at: new Date() })
      .where(and(eq(workspace_invites.id, request.params.inviteId), eq(workspace_invites.workspace_id, auth.workspace.id), isNull(workspace_invites.accepted_at)))
      .returning();
    if (!rows[0]) throw notFound('Invite');
    return ok({ id: rows[0].id, revoked: true });
  });

  app.patch<{ Params: { id: string; memberId: string } }>('/workspaces/:id/members/:memberId', { preHandler: protect(deps, { scope: 'workspace:manage', roles: ['admin'] }) }, async (request) => {
    const auth = requireAuth(request);
    assertSameWorkspace(auth, request.params.id);
    const body = parse(roleSchema, request.body);
    return ok(memberDto(await changeMemberRole(deps, auth.workspace.id, request.params.memberId, body.role)));
  });

  app.delete<{ Params: { id: string; memberId: string } }>('/workspaces/:id/members/:memberId', { preHandler: protect(deps, { scope: 'workspace:manage', roles: ['admin'] }) }, async (request) => {
    const auth = requireAuth(request);
    assertSameWorkspace(auth, request.params.id);
    if (request.params.memberId === auth.member.id) throw new AppError(409, 'CONFLICT', 'Ask another admin to remove you');
    const removed = await removeMember(deps, auth.workspace.id, request.params.memberId);
    return ok({ id: removed.id, removed: true });
  });
}
