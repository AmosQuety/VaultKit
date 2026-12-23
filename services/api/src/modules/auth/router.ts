import type { FastifyInstance } from 'fastify';
import { and, eq, isNull, gt } from 'drizzle-orm';
import { z } from 'zod';
import type { AppDeps } from '../../deps';
import { workspaces, workspace_members, workspace_invites } from '../../db/schema';
import { AppError, badRequest, forbidden, notFound, unauthorized } from '../../lib/errors';
import { headerValue, ok, parseCookies } from '../../lib/http';
import { randomToken } from '../../lib/crypto';
import { guard, requireAuth, parse, REFRESH_COOKIE, WORKSPACE_COOKIE } from '../../middleware/auth.exports';
import { ipRateLimit } from '../../middleware/rateLimit';
import { createPkcePair } from './authhub.client';
import { clearSessionCookies, setSessionCookies } from './session';
import { notify } from '../notifications/service';

const STATE_TTL = 5 * 60; // DONE.md: PKCE state lives 5 minutes

interface LoginState {
  workspaceId: string;
  codeVerifier: string;
  nonce: string;
  platform: 'web' | 'mobile';
  redirectUri: string;
  returnTo: string | null;
}

const callbackSchema = z.object({ code: z.string().min(1), state: z.string().min(1) });
const refreshSchema = z.object({ refresh_token: z.string().min(1).optional(), workspace: z.string().min(1).optional() }).optional();

function safeReturnTo(value: unknown): string | null {
  // Only same-app paths, never another site (open-redirect guard).
  return typeof value === 'string' && value.startsWith('/') && !value.startsWith('//') ? value.slice(0, 500) : null;
}

