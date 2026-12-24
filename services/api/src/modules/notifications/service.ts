import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { NotificationPreferences, UserRole } from '@vaultkit/shared';
import type { AppDeps } from '../../deps';
import { notifications, notification_preferences, push_tokens, workspace_members } from '../../db/schema';

export type NotificationType = 'approval' | 'upload_ready' | 'share_accessed' | 'quota_warning' | 'member_joined' | 'processing_failed' | 'mention';

export const DEFAULT_PREFERENCES: NotificationPreferences = {
  approval: true,
  upload_ready: true,
  share_accessed: true,
  quota_warning: true,
  member_joined: true
};

function prefKey(type: NotificationType): keyof NotificationPreferences | null {
  switch (type) {
    case 'approval':
      return 'approval';
    case 'upload_ready':
    case 'processing_failed':
      return 'upload_ready';
    case 'share_accessed':
      return 'share_accessed';
    case 'quota_warning':
      return 'quota_warning';
    case 'member_joined':
      return 'member_joined';
    default:
      return null;
  }
}

export interface NotifyInput {
  workspaceId: string;
  /** Who should hear about it: explicit members, members with given roles, or both. */
  audience: { memberIds?: string[]; roles?: UserRole[] };
  type: NotificationType;
  title: string;
  body?: string | null;
  assetId?: string | null;
  shareLinkId?: string | null;
}

/** Writes in-app notifications for each recipient who wants this type, then sends push (FR8). */
export async function notify(deps: AppDeps, input: NotifyInput): Promise<number> {
  const { db } = deps;
  const conds = [eq(workspace_members.workspace_id, input.workspaceId), isNull(workspace_members.deleted_at)];
  const members = await db.select({ id: workspace_members.id, role: workspace_members.role }).from(workspace_members).where(and(...conds));
  const wanted = new Set(input.audience.memberIds ?? []);
  const recipients = members.filter((m) => wanted.has(m.id) || (input.audience.roles ?? []).includes(m.role as UserRole)).map((m) => m.id);
  if (recipients.length === 0) return 0;

  const prefs = await db.select().from(notification_preferences).where(inArray(notification_preferences.member_id, recipients));
  const key = prefKey(input.type);
  const allowed = recipients.filter((id) => {
    if (!key) return true;
    const row = prefs.find((p) => p.member_id === id);
    const p = { ...DEFAULT_PREFERENCES, ...((row?.preferences as Partial<NotificationPreferences>) ?? {}) };
    return p[key] !== false;
  });
  if (allowed.length === 0) return 0;

  await db.insert(notifications).values(
    allowed.map((memberId) => ({
      workspace_id: input.workspaceId,
      member_id: memberId,
      type: input.type,
      title: input.title.slice(0, 255),
      body: input.body ?? null,
      asset_id: input.assetId ?? null,
      share_link_id: input.shareLinkId ?? null
    }))
  );

  const tokens = await db.select({ token: push_tokens.token }).from(push_tokens).where(inArray(push_tokens.member_id, allowed));
  if (tokens.length > 0) {
    await deps.notifier.push(
      tokens.map((t) => t.token),
      { title: input.title, body: input.body, data: { type: input.type, asset_id: input.assetId ?? null, workspace_id: input.workspaceId } }
    );
  }
  return allowed.length;
}
