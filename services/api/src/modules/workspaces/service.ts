import { and, count, eq, isNull, gt, sql } from 'drizzle-orm';
import { limitsForPlan, type UserRole, type WorkspaceDetail } from '@vaultkit/shared';
import type { AppDeps } from '../../deps';
import { assets, subscriptions, workspace_invites, workspace_members, workspaces } from '../../db/schema';
import { AppError, conflict, notFound } from '../../lib/errors';
import type { WorkspaceRow } from '../../middleware/auth';

export const INVITE_TTL_DAYS = 7;

export function toWorkspaceDetail(ws: WorkspaceRow, memberCount: number): WorkspaceDetail {
  const limits = limitsForPlan(ws.plan);
  const quota = ws.storage_quota_bytes || limits.storage_bytes;
  return {
    id: ws.id,
    name: ws.name,
    slug: ws.slug,
    plan: ws.plan,
    logo_url: ws.logo_url,
    authhub_client_id: ws.authhub_client_id,
    storage_quota_bytes: quota,
    storage_used_bytes: ws.storage_used_bytes,
    storage_used_percent: quota > 0 ? Math.round((ws.storage_used_bytes / quota) * 10000) / 100 : 0,
    member_count: memberCount,
    limits,
    created_at: ws.created_at.toISOString()
  };
}

export async function getWorkspaceDetail(deps: AppDeps, workspaceId: string) {
  const rows = await deps.db.select().from(workspaces).where(and(eq(workspaces.id, workspaceId), isNull(workspaces.deleted_at))).limit(1);
  if (!rows[0]) throw notFound('Workspace');
  const [{ n }] = await deps.db.select({ n: count() }).from(workspace_members).where(and(eq(workspace_members.workspace_id, workspaceId), isNull(workspace_members.deleted_at)));
  const [{ pending }] = await deps.db
    .select({ pending: count() })
    .from(assets)
    .where(and(eq(assets.workspace_id, workspaceId), isNull(assets.deleted_at), eq(assets.approval_status, 'pending')));
  const [{ total }] = await deps.db.select({ total: count() }).from(assets).where(and(eq(assets.workspace_id, workspaceId), isNull(assets.deleted_at)));
  return { ...toWorkspaceDetail(rows[0], Number(n)), asset_count: Number(total), pending_approval_count: Number(pending) };
}

export interface CreateWorkspaceInput {
  name: string;
  slug: string;
  email: string;
  password: string;
  display_name?: string;
  authhub_tenant_id: string;
  authhub_client_id: string;
  authhub_client_secret: string;
}

/**
 * Phase 1 provisioning (DONE.md): the AuthHub tenant and OAuth client are created in the
 * AuthHub dashboard first, and their ids come in here. VaultKit checks the client secret
 * against AuthHub, registers the creator as a user in that tenant, then stores the
 * workspace with the secret encrypted, and makes the creator its admin.
 */
export async function createWorkspace(deps: AppDeps, input: CreateWorkspaceInput) {
  const { db, authhub, config, secrets } = deps;
  const slug = input.slug.toLowerCase();
  const clash = await db
    .select({ slug: workspaces.slug, client: workspaces.authhub_client_id, tenant: workspaces.authhub_tenant_id })
    .from(workspaces)
    .where(sql`${workspaces.slug} = ${slug} or ${workspaces.authhub_client_id} = ${input.authhub_client_id} or ${workspaces.authhub_tenant_id} = ${input.authhub_tenant_id}`)
    .limit(1);
  if (clash[0]?.slug === slug) throw conflict('That workspace slug is taken');
  if (clash[0]) throw conflict('That AuthHub tenant or client is already linked to a workspace');

  if (config.authhub.verifyClientOnCreate) {
    const valid = await authhub.verifyClientCredentials({ clientId: input.authhub_client_id, clientSecret: input.authhub_client_secret });
    if (!valid) throw new AppError(400, 'VALIDATION_ERROR', 'AuthHub did not accept that client id and secret');
  }

  const email = input.email.toLowerCase();
  const { userId } = await authhub.registerUser({ clientId: input.authhub_client_id, email, password: input.password, name: input.display_name ?? input.name });
  const limits = limitsForPlan('free');

  return db.transaction(async (tx) => {
    const [workspace] = await tx
      .insert(workspaces)
      .values({
        name: input.name,
        slug,
        authhub_tenant_id: input.authhub_tenant_id,
        authhub_client_id: input.authhub_client_id,
        authhub_client_secret: secrets.encrypt(input.authhub_client_secret),
        storage_quota_bytes: limits.storage_bytes,
        plan: 'free'
      })
      .returning();
    const [member] = await tx
      .insert(workspace_members)
      .values({ workspace_id: workspace.id, authhub_user_id: userId, email, display_name: input.display_name ?? email.split('@')[0], role: 'admin', joined_at: new Date() })
      .returning();
    await tx.insert(subscriptions).values({ workspace_id: workspace.id, plan: 'free', status: 'active', currency: 'UGX', amount: 0 });
    return {
      workspace: toWorkspaceDetail(workspace, 1),
      member: { id: member.id, email: member.email, role: member.role, display_name: member.display_name },
      login_url: `${config.webAppUrl}/login?workspace=${encodeURIComponent(slug)}`
    };
  });
}

