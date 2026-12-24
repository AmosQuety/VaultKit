import { Platform } from 'react-native';

/**
 * API address. EXPO_PUBLIC_* variables are inlined at build time. On the web build the
 * default is the same-origin /api/v1, which works behind a reverse proxy.
 */
export const API_BASE_URL = (process.env.EXPO_PUBLIC_API_BASE_URL || (Platform.OS === 'web' ? '/api/v1' : 'http://localhost:3001/api/v1')).replace(/\/+$/, '');

/** Preview and download URLs may be relative (local storage); phones need them absolute. */
export function absoluteUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  if (/^https?:\/\//i.test(url) || url.startsWith('blob:') || url.startsWith('data:')) return url;
  if (!/^https?:\/\//i.test(API_BASE_URL)) return url;
  const origin = API_BASE_URL.replace(/^(https?:\/\/[^/]+).*$/i, '$1');
  return `${origin}${url.startsWith('/') ? '' : '/'}${url}`;
}
