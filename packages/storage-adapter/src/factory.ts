import { StorageAdapter } from './adapter.interface';
import { LocalStorageAdapter } from './local.adapter';
import { R2StorageAdapter } from './r2.adapter';
import { S3CompatibleStorageAdapter } from './s3-compatible.adapter';

export interface StorageFactoryConfig {
  provider: string;
  localDir?: string;
  apiBaseUrl?: string;
  signingSecret?: string;
  r2?: { accountId: string; accessKeyId: string; secretAccessKey: string; bucket: string };
  s3?: { endpoint: string; region: string; accessKeyId: string; secretAccessKey: string; bucket: string };
}

/** Picks a storage adapter from config, as `STORAGE_PROVIDER` (r2 | s3 | b2 | local) says. */
export function createStorageAdapter(cfg: StorageFactoryConfig): StorageAdapter {
  const provider = cfg.provider.toLowerCase();
  if (provider === 'r2') {
    const r2 = cfg.r2;
    if (!r2?.accountId || !r2.accessKeyId || !r2.secretAccessKey || !r2.bucket) {
      throw new Error('STORAGE_PROVIDER=r2 needs R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and R2_BUCKET');
    }
    return new R2StorageAdapter({ accountId: r2.accountId, accessKeyId: r2.accessKeyId, accessKeySecret: r2.secretAccessKey, bucket: r2.bucket });
  }
  if (provider === 's3' || provider === 'b2' || provider === 'backblaze') {
    const s3 = cfg.s3;
    if (!s3?.endpoint || !s3.accessKeyId || !s3.secretAccessKey || !s3.bucket) {
      throw new Error(`STORAGE_PROVIDER=${provider} needs S3_ENDPOINT, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY and S3_BUCKET`);
    }
    return new S3CompatibleStorageAdapter({ ...s3, forcePathStyle: true });
  }
  return new LocalStorageAdapter({ storageDir: cfg.localDir ?? './storage', apiBaseUrl: cfg.apiBaseUrl, signingSecret: cfg.signingSecret });
}
