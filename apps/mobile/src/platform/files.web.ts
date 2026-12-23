import type { QueueItem } from '../core/uploadQueue';

/** On the web a picked File can't be reopened after a reload, so the queue holds it in memory. */
const files = new Map<string, Blob>();

export function registerWebFile(file: Blob): string {
  const handle = `web-file:${Math.random().toString(36).slice(2)}${Date.now()}`;
  files.set(handle, file);
  return handle;
}

export async function keepFile(uri: string): Promise<string> {
  return uri;
}

export async function forgetFile(uri: string): Promise<void> {
  files.delete(uri);
}

export async function readChunk(item: QueueItem, start: number, end: number): Promise<Uint8Array> {
  const file = files.get(item.uri);
  if (!file) throw new Error('This file was picked before the page reloaded. Pick it again.');
  return new Uint8Array(await file.slice(start, end).arrayBuffer());
}
