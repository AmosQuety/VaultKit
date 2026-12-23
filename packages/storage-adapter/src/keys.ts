/** Storage key layout from the requirements: `/{workspace_id}/{asset_id}/{filename}`. */
export function safeFilename(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? 'file';
  const cleaned = base.replace(/[^\w.\- ]+/g, '_').replace(/\s+/g, '_').replace(/^\.+/, '');
  return cleaned.slice(-180) || 'file';
}

export function assetKey(workspaceId: string, assetId: string, filename: string, version = 1): string {
  const name = safeFilename(filename);
  return version > 1 ? `${workspaceId}/${assetId}/v${version}/${name}` : `${workspaceId}/${assetId}/${name}`;
}

export function previewKey(workspaceId: string, assetId: string, size: string): string {
  return `${workspaceId}/${assetId}/previews/${size}.webp`;
}

export function chunkKey(sessionId: string, index: number): string {
  return `_uploads/${sessionId}/${String(index).padStart(6, '0')}`;
}
