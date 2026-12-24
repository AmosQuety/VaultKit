import { and, eq, isNull } from 'drizzle-orm';
import type { AppDeps } from '../../deps';
import { webhook_endpoints } from '../../db/schema';
import { hmacHex } from '../../lib/crypto';

export const WEBHOOK_EVENTS = ['asset.approved', 'asset.revision_requested', 'asset.uploaded', 'member.joined', 'share_link.accessed'] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

/** Signs `${timestamp}.${body}` so receivers can reject replays (docs: X-VaultKit-Signature). */
export function signWebhook(secret: string, timestamp: number, body: string): string {
  return `sha256=${hmacHex(secret, `${timestamp}.${body}`)}`;
}

/** Sends an event to every endpoint of the workspace that subscribed to it. Never throws. */
export async function emitWebhook(deps: AppDeps, workspaceId: string, event: WebhookEvent, data: Record<string, unknown>, fetchImpl: typeof fetch = fetch) {
  let endpoints;
  try {
    endpoints = await deps.db.select().from(webhook_endpoints).where(and(eq(webhook_endpoints.workspace_id, workspaceId), isNull(webhook_endpoints.deleted_at)));
  } catch {
    return;
  }
  const targets = endpoints.filter((e) => Array.isArray(e.events) && (e.events as string[]).includes(event));
  await Promise.all(
    targets.map(async (endpoint) => {
      const timestamp = Math.floor(Date.now() / 1000);
      const body = JSON.stringify({ event, workspace_id: workspaceId, timestamp: new Date(timestamp * 1000).toISOString(), data });
      let status = 0;
      try {
        const secret = deps.secrets.decrypt(endpoint.secret);
        const res = await fetchImpl(endpoint.url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-VaultKit-Event': event, 'X-VaultKit-Timestamp': String(timestamp), 'X-VaultKit-Signature': signWebhook(secret, timestamp, body) },
          body,
          signal: AbortSignal.timeout(5000)
        });
        status = res.status;
      } catch {
        status = 0;
      }
      await deps.db.update(webhook_endpoints).set({ last_delivery_at: new Date(), last_delivery_status: status }).where(eq(webhook_endpoints.id, endpoint.id)).catch(() => undefined);
    })
  );
}
