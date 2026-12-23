import * as SQLite from 'expo-sqlite';
import type { AssetListItem, CollectionItem } from '@vaultkit/shared';
import type { LocalDb } from './localDb.types';
import type { QueueItem } from '../core/uploadQueue';
import type { PendingEdit } from '../core/offlineEdits';

export type { LocalDb } from './localDb.types';

const SCHEMA = `
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS assets (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, collection_id TEXT, name TEXT NOT NULL, updated_at TEXT, json TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_assets_ws ON assets(workspace_id, collection_id);
CREATE TABLE IF NOT EXISTS collections (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, parent_id TEXT, name TEXT NOT NULL, json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS upload_queue (id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS pending_edits (id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, json TEXT NOT NULL);
`;

/** SQLite mirror (expo-sqlite). Search runs against cached names and tags, so it works offline. */
export function createLocalDb(): LocalDb {
  let db: SQLite.SQLiteDatabase | null = null;
  const conn = async () => {
    if (!db) {
      db = await SQLite.openDatabaseAsync('vaultkit.db');
      await db.execAsync(SCHEMA);
    }
    return db;
  };
  return {
    async init() {
      await conn();
    },
    async queue() {
      const rows = await (await conn()).getAllAsync<{ json: string }>('SELECT json FROM upload_queue ORDER BY created_at');
      return rows.map((r) => JSON.parse(r.json) as QueueItem);
    },
    async putQueueItem(item) {
      await (await conn()).runAsync('INSERT OR REPLACE INTO upload_queue (id, created_at, json) VALUES (?, ?, ?)', item.id, item.createdAt, JSON.stringify(item));
    },
    async removeQueueItem(id) {
      await (await conn()).runAsync('DELETE FROM upload_queue WHERE id = ?', id);
    },
    async edits() {
      const rows = await (await conn()).getAllAsync<{ json: string }>('SELECT json FROM pending_edits ORDER BY created_at');
      return rows.map((r) => JSON.parse(r.json) as PendingEdit);
    },
    async putEdit(edit) {
      await (await conn()).runAsync('INSERT OR REPLACE INTO pending_edits (id, created_at, json) VALUES (?, ?, ?)', edit.id, edit.createdAt, JSON.stringify(edit));
    },
    async removeEdit(id) {
      await (await conn()).runAsync('DELETE FROM pending_edits WHERE id = ?', id);
    },
    async cacheAssets(workspaceId, items) {
      const c = await conn();
      await c.withTransactionAsync(async () => {
        for (const a of items) {
          await c.runAsync('INSERT OR REPLACE INTO assets (id, workspace_id, collection_id, name, updated_at, json) VALUES (?, ?, ?, ?, ?, ?)', a.id, workspaceId, a.collection_id, a.name, a.updated_at, JSON.stringify(a));
        }
      });
    },
    async cachedAssets(workspaceId, opts = {}) {
      const where = ['workspace_id = ?'];
      const args: (string | number)[] = [workspaceId];
      if (opts.collectionId !== undefined) {
        if (opts.collectionId === null) where.push('collection_id IS NULL');
        else {
          where.push('collection_id = ?');
          args.push(opts.collectionId);
        }
      }
      if (opts.q) {
        where.push('(name LIKE ? OR json LIKE ?)');
        args.push(`%${opts.q}%`, `%"${opts.q.toLowerCase()}%`);
      }
      args.push(opts.limit ?? 200);
      const rows = await (await conn()).getAllAsync<{ json: string }>(`SELECT json FROM assets WHERE ${where.join(' AND ')} ORDER BY updated_at DESC LIMIT ?`, ...args);
      return rows.map((r) => JSON.parse(r.json) as AssetListItem);
    },
    async cacheCollections(workspaceId, items) {
      const c = await conn();
      for (const col of items) await c.runAsync('INSERT OR REPLACE INTO collections (id, workspace_id, parent_id, name, json) VALUES (?, ?, ?, ?, ?)', col.id, workspaceId, col.parent_id, col.name, JSON.stringify(col));
    },
    async cachedCollections(workspaceId, parentId) {
      const rows = await (await conn()).getAllAsync<{ json: string }>(
        parentId ? 'SELECT json FROM collections WHERE workspace_id = ? AND parent_id = ? ORDER BY name' : 'SELECT json FROM collections WHERE workspace_id = ? AND parent_id IS NULL ORDER BY name',
        ...(parentId ? [workspaceId, parentId] : [workspaceId])
      );
      return rows.map((r) => JSON.parse(r.json) as CollectionItem);
    },
    async clear() {
      await (await conn()).execAsync('DELETE FROM assets; DELETE FROM collections; DELETE FROM upload_queue; DELETE FROM pending_edits;');
    }
  };
}
