import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import { ZodError } from 'zod';
import { sql } from 'drizzle-orm';
import type { AppDeps } from './deps';
import { AppError } from './lib/errors';
import { registerIdempotencyStore } from './middleware/idempotency';
import { authRoutes } from './modules/auth/router';
import { workspaceRoutes } from './modules/workspaces/router';
import { collectionRoutes } from './modules/collections/router';
import { assetRoutes } from './modules/assets/router';
import { uploadRoutes } from './modules/assets/upload.router';
import { fileRoutes } from './modules/assets/files.router';
import { shareRoutes } from './modules/share/router';
import { publicShareRoutes } from './modules/share/public.router';
import { notificationRoutes } from './modules/notifications/router';
import { webhookRoutes } from './modules/webhooks/router';

export const API_PREFIX = '/api/v1';

/** Builds the Fastify app. All routes live under `/api/v1` (docs/vaultkit-api.md). */
export async function buildApp(deps: AppDeps, opts: FastifyServerOptions = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: opts.logger ?? { level: process.env.LOG_LEVEL ?? 'info', redact: ['req.headers.authorization', 'req.headers.cookie'] },
    trustProxy: true,
    bodyLimit: 2 * 1024 * 1024, // chunks are 512 KB; JSON bodies are small
    genReqId: (req) => (req.headers['x-request-id'] as string) || crypto.randomUUID(),
    ...opts
  });

  await app.register(cors, {
    origin: (origin, cb) => {
      // Same-origin and native app requests send no Origin header.
      if (!origin || deps.config.corsOrigins.includes(origin)) return cb(null, true);
      cb(null, false);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key', 'X-Workspace-ID', 'X-Chunk-Checksum', 'X-Share-Password', 'X-Request-ID'],
    exposedHeaders: ['X-RateLimit-Limit', 'X-RateLimit-Remaining', 'X-RateLimit-Reset', 'Idempotent-Replayed', 'X-Request-ID']
  });
  await app.register(helmet, {
    contentSecurityPolicy: false,
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    hsts: deps.config.nodeEnv === 'production' ? { maxAge: 31536000, includeSubDomains: true } : false
  });

  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: 8 * 1024 * 1024 }, (_req, body, done) => done(null, body));

  app.addHook('onSend', async (request, reply, payload) => {
    reply.header('x-request-id', request.id);
    return payload;
  });
  registerIdempotencyStore(app, deps);

  // Structured access log (NFR8): request id, user, workspace, duration. No file contents.
  app.addHook('onResponse', async (request, reply) => {
    request.log.info(
      {
        request_id: request.id,
        user_id: request.auth?.userId,
        workspace_id: request.auth?.workspace.id,
        action: `${request.method} ${request.routeOptions.url ?? request.url}`,
        status: reply.statusCode,
        duration_ms: Math.round(reply.elapsedTime)
      },
      'request completed'
    );
  });

  app.setErrorHandler((err, request, reply) => {
    if (err instanceof AppError) {
      return reply.status(err.status).send({ success: false, error: { code: err.code, message: err.message, status: err.status, ...(err.details ? { details: err.details } : {}) } });
    }
    if (err instanceof ZodError) {
      return reply.status(400).send({ success: false, error: { code: 'VALIDATION_ERROR', message: err.issues[0]?.message ?? 'Invalid request', status: 400 } });
    }
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status >= 400 && status < 500) {
      const code = status === 413 ? 'PAYLOAD_TOO_LARGE' : status === 415 ? 'UNSUPPORTED_MEDIA_TYPE' : 'VALIDATION_ERROR';
      return reply.status(status).send({ success: false, error: { code, message: (err as Error).message, status } });
    }
    request.log.error({ err }, 'Unhandled error');
    return reply.status(500).send({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Something went wrong on our side', status: 500 } });
  });

  app.setNotFoundHandler((request, reply) => {
    reply.status(404).send({ success: false, error: { code: 'RESOURCE_NOT_FOUND', message: `No route for ${request.method} ${request.url}`, status: 404 } });
  });

  app.get('/health', async () => ({ status: 'ok' }));

  await app.register(
    async (api) => {
      api.get('/health', async () => {
        let database = 'ok';
        try {
          await deps.db.execute(sql`select 1`);
        } catch {
          database = 'down';
        }
        return { status: database === 'ok' ? 'ok' : 'degraded', database };
      });
      await authRoutes(api, deps);
      await workspaceRoutes(api, deps);
      await collectionRoutes(api, deps);
      await assetRoutes(api, deps);
      await uploadRoutes(api, deps);
      await fileRoutes(api, deps);
      await shareRoutes(api, deps);
      await publicShareRoutes(api, deps);
      await notificationRoutes(api, deps);
      await webhookRoutes(api, deps);
    },
    { prefix: API_PREFIX }
  );

  return app;
}
