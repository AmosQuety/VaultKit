import { formatBytes } from '@vaultkit/shared';

export function bytes(n: number): string {
  try {
    return formatBytes(n, n >= 1024 * 1024 ? 1 : 0);
  } catch {
    return '—';
  }
}

export function when(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  const diff = Date.now() - d.getTime();
  const min = Math.round(diff / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} h ago`;
  const days = Math.round(h / 24);
  if (days < 7) return `${days} d ago`;
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
}

export function statusLabel(s: string): string {
  return s.replace(/_/g, ' ');
}

export function fileKind(type: string | null | undefined, ext?: string | null): string {
  const t = (type ?? '').toLowerCase();
  if (t.startsWith('image/')) return 'image';
  if (t.startsWith('video/')) return 'video';
  if (t.startsWith('audio/')) return 'audio';
  if (t === 'application/pdf') return 'pdf';
  return ext ?? 'file';
}
