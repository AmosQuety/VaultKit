import type { AssetListItem, CollectionItem } from '@vaultkit/shared';
import type { LocalDb } from './localDb.types';
import type { QueueItem } from '../core/uploadQueue';
import type { PendingEdit } from '../core/offlineEdits';

interface Snapshot {
  assets: Record<string, { ws: string; item: AssetListItem }>;
  collections: Record<string, { ws: string; item: CollectionItem }>;
  edits: Record<string, PendingEdit>;
}

/** In-memory LocalDb with an optional persistence hook (used by the web build and tests). */
export function createMemoryDb(load?: () => Snapshot | null, persist?: (s: Snapshot) => void): LocalDb {
  let snap: Snapshot = load?.() ?? { assets: {}, collections: {}, edits: {} };
  const queue = new Map<string, QueueItem>();
  const save = () => persist?.(snap);
  return {
    async init() {},
    async queue() {
      return [...queue.values()].sort((a, b) => a.createdAt - b.createdAt);
    },
    async putQueueItem(item) {
      queue.set(item.id, item);
    },
    async removeQueueItem(id) {
      queue.delete(id);
    },
    async edits() {
      return Object.values(snap.edits).sort((a, b) => a.createdAt - b.createdAt);
    },
    async putEdit(edit) {
      snap.edits[edit.id] = edit;
      save();
    },
    async removeEdit(id) {
      delete snap.edits[id];
      save();
    },
    async cacheAssets(ws, items) {
      for (const item of items) snap.assets[item.id] = { ws, item };
      save();
    },
    async cachedAssets(ws, opts = {}) {
      const q = opts.q?.toLowerCase();
      return Object.values(snap.assets)
        .filter((r) => r.ws === ws)
        .map((r) => r.item)
        .filter((a) => opts.collectionId === undefined || a.collection_id === opts.collectionId)
        .filter((a) => !q || a.name.toLowerCase().includes(q) || a.tags.some((t) => t.includes(q)))
        .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
        .slice(0, opts.limit ?? 200);
    },
    async cacheCollections(ws, items) {
      for (const item of items) snap.collections[item.id] = { ws, item };
      save();
    },
    async cachedCollections(ws, parentId) {
      return Object.values(snap.collections)
        .filter((r) => r.ws === ws && r.item.parent_id === parentId)
        .map((r) => r.item)
        .sort((a, b) => a.name.localeCompare(b.name));
    },
    async clear() {
      snap = { assets: {}, collections: {}, edits: {} };
      queue.clear();
      save();
    }
  };
}
