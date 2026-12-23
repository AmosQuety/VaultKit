import type { FastifyReply, FastifyRequest } from 'fastify';
import { limitsForPlan } from '@vaultkit/shared';
import type { AppDeps } from '../deps';
import { AppError } from '../lib/errors';

interface Bucket {
  key: string;
  limit: number;
}

async function hit(deps: AppDeps, reply: FastifyReply, bucket: Bucket) {
  const window = deps.config.rateLimitWindowSeconds;
  const slot = Math.floor(Date.now() / 1000 / window);
  const key = `rl:${bucket.key}:${slot}`;
  let count: number;
  try {
    count = await deps.kv.incr(key, window + 1);
  } catch {
    return; // If Redis is down, fail open rather than lock everyone out.
  }
  const reset = (slot + 1) * window;
  reply.header('x-ratelimit-limit', bucket.limit);
  reply.header('x-ratelimit-remaining', Math.max(0, bucket.limit - count));
  reply.header('x-ratelimit-reset', reset);
  if (count > bucket.limit) {
    reply.header('retry-after', Math.max(1, reset - Math.floor(Date.now() / 1000)));
    throw new AppError(429, 'RATE_LIMITED', 'Too many requests. Try again shortly.');
  }
}

export type RouteBucket = 'upload' | 'share' | 'presign';

const ROUTE_LIMITS: Record<RouteBucket, Record<string, number>> = {
  upload: { free: 50, pro: 200, agency: 500 },
  share: { free: 20, pro: 100, agency: 300 },
  presign: { free: 60, pro: 300, agency: 1000 }
};

/** Global per-user limit by plan (docs/vaultkit-api.md "Rate Limits"), plus an optional route bucket. */
export function rateLimit(deps: AppDeps, bucket?: RouteBucket) {
  return async function rateLimitHandler(request: FastifyRequest, reply: FastifyReply) {
    const auth = request.auth;
    if (!auth) return;
    const plan = auth.workspace.plan;
    await hit(deps, reply, { key: `u:${auth.workspace.id}:${auth.userId}`, limit: limitsForPlan(plan).requests_per_minute });
    if (bucket) {
      const limit = ROUTE_LIMITS[bucket][plan] ?? ROUTE_LIMITS[bucket].free;
      // Upload limits are per workspace (NFR7); the others are per user.
      const who = bucket === 'upload' ? `w:${auth.workspace.id}` : `u:${auth.workspace.id}:${auth.userId}`;
      await hit(deps, reply, { key: `${bucket}:${who}`, limit });
    }
  };
}

/** Limit for public, unauthenticated routes such as share links, by client IP. */
export function ipRateLimit(deps: AppDeps, name: string, limit: number) {
  return async function ipRateLimitHandler(request: FastifyRequest, reply: FastifyReply) {
    await hit(deps, reply, { key: `ip:${name}:${request.ip}`, limit });
  };
}
