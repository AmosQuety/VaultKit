import type { FastifyReply, FastifyRequest, preHandlerHookHandler } from 'fastify';
import { and, eq, isNull } from 'drizzle-orm';
import type { AuthScope, UserRole } from '@vaultkit/shared';
import type { AppDeps } from '../deps';
import { workspaces, workspace_members } from '../db/schema';
import { AppError, badRequest, forbidden, unauthorized } from '../lib/errors';
import { headerValue, parseCookies } from '../lib/http';
import { clientIdFromClaims, scopesFromClaims } from '../auth/tokens';

export const ACCESS_COOKIE = 'vk_access';
export const REFRESH_COOKIE = 'vk_refresh';
export const WORKSPACE_COOKIE = 'vk_workspace';

export type WorkspaceRow = typeof workspaces.$inferSelect;
export type MemberRow = typeof workspace_members.$inferSelect;

export interface RequestAuth {
  userId: string;
  email: string;
  scopes: AuthScope[];
  workspace: WorkspaceRow;
  member: MemberRow & { role: UserRole };
}

declare module 'fastify' {
  interface FastifyRequest {
    auth?: RequestAuth;
  }
}

const VAULTKIT_SCOPES: AuthScope[] = ['files:read', 'files:upload', 'files:delete', 'workspace:manage', 'billing:manage'];

/** What each role may ever do inside a workspace (FR2). */
export const ROLE_SCOPES: Record<UserRole, AuthScope[]> = {
  admin: ['files:read', 'files:upload', 'files:delete', 'workspace:manage', 'billing:manage'],
  editor: ['files:read', 'files:upload', 'files:delete'],
  viewer: ['files:read']
};

/**
 * Effective scopes are what the token grants AND what the member's role allows, so a
 * demoted member loses access on their next request (zero-trust, NFR3). AuthHub's
 * refresh grant currently issues tokens with no scopes at all; for those tokens the
 * role decides alone, otherwise every session would break after 15 minutes.
 */
export function effectiveScopes(tokenScopes: string[], role: UserRole): AuthScope[] {
  const allowed = ROLE_SCOPES[role] ?? [];
  const granted = tokenScopes.filter((s): s is AuthScope => (VAULTKIT_SCOPES as string[]).includes(s));
  if (granted.length === 0) return [...allowed];
  return allowed.filter((s) => granted.includes(s));
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function bearerToken(request: FastifyRequest): string | null {
  const header = headerValue(request, 'authorization');
  if (header?.startsWith('Bearer ')) return header.slice(7).trim() || null;
  return parseCookies(request.headers.cookie)[ACCESS_COOKIE] ?? null;
}

async function findWorkspace(deps: AppDeps, where: { clientId?: string; ref?: string }): Promise<WorkspaceRow | null> {
  const base = isNull(workspaces.deleted_at);
  let cond;
  if (where.clientId) cond = and(base, eq(workspaces.authhub_client_id, where.clientId));
  else if (where.ref && UUID_RE.test(where.ref)) cond = and(base, eq(workspaces.id, where.ref));
  else if (where.ref) cond = and(base, eq(workspaces.slug, where.ref));
  else return null;
  const rows = await deps.db.select().from(workspaces).where(cond).limit(1);
  return rows[0] ?? null;
}

/**
 * Zero-trust chain from docs/Vaultkit AUTHHUB_REFERENCE.md: verify the token against
 * AuthHub's JWKS, resolve the workspace, confirm active membership, attach `request.auth`.
 * The workspace comes from the token's client id when AuthHub includes one, otherwise
 * from the `X-Workspace-ID` header (id or slug) or the `vk_workspace` cookie.
 */
export async function authenticate(deps: AppDeps, request: FastifyRequest): Promise<RequestAuth> {
  const token = bearerToken(request);
  if (!token) throw unauthorized('Missing bearer token');

  let claims: Record<string, unknown>;
  let sub: string;
  try {
    const verified = await deps.verifyToken(token);
    claims = verified.claims;
    sub = verified.sub;
  } catch (err) {
    throw unauthorized((err as Error).message || 'Invalid token');
  }

  const tokenClientId = clientIdFromClaims(claims);
  const requested = headerValue(request, 'x-workspace-id') ?? parseCookies(request.headers.cookie)[WORKSPACE_COOKIE];
  let workspace: WorkspaceRow | null;
  if (tokenClientId) {
    workspace = await findWorkspace(deps, { clientId: tokenClientId });
    if (workspace && requested && requested !== workspace.id && requested !== workspace.slug) {
      throw forbidden('This token was issued for a different workspace');
    }
  } else if (requested) {
    workspace = await findWorkspace(deps, { ref: requested });
  } else {
    throw new AppError(400, 'MISSING_WORKSPACE', 'Send X-Workspace-ID with the workspace id or slug');
  }
  if (!workspace) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Workspace not found');

  const members = await deps.db
    .select()
    .from(workspace_members)
    .where(and(eq(workspace_members.workspace_id, workspace.id), eq(workspace_members.authhub_user_id, sub), isNull(workspace_members.deleted_at)))
    .limit(1);
  const member = members[0];
  if (!member) throw forbidden('You are not a member of this workspace', 'NOT_A_MEMBER');

  const role = (['admin', 'editor', 'viewer'].includes(member.role) ? member.role : 'viewer') as UserRole;
  return {
    userId: sub,
    email: typeof claims.email === 'string' ? claims.email : member.email,
    scopes: effectiveScopes(scopesFromClaims(claims), role),
    workspace,
    member: { ...member, role }
  };
}

export interface GuardOptions {
  scope?: AuthScope;
  roles?: UserRole[];
}

/** preHandler that authenticates and then enforces a scope and/or role (workplan 1-C). */
export function guard(deps: AppDeps, opts: GuardOptions = {}): preHandlerHookHandler {
  return async function guardHandler(request: FastifyRequest, _reply: FastifyReply) {
    if (!request.auth) request.auth = await authenticate(deps, request);
    const auth = request.auth;
    if (opts.scope && !auth.scopes.includes(opts.scope)) {
      throw forbidden(`This needs the ${opts.scope} permission`);
    }
    if (opts.roles && !opts.roles.includes(auth.member.role)) {
      throw forbidden(`This needs the ${opts.roles.join(' or ')} role`);
    }
  };
}

export function requireAuth(request: FastifyRequest): RequestAuth {
  if (!request.auth) throw unauthorized();
  return request.auth;
}

/** Rejects a path parameter that names a different workspace from the caller's. */
export function assertSameWorkspace(auth: RequestAuth, workspaceId: string) {
  if (!UUID_RE.test(workspaceId)) throw badRequest('Workspace id must be a UUID');
  if (auth.workspace.id !== workspaceId) throw forbidden('You can only manage the workspace you are signed in to');
}
