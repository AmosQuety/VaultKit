import sharp from 'sharp';
import { encode } from 'blurhash';
import { and, eq } from 'drizzle-orm';
import { PREVIEW_SIZES, requiredJobsFor, type AssetJobData, type AssetJobName } from '@vaultkit/shared';
import { previewKey } from '@vaultkit/storage-adapter';
import { asset_previews, assets, processing_jobs } from '@vaultkit/api/dist/db/schema';
import type { WorkerContext } from './context';

export class SkipJob extends Error {}

type AssetRow = typeof assets.$inferSelect;

async function loadAsset(ctx: WorkerContext, data: AssetJobData): Promise<AssetRow> {
  const rows = await ctx.db.select().from(assets).where(eq(assets.id, data.assetId)).limit(1);
  const asset = rows[0];
  if (!asset || asset.deleted_at) throw new SkipJob('asset was deleted');
  // A newer version was uploaded while this job waited: its own jobs will do the work.
  if (asset.version_number !== data.versionNumber) throw new SkipJob('asset has a newer version');
  return asset;
}

/** FR7: a tiny blur-hash string, shown while the real preview loads on 3G. */
export async function generateBlurhash(ctx: WorkerContext, data: AssetJobData) {
  await loadAsset(ctx, data);
  const original = await ctx.storage.download(data.storageKey);
  const { data: pixels, info } = await sharp(original, { failOn: 'none' })
    .rotate()
    .resize(32, 32, { fit: 'inside' })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const hash = encode(new Uint8ClampedArray(pixels), info.width, info.height, 4, 3);
  await ctx.db.update(assets).set({ blur_hash: hash, updated_at: new Date() }).where(eq(assets.id, data.assetId));
  return { blur_hash: hash };
}

async function savePreview(ctx: WorkerContext, data: AssetJobData, size: string, webp: Buffer) {
  const meta = await sharp(webp).metadata();
  const key = previewKey(data.workspaceId, data.assetId, size);
  await ctx.storage.upload(key, webp, 'image/webp');
  await ctx.db
    .insert(asset_previews)
    .values({ asset_id: data.assetId, size, storage_key: key, width_px: meta.width ?? null, height_px: meta.height ?? null, file_type: 'image/webp', size_bytes: webp.length })
    .onConflictDoUpdate({
      target: [asset_previews.asset_id, asset_previews.size],
      set: { storage_key: key, width_px: meta.width ?? null, height_px: meta.height ?? null, size_bytes: webp.length, created_at: new Date(), expires_at: null }
    });
  return { size, bytes: webp.length, width: meta.width, height: meta.height };
}

/** FR7: WebP previews at 100, 400 and 1200 px. Small images are never enlarged. */
export async function generateThumbnails(ctx: WorkerContext, data: AssetJobData) {
  await loadAsset(ctx, data);
  const original = await ctx.storage.download(data.storageKey);
  const out = [];
  for (const [size, px] of Object.entries(PREVIEW_SIZES)) {
    const webp = await sharp(original, { failOn: 'none' }).rotate().resize(px, px, { fit: 'inside', withoutEnlargement: true }).webp({ quality: size === 'sm' ? 60 : 78 }).toBuffer();
    out.push(await savePreview(ctx, data, size, webp));
  }
  return { previews: out };
}

function pdfPageCount(buf: Buffer): number | null {
  const text = buf.toString('latin1');
  const pages = text.match(/\/Type\s*\/Page(?!s)\b/g);
  if (pages?.length) return pages.length;
  const counts = [...text.matchAll(/\/Count\s+(\d+)/g)].map((m) => Number(m[1]));
  return counts.length ? Math.max(...counts) : null;
}

function escapeXml(s: string) {
  return s.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!);
}

/**
 * Document preview. The prebuilt sharp has no PDF renderer, so this draws a clean
 * document card (file name, page count) as the sm/md/lg previews instead of the real
 * first page. Swapping in a renderer such as pdf.js later only changes this function.
 */
