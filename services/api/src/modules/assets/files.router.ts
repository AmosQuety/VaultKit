import type { FastifyInstance } from 'fastify';
import { LocalStorageAdapter, verifyLocalSignature } from '@vaultkit/storage-adapter';
import type { AppDeps } from '../../deps';
import { AppError, notFound } from '../../lib/errors';

const TYPES: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
  pdf: 'application/pdf', mp4: 'video/mp4', mov: 'video/quicktime', mp3: 'audio/mpeg', wav: 'audio/wav', txt: 'text/plain'
};

/**
 * Serves files for the local storage adapter (development) behind the same kind of
 * signed, expiring URL that R2/S3 give. Not registered when a cloud provider is used.
 */
export async function fileRoutes(app: FastifyInstance, deps: AppDeps) {
  if (!(deps.storage instanceof LocalStorageAdapter)) return;
  app.get('/files', async (request, reply) => {
    const q = request.query as Record<string, string | undefined>;
    const key = q.key ?? '';
    const expires = Number(q.expires);
    if (!key || !q.sig || !verifyLocalSignature(deps.config.storageSigningSecret, key, expires, q.sig)) {
      throw new AppError(403, 'INSUFFICIENT_PERMISSION', 'This file link is invalid or has expired');
    }
    let data: Buffer;
    try {
      data = await deps.storage.download(key);
    } catch {
      throw notFound('File');
    }
    const ext = key.split('.').pop()?.toLowerCase() ?? '';
    const type = TYPES[ext] ?? 'application/octet-stream';
    reply.header('content-type', type);
    // SVG can carry script, so it is always downloaded rather than shown inline.
    const filename = key.split('/').pop() ?? 'file';
    reply.header('content-disposition', `${q.download === '1' || ext === 'svg' ? 'attachment' : 'inline'}; filename="${filename.replace(/"/g, '')}"`);
    reply.header('cache-control', key.includes('/previews/') ? 'private, max-age=86400' : 'private, max-age=3600');
    reply.header('x-content-type-options', 'nosniff');
    return reply.send(data);
  });
}
