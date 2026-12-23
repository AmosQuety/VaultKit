import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import type { StoredSession, TokenStore } from '../core/api';

const KEY = 'vaultkit.session';

/**
 * Tokens live in the Keychain / Keystore on phones. The web build has no secure
 * enclave, so it keeps them in sessionStorage (cleared when the tab closes).
 */
export const tokenStore: TokenStore = {
  async get() {
    const raw = Platform.OS === 'web' ? globalThis.sessionStorage?.getItem(KEY) ?? null : await SecureStore.getItemAsync(KEY);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as StoredSession;
    } catch {
      return null;
    }
  },
  async set(session) {
    const raw = JSON.stringify(session);
    if (Platform.OS === 'web') globalThis.sessionStorage?.setItem(KEY, raw);
    else await SecureStore.setItemAsync(KEY, raw);
  },
  async clear() {
    if (Platform.OS === 'web') globalThis.sessionStorage?.removeItem(KEY);
    else await SecureStore.deleteItemAsync(KEY);
  }
};
