import type { StorageAdapter } from '@vaultkit/storage-adapter';
import type { Db } from '@vaultkit/api/dist/db/client';

export interface Logger {
  info(obj: Record<string, unknown>, msg?: string): void;
  warn(obj: Record<string, unknown>, msg?: string): void;
  error(obj: Record<string, unknown>, msg?: string): void;
}

/** What job processors need. The worker process and the tests each build one. */
export interface WorkerContext {
  db: Db;
  storage: StorageAdapter;
  log: Logger;
  /** Sends a push/in-app notification. Optional so processors can run without it. */
  notify?: (input: { workspaceId: string; memberIds?: string[]; roles?: ('admin' | 'editor' | 'viewer')[]; type: string; title: string; body?: string | null; assetId?: string | null }) => Promise<void>;
}

export const jsonLogger: Logger = {
  info: (obj, msg) => console.log(JSON.stringify({ level: 'info', msg, ...obj, time: new Date().toISOString() })),
  warn: (obj, msg) => console.warn(JSON.stringify({ level: 'warn', msg, ...obj, time: new Date().toISOString() })),
  error: (obj, msg) => console.error(JSON.stringify({ level: 'error', msg, ...obj, time: new Date().toISOString() }))
};
