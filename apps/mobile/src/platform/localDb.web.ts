import type { LocalDb } from './localDb.types';
import { createMemoryDb } from './memoryDb';

export type { LocalDb } from './localDb.types';

/**
 * Web build: metadata cache and edits in memory, mirrored to localStorage so a reload
 * keeps them. Queued files are kept only for the tab's life (a browser can't reopen a
 * picked file after a reload), so the upload screen says so.
 */
export function createLocalDb(): LocalDb {
  const KEY = 'vaultkit.cache.v1';
  const store = globalThis.localStorage;
  const db = createMemoryDb(() => {
    try {
      return JSON.parse(store?.getItem(KEY) ?? 'null');
    } catch {
      return null;
    }
  }, (snapshot) => {
    try {
      store?.setItem(KEY, JSON.stringify(snapshot));
    } catch {
      /* storage full: the cache is best effort */
    }
  });
  return db;
}
