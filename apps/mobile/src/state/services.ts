import { createApiClient } from '../core/api';
import { API_BASE_URL } from '../config';
import { tokenStore } from '../platform/tokens';
import { createLocalDb } from '../platform/localDb';

/** One API client and one local database for the whole app. */
const expiredListeners = new Set<() => void>();
export const api = createApiClient({ baseUrl: API_BASE_URL, tokens: tokenStore, onSessionExpired: () => expiredListeners.forEach((l) => l()) });
export const localDb = createLocalDb();
export function onSessionExpired(listener: () => void) {
  expiredListeners.add(listener);
  return () => {
    expiredListeners.delete(listener);
  };
}
