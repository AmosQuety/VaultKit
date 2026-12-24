import { createStorageAdapter } from '@vaultkit/storage-adapter';
import { buildApp } from './app';
import { loadConfig, loadEnvFile } from './config';
import { createDb } from './db/client';
import { MemoryKV, RedisKV } from './lib/kv';
import { createBullQueue, InMemoryQueue } from './lib/queue';
import { createSecretBox } from './lib/crypto';
import { createJwksVerifier } from './auth/tokens';
import { createAuthHubClient } from './modules/auth/authhub.client';
import { createExpoNotifier } from './modules/notifications/notifier';
import type { AppDeps } from './deps';

async function main() {
  loadEnvFile();
  const config = loadConfig();
  if (!config.databaseUrl) throw new Error('DATABASE_URL must be set');

  const { db, close } = createDb(config.databaseUrl);
  if (!config.redisUrl && config.nodeEnv === 'production') throw new Error('REDIS_URL must be set in production');
  const kv = config.redisUrl ? RedisKV.fromUrl(config.redisUrl) : new MemoryKV();
  const queue = config.redisUrl ? createBullQueue(config.redisUrl) : new InMemoryQueue();
  if (!config.redisUrl) console.warn('REDIS_URL is not set: using in-memory state and no processing queue (development only).');

  const deps: AppDeps = {
    config,
    db,
    kv,
    queue,
    storage: createStorageAdapter({
      provider: config.storage.provider,
      localDir: config.storage.localDir,
      apiBaseUrl: config.apiBaseUrl,
      signingSecret: config.storageSigningSecret,
      r2: config.storage.r2,
      s3: config.storage.s3
    }),
    verifyToken: createJwksVerifier({ jwksUrl: config.authhub.jwksUrl, issuer: config.authhub.issuer }),
    authhub: createAuthHubClient(config.authhub.baseUrl),
    secrets: createSecretBox(config.encryptionKey),
    notifier: createExpoNotifier(config.expoPushAccessToken)
  };

  const app = await buildApp(deps);
  const shutdown = async (signal: string) => {
    app.log.info({ signal }, 'shutting down');
    await app.close();
    await queue.close();
    await kv.close();
    await close();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  await app.listen({ port: config.port, host: '0.0.0.0' });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