export async function authRoutes(app: FastifyInstance, deps: AppDeps) {
  const { config, db, kv, authhub, secrets } = deps;
  const webRedirect = `${config.webAppUrl}/auth/callback`;
  const mobileRedirects = new Set([config.mobileRedirectUri, ...(process.env.MOBILE_REDIRECT_URIS ?? '').split(',').map((s) => s.trim()).filter(Boolean)]);

  async function workspaceBySlug(slug: string) {
    const rows = await db.select().from(workspaces).where(and(eq(workspaces.slug, slug.toLowerCase()), isNull(workspaces.deleted_at))).limit(1);
    return rows[0] ?? null;
  }

  async function workspaceById(id: string) {
    const rows = await db.select().from(workspaces).where(and(eq(workspaces.id, id), isNull(workspaces.deleted_at))).limit(1);
    return rows[0] ?? null;
  }

  function clientSecretOf(ws: typeof workspaces.$inferSelect): string | null {
    return ws.authhub_client_secret ? secrets.decrypt(ws.authhub_client_secret) : null;
  }

  // Public: name and logo for the login screen.
  app.get<{ Params: { slug: string } }>('/auth/workspaces/:slug', { preHandler: ipRateLimit(deps, 'ws-lookup', 60) }, async (request) => {
    const ws = await workspaceBySlug(request.params.slug);
    if (!ws) throw notFound('Workspace');
    return ok({ name: ws.name, slug: ws.slug, logo_url: ws.logo_url });
  });

  /**
   * GET /auth/login?workspace=<slug>[&platform=mobile&redirect_uri=...][&return_to=/path]
   * Starts the AuthHub authorization-code + PKCE flow with the workspace's client_id.
   * `format=json` returns the URL instead of redirecting (used by the mobile app).
   */
  app.get('/auth/login', { preHandler: ipRateLimit(deps, 'login', 30) }, async (request, reply) => {
    const q = request.query as Record<string, string | undefined>;
    if (!q.workspace) throw badRequest('Query parameter "workspace" (the workspace slug) is required');
    const ws = await workspaceBySlug(q.workspace);
    if (!ws) throw notFound('Workspace');

    const platform = q.platform === 'mobile' ? 'mobile' : 'web';
    let redirectUri = webRedirect;
    if (platform === 'mobile') {
      redirectUri = q.redirect_uri ?? config.mobileRedirectUri;
      if (!mobileRedirects.has(redirectUri)) throw badRequest('redirect_uri is not an allowed mobile redirect');
    }

    const state = randomToken(24);
    const pkce = createPkcePair();
    const payload: LoginState = {
      workspaceId: ws.id,
      codeVerifier: pkce.codeVerifier,
      nonce: randomToken(16),
      platform,
      redirectUri,
      returnTo: safeReturnTo(q.return_to)
    };
    await kv.set(`login:${state}`, JSON.stringify(payload), STATE_TTL);

    const url = authhub.authorizeUrl({ clientId: ws.authhub_client_id, redirectUri, scope: config.authhub.scopes, state, codeChallenge: pkce.codeChallenge, nonce: payload.nonce });
    if (q.format === 'json') return ok({ authorize_url: url, state, expires_in: STATE_TTL });
    return reply.redirect(url, 302);
  });

  /**
   * POST /auth/callback { code, state }
   * Exchanges the code with AuthHub (server-side, with PKCE and the stored client secret),
   * links a pending invite on first sign-in, then sets HttpOnly cookies (web) or returns
   * the tokens (mobile).
   */
  app.post('/auth/callback', { config: { idempotent: false }, preHandler: ipRateLimit(deps, 'callback', 30) }, async (request, reply) => {
    const { code, state } = parse(callbackSchema, request.body);
    const raw = await kv.get(`login:${state}`);
    if (!raw) {
      throw new AppError(400, 'CSRF_STATE_EXPIRED', 'This sign-in link expired. Start signing in again.', { restart_url: `${config.webAppUrl}/login` });
    }
    const login = JSON.parse(raw) as LoginState;
    const ws = await workspaceById(login.workspaceId);
    if (!ws) throw notFound('Workspace');

    const tokens = await authhub.exchangeCode({ code, state, clientId: ws.authhub_client_id, clientSecret: clientSecretOf(ws), redirectUri: login.redirectUri, codeVerifier: login.codeVerifier });
    // Single use: the state is deleted only once the exchange worked (DONE.md, task 3).
    await kv.del(`login:${state}`);

    const access = await deps.verifyToken(tokens.access_token).catch((err) => {
      throw unauthorized(`AuthHub returned an access token VaultKit can't verify: ${(err as Error).message}`);
    });
    let identity: Record<string, unknown> = {};
    if (tokens.id_token) {
      const id = await deps.verifyToken(tokens.id_token, { audience: ws.authhub_client_id }).catch((err) => {
        throw unauthorized(`Invalid ID token: ${(err as Error).message}`);
      });
      if (id.sub !== access.sub) throw unauthorized('ID token and access token are for different users');
      if (id.claims.nonce !== undefined && id.claims.nonce !== login.nonce) throw unauthorized('ID token nonce mismatch');
      identity = id.claims;
    }
    const email = typeof identity.email === 'string' ? identity.email.toLowerCase() : null;
    const name = typeof identity.name === 'string' ? identity.name : null;

    const member = await resolveMember(deps, ws.id, access.sub, email, identity.email_verified === true, name);
    if (!member) {
      throw forbidden(
        email
          ? `${email} is not a member of ${ws.name}. Ask a workspace admin to invite you.`
          : `You are not a member of ${ws.name}. Ask a workspace admin to invite you.`,
        'NOT_A_MEMBER'
      );
    }

    const session = {
      user: { id: access.sub, email: email ?? member.email, name: name ?? member.display_name },
      member: { id: member.id, role: member.role, display_name: member.display_name },
      workspace: { id: ws.id, name: ws.name, slug: ws.slug, plan: ws.plan },
      return_to: login.returnTo
    };

    if (login.platform === 'mobile') {
      return ok({ ...session, access_token: tokens.access_token, refresh_token: tokens.refresh_token ?? null, expires_in: tokens.expires_in });
    }
    setSessionCookies(reply, config, { access: tokens.access_token, refresh: tokens.refresh_token, expiresIn: tokens.expires_in, workspaceId: ws.id });
    return ok({ ...session, expires_in: tokens.expires_in });
  });

  /** POST /auth/refresh — rotates tokens. Web sends nothing (cookies); mobile sends refresh_token + workspace. */
  app.post('/auth/refresh', { config: { idempotent: false }, preHandler: ipRateLimit(deps, 'refresh', 60) }, async (request, reply) => {
    const body = parse(refreshSchema, request.body ?? undefined) ?? {};
    const cookies = parseCookies(request.headers.cookie);
    const fromCookie = !body.refresh_token;
    const refreshToken = body.refresh_token ?? cookies[REFRESH_COOKIE];
    const workspaceRef = body.workspace ?? headerValue(request, 'x-workspace-id') ?? cookies[WORKSPACE_COOKIE];
    if (!refreshToken || !workspaceRef) {
      clearSessionCookies(reply, config);
      throw unauthorized('Session expired. Please sign in again.', 'SESSION_EXPIRED');
    }
    const ws = /^[0-9a-f-]{36}$/i.test(workspaceRef) ? await workspaceById(workspaceRef) : await workspaceBySlug(workspaceRef);
    if (!ws) throw notFound('Workspace');

    let tokens;
    try {
      tokens = await authhub.refresh({ refreshToken, clientId: ws.authhub_client_id, clientSecret: clientSecretOf(ws) });
    } catch (err) {
      if (err instanceof AppError && err.code === 'AUTHHUB_ERROR') throw err;
      if (fromCookie) clearSessionCookies(reply, config);
      throw unauthorized('Session expired. Please sign in again.', 'SESSION_EXPIRED');
    }
    if (fromCookie) {
      setSessionCookies(reply, config, { access: tokens.access_token, refresh: tokens.refresh_token, expiresIn: tokens.expires_in, workspaceId: ws.id });
      return ok({ expires_in: tokens.expires_in, workspace_id: ws.id });
    }
    return ok({ access_token: tokens.access_token, refresh_token: tokens.refresh_token ?? null, expires_in: tokens.expires_in, workspace_id: ws.id });
  });

  /** POST /auth/logout — revokes the AuthHub session and clears cookies. */
  app.post('/auth/logout', { config: { idempotent: false } }, async (request, reply) => {
    const body = (request.body ?? {}) as { refresh_token?: string };
    const refreshToken = body.refresh_token ?? parseCookies(request.headers.cookie)[REFRESH_COOKIE];
    if (refreshToken) await authhub.revoke(refreshToken);
    clearSessionCookies(reply, config);
    return ok({ signed_out: true });
  });

  /** GET /auth/me — who is signed in, in which workspace, and the other workspaces they belong to. */
  app.get('/auth/me', { preHandler: guard(deps) }, async (request) => {
    const auth = requireAuth(request);
    const others = await db
      .select({ id: workspaces.id, name: workspaces.name, slug: workspaces.slug, role: workspace_members.role })
      .from(workspace_members)
      .innerJoin(workspaces, eq(workspaces.id, workspace_members.workspace_id))
      .where(and(eq(workspace_members.authhub_user_id, auth.userId), isNull(workspace_members.deleted_at), isNull(workspaces.deleted_at)));
    return ok({
      user: { id: auth.userId, email: auth.email, name: auth.member.display_name },
      member: { id: auth.member.id, role: auth.member.role, display_name: auth.member.display_name, avatar_url: auth.member.avatar_url },
      workspace: { id: auth.workspace.id, name: auth.workspace.name, slug: auth.workspace.slug, plan: auth.workspace.plan, logo_url: auth.workspace.logo_url },
      scopes: auth.scopes,
      workspaces: others
    });
  });
}

