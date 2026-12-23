/** 512 KB, the chunk size NFR1 sets for 3G connections. */
export const DEFAULT_CHUNK_SIZE = 512 * 1024;

export function chunkCount(sizeBytes: number, chunkSize: number = DEFAULT_CHUNK_SIZE): number {
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) throw new RangeError('sizeBytes must be a positive number');
  return Math.ceil(sizeBytes / chunkSize);
}

/** Byte range [start, end) of chunk `index`. */
export function chunkRange(index: number, sizeBytes: number, chunkSize: number = DEFAULT_CHUNK_SIZE): [number, number] {
  const start = index * chunkSize;
  return [start, Math.min(start + chunkSize, sizeBytes)];
}

/** First chunk index that the server has not received yet, given the indexes it has. */
export function nextMissingChunk(uploaded: number[], totalChunks: number): number | null {
  const have = new Set(uploaded);
  for (let i = 0; i < totalChunks; i++) if (!have.has(i)) return i;
  return null;
}

/** Turns "Clients / Acme Corp" into the tags ["clients", "acme-corp"] (FR3 folder auto-tagging). */
export function tagsFromPath(path: string): string[] {
  return path
    .split('/')
    .map((s) => s.trim().toLowerCase().replace(/[^a-z0-9-_]+/g, '-').replace(/^-+|-+$/g, ''))
    .filter(Boolean);
}
