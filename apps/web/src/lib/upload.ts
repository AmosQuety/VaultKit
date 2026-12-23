import { generateIdempotencyKey, type UploadCompleteResponse, type UploadInitResponse } from '@vaultkit/shared';
import { api, ApiError } from './api';

export type UploadStatus = 'queued' | 'uploading' | 'processing' | 'synced' | 'failed';

export interface UploadProgress {
  status: UploadStatus;
  uploadedChunks: number;
  totalChunks: number;
  error?: string;
  assetId?: string;
}

export interface UploadOptions {
  collectionId?: string | null;
  /** Upload as a new version of this asset. */
  assetId?: string;
  note?: string;
  onProgress?: (p: UploadProgress) => void;
  signal?: AbortSignal;
  /** Retries per chunk before giving up (network drops on 3G). */
  retries?: number;
  /** Hash files up to this size in the browser so the server can verify them. */
  hashLimitBytes?: number;
}

async function sha256Hex(blob: Blob): Promise<string | undefined> {
  if (!globalThis.crypto?.subtle) return undefined;
  try {
    const data = typeof blob.arrayBuffer === 'function' ? await blob.arrayBuffer() : await new Response(blob).arrayBuffer();
    const digest = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    // Hashing is a safety check, not a requirement: the server hashes every file too.
    return undefined;
  }
}

function wait(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Chunked, resumable upload (workplan 2-D). The init call uses one Idempotency-Key for
 * the whole file, so a retry after a dropped connection resumes the same session and
 * only sends the chunks the server does not have yet.
 */
export async function uploadFile(file: File, opts: UploadOptions = {}): Promise<UploadCompleteResponse> {
  const report = (p: UploadProgress) => opts.onProgress?.(p);
  const retries = opts.retries ?? 4;
  const initKey = generateIdempotencyKey();
  const contentHash = file.size <= (opts.hashLimitBytes ?? 50 * 1024 * 1024) ? await sha256Hex(file) : undefined;

  const session = await api<UploadInitResponse>('/assets/upload/init', {
    method: 'POST',
    idempotencyKey: initKey,
    body: {
      filename: file.name,
      file_type: file.type || 'application/octet-stream',
      size_bytes: file.size,
      collection_id: opts.collectionId ?? null,
      ...(contentHash ? { content_hash: `sha256:${contentHash}` } : {}),
      ...(opts.assetId ? { asset_id: opts.assetId } : {}),
      ...(opts.note ? { note: opts.note } : {})
    },
    signal: opts.signal
  });

  const have = new Set(session.uploaded_chunk_indexes);
  let done = have.size;
  report({ status: 'uploading', uploadedChunks: done, totalChunks: session.total_chunks });

  for (let index = 0; index < session.total_chunks; index++) {
    if (have.has(index)) continue;
    const chunk = file.slice(index * session.chunk_size_bytes, (index + 1) * session.chunk_size_bytes);
    for (let attempt = 0; ; attempt++) {
      try {
        await api(`/assets/upload/${session.session_id}/chunk/${index}`, { method: 'PUT', body: chunk, signal: opts.signal });
        break;
      } catch (err) {
        if (opts.signal?.aborted) throw err;
        const retryable = !(err instanceof ApiError) || err.status >= 500 || err.status === 429 || err.code === 'CHECKSUM_MISMATCH';
        if (!retryable || attempt >= retries) throw err;
        await wait(Math.min(8000, 500 * 2 ** attempt));
      }
    }
    done += 1;
    report({ status: 'uploading', uploadedChunks: done, totalChunks: session.total_chunks });
  }

  const result = await api<UploadCompleteResponse>(`/assets/upload/${session.session_id}/complete`, { method: 'POST', idempotencyKey: `${initKey}-complete`.slice(0, 64), signal: opts.signal });
  report({ status: 'processing', uploadedChunks: done, totalChunks: session.total_chunks, assetId: result.asset_id });
  return result;
}
