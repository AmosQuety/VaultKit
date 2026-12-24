import { generateIdempotencyKey } from '@vaultkit/shared';
import { ApiError, type ApiClient } from './api';

/** A metadata change made without a connection (FR6: rename, tag, move offline). */
export interface PendingEdit {
  id: string;
  assetId: string;
  changes: { name?: string; tags?: string[]; collection_id?: string | null; description?: string | null };
  /** The version the user was looking at, for conflict detection. */
  baseVersion: number;
  createdAt: number;
}

export function newEdit(assetId: string, baseVersion: number, changes: PendingEdit['changes']): PendingEdit {
  return { id: generateIdempotencyKey(), assetId, baseVersion, changes, createdAt: Date.now() };
}

export type EditOutcome = 'applied' | 'conflict' | 'gone' | 'offline' | 'error';

/**
 * Sends one offline edit. NFR4 says the server wins: if the file changed on the server
 * since the user saw it, the edit is dropped and reported as a conflict.
 */
export async function applyEdit(api: ApiClient, edit: PendingEdit): Promise<EditOutcome> {
  try {
    await api.send('PATCH', `/assets/${edit.assetId}`, { ...edit.changes, version_number: edit.baseVersion }, edit.id);
    return 'applied';
  } catch (err) {
    if (!(err instanceof ApiError)) return 'error';
    if (err.isNetwork || err.status >= 500) return 'offline';
    if (err.code === 'CONFLICT') return 'conflict';
    if (err.status === 404) return 'gone';
    return 'error';
  }
}
