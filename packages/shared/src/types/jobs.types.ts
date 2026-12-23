/**
 * Contract between the API (producer) and the workers (consumer) for the
 * `asset-processing` BullMQ queue. Both sides import these names so a job the
 * API enqueues is always one the workers know how to run.
 */
export const ASSET_PROCESSING_QUEUE = 'asset-processing';

export type AssetJobName = 'blurhash' | 'thumbnail' | 'metadata' | 'pdf_preview';

export interface AssetJobData {
  assetId: string;
  workspaceId: string;
  storageKey: string;
  fileType: string;
  filename: string;
  versionNumber: number;
  /** Distinguishes a manual re-run from the first run, so BullMQ treats it as a new job. */
  runId?: string;
}

/** Jobs that must finish before an asset counts as `ready`, by file type. */
export function requiredJobsFor(fileType: string): AssetJobName[] {
  const type = (fileType || '').toLowerCase();
  if (type.startsWith('image/')) return ['blurhash', 'thumbnail', 'metadata'];
  if (type === 'application/pdf') return ['metadata', 'pdf_preview'];
  return ['metadata'];
}

export const PREVIEW_SIZES = { sm: 100, md: 400, lg: 1200 } as const;
export type PreviewSize = keyof typeof PREVIEW_SIZES;
