import { bytes } from '../../lib/format';

/** Solid fill: accent normally, warning from 80%, danger from 95% (design system). */
export function StorageBar({ used, quota }: { used: number; quota: number }) {
  const pct = quota > 0 ? Math.min(100, (used / quota) * 100) : 0;
  const color = pct >= 95 ? 'var(--vk-danger)' : pct >= 80 ? 'var(--vk-warning)' : 'var(--vk-accent)';
  return (
    <div className="stack" style={{ gap: 6 }}>
      <div className="row-between">
        <span className="t-label">Storage</span>
        <span className="t-mono-sm">
          {bytes(used)} of {bytes(quota)}
        </span>
      </div>
      <div className="progress" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100} aria-label="Storage used">
        <span style={{ width: `${pct}%`, background: color }} />
      </div>
    </div>
  );
}
