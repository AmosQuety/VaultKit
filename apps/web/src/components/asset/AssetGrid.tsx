import { useCallback, useEffect, useRef, useState } from 'react';
import type { AssetListItem } from '@vaultkit/shared';
import { apiRequest, errorMessage } from '../../lib/api';
import { AssetCard } from './AssetCard';
import { Empty, ErrorBanner, Spinner } from '../ui';

/** Cursor-paginated grid that loads the next page as you scroll (IntersectionObserver). */
export function AssetGrid({
  query,
  emptyTitle = 'No files yet',
  emptyHint,
  selected,
  onToggle,
  refreshKey
}: {
  query: string;
  emptyTitle?: string;
  emptyHint?: string;
  selected?: Set<string>;
  onToggle?: (id: string) => void;
  refreshKey?: number;
}) {
  const [items, setItems] = useState<AssetListItem[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const sentinel = useRef<HTMLDivElement>(null);
  const busy = useRef(false);

  const load = useCallback(
    async (next: string | null, replace: boolean) => {
      if (busy.current) return;
      busy.current = true;
      setLoading(true);
      try {
        const sep = query.includes('?') ? '&' : '?';
        const res = await apiRequest<AssetListItem[]>(`${query}${sep}limit=24${next ? `&cursor=${encodeURIComponent(next)}` : ''}`);
        setItems((prev) => (replace ? res.data : [...prev, ...res.data]));
        setCursor(res.meta?.cursor ?? null);
        setHasMore(Boolean(res.meta?.hasMore));
        setError(null);
      } catch (err) {
        setError(errorMessage(err));
      } finally {
        busy.current = false;
        setLoading(false);
      }
    },
    [query]
  );

  useEffect(() => {
    void load(null, true);
  }, [load, refreshKey]);

  useEffect(() => {
    const el = sentinel.current;
    if (!el || !hasMore || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((entries) => entries[0]?.isIntersecting && void load(cursor, false), { rootMargin: '400px' });
    io.observe(el);
    return () => io.disconnect();
  }, [cursor, hasMore, load]);

  if (!loading && !error && items.length === 0) return <Empty title={emptyTitle}>{emptyHint}</Empty>;
  return (
    <div className="stack">
      <ErrorBanner message={error} />
      <div className="asset-grid">
        {items.map((a) => (
          <AssetCard key={a.id} asset={a} selected={selected?.has(a.id)} onToggle={onToggle} />
        ))}
      </div>
      <div ref={sentinel} />
      {loading ? <Spinner label="Loading files" /> : null}
    </div>
  );
}
