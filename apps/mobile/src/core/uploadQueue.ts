import { DEFAULT_CHUNK_SIZE, generateIdempotencyKey, nextMissingChunk, type UploadCompleteResponse, type UploadInitResponse } from '@vaultkit/shared';
import { ApiError, type ApiClient } from './api';

export type SyncStatus = 'queued' | 'uploading' | 'synced' | 'failed';

/** One file waiting to reach the server. Persisted so it survives app restarts (FR6). */
export interface QueueItem {
  id: string;
  workspaceId: string;
  collectionId: string | null;
  /** file:// URI on phones; an in-memory handle id on the web. */
  uri: string;
  name: string;
  type: string;
  size: number;
  /** One key per file, reused on every retry so the server resumes the same session. */
  idempotencyKey: string;
  sessionId: string | null;
  uploadedChunks: number;
  totalChunks: number;
  status: SyncStatus;
  error: string | null;
  assetId: string | null;
  createdAt: number;
  /** Tags and name chosen offline, applied once the file exists on the server. */
  tags: string[];
}

export function newQueueItem(input: { workspaceId: string; collectionId?: string | null; uri: string; name: string; type?: string; size: number; tags?: string[] }): QueueItem {
  return {
    id: generateIdempotencyKey(),
    workspaceId: input.workspaceId,
    collectionId: input.collectionId ?? null,
    uri: input.uri,
    name: input.name,
    type: input.type || 'application/octet-stream',
    size: input.size,
    idempotencyKey: generateIdempotencyKey(),
    sessionId: null,
    uploadedChunks: 0,
    totalChunks: Math.max(1, Math.ceil(input.size / DEFAULT_CHUNK_SIZE)),
    status: 'queued',
    error: null,
    assetId: null,
    createdAt: Date.now(),
    tags: input.tags ?? []
  };
}

export interface UploadDeps {
  api: ApiClient;
  /** Reads bytes [start, end) of the file. */
  readChunk: (item: QueueItem, start: number, end: number) => Promise<Uint8Array>;
  /** Persists progress after every step, so a killed app resumes where it stopped. */
  save: (item: QueueItem) => Promise<void>;
}

/**
 * Uploads (or resumes) one queued file. A dropped connection leaves the item `queued`
 * with its progress saved; the next flush resumes from the first missing chunk
 * (delta-sync, NFR1). Errors the server rejects outright mark it `failed`.
 */
export async function processQueueItem(item: QueueItem, deps: UploadDeps): Promise<QueueItem> {
  let current: QueueItem = { ...item, status: 'uploading', error: null };
  const update = async (patch: Partial<QueueItem>) => {
    current = { ...current, ...patch };
    await deps.save(current);
  };
  await update({});
  try {
    const session = await deps.api.send<UploadInitResponse>(
      'POST',
      '/assets/upload/init',
      { filename: current.name, file_type: current.type, size_bytes: current.size, collection_id: current.collectionId },
      current.idempotencyKey
    );
    await update({ sessionId: session.session_id, totalChunks: session.total_chunks });

    // Ask which chunks the server already has (it may have more than the init replay says).
    const status = await deps.api.get<UploadInitResponse>(`/assets/upload/${session.session_id}`);
    const have = new Set(status.uploaded_chunk_indexes);
    await update({ uploadedChunks: have.size });

    let next = nextMissingChunk([...have], session.total_chunks);
    while (next !== null) {
      const start = next * session.chunk_size_bytes;
      const end = Math.min(start + session.chunk_size_bytes, current.size);
      const bytes = await deps.readChunk(current, start, end);
      await deps.api.request(`/assets/upload/${session.session_id}/chunk/${next}`, { method: 'PUT', body: bytes });
      have.add(next);
      await update({ uploadedChunks: have.size });
      next = nextMissingChunk([...have], session.total_chunks);
    }

    const done = await deps.api.send<UploadCompleteResponse>('POST', `/assets/upload/${session.session_id}/complete`, undefined, `${current.idempotencyKey.slice(0, 50)}-done`);
    if (current.tags.length) {
      await deps.api.send('PATCH', `/assets/${done.asset_id}`, { tags: current.tags }).catch(() => undefined);
    }
    await update({ status: 'synced', assetId: done.asset_id, uploadedChunks: session.total_chunks });
  } catch (err) {
    const e = err as ApiError;
    const retryLater = !(e instanceof ApiError) || e.isNetwork || e.status >= 500 || e.status === 429 || e.status === 401;
    await update({ status: retryLater ? 'queued' : 'failed', error: e.message ?? String(err) });
  }
  return current;
}

/** Uploads every queued item, one at a time to spare a 3G link. Returns how many synced. */
export async function flushQueue(items: QueueItem[], deps: UploadDeps, onChange?: (item: QueueItem) => void): Promise<number> {
  let synced = 0;
  for (const item of items.filter((i) => i.status === 'queued' || i.status === 'uploading')) {
    const result = await processQueueItem(item, {
      ...deps,
      save: async (i) => {
        await deps.save(i);
        onChange?.(i);
      }
    });
    if (result.status === 'synced') synced += 1;
    // Stop at the first network failure: we are offline, the rest would fail too.
    if (result.status === 'queued' && result.error) break;
  }
  return synced;
}
