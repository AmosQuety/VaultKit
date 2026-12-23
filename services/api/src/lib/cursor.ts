import { badRequest } from './errors';

/**
 * Opaque keyset cursor: the sort value of the last row plus its id, so pages stay
 * stable even when many rows share a sort value.
 */
export interface Cursor {
  v: string | number | null;
  id: string;
}

export function encodeCursor(c: Cursor): string {
  return Buffer.from(JSON.stringify(c), 'utf8').toString('base64url');
}

export function decodeCursor(raw: string | undefined | null): Cursor | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    if (parsed && typeof parsed.id === 'string') return parsed as Cursor;
  } catch {
    /* fall through */
  }
  throw badRequest('Invalid cursor');
}

export function clampLimit(raw: unknown, fallback = 20, max = 100): number {
  const n = Number(raw ?? fallback);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(Math.floor(n), max);
}
