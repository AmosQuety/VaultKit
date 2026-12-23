import * as FileSystem from 'expo-file-system';
import type { QueueItem } from '../core/uploadQueue';

/** Picked files are copied into the app's document folder so the queue survives a restart. */
export async function keepFile(uri: string, name: string): Promise<string> {
  const dir = `${FileSystem.documentDirectory}upload-queue/`;
  await FileSystem.makeDirectoryAsync(dir, { intermediates: true }).catch(() => undefined);
  const target = `${dir}${Date.now()}-${name.replace(/[^\w.-]+/g, '_')}`;
  await FileSystem.copyAsync({ from: uri, to: target });
  return target;
}

export async function forgetFile(uri: string): Promise<void> {
  await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => undefined);
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/[^A-Za-z0-9+/]/g, '');
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let o = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const n = (B64.indexOf(clean[i]) << 18) | (B64.indexOf(clean[i + 1]) << 12) | ((B64.indexOf(clean[i + 2]) & 63) << 6) | (B64.indexOf(clean[i + 3]) & 63);
    out[o++] = (n >> 16) & 255;
    if (clean[i + 2] !== undefined) out[o++] = (n >> 8) & 255;
    if (clean[i + 3] !== undefined) out[o++] = n & 255;
  }
  return out.subarray(0, o);
}

/** Reads bytes [start, end) without loading the whole file into memory. */
export async function readChunk(item: QueueItem, start: number, end: number): Promise<Uint8Array> {
  const b64 = await FileSystem.readAsStringAsync(item.uri, { encoding: FileSystem.EncodingType.Base64, position: start, length: end - start });
  return base64ToBytes(b64);
}

export const _test = { base64ToBytes };

/** Web only (see files.web.ts); phones hand the picker's file:// URI straight to keepFile. */
export function registerWebFile(_file: Blob): string {
  throw new Error('registerWebFile is only used on the web');
}
