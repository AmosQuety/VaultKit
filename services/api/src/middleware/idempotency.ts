import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { and, eq, gt } from 'drizzle-orm';
import type { AppDeps } from '../deps';
import { idempotency_keys } from '../db/schema';
import { AppError } from '../lib/errors';
import { headerValue } from '../lib/http';
import { sha256Hex } from '../lib/crypto';

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const TTL_MS = 24 * 60 * 60 * 1000; // NFR4: cached for 24 hours

declare module 'fastify' {
  interface FastifyContextConfig {
    /** Set false on routes that are naturally idempotent or public. */
    idempotent?: boolean;
  }
  interface FastifyRequest {
    idempotencyKey?: string;
    idempotencyHash?: string;
  }
}

/**
 * NFR4 idempotency: every authenticated POST/PUT/PATCH/DELETE carries an
 * `Idempotency-Key`. A retry with the same key returns the stored response instead of
 * running again. Keys are scoped to the member, so two people can never collide.
 * Runs as a route preHandler after `guard`, so `request.auth` is set.
 */
export function idempotency(deps: AppDeps) {
  return async function idempotencyHandler(request: FastifyRequest, reply: FastifyReply) {
    if (!MUTATING.has(request.method) || request.routeOptions.config?.idempotent === false || !request.auth) return;
    const key = headerValue(request, 'idempotency-key')?.trim();
    if (!key) throw new AppError(400, 'MISSING_IDEMPOTENCY_KEY', 'Idempotency-Key header is required for this request');
    if (key.length > 64) throw new AppError(400, 'VALIDATION_ERROR', 'Idempotency-Key must be 64 characters or fewer');

    const scoped = `${request.auth.member.id}:${key}`;
    const hash = sha256Hex(`${request.method} ${request.url}\n${JSON.stringify(request.body ?? null)}`);
    const rows = await deps.db
      .select()
      .from(idempotency_keys)
      .where(and(eq(idempotency_keys.key, scoped), gt(idempotency_keys.expires_at, new Date())))
      .limit(1);
    const cached = rows[0];
    if (cached) {
      if (cached.request_hash && cached.request_hash !== hash) {
        throw new AppError(422, 'IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was already used for a different request');
      }
      reply.header('idempotent-replayed', 'true');
      return reply.status(cached.response_status).send(cached.response_body);
    }
    request.idempotencyKey = scoped;
    request.idempotencyHash = hash;
  };
}

/** Stores successful and client-error responses against their key (server errors stay retryable). */
export function registerIdempotencyStore(app: FastifyInstance, deps: AppDeps) {
  app.addHook('onSend', async (request, reply, payload) => {
    const key = request.idempotencyKey;
    if (!key || !request.auth || reply.statusCode >= 500 || reply.getHeader('idempotent-replayed')) return payload;
    if (typeof payload !== 'string') return payload;
    let body: unknown;
    try {
      body = JSON.parse(payload);
    } catch {
      return payload;
    }
    try {
      await deps.db
        .insert(idempotency_keys)
        .values({
          key,
          workspace_id: request.auth.workspace.id,
          member_id: request.auth.member.id,
          request_path: `${request.method} ${request.url}`.slice(0, 500),
          request_hash: request.idempotencyHash,
          response_status: reply.statusCode,
          response_body: body as object,
          expires_at: new Date(Date.now() + TTL_MS)
        })
        .onConflictDoNothing();
    } catch (err) {
      request.log.warn({ err }, 'Could not store idempotency key');
    }
    return payload;
  });
}
