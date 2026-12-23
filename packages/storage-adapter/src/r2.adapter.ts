import { S3CompatibleStorageAdapter } from './s3-compatible.adapter';

export interface R2Options {
  accountId: string;
  accessKeyId: string;
  accessKeySecret: string;
  bucket: string;
}

/** Cloudflare R2 speaks the S3 API at `https://<account>.r2.cloudflarestorage.com` with region `auto`. */
export class R2StorageAdapter extends S3CompatibleStorageAdapter {
  constructor(opts: R2Options) {
    super({
      endpoint: `https://${opts.accountId}.r2.cloudflarestorage.com`,
      region: 'auto',
      accessKeyId: opts.accessKeyId,
      secretAccessKey: opts.accessKeySecret,
      bucket: opts.bucket,
      forcePathStyle: true
    });
  }
}
