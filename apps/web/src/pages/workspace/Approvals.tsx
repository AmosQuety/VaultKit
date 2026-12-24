import { Link } from 'react-router-dom';
import type { AssetListItem } from '@vaultkit/shared';
import { api } from '../../lib/api';
import { useAsync } from '../../lib/useAsync';
import { when } from '../../lib/format';
import { AssetCard } from '../../components/asset/AssetCard';
import { Badge, Card, Empty, ErrorBanner, Spinner } from '../../components/ui';

interface Approvals {
  pending: AssetListItem[];
  recent: { id: string; asset_id: string; asset_name: string; action: string; client_note: string | null; client_name: string | null; created_at: string }[];
}

export function ApprovalsPage() {
  const res = useAsync(() => api<Approvals>('/approvals'), []);
  return (
    <>
      <div className="page-header">
        <div>
          <div className="t-label">Approvals</div>
          <h1 className="t-display">Client approvals</h1>
        </div>
      </div>
      <ErrorBanner message={res.error} />
      {res.loading && !res.data ? <Spinner /> : null}
      {res.data ? (
        <>
          <section className="stack">
            <h2 className="t-title">Latest responses</h2>
            {res.data.recent.length ? (
              <Card className="stack" style={{ gap: 0, padding: 0 }}>
                {res.data.recent.map((e) => (
                  <div key={e.id} className="row-between" style={{ padding: '10px 16px', borderBottom: '0.5px solid var(--vk-border)' }}>
                    <div className="stack grow" style={{ gap: 2 }}>
                      <Link to={`/assets/${e.asset_id}`} className="truncate">
                        {e.asset_name}
                      </Link>
                      {e.client_note ? <span className="muted">“{e.client_note}”</span> : null}
                      <span className="t-small">
                        {e.client_name ?? 'Client'} · {when(e.created_at)}
                      </span>
                    </div>
                    <Badge status={e.action} />
                  </div>
                ))}
              </Card>
            ) : (
              <Empty title="No responses yet">Share a file for approval and the client's answer shows up here.</Empty>
            )}
          </section>
          <section className="stack">
            <h2 className="t-title">Waiting for a decision</h2>
            {res.data.pending.length ? (
              <div className="asset-grid">
                {res.data.pending.map((a) => (
                  <AssetCard key={a.id} asset={a} />
                ))}
              </div>
            ) : (
              <Empty title="Nothing is waiting" />
            )}
          </section>
        </>
      ) : null}
    </>
  );
}