async function activeAdminCount(deps: AppDeps, workspaceId: string) {
  const [{ n }] = await deps.db
    .select({ n: count() })
    .from(workspace_members)
    .where(and(eq(workspace_members.workspace_id, workspaceId), eq(workspace_members.role, 'admin'), isNull(workspace_members.deleted_at)));
  return Number(n);
}

async function getMember(deps: AppDeps, workspaceId: string, memberId: string) {
  const rows = await deps.db
    .select()
    .from(workspace_members)
    .where(and(eq(workspace_members.id, memberId), eq(workspace_members.workspace_id, workspaceId), isNull(workspace_members.deleted_at)))
    .limit(1);
  if (!rows[0]) throw notFound('Member');
  return rows[0];
}

export async function inviteMember(deps: AppDeps, ws: WorkspaceRow, input: { email: string; role: UserRole; invitedBy: string }) {
  const { db, config } = deps;
  const email = input.email.toLowerCase();
  const already = await db
    .select({ id: workspace_members.id })
    .from(workspace_members)
    .where(and(eq(workspace_members.workspace_id, ws.id), eq(workspace_members.email, email), isNull(workspace_members.deleted_at)))
    .limit(1);
  if (already[0]) throw conflict(`${email} is already a member of this workspace`);

  const limit = limitsForPlan(ws.plan).members;
  const now = new Date();
  const pending = await db
    .select()
    .from(workspace_invites)
    .where(and(eq(workspace_invites.workspace_id, ws.id), isNull(workspace_invites.accepted_at), isNull(workspace_invites.revoked_at), gt(workspace_invites.expires_at, now)));
  const existing = pending.find((i) => i.email === email);
  if (limit !== null && !existing) {
    const [{ n }] = await db.select({ n: count() }).from(workspace_members).where(and(eq(workspace_members.workspace_id, ws.id), isNull(workspace_members.deleted_at)));
    if (Number(n) + pending.length >= limit) {
      throw new AppError(409, 'PLAN_LIMIT_REACHED', `The ${ws.plan} plan allows ${limit} members, counting pending invites`);
    }
  }

  const expiresAt = new Date(now.getTime() + INVITE_TTL_DAYS * 24 * 60 * 60 * 1000);
  let invite;
  if (existing) {
    [invite] = await db.update(workspace_invites).set({ role: input.role, expires_at: expiresAt, invited_by: input.invitedBy }).where(eq(workspace_invites.id, existing.id)).returning();
  } else {
    [invite] = await db.insert(workspace_invites).values({ workspace_id: ws.id, email, role: input.role, invited_by: input.invitedBy, expires_at: expiresAt }).returning();
  }
  return {
    invite_id: invite.id,
    email: invite.email,
    role: invite.role,
    expires_at: invite.expires_at.toISOString(),
    // VaultKit sends no email itself; the admin shares this link (for example on WhatsApp).
    join_url: `${config.webAppUrl}/login?workspace=${encodeURIComponent(ws.slug)}`
  };
}

export async function changeMemberRole(deps: AppDeps, workspaceId: string, memberId: string, role: UserRole) {
  const member = await getMember(deps, workspaceId, memberId);
  if (member.role === 'admin' && role !== 'admin' && (await activeAdminCount(deps, workspaceId)) <= 1) {
    throw conflict('A workspace needs at least one admin. Make someone else an admin first.');
  }
  const [updated] = await deps.db.update(workspace_members).set({ role, updated_at: new Date() }).where(eq(workspace_members.id, member.id)).returning();
  return updated;
}

export async function removeMember(deps: AppDeps, workspaceId: string, memberId: string) {
  const member = await getMember(deps, workspaceId, memberId);
  if (member.role === 'admin' && (await activeAdminCount(deps, workspaceId)) <= 1) {
    throw conflict('You cannot remove the only admin of this workspace');
  }
  // Removal takes effect on the member's next request: every request re-checks membership.
  const [removed] = await deps.db.update(workspace_members).set({ deleted_at: new Date(), updated_at: new Date() }).where(eq(workspace_members.id, member.id)).returning();
  return removed;
}
