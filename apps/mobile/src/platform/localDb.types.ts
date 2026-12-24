import type { AssetListItem, CollectionItem } from '@vaultkit/shared';
import type { QueueItem } from '../core/uploadQueue';
import type { PendingEdit } from '../core/offlineEdits';

/**
 * Local mirror of metadata (never file blobs) for offline browsing and search (FR6),
 * plus the upload queue and edits made offline. SQLite on phones, memory + localStorage on web.
 */
export interface LocalDb {
  init(): Promise<void>;
  queue(): Promise<QueueItem[]>;
  putQueueItem(item: QueueItem): Promise<void>;
  removeQueueItem(id: string): Promise<void>;
  edits(): Promise<PendingEdit[]>;
  putEdit(edit: PendingEdit): Promise<void>;
  removeEdit(id: string): Promise<void>;
  cacheAssets(workspaceId: string, items: AssetListItem[]): Promise<void>;
  cachedAssets(workspaceId: string, opts?: { collectionId?: string | null; q?: string; limit?: number }): Promise<AssetListItem[]>;
  cacheCollections(workspaceId: string, items: CollectionItem[]): Promise<void>;
  cachedCollections(workspaceId: string, parentId: string | null): Promise<CollectionItem[]>;
  clear(): Promise<void>;
}
