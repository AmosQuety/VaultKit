import { Queue, Worker } from 'bullmq';
import { ASSET_PROCESSING_QUEUE, type AssetJobData, type AssetJobName } from '@vaultkit/shared';
import { createStorageAdapter } from '@vaultkit/storage-adapter';
import { loadConfig, loadEnvFile } from '@vaultkit/api/dist/config';
import { createDb } from '@vaultkit/api/dist/db/client';
import { createExpoNotifier } from '@vaultkit/api/dist/modules/notifications/notifier';
import { notify } from '@vaultkit/api/dist/modules/notifications/service';
import type { AppDeps } from '@vaultkit/api/dist/deps';
import { jsonLogger, type WorkerContext } from './context';
import { runJob } from './processors';
import { cleanupExpiredUploads, markColdAssets, recalculateQuotas, runCleanup } from './maintenance';

const MAINTENANCE_QUEUE = 'maintenance';

async function main() {
  loadEnvFile();
  const config = loadConfig();
  if (!config.databaseUrl) throw new Error('DATABASE_URL must be set');
  if (!config.redisUrl) throw new Error('REDIS_URL must be set for the workers');
  const { db, close } = createDb(config.databaseUrl, Number(process.env.WORKER_DB_POOL_SIZE ?? 5));
  const storage = createStorageAdapter({
    provider: config.storage.provider,
    localDir: config.storage.localDir,
    apiBaseUrl: config.apiBaseUrl,
    signingSecret: config.storageSigningSecret,
    r2: config.storage.r2,
    s3: config.storage.s3
  });
  const notifier = createExpoNotifier(config.expoPushAccessToken);
  const ctx: WorkerContext = {
    db,
    storage,
    log: jsonLogger,
    notify: async (input) => {
      await notify({ db, notifier } as unknown as AppDeps, {
        workspaceId: input.workspaceId,
        audience: { memberIds: input.memberIds, roles: input.roles },
        type: input.type as never,
        title: input.title,
        body: input.body,
        assetId: input.assetId
      });
    }
  };
  const connection = { url: config.redisUrl, maxRetriesPerRequest: null };
  // NFR7: at most 10 concurrent processing jobs per worker process.
  const concurrency = Math.min(10, Math.max(1, Number(process.env.WORKER_CONCURRENCY ?? 4)));

  const assetWorker = new Worker<AssetJobData>(
    ASSET_PROCESSING_QUEUE,
    async (job) => runJob(ctx, job.name as AssetJobName, job.data, { attempt: job.attemptsMade + 1, maxAttempts: job.opts.attempts ?? 3, jobId: job.id }),
    { connection, concurrency }
  );

  const maintenance = new Queue(MAINTENANCE_QUEUE, { connection });
  await maintenance.upsertJobScheduler('cleanup-uploads', { every: 6 * 60 * 60 * 1000 }, { name: 'cleanup-uploads' });
  await maintenance.upsertJobScheduler('cleanup', { every: 24 * 60 * 60 * 1000 }, { name: 'cleanup' });
  await maintenance.upsertJobScheduler('quota', { every: 24 * 60 * 60 * 1000 }, { name: 'quota' });
  await maintenance.upsertJobScheduler('lifecycle', { every: 7 * 24 * 60 * 60 * 1000 }, { name: 'lifecycle' });
  const maintenanceWorker = new Worker(
    MAINTENANCE_QUEUE,
    async (job) => {
      switch (job.name) {
        case 'cleanup-uploads':
          return cleanupExpiredUploads(ctx);
        case 'cleanup':
          return runCleanup(ctx);
        case 'quota':
          return recalculateQuotas(ctx);
        case 'lifecycle':
          return markColdAssets(ctx);
        default:
          return null;
      }
    },
    { connection, concurrency: 1 }
  );

  for (const w of [assetWorker, maintenanceWorker]) w.on('error', (err) => jsonLogger.error({ error: err.message }, 'worker error'));
  jsonLogger.info({ concurrency, queue: ASSET_PROCESSING_QUEUE }, 'VaultKit workers started');

  const shutdown = async () => {
    await assetWorker.close();
    await maintenanceWorker.close();
    await maintenance.close();
    await close();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown());
  process.on('SIGINT', () => void shutdown());
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