/**
 * Finds the member for this AuthHub user, or turns a pending invite for their email into
 * a membership. Invites need an AuthHub-verified email unless INVITES_ALLOW_UNVERIFIED_EMAIL
 * is set, because anyone can register any address in a tenant.
 */
export async function resolveMember(deps: AppDeps, workspaceId: string, sub: string, email: string | null, emailVerified: boolean, name: string | null) {
  const { db } = deps;
  const existing = await db
    .select()
    .from(workspace_members)
    .where(and(eq(workspace_members.workspace_id, workspaceId), eq(workspace_members.authhub_user_id, sub), isNull(workspace_members.deleted_at)))
    .limit(1);
  if (existing[0]) {
    if (!existing[0].joined_at) {
      await db.update(workspace_members).set({ joined_at: new Date(), updated_at: new Date() }).where(eq(workspace_members.id, existing[0].id));
    }
    return existing[0];
  }
  if (!email) return null;
  const allowUnverified = ['1', 'true'].includes((process.env.INVITES_ALLOW_UNVERIFIED_EMAIL ?? '').toLowerCase());
  if (!emailVerified && !allowUnverified) return null;

  const invites = await db
    .select()
    .from(workspace_invites)
    .where(
      and(
        eq(workspace_invites.workspace_id, workspaceId),
        eq(workspace_invites.email, email),
        isNull(workspace_invites.accepted_at),
        isNull(workspace_invites.revoked_at),
        gt(workspace_invites.expires_at, new Date())
      )
    )
    .limit(1);
  const invite = invites[0];
  if (!invite) return null;

  const member = await db.transaction(async (tx) => {
    // A removed member who is invited again gets their old row back.
    const prior = await tx.select().from(workspace_members).where(and(eq(workspace_members.workspace_id, workspaceId), eq(workspace_members.authhub_user_id, sub))).limit(1);
    let row;
    if (prior[0]) {
      [row] = await tx
        .update(workspace_members)
        .set({ deleted_at: null, role: invite.role, email, display_name: name ?? prior[0].display_name, joined_at: new Date(), invited_by: invite.invited_by, updated_at: new Date() })
        .where(eq(workspace_members.id, prior[0].id))
        .returning();
    } else {
      [row] = await tx
        .insert(workspace_members)
        .values({ workspace_id: workspaceId, authhub_user_id: sub, email, display_name: name ?? email.split('@')[0], role: invite.role, invited_by: invite.invited_by, joined_at: new Date() })
        .returning();
    }
    await tx.update(workspace_invites).set({ accepted_at: new Date(), accepted_member_id: row.id }).where(eq(workspace_invites.id, invite.id));
    return row;
  });

  await notify(deps, {
    workspaceId,
    audience: { roles: ['admin'] },
    type: 'member_joined',
    title: `${member.display_name ?? email} joined the workspace`,
    body: `They joined as ${member.role}.`
  }).catch(() => undefined);
  return member;
}