export async function generatePdfPreview(ctx: WorkerContext, data: AssetJobData) {
  const asset = await loadAsset(ctx, data);
  const original = await ctx.storage.download(data.storageKey);
  const pages = pdfPageCount(original);
  const name = escapeXml(asset.name.length > 34 ? `${asset.name.slice(0, 31)}...` : asset.name);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="1200" viewBox="0 0 900 1200">
    <rect width="900" height="1200" fill="#1c1c1f"/>
    <rect x="150" y="160" width="600" height="760" rx="24" fill="#26262b" stroke="#3a3a40" stroke-width="2"/>
    <text x="450" y="560" font-family="IBM Plex Mono, monospace" font-size="96" fill="#e8784a" text-anchor="middle">PDF</text>
    <text x="450" y="1010" font-family="Sora, sans-serif" font-size="40" fill="#f2f2f2" text-anchor="middle">${name}</text>
    <text x="450" y="1070" font-family="IBM Plex Mono, monospace" font-size="32" fill="#9a9aa3" text-anchor="middle">${pages ? `${pages} page${pages === 1 ? '' : 's'}` : 'Document'}</text>
  </svg>`;
  const out = [];
  for (const [size, px] of Object.entries(PREVIEW_SIZES)) {
    const webp = await sharp(Buffer.from(svg)).resize(px, px, { fit: 'inside' }).webp({ quality: 80 }).toBuffer();
    out.push(await savePreview(ctx, data, size, webp));
  }
  return { previews: out, pages };
}

/** Width, height, format and EXIF basics for images; page count for PDFs (no file contents are logged). */
export async function extractMetadata(ctx: WorkerContext, data: AssetJobData) {
  const asset = await loadAsset(ctx, data);
  const type = (data.fileType || '').toLowerCase();
  const meta: Record<string, unknown> = { file_type: type, size_bytes: asset.size_bytes };
  if (type.startsWith('image/')) {
    const original = await ctx.storage.download(data.storageKey);
    const m = await sharp(original, { failOn: 'none' }).metadata();
    Object.assign(meta, {
      width: m.orientation && m.orientation >= 5 ? m.height : m.width,
      height: m.orientation && m.orientation >= 5 ? m.width : m.height,
      format: m.format,
      has_alpha: m.hasAlpha ?? false,
      density: m.density ?? null,
      orientation: m.orientation ?? null,
      color_space: m.space ?? null,
      has_exif: Boolean(m.exif)
    });
  } else if (type === 'application/pdf') {
    meta.page_count = pdfPageCount(await ctx.storage.download(data.storageKey));
  }
  await ctx.db.update(assets).set({ metadata: meta, updated_at: new Date() }).where(eq(assets.id, data.assetId));
  return meta;
}

export const PROCESSORS: Record<AssetJobName, (ctx: WorkerContext, data: AssetJobData) => Promise<unknown>> = {
  blurhash: generateBlurhash,
  thumbnail: generateThumbnails,
  metadata: extractMetadata,
  pdf_preview: generatePdfPreview
};

export async function recordJob(ctx: WorkerContext, assetId: string, jobType: string, values: { status: string; attempts: number; bullmqJobId?: string; error?: string | null; durationMs?: number | null }) {
  await ctx.db
    .insert(processing_jobs)
    .values({ asset_id: assetId, job_type: jobType, status: values.status, attempts: values.attempts, bullmq_job_id: values.bullmqJobId ?? null, error_message: values.error ?? null, duration_ms: values.durationMs ?? null })
    .onConflictDoUpdate({
      target: [processing_jobs.asset_id, processing_jobs.job_type],
      set: { status: values.status, attempts: values.attempts, bullmq_job_id: values.bullmqJobId ?? null, error_message: values.error ?? null, duration_ms: values.durationMs ?? null, updated_at: new Date() }
    });
}

/** When every job the file type needs is done, the asset becomes `ready` and its uploader hears about it. */
export async function settleAsset(ctx: WorkerContext, data: AssetJobData) {
  const asset = (await ctx.db.select().from(assets).where(eq(assets.id, data.assetId)).limit(1))[0];
  if (!asset || asset.deleted_at || asset.version_number !== data.versionNumber || asset.status !== 'processing') return asset?.status ?? null;
  const required = requiredJobsFor(data.fileType);
  const jobs = await ctx.db.select().from(processing_jobs).where(eq(processing_jobs.asset_id, data.assetId));
  const done = required.every((name) => jobs.find((j) => j.job_type === name)?.status === 'done');
  if (!done) return 'processing';
  const updated = await ctx.db
    .update(assets)
    .set({ status: 'ready', updated_at: new Date() })
    .where(and(eq(assets.id, data.assetId), eq(assets.status, 'processing')))
    .returning({ id: assets.id });
  if (updated[0] && ctx.notify) {
    await ctx.notify({ workspaceId: data.workspaceId, memberIds: [asset.uploaded_by], type: 'upload_ready', title: `${asset.name} is ready`, body: 'Previews have been generated.', assetId: asset.id }).catch(() => undefined);
  }
  return 'ready';
}

/** NFR6: after the last retry the job is dead-lettered, the asset is `processing_failed` (original still downloadable). */
export async function failAsset(ctx: WorkerContext, data: AssetJobData, jobName: string, error: string) {
  const asset = (await ctx.db.select().from(assets).where(eq(assets.id, data.assetId)).limit(1))[0];
  if (!asset || asset.version_number !== data.versionNumber) return;
  await ctx.db.update(assets).set({ status: 'processing_failed', updated_at: new Date() }).where(eq(assets.id, data.assetId));
  if (ctx.notify) {
    await ctx
      .notify({
        workspaceId: data.workspaceId,
        memberIds: [asset.uploaded_by],
        roles: ['admin'],
        type: 'processing_failed',
        title: `Previews for ${asset.name} could not be made`,
        body: `The ${jobName} step failed 3 times: ${error.slice(0, 200)}. The original file is still available.`,
        assetId: asset.id
      })
      .catch(() => undefined);
  }
}

/** Runs one job with logging, status rows and completion checks. Used by the BullMQ worker and tests. */
export async function runJob(ctx: WorkerContext, name: AssetJobName, data: AssetJobData, meta: { attempt: number; maxAttempts: number; jobId?: string }) {
  const started = Date.now();
  const processor = PROCESSORS[name];
  if (!processor) throw new Error(`Unknown job ${name}`);
  await recordJob(ctx, data.assetId, name, { status: 'processing', attempts: meta.attempt, bullmqJobId: meta.jobId });
  try {
    const result = await processor(ctx, data);
    const durationMs = Date.now() - started;
    await recordJob(ctx, data.assetId, name, { status: 'done', attempts: meta.attempt, bullmqJobId: meta.jobId, durationMs });
    ctx.log.info({ job: name, asset_id: data.assetId, workspace_id: data.workspaceId, duration_ms: durationMs, attempt: meta.attempt }, 'job done');
    await settleAsset(ctx, data);
    return result;
  } catch (err) {
    const durationMs = Date.now() - started;
    if (err instanceof SkipJob) {
      ctx.log.info({ job: name, asset_id: data.assetId, reason: err.message }, 'job skipped');
      await recordJob(ctx, data.assetId, name, { status: 'done', attempts: meta.attempt, bullmqJobId: meta.jobId, error: `skipped: ${err.message}`, durationMs }).catch(() => undefined);
      return null;
    }
    const message = (err as Error).message ?? String(err);
    const final = meta.attempt >= meta.maxAttempts;
    await recordJob(ctx, data.assetId, name, { status: final ? 'dead_letter' : 'failed', attempts: meta.attempt, bullmqJobId: meta.jobId, error: message, durationMs });
    ctx.log.error({ job: name, asset_id: data.assetId, attempt: meta.attempt, final, error: message }, 'job failed');
    if (final) await failAsset(ctx, data, name, message);
    throw err;
  }
}
