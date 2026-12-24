import { Queue } from 'bullmq';
import { ASSET_PROCESSING_QUEUE, requiredJobsFor, type AssetJobData, type AssetJobName } from '@vaultkit/shared';

export interface JobQueue {
  /** Queues every processing job the file type needs and returns their names. */
  enqueueAssetJobs(data: AssetJobData): Promise<AssetJobName[]>;
  /** Waiting + active job count, for health and backpressure checks. */
  depth(): Promise<number>;
  close(): Promise<void>;
}

export const assetJobOptions = {
  attempts: 3,
  backoff: { type: 'exponential' as const, delay: 2000 }, // 2s, 4s, 8s (NFR6)
  removeOnComplete: { count: 1000 },
  removeOnFail: false // failed jobs stay as the dead-letter record
};

export function createBullQueue(redisUrl: string): JobQueue {
  const queue = new Queue<AssetJobData>(ASSET_PROCESSING_QUEUE, {
    connection: { url: redisUrl, maxRetriesPerRequest: null },
    defaultJobOptions: assetJobOptions
  });
  return {
    async enqueueAssetJobs(data) {
      const names = requiredJobsFor(data.fileType);
      await queue.addBulk(
        names.map((name) => ({
          name,
          data,
          // One job per asset version and type, so a retried upload never queues duplicates.
          opts: { jobId: `${data.assetId}-v${data.versionNumber}-${data.runId ?? 'first'}-${name}` }
        }))
      );
      return names;
    },
    async depth() {
      const counts = await queue.getJobCounts('waiting', 'active', 'delayed');
      return (counts.waiting ?? 0) + (counts.active ?? 0) + (counts.delayed ?? 0);
    },
    async close() {
      await queue.close();
    }
  };
}

/** Records jobs instead of running them. Used in tests and when REDIS_URL is unset in development. */
export class InMemoryQueue implements JobQueue {
  jobs: { name: AssetJobName; data: AssetJobData }[] = [];
  async enqueueAssetJobs(data: AssetJobData) {
    const names = requiredJobsFor(data.fileType);
    for (const name of names) this.jobs.push({ name, data });
    return names;
  }
  async depth() {
    return this.jobs.length;
  }
  async close() {}
}
