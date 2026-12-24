import * as fs from 'fs/promises';
import * as path from 'path';
import { createHmac, timingSafeEqual } from 'crypto';
import { StorageAdapter, UploadResult } from './adapter.interface';

export interface LocalOptions {
  storageDir: string;
  apiBaseUrl?: string;
  /** Secret used to sign local download URLs so they behave like real pre-signed URLs. */
  signingSecret?: string;
  /** Route that serves signed files. Defaults to `/api/v1/files`. */
  servePath?: string;
}

export function signLocalKey(secret: string, key: string, expires: number): string {
  return createHmac('sha256', secret).update(`${key}\n${expires}`).digest('base64url');
}

/** Checks a signature made by `signLocalKey`. Returns false for expired or tampered URLs. */
export function verifyLocalSignature(secret: string, key: string, expires: number, signature: string, nowSeconds = Math.floor(Date.now() / 1000)): boolean {
  if (!Number.isFinite(expires) || expires < nowSeconds) return false;
  const expected = Buffer.from(signLocalKey(secret, key, expires));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

export class LocalStorageAdapter implements StorageAdapter {
  private readonly storageDir: string;
  private readonly apiBaseUrl: string;
  private readonly signingSecret: string;
  private readonly servePath: string;

  constructor(opts: LocalOptions) {
    this.storageDir = path.resolve(opts.storageDir);
    this.apiBaseUrl = opts.apiBaseUrl ?? 'http://localhost:3001';
    this.signingSecret = opts.signingSecret ?? 'dev-only-storage-signing-secret';
    this.servePath = opts.servePath ?? '/api/v1/files';
  }

  private getFilePath(key: string): string {
    // Resolve path to prevent directory traversal
    const safeKey = key.replace(/^\/+/, '');
    const filePath = path.join(this.storageDir, safeKey);
    if (filePath !== this.storageDir && !filePath.startsWith(this.storageDir + path.sep)) {
      throw new Error('Directory traversal attempt detected');
    }
    return filePath;
  }

  async upload(key: string, buffer: Buffer, contentType: string): Promise<UploadResult> {
    const filePath = this.getFilePath(key);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, buffer);

    return {
      key,
      size: buffer.byteLength,
      contentType
    };
  }

  async download(key: string): Promise<Buffer> {
    const filePath = this.getFilePath(key);
    try {
      return await fs.readFile(filePath);
    } catch (err: any) {
      if (err.code === 'ENOENT') {
        throw new Error(`File not found: ${key}`);
      }
      throw err;
    }
  }

  async delete(key: string): Promise<void> {
    const filePath = this.getFilePath(key);
    try {
      await fs.unlink(filePath);
    } catch (err: any) {
      if (err.code !== 'ENOENT') {
        throw err;
      }
    }
  }

  async presign(key: string, expirySeconds: number): Promise<string> {
    // A signed URL to the API's local file route, which checks the signature and expiry.
    const url = new URL(`${this.apiBaseUrl.replace(/\/+$/, '')}${this.servePath}`);
    const expires = Math.floor(Date.now() / 1000) + expirySeconds;
    url.searchParams.set('key', key);
    url.searchParams.set('expires', String(expires));
    url.searchParams.set('sig', signLocalKey(this.signingSecret, key, expires));
    return url.toString();
  }

  async move(fromKey: string, toKey: string): Promise<void> {
    const fromPath = this.getFilePath(fromKey);
    const toPath = this.getFilePath(toKey);

    await fs.mkdir(path.dirname(toPath), { recursive: true });
    await fs.rename(fromPath, toPath);
  }

  async list(prefix: string): Promise<string[]> {
    const root = this.getFilePath(prefix.replace(/\/+$/, '') || '.');
    const out: string[] = [];
    const walk = async (dir: string) => {
      let entries: import('fs').Dirent[];
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch (err: any) {
        if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return;
        throw err;
      }
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) await walk(full);
        else out.push(path.relative(this.storageDir, full).split(path.sep).join('/'));
      }
    };
    await walk(root);
    return out.sort();
  }

  async exists(key: string): Promise<boolean> {
    const filePath = this.getFilePath(key);
    try {
      await fs.access(filePath);
      return true;
    } catch {
      return false;
    }
  }
}
